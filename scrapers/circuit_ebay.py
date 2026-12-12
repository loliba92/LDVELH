"""Circuit des annonces eBay, transposé de celui de Vinted (lbc-cote, vinted/veille.py et config/notifier.py).

Phase 1, sans ouvrir l'annonce : le titre désigne un livre et une édition (rapprochement du bot) ; sinon la photo est comparée aux jaquettes, lue par OCR
(ISBN imprimé, titre en bloc), puis, au besoin, la page est lue (description et caractéristiques de l'annonce, plafond du jour).
Phase 2, la page lue : elle tranche le doute de la phase 1, elle ne fait jamais trouver un livre.
Une annonce qui n'est ni réglée par le titre ni par la photo, et dont la page n'a pas pu être lue (plafond atteint), n'est pas retenue : elle revient au relevé suivant."""
import re
import sys
import time
from urllib.parse import quote

import requests

import isbn_bot as isbn
import jaquette_bot as jaquette
import rapprochement_bot as cote

OUVERTURES_MAX = 300          # pages d'annonces ouvertes au plus par jour
PHOTOS_MAX_PAR_JOUR = 500     # annonces dont la photo est lue au plus par jour (les moins chères d'abord) ; les autres reviennent au relevé suivant
EDITIONS_POSSIBLES_MAX = 5    # une annonce d'édition incertaine est rattachée à deux à cinq éditions au plus
PART_TITRE_SEUL = 0.4         # au plus 40 % des photos du jour pour les annonces dont le titre ne désigne aucun livre (comme le bot)
PAUSE_PHOTOS = 1.0            # secondes entre deux photos téléchargées
PAUSE_PAGES = 1.0             # secondes entre deux pages ouvertes
URL_ARTICLE = "https://api.ebay.com/buy/browse/v1/item/{id}"
MOTS_LIVRE = re.compile(r"(?<![a-z])(livres?|tomes?|romans?|heros|ldvelh|lvelh|gamebook|dont vous etes|loup solitaire|defis fantastiques|sorcellerie|quete du graal|oeil noir|sorcier|bd|fiction)(?![a-z])")
MOTS_EXCLUS = ("vinyle", "vinyles", "33 tours", "45 tours")


class QuotaPage(Exception):
    """eBay refuse l'ouverture d'une annonce (429 ou 403) : plus aucune page ce jour."""


def parle_de_livre(titre):
    return bool(MOTS_LIVRE.search(cote.normaliser(titre)))


def est_exclue(titre):
    sujet = f" {cote.normaliser(titre)} "
    return any(f" {m} " in sujet for m in MOTS_EXCLUS)


def photos(item):
    """Adresses des trois premières photos de l'annonce (celle de la recherche, puis les suivantes)."""
    urls = [((item.get("image") or {}).get("imageUrl"))] + [(x or {}).get("imageUrl") for x in (item.get("additionalImages") or [])]
    sortie = []
    for u in urls:
        if isinstance(u, str) and u.startswith("https://") and u not in sortie:
            sortie.append(u)
    return sortie[:jaquette.PHOTOS_MAX]


def bloc(catalogue, titre, corps=""):
    """Ce que le titre (et la page, si lue) dit du livre : éditions, édition supposée, candidates pour la photo (comme `_bloc_cote` du bot)."""
    r = catalogue.chercher(titre or "", corps or "")
    if r.certitude == "aucune":
        return {"r": r, "trouve": False, "supposee": False, "candidats": [], "titre_seul": False}
    titre_seul = r.confiance != "forte"
    candidats = []
    if len(r.toutes_editions) >= 1 and (not titre_seul or 1 <= len(r.editions) <= EDITIONS_POSSIBLES_MAX):
        if (r.precision == "version" and not r.supposee) or r.supposee or len(r.editions) > 1 or titre_seul:
            candidats = r.toutes_editions
    return {"r": r, "trouve": True, "supposee": bool(r.supposee), "candidats": candidats, "titre_seul": titre_seul}


