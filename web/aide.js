// Aide : recherche dans les questions, thèmes, lien direct vers une question (#q-…).
(() => {
  const q = document.getElementById('faq-q'); if (!q) return;
  const items = [...document.querySelectorAll('.faq-q')];
  const themes = [...document.querySelectorAll('.faq-theme')];
  const puces = [...document.querySelectorAll('.faq-themes a')];
  const bilan = document.getElementById('faq-bilan'), vide = document.getElementById('faq-vide');
  const total = items.length, ouvertes = new Set();
  const outils = document.querySelector('.faq-outils'), racine = document.documentElement.style;
  // La barre de recherche se cale sous l'en-tête, dont la hauteur change au défilement.
  const caler = () => { const h = document.querySelector('.haut'); racine.setProperty('--haut-h', (h ? Math.max(0, Math.round(h.getBoundingClientRect().bottom)) : 0) + 'px'); racine.setProperty('--faq-h', outils.offsetHeight + 'px'); };
  caler(); addEventListener('scroll', caler, { passive: true }); addEventListener('resize', caler);
  const plat = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  function filtrer() {
    const mots = plat(q.value).split(/\s+/).filter(Boolean);
    let n = 0;
    items.forEach((d) => {
      const ok = mots.every((m) => d.dataset.texte.includes(m));
      d.hidden = !ok; if (ok) n++;
      if (mots.length) { if (!d.open && ok && n <= 3) { d.open = true; ouvertes.add(d); } }
      else if (ouvertes.has(d)) { d.open = false; ouvertes.delete(d); }
    });
    if (mots.length) items.forEach((d) => { if (d.hidden && ouvertes.has(d)) { d.open = false; ouvertes.delete(d); } });
    themes.forEach((t) => { const a = !t.querySelector('.faq-q:not([hidden])'); t.hidden = a; const p = puces.find((x) => x.dataset.theme === t.id.slice(6)); if (p) p.classList.toggle('vide', a); });
    vide.hidden = n > 0;
    bilan.textContent = mots.length ? (n ? `${n} question${n > 1 ? 's' : ''} sur ${total}.` : '') : `${total} questions.`;
  }
  let minuterie;
  q.addEventListener('input', () => { clearTimeout(minuterie); minuterie = setTimeout(filtrer, 120); });
  q.addEventListener('keydown', (e) => { if (e.key === 'Escape') { q.value = ''; filtrer(); } });

  function ouvrir(id) {
    const d = document.getElementById(id);
    if (!d || !d.classList.contains('faq-q')) return;
    if (d.hidden) { q.value = ''; filtrer(); }
    d.open = true;
    d.classList.remove('cible'); void d.offsetWidth; d.classList.add('cible');
    d.scrollIntoView({ block: 'start' });
  }
  // Liens internes vers une question : on l'ouvre.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#q-"]'); if (!a) return;
    e.preventDefault(); const id = a.getAttribute('href').slice(1);
    history.pushState(null, '', '#' + id); ouvrir(id);
  });
  // Thème choisi pendant une recherche : on efface la recherche.
  puces.forEach((a) => a.addEventListener('click', () => { if (q.value) { q.value = ''; filtrer(); } }));
  // L'adresse suit la question ouverte, pour la partager.
  items.forEach((d) => d.addEventListener('toggle', () => {
    if (d.open && !q.value) history.replaceState(null, '', '#' + d.id);
  }));
  // Thème visible : sa puce s'allume.
  if ('IntersectionObserver' in window) {
    const obs = new IntersectionObserver((entrees) => entrees.forEach((en) => {
      if (!en.isIntersecting) return;
      puces.forEach((p) => p.classList.toggle('actif', 'theme-' + p.dataset.theme === en.target.id));
    }), { rootMargin: '-200px 0px -55% 0px' });
    themes.forEach((t) => obs.observe(t));
  }
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('q-')) ouvrir(h);
  window.addEventListener('hashchange', () => { const x = location.hash.slice(1); if (x.startsWith('q-')) ouvrir(x); });
})();
