import csv, tempfile, unittest
from datetime import date
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import importer_leboncoin as imp
from unittest import mock

_sans_reference = mock.patch.object(imp.prix_aberrants, "charger_tbe", lambda chemin=None: {})      # les essais ne dépendent pas des prix réels du dépôt


def setUpModule():
    _sans_reference.start()


def tearDownModule():
    _sans_reference.stop()

ISBN_A, ISBN_B = "9782070333707", "9782070506736"
CONNUES = {ISBN_A, ISBN_B}
JOUR = date(2026, 10, 24)
ENTETE = "isbn13,etat,prix,titre,lien,statut,age_jours,date\n"


def ligne(isbn=ISBN_A, etat="bon", prix="12.50", titre="LDVELH Le Sorcier Majdar", lien="https://www.leboncoin.fr/ad/livres/1", statut="actif", age="3", jour="2026-10-24"):
    return f'{isbn},{etat},{prix},"{titre}",{lien},{statut},{age},{jour}\n'


def corps(*lignes):
    return "Relevé du soir\n\n```csv\n" + ENTETE + "".join(lignes) + "```\n"


def lire(d, nom):
    with open(Path(d) / nom, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


class TestEtalerLots(unittest.TestCase):
    def test_chaque_livre_du_lot_recoit_sa_part(self):
        lots = {"L": {"isbns": ["a", "b"], "poids": {"a": 10, "b": 30}}}
        annonces = {"a": {"bon": [[40.0, "Mes livres", "L", "leboncoin", "2026-10-24", None]]}, "c": {"bon": [[5.0, "Autre", "M", "leboncoin", "2026-10-24", None]]}}
        imp.etaler_lots(annonces, lots)
        self.assertEqual(annonces["a"]["bon"], [[10.0, "Lot de 2 livres · Mes livres", "L", "leboncoin", "2026-10-24", None]])
        self.assertEqual(annonces["b"]["bon"], [[30.0, "Lot de 2 livres · Mes livres", "L", "leboncoin", "2026-10-24", None]])
        self.assertEqual(annonces["c"]["bon"][0][1], "Autre")


class TestRevendeurs(unittest.TestCase):
    AMAZON = "https://www.amazon.fr/dp/2070333701"          # ISBN-10 de 9782070333707
    FNAC = "https://www.fnac.com/SearchResult/ResultList.aspx?Search=9782070333707"
    ABE = "https://www.abebooks.fr/servlet/SearchResults?isbn=9782070333707"
    RECYCLIVRE = "https://www.recyclivre.com/boutique/produits/recherche?q=9782070333707"

    def test_isbn10(self):
        self.assertEqual(imp.isbn10("9782070333707"), "2070333701")
        self.assertIsNone(imp.isbn10("9791234567896"))

    def test_sources_des_liens(self):
        self.assertEqual([imp.source_du_lien(x) for x in (self.AMAZON, self.FNAC, self.ABE, self.RECYCLIVRE)], ["amazon", "fnac", "abebooks", "recyclivre"])
        for non in ("https://www.amazon.fr/dp/2070333701?tag=x", "https://evil.example/https://www.fnac.com/SearchResult/ResultList.aspx?Search=9782070333707",
                    "https://www.fnac.com/SearchResult/ResultList.aspx?Search=abc"):
            self.assertIsNone(imp.source_du_lien(non))

    def valide(self, lien, isbn=ISBN_A, prix="30.00", fdp=""):
        r = {"isbn13": isbn, "etat": "bon", "prix": prix, "titre": "Défis", "lien": lien, "date": "2026-10-24", "fdp": fdp, "statut": "actif"}
        return imp.valider(r, JOUR, CONNUES)

    def test_lien_distinct_par_offre_et_port_reel(self):
        ok, _ = self.valide(self.FNAC, prix="58.44", fdp="3.49")
        self.assertEqual((ok["trouvee_par"], ok["fdp"]), ("fnac", "3.49"))
        self.assertEqual(ok["lien"], self.FNAC + "#bon-5844")
        autre, _ = self.valide(self.FNAC, prix="70.51", fdp="3.49")
        self.assertNotEqual(ok["lien"], autre["lien"])          # deux offres du même revendeur ne s'écrasent pas

    def test_recyclivre_lien_conforme_a_lisbn(self):
        ok, _ = self.valide(self.RECYCLIVRE, prix="32.83")
        self.assertEqual((ok["trouvee_par"], ok["lien"]), ("recyclivre", self.RECYCLIVRE + "#bon-3283"))
        self.assertEqual(self.valide(self.RECYCLIVRE, isbn=ISBN_B)[1], "lien sans rapport avec l'ISBN")

    def test_port_absent_vaut_zero_et_non_les_frais_vinted(self):
        ok, _ = self.valide(self.AMAZON)
        self.assertEqual(ok["fdp"], "0.00")

    def test_lien_sans_rapport_avec_lisbn_refuse(self):
        self.assertEqual(self.valide(self.FNAC, isbn=ISBN_B)[1], "lien sans rapport avec l'ISBN")
        self.assertEqual(self.valide(self.AMAZON, isbn=ISBN_B)[1], "lien sans rapport avec l'ISBN")

    def test_import_dans_les_fichiers_du_revendeur(self):
        with tempfile.TemporaryDirectory() as d:
            c = "```csv\n" + ENTETE.strip() + ",fdp\n" + f'{ISBN_A},bon,58.44,"Défis",{self.FNAC},actif,0,2026-10-24,3.49\n' + f'{ISBN_A},bon,70.51,"Défis",{self.FNAC},actif,0,2026-10-24,3.49\n' + "```\n"
            b = imp.importer(c, JOUR, d, CONNUES)
            self.assertEqual(b["acceptees"], 2)
            self.assertEqual(len(lire(d, "annonces-fnac-2026-10-24.csv")), 2)
            self.assertEqual(len(lire(d, "fnac-2026-10-24.csv")), 1)


class TestVinted(unittest.TestCase):
    LV = "https://www.vinted.fr/items/10561472673-ldvelh-grande-menace-des-robots"

    def test_vinted_a_ses_propres_fichiers_et_sa_source(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(corps(ligne(prix="10"), ligne(prix="8", lien=self.LV), ligne(prix="6", lien="https://www.vinted.fr/items/2-x", statut="vendu")), JOUR, d, CONNUES)
            self.assertEqual((b["acceptees"], b["refusees"]), (3, 0))
            self.assertEqual({r["trouvee_par"] for r in lire(d, "annonces-vinted-2026-10-24.csv")}, {"vinted"})
            self.assertEqual({r["trouvee_par"] for r in lire(d, "annonces-leboncoin-2026-10-24.csv")}, {"leboncoin"})
            self.assertEqual(lire(d, "vinted-2026-10-24.csv")[0]["prix_median"], "8.00")           # la cote lit chaque source séparément
            self.assertEqual(lire(d, "vinted-vendus-2026-10-24.csv")[0]["prix_median"], "6.00")
            self.assertEqual(lire(d, "leboncoin-2026-10-24.csv")[0]["prix_median"], "10.00")       # Leboncoin inchangé

    def test_liens_acceptes_et_refuses(self):
        self.assertEqual(imp.source_du_lien(self.LV), "vinted")
        self.assertEqual(imp.source_du_lien("https://www.vinted.fr/items/42"), "vinted")
        self.assertEqual(imp.source_du_lien("https://www.leboncoin.fr/ad/livres/1"), "leboncoin")
        for mauvais in ("http://www.vinted.fr/items/1-x", "https://www.vinted.fr/member/1", "https://vinted.fr.evil.com/items/1-x", "https://www.vinted.fr/items/x", ""):
            self.assertIsNone(imp.source_du_lien(mauvais), mauvais)

    def test_reagreger_refait_vinted_comme_leboncoin(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="8", lien=self.LV)), JOUR, d, CONNUES)
            (Path(d) / "vinted-2026-10-24.csv").unlink()
            imp.reagreger(d, lots={})
            self.assertEqual(lire(d, "vinted-2026-10-24.csv")[0]["prix_median"], "8.00")


