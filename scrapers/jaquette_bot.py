"""Comparaison de la photo d'une annonce avec les jaquettes du catalogue, reprise du bot (lbc-cote, config/jaquette.py) : mêmes seuils, même décision.

Changements : les jaquettes sont lues dans web/covers (pas de téléchargement) ; les files d'attente, plafonds du jour, pauses et le suivi du bot sont retirés
(le relevé eBay fixe son propre plafond) ; `reconnaitre` et `lecture_immediate` téléchargent la photo avec requests.
Composants facultatifs : opencv-python-headless (jaquettes, code-barres) et rapidocr-onnxruntime (OCR). Sans eux, le module reste inactif.
"""
import os
import re
from datetime import datetime, timezone
from pathlib import Path

import requests

import isbn_bot as isbn
import rapprochement_bot as cote

try:
    import cv2
    import numpy as np

    _OK = hasattr(cv2, "SIFT_create")
except Exception:  # noqa: BLE001 - composant absent : la fonction reste désactivée
    cv2 = np = None
    _OK = False

PHOTOS_MAX = 3
COVERS = Path(__file__).resolve().parent.parent / "web" / "covers"
TAILLE_MAX_OCTETS = 4_000_000
TAILLE_MAX_OCTETS = 4_000_000
SEUIL_INLIERS = 12      # nombre minimal de points concordants pour décider
SEUIL_RATIO = 1.6       # la meilleure édition doit compter au moins 1,6 fois plus de points que la suivante
SEUIL_NETTE_FORTE = 25  # en dessous, une correspondance nette doit aussi être compatible avec le texte lu sur la photo
SEUIL_SANS_RAPPORT = 4     # au plus ce nombre de points avec toutes les éditions : la photo n'a aucun rapport avec les jaquettes
VETO_RESSEMBLANCE = 0.4    # en dessous, la décision est refusée même si les points concordent
SEUIL_RESSEMBLANCE = 0.6   # corrélation minimale de la photo remise à plat avec la jaquette retenue
ECART_RESSEMBLANCE = 0.2   # avance minimale sur l'édition suivante
SEUIL_POINTS_SOLIDES = 200   # une couverture « nette » à mise en page faible n'est solide qu'à partir de ce nombre de points
_cache_descripteurs: dict = {}
SEUIL_AUTRE_LIVRE = 8          # points concordants à partir desquels une seconde couverture, d'un autre livre, est reconnue sur la photo
OCR_ETRANGERE_MIN = 15          # lettres lues au minimum pour juger qu'une photo montre un autre livre
LIVRES_COMPARES_MAX = 20


class Refus(Exception):
    """Le serveur d'images refuse la demande (401, 403, 429)."""


def disponible() -> bool:
    return _OK


def _telecharger(url: str, http=requests) -> bytes:
    r = http.get(url, timeout=20)
    if r.status_code in (401, 403, 429):
        raise Refus(str(r.status_code))
    if r.status_code != 200:
        raise ValueError(f"image : code {r.status_code}")
    if len(r.content) > TAILLE_MAX_OCTETS:
        raise ValueError("image trop grande")
    return r.content


def _chemin_jaquette(edition: dict) -> Path:
    for taille in ("medium", "small"):
        chemin = COVERS / taille / f"{edition['isbn13']}.webp"
        if chemin.exists():
            return chemin
    raise OSError(f"jaquette absente : {edition['isbn13']}")


def _octets_jaquette(edition: dict) -> bytes:
    return _chemin_jaquette(edition).read_bytes()


def _jaquette(edition: dict):
    """Points caractéristiques de la jaquette d'une édition (gardés en mémoire pendant le relevé)."""
    isbn_ed = edition["isbn13"]
    if isbn_ed not in _cache_descripteurs:
        _cache_descripteurs[isbn_ed] = _caracteristiques(_decoder(_octets_jaquette(edition)))
    return _cache_descripteurs[isbn_ed]


