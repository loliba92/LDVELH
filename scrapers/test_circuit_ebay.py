import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import circuit_ebay as ce
import rapprochement_bot as rb


class Reponse:
    def __init__(self, code=200, donnees=None):
        self.status_code, self._d = code, donnees or {}

    def json(self):
        return self._d


class Http:
    def __init__(self, code=200, donnees=None):
        self.appels, self.code, self.donnees = 0, code, donnees

    def get(self, url, **kw):
        self.appels += 1
        return Reponse(self.code, self.donnees)


def annonce(i, titre, prix="10"):
    return {"itemId": f"v1|{i}|0", "title": titre, "price": {"value": prix, "currency": "EUR"}}


class TestCircuit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ce.PAUSE_PHOTOS = ce.PAUSE_PAGES = 0
        cls.cat = rb.charger()

    def classer(self, pool, http=None, **kw):
        return ce.classer(pool, self.cat, "jeton", http=http or Http(), **kw)

    def test_titre_precis_regle_sans_ouvrir(self):
        http = Http()
        e = self.cat.editions[0]
        par_isbn, bilan, _ = self.classer({"1": annonce(1, f"{e['titre']} ISBN {e['isbn13']}")}, http)
        self.assertEqual(bilan.get("pages ouvertes"), 0)
        self.assertEqual(http.appels, 0)
        self.assertEqual(list(par_isbn), [e["isbn13"]])

    def test_lot_vinyle_et_hors_sujet_ecartes(self):
        pool = {"1": annonce(1, "Lot de 5 livres dont vous êtes le héros"), "2": annonce(2, "Vinyle livre disque 45 tours"), "3": annonce(3, "Chaussures taille 42")}
        par_isbn, bilan, rejetees = self.classer(pool)
        self.assertEqual((par_isbn, rejetees), ({}, {"1", "2", "3"}))

    def test_annonces_connues_et_ecartees_ne_sont_pas_refaites(self):
        http = Http()
        isbn = self.cat.editions[0]["isbn13"]
        par_isbn, bilan, _ = self.classer({"1": annonce(1, "x"), "2": annonce(2, "y")}, http, connues={"1": isbn}, rejetees={"2"})
        self.assertEqual(list(par_isbn), [isbn])
        self.assertEqual((bilan["déjà rattachée"], bilan["déjà écartée"], http.appels), (1, 1, 0))

    def test_plafond_de_pages(self):
        titre = "Un livre dont vous êtes le héros Loup Solitaire"          # série citée, pas de livre : la photo manque, la page est à lire
        pool = {str(i): annonce(i, f"Livre dont vous êtes le héros Le Sorcier de la Montagne de Feu {i}") for i in range(1, 6)}
        http = Http(200, {"title": "x", "description": "ISBN 9782070333011"})
        _, bilan, _ = self.classer(pool, http, ouvertures=2)
        self.assertLessEqual(http.appels, 2)

    def test_refus_d_ebay_arrete_les_pages(self):
        pool = {str(i): annonce(i, "Livre dont vous êtes le héros Défis fantastiques") for i in range(1, 4)}
        http = Http(429)
        self.classer(pool, http, ouvertures=10)
        self.assertLessEqual(http.appels, 1)

    def test_plafond_de_photos_reporte_les_annonces(self):
        e = self.cat.editions[0]
        pool = {"1": annonce(1, e["titre"], "5"), "2": annonce(2, e["titre"], "9")}
        http = Http()
        par_isbn, bilan, rejetees = self.classer(pool, http, photos_max=0)
        self.assertEqual((par_isbn, rejetees, http.appels), ({}, set(), 0))
        self.assertEqual(bilan.get("photo reportée (plafond du jour)"), 2)

    def test_photos_de_l_annonce(self):
        it = {"image": {"imageUrl": "https://a/1.jpg"}, "additionalImages": [{"imageUrl": "https://a/2.jpg"}, {"imageUrl": "https://a/1.jpg"}, {"imageUrl": "http://a/3.jpg"}]}
        self.assertEqual(ce.photos(it), ["https://a/1.jpg", "https://a/2.jpg"])


if __name__ == "__main__":
    unittest.main()
