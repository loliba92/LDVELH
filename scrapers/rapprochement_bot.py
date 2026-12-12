"""Rapprochement titre → catalogue, repris tel quel du bot (lbc-cote, config/cote.py) : mêmes règles que pour Vinted.

Seul changement : le catalogue est lu dans web/data/versions.json du dépôt, sans téléchargement.
"""

import json
import os
import re
import time
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path

ETATS = (("convenable", "convenable"), ("bon", "bon état"), ("tres_bon", "très bon état"))
MOTS_LOT = re.compile(r"\b(lot|lots|collection complete|collection de|x\s?\d+|\d+\s?livres|\d+\s?tomes?|\d+\s?volumes|tomes\s?\d+|tomes?\s?\d+\s?(?:a|au|et|&|-|,|/)\s?\d+|serie complete|saga complete|pack)\b")          # « Tomes 1 a 4 », « 6 Tomes », « 4 volumes », « Pack » : plusieurs livres
MOTS_VIDES = {"le", "la", "les", "l", "un", "une", "des", "du", "de", "d", "et", "a", "au", "aux", "en", "the", "of"}
MOTS_BRUIT = {"livre", "livres", "dont", "vous", "etes", "heros", "hero", "jeu", "ldvelh", "collection", "edition", "tome", "no", "n"}
REGEX_COLLE = re.compile(r"(?<=[a-zà-ÿ])(?=[A-ZÀ-Ý][a-zà-ÿ])")     # « delaBrennan » : le nom de l'auteur collé au titre par le vendeur
REGEX_ARTICLE = re.compile(r"^(?:a\s+(?:l|la|le|les)|au|aux|le|la|les|l|un|une|the)\s+")          # « À l'Auberge du Sanglier Noir » s'écrit aussi « l'auberge du sanglier noir »
MOTS_MIN_SANS_ARTICLE = 3   # sans l'article, le titre doit rester assez long pour ne pas rapprocher à tort
LONGUEUR_MIN_TITRE = 9  # évite les faux rapprochements sur des titres très courts
LONGUEUR_MIN_FAUTE = 14  # faute de frappe : titres assez longs pour qu'une lettre ne change pas le livre
SEUIL_FAUTE = 0.9  # ressemblance minimale (1 = identique) entre le titre du catalogue et le texte de l'annonce

# Titres « ambigus » (un ou deux mots, ou très courts) : « Pendragon », « Le Dieu Perdu »… Ils existent aussi
# comme romans, jeux ou films. Pour ceux-là, le titre seul ne suffit pas : l'annonce doit montrer qu'il
# s'agit d'un livre dont vous êtes le héros (nom de la série, ou formule du genre).
SEUIL_MOTS_AMBIGU = 2
SEUIL_LONGUEUR_AMBIGU = 14
MARQUEURS_LDVELH = (
    "dont vous etes le heros", "dont vous etes le hero", "livre jeu", "livres jeux", "livre-jeu", "ldvelh", "defis fantastiques",
    "loup solitaire", "quete du graal", "oeil noir", "sorcellerie", "fighting fantasy", "choose your own",
    "uldvelh", "uldveh", "ldveh", "lvdh", "ldvh", "lvdv",
)
FORMULES_LDVELH = ("dont vous etes le heros", "dont vous etes le hero", "livre jeu", "livres jeux", "livre-jeu", "ldvelh", "uldvelh", "uldveh", "ldveh", "lvdh", "ldvh", "lvdv")      # la formule du genre, sans nom de série
# Mots qui trahissent un autre type d'ouvrage, appliqués aux titres ambigus.
MOTS_AUTRE_OUVRAGE = ("tome", "roman", "cycle de", "bande dessinee", "manga", "dvd", "cd audio", "jeu de societe", "jeu video")
# Signes d'un AUTRE ouvrage (roman, BD, manuel scolaire, autre auteur) : relevés sur de vraies annonces.
# Si l'un d'eux figure dans le titre et qu'aucun signe « livre dont vous êtes le héros » ne le contredit,
# l'annonce est écartée. Complétez cette liste au fil des erreurs repérées.
AUTRES_OUVRAGES = (
    "agatha christie", "agata christie", "alix", "spider man", "marvel", "panini", "bande dessinee", "zembla",
    "amok", "nick carter", "sami et julie", "sami julie", "ce2", "euthanasie", "bottero", "mangin",
    "burgess", "enigma", "mollier", "malassis", "dan et celia", "mise au pas des ecrivains", "abbe",
)
# Mots qui excluent une annonce de TOUT : pas de recherche sur ce titre, et aucune alerte (ajoutez-en ici au besoin).
IGNORES = ("pendragon",)
# Expressions écartées dans tous les cas (ajoutez-en ici au fil des erreurs repérées).
EXCLUSIONS = ("cycle de pendragon", "pendragon tome", "pendragon roman")


def normaliser(texte: str) -> str:
    texte = unicodedata.normalize("NFKD", texte or "")
    texte = "".join(c for c in texte if not unicodedata.combining(c)).lower()
    texte = texte.replace("œ", "oe").replace("’", "'")
    # Sigles pointés : « M.O.R.T. » et « MORT » s'écrivent pareil une fois normalisés
    texte = re.sub(r"(?<![a-z0-9])(?:[a-z]\.){2,}[a-z]?(?![a-z0-9])", lambda m: m.group(0).replace(".", ""), texte)
    return re.sub(r"[^a-z0-9]+", " ", texte).strip()


@dataclass
class Rapprochement:
    certitude: str                      # "isbn", "titre" ou "aucune"
    titre: str = ""
    serie: str = ""
    editions: list = field(default_factory=list)
    confiance: str = ""                 # "forte" (ISBN, série, auteur ou formule du genre) ou "faible" (titre seul)
    precision: str = ""                 # "version" ou "année" : l'annonce a permis de choisir l'édition
    version_absente: str = ""           # « V1 » : l'annonce cite (ou on suppose) une version que le catalogue ne répertorie pas
    supposee: bool = False              # vrai : l'annonce ne précise pas l'édition, on a pris la V1 par défaut
    versions_connues: list = field(default_factory=list)  # versions du catalogue pour ce livre
    distinctif: bool = False            # titre seul, mais titre particulier : jugé fiable si le prix est plausible
    toutes_editions: list = field(default_factory=list)  # toutes les éditions du livre dans le catalogue, avant tout choix
    plusieurs_livres: list = field(default_factory=list)  # titres de plusieurs livres différents cités dans le titre de l'annonce : c'est un lot
    livres_du_lot: list = field(default_factory=list)  # pour chacun de ces livres, la liste de ses éditions (pour chiffrer le lot)

    def cotes(self) -> dict:
        """Cote par état : (minimum, maximum) sur les éditions retenues."""
        resultat = {}
        for cle, _ in ETATS:
            valeurs = [e["prix"][cle] for e in self.editions if e.get("prix", {}).get(cle)]
            if valeurs:
                resultat[cle] = (min(valeurs), max(valeurs))
        return resultat


