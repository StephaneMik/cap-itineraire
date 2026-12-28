#!/usr/bin/env python3
"""Construit bornes-france.json (stations rapides des réseaux gérés) depuis la base nationale IRVE.
Usage : python3 outils/bornes.py [fichier.csv]   sans argument : téléchargement (environ 130 Mo)."""
import collections, csv, io, json, math, os, re, sys, urllib.request
URL = 'https://proxy.transport.data.gouv.fr/resource/consolidation-transport-irve-statique'
SORTIE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bornes-france.json')
KW_MIN, KW_MAX, RAYON = 50, 1000, 150
# Mêmes identifiants que OPERATEURS dans moteur.js
RESEAUX = [(i, re.compile(p, re.I)) for i, p in [
    ('electra', r'\belectra\b'), ('atlante', r'\batlante\b'), ('ionity', r'\bionity\b'), ('fastned', r'\bfastned\b'),
    ('powerdot', r'power\s?dot'), ('bump', r'\bbump\b'), ('tesla', r'\btesla\b'), ('total', r'total\s?energies'),
    ('allego', r'\ballego\b'), ('engie', r'\b(engie|vianeo)\b'), ('driveco', r'\bdriveco\b'), ('zunder', r'\bzunder\b'),
    ('lidl', r'\blidl\b'), ('leclerc', r'leclerc'), ('izivia', r'\bizivia\b')]]

def reseau(r):
    for champ in ('nom_enseigne', 'nom_operateur', 'nom_amenageur'):
        for i, motif in RESEAUX:
            if motif.search(r.get(champ) or ''):
                return i

def nombre(x):
    try: return float((x or '').replace(',', '.'))
    except ValueError: return 0.0

JOURS = {n: i for i, l in enumerate(('mo lu mon lun 1', 'tu ma tue mar 2', 'we me wed mer 3', 'th je thu jeu 4', 'fr ve fri ven 5', 'sa sat sam 6', 'su di sun dim 7')) for n in l.split()}
MOTIF = re.compile(r'(\d\d?):(\d\d)\s*-\s*(\d\d?):(\d\d)|([a-z]+|[1-7](?!\d))(?:\s*-\s*([a-z]+|[1-7](?!\d)))?')

def horaires(texte):
    """Sept listes (lundi d'abord) de [début, fin] en minutes ; None si ouvert en permanence ou illisible."""
    t = (texte or '').strip().lower()
    if not t or '24/7' in t: return None
    sem, jours, suite = [[] for _ in range(7)], [], False
    for m in MOTIF.finditer(t):
        if m[1]:
            a, b = int(m[1]) * 60 + int(m[2]), int(m[3]) * 60 + int(m[4])
            if b % 60 == 59: b += 1
            if b == 0: b = 1440
            if a > 1440 or b > 1440: return None
            for j in jours or range(7):
                if a < b: sem[j].append([a, b])
                else: sem[j].append([a, 1440]); sem[(j + 1) % 7].append([0, b])  # ferme après minuit
            suite = False
        else:
            if m[5] not in JOURS or (m[6] and m[6] not in JOURS): return None
            if not suite: jours = []
            suite, a, b = True, JOURS[m[5]], JOURS[m[6] or m[5]]
            jours += [(a + k) % 7 for k in range((b - a) % 7 + 1)]
    sem = [sorted(x) for x in sem]
    total = sum(b - a for l in sem for a, b in l)
    return None if total < 600 or total >= 7 * 1440 - 70 else sem  # moins de 10 h par semaine : saisie douteuse

def metres(a, b):
    return math.hypot((a[0] - b[0]) * math.cos(math.radians(a[1])), a[1] - b[1]) * 111195

def lire(flux):
    stations, cases, vus = [], collections.defaultdict(list), set()
    for r in csv.DictReader(flux):
        op = reseau(r)
        if not op or (r.get('prise_type_combo_ccs') or '').lower() not in ('true', '1'): continue
        kw = nombre(r.get('puissance_nominale'))
        if kw > 2000: kw /= 1000  # saisi en watts
        lon, lat = nombre(r.get('consolidated_longitude')), nombre(r.get('consolidated_latitude'))
        pdc = re.sub(r'[\s*]', '', r.get('id_pdc_itinerance') or '').upper()
        if not KW_MIN <= kw <= KW_MAX or not (-5.5 < lon < 10 and 41 < lat < 51.5) or not re.fullmatch(r'[A-Z0-9_-]+', pdc) or pdc in vus: continue
        vus.add(pdc)
        cx, cy = int(lon * 200), int(lat * 200)
        s = next((s for dx in (-1, 0, 1) for dy in (-1, 0, 1) for s in cases[cx + dx, cy + dy]
                  if s['op'] == op and metres(s['p'], (lon, lat)) < RAYON), None)
        if not s:
            s = {'op': op, 'noms': collections.Counter(), 'adresses': collections.Counter(), 'p': (lon, lat), 'pdc': [], 'horaires': collections.Counter()}
            stations.append(s); cases[cx, cy].append(s)
        s['noms'][' '.join((r.get('nom_station') or '').split())[:80]] += 1
        s['adresses'][' '.join((r.get('adresse_station') or '').split()).strip(' ,')[:140]] += 1
        s['pdc'].append((pdc, round(kw)))
        s['horaires'][json.dumps(horaires(r.get('horaires')), separators=(',', ':'))] += 1
    # Quelques stations isolées sont à l'étranger (Bruxelles…) : la France a partout 6 stations à moins de 60 km.
    return [s for s in stations if sum(metres(s['p'], t['p']) < 60000 for t in stations) >= 6]

def ligne(s):
    # Nom le plus fréquent : quelques points isolés portent le nom d'une autre station.
    parkw = collections.defaultdict(list)
    for i, kw in sorted(s['pdc']): parkw[kw].append(i)
    nom = re.sub(r'^IONITY GmbH (?=IONITY)', '', s['noms'].most_common(1)[0][0])
    h = json.loads(s['horaires'].most_common(1)[0][0])
    return [s['op'], nom, round(s['p'][0], 5), round(s['p'][1], 5),
            [[kw, ' '.join(parkw[kw])] for kw in sorted(parkw, reverse=True)], s['adresses'].most_common(1)[0][0]] + ([h] if h else [])

def main():
    if len(sys.argv) > 1: flux = open(sys.argv[1], encoding='utf-8', newline='')
    else: flux = io.TextIOWrapper(urllib.request.urlopen(URL, timeout=300), encoding='utf-8', newline='')
    st = lire(flux)
    n = collections.Counter(s['op'] for s in st)
    print(dict(n), sum(len(s['pdc']) for s in st), 'points')
    # Un fichier source tronqué ne doit pas remplacer une bonne liste.
    if n['electra'] < 200 or n['atlante'] < 100 or len(st) < 2500: sys.exit('Liste trop courte : fichier non remplacé.')
    st.sort(key=lambda s: (s['op'], min(s['pdc'])))
    with open(SORTIE, 'w', encoding='utf-8') as f:
        f.write('[\n' + ',\n'.join(json.dumps(ligne(s),
                ensure_ascii=False, separators=(',', ':')) for s in st) + '\n]\n')

if __name__ == '__main__': main()
