// Bandeau de la série (étagère, Butin, annonces) : une couleur pour chaque grande série, gris clair pour les autres
(() => {
  const COULEUR_SERIE = {
    'Défis Fantastiques': '#bfe3cf', 'Loup Solitaire': '#bcd9f2', 'L\'Œil Noir': '#d6caec', 'Quête du Graal': '#f6c6cd',
    'Sherlock Holmes': '#e0cfb4', 'Fabled Lands': '#a9dcdc', 'Destins': '#f5b9d6', 'Dragon d\'Or': '#f9bf94',
    'Sorcellerie!': '#ffe58a', 'L\'Epée de Légende': '#b9c4ee', 'Littéraction': '#efb3a6', 'Astre d\'Or': '#f3d08a',
    'Défis et Sortilèges': '#dfb6e6', 'Défis et Sortilèges (Scriptarium)': '#dfb6e6', 'Loup*Ardent': '#c2bfe0', 'La Voie du Tigre': '#d3e59a',
  };
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  window.couleurSerie = (s) => COULEUR_SERIE[s] || '';
  // Verdict d'une annonce, le même partout : prix sans le port comparé à la cote ; 2 € ou moins : toujours une pépite
  window.prixNu = (livre, nu) => (nu == null || nu > livre ? livre : nu);
  // Matrice prix / annonces : quatre zones séparées par les médianes de tous les livres (bit 1 : beaucoup d'annonces, bit 2 : cher)
  window.ZONES_LIVRE = { 2: ['Zone 1', 'La rareté', 'Peu d\'annonces, cher'], 3: ['Zone 2', 'Cher et liquide', 'Beaucoup d\'annonces, cher'], 0: ['Zone 3', 'Un marché calme', 'Peu d\'annonces, bon marché'], 1: ['Zone 4', 'Le courant', 'Beaucoup d\'annonces, bon marché'] };
  window.ORDRE_ZONES = [2, 3, 0, 1];          // ordre de lecture : zones 1 à 4
  // livres : [{ isbn, cote }]. Rend la fonction (isbn, cote) → zone (0 à 3, null si non classé), ou null sans relevé d'annonces
  window.classeurZones = (offre, livres) => {
    if (!offre) return null;
    const nb = (isbn) => { const o = offre[isbn]; return o ? (o.ebay || 0) + (o.lbc || 0) + (o.vin || 0) + (o.lib || 0) + (o.rev || 0) : 0; };
    const suivis = livres.filter((x) => x.isbn && x.cote > 0);
    if (!suivis.length) return null;
    const mediane = (l) => { const t = [...l].sort((u, v) => u - v), m = t.length >> 1; return t.length % 2 ? t[m] : (t[m - 1] + t[m]) / 2; };
    const medN = mediane(suivis.map((x) => nb(x.isbn))), medC = mediane(suivis.map((x) => x.cote));
    return (isbn, cote) => (isbn && cote ? (nb(isbn) > medN ? 1 : 0) + (cote > medC ? 2 : 0) : null);
  };
  // Petite matrice : un point dans la case du livre
  window.iconeZone = (q) => {
    if (q == null) return '';
    const [, nom, sens] = window.ZONES_LIVRE[q], texte = `${nom} : ${sens.toLowerCase()}`;
    return `<span class="mz" role="img" aria-label="${texte}" title="${texte}">${window.ORDRE_ZONES.map((z, i) => `<i class="dz${i + 1}${z === q ? ' ici' : ''}"></i>`).join('')}</span>`;
  };
  window.verdictPrix = (prix, cote) => {
    if (cote == null || !(prix > 0)) return null;
    const affaire = cote - prix >= 3;
    if (prix <= 0.2 * cote && affaire) return 'super';
    if (prix <= 2 || (prix <= 0.5 * cote && affaire)) return 'pepite';
    return prix < 0.9 * cote ? 'dessous' : prix <= 1.1 * cote ? 'dans' : prix <= 1.5 * cote ? 'dessus' : 'cher';
  };
  window.bonneAffaire = (prix, cote) => ['super', 'pepite'].includes(window.verdictPrix(prix, cote));
  // Prix d'une annonce : [prix sans le port, mention du prix livré] ; `nu` : prix sans frais, vide s'il n'est pas connu
  window.prixAnnonce = (livre, nu, ecrire) => (nu == null || nu > livre ? [ecrire(livre), '(port non précisé)']
    : nu === livre ? [ecrire(livre), '(port compris)'] : [ecrire(nu), `(${ecrire(livre)} livré)`]);
  window.bandeSerie = (s) => `<span class="serie-bande"${COULEUR_SERIE[s] ? ` style="--serie:${COULEUR_SERIE[s]}"` : ''}>${esc(s)}</span>`;
})();

/* Feuille « Infos » de la barre du bas : Le projet, À propos, Confidentialité, Mentions légales. */
(function () {
  var feuille = document.getElementById('feuille-plus');
  if (!feuille || !feuille.showModal) return;
  var boutons = document.querySelectorAll('[data-plus]');
  boutons.forEach(function (b) {
    b.addEventListener('click', function () { if (!feuille.open) feuille.showModal(); b.setAttribute('aria-expanded', 'true'); });
  });
  feuille.addEventListener('click', function (e) {
    if (e.target === feuille || e.target.closest('a') || e.target.closest('.feuille-fermer')) feuille.close();
  });
  feuille.addEventListener('close', function () {
    boutons.forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
  });
})();

/* Menu déroulant « À propos » : se ferme au clic ailleurs, à la touche Échap ou au choix d'un lien */
(function () {
  var m = document.querySelector('.menu-plus');
  if (!m) return;
  document.addEventListener('click', function (e) { if (m.open && !m.contains(e.target)) m.open = false; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && m.open) { m.open = false; var s = m.querySelector('summary'); if (s) s.focus(); } });
})();
