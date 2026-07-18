/*
 * Comfort.js — le cœur « climat » d'À l'Ombre (V2).
 *
 * Trois responsabilités, chacune isolée et remplaçable :
 *
 * 1. L'INDICE DE CONFORT THERMIQUE (nom provisoire : ACI, constante
 *    INDEX_NAME ci-dessous). Calcul modulaire par registre de critères
 *    pondérés : chaque critère note de 0 à 1 ; s'il n'a pas de donnée, il
 *    renvoie null et est simplement exclu (les poids restants sont
 *    renormalisés). Ajouter un critère = ajouter une entrée dans CRITERIA.
 *    ⚠️ C'est une ESTIMATION de confort, jamais une mesure scientifique.
 *
 * 2. LA TEMPÉRATURE RESSENTIE estimée sur un itinéraire. Modèle empirique
 *    volontairement simple, isolé dans feltTemperature() pour pouvoir être
 *    remplacé plus tard par un modèle physique (UTCI, PET…).
 *
 * 3. LA CARTE DE CONFORT : score 0..1 par tronçon de rue + palette de
 *    couleurs, et une couche Leaflet canvas pour l'affichage.
 */
const Comfort = (function () {

  // Nom provisoire de l'indice — à remplacer ici et nulle part ailleurs.
  const INDEX_NAME = 'ACI';
  const INDEX_FULL_NAME = 'Alombre Comfort Index';

  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  const isNum = (v) => typeof v === 'number' && !isNaN(v);

  /*
   * Registre des critères de l'indice. Poids relatifs (somme ≈ 100, mais la
   * normalisation rend la somme exacte sans importance).
   * `score(inputs)` renvoie 0..1, ou null si la donnée est indisponible.
   *
   * Critères futurs déjà prévus par l'architecture (il suffit d'ajouter une
   * entrée et sa source de données) : UV, qualité de l'air (PM2.5, PM10,
   * NO₂), pollen, bruit, largeur des rues, matériaux urbains (albédo).
   */
  const CRITERIA = [
    {
      id: 'shade', label: 'Ombre', weight: 42,
      score: (x) => isNum(x.shadeFraction) ? clamp01(x.shadeFraction) : null
    },
    {
      id: 'sun-elevation', label: 'Hauteur du soleil', weight: 12,
      // Soleil bas = rayonnement direct plus faible.
      score: (x) => isNum(x.sunElevation) ? clamp01(1 - x.sunElevation / 65) : null
    },
    {
      id: 'air-temp', label: 'Température de l\'air', weight: 14,
      // 20 °C ou moins = 1 ; 38 °C ou plus = 0.
      score: (x) => isNum(x.airTempC) ? clamp01((38 - x.airTempC) / 18) : null
    },
    {
      id: 'humidity', label: 'Humidité', weight: 6,
      // L'air sec aide le corps à se refroidir : 40 % = 1, 90 % = 0.
      score: (x) => isNum(x.humidityPct) ? clamp01((90 - x.humidityPct) / 50) : null
    },
    {
      id: 'wind', label: 'Vent', weight: 6,
      // Une brise aide (jusqu'à ~15 km/h) ; au-delà, pas de bonus supplémentaire.
      score: (x) => isNum(x.windKmh) ? clamp01(x.windKmh / 15) : null
    },
    {
      id: 'fountains', label: 'Fontaines à boire', weight: 8,
      score: (x) => isNum(x.fountainCount) ? clamp01(x.fountainCount / 3) : null
    },
    {
      id: 'greens', label: 'Espaces verts', weight: 6,
      score: (x) => isNum(x.greenCount) ? clamp01(x.greenCount / 2) : null
    },
    {
      id: 'refuges', label: 'Refuges de fraîcheur', weight: 6,
      score: (x) => isNum(x.refugeCount) ? clamp01(x.refugeCount / 2) : null
    }
  ];

  /**
   * Calcule l'indice de confort (0-100) pour un itinéraire.
   * @param {object} inputs - { shadeFraction, sunElevation, isDaytime,
   *   raining, airTempC, humidityPct, windKmh, fountainCount, greenCount,
   *   refugeCount } — toute valeur absente est tolérée.
   * @returns {{score:number, name:string, label:string|null, missing:string[]}}
   */
  function computeIndex(inputs) {
    // Cas où l'exposition solaire n'est plus le sujet.
    if (inputs.isDaytime === false) {
      return { score: 95, name: INDEX_NAME, label: 'Nuit : pas d\'exposition au soleil', missing: [] };
    }
    if (inputs.raining === true) {
      return { score: 88, name: INDEX_NAME, label: 'Pluie : chaleur atténuée', missing: [] };
    }

    let weightSum = 0;
    let acc = 0;
    const missing = [];
    for (const criterion of CRITERIA) {
      const s = criterion.score(inputs);
      if (s === null) {
        missing.push(criterion.label);
        continue;
      }
      acc += criterion.weight * clamp01(s);
      weightSum += criterion.weight;
    }
    if (weightSum === 0) return { score: 50, name: INDEX_NAME, label: 'Données insuffisantes', missing };

    const score = Math.max(5, Math.min(100, Math.round((acc / weightSum) * 100)));
    return { score, name: INDEX_NAME, label: null, missing };
  }

  function stars(score) {
    const n = Math.max(1, Math.min(5, Math.round(score / 20)));
    return '★'.repeat(n) + '☆'.repeat(5 - n);
  }

  /**
   * Température ressentie estimée sur un itinéraire — modèle EMPIRIQUE :
   * en plein soleil d'été, la température ressentie sur un trottoir dépasse
   * la température de l'air d'environ 6-8 °C (rayonnement direct + sol
   * chaud) ; l'ombre supprime l'essentiel de ce supplément ; la végétation
   * et une brise retirent encore un peu.
   * À remplacer un jour par un vrai modèle (UTCI/PET) — le reste de l'app
   * n'utilise que la forme de sortie, pas le détail du calcul.
   * @returns {{airC:number, routeC:number, fullSunC:number, gainC:number}|null}
   */
  function feltTemperature(params) {
    const { airTempC, shadeFraction, sunElevation, greenCount, windKmh } = params;
    if (!isNum(airTempC)) return null; // météo indisponible : pas d'estimation

    const elevation = isNum(sunElevation) ? sunElevation : 45;
    const shade = isNum(shadeFraction) ? clamp01(shadeFraction) : 0;

    const maxSunSurcharge = 7; // °C de « surchauffe » en plein soleil haut
    const sunSurcharge = maxSunSurcharge * clamp01(elevation / 65);

    let cooling = 0;
    if (isNum(greenCount)) cooling += Math.min(1.5, greenCount * 0.5); // végétation proche
    if (isNum(windKmh) && windKmh >= 8) cooling += 1;                  // brise sensible

    const fullSunC = airTempC + sunSurcharge;
    const routeC = airTempC + sunSurcharge * (1 - shade) - cooling;
    return {
      airC: Math.round(airTempC),
      routeC: Math.round(routeC),
      fullSunC: Math.round(fullSunC),
      gainC: Math.round(routeC - fullSunC) // négatif = gain de fraîcheur
    };
  }

  // --- Carte de confort : score par tronçon + palette ---

  /** Confort 0..1 d'un tronçon de rue (ombre + hauteur du soleil). */
  function edgeComfort(edge, sun) {
    if (edge.covered && !edge.closed) return 1;
    const shade = clamp01(edge.shadeFraction || 0);
    const elevationFactor = sun && isNum(sun.elevation) ? clamp01(1 - sun.elevation / 65) : 0;
    return clamp01(shade * 0.85 + elevationFactor * 0.15);
  }

  // Palette intuitive : bleu = très confortable … rouge = très exposé.
  // (Teintes adoucies, accordées au thème clair de l'interface.)
  const PALETTE = [
    { min: 0.8, color: '#4A90D2', label: 'Très confortable' },
    { min: 0.6, color: '#45A06B', label: 'Confortable' },
    { min: 0.4, color: '#E7C24A', label: 'Intermédiaire' },
    { min: 0.2, color: '#E8934A', label: 'Chaud' },
    { min: 0.0, color: '#DE5449', label: 'Très exposé' }
  ];

  function comfortColor(score01) {
    for (const step of PALETTE) {
      if (score01 >= step.min) return step.color;
    }
    return PALETTE[PALETTE.length - 1].color;
  }

  return {
    INDEX_NAME, INDEX_FULL_NAME, CRITERIA, PALETTE,
    computeIndex, stars, feltTemperature, edgeComfort, comfortColor
  };
})();