class Catalogue:
    _plausible = staticmethod(lambda t, e, sujet, contexte: _plausible_titre(t, e, sujet, contexte))

    def __init__(self, chemin: str):
        with open(chemin, encoding="utf-8") as f:
            self.editions = json.load(f)
        self.par_isbn = {e["isbn13"]: e for e in self.editions if e.get("isbn13")}
        self.titres = []
        for e in self.editions:
            t = normaliser(e["titre"])
            if len(t) >= LONGUEUR_MIN_TITRE:
                self.titres.append((t, e))
                # Beaucoup de vendeurs oublient l'article : « grande menace des robots » pour « La Grande Menace des Robots »
                sans_article = REGEX_ARTICLE.sub("", t)
                if sans_article != t and len(sans_article.split()) >= MOTS_MIN_SANS_ARTICLE and len(sans_article) >= LONGUEUR_MIN_TITRE:
                    self.titres.append((sans_article, e))
                # « Le Fléau de Titan » s'écrit aussi « Le Fléau du Titan » : de et du se confondent dans les annonces
                for v in {t, sans_article}:
                    for a, b in ((" de ", " du "), (" du ", " de ")):
                        if a in v and (v.replace(a, b, 1), e) not in self.titres and len(v.split()) >= MOTS_MIN_SANS_ARTICLE:
                            self.titres.append((v.replace(a, b, 1), e))

        self._ajouter_variantes_de_titre()

    def _ajouter_variantes_de_titre(self) -> None:
        """Un même livre (même série, même numéro) est parfois écrit de deux façons selon l'édition (« La Couronnes des Rois » en V1 et V2, « La Couronne des Rois » en V4) :
        chaque graphie reconnaît alors toutes les éditions du livre. Des titres vraiment différents sous un même numéro (deux livres numérotés 551) restent séparés."""
        groupes = {}
        for e in self.editions:
            if e.get("serie") and e.get("numero"):
                groupes.setdefault((normaliser(e["serie"]), e["numero"]), []).append(e)
        for membres in groupes.values():
            for e in membres:
                t = normaliser(e["titre"])
                if len(t) < LONGUEUR_MIN_TITRE:
                    continue
                for autre in membres:
                    if autre is e or autre["titre"] == e["titre"]:
                        continue
                    if SequenceMatcher(None, t, normaliser(autre["titre"])).ratio() >= 0.9 and (t, autre) not in self.titres:
                        self.titres.append((t, autre))

    def _approchee(self, sujet: str) -> list:
        """Reconnaissance approchée, prudente : la série du livre est citée dans l'annonce, et au moins deux mots significatifs du titre y figurent
        (« Le captif du sorcier » pour « Le Captif du Roi Sorcier » : un mot oublié). Un seul livre doit ressortir. [(titre normalisé, édition)]."""
        mots = set(sujet.split()) - MOTS_VIDES - MOTS_BRUIT
        meilleurs, score_max = [], 0.0
        for e in self.editions:
            serie = normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or ""))
            if not serie or f" {serie} " not in sujet:
                continue
            titre = normaliser(e["titre"])
            sig = set(titre.split()) - MOTS_VIDES
            hors = set(serie.split()) | {w for a in (e.get("auteurs") or "").split(";") for w in normaliser(a).split()}
            utiles = mots - hors
            communs = sig & utiles
            if len(sig) < 3 or len(communs) < 2 or len(sig - utiles) > 1 or len(utiles - sig) > 1:
                continue                                      # trop de mots en plus ou en moins : pas assez sûr
            score = len(communs) / len(sig)
            if score > score_max + 1e-9:
                meilleurs, score_max = [(titre, e)], score
            elif abs(score - score_max) <= 1e-9:
                meilleurs.append((titre, e))
        if len({e["livre_id"] for _, e in meilleurs}) != 1:
            return []
        return meilleurs

    def editions_du_livre(self, e: dict) -> list:
        """Toutes les éditions du même livre (V1, V2…) dans le catalogue."""
        return [x for x in self.editions if _meme_livre(x, e)]

    def _faute_de_frappe(self, sujet: str) -> list:
        """Titre écrit avec une faute de frappe (« Isrmun » pour « Irsmun ») : la série du livre est citée et le titre, à une ou deux lettres près,
        figure tel quel dans l'annonce. Un seul livre doit ressortir. [(titre normalisé, édition)]."""
        mots = sujet.split()
        meilleurs, score_max = [], 0.0
        for e in self.editions:
            serie = normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or ""))
            titre = normaliser(e["titre"])
            if not serie or f" {serie} " not in sujet or len(titre) < LONGUEUR_MIN_FAUTE or titre in sujet:
                continue
            n = len(titre.split())
            for i in range(len(mots) - n + 1):
                fenetre = " ".join(mots[i:i + n])
                score = SequenceMatcher(None, titre, fenetre).ratio()
                if score >= SEUIL_FAUTE and score > score_max + 1e-9:
                    meilleurs, score_max = [(titre, e)], score
                elif score >= SEUIL_FAUTE and abs(score - score_max) <= 1e-9 and (titre, e) not in meilleurs:
                    meilleurs.append((titre, e))
        if len({e["livre_id"] for _, e in meilleurs}) != 1:
            return []
        return meilleurs

    def _livres_dans_ligne(self, ligne: str, contexte: str) -> list:
        """Les livres différents cités dans une ligne : une édition par livre."""
        corps = f" {normaliser(ligne)} "
        trouves = [(t, e) for t, e in self.titres if f" {t} " in corps and self._plausible(t, e, corps, contexte)]
        livres = []
        for t, e in trouves:
            if any(t != u and t in u for u, _ in trouves) or _porte_le_nom_de_sa_serie(e):
                continue
            if not any(_meme_livre(e, autre) for autre in livres):
                livres.append(e)
        return livres

    def _livre_de_ligne(self, ligne: str, contexte: str):
        """Le livre cité par une ligne : liste de ses éditions, None si aucun titre du catalogue, "ambigu" si plusieurs livres possibles."""
        livres = self._livres_dans_ligne(ligne, contexte)
        if not livres:
            return None
        return affiner_editions(self.editions_du_livre(livres[0]), normaliser(ligne)) if len(livres) == 1 else "ambigu"

    def _livres_par_serie_et_plage(self, contexte: str) -> list:
        """Lot décrit par sa série et une plage de numéros (« Loup Solitaire, du 1 au 20 », « T1 à 8 ») : un livre par numéro de la plage.
        Vide si la série n'est pas unique dans le texte ou si un numéro de la plage manque au catalogue."""
        m = re.search(r"\b(\d{1,3}) (?:a|au) (\d{1,3})\b", contexte)
        if not m or int(m.group(2)) <= int(m.group(1)):
            return []
        bas, haut = int(m.group(1)), int(m.group(2))
        series = self._series_citees(contexte)
        if len(series) != 1:
            return []
        editions = next(iter(series.values()))
        livres = []
        for n in range(bas, haut + 1):
            candidats = [e for e in editions if str(e.get("numero") or "").strip() == str(n)]
            if not candidats or len({e["livre_id"] for e in candidats if not _meme_livre(e, candidats[0])}) > 0:
                return []
            livres.append(self.editions_du_livre(candidats[0]))
        return livres

    def _series_citees(self, contexte: str) -> dict:
        """Séries dont le nom figure dans le texte : {nom normalisé: éditions}. Un mot qui fait partie d'un titre de livre (« Épouvante » dans
        « Au Royaume de l'Épouvante ») ne cite pas la série du même nom."""
        hors_titres = contexte
        for t in sorted({normaliser(e["titre"]) for e in self.editions if len(normaliser(e["titre"])) >= LONGUEUR_MIN_TITRE}, key=len, reverse=True):
            if f" {t} " in hors_titres:
                hors_titres = hors_titres.replace(f" {t} ", " | ")
        series = {}
        for e in self.editions:
            nom = normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or ""))
            if nom and f" {nom} " in hors_titres:
                series.setdefault(nom, []).append(e)
        return series

    def candidats_de_la_serie(self, titre: str, texte: str = "") -> list:
        """Les livres de la série citée dans l'annonce, une édition par livre : [{"isbn13", "titre"}]. Vide si aucune série, ou plus d'une, n'est citée."""
        series = self._series_citees(f" {normaliser(titre)} {normaliser(texte)} ")
        if len(series) != 1:
            return []
        livres = {}
        for e in next(iter(series.values())):
            livres.setdefault(e["livre_id"], []).append(e)
        return [{"isbn13": edition_par_defaut(eds).get("isbn13"), "titre": eds[0]["titre"]} for eds in livres.values() if edition_par_defaut(eds).get("isbn13")]

    def tous_les_livres(self) -> list:
        """Tous les livres du catalogue, un par livre : [{"isbn13", "titre"}] (candidats larges pour lire les couvertures d'un lot de séries mélangées)."""
        if getattr(self, "_tous", None) is None:
            groupes = {}
            for e in self.editions:
                groupes.setdefault(e["livre_id"], []).append(e)
            self._tous = [{"isbn13": edition_par_defaut(eds).get("isbn13"), "titre": eds[0]["titre"]} for eds in groupes.values() if edition_par_defaut(eds).get("isbn13")]
        return self._tous

    def candidats_autour(self, livres: list) -> list:
        """Lot de plusieurs séries : les livres des séries des livres déjà reconnus, un par livre, [{"isbn13", "titre"}]. `livres` : une liste d'éditions par livre reconnu."""
        familles = {normaliser(re.sub(r"\(.*?\)", "", eds[0].get("serie") or "")) for eds in livres if eds}
        groupes = {}
        for e in self.editions:
            if normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or "")) in familles:
                groupes.setdefault(e["livre_id"], []).append(e)
        return [{"isbn13": edition_par_defaut(eds).get("isbn13"), "titre": eds[0]["titre"]} for eds in groupes.values() if edition_par_defaut(eds).get("isbn13")]

    def _version_generale(self, titre: str, texte: str, contexte: str) -> set:
        """Version écrite pour tout le lot (« lot V1 » dans le titre, ou une ligne de la description qui ne cite aucun livre) : une seule, sinon aucune."""
        citees = versions_citees(normaliser(titre))
        if not citees:
            for ligne in str(texte or "").splitlines():
                v = versions_citees(normaliser(ligne))
                if v and not self._livres_dans_ligne(ligne, contexte):
                    citees |= v
        return citees if len(citees) == 1 else set()

    def livres_du_lot_depuis_texte(self, titre: str, texte: str = "") -> dict:
        """Livres du lot lus dans le texte (voir `_lire_livres_du_lot`), avec l'édition de chaque livre précisée par la version ou l'année écrite."""
        r = self._lire_livres_du_lot(titre, texte)
        if any(len(eds) > 1 for eds in r["livres"]):
            generale = self._version_generale(titre, texte, f" {normaliser(titre)} {normaliser(texte)} ")
            if generale:
                r["livres"] = [affiner_editions(eds, "", generale) for eds in r["livres"]]
        return r

    def _lire_livres_du_lot(self, titre: str, texte: str = "") -> dict:
        """Livres d'un lot lus dans la description : un bloc de lignes (une par livre, doublons comptés comme des exemplaires). `complet` : chaque ligne
        du bloc désigne un seul livre du catalogue, et le nombre d'exemplaires est celui annoncé (« lot de 8 », « T1 à 8 ») s'il y en a un. Sinon le lot reste hors cote."""
        brut = f"{titre}\n{texte}"
        annonce = _nombre_annonce(normaliser(brut))
        texte = str(texte or "")
        if titre and texte.startswith(titre):          # la description d'une page Vinted commence par le titre : il ne compte pas comme une ligne de la liste
            texte = texte[len(titre):].lstrip(" -–:\n")
        texte = re.sub(r"[ \t]+[/;|][ \t]+|[ \t]+[-–][ \t]+", "\n", texte)          # plusieurs titres sur une ligne : « A / B / C », « - Titre : A - Série : … »
        contexte = f" {normaliser(titre)} {normaliser(texte)} "
        blocs, courant = [], []
        for ligne in str(texte or "").splitlines() + [""]:
            if ligne.strip():
                courant.append(ligne)
            elif courant:
                blocs.append(courant)
                courant = []
        meilleur = None
        for bloc in blocs:
            lues = [self._livre_de_ligne(l, contexte) for l in bloc]
            reconnues = sum(1 for r in lues if r)
            if reconnues >= 2 and (meilleur is None or reconnues > meilleur[0]):
                meilleur = (reconnues, lues, bloc)
        if annonce and (meilleur is None or meilleur[0] < annonce):          # liste coupée en plusieurs paragraphes (par état, par série) : toutes les lignes ensemble
            toutes = [l for b in blocs for l in b]
            lues = [self._livre_de_ligne(l, contexte) for l in toutes]
            reconnues = sum(1 for r in lues if r)
            if reconnues >= 2 and (meilleur is None or reconnues > meilleur[0]):
                meilleur = (reconnues, lues, toutes)
        if meilleur is None:          # un titre par paragraphe (lignes vides entre les titres) : toutes les lignes forment la liste
            toutes = [l for b in blocs for l in b]
            lues = [self._livre_de_ligne(l, contexte) for l in toutes]
            reconnues = sum(1 for r in lues if r)
            if reconnues >= 2:
                meilleur = (reconnues, lues, toutes)
        if meilleur is None:          # les livres sont donnés par leur ISBN dans le texte
            par_isbn = []
            for code in re.findall(r"97[89][\d\- ]{10,15}", f"{titre}\n{texte}"):
                e = self.par_isbn.get(re.sub(r"\D", "", code)[:13])
                if e and not any(_meme_livre(e, d[0]) for d in par_isbn):
                    par_isbn.append([e])          # l'ISBN désigne l'édition exacte
            if len(par_isbn) >= 2:
                return {"livres": par_isbn, "annonce": annonce, "complet": bool(annonce) and annonce == len(par_isbn)}
        if meilleur is None and annonce >= 2:          # aucune liste nette : chaque ligne est rapprochée d'un titre, à l'orthographe près ; le nombre annoncé valide
            trouves = []
            for ligne in [l for b in blocs for l in b]:
                if re.search(r"\b(?:lot|isbn)\b", normaliser(ligne)):
                    continue
                exact = self._livres_dans_ligne(ligne, contexte)
                if len(exact) == 1:
                    candidats = [exact[0]]
                else:
                    texte_ligne = normaliser(ligne).replace(" ", "")
                    trigrammes = {texte_ligne[i:i + 3] for i in range(len(texte_ligne) - 2)}
                    candidats = list({e.get("livre_id") or e["titre"]: e for e in self.editions if _ressemble_a_un_passage(e["titre"], texte_ligne, trigrammes)}.values()) if not exact else []
                if len(candidats) == 1 and not any(_meme_livre(candidats[0], d[0]) for d in trouves):
                    trouves.append(affiner_editions(self.editions_du_livre(candidats[0]), normaliser(ligne)))
            if len(trouves) == annonce:
                return {"livres": trouves, "annonce": annonce, "complet": True}
        if meilleur is None:
            par_serie = self._livres_par_serie_et_plage(contexte)
            complet = len(par_serie) >= 2 and (not annonce or annonce == len(par_serie))
            return {"livres": par_serie, "annonce": annonce, "complet": complet}
        lues, lignes_lues = meilleur[1], meilleur[2]
        livres = [r for r in lues if r and r != "ambigu"]
        ambigus = sum(1 for r in lues if r == "ambigu")
        for code in re.findall(r"97[89][\d\- ]{10,15}", f"{titre}\n{texte}"):          # un ISBN du texte ou de la fiche complète la liste
            e = self.par_isbn.get(re.sub(r"\D", "", code)[:13])
            if e and not any(_meme_livre(e, d[0]) for d in livres):
                livres.append([e])
        if annonce and 0 < annonce - len(livres) <= 5 and ambigus == 0:          # il manque quelques livres : des lignes inconnues proches d'un seul titre du catalogue les complètent, si le total est exact
            ajoutes = []
            for ligne, r in zip(lignes_lues, lues):
                if r or ligne.rstrip().endswith(":") or len(normaliser(ligne).replace(" ", "")) < 9 or re.search(r"\b(?:lot|isbn|livres?|edition)\b", normaliser(ligne)):
                    continue
                texte_ligne = normaliser(ligne).replace(" ", "")
                trigrammes = {texte_ligne[i:i + 3] for i in range(len(texte_ligne) - 2)}
                proches = {}
                for e in self.editions:
                    if _ressemble_a_un_passage(e["titre"], texte_ligne, trigrammes) and not any(_meme_livre(e, d[0]) for d in livres + ajoutes):
                        proches.setdefault(e.get("livre_id") or e["titre"], e)
                if len(proches) == 1:
                    ajoutes.append(affiner_editions(self.editions_du_livre(next(iter(proches.values()))), normaliser(ligne)))
            if len(livres) + len(ajoutes) == annonce:
                livres += ajoutes
        if annonce and len(livres) > annonce and ambigus == 0:          # un livre cité deux fois (titre et liste) : « lot de 2 » avec deux livres différents
            distincts = []
            for eds in livres:
                if not any(_meme_livre(eds[0], d[0]) for d in distincts):
                    distincts.append(eds)
            if len(distincts) == annonce:
                livres = distincts
        if annonce and len(livres) > annonce and ambigus == 0:          # plus de livres cités que d'annoncés : le titre de l'annonce nomme-t-il exactement ceux qui sont vendus ?
            dans_titre = [self.editions_du_livre(e) for e in self._livres_dans_ligne(titre, contexte)]
            if len(dans_titre) == annonce:
                livres = dans_titre
        if annonce:          # le nombre annoncé valide la liste, même si le bloc contient aussi d'autres lignes (livraison, état…)
            complet = len(livres) >= 2 and ambigus == 0 and len(livres) == annonce
        else:
            complet = len(livres) == len(lues) and len(livres) >= 2
        return {"livres": livres, "annonce": annonce, "complet": complet}

    def chercher(self, titre: str, texte: str = "") -> Rapprochement:
        brut = f"{titre} {texte}"
        for isbn in re.findall(r"97[89][\d\- ]{10,15}", brut):
            isbn = re.sub(r"\D", "", isbn)[:13]
            if isbn in self.par_isbn:
                e = self.par_isbn[isbn]
                return Rapprochement("isbn", e["titre"], e["serie"], [e], confiance="forte")

        titre = REGEX_COLLE.sub(" ", titre or "")                  # mots collés (majuscule après minuscule) : on les sépare avant de chercher
        sujet = f" {normaliser(titre)} "
        if any(f" {x} " in sujet for x in EXCLUSIONS):
            return Rapprochement("aucune")
        contexte = f" {normaliser(titre)} {normaliser(texte)} "
        trouves = [(t, e) for t, e in self.titres if f" {t} " in sujet and self._plausible(t, e, sujet, contexte)]
        depuis_description = False
        approx = False
        if not trouves:
            trouves = self._approchee(sujet) or self._faute_de_frappe(sujet)                  # titre incomplet ou faute de frappe, série citée : reconnu, sans certitude
            approx = bool(trouves)
        if not trouves:
            # Titre générique (« Un livre dont vous êtes le héros ») : le nom du livre est souvent dans la description
            desc = f" {normaliser(texte)} "
            trouves = [(t, e) for t, e in self.titres if f" {t} " in desc and self._plausible(t, e, desc, contexte)]
            if not trouves:
                return Rapprochement("aucune")
            sujet, depuis_description = desc, True
        # Un livre qui porte le nom de sa série (« Les Terres de Légende » n° 577) ne l'emporte pas sur un autre livre de la même série cité dans l'annonce
        def _nom_de_serie(t, e):
            return t == normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or ""))
        series_precisees = {normaliser(e.get("serie") or "") for t, e in trouves if not _nom_de_serie(t, e)}
        if series_precisees:
            trouves = [(t, e) for t, e in trouves if not (_nom_de_serie(t, e) and normaliser(e.get("serie") or "") in series_precisees)]
        # Deux livres différents cités dans le titre (« Double Jeu 3 et 4 - Coréus le Prince / Bardik le Voleur ») : un lot, pas deux éditions d'un livre
        livres_cites, livres_du_lot = [], []
        if not approx and not depuis_description:
            for t, e in trouves:
                if any(t != u and t in u for u, _ in trouves) or _porte_le_nom_de_sa_serie(e):          # un titre contenu dans un autre, ou le nom de la série, n'est pas un second livre
                    continue
                if not any(_meme_livre(e, autre) for autre in livres_cites):          # une même édition écrite de deux façons compte pour un seul livre
                    livres_cites.append(e)
            livres_cites = livres_cites if len(livres_cites) >= 2 else []
        generale = versions_citees(sujet) or versions_citees(normaliser(texte))
        livres_du_lot = [affiner_editions(self.editions_du_livre(e), "", generale if len(generale) == 1 else None) for e in livres_cites]
        livres_cites = [e["titre"] for e in livres_cites]
        plus_long = max(len(t) for t, _ in trouves)
        retenus = [e for t, e in trouves if len(t) == plus_long]
        livres = {e["livre_id"] for e in retenus}
        # « Défis et Sortilèges » et « Défis et Sortilèges (Scriptarium) » : même série, rééditée
        familles = {normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or "")) for e in retenus}
        if len(livres) > 1 and len(familles) > 1:  # même titre dans plusieurs séries : on départage par la série citée
            serie_citee = [e for e in retenus if normaliser(e["serie"]) in sujet]
            retenus = serie_citee or []
            if len({e["livre_id"] for e in retenus}) != 1:
                return Rapprochement("aucune")
        toutes = list(retenus)
        # Précision de l'édition : beaucoup de vendeurs écrivent « V1 », « V2 »… ou l'année de l'édition.
        versions_connues = sorted({e.get("version") for e in retenus if e.get("version")})
        corps = normaliser(texte)
        citees = versions_citees(sujet) or versions_citees(corps)
        precision, version_absente, supposee = "", "", False
        if len(citees) == 1:
            v = next(iter(citees))
            choix = [e for e in retenus if (e.get("version") or "").lower() == v]
            if choix:
                retenus, precision = choix, "version"
            else:
                version_absente = v.upper()
        elif not citees:
            # Pas de version écrite : l'année de l'édition, sinon la V1 par défaut (la plus fréquente sur le marché de l'occasion).
            annees = {int(a) for a in REGEX_ANNEE.findall(sujet)} or {int(a) for a in REGEX_ANNEE.findall(corps)}
            choix = [e for e in retenus if e.get("annee") in annees or e.get("annee_bnf") in annees] if annees else []
            if choix and len(choix) < len(retenus):
                retenus, precision = choix, "année"
            elif choix and len(retenus) == 1:
                precision = "année"
            else:
                supposee = True
                v1 = [e for e in retenus if (e.get("version") or "").lower() == VERSION_PAR_DEFAUT]
                if v1:
                    retenus, precision = v1, "version"
                else:
                    # Ni version écrite, ni V1 dans le catalogue : l'édition n'est pas précisée, la photo peut trancher
                    supposee = True
                    version_absente = VERSION_PAR_DEFAUT.upper()
        e0 = retenus[0]
        serie = normaliser(e0.get("serie") or "")
        auteurs = {normaliser(a).split()[-1] for e in retenus for a in (e.get("auteurs") or "").split(";") if a.strip()}
        signes = (
            (serie and f" {serie} " in contexte)
            or any(f" {m} " in contexte for m in MARQUEURS_LDVELH)
            or any(a and f" {a} " in contexte for a in auteurs)
        )
        if not signes and any(f" {m} " in sujet for m in AUTRES_OUVRAGES):
            return Rapprochement("aucune")  # titre identique, mais c'est un autre ouvrage
        titre_norm = normaliser(e0["titre"])
        distinctif = (not signes and len(titre_norm.split()) >= MOTS_MIN_TITRE_DISTINCTIF
                      and titre_norm not in TITRES_AMBIGUS)
        return Rapprochement("titre", e0["titre"], e0["serie"], [] if version_absente else retenus,
                             confiance="forte" if signes and not depuis_description and not approx else "faible", precision=precision,
                             version_absente=version_absente, versions_connues=versions_connues, supposee=supposee,
                             distinctif=distinctif, toutes_editions=toutes, plusieurs_livres=livres_cites, livres_du_lot=livres_du_lot)


