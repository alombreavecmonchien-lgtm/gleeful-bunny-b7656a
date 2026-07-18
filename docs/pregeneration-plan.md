# Plan de pré-génération des données Overpass

_Document de conception — à valider avant tout code._

## TL;DR (5 lignes)

Découper chaque ville couverte en tuiles slippy z=14 (~2 km²/tuile), pré-générer un JSON par tuile via un script Python qui interroge Overpass hors production, publier ces JSON dans `data/{ville}/tiles/14/{x}/{y}.json` servis par le CDN Netlify. Le frontend fetch d'abord les tuiles statiques (100 ms, offline-capable via Service Worker) et ne retombe sur Overpass qu'hors zone couverte. Un manifeste `data/coverage.json` déclare quelles villes/tuiles sont disponibles. Régénération manuelle mensuelle en phase 1, GitHub Actions hebdomadaire en phase 3. Objectif : éliminer 95 % des appels Overpass en production, transformer alombre en app quasi-offline dans ses villes.

---

## 1. Modèle de données

### Format retenu : JSON pré-parsé compact, une tuile par fichier

On ne stocke **pas** le format brut Overpass (verbeux : chaque way référence des node IDs qu'on doit joindre ensuite). On stocke un format déjà proche de ce que la fonction `loadBBox()` retourne aujourd'hui côté client — coords baked in, pas de map `nodesById` à reconstruire.

**Schéma d'une tuile :**

```json
{
  "v": 1,
  "city": "paris",
  "z": 14, "x": 16600, "y": 11274,
  "bbox": { "s": 48.856, "w": 2.336, "n": 48.870, "e": 2.351 },
  "generatedAt": "2026-07-15T08:00:00Z",
  "sourceOsmDate": "2026-07-12",
  "buildings": [
    { "id": 1234567, "h": 18, "c": [[48.858,2.340], [48.858,2.341], ...] }
  ],
  "highways": [
    { "id": 987654, "t": "residential", "n": "Rue de Rivoli",
      "c": [[48.858,2.340], [48.859,2.341], ...] }
  ],
  "pois": {
    "water":   [{ "lat": 48.859, "lon": 2.341 }],
    "benches": [{ "lat": 48.858, "lon": 2.343 }],
    "toilets": [{ "lat": 48.857, "lon": 2.344 }]
  },
  "parks": [
    { "id": 555, "label": "Jardin des Tuileries", "dogPark": false,
      "c": [[48.863,2.327], [48.864,2.335], ...] }
  ]
}
```

Notes :
- `v` : version de schéma, bumped si le format change.
- `bbox` : redondant avec `z/x/y` mais économise un calcul côté client.
- `sourceOsmDate` : date de l'OSM extract utilisé, pour audit.
- Clés courtes (`h`, `c`, `n`, `t`) : ~15 % de gain en taille sans perte de lisibilité.
- Coords à 5 décimales max (précision ~1 m) : suffisant pour piéton, encore 20–30 % de gain.

### Tout dans un fichier par tuile, pas de séparation par type

Pourquoi pas 4 fichiers `buildings.json` / `highways.json` / `pois.json` / `parks.json` par tuile ? Parce que :
- Le client a besoin des 4 en même temps (moteur de graphe + carte + ombre).
- 4 fetches HTTP × 4 tuiles = 16 requêtes, chacune avec latence CDN.
- 1 fetch par tuile = 4 requêtes totales. Plus rapide, plus simple à cacher.

### Estimation de taille

Pour une tuile z=14 à Paris latitude (~48.85°), tuile = ~1.6 km × ~1.2 km ≈ 2 km² :

| Zone | Bâtiments | Rues | POIs | Parcs | Raw JSON | + gzip | + brotli |
|---|---|---|---|---|---|---|---|
| Paris centre dense | 400–600 | 150–200 | 30–50 | 5–15 | 1.5–3 MB | 400–800 KB | 300–600 KB |
| Paris périph. | 100–250 | 60–100 | 10–20 | 3–8 | 400–800 KB | 100–250 KB | 80–180 KB |
| Ville moyenne (Nantes) | 150–300 | 80–120 | 15–25 | 5–10 | 500 KB–1 MB | 130–300 KB | 100–220 KB |

**Poids total par ville** (Netlify sert en brotli) :

| Ville | Tuiles z=14 | Poids brotli estimé |
|---|---|---|
| Paris intra-muros | ~60 | ~25 MB |
| Lyon | ~30 | ~10 MB |
| Marseille | ~50 | ~15 MB |
| Toulouse, Bordeaux | ~30 chacune | ~10 MB |
| Nice, Nantes, Lille, Strasbourg, Montpellier | ~25 chacune | ~7 MB |

**Total 10 villes : ~120 MB brotli**, ~300 MB raw. Confortable pour Netlify (limite pratique 500 MB par site sur plan Starter/Pro, à confirmer).

### Nommage retenu

```
data/
├── coverage.json                                    ← manifeste global
├── paris/
│   ├── manifest.json                                ← liste tuiles + timestamps
│   └── tiles/14/
│       ├── 8290/5637.json
│       ├── 8290/5638.json
│       └── ...
├── lyon/
│   └── ...
└── ...
```

Convention **slippy tiles OSM** (z/x/y). Standard, testé, compatible avec toutes les libs de tile math. Le chemin est prévisible côté client : pas besoin de listing.

**Alternative écartée :** `data/paris/tile-{lat}-{lon}.json` avec grille custom. Plus lisible visuellement mais réinvente une roue standard, et alignement défectueux si un jour on veut réutiliser les tuiles avec un autre outil.

---

## 2. Tiling strategy

### Zoom fixe z=14 pour le stockage

- Une tuile z=14 = ~2 km² à Paris latitude. Une balade de 45 min (~4 km parcourus, rayon ~2 km) tient dans **4 tuiles** en moyenne.
- Le zoom d'affichage de la carte reste libre côté client (Leaflet peut afficher n'importe quel zoom).
- MIN_ZOOM=15 dans le code actuel reste pertinent pour le déclencheur "charger ce quartier" — z=14 tiles pour les données, z=15+ pour l'affichage utilisateur.

