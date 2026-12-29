/* Services en ligne gratuits, sans clé : adresses, itinéraires, altitudes, bornes. */
window.Services = (() => {
'use strict';
const M = window.Moteur;
const OSRM = ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car'];
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const pause = ms => new Promise(r => setTimeout(r, ms));

async function json(url, opt = {}, delai = 20000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), delai);
  try {
    const r = await fetch(url, { ...opt, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
/* Essaie chaque serveur, puis refait un tour après une pause : ces services gratuits sont parfois saturés. */
async function premier(bases, fn) {
  let err;
  for (let tour = 0; tour < 2; tour++) {
    if (tour) await pause(3000);
    for (const b of bases) { try { return await fn(b); } catch (e) { err = e; } }
  }
  throw err;
}

/* France : Géoplateforme (IGN). Étranger : Photon (OpenStreetMap). */
async function chercher(q) {
  const [fr, monde] = await Promise.allSettled([
    json('https://data.geopf.fr/geocodage/search?limit=5&q=' + encodeURIComponent(q), {}, 8000),
    json('https://photon.komoot.io/api?limit=6&lang=fr&q=' + encodeURIComponent(q), {}, 8000)]);
  if (fr.status === 'rejected' && monde.status === 'rejected') throw new Error('recherche d’adresse indisponible');
  const a = ((fr.value && fr.value.features) || []).map(f => ({
    commune: f.properties.type === 'municipality', nom: f.properties.label, detail: (f.properties.context || '').split(', ').slice(0, 2).join(', '), p: f.geometry.coordinates }));
  const frKo = !a.length;
  const b = ((monde.value && monde.value.features) || []).filter(f => frKo || f.properties.countrycode !== 'FR').map(f => {
    const x = f.properties;
    return { nom: [x.name || [x.housenumber, x.street].filter(Boolean).join(' '), x.city !== x.name && x.city].filter(Boolean).join(', '),
      detail: [x.state, x.country].filter(Boolean).join(', '), p: f.geometry.coordinates, ville: x.type === 'city', commune: x.type === 'city' };
  });
  // Une ville étrangère (Turin, Bruxelles) passe avant les rues françaises approchantes,
  // sauf si le texte saisi est le début d'une commune française ou contient un numéro.
  const nu = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), debut = nu(q.split(',')[0]).trim();
  const commune = ((fr.value && fr.value.features) || []).some(f => f.properties.type === 'municipality' && nu(f.properties.name).startsWith(debut));
  const res = commune || /\d/.test(q) ? [...a, ...b] : [...b.filter(x => x.ville), ...a, ...b.filter(x => !x.ville)];
  const vus = new Set();
  return res.filter(x => { const k = x.nom + '|' + x.detail; return !vus.has(k) && vus.add(k); }).slice(0, 8);
}

function itineraires(points) {
  const c = points.map(p => p.map(x => x.toFixed(6)).join(',')).join(';');
  const q = '?overview=false&steps=true&geometries=geojson&annotations=speed' + (points.length === 2 ? '&alternatives=2' : '');
  return premier(OSRM, async b => {
    const r = await json(`${b}/route/v1/driving/${c}${q}`, {}, 40000);
    if (r.code !== 'Ok') throw new Error(r.message || r.code);
    return r.routes;
  });
}

/* Étape « Via » : le point désigné (la mairie, souvent) est rarement sur la route, y aller fait faire un crochet.
   On relie directement l'amont et l'aval, puis on prend le point de cette route le plus proche. null si elle passe trop loin. */
async function passage(avant, apres, p) {
  const [a, b] = [avant, apres].map(l => M.lireTrajet({ legs: [l] })), la = a.km[a.km.length - 1], lb = b.km[b.km.length - 1];
  if (!(la > 0 && lb > 0)) return null;
  for (const f of [3, 1.5]) {
    const [r] = await itineraires([M.pointAu(a, Math.max(la / 2, la - f)), M.pointAu(b, Math.min(lb / 2, f))]);
    const q = M.lireTrajet(r).pts.reduce((m, x) => { const d = M.distance(x, p); return d < m.d ? { d, x } : m; }, { d: 1500, x: null });
    if (q.x) return q.x;
  }
  return null;
}

/* Tracé réel pour aller recharger : de la route à la borne, puis retour sur la route */
const crochet = (a, p, b) => premier(OSRM, async base => {
  const x = await json(`${base}/route/v1/driving/${[a, p, b].map(q => q.map(v => v.toFixed(6)).join(',')).join(';')}?overview=full&geometries=geojson&continue_straight=false`, {}, 20000);
  if (x.code !== 'Ok') throw new Error(x.code);
  return x.routes[0].geometry.coordinates;
});

/* ---- Variantes ---- */
function decoder(s) { // tracé compressé de Valhalla -> [[lon, lat], …]
  const r = []; let i = 0, a = 0, o = 0;
  const lu = () => { let b, n = 0, v = 0; do { b = s.charCodeAt(i++) - 63; v |= (b & 31) << n; n += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; };
  while (i < s.length) { a += lu(); o += lu(); r.push([o / 1e6, a / 1e6]); }
  return r;
}
async function valhalla(points, options) {
  const r = await json('https://valhalla1.openstreetmap.de/route', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locations: points.map(p => ({ lon: p[0], lat: p[1] })), costing: 'auto', units: 'kilometers', ...options }) }, 40000);
  return [r.trip, ...(r.alternates || []).map(x => x.trip)].map(t => ({ pts: t.legs.flatMap(l => decoder(l.shape)), heures: t.summary.time / 3600, peage: !!t.summary.has_toll }));
}
/* Refait un tracé avec OSRM, pour connaître le type de chaque route. null si le résultat s'écarte du tracé demandé. */
async function parTrace(pts) {
  const l = M.ligne(pts), total = l.km[l.km.length - 1], n = Math.min(90, Math.max(4, Math.round(total / 4)));
  const via = Array.from({ length: n }, (_, i) => M.pointAu(l, total * (i + 1) / (n + 1)));
  const c = [pts[0], ...via, pts[pts.length - 1]].map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join(';');
  const r = await premier(OSRM, async b => {
    const x = await json(`${b}/route/v1/driving/${c}?overview=false&steps=true&geometries=geojson&annotations=speed&continue_straight=true`, {}, 40000);
    if (x.code !== 'Ok') throw new Error(x.message || x.code);
    return x.routes[0];
  });
  const tr = M.lireTrajet(r);
  return Math.abs(tr.km[tr.km.length - 1] / total - 1) < 0.015 && M.horsTrace(tr, l) < 0.02 && M.horsTrace(l, tr) < 0.02 ? r : null;
}
/* Complète `deja` ([{ tr }]) jusqu'à trois trajets vraiment différents, dont un sans péage s'il existe. */
async function variantes(points, deja, ajouter) {
  const [libres, gratuit] = await Promise.all([
    points.length === 2 ? valhalla(points, { alternates: 2 }).catch(() => []) : [],
    valhalla(points, { costing_options: { auto: { use_tolls: 0 } } }).catch(() => [])]);
  const lignes = deja.map(r => r.tr), base = libres[0] ? libres[0].heures : Infinity;
  const nouveau = v => { const l = M.ligne(v.pts); return !lignes.some(x => M.horsTrace(l, x) < 0.12); };
  const essayer = async (v, infos) => {
    if (!nouveau(v)) return false;
    const r = await parTrace(v.pts).catch(() => null); if (!r) return false;
    lignes.push(ajouter(r, infos)); await pause(600); return true;
  };
  // Le premier trajet peut déjà être sans péage : Valhalla renvoie alors le même.
  const g = gratuit[0] && !gratuit[0].peage ? gratuit[0] : null, place = g && nouveau(g) ? 1 : 0;
  for (const v of libres) { if (lignes.length >= 3 - place) break; if (v.heures <= base * 1.3) await essayer(v, {}); }
  if (place) await essayer(g, { sansPeage: true });
}

/* ---- Circulation : TomTom, avec la clé gratuite de l'utilisateur (gardée sur son appareil) ---- */
const CAUSES = { 1: 'bouchon', 2: 'accident', 3: 'travaux' }, CATEGORIES = { JAM: 'bouchon', ROAD_WORK: 'travaux', ROAD_CLOSURE: 'route fermée' };
async function tomtom(cle, points, { corps, depart } = {}) {
  const q = new URLSearchParams({ key: cle, traffic: 'true', travelMode: 'car', routeType: 'fastest', computeTravelTimeFor: 'all', sectionType: 'traffic', departAt: depart ? new Date(depart).toISOString().slice(0, 19) + 'Z' : 'now' });
  const u = `https://api.tomtom.com/routing/1/calculateRoute/${points.map(p => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(':')}/json?${q}`;
  let r;
  try { r = await json(u, corps ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) } : {}, 30000); }
  catch (e) { throw new Error(/40[13]/.test(e.message) ? 'clé TomTom refusée' : /429/.test(e.message) ? 'quota TomTom atteint' : 'service de circulation indisponible'); }
  const x = r.routes && r.routes[0]; if (!x) throw new Error('réponse de circulation vide');
  const pts = x.legs.flatMap(l => l.points.map(p => [p.longitude, p.latitude])), s = x.summary;
  const retard = Math.max(0, s.noTrafficTravelTimeInSeconds != null ? s.travelTimeInSeconds - s.noTrafficTravelTimeInSeconds : s.trafficDelayInSeconds || 0) / 60;
  const incidents = (x.sections || []).filter(z => z.sectionType === 'TRAFFIC').map(z => {
    const causes = ((z.tec && z.tec.causes) || []).map(y => y.mainCauseCode), code = causes.includes(2) ? 2 : causes.find(y => CAUSES[y]);
    return { ia: z.startPointIndex, ib: z.endPointIndex, a: pts[z.startPointIndex], b: pts[z.endPointIndex], min: (z.delayInSeconds || 0) / 60, cause: CAUSES[code] || CATEGORIES[z.simpleCategory] || 'ralentissement' };
  }).filter(z => z.a && z.b);
  return { pts, minutes: s.travelTimeInSeconds / 60, retard, incidents, lu: Date.now() };
}
/* Circulation sur un trajet donné, que TomTom reconstruit à partir de ses points */
async function trafic(cle, tr, depart) {
  const total = tr.km[tr.km.length - 1], n = Math.max(2, Math.min(1500, Math.ceil(total / 0.4)));
  const p = Array.from({ length: n }, (_, i) => M.pointAu(tr, total * i / (n - 1)));
  const r = await tomtom(cle, [p[0], p[n - 1]], { depart, corps: { supportingPoints: p.map(x => ({ latitude: +x[1].toFixed(6), longitude: +x[0].toFixed(6) })) } });
  if (M.horsTrace(M.ligne(r.pts), tr, 500) > 0.1) throw new Error('circulation non lue sur ce tracé');
  // Place d'un point dans le trajet, estimée par son rang chez TomTom : un aller-retour passe deux fois au même endroit.
  const tt = M.ligne(r.pts), ech = total / tt.km[tt.km.length - 1];
  const place = (q, i) => { const e = tt.km[i] * ech, l = M.passages(tr, q, 1500); return l.length ? l.reduce((m, x) => (Math.abs(x.km - e) < Math.abs(m.km - e) ? x : m)).km : e; };
  r.incidents = r.incidents.map(z => { const [a, b] = [place(z.a, z.ia), place(z.b, z.ib)].sort((x, y) => x - y); return { ...z, km0: a, km1: b }; }).filter(z => z.min >= 0.5 || z.cause === 'route fermée');
  return r;
}