class TestFdp(unittest.TestCase):
    """Colonne fdp : frais ajoutés au prix (Vinted et Leboncoin : protection 0,70 € + 5 % et port 3 €, comme le prix livré d'eBay). La médiane de la cote reste sur le prix nu."""
    ENTETE_FDP = "isbn13,etat,prix,fdp,titre,lien,statut,age_jours,date\n"
    LV = "https://www.vinted.fr/items/1-x"

    def corps(self, *lignes):
        return "```csv\n" + self.ENTETE_FDP + "".join(lignes) + "```\n"

    def test_fdp_gardee_dans_les_annonces_et_mediane_sur_le_prix_nu(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(self.corps(f'{ISBN_A},bon,10.00,4.20,"Titre A",{self.LV},actif,1,2026-10-24\n',
                                    f'{ISBN_A},bon,20.00,0.00,"Titre B",https://www.leboncoin.fr/ad/livres/2,actif,1,2026-10-24\n'), JOUR, d, CONNUES)
            self.assertEqual(lire(d, "annonces-vinted-2026-10-24.csv")[0]["fdp"], "4.20")
            self.assertEqual(lire(d, "annonces-leboncoin-2026-10-24.csv")[0]["fdp"], "4.70")          # Leboncoin à 0 : même prix livré que Vinted
            self.assertEqual(lire(d, "vinted-2026-10-24.csv")[0]["prix_median"], "10.00")           # prix nu : les frais n'entrent pas dans la médiane

    def test_relevé_sans_colonne_fdp(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="10", lien=self.LV), ligne(prix="12", lien="https://www.leboncoin.fr/ad/livres/3")), JOUR, d, CONNUES)
            self.assertEqual(lire(d, "annonces-leboncoin-2026-10-24.csv")[0]["fdp"], "4.30")      # Leboncoin : même prix livré que Vinted et eBay
            self.assertEqual(lire(d, "annonces-vinted-2026-10-24.csv")[0]["fdp"], "4.20")          # Vinted : 0,70 € + 5 % + 3 €, comme le bot

    def test_etat_suppose_garde_ou_vide(self):
        entete = "isbn13,etat,prix,fdp,titre,lien,statut,age_jours,date,etat_suppose\n"
        with tempfile.TemporaryDirectory() as d:
            imp.importer("```csv\n" + entete + f'{ISBN_A},bon,10.00,4.20,"Titre A",{self.LV},actif,1,2026-10-24,1\n'
                         + f'{ISBN_A},convenable,12.00,4.30,"Titre B",https://www.vinted.fr/items/2-y,actif,1,2026-10-24,0\n'
                         + f'{ISBN_A},bon,14.00,4.40,"Titre C",https://www.vinted.fr/items/3-z,actif,1,2026-10-24,\n```\n', JOUR, d, CONNUES)
            valeurs = {r["titre"]: r["etat_suppose"] for r in lire(d, "annonces-vinted-2026-10-24.csv")}
            self.assertEqual(valeurs, {"Titre A": "1", "Titre B": "0", "Titre C": ""})

    def test_fdp_invraisemblable_refusee(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(self.corps(f'{ISBN_A},bon,10.00,99.00,"Titre A",{self.LV},actif,1,2026-10-24\n',
                                        f'{ISBN_A},bon,10.00,abc,"Titre B",https://www.vinted.fr/items/2-y,actif,1,2026-10-24\n'), JOUR, d, CONNUES)
            self.assertEqual((b["acceptees"], b["refusees"]), (0, 2))


class TestImporter(unittest.TestCase):
    def test_import_ecrit_les_quatre_fichiers(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(corps(ligne(prix="10"), ligne(prix="14", lien="https://www.leboncoin.fr/ad/livres/2"),
                                   ligne(prix="9", lien="https://www.leboncoin.fr/ad/livres/3", statut="vendu")), JOUR, d, CONNUES)
            self.assertEqual((b["acceptees"], b["refusees"], b["jours"]), (3, 0, ["2026-10-24"]))
            act = lire(d, "annonces-leboncoin-2026-10-24.csv")
            self.assertEqual(len(act), 2)
            self.assertEqual({r["trouvee_par"] for r in act}, {"leboncoin"})
            self.assertEqual(list(act[0].keys()), imp.COLONNES_ANNONCES)         # même format que annonces-*.csv d'eBay
            self.assertEqual(len(lire(d, "vendus-leboncoin-2026-10-24.csv")), 1)
            ag = lire(d, "leboncoin-2026-10-24.csv")[0]
            self.assertEqual((ag["nb_annonces"], ag["prix_min"], ag["prix_median"], ag["prix_max"]), ("2", "10.00", "12.00", "14.00"))
            self.assertEqual(lire(d, "leboncoin-vendus-2026-10-24.csv")[0]["prix_median"], "9.00")

    def test_refus(self):
        cas = {"édition inconnue": ligne(isbn="9782070999996"), "ISBN invalide": ligne(isbn="123"), "état inconnu": ligne(etat="neuf"),
               "prix hors limites": ligne(prix="0.1"), "lien non conforme": ligne(lien="https://exemple.fr/x"),
               "date hors fenêtre": ligne(jour="2026-09-01"), "statut inconnu": ligne(statut="supprimer"), "prix illisible": ligne(prix="abc")}
        for raison, l in cas.items():
            with tempfile.TemporaryDirectory() as d:
                b = imp.importer(corps(l), JOUR, d, CONNUES)
                self.assertEqual(b["acceptees"], 0, raison)
                self.assertTrue(any(k.startswith(raison.split(" (")[0]) for k in b["raisons"]), (raison, b["raisons"]))
                self.assertEqual(list(Path(d).iterdir()), [], raison)            # rien d'écrit

    def test_titre_nettoye(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(titre="<script>alert(1)</script> LDVELH  Majdar")), JOUR, d, CONNUES)
            t = lire(d, "annonces-leboncoin-2026-10-24.csv")[0]["titre"]
            self.assertNotIn("<", t); self.assertNotIn(">", t); self.assertIn("LDVELH Majdar", t)

    def test_rejouer_donne_le_meme_resultat(self):
        with tempfile.TemporaryDirectory() as d:
            c = corps(ligne(prix="10"), ligne(prix="14", lien="https://www.leboncoin.fr/ad/livres/2"))
            imp.importer(c, JOUR, d, CONNUES); premier = (Path(d) / "leboncoin-2026-10-24.csv").read_text(encoding="utf-8")
            imp.importer(c, JOUR, d, CONNUES)
            self.assertEqual((Path(d) / "leboncoin-2026-10-24.csv").read_text(encoding="utf-8"), premier)
            self.assertEqual(len(lire(d, "annonces-leboncoin-2026-10-24.csv")), 2)

    def test_vendue_quitte_les_actives_et_ne_revient_pas(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="10")), JOUR, d, CONNUES)
            imp.importer(corps(ligne(prix="10", statut="vendu")), JOUR, d, CONNUES)
            self.assertFalse((Path(d) / "annonces-leboncoin-2026-10-24.csv").exists())
            self.assertFalse((Path(d) / "leboncoin-2026-10-24.csv").exists())
            self.assertEqual(len(lire(d, "vendus-leboncoin-2026-10-24.csv")), 1)
            imp.importer(corps(ligne(prix="10")), JOUR, d, CONNUES)             # un relevé en retard la redonne « active » : elle reste vendue
            self.assertFalse((Path(d) / "annonces-leboncoin-2026-10-24.csv").exists())

    def test_retiree_quitte_les_actives_sans_compter_comme_une_vente(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="10")), JOUR, d, CONNUES)
            self.assertEqual(imp.importer(corps(ligne(prix="10", statut="retire")), JOUR, d, CONNUES)["acceptees"], 1)
            imp.importer(corps(ligne(prix="10")), JOUR, d, CONNUES)             # un relevé en retard ne la ramène pas
            self.assertEqual(sorted(f.name for f in Path(d).iterdir()), ["retires-leboncoin-2026-10-24.csv"])

    def test_l_heure_de_la_vente_est_celle_du_premier_signalement(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="10", statut="vendu")), JOUR, d, CONNUES)
            f = Path(d) / "vendus-leboncoin-2026-10-24.csv"
            heure = lire(d, f.name)[0]["heure"]
            self.assertRegex(heure, r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
            f.write_text(f.read_text(encoding="utf-8").replace(heure, "2026-10-24T08:00:00Z"), encoding="utf-8")
            imp.importer(corps(ligne(prix="10", statut="vendu")), JOUR, d, CONNUES)
            self.assertEqual(lire(d, f.name)[0]["heure"], "2026-10-24T08:00:00Z")

    def test_trop_de_lignes_et_texte_libre(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(corps(*[ligne(lien=f"https://www.leboncoin.fr/ad/livres/{i}") for i in range(imp.MAX_LIGNES + 1)]), JOUR, d, CONNUES)
            self.assertEqual(b["acceptees"], 0)
            self.assertEqual(imp.importer("bonjour, rien à voir", JOUR, d, CONNUES)["acceptees"], 0)
            self.assertEqual(list(Path(d).iterdir()), [])

    def test_bloc_sans_balise(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(imp.importer(ENTETE + ligne(), JOUR, d, CONNUES)["acceptees"], 1)

    def test_un_lot_repartit_son_prix_entre_ses_livres(self):
        lien = "https://www.leboncoin.fr/ad/livres/77"
        lot = {"isbns": [ISBN_A, ISBN_B], "poids": {ISBN_A: 10.0, ISBN_B: 30.0}}
        self.assertEqual([(i, round(p, 2)) for i, p in imp.repartir_lot(40.0, lot)], [(ISBN_A, 10.0), (ISBN_B, 30.0)])
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="40", lien=lien), ligne(isbn=ISBN_B, prix="28", lien="https://www.leboncoin.fr/ad/livres/78")), JOUR, d, CONNUES)
            avant = {r["isbn13"]: r["prix_median"] for r in lire(d, "leboncoin-2026-10-24.csv")}
            self.assertEqual(avant[ISBN_A], "40.00")                      # sans registre : le prix entier
            imp.reagreger(d, {lien: lot})
            apres = {r["isbn13"]: r for r in lire(d, "leboncoin-2026-10-24.csv")}
            self.assertEqual(apres[ISBN_A]["prix_median"], "10.00")       # sa part du lot
            self.assertEqual(apres[ISBN_B]["nb_annonces"], "2")           # sa part du lot + son annonce seule
            self.assertEqual(apres[ISBN_B]["prix_min"], "28.00")
            self.assertEqual(apres[ISBN_B]["prix_max"], "30.00")
            imp.reagreger(d, {lien: lot})                                  # rejouer donne le même résultat
            self.assertEqual({r["isbn13"]: r for r in lire(d, "leboncoin-2026-10-24.csv")}, apres)

    def test_les_lots_enregistres_sont_valides(self):
        with tempfile.TemporaryDirectory() as vide:          # le fichier tenu à la main seulement, sans les lots du bot
            lots = imp.charger_lots(dossier=vide)
        for lien, lot in lots.items():
            self.assertTrue(lien.startswith("https://www.leboncoin.fr/"))
            self.assertTrue(set(lot["isbns"]) <= set(lot["poids"]) and all(float(v) > 0 for v in lot["poids"].values()))



