# Workflow de génération des tuiles de données

_Guide opérationnel pour Glen — étapes copiables, checks à chaque palier._

Ce document décrit ce qu'il faut taper depuis un Mac (ou tout poste avec Python 3.10+ et un accès internet libre) pour peupler `data/**` avec les vraies tuiles Overpass. Le script est en stdlib pure, donc pas d'`pip install` obligatoire.

## Pré-requis

- Python 3.10 ou plus (`python3 --version`).
- Le repo cloné, avec un remote Git ou au moins la branche `main` à jour localement.
- Un accès internet non filtré (les mirrors Overpass sont sur `overpass-api.de`, `overpass.private.coffee`, `overpass.kumi.systems`, `overpass.osm.jp`).

Aucune bibliothèque à installer. Le module `brotli` est optionnel — utilisé nulle part par le script, seulement dans les vérifs de taille ci-dessous.

## 0. Vérification que le script tourne

```
cd ~/Documents/Livrets/Chambre/a-l-ombre        # ← ton chemin local
python3 tools/generate-data.py --help
```

Doit afficher l'aide sans erreur. Si `python3` renvoie `command not found`, installer Python via Homebrew : `brew install python`.

## 1. Dry-run — combien de tuiles, combien de temps

Avant de lancer la vraie génération, valider la portée :

```
python3 tools/generate-data.py --city paris --all-tiles --dry-run
```

