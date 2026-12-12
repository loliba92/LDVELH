import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rapprochement_bot as rb


class TestRapprochementBot(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cat = rb.charger()

    def test_catalogue_charge(self):
        self.assertIsNotNone(self.cat)
        self.assertGreater(len(self.cat.editions), 100)

    def test_titre_reconnu(self):
        r = self.cat.chercher("Le Tombeau du Vampire - Livre dont vous êtes le héros - Dragon d'or / 1")
        self.assertEqual(r.certitude, "titre")
        self.assertTrue(r.editions)

    def test_isbn_dans_le_titre(self):
        e = self.cat.editions[0]
        r = self.cat.chercher(f"Livre {e['isbn13']}")
        self.assertEqual((r.certitude, r.editions[0]["isbn13"]), ("isbn", e["isbn13"]))

    def test_titre_sans_rapport(self):
        self.assertEqual(self.cat.chercher("Chaussures de sport taille 42").certitude, "aucune")

    def test_lot(self):
        self.assertTrue(rb.est_un_lot("Lot de 5 livres dont vous êtes le héros"))


if __name__ == "__main__":
    unittest.main()
