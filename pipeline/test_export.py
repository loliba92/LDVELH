import sys, tempfile, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from datetime import date
from export_site import avec_frais, frais_par_lien, duree_en_ligne, mettre_a_jour_disparues, aligner, annonces_cumulees, annonces_incertaines, extraire_butin, totaux_lots, liens_vendus_le, calculer_offre, premieres_vues, fabriquer_minis, source_de_ligne, rapprocher_etat


def e(prix):
    return {"prix": prix, "source": "archives"}


def a(prix):
    return {"prix": prix, "source": "actuel"}


class TestAligner(unittest.TestCase):
    def test_tbe_sous_le_be_est_remonte(self):
        p = {"convenable": e(10), "bon": e(15), "tres_bon": e(12)}
        self.assertEqual(aligner(p), 1)
        self.assertEqual(p["tres_bon"]["prix"], 18)                    # bon état + 20 %
        self.assertTrue(p["tres_bon"]["ajuste"])

    def test_tbe_sous_le_c_et_le_be(self):
        p = {"convenable": e(39.26), "bon": e(45.15), "tres_bon": e(29.38)}
        aligner(p)
        self.assertEqual((p["convenable"]["prix"], p["bon"]["prix"], p["tres_bon"]["prix"]), (39.26, 45.15, 54.18))

    def test_be_sous_le_c_est_remonte(self):
        p = {"convenable": e(20), "bon": e(18), "tres_bon": e(25)}
        aligner(p)
        self.assertEqual((p["bon"]["prix"], p["tres_bon"]["prix"]), (24, 25))        # convenable + 20 %, le très bon état reste au-dessus

    def test_prix_egaux_et_ordre_normal_inchanges(self):
        for p in ({"convenable": e(10), "bon": e(10), "tres_bon": e(10)}, {"convenable": e(5), "bon": e(8), "tres_bon": e(12)}):
            self.assertEqual(aligner(p), 0)
            self.assertFalse(any("ajuste" in v for v in p.values()))

    def test_archive_gonflee_ne_tire_pas_un_prix_actuel(self):
        """BE d'archive à 50, TBE actuel à 7,5 : c'est le BE d'archive qu'on ramène, pas le TBE actuel qu'on remonte."""
        p = {"convenable": e(5), "bon": e(50), "tres_bon": a(7.5)}
        self.assertEqual(aligner(p), 1)
        self.assertEqual((p["bon"]["prix"], p["tres_bon"]["prix"]), (6.25, 7.5))      # l'archive est ramenée à TBE ÷ 1,2
        self.assertTrue(p["bon"]["ajuste"])
        self.assertNotIn("ajuste", p["tres_bon"])

    def test_cascade_vers_le_convenable(self):
        p = {"convenable": e(40), "bon": e(50), "tres_bon": a(7.5)}
        aligner(p)
        self.assertEqual((p["convenable"]["prix"], p["bon"]["prix"], p["tres_bon"]["prix"]), (5.21, 6.25, 7.5))

    def test_etat_inferieur_actuel_remonte_l_etat_superieur(self):
        p = {"bon": a(30), "tres_bon": e(20)}
        aligner(p)
        self.assertEqual(p["tres_bon"]["prix"], 36)

    def test_etat_manquant_ignore(self):
        p = {"convenable": e(10), "tres_bon": e(8)}
        self.assertEqual(aligner(p), 1)
        self.assertEqual(p["tres_bon"]["prix"], 12)
        self.assertEqual(aligner({"bon": e(9)}), 0)

    def test_ecart_reglable(self):
        p = {"bon": e(15), "tres_bon": e(12)}
        aligner(p, 1.1)
        self.assertEqual(p["tres_bon"]["prix"], 16.5)


class TestAnnoncesIncertaines(unittest.TestCase):
    def fichiers(self, **jours):
        d = Path(tempfile.mkdtemp())
        for jour, lignes in jours.items():
            f = d / f"incertaines-vinted-{jour}.csv"
            f.write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par,fdp\n" + "".join(f"{l}\n" for l in lignes), encoding="utf-8")
        return sorted(d.glob("incertaines-*.csv"))

    def test_rattachee_a_chaque_edition_possible_avec_leur_nombre(self):
        f = self.fichiers(**{"2026-10-28": ["111,bon,10.00,Livre A,http://a,1,vinted,4.00", "222,bon,10.00,Livre A,http://a,1,vinted,4.00", "111,bon,8.00,Livre B,http://b,1,vinted,3.50"]})
        r = annonces_incertaines(f, set())
        self.assertEqual(r["111"], [[11.5, "Livre B", "http://b", "vinted", "2026-10-28", 1], [14.0, "Livre A", "http://a", "vinted", "2026-10-28", 2]])
        self.assertEqual(r["222"], [[14.0, "Livre A", "http://a", "vinted", "2026-10-28", 2]])

    def test_une_annonce_deja_retenue_avec_certitude_ou_vendue_est_ecartee(self):
        f = self.fichiers(**{"2026-10-28": ["111,bon,10.00,Livre A,http://a,1,vinted,4.00", "111,bon,8.00,Livre B,http://b,1,vinted,3.50"]})
        self.assertEqual([l[2] for l in annonces_incertaines(f, {"http://a"})["111"]], ["http://b"])
        self.assertEqual(annonces_incertaines(f, {"http://a", "http://b"}), {})

    def test_la_version_la_plus_recente_l_emporte_et_les_vieilles_sont_oubliees(self):
        f = self.fichiers(**{"2026-10-01": ["111,bon,10.00,Vieille,http://v,1,vinted,4.00", "111,bon,9.00,Ancien prix,http://a,1,vinted,4.00"],
                             "2026-10-28": ["111,bon,7.00,Nouveau prix,http://a,1,vinted,4.00"]})
        r = annonces_incertaines(f, set())["111"]
        self.assertEqual([(l[1], l[0]) for l in r], [("Nouveau prix", 11.0)])
        self.assertEqual(annonces_incertaines([], set()), {})


