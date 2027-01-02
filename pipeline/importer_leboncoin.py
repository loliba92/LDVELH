"""Importe un relevé Leboncoin envoyé par le bot personnel (« boîte aux lettres » : une issue GitHub).

Le bot (hors de ce dépôt, sur l'ordinateur du propriétaire) ouvre chaque soir une issue intitulée « Relevé Leboncoin AAAA-MM-JJ » dont le texte contient
un bloc ```csv``` : une ligne par annonce reconnue avec certitude (édition unique, état indiqué, pas de lot).

    isbn13,etat,prix,fdp,titre,lien,statut,age_jours,date,verif,lot,confirmation

verif (facultatif) : « 1 » pour une annonce dont l'édition n'est pas sûre (titre seul, plusieurs éditions possibles) ; une ligne par édition possible, même lien.
lot (facultatif) : les ISBN des livres d'une annonce de lot, séparés par « | » (un livre en plusieurs exemplaires est répété) ; le prix de l'annonce est réparti entre eux
au prorata de leur prix de référence. confirmation (facultatif) : « confirmé » (ISBN lus sur les photos) ou « semi-confirmé » (livres identifiés par le texte).
fdp (frais de port et de plateforme, facultatif) s'ajoute au prix affiché dans les annonces ; la médiane de la cote reste calculée sur le prix nu.
Sans cette colonne : 0 pour Leboncoin (retrait possible), protection acheteurs + port pour Vinted (tout se commande).

Ce script contrôle chaque ligne, puis écrit, dans data/raw/occasion/ :
  - annonces-leboncoin-AAAA-MM-JJ.csv  : annonces actives avec titre et lien (même format que annonces-*.csv d'eBay) -> onglet Butin ;
  - vendus-leboncoin-AAAA-MM-JJ.csv    : annonces vendues, gardées pour contrôle (jamais dans le Butin) ;
  - retires-leboncoin-AAAA-MM-JJ.csv   : annonces supprimées par leur vendeur (statut « retire ») : elles quittent le site, sans compter comme une vente ;
  - leboncoin-AAAA-MM-JJ.csv           : agrégat des actives (nb, min, médiane, max par livre, état et jour de publication) -> cote, comme eBay ;
  - leboncoin-vendus-AAAA-MM-JJ.csv    : agrégat des vendues -> cote, comme « vente probable » ;
  - incertaines-leboncoin-AAAA-MM-JJ.csv : annonces « à vérifier » (verif = 1), montrées dans la fiche, jamais dans la cote ni dans le Butin.
  - etapes-AAAA-MM-JJ.csv               : validation des annonces par étape (bloc ```json``` facultatif du relevé), pour l'onglet Analyse.
Rien n'est lu comme une instruction : seules des valeurs contrôlées sont écrites. Rejouer le même relevé donne le même résultat.

Usage : CORPS="$texte" python pipeline/importer_leboncoin.py [--aujourdhui AAAA-MM-JJ]
"""
import argparse
import csv
import io
import json
import os
import re
import statistics
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import corrections_annonces
import editions
import prix_aberrants
from prix_neuf import prix_livre_vinted

DOSSIER = editions.ROOT / "data" / "raw" / "occasion"
LOTS = editions.ROOT / "data" / "manual" / "lots_annonces.json"
ETATS = ("convenable", "bon", "tres_bon")
STATUTS = ("actif", "vendu", "retire")
CONFIRMATIONS = ("confirmé", "semi-confirmé")
MAX_LIVRES_LOT = 40
MAX_LIGNES = 300
PRIX_MIN, PRIX_MAX = 0.5, 3000.0
FDP_MAX = 30.0                                # frais de port et frais de la plateforme : au-delà, la ligne est refusée
FENETRE_AVANT, FENETRE_APRES = 8, 1          # jours : une ligne trop ancienne ou datée du futur est refusée (le bot envoie les annonces vues depuis moins de 7 jours)
LIEN = re.compile(r"^https://www\.leboncoin\.fr/[A-Za-z0-9_\-/.]+$")
LIEN_VINTED = re.compile(r"^https://www\.vinted\.fr/items/\d+(?:-[A-Za-z0-9_\-]*)?$")
LIENS_REVENDEURS = {          # offres d'occasion des revendeurs (page chasse-aux-livres) : lien direct vers le livre, construit par le bot avec l'ISBN
    "amazon": re.compile(r"^https://www\.amazon\.fr/dp/[0-9X]{10}$"),
    "fnac": re.compile(r"^https://www\.fnac\.com/SearchResult/ResultList\.aspx\?Search=\d{13}$"),
    "abebooks": re.compile(r"^https://www\.abebooks\.fr/servlet/SearchResults\?isbn=\d{13}$"),
    "recyclivre": re.compile(r"^https://www\.recyclivre\.com/boutique/produits/recherche\?q=\d{13}$"),
}
REVENDEURS = tuple(LIENS_REVENDEURS)
SOURCES = ("leboncoin", "vinted") + REVENDEURS          # le bot envoie tout dans le même relevé ; chaque source a ses propres fichiers


