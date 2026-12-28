// Nouveau code d'accès tiré au hasard : node outils/code.js   (met à jour acces.js et affiche le code, à noter)
const c = require('crypto'), fs = require('fs'), path = require('path');
const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', code = Array.from({ length: 10 }, () => A[c.randomInt(A.length)]).join('');
const sel = c.randomBytes(16), h = c.pbkdf2Sync(code, sel, 600000, 32, 'sha256'), f = path.join(__dirname, '..', 'acces.js');
fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/const SEL = '.*?'/, `const SEL = '${sel.toString('hex')}'`)
  .replace(/const EMPREINTE = '.*?'/, `const EMPREINTE = '${h.toString('hex')}'`));
console.log(code.slice(0, 5) + '-' + code.slice(5));