class TestAnnoncesCumulees(unittest.TestCase):
    def fichiers(self, **jours):
        d = Path(tempfile.mkdtemp())
        for jour, lignes in jours.items():
            f = d / f"annonces-{jour.replace('_', '-')}.csv"
            f.write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par\n" + "".join(f"{l}\n" for l in lignes), encoding="utf-8")
        return sorted(d.glob("annonces-*.csv"))

    def test_une_annonce_retiree_reste_avec_sa_derniere_date(self):
        f = self.fichiers(**{"2026_10_21": ["111,bon,10.00,Livre A,http://a,3,isbn", "111,bon,12.00,Livre B,http://b,3,isbn"],
                             "2026_10_22": ["111,bon,11.00,Livre A,http://a,4,isbn"]})
        r = annonces_cumulees(f)["111"]["bon"]
        self.assertEqual(sorted(r), [[11.0, "Livre A", "http://a", "isbn", "2026-10-22", None], [12.0, "Livre B", "http://b", "isbn", "2026-10-21", None]])

    def test_la_version_la_plus_recente_l_emporte_et_pas_de_doublon(self):
        f = self.fichiers(**{"2026_10_21": ["111,bon,10.00,Ancien titre,http://a,3,isbn"],
                             "2026_10_22": ["111,tres_bon,20.00,Nouveau titre,http://a,4,titre"]})
        r = annonces_cumulees(f)["111"]
        self.assertNotIn("bon", r)
        self.assertEqual(r["tres_bon"], [[20.0, "Nouveau titre", "http://a", "titre", "2026-10-22", None]])

    def test_l_etat_suppose_est_transporte(self):
        d = Path(tempfile.mkdtemp())
        f = d / "annonces-2026-10-22.csv"
        f.write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par,etat_suppose\n"
                     "111,bon,10.00,Etat indique,http://a,3,isbn,0\n111,tres_bon,12.00,Etat suppose,http://b,3,isbn,1\n", encoding="utf-8")
        r = annonces_cumulees([f])["111"]
        self.assertEqual((r["bon"][0][5], r["tres_bon"][0][5]), (0, 1))

    def test_le_prix_du_relevé_a_port_est_deja_le_prix_livre(self):
        # Depuis le relevé à colonne « port », le prix est déjà le total : on ne rajoute pas les frais une seconde fois
        d = Path(tempfile.mkdtemp())
        f = d / "annonces-2026-10-22.csv"
        f.write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par,etat_suppose,port\n"
                     "111,bon,13.58,Avec port,http://a,3,isbn,0,2.78\n", encoding="utf-8")
        self.assertEqual(annonces_cumulees([f])["111"]["bon"][0][0], 13.58)

    def test_une_tres_vieille_annonce_est_ecartee(self):
        f = self.fichiers(**{"2026_01_01": ["111,bon,10.00,Vieille,http://v,3,isbn"], "2026_10_22": ["222,bon,5.00,Recente,http://r,1,isbn"]})
        r = annonces_cumulees(f)
        self.assertNotIn("111", r)
        self.assertIn("222", r)
        self.assertEqual(annonces_cumulees([]), {})


class TestButin(unittest.TestCase):
    def test_le_butin_ne_garde_que_les_bonnes_affaires(self):
        ann = {"111": {"bon": [[10.0, "t", "u1", "isbn", "2026-10-25", None], [30.0, "t", "u2", "isbn", "2026-10-25", None], [28.0, "t", "u3", "isbn", "2026-10-25", None]],
                       "tres_bon": [[2.0, "t", "u4", "isbn", "2026-10-25", None]]},
               "222": {"bon": [[5.0, "t", "u5", "isbn", "2026-10-25", None]]}}
        revue = [{"isbn": "111", "etat": "bon", "publie": 40.0}, {"isbn": "111", "etat": "tres_bon", "publie": 4.0}, {"isbn": "222", "etat": "bon", "publie": None}]
        b = extraire_butin(ann, revue)
        self.assertEqual([x[2] for x in b["111"]["bon"]], ["u1"])      # 10 € ≤ 50 % de 40 € ; 28 € et 30 € ne sont pas des bonnes affaires
        self.assertEqual([x[2] for x in b["111"]["tres_bon"]], ["u4"])      # 2 € ou moins : toujours retenue
        port = {"111": {"bon": [[22.0, "t", "p1", "vinted", None, None, 18.0, 4.0], [26.0, "t", "p2", "vinted", None, None, 22.0, 4.0]],
                        "tres_bon": [[6.0, "t", "p3", "vinted", None, None, 2.0, 4.0], [6.1, "t", "p4", "vinted", None, None, 2.1, 4.0]]}}
        b2 = extraire_butin(port, revue)["111"]
        self.assertEqual([x[2] for par in b2.values() for x in par], ["p1", "p3"])          # c'est le prix sans le port qui compte
        self.assertNotIn("222", b)                                      # pas de prix publié : pas de repère


