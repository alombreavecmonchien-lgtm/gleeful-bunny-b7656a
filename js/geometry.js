/*
 * Geometry.js — fonctions géométriques génériques réutilisées par les
 * modules ombres, arbres et graphe (distances, conversions mètres <-> degrés,
 * point dans un polygone, enveloppe convexe).
 */
const Geo = (function () {
  const EARTH_RADIUS = 6371000; // mètres
  const DEG2RAD = Math.PI / 180;

  function haversine(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * DEG2RAD;
    const dLon = (lon2 - lon1) * DEG2RAD;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(a));
  }

  // Déplace un point (lat, lon) de dx/dy mètres (est/nord) — approximation
  // équirectangulaire, largement suffisante à l'échelle d'un quartier.
  function offsetMeters(lat, lon, dxEast, dyNorth) {
    const dLat = dyNorth / 111320;
    const dLon = dxEast / (111320 * Math.cos(lat * DEG2RAD));
    return [lat + dLat, lon + dLon];
  }

  // Point projeté à `distance` mètres dans la direction `bearingDeg`
  // (0=Nord, 90=Est, sens horaire).
  function project(lat, lon, bearingDeg, distance) {
    const rad = bearingDeg * DEG2RAD;
    const dxEast = Math.sin(rad) * distance;
    const dyNorth = Math.cos(rad) * distance;
    return offsetMeters(lat, lon, dxEast, dyNorth);
  }

  // Test point-dans-polygone (ray casting). points = [[lat,lon], ...]
  function pointInPolygon(lat, lon, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const yi = points[i][0], xi = points[i][1];
      const yj = points[j][0], xj = points[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) &&
        (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  // Enveloppe convexe (Andrew monotone chain). points = [[lat,lon], ...]
  // Traité en coordonnées (lon,lat) comme (x,y) pour la convexité — valide
  // localement à l'échelle d'un quartier.
  function convexHull(points) {
    const pts = points.map(p => [p[1], p[0]]); // x=lon, y=lat
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (pts.length <= 2) return points.slice();

    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    upper.pop();
    lower.pop();
    const hull = lower.concat(upper);
    return hull.map(p => [p[1], p[0]]); // retour en [lat, lon]
  }

  function boundsOf(points) {
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const [lat, lon] of points) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    return { minLat, maxLat, minLon, maxLon };
  }

  return { haversine, offsetMeters, project, pointInPolygon, convexHull, boundsOf };
})();