def source_du_lien(lien):
    """« leboncoin », « vinted » ou un revendeur d'après le lien (seuls ces sites, en https) ; None sinon."""
    if LIEN.match(lien or ""):
        return "leboncoin"
    if LIEN_VINTED.match(lien or ""):
        return "vinted"
    return next((s for s, motif in LIENS_REVENDEURS.items() if motif.match(lien or "")), None)


def isbn10(isbn13):
    """ISBN à 10 chiffres d'un ISBN 978… ; None sinon."""
    if not (isbn13.startswith("978") and len(isbn13) == 13):
        return None
    corps = isbn13[3:12]
    cle = (11 - sum((10 - i) * int(c) for i, c in enumerate(corps)) % 11) % 11
    return corps + ("X" if cle == 10 else str(cle))


def lien_conforme(source, lien, isbn):
    """Le lien d'un revendeur désigne bien l'ISBN de la ligne (le lien est construit avec l'ISBN)."""
    return isbn10(isbn) == lien.rsplit("/", 1)[-1] if source == "amazon" else lien.endswith(isbn)


def nom_fichier(genre, source, jour):
    """annonces-/vendus-/incertaines-<source>-JOUR.csv (annonces) ; <source>-JOUR.csv et <source>-vendus-JOUR.csv (agrégats pour la cote)."""
    return {"annonces": f"annonces-{source}-{jour}.csv", "vendus": f"vendus-{source}-{jour}.csv", "retires": f"retires-{source}-{jour}.csv", "incertaines": f"incertaines-{source}-{jour}.csv",
            "agregat": f"{source}-{jour}.csv", "agregat_vendus": f"{source}-vendus-{jour}.csv"}[genre]
COLONNES_ANNONCES = ["isbn13", "etat", "prix", "titre", "lien", "age_jours", "trouvee_par", "fdp", "lot", "confirmation", "etat_suppose"]       # etat_suppose : 1 si l'état n'a pas été lu dans l'annonce (valeur par défaut du bot), 0 s'il a été lu ; fdp : frais ajoutés au prix (Vinted : protection acheteurs et port)
COLONNES_VENDUS = COLONNES_ANNONCES + ["heure"]          # instant où le site reçoit la vente (UTC) : la pancarte « Vendu » dure 24 heures
COLONNES_AGREGAT = ["isbn13", "date", "etat", "nb_annonces", "prix_min", "prix_median", "prix_max"]


def extraire_csv(corps):
    """Le bloc ```csv ... ``` du texte de l'issue (à défaut, le texte entier)."""
    m = re.search(r"```(?:csv)?\s*\n(.*?)```", corps or "", re.S)
    return (m.group(1) if m else corps or "").strip()


COLONNES_BASE_ETAPES = ["etape1", "etape2", "non_validee", "lot", "hors_genre"]
COLONNES_RAISONS = ["r_supposee_attente", "r_supposee_sans_photo", "r_supposee_photo_floue", "r_supposee_photo_indispo", "r_supposee_sans_rapport",
                    "r_plusieurs_editions", "r_page_pas_lue", "r_a_identifier"]          # pourquoi une annonce reste non validée (facultatif)
