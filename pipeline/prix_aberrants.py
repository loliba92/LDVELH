"""Annonces à prix aberrant : 2 fois le prix du très bon état de leur édition, ou plus. Elles restent affichées mais sont écartées de la cote."""
import json
import statistics
from datetime import date
from pathlib import Path

SEUIL = 2          # décision du propriétaire : à partir de 2 fois le très bon état, le prix est jugé fou ou trompeur
REVUE = Path(__file__).resolve().parent.parent / "web" / "data" / "revue.json"
JOURS_REFERENCE = 7          # la référence est la médiane du très bon état sur ce nombre de derniers relevés quotidiens
HISTORIQUE = Path(__file__).resolve().parent.parent / "data" / "processed" / "cotes-historique.json"


def charger_tbe(chemin=None, historique=None, aujourdhui=None):
    """{isbn13: prix médian du très bon état des 7 derniers jours publiés, sans aujourd'hui} : référence fixe toute la journée, qui ne dépend pas de la publication en cours.
    Sans historique, ou si `chemin` est donné : prix publié du fichier de revue ; vide si le fichier manque."""
    if chemin is None:
        jour = (aujourdhui or date.today()).isoformat()
        try:
            veilles = [h for h in json.loads(Path(historique or HISTORIQUE).read_text(encoding="utf-8")) if h["date"] < jour]
        except (OSError, ValueError):
            veilles = []
        if veilles:
            suites = {}
            for h in sorted(veilles, key=lambda h: h["date"])[-JOURS_REFERENCE:]:
                for cle, p in h["prix"].items():
                    if cle.endswith("|tres_bon") and p:
                        suites.setdefault(cle.split("|")[0], []).append(float(p))
            return {isbn: statistics.median(suite) for isbn, suite in suites.items()}
    try:
        lignes = json.loads(Path(chemin or REVUE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {l["isbn"]: float(l["publie"]) for l in lignes if l.get("etat") == "tres_bon" and l.get("isbn") and l.get("publie")}


def est_aberrant(prix, prix_tbe):
    """Vrai si le prix atteint SEUIL fois le prix du très bon état. Sans prix de référence, aucune annonce n'est écartée."""
    return bool(prix_tbe) and prix >= SEUIL * prix_tbe
