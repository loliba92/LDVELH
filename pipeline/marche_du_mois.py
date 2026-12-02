"""Le marché du mois, en texte court, pour la carte mensuelle du guide de référence (flux RSS et Facebook).

Usage : python pipeline/marche_du_mois.py   (affiche le texte du jour)
Les V1 Gallimard cotées 20 € ou plus (état « bon ») : médiane des cotes aujourd'hui et il y a 4 semaines, puis le changement par série.
Même liste de livres aux deux dates (cotés 20 € ou plus à l'une ou à l'autre). Ne comptent que les cotes appuyées sur au moins 3 observations (annonces ou ventes) ou validées par le propriétaire.
Aucune demande à un site distant.
"""
import json
import statistics
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
HISTORIQUE = RACINE / "data" / "processed" / "cotes-historique.json"
VERSIONS = RACINE / "web" / "data" / "versions.json"

MOIS = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre")
ETAT = "bon"
VERSION, EDITEUR = "V1", "Gallimard"
SEMAINES = 4
MIN_OBSERVATIONS = 3
PRIX_MIN = 20                # on ne parle que des livres cotés 20 € ou plus
MIN_LIVRES = 10              # en dessous, la médiane d'ensemble ne dit rien : pas de texte
MIN_SERIE = 5                # en dessous, une série n'est pas citée
MAX_SERIES = 6


def de_mois(m):
    """« de décembre », « d'avril » : le mois (1 à 12) avec sa préposition."""
    nom = MOIS[m - 1]
    return ("d'" if nom[0] in "aeiouéhâ" else "de ") + nom


def points(historique, semaines=SEMAINES):
    """Le relevé le plus ancien et le plus récent d'une période de `semaines` semaines : (début, fin), ou None si l'historique est trop court."""
    if not historique:
        return None
    dates = sorted(h["date"] for h in historique)
    fin = date.fromisoformat(dates[-1])
    cible = fin - timedelta(days=7 * semaines)
    debut = min(dates, key=lambda d: abs((date.fromisoformat(d) - cible).days))
    if abs((date.fromisoformat(debut) - cible).days) > 3:
        return None
    return debut, dates[-1]


def fiable(info):
    """Cote observée sur le marché : au moins 3 observations, ou validée par le propriétaire."""
    if not info:
        return False
    if info.get("nature") == "validé":
        return True
    return info.get("nature") in ("annonces", "ventes") and (info.get("nb") or 0) >= MIN_OBSERVATIONS


def mediane(lignes, i):
    return statistics.median(x[i] for x in lignes)


def analyser(historique, versions, etat=ETAT):
    """{'n', 'avant', 'apres', 'pct', 'series': [(série, n, pct)]} ou None quand les données ne suffisent pas."""
    periode = points(historique)
    if not periode:
        return None
    par_date = {h["date"]: h["prix"] for h in historique}
    lignes = []          # (série, cote avant, cote après)
    for v in versions:
        if v.get("version") != VERSION or v.get("editeur") != EDITEUR or not fiable((v.get("prix_info") or {}).get(etat)):
            continue
        avant, apres = (par_date[d].get(f"{v['isbn13']}|{etat}") for d in periode)
        if avant and apres and max(avant, apres) >= PRIX_MIN:
            lignes.append((v.get("serie") or "", avant, apres))
    if len(lignes) < MIN_LIVRES:
        return None
    par_serie = defaultdict(list)
    for x in lignes:
        par_serie[x[0]].append(x)
    series = [(s, len(l), mediane(l, 2) / mediane(l, 1) - 1) for s, l in par_serie.items() if s and len(l) >= MIN_SERIE]
    series.sort(key=lambda t: (-t[1], t[0]))
    return {"n": len(lignes), "avant": mediane(lignes, 1), "apres": mediane(lignes, 2), "pct": mediane(lignes, 2) / mediane(lignes, 1) - 1, "series": series[:MAX_SERIES]}


def pourcent(x):
    n = round(x * 100)
    return (f"+{n}" if n > 0 else f"{n}") + " %"


def texte(a, mois):
    """Le texte court du marché à partir de `analyser`, pour le mois `mois` (1 à 12) ; chaîne vide s'il n'y a rien de fiable à dire."""
    if not a:
        return ""
    blocs = [
        f"Le marché {de_mois(mois)} : les {VERSION} {EDITEUR} à {PRIX_MIN} € ou plus",
        f"Cote médiane aujourd'hui : {round(a['apres'])} €, contre {round(a['avant'])} € il y a un mois ({pourcent(a['pct'])}).",
    ]
    if a["series"]:
        blocs.append("Par série :\n" + "\n".join(f"- {s} : {pourcent(p)}" for s, _, p in a["series"]))
    blocs.append("Avant d'acheter, vérifiez toujours l'édition, l'état et les frais de port.")
    return "\n\n".join(blocs)


def marche(racine=RACINE, jour=None):
    """Texte du marché du mois pour la racine donnée ; chaîne vide si les données manquent ou ne couvrent pas 4 semaines."""
    racine = Path(racine)
    chemins = (racine / "data" / "processed" / "cotes-historique.json", racine / "web" / "data" / "versions.json")
    if not all(c.is_file() for c in chemins):
        return ""
    historique, versions = (json.loads(c.read_text(encoding="utf-8")) for c in chemins)
    return texte(analyser(historique, versions), (jour or date.today()).month)


if __name__ == "__main__":
    print(marche())
