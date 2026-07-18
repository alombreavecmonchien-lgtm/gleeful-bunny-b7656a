/*
 * Overpass.js — récupère depuis l'API Overpass les bâtiments (avec hauteur
 * estimée) et le réseau piéton de la zone actuellement visible sur la carte.
 */
const OverpassLoader = (function () {
  // Serveurs Overpass publics : si le premier échoue ou nous limite, on
  // bascule automatiquement sur le suivant.
  const OVERPASS_URLS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter'
  ];
  const MIN_ZOOM = 15;
  const MAX_AREA_KM2 = 8; // plafond de surface pour une requête (protège Overpass et le navigateur)
  const DEFAULT_HEIGHT = 15;
  const MAX_HEIGHT = 90;
  const LEVEL_HEIGHT = 3;

  const HIGHWAY_TYPES = [
    'footway', 'path', 'pedestrian', 'living_street', 'residential',
    'unclassified', 'tertiary', 'secondary', 'primary', 'service',
    'steps', 'track', 'corridor'
  ];

  function buildQuery(bbox) {
    const bboxStr = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
    const highwayRegex = HIGHWAY_TYPES.join('|');
    // En plus des rues et bâtiments : les données de la balade du chien —
    // points d'eau, bancs, toilettes (nœuds) et parcs/herbe/caniparcs
    // (surfaces), le tout en UNE seule requête.
    return `[out:json][timeout:25];
(
  way["building"](${bboxStr});
  way["highway"~"^(${highwayRegex})$"](${bboxStr});
  node["amenity"~"^(drinking_water|bench|toilets)$"](${bboxStr});
  way["leisure"~"^(park|garden|dog_park|village_green)$"](${bboxStr});
  way["landuse"~"^(grass|recreation_ground)$"](${bboxStr});
);
(._;>;);
out body;`;
  }

  function parseHeight(tags) {
    if (!tags) return DEFAULT_HEIGHT;
    if (tags.height) {
      const h = parseFloat(String(tags.height).replace(',', '.').replace(/[^\d.]/g, ''));
      if (!isNaN(h) && h > 0) return Math.min(h, MAX_HEIGHT);
    }
    if (tags['building:levels']) {
      const levels = parseFloat(String(tags['building:levels']).replace(',', '.'));
      if (!isNaN(levels) && levels > 0) return Math.min(levels * LEVEL_HEIGHT, MAX_HEIGHT);
    }
    return DEFAULT_HEIGHT;
  }

  function bboxAreaKm2(bbox) {
    const widthM = Geo.haversine(bbox.south, bbox.west, bbox.south, bbox.east);
    const heightM = Geo.haversine(bbox.south, bbox.west, bbox.north, bbox.west);
    return (widthM * heightM) / 1e6;
  }

  /**
   * Charge les bâtiments et le réseau piéton pour les limites de carte
   * visibles (bouton « Charger ce quartier »).
   * @param {L.Map} map
   */
  async function loadQuarter(map) {
    const zoom = map.getZoom();
    if (zoom < MIN_ZOOM) {
      const err = new Error(`Zoomez davantage sur la carte (niveau ${MIN_ZOOM} minimum, actuellement ${zoom}) pour charger ce quartier.`);
      err.code = 'ZOOM_TOO_LOW';
      throw err;
    }
    const b = map.getBounds();
    return loadBBox({ south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() });
  }

  /**
   * Charge les bâtiments et le réseau piéton pour un rectangle donné,
   * quelle que soit l'échelle de la carte — seul un plafond de surface
   * s'applique. Utilisé pour le chargement automatique autour de A et B.
   * @param {{south:number, west:number, north:number, east:number}} bbox
   * @returns {Promise<{buildings: Array, highways: Array, nodesById: Map}>}
   */
  async function loadBBox(bbox) {
    const area = bboxAreaKm2(bbox);
    if (area > MAX_AREA_KM2) {
      const err = new Error(`La zone à couvrir est trop grande (${area.toFixed(1)} km², maximum ${MAX_AREA_KM2} km²). Rapprochez vos points A et B.`);
      err.code = 'AREA_TOO_LARGE';
      throw err;
    }

    // Essai n°1 : tuiles pré-générées servies par le CDN (rapide, hors ligne
    // capable via SW). Le TileLoader retourne null si la ville n'est pas
    // couverte ou si une tuile manque, auquel cas on retombe sur Overpass
    // ci-dessous — comportement de fallback identique à avant.
    if (typeof TileLoader !== 'undefined' && TileLoader.getDataForBbox) {
      try {
        const staticData = await TileLoader.getDataForBbox(bbox);
        if (staticData) return staticData;
      } catch (tileErr) {
        // Toute erreur inattendue dans TileLoader ne doit PAS bloquer
        // l'utilisateur — on log et on tombe sur Overpass.
        // eslint-disable-next-line no-console
        console.warn('[overpass] TileLoader a échoué, fallback Overpass', tileErr);
      }
    }

    const query = buildQuery(bbox);

    // Essaie chaque serveur Overpass dans l'ordre ; ne remonte l'erreur que
    // si tous ont échoué.
    let data = null;
    let lastErr = null;
    for (const url of OVERPASS_URLS) {
      let response;
      // Délai maximal de 30 s par serveur : sans cela, un serveur surchargé
      // qui ne répond pas laisserait l'utilisateur bloqué indéfiniment.
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      try {
        response = await fetch(url, {
          method: 'POST',
          body: 'data=' + encodeURIComponent(query),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: controller.signal
        });
      } catch (networkErr) {
        lastErr = new Error(networkErr.name === 'AbortError'
          ? "Le serveur de cartes met trop de temps à répondre (il est probablement surchargé). Réessayez dans une minute."
          : "Impossible de joindre le serveur de cartes (Overpass). Vérifiez votre connexion internet et réessayez.");
        lastErr.code = networkErr.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK';
        continue;
      } finally {
        clearTimeout(timeoutId);
      }

      if (!response.ok) {
        let msg = `Le serveur de cartes a répondu une erreur (code ${response.status}).`;
        if (response.status === 429) {
          msg = "Le serveur de cartes est momentanément surchargé (trop de requêtes). Patientez une minute puis réessayez.";
        } else if (response.status >= 500) {
          msg = "Le serveur de cartes est momentanément indisponible. Réessayez dans quelques instants.";
        }
        lastErr = new Error(msg);
        lastErr.code = 'HTTP_' + response.status;
        continue;
      }

      try {
        data = await response.json();
        break;
      } catch (parseErr) {
        lastErr = new Error("La réponse du serveur de cartes est illisible. Réessayez dans quelques instants.");
        lastErr.code = 'PARSE';
      }
    }
    if (!data) throw lastErr;

    const nodesById = new Map();
    const buildingWays = [];
    const highwayWays = [];
    const parkWays = [];
    // Les données de la balade : points d'eau, bancs, toilettes.
    const pois = { water: [], benches: [], toilets: [] };

    for (const el of data.elements) {
      if (el.type === 'node') {
        nodesById.set(el.id, [el.lat, el.lon]);
        const amenity = el.tags && el.tags.amenity;
        if (amenity === 'drinking_water') {
          pois.water.push({ lat: el.lat, lon: el.lon, label: 'Point d\'eau' });
        } else if (amenity === 'bench') {
          pois.benches.push({ lat: el.lat, lon: el.lon, label: 'Banc' });
        } else if (amenity === 'toilets') {
          pois.toilets.push({ lat: el.lat, lon: el.lon, label: 'Toilettes publiques' });
        }
      } else if (el.type === 'way') {
        if (el.tags && el.tags.building) {
          buildingWays.push(el);
        } else if (el.tags && el.tags.highway) {
          highwayWays.push(el);
        } else if (el.tags && (el.tags.leisure || el.tags.landuse)) {
          parkWays.push(el);
        }
      }
    }

    // Parcs, jardins, herbe, caniparcs : des surfaces où les coussinets ne
    // brûlent pas. On garde le polygone (affichage/score) et le centre.
    const parks = [];
    for (const way of parkWays) {
      const coords = way.nodes.map(id => nodesById.get(id)).filter(Boolean);
      if (coords.length < 3) continue;
      let latSum = 0, lonSum = 0;
      for (const c of coords) { latSum += c[0]; lonSum += c[1]; }
      const t = way.tags;
      const isDogPark = t.leisure === 'dog_park';
      // Statut chien lu dans les tags OSM déjà disponibles :
      //   interdit (dog=no) · sans laisse (caniparc / dog=unleashed / dog=yes
      //   + clôturé) · en laisse (défaut : parcs où le chien reste tenu).
      let dogStatus;
      if (t.dog === 'no') dogStatus = 'forbidden';
      else if (isDogPark || t.dog === 'unleashed' || (t.dog === 'yes' && t.barrier)) dogStatus = 'offleash';
      else dogStatus = 'leashed';
      parks.push({
        coords,
        lat: latSum / coords.length,
        lon: lonSum / coords.length,
        label: (t.name) || (isDogPark ? 'Espace canin' : 'Espace vert'),
        dogPark: isDogPark,
        dogStatus
      });
    }

    const buildings = [];
    for (const way of buildingWays) {
      const coords = way.nodes.map(id => nodesById.get(id)).filter(Boolean);
      if (coords.length >= 3) {
        buildings.push({
          id: way.id,
          coords,
          height: parseHeight(way.tags)
        });
      }
    }

    const highways = [];
    for (const way of highwayWays) {
      const nodeIds = way.nodes.filter(id => nodesById.has(id));
      if (nodeIds.length >= 2) {
        highways.push({ id: way.id, nodeIds, tags: way.tags });
      }
    }

    if (buildings.length === 0 && highways.length === 0) {
      const err = new Error("Aucune donnée trouvée dans cette zone. Essayez de déplacer la carte ou de zoomer un peu moins.");
      err.code = 'EMPTY';
      throw err;
    }

    return { buildings, highways, nodesById, pois, parks };
  }

  return { loadQuarter, loadBBox, MIN_ZOOM, MAX_AREA_KM2 };
})();
