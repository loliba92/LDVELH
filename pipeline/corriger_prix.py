"""Corrections de cotes saisies sur le site (formulaire « Corriger les cotes » de la fiche, réservé au propriétaire).

Une correction par ligne, ou plusieurs séparées par « | » (les champs d'un lancement GitHub tiennent sur une ligne) :
    ISBN ; convenable ; bon état ; très bon état [; confirme]
Le mot « confirme » en dernier champ marque ces prix comme confirmés (et non corrigés). Une case vide ne change pas l'état correspondant (sauf le bon état d'une fourchette : voir plus bas). Les prix acceptent la virgule. Exemple :
    9782070585168 ; 25 ; ; 60
Chaque prix saisi devient un prix validé (data/manual/prix_valides.json) : il prime sur eBay, les archives et la règle 40/60 ;
les états non saisis en sont déduits (voir pipeline/export_site.py).
Exception : une fourchette (convenable ET très bon état, bon état non saisi) met toujours à jour les trois prix : le bon état est calculé
entre les deux, avec les mêmes rapports que le site, et remplace un ancien bon état validé ou issu d'annonces. Avec un seul des deux prix,
un bon état déjà validé n'est recalculé que s'il sort de l'intervalle [convenable, très bon état] après la correction.
Un mot « reset » (ou « calcul ») à la place d'un prix retire la validation de cet état : la cote repart des annonces.
    9782070585168 ; ; reset ; reset
Une ligne « annonce ; <lien> ; <statut> ; <édition> ; <note> » corrige une annonce (voir corrections_annonces.py) : statut confirmee, reaffectee
(édition = ISBN13 de la bonne édition) ou exclue (édition vide). Exemple :
    annonce ; https://www.vinted.fr/items/123-le-livre ; reaffectee ; 9782070335398 ; photo de la V2
Pour un livre d'une annonce de lot, un 6e champ donne l'ISBN d'origine du livre : la correction ne vaut que pour lui (les autres livres du lot restent inchangés).
    annonce ; https://www.leboncoin.fr/ad/livres/123 ; reaffectee ; 9782070665822 ; V4 ; 9782070509263
Usage : python pipeline/corriger_prix.py "9782070585168 ; 25 ; ; 60"
"""
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import corrections_annonces
import editions
import etats
import validations

ORDRE = ("convenable", "bon", "tres_bon")
RESET = "reset"
RATIOS = Path(__file__).resolve().parent.parent / "data" / "manual" / "ratios_etats.json"


def bon_recalcule(prix, valides, isbn, ratios):
    """Nouveau bon état à enregistrer quand un bon état déjà validé contredit la ligne, sinon None.
    prix : prix saisis dans la ligne ; valides : validations existantes ({(isbn, etat): {prix, ...}})."""
    ancien = valides.get((isbn, "bon"))
    fourchette = bool(prix.get("convenable") and prix.get("tres_bon"))
    if "bon" in prix or not (ancien or fourchette):
        return None
    connu = lambda etat: prix.get(etat) or (valides.get((isbn, etat)) or {}).get("prix")
    c, t = connu("convenable"), connu("tres_bon")
    if c is None and t is None:
        return None
    c = c if c is not None else t * ratios["convenable"] / ratios["tres_bon"]
    t = t if t is not None else c * ratios["tres_bon"] / ratios["convenable"]
    if c > t:
        return None                                                   # prix qui se contredisent : on ne devine pas
    if not fourchette and c <= ancien["prix"] <= t:
        return None                                                   # le bon état validé reste cohérent : on n'y touche pas
    niveau = ((c / ratios["convenable"]) * (t / ratios["tres_bon"])) ** 0.5
    return round(min(t, max(c, niveau * ratios["bon"])), 2)


def lire(texte):
    """[{brut, prix: {etat: float}}] ; une entrée par ligne non vide."""
    out = []
    for ligne in re.split(r"[\r\n|]+", texte):
        ligne = ligne.strip()
        if not ligne or ligne.startswith("#"):
            continue
        champs = [c.strip() for c in ligne.split(";")] + ["", "", "", "", "", ""]
        if champs[0].lower() == "annonce":
            # 6e champ facultatif : ISBN d'origine du livre dans une annonce de lot (la correction ne vaut alors que pour ce livre)
            cle = f"{champs[1]}|{champs[5]}" if champs[5] else champs[1]
            out.append({"annonce": True, "brut": ligne, "lien": cle, "statut": champs[2].lower(), "isbn13": champs[3], "note": champs[4]})
            continue
        prix = {}
        for etat, brut in zip(ORDRE, champs[1:4]):
            if brut.lower().startswith(("reset", "calcul")):
                prix[etat] = RESET
            elif brut:
                try:
                    prix[etat] = float(brut.replace(",", ".").replace("€", "").replace(" ", ""))
                except ValueError:
                    prix[etat] = None
        out.append({"brut": champs[0], "prix": prix, "decision": "confirme" if champs[4].lower().startswith("confirm") else "corrige"})
    return out