class TestAnnoncesFdp(unittest.TestCase):
    def test_le_prix_affiche_ajoute_la_colonne_fdp(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "annonces-vinted-2026-10-27.csv"
            f.write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par,fdp\n111,bon,10.00,A,https://www.vinted.fr/items/1-a,1,vinted,4.20\n"
                         "111,bon,12.00,B,https://www.leboncoin.fr/ad/livres/2,1,leboncoin,\n"
                         "111,bon,10.00,C,https://www.vinted.fr/items/3-c,1,vinted,\n", encoding="utf-8")        # Vinted reçue sans fdp : frais par défaut
            liste = annonces_cumulees([f])["111"]["bon"]
        self.assertEqual({a[2]: a[0] for a in liste}, {"https://www.vinted.fr/items/1-a": 14.2, "https://www.leboncoin.fr/ad/livres/2": 16.3,
                                                       "https://www.vinted.fr/items/3-c": 14.2})            # Leboncoin sans fdp : même prix livré que Vinted

    def test_prix_nu_et_frais_de_chaque_annonce(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "annonces-2026-12-30.csv").write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par,etat_suppose,port\n"
                                                          "111,bon,15.50,A,ebay-port,1,titre,0,3.50\n111,bon,9.00,B,ebay-compris,1,isbn,0,0.00\n111,bon,8.00,C,ebay-inconnu,1,isbn,0,\n", encoding="utf-8")
            Path(d, "annonces-vinted-2026-12-30.csv").write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par,fdp\n111,bon,40.00,D,lot,1,vinted,10.00\n", encoding="utf-8")
            frais = frais_par_lien(Path(d))
        lignes = [[15.5, "A", "ebay-port", "titre", None, 0], [9.0, "B", "ebay-compris", "isbn", None, 0], [8.0, "C", "ebay-inconnu", "isbn", None, 0],
                  [5.0, "D", "lot", "vinted", None, 0], [8.3, "E", "librairie", "librairie", None, 1]]
        liste = avec_frais({"111": {"bon": lignes}}, frais)["111"]["bon"]
        self.assertEqual([a[6:] for a in liste], [[12.0, 3.5], [9.0, 0.0], [], [4.0, 1.0], [3.8, 4.5]])          # lot : la part du livre, pas le lot entier