def reconnaitre(photo, editions: list, isbn_texte: str = "", version_annoncee: str | None = None, titre_seul: bool = False, http=requests) -> dict | None:
    """Reconnaissance d'une photo tout de suite : le résultat de `comparer`, ou None si elle n'a pas pu se faire (composant absent, photo illisible)."""
    if not _OK or not isinstance(photo, str) or not photo.startswith("https://") or len(editions) < 1:
        return None
    try:
        octets = _telecharger(photo, http)
        r = comparer(octets, editions, isbn_texte)
        if not r.get("nette") and not r.get("sans_rapport") and not r.get("code_barre") and not r.get("codes"):          # jaquettes non comparables : le texte de la photo départage
            if photo_etrangere(isbn.lire_textes_image(_decoder(octets)), editions):
                r["sans_rapport"], r["ocr_etrangere"] = True, True
    except Refus:
        raise
    except Exception:  # noqa: BLE001 - une photo illisible ne doit pas gêner le relevé
        return None
    r.update({"photo_n": 0, "essais": 1, "version_annoncee": version_annoncee, "le": datetime.now(timezone.utc).isoformat()})
    return r


def lecture_immediate(urls: list, editions: list, catalogue: list, connu, http=requests) -> dict | None:
    """Photo lue tout de suite (ISBN imprimé, titre lu, jaquette du livre lu). None si rien n'est lu."""
    urls = [u for u in (urls or []) if isinstance(u, str) and u.startswith("https://")]
    if not _OK or not urls or not isbn.disponible_ocr():
        return None
    try:
        return _travail_ocr(urls, editions, catalogue, connu, None, http)
    except Refus:
        raise
    except Exception:  # noqa: BLE001 - une photo illisible : rien n'est lu
        return None


def _decoder(octets: bytes):
    image = cv2.imdecode(np.frombuffer(octets, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("image illisible")
    h, w = image.shape[:2]
    if max(h, w) > 900:  # calcul plus rapide, sans perte utile
        echelle = 900 / max(h, w)
        image = cv2.resize(image, (int(w * echelle), int(h * echelle)))
    return image


def _caracteristiques(image):
    sift = cv2.SIFT_create(nfeatures=2000)
    return sift.detectAndCompute(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), None)


def _mise_en_correspondance(kp1, d1, kp2, d2):
    """(points concordants, homographie photo -> jaquette ou None)."""
    if d1 is None or d2 is None or len(kp1) < 8 or len(kp2) < 8 or len(d2) < 2:
        return 0, None
    bons = [m for m, n in cv2.BFMatcher().knnMatch(d1, d2, k=2) if m.distance < 0.75 * n.distance]
    if len(bons) < 8:
        return len(bons) // 4, None
    p1 = np.float32([kp1[m.queryIdx].pt for m in bons])
    p2 = np.float32([kp2[m.trainIdx].pt for m in bons])
    homographie, masque = cv2.findHomography(p1, p2, cv2.RANSAC, 5.0)
    return (int(masque.sum()) if masque is not None else 0), homographie


def _concordances(kp1, d1, kp2, d2) -> int:
    return _mise_en_correspondance(kp1, d1, kp2, d2)[0]


def _ressemblance(photo, jaquette_img, homographie) -> float | None:
    """Corrélation (0 à 1) entre la photo remise à plat et la jaquette : sépare deux éditions qui partagent la même illustration
    mais pas la même mise en page (titre, cadre, logos)."""
    if homographie is None:
        return None
    h, w = jaquette_img.shape[:2]
    plate = cv2.warpPerspective(photo, homographie, (w, h))
    zone = cv2.warpPerspective(np.full(photo.shape[:2], 255, np.uint8), homographie, (w, h))
    zone = cv2.erode(zone, np.ones((9, 9), np.uint8))
    if (zone > 0).mean() < 0.5:  # la photo ne couvre pas assez la jaquette pour juger
        return None
    gris = lambda im: cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), (0, 0), 1.5)
    a, b = gris(plate)[zone > 0].astype(np.float32), gris(jaquette_img)[zone > 0].astype(np.float32)
    a -= a.mean()
    b -= b.mean()
    return round(float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-6)), 3)


