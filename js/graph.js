/*
 * Graph.js — construit le graphe piéton à partir des voies OSM, calcule le
 * taux d'ombre de chaque tronçon par échantillonnage, et calcule les
 * itinéraires le plus court / le plus frais avec un Dijkstra à tas binaire.
 */
const RouteGraph = (function () {
  const SAMPLE_STEP_M = 8;
  // Pondérations solaires par profil : longueur × (1 + pénalité × part ensoleillée).
  // 'short' = 0 (le plus rapide), 'balanced' = compromis, 'fresh' = priorité à l'ombre.
  const SUN_PENALTIES = { short: 0, balanced: 1.2, fresh: 3.5 };

  // Tas binaire minimal pour Dijkstra.
  class MinHeap {
    constructor() { this.items = []; }
    get size() { return this.items.length; }
    push(item) {
      const a = this.items;
      a.push(item);
      let i = a.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (a[parent].dist <= a[i].dist) break;
        [a[parent], a[i]] = [a[i], a[parent]];
        i = parent;
      }
    }
    pop() {
      const a = this.items;
      const top = a[0];
      const last = a.pop();
      if (a.length) {
        a[0] = last;
        let i = 0;
        const n = a.length;
        while (true) {
          const l = 2 * i + 1, r = 2 * i + 2;
          let smallest = i;
          if (l < n && a[l].dist < a[smallest].dist) smallest = l;
          if (r < n && a[r].dist < a[smallest].dist) smallest = r;
          if (smallest === i) break;
          [a[smallest], a[i]] = [a[i], a[smallest]];
          i = smallest;
        }
      }
      return top;
    }
  }

  /**
   * Construit la liste des tronçons (entre nœuds OSM consécutifs) à partir
   * des voies piétonnes. Le graphe est non orienté (on peut marcher dans les
   * deux sens sur un trottoir/une rue).
   */
  // Un tronçon est « couvert » (toujours à l'ombre) s'il traverse un passage
  // parisien, une galerie ou un passage sous bâtiment.
  function isCoveredWay(tags) {
    if (!tags) return false;
    if (tags.covered && tags.covered !== 'no') return true;
    if (tags.tunnel === 'building_passage' || tags.tunnel === 'yes') return true;
    if (tags.highway === 'corridor' || tags.indoor === 'yes') return true;
    return false;
  }

  function buildGraph(highways, nodesById) {
    const nodeIdsUsed = new Set();
    const edges = [];
    for (const way of highways) {
      const tags = way.tags || {};
      // Voie privée / interdite : on ne route pas dedans, SAUF si le passage
      // piéton y est explicitement autorisé (évite d'écarter une vraie rue
      // piétonne tout en ignorant les impasses privées).
      const access = tags.access;
      if (access === 'private' || access === 'no') {
        const foot = tags.foot;
        if (foot !== 'yes' && foot !== 'designated' && foot !== 'permissive' && foot !== 'official') {
          continue;
        }
      }
      const ids = way.nodeIds;
      const name = (way.tags && (way.tags.name || way.tags.ref)) || null;
      const covered = isCoveredWay(way.tags);
      const openingHours = (way.tags && way.tags.opening_hours) || null;
      for (let i = 0; i < ids.length - 1; i++) {
        const from = ids[i], to = ids[i + 1];
        const a = nodesById.get(from), b = nodesById.get(to);
        if (!a || !b) continue;
        const length = Geo.haversine(a[0], a[1], b[0], b[1]);
        if (length <= 0) continue;
        nodeIdsUsed.add(from);
        nodeIdsUsed.add(to);
        edges.push({ from, to, length, a, b, name, covered, openingHours, closed: false, shadeFraction: 0 });
      }
    }
    const componentById = computeComponents(edges, nodeIdsUsed);
    return { edges, nodesById, nodeIdsUsed, componentById };
  }

  // Composantes connexes par union-find : les données découpées au bord de la
  // zone laissent des fragments de rues isolés ; il faut savoir quels nœuds
  // sont réellement reliés entre eux avant de choisir les points d'ancrage.
  function computeComponents(edges, nodeIdsUsed) {
    const parent = new Map();
    for (const id of nodeIdsUsed) parent.set(id, id);
    function find(x) {
      let root = x;
      while (parent.get(root) !== root) root = parent.get(root);
      while (parent.get(x) !== root) {
        const next = parent.get(x);
        parent.set(x, root);
        x = next;
      }
      return root;
    }
    for (const e of edges) {
      const ra = find(e.from), rb = find(e.to);
      if (ra !== rb) parent.set(ra, rb);
    }
    const componentById = new Map();
    for (const id of nodeIdsUsed) componentById.set(id, find(id));
    return componentById;
  }

  /*
   * Mini-interpréteur du tag OSM `opening_hours`, limité aux formes les plus
   * courantes sur les passages parisiens : "24/7", "Mo-Su 08:00-20:00",
   * "Mo-Fr 07:00-21:00; Sa 09:00-12:00", "Mo,We,Fr 10:00-18:00".
   * En cas de syntaxe non reconnue, on considère le passage OUVERT : mieux
   * vaut proposer un passage parfois fermé que d'en priver tout le monde.
   */
  const OSM_DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

  function isOpenAt(openingHours, dayIndex, decimalHour) {
    if (!openingHours) return true;
    const value = String(openingHours).trim();
    if (value === '24/7') return true;
    if (/^(off|closed)$/i.test(value)) return false;

    const day = OSM_DAYS[dayIndex];
    let recognizedAny = false;
    let openNow = false;

    for (const rawRule of value.split(';')) {
      const rule = rawRule.trim();
      const m = rule.match(/^([A-Za-z,\-]+)?\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
      if (!m) continue; // syntaxe non gérée -> ignorée
      recognizedAny = true;

      // Jours concernés par la règle (absents = tous les jours).
      let daysOk = true;
      if (m[1]) {
        daysOk = false;
        for (const part of m[1].split(',')) {
          const range = part.trim().match(/^([A-Za-z]{2})(?:-([A-Za-z]{2}))?$/);
          if (!range) continue;
          const start = OSM_DAYS.indexOf(range[1]);
          const end = range[2] ? OSM_DAYS.indexOf(range[2]) : start;
          if (start < 0 || end < 0) continue;
          // Les plages OSM vont de Mo(1) à Su(0) : on teste circulairement.
          for (let d = start; ; d = (d + 1) % 7) {
            if (d === dayIndex) { daysOk = true; break; }
            if (d === end) break;
          }
          if (daysOk) break;
        }
        if (day && m[1].includes(day)) daysOk = true;
      }
      if (!daysOk) continue;

      const from = parseInt(m[2], 10) + parseInt(m[3], 10) / 60;
      const to = parseInt(m[4], 10) + parseInt(m[5], 10) / 60;
      if (decimalHour >= from && decimalHour <= to) openNow = true;
    }

    return recognizedAny ? openNow : true;
  }

  function sampleShadeFraction(a, b, length, shadowList) {
    const steps = Math.max(1, Math.round(length / SAMPLE_STEP_M));
    let shaded = 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const lat = a[0] + (b[0] - a[0]) * t;
      const lon = a[1] + (b[1] - a[1]) * t;
      if (ShadowModel.isPointShaded(lat, lon, shadowList)) shaded++;
    }
    return shaded / (steps + 1);
  }

  /**
   * Calcule le taux d'ombre de chaque tronçon pour la position du soleil
   * donnée, puis construit les listes d'adjacence utilisées par Dijkstra.
   * @param {number} [decimalHour] - heure du trajet ; sert à fermer les
   *   passages couverts hors de leurs horaires d'ouverture.
   */
  function computeEdgeShade(graphData, shadowList, decimalHour) {
    const hour = (typeof decimalHour === 'number') ? decimalHour : 12;
    const dayIndex = new Date().getDay();
    for (const edge of graphData.edges) {
      if (edge.covered) {
        // Passage couvert : toujours à l'ombre, mais praticable seulement
        // s'il est ouvert à l'heure du trajet.
        edge.shadeFraction = 1;
        edge.closed = !isOpenAt(edge.openingHours, dayIndex, hour);
        continue;
      }
      edge.closed = false;
      edge.shadeFraction = shadowList.length
        ? sampleShadeFraction(edge.a, edge.b, edge.length, shadowList)
        : 0;
    }
    const adjacency = new Map();
    for (const id of graphData.nodeIdsUsed) adjacency.set(id, []);
    for (const edge of graphData.edges) {
      adjacency.get(edge.from).push({ to: edge.to, edge });
      adjacency.get(edge.to).push({ to: edge.from, edge });
    }
    graphData.adjacency = adjacency;
    return graphData;
  }

  function edgeWeight(edge, mode) {
    const penalty = SUN_PENALTIES[mode] || 0;
    if (penalty === 0) return edge.length;
    const sunFraction = 1 - edge.shadeFraction;
    return edge.length * (1 + penalty * sunFraction);
  }

  function findNearestNode(graphData, lat, lon) {
    let bestId = null, bestDist = Infinity;
    for (const id of graphData.nodeIdsUsed) {
      const p = graphData.nodesById.get(id);
      const d = Geo.haversine(lat, lon, p[0], p[1]);
      if (d < bestDist) { bestDist = d; bestId = id; }
    }
    return bestId;
  }

  /**
   * Choisit la meilleure paire de nœuds (départ, arrivée) garantie reliée :
   * pour chaque composante connexe, on prend le nœud le plus proche de A et
   * le plus proche de B, et on garde la composante qui minimise la somme des
   * deux distances d'approche.
   */
  function findBestNodePair(graphData, latA, lonA, latB, lonB) {
    const best = new Map(); // composante -> {dA, idA, dB, idB}
    for (const id of graphData.nodeIdsUsed) {
      const p = graphData.nodesById.get(id);
      const comp = graphData.componentById.get(id);
      const dA = Geo.haversine(latA, lonA, p[0], p[1]);
      const dB = Geo.haversine(latB, lonB, p[0], p[1]);
      let entry = best.get(comp);
      if (!entry) {
        entry = { dA: Infinity, idA: null, dB: Infinity, idB: null };
        best.set(comp, entry);
      }
      if (dA < entry.dA) { entry.dA = dA; entry.idA = id; }
      if (dB < entry.dB) { entry.dB = dB; entry.idB = id; }
    }
    let chosen = null, chosenScore = Infinity;
    for (const entry of best.values()) {
      const score = entry.dA + entry.dB;
      if (score < chosenScore) { chosenScore = score; chosen = entry; }
    }
    if (!chosen || chosen.idA == null || chosen.idB == null) return null;
    return { startId: chosen.idA, endId: chosen.idB };
  }

  /**
   * Dijkstra depuis startId jusqu'à endId, selon le mode 'short' ou 'fresh'.
   * @returns {{coords:Array, distance:number, shadeFraction:number}|null}
   */
  function dijkstra(graphData, startId, endId, mode) {
    const dist = new Map([[startId, 0]]);
    const prevEdge = new Map();
    const visited = new Set();
    const heap = new MinHeap();
    heap.push({ id: startId, dist: 0 });

    while (heap.size) {
      const { id, dist: d } = heap.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      if (id === endId) break;

      const neighbors = graphData.adjacency.get(id) || [];
      for (const { to, edge } of neighbors) {
        if (visited.has(to)) continue;
        if (edge.closed) continue; // passage fermé à cette heure
        const nd = d + edgeWeight(edge, mode);
        if (nd < (dist.has(to) ? dist.get(to) : Infinity)) {
          dist.set(to, nd);
          prevEdge.set(to, { from: id, edge });
          heap.push({ id: to, dist: nd });
        }
      }
    }

    if (!visited.has(endId)) return null;

    const pathEdges = [];
    let cur = endId;
    while (cur !== startId) {
      const p = prevEdge.get(cur);
      if (!p) return null;
      pathEdges.push(p.edge);
      cur = p.from;
    }
    pathEdges.reverse();

    const nodeChain = [startId];
    let curId = startId;
    let totalLength = 0;
    let shadedLength = 0;
    const segmentNames = []; // nom de rue de chaque segment coords[i] -> coords[i+1]
    for (const edge of pathEdges) {
      const nextId = (edge.from === curId) ? edge.to : edge.from;
      nodeChain.push(nextId);
      curId = nextId;
      totalLength += edge.length;
      shadedLength += edge.length * edge.shadeFraction;
      segmentNames.push(edge.name || null);
    }

    return {
      coords: nodeChain.map(id => graphData.nodesById.get(id)),
      segmentNames,
      distance: totalLength,
      shadeFraction: totalLength > 0 ? shadedLength / totalLength : 0
    };
  }

  // ==================== MOTEUR DE BOUCLE (V1.5) ====================
  //
  // Besoin : « je choisis une durée, l'app me fait une boucle à l'ombre
  // depuis ma position, sans repasser deux fois par la même rue ».
  //
  // Principe : un Dijkstra « frais » complet depuis le départ donne, pour
  // chaque nœud, le meilleur chemin ALLER. On choisit des points de
  // demi-tour candidats à ~mi-distance, répartis dans toutes les directions,
  // puis on calcule le RETOUR en pénalisant fortement les rues de l'aller
  // (elles restent permises si aucune alternative n'existe — impasses).
  // La meilleure boucle gagne : ombre d'abord, durée respectée, diversité.
  //
  // Le moteur est PARAMÉTRABLE (profil unique 🐕 exposé dans l'interface,
  // d'autres profils possibles plus tard sans refonte).

  const LOOP_DEFAULTS = {
    walkSpeedMPerMin: 70,   // chien qui renifle : un peu moins vite qu'un piéton
    mode: 'fresh',          // pondération ombre du moteur existant
    reusePenalty: 4,        // multiplicateur du coût d'une rue déjà empruntée
    maxCandidates: 7,       // points de demi-tour testés
    halfWindow: [0.38, 0.62] // fenêtre de longueur d'aller acceptée (× cible)
  };

  // Dijkstra complet depuis un nœud : coûts, longueurs réelles et arbre des
  // prédécesseurs. `penalizedEdges` (Set) multiplie le coût des tronçons
  // déjà utilisés à l'aller.
  function shortestTree(graphData, startId, mode, penalizedEdges, reusePenalty) {
    const dist = new Map([[startId, 0]]);
    const len = new Map([[startId, 0]]);
    const prevEdge = new Map();
    const visited = new Set();
    const heap = new MinHeap();
    heap.push({ id: startId, dist: 0 });

    while (heap.size) {
      const { id, dist: d } = heap.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      const neighbors = graphData.adjacency.get(id) || [];
      for (const { to, edge } of neighbors) {
        if (visited.has(to) || edge.closed) continue;
        let w = edgeWeight(edge, mode);
        if (penalizedEdges && penalizedEdges.has(edge)) w *= reusePenalty;
        const nd = d + w;
        if (nd < (dist.has(to) ? dist.get(to) : Infinity)) {
          dist.set(to, nd);
          len.set(to, len.get(id) + edge.length);
          prevEdge.set(to, { from: id, edge });
          heap.push({ id: to, dist: nd });
        }
      }
    }
    return { dist, len, prevEdge };
  }

  // Remonte l'arbre des prédécesseurs : liste de tronçons startId -> endId.
  function treePath(prevEdge, startId, endId) {
    const edges = [];
    let cur = endId;
    while (cur !== startId) {
      const p = prevEdge.get(cur);
      if (!p) return null;
      edges.push(p.edge);
      cur = p.from;
    }
    edges.reverse();
    return edges;
  }

  // Transforme une liste de tronçons en chaîne de nœuds puis en résultat
  // au même format que dijkstra() : le guidage l'accepte tel quel.
  function edgesToResult(graphData, startId, edges) {
    const chain = [startId];
    let cur = startId;
    let total = 0, shaded = 0;
    const segmentNames = [];
    for (const edge of edges) {
      const next = (edge.from === cur) ? edge.to : edge.from;
      chain.push(next);
      cur = next;
      total += edge.length;
      shaded += edge.length * edge.shadeFraction;
      segmentNames.push(edge.name || null);
    }
    return {
      coords: chain.map(id => graphData.nodesById.get(id)),
      segmentNames,
      distance: total,
      shadeFraction: total > 0 ? shaded / total : 0
    };
  }

  function bearingBetween(a, b) {
    const dLon = (b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180);
    return (Math.atan2(dLon, b[0] - a[0]) * 180 / Math.PI + 360) % 360;
  }

  /**
   * Nœud de départ pour une boucle : le plus proche du point demandé DONT
   * la composante connexe offre assez de rues (une place ou une cour
   * isolée ne peut pas porter une balade de 45 minutes).
   */
  function findLoopStartNode(graphData, lat, lon, minComponentLength) {
    if (!graphData._componentLengths) {
      const lengths = new Map();
      for (const e of graphData.edges) {
        const comp = graphData.componentById.get(e.from);
        lengths.set(comp, (lengths.get(comp) || 0) + e.length);
      }
      graphData._componentLengths = lengths;
    }
    let bestId = null, bestDist = Infinity;
    let anyId = null, anyDist = Infinity;
    for (const id of graphData.nodeIdsUsed) {
      const p = graphData.nodesById.get(id);
      const d = Geo.haversine(lat, lon, p[0], p[1]);
      if (d < anyDist) { anyDist = d; anyId = id; }
      const compLen = graphData._componentLengths.get(graphData.componentById.get(id)) || 0;
      if (compLen >= minComponentLength && d < bestDist) { bestDist = d; bestId = id; }
    }
    return bestId !== null ? bestId : anyId;
  }

  /**
   * Calcule la meilleure boucle depuis startId.
   * @param {object} graphData - graphe avec ombres calculées (computeEdgeShade)
   * @param {number} startId - nœud de départ (= d'arrivée)
   * @param {number} targetMeters - longueur visée (durée × vitesse)
   * @param {object} [params] - surcharges de LOOP_DEFAULTS
   * @returns {{coords, segmentNames, distance, shadeFraction, reuseFraction}|null}
   */
  function computeLoop(graphData, startId, targetMeters, params) {
    const p = Object.assign({}, LOOP_DEFAULTS, params || {});
    const outTree = shortestTree(graphData, startId, p.mode, null, 1);

    // Candidats de demi-tour : longueur d'aller dans la fenêtre, un par
    // secteur de direction (8 secteurs) pour explorer tout autour.
    const half = targetMeters / 2;
    const lo = targetMeters * p.halfWindow[0];
    const hi = targetMeters * p.halfWindow[1];
    const start = graphData.nodesById.get(startId);
    const bySector = new Map();
    for (const [id, l] of outTree.len) {
      if (l < lo || l > hi || id === startId) continue;
      const node = graphData.nodesById.get(id);
      const sector = Math.floor(bearingBetween(start, node) / 45) % 8;
      const gap = Math.abs(l - half);
      const cur = bySector.get(sector);
      if (!cur || gap < cur.gap) bySector.set(sector, { id, gap });
    }
    let candidates = [...bySector.values()].map(c => c.id);
    // Petit graphe ou courte durée : repli sur le nœud le plus « à mi-chemin ».
    if (!candidates.length) {
      let bestId = null, bestGap = Infinity;
      for (const [id, l] of outTree.len) {
        if (id === startId || l > hi) continue;
        const gap = Math.abs(l - half);
        if (gap < bestGap) { bestGap = gap; bestId = id; }
      }
      if (bestId == null) return null;
      candidates = [bestId];
    }
    candidates = candidates.slice(0, p.maxCandidates);

    // Pour chaque candidat : aller par l'arbre, retour en pénalisant l'aller.
    let best = null;
    for (const candId of candidates) {
      const outEdges = treePath(outTree.prevEdge, startId, candId);
      if (!outEdges) continue;
      const outSet = new Set(outEdges);
      const backTree = shortestTree(graphData, candId, p.mode, outSet, p.reusePenalty);
      const backEdges = treePath(backTree.prevEdge, candId, startId);
      if (!backEdges) continue;

      const loopEdges = outEdges.concat(backEdges);
      const result = edgesToResult(graphData, startId, loopEdges);

      // Part de la boucle qui réutilise une rue de l'aller (à minimiser).
      let reused = 0;
      for (const e of backEdges) if (outSet.has(e)) reused += e.length;
      result.reuseFraction = result.distance > 0 ? reused / result.distance : 0;

      // Score : l'ombre d'abord, la durée ensuite, la diversité toujours.
      const lengthGap = Math.abs(result.distance - targetMeters) / targetMeters;
      const score = result.shadeFraction * 100 - lengthGap * 50 - result.reuseFraction * 35;
      if (!best || score > best.score) {
        result.score = score;
        best = result;
      }
    }
    return best;
  }

  return { buildGraph, computeEdgeShade, dijkstra, computeLoop, findLoopStartNode, LOOP_DEFAULTS, findNearestNode, findBestNodePair, isOpenAt, MinHeap };
})();
