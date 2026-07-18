# À l'Ombre — guide pour tester, déployer et faire vivre le site

Ce document s'adresse à quelqu'un qui n'est pas développeur. Aucune étape ne
suppose que vous savez programmer. Si un mot technique est inévitable, il est
expliqué entre parenthèses.

Le site se trouve entièrement dans le dossier `a-l-ombre/`. C'est ce dossier
(et lui seul) qu'il faut déployer.

---

## 1. Tester le site sur votre ordinateur, avant de le mettre en ligne

Un site web ne peut pas toujours s'ouvrir simplement en double-cliquant sur le
fichier `index.html` (le navigateur bloque certaines fonctions par sécurité).
Il faut donc faire tourner un tout petit « serveur local » — un programme qui
sert les fichiers du site à votre navigateur, comme le ferait Internet, mais
uniquement sur votre ordinateur.

**Étapes (sur un Mac, avec l'application Terminal) :**

1. Ouvrez l'application **Terminal** (dans Applications > Utilitaires).
2. Copiez-collez cette ligne, puis appuyez sur Entrée :
   ```
   cd "/Users/max/Documents/Livrets/Chambre/a-l-ombre"
   ```
   Cela place le Terminal « dans » le dossier du site.
3. Copiez-collez cette ligne, puis Entrée :
   ```
   python3 -m http.server 8000
   ```
   Rien ne semble se passer : c'est normal, le serveur tourne et attend.
4. Ouvrez votre navigateur (Safari, Chrome…) et allez à l'adresse :
   ```
   http://localhost:8000
   ```
5. Vous devriez voir l'application « À l'Ombre » avec la carte de Paris.

**Pour arrêter le serveur** : revenez dans le Terminal et appuyez sur
`Ctrl + C`.

**Comment tester la fonctionnalité principale :**
1. Tapez une adresse de départ et une adresse d'arrivée (les fautes légères
   et les adresses incomplètes sont corrigées automatiquement : « place de la
   republique » retrouve bien la place de la République), puis touchez
   « Calculer l'itinéraire ». Vous pouvez aussi toucher directement la carte
   pour poser A puis B.
2. L'application télécharge automatiquement les rues et les bâtiments de la
   zone entre A et B, à n'importe quel niveau de zoom.
3. **Trois trajets** s'affichent : 🟢 le plus frais (vert), ⚖️ le meilleur
   compromis (bleu) et ⚡ le plus rapide (orange). Touchez une option pour la
   mettre en avant sur la carte. Le temps supplémentaire de chaque option est
   toujours indiqué. Le résumé du trajet montre la durée, la distance, le
   pourcentage à l'ombre, les **fontaines à boire** à moins de 50 m du chemin,
   les espaces verts et **îlots de fraîcheur** proches (données officielles de
   la Ville de Paris), et l'**indice de confort thermique ACI** de 0 à 100.
4. Le curseur d'heure est réglé par défaut sur l'heure de votre connexion.
   Bougez-le : les ombres, les trajets et les statistiques se recalculent —
   le tracé bleu peut changer de rues selon la position du soleil.
5. **Météo** : l'application consulte la météo du jour à Paris (service
   Open-Meteo, gratuit). S'il pleut à l'heure choisie, chercher l'ombre n'a
   plus d'intérêt : le trajet « frais » devient alors identique au trajet le
   plus rapide, et un message l'explique.
6. **Une fois le trajet calculé**, les réglages et le texte d'explication
   s'effacent pour laisser toute la place à la carte et aux résultats. Le
   bouton « Modifier le trajet » les fait revenir.
7. **Guidage pas-à-pas** : le bouton « 🧭 Lancer le guidage » démarre la
   navigation le long du trajet le plus frais. Avec le GPS du téléphone
   (autorisation demandée par le navigateur), l'application suit votre
   position : instructions de virage avec les noms de rues (« Dans 50 m :
   tournez à gauche sur Rue des Archives »), distance et temps restants,
   et recalcul automatique si vous vous écartez du trajet. Sans GPS, les
   flèches ‹ › permettent de faire défiler les étapes une à une.