def _ressemblance_contours(photo, jaquette_img, homographie) -> float | None:
    """Mesure, sans effet sur les décisions : corrélation des contours (traits des lettres et des dessins) de la photo remise à plat avec ceux de la jaquette.
    Insensible aux lettres métalliques, claires sur la photo et sombres sur le scan de la jaquette."""
    if homographie is None:
        return None
    h, w = jaquette_img.shape[:2]
    plate = cv2.warpPerspective(photo, homographie, (w, h))
    zone = cv2.warpPerspective(np.full(photo.shape[:2], 255, np.uint8), homographie, (w, h))
    zone = cv2.erode(zone, np.ones((9, 9), np.uint8))
    if (zone > 0).mean() < 0.5:
        return None

    def contours(im):
        g = cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), (0, 0), 1.5).astype(np.float32)
        return np.sqrt(cv2.Sobel(g, cv2.CV_32F, 1, 0) ** 2 + cv2.Sobel(g, cv2.CV_32F, 0, 1) ** 2)
    a, b = contours(plate)[zone > 0], contours(jaquette_img)[zone > 0]
    a = a - a.mean()
    b = b - b.mean()
    return round(float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-6)), 3)


def _mesure_contours(photo, edition: dict, homographie) -> float | None:
    """Mesure des contours d'une édition ; jamais d'erreur : une mesure ne doit rien changer au tour du bot."""
    try:
        return _ressemblance_contours(photo, _decoder(_octets_jaquette(edition)), homographie)
    except Exception:  # noqa: BLE001
        return None


def _choisir_couverture(image, editions: list, caracteristiques=None) -> dict:
    """Compare la photo à la jaquette de chaque édition : scores, ressemblances, et l'édition retenue si elle est nette."""
    kp, d = caracteristiques or _caracteristiques(image)
    scores, ressemblances, contours = {}, {}, {}
    for e in editions:
        try:
            kp2, d2 = _jaquette(e)
            scores[e["version"]], homographie = _mise_en_correspondance(kp, d, kp2, d2)
            if scores[e["version"]] >= 8:
                ressemblances[e["version"]] = _ressemblance(image, _decoder(_octets_jaquette(e)), homographie)
                contours[e["version"]] = _mesure_contours(image, e, homographie)          # enregistrée à côté, jamais lue par la décision
        except Exception as erreur:  # noqa: BLE001 - une jaquette indisponible n'arrête pas les autres
            scores[e["version"]] = None
            scores.setdefault("_erreurs", []).append(f"{e['version']}: {type(erreur).__name__}")
    valeurs = {k: v for k, v in scores.items() if isinstance(v, int)}
    tri = sorted(valeurs.items(), key=lambda kv: -kv[1])
    meilleure, premier = (tri[0] if tri else (None, 0))
    second = tri[1][1] if len(tri) > 1 else 0
    nette = bool(tri) and premier >= SEUIL_INLIERS and premier >= SEUIL_RATIO * max(second, 1)
    if nette and ressemblances.get(meilleure) is not None and ressemblances[meilleure] < VETO_RESSEMBLANCE:
        nette = False  # beaucoup de points communs, mais mise en page très différente : probablement une autre édition (absente du catalogue ?)
    if not nette and tri and premier >= SEUIL_INLIERS:
        # Éditions qui partagent la même illustration : on départage par la mise en page (corrélation de la photo remise à plat)
        r = sorted(((v, c) for v, c in ressemblances.items() if c is not None), key=lambda x: -x[1])
        if r and r[0][0] == meilleure and r[0][1] >= SEUIL_RESSEMBLANCE and (len(r) < 2 or r[0][1] - r[1][1] >= ECART_RESSEMBLANCE):
            nette = True
    return {"scores": scores, "ressemblances": ressemblances, "contours": contours, "meilleure": meilleure, "nette": nette, "premier": premier, "tri": tri}


