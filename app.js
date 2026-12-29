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
  for (const k of ['retour', 'retourEtapes']) r[k] = x[k] === true;
  r.surPlace = n(x.surPlace, 0, 1440, 0);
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
    l && Array.isArray(l.p) && l.p.length === 2 && l.p.every(v => typeof v === 'number' && Math.abs(v) <= 180) ? { nom: String(l.nom).slice(0, 200), p: l.p, via: typeof l.via === 'boolean' ? l.via : !/\d|,|position/i.test(l.nom) } : null);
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
  d.innerHTML = [['rouge', '300 kW et +'], ['orange', '150 à 299'], ['vert', '100 à 149'], ['bleu', 'moins de 100']].map(([c, t]) => `<span class="st ${c}"><span class="kw">${t}</span></span>`).join('') + '<span class="cle-detour">détour</span>';
  return d;
};
legende.addTo(carte);
const echelle = () => $('carte').classList.toggle('loin', carte.getZoom() < 10);
carte.on('zoomend', echelle); echelle();
/* Carte en plein écran ; le bouton Retour du téléphone la referme. */
const plein = L.control({ position: 'bottomleft' }); let defile = 0;
plein.onAdd = () => {
  const b = L.DomUtil.create('button', 'plein-ecran'); b.type = 'button'; b.id = 'plein'; b.textContent = '⤢ Plein écran';
  L.DomEvent.disableClickPropagation(b); b.onclick = () => (estPlein() ? fermerPlein() : ouvrirPlein()); return b;
};
plein.addTo(carte);
/* Pendant le suivi : ramène la carte sur la position et la fait suivre */
const recentrage = L.control({ position: 'bottomleft' });
recentrage.onAdd = () => {
  const b = L.DomUtil.create('button', 'plein-ecran'); b.type = 'button'; b.id = 'maPosition'; b.textContent = '◎ Ma position'; b.hidden = true;
  L.DomEvent.disableClickPropagation(b); b.onclick = () => centrer(true); return b;
};
recentrage.addTo(carte);
carte.on('dragstart', () => centrer(false));
const estPlein = () => document.body.classList.contains('carte-pleine');
function basculerPlein(oui) {
  const entier = calque.getLayers().filter(l => l.getBounds).reduce((b, l) => b.extend(l.getBounds()), L.latLngBounds([])), tout = entier.isValid() && carte.getBounds().contains(entier);
  if (oui) defile = scrollY;
  document.body.classList.toggle('carte-pleine', oui); $('plein').textContent = oui ? '✕ Fermer la carte' : '⤢ Plein écran';
  carte.invalidateSize({ animate: false });
  if (tout) carte.fitBounds(entier, { padding: [30, 30], animate: false }); // vue d'ensemble : on profite de la place
  if (!oui) scrollTo(0, defile); else suivreCarte();
}
function ouvrirPlein() { if (!estPlein()) { history.pushState({ carte: true }, ''); basculerPlein(true); } }
function fermerPlein() { if (estPlein()) history.back(); }
addEventListener('popstate', () => { if (estPlein()) basculerPlein(false); });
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

/* Message en bas de l'écran : il s'efface après 8 s, sauf une erreur ou un calcul en cours. Un toucher le ferme. */
let effacer;
function etat(txt, err) {
  clearTimeout(effacer); $('etat').hidden = !txt; $('etat').textContent = txt || ''; $('etat').classList.toggle('err', !!err);
  if (txt && !err && !/…|sur \d+$/.test(txt)) effacer = setTimeout(() => etat(''), 8000);
}
$('etat').onclick = () => etat('');