REMISES_LOT_DEFAUT = "2:10,3:15,6:20,11:25"          # « nombre de livres : remise en % » : l'acheteur négocie plus fort un plus gros lot ; réglable (REMISES_LOT dans reglages.txt)


def remise_lot(nombre: int) -> float:
    """Remise de négociation d'un lot (0,10 = 10 %) : celle du plus grand palier atteint par le nombre de livres. REMISES_LOT=0:0 la supprime."""
    paliers = []
    for morceau in (os.environ.get("REMISES_LOT", "").strip() or REMISES_LOT_DEFAUT).split(","):
        try:
            n, pct = morceau.split(":")
            paliers.append((int(n), max(0.0, min(0.9, float(pct.replace(",", ".")) / 100))))
        except ValueError:
            continue
    atteints = [r for n, r in sorted(paliers) if nombre >= n]
    return atteints[-1] if atteints else 0.0


def evaluer_lot(prix: float | None, livres: list) -> tuple:
    """Chiffre un lot : `livres` = pour chaque livre, la liste de ses éditions. Compare le prix payé à la cote « bon état » cumulée des livres
    (fourchette : cotes basses ensemble, cotes hautes ensemble). Renvoie (texte du repère, lignes de cote). Le texte commence par « Lot » :
    un lot n'est jamais envoyé au site comme un livre seul."""
    lignes, bas, haut, manque = [], 0.0, 0.0, False
    for editions in livres:
        valeurs = [e["prix"]["bon"] for e in editions if (e.get("prix") or {}).get("bon")]
        titre = editions[0]["titre"]
        if not valeurs:
            manque = True
            lignes.append(f"{titre} : pas de cote « bon état »")
            continue
        bas, haut = bas + min(valeurs), haut + max(valeurs)
        lignes.append(f"{titre} : {min(valeurs):g} €" if min(valeurs) == max(valeurs) else f"{titre} : {min(valeurs):g} à {max(valeurs):g} €")
    n = len(livres)
    if any(len(eds) > 1 for eds in livres):          # l'écart entre éditions élargit la fourchette : on dit combien d'éditions sont précisées
        lignes.append(f"Édition précisée pour {sum(1 for eds in livres if len(eds) == 1)} livres sur {n}")
    if prix is None or manque or not bas:
        return f"Lot de {n} livres : non comparable à la cote d'un seul livre", lignes
    lignes.append(f"Cote cumulée (bon état) : {bas:g} à {haut:g} €")
    remise = remise_lot(n)
    if remise:          # acheteur exigeant : on compare le prix à la cote cumulée une fois la remise de lot négociée
        bas, haut = int(bas * (1 - remise)), int(haut * (1 - remise))          # arrondi à l'euro inférieur, comme le « Offrez » du site
        lignes.append(f"Après remise de lot (−{round(remise * 100)} %) : {bas:g} à {haut:g} €")
    if prix < bas:
        position = "en dessous de la cote cumulée"
    elif prix <= haut:
        position = "dans la cote cumulée"
    elif prix <= SEUIL_TRES_CHER * haut:
        position = "au-dessus de la cote cumulée"
    else:
        position = "très au-dessus de la cote cumulée"
    apres = f", après −{round(remise * 100)} % de remise de lot" if remise else ""
    return f"Lot de {n} livres : {prix:g} € livré, {position}{apres} ({bas:g} à {haut:g} € en bon état)", lignes