def decision_fragile(r: dict) -> bool:
    """Couverture « nette » dont la mise en page ressemble mal à la jaquette retenue (moins de SEUIL_RESSEMBLANCE) avec moins de SEUIL_POINTS_SOLIDES points :
    la page doit être lue (ISBN du vendeur) avant de valider. Une décision confirmée par un code-barres ou un texte lu n'est jamais fragile."""
    meilleure = r.get("meilleure")
    if not (r.get("nette") and meilleure) or r.get("confirmee_par") or r.get("code_barre"):
        return False
    ressemblance, points = (r.get("ressemblances") or {}).get(meilleure), (r.get("scores") or {}).get(meilleure)
    return ressemblance is not None and ressemblance < SEUIL_RESSEMBLANCE and isinstance(points, int) and points < SEUIL_POINTS_SOLIDES


def corriger_par_code_barre(resultat: dict | None, codes: list, editions: list, connu) -> dict | None:
    """Un code-barres lu sur une photo désigne une autre édition du même livre que la jaquette retenue : l'ISBN imprimé l'emporte sur la couverture.
    `connu(isbn)` renvoie l'édition du catalogue ou None. Les codes d'autres livres (lot) ne comptent pas."""
    if not resultat or not resultat.get("nette") or not resultat.get("meilleure") or not codes or connu is None:
        return resultat
    retenue = next((e for e in editions if e.get("version") == resultat["meilleure"]), None)
    if retenue is None:
        return resultat
    for code in codes:
        e = connu(code)
        if not e or code == retenue.get("isbn13") or not cote._meme_livre(e, retenue):
            continue
        version = next((x["version"] for x in editions if x.get("isbn13") == code), None)
        isbns = dict(resultat.get("isbns") or {})
        if version is None:          # édition du livre absente des candidates : l'ISBN lui sert de version
            version = code
            isbns[code] = code
        return {**resultat, "meilleure": version, "isbns": isbns, "confirmee_par": "code-barre", "code_barre": code, "jaquette_ecartee": retenue.get("isbn13")}
    return resultat


def edition_sur_photos(images: list, editions: list) -> str | None:
    """ISBN de l'édition d'un livre que les photos d'un lot montrent nettement ; None si aucune photo n'est nette ou si deux photos se contredisent."""
    if len(editions) < 2 or len({e.get("version") for e in editions}) != len(editions):
        return None
    trouvees = set()
    for image, caracteristiques in images:
        c = _choisir_couverture(image, editions, caracteristiques)
        if c["nette"] and c["meilleure"]:
            trouvees.add(next(e["isbn13"] for e in editions if e["version"] == c["meilleure"]))
    return trouvees.pop() if len(trouvees) == 1 else None


