# Cap Itinéraire

Planificateur de trajets pour Xpeng G6 Performance. Application web installable (PC Windows, Android).

- Consommation calculée selon la vitesse moyenne saisie par type de route, la température, la pluie, la charge et le relief
- Correction réglable à partir d'une consommation lue dans la voiture
- Bornes filtrées par réseau (préféré, en appoint, ignoré), puissance souhaitée et distance ; détour calculé par la route
- État en direct des bornes en France : libres, occupées, hors service
- % de batterie réglable à destination, en arrivant à chaque borne et en repartant
- Arrêts proposés automatiquement ou choisis à la main ; ouverture dans Google Maps ou Waze (un arrêt à la fois), adresse à copier pour l'appli Xpeng
- Autres voitures au choix (chiffres EV Database) ou à renseigner ; Xpeng G6 par défaut à chaque ouverture
- Aller-retour, avec ou sans les mêmes étapes, temps sur place compris ; chaque passage devant une station est compté à part
- Jusqu'à trois trajets, dont un sans péage quand il existe (OSRM et Valhalla)
- Circulation TomTom, avec une clé gratuite personnelle gardée sur l'appareil ; suivi en route qui propose un autre trajet s'il fait gagner 5 min
- Favoris et dix derniers trajets, ouverture dans ABRP
- Passage d'un appareil à l'autre par un lien contenant le trajet

Les réglages restent sur l'appareil. Les lieux saisis et le tracé sont envoyés aux services utilisés :
Géoplateforme IGN (adresses, altitudes), Photon (adresses hors de France), OSRM et Valhalla (itinéraires), TomTom si une clé est saisie (circulation), Overpass (bornes hors de France), OpenStreetMap (fond de carte).

## Accès
Un code est demandé sur chaque nouvel appareil ; un appareil de confiance ne le redemande pas. Le code se change par appareil dans « Accès et appareil ». Nouveau code pour tous : `node outils/code.js`, puis
publier `acces.js`. C'est un verrou d'usage : le code source est public, mais aucun trajet ni favori ne quitte l'appareil.

## Bornes
Tarifs : repères par réseau hors abonnement (`TARIFS` dans `moteur.js`), à relire de temps en temps. Les logos appartiennent à leurs marques.
`bornes-france.json` vient de la base nationale IRVE (transport.data.gouv.fr, Licence Ouverte). Le workflow `bornes.yml` le reconstruit
chaque lundi ; à la main : `python3 outils/bornes.py`. L'état en direct est lu à l'ouverture d'un trajet puis toutes les 5 min.

Limites : pas de vent, de péage ni de prévision d'occupation ; pas d'état en direct hors de France ; courbes de recharge approchées.

## Essai et tests
    python3 -m http.server 8765      # puis http://localhost:8765/
    node --test tests/*.test.js

## Données et batterie
Rien ne tourne quand l'application est masquée ou fermée : minuteries arrêtées, pas de GPS continu ni de tâche de fond. Un relevé de l'état des bornes pèse 2 Mo.

## Horaires
Les horaires des stations viennent de la base nationale (rien n'est noté pour celles ouvertes en permanence). Une station fermée à l'heure du passage n'est pas proposée. Les jours fériés ne sont pas connus.