def titre_suffit(b):
    """Le titre seul donne une édition précise (non supposée) : l'annonce est réglée sans photo ni page."""
    return b["trouve"] and not b["supposee"] and bool(b["r"].editions)


def livre_du_titre(catalogue, titre):
    """Identifiant du livre que le titre seul désigne, ou None (titre générique, inconnu ou plusieurs livres)."""
    r = catalogue.chercher(titre or "", "")
    editions = r.editions or r.toutes_editions
    if r.certitude == "aucune" or r.plusieurs_livres or not editions:
        return None
    return editions[0].get("livre_id") or editions[0].get("isbn13")


def classe_photo(r):
    """« confirmee », « ecartee » ou « semi » d'après la comparaison de la photo (même règle que le bot)."""
    return "confirmee" if (r.get("nette") and r.get("meilleure")) else ("ecartee" if r.get("sans_rapport") else "semi")


def reconnaitre_photo(item, catalogue, titre, http=requests):
    """Compare la première photo aux jaquettes des éditions candidates. {"classe", "jaquette"} ou None si la photo ne peut pas être comparée."""
    urls = photos(item)
    if not jaquette.disponible() or not urls:
        return None
    b = bloc(catalogue, titre)
    if not b["candidats"]:
        return None
    isbn_texte = b["r"].editions[0]["isbn13"] if b["r"].certitude == "isbn" and b["r"].editions else ""
    candidats = [{**e, "version": e.get("version") or e["isbn13"]} for e in b["candidats"]]
    time.sleep(PAUSE_PHOTOS)
    r = jaquette.reconnaitre(urls[0], candidats, isbn_texte, None, titre_seul=b["titre_seul"], http=http)
    if r is None:
        return None
    classe = classe_photo(r)
    if classe == "ecartee" and cote.cite_le_genre(titre or "", ""):          # le titre cite le genre : la première photo n'est peut-être pas la couverture
        classe = "semi"
    return {"classe": classe, "jaquette": r}


def reconnaitre_au_catalogue(item, catalogue, titre, http=requests):
    """Titre qui ne désigne aucun livre mais cite le genre : la photo décide (ISBN imprimé, titre lu en bloc, jaquette). {"classe", "jaquette", "livre"} ou None."""
    urls = photos(item)
    if not jaquette.disponible() or not urls or not cote.cite_le_genre(titre or "", "") or cote.est_un_lot(titre or ""):
        return None
    larges = [{**e, "version": e["isbn13"]} for e in catalogue.editions if e.get("isbn13") and e.get("couverture")]
    if not larges:
        return None
    texte = f" {cote.normaliser(titre)} "
    citees = [e for e in larges if e.get("serie") and cote.serie_precise(e["serie"]) and f" {cote.normaliser(e['serie'])} " in texte]
    time.sleep(PAUSE_PHOTOS)
    lu = jaquette.lecture_immediate(urls, citees or larges, larges, catalogue.par_isbn.get, http=http)
    if lu is None and citees:          # rien d'imprimé à lire : la photo est comparée aux jaquettes de la série citée seulement
        lu = jaquette.reconnaitre(urls[0], citees, "", None, titre_seul=True, http=http)
        if lu is not None and not (lu.get("nette") and lu.get("meilleure")):
            lu = None
    if lu is None or lu.get("plusieurs_livres_photo"):
        return None
    code = lu.get("meilleure") if lu.get("nette") else (lu.get("livre_ocr") or [None])[0]
    e = catalogue.par_isbn.get(code) if code else None
    if not e:
        return None
    return {"classe": "confirmee" if lu.get("nette") else "semi", "jaquette": lu, "livre": e.get("livre_id") or e.get("isbn13")}


def isbn_du_meme_livre(catalogue, corps, isbn_cherche):
    cherche = catalogue.par_isbn.get(isbn_cherche or "")
    if not cherche:
        return []
    livre = cherche.get("livre_id") or cherche.get("isbn13")
    return [i for i in isbn.isbn_dans_texte(corps or "") if ((catalogue.par_isbn.get(i) or {}).get("livre_id") or i) == livre]