8. Seule limite : si A et B sont très éloignés (zone de plus de 8 km²), un
   message vous demande de les rapprocher, pour ne pas surcharger le service
   public de données ni votre navigateur.

**Important pour le guidage GPS :** les navigateurs n'autorisent la
géolocalisation que sur les sites en HTTPS. C'est automatique sur Netlify —
mais en test local sur votre ordinateur, le guidage passera en mode manuel.

**Nouveautés V2 (assistant de mobilité climatique) :**
- **Indice ACI** (nom provisoire) : le confort de chaque trajet noté sur 100,
  à partir de l'ombre, de la météo (température, humidité, vent), des
  fontaines et des refuges. C'est une estimation, pas une mesure exacte.
- **Température ressentie** : « Extérieur 36 °C → Sur ce trajet ~31 °C »,
  pour comprendre d'un coup d'œil ce que l'ombre fait gagner.
- **Refuges de fraîcheur** : une seule catégorie ❄️ qui regroupe musées,
  bibliothèques, piscines, lieux climatisés… et les passages couverts.
- **Carte de confort thermique** : un interrupteur colore chaque rue du
  bleu (très confortable) au rouge (très exposé). Dans ce mode, toucher une
  rue ouvre sa fiche : ombre, exposition, fontaines et refuges proches.

