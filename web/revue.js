/* Vérifier les prix : un livre par ligne, ses trois prix, l'ancien prix barré quand il a changé (outil du propriétaire). */
(() => {
  'use strict';

  const REVENDEURS = { amazon: 'Amazon', fnac: 'Fnac', abebooks: 'AbeBooks', recyclivre: 'Recyclivre' };          // offres d'occasion des revendeurs (relevé du bot)
  const enLigne = (o) => o === 'leboncoin' || o === 'vinted' || o === 'librairie' || Object.hasOwn(REVENDEURS, o);          // en ligne tant que non signalée vendue : pas de date de relevé eBay
  const $ = (s) => document.querySelector(s);
  const ETATS = [['convenable', 'Convenable'], ['bon', 'Bon état'], ['tres_bon', 'Très bon état']];
  const PAGE = 60;
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Titre de recherche : sans parenthèses (« (Grand format) »…), absentes des annonces
  const requete = (t) => encodeURIComponent(t.replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim()).replace(/%20/g, '+');
  const eur = (v) => (v == null ? '—' : v.toFixed(2).replace('.', ',') + ' €');
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let EDITIONS = [], VUE = [], vue = 'verif', limite = PAGE;

  // Validations faites sur cette page : gardées dans ce navigateur jusqu'à leur envoi (fichier à transmettre), puis reprises
  // dans les données du site (champ « valide »). Elles priment sur eBay et les archives.
  const CLE_LOC = 'cdh-validations-v1';
  let LOC = {};
  let HISTO = null;                                    // cotes publiées des 10 derniers jours, par livre et état
  try { LOC = JSON.parse(localStorage.getItem(CLE_LOC) || '{}') || {}; } catch (e) { LOC = {}; }
  // Une validation envoyée reste gardée jusqu'à ce que le site l'ait reprise (voir plus bas) ; pendant ce délai elle n'est plus « à transmettre ».
  // Si le site ne l'a pas reprise au bout de 20 minutes, elle est de nouveau proposée à l'envoi (l'envoi a pu échouer).
  const ATTENTE_SITE = 20 * 60000;
  const envoyee = (v) => !!v.envoye && Date.now() - v.envoye < ATTENTE_SITE;
  const sauver = () => { try { localStorage.setItem(CLE_LOC, JSON.stringify(LOC)); } catch (e) { /* navigateur sans stockage : la validation reste valable tant que la page est ouverte */ } };
  const cleDe = (ed, cle) => `${ed.isbn}|${cle}`;
  const aujourdhui = () => new Date().toISOString().slice(0, 10);
  // Nom de la personne connectée avec Google (affichage seulement) ; le nom enregistré est celui que le lot vérifie (pipeline/identite.py)
  // « aujourd'hui », « hier » ou la date : pour ne pas refaire une révision qui vient d'être faite
  function quand(iso) {
    if (!iso) return '';
    const ecart = Math.round((Date.parse(aujourdhui()) - Date.parse(iso)) / 86400000);
    return ecart <= 0 ? 'aujourd\'hui' : ecart === 1 ? 'hier' : 'le ' + new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', ...(ecart > 300 ? { year: 'numeric' } : {}) });
  }
  const jour = (iso) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '');
  // Prix validé d'un état : validation de cette page (en attente d'envoi) ou déjà reprise dans les données du site
  function validation(ed, cle) {
    const loc = LOC[cleDe(ed, cle)], l = ed.etats[cle];
    if (loc) return { prix: loc.prix, le: loc.le, par: loc.par, decision: loc.decision, enAttente: true, calcule: l ? (l.valide ? l.calcule : l.publie) : null };
    if (l && l.valide) return { prix: l.publie, le: l.valide_le, par: l.valide_par, decision: l.decision, enAttente: false, calcule: l.calcule };
    return null;
  }

  // Prix recalculés quand des prix de l'édition viennent d'être saisis sur cette page (pas encore transmis) : le site fera le même
  // calcul à la prochaine mise à jour (pipeline/etats.py puis export_site.aligner), la page le montre tout de suite. Un prix saisi
  // ou issu d'annonces actuelles ne bouge pas ; les états sans annonce valent le « niveau » des autres (convenable 40 %, bon 60 %, très bon 100 %).
  const RAPPORT = { convenable: 0.4, bon: 0.6, tres_bon: 1 };
  function projection(ed) {
    if (!ETATS.some(([cle]) => LOC[cleDe(ed, cle)])) return {};
    const fixe = {}, poids = {};
    ETATS.forEach(([cle]) => {
      const v = validation(ed, cle), l = ed.etats[cle];
      if (v) { fixe[cle] = v.prix; poids[cle] = 1 / 0.03 ** 2; }
      else if (l && l.publie != null && (l.neuf || (l.source && l.source !== 'archives' && !l.deduit && !l.repartition))) { fixe[cle] = l.publie; poids[cle] = 1 / (l.neuf ? 0.05 : 0.35) ** 2; }
    });
    const cles = Object.keys(fixe);
    if (!cles.length) return {};
    const niveau = Math.exp(cles.reduce((t, c) => t + poids[c] * Math.log(fixe[c] / RAPPORT[c]), 0) / cles.reduce((t, c) => t + poids[c], 0));
    const prix = {}, libres = {};
    ETATS.forEach(([cle]) => { if (cle in fixe) prix[cle] = fixe[cle]; else { prix[cle] = Math.round(niveau * RAPPORT[cle] * 100) / 100; libres[cle] = true; } });
    for (let i = 0; i < 3; i += 1) {                                   // cohérence C ≤ BE ≤ TBE : on bouge d'abord un prix déduit
      ETATS.forEach(([bas], k) => {
        const haut = k < 2 ? ETATS[k + 1][0] : null;
        if (!haut || prix[haut] >= prix[bas]) return;
        if (libres[haut]) prix[haut] = Math.round(prix[bas] * 1.2 * 100) / 100;
        else if (libres[bas]) prix[bas] = Math.round(prix[haut] / 1.2 * 100) / 100;
      });
    }
    return Object.fromEntries(Object.keys(libres).map((c) => [c, prix[c]]));
  }

  const ratio = (l) => (l && l.archive && l.publie ? l.publie / l.archive : null);
  const modifie = (l) => l && l.publie != null && l.archive != null && Math.abs(l.publie - l.archive) > 0.01;
  // « À vérifier » : le prix a presque doublé (×1,8) ou presque divisé par deux (×0,55)
  const raison = (l, v) => {
    if (v || (l && l.valide)) return '';
    if (l && l.ajuste) return "remonté pour rester cohérent (très bon état au moins égal au bon état) : à confirmer";
    const r = ratio(l);
    if (r == null || !modifie(l)) return '';
    if (r >= 2) return 'a plus que doublé';
    if (r >= 1.8) return 'a presque doublé';
    if (r <= 0.34) return 'a été divisé par trois ou plus';
    if (r <= 0.55) return 'a été presque divisé par deux';
    return '';
  };
  const pct = (r) => (r >= 1 ? '+' : '−') + Math.abs(Math.round((r - 1) * 100)) + ' %';

  function origine(l) {
    if (l.neuf) return 'prix du neuf (prix éditeur)';
    if (l.valide) return `validé le ${jour(l.valide_le)}`;
    if (l.deduit) return 'déduit des autres états';
    if (l.repartition) { const n = l.eb_nb_toutes || l.eb_nb; return `annonces eBay${n ? ' (' + n + ')' : ''}, réparti 40/60`; }
    if (l.source && l.source !== 'archives') {
      const n = l.eb_nb_toutes || l.eb_nb;
      if (!n && l.lib_prix) return `d'après un exemplaire en librairie : ${eur(l.lib_prix)}`;           // pas d'annonce eBay : le prix actuel vient d'une librairie
      return n ? `d'après ${n} annonce${n > 1 ? 's' : ''} eBay` : "d'après les annonces eBay";
    }
    return l.publie == null ? '' : 'ancienne cote';
  }

  // Date du dernier changement du prix : une correction de cette page, sinon le dernier changement des 10 jours publiés
  // Dernier changement du prix : { date (ISO), precis } ; precis = false quand aucun changement dans les 10 jours publiés
  function dernierChangement(ed, cle) {
    const v = validation(ed, cle);
    if (v && v.le) return { date: v.le, precis: true };
    const h = HISTO && HISTO.cotes[cleDe(ed, cle)];
    if (!h) return null;
    for (let i = h.length - 1; i > 0; i -= 1) if (h[i] != null && h[i] !== h[i - 1]) return { date: HISTO.dates[i], precis: true };
    return { date: HISTO.dates[0], precis: false };
  }
  function ajusteLe(ed, cle) {
    const c = dernierChangement(ed, cle);
    if (!c) return '';
    return c.precis ? `Prix ajusté le ${jour(c.date)}` : `Prix ajusté avant le ${jour(c.date)}`;
  }

  function cellule([cle, lib], ed) {
    const l = ed.etats[cle], v = validation(ed, cle);
    if (!l || l.publie == null) {
      if (!v) return `<div class="rv-prix vide"><span class="rv-lib">${lib}</span><strong>—</strong><span class="rv-note">pas de prix</span></div>`;
    }
    if (v) {
      const calc = v.calcule != null && Math.abs(v.calcule - v.prix) > 0.005 ? `<span class="rv-avant">le site calculait <s>${eur(v.calcule)}</s></span>` : '';
      const quand = v.enAttente ? `Validé ${v.decision === 'confirme' ? '(confirmé)' : '(corrigé)'} ${jour(v.le)}${v.par ? ', par ' + v.par : ''} : à transmettre` : `Validé ${v.decision === 'confirme' ? '(confirmé)' : '(corrigé)'} le ${jour(v.le)}${v.par ? ', par ' + v.par : ''}`;
      return `<div class="rv-prix valide"><span class="rv-lib">${lib}</span><strong>${eur(v.prix)}</strong>${calc}<span class="rv-note rv-quand">✓ ${esc(quand)}</span></div>`;
    }
    const proj = projection(ed)[cle];
    if (proj != null) {                                                 // recalculé d'après les prix que vous venez de saisir
      const site = l && l.publie != null && Math.abs(l.publie - proj) > 0.005 ? `<span class="rv-avant">le site affiche <s>${eur(l.publie)}</s></span>` : '';
      return `<div class="rv-prix"><span class="rv-lib">${lib}</span><strong>${eur(proj)}</strong>${site}<span class="rv-note">recalculé d'après vos prix saisis (à transmettre)</span></div>`;
    }
    const r = ratio(l), alerte = raison(l, null);
    const avant = modifie(l) ? `<span class="rv-avant">avant <s>${eur(l.archive)}</s> · <b>${pct(r)}</b></span>` : '';
    const notes = [origine(l), ajusteLe(ed, cle), l.lib_prix && (l.eb_nb_toutes || l.eb_nb || l.deduit || l.valide || l.neuf || l.repartition) ? `1 exemplaire en librairie : ${eur(l.lib_prix)}` : '', l.ajuste ? 'ajusté pour garder C ≤ BE ≤ TBE' : ''].filter(Boolean).join(' · ');
    return `<div class="rv-prix${modifie(l) ? (r > 1 ? ' hausse' : ' baisse') : ''}${alerte ? ' alerte' : ''}"><span class="rv-lib">${lib}</span>` +
      `<strong>${eur(l.publie)}</strong>${avant}${alerte ? `<span class="rv-raison">À vérifier : ${alerte}</span>` : ''}<span class="rv-note">${esc(notes)}</span></div>`;
  }

  // Dernière révision d'une édition : la validation la plus récente de l'un de ses états (y compris celles pas encore transmises)
  function derniereRevision(ed) {
    let best = null;
    ETATS.forEach(([cle]) => { const v = validation(ed, cle); if (v && v.le && (!best || v.le >= best.le)) best = v; });
    return best ? `<span class="rv-revision"${best.par ? ` title="Par ${esc(best.par)}"` : ''}>Révisée <strong>${esc(quand(best.le))}</strong></span>` : '<span class="rv-revision rien">Pas encore révisée</span>';
  }

  // Fiabilité du prix d'un livre : toutes les annonces du livre, tous états confondus (l'état ne fait pas le prix).
  // Solide : au moins 10 annonces et dispersion (écart-type / médiane) de 30 % au plus. À confirmer : 3 à 9 annonces, ou dispersion jusqu'à 60 %. Faible : le reste.
  function fiabilite(ed) {
    if (!ANN || !ANN.annonces) return null;
    const prix = [];
    if (ed.isbn) ETATS.forEach(([cle]) => (ANN.annonces[ed.isbn] && ANN.annonces[ed.isbn][cle] || []).forEach((x) => prix.push(x[0])));
    const n = prix.length;
    if (n < 2) return { n, niveau: 'insuffisant' };
    const tries = prix.slice().sort((a, b) => a - b), m = n >> 1;
    const med = n % 2 ? tries[m] : (tries[m - 1] + tries[m]) / 2;
    const moy = prix.reduce((t, x) => t + x, 0) / n;
    const ecart = Math.sqrt(prix.reduce((t, x) => t + (x - moy) ** 2, 0) / n);
    const disp = med > 0 ? ecart / med : null;
    const niveau = n >= 10 && disp !== null && disp <= 0.3 ? 'solide' : (n >= 3 && (disp === null || disp <= 0.6)) ? 'confirmer' : 'faible';
    const liste = [];
    ETATS.forEach(([cle, lib]) => (ANN.annonces[ed.isbn] && ANN.annonces[ed.isbn][cle] || []).forEach((x) => liste.push({ prix: x[0], nu: x[6], titre: x[1], lien: x[2], origine: x[3], lib, cle })));
    return { n, med, disp, niveau, liste: liste.sort((a, b) => a.prix - b.prix) };
  }
  function fiabiliteHtml(ed) {
    const f = estNiveau3() ? fiabilite(ed) : null;
    if (!f) return '';
    // Le nombre d'annonces ouvre la liste de ces annonces (même fenêtre que « Voir les annonces »)
    const compte = f.n ? `<button type="button" class="bouton-lien rv-voir-fiab" data-fiab="${esc(ed.id)}">${f.n} annonce${f.n > 1 ? 's' : ''}</button>` : '0 annonce';
    if (f.niveau === 'insuffisant') return `<p class="rv-fiab"><span class="sous">Fiabilité : pas assez d'annonces (${compte})</span></p>`;
    const NIV = { solide: ['Solide', 'rc-v-dessous'], confirmer: ['À confirmer', 'rc-v-dans'], faible: ['Faible', 'rc-v-dessus'] }[f.niveau];
    const pourcent = f.disp == null ? '–' : Math.round(f.disp * 100) + ' %';
    return `<p class="rv-fiab"><span class="rc-pastille ${NIV[1]}">Fiabilité : ${NIV[0]}</span> <span class="sous">${compte}, dispersion ${pourcent}</span> <span class="rv-fiab-prop">Proposition : <strong>${eur(f.med)}</strong> (médiane)</span></p>`;
  }

  // Fenêtre « annonces comptées pour la fiabilité » : uniquement ces annonces, chacune avec son lien
  function ouvrirFiabilite(ed) {
    const f = fiabilite(ed);
    if (!f || !f.liste.length) return;
    let dlg = document.getElementById('fiab-dialog');
    if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'fiab-dialog'; dlg.className = 'fiab-dialog'; document.body.appendChild(dlg); }
    const ORIGINE = { ebay: 'eBay', leboncoin: 'Leboncoin', vinted: 'Vinted', librairie: 'Librairie', ...REVENDEURS };
    // Verdict comme sur la page Annonces : prix comparé au prix du site pour le même état
    const NOMS = { super: ['Super pépite', 'rc-v-super'], pepite: ['Pépite', 'rc-v-pepite'], dessous: ['Pas cher', 'rc-v-dessous'], dans: ['Dans les prix', 'rc-v-dans'], dessus: ['Trop cher', 'rc-v-dessus'], cher: ['Très cher', 'rc-v-cher'] };
    const lignes = f.liste.map((x) => {
      const pub = ed.etats[x.cle] ? ed.etats[x.cle].publie : null;
      const prix = window.prixNu(x.prix, x.nu), v = NOMS[window.verdictPrix(prix, pub)], [sansPort, livre] = window.prixAnnonce(x.prix, x.nu, eur);
      const ecart = pub ? Math.round((prix / pub - 1) * 100) : null;
      const meta = `${x.lib}${pub ? ` · site ${eur(pub)} · ${ecart > 0 ? '+' : ecart < 0 ? '−' : ''}${Math.abs(ecart)} %` : ''}`;
      return `<li class="fiab-ligne">
        <div class="fiab-haut"><a class="fiab-titre-ann" href="${esc(x.lien)}" target="_blank" rel="noopener noreferrer">${esc(x.titre)}<span class="sr-only"> (nouvel onglet)</span></a><b class="fiab-prix">${sansPort}<span class="an-livre">${livre}</span></b></div>
        <div class="fiab-bas"><span class="fiab-origine">${esc(ORIGINE[x.origine] || 'eBay')}</span>${v ? `<span class="rc-pastille ${v[1]}">${v[0]}</span>` : ''}<span class="fiab-meta">${esc(meta)}</span></div>
      </li>`;
    }).join('');
    dlg.innerHTML = `<div class="fiab-cadre">
      <div class="fiab-tete"><div><p class="fiab-surtitre">Annonces comptées pour la fiabilité</p><p class="fiab-resume"><b>${f.n} annonce${f.n > 1 ? 's' : ''}</b> · ${esc(ed.titre)} ${esc(ed.version)} · médiane ${eur(f.med)} livré</p></div><button type="button" class="bouton-lien" data-fiab-fermer>Fermer</button></div>
      <ul class="fiab-liste">${lignes}</ul></div>`;
    dlg.querySelector('[data-fiab-fermer]').addEventListener('click', () => dlg.close());
    dlg.showModal();
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fiab]');
    if (!b) return;
    const ed = EDITIONS.find((x) => x.id === b.dataset.fiab);
    if (ed) ouvrirFiabilite(ed);
  });

  function carte(ed) {
    const jaq = JAQ[ed.id] ? `<img class="rv-jaq" src="${esc(JAQ[ed.id])}" alt="Jaquette de ${esc(ed.titre)}" width="56" height="80" loading="lazy" decoding="async">` : '';
    return `<article class="rv-edition"><header class="rv-tete">${jaq}<div class="rv-titre"><a href="etagere.html#q=${encodeURIComponent(ed.isbn || ed.id)}">${esc(ed.titre)}</a>` +
      `<span class="sous">${esc(ed.serie)}${ed.numero && !/^0+$/.test(ed.numero) ? ' n° ' + esc(ed.numero) : ''} · <span class="badge">${esc(ed.version)}</span>${RAR[ed.id] && /rare$/.test(RAR[ed.id].niveau) ? ` · <span class="rarete rarete-${RAR[ed.id].niveau}" title="Possédé par ${RAR[ed.id].pct} % des collections">${{ tres_rare: 'très rare', rare: 'rare', peu_courant: 'peu courant', courant: 'courant' }[RAR[ed.id].niveau]}</span>` : ''}</span>${derniereRevision(ed)}` +
      `<a class="rv-fiche" href="etagere.html#fiche=${encodeURIComponent(ed.id)}&corriger=1" target="_blank" rel="noopener">Corriger les prix dans la fiche</a>${voirAnnonces(ed) ? `<button type="button" class="bouton-lien rv-voir-ann" data-annonces="${esc(ed.id)}">Voir les annonces</button>` : (estNiveau3() && ANN ? '<span class="sous rv-pas-ann">Aucune annonce retenue au dernier relevé</span>' : '')}</div></header>` +
      `<div class="rv-trois">${ETATS.map((e) => cellule(e, ed)).join('')}</div>${fiabiliteHtml(ed)}` +
      `<span class="rv-liens"><span class="rv-liens-titre">Chercher en vente</span>${[
        ['eBay', `https://www.ebay.fr/sch/i.html?_nkw=${requete(ed.titre + ' ' + (ed.isbn || ''))}`],
        ['Leboncoin', `https://www.leboncoin.fr/recherche?text=${requete(ed.titre + ' ldvelh')}&sort=time`],
        ['Vinted', `https://www.vinted.fr/catalog?search_text=${requete(ed.titre + ' ldvelh')}`],
        ['Facebook', `https://www.facebook.com/marketplace/search/?query=${requete(ed.titre + ' ldvelh')}`]]
        .map(([nom, url]) => `<a class="rv-ebay" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Chercher ${esc(ed.titre)} sur ${nom} (nouvel onglet)">${nom} ↗</a>`).join('')}</span></div></article>`;
  }
  const lignes = (ed) => Object.values(ed.etats);
  const aVerifier = (ed) => ETATS.some(([cle]) => ed.etats[cle] && raison(ed.etats[cle], validation(ed, cle)));
  const aValide = (ed) => ETATS.some(([cle]) => validation(ed, cle));
  const aChange = (ed) => lignes(ed).some(modifie);
  // Dernier changement de l'édition (tous états) : sert à classer « Changés » du plus récent
  const dateEd = (ed) => Object.keys(ed.etats).map((cle) => { const c = dernierChangement(ed, cle); return c ? c.date : ''; }).sort().pop() || '';
  const force = (ed) => Math.max(0, ...lignes(ed).map((l) => { const r = ratio(l); return r ? Math.abs(Math.log(r)) : 0; }));

  function afficher() {
    const q = norm($('#rv-q').value).trim(), serie = $('#rv-serie').value, fiab = $('#rv-fiab').value;
    const niveauDe = (ed) => { const f = fiabilite(ed); return f ? f.niveau : null; };
    const base = EDITIONS.filter((ed) => (!q || norm(ed.titre + ' ' + ed.serie).includes(q)) && (!serie || ed.serie === serie) && (!fiab || niveauDe(ed) === fiab));
    $('#rv-n-verif').textContent = base.filter(aVerifier).length;
    $('#rv-n-change').textContent = base.filter(aChange).length;
    $('#rv-n-tous').textContent = base.length;
    $('#rv-n-valide').textContent = base.filter(aValide).length;
    VUE = vue === 'verif' ? base.filter(aVerifier).sort((a, b) => force(b) - force(a))
      : vue === 'change' ? base.filter(aChange).sort((a, b) => dateEd(b).localeCompare(dateEd(a)) || force(b) - force(a))
      : vue === 'valide' ? base.filter(aValide).sort((a, b) => a.serie.localeCompare(b.serie, 'fr') || (parseInt(a.numero, 10) || 0) - (parseInt(b.numero, 10) || 0))
      : base.slice().sort((a, b) => a.serie.localeCompare(b.serie, 'fr') || (parseInt(a.numero, 10) || 0) - (parseInt(b.numero, 10) || 0) || a.version.localeCompare(b.version));
    $('#rv-compte').textContent = `${VUE.length} livre${VUE.length > 1 ? 's' : ''}` + (vue === 'verif' ? ' dont un prix a beaucoup bougé, du plus fort changement au plus faible.' : vue === 'change' ? ' dont au moins un prix a changé.' : vue === 'valide' ? ' dont au moins un prix est validé.' : '.');
    const valeurs = Object.values(LOC), nbAttente = valeurs.filter((v) => !envoyee(v)).length, nbEnvoyees = valeurs.length - nbAttente;
    $('#rv-envoi').hidden = !nbAttente;
    $('#rv-envoi-attente').hidden = !nbAttente;                      // rien à transmettre : seules des validations déjà envoyées attendent la mise à jour du site
    $('#rv-envoyer').hidden = !nbAttente;
    $('#rv-n-attente').textContent = nbAttente;
    $('#rv-envoyer').textContent = 'Envoyer mes validations';
    const faites = $('#rv-envoi-faites');
    faites.hidden = !nbEnvoyees;
    faites.textContent = `${nbEnvoyees} validation${nbEnvoyees > 1 ? 's' : ''} déjà envoyée${nbEnvoyees > 1 ? 's' : ''} : le site se met à jour (environ 2 minutes). ${nbEnvoyees > 1 ? 'Elles disparaîtront' : 'Elle disparaîtra'} de cette liste dès qu'il ${nbEnvoyees > 1 ? 'les' : 'la'} aura reprise${nbEnvoyees > 1 ? 's' : ''}.`;
    $('#rv-liste').innerHTML = VUE.length ? VUE.slice(0, limite).map(carte).join('') : '<p>Aucun livre dans cette liste.</p>';
    $('#rv-plus').hidden = VUE.length <= limite;
    document.querySelectorAll('#rv-onglets button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.vue === vue)));
  }

  function csv() {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const cols = ['Titre', 'Série', 'Numéro', 'Édition', 'État', 'Prix affiché', 'Ancien prix', 'Origine', 'À vérifier'];
    const lib = Object.fromEntries(ETATS);
    const lig = [];
    VUE.forEach((ed) => ETATS.forEach(([cle]) => { const l = ed.etats[cle], v = validation(ed, cle); if ((l && l.publie != null) || v) lig.push([ed.titre, ed.serie, ed.numero, ed.version, lib[cle], String(v ? v.prix : l.publie).replace('.', ','), !l || l.archive == null ? '' : String(l.archive).replace('.', ','), v ? `validé le ${jour(v.le)}` : origine(l), raison(l, v)].map(q).join(';')); }));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + [cols.join(';')].concat(lig).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = 'verification-des-prix.csv'; document.body.appendChild(a); a.click(); a.remove();
  }

  // Fichier à transmettre : mêmes validations, dans le format lu par pipeline/validations.py
  async function envoyer() {
    const msg = $('#rv-envoi-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
    if (!jeton()) return dire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page. Vos validations sont gardées.');
    const par = {}, aEnvoyer = Object.entries(LOC).filter(([, v]) => !envoyee(v));
    if (!aEnvoyer.length) return dire('Rien à envoyer : vos validations sont déjà parties.');
    aEnvoyer.forEach(([cle, v]) => { const [isbn, etat] = cle.split('|'), k = `${isbn}|${v.decision}`; (par[k] = par[k] || {})[etat] = v.prix; });
    const lignes = Object.entries(par).map(([k, p]) => `${k.split('|')[0]} ; ${p.convenable ?? ''} ; ${p.bon ?? ''} ; ${p.tres_bon ?? ''}${k.endsWith('|confirme') ? ' ; confirme' : ''}`);
    $('#rv-envoyer').disabled = true; dire('Envoi en cours…');
    try {
      const r = await lancer('corriger-prix.yml', { corrections: lignes.join(' | ') });
      if (r.status === 204) { const t = Date.now(); aEnvoyer.forEach(([cle, v]) => { if (LOC[cle] === v) v.envoye = t; }); sauver(); afficher(); }      // envoyées : ne sont plus « à transmettre »
      dire(r.status === 204 ? `Envoyé (${lignes.length} livre${lignes.length > 1 ? 's' : ''}, ${aEnvoyer.length} prix). Le site sera à jour dans environ 2 minutes.`
        : r.status === 401 || r.status === 403 ? MSG_REFUS : `Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
    } catch (err) { dire(err && err.name === 'AbortError' ? 'Le serveur ne répond pas (plus de 40 secondes). Vos validations sont gardées : réessayez dans quelques minutes.' : 'Envoi impossible : vérifiez votre connexion.'); }
    $('#rv-envoyer').disabled = false;
  }

  // Ajouter des livres : liste d'ISBN contrôlée ici (clé de contrôle, doublons, déjà dans la base), enregistrée ensuite par le lot « Ajouter des livres (ISBN) ».
  // Une ligne dont le premier élément n'est pas un nombre est un titre : le livre est ajouté sans ISBN (« Titre ; série ; numéro »).
  const ressembleIsbn = (brut) => /^\d+X?$/.test(String(brut).replace(/[\s-]/g, '').toUpperCase());
  const cleTitre = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\W+/g, ' ').trim();
  const isbn13De = (brut) => {
    const c = String(brut).replace(/[\s-]/g, '').toUpperCase();
    if (/^\d{13}$/.test(c)) return [...c].reduce((t, d, i) => t + d * (i % 2 ? 3 : 1), 0) % 10 === 0 ? c : null;
    if (/^\d{9}[\dX]$/.test(c)) {
      if ([...c].reduce((t, d, i) => t + (d === 'X' ? 10 : +d) * (10 - i), 0) % 11 !== 0) return null;
      const b = '978' + c.slice(0, 9), cle = (10 - [...b].reduce((t, d, i) => t + d * (i % 2 ? 3 : 1), 0) % 10) % 10;
      return b + cle;
    }
    return null;
  };
  const lireListe = (texte) => texte.replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '').replace(/\u00a0/g, ' ').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).flatMap((l) => {
    if (/[;\t]/.test(l)) {
      const p = l.split(/[;\t]/).map((x) => x.trim()), [brut, serie = '', numero = '', titre = ''] = p;
      const isbns = p.slice(0, 3).filter((x) => x && ressembleIsbn(x) && x.replace(/\D/g, '').length >= 10);
      if (isbns.length >= 2) return p.filter((x) => x && ressembleIsbn(x)).map((x) => ({ brut: x, serie: '', numero: '', titre: '' }));   // « isbn ; isbn ; isbn » : une liste
      return [{ brut, serie, numero, titre }];
    }
    const mots = l.split(/[,\s]+/).filter(Boolean);
    if (!mots.some(ressembleIsbn)) return [{ brut: l, serie: '', numero: '', titre: '' }];     // aucun nombre sur la ligne : un titre
    return mots.map((brut) => ({ brut, serie: '', numero: '', titre: '' }));
  });
  let AJOUT = [];
  function verifierListe(catalogue) {
    const vus = new Set();
    AJOUT = lireListe($('#aj-texte').value).map((e) => {
      if (!ressembleIsbn(e.brut)) {                       // un titre : livre ajouté sans ISBN
        const cle = [cleTitre(e.brut), cleTitre(e.serie), String(e.numero).replace(/^0+/, '')].join('|');
        const connu = catalogue.titres.get(cleTitre(e.brut));
        if (connu && (!(e.serie && e.numero) || connu.serie === cleTitre(e.serie) && connu.numero === String(e.numero).replace(/^0+/, ''))) return { ...e, statut: 'deja', texte: `déjà dans la base : ${connu.label}` };
        if (vus.has(cle)) return { ...e, statut: 'doublon', texte: 'écrit deux fois dans la liste' };
        vus.add(cle);
        return { ...e, statut: 'nouveau', texte: ['sans ISBN', e.serie, e.numero && 'n° ' + e.numero].filter(Boolean).join(' · ') };
      }
      const isbn = isbn13De(e.brut);
      if (!isbn) return { ...e, statut: 'invalide', texte: 'ISBN invalide (vérifiez les chiffres)' };
      if (catalogue.isbn.has(isbn)) return { ...e, isbn, statut: 'deja', texte: `déjà dans la base : ${catalogue.isbn.get(isbn)}` };
      if (vus.has(isbn)) return { ...e, isbn, statut: 'doublon', texte: 'écrit deux fois dans la liste' };
      vus.add(isbn);
      return { ...e, isbn, statut: 'nouveau', texte: [e.serie, e.numero && 'n° ' + e.numero, e.titre].filter(Boolean).join(' · ') || 'la fiche sera complétée automatiquement' };
    });
    const nb = (st) => AJOUT.filter((a) => a.statut === st).length;
    const marque = { nouveau: '＋ À ajouter', deja: '= Déjà là', doublon: '= Doublon', invalide: '✗ Invalide' };
    $('#aj-liste').innerHTML = AJOUT.map((a) => `<li class="aj-${a.statut}"><strong>${esc(marque[a.statut])}</strong> <code>${esc(a.isbn || a.brut)}</code> <span>${esc(a.texte)}</span></li>`).join('');
    const n = nb('nouveau');
    $('#aj-bilan').textContent = AJOUT.length
      ? `${n} livre${n > 1 ? 's' : ''} à ajouter · ${nb('deja')} déjà dans la base · ${nb('doublon')} doublon${nb('doublon') > 1 ? 's' : ''} · ${nb('invalide')} invalide${nb('invalide') > 1 ? 's' : ''}`
      : 'Aucun ISBN dans la liste.';
    $('#aj-etapes').textContent = !n ? 'Rien à enregistrer.' : jeton() ? 'cliquez sur « Ajouter maintenant » : comptez environ 2 minutes, puis les livres apparaissent sur le site (les prix suivent au relevé).' : 'enregistrez votre jeton d\'accès dans « Envoi automatique » (plus haut) pour ajouter en un clic ; sinon copiez ou téléchargez la liste et transmettez-la moi.';
    ['#aj-copier', '#aj-telecharger'].forEach((s) => { $(s).disabled = !n; });
    $('#aj-lancer').hidden = !jeton() || !n;
    $('#aj-resultat').hidden = false;
    apercuBnf();
  }
  // Aperçu : pour chaque ISBN à ajouter sans titre, ce que la BnF connaît (titre, éditeur, année). Introuvable : la fiche sera cherchée chez
  // le libraire ; mieux vaut alors écrire « isbn ; série ; numéro ; titre ». Les réponses sont gardées pour ne pas interroger deux fois.
  const BNF = new Map();
  const isbn10De = (i13) => { const c = i13.slice(3, 12), k = (11 - [...c].reduce((t, d, i) => t + d * (10 - i), 0) % 11) % 11; return c + (k === 10 ? 'X' : k); };
  function notice(isbn) {                              // les notices anciennes sont indexées par l'ISBN-10, les récentes par l'ISBN-13 : on essaie les deux (comme le lot)
    if (BNF.has(isbn)) return BNF.get(isbn);
    const chercher = (num) => fetch(`https://catalogue.bnf.fr/api/SRU?version=1.2&operation=searchRetrieve&query=${encodeURIComponent(`bib.isbn adj "${num}"`)}&recordSchema=dublincore&maximumRecords=1`)
      .then((r) => r.text()).then((t) => {
        const x = new DOMParser().parseFromString(t, 'text/xml'), g = (n) => { const e = x.getElementsByTagNameNS('*', n)[0]; return e ? e.textContent.trim() : ''; };
        return g('title') ? { titre: g('title').split(' / ')[0], editeur: g('publisher'), annee: (g('date').match(/\d{4}/) || [''])[0] } : null;
      });
    const p = chercher(isbn10De(isbn)).then((n) => n || chercher(isbn)).catch(() => undefined);
    BNF.set(isbn, p);
    return p;
  }
  function apercuBnf() {
    document.querySelectorAll('#aj-liste li.aj-nouveau').forEach((li, i) => {
      const a = AJOUT.filter((x) => x.statut === 'nouveau')[i];
      if (!a || !a.isbn || a.titre) return;
      const zone = li.querySelector('span');
      const manque = [!a.serie && 'série', !a.numero && 'numéro'].filter(Boolean);
      const alerte = manque.length ? ` · ${manque.join(' et ')} à compléter ensuite` : '';
      zone.textContent = 'recherche de la fiche…';
      notice(a.isbn).then((n) => {
        if (n === undefined) zone.textContent = 'la BnF ne répond pas : la fiche sera complétée automatiquement' + alerte;
        else if (n) zone.textContent = `BnF : ${n.titre}${n.editeur ? ' · ' + n.editeur : ''}${n.annee ? ' · ' + n.annee : ''}${alerte}`;
        else { zone.textContent = 'inconnu de la BnF (livre récent ?) : écrivez « isbn ; série ; numéro ; titre » pour être sûr du résultat'; li.classList.add('aj-alerte'); }
      });
    });
  }
  const texteAjout = () => AJOUT.filter((a) => a.statut === 'nouveau').map((a) => (a.isbn ? [a.isbn, a.serie, a.numero, a.titre] : [a.brut, a.serie, a.numero]).join(' ; ').replace(/(\s;\s)+$/, '').replace(/\s;\s*$/, '')).join('\n');
  // Catalogue du site (ISBN et titres connus), chargé une fois : sert au formulaire d'ajout et au contrôle des demandes
  let CATALOGUE = null;
  function chargerCatalogue() {
    if (!CATALOGUE) CATALOGUE = fetch('data/versions.json').then((r) => r.json()).then((v) => {
      const label = (b) => `${b.titre} (${b.serie}${b.version ? ', ' + b.version : ''})`;
      return { isbn: new Map(v.filter((b) => b.isbn13).map((b) => [b.isbn13, label(b)])),
        titres: new Map(v.filter((b) => b.titre).map((b) => [cleTitre(b.titre), { label: label(b), serie: cleTitre(b.serie), numero: String(b.numero || '').replace(/^0+/, '') }])) };
    }).catch(() => ({ isbn: new Map(), titres: new Map() }));
    return CATALOGUE;
  }
  // Une ligne de demande est-elle bonne à ajouter ? ISBN valide (clé de contrôle), pas déjà dans la base, pas écrit deux fois
  function evaluerLigne(cat, ligne) {
    const elements = lireListe(ligne), vus = new Set();
    if (!elements.length) return { ok: false, texte: 'La ligne est vide.' };
    for (const e of elements) {
      if (!ressembleIsbn(e.brut)) {
        const connu = cat.titres.get(cleTitre(e.brut));
        if (connu && (!(e.serie && e.numero) || connu.serie === cleTitre(e.serie) && connu.numero === String(e.numero).replace(/^0+/, ''))) return { ok: false, texte: `Déjà dans la base : ${connu.label}.` };
        continue;
      }
      const isbn = isbn13De(e.brut);
      if (!isbn) return { ok: false, texte: `ISBN invalide : ${e.brut}. Vérifiez les chiffres (la clé de contrôle ne correspond pas).` };
      if (cat.isbn.has(isbn)) return { ok: false, texte: `Déjà dans la base : ${cat.isbn.get(isbn)}.` };
      if (vus.has(isbn)) return { ok: false, texte: `ISBN écrit deux fois : ${e.brut}.` };
      vus.add(isbn);
    }
    return { ok: true, texte: elements.length > 1 ? `${elements.length} livres à ajouter.` : 'Ligne correcte : le livre sera ajouté.' };
  }
  // Scan : après chaque livre lu, la liste est vérifiée puis envoyée toute seule (un seul envoi pour une rafale de scans).
  // Une liste contenant une ligne invalide n'est pas envoyée : elle reste affichée, pour correction.
  let minuterieScan = null;
  function envoiAutoScan() {
    chargerCatalogue().then((cat) => {
      verifierListe(cat);
      if (AJOUT.some((a) => a.statut === 'invalide')) return;
      if (!AJOUT.some((a) => a.statut === 'nouveau') || !jeton()) return;
      $('#aj-lancer').click();
    });
  }
  function initAjout() {
    if (!$('#aj-texte')) return;                       // pas d'onglet Ajouter sur cette page
    document.addEventListener('cdh-scan-ajout', () => { clearTimeout(minuterieScan); minuterieScan = setTimeout(envoiAutoScan, 1200); });
    $('#aj-verifier').addEventListener('click', () => { chargerCatalogue().then(verifierListe); });
    $('#aj-copier').addEventListener('click', () => {
      const t = texteAjout().replace(/\n/g, ' | '), ok = () => { $('#aj-copier').textContent = 'Liste copiée ✓'; setTimeout(() => { $('#aj-copier').textContent = 'Copier la liste à ajouter'; }, 2500); };
      if (navigator.clipboard) navigator.clipboard.writeText(t).then(ok).catch(() => { $('#aj-texte').value = t; $('#aj-texte').select(); });
      else { $('#aj-texte').value = t; $('#aj-texte').select(); }
    });
    $('#aj-telecharger').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([texteAjout() + '\n'], { type: 'text/plain;charset=utf-8' }));
      a.download = `isbn-a-ajouter-${aujourdhui()}.txt`; document.body.appendChild(a); a.click(); a.remove();
    });
  }

  // Les envois passent par le service technique (connexion Google du site, voir relais.js) : aucune clé GitHub sur l'appareil.
  // « jeton() » dit seulement si l'envoi en un clic est possible maintenant : relais en service et connexion encore valable.
  const jeton = () => (window.Relais && window.Relais.actif() ? 'relais' : null);
  const lancer = (lot, inputs) => window.Relais.envoyerLot(lot, (({ identite, ...reste }) => reste)(inputs));
  const MSG_REFUS = 'Ce compte n\'a pas accès à cette fonction, ou la connexion Google a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.';
  function etatJeton() {
    $('#aj-lancer').hidden = !jeton() || !AJOUT.some((a) => a.statut === 'nouveau');
  }
  function initReglages() {
    if (!$('#aj-lancer')) return;                     // pas d'onglet Ajouter sur cette page
    $('#aj-lancer').addEventListener('click', async () => {
      const msg = $('#aj-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
      if (!jeton()) return dire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.');
      $('#aj-lancer').disabled = true; dire('Envoi en cours…');
      try {
        const r = await lancer('ajout-isbn.yml', { liste: texteAjout().replace(/\n/g, ' | '), releve: 'oui' });
        if (r.status === 204) { $('#aj-texte').value = ''; AJOUT = []; }   // envoyé : la liste est vidée pour ne pas renvoyer ces livres au scan suivant
        dire(r.status === 204 ? 'Envoyé. Les livres seront sur le site dans environ 2 minutes, les prix après le relevé qui suit.'
          : r.status === 401 || r.status === 403 ? MSG_REFUS : `Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
      } catch (e) { dire('Envoi impossible : vérifiez votre connexion.'); }
      $('#aj-lancer').disabled = false;
    });
    etatJeton();
  }
  initAjout();
  initReglages();

  /* ---------- Tendances : la cote monte-t-elle ou baisse-t-elle, et où ? (données : data/tendances.json) ---------- */
  function initTendances() {
    const pct = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(0).replace('.', ',') + ' %';
    const NOMS = { decennie: 'année d\'édition', version: 'version', serie: 'série', editeur: 'éditeur' };
    fetch('data/tendances.json', { cache: 'no-store' }).then((x) => (x.ok ? x.json() : null)).catch(() => null).then((T) => {
      if (!T) return;
      let dim = 'decennie', avec = false, ouvert = null;
      const NAT = { 'validé': 'prix validé', annonces: 'annonces', 'prix éditeur': 'prix éditeur' }, ABR = { convenable: 'C', bon: 'BE', tres_bon: 'TBE' };
      const detailGroupe = (l, cle) => {
        const eds = l.ids.map((i) => ({ i, ...T.detail[cle][i] })).sort((a, b) => a.var - b.var);
        return `<p class="sous">${l.n} édition${l.n > 1 ? 's' : ''}, de la plus forte baisse à la plus forte hausse. Chaque ligne montre l'ancienne cote et la cote publiée, par état.</p><ul class="tr-eds">` + eds.map((e) => {
          const s = e.var > 0.005 ? 'haut' : e.var < -0.005 ? 'bas' : 'stable', sources = [...new Set(e.lignes.map((x) => (x.nature === 'validé' ? (x.par ? 'prix validé par ' + x.par : NAT['validé']) : NAT[x.nature] || x.nature)))].join(', ');
          return `<li class="tr-ed"><div class="tr-ed-tete"><a href="etagere.html#q=${encodeURIComponent(e.isbn)}">${esc(e.titre)}</a><b class="tr-val tr-v-${s}">${pct(e.var)}</b></div>
            <small>${esc([e.serie, e.numero && e.numero !== '0' && e.numero !== '000' ? 'n° ' + parseInt(e.numero, 10) : '', e.version, e.annee, e.editeur].filter(Boolean).join(' · '))}</small>
            <small class="tr-etats">${e.lignes.map((x) => `${ABR[x.etat]} ${eur(x.archive)} → ${eur(x.publie)}`).join(' · ')}</small><small class="tr-src">Source : ${esc(sources)}</small></li>`;
        }).join('') + '</ul>';
      };
      const dessiner = () => {
        const cle = avec ? 'avec_editeur' : 'marche', g = T.global[cle], lignes = T.groupes[cle][dim] || [];
        $('#tr-resume').innerHTML = g.n
          ? `Par rapport à l'ancien relevé : <strong>${pct(g.mediane)}</strong> en médiane sur ${g.n} éditions comparées (${g.hausses} en hausse, ${g.baisses} en baisse, ${g.stables} stables).`
          : 'Pas encore assez de prix récents pour comparer avec l\'ancien relevé.';
        const max = Math.max(0.3, ...lignes.map((l) => Math.abs(l.mediane)));
        $('#tr-liste').innerHTML = lignes.map((l, k) => {
          const w = Math.min(50, Math.abs(l.mediane) / max * 50), s = l.mediane > 0.005 ? 'haut' : l.mediane < -0.005 ? 'bas' : 'stable';
          return `<li class="tr-item"><button type="button" class="tr-ligne${l.peu ? ' tr-peu' : ''}" data-k="${k}" aria-expanded="${ouvert === l.cle}" aria-controls="tr-d${k}"><span class="tr-nom">${esc(l.cle)}</span>
            <span class="tr-piste" aria-hidden="true"><i class="tr-barre tr-${s}" style="width:${w}%"></i></span>
            <b class="tr-val tr-v-${s}">${pct(l.mediane)}</b><small class="tr-n">${l.n} éd.${l.peu ? ' · peu de données' : ''}</small></button>
            <div class="tr-detail" id="tr-d${k}"${ouvert === l.cle ? '' : ' hidden'}>${ouvert === l.cle ? detailGroupe(l, cle) : ''}</div></li>`;
        }).join('') || '<li class="sous">Rien à comparer pour l\'instant.</li>';
        $('#tr-note').textContent = `Médiane de la variation entre l'ancien relevé et la cote publiée, par ${NOMS[dim]}. Seules comptent les cotes appuyées sur un prix récent (validé ou annonces) ; les autres n'ont pas bougé. Mis à jour le ${jour(T.date)}.`;
      };
      $('#tr-onglets').addEventListener('click', (e) => {
        const b = e.target.closest('[data-dim]'); if (!b) return;
        dim = b.dataset.dim; ouvert = null; document.querySelectorAll('#tr-onglets button').forEach((x) => x.setAttribute('aria-selected', String(x === b))); dessiner();
      });
      $('#tr-editeur').addEventListener('change', (e) => { avec = e.target.checked; ouvert = null; dessiner(); });
      $('#tr-liste').addEventListener('click', (e) => {
        const b = e.target.closest('.tr-ligne'); if (!b) return;
        const l = T.groupes[avec ? 'avec_editeur' : 'marche'][dim][+b.dataset.k];
        ouvert = ouvert === l.cle ? null : l.cle; dessiner();
        const nouveau = document.querySelector(`.tr-ligne[data-k="${b.dataset.k}"]`); if (ouvert && nouveau) nouveau.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      // Courbe : indice des cotes publiées à chaque publication (100 à la première)
      const pts = T.temps || [];
      if (pts.length > 1) {
        const W = 300, H = 90, P = 14, vals = pts.map((p) => p.indice), lo = Math.min(...vals, 100) - 1, hi = Math.max(...vals, 100) + 1;
        const x = (i) => P + (i / (pts.length - 1)) * (W - 2 * P), y = (v) => H - P - ((v - lo) / (hi - lo)) * (H - 2 * P);
        const ligne = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.indice).toFixed(1)}`).join(' ');
        const dernier = pts[pts.length - 1], d = (dernier.indice - 100) / 100;
        $('#tr-temps').innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="tr-courbe" role="img" aria-label="Indice des cotes publiées : ${dernier.indice.toFixed(1).replace('.', ',')} au ${jour(dernier.date)}, base 100 au ${jour(pts[0].date)}">
          <line x1="${P}" x2="${W - P}" y1="${y(100).toFixed(1)}" y2="${y(100).toFixed(1)}" class="tr-base"/>
          <polyline points="${ligne}" class="tr-trait"/>
          ${pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.indice).toFixed(1)}" r="3.2" class="tr-point"><title>${jour(p.date)} : ${p.indice.toFixed(1).replace('.', ',')}</title></circle>`).join('')}
          <text x="${P}" y="${H - 1}" class="tr-axe">${jour(pts[0].date)}</text><text x="${W - P}" y="${H - 1}" text-anchor="end" class="tr-axe">${jour(dernier.date)}</text></svg>
          <p class="sous">Indice des cotes publiées (100 le ${jour(pts[0].date)}) : <strong>${dernier.indice.toFixed(1).replace('.', ',')}</strong>, soit ${pct(d)} sur ${pts.length} publications, pour ${dernier.n} cotes suivies depuis le début.</p>`;
      } else $('#tr-temps').innerHTML = '<p class="sous">La courbe apparaîtra à la prochaine publication des cotes.</p>';
      $('#rv-tendances').hidden = false;
      dessiner();
    });
  }
  initTendances();
  document.addEventListener('cdh-compte', () => { etatJeton(); });   // déconnexion : la porte se referme

  // Sections de la page : un seul panneau à la fois ; les onglets Tendances et Demandes n'apparaissent que si leur contenu est disponible
  // Annonces retenues par le dernier relevé, eBay et librairies (data/annonces.json) : onglet « Annonces » et lien « Voir les annonces » de chaque livre
  let ANN = null, annChargees = false, annPrete = false, annErreur = false;
  const INFO_ED = {};          // par édition : jaquette, éditeur, année (data/versions.json), pour l'onglet Annonces
  const chargerAnnonces = () => {
    if (annChargees) return annChargees;
    annErreur = false;
    const lire = (n) => window.Relais.lireAnnonces(true).catch(() => null).then((a) => ((a && a.annonces) || n >= 2 ? a : new Promise((ok) => setTimeout(ok, 2500 * (n + 1))).then(() => lire(n + 1))));          // jusqu'à trois essais : le relais répond parfois en erreur
    annChargees = lire(0).then((a) => { ANN = a && a.annonces ? a : null; annPrete = true; if (!ANN) { annErreur = true; annChargees = false; } return ANN; });          // après un échec, un nouvel essai reste possible
    return annChargees;
  };
  // Message de la liste tant qu'il n'y a pas d'annonces : chargement, échec (avec « Réessayer »), ou relevé vide
  const etatAnnonces = (el) => {
    if (annErreur) { const raison = window.Relais && window.Relais.derniereErreur ? window.Relais.derniereErreur() : ''; el.innerHTML = 'Impossible de lire les annonces pour le moment' + (raison ? ' (' + esc(raison) + ')' : '') + '. <button type="button" class="bouton-lien" data-reessayer-annonces>Réessayer</button>'; }
    else el.textContent = annPrete ? "Pas encore d'annonces enregistrées : elles apparaîtront après le prochain relevé des prix." : 'Chargement…';
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-reessayer-annonces]');
    if (!b) return;
    if (b.parentElement) b.parentElement.textContent = 'Chargement…';
    ['recues', 'annonces'].forEach((pane) => document.dispatchEvent(new CustomEvent('cdh-pane', { detail: pane })));
  });
  const estNiveau3 = () => !!window.Compte && window.Compte.role() === 'superadmin';        // toutes les annonces : le niveau 3 seul (lues par le service technique)
  const estNiveau2 = () => !!window.Compte && ['admin', 'superadmin'].includes(window.Compte.role());        // Butin : niveaux 2 et 3
  // Butin : le service technique ne sert aux niveau 2 que les bonnes affaires (data/processed/butin.json), jamais la liste complète
  let BUT = null, butChargees = false;
  const chargerButin = () => {
    if (butChargees) return butChargees;
    butChargees = window.Relais.lireButin((cache) => { if (!BUT && cache && cache.annonces) { BUT = cache; dessinerPepites(); } }).catch(() => null)          // le Butin gardé s'affiche tout de suite
      .then((a) => { if (a && a.annonces) BUT = a; else if (!BUT) butChargees = null; return BUT; });
    return butChargees;
  };
  const aDesAnnonces = (ed) => estNiveau3() && !!(ANN && ed.isbn && ANN.annonces[ed.isbn]);
  const voirAnnonces = (ed) => estNiveau3() && !!(ANN && ed.isbn);          // le lien est toujours là : sans annonce retenue, la fenêtre dit d'où vient le prix
  function annoncesEdition(ed) {
    const par = ANN.annonces[ed.isbn] || {};
    const blocs = ETATS.map(([cle, lib]) => {
      const l = par[cle];
      if (!l || !l.length) return '';
      const disp = l.length > 1 && l[l.length - 1][0] > l[0][0] * 3 ? ' · prix très dispersés' : '';
      const dateRef = (origine) => (enLigne(origine) ? null : ANN.date_ebay);          // Leboncoin : en ligne tant que non signalée vendue (le bot ne revoit pas les anciennes)
      const partie = ([, , , origine, vue]) => !!(vue && dateRef(origine) && vue < dateRef(origine));          // annonce non revue au dernier relevé : retirée d'eBay ou vendue
      const nbPartie = l.filter(partie).length;
      return `<h4>${lib} · ${l.length} annonce${l.length > 1 ? 's' : ''}${nbPartie ? ` (dont ${nbPartie} non revue${nbPartie > 1 ? 's' : ''} au dernier relevé)` : ''}${disp}</h4><ul>${l.map((a) => { const [prix, titre, lien, origine, vue] = a; return `<li><span class="rv-ann-prix">${eur(prix)}</span> <a href="${esc(lien)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir l'annonce${origine === 'librairie' ? ' de la librairie' : ' sur eBay'} (nouvel onglet) : ${esc(titre)}">${esc(titre)} ↗</a>${origine === 'titre' ? ' <span class="rv-ann-titre">trouvée par le titre</span>' : ''}${partie(a) ? ` <span class="rv-ann-titre">non revue au dernier relevé · vue le ${jour(vue)}</span>` : ''}</li>`; }).join('')}</ul>`;
    }).join('');
    const raisons = ETATS.map(([cle, lib]) => { const l = ed.etats[cle], o = l ? origine(l) : ''; return o ? `<li>${lib} : ${esc(o)}</li>` : ''; }).join('');
    return `<h3 class="rv-ann-livre">${esc(ed.titre)} <span class="sous">${esc(ed.serie)}${ed.numero && !/^0+$/.test(ed.numero) ? ' n° ' + esc(ed.numero) : ''} · ${esc(ed.version)}</span></h3>${blocs || `<p class="sous">Aucune annonce retenue pour cette édition.</p>${raisons ? `<p class="sous">D'où viennent ses prix :</p><ul>${raisons}</ul>` : ''}`}`;
  }
  // Fenêtre ouverte depuis un livre de l'onglet Prix
  function ouvrirAnnonces(ed) { ouvrirFenetreAnnonces(annoncesEdition(ed)); }
  function ouvrirFenetreAnnonces(corps) {
    let dlg = $('#an-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'an-dialog'; dlg.className = 'an-dialog'; dlg.setAttribute('aria-labelledby', 'an-dialog-titre');
      dlg.innerHTML = '<div class="an-cadre"><div class="an-tete"><p class="surtitre" id="an-dialog-titre">Annonces retenues (eBay, librairies, Leboncoin et Vinted)</p><button type="button" class="bouton bouton-clair" id="an-fermer">Fermer</button></div><div id="an-dialog-corps"></div><p class="sous">Relevé du <span id="an-dialog-date"></span>. Ouvrez une annonce pour vérifier que c\'est bien le bon livre, dans le bon état.</p></div>';
      document.body.appendChild(dlg);
      dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.id === 'an-fermer') dlg.close(); });
    }
    $('#an-dialog-corps').innerHTML = corps;
    $('#an-dialog-date').textContent = jour(ANN.date);
    dlg.showModal();
  }
  // Annonces d'un groupe de l'indice (une version × un éditeur, ou l'une de ses séries) : une fenêtre, les livres rangés par série
  const groupeDe = (ed) => `${ed.version} · ${EDITEUR[ed.id] || 'éditeur inconnu'}`;
  const pl = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
  const nbAnnonces = (ed) => ETATS.reduce((t, [cle]) => t + ((ANN.annonces[ed.isbn] || {})[cle] || []).length, 0);
  function ouvrirAnnoncesGroupe(groupe, serie) {
    chargerAnnonces().then(() => {
      if (!ANN) return;
      const eds = EDITIONS.filter((ed) => ed.isbn && groupeDe(ed) === groupe && (!serie || ed.serie === serie) && nbAnnonces(ed))
        .sort((a, b) => a.serie.localeCompare(b.serie, 'fr') || (parseInt(a.numero, 10) || 0) - (parseInt(b.numero, 10) || 0));
      const n = eds.reduce((t, ed) => t + nbAnnonces(ed), 0);
      ouvrirFenetreAnnonces(`<h3 class="rv-ann-groupe">${esc(serie ? `${serie} · ${groupe}` : groupe)} <span class="sous">${pl(n, 'annonce')} · ${pl(eds.length, 'livre')}</span></h3>${eds.map(annoncesEdition).join('') || '<p class="sous">Aucune annonce retenue pour ce groupe.</p>'}`);
    });
  }
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-ind-annonces]');
    if (g) { ouvrirAnnoncesGroupe(g.dataset.indAnnonces, g.dataset.serie || ''); return; }
    const b = e.target.closest('[data-annonces]');
    if (!b) return;
    const ed = EDITIONS.find((x) => x.id === b.dataset.annonces);
    if (ed && voirAnnonces(ed)) ouvrirAnnonces(ed);
  });

  // Onglet « Annonces » : recherche d'un livre, puis ses annonces
  function initAnnonces() {
    const champ = $('#an-q'), liste = $('#an-liste'), etat = $('#an-etat');
    if (!champ) return;
    const dessiner = () => {
      const clair = (t) => norm(t).replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/[^a-z0-9]+/g, ' ').trim();
      const mots = clair(champ.value).split(' ').filter(Boolean), q = mots.join(' ');
      if (!ANN) { etatAnnonces(etat); liste.innerHTML = ''; return; }
      const nbEd = Object.keys(ANN.annonces).length;
      // Sans recherche : les éditions dont une annonce a été vue le plus récemment
      const derniereVue = (ed) => Object.values(ANN.annonces[ed.isbn] || {}).reduce((m, l) => l.reduce((n, x) => (x[4] && x[4] > n ? x[4] : n), m), '');
      if (q.length < 2) {
        const recentes = EDITIONS.filter(aDesAnnonces).map((ed) => [ed, derniereVue(ed)]).sort((x, y) => (x[1] < y[1] ? 1 : x[1] > y[1] ? -1 : 0)).slice(0, 12).map((x) => x[0]);
        etat.textContent = `Relevé du ${jour(ANN.date)} : annonces retenues pour ${nbEd} éditions. Voici les ${recentes.length} dont les annonces ont été vues le plus récemment ; tapez au moins deux lettres pour chercher un livre.`;
        liste.innerHTML = recentes.map((ed) => `<article class="rv-edition">${annoncesEdition(ed)}</article>`).join('');
        return;
      }
      const trouves = EDITIONS.filter((ed) => aDesAnnonces(ed) && (() => { const t = clair(ed.titre + ' ' + ed.serie + ' ' + (ed.numero || '')); return mots.every((m) => t.includes(m)); })()).slice(0, 12);
      etat.textContent = trouves.length ? `${trouves.length} édition${trouves.length > 1 ? 's' : ''}${trouves.length === 12 ? ' (les 12 premières : précisez la recherche)' : ''}.` : 'Aucune édition avec des annonces retenues pour cette recherche.';
      liste.innerHTML = trouves.map((ed) => `<article class="rv-edition">${annoncesEdition(ed)}</article>`).join('');
    };
    champ.addEventListener('input', dessiner);
    document.addEventListener('cdh-pane', (e) => { if (e.detail === 'annonces' && estNiveau3()) chargerAnnonces().then(dessiner); });
    dessiner();
  }

  // Onglet « Butin » : annonces encore en ligne à 50 % du prix du site ou moins (même édition, même état), réservé au niveau 3 comme les annonces.
  // Point à vérifier : voir pointsAVerifier ; sans point, l'annonce est retenue sans réserve.
  // « À trouver » de la personne (liste gardée sur l'appareil et synchronisée avec son Drive) : les annonces de ces livres sont signalées
  const souhaits = () => { try { return JSON.parse(localStorage.getItem('cote-souhaits-v1') || '{}') || {}; } catch (e) { return {}; } };
  const SEUIL_ABERRANT = 2;          // une annonce à 2 fois le prix du très bon état ou plus : prix fou ou annonce trompeuse, affichée mais exclue de la cote (décision du propriétaire ; même seuil dans pipeline/prix_aberrants.py)
  const JOURS_PLUS_VUE = 7;          // une annonce eBay « plus vue » reste dans les pépites (Butin et Annonces) ce nombre de jours après sa dernière observation
  const plusVueRecente = (vue, dateEbay) => !!vue && !!dateEbay && Math.round((Date.parse(dateEbay) - Date.parse(vue)) / 86400000) <= JOURS_PLUS_VUE;
  const ECONOMIE_FORTE = 30, ABR_ETAT = { convenable: 'C', bon: 'BE', tres_bon: 'TBE' };
  // Corrections du propriétaire (édition confirmée, rattachée à une autre édition, ou annonce exclue) : {lien: {statut, isbn13, le, par, note}}
  const corrigees = () => Object.assign({}, BUT && BUT.corrigees, ANN && ANN.corrigees);          // le Butin porte les annonces vendues de ses cartes, même sans le fichier complet
  // Vendue : marquée par vous (correction « vendue »), ou signalée vendue par le robot de relevé ; elle garde deux jours sa place au Butin et dans Annonces, avec une pancarte, sans compter nulle part
  // Correction d'une carte : celle de son livre dans un lot (clé « lien|ISBN d'origine »), sinon celle de l'annonce entière ; `origine` : l'ISBN d'origine du livre dans le lot
  const corrCarte = (a, t = corrigees()) => {
    const pre = a.lien + '|';
    let c = null, origine = '';
    Object.keys(t).forEach((k) => { if (k.indexOf(pre) === 0 && (k.slice(pre.length) === a.ed.isbn || t[k].isbn13 === a.ed.isbn)) { c = t[k]; origine = k.slice(pre.length); } });
    if (c) return { c, origine };
    const entiere = t[a.lien] || null;          // correction de l'annonce entière : pour un lot, une édition choisie ne vaut pas pour les autres livres
    return { c: entiere && nbLot(a) && (entiere.statut === 'reaffectee' || entiere.statut === 'confirmee') ? null : entiere, origine: '' };
  };
  const DUREE_PANCARTE = 24 * 3600000;          // une annonce vendue reste affichée 24 heures avec la pancarte « Vendu »
  const jourDe = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  // Ventes signalées depuis cet appareil : gardées une heure, le temps que le site les enregistre
  const VENTES_ICI = 'cdh-vendues-ici';
  const ventesIci = () => { try { const v = JSON.parse(localStorage.getItem(VENTES_ICI) || '{}'); return Object.fromEntries(Object.entries(v).filter(([, t]) => Date.now() - t < 3600000)); } catch (e) { return {}; } };
  const noterVente = (lien, isbn, oui) => {
    const v = ventesIci(), k = `${lien}|${isbn}`;
    if (oui) v[k] = Date.now(); else delete v[k];
    try { localStorage.setItem(VENTES_ICI, JSON.stringify(v)); } catch (e) { /* sans stockage */ }
  };
  // Vente d'une annonce : null, ou son instant, à défaut son jour (vide s'il n'est pas connu)
  const vente = (a, t, ici = ventesIci()) => {
    const t0 = ici[`${a.lien}|${a.ed.isbn}`];
    if (t0) return new Date(t0).toISOString();
    const c = corrCarte(a, t).c;
    if (c && c.statut === 'vendue') return c.heure || c.le || '';
    return (ANN && ANN.vendues && ANN.vendues[a.lien]) || (BUT && BUT.vendues && BUT.vendues[a.lien]) || null;
  };
  const estVendue = (a, t, ici) => vente(a, t, ici) !== null;
  const avecPancarte = (v) => !!v && (v.length > 10 ? Date.now() - Date.parse(v) < DUREE_PANCARTE : v >= jourDe(Date.now()));          // heure inconnue : le jour même
  const venduLe = (v) => `Vendu le ${new Date(v.length > 10 ? v : v + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'Europe/Paris' })}`;
  // « Masquer les vendus » : un seul choix pour le Butin et les Annonces, gardé sur l'appareil
  const casesVendus = [...document.querySelectorAll('.sans-vendus')];
  let sansVendus = false;
  try { sansVendus = localStorage.getItem('cdh-sans-vendus') === '1'; } catch (e) { /* sans stockage : vendus affichés */ }
  casesVendus.forEach((c) => { c.checked = sansVendus; c.addEventListener('change', () => {
    sansVendus = c.checked; casesVendus.forEach((x) => { x.checked = sansVendus; });
    try { localStorage.setItem('cdh-sans-vendus', sansVendus ? '1' : '0'); } catch (e) { /* tant pis */ }
    dessinerPepites(); dessinerRecues();
  }); });
  let NB_CORR = 0;
  // Panneau « Corriger l'édition » d'une annonce : les jaquettes des éditions du livre à comparer avec la photo de l'annonce, puis un choix
  // En mode lite (liste Annonces), le panneau reste replié : le bouton « Corriger » de la ligne l'ouvre
  function panneauCorrection(a, lite) {
    const livre = (INFO_ED[a.ed.id] || {}).livre;
    const eds = Object.values(INFO_ED).filter((x) => livre && x.livre === livre && x.isbn).sort((x, y) => String(x.version).localeCompare(String(y.version), 'fr', { numeric: true }));
    if (!estNiveau3() || !a.lien || !eds.length) return '';
    const cc = corrCarte(a), c = cc.c, nom = `corr-${NB_CORR += 1}`, origine = cc.origine || (nbLot(a) ? a.ed.isbn : '');          // origine : seulement pour un livre de lot
    const fait = c ? `<span class="corr-fait">${c.statut === 'exclue' ? 'Annonce exclue par vous' : c.statut === 'vendue' ? 'Annonce marquée vendue par vous' : c.statut === 'confirmee' ?'Édition confirmée par vous' : 'Édition corrigée par vous'}</span>` : '';
    const opt = (x) => `<label class="corr-opt"><input type="radio" name="${nom}" value="${esc(x.isbn)}"${x.isbn === a.ed.isbn ? ' checked' : ''}>${x.mini ? `<img src="${esc(x.mini)}" alt="" width="40" height="56" loading="lazy">` : ''}<span>${esc(x.version)}${x.annee ? ' · ' + esc(x.annee) : ''}${x.isbn === a.ed.isbn ? ' <small>(actuelle)</small>' : ''}</span></label>`;
    return `<details class="corr-ann${lite ? ' corr-lite' : ''}" data-lien="${esc(a.lien)}" data-isbn="${esc(a.ed.isbn)}" data-origine="${esc(origine)}"><summary>Corriger l'édition${!lite && fait ? ' · ' : ''}${lite ? '' : fait}</summary>${lite && fait ? `<p class="corr-fait-txt">${fait}</p>` : ''}
      <div class="corr-opts">${eds.map(opt).join('')}<label class="corr-opt corr-exclure"><input type="checkbox" class="corr-vendu-case"${c && c.statut === 'vendue' ? ' checked' : ''}><span>Annonce vendue : la retirer de la liste</span></label><label class="corr-opt corr-exclure"><input type="radio" name="${nom}" value="exclue"><span>Pas ce livre, ou un lot : exclure l'annonce</span></label></div>
      <label class="corr-note">Note <input type="text" maxlength="120" placeholder="facultatif"></label>
      <button type="button" class="bouton bouton-clair corr-go">Enregistrer</button><p class="corr-msg" role="status" hidden></p></details>`;
  }
  document.addEventListener('click', async (e) => {
    const go = e.target.closest && e.target.closest('.corr-go');
    if (!go) return;
    const bloc = go.closest('.corr-ann'), msg = bloc.querySelector('.corr-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
    const choix = bloc.querySelector('input[type=radio]:checked');
    if (!choix) return dire('Choisissez une édition, ou « exclure l\'annonce ».');
    const vendu = bloc.querySelector('.corr-vendu-case').checked;
    const statut = choix.value === 'exclue' ? 'exclue' : vendu ? 'vendue' : choix.value === bloc.dataset.isbn ? 'confirmee' : 'reaffectee';
    const note = (bloc.querySelector('.corr-note input').value || '').replace(/[;|\r\n]+/g, ' ').trim();
    if (!(window.Relais && window.Relais.actif())) return dire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.');
    go.disabled = true; dire('Envoi en cours…');
    try {
      const r = await lancer('corriger-prix.yml', { corrections: `annonce ; ${bloc.dataset.lien} ; ${statut} ; ${statut === 'exclue' ? '' : choix.value} ; ${note}${bloc.dataset.origine ? ` ; ${bloc.dataset.origine}` : ''}` });
      if (r.status === 204) noterVente(bloc.dataset.lien, bloc.dataset.isbn, statut === 'vendue');
      if (r.status === 204) dire('Envoyé. Le site sera à jour dans environ 2 minutes : rechargez la page ensuite.');
      else if (r.status === 401 || r.status === 403) dire('Ce compte n\'a pas accès à cette fonction, ou la connexion Google a expiré : reconnectez-vous.');
      else dire(`Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
    } catch (err) { dire('Envoi impossible : vérifiez votre connexion.'); }
    go.disabled = false;
  });
  // « Vendu » en un geste (Zagor) : même envoi que « Corriger », statut « vendue », édition inchangée
  document.addEventListener('click', async (e) => {
    const bt = e.target.closest && e.target.closest('.vendu-bouton');
    if (!bt) return;
    const bloc = bt.closest('article').querySelector('.corr-ann'), lib = bt.textContent;
    if (!bloc) return;
    if (!window.confirm('Marquer cette annonce comme vendue ?')) return;
    if (!(window.Relais && window.Relais.actif())) { bt.textContent = 'Reconnectez-vous'; return; }
    bt.disabled = true; bt.textContent = 'Envoi…';
    try {
      const r = await lancer('corriger-prix.yml', { corrections: `annonce ; ${bloc.dataset.lien} ; vendue ; ${bloc.dataset.isbn} ; ${bloc.dataset.origine ? ` ; ${bloc.dataset.origine}` : ''}` });
      if (r.status === 204) { noterVente(bloc.dataset.lien, bloc.dataset.isbn, true); dessinerPepites(); dessinerRecues(); return; }
      bt.title = r.status === 401 || r.status === 403 ? 'Accès refusé ou connexion expirée' : `Échec : ${r.erreur || 'code ' + r.status}`;
      bt.textContent = 'Échec';
    } catch (err) { bt.title = 'Envoi impossible : vérifiez votre connexion'; bt.textContent = 'Échec'; }
    setTimeout(() => { bt.disabled = false; bt.textContent = lib; }, 2500);
  });
  // Points à vérifier d'une annonce (liste vide si rien à vérifier). Leboncoin et Vinted : le bot a comparé la photo aux jaquettes et n'envoie que les annonces dont
  // l'édition est nette ; l'état est celui du vendeur. eBay trouvée par le titre : photo comparée à la jaquette au relevé, annonce gardée seulement si elle concorde.
  const pointsAVerifier = (origine, suppose) => {
    const points = [];
    if (origine === 'librairie' || origine === 'leboncoin' || origine === 'vinted') return points;
    if (suppose === 1) points.push("État supposé très bon");
    else if (suppose == null) points.push("État à confirmer");
    return points;
  };
  // Annonces reçues (Zagor) : toutes les annonces des derniers relevés, pour les statistiques du graphique
  let TOUTES_RC = null, redessinerCapt = () => {}, redessinerCouv = () => {};
  const TRANCHES = [[0, 5, 'Moins de 5 €'], [5, 10, '5 à 10 €'], [10, 20, '10 à 20 €'], [20, 50, '20 à 50 €'], [50, Infinity, '50 € et plus']];
  const estPepite = (a) => a.v === 'super' || a.v === 'pepite';
  // Parts par verdict (seules les annonces dont le site a un prix comptent)
  function statsRecues(lignes) {
    const NOMS = { ebay: 'eBay', leboncoin: 'Leboncoin', vinted: 'Vinted', librairie: 'Librairies', ...REVENDEURS };
    const groupe = (liste, nom) => {
      const avec = liste.filter((a) => a.v);
      const part = (...vs) => (avec.length ? avec.filter((a) => vs.includes(a.v)).length / avec.length : null);
      return { nom, n: liste.length, base: avec.length, pep: liste.filter(estPepite).length, pepPart: part('super', 'pepite'), sup: part('super'), pepi: part('pepite'), pas: part('dessous'), dans: part('dans'), trop: part('dessus'), tres: part('cher'), cher: part('dessus', 'cher') };
    };
    const plateformes = Object.keys(NOMS).map((fam) => groupe(lignes.filter((a) => a.fam === fam), NOMS[fam])).filter((g) => g.base);
    const tranches = TRANCHES.map(([min, max, nom]) => groupe(lignes.filter((a) => a.prix >= min && a.prix < max), nom)).filter((g) => g.n);
    const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)} %`);
    const haut = (cle) => plateformes.reduce((m, g) => (g[cle] > m[cle] ? g : m), plateformes[0]);
    const resume = plateformes.length ? `<p class="stats-resume">Plus de pépites : <b>${esc(haut('pepPart').nom)}</b> (${pct(haut('pepPart').pepPart)} des annonces). Plus souvent trop cher ou très cher : <b>${esc(haut('cher').nom)}</b> (${pct(haut('cher').cher)}). Plus souvent pas cher : <b>${esc(haut('pas').nom)}</b> (${pct(haut('pas').pas)}).</p>` : '';
    const ligne = (g, colonnes) => `<tr><th scope="row">${esc(g.nom)}</th>${colonnes(g)}</tr>`;
    const tete = (cols) => `<thead><tr>${cols.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead>`;
    const tabPlat = `<table class="captures-table"><caption class="sr-only">Parts par verdict, par plateforme</caption>${tete(['Plateforme', 'Annonces', 'Super pépite', 'Pépite', 'Pas cher', 'Dans les prix', 'Trop cher', 'Très cher'])}<tbody>${plateformes.map((g) => ligne(g, (x) => `<td>${x.n}</td><td>${pct(x.sup)}</td><td>${pct(x.pepi)}</td><td>${pct(x.pas)}</td><td>${pct(x.dans)}</td><td>${pct(x.trop)}</td><td>${pct(x.tres)}</td>`)).join('')}</tbody></table>`;
    const tabTr = `<table class="captures-table"><caption class="sr-only">Statistiques par tranche de prix</caption>${tete(['Tranche', 'Annonces', 'Pépites', 'Part de pépites'])}<tbody>${tranches.map((g) => ligne(g, (x) => `<td>${x.n}</td><td>${x.pep}</td><td>${pct(x.n ? x.pep / x.n : null)}</td>`)).join('')}</tbody></table>`;
    return `<div class="stats-rc">${resume}<h4 class="stats-titre">Par plateforme</h4><div class="captures-defile">${tabPlat}</div><h4 class="stats-titre">Par tranche de prix</h4><div class="captures-defile">${tabTr}</div></div>`;
  }
  const statsHtml = () => (TOUTES_RC && TOUTES_RC.length ? statsRecues(TOUTES_RC) + (TOUTES_RC.nbAberrantes ? `<p class="sous">Sans les ${TOUTES_RC.nbAberrantes} annonces hors de prix.</p>` : '') : '');
  // Case du livre dans la matrice prix / annonces, calculée une fois par relevé
  let zonesCalc = null;
  const zoneLivre = (ed) => {
    const offre = BUT && BUT.offre;
    if (!offre || !EDITIONS.length) return null;
    const cote = (x) => ['tres_bon', 'bon'].map((e) => x.etats[e] && x.etats[e].publie).find(Boolean) || 0;
    if (!zonesCalc || zonesCalc.offre !== offre || zonesCalc.eds !== EDITIONS) zonesCalc = { offre, eds: EDITIONS, f: window.classeurZones(offre, EDITIONS.map((x) => ({ isbn: x.isbn, cote: cote(x) }))) };
    return zonesCalc.f ? zonesCalc.f(ed.isbn, cote(ed)) : null;
  };
  let dessinerPepites = () => {}, carteButin = null;          // carteButin : même carte que l'onglet Annonces, posée par initRecues
  function pepites(vendues = false) {          // vendues : seulement celles qui gardent la pancarte
    const lignes = [];
    if (!BUT) return lignes;
    const corr = corrigees(), ici = ventesIci();
    EDITIONS.forEach((ed) => ETATS.forEach(([cle, lib]) => {
      const l = ed.etats[cle], pub = l && l.publie, liste = ed.isbn && BUT.annonces[ed.isbn] && BUT.annonces[ed.isbn][cle];
      if (!pub || !liste) return;
      liste.forEach(([livre, titre, lien, origine, vue, suppose, nu]) => {
        const prix = window.prixNu(livre, nu);
        const vendu = vente({ lien, ed }, corr, ici);
        if (vendues ? !avecPancarte(vendu) : vendu !== null) return;
        if (nbLot({ titre }) || (BUT.lots && BUT.lots[lien])) return;                                // annonce de lot : pas de carte au Butin
        if (origine === 'librairie' && cle === 'convenable') return;                                  // exemplaire abîmé en librairie (fiche : « Un peu abîmé ») : pas une pépite
        const partie = !enLigne(origine) && !!vue && !!BUT.date_ebay && vue < BUT.date_ebay;          // eBay non revue au dernier relevé : gardée sept jours, signalée « plus vue »
        if (partie && !plusVueRecente(vue, BUT.date_ebay)) return;
        if (!window.bonneAffaire(prix, pub)) return;
        const raisons = pointsAVerifier(origine, suppose);
        lignes.push({ ed, cle, lib, prix, livre, nu, pub, titre, lien, origine, raisons, vue, partie, vendu, premiere: (BUT.premieres && BUT.premieres[lien]) || vue });
      });
    }));
    return lignes.sort((x, y) => (y.pub - y.prix) - (x.pub - x.prix));
  }
  // Première apparition : une date-heure (UTC) pour les annonces apparues depuis que le site la retient, une date seule pour les plus anciennes
  const heureConnue = (p) => !!p.premiere && p.premiere.length > 10 && !Number.isNaN(Date.parse(p.premiere));
  const nouvelle = (p) => heureConnue(p) && Date.now() - Date.parse(p.premiere) < 24 * 3600 * 1000;
  // Date et heure concises (heure de Paris) : « Repérée 27 oct. · 14:30 » quand l'heure est connue, sinon « Vue le 27 oct. » (dernière observation)
  const reperee = (p) => {
    if (heureConnue(p)) return 'Repérée ' + new Date(p.premiere).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ' ·');
    const j = p.premiere || p.vue;
    return j && /^\d{4}-\d\d-\d\d$/.test(j) ? 'Vue le ' + new Date(j + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '';
  };
  // Super pépite : au moins 30 € d'économie et au moins 70 % de réduction sur le prix du site
  const superPepite = (p) => p.pub - p.prix >= ECONOMIE_FORTE && p.prix <= (1 - 0.7) * p.pub;
  // Annonce de lot : le prix affiché est la part du livre ; on donne le nombre de livres et le prix total de l'annonce
  const eurLot = (v) => eur(v).replace(' ', '\u00a0');
  const nbLot = (a) => { const m = /^Lot de (\d+) livres/.exec(a.titre || ''); return m ? m[1] : ''; };
  const totalLot = (a) => (ANN && ANN.lots && ANN.lots[a.lien]) || (BUT && BUT.lots && BUT.lots[a.lien]) || 0;
  const lotBadge = (a) => (nbLot(a) ? `<span class="an-lot">Lot de ${nbLot(a)}</span>` : '');
  const lotHtml = (a) => (nbLot(a) ? `<span class="meta pp-lot">Lot de ${nbLot(a)} livres${totalLot(a) ? ` · annonce à ${eurLot(totalLot(a))}` : ''} · prix = part de ce livre</span>` : '');
  function cartePepite(p) {
    const eco = p.pub - p.prix, pct = Math.round((1 - p.prix / p.pub) * 100), solide = !p.raisons.length;
    const num = p.ed.numero && !/^0+$/.test(p.ed.numero) ? ' n° ' + esc(p.ed.numero) : '';
    const lieu = p.origine === 'librairie' ? ' de la librairie' : p.origine === 'leboncoin' ? ' sur Leboncoin' : p.origine === 'vinted' ? ' sur Vinted' : REVENDEURS[p.origine] ? ` chez ${REVENDEURS[p.origine]}` : ' sur eBay';
    const source = p.origine === 'librairie' ? 'Librairie' : p.origine === 'leboncoin' ? 'Leboncoin' : p.origine === 'vinted' ? 'Vinted' : REVENDEURS[p.origine] || 'eBay';          // libellé visible de la source
    const img = JAQ[p.ed.id] ? `<img src="${esc(JAQ[p.ed.id])}" alt="Jaquette de ${esc(p.ed.titre)}" width="88" height="124" loading="lazy" decoding="async">`
      : `<span class="jaq-vide pp-sans-jaq"><span>${esc(p.ed.titre)}</span></span>`;
    return `<article class="livre-carte pp-carte ${solide ? 'solide' : 'verifier'}"><a class="couv" href="etagere.html#fiche=${encodeURIComponent(p.ed.id)}" aria-label="Ouvrir la fiche du livre : ${esc(p.ed.titre)}">${img}` +
      (superPepite(p) ? `<span class="pp-super">Super pépite</span>` : '') +
      lotBadge(p) +
      (p.trouver ? `<span class="pp-trouver">★ À trouver</span>` : '') +
      (nouvelle(p) ? `<span class="pp-nouveau">Nouveau</span>` : '') +
      `<span class="pp-voile"><strong class="pp-prix">${eur(p.prix)}</strong><span class="pp-pct">−${pct} %</span></span></a>` +
      `<span class="infos"><a class="titre" href="etagere.html#fiche=${encodeURIComponent(p.ed.id)}">${esc(p.ed.titre)}</a>` +
      `<span class="meta">${esc(p.ed.serie)}${num} · ${esc(p.ed.version)} · ${esc(p.lib)}</span>` +
      `<span class="meta pp-eco">au lieu de ${eur(p.pub)} · ${eur(eco)} d'économie</span>` +
      `<span class="meta pp-source">Source : ${source}</span>` + lotHtml(p) + (p.partie ? '<span class="meta pp-plusvue">Plus vue au dernier relevé : peut-être vendue</span>' : '') +
      (reperee(p) ? `<span class="meta pp-reperee">${esc(reperee(p))}</span>` : '') +
      (solide ? '' : `<span class="meta pp-raison">${p.raisons.map(esc).join(' · ')}</span>`) + panneauCorrection(p) + `</span>` +
      `<a class="pp-ouvrir" href="${esc(p.lien)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir l'annonce${lieu} (nouvel onglet) : ${esc(p.titre)}">Ouvrir l'annonce ↗</a>` +
      (estNiveau3() ? `<button type="button" class="bouton-lien pp-offrir" data-offrir="${esc(p.ed.id)}|${esc(p.cle)}|${esc(p.lien)}">Offrir</button>` : '') + `</article>`;
  }
  // Retour de la fiche : la carte consultée revient à la même hauteur d'écran, même si la page finit de se charger ensuite
  const cleCarte = (c) => [...c.querySelectorAll('a.ouvrir, a.couv, a.rc-fiche, a[target="_blank"]')].map((a) => a.getAttribute('href')).join('|');
  const reperCarte = (e) => { const c = e.target.closest('article'); return c ? { cle: cleCarte(c), haut: c.getBoundingClientRect().top } : null; };
  const revenirA = (liste, o) => {
    const placer = () => {
      const c = o.carte && [...liste.querySelectorAll('article')].find((x) => cleCarte(x) === o.carte.cle);
      window.scrollTo({ top: c ? window.scrollY + c.getBoundingClientRect().top - o.carte.haut : o.y, behavior: 'instant' });
    };
    const suivi = new ResizeObserver(placer), gestes = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const arreter = () => { suivi.disconnect(); gestes.forEach((g) => window.removeEventListener(g, arreter)); };
    gestes.forEach((g) => window.addEventListener(g, arreter, { passive: true }));          // le visiteur reprend la main : on ne bouge plus
    requestAnimationFrame(placer); suivi.observe(document.body); setTimeout(arreter, 4000);
  };
  function initPepites() {
    const liste = $('#pp-liste'), etat = $('#pp-etat'), solides = $('#pp-solides'), tri = $('#pp-tri'), trouver = $('#pp-trouver');
    if (!liste) return;
    // Retour de la fiche : tri, filtres et position sont gardés au clic, puis remis à la réouverture de la page
    let etatARestaurer = null, defilementEnAttente = null;
    try { const o = JSON.parse(sessionStorage.getItem('cdh-butin-etat') || 'null'); if (o && Date.now() - o.t < 2 * 3600 * 1000) etatARestaurer = o; sessionStorage.removeItem('cdh-butin-etat'); } catch (e) { /* sans stockage : retour à la liste de départ */ }
    liste.addEventListener('click', (e) => {
      if (!e.target.closest('a.couv, a.titre, a.ouvrir')) return;
      try {
        sessionStorage.setItem('cdh-butin-etat', JSON.stringify({ t: Date.now(), y: window.scrollY, carte: reperCarte(e), tri: tri.value, sol: solides.checked, tr: trouver.checked }));
        sessionStorage.setItem('cdh-retour-fiche', 'butin.html#pepites');
      } catch (er) { /* tant pis */ }
    });
    try { const m = localStorage.getItem('cdh-butin-tri'); if (m && [...tri.options].some((o) => o.value === m)) tri.value = m; } catch (e) { /* sans stockage : tri par défaut */ }
    const triUrl = new URLSearchParams(location.search).get('tri');
    if (triUrl && [...tri.options].some((o) => o.value === triUrl)) tri.value = triUrl;          // arrivée par « nouvelles annonces au Butin »
    // Les listes arrivent classées « sans point d'abord, puis économie » ; les autres choix reclassent toute la liste (à égalité : l'économie la plus grande d'abord)
    const ordonner = (l, cle) => {
      if (cle === 'solides') return l;
      const eco = (p) => p.pub - p.prix, pct = (p) => 1 - p.prix / p.pub;
      const f = { eco: (a, b) => eco(b) - eco(a), pct: (a, b) => pct(b) - pct(a), prix: (a, b) => a.prix - b.prix,
        date: (a, b) => (b.premiere || '').localeCompare(a.premiere || '') || pct(b) - pct(a), titre: (a, b) => a.ed.titre.localeCompare(b.ed.titre, 'fr') }[cle];
      return [...l].sort((a, b) => f(a, b) || eco(b) - eco(a));
    };
    tri.addEventListener('change', () => { try { localStorage.setItem('cdh-butin-tri', tri.value); } catch (e) { /* tant pis */ } dessinerPepites(); });
    // Annonces captées par jour : colonnes empilées + tableau
    const SOURCES_CAPT = [['ebay', 'eBay'], ['leboncoin', 'Leboncoin'], ['vinted', 'Vinted'], ['librairie', 'Librairies'], ...Object.entries(REVENDEURS)];
    const jourCourtCapt = (cle) => new Date(cle + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' });
    const JOURS_ECARTES_CAPT = ['2026-11-14'];          // comptage anormal : écarté des graphiques et des moyennes
    function svgCaptures(jours, depuis, largeur) {
      const H = 190, g = 8, b = 26, h = H - 20 - b, n = jours.length, pas = (largeur - 2 * g) / n;
      const max = Math.max(10, ...jours.map((j) => Math.max(...SOURCES_CAPT.map(([src]) => j.v[src] || 0))));
      const px = (k) => g + k * pas + pas / 2, y = (v) => 14 + h - (v / max) * h;
      const saut = n <= 8 ? 1 : largeur < 420 ? 4 : 2;
      let lignes = '', points = '', zones = '', etiquettes = '';
      SOURCES_CAPT.forEach(([src]) => {
        for (let k = 1; k < n; k += 1) {
          const estime = depuis && jours[k].cle < depuis;
          lignes += `<line x1="${px(k - 1)}" y1="${y(jours[k - 1].v[src] || 0)}" x2="${px(k)}" y2="${y(jours[k].v[src] || 0)}" class="cp-ligne cp-${src}${estime ? ' cp-estime' : ''}${jours[k].enCours ? ' cp-encours' : ''}"/>`;
        }
        jours.forEach((j, k) => { if (!(depuis && j.cle < depuis)) points += `<circle cx="${px(k)}" cy="${y(j.v[src] || 0)}" r="3" class="cp-pt cp-${src}${j.enCours ? ' cp-encours' : ''}"/>`; });
      });
      jours.forEach((j, k) => {
        const total = SOURCES_CAPT.reduce((t, [src]) => t + (j.v[src] || 0), 0);
        const detail = SOURCES_CAPT.map(([src, nom]) => `${nom} : ${j.v[src] || 0}`).join(', ');
        if ((n - 1 - k) % saut === 0) etiquettes += `<text x="${px(k)}" y="${H - 8}" class="cp-axe" text-anchor="middle">${jourCourtCapt(j.cle)}</text>`;
        zones += `<g class="cp-col" tabindex="0" data-i="${k}" role="img" aria-label="${esc(jourCourtCapt(j.cle))}${j.enCours ? ' (en cours)' : ''} : ${total} annonces (${esc(detail)})"><rect x="${g + k * pas}" y="0" width="${pas}" height="${H - b}" class="cp-zone"/><line x1="${px(k)}" x2="${px(k)}" y1="6" y2="${y(0)}" class="cp-guide"/></g>`;
      });
      const base = `<line x1="${g}" x2="${largeur - g}" y1="${y(0)}" y2="${y(0)}" class="cp-grille"/>`;
      return `<svg class="cp-svg" viewBox="0 0 ${largeur} ${H}" width="100%" role="group" aria-label="Annonces captées par jour et par plateforme, ${n} derniers jours">${base}${lignes}${points}${zones}${etiquettes}</svg>`;
    }
    // Total des annonces nouvelles par jour : une courbe, un point par jour, la valeur au-dessus quand la place le permet
    function svgTotal(jours, depuis, largeur) {
      // Échelle à gauche : le minimum et le maximum de la période, avec repères horizontaux
      const H = 130, gauche = 34, g = 8, b = 22, h = H - b - 16, n = jours.length, pas = (largeur - gauche - g) / n;
      const tot = jours.map((j) => SOURCES_CAPT.reduce((t, [src]) => t + (j.v[src] || 0), 0));
      const min = Math.min(...tot), max = Math.max(...tot, min + 1), saut = n <= 8 ? 1 : largeur < 420 ? 4 : 2;
      const px = (k) => gauche + k * pas + pas / 2, y = (v) => 16 + h - ((v - min) / (max - min)) * h;
      let svg = [min, max].map((v) => `<line x1="${gauche}" x2="${largeur - g}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="cp-grille"/><text x="${gauche - 5}" y="${(y(v) + 4).toFixed(1)}" class="cp-axe cp-echelle" text-anchor="end">${v}</text>`).join('');
      const pts = jours.map((j, k) => [px(k), y(tot[k])]), bas = 16 + h, haut = 16;
      const borne = (v) => Math.min(bas, Math.max(haut, v));
      const tangente = (k) => { const avant = pts[Math.max(k - 1, 0)], apres = pts[Math.min(k + 1, n - 1)]; return [(apres[0] - avant[0]) / 6, (apres[1] - avant[1]) / 6]; };
      for (let k = 1; k < n; k += 1) {
        const a = pts[k - 1], bb = pts[k], ta = tangente(k - 1), tb = tangente(k);
        const c1 = [a[0] + ta[0], borne(a[1] + ta[1])], c2 = [bb[0] - tb[0], borne(bb[1] - tb[1])];
        const estime = depuis && jours[k].cle < depuis;
        svg += `<path d="M${a[0].toFixed(1)},${a[1].toFixed(1)} C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${bb[0].toFixed(1)},${bb[1].toFixed(1)}" class="cp-total${estime ? ' cp-estime' : ''}${jours[k].enCours ? ' cp-encours' : ''}"/>`;
      }
      jours.forEach((j, k) => {
        const estime = depuis && j.cle < depuis;
        if (!estime) svg += `<circle cx="${px(k)}" cy="${y(tot[k])}" r="3" class="cp-total-pt${j.enCours ? ' cp-encours' : ''}"/>`;
        if (pas >= 20 && !estime) svg += `<text x="${px(k)}" y="${y(tot[k]) - 7}" class="cp-val" text-anchor="middle">${tot[k]}</text>`;
        if ((n - 1 - k) % saut === 0) svg += `<text x="${px(k)}" y="${H - 6}" class="cp-axe" text-anchor="middle">${jourCourtCapt(j.cle)}</text>`;
      });
      return `<svg class="cp-svg" viewBox="0 0 ${largeur} ${H}" width="100%" role="img" aria-label="Total des annonces nouvelles par jour, ${n} derniers jours, de ${min} à ${max}">${svg}</svg>`;
    }
    // Heure par heure (axe x = heure de Paris) : aujourd'hui, hier, et la moyenne des autres jours gardés
    const heureParis = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Paris' });
    const jourParis = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
    const MOYENNE_JOURS_H = 3 * 86400000, SEMAINES_H = 3;          // la « moyenne » porte sur les 3 derniers jours ; « le même jour de la semaine », sur les 3 dernières semaines
    function courbesHoraires(heures, maintenant) {
      const par = {}, parRecent = {}, cles = Object.keys(heures || {}).map((k) => Date.parse(k + ':00:00Z')).filter((t) => !Number.isNaN(t));
      const fin = cles.length ? Math.max(...cles) : maintenant;
      Object.entries(heures || {}).forEach(([cle, n]) => {
        const t = Date.parse(cle + ':00:00Z'); if (Number.isNaN(t)) return;
        const j = jourParis(t), h = Number(heureParis.format(t));
        if (JOURS_ECARTES_CAPT.includes(j)) return;
        [[par, true], [parRecent, t >= fin - MOYENNE_JOURS_H]].forEach(([cible, garde]) => { if (!garde) return; (cible[j] = cible[j] || Array(24).fill(null)); cible[j][h] = (cible[j][h] ?? 0) + n; });
      });
      const aujj = jourParis(maintenant), hier = jourParis(maintenant - 86400000);
      const aujourd = par[aujj] || Array(24).fill(null), veille = par[hier] || Array(24).fill(null);
      const moyenneDe = (liste) => Array.from({ length: 24 }, (_, h) => { const v = liste.map((x) => x[h]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
      const autres = Object.keys(parRecent).filter((j) => j !== aujj).map((j) => parRecent[j]);
      const jourSemaine = (j) => new Date(j + 'T12:00:00Z').getUTCDay();
      const memes = Object.keys(par).filter((j) => j < aujj && jourSemaine(j) === jourSemaine(aujj) && j >= jourParis(maintenant - (SEMAINES_H * 7 + 1) * 86400000)).sort().slice(-SEMAINES_H);
      const nomJour = new Date(aujj + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'long', timeZone: 'UTC' });
      return { aujourd, veille, moyenne: moyenneDe(autres), semaine: moyenneDe(memes.map((j) => par[j])), nbSemaine: memes.length, nomJour, heureCourante: Number(heureParis.format(maintenant)), nbAutres: autres.length };
    }
    // Cumul depuis 5 h : chaque courbe est le total des annonces arrivées depuis 5 h (aujourd'hui jusqu'à l'heure en cours, hier et la moyenne jusqu'à 23 h)
    const DEBUT_H = 5;
    function cumulHoraire(c) {
      const cumul = (valeurs, jusqu) => { let total = 0, vu = false; return valeurs.slice(DEBUT_H).map((v, k) => { if (k > jusqu) return null; if (v != null) { total += v; vu = true; } return vu ? total : null; }); };
      const n = 24 - DEBUT_H, courante = Math.min(Math.max(c.heureCourante - DEBUT_H, -1), n - 1);
      return { aujourd: cumul(c.aujourd, courante), veille: cumul(c.veille, n - 1), moyenne: cumul(c.moyenne, n - 1), semaine: c.nbSemaine ? cumul(c.semaine, n - 1) : null, courante, brut: { a: c.aujourd.slice(DEBUT_H), v: c.veille.slice(DEBUT_H), m: c.moyenne.slice(DEBUT_H) } };
    }
    // La comparaison à l'heure en cours : ce que dit le graphique d'un coup d'œil
    const libelleSemaine = (c) => (c.nbSemaine > 1 ? `moyenne des ${c.nbSemaine} derniers ${c.nomJour}s` : `dernier ${c.nomJour}`);
    function texteHoraire(c) {
      const x = cumulHoraire(c), k = x.courante;
      if (k < 0 || x.aujourd[k] == null) return 'Touchez un point pour voir les chiffres de l\'heure.';
      const m = x.moyenne[k], sem = x.semaine ? ` · ${libelleSemaine(c)} : ${x.semaine[k] == null ? '–' : Math.round(x.semaine[k])}` : '';
      return `À ${k + DEBUT_H} h : ${x.aujourd[k]} annonce${x.aujourd[k] > 1 ? 's' : ''} depuis 5 h aujourd'hui · hier à la même heure : ${x.veille[k] ?? '–'} · moyenne : ${m == null ? '–' : Math.round(m)}${sem}. Touchez un point pour une autre heure.`;
    }
    function svgHoraire(c, largeur) {
      // Axe de 5 h à 23 h : la nuit, le bot ne tourne pas. Échelle à gauche, repères horizontaux.
      const debut = DEBUT_H, n = 24 - debut, H = 150, gauche = 34, g = 8, b = 22, h = H - b - 16, pas = (largeur - gauche - g) / n;
      const px = (k) => gauche + k * pas + pas / 2;
      const { aujourd, veille, moyenne, semaine, courante, brut } = cumulHoraire(c);
      const toutes = [...aujourd, ...veille, ...moyenne, ...(semaine || [])].filter((v) => v != null);
      const max = Math.max(10, ...toutes), y = (v) => 16 + h - (v / max) * h;
      const ligne = (valeurs, cls) => {
        const pts = valeurs.map((v, k) => (v == null ? null : `${px(k).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean);
        return pts.length > 1 ? `<polyline points="${pts.join(' ')}" class="${cls}"/>` : '';
      };
      const echelle = [0, Math.round(max / 2), Math.round(max)];
      let svg = echelle.map((v) => `<line x1="${gauche}" x2="${largeur - g}" y1="${y(v)}" y2="${y(v)}" class="cp-grille"/><text x="${gauche - 5}" y="${y(v) + 4}" class="cp-axe cp-echelle" text-anchor="end">${v}</text>`).join('');
      svg += ligne(moyenne, 'cp-h cp-h-moy');
      if (semaine) svg += ligne(semaine, 'cp-h cp-h-sem');
      svg += ligne(veille, 'cp-h cp-h-veille');
      svg += ligne(aujourd, 'cp-h cp-h-jour');
      if (courante >= 0) {          // l'heure en cours : un point sur chacune des trois courbes, pour comparer à la même heure
        [[moyenne, 'cp-h-pt cp-h-pt-moy'], ...(semaine ? [[semaine, 'cp-h-pt cp-h-pt-sem']] : []), [veille, 'cp-h-pt cp-h-pt-veille'], [aujourd, 'cp-h-pt']].forEach(([serie, cls]) => { if (serie[courante] != null) svg += `<circle cx="${px(courante)}" cy="${y(serie[courante])}" r="3.5" class="${cls}"/>`; });
      }
      // Zones cliquables : chaque heure donne les chiffres sous le graphique
      for (let k = 0; k < n; k += 1) {
        const a = aujourd[k], v = veille[k], m = moyenne[k], sm = semaine ? semaine[k] : null, ref = a ?? v ?? m ?? sm;
        if (ref == null) continue;
        const dont = brut.a[k] != null && a != null ? ` (dont ${brut.a[k]} à cette heure)` : '';
        const txt = `À ${k + debut} h, depuis 5 h : aujourd'hui ${a ?? '–'}${dont} · hier ${v ?? '–'} · moyenne ${m == null ? '–' : Math.round(m)}${semaine ? ` · ${libelleSemaine(c)} ${sm == null ? '–' : Math.round(sm)}` : ''}`;
        svg += `<circle cx="${px(k)}" cy="${y(ref)}" r="10" class="cp-h-hit" data-txt="${esc(txt)}" tabindex="0" role="button" aria-label="${esc(txt)}"/>`;
      }
      for (let k = debut; k < 24; k += 3) svg += `<text x="${px(k - debut)}" y="${H - 6}" class="cp-axe" text-anchor="middle">${k}h</text>`;
      return `<svg class="cp-svg" viewBox="0 0 ${largeur} ${H}" width="100%" role="img" aria-label="Annonces nouvelles cumulées depuis 5 h, de 5 h à 23 h : aujourd'hui, hier, la moyenne des jours précédents${semaine ? ` et la ${libelleSemaine(c)}` : ''}, échelle en nombre d'annonces">${svg}</svg>`;
    }
    const dessinerCaptures = () => {
      const statsZone = document.getElementById('stats-analyse');          // onglet « Marché » : statistiques par plateforme et par tranche de prix
      if (statsZone) statsZone.innerHTML = estNiveau3() ? statsHtml() : '';
      const zones = document.querySelectorAll('.captures-zone');
      const c = BUT && BUT.captures;
      if (!zones.length || !BUT) return;
      if (!estNiveau3()) { zones.forEach((z) => { z.innerHTML = ''; }); return; }
      if (!c || !c.jours) { zones.forEach((z) => { z.innerHTML = '<p class="sous">Pas encore de comptage.</p>'; }); return; }
      const nbSrc = (v) => SOURCES_CAPT.reduce((t, [src]) => t + (v[src] || 0), 0);
      const cleJour = (k) => new Date(Date.now() - k * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
      // Du 25 octobre à hier (15 jours au plus) pour les moyennes ; le jour en cours s'ajoute au graphique et au tableau, sans entrer dans les moyennes
      const DEBUT_CAPT = '2026-10-25';
      const complets = [], ecartes = [];
      for (let k = 15; k >= 1; k -= 1) {
        const cle = cleJour(k);
        if (cle < DEBUT_CAPT) continue;
        (JOURS_ECARTES_CAPT.includes(cle) ? ecartes : complets).push({ cle, v: c.jours[cle] || {} });          // un jour écarté reste dans le tableau, hors graphiques et moyennes
      }
      const aujourdhui = c.jours[cleJour(0)] ? { cle: cleJour(0), v: c.jours[cleJour(0)], enCours: true } : null;          // sans comptage du jour : pas de point inventé
      const jours = aujourdhui ? complets.concat(aujourdhui) : complets, m = complets.length, moitie = Math.min(7, Math.floor(m / 2)), tendanceOk = m >= 6;
      const recents = complets.slice(m - moitie), avant = complets.slice(m - 2 * moitie, m - moitie);
      const somme = (liste, src) => liste.reduce((t, j) => t + (src ? (j.v[src] || 0) : nbSrc(j.v)), 0);
      const moy = (liste, src) => somme(liste, src) / liste.length;
      const fmt1 = (x) => (x >= 10 ? String(Math.round(x)) : x.toFixed(1).replace('.', ','));
      const evolution = (src) => { if (!tendanceOk) return null; const a = moy(recents, src), b = moy(avant, src); return b > 0 ? (a - b) / b : null; };
      const texteEvol = (p) => (p == null ? '–' : `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(Math.round(p * 100))} %`);
      const verdictEvol = (p) => (p == null ? `disponible dans ${Math.max(6 - m, 1)} jour${6 - m > 1 ? 's' : ''}` : p >= 0.1 ? 'le marché accélère' : p <= -0.1 ? 'le marché ralentit' : 'le marché est stable');
      const pTotal = tendanceOk ? evolution(null) : null;
      // Source comptée seulement depuis un jour : la légende l'écrit, pour qu'un 0 ne paraisse pas une erreur
      const debutSource = (src) => {
        const premier = Object.keys(c.jours).filter((d) => (c.jours[d] || {})[src]).sort()[0];
        return premier && complets.length && premier > complets[0].cle ? ` <small class="cp-depuis">depuis le ${esc(jourCourtCapt(premier))}</small>` : '';
      };
      const estimes = c.depuis && jours.some((j) => j.cle < c.depuis);
      const depuis = c.depuis ? new Date(c.depuis + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '';
      const largeur = Math.max(300, Math.min(760, (document.documentElement.clientWidth || 360) - 56));
      const lignes = jours.concat(ecartes.map((j) => ({ ...j, ecarte: true }))).sort((a, b) => b.cle.localeCompare(a.cle)).map((j) => {
        const quand = new Date(j.cle + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'numeric' }).replace('.', '') + (j.enCours ? ' (en cours)' : '') + (j.ecarte ? ' (écarté)' : '');
        const total = nbSrc(j.v);
        return `<tr${j.ecarte ? ' class="cp-ecarte"' : ''}><th scope="row">${esc(quand)}</th>${SOURCES_CAPT.map(([src]) => `<td>${j.v[src] || '–'}</td>`).join('')}<td><b>${total || '–'}</b></td></tr>`;
      }).join('');
      const pied = `<tr><th scope="row">Total ${m} jours</th>${SOURCES_CAPT.map(([src]) => `<td>${somme(complets, src)}</td>`).join('')}<td><b>${somme(complets)}</b></td></tr>`
        + `<tr><th scope="row">Moyenne par jour</th>${SOURCES_CAPT.map(([src]) => `<td>${fmt1(moy(complets, src))}</td>`).join('')}<td><b>${fmt1(moy(complets))}</b></td></tr>`
        + `<tr><th scope="row">Évolution sur ${moitie} jours</th>${SOURCES_CAPT.map(([src]) => `<td>${texteEvol(evolution(src))}</td>`).join('')}<td><b>${texteEvol(pTotal)}</b></td></tr>`;
      const horaires = courbesHoraires(c.heures, Date.now());
      const html = `<section class="captures" aria-label="Annonces captées par jour">
        <p class="cp-bilan"><b>${somme(complets)}</b> annonces en ${m} jours · <b>${fmt1(moy(complets))}</b> par jour en moyenne</p>
        <p class="cp-bilan cp-jour">${aujourdhui ? `Aujourd'hui, à cette heure : <b>${nbSrc(aujourdhui.v)}</b> annonce${nbSrc(aujourdhui.v) > 1 ? 's' : ''}` : `Aujourd'hui : <span class="sous">pas encore compté.</span>`}</p>
        <ul class="cp-legende">${SOURCES_CAPT.map(([src, nom]) => `<li><span class="cp-pastille cp-${src}" aria-hidden="true"></span>${nom} <b>${somme(complets, src)}</b>${debutSource(src)}</li>`).join('')}</ul>
        <p class="cp-tendance">${pTotal == null ? `Tendance : ${verdictEvol(pTotal)}.` : `<b class="${pTotal >= 0.1 ? 'cp-hausse' : pTotal <= -0.1 ? 'cp-baisse' : ''}">${texteEvol(pTotal)}</b> : ${verdictEvol(pTotal)}.`}</p>
        <div class="cp-cadre">${svgCaptures(jours, c.depuis, largeur)}<div class="cp-bulle" hidden></div></div>
        <p class="sous">Nouvelles annonces par jour.${aujourdhui || estimes ? ' Pointillés : jour en cours ou estimé.' : ''}</p>
        <p class="sous cp-titre-total">Cumul depuis 5 h, au fil de la journée (heure de Paris)</p>
        <p class="sous cp-legende-h"><span class="cp-h-l cp-h-jour"></span>aujourd'hui <span class="cp-h-l cp-h-veille"></span>hier <span class="cp-h-l cp-h-moy"></span>moyenne de ${horaires.nbAutres} jour${horaires.nbAutres > 1 ? 's' : ''} précédent${horaires.nbAutres > 1 ? 's' : ''}${horaires.nbSemaine ? ` <span class="cp-h-l cp-h-sem"></span>${esc(libelleSemaine(horaires))}` : ''}</p>
        <div class="cp-cadre">${svgHoraire(horaires, largeur)}</div>
        <p class="cp-info-h" aria-live="polite">${esc(texteHoraire(horaires))}</p>
        <p class="sous cp-titre-total">Total des annonces par jour</p>
        <div class="cp-cadre">${svgTotal(jours, c.depuis, largeur)}</div>
        <details class="captures-acc"><summary>Tableau des chiffres</summary>
          <div class="captures-defile"><table class="captures-table"><caption class="sr-only">Nombre d'annonces nouvelles captées chaque jour, par plateforme</caption>
            <thead><tr><th scope="col">Jour</th>${SOURCES_CAPT.map(([, nom]) => `<th scope="col">${nom}</th>`).join('')}<th scope="col">Total</th></tr></thead><tbody>${lignes}</tbody><tfoot>${pied}</tfoot></table></div></details></section>`;
      zones.forEach((z) => {
        const ouvert = !!(z.querySelector('.captures-acc') || {}).open;
        z.innerHTML = html;
        const info = z.querySelector('.cp-info-h');
        z.querySelectorAll('.cp-h-hit').forEach((pt) => {
          const montre = () => { if (info) info.textContent = pt.dataset.txt; };
          pt.addEventListener('click', montre);
          pt.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); montre(); } });
        });
        if (ouvert) z.querySelector('.captures-acc').open = true;
        const cadre = z.querySelector('.cp-cadre'), bulle = z.querySelector('.cp-bulle');
        const montrer = (col) => {
          const k = Number(col.dataset.i), j = jours[k];
          bulle.innerHTML = `<b>${esc(j.enCours ? "Aujourd'hui (en cours)" : jourCourtCapt(j.cle))} · ${nbSrc(j.v)}</b>${SOURCES_CAPT.map(([src, nom]) => `<span><i class="cp-pastille cp-${src}"></i>${nom} ${j.v[src] || 0}</span>`).join('')}`;
          bulle.hidden = false;
          const r = col.getBoundingClientRect(), rc = cadre.getBoundingClientRect();
          bulle.style.left = `${Math.min(Math.max(r.left - rc.left + r.width / 2 - bulle.offsetWidth / 2, 0), rc.width - bulle.offsetWidth)}px`;
        };
        z.querySelectorAll('.cp-col').forEach((col) => {
          col.addEventListener('mouseenter', () => montrer(col));
          col.addEventListener('focus', () => montrer(col));
          col.addEventListener('click', () => montrer(col));
          col.addEventListener('mouseleave', () => { bulle.hidden = true; });
          col.addEventListener('blur', () => { bulle.hidden = true; });
        });
      });
    };
    redessinerCapt = dessinerCaptures;
    let largeurCapt = 0;
    window.addEventListener('resize', () => { const l = document.documentElement.clientWidth; if (Math.abs(l - largeurCapt) > 40) { largeurCapt = l; dessinerCaptures(); } });
    dessinerPepites = () => {
      dessinerCaptures();
      if (!BUT) { etat.textContent = butChargees ? "Pas encore d'annonces enregistrées : elles apparaîtront après le prochain relevé des prix." : 'Chargement…'; liste.innerHTML = ''; return; }
      if (etatARestaurer) {
        const o = etatARestaurer; etatARestaurer = null;
        if ([...tri.options].some((x) => x.value === o.tri)) tri.value = o.tri;
        solides.checked = !!o.sol; trouver.checked = !!o.tr; defilementEnAttente = o;
      }
      const brutes = pepites(), groupes = new Map(); brutes.forEach((p) => { const k = p.ed.isbn + '|' + p.cle; if (!groupes.has(k)) groupes.set(k, []); groupes.get(k).push(p.prix); });
      const sw = souhaits(), avecTrouver = (l) => l.map((p) => Object.assign(p, { trouver: !!sw[p.ed.id] })).filter((p) => !trouver.checked || p.trouver), toutes = avecTrouver(brutes);
      // Solides d'abord, puis à vérifier, chacun trié par économie ; une annonce vendue garde sa place
      const rang = (p) => (p.raisons.length ? 1 : 0), affichees = toutes.concat(sansVendus ? [] : avecTrouver(pepites(true))).filter((p) => !solides.checked || !p.raisons.length);
      const vues = ordonner(affichees.sort((x, y) => rang(x) - rang(y) || (y.pub - y.prix) - (x.pub - x.prix)), tri.value);
      etat.textContent = `${toutes.length} bonne${toutes.length > 1 ? 's' : ''} affaire${toutes.length > 1 ? 's' : ''} · mis à jour le ${jour(BUT.date)}`;
      try { localStorage.setItem('cdh-butin-vu', String(Date.now())); } catch (e) { /* tant pis */ }          // les nouveautés comptées sur l'accueil repartent de zéro
      liste.innerHTML = vues.length ? (carteButin ? '<div class="rayon an-rayon">' + vues.map((p) => carteButin(p, groupes.get(p.ed.isbn + '|' + p.cle))).join('') + '</div>' : '<div class="rayon pp-rayon">' + vues.map(cartePepite).join('') + '</div>') : '<p>Aucune bonne affaire pour ce filtre.</p>';
      const pane = document.getElementById('pane-pepites');
      if (defilementEnAttente != null && pane && !pane.hidden) { const o = defilementEnAttente; defilementEnAttente = null; revenirA(liste, o); }
    };
    // Pépite du jour : le Zagor choisit l'annonce offerte aux Héros (fichier public écrit par le service technique)
    liste.addEventListener('click', (e) => {
      const b = e.target.closest('[data-offrir]'); if (!b) return;
      // Le retour s'affiche sur la carte elle-même : la ligne d'état est en haut de la liste, hors de vue
      const dire = (texte) => { let r = b.parentElement.querySelector('.pp-retour'); if (!r) { r = document.createElement('p'); r.className = 'sous pp-retour'; r.setAttribute('role', 'status'); b.insertAdjacentElement('afterend', r); } r.textContent = texte; };
      const [id, cle, lien] = b.dataset.offrir.split('|'), p = pepites().find((x) => x.ed.id === id && x.cle === cle && x.lien === lien);
      if (!p) return dire('Annonce introuvable : rechargez la page.');
      if (!window.Relais) return dire("Échec : le service technique n'est pas chargé. Rechargez la page.");
      b.disabled = true; dire('Envoi de la pépite du jour…');
      const pct = p.livre < p.pub ? Math.round((1 - p.livre / p.pub) * 100) : null, ABR = { convenable: 'C', bon: 'BE', tres_bon: 'TBE' };
      window.Relais.appeler('pepite_offrir', { isbn13: p.ed.isbn, prix: p.livre, pub: p.pub, pct, etat: ABR[p.cle], origine: p.origine === 'leboncoin' ? 'leboncoin' : p.origine === 'vinted' ? 'vinted' : (p.origine === 'librairie' || REVENDEURS[p.origine]) ? 'librairie' : p.origine === 'titre' ? 'titre' : p.origine === 'isbn' ? 'isbn' : 'ebay', lien: p.lien, solide: !p.raisons.length })
        .then((r) => { dire(r && r.ok ? `✓ Offerte aux Héros aujourd'hui (visible d'ici quelques minutes).` : `Échec : ${(r && r.erreur) || 'réponse inattendue'}.`); })
        .catch(() => { dire('Échec : service injoignable. Vérifiez la connexion, puis réessayez.'); }).then(() => { b.disabled = false; });
    });
    solides.addEventListener('change', dessinerPepites);
    trouver.addEventListener('change', dessinerPepites);
    document.addEventListener('cdh-pane', (e) => { if (e.detail === 'pepites' && estNiveau2()) chargerButin().then(() => dessinerPepites()); });
    dessinerPepites();
  }

  let ouvrirOnglet = () => {}, restaurerOnglet = () => {};
  // Onglet « Annonces reçues » (niveau 3 seul, page Butin) : toutes les annonces des derniers relevés, la plus récemment vue en premier
  let dessinerRecues = () => {};
  function initRecues() {
    const rechercheRc = $('#rc-q');
    let minuteRc = 0; const planifierRc = () => { clearTimeout(minuteRc); minuteRc = setTimeout(() => { limite = 60; dessinerRecues(); }, 150); };          // la frappe ne redessine qu'une fois la saisie posée
    if (rechercheRc) rechercheRc.addEventListener('input', planifierRc);
    const liste = $('#rc-liste'), etat = $('#rc-etat'), source = $('#rc-source'), enligne = $('#rc-enligne'), verdict = $('#rc-verdict'), trouverRc = $('#rc-trouver'), sansRc = $('#rc-sans'), triRc = $('#rc-tri');
    if (!liste) return;
    let limite = 60;
    const pepRc = $('#rc-pep'), bonRc = $('#rc-bon'), serieRc = $('#rc-serie'), editionRc = $('#rc-edition'), editeurRc = $('#rc-editeur'), etatfRc = $('#rc-etatf'), pminRc = $('#rc-pmin'), verifRc = $('#rc-verif'), aberrRc = $('#rc-aberr'), pmaxRc = $('#rc-pmax'), effacerRc = $('#rc-effacer'), nbPlus = $('#rc-nb-filtres');
    // Retour de la fiche : filtres, tri, longueur de liste et position sont gardés au clic, puis remis à la réouverture de la page
    const CTRL_RC = ['rc-q', 'rc-tri', 'rc-source', 'rc-verdict', 'rc-serie', 'rc-edition', 'rc-editeur', 'rc-etatf', 'rc-temp', 'rc-pmin', 'rc-pmax'], CASES_RC = ['rc-trouver', 'rc-pep', 'rc-bon', 'rc-sans', 'rc-verif', 'rc-enligne', 'rc-aberr'];
    let etatARestaurer = null, defilementEnAttente = null;
    try { const o = JSON.parse(sessionStorage.getItem('cdh-annonces-etat') || 'null'); if (o && Date.now() - o.t < 2 * 3600 * 1000) etatARestaurer = o; sessionStorage.removeItem('cdh-annonces-etat'); } catch (e) { /* sans stockage : retour à la liste de départ */ }
    const sauverEtatRc = (ev) => {
      try {
        const o = { t: Date.now(), y: window.scrollY, carte: reperCarte(ev), lim: limite, per: periode, pre: presetActif, preTxt: txtPreset ? txtPreset.textContent : '', v: {}, c: {} };
        CTRL_RC.forEach((i) => { const e = document.getElementById(i); if (e) o.v[i] = e.value; });
        CASES_RC.forEach((i) => { const e = document.getElementById(i); if (e) o.c[i] = e.checked; });
        sessionStorage.setItem('cdh-annonces-etat', JSON.stringify(o)); sessionStorage.setItem('cdh-retour-fiche', 'butin.html#recues');
      } catch (e) { /* tant pis */ }
    };
    liste.addEventListener('click', (e) => { if (e.target.closest('a.ouvrir, a.rc-fiche')) sauverEtatRc(e); });
    const appliquerDefilement = () => {
      const pane = document.getElementById('pane-recues');
      if (defilementEnAttente == null || !pane || pane.hidden) return;
      const o = defilementEnAttente; defilementEnAttente = null;
      revenirA(liste, o);
    };
    const boutonsQuand = [...document.querySelectorAll('#rc-quand [data-quand]')], boutonsVue = [...document.querySelectorAll('#rc-vue [data-vue]')];
    let modeVue = 'grille', periode = 'tout';
    if (window.matchMedia('(max-width: 1000px)').matches) document.querySelectorAll('.rc-acc').forEach((d) => { d.open = false; });          // repliés sur téléphone, colonne ouverte sur ordinateur
    boutonsQuand.forEach((b) => b.addEventListener('click', () => { periode = b.dataset.quand; boutonsQuand.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); limite = 60; dessinerRecues(); }));
    try { const m = localStorage.getItem('cdh-annonces-vue'); if (m === 'liste' || m === 'grille') modeVue = m; } catch (e) { /* sans stockage : jaquettes */ }
    boutonsVue.forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.vue === modeVue)); b.addEventListener('click', () => { modeVue = b.dataset.vue; boutonsVue.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); try { localStorage.setItem('cdh-annonces-vue', modeVue); } catch (e) { /* tant pis */ } limite = 60; dessinerRecues(); }); });
    const famille = (o) => (o === 'leboncoin' ? 'leboncoin' : o === 'vinted' ? 'vinted' : o === 'librairie' ? 'librairie' : REVENDEURS[o] ? o : 'ebay');
    const NOM = { ebay: 'eBay', leboncoin: 'Leboncoin', vinted: 'Vinted', librairie: 'Librairie', ...REVENDEURS };
    // Position du prix de l'annonce par rapport au prix actuel du site (même état) : mêmes mots que le bot Leboncoin.
    // Pépite : la moitié du prix du site ou moins (règle du Butin) ; dans les prix : à 10 % près ; très cher : plus de 1,5 fois le prix du site.
    const VERDICTS = { super: ['🔥 Super pépite', 'rc-v-super'], pepite: ['Pépite', 'rc-v-pepite'], dessous: ['Pas cher', 'rc-v-dessous'], dans: ['Dans les prix', 'rc-v-dans'], dessus: ['Trop cher', 'rc-v-dessus'], cher: ['Très cher', 'rc-v-cher'] };
    const verdictDe = window.verdictPrix;
    // La pastille du verdict ouvre le radar de l'annonce : un seul déclencheur par carte, rien de plus à l'écran
    const pastilleVerdict = (v, libelle, cleRadar) => (cleRadar
      ? `<button type="button" class="rc-pastille ${VERDICTS[v][1]} rc-pastille-radar" data-radar="${esc(cleRadar)}" aria-haspopup="dialog" aria-label="${esc(libelle)} : voir l'analyse et les annonces de ce livre">${libelle} ›</button>`
      : `<span class="rc-pastille ${VERDICTS[v][1]}">${libelle}</span>`);
    const comparaison = (prix, pub, v, lot, cleRadar) => {
      if (pub == null) return '<span class="rc-vs">pas de prix sur le site</span>';
      const ecart = Math.round((prix / pub - 1) * 100);
      // Le moins cher / le plus cher du même livre et du même état, quand il y a plusieurs annonces (sinon le verdict habituel)
      const extremeBas = lot && prix === lot.min && v === 'dessous', extremeHaut = lot && prix === lot.max && (v === 'dessus' || v === 'cher');
      const libelle = extremeBas ? 'Le moins cher' : extremeHaut ? 'Le plus cher' : VERDICTS[v][0];
      return `${pastilleVerdict(v, libelle, cleRadar)}<span class="rc-vs">site ${eur(pub)} · ${ecart > 0 ? '+' : ecart < 0 ? '−' : ''}${Math.abs(ecart)} %</span>`;
    };
    // Thermomètre : le rond est l'annonce, entre le moins cher et le plus cher du même livre et du même état ; le trait est le prix du site (même état).
    // L'échelle s'élargit au prix du site, pour que le trait reste dans la barre. Mêmes seuils que « Dans les prix » (10 % autour du prix du site).
    const thermometre = (a) => {
      if (!a.lot) return '';
      const site = a.pub != null;
      const bas = site ? Math.min(a.lot.min, a.pub) : a.lot.min, haut = site ? Math.max(a.lot.max, a.pub) : a.lot.max;
      const place = (x) => (haut > bas ? (x - bas) / (haut - bas) : 0);
      const rang = a.lot.max > a.lot.min ? (a.prix - a.lot.min) / (a.lot.max - a.lot.min) : 0;
      const extreme = rang <= 0.1 || rang >= 0.9;
      const cat = rang <= 0.1 ? 'Le moins cher' : rang >= 0.9 ? 'Le plus cher' : !site ? '' : a.prix < 0.9 * a.pub ? 'Sous le prix du site' : a.prix <= 1.1 * a.pub ? 'Au prix du site' : 'Au-dessus du prix du site';
      const txt = `${cat ? cat + ' : ' : ''}annonces de ${eur(a.lot.min)} à ${eur(a.lot.max)}, médiane ${eur(a.lot.med)}${site ? `. Le trait marque le prix du site, ${eur(a.pub)}` : ''}`;
      return `<span class="rc-therm" role="img" aria-label="${esc(txt)}" title="${esc(txt)}"><span class="rc-therm-piste">${site ? `<span class="rc-therm-rep" style="left:${(place(a.pub) * 100).toFixed(1)}%"></span>` : ''}<span class="rc-therm-pt" style="left:${(place(a.prix) * 100).toFixed(1)}%"></span></span>${extreme || !cat ? '' : `<span class="rc-therm-txt">${cat}</span>`}</span>`;
    };
    const exclueHtml = '<span class="an-exclu" title="Prix à 2 fois le très bon état ou plus : annonce affichée, mais écartée du calcul de la cote.">Exclue du pricing</span>';
    // Écart au prix du site : rouge au-dessus, vert en dessous, neutre « Dans les prix »
    const ecartHtml = (a) => {
      const e = Math.round((a.prix / a.pub - 1) * 100);
      return `<b class="an-ecart ${a.v === 'dans' ? '' : e > 0 ? 'an-ecart-plus' : e < 0 ? 'an-ecart-moins' : ''}">${e > 0 ? '+' : e < 0 ? '−' : ''}${Math.abs(e)}\u00a0%</b>`;
    };
    // Barre des prix : un trait par annonce du même livre et du même état, le point doré est celle-ci, le trait clair est le prix du site
    const barrePrix = (a) => {
      const p = a.tous || [a.prix], site = a.pub != null ? a.pub : null;
      const bas = Math.min(...p, site == null ? Infinity : site), haut = Math.max(...p, site == null ? -Infinity : site);
      const pos = (x) => (haut > bas ? ((x - bas) / (haut - bas)) * 100 : 50).toFixed(1);
      const txt = `${p.length} annonce${p.length > 1 ? 's' : ''} de ce livre dans le même état, de ${eur(Math.min(...p))} à ${eur(Math.max(...p))}. Cette annonce : ${eur(a.prix)}.${site != null ? ` Prix du site : ${eur(site)}.` : ''}`;
      return `<div class="an-barre" role="img" aria-label="${esc(txt)}" title="${esc(txt)}"><div class="an-barre-piste">${p.map((x) => `<i class="an-tick" style="left:${pos(x)}%"></i>`).join('')}${site != null ? `<i class="an-reperesite" style="left:${pos(site)}%"></i>` : ''}<i class="an-moi" style="left:${pos(a.prix)}%"></i></div><div class="an-barre-bornes"><span>${eur(bas)}</span><span>${eur(haut)}</span></div></div>`;
    };
    // Fenêtre d'une annonce : son prix comparé à la cote, puis toutes les annonces du livre, de la moins chère à la plus chère
    const RADAR = new Map();
    const cleRadar = (a) => `${a.lien}|${a.ed.isbn}|${a.cle}`;
    const ZONES_RADAR = [['Pépite', 'rd-z1'], ['Pas cher', 'rd-z2'], ['Dans les prix', 'rd-z3'], ['Trop cher', 'rd-z4'], ['Très cher', 'rd-z5']];
    const positionRadar = (r) => (r <= 0.5 ? (r / 0.5) * 20 : r < 0.9 ? 20 + ((r - 0.5) / 0.4) * 20 : r <= 1.1 ? 40 + ((r - 0.9) / 0.2) * 20 : r <= 1.5 ? 60 + ((r - 1.1) / 0.4) * 20 : 80 + Math.min(1, (r - 1.5) / 1.5) * 20);
    const EN_ETAT = { convenable: 'en état convenable', bon: 'en bon état', tres_bon: 'en très bon état' };
    // Annonces d'un livre, tous états, prix croissant. Sorcier : seulement celles du Butin. Vidé à chaque dessin de la page.
    const annLivre = new Map(); let corrLivre = null;
    const oublierLivres = () => { annLivre.clear(); corrLivre = null; };
    const toutConnu = () => !!(ANN && ANN.annonces);
    const annoncesLivre = (ed) => {
      if (annLivre.has(ed.isbn)) return annLivre.get(ed.isbn);
      const src = toutConnu() ? ANN : BUT, par = (src && src.annonces && src.annonces[ed.isbn]) || {}, l = [];
      corrLivre = corrLivre || corrigees();
      ETATS.forEach(([cle]) => (par[cle] || []).forEach(([livre, titre, lien, origine, vue, , nu]) => {
        if (estVendue({ lien, ed }, corrLivre)) return;
        const prix = window.prixNu(livre, nu), pub = (ed.etats[cle] && ed.etats[cle].publie) || null;
        l.push({ prix, livre, nu, titre, lien, cle, pub, v: window.verdictPrix(prix, pub), fam: famille(origine), partie: !enLigne(origine) && !!vue && !!src.date_ebay && vue < src.date_ebay,
          date: (src.publiees && src.publiees[lien]) || (src.premieres && src.premieres[lien]) || vue || '' });
      }));
      l.sort((x, y) => x.prix - y.prix || x.livre - y.livre);
      annLivre.set(ed.isbn, l);
      return l;
    };
    const titreLivre = (n) => (toutConnu() ? (n > 1 ? `Les ${n} annonces` : 'Seule annonce') : n > 1 ? `Les ${n} bonnes affaires` : 'Bonne affaire');
    // Accès à la fenêtre depuis une carte : rien pour un Sorcier quand le Butin n'a que cette annonce
    const boutonLivre = (a, classe) => {
      const n = annoncesLivre(a.ed).length;
      return n > 1 ? `<button type="button" class="${classe} rd-tout" data-radar="${esc(cleRadar(a))}" aria-haspopup="dialog">${titreLivre(n)} ›</button>` : toutConnu() ? `<span class="${classe} rd-seule">Seule annonce</span>` : '';
    };
    const rangAnnonce = (a, l) => {
      if (a.partie || nbLot(a)) return '';
      const memes = l.filter((x) => x.cle === a.cle && !x.partie && !nbLot(x)), n = memes.length, moins = memes.filter((x) => x.prix < a.prix).length, plus = memes.filter((x) => x.prix > a.prix).length;
      if (n < 2) return `Seule annonce en ligne ${EN_ETAT[a.cle]}.`;
      return !moins && plus ? `La moins chère des ${n} annonces ${EN_ETAT[a.cle]}.` : !plus && moins ? `La plus chère des ${n} annonces ${EN_ETAT[a.cle]}.` : !moins ? `Au même prix que les autres annonces ${EN_ETAT[a.cle]}.` : `${moins + 1}e moins chère sur ${n} ${EN_ETAT[a.cle]}.`;
    };
    const ligneLivre = (x, ici) => {
      const [sansPort, livre] = window.prixAnnonce(x.livre, x.nu, eur), e = x.pub ? Math.round((x.prix / x.pub - 1) * 100) : 0;
      return `<tr class="${ici ? 'rd-ici' : ''}${x.partie ? ' rd-partie' : ''}"><td class="ann-annonce">${ici ? '<span class="ann-titre rd-celle">Celle-ci</span>' : ''}<a class="ann-lien-titre" href="${esc(x.lien)}" target="_blank" rel="noopener noreferrer">${esc(x.titre)} ↗<span class="sr-only"> (nouvel onglet)</span></a>${nbLot(x) ? '<span class="ann-titre">prix : la part de ce livre</span>' : ''}${x.partie ? '<span class="ann-titre">plus vue</span>' : ''}</td>
        <td class="ann-etat"><span class="ann-badge ann-badge-${x.cle}">${ABR_ETAT[x.cle]}</span></td><td class="ann-nom">${NOM[x.fam]}</td><td class="ann-date">${x.date ? esc(jourRelatif(x.date)) : '—'}</td>
        <td class="ann-prix">${sansPort}<span class="an-livre">${livre}</span></td>
        <td class="ann-ecart">${x.v ? `<span class="rc-pastille ${VERDICTS[x.v][1]}">${VERDICTS[x.v][0]}</span><span class="ann-site">cote ${eur(x.pub)} · ${e > 0 ? '+' : e < 0 ? '−' : ''}${Math.abs(e)} %</span>` : '<span class="ann-site">pas de cote</span>'}</td></tr>`;
    };
    function ouvrirRadar(a) {
      if (!a) return;
      let dlg = $('#radar-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'radar-dialog'; dlg.className = 'an-dialog'; dlg.setAttribute('aria-labelledby', 'rd-titre');
        dlg.innerHTML = '<div class="an-cadre"><div class="an-tete"><h2 class="rd-titre" id="rd-titre"></h2><button type="button" class="bouton bouton-clair" id="rd-fermer">Fermer</button></div><div id="rd-corps" class="rd-corps"></div></div>';
        document.body.appendChild(dlg);
        dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.id === 'rd-fermer') dlg.close(); });
      }
      oublierLivres();
      const l = annoncesLivre(a.ed), estIci = (x) => x.lien === a.lien && x.cle === a.cle;
      let analyse = '';
      if (a.pub != null) {
        const e = Math.round((a.prix / a.pub - 1) * 100), r = a.prix / a.pub, abs = Math.abs(e);
        const phrase = e > 0 ? `Cette annonce coûte ${abs} % de plus que la cote du livre (${eur(a.prix)} contre ${eur(a.pub)}).`
          : e < 0 ? `Cette annonce coûte ${abs} % de moins que la cote du livre (${eur(a.prix)} contre ${eur(a.pub)}).` : `Cette annonce est au prix de la cote du livre (${eur(a.prix)}).`;
        analyse = `<div class="fp-verdict"><b>${esc(VERDICTS[a.v][0])}</b>${esc(phrase)}</div>
          <div class="rd-zones" role="img" aria-label="${esc(`${VERDICTS[a.v][0]} : ${phrase}`)}">${ZONES_RADAR.map(([, c]) => `<span class="${c}"></span>`).join('')}<i class="fp-tick"></i><i class="fp-rep" style="left:${Math.min(97, Math.max(3, positionRadar(r))).toFixed(1)}%"></i></div>
          <div class="rd-noms">${ZONES_RADAR.map(([nom]) => `<span>${nom}</span>`).join('')}</div>`;
      }
      const notes = [];
      if (a.points && a.points.length) notes.push(`À vérifier : ${a.points.join(' ; ')}.`);
      if (a.prix <= 2) notes.push('2 € ou moins, sans le port : toujours une pépite, quelle que soit la cote.');
      if (a.partie) notes.push("Plus vue au dernier relevé : elle n'est peut-être plus en ligne.");
      if (a.aberrant) notes.push('Prix de 2 fois le très bon état ou plus : annonce écartée du calcul de la cote.');
      const o = (BUT && BUT.offre && BUT.offre[a.ed.isbn]) || null, total = o ? (o.ebay || 0) + (o.lbc || 0) + (o.vin || 0) + (o.lib || 0) + (o.rev || 0) : 0;
      const situation = toutConnu() ? rangAnnonce(a, l) : `${total > l.length ? `${total} annonces en ligne pour ce livre : seules` : 'Seules'} les bonnes affaires sont affichées.`;
      $('#rd-titre').textContent = titreLivre(l.length);
      const dessiner = (toutes) => {
        const vues = toutes ? l : l.slice(0, 10), ici = l.find(estIci);
        if (ici && !vues.includes(ici)) vues.push(ici);
        const reste = l.length - vues.length;
        $('#rd-corps').innerHTML = `<p class="rd-livre"><b>${esc(a.ed.titre)}</b>${a.ed.version ? ` (${esc(a.ed.version)})` : ''} · ${esc(EN_ETAT[a.cle])}</p>${analyse}
          ${situation ? `<p class="rd-rang">${esc(situation)}</p>` : ''}${notes.length ? `<ul class="rd-notes">${notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          <table class="ann-tab rd-tab"><caption class="sr-only">Annonces de ce livre, de la moins chère à la plus chère</caption><thead><tr><th scope="col">Annonce</th><th scope="col">État</th><th scope="col">Site</th><th scope="col">Date</th><th scope="col" class="ann-th-prix">Prix</th><th scope="col">Verdict</th></tr></thead><tbody>${vues.map((x) => ligneLivre(x, estIci(x))).join('')}</tbody></table>
          ${reste > 0 ? `<p class="ann-plus"><button type="button" class="bouton bouton-clair" id="rd-suite">Voir ${reste > 1 ? `les ${reste} autres` : "l'autre"}</button></p>` : ''}`;
        const suite = $('#rd-suite'); if (suite) suite.addEventListener('click', () => dessiner(true));
      };
      dessiner(false);
      dlg.showModal();
    }
    const jourCourt = (iso) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '');
    // Quand l'annonce est apparue : date et heure si l'heure est connue (« 29 oct. · 10:18 »), sinon le jour de la dernière observation
    // Ordres de tri : date et heure d'apparition (à défaut, dernier jour vu), série et numéro, prix, écart au prix du site, origine
    // Date de publication de l'annonce (donnée par le relevé : eBay, Leboncoin, Vinted) ; à défaut, le jour où le site l'a vue pour la première fois (donnée estimée)
    const jourParis = (d) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
    const ecartJours = (iso) => Math.round((Date.parse(jourParis(new Date()) + 'T12:00:00Z') - Date.parse(iso.slice(0, 10) + 'T12:00:00Z')) / 86400000);
    function fraicheurDe(a) {
      if (a.publiee) return { jours: Math.max(0, ecartJours(a.publiee)), estime: false };
      if (a.fam === 'vinted' && a.premiere) { const c = a.premiere; const j = c.length > 10 && !Number.isNaN(Date.parse(c)) ? jourParis(new Date(c)) : c.slice(0, 10); return { jours: Math.max(0, ecartJours(j)), estime: true }; }
      return { jours: null, estime: false };
    }
    const quandCle = (a) => a.qc || (a.qc = (a.publiee || (a.premiere || a.vue || '').slice(0, 10)) + '|' + (a.premiere || ''));          // calculée une fois par annonce : le tri la relit des milliers de fois
    const ageTexte = (a) => {
      if (a.ageJ == null) return 'date inconnue';
      const n = a.ageJ, base = a.ageEstime ? 'trouvée par le site' : 'publiée';
      if (n === 0) return `${base} aujourd'hui`;
      if (n === 1) return `${base} hier`;
      if (n < 60) return `${base} il y a ${n}\u00a0j`;
      return `${base} il y a ${Math.round(n / 30)}\u00a0mois`;
    };
    const ageClasse = (a) => (a.ageJ == null || a.ageEstime ? 'an-age-x' : a.ageJ <= 2 ? 'an-age-vert' : a.ageJ <= 14 ? 'an-age-neutre' : a.ageJ <= 30 ? 'an-age-moyen' : 'an-age-ancien');
    const ageHtml = (a) => `<span class="an-age ${ageClasse(a)}"${a.publiee ? ` title="Publiée le ${esc(new Date(a.publiee + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }))}"` : ''}>${esc(ageTexte(a))}</span>`;
    // Dates de la carte : « Publiée » (jour de mise en ligne) et « Trouvée » (jour et heure où le site l'a repérée)
    const jourRelatif = (iso) => {
      const j = iso.slice(0, 10), n = ecartJours(j);
      if (n <= 0) return "aujourd'hui";
      if (n === 1) return 'hier';
      return new Date(j + 'T12:00:00').toLocaleDateString('fr-FR', Object.assign({ day: 'numeric', month: 'short' }, j.slice(0, 4) === jourParis(new Date()).slice(0, 4) ? {} : { year: '2-digit' }));
    };
    const datesHtml = (a, enLigne) => {
      const hp = a.premiere && a.premiere.length > 10 && !Number.isNaN(Date.parse(a.premiere));
      const vu = a.premiere ? (hp ? jourParis(new Date(a.premiere)) : a.premiere.slice(0, 10)) : '';
      const heure = hp ? ' ' + new Date(a.premiere).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' }) : '';
      const quand = vu ? `${esc(jourRelatif(vu))}${heure}` : '';
      if (!a.publiee) return quand ? `<span class="an-dates${enLigne ? ' an-dates-ligne' : ''}"><span class="an-vu">Vue par le site ${quand}</span></span>` : '';
      const pub = `<span class="an-age ${ageClasse({ ageJ: a.ageJ, ageEstime: false })}">Publiée ${esc(jourRelatif(a.publiee))}</span>`;
      return `<span class="an-dates${enLigne ? ' an-dates-ligne' : ''}">${pub}${quand ? `<span class="an-vu">Trouvée ${quand}</span>` : ''}</span>`;
    };
    // Opportunités d'achat (Zagor, onglet Analyse) : annonces assez sous le prix du site pour être revendues avec une marge, frais déduits.
    // Marge nette = revente (part du prix du site) − frais de vente − prix d'achat livré. Revente sur Leboncoin : pas de frais de vente par défaut.
    const PARAMS_OPP_DEFAUT = { vente: 90, frais: 0 };
    let paramsOpp = { ...PARAMS_OPP_DEFAUT }, dernieresToutes = null, nbOppAffichees = 25, defilementOpp = null;
    try { const o = JSON.parse(localStorage.getItem('cdh-opp-params') || 'null'); if (o && o.vente > 0 && o.vente <= 150 && o.frais >= 0 && o.frais <= 50) paramsOpp = { vente: Number(o.vente), frais: Number(o.frais) }; } catch (e) { /* valeurs par défaut */ }
    try { const o = JSON.parse(sessionStorage.getItem('cdh-opp-etat') || 'null'); if (o && Date.now() - o.t < 2 * 3600 * 1000) { defilementOpp = o.y; nbOppAffichees = o.n || 25; } sessionStorage.removeItem('cdh-opp-etat'); } catch (e) { /* retour au début */ }
    // Fiabilité d'une opportunité : qualité de la donnée ET appui du marché. Une cote bien au-dessus de toutes les annonces, ou des annonces disparues (vendues ?) bien
    // moins chères, rendent la marge douteuse : ce n'est alors pas une affaire, c'est peut-être la cote qui est trop haute.
    const marcheOpp = (a, groupes) => {
      const memes = groupes.get(a.ed.isbn + '|' + a.cle) || [], mediane = (l) => { const t = l.slice().sort((x, y) => x - y), m = t.length >> 1; return t.length ? (t.length % 2 ? t[m] : (t[m - 1] + t[m]) / 2) : null; };
      const enLigne = memes.filter((x) => !x.partie && !x.aberrant), disparues = memes.filter((x) => x.partie && !x.aberrant);
      return { n: enLigne.length, bas: Math.min(...enLigne.map((x) => x.livre)), haut: Math.max(...enLigne.map((x) => x.livre)),
        proches: enLigne.filter((x) => x.lien !== a.lien && x.livre >= 0.7 * a.pub).length, disparues: disparues.map((x) => x.livre), medDisparues: mediane(disparues.map((x) => x.livre)) };
    };
    const fiabiliteOpp = (a, m) => {
      const cote = (a.ed.etats[a.cle] || {}).confiance;
      if (a.points.length) return { niveau: 'faible', raison: a.points.join(', ') };
      if (m.proches === 0) return { niveau: 'faible', raison: `Aucune autre annonce près du prix du site (${eur(a.pub)}) : la cote n'est pas confirmée par le marché.` };
      if (m.medDisparues != null && m.medDisparues < 0.6 * a.pub) return { niveau: 'faible', raison: `Les annonces disparues (vendues ?) étaient à ${eur(m.medDisparues)}, bien sous le prix du site.` };
      if (!['élevée', 'validée', 'moyenne'].includes(cote)) return { niveau: 'faible', raison: 'Cote peu fiable pour cette édition.' };
      return { niveau: ['élevée', 'validée'].includes(cote) && a.ageJ != null && !a.ageEstime && a.ageJ <= 30 ? 'haute' : 'moyenne', raison: '' };
    };
    const LIB_FIAB = { haute: 'Fiabilité haute', moyenne: 'Fiabilité moyenne', faible: 'À vérifier' };
    const POIDS_FIAB = { haute: 1, moyenne: 0.6, faible: 0.25 };
    function dessinerOpp(toutes) {
      const zone = document.getElementById('opp-zone');
      if (!zone || !estNiveau3()) return;
      if (toutes) dernieresToutes = toutes;
      if (!dernieresToutes) return;
      const vente = paramsOpp.vente / 100, frais = paramsOpp.frais;
      const groupes = new Map(); dernieresToutes.forEach((x) => { const k = x.ed.isbn + '|' + x.cle; if (!groupes.has(k)) groupes.set(k, []); groupes.get(k).push(x); });
      const liste = dernieresToutes.filter((a) => a.pub && !a.aberrant && !a.partie && a.fam !== 'librairie' && !/^Lot de /.test(a.titre || ''))
        .map((a) => { const marge = vente * a.pub - frais - a.livre, m = marcheOpp(a, groupes), f = fiabiliteOpp(a, m), fiab = f.niveau; return { a, marge, roi: marge / a.livre, fiab, raison: f.raison, m, score: marge * POIDS_FIAB[fiab] }; })
        .filter((o) => o.marge >= 5 && o.roi >= 0.25).sort((x, y) => y.score - x.score);
      const hautes = liste.filter((o) => o.fiab === 'haute').length;
      const cartes = liste.slice(0, nbOppAffichees).map((o) => {
        const a = o.a, fiche = `etagere.html#fiche=${encodeURIComponent(a.ed.id)}`, n = (a.tous || []).length;
        const num = a.ed.numero && !/^0+$/.test(a.ed.numero) ? ' n° ' + esc(a.ed.numero) : '';
        return `<article class="opp-carte opp-${o.fiab}">
          <div class="opp-tete"><a class="opp-titre" href="${fiche}">${esc(a.ed.titre)}</a><span class="opp-fiab opp-f-${o.fiab}" title="${o.fiab === 'faible' ? esc(o.raison) : o.fiab === 'moyenne' ? 'Cote correcte, mais date de publication inconnue ou ancienne' : 'Cote confirmée par le marché, état précisé, annonce publiée il y a 30 jours ou moins'}">${LIB_FIAB[o.fiab]}</span></div>
          <p class="opp-meta">${esc(a.ed.serie)}${num} · ${esc(a.ed.version)} · ${ABR_ETAT[a.cle]} · ${n} annonce${n > 1 ? 's' : ''} de ce livre dans cet état</p>
          <div class="opp-chiffres"><span>Achat <b>${eur(a.livre)}</b> <small>${esc(NOM[a.fam])}</small></span><span>Prix du site <b>${eur(a.pub)}</b></span><span class="opp-marge">Marge <b>+${eur(o.marge)}</b> <small>(+${Math.round(o.roi * 100)} %)</small></span></div>
          <p class="opp-marche">En ligne : ${o.m.n} annonce${o.m.n > 1 ? 's' : ''}${o.m.n > 1 ? ` de ${eur(o.m.bas)} à ${eur(o.m.haut)}` : ''}${o.m.disparues.length ? ` · disparues (vendues ?) : ${o.m.disparues.slice(0, 4).map((x) => eur(x)).join(', ')}` : ''}</p>
          ${o.raison ? `<p class="opp-raison">${esc(o.raison)}</p>` : ''}
          ${panneauCorrection(a)}
          <p class="opp-bas">${datesHtml(a, true)} · <a class="opp-lien" href="${esc(a.lien)}" target="_blank" rel="noopener noreferrer">Voir l'annonce ↗</a></p>
        </article>`;
      }).join('');
      zone.innerHTML = `<section class="opp" aria-label="Opportunités d'achat">
        <p class="sous">À acheter pour revendre, avec au moins 5 € de marge. Une marge énorme cache souvent une erreur.</p>
        <div class="opp-params"><label>Revente à <input type="number" id="opp-vente" min="10" max="150" step="1" value="${paramsOpp.vente}" inputmode="numeric"> % du prix du site</label><label>Frais de vente <input type="number" id="opp-frais" min="0" max="50" step="0.5" value="${paramsOpp.frais}" inputmode="decimal"> €</label></div>
        <p class="sous opp-bilan"><b>${liste.length}</b> opportunité${liste.length > 1 ? 's' : ''}, dont <b>${hautes}</b> très fiable${hautes > 1 ? 's' : ''}.</p>
        <div class="opp-liste">${cartes || '<p class="sous">Aucune opportunité avec ces hypothèses.</p>'}</div>
        ${liste.length > nbOppAffichees ? '<p><button type="button" class="bouton bouton-clair" id="opp-plus">Afficher plus</button></p>' : ''}
      </section>`;
      const pane = document.getElementById('pane-analyse');
      if (defilementOpp != null && pane && !pane.hidden) { const y = defilementOpp; defilementOpp = null; requestAnimationFrame(() => window.scrollTo(0, y)); setTimeout(() => window.scrollTo(0, y), 400); }
    }
    document.addEventListener('input', (e) => {
      if (e.target.id !== 'opp-vente' && e.target.id !== 'opp-frais') return;
      const v = Number(document.getElementById('opp-vente').value), f = Number(document.getElementById('opp-frais').value);
      if (!(v > 0 && v <= 150 && f >= 0 && f <= 50)) return;
      paramsOpp = { vente: v, frais: f };
      try { localStorage.setItem('cdh-opp-params', JSON.stringify(paramsOpp)); } catch (er) { /* tant pis */ }
      const actif = document.activeElement && document.activeElement.id; nbOppAffichees = 25; dessinerOpp();
      const el = actif && document.getElementById(actif); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (er) { /* type nombre */ } }
    });
    document.addEventListener('click', (e) => {
      if (e.target.id === 'opp-plus') { nbOppAffichees += 25; dessinerOpp(); return; }
      if (e.target.closest('a.opp-titre')) {
        try { sessionStorage.setItem('cdh-opp-etat', JSON.stringify({ t: Date.now(), y: window.scrollY, n: nbOppAffichees })); sessionStorage.setItem('cdh-retour-fiche', 'butin.html#analyse'); } catch (er) { /* tant pis */ }
      }
    });
    const dansPeriode = (a) => {
      if (periode === 'tout') return true;
      if (a.ageJ == null) return false;
      return periode === 'auj' ? a.ageJ === 0 : a.ageJ <= 6;
    };
    const parRecent = (a, b) => quandCle(b).localeCompare(quandCle(a)) || a.prix - b.prix;
    const numeroDe = (a) => parseInt(a.ed.numero, 10) || 0;
    const distance = (a, b) => {          // distance de Levenshtein, pour les fautes de frappe
      let ligne = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 1; i <= a.length; i += 1) {
        const suite = [i];
        for (let j = 1; j <= b.length; j += 1) suite[j] = Math.min(ligne[j] + 1, suite[j - 1] + 1, ligne[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        ligne = suite;
      }
      return ligne[b.length];
    };
    const comparerRc = (mode) => ({
      recent: parRecent,
      ancien: (a, b) => quandCle(a).localeCompare(quandCle(b)) || a.prix - b.prix,
      prixdesc: (a, b) => b.prix - a.prix || parRecent(a, b),
      eco: (a, b) => (b.pub ? b.pub - b.prix : -9999) - (a.pub ? a.pub - a.prix : -9999) || parRecent(a, b),
      editeur: (a, b) => ((INFO_ED[a.ed.id] || {}).editeur || '').localeCompare((INFO_ED[b.ed.id] || {}).editeur || '', 'fr') || parRecent(a, b),
      serie: (a, b) => (a.ed.serie || '').localeCompare(b.ed.serie || '', 'fr') || numeroDe(a) - numeroDe(b) || (a.ed.version || '').localeCompare(b.ed.version || '') || parRecent(a, b),
      prix: (a, b) => a.prix - b.prix || parRecent(a, b),
      ecart: (a, b) => (a.pub ? a.prix / a.pub : 99) - (b.pub ? b.prix / b.pub : 99) || parRecent(a, b),
      origine: (a, b) => a.fam.localeCompare(b.fam) || parRecent(a, b),
    }[mode] || parRecent);
    // La liste complète des annonces n'est reconstruite que si les données changent ; un filtre ne fait que trier et filtrer cette liste
    const reperes = new WeakMap(); let nbReperes = 0, cacheRc = null, dernieresVues = null;
    const reperer = (o) => { if (!o) return 0; if (!reperes.has(o)) reperes.set(o, ++nbReperes); return reperes.get(o); };
    const cleRc = () => { let sw = ''; try { sw = localStorage.getItem('cote-souhaits-v1') || ''; } catch (e) { /* sans stockage */ } return [reperer(ANN), reperer(BUT), reperer(EDITIONS), Object.keys(INFO_ED).length, sw, Object.keys(ventesIci()).join(), jourDe(Date.now())].join('|'); };
    const libelleSuite = (n, total) => `Afficher plus (${n.toLocaleString('fr-FR')} sur ${total.toLocaleString('fr-FR')})`;
    // « Afficher plus » ajoute les cartes suivantes sans redessiner celles déjà à l'écran
    const ajouterPage = () => {
      const d = dernieresVues, grille = liste.firstElementChild; if (!d || !grille) return;
      const debut = limite; limite += 60;
      grille.insertAdjacentHTML('beforeend', d.vues.slice(debut, limite).map(d.carte).join(''));
      const p = liste.querySelector('#rc-plus'); if (!p) return;
      if (limite >= d.vues.length) p.parentElement.remove(); else p.textContent = libelleSuite(limite, d.vues.length);
    };
    const carteGrilleBase = (a, extra, offrir = '') => {
      const corr = panneauCorrection(a, true);
      const info = INFO_ED[a.ed.id] || {}, fiche = `etagere.html#fiche=${encodeURIComponent(a.ed.id)}`;
      const image = info.mini ? `<img src="${esc(info.mini)}" alt="Jaquette de ${esc(a.ed.titre)}" width="320" height="523" loading="lazy" decoding="async">` : `<span class="jaq-vide pp-sans-jaq"><span>${esc(a.ed.titre)}</span></span>`;
      const [sansPort, livre] = window.prixAnnonce(a.livre, a.nu, eur);
      const reserve = a.aberrant ? 'exclue du pricing' : a.butin && (a.points || []).length ? 'à vérifier' : '';
      return `<article class="livre-carte an-fiche${a.vendu ? ' an-vendu' : ''}">
        <a class="ouvrir" href="${fiche}" aria-label="Ouvrir la fiche du livre : ${esc(a.ed.titre)}">
          ${window.bandeSerie(a.ed.serie)}
          <span class="couv">${image}${a.vendu ? '<span class="an-pancarte">Vendu</span>' : ''}${lotBadge(a)}${a.nouveau && !a.vendu ? '<span class="an-new">Nouveau</span>' : ''}${a.trouver ? '<span class="an-trouver" title="À trouver">★</span>' : ''}</span>
          <span class="an-etats" role="img" aria-label="État annoncé : ${esc(a.lib || ABR_ETAT[a.cle])}">${['convenable', 'bon', 'tres_bon'].map((e) => `<span${e === a.cle ? ' class="oui"' : ''}>${ABR_ETAT[e]}</span>`).join('')}</span>
          <span class="infos"><span class="titre">${esc(a.ed.titre)}</span><span class="meta" style="display:block"><span class="ed">${a.ed.version ? `<b class="bv">${esc(a.ed.version)}</b>` : ''}${a.ed.numero && !/^0+$/.test(a.ed.numero) ? `<span>n° ${esc(a.ed.numero)}</span>` : ''}${info.annee ? `<span>${esc(String(info.annee))}</span>` : ''}</span></span></span>
        </a>
        <div class="an-verdict">${a.vendu ? `<span class="rc-vs">${venduLe(a.vendu)}</span>` : a.pub == null ? '<span class="rc-vs">Pas de prix du site</span>' : pastilleVerdict(a.v, VERDICTS[a.v][0], cleRadar(a))}</div>
        <span class="prix">${sansPort}${a.pub != null ? `<small>${ecartHtml(a)}</small>` : ''}<span class="an-livre"><span>${livre}</span>${window.iconeZone(zoneLivre(a.ed))}</span></span>
        <a class="an-lien" href="${esc(a.lien)}" target="_blank" rel="noopener noreferrer">Voir l'annonce ↗<span class="sr-only"> (nouvel onglet) : ${esc(a.ed.titre)}</span></a>
        ${a.vendu ? (toutConnu() ? '<span class="an-lien rd-seule">Plus disponible</span>' : '') : boutonLivre(a, 'an-lien')}
        <details class="an-plus"><summary>Détails${reserve ? ` · ${reserve}` : ''}</summary>
          <div class="an-corps">
            ${a.pub != null ? `<span class="an-site">Prix du site : ${eur(a.pub)}</span>` : ''}
            ${barrePrix(a)}
            <span>${NOM[a.fam]}${a.partie ? ' · plus vue' : ''}</span>
            ${nbLot(a) ? lotHtml(a).replace('meta pp-lot', 'an-meta an-lot-txt') : ''}
            ${a.aberrant ? exclueHtml : ''}
            ${datesHtml(a)}
            ${extra}
          </div>
          ${corr || offrir ? `<div class="an-boutons">${corr ? (a.vendu ? '' : '<button type="button" class="vendu-bouton">Vendu</button>') + '<button type="button" class="corr-bouton" aria-expanded="false">Corriger</button>' : ''}${offrir}</div>` : ''}
        </details>
        ${corr}
      </article>`;
    };
    const carteGrille = (a) => carteGrilleBase(a, '');
    // Butin : mêmes cartes que l'onglet Annonces, pour les seules annonces du Butin
    const RADAR_BUTIN = new Map();
    carteButin = (p, groupe) => {
      const a = { ed: p.ed, trouver: p.trouver, lib: p.lib, cle: p.cle, prix: p.prix, livre: p.livre, nu: p.nu, pub: p.pub, v: verdictDe(p.prix, p.pub), titre: p.titre, lien: p.lien, fam: famille(p.origine), vue: p.vue, partie: p.partie, vendu: p.vendu, butin: true, points: p.raisons, aberrant: false,
        premiere: p.premiere || '', publiee: (BUT.publiees && BUT.publiees[p.lien]) || '' };
      const f = fraicheurDe(a); a.ageJ = f.jours; a.ageEstime = f.estime; a.nouveau = f.jours != null && !f.estime && f.jours <= 2;
      const memes = toutConnu() ? annoncesLivre(a.ed).filter((x) => x.cle === a.cle && !nbLot(x)).map((x) => x.prix) : groupe;
      const t = (memes && memes.length ? memes : [a.prix]).slice().sort((x, y) => x - y); a.tous = t;
      if (t.length > 1) { const m = t.length >> 1; a.lot = { min: t[0], max: t[t.length - 1], med: t.length % 2 ? t[m] : (t[m - 1] + t[m]) / 2, n: t.length }; }
      const k = cleRadar(a); if (k) RADAR_BUTIN.set(k, a);
      return carteGrilleBase(a, `${p.raisons.length ? `<span class="an-points">À vérifier : ${p.raisons.map(esc).join(' · ')}</span>` : ''}`, `${estNiveau3() && !p.vendu ? `<button type="button" class="bouton-lien pp-offrir" data-offrir="${esc(p.ed.id)}|${esc(p.cle)}|${esc(p.lien)}">Offrir</button>` : ''}`);
    };
    const listeButin = $('#pp-liste');
    if (listeButin) listeButin.addEventListener('click', (e) => {
      const rd = e.target.closest && e.target.closest('.rc-pastille-radar, .rd-tout');
      if (rd) { ouvrirRadar(RADAR_BUTIN.get(rd.dataset.radar)); return; }
      const corr = e.target.closest && e.target.closest('.corr-bouton');
      if (corr) { const d = corr.closest('article').querySelector(':scope > .corr-lite'); if (d) { d.open = !d.open; corr.setAttribute('aria-expanded', String(d.open)); } }
    });
    dessinerRecues = () => {
      oublierLivres();
      if (!ANN) { etatAnnonces(etat); liste.innerHTML = ''; return; }
      const cle = cleRc();
      if (!cacheRc || cacheRc.cle !== cle) {
      const parIsbn = new Map(); EDITIONS.forEach((ed) => { if (ed.isbn && !parIsbn.has(ed.isbn)) parIsbn.set(ed.isbn, ed); });
      const dateRef = (o) => (enLigne(o) ? null : ANN.date_ebay);
      const toutes = [], vendues = [], sw = souhaits(), corr = corrigees(), ici = ventesIci();
      Object.keys(ANN.annonces).forEach((isbn) => {
        const ed = parIsbn.get(isbn); if (!ed) return;
        ETATS.forEach(([cle, lib]) => (ANN.annonces[isbn][cle] || []).forEach(([livre, titre, lien, origine, vue, suppose, nu]) => {
          const prix = window.prixNu(livre, nu);
          const vendu = vente({ lien, ed }, corr, ici);
          if (vendu !== null && !avecPancarte(vendu)) return;
          const partie = !!(vue && dateRef(origine) && vue < dateRef(origine));
          const pub = ed.etats[cle] && ed.etats[cle].publie, butin = !!pub && window.bonneAffaire(prix, pub) && !partie;
          const z = { ed, trouver: !!sw[ed.id], lib, cle, prix, livre, nu, pub, v: verdictDe(prix, pub), titre, lien, fam: famille(origine), vue, partie, butin, points: pointsAVerifier(origine, suppose), premiere: (ANN.premieres && ANN.premieres[lien]) || '', publiee: (ANN.publiees && ANN.publiees[lien]) || '', vendu };
          (vendu ? vendues : toutes).push(z);
          // une librairie n'est pas une annonce de particulier : sa cote suit sa propre règle
          { const tbe = ed.etats.tres_bon && ed.etats.tres_bon.publie; z.aberrant = z.fam !== 'librairie' && !!tbe && livre >= SEUIL_ABERRANT * tbe; z.rech = norm(`${ed.titre} ${ed.serie} ${ed.version} ${titre}`); const f = fraicheurDe(z); z.ageJ = f.jours; z.ageEstime = f.estime; z.nouveau = f.jours != null && !f.estime && f.jours <= 2; }
        }));
      });
      TOUTES_RC = toutes.filter((a) => !a.aberrant); TOUTES_RC.nbAberrantes = toutes.length - TOUTES_RC.length; redessinerCapt();
      // Position de chaque annonce parmi les annonces du même livre et du même état : le moins cher, la médiane, le plus cher
      const parLivre = new Map();
      toutes.forEach((a) => { const k = a.ed.isbn + '|' + a.cle; if (!parLivre.has(k)) parLivre.set(k, []); parLivre.get(k).push(a.prix); });
      toutes.forEach((a) => {
        const p = parLivre.get(a.ed.isbn + '|' + a.cle).slice().sort((x, y) => x - y);
        if (p.length < 2) return;
        const m = p.length >> 1, med = p.length % 2 ? p[m] : (p[m - 1] + p[m]) / 2;
        a.lot = { min: p[0], max: p[p.length - 1], med: med, n: p.length };
      });
      toutes.forEach((a) => { a.tous = parLivre.get(a.ed.isbn + '|' + a.cle).slice().sort((x, y) => x - y); });
      dessinerOpp(toutes);
      // Listes de filtres (série, édition, éditeur) : les valeurs présentes dans les annonces, remplies une fois
      const remplir = (el, valeurs, tous) => { if (!el || el.options.length > 1) return; el.innerHTML = `<option value="">${tous}</option>` + valeurs.map((v) => `<option>${esc(v)}</option>`).join(''); };
      const uniques = (f) => [...new Set(toutes.map(f).filter(Boolean))].sort((x, y) => String(x).localeCompare(String(y), 'fr', { numeric: true }));
      remplir(serieRc, uniques((a) => a.ed.serie), 'Toutes'); remplir(editionRc, uniques((a) => a.ed.version), 'Toutes'); remplir(editeurRc, uniques((a) => (INFO_ED[a.ed.id] || {}).editeur), 'Tous');
      if (etatARestaurer) {
        const o = etatARestaurer; etatARestaurer = null;
        CTRL_RC.forEach((i) => { const e = document.getElementById(i); if (e && o.v[i] != null) e.value = o.v[i]; });
        CASES_RC.forEach((i) => { const e = document.getElementById(i); if (e && o.c[i] != null) e.checked = o.c[i]; });
        periode = o.per || 'tout'; boutonsQuand.forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.quand === periode)));
        if (o.pre) marquerPreset(o.pre, o.preTxt);
        limite = o.lim || 60; defilementEnAttente = o;
      }
      cacheRc = { cle, toutes, vendues };
      }
      const toutes = cacheRc.toutes;
      // Recherche tolérante : chaque mot doit se trouver dans le titre, la série ou l'édition (sans accents ni majuscules),
      // ou à une lettre près pour les mots de 4 lettres et plus (« sorcir » trouve « sorcier »)
      const mots = norm(rechercheRc ? rechercheRc.value : '').split(/\s+/).filter(Boolean);
      const proche = (mot, a) => a.rech.includes(mot) || (mot.length >= 4 && (a.rechMots || (a.rechMots = a.rech.split(/[^a-z0-9]+/))).some((x) => Math.abs(x.length - mot.length) <= 1 && distance(mot, x) <= 1));
      const vues = toutes.concat(sansVendus ? [] : cacheRc.vendues.filter((a) => avecPancarte(a.vendu))).filter((a) => !/^Lot de /.test(a.titre) && (!mots.length || mots.every((m) => proche(m, a))) && (source.value === 'tout' || a.fam === source.value) && (verdict.value === 'tout' || a.v === verdict.value || (verdict.value === 'pepite' && a.v === 'super')) && (!trouverRc.checked || a.trouver) && (!sansRc || !sansRc.checked || !a.points.length) && (!verifRc || !verifRc.checked || a.points.length > 0) && dansPeriode(a) && !(enligne.checked && a.partie) && !(aberrRc && aberrRc.checked && a.aberrant)
        && (!pepRc || !pepRc.checked || ((a.v === 'pepite' || a.v === 'super') && !(a.fam === 'librairie' && a.cle === 'convenable') && (!a.partie || plusVueRecente(a.vue, ANN.date_ebay)))) && (!bonRc || !bonRc.checked || ['dessous', 'pepite', 'super'].includes(a.v))
        && (!serieRc || !serieRc.value || a.ed.serie === serieRc.value) && (!editionRc || !editionRc.value || a.ed.version === editionRc.value)
        && (!editeurRc || !editeurRc.value || (INFO_ED[a.ed.id] || {}).editeur === editeurRc.value) && (!etatfRc || !etatfRc.value || a.cle === etatfRc.value)
        && (!pminRc || pminRc.value === '' || a.prix >= Number(pminRc.value)) && (!pmaxRc || pmaxRc.value === '' || a.prix <= Number(pmaxRc.value)))
        .sort(comparerRc(triRc ? triRc.value : 'recent'));
      const nbTr = $('#rc-nb-trouver'); if (nbTr) { const nt = toutes.filter((a) => a.trouver && !a.partie).length; nbTr.textContent = nt ? `(${nt})` : ''; }
      const dansPlus = [source.value !== 'tout', verdict.value !== 'tout', serieRc && serieRc.value, editionRc && editionRc.value, editeurRc && editeurRc.value, etatfRc && etatfRc.value, pminRc && pminRc.value !== '', pmaxRc && pmaxRc.value !== ''].filter(Boolean).length;
      const actifs = dansPlus + [aberrRc && aberrRc.checked, verifRc && verifRc.checked, periode !== 'tout', trouverRc.checked, pepRc && pepRc.checked, bonRc && bonRc.checked, sansRc && sansRc.checked].filter(Boolean).length;
      if (nbPlus) nbPlus.textContent = actifs ? `(${actifs} actif${actifs > 1 ? 's' : ''})` : '';
      const nbSel = $('#rc-nb-sel'); if (nbSel) { const n = vues.filter((a) => !a.vendu).length; nbSel.textContent = `· ${n.toLocaleString('fr-FR')} annonce${n > 1 ? 's' : ''}`; }
      if (effacerRc) effacerRc.hidden = !(dansPlus || (aberrRc && aberrRc.checked) || (verifRc && verifRc.checked) || periode !== 'tout' || trouverRc.checked || (pepRc && pepRc.checked) || (bonRc && bonRc.checked) || (sansRc && sansRc.checked));
      const nbAbs = toutes.filter((a) => a.aberrant).length;
      const lbl = $('#rc-aberr-nb'); if (lbl) lbl.textContent = nbAbs ? `(${nbAbs})` : '';
      etat.textContent = `Mis à jour le ${jour(ANN.date)}`;
      const carteListe = (a) => {
        const corr = panneauCorrection(a, true), [sansPort, livre] = window.prixAnnonce(a.livre, a.nu, eur);
        return `<article class="rc-ligne${a.butin ? ' rc-butin' : ''}${a.vendu ? ' an-vendu' : ''}" style="--serie:${window.couleurSerie(a.ed.serie) || '#dededa'}">
        <a class="rc-titre" href="${esc(a.lien)}" target="_blank" rel="noopener noreferrer">${esc(a.ed.titre)}<span class="sr-only"> : ouvrir l'annonce (nouvel onglet)</span></a>
        <b class="rc-prix">${sansPort}<span class="an-livre">${window.iconeZone(zoneLivre(a.ed))} ${livre}</span></b>
        <span class="rc-ligne2">${a.vendu ? '<span class="an-pancarte-ligne">Vendu</span>' : ''}${a.nouveau && !a.vendu ? '<span class="an-new an-new-ligne">Nouveau</span>' : ''}${a.aberrant ? exclueHtml : ''}${nbLot(a) ? `<span class="an-lot-ligne" title="Annonce de lot : le prix est la part de ce livre">Lot de ${nbLot(a)} livres${totalLot(a) ? ' · ' + eurLot(totalLot(a)) : ''}</span>` : ''}${datesHtml(a, true)}${a.trouver ?'<span class="pp-trouver rc-trouver">★ À trouver</span>' : ''}${a.vendu ? `<span class="rc-vs">${venduLe(a.vendu)}</span>` : comparaison(a.prix, a.pub, a.v, a.lot, cleRadar(a)) + thermometre(a)}<span class="rc-src">${NOM[a.fam]}</span><span class="rc-meta">${esc(a.ed.serie)} ${esc(a.ed.version)} · ${ABR_ETAT[a.cle]}${a.partie ? ' · plus vue' : ''}</span><span class="rc-actions">${corr ? (a.vendu ? '' : '<button type="button" class="vendu-bouton">Vendu</button>') + '<button type="button" class="corr-bouton" aria-expanded="false">Corriger</button>' : ''}<a class="rc-fiche" href="etagere.html#fiche=${encodeURIComponent(a.ed.id)}" aria-label="Ouvrir la fiche du livre : ${esc(a.ed.titre)}">Fiche ↗</a>${a.vendu ? '' : boutonLivre(a, 'rc-fiche')}</span></span>
        ${corr}
      </article>`;
      };
      RADAR.clear(); toutes.forEach((a) => { const k = cleRadar(a); if (k) RADAR.set(k, a); });
      const page = vues.slice(0, limite), carte = modeVue === 'grille' ? carteGrille : carteListe;
      dernieresVues = { vues, carte };
      liste.innerHTML = (modeVue === 'grille' ? '<div class="rayon an-rayon">' + page.map(carte).join('') + '</div>' : '<div class="rc-liste">' + page.map(carte).join('') + '</div>') + (vues.length > limite ? `<p><button type="button" class="bouton bouton-clair" id="rc-plus">${libelleSuite(page.length, vues.length)}</button></p>` : '');
      appliquerDefilement();
    };
    liste.addEventListener('click', (e) => {
      const rd = e.target.closest && e.target.closest('.rc-pastille-radar, .rd-tout');
      if (rd) { ouvrirRadar(RADAR.get(rd.dataset.radar)); return; }
      const corr = e.target.closest && e.target.closest('.corr-bouton');
      if (corr) { const d = corr.closest('article').querySelector(':scope > .corr-lite'); if (d) { d.open = !d.open; corr.setAttribute('aria-expanded', String(d.open)); } return; }
      if (e.target.id === 'rc-plus') ajouterPage();
    });
    source.addEventListener('change', () => { limite = 60; dessinerRecues(); });
    enligne.addEventListener('change', () => { limite = 60; dessinerRecues(); });
    verdict.addEventListener('change', () => { limite = 60; dessinerRecues(); });
    if (triRc) triRc.addEventListener('change', () => { limite = 60; dessinerRecues(); });
    trouverRc.addEventListener('change', () => { limite = 60; dessinerRecues(); });
    if (sansRc) sansRc.addEventListener('change', () => { limite = 60; dessinerRecues(); });
    [pepRc, bonRc, serieRc, editionRc, editeurRc, etatfRc, aberrRc].forEach((el) => { if (el) el.addEventListener('change', () => { limite = 60; dessinerRecues(); }); });
    [pminRc, pmaxRc].forEach((el) => { if (el) el.addEventListener('input', planifierRc); });
    // Préréglage en cours : bouton rempli, phrase d'explication ; tout autre filtre touché le relâche
    let presetActif = '';
    const txtPreset = $('#rc-preset-txt');
    const marquerPreset = (nom, texte) => {
      presetActif = nom;
      document.querySelectorAll('#rc-presets [data-preset]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.preset === nom)));
      if (txtPreset) { txtPreset.textContent = texte || ''; txtPreset.hidden = !texte; }
    };
    document.querySelectorAll('#rc-acc input, #rc-acc select').forEach((el) => ['input', 'change'].forEach((t) => el.addEventListener(t, () => marquerPreset(''))));
    boutonsQuand.forEach((x) => x.addEventListener('click', () => marquerPreset('')));
    const razFiltres = () => {
      marquerPreset('');
      [trouverRc, pepRc, bonRc, sansRc, verifRc].forEach((el) => { if (el) el.checked = false; });
      if (aberrRc) aberrRc.checked = false;
      source.value = 'tout'; verdict.value = 'tout';
      [serieRc, editionRc, editeurRc, etatfRc, pminRc, pmaxRc].forEach((el) => { if (el) el.value = ''; });
      if (rechercheRc) rechercheRc.value = '';
      periode = 'tout'; boutonsQuand.forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.quand === 'tout')));
      triRc.value = 'recent';
      limite = 60;
    };
    if (effacerRc) effacerRc.addEventListener('click', () => { razFiltres(); dessinerRecues(); });
    // Préréglages : chaque bouton remet tout à zéro puis règle les filtres d'un usage
    const PRESETS = {
      chasse: ['pépites et annonces moins chères que le site, les plus récentes d\'abord.', () => { bonRc.checked = true; triRc.value = 'recent'; }],
      veille: ['annonces arrivées aujourd\'hui, les plus récentes d\'abord.', () => { periode = 'auj'; boutonsQuand.forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.quand === 'auj'))); triRc.value = 'recent'; }],
      trouver: ['annonces de vos livres à trouver, les plus récentes d\'abord.', () => { trouverRc.checked = true; triRc.value = 'recent'; }],
    };
    const sansTrouver = () => (Object.values(souhaits()).some(Boolean) ? 'aucune annonce pour vos livres à trouver en ce moment.' : 'aucun livre marqué pour l\'instant. Touchez «\u00a0À trouver\u00a0» sous un livre de l\'étagère.');
    document.querySelectorAll('#rc-presets [data-preset]').forEach((b) => b.addEventListener('click', () => {
      const p = PRESETS[b.dataset.preset]; if (!p) return;
      const relache = presetActif === b.dataset.preset;          // un second appui revient à toutes les annonces
      razFiltres();
      if (!relache) p[1]();
      dessinerRecues();
      if (!relache) marquerPreset(b.dataset.preset, `${b.textContent} : ${b.dataset.preset === 'trouver' && !liste.querySelector('article') ? sansTrouver() : p[0]}`);
    }));
    // « Sans réserve » et « À vérifier » s'excluent
    if (sansRc && verifRc) { sansRc.addEventListener('change', () => { if (sansRc.checked) verifRc.checked = false; }); verifRc.addEventListener('change', () => { if (verifRc.checked) sansRc.checked = false; limite = 60; dessinerRecues(); }); }
    document.addEventListener('cdh-pane', (e) => { if (e.detail === 'recues' && estNiveau2()) chargerAnnonces().then(() => { dessinerRecues(); appliquerDefilement(); }); });
    dessinerRecues();
  }
  // Indice de marché : sur toutes les pages qui ont l'onglet Indice (pas seulement celles qui ont Annonces reçues)
  function initIndice() {
      // Indice de marché (Zagor seulement) : lu par le relais, affiché en tableau court
      let INDICE = null, indiceCharge = null;
      const chargerIndice = () => indiceCharge || (indiceCharge = window.Relais.appeler('indice_lire', {}).then((r) => { INDICE = r && r.ok ? r.indice : null; return INDICE; }).catch(() => null));
      // Indice de marché : une ligne par édition, les plus fortes baisses d'abord. Pas de liste de livres : elle n'apporte rien au groupe.
      const virgule = (x, n) => x.toFixed(n).replace('.', ',');
      const nb = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
      // « N annonces » : un lien vers leurs annonces pour le niveau 3 (les annonces ne sont lues que par lui), un simple texte sinon
      const lienAnnonces = (n, groupe, serie) => (n > 0 && estNiveau3() ? `<button type="button" class="ind-lien" data-ind-annonces="${esc(groupe)}" data-serie="${esc(serie || '')}">${nb(n, 'annonce')}</button>` : nb(n, 'annonce'));

      // Mini-courbe de l'indice (historique quotidien), sans bibliothèque : une ligne SVG
      const mini = (serie) => {
        if (!serie || serie.length < 2) return '';
        const v = serie.map((p) => p[1]), min = Math.min(...v), max = Math.max(...v), w = 80, h = 24;
        const y = (x) => (max === min ? h / 2 : h - 2 - ((x - min) / (max - min)) * (h - 4));
        const pts = v.map((x, i) => `${(i * w / (v.length - 1)).toFixed(1)},${y(x).toFixed(1)}`).join(' ');
        return `<svg class="ind-mini" viewBox="0 0 ${w} ${h}" aria-hidden="true" preserveAspectRatio="none"><polyline points="${pts}"/></svg>`;
      };
      const dessinerIndice = () => {
        const etat = document.getElementById('ind-etat'), liste = document.getElementById('ind-liste');
        if (!etat || !liste) return;
        if (!INDICE) { etat.textContent = 'Indice indisponible pour le moment.'; liste.innerHTML = ''; return; }
        const lignes = Object.entries(INDICE.groupes || {}).map(([cle, g]) => {
          const i = cle.indexOf(' · ');
          const ecart = Math.round((g.indice - 100) * 10) / 10;
          const sens = ecart < 0 ? 'baisse' : ecart > 0 ? 'hausse' : 'stable';
          return { cle, edition: cle.slice(0, i), editeur: cle.slice(i + 3), ecart, sens, g };
        }).sort((x, y) => x.ecart - y.ecart || y.g.livres - x.g.livres);
        const compte = (s) => lignes.filter((l) => l.sens === s).length;
        etat.textContent = `Au ${jour(INDICE.date)} : ${nb(compte('baisse'), 'édition')} en baisse, ${nb(compte('hausse'), 'édition')} en hausse, ${nb(compte('stable'), 'édition')} stable${compte('stable') > 1 ? 's' : ''}.`;
        const fleche = { baisse: '↓', hausse: '↑', stable: '→' };
      // Barre centrée sur 100 : à gauche une baisse, à droite une hausse. L'échelle est celle de la plus forte variation.
      const max = Math.max(1, ...lignes.map((l) => Math.abs(l.ecart)));
      const cartes = ['baisse', 'stable', 'hausse'].map((k) => `<div class="ind-carte ${k}"><b>${compte(k)}</b><span>${k === 'baisse' ? 'en baisse' : k === 'hausse' ? 'en hausse' : 'stables'}</span></div>`).join('');
      // Par éditeur d'abord (le plus de livres en premier), puis les éditions de l'éditeur (plus fortes baisses d'abord)
      const indiceEditeur = (nom) => { const x = (INDICE.editeurs || {})[nom]; if (!x) return ''; const ecart = Math.round((x.indice - 100) * 10) / 10; return `<b>${virgule(x.indice, 1)}</b> <span class="ind-var ${ecart < 0 ? 'baisse' : ecart > 0 ? 'hausse' : 'stable'}">${ecart === 0 ? 'stable' : (ecart < 0 ? '↓' : '↑') + ' ' + virgule(Math.abs(ecart), 1) + ' %'}</span> ${mini(x.historique)}`; };
      const parEditeur = {};
      lignes.forEach((l) => { (parEditeur[l.editeur] = parEditeur[l.editeur] || []).push(l); });
      const editeurs = Object.entries(parEditeur).map(([nom, ed]) => ({ nom, ed, livres: ed.reduce((t, l) => t + l.g.livres, 0) })).sort((x, y) => y.livres - x.livres);
      // Une ligne par édition qui bouge. Les éditions stables sont repliées en bas : elles ne disent rien de plus.
      // Cascade (waterfall) : chaque série fait monter ou descendre la variation du jour, de 0 au total
      // Détail par série, façon « roll-forward » : indice de départ (100), indice d'arrivée et variation, série par série, depuis le début de la mesure
      const cascadeHtml = (c, groupe) => {
        if (!c || !c.series || !c.series.length) return '<p class="ind-vide">Aucun détail disponible.</p>';
        const signe = (v) => (v < 0 ? 'baisse' : v > 0 ? 'hausse' : 'stable');
        const pct = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${virgule(Math.abs(v), 1)} %`;
        const ligneRf = (nom, meta, debut, fin, variation, classe) => `<li class="ind-rf-ligne ${classe || ''}"><span class="ind-rf-nom">${esc(nom)}${meta ? ` <span class="ind-meta">${meta}</span>` : ''}</span><span class="ind-rf-n">${virgule(debut, 1)}</span><span class="ind-rf-n">${virgule(fin, 1)}</span><b class="ind-var ${signe(variation)}">${pct(variation)}</b></li>`;
        const lignes = c.series.map((x) => ligneRf(x.serie, `${nb(x.livres, 'livre')} · ${x.autres ? nb(x.annonces || 0, 'annonce') : lienAnnonces(x.annonces || 0, groupe, x.serie)}`, x.debut, x.fin, x.variation_pct)).join('');
        return `<p class="ind-wf-total">Depuis le ${jour(c.depuis)}, sur ${nb(c.prix_observes, 'prix observé')}</p><ul class="ind-rf"><li class="ind-rf-ligne ind-rf-tete"><span class="ind-rf-nom">Série</span><span class="ind-rf-n">Début</span><span class="ind-rf-n">Fin</span><span class="ind-rf-n">Variation</span></li>${lignes}${ligneRf('Ensemble de l\'édition', '', c.debut, c.fin, c.variation_pct, 'ind-rf-total')}</ul>`;
      };
      const ligne = (l) => {
        const variation = l.sens === 'stable' ? 'stable' : `${virgule(Math.abs(l.ecart), 1)} %`;
        const detail = cascadeHtml((INDICE.cascade || {})[l.cle], l.cle);
        return `<article class="ind-ligne ${l.sens}"><div class="ind-haut"><span class="ind-titre">${esc(l.edition)}</span><span class="ind-chiffre"><b class="ind-val">${virgule(l.g.indice, 1)}</b><span class="ind-chip ${l.sens}">${fleche[l.sens]} ${variation}</span></span></div><div class="ind-bas">${mini(l.g.historique)}<span class="ind-meta">${nb(l.g.livres, 'livre')} · ${lienAnnonces(l.g.annonces, l.cle)}</span></div>${l.sens === 'stable' ? '' : `<details class="ind-detail"><summary>Détail par série</summary>${detail}</details>`}</article>`;
      };
      const bouge = lignes.filter((l) => l.sens !== 'stable');
      const stables = lignes.filter((l) => l.sens === 'stable');
      const parEditeurBouge = {};
      bouge.forEach((l) => { (parEditeurBouge[l.editeur] = parEditeurBouge[l.editeur] || []).push(l); });
      const editeursBouge = Object.entries(parEditeurBouge).map(([nom, ed]) => ({ nom, ed, livres: ed.reduce((t, l) => t + l.g.livres, 0) })).sort((x, y) => y.livres - x.livres);
      // Une maison (Gallimard) regroupe ses imprints (Gallimard, Gallimard Jeunesse) : l'indice de la maison d'abord, puis chaque imprint
      const FAM = (n) => (n === 'Gallimard Jeunesse' ? 'Gallimard' : n);
      const indiceFamille = (fam) => { const x = (INDICE.familles || {})[fam]; if (!x) return ''; const ecart = Math.round((x.indice - 100) * 10) / 10; return `<b>${virgule(x.indice, 1)}</b> <span class="ind-var ${ecart < 0 ? 'baisse' : ecart > 0 ? 'hausse' : 'stable'}">${ecart === 0 ? 'stable' : (ecart < 0 ? '↓' : '↑') + ' ' + virgule(Math.abs(ecart), 1) + ' %'}</span> ${mini(x.historique)}`; };
      const familles = {};
      editeursBouge.forEach((e) => { (familles[FAM(e.nom)] = familles[FAM(e.nom)] || []).push(e); });
      const blocsBouge = Object.entries(familles).map(([fam, imprints]) => {
        if (imprints.length === 1) {
          const e = imprints[0], ed = e.ed.slice().sort((x, y) => x.ecart - y.ecart || y.g.livres - x.g.livres);
          return `<section class="ind-editeur"><h3 class="ind-ed-titre">${esc(e.nom)}</h3><div class="ind-ed-indice">${indiceEditeur(e.nom)}</div><div class="ind-liste">${ed.map(ligne).join('')}</div></section>`;
        }
        // Une seule maison : toutes ses éditions dans une même liste. Le nom de l'imprint suit le numéro de version (V4 existe chez les deux).
        const tout = imprints.flatMap((e) => e.ed.map((l) => ({ ...l, edition: `${l.edition} · ${l.editeur === 'Gallimard Jeunesse' ? 'Jeunesse' : 'Gallimard'}` })));
        tout.sort((x, y) => x.ecart - y.ecart || y.g.livres - x.g.livres);
        return `<section class="ind-famille"><h2 class="ind-fam-titre">${esc(fam)}</h2><div class="ind-ed-indice">${indiceFamille(fam)}</div><div class="ind-liste">${tout.map(ligne).join('')}</div></section>`;
      }).join('');
      const parEditeurStable = {};
      stables.forEach((l) => { (parEditeurStable[l.editeur] = parEditeurStable[l.editeur] || []).push(l.edition); });
      const listeStables = Object.entries(parEditeurStable).map(([nom, eds]) => `<p class="ind-stables-ed"><b>${esc(nom)}</b> : ${eds.map(esc).join(', ')}</p>`).join('');
      const vide = bouge.length ? '' : '<p class="ind-vide">Aucune édition ne bouge pour l\'instant.</p>';
      liste.innerHTML = `<div class="ind-cartes">${cartes}</div>${vide}${blocsBouge}` +
        (stables.length ? `<details class="ind-stables"><summary>${nb(stables.length, 'édition')} stable${stables.length > 1 ? 's' : ''} (indice 100)</summary>${listeStables}</details>` : '');
    };
    document.addEventListener('cdh-pane', (e) => { if (e.detail === 'indice' && estNiveau3()) chargerIndice().then(dessinerIndice); });
  }

  function initNav() {
    const boutons = [...document.querySelectorAll('#rv-nav [data-pane]')];
    let restauree = false;          // l'onglet demandé par l'adresse ou gardé en mémoire n'est rouvert qu'une fois, et jamais après un choix de la personne
    const montrer = (nom, choix = false) => {
      if (choix) { restauree = true; try { history.replaceState(history.state, '', '#' + nom); } catch (e) { /* adresse inchangée */ } }
      boutons.forEach((b) => { b.setAttribute('aria-selected', String(b.dataset.pane === nom)); b.tabIndex = b.dataset.pane === nom ? 0 : -1; });
      document.querySelectorAll('.rv-pane').forEach((p) => { p.hidden = p.id !== 'pane-' + nom; });
      document.dispatchEvent(new CustomEvent('cdh-pane', { detail: nom }));
      try { sessionStorage.setItem('cdh-rv-pane', nom); } catch (e) { /* sans stockage : la page s'ouvre sur les prix */ }
    };
    ouvrirOnglet = (nom) => { const b = boutons.find((x) => x.dataset.pane === nom); if (b && !b.hidden) montrer(nom); };
    boutons.forEach((b) => {                              // motif des onglets : liés à leur panneau, flèches pour passer de l'un à l'autre
      b.id = 'onglet-rv-' + b.dataset.pane; b.setAttribute('aria-controls', 'pane-' + b.dataset.pane);
      const pan = document.getElementById('pane-' + b.dataset.pane);
      if (pan) pan.setAttribute('aria-labelledby', b.id);
      b.addEventListener('click', (e) => montrer(b.dataset.pane, e.isTrusted));
      b.addEventListener('keydown', (e) => {
        const visibles = boutons.filter((x) => !x.hidden), i = visibles.indexOf(b);
        const cible = { ArrowRight: visibles[(i + 1) % visibles.length], ArrowLeft: visibles[(i - 1 + visibles.length) % visibles.length], Home: visibles[0], End: visibles[visibles.length - 1] }[e.key];
        if (cible) { e.preventDefault(); cible.focus(); montrer(cible.dataset.pane, true); }
      });
    });
    [['tendances', '#rv-tendances']].forEach(([nom, sel]) => {
      const bloc = $(sel), onglet = boutons.find((b) => b.dataset.pane === nom);
      if (!bloc || !onglet) return;
      const maj = () => { onglet.hidden = bloc.hidden; if (bloc.hidden && onglet.getAttribute('aria-selected') === 'true') montrer('prix'); };
      new MutationObserver(maj).observe(bloc, { attributes: true, attributeFilter: ['hidden'] });
      maj();
    });
    // Onglet voulu : l'adresse (#recues, #analyse… ; #annonces ouvre « Annonces » de cette page), sinon la mémoire de la session. Les droits arrivent après le chargement :
    // on réessaie à chaque changement de compte, et un onglet interdit au profil laisse la page sur son premier onglet.
    const voulu = () => {
      let h = (location.hash || '').slice(1);
      if (!boutons.some((x) => x.dataset.pane === h) && h === 'annonces') h = 'recues';
      if (boutons.some((x) => x.dataset.pane === h)) return h;
      try { h = sessionStorage.getItem('cdh-rv-pane') || ''; } catch (e) { h = ''; }
      return boutons.some((x) => x.dataset.pane === h) ? h : '';
    };
    restaurerOnglet = () => {
      if (restauree) return;
      const nom = voulu(), b = boutons.find((x) => x.dataset.pane === nom);
      if (b && !b.hidden) { restauree = true; montrer(nom); }
    };
    addEventListener('hashchange', () => { const h = (location.hash || '').slice(1); ouvrirOnglet(h === 'annonces' && !boutons.some((x) => x.dataset.pane === h) ? 'recues' : h); });
    restaurerOnglet();
  }
  initAnnonces();
  initPepites();
  initRecues();
  dessinerPepites();          // le Butin reprend la carte des Annonces, posée par initRecues
  initIndice();
  initNav();
  // Couverture : nombre d'annonces par édition et par plateforme, pour voir ce que le bot détecte (niveau 3)
  function initCouverture() {
    const zone = document.getElementById('couverture-analyse');
    if (!zone) return;
    const PLATEFORMES = [['tout', 'Toutes'], ['vinted', 'Vinted'], ['leboncoin', 'Leboncoin'], ['ebay', 'eBay'], ['librairie', 'Librairies']];
    const PERIODES = [[0, 'Toutes les annonces'], [7, 'Nouvelles sur 7 jours'], [30, 'Nouvelles sur 30 jours']];
    const TRANCHES = [[0, 0, 'Aucune'], [1, 1, '1 annonce'], [2, 3, '2 à 3'], [4, 6, '4 à 6'], [7, 10, '7 à 10'], [11, Infinity, '11 et plus']];
    const AFFICHEES = 40;
    let plateforme = 'tout', periode = 0, periodeV = 1, affichees = AFFICHEES, essais = 0;
    const famille = (o) => (o === 'leboncoin' || o === 'vinted' || o === 'librairie' ? o : REVENDEURS[o] ? 'revendeur' : 'ebay');
    const jourParis = (k) => new Date(Date.now() - k * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
    const coteDe = (ed) => Math.max(0, ...Object.values(ed.etats).map((l) => l.publie || 0));
    function compter() {
      const limite = periode ? jourParis(periode) : '', vues = new Set(), lignes = [], corr = corrigees();
      EDITIONS.forEach((ed) => {
        if (!ed.isbn || vues.has(ed.isbn)) return;
        vues.add(ed.isbn);
        const liens = new Set(), par = ANN.annonces[ed.isbn] || {};
        Object.keys(par).forEach((etat) => (par[etat] || []).forEach(([, , lien, origine]) => {
          if (estVendue({ lien, ed }, corr)) return;
          if (plateforme !== 'tout' && famille(origine) !== plateforme) return;
          if (limite && !(((ANN.premieres || {})[lien] || '').slice(0, 10) >= limite)) return;
          liens.add(lien);
        }));
        lignes.push({ ed, n: liens.size });
      });
      return lignes;
    }
    // Validation des annonces par étape (comptée par le bot, Vinted et Leboncoin) : étape 1 = liste de recherche, étape 2 = page ouverte, sinon non validée
    const PERIODES_V = [[1, "Aujourd'hui"], [7, '7 jours'], [30, '30 jours']];
    const ETAPES_V = [['etape1', 'Étape 1', 'var(--c-ok)'], ['etape2', 'Étape 2', 'var(--gold)'], ['non_validee', 'Non validées', 'var(--c-non)']];
    const RAISONS_V = [['r_supposee_attente', 'Édition supposée, photo en cours de comparaison'], ['r_supposee_sans_photo', 'Édition supposée, photo pas comparée'], ['r_supposee_photo_floue', 'Édition supposée, photo sans décision'],
      ['r_supposee_photo_indispo', 'Édition supposée, photo non lue (plafond, pause ou erreur)'], ['r_supposee_sans_rapport', 'Édition supposée, photo sans rapport avec la jaquette'],
      ['r_plusieurs_editions', 'Plusieurs éditions possibles'], ['r_page_pas_lue', 'Page pas lue'], ['r_a_identifier', 'Livre à identifier']];
    function blocValidation(pill) {
      const jours = Array.from({ length: periodeV }, (_, k) => (ANN.etapes || {})[jourParis(k)]).filter(Boolean);
      const lignes = [['vinted', 'Vinted'], ['leboncoin', 'Leboncoin']].map(([src, nom]) => {
        const c = { etape1: 0, etape2: 0, non_validee: 0, lot: 0, hors_genre: 0 };
        RAISONS_V.forEach(([k]) => { c[k] = 0; });
        jours.forEach((j) => Object.keys(c).forEach((k) => { c[k] += (j[src] || {})[k] || 0; }));
        const total = c.etape1 + c.etape2 + c.non_validee;
        if (!total) return `<li class="val-ligne"><span class="val-nom">${nom}</span><span class="sous">Aucune annonce comptée</span></li>`;
        const etapes = ETAPES_V.filter(([k]) => src === 'vinted' || k !== 'etape2');          // Leboncoin donne tout dans la liste : pas d'étape 2
        const part = (k) => Math.round(100 * c[k] / total);
        const aPart = [c.lot ? `${c.lot} lot${c.lot > 1 ? 's' : ''}` : '', c.hors_genre ? `${c.hors_genre} hors du genre` : ''].filter(Boolean).join(', ');
        const raisons = RAISONS_V.filter(([k]) => c[k] > 0);
        return `<li class="val-ligne"><span class="val-nom">${nom} <small>${total} annonce${total > 1 ? 's' : ''}</small></span>
          <span class="val-barre" role="img" aria-label="${etapes.map(([k, lib]) => `${lib} ${part(k)} %`).join(', ')}">${etapes.map(([k, , couleur]) => (c[k] ? `<i style="width:${100 * c[k] / total}%;background:${couleur}"></i>` : '')).join('')}</span>
          <span class="val-legende">${etapes.map(([k, lib, couleur]) => `<span><i style="background:${couleur}"></i>${lib} <b>${part(k)} %</b> <small>${c[k]}</small></span>`).join('')}</span>
          ${raisons.length && c.non_validee ? `<ul class="val-raisons" aria-label="Pourquoi ${nom} reste non validé">${raisons.map(([k, lib]) => `<li><span>${lib}</span><b>${c[k]}</b></li>`).join('')}</ul>` : ''}
          ${aPart ? `<span class="sous val-part">À part (hors pourcentages) : ${aPart}</span>` : ''}</li>`;
      });
      const nb = jours.length;
      return `<div class="val">
        <h3 class="couv-titre">Validation des annonces</h3>
        <p class="sous">Édition reconnue dès la recherche (étape 1), à l'ouverture de l'annonce (étape 2), ou pas encore.</p>
        <div class="couv-choix" role="group" aria-label="Période de la validation">${pill(PERIODES_V, periodeV, 'pv')}</div>
        ${nb ? `<ul class="val-liste">${lignes.join('')}</ul><p class="sous">Sur ${nb} jour${nb > 1 ? 's' : ''}.</p>` : "<p class=\"sous\">Pas encore de comptage.</p>"}
      </div>`;
    }
    redessinerCouv = () => {
      if (!estNiveau3()) { zone.innerHTML = ''; return; }
      if (!ANN || !EDITIONS.length) {
        zone.innerHTML = '<p class="sous"></p>'; etatAnnonces(zone.firstChild);
        if (essais < 8 && !(annChargees && !ANN)) { essais += 1; setTimeout(redessinerCouv, 700); }
        return;
      }
      const lignes = compter(), total = lignes.length, sans = lignes.filter((l) => l.n === 0).length, avec = total - sans;
      const tranches = TRANCHES.map(([min, max, lib]) => ({ lib, n: lignes.filter((l) => l.n >= min && l.n <= max).length }));
      const maxi = Math.max(1, ...tranches.map((t) => t.n)), couleur = plateforme === 'tout' ? 'var(--gold)' : `var(--c-${plateforme})`;
      const absentes = lignes.filter((l) => l.n === 0).sort((a, b) => coteDe(b.ed) - coteDe(a.ed) || a.ed.titre.localeCompare(b.ed.titre, 'fr'));
      const pill = (liste, actuel, cle) => liste.map(([v, lib]) => `<button type="button" data-${cle}="${v}" aria-pressed="${String(v) === String(actuel)}">${lib}</button>`).join('');
      const ligneEd = ({ ed }) => {
        const cote = coteDe(ed), num = ed.numero && !/^0+$/.test(ed.numero) ? ` n° ${esc(ed.numero)}` : '';
        return `<li><a href="etagere.html#fiche=${encodeURIComponent(ed.id)}">${esc(ed.titre)}</a><span class="meta">${esc(ed.serie)}${num} · ${esc(ed.version)}</span>${cote ? `<span class="couv-cote">${eur(cote)}</span>` : ''}</li>`;
      };
      zone.innerHTML = `<section class="couv" aria-label="Annonces par édition">
        ${blocValidation(pill)}
        <h3 class="couv-titre">Annonces par édition</h3>
        <div class="couv-choix" role="group" aria-label="Plateforme">${pill(PLATEFORMES, plateforme, 'pf')}</div>
        <div class="couv-choix" role="group" aria-label="Période">${pill(PERIODES, periode, 'pe')}</div>
        <p class="cp-bilan"><b>${avec}</b> éditions sur ${total} ont au moins une annonce (${total ? Math.round(100 * avec / total) : 0} %) · <b>${sans}</b> sans annonce</p>
        <ul class="couv-barres" aria-label="Nombre d'éditions selon leur nombre d'annonces">${tranches.map((t) => `<li><span class="couv-lib">${t.lib}</span><span class="couv-barre"><i style="width:${t.n ? Math.max(2, Math.round(100 * t.n / maxi)) : 0}%;background:${couleur}"></i></span><b>${t.n}</b></li>`).join('')}</ul>
        <h3 class="couv-titre">Éditions sans annonce (${sans}) <span class="sous">classées par cote</span></h3>
        ${sans ? `<ul class="couv-liste">${absentes.slice(0, affichees).map(ligneEd).join('')}</ul>${absentes.length > affichees ? `<button type="button" class="bouton bouton-clair" data-suite>Voir les ${absentes.length - affichees} autres</button>` : ''}` : '<p class="sous">Toutes les éditions ont au moins une annonce.</p>'}
      </section>`;
    };
    zone.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.pf) plateforme = b.dataset.pf;
      else if (b.dataset.pe) periode = Number(b.dataset.pe);
      else if (b.dataset.pv) periodeV = Number(b.dataset.pv);
      else if (b.hasAttribute('data-suite')) affichees += AFFICHEES;
      else return;
      if (b.dataset.pf || b.dataset.pe) affichees = AFFICHEES;
      redessinerCouv();
    });
  }
  initCouverture();
  // Analyse : trois sous-onglets (Affaires, Rythme, Marché), les Affaires d'abord
  function initSousOnglets() {
    const boutons = [...document.querySelectorAll('#an-nav [data-sous]')];
    if (!boutons.length) return;
    const montrer = (nom, focus) => {
      boutons.forEach((b) => { const actif = b.dataset.sous === nom; b.setAttribute('aria-selected', String(actif)); b.tabIndex = actif ? 0 : -1; if (actif && focus) b.focus(); });
      document.querySelectorAll('.an-pane').forEach((p) => { p.hidden = p.id !== 'an-' + nom; });
      if (nom === 'rythme') redessinerCapt();
      if (nom === 'couverture') chargerAnnonces().then(() => redessinerCouv());
    };
    boutons.forEach((b, i) => {
      b.addEventListener('click', () => montrer(b.dataset.sous));
      b.addEventListener('keydown', (e) => {
        const cible = { ArrowRight: boutons[(i + 1) % boutons.length], ArrowLeft: boutons[(i - 1 + boutons.length) % boutons.length], Home: boutons[0], End: boutons[boutons.length - 1] }[e.key];
        if (cible) { e.preventDefault(); montrer(cible.dataset.sous, true); }
      });
    });
  }
  initSousOnglets();
  // Annonces : lien et onglet réservés au niveau 3 (le rôle arrive après la connexion)
  let pepitesOuvertes = false, recuesOuvertes = false, analyseOuverte = false;
  function majAnnonces() {
    const super_ = estNiveau3(), niveau2 = estNiveau2();
    const replier = (onglet) => { if (onglet && onglet.getAttribute('aria-selected') === 'true') { const prix = document.querySelector('#rv-nav [data-pane="prix"]') || document.querySelector('#rv-nav [data-pane="pepites"]'); if (prix) prix.click(); } };
    const onglet = document.querySelector('#rv-nav [data-pane="annonces"]');
    if (onglet) { onglet.hidden = !super_; if (!super_) replier(onglet); }
    const indice = document.querySelector('#rv-nav [data-pane="indice"]');
    if (indice) { indice.hidden = !super_; if (!super_) replier(indice); }
    const analyse = document.querySelector('#rv-nav [data-pane="analyse"]');
    if (analyse) { analyse.hidden = !super_; if (!super_) replier(analyse); }
    const recues = document.querySelector('#rv-nav [data-pane="recues"]');
    if (recues) { recues.hidden = !niveau2; if (!niveau2) { const pep = document.querySelector('#rv-nav [data-pane="pepites"]'); if (recues.getAttribute('aria-selected') === 'true' && pep) pep.click(); } }
    const pep = document.querySelector('#rv-nav [data-pane="pepites"]');
    if (pep) {
      pep.hidden = !niveau2;
      if (!niveau2 && pep.getAttribute('aria-selected') === 'true') { const prix = document.querySelector('#rv-nav [data-pane="prix"]'); if (prix) prix.click(); }
    }
    if (niveau2 && (location.hash || '') === '#recues' && !recuesOuvertes) { recuesOuvertes = true; ouvrirOnglet('recues'); }          // lien de l'accueil
    const ancre = location.hash || '';
    if (super_ && ancre === '#rythme' && !analyseOuverte) { analyseOuverte = true; ouvrirOnglet('analyse'); const sous = document.getElementById('onglet-an-rythme'); if (sous) sous.click(); }          // lien « Voir la page Rythme » de l'accueil
    else if (super_ && (ancre === '#analyse' || ancre === '#captures-recues') && !analyseOuverte) { analyseOuverte = true; ouvrirOnglet('analyse'); }          // ancien lien « annonces captées par jour »
    else if (niveau2 && ancre === '#captures-recues' && !recuesOuvertes) { recuesOuvertes = true; ouvrirOnglet('recues'); }
    if (niveau2 && (location.hash || '') === '#pepites' && !pepitesOuvertes) { pepitesOuvertes = true; ouvrirOnglet('pepites'); }   // lien direct du menu du compte : le rôle arrive après le chargement
    restaurerOnglet();
    if (niveau2) chargerButin().then(() => { dessinerPepites(); dessinerRecues(); });
    if (niveau2) chargerAnnonces().then(() => { if (ANN && EDITIONS.length) afficher(); if (ANN && BUT) dessinerPepites(); dessinerRecues(); });
    else if (EDITIONS.length) afficher();
  }
  document.addEventListener('cdh-compte', majAnnonces);
  majAnnonces();


  // La barre d'onglets reste visible sous l'en-tête collant : on lui donne la hauteur réelle de l'en-tête
  const calerOnglets = () => { const h = document.querySelector('.haut'); if (h) document.documentElement.style.setProperty('--haut-h', Math.max(0, Math.round(h.getBoundingClientRect().bottom)) + 'px'); };   // le bas de l'en-tête change quand le bandeau se replie au défilement
  calerOnglets(); addEventListener('resize', calerOnglets); addEventListener('load', calerOnglets); addEventListener('scroll', calerOnglets, { passive: true });

  const JAQ = {}, RAR = {}, EDITEUR = {};
  fetch('data/historique.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((h) => { HISTO = h; const d = document.getElementById('rv-date'); if (d && h && h.dates.length) d.textContent = `Dernière publication des prix : ${jour(h.dates[h.dates.length - 1])}.`; if (EDITIONS.length) afficher(); });
  fetch('data/versions.json').then((r) => r.json()).then((v) => v.forEach((b) => { INFO_ED[b.id] = { livre: b.livre_id, isbn: b.isbn13 || '', version: b.version || '', mini: b.couverture || b.couverture_mini || '', editeur: (b.editeur || '').trim(), annee: b.annee || '', rarete: (b.rarete || {}).niveau || '' }; if (b.couverture) JAQ[b.id] = b.couverture; if (b.rarete) RAR[b.id] = b.rarete; EDITEUR[b.id] = (b.editeur || '').trim(); })).catch(() => {})
    .then(() => fetch('data/revue.json')).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((d) => {
    const par = new Map();
    d.forEach((l) => { if (!par.has(l.id)) par.set(l.id, { id: l.id, isbn: l.isbn, titre: l.titre, serie: l.serie, numero: l.numero, version: l.version, etats: {} }); par.get(l.id).etats[l.etat] = l; });
    EDITIONS = [...par.values()];
    // Une validation déjà reprise dans les données du site n'a plus besoin d'être transmise
    EDITIONS.forEach((ed) => ETATS.forEach(([cle]) => { const l = ed.etats[cle], k = cleDe(ed, cle); if (l && l.valide && LOC[k] && LOC[k].prix === l.publie) delete LOC[k]; }));
    sauver();
    $('#rv-serie').innerHTML = '<option value="">Toutes les séries</option>' + [...new Set(EDITIONS.map((e) => e.serie))].sort((a, b) => a.localeCompare(b, 'fr')).map((s) => `<option>${esc(s)}</option>`).join('');
    document.querySelectorAll('#rv-onglets button').forEach((b) => b.addEventListener('click', () => { vue = b.dataset.vue; limite = PAGE; afficher(); }));
    ['#rv-q', '#rv-serie', '#rv-fiab'].forEach((s) => $(s).addEventListener('input', () => { limite = PAGE; afficher(); }));
    $('#rv-plus').addEventListener('click', () => { limite += PAGE; afficher(); });
    $('#rv-csv').addEventListener('click', csv);
    $('#rv-envoyer').addEventListener('click', envoyer);
    afficher();
    dessinerPepites();                                     // les annonces peuvent arriver avant les éditions : on redessine les pépites quand elles sont là
    { const rc = document.getElementById('pane-recues'); if (ANN && rc && !rc.hidden) dessinerRecues(); }          // idem pour l'onglet Annonces reçues, s'il est ouvert
  }).catch(() => { $('#rv-liste').innerHTML = '<p class="erreur">Les données n\'ont pas pu être chargées.</p>'; });
})();