def verdict_page(catalogue, titre, corps, candidat, photo_seule):
    """Phase 2, la page lue : (accepter, raison). Un ISBN-13 absent du catalogue écarte l'annonce ; la fiche ne doit pas désigner un autre livre que le candidat."""
    isbns = isbn.isbn_dans_texte(corps or "")
    if isbns and not cote.est_un_lot(titre or "") and not any(catalogue.par_isbn.get(i) for i in isbns):
        return False, f"l'ISBN {isbns[0]} de la fiche n'est pas au catalogue"
    r = catalogue.chercher(titre or "", corps or "")
    editions = (r.toutes_editions or r.editions) if r.certitude != "aucune" else []
    livres = {e.get("livre_id") or e.get("isbn13") for e in editions}
    if candidat and livres and candidat not in livres:
        return False, "la fiche désigne un autre livre que le candidat"
    if candidat and not livres and photo_seule:
        return False, "la fiche ne confirme pas le livre vu sur la photo"
    return True, ""


def ouvrir(item_id, token, http=requests):
    """Texte de la page d'une annonce : description et caractéristiques (ISBN…). Lève QuotaPage si eBay refuse ; renvoie None si la page est introuvable."""
    r = http.get(URL_ARTICLE.format(id=quote(item_id, safe="")), headers={"Authorization": f"Bearer {token}", "X-EBAY-C-MARKETPLACE-ID": "EBAY_FR"}, timeout=30)
    if r.status_code in (403, 429):
        raise QuotaPage(str(r.status_code))
    if r.status_code != 200:
        return None
    d = r.json()
    aspects = " ".join(f"{a.get('name', '')} {a.get('value', '')}" for a in (d.get("localizedAspects") or []))
    return " ".join(str(d.get(k) or "") for k in ("title", "shortDescription", "description")) + " " + aspects


def edition_choisie(catalogue, titre, corps, photo):
    """ISBN de l'édition retenue : l'ISBN de la page, sinon l'édition unique du titre, sinon celle que la photo désigne, sinon l'édition par défaut (V1)."""
    r = catalogue.chercher(titre or "", corps or "")
    if r.certitude != "aucune" and r.editions:
        if r.certitude == "isbn" or len(r.editions) == 1:
            return r.editions[0]["isbn13"]
        if photo and photo.get("meilleure") and any(e.get("isbn13") == photo["meilleure"] or e.get("version") == photo["meilleure"] for e in r.editions):
            return next(e["isbn13"] for e in r.editions if photo["meilleure"] in (e.get("isbn13"), e.get("version")))
        return cote.edition_par_defaut(r.editions).get("isbn13")
    if photo and photo.get("meilleure") and catalogue.par_isbn.get(photo["meilleure"]):
        return photo["meilleure"]
    return None


def prix_total(item):
    try:
        return float((item.get("price") or {}).get("value"))
    except (TypeError, ValueError):
        return 0.0