Attendu (à la date d'écriture) :

```
Ville : paris
  bbox : S=48.815 W=2.224 N=48.902 E=2.47
  → 84 tuile(s) z=14 à couvrir
--- Dry-run ---
  Total tuiles couvrant la ville   : 84
  Déjà présentes sur disque         : 1
  ...
  À générer (missing)               : 83
  Estimation temps : 20.8min
```

Les 84 tuiles couvrent Paris intra-muros. La tuile déjà présente est la Panthéon fixture — on va la remplacer en même temps (voir §3).

Pour les 9 autres villes :

```
for city in lyon marseille toulouse bordeaux nice nantes lille strasbourg montpellier; do
  python3 tools/generate-data.py --city "$city" --all-tiles --dry-run | grep -E 'couvrir|Estimation'
done
```

Total attendu toutes villes confondues : **~280 tuiles**, environ **70 min** en une passe.

## 2. Sanity check : une seule tuile Paris centre (vraie Overpass)

Toujours faire cette étape avant `--all-tiles`. Si celle-ci échoue, `--all-tiles` échouera 83 fois à la suite.

```
# Vire la tuile fixture pour tester la vraie
rm data/paris/tiles/14/8298/5637.json

# Vraie tuile Panthéon
python3 tools/generate-data.py --city paris --tiles 8298,5637
```

Ce que tu dois voir dans la sortie :

- `→ overpass-api.de (tentative 1/4)` puis `✓ OK en Xs, N éléments` (X entre 3 et 20s en heures creuses ; N entre 3000 et 8000 pour un quartier dense de Paris).
- `✓ data/paris/tiles/14/8298/5637.json (~M octets)` avec M entre 800 000 et 2 000 000.
- `bâtiments=X rues=Y pois(...)=... parcs=Z` — au moins 300 bâtiments, 100 rues, quelques dizaines de fontaines/bancs.

Vérifs manuelles :

```
ls -la data/paris/tiles/14/8298/5637.json
# → doit peser environ 1-2 MB (raw)

cat data/paris/manifest.json | head -20
# → doit afficher generatedAt récent, source: absent (donc plus fixture !)

python3 -c "
import gzip, json
p='data/paris/tiles/14/8298/5637.json'
raw=open(p,'rb').read()
print(f'raw   : {len(raw):>7} octets')
print(f'gzip  : {len(gzip.compress(raw)):>7} octets')
d=json.loads(raw)
print('bâtiments avec height renseigné :', sum(1 for b in d['buildings'] if b['h']!=15))
"
```

Si ça part en timeout `URLError` sur toutes les tentatives, c'est que les mirrors Overpass sont saturés à cette heure. Réessayer dans 30 min, ou lancer aux heures creuses (avant 8h ou après 22h heure de Paris).

## 3. Génération complète Paris

Une fois la sanity check OK :

```
python3 tools/generate-data.py --city paris --all-tiles
```

Le script :
- ignore la tuile Panthéon déjà présente (idempotent).
- boucle sur les 83 autres.
- respecte 3s de pause entre tuiles.
- backoff exponentiel si un mirror rejette.
- écrit le manifest après chaque tuile (crash safe).

Durée réelle : **20 à 45 min** selon la charge Overpass. Tu peux laisser tourner en tâche de fond.

Si le script s'arrête (Ctrl+C ou plantage), relance simplement la même commande — les tuiles déjà générées sont skippées.

## 4. Génération des 9 autres villes

Une par une (moins risqué qu'un `for` shell — laisse Overpass respirer entre) :

```
python3 tools/generate-data.py --city lyon --all-tiles
python3 tools/generate-data.py --city marseille --all-tiles
python3 tools/generate-data.py --city toulouse --all-tiles
python3 tools/generate-data.py --city bordeaux --all-tiles
python3 tools/generate-data.py --city nice --all-tiles
python3 tools/generate-data.py --city nantes --all-tiles
python3 tools/generate-data.py --city lille --all-tiles
python3 tools/generate-data.py --city strasbourg --all-tiles
python3 tools/generate-data.py --city montpellier --all-tiles
```

## 5. Vérification finale des tailles

```
du -sh data/*/
```

Attendu (ordres de grandeur) :

```
25M   data/paris/
10M   data/lyon/
15M   data/marseille/
...
```

Total raw : ~200-300 MB. Netlify compresse en brotli à la volée, donc ce qui sera vraiment servi tourne autour de 60-100 MB pour l'ensemble des visiteurs.

## 6. Mise à jour de `data/coverage.json`

Le fichier actuel déclare uniquement Paris avec `partial: true` et `tilesGenerated: 1` (la fixture). Après la vraie génération, il faut le refléter :

```
python3 - << 'EOF'
import json, os
from pathlib import Path

cov = json.loads(Path("data/coverage.json").read_text())
for city in cov["cities"]:
    slug = city["slug"]
    mpath = Path(f"data/{slug}/manifest.json")
    if not mpath.exists():
        continue
    manifest = json.loads(mpath.read_text())
    generated = sum(1 for t in manifest["tiles"].values() if "generated" in t)
    city["tilesGenerated"] = generated
    city["partial"] = generated < city.get("tilesExpected", generated)

# Ajouter les nouvelles villes si absentes
import datetime
cov["generatedAt"] = datetime.datetime.utcnow().isoformat(timespec="seconds") + "Z"
Path("data/coverage.json").write_text(json.dumps(cov, indent=2, ensure_ascii=False) + "\n")
print("coverage.json mis à jour")
EOF
```

Pour ajouter une nouvelle ville dans `coverage.json` (Lyon, Marseille, etc. après leur génération), copier le bloc Paris et adapter — ou étendre le script Python ci-dessus, à ta guise.

## 7. Commit et push

```
git add data/ villes.json
git status                    # sanity check : voir ce qui a bougé
git commit -m "data: pré-génération complète des tuiles Overpass (10 villes)"
git push
```

Netlify va détecter le push et déployer automatiquement. Le déploiement lui-même met ~1 min (site statique).

## 8. Vérification en production

Une fois le déploiement terminé, ouvrir la console navigateur sur alombre.net :

```
[tiles] source=static — paris · 6 tuiles · 1834 bâtiments · 452 rues
```

Ce log confirme que les tuiles sont chargées depuis le CDN et pas depuis Overpass. Attribut `<html data-map-source="static">` en DOM pour un check visuel.

Pour un test hors zones couvertes (ex : bouger la carte à Rennes) :

```
[tiles] source=overpass — zone hors coverage
```

Le fallback Overpass reste actif pour ces zones — comportement identique à avant.

## 9. Régénération future

Cadence trimestrielle décidée (cf. `docs/pregeneration-plan.md`). En pratique :

- Toutes les 3 mois, relancer `--all-tiles --force` sur chaque ville (attention : `--force` regénère TOUT, ~70 min).
- Ou plus finement : `--all-tiles` sans `--force` regénère uniquement les tuiles absentes ou en erreur.
- Le futur workflow GitHub Actions (`.github/workflows/regenerate-tiles.yml`) automatise ça, mais reste sur `workflow_dispatch` (déclenchement manuel) tant qu'il n'y a pas de remote Git configuré. Voir §10.

## 10. Activation du CI (plus tard)

Le fichier `.github/workflows/regenerate-tiles.yml` est prêt mais inactif :

- `on: workflow_dispatch` uniquement → il ne se lance jamais tout seul.
- Le cron trimestriel est en commentaire (`# schedule: - cron: "0 3 1 */3 *"`).

Pour l'activer :

1. Créer un repo GitHub (privé ou public).
2. Push le code (`git remote add origin ...` puis `git push -u origin main`).
3. Dans le YAML, décommenter la section `schedule:` et commiter.
4. Vérifier le premier run manuel via l'onglet Actions → "Regenerate tiles" → "Run workflow".

Le job fait : checkout → setup Python → `python3 tools/generate-data.py --all-tiles` sur chaque ville → `git commit + push` si diff.

## Dépannage

| Symptôme | Cause probable | Solution |
|---|---|---|
| `URLError: Tunnel connection failed: 403` | Firewall / proxy corporate | Lancer depuis chez toi ou 4G/hotspot |
| Toutes les tentatives timeout | Overpass saturé | Attendre 30 min ou lancer entre 22h et 6h heure française |
| `Ville 'X' inconnue dans villes.json` | Slug mal orthographié | Vérifier `villes.json` |
| Tuile vide (0 bâtiments 0 rues) | Bbox mal placée sur une zone non urbaine | Ajuster la bbox de la ville dans `villes.json` |
| `Operation not permitted` sur `.git/` | (spécifique au sandbox Cowork, pas sur ton Mac) | Ne devrait pas arriver localement |
| Le site continue à taper Overpass alors que la tuile existe | Cache navigateur `sw.js` | Vider le cache SW ou hard-reload |
