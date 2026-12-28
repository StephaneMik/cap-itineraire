// node --test tests/*.test.js
const test = require('node:test'), assert = require('node:assert');
const M = require('../moteur.js');
const C = { vehicule: 'my25', temperature: 23, charge: 100, correction: 1, socDepart: 90, socMin: 10, socArrivee: 15, socMax: 80,
  vitesses: { autoroute: 120, voieRapide: 105, nationale: 85, departementale: 65, ville: 30 } };
const entre = (x, a, b) => assert.ok(x >= a && x <= b, `${x} hors de [${a}, ${b}]`);

test('consommation proche des valeurs publiées (Wh/km)', () => {
  entre(M.consommation('autoroute', 110, C), 180, 205);                        // ev-database : 195 par temps doux
  entre(M.consommation('autoroute', 110, { ...C, temperature: -10 }), 235, 265); // ev-database : 255 par grand froid
  entre(M.consommation('autoroute', 130, C), 215, 250);                        // essais : 215 à 258
});
test('durée 10-80 % proche des données constructeur', () => {
  entre(M.tempsCharge(10, 80, 500, C), 11, 14);
  assert.ok(M.tempsCharge(10, 80, 150, C) > 20);
});
function ligne(n) { // n km d'autoroute plein nord
  const pts = [], km = [], types = [];
  for (let i = 0; i <= n; i++) { pts.push([2, 44 + i / 111.195]); km.push(i); types.push(i ? 'autoroute' : null); }
  return { pts, km, types };
}
test('projection et relief', () => {
  const tr = ligne(100), p = M.projeter(tr, [2.01, 44.5]);
  entre(p.km, 55, 56); entre(p.ecart, 700, 900);
  const plat = M.profil(tr, null, C), haut = M.profil(tr, [{ km: 0, alt: 0 }, { km: 100, alt: 1000 }], C);
  entre(haut.energie.at(-1) - plat.energie.at(-1), 6.5, 8.5);
});
test('trajet court : aucun arrêt', () => {
  const pr = M.profil(ligne(100), null, C);
  assert.deepEqual(M.planAuto(pr, [], C), []);
  assert.ok(M.simuler(pr, [], C).ok);
});
test('trajet long : plan faisable, au moins aussi rapide que toute autre combinaison', () => {
  const pr = M.profil(ligne(600), null, C);
  assert.equal(M.planAuto(pr, [], C), null);
  const b = [100, 180, 240, 290, 380, 450, 520].map((km, i) => ({ id: i, km, kw: i % 2 ? 150 : 300, detourKm: i, detourMin: i * 2 }));
  const plan = M.planAuto(pr, b, C), s = M.simuler(pr, plan, C);
  assert.ok(s.ok); entre(s.socFinal, 14.9, 80);
  let min = Infinity;
  for (let m = 0; m < 128; m++) { const r = M.simuler(pr, b.filter((_, i) => m >> i & 1), C); if (r.ok) min = Math.min(min, r.minutes); }
  entre(s.minutes, min - 0.01, min + 1.5);
  assert.ok(!M.simuler(pr, [b[0]], C).ok);
});
test('lecture du trajet OSRM', () => {
  const route = { legs: [{ annotation: { speed: [10, 30, 30] }, steps: [
    { ref: 'A 6', distance: 3, duration: 1, geometry: { coordinates: [[2, 45], [2, 45.01], [2, 45.02], [2, 45.03]] },
      intersections: [{ location: [2, 45] }, { location: [2, 45.01], classes: ['toll', 'motorway'] }], maneuver: { type: 'depart' } },
    { distance: 0, duration: 0, geometry: { coordinates: [[2, 45.03], [2, 45.03]] }, intersections: [{ location: [2, 45.03] }], maneuver: { type: 'arrive' } }] }] };
  const tr = M.lireTrajet(route);
  assert.deepEqual(tr.types, [null, 'ville', 'autoroute', 'autoroute']);
  assert.equal(tr.pts.length, 4); entre(tr.km[3], 3.3, 3.4);
});
test('bornes OSM : opérateur, puissance, regroupement', () => {
  const el = (id, tags, lat = 45) => ({ type: 'node', id, lat, lon: 2, tags });
  const b = M.lireBornes([
    el(1, { operator: 'Electra', 'socket:type2_combo': '4', 'socket:type2_combo:output': '300 kW' }),
    el(2, { brand: 'Electra', capacity: '2' }, 45.0005), el(3, { network: 'Atlante' }, 46),
    el(4, { operator: 'Ionity' }, 47), el(5, { operator: 'Electra', 'socket:type2': '2' }, 48),
    el(6, { operator: 'Electra', access: 'private' }, 49)], ['electra', 'atlante']);
  assert.deepEqual(b.map(x => [x.op, x.kw, x.nb, x.suppose]), [['electra', 300, 6, false], ['atlante', 150, 0, true]]);
  assert.equal(M.kilowatts('22 kW;150 kW'), 150); assert.equal(M.kilowatts('50000'), 50);
});
test('autoroute reconnue sans classe (réponse réelle du serveur OSRM public)', () => {
  assert.equal(M.typeRoute([], 'A 6', 102), 'autoroute');
  assert.equal(M.typeRoute([], 'A 6a', 88), 'voieRapide');
  assert.equal(M.typeRoute([], 'N 165', 88), 'voieRapide');
  assert.equal(M.typeRoute([], 'A 6b', 60), 'nationale');
  assert.equal(M.typeRoute([], 'N 7', 64), 'nationale');
  assert.equal(M.typeRoute([], 'D 906', 64), 'departementale');
  assert.equal(M.typeRoute([], 'D 906', 38), 'ville');
});
test('% minimal propre à un arrêt : on recharge davantage à l’arrêt précédent', () => {
  const pr = M.profil(ligne(500), null, C), b = [{ km: 200, kw: 300 }, { km: 380, kw: 300 }];
  const s = M.simuler(pr, [b[0], { ...b[1], min: 25 }], C);
  entre(s.arrets[1].arrivee, 24.9, 25.1); assert.ok(s.ok);
});
test('réseau d’appoint : écarté à durée égale, retenu s’il est seul possible', () => {
  const pr = M.profil(ligne(400), null, C), pref = { id: 'p', km: 250, kw: 150 }, app = { id: 'a', km: 251, kw: 300, malus: 15 };
  assert.equal(M.planAuto(pr, [pref, app], C)[0].id, 'p');
  assert.equal(M.planAuto(pr, [app], C)[0].id, 'a');
});
test('état en direct : dernière donnée retenue, station en panne reconnue', () => {
  const csv = 'id_pdc_itinerance,etat_pdc,occupation_pdc,horodatage,x\n' +
    'FR*ELC*E1,en_service,occupe,2026-12-28 10:00:00.123456+00:00,\nFRELCE1,en_service,libre,2026-12-28T11:00:00Z,\n' +
    'FRELCE2,hors_service,inconnu,2026-12-28 09:00:00+00:00,\nFRAUTRE,en_service,libre,2026-12-28 09:00:00+00:00,\n';
  const b = { pdc: ['FRELCE1', 'FRELCE2', 'FRELCE3'] }, d = M.lireDirect(csv, new Set(b.pdc));
  assert.equal(d.size, 2);
  assert.deepEqual(M.etatStation(b, d), { total: 3, hs: 1, libres: 1, occupes: 0, maj: Date.parse('2026-12-28T11:00:00Z'), inconnus: 1, enPanne: false });
  assert.equal(M.etatStation({ pdc: ['FRELCE2'] }, d).enPanne, true);
  assert.equal(M.etatStation({ pdc: ['ZZ'] }, d), null);
});
test('la liste livrée est lisible et couvre les réseaux préférés', () => {
  const l = M.lireStations(require('../bornes-france.json'), ['electra', 'atlante']);
  assert.ok(l.length > 400); assert.ok(l.every(b => b.kw >= 50 && b.pdc.length && b.nom));
});
test('puissance souhaitée : seuls les points assez puissants sont comptés', () => {
  const l = [['electra', 'X', 2, 45, [[400, 'A B'], [150, 'C D E']]]];
  assert.deepEqual(M.lireStations(l, ['electra'], 300).map(b => [b.kw, b.nb, b.pdc]), [[400, 2, ['A', 'B']]]);
  assert.equal(M.lireStations(l, ['electra'], 100)[0].nb, 5);
  assert.equal(M.lireStations(l, ['electra'], 500).length, 0);
});
test('couleur selon la puissance, tarif et adresse connus pour chaque réseau', () => {
  assert.deepEqual([400, 300, 299, 150, 149, 100, 99].map(M.couleur), ['rouge', 'rouge', 'orange', 'orange', 'vert', 'vert', 'bleu']);
  for (const o of M.OPERATEURS) assert.ok(M.TARIFS[o.id], o.id);
  assert.ok(M.lireStations(require('../bornes-france.json'), M.OPERATEURS.map(o => o.id)).every(b => b.adresse));
});
test('autres voitures : consommation et durée de recharge conformes aux mesures', () => {
  const doux = { temperature: 23, charge: 0 };
  for (const [v, wh, min] of [['model3', 142, 27], ['ioniq5', 195, 18], ['scenic', 198, 40], ['r5', 170, 29], ['enyaq', 181, 28]]) {
    entre(M.consommation('autoroute', 110, { ...doux, vehicule: v }), wh - 1, wh + 1);
    entre(M.tempsCharge(10, 80, 999, { ...doux, vehicule: v }), min - 1.5, min + 1.5);
  }
  M.definir('perso', { nom: 'x', batterie: 60, masse: 1900, cda: 0.68, ref: [130, 220], max: 130 });
  entre(M.consommation('autoroute', 130, { ...doux, vehicule: 'perso' }), 219, 221);
});
test('circulation : retards placés au bon endroit, total respecté', () => {
  const tr = ligne(100), base = M.profil(tr, null, C), p = M.profil(tr, null, C, { retard: 20, incidents: [{ km0: 50, km1: 60, min: 15 }] });
  const d = k => (M.interp(p.km, p.heures, k) - M.interp(base.km, base.heures, k)) * 60;
  entre(d(100), 19.9, 20.1); entre(d(49), 2, 3); entre(d(61), 17.5, 18.5);
});
test('trajet restant, tracés différents et batterie estimée', () => {
  const tr = ligne(300), r = M.restant(tr, 100);
  entre(r.km.at(-1), 199, 201); assert.equal(r.types[0], null); assert.equal(r.types.length, r.pts.length);
  assert.equal(M.horsTrace(r, tr), 0); assert.ok(M.horsTrace({ ...tr, pts: tr.pts.map(q => [q[0] + 0.1, q[1]]) }, tr) > 0.9);
  const pr = M.profil(tr, null, C), s = M.simuler(pr, [{ km: 200, kw: 300, cible: 70 }], C);
  entre(M.socAu(pr, s.arrets, C, 0), 89.9, 90); entre(M.socAu(pr, s.arrets, C, 300) - s.socFinal, -0.1, 0.1);
});
test('état : un point sans nouvelle depuis 7 jours est sans info', () => {
  const t = 1e12, j = 864e5, d = new Map([['A', { t: t - j, etat: 'en_service', occ: 'libre' }], ['B', { t: t - 8 * j, etat: 'en_service', occ: 'libre' }], ['C', { t: t - 8 * j, etat: 'hors_service', occ: 'inconnu' }]]);
  const e = M.etatStation({ pdc: ['A', 'B', 'C'] }, d, t);
  assert.deepEqual([e.libres, e.inconnus, e.hs, e.enPanne], [1, 1, 1, false]);
});
test('niveau de départ choisi : la suite est replanifiée, arrêts imposés gardés', () => {
  const pr = M.profil(ligne(650), null, C), b = [150, 200, 260, 330, 400, 460, 540].map((km, i) => ({ id: i, km, kw: 300, detourKm: 1, detourMin: 2 }));
  const base = M.planAuto(pr, b, C); assert.ok(base.length >= 2);
  const un = { ...base[0], impose: true, cible: 100 }, suite = M.planAuto(pr, [un, ...b.filter(x => x.km > un.km)], C);
  assert.equal(suite[0].id, un.id); assert.equal(suite[0].cible, 100); assert.ok(M.simuler(pr, suite, C).ok); assert.ok(suite.length <= base.length);
  // Trajet court, arrêt imposé avec départ élevé : aucun autre arrêt n'est nécessaire.
  const court = M.profil(ligne(420), null, C), p2 = M.planAuto(court, [{ ...b[1], impose: true, cible: 90 }, ...b.slice(2)], C);
  assert.deepEqual(p2.map(x => x.id), [1]);
  // Départ trop bas pour finir : un arrêt est ajouté.
  assert.ok(M.planAuto(court, [{ ...b[1], impose: true, cible: 30 }, ...b.slice(2, 4)], C).length > 1);
  assert.equal(M.planAuto(pr, [{ ...b[0], impose: true, cible: 20 }], C), null);
});
test('horaires : ouverture à une heure donnée et texte', () => {
  const j = [[420, 1230]], h = [j, j, j, j, j, j, [[540, 720]]];
  assert.ok(M.ouverte(null, Date.now())); assert.ok(M.ouverte(h, new Date(2026, 11, 29, 10, 30))); assert.ok(!M.ouverte(h, new Date(2026, 11, 29, 22, 36)));
  assert.ok(M.ouverte(h, new Date(2026, 11, 27, 11, 0))); assert.ok(!M.ouverte(h, new Date(2026, 11, 27, 13, 0)));
  assert.equal(M.txtHoraires(h), 'lun-sam 7 h à 20 h 30, dim 9 h à 12 h');
  const m = M.lireStations(require('../bornes-france.json'), ['electra']).find(b => /Mantes-la-Ville/.test(b.nom)); assert.deepEqual(m.horaires, h);
});
test('aller-retour : deux passages, étapes dans l’ordre', () => {
  const a = ligne(150), n = a.pts.length, L = a.km.at(-1), tr = { pts: [...a.pts, ...a.pts.slice(0, -1).reverse()], km: [...a.km, ...a.km.slice(0, -1).reverse().map(k => 2 * L - k)], types: [...a.types, ...a.types.slice(1)] };
  const p = M.pointAu(a, 50), l = M.passages(tr, p, 1000);
  assert.equal(l.length, 2); entre(l[0].km, 49, 51); entre(l[1].km, 2 * L - 51, 2 * L - 49);
  assert.equal(M.passages(tr, M.pointAu(a, L - 5), 1000).length, 1); assert.equal(M.passages(tr, [p[0] + 1, p[1]], 1000).length, 0);
  const e = M.placer(tr, [p, a.pts[n - 1], p]); entre(e[0], 49, 51); entre(e[1], L - 1, L + 1); entre(e[2], 2 * L - 51, 2 * L - 49);
});
test('pas d’arrêt pour une recharge insignifiante', () => {
  const pr = M.profil(ligne(420), null, C), seul = M.simuler(pr, [], C).socFinal, c = { ...C, socArrivee: 15 };
  const b = [100, 200, 300, 380].map(km => ({ id: km, km, kw: 300, detourKm: 0, detourMin: 1 })), plan = M.planAuto(pr, b, c), s = M.simuler(pr, plan, c);
  assert.ok(seul < 15 && plan.length && s.ok); assert.ok(s.arrets.every(a => a.depart - a.arrivee >= 4.9));
  const cc = { ...C, socArrivee: 0, socDepart: 90 }, court = M.profil(ligne(100), null, C), f = M.simuler(court, [], cc).socFinal;
  const juste = { ...cc, socArrivee: f + 0.2 }, q = M.planAuto(court, [{ id: 1, km: 50, kw: 300, detourKm: 0, detourMin: 1 }], juste);
  assert.equal(q.length, 1); const x = M.simuler(court, q, juste).arrets[0]; assert.ok(x.depart - x.arrivee >= 4.9 || x.depart >= juste.socMax);
});
