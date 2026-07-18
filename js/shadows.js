/*
 * Shadows.js — calcule les polygones d'ombre portée par les bâtiments (et,
 * v1, les arbres) selon la position du soleil, et fournit un test
 * "point à l'ombre ?" ainsi qu'une couche Leaflet en canvas pour l'affichage.
 */
const ShadowModel = (function () {
  const MAX_BUILDING_SHADOW_M = 300; // évite des ombres démesurées quand le soleil rase l'horizon
  const MAX_TREE_SHADOW_M = 60;
  const MIN_ELEVATION_DEG = 0.5;

  function buildingShadowPolygon(building, sun) {
    const shadowLength = building.height / Math.tan(sun.elevation * Math.PI / 180);
    const cappedLength = Math.max(0, Math.min(shadowLength, MAX_BUILDING_SHADOW_M));
    const bearing = (sun.azimuth + 180) % 360;
    const projected = building.coords.map(([lat, lon]) => Geo.project(lat, lon, bearing, cappedLength));
    return Geo.convexHull(building.coords.concat(projected));
  }

  function allBuildingShadows(buildings, sun) {
    if (!sun.isDaytime || sun.elevation <= MIN_ELEVATION_DEG) return [];
    const shadows = [];
    for (const b of buildings) {
      const polygon = buildingShadowPolygon(b, sun);
      if (polygon.length >= 3) shadows.push({ id: b.id, polygon, bounds: Geo.boundsOf(polygon) });
    }
    return shadows;
  }

  // Ombre d'arbre approximée : houppier circulaire, décalé dans la direction
  // opposée au soleil et fusionné (enveloppe convexe) avec le houppier d'origine.
  function treeShadowPolygon(tree, sun) {
    const shadowLength = tree.height / Math.tan(sun.elevation * Math.PI / 180);
    const cappedLength = Math.max(0, Math.min(shadowLength, MAX_TREE_SHADOW_M));
    const bearing = (sun.azimuth + 180) % 360;
    const [slat, slon] = Geo.project(tree.lat, tree.lon, bearing, cappedLength);
    const points = [];
    for (let a = 0; a < 360; a += 45) {
      points.push(Geo.project(tree.lat, tree.lon, a, tree.canopyRadius));
      points.push(Geo.project(slat, slon, a, tree.canopyRadius));
    }
    return Geo.convexHull(points);
  }

  function allTreeShadows(trees, sun) {
    if (!sun.isDaytime || sun.elevation <= MIN_ELEVATION_DEG) return [];
    const shadows = [];
    for (const t of trees) {
      const polygon = treeShadowPolygon(t, sun);
      if (polygon.length >= 3) shadows.push({ id: 'tree-' + t.id, polygon, bounds: Geo.boundsOf(polygon) });
    }
    return shadows;
  }

  function isPointShaded(lat, lon, shadowList) {
    for (const s of shadowList) {
      const b = s.bounds;
      if (lat < b.minLat || lat > b.maxLat || lon < b.minLon || lon > b.maxLon) continue;
      if (Geo.pointInPolygon(lat, lon, s.polygon)) return true;
    }
    return false;
  }

  return { allBuildingShadows, allTreeShadows, isPointShaded };
})();

/*
 * Couche Leaflet personnalisée : dessine les polygones d'ombre sur un canvas
 * superposé à la carte, dans le panneau overlayPane (suit le panoramique
 * grâce au transform CSS géré nativement par Leaflet).
 */
const ShadowCanvasLayer = L.Layer.extend({
  onAdd(map) {
    this._map = map;
    this._canvas = L.DomUtil.create('canvas', 'shadow-canvas-layer');
    this._polygons = [];
    map.getPanes().overlayPane.appendChild(this._canvas);
    map.on('moveend zoomend resize', this._reset, this);
    this._reset();
  },
  onRemove(map) {
    L.DomUtil.remove(this._canvas);
    map.off('moveend zoomend resize', this._reset, this);
  },
  setShadows(polygons) {
    this._polygons = polygons || [];
    this._draw();
  },
  _reset() {
    if (!this._map) return;
    const size = this._map.getSize();
    this._canvas.width = size.x;
    this._canvas.height = size.y;
    const topLeft = this._map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(this._canvas, topLeft);
    this._draw();
  },
  _draw() {
    if (!this._canvas || !this._map) return;
    const ctx = this._canvas.getContext('2d');
    ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
    if (!this._polygons.length) return;
    const topLeft = this._map.containerPointToLayerPoint([0, 0]);
    ctx.fillStyle = 'rgba(18, 26, 40, 0.5)';
    // UN SEUL chemin composé, peint UNE SEULE fois : les ombres qui se
    // chevauchent gardent la même teinte au lieu de s'assombrir en cascade
    // (soleil bas = des milliers d'ombres superposées → taches noires, moche).
    ctx.beginPath();
    for (const shape of this._polygons) {
      if (shape.polygon.length < 3) continue;
      shape.polygon.forEach(([lat, lon], idx) => {
        const pt = this._map.latLngToLayerPoint([lat, lon]);
        const x = pt.x - topLeft.x;
        const y = pt.y - topLeft.y;
        if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
    }
    ctx.fill();
  }
});