def _porte_le_nom_de_sa_serie(e: dict) -> bool:
    """Livre qui s'appelle comme sa série (« Les Terres de Légende ») : son titre cité dans une annonce désigne souvent la série."""
    sans = lambda texte: REGEX_ARTICLE.sub("", normaliser(re.sub(r"\(.*?\)", "", texte or "")))
    return sans(e["titre"]) == sans(e.get("serie"))


def _meme_livre(a: dict, b: dict) -> bool:
    """Les deux éditions sont le même livre : même livre, même titre, ou même numéro dans la même série (graphies différentes du titre)."""
    if a.get("livre_id") == b.get("livre_id") or normaliser(a["titre"]) == normaliser(b["titre"]):
        return True
    famille = lambda e: normaliser(re.sub(r"\(.*?\)", "", e.get("serie") or ""))
    numero = lambda e: str(e.get("numero") or "").strip().lstrip("0")          # « 000 » (numéro inconnu des rééditions) ne désigne pas un livre
    return bool(numero(a) and numero(a) == numero(b) and famille(a) == famille(b))


def _est_ambigu(titre_normalise: str) -> bool:
    return len(titre_normalise.split()) <= SEUIL_MOTS_AMBIGU or len(titre_normalise) < SEUIL_LONGUEUR_AMBIGU