def comparer(photo: bytes, editions: list, isbn_texte: str = "") -> dict:
    """Score (points concordants) de la photo contre chaque édition, plus la décision prudente.
    `isbn_texte` : ISBN écrit dans l'annonce. Si le code-barres de la photo le confirme, les couvertures ne sont pas comparées."""
    image = _decoder(photo)
    codes = isbn.lire_codes_barres(image)          # tous les codes de la photo : deux livres, deux codes
    if isbn_texte and isbn.lire_code_barre(image) == isbn_texte:
        version = next((e["version"] for e in editions if e.get("isbn13") == isbn_texte), None)
        if version:
            return {"algo": 2, "sans_rapport": False, "scores": {}, "ressemblances": {}, "meilleure": version, "nette": True,
                    "isbns": {e["version"]: e["isbn13"] for e in editions}, "code_barre": isbn_texte, "confirmee_par": "code-barre", "codes": codes}
    couvertures = _choisir_couverture(image, editions)
    scores, ressemblances, meilleure, nette, premier, tri = (couvertures[k] for k in ("scores", "ressemblances", "meilleure", "nette", "premier", "tri"))
    # Code-barres au dos : un ISBN valide qui figure dans le catalogue désigne l'édition sans comparer les couvertures
    code = isbn.lire_code_barre(image)
    version_du_code = next((e["version"] for e in editions if e.get("isbn13") == code), None) if code else None
    if version_du_code:
        meilleure, nette = version_du_code, True
    etrangere = False
    if nette and not version_du_code and (premier < SEUIL_NETTE_FORTE or ressemblances.get(meilleure) is None):          # correspondance faible ou mise en page invérifiable : le texte de la photo doit être celui du livre
        retenue = next((e for e in editions if e["version"] == meilleure), None)
        if retenue is not None and photo_etrangere(isbn.lire_textes_image(image), [retenue]):
            nette, etrangere = False, True
    resultat = {"algo": 2, "sans_rapport": etrangere or ((not nette) and (premier <= SEUIL_SANS_RAPPORT) and bool(tri)), "scores": scores, "ressemblances": ressemblances, "contours": couvertures.get("contours", {}), "meilleure": meilleure if nette else None, "nette": nette,
                "isbns": {e["version"]: e["isbn13"] for e in editions}, "code_barre": code, "codes": codes}
    if etrangere:
        resultat["ocr_etrangere"] = True
    return resultat


def livres_distincts(codes, connu) -> list:
    """Un ISBN par livre différent du catalogue parmi `codes` (les éditions d'un même livre comptent pour un). `connu(isbn)` renvoie l'édition ou None."""
    livres = []
    for code in codes:
        e = connu(code) if connu else None
        if e and not any(cote._meme_livre(e, autre) for _, autre in livres):
            livres.append((code, e))
    return [code for code, _ in livres]


def mentions_imprimees(lignes) -> list:
    """[(année, texte brut lu)] : la première année qui suit chaque mention « achevé d'imprimer », « dépôt légal », « copyright »… sur le texte d'une photo."""
    texte = " ".join(str(l) for l in lignes or [])
    sortie = []
    for m in MOTS_DATE_IMPRESSION.finditer(texte):
        suite = texte[m.end():m.end() + 60]
        trouvee = ANNEE_LUE.search(suite)
        if trouvee and int(trouvee.group(1)) not in [a for a, _ in sortie]:
            sortie.append((int(trouvee.group(1)), (texte[m.start():m.end()] + suite[:trouvee.end()]).strip()))
    return sortie


def annees_imprimees(lignes) -> list:
    """Années lues juste après une mention d'impression (voir mentions_imprimees)."""
    return [a for a, _ in mentions_imprimees(lignes)]


def edition_par_date(lignes, editions: list) -> dict | None:
    """Édition d'après la date d'impression lue : la plus récente dont l'année est antérieure ou égale à cette date (une réimpression garde son édition).
    Rien si aucune date n'est lue, si les éditions n'ont pas des années différentes, ou si la date précède toutes les éditions."""
    annees = annees_imprimees(lignes)
    connues = [e for e in editions if isinstance(e.get("annee"), int)]
    if not annees or len(connues) < 2 or len({e["annee"] for e in connues}) < 2:
        return None
    date = max(annees)
    avant = [e for e in connues if e["annee"] <= date]
    if not avant:
        return None
    derniere = max(e["annee"] for e in avant)
    choix = [e for e in avant if e["annee"] == derniere]
    return choix[0] if len(choix) == 1 else None


