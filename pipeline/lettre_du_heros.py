"""La lettre du héros : le point mensuel de La Cote du Héros, en PDF téléchargeable (jaquettes, V1 Gallimard les plus chers, prix qui bougent, nuage de points).

Usage : python pipeline/lettre_du_heros.py [--jour AAAA-MM-JJ] [--sortie web/lettre-du-heros-AAAA-MM.pdf]
Sources : web/data/versions.json, data/processed/cotes-historique.json (évolution sur 4 semaines) et data/processed/butin.json (nombre d'annonces par édition, pour le nuage).
Ni annonce individuelle ni lien d'annonce. Aucune demande à un site distant.
"""
import argparse
import io
import json
import sys
import tempfile
from datetime import date
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import BaseDocTemplate, Frame, Image, KeepTogether, PageTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak

sys.path.insert(0, str(Path(__file__).resolve().parent))
import guide  # noqa: E402
import guide_analyse as ga  # noqa: E402
import marche_du_mois as mm_  # noqa: E402

RACINE = Path(__file__).resolve().parent.parent
WEB = RACINE / "web"
SITE = "lacoteduheros.fr"
ETAT = mm_.ETAT                 # état « bon », comme le marché du mois
NB_V1 = 6                       # V1 Gallimard les plus chers
NB_MOUVEMENTS = 3               # hausses et baisses citées
PRIX_MIN_MOUVEMENT = 10         # un livre n'est cité parmi les mouvements que s'il vaut 10 € ou plus à l'une des deux dates
L_PAGE, H_PAGE = A4
MARGE = 16 * mm
L_CADRE = L_PAGE - 2 * MARGE


def euros(x):
    """« 133 € » à partir de 20 €, « 7,37 € » en dessous."""
    t = f"{round(x)}" if x >= 20 else f"{x:.2f}".replace(".", ",")
    return t + " €"


def charger(racine=RACINE):
    racine = Path(racine)
    lire = lambda p: json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None  # noqa: E731
    return {"versions": lire(racine / "web" / "data" / "versions.json") or [],
            "historique": lire(racine / "data" / "processed" / "cotes-historique.json") or [],
            "offre": (lire(racine / "data" / "processed" / "butin.json") or {}).get("offre", {})}


def evolutions(versions, historique):
    """{isbn13 : (cote avant, cote après)} sur 4 semaines, pour les cotes fiables (état « bon ») ; vide si l'historique est trop court."""
    periode = mm_.points(historique)
    if not periode:
        return {}
    par_date = {h["date"]: h["prix"] for h in historique}
    sortie = {}
    for v in versions:
        if not v.get("isbn13") or not mm_.fiable((v.get("prix_info") or {}).get(ETAT)):
            continue
        avant, apres = (par_date[d].get(f"{v['isbn13']}|{ETAT}") for d in periode)
        if avant and apres:
            sortie[v["isbn13"]] = (avant, apres)
    return sortie


def classement_v1(versions, evol, nombre=NB_V1):
    """Les V1 Gallimard les plus chers en bon état : [(version, cote, variation ou None)]."""
    lignes = [v for v in versions if v.get("version") == mm_.VERSION and v.get("editeur") == mm_.EDITEUR and (v.get("prix") or {}).get(ETAT)]
    lignes.sort(key=lambda v: (-v["prix"][ETAT], v.get("titre", "")))
    sortie = []
    for v in lignes[:nombre]:
        e = evol.get(v.get("isbn13"))
        sortie.append((v, v["prix"][ETAT], e[1] / e[0] - 1 if e else None))
    return sortie


def mouvements(versions, evol, nombre=NB_MOUVEMENTS):
    """([plus fortes hausses], [plus fortes baisses]) : [(version, avant, après, variation)], sur 4 semaines."""
    par_isbn = {v["isbn13"]: v for v in versions if v.get("isbn13")}
    lignes = [(par_isbn[i], a, b, b / a - 1) for i, (a, b) in evol.items() if i in par_isbn and max(a, b) >= PRIX_MIN_MOUVEMENT and abs(b / a - 1) >= 0.01]
    hausses = sorted((x for x in lignes if x[3] > 0), key=lambda x: (-x[3], x[0]["titre"]))[:nombre]
    baisses = sorted((x for x in lignes if x[3] < 0), key=lambda x: (x[3], x[0]["titre"]))[:nombre]
    return hausses, baisses