/*
 * Couche Leaflet « carte de confort » : dessine chaque tronçon de rue coloré
 * selon son confort estimé, sur un canvas superposé (performant même avec
 * 15 000+ tronçons). Activable/désactivable par un interrupteur.
 */
const ComfortCanvasLayer = L.Layer.extend({
  onAdd(map) {
    this._map = map;
    this._canvas = L.DomUtil.create('canvas', 'comfort-canvas-layer');
    this._edges = [];
    this._sun = null;
    map.getPanes().overlayPane.appendChild(this._canvas);
    map.on('moveend zoomend resize', this._reset, this);
    this._reset();
  },
  onRemove(map) {
    L.DomUtil.remove(this._canvas);
    map.off('moveend zoomend resize', this._reset, this);
  },
  setData(edges, sun) {
    this._edges = edges || [];
    this._sun = sun;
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
    if (!this._edges.length) return;

    const topLeft = this._map.containerPointToLayerPoint([0, 0]);
    const zoom = this._map.getZoom();
    ctx.lineWidth = zoom >= 17 ? 5 : (zoom >= 15 ? 3.5 : 2);
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.8;

    // Regroupe les tronçons par couleur pour limiter les changements d'état.
    const byColor = new Map();
    for (const edge of this._edges) {
      const color = Comfort.comfortColor(Comfort.edgeComfort(edge, this._sun));
      let list = byColor.get(color);
      if (!list) { list = []; byColor.set(color, list); }
      list.push(edge);
    }
    for (const [color, list] of byColor) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (const edge of list) {
        const p1 = this._map.latLngToLayerPoint(edge.a);
        const p2 = this._map.latLngToLayerPoint(edge.b);
        ctx.moveTo(p1.x - topLeft.x, p1.y - topLeft.y);
        ctx.lineTo(p2.x - topLeft.x, p2.y - topLeft.y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
});
