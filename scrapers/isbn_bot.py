"""Repris du bot (lbc-cote, config/isbn.py), sans la lecture de texte de macOS.

ISBN : validation, conversion, lecture dans un texte et sur le code-barres d'une photo.

Un ISBN-13 commence par 978 ou 979 et porte une clé de contrôle ; un ISBN-10 aussi (clé en X possible).
Une lecture qui ne passe pas ce contrôle est écartée.

Le code-barres d'un livre est un EAN-13 : c'est l'ISBN-13 sans son tiret. Lecture avec OpenCV (`cv2.barcode`),
facultative : sans OpenCV, `lire_code_barre` renvoie "".
Quand les barres sont trop petites pour être décodées, `lire_isbn_imprimes` lit les chiffres imprimés dessous (OCR `rapidocr-onnxruntime`, facultatif).
"""

import re

_ISBN_TEXTE = re.compile(r"(?<![0-9X])(?:97[89][-\s]?)?[0-9][-\s]?[0-9]{1,5}[-\s]?[0-9]{1,7}[-\s]?[0-9]{1,6}[-\s]?[0-9X](?![0-9X])", re.I)


def _nettoyer(texte):
    return re.sub(r"[^0-9X]", "", str(texte or "").upper())


def valider_isbn13(isbn):
    chiffres = _nettoyer(isbn)
    if len(chiffres) != 13 or not chiffres.isdigit() or chiffres[:3] not in ("978", "979"):
        return ""
    somme = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(chiffres[:12]))
    return chiffres if (10 - somme % 10) % 10 == int(chiffres[12]) else ""


def valider_isbn10(isbn):
    caracteres = _nettoyer(isbn)
    if len(caracteres) != 10 or not re.fullmatch(r"[0-9]{9}[0-9X]", caracteres):
        return ""
    somme = sum(int(c) * (10 - i) for i, c in enumerate(caracteres[:9]))
    controle = 10 if caracteres[9] == "X" else int(caracteres[9])
    return caracteres if (11 - somme % 11) % 11 == controle else ""


def isbn10_vers_isbn13(isbn10):
    isbn10 = valider_isbn10(isbn10)
    if not isbn10:
        return ""
    base = "978" + isbn10[:9]
    somme = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(base))
    return base + str((10 - somme % 10) % 10)


def isbn_dans_texte(texte):
    """ISBN-13 valides trouvés dans un texte (sans doublon, dans l'ordre), même écrits avec des tirets ou des espaces."""
    trouves = {}
    for m in _ISBN_TEXTE.finditer(str(texte or "")):
        chiffres = _nettoyer(m.group(0))
        isbn13 = valider_isbn13(chiffres) or (isbn10_vers_isbn13(chiffres) if len(chiffres) == 10 else "")
        if isbn13:
            trouves[isbn13] = None
    return list(trouves)


MARGES = ((0.5, 1.0), (0.2, 0.5), (1.0, 1.0))   # marges autour des barres repérées, proportionnelles à leur taille