ENTETE_LOT = "isbn13,etat,prix,titre,lien,statut,age_jours,date,lot,confirmation\n"


def corps_lot(*lignes):
    return "```csv\n" + ENTETE_LOT + "".join(lignes) + "```\n"


def ligne_lot(lot, confirmation="confirmé", prix="69", lien="https://www.vinted.fr/items/10777931586-lot"):
    return f'{lot.split("|")[0]},bon,{prix},"lot livres dont vous êtes le héro",{lien},actif,2,2026-10-24,{lot},{confirmation}\n'


class TestLotsDuBot(unittest.TestCase):
    LIEN = "https://www.vinted.fr/items/10777931586-lot"

    def test_un_lot_envoye_par_le_bot_est_accepte_avec_ses_livres(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(corps_lot(ligne_lot(f"{ISBN_A}|{ISBN_B}")), JOUR, d, CONNUES)
            self.assertEqual((b["acceptees"], b["refusees"]), (1, 0))
            r = lire(d, "annonces-vinted-2026-10-24.csv")[0]
            self.assertEqual((r["lot"], r["confirmation"]), (f"{ISBN_A}|{ISBN_B}", "confirmé"))

    def test_le_prix_du_lot_est_reparti_dans_la_cote(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps_lot(ligne_lot(f"{ISBN_A}|{ISBN_B}", prix="40")), JOUR, d, CONNUES)
            with mock.patch.object(imp.prix_aberrants, "charger_tbe", lambda chemin=None: {ISBN_A: 10.0, ISBN_B: 30.0}):
                lots = imp.charger_lots(dossier=d)
                imp.reagreger(d, lots)
            cote = {r["isbn13"]: r["prix_median"] for r in lire(d, "vinted-2026-10-24.csv")}
            self.assertEqual(cote, {ISBN_A: "10.00", ISBN_B: "30.00"})

    def test_un_livre_en_deux_exemplaires_pese_deux_fois(self):
        lot = {"isbns": [ISBN_A, ISBN_B], "quantites": {ISBN_A: 2, ISBN_B: 1}, "poids": {ISBN_A: 10.0, ISBN_B: 10.0}}
        self.assertEqual([(i, round(p, 2)) for i, p in imp.repartir_lot(30.0, lot)], [(ISBN_A, 10.0), (ISBN_B, 10.0)])

    def test_la_mention_lot_et_la_confirmation_sont_affichees(self):
        lots = {"L": {"isbns": ["a", "b"], "quantites": {"a": 2, "b": 1}, "poids": {"a": 1, "b": 1}, "confirmation": "semi-confirmé"}}
        annonces = {"a": {"bon": [[30.0, "Mes livres", "L", "vinted", "2026-10-24", None]]}}
        imp.etaler_lots(annonces, lots)
        self.assertEqual(annonces["b"]["bon"][0][1], "Lot de 3 livres (semi-confirmé) · Mes livres")

    def test_lot_refuse_si_une_edition_est_inconnue_ou_confirmation_absente(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(corps_lot(ligne_lot(f"{ISBN_A}|9782070000000"), ligne_lot(f"{ISBN_A}|{ISBN_B}", confirmation="", lien="https://www.vinted.fr/items/2-x"),
                                       ligne_lot(f"{ISBN_A}", lien="https://www.vinted.fr/items/3-x")), JOUR, d, CONNUES)
            self.assertEqual(b["acceptees"], 0)
            self.assertEqual(b["refusees"], 3)


class TestAVerifier(unittest.TestCase):
    """Colonne verif : annonce d'édition incertaine. Fichier à part, jamais dans la cote."""
    ENTETE_VERIF = "isbn13,etat,prix,fdp,titre,lien,statut,age_jours,date,verif\n"
    LV = "https://www.vinted.fr/items/1-x"

    def corps(self, *lignes):
        return "```csv\n" + self.ENTETE_VERIF + "".join(lignes) + "```\n"

    def test_ligne_a_verifier_va_dans_son_fichier_et_pas_dans_la_cote(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(self.corps(f'{ISBN_A},bon,10.00,4.20,"Titre A",{self.LV},actif,1,2026-10-24,1\n',
                                        f'{ISBN_B},bon,10.00,4.20,"Titre A",{self.LV},actif,1,2026-10-24,1\n',
                                        f'{ISBN_A},bon,12.00,4.60,"Titre C",https://www.vinted.fr/items/2-y,actif,1,2026-10-24,\n'), JOUR, d, CONNUES)
            self.assertEqual((b["acceptees"], b["a_verifier"], b["refusees"]), (3, 2, 0))
            self.assertEqual(sorted((r["isbn13"], r["lien"]) for r in lire(d, "incertaines-vinted-2026-10-24.csv")), [(ISBN_A, self.LV), (ISBN_B, self.LV)])
            self.assertEqual([r["lien"] for r in lire(d, "annonces-vinted-2026-10-24.csv")], ["https://www.vinted.fr/items/2-y"])
            self.assertEqual(lire(d, "vinted-2026-10-24.csv")[0]["nb_annonces"], "1")          # la médiane de la cote ne voit que l'annonce sûre
            self.assertIn("dont 2 à vérifier", imp.compte_rendu(b))

    def test_rejouer_ne_double_rien_et_une_vendue_a_verifier_est_refusee(self):
        with tempfile.TemporaryDirectory() as d:
            relevé = self.corps(f'{ISBN_A},bon,10.00,4.20,"Titre A",{self.LV},actif,1,2026-10-24,1\n')
            imp.importer(relevé, JOUR, d, CONNUES)
            imp.importer(relevé, JOUR, d, CONNUES)
            self.assertEqual(len(lire(d, "incertaines-vinted-2026-10-24.csv")), 1)
            b = imp.importer(self.corps(f'{ISBN_A},bon,10.00,4.20,"Titre A",{self.LV},vendu,1,2026-10-24,1\n'), JOUR, d, CONNUES)
            self.assertEqual(b["raisons"], {"annonce à vérifier déjà vendue": 1})

    def test_fenetre_d_une_semaine(self):
        with tempfile.TemporaryDirectory() as d:
            b = imp.importer(self.corps(f'{ISBN_A},bon,10.00,4.20,"Titre A",{self.LV},actif,1,2026-10-17,\n',
                                        f'{ISBN_A},bon,10.00,4.20,"Titre A",https://www.vinted.fr/items/3-z,actif,1,2026-10-15,\n'), JOUR, d, CONNUES)
            self.assertEqual((b["acceptees"], b["raisons"]), (1, {"date hors fenêtre": 1}))


class TestDatePublication(unittest.TestCase):
    def test_chaque_annonce_est_datee_de_sa_publication(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="10", age="0"), ligne(prix="14", age="21", lien="https://www.leboncoin.fr/ad/livres/2"),
                               ligne(prix="16", age="21", lien="https://www.leboncoin.fr/ad/livres/3")), JOUR, d, CONNUES)
            ag = {r["date"]: r for r in lire(d, "leboncoin-2026-10-24.csv")}
            self.assertEqual(sorted(ag), ["2026-10-03", "2026-10-24"])                 # 24 octobre moins 21 jours = 3 octobre
            self.assertEqual((ag["2026-10-24"]["nb_annonces"], ag["2026-10-24"]["prix_median"]), ("1", "10.00"))
            self.assertEqual((ag["2026-10-03"]["nb_annonces"], ag["2026-10-03"]["prix_median"]), ("2", "15.00"))

    def test_age_inconnu_ou_illisible_compte_comme_vue_ce_jour(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="10", age="0"), ligne(prix="12", age="", lien="https://www.leboncoin.fr/ad/livres/2")), JOUR, d, CONNUES)
            self.assertEqual({r["date"] for r in lire(d, "leboncoin-2026-10-24.csv")}, {"2026-10-24"})

    def test_les_ventes_gardent_le_jour_du_relevé(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="9", age="21", statut="vendu")), JOUR, d, CONNUES)
            self.assertEqual([r["date"] for r in lire(d, "leboncoin-vendus-2026-10-24.csv")], ["2026-10-24"])

    def test_vinted_aussi_et_reagreger_refait_les_dates(self):
        with tempfile.TemporaryDirectory() as d:
            imp.importer(corps(ligne(prix="9", age="150", lien="https://www.vinted.fr/items/1-x")), JOUR, d, CONNUES)
            (Path(d) / "vinted-2026-10-24.csv").unlink()
            imp.reagreger(d, {})
            self.assertEqual([r["date"] for r in lire(d, "vinted-2026-10-24.csv")], ["2026-05-27"])      # 150 jours avant le 24 octobre

    def test_une_annonce_de_lot_garde_la_date_de_son_annonce(self):
        lots = {"https://www.leboncoin.fr/ad/livres/9": {"isbns": [ISBN_A, ISBN_B], "poids": {ISBN_A: 10.0, ISBN_B: 10.0}}}
        lignes = [{"isbn13": ISBN_A, "etat": "bon", "prix": "20.00", "lien": "https://www.leboncoin.fr/ad/livres/9", "age_jours": "10"}]
        r = imp._agreger(lignes, "2026-10-24", lots, datees=True)
        self.assertEqual({(x["isbn13"], x["date"], x["prix_median"]) for x in r}, {(ISBN_A, "2026-10-14", "10.00"), (ISBN_B, "2026-10-14", "10.00")})

    def test_une_part_de_lot_arrondie_a_zero_n_est_pas_enregistree(self):
        lots = {"https://www.vinted.fr/items/9": {"isbns": [ISBN_A, ISBN_B], "poids": {ISBN_A: 0.01, ISBN_B: 20.0}}}
        lignes = [{"isbn13": ISBN_B, "etat": "bon", "prix": "10.00", "lien": "https://www.vinted.fr/items/9", "age_jours": "0"}]
        r = imp._agreger(lignes, "2026-10-24", lots, datees=True)
        self.assertEqual([(x["isbn13"], x["prix_median"]) for x in r], [(ISBN_B, "10.00")])


