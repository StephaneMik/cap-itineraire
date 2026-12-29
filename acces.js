/* Code d'accès et appareils de confiance.
   Seule l'empreinte du code figure ici. C'est un verrou d'usage : le site est statique et son code source public,
   mais il ne contient aucun trajet, ceux-ci restent dans le navigateur de chaque appareil.
   Changer de code (outils/code.js) redemande le code à tous les appareils. */
window.Acces = (() => {
'use strict';
const SEL = '991b2a4283cccbcb3ec4c3d3b47f1b88';
const EMPREINTE = '468a7a2f920cc998c93b2c62f7f63a30f2f423e85a6f14b13c98a8d8dce1819a';
const CLE = 'itineraire-acces', $ = id => document.getElementById(id);
const lire = s => { try { return s.getItem(CLE); } catch { return null; } };
/* Code changé sur cet appareil : il remplace le code publié, jusqu'à ce qu'un nouveau code soit publié. */
const CLE_PERSO = 'itineraire-code', HEXA = /^[0-9a-f]+$/;
function reference() {
  try {
    const x = JSON.parse(localStorage.getItem(CLE_PERSO));
    if (x && x.base === EMPREINTE && HEXA.test(x.sel) && x.sel.length === 32 && HEXA.test(x.empreinte) && x.empreinte.length === 64) return x;
  } catch { /* illisible : code publié */ }
  return { sel: SEL, empreinte: EMPREINTE };
}
const confiance = () => lire(localStorage) === reference().empreinte;
let ouvert = false;
const hexa = o => [...o].map(x => x.toString(16).padStart(2, '0')).join('');

const net = code => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
async function empreinte(code, graine) {
  const cle = await crypto.subtle.importKey('raw', new TextEncoder().encode(net(code)), 'PBKDF2', false, ['deriveBits']);
  const sel = Uint8Array.from(graine.match(/../g), x => parseInt(x, 16));
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sel, iterations: 600000 }, cle, 256);
  return hexa(new Uint8Array(b));
}
function entrer() { ouvert = true; document.body.classList.remove('verrouille'); $('acces').hidden = true; }

/* Se termine quand l'accès est accordé. */
function ouvrir() {
  if (confiance() || lire(sessionStorage) === reference().empreinte) { entrer(); return Promise.resolve(); }
  $('acces').hidden = false; $('code').focus();
  return new Promise(ok => {
    $('acces').onsubmit = async e => {
      e.preventDefault(); $('entrer').disabled = true; $('accesMsg').textContent = 'Vérification…';
      let bon = false; const ref = reference();
      try { bon = await empreinte($('code').value, ref.sel) === ref.empreinte; } catch { /* navigateur sans chiffrement : refus */ }
      $('entrer').disabled = false;
      if (!bon) { $('accesMsg').textContent = 'Code incorrect.'; $('code').select(); return; }
      ($('confiance').checked ? localStorage : sessionStorage).setItem(CLE, ref.empreinte);
      $('code').value = ''; $('accesMsg').textContent = ''; entrer(); ok();
    };
  });
}
/* Sur un appareil qui n'est pas de confiance, rien n'est gardé après fermeture de l'onglet. */
const stockage = () => (confiance() ? localStorage : sessionStorage);
/* Change le code sur cet appareil. Renvoie de quoi le publier pour tous : une empreinte, jamais le code. */
async function changer(actuel, nouveau) {
  if (!confiance()) throw new Error('Cet appareil n’est pas de confiance : verrouille, puis coche la case en saisissant le code.');
  if (net(nouveau).length < 8) throw new Error('Le nouveau code doit compter au moins 8 lettres sans accent ou chiffres.');
  const ref = reference();
  if (await empreinte(actuel, ref.sel) !== ref.empreinte) throw new Error('Le code actuel est incorrect.');
  const sel = hexa(crypto.getRandomValues(new Uint8Array(16))), e = await empreinte(nouveau, sel);
  localStorage.setItem(CLE_PERSO, JSON.stringify({ base: EMPREINTE, sel, empreinte: e })); localStorage.setItem(CLE, e);
  return { code: net(nouveau), empreinte: `${sel}:${e}` };
}
function verrouiller() { localStorage.removeItem(CLE); sessionStorage.removeItem(CLE); location.reload(); }
function oublier() {
  for (const s of [localStorage, sessionStorage]) Object.keys(s).filter(k => k.startsWith('itineraire-')).forEach(k => s.removeItem(k));
  location.reload();
}
return { changer, ouvrir, confiance, stockage, verrouiller, oublier, estOuvert: () => ouvert };
})();