/* ---- Formulaire ---- */
/* Lieux du trajet complet : avec « Aller-retour », on revient au départ, par les mêmes étapes ou non. */
function trajet() {
  const l = R.lieux; if (!R.retour) return l;
  return [...l, ...(R.retourEtapes ? l.slice(1, -1).reverse().map(x => x && { ...x, q: x.qr }) : []), l[0]];
}
/* Point réellement visé : pour une étape « Via », celui de la route la plus directe (q à l'aller, qr au retour). */
const pt = l => l.q || l.p;
/* Trajet passant par ces lieux, sans crochet aux étapes « Via » */
async function parLieux(T) {
  const n = R.lieux.length, brut = await S.itineraires(T.map(l => l.p)); let change = false;
  for (let i = 1; i < T.length - 1; i++) {
    if (!T[i].via || i === n - 1) continue; // n - 1 : la destination d'un aller-retour
    const q = await S.passage(brut[0].legs[i - 1], brut[0].legs[i], T[i].p).catch(() => null); if (!q) continue;
    if (i < n) R.lieux[i].q = q; else R.lieux[2 * (n - 1) - i].qr = q;
    T[i] = { ...T[i], q }; change = true;
  }
  return change ? S.itineraires(T.map(pt)) : brut;
}
function dessinerLieux() {
  $('retour').checked = R.retour; $('retourEtapes').checked = R.retourEtapes; $('surPlace').value = R.surPlace;
  $('blocSurPlace').hidden = !R.retour; $('blocRetourEtapes').hidden = !R.retour || R.lieux.length < 3;
  $('zoneLieux').disabled = !!suivi; // pas de modification des lieux pendant le suivi
  $('effacer').textContent = effaces ? 'Rétablir' : 'Tout effacer'; $('effacer').disabled = !effaces && R.lieux.length < 3 && !R.lieux.some(Boolean);
  const z = $('lieux'); z.replaceChildren();
  R.lieux.forEach((l, i) => {
    const fin = i === R.lieux.length - 1, etape = i > 0 && !fin, nom = i === 0 ? 'Départ' : fin ? 'Arrivée' : 'Étape';
    const d = document.createElement('div'); d.className = 'lieu';
    d.innerHTML = `<button type="button" class="poignee" title="Glisser pour changer l’ordre" aria-label="Déplacer : ${nom}${l ? ' ' + esc(l.nom) : ''}. Glisser, ou flèches haut et bas">⠿</button>${etape ? `<button type="button" class="mode" title="Via : passer par là sans s’arrêter. Arrêt : aller à l’adresse exacte." aria-label="${l && !l.via ? 'Arrêt' : 'Via'}, toucher pour changer">${l && !l.via ? 'Arrêt' : 'Via'}</button>` : `<label for="lieu${i}">${nom}</label>`}<input id="lieu${i}" autocomplete="off" placeholder="Ville ou adresse" aria-label="${nom}" value="${esc(l ? l.nom : '')}">` +
      `<button type="button" class="oter" aria-label="${etape ? 'Retirer cette étape' : fin ? 'Effacer l’arrivée' : 'Effacer le départ'}">✕</button>` + '<div class="sugg" hidden></div>';
    const inp = d.querySelector('input'), sg = d.querySelector('.sugg'); let t, n = 0;
    inp.oninput = () => {
      if (R.lieux[i]) { R.lieux[i] = null; garder(); aCalculer(); }
      if (effaces) { effaces = null; $('effacer').textContent = 'Tout effacer'; } $('effacer').disabled = false; clearTimeout(t); const q = inp.value.trim(), moi = ++n;
      if (q.length < 3) { sg.hidden = true; return; }
      t = setTimeout(async () => {
        let r; try { r = await S.chercher(q); } catch { r = null; }
        if (moi !== n) return;
        sg.innerHTML = r && r.length ? '' : `<p class="note" style="padding:0 12px">${r ? 'Aucun lieu trouvé.' : 'Recherche impossible, vérifie ta connexion.'}</p>`;
        (r || []).forEach(x => {
          const b = document.createElement('button'); b.type = 'button';
          b.innerHTML = `${esc(x.nom)}<small>${esc(x.detail)}</small>`;
          b.onclick = () => { n++; R.lieux[i] = { nom: x.nom, p: x.p, via: !!x.commune }; inp.value = x.nom; sg.hidden = true; garder(); const m = d.querySelector('.mode'); if (m) m.textContent = x.commune ? 'Via' : 'Arrêt'; aCalculer(); };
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
    if (etape) d.querySelector('.mode').onclick = () => {
      const x = R.lieux[i]; if (!x) return etat('Choisis d’abord un lieu. « Via » : passer par là sans s’arrêter. « Arrêt » : aller à l’adresse exacte.');
      x.via = !x.via; const calcule = actif >= 0; lieuxChanges();
      etat(`${x.nom} : ${x.via ? 'passage au plus direct, sans crochet ni arrêt' : 'arrêt à l’adresse exacte'}.${calcule ? ' Touche « Calculer l’itinéraire ».' : ''}`);
    };
    d.querySelector('.oter').onclick = () => {
      if (etape) R.lieux.splice(i, 1); else R.lieux[i] = null;
      lieuxChanges(); if (!etape) $('lieu' + i).focus();
    };
    glisser(d, i);
    z.append(d);
  });
}
let effaces = null; // lieux effacés d'un coup, pour pouvoir les rétablir
function lieuxChanges() { effaces = null; garder(); dessinerLieux(); aCalculer(); }
function deplacer(de, vers) {
  if (vers === de || vers < 0 || vers >= R.lieux.length) return false;
  R.lieux.splice(vers, 0, ...R.lieux.splice(de, 1)); lieuxChanges(); return true;
}
/* Changer l'ordre en tirant la poignée, au doigt ou à la souris (flèches haut et bas au clavier). */
function glisser(d, i) {
  const g = d.querySelector('.poignee'), z = $('lieux');
  g.onkeydown = e => {
    const pas = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (!pas) return;
    e.preventDefault(); if (deplacer(i, i + pas)) z.children[i + pas].querySelector('.poignee').focus();
  };
  g.onpointerdown = e => {
    if (e.button || !e.isPrimary) return;
    e.preventDefault(); if (document.activeElement) document.activeElement.blur();
    g.setPointerCapture(e.pointerId);
    const l = [...z.children], haut = l.map(x => x.offsetTop), pas = haut[1] - haut[0], y0 = e.clientY; let vers = i;
    z.classList.add('glisse'); d.classList.add('tenu');
    g.onpointermove = m => {
      const dy = Math.max(haut[0] - haut[i], Math.min(haut[l.length - 1] - haut[i], m.clientY - y0));
      vers = i + Math.round(dy / pas); d.style.transform = `translateY(${dy}px)`;
      l.forEach((x, k) => { if (k !== i) x.style.transform = k > i && k <= vers ? `translateY(${-pas}px)` : k < i && k >= vers ? `translateY(${pas}px)` : ''; });
    };
    const fin = garde => {
      g.onpointermove = g.onpointerup = g.onpointercancel = null; z.classList.remove('glisse'); d.classList.remove('tenu');
      if (!garde || !deplacer(i, vers)) l.forEach(x => { x.style.transform = ''; });
    };
    g.onpointerup = () => fin(true); g.onpointercancel = () => fin(false);
  };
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
/* L'ancien trajet ne correspond plus aux lieux affichés : on le retire, calcul en cours compris. */
function fermerTrajet() {
  ++jeton; ++calcul; routes = []; actif = -1; choix.clear(); marqueurs.clear();
  for (const c of [calque, calqueBornes, calqueTrafic]) c.clearLayers();
  $('resultats').hidden = $('liste').hidden = true; $('calculer').disabled = false;
}
function aCalculer() {
  if (actif < 0 && !$('calculer').disabled) return;
  fermerTrajet(); etat('Lieux modifiés : touche « Calculer l’itinéraire » pour mettre à jour le trajet.');
}
/* ---- Véhicule ---- */
function appliquerPerso() { M.definir('perso', { nom: 'Autre véhicule', batterie: R.perso.batterie, masse: 1900, cda: 0.68, ref: [130, R.perso.conso * 10], max: R.perso.kw }); }
function dessinerVoiture() {
  appliquerPerso();
  const v = Object.entries(M.VEHICULES).filter(([k]) => k !== 'perso');
  $('vehicule').innerHTML = v.map(([k, x]) => `<option value="${k}">${k === 'my25' ? 'Mon Xpeng G6' : esc(x.nom)}</option>`).join('') + '<option value="perso">Autre véhicule (à renseigner)</option>';
  $('vehicule').value = R.vehicule;
  $('autreVoiture').hidden = R.vehicule === 'my25';
  $('autreVoiture').querySelector('span').textContent = 'Calcul pour une autre voiture que la tienne. Ajuste la batterie au départ.';
  $('perso').hidden = R.vehicule !== 'perso';
  $('pBatterie').value = R.perso.batterie; $('pConso').value = R.perso.conso; $('pKw').value = R.perso.kw;
  $('correction').value = R.corrections[R.vehicule] || 0;
}
function changerVoiture(v) {
  R.vehicule = v; garder(); dessinerVoiture(); majConso();
  if (actif >= 0) { routes.forEach(r => { r.pr = null; }); $('auto').disabled ? afficher() : revoir(); }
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
  if (id.startsWith('lieu') || id.startsWith('mes') || id === 'cleTomtom' || id.startsWith('code')) return;
  if (id === 'retour' || id === 'retourEtapes') { R[id] = e.target.checked; garder(); dessinerLieux(); return aCalculer(); }
  if (id === 'vehicule') return changerVoiture(e.target.value);
  const borner = (el, d) => { const v = el.value === '' || isNaN(+el.value) ? d : Math.min(+el.max, Math.max(+el.min, +el.value)); el.value = v; return v; };
  if (id.startsWith('v-')) { const t = id.slice(2); R.vitesses[t] = borner(e.target, R.vitesses[t]); }
  else if (NUM.includes(id)) R[id] = borner(e.target, R[id]);
  else if (id === 'correction') R.corrections[R.vehicule] = borner(e.target, 0);
  else if (/^p[BCK]/.test(id)) { const k = id[1].toLowerCase() + id.slice(2); R.perso[k] = borner(e.target, R.perso[k]); appliquerPerso(); }
  else if (id === 'pluie') R.pluie = e.target.checked;
  else if (id === 'kwMin' || id === 'rayon' || id === 'surPlace') R[id] = +e.target.value;
  else return;
  garder(); majConso();
  if (actif < 0) return;
  // Distance et puissance changent la liste des bornes ; dans tous les cas les arrêts sont repensés.
  clearTimeout(attente);
  if (id === 'rayon' || id === 'kwMin') attente = setTimeout(() => ouvrir(actif), 900);
  else { routes.forEach(r => { r.pr = null; }); $('auto').disabled ? afficher() : revoir(); }
});
$('ajout-etape').onclick = () => {
  if (R.lieux.length >= 8) return etat('Six étapes au maximum.', true);
  R.lieux.splice(R.lieux.length - 1, 0, null); lieuxChanges(); $('lieu' + (R.lieux.length - 2)).focus();
};
$('effacer').onclick = () => {
  const avant = effaces ? null : R.lieux;
  R.lieux = effaces || [null, null]; lieuxChanges(); effaces = avant; dessinerLieux();
  etat(avant ? 'Départ, étapes et arrivée effacés. « Rétablir » les remet.' : '');
};
$('inverser').onclick = () => { R.lieux.reverse(); lieuxChanges(); };
$('position').onclick = () => {
  if (!navigator.geolocation) return etat('La position n’est pas disponible sur cet appareil.', true);
  etat('Recherche de ta position…');
  navigator.geolocation.getCurrentPosition(p => { etat(''); R.lieux[0] = { nom: 'Ma position', p: [p.coords.longitude, p.coords.latitude] }; lieuxChanges(); },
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
  if (suivi) arreterSuivi();
  oublierSuivi(); $('suivi').hidden = true;
  garder(); await calculer();
};
let replie = false;
/* ---- Circulation ---- */
const CLE_TT = 'itineraire-tomtom';
const cleTT = () => stock().getItem(CLE_TT) || '';
/* Départ : jour dans une liste, puis heure par quart d'heure */
const QUART = 15;
function jourChoisi() { // minuit du jour choisi, ou null pour « Maintenant »
  const v = $('jour').value; if (!v) return null;
  if (v === 'autre') { const [a, m, j] = $('date').value.split('-').map(Number); return j ? new Date(a, m - 1, j) : null; }
  const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + +v);
}
function departPrevu() { // null = maintenant
  const j = jourChoisi(); if (!j) return null;
  const m = +$('heureDep').value, t = new Date(j.getFullYear(), j.getMonth(), j.getDate(), Math.floor(m / 60), m % 60).getTime();
  return t > Date.now() + 60000 ? t : null;
}
function dessinerJours() {
  const d = new Date(), o = [['', 'Maintenant'], ['0', 'Aujourd’hui'], ['1', 'Demain']];
  for (let i = 2; i < 7; i++) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); o.push([String(i), x[0].toUpperCase() + x.slice(1)]); }
  o.push(['autre', 'Autre date…']);
  $('jour').innerHTML = o.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  $('date').min = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  dessinerHeures();
}
function dessinerHeures() {
  const v = $('jour').value, j = jourChoisi(), avant = $('heureDep').value, d = new Date();
  $('date').hidden = v !== 'autre'; $('aHeure').hidden = !j;
  if (!j) return;
  // Aujourd'hui : seulement les heures à venir
  const debut = j.toDateString() === d.toDateString() ? Math.ceil((d.getHours() * 60 + d.getMinutes() + 2) / QUART) * QUART : 0;
  let h = ''; for (let m = debut; m < 1440; m += QUART) h += `<option value="${m}">${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}</option>`;
  if (!h) { $('jour').value = '1'; return dessinerHeures(); } // plus de créneau aujourd'hui
  $('heureDep').innerHTML = h;
  $('heureDep').value = avant && +avant >= debut ? avant : String(Math.max(debut, 540));
}
let soucisTrafic = '';
async function lireTrafic(r) {
  if (!cleTT()) return;
  try { r.trafic = await S.trafic(cleTT(), r.tr, departPrevu()); soucisTrafic = ''; }
  catch (e) { r.trafic = null; soucisTrafic = e.message; }
  r.pr = null;
}
const txtRetard = m => (m >= 1 ? `+${duree(m)} de circulation` : 'circulation fluide');
async function relireTrafic() {
  if (!routes.length || !cleTT()) return;
  await Promise.all(routes.map(lireTrafic));
  if (actif >= 0) { dessinerIncidents(); afficher(); }
}
let attenteDepart;
$('quand').onchange = e => {
  e.stopPropagation(); if (e.target.id !== 'heureDep') dessinerHeures(); clearTimeout(attenteDepart);
  attenteDepart = setTimeout(async () => { // le jour et l'heure se choisissent l'un après l'autre
    if (actif < 0 || $('auto').disabled) return;
    const moi = jeton; afficher(); await relireTrafic(); if (moi !== jeton || actif < 0) return;
    revoir(); // les stations ouvertes dépendent de l'heure
  }, 800);
};
function txtDepart() {
  const t = departPrevu(); if (!t) return 'maintenant';
  const d = new Date(t), jour = x => new Date(x).setHours(0, 0, 0, 0), n = Math.round((jour(t) - jour(Date.now())) / 864e5);
  return `${n === 0 ? 'aujourd’hui' : (n === 1 ? 'demain, ' : 'le ') + d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à <b>${heure(t)}</b>`;
}
$('testerCle').onclick = async () => {
  const k = $('cleTomtom').value.trim(); if (!k) { stock().removeItem(CLE_TT); return etat('Clé retirée : la circulation n’est plus prise en compte.'); }
  etat('Test de la clé…');
  try { await S.tomtom(k, [[2.347, 48.859], [2.30, 48.87]]); stock().setItem(CLE_TT, k); etat('Clé valide : la circulation est maintenant prise en compte.'); relireTrafic(); }
  catch (e) { etat(`Clé non enregistrée : ${e.message}.`, true); }
};

const nomsRoutes = r => [...r.legs.flatMap(l => l.steps).reduce((m, s) => { const n = s.ref ? s.ref.split(';')[0] : ''; return n ? m.set(n, (m.get(n) || 0) + s.distance) : m; }, new Map())]
  .sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]).join(', ');
const versRoute = (r, infos) => ({ tr: M.lireTrajet(r), noms: nomsRoutes(r), ...infos });
let calcul = 0;
async function chercherVariantes(moi, kmVoulu) {
  const suivre = [];
  await S.variantes(trajet().map(pt), routes, (brut, infos) => {
    const r = versRoute(brut, infos); if (moi !== calcul) return r.tr;
    routes.push(r); dessinerTrace(true); afficher(); suivre.push(lireTrafic(r).then(() => { if (moi === calcul) afficher(); })); return r.tr;
  }).catch(() => {});
  await Promise.all(suivre);
  if (moi !== calcul || !kmVoulu) return;
  // Favori enregistré sur une variante : on la retrouve à sa longueur.
  const i = routes.findIndex(r => Math.abs(r.tr.km[r.tr.km.length - 1] - kmVoulu) < Math.max(1, kmVoulu * 0.005));
  if (i > 0) { arretsLien = arretsVoulus; choix.clear(); await ouvrir(i); }
}
/* Aller-retour : l'aller et le retour sont cherchés séparément, le retour peut donc prendre une autre route. */
async function tracer() {
  R.lieux.forEach(l => { delete l.q; delete l.qr; });
  const etapes = R.lieux.length > 2;
  if (!R.retour || (etapes && R.retourEtapes)) return parLieux(trajet());
  const [aller, retour] = await Promise.all([parLieux([...R.lieux]), S.itineraires([R.lieux[R.lieux.length - 1].p, R.lieux[0].p])]);
  const joindre = (a, b) => ({ legs: [...a.legs, ...b.legs] }), l = [joindre(aller[0], retour[0])];
  if (retour[1]) l.push(joindre(aller[0], retour[1])); else if (aller[1]) l.push(joindre(aller[1], retour[0]));
  return l;
}
let arretsVoulus = null;
async function calculer(kmVoulu) {
  const moi = ++jeton, lot = ++calcul; arretsVoulus = arretsLien;
  $('calculer').disabled = true; $('resultats').hidden = $('liste').hidden = true; actif = -1; choix.clear();
  etat('Calcul de l’itinéraire…');
  try {
    const brut = await tracer();
    if (moi !== jeton) return;
    routes = brut.slice(0, 2).map(r => versRoute(r));
    const pret = Promise.all(routes.map(lireTrafic)).then(() => { if (moi === jeton) return ouvrir(0); }).then(() => { if (lot === calcul) return chercherVariantes(lot, kmVoulu); });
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
  $('calculer').disabled = false;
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
    r.bornes = tout.flatMap(b => M.passages(r.tr, b.p, R.rayon * 1000).map((x, i, l) => ({ ...b, ...x, station: b.id, id: i ? `${b.id}~${i + 1}` : b.id, fois: l.length > 1 ? i + 1 : 0 }))).sort((a, b) => a.km - b.km);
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
  else if (r.bornes.length) choisies(r).length ? revoir(souci) : proposer(souci);
  else afficher();
}
const DETOUR_MAX = 20; // min : au-delà, c'est souvent l'aire du sens opposé
const visibles = r => r.bornes.filter(b => choix.has(b.id) || (b.kw >= R.kwMin && b.detourMin <= DETOUR_MAX));
function profil(r) {
  if (r.pr) return r.pr;
  r.pr = M.profil(r.tr, r.relief && r.relief.points, conditions(), r.trafic);
  if (R.retour) { r.pr.demi = placesEtapes(r)[R.lieux.length - 2]; r.pr.pause = R.surPlace * 60000; } // demi-tour, et temps passé sur place
  return r.pr;
}
const choisies = r => r.bornes.filter(b => choix.has(b.id)).map(b => ({ ...b, ...choix.get(b.id) }));

/* ---- État en direct ---- */
async function lireEtat(r, age) {
  try { direct = await S.direct(new Set(r.bornes.flatMap(b => (b.groupes || []).flatMap(g => g.pdc))), age); }
  catch { direct = { erreur: true }; }
  r.bornes.forEach(b => { b.etat = direct.points ? M.etatStation(b, direct.points) : null; });
}
const heure = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
/* Camembert : vert libre, orange occupé, rouge hors service, gris sans info. Le texte à côté dit la même chose. */
function camembert(e) {
  if (!e) return '<i class="cam"></i>';
  let a = 0; const parts = [[e.libres, '#2E9E5B'], [e.occupes, '#F08C1A'], [e.hs, '#C62828'], [e.inconnus, '#B9BDB9']].filter(x => x[0] > 0)
    .map(([n, c]) => { const d = a; a += n / e.total * 100; return `${c} ${d.toFixed(1)}% ${a.toFixed(1)}%`; });
  return `<i class="cam" style="background:conic-gradient(${parts.join(',')})"></i>`;
}
// Heure, précédée du jour si ce n'est pas celui du départ
const heureJour = (t, depart) => (new Date(t).toDateString() === new Date(depart).toDateString() ? '' : new Date(t).toLocaleDateString('fr-FR', { weekday: 'long' }) + ' à ') + heure(t);
function txtEtat(b) {
  const e = b.etat;
  const h = (b.indispo === 'ferme' ? `<small class="rouge"><b>Fermée à ton passage, vers ${heure(b.passage)}</b></small>` : '') + (b.horaires ? `<small>Ouverte ${M.txtHoraires(b.horaires)}</small>` : '');
  if (!e) return `<small class="dispo">${camembert(null)}<span>état non communiqué</span></small>${h}`;
  const j = (Date.now() - e.maj) / 864e5, vieux = j > 1 ? ` (donnée d’il y a ${Math.round(j)} j)` : `, depuis ${heure(e.maj)}`;
  if (e.enPanne && !M.ouverte(b.horaires, Date.now())) return `<small class="dispo">${camembert(null)}<span>fermée en ce moment</span></small>${h}`;
  if (e.enPanne) return `<small class="dispo rouge">${camembert(e)}<span>aucun point en service (panne ou parking fermé)${vieux}</span></small>${h}`;
  const l = [];
  if (e.libres || e.occupes) l.push(`${e.libres} libre${e.libres > 1 ? 's' : ''} sur ${e.total}`);
  if (e.hs) l.push(`${e.hs} HS`);
  if (e.inconnus) l.push(`${e.inconnus} sans info`);
  return `<small class="dispo ${e.libres ? 'vert' : 'orange'}">${camembert(e)}<span>${b.passage - Date.now() > LOIN ? 'en ce moment : ' : ''}${l.join(', ')}${j > 1 ? vieux : ''}</span></small>${h}`;
}
async function actualiser(age) {
  const r = routes[actif]; if (!r || !r.bornes || !r.bornes.length) return;
  $('actualiser').disabled = true;
  await lireEtat(r, age);
  $('actualiser').disabled = false;
  if (r === routes[actif]) afficher();
}
$('actualiser').onclick = () => actualiser(15000);
/* ---- Économie : rien ne tourne quand l'application n'est pas à l'écran ----
   Un relevé pèse 2 Mo : toutes les 10 min, et plus rien après 30 min sans toucher l'écran. Pendant le suivi, c'est lui qui s'en charge. */
const RELEVE_MS = 600000, INACTIF_MS = 1800000;
let minuteur = null, touche = Date.now();
for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { touche = Date.now(); }, { passive: true });
function veiller() {
  clearInterval(minuteur); minuteur = null;
  if (suivi) { clearInterval(suivi.minuteur); suivi.minuteur = null; }
  localiser(!document.hidden);
  if (document.hidden) return noterSuivi();
  minuteur = setInterval(() => { if (!suivi && Date.now() - touche < INACTIF_MS) actualiser(RELEVE_MS - 60000); }, RELEVE_MS);
  if (suivi) suivi.minuteur = setInterval(pointer, SUIVI_MS);
}
document.addEventListener('visibilitychange', () => {
  veiller();
  if (document.hidden) return;
  touche = Date.now();
  if (suivi) { garderEcran(); pointer(); } else actualiser(RELEVE_MS - 60000);
});

/* Heure de passage à chaque station, et ce qui empêche d'y charger : 'ferme', 'panne' ou ''.
   L'état lu maintenant ne dit rien d'un passage dans plus de 3 h, sauf une panne déjà ancienne. */
const LOIN = 3 * 36e5;
const attentes = (pr, arrets, km) => arrets.filter(a => a.borne.km < km).reduce((m, a) => m + a.minutes + M.ARRET_FIXE + (a.borne.detourMin || 0), 0) * 60000;
const depuisDepart = (pr, arrets, km) => M.interp(pr.km, pr.heures, km) * 36e5 + attentes(pr, arrets, km) + (pr.pause && km > pr.demi ? pr.pause : 0);
function annoter(r, pr) {
  const arrets = M.simuler(pr, choisies(r), conditions()).arrets, t0 = (suivi && suivi.origine) || departPrevu() || Date.now();
  r.bornes.forEach(b => {
    const t = b.passage = t0 + depuisDepart(pr, arrets, b.km) + (b.detourMin || 0) * 30000;
    const ferme = !M.ouverte(b.horaires, t) || !M.ouverte(b.horaires, t + 15 * 60000);
    const panne = b.etat && b.etat.enPanne && M.ouverte(b.horaires, Date.now()) && (t - Date.now() < LOIN || Date.now() - b.etat.maj > 864e5);
    b.indispo = ferme ? 'ferme' : panne ? 'panne' : '';
  });
}
function candidates(r, pr) {
  const dans = b => (b.passage - Date.now()) / 36e5;
  // Stations fermées ou en panne écartées. Réseau d'appoint, station pleine atteinte dans les 2 h ou points HS : retenus seulement si le gain dépasse le malus.
  return visibles(r).filter(b => b.kw >= R.kwMin && !b.indispo && !(r.refus && r.refus.has(b.id))).map(b => ({ ...b,
    malus: (R.appoint.includes(b.op) ? MALUS : 0) + (b.etat && b.etat.occupes && !b.etat.libres && dans(b) < 2 ? MALUS : 0) + (b.etat && !(b.etat.enPanne && !M.ouverte(b.horaires, Date.now())) ? 10 * b.etat.hs / b.etat.total : 0) }));
}
/* Choisit les arrêts. garde : arrêts à conserver ; les autres sont cherchés après le km `depuis`. Renvoie le plan, ou null sans rien changer. */
function planifier(r, garde, depuis, malusArret, reglages = new Map()) {
  const pr = profil(r), anciens = new Map(choix), exclus = new Set(garde.map(b => b.id)), poser = l => { choix.clear(); l.forEach(b => choix.set(b.id, anciens.get(b.id) || AUTO())); };
  const impose = garde.map(b => ({ ...b, impose: true })); let plan;
  // Les recharges décalent les passages : si une station retenue se révèle fermée à l'heure réelle, on recommence sans elle.
  for (let i = 0; i < 6; i++) {
    poser(garde); annoter(r, pr);
    plan = M.planAuto(pr, [...impose, ...candidates(r, pr).filter(b => b.km > depuis && !exclus.has(b.id)).map(b => ({ ...b, ...reglages.get(b.id) }))], { ...conditions(), malusArret });
    if (!plan) { choix.clear(); anciens.forEach((v, k) => choix.set(k, v)); return null; }
    poser(plan); if (!reglages.size) plan.forEach(b => b.impose || choix.set(b.id, AUTO()));
    annoter(r, pr);
    const f = r.bornes.filter(b => choix.has(b.id) && b.indispo && !garde.some(g => g.id === b.id)); if (!f.length) break;
    f.forEach(b => exclus.add(b.id));
  }
  return plan;
}
/* Durée totale et arrivée du trajet affiché, avec l'écart par rapport à `minutes` */
const simulation = () => M.simuler(profil(routes[actif]), choisies(routes[actif]), conditions());
function txtDuree(minutes) {
  const s = simulation(), d = Math.round(s.minutes) - Math.round(minutes), t0 = departPrevu() || Date.now();
  if (!s.ok) return 'Attention, la batterie ne suffit pas : vois le résumé.';
  return `Durée totale ${duree(s.minutes)}${d ? ` (${d > 0 ? '+' : '−'}${duree(Math.abs(d))})` : ', inchangée'}, ${R.retour ? 'retour' : 'arrivée'} vers ${heureJour(t0 + s.minutes * 60000 + (profil(routes[actif]).pause || 0), t0)}.`;
}
function bilan(avant, plan, sinon, minutes) {
  const noms = l => l.map(b => b.nom).join(', '), moins = avant.filter(b => !choix.has(b.id)), plus = plan.filter(b => !avant.some(a => a.id === b.id));
  etat([[moins.length && `Arrêt${moins.length > 1 ? 's' : ''} retiré${moins.length > 1 ? 's' : ''} : ${noms(moins)}.`, plus.length && `Ajouté${plus.length > 1 ? 's' : ''} : ${noms(plus)}.`].filter(Boolean).join(' ') || sinon, minutes == null ? '' : ' ' + txtDuree(minutes)].join(''));
}
const regle = b => b.cible != null || b.min != null || b.voulu; // arrêt réglé ou coché à la main
/* Un niveau a été changé à l'arrêt `id` : les arrêts jusqu'à lui restent, ainsi que ceux cochés à la main ; la suite est replanifiée.
   Charger plus, c'est vouloir s'arrêter moins : un arrêt de plus doit faire gagner au moins 15 min. */
function replanifier(id, minutes) {
  const r = routes[actif], km = r.bornes.find(b => b.id === id).km, avant = choisies(r);
  const plan = planifier(r, avant.filter(b => b.km <= km || b.voulu), km, MALUS, new Map(choix));
  afficher();
  if (!plan) return etat('Avec ce niveau, aucune suite d’arrêts ne convient : les arrêts n’ont pas été changés.', true);
  bilan(avant, plan, plan.some(b => b.km > km) ? 'Itinéraire recalculé : les arrêts suivants restent utiles.' : 'Itinéraire recalculé.', minutes);
}
/* Un réglage général a changé : les arrêts sont repensés, sauf ceux réglés à la main et, pendant le suivi, ceux déjà passés. */
function revoir(souci) {
  const r = routes[actif], avant = choisies(r), depuis = suivi && suivi.km ? suivi.km : -1, garde = avant.filter(b => regle(b) || b.km <= depuis);
  const plan = planifier(r, garde, depuis, garde.length ? MALUS : 0);
  afficher();
  if (!plan) return etat('Avec ces réglages, aucun enchaînement de bornes ne convient : les arrêts n’ont pas été changés. Ajoute un réseau, élargis la distance ou baisse les niveaux demandés.', true);
  if (souci) return etat(souci, true);
  bilan(avant, plan, garde.length ? 'Itinéraire recalculé, tes arrêts réglés à la main sont conservés.' : 'Itinéraire recalculé : mêmes arrêts.');
}
function proposer(souci) {
  choix.clear(); routes[actif].refus = null;
  const plan = planifier(routes[actif], [], -1, 0);
  afficher();
  if (!plan) etat('Aucun enchaînement de bornes ne permet ce trajet avec ces réglages. Ajoute un opérateur, élargis la distance ou augmente la recharge maximale.', true);
  else etat(souci || '', true);
}
$('auto').onclick = () => proposer();
$('vider').onclick = () => { choix.clear(); if (routes[actif]) routes[actif].refus = null; etat(''); afficher(); };
/* Une borne est cochée ou décochée : les autres arrêts et la durée sont recalculés aussitôt.
   Une borne retirée n'est plus proposée, jusqu'au prochain calcul ou « Proposer les arrêts ». */
function basculer(id) {
  const r = routes[actif], avant = choisies(r), minutes = simulation().minutes, ajout = !choix.has(id), nom = r.bornes.find(b => b.id === id).nom;
  const ligne = () => document.querySelector(`.borne[data-id="${CSS.escape(id)}"]`), l = ligne(), haut = l && l.getBoundingClientRect().top, focus = l && l.contains(document.activeElement);
  r.refus = r.refus || new Set();
  if (ajout) { choix.set(id, { ...AUTO(), voulu: true }); r.refus.delete(id); } else { choix.delete(id); r.refus.add(id); }
  let plan = null; const pret = !$('auto').disabled;
  if (pret) {
    const depuis = suivi && suivi.km ? suivi.km : -1, garde = choisies(r).filter(b => regle(b) || b.km <= depuis);
    plan = planifier(r, garde, depuis, garde.length ? MALUS : 0);
  }
  afficher();
  // Le résumé change de hauteur : la borne touchée reste sous le doigt.
  const n = ligne(); if (n && haut != null) { (matchMedia('(max-width: 860px)').matches ? window : $('panneau')).scrollBy({ top: n.getBoundingClientRect().top - haut, behavior: 'instant' }); if (focus) n.querySelector('input').focus({ preventScroll: true }); }
  if (!pret) return etat('');
  if (!plan) return etat(`${ajout ? 'Arrêt ajouté' : 'Arrêt retiré'} : ${nom}. Aucune suite d’arrêts ne convient avec ce choix. ${txtDuree(minutes)}`, true);
  bilan(avant, plan, '', minutes);
}

/* ---- Affichage ---- */
const calqueTrafic = L.layerGroup().addTo(carte);
function dessinerIncidents() {
  calqueTrafic.clearLayers(); const r = routes[actif]; if (!r || !r.trafic) return;
  r.trafic.incidents.forEach(x => {
    const a = M.indiceAu(r.tr.km, x.km0), b = Math.max(a + 1, M.indiceAu(r.tr.km, x.km1));
    L.polyline(r.tr.pts.slice(a, b + 1).map(ll), { color: x.min >= 10 || x.cause === 'accident' ? '#C62828' : '#E57373', weight: 8 }).bindTooltip(esc(txtIncident(x))).addTo(calqueTrafic);
  });
}
const txtIncident = (x, ici) => `${x.cause[0].toUpperCase() + x.cause.slice(1)} ${ici === undefined ? 'au km ' + nb(x.km0) : 'dans ' + nb(Math.max(0, x.km0 - ici)) + ' km'}${x.min >= 1 ? ', +' + duree(x.min) : ''}`;
/* Le trait vert passe par les bornes choisies : autour de chaque arrêt, il suit la vraie route jusqu'à la borne et retour.
   Mêmes 15 km avant et après que pour le calcul du détour, sans dépasser l'arrêt ou l'étape d'à côté. */
let trait = null, traitDetour = null, tracage = 0;
/* Morceaux du crochet à plus de 40 m de la route directe : c'est le détour, tracé en orange. */
function morceaux(tr, c, a, z) {
  const i = Math.max(0, M.indiceAu(tr.km, a) - 1), j = M.indiceAu(tr.km, z) + 2, bout = { pts: tr.pts.slice(i, j), km: tr.km.slice(i, j) };
  const hors = c.map(p => M.projeter(bout, p).ecart > 40), res = [];
  for (let k = 0; k < c.length; k++) if (hors[k]) { const d = k; while (hors[k + 1]) k++; res.push(c.slice(Math.max(0, d - 1), k + 2)); }
  return res;
}
async function tracerArrets() {
  const r = routes[actif], moi = ++tracage; if (!r || !trait) return;
  const total = r.tr.km[r.tr.km.length - 1], l = choisies(r), reperes = [0, ...placesEtapes(r), total]; r.crochets = r.crochets || new Map();
  const troncons = l.map((b, i) => {
    const a = Math.max(b.km - 15, i ? (l[i - 1].km + b.km) / 2 : 0, ...reperes.filter(k => k <= b.km)), z = Math.min(b.km + 15, i < l.length - 1 ? (l[i + 1].km + b.km) / 2 : total, ...reperes.filter(k => k > b.km));
    return { b, a, z, cle: [b.id, a.toFixed(1), z.toFixed(1)].join() };
  });
  const poser = () => {
    const pts = [], orange = []; let k = 0;
    for (const t of troncons) {
      const x = r.crochets.get(t.cle); if (!x) continue;
      const c = x.pts; if (!sansDetour(t.b)) orange.push(...x.detour);
      const i = M.indiceAu(r.tr.km, t.a), j = M.indiceAu(r.tr.km, t.z);
      for (; k <= i; k++) pts.push(r.tr.pts[k]);
      for (const p of c) pts.push(p); k = Math.max(k, j);
    }
    for (; k < r.tr.pts.length; k++) pts.push(r.tr.pts[k]);
    trait.setLatLngs(pts.map(ll)); traitDetour.setLatLngs(orange.map(o => o.map(ll)));
  };
  poser();
  if ($('auto').disabled) return; // calcul en cours : les arrêts peuvent encore changer
  for (const t of troncons.filter(x => !r.crochets.has(x.cle))) {
    const c = await S.crochet(M.pointAu(r.tr, t.a), t.b.p, M.pointAu(r.tr, t.z)).catch(() => null);
    if (c) r.crochets.set(t.cle, { pts: c, detour: morceaux(r.tr, c, t.a, t.z) });
    if (moi !== tracage) return;
    if (c) poser();
  }
}
function dessinerTrace(garderVue) {
  calque.clearLayers();
  routes.forEach((r, i) => { if (i !== actif) L.polyline(r.tr.pts.map(ll), { color: '#7C8A88', weight: 4, opacity: .7 }).on('click', () => ouvrir(i)).addTo(calque); });
  const t = trait = L.polyline(routes[actif].tr.pts.map(ll), { color: '#0F6E6E', weight: 6, opacity: .85 }).addTo(calque);
  R.lieux.forEach(l => l && L.circleMarker(ll(l.p), { radius: 7, color: '#1E2B2B', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(esc(l.nom)).addTo(calque));
  traitDetour = L.polyline([], { color: '#FF6A00', weight: 7, opacity: 1 }).bindTooltip('Détour pour recharger').addTo(calque);
  dessinerIncidents(); tracerArrets();
  if (!garderVue) carte.fitBounds(t.getBounds(), { padding: [30, 30] });
}
const sansDetour = b => b.detourKm < 0.3 && b.detourMin < 1;
const txtDetour = b => sansDetour(b) ? 'sans détour' : `${b.estime ? '≈ ' : ''}+${nb(b.detourKm, 1)} km, +${Math.round(b.detourMin)} min`;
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

const passage = b => R.retour && routes[actif] && routes[actif].pr ? (b.km <= routes[actif].pr.demi ? ', aller' : ', retour') : (b.fois ? ` (${b.fois === 1 ? '1er' : b.fois + 'e'} passage)` : '');
const jumelles = (r, b) => (b.fois ? r.bornes.filter(x => x.station === b.station && x.fois) : [b]);
/* Fiche d'une station : au survol sur PC, au toucher sur téléphone */
function fiche(b, bouton) {
  const d = document.createElement('div'); d.className = 'fiche';
  const groupes = (b.groupes || [{ kw: b.kw, pdc: [] }]).map(g => {
    const e = direct && direct.points && g.pdc.length ? M.etatStation(g, direct.points) : null, n = g.pdc.length || b.nb;
    const dispo = !e ? (n ? `${n} point${n > 1 ? 's' : ''}, état non communiqué` : 'état non communiqué')
      : e.enPanne ? (M.ouverte(b.horaires, Date.now()) ? '<span class="rouge">panne ou parking fermé</span>' : 'fermée en ce moment') : `<b>${e.libres} libre${e.libres > 1 ? 's' : ''}</b> sur ${e.total}${e.hs ? `, ${e.hs} HS` : ''}${e.inconnus ? `, ${e.inconnus} sans info` : ''}`;
    return `<li>${camembert(e && e.enPanne && !M.ouverte(b.horaires, Date.now()) ? null : e)} ${puce(g.kw)} ${dispo}</li>`;
  }).join('');
  d.innerHTML = `<h3>${logo(b)}<span>${titre(b)}</span></h3><p class="adr">${esc(propre(b.adresse))}</p><ul>${groupes}</ul>
    ${b.indispo === 'ferme' ? `<p class="rouge"><b>Fermée à ton passage, vers ${heure(b.passage)}</b></p>` : ''}${b.horaires ? `<p>Ouverte ${M.txtHoraires(b.horaires)}</p>` : ''}
    <p>${txtDetour(b)}${b.etat && Date.now() - b.etat.maj > 864e5 ? `. Donnée d’il y a ${Math.round((Date.now() - b.etat.maj) / 864e5)} j` : ''}</p>
    <p><b>Sans abonnement :</b> ${esc(M.TARIFS[b.op])}<br><span class="note">Repère pour ce réseau, ${M.TARIFS_DATE}. Le prix de la station peut différer.</span></p>`;
  if (!entiere(b.adresse)) adresse(b).then(a => { d.querySelector('.adr').textContent = a; });
  if (bouton) {
    jumelles(routes[actif], b).forEach(y => {
      const x = document.createElement('button'); x.type = 'button'; x.textContent = (choix.has(y.id) ? 'Retirer cet arrêt' : 'M’arrêter ici') + (y.fois ? (R.retour ? passage(y) : `, km ${nb(y.km)}`) : '');
      x.onclick = () => { carte.closePopup(); basculer(y.id); }; d.append(x, ' ');
    });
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
  const c = conditions(), pr = profil(r); annoter(r, pr);
  const s = M.simuler(pr, choisies(r), c), conso = pr.energie[pr.energie.length - 1];
  $('variantes').hidden = routes.length < 2; $('variantes').replaceChildren(...routes.map((x, i) => {
    const p = profil(x), b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', i === actif);
    const infos = [x.sansPeage && 'sans péage', `${nb(p.energie[p.energie.length - 1] / p.total * 100, 1)} kWh/100`, x.trafic && txtRetard(x.trafic.retard)].filter(Boolean).join(', ');
    b.innerHTML = `<span>${i + 1}. ${esc(x.noms || 'Trajet ' + (i + 1))}<small>${infos}</small></span><span>${nb(p.total)} km<br>${duree(p.heures[p.heures.length - 1] * 60)}</span>`;
    b.onclick = () => { if (i !== actif) { choix.clear(); ouvrir(i); } }; return b;
  }));
  const parts = M.TYPES.filter(t => pr.parType[t] >= 0.5).map(t => `${NOMS[t].toLowerCase()} ${nb(pr.parType[t])} km`).join(', ');
  const chiffre = (v, l) => `<div><b>${v}</b><span>${l}</span></div>`;
  $('synthese').innerHTML = `<div class="chiffres">${chiffre(duree(s.minutes), 'durée totale')}${chiffre(nb(pr.total + s.kmDetour) + ' km', 'distance')}${chiffre(nb(conso / pr.total * 100, 1), 'kWh/100 km')}
    ${chiffre(duree(s.charge), `de recharge, ${s.arrets.length} arrêt${s.arrets.length > 1 ? 's' : ''}`)}${chiffre(s.detour < 1 ? 'aucun' : duree(s.detour), 'de détour')}${chiffre(s.socFinal < 0 ? '0 %' : nb(s.socFinal) + ' %', 'à l’arrivée')}</div>
    <p>Départ ${txtDepart()}, ${R.retour ? 'retour' : 'arrivée'} vers <b>${heureJour((departPrevu() || Date.now()) + s.minutes * 60000 + (pr.pause || 0), departPrevu() || Date.now())}</b>.</p>
    <p>${r.trafic ? (departPrevu() ? 'Prévision d’après les habitudes : ' + txtRetard(r.trafic.retard) + '.' : txtRetard(r.trafic.retard)[0].toUpperCase() + txtRetard(r.trafic.retard).slice(1) + `, relevé à ${heure(r.trafic.lu)}.`) : cleTT() ? (soucisTrafic ? 'Circulation non prise en compte : ' + esc(soucisTrafic) : 'Lecture de la circulation…') : 'Circulation non prise en compte : ajoute ta clé dans « Circulation ».'}</p>
    ${r.trafic && r.trafic.incidents.length ? `<ul>${[...r.trafic.incidents].sort((a, b) => b.min - a.min).slice(0, 5).sort((a, b) => a.km0 - b.km0).map(x => `<li>${esc(txtIncident(x))}</li>`).join('')}</ul>` : ''}
    <p class="note">${parts}${r.relief ? `, ${nb(pr.montee)} m de montée` : ''}.</p>`;
  const fail = s.arrets.find(a => a.bas), panne = s.arrets.find(a => a.borne.indispo);
  if (!s.ok) $('synthese').innerHTML += `<p class="alerte">${fail ? `Batterie trop basse en arrivant à ${titre(fail.borne)} (${fail.arrivee < 0 ? 'panne avant la borne' : nb(fail.arrivee) + ' %'}).`
    : s.socFinal < 0 ? 'Panne avant l’arrivée.' : `Arrivée à ${nb(s.socFinal)} %, sous les ${R.socArrivee} % demandés.`} Ajoute un arrêt ou recharge davantage.</p>`;

  if (panne) $('synthese').innerHTML += `<p class="alerte">${titre(panne.borne)} ${panne.borne.indispo === 'ferme' ? `sera fermée à ton passage, vers ${heure(panne.borne.passage)}` : 'est signalée hors service'}. Choisis une autre borne ou touche « Proposer les arrêts ».</p>`;

  const ol = document.createElement('ol'), pct = x => Math.max(0, Math.min(100, x));
  const li = h => { const e = document.createElement('li'); e.innerHTML = h; ol.append(e); return e; };
  li(`<b>${esc(R.lieux[0]?.nom ?? 'Départ')}</b><p class="note">Départ à ${R.socDepart} %</p>`);
  // Étapes saisies, remises à leur place entre les bornes
  const places = placesEtapes(r), via = trajet().slice(1, -1).map((l, i) => ({ l, km: places[i], demi: R.retour && i === R.lieux.length - 2 }));
  const t0 = departPrevu() || Date.now(), surPlace = km => { const t = t0 + depuisDepart(pr, s.arrets, km); return `Sur place au km ${nb(km)}, vers ${heureJour(t, t0)}${pr.pause ? `. Départ pour le retour vers ${heureJour(t + pr.pause, t0)}` : ''}`; };
  const etapes = km => { while (via.length && via[0].km <= km) { const v = via.shift(); liens(li(`<b>${esc(v.l.nom)}</b><p class="note">${v.demi ? surPlace(v.km) : (v.l.via ? 'Passage, sans arrêt, au km ' : 'Étape au km ') + nb(v.km)}</p>`), pt(v.l), async () => v.l.nom); } };
  s.arrets.forEach((a, i) => {
    const b = a.borne; etapes(b.km);
    const opts = (l, x) => l.map(v => `<option ${x === v ? 'selected' : ''} value="${v}">${v} %</option>`).join('');
    const e = li(`<b>${logo(b)}<span>${i + 1}. ${titre(b)}</span></b>
      <p class="note">Au km ${nb(b.km)}${passage(b)}, après ${duree(a.a)}. ${txtPoints(b)}, ${txtDetour(b)}</p>
      <p>${txtEtat(b)}</p>
      <div class="jauge"><i class="reste" style="left:0;width:${pct(a.arrivee)}%"></i><i class="plus" style="left:${pct(a.arrivee)}%;width:${pct(a.depart) - pct(a.arrivee)}%"></i></div>
      <p>${a.arrivee < 0 ? '<span class="rouge">Batterie vide avant la borne</span>' : `De ${nb(a.arrivee)} à <b>${nb(a.depart)} %</b> en ${duree(a.minutes)}`} (${nb(a.kwh)} kWh)</p>
      ${M.simuler(pr, choisies(r).filter(x => x.id !== b.id), c).ok ? '<p class="note">Arrêt facultatif : le trajet passe aussi sans lui.</p>' : a.minutes < 0.5 ? '<p class="note">Tu arrives déjà au niveau demandé : pas de recharge ici.</p>' : ''}
      <div class="cibles"><label class="cible">Arriver avec au moins <select data-k="min"><option value="">${R.socMin} % (réglage)</option>${opts([5, 10, 15, 20, 25, 30, 40, 50], b.min)}</select></label>
      <label class="cible">Repartir avec <select data-k="cible"><option value="">le nécessaire</option>${opts([30, 40, 50, 60, 70, 80, 90, 100], b.cible)}</select></label></div>`);
    liens(e, b.p, () => adresse(b));
    const x = document.createElement('button'); x.type = 'button'; x.textContent = 'Retirer'; x.setAttribute('aria-label', `Retirer l’arrêt ${b.nom}`); x.onclick = () => basculer(b.id); e.querySelector('.liens').append(x);
    e.querySelectorAll('select').forEach(x => { x.onchange = () => { const minutes = simulation().minutes; choix.get(b.id)[x.dataset.k] = x.value ? +x.value : null; $('auto').disabled ? afficher() : replanifier(b.id, minutes); }; });
  });
  etapes(Infinity);
  const T = trajet(), fin = T[T.length - 1], liFin = li(`<b>${esc(fin?.nom ?? 'Arrivée')}</b><p class="note">Arrivée à ${nb(Math.max(0, s.socFinal))} %, après ${duree(s.minutes)}</p>`);
  if (fin) liens(liFin, fin.p, async () => fin.nom);
  $('deroule').replaceChildren(ol);
  afficherBornes(r, pr, c); tracerArrets(); lienMaps(r, s); historiser(pr, s);
  $('sources').textContent = (r.relief ? (r.relief.part < 0.98 ? 'Relief pris en compte sur la partie française seulement. ' : '') : r.relief === null ? 'Relief indisponible : consommation calculée à plat. ' : '') +
    `État des bornes : base nationale transport.data.gouv.fr, tel que publié par les opérateurs. Il décrit l’instant présent, pas l’heure de ton passage. Durées calculées avec tes vitesses moyennes, plus ${M.ARRET_FIXE} min par arrêt${r.trafic ? ' et les retards de circulation TomTom' : ', sans circulation'}.`;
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
    l.dataset.id = b.id;
    l.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''}>${logo(b)}<span>${R.pref.includes(b.op) ? '★ ' : ''}${titre(b)}<small>km ${nb(b.km)}${passage(b)}, ${txtPoints(b)}</small>${txtEtat(b)}<button type="button" class="voir">Voir sur la carte</button></span>
      <span class="det">${txtDetour(b)}<small class="${soc < R.socMin ? 'rouge' : ''}">${soc < 0 ? 'hors de portée' : 'arrivée à ' + nb(soc) + ' %'}</small></span>`;
    l.querySelector('input').onchange = () => basculer(b.id);
    // La station est signalée aussitôt ; la carte ne se déplace qu'après 3 s de survol. Rien au toucher, qui simule un survol.
    let vise, deplace; const survol = matchMedia('(hover: hover)').matches;
    l.onmouseenter = () => { if (survol) { vise = setTimeout(() => viser(b, true), 150); deplace = setTimeout(() => recentrer(b), 3000); } };
    l.onmouseleave = () => { clearTimeout(vise); clearTimeout(deplace); viser(b, false); };
    l.querySelector('input').onfocus = e => { if (e.target.matches(':focus-visible')) viser(b, true); }; l.querySelector('input').onblur = () => viser(b, false);
    l.querySelector('.voir').onclick = e => { // téléphone : pas de survol
      e.preventDefault(); centrer(false); ouvrirPlein();
      carte.setView(ll(b.p), Math.max(12, carte.getZoom()), { animate: false }); marqueurs.get(b.id).openPopup();
    };
    $('bornes').append(l);
    if (b.fois && marqueurs.has(jumelles(r, b)[0].id)) return marqueurs.set(b.id, marqueurs.get(jumelles(r, b)[0].id)); // un seul repère par station
    const deux = jumelles(r, b), pris = deux.some(x => choix.has(x.id));
    const m = L.marker(ll(b.p), { icon: L.divIcon({ className: `st ${M.couleur(b.kw)}${pris ? ' on' : ''}${deux.every(x => x.indispo) ? ' hs' : ''}`, iconSize: [34, 44], iconAnchor: [17, 17], popupAnchor: [0, -16], tooltipAnchor: [20, 0],
      html: `<i>${logo(b)}</i><b>${nb(b.kw)}</b>` }), zIndexOffset: pris ? 500 : 0, riseOnHover: true, alt: `${b.opNom} ${b.nom}, ${b.kw} kW` }).addTo(calqueBornes);
    deux.forEach(x => marqueurs.set(x.id, m));
    // Sur écran tactile, seule la fiche ouverte au toucher sert.
    if (matchMedia('(hover: hover)').matches) m.bindTooltip(() => fiche(b), { opacity: 1 });
    m.bindPopup(() => fiche(b, true), { minWidth: 270 });
    m.on('popupopen', () => m.closeTooltip());
  });
}
function lienMaps(r, s) {
  const f = p => p[1].toFixed(6) + ',' + p[0].toFixed(6), L0 = trajet().filter(Boolean);
  if (L0.length < 2) return;
  const places = M.placer(r.tr, L0.slice(1, -1).map(pt)), via = [...L0.slice(1, -1).map((l, i) => ({ km: places[i], p: pt(l), nom: l.nom })), ...s.arrets.map(a => ({ km: a.borne.km, p: a.borne.p, nom: a.borne.nom }))].sort((a, b) => a.km - b.km);
  const etapesABRP = [{ nom: L0[0].nom, p: L0[0].p }, ...via, { nom: L0[L0.length - 1].nom, p: L0[L0.length - 1].p }];
  $('abrp').href = 'https://abetterrouteplanner.com/?destinations=' + encodeURIComponent(JSON.stringify(etapesABRP.map(e => ({ address: e.nom, lat: +e.p[1].toFixed(6), lon: +e.p[0].toFixed(6) }))));
  // Waze n'accepte qu'une destination par lien : on part vers le premier arrêt.
  $('waze').href = lienWaze(via.length ? via[0].p : L0[L0.length - 1].p);
  $('waze').textContent = via.length ? 'Waze jusqu’au 1er arrêt' : 'Waze';
  $('gmaps').href = `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${f(L0[0].p)}&destination=${f(L0[L0.length - 1].p)}` + (via.length ? '&waypoints=' + encodeURIComponent(via.map(v => f(v.p)).join('|')) : '');
}

/* ---- Suivi en route : circulation relue toutes les 3 min tant que l'application est à l'écran ---- */
let suivi = null;
const SUIVI_MS = 180000, GAIN_MIN = 5;
const positionActuelle = () => new Promise((ok, ko) => navigator.geolocation.getCurrentPosition(p => ok([p.coords.longitude, p.coords.latitude]), () => ko(new Error('position introuvable, autorise la localisation')), { enableHighAccuracy: true, timeout: 20000, maximumAge: 15000 }));
async function garderEcran() {
  const s = suivi; if (!s || !navigator.wakeLock) return;
  try {
    const v = await navigator.wakeLock.request('screen');
    if (suivi === s) { if (s.ecran) s.ecran.release().catch(() => {}); s.ecran = v; } else v.release(); // suivi arrêté entre-temps
  } catch { /* refusé en économie d'énergie */ }
}
function prochaineCible() { // prochaine borne, étape ou arrivée après la position connue
  const r = routes[actif]; if (!suivi || !r) return null;
  const ici = suivi.km || 0, T = trajet(), fin = T[T.length - 1], places = placesEtapes(r);
  return [...T.slice(1, -1).map((l, i) => ({ nom: l.nom, p: pt(l), km: places[i] })), ...choisies(r).map(b => ({ nom: b.nom, p: b.p, km: b.km }))]
    .filter(x => x.km > ici + 0.5).sort((a, b) => a.km - b.km)[0] || fin;
}
function panneauSuivi(html, alarme, boutons = [], guider = true) {
  const d = $('suivi'); d.hidden = false; d.classList.toggle('alarme', !!alarme); d.innerHTML = html;
  // Le guidage se fait dans Waze ou Google Maps, jusqu'au prochain arrêt.
  const g = guider && prochaineCible();
  if (g) d.insertAdjacentHTML('beforeend', `<div class="guidage"><p>Te guider vers <b>${esc(g.nom)}</b> :</p><div class="liens"><a class="bouton" target="_blank" rel="noopener" href="${lienWaze(g.p)}">Waze</a><a class="bouton" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&dir_action=navigate&destination=${g.p[1]},${g.p[0]}">Google Maps</a></div><p class="note">Reviens ici de temps en temps : circulation et bornes sont relues à chaque retour.</p></div>`);
  if (alarme) { fermerPlein(); requestAnimationFrame(() => d.scrollIntoView({ block: 'start' })); } // l'alerte doit se voir
  const l = document.createElement('div'); l.className = 'liens';
  [...boutons, ['Arrêter le suivi', arreterSuivi]].forEach(([t, f], i) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; if (boutons.length && !i) b.className = 'principal'; b.onclick = f; l.append(b); });
  d.append(l);
}
/* Suivi en cours, noté pour le reprendre si Android a déchargé l'application pendant qu'une autre était à l'écran. */
const CLE_S = 'itineraire-suivi', REPRISE_MS = 12 * 36e5;
function noterSuivi() {
  const r = routes[actif]; if (!suivi || !r) return;
  try { stock().setItem(CLE_S, JSON.stringify({ date: Date.now(), avant: suivi.avant, vehicule: R.vehicule, lieux: R.lieux, retour: R.retour, retourEtapes: R.retourEtapes, surPlace: R.surPlace, socDepart: R.socDepart, enRoute: !!r.enRoute, km: suivi.km, origine: suivi.origine, longueur: r.tr.km[r.tr.km.length - 1], arrets: [...choix].map(([k, v]) => [k, v.cible, v.min]) })); } catch { /* stockage plein */ }
}
const oublierSuivi = () => stock().removeItem(CLE_S);
function proposerReprise() {
  const x = lire(stock().getItem(CLE_S)); if (!x) return;
  if (!(Date.now() - x.date < REPRISE_MS) || !Array.isArray(x.lieux) || x.lieux.length < 2 || !x.lieux.every(l => l && Array.isArray(l.p)) || !x.avant) return oublierSuivi();
  const d = $('suivi'); d.hidden = false; d.innerHTML = `<p><b>Suivi en pause vers ${esc(x.lieux[x.lieux.length - 1].nom)}</b>, depuis ${heure(x.date)}.</p><div class="liens"><button type="button" class="principal">Reprendre</button><button type="button">Terminer</button></div>`;
  const [oui, non] = d.querySelectorAll('button');
  non.onclick = () => { oublierSuivi(); d.hidden = true; };
  oui.onclick = async () => {
    const reglages = valider({ ...R, lieux: x.lieux, retour: x.retour, retourEtapes: x.retourEtapes, surPlace: x.surPlace, socDepart: x.socDepart, vehicule: x.vehicule });
    suivi = { avant: x.avant, occupe: true, km: x.km, origine: x.origine }; const s = suivi; R = reglages; remplir(); $('suivre').hidden = true;
    panneauSuivi('<p>Reprise du trajet…</p>'); arretsLien = Array.isArray(x.arrets) ? x.arrets : null;
    await calculer(x.longueur);
    if (suivi !== s) return;
    s.occupe = false;
    if (!routes[actif]) return panneauSuivi('<p>Le trajet n’a pas pu être rechargé. Vérifie ta connexion, puis rouvre l’application.</p>', true);
    routes[actif].enRoute = x.enRoute; garderEcran(); centrer(true); veiller(); pointer();
  };
}
function arreterSuivi() {
  if (!suivi) return;
  oublierSuivi();
  clearInterval(suivi.minuteur); if (suivi.ecran) suivi.ecran.release().catch(() => {});
  Object.assign(R, suivi.avant); suivi.moi && suivi.moi.remove(); suivi = null; localiser(false); centrer(false); $('suivi').hidden = true; $('suivre').hidden = false; remplir(); garder();
  if (routes[actif] && routes[actif].enRoute) { // tronçon calculé en route : il ne doit pas remplacer le trajet complet
    fermerTrajet();
    etat('Suivi arrêté. Relance le calcul pour revoir le trajet complet.');
  }
}
$('suivre').onclick = async () => {
  if (!cleTT()) { $('circulation').open = true; $('cleTomtom').focus(); return etat('La surveillance a besoin de la circulation : ajoute d’abord ta clé TomTom. Pour le guidage seul, touche « Waze » sous un arrêt.', true); }
  if (!navigator.geolocation) return etat('La position n’est pas disponible sur cet appareil.', true);
  if (!routes[actif]) return;
  suivi = { avant: { lieux: R.lieux, retour: R.retour, socDepart: R.socDepart } }; $('suivre').hidden = true; dessinerJours(); dessinerLieux();
  panneauSuivi('<p>Recherche de ta position…</p>'); $('suivi').scrollIntoView({ block: 'start' }); garderEcran();
  centrer(true); veiller(); noterSuivi();
  pointer();
};
const placesEtapes = r => M.placer(r.tr, trajet().slice(1, -1).filter(Boolean).map(pt));
/* Où en est-on ? Sur un aller-retour, la même route sert deux fois : on retient le passage le plus cohérent avec l'heure. */
function situer(r, p, s) {
  const l = M.passages(r.tr, p, 1500); if (!l.length) return M.projeter(r.tr, p);
  if (l.length === 1 || !s.origine) return l.find(x => x.km >= (s.km || 0) - 3) || l[l.length - 1];
  const pr = profil(r), arrets = M.simuler(pr, choisies(r), conditions()).arrets, ecoule = Date.now() - s.origine, ecart = x => Math.abs(depuisDepart(pr, arrets, x.km) - ecoule);
  const suite = l.filter(x => x.km >= (s.km || 0) - 3);
  return (suite.length ? suite : l).reduce((m, x) => (ecart(x) < ecart(m) ? x : m));
}
/* Position en direct : le GPS n'est lu en continu que pendant le suivi, application à l'écran. */
let gps = null;
function localiser(oui) {
  if (gps !== null) { navigator.geolocation.clearWatch(gps); gps = null; }
  if (oui && suivi) gps = navigator.geolocation.watchPosition(x => situerMoi([x.coords.longitude, x.coords.latitude], x.coords.heading), () => {}, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
}
function situerMoi(p, cap) {
  const s = suivi; if (!s) return;
  const pas = s.fix ? M.distance(s.fix.p, p) : 0;
  if (Number.isFinite(cap)) s.cap = cap;
  else if (pas > 10) { const f = Math.PI / 180; s.cap = Math.atan2((p[0] - s.fix.p[0]) * Math.cos(p[1] * f), p[1] - s.fix.p[1]) / f; }
  s.fix = { p: s.fix && pas <= 10 ? s.fix.p : p, vu: p, t: Date.now() };
  if (s.moi) s.moi.setLatLng(ll(p));
  else s.moi = L.marker(ll(p), { icon: L.divIcon({ className: 'moi', iconSize: [30, 30], iconAnchor: [15, 15], html: '<svg viewBox="-15 -15 30 30"><circle r="12"/><path d="M0-8 6 7 0 3.5-6 7Z"/><circle class="point" r="5"/></svg>' }), interactive: false, keyboard: false, zIndexOffset: 1000, alt: 'Ma position' }).addTo(carte);
  const e = s.moi.getElement(); e.classList.toggle('cap', s.cap != null); if (s.cap != null) e.firstChild.style.transform = `rotate(${Math.round(s.cap)}deg)`;
  suivreCarte();
}
/* La carte suit la voiture, seulement si elle est visible : inutile de charger des fonds de carte pour rien. */
function suivreCarte() {
  if (!suivi || !suivi.centre || !suivi.fix) return;
  const c = $('carte').getBoundingClientRect(); if (c.bottom < 60 || c.top > innerHeight) return;
  if (suivi.zoome) carte.panTo(ll(suivi.fix.vu), { animate: true, duration: 0.5 });
  else { suivi.zoome = true; carte.setView(ll(suivi.fix.vu), Math.max(14, carte.getZoom()), { animate: false }); }
}
function centrer(oui) {
  $('maPosition').hidden = !suivi || oui; if (!suivi) return;
  if (oui) suivi.zoome = false;
  suivi.centre = oui; suivreCarte();
}
async function pointer() {
  const s = suivi, r = routes[actif]; if (!s || !r || s.occupe || document.hidden) return;
  s.occupe = true;
  try {
    const p = s.fix && Date.now() - s.fix.t < 15000 ? s.fix.vu : await positionActuelle(); if (suivi !== s) return;
    const pj = situer(r, p, s), total = r.tr.km[r.tr.km.length - 1];
    const T = trajet(), fin = T[T.length - 1];
    if (M.distance(p, fin.p) < 500 && pj.km > total / 2) { arreterSuivi(); return etat('Tu es arrivé : le suivi est terminé, plus rien ne tourne.'); }
    noterSuivi();
    const c = conditions(), pr = profil(r), sim = M.simuler(pr, choisies(r), c);
    if (suivi !== s) return;
    s.km = pj.km;
    situerMoi(p);
    const soc = Math.round(M.socAu(pr, sim.arrets, c, pj.km));
    const places = placesEtapes(r), via = T.slice(1, -1).filter((l, i) => places[i] > pj.km + 1);
    const libre = S.tomtom(cleTT(), [p, ...via.map(pt), fin.p]), hors = pj.ecart > 1500;
    const [mieux, reste] = await Promise.all([libre, hors ? null : S.trafic(cleTT(), M.restant(r.tr, pj.km))]);
    if (suivi !== s) return;
    const suivant = sim.arrets.find(a => a.borne.km > pj.km + 0.5);
    // État relu souvent à l'approche de la borne, rarement quand elle est loin
    if (suivant) await lireEtat(r, suivant.borne.km - pj.km < 100 ? 240000 : 900000);
    if (suivi !== s) return;
    s.origine = Date.now() - depuisDepart(pr, sim.arrets, pj.km); annoter(r, profil(r));
    const borne = suivant && r.bornes.find(b => b.id === suivant.borne.id), ferme = borne && borne.indispo;
    const prochain = suivant ? `<p>Prochain arrêt : ${titre(suivant.borne)} dans ${nb(suivant.borne.km - pj.km)} km.${txtEtat(borne)}</p>` : '';
    const prendre = [['Prendre ce trajet', () => nouveauTrajet(mieux, p, via, soc)]];
    if (hors) return panneauSuivi(`<p><b>Tu es à ${nb(pj.ecart / 1000, 1)} km du trajet prévu.</b></p><p>Depuis ta position : ${duree(mieux.minutes)} de route jusqu’à l’arrivée.</p>`, true, prendre);
    // Les incidents sont comptés depuis la position : on les remet au kilométrage du trajet.
    r.trafic = { ...reste, incidents: reste.incidents.map(x => ({ ...x, km0: x.km0 + pj.km, km1: x.km1 + pj.km })) }; r.pr = null;
    dessinerIncidents(); afficher();
    const gain = reste.minutes - mieux.minutes, pire = [...r.trafic.incidents].sort((a, b) => b.min - a.min)[0];
    const etatRoute = `<p><b>${txtRetard(reste.retard)[0].toUpperCase() + txtRetard(reste.retard).slice(1)}</b> sur les ${nb(r.tr.km[r.tr.km.length - 1] - pj.km)} km restants, à ${heure(Date.now())}.${pire && pire.min >= 3 ? ' ' + esc(txtIncident(pire, pj.km)) + '.' : ''}</p>`;
    if (gain >= GAIN_MIN) {
      if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
      panneauSuivi(`${etatRoute}<p><b>Un autre trajet fait gagner ${duree(gain)}.</b></p>`, true, prendre);
    } else if (ferme) {
      if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
      panneauSuivi(`${prochain}<p><b>${ferme === 'ferme' ? 'Cette station sera fermée à ton passage.' : 'Cette station ne fonctionne plus.'}</b> Recalcule pour en choisir une autre.</p>${etatRoute}`, true, [['Changer de borne', prendre[0][1]]], false);
    } else panneauSuivi(etatRoute + (reste.retard >= 10 ? '<p>Aucun autre trajet ne fait gagner plus de 5 min.</p>' : '') + prochain + `<p>Batterie estimée : ${soc} %.</p>`);
  } catch (e) { if (suivi === s) panneauSuivi(`<p>Suivi en attente : ${esc(e.message)}.</p>`); }
  finally { s.occupe = false; }
}
async function nouveauTrajet(mieux, p, via, soc) {
  const lu = prompt('Niveau de batterie actuel, en % :', soc); if (lu === null) return;
  const niveau = Number(String(lu).replace(',', '.')); if (!(niveau > 0 && niveau <= 100)) return etat('Niveau de batterie non valide.', true);
  const s = suivi; s.occupe = true; ++calcul; const moi = ++jeton;
  panneauSuivi('<p>Calcul du nouveau trajet et des recharges…</p>');
  try {
    // Tracé TomTom refait sur OpenStreetMap ; à défaut, itinéraire OSRM passant par le milieu du contournement.
    const l = M.ligne(mieux.pts), brut = await S.parTrace(mieux.pts) || (await S.itineraires([p, M.pointAu(l, l.km[l.km.length - 1] / 2), mieux.pts[mieux.pts.length - 1]]))[0];
    if (moi !== jeton || suivi !== s) return;
    const T = trajet(); R.lieux = [{ nom: 'Ma position', p }, ...via, T[T.length - 1]]; R.retour = false; R.socDepart = niveau;
    routes = [versRoute(brut, { enRoute: true })]; s.km = 0; s.origine = null; s.zoome = false; choix.clear(); await lireTrafic(routes[0]); dessinerLieux(); $('socDepart').value = Math.round(niveau);
    await ouvrir(0);
    if (suivi === s) panneauSuivi('<p><b>Nouveau trajet prêt</b>, recharges recalculées. Relance le guidage ci-dessous.</p>');
  } catch { if (suivi === s) panneauSuivi('<p>Le nouveau trajet n’a pas pu être calculé. L’ancien reste affiché.</p>', true); }
  finally { s.occupe = false; }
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
  if ($('auto').disabled || suivi || !R.lieux.every(Boolean)) return;
  const id = cleTrajet(trajet()), t = lireTrajets(), x = t.find(y => y.id === id) || { id, nom: (R.lieux.map(l => l.nom).join(' → ') + (R.retour ? ', aller-retour' : '')).slice(0, 160), favori: false };
  Object.assign(x, { lieux: R.lieux, retour: R.retour, retourEtapes: R.retourEtapes, surPlace: R.surPlace, vehicule: R.vehicule, arrets: [...choix].map(([k, v]) => [k, v.cible, v.min]), km: Math.round(pr.total), longueur: pr.total, min: Math.round(s.minutes), date: Date.now() });
  ecrireTrajets([x, ...t.filter(y => y.id !== id)]);
}
function dessinerTrajets() {
  const t = lireTrajets().sort((a, b) => b.favori - a.favori || b.date - a.date), ici = R.lieux.every(Boolean) && cleTrajet(trajet());
  $('listeTrajets').innerHTML = t.length ? '' : '<p class="note">Tes trajets calculés apparaîtront ici. Touche ☆ pour en garder un en favori.</p>';
  t.forEach(x => {
    const d = document.createElement('div'); d.className = 'trajet';
    d.innerHTML = `<button type="button" class="ouvrir">${esc(x.nom)}<small>${nb(+x.km || 0)} km, ${duree(+x.min || 0)}, ${x.arrets?.length || 0} arrêt${x.arrets?.length > 1 ? 's' : ''}${x.vehicule && x.vehicule !== 'my25' ? ', ' + esc(M.VEHICULES[x.vehicule]?.nom) : ''}</small></button>
      <button type="button" aria-label="${x.favori ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${x.favori ? '★' : '☆'}</button><button type="button" aria-label="Renommer">✎</button><button type="button" aria-label="Supprimer">✕</button>`;
    const [o, f, r, s] = d.querySelectorAll('button');
    const modifier = fn => { const l = lireTrajets(), y = l.find(z => z.id === x.id); if (y) { fn(y); ecrireTrajets(l); } };
    o.onclick = () => {
      R = valider({ ...R, lieux: x.lieux, retour: x.retour, retourEtapes: x.retourEtapes, surPlace: x.surPlace, vehicule: x.vehicule }); arretsLien = Array.isArray(x.arrets) ? x.arrets : null; garder(); remplir(); $('trajets').open = false; calculer(x.longueur || x.km);
    };
    f.onclick = () => modifier(y => { y.favori = !y.favori; });
    r.onclick = () => { const nom = prompt('Nom du trajet :', x.nom); if (nom && nom.trim()) modifier(y => { y.nom = nom.trim().slice(0, 160); }); };
    s.onclick = () => { if (!x.favori || confirm(`Supprimer le favori « ${x.nom} » ?`)) ecrireTrajets(lireTrajets().filter(z => z.id !== x.id)); };
    $('listeTrajets').append(d);
  });
  $('favori').textContent = t.some(x => x.id === ici && x.favori) ? '★ Dans tes favoris' : '☆ Ajouter aux favoris';
}
$('favori').onclick = () => { const l = lireTrajets(), x = l.find(y => y.id === cleTrajet(trajet())); if (x) { x.favori = !x.favori; ecrireTrajets(l); etat(x.favori ? 'Ajouté aux favoris, dans « Mes trajets ».' : 'Retiré des favoris.'); } };
$('ordre').onclick = () => { R.inverse = !R.inverse; garder(); afficher(); };
$('verrouiller').onclick = () => window.Acces.verrouiller();
$('changerCode').onclick = async () => {
  const b = $('changerCode'), msg = $('codeMsg'); b.disabled = true; $('copierEmpreinte').hidden = true; msg.classList.remove('rouge'); msg.textContent = 'Vérification…';
  try {
    const x = await window.Acces.changer($('codeActuel').value, $('codeNouveau').value);
    $('codeActuel').value = $('codeNouveau').value = '';
    msg.textContent = `Code changé sur cet appareil : ${x.code}. Note-le. Tes autres appareils gardent l’ancien code tant que l’empreinte du nouveau n’est pas publiée.`;
    $('copierEmpreinte').hidden = false; $('copierEmpreinte').onclick = () => navigator.clipboard.writeText('Empreinte du code Cap Itinéraire : ' + x.empreinte).then(() => etat('Empreinte copiée. Elle ne contient pas ton code.'), () => etat('Copie impossible sur ce navigateur.', true));
  } catch (e) { msg.classList.add('rouge'); msg.textContent = e.message; }
  b.disabled = false;
};
for (const k of ['codeActuel', 'codeNouveau']) $(k).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('changerCode').click(); } };
$('oublier').onclick = () => { if (confirm('Effacer les trajets, favoris et réglages de cet appareil, et redemander le code ?')) window.Acces.oublier(); };

veiller();
function demarrer() {
  const recu = lienRecu();
  R = valider(recu || lire(stock().getItem(CLE)));
  if (!recu) R.vehicule = 'my25'; // toujours mon G6 à l'ouverture
  dessinerJours(); remplir(); dessinerTrajets(); $('cleTomtom').value = cleTT();
  $('etatAcces').textContent = window.Acces.confiance() ? 'Cet appareil est de confiance : le code n’est pas redemandé. « Verrouiller » le redemandera, sans effacer tes trajets.' : 'Accès ponctuel : rien ne sera gardé ici après la fermeture de l’onglet.';
  if (window.Acces.confiance() && navigator.storage && navigator.storage.persist) navigator.storage.persist(); // évite l'effacement automatique
  if (recu && R.lieux.every(Boolean)) { garder(); calculer(); } else proposerReprise();
}
window.Acces.ouvrir().then(() => { carte.invalidateSize(); demarrer(); });
addEventListener('hashchange', () => { if (window.Acces.estOuvert() && location.hash.startsWith('#t=')) demarrer(); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
})();
