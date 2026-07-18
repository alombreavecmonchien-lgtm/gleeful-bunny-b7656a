/*
 * Sun.js — position du soleil (azimuth / élévation) pour une date, une heure
 * légale française et un lieu donnés. Formules NOAA simplifiées (sans
 * réfraction atmosphérique), suffisantes pour estimer des ombres portées.
 */
const Sun = (function () {
  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;

  // Vrai si la date tombe pendant l'heure d'été européenne (CEST, UTC+2).
  // Règle UE : du dernier dimanche de mars 01h UTC au dernier dimanche
  // d'octobre 01h UTC.
  function isEuropeanSummerTime(date) {
    const year = date.getUTCFullYear();
    const lastSundayOfMonth = (y, monthIndex) => {
      const d = new Date(Date.UTC(y, monthIndex + 1, 0, 1, 0, 0));
      const day = d.getUTCDay();
      d.setUTCDate(d.getUTCDate() - day);
      return d;
    };
    const dstStart = lastSundayOfMonth(year, 2);  // mars
    const dstEnd = lastSundayOfMonth(year, 9);    // octobre
    return date.getTime() >= dstStart.getTime() && date.getTime() < dstEnd.getTime();
  }

  function dayOfYear(date) {
    const start = Date.UTC(date.getFullYear(), 0, 1);
    const now = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.floor((now - start) / 86400000) + 1;
  }

  /**
   * Calcule la position du soleil.
   * @param {Date} baseDate - sert uniquement à déterminer le jour de l'année
   *   et si l'heure d'été s'applique (l'heure du jour elle-même est fournie
   *   séparément via decimalHour).
   * @param {number} decimalHour - heure légale française décimale (ex: 14.5 = 14h30)
   * @param {number} lat - latitude du lieu en degrés
   * @param {number} lon - longitude du lieu en degrés (Paris ≈ 2.35, positif = Est)
   * @returns {{elevation:number, azimuth:number, isDaytime:boolean}} en degrés.
   *   azimuth mesuré depuis le Nord, sens horaire (0=Nord, 90=Est, 180=Sud, 270=Ouest).
   */
  function getPosition(baseDate, decimalHour, lat, lon) {
    const N = dayOfYear(baseDate);
    const timezoneOffsetHours = isEuropeanSummerTime(baseDate) ? 2 : 1;

    // Angle fractionnaire de l'année (gamma), en radians.
    const gamma = (2 * Math.PI / 365) * (N - 1 + (decimalHour - 12) / 24);

    // Équation du temps, en minutes.
    const eqTime = 229.18 * (
      0.000075
      + 0.001868 * Math.cos(gamma)
      - 0.032077 * Math.sin(gamma)
      - 0.014615 * Math.cos(2 * gamma)
      - 0.040849 * Math.sin(2 * gamma)
    );

    // Déclinaison solaire, en radians.
    const decl = 0.006918
      - 0.399912 * Math.cos(gamma)
      + 0.070257 * Math.sin(gamma)
      - 0.006758 * Math.cos(2 * gamma)
      + 0.000907 * Math.sin(2 * gamma)
      - 0.002697 * Math.cos(3 * gamma)
      + 0.001480 * Math.sin(3 * gamma);

    // Temps solaire vrai, en minutes, avec correction de longitude et de fuseau.
    const timeOffset = eqTime + 4 * lon - 60 * timezoneOffsetHours;
    const trueSolarTime = decimalHour * 60 + timeOffset;

    // Angle horaire, en degrés (négatif le matin, positif l'après-midi).
    let hourAngleDeg = (trueSolarTime / 4) - 180;
    if (hourAngleDeg < -180) hourAngleDeg += 360;
    if (hourAngleDeg > 180) hourAngleDeg -= 360;
    const hourAngle = hourAngleDeg * DEG2RAD;

    const latRad = lat * DEG2RAD;

    const cosZenith = Math.sin(latRad) * Math.sin(decl)
      + Math.cos(latRad) * Math.cos(decl) * Math.cos(hourAngle);
    const zenith = Math.acos(Math.max(-1, Math.min(1, cosZenith)));
    const elevation = 90 - zenith * RAD2DEG;

    let cosAzimuth = (Math.sin(decl) - Math.sin(latRad) * Math.cos(zenith))
      / (Math.cos(latRad) * Math.sin(zenith));
    cosAzimuth = Math.max(-1, Math.min(1, cosAzimuth));
    let azimuth = Math.acos(cosAzimuth) * RAD2DEG;
    if (hourAngleDeg > 0) azimuth = 360 - azimuth;

    return {
      elevation: elevation,
      azimuth: azimuth,
      isDaytime: elevation > 0
    };
  }

  return { getPosition, isEuropeanSummerTime, dayOfYear };
})();
