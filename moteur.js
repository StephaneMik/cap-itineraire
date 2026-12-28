/* Calculs purs (sans réseau ni écran) : consommation, bornes sur le trajet, recharge. */
(function (root) {
'use strict';
const R = 6371008.8, RAD = Math.PI / 180, G = 9.81;

/* Batterie utile (kWh) et courbe de recharge approchée [niveau %, kW].
   Courbe calée sur la durée 10-80 % annoncée (environ 12 min). */
const VEHICULES = {
  my25: { nom: 'Xpeng G6 Performance', batterie: 80, masse: 2300,
    courbe: [[0, 250], [8, 400], [15, 440], [35, 390], [50, 310], [65, 230], [80, 140], [90, 70], [100, 12]] },
};
/* Autres voitures. Batterie utile, Wh/km à 110 km/h par temps doux et minutes de 10 à 80 % : EV Database.
   Masse et résistance à l'air (cda) approchées ; la courbe de recharge est une forme type ajustée à ces minutes. */
const AUTRES = {
  model3: ['Tesla Model 3 Grande Autonomie', 75, 1750, 0.5, 142, 250, 27], modely: ['Tesla Model Y Grande Autonomie', 75, 1920, 0.6, 176, 250, 27],
  scenic: ['Renault Scenic E-Tech 87 kWh', 87, 1850, 0.7, 198, 150, 40], megane: ['Renault Mégane E-Tech 60 kWh', 60, 1640, 0.66, 167, 129, 33],
  r5: ['Renault 5 E-Tech 52 kWh', 52, 1450, 0.66, 170, 100, 29], e3008: ['Peugeot e-3008 73 kWh', 73, 2110, 0.72, 209, 160, 36],
  ioniq5: ['Hyundai Ioniq 5 84 kWh', 80, 2150, 0.75, 195, 260, 18], enyaq: ['Skoda Enyaq 85', 77, 2120, 0.68, 181, 135, 28],
  ev3: ['Kia EV3 81 kWh', 78, 1950, 0.7, 193, 128, 33],
};
const TYPES = ['autoroute', 'voieRapide', 'nationale', 'departementale', 'ville'];
const CRR = 0.009, RENDEMENT = 0.86, REGEN = 0.7;
const ARRETS = { autoroute: 0, voieRapide: 0, nationale: 5, departementale: 12, ville: 35 }; // Wh/km perdus en relances

function distance(a, b) { // [lon, lat], en mètres
  const s = Math.sin((b[1] - a[1]) * RAD / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin((b[0] - a[0]) * RAD / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/* Consommation à plat, en Wh/km. c : { vehicule, temperature, charge (kg), pluie, correction } */
function consommation(type, vitesse, c) {
  const v = Math.max(5, vitesse) / 3.6, t = c.temperature;
  const masse = VEHICULES[c.vehicule].masse + (c.charge || 0);
  const air = 353 / (273.15 + t);
  const roul = masse * G * CRR * (1 + 0.006 * Math.max(0, 20 - t)) * (c.pluie ? 1.15 : 1);
  const aero = 0.5 * air * (VEHICULES[c.vehicule].cda || 0.657) * v * v;
  const aux = t < 20 ? Math.min(4.5, 0.4 + 0.11 * (20 - t)) : 0.4 + 0.08 * Math.max(0, t - 24);
  return ((aero + roul) / 3.6 / RENDEMENT + ARRETS[type] + aux * 1000 / (v * 3.6)) * (VEHICULES[c.vehicule].echelle || 1) * (c.correction || 1);
}

/* vitesse : vitesse libre estimée par le service d'itinéraire, en km/h */
function typeRoute(classes, ref, vitesse) {
  // Les serveurs publics n'envoient pas toujours les classes : la référence « A 6 » ou une vitesse
  // libre de 95 km/h et plus suffisent. OSRM compte 80 % de la limite : 104 pour 130, 88 pour 110, 72 pour 90.
  if (vitesse >= 95) return 'autoroute';
  if (vitesse < 45) return 'ville';
  if (vitesse >= 80) return 'voieRapide';
  if (classes.includes('motorway') || /(^|;)\s*[AN]\s?\d/.test(ref || '')) return 'nationale';
  return 'departementale';
}

/* Réponse OSRM -> { pts, km[], types[], arrets[] } ; types[i] concerne le tronçon i-1 -> i */
function lireTrajet(route) {
  const pts = [], km = [], types = [];
  for (const leg of route.legs) {
    const vit = (leg.annotation && leg.annotation.speed) || [];
    let n = 0;
    for (const s of leg.steps) {
      const g = s.geometry.coordinates;
      const dernier = s.maneuver && s.maneuver.type === 'arrive';
      const moy = s.duration > 0 ? s.distance / s.duration * 3.6 : 50;
      // Une étape peut mêler plusieurs classes : on suit les intersections le long du tracé.
      const inter = s.intersections || [];
      let k = 0, classes = (inter[0] && inter[0].classes) || [];
      for (let i = 0; i < g.length; i++) {
        while (k + 1 < inter.length && inter[k + 1].location[0] === g[i][0] && inter[k + 1].location[1] === g[i][1]) k++;
        if (!pts.length) { pts.push(g[i]); km.push(0); types.push(null); }
        else if (i > 0 && !dernier) {
          const v = vit[n] != null ? vit[n] * 3.6 : moy; n++;
          pts.push(g[i]); km.push(km[km.length - 1] + distance(g[i - 1], g[i]) / 1000);
          types.push(typeRoute(classes, s.ref, v));
        }
        classes = (inter[k] && inter[k].classes) || [];
      }
    }
  }
  return { pts, km, types };
}

/* Ligne simple { pts, km } à partir de points [lon, lat] */
function ligne(pts) {
  const km = [0];
  for (let i = 1; i < pts.length; i++) km.push(km[i - 1] + distance(pts[i - 1], pts[i]) / 1000);
  return { pts, km };
}
/* Part (0 à 1) du trajet a située à plus de `ecart` mètres du trajet b */
function horsTrace(a, b, ecart = 300) {
  const e = echantillon(a, 200);
  return e.filter(q => projeter(b, q.p).ecart > ecart).length / e.length;
}
/* Fin du trajet à partir du kilomètre x */
function restant(tr, x) {
  const i = Math.min(indiceAu(tr.km, x), tr.pts.length - 2);
  return { pts: tr.pts.slice(i), km: tr.km.slice(i).map(k => k - tr.km[i]), types: [null, ...tr.types.slice(i + 1)] };
}

/* Points régulièrement espacés, pour demander les altitudes. */
function echantillon(tr, max) {
  const total = tr.km[tr.km.length - 1], n = Math.max(2, Math.min(max, Math.ceil(total) + 1));
  return Array.from({ length: n }, (_, i) => { const k = total * i / (n - 1); return { km: k, p: pointAu(tr, k) }; });
}
function indiceAu(km, x) { // plus petit i avec km[i] >= x
  let a = 0, b = km.length - 1;
  while (a < b) { const m = (a + b) >> 1; if (km[m] < x) a = m + 1; else b = m; }
  return a;
}
function interp(xs, ys, x) {
  const i = indiceAu(xs, x);
  if (i === 0) return ys[0];
  if (x >= xs[i]) return ys[i];
  const d = xs[i] - xs[i - 1];
  return d ? ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / d : ys[i];
}
function pointAu(tr, x) { return tr.pts[indiceAu(tr.km, x)]; }

/* Cumuls d'énergie (kWh) et de durée (h) le long du trajet.
   relief : [{ km, alt }] ou null ; c.vitesses : km/h par type de route ;
   trafic : { retard (min), incidents: [{ km0, km1, min }] } ou null */
function profil(tr, relief, c, trafic) {
  const wh = {}, parType = {};
  TYPES.forEach(t => { wh[t] = consommation(t, c.vitesses[t], c); parType[t] = 0; });
  const masse = VEHICULES[c.vehicule].masse + (c.charge || 0);
  const kr = [0], er = [0];
  let montee = 0;
  if (relief) for (let i = 1; i < relief.length; i++) {
    const dh = relief[i].alt - relief[i - 1].alt, pot = masse * G * dh / 3.6e6;
    montee += Math.max(0, dh);
    kr.push(relief[i].km); er.push(er[i - 1] + (dh > 0 ? pot / RENDEMENT : pot * REGEN));
  }
  const energie = [0], heures = [0];
  let e = 0, h = 0;
  for (let i = 1; i < tr.km.length; i++) {
    const d = tr.km[i] - tr.km[i - 1], t = tr.types[i];
    e += d * wh[t] / 1000; h += d / c.vitesses[t]; parType[t] += d;
    energie.push(e + interp(kr, er, tr.km[i])); heures.push(h);
  }
  if (trafic && trafic.retard > 0) {
    // Chaque ralentissement compte à sa place ; le reste du retard est réparti sur tout le trajet.
    const total = tr.km[tr.km.length - 1], somme = trafic.incidents.reduce((a, x) => a + x.min, 0);
    const k = somme > trafic.retard ? trafic.retard / somme : 1, reste = Math.max(0, trafic.retard - somme);
    for (let i = 1; i < heures.length; i++) {
      let m = reste * tr.km[i] / total;
      for (const x of trafic.incidents) m += k * x.min * Math.max(0, Math.min(1, (tr.km[i] - x.km0) / Math.max(0.1, x.km1 - x.km0)));
      heures[i] += m / 60;
    }
  }
  return { energie, heures, parType, wh, montee, km: tr.km, total: tr.km[tr.km.length - 1] };
}

/* Position la plus proche sur le trajet : { km, ecart (m) } */
function projeter(tr, p) { return passages(tr, p, Infinity)[0]; }
/* Tous les passages du trajet à moins de `max` mètres de p, dans l'ordre : un aller-retour en donne deux.
   Deux passages à moins de 20 km l'un de l'autre n'en font qu'un, au plus près. */
function passages(tr, p, max) {
  const kx = Math.cos(p[1] * RAD) * RAD * R, ky = RAD * R, seuil2 = max * max, res = [];
  let best = Infinity, km = 0;
  const clore = () => {
    if (best === Infinity) return;
    const x = { km, ecart: Math.sqrt(best) }, d = res[res.length - 1];
    if (d && x.km - d.km < 20) { if (x.ecart < d.ecart) res[res.length - 1] = x; } else res.push(x);
    best = Infinity;
  };
  for (let i = 1; i < tr.pts.length; i++) {
    const ax = (tr.pts[i - 1][0] - p[0]) * kx, ay = (tr.pts[i - 1][1] - p[1]) * ky;
    const dx = (tr.pts[i][0] - p[0]) * kx - ax, dy = (tr.pts[i][1] - p[1]) * ky - ay;
    const l = dx * dx + dy * dy, u = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    const q = (ax + u * dx) ** 2 + (ay + u * dy) ** 2;
    if (q > seuil2) { clore(); continue; }
    if (q < best) { best = q; km = tr.km[i - 1] + u * (tr.km[i] - tr.km[i - 1]); }
  }
  clore();
  return res;
}
/* Kilomètre de chaque étape, dans l'ordre du trajet : une ville traversée deux fois a deux places. */
function placer(tr, points) {
  let avant = 0;
  return points.map(p => {
    const proche = projeter(tr, p), l = passages(tr, p, proche.ecart + 300).filter(x => x.km > avant + 0.5);
    avant = l.length ? l[0].km : Math.max(avant, proche.km);
    return avant;
  });
}

/* Minutes pour passer de a % à b % sur une borne de `kw` */
function tempsCharge(a, b, kw, c) {
  const v = VEHICULES[c.vehicule], xs = v.courbe.map(x => x[0]), ys = v.courbe.map(x => x[1]);
  const froid = c.temperature < 10 ? Math.max(0.65, 1 - 0.0175 * (10 - c.temperature)) : 1;
  let h = 0;
  for (let s = a; s < b - 1e-9; s += 1) {
    const pas = Math.min(1, b - s);
    h += v.batterie * pas / 100 / (Math.min(interp(xs, ys, s + pas / 2) * froid, kw) * 0.95);
  }
  return h * 60;
}

/* Ajoute une voiture : ref = [km/h, Wh/km mesurés], max = kW, minutes = 10 à 80 % (facultatif) */
const FORME = [[0, 0.6], [8, 0.95], [30, 1], [50, 0.8], [65, 0.6], [80, 0.4], [90, 0.25], [100, 0.06]];
function definir(id, { nom, batterie, masse, cda, ref, max, minutes }) {
  const v = VEHICULES[id] = { nom, batterie, masse, cda, echelle: 1 }, doux = { vehicule: id, temperature: 23 };
  v.echelle = ref[1] / consommation('autoroute', ref[0], doux);
  const courbe = k => FORME.map(([s, f]) => [s, Math.min(max, f * k)]);
  v.courbe = courbe(max);
  if (minutes) {
    let a = max * 0.3, b = max * 4;
    for (let i = 0; i < 30; i++) { const m = (a + b) / 2; v.courbe = courbe(m); if (tempsCharge(10, 80, 999, doux) > minutes) a = m; else b = m; }
  }
}
for (const [id, [nom, batterie, masse, cda, wh, max, minutes]] of Object.entries(AUTRES)) definir(id, { nom, batterie, masse, cda, ref: [110, wh], max, minutes });

const ARRET_FIXE = 5, CHARGE_MIN = 5; // minutes perdues par arrêt ; un arrêt recharge au moins 5 % // min : se garer, brancher, payer

/* Énergie en % entre deux arrêts (null = départ ou arrivée), demi-détours compris */
function besoin(pr, c, a, b) {
  const E = x => interp(pr.km, pr.energie, x);
  const demi = s => (s ? Math.max(0, s.detourKm || 0) / 2 * pr.wh.departementale / 1000 : 0);
  return (E(b ? b.km : pr.total) - E(a ? a.km : 0) + demi(a) + demi(b)) / VEHICULES[c.vehicule].batterie * 100;
}

/* Déroulé du trajet avec les bornes choisies. c : socDepart, socMin, socArrivee, socMax ;
   borne.cible (facultatif) : % voulu en repartant ; borne.min (facultatif) : % voulu en y arrivant. */
const seuil = (s, c) => (s ? (s.min != null ? s.min : c.socMin) : c.socArrivee);
function simuler(pr, choisies, c) {
  const st = [...choisies].sort((x, y) => x.km - y.km);
  const H = x => interp(pr.km, pr.heures, x) * 60;
  let soc = c.socDepart, prev = null, minutes = 0, charge = 0, detour = 0, kwh = 0, kmDetour = 0, ok = true;
  const arrets = [];
  for (let i = 0; i <= st.length; i++) {
    const s = st[i] || null;
    minutes += H(s ? s.km : pr.total) - H(prev ? prev.km : 0);
    soc -= besoin(pr, c, prev, s);
    if (!s) break;
    const suivant = st[i + 1] || null;
    const requis = besoin(pr, c, s, suivant) + seuil(suivant, c);
    const arrivee = soc;
    const cible = Math.max(arrivee, 0, s.cible != null ? s.cible : Math.min(c.socMax, Math.max(requis, arrivee + CHARGE_MIN)));
    const tps = tempsCharge(Math.max(0, arrivee), cible, s.kw, c);
    const e = (cible - Math.max(0, arrivee)) / 100 * VEHICULES[c.vehicule].batterie;
    const bas = arrivee < seuil(s, c) - 0.05;
    if (bas) ok = false;
    minutes += (s.detourMin || 0) / 2;
    arrets.push({ borne: s, arrivee, bas, depart: cible, minutes: tps, kwh: e, a: minutes });
    minutes += tps + ARRET_FIXE + (s.detourMin || 0) / 2;
    charge += tps; detour += s.detourMin || 0; kmDetour += Math.max(0, s.detourKm || 0); kwh += e;
    soc = cible; prev = s;
  }
  if (soc < c.socArrivee - 0.05) ok = false;
  return { arrets, socFinal: soc, minutes, charge, detour, kmDetour, kwh, ok };
}

/* Niveau de batterie estimé au kilomètre x, d'après les arrêts simulés */
function socAu(pr, arrets, c, x) {
  const d = [...arrets].reverse().find(a => a.borne.km <= x), E = k => interp(pr.km, pr.energie, k);
  const demi = d ? Math.max(0, d.borne.detourKm || 0) / 2 * pr.wh.departementale / 1000 : 0;
  return Math.max(0, (d ? d.depart : c.socDepart) - (E(x) - E(d ? d.borne.km : 0) + demi) / VEHICULES[c.vehicule].batterie * 100);
}

/* Meilleure suite d'arrêts (durée totale minimale), ou null si aucune ne convient.
   borne.malus (facultatif) : minutes fictives, pour ne retenir un réseau d'appoint que s'il fait gagner davantage.
   borne.impose : arrêt obligatoire. borne.cible et borne.min : niveaux de départ et d'arrivée choisis à la main.
   c.malusArret (facultatif) : minutes fictives par arrêt, pour préférer un trajet avec moins d'arrêts. */
function planAuto(pr, bornes, c) {
  // Un arrêt pour presque rien n'est accepté que si le trajet est impossible autrement.
  return chercherPlan(pr, bornes, c, CHARGE_MIN) || chercherPlan(pr, bornes, c, 0);
}
function chercherPlan(pr, bornes, c, mini) {
  const st = [...bornes].sort((x, y) => x.km - y.km), n = st.length;
  // Prochain arrêt obligatoire après chaque station : on ne peut pas le sauter.
  const borneMax = Array(n + 1).fill(n);
  for (let i = n - 1; i >= 0; i--) borneMax[i] = st[i].impose ? i : borneMax[i + 1];
  if (borneMax[0] === n && c.socDepart - besoin(pr, c, null, null) >= c.socArrivee) return [];
  // Par station, les façons d'y arriver qui ne sont battues ni en durée ni en batterie
  const lab = st.map(() => []);
  const ajouter = (l, x) => {
    if (l.some(y => y.cout <= x.cout && y.soc >= x.soc - 0.01)) return;
    for (let k = l.length - 1; k >= 0; k--) if (x.cout <= l[k].cout && x.soc >= l[k].soc - 0.01) l.splice(k, 1);
    l.push(x);
  };
  const passage = s => (s ? (s.detourMin || 0) + (s.malus || 0) + (c.malusArret || 0) : 0);
  let fin = null;
  for (let j = 0; j < n && j <= borneMax[0]; j++) {
    const a = c.socDepart - besoin(pr, c, null, st[j]);
    if (a >= seuil(st[j], c)) lab[j].push({ cout: passage(st[j]), soc: a, borne: st[j], prec: null });
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; lab[i].length && j <= borneMax[i + 1]; j++) {
      const s = st[j] || null, b = besoin(pr, c, st[i], s), requis = b + seuil(s, c), choisi = st[i].cible;
      if (choisi == null && requis > c.socMax) continue;
      for (const l of lab[i]) {
        const plein = l.soc + mini > c.socMax;
        if (plein && mini && choisi == null && !st[i].impose) continue;
        const dep = Math.max(l.soc, choisi != null ? choisi : Math.max(requis, plein ? 0 : l.soc + mini));
        if (dep < requis) continue;
        const cout = l.cout + ARRET_FIXE + tempsCharge(l.soc, dep, st[i].kw, c) + passage(s);
        if (!s) { if (!fin || cout < fin.cout) fin = { cout, prec: l }; }
        else ajouter(lab[j], { cout, soc: dep - b, borne: s, prec: l });
      }
    }
  }
  if (!fin) return null;
  const res = [];
  for (let l = fin.prec; l; l = l.prec) res.unshift(l.borne);
  return res;
}

/* ---- Bornes OpenStreetMap ---- */
const OPERATEURS = [
  ['electra', 'Electra', /\belectra\b/i, 300], ['atlante', 'Atlante', /\batlante\b/i, 150],
  ['ionity', 'Ionity', /\bionity\b/i, 350], ['fastned', 'Fastned', /\bfastned\b/i, 300],
  ['powerdot', 'Powerdot', /power\s?dot/i, 150], ['bump', 'Bump', /\bbump\b/i, 150],
  ['tesla', 'Tesla', /\btesla\b/i, 150], ['total', 'TotalEnergies', /total\s?energies/i, 150],
  ['allego', 'Allego', /\ballego\b/i, 150],
  ['engie', 'Engie Vianeo', /\b(engie|vianeo)\b/i, 150], ['izivia', 'Izivia', /\bizivia\b/i, 100],
  ['driveco', 'Driveco', /\bdriveco\b/i, 150], ['zunder', 'Zunder', /\bzunder\b/i, 150],
  ['lidl', 'Lidl', /\blidl\b/i, 100], ['leclerc', 'E.Leclerc', /leclerc/i, 100],
].map(([id, nom, re, kw]) => ({ id, nom, re, kw }));

/* Tarifs publics hors abonnement, en France, relevés dans la presse en décembre 2026 (Bevolt, meilleurecharge.fr, lodmi.com).
   La base nationale ne les donne presque jamais : ce sont des repères par réseau, pas le prix exact d'une station. */
const TARIFS_DATE = 'décembre 2026';
const TARIFS = {
  electra: '0,64 €/kWh par carte ; 0,39 à 0,64 € dans l’appli selon l’heure', atlante: 'environ 0,54 €/kWh (pas de grille publiée)',
  ionity: '0,55 à 0,62 €/kWh selon la station', fastned: '0,61 €/kWh ; 0,55 € dans l’appli', powerdot: '0,39 à 0,62 €/kWh selon la station',
  bump: '0,39 à 0,49 €/kWh', tesla: '0,42 à 0,70 €/kWh pour les autres marques, selon la station et l’heure', total: '0,62 à 0,65 €/kWh au-delà de 50 kW',
  allego: '0,59 €/kWh ; 0,56 € dans l’appli', engie: '0,60 à 0,69 €/kWh ; 0,54 € dans l’appli', driveco: '0,49 à 0,54 €/kWh dans les stations Carrefour, non connu ailleurs',
  zunder: 'environ 0,59 €/kWh', lidl: '0,39 €/kWh', leclerc: '0,25 à 0,45 €/kWh', izivia: '0,35 à 0,55 €/kWh',
};
const couleur = kw => (kw >= 300 ? 'rouge' : kw >= 150 ? 'orange' : kw >= 100 ? 'vert' : 'bleu');

function kilowatts(txt) {
  const v = String(txt || '').split(/[;,/]/).map(x => {
    const m = /(\d+(?:\.\d+)?)\s*(kw|kva|w)?/i.exec(x);
    return m ? (/^w$/i.test(m[2] || '') || +m[1] > 2000 ? m[1] / 1000 : +m[1]) : 0;
  });
  return Math.max(0, ...v);
}
function lireBornes(elements, ids) {
  const ops = OPERATEURS.filter(o => ids.includes(o.id)), res = [];
  for (const el of elements) {
    const t = el.tags || {}, lon = el.lon ?? (el.center && el.center.lon), lat = el.lat ?? (el.center && el.center.lat);
    if (lon == null || t.motorcar === 'no' || /^(private|no)$/.test(t.access || '')) continue;
    const op = ops.find(o => [t.operator, t.network, t.brand, t.name].some(x => x && o.re.test(x)));
    if (!op) continue;
    const prises = Object.keys(t).filter(k => /^socket:[^:]+$/.test(k) && t[k] !== 'no');
    if (prises.length && !prises.some(k => /combo/.test(k) || (op.id === 'tesla' && /tesla/.test(k)))) continue;
    const lu = kilowatts(t['socket:type2_combo:output']) || kilowatts(t['charging_station:output']) ||
      kilowatts(t['maxpower']) || kilowatts(t['socket:tesla_supercharger:output']);
    const nb = parseInt(t.capacity, 10) || parseInt(t['socket:type2_combo'], 10) || 0;
    const proche = res.find(b => b.op === op.id && distance(b.p, [lon, lat]) < 150);
    if (proche) { // même station cartographiée en plusieurs points
      proche.nb += nb || 1;
      if (lu && (proche.suppose || lu > proche.kw)) { proche.kw = lu; proche.suppose = false; }
      continue;
    }
    res.push({ id: el.type[0] + el.id, op: op.id, opNom: op.nom, nom: t.name || t.branch || t['addr:city'] || op.nom,
      p: [lon, lat], kw: lu || op.kw, suppose: !lu, nb,
      adresse: [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), [t['addr:postcode'], t['addr:city']].filter(Boolean).join(' ')].filter(Boolean).join(', ') });
  }
  return res;
}

/* ---- Base nationale : liste des stations et état en direct ---- */
/* lignes de bornes-france.json : [réseau, nom, lon, lat, [[kW, "point point…"], …], adresse]
   Seuls les points d'au moins kwMin comptent, pour la puissance comme pour les places libres. */
function lireStations(lignes, ids, kwMin = 0) {
  const res = [];
  for (const [op, nom, lon, lat, groupes, adresse, horaires] of lignes) {
    if (!ids.includes(op)) continue;
    const g = groupes.filter(x => x[0] >= kwMin); if (!g.length) continue;
    const opNom = OPERATEURS.find(o => o.id === op).nom, pdc = g.flatMap(x => x[1].split(' '));
    res.push({ id: 'n' + groupes[0][1].split(' ')[0], op, opNom, nom: nom || opNom, p: [lon, lat], kw: g[0][0], suppose: false, nb: pdc.length, pdc, adresse: adresse || '', horaires: horaires || null,
      groupes: groupes.map(x => ({ kw: x[0], pdc: x[1].split(' ') })) });
  }
  return res;
}
/* CSV national « IRVE dynamique » -> Map(point -> { t, etat, occ }), pour les seuls points voulus */
function lireDirect(csv, voulus) {
  const res = new Map(), lignes = csv.split('\n'), tete = lignes[0].trim().split(',');
  const [iId, iEtat, iOcc, iH] = ['id_pdc_itinerance', 'etat_pdc', 'occupation_pdc', 'horodatage'].map(c => tete.indexOf(c));
  if (Math.min(iId, iEtat, iOcc, iH) < 0) throw new Error('format inattendu');
  for (let i = 1; i < lignes.length; i++) {
    const c = lignes[i].split(','); if (c.length < tete.length) continue;
    const id = c[iId].replace(/[\s*"]/g, '').toUpperCase(); if (!voulus.has(id)) continue;
    const t = Date.parse(c[iH].replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')); if (isNaN(t)) continue;
    const vu = res.get(id); if (!vu || t > vu.t) res.set(id, { t, etat: c[iEtat], occ: c[iOcc] });
  }
  return res;
}
/* Résumé d'une station : null si rien n'est publié pour elle. */
/* horaires : sept listes (lundi d'abord) de [début, fin] en minutes, ou null si ouvert en permanence. t : heure en ms. */
function ouverte(horaires, t) {
  if (!horaires) return true;
  const d = new Date(t), m = d.getHours() * 60 + d.getMinutes();
  return horaires[(d.getDay() + 6) % 7].some(([a, b]) => m >= a && m < b);
}
function txtHoraires(horaires) {
  const J = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'], h = m => `${Math.floor(m / 60)} h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`;
  const t = horaires.map(l => l.map(([a, b]) => `${h(a)} à ${h(b)}`).join(' et ') || 'fermé'), r = [];
  for (let i = 0, j; i < 7; i = j) { j = i + 1; while (j < 7 && t[j] === t[i]) j++; r.push(`${i === 0 && j === 7 ? 'tous les jours' : J[i] + (j - i > 1 ? '-' + J[j - 1] : '')} ${t[i]}`); }
  return r.join(', ');
}

/* Un point « libre » ou « occupé » sans nouvelle depuis 7 jours est compté sans info. */
function etatStation(b, direct, maintenant = Date.now()) {
  const l = (b.pdc || []).map(id => direct.get(id)).filter(x => x && (x.etat === 'hors_service' || maintenant - x.t < 7 * 864e5));
  if (!l.length) return null;
  const n = f => l.filter(f).length;
  const hs = n(x => x.etat === 'hors_service'), marche = x => x.etat === 'en_service';
  const r = { total: b.pdc.length, hs, libres: n(x => marche(x) && x.occ === 'libre'), occupes: n(x => marche(x) && /^(occupe|reserve)$/.test(x.occ)),
    maj: Math.max(...l.map(x => x.t)) };
  r.inconnus = r.total - hs - r.libres - r.occupes;
  r.enPanne = hs === r.total;
  return r;
}

root.Moteur = { passages, placer, ouverte, txtHoraires, ligne, horsTrace, restant, socAu, definir, TARIFS, TARIFS_DATE, couleur, VEHICULES, TYPES, OPERATEURS, ARRET_FIXE, distance, consommation, typeRoute, lireTrajet, echantillon,
  pointAu, indiceAu, interp, profil, projeter, tempsCharge, besoin, simuler, planAuto, kilowatts, lireBornes, lireStations, lireDirect, etatStation };
if (typeof module !== 'undefined') module.exports = root.Moteur;
})(typeof window !== 'undefined' ? window : globalThis);
