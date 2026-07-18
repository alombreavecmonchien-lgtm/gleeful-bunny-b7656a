/*
 * Guidance.js — guidage pas-à-pas le long de l'itinéraire calculé.
 *
 * 1. Génère des instructions de virage à partir de la géométrie du trajet
 *    (angles entre segments successifs) et des noms de rues OSM.
 * 2. Suit la position GPS (watchPosition), accroche la position au tracé,
 *    fait avancer les instructions, suit l'utilisateur sur la carte
 *    (recentrage fluide, orientation du point bleu) et signale calmement
 *    un écart au parcours — sans jamais afficher d'erreur.
 * 3. Sans GPS (refusé ou indisponible), bascule en mode manuel : on
 *    feuillette les instructions avec des boutons ‹ ›.
 */
const Guidance = (function () {
  const WALK_SPEED_M_PER_MIN = 75;   // ~4,5 km/h
  const OFF_ROUTE_DISTANCE_M = 35;   // au-delà : on considère qu'on s'écarte
  const OFF_ROUTE_FIX_COUNT = 3;     // nb de positions consécutives écartées avant d'en parler
  const BACK_ON_ROUTE_M = 22;        // en dessous : on est revenu sur le parcours
  const ARRIVAL_DISTANCE_M = 15;
  const DEG2RAD = Math.PI / 180;

  // --- Cadrage « navigation » (point 1 de la V2, sans rotation ni 3D) ---
  // On ne centre pas sur l'utilisateur : on décale la vue vers l'avant pour
  // qu'il soit dans le tiers bas et que le trajet à venir remplisse l'écran.
  const LOOKAHEAD_VIEWPORT_FRAC = 0.20; // décalage vers l'avant, en fraction de hauteur d'écran
  const HEADING_SMOOTH_ALPHA = 0.25;    // lissage du cap (0 = figé, 1 = brut)
  const MIN_MOVE_M_FOR_HEADING = 4;     // en dessous : on garde le dernier cap fiable (chien qui renifle)

  // --- Génération des instructions ---

  function bearing(a, b) {
    const dLon = (b[1] - a[1]) * Math.cos(a[0] * DEG2RAD);
    const dLat = b[0] - a[0];
    return (Math.atan2(dLon, dLat) / DEG2RAD + 360) % 360;
  }

  function cardinal(deg) {
    const dirs = ['le nord', 'le nord-est', "l'est", 'le sud-est', 'le sud', 'le sud-ouest', "l'ouest", 'le nord-ouest'];
    return dirs[Math.round(deg / 45) % 8];
  }

  function normalizeAngle(deg) {
    let d = deg % 360;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }

  /**
   * Construit la liste d'instructions.
   * @param {Array<[number,number]>} coords - sommets du trajet
   * @param {Array<string|null>} segmentNames - nom de rue de chaque segment
   * @returns {Array<{dist:number, latlng:[number,number], text:string, icon:string}>}
   */
  function buildInstructions(coords, segmentNames) {
    if (!coords || coords.length < 2) return [];

    const cum = [0];
    for (let i = 1; i < coords.length; i++) {
      cum.push(cum[i - 1] + Geo.haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
    }
    const total = cum[cum.length - 1];

    const nameOf = (i) => (segmentNames && segmentNames[i]) || null;
    const onStreet = (name) => name ? ` sur ${name}` : '';

    const steps = [];
    const startName = nameOf(0);
    steps.push({
      dist: 0,
      latlng: coords[0],
      text: `Partez vers ${cardinal(bearing(coords[0], coords[1]))}${onStreet(startName)}.`,
      icon: '🚶'
    });

    let lastInstructionDist = 0;
    let lastName = startName;

    for (let i = 1; i < coords.length - 1; i++) {
      const bIn = bearing(coords[i - 1], coords[i]);
      const bOut = bearing(coords[i], coords[i + 1]);
      const turn = normalizeAngle(bOut - bIn);
      const abs = Math.abs(turn);
      const name = nameOf(i);
      const sinceLast = cum[i] - lastInstructionDist;

      let text = null, icon = null;
      if (abs >= 160) {
        text = `Faites demi-tour${onStreet(name)}.`;
        icon = '↩';
      } else if (abs >= 60) {
        text = turn > 0 ? `Tournez à droite${onStreet(name)}.` : `Tournez à gauche${onStreet(name)}.`;
        icon = turn > 0 ? '➡' : '⬅';
      } else if (abs >= 25 && sinceLast > 12) {
        text = turn > 0 ? `Serrez à droite${onStreet(name)}.` : `Serrez à gauche${onStreet(name)}.`;
        icon = turn > 0 ? '↗' : '↖';
      } else if (name && name !== lastName && sinceLast > 30) {
        text = `Continuez sur ${name}.`;
        icon = '⬆';
      }

      if (text) {
        steps.push({ dist: cum[i], latlng: coords[i], text, icon });
        lastInstructionDist = cum[i];
      }
      if (name) lastName = name;
    }

    steps.push({
      dist: total,
      latlng: coords[coords.length - 1],
      text: 'Vous êtes arrivé.',
      icon: '🏁'
    });

    return steps;
  }

  // --- Accrochage de la position au tracé ---

  function snapToRoute(lat, lon, coords, cum) {
    let best = { along: 0, offset: Infinity, point: coords[0] };
    const cosLat = Math.cos(lat * DEG2RAD);
    const toXY = (p) => [(p[1] - lon) * 111320 * cosLat, (p[0] - lat) * 111320];
    for (let i = 0; i < coords.length - 1; i++) {
      const [ax, ay] = toXY(coords[i]);
      const [bx, by] = toXY(coords[i + 1]);
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? (-(ax * dx + ay * dy)) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * dx, py = ay + t * dy;
      const offset = Math.sqrt(px * px + py * py);
      if (offset < best.offset) {
        const segLen = cum[i + 1] - cum[i];
        best = {
          along: cum[i] + t * segLen,
          offset,
          point: [
            coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
            coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t
          ]
        };
      }
    }
    return best;
  }

  // --- Contrôleur ---

  const ctx = {
    active: false,
    mode: null,          // 'gps' | 'manual'
    map: null,
    coords: null,
    cum: null,
    total: 0,
    steps: [],
    manualIndex: 0,
    watchId: null,
    userMarker: null,
    accuracyCircle: null,
    offRouteCount: 0,
    offRouteShown: false,
    arrived: false,
    follow: true,        // la carte suit la position
    lastPos: null,       // [lat, lon]
    lastSnapPoint: null, // position accrochée au tracé
    headingDeg: null,    // cap lissé (degrés), null tant qu'aucun déplacement fiable
    headingAnchor: null, // dernière position ayant servi à mettre à jour le cap
    ui: null
  };

  function cumulativeDistances(coords) {
    const cum = [0];
    for (let i = 1; i < coords.length; i++) {
      cum.push(cum[i - 1] + Geo.haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
    }
    return cum;
  }

  function formatDistance(m) {
    return m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(m)} m`;
  }
  function formatEta(m) {
    return `${Math.max(1, Math.round(m / WALK_SPEED_M_PER_MIN))} min`;
  }

  /**
   * Démarre le guidage.
   * @param {L.Map} map
   * @param {{coords:Array, segmentNames:Array}} route
   * @param {object} ui - contrat d'interface :
   *   setMode(mode), setStep({icon, kicker, text, next}),
   *   setStats({remaining, eta, progress}), showOffRoute(), hideOffRoute(),
   *   setArrived(), setFollowing(bool)
   */
  function start(map, route, ui) {
    stop();
    ctx.active = true;
    ctx.map = map;
    ctx.coords = route.coords;
    ctx.cum = cumulativeDistances(route.coords);
    ctx.total = ctx.cum[ctx.cum.length - 1];
    ctx.steps = buildInstructions(route.coords, route.segmentNames);
    ctx.manualIndex = 0;
    ctx.offRouteCount = 0;
    ctx.offRouteShown = false;
    ctx.arrived = false;
    ctx.follow = true;
    ctx.lastPos = null;
    ctx.headingDeg = null;
    ctx.headingAnchor = null;
    ctx.ui = ui;

    // Si l'utilisateur déplace la carte à la main, on cesse de la recentrer
    // (le bouton « Recentrer » réactive le suivi).
    map.on('dragstart', onUserDrag);

    ui.setStats({
      remaining: formatDistance(ctx.total),
      eta: formatEta(ctx.total),
      etaMin: Math.max(1, Math.round(ctx.total / WALK_SPEED_M_PER_MIN)),
      progress: 0,
      alongM: 0
    });

    if ('geolocation' in navigator) {
      ctx.mode = 'gps';
      ui.setMode('gps');
      ui.setStep({ icon: '🛰', kicker: '', text: 'Recherche de votre position…', next: null });
      ctx.watchId = navigator.geolocation.watchPosition(
        (pos) => handlePosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy),
        () => switchToManual(),
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
      );
    } else {
      switchToManual();
    }
  }

  function onUserDrag() {
    if (!ctx.active || ctx.mode !== 'gps') return;
    ctx.follow = false;
    if (ctx.ui) ctx.ui.setFollowing(false);
  }

  /** Recentre la carte sur la position (ou l'étape courante) et réactive le suivi. */
  function recenter() {
    if (!ctx.active) return;
    ctx.follow = true;
    if (ctx.ui) ctx.ui.setFollowing(true);
    if (ctx.mode === 'gps' && ctx.lastPos) {
      ctx.map.flyTo(ctx.lastPos, Math.max(ctx.map.getZoom(), 17), { duration: 0.6 });
    } else if (ctx.mode === 'manual') {
      ctx.map.flyTo(ctx.steps[ctx.manualIndex].latlng, Math.max(ctx.map.getZoom(), 16), { duration: 0.6 });
    }
  }

  /** Recentre sur le point du parcours le plus proche (« Retour au parcours »). */
  function showRouteAhead() {
    if (!ctx.active || !ctx.lastSnapPoint) { recenter(); return; }
    ctx.follow = true;
    if (ctx.ui) ctx.ui.setFollowing(true);
    ctx.map.flyTo(ctx.lastSnapPoint, Math.max(ctx.map.getZoom(), 17), { duration: 0.6 });
    if (ctx.ui) ctx.ui.hideOffRoute();
    ctx.offRouteShown = false;
    ctx.offRouteCount = 0;
  }

  function switchToManual() {
    if (!ctx.active) return;
    if (ctx.watchId !== null) {
      navigator.geolocation.clearWatch(ctx.watchId);
      ctx.watchId = null;
    }
    ctx.mode = 'manual';
    ctx.ui.setMode('manual');
    showManualStep(0);
  }

  function followingStepText(index) {
    const next = ctx.steps[index];
    if (!next) return null;
    // « Puis tournez à gauche… » : texte de liaison, en minuscule.
    return 'Puis ' + next.text.charAt(0).toLowerCase() + next.text.slice(1);
  }

  function showManualStep(index) {
    ctx.manualIndex = Math.max(0, Math.min(ctx.steps.length - 1, index));
    const step = ctx.steps[ctx.manualIndex];
    ctx.ui.setStep({
      icon: step.icon,
      kicker: `Étape ${ctx.manualIndex + 1} sur ${ctx.steps.length}`,
      text: step.text,
      next: followingStepText(ctx.manualIndex + 1)
    });
    const remaining = ctx.total - step.dist;
    ctx.ui.setStats({
      remaining: formatDistance(remaining),
      eta: formatEta(remaining),
      etaMin: Math.max(1, Math.round(remaining / WALK_SPEED_M_PER_MIN)),
      progress: ctx.total > 0 ? step.dist / ctx.total : 0,
      alongM: step.dist
    });
    if (ctx.follow) ctx.map.panTo(step.latlng, { animate: true, duration: 0.5 });
  }

  function manualNext() { if (ctx.mode === 'manual') showManualStep(ctx.manualIndex + 1); }
  function manualPrev() { if (ctx.mode === 'manual') showManualStep(ctx.manualIndex - 1); }

  // Point bleu orienté : gros disque bleu + cône de direction, en divIcon
  // pour pouvoir le styler et l'animer en CSS.
  function ensureUserMarker(lat, lon, accuracy) {
    if (!ctx.userMarker) {
      const icon = L.divIcon({
        className: '',
        html: '<div class="nav-dot"><div class="nav-dot__heading" hidden></div><div class="nav-dot__core"></div></div>',
        iconSize: [46, 46],
        iconAnchor: [23, 23]
      });
      ctx.userMarker = L.marker([lat, lon], { icon, interactive: false, zIndexOffset: 1000 }).addTo(ctx.map);
      ctx.accuracyCircle = L.circle([lat, lon], {
        radius: accuracy || 20, color: '#4A90D2', weight: 1, fillColor: '#4A90D2', fillOpacity: 0.07, interactive: false
      }).addTo(ctx.map);
    } else {
      ctx.userMarker.setLatLng([lat, lon]);
      ctx.accuracyCircle.setLatLng([lat, lon]).setRadius(accuracy || 20);
    }
  }

  // Lissage circulaire d'un angle (gère le passage 359°↔0°).
  function smoothAngle(prev, next, alpha) {
    if (prev == null) return next;
    const diff = ((next - prev + 540) % 360) - 180; // écart signé le plus court
    return (prev + alpha * diff + 360) % 360;
  }

  // Met à jour le cap SEULEMENT si l'on s'est assez déplacé depuis le dernier
  // point de référence — sinon on garde le dernier cap fiable (l'utilisateur
  // s'arrête, le chien renifle : la vue ne doit pas tourner). Retourne true si
  // le cap a été rafraîchi.
  function updateHeading(lat, lon) {
    const anchor = ctx.headingAnchor || ctx.lastPos;
    if (!anchor) { ctx.headingAnchor = [lat, lon]; return false; }
    const moved = Geo.haversine(anchor[0], anchor[1], lat, lon);
    if (moved < MIN_MOVE_M_FOR_HEADING) return false;
    const raw = bearing(anchor, [lat, lon]);
    ctx.headingDeg = smoothAngle(ctx.headingDeg, raw, HEADING_SMOOTH_ALPHA);
    ctx.headingAnchor = [lat, lon];
    const markerEl = ctx.userMarker && ctx.userMarker.getElement();
    if (markerEl) {
      const cone = markerEl.querySelector('.nav-dot__heading');
      if (cone) {
        cone.hidden = false;
        cone.style.transform = `rotate(${Math.round(ctx.headingDeg)}deg)`;
      }
    }
    return true;
  }

  // Cadrage « trajet devant soi » : on vise un point décalé vers l'avant selon
  // le cap lissé, de sorte que l'utilisateur reste dans le tiers bas de l'écran
  // et que la suite du parcours occupe le haut. La carte ne tourne pas (2D).
  // Sans cap fiable encore, on se contente de centrer sur l'utilisateur.
  function followLookAhead(lat, lon) {
    if (ctx.headingDeg == null) {
      ctx.map.panTo([lat, lon], { animate: true, duration: 0.5 });
      return;
    }
    const size = ctx.map.getSize();
    const offsetPx = LOOKAHEAD_VIEWPORT_FRAC * size.y;
    const rad = ctx.headingDeg * DEG2RAD;
    const dx = Math.sin(rad) * offsetPx;   // est = +x
    const dy = -Math.cos(rad) * offsetPx;  // nord = haut = -y
    const p = ctx.map.latLngToContainerPoint([lat, lon]);
    const target = ctx.map.containerPointToLatLng(L.point(p.x + dx, p.y + dy));
    ctx.map.panTo(target, { animate: true, duration: 0.5 });
  }

  function handlePosition(lat, lon, accuracy) {
    if (!ctx.active || ctx.arrived) return;

    ensureUserMarker(lat, lon, accuracy);
    updateHeading(lat, lon);
    ctx.lastPos = [lat, lon];

    const snap = snapToRoute(lat, lon, ctx.coords, ctx.cum);
    ctx.lastSnapPoint = snap.point;
    const remaining = ctx.total - snap.along;

    // Arrivée ?
    if (remaining <= ARRIVAL_DISTANCE_M) {
      ctx.arrived = true;
      ctx.ui.setArrived();
      ctx.ui.setStats({ remaining: '0 m', eta: '0 min', etaMin: 0, progress: 1, alongM: ctx.total });
      return;
    }

    // Écart au parcours — message calme, jamais d'erreur.
    if (snap.offset > OFF_ROUTE_DISTANCE_M) {
      ctx.offRouteCount++;
      if (ctx.offRouteCount >= OFF_ROUTE_FIX_COUNT && !ctx.offRouteShown) {
        ctx.offRouteShown = true;
        ctx.ui.showOffRoute();
      }
    } else if (snap.offset < BACK_ON_ROUTE_M) {
      ctx.offRouteCount = 0;
      if (ctx.offRouteShown) {
        ctx.offRouteShown = false;
        ctx.ui.hideOffRoute();
      }
    }

    // Prochaine instruction devant soi.
    let next = ctx.steps[ctx.steps.length - 1];
    let nextIndex = ctx.steps.length - 1;
    for (let i = 0; i < ctx.steps.length; i++) {
      if (ctx.steps[i].dist > snap.along + 8) { next = ctx.steps[i]; nextIndex = i; break; }
    }
    const toNext = Math.max(0, next.dist - snap.along);
    ctx.ui.setStep({
      icon: next.icon,
      kicker: toNext > 15 ? `Dans ${formatDistance(toNext)}` : 'Maintenant',
      text: next.text,
      next: followingStepText(nextIndex + 1)
    });
    ctx.ui.setStats({
      remaining: formatDistance(remaining),
      eta: formatEta(remaining),
      etaMin: Math.max(1, Math.round(remaining / WALK_SPEED_M_PER_MIN)),
      progress: ctx.total > 0 ? snap.along / ctx.total : 0,
      alongM: snap.along
    });

    if (ctx.follow) {
      followLookAhead(lat, lon);
    }
  }

  function stop() {
    if (ctx.watchId !== null) {
      navigator.geolocation.clearWatch(ctx.watchId);
      ctx.watchId = null;
    }
    if (ctx.map) ctx.map.off('dragstart', onUserDrag);
    if (ctx.userMarker) { ctx.map.removeLayer(ctx.userMarker); ctx.userMarker = null; }
    if (ctx.accuracyCircle) { ctx.map.removeLayer(ctx.accuracyCircle); ctx.accuracyCircle = null; }
    ctx.active = false;
    ctx.arrived = false;
    ctx.mode = null;
    ctx.lastPos = null;
    ctx.lastSnapPoint = null;
  }

  function isActive() { return ctx.active; }
  function getMode() { return ctx.mode; }
  function getLastPosition() { return ctx.lastPos; }

  // Injection de position pour le diagnostic (console) : simule un relevé GPS.
  function _sim(lat, lon, accuracy) {
    if (ctx.mode !== 'gps') { ctx.mode = 'gps'; if (ctx.ui) ctx.ui.setMode('gps'); }
    handlePosition(lat, lon, accuracy || 10);
  }

  return {
    start, stop, isActive, getMode, getLastPosition,
    recenter, showRouteAhead, manualNext, manualPrev,
    buildInstructions, _sim
  };
})();