**Pages locales par ville (SEO) :**
Le site a une page dédiée par grande ville : alombre.net/lyon/, /marseille/,
/toulouse/, /bordeaux/, /nice/, /nantes/, /lille/, /strasbourg/,
/montpellier/. Chacune a son titre, son texte, sa FAQ locale et centre la
carte sur la ville. Pour ajouter une ville : ajoutez-la dans `villes.json`
(en vous inspirant d'une ville existante) puis, dans le Terminal, depuis le
dossier du site : `python3 tools/generate-cities.py` — les pages et le
sitemap se régénèrent tout seuls. La marque reste toujours « alombre ».

**Minification (fichiers légers servis en production) :**
Le JavaScript et le CSS sont servis en versions minifiées (`.min.js`,
`.min.css`) pour un chargement plus rapide. Les sources (`js/*.js`,
`css/style.css`) restent lisibles et modifiables ; les `.min` en sont
générés automatiquement par `python3 tools/generate-cities.py` (via
`tools/minify.py`, qui s'appuie sur les minifieurs embarqués dans
`tools/vendor/`, sans Node). **Réflexe important : lancez
`generate-cities.py` avant CHAQUE déploiement** — dès que vous modifiez un
fichier `js/` ou `css/`, il faut le relancer pour rafraîchir les `.min`,
sinon la production servirait l'ancienne version.

**Les petits plus :**
- **Passages couverts** : les passages parisiens et galeries sont considérés
  comme de l'ombre parfaite par l'itinéraire frais… mais uniquement pendant
  leurs horaires d'ouverture (donnée OpenStreetMap `opening_hours`).
- **Alerte chaleur** : si plus de 32 °C sont prévus aujourd'hui ou demain,
  une bannière s'affiche à l'ouverture. Le bouton « Me prévenir » active une
  notification à chaque ouverture de l'app les jours de forte chaleur.
- **Deux guides** à lire et à partager : `canicule-paris.html` (conseils
  piétons pendant une vague de chaleur) et `ombre-paris.html` (comment la
  carte de l'ombre est calculée). Ils renforcent aussi le référencement.

---

## 2. Déployer le site sur Netlify

Netlify est un service gratuit (pour ce type de site) qui héberge des sites
comme celui-ci. Il y a deux façons de déployer : la manière simple (glisser un
dossier dans une page web) ou la manière en ligne de commande. Choisissez
selon votre confort.

### Option A — la manière simple : glisser-déposer

1. Allez sur https://app.netlify.com et créez un compte gratuit si vous n'en
   avez pas (avec votre e-mail ou votre compte GitHub/Google).
2. Une fois connecté, cherchez la zone qui dit quelque chose comme
   « Add new site » puis « Deploy manually » (ou une zone où l'on peut
   glisser-déposer un dossier — elle est visible directement sur la page
   d'accueil de votre tableau de bord Netlify).
3. Glissez le dossier **`a-l-ombre`** (celui-là précisément, pas le dossier
   `Chambre` parent) dans cette zone.
4. Netlify met le site en ligne en quelques secondes et vous donne une adresse
   du type `https://un-nom-au-hasard.netlify.app`.
5. Vous pouvez renommer ce nom dans les réglages du site (« Site settings » >
   « Change site name ») pour obtenir par exemple
   `https://a-l-ombre.netlify.app` si ce nom est libre.

**Pour mettre à jour le site plus tard** : refaites simplement un
glisser-déposer du dossier modifié sur la même page. Netlify remplace
l'ancienne version.

### Option B — en ligne de commande (si vous êtes à l'aise avec le Terminal)

1. Installez l'outil Netlify une seule fois :
   ```
   npm install -g netlify-cli
   ```
   (Cela suppose que Node.js est installé sur votre ordinateur. Si la
   commande échoue, utilisez plutôt l'Option A.)
2. Dans le Terminal, placez-vous dans le dossier du site :
   ```
   cd "/Users/max/Documents/Livrets/Chambre/a-l-ombre"
   ```
3. Connectez-vous à votre compte :
   ```
   netlify login
   ```
4. Déployez :
   ```
   netlify deploy --prod
   ```
   La première fois, l'outil vous demande de créer un nouveau site ou d'en
   choisir un existant, et quel dossier publier : répondez `.` (le dossier
   courant).

---

## 3. Brancher un nom de domaine personnalisé (optionnel)

Si vous possédez un nom de domaine (par exemple acheté chez OVH, Gandi,
Namecheap...) et que vous voulez que le site s'affiche sur ce nom plutôt que
sur `...netlify.app` :

1. Dans Netlify, ouvrez votre site puis allez dans **Domain settings** >
   **Add a domain**.
2. Entrez votre nom de domaine (ex. `a-lombre.fr`) et suivez les instructions.
3. Netlify vous donnera une ou plusieurs valeurs à recopier chez votre
   registrar (l'endroit où vous avez acheté le nom de domaine), dans la
   section « DNS » ou « Zone DNS » de votre domaine :
   - soit un enregistrement de type **CNAME** pointant vers
     `votre-site.netlify.app`,
   - soit des enregistrements de type **A** avec une adresse IP fournie par
     Netlify.
4. Le changement peut prendre de quelques minutes à 24-48h pour se propager
   partout sur Internet. Netlify active automatiquement un cadenas de
   sécurité (HTTPS) une fois le domaine reconnu.

**Important** : une fois votre domaine définitif choisi, remplacez le
placeholder `https://a-l-ombre.netlify.app/` par votre vraie adresse dans les
fichiers suivants (recherche/remplacement simple) :
- `index.html` (balises `canonical`, `og:url`, `og:image`, `twitter:image`,
  et le bloc JSON-LD en haut du fichier)
- `robots.txt` (ligne `Sitemap:`)
- `sitemap.xml` (ligne `<loc>`)

---

## 4. Déclarer le site sur Google Search Console

Cette étape permet à Google de découvrir et d'indexer votre site (pour qu'il
apparaisse dans les résultats de recherche).

1. Allez sur https://search.google.com/search-console et connectez-vous avec
   un compte Google.
2. Cliquez sur **Ajouter une propriété**. Choisissez le type
   **« Préfixe d'URL »** et entrez l'adresse complète de votre site
   (ex. `https://a-l-ombre.netlify.app/` ou votre nom de domaine).
3. Google propose plusieurs méthodes de vérification. La plus simple avec
   Netlify est souvent :
   - **Balise HTML** : Google vous donne une ligne `<meta name="google-site-verification" ...>`
     à ajouter dans le `<head>` du fichier `index.html`, juste après les
     autres balises `<meta>`. Ajoutez-la, redéployez le site (Option A ou B
     ci-dessus), puis cliquez sur « Vérifier » dans Search Console.
   - ou **Enregistrement DNS TXT**, si vous avez un nom de domaine
     personnalisé : ajoutez l'enregistrement demandé chez votre registrar.
4. Une fois la propriété vérifiée, allez dans **Sitemaps** (menu de gauche) et
   soumettez l'adresse :
   ```
   sitemap.xml
   ```
   (Google ira lire `https://votre-site/sitemap.xml`.)
5. Il faut ensuite patienter — Google explore et indexe le site en général en
   quelques jours à quelques semaines.

---

## 5. Ce qui a été fait (v1)

- Carte Leaflet de Paris avec tuiles OpenStreetMap.
- Chargement à la demande des bâtiments (avec hauteur estimée) et du réseau
  piéton via l'API Overpass, avec garde-fou de zoom et messages d'erreur en
  français.
- Calcul astronomique de la position du soleil (élévation, azimuth) selon la
  date et l'heure choisie, avec l'heure d'été française.
- Projection des ombres portées par les bâtiments, affichées sur un calque
  transparent au-dessus de la carte, recalculées à chaque changement d'heure.
- Score d'ombre par tronçon de rue, par échantillonnage tous les ~8 mètres.
- Deux itinéraires piétons calculés par un vrai algorithme de plus court
  chemin (Dijkstra à tas binaire) sur le réseau réel de rues : le plus court
  et le plus « frais » (celui qui évite le plus possible le soleil).
- Statistiques affichées : distance et % à l'ombre de chaque trajet, et
  surcoût en mètres du trajet frais.
- Arbres de Paris (open data Ville de Paris) avec ombre circulaire estimée,
  affichables en option et intégrés au calcul d'ombre et d'itinéraire.
- Application installable (PWA) : manifeste, service worker, icônes,
  fonctionne hors-ligne pour l'interface (pas pour les données de carte, qui
  nécessitent Internet).
- SEO : balises titre/description, Open Graph, Twitter Card, JSON-LD,
  `robots.txt`, `sitemap.xml`, texte indexable en bas de page.
- Interface en français, mobile-first, thème sombre, accessible (contrastes,
  labels ARIA).

## 6. Ce qu'il reste à faire (v2 — non implémenté, seulement préparé)

Ces idées ne sont **pas codées** dans cette v1, pour rester simple et fiable.
Le code est écrit de façon à pouvoir les ajouter plus tard sans tout
refaire :

- **Traversées couvertes/climatisées** (passages parisiens, galeries
  marchandes, grands magasins, stations traversantes), empruntables
  uniquement si ouvertes (via l'horaire `opening_hours` d'OpenStreetMap).
- **Fontaines à boire et îlots de fraîcheur** (open data Paris), affichés sur
  le trajet.
- **Assistant conversationnel** (API Claude) pour poser des questions en
  langage naturel comme « je dois être à l'école à 16h30, trouve-moi le trajet
  le plus supportable ».
- **Pré-calcul serveur** des scores d'ombre pour tout Paris, heure par heure
  (aujourd'hui, tout est calculé dans le navigateur, quartier par quartier,
  ce qui est très bien pour une v1 sans serveur, mais plus lent à grande
  échelle).

## 7. Limites connues de la v1 (à avoir en tête)

- L'ombre des bâtiments est une approximation géométrique simple (enveloppe
  convexe du bâtiment + de sa projection), pas une simulation 3D exacte —
  suffisant pour orienter un choix de trajet, pas pour une précision
  scientifique.
- La hauteur des bâtiments vient des données OpenStreetMap ; si elle est
  absente, une hauteur par défaut de 15 m est utilisée.
- Le chargement de données se fait quartier par quartier (le bouton
  « Charger ce quartier ») : si vous voulez un itinéraire qui traverse
  plusieurs quartiers très éloignés l'un de l'autre en un seul chargement, ce
  n'est pas prévu dans la v1.
- Les serveurs Overpass et open data Paris sont des services publics gratuits
  et peuvent parfois être lents ou temporairement indisponibles.
