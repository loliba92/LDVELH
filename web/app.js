(() => {
  'use strict';

  const REVENDEURS = { amazon: 'Amazon', fnac: 'Fnac', abebooks: 'AbeBooks', recyclivre: 'Recyclivre' };          // offres d'occasion des revendeurs (relevé du bot)
  const enLigne = (o) => o === 'leboncoin' || o === 'vinted' || o === 'librairie' || Object.hasOwn(REVENDEURS, o);          // en ligne tant que non signalée vendue : pas de date de relevé eBay

  const DONNEES = 'data/';
  const ETATS = [
    { k: 'convenable', court: 'Convenable', long: 'Convenable',
      def: 'Complet et lisible, mais marqué par l\'usage : plis, coins usés, dos passé.' },
    { k: 'bon', court: 'Bon état', long: 'Bon état',
      def: 'Complet, quelques marques du temps : coins légèrement frottés, pages un peu jaunies.' },
    { k: 'tres_bon', court: 'TBE', long: 'Très bon état',
      def: 'Presque comme à la parution : peu ou pas de traces de lecture. TBE signifie « très bon état ».' },
  ];
  const PAR_PAGE = 48;
  // Prix : toujours un chiffre après la virgule ; patrimoine et totaux : aucun (fmtE)
  const eur = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const eurEntier = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const fmt = (v) => (v == null ? '—' : eur.format(v));
  const fmtE = (v) => (v == null ? '—' : eurEntier.format(v));
  const fmtN = (x) => (Number.isInteger(x) ? String(x) : x.toLocaleString('fr-FR'));
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/['’]/g, ' ');
  const gv = (c) => (c && c.vendre ? { vendre: true } : {});            // le drapeau « à vendre » survit à tout changement d'état ou d'import
  const etatDe = (k) => ETATS.find((e) => e.k === k) || ETATS[1];
  const racine = (b) => b || null;
  // Rareté : d'après le nombre de tirages Gallimard, sinon les collections saisies sur collection-ldvelh.fr (voir pipeline/rarete.py) ; une information, elle ne modifie aucune cote
  const RARETE = { tres_rare: 'Très rare', rare: 'Rare', peu_courant: 'Peu courant', courant: 'Courant' };
  const pastilleRarete = (b) => (b.rarete && (b.rarete.niveau === 'rare' || b.rarete.niveau === 'tres_rare') ? `<span class="rarete rarete-${b.rarete.niveau}" title="${b.rarete.tirages ? 'Imprimé ' + b.rarete.tirages + ' fois par Gallimard' : 'Possédé par ' + b.rarete.pct + ' % des collections saisies sur collection-ldvelh.fr'}">${RARETE[b.rarete.niveau]}</span>` : '');
  const numero = (b) => (b.numero && !/^0+$/.test(b.numero) ? ` n° ${b.numero}` : '');

  let DATA = [];
  let HIST = null;
  let META = {};
  let VERSIONS = [];
  let limite = PAR_PAGE;
  let S = {};

  const defaut = () => ({
    q: '', serie: '', ed: '', amin: '', amax: '', pmin: '', pmax: '', vente: false, onglet: 'etagere', versions: new Set(VERSIONS),
    h: 'bon', vue: 'etagere', tri: 'serie', g: 'serie', mine: false, cherche: false, avendre: false, incoh: false, hors: false, archive: false,
  });

  /* ---------- Chargement ---------- */
  const PAGE = document.body.dataset.page || 'accueil';   // « accueil », « etagere » ou « collection »

  async function charger() {
    try {
      const [v, m, h] = await Promise.all([
        fetch(DONNEES + 'versions.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
        fetch(DONNEES + 'meta.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
        fetch(DONNEES + 'historique.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),      // facultatif : sans lui, pas de flèche
      ]);
      DATA = v; META = m; HIST = h;
    } catch (e) {
      const z = $('#resultats') || $('#hc-corps') || $('#coll-corps');
      if (z) z.innerHTML = '<p class="vide-global">Les données n\'ont pas pu être chargées. ' +
        'Ouvrez le guide depuis un serveur (par exemple <code>python -m http.server</code> dans le dossier <code>web</code>).</p>';
      return;
    }
    DATA.forEach((b) => { b._txt = norm([b.titre, b.livre, b.auteurs, b.isbn13, b.serie, b.editeur].join(' ')); });
    VERSIONS = [...new Set(DATA.map((b) => b.version))].sort();
    S = defaut();
    chargerColl(); chargerSouh(); COLL_PRET = true; document.dispatchEvent(new Event('cdh-collection-prete'));
    appPrete = true;
    if (PAGE === 'collection') { initPageCollection(); return; }
    if (PAGE === 'accueil') { initAccueil(); return; }
    construireRecherche();
    construireControles();
    lireAdresse();
    synchroniser();
    ouvrirDepuisAdresse();
    basculerSelecteur(!window.matchMedia('(max-width: 1000px)').matches);
    afficher();
    ouvrirInventaire();
  }

  // Du plus récent au plus ancien ; à date égale, le livre ajouté en dernier à la base passe devant (une correction de fiche le même jour ne le déclasse pas).
  // Les petites jaquettes de l'accueil et le tri « Derniers ajouts » (bouton « Voir tous ») utilisent ce même ordre : un livre vu parmi les derniers ajouts est le premier de la liste.
  let RANG = null;                                                    // rang de chaque édition dans la base, calculé une fois les données chargées
  const parRecence = (a, b) => {
    if (!RANG) RANG = new Map(DATA.map((x, i) => [x.id, i]));
    return (b.maj || '').localeCompare(a.maj || '') || (RANG.get(b.id) - RANG.get(a.id));
  };

  /* ---------- En-tête : chiffres et éventail de jaquettes ---------- */
  function construireHero() {
    chiffresHero();
    // Livres annoncés (parution à venir) : de quoi donner envie de les précommander chez un libraire
    const aVenir = DATA.filter((b) => b.parution).sort((x, y) => x.parution.localeCompare(y.parution) || x.titre.localeCompare(y.titre, 'fr')).slice(0, 6);
    if (aVenir.length && $('#ap-liste')) {
      const jourCourt = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
      $('#ap-titre').textContent = `À paraître (${aVenir.length})`;
      $('#ap-liste').innerHTML = aVenir.map((b) => `<li><button type="button" class="bouton-lien" data-id="${esc(b.id)}">${esc(b.titre)}</button><span class="sous"> · ${esc(b.serie)} · ${esc(jourCourt(b.parution))}</span></li>`).join('');
      $('#ap-liste').addEventListener('click', (e) => { const x = e.target.closest('[data-id]'); if (x) ouvrirFiche(x.dataset.id); });
      $('#hero-aparaitre').hidden = false;
    }
    // Derniers livres ajoutés à la base : petites couvertures cliquables, et accès au tri « Derniers ajouts »
    const dates = DATA.map((b) => b.maj).filter(Boolean).sort();
    if (dates.length && dates[0] !== dates[dates.length - 1]) {
      const vus = new Set();
      const recents = DATA.filter((b) => b.maj && !b.parution).sort(parRecence).filter((b) => (vus.has(b.livre_id) ? false : vus.add(b.livre_id))).slice(0, 8);      // une couverture par livre
      if (recents.length) {
        $('#hero-ajouts-liste').innerHTML = recents.map((b) => `<button type="button" class="ajout-mini" data-id="${esc(b.id)}" title="${esc(b.titre)} · ${esc(b.serie)}" aria-label="${esc(b.titre)}, ${esc(b.serie)}">${b.couverture ? `<img src="${esc(b.couverture)}" alt="" loading="lazy" width="80" height="120">` : `<span class="ajout-vide" aria-hidden="true">${esc((b.serie && b.serie !== 'Non classée' ? b.serie : b.titre || '?').trim().charAt(0).toUpperCase())}</span>`}</button>`).join('');
        $('#hero-ajouts-liste').addEventListener('click', (e) => { const x = e.target.closest('[data-id]'); if (x) ouvrirFiche(x.dataset.id); });
        $('#hero-ajouts-tous').addEventListener('click', () => { location.href = 'etagere.html#tri=recent'; });
        $('#hero-ajouts').hidden = false;
      }
    }
    // La recherche de l'accueil ouvre l'étagère, déjà filtrée
    $('#hero-recherche').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#h-q').value.trim();
      location.href = 'etagere.html' + (q ? '#' + new URLSearchParams({ q }) : '');
    });
  }
  const chiffresHero = () => { $('#chiffres-hero').textContent = `${META.nb_versions} éditions · ${META.nb_livres} livres · ${META.nb_series} séries`; };
  // Les dés de l'accueil : ils roulent, puis la fiche d'un livre pris au hasard s'ouvre
  function brancherDes() {
    const des = $('#des');
    des.addEventListener('click', () => {
      if (des.classList.contains('roule')) return;
      const choix = DATA.filter((b) => b.couverture), b = choix[Math.floor(Math.random() * choix.length)];
      des.classList.add('roule');
      setTimeout(() => { des.classList.remove('roule'); ouvrirFiche(b.id); }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600);
    });
  }
  function initAccueil() {
    construireHero();
    brancherDes();
    brancherParcours();
    brancherFermeture();
    if (window.Compte && window.Compte.pret()) window.Compte.accueillir();
    afficher();
    ouvrirInventaire();
  }
  function ouvrirInventaire() {                                       // lien « Inventaire » des pages annexes
    if (!new URLSearchParams(location.search).has('inventaire')) return;
    history.replaceState(null, '', location.pathname + location.hash);
    ouvrirParcours();
  }
  // Recherche en tête de l'étagère
  function construireRecherche() {
    chiffresHero();
    // La croix du champ (ou l'effacement du texte) retire aussitôt le filtre : l'étagère n'attend pas un nouveau clic sur « Chercher »
    $('#h-q').addEventListener('input', (e) => { if (!e.target.value && S.q) { S.q = ''; synchroniser(); changer(); } });
    $('#hero-recherche').addEventListener('submit', (e) => {
      e.preventDefault();
      S.q = $('#h-q').value.trim(); S.onglet = 'etagere';
      synchroniser(); changer();
      const r = $('#resultats');                                         // on descend jusqu'aux titres trouvés, pas seulement jusqu'au bloc des filtres
      (r || $('#recherche')).scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    });
  }

  /* ---------- Contrôles ---------- */
  const compter = (cle, vide) => {
    const m = new Map();
    DATA.forEach((b) => { const k = b[cle] ?? vide; m.set(k, (m.get(k) || 0) + 1); });
    return m;
  };
  const anneeMediane = (v) => {
    const a = DATA.filter((b) => b.version === v && b.annee).map((b) => b.annee).sort((x, y) => x - y);
    return a.length ? a[Math.floor(a.length / 2)] : null;
  };

  // Quand on choisit une série (pastille, groupe) qui n'est pas de l'éditeur déjà choisi, l'éditeur est retiré
  function accorderEditeur() {
    if (S.ed && S.serie && !DATA.some((b) => b.serie === S.serie && (b.editeur || 'Non renseigné') === S.ed)) S.ed = '';
  }

  // Les séries proposées sont celles de l'éditeur choisi (toutes si aucun éditeur) ; la série choisie reste si elle en fait partie
  function remplirSeries() {
    const m = new Map();
    DATA.forEach((b) => { if (!S.ed || (b.editeur || 'Non renseigné') === S.ed) m.set(b.serie, (m.get(b.serie) || 0) + 1); });
    if (S.serie && !m.has(S.serie)) S.serie = '';
    $('#f-serie').innerHTML = '<option value="">Toutes les séries</option>' +
      [...m].sort((a, b) => a[0].localeCompare(b[0], 'fr')).map(([k, n]) => `<option value="${esc(k)}">${esc(k)} (${n})</option>`).join('');
    $('#f-serie').value = S.serie;
  }

  function construireControles() {
    remplirSeries();
    $('#f-ed').innerHTML = '<option value="">Tous les éditeurs</option>' +
      [...compter('editeur', 'Non renseigné')].sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `<option value="${esc(k)}">${esc(k)} (${n})</option>`).join('');
    const annees = [...new Set(DATA.map((b) => b.annee).filter(Boolean))].sort((a, b) => a - b);
    const opt = (v) => `<option value="${v}">${v}</option>`;
    $('#f-amin').innerHTML = '<option value="">Début</option>' + annees.map(opt).join('');
    $('#f-amax').innerHTML = '<option value="">Fin</option>' + annees.map(opt).join('');

    const nb = compter('version');
    $('#f-versions').innerHTML = '<option value="">Toutes les éditions</option>' +
      VERSIONS.map((v) => `<option value="${esc(v)}">Édition ${esc(v)} (${nb.get(v)})</option>`).join('') +
      '<option value="multi" hidden disabled>Plusieurs éditions</option>';

    $('#h-etats').innerHTML = ETATS.map((e) =>
      `<label><input type="radio" name="h-etat" value="${e.k}"><span>${e.court}</span></label>`).join('');

    $('#f-q').addEventListener('input', (e) => { S.q = e.target.value; changer(); });
    $('#f-serie').addEventListener('change', (e) => { S.serie = e.target.value; changer(); });
    $('#f-ed').addEventListener('change', (e) => { S.ed = e.target.value; remplirSeries(); changer(); });
    $('#f-amin').addEventListener('change', (e) => { S.amin = e.target.value; changer(); });
    $('#f-amax').addEventListener('change', (e) => { S.amax = e.target.value; changer(); });
    $('#f-pmin').addEventListener('input', (e) => { S.pmin = e.target.value; changer(); });
    $('#f-pmax').addEventListener('input', (e) => { S.pmax = e.target.value; changer(); });
    $('#f-vente').addEventListener('change', (e) => { S.vente = e.target.checked; changer(); });
    $('#f-incoh').addEventListener('change', (e) => { S.incoh = e.target.checked; changer(); });
    $('#f-hors').addEventListener('change', (e) => { S.hors = e.target.checked; changer(); if (S.hors) chargerAnnonces().then((a) => { annIndispo = !a; changer(); }); });
    $('#f-archive').addEventListener('change', (e) => { S.archive = e.target.checked; changer(); });
    $('#f-mine').addEventListener('change', (e) => { S.mine = e.target.checked; if (S.mine) { S.cherche = false; S.avendre = false; } synchroniser(); changer(); });
    document.querySelectorAll('#f-coll input').forEach((r) => r.addEventListener('change', (e) => { if (e.target.checked) { S.mine = e.target.value === 'mine'; S.cherche = e.target.value === 'cherche'; S.avendre = e.target.value === 'vendre'; synchroniser(); changer(); } }));
    brancherParcours();
    $('#f-versions').addEventListener('change', (e) => {
      S.versions = new Set(e.target.value ? [e.target.value] : VERSIONS);
      changer();
    });
    $('#h-etats').addEventListener('change', (e) => { S.h = e.target.value; $('#prix-etat').textContent = `en ${etatDe(S.h).long.toLowerCase()}`; ecrireAdresse(); afficher(); });
    $('#f-vue').addEventListener('change', (e) => { S.vue = e.target.value; changer(); });
    $('#f-tri').addEventListener('change', (e) => { S.tri = e.target.value; changer(); });
    $('#f-groupe').addEventListener('change', (e) => { S.g = e.target.value; changer(); });
    brancherHisto();
    brancherOnglets();
    $('#reinit').addEventListener('click', () => { const { h, vue, tri, g, onglet } = S; S = { ...defaut(), h, vue, tri, g, onglet }; synchroniser(); changer(); });
    $('#bascule').addEventListener('click', () => basculerSelecteur());
    brancherFermeture();
    window.addEventListener('hashchange', () => {
      const h = location.hash.slice(1);
      if (h && !h.includes('=')) return;      // simple ancre de section (#cote, #apropos…) : les filtres restent
      lireAdresse(); synchroniser(); afficher();
    });
    let attente;
    // Seule une variation de largeur redessine : l'ouverture du clavier virtuel ne change que la hauteur et ferait perdre le champ en cours de saisie
    let largeurVue = innerWidth;
    window.addEventListener('resize', () => { if (innerWidth === largeurVue) return; largeurVue = innerWidth; clearTimeout(attente); attente = setTimeout(afficher, 150); });
  }

  function brancherFermeture() {
    $('#fiche').addEventListener('click', (e) => { if (e.target === $('#fiche')) $('#fiche').close(); });
    $('#fiche').addEventListener('close', () => { inviterApresFiches(); if (RETOUR_PAGE) { const v = RETOUR_PAGE; RETOUR_PAGE = ''; location.replace(v); return; } const id = RETOUR_FICHE; RETOUR_FICHE = ''; if (!id) return; setTimeout(() => { const el = document.querySelector(`[data-id="${id.replace(/"/g, '')}"]`); if (el) el.focus({ preventScroll: true }); }, 0); });
  }

  function synchroniser() {
    $('#f-q').value = S.q; if ($('#h-q')) $('#h-q').value = S.q; $('#f-ed').value = S.ed; remplirSeries();
    $('#f-amin').value = S.amin; $('#f-amax').value = S.amax; $('#f-pmin').value = S.pmin; $('#f-pmax').value = S.pmax;
    $('#prix-etat').textContent = `en ${etatDe(S.h).long.toLowerCase()}`;
    $('#f-vente').checked = S.vente; $('#f-mine').checked = S.mine; $('#f-incoh').checked = S.incoh; $('#f-hors').checked = S.hors; $('#f-archive').checked = S.archive;
    document.querySelectorAll('#f-coll input').forEach((r) => { r.checked = r.value === (S.avendre ? 'vendre' : S.cherche ? 'cherche' : S.mine ? 'mine' : 'tous'); });
    $('#f-tri').value = S.tri; $('#f-groupe').value = S.g;
    $('#f-versions').value = S.versions.size === VERSIONS.length ? '' : S.versions.size === 1 ? [...S.versions][0] : 'multi';
    document.querySelectorAll('#h-etats input').forEach((i) => { i.checked = i.value === S.h; });
    document.querySelectorAll('#f-vue input').forEach((i) => { i.checked = i.value === S.vue; });
  }

  function changer() { limite = PAR_PAGE; ecrireAdresse(); afficher(); }
  // Les notes des livres arrivent après le premier affichage (et changent quand quelqu'un note) : l'étagère se redessine
  let minuteNotes = null;
  document.addEventListener('cdh-notes', () => { clearTimeout(minuteNotes); minuteNotes = setTimeout(() => { if (PAGE === 'etagere' && S.q !== undefined) afficher(); }, 200); });

  function nbFiltres() {
    return [S.q.trim(), S.serie, S.ed, S.amin || S.amax, S.pmin !== '' || S.pmax !== '', S.vente, S.mine, S.cherche, S.avendre, S.incoh, S.hors, S.archive, S.versions.size !== VERSIONS.length].filter(Boolean).length;
  }
  function resumeFiltres() {
    const t = [];
    if (S.q.trim()) t.push(`« ${S.q.trim()} »`);
    if (S.serie) t.push(S.serie);
    if (S.ed) t.push(S.ed);
    if (S.amin || S.amax) t.push(S.amin && S.amax ? (S.amin === S.amax ? S.amin : `${S.amin}–${S.amax}`) : (S.amin ? `depuis ${S.amin}` : `jusqu'en ${S.amax}`));
    if (S.pmin !== '' || S.pmax !== '') t.push(libTranche(S.pmin, S.pmax));
    if (S.versions.size !== VERSIONS.length) t.push([...S.versions].sort().join(', ') || 'aucune édition');
    if (S.vente) t.push('encore en vente');
    if (S.mine) t.push('ma collection');
    if (S.cherche) t.push('à trouver');
    if (S.avendre) t.push('à vendre');
    if (S.hors) t.push('cote au-dessus des annonces');
    return t.join(' · ');
  }
  function basculerSelecteur(ouvert) {
    const f = $('#formulaire');
    const voir = ouvert === undefined ? f.hidden : ouvert;
    f.hidden = !voir;
    $('#bascule').textContent = voir ? 'Masquer' : 'Afficher';
    $('#bascule').setAttribute('aria-expanded', String(voir));
    majResume();
  }
  function majResume() {
    const r = resumeFiltres();
    $('#resume').textContent = r;
    $('#resume').hidden = !r || !$('#formulaire').hidden;
  }

  /* ---------- Adresse partageable ---------- */
  function ecrireAdresse() {
    const p = new URLSearchParams();
    const d = defaut();
    if (S.q) p.set('q', S.q);
    if (S.serie) p.set('serie', S.serie);
    if (S.ed) p.set('ed', S.ed);
    if (S.amin) p.set('amin', S.amin);
    if (S.amax) p.set('amax', S.amax);
    if (S.pmin !== '') p.set('pmin', S.pmin);
    if (S.pmax !== '') p.set('pmax', S.pmax);
    if (S.vente) p.set('vente', '1');
    if (S.mine) p.set('mine', '1');
    if (S.cherche) p.set('cherche', '1');
    if (S.avendre) p.set('avendre', '1');
    if (S.versions.size !== d.versions.size) p.set('v', [...S.versions].join(','));
    if (S.h !== 'bon') p.set('h', S.h);
    if (S.vue !== 'etagere') p.set('vue', S.vue);
    if (S.tri !== 'serie') p.set('tri', S.tri);
    if (S.g !== 'serie') p.set('g', S.g);
    if (S.onglet !== 'etagere') p.set('onglet', S.onglet);
    const h = p.toString();
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }
  // Fiche ouverte depuis la page Annonces : à la fermeture, on retourne sur cette page (filtres et position remis par la page)
  let RETOUR_PAGE = '';
  try { if (/#fiche=/.test(location.hash)) RETOUR_PAGE = sessionStorage.getItem('cdh-retour-fiche') || ''; sessionStorage.removeItem('cdh-retour-fiche'); } catch (e) { /* sans stockage : retour à l'étagère */ }
  let FICHE_URL = '', CORR_URL = false;     // « #fiche=<id>&corriger=1 » : ouvre la fiche (et son bloc « Corriger la fiche » pour un niveau2)
  function lireAdresse() {
    const p = new URLSearchParams(location.hash.slice(1));
    FICHE_URL = p.get('fiche') || ''; CORR_URL = p.get('corriger') === '1';
    S = defaut();
    S.q = p.get('q') || ''; S.serie = p.get('serie') || ''; S.ed = p.get('ed') || '';
    S.amin = p.get('amin') || ''; S.amax = p.get('amax') || ''; S.pmin = p.get('pmin') || ''; S.pmax = p.get('pmax') || ''; S.vente = p.get('vente') === '1'; S.mine = p.get('mine') === '1'; S.cherche = p.get('cherche') === '1'; S.avendre = p.get('avendre') === '1';
    if (p.has('v')) S.versions = new Set(p.get('v').split(',').filter((v) => VERSIONS.includes(v)));
    if (ETATS.some((e) => e.k === p.get('h'))) S.h = p.get('h');
    if (['etagere', 'liste', 'groupe'].includes(p.get('vue'))) S.vue = p.get('vue');
    if (['serie', 'recent', 'titre', 'annee', 'cher', 'pascher'].includes(p.get('tri'))) S.tri = p.get('tri');
    if (['serie', 'version', 'annee', 'decennie', 'editeur'].includes(p.get('g'))) S.g = p.get('g');
    if (['cote', 'etagere'].includes(p.get('onglet'))) S.onglet = p.get('onglet');
  }

  /* ---------- Calculs ---------- */
  const libTranche = (mini, maxi) => (mini !== '' && maxi !== '' ? `${fmtN(+mini)} à ${fmtN(+maxi)} €` : (mini !== '' ? `à partir de ${fmtN(+mini)} €` : `moins de ${fmtN(+maxi)} €`));
  // Recherche de l'accueil et de l'étagère : ISBN à 13 ou 10 chiffres, avec ou sans tirets, sinon tous les mots, dans n'importe quel ordre
  function correspond(saisie) {
    const q = norm(saisie).trim();
    if (!q) return () => true;
    const isbn = versIsbn13(saisie);
    if (isbn) return (b) => b.isbn13 === isbn;
    const debut = q.replace(/[\s-]/g, '');
    if (/^\d{5,}$/.test(debut)) return (b) => (b.isbn13 || '').includes(debut);      // ISBN en cours de saisie
    const mots = q.replace(/(^|\s)n\s*°\s*(?=\d)/g, ' ').split(/\s+/).filter((m) => /[a-z0-9]/.test(m));
    if (!mots.length) return (b) => b._txt.includes(q);
    const tests = mots.map((m) => {
      if (!/^\d{1,4}$/.test(m)) return (b) => b._txt.includes(m);
      const nombre = new RegExp('(^|[^a-z0-9])' + m);                                     // un nombre court se lit en début de mot, jamais au milieu d'un ISBN
      return (b) => String(b.numero || '').startsWith(m) || nombre.test(b._txt);
    });
    return (b) => tests.every((f) => f(b));
  }
  function filtrer(avecPrix = true) {
    const trouve = correspond(S.q);
    const k = etatDe(S.h).k;
    const pmin = avecPrix && S.pmin !== '' && !cotesMasquees() ? +S.pmin : null;
    const pmax = avecPrix && S.pmax !== '' && !cotesMasquees() ? +S.pmax : null;
    const amin = S.amin ? +S.amin : null;
    const amax = S.amax ? +S.amax : null;
    return DATA.filter((b) =>
      trouve(b) && (!S.serie || b.serie === S.serie) && S.versions.has(b.version) &&
      (!S.ed || (b.editeur || 'Non renseigné') === S.ed) &&
      (amin === null || (b.annee && b.annee >= amin)) && (amax === null || (b.annee && b.annee <= amax)) &&
      (!S.vente || b.en_vente === 1) && (!S.incoh || !estNiveau3() || incoherence(b)) && (!S.hors || !estNiveau3() || horsMarche(b)) && (!S.archive || !estNiveau3() || estSansRevision(b)) && (!S.mine || COLL[b.id]) && (!S.cherche || (SOUH[b.id] && !COLL[b.id])) && (!S.avendre || (COLL[b.id] && COLL[b.id].vendre)) &&
      ((pmin === null && pmax === null) || (b.prix[k] != null && (pmin === null || b.prix[k] >= pmin) && (pmax === null || b.prix[k] < pmax))));
  }
  function stat(liste, k) {
    const v = liste.map((b) => b.prix[k]).filter((x) => x != null).sort((a, b) => a - b);
    if (!v.length) return { n: 0 };
    const somme = v.reduce((a, b) => a + b, 0);
    const m = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
    return { n: v.length, avg: somme / v.length, min: v[0], max: v[v.length - 1], med: m };
  }
  /* Nature des prix : « archives » (ancien relevé) ou prix actuels (annonces, ventes) pour une partie des éditions */
  const nbActuels = () => META.nb_prix_actuels || 0;
  const prixAnciens = () => nbActuels() === 0;
  const infoPrix = (b, k) => (b.prix_info && b.prix_info[k]) || null;
  // Cohérence des cotes : un état supérieur ne vaut jamais moins qu'un inférieur ; convenable proche du bon état, ou très bon état plus de 2 fois le bon état
  function incoherence(b) {
    const p = Object.fromEntries(Object.entries(b.prix || {}).filter(([, x]) => x != null));
    const { convenable: c, bon: bo, tres_bon: t } = p;
    if (c != null && bo != null && t != null && !(c <= bo && bo <= t)) return 'un état supérieur vaut moins qu\'un état inférieur';
    if (c != null && bo != null && c > 0.9 * bo) return 'convenable presque aussi cher que le bon état';
    if (bo != null && t != null && t > 2 * bo) return 'très bon état plus de deux fois le bon état';
    return null;
  }
  // Aucun prix révisé : tous les états connus viennent des archives (ancienne cote), aucun relevé ni validation
  const estSansRevision = (b) => {
    const ks = ETATS.map((e) => e.k).filter((k) => b.prix[k] != null);
    return ks.length > 0 && ks.every((k) => { const i = infoPrix(b, k); return !i || i.source === 'archives'; });
  };
  const estActuel = (i) => !!i && i.source !== 'archives';
  const NATURES = { annonces: 'annonce', ventes: 'vente', rachats: 'rachat' };
  const dateCourte = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  // Mention sous chaque prix : « relevé » s'il vient d'annonces ou de ventes, « estimé » s'il est calculé ou d'archives, « validé » s'il est confirmé à la main
  function originePrix(b, k) {
    const i = infoPrix(b, k);
    if (b.prix[k] == null) return '';
    if (i && i.valide) return 'validé';
    return estActuel(i) && !i.neuf && !i.deduit && !i.repartition && !i.recalibre && !i.ajuste ? 'relevé' : 'estimé';
  }
  function legendePrix(b, k) {
    const i = infoPrix(b, k);
    if (b.prix[k] == null) return '';
    const aligne = i && i.ajuste ? ' Alignée sur l\'état inférieur : un état supérieur ne vaut jamais moins qu\'un état inférieur.' : '';
    if (i && i.neuf) return `Édition encore en vente neuve : un exemplaire en très bon état est coté à 70 % du prix du neuf (le prix éditeur), car l'acheteur garde l'option du neuf. Les autres états en sont déduits (bon état ≈ 60 %, convenable ≈ 40 %).`;
    if (i && i.valide) return `Prix validé par le guide le ${dateCourte(i.date)}${i.decision === 'corrige' ? ' (corrigé à la main)' : ' (confirmé)'} : il prime sur les annonces et les archives.`;
    if (i && i.repartition) return `Prix réparti entre les trois états d'après les annonces actuelles de cette édition (convenable ≈ 40 %, bon état ≈ 60 % du très bon état), ${i.nb} annonce${i.nb > 1 ? 's' : ''} relevée${i.nb > 1 ? 's' : ''} au ${dateCourte(i.date)} · confiance ${i.confiance}.${aligne}`;
    if (i && i.deduit) return `Prix estimé d'après les autres états de cette édition (convenable ≈ 40 %, bon état ≈ 60 % du très bon état) : une estimation, pas un relevé.${aligne}`;
    if (i && i.recalibre) return `Cote d'archives remise à niveau : le modèle a appris l'écart entre les archives et les annonces actuelles. C'est une estimation, pas un relevé.${aligne}`;
    if (!estActuel(i)) return `Cote d'archives (ancien relevé) : un ordre de grandeur.${aligne}`;
    const mot = NATURES[i.nature] || 'observation';
    const base = `${i.nb} ${mot}${i.nb > 1 ? 's' : ''} relevée${i.nb > 1 ? 's' : ''} au ${dateCourte(i.date)}`;
    return `${base} · confiance ${i.confiance}.${aligne}`;
  }
  // Prix éditeur des éditions encore en vente (fiche du livre chez Gallimard Jeunesse) ou, à défaut, prix à la parution (notice BnF)
  function blocNeuf(b) {
    const e = b.prix_editeur;
    if (!e) return '';
    if (e.source === 'editeur') return `<p class="sous prix-neuf">Prix du neuf : <strong>${fmt(e.prix)}</strong> (prix éditeur en librairie, relevé au ${dateCourte(e.date)})${e.parution ? `. À la parution : ${fmt(e.parution)} (notice de la BnF)` : ''}.</p>`;
    return `<p class="sous prix-neuf">Prix éditeur à la parution : <strong>${e.devise === 'EUR' ? fmt(e.prix) : String(e.prix).replace('.', ',') + ' F'}</strong> (notice de la BnF).</p>`;
  }
  function texteEstimation() {          // texte fixe : il ne dépend ni de la collection ni de l'état des relevés
    return "Estimation indicative d'après les cotes du guide.";
  }

  /* ---------- Affichage général ---------- */
  // Onglets « Cote de la sélection » / « Sur l'étagère » : un seul panneau à la fois, sans défilement
  // Après la cinquième fiche consultée (une fois par visite, au plus une fois par mois), à la fermeture de la fiche : une invitation fermable à se connecter
  function inviterApresFiches() {
    if (!sansCompte() || !window.Compte) return;
    try {
      const vus = JSON.parse(sessionStorage.getItem('cdh-fiches-vues') || '[]');
      if (vus.length < 5 || sessionStorage.getItem('cdh-invite-vue')) return;
      if (Date.now() - (+localStorage.getItem('cdh-invite-fiches') || 0) < 30 * 86400000) return;
      sessionStorage.setItem('cdh-invite-vue', '1'); localStorage.setItem('cdh-invite-fiches', String(Date.now()));
      setTimeout(() => window.Compte.inviter(), 400);
    } catch (e) { /* stockage indisponible : pas d'invitation */ }
  }
  function appliquerOnglet() {
    ['cote', 'etagere'].forEach((n) => {
      const on = S.onglet === n;
      $('#' + n).hidden = !on;
      $('#onglet-' + n).setAttribute('aria-selected', String(on));
      $('#onglet-' + n).tabIndex = on ? 0 : -1;
    });
  }
  function choisirOnglet(n, focus) {
    if (S.onglet === n) return;
    S.onglet = n; ecrireAdresse(); afficher();
    if (focus) $('#onglet-' + n).focus();
  }
  function brancherOnglets() {
    const ordre = ['etagere', 'cote'];
    ordre.forEach((n) => $('#onglet-' + n).addEventListener('click', () => choisirOnglet(n)));
    $('.onglets-vue').addEventListener('keydown', (e) => {
      const i = ordre.indexOf(S.onglet);
      const cible = { ArrowRight: ordre[(i + 1) % 2], ArrowLeft: ordre[(i + 1) % 2], Home: ordre[0], End: ordre[1] }[e.key];
      if (cible) { e.preventDefault(); choisirOnglet(cible, true); }
    });
  }

  function afficher() {
    if (PAGE === 'collection') { afficherCollection(); return; }
    appliquerMasqueCotes();
    if (PAGE === 'accueil') { afficherCollection(); afficherPied(); return; }
    if ($('#legende-niveaux')) { $('#legende-niveaux').hidden = !cotesMasquees() || S.vue === 'groupe'; $('#legende-niveaux').innerHTML = `<span class="niveaux">${LEGENDE_NIVEAUX}</span>Les prix estimés sont réservés aux comptes connectés.`; }
    appliquerOnglet();
    const liste = filtrer();
    const nf = nbFiltres();
    $('#nb-filtres').textContent = nf ? String(nf) : '';
    $('#reinit').hidden = !nf;
    if ($('#aide-cartes')) $('#aide-cartes').hidden = S.vue !== 'etagere' || (!cotesMasquees() && Object.keys(COLL).length > 0);      // l'aide disparaît dès le premier livre ajouté
    $('#nb-filtres').setAttribute('aria-label', nf ? `${nf} filtre${nf > 1 ? 's' : ''} actif${nf > 1 ? 's' : ''}` : '');
    majResume();
    $('#compte').textContent = `${liste.length} livre${liste.length > 1 ? 's' : ''} sur ${DATA.length}`;
    $('#nb-onglet').textContent = String(liste.length);
    majHorsLot(liste);
    majIncohLot(liste);
    afficherCote(liste);
    afficherTemps(liste);
    afficherHisto();
    afficherCollection();
    $('#bloc-tri').hidden = S.vue === 'groupe';
    $('#bloc-groupe').hidden = S.vue !== 'groupe';
    if (!liste.length) {
      $('#resultats').innerHTML = '<p class="vide-global">Aucun livre ne répond à ces critères. Élargissez la sélection ou effacez un filtre.' + (window.Relais && window.Relais.configure() ? ' Un livre manque au guide ? <a href="ajouter.html">Ajouter le livre</a>.' : '') + '</p>';
    } else if (S.vue === 'etagere') {
      afficherEtagere(liste);
    } else if (S.vue === 'liste') {
      afficherListe(liste);
    } else {
      afficherGroupes(liste);
    }
    if (S.mine && !liste.length && !Object.keys(COLL).length) {
      $('#resultats').innerHTML = '<p class="vide-global">Votre collection est vide. Touchez C, BE ou TBE sous une jaquette pour y ajouter un livre.</p>';
    }
    if (S.cherche && !liste.length) {
      $('#resultats').innerHTML = '<p class="vide-global">Aucun livre à trouver. Sur une fiche, appuyez sur « À trouver » pour l\'ajouter ici.</p>';
    }
    if (S.avendre && !liste.length) {
      $('#resultats').innerHTML = '<p class="vide-global">Aucun livre à vendre. Dans « Ma collection », touchez « À vendre » sous un exemplaire pour le placer ici.</p>';
    }
    afficherPied();
  }

  /* ---------- Cote : sceau et chiffres ---------- */
  function appliquerMasqueCotes() {
    const m = cotesMasquees();
    document.body.classList.toggle('cotes-masquees', m);
    if ($('#f-incoh')) $('#f-incoh').closest('label').hidden = !estNiveau3();
    if ($('#f-hors')) $('#f-hors').closest('label').hidden = !estNiveau3();
    if ($('#f-archive')) $('#f-archive').closest('label').hidden = !estNiveau3();
    if (!m) return;
    if (S.onglet === 'cote') S.onglet = 'etagere';
    S.mine = false; S.cherche = false; S.avendre = false;               // filtres de collection : réservés aux comptes
  }
  function afficherCote(liste) {
    if (cotesMasquees()) { ['#sceau', '#stats', '#trois'].forEach((q) => { const n = $(q); if (n) n.innerHTML = ''; }); return; }
    const e = etatDe(S.h);
    const st = stat(liste, e.k);
    $('#sceau').setAttribute('aria-label', st.n ? `Prix moyen en ${e.long.toLowerCase()} : ${fmt(st.avg)}` : 'Aucun prix pour cette sélection');
    $('#sceau').innerHTML = st.n
      ? `<span class="sceau-lib">Prix moyen</span><span class="sceau-prix">${fmt(st.avg)}</span><span class="sceau-etat">${esc(e.long.toLowerCase())}</span>`
      : '<span class="sceau-lib">Prix moyen</span><span class="sceau-prix">—</span><span class="sceau-etat">aucun prix</span>';
    $('#etat-def').textContent = e.def;
    $('#stats').innerHTML = st.n
      ? `<div><dt>Médiane</dt><dd>${fmt(st.med)}</dd></div>` +
        `<div><dt>Fourchette</dt><dd>${fmt(st.min)}<small>à ${fmt(st.max)}</small></dd></div>` +
        `<div><dt>Exemplaires chiffrés</dt><dd>${st.n}<small>sur ${liste.length} livres</small></dd></div>`
      : '<div><dt>Médiane</dt><dd>—</dd></div><div><dt>Fourchette</dt><dd>—</dd></div><div><dt>Exemplaires chiffrés</dt><dd>0</dd></div>';
    $('#trois').innerHTML = 'Pour comparer : ' + ETATS.map((x) => {
      const s = stat(liste, x.k);
      return `<span class="nowrap">${x.k === 'tres_bon' ? '<abbr title="Très bon état">TBE</abbr>' : x.court} <b>${s.n ? fmt(s.avg) : '—'}</b></span>`;
    }).join(' · ');
  }

  /* ---------- Cote dans le temps : fiche d'un livre et sélection de l'étagère ---------- */
  const jourCourt = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  function phraseCote(nom, v0, v1, depuis) {
    const pct = v1 / v0 - 1;
    return Math.abs(pct) < 0.005 ? `${nom} stable depuis le ${jourCourt(depuis)} : ${fmt(v1)}.` : `${fmt(v0)} le ${jourCourt(depuis)}, ${fmt(v1)} aujourd'hui (${pct > 0 ? '+' : '−'}${(Math.abs(pct) * 100).toFixed(1).replace('.', ',')}\u00a0%).`;
  }
  // Deux courbes aux dates des relevés : la principale (trait et points) et le repère (pointillé, facultatif), en échelle logarithmique
  function courbeCote(mine, repere, libelle) {
    const D = HIST.dates, tous = [...mine, ...repere].filter((v) => v != null), maxi = Math.max(...tous), mini = Math.min(...tous);
    const W = 350, H = 150, gx = 40, gy = 12, gb = 26, dr = 12;
    // Courbe seule : l'échelle va du prix le plus bas au plus haut, avec un écart d'au moins 1 %
    const milieu = Math.log(mini * maxi) / 2, demi = Math.max(Math.log(maxi / mini) / 2, 0.005) * 1.1;
    const [lo, hi] = repere.length ? [Math.log(mini * 0.9), Math.log(maxi * 1.1)] : [milieu - demi, milieu + demi];
    const X = (i) => gx + (i / (D.length - 1)) * (W - gx - dr), Y = (v) => gy + (H - gy - gb) * (1 - (Math.log(v) - lo) / (hi - lo));
    const trace = (l) => l.map((v, i) => (v == null ? '' : `${i && l[i - 1] != null ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`)).join('');
    return `<svg class="fp-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(libelle)}">`
      + `<line x1="${gx}" x2="${W - dr}" y1="${H - gb}" y2="${H - gb}" class="fp-gr"/>`
      + `${repere.length ? `<path d="${trace(repere)}" class="fp-l-med"/>` : ''}<path d="${trace(mine)}" class="fp-l-moi"/>`
      + mine.map((v, i) => (v == null ? '' : `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${i === mine.length - 1 ? 4 : 2.2}" class="fp-moi"/>`)).join('')
      + `<text x="${gx - 6}" y="${(Y(maxi) + 4).toFixed(1)}" text-anchor="end" class="fp-ax">${fmt(maxi)}</text>${(repere.length ? maxi / mini > 1.02 : fmt(maxi) !== fmt(mini)) ? `<text x="${gx - 6}" y="${(Y(mini) + 4).toFixed(1)}" text-anchor="end" class="fp-ax">${fmt(mini)}</text>` : ''}`
      + `<text x="${gx}" y="${H - 8}" class="fp-ax">${jourCourt(D[0])}</text><text x="${W - dr}" y="${H - 8}" text-anchor="end" class="fp-ax">${jourCourt(D[D.length - 1])}</text></svg>`;
  }
  // Mêmes livres à toutes les dates : une date sans cote reprend la dernière connue, le dernier point est la cote du jour
  function afficherTemps(liste) {
    const zone = $('#cote-temps');
    if (!zone) return;
    const e = etatDe(S.h), livres = liste.filter((b) => b.prix[e.k] != null);
    zone.hidden = cotesMasquees() || !HIST || !HIST.dates || HIST.dates.length < 2 || !livres.length;
    if (zone.hidden) { zone.innerHTML = ''; return; }
    const D = HIST.dates, n = D.length;
    const series = livres.map((b) => {
      const a = HIST.cotes[`${b.id}|${e.k}`] || [];
      let der = a.find((v) => v > 0) || b.prix[e.k];
      const s = D.map((_, i) => { if (a[i] > 0) der = a[i]; return der; });
      s[n - 1] = b.prix[e.k];
      return s;
    });
    const prix = D.map((_, i) => series.reduce((t, x) => t + x[i], 0) / series.length), etat = e.long.toLowerCase();
    const phrase = phraseCote('Prix', prix[0], prix[n - 1], D[0]);
    zone.innerHTML = `<h3 id="titre-temps">Le prix dans le temps · ${esc(etat)}</h3><p class="sous">${phrase}</p>
      <div class="fp-cadre">${courbeCote(prix, [], `Prix de la sélection en ${etat} du ${jourCourt(D[0])} au ${jourCourt(D[n - 1])} : ${phrase}`)}</div>`;
  }

  /* ---------- Histogramme des fréquences ---------- */
  const LARGEURS = [0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200];
  function percentile(tri, q) { return tri[Math.floor(q * (tri.length - 1))]; }
  function tranches(valeurs) {
    const tri = [...valeurs].sort((a, b) => a - b);
    const max = tri[tri.length - 1];
    let plafond = percentile(tri, 0.95);
    if (max <= plafond * 1.15) plafond = max;
    if (plafond <= 0) plafond = 1;
    const cible = Math.min(14, Math.max(6, Math.round(Math.sqrt(valeurs.length))));
    const largeur = LARGEURS.find((l) => l >= plafond / cible) || LARGEURS[LARGEURS.length - 1];
    const nb = Math.floor(plafond / largeur) + 1;
    const limiteHaute = nb * largeur;
    const comptes = new Array(nb).fill(0);
    let plus = 0;
    valeurs.forEach((v) => { if (v >= limiteHaute) plus += 1; else comptes[Math.floor(v / largeur)] += 1; });
    return { largeur, nb, limite: limiteHaute, comptes, plus };
  }
  const pasAxe = (maxi) => [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((p) => maxi / p <= 4) || 500;

  /* Histogramme générique : zone, légende, note et tableau sont des éléments ; `valeurs` les prix à répartir.
     Avec `choix`, chaque tranche est un bouton qui renvoie sa borne (mini, maxi) : maxi = null pour « à partir de ». */
  function histogramme({ zone, legende, note, table, valeurs, etat, nom, choix, sel, vide }) {
    zone.classList.toggle('interactif', !!choix);
    const au = (n) => `${n} ${n > 1 ? nom.p : nom.s}`;
    if (!valeurs.length) {
      zone.innerHTML = `<p class="vide-histo">${vide}</p>`;
      legende.innerHTML = ''; table.innerHTML = ''; note.textContent = '';
      return false;
    }
    const tri = [...valeurs].sort((a, b) => a - b);
    const n = tri.length;
    const moy = tri.reduce((a, b) => a + b, 0) / n;
    const med = n % 2 ? tri[(n - 1) / 2] : (tri[n / 2 - 1] + tri[n / 2]) / 2;
    const t = tranches(valeurs);
    const avecPlus = t.plus > 0;
    const nbBarres = t.nb + (avecPlus ? 1 : 0);
    const toutes = [...t.comptes, ...(avecPlus ? [t.plus] : [])];
    const W = Math.max(280, zone.clientWidth || 600);
    const H = W < 500 ? 210 : 250;
    const m = { g: 34, d: 8, h: 20, b: 30 };
    const pw = W - m.g - m.d, ph = H - m.h - m.b, bw = pw / nbBarres;
    const pas = pasAxe(Math.max(...toutes));
    const ymax = Math.ceil(Math.max(...toutes) / pas) * pas;
    const y = (c) => m.h + ph - (c / ymax) * ph;
    const xPrix = (v) => (v < t.limite ? m.g + (v / t.limite) * (t.nb * bw) : m.g + t.nb * bw + bw / 2);
    const borne = (i) => (avecPlus && i === t.nb ? { mini: t.limite, maxi: null } : { mini: i * t.largeur, maxi: (i + 1) * t.largeur });
    const choisie = (b) => !!sel && sel.mini !== '' && +sel.mini === b.mini && ((b.maxi === null && sel.maxi === '') || (b.maxi !== null && sel.maxi !== '' && +sel.maxi === b.maxi));

    let svg = '', nombres = '', zones = '';
    for (let g = 0; g <= ymax; g += pas) {
      svg += `<line class="${g === 0 ? 'h-axe' : 'h-grille'}" x1="${m.g}" x2="${W - m.d}" y1="${y(g)}" y2="${y(g)}"/>` +
             `<text class="h-txt" x="${m.g - 6}" y="${y(g) + 4}" text-anchor="end">${g}</text>`;
    }
    toutes.forEach((c, i) => {
      const b = borne(i), plus = b.maxi === null;
      const lib = plus ? `à partir de ${fmtN(b.mini)} €` : `de ${fmtN(b.mini)} à ${fmtN(b.maxi)} €`;
      const x = m.g + i * bw + 1.5;
      const on = choisie(b);
      svg += `<rect class="${plus ? 'h-bar-plus' : 'h-bar'}${on ? ' h-choisie' : ''}" x="${x}" y="${y(c)}" width="${Math.max(1, bw - 3)}" height="${(c / ymax) * ph}" rx="2">` +
             `<title>${lib} : ${au(c)}</title></rect>`;
      if (c > 0 && bw >= 17) nombres += `<text class="h-n" x="${x + (bw - 3) / 2}" y="${y(c) - 4}" text-anchor="middle">${c}</text>`;
      if (choix) {
        zones += `<rect class="h-clic" tabindex="0" role="button" aria-pressed="${on}" data-mini="${b.mini}" data-maxi="${b.maxi === null ? '' : b.maxi}" ` +
                 `aria-label="${on ? 'Retirer le filtre' : 'Ne garder que'} ${lib} : ${au(c)}" x="${m.g + i * bw}" y="${m.h}" width="${bw}" height="${ph}"/>`;
      }
    });
    const pasEt = Math.max(1, Math.ceil(36 / bw));
    for (let i = 0; i <= t.nb; i += pasEt) {
      svg += `<text class="h-txt" x="${m.g + i * bw}" y="${H - 10}" text-anchor="${i === 0 ? 'start' : 'middle'}">${fmtN(i * t.largeur)}${i === 0 ? ' €' : ''}</text>`;
    }
    if (avecPlus) svg += `<text class="h-txt" x="${m.g + t.nb * bw + bw / 2}" y="${H - 10}" text-anchor="middle">+</text>`;
    svg += `<line class="h-med" x1="${xPrix(med)}" x2="${xPrix(med)}" y1="${m.h - 6}" y2="${m.h + ph}"/>`;
    svg += `<line class="h-moy" x1="${xPrix(moy)}" x2="${xPrix(moy)}" y1="${m.h - 6}" y2="${m.h + ph}"/>`;
    svg += nombres + zones;
    zone.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="${choix ? 'group' : 'img'}" ` +
      `aria-label="Histogramme des prix en ${esc(etat)} : ${au(n)}, médiane ${fmt(med)}, moyenne ${fmt(moy)}">${svg}</svg>`;
    note.textContent =
      `Chaque barre compte les ${nom.p} dont le prix tombe dans la tranche (${fmtN(t.largeur)} € de large). ` +
      `${au(n)} chiffré${n > 1 ? 's' : ''}` +
      `${avecPlus ? `, dont ${t.plus} à partir de ${fmtN(t.limite)} € regroupés dans la dernière barre` : ''}.` +
      (choix ? ' Touchez une barre pour ne garder que les livres de cette tranche.' : '');
    legende.innerHTML =
      `<span class="leg"><i class="trait med"></i>Médiane ${fmt(med)}</span><span class="leg"><i class="trait"></i>Moyenne ${fmt(moy)}</span>` +
      (moy >= t.limite ? '<span class="leg sous">La moyenne dépasse la dernière tranche affichée.</span>' : '') +
      (choix && sel && (sel.mini !== '' || sel.maxi !== '')
        ? `<span class="leg filtre-actif">Tranche gardée : <b>${libTranche(sel.mini, sel.maxi)}</b> <button type="button" class="bouton-lien" data-effacer-prix>Retirer</button></span>` : '');
    table.innerHTML = `<table><thead><tr><th>Tranche de prix</th><th class="num">${nom.p.charAt(0).toUpperCase() + nom.p.slice(1)}</th><th class="num">Part</th></tr></thead><tbody>` +
      toutes.map((c, i) => {
        const b = borne(i);
        return `<tr><td>${b.maxi === null ? `À partir de ${fmtN(b.mini)} €` : `${fmtN(b.mini)} à ${fmtN(b.maxi)} €`}</td><td class="num">${c}</td><td class="num">${Math.round((c / n) * 100)} %</td></tr>`;
      }).join('') + '</tbody></table>';
    return true;
  }

  function afficherHisto() {
    if (cotesMasquees()) { ['#histo', '#histo-legende', '#histo-table'].forEach((q) => { const n = $(q); if (n) n.innerHTML = ''; }); return; }
    const e = etatDe(S.h);
    const valeurs = filtrer(false).map((b) => b.prix[e.k]).filter((x) => x != null);   // sans la tranche : toutes les barres restent
    $('#titre-histo').textContent = `Où se situent les prix · ${e.long.toLowerCase()}`;
    const ok = histogramme({ zone: $('#histo'), legende: $('#histo-legende'), note: $('#histo-note'), table: $('#histo-table'),
      valeurs, etat: e.long.toLowerCase(), nom: { s: 'livre', p: 'livres' }, choix: true, sel: { mini: S.pmin, maxi: S.pmax }, vide: 'Aucun prix pour cette sélection.' });
    $('#histo-chiffres').hidden = !ok;
  }
  function brancherHisto() {
    const zone = $('#histo');
    const choisir = (el) => {
      const mini = el.dataset.mini, maxi = el.dataset.maxi;
      const dejà = S.pmin === mini && S.pmax === maxi;
      S.pmin = dejà ? '' : mini; S.pmax = dejà ? '' : maxi;
      synchroniser(); changer();
      annonce(dejà ? 'Filtre de prix retiré.' : `Tranche gardée : ${libTranche(S.pmin, S.pmax)}.`);
    };
    zone.addEventListener('click', (e) => { const el = e.target.closest('.h-clic'); if (el) choisir(el); });
    zone.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('h-clic')) { e.preventDefault(); choisir(e.target); } });
    $('#histo-legende').addEventListener('click', (e) => {
      if (e.target.closest('[data-effacer-prix]')) { S.pmin = ''; S.pmax = ''; synchroniser(); changer(); annonce('Filtre de prix retiré.'); }
    });
  }

  /* ---------- Étagère (jaquettes) ---------- */
  const tuile = (b, cls = 'jaq-vide') => `<span class="${cls}" aria-hidden="true">${esc((b.serie || '?').trim().charAt(0).toUpperCase())}</span>`;

  function trier(liste) {
    const num = (b) => parseInt(b.numero, 10) || 0;
    const k = etatDe(S.h).k;
    const parSerie = (a, b) => a.serie.localeCompare(b.serie, 'fr') || num(a) - num(b) || a.version_n - b.version_n;
    // Un visiteur ne voit que le niveau (€ à €€€€€) : il est trié sur ce niveau, puis par série, sans révéler l'ordre exact des prix
    const valeur = (b) => (b.prix[k] == null ? null : cotesMasquees() ? niveauCote(b.prix[k], k) : b.prix[k]);
    const cmp = {
      serie: parSerie,
      titre: (a, b) => a.titre.localeCompare(b.titre, 'fr') || a.version_n - b.version_n,
      recent: (a, b) => parRecence(a, b) || a.serie.localeCompare(b.serie, 'fr') || num(a) - num(b) || a.version_n - b.version_n,
      annee: (a, b) => (a.annee || 9999) - (b.annee || 9999) || a.titre.localeCompare(b.titre, 'fr'),
      cher: (a, b) => (valeur(b) ?? -1) - (valeur(a) ?? -1) || parSerie(a, b),
      pascher: (a, b) => (valeur(a) ?? 1e9) - (valeur(b) ?? 1e9) || parSerie(a, b),
    }[S.tri] || (() => 0);
    return [...liste].sort(cmp);
  }

  /* ---------- Lot d'achat (sorciers et plus) : livres cochés un par un sur l'étagère, prix du lot ---------- */
  const SEL_LOT = new Set();
  const SVG_ACHAT = '<svg class="sel-ico sel-achat" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="14" cy="12" r="7"/><path d="M2 12h9M8 9l3 3-3 3"/></svg>';
  const SVG_VENTE = '<svg class="sel-ico sel-vente" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="12" r="7"/><path d="M10 12h12M19 9l3 3-3 3"/></svg>';
  // Une annonce de vente ne parle que des livres que l'on possède (jamais ceux de la liste « À trouver »)
  const dansMaCollection = (b) => !COLL_PRET || !!COLL[b.id];
  const REMISES_LOT = [[11, 0.25], [6, 0.20], [3, 0.15], [2, 0.10]];          // [nombre de livres, remise] : mêmes paliers que le bot (lbc-cote, config/cote.py)
  const remiseLot = (n) => (REMISES_LOT.find(([seuil]) => n >= seuil) || [0, 0])[1];
  function majBarreLot() {
    let z = $('#barre-sel');
    if (!SEL_LOT.size || !voitAnnonces() || !$('#resultats')) { if (z) z.hidden = true; return; }
    if (!z) {
      z = document.createElement('div');
      z.id = 'barre-sel'; z.className = 'barre-sel'; z.setAttribute('role', 'status');
      document.body.appendChild(z);
    }
    z.hidden = false;
    const livres = [...SEL_LOT].map(livreDe).filter(Boolean);
    const n = livres.length, possedes = livres.filter(dansMaCollection).length;
    let achat = 0, vente = 0, cotes = 0, annN = 0, annMin = 0, avecAnn = 0, ptsA = 0, nA = 0, ptsV = 0, nV = 0;
    livres.forEach((b) => {
      const poss = COLL[b.id], etat = poss ? poss.etat : undefined;          // livre de la collection : son état ; sinon, médiane des états
      const v = prixAffiche(b, etat);
      if (v) { achat += offre(v.p); vente += v.prix; cotes += 1; }
      if (ANN) {
        const l = annoncesEnLigne(b, etat), m = moinsCher(l);
        if (m != null) { annN += l.length; annMin += m; avecAnn += 1; }
        ptsA += pointsAchat(b, etat); nA += 1; ptsV += pointsVente(b, etat); nV += 1;
      }
    });
    const lignes = [];
    if (!cotes) lignes.push('Pas de cote pour cette sélection');
    else {
      // Remise de lot selon le nombre de livres, mêmes paliers que le bot Leboncoin et Vinted (un gros lot se négocie plus fort) ; le port d'un lot est un seul colis
      const remise = remiseLot(n), offreLot = Math.floor(achat * (1 - remise));
      lignes.push(`${SVG_ACHAT}<b>Offrez</b> ${eurosArr(offreLot)}${remise ? ` <span class="nowrap">(−${Math.round(remise * 100)} % lot)</span>` : ''} ${nA ? ` ${pastille(ptsA / nA)}` : ''}`);
      lignes.push(`${SVG_VENTE}<b>Affichez</b> ${eurosArr(vente)} · min. ${eurosArr(achat)}${nV ? ` ${pastille(ptsV / nV)}` : ''}${possedes ? ' <button type="button" class="sel-lien" data-sel-annonce>Créer l\'annonce</button>' : ''}`);
      if (!possedes) lignes.push('<span class="sel-sous">Aucun livre de la sélection n\'est dans votre collection : pas d\'annonce de vente</span>');
      if (cotes < n) lignes.push(`<span class="sel-sous">${n - cotes} livre${n - cotes > 1 ? 's' : ''} sans cote, non chiffré${n - cotes > 1 ? 's' : ''}</span>`);
      { const pl = portLot(cotes); lignes.push(`<span class="sel-sous">Port Mondial Relay : ${eurosArr(pl.prix)} + ${eurosArr(FRAIS_PLATEFORME)} de frais (≈ ${(Math.round(pl.kg * 10) / 10).toLocaleString('fr-FR')} kg${pl.colis > 1 ? `, ${pl.colis} colis` : ''})</span>`); }
    }
    z.title = `Achat : la cote du guide arrondie à l'euro inférieur, moins une remise de lot (10 % dès 2 livres, 15 % dès 3, 20 % dès 6, 25 % dès 11), frais de plateforme (Vinted ou Leboncoin) : 1 € par achat ; port en plus : un seul colis, tarif Mondial Relay en point relais selon le poids estimé (environ ${POIDS_LIVRE * 1000} g par livre plus ${POIDS_EMBALLAGE * 1000} g d'emballage). Les vendeurs affichent la cote plus une marge de négociation qui dépend de la rareté et de la liquidité du marché. Pastilles : facilité d'après la rareté, le nombre d'annonces et leur durée en ligne. Marché : ${ANN ? (avecAnn ? annN + ' annonce' + (annN > 1 ? 's' : '') + ' en ligne, dès ' + eurosArr(annMin) : 'aucune annonce en ligne') : 'chargement'}. Livre de votre collection : cote à l\'état de l\'exemplaire ; sinon, médiane des états.`;
    z.innerHTML = `<div class="sel-tete"><b>${n} livre${n > 1 ? 's' : ''} dans le lot</b><button type="button" class="retirer" data-sel-vider>Vider</button></div><div class="sel-texte">${lignes.map((l) => `<span>${l}</span>`).join('')}</div>`;
    if (!ANN) chargerAnnonces().then(() => majBarreLot());
  }
  document.addEventListener('click', (ev) => {
    const vider = ev.target.closest('[data-sel-vider]');
    if (vider) { SEL_LOT.clear(); document.querySelectorAll('.sel-case[aria-pressed="true"]').forEach((c) => { c.setAttribute('aria-pressed', 'false'); c.closest('.livre-carte').classList.remove('sel-oui'); }); majBarreLot(); return; }
    const c = ev.target.closest('button[data-sel-lot]');
    if (!c || !voitAnnonces()) return;
    const id = c.dataset.selLot, oui = !SEL_LOT.has(id);
    if (oui) SEL_LOT.add(id); else SEL_LOT.delete(id);
    c.setAttribute('aria-pressed', String(oui));
    c.closest('.livre-carte').classList.toggle('sel-oui', oui);
    majBarreLot();
  });

  // Annonce de vente du lot coché : titre et description à copier (Leboncoin, Vinted)
  function annonceLot() {
    const choisis = [...SEL_LOT].map(livreDe).filter(Boolean);
    const livres = choisis.filter(dansMaCollection);
    const lignes = livres.map((b) => {
      const edition = [b.editeur, b.annee].filter(Boolean).join(', ');
      return `• ${b.titre} — ${b.serie}${b.numero ? ` n° ${b.numero}` : ''}${edition ? ` (${edition})` : ''}`;
    });
    const series = [...new Set(livres.map((b) => b.serie).filter(Boolean))];
    const titre = `Lot de ${livres.length} livre${livres.length > 1 ? 's' : ''} dont vous êtes le héros${series.length === 1 ? ` — ${series[0]}` : ''}`;
    return { titre, texte: [`${titre}.`, '', 'Contenu du lot :', ...lignes].join('\n'), ecartes: choisis.length - livres.length };
  }
  function ouvrirAnnonceLot() {
    let d = $('#annonce-lot');
    if (!d) {
      d = document.createElement('dialog');
      d.id = 'annonce-lot'; d.className = 'carte-dialog'; d.setAttribute('aria-labelledby', 'annonce-lot-titre');
      d.innerHTML = `<div class="carte-cadre"><div class="scan-tete"><p class="surtitre" id="annonce-lot-titre">Annonce de vente</p><button type="button" class="bouton bouton-clair" data-annonce-fermer>Fermer</button></div>
        <label class="sous" for="annonce-lot-t">Titre (modifiable)</label>
        <input type="text" id="annonce-lot-t" class="annonce-lot-champ" spellcheck="true">
        <label class="sous" for="annonce-lot-d">Texte de l'annonce (modifiable)</label>
        <textarea id="annonce-lot-d" rows="10" spellcheck="true"></textarea>
        <p class="sous" id="annonce-lot-msg" role="status" aria-live="polite"></p>
        <div class="carte-actions"><button type="button" class="bouton" data-annonce-copier="t">Copier le titre</button><button type="button" class="bouton" data-annonce-copier="d">Copier le texte</button></div></div>`;
      document.body.appendChild(d);
      d.addEventListener('click', (e) => {
        if (e.target === d || e.target.closest('[data-annonce-fermer]')) { d.close(); return; }
        const c = e.target.closest('[data-annonce-copier]');
        if (!c) return;
        const champ = $(`#annonce-lot-${c.dataset.annonceCopier}`), msg = $('#annonce-lot-msg'), nom = c.dataset.annonceCopier === 't' ? 'Titre' : 'Texte';
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(champ.value).then(() => { msg.textContent = `${nom} copié.`; }).catch(() => { champ.select(); msg.textContent = 'Copie impossible : sélectionnez le texte et copiez-le.'; });
        else { champ.select(); msg.textContent = 'Texte sélectionné : copiez-le.'; }
      });
    }
    const a = annonceLot();
    $('#annonce-lot-t').value = a.titre;
    $('#annonce-lot-d').value = a.texte;
    $('#annonce-lot-msg').textContent = a.ecartes ? (a.ecartes > 1 ? `${a.ecartes} livres de la sélection ne sont pas dans votre collection : ils ne figurent pas dans l'annonce.` : '1 livre de la sélection n\'est pas dans votre collection : il ne figure pas dans l\'annonce.') : '';
    d.showModal();
    const ta = $('#annonce-lot-d');
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight + 4, Math.round(innerHeight * 0.45))}px`;          // tout le texte visible, dans la limite de l'écran
  }
  document.addEventListener('click', (ev) => { if (ev.target.closest('[data-sel-annonce]') && voitAnnonces() && SEL_LOT.size) ouvrirAnnonceLot(); });

  const bandeSerie = window.bandeSerie;

  // Carte d'un livre, commune à l'étagère et à « Ma collection » (dansColl : cote dans l'état possédé, sans case de lot)
  function carteLivre(b, e, dansColl = false) {
    const p = b.prix[e.k];
    const masq = cotesMasquees(), poss = masq ? null : COLL[b.id], souh = masq ? null : SOUH[b.id], incoh = estNiveau3() ? incoherence(b) : null;
    const statut = poss && poss.vendre ? 'À vendre' : !poss && souh ? 'À trouver' : '';
    return `<article class="livre-carte${SEL_LOT.has(b.id) && voitAnnonces() && !dansColl ? ' sel-oui' : ''}${poss && !dansColl ? ' possede-oui' : ''}${poss && poss.vendre ? ' vendre-oui' : ''}${!poss && souh ? ' trouver-oui' : ''}">
      <button type="button" class="ouvrir" data-id="${esc(b.id)}" aria-label="${esc(b.titre)}, édition ${esc(b.version)}${p != null ? ', ' + (cotesMasquees() ? 'niveau de prix ' + niveauCote(p, e.k) + ' sur 5' : fmt(p)) + ' en ' + e.long.toLowerCase() : ''}${poss ? ', dans ma collection en ' + etatDe(poss.etat).long.toLowerCase() : ''}${statut ? ', ' + statut.toLowerCase() : ''}">
        ${bandeSerie(b.serie)}
        <span class="couv">${b.couverture
          ? `<img src="${esc(racine(b.couverture))}" alt="" width="88" height="124" loading="lazy" decoding="async" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">`
          : tuile(b)}</span>
        <span class="infos"><span class="titre">${esc(b.titre)}</span><span class="meta" style="display:block"><span class="ed"><b class="bv">${esc(b.version)}</b>${[numero(b).trim(), b.annee].filter(Boolean).map((x) => `<span>${esc(String(x))}</span>`).join('')}</span></span></span>
      </button>
      ${window.Notes ? window.Notes.pastille(b.livre_id) : ''}
      ${voitAnnonces() && !dansColl ? `<button type="button" class="sel-case" data-sel-lot="${esc(b.id)}" aria-pressed="${SEL_LOT.has(b.id)}" aria-label="Ajouter au lot : ${esc(b.titre)}, édition ${esc(b.version)}" title="Ajouter au lot pour estimer un achat groupé"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>` : ''}
      <div class="etats-carte" role="group" aria-label="Ajouter à ma collection : ${esc(b.titre)}, édition ${esc(b.version)}">${ETATS.map((x) =>
        `<button type="button" data-etat-possede="${esc(b.id)}" data-e="${x.k}" aria-pressed="${!!poss && poss.etat === x.k}" title="${poss && poss.etat === x.k ? 'Dans ma collection en ' + x.long.toLowerCase() + ' : retirer' : 'Ajouter en ' + x.long.toLowerCase()}" aria-label="${poss && poss.etat === x.k ? 'Retirer de ma collection' : 'Ajouter en ' + x.long.toLowerCase()} : ${esc(b.titre)}, édition ${esc(b.version)}">${ABREGE[x.k]}</button>`).join('')}</div>${poss ? `<button type="button" class="souhait-carte" data-vendre-carte="${esc(b.id)}" aria-pressed="${!!poss.vendre}" title="${poss.vendre ? 'Dans ma liste à vendre : retirer' : 'Mettre à vendre'}" aria-label="${poss.vendre ? 'Retirer de ma liste à vendre' : 'Mettre à vendre'} : ${esc(b.titre)}, édition ${esc(b.version)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="12" r="7"/><path d="M10 12h12M19 9l3 3-3 3"/></svg><span class="souhait-txt">À vendre</span></button>` : `<button type="button" class="souhait-carte" data-souhait-carte="${esc(b.id)}" aria-pressed="${!poss && !!souh}"${poss ? ' disabled' : ''} title="${poss ? 'Déjà dans ma collection' : souh ? 'Dans ma liste à trouver : retirer' : 'Ajouter à ma liste à trouver'}" aria-label="${poss ? 'Déjà dans ma collection' : souh ? 'Retirer de ma liste à trouver' : 'Ajouter à ma liste à trouver'} : ${esc(b.titre)}, édition ${esc(b.version)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><circle cx="14" cy="12" r="7"/><path d="M2 12h9M8 9l3 3-3 3"/></svg><span class="souhait-txt">À trouver</span></button>`}
      ${incoh ? `<span class="incoh-flag" title="${esc(incoh)}">Prix à vérifier</span>` : ''}
      ${estNiveau3() && estSansRevision(b) ? '<span class="archive-flag" title="Aucun prix révisé : seulement les archives">Prix d\'archive</span>' : ''}
      <span class="prix${p == null ? ' nul' : ''}">${p == null ? 'Cote indisponible' : coteTxt(p, e.k, true)}${p == null ? '' : `<small>${e.k === 'tres_bon' ? 'TBE' : esc(e.court.toLowerCase())}${dansColl && poss && poss.qte > 1 ? ` <span title="${poss.qte} exemplaires">×${poss.qte}</span>` : ''}</small>`}</span>
    </article>`;
  }

  function afficherEtagere(liste) {
    const e = etatDe(S.h);
    const tri = trier(liste);
    const vus = tri.slice(0, limite);
    const cartes = vus.map((b) => carteLivre(b, e)).join('');
    const reste = tri.length - vus.length;
    $('#resultats').innerHTML = `<div class="rayon">${cartes}</div>` +
      (reste > 0 ? `<button type="button" class="plus" id="plus">Voir ${Math.min(reste, PAR_PAGE)} livres de plus (${reste} restants)</button>` : '');
    const plus = $('#plus');
    if (plus) plus.addEventListener('click', () => { limite += PAR_PAGE; afficherEtagere(liste); });
    majBarreLot();
  }

  /* ---------- Liste ---------- */
  function cellulesPrix(b) {
    return ETATS.map((e) => `<td class="num" data-label="${e.court}"><span class="prix-c${b.prix[e.k] == null ? ' nul' : ''}">${coteTxt(b.prix[e.k], e.k, true)}</span></td>`).join('');
  }
  function afficherListe(liste) {
    const tri = trier(liste);
    const vus = tri.slice(0, limite);
    const avecNotes = !!window.Notes && window.Notes.disponible();      // colonne Note seulement quand les notes sont en service
    const lignes = vus.map((b) => `
      <tr class="cliquable" data-id="${esc(b.id)}">
        <td class="principal"><div class="l-livre">${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="" width="40" height="56" loading="lazy" decoding="async" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
          <div class="l-titre"><button type="button" data-id="${esc(b.id)}">${esc(b.titre)}</button><span class="sous" style="display:block">${esc(b.serie)}${esc(numero(b))}</span></div>${avecNotes ? window.Notes.etiquette(b.livre_id) : ''}</div></td>
        <td data-label="Édition"><span class="badge">${esc(b.version)}</span></td>
        <td data-label="Année">${b.annee ?? '—'}</td>
        <td data-label="Éditeur">${esc(b.editeur || '—')}</td>
        ${cellulesPrix(b)}
      </tr>`).join('');
    const reste = tri.length - vus.length;
    $('#resultats').innerHTML = `<table class="cartes liste"><thead><tr><th>Livre</th><th>Édition</th><th>Année</th><th>Éditeur</th>
      ${ETATS.map((e) => `<th class="num">${e.k === 'tres_bon' ? '<abbr title="Très bon état">TBE</abbr>' : e.court}</th>`).join('')}</tr></thead><tbody>${lignes}</tbody></table>` +
      (reste > 0 ? `<button type="button" class="plus" id="plus">Voir ${Math.min(reste, PAR_PAGE)} livres de plus (${reste} restants)</button>` : '');
    const plus = $('#plus');
    if (plus) plus.addEventListener('click', () => { limite += PAR_PAGE; afficherListe(liste); });
    $('#resultats').querySelectorAll('tr.cliquable').forEach((tr) => tr.addEventListener('click', () => ouvrirFiche(tr.dataset.id)));
  }

  /* ---------- Groupes ---------- */
  function cleGroupe(b) {
    switch (S.g) {
      case 'serie': return b.serie;
      case 'version': return b.version;
      case 'annee': return b.annee ?? 'Année inconnue';
      case 'decennie': return b.annee ? `${Math.floor(b.annee / 10) * 10}` : 'Année inconnue';
      default: return b.editeur || 'Non renseigné';
    }
  }
  function afficherGroupes(liste) {
    const m = new Map();
    liste.forEach((b) => { const k = String(cleGroupe(b)); (m.get(k) || m.set(k, []).get(k)).push(b); });
    const groupes = [...m].map(([k, l]) => ({ k, l, bon: stat(l, S.h) }));
    if (['version', 'annee', 'decennie'].includes(S.g)) groupes.sort((a, b) => a.k.localeCompare(b.k, 'fr', { numeric: true }));
    else groupes.sort((a, b) => b.l.length - a.l.length || a.k.localeCompare(b.k, 'fr'));
    const maxi = Math.max(...groupes.map((g) => g.bon.avg || 0), 1);
    const nomCol = { serie: 'Série', version: 'Édition', annee: 'Année', decennie: 'Décennie', editeur: 'Éditeur' }[S.g];
    const lignes = groupes.map((g) => {
      const nom = S.g === 'decennie' && g.k !== 'Année inconnue' ? `Années ${g.k}` : (S.g === 'version' ? `Édition ${g.k}` : g.k);
      const cel = cotesMasquees() ? '' : ETATS.map((e) => {
        const s = stat(g.l, e.k);
        const barre = e.k === S.h && s.n ? `<span class="barre" style="width:${Math.max(4, (s.avg / maxi) * 100)}%"></span>` : '';
        return `<td class="num" data-label="${e.court}"><span class="prix-c${s.n ? '' : ' nul'}">${fmt(s.avg)}</span>${barre}</td>`;
      }).join('');
      return `<tr class="cliquable" data-groupe="${esc(g.k)}"><td class="principal"><div class="l-livre"><button type="button" data-groupe="${esc(g.k)}">${esc(nom)}</button></div></td>
        <td class="num" data-label="Livres">${g.l.length}</td>${cel}</tr>`;
    }).join('');
    $('#resultats').innerHTML = `<table class="cartes groupes"><thead><tr><th>${nomCol}</th><th class="num">Livres</th>
      ${cotesMasquees() ? '' : ETATS.map((e) => `<th class="num">${e.k === 'tres_bon' ? '<abbr title="Très bon état">TBE</abbr>' : e.court}</th>`).join('')}</tr></thead><tbody>${lignes}</tbody></table>
      <p class="sous" style="margin:14px 0 0">${cotesMasquees() ? 'Nombre de livres par groupe.' : 'Prix moyens par groupe.'} Touchez une ligne pour ne garder que ce groupe et voir ses livres sur l'étagère.</p>`;
    $('#resultats').querySelectorAll('tr.cliquable').forEach((tr) => tr.addEventListener('click', () => appliquerGroupe(tr.dataset.groupe)));
  }
  function appliquerGroupe(k) {
    if (S.g === 'serie') { S.serie = k; accorderEditeur(); }
    else if (S.g === 'version') S.versions = new Set([k]);
    else if (S.g === 'annee' && k !== 'Année inconnue') { S.amin = k; S.amax = k; }
    else if (S.g === 'decennie' && k !== 'Année inconnue') { S.amin = k; S.amax = String(+k + 9); }
    else if (S.g === 'editeur') S.ed = k;
    S.vue = 'etagere';
    synchroniser();
    changer();
    $('#cote').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------- Fiche d'un livre ---------- */
  // Recherche de cette édition sur trois sites d'annonces (liens simples, ouverts dans un nouvel onglet)
  const requete = (t) => encodeURIComponent(t).replace(/%20/g, '+');
  function liensRecherche(b) {
    // Titre + « ldvelh » : ces sites exigent tous les mots, et les vendeurs écrivent « ldvelh » (livre dont vous êtes le héros),
    // presque jamais « V1 » ni « livre héros » (recherche vide constatée avec ces mots)
    const titre = b.titre.replace(/\s*\([^)]*\)/g, '').trim();                          // « (Grand format) » et autres parenthèses : absents des annonces
    const q = requete(`${titre} ldvelh`.replace(/\s+/g, ' '));
    const ebay = requete(`${titre} ${b.isbn13 || 'livre héros'}`);
    const liens = [
      ['Vinted', `https://www.vinted.fr/catalog?search_text=${b.isbn13 ? requete(b.isbn13) : q}`],          // ISBN quand il est connu : Vinted le cherche comme un ISBN, sans le bruit du titre
      ['Leboncoin', `https://www.leboncoin.fr/recherche?text=${q}&sort=time`],
      ['eBay', `https://www.ebay.fr/sch/i.html?_nkw=${ebay}`],
      ['Facebook', `https://www.facebook.com/marketplace/search/?query=${q}`],
    ];
    if (b.en_vente === 1 && b.isbn13) liens.push(['Amazon', `https://www.amazon.fr/s?k=${encodeURIComponent(b.isbn13)}`]);
    return liens;
  }
  const htmlLiens = (b) => liensRecherche(b).map(([nom, url]) => `<a class="bouton bouton-clair" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Chercher ${esc(b.titre)} sur ${nom} (nouvel onglet)">${nom}</a>`).join('');
  // Un bouton réservé aux comptes ouvre la fenêtre qui explique l'intérêt de se connecter (et non la connexion directe)
  document.addEventListener('click', (e) => { if (e.target.closest('[data-invite]') && window.Compte) window.Compte.inviter(); });
  function blocRecherche(b) {
    if (cotesMasquees()) {          // sans compte : seul Amazon reste libre ; les autres sites sont visibles, grisés, et mènent à la connexion
      const boutons = liensRecherche(b).map(([nom, url]) => nom === 'Amazon'
        ? `<a class="bouton bouton-clair" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Chercher ${esc(b.titre)} sur ${nom} (nouvel onglet)">${nom}</a>`
        : `<button type="button" class="bouton bouton-clair lien-reserve" data-invite aria-label="${nom} : réservé aux comptes connectés, se connecter">${nom}</button>`).join('');
      return `<h3>Chercher cette édition en vente</h3>
        <p class="liens-vente">${boutons}</p>
        <p class="sous">Vinted, Leboncoin, eBay et Facebook sont réservés aux comptes connectés : touchez-en un pour vous connecter avec Google.</p>`;
    }
    return `<h3>Chercher cette édition en vente</h3>
        <p class="liens-vente">${htmlLiens(b)}</p>
        <p class="sous">Recherches sur des sites extérieurs, dans un nouvel onglet. Le guide n'y est affilié à aucun titre.</p>`;
  }

  /* ---------- Annonces retenues (niveaux 2 et 3) ---------- */
  // Les annonces eBay du dernier relevé (data/annonces.json) derrière la cote, par état : pour vérifier d'où vient un prix. Réservé aux sorciers et au Zagor.
  const estNiveau3Brut = () => !!window.Compte && window.Compte.role() === 'superadmin';
  const voitAnnonces = () => !!window.Compte && ['admin', 'superadmin'].includes(window.Compte.role());
  let ANN = null, annChargees = null, annLueA = 0, annIndispo = false;
  // Relues au plus toutes les 2 minutes : une page restée ouverte ne garde pas des annonces périmées
  const chargerAnnonces = () => {
    if (annChargees && Date.now() - annLueA < 120000) return annChargees;
    annLueA = Date.now();
    const precedentes = ANN;
    return (annChargees = window.Relais.lireAnnonces(true).catch(() => null)
      .then((a) => { ANN = a && a.annonces ? a : precedentes; if (!(a && a.annonces)) annChargees = null; return ANN; }));          // sans réponse : on garde les dernières et on réessaiera au prochain appel
  };
  // Les annonces d'un livre : toutes ses éditions (V1, V2…), pas seulement celle qui est ouverte
  const editionIsbn = (b) => (b.isbn13 ? [b] : []);          // annonces et offre de l'édition de la fiche seulement : une V1 ne se compare pas aux V2 ou V3
  // Cotes validées à la main ou d'archives (jamais recalculées) plus chères (de plus de 5 %), avec au moins MIN_ANNONCES annonces en ligne pour l'état que toutes les annonces en ligne du même état (annonces chargées, Zagor). Les annonces à 2 fois le très bon état ou plus sont écartées.
  const MIN_ANNONCES = 2;          // en dessous, on laisse le lissage quotidien rapprocher la cote du marché
  function horsMarche(b) {
    if (!ANN || !ANN.annonces || !b.isbn13) return null;
    const par = ANN.annonces[b.isbn13] || {}, tbe = b.prix.tres_bon, sortie = [];
    ETATS.forEach((e) => {
      const i = infoPrix(b, e.k), cote = b.prix[e.k];
      if (!i || !(i.valide || i.source === 'archives') || cote == null) return;
      const prix = (par[e.k] || []).filter(([p, , , origine, vue]) => !(tbe && p >= 3 * tbe) && (enLigne(origine) || !(vue && ANN.date_ebay && vue < ANN.date_ebay))).map((a) => a[0]);
      if (prix.length >= MIN_ANNONCES && cote > 1.05 * Math.max(...prix)) { const tri = [...prix].sort((u, v) => u - v), m = tri.length >> 1; sortie.push({ k: e.k, nom: e.nom || e.court, cote, valide: !!i.valide, max: tri[tri.length - 1], n: tri.length, med: Math.round((tri.length % 2 ? tri[m] : (tri[m - 1] + tri[m]) / 2) * 100) / 100 }); }
    });
    return sortie.length ? sortie : null;
  }
  // Nouveaux prix d'un livre : les états au-dessus des annonces passent à la médiane des annonces ; un état inférieur qui dépasserait le supérieur est ramené à son rapport (bon 60 %, convenable 40 %)
  function baisseMediane(b, h) {
    const nv = { convenable: b.prix.convenable, bon: b.prix.bon, tres_bon: b.prix.tres_bon }, change = new Set(h.map((x) => x.k)), r2 = (v) => Math.round(v * 100) / 100;
    const raison = {}, plage = Object.fromEntries(h.map((x) => [x.k, x]));
    h.forEach((x) => { nv[x.k] = x.med; raison[x.k] = 'mediane'; });
    // Un état supérieur ne vaut jamais moins que l'état inférieur. Deux médianes qui se contredisent (annonces mal classées) : le supérieur est relevé à 1,2 fois l'inférieur, sans passer sous une annonce ; un inférieur non baissé qui dépasse le supérieur est ramené à son rapport (bon 67 %, convenable 40 %).
    const ordre = ['convenable', 'bon', 'tres_bon'].filter((k) => nv[k] != null), rapport = { convenable: 0.4, bon: 0.67, tres_bon: 1 };
    for (let i = 1; i < ordre.length; i += 1) {
      const bas = ordre[i - 1], haut = ordre[i];
      if (nv[haut] >= nv[bas]) continue;
      if (plage[haut] && plage[bas]) { nv[haut] = r2(nv[bas] * 1.2); change.add(haut); raison[haut] = 'releve'; }
      else { nv[bas] = r2(nv[haut] * rapport[bas] / rapport[haut]); change.add(bas); raison[bas] = 'plafond'; }
    }
    for (let i = ordre.length - 2; i >= 0; i -= 1) {          // un plafond posé sur un état peut faire dépasser celui qui est dessous
      const bas = ordre[i], haut = ordre[i + 1];
      if (nv[bas] > nv[haut]) { nv[bas] = r2(nv[haut] * rapport[bas] / rapport[haut]); change.add(bas); raison[bas] = 'plafond'; }
    }
    const lot = ETATS.map((e) => (change.has(e.k) ? String(nv[e.k]) : ''));
    return { nv, change, raison, ligne: `${b.isbn13} ; ${lot.join(' ; ')}`, texte: ETATS.filter((e) => change.has(e.k)).map((e) => `${e.nom || e.court} ${fmt(b.prix[e.k])} → ${fmt(nv[e.k])}`).join(' · ') + (h.some((x) => x.n === 1) ? ' (1 seule annonce)' : '') };
  }
  async function envoyerCorrections(lignes, dire) {
    if (!(window.Relais && window.Relais.actif())) { dire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.'); return false; }
    dire('Envoi en cours…');
    try {
      const r = await window.Relais.envoyerLot('corriger-prix.yml', { corrections: lignes.join(' | ') });
      if (r.status === 204) { dire('Envoyé. Le site sera à jour dans environ 2 minutes : rechargez la page ensuite.'); return true; }
      if (r.status === 401 || r.status === 403) dire('Ce compte n\'a pas accès à cette fonction, ou la connexion Google a expiré : reconnectez-vous.');
      else dire(`Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
    } catch (e) { dire('Envoi impossible : vérifiez votre connexion.'); }
    return false;
  }
  // Lissage de cohérence (livres « Prix à vérifier ») : les trois cotes sont déplacées le moins possible, en pourcentage, avec un biais à la baisse, pour que le convenable reste à 85 % du bon état
  // au plus et le très bon état à 1,9 fois le bon état au plus. Plus une cote est appuyée (prix validé, annonces, prix du neuf), moins elle bouge ; une archive bouge davantage.
  const BIAIS_BAISSE = 5;          // relever un prix coûte 5 fois plus cher que le baisser : l'écart se comble surtout en baissant le prix trop haut
  const LISSAGE_LOT_MAX = 0.25;          // au-delà de 25 % de variation, le livre se corrige depuis sa fiche
  function lissageCoherence(b) {
    const ks = ETATS.map((e) => e.k).filter((k) => b.prix[k] != null);
    if (ks.length < 2) return null;
    const u = {}, w = {}, L = Math.log, r2 = (v) => Math.round(v * 100) / 100;
    ks.forEach((k) => { const i = infoPrix(b, k) || {}; u[k] = L(b.prix[k]); w[k] = i.valide ? 4 : i.source === 'neuf' ? 10 : (i.source === 'archives' || i.deduit) ? 0.5 : 1 + Math.min(i.nb || 0, 5); });
    const cons = [['convenable', 'bon', L(1 / 0.85), Infinity], ['bon', 'tres_bon', 0, L(1.9)], ['convenable', 'tres_bon', L(1 / 0.85), Infinity]].filter(([x, y]) => ks.includes(x) && ks.includes(y));
    for (let it = 0; it < 200; it += 1) {
      let ok = true;
      cons.forEach(([bas, haut, mn, mx]) => {
        const d = u[haut] - u[bas], cible = d < mn - 1e-9 ? mn : d > mx + 1e-9 ? mx : null;
        if (cible === null) return;
        ok = false;
        const g = cible - d, wb = w[bas] * (g < 0 ? BIAIS_BAISSE : 1), wh = w[haut] * (g > 0 ? BIAIS_BAISSE : 1);          // l'écart est comblé en proportion inverse du poids ; le prix qui monterait pèse BIAIS_BAISSE fois plus
        u[haut] += g * wb / (wb + wh); u[bas] -= g * wh / (wb + wh);
      });
      if (ok) break;
    }
    const nv = {}, change = new Set();
    let ampleur = 0;
    ks.forEach((k) => { nv[k] = r2(Math.exp(u[k])); const v = Math.abs(nv[k] / b.prix[k] - 1); ampleur = Math.max(ampleur, v); if (v >= 0.02) change.add(k); });
    if (!change.size) return null;
    if (change.has('convenable') && change.has('tres_bon')) change.add('bon');          // le lot recalculerait sinon le bon état entre les deux
    const lot = ETATS.map((e) => (change.has(e.k) ? String(nv[e.k]) : ''));
    return { nv, change, ampleur, ligne: `${b.isbn13} ; ${lot.join(' ; ')}`, texte: ETATS.filter((e) => change.has(e.k)).map((e) => `${e.nom || e.court} ${fmt(b.prix[e.k])} → ${fmt(nv[e.k])}`).join(' · ') };
  }
  function blocLissage(b) {
    const m = b.isbn13 ? lissageCoherence(b) : null;
    if (!m) return '';
    return `<div class="incoh-lissage" id="incoh-lissage"><ul class="hors-apres">${ETATS.filter((e) => m.change.has(e.k)).map((e) => `<li>${esc(e.nom || e.court)} : ${fmt(b.prix[e.k])} → <strong>${fmt(m.nv[e.k])}</strong></li>`).join('')}</ul>
      <p class="sous">Ajustement minimal, biaisé à la baisse : on baisse surtout le prix trop haut, et les prix les mieux appuyés par des annonces bougent le moins. Votre prix prime ensuite sur le calcul.</p>
      <div class="corriger-actions"><button type="button" class="bouton" id="incoh-go">Corriger ces prix</button></div><p class="corriger-msg" id="incoh-msg" role="status" hidden></p></div>`;
  }
  function brancherLissage(b) {
    const go = $('#incoh-go');
    if (!go) return;
    go.addEventListener('click', async () => {
      const m = lissageCoherence(b), msg = $('#incoh-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
      if (!m) return;
      go.disabled = true; await envoyerCorrections([m.ligne], dire); go.disabled = false;
    });
  }
  // Barre au-dessus de l'étagère avec le filtre « Prix incohérents » : lissage de tous les livres affichés dont la variation reste modérée, après confirmation
  function majIncohLot(liste) {
    const z = $('#incoh-lot');
    if (!z) return;
    if (!(S.incoh && estNiveau3())) { z.hidden = true; z.innerHTML = ''; return; }
    const plans = liste.filter((b) => b.isbn13 && incoherence(b)).map((b) => [b, lissageCoherence(b)]).filter(([, m]) => m);
    const lot = plans.filter(([, m]) => m.ampleur <= LISSAGE_LOT_MAX), relire = plans.length - lot.length;
    z.hidden = false;
    if (!plans.length) { z.innerHTML = '<p>Aucun livre à lisser.</p>'; return; }
    z.innerHTML = `<p><strong>${plans.length} livre${plans.length > 1 ? 's' : ''}</strong> à lisser : ${lot.length} corrigeable${lot.length > 1 ? 's' : ''} d'un coup (variation de 25 % au plus)${relire ? `, ${relire} à corriger depuis la fiche` : ''}.</p>${lot.length ? `<button type="button" class="bouton" id="incoh-lot-go">Lisser les ${lot.length} livres</button>` : ''}<p class="corriger-msg" id="incoh-lot-msg" role="status" hidden></p>`;
    const go = $('#incoh-lot-go');
    if (!go) return;
    go.addEventListener('click', async () => {
      const msg = $('#incoh-lot-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
      const apercu = lot.slice(0, 12).map(([b, m]) => `• ${b.titre} (${b.version}) : ${m.texte}`).join('\n') + (lot.length > 12 ? `\n… et ${lot.length - 12} autre${lot.length - 12 > 1 ? 's' : ''}` : '');
      if (!window.confirm(`Lisser ${lot.length} livre${lot.length > 1 ? 's' : ''} ?\n\n${apercu}`)) return;
      go.disabled = true; await envoyerCorrections(lot.map(([, m]) => m.ligne), dire); go.disabled = false;
    });
  }
  // Barre au-dessus de l'étagère quand le filtre « cote au-dessus des annonces » est actif : baisse de tous les livres affichés, après confirmation
  function majHorsLot(liste) {
    const z = $('#hors-lot');
    if (!z) return;
    if (!(S.hors && estNiveau3())) { z.hidden = true; z.innerHTML = ''; return; }
    if (!ANN) { z.hidden = false; z.innerHTML = `<p>${annIndispo ? 'Annonces non chargées : le filtre ne peut pas comparer les cotes. Vérifiez votre connexion (bouton du compte), puis décochez et recochez la case.' : 'Chargement des annonces…'}</p>`; return; }
    const h = liste.map((b) => [b, horsMarche(b)]).filter(([, x]) => x);
    if (!h.length) { z.hidden = false; z.innerHTML = '<p>Aucun livre dont la cote dépasse les annonces en ligne (au moins ' + MIN_ANNONCES + ' annonces par état).</p>'; return; }
    z.hidden = false;
    z.innerHTML = `<p><strong>${h.length} livre${h.length > 1 ? 's' : ''}</strong> au-dessus des annonces (au moins ${MIN_ANNONCES} annonces par état).</p><button type="button" class="bouton" id="hors-lot-go">Baisser les ${h.length} à la médiane des annonces</button><p class="corriger-msg" id="hors-lot-msg" role="status" hidden></p>`;
    $('#hors-lot-go').addEventListener('click', async () => {
      const msg = $('#hors-lot-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
      const plan = h.map(([b, x]) => [b, baisseMediane(b, x)]);
      const apercu = plan.slice(0, 12).map(([b, p]) => `• ${b.titre} (${b.version}) : ${p.texte}`).join('\n') + (plan.length > 12 ? `\n… et ${plan.length - 12} autre${plan.length - 12 > 1 ? 's' : ''}` : '');
      if (!window.confirm(`Baisser ${plan.length} livre${plan.length > 1 ? 's' : ''} à la médiane des annonces en ligne ?\n\n${apercu}`)) return;
      $('#hors-lot-go').disabled = true;
      await envoyerCorrections(plan.map(([, p]) => p.ligne), dire);
      $('#hors-lot-go').disabled = false;
    });
  }
  const SOURCE_CALCUL = { actuel: 'd\'après les annonces actuelles', mixte: 'annonces et archives', archives: 'cote d\'archives, pas les annonces', neuf: 'prix du neuf' };
  function remplirHorsMarche(b) {
    const zone = $('#hors-marche');
    if (!zone) return;
    const h = horsMarche(b);
    if (!h) { zone.hidden = true; zone.innerHTML = ''; return; }
    const bm = baisseMediane(b, h);
    zone.hidden = false;
    zone.innerHTML = `<p class="sous"><span class="incoh-flag">Cote au-dessus des annonces</span></p>
      <ul class="hors-apres">${ETATS.filter((e) => bm.change.has(e.k)).map((e) => { const x = h.find((y) => y.k === e.k), r = bm.raison[e.k], av = x ? `cote ${x.valide ? 'validée' : 'd\'archives'} ${fmt(x.cote)}` : fmt(b.prix[e.k]);
        const why = r === 'mediane' ? `médiane de ${x.n} annonce${x.n > 1 ? 's' : ''} en ligne ; la plus chère ${fmt(x.max)}` : r === 'releve' ? `médiane ${fmt(x.med)}, relevée : les annonces se contredisent avec l'état inférieur` : 'pour rester sous l\'état supérieur';
        return `<li>${esc(e.nom || e.court)} : ${av} → <strong>${fmt(bm.nv[e.k])}</strong> (${why})</li>`; }).join('')}</ul>
      <div class="corriger-actions"><button type="button" class="bouton" id="hors-baisse">Baisser à la médiane</button>${h.some((x) => x.valide) ? ' <button type="button" class="bouton bouton-clair" id="hors-reset">Remettre au calcul</button>' : ''}</div>
      ${h.some((x) => x.valide) ? `<p class="sous">« Remettre au calcul » retire votre validation : ${h.filter((x) => x.valide).map((x) => { const sv = (infoPrix(b, x.k) || {}).sans_validation; return sv ? `${esc(x.nom)} ${fmt(sv[0])} (${SOURCE_CALCUL[sv[1]] || 'calcul du site'})` : ''; }).filter(Boolean).join(' · ') || 'prix calculé pas encore disponible'}, atteint progressivement par le lissage quotidien.</p>` : ''}
      <p class="corriger-msg" id="hors-msg" role="status" hidden></p>`;
    const msg = $('#hors-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
    $('#hors-baisse').addEventListener('click', async () => { $('#hors-baisse').disabled = true; await envoyerCorrections([bm.ligne], dire); $('#hors-baisse').disabled = false; });
    if ($('#hors-reset')) $('#hors-reset').addEventListener('click', async () => {
      const cases = ['convenable', 'bon', 'tres_bon'].map((k) => (h.some((x) => x.k === k && x.valide) ? 'reset' : ''));
      $('#hors-reset').disabled = true; await envoyerCorrections([`${b.isbn13} ; ${cases.join(' ; ')}`], dire); $('#hors-reset').disabled = false;
    });
  }
  // Petites icônes décoratives des accordéons de la fiche (couleur du texte)
  const ICONES_ACC = { annonces: '<path d="M3 3h8l10 10-8 8L3 11z"/><circle cx="7.5" cy="7.5" r="1.3"/>', radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    details: '<path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M8 7h6"/>', outils: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>',
    gestion: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>' };
  const iconeAcc = (k) => `<svg class="acc-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONES_ACC[k]}</svg>`;
  // Accordéon « Annonces » (sorciers et Zagor), replié : tableau, offre d'occasion, recherche en vente
  function blocAnnonces(b) {
    return `<details class="annonces-fiche fiche-carte fiche-acc" id="annonces-fiche" data-id="${esc(b.id)}"><summary>${iconeAcc('annonces')}Annonces retenues</summary>
      <div class="annonces-corps" id="annonces-corps"><p class="sous">Chargement…</p></div><p class="corriger-msg ann-msg" role="status" hidden></p>
      ${estNiveau2() ? blocOffre() : ''}${blocRecherche(b)}</details>`;
  }
  // Exclure une annonce depuis la fiche (Zagor) : même envoi que « Corriger l'édition » dans Annonces
  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-exclure-annonce]');
    if (!b || !estNiveau3()) return;
    const msg = b.closest('.annonces-fiche').querySelector('.ann-msg');
    if (!window.confirm('Exclure cette annonce de la cote ? Elle ne figurera plus parmi les annonces après le prochain relevé.')) return;
    b.disabled = true;
    await envoyerCorrections([`annonce ; ${b.dataset.exclureAnnonce} ; exclue ; ; ${b.dataset.origine ? ` ; ${b.dataset.origine}` : ''}`], (t) => { msg.textContent = t; msg.hidden = false; });
    b.disabled = false;
  });
  function remplirAnnonces(b) {
    const zone = $('#annonces-corps');
    if (!zone) return;
    chargerAnnonces().then(() => {
      if (ficheOuverte !== b.id) return;
      remplirHorsMarche(b);
      if (!$('#annonces-corps')) return;
      const fratrie = editionIsbn(b);
      let par = null;          // {état: [[prix, titre, lien, origine, vue, supposé, version]]} : cette édition, la moins chère d'abord
      if (ANN && ANN.annonces) {
        const vues = new Set(), m = {}, vendueFiche = (lien) => !!((ANN.corrigees && ANN.corrigees[lien] && ANN.corrigees[lien].statut === 'vendue') || (ANN.vendues && ANN.vendues[lien]));          // une annonce vendue n'est plus listée
        fratrie.forEach((x) => { const p = ANN.annonces[x.isbn13]; if (p) ETATS.forEach((e) => (p[e.k] || []).forEach((a) => { if (vues.has(a[2]) || vendueFiche(a[2])) return; vues.add(a[2]); (m[e.k] = m[e.k] || []).push([a[0], a[1], a[2], a[3], a[4], a[5], x.version, a[6]]); })); });
        ETATS.forEach((e) => { if (m[e.k]) m[e.k].sort((u, v) => u[0] - v[0]); });
        par = Object.keys(m).length ? m : null;
      }
      const nb = par ? ETATS.reduce((n, e) => n + ((par[e.k] || []).length), 0) : 0;
      const resume = $('#annonces-fiche summary');
      const incVues = new Set();
      const inc = ANN && ANN.incertaines ? fratrie.flatMap((x) => ANN.incertaines[x.isbn13] || []).filter((a) => !incVues.has(a[2]) && incVues.add(a[2])) : [];          // édition incertaine : à vérifier, hors prix
      const nomOrigine = (o) => (o === 'leboncoin' ? 'Leboncoin' : o === 'vinted' ? 'Vinted' : o === 'librairie' ? 'Librairie' : REVENDEURS[o] || 'eBay');
      // Tableau : une ligne par annonce. Date : publication si connue, sinon première observation, sinon dernière observation.
      const jourCourt = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '—');
      const dateAnn = (lien, vue) => {
        const pub = ANN.publiees && ANN.publiees[lien], vu1 = ANN.premieres && ANN.premieres[lien];
        if (pub) return [String(pub).slice(0, 10), 'Publiée le'];
        if (vu1) return [String(vu1).slice(0, 10), 'Repérée le'];
        return [vue ? String(vue).slice(0, 10) : '', 'Vue le'];
      };
      const celluleDate = (lien, vue) => { const [d, mot] = dateAnn(lien, vue); return `<td class="ann-date" data-l="Date"${d ? ` title="${mot} ${esc(dateCourte(d))}"` : ''}>${jourCourt(d)}</td>`; };
      // Un livre d'un lot s'exclut seul : la demande porte alors son ISBN d'origine (celui d'avant une éventuelle correction)
      const origineLot = (lien, titre) => { if (!/^Lot de /.test(titre)) return ''; const t = (ANN && ANN.corrigees) || {}, k = Object.keys(t).find((x) => x.indexOf(lien + '|') === 0 && t[x].isbn13 === b.isbn13); return k ? k.slice(lien.length + 1) : b.isbn13; };
      const boutonExclure = (lien, titre) => (estNiveau3() ? `<td class="ann-act"><button type="button" class="ann-exclure" data-exclure-annonce="${esc(lien)}"${origineLot(lien, titre) ? ` data-origine="${esc(origineLot(lien, titre))}"` : ''} aria-label="Exclure cette annonce : ${esc(titre)}">Exclure</button></td>` : '');
      const lienAnn = (origine, lien, titre) => `<a class="ann-lien-titre" href="${esc(lien)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir l'annonce (${nomOrigine(origine)}, nouvel onglet) : ${esc(titre)}">${esc(titre)} ↗</a>`;
      const ligneAnn = ([prix, titre, lien, origine, vue], ...etiquettes) => `<tr><td class="ann-annonce">${lienAnn(origine, lien, titre)}</td><td class="ann-nom" data-l="Site">${nomOrigine(origine)}</td>${celluleDate(lien, vue)}<td class="ann-prix" data-l="Prix">${fmt(prix)}</td><td class="ann-ecart" data-l="Édition">${etiquettes.map((t) => `<span class="ann-titre">${t}</span>`).join('')}</td>${boutonExclure(lien, titre)}</tr>`;
      // Une annonce par ligne : prix, état, site, titre (lien), date, verdict face à la cote de son état ; le Zagor peut l'exclure
      const lignesTab = [];
      ETATS.forEach((e, ie) => ((par && par[e.k]) || []).forEach((a) => {
        const [livre, titre, lien, origine, vue, , , nu] = a, prix = window.prixNu(livre, nu), cote = b.prix[e.k];
        lignesTab.push({ ie, e, a, cote, prix, livre, titre, lien, origine, vue, nu, v: verdictImport(prix, cote), ecart: cote != null ? Math.round((prix / cote - 1) * 100) : null, date: dateAnn(lien, vue)[0], site: nomOrigine(origine) });
      }));
      const ligneFiche = (r) => {
        const plusVue = !enLigne(r.origine) && !!(r.vue && ANN.date_ebay && r.vue < ANN.date_ebay);
        const [sansPort, livre] = window.prixAnnonce(r.livre, r.nu, fmt);
        const cPrix = `<td class="ann-prix" data-l="Prix">${sansPort}<span class="an-livre">${livre}</span></td>`;
        const cEtat = `<td class="ann-etat" data-l="État"><span class="ann-badge ann-badge-${r.e.k}" role="img" title="${esc(r.e.long)}" aria-label="${esc(r.e.long)}">${ABREGE[r.e.k]}</span></td>`;
        const cAnnonce = `<td class="ann-annonce">${lienAnn(r.origine, r.lien, r.titre)}${r.origine === 'titre' ? '<span class="ann-titre">trouvée par le titre</span>' : ''}${plusVue ? `<span class="ann-titre" title="Plus vue depuis le ${dateCourte(r.vue)}">plus vue</span>` : ''}</td>`;
        const cEcart = `<td class="ann-ecart" data-l="Écart">${r.v ? `<span class="rc-pastille ${VERDICTS_IMP[r.v][1]}">${VERDICTS_IMP[r.v][0]}</span>` : ''}${r.cote != null ? `<span class="ann-site">site ${fmt(r.cote)} · ${r.ecart > 0 ? '+' : r.ecart < 0 ? '−' : ''}${Math.abs(r.ecart)} %</span>` : ''}</td>`;
        return `<tr>${cAnnonce}${cEtat}<td class="ann-nom" data-l="Site">${r.site}</td>${celluleDate(r.lien, r.vue)}${cPrix}${cEcart}${boutonExclure(r.lien, r.titre)}</tr>`;
      };
      // Tri par clic sur l'en-tête : prix croissant au départ, annonces sans prix en dernier ; un second clic inverse. La date va du plus récent au plus ancien ; l'écart du plus bas au plus haut.
      const TRIS_ANN = { prix: ['Prix', (x, y) => x.prix - y.prix], etat: ['État', (x, y) => x.ie - y.ie || x.prix - y.prix], site: ['Site', (x, y) => x.site.localeCompare(y.site, 'fr') || x.prix - y.prix],
        date: ['Date', (x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0) || x.prix - y.prix], ecart: ['Écart', (x, y) => (x.ecart == null) - (y.ecart == null) || x.ecart - y.ecart || x.prix - y.prix] };
      let tri = 'prix', sens = 1, toutes = false;          // dix lignes d'abord : un livre peut avoir plus de soixante annonces
      const tableau = () => {
        const f = TRIS_ANN[tri][1], avecPrix = lignesTab.filter((r) => r.prix != null).sort((x, y) => sens * f(x, y)), lignes = avecPrix.concat(lignesTab.filter((r) => r.prix == null)), vues = toutes ? lignes : lignes.slice(0, 10);
        const tete = Object.entries(TRIS_ANN).map(([k, [nom]]) => `<th scope="col" class="ann-th-${k}" aria-sort="${k === tri ? (sens > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="ann-tri" data-tri="${k}">${nom}<span aria-hidden="true">${k === tri ? (sens > 0 ? ' ▲' : ' ▼') : ''}</span></button></th>`);
        const ordre = ['annonce', 'etat', 'site', 'date', 'prix', 'ecart'];
        const th = (k) => (k === 'annonce' ? '<th scope="col" class="ann-th-annonce">Annonce</th>' : tete[Object.keys(TRIS_ANN).indexOf(k)]);
        return `<div class="ann-cadre"><table class="ann-tab"><caption class="sr-only">Annonces retenues pour cette édition</caption><thead><tr>${ordre.map(th).join('')}${estNiveau3() ? '<th scope="col" class="ann-th-act"><span class="sr-only">Action</span></th>' : ''}</tr></thead><tbody>${vues.map(ligneFiche).join('')}</tbody></table></div>${vues.length < lignes.length ? `<p class="ann-plus"><button type="button" class="bouton bouton-clair" data-ann-plus>Voir les ${lignes.length - vues.length} autres annonces</button></p>` : ''}`;
      };
      // Chaque annonce retenue compte une fois : plus vue, lot (pas l'offre d'un livre seul), sinon en ligne : même règle que « Offre d'occasion »
      const cats = { ligne: 0, lot: 0, plus: 0 };
      ETATS.forEach((e) => ((par && par[e.k]) || []).forEach(([, titre, lien, origine, vue]) => {
        const plus = !enLigne(origine) && !!(vue && ANN.date_ebay && vue < ANN.date_ebay);
        cats[plus ? 'plus' : /^Lot de /.test(titre) ? 'lot' : 'ligne'] += 1;
      }));
      const segments = [cats.ligne && `${cats.ligne} en ligne`, cats.lot && `${cats.lot} lot${cats.lot > 1 ? 's' : ''}`, cats.plus && `${cats.plus} plus vue${cats.plus > 1 ? 's' : ''}`].filter(Boolean);
      const dont = nb > cats.ligne ? `, dont ${segments.length > 1 ? segments.slice(0, -1).join(', ') + ' et ' + segments[segments.length - 1] : segments[0]}` : '';
      if (resume && (nb || inc.length)) resume.lastChild.textContent = `Annonces retenues (${nb})${dont}${inc.length ? `, ${inc.length} à vérifier` : ''} `;
      if (!nb && !inc.length) { zone.innerHTML = `<p class="sous">${ANN ? `Aucune annonce retenue pour cette édition.` : 'Pas encore de relevé d\'annonces.'}</p>`; return; }
      const dispersions = ETATS.map((e) => { const l = ((par && par[e.k]) || []).map((a) => a[0]); return l.length > 1 && Math.max(...l) > Math.min(...l) * 3 ? `${esc(e.long)} · ${l.length} annonces · prix très dispersés` : ''; }).filter(Boolean);
      const aVerifier = !inc.length ? '' : `<h4>À vérifier · édition incertaine · ${inc.length} annonce${inc.length > 1 ? 's' : ''}</h4><div class="ann-cadre"><table class="ann-tab ann-tab-inc"><caption class="sr-only">Annonces à vérifier</caption><thead><tr><th scope="col">Annonce</th><th scope="col">Site</th><th scope="col">Date</th><th scope="col">Prix</th><th scope="col">Édition</th>${estNiveau3() ? '<th scope="col" class="ann-th-act"><span class="sr-only">Action</span></th>' : ''}</tr></thead><tbody>${[...inc].sort((u, v) => ((u[0] == null) - (v[0] == null)) || u[0] - v[0]).map((a) => ligneAnn(a, ...(a[5] > 1 ? [`1 édition sur ${a[5]} possibles`] : []))).join('')}</tbody></table></div><p class="sous">Annonces dont l'édition n'est pas sûre (titre seul ou plusieurs éditions possibles) : elles ne comptent pas dans le prix.</p>`;
      zone.innerHTML = (!par || !nb ? `<p class="sous">Aucune annonce retenue avec certitude pour cette édition.</p>` : '<div id="ann-tableau">' + tableau() + '</div>') + dispersions.map((t) => `<p class="sous ann-disp">${t}</p>`).join('') + aVerifier + `<p class="sous">Relevé du ${dateCourte(ANN.date_ebay || ANN.date)}. « Plus vue » : l'annonce n'est pas ressortie dans ce relevé (retirée, vendue ou simplement manquée) ; elle peut encore être en ligne. Prix demandés, pas des prix payés.</p>` ;
      zone.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-ann-plus]')) { toutes = true; $('#ann-tableau').innerHTML = tableau(); return; }
        const t = ev.target.closest('[data-tri]');
        if (!t) return;
        const k = t.dataset.tri;
        if (k === tri) sens = -sens; else { tri = k; sens = 1; }
        $('#ann-tableau').innerHTML = tableau();
        const nouveau = $(`#ann-tableau [data-tri="${k}"]`);
        if (nouveau) nouveau.focus();
      });
    });
  }

  /* ---------- Correction des cotes depuis la fiche (propriétaire) ---------- */
  // Visible seulement pour un compte niveau 2 ou 3 connecté (niveau donné par le service technique, voir relais/ et compte.js).
  // L'envoi lance le lot « Corriger des cotes » par le service technique : aucune clé n'est dans le navigateur.
  const estNiveau3 = () => !!window.Cloud && window.Cloud.actif() && !!window.Compte && window.Compte.role() === 'superadmin';   // seul le niveau 3 corrige (niveau donné par le service technique)
  const estNiveau2 = () => !!window.Cloud && window.Cloud.actif() && !!window.Compte && ['admin', 'superadmin'].includes(window.Compte.role());   // niveaux 2 et 3 : l'historique, pas les corrections
  const niveau2Connu = () => !!window.Cloud && window.Cloud.lie() && !!window.Compte && ['admin', 'superadmin'].includes(window.Compte.role());          // niveau connu, même si la connexion se refait : pour afficher ce qui est déjà gardé sur l'appareil
  // Dernière révision d'une fiche : validation la plus récente de l'un de ses états (aujourd'hui, hier ou la date)
  function derniereRevision(b) {
    const infos = ['convenable', 'bon', 'tres_bon'].map((k) => infoPrix(b, k)).filter((i) => i && i.valide && i.date).sort((x, y) => (x.date < y.date ? 1 : -1));
    if (!infos.length) return '<p class="sous corriger-revision">Pas encore révisée.</p>';
    const i = infos[0], aujourdhui = new Date().toISOString().slice(0, 10), ecart = Math.round((Date.parse(aujourdhui) - Date.parse(i.date)) / 86400000);
    const quand = ecart <= 0 ? 'aujourd\'hui' : ecart === 1 ? 'hier' : 'le ' + dateCourte(i.date);
    return `<p class="sous corriger-revision">Dernière révision : <strong>${esc(quand)}</strong>${i.par ? ', par ' + esc(i.par) : ''}.</p>`;
  }
  // Corriger la fiche (titre, série, numéro, suppression) : réservé aux niveau 2, envoyé par le service technique
  function blocFiche(b) {
    const series = [...new Set(DATA.map((x) => x.serie).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'fr'));
    return `<div class="corriger-fiche">
      <form class="corriger" id="corriger-fiche" data-id="${esc(b.id)}">
        <p class="sous">Le titre et la série s'appliquent à toutes les éditions de ce livre ; le numéro et l'éditeur, à cette édition seulement. Pour une nouvelle série, écrivez simplement son nom.</p>
        <div class="corriger-champs corriger-fiche-champs">
          <label>Titre<input type="text" name="titre" maxlength="120" autocomplete="off" value="${esc(b.titre)}"></label>
          <label>Série<input type="text" name="serie" maxlength="120" autocomplete="off" list="liste-series" value="${esc(b.serie)}"></label>
          <label>Numéro<input type="text" name="numero" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(b.numero && b.numero !== '000' ? b.numero : '')}"></label>
          <label class="corriger-fiche-editeur">Éditeur<input type="text" name="editeur" maxlength="120" autocomplete="off" value="${esc(b.editeur)}"></label>
        </div>
        <datalist id="liste-series">${series.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        <div class="corriger-actions"><button type="submit" class="bouton">Enregistrer la fiche</button></div>
        ${window.Compte && window.Compte.role() === 'superadmin' ? `<label class="case corriger-suppr"><input type="checkbox" name="suppr"><span>Supprimer cette édition de la base (jaquette et prix compris)</span></label>
        <div class="corriger-actions"><button type="button" class="bouton bouton-clair" id="corriger-suppr" hidden>Supprimer définitivement cette édition</button></div>` : ''}
        <p class="corriger-msg" id="corriger-fiche-msg" role="status" hidden></p>
      </form>
      <form class="corriger jaquette-form" id="jaquette-fiche" data-id="${esc(b.id)}">
        <p class="sous">Collez l'adresse d'une image : elle ajoute ou remplace la jaquette.</p>
        <label class="jaquette-champ">Adresse de l'image<input type="url" name="adresse" inputmode="url" autocomplete="off" placeholder="https://" maxlength="500"></label>
        <p class="jaquette-apercu" id="jaquette-apercu" hidden><img alt="Aperçu de la jaquette" referrerpolicy="no-referrer" decoding="async"></p>
        <div class="corriger-actions"><button type="submit" class="bouton" disabled>Envoyer la jaquette</button></div>
        <p class="corriger-msg" id="jaquette-msg" role="status" hidden></p>
      </form></div>`;
  }
  function brancherFiche() {
    const f = $('#corriger-fiche');
    if (!f) return;
    const msg = $('#corriger-fiche-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
    const b = DATA.find((x) => x.id === f.dataset.id);
    const numAffiche = b.numero && b.numero !== '000' ? b.numero : '';
    if (f.elements.suppr) f.elements.suppr.addEventListener('change', () => { $('#corriger-suppr').hidden = !f.elements.suppr.checked; });
    const envoyer = async (corrections) => {
      if (!(window.Relais && window.Relais.actif())) return dire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.');
      f.querySelectorAll('button').forEach((x) => { x.disabled = true; }); dire('Envoi en cours…');
      try {
        const r = await window.Relais.envoyerLot('corriger-fiche.yml', { corrections: corrections.join(' | ') });
        if (r.status === 204) dire('Envoyé. Le site sera à jour dans environ 2 minutes : rechargez la page ensuite.');
        else if (r.status === 401 || r.status === 403) dire("Ce compte n'a pas accès à cette fonction, ou la connexion Google a expiré : reconnectez-vous.");
        else dire(`Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
      } catch (e) { dire('Envoi impossible : vérifiez votre connexion.'); }
      f.querySelectorAll('button').forEach((x) => { x.disabled = false; });
    };
    const net = (t) => t.replace(/[;|]/g, ' ').replace(/\s+/g, ' ').trim();
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const l = [], t = net(f.elements.titre.value), se = net(f.elements.serie.value), n = f.elements.numero.value.trim();
      if (t && t !== b.titre) l.push(`${b.id} ; titre ; ${t}`);
      if (se && se !== b.serie) l.push(`${b.id} ; serie ; ${se}`);
      const ed = net(f.elements.editeur.value);
      if (ed && ed !== (b.editeur || '')) l.push(`${b.id} ; editeur ; ${ed}`);
      if (n && n !== numAffiche) { if (!/^\d{1,4}$/.test(n)) return dire('Le numéro doit être un nombre.'); l.push(`${b.id} ; numero ; ${n}`); }
      if (!l.length) return dire("Rien n'a changé.");
      envoyer(l);
    });
    // Jaquette : aperçu chargé dans le navigateur, puis envoi du lot « jaquette.yml » par la même chaîne que les corrections
    const jf = $('#jaquette-fiche');
    if (jf) {
      const champ = jf.elements.adresse, bouton = jf.querySelector('button'), zone = $('#jaquette-apercu'), img = zone.querySelector('img'), jmsg = $('#jaquette-msg');
      const jdire = (t) => { jmsg.textContent = t; jmsg.hidden = !t; };
      let prete = '';          // adresse dont l'aperçu a bien chargé
      champ.addEventListener('input', () => { prete = ''; bouton.disabled = true; zone.hidden = true; jdire(''); });
      champ.addEventListener('change', () => {
        const a = champ.value.trim();
        if (!a) return;
        if (!/^https:\/\/[^\s"<>]{4,480}$/.test(a)) return jdire('Entrez une adresse https.');
        img.onload = () => { prete = a; zone.hidden = false; bouton.disabled = false; };
        img.onerror = () => { prete = ''; zone.hidden = true; bouton.disabled = true; jdire("Aperçu impossible : cette adresse ne mène pas à une image."); };
        img.src = a;
      });
      jf.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (!prete || prete !== champ.value.trim()) return jdire("Vérifiez d'abord l'aperçu de l'image.");
        if (!(window.Relais && window.Relais.actif())) return jdire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.');
        bouton.disabled = true; jdire('Envoi en cours…');
        try {
          const r = await window.Relais.envoyerLot('jaquette.yml', { identifiant: b.id, adresse: prete });
          if (r.status === 204) jdire('Envoyé. La jaquette sera à jour dans environ 2 minutes : rechargez la page ensuite.');
          else if (r.status === 401 || r.status === 403) jdire("Ce compte n'a pas accès à cette fonction, ou la connexion Google a expiré : reconnectez-vous.");
          else jdire(`Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
        } catch (e) { jdire('Envoi impossible : vérifiez votre connexion.'); }
        bouton.disabled = false;
      });
    }
    if ($('#corriger-suppr')) $('#corriger-suppr').addEventListener('click', () => { if (window.confirm(`Supprimer « ${b.titre} » (${b.version}) de la base ? Cette action est définitive.`)) envoyer([`${b.id} ; supprimer`]); });
  }
  function blocCorriger(b) {
    if (!estNiveau3()) return '';
    if (!b.isbn13) return '<h3>Corriger les cotes</h3><p class="sous">Cette fiche n\'a pas d\'ISBN : la correction des cotes n\'est pas possible ici.</p>';
    const champ = ([k, nom]) => `<label>${nom}<input type="text" inputmode="decimal" name="${k}" autocomplete="off" placeholder="${b.prix[k] == null ? '—' : String(b.prix[k]).replace('.', ',')}"></label>`;
    return `<h3>Corriger les cotes</h3>
        ${derniereRevision(b)}
        <form class="corriger" id="corriger" data-isbn="${esc(b.isbn13)}">
          <p class="sous"><strong>Fourchette observée</strong> : le bas vaut convenable, le haut très bon état.</p>
          <div class="corriger-fourchette"><label>De<input type="text" inputmode="decimal" name="mini" autocomplete="off" placeholder="€"></label>
            <label>à<input type="text" inputmode="decimal" name="maxi" autocomplete="off" placeholder="€"></label></div>
          <details class="corriger-detail"><summary>Ou fixer chaque état</summary>
          <p class="sous">Un état vide est déduit des autres. Votre prix prime.</p>
          <div class="corriger-champs">${[['convenable', 'Convenable'], ['bon', 'Bon état'], ['tres_bon', 'Très bon état']].map(champ).join('')}</div></details>
          <div class="corriger-actions"><button type="submit" class="bouton">Enregistrer ces prix</button></div>
          <p class="corriger-msg" id="corriger-msg" role="status" hidden></p>
        </form>`;
  }
  function brancherCorriger() {
    brancherFiche();
    const f = $('#corriger');
    if (!f) return;
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const msg = $('#corriger-msg'), dire = (t) => { msg.textContent = t; msg.hidden = false; };
      const nb = (x) => parseFloat(String(x).replace(',', '.'));
      const v = ['convenable', 'bon', 'tres_bon'].map((k) => f.elements[k].value.trim());
      const mini = f.elements.mini.value.trim(), maxi = f.elements.maxi.value.trim();
      if (mini || maxi) {                                   // fourchette : le bas en convenable, le haut en très bon état, un seul prix en très bon état
        if ([mini, maxi].some((x) => x && !(nb(x) > 0))) return dire('Un des prix de la fourchette n\'est pas un nombre : corrigez-le.');
        if (mini && maxi && nb(mini) > nb(maxi)) return dire('Le prix le plus bas doit venir en premier.');
        if (mini && maxi) { v[0] = mini; v[2] = maxi; } else v[2] = mini || maxi;
      }
      if (v.some((x) => x && !(nb(x) > 0))) return dire('Un des prix n\'est pas un nombre : corrigez-le.');
      if (!v.some(Boolean)) return dire('Indiquez au moins un prix.');
      const ligne = `${f.dataset.isbn} ; ${v.join(' ; ')}`;
      if (!(window.Relais && window.Relais.actif())) return dire('Votre connexion a expiré : reconnectez-vous avec le bouton du compte, en haut de la page.');
      f.querySelector('button').disabled = true; dire('Envoi en cours…');
      try {
        const r = await window.Relais.envoyerLot('corriger-prix.yml', { corrections: ligne });
        if (r.status === 204) dire('Envoyé. Le site sera à jour dans environ 2 minutes : rechargez la page ensuite.');
        else if (r.status === 401 || r.status === 403) dire('Ce compte n\'a pas accès à cette fonction, ou la connexion Google a expiré : reconnectez-vous.');
        else dire(`Échec de l'envoi : ${r.erreur || 'code ' + r.status}.`);
      } catch (e) { dire('Envoi impossible : vérifiez votre connexion.'); }
      f.querySelector('button').disabled = false;
    });
  }

  function ouvrirDepuisAdresse() {
    const id = FICHE_URL;
    if (!id || !DATA.some((b) => b.id === id)) return;
    ouvrirFiche(id);
    if (!CORR_URL) return;
    const ouvrir = () => { const d = $('.corriger-fiche'); if (d) { const acc = d.closest('details.fiche-acc'); if (acc) acc.open = true; } return !!d; };
    if (ouvrir()) return;
    const retenter = () => { if (!estNiveau3()) return; document.removeEventListener('cdh-compte', retenter); ouvrirFiche(id); ouvrir(); };   // le niveau de niveau 2 arrive après le chargement
    document.addEventListener('cdh-compte', retenter);
  }
  let ficheMasquee = null;      // les cotes étaient masquées quand la fiche a été dessinée : elle est redessinée dès que le compte est prêt
  let ficheOuverte = null, RETOUR_FICHE = '';      // RETOUR_FICHE : la jaquette d'où l'on est venu, pour y remettre le focus à la fermeture
  // Tendance du prix d'une édition dans un état, d'après les relevés (niveaux 2 et 3) : taux à droite du titre des prix
  function blocTendance(b, etat) {
    if (!HIST || !HIST.dates || HIST.dates.length < 2) return '';
    const a = HIST.cotes[`${b.id}|${etat}`] || [];
    const points = HIST.dates.map((d, i) => ({ d, v: a[i] })).filter((p) => p.v != null && p.v > 0);
    if (points.length < 2) return '';
    const pct = points[points.length - 1].v / points[0].v - 1;
    const pctTxt = `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${(Math.abs(pct) * 100).toFixed(1).replace('.', ',')} %`;
    const couleur = pct > 0.005 ? 'ev-hausse' : pct < -0.005 ? 'ev-baisse' : 'ev-stable';
    return `<span class="ev-pastille ${couleur}">${pctTxt}</span>`;
  }

  // Offre d'occasion d'une édition (niveaux 2 et 3) : nombre d'annonces en ligne au dernier relevé (eBay, Leboncoin, librairies), servi avec le Butin
  let OFFRE = null, offreChargee = null;
  // Le Butin gardé sur l'appareil s'affiche tout de suite (badges, bandeau, pépites), puis la réponse fraîche le remplace ; sans réponse fraîche (connexion pas prête), on réessaiera
  const apresOffre = () => { majBadgePepites(); majAlerteButin(); if ($('#coll-corps') || $('#hero-coll')) afficherCollection(); };
  const chargerOffre = () => offreChargee || (offreChargee = window.Relais.lireButin((cache) => { if (!OFFRE && cache && cache.offre) { OFFRE = cache; apresOffre(); } }).catch(() => null)
    .then((a) => { if (a && a.offre) OFFRE = a; else offreChargee = null; return OFFRE; }));
  const blocOffre = () => '<section class="fiche-offre fiche-carte" id="fo-zone" aria-labelledby="fo-titre"><h3 id="fo-titre">Offre d\'occasion</h3><div id="fo-corps"><p class="sous">Chargement…</p></div></section>';
  function remplirOffre(b) {
    chargerOffre().then(() => {
      const zone = $('#fo-corps');
      if (ficheOuverte !== b.id || !zone) return;
      if (!OFFRE) { zone.innerHTML = '<p class="sous">Pas encore de relevé d\'annonces.</p>'; return; }
      const fratrie = editionIsbn(b);
      if (!fratrie.length) { zone.innerHTML = '<p class="sous">Pas de relevé pour une édition sans ISBN.</p>'; return; }
      const o = { ebay: 0, lbc: 0, vin: 0, lib: 0, rev: 0, age: null };          // cette édition
      const ages = [];
      fratrie.forEach((x) => { const p = OFFRE.offre[x.isbn13]; if (!p) return; ['ebay', 'lbc', 'vin', 'lib', 'rev'].forEach((k) => { o[k] += p[k] || 0; }); if (p.age != null) ages.push(p.age); });
      if (ages.length) o.age = ages.sort((u, v) => u - v)[Math.floor(ages.length / 2)];
      const n = o.ebay + o.lbc + o.vin + o.lib + o.rev, niv = n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : 3;
      const neuf = b.en_vente === 1;
      const nom = neuf && n === 0 ? 'Disponible neuf' : ['Introuvable', 'Rare', 'Courante', 'Abondante'][niv];
      const barres = neuf && n === 0 ? 3 : niv;
      const parties = [o.ebay && `${o.ebay} sur eBay`, o.lbc && `${o.lbc} sur Leboncoin`, o.vin && `${o.vin} sur Vinted`, o.lib && `${o.lib} en librairie (occasion)`, o.rev && `${o.rev} chez des revendeurs (occasion)`].filter(Boolean);
      const age = o.age == null ? '' : o.age >= 14 ? ` Annonces eBay en ligne depuis environ ${Math.round(o.age / 7)} semaines.` : ` Annonces eBay en ligne depuis ${o.age} jour${o.age > 1 ? 's' : ''}.`;
      zone.innerHTML = `<p class="fo-ligne"><span class="fo-jauge" aria-hidden="true">${[1, 2, 3].map((i) => `<i${i <= barres ? ' class="on"' : ''}></i>`).join('')}</span>${n ? '' : `<strong class="fo-niveau">${nom}</strong>`}<span class="sous">${n ? `${n} annonce${n > 1 ? 's' : ''} en ligne : ${esc(parties.join(' · '))}` : 'aucune annonce trouvée au relevé'}</span></p>`
        + (neuf && n > 0 ? '<p class="sous">Encore en vente neuve.</p>' : '')
        + `<p class="sous fo-note">${esc(age.trim())} Relevé du ${esc(dateCourte(OFFRE.date_ebay || OFFRE.date))}.</p>`;
    });
  }

  // Positionnement (niveaux 2 et 3) : où se situe l'édition parmi les autres (annonces en ligne et cote), puis le rythme des nouvelles annonces
  const blocPosition = () => '<details class="fiche-position fiche-carte fiche-acc" id="fp-zone"><summary id="fp-titre">' + iconeAcc('radar') + 'Le radar du héros</summary><div id="fp-corps"><p class="sous">Chargement…</p></div></details>';
  const SOURCES_FP = [['vin', 'Vinted', 'vinted'], ['ebay', 'eBay', 'ebay'], ['lbc', 'Leboncoin', 'leboncoin'], ['lib', 'Librairies', 'librairie']];
  const SENS_OFFRE_FP = { peu: 'rare à trouver', moyen: 'une offre moyenne', beaucoup: 'facile à trouver' };
  const TITRES_PRIX_FP = { cher: ' et cher', bas: ' et bon marché', moyen: ', à un prix moyen' };
  const LECTURES_FP = {
    'beaucoup/cher': "Le marché est actif : on en trouve facilement, mais il reste coûteux.", 'peu/cher': 'Peu de vendeurs et un prix élevé : il est difficile de mettre la main dessus.',
    'beaucoup/bas': 'Il est facile à trouver, et son prix reste bas.', 'peu/bas': 'Un petit marché : peu de vendeurs et un prix bas.',
    'beaucoup/moyen': 'On en trouve facilement, à un prix courant.', 'peu/moyen': 'Il est assez rare, à un prix courant.',
    'moyen/cher': "L'offre est courante, mais le prix est élevé.", 'moyen/bas': "L'offre est courante, et le prix est bas.",
    'moyen/moyen': "Rien d'extrême : l'offre et le prix sont dans la moyenne des livres du guide.",
    'aucune/cher': 'Aucun vendeur ne le propose, et sa cote est élevée.', 'aucune/bas': 'Aucun vendeur ne le propose, et sa cote est basse.', 'aucune/moyen': 'Aucun vendeur ne le propose en ce moment.' };
  // Zone 1 à 4 du guide PDF : annonces et cote comparées aux médianes de tous les livres (au-dessus de la médiane : « beaucoup », « cher »)
  const ZONES_FICHE = window.ZONES_LIVRE, ORDRE_ZONES = window.ORDRE_ZONES;
  // Rend la fonction « livre → zone » (0 à 3, null si non classé), ou null sans relevé d'annonces
  function classeurZones() {
    const cote = (x) => (x.prix && (x.prix.tres_bon || x.prix.bon)) || 0;
    const zone = OFFRE && window.classeurZones(OFFRE.offre, DATA.map((x) => ({ isbn: x.isbn13, cote: cote(x) })));
    return zone ? (b) => zone(b.isbn13, cote(b)) : null;
  }
  // Damier de la collection : exemplaires et valeur par zone, dans l'ordre de lecture (zones 1 à 4)
  function compterZones(lignes) {
    const zoneDe = classeurZones();
    if (!zoneDe) return null;
    const cases = [0, 1, 2, 3].map(() => ({ n: 0, v: 0 }));
    let hors = 0;
    lignes.forEach(({ b, c }) => { const q = zoneDe(b); if (q == null) { hors += c.qte; return; } cases[q].n += c.qte; cases[q].v += valeurLigne(b, c) || 0; });
    return { cases, hors };
  }
  const LIEN_DAMIER = '<a class="damier-aide" href="aide.html#q-damier">Comment la lire ?</a>';
  function damierDiscret(bl) {
    const z = compterZones(bl.lignes);
    return `<div class="damier-mini"><a class="dm-grille" href="collection.html#analyse" title="Voir la carte de ma collection">${ORDRE_ZONES.map((q, i) => `<b class="dz${i + 1}"><span class="sr-only">${ZONES_FICHE[q][1]} : </span>${z ? z.cases[q].n : '…'}</b>`).join('')}</a><div><small>En haut, les plus chers.<br>À gauche, les plus rares.</small>${LIEN_DAMIER}</div></div>`;
  }
  function damierComplet(bl) {
    const z = compterZones(bl.lignes);
    return `<section class="damier" aria-labelledby="titre-damier"><div class="damier-tete"><h3 id="titre-damier">La carte de ma collection</h3>${LIEN_DAMIER}</div>
      <div class="damier-cadre"><div class="damier-y" aria-hidden="true"><span>Cher</span><span>Bon marché</span></div>
        ${ORDRE_ZONES.map((q, i) => `<div class="dz${i + 1}"><b>${z ? z.cases[q].n : '…'}</b><strong>${ZONES_FICHE[q][1]}</strong><span class="sr-only">${ZONES_FICHE[q][2]}</span><span>${z ? fmtE(z.cases[q].v) : '…'}</span></div>`).join('')}
        <div class="damier-x" aria-hidden="true"><span>Peu d'annonces</span><span>Beaucoup d'annonces</span></div></div>
      ${z && z.hors ? `<p class="sous">${z.hors} livre${z.hors > 1 ? 's' : ''} non classé${z.hors > 1 ? 's' : ''}, faute d'ISBN ou de cote.</p>` : ''}</section>`;
  }
  function remplirZone(b) {
    chargerOffre().then(() => {
      const e = $('#fiche-zone');
      if (ficheOuverte !== b.id || !e) return;
      const zoneDe = classeurZones(), q = zoneDe ? zoneDe(b) : null;
      if (q == null) { e.hidden = true; return; }
      const [num, nom, sens] = ZONES_FICHE[q];
      e.textContent = `${num} · ${nom}`; e.title = `${num} du guide : ${sens.toLowerCase()}`;
    }).catch(() => { const e = $('#fiche-zone'); if (e) e.hidden = true; });
  }
  function remplirPosition(b) {
    chargerOffre().then(() => {
      const zone = $('#fp-corps');
      if (ficheOuverte !== b.id || !zone) return;
      if (!OFFRE || !OFFRE.offre || !b.isbn13) { zone.innerHTML = '<p class="sous">Pas encore de relevé d\'annonces.</p>'; return; }
      const nbAnnonces = (o) => (o ? (o.ebay || 0) + (o.lbc || 0) + (o.vin || 0) + (o.lib || 0) + (o.rev || 0) : 0);
      const coteFp = (x) => (x.prix && (x.prix.tres_bon || x.prix.bon)) || 0;
      const pts = DATA.filter((x) => x.isbn13 && coteFp(x) > 0).map((x) => ({ id: x.id, n: nbAnnonces(OFFRE.offre[x.isbn13]), p: coteFp(x), tbe: !!(x.prix && x.prix.tres_bon) }));
      const moi = pts.find((x) => x.id === b.id);
      const part = (f) => Math.round(100 * pts.filter(f).length / pts.length);
      const boite = (titre, texte) => `<div class="fp-verdict"><b>${esc(titre)}</b>${esc(texte)}</div>`;
      const jauge = (question, valeur, pct, bas, haut, phrase, mediane, inverse) => `<div class="fp-jauge"><div class="fp-jt"><span>${question}</span><span>${valeur}</span></div>
        <div class="fp-piste${inverse ? ' fp-inverse' : ''}" role="img" aria-label="${esc(`${question} ${valeur}. ${phrase.replace(/<[^>]+>/g, '')}`)}"><i class="fp-tick"></i><i class="fp-rep" style="left:${Math.min(97, Math.max(3, pct))}%"></i></div>
        <div class="fp-ext"><span>${bas}</span><span class="fp-med-t">médiane : ${mediane}</span><span>${haut}</span></div><p class="fp-phrase">${phrase}</p></div>`;
      // Cote de l'édition dans le temps (relevés des prix), avec la médiane des livres de même éditeur et même version (éditeur seul sous 5 livres, puis tout le guide) : même état que « Quel prix ? », échelle logique pour garder les deux courbes lisibles
      const histoCote = () => {
        if (!moi || !HIST || !HIST.dates || HIST.dates.length < 2) return '';
        const D = HIST.dates, c = HIST.cotes, tousLivres = DATA.filter((x) => x.isbn13 && coteFp(x) > 0);
        const memeEd = tousLivres.filter((x) => (x.editeur || '') === (b.editeur || '')), memeVer = memeEd.filter((x) => x.version === b.version);
        const [base, libMed] = memeVer.length >= 5 ? [memeVer, `Médiane des ${b.version} ${b.editeur}`] : memeEd.length >= 5 ? [memeEd, `Médiane de l'éditeur ${b.editeur}`] : [tousLivres, 'Médiane du guide'];
        const val = (x, i) => { const v = (c[`${x.id}|${x.prix.tres_bon ? 'tres_bon' : 'bon'}`] || [])[i]; return v > 0 ? v : null; };
        const mine = D.map((_, i) => val(b, i));
        const guide = D.map((_, i) => { const l = base.map((x) => val(x, i)).filter((v) => v != null).sort((u, v) => u - v); return l.length ? l[Math.floor(l.length / 2)] : null; });
        const reels = mine.filter((v) => v != null);
        if (reels.length < 2) return '';
        const dernier = (l) => l.reduce((r, v) => (v != null ? v : r), null), dJ = jourCourt;
        const i1 = mine.findIndex((v) => v != null), v0 = mine[i1], v1 = dernier(mine);
        const phrase = phraseCote('Cote', v0, v1, D[i1]);
        const gM = dernier(guide), etat = b.prix.tres_bon ? 'très bon' : 'bon';
        const svg = courbeCote(mine, guide, `Cote en ${etat} état du ${dJ(D[0])} au ${dJ(D[D.length - 1])} : ${phrase} ${libMed} : ${gM != null ? fmt(gM) : 'inconnue'}.`);
        return `<h4 class="fp-sous">La cote dans le temps</h4><p class="sous">${phrase}</p><div class="fp-cadre">${svg}</div>
          <p class="fp-leg"><span><i class="fp-pastille-moi"></i>Ce livre (${etat} état)</span><span><i class="fp-pastille-med"></i>${esc(libMed)}${gM != null ? ` : ${fmt(gM)}` : ''}</span></p>`;
      };
      let haut = '';
      if (moi && pts.length > 20) {
        const pctN = part((x) => x.n < moi.n), pctP = part((x) => x.p < moi.p);
        const offre = moi.n === 0 ? 'aucune' : pctN >= 75 ? 'beaucoup' : pctN <= 25 ? 'peu' : 'moyen';
        const prix = pctP >= 75 ? 'cher' : pctP <= 25 ? 'bas' : 'moyen';
        const pl = (n) => `${n} annonce${n > 1 ? 's' : ''}`;
        const titre = offre === 'aucune' ? 'Aucune annonce en ce moment' : `${pl(moi.n)} : ${SENS_OFFRE_FP[offre]}${TITRES_PRIX_FP[prix]}`;
        // Seuils en nombre d'annonces : « rare à trouver » jusqu'à maxRare, « facile à trouver » à partir de minFacile (quart bas et quart haut des livres du guide)
        const valeurs = [...new Set(pts.map((x) => x.n))].sort((u, v) => u - v);
        const maxRare = Math.max(...valeurs.filter((v) => part((x) => x.n < v) <= 25), 0), minFacile = valeurs.find((v) => part((x) => x.n < v) >= 75);
        const seuils = `Rare : ${maxRare === 0 ? 'aucune annonce' : `${pl(maxRare)} ou moins`}${minFacile != null ? ` · Facile : ${minFacile} ou plus` : ''} (d'après les autres livres).`;
        const W = 350, H = 220, gx = 36, gy = 10, gb = 30, dr = 12;
        const nmax = Math.max(10, ...pts.map((x) => x.n)) + 1;
        const lx = (n) => gx + (Math.log(n + 1) / Math.log(nmax + 1)) * (W - gx - dr);
        const lo = Math.log(Math.max(1, Math.min(...pts.map((x) => x.p))) * 0.8), hi = Math.log(Math.max(...pts.map((x) => x.p)) * 1.15);
        const ly = (p) => gy + (H - gy - gb) * (1 - (Math.log(p) - lo) / (hi - lo));
        const med = (l) => { const s = [...l].sort((u, v) => u - v); return s[Math.floor(s.length / 2)]; };
        const mn = med(pts.map((x) => x.n)), mp = med(pts.map((x) => x.p));
        const cx = lx(moi.n), cy = ly(moi.p), droite = cx > W * 0.72;
        const svgA = `<svg class="fp-svg" viewBox="-14 0 ${W + 14} ${H}" width="100%" role="img" aria-label="${esc(`${b.titre} parmi les autres éditions : ${moi.n} annonce${moi.n > 1 ? 's' : ''} en ligne, cote ${fmt(moi.p)}.`)}">`
          + `<line x1="${lx(mn).toFixed(1)}" x2="${lx(mn).toFixed(1)}" y1="${gy}" y2="${H - gb}" class="fp-med"/><line x1="${gx}" x2="${W - dr}" y1="${ly(mp).toFixed(1)}" y2="${ly(mp).toFixed(1)}" class="fp-med"/>`
          + `<text x="${lx(mn).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="fp-ax fp-ax-med">médiane : ${mn}</text><text x="${gx - 6}" y="${(ly(mp) - 2).toFixed(1)}" text-anchor="end" class="fp-ax fp-ax-med">médiane</text><text x="${gx - 6}" y="${(ly(mp) + 9).toFixed(1)}" text-anchor="end" class="fp-ax fp-ax-med">${fmt(mp)}</text>`
          + `<text x="${gx + 6}" y="${gy + 12}" class="fp-zone-t">Peu d'annonces, cher</text><text x="${W - dr - 2}" y="${gy + 12}" text-anchor="end" class="fp-zone-t">Beaucoup d'annonces, cher</text>`
          + `<text x="${gx + 6}" y="${H - gb - 6}" class="fp-zone-t">Peu d'annonces, bon marché</text><text x="${W - dr - 2}" y="${H - gb - 6}" text-anchor="end" class="fp-zone-t">Beaucoup d'annonces, bon marché</text>`
          + pts.filter((x) => x.id !== b.id).map((x) => `<circle cx="${lx(x.n).toFixed(1)}" cy="${ly(x.p).toFixed(1)}" r="2.2" class="fp-pt"/>`).join('')
          + `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="12" class="fp-halo"/><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" class="fp-moi"/>`
          + `<text x="${(droite ? cx - 11 : cx + 11).toFixed(1)}" y="${(cy < gy + 18 ? cy + 18 : cy - 12).toFixed(1)}" text-anchor="${droite ? 'end' : 'start'}" class="fp-nom">Ce livre</text>`
          + `<text x="${gx - 6}" y="${gy + 4}" text-anchor="end" class="fp-ax">cher</text><text x="${gx - 6}" y="${H - gb}" text-anchor="end" class="fp-ax">pas cher</text>`
          + `<text x="${gx}" y="${H - 8}" class="fp-ax">← peu d'annonces</text><text x="${W - dr}" y="${H - 8}" text-anchor="end" class="fp-ax">beaucoup d'annonces →</text></svg>`;
        haut = `<p class="sous">Ce bloc compare cette édition aux autres éditions du guide : combien d'annonces, à quel prix, et si le marché bouge.</p>
          ${boite(titre, LECTURES_FP[`${offre}/${prix}`])}
          ${jauge("Combien d'annonces ?", moi.n ? pl(moi.n) + ' en ce moment' : 'aucune en ce moment', moi.n ? pctN : 0, "peu<small>rare à trouver</small>", "beaucoup<small>facile à trouver</small>", moi.n ? `Plus d'annonces que <b>${pctN} livres sur 100</b>.` : 'Aucune annonce en ce moment.', `${mn}<small>annonce${mn > 1 ? 's' : ''}</small>`, true)}
          ${jauge('Quel prix ?', `${fmt(moi.p)} en ${moi.tbe ? 'très bon' : 'bon'} état`, pctP, 'bon marché', 'cher', `Plus cher que <b>${pctP} livres sur 100</b>.`, fmt(mp))}
          <p class="sous fp-note">${seuils}</p>
          <p class="sous fp-note">Médiane : la moitié des livres est en dessous, l'autre au-dessus.</p>
          <details class="fp-detail"><summary>Voir tous les livres sur un graphique</summary>
            <p class="sous">Chaque point est une édition du guide. Plus il est à droite, plus il y a d'annonces ; plus il est haut, plus le livre est cher. Les pointillés marquent la médiane de tous les livres : ${mn} annonce${mn > 1 ? 's' : ''} et ${fmt(mp)}.</p>
            <div class="fp-cadre">${svgA}</div></details>`;
      }
      let bas = '';
      const o = OFFRE.offre[b.isbn13] || {}, nouv = o.nouv || {};
      if (Object.values(OFFRE.offre).some((x) => x.nouv)) {          // données publiées : sans elles, le graphique ne dirait rien de vrai
        const par = [0, 1, 2, 3].map((k) => SOURCES_FP.map(([cle, , cls]) => [cls, (nouv[cle] || [0, 0, 0, 0])[k]]));
        const tot = par.map((s) => s.reduce((t, [, v]) => t + v, 0)), maxi = Math.max(1, ...tot);
        const noms = ['il y a 3 sem.', 'il y a 2 sem.', 'sem. dernière', 'cette semaine'];
        const [a0, a1] = [tot[3], tot[2]];
        const vide = tot.every((v) => v === 0);
        const pl = (n) => `${n} nouvelle${n > 1 ? 's' : ''} annonce${n > 1 ? 's' : ''}`;
        const phrase = `${pl(a0)} cette semaine, contre ${a1} la semaine dernière.`;
        const verdict = vide ? boite('Aucune nouvelle annonce', 'Aucune nouvelle annonce sur les 4 dernières semaines.')
          : a0 > a1 * 1.3 && a0 - a1 >= 2 ? boite("Ça s'accélère", phrase) : a0 < a1 * 0.7 && a1 - a0 >= 2 ? boite('Ça ralentit', phrase) : boite('Le rythme est stable', phrase);
        const barres = par.map((s, k) => {
          const x = 30 + k * 78; let y = 96, g = '';
          s.forEach(([cls, v]) => { if (!v) return; const h = 74 * v / maxi; y -= h; g += `<rect x="${x}" y="${y.toFixed(1)}" width="54" height="${h.toFixed(1)}" rx="3" class="fp-b fp-b-${cls}"/>`; });
          return `${g}<text x="${x + 27}" y="${tot[k] ? (y - 6).toFixed(1) : 90}" text-anchor="middle" class="fp-val">${tot[k]}</text><text x="${x + 27}" y="114" text-anchor="middle" class="fp-ax">${noms[k]}</text>`;
        }).join('');
        const presentes = SOURCES_FP.filter(([cle]) => (nouv[cle] || []).some((v) => v));
        bas = `<h4 class="fp-sous">Le marché bouge-t-il ?</h4>${verdict}`
          + (vide ? '' : `<div class="fp-cadre"><svg class="fp-svg" viewBox="0 0 350 122" width="100%" role="img" aria-label="${esc(`Nouvelles annonces par semaine : ${tot.join(', ')} (de la plus ancienne à la plus récente)`)}">${barres}<line x1="20" x2="340" y1="96" y2="96" class="fp-gr"/></svg></div>
          <p class="sous">Nouvelles annonces vues pour la première fois, par semaine.</p>
          ${presentes.length ? `<p class="fp-leg">${presentes.map(([, nom, cls]) => `<span><i class="fp-b-${cls}"></i>${nom}</span>`).join('')}</p>` : ''}`);
      }
      const temps = histoCote();
      zone.innerHTML = haut || bas || temps ? haut + temps + bas : '<p class="sous">Pas assez de données pour situer cette édition.</p>';
    });
  }

  function ouvrirFiche(id) {
    const b = DATA.find((x) => x.id === id);
    if (!b) return;
    ficheOuverte = id; ficheMasquee = cotesMasquees();
    if (sansCompte()) {                       // fiches distinctes consultées pendant la visite : sert à proposer la connexion (voir inviterApresFiches)
      try { const vus = new Set(JSON.parse(sessionStorage.getItem('cdh-fiches-vues') || '[]')); vus.add(b.livre_id); sessionStorage.setItem('cdh-fiches-vues', JSON.stringify([...vus])); } catch (e) { /* stockage indisponible */ }
    }
    const sel = etatDe(S.h);
    const autres = DATA.filter((x) => x.livre_id === b.livre_id).sort((x, y) => x.version_n - y.version_n);
    const ligne = (nom, val) => (val ? `<div><dt>${nom}</dt><dd>${val}</dd></div>` : '');
    const annee = b.annee ? (b.annee_bnf && b.annee_bnf !== b.annee ? `${b.annee} <span class="sous">(notice BnF : ${b.annee_bnf})</span>` : b.annee) : '';
    const notice = b.notice ? `<a href="${esc(b.notice)}" target="_blank" rel="noopener">Notice de la BnF</a>` : '';
    const fond = b.couverture_grande || b.couverture;
    const zoneFiche = $('#fiche-contenu');
    zoneFiche.classList.toggle('a-fond', !!fond);
    if (fond) zoneFiche.style.setProperty('--fond', `url("${racine(fond)}")`); else zoneFiche.style.removeProperty('--fond');
    $('#fiche-contenu').innerHTML = `
      ${fond ? '<div class="fiche-fond" aria-hidden="true"></div>' : ''}
      <div class="fiche">
        <div class="fiche-haut">
          <div class="fiche-couv"><div class="couv-cadre">${b.couverture_grande
            ? `<img src="${esc(racine(b.couverture_grande))}" alt="Jaquette de ${esc(b.titre)}" width="300" height="420" decoding="async" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">`
            : tuile(b)}<div class="coll-surimage" id="coll-sur">${collEtats(b)}</div></div><div class="coll-sous" id="coll-sous">${collSous(b)}</div></div>
          <div>
            <div class="fiche-tete"><h2 id="fiche-titre">${esc(b.titre)}</h2>
              <button type="button" class="fermer" id="fermer" aria-label="Fermer la fiche">×</button></div>
            <p class="fiche-sous"><span class="badge">${esc(b.version)}</span><span>${esc(b.serie)}${esc(numero(b))}</span>${pastilleRarete(b)}${estNiveau2() ? '<span class="rarete zone-pastille" id="fiche-zone">Zone …</span>' : ''}${b.parution ? `<span class="rarete" title="Livre annoncé, pas encore en librairie">Paraît le ${new Date(b.parution + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</span>` : ''}${b.en_vente === 1 ? '<span>· encore en vente neuve</span>' : ''}</p>
            ${b.parution && b.isbn13 ? `<p class="fiche-precommande"><span>Précommander :</span>${[['Libraires', `https://www.leslibraires.fr/livre/${b.isbn13}`], ['Fnac', `https://www.fnac.com/SearchResult/ResultList.aspx?Search=${b.isbn13}`], ['Amazon', `https://www.amazon.fr/s?k=${b.isbn13}`]].map(([nom, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="${nom} (nouvel onglet)">${nom} ↗</a>`).join('')}</p>` : ''}
            <p class="fiche-faits">${[b.auteurs, b.editeur, b.annee, b.pages && `${b.pages} pages`].filter(Boolean).map((x) => `<span>${esc(String(x))}</span>`).join('')}</p>
            <div class="note-livre" id="note-livre" hidden></div>
            ${cotesMasquees() ? `<h3 class="fiche-cotes-titre">Prix de cette édition${estNiveau2() ? blocTendance(b, sel.k) : ''}</h3>
        <div class="cotes">${ETATS.map((e) => `<div class="${e.k === sel.k ? 'choisi' : ''}"><span class="petit">${e.k === 'tres_bon' ? '<abbr title="Très bon état">TBE</abbr>' : e.court}</span><span class="valeur repere" aria-label="${b.prix[e.k] == null ? 'sans cote' : 'niveau de prix ' + niveauCote(b.prix[e.k], e.k) + ' sur 5'}">${repere(b.prix[e.k], e.k)}</span></div>`).join('')}</div>
        <p class="sous legende-prix"><span class="niveaux">${LEGENDE_NIVEAUX}</span>Les prix estimés sont réservés aux comptes connectés.</p>` : `<h3 class="fiche-cotes-titre">Prix de cette édition${estNiveau2() ? blocTendance(b, sel.k) : ''}</h3>
        <div class="cotes">${ETATS.map((e) => `<div class="${e.k === sel.k ? 'choisi' : ''}"><span class="petit">${e.k === 'tres_bon' ? '<abbr title="Très bon état">TBE</abbr>' : e.court}</span><span class="valeur">${fmt(b.prix[e.k])}</span>${originePrix(b, e.k) ? `<span class="prix-origine">${originePrix(b, e.k)}</span>` : ''}</div>`).join('')}</div>
        <p class="sous legende-prix">${legendePrix(b, sel.k) ? `<b>${esc(sel.long)} :</b> ${legendePrix(b, sel.k)}` : ''}</p>`}
          </div>
        </div>
        ${estNiveau3() ? `<details class="fiche-carte fiche-acc fiche-cotes-gestion"><summary>${iconeAcc('outils')}Outils de cotes</summary>
        ${incoherence(b) ? `<p class="sous incoh-fiche"><span class="incoh-flag">Prix à vérifier</span> ${esc(incoherence(b))}.</p>${blocLissage(b)}` : ''}
        <div class="hors-marche" id="hors-marche" hidden></div>
        ${blocCorriger(b)}</details>` : ''}
        ${voitAnnonces() ? blocAnnonces(b) : blocRecherche(b)}
        ${estNiveau2() ? blocPosition() : ''}
        <details class="fiche-carte fiche-acc fiche-details"><summary>${iconeAcc('details')}Détails du livre et autres éditions</summary>
        <dl class="infos">
              ${ligne('Auteurs', esc(b.auteurs))}${ligne('Traducteur', esc(b.traducteur))}${ligne('Illustrateur', esc(b.illustrateur))}
              ${ligne('Éditeur', esc(b.editeur))}${ligne('Collection', esc(b.collection))}${ligne('Année d\'édition', annee)}
              ${ligne('Pages', b.pages)}${ligne('Rareté', b.rarete ? RARETE[b.rarete.niveau] : '')}${ligne('ISBN', esc(b.isbn13))}${ligne('Source', notice)}
            </dl>

        ${blocNeuf(b)}
        ${autres.length > 1 ? `<h3>Les ${autres.length} éditions de ce livre</h3>
        <div class="autres">${autres.map((x) => `<button type="button" class="autre${x.id === b.id ? ' courante' : ''}" data-autre="${esc(x.id)}" aria-label="Édition ${esc(x.version)}${x.annee ? ', ' + x.annee : ''}">
          ${x.couverture ? `<img src="${esc(racine(x.couverture))}" alt="" width="88" height="124" loading="lazy" data-i="${esc((x.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(x)}
          <span class="v">${esc(x.version)}<small>${x.annee ?? ''}</small></span><span class="p">${coteTxt(x.prix[sel.k], sel.k, true)}</span></button>`).join('')}</div>` : ''}
        </details>
        ${prixAnciens() ? `<p class="sous" style="margin-top:16px">Cotes d'archives, issues d'un ancien relevé qui n'est plus mis à jour : un ordre de grandeur, pas la cote du jour.</p>` : ''}
        ${estNiveau3Brut() ? `<details class="fiche-carte fiche-acc fiche-gestion"><summary>${iconeAcc('gestion')}Gestion de la fiche</summary>${blocFiche(b)}</details>` : ''}
      </div>`;
    const dlg = $('#fiche');
    if (window.Notes) window.Notes.rendre($('#note-livre'), b.livre_id);
    brancherFicheCollection(b);
    brancherCorriger();
    if (estNiveau3()) brancherLissage(b);
    if (voitAnnonces()) remplirAnnonces(b);
    if (estNiveau2()) { remplirOffre(b); remplirPosition(b); remplirZone(b); }
    $('#fermer').addEventListener('click', () => dlg.close());
    $('#fiche-contenu').querySelectorAll('[data-autre]').forEach((el) =>
      el.addEventListener('click', () => { if (el.dataset.autre !== b.id) ouvrirFiche(el.dataset.autre); }));
    if (!dlg.open) { RETOUR_FICHE = (document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id) || ''; dlg.tabIndex = -1; dlg.showModal(); dlg.focus({ preventScroll: true }); }          // la fiche reçoit le focus, pas son premier bouton
    dlg.scrollTop = 0;
  }

  // Clic sur une carte ou un titre
  document.addEventListener('click', (e) => {
    const etatBtn = e.target.closest('button[data-etat-possede]');
    if (etatBtn) {
      const id = etatBtn.dataset.etatPossede, depuisAjout = !!etatBtn.closest('#ca-res');
      basculerPossede(id, etatBtn.dataset.e);
      if (depuisAjout && COLL[id]) retourAjoutColl(id);          // le livre est ajouté : retour au champ pour le suivant, sans remonter à la main
      return;
    }
    const vendreBtn = e.target.closest('button[data-vendre-carte]');
    if (vendreBtn) { basculerVendre(vendreBtn.dataset.vendreCarte); return; }
    const souhaitBtn = e.target.closest('button[data-souhait-carte]');
    if (souhaitBtn) { basculerSouhait(souhaitBtn.dataset.souhaitCarte); return; }
    const carte = e.target.closest('button[data-id]') || (e.target.closest('.livre-carte .prix') && e.target.closest('.livre-carte').querySelector('button.ouvrir'));
    if (carte) ouvrirFiche(carte.dataset.id);
  });

  // Une jaquette qui ne charge pas est remplacée par une tuile (l'événement « error » ne remonte pas : phase de capture)
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.i) return;
    const t = document.createElement('span');
    t.className = 'jaq-vide';
    t.setAttribute('aria-hidden', 'true');
    t.textContent = img.dataset.i;
    img.replaceWith(t);
  }, true);


  /* ---------- Ma collection : stockage local, estimation, import / export ---------- */
  const CLE = 'cote-collection-v1';
  /* Format du fichier de sauvegarde (JSON) et du lien de transfert.
     Règles pour ne jamais casser le fichier d'un visiteur :
     1. le livre est identifié par son ISBN (stable), le reste n'est que de l'affichage ;
     2. on peut AJOUTER des champs librement ; renommer ou retirer un champ impose de passer au format suivant
        ET d'écrire ici la conversion de l'ancien format, que l'on ne supprime jamais ;
     3. un champ ou un livre inconnu est ignoré et signalé, il ne fait jamais échouer l'import. */
  const FORMAT_FICHIER = 1;
  let COLL = {};
  let COLL_PRET = false;                       // vrai quand la collection de l'appareil est lue : jusque-là, COLL est vide et ne doit jamais être synchronisée
  let stockageOk = true;
  const chargerColl = () => {
    try { COLL = JSON.parse(localStorage.getItem(CLE) || '{}') || {}; } catch (e) { COLL = {}; stockageOk = false; }
    // Frais de port gardés à part par une version précédente : ils rejoignent le prix payé du livre (livraison comprise)
    Object.values(COLL).forEach((c) => { if (c && c.port > 0) { if (c.prix != null) c.prix = Math.round((c.prix + c.port / (c.qte || 1)) * 100) / 100; delete c.port; } else if (c) delete c.port; });
  };
  // « À trouver » : livres recherchés, rangés dans le même fichier synchronisé sous la clé « souhait:<id> ».
  // Un livre entré dans la collection quitte la liste tout seul.
  const CLE_S = 'cote-souhaits-v1', PRE = 'souhait:';
  let SOUH = {};
  const chargerSouh = () => { try { SOUH = JSON.parse(localStorage.getItem(CLE_S) || '{}') || {}; } catch (e) { SOUH = {}; } };
  const purgerSouh = () => { Object.keys(SOUH).forEach((id) => { if (COLL[id]) delete SOUH[id]; }); };
  const sauverLocal = () => {
    purgerSouh();
    try { localStorage.setItem(CLE, JSON.stringify(COLL)); localStorage.setItem(CLE_S, JSON.stringify(SOUH)); stockageOk = true; } catch (e) { stockageOk = false; }
  };
  const toutSynchro = () => {
    purgerSouh();
    const t = Object.assign({}, COLL);
    Object.keys(SOUH).forEach((id) => { t[PRE + id] = SOUH[id]; });
    return t;
  };
  // Chaque modification est gardée sur l'appareil, puis envoyée au Drive de la personne connectée (groupée, voir cloud.js)
  const adopterCloud = (c) => {
    COLL = {}; SOUH = {};
    Object.keys(c || {}).forEach((k) => { if (k.indexOf(PRE) === 0) SOUH[k.slice(PRE.length)] = c[k]; else COLL[k] = c[k]; });
    sauverLocal(); afficher();
  };
  const sauverColl = () => {
    sauverLocal();
    if (window.Cloud) window.Cloud.planifier(toutSynchro, adopterCloud);
    document.dispatchEvent(new Event('cdh-collection'));
  };
  document.addEventListener('cdh-compte', rafraichirPepites);
  window.addEventListener('load', rafraichirPepites);
  window.AppCollection = { lire: toutSynchro, adopter: adopterCloud, nb: () => Object.keys(COLL).length, pret: () => COLL_PRET };
  // Construire sa collection exige un compte Google (consulter reste libre). `suite` est rejouée après la connexion.
  const garde = (suite) => !window.Compte || window.Compte.exiger(suite);
  const dansCompte = () => !!window.Compte && window.Compte.actif() && !!window.Cloud && window.Cloud.lie();
  const sansCompte = () => !!window.Compte && window.Compte.actif() && !window.Cloud.lie();
  // Cotes chiffrées réservées aux comptes : un visiteur voit un niveau de 1 à 5 euros (€ à €€€€€), jamais le chiffre. Tant que la configuration du compte
  // n'est pas lue, on masque aussi (pas d'affichage furtif des chiffres).
  const cotesMasquees = () => !!window.Compte && !dansCompte() && (!window.Compte.pret() || window.Compte.actif());
  // Cinq niveaux à seuils fixes (en euros) : moins de 10, 10 à 20, 20 à 40, 40 à 70, 70 et plus. Les mêmes seuils pour les trois états.
  const SEUILS_COTE = [10, 20, 40, 70];
  const niveauCote = (v, k) => (v == null ? 0 : 1 + SEUILS_COTE.filter((x) => v >= x).length);
  const LEGENDE_NIVEAUX = [['€', '&lt; 10'], ['€€', '10–20'], ['€€€', '20–40'], ['€€€€', '40–70'], ['€€€€€', '&gt; 70']]
    .map(([n, t]) => `<span class="nowrap"><strong>${n}</strong> ${t}</span>`).join('');
  const repere = (v, k) => (v == null ? '—' : '€'.repeat(niveauCote(v, k)));
  const coteTxt = (v, k, court) => (cotesMasquees() ? repere(v, k, court) : fmt(v));
  // Accès discret au Butin sur l'accueil : niveaux 2 et 3 (le rôle arrive après le chargement)
  let nbButinNouveaux = 0;          // quand le bandeau « nouvelles annonces au Butin » est affiché, le bouton « Butin » de la carte est masqué (pas de doublon)
  const majButin = () => { const l = $('#hero-butin'); if (l) l.hidden = !estNiveau2() || nbButinNouveaux > 0; };
  document.addEventListener('cdh-compte', majButin);
  majButin();
  // Accueil, niveau 3 seul : dernières mises à jour automatiques du site (relevé des prix, ajouts, corrections, publication), lues dans l'historique public des lots,
  // pour savoir d'un coup d'œil quand le dernier a tourné et s'il a réussi. Gardé cinq minutes dans le navigateur.
  // Lots automatiques suivis : fichier du lot, nom affiché, et ce qu'il fait (pour les pastilles de l'accueil, niveau 3 seul)
  const FAMILLES = [
    ['prix-ebay.yml', 'Import eBay', 'Met à jour les cotes à partir des annonces eBay et des prix en librairie. Chaque jour vers 6 h : balayage rapide, et relevé complet (environ 1 h 30) un jour sur deux ; ou à la demande.'],
    ['releve-leboncoin.yml', 'Import Leboncoin', 'Met la cote à jour avec les annonces reçues du bot sur Leboncoin. La date est celle de la dernière réception ; orange après 2 h sans import, de 6 h à 23 h.'],
    ['releve-leboncoin.yml', 'Import Vinted', 'Met la cote à jour avec les annonces reçues du bot sur Vinted. La date est celle de la dernière réception ; orange après 2 h sans import, de 6 h à 23 h.'],
    ['ajout-isbn.yml', 'Ajout de livres', 'Ajoute au site les livres envoyés depuis la page « Ajouter des livres ».'],
    ['corriger-fiche.yml', 'Correction de fiches', 'Applique une correction de titre, de série ou de numéro faite depuis une fiche.'],
    ['corriger-prix.yml', 'Correction de cotes', 'Applique une cote corrigée ou confirmée depuis le site (« Confirmer ces prix »).'],
    ['pages.yml', 'Publication du site', 'Met en ligne la dernière version du site. Suit chaque changement : environ 2 minutes.'],
    ['veille-parutions.yml', 'Veille des parutions', 'Cherche chaque jour les livres annoncés et pas encore parus.'],
  ];
  const DISCRET = 'pages.yml';          // lot affiché seulement quand il échoue
  const IMPORTS_LBC = 'releve-leboncoin.yml:lbc';          // lot dont la ligne ouvre la liste des derniers imports Leboncoin
  const IMPORTS_VINTED = 'releve-leboncoin.yml:vinted';    // lot dont la ligne ouvre la liste des derniers imports Vinted
  let urlJournalImports = '';
  const depuisMin = (d) => {
    const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    return m < 2 ? 'à l\'instant' : m < 60 ? `il y a ${m} min` : m < 36 * 60 ? `il y a ${Math.round(m / 60)} h` : `il y a ${Math.round(m / 1440)} jours`;
  };
  // Derniers imports Leboncoin : lus dans les demandes que le bot envoie chaque soir (historique public du dépôt), gardées cinq minutes
  const csvLignes = (texte) => {
    const lignes = []; let champ = '', ligne = [], entre = false;
    for (let i = 0; i < texte.length; i += 1) {
      const c = texte[i];
      if (entre) { if (c === '"' && texte[i + 1] === '"') { champ += '"'; i += 1; } else if (c === '"') entre = false; else champ += c; }
      else if (c === '"') entre = true;
      else if (c === ',') { ligne.push(champ); champ = ''; }
      else if (c === '\n') { ligne.push(champ); lignes.push(ligne); ligne = []; champ = ''; }
      else if (c !== '\r') champ += c;
    }
    if (champ || ligne.length) { ligne.push(champ); lignes.push(ligne); }
    return lignes;
  };
  // Tous les imports des 24 dernières heures (jusqu'à 200 demandes lues, deux pages au plus) ; s'il n'y en a aucun, les trois derniers
  // Imports montrés : ceux des 24 dernières heures, sinon les trois derniers ; puis le filtre de source (même règle avec ou sans copie de session)
  function choisirImports(tous, filtre_source) {
    const limite = Date.now() - 24 * 3600 * 1000;
    const recents = tous.filter((im) => Date.parse(im.t) >= limite && im.lignes.length > 0);
    const imports = recents.length ? recents : tous.slice(0, 3).filter((im) => im.lignes.length > 0);
    return imports.map((im) => ({ ...im, lignes: im.lignes.filter((a) => !filtre_source || a.source === filtre_source) })).filter((im) => im.lignes.length > 0);
  }
  async function lireImports(filtre_source = null) {
    const CLE = 'cdh-imports-lbc-24h-v4';
    try {
      const c = JSON.parse(sessionStorage.getItem(CLE) || 'null');
      if (c && Date.now() - c.t < 300000) return choisirImports(c.imports, filtre_source);
    } catch (e) { /* pas de cache */ }
    const limite = Date.now() - 24 * 3600 * 1000;
    let demandes = [];
    for (let page = 1; page <= 2; page += 1) {
      const r = await fetch(`https://api.github.com/repos/loliba92/LDVELH/issues?state=all&per_page=100&page=${page}&sort=created&direction=desc`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!r.ok) { if (page === 1) throw new Error(r.status); break; }
      const lot = await r.json();
      demandes = demandes.concat(lot);
      if (lot.length < 100 || (lot.length && Date.parse(lot[lot.length - 1].created_at) < limite)) break;          // on a remonté au-delà de 24 heures
    }
    const tous = demandes.filter((x) => !x.pull_request && /^Relevé Leboncoin/.test(x.title || '')).map((x) => {
      const m = /```csv\s*\n([\s\S]*?)```/.exec(x.body || '');
      const l = m ? csvLignes(m[1].trim()) : [];
      const [tete, ...corps] = l;
      const col = (nom) => (tete || []).indexOf(nom);
      const lignes = corps.filter((c) => c.length > 4).map((c) => {
        // Prix payé = prix de l'annonce + frais (colonne fdp) ; relevés d'avant cette colonne : Vinted se commande toujours, mêmes frais par défaut que le site
        const nu = parseFloat(c[col('prix')]), lien = c[col('lien')] || '', vinted = /(^|\.)vinted\./i.test(lien.split('/')[2] || '');
        const brut = col('fdp') >= 0 ? (c[col('fdp')] || '').trim() : '';
        const fdp = brut !== '' ? parseFloat(brut) : vinted ? Math.round((nu * 0.05 + 0.7 + 3) * 100) / 100 : 0;
        return { isbn: c[col('isbn13')], etat: c[col('etat')], prix: Math.round((nu + (fdp || 0)) * 100) / 100, fdp: fdp || 0, titre: c[col('titre')], lien, statut: c[col('statut')], verif: col('verif') >= 0 && (c[col('verif')] || '').trim() === '1', source: vinted ? 'vinted' : 'leboncoin',
          lot: (col('lot') >= 0 ? c[col('lot')] || '' : '').split('|').map((s) => s.trim()).filter(Boolean), confirmation: col('confirmation') >= 0 ? (c[col('confirmation')] || '').trim() : '' };
      });
      const sources = new Set(lignes.map((a) => a.source));
      return { t: x.created_at, lignes, sources: [...sources] };
    });
    try { sessionStorage.setItem(CLE, JSON.stringify({ t: Date.now(), imports: tous })); } catch (e) { /* idem */ }
    return choisirImports(tous, filtre_source);
  }
  // Position du prix d'une annonce par rapport au prix du site (même état) : mêmes seuils que « Annonces reçues » et le Butin
  const VERDICTS_IMP = { super: ['🔥 Super pépite', 'rc-v-super'], pepite: ['Pépite', 'rc-v-pepite'], dessous: ['Pas cher', 'rc-v-dessous'], dans: ['Dans les prix', 'rc-v-dans'], dessus: ['Trop cher', 'rc-v-dessus'], cher: ['Très cher', 'rc-v-cher'] };
  const verdictImport = window.verdictPrix;
  // Un lot : une ligne par livre, au prix de sa part (prix livré réparti au prorata du prix du très bon état, comme le site)
  const etalerImport = (a) => {
    if (!(a.lot && a.lot.length > 1)) return [a];
    const quantite = {}; a.lot.forEach((i) => { quantite[i] = (quantite[i] || 0) + 1; });
    const isbns = Object.keys(quantite), tbe = isbns.map((i) => { const e = DATA.find((b) => b.isbn13 === i); return e && e.prix ? e.prix.tres_bon : null; });
    const connus = tbe.filter((x) => x > 0), moyen = connus.length ? connus.reduce((s, x) => s + x, 0) / connus.length : 1;
    const poids = tbe.map((x) => (x > 0 ? x : moyen)), total = isbns.reduce((s, i, k) => s + poids[k] * quantite[i], 0);
    return isbns.map((i, k) => ({ ...a, isbn: i, prix: Math.round(a.prix * poids[k] / total * 100) / 100, fdp: Math.round(a.fdp * poids[k] / total * 100) / 100, lotDe: { n: a.lot.length, prix: a.prix, fdp: a.fdp }, lot: [] }));
  };
  const RANG_IMPORT = { super: -1, pepite: 0, dessous: 1, dans: 2, dessus: 3, cher: 4 };
  const infosImport = (a) => {
    const ed = DATA.find((b) => b.isbn13 === a.isbn), pub = ed && ed.prix ? ed.prix[etatDe(a.etat).k] : null, vendu = a.statut === 'vendu';
    return { ed, pub, vendu, v: vendu || a.verif ? null : verdictImport(a.prix - a.fdp, pub) };          // une édition à vérifier n'a pas d'étiquette « pépite » : la décote n'est pas fiable
  };
  // Une annonce : le titre et le prix sur la première ligne, le verdict et le détail sur la seconde ; toute la ligne ouvre l'annonce
  const ligneImport = (a) => {
    const { ed, pub, vendu, v } = infosImport(a);
    const nom = ed ? (a.verif ? ed.titre : `${ed.titre} (${ed.version})`) : a.isbn;          // une édition à vérifier s'affiche sans numéro de version
    const src = /(^|\.)vinted\./i.test((a.lien || '').split('/')[2] || '') ? 'Vinted' : 'Leboncoin';
    const [sansPort, livre] = window.prixAnnonce(a.prix, a.fdp > 0 ? Math.round((a.prix - a.fdp) * 100) / 100 : null, fmt);
    const ecart = pub ? Math.round(((a.prix - a.fdp) / pub - 1) * 100) : 0;
    const detail = [a.verif ? 'édition à vérifier' : '', etatDe(a.etat).long, a.lotDe ? `lot de ${a.lotDe.n} livres${a.confirmation ? ` (${a.confirmation})` : ''} · annonce à ${fmt(a.lotDe.prix)}${a.lotDe.fdp > 0 ? ` dont ${fmt(a.lotDe.fdp)} de frais` : ''}` : '', vendu ? 'vendu' : pub != null ? `site ${fmt(pub)} · ${ecart > 0 ? '+' : ecart < 0 ? '−' : ''}${Math.abs(ecart)} %` : 'pas de prix sur le site'].filter(Boolean).join(' · ');
    return `<li class="imp-li${vendu ? ' imp-vendu' : ''}"><a class="imp-titre" href="${esc(a.lien)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir l'annonce ${src} (nouvel onglet) : ${esc(nom)}">${esc(nom)}</a><b class="imp-prix">${sansPort}<span class="an-livre">${livre}</span></b>
      <span class="imp-ligne2"><span class="imp-src imp-src-${src === 'Vinted' ? 'v' : 'l'}">${src}</span>${a.lotDe ? `<span class="an-lot-ligne">Lot de ${a.lotDe.n}</span>` : ''}${v ? `<span class="rc-pastille ${VERDICTS_IMP[v][1]}">${VERDICTS_IMP[v][0]}</span>` : ''}<span>${esc(detail)}</span></span></li>`;
  };
  async function ouvrirImports(filtre_source = null) {
    let dlg = $('#imp-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'imp-dialog'; dlg.className = 'an-dialog'; dlg.setAttribute('aria-labelledby', 'imp-titre');
      dlg.innerHTML = '<div class="an-cadre"><div class="an-tete"><p class="surtitre" id="imp-titre">Imports du bot</p><button type="button" class="bouton bouton-clair" id="imp-fermer">Fermer</button></div><div id="imp-corps" class="imp-corps"></div></div>';
      document.body.appendChild(dlg);
      dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.id === 'imp-fermer') dlg.close(); });
    }
    const titre = filtre_source === 'leboncoin' ? 'Imports Leboncoin' : filtre_source === 'vinted' ? 'Imports Vinted' : 'Imports du bot (Leboncoin et Vinted)';
    $('#imp-titre').textContent = titre;
    const corps = $('#imp-corps');
    corps.innerHTML = '<p class="sous">Chargement…</p>';
    dlg.showModal();
    try {
      const imports = await lireImports(filtre_source);
      majLigneImports(true);          // la ligne de l'accueil reprend ce que la fenêtre vient de lire (copie de session : aucune requête de plus)
      const quand = (iso) => new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ' ·');
      const rang = (a) => { const { v, vendu } = infosImport(a); return vendu ? 9 : v ? RANG_IMPORT[v] : 8; };          // les pépites d'abord, les annonces vendues à la fin
      const avecAnnonces = imports.filter((im) => im.lignes.length), sans = imports.length - avecAnnonces.length;
      const total = avecAnnonces.reduce((t, im) => t + im.lignes.length, 0);
      const resume = imports.length ? `<p class="imp-resume"><b>24 dernières heures</b> · ${imports.length} import${imports.length > 1 ? 's' : ''} · ${total} annonce${total > 1 ? 's' : ''}</p>` : '';
      corps.innerHTML = resume + (avecAnnonces.length ? avecAnnonces.map((im) => {
        const lignes = im.lignes.flatMap(etalerImport).map((a, k) => [a, k]).sort((x, y) => rang(x[0]) - rang(y[0]) || x[1] - y[1]).map((x) => x[0]);
        return `<h4 class="imp-tete"><span class="imp-quand">${esc(quand(im.t))}</span><span class="imp-compte">${im.lignes.length} annonce${im.lignes.length > 1 ? 's' : ''}</span></h4><ul class="imp-liste">${lignes.map(ligneImport).join('')}</ul>`;
      }).join('') : '<p class="sous">Aucun import avec des annonces dans l\'historique récent.</p>')
        + (sans ? `<p class="sous">${sans} import${sans > 1 ? 's' : ''} sans nouvelle annonce.</p>` : '')
        + (urlJournalImports ? `<p class="sous"><a href="${esc(urlJournalImports)}" target="_blank" rel="noopener noreferrer">Journal de la dernière exécution ↗</a></p>` : '');
    } catch (e) { corps.innerHTML = '<p class="sous">Impossible de lire l\'historique pour le moment (limite de l\'interface publique de GitHub). Réessayez dans quelques minutes.</p>'; }
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-imports]');
    if (btn) {
      const source = btn.dataset.source || null;
      ouvrirImports(source);
    }
  });
  let majFaite = false;
  function initMaj() {
    const bloc = $('#rv-maj');
    if (!bloc || majFaite || !estNiveau3()) return;
    majFaite = true;
    // Dernière exécution de chaque lot, lue dans l'historique public de GitHub (une demande par lot : un lot rare, comme l'import du soir,
    // ne se perd pas derrière les publications). Gardé cinq minutes dans le navigateur.
    const CLE = 'cdh-rv-lots2';
    const lire = () => { try { const c = JSON.parse(sessionStorage.getItem(CLE) || 'null'); if (c && Date.now() - c.t < 300000) return Promise.resolve(c.runs); } catch (e) { /* pas de cache */ }
      return Promise.all(FAMILLES.map(([f]) => fetch(`https://api.github.com/repos/loliba92/LDVELH/actions/workflows/${f}/runs?per_page=5`, { headers: { Accept: 'application/vnd.github+json' } })
        .then((r) => (r.ok ? r.json() : { illisible: true })).then((d) => { if (d.illisible) return { illisible: true }; const l = d.workflow_runs || []; const x = l[0] || null; if (x) x.reussi = l.find((y) => y.status === 'completed' && y.conclusion === 'success') || null; return x; }).catch(() => ({ illisible: true }))))
        .then((l) => {
          const runs = {};
          let illisibles = 0;
          l.forEach((x, i) => { if (x && x.illisible) { illisibles += 1; runs[FAMILLES[i][0]] = { illisible: true }; return; } if (x) runs[FAMILLES[i][0]] = { st: x.status, c: x.conclusion, t: x.status === 'completed' ? x.updated_at : x.run_started_at, u: x.html_url, ok: x.reussi ? x.reussi.updated_at : null }; });
          if (!Object.keys(runs).length || illisibles === FAMILLES.length) throw new Error('indisponible');
          if (!illisibles) try { sessionStorage.setItem(CLE, JSON.stringify({ t: Date.now(), runs })); } catch (e) { /* idem */ }          // une lecture refusée n'est pas gardée : elle est retentée au prochain affichage
          return runs;
        }); };
    lire().then((runs) => {
      const etat = (r) => (r.st !== 'completed' ? ['en cours', 'en-cours'] : r.c === 'success' ? ['réussi', 'ok'] : r.c === 'cancelled' ? ['annulé', 'annule'] : ['échec', 'echec']);
      const quand = (r) => { const d = new Date(r.t); return `${depuisMin(d)} (${d.toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })})`; };
      const lots = FAMILLES.map(([f, nom, aide], i) => {
        const r = runs[f];
        if (r && r.illisible) return { nom, aide, cls: 'vide', quand: 'non lisible pour le moment (limite GitHub)', txt: 'non lisible pour le moment', u: '', detail: '', discret: f === DISCRET, imports: false, source: null };
        const source = f === 'releve-leboncoin.yml' && nom === 'Import Leboncoin' ? 'leboncoin' : f === 'releve-leboncoin.yml' && nom === 'Import Vinted' ? 'vinted' : null;
        if (!r) return { nom, aide, cls: 'vide', quand: 'pas d\'exécution récente', txt: 'pas d\'exécution récente', u: '', detail: '', discret: f === DISCRET, imports: source || (f === IMPORTS_LBC || f === IMPORTS_VINTED), source };
        const [txt, cls] = etat(r), d = new Date(r.t), jours = (Date.now() - d.getTime()) / 86400000;
        const retard = f === 'veille-parutions.yml' && jours > 2;          // GitHub peut sauter un passage programmé : on le voit ici plutôt que de le deviner
        // Relevé eBay arrêté par la limite d'appels du jour (le lot s'annule alors de lui-même, voir prix-ebay.yml) : ce n'est pas une panne, rien n'est perdu
        const limite = f === 'prix-ebay.yml' && r.c === 'cancelled';
        if (limite) return { nom, aide, cls: 'annule', quand: `limite eBay atteinte, rien n'est perdu${r.ok ? ` · dernier relevé ${depuisMin(new Date(r.ok))}` : ''}`, txt: "arrêté par la limite d'appels eBay", u: r.u, detail: quand(r), discret: false, imports: false, source };
        return { nom, aide, cls: retard ? 'echec' : cls, quand: retard ? `en retard : ${Math.floor(jours)} jours` : depuisMin(d), txt: retard ? 'en retard' : txt, u: r.u, detail: quand(r), discret: f === DISCRET, imports: source || (f === IMPORTS_LBC || f === IMPORTS_VINTED), source };
      }).filter((l) => !l.discret || l.cls === 'echec');         // la publication du site n'apparaît qu'en cas d'échec : sinon le site ne se met plus à jour, sans aucun signe visible
      const mal = lots.filter((l) => l.cls === 'echec'), enCours = lots.filter((l) => l.cls === 'en-cours');
      const global = mal.length ? 'echec' : enCours.length ? 'en-cours' : 'ok';
      const bilan = mal.length ? `${mal.length} problème${mal.length > 1 ? 's' : ''} : ${mal.map((l) => esc(l.nom)).join(', ')}`
        : `Tout va bien${enCours.length ? ` · ${enCours.length} en cours` : ''}`;
      const rang = { echec: 0, 'en-cours': 1 };                              // les problèmes d'abord, puis ce qui tourne
      const lignes = lots.map((l, i) => [l, i]).sort((a, b) => (rang[a[0].cls] ?? 2) - (rang[b[0].cls] ?? 2) || a[1] - b[1]).map(([l]) => {
        const tick = l.nom === 'Import eBay' ? 'ebay' : l.source;          // pastille « annonces du jour vs moyenne à cette heure », remplie par majTickers
        const corps = `<span class="maj-point" aria-hidden="true"></span><span class="maj-nom">${esc(l.nom)}</span><span class="maj-quand">${esc(l.quand)}</span>${tick ? `<span class="maj-tick" data-tick="${tick}">…</span>` : ''}`;
        const sourceAttr = l.source ? ` data-source="${esc(l.source)}"` : '';
        if (l.imports && l.u) { urlJournalImports = l.u; return `<li><button type="button" class="maj-ligne maj-${l.cls}${l.quand.length > 34 ? ' maj-long' : ''}" data-imports${sourceAttr} title="${esc(l.aide)}">${corps}<span class="sr-only"> : ${esc(l.txt)}, ${esc(l.detail)}. Voir les derniers imports</span></button></li>`; }
        return l.u
          ? `<li><a class="maj-ligne maj-${l.cls}${l.quand.length > 34 ? ' maj-long' : ''}" href="${esc(l.u)}" target="_blank" rel="noopener noreferrer" title="${esc(l.aide)}">${corps}<span class="sr-only"> : ${esc(l.txt)}, ${esc(l.detail)}. Ouvrir le détail (nouvel onglet)</span></a></li>`
          : `<li><div class="maj-ligne maj-vide" title="${esc(l.aide)}">${corps}</div></li>`;
      });
      bloc.innerHTML = `<details class="maj maj-${global}-global"><summary class="maj-resume"><span class="maj-point" aria-hidden="true"></span><span class="maj-texte"><span class="maj-etiq">Mises à jour automatiques</span><span class="maj-etat">${bilan}</span></span><span class="maj-fleche" aria-hidden="true"></span></summary>`
        + `<ul class="maj-liste">${lignes.join('')}</ul>`
        + '<p class="maj-rythme"><a href="butin.html#rythme">Voir la page Rythme</a></p>'
        + '<details class="maj-aide"><summary>À quoi sert chaque ligne ?</summary><p class="sous">Touchez une ligne pour ouvrir son détail sur GitHub (journal, erreur éventuelle). Vert : réussi. Orange : plus de 2 h sans import (de 6 h à 23 h). Doré qui clignote : en cours. Rouge : échec, ou veille en retard. Gris : pas d\'exécution récente, ou limite d\'appels eBay atteinte (rien n\'est perdu).</p><ul>'
        + FAMILLES.filter(([f, nom]) => lots.some((l) => l.nom === nom)).map(([, nom, aide]) => {
            // Pour les imports, afficher les deux lignes LBC et Vinted au lieu de les regrouper
            if (nom === 'Import Leboncoin' && lots.some((l) => l.nom === 'Import Vinted')) return '';
            return `<li><strong>${esc(nom)}</strong> : ${esc(aide)}</li>`;
          }).join('') + '</ul></details></details>';
      bloc.hidden = false;
      majLigneImports();
      chargerOffre().then(majTickers);
    }).catch(() => { /* historique indisponible (limite de l'interface publique) : rien n'est affiché */ });
  }
  // Pastilles des lignes d'import (niveau 3) : annonces nouvelles de la plateforme depuis 5 h jusqu'à l'heure du dernier relevé, et moyenne des 3 jours précédents à la même heure.
  // Badge rouge à 0 annonce, orange sous la moyenne, vert au-dessus ; sans couleur si égal ou sans moyenne.
  // Seuls les jours complets comptent (après le début du comptage par plateforme) ; sans eux, la moyenne est « … ».
  const TICK_DEBUT_H = 5, TICK_JOURS = 3;
  const tickHeure = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Paris' });
  const tickJour = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  function calculerTickers() {
    const c = OFFRE && OFFRE.captures;
    if (!c || !c.heures_src || !c.maj || Number.isNaN(Date.parse(c.maj))) return null;
    const fin = Date.parse(c.maj), jour0 = tickJour(fin), h0 = Number(tickHeure.format(fin));
    const cumul = {}, presents = new Set();          // cumul[source][jour] : annonces de 5 h à l'heure du relevé
    Object.entries(c.heures_src).forEach(([cle, parSource]) => {
      const t = Date.parse(cle + ':00:00Z'); if (Number.isNaN(t)) return;
      const j = tickJour(t), h = Number(tickHeure.format(t));
      presents.add(j);
      if (h < TICK_DEBUT_H || h > h0) return;
      Object.entries(parSource).forEach(([src, n]) => { cumul[src] = cumul[src] || {}; cumul[src][j] = (cumul[src][j] || 0) + n; });
    });
    const precedents = [];
    for (let k = 1; k <= TICK_JOURS; k += 1) { const j = tickJour(fin - k * 86400000); if (presents.has(j) && c.heures_src_depuis && j > c.heures_src_depuis) precedents.push(j); }
    const sortie = { h: h0 };
    ['vinted', 'leboncoin', 'ebay'].forEach((src) => {
      const n = (cumul[src] || {})[jour0] || 0;
      const moy = precedents.length ? precedents.reduce((t, j) => t + ((cumul[src] || {})[j] || 0), 0) / precedents.length : null;
      sortie[src] = { n, moy, jours: precedents.length };
    });
    return sortie;
  }
  function majTickers() {
    const zones = document.querySelectorAll('[data-tick]');
    if (!zones.length) return;
    const t = calculerTickers();
    zones.forEach((z) => {
      const x = t && t[z.dataset.tick];
      if (!x) { z.textContent = '…'; z.removeAttribute('title'); return; }
      const moy = x.moy == null ? '…' : x.moy >= 10 ? String(Math.round(x.moy)) : x.moy.toFixed(1).replace(/\.0$/, '').replace('.', ',');
      const mref = x.moy == null ? null : x.moy >= 10 ? Math.round(x.moy) : Math.round(x.moy * 10) / 10;          // on compare à la moyenne affichée
      const etat = x.n === 0 ? 'zero' : mref == null ? '' : x.n < mref ? 'bas' : x.n > mref ? 'haut' : '';
      const fleche = etat === 'haut' ? ' ▲' : etat === 'bas' ? ' ▼' : '';
      const verdict = { zero: 'aucune annonce', bas: 'en dessous de la moyenne', haut: 'au-dessus de la moyenne' }[etat] || '';
      const phrase = `${x.n} annonce${x.n > 1 ? 's' : ''} depuis 5 h, à ${t.h} h` + (x.moy == null ? ' · moyenne pas encore disponible (comptage par plateforme commencé récemment)' : ` · moyenne à la même heure : ${moy} (${x.jours} jour${x.jours > 1 ? 's' : ''} précédent${x.jours > 1 ? 's' : ''})`) + (verdict ? `, ${verdict}` : '');
      z.innerHTML = `<span class="maj-badge${etat ? ` maj-badge-${etat}` : ''}"><b>${x.n}</b> vs ${moy} à ${t.h} h${fleche ? `<span aria-hidden="true">${fleche}</span>` : ''}</span><span class="sr-only"> : ${esc(phrase)}</span>`;
      z.title = phrase;
    });
  }
  // Détecte les erreurs DataDome récentes dans les commentaires de l'issue
  async function verifierErrorDatadome() {
    const CLE = 'cdh-imports-erreur-dd-24h';
    try {
      const c = JSON.parse(sessionStorage.getItem(CLE) || 'null');
      if (c && Date.now() - c.t < 300000) return c.hasError;
    } catch (e) { /* pas de cache */ }
    try {
      const limite = Date.now() - 24 * 3600 * 1000;
      let demandes = [];
      for (let page = 1; page <= 2; page += 1) {
        const r = await fetch(`https://api.github.com/repos/loliba92/LDVELH/issues?state=all&per_page=100&page=${page}&sort=created&direction=desc`, { headers: { Accept: 'application/vnd.github+json' } });
        if (!r.ok) { if (page === 1) throw new Error(r.status); break; }
        const lot = await r.json();
        demandes = demandes.concat(lot);
        if (lot.length < 100 || (lot.length && Date.parse(lot[lot.length - 1].created_at) < limite)) break;
      }
      const dernier = demandes.find((x) => !x.pull_request && /^Relevé Leboncoin/.test(x.title || ''));
      if (!dernier || !dernier.comments) { try { sessionStorage.setItem(CLE, JSON.stringify({ t: Date.now(), hasError: false })); } catch (e) { /* idem */ } return false; }
      const r = await fetch(`https://api.github.com/repos/loliba92/LDVELH/issues/${dernier.number}/comments`, { headers: { Accept: 'application/vnd.github+json' } });
      if (!r.ok) throw new Error(r.status);
      const commentaires = await r.json();
      const hasError = commentaires.some((c) => /datadome/i.test(c.body || ''));
      try { sessionStorage.setItem(CLE, JSON.stringify({ t: Date.now(), hasError })); } catch (e) { /* idem */ }
      return hasError;
    } catch (e) { return false; }
  }
  // Lignes « Import Leboncoin » et « Import Vinted » de l'accueil : dernier import par source, ses livres et le total sur 24 h
  // « il y a X min » est recalculé chaque minute à partir de l'horodatage déjà lu (aucune requête) ; les données sont relues au retour de la page au premier plan
  // si la lecture a plus de 5 minutes, et par la fenêtre des imports quand elle vient de les lire
  const QUAND_IMPORTS = {};
  let derniereMajImports = 0, derniereErreurImports = false;
  const afficherQuandImports = () => Object.entries(QUAND_IMPORTS).forEach(([source, x]) => {
    const cible = document.querySelector(`[data-imports][data-source="${source}"] .maj-quand`);
    if (!cible) return;
    cible.textContent = `${x.dernier ? depuisMin(new Date(x.dernier)) : 'aucun import'}${x.reste}`;
    cible.closest('.maj-ligne').classList.toggle('maj-long-tel', cible.textContent.length > 34);          // texte long : sous le nom sur téléphone, pas à côté
  });
  setInterval(afficherQuandImports, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && derniereMajImports && Date.now() - derniereMajImports > 300000) majLigneImports(); });
  async function majLigneImports(sansErreur = false) {
    const cibles = document.querySelectorAll('[data-imports][data-source] .maj-quand');
    if (!cibles.length) return;
    try {
      const limite = Date.now() - 24 * 3600 * 1000;
      const importsLbc = await lireImports('leboncoin');
      const importsVinted = await lireImports('vinted');
      const aUnErreur = sansErreur ? derniereErreurImports : await verifierErrorDatadome();
      derniereErreurImports = aUnErreur; derniereMajImports = Date.now();
      const maj = (imports, source) => {
        const cible = document.querySelector(`[data-imports][data-source="${source}"] .maj-quand`);
        if (!cible) return;
        const recents = imports.filter((im) => Date.parse(im.t) >= limite);
        const lignes = recents.flatMap((im) => im.lignes);
        const n = lignes.length, p = lignes.flatMap(etalerImport).filter((a) => infosImport(a).v === 'pepite').length;
        const dernier = imports.reduce((m, im) => Math.max(m, Date.parse(im.t) || 0), 0);
        const quand = dernier ? depuisMin(new Date(dernier)) : 'aucun import';
        const ligne = document.querySelector(`[data-imports][data-source="${source}"]`);
        if (ligne) {
          // Orange : pause (2 h à 6 h sans import) ; Rouge : erreur DataDome ou pause > 6 h
          const t = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date());
          const h = +t.find((x) => x.type === 'hour').value, mn = +t.find((x) => x.type === 'minute').value;
          const depuis6h = Date.now() - ((h - 6) * 60 + mn) * 60000;
          const actif = h >= 6 && h < 23;
          const delai = !!dernier ? Date.now() - Math.max(dernier, depuis6h) : null;
          // Rouge si erreur DataDome OU pause > 6 h
          const estSevere = !!delai && (aUnErreur || delai > 6 * 3600 * 1000);
          ligne.classList.toggle('maj-severe', estSevere);
          // Orange si pause 2-6 h ET pas erreur DataDome
          ligne.classList.toggle('maj-retard', !!delai && actif && delai > 2 * 3600 * 1000 && delai <= 6 * 3600 * 1000 && !aUnErreur);
        }
        const dern = imports.reduce((m, im) => (!m || Date.parse(im.t) > Date.parse(m.t) ? im : m), null), nd = dern ? dern.lignes.length : 0;   // livres du dernier import
        const dernierTxt = dern ? `+${nd} livre${nd > 1 ? 's' : ''} · ` : '';
        QUAND_IMPORTS[source] = { dernier, reste: ` · ${dernierTxt}${n ? `${n} sur 24 h${p ? ` (${p} pépite${p > 1 ? 's' : ''})` : ''}` : 'aucun livre sur 24 h'}` };
        afficherQuandImports();
      };
      maj(importsLbc, 'leboncoin');
      maj(importsVinted, 'vinted');
      // Propager l'état au parent si l'un des imports est en retard/sévère
      const conteneur = document.querySelector('.maj.maj-ok-global, .maj.maj-en-cours-global, .maj.maj-echec-global');
      if (conteneur) {
        const lignes = [...document.querySelectorAll('[data-imports][data-source]')];
        const severe = lignes.some((l) => l.classList.contains('maj-severe'));
        const retard = lignes.some((l) => l.classList.contains('maj-retard'));
        const resume = conteneur.querySelector('.maj-resume');
        const etat = conteneur.querySelector('.maj-etat');
        const noms = (cls) => lignes.filter((l) => l.classList.contains(cls)).map((l) => l.querySelector('.maj-nom').textContent);
        if (severe) {
          conteneur.classList.add('maj-imports-severe');
          if (resume) resume.classList.add('maj-severe');
          if (etat && !conteneur.classList.contains('maj-echec-global')) etat.textContent = `${noms('maj-severe').length} problème${noms('maj-severe').length > 1 ? 's' : ''} : ${noms('maj-severe').join(', ')}`;
        }
        if (retard && !severe) {
          conteneur.classList.add('maj-imports-retard');
          if (resume) resume.classList.add('maj-retard');
          if (etat && !conteneur.classList.contains('maj-echec-global')) etat.textContent = `En retard : ${noms('maj-retard').join(', ')}`;
        }
      }
    } catch (e) { /* historique indisponible : les lignes gardent leur libellé d'origine */ }
  }
  document.addEventListener('cdh-compte', initMaj);
  initMaj();
  // Le compte change (connexion, expiration, déconnexion) : la collection et la fiche ouverte se redessinent
  let etaitSansCompte = null, etaitSuper = null, appPrete = false;
  document.addEventListener('cdh-compte', () => {
    if (!appPrete) return;
    const sans = sansCompte();
    afficher();
    if (etaitSansCompte !== null && etaitSansCompte !== sans && ficheOuverte && $('#fiche') && $('#fiche').open) ouvrirFiche(ficheOuverte);
    else if (ficheMasquee !== null && ficheMasquee !== cotesMasquees() && ficheOuverte && $('#fiche') && $('#fiche').open) ouvrirFiche(ficheOuverte);
    etaitSansCompte = sans;
    const super_ = (window.Compte && window.Compte.role()) || '';           // le rôle arrive après l'ouverture de la fiche : le bloc des annonces apparaît (ou disparaît) sans la rouvrir
    if (etaitSuper !== null && etaitSuper !== super_ && ficheOuverte && $('#fiche') && $('#fiche').open) ouvrirFiche(ficheOuverte);
    etaitSuper = super_;
    if (window.Compte) window.Compte.accueillir();
  });
  const annonce = (t) => { $('#annonce').textContent = ''; setTimeout(() => { $('#annonce').textContent = t; }, 30); };
  const parId = () => new Map(DATA.map((b) => [b.id, b]));
  let INDEX = null;
  const livreDe = (id) => (INDEX || (INDEX = parId())).get(id);

  // C / BE / TBE sur une jaquette : ajoute le livre dans cet état ; retoucher l'état choisi le retire
  function basculerPossede(id, etat) {
    const b = livreDe(id);
    if (!b) return;
    if (!garde(() => basculerPossede(id, etat))) return;
    if (COLL[id] && COLL[id].etat === etat) { delete COLL[id]; annonce(`${b.titre} retiré de votre collection.`); }
    else {
      COLL[id] = { etat, qte: (COLL[id] && COLL[id].qte) || 1, ...gv(COLL[id]) };
      annonce(`${b.titre} : en ${etatDe(etat).long.toLowerCase()} dans votre collection.`);
    }
    sauverColl();
    afficher();
  }
  // T sur une jaquette : le livre entre dans la liste « À trouver » ; retoucher T l'en retire
  // Depuis une jaquette de l'étagère : un livre de la collection part dans la liste « à vendre » (ou en revient)
  function basculerVendre(id) {
    const b = livreDe(id);
    if (!b || !COLL[id] || !garde(() => basculerVendre(id))) return;
    if (COLL[id].vendre) { delete COLL[id].vendre; annonce(`${b.titre} retiré de votre liste à vendre.`); }
    else { COLL[id].vendre = true; annonce(`${b.titre} ajouté à votre liste à vendre.`); }
    sauverColl();
    afficher();
  }
  function basculerSouhait(id) {
    const b = livreDe(id);
    if (!b || !garde(() => basculerSouhait(id))) return;
    if (SOUH[id]) { delete SOUH[id]; annonce(`${b.titre} retiré de votre liste à trouver.`); }
    else { SOUH[id] = {}; annonce(`${b.titre} ajouté à votre liste à trouver.`); }
    sauverColl();
    afficher();
  }
  const valeurLigne = (b, c) => (b.prix[c.etat] == null ? null : b.prix[c.etat] * c.qte);
  // Prix payé (facultatif, par exemplaire) : un nombre entre 0,01 et 2000 €, virgule ou point acceptés
  const lirePrix = (t) => { const n = parseFloat(String(t ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 && n <= 2000 ? Math.round(n * 100) / 100 : null; };
  const prixSaisi = (p) => (p == null ? '' : String(p).replace('.', ','));

  function bilan(garder = () => true) {
    const lignes = Object.entries(COLL).map(([id, c]) => ({ b: livreDe(id), c })).filter((x) => x.b).filter((x) => garder(x));
    let total = 0, bas = 0, haut = 0, exemplaires = 0, sansCote = 0, actuels = 0, investi = 0, nbPayes = 0;
    lignes.forEach(({ b, c }) => {
      exemplaires += c.qte;
      const v = valeurLigne(b, c);
      if (c.prix != null) { investi += c.prix * c.qte; nbPayes += c.qte; }
      if (v == null) sansCote += c.qte; else { total += v; if (estActuel(infoPrix(b, c.etat))) actuels += c.qte; }
      bas += (b.prix.convenable ?? 0) * c.qte;
      haut += (b.prix.tres_bon ?? 0) * c.qte;
    });
    return { lignes, total, bas, haut, exemplaires, sansCote, actuels, investi, nbPayes, titres: new Set(lignes.map((x) => x.b.livre_id)).size };
  }

  // Analyses du portefeuille (accueil) : où est la valeur, par série, éditions d'origine, fiabilité des cotes, répartition par état
  function analysesPortefeuille(bl, page = false, avant = '') {
    const L = bl.lignes.map(({ b, c }) => ({ b, c, v: valeurLigne(b, c) })).filter((x) => x.v != null).sort((x, y) => y.v - x.v);
    if (!L.length || !bl.total) return '';
    const somme = (liste) => liste.reduce((t, x) => t + x.v, 0);
    const pc = (v) => `${Math.round((100 * v) / bl.total)} %`;
    const top = L.slice(0, 5), parSerie = new Map();
    L.forEach((x) => parSerie.set(x.b.serie, (parSerie.get(x.b.serie) || 0) + x.v));
    const series = [...parSerie.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
    const origine = somme(L.filter((x) => x.b.version_n === 1)), recent = somme(L.filter((x) => estActuel(infoPrix(x.b, x.c.etat))));
    const exNeufs = bl.lignes.filter((x) => x.b.en_vente === 1).reduce((t, x) => t + x.c.qte, 0);
    const etats = { convenable: 0, bon: 0, tres_bon: 0 };
    bl.lignes.forEach(({ c }) => { if (etats[c.etat] !== undefined) etats[c.etat] += c.qte; });
    const unitaires = L.flatMap((x) => Array(x.c.qte).fill(x.v / x.c.qte)).sort((x, y) => x - y);
    const mediane = unitaires.length % 2 ? unitaires[(unitaires.length - 1) / 2] : (unitaires[unitaires.length / 2 - 1] + unitaires[unitaires.length / 2]) / 2;
    const barre = (v) => `<span class="hc-barre"><i style="width:${Math.max(3, Math.round((100 * v) / bl.total))}%"></i></span>`;
    const entete = page ? `<details class="hc-analyses" id="titre-analyses"><summary>Comprendre mon portefeuille${filtresActifs() ? ' <span class="sous">· selon vos filtres</span>' : ''}</summary><div class="hc-grille hc-grille-page">`
      : `<details class="hc-analyses"><summary>${avant ? 'Comprendre ma collection' : 'Comprendre mon portefeuille'}</summary><div class="hc-grille">${avant}`;
    return `${entete}
      <div><h3>Où se trouve la valeur</h3>
        <p>Vos 5 exemplaires les plus chers pèsent <strong>${pc(somme(top))}</strong> de la valeur.</p>
        ${(() => { const [p1, ...reste] = L.slice(0, 7); const img = (x, l, h) => (x.b.couverture ? `<img src="${esc(racine(x.b.couverture))}" alt="" width="${l}" height="${h}" loading="lazy" decoding="async">` : `<span class="hc-sans-img" style="width:${l}px;height:${h}px"></span>`);
          return `<div class="hc-premier">${img(p1, 56, 84)}<span><small>Le plus précieux</small>${esc(p1.b.titre)} <span class="sous">${esc(p1.b.version)}</span><br><strong>${fmtE(p1.v)}</strong>${p1.c.qte > 1 ? ` <span class="sous">(${p1.c.qte} exemplaires)</span>` : ''}</span></div>
          <ul class="hc-vignettes" aria-label="Les exemplaires suivants, du plus cher au moins cher">${reste.map((x) => `<li title="${esc(x.b.titre)} (${esc(x.b.version)}) : ${fmtE(x.v)}">${img(x, 44, 66)}<strong>${fmtE(x.v)}</strong></li>`).join('')}</ul>`; })()}
      </div>
      <div><h3>Par série</h3><ul class="hc-series">${series.map(([nom, v]) => `<li><span>${esc(nom)}</span><strong>${pc(v)}</strong>${barre(v)}</li>`).join('')}</ul></div>
      <div><h3>Éditions d'origine</h3><p><strong>${pc(origine)}</strong> de la valeur est en première édition (V1). Le reste est en rééditions.</p>
        ${exNeufs ? `<p>${exNeufs} exemplaire${exNeufs > 1 ? 's' : ''} encore vendu${exNeufs > 1 ? 's' : ''} neuf${exNeufs > 1 ? 's' : ''} : leur cote est le prix du neuf.</p>` : ''}</div>
      <div><h3>Fiabilité des cotes</h3><p><strong>${pc(recent)}</strong> de la valeur repose sur des prix récents ; le reste, sur d'anciennes archives (un ordre de grandeur).</p>
        ${bl.sansCote ? `<p>${bl.sansCote} exemplaire${bl.sansCote > 1 ? 's' : ''} sans cote, non compté${bl.sansCote > 1 ? 's' : ''}.</p>` : ''}</div>
      <div><h3>Selon l'état</h3><p>${etats.convenable} en convenable · ${etats.bon} en bon état · ${etats.tres_bon} en très bon état.</p>
        <p>Valeur médiane d'un exemplaire : <strong>${fmtE(mediane)}</strong>. Selon l'état réel, la collection vaut de <strong>${fmtE(bl.bas)}</strong> (tout en convenable) à <strong>${fmtE(bl.haut)}</strong> (tout en très bon état).</p></div>
    </div></details>`;
  }

  // Accueil, vue collectionneur : séries commencées (titres possédés / titres du catalogue), sans aucun montant
  function seriesCollection(bl) {
    const poss = new Map(), tot = new Map();
    bl.lignes.forEach(({ b }) => { (poss.get(b.serie) || poss.set(b.serie, new Set()).get(b.serie)).add(b.livre_id); });
    DATA.forEach((b) => { (tot.get(b.serie) || tot.set(b.serie, new Set()).get(b.serie)).add(b.livre_id); });
    return [...poss].map(([nom, set]) => ({ nom, possedes: set.size, total: tot.get(nom).size })).sort((x, y) => y.possedes - x.possedes || x.nom.localeCompare(y.nom, 'fr'));
  }

  // Éventail de quelques couvertures de la collection (tirées au hasard), anneau des titres par série, série la plus proche d'être complète
  const COULEURS_ANNEAU = ['#c8202f', '#3f7ea8', '#3d8a5c', '#c48a12', '#777777'];
  function apercuVisuel(bl) {
    const series = seriesCollection(bl);
    if (!series.length) return '';
    const vus = new Set(), tops = [];
    bl.lignes.filter((x) => x.b.couverture).sort(() => Math.random() - 0.5).forEach((x) => { if (tops.length < 4 && !vus.has(x.b.livre_id)) { vus.add(x.b.livre_id); tops.push(x); } });
    const nbTitres = series.reduce((t, x) => t + x.possedes, 0);
    const parts = series.slice(0, 3).map((x) => [x.nom, x.possedes]).concat(series.length > 3 ? [['Autres séries', series.slice(3).reduce((t, x) => t + x.possedes, 0)]] : []);
    const r = 32, C = 2 * Math.PI * r;
    let decal = 0;
    const arcs = parts.map(([nom, n], i) => {
      const long = (n / nbTitres) * C, a = `<circle cx="42" cy="42" r="${r}" fill="none" stroke="${COULEURS_ANNEAU[i]}" stroke-width="14" stroke-dasharray="${Math.max(0, long - 1.5)} ${C}" stroke-dashoffset="${-decal}" transform="rotate(-90 42 42)"><title>${esc(nom)} : ${n} titre${n > 1 ? 's' : ''}</title></circle>`;
      decal += long; return a;
    }).join('');
    const legende = parts.map(([nom, n], i) => `<li><i style="background:${COULEURS_ANNEAU[i]}"></i><span>${esc(nom)}</span><b>${n}</b></li>`).join('');
    // la série commencée la plus proche d'être complète (au moins 6 titres au catalogue)
    const encours = series.filter((x) => x.total >= 6 && x.possedes < x.total).sort((x, y) => y.possedes / y.total - x.possedes / x.total || y.total - x.total)[0];
    return `<div class="hc-visuel">
      <div class="hc-eventail" aria-hidden="true">${tops.map((x, i) => `<img style="--i:${i}" src="${esc(racine(x.b.couverture))}" alt="" width="64" height="96" loading="lazy" decoding="async">`).join('')}</div>
      <div class="hc-anneau"><svg viewBox="0 0 84 84" width="84" height="84" role="img" aria-label="Titres possédés par série"><text x="42" y="40" text-anchor="middle" class="hc-anneau-n">${nbTitres}</text><text x="42" y="54" text-anchor="middle" class="hc-anneau-u">titres</text>${arcs}</svg>
        <ul class="hc-legende" aria-label="Titres possédés par série">${legende}</ul></div>
      ${encours ? `<div class="hc-progres"><span>${esc(encours.nom)} <b>${encours.possedes}</b>/${encours.total}</span><span class="hc-barre"><i style="width:${Math.max(3, Math.round((100 * encours.possedes) / encours.total))}%"></i></span>
        <button type="button" class="bouton-lien" data-parcours>${encours.total - encours.possedes === 1 ? 'Il en manque 1' : `Il en manque ${encours.total - encours.possedes}`} →</button></div>` : ''}
    </div>`;
  }

  // Détail repliable de l'accueil : où en est la collection, sans aucun montant
  function contenuCollecteur(bl) {
    const series = seriesCollection(bl);
    if (!series.length) return '';
    const etats = { convenable: 0, bon: 0, tres_bon: 0 };
    let origine = 0, rees = 0, plusAncien = null;
    bl.lignes.forEach(({ b, c }) => {
      if (etats[c.etat] !== undefined) etats[c.etat] += c.qte;
      if (b.version_n === 1) origine += 1; else rees += 1;
      if (b.annee && (!plusAncien || b.annee < plusAncien.b.annee)) plusAncien = { b };
    });
    const completes = series.filter((x) => x.possedes === x.total).length;
    return `
      <div><h3>Vos séries</h3><ul class="hc-series">${series.slice(0, 5).map((x) => `<li><span>${esc(x.nom)}</span><strong>${x.possedes}/${x.total}</strong><span class="hc-barre"><i style="width:${Math.max(3, Math.round((100 * x.possedes) / x.total))}%"></i></span></li>`).join('')}</ul>
        <p class="sous">${series.length} série${series.length > 1 ? 's' : ''} commencée${series.length > 1 ? 's' : ''}${completes ? `, dont ${completes} complète${completes > 1 ? 's' : ''}` : ''}.</p></div>
      <div><h3>Vos éditions</h3><p><strong>${origine}</strong> en première édition (V1), <strong>${rees}</strong> en réédition.</p>
        ${plusAncien ? `<p>Le plus ancien : <strong>${esc(plusAncien.b.titre)}</strong> (${plusAncien.b.annee}).</p>` : ''}</div>
      <div><h3>État de vos exemplaires</h3><p>${etats.convenable} en convenable · ${etats.bon} en bon état · ${etats.tres_bon} en très bon état.</p></div>`;
  }

  // Ligne discrète de chiffres clés, toujours visible (le détail est dans « Comprendre mon portefeuille »)
  function infosRapides(bl, avecSerie = true) {
    const L = bl.lignes.map(({ b, c }) => ({ b, c, v: valeurLigne(b, c) })).filter((x) => x.v != null).sort((x, y) => y.v - x.v);
    if (!L.length || !bl.total) return '';
    const pc = (v) => `${Math.round((100 * v) / bl.total)} %`;
    const somme = (liste) => liste.reduce((t, x) => t + x.v, 0);
    const parSerie = new Map();
    L.forEach((x) => parSerie.set(x.b.serie, (parSerie.get(x.b.serie) || 0) + x.v));
    const [serie, vSerie] = [...parSerie.entries()].sort((x, y) => y[1] - x[1])[0];
    const p1 = L[0], recent = somme(L.filter((x) => estActuel(infoPrix(x.b, x.c.etat))));
    const puce = (html, titre) => `<li title="${esc(titre)}">${html}</li>`;
    return `<ul class="hc-rapide" aria-label="Chiffres clés de la collection">` +
      puce(`${p1.b.couverture ? `<img src="${esc(racine(p1.b.couverture))}" alt="" width="20" height="30" loading="lazy" decoding="async">` : ''}<span>Le plus précieux <b>${esc(p1.b.titre)}</b> ${fmtE(p1.v)}</span>`, 'Exemplaire le plus cher de la sélection') +
      (avecSerie ? puce(`<span>${esc(serie)} <b>${pc(vSerie)}</b></span>`, 'Série qui pèse le plus dans la valeur') : '') +
      puce(`<span>Premières éditions <b>${pc(somme(L.filter((x) => x.b.version_n === 1)))}</b></span>`, 'Part de la valeur en première édition (V1)') +
      puce(`<span>Cotes récentes <b>${pc(recent)}</b></span>`, 'Part de la valeur fondée sur des prix récents (le reste vient d\'archives)') + '</ul>';
  }


  /* ---------- Filtres de la liste « Vos exemplaires » (page collection) ---------- */
  const FC0 = { q: '', serie: '', editeur: '', version: '', etat: '', cote: '', pmin: '', pmax: '', tri: 'serie' };
  let FC = { ...FC0 };
  const triSerie = (x, y) => x.b.serie.localeCompare(y.b.serie, 'fr') || (parseInt(x.b.numero, 10) || 0) - (parseInt(y.b.numero, 10) || 0) || x.b.version_n - y.b.version_n;
  const valeurTri = (x) => valeurLigne(x.b, x.c) ?? -1;
  const TRIS = {
    serie: ['Série et numéro', triSerie],
    valeur: ['Valeur décroissante', (x, y) => valeurTri(y) - valeurTri(x) || triSerie(x, y)],
    valeur_asc: ['Valeur croissante', (x, y) => valeurTri(x) - valeurTri(y) || triSerie(x, y)],
    titre: ['Titre (A à Z)', (x, y) => x.b.titre.localeCompare(y.b.titre, 'fr') || triSerie(x, y)],
    annee: ['Année croissante', (x, y) => (x.b.annee || 9999) - (y.b.annee || 9999) || triSerie(x, y)],
  };
  const filtresActifs = () => Object.keys(FC0).some((k) => k !== 'tri' && FC[k] !== FC0[k]);

  // Un exemplaire est retenu s'il passe tous les filtres ; « avecTranche » : y compris la tranche de prix cliquée sur l'histogramme
  // (l'histogramme lui-même ignore la tranche, pour que toutes ses barres restent visibles)
  function retenue({ b, c }, avecTranche = true) {
    const q = norm(FC.q).trim();
    if (q && !b._txt.includes(q)) return false;
    if ((FC.serie && b.serie !== FC.serie) || (FC.editeur && b.editeur !== FC.editeur) || (FC.version && b.version !== FC.version) || (FC.etat && c.etat !== FC.etat)) return false;
    if (FC.cote && (FC.cote === 'avec') !== (valeurLigne(b, c) != null)) return false;
    if (avecTranche && (FC.pmin !== '' || FC.pmax !== '')) {
      const p = b.prix[c.etat];
      if (p == null || (FC.pmin !== '' && p < +FC.pmin) || (FC.pmax !== '' && p >= +FC.pmax)) return false;
    }
    return true;
  }

  const CLE_VUE_COLL = 'cdh-coll-vue';
  let vueColl = 'liste';
  try { if (localStorage.getItem(CLE_VUE_COLL) === 'jaquettes') vueColl = 'jaquettes'; } catch (e) { /* sans stockage : liste */ }
  const choixVueColl = () => `<div class="rc-seg" role="group" aria-label="Affichage de mes livres">${[['jaquettes', 'Jaquettes'], ['liste', 'Liste']].map(([k, nom]) => `<button type="button" data-coll-vue="${k}" aria-pressed="${vueColl === k}">${nom}</button>`).join('')}</div>`;
  function listeExemplaires(bl) {
    const triees = bl.lignes.filter((x) => retenue(x)).sort((TRIS[FC.tri] || TRIS.serie)[1]);
    const vus = triees.slice(0, limiteColl);
    const html = vueColl === 'jaquettes' ? `<div class="rayon rayon-coll">${vus.map(({ b, c }) => carteLivre(b, etatDe(c.etat), true)).join('')}</div>` : `<ul class="ex-liste">${vus.map(({ b, c }) => {
      const v = valeurLigne(b, c);
      const nom = `${esc(b.titre)}, édition ${esc(b.version)}`;
      return `<li class="ex" data-ligne="${esc(b.id)}">
        <div class="ex-livre"><button type="button" class="retirer" data-retirer="${esc(b.id)}" title="Retirer de ma collection" aria-label="Retirer ${nom} de ma collection">×</button>${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="" width="48" height="68" loading="lazy" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
          <div class="ex-titre"><button type="button" data-id="${esc(b.id)}">${esc(b.titre)}</button><span class="sous">${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span></span></div>
          <div class="ex-droite"><span class="ex-valeur${v == null ? ' nul' : ''}" title="Valeur estimée">${v == null ? 'sans cote' : fmt(v)}</span></div></div>
        <div class="ex-regl">
          <div class="ex-etats" role="group" aria-label="État : ${nom}">${ETATS.map((x) => `<button type="button" data-ex-etat="${esc(b.id)}" data-e="${x.k}" aria-pressed="${x.k === c.etat}" title="${x.long}" aria-label="${x.long} : ${nom}">${ABREGE[x.k]}</button>`).join('')}</div>
          <div class="ex-qte" role="group" aria-label="Exemplaires : ${nom}"><button type="button" data-ex-qte="${esc(b.id)}" data-delta="-1" aria-label="Un exemplaire de moins : ${nom}"${c.qte <= 1 ? ' disabled' : ''}>−</button><output aria-live="polite">${c.qte}</output><button type="button" data-ex-qte="${esc(b.id)}" data-delta="1" aria-label="Un exemplaire de plus : ${nom}"${c.qte >= 99 ? ' disabled' : ''}>+</button></div>
          <button type="button" class="ex-vendre${c.vendre ? ' actif' : ''}" data-ex-vendre="${esc(b.id)}" aria-pressed="${!!c.vendre}" title="${c.vendre ? 'Dans la liste à vendre : retirer' : 'Mettre dans la liste à vendre'}" aria-label="${c.vendre ? 'Retirer de la liste à vendre' : 'Mettre à vendre'} : ${nom}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="12" r="7"/><path d="M10 12h12M19 9l3 3-3 3"/></svg><span>À vendre</span></button>
        </div></li>`;
    }).join('')}</ul>`;
    return { html, reste: triees.length - vus.length, nb: triees.length, ex: triees.reduce((t, x) => t + x.c.qte, 0), valeur: triees.reduce((t, x) => t + (valeurLigne(x.b, x.c) || 0), 0) };
  }
  const texteFiltre = (lst, bl) => (!lst.nb ? (filtresActifs() ? 'Aucun exemplaire ne correspond à ces filtres.' : 'Tous vos livres sont dans la liste à vendre, plus bas.')
    : `${lst.ex} livre${lst.ex > 1 ? 's' : ''}${filtresActifs() ? ` sur ${bl.exemplaires}` : ''} · ${filtresActifs() ? 'valeur de cette sélection' : 'valeur'} : ${fmtE(lst.valeur)}`);
  const boutonPlus = (reste) => (reste > 0 ? `<button type="button" class="plus" id="coll-plus">Voir ${Math.min(reste, 30)} exemplaires de plus (${reste} restants)</button>` : '');

  // Séries de la collection proposées : celles de l'éditeur choisi (toutes si aucun)
  function optsSerieColl(bl) {
    const m = new Map();
    bl.lignes.forEach(({ b, c }) => { if (!FC.editeur || b.editeur === FC.editeur) m.set(b.serie, (m.get(b.serie) || 0) + c.qte); });
    return '<option value="">Toutes les séries</option>' + [...m].sort((x, y) => x[0].localeCompare(y[0], 'fr'))
      .map(([k, n]) => `<option value="${esc(k)}"${k === FC.serie ? ' selected' : ''}>${esc(k)} (${n})</option>`).join('');
  }

  const nbFiltresPlus = () => [FC.editeur, FC.serie, FC.version, FC.etat, FC.cote, FC.pmin !== '' || FC.pmax !== ''].filter(Boolean).length;
  const titreFiltresColl = () => { const n = nbFiltresPlus(); return `Filtres et tri${n ? ` (${n})` : ''}`; };
  function barreFiltres(bl) {
    if (bl.lignes.length < 2) return '';
    const compte = (cle) => { const m = new Map(); bl.lignes.forEach(({ b, c }) => { const k = cle(b, c); if (k) m.set(k, (m.get(k) || 0) + c.qte); }); return [...m].sort((x, y) => String(x[0]).localeCompare(String(y[0]), 'fr', { numeric: true })); };
    const opts = (liste, val, tous) => `<option value="">${tous}</option>` + liste.map(([k, n]) => `<option value="${esc(k)}"${k === val ? ' selected' : ''}>${esc(k)} (${n})</option>`).join('');
    const nbEtat = (k) => bl.lignes.filter((x) => x.c.etat === k).reduce((t, x) => t + x.c.qte, 0);
    const champ = (id, nom, html) => `<label for="${id}">${nom}${html}</label>`;
    const ouvert = window.matchMedia('(min-width: 900px)').matches || nbFiltresPlus() > 0;     // replié sur téléphone tant qu'aucun filtre n'est choisi
    return `<div class="coll-filtres" role="group" aria-label="Filtrer et trier vos exemplaires">
      ${champ('cf-q', 'Filtrer mes exemplaires', `<input type="search" id="cf-q" value="${esc(FC.q)}" placeholder="Titre, auteur ou ISBN" autocomplete="off">`)}
      <details class="cf-plus" id="cf-plus"${ouvert ? ' open' : ''}><summary id="cf-resume">${titreFiltresColl()}</summary><div class="cf-plus-grille">
      ${champ('cf-editeur', 'Éditeur', `<select id="cf-editeur">${opts(compte((b) => b.editeur), FC.editeur, 'Tous les éditeurs')}</select>`)}
      ${champ('cf-serie', 'Série (collection)', `<select id="cf-serie">${optsSerieColl(bl)}</select>`)}
      ${champ('cf-version', 'Édition', `<select id="cf-version">${opts(compte((b) => b.version), FC.version, 'Toutes')}</select>`)}
      ${champ('cf-etat', 'État', `<select id="cf-etat"><option value="">Tous les états</option>${ETATS.map((x) => `<option value="${x.k}"${x.k === FC.etat ? ' selected' : ''}>${esc(x.nom || x.court)} (${nbEtat(x.k)})</option>`).join('')}</select>`)}
      ${champ('cf-cote', 'Cote', `<select id="cf-cote"><option value="">Toutes</option><option value="avec"${FC.cote === 'avec' ? ' selected' : ''}>Avec cote</option><option value="sans"${FC.cote === 'sans' ? ' selected' : ''}>Sans cote</option></select>`)}
      ${champ('cf-tri', 'Trier par', `<select id="cf-tri">${Object.entries(TRIS).map(([k, [nom]]) => `<option value="${k}"${k === FC.tri ? ' selected' : ''}>${nom}</option>`).join('')}</select>`)}
      </div></details>
      <button type="button" class="bouton bouton-clair" id="cf-raz"${filtresActifs() ? '' : ' hidden'}>Réinitialiser</button></div>`;
  }

  // Répartition de la valeur : chaque exemplaire compte pour une unité, au prix de son état ; une barre cliquée filtre la liste
  function afficherHistoColl(bl) {
    if (!$('#coll-histo')) return;                                    // Analyse simple (héros) : pas d'histogramme
    const valeursColl = [];
    bl.lignes.forEach(({ b, c }) => { if (b.prix[c.etat] != null) for (let i = 0; i < c.qte; i += 1) valeursColl.push(b.prix[c.etat]); });
    const okH = histogramme({ zone: $('#coll-histo'), legende: $('#coll-histo-legende'), note: $('#coll-histo-note'), table: $('#coll-histo-table'),
      valeurs: valeursColl, etat: 'l\'état de chaque exemplaire', nom: { s: 'exemplaire', p: 'exemplaires' }, choix: true, sel: { mini: '', maxi: '' }, vide: 'Aucun exemplaire n\'a de cote pour l\'instant.' });
    $('#coll-histo-chiffres').hidden = !okH;
  }

  function majListe() {
    const bl = bilan(), lst = listeExemplaires(bl);
    $('#coll-lignes').innerHTML = lst.html;
    $('#coll-filtre-compte').textContent = texteFiltre(lst, bl);
    $('#coll-plus-zone').innerHTML = boutonPlus(lst.reste);
    if ($('#cf-raz')) $('#cf-raz').hidden = !filtresActifs();
    if ($('#cf-resume')) $('#cf-resume').textContent = titreFiltresColl();
  }

  function brancherFiltresColl() {
    const lie = (id, cle, evt) => { const el = $(id); if (el) el.addEventListener(evt, () => { FC[cle] = el.value; limiteColl = 30; majListe(); }); };
    lie('#cf-q', 'q', 'input');
    [['#cf-serie', 'serie'], ['#cf-editeur', 'editeur'], ['#cf-version', 'version'], ['#cf-etat', 'etat'], ['#cf-cote', 'cote'], ['#cf-tri', 'tri']].forEach(([id, cle]) => lie(id, cle, 'change'));
    const hz = $('#coll-histo');
    if (hz) {
      const choisir = (el) => {
        const deja = FC.pmin === el.dataset.mini && FC.pmax === el.dataset.maxi;
        FC = { ...FC0, pmin: el.dataset.mini, pmax: el.dataset.maxi }; limiteColl = 30; CTAB = 'livres'; afficherCollection(); ouvrirOnglet('livres', { aller: true });
        const h = $('#titre-exemplaires'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
      };
      hz.addEventListener('click', (e) => { const el = e.target.closest('.h-clic'); if (el) choisir(el); });
      hz.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('h-clic')) { e.preventDefault(); choisir(e.target); } });
    }
    const ed = $('#cf-editeur');
    if (ed) ed.addEventListener('change', () => {          // la série choisie reste si elle appartient à cet éditeur, sinon elle est retirée
      const bl = bilan();
      if (FC.serie && !bl.lignes.some(({ b }) => (!FC.editeur || b.editeur === FC.editeur) && b.serie === FC.serie)) FC.serie = '';
      $('#cf-serie').innerHTML = optsSerieColl(bl); majListe();
    });
    const raz = $('#cf-raz');
    if (raz) raz.addEventListener('click', () => { FC = { ...FC0 }; limiteColl = 30; afficherCollection(); });
  }

  // Livres recherchés : la liste ne garde que ceux qui ne sont pas (encore) dans la collection
  const lienATrouver = () => {
    const nb = Object.keys(SOUH).filter((id) => !COLL[id] && livreDe(id)).length;
    return nb ? `<p class="sous lien-a-trouver"><a href="#titre-a-trouver">À trouver : ${nb} livre${nb > 1 ? 's' : ''} ↓</a></p>` : '';
  };
  // Pépites des livres « à trouver » (niveaux 2 et 3) : annonces à 50 % du prix du site ou moins, lues dans le Butin servi par le service technique.
  // Pépites des livres « à trouver » : annonces du Butin servi par le service technique.
  // Vendue : signalée par le relevé, ou marquée « vendue » par une correction (annonce entière, ou « lien|ISBN » pour un livre d'un lot) ; même règle que le Butin
  const estVendue = (src, lien, isbn) => {
    if (!src) return false;
    if (src.vendues && src.vendues[lien]) return true;
    const c = src.corrigees || {}, k = c[lien + '|' + isbn] || c[lien];
    return !!k && k.statut === 'vendue';
  };
  const pepitesDe = (b) => {
    if (!niveau2Connu() || !OFFRE || !OFFRE.annonces || !b.isbn13) return [];
    const par = OFFRE.annonces[b.isbn13];
    if (!par) return [];
    const lignes = [];
    ETATS.forEach((e) => (par[e.k] || []).forEach(([livre, titre, lien, origine, vue, , nu]) => {
      const prix = window.prixNu(livre, nu);
      if (estVendue(OFFRE, lien, b.isbn13)) return;      // vendue : plus en ligne
      if (!enLigne(origine) && vue && OFFRE.date_ebay && vue < OFFRE.date_ebay) return;      // eBay non revue au dernier relevé : plus retenue
      const pub = b.prix[e.k];
      lignes.push({ prix, lien, origine, etat: ABREGE[e.k], pub, pct: pub && prix < pub ? Math.round((1 - prix / pub) * 100) : null });
    }));
    return lignes.sort((x, y) => x.prix - y.prix);
  };
  const nomOrigine = (o) => (o === 'leboncoin' ? 'Leboncoin' : o === 'vinted' ? 'Vinted' : o === 'librairie' ? 'librairie' : REVENDEURS[o] || 'eBay');
  const nbLivresAPepite = () => Object.keys(SOUH).filter((id) => !COLL[id]).map(livreDe).filter((b) => b && pepitesDe(b).length).length;
  // Pépite du jour : choisie par le Zagor, offerte aux Héros (fichier public data/pepite-du-jour.json, écrit par le service technique)
  let PJ = null, pjChargee = false, pjAtterri = false;
  const jourParis = (retard = 0) => new Date(Date.now() - retard * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const pepiteJour = () => (PJ && PJ.isbn13 && PJ.lien && !PJ.vendue && !estVendue(OFFRE, PJ.lien, PJ.isbn13) && PJ.date === jourParis() ? PJ : null);          // valable le jour où elle est offerte (jour de Paris) : elle disparaît dès le lendemain
  const voitPepiteJour = () => !sansCompte() && !!window.Compte && window.Compte.actif();       // tout compte connecté (Héros, sorcier, Zagor) ; jamais un visiteur
  function chargerPepiteJour() {
    if (pjChargee) return;
    pjChargee = true;
    fetch('data/pepite-du-jour.json?h=' + Math.floor(Date.now() / 600000), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((d) => { PJ = d; majBadgePepites(); try { dessinerPepiteAccueil(); } catch (e) { /* les livres ne sont pas encore chargés : le prochain dessin s'en charge */ } if ($('#coll-corps')) afficherCollection(); });
  }
  chargerPepiteJour();
  // Accueil : la pépite du jour est publique (c'est la vitrine du site), avec le lien de l'annonce ; le reste des pépites reste réservé aux sorciers
  function dessinerPepiteAccueil() {
    const z = $('#pepite-accueil-zone');
    if (!z) return;
    const p = voitPepiteJour() ? pepiteJour() : null, b = p && DATA.find((x) => x.isbn13 === p.isbn13);      // réservée au compte connecté : jamais aux visiteurs
    if (!b) { z.innerHTML = ''; return; }
    const quand = new Date(p.date + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    z.innerHTML = `<section class="carte pep-accueil" id="pepite-jour" aria-labelledby="pa-titre"><p class="surtitre" id="pa-titre">Pépite du jour · ${esc(quand)}</p>
      <div class="pa-corps">${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="Jaquette de ${esc(b.titre)}" width="80" height="112" decoding="async">` : ''}
        <div><p class="pa-titre">${esc(b.titre)}</p><p class="sous">${esc(b.serie)}${esc(numero(b))} · ${esc(b.version)} · ${esc(p.etat)}</p>
          <p class="pa-prix"><b>${fmt(p.prix)}</b>${p.pct != null ? ` <span>−${p.pct} % sous la cote</span>` : ''}</p></div></div>
      <p class="actions"><a class="bouton" href="${esc(p.lien)}" target="_blank" rel="noopener noreferrer">Voir l'annonce ↗</a><a class="bouton bouton-clair" href="${b.isbn13 ? 'livre/' + esc(b.isbn13) + '.html' : '#'}">Fiche du livre</a></p>
      <p class="sous">Déniché par La Cote du Héros. Prix indicatif : l\'annonce peut déjà être vendue, à vérifier. La Cote du Héros ne prend ni marge ni commission.</p></section>`;
    if (location.hash === '#pepite-jour' && !pjAtterri) { pjAtterri = true; const bloc = $('#pepite-jour'); if (bloc) bloc.scrollIntoView({ behavior: 'instant', block: 'start' }); }
  }
  // Menu du bas : « Annonces » porte un badge : pour un sorcier, le nombre de livres de sa liste qui ont une pépite ; pour un Héros, 1 quand une pépite du jour est offerte
  function majBadgePepites() {
    const b = $('#nb-pep-bas');
    if (!b) return;
    const n = niveau2Connu() ? (OFFRE ? nbLivresAPepite() : 0) : (voitPepiteJour() && pepiteJour() ? 1 : 0);
    b.textContent = n ? String(n) : '';
    b.setAttribute('aria-label', n ? (niveau2Connu() ? `${n} livre${n > 1 ? 's' : ''} à trouver avec une pépite` : 'Une pépite du jour') : '');
  }
  // Carte de partage d'une pépite : une image 1080 × 1350 dessinée sur place (couverture, prix de l'annonce, cote), sans lien vers l'annonce.
  // Le texte et le lien partagés mènent à la page publique du livre ; l'image se partage telle quelle depuis un téléphone.
  const chargerImage = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
  const MENTION_CARTE = ['Prix indicatif : l\'annonce peut déjà être vendue, à vérifier.', 'La Cote du Héros ne prend ni marge ni commission.'];
  async function dessinerCarte(b, x) {
    const L = 1080, H = 1350, c = document.createElement('canvas');
    c.width = L; c.height = H;
    const g = c.getContext('2d'), rouge = '#c8202f';
    const titres = '"Archivo", "Arial Narrow", sans-serif', ui = '"Libre Franklin", system-ui, sans-serif', encre = '#1b1b1b', sourd = '#555555';
    try { await Promise.all([document.fonts.load(`700 64px ${titres}`), document.fonts.load(`700 30px ${ui}`), document.fonts.load(`400 30px ${ui}`)]); } catch (e) { /* polices de secours */ }
    g.fillStyle = '#fff'; g.fillRect(0, 0, L, H);
    g.fillStyle = '#bfe3cf'; g.fillRect(29, 125, L - 58, 58);
    g.strokeStyle = encre; g.lineWidth = 2; g.strokeRect(28, 28, L - 56, H - 56); g.strokeRect(28, 124, L - 56, 60);
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    // en-tête : logo et nom du site, puis « PÉPITE DU JOUR »
    const logo = await chargerImage('icons/icon-192.png');
    g.font = `700 50px ${titres}`;
    const nom = 'La Cote du Héros', lw = g.measureText(nom).width, tot = (logo ? 60 + 16 : 0) + lw, x0n = (L - tot) / 2;
    if (logo) g.drawImage(logo, x0n, 46, 60, 60);
    g.textAlign = 'left'; g.fillStyle = encre; g.fillText(nom, x0n + (logo ? 76 : 0), 92);
    g.textAlign = 'center'; g.fillStyle = encre; g.font = `700 36px ${ui}`; g.fillText('PÉPITE DU JOUR', L / 2, 167);
    // couverture, dans une boîte de 440 × 555
    const img = b.couverture ? await chargerImage(racine(b.couverture_grande || b.couverture)) : null;
    const bw = 440, bh = 555, by = 205;
    if (img) {
      const k = Math.min(bw / img.naturalWidth, bh / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k, x0 = (L - w) / 2, y0 = by + (bh - h) / 2;
      g.drawImage(img, x0, y0, w, h);
      g.strokeStyle = encre; g.lineWidth = 2; g.strokeRect(x0, y0, w, h);
    } else {
      g.fillStyle = '#f3f3f1'; g.fillRect((L - 400) / 2, by, 400, bh); g.strokeStyle = encre; g.lineWidth = 2; g.strokeRect((L - 400) / 2, by, 400, bh);
      g.fillStyle = rouge; g.font = `700 200px ${titres}`; g.fillText((b.serie || b.titre || '?').trim().charAt(0).toUpperCase(), L / 2, by + 350);
    }
    // titre sur une ou deux lignes, puis la série et l'état
    g.fillStyle = encre; g.font = `700 62px ${titres}`;
    const lignes = []; let cur = '';
    (b.titre || '').split(/\s+/).forEach((m) => { const t = cur ? cur + ' ' + m : m; if (g.measureText(t).width > 900 && cur) { lignes.push(cur); cur = m; } else cur = t; });
    lignes.push(cur);
    if (lignes.length > 2) { let l2 = lignes.slice(1).join(' '); while (g.measureText(l2 + '…').width > 900 && l2.length > 1) l2 = l2.slice(0, -1); lignes.splice(1, lignes.length, l2 + '…'); }
    lignes.forEach((l, k) => g.fillText(l, L / 2, 825 + k * 64));
    const yS = 825 + (lignes.length - 1) * 64 + 50;
    g.fillStyle = sourd; g.font = `400 30px ${ui}`;
    g.fillText(`${b.serie || ''}${numero(b)} · ${b.version}${x.etat ? ' · ' + x.etat : ''}`, L / 2, yS);
    // prix de l'annonce, puis l'économie en pourcentage (jamais la cote : elle reste réservée aux comptes connectés)
    g.fillStyle = rouge; g.font = `700 128px ${titres}`; g.fillText(fmt(x.prix), L / 2, yS + 125);
    const mot = x.pct != null ? `−${x.pct} % sous la cote` : 'sous la cote';
    g.font = `700 42px ${ui}`;
    const mw = g.measureText(mot).width + 72, my = yS + 190;
    g.fillStyle = rouge; g.fillRect((L - mw) / 2, my, mw, 68);
    g.fillStyle = '#fff'; g.fillText(mot, L / 2, my + 48);
    // appel et mention
    g.fillStyle = rouge; g.font = `600 32px ${ui}`; g.fillText('Votre collection, sa cote : lacoteduheros.fr', L / 2, 1240);
    g.fillStyle = sourd; g.font = `400 25px ${ui}`;
    g.fillText(MENTION_CARTE[0], L / 2, 1272); g.fillText(MENTION_CARTE[1], L / 2, 1298);
    return new Promise((ok) => c.toBlob(ok, 'image/png'));
  }
  let CARTE = null, urlCarte = '';
  const SITE_PUBLIC = 'https://lacoteduheros.fr';
  // Texte du post Facebook, prêt à coller : la pépite, le lien de l'annonce, puis l'invitation à se connecter (modifiable avant de copier)
  const ETAT_MOTS = { C: 'état convenable', BE: 'bon état', TBE: 'très bon état' };
  const textePost = (b, p) => [
    `Je vous ai déniché une pépite : ${b.titre} (${b.serie}${numero(b)}, ${b.version}), à ${fmt(p.prix)}${p.pct != null ? `, soit ${p.pct} % sous la cote` : ''}.`,
    `Toutes les infos sur La Cote du Héros : ${SITE_PUBLIC}/#pepite-jour`,
    'Connectez-vous pour suivre votre collection et, bientôt, recevoir les dernières pépites.',
  ].join('\n');
  function boiteCarte() {
    let d = $('#carte-partage');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'carte-partage'; d.className = 'carte-dialog'; d.setAttribute('aria-labelledby', 'carte-titre');
    d.innerHTML = `<div class="carte-cadre"><div class="scan-tete"><p class="surtitre" id="carte-titre">Post à publier</p><button type="button" class="bouton bouton-clair" data-carte-fermer>Fermer</button></div>
      <img class="carte-img" alt="Image de la pépite, prête à publier" width="540" height="675">
      <label class="sous" for="carte-texte">Texte du post (modifiable)</label>
      <textarea id="carte-texte" rows="12" spellcheck="true"></textarea>
      <p class="sous" id="carte-msg" role="status" aria-live="polite"></p>
      <div class="carte-actions"><button type="button" class="bouton" data-carte-copier disabled>Copier le texte</button><button type="button" class="bouton bouton-clair" data-carte-enregistrer disabled>Enregistrer l'image</button><button type="button" class="bouton bouton-clair" data-carte-facebook disabled>Ouvrir Facebook</button>${navigator.share ? '<button type="button" class="bouton bouton-clair" data-carte-partager disabled>Partager…</button>' : ''}</div></div>`;
    document.body.appendChild(d);
    d.addEventListener('click', (e) => {
      if (e.target === d || e.target.closest('[data-carte-fermer]')) { d.close(); return; }
      if (!CARTE) return;
      const msg = $('#carte-msg'), texte = () => $('#carte-texte').value;
      if (e.target.closest('[data-carte-enregistrer]')) {
        const a = document.createElement('a'); a.href = urlCarte; a.download = CARTE.nom; document.body.appendChild(a); a.click(); a.remove();
        msg.textContent = 'Image enregistrée.';
      } else if (e.target.closest('[data-carte-copier]')) {
        const ok = () => { msg.textContent = 'Texte copié. Collez-le dans votre publication.'; };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(texte()).then(ok).catch(() => { $('#carte-texte').select(); msg.textContent = 'Copie impossible : sélectionnez le texte et copiez-le.'; });
        else { $('#carte-texte').select(); msg.textContent = 'Texte sélectionné : copiez-le.'; }
      } else if (e.target.closest('[data-carte-facebook]')) {          // le texte est copié, puis Facebook s'ouvre : il ne reste qu'à coller et à ajouter l'image enregistrée
        window.open('https://www.facebook.com/', '_blank', 'noopener');
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(texte()).then(() => { msg.textContent = 'Texte copié. Collez-le dans Facebook et ajoutez l\'image enregistrée.'; }).catch(() => { msg.textContent = 'Copiez le texte ci-dessus avant de publier.'; });
        else msg.textContent = 'Copiez le texte ci-dessus avant de publier.';
      } else if (e.target.closest('[data-carte-partager]')) {
        const f = new File([CARTE.blob], CARTE.nom, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [f] })) navigator.share({ files: [f], text: texte() }).catch(() => {});
        else navigator.share({ text: texte() }).catch(() => {});
      }
    });
    d.addEventListener('close', () => { if (urlCarte) URL.revokeObjectURL(urlCarte); urlCarte = ''; CARTE = null; });
    return d;
  }
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-partager-jour]'); if (!t || !estNiveau3()) return;
    const p = pepiteJour(), b = p && DATA.find((x) => x.isbn13 === p.isbn13); if (!b) return;
    const d = boiteCarte(), img = d.querySelector('.carte-img'), msg = d.querySelector('#carte-msg');
    CARTE = null; img.removeAttribute('src'); msg.textContent = 'Préparation de l\'image…';
    $('#carte-texte').value = textePost(b, p);
    d.querySelectorAll('[data-carte-partager],[data-carte-enregistrer],[data-carte-copier],[data-carte-facebook]').forEach((x2) => { x2.disabled = true; });
    if (!d.open) d.showModal();
    const blob = await dessinerCarte(b, p);
    if (!d.open) return;
    if (!blob) { msg.textContent = 'L\'image n\'a pas pu être créée.'; return; }
    if (urlCarte) URL.revokeObjectURL(urlCarte);
    urlCarte = URL.createObjectURL(blob);
    CARTE = { blob, nom: `pepite-du-jour-${b.isbn13 || b.id}.png` };
    img.src = urlCarte; msg.textContent = '';
    d.querySelectorAll('[data-carte-partager],[data-carte-enregistrer],[data-carte-copier],[data-carte-facebook]').forEach((x2) => { x2.disabled = false; });
  });
  // Nouveaux butins (sorciers et Zagor) : annonces du Butin apparues depuis la dernière ouverture de la page Butin (24 h au premier passage).
  // Dits sur l'accueil (bandeau) et dans le menu du haut ; « premieres » vient du Butin servi par le service technique.
  const CLE_BUTIN_VU = 'cdh-butin-vu';
  const butinVuLe = () => { try { return Number(localStorage.getItem(CLE_BUTIN_VU)) || Date.now() - 86400000; } catch (e) { return Date.now() - 86400000; } };
  const nbNouveauxButin = () => {
    if (!niveau2Connu() || !OFFRE || !OFFRE.premieres) return 0;
    const depuis = butinVuLe();
    return Object.entries(OFFRE.premieres).filter(([lien, t]) => !estVendue(OFFRE, lien) && typeof t === 'string' && t.length > 10 && Date.parse(t) > depuis).length;          // une annonce signalée vendue n'est plus une nouveauté
  };
  // Totaux de l'accueil (sorciers et Zagor) : annonces du Butin (niveaux 2 et 3), annonces reçues (niveau 3), chacun avec le lien vers son détail.
  // Le Butin se compte comme sur sa page : mêmes bonnes affaires, eBay « plus vue » gardée sept jours.
  function nbButinTotal() {
    if (!OFFRE || !OFFRE.annonces) return null;
    let n = 0;
    Object.entries(OFFRE.annonces).forEach(([isbn, parEtat]) => {
      const b = DATA.find((x) => x.isbn13 === isbn);
      if (!b || !b.prix) return;
      Object.entries(parEtat).forEach(([cle, liste]) => {
        const pub = b.prix[cle];
        if (!pub) return;
        (liste || []).forEach(([livre, titre, lien, origine, vue, , nu]) => {
          if (estVendue(OFFRE, lien, isbn)) return;          // vendue : pas de carte au Butin, donc pas comptée
          if (/^Lot de \d+ livres/.test(titre || '') || (OFFRE.lots && OFFRE.lots[lien])) return;          // annonce de lot : pas de carte au Butin, donc pas comptée
          if (origine === 'librairie' && cle === 'convenable') return;
          if (!enLigne(origine) && vue && OFFRE.date_ebay && vue < OFFRE.date_ebay && Math.round((Date.parse(OFFRE.date_ebay) - Date.parse(vue)) / 86400000) > 7) return;          // eBay « plus vue » : gardée sept jours, comme au Butin
          if (window.bonneAffaire(window.prixNu(livre, nu), pub)) n += 1;
        });
      });
    });
    return n;
  }
  // Annonces en ligne au dernier relevé (eBay, Leboncoin, Vinted, librairies) : somme des nombres par édition que reçoivent déjà les sorciers (pas le détail des annonces)
  function nbAnnoncesEnLigne() {
    if (!OFFRE || !OFFRE.offre) return null;
    return Object.values(OFFRE.offre).reduce((t, o) => t + (o.ebay || 0) + (o.lbc || 0) + (o.vin || 0) + (o.lib || 0), 0);
  }
  // Annonces ajoutées sur les 24 heures avant la dernière mise à jour du site, et sur les 24 heures d'avant : [récentes, précédentes] ; null tant que le relevé n'a pas les heures
  function ajoutsSur24h() {
    const c = OFFRE && OFFRE.captures;
    if (!c || !c.heures || !c.maj) return null;
    const fin = Math.floor(Date.parse(c.maj) / 3600000) * 3600000, H = 3600000;
    if (isNaN(fin)) return null;
    let recents = 0, avant = 0;
    Object.entries(c.heures).forEach(([h, n]) => {
      const t = Date.parse(h + ':00:00Z');
      if (t > fin - 24 * H && t <= fin) recents += n;
      else if (t > fin - 48 * H && t <= fin - 24 * H) avant += n;
    });
    return [recents, avant];
  }
  // Annonce de lot ou signalée vendue : pas comptée dans les compteurs de l'accueil (comme le Butin et « annonces en ligne »)
  const horsCompteur = (titre, lien, isbn) => /^Lot de \d+ livres/.test(titre || '') || !!(ANN.lots && ANN.lots[lien]) || estVendue(ANN, lien, isbn);
  // Zagor : parmi les annonces en ligne, combien sont plus basses que notre estimation (prix du site pour le même état)
  function nbSousEstimation() {
    if (!ANN || !ANN.annonces) return null;
    let n = 0;
    Object.entries(ANN.annonces).forEach(([isbn, parEtat]) => {
      const b = DATA.find((x) => x.isbn13 === isbn);
      if (!b || !b.prix) return;
      Object.entries(parEtat).forEach(([cle, liste]) => (liste || []).forEach(([livre, titre, lien, origine, vue, , nu]) => {
        const pub = b.prix[cle];
        const partie = !!(vue && !enLigne(origine) && ANN.date_ebay && vue < ANN.date_ebay);
        if (pub && !partie && !horsCompteur(titre, lien, isbn) && window.prixNu(livre, nu) < pub) n += 1;
      }));
    });
    return n;
  }
  // Répartition des annonces en ligne par verdict (même règle que les pastilles), pour le donut de l'accueil
  const VERDICTS_DONUT = [['pepite', 'Pépite', '#c48a12'], ['dessous', 'Pas cher', '#3d8a5c'], ['dans', 'Dans les prix', '#9a9a96'], ['dessus', 'Trop cher', '#d0652f'], ['cher', 'Très cher', '#c8202f']];
  function repartitionVerdicts() {
    if (!ANN || !ANN.annonces) return null;
    const v = { pepite: 0, dessous: 0, dans: 0, dessus: 0, cher: 0, total: 0 };
    Object.entries(ANN.annonces).forEach(([isbn, parEtat]) => {
      const b = DATA.find((x) => x.isbn13 === isbn);
      if (!b || !b.prix) return;
      Object.entries(parEtat).forEach(([cle, liste]) => (liste || []).forEach(([livre, titre, lien, origine, vue, , nu]) => {
        const partie = !!(vue && !enLigne(origine) && ANN.date_ebay && vue < ANN.date_ebay);
        const k = verdictImport(window.prixNu(livre, nu), b.prix[cle]);
        if (!k || partie || horsCompteur(titre, lien, isbn)) return;
        v[k === 'super' ? 'pepite' : k] += 1; v.total += 1;
      }));
    });
    return v;
  }
  // Donut discret : une couronne par verdict, la légende donne les effectifs
  const donutVerdicts = (v, f) => {
    if (!v || !v.total) return '';
    let cumul = 0;
    const segments = VERDICTS_DONUT.map(([k, , c]) => {
      const p = (100 * (v[k] || 0)) / v.total;
      const seg = `<circle r="15.9155" cx="18" cy="18" fill="none" stroke="${c}" stroke-width="4.5" stroke-dasharray="${p.toFixed(2)} ${(100 - p).toFixed(2)}" stroke-dashoffset="${(25 - cumul).toFixed(2)}"/>`;
      cumul += p; return seg;
    }).join('');
    const legende = VERDICTS_DONUT.map(([k, lib, c]) => `<li><i style="background:${c}"></i>${lib} <b>${f(v[k] || 0)}</b></li>`).join('');
    return `<div class="tb-donut"><svg viewBox="0 0 36 36" width="64" height="64" role="img" aria-label="Répartition des annonces en ligne : ${VERDICTS_DONUT.map(([k, lib]) => lib + ' ' + f(v[k] || 0)).join(', ')}"><g transform="rotate(-90 18 18)">${segments}</g></svg><ul>${legende}</ul></div>`;
  };
  // Barres horizontales : une ligne par verdict, largeur proportionnelle au plus grand effectif (minimum visible)
  const barresVerdicts = (v, f) => {
    if (!v || !v.total) return '';
    const max = Math.max(...VERDICTS_DONUT.map(([k]) => v[k] || 0), 1);
    const lignes = VERDICTS_DONUT.map(([k, lib, c]) => {
      const n = v[k] || 0, w = n ? Math.max(2, (100 * n) / max) : 0;
      return `<li><span>${lib}</span><em><i style="width:${w.toFixed(1)}%;background:${c}"></i></em><b>${f(n)}</b></li>`;
    }).join('');
    return `<ul class="tb-barres" aria-label="Annonces en ligne par verdict">${lignes}<li class="tb-note">Prix sans le port, comparé à la cote. 2\u00a0€ ou moins : pépite.</li></ul>`;
  };
  // Les totaux restent affichés : gardés sur l'appareil (derniers chiffres connus), « … » tant qu'on n'en a aucun, jamais une carte qui disparaît
  const CLE_COMPTEURS = 'cdh-compteurs-accueil';
  const compteursGardes = () => { try { return JSON.parse(localStorage.getItem(CLE_COMPTEURS) || 'null') || {}; } catch (e) { return {}; } };
  const garderCompteurs = (d) => { try { localStorage.setItem(CLE_COMPTEURS, JSON.stringify(d)); } catch (e) { /* stockage indisponible */ } };
  function majCompteursAccueil() {
    const z = $('#compteurs-accueil');
    if (!z) return;
    const role = window.Compte && window.Compte.role && window.Compte.role();
    if (!['admin', 'superadmin'].includes(role)) { z.innerHTML = ''; if (role) { try { localStorage.removeItem(CLE_COMPTEURS); } catch (e) { /* rien */ } } return; }
    const niv3 = role === 'superadmin', d = compteursGardes();
    const nb = DATA.length ? nbButinTotal() : null, na = DATA.length ? nbAnnoncesEnLigne() : null, sous = niv3 && DATA.length ? nbSousEstimation() : null;
    if (nb != null) d.nb = nb;
    if (na != null) d.na = na;
    if (sous != null) d.sous = sous;
    const rep = niv3 && DATA.length ? repartitionVerdicts() : null;
    if (rep && rep.total) {
      if (nb != null && nb !== rep.pepite) { rep.total += nb - rep.pepite; rep.pepite = nb; }          // « Pépite » reprend le compte du Butin (mêmes exclusions)
      d.v = rep;
    }
    const aj = ajoutsSur24h();
    if (aj) d.aj = aj;
    if (nb != null || na != null || sous != null || aj || rep) garderCompteurs(d);
    const n = (v) => (v == null ? '…' : v);
    // Tableau de bord « Butins et Annonces » : trois chiffres (pépites du Butin, annonces en ligne, ajouts sur 24 h), puis les accès ; l'analyse est pour le Zagor
    const f = (v) => (v == null ? '…' : Number(v).toLocaleString('fr-FR'));
    const evol = d.aj && d.aj[1] ? Math.round(100 * (d.aj[0] - d.aj[1]) / d.aj[1]) : null;
    const evolTxt = evol == null ? (d.aj ? '' : 'en cours de calcul') : `<span class="tb-evol ${evol >= 0 ? 'tb-hausse' : 'tb-baisse'}">${evol >= 0 ? '▲' : '▼'} ${Math.abs(evol)}\u00a0%</span> · <span class="nowrap">24 h avant : ${d.aj[1]}</span>`;
    // Zagor : la part des annonces sous notre estimation, le nombre entre parenthèses
    const partSous = niv3 && d.sous != null && d.v && d.v.total ? Math.round((100 * d.sous) / d.v.total) : null;
    const sousTxt = niv3 && d.sous != null
      ? (partSous != null ? `${partSous}\u00a0% &lt; estimation <span class="tb-nb">(${f(d.sous)})</span>` : `dont ${f(d.sous)} sous notre estimation`)
      : 'au dernier relevé';
    z.innerHTML = `<section class="tb-carte" aria-label="Butins et Annonces">
      <p class="tb-titre">Butins et Annonces</p>
      <div class="tb-chiffres">
        <div class="tb-chiffre tb-butin"><b>${f(d.nb)}</b><span>pépite${d.nb > 1 ? 's' : ''} au Butin</span><small>- de 50\u00a0% du prix</small></div>
        <div class="tb-chiffre tb-annonces"><b>${f(d.na)}</b><span>annonce${d.na > 1 ? 's' : ''} en ligne</span><small>${sousTxt}</small></div>${niv3 ? donutVerdicts(d.v, f) + barresVerdicts(d.v, f) : ''}
        <div class="tb-chiffre tb-ajouts"><b>${d.aj ? '+' + f(d.aj[0]) : '…'}</b><span>ajoutée${d.aj && d.aj[0] > 1 ? 's' : ''} sur 24\u00a0h</span><small>${evolTxt}</small></div>
      </div>
      <div class="tb-liens"><a class="bouton" href="butin.html#pepites">Voir le Butin</a><a class="bouton bouton-clair" href="butin.html#recues">Voir les annonces</a>${niv3 ? '<a class="bouton bouton-clair" href="butin.html#analyse">Analyse</a>' : ''}</div>
    </section>`;
  }
  document.addEventListener('cdh-compte', majCompteursAccueil);
  majCompteursAccueil();
  setTimeout(() => { if (niveau2Connu() && !OFFRE) chargerOffre().then(() => majCompteursAccueil()); }, 20000);          // une seconde chance si le Butin n'est pas arrivé
  function majAlerteButin() {
    const n = nbNouveauxButin(), niv2 = niveau2Connu();
    nbButinNouveaux = n; majButin();
    majCompteursAccueil();
    if (estNiveau3Brut()) chargerAnnonces().then(() => majCompteursAccueil());
    document.querySelectorAll('.menu-butin').forEach((l) => {
      l.hidden = !niv2;
      const b = l.querySelector('.nb-butin');
      if (b) { b.textContent = n ? String(n) : ''; b.setAttribute('aria-label', n ? `${n} nouvelle${n > 1 ? 's' : ''} annonce${n > 1 ? 's' : ''}` : ''); }
      if (n) l.setAttribute('href', 'butin.html?tri=date'); else l.setAttribute('href', 'butin.html');
    });
    const z = $('#butin-alerte-zone');
    if (z) z.innerHTML = n ? `<a class="butin-alerte" href="butin.html?tri=date"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20"/></svg><span><b>${n} nouvelle${n > 1 ? 's' : ''} annonce${n > 1 ? 's' : ''} au Butin</b><small>Voir les dernières bonnes affaires</small></span></a>` : '';
  }
  function rafraichirPepites() {
    chargerPepiteJour();
    majBadgePepites();
    if (!niveau2Connu()) return;
    chargerOffre().then(() => { majBadgePepites(); majAlerteButin(); if ($('#coll-corps') || $('#hero-coll')) afficherCollection(); });
  }

  function htmlPepiteJour() {
    const p = voitPepiteJour() && pepiteJour();
    const b = p && DATA.find((x) => x.isbn13 === p.isbn13);
    if (!b) return '';
    const quand = new Date(p.date + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    return `<h3 id="titre-pepite-jour">Pépite du jour <span class="sous">· ${esc(quand)}</span></h3>
      <ul class="a-trouver"><li class="pep-jour-li">
        <div class="l-livre">${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="" width="40" height="56" loading="lazy" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
          <div><button type="button" data-id="${esc(b.id)}">${esc(b.titre)}</button><span class="sous sur-ligne">${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span></span></div></div>
        ${estNiveau3() ? `<div class="pep-actions"><button type="button" class="retirer" data-pepite-retirer>Retirer</button><button type="button" class="retirer" data-pepite-vendre>Marquer vendue</button></div>` : ''}
        <div class="pep-liste"><a class="pep" href="${esc(p.lien)}" target="_blank" rel="noopener noreferrer" aria-label="Pépite du jour ${fmt(p.prix)} (${nomOrigine(p.origine)}, nouvel onglet)"><span class="pp-trouver-etoile" aria-hidden="true">★</span> <b>${fmt(p.prix)}</b> <span class="pep-d">${esc(p.etat)}${p.pct != null ? ' · −' + p.pct + ' %' : ''}${p.pub ? ' · cote ' + fmt(p.pub) : ''} · ${nomOrigine(p.origine)}</span> ↗</a></div>
      </li></ul>
      <p class="sous">Déniché par La Cote du Héros. Prix indicatif : l'annonce peut déjà être vendue, pensez à la vérifier.${estNiveau3() ? ' <button type="button" class="bouton-lien pep-partager" data-partager-jour>Créer la carte à partager</button>' : ''}</p>`;
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-pepite-vendre]') && estNiveau3() && window.Relais && PJ) {
      window.Relais.appeler('pepite_vendre').then((r) => { if (r && r.ok) { PJ = Object.assign({}, PJ, { vendue: true }); dessinerPepiteAccueil(); afficherCollection(); } });
      return;
    }
    if (!e.target.closest('[data-pepite-retirer]') || !estNiveau3() || !window.Relais) return;
    window.Relais.appeler('pepite_retirer').then((r) => { if (r && r.ok) { PJ = null; majBadgePepites(); afficherCollection(); } });
  });

  // Budget et vente estimés d'après les annonces en ligne (niveaux 2 et 3) : prix demandés, annonces « plus vues » écartées
  const FRAIS_PORT = 4;
  const FRAIS_PLATEFORME = 1;          // frais de plateforme (Vinted ou Leboncoin) par achat, en euros
  // Port d'un lot expédié en un seul colis : grille Mondial Relay (particulier, point relais, France, TTC, 15 juin 2026), d'après le poids estimé
  const POIDS_LIVRE = 0.2, POIDS_EMBALLAGE = 0.3;          // kg : un livre de poche, et le carton
  const GRILLE_MONDIAL_RELAY = [[0.5, 4.15], [1, 5.99], [3, 7.99], [4, 9.99], [10, 15.99], [25, 25.99]];
  function portLot(nbLivres) {
    let reste = nbLivres * POIDS_LIVRE + POIDS_EMBALLAGE, total = 0, colis = 0;
    const kg = reste;
    while (reste > 0) {                                     // au-delà de 25 kg : plusieurs colis
      const p = Math.min(reste, 25), tranche = GRILLE_MONDIAL_RELAY.find(([max]) => p <= max);
      total += tranche[1]; colis += 1; reste -= 25;
    }
    return { prix: total, kg, colis };
  }                                  // frais de port à retirer d'un prix livré pour estimer ce que touche le vendeur
  const annoncesEnLigne = (b, etat) => {
    const par = ANN && ANN.annonces && b.isbn13 ? ANN.annonces[b.isbn13] : null;
    if (!par) return [];
    const livrees = etat ? (par[etat] || []) : ETATS.reduce((l, e) => l.concat(par[e.k] || []), []);
    return livrees.filter(([, , , origine, vue]) => !(vue && !enLigne(origine) && ANN.date_ebay && vue < ANN.date_ebay));
  };
  const eurosArr = (n) => fmtE(Math.round(n));
  const eur1 = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(n);
  // Prix du guide (cote) d'un livre : à l'état donné ; sans état, médiane des états cotés. Les annonces ne servent que de témoin du marché.
  const prixCote = (b, etat) => {
    const p = b.prix || {};
    if (etat) return p[etat] != null ? p[etat] : null;
    const v = Object.values(p).filter((x) => x != null).sort((x, y) => x - y);
    if (!v.length) return null;
    return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  };
  const moinsCher = (liste) => (liste.length ? Math.max(0, Math.min(...liste.map((a) => a[0])) - FRAIS_PORT) : null);
  // Offre d'achat : la cote arrondie à l'euro inférieur (9,5 € → 9 €)
  const offre = (p) => Math.floor(p);
  // Marge de négociation à la vente : d'après la rareté (plus c'est rare, plus on peut afficher haut) et la liquidité du marché (facile : +5 points ; difficile : −5)
  const MARGE_RARETE = { courant: 0.08, peu_courant: 0.12, rare: 0.18, tres_rare: 0.25 };
  function prixAffiche(b, etat) {
    const p = prixCote(b, etat);
    if (p == null) return null;
    const l = ANN ? annoncesEnLigne(b, etat) : [], fa = l.length ? facilite(l.length, medianeJours(l)) : { cle: 'inconnu' };
    const m = Math.max(0.03, (b.rarete && MARGE_RARETE[b.rarete.niveau] != null ? MARGE_RARETE[b.rarete.niveau] : 0.10) + (fa.cle === 'facile' ? 0.05 : fa.cle === 'difficile' ? -0.05 : 0));
    return { p, m, prix: Math.max(Math.ceil(p), Math.round(p * (1 + m))) };
  }
  // Ancienneté d'une annonce : jours depuis sa première vue par le bot (null si inconnue)
  const joursEnLigne = (a) => {
    const t = ANN && ANN.premieres ? ANN.premieres[a[2]] : null;
    const ms = t ? Date.parse(t.length > 10 ? t : t + 'T12:00:00Z') : NaN;
    return Number.isNaN(ms) ? null : Math.max(0, Math.floor((Date.now() - ms) / 86400000));
  };
  const medianeJours = (liste) => {
    const j = liste.map(joursEnLigne).filter((x) => x != null).sort((x, y) => x - y);
    return j.length ? j[Math.floor(j.length / 2)] : null;
  };
  // Facilité de vente : nombre d'annonces concurrentes au même état, d'un cran plus difficile si elles restent en ligne (médiane de 3 semaines ou plus)
  function facilite(nb, jours) {
    if (!nb) return { cle: 'inconnu', txt: 'Pas de repère' };
    let n = nb <= 3 ? 0 : nb <= 8 ? 1 : 2;
    if (jours != null && jours >= 21) n = Math.min(2, n + 1);
    return [{ cle: 'facile', txt: 'Facile' }, { cle: 'moyen', txt: 'Moyen' }, { cle: 'difficile', txt: 'Difficile' }][n];
  }

  // Facilité d'achat et de vente : trois niveaux, d'après la rareté, le nombre d'annonces et leur durée en ligne
  const NIVEAUX = [{ cle: 'difficile', txt: 'Difficile' }, { cle: 'moyen', txt: 'Moyen' }, { cle: 'facile', txt: 'Facile' }];
  const pointsRarete = (b) => ({ courant: 1, peu_courant: 0, rare: -1, tres_rare: -1 }[b.rarete && b.rarete.niveau] || 0);
  const niveauDe = (pts) => NIVEAUX[pts >= 2 ? 2 : pts >= 1 ? 1 : 0];
  // Acheter : plus il y a d'annonces, plus c'est simple ; un livre rare se trouve moins bien
  const pointsAchat = (b, etat) => { if (!ANN) return null; const n = annoncesEnLigne(b, etat).length; return (n >= 3 ? 2 : n >= 1 ? 1 : 0) + pointsRarete(b); };
  // Vendre : peu de concurrents qui partent vite = simple ; un livre rare a moins d'acheteurs
  const pointsVente = (b, etat) => {
    if (!ANN) return null;
    const l = annoncesEnLigne(b, etat), f = l.length ? facilite(l.length, medianeJours(l)).cle : null;
    return (f ? { facile: 2, moyen: 1, difficile: 0 }[f] : 1) + pointsRarete(b);
  };
  const SVG_NIVEAU = { facile: 3, moyen: 2, difficile: 1 };
  const pastille = (pts) => {
    if (pts == null) return '';
    const nv = niveauDe(pts), k = SVG_NIVEAU[nv.cle];
    const barre = (x, h, on) => `<rect x="${x}" y="${16 - h}" width="4" height="${h}" rx="1" ${on ? 'fill="currentColor"' : 'fill="currentColor" opacity=".25"'}/>`;
    return `<span class="facilite facilite-${nv.cle}"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${barre(1, 6, k >= 1)}${barre(6, 10, k >= 2)}${barre(11, 14, k >= 3)}</svg>${nv.txt}</span>`;
  };
  let annTentee = false;
  function chargerAnnoncesCollection() {
    if (!voitAnnonces() || ANN || annTentee || !window.Relais) return;
    annTentee = true;
    chargerAnnonces().then(() => { if (ANN && $('#coll-corps')) afficherCollection(); });
  }

  // Annonces d'un livre à trouver : recherches sur les sites de la fiche, en une ligne (sans compte, les sites réservés mènent à la connexion)
  function htmlAnnoncesATrouver(b) {
    const masque = cotesMasquees();
    return `<p class="sous chercher-annonces">Annonces : ${liensRecherche(b).map(([nom, url]) => masque && nom !== 'Amazon'
      ? `<button type="button" class="bouton-lien" data-invite aria-label="${nom} : réservé aux comptes connectés, se connecter">${nom}</button>`
      : `<a href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Chercher ${esc(b.titre)} sur ${nom} (nouvel onglet)">${nom}</a>`).join(' · ')}</p>${htmlAnnoncesRelevees(b)}`;
  }
  // Annonces relevées en ligne pour ce livre (le moins cher d'abord), comme sur la fiche ; réservées aux comptes qui voient les annonces
  function htmlAnnoncesRelevees(b) {
    if (!voitAnnonces() || !ANN) return '';
    const l = annoncesEnLigne(b).slice().sort((x, y) => x[0] - y[0]);
    if (!l.length) return '';
    return `<details class="annonces-atrouver"><summary>${l.length} annonce${l.length > 1 ? 's' : ''} en ligne</summary><div class="annonces-corps"><ul>${l.map(([prix, titre, lien, origine]) => `<li><span class="ann-prix">${fmt(prix)}</span><a href="${esc(lien)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir l'annonce (${nomOrigine(origine)}, nouvel onglet) : ${esc(titre)}">${esc(titre)} ↗</a><span class="ann-titre">${nomOrigine(origine)}</span></li>`).join('')}</ul></div></details>`;
  }

  function htmlATrouver() {
    const lignes = Object.keys(SOUH).filter((id) => !COLL[id]).map(livreDe).filter(Boolean);
    if (!lignes.length) return '';
    const voit = voitAnnonces();
    let somme = 0, cotes = 0;
    let sCote = 0, sAff = 0, pts = 0, nPts = 0;
    lignes.forEach((b) => {
      const p = prixCote(b); if (p != null) { somme += offre(p); cotes += 1; }
      const v = voit ? prixAffiche(b) : null; if (v) { sCote += v.p; sAff += v.prix; }
      const q = voit ? pointsAchat(b) : null; if (q != null) { pts += q; nPts += 1; }
    });
    const resume = voit && sCote ? `<p class="budget-resume">Les vendeurs demandent environ ${Math.max(0, Math.round((sAff / sCote - 1) * 100))} % de plus : négociez ${nPts ? pastille(pts / nPts) : ''}</p>` : '';
    const sans = lignes.length - cotes;
    const budget = !voit ? ''
      : `<p class="budget"><b>À offrir : ${cotes ? eurosArr(somme) : 'pas de cote'}</b>${cotes ? `<span class="sous"> (budget estimé pour tout trouver) + port estimé à ${eurosArr(cotes * FRAIS_PORT)} + ${eurosArr(cotes * FRAIS_PLATEFORME)} de frais de plateforme</span>` : ''}${sans ? `<span class="sous"> · ${sans} livre${sans > 1 ? 's' : ''} sans cote, non chiffré${sans > 1 ? 's' : ''}</span>` : ''}</p>
      ${resume}
      <p class="sous">Pour chaque livre : l'offre à faire, soit la cote du guide (médiane des états) arrondie à l'euro inférieur, port non compris. Le port s'ajoute à l'achat (environ ${FRAIS_PORT} € par livre). Le marché indique les annonces en ligne : leur nombre et la moins chère.</p>`;
    return `<h3 id="titre-a-trouver">À trouver <span class="sous">(${lignes.length})</span></h3>${budget}
      <ul class="a-trouver">${lignes.map((b) => `<li data-souhait="${esc(b.id)}">
        <div class="l-livre">${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="" width="40" height="56" loading="lazy" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
          <div><button type="button" data-id="${esc(b.id)}">${esc(b.titre)}</button><span class="sous sur-ligne">${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span></span></div></div>
        <button type="button" class="retirer" data-souhait-retirer="${esc(b.id)}" aria-label="Retirer ${esc(b.titre)}, édition ${esc(b.version)}, de la liste à trouver">Retirer</button>
        ${(() => {
          if (!voit) return '';
          const p = prixCote(b), l = ANN ? annoncesEnLigne(b) : [], m = moinsCher(l), v = prixAffiche(b);
          if (p == null) return '<p class="sous fourchette-ligne">Pas de cote</p>';
          return `<div class="prix-bloc"><p class="prix-ligne"><b>Offrez ${eurosArr(offre(p))}</b> <span class="sous">+ ${eurosArr(FRAIS_PORT)} de port + ${eurosArr(FRAIS_PLATEFORME)} de frais</span> ${pastille(pointsAchat(b))}</p>
            <p class="sous prix-detail">Négociable : les vendeurs demandent environ ${eurosArr(v.prix)}${!ANN ? '' : l.length ? ` · ${l.length} annonce${l.length > 1 ? 's' : ''}, dès ${eurosArr(m)}` : ' · aucune annonce en ligne'}</p></div>`;
        })()}
        ${htmlAnnoncesATrouver(b)}
        ${(() => { const pp = pepitesDe(b); return pp.length ? `<div class="pep-liste">${pp.map((x) => `<a class="pep" href="${esc(x.lien)}" target="_blank" rel="noopener noreferrer" aria-label="Pépite ${fmt(x.prix)} (${nomOrigine(x.origine)}, nouvel onglet)"><span class="pp-trouver-etoile" aria-hidden="true">★</span> <b>${fmt(x.prix)}</b> <span class="pep-d">${x.etat}${x.pct != null ? ' · −' + x.pct + ' %' : ''} · ${nomOrigine(x.origine)}</span> ↗</a>`).join('')}</div>` : ''; })()}</li>`).join('')}</ul>`;
  }

  // Exemplaires de la collection marqués « à vendre » : isolés dans leur propre liste, hors de « Vos exemplaires »
  function htmlAVendre(bl) {
    const lignes = bl.lignes.filter((x) => x.c.vendre);
    if (!lignes.length) return '';
    return `<h3 id="titre-a-vendre">À vendre <span class="sous">(${lignes.reduce((t, x) => t + x.c.qte, 0)})</span></h3>
      <p class="sous">Livres à sortir de votre collection, comptés dans le total jusqu'à la vente.</p>
      ${(() => {
        if (!voitAnnonces()) return '';
        const tot = lignes.reduce((t, { b, c }) => { const v = valeurLigne(b, c); return v != null ? { s: t.s + v, k: t.k + 1 } : t; }, { s: 0, k: 0 });
        const sans = lignes.length - tot.k;
        let sCote = 0, sAff = 0, pts = 0, nPts = 0;
        lignes.forEach(({ b, c }) => {
          const v = prixAffiche(b, c.etat); if (v) { sCote += v.p * c.qte; sAff += v.prix * c.qte; }
          const q = pointsVente(b, c.etat); if (q != null) { pts += q; nPts += 1; }
        });
        const exemplaires = lignes.reduce((t, { c }) => t + c.qte, 0);
        const resume = sCote ? `<p class="budget-resume"><b>À afficher : ${eurosArr(sAff)}</b> (incluant une marge de négo de ${Math.max(0, Math.round((sAff / sCote - 1) * 100))} %) + frais de port estimés à ${eurosArr(exemplaires * FRAIS_PORT)} ${nPts ? pastille(pts / nPts) : ''}</p>` : '';
        return `<p class="budget"><b>Vente estimée : ${tot.k ? `environ ${eurosArr(tot.s)}` : 'pas de cote'}</b>${sans ? `<span class="sous"> · ${sans} livre${sans > 1 ? 's' : ''} sans cote, non chiffré${sans > 1 ? 's' : ''}</span>` : ''}</p>
        ${resume}
        <p class="sous">La cote est ce que vous devriez obtenir. « Affichez » ajoute une marge de négociation (« négo ») qui dépend de la rareté et de la liquidité du marché. Le marché indique les annonces concurrentes au même état. La facilité dépend de leur nombre et du temps qu'elles restent en ligne (durée médiane depuis leur première vue par le guide).</p>`;
      })()}
      <ul class="a-trouver a-vendre">${lignes.map(({ b, c }) => `<li data-vendre="${esc(b.id)}">
        <div class="l-livre">${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="" width="40" height="56" loading="lazy" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
          <div><button type="button" data-id="${esc(b.id)}">${esc(b.titre)}</button><span class="sous sur-ligne">${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span> <span class="nb">· ${ABREGE[c.etat]}${c.qte > 1 ? ' · ' + c.qte + ' ex.' : ''}${valeurLigne(b, c) != null ? ' · ' + fmt(valeurLigne(b, c)) : ''}</span></span>${(() => {
          if (!voitAnnonces() || !ANN) return '';
          const l = annoncesEnLigne(b, c.etat), m = moinsCher(l), jl = medianeJours(l), v = prixAffiche(b, c.etat);
          if (!v) return '';
          const mini = offre(v.p), baisse = Math.max(0, Math.round((1 - mini / v.prix) * 100));
          return `<div class="prix-bloc"><p class="prix-ligne"><b>Affichez ${eurosArr(v.prix)}</b> ${pastille(pointsVente(b, c.etat))}</p>
            <p class="sous prix-detail">Négociable jusqu'à ${eurosArr(mini)} (−${baisse} %) · ${l.length ? `${l.length} annonce${l.length > 1 ? 's' : ''}, dès ${eurosArr(m)}${jl != null ? ` · en ligne depuis ${jl} j` : ''}` : 'aucune annonce au même état'}</p></div>`;
        })()}</div></div>
        <span class="vendre-actions"><button type="button" class="retirer" data-vendre-garder="${esc(b.id)}" title="Remettre dans ma collection" aria-label="Garder ${esc(b.titre)}, édition ${esc(b.version)}, dans ma collection">Je le garde</button>
        <button type="button" class="retirer" data-vendu="${esc(b.id)}" aria-label="Vendu : retirer ${c.qte > 1 ? 'un exemplaire de ' : ''}${esc(b.titre)}, édition ${esc(b.version)}, de ma collection">Vendu</button></span></li>`).join('')}</ul>`;
  }

  // Page « Ma collection » : recherche d'un livre de la base pour l'ajouter d'un geste (titre, série, auteur ou ISBN)
  let AJ_Q = '', AJ_N = 30;                                  // résultats montrés dans « Ajouter un titre » : 30, puis 30 de plus à chaque demande
  function rendreAjoutColl() {
    const liste = $('#ca-res');
    if (!liste) return;
    const q = norm(AJ_Q).trim();
    const statut = $('#ca-statut');
    if (q.length < 2) { liste.innerHTML = ''; if (statut) statut.textContent = ''; return; }
    const isbn = versIsbn13(AJ_Q);
    const mots = q.split(/\s+/);
    const trouves = DATA.filter((b) => (isbn ? b.isbn13 === isbn : mots.every((m) => b._txt.includes(m))))
      .sort((x, y) => x.serie.localeCompare(y.serie, 'fr') || (parseInt(x.numero, 10) || 0) - (parseInt(y.numero, 10) || 0) || x.version_n - y.version_n);
    liste.innerHTML = trouves.slice(0, AJ_N).map((b) => {
      const poss = COLL[b.id];
      return `<li class="ca-ligne"><span class="ca-couv">${b.couverture ? `<img src="${esc(racine(b.couverture_mini || b.couverture))}" alt="" width="44" height="62" loading="lazy" decoding="async">` : ''}</span>
        <span class="ca-texte"><strong>${esc(b.titre)}</strong><span class="sous">${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span>${b.annee ? ` · ${b.annee}` : ''}</span></span>
        <span class="ca-etats" role="group" aria-label="Ajouter à ma collection : ${esc(b.titre)}, édition ${esc(b.version)}">${ETATS.map((x) =>
          `<button type="button" data-etat-possede="${esc(b.id)}" data-e="${x.k}" aria-pressed="${!!poss && poss.etat === x.k}" title="${poss && poss.etat === x.k ? 'Dans ma collection en ' + x.long.toLowerCase() + ' : retirer' : 'Ajouter en ' + x.long.toLowerCase()}" aria-label="${poss && poss.etat === x.k ? 'Retirer de ma collection' : 'Ajouter en ' + x.long.toLowerCase()} : ${esc(b.titre)}, édition ${esc(b.version)}">${ABREGE[x.k]}</button>`).join('')}</span></li>`;
    }).join('') + (trouves.length > AJ_N ? `<li class="sous">${AJ_N} livres sur ${trouves.length}. <button type="button" class="bouton-lien" data-aj-plus>Afficher les ${Math.min(30, trouves.length - AJ_N)} suivants</button></li>` : '') +
      (!trouves.length ? '<li class="sous">Aucun livre trouvé.</li>' : '');
    if (statut) statut.textContent = trouves.length ? `${trouves.length} livre${trouves.length > 1 ? 's' : ''} trouvé${trouves.length > 1 ? 's' : ''}.` : 'Aucun livre trouvé.';
  }
  // « Retiré. Annuler » : quelques secondes pour revenir sur un retrait fait par erreur
  let minuteurAnnuler = null;
  function annulerRetrait(b, id, ancien, libelle) {
    let z = $('#annuler-retrait');
    if (!z) { z = document.createElement('div'); z.id = 'annuler-retrait'; z.className = 'annuler-retrait'; z.setAttribute('role', 'status'); document.body.appendChild(z); }
    z.innerHTML = `<span>${esc(b ? b.titre : 'Livre')} ${libelle || 'retiré'}.</span><button type="button" class="bouton-lien">Annuler</button>`;
    z.hidden = false;
    clearTimeout(minuteurAnnuler);
    minuteurAnnuler = setTimeout(() => { z.hidden = true; }, 10000);
    z.querySelector('button').onclick = () => { COLL[id] = ancien; sauverColl(); afficher(); z.hidden = true; clearTimeout(minuteurAnnuler); };
  }
  // Ajout en série par scan (scan.js) : un livre est reconnu par son ISBN, ajouté dans l'état choisi, et peut être annulé
  window.AjoutRapide = {
    garde: (suite) => garde(suite),
    trouver: (isbn) => DATA.find((b) => b.isbn13 === isbn) || null,
    etat: (id) => (COLL[id] ? COLL[id].etat : null),
    ajouter(id, etat) {
      const b = livreDe(id);
      if (!b) return;
      COLL[id] = { etat, qte: (COLL[id] && COLL[id].qte) || 1, ...gv(COLL[id]) };
      sauverColl(); afficher();
      annonce(`${b.titre} : en ${etatDe(etat).long.toLowerCase()} dans votre collection.`);
    },
    retirer(id) { delete COLL[id]; sauverColl(); afficher(); },
    titre: (b) => `${b.titre} (${b.version})`,
    ouvrir: (id) => ouvrirFiche(id),
  };
  function retourAjoutColl(id) {
    const b = livreDe(id), champ = $('#ca-q'), ok = $('#ca-ok');
    if (!champ) return;
    if (ok) { ok.textContent = `✓ ${b.titre} (${b.version}) ajouté en ${etatDe(COLL[id].etat).long.toLowerCase()}.`; ok.hidden = false; }
    AJ_Q = ''; champ.value = ''; rendreAjoutColl();
    $('.ajout-coll').scrollIntoView({ behavior: 'auto', block: 'start' });
    champ.focus({ preventScroll: true });
  }
  document.addEventListener('input', (e) => { if (e.target.id === 'ca-q') { AJ_Q = e.target.value; AJ_N = 30; const ok = $('#ca-ok'); if (ok) ok.hidden = true; rendreAjoutColl(); } });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-aj-plus]')) { AJ_N += 30; rendreAjoutColl(); } });

  // Tendance de la valeur de la collection : mêmes livres, mêmes états, cotes publiées à la première et à la dernière date de l'historique
  function flecheValeur(bl) {
    if (!HIST || !HIST.dates || HIST.dates.length < 2) return '';
    const { tot } = serieValeur(bl), debut = tot[0], fin = tot[tot.length - 1];
    if (!(debut > 0)) return '';
    const v = fin / debut - 1;
    if (Math.abs(v) < 0.005) return '';                                  // trop faible pour dire quoi que ce soit : pas de flèche
    const dir = v > 0 ? 'hausse' : 'baisse', pct = (Math.round(Math.abs(v) * 1000) / 10).toString().replace('.', ',');
    const depuis = new Date(HIST.dates[0] + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    const txt = `Valeur de la collection en ${dir} de ${pct} % depuis le ${depuis}`;
    return ` <span class="fleche fleche-${dir}" role="img" aria-label="${txt}" title="${txt}">${v > 0 ? '▲' : '▼'}</span>`;
  }
  // Médiane de la valeur d'un exemplaire (chaque exemplaire compte pour une unité, au prix de son état)
  function medianeEx(bl) {
    const u = bl.lignes.flatMap(({ b, c }) => { const v = valeurLigne(b, c); return v == null ? [] : Array(c.qte).fill(v / c.qte); }).sort((x, y) => x - y);
    if (!u.length) return 0;
    return u.length % 2 ? u[(u.length - 1) / 2] : (u[u.length / 2 - 1] + u[u.length / 2]) / 2;
  }
  // Répartition de la valeur par segment : un seul sélecteur, des barres ; une barre cliquée filtre « Mes livres » quand ce segment sert de filtre
  const SEGMENTS = [
    ['serie', 'Série', (b) => b.serie || 'Sans série', 'serie'],
    ['editeur', 'Éditeur', (b) => b.editeur || 'Éditeur inconnu', 'editeur'],
    ['version', 'Édition (V1 à V5)', (b) => b.version, 'version'],
    ['decennie', 'Décennie', (b) => (b.annee ? `${Math.floor(b.annee / 10) * 10}–${Math.floor(b.annee / 10) * 10 + 9}` : 'Année inconnue'), null],
    ['etat', 'État', (b, c) => etatDe(c.etat).long, 'etat'],
    ['rarete', 'Rareté', (b) => (b.rarete ? RARETE[b.rarete.niveau] : 'Sans information'), null],
    ['livre', 'Livre', (b) => `${b.livre || b.titre} (${b.version})`, null]];
  function barresSegment(bl) {
    const [, , clef, filtre] = SEGMENTS.find((x) => x[0] === CSEG) || SEGMENTS[0];
    const m = new Map();
    bl.lignes.forEach(({ b, c }) => {
      const k = clef(b, c), e = m.get(k) || { nom: k, val: 0, ex: 0, v: filtre === 'etat' ? c.etat : k };
      e.val += valeurLigne(b, c) || 0; e.ex += c.qte; m.set(k, e);
    });
    let L = [...m.values()].sort((x, y) => y.val - x.val);
    if (L.length > 8) { const reste = L.slice(7); L = L.slice(0, 7).concat([{ nom: 'Autres', val: reste.reduce((t, x) => t + x.val, 0), ex: reste.reduce((t, x) => t + x.ex, 0), v: null, autres: true }]); }
    const max = Math.max(...L.map((x) => x.val), 1), tot = bl.total || 1;
    return L.map((x) => {
      const pct = Math.round((100 * x.val) / tot), txt = `<span class="seg-nom">${esc(x.nom)}</span><span class="seg-fond"><i style="width:${Math.max(3, Math.round((100 * x.val) / max))}%"></i></span><span class="seg-val">${fmtE(x.val)} · ${pct} %<small> · ${x.ex} ex.</small></span>`;
      return filtre && !x.autres
        ? `<li><button type="button" class="seg-ligne seg-clic" data-seg="${filtre}" data-val="${esc(x.v)}" aria-label="${esc(x.nom)} : ${fmtE(x.val)}, ${pct} % de la valeur, ${x.ex} exemplaire${x.ex > 1 ? 's' : ''}. Afficher ces livres.">${txt}</button></li>`
        : `<li><div class="seg-ligne" role="group" aria-label="${esc(x.nom)} : ${fmtE(x.val)}, ${pct} % de la valeur, ${x.ex} exemplaire${x.ex > 1 ? 's' : ''}">${txt}</div></li>`;
    }).join('');
  }
  function pieceHtml({ b, c }) {
    return `<button type="button" class="piece" data-id="${esc(b.id)}" aria-label="${esc(b.titre)}, édition ${esc(b.version)}, ${fmt(b.prix[c.etat])}">
      ${b.couverture ? `<img src="${esc(racine(b.couverture))}" alt="" width="88" height="124" loading="lazy" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
      <b>${esc(b.titre)}</b><span>${esc(b.version)} · ${esc(etatDe(c.etat).court)}</span><span class="p">${fmt(b.prix[c.etat])}</span>${pastilleRarete(b)}</button>`;
  }
  // Historique : valeur de la collection à chaque date de relevé, pour les livres dont la cote est connue à toutes les dates (mêmes livres, mêmes états)
  // Les cinq livres dont la valeur (cote × exemplaires) a le plus monté ou le plus baissé depuis le premier relevé
  function listeMouv(titre, liste, dir) {
    const signe = dir === 'hausse' ? '+' : '−', fl = dir === 'hausse' ? '▲' : '▼';
    return `<section class="hc-liste"><h4>${titre}</h4>` + (liste.length ? `<ol>${liste.map(({ b, c, d, f, delta, pct }) => `<li><button type="button" class="hc-livre" data-id="${esc(b.id)}" aria-label="Ouvrir la fiche : ${esc(b.titre)}, édition ${esc(b.version)}"><span class="hc-titre">${esc(b.titre)}</span><span class="hc-sous">${esc(b.serie)} · ${esc(b.version)} · ${ABREGE[c.etat]}${c.qte > 1 ? ' · ' + c.qte + ' ex.' : ''}</span></button>` +
      `<span class="hc-var fleche-${dir}"><b>${fl} ${signe}${fmt(Math.abs(delta))}</b><small>${fmt(d)} → ${fmt(f)} · ${signe}${(Math.round(Math.abs(pct) * 1000) / 10).toString().replace('.', ',')} %</small></span></li>`).join('')}</ol>` : '<p class="sous">Aucun livre dans ce cas.</p>') + '</section>';
  }
  // Période du roll-forward : depuis le premier relevé, ou 1, 3, 6 mois, 1 an (proposées seulement quand l'historique est assez long)
  const PERIODES = [['tout', 'Depuis le début', 0], ['1m', '1 mois', 30], ['3m', '3 mois', 91], ['6m', '6 mois', 182], ['1a', '1 an', 365]];
  let RFPER = 'tout';
  const msJour = (d) => new Date(d + 'T12:00:00').getTime();
  const periodesOffertes = () => { const n = HIST.dates.length, span = (msJour(HIST.dates[n - 1]) - msJour(HIST.dates[0])) / 86400000; return PERIODES.filter(([, , j]) => j === 0 || span >= j * 0.9); };
  function debutPeriode() {
    const n = HIST.dates.length, j = (PERIODES.find((x) => x[0] === RFPER) || PERIODES[0])[2];
    if (!j || !periodesOffertes().some((x) => x[0] === RFPER)) return 0;
    const limite = msJour(HIST.dates[n - 1]) - j * 86400000;
    for (let i = 0; i < n; i += 1) if (msJour(HIST.dates[i]) >= limite) return i;
    return 0;
  }
  // Valeur de la collection à chaque date de relevé : même calcul pour la courbe, les listes et la flèche de tendance
  function serieValeur(bl) {
    const n = HIST.dates.length, tot = new Array(n).fill(0), mouv = [], i0 = debutPeriode();
    let suivis = 0;
    bl.lignes.forEach(({ b, c }) => {
      const cur = b.prix[c.etat];
      if (cur == null || cur <= 0) return;                                  // sans cote : hors du total, comme dans l'estimation
      const a = HIST.cotes[`${b.id}|${c.etat}`] || [];
      const sr = []; let der = null;
      for (let i = 0; i < n; i += 1) { if (a[i] != null && a[i] > 0) der = a[i]; sr.push(der); }       // une date sans cote reprend la dernière connue
      const premier = sr.find((x) => x != null) ?? cur;
      for (let i = 0; i < n; i += 1) if (sr[i] == null) sr[i] = premier;      // avant sa première cote, un livre garde cette première cote
      sr[n - 1] = cur;                                                      // le dernier point est la cote du jour : le graphique rejoint toujours le total de l'estimation
      suivis += c.qte;
      sr.forEach((x, k) => { tot[k] += x * c.qte; });
      mouv.push({ b, c, d: sr[i0], f: sr[n - 1], delta: (sr[n - 1] - sr[i0]) * c.qte, pct: sr[n - 1] / sr[i0] - 1 });
    });
    return { n, tot, mouv, suivis, i0 };
  }
  // Roll-forward par segment (édition, série, décennie…) : début, hausses, baisses, aujourd'hui. Choix du segment : Mouvements.
  const SEG_RF = SEGMENTS;          // même liste que l'Analyse ; « Livre » : les cinq qui bougent le plus
  let RFSEG = 'livre', RF_BL = null;
  // Cascade interactive : valeur de départ, puis la contribution de chaque segment, puis valeur d'aujourd'hui.
  // Toucher une barre (ou la sélectionner au clavier) affiche son détail ; le tableau reste dessous.
  let RF_PAS = [];
  function rollforwardGraphique(bl) {
    const { mouv, i0 } = serieValeur(bl);
    const [, nomSeg, clef] = SEG_RF.find((x) => x[0] === RFSEG) || SEG_RF[0];
    const groupes = new Map();
    mouv.forEach((x) => {
      const k = clef(x.b, x.c), g = groupes.get(k) || { nom: k, d: 0, f: 0, hausse: 0, nh: 0, baisse: 0, nb: 0 };
      g.d += x.d * x.c.qte; g.f += x.f * x.c.qte;
      if (x.delta > 0.004) { g.hausse += x.delta; g.nh += 1; } else if (x.delta < -0.004) { g.baisse += x.delta; g.nb += 1; }
      groupes.set(k, g);
    });
    const tous = [...groupes.values()].sort((a, b) => Math.abs(b.f - b.d) - Math.abs(a.f - a.d));
    const debut = tous.reduce((t, g) => t + g.d, 0), fin = tous.reduce((t, g) => t + g.f, 0);
    const jour = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    const detailDe = (g, titre) => `${titre} : ${fmtE(g.d)} → ${fmtE(g.f)}. Hausses + ${fmtE(g.hausse)} (${g.nh} livre${g.nh > 1 ? 's' : ''}), baisses − ${fmtE(Math.abs(g.baisse))} (${g.nb} livre${g.nb > 1 ? 's' : ''}).`;
    // Les segments qui bougent le plus (cinq pour les titres, trois sinon) ; le reste est regroupé en « Autres »
    const nbMax = RFSEG === 'livre' ? 5 : 3, liste = tous.slice(0, nbMax), reste = tous.slice(nbMax);
    if (reste.length) {
      const g = reste.reduce((t, x) => ({ d: t.d + x.d, f: t.f + x.f, hausse: t.hausse + x.hausse, nh: t.nh + x.nh, baisse: t.baisse + x.baisse, nb: t.nb + x.nb }), { d: 0, f: 0, hausse: 0, nh: 0, baisse: 0, nb: 0 });
      liste.push({ ...g, nom: 'Autres', detail: detailDe(g, `Les ${reste.length} autres (${nomSeg.toLowerCase()})`) });
    }
    // Départ et arrivée sont des repères (valeur écrite), pas des barres à l'échelle des variations : sinon on ne verrait plus rien
    const pas = [{ nom: 'Début', de: 0, a: 0, total: true, valeur: debut, detail: `Valeur au ${jour(HIST.dates[i0])} : ${fmtE(debut)}.` }];
    let courant = 0;
    liste.forEach((g) => {
      const delta = g.f - g.d;
      pas.push({ nom: String(g.nom), de: courant, a: courant + delta, delta, detail: g.detail || detailDe(g, g.nom) });
      courant += delta;
    });
    pas.push({ nom: "Aujourd'hui", de: courant, a: courant, total: true, valeur: fin, detail: `Valeur aujourd'hui : ${fmtE(fin)}.` });
    RF_PAS = pas;
    const valeurs = pas.flatMap((p) => [p.de, p.a]);
    const vmin = Math.min(...valeurs), vmax = Math.max(...valeurs), etendue = (vmax - vmin) || 1;
    const W = 640, H = 280, gh = 34, gb = 50, marge = 10, slot = (W - 2 * marge) / pas.length, bw = slot * 0.62;
    const Y = (v) => gh + ((vmax - v) / etendue) * (H - gh - gb - 8);
    const barres = pas.map((p, i) => {
      const x = marge + i * slot + (slot - bw) / 2, y1 = Y(Math.max(p.de, p.a)), y2 = Y(Math.min(p.de, p.a));
      const cls = p.total ? 'rf-total' : p.delta >= 0 ? 'rf-hausse' : 'rf-baisse';
      const valeur = p.total ? fmtE(p.valeur) : `${p.delta >= 0 ? '+' : '−'} ${fmtE(Math.abs(p.delta))}`;
      // Nom sur deux lignes au plus (mots entiers) ; la seconde est abrégée si elle reste trop longue. Avec 8 colonnes, lignes plus courtes, sans article ni numéro d'édition
      const lim = 11, court = pas.length > 6 ? String(p.nom).replace(/ \(V\d\)$/, '').replace(/^(Le |La |Les |L')/, '') : String(p.nom);
      const lignes = []; court.split(' ').forEach((m) => { const d = lignes[lignes.length - 1]; if (d !== undefined && (d + ' ' + m).length <= lim && lignes.length <= 2) lignes[lignes.length - 1] = d + ' ' + m; else lignes.push(m); });
      const deux = lignes.length > 2 ? [lignes[0], lignes.slice(1).join(' ')] : lignes, cut = (t) => (t.length > lim ? t.slice(0, lim - 1) + '…' : t);
      return `<g class="rf-barre" tabindex="0" role="button" data-i="${i}" aria-label="${esc(p.nom)} : ${esc(valeur)}">
        <rect x="${x.toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(p.total ? 4 : 2, y2 - y1).toFixed(1)}" rx="2" class="${cls}"/>
        <text x="${(x + bw / 2).toFixed(1)}" y="${(y1 - 6).toFixed(1)}" text-anchor="middle" class="rf-valeur">${esc(valeur)}</text>
        <text x="${(x + bw / 2).toFixed(1)}" y="${H - (deux.length > 1 ? 33 : 22)}" text-anchor="middle" class="rf-nom"${pas.length > 6 ? ' style="font-size:14px"' : ''}><title>${esc(p.nom)}</title>${deux.map((t, k) => `<tspan x="${(x + bw / 2).toFixed(1)}" dy="${k ? (pas.length > 6 ? 15 : 20) : 0}">${esc(cut(t))}</tspan>`).join('')}</text></g>`;
    }).join('');
    // Téléphone : une ligne par élément, baisses à gauche de l'axe, hausses à droite
    const deltas = pas.filter((p) => !p.total).map((p) => p.delta), gmin = Math.min(0, ...deltas), gmax = Math.max(0, ...deltas), large = (gmax - gmin) || 1, axe = (-gmin / large) * 100;
    const lignesTel = pas.map((p, i) => {
      const valeur = p.total ? fmtE(p.valeur) : `${p.delta >= 0 ? '+' : '−'} ${fmtE(Math.abs(p.delta))}`, w = p.total ? 0 : (Math.abs(p.delta) / large) * 100;
      return `<li><button type="button" class="rf-barre rf-ligne${p.total ? ' rf-repere' : ''}" data-i="${i}"><span class="rf-ln">${esc(p.nom)}</span><b class="rf-lv">${esc(valeur)}</b>${p.total ? '' : `<span class="rf-piste" aria-hidden="true"><i class="${p.delta >= 0 ? 'rf-plus' : 'rf-moins'}" style="left:${(p.delta >= 0 ? axe : axe - w).toFixed(1)}%;width:${w.toFixed(1)}%"></i><u style="left:${axe.toFixed(1)}%"></u></span>`}</button></li>`;
    }).join('');
    return `<figure class="rf-graph"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cascade de la valeur de la collection, du ${jour(HIST.dates[i0])} à aujourd'hui, par ${nomSeg.toLowerCase()}">${barres}</svg></figure><ol class="rf-tel">${lignesTel}</ol>
      <p class="sous rf-detail" id="rf-detail" aria-live="polite">Touchez une barre pour voir son détail. Les ${nbMax === 5 ? 'cinq livres' : 'trois segments'} qui bougent le plus ; départ et arrivée en valeur, hors échelle.</p>
      <details class="rf-chiffres"><summary>Voir les chiffres</summary>${rollforwardTable(bl)}</details>`;
  }

  function rollforwardTable(bl) {
    const { mouv } = serieValeur(bl);
    const [, nomSeg, clef] = SEG_RF.find((x) => x[0] === RFSEG) || SEG_RF[0];
    const groupes = new Map();
    mouv.forEach((x) => {
      const k = clef(x.b, x.c), g = groupes.get(k) || { nom: k, d: 0, f: 0, hausse: 0, nh: 0, baisse: 0, nb: 0 };
      g.d += x.d * x.c.qte; g.f += x.f * x.c.qte;
      if (x.delta > 0.004) { g.hausse += x.delta; g.nh += 1; } else if (x.delta < -0.004) { g.baisse += x.delta; g.nb += 1; }
      groupes.set(k, g);
    });
    const lignes = [...groupes.values()].sort(RFSEG === 'livre' ? (a, b) => Math.abs(b.f - b.d) - Math.abs(a.f - a.d) : (a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true }));
    return `<table class="rf-table"><caption class="sr-only">Roll-forward par ${nomSeg.toLowerCase()}</caption><thead><tr><th scope="col">${nomSeg}</th><th scope="col" class="num">Début</th><th scope="col" class="num">Hausses</th><th scope="col" class="num">Baisses</th><th scope="col" class="num">Aujourd'hui</th></tr></thead><tbody>${lignes.map((g) => `<tr><th scope="row">${esc(g.nom)}</th><td class="num">${fmtE(g.d)}</td><td class="num">+ ${fmtE(g.hausse)} <small>(${g.nh})</small></td><td class="num">− ${fmtE(Math.abs(g.baisse))} <small>(${g.nb})</small></td><td class="num">${fmtE(g.f)}</td></tr>`).join('')}</tbody></table>`;
  }

  // Partie du roll-forward qui dépend de la période choisie : bilan, quatre repères, cascade, livres qui ont le plus bougé
  function rollforwardBloc(bl) {
    const { mouv, i0 } = serieValeur(bl);
    const jour = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    const v0 = mouv.reduce((t, x) => t + x.d * x.c.qte, 0), v1 = mouv.reduce((t, x) => t + x.f * x.c.qte, 0);
    const stables = mouv.filter((x) => Math.abs(x.delta) <= 0.004).length, bouges = mouv.length - stables;
    const depuis = jour(HIST.dates[i0]);
    const bilan = `${bouges} livre${bouges > 1 ? 's ont' : ' a'} bougé et ${stables} n'${stables > 1 ? 'ont' : 'a'} pas bougé depuis le ${depuis}.`;
    const cle = (lib, val) => `<li><span class="cle-lib">${lib}</span><b>${val}</b></li>`;
    const hausses = mouv.filter((x) => x.delta > 0.004), baisses = mouv.filter((x) => x.delta < -0.004);
    const somme = (liste) => liste.reduce((t, x) => t + x.delta, 0);
    const pluriel = (liste) => `${liste.length} livre${liste.length > 1 ? 's' : ''}`;
    const cles = `<ul class="coll-cles hc-cles hc-cles-4" aria-label="Du ${depuis} à aujourd'hui">${cle('Valeur au ' + depuis, fmtE(v0))}${cle('Hausses (' + pluriel(hausses) + ')', '+ ' + fmtE(somme(hausses)))}${cle('Baisses (' + pluriel(baisses) + ')', '− ' + fmtE(Math.abs(somme(baisses))))}${cle('Valeur aujourd\'hui', fmtE(v1))}</ul>`;
    return `<p class="sous hc-bilan">${bilan}</p>${cles}
      <div class="seg-choix"><label for="rf-segment">Détailler par</label><select id="rf-segment">${SEG_RF.map(([k, nom]) => `<option value="${k}"${k === RFSEG ? ' selected' : ''}>${nom}</option>`).join('')}</select></div>
      <div id="rf-tableau">${rollforwardGraphique(bl)}</div>
      <div class="hc-mouv">${listeMouv('Ont le plus progressé', hausses.slice().sort((x, y) => y.delta - x.delta).slice(0, 5), 'hausse')}${listeMouv('Ont le plus reculé', baisses.slice().sort((x, y) => x.delta - y.delta).slice(0, 5), 'baisse')}</div>`;
  }

  function selecteurPeriode() {
    const offertes = periodesOffertes();
    if (offertes.length < 2) return '<p class="sous">D\'autres périodes (1, 3, 6 mois, 1 an) seront proposées quand l\'historique sera assez long.</p>';
    return `<div class="seg-choix"><label for="rf-periode">Période</label><select id="rf-periode">${offertes.map(([k, nom]) => `<option value="${k}"${k === RFPER ? ' selected' : ''}>${nom}</option>`).join('')}</select></div>`;
  }
  function historiquePane(bl) {
    RF_BL = bl;
    if (!HIST || !HIST.dates || HIST.dates.length < 2) return '<p class="vide-global">L\'historique se construit avec les relevés de prix : revenez dans quelques jours.</p>';
    const { n, tot, mouv, suivis } = serieValeur(bl);
    if (!suivis) return '<p class="vide-global">Aucun de vos livres n\'a encore de cote : l\'historique apparaîtra avec les prochains relevés.</p>';
    const jour = (d, long) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', long ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'numeric' });
    const mini = Math.min(...tot), maxi = Math.max(...tot), marge = Math.max((maxi - mini) * 0.2, maxi * 0.02);
    const bas = mini - marge, haut = maxi + marge, W = 640, H = 240, gx = 78, gd = 22, gh = 16, gb = 34;
    const X = (i) => gx + (i * (W - gx - gd)) / (n - 1), Y = (v) => gh + ((haut - v) / (haut - bas)) * (H - gh - gb);
    const pts = tot.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
    const graduations = [bas + marge, (mini + maxi) / 2, maxi].map((v) => `<g><line x1="${gx}" x2="${W - gd}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="hc-grille"/><text x="${gx - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${Math.round(v)} €</text></g>`).join('');
    const pas = Math.max(1, Math.ceil(n / 6));
    const dates = HIST.dates.map((d, i) => ((i % pas === 0 && n - 1 - i >= Math.max(2, pas)) || i === n - 1) ? `<text x="${X(i).toFixed(1)}" y="${H - 12}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${jour(d)}</text>` : '').join('');
    const points = tot.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3.5"/>`).join('');
    const v0 = tot[0], v1 = tot[n - 1], ev = v0 > 0 ? v1 / v0 - 1 : 0;
    const pct = (Math.round(Math.abs(ev) * 1000) / 10).toString().replace('.', ',');
    const phrase = Math.abs(ev) < 0.005 ? `Valeur stable depuis le ${jour(HIST.dates[0], true)} : ${fmtE(v1)}.` : `De ${fmtE(v0)} le ${jour(HIST.dates[0], true)} à ${fmtE(v1)} le ${jour(HIST.dates[n - 1], true)} (${ev > 0 ? 'hausse' : 'baisse'} de ${pct} %).`;
    const lignes = HIST.dates.map((d, i) => `<tr><td>${jour(d, true)}</td><td class="num">${fmtE(tot[i])}</td><td class="num">${i ? `${tot[i] - tot[i - 1] >= 0 ? '+' : '−'}${fmtE(Math.abs(tot[i] - tot[i - 1]))}` : '—'}</td></tr>`).join('');
    const total = bl.exemplaires, dir = Math.abs(ev) < 0.005 ? '' : ev > 0 ? 'hausse' : 'baisse';
    const cle = (lib, val, cls = '') => `<li class="${cls}"><span class="cle-lib">${lib}</span><b>${val}</b></li>`;
    return `<h3 id="titre-historique">Valeur de ma collection dans le temps</h3>
      <p class="hc-phrase" role="status">${phrase}</p>
      <div class="hc-grille">
        <figure class="hc-fig"><svg viewBox="0 0 ${W} ${H}" class="hc-svg" role="img" aria-label="Courbe de la valeur de la collection du ${jour(HIST.dates[0], true)} au ${jour(HIST.dates[n - 1], true)}. ${phrase}">${graduations}<polyline points="${pts}" class="hc-ligne"/>${points}${dates}</svg></figure>
        <ul class="coll-cles hc-cles" aria-label="Repères">${cle('Au ' + jour(HIST.dates[0], true), fmtE(v0))}${cle('Au ' + jour(HIST.dates[n - 1], true), fmtE(v1))}${cle('Évolution', dir ? `<span class="fleche-${dir}">${ev > 0 ? '▲ +' : '▼ −'}${pct} %</span>` : '0 %')}</ul>
      </div>
      <p class="sous hc-note">Mêmes livres, mêmes états à chaque date : seule la cote change.${suivis < total ? ` ${total - suivis} exemplaire${total - suivis > 1 ? 's' : ''} sans cote ne ${total - suivis > 1 ? 'sont' : 'est'} pas compté${total - suivis > 1 ? 's' : ''}.` : ''} Un livre qui n'avait pas encore de cote garde sa première cote connue.</p>
      <h3 id="titre-rf">Ce qui a bougé</h3>
      ${selecteurPeriode()}
      <div id="rf-bloc">${rollforwardBloc(bl)}</div>`;
  }
  function analysePane(bl) {
    const complete = estNiveau2();                                     // niveaux 2 et 3 : toutes les répartitions et plus de pièces
    const SEG_SIMPLE = ['serie', 'editeur', 'decennie'];
    const segments = complete ? SEGMENTS : SEGMENTS.filter((x) => SEG_SIMPLE.includes(x[0]));
    if (!complete && !SEG_SIMPLE.includes(CSEG)) CSEG = 'serie';
    const nPieces = complete ? 20 : 5;
    const cotes = bl.lignes.filter((x) => x.b.prix[x.c.etat] != null);
    const chers = [...cotes].sort((x, y) => y.b.prix[y.c.etat] - x.b.prix[x.c.etat]).slice(0, nPieces);
    const rang = { tres_rare: 0, rare: 1 };
    const rares = bl.lignes.filter((x) => x.b.rarete && rang[x.b.rarete.niveau] !== undefined && x.b.prix[x.c.etat] != null)
      .sort((x, y) => rang[x.b.rarete.niveau] - rang[y.b.rarete.niveau] || y.b.prix[y.c.etat] - x.b.prix[x.c.etat]).slice(0, nPieces);
    const sansInfo = bl.lignes.filter((x) => !x.b.rarete).length;
    const recent = bl.lignes.reduce((t, x) => t + (estActuel(infoPrix(x.b, x.c.etat)) ? (valeurLigne(x.b, x.c) || 0) : 0), 0);
    return `${complete ? damierComplet(bl) : ''}<h3>Répartition de la valeur</h3>
      <div class="seg-choix"><label for="coll-segment">Répartir par</label><select id="coll-segment">${segments.map(([k, nom]) => `<option value="${k}"${k === CSEG ? ' selected' : ''}>${nom}</option>`).join('')}</select></div>
      <ul class="seg-liste" id="coll-seg">${barresSegment(bl)}</ul>
      ${complete ? `<h3 id="titre-coll-histo">Où se situe la valeur de vos exemplaires</h3>
      <p class="sous" id="coll-histo-note"></p>
      <div id="coll-histo" class="histo"></div>
      <div class="legende" id="coll-histo-legende"></div>
      <details class="chiffres" id="coll-histo-chiffres"><summary>Voir les chiffres</summary><div id="coll-histo-table"></div></details>` : ''}
      <div class="coll-pieces">
        <div><h3>Les plus chères</h3>${chers.length ? `<div class="pieces">${chers.map(pieceHtml).join('')}</div>` : '<p class="sous">Aucune cote disponible pour l\'instant.</p>'}</div>
        <div><h3>Les plus rares</h3>${rares.length ? `<div class="pieces">${rares.map(pieceHtml).join('')}</div>` : '<p class="sous">Aucune de vos pièces n\'est rare ou très rare.</p>'}
          ${sansInfo ? `<p class="sous">${sansInfo} édition${sansInfo > 1 ? 's' : ''} sans information de rareté : ${sansInfo > 1 ? 'elles ne sont' : 'elle n\'est'} pas classée${sansInfo > 1 ? 's' : ''}.</p>` : ''}</div>
      </div>
      <p class="sous">${bl.total ? `${Math.round((100 * recent) / bl.total)} % de la valeur repose sur des prix récents ; le reste, sur d'anciennes archives (un ordre de grandeur).` : ''}</p>`;
  }

  /* ---------- Onglets de « Ma collection » : Mes livres, Analyse, À vendre, À trouver ---------- */
  // Pictogrammes de la barre d'onglets de la collection (décoratifs : le libellé reste lu)
  const pict = (d) => `<svg class="onglet-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONES_ONGLET = {
    livres: pict('<path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4z"/><path d="M8 17h10"/>'),
    analyse: pict('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    historique: pict('<path d="M3 17l5-6 4 3 8-9"/><path d="M15 5h5v5"/>'),
    vendre: pict('<circle cx="10" cy="12" r="7"/><path d="M10 12h12M19 9l3 3-3 3"/>'),
    trouver: pict('<circle cx="14" cy="12" r="7"/><path d="M2 12h9M8 9l3 3-3 3"/>'),
    gerer: pict('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'),
  };
  const ONGLETS_COLL = ['livres', 'analyse', 'historique', 'vendre', 'trouver', 'gerer'];
  const ALIAS_ONGLET = { livres: 'livres', analyse: 'analyse', historique: 'historique', gerer: 'gerer', vendre: 'vendre', trouver: 'trouver', 'titre-exemplaires': 'livres', 'titre-a-vendre': 'vendre', 'titre-a-trouver': 'trouver', 'titre-analyses': 'analyse', 'coll-analyse': 'analyse' };
  let CTAB = 'livres', CSEG = 'serie';
  (function lireOngletInitial() {
    const h = location.hash.replace('#', '');
    if (ALIAS_ONGLET[h]) { CTAB = ALIAS_ONGLET[h]; return; }
    try { const m = sessionStorage.getItem('cdh-coll-pane'); if (ONGLETS_COLL.includes(m)) CTAB = m; } catch (e) { /* sans stockage : « Mes livres » */ }
  })();
  function ouvrirOnglet(nom, { aller = false } = {}) {
    if (!ONGLETS_COLL.includes(nom) || !$('#onglet-coll-' + nom)) return;          // un onglet réservé aux niveau 2 n'existe pas pour les autres
    CTAB = nom;
    try { sessionStorage.setItem('cdh-coll-pane', nom); } catch (e) { /* sans effet */ }
    if ($('#collection') && /^(#(livres|analyse|vendre|trouver|titre-[a-z-]+|coll-analyse)?)?$/.test(location.hash)) history.replaceState(null, '', '#' + nom);
    ONGLETS_COLL.forEach((k) => {
      const b = $('#onglet-coll-' + k), pan = $('#pane-coll-' + k);
      if (b) { b.setAttribute('aria-selected', String(k === nom)); b.tabIndex = k === nom ? 0 : -1; }
      if (pan) pan.hidden = k !== nom;
    });
    if (aller) { const t = (nom === 'trouver' && ($('#titre-pepite-jour') || $('#titre-a-trouver'))) || $('#coll-nav'); if (t) t.scrollIntoView({ behavior: 'instant', block: 'start' }); }
  }
  // Arrivée par le menu « À trouver » : la page s'ouvre directement sur le titre de la liste, sans défiler (tant que la personne n'a pas touché à la page)
  let ancreTrouver = /^#(trouver|titre-a-trouver)$/.test(location.hash);
  ['wheel', 'touchmove', 'keydown', 'mousedown'].forEach((ev) => window.addEventListener(ev, () => { ancreTrouver = false; }, { passive: true }));
  const atterrirATrouver = () => {
    if (!ancreTrouver) return;
    const t = $('#titre-pepite-jour') || $('#titre-a-trouver');
    if (t) t.scrollIntoView({ behavior: 'instant', block: 'start' });
  };
  document.addEventListener('click', (e) => {
    const l = e.target.closest('a[href$="collection.html#trouver"]');
    if (l && $('#collection') && $('#onglet-coll-trouver')) { e.preventDefault(); ancreTrouver = false; ouvrirOnglet('trouver', { aller: true }); }          // déjà sur la collection : on ouvre l'onglet « À trouver » (son contenu est caché tant qu'un autre onglet est ouvert)
  });
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-onglet]'); if (b && $('#collection')) ouvrirOnglet(b.dataset.onglet, { aller: true }); });
  document.addEventListener('keydown', (e) => {
    const t = e.target.closest && e.target.closest('#coll-nav [role="tab"]');
    if (!t) return;
    const dispo = ONGLETS_COLL.filter((k) => $('#onglet-coll-' + k)), i = dispo.indexOf(t.dataset.onglet);
    const j = e.key === 'ArrowRight' ? (i + 1) % dispo.length : e.key === 'ArrowLeft' ? (i + dispo.length - 1) % dispo.length : e.key === 'Home' ? 0 : e.key === 'End' ? dispo.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault(); ouvrirOnglet(dispo[j]); $('#onglet-coll-' + dispo[j]).focus();
  });
  window.addEventListener('hashchange', () => { const h = location.hash.replace('#', ''); if (ALIAS_ONGLET[h] && $('#collection')) { ouvrirOnglet(ALIAS_ONGLET[h], { aller: true }); } });
  document.addEventListener('change', (e) => { if (e.target.id === 'coll-segment') { CSEG = e.target.value; $('#coll-seg').innerHTML = barresSegment(bilan()); } if (e.target.id === 'rf-periode' && RF_BL) { RFPER = e.target.value; $('#rf-bloc').innerHTML = rollforwardBloc(RF_BL); } if (e.target.id === 'rf-segment' && RF_BL) { RFSEG = e.target.value; $('#rf-tableau').innerHTML = rollforwardGraphique(RF_BL); } });
  // Cascade : toucher ou sélectionner une barre affiche son détail
  const detailBarre = (e) => { const b = e.target.closest && e.target.closest('.rf-barre'); if (b && RF_PAS[b.dataset.i]) { const d = $('#rf-detail'); if (d) d.textContent = RF_PAS[b.dataset.i].detail; } };
  document.addEventListener('click', detailBarre);
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('rf-barre')) { e.preventDefault(); detailBarre(e); } });
  // Une barre de répartition ouvre « Mes livres » filtré sur ce segment
  document.addEventListener('click', (e) => {
    const l = e.target.closest('.seg-clic'); if (!l) return;
    FC = { ...FC0, [l.dataset.seg]: l.dataset.val }; limiteColl = 30; CTAB = 'livres'; afficherCollection(); ouvrirOnglet('livres', { aller: true });
    const h = $('#titre-exemplaires'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  });

  // « Gérer ma collection » : importer, exporter, effacer. Toujours affiché, même quand la collection est vide (c'est là qu'on la retrouve).
  // Deux façons d'ajouter des livres : scanner, ou cocher ses séries pas à pas
  const tuilesAjout = () => `<div class="gerer-grille">
          <button type="button" class="gerer-tuile" data-scanner><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 9v6M10.5 9v6M14 9v6M17 9v6"/></svg><span><b>Scanner</b><small>Le code-barres de chaque livre</small></span></button>
          <button type="button" class="gerer-tuile" data-parcours><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/></svg><span><b>Pas à pas</b><small>Cocher vos séries, une par une</small></span></button>
        </div>`;
  const blocGerer = (sansAjout) => `<div class="coll-gerer"><h3>Gérer ma collection</h3>
        <div class="gerer-grille">
          ${sansAjout ? '' : `<button type="button" class="gerer-tuile" data-scanner><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 9v6M10.5 9v6M14 9v6M17 9v6"/></svg><span><b>Scanner</b><small>Le code-barres de chaque livre</small></span></button>`}
          ${sansAjout ? '' : `<button type="button" class="gerer-tuile" data-parcours><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/></svg><span><b>Pas à pas</b><small>Cocher vos séries, une par une</small></span></button>`}
          <button type="button" class="gerer-tuile" id="imp-ouvrir"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19h16"/></svg><span><b>Importer un fichier</b><small>JSON, CSV ou liste d'ISBN</small></span></button>
          <button type="button" class="gerer-tuile" data-importer-liste aria-expanded="false" aria-controls="importer"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h14v16H5z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg><span><b>Importer une liste</b><small>Coller des ISBN</small></span></button>
          <button type="button" class="gerer-tuile" data-exporter aria-expanded="false" aria-controls="exporter-choix"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21V9M7 14l5-5 5 5"/><path d="M4 5h16"/></svg><span><b>Exporter ma collection</b><small>Fichier JSON ou tableur</small></span></button>
        </div>
        ${window.Cloud && window.Cloud.lie() ? '<p class="coll-versions"><button type="button" class="bouton-lien" data-compte="versions">Retrouver une version précédente de ma collection (Google Drive)</button></p>' : ''}
        <div class="exporter-choix" id="exporter-choix" hidden><button type="button" class="bouton bouton-clair" id="exp-json">Fichier JSON</button><button type="button" class="bouton bouton-clair" id="exp-csv">Fichier CSV (tableur)</button></div>
        <div class="gerer-danger" role="group" aria-label="Danger zone"><span class="danger-texte"><b class="danger-titre">Danger zone</b>Effacer toute la collection, y compris dans votre compte. Définitif : pensez à l'exporter avant.</span><button type="button" class="bouton bouton-danger" id="coll-vider">Tout effacer</button></div>
      </div>`;
  function afficherCollection() {
    setTimeout(atterrirATrouver, 0);
    dessinerPepiteAccueil();
    rendreAjoutColl();
    chargerAnnoncesCollection();
    const bl = bilan();
    const n = bl.exemplaires, nPastille = cotesMasquees() ? 0 : n;          // sans compte, la copie gardée sur l'appareil n'est pas affichée
    ['#nb-coll', '#nb-coll-bas'].forEach((sel) => {
      $(sel).textContent = nPastille ? String(nPastille) : '';
      $(sel).setAttribute('aria-label', nPastille ? `${nPastille} exemplaire${nPastille > 1 ? 's' : ''}` : '');
    });
    if ($('#nb-coll-seg')) $('#nb-coll-seg').textContent = nPastille ? `(${nPastille})` : '';
    if ($('#seg-cherche')) {
      const nbS = Object.keys(SOUH).filter((id) => !COLL[id] && livreDe(id)).length;
      $('#seg-cherche').hidden = !nbS && !S.cherche;
      $('#nb-cherche-seg').textContent = nbS ? `(${nbS})` : '';
    }
    if ($('#seg-vendre')) {
      const nbV = Object.keys(COLL).filter((id) => COLL[id].vendre && livreDe(id)).reduce((t, id) => t + (COLL[id].qte || 1), 0);
      $('#seg-vendre').hidden = !nbV && !S.avendre && !Object.keys(COLL).length;      // visible dès qu'on possède un livre : on peut y arriver sans rien y avoir mis
      $('#nb-vendre-seg').textContent = nbV ? `(${nbV})` : '';
    }
    if ($('#hero-coll')) {              // accueil : la carte « Ma collection » a trois états (visiteur, connecté sans livre, avec collection)
      const visiteurAccueil = sansCompte();
      const cha = $('#hero-chapeau');
      if (cha) cha.textContent = visiteurAccueil ? 'Retrouvez la cote de chaque édition des livres-jeux.' : n ? 'Votre collection est une aventure. Complétez-la.' : 'Votre collection est une aventure. Commencez-la.';
      let corps;
      if (visiteurAccueil) {
        corps = `<p class="gros">Gardez la trace de vos livres</p>
          <p class="texte">Avec un compte Google, gratuit :</p>
          <ul class="avantages"><li>Prix estimés</li><li>Scan des <span class="nowrap">codes-barres</span></li><li>Valeur de la collection</li><li>Doubles à vendre</li><li>Livres à trouver</li><li>Sur tous vos appareils</li></ul>
          <p class="actions"><button type="button" class="bouton" data-compte="connecter">Se connecter avec Google</button><a class="bouton bouton-clair voir-livres" href="etagere.html">Voir tous les livres</a></p>`;
      } else if (!n) {
        corps = `<p class="gros">Elle est encore vide</p>
          <p class="texte">Ajoutez vos livres, le guide calcule la valeur pour vous.</p>
          <p class="actions"><a class="bouton" href="collection.html#scanner">Scanner</a><a class="bouton bouton-clair voir-livres" href="etagere.html">Voir tous les livres</a></p>`;
      } else {
        const couvs = Object.keys(COLL).map((id) => livreDe(id)).filter((b) => b && b.couverture).sort((x, y) => (valeurLigne(y, COLL[y.id]) || 0) - (valeurLigne(x, COLL[x.id]) || 0)).slice(0, 4);
        const rangee = couvs.length ? `<div class="couvs-av" aria-hidden="true">${couvs.map((b) => `<img src="${esc(b.couverture)}" alt="" width="120" height="180" loading="lazy">`).join('')}</div>` : '';
        const pct = Math.max(2, Math.round(100 * bl.lignes.length / (META.nb_versions || 1)));
        corps = `<dl class="feuille-av"><div><dt>Valeur estimée</dt><dd>${bl.total > 0 ? fmtE(bl.total) + flecheValeur(bl) : 'à venir'}</dd></div><div><dt>Livre${n > 1 ? 's' : ''}</dt><dd>${n}</dd></div><div><dt>Titre${bl.titres > 1 ? 's' : ''}</dt><dd>${bl.titres}</dd></div></dl>${rangee}${niveau2Connu() ? damierDiscret(bl) : ''}
          <div class="coll-prog"><div class="prog-barre" role="img" aria-label="${bl.lignes.length} éditions sur ${META.nb_versions}"><i style="width:${pct}%"></i></div><span>${bl.lignes.length} édition${bl.lignes.length > 1 ? 's' : ''} sur ${META.nb_versions}</span></div>
          <p class="actions"><a class="bouton" href="collection.html" id="hc-voir">Voir ma collection</a><a class="bouton bouton-clair voir-livres" href="etagere.html">Voir tous les livres</a></p>`;
      }
      $('#hc-corps').innerHTML = corps;
      $('#hc-sous').hidden = visiteurAccueil || !n;
    }
    if (!$('#collection')) return;      // l'accueil n'affiche que les pastilles ; la section est sur la page collection
    const visiteur = sansCompte();       // compte demandé et pas connecté : écran d'invitation à la place de l'outil
    if ($('.ajout-coll')) $('.ajout-coll').hidden = visiteur;           // sans compte, la carte d'invitation ci-dessous dit tout : pas de second appel à se connecter
    ['#importer', '#coll-prive', '#coll-compte'].forEach((s) => { if ($(s)) $(s).hidden = visiteur; });
    $('#coll-compte').textContent = n ? `${n} livre${n > 1 ? 's' : ''} · ${bl.titres} titre${bl.titres > 1 ? 's' : ''}` : 'vide pour l\'instant';
    const comptePrevu = !!window.Compte && window.Compte.actif();
    $('#coll-prive').innerHTML = (stockageOk
      ? (comptePrevu
        ? 'Votre collection est sauvegardée dans l\'espace réservé de votre Google Drive, que seul ce site peut ouvrir ; une copie reste sur cet appareil. Exportez-la quand vous voulez : le fichier vous appartient.'
        : 'Votre collection reste dans ce navigateur, sur cet appareil : rien n\'est envoyé et aucun compte n\'est nécessaire. Exportez-la pour la sauvegarder, ou créez un lien de transfert pour la retrouver sur un autre appareil.')
      : '<strong>Le stockage local est indisponible</strong> (navigation privée ?) : votre collection sera perdue à la fermeture. Exportez-la pour la conserver.');
    const zone = $('#coll-corps');
    if (visiteur) {
      zone.innerHTML = `<div class="coll-invite">
        ${n ? `<p class="coll-reprise" role="status">Vous avez déjà <strong>${bl.titres} livre${bl.titres > 1 ? 's' : ''}</strong> sur cet appareil. Ils seront repris dans votre compte à la connexion.</p>` : ''}
        <h3>Gardez votre collection, où que vous soyez</h3>
        <ul class="coll-avantages">
          <li><b>Sauvegardée</b><span>Vos exemplaires sont enregistrés dans votre Google Drive, pas chez nous.</span></li>
          <li><b>Scannée</b><span>Scannez le code-barres des livres pour les ajouter à votre collection.</span></li>
          <li><b>Estimée</b><span>Sa valeur suit les cotes, livre par livre.</span></li>
          <li><b>Partout</b><span>Retrouvée sur tous vos appareils, sans rien recopier.</span></li>
        </ul>
        <p><button type="button" class="bouton" data-compte="connecter">Continuer avec Google</button></p>
        <p class="sous">Nous ne voyons ni votre courriel ni vos autres fichiers. Votre collection est stockée chez vous, dans votre Google Drive, et vous pouvez la supprimer à tout moment.</p>
        <p class="sous"><a href="etagere.html">Continuer sans compte : consulter l'étagère</a></p></div>`;
      return;
    }
    if (!n) {
      const imp00 = $('#importer');                       // le panneau d'import est remis à l'abri avant de redessiner
      if (imp00 && zone.contains(imp00)) $('#collection').insertBefore(imp00, $('#coll-prive'));
      zone.innerHTML = `<div class="coll-vide"><p>Deux façons d'ajouter vos livres :</p>${tuilesAjout()}</div>${htmlPepiteJour()}${htmlATrouver()}${blocGerer(true)}`;
      const imp2 = $('#importer'), dang2 = $('.gerer-danger');
      if (imp2 && dang2) dang2.before(imp2);
      return;
    }
    const lst = listeExemplaires(bl);
    const plusChere = bl.lignes.map(({ b, c }) => ({ b, v: b.prix[c.etat] })).filter((x) => x.v != null).sort((x, y) => y.v - x.v)[0];
    const aVendre = bl.lignes.filter((x) => x.c.vendre), exV = aVendre.reduce((t, x) => t + x.c.qte, 0), valVendre = aVendre.reduce((t, x) => t + (valeurLigne(x.b, x.c) || 0), 0);
    const nbTrouver = Object.keys(SOUH).filter((id) => !COLL[id] && livreDe(id)).length;
    const cases = [
      ['Valeur estimée', bl.total > 0 ? fmtE(bl.total) + flecheValeur(bl) : 'à venir', aVendre.length ? `dont ${fmtE(valVendre)} à vendre` : '', 'cle-valeur'],
      ['Livres', String(bl.exemplaires), exV ? `dont ${exV} à vendre` : '', ''],
      ['Plus chère', fmtE(plusChere ? plusChere.v : 0), plusChere ? plusChere.b.titre : '', ''],
      ['Médiane', fmtE(medianeEx(bl)), 'd\'un exemplaire', ''],
      ['Plancher', fmtE(bl.bas), 'tout en convenable', ''],
      ['Plafond', fmtE(bl.haut), 'tout en très bon état', '']];
    if (CTAB === 'historique' && !estNiveau2()) CTAB = 'livres';           // l'historique est réservé aux niveau 2 et aux niveau 3
    const onglets = [['livres', 'Mes livres', bl.exemplaires], ['analyse', 'Analyse', null], ...(estNiveau2() ? [['historique', 'Mouvements', null]] : []), ['vendre', 'À vendre', exV], ['trouver', 'À trouver', nbTrouver], ['gerer', 'Gérer', null]];
    const vide = (t) => `<p class="coll-vide-onglet">${t}</p>`;
    const imp0 = $('#importer');                         // le panneau d'import vit dans « Gérer ma collection » : on le remet à l'abri avant de redessiner
    if (imp0 && zone.contains(imp0)) $('#collection').insertBefore(imp0, $('#coll-prive'));
    zone.innerHTML = `
      <ul class="coll-cles" id="coll-cles" aria-label="Chiffres clés de la collection">${cases.map(([l, v, d, c]) => `<li class="${c}"><span class="cle-lib">${l}</span><b>${v}</b>${d ? `<small>${d}</small>` : ''}</li>`).join('')}</ul>
      <p class="trois">${esc(texteEstimation(bl))}</p>
      ${bl.sansCote ? `<p class="sans-cote">${bl.sansCote} exemplaire${bl.sansCote > 1 ? 's' : ''} sans cote pour l'état choisi : non compté${bl.sansCote > 1 ? 's' : ''} dans le total.</p>` : ''}
      <div class="coll-nav" id="coll-nav" role="tablist" aria-label="Sections de ma collection">${onglets.map(([k, nom, nb]) =>
        `<button type="button" role="tab" id="onglet-coll-${k}" aria-controls="pane-coll-${k}" aria-selected="${k === CTAB}" tabindex="${k === CTAB ? 0 : -1}" data-onglet="${k}">${ICONES_ONGLET[k] || ''}<span class="onglet-nom">${nom}</span>${nb == null ? '' : ` <span class="coll-nb" aria-label="${nb} livre${nb > 1 ? 's' : ''}">(${nb})</span>`}</button>`).join('')}</div>
      <div class="coll-pane" id="pane-coll-livres" role="tabpanel" aria-labelledby="onglet-coll-livres"${CTAB === 'livres' ? '' : ' hidden'}>
        <h3 id="titre-exemplaires" class="sr-only">Mes livres</h3>
        ${barreFiltres(bl)}
        <div class="coll-tete-liste"><p class="coll-filtre-compte" id="coll-filtre-compte" role="status" aria-live="polite">${texteFiltre(lst, bl)}</p>${choixVueColl()}</div>
        <div id="coll-lignes">${lst.html}</div>
        <div id="coll-plus-zone">${boutonPlus(lst.reste)}</div>
      </div>
      <div class="coll-pane" id="pane-coll-analyse" role="tabpanel" aria-labelledby="onglet-coll-analyse"${CTAB === 'analyse' ? '' : ' hidden'}>${analysePane(bl)}</div>
      ${estNiveau2() ? `<div class="coll-pane" id="pane-coll-historique" role="tabpanel" aria-labelledby="onglet-coll-historique"${CTAB === 'historique' ? '' : ' hidden'}>${historiquePane(bl)}</div>` : ''}
      <div class="coll-pane" id="pane-coll-vendre" role="tabpanel" aria-labelledby="onglet-coll-vendre"${CTAB === 'vendre' ? '' : ' hidden'}>${htmlAVendre(bl) || vide('Aucun livre à vendre pour l\'instant. Dans « Mes livres », touchez « À vendre » sous un exemplaire pour le placer ici.')}</div>
      <div class="coll-pane" id="pane-coll-trouver" role="tabpanel" aria-labelledby="onglet-coll-trouver"${CTAB === 'trouver' ? '' : ' hidden'}>${htmlPepiteJour()}${htmlATrouver() || vide('Aucun livre à trouver pour l\'instant. Sur l\'étagère, touchez « À trouver » sous une jaquette pour l\'ajouter ici.')}</div>
      <div class="coll-pane" id="pane-coll-gerer" role="tabpanel" aria-labelledby="onglet-coll-gerer"${CTAB === 'gerer' ? '' : ' hidden'}>${blocGerer()}</div>`;
    const imp1 = $('#importer'), dang = $('.gerer-danger');
    if (imp1 && dang) dang.before(imp1);
    afficherHistoColl(bl);
    brancherFiltresColl();
    const nbPep = estNiveau2() && OFFRE ? nbLivresAPepite() : 0, ot = $('#onglet-coll-trouver');
    if (ot && nbPep) ot.insertAdjacentHTML('beforeend', ` <b class="nb-pep" aria-label="${nbPep} avec une pépite">★${nbPep}</b>`);
  }
  let limiteColl = 30;

  function initPageCollection() {
    brancherCollection();
    $('#fiche').addEventListener('click', (e) => { if (e.target === $('#fiche')) $('#fiche').close(); });
    let attente;
    // Seule une variation de largeur redessine : l'ouverture du clavier virtuel ne change que la hauteur et ferait perdre le champ en cours de saisie
    let largeurVue = innerWidth;
    window.addEventListener('resize', () => { if (innerWidth === largeurVue) return; largeurVue = innerWidth; clearTimeout(attente); attente = setTimeout(afficher, 150); });
    afficher();
    recevoirLien();
    if (new URLSearchParams(location.search).has('inventaire')) {
      history.replaceState(null, '', location.pathname + location.hash);
      ouvrirParcours();
    }
  }

  function brancherCollection() {
    // actions de la carte (déléguées : la carte est redessinée à chaque changement)
    $('#collection').addEventListener('change', (e) => {
      const id = e.target.dataset.etat || e.target.dataset.qte || e.target.dataset.prix;
      if (!id || !COLL[id]) return;
      if (!garde()) { afficher(); return; }
      if (e.target.dataset.prix !== undefined) { const pp = lirePrix(e.target.value); if (pp == null) delete COLL[id].prix; else COLL[id].prix = pp; }
      if (e.target.dataset.etat) COLL[id].etat = e.target.value;
      if (e.target.dataset.qte) COLL[id].qte = Math.min(99, Math.max(1, parseInt(e.target.value, 10) || 1));
      sauverColl(); afficher();
    });
    $('#collection').addEventListener('click', (e) => {
      const t = e.target;
      const bEtat = t.closest('[data-ex-etat]'), bQte = t.closest('[data-ex-qte]');
      if (bEtat || bQte) {                                  // état (C, BE, TBE) et nombre d'exemplaires d'une ligne de la liste
        const id = (bEtat || bQte).dataset.exEtat || (bEtat || bQte).dataset.exQte;
        if (!COLL[id] || !garde()) return;
        if (bEtat) COLL[id].etat = bEtat.dataset.e;
        else COLL[id].qte = Math.min(99, Math.max(1, COLL[id].qte + (+bQte.dataset.delta)));
        sauverColl(); afficher();
        return;
      }
      const bVue = t.closest('[data-coll-vue]');
      if (bVue) {
        vueColl = bVue.dataset.collVue;
        try { localStorage.setItem(CLE_VUE_COLL, vueColl); } catch (er) { /* tant pis */ }
        document.querySelectorAll('[data-coll-vue]').forEach((x) => x.setAttribute('aria-pressed', String(x === bVue)));
        majListe();
        return;
      }
      const tImp = t.closest('[data-importer-liste]'), tExp = t.closest('[data-exporter]');
      if (tImp || tExp) {                                 // « Gérer ma collection » : les deux tuiles qui déplient un bloc
        const cible = tImp ? $('#importer') : $('#exporter-choix'), ouvert = tImp ? !cible.open : cible.hidden;
        if (tImp) { cible.open = ouvert; if (ouvert) cible.scrollIntoView({ behavior: 'smooth', block: 'center' }); } else cible.hidden = !ouvert;
        (tImp || tExp).setAttribute('aria-expanded', String(ouvert));
        return;
      }
      const bVendre = t.closest('[data-ex-vendre]');
      if (bVendre || t.dataset.vendreGarder || t.dataset.vendu) {   // liste « à vendre » : marquer, garder, ou retirer une fois vendu
        const id = bVendre ? bVendre.dataset.exVendre : (t.dataset.vendreGarder || t.dataset.vendu);
        if (!COLL[id] || !garde()) return;
        if (t.dataset.vendu) {
          const ancien = COLL[id], b = livreDe(id);
          const reste = (ancien.qte || 1) - 1;                 // un clic, un exemplaire vendu
          if (reste > 0) COLL[id] = { ...ancien, qte: reste }; else delete COLL[id];
          const suite = reste > 0 ? `il vous en reste ${reste}` : 'retiré de votre collection';
          sauverColl(); afficher(); annonce(reste > 0 ? `Un exemplaire vendu : ${suite}.` : `Livre vendu : ${suite}.`);
          annulerRetrait(b, id, ancien, reste > 0 ? `: 1 vendu, il en reste ${reste}` : `vendu, ${suite}`);
        } else {
          const mettre = bVendre ? !COLL[id].vendre : false;
          if (mettre) COLL[id].vendre = true; else delete COLL[id].vendre;
          sauverColl(); afficher(); annonce(mettre ? 'Livre ajouté à votre liste à vendre.' : 'Livre retiré de votre liste à vendre.');
        }
        return;
      }
      if ((t.dataset.retirer || t.id === 'coll-vider') && !garde()) return;
      if (t.dataset.souhaitRetirer) { if (!garde()) return; delete SOUH[t.dataset.souhaitRetirer]; sauverColl(); afficher(); annonce('Livre retiré de votre liste à trouver.'); }
      else if (t.dataset.retirer) {
        const id = t.dataset.retirer, ancien = COLL[id], b = livreDe(id);
        delete COLL[id]; sauverColl(); afficher(); annonce('Exemplaire retiré de votre collection.');
        annulerRetrait(b, id, ancien);
      }
      else if (t.closest('#imp-ouvrir')) { if (garde()) { $('#importer').open = true; $('#importer').hidden = false; $('#imp-fichier').click(); } }
      else if (t.closest('#exp-json')) exporter('json');
      else if (t.closest('#exp-csv')) exporter('csv');
      else if (t.id === 'coll-plus') { limiteColl += 30; afficherCollection(); }
      else if (t.id === 'coll-vider') {
        if (window.confirm(dansCompte() ? 'Effacer toute votre collection, y compris dans votre compte Google ? Pensez à l\'exporter avant : cette action est définitive.' : 'Effacer toute votre collection de ce navigateur ? Pensez à l\'exporter avant : cette action est définitive.')) {
          COLL = {}; sauverColl(); afficher(); annonce('Collection effacée.');
        }
      }
    });
    brancherParcours();                 // l'inventaire guidé est ouvert depuis la page collection
    $('#imp-go').addEventListener('click', () => importerTexte($('#imp-texte').value));
    $('#imp-fichier').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      $('#importer').open = true;
      try { importerTexte(await f.text()); } catch (err) { statut('Ce fichier n\'a pas pu être lu.', true); }
      e.target.value = '';
      $('#imp-statut').scrollIntoView({ block: 'center' });
    });
  }

  function telecharger(nom, contenu, type) {
    const url = URL.createObjectURL(new Blob([contenu], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = nom; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function exporter(format) {
    const bl = bilan();
    const jour = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      telecharger(`ma-collection-${jour}.json`, JSON.stringify({
        application: 'La Cote du Héros', version: 1, exporte_le: jour,
        avertissement: prixAnciens()
          ? 'Estimation fondée sur des cotes d\'archives (ancien relevé) : un ordre de grandeur, pas un prix de vente.'
          : 'Estimation mêlant prix actuels (annonces, ventes) et cotes d\'archives : un ordre de grandeur, pas un prix de vente.',
        estimation: { total: Math.round(bl.total * 100) / 100, exemplaires: bl.exemplaires, titres: bl.titres },
        exemplaires: bl.lignes.map(({ b, c }) => ({ isbn13: b.isbn13 || b.id, titre: b.titre, edition: b.version, serie: b.serie, numero: b.numero, etat: c.etat, quantite: c.qte, a_vendre: !!c.vendre, prix_unitaire_estime: b.prix[c.etat], prix_paye: c.prix ?? null, lot: c.lot ?? null })),
      }, null, 2), 'application/json');
    } else {
      const q = (t) => `"${String(t ?? '').replace(/"/g, '""')}"`;
      const lignes = [['isbn13', 'titre', 'edition', 'serie', 'numero', 'etat', 'quantite', 'prix_unitaire_estime', 'valeur_estimee', 'prix_paye', 'a_vendre'].join(';')]
        .concat(bl.lignes.map(({ b, c }) => [q(b.isbn13 || b.id), q(b.titre), b.version, q(b.serie), q(b.numero), c.etat, c.qte,
          b.prix[c.etat] == null ? '' : String(b.prix[c.etat]).replace('.', ','), valeurLigne(b, c) == null ? '' : valeurLigne(b, c).toFixed(2).replace('.', ','), prixSaisi(c.prix), c.vendre ? 'oui' : ''].join(';')));
      telecharger(`ma-collection-${jour}.csv`, '﻿' + lignes.join('\r\n'), 'text/csv;charset=utf-8');
    }
    annonce('Export prêt : le fichier a été téléchargé.');
  }

  // ISBN : conversion et validation
  const chiffres = (t) => String(t).replace(/[^0-9Xx]/g, '').toUpperCase();
  function versIsbn13(t) {
    const d = chiffres(t);
    if (d.length === 13 && /^\d{13}$/.test(d)) return d;
    if (d.length === 10 && /^\d{9}[\dX]$/.test(d)) {
      const c = '978' + d.slice(0, 9);
      const k = (10 - (c.split('').reduce((s2, x, i) => s2 + (+x) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
      return c + k;
    }
    return null;
  }
  const etatDepuis = (t) => {
    const n = norm(t).replace(/[^a-z]/g, '');
    if (['convenable', 'conv', 'correct', 'moyen', 'ec'].includes(n)) return 'convenable';
    if (['bon', 'bonetat', 'be'].includes(n)) return 'bon';
    if (['tbe', 'tresbon', 'tresbonetat', 'neuf', 'excellent'].includes(n)) return 'tres_bon';
    return null;
  };
  function statut(t, erreur) { const el = $('#imp-statut'); el.textContent = t; el.classList.toggle('erreur', !!erreur); }

  function importer(texte) {
    const entrees = []; // { isbn13, etat, qte }
    const brut = String(texte || '').trim();
    if (!brut) return { erreur: 'Rien à importer : la liste est vide.' };
    try {
      if (brut.startsWith('{') || brut.startsWith('[')) {
        const j = JSON.parse(brut);
        const v = Array.isArray(j) ? 0 : Number(j.version ?? 1);
        if (v > FORMAT_FICHIER) return { erreur: `Ce fichier a été créé avec une version plus récente du site (format ${v}). Actualisez la page, puis recommencez.` };
        // formats 0 (simple liste) et 1 : même lecture. Un futur format 2 ajoutera ici sa conversion vers cette forme.
        const liste = Array.isArray(j) ? j : (Array.isArray(j.exemplaires) ? j.exemplaires : []);
        liste.forEach((x) => {
          if (typeof x === 'string') entrees.push({ cle: x });
          else if (x && typeof x === 'object') entrees.push({ cle: x.isbn13 || x.isbn || x.id || '?', etat: etatDepuis(x.etat || ''), qte: parseInt(x.quantite ?? x.qte, 10) || 1, prix: lirePrix(x.prix_paye), vendre: x.a_vendre === true, lot: typeof x.lot === 'string' ? x.lot.slice(0, 20) : null });
        });
        if (!entrees.length) return { erreur: 'Ce fichier ne contient aucun livre exploitable.' };
      }
    } catch (e) { return { erreur: 'Le JSON est illisible.' }; }
    if (!entrees.length) {
      // CSV issu de l'export du site : lecture par colonnes (les titres peuvent contenir « ; »)
      const coupe = (l) => { const o = []; let t = '', g = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (g) { if (ch === '"' && l[i + 1] === '"') { t += '"'; i++; } else if (ch === '"') g = false; else t += ch; } else if (ch === '"') g = true; else if (ch === ';') { o.push(t); t = ''; } else t += ch; } o.push(t); return o; };
      const brutes = brut.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
      const tete = coupe(brutes[0] || '').map((x) => x.trim().toLowerCase());
      if (tete.includes('isbn13') && tete.includes('quantite')) {
        const col = (n) => tete.indexOf(n);
        brutes.slice(1).forEach((l) => {
          const v = coupe(l);
          entrees.push({ cle: v[col('isbn13')], etat: etatDepuis(v[col('etat')] || ''), qte: parseInt(v[col('quantite')], 10) || 1, prix: col('prix_paye') >= 0 ? lirePrix(v[col('prix_paye')]) : null, vendre: col('a_vendre') >= 0 && /^(oui|1|true)$/i.test((v[col('a_vendre')] || '').trim()) });
        });
      }
    }
    if (!entrees.length) {
      brut.split(/\r?\n/).forEach((ligne, i) => {
        if (!ligne.trim() || (i === 0 && /isbn/i.test(ligne) && /;|,|\t/.test(ligne))) return;
        let cle = null, etat = null, qte = null;
        ligne.split(/[;,\t]+|\s+/).map((x) => x.replace(/^"|"$/g, '')).filter(Boolean).forEach((tok) => {
          if (!cle && versIsbn13(tok)) { cle = tok; return; }
          const e2 = etatDepuis(tok);
          if (e2 && !etat) { etat = e2; return; }
          if (/^x?\d{1,2}$/i.test(tok) && qte == null) qte = parseInt(tok.replace(/x/i, ''), 10);
        });
        if (cle) entrees.push({ cle, etat, qte });
        else if (ligne.trim()) entrees.push({ cle: ligne.trim().slice(0, 40), inconnu: true });
      });
    }
    return appliquerEntrees(entrees, false);
  }
  function appliquerEntrees(entrees, remplacer) {
    if (!garde(() => appliquerEntrees(entrees, remplacer))) return;
    if (remplacer) COLL = {};
    let ajoutes = 0, maj = 0; const inconnus = [];
    entrees.forEach((en) => {
      const isbn = en.inconnu ? null : versIsbn13(en.cle);
      const b = isbn ? DATA.find((x) => x.isbn13 === isbn) : DATA.find((x) => x.id === en.cle);
      if (!b) { inconnus.push(en.cle); return; }
      const avant = COLL[b.id];
      COLL[b.id] = { etat: en.etat || (avant && avant.etat) || S.h, qte: Math.min(99, Math.max(1, en.qte || (avant && avant.qte) || 1)), ...(en.vendre ? { vendre: true } : gv(avant)) };
      const pp = en.prix != null ? en.prix : (avant && avant.prix != null ? avant.prix : null);
      if (pp != null) COLL[b.id].prix = pp;
      const lotId = en.lot || (avant && avant.lot);
      if (lotId) COLL[b.id].lot = lotId;
      if (avant) maj += 1; else ajoutes += 1;
    });
    sauverColl(); afficher();
    return { ajoutes, maj, inconnus };
  }

  /* ---------- Lien de transfert : la collection est dans l'adresse, après le « # » (jamais envoyée à un serveur) ---------- */
  const DEPUIS_LETTRE = { c: 'convenable', b: 'bon', t: 'tres_bon' };
  const versB64 = (octets) => btoa(String.fromCharCode(...octets)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const depuisB64 = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  async function fluxOctets(octets, Classe, mode) {
    const f = new Blob([octets]).stream().pipeThrough(new Classe(mode));
    return new Uint8Array(await new Response(f).arrayBuffer());
  }
  async function lireCode(code) {
    const m = /^(\d+)(z?)\.([A-Za-z0-9_-]*)$/.exec(code || '');
    if (!m) return { erreur: 'Ce lien de transfert est incomplet ou abîmé.' };
    if (+m[1] > FORMAT_FICHIER) return { erreur: 'Ce lien a été créé avec une version plus récente du site. Actualisez la page, puis rouvrez-le.' };
    try {
      let octets = depuisB64(m[3]);
      if (m[2]) octets = await fluxOctets(octets, DecompressionStream, 'deflate-raw');
      const entrees = [];
      new TextDecoder().decode(octets).split(',').filter(Boolean).forEach((part) => {
        const x = /^(.+?)([cbt])(\d{0,2})(?:@(\d+(?:\.\d{1,2})?))?$/.exec(part);
        if (x) entrees.push({ cle: x[1], etat: DEPUIS_LETTRE[x[2]], qte: parseInt(x[3], 10) || 1, prix: lirePrix(x[4]) });
      });
      return { entrees };
    } catch (e) { return { erreur: 'Ce lien de transfert est incomplet ou abîmé.' }; }
  }
  async function recevoirLien() {
    const code = new URLSearchParams(location.hash.slice(1)).get('c');
    if (code == null) return;
    history.replaceState(null, '', location.pathname + location.search);   // l'adresse ne garde pas la collection
    const r = await lireCode(code);
    const bloc = document.createElement('div');
    bloc.className = 'lien-recu'; bloc.setAttribute('role', 'region'); bloc.setAttribute('aria-label', 'Collection reçue par lien');
    $('#collection').before(bloc);
    if (r.erreur || !r.entrees.length) { bloc.innerHTML = `<p class="erreur">${esc(r.erreur || 'Ce lien ne contient aucun livre.')}</p><button type="button" class="bouton bouton-clair" data-lien="ignorer">Fermer</button>`; }
    else {
      const n = r.entrees.reduce((t, e2) => t + (e2.qte || 1), 0);
      const vide = !Object.keys(COLL).length;
      bloc.innerHTML = `<p><strong>Une collection vous a été transmise :</strong> ${r.entrees.length} titre${r.entrees.length > 1 ? 's' : ''}, ${n} exemplaire${n > 1 ? 's' : ''}. Rien n'est enregistré tant que vous n'avez pas choisi.</p>
        <div class="coll-actions"><button type="button" class="bouton" data-lien="ajouter">${vide ? 'Charger cette collection' : 'Ajouter à ma collection'}</button>
        ${vide ? '' : '<button type="button" class="bouton bouton-clair" data-lien="remplacer">Remplacer ma collection</button>'}
        <button type="button" class="bouton bouton-clair" data-lien="ignorer">Ignorer</button></div>`;
    }
    bloc.addEventListener('click', (e) => {
      const a = e.target.dataset.lien;
      if (!a) return;
      if (a === 'remplacer' && !window.confirm('Remplacer toute votre collection actuelle par celle de ce lien ? Pensez à l\'exporter avant.')) return;
      if (a !== 'ignorer' && r.entrees) {
        const res = appliquerEntrees(r.entrees, a === 'remplacer');
        annonce(resumeImport(res));
      }
      bloc.remove();
    });
  }
  function resumeImport(r) {
    const morceaux = [`${r.ajoutes} ajouté${r.ajoutes > 1 ? 's' : ''}`];
    if (r.maj) morceaux.push(`${r.maj} mis à jour`);
    if (r.inconnus.length) morceaux.push(`${r.inconnus.length} non reconnu${r.inconnus.length > 1 ? 's' : ''} (${r.inconnus.slice(0, 4).join(', ')}${r.inconnus.length > 4 ? '…' : ''})`);
    return morceaux.join(' · ') + '.';
  }
  function importerTexte(texte) {
    const r = importer(texte);
    if (r.erreur) { statut(r.erreur, true); return; }
    statut(resumeImport(r), !r.ajoutes && !r.maj);
    if (r.ajoutes || r.maj) $('#imp-texte').value = '';
  }

  // Fiche : bloc « dans ma collection »
  // Collection depuis la fiche : les trois états sont posés sur la jaquette ; en dessous, « À trouver » (ou « À vendre », la quantité et la valeur)
  function collEtats(b) {
    if (sansCompte()) return '';
    const c = COLL[b.id];
    return `<div class="ex-etats" role="group" aria-label="Ajouter à ma collection : état de mon exemplaire">${ETATS.map((x) => `<button type="button" data-fe="${x.k}" aria-pressed="${!!c && c.etat === x.k}" title="${x.long}" aria-label="${x.long}${c && c.etat === x.k ? ' : retirer de ma collection' : ''}">${ABREGE[x.k]}</button>`).join('')}</div>`;
  }
  function collSous(b) {
    if (sansCompte()) return '<button type="button" class="fiche-marque" data-compte="connecter">Ajouter à ma collection</button>';
    const c = COLL[b.id];
    if (!c) return `<button type="button" class="fiche-marque trouver${SOUH[b.id] ? ' actif' : ''}" data-fe-trouver aria-pressed="${!!SOUH[b.id]}">À trouver</button>`;
    return `<div class="coll-ligne"><label class="fiche-qte">Exemplaires <input type="number" id="c-qte" min="1" max="99" value="${c.qte}"></label></div>
      <button type="button" class="fiche-marque vendre${c.vendre ? ' actif' : ''}" data-fe-vendre aria-pressed="${!!c.vendre}">À vendre</button>`;
  }
  function brancherFicheCollection(b) {
    const zone = $('.fiche-couv');
    if (!zone || !zone.querySelector('[data-fe]')) return;           // visiteur sans compte : seulement l'invitation à se connecter
    let enCours = false;
    const rafraichir = () => {                                       // seules les deux zones changent : la jaquette reste en place
      if (enCours) return;                                           // le retrait d'un champ actif déclenche un « change » : on l'ignore
      enCours = true;
      $('#coll-sur').innerHTML = collEtats(b); $('#coll-sous').innerHTML = collSous(b); afficher();
      enCours = false;
    };
    zone.addEventListener('click', (e) => {
      const et = e.target.closest('[data-fe]');
      if (et) { basculerPossede(b.id, et.dataset.fe); rafraichir(); return; }
      if (e.target.closest('[data-fe-vendre]')) { basculerVendre(b.id); rafraichir(); return; }
      if (e.target.closest('[data-fe-trouver]')) { basculerSouhait(b.id); rafraichir(); }
    });
    zone.addEventListener('change', (e) => {
      if (e.target.id !== 'c-qte' || !COLL[b.id] || enCours) return;
      COLL[b.id].qte = Math.min(99, Math.max(1, parseInt(e.target.value, 10) || 1)); sauverColl(); rafraichir();
    });
  }


  /* ---------- Lot acheté : plusieurs livres pour un seul prix, réparti d'après les cotes ---------- */
  const LOT = { lignes: [], total: '' };
  // Répartit le total payé (livraison comprise) sur les lignes non corrigées à la main, au prorata de la cote de chaque ligne.
  // Ce ne sont pas des prix réels livre par livre : c'est une répartition, et le site le dit.
  function repartirLot() {
    const base = lirePrix(LOT.total) || 0;
    const fixes = LOT.lignes.filter((l) => l.manuel && l.prix != null);
    const libres = LOT.lignes.filter((l) => !(l.manuel && l.prix != null));
    if (!(base > 0)) { libres.forEach((l) => { l.prix = null; }); return; }
    if (!libres.length) return;
    const poids = libres.map((l) => { const b = livreDe(l.id), c = b && b.prix[l.etat]; return { l, w: c ? c * l.qte : null }; });
    const connus = poids.filter((x) => x.w != null);
    const moyenne = connus.length ? connus.reduce((t, x) => t + x.w, 0) / connus.length : 1;
    poids.forEach((x) => { if (x.w == null) x.w = moyenne; });
    const somme = poids.reduce((t, x) => t + x.w, 0);
    const cible = Math.max(base - fixes.reduce((t, l) => t + l.prix * l.qte, 0), 0);
    let attribue = 0;
    poids.forEach((x, i) => {
      const ligne = i === poids.length - 1 ? Math.max(cible - attribue, 0) : Math.round((cible * x.w / somme) * 100) / 100;
      attribue += ligne;
      x.l.prix = Math.max(0.01, Math.round((ligne / x.l.qte) * 100) / 100);
    });
  }
  const sommeLot = () => LOT.lignes.reduce((t, l) => t + (l.prix || 0) * l.qte, 0);

  function ouvrirLot() {
    if (!garde(ouvrirLot)) return;
    let dlg = $('#lot');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'lot'; dlg.className = 'lot'; dlg.setAttribute('aria-labelledby', 'lot-titre');
      dlg.innerHTML = `<div class="lot-cadre">
        <div class="parcours-tete"><h2 id="lot-titre">Ajouter un lot acheté</h2><button type="button" class="bouton bouton-clair" id="lot-fermer">Fermer</button></div>
        <p class="sous">Vous avez acheté plusieurs livres pour un seul prix, par exemple sur un site de vente en ligne ? Choisissez-les, indiquez le prix total : le site répartit ce prix d'après les cotes. Vous pouvez corriger chaque prix.</p>
        <div class="champ"><label for="lot-q">Chercher un livre (titre, auteur ou ISBN)</label><input type="search" id="lot-q" autocomplete="off" placeholder="Par exemple : niveau2, Dever, 978…"></div>
        <ul class="lot-res" id="lot-res" aria-live="polite"></ul>
        <h3 id="lot-h">Dans le lot</h3>
        <div id="lot-lignes"></div>
        <div class="lot-prix">
          <div class="champ"><label for="lot-total">Prix total payé, livraison comprise (€)</label><input type="text" id="lot-total" inputmode="decimal" autocomplete="off" placeholder="par exemple 45"></div>
        </div>
        <p class="statut" id="lot-verif" role="status" aria-live="polite"></p>
        <p class="sous">Les prix du lot sont une répartition d'après les cotes, pas des prix réels livre par livre : le site n'en fait pas des prix de référence.</p>
        <div class="importer-actions">
          <button type="button" class="bouton" id="lot-valider">Ajouter à ma collection</button>
          <button type="button" class="bouton bouton-clair" id="lot-repartir">Répartir de nouveau</button>
        </div></div>`;
      document.body.appendChild(dlg);
      brancherLot(dlg);
    }
    dlg.showModal();
    rendreLot();
    $('#lot-q').focus();
  }
  function rechercheLot(v) {
    const q = norm(v).trim(), liste = $('#lot-res');
    if (q.length < 2) { liste.innerHTML = ''; return; }
    const isbn = versIsbn13(v);
    const mots = q.split(/\s+/);
    const trouves = DATA.filter((b) => (isbn ? b.isbn13 === isbn : mots.every((m) => b._txt.includes(m))))
      .sort((x, y) => x.serie.localeCompare(y.serie, 'fr') || (parseInt(x.numero, 10) || 0) - (parseInt(y.numero, 10) || 0) || x.version_n - y.version_n);
    liste.innerHTML = trouves.slice(0, 8).map((b) => `<li><button type="button" data-lot-add="${esc(b.id)}"><strong>${esc(b.titre)}</strong><span>${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span>${b.annee ? ` · ${b.annee}` : ''}${COLL[b.id] ? ' · déjà dans votre collection' : ''}</span><em>Ajouter au lot</em></button></li>`).join('') +
      (trouves.length > 8 ? `<li class="sous">${trouves.length} résultats : précisez votre recherche.</li>` : '') + (!trouves.length ? '<li class="sous">Aucun livre trouvé.</li>' : '');
  }
  function rendreLot() {
    $('#lot-h').textContent = `Dans le lot (${LOT.lignes.reduce((t, l) => t + l.qte, 0)} exemplaire${LOT.lignes.reduce((t, l) => t + l.qte, 0) > 1 ? 's' : ''})`;
    $('#lot-lignes').innerHTML = !LOT.lignes.length ? '<p class="sous">Aucun livre pour l\'instant : cherchez-les ci-dessus.</p>' :
      `<table class="cartes coll-table"><thead><tr><th>Livre</th><th>État</th><th>Exemplaires</th><th>Prix par exemplaire</th><th class="num">Retirer</th></tr></thead><tbody>${LOT.lignes.map((l) => {
        const b = livreDe(l.id);
        return `<tr><td class="principal"><div><strong>${esc(b.titre)}</strong><span class="sous" style="display:block">${esc(b.serie)}${esc(numero(b))} <span class="nowrap"><span class="badge">${esc(b.version)}</span></span>${COLL[b.id] ? ' · déjà possédé : l\'exemplaire s\'ajoute' : ''}</span></div></td>
          <td data-label="État"><select data-lot-etat="${esc(l.id)}" aria-label="État de ${esc(b.titre)}, édition ${esc(b.version)}">${ETATS.map((x) => `<option value="${x.k}"${x.k === l.etat ? ' selected' : ''}>${x.k === 'tres_bon' ? 'TBE' : x.court}</option>`).join('')}</select></td>
          <td data-label="Exemplaires"><input type="number" min="1" max="99" value="${l.qte}" data-lot-qte="${esc(l.id)}" aria-label="Nombre d'exemplaires de ${esc(b.titre)}, édition ${esc(b.version)}"></td>
          <td data-label="Prix par exemplaire"><input type="text" inputmode="decimal" autocomplete="off" value="${prixSaisi(l.prix)}" placeholder="après le prix total" data-lot-prix="${esc(l.id)}" aria-label="Prix par exemplaire de ${esc(b.titre)}, édition ${esc(b.version)}">${l.manuel ? '<small class="sous">corrigé à la main</small>' : ''}</td>
          <td class="num"><button type="button" class="retirer" data-lot-retirer="${esc(l.id)}" aria-label="Retirer ${esc(b.titre)} du lot">Retirer</button></td></tr>`;
      }).join('')}</tbody></table>`;
    const base = lirePrix(LOT.total) || 0;
    const v = $('#lot-verif');
    if (!LOT.lignes.length) v.textContent = '';
    else if (!(base > 0)) v.textContent = 'Indiquez le prix total payé : le site répartira ce prix sur les livres.';
    else {
      const ecart = Math.abs(sommeLot() - base);
      v.textContent = ecart <= 0.05 * Math.max(1, LOT.lignes.reduce((t, l) => t + l.qte, 0))
        ? `Total réparti : ${fmt(sommeLot())} pour ${fmt(base)} à répartir.`
        : `Attention : les prix saisis font ${fmt(sommeLot())}, pour ${fmt(base)} à répartir. Corrigez, ou répartissez de nouveau.`;
    }
    v.classList.remove('erreur');
  }
  function brancherLot(dlg) {
    $('#lot-fermer').addEventListener('click', () => dlg.close());
    $('#lot-q').addEventListener('input', (e) => rechercheLot(e.target.value));
    const relire = () => { LOT.total = $('#lot-total').value; repartirLot(); rendreLot(); };
    $('#lot-total').addEventListener('change', relire);
    dlg.addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.lotAdd) {
        const l = LOT.lignes.find((x) => x.id === t.dataset.lotAdd);
        if (l) l.qte = Math.min(99, l.qte + 1); else LOT.lignes.push({ id: t.dataset.lotAdd, etat: S.h, qte: 1, prix: null, manuel: false });
        $('#lot-q').value = ''; $('#lot-res').innerHTML = ''; repartirLot(); rendreLot(); $('#lot-q').focus();
        annonce('Livre ajouté au lot.');
      } else if (t.dataset.lotRetirer) {
        LOT.lignes = LOT.lignes.filter((x) => x.id !== t.dataset.lotRetirer); repartirLot(); rendreLot();
      } else if (t.id === 'lot-repartir') {
        LOT.lignes.forEach((l) => { l.manuel = false; }); relire();
      } else if (t.id === 'lot-valider') validerLot(dlg);
    });
    dlg.addEventListener('change', (e) => {
      const d = e.target.dataset;
      const l = LOT.lignes.find((x) => x.id === (d.lotEtat || d.lotQte || d.lotPrix));
      if (!l) return;
      if (d.lotEtat) { l.etat = e.target.value; repartirLot(); }
      if (d.lotQte) { l.qte = Math.min(99, Math.max(1, parseInt(e.target.value, 10) || 1)); repartirLot(); }
      if (d.lotPrix !== undefined) { const pp = lirePrix(e.target.value); if (pp == null) { l.manuel = false; } else { l.prix = pp; l.manuel = true; } repartirLot(); }
      rendreLot();
    });
  }
  function validerLot(dlg) {
    LOT.total = $('#lot-total').value; repartirLot();
    const v = $('#lot-verif');
    const echec = (m) => { rendreLot(); v.textContent = m; v.classList.add('erreur'); };
    if (!LOT.lignes.length) return echec('Ajoutez au moins un livre au lot.');
    if (!(lirePrix(LOT.total) > 0)) return echec('Indiquez le prix total payé.');
    if (LOT.lignes.some((l) => l.prix == null)) return echec('Un prix manque : vérifiez le prix total.');
    const idLot = 'L' + Date.now().toString(36);
    let n = 0;
    LOT.lignes.forEach((l) => {
      const avant = COLL[l.id], qn = Math.min(99, (avant ? avant.qte : 0) + l.qte);
      const pm = avant && avant.prix != null ? Math.round(((avant.prix * avant.qte + l.prix * l.qte) / (avant.qte + l.qte)) * 100) / 100 : l.prix;
      COLL[l.id] = { etat: l.etat, qte: qn, prix: pm, lot: idLot };
      n += l.qte;
    });
    const total = sommeLot();
    LOT.lignes = []; LOT.total = ''; $('#lot-total').value = '';
    sauverColl(); dlg.close(); afficher();
    annonce(`${n} exemplaire${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''} à votre collection, pour ${fmt(total)} au total.`);
  }
  document.addEventListener('click', (e) => { if (e.target.closest('[data-lot]')) ouvrirLot(); });


  /* ---------- Inventaire guidé : séries → éditions → listes → bilan ---------- */
  const P = { phase: 'intro', etat: 'bon', series: new Set(), cellules: new Set(), file: [], i: 0, message: '' };
  const CLE_P = 'cote-parcours-v1';
  let INFO = null, REPRISE = null, derniereSauvegarde = null;
  const heure = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  function majIndicateur() {
    const el = $('#pa-save');
    if (el) el.textContent = derniereSauvegarde ? `✓ Enregistré sur cet appareil à ${heure(derniereSauvegarde)}` : '';
  }
  /* Mémorise l'avancement (étape, séries, éditions, liste en cours) ; la collection l'est déjà à chaque clic */
  function memoriser() {
    try {
      localStorage.setItem(CLE_P, JSON.stringify({ phase: P.phase, etat: P.etat, i: P.i, series: [...P.series], cellules: [...P.cellules] }));
      derniereSauvegarde = new Date();
    } catch (e) { /* stockage indisponible : l'indicateur reste vide */ }
    majIndicateur();
  }
  function lireParcours() {
    try {
      const j = JSON.parse(localStorage.getItem(CLE_P) || 'null');
      if (!j || !['series', 'editions', 'liste'].includes(j.phase)) return null;
      const series = (j.series || []).filter((n) => INFO.has(n));
      const cellules = (j.cellules || []).filter((c) => { const [n, v] = c.split('|'); return INFO.has(n) && INFO.get(n).edit.has(v); });
      return { phase: j.phase, etat: ETATS.some((e) => e.k === j.etat) ? j.etat : 'bon', i: j.i | 0, series, cellules };
    } catch (e) { return null; }
  }
  function depuisCollection() {
    Object.keys(COLL).forEach((id) => { const b = livreDe(id); if (b) { P.series.add(b.serie); P.cellules.add(cleCell(b.serie, b.version)); } });
  }
  const cleCell = (serie, v) => `${serie}|${v}`;
  function infoSeries() {
    const m = new Map();
    DATA.forEach((b) => {
      const e = m.get(b.serie) || { nom: b.serie, livres: new Set(), edit: new Map(), nb: 0 };
      e.livres.add(b.livre_id); e.nb += 1;
      (e.edit.get(b.version) || e.edit.set(b.version, []).get(b.version)).push(b);
      m.set(b.serie, e);
    });
    return m;
  }
  const numDe = (b) => parseInt(b.numero, 10) || 0;
  const livresDe = (serie, v) => (INFO.get(serie).edit.get(v) || []).slice()
    .sort((a, b) => numDe(a) - numDe(b) || a.titre.localeCompare(b.titre, 'fr'));
  const pl = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;

  function ouvrirParcours() {
    if (!garde(ouvrirParcours)) return;
    INFO = INFO || infoSeries();
    P.phase = 'intro'; P.series = new Set(); P.cellules = new Set(); P.file = []; P.i = 0; P.message = '';
    REPRISE = lireParcours();
    if (REPRISE) { P.etat = REPRISE.etat; REPRISE.series.forEach((n) => P.series.add(n)); REPRISE.cellules.forEach((c) => P.cellules.add(c)); }
    depuisCollection();
    if (!$('#parcours').open) $('#parcours').showModal();
    rendre();
  }

  function tete(etape, titre, pct) {
    $('#parcours-etape').textContent = etape;
    $('#parcours-titre').textContent = titre;
    const barre = $('#parcours-barre');
    barre.setAttribute('aria-valuenow', String(Math.round(pct)));
    barre.firstElementChild.style.width = `${pct}%`;
  }
  function pied(gauche, droite, info) {
    const sauve = ['series', 'editions', 'liste'].includes(P.phase)
      ? `<div class="pa-sauve"><span id="pa-save" role="status"></span><button type="button" class="bouton-lien" data-pa="sauve">Télécharger ma sauvegarde</button></div>` : '';
    $('#parcours-pied').innerHTML = `<div class="gauche">${gauche}</div><div class="droite">${info ? `<span class="info">${info}</span>` : ''}${droite}</div>${sauve}`;
    majIndicateur();
  }
  const bouton = (act, txt, cls = '', dis = false) => `<button type="button" class="bouton ${cls}" data-pa="${act}"${dis ? ' disabled' : ''}>${txt}</button>`;

  function rendre() {
    const corps = $('#parcours-corps');
    ({ intro: etapeIntro, series: etapeSeries, editions: etapeEditions, liste: etapeListe, fin: etapeFin })[P.phase]();
    if (P.phase !== 'intro') memoriser();
    corps.scrollTop = 0;
    $('#parcours-titre').focus({ preventScroll: true });
  }

  function etapeIntro() {
    const dejaN = Object.values(COLL).reduce((a, c) => a + c.qte, 0);
    tete('Inventaire guidé', 'Faisons l\'inventaire de votre collection', 0);
    const etapes = { series: 'les séries', editions: 'les éditions', liste: 'les listes de livres' };
    const reprendre = REPRISE
      ? bouton('reprendre', `Reprendre là où j'en étais<small>${etapes[REPRISE.phase]} · ${dejaN ? pl(dejaN, 'exemplaire') : 'aucun livre coché'}</small>`, 'bouton-choix')
      : (dejaN ? bouton('reprendre', `Continuer avec ma collection<small>${pl(dejaN, 'exemplaire')} déjà enregistré${dejaN > 1 ? 's' : ''} sur cet appareil</small>`, 'bouton-choix') : '');
    $('#parcours-corps').innerHTML = `
      <section class="reprise" aria-labelledby="pe-reprise">
        <h3 id="pe-reprise">${reprendre ? 'Reprendre ou repartir ?' : 'Vous avez déjà un fichier ?'}</h3>
        <div class="reprise-choix">
          ${reprendre}
          <label class="bouton bouton-clair bouton-choix" for="pe-fichier">Charger mon fichier<small>sauvegarde JSON, CSV ou liste d'ISBN : tout est coché pour vous</small></label>
          <input type="file" id="pe-fichier" accept=".json,.csv,.txt,text/plain,application/json" hidden>
          ${dejaN ? bouton('zero', `Repartir de zéro<small>efface la collection${dansCompte() ? ' (aussi dans votre compte)' : ' de ce navigateur'}</small>`, 'bouton-clair bouton-choix') : ''}
        </div>
        <p class="statut" id="pe-statut" role="status" aria-live="polite"></p>
      </section>
      <p>Inutile de tout saisir à la main : vous touchez vos <strong>séries</strong>, puis vos <strong>éditions</strong>, puis vous cochez vos <strong>couvertures</strong>. Le <strong>bilan</strong> estime votre patrimoine à la fin.</p>
      <p><strong>Vos livres sont le plus souvent en…</strong> <span class="sous">(vous pourrez le changer à chaque liste)</span></p>
      <div class="choix-etat" role="radiogroup" aria-label="État habituel">
        ${ETATS.map((e) => `<label><input type="radio" name="pe-etat" value="${e.k}"${e.k === P.etat ? ' checked' : ''}><span>${e.k === 'tres_bon' ? 'Très bon état (TBE)' : e.court}<small>${esc(e.def.replace(' TBE signifie « très bon état ».', ''))}</small></span></label>`).join('')}
      </div>
      <p class="sous">Tout s'enregistre au fil de l'eau, ${dansCompte() ? 'sur cet appareil et dans votre compte' : 'dans ce navigateur uniquement'}. Vous pouvez fermer à tout moment et reprendre plus tard.</p>`;
    pied(bouton('fermer', 'Plus tard', 'bouton-clair'), bouton('commencer', 'Commencer →'));
  }

  function etapeSeries() {
    tete('Étape 1 sur 3 · Séries', 'Quelles séries avez-vous ?', 20);
    const liste = [...INFO.values()].sort((a, b) => b.nb - a.nb || a.nom.localeCompare(b.nom, 'fr'));
    $('#parcours-corps').innerHTML = `${P.message ? `<p class="statut" role="status">${esc(P.message)}</p>` : ''}<p>Touchez chaque série dont vous possédez <strong>au moins un livre</strong>. Vous choisirez ensuite, à l'étape suivante, les éditions (V1 à V5) que vous possédez dans chaque série.</p>
      <div class="boutons-liste">${bouton('series-tout', 'Tout sélectionner')}${bouton('series-rien', 'Tout désélectionner', 'bouton-clair')}</div>
      <div class="tuiles" id="pa-series">${liste.map((e) => {
        const modele = [...e.edit.values()].flat().filter((b) => b.couverture).sort((x, y) => x.version_n - y.version_n || numDe(x) - numDe(y))[0];
        const on = P.series.has(e.nom);
        return `<button type="button" class="tuile-serie" data-serie="${esc(e.nom)}" aria-pressed="${on}">
          ${modele ? `<img src="${esc(racine(modele.couverture_mini || modele.couverture))}" alt="" width="44" height="62" loading="lazy" data-i="${esc(e.nom.charAt(0).toUpperCase())}">` : `<span class="jaq-vide" aria-hidden="true">${esc(e.nom.charAt(0).toUpperCase())}</span>`}
          <span><b>${esc(e.nom)}</b><small>${pl(e.livres.size, 'titre')} · ${[...e.edit.keys()].sort().join(', ')}</small></span></button>`;
      }).join('')}</div>`;
    majPiedSeries();
  }
  function majPiedSeries() {
    const n = P.series.size;
    pied(bouton('prec', '← Retour', 'bouton-clair'), n ? bouton('suiv', 'Continuer →') : bouton('fin', 'Passer au bilan', 'bouton-clair'),
      n ? pl(n, 'série') + ' choisie' + (n > 1 ? 's' : '') : 'Aucune série choisie');
  }

  function etapeEditions() {
    tete('Étape 2 sur 3 · Éditions', 'Dans quelles éditions ?', 40);
    const noms = [...INFO.values()].filter((e) => P.series.has(e.nom)).sort((a, b) => b.nb - a.nb || a.nom.localeCompare(b.nom, 'fr'));
    const legende = VERSIONS.map((v) => `<b>${v}</b> vers ${anneeMediane(v)}`).join(' · ');
    $('#parcours-corps').innerHTML = `<p>Pour chaque série, touchez les éditions que vous avez. <strong>V1</strong> désigne les poches d'origine ; les suivantes, les rééditions.</p>
      <p class="sous">${legende}</p>
      <div class="boutons-liste">${bouton('cells-tout', 'Tout sélectionner')}${bouton('cells-rien', 'Tout désélectionner', 'bouton-clair')}</div>
      <p class="sous">Vous avez toutes les séries d'une édition ? Touchez « Tout » sous son nom, dans l'en-tête de la colonne.</p>
      <table class="matrice"><thead><tr><th>Série</th>${VERSIONS.map((v) => `<th scope="col">${v}<small>vers ${anneeMediane(v)}</small><button type="button" class="col-tout" data-col="${v}"></button></th>`).join('')}</tr></thead>
      <tbody>${noms.map((e) => `<tr><td>${esc(e.nom)}</td>${VERSIONS.map((v) => {
        const n = (e.edit.get(v) || []).length;
        if (!n) return '<td><button type="button" class="cellule" disabled aria-label="Pas d\'édition ' + v + ' pour cette série">—</button></td>';
        return `<td><button type="button" class="cellule" data-cell="${esc(cleCell(e.nom, v))}" aria-pressed="${P.cellules.has(cleCell(e.nom, v))}" aria-label="${esc(e.nom)}, édition ${v}, ${pl(n, 'livre')}">${v}<small>${n}</small></button></td>`;
      }).join('')}</tr>`).join('')}</tbody></table>`;
    majMatrice();
    majPiedEditions();
  }
  // cellules d'une colonne (une série ne propose pas toutes les éditions)
  const cellulesDe = (v) => [...INFO.values()].filter((e) => P.series.has(e.nom) && e.edit.has(v)).map((e) => cleCell(e.nom, v));
  function majMatrice() {
    document.querySelectorAll('#parcours-corps .cellule[data-cell]').forEach((el) => el.setAttribute('aria-pressed', String(P.cellules.has(el.dataset.cell))));
    document.querySelectorAll('#parcours-corps .col-tout').forEach((el) => {
      const cs = cellulesDe(el.dataset.col);
      const tout = cs.length > 0 && cs.every((c) => P.cellules.has(c));
      el.disabled = !cs.length;
      el.textContent = tout ? 'Aucun' : 'Tout';
      el.setAttribute('aria-label', `${tout ? 'Tout décocher' : 'Tout cocher'} : édition ${el.dataset.col} de toutes les séries`);
    });
  }
  function toutesCellules(oui) {
    VERSIONS.forEach((v) => cellulesDe(v).forEach((c) => { if (oui) P.cellules.add(c); else P.cellules.delete(c); }));
  }
  function cellulesValides() {
    return [...P.cellules].filter((c) => P.series.has(c.split('|')[0]));
  }
  function majPiedEditions() {
    const n = cellulesValides().length;
    pied(bouton('prec', '← Séries', 'bouton-clair'), n ? bouton('suiv', 'Continuer →') : bouton('fin', 'Passer au bilan', 'bouton-clair'),
      n ? pl(n, 'liste') + ' à parcourir' : 'Aucune édition choisie');
  }

  function construireFile() {
    const ordre = [...INFO.values()].filter((e) => P.series.has(e.nom)).sort((a, b) => b.nb - a.nb || a.nom.localeCompare(b.nom, 'fr')).map((e) => e.nom);
    P.file = [];
    ordre.forEach((nom) => VERSIONS.forEach((v) => { if (P.cellules.has(cleCell(nom, v)) && INFO.get(nom).edit.has(v)) P.file.push({ serie: nom, v }); }));
  }

  function etapeListe() {
    const { serie, v } = P.file[P.i];
    const liste = livresDe(serie, v);
    tete(`Étape 3 sur 3 · Liste ${P.i + 1} sur ${P.file.length}`, `${serie} · édition ${v}`, 40 + (P.i / P.file.length) * 55);
    const avecNum = liste.some((b) => numDe(b) > 0);
    const editions = [...INFO.get(serie).edit.keys()].sort();
    const onglets = editions.length > 1 ? `<div class="onglets-ed" role="group" aria-label="Éditions de ${esc(serie)}">${editions.map((x) =>
      `<button type="button" data-ongl="${x}" aria-pressed="${x === v}" class="${P.cellules.has(cleCell(serie, x)) ? 'choisie' : ''}">${x}<small>${INFO.get(serie).edit.get(x).filter((l) => COLL[l.id]).length || ''}</small></button>`).join('')}</div>
      <p class="sous">Une autre édition de cette série ? Touchez-la : elle s'ajoute à votre inventaire. Le petit chiffre indique les livres déjà cochés.</p>` : '';
    $('#parcours-corps').innerHTML = `${onglets}
      <p class="liste-aide">Touchez les couvertures que vous avez. Vous avez <strong>toute l'édition</strong> ? « Tout cocher ». Il en manque quelques-uns ? « Tout cocher », puis touchez ceux qui manquent.</p>
      <div class="liste-outils">
        <div class="champ"><label for="pl-etat">État des livres cochés</label>
          <select id="pl-etat">${ETATS.map((e) => `<option value="${e.k}"${e.k === P.etat ? ' selected' : ''}>${e.k === 'tres_bon' ? 'TBE' : e.court}</option>`).join('')}</select></div>
        ${avecNum ? `<div class="champ champ-num"><label for="pl-num">Numéros (ex. 252, 267-272)</label>
          <div class="num-ligne"><input type="text" id="pl-num" inputmode="numeric" autocomplete="off" placeholder="252, 267-272"><button type="button" class="bouton bouton-clair" data-pa="num" aria-label="Cocher ces numéros">Cocher</button></div></div>` : ''}
        <div class="boutons-liste">${bouton('tout', 'Tout cocher')}${bouton('rien', 'Tout décocher', 'bouton-clair')}</div>
      </div>
      <p class="retour" id="pl-retour" role="status" aria-live="polite"></p>
      <p class="compteur" id="pl-compteur"></p>
      <div class="tuiles-livres" id="pa-livres">${liste.map((b) => `<div class="bloc-livre"><button type="button" class="tuile-livre" data-livre="${esc(b.id)}" aria-pressed="${!!COLL[b.id]}">
        ${b.couverture ? `<img src="${esc(racine(b.couverture))}" alt="" width="88" height="124" loading="lazy" decoding="async" data-i="${esc((b.serie || '?').trim().charAt(0).toUpperCase())}">` : tuile(b)}
        <span class="coche" aria-hidden="true"></span>
        <span class="t">${esc(b.titre)}</span><span class="n">${numDe(b) ? `n° ${esc(b.numero)} · ` : ''}${b.annee ?? ''}</span></button>
        <div class="etats-rapides" role="group" aria-label="État de ${esc(b.titre)}">${ETATS.map((e) =>
          `<button type="button" data-etat-livre="${esc(b.id)}" data-e="${e.k}" aria-pressed="${!!COLL[b.id] && COLL[b.id].etat === e.k}" title="${e.long}" aria-label="${e.long} : ${esc(b.titre)}">${ABREGE[e.k]}</button>`).join('')}</div></div>`).join('')}</div>`;
    majCompteur(liste);
    const dernier = P.i === P.file.length - 1;
    pied(bouton('prec', '← Précédent', 'bouton-clair'), bouton('suiv', dernier ? 'Terminer →' : 'Liste suivante →'), '');
  }
  function majCompteur(liste) {
    const n = liste.filter((b) => COLL[b.id]).length;
    $('#pl-compteur').innerHTML = `${n} <span class="sur">coché${n > 1 ? 's' : ''} sur ${liste.length}</span>`;
  }
  const ABREGE = { convenable: 'C', bon: 'BE', tres_bon: 'TBE' };
  // met à jour une couverture et ses trois boutons d'état d'après la collection
  function majTuile(b) {
    const t = document.querySelector(`.tuile-livre[data-livre="${CSS.escape(b.id)}"]`);
    if (t) t.setAttribute('aria-pressed', String(!!COLL[b.id]));
    document.querySelectorAll(`[data-etat-livre="${CSS.escape(b.id)}"]`).forEach((el) => el.setAttribute('aria-pressed', String(!!COLL[b.id] && COLL[b.id].etat === el.dataset.e)));
  }
  function cocher(b, oui) {
    if (oui) COLL[b.id] = { etat: P.etat, qte: (COLL[b.id] && COLL[b.id].qte) || 1, ...gv(COLL[b.id]) };
    else delete COLL[b.id];
    majTuile(b);
  }
  // C / BE / TBE : choisit l'état d'un livre ; retoucher l'état déjà choisi retire le livre
  function etatRapide(b, etat) {
    if (COLL[b.id] && COLL[b.id].etat === etat) delete COLL[b.id];
    else COLL[b.id] = { etat, qte: (COLL[b.id] && COLL[b.id].qte) || 1, ...gv(COLL[b.id]) };
    majTuile(b);
  }
  function parseNumeros(txt) {
    const set = new Set();
    String(txt).split(/[,;\s]+/).filter(Boolean).forEach((tok) => {
      const m = tok.match(/^(\d+)\s*[-–àa]\s*(\d+)$/i);
      if (m) { let a = +m[1], z = +m[2]; if (a > z) [a, z] = [z, a]; for (let k = a; k <= z && k - a < 2000; k += 1) set.add(k); }
      else if (/^\d+$/.test(tok)) set.add(+tok);
    });
    return set;
  }

  function etapeFin() {
    const bl = bilan();
    tete('Terminé', bl.exemplaires ? 'Votre inventaire est prêt' : 'Aucun livre coché', 100);
    if (!bl.exemplaires) {
      $('#parcours-corps').innerHTML = '<p>Vous n\'avez coché aucun livre. Revenez en arrière pour choisir des séries et des éditions, ou fermez et ajoutez vos livres un par un avec C, BE ou TBE sous les jaquettes.</p>';
      pied(bouton('debut', '← Recommencer', 'bouton-clair'), bouton('fermer', 'Fermer'));
      return;
    }
    $('#parcours-corps').innerHTML = `
      <div class="bilan">
        <div class="sceau" role="img" aria-label="Patrimoine estimé : ${fmtE(bl.total)}"><span class="sceau-lib">Patrimoine estimé</span><span class="sceau-prix">${fmtE(bl.total)}</span><span class="sceau-etat">${pl(bl.exemplaires, 'exemplaire')}</span></div>
        <div>
          <dl class="stats">
            <div><dt>Titres</dt><dd>${bl.titres}<small>${pl(bl.lignes.length, 'édition')}</small></dd></div>
            <div><dt>Plancher</dt><dd>${fmtE(bl.bas)}<small>tout en convenable</small></dd></div>
            <div><dt>Plafond</dt><dd>${fmtE(bl.haut)}<small>tout en <abbr title="Très bon état">TBE</abbr></small></dd></div>
          </dl>
          <p class="trois">${esc(texteEstimation(bl))}</p>
          ${bl.sansCote ? `<p class="sans-cote">${pl(bl.sansCote, 'exemplaire')} sans cote pour l'état choisi : non compté${bl.sansCote > 1 ? 's' : ''} dans le total.</p>` : ''}
        </div>
      </div>
      <p><strong>Gardez votre fichier.</strong> Votre collection est enregistrée ${dansCompte() ? 'dans votre compte et sur cet appareil' : 'dans ce navigateur'} ; le fichier JSON en est une copie que vous gardez chez vous. Vous pourrez le recharger ici (« Importer une liste ») sur n'importe quel appareil.</p>
      <div class="coll-actions">
        <button type="button" class="bouton" id="pa-json">Télécharger mon fichier (JSON)</button>
        <button type="button" class="bouton bouton-clair" id="pa-csv">Télécharger en CSV</button>
      </div>`;
    pied(bouton('prec', '← Modifier mes listes', 'bouton-clair'), bouton('voir', 'Voir ma collection'));
  }

  function brancherParcours() {
    const dlg = $('#parcours');
    document.addEventListener('click', (e) => { if (e.target.closest('[data-parcours]')) ouvrirParcours(); });
    $('#parcours-fermer').addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => { afficher(); });
    dlg.addEventListener('change', (e) => {
      if (e.target.name === 'pe-etat') { P.etat = e.target.value; memoriser(); }
      if (e.target.id === 'pe-fichier') {
        const f = e.target.files[0];
        if (!f) return;
        f.text().then((texte) => {
          const r = importer(texte), st = $('#pe-statut');
          e.target.value = '';
          if (r.erreur || (!r.ajoutes && !r.maj)) { st.textContent = r.erreur || 'Aucun livre de ce fichier n\'a été reconnu.'; st.classList.add('erreur'); return; }
          depuisCollection();
          P.message = `${resumeImport(r)} Vos séries et éditions sont déjà cochées : vérifiez, complétez, puis continuez.`;
          P.phase = 'series'; rendre();
        }).catch(() => { const st = $('#pe-statut'); st.textContent = 'Ce fichier n\'a pas pu être lu.'; st.classList.add('erreur'); });
        return;
      }
      if (e.target.id === 'pl-etat') {
        P.etat = e.target.value;
        const { serie, v } = P.file[P.i];
        livresDe(serie, v).forEach((b) => { if (COLL[b.id]) COLL[b.id].etat = P.etat; majTuile(b); });
        sauverColl();
        const r = $('#pl-retour'); if (r) r.textContent = `État « ${etatDe(P.etat).long.toLowerCase()} » appliqué aux livres cochés de cette liste.`;
      }
    });
    dlg.addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.serie) {                                   // tuile de série
        const on = t.getAttribute('aria-pressed') !== 'true';
        t.setAttribute('aria-pressed', String(on));
        if (on) P.series.add(t.dataset.serie); else P.series.delete(t.dataset.serie);
        majPiedSeries(); memoriser(); return;
      }
      if (t.dataset.cell) {                                    // cellule série × édition
        const on = t.getAttribute('aria-pressed') !== 'true';
        t.setAttribute('aria-pressed', String(on));
        if (on) P.cellules.add(t.dataset.cell); else P.cellules.delete(t.dataset.cell);
        majPiedEditions(); memoriser(); return;
      }
      if (t.dataset.col) {                                     // « Tout » d'une colonne d'édition
        const cs = cellulesDe(t.dataset.col);
        const tout = cs.length > 0 && cs.every((c) => P.cellules.has(c));
        cs.forEach((c) => { if (tout) P.cellules.delete(c); else P.cellules.add(c); });
        majMatrice(); majPiedEditions(); memoriser(); return;
      }
      if (t.dataset.ongl) {                                    // autre édition de la série, depuis la liste
        const { serie } = P.file[P.i];
        P.cellules.add(cleCell(serie, t.dataset.ongl));
        construireFile();
        const k = P.file.findIndex((x) => x.serie === serie && x.v === t.dataset.ongl);
        P.i = Math.max(0, k); rendre(); return;
      }
      if (t.dataset.etatLivre) {                               // C / BE / TBE
        const b = livreDe(t.dataset.etatLivre);
        etatRapide(b, t.dataset.e);
        sauverColl(); memoriser();
        const { serie, v } = P.file[P.i]; majCompteur(livresDe(serie, v)); return;
      }
      if (t.dataset.livre) {                                   // couverture
        const b = livreDe(t.dataset.livre);
        cocher(b, t.getAttribute('aria-pressed') !== 'true');
        sauverColl();
        memoriser(); const { serie, v } = P.file[P.i]; majCompteur(livresDe(serie, v)); return;
      }
      if (t.id === 'pa-json') { exporter('json'); return; }
      if (t.id === 'pa-csv') { exporter('csv'); return; }
      const act = t.dataset.pa;
      if (!act) return;
      const liste = P.phase === 'liste' ? livresDe(P.file[P.i].serie, P.file[P.i].v) : [];
      if (act === 'tout' || act === 'rien') {
        liste.forEach((b) => cocher(b, act === 'tout'));
        if (act === 'tout') liste.forEach((b) => { COLL[b.id].etat = P.etat; });
        sauverColl(); memoriser(); majCompteur(liste);
        $('#pl-retour').textContent = act === 'tout' ? 'Toute l\'édition est cochée : touchez les livres qui vous manquent pour les décocher.' : 'Tout est décoché.';
        return;
      }
      if (act === 'num') {
        const voulus = parseNumeros($('#pl-num').value);
        if (!voulus.size) { $('#pl-retour').textContent = 'Indiquez des numéros, par exemple « 252, 267-272 ».'; return; }
        let n = 0; const trouves = new Set();
        liste.forEach((b) => { if (voulus.has(numDe(b))) { cocher(b, true); n += 1; trouves.add(numDe(b)); } });
        sauverColl(); majCompteur(liste);
        const manquants = [...voulus].filter((k) => !trouves.has(k));
        $('#pl-retour').textContent = `${pl(n, 'livre')} coché${n > 1 ? 's' : ''}` + (manquants.length ? ` · numéros absents de cette liste : ${manquants.slice(0, 6).join(', ')}${manquants.length > 6 ? '…' : ''}` : '') + '.';
        return;
      }
      if (act === 'cells-tout' || act === 'cells-rien') {
        toutesCellules(act === 'cells-tout');
        majMatrice(); majPiedEditions(); memoriser(); return;
      }
      if (act === 'series-tout' || act === 'series-rien') {
        const tout = act === 'series-tout';
        document.querySelectorAll('#pa-series .tuile-serie').forEach((el) => {
          el.setAttribute('aria-pressed', String(tout));
          if (tout) P.series.add(el.dataset.serie); else P.series.delete(el.dataset.serie);
        });
        majPiedSeries(); memoriser(); return;
      }
      if (act === 'fermer') { dlg.close(); return; }
      if (act === 'commencer') { P.phase = 'series'; rendre(); return; }
      if (act === 'sauve') { exporter('json'); return; }
      if (act === 'reprendre') {
        P.message = '';
        if (REPRISE && REPRISE.phase !== 'series') {
          P.phase = REPRISE.phase;
          if (REPRISE.phase === 'liste') {
            construireFile();
            if (P.file.length) P.i = Math.min(Math.max(REPRISE.i, 0), P.file.length - 1); else P.phase = 'editions';
          }
        } else P.phase = 'series';
        rendre(); return;
      }
      if (act === 'zero') {
        if (window.confirm(dansCompte() ? 'Effacer toute votre collection, y compris dans votre compte Google ? Pensez à la sauvegarder avant : cette action est définitive.' : 'Effacer toute votre collection de ce navigateur ? Pensez à la sauvegarder avant : cette action est définitive.')) {
          COLL = {}; sauverColl(); try { localStorage.removeItem(CLE_P); } catch (err) { /* sans effet */ }
          afficher(); ouvrirParcours();
        }
        return;
      }
      if (act === 'debut') { P.phase = 'series'; rendre(); return; }
      if (act === 'fin') { P.phase = 'fin'; rendre(); return; }
      if (act === 'voir') {
        if (PAGE === 'collection') { dlg.close(); $('#collection').scrollIntoView({ behavior: 'smooth', block: 'start' }); } else location.href = 'collection.html';
        return;
      }
      if (act === 'suiv') {
        if (P.phase === 'series') P.phase = 'editions';
        else if (P.phase === 'editions') { construireFile(); P.i = 0; P.phase = P.file.length ? 'liste' : 'fin'; }
        else if (P.phase === 'liste') { if (P.i < P.file.length - 1) P.i += 1; else P.phase = 'fin'; }
        rendre(); return;
      }
      if (act === 'prec') {
        if (P.phase === 'series') P.phase = 'intro';
        else if (P.phase === 'editions') P.phase = 'series';
        else if (P.phase === 'liste') { if (P.i > 0) P.i -= 1; else P.phase = 'editions'; }
        else if (P.phase === 'fin') { if (P.file.length) { P.i = P.file.length - 1; P.phase = 'liste'; } else P.phase = 'editions'; }
        rendre();
      }
    });
  }

  /* ---------- Pied de page ---------- */
  function afficherPied() {
    const avis = $('#avis-prix');
    if (avis) avis.innerHTML = prixAnciens()
      ? "<strong>Cotes d'archives.</strong> Les prix viennent d'un ancien relevé, qui n'est plus tenu à jour : lisez-les comme un repère de grandeur, pas comme la cote du jour. Pour ajouter un livre à votre collection, cliquez sur son état&nbsp;: <strong>C</strong>, <strong>BE</strong> ou <strong>TBE</strong>."
      : `<strong>Prix actuels en cours d'ajout.</strong> ${nbActuels() > 1 ? `${nbActuels()} cotes reposent` : '1 cote repose'} sur des prix récents ; les autres restent des cotes d'archives, à lire comme un repère de grandeur. Pour ajouter un livre à votre collection, cliquez sur son état&nbsp;: <strong>C</strong>, <strong>BE</strong> ou <strong>TBE</strong>.`;
    if ($('#pied-meta')) $('#pied-meta').textContent = ' · données du ' +
      new Date(META.genere_le).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) + '.';
  }

  /* ---------- Maison et logo : retour tout en haut de l'accueil, sans toucher aux filtres ---------- */
  document.addEventListener('click', (e) => {
    const maison = e.target.closest('a[href="#haut"]');
    if (!maison) return;
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });

  /* ---------- Barre du bas (téléphones) : section en cours et clavier ---------- */
  (function barreBas() {
    const liens = [...document.querySelectorAll('#barre-bas a[data-sec]')];
    const idsDe = (l) => l.dataset.sec.split(' ');
    const sections = [...new Set(liens.flatMap(idsDe))].map((id) => document.getElementById(id)).filter(Boolean);
    if ('IntersectionObserver' in window && sections.length) {
      const io = new IntersectionObserver((entrees) => {
        entrees.forEach((e) => {
          if (!e.isIntersecting) return;
          liens.forEach((l) => { if (idsDe(l).includes(e.target.id)) l.setAttribute('aria-current', 'location'); else l.removeAttribute('aria-current'); });
        });
      }, { rootMargin: '-35% 0px -60% 0px' });
      sections.forEach((s) => io.observe(s));
    }
    // le clavier virtuel pousse les barres fixes au-dessus des champs : on masque la barre pendant la saisie
    const champ = (el) => el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !['checkbox', 'radio', 'button', 'file'].includes(el.type);
    document.addEventListener('focusin', (e) => { if (champ(e.target)) document.body.classList.add('clavier'); });
    document.addEventListener('focusout', () => document.body.classList.remove('clavier'));
  })();

  /* ---------- Application installable (PWA) ---------- */
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { /* hors ligne indisponible, sans conséquence */ }));
  }

  // Arrivée sur « #recherche » depuis une autre page : la page se met en place après le premier défilement (jaquettes, polices),
  // qui s'arrêtait alors trop haut. On recale la section, sans animation, jusqu'à ce que la page soit stable.
  if (PAGE === 'etagere' && location.hash === '#recherche') {
    const caler = () => {
      const el = $('#recherche'), html = document.documentElement;
      if (!el) return;
      html.style.scrollBehavior = 'auto';
      el.scrollIntoView({ block: 'start' });
      html.style.scrollBehavior = '';
    };
    requestAnimationFrame(caler);
    window.addEventListener('load', caler, { once: true });
    [400, 1200].forEach((ms) => setTimeout(caler, ms));
  }

  charger();
})();
