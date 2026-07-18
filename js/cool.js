/*
 * Cool.js — les données « fraîcheur » d'À l'Ombre :
 *
 * 1. Charge depuis l'open data de la Ville de Paris les fontaines à boire,
 *    les espaces verts frais et les REFUGES DE FRAÎCHEUR (catégorie unique :
 *    musées, bibliothèques, mairies, lieux de culte, piscines… auxquels
 *    s'ajoutent les passages couverts extraits d'OpenStreetMap).
 * 2. Filtre ces points pour ne garder que ceux utiles au trajet calculé
 *    (fontaines à moins de 50 m du tracé, refuges à moins de 120 m) : simple
 *    information, jamais de détour ni de recalcul, jamais de carte surchargée.
 *
 * Chaque source peut échouer ou être absente (autre ville, panne) : l'app
 * continue en mode dégradé et l'indice de confort ignore le critère manquant.
 * L'indice lui-même vit dans comfort.js.
 */
const CoolLayer = (function () {
  const API = 'https://opendata.paris.fr/api/records/1.0/search/';
  const FOUNTAIN_MAX_DIST_M = 50;
  const COOL_SPOT_MAX_DIST_M = 120;
  const MAX_MARKERS_PER_KIND = 12; // ne jamais surcharger la carte
  const DEG2RAD = Math.PI / 180;

  // Sanisettes ouvertes (Ville de Paris) : horaire inconnu (« Horaires du
  // parc », champ vide) = considéré ouvert en journée seulement.
  const SANISETTES_DATASET = 'sanisettesparis';
  const TOILET_DAYTIME_START = 8;
  const TOILET_DAYTIME_END = 20;

  const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s\-'’])\S/g, (c) => c.toUpperCase());

  // --- Chargement open data (générique) ---

  async function fetchDataset(dataset, bbox, rows) {
    const bboxParam = [bbox.south, bbox.west, bbox.north, bbox.east].join(',');
    const url = `${API}?dataset=${dataset}&geofilter.bbox=${encodeURIComponent(bboxParam)}&rows=${rows || 200}`;
    try {
      const response = await fetch(url);
      if (!response.ok) return [];
      const data = await response.json();
      return data.records || [];
    } catch (err) {
      // La couche fraîcheur est un enrichissement : une panne de l'open data
      // ne doit jamais empêcher le calcul d'itinéraire.
      console.warn(`Open data ${dataset} indisponible :`, err.message);
      return [];
    }
  }

  /**
   * Charge fontaines, espaces verts frais et équipements îlots de fraîcheur
   * dans le rectangle donné. Résilient : chaque source peut échouer seule.
   *
   * @param {Object} [options]
   * @param {boolean} [options.coolSpots=true] Charger aussi les espaces verts
   *   frais et les équipements îlots de fraîcheur. La balade du chien ne s'en
   *   sert pas (elle n'utilise que les fontaines) : elle passe `false` pour
   *   économiser deux requêtes réseau.
   */
  async function loadCoolData(bbox, options) {
    const withCoolSpots = !options || options.coolSpots !== false;
    const jobs = [fetchDataset('fontaines-a-boire', bbox)];
    if (withCoolSpots) {
      jobs.push(fetchDataset('ilots-de-fraicheur-espaces-verts-frais', bbox));
      jobs.push(fetchDataset('ilots-de-fraicheur-equipements-activites', bbox));
    }
    const results = await Promise.all(jobs);
    const fountainRecs = results[0];
    const greenRecs = withCoolSpots ? results[1] : [];
    const spotRecs = withCoolSpots ? results[2] : [];

    const fountains = [];
    for (const r of fountainRecs) {
      const f = r.fields || {};
      if (!f.geo_point_2d) continue;
      if (String(f.dispo || 'OUI').toUpperCase() === 'NON') continue; // fontaine coupée
      fountains.push({
        lat: f.geo_point_2d[0],
        lon: f.geo_point_2d[1],
        label: f.voie ? `Fontaine à boire — ${f.voie}` : 'Fontaine à boire'
      });
    }

    const greens = [];
    for (const r of greenRecs) {
      const f = r.fields || {};
      if (!f.geo_point_2d) continue;
      greens.push({
        lat: f.geo_point_2d[0],
        lon: f.geo_point_2d[1],
        label: titleCase(f.nom) || 'Espace vert frais'
      });
    }

    const refuges = [];
    for (const r of spotRecs) {
      const f = r.fields || {};
      if (!f.geo_point_2d) continue;
      refuges.push({
        lat: f.geo_point_2d[0],
        lon: f.geo_point_2d[1],
        label: `${f.nom || 'Refuge de fraîcheur'}${f.type ? ` (${f.type})` : ''}`,
        paying: String(f.payant || '').toLowerCase() === 'oui'
      });
    }

    return { fountains, greens, refuges };
  }

  /**
   * Extrait les passages couverts du réseau piéton OSM déjà chargé et les
   * ajoute à la catégorie refuges (un point au milieu de chaque passage
   * nommé, dédoublonné par nom).
   */
  function addCoveredRefuges(coolData, graphData) {
    if (!coolData || !graphData) return coolData;
    const seen = new Set(coolData.refuges.map(r => r.label));
    const byName = new Map();
    for (const edge of graphData.edges) {
      if (!edge.covered || !edge.name) continue;
      let entry = byName.get(edge.name);
      if (!entry) { entry = { latSum: 0, lonSum: 0, n: 0 }; byName.set(edge.name, entry); }
      entry.latSum += (edge.a[0] + edge.b[0]) / 2;
      entry.lonSum += (edge.a[1] + edge.b[1]) / 2;
      entry.n++;
    }
    for (const [name, e] of byName) {
      const label = `${name} (passage couvert)`;
      if (seen.has(label)) continue;
      coolData.refuges.push({ lat: e.latSum / e.n, lon: e.lonSum / e.n, label });
    }
    return coolData;
  }

  // --- Distance point → tracé ---

  function distanceToRoute(lat, lon, coords) {
    const cosLat = Math.cos(lat * DEG2RAD);
    const toXY = (p) => [(p[1] - lon) * 111320 * cosLat, (p[0] - lat) * 111320];
    let best = Infinity;
    for (let i = 0; i < coords.length - 1; i++) {
      const [ax, ay] = toXY(coords[i]);
      const [bx, by] = toXY(coords[i + 1]);
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? (-(ax * dx + ay * dy)) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * dx, py = ay + t * dy;
      const d = Math.sqrt(px * px + py * py);
      if (d < best) best = d;
    }
    return best;
  }

  /**
   * Ne garde que les points pertinents pour ce trajet précis.
   * @returns {{fountains:Array, greens:Array, refuges:Array}}
   */
  function filterAlongRoute(coolData, routeCoords) {
    const near = (items, maxDist) => items
      .map(item => ({ ...item, dist: distanceToRoute(item.lat, item.lon, routeCoords) }))
      .filter(item => item.dist <= maxDist)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MAX_MARKERS_PER_KIND);
    return {
      fountains: near(coolData.fountains, FOUNTAIN_MAX_DIST_M),
      greens: near(coolData.greens, COOL_SPOT_MAX_DIST_M),
      refuges: near(coolData.refuges, COOL_SPOT_MAX_DIST_M)
    };
  }

  // ==================== AIDES « BALADE DU CHIEN » (V1.5) ====================

  /**
   * Fusionne les points d'eau OSM (`amenity=drinking_water`) et les fontaines
   * de l'open data municipal : même donnée, jamais dupliquée (règle produit).
   * Deux points à moins de 30 m = un seul point conservé.
   */
  // --- Toilettes publiques vraiment ouvertes (sanisettes de Paris) ---

  /**
   * Analyse le champ `horaire` d'une sanisette pour pouvoir dire, à n'importe
   * quelle heure, si elle est ouverte.
   *   « 24/24h »          → toujours ouverte
   *   « 06h00 - 22h00 »   → plage horaire (séparateurs et espaces variables)
   *   « Horaires du parc », vide, illisible → inconnu (ouvert en journée seule)
   */
  function parseToiletHours(horaire) {
    const s = String(horaire || '').toLowerCase();
    if (s.indexOf('24') !== -1) return { alwaysOpen: true };
    const m = s.match(/(\d{1,2})\s*h?\s*(\d{2})?\s*-\s*(\d{1,2})\s*h?\s*(\d{2})?/);
    if (m) {
      return {
        start: parseInt(m[1], 10) + (m[2] ? parseInt(m[2], 10) / 60 : 0),
        end: parseInt(m[3], 10) + (m[4] ? parseInt(m[4], 10) / 60 : 0)
      };
    }
    return { unknown: true };
  }

  function toiletOpenAt(hours, hour) {
    if (hours.alwaysOpen) return true;
    if (hours.unknown) return hour >= TOILET_DAYTIME_START && hour < TOILET_DAYTIME_END;
    return hour >= hours.start && hour < hours.end;
  }

  /**
   * Charge les sanisettes en service de la Ville de Paris (open data).
   * @returns {Promise<{available:boolean, toilets:Array}>}
   *   `available` = vrai dès que des sanisettes existent pour cette zone
   *   (donc : on est à Paris) — on les utilise alors même si aucune n'est
   *   ouverte à l'instant. Faux hors Paris ou en cas de panne → l'appelant
   *   garde les toilettes OpenStreetMap (dégradation propre).
   */
  async function loadOpenToilets(bbox) {
    const recs = await fetchDataset(SANISETTES_DATASET, bbox, 700);
    if (!recs.length) return { available: false, toilets: [] };
    const toilets = [];
    for (const r of recs) {
      const f = r.fields || {};
      if (!f.geo_point_2d) continue;
      if (String(f.statut || '').toLowerCase().indexOf('hors service') !== -1) continue;
      toilets.push({
        lat: f.geo_point_2d[0],
        lon: f.geo_point_2d[1],
        label: f.adresse ? `Toilettes publiques — ${titleCase(f.adresse)}` : 'Toilettes publiques',
        hours: parseToiletHours(f.horaire)
      });
    }
    return { available: true, toilets };
  }

  /** Sanisettes ouvertes à l'heure donnée (heure décimale). */
  function openToiletsAt(openData, hour) {
    if (!openData || !openData.toilets) return [];
    return openData.toilets.filter((t) => toiletOpenAt(t.hours, hour));
  }

  function mergeWaterPoints(osmWater, municipalFountains) {
    const merged = (osmWater || []).slice();
    for (const f of (municipalFountains || [])) {
      let duplicate = false;
      for (const w of merged) {
        if (Geo.haversine(w.lat, w.lon, f.lat, f.lon) < 30) { duplicate = true; break; }
      }
      if (!duplicate) merged.push({ lat: f.lat, lon: f.lon, label: f.label || 'Point d\'eau' });
    }
    return merged;
  }

  /**
   * Projette des points d'intérêt le long d'un tracé : pour chacun (s'il est
   * à moins de maxDist du chemin), sa position kilométrique `along` sur la
   * boucle. Sert au « 💧 prochaine fontaine à X m » et aux annonces
   * contextuelles du guidage (« 🌿 Parc dans 200 m »).
   * @returns {Array<{lat, lon, label, along, dist}>} triés par `along`
   */
  function alongRoute(items, routeCoords, maxDist) {
    const DEG2R = Math.PI / 180;
    // Distances cumulées aux sommets du tracé.
    const cum = [0];
    for (let i = 1; i < routeCoords.length; i++) {
      cum.push(cum[i - 1] + Geo.haversine(
        routeCoords[i - 1][0], routeCoords[i - 1][1],
        routeCoords[i][0], routeCoords[i][1]));
    }
    const out = [];
    for (const item of (items || [])) {
      const cosLat = Math.cos(item.lat * DEG2R);
      const toXY = (p) => [(p[1] - item.lon) * 111320 * cosLat, (p[0] - item.lat) * 111320];
      let best = { along: 0, dist: Infinity };
      for (let i = 0; i < routeCoords.length - 1; i++) {
        const [ax, ay] = toXY(routeCoords[i]);
        const [bx, by] = toXY(routeCoords[i + 1]);
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? (-(ax * dx + ay * dy)) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = ax + t * dx, py = ay + t * dy;
        const d = Math.sqrt(px * px + py * py);
        if (d < best.dist) best = { along: cum[i] + t * (cum[i + 1] - cum[i]), dist: d };
      }
      if (best.dist <= maxDist) {
        out.push({ lat: item.lat, lon: item.lon, label: item.label, along: best.along, dist: best.dist });
      }
    }
    out.sort((a, b) => a.along - b.along);
    return out;
  }

  return { loadCoolData, addCoveredRefuges, filterAlongRoute, distanceToRoute,
           mergeWaterPoints, alongRoute, loadOpenToilets, openToiletsAt };
})();
