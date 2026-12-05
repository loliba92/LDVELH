"""Ajoute plusieurs livres à la base à partir d'une liste d'ISBN : python pipeline/importer_isbn.py liste.txt   (ou : --texte "…")

Une ligne par livre. On peut ajouter après l'ISBN, séparés par un point-virgule, la série, le numéro et le titre (tous facultatifs) :
    9791097577025 ; Fabled Lands ; 1 ; Le Royaume déchiré
    2-07-033370-1
Une ligne sans point-virgule peut aussi contenir plusieurs ISBN séparés par des espaces ou des virgules. Les tirets sont acceptés.
Un livre sans ISBN s'ajoute par son titre, puis éventuellement la série et le numéro, séparés par un point-virgule :
    Cthulhu, le pacte d'Innsmouth
    Le Royaume déchiré ; Fabled Lands ; 1
Une ligne dont le premier élément n'est pas un nombre est un titre : la fiche reçoit un identifiant « LOCAL-… » et le statut « brut ».
Un ISBN ajouté plus tard avec la même série et le même numéro complète cette fiche (voir plus bas).

La fiche vient de la BnF ; à défaut (livre récent), de la fiche de leslibraires.fr (titre, année, pages, éditeur, collection).
Un ISBN déjà dans la base est ignoré. Si la série et le numéro désignent une fiche sans ISBN (identifiant « LOCAL-… »), l'ISBN complète
cette fiche au lieu d'en créer une seconde. Le numéro de version (V1, V2…) suit les éditions déjà connues du même livre, par année.
Le prix du neuf et la disponibilité sont relevés ensuite par le lot hebdomadaire (pipeline/prix_neuf.py).
"""
import argparse
import html
import re
import sys
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import editions
import politesse
from prix_neuf import AGENT, URL

COVERS = editions.ROOT / "web" / "covers"


def ressemble_isbn(brut):
    """Vrai pour un nombre (tirets et espaces permis, X final permis) : un ISBN, même s'il est faux. Faux pour un titre."""
    return bool(re.fullmatch(r"\d+X?", re.sub(r"[\s-]", "", str(brut)).upper()))


def lire_liste(texte):
    """[{brut, serie, numero, titre}] : une entrée par ISBN trouvé, ou par titre pour une ligne sans ISBN ;
    les lignes vides et les # sont ignorées. Pour un titre, `brut` contient le titre (puis serie et numero)."""
    out = []
    texte = re.sub(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]", "", texte).replace("\u00a0", " ")   # caractères invisibles des copier-coller
    for ligne in re.split(r"[\r\n|]+", texte):          # « | » : plusieurs lignes dans un champ de lancement GitHub
        ligne = ligne.strip()
        if not ligne or ligne.startswith("#"):
            continue
        if ";" in ligne or "\t" in ligne:
            p = [x.strip() for x in re.split(r"[;\t]", ligne)] + ["", "", ""]
            if sum(1 for x in p[:3] if x and ressemble_isbn(x) and len(re.sub(r"\D", "", x)) >= 10) >= 2:   # « isbn ; isbn ; isbn » : une liste, pas série et numéro
                out += [{"brut": x, "serie": "", "numero": "", "titre": ""} for x in p if x and ressemble_isbn(x)]
                continue
            out.append({"brut": p[0], "serie": p[1], "numero": p[2], "titre": p[3]})
        else:
            mots = [t for t in re.split(r"[,\s]+", ligne) if t]
            if not any(ressemble_isbn(m) for m in mots):        # aucun nombre sur la ligne : c'est un titre, pas une liste de mots
                out.append({"brut": ligne, "serie": "", "numero": "", "titre": ""})
            else:
                out += [{"brut": t, "serie": "", "numero": "", "titre": ""} for t in mots]
    return out


def _texte_cellule(t):
    """Texte d'une cellule sans balises ; vide si le résultat n'a pas l'allure d'un nom."""
    t = re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", t)).strip()
    return t if len(t) <= 80 and "<" not in t else ""