### Mapping géoloc → tuiles à charger

Le client calcule :

```
1. bbox de la balade envisagée (rectangle englobant l'itinéraire potentiel)
2. tiles = tileCover(bbox, z=14)   // 1 à 9 tuiles typiquement
3. pour chaque tuile :
    a. clé cache = "{ville}/14/{x}/{y}"
    b. si en IndexedDB et frais (<7 jours) → utiliser
    c. sinon → fetch /data/{ville}/tiles/14/{x}/{y}.json
    d. si 404 → fallback Overpass pour la seule bbox de cette tuile
4. merger tous les résultats en la structure { buildings, highways, pois, parks }
```

### Grid schema ASCII

```
          Paris intra-muros ~ 10×10 km
     ┌───┬───┬───┬───┬───┬───┬───┐
     │   │   │   │   │   │   │   │   Chaque case = 1 tuile z=14
     ├───┼───┼───┼───┼───┼───┼───┤   (~1.6 km × 1.2 km ≈ 2 km²)
     │   │   │◉◉◉│◉◉◉│◉◉◉│   │   │
     ├───┼───┼───┼───┼───┼───┼───┤   ◉ = tuile chargée pour une
     │   │   │◉◉◉│◉◉◉│◉◉◉│   │   │       balade de 45 min avec
     ├───┼───┼───┼───┼───┼───┼───┤       rayon ~2 km
     │   │   │◉◉◉│◉◉◉│◉◉◉│   │   │
     ├───┼───┼───┼───┼───┼───┼───┤   Total : 9 tuiles × ~500 KB brotli
     │   │   │   │   │   │   │   │           = ~4.5 MB CDN, ~15 tuiles/s
     └───┴───┴───┴───┴───┴───┴───┘           (Netlify Edge)
```

### Gestion des zooms

