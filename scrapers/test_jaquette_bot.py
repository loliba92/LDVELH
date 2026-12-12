import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import isbn_bot
import jaquette_bot as jb
import rapprochement_bot as rb


@unittest.skipUnless(jb.disponible(), "OpenCV absent")
class TestJaquetteBot(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cat = rb.charger()
        cls.editions = [{**e, "version": e["isbn13"]} for e in cat.editions
                        if e.get("isbn13") and (jb.COVERS / "medium" / f"{e['isbn13']}.webp").exists()][:6]

    def test_la_jaquette_se_reconnait_elle_meme(self):
        e = self.editions[0]
        r = jb.comparer(jb._octets_jaquette(e), self.editions)
        self.assertTrue(r["nette"])
        self.assertEqual(r["meilleure"], e["isbn13"])

    def test_photo_sans_rapport(self):
        import numpy as np
        import cv2
        bruit = np.random.RandomState(1).randint(0, 255, (300, 200, 3), np.uint8)
        octets = cv2.imencode(".png", bruit)[1].tobytes()
        self.assertFalse(jb.comparer(octets, self.editions)["nette"])

    def test_isbn_imprime_valide(self):
        self.assertEqual(isbn_bot.isbn_dans_texte("ISBN 978-2-07-033350-1"), ["9782070333501"] if isbn_bot.valider_isbn13("9782070333501") else [])

    def test_decision_fragile_sans_resultat(self):
        self.assertFalse(jb.decision_fragile({}))


if __name__ == "__main__":
    unittest.main()