def _plausible_titre(t: str, e: dict, sujet: str, contexte: str) -> bool:
    if not _est_ambigu(t):
        return True
    if any(f" {m} " in sujet for m in MOTS_AUTRE_OUVRAGE):
        return False
    serie = normaliser(e.get("serie") or "")
    return (serie and f" {serie} " in contexte) or any(f" {m} " in contexte for m in MARQUEURS_LDVELH)


def lien_cote(r: Rapprochement) -> str:
    """Adresse de la fiche sur La Cote du Héros : la fiche exacte si l'édition est unique, sinon la recherche du titre."""
    if not r.editions:
        return f"{SITE}#q={urllib.parse.quote(r.titre)}" if r.titre else ""
    if len(r.editions) == 1 and r.editions[0].get("id"):
        return f"{SITE}#fiche={urllib.parse.quote(str(r.editions[0]['id']))}"
    return f"{SITE}#q={urllib.parse.quote(r.titre)}"


# Noms de « série » qui ne sont que des mots courants (« livre-jeu ») : citer ce mot ne désigne aucune série précise.
SERIES_GENERIQUES = ("livre jeu", "livres jeux")


def serie_precise(serie: str) -> bool:
    return normaliser(serie or "") not in SERIES_GENERIQUES


# Autres jeux (jeux de rôle, manuels) : écartés sauf si l'annonce cite le genre ou son univers.
MOTS_AUTRES_JEUX = ("dragonlance", "dnd", "d d", "jdr", "dungeons dragons", "wizards of the coast")
RATIO_PRIX_ABERRANT = 2          # à partir de 2 fois le prix « très bon état » : prix fou ou trompeur, l'annonce n'est pas envoyée


def est_autre_jeu(titre: str, texte: str = "") -> bool:
    sujet = f" {normaliser(titre)} "
    return any(f" {m} " in sujet for m in MOTS_AUTRES_JEUX) and not cite_le_genre(titre, texte)


def prix_aberrant(prix_livre: float | None, editions: list) -> bool:
    """Le prix payé atteint RATIO_PRIX_ABERRANT fois le prix « très bon état » (le plus haut des éditions possibles). Sans cote de référence : jamais."""
    tbe = max((e.get("prix", {}).get("tres_bon") or 0 for e in editions or []), default=0)
    return bool(prix_livre) and bool(tbe) and prix_livre >= RATIO_PRIX_ABERRANT * tbe


def est_ignore(titre: str, texte: str = "") -> bool:
    sujet = f" {normaliser(titre)} "
    return any(f" {m} " in sujet for m in IGNORES) or est_autre_jeu(titre, texte)


# Titres que d'autres ouvrages portent aussi (romans, BD, manuels…) : relevés sur de vraies annonces.
# Seuls ces titres-là restent « à vérifier » quand l'annonce n'écrit que le titre. Complétez la liste au fil des erreurs.
TITRES_AMBIGUS = (
    "rendez vous avec la mort", "la reine des amazones", "l impossible mission", "sur la piste du loup",
    "la puissance des tenebres", "le demon des profondeurs", "l heritier disparu", "la huitieme porte",
    "le voleur de vie", "le voleur de vies", "les heritiers de dorgan", "la cite des voleurs",
)
RATIO_PRIX_MINI_DISTINCTIF = 0.1   # sous 10 % de la cote, un titre seul est trop beau pour être vrai : on vérifie
MOTS_MIN_TITRE_DISTINCTIF = 3   # un titre de 3 mots ou plus, absent de la liste ci-dessus, est jugé distinctif

VERSION_PAR_DEFAUT = "v1"   # annonce sans version ni année : on prend la V1
REGEX_VERSION = re.compile(r"(?<![a-z0-9])(?:v|version )\s?([1-9])(?![a-z0-9])")
REGEX_ANNEE = re.compile(r"(?<![0-9])(19[7-9][0-9]|20[0-2][0-9])(?![0-9])")


def affiner_editions(editions: list, texte_normalise: str = "", versions=None) -> list:
    """Réduit les éditions d'un livre à celle que le texte désigne : la version écrite (« V2 ») ou, à défaut, l'année de l'édition.
    `versions` : version valable pour tout le lot. Sans indice net, toutes les éditions restent."""
    if len(editions) < 2:
        return editions
    citees = set(versions or ()) or versions_citees(texte_normalise)
    if len(citees) == 1:
        choix = [e for e in editions if (e.get("version") or "").lower() == next(iter(citees))]
        return choix or editions
    if not citees:
        annees = {int(a) for a in REGEX_ANNEE.findall(texte_normalise)}
        choix = [e for e in editions if e.get("annee") in annees or e.get("annee_bnf") in annees] if annees else []
        if choix and len(choix) < len(editions):
            return choix
    return editions


