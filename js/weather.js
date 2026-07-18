/*
 * Weather.js — météo du jour à Paris via Open-Meteo (gratuit, sans clé).
 * Sert à savoir s'il pleut à l'heure choisie : sous la pluie, chercher
 * l'ombre n'a plus d'intérêt et le trajet « frais » devient simplement le
 * trajet le plus rapide.
 */
const Weather = (function () {
  // Météo pour n'importe quel point (Paris par défaut) : l'app suit la
  // position GPS ou la zone du trajet, la météo suit avec elle.
  const DEFAULT_LAT = 48.8566;
  const DEFAULT_LON = 2.3522;
  const RELOAD_DISTANCE_KM = 25; // au-delà, la météo du point précédent n'est plus valable

  function buildUrl(lat, lon) {
    return 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`
      + '&hourly=precipitation,weather_code,temperature_2m,relative_humidity_2m,wind_speed_10m'
      + '&daily=temperature_2m_max'
      + '&forecast_days=2&timezone=auto';
  }

  // Codes météo WMO correspondant à de la pluie / bruine / averses / orage.
  const RAIN_CODES = new Set([
    51, 53, 55, 56, 57,       // bruine
    61, 63, 65, 66, 67,       // pluie
    80, 81, 82,               // averses
    95, 96, 99                // orage
  ]);

  let hourly = null;   // { precipitation: number[24], weather_code: number[24] }
  let daily = null;    // { temperature_2m_max: [aujourd'hui, demain] }
  let loadError = null;
  let loadedAt = null;     // [lat, lon] du dernier chargement réussi
  let forceRain = null;    // pour le diagnostic : true/false pour forcer l'état
  let forceHeat = null;    // pour le diagnostic : °C max forcé pour demain

  async function load(lat, lon) {
    const qLat = (typeof lat === 'number') ? lat : DEFAULT_LAT;
    const qLon = (typeof lon === 'number') ? lon : DEFAULT_LON;
    try {
      const response = await fetch(buildUrl(qLat, qLon));
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.json();
      if (!data.hourly || !data.hourly.precipitation) throw new Error('format inattendu');
      hourly = data.hourly;
      daily = data.daily || null;
      loadedAt = [qLat, qLon];
      loadError = null;
    } catch (err) {
      hourly = null;
      loadError = err;
    }
    return { ok: !!hourly };
  }

  /**
   * Garantit une météo valable pour ce point : recharge seulement si l'on
   * s'est éloigné de plus de 25 km du dernier chargement (changer de
   * quartier ne recharge rien, changer de ville si).
   * @returns {Promise<{ok:boolean, reloaded:boolean}>}
   */
  async function ensureFor(lat, lon) {
    if (loadedAt && hourly) {
      const distKm = Geo.haversine(loadedAt[0], loadedAt[1], lat, lon) / 1000;
      if (distKm < RELOAD_DISTANCE_KM) return { ok: true, reloaded: false };
    }
    const { ok } = await load(lat, lon);
    return { ok, reloaded: true };
  }

  /**
   * Pleut-il (ou est-il prévu qu'il pleuve) à cette heure aujourd'hui ?
   * Sans donnée météo (panne du service), on répond false : l'app garde son
   * comportement normal de recherche d'ombre.
   * @param {number} decimalHour - heure légale (ex : 14.5)
   */
  function isRainingAt(decimalHour) {
    if (forceRain !== null) return forceRain;
    if (!hourly) return false;
    const h = Math.min(23, Math.max(0, Math.round(decimalHour)));
    const precip = hourly.precipitation[h] || 0;
    const code = hourly.weather_code ? hourly.weather_code[h] : 0;
    return precip >= 0.1 || RAIN_CODES.has(code);
  }

  function hasData() { return !!hourly; }
  function getError() { return loadError; }
  function setForceRain(value) { forceRain = (value === null ? null : !!value); }
  function setForceHeat(celsius) { forceHeat = celsius; }

  // Lecture générique d'une série horaire, null si donnée absente —
  // l'app doit fonctionner en mode dégradé sans aucune de ces valeurs.
  function hourlyValueAt(field, decimalHour) {
    if (!hourly || !hourly[field]) return null;
    const h = Math.min(23, Math.max(0, Math.round(decimalHour)));
    const v = hourly[field][h];
    return (v === undefined || v === null) ? null : v;
  }

  /** Température de l'air (°C) à cette heure aujourd'hui, ou null. */
  function getTemperatureAt(decimalHour) { return hourlyValueAt('temperature_2m', decimalHour); }
  /** Humidité relative (%) à cette heure, ou null. */
  function getHumidityAt(decimalHour) { return hourlyValueAt('relative_humidity_2m', decimalHour); }
  /** Vitesse du vent (km/h) à cette heure, ou null. */
  function getWindAt(decimalHour) { return hourlyValueAt('wind_speed_10m', decimalHour); }

  /** Température maximale prévue aujourd'hui (°C), ou null. */
  function getTodayMax() {
    if (!daily || !daily.temperature_2m_max) return null;
    const v = daily.temperature_2m_max[0];
    return (v === undefined || v === null) ? null : v;
  }

  /** Température maximale prévue demain (°C), ou null. */
  function getTomorrowMax() {
    if (forceHeat !== null) return forceHeat;
    if (!daily || !daily.temperature_2m_max) return null;
    const v = daily.temperature_2m_max[1];
    return (v === undefined || v === null) ? null : v;
  }

  return {
    load, ensureFor, isRainingAt, hasData, getError, setForceRain, setForceHeat,
    getTodayMax, getTomorrowMax, getTemperatureAt, getHumidityAt, getWindAt
  };
})();