/* Relief IGN ; null si indisponible (le calcul se fait alors à plat). */
async function altitudes(ech) {
  try {
    const z = [];
    for (let i = 0; i < ech.length; i += 120) {
      const lot = ech.slice(i, i + 120), l = k => lot.map(e => e.p[k].toFixed(5)).join('|');
      const r = await json(`https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json?resource=ign_rge_alti_wld&zonly=true&delimiter=${encodeURIComponent('|')}&lon=${encodeURIComponent(l(0))}&lat=${encodeURIComponent(l(1))}`);
      z.push(...r.elevations); await pause(220);
    }
    const connu = z.filter(v => v > -1000).length;
    if (z.length !== ech.length || connu < z.length / 2) return null;
    let der = z.find(v => v > -1000);
    const alt = z.map(v => (der = v > -1000 ? v : der));
    return { points: ech.map((e, i) => ({ km: e.km, alt: alt[i] })), part: connu / z.length };
  } catch { return null; }
}

/* France : liste issue de la base nationale, livrée avec l'application. */
let liste = null;
async function bornesFrance() {
  if (!liste) liste = await json('bornes-france.json', {}, 30000);
  return liste;
}

/* « 21000 Dijon » : complète les adresses qui n'indiquent pas la commune. */
const communes = new Map();
function commune(p) {
  const cle = p.join();
  if (!communes.has(cle)) communes.set(cle, json(`https://data.geopf.fr/geocodage/reverse?limit=1&index=address&lon=${p[0]}&lat=${p[1]}`, {}, 8000)
    .then(r => { const x = r.features[0].properties; return `${x.postcode} ${x.city}`; }).catch(() => { communes.delete(cle); return ''; }));
  return communes.get(cle);
}