if __name__ == "__main__":
    unittest.main()


class TestPrixAberrants(unittest.TestCase):
    def test_une_annonce_a_trois_fois_le_tbe_est_ecartee_de_la_cote(self):
        lignes = [{"isbn13": "111", "etat": "bon", "prix": "10", "fdp": "0", "lien": "http://a", "age_jours": "0"},
                  {"isbn13": "111", "etat": "bon", "prix": "29", "fdp": "2", "lien": "http://b", "age_jours": "0"},
                  {"isbn13": "111", "etat": "bon", "prix": "12", "fdp": "0", "lien": "http://c", "age_jours": "0"}]
        r = imp._agreger(lignes, "2026-10-24", {}, tbe={"111": 10.0})
        self.assertEqual((r[0]["nb_annonces"], r[0]["prix_max"]), (2, "12.00"))          # 29 + 2 de port = 31, soit plus de 3 × 10

    def test_sans_prix_de_reference_rien_n_est_ecarte(self):
        lignes = [{"isbn13": "111", "etat": "bon", "prix": "500", "fdp": "0", "lien": "http://a", "age_jours": "0"}]
        self.assertEqual(imp._agreger(lignes, "2026-10-24", {}, tbe={})[0]["nb_annonces"], 1)


class TestEtapes(unittest.TestCase):
    BLOC = '```csv\nisbn13,etat\n```\n\n```json\n{"etapes":{"jours":{"2026-11-16":{"vinted":{"etape1":6,"etape2":3,"non_validee":1,"lot":1,"hors_genre":0},"leboncoin":{"etape1":2,"etape2":0,"non_validee":0,"lot":0,"hors_genre":1}}}}}\n```\n'

    def test_le_bloc_json_est_lu(self):
        e = imp.extraire_etapes(self.BLOC)["2026-11-16"]
        self.assertEqual({k: v for k, v in e["vinted"].items() if v}, {"etape1": 6, "etape2": 3, "non_validee": 1, "lot": 1})
        self.assertEqual(e["leboncoin"]["hors_genre"], 1)

    def test_les_raisons_sont_lues_et_enregistrees(self):
        brut = '```json\n{"etapes":{"jours":{"2026-11-16":{"vinted":{"etape1":1,"etape2":0,"non_validee":3,"lot":0,"hors_genre":0,"r_supposee_sans_photo":2,"r_page_pas_lue":1}}}}}\n```'
        e = imp.extraire_etapes(brut)["2026-11-16"]["vinted"]
        self.assertEqual((e["r_supposee_sans_photo"], e["r_page_pas_lue"], e["r_a_identifier"]), (2, 1, 0))
        with tempfile.TemporaryDirectory() as d:
            imp.enregistrer_etapes({"2026-11-16": {"vinted": e}}, d)
            with open(Path(d) / "etapes-2026-11-16.csv", newline="", encoding="utf-8") as f:
                self.assertEqual(next(csv.DictReader(f))["r_supposee_sans_photo"], "2")

    def test_raison_illisible_refuse_la_ligne(self):
        brut = '```json\n{"etapes":{"jours":{"2026-11-16":{"vinted":{"etape1":1,"etape2":0,"non_validee":3,"lot":0,"hors_genre":0,"r_page_pas_lue":"x"}}}}}\n```'
        self.assertEqual(imp.extraire_etapes(brut), {})

    def test_le_csv_reste_le_premier_bloc(self):
        self.assertNotIn("etapes", imp.extraire_csv(self.BLOC))

    def test_sans_bloc_ou_bloc_illisible_rien_n_est_lu(self):
        self.assertEqual(imp.extraire_etapes("```csv\na\n```"), {})
        self.assertEqual(imp.extraire_etapes("```json\n{pas du json\n```"), {})
        self.assertEqual(imp.extraire_etapes('```json\n{"etapes":{"jours":[1]}}\n```'), {})

    def test_valeurs_incorrectes_refusees(self):
        brut = '```json\n{"etapes":{"jours":{"hier":{"vinted":{"etape1":1,"etape2":0,"non_validee":0,"lot":0,"hors_genre":0}},"2026-11-16":{"vinted":{"etape1":-4,"etape2":0,"non_validee":0,"lot":0,"hors_genre":0},"leboncoin":{"etape1":"x"}}}}}\n```'
        self.assertEqual(imp.extraire_etapes(brut), {})

    def test_le_dernier_comptage_du_jour_remplace_le_precedent(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(imp.enregistrer_etapes(imp.extraire_etapes(self.BLOC), d), 1)
            nouveau = imp.extraire_etapes(self.BLOC.replace('"etape1":6', '"etape1":9'))
            imp.enregistrer_etapes({"2026-11-16": {"vinted": nouveau["2026-11-16"]["vinted"]}}, d)
            with open(Path(d) / "etapes-2026-11-16.csv", newline="", encoding="utf-8") as f:
                lignes = {r["source"]: r for r in csv.DictReader(f)}
            self.assertEqual(lignes["vinted"]["etape1"], "9")
            self.assertEqual(lignes["leboncoin"]["etape1"], "2")          # l'autre source est conservée

    def test_importer_ecrit_le_fichier_sans_toucher_aux_annonces(self):
        with tempfile.TemporaryDirectory() as d:
            bilan = imp.importer(self.BLOC, date(2026, 11, 16), d, connues=set())
            self.assertEqual(bilan["etapes"], 1)
            self.assertEqual(sorted(p.name for p in Path(d).iterdir()), ["etapes-2026-11-16.csv"])
            self.assertIn("Validation par étape : 1 jour(s)", imp.compte_rendu(bilan))
