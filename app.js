(() => {
'use strict';
const M = window.Moteur, S = window.Services, $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nb = (x, d = 0) => x.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const duree = m => { m = Math.round(m); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0'); };
const NOMS = { autoroute: 'Autoroute', voieRapide: 'Voie rapide', nationale: 'Nationale', departementale: 'Départementale', ville: 'Ville' };

/* ---- Réglages, gardés sur l'appareil ---- */
const DEFAUT = { lieux: [null, null], version: 2, vitesses: { autoroute: 135, voieRapide: 112, nationale: 92, departementale: 82, ville: 30 }, temperature: 15, charge: 100,
  pluie: false, socDepart: 90, socArrivee: 15, socMin: 10, socMax: 80, pref: ['electra', 'atlante'], appoint: ['ionity', 'fastned', 'powerdot'], kwMin: 150, rayon: 5, vehicule: 'my25', corrections: {}, perso: { batterie: 60, conso: 22, kw: 130 }, inverse: true };
const CLE = 'itineraire-reglages', NUM = ['temperature', 'charge', 'socDepart', 'socArrivee', 'socMin', 'socMax'];
/* Sert aussi aux liens partagés : on ne reprend que des valeurs du type attendu. */
function valider(x) {
  const r = structuredClone(DEFAUT);
  if (!x || typeof x !== 'object') return r;
  // Réglages enregistrés avant les nouvelles valeurs d'office : on applique celles-ci une fois.
  if (x.version !== 2) x = { ...x, vitesses: r.vitesses, kwMin: r.kwMin };
  const n = (v, a, b, d) => (typeof v === 'number' && isFinite(v) ? Math.min(b, Math.max(a, v)) : d);
  for (const k of NUM) { const e = $(k); r[k] = n(x[k], +e.min, +e.max, r[k]); }
  for (const t of M.TYPES) r.vitesses[t] = n(x.vitesses && x.vitesses[t], 10, 150, r.vitesses[t]);
  r.pluie = x.pluie === true; r.inverse = x.inverse !== false;
  for (const k of ['batterie', 'conso', 'kw']) { const e = $('p' + k[0].toUpperCase() + k.slice(1)); r.perso[k] = n(x.perso && x.perso[k], +e.min, +e.max, r.perso[k]); }
  if (x.vehicule === 'perso' || Object.hasOwn(M.VEHICULES, x.vehicule)) r.vehicule = x.vehicule;
  // Une correction par voiture ; l'ancien réglage unique était celui du G6.
  for (const v of [...Object.keys(M.VEHICULES), 'perso']) { const y = n(x.corrections && x.corrections[v], -40, 60, 0); if (y) r.corrections[v] = y; }
  if (typeof x.correction === 'number' && !x.corrections) r.corrections.my25 = n(x.correction, -40, 60, 0);
  for (const k of ['kwMin', 'rayon']) if ([...$(k).options].some(o => +o.value === x[k])) r[k] = x[k];
  if (Array.isArray(x.pref) && Array.isArray(x.appoint)) {
    r.pref = M.OPERATEURS.map(o => o.id).filter(i => x.pref.includes(i));
    r.appoint = M.OPERATEURS.map(o => o.id).filter(i => x.appoint.includes(i) && !r.pref.includes(i));
  }
  if (Array.isArray(x.lieux) && x.lieux.length >= 2) r.lieux = x.lieux.slice(0, 8).map(l =>
    l && Array.isArray(l.p) && l.p.length === 2 && l.p.every(v => typeof v === 'number' && Math.abs(v) <= 180) ? { nom: String(l.nom).slice(0, 200), p: l.p } : null);
  return r;
}
let R, arretsLien = null;
const lire = t => { try { return JSON.parse(t); } catch { return null; } };
const stock = () => window.Acces.stockage();
const garder = () => { try { stock().setItem(CLE, JSON.stringify(R)); } catch { /* navigation privée */ } };
const reseaux = () => [...R.pref, ...R.appoint];
const conditions = () => ({ ...R, correction: 1 + (R.corrections[R.vehicule] || 0) / 100 });

/* ---- Carte ---- */
const carte = L.map('carte', { zoomControl: false }).setView([46.6, 2.4], 6);
L.control.zoom({ position: 'topright' }).addTo(carte);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© contributeurs OpenStreetMap' }).addTo(carte);
const calque = L.layerGroup().addTo(carte), calqueBornes = L.layerGroup().addTo(carte);
const ll = p => [p[1], p[0]];
const legende = L.control({ position: 'topleft' });
legende.onAdd = () => {
  const d = L.DomUtil.create('div', 'legende');
  d.innerHTML = [['rouge', '300 kW et +'], ['orange', '150 à 299'], ['vert', '100 à 149'], ['bleu', 'moins de 100']].map(([c, t]) => `<span class="st ${c}"><span class="kw">${t}</span></span>`).join('');
  return d;
};
legende.addTo(carte);
const echelle = () => $('carte').classList.toggle('loin', carte.getZoom() < 10);
carte.on('zoomend', echelle); echelle();
carte.on('popupopen popupclose', e => $('carte').classList.toggle('ouverte', e.type === 'popupopen'));
const marqueurs = new Map();
function recentrer(b) {
  const m = marqueurs.get(b.id);
  if (m && !carte.getBounds().pad(-0.1).contains(m.getLatLng())) carte.panTo(m.getLatLng());
}
function viser(b, oui) { // met une station en évidence sur la carte
  const m = marqueurs.get(b.id), e = m && m.getElement(); if (!e) return;
  e.classList.toggle('vise', oui); m.setZIndexOffset(oui ? 2000 : choix.has(b.id) ? 500 : 0);
  if (!oui) return m.closeTooltip();
  m.openTooltip();
}

/* ---- Résultats en cours ---- */
let routes = [], actif = -1, jeton = 0;
const choix = new Map(); // id de borne -> { cible, min } en % (null = automatique)
const AUTO = () => ({ cible: null, min: null }), MALUS = 15;
let direct = null; // { lu, points } : état des bornes, ou { erreur: true }

function etat(txt, err) { $('etat').hidden = !txt; $('etat').textContent = txt || ''; $('etat').classList.toggle('err', !!err); }

/* ---- Formulaire ---- */
function dessinerLieux() {
  const z = $('lieux'); z.replaceChildren();
  R.lieux.forEach((l, i) => {
    const fin = i === R.lieux.length - 1, etape = i > 0 && !fin, nom = i === 0 ? 'Départ' : fin ? 'Arrivée' : 'Étape';
    const d = document.createElement('div'); d.className = 'lieu';
    d.innerHTML = `<label for="lieu${i}">${nom}</label><input id="lieu${i}" placeholder="Ville ou adresse" value="${esc(l ? l.nom : '')}">` +
      (etape ? '<button type="button" aria-label="Retirer cette étape">✕</button>' : '') + '<div class="sugg" hidden></div>';
    const inp = d.querySelector('input'), sg = d.querySelector('.sugg'); let t, n = 0;
    inp.oninput = () => {
      R.lieux[i] = null; clearTimeout(t); const q = inp.value.trim(), moi = ++n;
      if (q.length < 3) { sg.hidden = true; return; }
      t = setTimeout(async () => {
        let r; try { r = await S.chercher(q); } catch { r = null; }
        if (moi !== n) return;
        sg.innerHTML = r && r.length ? '' : `<p class="note" style="padding:0 12px">${r ? 'Aucun lieu trouvé.' : 'Recherche impossible, vérifie ta connexion.'}</p>`;
        (r || []).forEach(x => {
          const b = document.createElement('button'); b.type = 'button';
          b.innerHTML = `${esc(x.nom)}<small>${esc(x.detail)}</small>`;
          b.onclick = () => { n++; R.lieux[i] = { nom: x.nom, p: x.p }; inp.value = x.nom; sg.hidden = true; garder(); };
          sg.append(b);
        });
        sg.hidden = false;
      }, 350);
    };
    inp.onkeydown = e => {
      if (e.key === 'Escape') sg.hidden = true;
      if (e.key === 'Enter' && !sg.hidden) { e.preventDefault(); const b = sg.querySelector('button'); b && b.click(); }
    };
    d.addEventListener('focusout', e => { if (!d.contains(e.relatedTarget)) setTimeout(() => { sg.hidden = true; }, 200); });
    if (etape) d.querySelector('button').onclick = () => { R.lieux.splice(i, 1); garder(); dessinerLieux(); };
    z.append(d);
  });
}
function majConso() {
  const c = conditions();
  for (const t of M.TYPES) $('c-' + t).textContent = nb(M.consommation(t, R.vitesses[t], c) / 10, 1) + ' kWh/100';
}
function remplir() {
  dessinerLieux();
  $('vitesses').innerHTML = M.TYPES.map(t => `<tr><td><label for="v-${t}">${NOMS[t]}</label></td><td><span class="u"><input id="v-${t}" type="number" min="10" max="150" value="${R.vitesses[t]}"> km/h</span></td><td id="c-${t}"></td></tr>`).join('');
  dessinerReseaux(); dessinerVoiture();
  for (const k of [...NUM, 'kwMin', 'rayon']) $(k).value = R[k];
  $('pluie').checked = R.pluie;
  majConso();
}
let attente;
/* ---- Véhicule ---- */
function appliquerPerso() { M.definir('perso', { nom: 'Autre véhicule', batterie: R.perso.batterie, masse: 1900, cda: 0.68, ref: [130, R.perso.conso * 10], max: R.perso.kw }); }
function dessinerVoiture() {
  appliquerPerso();
  const v = Object.entries(M.VEHICULES).filter(([k]) => k !== 'perso');
  $('vehicule').innerHTML = v.map(([k, x]) => `<option value="${k}">${k === 'my25' ? 'Mon ' : ''}${esc(x.nom)}</option>`).join('') + '<option value="perso">Autre véhicule (à renseigner)</option>';
  $('vehicule').value = R.vehicule;
  $('autreVoiture').hidden = R.vehicule === 'my25';
  $('autreVoiture').querySelector('span').textContent = 'Calcul pour une autre voiture que la tienne. Ajuste la batterie au départ.';
  $('perso').hidden = R.vehicule !== 'perso';
  $('pBatterie').value = R.perso.batterie; $('pConso').value = R.perso.conso; $('pKw').value = R.perso.kw;
  $('correction').value = R.corrections[R.vehicule] || 0;
}
function changerVoiture(v) {
  R.vehicule = v; garder(); dessinerVoiture(); majConso();
  if (actif >= 0) { routes.forEach(r => { r.pr = null; }); proposer(); }
}
$('retourG6').onclick = () => changerVoiture('my25');
function dessinerReseaux() {
  $('operateurs').replaceChildren(...M.OPERATEURS.map(o => {
    const b = document.createElement('button'), role = R.pref.includes(o.id) ? 'pref' : R.appoint.includes(o.id) ? 'appoint' : '';
    b.type = 'button'; b.className = role; b.textContent = (role === 'pref' ? '★ ' : role ? '+ ' : '') + o.nom;
    b.setAttribute('aria-label', `${o.nom} : ${role === 'pref' ? 'préféré' : role ? 'en appoint' : 'ignoré'}`);
    b.onclick = () => {
      R.pref = R.pref.filter(i => i !== o.id); R.appoint = R.appoint.filter(i => i !== o.id);
      if (role === '') R.pref.push(o.id); else if (role === 'pref') R.appoint.push(o.id);
      garder(); dessinerReseaux(); [...$('operateurs').children][M.OPERATEURS.indexOf(o)].focus();
      if (actif >= 0) { clearTimeout(attente); attente = setTimeout(() => ouvrir(actif), 1200); }
    };
    return b;
  }));
}
$('form').addEventListener('change', e => {
  const id = e.target.id;
  if (id.startsWith('lieu') || id.startsWith('mes')) return;
  if (id === 'vehicule') return changerVoiture(e.target.value);
  const borner = (el, d) => { const v = el.value === '' || isNaN(+el.value) ? d : Math.min(+el.max, Math.max(+el.min, +el.value)); el.value = v; return v; };
  if (id.startsWith('v-')) { const t = id.slice(2); R.vitesses[t] = borner(e.target, R.vitesses[t]); }
  else if (NUM.includes(id)) R[id] = borner(e.target, R[id]);
  else if (id === 'correction') R.corrections[R.vehicule] = borner(e.target, 0);
  else if (/^p[BCK]/.test(id)) { const k = id[1].toLowerCase() + id.slice(2); R.perso[k] = borner(e.target, R.perso[k]); appliquerPerso(); }
  else if (id === 'pluie') R.pluie = e.target.checked;
  else if (id === 'kwMin' || id === 'rayon') R[id] = +e.target.value;
  else return;
  garder(); majConso();
  if (actif < 0) return;
  // Distance et puissance changent la liste ; les autres réglages ne demandent qu'un recalcul.
  clearTimeout(attente);
  if (id === 'rayon' || id === 'kwMin') attente = setTimeout(() => ouvrir(actif), 900);
  else { routes.forEach(r => { r.pr = null; }); afficher(); }
});
$('ajout-etape').onclick = () => { if (R.lieux.length < 8) { R.lieux.splice(R.lieux.length - 1, 0, null); dessinerLieux(); $('lieu' + (R.lieux.length - 2)).focus(); } };
$('inverser').onclick = () => { R.lieux.reverse(); garder(); dessinerLieux(); };
$('position').onclick = () => {
  if (!navigator.geolocation) return etat('La position n’est pas disponible sur cet appareil.', true);
  etat('Recherche de ta position…');
  navigator.geolocation.getCurrentPosition(p => { etat(''); R.lieux[0] = { nom: 'Ma position', p: [p.coords.longitude, p.coords.latitude] }; garder(); dessinerLieux(); },
    () => etat('Position introuvable. Autorise la localisation pour ce site, ou saisis une adresse.', true), { timeout: 15000, enableHighAccuracy: true });
};
$('caler').onclick = () => {
  const v = +$('mesV').value, m = +$('mesC').value;
  if (!(v >= 60 && m >= 8)) return etat('Saisis la vitesse et la consommation lues dans la voiture.', true);
  const x = Math.round((m * 10 / M.consommation('autoroute', v, { ...conditions(), correction: 1 }) - 1) * 100);
  $('correction').value = x; $('correction').dispatchEvent(new Event('change', { bubbles: true }));
  etat(`Correction réglée à ${x > 0 ? '+' : ''}${R.corrections[R.vehicule]} % pour ${M.VEHICULES[R.vehicule].nom}.`);
};

/* ---- Calcul ---- */
$('form').onsubmit = async e => {
  e.preventDefault();
  const i = R.lieux.findIndex(l => !l);
  if (i >= 0) { etat('Choisis chaque lieu dans la liste proposée pendant la saisie.', true); $('lieu' + i).focus(); return; }
  garder(); await calculer();
};
let replie = false;
async function calculer() {
  const moi = ++jeton;
  $('calculer').disabled = true; $('resultats').hidden = $('liste').hidden = true; actif = -1; choix.clear();
  etat('Calcul de l’itinéraire…');
  try {
    const brut = await S.itineraires(R.lieux.map(l => l.p));
    if (moi !== jeton) return;
    routes = brut.map(r => ({ tr: M.lireTrajet(r), noms: [...new Set(r.legs.flatMap(l => [...l.steps].sort((a, b) => b.distance - a.distance).slice(0, 3).map(s => s.ref ? s.ref.split(';')[0] : s.name)).filter(Boolean))].slice(0, 3).join(', ') }));
    const pret = ouvrir(0);
    // Les réglages se replient la première fois, pour laisser la place au résumé et aux bornes.
    if (!replie) { replie = true; document.querySelectorAll('#form details').forEach(d => { d.open = false; }); }
    $('calculer').scrollIntoView({ behavior: 'smooth' });
    await pret;
  } catch (err) {
    if (moi === jeton) etat(`Itinéraire impossible à calculer (${err.name === 'AbortError' ? 'le service ne répond pas' : err.message}). Vérifie ta connexion et réessaie.`, true);
  } finally { $('calculer').disabled = false; }
}
async function ouvrir(i) {
  const moi = ++jeton, r = routes[i]; actif = i;
  r.bornes = r.bornes || []; $('resultats').hidden = $('liste').hidden = false; $('auto').disabled = true;
  dessinerTrace(); afficher();
  if (r.relief === undefined) {
    etat('Lecture du relief…');
    const a = await S.altitudes(M.echantillon(r.tr, 900));
    r.relief = a; r.pr = null;
    if (moi !== jeton) return;
    afficher();
  }
  let souci = '';
  r.bornes = [];
  if (reseaux().length) try {
    etat('Recherche des bornes…');
    const x = r.tr.pts.map(p => p[0]), y = r.tr.pts.map(p => p[1]), mn = t => t.reduce((a, b) => Math.min(a, b)), mx = t => t.reduce((a, b) => Math.max(a, b));
    const m = R.rayon / 70;
    const [o, s, e, n] = [mn(x) - m, mn(y) - m, mx(x) + m, mx(y) + m];
    const brut = await S.bornesFrance();
    let tout = M.lireStations(brut.filter(l => l[2] > o && l[2] < e && l[3] > s && l[3] < n), reseaux(), R.kwMin);
    // Moins de 4 stations françaises à 45 km : le trajet passe à l'étranger, on complète avec OpenStreetMap.
    const dehors = M.echantillon(r.tr, 60).some(q => brut.filter(l => Math.abs(l[3] - q.p[1]) < 0.45 && M.distance([l[2], l[3]], q.p) < 45000).length < 4);
    if (dehors) {
      etat('Recherche des bornes hors de France…');
      try { const osm = await S.bornesOSM([o, s, e, n], reseaux()); tout = [...tout, ...osm.filter(b => !tout.some(f => f.op === b.op && M.distance(f.p, b.p) < 500))]; }
      catch { souci = 'Les bornes hors de France n’ont pas pu être chargées. Réessaie dans une minute.'; }
    }
    if (moi !== jeton) return;
    r.bornes = tout.map(b => ({ ...b, ...M.projeter(r.tr, b.p) })).filter(b => b.ecart <= R.rayon * 1000).sort((a, b) => a.km - b.km);
    etat('Lecture de l’état des bornes…'); await lireEtat(r, 60000);
    if (moi !== jeton) return;
    // Estimation en attendant la distance par la route
    r.bornes.forEach(b => { b.detourKm = b.ecart * 2.6 / 1000; b.detourMin = b.detourKm * 1.3; b.estime = true; });
    afficher();
    const lot = r.bornes.filter(b => b.kw >= R.kwMin);
    if (lot.length) await S.detours(r.tr, lot, (a, n) => moi === jeton && etat(`Calcul des détours… ${a} sur ${n}`));
  } catch { souci = 'La liste des bornes n’a pas pu être chargée. Réessaie dans une minute.'; }
  if (moi !== jeton) return;
  $('auto').disabled = false; etat(souci, true);
  if (arretsLien) { arretsLien.forEach(([id, c, m]) => r.bornes.some(b => b.id === id) && choix.set(id, { cible: c, min: m })); arretsLien = null; afficher(); }
  else if (r.bornes.length && ![...choix.keys()].some(id => r.bornes.some(b => b.id === id))) proposer(souci);
  else afficher();
}
const DETOUR_MAX = 20; // min : au-delà, c'est souvent l'aire du sens opposé
const visibles = r => r.bornes.filter(b => choix.has(b.id) || (b.kw >= R.kwMin && b.detourMin <= DETOUR_MAX));
const profil = r => (r.pr = r.pr || M.profil(r.tr, r.relief && r.relief.points, conditions()));
const choisies = r => r.bornes.filter(b => choix.has(b.id)).map(b => ({ ...b, ...choix.get(b.id) }));

/* ---- État en direct ---- */
async function lireEtat(r, age) {
  try { direct = await S.direct(new Set(r.bornes.flatMap(b => (b.groupes || []).flatMap(g => g.pdc))), age); }
  catch { direct = { erreur: true }; }
  r.bornes.forEach(b => { b.etat = direct.points ? M.etatStation(b, direct.points) : null; });
}
const heure = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function txtEtat(b) {
  const e = b.etat;
  if (!e) return '<small>état non communiqué</small>';
  const j = (Date.now() - e.maj) / 864e5, vieux = j > 1 ? ` (donnée d’il y a ${Math.round(j)} j)` : '';
  if (e.enPanne) return `<small class="rouge">station hors service${vieux}</small>`;
  const l = [];
  if (e.libres || e.occupes) l.push(`${e.libres} libre${e.libres > 1 ? 's' : ''} sur ${e.total}`);
  if (e.hs) l.push(`${e.hs} HS`);
  if (e.inconnus) l.push(`${e.inconnus} sans info`);
  return `<small class="${e.libres ? 'vert' : 'orange'}">${l.join(', ')}${vieux}</small>`;
}
async function actualiser(age) {
  const r = routes[actif]; if (!r || !r.bornes || !r.bornes.length) return;
  $('actualiser').disabled = true;
  await lireEtat(r, age);
  $('actualiser').disabled = false;
  if (r === routes[actif]) afficher();
}
$('actualiser').onclick = () => actualiser(15000);
// Toutes les 5 min quand l'application est à l'écran, et à son retour au premier plan
setInterval(() => { if (!document.hidden) actualiser(240000); }, 300000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) actualiser(240000); });

function proposer(souci) {
  const r = routes[actif], pr = profil(r);
  // Stations en panne écartées. Réseau d'appoint, station pleine atteinte dans les 2 h ou points HS : retenus seulement si le gain dépasse le malus.
  const cand = visibles(r).filter(b => b.kw >= R.kwMin && !(b.etat && b.etat.enPanne)).map(b => ({ ...b,
    malus: (R.appoint.includes(b.op) ? MALUS : 0) + (b.etat && b.etat.occupes && !b.etat.libres && M.interp(pr.km, pr.heures, b.km) < 2 ? MALUS : 0) + (b.etat ? 10 * b.etat.hs / b.etat.total : 0) }));
  const plan = M.planAuto(pr, cand, conditions());
  choix.clear();
  if (plan) plan.forEach(b => choix.set(b.id, AUTO()));
  afficher();
  if (!plan) etat('Aucun enchaînement de bornes ne permet ce trajet avec ces réglages. Ajoute un opérateur, élargis la distance ou augmente la recharge maximale.', true);
  else etat(souci || '', true);
}
$('auto').onclick = () => proposer();
$('vider').onclick = () => { choix.clear(); afficher(); };
function basculer(id) { choix.has(id) ? choix.delete(id) : choix.set(id, AUTO()); etat(''); afficher(); }

/* ---- Affichage ---- */
function dessinerTrace() {
  calque.clearLayers();
  routes.forEach((r, i) => { if (i !== actif) L.polyline(r.tr.pts.map(ll), { color: '#7C8A88', weight: 4, opacity: .7 }).on('click', () => ouvrir(i)).addTo(calque); });
  const t = L.polyline(routes[actif].tr.pts.map(ll), { color: '#0F6E6E', weight: 6, opacity: .85 }).addTo(calque);
  R.lieux.forEach(l => l && L.circleMarker(ll(l.p), { radius: 7, color: '#1E2B2B', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(esc(l.nom)).addTo(calque));
  carte.fitBounds(t.getBounds(), { padding: [30, 30] });
}
const txtDetour = b => b.detourKm < 0.3 && b.detourMin < 1 ? 'sans détour' : `${b.estime ? '≈ ' : ''}+${nb(b.detourKm, 1)} km, +${Math.round(b.detourMin)} min`;
// Beaucoup de stations portent déjà le nom du réseau (« Electra L'Isle-Adam »)
const titre = b => esc(b.nom.toLowerCase().includes(b.op === 'total' ? 'total' : b.op) ? b.nom : `${b.opNom}, ${b.nom}`);
const puce = kw => `<span class="st ${M.couleur(kw)}"><span class="kw">${nb(kw)} kW</span></span>`;
const txtPoints = b => `${puce(b.kw)}${b.suppose ? ' (supposé)' : ''}` + (b.nb ? ` ${b.nb} point${b.nb > 1 ? 's' : ''}` : '');
const logo = b => `<img src="logos/${b.op}.${b.op === 'total' ? 'jpg' : 'png'}" alt="">`;
const entiere = a => /\b\d{5}\b/.test(a); // le code postal est déjà dans l'adresse
const propre = a => a.replace(/\s+,/g, ',');
async function adresse(b) {
  const a = propre(b.adresse); if (entiere(a)) return a;
  const c = await S.commune(b.p), ville = c.slice(6).toLowerCase();
  // « 9 Chemin de Ronde, Nitry » + « 89310 Nitry » : la commune n'est pas répétée
  const rue = ville && a.toLowerCase().endsWith(', ' + ville) ? a.slice(0, -ville.length - 2) : a;
  return [rue, c].filter(Boolean).join(', ');
}

/* Fiche d'une station : au survol sur PC, au toucher sur téléphone */
function fiche(b, bouton) {
  const d = document.createElement('div'); d.className = 'fiche';
  const groupes = (b.groupes || [{ kw: b.kw, pdc: [] }]).map(g => {
    const e = direct && direct.points && g.pdc.length ? M.etatStation(g, direct.points) : null, n = g.pdc.length || b.nb;
    const dispo = !e ? (n ? `${n} point${n > 1 ? 's' : ''}, état non communiqué` : 'état non communiqué')
      : e.enPanne ? '<span class="rouge">hors service</span>' : `<b>${e.libres} libre${e.libres > 1 ? 's' : ''}</b> sur ${e.total}${e.hs ? `, ${e.hs} HS` : ''}${e.inconnus ? `, ${e.inconnus} sans info` : ''}`;
    return `<li>${puce(g.kw)} ${dispo}</li>`;
  }).join('');
  d.innerHTML = `<h3>${logo(b)}<span>${titre(b)}</span></h3><p class="adr">${esc(propre(b.adresse))}</p><ul>${groupes}</ul>
    <p>${txtDetour(b)}${b.etat && Date.now() - b.etat.maj > 864e5 ? `. Donnée d’il y a ${Math.round((Date.now() - b.etat.maj) / 864e5)} j` : ''}</p>
    <p><b>Sans abonnement :</b> ${esc(M.TARIFS[b.op])}<br><span class="note">Repère pour ce réseau, ${M.TARIFS_DATE}. Le prix de la station peut différer.</span></p>`;
  if (!entiere(b.adresse)) adresse(b).then(a => { d.querySelector('.adr').textContent = a; });
  if (bouton) {
    const x = document.createElement('button'); x.type = 'button'; x.textContent = choix.has(b.id) ? 'Retirer cet arrêt' : 'M’arrêter ici';
    x.onclick = () => { carte.closePopup(); basculer(b.id); }; d.append(x);
  }
  return d;
}

/* ---- Envoi vers les applications de navigation ---- */
const lienWaze = p => `https://waze.com/ul?ll=${p[1].toFixed(6)}%2C${p[0].toFixed(6)}&navigate=yes`;
function liens(li, p, texte) { // texte : adresse à coller dans l'appli Xpeng
  const d = document.createElement('div'); d.className = 'liens';
  d.innerHTML = `<a class="bouton" target="_blank" rel="noopener" href="${lienWaze(p)}">Waze</a><a class="bouton" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${p[1]},${p[0]}">Google Maps</a>${R.vehicule === 'my25' ? '<button type="button">Copier pour Xpeng</button>' : ''}`;
  if (R.vehicule !== 'my25') return li.append(d);
  d.querySelector('button').onclick = async () => {
    const t = await texte();
    try { await navigator.clipboard.writeText(t); etat(`Copié : ${t}. Dans l’appli Xpeng, colle-le dans la recherche de destination, puis envoie-la à la voiture.`); }
    catch { prompt('Copie cette adresse, puis colle-la dans l’appli Xpeng :', t); }
  };
  li.append(d);
}

function afficher() {
  const r = routes[actif]; if (!r) return;
  const c = conditions(), pr = profil(r), s = M.simuler(pr, choisies(r), c), conso = pr.energie[pr.energie.length - 1];
  $('variantes').hidden = routes.length < 2; $('variantes').replaceChildren(...routes.map((x, i) => {
    const p = profil(x), b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', i === actif);
    b.innerHTML = `<span>${esc(x.noms || 'Trajet ' + (i + 1))}</span><span>${nb(p.total)} km, ${duree(p.heures[p.heures.length - 1] * 60)}</span>`;
    b.onclick = () => { if (i !== actif) { choix.clear(); ouvrir(i); } }; return b;
  }));
  const parts = M.TYPES.filter(t => pr.parType[t] >= 0.5).map(t => `${NOMS[t].toLowerCase()} ${nb(pr.parType[t])} km`).join(', ');
  const chiffre = (v, l) => `<div><b>${v}</b><span>${l}</span></div>`;
  $('synthese').innerHTML = `<div class="chiffres">${chiffre(duree(s.minutes), 'durée totale')}${chiffre(nb(pr.total + s.kmDetour) + ' km', 'distance')}${chiffre(nb(conso / pr.total * 100, 1), 'kWh/100 km')}
    ${chiffre(duree(s.charge), `de recharge, ${s.arrets.length} arrêt${s.arrets.length > 1 ? 's' : ''}`)}${chiffre(s.detour < 1 ? 'aucun' : duree(s.detour), 'de détour')}${chiffre(s.socFinal < 0 ? '0 %' : nb(s.socFinal) + ' %', 'à l’arrivée')}</div>
    <p class="note">${parts}${r.relief ? `, ${nb(pr.montee)} m de montée` : ''}.</p>`;
  const fail = s.arrets.find(a => a.bas), panne = s.arrets.find(a => a.borne.etat && a.borne.etat.enPanne);
  if (!s.ok) $('synthese').innerHTML += `<p class="alerte">${fail ? `Batterie trop basse en arrivant à ${titre(fail.borne)} (${fail.arrivee < 0 ? 'panne avant la borne' : nb(fail.arrivee) + ' %'}).`
    : s.socFinal < 0 ? 'Panne avant l’arrivée.' : `Arrivée à ${nb(s.socFinal)} %, sous les ${R.socArrivee} % demandés.`} Ajoute un arrêt ou recharge davantage.</p>`;

  if (panne) $('synthese').innerHTML += `<p class="alerte">${titre(panne.borne)} est signalée hors service. Choisis une autre borne ou touche « Proposer les arrêts ».</p>`;

  const ol = document.createElement('ol'), pct = x => Math.max(0, Math.min(100, x));
  const li = h => { const e = document.createElement('li'); e.innerHTML = h; ol.append(e); return e; };
  li(`<b>${esc(R.lieux[0]?.nom ?? 'Départ')}</b><p class="note">Départ à ${R.socDepart} %</p>`);
  // Étapes saisies, remises à leur place entre les bornes
  const via = R.lieux.slice(1, -1).filter(Boolean).map(l => ({ l, km: M.projeter(r.tr, l.p).km }));
  const etapes = km => { while (via.length && via[0].km <= km) { const v = via.shift(); liens(li(`<b>${esc(v.l.nom)}</b><p class="note">Étape au km ${nb(v.km)}</p>`), v.l.p, async () => v.l.nom); } };
  s.arrets.forEach((a, i) => {
    const b = a.borne; etapes(b.km);
    const opts = (l, x) => l.map(v => `<option ${x === v ? 'selected' : ''} value="${v}">${v} %</option>`).join('');
    const e = li(`<b>${logo(b)}<span>${i + 1}. ${titre(b)}</span></b>
      <p class="note">Au km ${nb(b.km)}, après ${duree(a.a)}. ${txtPoints(b)}, ${txtDetour(b)}</p>
      <p>${txtEtat(b)}</p>
      <div class="jauge"><i class="reste" style="left:0;width:${pct(a.arrivee)}%"></i><i class="plus" style="left:${pct(a.arrivee)}%;width:${pct(a.depart) - pct(a.arrivee)}%"></i></div>
      <p>${a.arrivee < 0 ? '<span class="rouge">Batterie vide avant la borne</span>' : `De ${nb(a.arrivee)} à <b>${nb(a.depart)} %</b> en ${duree(a.minutes)}`} (${nb(a.kwh)} kWh)</p>
      <div class="cibles"><label class="cible">Arriver avec au moins <select data-k="min"><option value="">${R.socMin} % (réglage)</option>${opts([5, 10, 15, 20, 25, 30, 40, 50], b.min)}</select></label>
      <label class="cible">Repartir avec <select data-k="cible"><option value="">le nécessaire</option>${opts([30, 40, 50, 60, 70, 80, 90, 100], b.cible)}</select></label></div>`);
    liens(e, b.p, () => adresse(b));
    e.querySelectorAll('select').forEach(x => { x.onchange = () => { choix.get(b.id)[x.dataset.k] = x.value ? +x.value : null; afficher(); }; });
  });
  etapes(Infinity);
  const fin = R.lieux[R.lieux.length - 1], liFin = li(`<b>${esc(fin?.nom ?? 'Arrivée')}</b><p class="note">Arrivée à ${nb(Math.max(0, s.socFinal))} %, après ${duree(s.minutes)}</p>`);
  if (fin) liens(liFin, fin.p, async () => fin.nom);
  $('deroule').replaceChildren(ol);
  afficherBornes(r, pr, c); lienMaps(r, s); historiser(pr, s);
  $('sources').textContent = (r.relief ? (r.relief.part < 0.98 ? 'Relief pris en compte sur la partie française seulement. ' : '') : r.relief === null ? 'Relief indisponible : consommation calculée à plat. ' : '') +
    `État des bornes : base nationale transport.data.gouv.fr, tel que publié par les opérateurs. Il décrit l’instant présent, pas l’heure de ton passage. Durées calculées avec tes vitesses moyennes, plus ${M.ARRET_FIXE} min par arrêt, sans trafic.`;
}
function afficherBornes(r, pr, c) {
  const v = visibles(r); calqueBornes.clearLayers(); marqueurs.clear();
  const caches = r.bornes.filter(b => b.kw >= R.kwMin).length - v.filter(b => b.kw >= R.kwMin).length;
  $('direct').textContent = !direct ? '' : direct.erreur ? 'État en direct indisponible pour le moment.' : `État relevé à ${heure(direct.lu)}`;
  if (caches) $('direct').textContent += ` ${caches} station${caches > 1 ? 's' : ''} à plus de ${DETOUR_MAX} min de détour masquée${caches > 1 ? 's' : ''}.`;
  $('bornes').innerHTML = v.length ? '' : `<p class="note">${reseaux().length ? 'Aucune borne trouvée avec ces critères.' : 'Choisis au moins un réseau.'}</p>`;
  $('ordre').textContent = R.inverse ? '⇅ De l’arrivée au départ' : '⇅ Du départ à l’arrivée'; $('ordre').hidden = v.length < 2;
  (R.inverse ? [...v].reverse() : v).forEach(b => {
    const on = choix.has(b.id);
    // Niveau à l'arrivée compte tenu des arrêts choisis avant cette borne
    const avant = choisies(r).filter(x => x.km < b.km), k = avant.length;
    const s = M.simuler(pr, [...avant, { ...b, ...AUTO() }], c), soc = s.arrets[k].arrivee;
    const l = document.createElement('label'); l.className = 'borne' + (soc < 0 ? ' loin' : '');
    l.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''}>${logo(b)}<span>${R.pref.includes(b.op) ? '★ ' : ''}${titre(b)}<small>km ${nb(b.km)}, ${txtPoints(b)}</small>${txtEtat(b)}<button type="button" class="voir">Voir sur la carte</button></span>
      <span class="det">${txtDetour(b)}<small class="${soc < R.socMin ? 'rouge' : ''}">${soc < 0 ? 'hors de portée' : 'arrivée à ' + nb(soc) + ' %'}</small></span>`;
    l.querySelector('input').onchange = () => basculer(b.id);
    // La station est signalée aussitôt ; la carte ne se déplace qu'après 3 s de survol. Rien au toucher, qui simule un survol.
    let vise, deplace; const survol = matchMedia('(hover: hover)').matches;
    l.onmouseenter = () => { if (survol) { vise = setTimeout(() => viser(b, true), 150); deplace = setTimeout(() => recentrer(b), 3000); } };
    l.onmouseleave = () => { clearTimeout(vise); clearTimeout(deplace); viser(b, false); };
    l.querySelector('input').onfocus = e => { if (e.target.matches(':focus-visible')) viser(b, true); }; l.querySelector('input').onblur = () => viser(b, false);
    l.querySelector('.voir').onclick = e => { // téléphone : pas de survol
      e.preventDefault(); $('carte').scrollIntoView({ behavior: 'smooth' });
      carte.setView(ll(b.p), Math.max(12, carte.getZoom()), { animate: false }); marqueurs.get(b.id).openPopup();
    };
    $('bornes').append(l);
    const m = L.marker(ll(b.p), { icon: L.divIcon({ className: `st ${M.couleur(b.kw)}${on ? ' on' : ''}${b.etat && b.etat.enPanne ? ' hs' : ''}`, iconSize: [34, 44], iconAnchor: [17, 17], popupAnchor: [0, -16], tooltipAnchor: [20, 0],
      html: `<i>${logo(b)}</i><b>${nb(b.kw)}</b>` }), zIndexOffset: on ? 500 : 0, riseOnHover: true, alt: `${b.opNom} ${b.nom}, ${b.kw} kW` }).addTo(calqueBornes);
    marqueurs.set(b.id, m);
    // Sur écran tactile, seule la fiche ouverte au toucher sert.
    if (matchMedia('(hover: hover)').matches) m.bindTooltip(() => fiche(b), { opacity: 1 });
    m.bindPopup(() => fiche(b, true), { minWidth: 270 });
    m.on('popupopen', () => m.closeTooltip());
  });
}
function lienMaps(r, s) {
  const f = p => p[1].toFixed(6) + ',' + p[0].toFixed(6), L0 = R.lieux.filter(Boolean);
  if (L0.length < 2) return;
  const via = [...L0.slice(1, -1).map(l => ({ km: M.projeter(r.tr, l.p).km, p: l.p, nom: l.nom })), ...s.arrets.map(a => ({ km: a.borne.km, p: a.borne.p, nom: a.borne.nom }))].sort((a, b) => a.km - b.km);
  const etapesABRP = [{ nom: L0[0].nom, p: L0[0].p }, ...via, { nom: L0[L0.length - 1].nom, p: L0[L0.length - 1].p }];
  $('abrp').href = 'https://abetterrouteplanner.com/?destinations=' + encodeURIComponent(JSON.stringify(etapesABRP.map(e => ({ address: e.nom, lat: +e.p[1].toFixed(6), lon: +e.p[0].toFixed(6) }))));
  // Waze n'accepte qu'une destination par lien : on part vers le premier arrêt.
  $('waze').href = lienWaze(via.length ? via[0].p : L0[L0.length - 1].p);
  $('waze').textContent = via.length ? 'Waze jusqu’au 1er arrêt' : 'Waze';
  $('gmaps').href = `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${f(L0[0].p)}&destination=${f(L0[L0.length - 1].p)}` + (via.length ? '&waypoints=' + encodeURIComponent(via.map(v => f(v.p)).join('|')) : '');
}

/* ---- Passage du PC au téléphone : tout est dans le lien, rien n'est envoyé à un serveur ---- */
$('partager').onclick = async () => {
  const t = JSON.stringify({ r: R, a: [...choix].map(([id, v]) => [id, v.cible, v.min]) });
  const url = location.href.split('#')[0] + '#t=' + btoa(String.fromCharCode(...new TextEncoder().encode(t))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Trajet Cap Itinéraire', url });
    else { await navigator.clipboard.writeText(url); etat('Lien copié. Envoie-le-toi par mail ou messagerie, puis ouvre-le sur l’autre appareil.'); }
  } catch (e) { if (e.name !== 'AbortError') prompt('Copie ce lien :', url); }
};
function lienRecu() {
  if (!location.hash.startsWith('#t=')) return null;
  try {
    const b = atob(location.hash.slice(3).replace(/-/g, '+').replace(/_/g, '/'));
    const x = JSON.parse(new TextDecoder().decode(Uint8Array.from(b, c => c.charCodeAt(0))));
    history.replaceState(null, '', location.pathname);
    if (Array.isArray(x.a)) arretsLien = x.a.filter(a => Array.isArray(a) && typeof a[0] === 'string').map(a => [a[0], ...[a[1], a[2]].map(v => (typeof v === 'number' ? Math.min(100, Math.max(0, v)) : null))]);
    return x.r;
  } catch { return null; }
}
/* ---- Favoris et trajets récents, gardés sur cet appareil ---- */
const CLE_T = 'itineraire-trajets', RECENTS = 10;
const cleTrajet = l => l.map(x => x.p.map(v => v.toFixed(3)).join()).join(';');
const lireTrajets = () => { const t = lire(stock().getItem(CLE_T)); return Array.isArray(t) ? t.filter(x => x && Array.isArray(x.lieux) && x.lieux.length > 1 && x.lieux.every(l => l && Array.isArray(l.p))) : []; };
function ecrireTrajets(t) {
  let n = 0; t.sort((a, b) => b.date - a.date);
  try { stock().setItem(CLE_T, JSON.stringify(t.filter(x => x.favori || ++n <= RECENTS))); } catch { etat('Trajet non enregistré : le stockage de cet appareil est plein ou bloqué.', true); }
  dessinerTrajets();
}
function historiser(pr, s) { // à chaque affichage : le trajet garde ses derniers arrêts
  if ($('auto').disabled || !R.lieux.every(Boolean)) return;
  const id = cleTrajet(R.lieux), t = lireTrajets(), x = t.find(y => y.id === id) || { id, nom: R.lieux.map(l => l.nom).join(' → ').slice(0, 160), favori: false };
  Object.assign(x, { lieux: R.lieux, vehicule: R.vehicule, arrets: [...choix].map(([k, v]) => [k, v.cible, v.min]), route: actif, km: Math.round(pr.total), min: Math.round(s.minutes), date: Date.now() });
  ecrireTrajets([x, ...t.filter(y => y.id !== id)]);
}
function dessinerTrajets() {
  const t = lireTrajets().sort((a, b) => b.favori - a.favori || b.date - a.date), ici = R.lieux.every(Boolean) && cleTrajet(R.lieux);
  $('listeTrajets').innerHTML = t.length ? '' : '<p class="note">Tes trajets calculés apparaîtront ici. Touche ☆ pour en garder un en favori.</p>';
  t.forEach(x => {
    const d = document.createElement('div'); d.className = 'trajet';
    d.innerHTML = `<button type="button" class="ouvrir">${esc(x.nom)}<small>${nb(+x.km || 0)} km, ${duree(+x.min || 0)}, ${x.arrets?.length || 0} arrêt${x.arrets?.length > 1 ? 's' : ''}${x.vehicule && x.vehicule !== 'my25' ? ', ' + esc(M.VEHICULES[x.vehicule]?.nom) : ''}</small></button>
      <button type="button" aria-label="${x.favori ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${x.favori ? '★' : '☆'}</button><button type="button" aria-label="Renommer">✎</button><button type="button" aria-label="Supprimer">✕</button>`;
    const [o, f, r, s] = d.querySelectorAll('button');
    const modifier = fn => { const l = lireTrajets(), y = l.find(z => z.id === x.id); if (y) { fn(y); ecrireTrajets(l); } };
    o.onclick = () => {
      R = valider({ ...R, lieux: x.lieux, vehicule: x.vehicule }); arretsLien = Array.isArray(x.arrets) ? x.arrets : null; garder(); remplir(); $('trajets').open = false; calculer();
    };
    f.onclick = () => modifier(y => { y.favori = !y.favori; });
    r.onclick = () => { const nom = prompt('Nom du trajet :', x.nom); if (nom && nom.trim()) modifier(y => { y.nom = nom.trim().slice(0, 160); }); };
    s.onclick = () => { if (!x.favori || confirm(`Supprimer le favori « ${x.nom} » ?`)) ecrireTrajets(lireTrajets().filter(z => z.id !== x.id)); };
    $('listeTrajets').append(d);
  });
  $('favori').textContent = t.some(x => x.id === ici && x.favori) ? '★ Dans tes favoris' : '☆ Ajouter aux favoris';
}
$('favori').onclick = () => { const l = lireTrajets(), x = l.find(y => y.id === cleTrajet(R.lieux)); if (x) { x.favori = !x.favori; ecrireTrajets(l); etat(x.favori ? 'Ajouté aux favoris, dans « Mes trajets ».' : 'Retiré des favoris.'); } };
$('ordre').onclick = () => { R.inverse = !R.inverse; garder(); afficher(); };
$('verrouiller').onclick = () => window.Acces.verrouiller();
$('oublier').onclick = () => { if (confirm('Effacer les trajets, favoris et réglages de cet appareil, et redemander le code ?')) window.Acces.oublier(); };

function demarrer() {
  const recu = lienRecu();
  R = valider(recu || lire(stock().getItem(CLE)));
  if (!recu) R.vehicule = 'my25'; // toujours mon G6 à l'ouverture
  remplir(); dessinerTrajets();
  $('etatAcces').textContent = window.Acces.confiance() ? 'Cet appareil est de confiance : le code n’est pas redemandé. « Verrouiller » le redemandera, sans effacer tes trajets.' : 'Accès ponctuel : rien ne sera gardé ici après la fermeture de l’onglet.';
  if (window.Acces.confiance() && navigator.storage && navigator.storage.persist) navigator.storage.persist(); // évite l'effacement automatique
  if (recu && R.lieux.every(Boolean)) { garder(); calculer(); }
}
window.Acces.ouvrir().then(() => { carte.invalidateSize(); demarrer(); });
addEventListener('hashchange', () => { if (window.Acces.estOuvert() && location.hash.startsWith('#t=')) demarrer(); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
})();