def classer(pool, catalogue, token, connues=None, rejetees=None, http=requests, ouvertures=OUVERTURES_MAX, lot=None, photos_max=PHOTOS_MAX_PAR_JOUR):
    """Passe les annonces du balayage dans le circuit. Renvoie ({isbn: [annonces]}, bilan, rejetees).
    `connues` : {numéro: isbn} des annonces déjà rattachées au relevé précédent (rien n'est refait) ; `rejetees` : numéros déjà écartés ; `lot(titre)` : vrai pour un lot."""
    connues, rejetees = dict(connues or {}), set(rejetees or ())
    lot = lot or cote.est_un_lot
    par_isbn, bilan, a_lire = {}, {}, []
    photos_lues, photos_genre, debut = 0, 0, time.time()
    pool = dict(sorted(pool.items(), key=lambda kv: prix_total(kv[1])))          # les moins chères d'abord : ce sont celles qui peuvent être au Butin

    def noter(cle):
        bilan[cle] = bilan.get(cle, 0) + 1

    def ranger(numero, it, code):
        if code and code in catalogue.par_isbn:
            par_isbn.setdefault(code, []).append(it)
            connues[numero] = code
            return True
        return False

    for rang, (numero, it) in enumerate(pool.items(), 1):
        if rang % 100 == 0:
            print(f"  circuit : {rang} annonces sur {len(pool)}, {photos_lues} photos lues, {int(time.time() - debut)} s", flush=True)
        titre = it.get("title", "")
        if numero in connues:
            ranger(numero, it, connues[numero]); noter("déjà rattachée"); continue
        if numero in rejetees:
            noter("déjà écartée"); continue
        if est_exclue(titre) or lot(titre) or not (parle_de_livre(titre) or catalogue.chercher(titre, "").certitude != "aucune"):
            rejetees.add(numero); noter("écartée par le titre"); continue
        livre = livre_du_titre(catalogue, titre)
        b = bloc(catalogue, titre)
        if livre:
            if titre_suffit(b):
                if ranger(numero, it, edition_choisie(catalogue, titre, "", None)):
                    noter("réglée par le titre")
                continue
            if photos_lues >= photos_max:
                noter("photo reportée (plafond du jour)"); continue
            photos_lues += 1
            r = reconnaitre_photo(it, catalogue, titre, http)
            if r is None:
                a_lire.append((numero, it, livre, False, None)); continue
            if r["classe"] == "confirmee":
                if ranger(numero, it, r["jaquette"]["meilleure"] if catalogue.par_isbn.get(r["jaquette"]["meilleure"]) else edition_choisie(catalogue, titre, "", r["jaquette"])):
                    noter("réglée par la photo")
            elif r["classe"] == "ecartee":
                rejetees.add(numero); noter("photo sans rapport")
            else:
                a_lire.append((numero, it, livre, False, r["jaquette"]))
            continue
        if cote.cite_le_genre(titre, ""):
            if photos_lues >= photos_max or photos_genre >= PART_TITRE_SEUL * photos_max:
                noter("photo reportée (plafond du jour)"); continue
            photos_lues += 1
            photos_genre += 1
        r = reconnaitre_au_catalogue(it, catalogue, titre, http) if cote.cite_le_genre(titre, "") else None
        if r is None:
            rejetees.add(numero); noter("ni le titre ni la photo ne reconnaissent un livre"); continue
        if r["classe"] == "confirmee" and ranger(numero, it, r["jaquette"]["meilleure"]):
            noter("réglée par la photo (catalogue)"); continue
        a_lire.append((numero, it, r["livre"], True, r["jaquette"]))
    # Pages : par prix croissant, dans le plafond du jour
    a_lire.sort(key=lambda x: prix_total(x[1]))
    lues = 0
    for numero, it, livre, photo_seule, jaq in a_lire:
        if lues >= ouvertures:
            noter("page non lue (plafond du jour)"); continue
        try:
            time.sleep(PAUSE_PAGES)
            corps = ouvrir(it.get("itemId", ""), token, http)
        except QuotaPage as e:
            print(f"  ouverture d'annonce refusée ({e}) : plus aucune page ce jour", file=sys.stderr)
            ouvertures = lues
            noter("page non lue (refus d'eBay)"); continue
        except requests.RequestException:
            noter("page non lue (erreur réseau)"); continue
        lues += 1
        if corps is None:
            rejetees.add(numero); noter("page introuvable"); continue
        accepte, _raison = verdict_page(catalogue, it.get("title", ""), corps, livre, photo_seule)
        if not accepte:
            rejetees.add(numero); noter("rejetée après lecture de la page"); continue
        if ranger(numero, it, edition_choisie(catalogue, it.get("title", ""), corps, jaq)):
            noter("réglée par la page")
        else:
            rejetees.add(numero); noter("page sans édition")
    bilan["pages ouvertes"] = lues
    bilan["photos lues"] = photos_lues
    return par_isbn, bilan, rejetees
