"""Tests de l'arrêt poli.   python pipeline/test_politesse.py"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import politesse


class Rep:
    def __init__(self, code):
        self.status_code = code


class Faux:
    def __init__(self, *codes):
        self.codes, self.appels = list(codes), 0

    def get(self, url, **kw):
        self.appels += 1
        return Rep(self.codes.pop(0))


class TestPolitesse(unittest.TestCase):
    def setUp(self):
        politesse.reinitialiser()

    def test_reponse_normale(self):
        h = Faux(200)
        self.assertEqual(politesse.get("https://a.example/x", h).status_code, 200)

    def test_un_refus_arrete_toute_requete_vers_cet_hote(self):
        for code in (403, 429):
            politesse.reinitialiser()
            h = Faux(code, 200, 200)
            with self.assertRaises(politesse.Refus):
                politesse.get("https://a.example/x", h)
            with self.assertRaises(politesse.Refus):
                politesse.get("https://a.example/y", h)
            self.assertEqual(h.appels, 1)
            self.assertEqual(politesse.get("https://b.example/z", h).status_code, 200)

    def test_le_refus_reste_une_erreur_reseau_deja_geree(self):
        import requests
        self.assertTrue(issubclass(politesse.Refus, requests.RequestException))


if __name__ == "__main__":
    unittest.main()
