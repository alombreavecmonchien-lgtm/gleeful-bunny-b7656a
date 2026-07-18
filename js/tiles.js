/*
 * Tiles.js — consomme les tuiles JSON pré-générées servies par le CDN.
 *
 * Point d'entrée : TileLoader.getDataForBbox({south, west, north, east})
 *   → si la bbox tombe dans une ville couverte (data/coverage.json),
 *     charge les tuiles z=14 correspondantes en parallèle, dénormalise
 *     vers le format attendu par le reste de l'app, retourne les données.
 *   → si la ville n'est pas couverte, ou si au moins une tuile manque
 *     (404, réseau), retourne null. L'appelant (overpass.js) fait alors
 *     le fallback Overpass.
 *
 * Format retourné (identique à OverpassLoader.loadBBox) :
 *   { buildings, highways, nodesById, pois, parks }
 *
 * Le module marque document.documentElement.dataset.mapSource à 'static'
 * ou 'overpass' pour debug / observabilité.
 */
const TileLoader = (function () {
  const TILE_ZOOM = 14;
  const COVERAGE_URL = '/data/coverage.json';

  // Labels affichés côté carte pour les POIs (repris du parsing overpass.js).
  const POI_LABELS = {
    water: "Point d'eau",
    benches: "Banc",
    toilets: "Toilettes publiques",
  };

  let coveragePromise = null;

  /** Charge et memoize coverage.json. Retourne { cities: [...] } ou vide. */
  function loadCoverage() {
    if (!coveragePromise) {
      coveragePromise = fetch(COVERAGE_URL, { cache: 'default' })
        .then(r => (r.ok ? r.json() : { cities: [] }))
        .catch(() => ({ cities: [] }));
    }
    return coveragePromise;
  }

  /** Slippy math : (lon, lat) → (x, y) à un zoom donné. */
  function tileFromLonLat(lon, lat, z) {
    const n = Math.pow(2, z);
    const x = Math.floor((lon + 180) / 360 * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(
      (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n
    );
    return { x, y };
  }

  /** Retourne la liste des tuiles couvrant une bbox {south,west,north,east}. */
  function tilesCoveringBbox(bbox, z) {
    const nw = tileFromLonLat(bbox.west, bbox.north, z);
    const se = tileFromLonLat(bbox.east, bbox.south, z);
    const tiles = [];
    for (let x = Math.min(nw.x, se.x); x <= Math.max(nw.x, se.x); x++) {
      for (let y = Math.min(nw.y, se.y); y <= Math.max(nw.y, se.y); y++) {
        tiles.push({ x, y });
      }
    }
    return tiles;
  }

  /** Retourne true si la bbox demandée chevauche (même partiellement) la ville. */
  function bboxOverlapsCity(bbox, city) {
    const cb = city.bbox;
    return !(
      bbox.east < cb.w || bbox.west > cb.e ||
      bbox.north < cb.s || bbox.south > cb.n
    );
  }

  /**
   * Retourne un identifiant synthétique déterministe à partir des coords.
   * Deux points au même endroit (à 5 décimales près) partagent le même id,
   * ce qui permet de reconnecter les intersections entre highways venues
   * de tuiles différentes.
   */
  function nodeIdFor(lat, lon) {
    return Math.round(lat * 1e5) + ':' + Math.round(lon * 1e5);
  }

  /** Fetch une tuile. Retourne le JSON parsé, ou null si 404 / erreur réseau. */
  function fetchTile(citySlug, x, y) {
    const url = `/data/${citySlug}/tiles/${TILE_ZOOM}/${x}/${y}.json`;
    return fetch(url, { cache: 'default' })
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
  }

  /**
   * Dénormalise les tuiles vers le format attendu par overpass.js :
   *   buildings : { id, coords, height }
   *   highways  : { id, nodeIds, tags }
   *   nodesById : Map<id, [lat, lon]>
   *   pois      : { water, benches, toilets } — items { lat, lon, label }
   *   parks     : { coords, lat, lon, label, dogPark }
   */
  function mergeTiles(tiles) {
    const nodesById = new Map();
    const buildings = [];
    const highways = [];
    const pois = { water: [], benches: [], toilets: [] };
    const parks = [];
    const seen = new Set(); // dedupe croisée aux frontières de tuiles

    for (const tile of tiles) {
      // Bâtiments : id + coords + height
      for (const b of tile.buildings || []) {
        const key = 'b' + b.id;
        if (seen.has(key)) continue;
        seen.add(key);
        buildings.push({ id: b.id, coords: b.c, height: b.h });
      }

      // Rues : reconstruire nodeIds à partir des coords baked-in
      for (const h of tile.highways || []) {
        const key = 'h' + h.id;
        if (seen.has(key)) continue;
        seen.add(key);
        const nodeIds = h.c.map(([lat, lon]) => {
          const id = nodeIdFor(lat, lon);
          if (!nodesById.has(id)) nodesById.set(id, [lat, lon]);
          return id;
        });
        const tags = { highway: h.t };
        if (h.n) tags.name = h.n;
        if (h.ac) tags.access = h.ac;
        if (h.ft) tags.foot = h.ft;
        highways.push({ id: h.id, nodeIds, tags });
      }

      // POIs — dedupe par coords, applique le label attendu
      for (const kind of ['water', 'benches', 'toilets']) {
        for (const p of (tile.pois && tile.pois[kind]) || []) {
          const dkey = kind + ':' + p.lat + ',' + p.lon;
          if (seen.has(dkey)) continue;
          seen.add(dkey);
          pois[kind].push({ lat: p.lat, lon: p.lon, label: POI_LABELS[kind] });
        }
      }

      // Parcs : centroïde + label + dogPark
      for (const p of tile.parks || []) {
        const key = 'k' + p.id;
        if (seen.has(key)) continue;
        seen.add(key);
        let latSum = 0, lonSum = 0;
        for (const [la, lo] of p.c) { latSum += la; lonSum += lo; }
        const lat = latSum / p.c.length;
        const lon = lonSum / p.c.length;
        const dogPark = !!p.dp;
        // ds baké : 2 = interdit, 1 = sans laisse ; absent → repli sur dp
        // (anciennes tuiles) : caniparc = sans laisse, sinon en laisse.
        const dogStatus = p.ds === 2 ? 'forbidden'
          : (p.ds === 1 || dogPark) ? 'offleash' : 'leashed';
        const label = p.n || (dogStatus === 'offleash' ? 'Espace canin' : 'Espace vert');
        parks.push({ coords: p.c, lat, lon, label, dogPark, dogStatus });
      }
    }

    return { buildings, highways, nodesById, pois, parks };
  }

  /**
   * Cœur du module — le seul appel dont overpass.js a besoin.
   * Retourne les données prêtes à consommer, ou null pour signaler
   * "fallback Overpass à faire par l'appelant".
   */
  async function getDataForBbox(bbox) {
    const cov = await loadCoverage();
    const city = (cov.cities || []).find(c => bboxOverlapsCity(bbox, c));
    if (!city) {
      _markSource('overpass', 'zone hors coverage');
      return null;
    }

    const tileIndices = tilesCoveringBbox(bbox, TILE_ZOOM);
    // Sécurité : on ne veut pas soudainement charger 200 tuiles si la bbox
    // demandée est démesurée. Même plafond que OverpassLoader.MAX_AREA_KM2.
    if (tileIndices.length > 16) {
      _markSource('overpass', `bbox trop grande (${tileIndices.length} tuiles)`);
      return null;
    }

    const results = await Promise.all(
      tileIndices.map(({ x, y }) => fetchTile(city.slug, x, y))
    );

    if (results.some(r => r === null)) {
      _markSource('overpass', `au moins une tuile manquante sur ${tileIndices.length}`);
      return null;
    }

    const merged = mergeTiles(results);
    if (merged.buildings.length === 0 && merged.highways.length === 0) {
      // Tuiles trouvées mais vides : on retente Overpass, il aura peut-être
      // quelque chose.
      _markSource('overpass', 'tuiles trouvées mais vides');
      return null;
    }

    _markSource('static', `${city.slug} · ${tileIndices.length} tuiles · ${merged.buildings.length} bâtiments · ${merged.highways.length} rues`);
    return merged;
  }

  function _markSource(source, detail) {
    try {
      document.documentElement.dataset.mapSource = source;
      // eslint-disable-next-line no-console
      console.info(`[tiles] source=${source} — ${detail}`);
    } catch (_) { /* ignore : pas de DOM (tests) */ }
  }

  // Helpers exposés pour tests / debug
  return {
    getDataForBbox,
    // internes exposés seulement pour vérif :
    _tileFromLonLat: tileFromLonLat,
    _tilesCoveringBbox: tilesCoveringBbox,
    _mergeTiles: mergeTiles,
    _nodeIdFor: nodeIdFor,
    TILE_ZOOM,
  };
})();