class TestCaptures(unittest.TestCase):
    def annonces(self, *lignes):
        return {"111": {"bon": [[10.0, "t", lien, origine, "2026-10-29"] for lien, origine in lignes]}}

    def test_premier_passage_range_les_annonces_a_leur_date(self):
        from export_site import mettre_a_jour_captures
        ann = self.annonces(("https://a/1", "isbn"), ("https://a/2", "titre"), ("https://a/3", "leboncoin"), ("https://a/4", "vinted"), ("https://a/5", "librairie"))
        prem = {"https://a/1": "2026-10-27", "https://a/2": "2026-10-28T09:00Z", "https://a/3": "2026-10-28T10:00Z", "https://a/4": "2026-10-29T08:00Z", "https://a/5": "2026-10-29"}
        c = mettre_a_jour_captures(None, ann, prem, "2026-10-29")
        self.assertEqual(c["jours"], {"2026-10-27": {"ebay": 1}, "2026-10-28": {"ebay": 1, "leboncoin": 1}, "2026-10-29": {"vinted": 1, "librairie": 1}})

    def test_une_annonce_n_est_comptee_qu_une_fois_meme_si_elle_disparait_puis_revient(self):
        from export_site import mettre_a_jour_captures
        prem = {"https://a/1": "2026-10-29T08:00Z", "https://a/2": "2026-10-30T07:00Z"}
        c = mettre_a_jour_captures(None, self.annonces(("https://a/1", "vinted")), prem, "2026-10-29")
        c = mettre_a_jour_captures(c, self.annonces(("https://a/1", "vinted"), ("https://a/2", "vinted")), prem, "2026-10-30")
        self.assertEqual(c["jours"], {"2026-10-29": {"vinted": 1}, "2026-10-30": {"vinted": 1}})
        c = mettre_a_jour_captures(c, self.annonces(("https://a/2", "vinted")), prem, "2026-10-31")        # a/1 a disparu : rien ne change
        self.assertEqual(c["jours"], {"2026-10-29": {"vinted": 1}, "2026-10-30": {"vinted": 1}})
        c = mettre_a_jour_captures(c, self.annonces(("https://a/1", "vinted"), ("https://a/2", "vinted")), prem, "2026-11-01")   # revenue vite : pas recomptée
        self.assertEqual(sum(sum(j.values()) for j in c["jours"].values()), 2)

    def test_les_heures_comptent_les_captures_et_gardent_24_jours(self):
        from export_site import mettre_a_jour_captures
        prem = {"https://a/1": "2026-10-29T08:10Z", "https://a/2": "2026-10-29T08:50Z", "https://a/3": "2026-10-29T10:00Z", "https://a/4": "2026-10-29"}
        ann = self.annonces(("https://a/1", "vinted"), ("https://a/2", "vinted"), ("https://a/3", "leboncoin"), ("https://a/4", "librairie"))
        c = mettre_a_jour_captures(None, ann, prem, "2026-10-29", maintenant="2026-10-29T11:00Z")
        self.assertEqual(c["heures"], {"2026-10-29T08": 2, "2026-10-29T10": 1})          # une date sans heure ne compte pas dans les heures
        c = mettre_a_jour_captures(c, ann, prem, "2026-10-29", maintenant="2026-10-29T12:00Z")          # déjà vues : rien de plus
        self.assertEqual(c["heures"], {"2026-10-29T08": 2, "2026-10-29T10": 1})
        c = mettre_a_jour_captures(c, ann, prem, "2026-11-01", maintenant="2026-11-01T09:30Z")          # 3 jours plus tard : tout reste
        self.assertEqual(c["heures"], {"2026-10-29T08": 2, "2026-10-29T10": 1})
        c = mettre_a_jour_captures(c, ann, prem, "2026-11-22", maintenant="2026-11-22T09:30Z")          # 24 jours moins une heure plus tard : l'heure de 8 h est oubliée, celle de 10 h reste
        self.assertEqual(c["heures"], {"2026-10-29T10": 1})

    def test_les_heures_par_source_commencent_a_la_mise_en_place(self):
        from export_site import mettre_a_jour_captures
        prem = {"https://a/1": "2026-10-29T08:10Z", "https://a/2": "2026-10-29T08:50Z", "https://a/3": "2026-10-29T10:00Z", "https://a/4": "2026-10-30T09:00Z"}
        ann = self.annonces(("https://a/1", "vinted"), ("https://a/2", "isbn"), ("https://a/3", "leboncoin"))
        c = mettre_a_jour_captures({"jours": {}, "vus": {}, "heures": {}}, ann, prem, "2026-10-29", maintenant="2026-10-29T11:00Z")          # relevé déjà suivi par heure, sans comptage par source
        self.assertEqual(c["heures_src"], {"2026-10-29T08": {"vinted": 1, "ebay": 1}, "2026-10-29T10": {"leboncoin": 1}})
        self.assertEqual(c["heures_src_depuis"], "2026-10-29")
        ann = self.annonces(("https://a/1", "vinted"), ("https://a/4", "vinted"))
        c = mettre_a_jour_captures(c, ann, prem, "2026-10-30", maintenant="2026-10-30T10:00Z")
        self.assertEqual(c["heures_src"]["2026-10-30T09"], {"vinted": 1})
        self.assertEqual(c["heures_src_depuis"], "2026-10-29")          # le jour de départ ne change pas

    def test_premiere_fois_les_annonces_deja_connues_remplissent_les_heures_sans_double_compte(self):
        from export_site import mettre_a_jour_captures
        prem = {"https://a/1": "2026-10-29T08:10Z", "https://a/2": "2026-10-29T09:00Z"}
        ancien = {"jours": {"2026-10-29": {"vinted": 1}}, "vus": {__import__("hashlib").sha1(b"https://a/1").hexdigest()[:10]: "2026-10-29"}}
        c = mettre_a_jour_captures(ancien, self.annonces(("https://a/1", "vinted"), ("https://a/2", "vinted")), prem, "2026-10-29", maintenant="2026-10-29T10:00Z")
        self.assertEqual(c["heures"], {"2026-10-29T08": 1, "2026-10-29T09": 1})          # a/1 vient de l'amorce, a/2 est une nouvelle capture

    def test_les_liens_oublies_au_bout_de_quatorze_jours_et_les_jours_au_bout_de_90(self):
        from export_site import mettre_a_jour_captures
        c = mettre_a_jour_captures(None, self.annonces(("https://a/1", "vinted")), {"https://a/1": "2026-01-01T08:00Z"}, "2026-01-01")
        c = mettre_a_jour_captures(c, {}, {}, "2026-02-01")
        self.assertEqual(c["vus"], {})
        self.assertEqual(c["jours"], {"2026-01-01": {"vinted": 1}})
        c = mettre_a_jour_captures(c, {}, {}, "2026-06-01")
        self.assertEqual(c["jours"], {})


