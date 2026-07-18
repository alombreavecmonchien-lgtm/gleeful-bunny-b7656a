/*
 * Geocode.js — transforme une adresse tapée par l'utilisateur en coordonnées
 * GPS via Nominatim (le service d'adresses d'OpenStreetMap), avec un biais
 * fort vers la ville actuellement affichée (Paris, Lyon ou ailleurs) :
 * l'adresse est corrigée/complétée et le libellé officiel retrouvé est
 * renvoyé pour être réaffiché dans le champ.
 */
const Geocoder = (function () {
  const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
  const BIAS_HALF_DEG = 0.13; // ± ~14 km autour du centre de la carte

  function viewboxAround(center) {
    const west = center.lon - BIAS_HALF_DEG;
    const east = center.lon + BIAS_HALF_DEG;
    const north = center.lat + BIAS_HALF_DEG * 0.7;
    const south = center.lat - BIAS_HALF_DEG * 0.7;
    return `${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)},${south.toFixed(4)}`;
  }

  async function query(params) {
    const url = NOMINATIM_URL + '?' + new URLSearchParams(params).toString();
    let response;
    try {
      response = await fetch(url, { headers: { 'Accept': 'application/json' } });
    } catch (networkErr) {
      const err = new Error("Impossible de joindre le service d'adresses. Vérifiez votre connexion internet.");
      err.code = 'NETWORK';
      throw err;
    }
    if (!response.ok) {
      const err = new Error(`Le service d'adresses a répondu une erreur (code ${response.status}). Réessayez dans un instant.`);
      err.code = 'HTTP_' + response.status;
      throw err;
    }
    return response.json();
  }

  /**
   * Géocode une adresse, en priorité autour du centre de carte fourni.
   * @param {string} text - adresse saisie librement (fautes tolérées par Nominatim)
   * @param {{lat:number, lon:number}} [biasCenter] - centre de la ville affichée
   * @returns {Promise<{lat:number, lon:number, label:string}>}
   */
  async function geocode(text, biasCenter) {
    const cleaned = String(text || '').trim();
    if (!cleaned) {
      const err = new Error('Adresse vide.');
      err.code = 'EMPTY';
      throw err;
    }

    const base = {
      format: 'json',
      limit: '1',
      'accept-language': 'fr',
      countrycodes: 'fr'
    };

    // 1er essai : restreint à la ville actuellement affichée sur la carte.
    let results = [];
    if (biasCenter) {
      results = await query({
        ...base,
        q: cleaned,
        viewbox: viewboxAround(biasCenter),
        bounded: '1'
      });
    }

    // 2e essai : recherche libre en France (adresse dans une autre ville,
    // proche banlieue, etc.).
    if (!results.length) {
      results = await query({ ...base, q: cleaned });
    }

    if (!results.length) {
      const err = new Error(`Adresse introuvable : « ${cleaned} ». Précisez le numéro, la rue et l'arrondissement.`);
      err.code = 'NOT_FOUND';
      throw err;
    }

    const r = results[0];
    // Libellé raccourci : les 4 premiers éléments suffisent (numéro, rue,
    // quartier, arrondissement) — le libellé complet de Nominatim est très long.
    const label = String(r.display_name || cleaned).split(',').slice(0, 4).join(',');
    return { lat: parseFloat(r.lat), lon: parseFloat(r.lon), label };
  }

  /**
   * Géocodage inverse : position GPS → nom de la commune (« Chatou »,
   * « Lyon »…), pour personnaliser le titre. Renvoie null en cas d'échec :
   * l'app garde alors son titre courant, jamais d'erreur visible.
   * @param {number} lat
   * @param {number} lon
   * @returns {Promise<string|null>}
   */
  async function reverseCity(lat, lon) {
    try {
      const params = new URLSearchParams({
        format: 'json',
        lat: String(lat),
        lon: String(lon),
        zoom: '10', // niveau ville/commune
        'accept-language': 'fr'
      });
      const response = await fetch('https://nominatim.openstreetmap.org/reverse?' + params, {
        headers: { 'Accept': 'application/json' }
      });
      if (!response.ok) return null;
      const data = await response.json();
      const a = data.address || {};
      return a.city || a.town || a.village || a.municipality || null;
    } catch (err) {
      return null;
    }
  }

  return { geocode, reverseCity };
})();