Le stockage est mono-zoom (z=14). Pas de génération multi-zoom (LOD) en phase 1 : les données OSM sont vectorielles, le client peut afficher/filtrer selon le zoom d'affichage sans avoir de version simplifiée. Si un jour on veut alléger sur mobile bas de gamme, on ajoutera un z=12 avec seulement les grands bâtiments et les routes principales.

---

## 3. Pipeline de génération

### Nouveau script `tools/generate-data.py`, séparé de `generate-cities.py`

Deux concerns distincts : le premier écrit les pages HTML par ville (contenu), le second aspire Overpass et écrit les tuiles JSON (données). Les faire cohabiter dans un même script empile la complexité. Nommer `generate-cities.py` → pages, `generate-data.py` → données. `villes.json` reste la source de vérité partagée (extension : ajout d'un champ `bbox` optionnel par ville).

### CLI

```
python tools/generate-data.py --city=paris [--tiles=all|missing|stale] [--dry-run]
python tools/generate-data.py --all         # toutes les villes de villes.json
python tools/generate-data.py --city=paris --tile=8290,5637   # une seule tuile (debug)
```

### Une requête Overpass par tuile

Deux avantages :
- **Robustesse** : une tuile plantée = une tuile à rejouer, pas 100.
- **Payload** : chaque requête tient largement dans `[timeout:25]` (2 km², ~800 KB max).

Une seule requête par ville serait plus rapide au happy path mais retombe dans les mêmes problèmes qu'en production (timeout, mémoire côté serveur).

### Rate limiting et politesse

- 1 requête Overpass toutes les **3 secondes** minimum (throttle client-side dans le script).
- Rotation entre `overpass-api.de`, `overpass.private.coffee`, `overpass.kumi.systems` — utiliser un mirror différent pour chaque tuile consécutive.
- Header `User-Agent: alombre-net-datagen/1.0 (glen.2c@gmail.com)` pour être joignable si on cause souci.

### Gestion des erreurs / reprises (idempotent)

Chaque ville a son `data/{ville}/manifest.json` :

```json
{
  "v": 1, "city": "paris",
  "generatedAt": "2026-07-15T08:32:11Z",
  "sourceOsmDate": "2026-07-12",
  "tileZ": 14,
  "tiles": {
    "8290,5637": { "generated": "2026-07-15T08:12:03Z", "size": 512340, "bytes": 421120 },
    "8290,5638": { "generated": "2026-07-15T08:12:07Z", "size": 380122, "bytes": 315008 },
    "8290,5639": { "error": "OVERPASS_TIMEOUT", "attemptedAt": "2026-07-15T08:12:15Z", "retries": 3 }
  }
}
```

Le script :
- lit le manifest au démarrage
- ignore les tuiles déjà `generated` (mode `--tiles=missing` par défaut)
- refait les tuiles en `error` avec backoff
- met à jour le manifest au fur et à mesure (crash safe : dump après chaque tuile)

### Cadence recommandée

- **Villes principales (Paris, Lyon)** : mensuel, aligné sur les extracts Geofabrik.
- **Autres villes** : trimestriel.
- **À la demande** : après un événement OSM notable (grosse mapping party locale, redécoupage administratif).

Buildings et rues OSM changent lentement. Une donnée de 3 mois est encore excellente. Ce n'est pas Waze — on ne fait pas de trafic temps réel.

---

## 4. Impact frontend

### Nouveau flow — `js/tiles.js` en amont d'`overpass.js`

```
Client demande : "data pour bbox X"
        │
        ▼
   ┌────────────────────────────────────┐
   │ 1. Coverage.json — bbox couvertes ?│
   └────────────────────────────────────┘
        │
        ├── OUI ────────► 2. Calcul tuiles z=14 à charger
        │                │
        │                ▼
        │           ┌────────────────────────────┐
        │           │ 3. Pour chaque tuile :     │
        │           │    a. IndexedDB frais ?    │
        │           │    b. sinon fetch /data/…  │
        │           │    c. si 404 → Overpass    │
        │           │       fallback tuile only  │
        │           └────────────────────────────┘
        │                │
        │                ▼
        │           4. Merge → { buildings, highways, ... }
        │
        └── NON ────────► Fallback Overpass classique (comportement actuel)
```

### Détection "zone non couverte"

Deux niveaux :

- **Grossier** : `coverage.json` contient la liste des villes couvertes et leur bbox. Si la géoloc utilisateur est hors de toute bbox → skip statique, direct Overpass.
- **Fin** : au niveau tuile, un 404 sur un fichier JSON déclenche le fallback Overpass **pour cette seule tuile**. Utile pour un utilisateur au bord d'une ville (Paris centre couvert, banlieue partielle).

### `coverage.json`

```json
{
  "v": 1,
  "generatedAt": "2026-07-15T09:00:00Z",
  "tileZ": 14,
  "cities": [
    {
      "slug": "paris",
      "bbox": { "s": 48.815, "w": 2.224, "n": 48.902, "e": 2.470 },
      "tilesGenerated": 58,
      "lastGenerated": "2026-07-15T08:32:11Z"
    },
    { "slug": "lyon", ... }
  ]
}
```

Chargé une fois au démarrage, mis en cache localStorage. Le client s'y réfère avant chaque requête bbox.

### Villes non couvertes

Le comportement actuel reste **identique** hors zones couvertes : bouton "Charger ce quartier", `loadBBox` → Overpass. Zéro régression. Après avoir appliqué les quick wins A+B+C+D+E+F du diagnostic précédent, ce chemin sera lui aussi robuste.

---

## 5. Déploiement

### Où stocker les JSON ?

Trois options honnêtement examinées :

| Option | Pour | Contre | Verdict |
|---|---|---|---|
| **Dans le repo Git** (`data/` versionné) | Simple, atomique avec le code, rollback facile | Repo lourd (clone 300 MB), historique gonflé si régénération fréquente | ✅ **Phase 1** — 100 MB c'est OK |
| Repo Git séparé `alombre-data` | Découplage propre code / données | Deux repos à orchestrer, nouveau workflow CI | Envisageable en phase 3 |
| Storage externe (R2, S3, B2) | Découplage total | CORS, key management, latence pas forcément meilleure que Netlify | Non nécessaire à cette échelle |
| Git LFS | Standard pour blobs | Complexité, Netlify support LFS mais quotas dédiés | Non — nos JSON ne sont pas des blobs |
| Netlify Large Media | (pas retenu) | Deprecated par Netlify depuis 2024 | Non |

**Recommandation :** en phase 1, commit dans `data/` du repo existant. Ajouter `data/**` à `.gitattributes` pour signaler "generated content, treat as binary in diffs". Si le repo devient inconfortable (temps de clone > 30 s) → migration vers repo séparé en phase 3.

### Impact sur le build Netlify

Aucun. Netlify ne construit rien (site statique, `publish = "."`). L'ajout de `data/` ne rallonge que l'upload initial. Régénérations = nouveaux commits = nouveaux déploiements incrémentaux. Netlify sert les fichiers en HTTP direct depuis son edge, avec brotli automatique sur les JSON. Cache-Control géré via `netlify.toml` :

```toml
[[headers]]
  for = "/data/*/tiles/*/*.json"
  [headers.values]
    Cache-Control = "public, max-age=604800"   # 7 jours navigateur
    Netlify-CDN-Cache-Control = "public, max-age=2592000"   # 30 jours CDN
```

### Bandwidth Netlify

Limite Netlify plan gratuit : 100 GB/mois. Estimation : 10 000 visites/mois × 4 tuiles × 400 KB brotli = **16 GB**. Très confortable, même avec 10× plus de trafic.

---

## 6. Découpage en phases

### Phase 1 — POC Paris (2–3 jours de dev)

Objectif : **prouver que le pipeline tourne bout en bout**, sur Paris uniquement.

- `tools/generate-data.py` : squelette minimal, une ville à la fois.
- Génération des ~60 tuiles Paris centre en une soirée (~3 min avec throttle).
- `js/tiles.js` : nouveau module chargeant tuiles + fallback Overpass.
- Modif `js/overpass.js` : hook pour permettre l'invocation par bbox restreinte (déjà OK avec `loadBBox`).
- `coverage.json` avec Paris seul.
- Test grandeur nature : ouvrir alombre à Paris → tuiles statiques, hors Paris → Overpass.

### Phase 2 — Extension aux 9 autres villes (1 semaine)

- Ajouter `bbox` dans `villes.json` pour chaque ville (soit à la main, soit computed via Nominatim au démarrage du script).
- Boucle `--all` : régénérer les 10 villes en une passe.
- Ajuster taille : ~120 MB brotli.
- Vérifier qu'aucune ville n'a un trou de couverture au bord.

### Phase 3 — Automatisation CI (2–3 jours)

- Workflow GitHub Actions hebdomadaire (cron nuit du dimanche).
- Il exécute `generate-data.py --all --tiles=stale`, commit + push si diff.
- Netlify détecte le push → déploie.
- Notification email si `--tiles=error` reste non résolu après 3 semaines.

### Phase 4 — Optimisation

- **Ne pas** retirer le fallback Overpass en production. Il reste utile pour :
  - Utilisateurs hors zones couvertes.
  - Bord de ville, tuiles manquantes.
  - Filet de sécurité si `data/` corrompu.
- Éventuellement : ajout d'un z=12 léger pour les affichages carte de vue d'ensemble.
- Compression binaire (Protobuf / FlatGeobuf) si le poids devient un souci : passage à ~30 % du JSON brotli. **Pas nécessaire à cette échelle** — JSON reste lisible et débogable.

---

## 7. Risques et alternatives

### Risques identifiés

| Risque | Probabilité | Mitigation |
|---|---|---|
| Netlify quota storage dépassé | Faible (120 MB / 500 MB) | Repo séparé si dépassé |
| Netlify quota bandwidth dépassé | Faible avec brotli + cache long | Cloudflare devant Netlify si un jour trafic explose |
| Overpass down pendant génération | Moyenne | Script idempotent, tuiles en erreur rejouées la fois d'après |
| Données obsolètes (nouveau bâtiment) | Certaine (chaque semaine) | Régénération mensuelle, l'algo tourne quand même sans le bâtiment manquant |
| Bord de ville mal couvert | Certaine | Fallback Overpass par tuile résout ça naturellement |
| Bug dans le format JSON custom | Moyenne | Champ `v` versionné, tests d'intégration côté client au déploiement |
| Coût mental du dual pipeline (statique + fallback) | Certaine | Documentation ici, tests des deux chemins |

### Alternative sérieuse : Valhalla ou OSRM auto-hébergé

Un moteur de routing dédié auto-hébergé résoudrait aussi le problème, mais :
- **Refonte lourde** : réécrire `js/graph.js` pour parler à un service HTTP.
- **Perte de contrôle** sur les priorités (ombre, herbe, POIs) qui sont notre valeur — un routeur généraliste ne connaît pas nos règles.
- **Coût infra** : VPS 2 vCPU + 4 GB RAM ≈ 15 €/mois. Dépendance opérationnelle nouvelle.
- **Overpass reste nécessaire** pour bâtiments (pour l'ombre) et POIs — le problème n'est pas résolu à la racine.

C'est la bonne réponse si un jour alombre couvre 50 villes et que la maintenance de tuiles JSON devient absurde. À ce stade, non.

### Alternative écartée : offloader vers un service hébergé (Mapbox, Stadia)

Coût par requête. Compromis vendor lock-in. Contre le principe "gratuit, sans compte, sans pub".

---

## 8. Prochaine action concrète

**Premier commit après validation de ce plan :**

```
feat: squelette générateur de données pré-générées (Paris, 1 tuile)
```

Contenu :
- Nouveau fichier `tools/generate-data.py` — ~150 lignes, capable de :
  - Prendre `--city=paris --tile=8290,5637`.
  - Interroger Overpass sur la seule bbox de cette tuile.
  - Parser et compacter au format défini section 1.
  - Écrire `data/paris/tiles/14/8290/5637.json`.
  - Écrire un `data/paris/manifest.json` avec cette seule tuile.
- Un `data/coverage.json` avec Paris et sa bbox intra-muros.
- Le fichier JSON produit committé pour prouver que le pipeline sort quelque chose de valide.

**Volontairement pas dans ce commit :**
- Aucun changement frontend.
- Aucun autre fichier de ville.
- Aucun script de boucle sur toutes les tuiles.

Objectif : **une preuve minimale que le format tient debout**. Ensuite on itère : boucle sur les tuiles Paris (commit 2), module `js/tiles.js` côté client (commit 3), etc.

---

## Annexe — Décisions à valider

Points à trancher explicitement avant de coder :

1. **Zoom de tile = z=14** (fixe). Confirmé ?
2. **Clés courtes** dans le JSON (`h`, `c`, `t`, `n`). Cohérent avec ta philosophie "lisible" ? On peut passer en clés longues (+15 % taille) si tu préfères débuggabilité.
3. **`data/` dans le repo principal** en phase 1. OK avec le fait que le repo passe à ~200 MB à moyen terme (300 MB raw JSON + historique) ?
4. **Fallback Overpass conservé indéfiniment** en production. Confirmé (vs. mode "erreur explicite hors zones couvertes") ?
5. **Cadence régénération mensuelle** par défaut. Ou trimestrielle acceptable pour éviter le bruit dans l'historique Git ?
6. **Ne pas versionner OSM en amont** (pas de commit de PBF/extracts). On dépend d'Overpass au moment de la génération, point.

Quand tu valides les 6, on démarre le commit 1.

---

## État d'avancement

### Décisions validées (9 juillet 2026)

1. ✅ Zoom stockage = **z=14** (~2 km²/tuile)
2. ✅ Clés JSON courtes (`h`, `c`, `t`, `n`, `dp`)
3. ✅ `data/` dans le repo Git principal en phase 1
4. ✅ Fallback Overpass conservé **indéfiniment** (bord de ville, hors zones couvertes, filet)
5. ✅ Cadence de régénération **trimestrielle** (moins de bruit dans l'historique Git)
6. ✅ Pas de versioning de l'extract OSM brut — dépendance Overpass au moment de la génération

### Phase 1 — POC Paris (démarrée)

**Commit `feat: générateur de tuiles Overpass + POC 1 tuile Paris (phase 1/4)`** livré. Contenu :

- `tools/generate-data.py` (~340 lignes, stdlib Python pure) :
  - Argparse `--city`, `--tiles X,Y [X,Y ...]`, `--force`, `--fixture PATH`.
  - Math slippy z/x/y ↔ bbox propre (`bbox_from_tile`).
  - Pool de 4 mirrors Overpass avec rotation par tentative.
  - Backoff exponentiel 5 → 10 → 20 → 40 s, 4 tentatives max par tuile.
  - Rate-limit 3 s entre tuiles.
  - Timeout client 60 s (marge sur `[timeout:35]` serveur).
  - User-Agent identifiable (`alombre-net-datagen/1.0`).
  - Idempotent : tuile présente = skip ; `--force` pour refaire.
  - Manifest par ville mis à jour à chaque tuile (crash safe).
- `tools/fixtures/paris-pantheon-tile-sample.json` : réponse Overpass réaliste hand-crafted pour la tuile Panthéon, permettant validation offline et CI.
- `data/paris/tiles/14/8298/5637.json` : première tuile générée (Panthéon).
- `data/paris/manifest.json` : manifest initial.

**Décision technique prise en cours de route :** ajout du mode `--fixture PATH` au script. Motif : le sandbox de génération (environnement Cowork sans egress HTTP) ne peut pas atteindre Overpass. La fixture permet de valider bout-en-bout la structure de données, la CI future en gagne un chemin de test déterministe, et le dev offline devient possible.

**Note critique sur la tuile committée :** elle est marquée `"source": "fixture:paris-pantheon-tile-sample.json"` dans le JSON et dans le manifest. Ce n'est PAS une vraie tuile Overpass — c'est une fixture représentative (5 bâtiments, 4 rues, 5 POIs, 3 parcs). Une vraie tuile Paris centre pèsera **~1-2 MB raw / ~400 KB brotli**, pas 1.8 KB. Glen doit relancer sur sa machine :

```
python3 tools/generate-data.py --city paris --tiles 8298,5637 --force
```

qui écrasera la tuile fixture par la vraie tuile Overpass. Après cela, retirer `"source"` du manifest si on veut. Le champ `source` reste utile pour distinguer les tuiles générées par Overpass vs. par fixture.

### Phase 2 — Câblage complet (livrée côté code, données à générer)

**Commits livrés :**

- `feat: mode --all-tiles pour couvrir toute une ville` — champ `bbox` ajouté aux 10 villes de `villes.json`, mode `--all-tiles` et `--dry-run` dans `tools/generate-data.py`.
- `feat: consommation tuiles pré-générées avec fallback Overpass` — nouveau module `js/tiles.js` (fetch, dédupe, dénormalisation vers le format `overpass.js`), câblage dans `js/overpass.js` (les tuiles sont tentées d'abord, fallback transparent si null/erreur), inclusion dans les 10 pages HTML, `data/coverage.json` créé (Paris `partial: true`).

**Dry-run global au 9 juillet 2026 :**

| Ville | Tuiles z=14 | Estimation temps |
|---|---|---|
| Paris | 84 | ~21 min |
| Lyon | 36 | ~9 min |
| Marseille | 35 | ~9 min |
| Toulouse | 20 | ~5 min |
| Bordeaux | 25 | ~6 min |
| Nice | 16 | ~4 min |
| Nantes | 16 | ~4 min |
| Lille | 16 | ~4 min |
| Strasbourg | 20 | ~5 min |
| Montpellier | 12 | ~3 min |
| **Total** | **280** | **~70 min** |

**Reste à faire côté données** (Glen, sur son Mac ce soir) : lancer `--all-tiles` pour chaque ville et pousser le résultat. Cf. `docs/generation-workflow.md`.

**Test côté code, sans Overpass**, réalisé sur la tuile fixture Panthéon : `mergeTiles` produit exactement `{ buildings: {id, coords, height}, highways: {id, nodeIds, tags}, nodesById: Map, pois: {water/benches/toilets: [{lat, lon, label}]}, parks: [{coords, lat, lon, label, dogPark}] }` — format bit-pour-bit compatible avec ce qu'`overpass.js` retournait avant. Aucune modif dans `graph.js`, `shadows.js`, `cool.js`, `app.js`. Zéro nouveau CSS.

### Phase 3 — Automatisation (squelette prêt, désactivé)

**Commit livré :**

- `docs: workflow de génération + squelette CI (phase 3)` — `docs/generation-workflow.md` (guide opérationnel Glen : dry-run, sanity check, `--all-tiles` par ville, mise à jour `coverage.json`, commit/push, vérif prod) + `.github/workflows/regenerate-tiles.yml` (workflow_dispatch avec inputs `cities` et `force`, cron trimestriel commenté en attendant remote Git).

**À activer plus tard** : configurer un remote GitHub, décommenter la ligne `schedule:`.

### Phase 4 — À faire une fois les données en prod

- Ajouter les Cache-Control CDN dans `netlify.toml` (7 j browser, 30 j CDN, cf. section 5 de ce doc).
- Étendre `sw.js` (Service Worker) pour intercepter et cacher les réponses tuiles — permet de survivre à un rafraîchissement iOS.
- Retrait éventuel du champ `source: "fixture:..."` du manifest Paris une fois la vraie tuile Panthéon en place (Glen le fait au moment du `--force` sur cette tuile).