COLONNES_ETAPES = ["source"] + COLONNES_BASE_ETAPES + COLONNES_RAISONS
JOUR = re.compile(r"^20\d{2}-\d{2}-\d{2}$")


def extraire_etapes(corps):
    """Comptes de validation par jour du bloc ```json``` du relevé : {jour: {source: {colonne: nombre}}} ; vide si absent ou illisible."""
    m = re.search(r"```json\s*\n(.*?)```", corps or "", re.S)
    try:
        jours = json.loads(m.group(1))["etapes"]["jours"] if m else {}
    except (ValueError, KeyError, TypeError):
        return {}
    sortie = {}
    for jour, par_source in (jours.items() if isinstance(jours, dict) else []):
        if not JOUR.match(str(jour)) or not isinstance(par_source, dict):
            continue
        for source in ("vinted", "leboncoin"):
            c = par_source.get(source)
            try:
                ligne = {k: int(c[k]) for k in COLONNES_BASE_ETAPES} if isinstance(c, dict) else None
                if ligne:
                    ligne.update({k: int(c.get(k) or 0) for k in COLONNES_RAISONS})
            except (KeyError, TypeError, ValueError):
                ligne = None
            if ligne and all(0 <= v <= 100000 for v in ligne.values()):
                sortie.setdefault(jour, {})[source] = ligne
    return sortie


def enregistrer_etapes(etapes, dossier):
    """Un fichier etapes-JOUR.csv par jour : le dernier comptage reçu remplace le précédent (le bot envoie le jour entier). Renvoie le nombre de jours écrits."""
    dossier = Path(dossier)
    for jour, par_source in etapes.items():
        fichier = dossier / f"etapes-{jour}.csv"
        lignes = {}
        if fichier.exists():
            with open(fichier, newline="", encoding="utf-8") as f:
                lignes = {r["source"]: r for r in csv.DictReader(f)}
        lignes.update({source: {"source": source, **dict.fromkeys(COLONNES_RAISONS, 0), **c} for source, c in par_source.items()})
        dossier.mkdir(parents=True, exist_ok=True)
        _ecrire(fichier, COLONNES_ETAPES, [lignes[k] for k in sorted(lignes)])
    return len(etapes)


def nettoyer_titre(texte):
    t = re.sub(r"[\x00-\x1f\x7f<>]", " ", str(texte or ""))
    return re.sub(r"\s+", " ", t).strip()[:200]