class TestButinVinted(unittest.TestCase):
    def test_prix_livre_vinted(self):
        from prix_neuf import prix_livre_vinted
        self.assertEqual(prix_livre_vinted(10.0), 14.2)        # 10 + 0,70 + 5 % + 3 € de port
        self.assertEqual(prix_livre_vinted(2.6), 6.43)         # frais Vinted vus au paiement : 0,83 €

    def test_le_prix_livre_compte_dans_la_regle_du_butin(self):
        from prix_neuf import prix_livre_vinted
        revue = [{"isbn": "111", "etat": "bon", "publie": 40.0}]
        # 50 % de 40 € = 20 € : une annonce à 12 € (livrée 16,30 €) est retenue ; à 16 € (livrée 20,50 €) elle est écartée
        annonces = {"111": {"bon": [[prix_livre_vinted(12.0), "a", "https://www.vinted.fr/items/1-a", "vinted", "2026-10-27", None],
                                    [prix_livre_vinted(16.0), "b", "https://www.vinted.fr/items/2-b", "vinted", "2026-10-27", None]]}}
        butin = extraire_butin(annonces, revue)
        self.assertEqual([a[1] for a in butin["111"]["bon"]], ["a"])


class TestLotsAuButin(unittest.TestCase):
    def test_un_lot_entre_au_butin_avec_son_prix_total(self):
        ann = {"111": {"bon": [[5, "Lot de 2 livres · x", "u1", "leboncoin", "2026-10-27", None]]},
               "222": {"bon": [[7, "Lot de 2 livres · x", "u1", "leboncoin", "2026-10-27", None]]}}
        revue = [{"isbn": "111", "etat": "bon", "publie": 40}, {"isbn": "222", "etat": "bon", "publie": 40}]
        b = extraire_butin(ann, revue)
        self.assertEqual(sorted(b), ["111", "222"])
        self.assertEqual(totaux_lots(ann, b), {"u1": 12})


