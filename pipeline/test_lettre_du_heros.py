"""Tests de La lettre du héros.   python pipeline/test_lettre_du_heros.py"""
import json
import shutil
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lettre_du_heros as ld


def v(i, titre, version="V1", editeur="Gallimard", bon=10.0, nature="annonces", nb=5, serie="Loup Solitaire", numero="1"):
    return {"id": i, "isbn13": i, "titre": titre, "version": version, "editeur": editeur, "serie": serie, "numero": numero,
            "prix": {"bon": bon}, "prix_info": {"bon": {"nature": nature, "nb": nb}}}


def histo(**prix):
    return [{"date": "2026-11-07", "prix": {f"{i}|bon": a for i, (a, b) in prix.items()}}, {"date": "2026-12-05", "prix": {f"{i}|bon": b for i, (a, b) in prix.items()}}]


class TestLettre(unittest.TestCase):
    def test_classement_des_v1_gallimard(self):
        versions = [v("1", "A", bon=50), v("2", "B", bon=80), v("3", "C", version="V2", bon=200), v("4", "D", editeur="Hachette", bon=300), v("5", "E", bon=20)]
        top = ld.classement_v1(versions, {}, 2)
        self.assertEqual([x[0]["titre"] for x in top], ["B", "A"])
        self.assertIsNone(top[0][2])

    def test_mouvements_sur_quatre_semaines(self):
        versions = [v("1", "Monte", bon=40), v("2", "Baisse", bon=10), v("3", "Peu cher", bon=4), v("4", "Peu sur", bon=30, nb=1)]
        evol = ld.evolutions(versions, histo(**{"1": (20, 40), "2": (20, 10), "3": (2, 4), "4": (10, 30)}))
        self.assertEqual(set(evol), {"1", "2", "3"})          # « Peu sur » : moins de 3 observations
        hausses, baisses = ld.mouvements(versions, evol)
        self.assertEqual([x[0]["titre"] for x in hausses], ["Monte"])          # « Peu cher » : moins de 10 € aux deux dates
        self.assertEqual([x[0]["titre"] for x in baisses], ["Baisse"])

    def test_historique_trop_court(self):
        self.assertEqual(ld.evolutions([v("1", "A")], [{"date": "2026-12-05", "prix": {}}]), {})

    def test_le_pdf_se_construit_meme_sans_donnees(self):
        d = Path(tempfile.mkdtemp())
        ld.construire({"versions": [], "historique": [], "offre": {}}, d / "l.pdf", date(2026, 12, 1))
        self.assertTrue((d / "l.pdf").read_bytes().startswith(b"%PDF"))

    def test_nom_du_fichier(self):
        self.assertEqual(ld.nom_fichier(date(2026, 12, 1)), "lettre-du-heros-2026-12.pdf")


if __name__ == "__main__":
    unittest.main()