def completer_par_texte_imprime(resultat: dict, photos: list, editions: list) -> dict:
    """Comparaison des jaquettes pas nette : le texte des photos (la 4e de couverture surtout) est lu par OCR. Un ISBN imprimé d'une édition candidate la désigne ;
    sinon la date d'impression est comparée à l'année de chaque édition. Les photos ne sont lues qu'ici (jamais quand la jaquette est nette)."""
    if resultat is None or resultat.get("nette") or not photos or not isbn.disponible_ocr():
        return resultat
    lignes = []
    try:
        for octets in photos[:PHOTOS_MAX]:
            image = _decoder(octets)
            lus = isbn.lire_textes_image(image)
            lignes += lus
            codes = set(isbn.isbn_dans_texte(" ".join(str(l) for l in lus))) | set(isbn.lire_isbn_imprimes(image))
            trouvee = next((e for e in editions if e.get("isbn13") in codes), None)
            if trouvee:
                return {**resultat, "nette": True, "sans_rapport": False, "meilleure": trouvee["version"], "confirmee_par": "isbn imprimé (OCR)", "isbn_lu": trouvee["isbn13"]}
    except Exception:  # noqa: BLE001 - une photo illisible : la comparaison reste telle quelle
        return resultat
    trouvee = edition_par_date(lignes, editions)
    if trouvee:
        annee, brut = max(mentions_imprimees(lignes))
        return {**resultat, "nette": True, "sans_rapport": False, "meilleure": trouvee["version"], "confirmee_par": "date d'impression (OCR)", "date_imprimee": annee, "date_brute": brut[:80]}
    return resultat


def photo_etrangere(lignes: list, editions: list) -> bool:
    """Le texte lu sur la photo décrit un autre livre : assez de texte, ni ISBN connu, ni formule ou mot du genre, ni titre d'une édition candidate."""
    brut = " ".join(lignes or [])
    if len(re.sub(r"[^A-Za-zÀ-ÿ]", "", brut)) < OCR_ETRANGERE_MIN:
        return False
    if isbn.isbn_dans_texte(brut) or cote.cite_le_genre(brut):
        return False
    texte = cote.normaliser(brut).replace(" ", "")
    for e in editions:
        mots = [m for m in cote.normaliser(cote.sans_formule(e.get("titre"))).split() if len(m) >= 4]
        if mots and sum(1 for m in mots if m in texte) * 2 >= len(mots):
            return False
    return True


def lire_texte_annonce(images: list, catalogue: list, connu) -> dict:
    """OCR des photos d'une annonce du genre dont le titre ne désigne aucun livre : un ISBN imprimé (édition exacte), sinon le titre du livre lu sur la couverture
    (livre identifié, édition à préciser). La formule du genre imprimée sur les couvertures est ignorée. `catalogue` : toutes les éditions ; `connu(isbn)` : l'édition ou None.
    Renvoie {"isbn_imprime": ISBN ou "", "livre_isbns": ISBN des éditions du livre lu, "lignes": texte lu}."""
    candidats = [{**e, "titre": cote.sans_formule(e.get("titre"))} for e in catalogue if len(cote.sans_formule(e.get("titre"))) >= 4]
    lignes = []
    resultat = {"isbn_imprime": "", "livre_isbns": [], "plusieurs_livres": [], "lignes": lignes}
    for image in images:
        lus = [cote.sans_formule(l) for l in isbn.lire_textes_image(image)]
        lignes += [l for l in lus if l]
        codes = [c for l in lus for c in isbn.isbn_dans_texte(l) if connu(c)]
        if codes:
            resultat["isbn_imprime"] = codes[0]
            return resultat
        trouves = cote.livres_manquants(lignes, candidats, [], 1, connu)
        if trouves and not cote.titre_en_bloc(cote.sans_formule((connu(trouves[0]) or {}).get("titre")), lignes):          # le titre doit figurer en bloc sur la photo, pas en mots épars
            trouves = []
        if trouves:
            livre = connu(trouves[0])
            resultat["livre_isbns"] = [e["isbn13"] for e in catalogue if livre and e.get("livre_id") == livre.get("livre_id")] or list(trouves)
            return resultat
        for n in (2, 3, 4):          # plusieurs titres sûrs sur la photo : plusieurs livres (un lot), pas un seul
            plusieurs = cote.livres_manquants(lignes, candidats, [], n, connu)
            if plusieurs:
                resultat["plusieurs_livres"] = list(plusieurs)
                return resultat
    for image in images:          # dernier recours : les chiffres sous le code-barres, lus sur le bas de la photo agrandi
        codes = [c for c in isbn.lire_isbn_imprimes(image) if connu(c)]
        if codes:
            resultat["isbn_imprime"] = codes[0]
            return resultat
    return resultat