def valider(r, aujourdhui, connues):
    """Renvoie (ligne contrôlée, None) ou (None, raison)."""
    try:
        isbn = editions.normalize_isbn(r.get("isbn13", ""))[0]
    except ValueError:
        return None, "ISBN invalide"
    if isbn not in connues:
        return None, "édition inconnue"
    etat = (r.get("etat") or "").strip()
    if etat not in ETATS:
        return None, f"état inconnu ({etat or 'vide'})"
    statut = (r.get("statut") or "actif").strip()
    if statut not in STATUTS:
        return None, f"statut inconnu ({statut})"
    verif = (r.get("verif") or "").strip() == "1"
    if verif and statut != "actif":
        return None, "annonce à vérifier déjà vendue"
    try:
        prix = round(float(str(r.get("prix", "")).replace(",", ".")), 2)
    except ValueError:
        return None, "prix illisible"
    if not PRIX_MIN <= prix <= PRIX_MAX:
        return None, f"prix hors limites ({prix})"
    brut_fdp = str(r.get("fdp") or "").strip()
    if brut_fdp:
        try:
            fdp = round(float(brut_fdp.replace(",", ".")), 2)
        except ValueError:
            return None, "frais de port illisibles"
        if not 0 <= fdp <= FDP_MAX:
            return None, f"frais de port invraisemblables ({fdp})"
    else:
        fdp = None
    titre = nettoyer_titre(r.get("titre"))
    if len(titre) < 3:
        return None, "titre vide"
    lien = (r.get("lien") or "").strip()
    source = source_du_lien(lien)
    if not source:
        return None, "lien non conforme"
    try:
        jour = date.fromisoformat((r.get("date") or "").strip())
    except ValueError:
        return None, "date illisible"
    if not aujourdhui - timedelta(days=FENETRE_AVANT) <= jour <= aujourdhui + timedelta(days=FENETRE_APRES):
        return None, "date hors fenêtre"
    try:
        age = max(0, min(3650, int(float(r.get("age_jours") or 0))))
    except ValueError:
        age = 0
    if source in REVENDEURS:
        if not lien_conforme(source, lien, isbn):
            return None, "lien sans rapport avec l'ISBN"
        fdp = fdp or 0.0                                          # port réel de l'offre, 0 si gratuit
        lien = f"{lien}#{etat}-{round(prix * 100)}"               # plusieurs offres d'un même revendeur partagent le lien du livre : l'état et le prix les distinguent
    elif fdp is None or (source == "leboncoin" and fdp == 0):       # relevé d'un bot plus ancien, ou Leboncoin à 0 : même prix livré que Vinted et eBay (protection 0,70 € + 5 % et port 3 €)
        fdp = round(prix_livre_vinted(prix) - prix, 2)
    lot, confirmation = "", ""
    brut_lot = str(r.get("lot") or "").strip()
    if brut_lot:
        if verif or source in REVENDEURS:
            return None, "lot non admis ici"
        try:
            livres = [editions.normalize_isbn(x)[0] for x in brut_lot.split("|") if x.strip()]
        except ValueError:
            return None, "lot : ISBN invalide"
        if not 2 <= len(livres) <= MAX_LIVRES_LOT:
            return None, "lot : nombre de livres invraisemblable"
        if any(x not in connues for x in livres):
            return None, "lot : édition inconnue"
        confirmation = (r.get("confirmation") or "").strip()
        if confirmation not in CONFIRMATIONS:
            return None, f"lot : confirmation inconnue ({confirmation or 'vide'})"
        lot, isbn = "|".join(livres), livres[0]
    return {"isbn13": isbn, "etat": etat, "prix": f"{prix:.2f}", "fdp": f"{fdp:.2f}", "titre": titre, "lien": lien, "age_jours": age,
            "trouvee_par": source, "statut": statut, "date": jour.isoformat(), "verif": verif, "lot": lot, "confirmation": confirmation,
            "etat_suppose": (r.get("etat_suppose") or "").strip() if (r.get("etat_suppose") or "").strip() in ("0", "1") else ""}, None


def _lire(chemin):
    if not chemin.exists():
        return {}
    with open(chemin, newline="", encoding="utf-8") as f:
        return {r["lien"]: r for r in csv.DictReader(f)}


def _lire_incertaines(chemin):
    """Annonces « à vérifier » : une ligne par annonce et par édition possible, donc clé (lien, isbn13)."""
    if not chemin.exists():
        return {}
    with open(chemin, newline="", encoding="utf-8") as f:
        return {(r["lien"], r["isbn13"]): r for r in csv.DictReader(f)}


def _ecrire(chemin, colonnes, lignes):
    if not lignes:
        chemin.unlink(missing_ok=True)
        return
    with open(chemin, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=colonnes, extrasaction="ignore")
        w.writeheader()
        w.writerows(lignes)


def _lots_du_bot(dossier, tbe):
    """Lots envoyés par le bot (colonne « lot » des fichiers d'annonces) : {lien: {"isbns", "quantites", "poids", "confirmation"}}.
    Le poids d'un livre est son prix de référence (très bon état, médiane des 7 derniers jours) ; sans prix, la moyenne des autres."""
    lots = {}
    for fichier in sorted(Path(dossier).glob("annonces-*-20*.csv")) + sorted(Path(dossier).glob("vendus-*-20*.csv")):
        for r in _lire(fichier).values():
            livres = [x for x in str(r.get("lot") or "").split("|") if x]
            if len(livres) < 2:
                continue
            quantites = {}
            for x in livres:
                quantites[x] = quantites.get(x, 0) + 1
            connus = [tbe[x] for x in quantites if tbe.get(x)]
            moyen = sum(connus) / len(connus) if connus else 1.0
            lots[r["lien"]] = {"isbns": list(quantites), "quantites": quantites, "confirmation": r.get("confirmation") or "",
                               "poids": {x: tbe.get(x) or moyen for x in quantites}}
    return lots


