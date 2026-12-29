/* Vue jour ou nuit : le choix du visiteur, sinon le réglage de l'appareil. */
(function () {
  const CLE = 'cdh-theme', racine = document.documentElement, sombre = window.matchMedia('(prefers-color-scheme: dark)');
  const choix = () => { try { return localStorage.getItem(CLE); } catch (e) { return null; } };
  const nuit = () => racine.dataset.theme === 'nuit';
  let bouton = null;
  const DESSIN = {
    jour: '<circle cx="12" cy="12" r="4.2"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/>',
    nuit: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
  };
  function appliquer() {
    racine.dataset.theme = choix() || (sombre.matches ? 'nuit' : 'jour');
    const meta = (nom, v) => { const m = document.querySelector(`meta[name="${nom}"]`); if (m) m.content = v; };
    meta('color-scheme', nuit() ? 'dark' : 'light');
    meta('theme-color', nuit() ? '#000000' : '#ffffff');
    if (!bouton) return;
    const vers = nuit() ? 'jour' : 'nuit';          // le bouton montre la vue à venir
    bouton.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DESSIN[vers]}</svg>`;
    bouton.title = `Passer en vue ${vers}`;
    bouton.setAttribute('aria-label', bouton.title);
  }
  appliquer();
  sombre.addEventListener('change', appliquer);
  window.addEventListener('storage', (e) => { if (e.key === CLE) appliquer(); });
  document.addEventListener('DOMContentLoaded', () => {
    const menu = document.querySelector('.menu');
    if (!menu) return;
    bouton = document.createElement('button');
    bouton.type = 'button';
    bouton.className = 'menu-theme';
    bouton.addEventListener('click', () => { try { localStorage.setItem(CLE, nuit() ? 'jour' : 'nuit'); } catch (e) { racine.dataset.theme = nuit() ? 'jour' : 'nuit'; } appliquer(); });
    menu.insertBefore(bouton, menu.querySelector('.menu-cafe'));
    appliquer();
  });
})();