/* État en direct de toute la France (environ 2 Mo), réutilisé pendant `age` ms. */
const DIRECT = 'https://proxy.transport.data.gouv.fr/resource/consolidation-nationale-irve-dynamique';
let flux = null;
async function direct(voulus, age) {
  if (!flux || Date.now() - flux.lu > age) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 40000);
    try {
      const r = await fetch(DIRECT, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      flux = { lu: Date.now(), csv: await r.text() };
    } finally { clearTimeout(t); }
  }
  return { lu: flux.lu, points: M.lireDirect(flux.csv, voulus) };
}

/* Hors de France : OpenStreetMap, sans état en direct. */
const memo = new Map();
async function bornesOSM(bbox, ids) {
  const [o, s, e, n] = bbox.map((v, i) => (i < 2 ? Math.floor : Math.ceil)(v * 2) / 2);
  const cle = [o, s, e, n, ...ids].join('_');
  if (memo.has(cle)) return memo.get(cle);
  // Même filtre que le tri fin de lireBornes, dans la syntaxe d'Overpass.
  const mots = M.OPERATEURS.filter(x => ids.includes(x.id)).map(x => x.re.source.replace(/\\b/g, '').replace(/\\s/g, ' ')).join('|');
  const q = `[out:json][timeout:60][bbox:${s},${o},${n},${e}];nwr[amenity=charging_station][~"^(operator|network|brand|name)$"~"${mots}",i];out center tags;`;
  const res = await premier(OVERPASS, async u => {
    const r = await json(u, { method: 'POST', body: new URLSearchParams({ data: q }) }, 70000);
    if (r.remark && /error/i.test(r.remark)) throw new Error('réponse incomplète');
    return M.lireBornes(r.elements, ids);
  });
  memo.set(cle, res);
  return res;
}