def appliquer(texte, chemin=validations.CHEMIN, base=None, auteur="", chemin_annonces=corrections_annonces.CHEMIN):
    """Enregistre les corrections. Renvoie [(statut, isbn, texte)] ; statut : ok | refuse."""
    connus = {r["isbn13"]: r for r in editions.load(base) if r.get("isbn13")}
    jour = editions.today()
    bilan, envoi = [], {}
    par = validations.nom_propre(auteur)
    valides = validations.lire(chemin)
    ratios = etats.charger_ratios(RATIOS)
    annonces_corrigees = {}
    for e in lire(texte):
        if e.get("annonce"):
            isbn_cible = e["isbn13"]
            if e["statut"] != "exclue":
                try:
                    isbn_cible = editions.normalize_isbn(e["isbn13"])[0]
                except ValueError:
                    bilan.append(("refuse", e["lien"], "annonce : ISBN de l'édition invalide"))
                    continue
                if isbn_cible not in connus:
                    bilan.append(("refuse", e["lien"], "annonce : édition absente de la base"))
                    continue
            nouvelle = {"statut": e["statut"], "le": jour, **({"par": par} if par else {}), **({"note": e["note"]} if e["note"] else {}),
                        **({"heure": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")} if e["statut"] == "vendue" else {}),
                        **({"isbn13": isbn_cible} if e["statut"] != "exclue" else {})}
            if not corrections_annonces._propre(e["lien"], nouvelle):
                bilan.append(("refuse", e["lien"], "annonce : lien, statut ou édition incorrect"))
                continue
            annonces_corrigees[e["lien"]] = nouvelle
            cible = f"{connus[isbn_cible]['titre']} ({connus[isbn_cible]['version']})" if e["statut"] != "exclue" else "exclue"
            bilan.append(("ok", e["lien"], f"annonce {e['statut']} : {cible}"))
            continue
        try:
            isbn = editions.normalize_isbn(e["brut"])[0]
        except ValueError:
            bilan.append(("refuse", e["brut"], "ISBN invalide"))
            continue
        if isbn not in connus:
            bilan.append(("refuse", isbn, "ISBN absent de la base"))
            continue
        remises = [k for k, v in e["prix"].items() if v == RESET]
        e["prix"] = {k: v for k, v in e["prix"].items() if v != RESET}
        if remises:
            if validations.retirer([f"{isbn}|{k}" for k in remises], chemin):
                valides = validations.lire(chemin)
            bilan.append(("ok", isbn, f"{connus[isbn]['titre']} ({connus[isbn]['version']}) : remis au calcul ({', '.join(remises)})"))
        if not e["prix"]:
            if not remises:
                bilan.append(("refuse", isbn, "aucun prix indiqué"))
            continue
        mauvais = [k for k, v in e["prix"].items() if v is None or not 0 < v < 10000]
        if mauvais:
            bilan.append(("refuse", isbn, f"prix incorrect ({', '.join(mauvais)})"))
            continue
        recalcule = bon_recalcule(e["prix"], valides, isbn, ratios)
        if recalcule is not None:
            e["prix"]["bon"] = recalcule
        for etat, p in e["prix"].items():
            envoi[f"{isbn}|{etat}"] = {"prix": p, "decision": e["decision"], "le": jour, **({"par": par} if par else {})}
        noms = {"convenable": "convenable", "bon": "bon état", "tres_bon": "très bon état"}
        detail = " · ".join(f"{noms[k]} {p:g} €" for k, p in e["prix"].items())
        if recalcule is not None:
            detail += " (bon état recalculé)"
        bilan.append(("ok", isbn, f"{connus[isbn]['titre']} ({connus[isbn]['version']}) : {detail}"))
    if annonces_corrigees:
        corrections_annonces.enregistrer(annonces_corrigees, chemin_annonces)
    if envoi:
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
            json.dump({"valides": envoi}, f)
        validations.importer(f.name, chemin)
        Path(f.name).unlink()
    return bilan


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    bilan = appliquer(" | ".join(sys.argv[1:]), auteur=os.environ.get("AUTEUR", ""))
    for s, isbn, t in bilan:
        print(f"{'+' if s == 'ok' else '✗'} {isbn}  {t}")
    ok = sum(1 for s, _, _ in bilan if s == "ok")
    print(f"{ok} correction(s) enregistrée(s) sur {len(bilan)} ligne(s).")
    if ok == 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
