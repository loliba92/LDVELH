import unittest
from datetime import date

import marche_du_mois as mm
from flux_nouvelles import ajouter_editions, editions_mensuelles

JOURS = ["2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24", "2026-12-01"]


def histo(**series):
    return [{"date": d, "prix": {f"{isbn}|bon": s[i] for isbn, s in series.items()}} for i, d in enumerate(JOURS)]


def version(isbn, titre, nb=5, nature="annonces", numero="12", serie="Série", v="V1"):
    return {"isbn13": isbn, "titre": titre, "serie": serie, "numero": numero, "version": v, "prix_info": {"bon": {"nature": nature, "nb": nb}}}


class TestMarche(unittest.TestCase):
    def setUp(self):
        self.h = histo(a=[20, 18, 15, 12, 10], b=[10, 10, 12, 14, 16], c=[10, 9, 8, 7, 5], d=[10, 10, 10, 10, 10], e=[30, 10, 10, 10, 10])
        self.v = [version("a", "Baisse régulière"), version("b", "Hausse"), version("c", "Peu observé", nb=2), version("d", "Stable"), version("e", "Chute brutale")]
        self.ann = {"a": {"bon": [[9.0, "Livre", "https://x/1", "ebay", "2026-11-30", None, 0, 0], [2.0, "Lot de 5 livres", "https://x/2", "ebay", "2026-11-30", None, 0, 0]]}}

    def test_points_semaine_par_semaine(self):
        self.assertEqual(mm.points(self.h), JOURS)
        self.assertIsNone(mm.points(self.h[-2:]))          # historique trop court

    def test_baisses_et_hausses_sur_les_cotes_fiables_seulement(self):
        a = mm.analyser(self.h, self.v, self.ann)
        self.assertEqual([x["v"]["titre"] for x in a["baisses"]], ["Chute brutale", "Baisse régulière"])
        self.assertEqual([x["v"]["titre"] for x in a["hausses"]], ["Hausse"])
        self.assertEqual(a["nb_suivis"], 4)          # « Peu observé » (2 observations) est écarté

    def test_a_surveiller_baisse_reguliere_et_annonce_au_niveau_de_la_cote(self):
        a = mm.analyser(self.h, self.v, self.ann)
        self.assertEqual([x["v"]["titre"] for x in a["surveiller"]], ["Baisse régulière"])          # le lot est ignoré, la chute brutale n'est pas régulière
        self.assertEqual(a["surveiller"][0]["offre"], 9.0)

    def test_annonce_trop_basse_ecartee(self):
        ann = {"a": {"bon": [[3.0, "Livre", "https://x/1", "ebay", "2026-11-30", None, 0, 0]]}}          # moins de 40 % de la cote de 10 €
        self.assertEqual(mm.analyser(self.h, self.v, ann)["surveiller"], [])

    def test_texte(self):
        t = mm.texte(mm.analyser(self.h, self.v, self.ann))
        self.assertIn("Baisse régulière (Série 12, V1) : -50 %, de 20 € à 10 €", t)
        self.assertIn("Hausse (Série 12, V1) : +60 %", t)
        self.assertIn("annonce à partir de 9 €", t)
        self.assertIn("ne garantissent aucun prix futur", t)
        self.assertNotIn("Peu observé", t)

    def test_rien_de_fiable_rien_a_dire(self):
        self.assertEqual(mm.texte(None), "")
        self.assertEqual(mm.marche("/chemin/inexistant"), "")

    def test_marche_seulement_sur_la_carte_du_mois_courant(self):
        cartes = ajouter_editions([], date(2027, 1, 1), "MARCHE")
        textes = {c["adresse"][-7:]: c["texte_flux"] for c in cartes}
        self.assertIn("MARCHE", textes["2027-01"])
        self.assertNotIn("MARCHE", textes["2026-12"])
        self.assertNotIn("MARCHE", [c for c in editions_mensuelles(date(2027, 1, 1))][0]["texte_flux"])


if __name__ == "__main__":
    unittest.main()