def _image(v, largeur):
    """Jaquette réduite de la version, ou None."""
    for dossier in ("small", "medium"):
        f = WEB / "covers" / dossier / f"{v.get('isbn13')}.webp"
        if f.is_file():
            octets = guide.jaquette_jpeg(f)
            if octets:
                from PIL import Image as PI
                with PI.open(io.BytesIO(octets)) as im:
                    ratio = im.height / im.width
                return Image(io.BytesIO(octets), width=largeur, height=largeur * ratio)
    return None


def _nom(v):
    n = v.get("numero")
    return f"{v.get('serie') or 'Hors série'}" + (f" {int(n)}" if n and str(n).isdigit() and int(n) > 0 else "")


def construire(donnees, sortie, jour):
    st = guide.STYLES["nuit"]
    cx = {k: HexColor(st[k]) for k in ("texte", "sourdine", "or", "filet", "fond", "grille")}
    with tempfile.TemporaryDirectory() as dossier:
        f_titre, f_titre_gras, f_texte, f_gras = guide.polices(dossier)
        base = dict(fontName=f_texte, fontSize=9.6, leading=13.2, textColor=cx["texte"])
        S = {"corps": ParagraphStyle("corps", **base), "petit": ParagraphStyle("petit", **{**base, "fontSize": 8, "leading": 10.4, "textColor": cx["sourdine"]}),
             "h1": ParagraphStyle("h1", **{**base, "fontName": f_titre_gras, "fontSize": 19, "leading": 22, "textColor": cx["or"], "spaceBefore": 4 * mm, "spaceAfter": 2 * mm}),
             "titre": ParagraphStyle("titre", **{**base, "fontName": f_titre_gras, "fontSize": 38, "leading": 40, "textColor": cx["or"], "alignment": TA_CENTER}),
             "sous": ParagraphStyle("sous", **{**base, "fontSize": 10.5, "leading": 14, "textColor": cx["sourdine"], "alignment": TA_CENTER}),
             "carte": ParagraphStyle("carte", **{**base, "fontSize": 8.4, "leading": 10.8}),
             "prix": ParagraphStyle("prix", **{**base, "fontName": f_gras, "fontSize": 10.5, "leading": 13, "textColor": cx["or"]})}
        P = lambda t, k="corps": Paragraph(t, S[k])  # noqa: E731
        versions, evol = donnees["versions"], evolutions(donnees["versions"], donnees["historique"])
        mois = f"{mm_.MOIS[jour.month - 1]} {jour.year}"
        marche = mm_.analyser(donnees["historique"], versions)
        el = [Spacer(1, 4 * mm), P("LA LETTRE DU HÉROS", "titre"), Spacer(1, 1.5 * mm), P(f"Le point mensuel sur le prix des livres dont vous êtes le héros · {mois}", "sous"),
              Spacer(1, 3 * mm), guide.Ornement(40 * mm, cx["filet"]), Spacer(1, 2 * mm)]
        el.append(P("Chaque mois, La Cote du Héros fait le tour des prix : les V1 Gallimard qui s'arrachent, les cotes qui bougent et la façon dont le marché se répartit. "
                    "Les cotes sont des estimations tirées d'annonces, de ventes et des librairies ; une annonce est un prix demandé, pas un prix payé."))
        if marche:
            el += [P("Le marché en un coup d'œil", "h1"),
                   P(f"Les V1 Gallimard cotées {mm_.PRIX_MIN} € ou plus, en bon état : cote médiane de <b>{round(marche['apres'])} €</b>, contre {round(marche['avant'])} € il y a un mois "
                     f"(<b>{mm_.pourcent(marche['pct'])}</b>, sur {marche['n']} livres).")]
            if marche["series"]:
                el.append(P("Par série : " + " · ".join(f"{s} {mm_.pourcent(p)}" for s, _, p in marche["series"]) + "."))
        top = classement_v1(versions, evol)
        if top:
            cell_l = 41 * mm
            cases = []
            for v, cote, var in top:
                im = _image(v, 28 * mm)
                suite = f" <font color='{st['sourdine']}'>({mm_.pourcent(var)} en un mois)</font>" if var is not None else ""
                cases.append([im or Spacer(1, 40 * mm), P(f"<b>{v['titre']}</b>", "carte"), P(_nom(v), "petit"), Paragraph(euros(cote) + suite, S["prix"])])
            lignes = [cases[i:i + 3] + [""] * (3 - len(cases[i:i + 3])) for i in range(0, len(cases), 3)]
            t = Table(lignes, colWidths=[L_CADRE / 3] * 3, hAlign="LEFT")
            t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 5 * mm), ("RIGHTPADDING", (0, 0), (-1, -1), 3 * mm)]))
            el += [P("Les V1 Gallimard les plus chers", "h1"), P("Les premières éditions Gallimard les mieux cotées en bon état, ce mois-ci."), Spacer(1, 2 * mm), t]
        hausses, baisses = mouvements(versions, evol)
        if hausses or baisses:
            def colonne(titre, lignes):
                bloc = [P(titre, "h1")]
                for v, a, b, p in lignes:
                    im = _image(v, 14 * mm)
                    texte = [P(f"<b>{v['titre']}</b>", "carte"), P(f"{_nom(v)}, {v.get('version')}", "petit"), P(f"de {euros(a)} à {euros(b)} · <b>{mm_.pourcent(p)}</b>", "carte")]
                    ligne = Table([[im or "", texte]], colWidths=[17 * mm, L_CADRE / 2 - 22 * mm])
                    ligne.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 3 * mm)]))
                    bloc.append(ligne)
                return bloc
            deux = Table([[colonne("Les prix qui montent", hausses), colonne("Les prix qui baissent", baisses)]], colWidths=[L_CADRE / 2] * 2, hAlign="LEFT")
            deux.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
            el += [PageBreak(), deux, P("Évolution de la cote en bon état sur quatre semaines, pour les livres dont la cote repose sur au moins 3 observations ou a été validée.", "petit")]
        pts = ga.points_editions(versions, donnees["offre"])
        if pts:
            e = ga.Echelles(pts, 100, 100)
            parts = ga.parts_zones(versions, donnees["offre"], e.med_o, e.med_c)
            ordre = sorted(ga.NUM_ZONE, key=lambda q: ga.NUM_ZONE[q])
            el += [P("Le nuage de points du marché", "h1"),
                   P("Chaque point est un livre. Plus il est à droite, plus il a d'annonces en ligne ; plus il est haut, plus il est cher. Les pointillés marquent le milieu de l'offre et le milieu des prix."),
                   Spacer(1, 1 * mm), ga.dessiner_radar(pts, (), L_CADRE, 100 * mm, f_texte, f_gras, cx), Spacer(1, 2 * mm)]
            el += [P(f"<b>Zone {ga.NUM_ZONE[q]}</b> · {ga.ZONES[q]} : {parts[q][1]} % des livres", "corps") for q in ordre]
            el += [Spacer(1, 2 * mm), P("Le nuage est une photographie du marché, pas une tendance. Il ne sert pas à comparer deux livres : chacun a son public et son tirage.", "petit")]

    def fond(canvas, doc):
        canvas.saveState()
        canvas.setFillColor(cx["fond"])
        canvas.rect(0, 0, L_PAGE, H_PAGE, stroke=0, fill=1)
        canvas.setFillColor(cx["sourdine"])
        canvas.setFont(f_texte, 7.5)
        canvas.drawString(MARGE, 9 * mm, f"La lettre du héros · {mois} · {SITE}")
        canvas.drawRightString(L_PAGE - MARGE, 9 * mm, f"Une cote est une estimation, pas un prix garanti · {doc.page}")
        canvas.restoreState()

    doc = BaseDocTemplate(str(sortie), pagesize=A4, leftMargin=MARGE, rightMargin=MARGE, topMargin=14 * mm, bottomMargin=16 * mm,
                          title=f"La lettre du héros · {mois}", author="La Cote du Héros", subject="Le point mensuel sur le prix des livres dont vous êtes le héros")
    doc.addPageTemplates([PageTemplate(id="p", frames=[Frame(MARGE, 16 * mm, L_CADRE, H_PAGE - 30 * mm, id="f", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)], onPage=fond)])
    doc.build(el)
    return doc.page