def _zones(gris, detecteur):
    """Zones où chercher le code : d'abord autour des barres repérées, puis l'image entière et son bas."""
    import cv2

    ok, boites = detecteur.detect(gris)
    h, w = gris.shape[:2]
    for boite in (boites if ok and boites is not None else []):
        x0, y0 = boite.min(axis=0)
        x1, y1 = boite.max(axis=0)
        for marge_x, marge_y in MARGES:   # les chiffres imprimés sous les barres sont dans la marge verticale
            dx, dy = int((x1 - x0) * marge_x) + 5, int((y1 - y0) * marge_y) + 5
            yield gris[max(0, int(y0) - dy):min(h, int(y1) + dy), max(0, int(x0) - dx):min(w, int(x1) + dx)]
    yield gris
    yield gris[h // 2:]


def lire_code_barre(image):
    """ISBN-13 lu sur le code-barres d'une image OpenCV (BGR), ou "" si rien de valide n'est trouvé."""
    try:
        import cv2
    except Exception:  # noqa: BLE001 - OpenCV absent : pas de lecture
        return ""
    if not hasattr(cv2, "barcode_BarcodeDetector") or image is None:
        return ""
    gris = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
    detecteur = cv2.barcode_BarcodeDetector()
    for zone in _zones(gris, detecteur):
        for facteur in (2, 3, 4):
            agrandie = cv2.resize(zone, None, fx=facteur, fy=facteur, interpolation=cv2.INTER_CUBIC)
            for variante in (agrandie, cv2.threshold(agrandie, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]):
                isbn = valider_isbn13(detecteur.detectAndDecode(variante)[0])
                if isbn:
                    return isbn
    return ""


def lire_codes_barres(image):
    """Tous les ISBN-13 valides lus sur les codes-barres d'une image OpenCV (BGR), sans doublon : une photo de deux livres montre deux codes."""
    try:
        import cv2
    except Exception:  # noqa: BLE001 - OpenCV absent : pas de lecture
        return []
    if not hasattr(cv2, "barcode_BarcodeDetector") or not hasattr(image, "ndim"):
        return []
    gris = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
    detecteur = cv2.barcode_BarcodeDetector()
    trouves = {}
    for facteur in (1, 2):
        grande = gris if facteur == 1 else cv2.resize(gris, None, fx=facteur, fy=facteur, interpolation=cv2.INTER_CUBIC)
        try:
            ok, lus = detecteur.detectAndDecodeMulti(grande)[:2]
        except Exception:  # noqa: BLE001 - une lecture qui échoue n'arrête pas les autres
            continue
        for texte in (lus if ok and lus is not None else ()):
            code = valider_isbn13(texte)
            if code:
                trouves[code] = None
    seul = lire_code_barre(image)          # lecture soignée d'un code isolé (zones, agrandissements)
    if seul:
        trouves[seul] = None
    if not trouves:
        for code in lire_isbn_imprimes(image):          # barres trop petites : chiffres imprimés (OCR facultatif)
            trouves[code] = None
    return list(trouves)


_ocr = None
_erreur_ocr = ""

def _moteur_ocr():
    """Moteur OCR chargé une seule fois (RapidOCR) ; None s'il n'est pas installé."""
    global _ocr, _erreur_ocr
    if _ocr is None:
        try:
            from rapidocr_onnxruntime import RapidOCR
            _ocr = RapidOCR()
        except Exception as e:  # noqa: BLE001 - module absent : pas d'OCR
            _ocr, _erreur_ocr = False, f"module rapidocr-onnxruntime indisponible ({type(e).__name__})"
    return _ocr or None


def erreur_ocr():
    """Pourquoi aucun OCR n'est disponible (vide si un OCR l'est)."""
    return "" if _moteur_ocr() is not None else _erreur_ocr


def disponible_ocr():
    return _moteur_ocr() is not None


def lire_isbn_imprimes(image):
    """ISBN-13 valides lus sur les chiffres imprimés (« ISBN 2-07-033350-7 » ou sous les barres) d'une image OpenCV (BGR). Le bas de la photo d'abord, puis l'image entière."""
    moteur = _moteur_ocr()
    if moteur is None or not hasattr(image, "ndim"):
        return []
    import cv2

    h = image.shape[0]
    for zone in (image[int(h * 0.45):], image):
        grande = cv2.resize(zone, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC) if zone.shape[1] < 1000 else zone
        try:
            lus, _ = moteur(grande)
        except Exception:  # noqa: BLE001 - une lecture qui échoue n'arrête pas les autres
            continue
        trouves = {}
        for _, texte, _ in (lus or []):          # une ligne après l'autre : deux codes voisins ne se mélangent pas
            for code in isbn_dans_texte(texte):
                trouves[code] = None
        if trouves:
            return list(trouves)
    return []


def lire_textes_image(image):
    """Lignes de texte lues par OCR sur une seule image, en une passe (la couverture d'un livre) ; agrandie quand elle est petite."""
    moteur = _moteur_ocr()
    if moteur is None or not hasattr(image, "ndim"):
        return []
    import cv2

    grande = cv2.resize(image, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC) if max(image.shape[:2]) < 1500 else image
    try:
        lus, _ = moteur(grande)
    except Exception:  # noqa: BLE001 - une photo illisible n'arrête rien
        return []
    return [t for _, t, _ in (lus or [])]


def lire_textes_photo(image):
    """Lignes de texte lues par OCR sur une photo de plusieurs livres : la photo entière, puis une grille de 2 x 4 zones agrandies (un livre par zone)."""
    moteur = _moteur_ocr()
    if moteur is None or not hasattr(image, "ndim"):
        return []
    import cv2

    h, w = image.shape[:2]
    zones = [image]
    for r in range(2):
        for c in range(4):
            zones.append(image[int(h * r * 0.5):int(h * (r + 1) * 0.5), int(w * c * 0.25):int(w * (c + 1) * 0.25)])
    import time

    lignes, debut = [], time.time()
    for zone in zones:
        if time.time() - debut > 60:          # une photo ne bloque jamais la lecture plus d'une minute
            break
        grande = cv2.resize(zone, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC) if max(zone.shape[:2]) < 1500 else zone
        try:
            lus, _ = moteur(grande)
        except Exception:  # noqa: BLE001 - une zone illisible n'arrête pas les autres
            continue
        lignes += [t for _, t, _ in (lus or [])]
    return lignes
