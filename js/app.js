/*
 * App.js — assemble tous les modules : carte, données, soleil, ombres,
 * itinéraires (frais / compromis / rapide), couche fraîcheur (fontaines,
 * îlots), indice ACI, résumé, guidage et interface.
 */
(function () {
  // Vue par défaut : Paris. L'app fonctionne dans toute ville française
  // (Lyon, Marseille…) : la position GPS ou la zone du trajet recentre la
  // carte, la météo et le soleil suivent automatiquement.
  const DEFAULT_LAT = 48.8566;
  const DEFAULT_LON = 2.3522;

  /*
   * Ville active (SEO local) — ordre de priorité :
   *   1. la page locale visitée (/lyon/… injecte window.ALOMBRE_CITY) ;
   *   2. le paramètre ?ville=slug (liens internes vers la home) ;
   *   3. la géolocalisation si déjà autorisée (plus bas) ;
   *   4. la version nationale (Paris par défaut).
   */
  const activeCity = (function resolveCity() {
    if (typeof window.ALOMBRE_CITY === 'object' && window.ALOMBRE_CITY && window.ALOMBRE_CITY.lat) {
      return window.ALOMBRE_CITY;
    }
    const slug = new URLSearchParams(location.search).get('ville');
    if (slug && typeof CityRegistry === 'object' && CityRegistry[slug]) {
      const c = CityRegistry[slug];
      return { slug: slug, name: c.name, prep: c.prep, lat: c.lat, lon: c.lon, zoom: c.zoom, dynamic: true };
    }
    return null;
  })();
  const INITIAL_ZOOM = 16;
  const RECOMPUTE_DEBOUNCE_MS = 120;
  const WALK_SPEED_M_PER_MIN = 75; // ~4,5 km/h

  const ROUTE_STYLES = {
    fresh:    { color: '#3E9B6E' },  // vert doux — fraîcheur
    balanced: { color: '#4A90D2' },  // bleu clair — compromis
    short:    { color: '#E8934A' }   // orange doux — rapide/exposé
  };
  const MODES = ['fresh', 'balanced', 'short'];

  const state = {
    quarterData: null,
    graphData: null,
    loadedBounds: null,
    loadingRoute: false,
    trees: [],
    currentShadows: [],
    sunPosition: null,
    markerA: null,
    markerB: null,
    uiMode: 'loop',      // 'loop' (la balade du chien, défaut) | 'ab'
    isLoop: false,       // un itinéraire boucle est affiché
    loopDuration: 45,    // minutes choisies
    loopStartNode: null, // pour recalculer la boucle quand l'heure change
    loopTarget: 0,
    locateMarker: null,  // point bleu « vous êtes ici » (bouton Ma position)
    walkWater: null,     // compagnons de balade projetés sur le tracé
    walkAnnounce: null,
    walkCounts: null,
    routes: null,          // { fresh, balanced, short } — résultats Dijkstra
    selectedMode: 'fresh',
    routeLayers: {},       // mode -> L.polyline
    coolData: null,        // { fountains, greens, spots } pour loadedBounds
    coolNearby: null,      // points filtrés le long du trajet sélectionné
    raining: false
  };

  // --- Éléments DOM ---
  const el = {
    hourSlider: document.getElementById('hour-slider'),
    hourLabel: document.getElementById('hour-label'),
    sunInfo: document.getElementById('sun-info'),
    routeForm: document.getElementById('route-form'),
    addrStart: document.getElementById('addr-start'),
    addrEnd: document.getElementById('addr-end'),
    routeBtn: document.getElementById('route-btn'),
    weatherInfo: document.getElementById('weather-info'),
    resetBtn: document.getElementById('reset-markers-btn'),
    toggleShadows: document.getElementById('toggle-shadows'),
    toggleTrees: document.getElementById('toggle-trees'),
    status: document.getElementById('status-message'),
    statsPanel: document.getElementById('stats-panel'),
    summaryDuration: document.getElementById('summary-duration'),
    summaryDistance: document.getElementById('summary-distance'),
    summaryList: document.getElementById('summary-list'),
    summaryFrom: document.getElementById('summary-from'),
    summaryTo: document.getElementById('summary-to'),
    aciStars: document.getElementById('aci-stars'),
    aciValue: document.getElementById('aci-value'),
    aciName: document.getElementById('aci-name'),
    tempEstimate: document.getElementById('temp-estimate'),
    tempAir: document.getElementById('temp-air'),
    tempRoute: document.getElementById('temp-route'),
    tempGain: document.getElementById('temp-gain'),
    toggleComfort: document.getElementById('toggle-comfort'),
    comfortLegend: document.getElementById('comfort-legend'),
    streetSheet: document.getElementById('street-sheet'),
    streetSheetName: document.getElementById('street-sheet-name'),
    streetSheetList: document.getElementById('street-sheet-list'),
    streetSheetClose: document.getElementById('street-sheet-close'),
    routeOptions: document.getElementById('route-options'),
    statExtra: document.getElementById('stat-extra'),
    panel: document.getElementById('control-panel'),
    panelToggle: document.getElementById('panel-toggle'),
    startGuidanceBtn: document.getElementById('start-guidance-btn'),
    editRouteBtn: document.getElementById('edit-route-btn'),
    appMain: document.querySelector('.app-main'),
    recenterBtn: document.getElementById('recenter-btn'),
    instructionsHint: document.getElementById('instructions-hint'),
    modeLoop: document.getElementById('mode-loop'),
    modeAb: document.getElementById('mode-ab'),
    loopForm: document.getElementById('loop-form'),
    loopGoBtn: document.getElementById('loop-go-btn'),
    loopStartHint: document.getElementById('loop-start-hint'),
    navBanner: document.getElementById('nav-banner'),
    navAnnounce: document.getElementById('nav-announce'),
    guidanceReturn: document.getElementById('guidance-return'),
    guidanceWater: document.getElementById('guidance-water'),
    guidanceSheet: document.getElementById('guidance-sheet'),
    guidanceExpand: document.getElementById('guidance-expand'),
    guidanceIcon: document.getElementById('guidance-icon'),
    guidanceKicker: document.getElementById('guidance-kicker'),
    guidanceInstruction: document.getElementById('guidance-instruction'),
    guidanceNextHint: document.getElementById('guidance-next-hint'),
    guidanceProgressFill: document.getElementById('guidance-progress-fill'),
    guidanceEta: document.getElementById('guidance-eta'),
    guidanceOffroute: document.getElementById('guidance-offroute'),
    offrouteBackBtn: document.getElementById('offroute-back-btn'),
    offrouteRerouteBtn: document.getElementById('offroute-reroute-btn'),
    guidanceManualNav: document.getElementById('guidance-manual-nav'),
    guidancePrev: document.getElementById('guidance-prev'),
    guidanceNext: document.getElementById('guidance-next'),
    guidanceStop: document.getElementById('guidance-stop'),
    guidanceDetails: document.getElementById('guidance-details'),
    guidanceDetailsList: document.getElementById('guidance-details-list')
  };

  function setStatus(message, kind) {
    el.status.textContent = message || '';
    if (kind) el.status.setAttribute('data-kind', kind);
    else el.status.removeAttribute('data-kind');
  }

  function formatHour(decimalHour) {
    const h = Math.floor(decimalHour);
    const m = Math.round((decimalHour - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function formatDistance(m) {
    return m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(m)} m`;
  }

  function minutes(distanceM) {
    return Math.max(1, Math.round(distanceM / WALK_SPEED_M_PER_MIN));
  }

  // --- Carte ---
  const startLat = activeCity ? activeCity.lat : DEFAULT_LAT;
  const startLon = activeCity ? activeCity.lon : DEFAULT_LON;
  const startZoom = activeCity && activeCity.zoom ? activeCity.zoom : INITIAL_ZOOM;
  const map = L.map('map', { zoomControl: true }).setView([startLat, startLon], startZoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19
  }).addTo(map);

  const shadowLayer = new ShadowCanvasLayer();
  shadowLayer.addTo(map);
  const treeMarkersLayer = L.layerGroup().addTo(map);
  const coolMarkersLayer = L.layerGroup().addTo(map);
  const comfortLayer = new ComfortCanvasLayer(); // ajoutée à la carte à l'activation

  function makePinIcon(letter, className) {
    return L.divIcon({
      className: '',
      html: `<div class="marker-pin ${className}"><span>${letter}</span></div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 26]
    });
  }

  function makeCoolIcon(emoji) {
    return L.divIcon({
      className: '',
      html: `<div class="cool-marker">${emoji}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
  }

  // --- Soleil + ombres ---
  function recomputeSunAndShadows() {
    const decimalHour = parseFloat(el.hourSlider.value);
    // Position du soleil calculée pour la ville affichée (le centre de la
    // carte suffit : le soleil varie très peu à l'échelle d'une ville).
    const center = map.getCenter();
    const sun = Sun.getPosition(new Date(), decimalHour, center.lat, center.lng);
    state.sunPosition = sun;

    // Formulation grand public plutôt que coordonnées astronomiques brutes.
    if (!sun.isDaytime) {
      el.sunInfo.textContent = 'Soleil couché à cette heure — aucune exposition.';
    } else if (sun.elevation >= 50) {
      el.sunInfo.textContent = 'Soleil haut : les ombres sont courtes, privilégiez les rues étroites.';
    } else if (sun.elevation >= 25) {
      el.sunInfo.textContent = 'Soleil moyen : les immeubles ombragent un côté de la rue.';
    } else {
      el.sunInfo.textContent = 'Soleil bas : de grandes ombres couvrent la plupart des rues.';
    }

    const buildingShadows = state.quarterData
      ? ShadowModel.allBuildingShadows(state.quarterData.buildings, sun)
      : [];
    const treeShadows = el.toggleTrees.checked
      ? ShadowModel.allTreeShadows(state.trees, sun)
      : [];
    state.currentShadows = buildingShadows.concat(treeShadows);

    shadowLayer.setShadows(el.toggleShadows.checked ? state.currentShadows : []);

    if (state.graphData) {
      RouteGraph.computeEdgeShade(state.graphData, state.currentShadows, decimalHour);
    }
    refreshComfortLayer();
    if (state.markerA && state.markerB) {
      computeAndDrawRoutes();
    } else if (state.isLoop && state.loopStartNode && state.graphData && !Guidance.isActive()) {
      // L'ombre a bougé avec l'heure : on recompose la boucle.
      const loop = RouteGraph.computeLoop(state.graphData, state.loopStartNode, state.loopTarget);
      if (loop) {
        state.routes = { fresh: loop, balanced: loop, short: loop };
        prepareWalkCompanions(loop);
        drawRoutes();
        refreshLoopSummary();
      }
    }
  }

  // --- Carte de confort thermique (couche optionnelle) ---
  function refreshComfortLayer() {
    if (!el.toggleComfort.checked) return;
    comfortLayer.setData(state.graphData ? state.graphData.edges : [], state.sunPosition);
  }

  el.toggleComfort.addEventListener('change', () => {
    const on = el.toggleComfort.checked;
    el.comfortLegend.hidden = !on;
    if (on) {
      comfortLayer.addTo(map);
      refreshComfortLayer();
      if (!state.graphData) {
        setStatus('Calculez un trajet (ou posez A et B) pour colorer les rues du quartier.', 'ok');
      } else {
        setStatus('Touchez une rue colorée pour voir sa fiche.', 'ok');
      }
    } else {
      map.removeLayer(comfortLayer);
      closeStreetSheet();
      setStatus('', null);
    }
  });

  let debounceTimer = null;
  function scheduleRecompute() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(recomputeSunAndShadows, RECOMPUTE_DEBOUNCE_MS);
  }

  el.hourSlider.addEventListener('input', () => {
    el.hourLabel.textContent = formatHour(parseFloat(el.hourSlider.value));
    el.hourSlider.setAttribute('aria-valuetext', el.hourLabel.textContent.replace(':', 'h'));
    scheduleRecompute();
  });

  el.toggleShadows.addEventListener('change', () => {
    shadowLayer.setShadows(el.toggleShadows.checked ? state.currentShadows : []);
  });

  el.toggleTrees.addEventListener('change', async () => {
    if (el.toggleTrees.checked) {
      await loadTrees();
    } else {
      state.trees = [];
      treeMarkersLayer.clearLayers();
      recomputeSunAndShadows();
    }
  });

  async function loadTrees() {
    try {
      const trees = await TreesLoader.loadTrees(map);
      state.trees = trees;
      treeMarkersLayer.clearLayers();
      for (const t of trees) {
        L.circleMarker([t.lat, t.lon], { radius: 3, color: '#30D158', weight: 1, fillOpacity: 0.7 })
          .addTo(treeMarkersLayer);
      }
      recomputeSunAndShadows();
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Impossible de charger les arbres.', 'error');
      el.toggleTrees.checked = false;
    }
  }

  // --- Itinéraire par adresses ---
  el.routeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.loadingRoute) return;

    const startText = el.addrStart.value.trim();
    const endText = el.addrEnd.value.trim();
    if (!startText || !endText) {
      setStatus("Indiquez une adresse de départ et une adresse d'arrivée.", 'error');
      return;
    }

    el.routeBtn.disabled = true;
    state.isLoop = false;
    el.panel.classList.remove('panel--loop');
    setStatus('Recherche des adresses…', 'loading');
    try {
      // Le géocodage privilégie la ville affichée (Paris, Lyon, ailleurs…).
      const bias = { lat: map.getCenter().lat, lon: map.getCenter().lng };
      const start = await Geocoder.geocode(startText, bias);
      const end = await Geocoder.geocode(endText, bias);
      el.addrStart.value = start.label;
      el.addrEnd.value = end.label;

      clearMarkersAndRoutes();
      state.markerA = L.marker([start.lat, start.lon], { icon: makePinIcon('A', 'marker-pin--a') }).addTo(map);
      state.markerB = L.marker([end.lat, end.lon], { icon: makePinIcon('B', 'marker-pin--b') }).addTo(map);

      const bounds = L.latLngBounds([start.lat, start.lon], [end.lat, end.lon]);
      const isMobileLayout = window.innerWidth < 860;
      const panelHeight = isMobileLayout ? el.panel.getBoundingClientRect().height : 0;
      map.fitBounds(bounds, {
        paddingTopLeft: [30, 70],
        paddingBottomRight: [30, 30 + panelHeight]
      });

      await ensureDataAndRoute();
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Une erreur inattendue est survenue.', 'error');
    } finally {
      el.routeBtn.disabled = false;
    }
  });

  // --- Marqueurs A / B par simple toucher ---
  map.on('click', (e) => {
    if (state.loadingRoute) return;

    // Carte de confort active : le toucher sert à consulter la fiche d'une
    // rue, pas à poser des points (comportement explicité dans le statut).
    if (el.toggleComfort.checked && state.graphData) {
      showStreetSheetAt(e.latlng.lat, e.latlng.lng);
      return;
    }

    // Mode boucle : le toucher pose ou déplace le point de départ 🐕.
    if (state.uiMode === 'loop') {
      if (state.markerA) state.markerA.setLatLng(e.latlng);
      else state.markerA = L.marker(e.latlng, { icon: makePinIcon('🐕', 'marker-pin--a') }).addTo(map);
      el.loopStartHint.textContent = 'Départ posé sur la carte ✓';
      return;
    }

    if (state.markerA && state.markerB) clearMarkersAndRoutes();

    if (!state.markerA) {
      state.markerA = L.marker(e.latlng, { icon: makePinIcon('A', 'marker-pin--a') }).addTo(map);
      setStatus('Point A posé. Touchez la carte pour poser le point B (arrivée).', 'ok');
    } else if (!state.markerB) {
      state.markerB = L.marker(e.latlng, { icon: makePinIcon('B', 'marker-pin--b') }).addTo(map);
      ensureDataAndRoute();
    }
  });

  // --- Fiche détaillée d'une rue ---
  // Architecture extensible : chaque champ est décrit par un libellé et une
  // fonction qui renvoie un texte, ou null si la donnée est indisponible
  // (le champ est alors simplement omis — jamais d'erreur ni de « N/A »).
  const STREET_FIELDS = [
    {
      label: '🌳 Ombre estimée maintenant',
      value: (ctx) => `${Math.round(ctx.edge.shadeFraction * 100)} %` + (ctx.edge.covered ? ' (passage couvert)' : '')
    },
    {
      label: '☀️ Exposition solaire',
      value: (ctx) => {
        if (!ctx.sun || !ctx.sun.isDaytime) return 'Soleil couché à cette heure';
        const level = ctx.edge.shadeFraction >= 0.7 ? 'faible' : (ctx.edge.shadeFraction >= 0.35 ? 'modérée' : 'forte');
        return `${level} (soleil à ${Math.round(ctx.sun.elevation)}°)`;
      }
    },
    {
      label: '💧 Fontaines à moins de 100 m',
      value: (ctx) => {
        if (!ctx.coolData) return null; // open data indisponible
        const n = ctx.coolData.fountains.filter(f => Geo.haversine(f.lat, f.lon, ctx.lat, ctx.lon) <= 100).length;
        return String(n);
      }
    },
    {
      label: '❄️ Refuges à moins de 150 m',
      value: (ctx) => {
        if (!ctx.coolData) return null;
        const n = ctx.coolData.refuges.filter(r => Geo.haversine(r.lat, r.lon, ctx.lat, ctx.lon) <= 150).length;
        return String(n);
      }
    },
    {
      label: '🌿 Espaces verts à moins de 150 m',
      value: (ctx) => {
        if (!ctx.coolData) return null;
        const n = ctx.coolData.greens.filter(g => Geo.haversine(g.lat, g.lon, ctx.lat, ctx.lon) <= 150).length;
        return String(n);
      }
    },
    {
      label: '🧊 Confort estimé',
      value: (ctx) => {
        const c = Comfort.edgeComfort(ctx.edge, ctx.sun);
        const step = Comfort.PALETTE.find(p => c >= p.min);
        return step ? step.label : null;
      }
    }
    // Champs futurs (végétation fine, matériaux/albédo, bruit, qualité de
    // l'air…) : ajouter une entrée ici, branchée sur sa source de données.
  ];

  function findNearestEdge(lat, lon, maxDistM) {
    let best = null, bestDist = Infinity;
    for (const edge of state.graphData.edges) {
      const d = CoolLayer.distanceToRoute(lat, lon, [edge.a, edge.b]);
      if (d < bestDist) { bestDist = d; best = edge; }
    }
    return (best && bestDist <= maxDistM) ? best : null;
  }

  function showStreetSheetAt(lat, lon) {
    const edge = findNearestEdge(lat, lon, 25);
    if (!edge) { closeStreetSheet(); return; }

    el.streetSheetName.textContent = edge.name || 'Voie sans nom';
    const ctx = { edge, lat, lon, sun: state.sunPosition, coolData: state.coolData };
    const items = [];
    for (const field of STREET_FIELDS) {
      let v = null;
      try { v = field.value(ctx); } catch (err) { v = null; }
      if (v !== null) items.push(`<li><span>${field.label}</span><strong>${v}</strong></li>`);
    }
    el.streetSheetList.innerHTML = items.join('');
    el.streetSheet.hidden = false;
  }

  function closeStreetSheet() { el.streetSheet.hidden = true; }
  el.streetSheetClose.addEventListener('click', closeStreetSheet);

  function clearMarkersAndRoutes() {
    if (state.markerA) { map.removeLayer(state.markerA); state.markerA = null; }
    if (state.markerB) { map.removeLayer(state.markerB); state.markerB = null; }
    clearRoutes();
    coolMarkersLayer.clearLayers();
    state.routes = null;
    state.coolNearby = null;
    el.statsPanel.hidden = true;
    el.panel.classList.remove('panel--results', 'panel--loop');
    state.isLoop = false;
    state.loopStartNode = null;
    state.walkWater = null;
    state.walkAnnounce = null;
    state.walkCounts = null;
    if (el.loopStartHint) el.loopStartHint.textContent = 'Départ : votre position 📍 (ou touchez la carte).';
    stopGuidance();
  }

  function clearRoutes() {
    for (const mode of MODES) {
      if (state.routeLayers[mode]) { map.removeLayer(state.routeLayers[mode]); state.routeLayers[mode] = null; }
    }
  }

  el.resetBtn.addEventListener('click', () => {
    clearMarkersAndRoutes();
    setStatus('Trajet effacé.', 'ok');
  });

  /**
   * Garantit que les données couvrent le rectangle A-B (téléchargement
   * automatique quel que soit le zoom), puis calcule les itinéraires.
   */
  async function ensureDataAndRoute() {
    const routeBounds = L.latLngBounds(state.markerA.getLatLng(), state.markerB.getLatLng()).pad(0.35);

    if (state.loadedBounds && state.loadedBounds.contains(routeBounds)) {
      computeAndDrawRoutes();
      return;
    }

    state.loadingRoute = true;
    setStatus('Chargement des rues et bâtiments entre A et B…', 'loading');
    try {
      const bbox = {
        south: routeBounds.getSouth(), west: routeBounds.getWest(),
        north: routeBounds.getNorth(), east: routeBounds.getEast()
      };
      const data = await OverpassLoader.loadBBox(bbox);
      state.quarterData = data;
      state.graphData = RouteGraph.buildGraph(data.highways, data.nodesById);
      state.loadedBounds = routeBounds;

      // Météo du lieu du trajet : ne recharge que si l'on a changé de ville.
      const routeCenter = routeBounds.getCenter();
      Weather.ensureFor(routeCenter.lat, routeCenter.lng).then(({ reloaded }) => {
        if (reloaded) {
          updateWeatherInfo();
          refreshHeatBanner();
          if (state.routes) scheduleRecompute(); // la pluie locale peut changer les profils
        }
      });

      // Couche fraîcheur (fontaines, espaces verts, îlots) : enrichissement
      // non bloquant, chargé en parallèle du premier rendu.
      state.coolData = null;
      CoolLayer.loadCoolData(bbox).then((coolData) => {
        // Les passages couverts OSM rejoignent la catégorie unique « refuges ».
        state.coolData = CoolLayer.addCoveredRefuges(coolData, state.graphData);
        if (state.routes) refreshSelectedRoute(); // complète résumé + marqueurs
      });

      recomputeSunAndShadows();
      if (el.toggleTrees.checked) await loadTrees();
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Une erreur inattendue est survenue.', 'error');
    } finally {
      state.loadingRoute = false;
    }
  }

  // --- Calcul des trois itinéraires ---
  function computeAndDrawRoutes() {
    const g = state.graphData;
    if (!g || !state.markerA || !state.markerB) return;
    const a = state.markerA.getLatLng();
    const b = state.markerB.getLatLng();
    const pair = RouteGraph.findBestNodePair(g, a.lat, a.lng, b.lat, b.lng);
    if (!pair) {
      setStatus("Aucune rue piétonne trouvée près de ces points. Essayez de cliquer plus près d'une rue.", 'error');
      return;
    }

    state.raining = Weather.isRainingAt(parseFloat(el.hourSlider.value));

    const short = RouteGraph.dijkstra(g, pair.startId, pair.endId, 'short');
    if (!short) {
      setStatus("Aucun itinéraire trouvé entre ces deux points. Essayez des points plus proches.", 'error');
      el.statsPanel.hidden = true;
      return;
    }
    // Sous la pluie, chercher l'ombre n'a plus d'intérêt : les trois profils
    // convergent vers le trajet le plus rapide.
    const balanced = state.raining ? short : (RouteGraph.dijkstra(g, pair.startId, pair.endId, 'balanced') || short);
    const fresh = state.raining ? short : (RouteGraph.dijkstra(g, pair.startId, pair.endId, 'fresh') || short);

    state.routes = { short, balanced, fresh };
    drawRoutes();
    refreshSelectedRoute();
    el.panel.classList.add('panel--results');
    setStatus('', null);
  }

  function drawRoutes() {
    clearRoutes();
    // Mode boucle : un seul tracé, pas de comparaison de profils.
    if (state.isLoop) {
      state.routeLayers.fresh = L.polyline(state.routes.fresh.coords, {
        color: ROUTE_STYLES.fresh.color, weight: 6, opacity: 0.95
      }).addTo(map);
      const isMobileLayout = window.innerWidth < 860;
      const panelHeight = isMobileLayout ? el.panel.getBoundingClientRect().height : 0;
      map.fitBounds(state.routeLayers.fresh.getBounds(), {
        paddingTopLeft: [30, 30],
        paddingBottomRight: [30, 30 + panelHeight]
      });
      return;
    }
    // Les non-sélectionnés d'abord (fins), le sélectionné au-dessus (épais).
    const order = MODES.filter(m => m !== state.selectedMode).concat(state.selectedMode);
    for (const mode of order) {
      const route = state.routes[mode];
      const selected = (mode === state.selectedMode);
      state.routeLayers[mode] = L.polyline(route.coords, {
        color: ROUTE_STYLES[mode].color,
        weight: selected ? 6 : 4,
        opacity: selected ? 0.95 : 0.35
      }).addTo(map);
      state.routeLayers[mode].on('click', () => selectRoute(mode));
    }
  }

  /** Met à jour résumé, indice ACI, marqueurs fraîcheur et texte comparatif. */
  function refreshSelectedRoute() {
    if (state.isLoop) { refreshLoopSummary(); return; }
    const route = state.routes[state.selectedMode];
    const short = state.routes.short;

    // Sélecteur de profil
    for (const btn of el.routeOptions.querySelectorAll('.route-option')) {
      const mode = btn.dataset.mode;
      btn.setAttribute('aria-checked', String(mode === state.selectedMode));
      const r = state.routes[mode];
      const extraMin = minutes(r.distance) - minutes(short.distance);
      document.getElementById(`option-meta-${mode}`).textContent =
        `${minutes(r.distance)} min · ${Math.round(r.shadeFraction * 100)} % ombre` +
        (extraMin > 0 ? ` · +${extraMin} min` : '');
    }

    // Couche fraîcheur le long du trajet sélectionné
    coolMarkersLayer.clearLayers();
    let nearby = { fountains: [], greens: [], refuges: [] };
    if (state.coolData) {
      nearby = CoolLayer.filterAlongRoute(state.coolData, route.coords);
      const addMarkers = (items, emoji) => {
        for (const item of items) {
          L.marker([item.lat, item.lon], { icon: makeCoolIcon(emoji) })
            .bindPopup(item.label)
            .addTo(coolMarkersLayer);
        }
      };
      addMarkers(nearby.fountains, '💧');
      addMarkers(nearby.greens, '🌿');
      addMarkers(nearby.refuges, '❄️');
    }
    state.coolNearby = nearby;

    // Résumé — départ et destination lisibles (adresse saisie, sinon repère)
    const shortLabel = (v, fallback) => {
      const t = String(v || '').split(',')[0].trim();
      return t || fallback;
    };
    el.summaryFrom.textContent = shortLabel(el.addrStart.value, 'Point de départ');
    el.summaryTo.textContent = shortLabel(el.addrEnd.value, 'Destination');
    el.summaryDuration.textContent = `${minutes(route.distance)} min`;
    el.summaryDistance.textContent = formatDistance(route.distance);
    const chips = [`🌳 ${Math.round(route.shadeFraction * 100)} % à l'ombre`];
    if (nearby.fountains.length) chips.push(`💧 ${nearby.fountains.length} fontaine${nearby.fountains.length > 1 ? 's' : ''}`);
    if (nearby.greens.length) chips.push(`🌿 ${nearby.greens.length} espace${nearby.greens.length > 1 ? 's' : ''} vert${nearby.greens.length > 1 ? 's' : ''}`);
    if (nearby.refuges.length) chips.push(`❄️ ${nearby.refuges.length} refuge${nearby.refuges.length > 1 ? 's' : ''} de fraîcheur`);
    el.summaryList.innerHTML = chips.map(c => `<li>${c}</li>`).join('');

    // Indice de confort thermique (estimation — voir comfort.js)
    const hour = parseFloat(el.hourSlider.value);
    const comfortInputs = {
      shadeFraction: route.shadeFraction,
      sunElevation: state.sunPosition ? state.sunPosition.elevation : 45,
      isDaytime: state.sunPosition ? state.sunPosition.isDaytime : true,
      raining: state.raining,
      airTempC: Weather.getTemperatureAt(hour),
      humidityPct: Weather.getHumidityAt(hour),
      windKmh: Weather.getWindAt(hour),
      fountainCount: nearby.fountains.length,
      greenCount: nearby.greens.length,
      refugeCount: nearby.refuges.length
    };
    const { score, label } = Comfort.computeIndex(comfortInputs);
    el.aciValue.textContent = score;
    el.aciStars.textContent = Comfort.stars(score);

    // Synthèse mémorisée pour la bottom sheet du guidage (détails dépliables).
    state.lastSummary = {
      shadePct: Math.round(route.shadeFraction * 100),
      fountains: nearby.fountains.length,
      greens: nearby.greens.length,
      refuges: nearby.refuges.length,
      aci: score
    };

    // Température ressentie estimée (pédagogique ; masquée sans météo)
    const felt = Comfort.feltTemperature({
      airTempC: comfortInputs.airTempC,
      shadeFraction: route.shadeFraction,
      sunElevation: comfortInputs.sunElevation,
      greenCount: nearby.greens.length,
      windKmh: comfortInputs.windKmh
    });
    if (felt) {
      el.tempAir.textContent = `${felt.airC} °C`;
      el.tempRoute.textContent = `~${felt.routeC} °C`;
      el.tempGain.textContent = felt.gainC < 0
        ? `${felt.gainC} °C par rapport au plein soleil`
        : 'trajet en plein soleil';
      el.tempEstimate.hidden = false;
      state.lastSummary.feltC = felt.routeC;
    } else {
      el.tempEstimate.hidden = true; // météo indisponible : on n'invente rien
      state.lastSummary.feltC = null;
    }

    // Texte comparatif
    if (state.raining) {
      el.statExtra.textContent = 'Pluie prévue à cette heure : les trois profils convergent vers le trajet le plus rapide.';
    } else if (state.selectedMode === 'short') {
      el.statExtra.textContent = 'Trajet direct : le plus rapide, mais le plus exposé au soleil.';
    } else {
      const extraM = Math.round(route.distance - short.distance);
      const extraShade = Math.round((route.shadeFraction - short.shadeFraction) * 100);
      el.statExtra.textContent = extraM <= 0
        ? "Ce trajet n'est pas plus long que le plus rapide : aucun compromis à faire."
        : `+${extraM} m par rapport au plus rapide, pour ${extraShade} points d'ombre en plus.${label ? ' ' + label : ''}`;
    }

    el.statsPanel.hidden = false;
  }

  function selectRoute(mode) {
    if (state.isLoop) return; // la boucle n'a qu'un profil : 🐕
    if (!state.routes || !MODES.includes(mode)) return;
    state.selectedMode = mode;
    drawRoutes();
    refreshSelectedRoute();
  }

  el.routeOptions.addEventListener('click', (e) => {
    const btn = e.target.closest('.route-option');
    if (btn) selectRoute(btn.dataset.mode);
  });

  // --- Guidage : mode navigation plein écran + bottom sheet ---

  // Contrat d'interface consommé par Guidance (voir guidance.js).
  const guidanceUI = {
    setMode(mode) {
      el.guidanceManualNav.hidden = (mode !== 'manual');
    },
    setStep(step) {
      el.guidanceIcon.textContent = step.icon || '🧭';
      el.guidanceKicker.textContent = step.kicker || '';
      // Micro-animation : l'instruction ne rejoue son entrée que si elle change.
      if (el.guidanceInstruction.textContent !== step.text) {
        el.guidanceInstruction.textContent = step.text;
        el.guidanceInstruction.classList.remove('is-entering');
        void el.guidanceInstruction.offsetWidth; // relance l'animation CSS
        el.guidanceInstruction.classList.add('is-entering');
      }
      el.guidanceNextHint.textContent = step.next || '';
      el.guidanceNextHint.hidden = !step.next;
    },
    setStats(stats) {
      // Les 3 infos permanentes de la sheet : retour à HH:MM, temps
      // restant, prochaine fontaine. Jamais plus (règle produit).
      el.guidanceEta.textContent = stats.eta;
      if (typeof stats.etaMin === 'number') {
        const back = new Date(Date.now() + stats.etaMin * 60000);
        el.guidanceReturn.textContent =
          `${String(back.getHours()).padStart(2, '0')}:${String(back.getMinutes()).padStart(2, '0')}`;
      }
      el.guidanceProgressFill.style.width = `${Math.round(Math.max(0, Math.min(1, stats.progress)) * 100)}%`;
      if (typeof stats.alongM === 'number') {
        updateNextWater(stats.alongM);
        updateAnnouncements(stats.alongM);
      }
    },
    setFollowing(following) {
      el.recenterBtn.hidden = following;
    },
    showOffRoute() { el.guidanceOffroute.hidden = false; },
    hideOffRoute() { el.guidanceOffroute.hidden = true; },
    setArrived() {
      el.guidanceIcon.textContent = '🏁';
      el.guidanceKicker.textContent = '';
      el.guidanceInstruction.textContent = 'Vous êtes arrivé.';
      el.guidanceNextHint.hidden = true;
      el.guidanceOffroute.hidden = true;
    }
  };

  // --- Compagnons de balade : prochaine fontaine + annonces éphémères ---
  // state.walkWater / state.walkAnnounce sont préparés au démarrage du
  // guidage (points projetés le long du tracé, triés par position).

  function updateNextWater(alongM) {
    const list = state.walkWater || [];
    let next = null;
    for (const w of list) {
      if (w.along > alongM + 10) { next = w; break; }
    }
    el.guidanceWater.textContent = next ? `${Math.round(next.along - alongM)} m` : '—';
  }

  // Annonce un point d'intérêt à l'approche (« 🌿 Parc dans 200 m »),
  // comme Apple Maps annonce le virage suivant, puis s'efface une fois passé.
  let announceTimer = null;
  function updateAnnouncements(alongM) {
    const pois = state.walkAnnounce || [];
    let active = null;
    for (const poi of pois) {
      const distTo = poi.along - alongM;
      if (distTo > 15 && distTo <= 220) { active = poi; break; }
    }
    if (active) {
      const text = `${active.emoji} ${active.label} dans ${Math.round(active.along - alongM)} m`;
      if (el.navAnnounce.textContent !== text) el.navAnnounce.textContent = text;
      el.navAnnounce.hidden = false;
      if (announceTimer) clearTimeout(announceTimer);
      announceTimer = setTimeout(() => { el.navAnnounce.hidden = true; }, 12000);
    } else {
      el.navAnnounce.hidden = true;
    }
  }

  // Prépare les compagnons de balade pour un tracé donné.
  function prepareWalkCompanions(route) {
    const pois = (state.quarterData && state.quarterData.pois) || { water: [], benches: [], toilets: [] };
    // Parcs interdits aux chiens (dog=no) : jamais proposés comme but.
    const parks = ((state.quarterData && state.quarterData.parks) || [])
      .filter(p => p.dogStatus !== 'forbidden');
    // Points d'eau : OSM + open data municipal, fusionnés sans doublon.
    const municipal = (state.coolData && state.coolData.fountains) || [];
    const water = CoolLayer.mergeWaterPoints(pois.water, municipal);

    state.walkWater = CoolLayer.alongRoute(water, route.coords, 60);
    // Pictogramme selon le statut chien : 🐕 sans laisse, 🌿 en laisse.
    const parkStops = CoolLayer.alongRoute(parks, route.coords, 120)
      .map(x => Object.assign(x, {
        offleash: x.dogStatus === 'offleash',
        emoji: x.dogStatus === 'offleash' ? '🐕' : '🌿'
      }));
    const benchStops = CoolLayer.alongRoute(pois.benches, route.coords, 40)
      .map(x => Object.assign(x, { emoji: '🪑' }));
    state.walkAnnounce = parkStops.concat(benchStops).sort((a, b) => a.along - b.along);
    // Toilettes : à Paris, les sanisettes en service ET ouvertes à l'heure de
    // la balade ; ailleurs (ou en cas de panne open data), les toilettes OSM.
    const toiletSource = (state.openToilets && state.openToilets.available)
      ? CoolLayer.openToiletsAt(state.openToilets, parseFloat(el.hourSlider.value))
      : pois.toilets;
    state.walkCounts = {
      water: state.walkWater.length,
      parks: parkStops.length,
      offleash: parkStops.filter(p => p.offleash).length,
      benches: benchStops.length,
      toilets: CoolLayer.alongRoute(toiletSource, route.coords, 60).length
    };
  }

  // Tracé de navigation : le trajet choisi, avec les portions à l'ombre
  // pleines et les portions exposées en pointillé plus clair — lecture
  // immédiate de « où je serai au frais ». (Affichage seulement : les
  // fractions d'ombre par tronçon viennent du graphe déjà calculé.)
  let navShadeLayers = [];
  function edgeShadeByPair() {
    const key = (p, q) => `${p[0]},${p[1]}|${q[0]},${q[1]}`;
    const lookup = new Map();
    for (const edge of state.graphData.edges) {
      lookup.set(key(edge.a, edge.b), edge);
      lookup.set(key(edge.b, edge.a), edge);
    }
    return { lookup, key };
  }
  function drawNavRoute(route) {
    clearNavRoute();
    const color = ROUTE_STYLES[state.selectedMode].color;
    const { lookup, key } = edgeShadeByPair();
    // Regroupe les sommets consécutifs par état ombragé/exposé.
    const runs = [];
    let current = null;
    for (let i = 0; i < route.coords.length - 1; i++) {
      const edge = lookup.get(key(route.coords[i], route.coords[i + 1]));
      const shaded = edge ? (edge.covered || edge.shadeFraction >= 0.5) : false;
      if (!current || current.shaded !== shaded) {
        current = { shaded, coords: [route.coords[i], route.coords[i + 1]] };
        runs.push(current);
      } else {
        current.coords.push(route.coords[i + 1]);
      }
    }
    // Fond blanc léger sous le tracé pour le détacher de la carte.
    navShadeLayers.push(L.polyline(route.coords, {
      color: '#FFFFFF', weight: 10, opacity: 0.85, interactive: false
    }).addTo(map));
    for (const run of runs) {
      navShadeLayers.push(L.polyline(run.coords, {
        color,
        weight: 7,
        opacity: run.shaded ? 1 : 0.85,
        dashArray: run.shaded ? null : '2 9',
        lineCap: 'round',
        interactive: false
      }).addTo(map));
    }
  }
  function clearNavRoute() {
    for (const layer of navShadeLayers) map.removeLayer(layer);
    navShadeLayers = [];
  }

  function fillGuidanceDetails() {
    // Détails dépliables de la balade. La température ressentie n'y figure
    // plus : elle appartient à l'écran de préparation (règle produit).
    const s = state.lastSummary;
    const w = state.walkCounts || { water: 0, parks: 0, offleash: 0, benches: 0, toilets: 0 };
    const offleash = w.offleash || 0;
    const items = [];
    if (s) items.push(`<li><span>🌳 Ombre</span><strong>${s.shadePct} %</strong></li>`);
    items.push(`<li><span>💧 Points d'eau</span><strong>${w.water}</strong></li>`);
    if (offleash) items.push(`<li><span>🐕 Aires sans laisse</span><strong>${offleash}</strong></li>`);
    items.push(`<li><span>🌿 Parcs (en laisse, allées)</span><strong>${w.parks - offleash}</strong></li>`);
    items.push(`<li><span>🪑 Bancs</span><strong>${w.benches}</strong></li>`);
    items.push(`<li><span>🚻 Toilettes publiques</span><strong>${w.toilets}</strong></li>`);
    if (s) items.push(`<li><span>${Comfort.INDEX_NAME} — confort estimé</span><strong>${s.aci}/100</strong></li>`);
    el.guidanceDetailsList.innerHTML = items.join('');
  }

  function setSheetExpanded(expanded) {
    el.guidanceDetails.hidden = !expanded;
    el.guidanceExpand.setAttribute('aria-expanded', String(expanded));
    el.guidanceSheet.classList.toggle('is-expanded', expanded);
  }

  function startGuidance() {
    if (!state.routes) return;
    const route = state.routes[state.selectedMode];

    // Mode navigation : la carte devient l'élément principal.
    el.appMain.classList.add('is-guiding');
    el.panel.classList.add('panel--guidance');
    el.panelToggle.hidden = true;
    closeStreetSheet();
    heatEl.banner.hidden = true;

    // Seul le trajet suivi reste visible, ombre différenciée.
    clearRoutes();
    drawNavRoute(route);

    // Compagnons de balade : points projetés sur le tracé (fontaine
    // suivante, annonces parcs/bancs) + fontaines visibles sur la carte.
    prepareWalkCompanions(route);
    coolMarkersLayer.clearLayers();
    for (const w of state.walkWater) {
      L.marker([w.lat, w.lon], { icon: makeCoolIcon('💧') })
        .bindPopup(w.label).addTo(coolMarkersLayer);
    }

    fillGuidanceDetails();
    setSheetExpanded(false);
    el.guidanceOffroute.hidden = true;
    el.recenterBtn.hidden = true;
    el.navAnnounce.hidden = true;
    el.navBanner.hidden = false;
    el.guidanceSheet.hidden = false;

    map.setView(route.coords[0], Math.max(map.getZoom(), 17), { animate: false }); // fiabilité Safari
    Guidance.start(map, route, guidanceUI);
  }

  function stopGuidance() {
    if (!Guidance.isActive() && el.guidanceSheet.hidden) return;
    Guidance.stop();
    el.guidanceSheet.hidden = true;
    el.navBanner.hidden = true;
    el.navAnnounce.hidden = true;
    el.recenterBtn.hidden = true;
    el.appMain.classList.remove('is-guiding');
    el.panel.classList.remove('panel--guidance');
    el.panelToggle.hidden = false;
    clearNavRoute();
    if (state.routes) drawRoutes(); // retour à l'écran de préparation
  }

  async function rerouteFrom(lat, lon) {
    if (state.loadingRoute || !state.markerB) return;
    state.markerA.setLatLng([lat, lon]);
    await ensureDataAndRoute();
    if (state.routes && Guidance.isActive()) {
      const route = state.routes[state.selectedMode];
      clearRoutes();
      drawNavRoute(route);
      fillGuidanceDetails();
      el.guidanceOffroute.hidden = true;
      Guidance.start(map, route, guidanceUI);
    }
  }

  el.startGuidanceBtn.addEventListener('click', startGuidance);
  el.guidanceStop.addEventListener('click', stopGuidance);
  el.recenterBtn.addEventListener('click', () => Guidance.recenter());
  el.guidanceExpand.addEventListener('click', () => setSheetExpanded(el.guidanceDetails.hidden));
  el.offrouteBackBtn.addEventListener('click', () => Guidance.showRouteAhead());
  el.offrouteRerouteBtn.addEventListener('click', () => {
    const pos = Guidance.getLastPosition();
    if (pos) rerouteFrom(pos[0], pos[1]);
    el.guidanceOffroute.hidden = true;
  });
  el.guidancePrev.addEventListener('click', () => Guidance.manualPrev());
  el.guidanceNext.addEventListener('click', () => Guidance.manualNext());

  // ==================== V1.5 : LA BOUCLE DU CHIEN ====================
  // Besoin : « je choisis une durée, l'app me fait une boucle à l'ombre
  // depuis ma position, et me ramène au point de départ ».

  const LOOP_WALK_SPEED = RouteGraph.LOOP_DEFAULTS.walkSpeedMPerMin;

  function setUiMode(mode) {
    state.uiMode = mode;
    const loop = (mode === 'loop');
    el.modeLoop.setAttribute('aria-selected', String(loop));
    el.modeAb.setAttribute('aria-selected', String(!loop));
    el.modeLoop.classList.toggle('is-active', loop);
    el.modeAb.classList.toggle('is-active', !loop);
    el.loopForm.hidden = !loop;
    el.routeForm.hidden = loop;
    el.instructionsHint.textContent = loop
      ? "Le GPS qui vous aide à promener votre chien à l'ombre. Choisissez une durée : la boucle part de chez vous et y revient."
      : 'Indiquez un départ et une arrivée — ou touchez la carte pour placer A puis B.';
    clearMarkersAndRoutes();
    setStatus('', null);
  }
  el.modeLoop.addEventListener('click', () => setUiMode('loop'));
  el.modeAb.addEventListener('click', () => setUiMode('ab'));

  for (const chip of document.querySelectorAll('.duration-chip')) {
    chip.addEventListener('click', () => {
      state.loopDuration = parseInt(chip.dataset.min, 10);
      for (const c of document.querySelectorAll('.duration-chip')) {
        const selected = (c === chip);
        c.classList.toggle('is-selected', selected);
        c.setAttribute('aria-checked', String(selected));
      }
    });
  }

  // Départ de la boucle : marqueur posé > position GPS > centre de la carte.
  function getLoopStart() {
    return new Promise((resolve) => {
      if (state.markerA) {
        const p = state.markerA.getLatLng();
        resolve([p.lat, p.lng]);
        return;
      }
      if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve([pos.coords.latitude, pos.coords.longitude]),
          () => {
            const c = map.getCenter();
            el.loopStartHint.textContent = 'Position indisponible : départ au centre de la carte (touchez la carte pour le déplacer).';
            resolve([c.lat, c.lng]);
          },
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
        );
      } else {
        const c = map.getCenter();
        resolve([c.lat, c.lng]);
      }
    });
  }

  async function startLoopFlow() {
    if (state.loadingRoute) return;
    const targetM = state.loopDuration * LOOP_WALK_SPEED;
    el.loopGoBtn.disabled = true;
    state.loadingRoute = true;
    setStatus('Préparation de votre boucle…', 'loading');
    try {
      const start = await getLoopStart();
      if (state.markerB) { map.removeLayer(state.markerB); state.markerB = null; }
      if (state.markerA) state.markerA.setLatLng(start);
      else state.markerA = L.marker(start, { icon: makePinIcon('🐕', 'marker-pin--a') }).addTo(map);
      map.setView(start, Math.max(map.getZoom(), 15));

      // Zone de données : un carré autour du départ, dimensionné sur la
      // durée (une boucle s'enroule, elle ne file pas droit).
      const radius = Math.min(1400, Math.max(500, targetM * 0.35));
      const area = L.latLng(start[0], start[1]).toBounds(radius * 2);
      if (!(state.loadedBounds && state.loadedBounds.contains(area))) {
        const bbox = {
          south: area.getSouth(), west: area.getWest(),
          north: area.getNorth(), east: area.getEast()
        };
        const data = await OverpassLoader.loadBBox(bbox);
        state.quarterData = data;
        state.graphData = RouteGraph.buildGraph(data.highways, data.nodesById);
        state.loadedBounds = area;
        state.coolData = null;
        state.openToilets = null;
        // Balade du chien : seules les fontaines municipales servent ici
        // (fusionnées ensuite sans doublon). On ne charge donc PAS les espaces
        // verts frais ni les équipements îlots (inutiles à la boucle). En
        // parallèle, les sanisettes de Paris (toilettes vraiment ouvertes).
        Promise.all([
          CoolLayer.loadCoolData(bbox, { coolSpots: false }),
          CoolLayer.loadOpenToilets(bbox)
        ]).then(([coolData, openToilets]) => {
          state.coolData = CoolLayer.addCoveredRefuges(coolData, state.graphData);
          state.openToilets = openToilets;
          if (state.isLoop && state.routes) {
            prepareWalkCompanions(state.routes.fresh);
            refreshLoopSummary();
          }
        });
        Weather.ensureFor(start[0], start[1]).then(({ reloaded }) => {
          if (reloaded) { updateWeatherInfo(); refreshHeatBanner(); }
        });
      }

      recomputeSunAndShadows(); // ombres + taux d'ombre des rues à l'heure choisie

      const startNode = RouteGraph.findLoopStartNode(state.graphData, start[0], start[1], targetM);
      const loop = RouteGraph.computeLoop(state.graphData, startNode, targetM);
      if (!loop) {
        setStatus('Impossible de composer une boucle ici — rapprochez le départ de rues piétonnes.', 'error');
        return;
      }
      state.isLoop = true;
      state.loopStartNode = startNode;
      state.loopTarget = targetM;
      state.routes = { fresh: loop, balanced: loop, short: loop };
      state.selectedMode = 'fresh';
      prepareWalkCompanions(loop);
      drawRoutes();
      refreshLoopSummary();
      el.panel.classList.add('panel--results', 'panel--loop');
      setStatus('', null);
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Une erreur inattendue est survenue.', 'error');
    } finally {
      state.loadingRoute = false;
      el.loopGoBtn.disabled = false;
    }
  }
  el.loopGoBtn.addEventListener('click', startLoopFlow);

  /** Résumé de la boucle sur l'écran de préparation. */
  function refreshLoopSummary() {
    const loop = state.routes.fresh;
    const w = state.walkCounts || { water: 0, parks: 0, benches: 0, toilets: 0 };
    const durMin = Math.max(1, Math.round(loop.distance / LOOP_WALK_SPEED));
    const back = new Date(Date.now() + durMin * 60000);
    const backText = `${String(back.getHours()).padStart(2, '0')}:${String(back.getMinutes()).padStart(2, '0')}`;

    el.summaryFrom.textContent = 'Boucle depuis votre départ';
    el.summaryTo.textContent = `Retour au même point vers ${backText}`;
    el.summaryDuration.textContent = `${durMin} min`;
    el.summaryDistance.textContent = formatDistance(loop.distance);

    const offleash = w.offleash || 0;
    const leashedParks = w.parks - offleash;
    const chips = [`🌳 ${Math.round(loop.shadeFraction * 100)} % à l'ombre`];
    if (w.water) chips.push(`💧 ${w.water} point${w.water > 1 ? 's' : ''} d'eau`);
    if (offleash) chips.push(`🐕 ${offleash} sans laisse`);
    if (leashedParks) chips.push(`🌿 ${leashedParks} parc${leashedParks > 1 ? 's' : ''}`);
    if (w.benches) chips.push(`🪑 ${w.benches} banc${w.benches > 1 ? 's' : ''}`);
    if (w.toilets) chips.push(`🚻 ${w.toilets}`);
    el.summaryList.innerHTML = chips.map(c => `<li>${c}</li>`).join('');

    // Indice de confort + température ressentie : l'écran de préparation
    // aide à décider quand et combien de temps sortir.
    const hour = parseFloat(el.hourSlider.value);
    const comfortInputs = {
      shadeFraction: loop.shadeFraction,
      sunElevation: state.sunPosition ? state.sunPosition.elevation : 45,
      isDaytime: state.sunPosition ? state.sunPosition.isDaytime : true,
      raining: Weather.isRainingAt(hour),
      airTempC: Weather.getTemperatureAt(hour),
      humidityPct: Weather.getHumidityAt(hour),
      windKmh: Weather.getWindAt(hour),
      fountainCount: w.water,
      greenCount: w.parks
    };
    const { score } = Comfort.computeIndex(comfortInputs);
    el.aciValue.textContent = score;
    el.aciStars.textContent = Comfort.stars(score);
    state.lastSummary = { shadePct: Math.round(loop.shadeFraction * 100), aci: score };

    const felt = Comfort.feltTemperature({
      airTempC: comfortInputs.airTempC,
      shadeFraction: loop.shadeFraction,
      sunElevation: comfortInputs.sunElevation,
      greenCount: w.parks,
      windKmh: comfortInputs.windKmh
    });
    if (felt) {
      el.tempAir.textContent = `${felt.airC} °C`;
      el.tempRoute.textContent = `~${felt.routeC} °C`;
      el.tempGain.textContent = felt.gainC < 0
        ? `${felt.gainC} °C par rapport au plein soleil`
        : 'balade en plein soleil';
      el.tempEstimate.hidden = false;
    } else {
      el.tempEstimate.hidden = true;
    }

    el.statExtra.textContent = loop.reuseFraction > 0.15
      ? 'Quelques rues sont parcourues deux fois : le quartier offre peu d\'alternatives.'
      : 'Aller et retour par des rues différentes.';
    el.statsPanel.hidden = false;
  }
  el.editRouteBtn.addEventListener('click', () => el.panel.classList.remove('panel--results'));

  // --- Ma position (multi-villes : Paris, Lyon, ailleurs) ---
  const locateBtn = document.getElementById('locate-btn');

  // « à Chatou », mais « au Havre », « aux Lilas », « à La Rochelle » :
  // la préposition suit l'article du nom de commune.
  function cityPreposition(name) {
    if (/^Le /.test(name)) return 'au ' + name.slice(3);
    if (/^Les /.test(name)) return 'aux ' + name.slice(4);
    return 'à ' + name;
  }

  // Personnalise le titre du panneau et de l'onglet pour la ville détectée
  // (« Traversez Chatou par les rues les plus fraîches. ») — toute commune,
  // pas seulement les villes du registre.
  function applyCityTitle(name) {
    if (!name) return;
    const h1 = document.querySelector('.instructions__title');
    if (h1) h1.textContent = `Traversez ${name} par les rues les plus fraîches.`;
    document.title = `À l'ombre ${cityPreposition(name)} — Itinéraires piétons pour les fortes chaleurs | alombre`;
  }

  function centerOnPosition(lat, lon, announce) {
    // animate:false obligatoire : Safari (macOS/iOS) n'applique jamais la
    // vue finale d'un setView animé sur un grand déplacement + changement
    // de zoom (bug reproduit : la carte restait sur Paris). Saut immédiat.
    map.setView([lat, lon], Math.max(map.getZoom(), 15), { animate: false });
    Weather.ensureFor(lat, lon).then(({ reloaded }) => {
      if (reloaded) {
        updateWeatherInfo();
        refreshHeatBanner();
      }
    });
    applySunWindow(); // lever/coucher du lieu → plage du curseur d'heure
    recomputeSunAndShadows(); // le soleil suit la nouvelle ville
    // Nom de la commune (géocodage inverse) → titre personnalisé.
    Geocoder.reverseCity(lat, lon).then(applyCityTitle);
    if (announce) {
      setStatus('Carte centrée sur votre position. Entrez vos adresses ou touchez la carte.', 'ok');
    }
  }

  // Point utilisateur très visible à la position localisée.
  function showLocateDot(lat, lon) {
    if (!state.locateMarker) {
      const icon = L.divIcon({
        className: '',
        html: '<div class="nav-dot"><div class="nav-dot__core"></div></div>',
        iconSize: [46, 46],
        iconAnchor: [23, 23]
      });
      state.locateMarker = L.marker([lat, lon], { icon, interactive: false, zIndexOffset: 900 }).addTo(map);
    } else {
      state.locateMarker.setLatLng([lat, lon]);
    }
  }

  // Messages précis selon l'erreur du navigateur — jamais d'échec silencieux.
  function geolocErrorMessage(err) {
    if (!err || typeof err.code !== 'number') {
      return 'Localisation impossible sur ce navigateur. Touchez la carte pour poser votre départ.';
    }
    if (err.code === 1) { // PERMISSION_DENIED
      return 'Localisation refusée pour alombre.net. Autorisez-la dans les réglages du navigateur (Safari : AA dans la barre d\'adresse → Réglages du site web), puis réessayez.';
    }
    if (err.code === 2) { // POSITION_UNAVAILABLE
      return 'Position introuvable pour le moment (signal faible ?). Réessayez à l\'extérieur ou près d\'une fenêtre — ou touchez la carte pour poser votre départ.';
    }
    return 'La localisation met trop de temps à répondre. Réessayez — ou touchez la carte pour poser votre départ.'; // TIMEOUT
  }

  locateBtn.addEventListener('click', () => {
    if (!('geolocation' in navigator)) {
      setStatus('La géolocalisation n\'est pas disponible sur cet appareil. Touchez la carte pour poser votre départ.', 'error');
      return;
    }
    locateBtn.classList.add('is-searching');
    setStatus('Recherche de votre position…', 'loading');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        locateBtn.classList.remove('is-searching');
        centerOnPosition(lat, lon, true);
        showLocateDot(lat, lon);
        // Cette position devient le point de départ de la balade.
        if (state.markerA) state.markerA.setLatLng([lat, lon]);
        else state.markerA = L.marker([lat, lon], { icon: makePinIcon('🐕', 'marker-pin--a') }).addTo(map);
        if (el.loopStartHint) el.loopStartHint.textContent = 'Départ : votre position ✓';
      },
      (err) => {
        console.warn('[geo] échec localisation — code', err && err.code, '—', err && err.message);
        locateBtn.classList.remove('is-searching');
        setPanelCollapsed(false); // le message doit être VISIBLE, feuille dépliée
        setStatus(geolocErrorMessage(err), 'error');
      },
      // Safari (macOS/iOS) dépasse souvent 10 s pour un premier point précis :
      // 25 s laisse sa chance au GPS, le spinner montre que ça travaille.
      { enableHighAccuracy: true, timeout: 25000, maximumAge: 30000 }
    );
  });

  // Au démarrage : si la permission est déjà accordée, on centre sans rien
  // demander (jamais de pop-up de permission imposée à l'ouverture).
  // Une ville explicite (page locale ou ?ville=) reste prioritaire sur le GPS.
  if (!activeCity && navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then((status) => {
      if (status.state === 'granted') {
        navigator.geolocation.getCurrentPosition(
          (pos) => centerOnPosition(pos.coords.latitude, pos.coords.longitude, false),
          () => { /* silencieux : la vue par défaut reste Paris */ },
          { timeout: 8000, maximumAge: 300000 }
        );
      }
    }).catch(() => { /* navigateur sans Permissions API : rien à faire */ });
  }

  // --- Panneau rétractable (mobile) : bouton, tap sur la poignée, glissement ---
  const grabberZone = document.getElementById('panel-grabber-zone');

  function setPanelCollapsed(collapsed) {
    el.panel.classList.toggle('is-collapsed', collapsed);
    el.panelToggle.setAttribute('aria-expanded', String(!collapsed));
    grabberZone.setAttribute('aria-expanded', String(!collapsed));
    setTimeout(() => map.invalidateSize(), 380);
  }
  function togglePanel() { setPanelCollapsed(!el.panel.classList.contains('is-collapsed')); }

  el.panelToggle.addEventListener('click', togglePanel);
  grabberZone.addEventListener('click', () => {
    // Un vrai glissement déclenche aussi un « click » : on l'ignore pour ne
    // pas annuler la bascule que le geste vient de faire.
    if (drag.suppressClick) { drag.suppressClick = false; return; }
    togglePanel();
  });

  // Glissement au doigt sur la poignée : la feuille suit puis se cale
  // (comportement iOS attendu d'une bottom sheet). UI uniquement.
  const drag = { startY: null, delta: 0, fromCollapsed: false, suppressClick: false };
  grabberZone.addEventListener('touchstart', (e) => {
    drag.startY = e.touches[0].clientY;
    drag.delta = 0;
    drag.fromCollapsed = el.panel.classList.contains('is-collapsed');
    el.panel.classList.add('is-dragging');
  }, { passive: true });

  grabberZone.addEventListener('touchmove', (e) => {
    if (drag.startY === null) return;
    drag.delta = e.touches[0].clientY - drag.startY;
    if (drag.fromCollapsed) {
      // repliée : on ne suit que le geste vers le haut
      const up = Math.min(0, drag.delta);
      el.panel.style.transform = `translateY(calc(100% - 52px + ${up}px))`;
    } else {
      // dépliée : on ne suit que le geste vers le bas
      const down = Math.max(0, drag.delta);
      el.panel.style.transform = `translateY(${down}px)`;
    }
  }, { passive: true });

  grabberZone.addEventListener('touchend', () => {
    if (drag.startY === null) return;
    el.panel.classList.remove('is-dragging');
    el.panel.style.transform = ''; // la classe reprend la main, avec transition
    const SWIPE_THRESHOLD_PX = 45;
    drag.suppressClick = Math.abs(drag.delta) > 10;
    if (drag.fromCollapsed && drag.delta < -SWIPE_THRESHOLD_PX) setPanelCollapsed(false);
    else if (!drag.fromCollapsed && drag.delta > SWIPE_THRESHOLD_PX) setPanelCollapsed(true);
    drag.startY = null;
  });

  // --- Initialisation ---
  // --- Curseur calé sur les heures du soleil (lever → coucher) ---
  // Après le coucher (ou avant le lever), la carte d'ombres n'a plus de sens :
  // la plage utile du curseur suit le soleil du lieu affiché, jour par jour.
  function sunWindow(lat, lon) {
    const date = new Date();
    const MIN_ELEV = 2; // degrés — en dessous : nuit ou soleil rasant inexploitable
    let sunrise = null, sunset = null;
    for (let h = 0; h <= 24; h += 1 / 12) { // pas de 5 minutes
      if (Sun.getPosition(date, h, lat, lon).elevation > MIN_ELEV) {
        if (sunrise === null) sunrise = h;
        sunset = h;
      }
    }
    if (sunrise === null || sunset - sunrise < 4) return { min: 6, max: 22 }; // secours
    return { min: Math.ceil(sunrise * 4) / 4, max: Math.floor(sunset * 4) / 4 };
  }

  function tickText(decimalHour) {
    return formatHour(decimalHour).replace(':00', 'h').replace(':', 'h');
  }

  function applySunWindow() {
    const c = map.getCenter();
    const w = sunWindow(c.lat, c.lng);
    el.hourSlider.min = String(w.min);
    el.hourSlider.max = String(w.max);
    const v = Math.min(w.max, Math.max(w.min, parseFloat(el.hourSlider.value)));
    el.hourSlider.value = String(v);
    el.hourLabel.textContent = formatHour(v);
    el.hourSlider.setAttribute('aria-label',
      `Heure de la journée, du lever au coucher du soleil (${tickText(w.min)} à ${tickText(w.max)})`);
    el.hourSlider.setAttribute('aria-valuetext', formatHour(v).replace(':', 'h'));
    const ticks = document.querySelector('.slider__ticks');
    if (ticks) {
      const mid = Math.round(((w.min + w.max) / 2) * 4) / 4;
      ticks.innerHTML = `<span>${tickText(w.min)}</span><span>${tickText(mid)}</span><span>${tickText(w.max)}</span>`;
    }
  }

  applySunWindow();
  (function initHourToNow() {
    const now = new Date();
    const decimal = now.getHours() + now.getMinutes() / 60;
    const lo = parseFloat(el.hourSlider.min);
    const hi = parseFloat(el.hourSlider.max);
    const clamped = Math.min(hi, Math.max(lo, Math.round(decimal * 4) / 4));
    el.hourSlider.value = String(clamped);
    el.hourSlider.setAttribute('aria-valuetext', formatHour(clamped).replace(':', 'h'));
  })();
  el.hourLabel.textContent = formatHour(parseFloat(el.hourSlider.value));
  setUiMode('loop'); // la balade du chien est le cas d'usage n°1
  // Nom (provisoire) de l'indice : défini une seule fois, dans comfort.js.
  el.aciName.textContent = `${Comfort.INDEX_NAME} · confort estimé`;
  el.aciName.title = `${Comfort.INDEX_FULL_NAME} — estimation du confort thermique, pas une mesure exacte`;

  // Ville arrivée par ?ville=slug : les pages locales /lyon/… ont déjà leurs
  // textes générés ; ici on personnalise à la volée titre et H1 du panneau.
  if (activeCity && activeCity.dynamic) {
    document.title = `À l'ombre ${activeCity.prep} — Itinéraires piétons pour les fortes chaleurs | alombre`;
    const h1 = document.querySelector('.instructions__title');
    if (h1) h1.textContent = `Traversez ${activeCity.name} par les rues les plus fraîches.`;
  }
  recomputeSunAndShadows();

  window.addEventListener('load', () => map.invalidateSize());
  window.addEventListener('resize', () => map.invalidateSize());

  function updateWeatherInfo() {
    if (!Weather.hasData()) return;
    const hour = parseFloat(el.hourSlider.value);
    if (Weather.isRainingAt(hour)) {
      el.weatherInfo.textContent = `☔ Pluie prévue vers ${formatHour(hour)} : le trajet frais sera le plus rapide.`;
      el.weatherInfo.setAttribute('data-kind', 'rain');
    } else {
      el.weatherInfo.textContent = `☀️ Pas de pluie prévue vers ${formatHour(hour)} : on cherche l'ombre.`;
      el.weatherInfo.removeAttribute('data-kind');
    }
  }
  Weather.load(startLat, startLon).then(({ ok }) => {
    if (!ok) {
      el.weatherInfo.textContent = "Météo indisponible : recherche d'ombre activée par défaut.";
      return;
    }
    updateWeatherInfo();
    refreshHeatBanner();
    if (state.markerA && state.markerB) scheduleRecompute();
  });
  el.hourSlider.addEventListener('input', updateWeatherInfo);

  // --- Alerte vague de chaleur ---
  const HEAT_THRESHOLD_C = 32;
  const heatEl = {
    banner: document.getElementById('heat-banner'),
    text: document.getElementById('heat-banner-text'),
    notifyBtn: document.getElementById('heat-notify-btn'),
    closeBtn: document.getElementById('heat-close-btn')
  };

  function refreshHeatBanner() {
    const tomorrowMax = Weather.getTomorrowMax();
    const todayMax = Weather.getTodayMax();
    const today = (todayMax === null) ? -99 : todayMax;
    const tomorrow = (tomorrowMax === null) ? -99 : tomorrowMax;
    const hot = Math.max(today, tomorrow);
    if (hot < HEAT_THRESHOLD_C) return;

    const when = today >= tomorrow ? "aujourd'hui" : 'demain';
    heatEl.text.textContent = `🥵 ${Math.round(hot)} °C prévus ${when} — pensez à vos trajets à l'ombre.`;
    heatEl.banner.hidden = false;

    // Bouton « Me prévenir » : notification à l'ouverture de l'app les jours
    // de forte chaleur (pas de vrai push sans serveur — v1 honnête).
    if ('Notification' in window && Notification.permission === 'default') {
      heatEl.notifyBtn.hidden = false;
    } else if ('Notification' in window && Notification.permission === 'granted'
               && localStorage.getItem('alombre-heat-notify') === 'on') {
      showHeatNotification(hot, when);
    }
  }

  function showHeatNotification(tempC, when) {
    const title = 'À l\'Ombre — alerte chaleur';
    const body = `${Math.round(tempC)} °C prévus ${when}. Préparez vos trajets à l'ombre.`;
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready
        .then(reg => reg.showNotification(title, { body, icon: 'icons/icon-192.png', tag: 'alombre-heat' }))
        .catch(() => { try { new Notification(title, { body }); } catch (e) { /* silencieux */ } });
    }
  }

  heatEl.notifyBtn.addEventListener('click', async () => {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      localStorage.setItem('alombre-heat-notify', 'on');
      heatEl.notifyBtn.hidden = true;
      setStatus('Alerte chaleur activée : vous serez prévenu à l\'ouverture de l\'app.', 'ok');
    } else {
      heatEl.notifyBtn.hidden = true;
    }
  });
  heatEl.closeBtn.addEventListener('click', () => { heatEl.banner.hidden = true; });

  // Poignée de diagnostic (console navigateur).
  window._alombre = { map, state, Weather, Guidance, CoolLayer, selectRoute, refreshHeatBanner, centerOnPosition };

  // --- Service worker (PWA) ---
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      // Chemin absolu : l'app est aussi servie depuis les pages villes (/lyon/…).
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service worker non enregistré :', err);
      });
    });
  }
})();