class TestVendues(unittest.TestCase):
    def test_le_jour_de_vente_est_celui_du_premier_fichier(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            for jour in ("2026-11-05", "2026-11-09"):
                Path(d, f"vendus-leboncoin-{jour}.csv").write_text("isbn13,etat,prix,titre,lien\n111,bon,5,t,u1\n", encoding="utf-8")
            Path(d, "vendus-vinted-2026-11-09.csv").write_text("isbn13,etat,prix,titre,lien\n222,bon,5,t,v1\n", encoding="utf-8")
            self.assertEqual(liens_vendus_le(Path(d), "leboncoin"), {"u1": "2026-11-05"})
            self.assertEqual(liens_vendus_le(Path(d), "vinted"), {"v1": "2026-11-09"})

    def test_l_heure_de_vente_est_gardee_et_une_annonce_retiree_n_est_plus_en_ligne(self):
        import tempfile
        from pathlib import Path
        from export_site import annonces_marche, liens_retires
        with tempfile.TemporaryDirectory() as d:
            jour = date.today().isoformat()
            entete = "isbn13,etat,prix,titre,lien,age_jours,trouvee_par,fdp"
            Path(d, f"annonces-vinted-{jour}.csv").write_text(entete + "\n" + "".join(f"111,bon,{p},t,{u},0,vinted,0\n" for p, u in ((5, "u1"), (6, "u2"), (7, "u3"))), encoding="utf-8")
            Path(d, f"vendus-vinted-{jour}.csv").write_text(entete + f",heure\n111,bon,5,t,u1,0,vinted,0,{jour}T09:30:00Z\n", encoding="utf-8")
            Path(d, f"retires-vinted-{jour}.csv").write_text(entete + "\n111,bon,6,t,u2,0,vinted,0\n", encoding="utf-8")
            self.assertEqual(liens_vendus_le(Path(d), "vinted"), {"u1": f"{jour}T09:30:00Z"})
            self.assertEqual(liens_retires(Path(d), "vinted"), {"u2"})
            self.assertEqual(annonces_marche(Path(d)), {"111": {"bon": [7.0]}})

    def test_une_annonce_vendue_nest_plus_comptee_en_ligne(self):
        ann = {"111": {"bon": [[9, "d", "u4", "leboncoin", "2026-10-27", None], [8, "e", "u5", "leboncoin", "2026-10-27", None]]}}
        self.assertEqual(calculer_offre(ann, {}, None, "2026-10-27", {"u4": "2026-11-12"})["111"]["lbc"], 1)


class TestOffre(unittest.TestCase):
    def test_offre_compte_les_annonces_en_ligne_par_source(self):
        ann = {"111": {"bon": [[10, "a", "u1", "isbn", "2026-10-26", None], [12, "b", "u2", "titre", "2026-10-26", None],
                               [11, "c", "u3", "isbn", "2026-10-20", None],            # eBay non revue au dernier relevé : pas comptée
                               [9, "d", "u4", "leboncoin", "2026-10-27", None],
                               [8, "d2", "u8", "leboncoin", "2026-10-24", None],           # Leboncoin plus ancienne que le dernier relevé : le bot ne revoit que les plus récentes, elle reste en ligne
                               [14, "v", "u9", "vinted", "2026-10-22", None],              # Vinted : même règle que Leboncoin, en ligne jusqu'à preuve du contraire
                               [90, "Lot de 6 livres · e", "u5", "leboncoin", "2026-10-27", None]],      # un lot n'est pas l'offre d'un livre
                       "tres_bon": [[4, "f", "u6", "librairie", None, 1]]},
               "222": {"bon": [[5, "g", "u7", "isbn", "2026-10-19", None]]}}
        o = calculer_offre(ann, {"111": [10, 30, 50]}, "2026-10-26", "2026-10-27")
        self.assertEqual(o["111"], {"ebay": 2, "lbc": 2, "vin": 1, "lib": 1, "age": 30})
        self.assertNotIn("222", o)                                     # aucune annonce en ligne : pas de ligne (aucune offre)

    def test_nouvelles_annonces_par_semaine_et_par_source(self):
        premieres = {"u1": "2026-10-21T08:00Z", "u2": "2026-11-15T08:00Z", "u3": "2026-11-03T08:00Z", "u4": "2026-11-10T08:00Z",
                     "u5": "2026-11-12T08:00Z", "u6": "2026-11-02T08:00Z", "u7": "2026-11-16T07:00Z"}
        ann = {"111": {"bon": [[10, "a", "u1", "vinted", "2026-11-16", None],           # premier jour du suivi : tout le stock déjà en ligne, écarté
                               [10, "b", "u2", "vinted", "2026-11-16", None],           # hier : cette semaine
                               [10, "c", "u3", "vinted", "2026-11-16", None],           # il y a 13 jours : la semaine dernière
                               [10, "d", "u4", "leboncoin", "2026-11-16", None],        # il y a 6 jours : cette semaine
                               [10, "e", "u5", "titre", "2026-11-01", None],            # eBay plus revue : n'est plus en ligne, mais a été nouvelle (il y a 4 jours)
                               [10, "Lot de 2 livres · f", "u6", "vinted", "2026-11-16", None],     # un lot n'est pas compté
                               [10, "g", "u7", "vinted", "2026-11-16", None]]}}          # aujourd'hui : cette semaine
        o = calculer_offre(ann, {}, "2026-11-16", "2026-11-16", (), premieres, "2026-11-16")
        self.assertEqual(o["111"]["nouv"], {"vin": [0, 0, 1, 2], "lbc": [0, 0, 0, 1], "ebay": [0, 0, 0, 1]})
        self.assertEqual((o["111"]["vin"], o["111"]["lbc"], o["111"]["ebay"]), (4, 1, 0))          # les comptes en ligne ne changent pas (l'annonce du premier jour y est)

    def test_sans_dates_de_premiere_apparition_pas_de_nouvelles_annonces(self):
        ann = {"111": {"bon": [[10, "a", "u2", "vinted", "2026-11-16", None]]}}
        self.assertNotIn("nouv", calculer_offre(ann, {}, "2026-11-16", "2026-11-16")["111"])

    def test_offres_des_revendeurs_comptees_a_part(self):
        ann = {"111": {"bon": [[58.44, "a", "https://www.fnac.com/x#bon-5844", "fnac", "2026-10-20", None], [55.7, "b", "https://www.amazon.fr/dp/1#bon-5570", "amazon", "2026-10-20", None]]}}
        self.assertEqual(calculer_offre(ann, {}, "2026-10-26", "2026-10-27")["111"], {"ebay": 0, "lbc": 0, "vin": 0, "lib": 0, "age": None, "rev": 2})
        self.assertEqual(source_de_ligne("fnac"), "fnac")
        self.assertEqual(source_de_ligne("titre"), "ebay")



class TestPremieresVues(unittest.TestCase):
    def ann(self, *liens):
        return {"978": {"bon": [[5.0, "t", l, o, "2026-10-27", 1] for l, o in liens]}}

    def test_premier_passage_prend_la_date_sans_heure(self):
        r = premieres_vues(self.ann(("https://a", "leboncoin")), None, "2026-10-27T15:30Z")
        self.assertEqual(r, {"https://a": "2026-10-27"})

    def test_annonce_connue_garde_sa_premiere_apparition(self):
        r = premieres_vues(self.ann(("https://a", "leboncoin")), {"https://a": "2026-10-20T08:00Z"}, "2026-10-27T15:30Z")
        self.assertEqual(r["https://a"], "2026-10-20T08:00Z")

    def test_annonce_nouvelle_recoit_date_et_heure(self):
        r = premieres_vues(self.ann(("https://a", "leboncoin"), ("https://b", "isbn")), {"https://a": "2026-10-27"}, "2026-10-27T15:30Z")
        self.assertEqual(r["https://a"], "2026-10-27")
        self.assertEqual(r["https://b"], "2026-10-27T15:30Z")

    def test_historique_donne_l_heure_aux_annonces_connues_par_leur_date(self):
        hist = {"https://a": "2026-10-27T13:30Z", "https://b": "2026-10-20T08:00Z", "https://c": "2026-10-29T09:00Z"}
        ann = self.ann(("https://a", "leboncoin"), ("https://b", "isbn"), ("https://c", "leboncoin"))
        r = premieres_vues(ann, {"https://a": "2026-10-27", "https://b": "2026-10-27", "https://c": "2026-10-27"}, "2026-10-28T10:00Z", hist)
        self.assertEqual(r["https://a"], "2026-10-27T13:30Z")                  # même jour : heure retrouvée
        self.assertEqual(r["https://b"], "2026-10-20T08:00Z")                  # plus ancienne : première apparition réelle
        self.assertEqual(r["https://c"], "2026-10-27")                         # historique postérieur à la date connue : incohérent, ignoré
        r2 = premieres_vues(self.ann(("https://a", "leboncoin")), None, "2026-10-28T10:00Z", hist)
        self.assertEqual(r2["https://a"], "2026-10-27T13:30Z")                 # premier passage : l'historique prime sur la simple date
        r3 = premieres_vues(self.ann(("https://a", "leboncoin")), {"https://a": "2026-10-27T15:00Z"}, "2026-10-28T10:00Z", hist)
        self.assertEqual(r3["https://a"], "2026-10-27T15:00Z")                 # une heure déjà connue n'est pas remplacée

    def test_librairie_sans_heure_et_annonce_disparue_oubliee(self):
        r = premieres_vues(self.ann(("https://l", "librairie")), {"https://vieux": "2026-10-01T10:00Z"}, "2026-10-27T15:30Z")
        self.assertEqual(r, {"https://l": "2026-10-27"})



class TestMinis(unittest.TestCase):
    def setUp(self):
        from PIL import Image
        self.dossier = Path(tempfile.mkdtemp())
        (self.dossier / "small").mkdir()
        Image.new("RGB", (320, 480), (200, 30, 30)).save(self.dossier / "small" / "111.webp", "WEBP")
        self.Image = Image

    def test_miniature_creee_puis_laissee_telle_quelle(self):
        self.assertEqual(fabriquer_minis(self.dossier), 1)
        mini = self.dossier / "mini" / "111.webp"
        self.assertEqual(self.Image.open(mini).size, (160, 240))
        avant = mini.read_bytes()
        self.assertEqual(fabriquer_minis(self.dossier), 0)                     # jaquette inchangée : rien n'est réécrit
        self.assertEqual(mini.read_bytes(), avant)

    def test_miniature_refaite_si_la_jaquette_change_et_supprimee_si_elle_disparait(self):
        fabriquer_minis(self.dossier)
        self.Image.new("RGB", (320, 480), (30, 200, 30)).save(self.dossier / "small" / "111.webp", "WEBP")
        self.assertEqual(fabriquer_minis(self.dossier), 1)
        (self.dossier / "small" / "111.webp").unlink()
        fabriquer_minis(self.dossier)
        self.assertFalse((self.dossier / "mini" / "111.webp").exists())


class TestDureeEnLigne(unittest.TestCase):
    AUJ = date(2026, 11, 7)

    def test_annonce_vinted_capturee_il_y_a_huit_jours(self):
        self.assertEqual(duree_en_ligne("vinted", "prix_demande", "2026-10-30", self.AUJ), 8)

    def test_annonce_recente_a_une_duree_courte(self):
        self.assertEqual(duree_en_ligne("leboncoin", "prix_demande", "2026-11-05", self.AUJ), 2)

    def test_annonce_trop_ancienne_n_est_plus_presumee_en_ligne(self):
        self.assertEqual(duree_en_ligne("leboncoin", "prix_demande", "2026-10-20", self.AUJ), 0)

    def test_vente_probable_signalee_depuis_annule_la_duree(self):
        self.assertEqual(duree_en_ligne("leboncoin", "prix_demande", "2026-10-30", self.AUJ, vente_le="2026-11-02"), 0)
        self.assertEqual(duree_en_ligne("leboncoin", "prix_demande", "2026-10-30", self.AUJ, vente_le="2026-10-28"), 8)

    def test_ebay_et_archives_sont_hors_de_cette_regle(self):
        self.assertEqual(duree_en_ligne("ebay_api", "prix_demande", "2026-10-30", self.AUJ), 0)
        self.assertEqual(duree_en_ligne("vinted", "vente_probable", "2026-10-30", self.AUJ), 0)

class TestRapprocherEtat(unittest.TestCase):
    REVUE = [{"isbn": "1", "etat": e, "publie": p} for e, p in (("convenable", 24.88), ("bon", 36.43), ("tres_bon", 66.28))]

    def test_etat_selon_le_prix(self):
        a = {"1": {"bon": [[17.35, "L'Homme", "u1", "vinted", "2026-12-07", None], [30.0, "L'Homme", "u2", "vinted", "2026-12-07", None],
                           [40.0, "L'Homme", "u3", "leboncoin", "2026-12-07", None]]}}
        self.assertEqual(rapprocher_etat(a, self.REVUE), 2)
        self.assertEqual({l[2] for l in a["1"]["convenable"]}, {"u1", "u2"})
        self.assertEqual([l[2] for l in a["1"]["bon"]], ["u3"])

    def test_ne_monte_jamais_et_ignore_lots_et_librairies(self):
        a = {"1": {"convenable": [[90.0, "L'Homme", "u1", "vinted", None, None]],
                   "bon": [[5.0, "Lot de 3 livres", "u2", "vinted", None, None], [5.0, "L'Homme", "u3", "librairie", None, 1]]}}
        self.assertEqual(rapprocher_etat(a, self.REVUE), 0)
        self.assertEqual(sorted(a["1"]), ["bon", "convenable"])

    def test_etat_lu_dans_l_annonce_est_garde(self):
        a = {"1": {"bon": [[17.35, "L'Homme", "u1", "vinted", None, 0], [17.35, "L'Homme", "u2", "vinted", None, 1], [17.35, "L'Homme", "u3", "vinted", None, None]]}}
        self.assertEqual(rapprocher_etat(a, self.REVUE), 2)
        self.assertEqual([l[2] for l in a["1"]["bon"]], ["u1"])
        self.assertEqual({l[2] for l in a["1"]["convenable"]}, {"u2", "u3"})


if __name__ == "__main__":
    unittest.main()


class TestPrixTbeEnVente(unittest.TestCase):
    def test_soixante_dix_pour_cent_du_neuf(self):
        import export_site
        self.assertEqual(export_site.prix_tbe_en_vente(15.5), 10.85)
        self.assertEqual(export_site.prix_tbe_en_vente(13.9), 9.73)
        self.assertEqual(export_site.prix_tbe_en_vente(10), 7.0)


class TestPubliees(unittest.TestCase):
    def test_date_de_publication_du_premier_releve(self):
        d = Path(tempfile.mkdtemp())
        (d / "annonces-2026-10-21.csv").write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par\n111,bon,10.00,A,http://a,5,isbn\n", encoding="utf-8")
        (d / "annonces-2026-10-23.csv").write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par\n111,bon,10.00,A,http://a,7,isbn\n", encoding="utf-8")
        pub = {}
        annonces_cumulees(sorted(d.glob("annonces-*.csv")), publiees=pub)
        self.assertEqual(pub, {"http://a": "2026-10-16"})

    def test_age_inconnu_ou_vinted_a_zero_ne_donne_pas_de_date(self):
        d = Path(tempfile.mkdtemp())
        (d / "annonces-2026-10-21.csv").write_text("isbn13,etat,prix,titre,lien,age_jours,trouvee_par\n"
                                                    "111,bon,10.00,A,http://a,,isbn\n111,bon,10.00,B,http://b,0,vinted\n111,bon,10.00,C,http://c,0,isbn\n", encoding="utf-8")
        pub = {}
        annonces_cumulees(sorted(d.glob("annonces-*.csv")), publiees=pub)
        self.assertEqual(pub, {"http://c": "2026-10-21"})


class TestDisparues(unittest.TestCase):
    def test_archive_les_annonces_non_revues_et_retire_celles_qui_reviennent(self):
        annonces = {"111": {"bon": [[10.0, "A", "http://a", "isbn", "2026-11-05", 0], [12.0, "B", "http://b", "isbn", "2026-11-03", 0], [9.0, "C", "http://c", "vinted", "2026-11-06", None]]}}
        premieres = {"http://b": "2026-10-30T08:00Z"}
        r = mettre_a_jour_disparues({"http://a": {"i": "111", "e": "bon", "p": 10, "s": "ebay", "d": None, "v": "2026-11-01"}}, annonces, premieres,
                                    {"ebay": "2026-11-05", "vinted": "2026-11-06"}, "2026-11-06")
        self.assertEqual(sorted(r), ["http://b"])                        # a revue au dernier relevé (retirée), b disparue, c encore en ligne
        self.assertEqual((r["http://b"]["v"], r["http://b"]["d"], r["http://b"]["s"]), ("2026-11-03", "2026-10-30T08:00Z", "ebay"))

    def test_les_tres_anciennes_sortent_de_l_archive(self):
        r = mettre_a_jour_disparues({"http://x": {"i": "1", "e": "bon", "p": 1, "s": "ebay", "d": None, "v": "2025-01-01"}}, {}, {}, {"ebay": "2026-11-05"}, "2026-11-06")
        self.assertEqual(r, {})

    def test_une_source_sans_releve_est_ignoree(self):
        annonces = {"111": {"bon": [[10.0, "A", "http://a", "amazon", "2026-11-01", 0]]}}
        self.assertEqual(mettre_a_jour_disparues({}, annonces, {}, {"ebay": "2026-11-05"}, "2026-11-06"), {})


class TestEtapesValidation(unittest.TestCase):
    def test_garde_les_jours_recents_par_source(self):
        from datetime import timedelta
        from export_site import etapes_validation
        with tempfile.TemporaryDirectory() as d:
            for jour in (date.today(), date.today() - timedelta(days=90)):
                (Path(d) / f"etapes-{jour.isoformat()}.csv").write_text("source,etape1,etape2,non_validee,lot,hors_genre\nvinted,6,3,1,1,0\nleboncoin,2,0,0,0,1\n", encoding="utf-8")
            r = etapes_validation(Path(d))
            self.assertEqual(list(r), [date.today().isoformat()])
            self.assertEqual({k: v for k, v in r[date.today().isoformat()]["vinted"].items() if v}, {"etape1": 6, "etape2": 3, "non_validee": 1, "lot": 1})          # ancien fichier sans raisons : 0