def charger_lots(chemin=None, dossier=None):
    """Annonces qui vendent plusieurs livres d'un coup : {lien: {"isbns": [...], "poids": {isbn: prix de référence}}}.
    Le fichier data/manual/lots_annonces.json est tenu à la main (le titre de l'annonce ne dit pas toujours que c'est un lot) ; il l'emporte sur les lots envoyés par le bot."""
    lots = _lots_du_bot(dossier or DOSSIER, prix_aberrants.charger_tbe())
    chemin = Path(chemin or LOTS)
    if not chemin.exists():
        return lots
    brut = json.loads(chemin.read_text(encoding="utf-8"))
    lots.update({x["lien"]: {"isbns": x["isbns"], "poids": x["poids"]} for x in brut if x.get("lien") and x.get("isbns") and x.get("poids")})
    return lots


def repartir_lot(prix, lot):
    """Prix d'un lot réparti entre ses livres au prorata de leur prix de référence : [(isbn, part d'un exemplaire)].
    Un livre en plusieurs exemplaires (`quantites`) pèse autant de fois ; la part renvoyée est celle d'un exemplaire."""
    quantites = lot.get("quantites") or {}
    poids = [float(lot["poids"][i]) for i in lot["isbns"]]
    total = sum(w * quantites.get(i, 1) for i, w in zip(lot["isbns"], poids))
    return [(i, prix * w / total) for i, w in zip(lot["isbns"], poids)]


def etaler_lots(annonces, lots, corrections=None):
    """Présentation des annonces de lot : chaque livre du lot reçoit une ligne « Lot de N livres », au prix de sa part.
    `annonces` : {isbn: {état: [[prix, titre, lien, origine, vue, supposé]]}} (modifié en place). Sans cela, l'annonce n'apparaîtrait
    que sous un seul des livres alors que sa part est comptée dans la cote de tous.
    `corrections` (voir corrections_annonces.py) : une correction « lien|ISBN d'origine » ne touche que la carte de ce livre (réaffectée : la carte passe à
    l'autre édition avec la même part ; exclue : la carte disparaît) ; les parts des autres livres ne changent pas."""
    corrections = corrections_annonces.lire() if corrections is None else corrections
    vues = [(isbn, etat, list(a)) for isbn, par in annonces.items() for etat, liste in par.items() for a in liste if a[2] in lots]
    for isbn, etat, a in vues:
        lot = lots[a[2]]
        nombre = sum((lot.get("quantites") or {}).values()) or len(lot["isbns"])
        prefixe = "Lot de %d livres%s · " % (nombre, " (%s)" % lot["confirmation"] if lot.get("confirmation") else "")
        titre = prefixe + str(a[1]).removeprefix(prefixe)
        part_de = dict(repartir_lot(a[0], lot))
        for i in lot["isbns"]:
            c = corrections.get(corrections_annonces.cle_livre(a[2], i))
            cible = None if c and c["statut"] == "exclue" else (c["isbn13"] if c else i)
            if cible != i:          # la carte quitte ce livre
                avant = annonces.get(i, {}).get(etat, [])
                avant[:] = [x for x in avant if x[2] != a[2]]
            if cible is None:
                continue
            liste = annonces.setdefault(cible, {}).setdefault(etat, [])
            ligne = next((x for x in liste if x[2] == a[2]), None)
            if ligne is None:
                liste.append([round(part_de[i], 2), titre, a[2], a[3], a[4], a[5]])
            else:
                ligne[0], ligne[1] = round(part_de[i], 2), titre