/* Détour réel par la route : (avant -> borne -> après) - (avant -> après). */
async function detours(tr, liste, suivi) {
  const total = tr.km[tr.km.length - 1], F = 15, LOT = 30;
  for (let i = 0; i < liste.length; i += LOT) {
    const lot = liste.slice(i, i + LOT), n = lot.length;
    suivi && suivi(i, liste.length);
    const pts = [...lot.map(b => M.pointAu(tr, Math.max(0, b.km - F))), ...lot.map(b => b.p),
      ...lot.map(b => M.pointAu(tr, Math.min(total, b.km + F)))];
    const c = pts.map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join(';');
    const suite = (a, z) => Array.from({ length: z - a }, (_, k) => k + a).join(';');
    try {
      const r = await premier(OSRM, async b => {
        const x = await json(`${b}/table/v1/driving/${c}?annotations=distance,duration&sources=${suite(0, 2 * n)}&destinations=${suite(n, 3 * n)}`);
        if (x.code !== 'Ok' || !x.distances) throw new Error(x.code);
        return x;
      });
      lot.forEach((b, k) => {
        const f = m => (m[k][k] == null || m[n + k][n + k] == null || m[k][n + k] == null) ? null : m[k][k] + m[n + k][n + k] - m[k][n + k];
        const d = f(r.distances), t = f(r.durations);
        if (d != null && t != null) { b.detourKm = Math.max(0, d / 1000); b.detourMin = Math.max(0, t / 60); b.estime = false; }
      });
    } catch { /* on garde l'estimation à vol d'oiseau */ }
    await pause(1000);
  }
}
return { crochet, passage, variantes, parTrace, tomtom, trafic, chercher, itineraires, altitudes, bornesFrance, bornesOSM, commune, direct, detours };
})();
