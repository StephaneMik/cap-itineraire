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
const confiance = () => lire(localStorage) === EMPREINTE;
let ouvert = false;

async function empreinte(code) {
  const net = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cle = await crypto.subtle.importKey('raw', new TextEncoder().encode(net), 'PBKDF2', false, ['deriveBits']);
  const sel = Uint8Array.from(SEL.match(/../g), x => parseInt(x, 16));
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sel, iterations: 600000 }, cle, 256);
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function entrer() { ouvert = true; document.body.classList.remove('verrouille'); $('acces').hidden = true; }

/* Se termine quand l'accès est accordé. */
function ouvrir() {
  if (confiance() || lire(sessionStorage) === EMPREINTE) { entrer(); return Promise.resolve(); }
  $('acces').hidden = false; $('code').focus();
  return new Promise(ok => {
    $('acces').onsubmit = async e => {
      e.preventDefault(); $('entrer').disabled = true; $('accesMsg').textContent = 'Vérification…';
      let bon = false;
      try { bon = await empreinte($('code').value) === EMPREINTE; } catch { /* navigateur sans chiffrement : refus */ }
      $('entrer').disabled = false;
      if (!bon) { $('accesMsg').textContent = 'Code incorrect.'; $('code').select(); return; }
      ($('confiance').checked ? localStorage : sessionStorage).setItem(CLE, EMPREINTE);
      $('code').value = ''; $('accesMsg').textContent = ''; entrer(); ok();
    };
  });
}
/* Sur un appareil qui n'est pas de confiance, rien n'est gardé après fermeture de l'onglet. */
const stockage = () => (confiance() ? localStorage : sessionStorage);
function verrouiller() { localStorage.removeItem(CLE); sessionStorage.removeItem(CLE); location.reload(); }
function oublier() {
  for (const s of [localStorage, sessionStorage]) Object.keys(s).filter(k => k.startsWith('itineraire-')).forEach(k => s.removeItem(k));
  location.reload();
}
return { ouvrir, confiance, stockage, verrouiller, oublier, estOuvert: () => ouvert };
})();
