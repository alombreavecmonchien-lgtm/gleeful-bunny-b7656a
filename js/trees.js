/*
 * Trees.js — charge les arbres de Paris (open data Ville de Paris, jeu de
 * données "les-arbres") dans la zone visible, pour estimer leur ombre.
 * API Opendatasoft v1 (records/1.0/search), qui accepte un filtre bbox direct.
 */
const TreesLoader = (function () {
  const TREES_API_URL = 'https://opendata.paris.fr/api/records/1.0/search/';
  const MIN_ZOOM = 15;
  const MAX_ROWS = 1000;
  const DEFAULT_HEIGHT = 6;
  const MIN_CANOPY_RADIUS = 1.5;
  const MAX_CANOPY_RADIUS = 6;

  function estimateCanopyRadius(heightM) {
    const r = heightM / 3;
    return Math.max(MIN_CANOPY_RADIUS, Math.min(r, MAX_CANOPY_RADIUS));
  }

  /**
   * Charge les arbres pour les limites de carte données.
   * @param {L.Map} map
   * @returns {Promise<Array<{id:string, lat:number, lon:number, height:number, canopyRadius:number}>>}
   */
  async function loadTrees(map) {
    const zoom = map.getZoom();
    if (zoom < MIN_ZOOM) {
      const err = new Error(`Zoomez davantage sur la carte (niveau ${MIN_ZOOM} minimum) pour charger les arbres.`);
      err.code = 'ZOOM_TOO_LOW';
      throw err;
    }

    const b = map.getBounds();
    const bboxParam = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].join(',');
    const url = `${TREES_API_URL}?dataset=les-arbres&geofilter.bbox=${encodeURIComponent(bboxParam)}&rows=${MAX_ROWS}`;

    let response;
    try {
      response = await fetch(url);
    } catch (networkErr) {
      const err = new Error("Impossible de joindre le service des arbres de la Ville de Paris. Vérifiez votre connexion internet.");
      err.code = 'NETWORK';
      throw err;
    }

    if (!response.ok) {
      const err = new Error(`Le service des arbres a répondu une erreur (code ${response.status}).`);
      err.code = 'HTTP_' + response.status;
      throw err;
    }

    let data;
    try {
      data = await response.json();
    } catch (parseErr) {
      const err = new Error("La réponse du service des arbres est illisible.");
      err.code = 'PARSE';
      throw err;
    }

    const trees = [];
    for (const record of (data.records || [])) {
      const fields = record.fields || {};
      const point = fields.geo_point_2d;
      if (!point || point.length < 2) continue;
      const height = parseFloat(fields.hauteurenm);
      const validHeight = (!isNaN(height) && height > 0) ? height : DEFAULT_HEIGHT;
      trees.push({
        id: fields.idbase || record.recordid,
        lat: point[0],
        lon: point[1],
        height: validHeight,
        canopyRadius: estimateCanopyRadius(validHeight)
      });
    }

    return trees;
  }

  return { loadTrees, MIN_ZOOM };
})();