def nom_fichier(jour):
    return f"lettre-du-heros-{jour.year}-{jour.month:02d}.pdf"


FOND = "sorcier-dragon"          # illustration de la carte du flux (voir pipeline/nouvelle.py)
BASE = "https://lacoteduheros.fr/"


def publier(jour, racine=RACINE):
    """Crée le PDF du mois, la page qui le présente et l'entrée du flux RSS (par pipeline/nouvelle.py). Renvoie les chemins écrits ; liste vide si la lettre du mois existe déjà."""
    import nouvelle
    slug = f"lettre-du-heros-{jour.year}-{jour.month:02d}"
    if (Path(racine) / "web" / f"{slug}.html").exists():
        return []
    donnees = charger(racine)
    pdf = Path(racine) / "web" / nom_fichier(jour)
    construire(donnees, pdf, jour)
    mois = f"{mm_.MOIS[jour.month - 1]} {jour.year}"
    marche = mm_.analyser(donnees["historique"], donnees["versions"])
    bref = (f"Le marché en bref : cote médiane des V1 Gallimard à {mm_.PRIX_MIN} € ou plus, {round(marche['apres'])} € en bon état ({mm_.pourcent(marche['pct'])} en un mois)." if marche else "")
    texte = "\n\n".join(x for x in (
        f"La lettre du héros de {mois} est en ligne : un document de deux pages, gratuit, à télécharger et à partager.",
        "## Au sommaire\n- Les V1 Gallimard les plus chers du moment, avec leurs jaquettes\n- Les prix qui montent et qui baissent sur quatre semaines\n- Le nuage de points : où se place chaque livre, entre offre et prix",
        bref,
        f"**[Télécharger la lettre de {mois} (PDF)]({BASE}{pdf.name})**",
        "Les cotes sont des estimations tirées d'annonces, de ventes et des librairies : une annonce est un prix demandé, pas un prix payé.") if x)
    phrase = "Les V1 Gallimard les plus chers, les prix qui bougent et le nuage de points du marché."
    facebook = f"La lettre du héros de {mois} est en ligne ! {phrase} Gratuite, à télécharger et à partager.\n\n{bref}".strip()
    chemins = nouvelle.creer(f"La lettre du héros : {mois}", phrase, texte, FOND, jour.isoformat(), slug, "", facebook)
    return [f"web/{pdf.name}"] + chemins


def main(argv=None):
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--jour", default="", help="jour de la lettre AAAA-MM-JJ (par défaut aujourd'hui)")
    a.add_argument("--sortie", default="")
    a.add_argument("--publier", action="store_true", help="crée aussi la page et l'entrée du flux RSS (le 1er du mois, par guide-mensuel.yml)")
    o = a.parse_args(argv)
    jour = date.fromisoformat(o.jour) if o.jour else date.today()
    if o.publier:
        print("\n".join(publier(jour)))
        return 0
    sortie = Path(o.sortie) if o.sortie else WEB / nom_fichier(jour)
    pages = construire(charger(), sortie, jour)
    print(f"web/{sortie.name}" if sortie.parent == WEB else str(sortie))
    print(f"{pages} pages, {sortie.stat().st_size // 1024} Ko", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