def livres_du_lot_par_isbn(catalogue, isbns, sures=()) -> list:
    """Un livre par ISBN : l'édition seule quand elle est sûre (lue sur code-barre, couverture ou texte), sinon toutes les éditions du livre."""
    livres = []
    for i in isbns:
        e = catalogue.par_isbn.get(i)
        if e:
            livres.append([e] if i in sures else catalogue.editions_du_livre(e))
    return livres


ECART_LOT_MAX = 0.25          # un lot dont la cote haute dépasse la basse de plus de 25 % n'est pas envoyé au site


def ecart_lot(livres: list) -> float | None:
    """Écart relatif entre la cote « bon état » haute et basse cumulées d'un lot ; None si une cote manque."""
    bas = haut = 0.0
    for editions in livres:
        valeurs = [e["prix"]["bon"] for e in editions if (e.get("prix") or {}).get("bon")]
        if not valeurs:
            return None
        bas, haut = bas + min(valeurs), haut + max(valeurs)
    return (haut - bas) / bas if bas else None


def versions_citees(texte_normalise: str) -> set:
    """Versions « V1 », « v 2 », « version 3 » écrites dans une annonce."""
    return {f"v{n}" for n in REGEX_VERSION.findall(texte_normalise)}


def cite_un_marqueur(titre: str) -> bool:
    """Le titre cite une série ou une formule du genre (« Loup Solitaire tome 1 », « ldvelh ») : la page de l'annonce vaut la peine d'être lue (ISBN, nom du livre)."""
    sujet = f" {normaliser(titre or '')} "
    return any(f" {m} " in sujet for m in MARQUEURS_LDVELH)


def cite_la_formule(texte: str) -> bool:
    """Le texte cite la formule du genre (« livre dont vous êtes le héros », « ldvelh »…) : la photo vaut la peine d'être lue (code-barres)."""
    sujet = f" {normaliser(texte or '')} "
    return any(f" {normaliser(m)} " in sujet for m in FORMULES_LDVELH)


def edition_par_defaut(editions: list) -> dict:
    """L'édition retenue pour un livre dont l'annonce ne précise pas l'édition : la V1 (la plus fréquente à l'occasion), sinon la première."""
    return next((e for e in editions if (e.get("version") or "").lower() == VERSION_PAR_DEFAUT), editions[0])


def est_semi_confirme(titre: str, texte: str = "") -> bool:
    """Lot semi-confirmé : le titre ou la description cite un mot clé fort du genre (« livres dont vous êtes le héros », « ldvelh », une série connue).
    Seuls ces lots passent à la lecture des photos ; les autres s'arrêtent à l'étape texte."""
    corps = f" {normaliser(titre or '')} {normaliser(texte or '')} "
    return any(f" {normaliser(m)} " in corps for m in MARQUEURS_LDVELH)


# Mots propres à l'univers des livres dont vous êtes le héros : un seul suffit (OU), même sans la formule du genre ni le nom d'une série.
# Les noms viennent des titres, des séries et des auteurs du catalogue (versions.json) ; un test vérifie qu'ils y figurent encore.
# Ajoutez les vôtres dans reglages.txt : VINTED_MOTS_LDVELH=mot1,mot2 (comparés sans accent ni majuscule, mots entiers).
NOMS_DES_LIVRES = (          # noms propres des titres (« Le Sorcier Majdar », « Gorgoron », « Le Sanctuaire des Horlas »…)
    "agarash", "alamuth", "alrys", "altheos", "appledore", "aventurie", "balkh", "bardik", "caïthness", "cener", "chadaki", "coreus",
    "dorgan", "golnir", "gorgoron", "horlas", "irsmun", "kandjar", "keldrilh", "kelter", "kettsuinn", "majdar", "manmarch", "mynuit", "péreim",
    "salamonis", "sardath", "shadaki", "spyte", "thalussa", "torgar", "vashna", "zagor", "zamarra",
)
SERIES_ET_COLLECTIONS = (    # séries du catalogue assez précises pour désigner le genre (« dragon d'or » est absent : des livres pour enfants et des cartes Pokémon portent ce nom)
    "astre d'or", "aventures en magnamund", "choisis ton aventure", "chroniques crétoises", "destiny quest", "défis et sortilèges", "défis de l'histoire",
    "fabled lands", "forge divine", "l'épée de légende", "hamalron", "les messagers du temps", "les portes interdites", "les terres de légende", "littéraction",
    "loup ardent", "le maître du destin", "prêtre jean", "terreur hors du temps", "voie du tigre",
)
AUTEURS_LDVELH = (           # auteurs et illustrateurs du catalogue, en nom complet ; les noms trop courants (« Mark Smith », « Paul Mason »…) sont absents
    "joe dever", "ian livingstone", "herbie brennan", "james herbert brennan", "steve jackson", "gildas sagot", "dave morris", "jon sutherland", "simon farrell",
    "jonathan green", "keith martin", "jamie thomson", "ulrich kiesow", "oliver johnson", "gerald lientz", "robin waterfield", "luke sharp", "rémi dekoninck",
    "ian page", "andrew chapman", "peter darvill-evans", "werner fuchs", "dominique monrocq", "doug headline", "emmanuel quaireau", "stephen hand",
    "martin waddell", "paul vernon", "milt creighton", "eberhard von staden", "claus lenthe", "marc gascoigne", "graeme davis", "jim bambra", "bruno giraudon",
    "russ nicholson", "gary chalk", "frédéric bouix", "charles higson",
)
MONDES_ET_VOCABULAIRE = (    # mondes, personnages et vocabulaire du genre
    "magnamund", "sommerlund", "maîtres kaï", "maître kaï", "ordre kaï", "allansia", "analand", "yaztromo", "balthus dire", "montagne de feu", "citadelle du chaos",
    "feuille d'aventure", "points d'habileté", "habileté endurance chance",
)
MOTS_UNIVERS_LDVELH = NOMS_DES_LIVRES + SERIES_ET_COLLECTIONS + AUTEURS_LDVELH + MONDES_ET_VOCABULAIRE


def mots_univers_absents(catalogue) -> list:
    """Les mots de l'univers (noms de livres, séries, auteurs) qui ne figurent plus dans les titres, séries et auteurs du catalogue donné.
    À lancer à la main après une mise à jour du catalogue : `python -c "from config import cote; print(cote.mots_univers_absents(cote.charger()))"`.
    Aucun test ne dépend du catalogue du site, qui change."""
    pseudonymes = {"herbie brennan"}          # nom de couverture de James Herbert Brennan
    texte = " ".join(f" {normaliser(e.get('titre') or '')} {normaliser(e.get('serie') or '')} {normaliser(e.get('auteurs') or '')} " for e in getattr(catalogue, "editions", []) or [])
    return [m for m in NOMS_DES_LIVRES + SERIES_ET_COLLECTIONS + AUTEURS_LDVELH if m not in pseudonymes and f" {normaliser(m)} " not in texte]


def mots_univers_ldvelh() -> list:
    """Les mots de l'univers du genre, normalisés : ceux du code plus ceux de VINTED_MOTS_LDVELH (séparés par des virgules)."""
    supplement = (os.environ.get("VINTED_MOTS_LDVELH") or "").split(",")
    return [m for m in (normaliser(x) for x in list(MOTS_UNIVERS_LDVELH) + supplement) if m]


FORMULE_IMPRIMEE = re.compile(r"\b(?:un |une |le |les )?(?:livre|livres|jeu|aventure|roman|slasher)?\s*dont\s+vous\s+[eê]tes\s+(?:le|la|les)\s+h[eéè]ro[es]?\b|\bldvelh\b|\bfolio\s+junior\b|\bgallimard\b", re.I)


def sans_formule(texte: str) -> str:
    """Le texte sans la formule du genre ni la maison d'édition, imprimées sur presque toutes les couvertures (« Un livre dont vous êtes le héros », « Folio junior »).
    Sans cela, la bannière d'une couverture ressemble au titre « Un slasher dont vous êtes le héros »."""
    return re.sub(r"\s+", " ", FORMULE_IMPRIMEE.sub(" ", texte or "")).strip(" -–:·.")


