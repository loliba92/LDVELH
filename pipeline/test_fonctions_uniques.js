// Deux fonctions du même nom au même niveau : la seconde remplace la première sans erreur.
const fs = require('fs'), path = require('path');
const web = path.join(__dirname, '..', 'web');
let ko = 0;
fs.readdirSync(web).filter((f) => f.endsWith('.js')).forEach((f) => {
  const vus = new Set();
  for (const [, marge, nom] of fs.readFileSync(path.join(web, f), 'utf8').matchAll(/^( {0,2})(?:async )?function (\w+)/gm)) {
    const cle = marge.length + nom;
    if (vus.has(cle)) { console.error(`${f} : la fonction « ${nom} » est définie deux fois`); ko = 1; }
    vus.add(cle);
  }
});
if (!ko) console.log('ok');
process.exit(ko);