def _agreger(lignes, jour, lots=None, datees=False, tbe=None):
    """Une annonce de lot n'est pas le prix d'un livre : sa part de chaque livre remplace le prix entier.
    `datees` : chaque annonce est datée de sa publication (jour du relevé moins son âge), pas du jour où elle a été vue ; son poids dans la cote baisse avec son ancienneté.
    `tbe` : {isbn13: prix du très bon état} ; une annonce dont le prix livré atteint 2 fois ce prix est écartée de la cote (elle reste dans les fichiers d'annonces)."""
    lots = lots or {}
    groupes = {}
    fin = date.fromisoformat(jour)

    def quand(r):
        if not datees:
            return jour
        try:
            return (fin - timedelta(days=max(0, int(float(r.get("age_jours") or 0))))).isoformat()
        except ValueError:
            return jour

    tbe = tbe or {}
    for r in lignes:
        if not lots.get(r["lien"]) and prix_aberrants.est_aberrant(float(r["prix"]) + float(r.get("fdp") or 0), tbe.get(r["isbn13"])):
            continue
        lot = lots.get(r["lien"])
        if lot:
            for isbn, part in repartir_lot(float(r["prix"]), lot):
                if round(part, 2) >= 0.01:          # une part arrondie à 0 n'est pas un prix : le livre n'est pas coté par ce lot
                    groupes.setdefault((isbn, r["etat"], quand(r)), []).append(round(part, 2))
            continue
        groupes.setdefault((r["isbn13"], r["etat"], quand(r)), []).append(float(r["prix"]))
    return [{"isbn13": i, "date": d, "etat": e, "nb_annonces": len(p), "prix_min": f"{min(p):.2f}",
             "prix_median": f"{statistics.median(p):.2f}", "prix_max": f"{max(p):.2f}"}
            for (i, e, d), p in sorted(groupes.items())]


def reagreger(dossier=None, lots=None):
    """Recalcule les agrégats (leboncoin-*.csv, leboncoin-vendus-*.csv, et de même pour Vinted) à partir des annonces de chaque jour, en tenant compte des lots.
    Appelé à chaque construction de la base : un lot ajouté au fichier agit sur tous les jours déjà importés."""
    dossier = Path(dossier or DOSSIER)
    lots = charger_lots() if lots is None else lots
    tbe = prix_aberrants.charger_tbe()
    corrections = corrections_annonces.lire()          # éditions corrigées ou annonces exclues par le propriétaire
    promues = corrections_annonces.promues(corrections)
    for source in SOURCES:
        jours = {f.stem[-10:] for f in dossier.glob(f"annonces-{source}-20*.csv")}
        if promues:
            jours |= {f.stem[-10:] for f in dossier.glob(f"incertaines-{source}-20*.csv")}          # une annonce incertaine rattachée à une édition devient certaine
        for jour in sorted(jours):
            lignes = list(_lire(dossier / nom_fichier("annonces", source, jour)).values())
            if promues:
                deja = {r["lien"] for r in lignes}
                lignes += [r for (lien, _), r in _lire_incertaines(dossier / nom_fichier("incertaines", source, jour)).items() if lien in promues and lien not in deja]
            if lignes:
                _ecrire(dossier / nom_fichier("agregat", source, jour), COLONNES_AGREGAT, _agreger(corrections_annonces.corriger(lignes, corrections), jour, lots, datees=True, tbe=tbe))
        for fic in sorted(dossier.glob(f"vendus-{source}-20*.csv")):
            jour = fic.stem[-10:]
            _ecrire(dossier / nom_fichier("agregat_vendus", source, jour), COLONNES_AGREGAT, _agreger(corrections_annonces.corriger(_lire(fic).values(), corrections), jour, lots, tbe=tbe))


