"""Le marché du mois, en texte, pour la carte mensuelle du guide de référence (flux RSS et Facebook).

Usage : python pipeline/marche_du_mois.py   (affiche le texte du jour)
Lit les cotes publiées chaque jour (data/processed/cotes-historique.json), les versions du site (web/data/versions.json) et les annonces (data/processed/annonces.json).
Comparaison sur 4 semaines, état « bon » seulement. Ne comptent que les cotes appuyées sur au moins 3 observations (annonces ou ventes) ou validées par le propriétaire.
Aucune demande à un site distant.
"""
import json
import statistics
from datetime import date, timedelta
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
HISTORIQUE = RACINE / "data" / "processed" / "cotes-historique.json"
VERSIONS = RACINE / "web" / "data" / "versions.json"
ANNONCES = RACINE / "data" / "processed" / "annonces.json"

ETAT = "bon"
SEMAINES = 4
MIN_OBSERVATIONS = 3
SEUIL_SURVEILLER = 0.20      # baisse d'au moins 20 % sur 4 semaines
NB_PAR_LISTE = 3
OFFRE_MIN = 0.4              # une annonce à moins de 40 % de la cote est probablement une autre édition ou une erreur : elle n'entre pas dans les livres à surveiller


def _charger(chemin):
    return json.loads(Path(chemin).read_text(encoding="utf-8"))


def points(historique, semaines=SEMAINES):
    """Les `semaines` + 1 relevés les plus proches de la dernière date, de 7 en 7 jours, du plus ancien au plus récent ; None si l'historique est trop court."""
    if not historique:
        return None
    dates = sorted(h["date"] for h in historique)
    fin = date.fromisoformat(dates[-1])
    choisis = []
    for k in range(semaines, -1, -1):
        cible = fin - timedelta(days=7 * k)
        proche = min(dates, key=lambda d: abs((date.fromisoformat(d) - cible).days))
        if abs((date.fromisoformat(proche) - cible).days) > 3 or proche in choisis:
            return None
        choisis.append(proche)
    return choisis


def fiable(info):
    """Cote observée sur le marché : au moins 3 observations, ou validée par le propriétaire."""
    if not info:
        return False
    if info.get("nature") == "validé":
        return True
    return info.get("nature") in ("annonces", "ventes") and (info.get("nb") or 0) >= MIN_OBSERVATIONS


def libelle(v):
    num = v.get("numero")
    serie = v.get("serie") or ""
    detail = ", ".join(x for x in [f"{serie} {num}".strip() if num and num != "000" else serie, v.get("version")] if x)
    return f"{v['titre']} ({detail})" if detail else v["titre"]


def euros(x):
    texte = f"{x:.2f}".replace(".", ",")
    return (texte[:-3] if texte.endswith(",00") else texte) + " €"


def pourcent(x, signe=True):
    n = round(x * 100)
    return (f"+{n}" if signe and n > 0 else f"{n}") + " %"


def analyser(historique, versions, annonces, etat=ETAT):
    """{'baisses', 'hausses', 'surveiller', 'nb_suivis', 'mediane'} ou None quand l'historique ne couvre pas 4 semaines."""
    dates = points(historique)
    if not dates:
        return None
    par_date = {h["date"]: h["prix"] for h in historique}
    lignes = []
    for v in versions:
        isbn = v.get("isbn13") or v.get("id")
        info = (v.get("prix_info") or {}).get(etat)
        if not fiable(info):
            continue
        serie = [par_date[d].get(f"{isbn}|{etat}") for d in dates]
        if None in serie or not serie[0]:
            continue
        variation = (serie[-1] - serie[0]) / serie[0]
        reguliere = sum(serie[i + 1] <= serie[i] * 1.01 for i in range(len(serie) - 1)) >= len(serie) - 2
        offres = [a for a in (annonces.get(isbn, {}).get(etat) or []) if not str(a[1]).startswith("Lot de ")]
        moins_chere = min((a[0] for a in offres), default=None)
        lignes.append({"v": v, "debut": serie[0], "fin": serie[-1], "pct": variation, "reguliere": reguliere, "offre": moins_chere, "nb_offres": len(offres)})
    if not lignes:
        return None
    triees = sorted(lignes, key=lambda x: x["pct"])
    surveiller = [x for x in triees if x["pct"] <= -SEUIL_SURVEILLER and x["reguliere"] and x["offre"] is not None and x["fin"] * OFFRE_MIN <= x["offre"] <= x["fin"]]
    return {
        "baisses": [x for x in triees if x["pct"] < 0][:NB_PAR_LISTE],
        "hausses": [x for x in triees[::-1] if x["pct"] > 0][:NB_PAR_LISTE],
        "surveiller": surveiller,
        "nb_suivis": len(lignes),
        "mediane": statistics.median(x["pct"] for x in lignes),
    }


def texte(a):
    """Le texte du marché du mois à partir de `analyser` ; chaîne vide s'il n'y a rien de fiable à dire."""
    if not a:
        return ""
    blocs = ["Le marché du mois (prix en bon état, évolution sur 4 semaines)"]
    if a["baisses"]:
        blocs.append("Ce qui a le plus baissé\n" + "\n".join(f"- {libelle(x['v'])} : {pourcent(x['pct'])}, de {euros(x['debut'])} à {euros(x['fin'])}" for x in a["baisses"]))
    if a["hausses"]:
        blocs.append("Ce qui a le plus monté\n" + "\n".join(f"- {libelle(x['v'])} : {pourcent(x['pct'])}, de {euros(x['debut'])} à {euros(x['fin'])}" for x in a["hausses"]))
    blocs.append(f"Sur {a['nb_suivis']} livres suivis, la variation médiane est de {pourcent(a['mediane'], signe=False)} sur le mois.")
    if a["surveiller"]:
        n = len(a["surveiller"])
        exemples = "\n".join(f"- {libelle(x['v'])} : cote de {euros(x['debut'])} à {euros(x['fin'])}, annonce à partir de {euros(x['offre'])}" for x in a["surveiller"][:NB_PAR_LISTE])
        blocs.append(
            "Les livres à surveiller\n"
            f"Leur cote baisse régulièrement depuis 4 semaines et une annonce est déjà au niveau de la nouvelle cote, ou en dessous. {n} en ce moment :\n" + exemples)
    blocs.append(
        "Nos conseils\n"
        "- Une baisse qui dure plusieurs semaines en dit plus qu'une variation d'un jour : c'est le bon moment pour compléter une série.\n"
        "- Méfiez-vous des fortes hausses : elles reposent parfois sur peu de ventes.\n"
        "- Vérifiez toujours l'édition (V1, V2…), l'état et les frais de port avant d'acheter.\n"
        "- Une annonce très en dessous de la cote peut cacher une autre édition ou un livre abîmé : ouvrez-la et lisez-la en entier.\n"
        "- Ces repères aident à choisir, ils ne garantissent aucun prix futur.")
    return "\n\n".join(blocs)


def marche(racine=RACINE):
    """Texte du marché du mois pour la racine donnée ; chaîne vide si les données manquent ou ne couvrent pas 4 semaines."""
    racine = Path(racine)
    chemins = (racine / "data" / "processed" / "cotes-historique.json", racine / "web" / "data" / "versions.json", racine / "data" / "processed" / "annonces.json")
    if not all(c.is_file() for c in chemins):
        return ""
    historique, versions, annonces = (_charger(c) for c in chemins)
    return texte(analyser(historique, versions, annonces.get("annonces", {})))


if __name__ == "__main__":
    print(marche())