def cite_le_genre(titre: str, texte: str = "") -> bool:
    """Le titre ou la description cite la formule du genre, une série connue OU un mot de son univers (un seul suffit)."""
    if est_semi_confirme(titre, texte):
        return True
    corps = f" {normaliser(titre or '')} {normaliser(texte or '')} "
    return any(f" {m} " in corps for m in mots_univers_ldvelh())


def est_un_lot(titre: str) -> bool:
    return bool(MOTS_LOT.search(normaliser(titre)))


# Cinq niveaux, par rapport à la fourchette « bon état » de la cote (bas, haut) :
SEUIL_PEPITE = 0.5      # prix <= 50 % du bas de la fourchette : même règle que le Butin du site
SEUIL_SUPER_PEPITE = 0.20   # prix <= 20 % du bas de la fourchette (et au moins 3 € d'économie) : « super pépite » (un livre à 1 € qui en vaut 40)
ECONOMIE_SUPER_PEPITE = 3.0
SEUIL_TRES_CHER = 1.5   # prix > 1,5 x le haut de la fourchette
ECONOMIE_PEPITE = 30.0    # économie d'au moins 30 € sous le bas de la fourchette : pépite, même si le prix reste au-dessus de la moitié


PORT_VINTED = 3.00         # port : Vinted affiche « à partir de 2,83 € » au paiement (29/10/2026), plutôt 3 à 5 € selon le transporteur
PROTECTION_FIXE_VINTED = 0.70   # protection acheteurs : 0,70 € + 5 % du prix « habituellement » (liste des tarifs de Vinted)
PROTECTION_TAUX_VINTED = 0.05


def frais_annonce(prix: float | None, source: str | None, port: float | None = None) -> float:
    """Frais (fdp) ajoutés au prix d'une annonce : c'est le prix livré, port et frais de la plateforme compris, qu'on compare à la cote nue.
    Vinted : tout se commande, aucune remise en main propre : protection acheteurs (0,70 € + 5 %) et port (3 €, réglable : FRAIS_PORT_VINTED).
    Leboncoin : même calcul que Vinted (protection 0,70 € + 5 %, port 3 €), comme le prix livré d'eBay ; réglable : FRAIS_PORT_LEBONCOIN (0 = aucun frais).
    Même calcul que le site (pipeline/prix_neuf.py) ; la médiane de la cote reste calculée sur le prix nu."""
    if prix is None:
        return 0.0
    if source in ("amazon", "fnac", "abebooks", "recyclivre"):          # revendeurs (config/offres.py) : seul le port de l'offre compte
        return round(port or 0.0, 2)
    if source == "vinted":
        port = _port("FRAIS_PORT_VINTED")
    else:
        # Leboncoin : même prix livré que Vinted et eBay (livraison avec paiement sécurisé : protection 0,70 € + 5 % et port).
        # Réglable : FRAIS_PORT_LEBONCOIN=4.5 change le port ; =0 supprime tous les frais (achat en main propre).
        port = _port("FRAIS_PORT_LEBONCOIN")
        if os.environ.get("FRAIS_PORT_LEBONCOIN", "").strip() in ("0", "0.0", "0,0", "0.00", "0,00"):
            return 0.0
    return round(prix * PROTECTION_TAUX_VINTED + PROTECTION_FIXE_VINTED + port, 2)


def _port(nom: str) -> float:
    try:
        return max(0.0, float(os.environ.get(nom, "").replace(",", ".") or PORT_VINTED))
    except ValueError:
        return PORT_VINTED


def prix_a_comparer(prix: float | None, source: str | None, port: float | None = None) -> float | None:
    """Prix réellement payé (frais compris quand l'annonce ne peut pas être retirée sur place) : c'est lui qu'on compare à la cote."""
    return None if prix is None else round(prix + frais_annonce(prix, source, port), 2)


def verdict(prix: float | None, rapprochement: Rapprochement, titre: str) -> str:
    """Position du prix demandé par rapport à la cote « bon état » (repère, pas une offre)."""
    if prix is None:
        return "Prix non indiqué"
    if est_un_lot(titre):
        return "Lot : non comparable à la cote d'un seul livre"
    if rapprochement.version_absente and rapprochement.supposee:
        return "Édition non précisée : à vérifier (photo)"
    if rapprochement.version_absente:
        return f"Édition {rapprochement.version_absente} hors catalogue : pas de comparaison"
    bon = rapprochement.cotes().get("bon")
    if not bon:
        return "Pas de cote « bon état » pour cette édition"
    bas, haut = bon
    if prix <= SEUIL_SUPER_PEPITE * bas and bas - prix >= ECONOMIE_SUPER_PEPITE:
        return "Super pépite (bon état)"
    if prix <= SEUIL_PEPITE * bas or (prix < bas and bas - prix >= ECONOMIE_PEPITE):
        return "Pépite (bon état)"
    if prix < bas:
        return "En dessous de la cote (bon état)"
    if prix <= haut:
        return "Dans la cote (bon état)"
    if prix <= SEUIL_TRES_CHER * haut:
        return "Au-dessus de la cote (bon état)"
    return "Très cher (bon état)"


CATALOGUE_LOCAL = Path(__file__).resolve().parent.parent / "web" / "data" / "versions.json"


def charger() -> Catalogue | None:
    """Catalogue du dépôt (web/data/versions.json), ou None s'il est absent."""
    return Catalogue(str(CATALOGUE_LOCAL)) if CATALOGUE_LOCAL.exists() else None


_MOTS_NOMBRE = {"deux": 2, "trois": 3, "quatre": 4, "cinq": 5, "six": 6, "sept": 7, "huit": 8, "neuf": 9, "dix": 10, "douze": 12}


def _nombre_annonce(texte_normalise: str) -> int:
    """Nombre de livres annoncé : « lot de 8 livres », « 8 tomes », « t1 a 8 », « tomes 1 a 8 ». 0 si l'annonce ne le dit pas."""
    m = re.search(r"\b(?:lot de|lot d)\s*(\d+|[a-z]+)\b", texte_normalise)
    if m:
        v = m.group(1)
        n = int(v) if v.isdigit() else _MOTS_NOMBRE.get(v, 0)
        if n >= 2:
            return n
    m = re.search(r"\b(?:t|tomes?|volumes?|livres?)\s*(\d+)\s*(?:a|et|au)\s*(\d+)\b", texte_normalise)
    if m and int(m.group(2)) > int(m.group(1)):
        return int(m.group(2)) - int(m.group(1)) + 1
    m = re.search(r"\b(\d+|" + "|".join(_MOTS_NOMBRE) + r")\s+(?:livres|tomes|volumes)\b", texte_normalise)
    if m:
        v = m.group(1)
        n = int(v) if v.isdigit() else _MOTS_NOMBRE.get(v, 0)
        return n if n >= 2 else 0
    return 0