def importer(corps, aujourdhui=None, dossier=None, connues=None):
    """Importe le relevé. Renvoie un compte rendu {'acceptees', 'refusees', 'jours', 'raisons'}."""
    aujourdhui = aujourdhui or date.today()
    dossier = Path(dossier or DOSSIER)
    if connues is None:
        with open(editions.BASE, newline="", encoding="utf-8") as f:
            connues = {r["isbn13"] for r in csv.DictReader(f)}
    lignes = list(csv.DictReader(io.StringIO(extraire_csv(corps))))
    bilan = {"acceptees": 0, "refusees": 0, "a_verifier": 0, "jours": [], "raisons": {}, "etapes": enregistrer_etapes(extraire_etapes(corps), dossier)}
    if len(lignes) > MAX_LIGNES:
        bilan["refusees"] = len(lignes)
        bilan["raisons"]["trop de lignes"] = len(lignes)
        return bilan
    par_jour, a_verifier = {}, {}
    for r in lignes:
        ok, raison = valider(r, aujourdhui, connues)
        if ok is None:
            bilan["refusees"] += 1
            bilan["raisons"][raison] = bilan["raisons"].get(raison, 0) + 1
        elif ok["verif"]:
            bilan["acceptees"] += 1
            bilan["a_verifier"] += 1
            a_verifier.setdefault((ok["trouvee_par"], ok["date"]), []).append(ok)
        else:
            bilan["acceptees"] += 1
            par_jour.setdefault((ok["trouvee_par"], ok["date"]), []).append(ok)
    for (source, jour), nouvelles in sorted(a_verifier.items()):          # hors cote : seulement un fichier d'annonces, lu par la fiche
        fichier = dossier / nom_fichier("incertaines", source, jour)
        gardees = _lire_incertaines(fichier)
        for r in nouvelles:
            gardees[(r["lien"], r["isbn13"])] = r
        dossier.mkdir(parents=True, exist_ok=True)
        _ecrire(fichier, COLONNES_ANNONCES, list(gardees.values()))
        if jour not in bilan["jours"]:
            bilan["jours"].append(jour)
    for (source, jour), nouvelles in sorted(par_jour.items()):
        actives = _lire(dossier / nom_fichier("annonces", source, jour))
        vendues = _lire(dossier / nom_fichier("vendus", source, jour))
        retirees = _lire(dossier / nom_fichier("retires", source, jour))
        for r in nouvelles:                              # la ligne la plus récente d'une annonce l'emporte ; vendue, elle quitte les actives
            if r["statut"] == "vendu":
                actives.pop(r["lien"], None)
                vendues[r["lien"]] = {**r, "heure": (vendues.get(r["lien"]) or {}).get("heure") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
            elif r["statut"] == "retire":
                actives.pop(r["lien"], None)
                retirees[r["lien"]] = r
            elif r["lien"] not in vendues and r["lien"] not in retirees:
                actives[r["lien"]] = r
        dossier.mkdir(parents=True, exist_ok=True)
        _ecrire(dossier / nom_fichier("annonces", source, jour), COLONNES_ANNONCES, list(actives.values()))
        _ecrire(dossier / nom_fichier("vendus", source, jour), COLONNES_VENDUS, list(vendues.values()))
        _ecrire(dossier / nom_fichier("retires", source, jour), COLONNES_ANNONCES, list(retirees.values()))
        lots = charger_lots()
        tbe = prix_aberrants.charger_tbe()
        _ecrire(dossier / nom_fichier("agregat", source, jour), COLONNES_AGREGAT, _agreger(actives.values(), jour, lots, datees=True, tbe=tbe))
        _ecrire(dossier / nom_fichier("agregat_vendus", source, jour), COLONNES_AGREGAT, _agreger(vendues.values(), jour, lots, tbe=tbe))
        if jour not in bilan["jours"]:
            bilan["jours"].append(jour)
    return bilan


def compte_rendu(b):
    if not b["acceptees"] and not b["refusees"]:
        return "Aucune ligne reconnue dans ce relevé." + (f" Validation par étape : {b['etapes']} jour(s) enregistré(s)." if b.get("etapes") else "")
    texte = f"**{b['acceptees']}** annonce(s) importée(s)" + (f" (dont {b['a_verifier']} à vérifier)" if b.get("a_verifier") else "") + f", **{b['refusees']}** refusée(s)."
    if b["raisons"]:
        texte += " Raisons : " + ", ".join(f"{k} ({v})" for k, v in sorted(b["raisons"].items(), key=lambda kv: -kv[1])) + "."
    if b["jours"]:
        texte += " Jours : " + ", ".join(b["jours"]) + "."
    if b.get("etapes"):
        texte += f" Validation par étape : {b['etapes']} jour(s) enregistré(s)."
    return texte


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--aujourdhui", type=date.fromisoformat, default=date.today())
    a = p.parse_args()
    bilan = importer(os.environ.get("CORPS", ""), a.aujourdhui)
    print(compte_rendu(bilan))
    return 0 if bilan["acceptees"] or not bilan["refusees"] else 1


if __name__ == "__main__":
    sys.exit(main())