def fiche_librairie(isbn, http=requests):
    """Fiche de leslibraires.fr : {titre, annee, pages, editeur, collection} ; None si la fiche n'existe pas."""
    r = politesse.get(URL.format(isbn=isbn), http, headers={"User-Agent": AGENT}, timeout=30, allow_redirects=True)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    h = r.text

    def g(motif):
        m = re.search(motif, h, re.S)
        return html.unescape(m.group(1)).strip() if m else ""
    titre = g(r"<title>(.*?)</title>").replace(" - Leslibraires.fr", "")
    if not titre or titre == "Leslibraires.fr":
        return None
    titre = re.sub(r"^Livre-jeu,\s*", "", titre)
    titre = re.sub(r"\s+-\s+[^-]+$", "", titre)          # « Titre - Auteur » : on garde le titre
    serie = numero = ""
    m = re.fullmatch(r"(.+?),\s*(\d{1,3}),\s*(.+)", titre)   # « Défis fantastiques, 18, L'Œil d'Émeraude »
    if m:
        serie, numero, titre = m.group(1).strip(), m.group(2), m.group(3).strip()
    return {"serie": serie, "numero": numero, "titre": titre, "annee": g(r'itemprop="datePublished" datetime="(\d{4})'), "pages": g(r'itemprop="numberOfPages">(\d+)'),
            "editeur": _texte_cellule(g(r'<th scope="row">Éditeur</th>\s*<td[^>]*>(.*?)</td>')),
            "collection": g(r'<th scope="row">Collection</th>\s*<td>\s*<a[^>]*>(.*?)</a>').title()}


def _editeur_connu(nom, rows):
    """Nom d'éditeur déjà employé dans la base quand le nom lu en est une variante (« Roman Sarbacane » -> « Sarbacane »)."""
    n = _cle(nom)
    for r in rows:
        e = _cle(r.get("editeur"))
        if e and n and (e == n or e in n or n in e):
            return r["editeur"]
    return nom


def completer_fiche(fiche, rows, isbn13, librairie):
    """Complète la notice de la BnF avec la fiche de la librairie : année et pages seulement si elles manquent ; éditeur et collection
    de la librairie (plus propres que ceux de la BnF) ; l'éditeur est ramené au nom déjà employé dans la base."""
    try:
        lib = librairie(isbn13)
    except requests.RequestException:
        lib = None
    fiche = dict(fiche or {})
    if lib:
        for k in ("annee", "pages"):
            if lib.get(k) and not fiche.get(k):
                fiche[k] = lib[k]
        for k, cle in (("editeur", "editeur"), ("collection", "collection_editeur")):
            if lib.get(k):
                fiche[cle] = lib[k]
        for k in ("titre",):
            fiche.setdefault(k, lib.get(k, ""))
    if fiche.get("editeur"):
        fiche["editeur"] = _editeur_connu(fiche["editeur"], rows)
    return fiche, bool(lib)


def _cle(t):
    return re.sub(r"\W+", " ", (t or "").casefold()).strip()


def _fiche_sans_isbn(rows, serie, numero):
    """La fiche de cette série et de ce numéro qui n'a pas encore d'ISBN (identifiant LOCAL-…), ou None."""
    if not serie or not numero:
        return None
    for r in rows:
        if str(r["id"]).startswith("LOCAL-") and _cle(r.get("serie")) == _cle(serie) and str(r.get("numero")).lstrip("0") == str(numero).lstrip("0"):
            return r
    return None


def _renommer_jaquette(ancien_id, isbn13):
    """La jaquette enregistrée sous l'identifiant de la fiche sans ISBN passe sous l'ISBN."""
    for taille in ("small", "medium"):
        src = COVERS / taille / f"{editions.cle_image(ancien_id)}.webp"
        if src.exists():
            src.rename(src.with_name(f"{isbn13}.webp"))


def numero_version(rows, livre, annee):
    """1 + nombre d'éditions déjà connues de ce livre publiées au plus tard la même année (toutes, si l'année est inconnue)."""
    memes = [r for r in rows if _cle(r.get("livre") or r.get("titre")) == _cle(livre)]
    if not annee:
        return len(memes) + 1
    return 1 + sum(1 for r in memes if not str(r.get("annee") or "").isdigit() or int(r["annee"]) <= int(annee))


def _ajouter_sans_isbn(rows, connus, e):
    """Livre ajouté par son titre : fiche « LOCAL-… » en statut brut. Renvoie (statut, identifiant, texte)."""
    titre, serie, numero = e["brut"].strip(), e["serie"], e["numero"]
    ident = ("LOCAL-" + (f"{serie}-{numero}" if serie and numero else titre)).replace(" ", "_")

    def meme_livre(r):
        if r["id"] == ident:
            return True
        if _cle(r.get("titre")) != _cle(titre):
            return False
        return not (serie and numero) or (_cle(r.get("serie")) == _cle(serie) and str(r.get("numero")).lstrip("0") == numero.lstrip("0"))
    deja = next((r for r in rows if meme_livre(r)), None)
    if deja:
        return "deja", ident, f"déjà dans la base : {deja.get('titre') or deja['id']}"
    row = {c: "" for c in editions.COLUMNS}
    row.update({"id": ident, "serie": serie, "numero": numero, "titre": titre, "livre": titre, "version": f"V{numero_version(rows, titre, '')}",
                "statut": "brut", "source": "manuel", "date_maj": editions.today()})
    rows.append(row)
    connus.add(ident)
    return "ajoute", ident, f"{titre} · {row['version']} · sans ISBN (à compléter plus tard avec l'ISBN)"


