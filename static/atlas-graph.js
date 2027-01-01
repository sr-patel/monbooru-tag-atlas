/* Atlas graph engine: viewport math, force simulation, canvas drawing and
 * pointer interaction. Ported from Kiwi's atlasMath.ts, forceSimulation.ts and
 * ForceGraph.tsx (GPL-3.0). Exposes window.AtlasGraph.create(options). */
(function () {
  'use strict';

  const MIN_ATLAS_SCALE = 0.08;
  const MAX_ATLAS_SCALE = 8;

  // ---------- viewport math (atlasMath.ts) ----------

  function clampAtlasScale(scale) {
    return Math.min(MAX_ATLAS_SCALE, Math.max(MIN_ATLAS_SCALE, scale));
  }

  function atlasBounds(graph) {
    const points = [];
    for (const cluster of graph.clusters || []) {
      for (const point of cluster.hull || []) points.push(point);
    }
    if (points.length === 0) {
      for (const node of graph.nodes || []) points.push({ x: node.x, y: node.y });
    }
    if (points.length === 0) return { minX: -1, minY: -1, maxX: 1, maxY: 1 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const point of points) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
    return { minX, minY, maxX, maxY };
  }

  function fitAtlasTransform(bounds, width, height, padding) {
    if (padding === undefined) padding = 72;
    const contentWidth = Math.max(1, bounds.maxX - bounds.minX);
    const contentHeight = Math.max(1, bounds.maxY - bounds.minY);
    const availableWidth = Math.max(1, width - padding * 2);
    const availableHeight = Math.max(1, height - padding * 2);
    const scale = clampAtlasScale(Math.min(availableWidth / contentWidth, availableHeight / contentHeight));
    const centerX = (bounds.minX + bounds.maxX) / 2;
    const centerY = (bounds.minY + bounds.maxY) / 2;
    return { x: width / 2 - centerX * scale, y: height / 2 - centerY * scale, scale };
  }

  function screenToWorld(point, transform) {
    return { x: (point.x - transform.x) / transform.scale, y: (point.y - transform.y) / transform.scale };
  }

  function zoomAtlasAt(transform, point, nextScale) {
    const world = screenToWorld(point, transform);
    const scale = clampAtlasScale(nextScale);
    return { x: point.x - world.x * scale, y: point.y - world.y * scale, scale };
  }

  function distanceToSegment(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx === 0 && dy === 0) return Math.hypot(point.x - start.x, point.y - start.y);
    const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
  }

  // ---------- force simulation (forceSimulation.ts) ----------

  function linkSelectionKey(source, target) {
    return source < target ? source + ':' + target : target + ':' + source;
  }

  function nodeVisualRadius(count, minCount, maxCount) {
    const safeMin = Math.max(1, minCount);
    const safeMax = Math.max(safeMin + 1, maxCount);
    const sqrtMin = Math.sqrt(safeMin);
    const sqrtMax = Math.sqrt(safeMax);
    const normalized = (Math.sqrt(Math.max(safeMin, count)) - sqrtMin) / (sqrtMax - sqrtMin);
    return 3 + Math.max(0, Math.min(1, normalized)) * 10.5;
  }

  function createQuadNode(x, y, halfSize) {
    return { x, y, halfSize, mass: 0, cx: 0, cy: 0, body: null, children: null };
  }

  function quadIndex(quad, x, y) {
    const east = x >= quad.x ? 1 : 0;
    const south = y >= quad.y ? 2 : 0;
    return east + south;
  }

  function insertBody(quad, body, depth) {
    if (depth === undefined) depth = 0;
    if (quad.mass === 0) {
      quad.body = body;
      quad.mass = 1;
      quad.cx = body.x;
      quad.cy = body.y;
      return;
    }
    const totalMass = quad.mass + 1;
    quad.cx = (quad.cx * quad.mass + body.x) / totalMass;
    quad.cy = (quad.cy * quad.mass + body.y) / totalMass;
    quad.mass = totalMass;
    if (depth >= 14 || quad.halfSize < 0.5) return;

    if (!quad.children) {
      const hs = quad.halfSize * 0.5;
      quad.children = [
        createQuadNode(quad.x - hs, quad.y - hs, hs),
        createQuadNode(quad.x + hs, quad.y - hs, hs),
        createQuadNode(quad.x - hs, quad.y + hs, hs),
        createQuadNode(quad.x + hs, quad.y + hs, hs),
      ];
      if (quad.body) {
        const existing = quad.body;
        quad.body = null;
        const idx = quadIndex(quad, existing.x, existing.y);
        const child = quad.children[idx];
        if (child) insertBody(child, existing, depth + 1);
      }
    }
    const idx = quadIndex(quad, body.x, body.y);
    const child = quad.children[idx];
    if (child) insertBody(child, body, depth + 1);
  }

  function buildQuadtree(nodes) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x > maxX) maxX = n.x;
      if (n.y > maxY) maxY = n.y;
    }
    const cx = (minX + maxX) * 0.5 || 0;
    const cy = (minY + maxY) * 0.5 || 0;
    const halfSize = Math.max(maxX - minX, maxY - minY, 200) * 0.55 + 40;
    const root = createQuadNode(cx, cy, halfSize);
    for (const n of nodes) insertBody(root, n);
    return root;
  }

  function applyRepulsion(quad, node, charge, theta, alpha) {
    if (quad.mass === 0 || quad.body === node) return;
    let dx = node.x - quad.cx;
    let dy = node.y - quad.cy;
    let distSq = dx * dx + dy * dy;
    if (distSq < 4) {
      dx = ((node.rank * 37) % 13) - 6 || 1.1;
      dy = ((node.rank * 53) % 13) - 6 || -1.1;
      distSq = dx * dx + dy * dy;
    }
    const size = quad.halfSize * 2;
    if (!quad.children || (size * size) / distSq < theta * theta) {
      const dist = Math.sqrt(distSq);
      const force = (charge * quad.mass * alpha) / (distSq + 1200);
      node.vx += (dx / dist) * force;
      node.vy += (dy / dist) * force;
      return;
    }
    for (const child of quad.children) {
      if (child && child.mass > 0) applyRepulsion(child, node, charge, theta, alpha);
    }
  }

  function createForceSimulation(rawNodes, rawLinks, rawInterLinks, includeInterLinks, minWeight) {
    if (minWeight === undefined) minWeight = 1;
    let maxCount = 1;
    for (const n of rawNodes) if (n.count > maxCount) maxCount = n.count;
    let minCount = maxCount;
    for (const n of rawNodes) if (n.count < minCount) minCount = n.count;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of rawNodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x > maxX) maxX = n.x;
      if (n.y > maxY) maxY = n.y;
    }
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    const span = Math.max(spanX, spanY);
    const targetSpan = Math.min(2400, Math.max(900, Math.sqrt(Math.max(1, rawNodes.length)) * 145));
    const scaleInit = targetSpan / span;
    const midX = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
    const midY = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;

    const nodes = rawNodes.map(function (n, index) {
      const goldenAngle = index * 2.399963229728653;
      const spiralR = 60 * Math.sqrt(index + 1);
      const hasCoords = Number.isFinite(n.x) && Number.isFinite(n.y) && span > 0.001;
      const x = hasCoords ? (n.x - midX) * scaleInit * 1.2 : Math.cos(goldenAngle) * spiralR * 1.2;
      const y = hasCoords ? (n.y - midY) * scaleInit : Math.sin(goldenAngle) * spiralR;
      return {
        id: n.id,
        count: n.count,
        community: n.community,
        color: n.color,
        val: n.val,
        degree: n.degree || 0,
        strength: n.strength || 0,
        rank: n.rank || index + 1,
        radius: nodeVisualRadius(n.count, minCount, maxCount),
        x, y, vx: 0, vy: 0, pinnedX: null, pinnedY: null,
      };
    });
    const nodeById = new Map(nodes.map(function (n) { return [n.id, n]; }));

    const combined = [];
    const seenKeys = new Set();
    for (const link of rawLinks) {
      if (link.weight < minWeight) continue;
      const key = linkSelectionKey(link.source, link.target);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      combined.push({ link, isInterCluster: false });
    }
    if (includeInterLinks) {
      for (const link of rawInterLinks) {
        if (link.weight < minWeight) continue;
        const key = linkSelectionKey(link.source, link.target);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        combined.push({ link, isInterCluster: true });
      }
    }

    let maxWeight = 1;
    for (const item of combined) if (item.link.weight > maxWeight) maxWeight = item.link.weight;
    const logMaxWeight = Math.max(Math.log1p(maxWeight), 1);

    const links = [];
    for (const item of combined) {
      const link = item.link;
      const isInterCluster = item.isInterCluster;
      const source = nodeById.get(link.source);
      const target = nodeById.get(link.target);
      if (!source || !target || source === target) continue;
      const normalizedWeight = Math.min(1, Math.log1p(Math.max(1, link.weight)) / logMaxWeight);
      const baseRest = isInterCluster ? 340 : 195;
      const restLength = Math.max(
        source.radius + target.radius + 58,
        baseRest - normalizedWeight * (isInterCluster ? 85 : 85),
      );
      const stiffness = (isInterCluster ? 0.014 : 0.038) + normalizedWeight * (isInterCluster ? 0.024 : 0.065);
      links.push({
        key: linkSelectionKey(link.source, link.target),
        source, target,
        sourceId: link.source,
        targetId: link.target,
        weight: link.weight,
        score: link.score !== undefined && link.score !== null ? link.score : normalizedWeight,
        normalizedWeight,
        isInterCluster,
        restLength,
        stiffness,
      });
    }

    for (const node of nodes) node.degree = 0;
    for (const link of links) {
      link.source.degree += 1;
      link.target.degree += 1;
    }

    const sim = {
      nodes, nodeById, links, maxWeight, maxCount,
      alpha: 1.0,
      alphaDecay: 0.945,
      alphaMin: 0.008,
    };
    const warmupTicks = nodes.length > 350 ? 75 : 130;
    for (let i = 0; i < warmupTicks; i += 1) {
      if (!stepForceSimulation(sim)) break;
    }
    for (const node of sim.nodes) { node.vx = 0; node.vy = 0; }
    sim.alpha = 0;
    return sim;
  }

  function stepForceSimulation(sim) {
    if (sim.alpha < sim.alphaMin || sim.nodes.length === 0) {
      sim.alpha = 0;
      return false;
    }
    const alpha = sim.alpha;
    const nodes = sim.nodes;
    const links = sim.links;
    const charge = nodes.length > 350 ? 6200 : 8800;
    const gravityX = 0.0038;
    const gravityY = 0.0056;
    const damping = 0.68;

    const quad = buildQuadtree(nodes);
    for (const node of nodes) {
      if (node.pinnedX !== null && node.pinnedY !== null) continue;
      applyRepulsion(quad, node, charge, 0.85, alpha);
    }

    for (const link of links) {
      const dx = link.target.x - link.source.x;
      const dy = link.target.y - link.source.y;
      const dist = Math.hypot(dx, dy) || 0.001;
      const displacement = dist - link.restLength;
      const force = displacement * link.stiffness * alpha;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      const wSource = 1 / (1 + Math.log1p(link.source.degree) * 0.35);
      const wTarget = 1 / (1 + Math.log1p(link.target.degree) * 0.35);
      const wSum = wSource + wTarget;
      const ratioSource = wSource / wSum;
      const ratioTarget = wTarget / wSum;
      if (link.source.pinnedX === null) {
        link.source.vx += fx * ratioSource;
        link.source.vy += fy * ratioSource;
      }
      if (link.target.pinnedX === null) {
        link.target.vx -= fx * ratioTarget;
        link.target.vy -= fy * ratioTarget;
      }
    }

    const cellSize = 72;
    const grid = new Map();
    for (const node of nodes) {
      const gx = Math.floor(node.x / cellSize);
      const gy = Math.floor(node.y / cellSize);
      const key = gx + ',' + gy;
      const bucket = grid.get(key);
      if (bucket) bucket.push(node);
      else grid.set(key, [node]);
    }
    for (const node of nodes) {
      const gx = Math.floor(node.x / cellSize);
      const gy = Math.floor(node.y / cellSize);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const neighbors = grid.get((gx + ox) + ',' + (gy + oy));
          if (!neighbors) continue;
          for (const other of neighbors) {
            if (other.rank <= node.rank) continue;
            const dx = other.x - node.x;
            const dy = other.y - node.y;
            const minDist = node.radius + other.radius + 32;
            const distSq = dx * dx + dy * dy;
            if (distSq < minDist * minDist && distSq > 0.0001) {
              const dist = Math.sqrt(distSq);
              const push = ((minDist - dist) / dist) * 0.22 * alpha;
              const px = dx * push;
              const py = dy * push;
              if (node.pinnedX === null) { node.vx -= px; node.vy -= py; }
              if (other.pinnedX === null) { other.vx += px; other.vy += py; }
            }
          }
        }
      }
    }

    const maxStep = 24;
    let totalMotion = 0;
    for (const node of nodes) {
      if (node.pinnedX !== null && node.pinnedY !== null) {
        node.x = node.pinnedX;
        node.y = node.pinnedY;
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx += -node.x * gravityX * alpha;
      node.vy += -node.y * gravityY * alpha;
      node.vx *= damping;
      node.vy *= damping;
      const speed = Math.hypot(node.vx, node.vy);
      if (speed > maxStep) {
        node.vx = (node.vx / speed) * maxStep;
        node.vy = (node.vy / speed) * maxStep;
      }
      node.x += node.vx;
      node.y += node.vy;
      totalMotion += speed;
    }

    sim.alpha *= sim.alphaDecay;
    if (totalMotion / Math.max(1, nodes.length) < 0.06 && sim.alpha < 0.15) {
      sim.alpha = 0;
      for (const node of nodes) { node.vx = 0; node.vy = 0; }
      return false;
    }
    return sim.alpha >= sim.alphaMin;
  }

  function computeSimBounds(nodes) {
    if (nodes.length === 0) return { minX: -100, minY: -100, maxX: 100, maxY: 100 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of nodes) {
      const pad = node.radius + 24;
      if (node.x - pad < minX) minX = node.x - pad;
      if (node.y - pad < minY) minY = node.y - pad;
      if (node.x + pad > maxX) maxX = node.x + pad;
      if (node.y + pad > maxY) maxY = node.y + pad;
    }
    return { minX, minY, maxX, maxY };
  }

  // ---------- canvas helpers (ForceGraph.tsx) ----------

  function hexToRgba(hex, alpha) {
    const normalized = String(hex || '').replace('#', '');
    const value = parseInt(
      normalized.length === 3 ? normalized.split('').map(function (ch) { return ch + ch; }).join('') : normalized,
      16,
    );
    if (Number.isNaN(value)) return 'rgba(120, 120, 130, ' + alpha + ')';
    return 'rgba(' + ((value >> 16) & 255) + ', ' + ((value >> 8) & 255) + ', ' + (value & 255) + ', ' + alpha + ')';
  }

  function getEdgeControlPoint(link) {
    const dx = link.target.x - link.source.x;
    const dy = link.target.y - link.source.y;
    const dist = Math.hypot(dx, dy) || 1;
    const midX = (link.source.x + link.target.x) * 0.5;
    const midY = (link.source.y + link.target.y) * 0.5;
    const sign = (link.source.rank + link.target.rank) % 2 === 0 ? 1 : -1;
    const curve = Math.min(28, dist * 0.08) * sign;
    const nx = -dy / dist;
    const ny = dx / dist;
    const cx = midX + nx * curve;
    const cy = midY + ny * curve;
    const mx = 0.25 * link.source.x + 0.5 * cx + 0.25 * link.target.x;
    const my = 0.25 * link.source.y + 0.5 * cy + 0.25 * link.target.y;
    return { cx, cy, mx, my };
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  // ---------- graph instance ----------

  function create(options) {
    const canvas = options.canvas;
    const container = options.container;
    const tooltip = options.tooltip;
    const ctx = canvas.getContext('2d');
    const getTheme = options.getTheme;
    const onSelectTag = options.onSelectTag || function () {};
    const onSelectLink = options.onSelectLink || function () {};
    const onClearSelection = options.onClearSelection || function () {};
    const onVisibleCountsChange = options.onVisibleCountsChange || function () {};

    let graphData = { nodes: [], links: [], interLinks: [], clusters: [] };
    let showInterLinks = options.showInterLinks !== false;
    let showLabels = options.showLabels !== false;
    let minWeight = options.minWeight || 1;
    let physicsRunning = options.physicsRunning !== false;

    let sim = null;
    let adjacency = new Map();
    let selectedTag = null;
    let selectedLink = null;
    let selectedLinkKey = null;

    let hover = null;
    let drag = null;
    let isDragging = false;
    let transform = { x: 0, y: 0, scale: 1 };
    let dimensions = { width: 960, height: 640 };
    let hasFittedSim = null;
    let focusBlend = 0;
    let lastFocus = { nodeId: null, linkKey: null, endpoints: null };
    let needsDraw = true;
    let rafId = null;
    let destroyed = false;

    function requestDraw() { needsDraw = true; }

    function buildAdjacency() {
      const map = new Map();
      if (!sim) { adjacency = map; return; }
      for (const link of sim.links) {
        let set = map.get(link.sourceId);
        if (!set) { set = new Set(); map.set(link.sourceId, set); }
        set.add(link.targetId);
        let tSet = map.get(link.targetId);
        if (!tSet) { tSet = new Set(); map.set(link.targetId, tSet); }
        tSet.add(link.sourceId);
      }
      adjacency = map;
    }

    function fitGraph() {
      if (!sim) return;
      const bounds = computeSimBounds(sim.nodes);
      transform = fitAtlasTransform(bounds, dimensions.width, dimensions.height, 42);
      requestDraw();
    }

    function rebuildSimulation() {
      sim = createForceSimulation(graphData.nodes, graphData.links, graphData.interLinks, showInterLinks, minWeight);
      hasFittedSim = sim;
      buildAdjacency();
      hover = null;
      renderTooltip();
      fitGraph();
      onVisibleCountsChange({ nodes: sim.nodes.length, links: sim.links.length, maxWeight: sim.maxWeight });
      requestDraw();
    }

    // ----- tooltip -----

    function renderTooltip() {
      if (!hover || isDragging) {
        tooltip.hidden = true;
        return;
      }
      let html = '';
      if (hover.kind === 'node') {
        html =
          '<div class="tt-head"><span class="tt-dot" style="background-color:' + escapeHtml(hover.node.color) + '"></span>' +
          '<span class="tt-name">#' + escapeHtml(hover.node.id) + '</span></div>' +
          '<div class="tt-row"><span>' + hover.node.count.toLocaleString() + ' items</span><span>·</span>' +
          '<span>' + hover.node.degree + ' connections</span></div>';
      } else if (hover.kind === 'link') {
        // The shared count sits on the line itself (the pill), so the tooltip
        // only names the pair and flags a cross-group bridge.
        const link = hover.link;
        html =
          '<div class="tt-head"><span class="tt-name">#' + escapeHtml(link.sourceId) + '</span>' +
          '<span class="tt-plus">+</span><span class="tt-name">#' + escapeHtml(link.targetId) + '</span>' +
          (link.isInterCluster ? '<span class="tt-badge">Bridge</span>' : '') + '</div>';
      }
      tooltip.innerHTML = html;
      tooltip.style.left = Math.min(hover.x + 16, Math.max(12, dimensions.width - 250)) + 'px';
      tooltip.style.top = Math.max(12, hover.y - 58) + 'px';
      tooltip.hidden = false;
    }

    // ----- drawing -----

    function drawFrame() {
      if (!sim) return;
      const theme = getTheme();
      const isDark = theme.isDark;
      const accentHex = theme.accentHex;
      const palette = theme.palette || {
        bg: isDark ? '#0e0e0e' : '#f7f5f0',
        input: isDark ? '#080808' : '#fefdfa',
        surface: isDark ? '#1a1818' : '#eae8e2',
        fg: isDark ? '#e8e4e2' : '#1a1916',
        dim: isDark ? '#a09898' : '#58524b',
        accent: accentHex,
        link: isDark ? '#ef8f99' : '#9d2235',
        onAccent: isDark ? '#e8e4e2' : '#f7f5f0',
        font: '"JetBrains Mono", "Fira Mono", "Courier New", monospace',
      };
      const width = dimensions.width;
      const height = dimensions.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const tr = transform;
      const currentHover = hover;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Background: Monbooru's inset tone (--bg-input) with a soft vertical
      // wash from the surface colour at the top.
      ctx.fillStyle = palette.input;
      ctx.fillRect(0, 0, width, height);
      {
        const wash = ctx.createLinearGradient(0, 0, 0, height);
        wash.addColorStop(0, hexToRgba(palette.surface, isDark ? 0.7 : 0.5));
        wash.addColorStop(0.5, hexToRgba(palette.surface, 0));
        wash.addColorStop(1, hexToRgba(palette.surface, 0));
        ctx.fillStyle = wash;
        ctx.fillRect(0, 0, width, height);
      }

      // 2. Hairline drafting grid: very faint world-space lines (so they pan
      // and zoom with the graph), a touch stronger every five cells. Nothing
      // is drawn at the intersections, so the texture never reads as nodes.
      {
        let worldSpacing = 35;
        while (worldSpacing * tr.scale < 22) worldSpacing *= 2;
        const step = worldSpacing * tr.scale;
        const majorEvery = 5;
        const startX = ((tr.x % step) + step) % step;
        const startY = ((tr.y % step) + step) % step;
        const k0x = Math.round((startX - tr.x) / step);
        const k0y = Math.round((startY - tr.y) / step);
        const isMajor = (k) => ((k % majorEvery) + majorEvery) % majorEvery === 0;

        ctx.lineWidth = 1;
        ctx.strokeStyle = hexToRgba(palette.fg, isDark ? 0.04 : 0.055);
        ctx.beginPath();
        for (let gx = startX, i = 0; gx < width; gx += step, i++) {
          if (isMajor(k0x + i)) continue;
          const px = Math.round(gx) + 0.5;
          ctx.moveTo(px, 0);
          ctx.lineTo(px, height);
        }
        for (let gy = startY, i = 0; gy < height; gy += step, i++) {
          if (isMajor(k0y + i)) continue;
          const py = Math.round(gy) + 0.5;
          ctx.moveTo(0, py);
          ctx.lineTo(width, py);
        }
        ctx.stroke();

        ctx.strokeStyle = hexToRgba(palette.fg, isDark ? 0.075 : 0.095);
        ctx.beginPath();
        for (let gx = startX, i = 0; gx < width; gx += step, i++) {
          if (!isMajor(k0x + i)) continue;
          const px = Math.round(gx) + 0.5;
          ctx.moveTo(px, 0);
          ctx.lineTo(px, height);
        }
        for (let gy = startY, i = 0; gy < height; gy += step, i++) {
          if (!isMajor(k0y + i)) continue;
          const py = Math.round(gy) + 0.5;
          ctx.moveTo(0, py);
          ctx.lineTo(width, py);
        }
        ctx.stroke();
      }

      // 3. Soft frame: the four edges fade gently towards the page tone so the
      // grid dissolves into the host instead of ending at a hard rectangle.
      {
        const fade = Math.min(90, Math.min(width, height) * 0.1);
        const edge = hexToRgba(palette.bg, isDark ? 0.9 : 0.85);
        const clear = hexToRgba(palette.bg, 0);
        const bands = [
          [0, 0, fade, 0, 0, 0, fade, height],
          [width, 0, width - fade, 0, width - fade, 0, fade, height],
          [0, 0, 0, fade, 0, 0, width, fade],
          [0, height, 0, height - fade, 0, height - fade, width, fade],
        ];
        for (const b of bands) {
          const g = ctx.createLinearGradient(b[0], b[1], b[2], b[3]);
          g.addColorStop(0, edge);
          g.addColorStop(1, clear);
          ctx.fillStyle = g;
          ctx.fillRect(b[4], b[5], b[6], b[7]);
        }
      }

      const activeNodeId = currentHover && currentHover.kind === 'node' ? currentHover.node.id : selectedTag;
      const activeLinkKey = currentHover && currentHover.kind === 'link' ? currentHover.link.key : selectedLinkKey;
      const activeLinkEndpoints = currentHover && currentHover.kind === 'link'
        ? new Set([currentHover.link.sourceId, currentHover.link.targetId])
        : selectedLink
          ? new Set([selectedLink.source, selectedLink.target])
          : null;

      const hasActiveFocus = Boolean(activeNodeId || activeLinkKey);
      if (hasActiveFocus) {
        lastFocus = { nodeId: activeNodeId, linkKey: activeLinkKey, endpoints: activeLinkEndpoints };
      }
      const blend = focusBlend;
      const useFocus = hasActiveFocus || blend > 0.01;
      const focusedNodeId = hasActiveFocus ? activeNodeId : lastFocus.nodeId;
      const focusedLinkEndpoints = hasActiveFocus ? activeLinkEndpoints : lastFocus.endpoints;
      const focusedNeighbors = focusedNodeId ? adjacency.get(focusedNodeId) : null;

      ctx.save();
      ctx.translate(tr.x, tr.y);
      ctx.scale(tr.scale, tr.scale);

      // 3. Curved weighted edges
      const highlightedLinks = [];
      const invScalePow = 1 / Math.pow(tr.scale, 0.45);
      const edgeDimFactor = 1 - blend * 0.68;

      for (const link of sim.links) {
        const isSelected = link.key === selectedLinkKey;
        const isHovered = currentHover && currentHover.kind === 'link' && currentHover.link.key === link.key;
        const isIncidentToFocusedNode = useFocus && focusedNodeId !== null &&
          (link.sourceId === focusedNodeId || link.targetId === focusedNodeId);
        if (isSelected || isHovered || isIncidentToFocusedNode) {
          highlightedLinks.push(link);
          continue;
        }
        const ctrl = getEdgeControlPoint(link);
        const baseWidth = 0.55 + link.normalizedWeight * 2.1;
        let alpha = link.isInterCluster
          ? 0.08 + link.normalizedWeight * 0.14
          : 0.16 + link.normalizedWeight * 0.34;
        if (useFocus) alpha *= edgeDimFactor;
        ctx.beginPath();
        if (link.isInterCluster) ctx.setLineDash([4 / tr.scale, 4 / tr.scale]);
        else ctx.setLineDash([]);
        ctx.moveTo(link.source.x, link.source.y);
        ctx.quadraticCurveTo(ctrl.cx, ctrl.cy, link.target.x, link.target.y);
        ctx.lineWidth = Math.max(0.45 / tr.scale, baseWidth * invScalePow);
        ctx.strokeStyle = link.isInterCluster
          ? hexToRgba(palette.dim, alpha)
          : hexToRgba(link.source.color, alpha);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Highlighted edges on top
      for (const link of highlightedLinks) {
        const isSelected = link.key === selectedLinkKey;
        const isHovered = currentHover && currentHover.kind === 'link' && currentHover.link.key === link.key;
        const isStrongAccent = isSelected || isHovered;
        const ctrl = getEdgeControlPoint(link);
        const baseWidth = 0.9 + link.normalizedWeight * 2.8;
        const strokeWidth = isStrongAccent
          ? Math.max(2.4, baseWidth + 1.6) * invScalePow
          : Math.max(1.0, baseWidth + 0.3 * blend) * invScalePow;
        ctx.beginPath();
        ctx.moveTo(link.source.x, link.source.y);
        ctx.quadraticCurveTo(ctrl.cx, ctrl.cy, link.target.x, link.target.y);
        ctx.lineWidth = strokeWidth;
        ctx.strokeStyle = isStrongAccent
          ? accentHex
          : hexToRgba(link.source.color, 0.35 + (isDark ? 0.5 : 0.43) * blend);
        ctx.stroke();
      }

      // 4. Nodes: one flat circle each in its community colour — no halos,
      // rims or glows. Focus reads through opacity, the highlighted lines and
      // the square label boxes.
      const nodeDimOpacity = 0.92 - blend * 0.58;
      for (const node of sim.nodes) {
        const isSelected = node.id === selectedTag;
        const isHovered = currentHover && currentHover.kind === 'node' && currentHover.node.id === node.id;
        const isEndpoint = focusedLinkEndpoints ? focusedLinkEndpoints.has(node.id) : false;
        const isNeighbor = focusedNeighbors ? focusedNeighbors.has(node.id) : false;
        const isEmphasized = isSelected || isHovered || isEndpoint || isNeighbor;
        const opacity = useFocus ? (isEmphasized ? 1 : nodeDimOpacity) : 0.94;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(node.color, opacity);
        ctx.fill();
      }
      ctx.restore(); // exit world transform

      // 5. Screen-space midpoint pill
      for (const link of highlightedLinks) {
        const isSelected = link.key === selectedLinkKey;
        const isHovered = currentHover && currentHover.kind === 'link' && currentHover.link.key === link.key;
        if (!isSelected && !isHovered) continue;
        const ctrl = getEdgeControlPoint(link);
        const sx = ctrl.mx * tr.scale + tr.x;
        const sy = ctrl.my * tr.scale + tr.y;
        const badgeText = link.weight.toLocaleString() + ' shared';
        ctx.font = '700 11px ' + palette.font;
        const textWidth = ctx.measureText(badgeText).width;
        const pillW = Math.ceil(textWidth) + 16;
        const pillH = 22;
        ctx.fillStyle = accentHex;
        ctx.fillRect(sx - pillW / 2, sy - pillH / 2, pillW, pillH);
        ctx.fillStyle = palette.onAccent;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, sx, sy + 0.5);
      }

      // 6. Floating labels with collision avoidance
      const placedBoxes = [];
      const labelCandidates = [];
      for (const node of sim.nodes) {
        const sx = node.x * tr.scale + tr.x;
        const sy = node.y * tr.scale + tr.y;
        if (sx < -100 || sx > width + 100 || sy < -50 || sy > height + 50) continue;
        const isSelected = node.id === selectedTag;
        const isHovered = currentHover && currentHover.kind === 'node' && currentHover.node.id === node.id;
        const isEndpoint = hasActiveFocus && activeLinkEndpoints ? activeLinkEndpoints.has(node.id) : false;
        const isNeighbor = hasActiveFocus && focusedNeighbors ? focusedNeighbors.has(node.id) : false;
        if (isSelected || isHovered || isEndpoint) {
          labelCandidates.push({ node, priority: 3 });
        } else if (isNeighbor) {
          labelCandidates.push({ node, priority: 2 });
        } else if (showLabels) {
          const screenRadius = node.radius * tr.scale;
          if (screenRadius >= 3.2 || node.rank <= 28 || tr.scale >= 1.15) {
            labelCandidates.push({ node, priority: 1 });
          }
        }
      }
      labelCandidates.sort(function (a, b) {
        return b.priority - a.priority || b.node.count - a.node.count || a.node.rank - b.node.rank;
      });
      const dimmedLabelAlpha = 0.84 - blend * 0.56;
      for (const candidate of labelCandidates) {
        const node = candidate.node;
        const priority = candidate.priority;
        const sx = node.x * tr.scale + tr.x;
        const sy = node.y * tr.scale + tr.y;
        const sr = node.radius * tr.scale;
        const fontSize = priority >= 3 ? 12 : priority === 2 ? 11 : Math.min(11.5, Math.max(9.5, 9 + sr * 0.2));
        ctx.font = (priority >= 2 ? 700 : 400) + ' ' + fontSize + 'px ' + palette.font;
        const text = priority >= 3 ? '#' + node.id : node.id;
        const textWidth = ctx.measureText(text).width;
        const boxW = textWidth + (priority >= 3 ? 14 : 6);
        const boxH = fontSize + (priority >= 3 ? 8 : 4);
        const bx = sx - boxW / 2;
        const by = sy + sr + 4;
        if (priority < 3) {
          const pad = priority === 2 ? 4 : 8;
          let overlaps = false;
          for (const box of placedBoxes) {
            if (bx < box.x2 + pad && bx + boxW > box.x1 - pad && by < box.y2 + 3 && by + boxH > box.y1 - 3) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) continue;
        }
        placedBoxes.push({ x1: bx, y1: by, x2: bx + boxW, y2: by + boxH });
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (priority >= 3) {
          // Selected labels read as a Monbooru block: square surface, accent edge.
          ctx.fillStyle = palette.surface;
          ctx.fillRect(bx, by, boxW, boxH);
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = accentHex;
          ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);
          ctx.fillStyle = palette.fg;
          ctx.fillText(text, sx, by + boxH / 2 + 0.5);
        } else {
          const alpha = priority === 2 ? 0.95 : dimmedLabelAlpha;
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3.2;
          ctx.strokeStyle = hexToRgba(palette.bg, alpha);
          ctx.strokeText(text, sx, by + boxH / 2);
          ctx.fillStyle = hexToRgba(priority === 2 ? palette.fg : palette.dim, alpha);
          ctx.fillText(text, sx, by + boxH / 2);
        }
      }

      ctx.restore();
    }

    // ----- hit testing -----

    function hitTest(screenX, screenY) {
      if (!sim) return null;
      const world = screenToWorld({ x: screenX, y: screenY }, transform);
      let bestNode = null;
      let bestNodeDist = Infinity;
      const minWorldHit = 9 / transform.scale;
      for (let i = sim.nodes.length - 1; i >= 0; i -= 1) {
        const node = sim.nodes[i];
        const dist = Math.hypot(world.x - node.x, world.y - node.y);
        const hitRadius = Math.max(node.radius + 4 / transform.scale, minWorldHit);
        if (dist <= hitRadius && dist < bestNodeDist) {
          bestNode = node;
          bestNodeDist = dist;
        }
      }
      if (bestNode) return { kind: 'node', node: bestNode, x: screenX, y: screenY };

      let bestLink = null;
      let bestLinkDist = Infinity;
      const pt = { x: screenX, y: screenY };
      for (const link of sim.links) {
        const ctrl = getEdgeControlPoint(link);
        const sx = link.source.x * transform.scale + transform.x;
        const sy = link.source.y * transform.scale + transform.y;
        const midX = ctrl.mx * transform.scale + transform.x;
        const midY = ctrl.my * transform.scale + transform.y;
        const tx = link.target.x * transform.scale + transform.x;
        const ty = link.target.y * transform.scale + transform.y;
        const dist = Math.min(
          distanceToSegment(pt, { x: sx, y: sy }, { x: midX, y: midY }),
          distanceToSegment(pt, { x: midX, y: midY }, { x: tx, y: ty }),
        );
        const threshold = Math.max(8, (1 + link.normalizedWeight * 2.5) * 0.6 + 5);
        if (dist <= threshold && dist < bestLinkDist) {
          bestLink = link;
          bestLinkDist = dist;
        }
      }
      if (bestLink) return { kind: 'link', link: bestLink, x: screenX, y: screenY };
      return null;
    }

    // ----- viewport sync -----

    function panToNode(node, minScale) {
      const width = dimensions.width;
      const height = dimensions.height;
      const current = transform;
      const sx = node.x * current.scale + current.x;
      const sy = node.y * current.scale + current.y;
      const drawerSafeRight = width > 768 ? width - Math.min(620, width * 0.54) - 36 : width - 36;
      if (sx >= 48 && sx <= drawerSafeRight && sy >= 56 && sy <= height - 56) {
        requestDraw();
        return;
      }
      const targetScale = Math.max(current.scale, minScale);
      const centerX = width > 768 ? drawerSafeRight * 0.52 : width * 0.5;
      transform = {
        x: centerX - node.x * targetScale,
        y: height * 0.5 - node.y * targetScale,
        scale: targetScale,
      };
      requestDraw();
    }

    function panToLink(source, target, minScale) {
      if (!sim) return;
      const s = sim.nodeById.get(source);
      const t = sim.nodeById.get(target);
      if (!s || !t) return;
      const width = dimensions.width;
      const height = dimensions.height;
      const midX = (s.x + t.x) * 0.5;
      const midY = (s.y + t.y) * 0.5;
      const current = transform;
      const sx = midX * current.scale + current.x;
      const sy = midY * current.scale + current.y;
      const drawerSafeRight = width > 768 ? width - Math.min(620, width * 0.54) - 36 : width - 36;
      if (sx >= 48 && sx <= drawerSafeRight && sy >= 56 && sy <= height - 56) {
        requestDraw();
        return;
      }
      const targetScale = Math.max(current.scale, minScale);
      const centerX = width > 768 ? drawerSafeRight * 0.52 : width * 0.5;
      transform = {
        x: centerX - midX * targetScale,
        y: height * 0.5 - midY * targetScale,
        scale: targetScale,
      };
      requestDraw();
    }

    // ----- pointer handling -----

    function pointerCoords(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    function updateCursor() {
      canvas.classList.toggle('cursor-grabbing', isDragging);
      canvas.classList.toggle('cursor-pointer', !isDragging && Boolean(hover));
      canvas.classList.toggle('cursor-grab', !isDragging && !hover);
    }

    function onPointerDown(event) {
      if (event.button !== 0) return;
      const point = pointerCoords(event);
      const hit = hitTest(point.x, point.y);
      try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      if (hit && hit.kind === 'node') {
        const world = screenToWorld(point, transform);
        hit.node.pinnedX = world.x;
        hit.node.pinnedY = world.y;
        drag = { kind: 'node', pointerId: event.pointerId, node: hit.node, startX: point.x, startY: point.y, moved: false };
      } else {
        drag = { kind: 'pan', pointerId: event.pointerId, startX: point.x, startY: point.y, origin: Object.assign({}, transform), moved: false };
      }
      isDragging = true;
      updateCursor();
      renderTooltip();
    }

    function onPointerMove(event) {
      const point = pointerCoords(event);
      if (drag && drag.pointerId === event.pointerId) {
        const dx = point.x - drag.startX;
        const dy = point.y - drag.startY;
        if (Math.hypot(dx, dy) > 4) drag.moved = true;
        if (drag.kind === 'node') {
          const world = screenToWorld(point, transform);
          drag.node.pinnedX = world.x;
          drag.node.pinnedY = world.y;
          drag.node.x = world.x;
          drag.node.y = world.y;
          if (sim) sim.alpha = Math.max(sim.alpha, 0.22);
          requestDraw();
          return;
        }
        transform = { x: drag.origin.x + dx, y: drag.origin.y + dy, scale: drag.origin.scale };
        requestDraw();
        return;
      }

      const nextHover = hitTest(point.x, point.y);
      const prevHover = hover;
      const changed = !prevHover !== !nextHover ||
        (prevHover && nextHover && prevHover.kind === 'node' && nextHover.kind === 'node' && prevHover.node.id !== nextHover.node.id) ||
        (prevHover && nextHover && prevHover.kind === 'link' && nextHover.kind === 'link' && prevHover.link.key !== nextHover.link.key);
      hover = nextHover;
      if (changed) requestDraw();
      updateCursor();
      renderTooltip();
    }

    function onPointerEnd(event, cancelled) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const currentDrag = drag;
      drag = null;
      isDragging = false;
      try {
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      } catch (_) { /* ignore */ }
      if (currentDrag.kind === 'node') {
        currentDrag.node.pinnedX = null;
        currentDrag.node.pinnedY = null;
        if (!currentDrag.moved && !cancelled) onSelectTag(currentDrag.node.id);
        requestDraw();
      } else if (!currentDrag.moved && !cancelled) {
        const point = pointerCoords(event);
        const hit = hitTest(point.x, point.y);
        if (hit && hit.kind === 'node') onSelectTag(hit.node.id);
        else if (hit && hit.kind === 'link') onSelectLink(hit.link.sourceId, hit.link.targetId);
        else onClearSelection();
      }
      // Refresh hover at the release point so tooltip and cursor settle cleanly.
      const point = pointerCoords(event);
      hover = hitTest(point.x, point.y);
      requestDraw();
      updateCursor();
      renderTooltip();
    }

    function onPointerLeave() {
      if (drag) return;
      if (hover !== null) {
        hover = null;
        requestDraw();
        updateCursor();
        renderTooltip();
      }
    }

    function onWheel(event) {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const delta = event.deltaMode === 1 ? event.deltaY * 28 : event.deltaMode === 2 ? event.deltaY * 320 : event.deltaY;
      const clampedDelta = Math.max(-240, Math.min(240, delta));
      const factor = Math.exp(-clampedDelta * 0.0022);
      transform = zoomAtlasAt(transform, point, transform.scale * factor);
      requestDraw();
    }

    function onKeyDown(event) {
      if (event.key === '0') {
        event.preventDefault();
        fitGraph();
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        const center = { x: dimensions.width / 2, y: dimensions.height / 2 };
        transform = zoomAtlasAt(transform, center, transform.scale * 1.28);
        requestDraw();
      } else if (event.key === '-') {
        event.preventDefault();
        const center = { x: dimensions.width / 2, y: dimensions.height / 2 };
        transform = zoomAtlasAt(transform, center, transform.scale / 1.28);
        requestDraw();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onClearSelection();
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', function (event) { onPointerEnd(event, false); });
    canvas.addEventListener('pointercancel', function (event) { onPointerEnd(event, true); });
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('keydown', onKeyDown);

    // ----- resize -----

    function applyDimensions(width, height) {
      const prev = dimensions;
      dimensions = { width, height };
      if (!sim) { requestDraw(); return; }
      if (hasFittedSim !== sim) {
        hasFittedSim = sim;
        fitGraph();
      } else if (prev.width !== width || prev.height !== height) {
        transform = {
          x: transform.x + (width - prev.width) * 0.5,
          y: transform.y + (height - prev.height) * 0.5,
          scale: transform.scale,
        };
      }
      requestDraw();
    }

    const resizeObserver = new ResizeObserver(function (entries) {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.max(320, Math.round(entry.contentRect.width));
      const height = Math.max(360, Math.round(entry.contentRect.height));
      applyDimensions(width, height);
    });
    resizeObserver.observe(container);

    // initial measurement in case the observer is delayed
    const initialRect = container.getBoundingClientRect();
    if (initialRect.width > 0 && initialRect.height > 0) {
      applyDimensions(Math.max(320, Math.round(initialRect.width)), Math.max(360, Math.round(initialRect.height)));
    }

    // ----- animation loop -----

    function tick() {
      if (destroyed) return;
      if (sim && physicsRunning && sim.alpha >= sim.alphaMin) {
        stepForceSimulation(sim);
        requestDraw();
      }
      const targetBlend = hover !== null || selectedTag !== null || selectedLinkKey !== null ? 1 : 0;
      const diff = targetBlend - focusBlend;
      if (Math.abs(diff) > 0.006) {
        focusBlend += diff * 0.14;
        requestDraw();
      } else if (focusBlend !== targetBlend) {
        focusBlend = targetBlend;
        requestDraw();
      }
      if (needsDraw) {
        needsDraw = false;
        drawFrame();
      }
      rafId = window.requestAnimationFrame(tick);
    }
    rafId = window.requestAnimationFrame(tick);

    // ----- public API -----

    return {
      setData: function (data) {
        graphData = {
          nodes: data.nodes || [],
          links: data.links || [],
          interLinks: data.interLinks || [],
          clusters: data.clusters || [],
        };
        rebuildSimulation();
      },
      setShowInterLinks: function (value) {
        const next = Boolean(value);
        if (next === showInterLinks) return;
        showInterLinks = next;
        rebuildSimulation();
      },
      setMinWeight: function (value) {
        const next = Number(value);
        if (!Number.isFinite(next) || next === minWeight) return;
        minWeight = next;
        rebuildSimulation();
      },
      setShowLabels: function (value) {
        showLabels = Boolean(value);
        requestDraw();
      },
      setSelection: function (selection) {
        const nextTag = selection && selection.kind === 'tag' ? selection.tag : null;
        const nextLink = selection && selection.kind === 'link'
          ? { source: selection.source, target: selection.target }
          : null;
        const nextLinkKey = nextLink ? linkSelectionKey(nextLink.source, nextLink.target) : null;
        const tagChanged = nextTag !== selectedTag && nextTag !== null;
        const linkChanged = nextLink !== null && nextLinkKey !== selectedLinkKey;
        selectedTag = nextTag;
        selectedLink = nextLink;
        selectedLinkKey = nextLinkKey;
        requestDraw();
        if (tagChanged && sim && sim.nodeById.has(nextTag)) panToNode(sim.nodeById.get(nextTag), 0.9);
        if (linkChanged) panToLink(nextLink.source, nextLink.target, 0.85);
      },
      fit: function () { fitGraph(); },
      zoom: function (factor) {
        const center = { x: dimensions.width / 2, y: dimensions.height / 2 };
        transform = zoomAtlasAt(transform, center, transform.scale * factor);
        requestDraw();
      },
      reheat: function () {
        if (!sim) return;
        for (const node of sim.nodes) {
          node.vx += (Math.random() - 0.5) * 10;
          node.vy += (Math.random() - 0.5) * 10;
        }
        sim.alpha = 0.55;
        requestDraw();
      },
      setPhysicsRunning: function (value) {
        physicsRunning = Boolean(value);
        requestDraw();
      },
      refreshTheme: function () {
        requestDraw();
      },
      getSim: function () { return sim; },
      destroy: function () {
        destroyed = true;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('keydown', onKeyDown);
      },
      // exported for tests/debugging
      _math: { fitAtlasTransform, screenToWorld, zoomAtlasAt, distanceToSegment, atlasBounds },
    };
  }

  window.AtlasGraph = { create };
})();