def une_seule_couverture(resultat: dict, editions: list) -> dict:
    """Comparaison avec tout le catalogue : si la photo montre aussi la couverture d'un autre livre, c'est un lot ou une pile, pas un seul livre : la décision est refusée."""
    if not resultat.get("nette") or not resultat.get("meilleure"):
        return resultat
    livre_de = {e["version"]: e.get("livre_id") for e in editions}
    autres = [k for k, v in (resultat.get("scores") or {}).items() if isinstance(v, int) and v >= SEUIL_AUTRE_LIVRE and livre_de.get(k) != livre_de.get(resultat["meilleure"])]
    if autres:
        resultat = {**resultat, "nette": False, "meilleure": None, "plusieurs_couvertures": [k for k in autres][:6]}
    return resultat


def _travail_ocr(urls: list, editions: list, catalogue: list, connu, version_annoncee, http=requests) -> dict | None:
    """Annonce du genre sans livre désigné : l'OCR d'abord, puis la jaquette du livre lu. Renvoie le résultat à enregistrer, ou None si l'OCR n'a rien donné
    (la comparaison avec toutes les jaquettes prend alors le relais)."""
    octets_liste, images = [], []
    for url in urls[:PHOTOS_MAX]:
        try:
            octets = _telecharger(url, http)
            images.append(_decoder(octets))
            octets_liste.append(octets)
        except Refus:
            raise
        except Exception:  # noqa: BLE001 - une photo illisible n'arrête pas les autres
            pass
    if not images:
        return None
    lu = lire_texte_annonce(images, catalogue, connu)
    base = {"algo": 2, "scores": {}, "ressemblances": {}, "sans_rapport": False, "essais": len(images), "version_annoncee": version_annoncee,
            "le": datetime.now(timezone.utc).isoformat(), "ocr": {"isbn_imprime": lu["isbn_imprime"], "livre": lu["livre_isbns"], "lignes": [str(l)[:80] for l in lu["lignes"][:40]]}}
    if lu.get("plusieurs_livres"):          # plusieurs livres sur la photo : ni un seul livre, ni la comparaison avec toutes les jaquettes
        return {**base, "nette": False, "meilleure": None, "isbns": {}, "plusieurs_livres_photo": list(lu["plusieurs_livres"]), "confirmee_par": None}
    if lu["isbn_imprime"]:
        return {**base, "nette": True, "meilleure": lu["isbn_imprime"], "isbns": {lu["isbn_imprime"]: lu["isbn_imprime"]}, "confirmee_par": "isbn imprimé (OCR)"}
    if lu["livre_isbns"]:
        du_livre = [e for e in catalogue if e["isbn13"] in set(lu["livre_isbns"])]          # une « version » par ISBN
        for octets in octets_liste:
            r = comparer(octets, du_livre, "")
            if r["nette"] and r["meilleure"]:
                return {**r, **{k: v for k, v in base.items() if k not in ("scores", "ressemblances", "sans_rapport")}, "confirmee_par": "titre lu (OCR) et jaquette"}
        return {**base, "nette": False, "meilleure": None, "isbns": {e["version"]: e["isbn13"] for e in du_livre}, "livre_ocr": list(lu["livre_isbns"]), "confirmee_par": None}
    return None