def importer(texte, base=None, bnf=editions.lookup_bnf, librairie=fiche_librairie):
    """Ajoute à la base ce qui est nouveau. Renvoie [(statut, isbn, texte)] ; statut : ajoute | deja | invalide."""
    rows = editions.load(base)
    connus = {r["id"] for r in rows}
    bilan = []
    for e in lire_liste(texte):
        if not ressemble_isbn(e["brut"]):                      # pas un ISBN : un titre, ajouté sans ISBN
            bilan.append(_ajouter_sans_isbn(rows, connus, e))
            continue
        try:
            isbn13, isbn10 = editions.normalize_isbn(e["brut"])
        except ValueError:
            bilan.append(("invalide", e["brut"], "ISBN invalide"))
            continue
        if isbn13 in connus:
            bilan.append(("deja", isbn13, "déjà dans la base"))
            continue
        local = _fiche_sans_isbn(rows, e["serie"], e["numero"])
        fiche = None
        try:
            fiche = bnf(isbn13, isbn10)
        except Exception:                                     # BnF injoignable : on essaie la librairie
            pass
        source = "bnf"
        if not fiche:
            try:
                fiche, source = librairie(isbn13), "leslibraires"
            except requests.RequestException:
                fiche = None
            fiche = fiche or {}
            if fiche.get("editeur"):
                fiche["editeur"] = _editeur_connu(fiche["editeur"], rows)
        else:                                                 # notice BnF trouvée : la librairie comble ce qui manque
            fiche, _ = completer_fiche(fiche, rows, isbn13, librairie)
        if local is not None:                                   # l'ISBN complète la fiche existante
            for k, v in fiche.items():
                if k in local and v and not local[k] and k not in ("titre", "livre"):
                    local[k] = v
            _renommer_jaquette(local["id"], isbn13)
            local.update({"id": isbn13, "isbn13": isbn13, "isbn10": isbn10, "statut": "enrichi", "date_maj": editions.today()})
            connus.add(isbn13)
            bilan.append(("complete", isbn13, f"complète la fiche n° {local['numero']} : {local['titre']}"))
            continue
        titre = e["titre"] or fiche.get("titre") or ""
        annee = str(fiche.get("annee") or "")
        row = {c: "" for c in editions.COLUMNS}
        row.update({k: v for k, v in fiche.items() if k in row and v})
        n = numero_version(rows, titre, annee) if titre else 1
        row.update({"id": isbn13, "isbn13": isbn13, "isbn10": isbn10, "serie": e["serie"] or row["serie"], "numero": e["numero"] or row["numero"],
                    "titre": titre, "livre": titre, "version": f"V{n}", "annee": annee,
                    "collection_editeur": row["collection_editeur"] or fiche.get("collection", ""),
                    "statut": "enrichi" if fiche else "brut", "source": source if fiche else "manuel", "date_maj": editions.today()})
        rows.append(row)
        connus.add(isbn13)
        manque = [n_ for n_ in ("titre", "serie", "numero") if not row[n_]]
        bilan.append(("ajoute", isbn13, f"{titre or '(titre inconnu)'} · {row['version']}" + (f" · à compléter : {', '.join(manque)}" if manque else "")))
    if any(s in ("ajoute", "complete") for s, _, _ in bilan):
        editions.save(rows, base)
    return bilan


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("fichier", nargs="?", help="fichier texte : une ligne par livre")
    ap.add_argument("--texte", help="la liste directement, lignes séparées par \\n")
    ap.add_argument("--base", default=str(editions.BASE))
    a = ap.parse_args()
    texte = a.texte.replace("\\n", "\n") if a.texte else Path(a.fichier).read_text(encoding="utf-8") if a.fichier else ""
    if not texte.strip():
        ap.error("indiquez un fichier ou --texte")
    bilan = importer(texte, a.base)
    icone = {"ajoute": "+", "complete": "~", "deja": "=", "invalide": "✗"}
    for s, isbn, t in bilan:
        print(f"{icone[s]} {isbn}  {t}")
    n = sum(1 for s, _, _ in bilan if s == "ajoute")
    c = sum(1 for s, _, _ in bilan if s == "complete")
    print(f"{n} livre(s) ajouté(s), {c} fiche(s) complétée(s), sur {len(bilan)} ligne(s) lue(s).")


if __name__ == "__main__":
    main()