def lot_lignes(texte: str) -> int:
    """Nombre de lignes de liste de la description (« - Titre (état) »)."""
    import importlib.util
    from pathlib import Path
    spec = importlib.util.spec_from_file_location("lot_autonome", Path(__file__).with_name("lot.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.lignes_enumerees(texte)


def titres_dans_lignes(lignes, candidats, seuil: float = 0.7) -> list:
    """ISBN des candidats dont le titre figure (à quelques lettres près, espaces ignorés) dans les lignes lues sur les couvertures d'une photo."""
    from difflib import SequenceMatcher

    texte = "".join(normaliser(l).replace(" ", "") for l in lignes)
    trouves = []
    for c in candidats:
        t = normaliser(c["titre"]).replace(" ", "")
        t = re.sub(r"^(?:le|la|les|l|au|aux|un|une)", "", t) if len(t) > 14 else t
        if len(t) < 9 or not c.get("isbn13"):
            continue
        fenetre, meilleur = len(t), 0.0
        for i in range(0, max(1, len(texte) - fenetre + 1)):
            meilleur = max(meilleur, SequenceMatcher(None, t, texte[i:i + fenetre]).ratio())
            if meilleur >= seuil:
                break
        if meilleur >= seuil:
            trouves.append(c["isbn13"])
    return trouves


MOTS_VIDES_TITRE = {"dans", "avec", "pour", "sans", "vers", "chez", "dont", "vous", "etes", "livre", "livres", "jeux", "jeu", "plateau"}


def _jetons_titre(titre: str) -> list:
    return [t for t in normaliser(titre).split() if len(t) >= 4 and t not in MOTS_VIDES_TITRE]


def _positions_mot(mot: str, texte: str, trigrammes: set) -> list:
    """Positions d'un mot dans le texte lu (espaces ignorés) ; à une ou deux lettres près pour un mot d'au moins six lettres."""
    from difflib import SequenceMatcher

    trouves = [m.start() for m in re.finditer(re.escape(mot), texte)]
    if trouves or len(mot) < 6:
        return trouves
    t3 = [mot[i:i + 3] for i in range(len(mot) - 2)]
    if sum(1 for x in t3 if x in trigrammes) / len(t3) < 0.7:
        return []
    return [i for i in range(0, max(1, len(texte) - len(mot) + 1)) if SequenceMatcher(None, mot, texte[i:i + len(mot)]).ratio() >= 0.85]


def _mots_proches(titre: str, texte: str, trigrammes: set) -> bool:
    """Tous les mots du titre figurent dans le texte lu, à proximité les uns des autres (lignes de plusieurs livres mélangées par la lecture)."""
    mots = _jetons_titre(titre)
    if len(mots) < 2 or sum(len(m) for m in mots) < 12:
        return False
    limite = int(2.5 * sum(len(m) for m in mots)) + 10
    positions = []
    for m in mots:
        p = _positions_mot(m, texte, trigrammes)
        if not p:
            return False
        positions.append(p)
    positions.sort(key=len)
    return any(all(any(abs(b - a) <= limite for b in p) for p in positions[1:]) for a in positions[0])


_CLES_TITRES: dict = {}


def _cle_titre(titre: str):
    """(titre normalisé sans espaces ni article, ses trigrammes) ; None si le titre est trop court pour être rapproché."""
    if titre not in _CLES_TITRES:
        t = normaliser(titre).replace(" ", "")
        t = re.sub(r"^(?:le|la|les|l|au|aux|un|une)", "", t) if len(t) > 14 else t
        _CLES_TITRES[titre] = (t, {t[i:i + 3] for i in range(len(t) - 2)}) if len(t) >= 9 else None
    return _CLES_TITRES[titre]


def _ressemble_a_un_passage(titre: str, texte: str, trigrammes_texte: set, seuil: float = 0.85) -> bool:
    """Vrai si le titre ressemble (≥ seuil) à un passage du texte. Un tri par trigrammes (la moitié au moins en commun) évite de comparer chaque titre du catalogue."""
    cle = _cle_titre(titre)
    if cle is None or len(cle[1] & trigrammes_texte) < 0.5 * len(cle[1]):
        return False
    return _ressemblance_titre(titre, texte) >= seuil


def _ressemblance_titre(titre: str, texte: str) -> float:
    from difflib import SequenceMatcher

    t = normaliser(titre).replace(" ", "")
    t = re.sub(r"^(?:le|la|les|l|au|aux|un|une)", "", t) if len(t) > 14 else t
    if len(t) < 9:
        return 0.0
    meilleur = 0.0
    for i in range(0, max(1, len(texte) - len(t) + 1)):
        meilleur = max(meilleur, SequenceMatcher(None, t, texte[i:i + len(t)]).ratio())
        if meilleur >= 0.99:
            break
    return meilleur


SEUIL_TITRE_EN_BLOC = 0.8


def titre_en_bloc(titre: str, lignes) -> bool:
    """Le titre figure d'un seul tenant dans le texte lu (les lignes mises bout à bout, à quelques lettres mal lues près) : ses mots épars ne suffisent pas."""
    texte = "".join(normaliser(l).replace(" ", "") for l in lignes)
    t = normaliser(titre).replace(" ", "")
    if len(t) < 9:
        return bool(t) and t in texte
    return _ressemblance_titre(titre, texte) >= SEUIL_TITRE_EN_BLOC


MOTS_NEUTRES = {"les", "des", "dans", "pour", "avec", "sans", "sous", "vers", "chez", "dont", "vous", "etes", "livre", "heros", "loup", "solitaire"}


def _jetons_ocr(lignes) -> list:
    return [m for l in lignes for m in normaliser(l).split() if len(m) >= 3]


def _mot_lu(mot: str, jetons: list) -> bool:
    """Le mot est lu à une erreur de lecture près (lettres confondues), ou par un bout au moins égal à 40 % du mot (titre coupé sur deux lignes)."""
    from difflib import SequenceMatcher

    seuil = 0.7 if len(mot) >= 7 else 0.8
    for j in jetons:
        if abs(len(j) - len(mot)) <= 2 and SequenceMatcher(None, mot, j).ratio() >= seuil:
            return True
        if len(j) >= 4 and len(j) >= 0.4 * len(mot) and (mot.startswith(j) or mot.endswith(j)):
            return True
    return False


def _tous_mots_lus(titre: str, jetons: list) -> bool:
    """Tous les mots marquants du titre (4 lettres ou plus, hors mots courants du genre) sont lus ; au moins deux mots, ou un mot de huit lettres."""
    mots = [m for m in normaliser(titre).split() if len(m) >= 4 and m not in MOTS_NEUTRES]
    if len(mots) < 2 and not (len(mots) == 1 and len(mots[0]) >= 8):
        return False
    return all(_mot_lu(m, jetons) for m in mots)


def livres_manquants(lignes, candidats, deja: list, manquants: int, connu) -> list:
    """ISBN des livres qui complètent un lot d'après les titres lus sur les couvertures. `deja` : ISBN des livres déjà identifiés ; `manquants` : combien il en faut.
    Un livre est « sûr » si son titre est lu presque exactement (0,9) ou si tous ses mots sont lus à proximité. Les livres sûrs sont retenus seulement s'ils sont
    exactement `manquants`. S'il ne manque qu'un livre, un unique titre moins sûr (0,7) peut le compléter. Sinon rien : un lot faux fausserait la cote."""
    if manquants < 1 or not candidats:
        return []
    texte = "".join(normaliser(l).replace(" ", "") for l in lignes)
    trigrammes = {texte[i:i + 3] for i in range(len(texte) - 2)}
    connus = [connu(i) for i in deja if connu(i)]
    cles_connues = {tuple(sorted(_jetons_titre(k["titre"]))) for k in connus}
    restants = []
    for c in candidats:
        e = connu(c["isbn13"]) if c.get("isbn13") else None
        cle = tuple(sorted(_jetons_titre(c["titre"])))
        if not e or any(_meme_livre(e, k) for k in connus) or cle in cles_connues:          # déjà connu, ou autre fiche aux mêmes mots (« … (jeu de plateau) »)
            continue
        cle_t = _cle_titre(c["titre"])
        score = _ressemblance_titre(c["titre"], texte) if cle_t and len(cle_t[1] & trigrammes) >= 0.3 * len(cle_t[1]) else 0.0          # tri rapide : un titre sans trigramme en commun n'est pas comparé
        sur = score >= 0.9 or _mots_proches(c["titre"], texte, trigrammes)
        restants.append((c, cle, score, sur))
    meilleur_par_cle = {}
    for c, cle, score, sur in restants:          # deux fiches aux mots identiques (« … (jeu de plateau) ») : la plus ressemblante
        if cle not in meilleur_par_cle or score > meilleur_par_cle[cle][2]:
            meilleur_par_cle[cle] = (c, cle, score, sur)
    uniques = list(meilleur_par_cle.values())
    surs = [c["isbn13"] for c, _, _, sur in uniques if sur]
    if len(surs) == manquants:
        return surs
    if len(surs) < manquants + 6:          # titres abîmés ou coupés par la lecture : tous les mots marquants, un par un ; le nombre exact reste exigé
        jetons = _jetons_ocr(lignes)
        par_mots = [c["isbn13"] for c, _, _, _ in uniques if _tous_mots_lus(c["titre"], jetons)]
        exacts = {c["isbn13"] for c, _, score, _ in uniques if score >= 0.97}          # un titre lu presque exactement doit faire partie du résultat, sinon il y a un titre de trop
        if len(par_mots) == manquants and exacts <= set(par_mots):
            return par_mots
    if manquants == 1:
        possibles = [c["isbn13"] for c, _, score, _ in uniques if score >= 0.7]
        if len(possibles) == 1:
            return possibles
    return []

