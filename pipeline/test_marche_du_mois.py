import unittest
from datetime import date

import marche_du_mois as mm
from flux_nouvelles import ajouter_editions, editions_mensuelles

DEBUT, FIN = "2026-11-04", "2026-12-02"
JOURS = [DEBUT, "2026-11-11", "2026-11-18", "2026-11-25", FIN]


def livre(isbn, serie, nb=5, nature="annonces", version="V1", editeur="Gallimard"):
    return {"isbn13": isbn, "serie": serie, "version": version, "editeur": editeur, "prix_info": {"bon": {"nature": nature, "nb": nb}}}


def histo(cotes):
    """cotes : {isbn: (avant, après)} ; les relevés intermédiaires répètent la valeur de début."""
    return [{"date": d, "prix": {f"{i}|bon": (c[1] if d == FIN else c[0]) for i, c in cotes.items()}} for d in JOURS]


def jeu():
    """12 V1 Gallimard : 6 en série A (40 → 30), 5 en série B (20 → 22), 1 isolé ; plus des livres écartés."""
    cotes, versions = {}, []
    for i in range(6):
        cotes[f"a{i}"] = (40, 30); versions.append(livre(f"a{i}", "Série A"))
    for i in range(5):
        cotes[f"b{i}"] = (20, 22); versions.append(livre(f"b{i}", "Série B"))
    cotes["c0"] = (25, 25); versions.append(livre("c0", "Série C"))
    cotes["pas_cher"] = (10, 12); versions.append(livre("pas_cher", "Série A"))             # sous 20 € aux deux dates
    cotes["v2"] = (50, 50); versions.append(livre("v2", "Série A", version="V2"))             # pas une V1
    cotes["autre"] = (50, 50); versions.append(livre("autre", "Série A", editeur="Alkonost"))          # pas Gallimard
    cotes["peu"] = (50, 50); versions.append(livre("peu", "Série A", nb=2))                   # moins de 3 observations
    return histo(cotes), versions


class TestMarche(unittest.TestCase):
    def test_periode_quatre_semaines(self):
        self.assertEqual(mm.points(histo({"x": (1, 2)})), (DEBUT, FIN))
        self.assertIsNone(mm.points(histo({"x": (1, 2)})[-2:]))          # historique trop court
        self.assertIsNone(mm.points([]))

    def test_mediane_d_ensemble_et_series(self):
        h, v = jeu()
        a = mm.analyser(h, v)
        self.assertEqual(a["n"], 12)          # écartés : sous 20 €, V2, autre éditeur, 2 observations
        self.assertEqual((a["avant"], a["apres"]), (32.5, 27.5))          # médianes de [6 × 40, 5 × 20, 25] et de [6 × 30, 5 × 22, 25]
        self.assertEqual([(s, n) for s, n, _ in a["series"]], [("Série A", 6), ("Série B", 5)])          # « Série C » : 1 livre, trop peu
        self.assertAlmostEqual(a["series"][0][2], -0.25)
        self.assertAlmostEqual(a["series"][1][2], 0.10)

    def test_une_cote_validee_compte_sans_observations(self):
        h, v = jeu()
        v[0] = livre("a0", "Série A", nb=0, nature="validé")
        self.assertEqual(mm.analyser(h, v)["n"], 12)

    def test_trop_peu_de_livres_rien_a_dire(self):
        h, v = jeu()
        self.assertIsNone(mm.analyser(h, v[:5]))

    def test_texte(self):
        h, v = jeu()
        t = mm.texte(mm.analyser(h, v), 12)
        self.assertIn("Le marché de décembre : les V1 Gallimard à 20 € ou plus", t)
        self.assertIn("Cote médiane aujourd'hui : 28 €, contre 32 € il y a un mois (-15 %).", t)
        self.assertIn("- Série A : -25 %", t)
        self.assertIn("- Série B : +10 %", t)
        self.assertNotIn("Série C", t)
        self.assertIn("vérifiez toujours l'édition", t)
        self.assertTrue(mm.texte(mm.analyser(h, v), 4).startswith("Le marché d'avril"))

    def test_rien_de_fiable_rien_a_dire(self):
        self.assertEqual(mm.texte(None, 12), "")
        self.assertEqual(mm.marche("/chemin/inexistant"), "")

    def test_marche_seulement_sur_la_carte_du_mois_courant(self):
        cartes = ajouter_editions([], date(2027, 1, 1), "MARCHE")
        textes = {c["adresse"][-7:]: c["texte_flux"] for c in cartes}
        self.assertIn("MARCHE", textes["2027-01"])
        self.assertNotIn("MARCHE", textes["2026-12"])
        self.assertNotIn("MARCHE", editions_mensuelles(date(2027, 1, 1))[0]["texte_flux"])


if __name__ == "__main__":
    unittest.main()
