import json, sys, tempfile, unittest
from datetime import date
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import prix_aberrants as pa


class TestPrixAberrants(unittest.TestCase):
    def test_seuil_a_deux_fois(self):
        self.assertFalse(pa.est_aberrant(19.9, 10))
        self.assertTrue(pa.est_aberrant(20, 10))
        self.assertTrue(pa.est_aberrant(476, 15.8))

    def test_sans_reference(self):
        self.assertFalse(pa.est_aberrant(500, None))
        self.assertFalse(pa.est_aberrant(500, 0))

    def test_chargement_du_tbe(self):
        f = Path(tempfile.mkdtemp()) / "revue.json"
        f.write_text(json.dumps([{"isbn": "111", "etat": "tres_bon", "publie": 12.5}, {"isbn": "111", "etat": "bon", "publie": 8}, {"isbn": "", "etat": "tres_bon", "publie": 3}]), encoding="utf-8")
        self.assertEqual(pa.charger_tbe(f), {"111": 12.5})
        self.assertEqual(pa.charger_tbe(f.parent / "absent.json"), {})

    def test_reference_mediane_des_sept_derniers_jours(self):
        f = Path(tempfile.mkdtemp()) / "histo.json"
        jours = [100, 10, 11, 12, 13, 14, 15, 40]          # le premier jour est hors de la fenêtre
        f.write_text(json.dumps([{"date": f"2026-01-{i + 1:02d}", "prix": {"111|tres_bon": p}} for i, p in enumerate(jours)]), encoding="utf-8")
        self.assertEqual(pa.charger_tbe(historique=f, aujourdhui=date(2026, 1, 9)), {"111": 13.0})

    def test_reference_fixe_dans_la_journee(self):
        f = Path(tempfile.mkdtemp()) / "histo.json"
        def ecrire(du_jour):
            f.write_text(json.dumps([{"date": "2026-01-01", "prix": {"111|tres_bon": 9}}, {"date": "2026-01-02", "prix": {"111|tres_bon": 10, "111|bon": 6, "222|tres_bon": None}},
                                     {"date": "2026-01-03", "prix": {"111|tres_bon": du_jour}}]), encoding="utf-8")
        for du_jour in (12, 15):
            ecrire(du_jour)
            self.assertEqual(pa.charger_tbe(historique=f, aujourdhui=date(2026, 1, 3)), {"111": 9.5})
