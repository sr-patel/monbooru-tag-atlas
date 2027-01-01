/* Tag Atlas app layer: controls, search, selection and the item drawer.
 * Ported from Kiwi's TagNetworkPage.tsx and TagPhotoPanel.tsx (GPL-3.0). */
(function () {
  'use strict';

  // Tags-to-show presets are proportional: each takes scopePct of the tags the
  // atlas can map (never more than the 650 ceiling), raised to a floor so small
  // libraries stay readable. The floor is itself capped at floorCap of the pool
  // (and a share preset always leaves room for a broader one) so the sizes keep
  // scaling with the tag count even on small libraries. The server resolves the
  // share against the library with the same rules.
  var MAP_MAX_NODES = 650;
  var DETAIL_PRESETS = [
    { label: 'Core', scopePct: 0.05, floor: 10, floorCap: 0.25, minTagCount: 12, description: 'The main recurring themes — up to the top {n} of {m} tags.', fallback: 'The main recurring themes — a small share of the most-used tags.' },
    { label: 'Balanced', scopePct: 0.12, floor: 20, floorCap: 0.5, minTagCount: 6, description: 'A clear map with useful depth — up to the top {n} of {m} tags.', fallback: 'A clear map with useful depth.' },
    { label: 'Detailed', scopePct: 0.25, floor: 30, floorCap: 0.65, minTagCount: 4, description: 'Deeper groups and niches — up to the top {n} of {m} tags.', fallback: 'Deeper groups and niches.' },
    { label: 'Broad', scopePct: 0.5, floor: 40, floorCap: 0.85, minTagCount: 2, description: 'Wide coverage of the library — up to the top {n} of {m} tags.', fallback: 'Wide coverage of the library.' },
    { label: 'Everything', scopePct: 1, floor: 0, floorCap: 0, minTagCount: 1, description: 'Every tag the atlas can map — all {m} of them.', fallback: 'Every tag the atlas can map.' }
  ];

  var CONNECTION_PROFILES = {
    focused: { label: 'Strongest', description: 'Keeps only the 4 strongest links per tag.', minScore: 0.22, maxDegree: 4 },
    balanced: { label: 'Balanced', description: 'Keeps the 6 strongest links per tag.', minScore: 0.12, maxDegree: 6 },
    broad: { label: 'More links', description: 'Keeps the 8 strongest links per tag.', minScore: 0.07, maxDegree: 8 }
  };

  var SETTINGS_KEY = 'monbooru-tag-atlas:settings';
  // Shown unless the user ticks other tag categories in the Filters panel.
  var DEFAULT_CATEGORIES = ['character', 'copyright', 'general'];
  // Monbooru's built-in tag categories and colours; the server's real list
  // replaces them as soon as the graph loads.
  var FALLBACK_CATEGORIES = [
    { name: 'rating', color: '#996666' },
    { name: 'year', color: '#4a8fa8' },
    { name: 'meta', color: '#ffaa00' },
    { name: 'medium', color: '#7d4fbf' },
    { name: 'person', color: '#b85c9e' },
    { name: 'artist', color: '#cc0000' },
    { name: 'copyright', color: '#aa00aa' },
    { name: 'character', color: '#00aa00' },
    { name: 'species', color: '#ed5d1f' },
    { name: 'general', color: '#3d90e3' }
  ];
  var AUTO_REFRESH_MS = 5 * 60 * 1000;
  var GRAPH_MIN_WEIGHT = 2;
  var DEFAULT_ACCENT = '#9d2235';
  var DEFAULT_BG = '#0e0e0e';
  // Monbooru's dark theme colours; the host's /theme.css overrides the root
  // variables these are read from, so the canvas follows the active theme.
  var DEFAULT_PALETTE = {
    bg: '#0e0e0e',
    input: '#080808',
    surface: '#1a1818',
    fg: '#e8e4e2',
    dim: '#a09898',
    accent: '#9d2235',
    link: '#ef8f99',
    onAccent: '#e8e4e2',
    font: '"JetBrains Mono", "Fira Mono", "Courier New", monospace'
  };
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var gallery = document.body.dataset.gallery || '';

  var state = {
    // persisted
    detailLevel: 1,
    connectionStrength: 'balanced',
    showInterLinks: true,
    showLabels: true,
    panelSize: 'compact',
    categories: DEFAULT_CATEGORIES.slice(),
    // transient UI
    categorySignature: '',
    minWeight: 2,
    appliedMinWeight: 2,
    physicsRunning: true,
    controlsOpen: false,
    searchQuery: '',
    searchOpen: false,
    searchActive: -1,
    selection: null,
    // graph data
    graphData: null,
    stats: null,
    fetching: false,
    error: null,
    visibleCounts: { nodes: 0, links: 0, maxWeight: 10 },
    requestSeq: 0,
    fetchController: null,
    theme: { isDark: true, accentHex: DEFAULT_ACCENT, palette: DEFAULT_PALETTE },
  };

  var els = {};
  var graph = null;

  // Per-selection drawer state. Everything in here is reset when the selection changes.
  var panel = {
    seq: 0,
    loading: false,
    loadingMore: false,
    error: null,
    photos: [],
    total: 0,
    page: 0,
    hasMore: false,
    controller: null,
    observer: null,
    root: null,
    meta: null,
    body: null,
    stateBox: null,
    masonry: null,
    more: null,
    moreText: null,
    moreBtn: null,
    sentinel: null,
    neighbors: null,
  };

  // ---------- small helpers ----------

  function byId(id) { return document.getElementById(id); }

  function svgIcon(id) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS(SVG_NS, 'use');
    var href = id.indexOf('#') === 0 ? id : '#' + id;
    use.setAttribute('href', href);
    svg.appendChild(use);
    return svg;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clampInt(value, min, max, fallback) {
    var n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  // Monbooru search term for a graph tag, mirroring the server's tagSearchTerm:
  // plain for general tags, category:name otherwise; names with search syntax
  // characters are wrapped in double quotes.
  function needsSearchQuoting(name) {
    for (var i = 0; i < name.length; i += 1) {
      var code = name.charCodeAt(i);
      var ch = name.charAt(i);
      var plain = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
      if (plain) continue;
      if (ch === '_' || ch === '-' || ch === '.' || ch === '~' || ch === '*') continue;
      return true;
    }
    return false;
  }

  function tagSearchTerm(category, name) {
    var term = String(name || '');
    if (needsSearchQuoting(term)) term = '"' + term.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    var cat = String(category || '').trim().toLowerCase();
    if (!cat || cat === 'general' || cat === 'tag') return term;
    return cat + ':' + term;
  }

  function categoryOf(tag) {
    var cats = state.graphData && state.graphData.categories;
    if (cats && Object.prototype.hasOwnProperty.call(cats, tag)) return cats[tag] || 'general';
    return 'general';
  }

  function apiUrl(resource, params) {
    var base = new URL(window.location.href);
    base.search = '';
    base.hash = '';
    if (base.pathname.charAt(base.pathname.length - 1) !== '/') base.pathname += '/';
    var url = new URL(resource, base);
    if (params) {
      Object.keys(params).forEach(function (key) {
        var value = params[key];
        if (value === undefined || value === null) return;
        url.searchParams.set(key, String(value));
      });
    }
    return url.toString();
  }

  function galleryHref(query) {
    return '/?q=' + encodeURIComponent(query);
  }

  // ---------- settings persistence ----------

  function loadSettings() {
    try {
      var raw = window.localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      state.detailLevel = clampInt(saved.detailLevel, 0, DETAIL_PRESETS.length - 1, 1);
      if (typeof saved.connectionStrength === 'string' && CONNECTION_PROFILES[saved.connectionStrength]) {
        state.connectionStrength = saved.connectionStrength;
      }
      if (typeof saved.showInterLinks === 'boolean') state.showInterLinks = saved.showInterLinks;
      if (typeof saved.showLabels === 'boolean') state.showLabels = saved.showLabels;
      if (saved.panelSize === 'compact' || saved.panelSize === 'expanded') state.panelSize = saved.panelSize;
      if (Array.isArray(saved.categories)) state.categories = normalizeCategoryList(saved.categories);
    } catch (_) { /* private mode or bad JSON: keep defaults */ }
  }

  function saveSettings() {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        detailLevel: state.detailLevel,
        connectionStrength: state.connectionStrength,
        showInterLinks: state.showInterLinks,
        showLabels: state.showLabels,
        panelSize: state.panelSize,
        categories: state.categories.slice(),
      }));
    } catch (_) { /* ignore */ }
  }

  // ---------- tag category filter ----------

  function normalizeCategoryList(list) {
    var seen = {};
    var out = [];
    (list || []).forEach(function (item) {
      var name = String(item === undefined || item === null ? '' : item).trim().toLowerCase();
      if (!name || seen[name]) return;
      seen[name] = true;
      out.push(name);
    });
    out.sort();
    return out;
  }

  function sameCategoryList(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function isDefaultCategories() {
    return sameCategoryList(state.categories, DEFAULT_CATEGORIES);
  }

  function categoryOptionsView() {
    var server = state.graphData && Array.isArray(state.graphData.categoryOptions) ? state.graphData.categoryOptions : [];
    var counted = server.length > 0;
    var raw = counted ? server : FALLBACK_CATEGORIES;
    var seen = {};
    var options = [];
    raw.forEach(function (option) {
      if (!option || typeof option !== 'object') return;
      var name = String(option.name || '').trim().toLowerCase();
      if (!name || seen[name]) return;
      seen[name] = true;
      options.push({
        name: name,
        color: typeof option.color === 'string' ? option.color : '',
        tags: Math.max(0, Math.round(Number(option.tags) || 0))
      });
    });
    // A saved category the host no longer lists still filters the graph, so
    // keep a row for it until the user clears it.
    var extra = [];
    state.categories.forEach(function (name) {
      if (!seen[name]) extra.push(name);
    });
    extra.sort();
    extra.forEach(function (name) {
      options.push({ name: name, color: '', tags: 0 });
    });
    return { options: options, counted: counted };
  }

  function syncCategoryChecks() {
    if (!els.categoryOptions) return;
    var selected = {};
    state.categories.forEach(function (name) { selected[name] = true; });
    var inputs = els.categoryOptions.querySelectorAll('input[name="tag-category"]');
    for (var i = 0; i < inputs.length; i += 1) {
      inputs[i].checked = Boolean(selected[inputs[i].value]);
    }
  }

  function renderCategoryOptions() {
    if (!els.categoryOptions) return;
    var view = categoryOptionsView();
    var signature = (view.counted ? '1' : '0') + '|' + view.options.map(function (option) {
      return option.name + ':' + option.color + ':' + (view.counted ? option.tags : '');
    }).join(',');
    if (signature !== state.categorySignature) {
      state.categorySignature = signature;
      els.categoryOptions.textContent = '';
      view.options.forEach(function (option) {
        var label = el('label', 'category-option');
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.name = 'tag-category';
        input.value = option.name;
        input.addEventListener('change', function () {
          onCategoryToggle(option.name, input.checked);
        });
        label.appendChild(input);
        var dot = el('span', 'category-dot');
        if (option.color) dot.style.backgroundColor = option.color;
        label.appendChild(dot);
        label.appendChild(el('span', 'category-name', option.name));
        if (view.counted) label.appendChild(el('span', 'category-tags', String(option.tags)));
        els.categoryOptions.appendChild(label);
      });
    }
    syncCategoryChecks();
  }

  function onCategoryToggle(name, checked) {
    var next = state.categories.filter(function (item) { return item !== name; });
    if (checked) next.push(name);
    state.categories = normalizeCategoryList(next);
    saveSettings();
    updateControlsUI();
    clearSelection();
    loadGraph({ force: false });
  }

  // ---------- theme ----------

  var colorCtx = null;

  function colorToRgb(input) {
    if (!input) return null;
    try {
      if (!colorCtx) {
        var c = document.createElement('canvas');
        c.width = 1;
        c.height = 1;
        colorCtx = c.getContext('2d', { willReadFrequently: true });
      }
      colorCtx.clearRect(0, 0, 1, 1);
      colorCtx.fillStyle = '#000000';
      colorCtx.fillStyle = input;
      colorCtx.fillRect(0, 0, 1, 1);
      var d = colorCtx.getImageData(0, 0, 1, 1).data;
      if (!d || d[3] === 0) return null;
      return [d[0], d[1], d[2]];
    } catch (_) {
      return null;
    }
  }

  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) {
      var s = Math.max(0, Math.min(255, Math.round(v))).toString(16);
      return s.length === 1 ? '0' + s : s;
    }).join('');
  }

  function pickThemeColor(raw, fallback) {
    var text = String(raw || '').trim();
    var rgb = text ? colorToRgb(text) : null;
    if (rgb) return rgbToHex(rgb);
    rgb = colorToRgb(fallback);
    return rgb ? rgbToHex(rgb) : fallback;
  }

  function relativeLuminance(rgb) {
    var channels = rgb.map(function (value) {
      var s = value / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  function detectTheme() {
    var rootStyle = window.getComputedStyle(document.documentElement);
    var bgHex = pickThemeColor(rootStyle.getPropertyValue('--bg'), DEFAULT_BG);
    var accentHex = pickThemeColor(rootStyle.getPropertyValue('--accent'), DEFAULT_ACCENT);
    var palette = {
      bg: bgHex,
      input: pickThemeColor(rootStyle.getPropertyValue('--bg-input'), DEFAULT_PALETTE.input),
      surface: pickThemeColor(rootStyle.getPropertyValue('--bg-surface'), DEFAULT_PALETTE.surface),
      fg: pickThemeColor(rootStyle.getPropertyValue('--fg'), DEFAULT_PALETTE.fg),
      dim: pickThemeColor(rootStyle.getPropertyValue('--fg-dim'), DEFAULT_PALETTE.dim),
      accent: accentHex,
      link: pickThemeColor(rootStyle.getPropertyValue('--link'), DEFAULT_PALETTE.link),
      onAccent: pickThemeColor(rootStyle.getPropertyValue('--on-accent'), DEFAULT_PALETTE.onAccent),
      font: String(rootStyle.getPropertyValue('--font-mono') || '').trim() || DEFAULT_PALETTE.font
    };
    var rgb = colorToRgb(bgHex) || [14, 14, 14];
    var isDark = relativeLuminance(rgb) < 0.4;

    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    els.app.classList.toggle('is-dark', isDark);
    els.app.classList.toggle('is-light', !isDark);
    els.app.style.setProperty('--atlas-accent', accentHex);
    document.body.style.backgroundColor = bgHex;

    var prev = state.theme;
    var prevPalette = prev.palette || {};
    var changed = prev.isDark !== isDark || prev.accentHex.toLowerCase() !== accentHex.toLowerCase();
    if (!changed) {
      changed = prevPalette.bg !== palette.bg || prevPalette.input !== palette.input || prevPalette.surface !== palette.surface ||
        prevPalette.fg !== palette.fg || prevPalette.dim !== palette.dim ||
        prevPalette.link !== palette.link || prevPalette.onAccent !== palette.onAccent ||
        prevPalette.font !== palette.font;
    }
    state.theme = { isDark: isDark, accentHex: accentHex, palette: palette };
    if (changed && graph) graph.refreshTheme();
  }

  // ---------- host page chrome ----------

  // Monbooru wraps a plugin page in a strip ("tag-atlas · open in a tab"), shows
  // plugin nav entries in the plugin colour, and leaves the page sidebar empty.
  // While the atlas sits in the host page (same origin), hide that strip, let
  // this nav entry use the ordinary nav colours, and fill the sidebar with the
  // atlas tags so clicking one focuses that node in the graph.
  var hostChrome = { doc: null, root: null, list: null, count: null, empty: null, signature: '' };

  function hostParentDocument() {
    var hostWindow = null;
    try {
      if (window.parent && window.parent !== window && window.parent.location.origin === window.location.origin) hostWindow = window.parent;
    } catch (_) { hostWindow = null; }
    if (!hostWindow) return null;
    try { return hostWindow.document && hostWindow.document.head ? hostWindow.document : null; } catch (_) { return null; }
  }

  function tidyHostChrome() {
    var doc = hostParentDocument();
    if (!doc) return;
    var match = /^\/plugins\/([^/]+)\/([^/]+)\//.exec(window.location.pathname);
    if (!match) return;
    hostChrome.doc = doc;
    var styleId = 'atlas-host-chrome';
    if (!doc.getElementById(styleId)) {
      var navHref = '/p/' + match[1] + '/' + match[2] + '/';
      var link = '#nav a.nav-plugin[href="' + navHref + '"]';
      var style = doc.createElement('style');
      style.id = styleId;
      style.textContent =
        '.plugin-page-strip{display:none !important;}' +
        link + '{color:var(--fg-dim) !important;}' +
        link + ':hover,' + link + '.active{color:var(--fg) !important;}' +
        link + '.active{border-bottom-color:var(--accent) !important;}' +
        '.atlas-host-sidebar{padding:0 0 8px;}' +
        '.atlas-sidebar-header{display:flex;align-items:baseline;gap:6px;padding:3px 6px 4px 8px;}' +
        '.atlas-sidebar-title{flex:1;font-size:11px;color:var(--fg-dim);text-transform:uppercase;letter-spacing:1px;}' +
        '.atlas-sidebar-count{font-size:11px;color:var(--fg-dim);white-space:nowrap;}' +
        '.atlas-sidebar-empty{padding:2px 6px 2px 8px;font-size:12px;color:var(--fg-dim);}' +
        '.atlas-sidebar-empty[hidden]{display:none;}' +
        '.atlas-sidebar-list{display:flex;flex-direction:column;}' +
        '.atlas-sidebar-item{display:flex;align-items:center;gap:6px;width:100%;padding:2px 6px 2px 8px;border:0;background:none;color:var(--fg);font:inherit;font-size:12px;line-height:1.5;text-align:left;white-space:nowrap;overflow:hidden;cursor:pointer;}' +
        '.atlas-sidebar-item:hover{background:var(--bg-input);}' +
        '.atlas-sidebar-item:focus-visible{outline:1px solid var(--link);outline-offset:-1px;}' +
        '.atlas-sidebar-item.active{background:color-mix(in srgb, var(--accent) 26%, transparent);}' +
        '.atlas-sidebar-dot{flex:none;width:8px;height:8px;border-radius:50%;}' +
        '.atlas-sidebar-name{flex:1;overflow:hidden;text-overflow:ellipsis;}' +
        '.atlas-sidebar-item .atlas-sidebar-count{flex:none;min-width:4ch;text-align:right;font-size:11px;color:var(--fg-dim);}';
      doc.head.appendChild(style);
    }
    ensureHostSidebar();
  }

  function ensureHostSidebar() {
    var doc = hostChrome.doc;
    if (!doc) return null;
    var inner = doc.getElementById('sidebar-inner');
    if (!inner) return null;
    var root = doc.getElementById('atlas-host-sidebar');
    if (root && root.parentNode === inner) {
      hostChrome.root = root;
      hostChrome.list = root.querySelector('.atlas-sidebar-list');
      hostChrome.count = root.querySelector('.atlas-sidebar-header .atlas-sidebar-count');
      hostChrome.empty = root.querySelector('.atlas-sidebar-empty');
      return root;
    }
    if (root) root.parentNode.removeChild(root);
    root = doc.createElement('div');
    root.id = 'atlas-host-sidebar';
    root.className = 'atlas-host-sidebar';
    var header = doc.createElement('div');
    header.className = 'atlas-sidebar-header';
    var title = doc.createElement('span');
    title.className = 'atlas-sidebar-title';
    title.textContent = 'Tag Atlas';
    var count = doc.createElement('span');
    count.className = 'atlas-sidebar-count';
    header.appendChild(title);
    header.appendChild(count);
    var empty = doc.createElement('div');
    empty.className = 'atlas-sidebar-empty';
    empty.textContent = 'Loading tags…';
    var list = doc.createElement('div');
    list.className = 'atlas-sidebar-list';
    list.setAttribute('role', 'list');
    root.appendChild(header);
    root.appendChild(empty);
    root.appendChild(list);
    inner.appendChild(root);
    hostChrome.root = root;
    hostChrome.list = list;
    hostChrome.count = count;
    hostChrome.empty = empty;
    hostChrome.signature = '';
    return root;
  }

  function renderHostSidebar() {
    var root = ensureHostSidebar();
    if (!root) return;
    var doc = hostChrome.doc;
    var nodes = state.graphData && Array.isArray(state.graphData.nodes) ? state.graphData.nodes.slice() : [];
    nodes.sort(function (a, b) {
      var diff = (Number(b.count) || 0) - (Number(a.count) || 0);
      return diff !== 0 ? diff : String(a.id).localeCompare(String(b.id));
    });
    var signature = nodes.map(function (n) { return n.id + ':' + n.count + ':' + n.color; }).join('|');
    if (signature !== hostChrome.signature) {
      hostChrome.signature = signature;
      while (hostChrome.list.firstChild) hostChrome.list.removeChild(hostChrome.list.firstChild);
      for (var i = 0; i < nodes.length; i++) {
        (function (node) {
          var name = String(node.id);
          var item = doc.createElement('button');
          item.type = 'button';
          item.className = 'atlas-sidebar-item';
          item.setAttribute('role', 'listitem');
          item.setAttribute('data-atlas-tag', name);
          item.setAttribute('aria-label', '#' + name + ', ' + node.count + ' items');
          var dot = doc.createElement('span');
          dot.className = 'atlas-sidebar-dot';
          dot.style.background = node.color || 'var(--fg-dim)';
          var label = doc.createElement('span');
          label.className = 'atlas-sidebar-name';
          label.textContent = '#' + name;
          var num = doc.createElement('span');
          num.className = 'atlas-sidebar-count';
          num.textContent = String(node.count);
          item.appendChild(dot);
          item.appendChild(label);
          item.appendChild(num);
          item.addEventListener('click', function () { selectTag(name); });
          hostChrome.list.appendChild(item);
        })(nodes[i]);
      }
      hostChrome.empty.hidden = nodes.length > 0;
      if (!nodes.length) {
        hostChrome.empty.textContent = state.fetching ? 'Loading tags…' : (state.error ? 'Tags unavailable.' : 'No tags in this view.');
      }
      hostChrome.count.textContent = nodes.length + (nodes.length === 1 ? ' tag' : ' tags');
    }
    updateHostSidebarSelection(false);
  }

  function updateHostSidebarSelection(reveal) {
    var root = hostChrome.root;
    if (!root || !root.isConnected) return;
    var selected = state.selection && state.selection.kind === 'tag' ? state.selection.tag : null;
    var items = root.querySelectorAll('.atlas-sidebar-item');
    var activeItem = null;
    for (var i = 0; i < items.length; i++) {
      var on = selected !== null && items[i].getAttribute('data-atlas-tag') === selected;
      items[i].classList.toggle('active', on);
      if (on) {
        items[i].setAttribute('aria-current', 'true');
        activeItem = items[i];
      } else {
        items[i].removeAttribute('aria-current');
      }
    }
    if (reveal && activeItem && root.offsetParent !== null) {
      try { activeItem.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    }
  }

  // ---------- graph data ----------

  function graphParams() {
    var preset = DETAIL_PRESETS[state.detailLevel];
    var profile = CONNECTION_PROFILES[state.connectionStrength];
    return {
      minTagCount: preset.minTagCount,
      minWeight: GRAPH_MIN_WEIGHT,
      maxNodes: MAP_MAX_NODES,
      scopePct: preset.scopePct,
      scopeMin: preset.floor,
      scopeMinPct: preset.floorCap,
      megaTagPct: 0.35,
      pmiThreshold: 0.5,
      minScore: profile.minScore,
      maxDegree: profile.maxDegree,
      // Always sent, even as an empty string: the server reads an absent
      // "categories" as its defaults, which is not the same as "none ticked".
      categories: state.categories.join(','),
    };
  }

  function loadGraph(options) {
    var force = Boolean(options && options.force);
    if (state.fetchController) state.fetchController.abort();
    var controller = new AbortController();
    state.fetchController = controller;
    var seq = state.requestSeq + 1;
    state.requestSeq = seq;

    var params = graphParams();
    if (force) params.refresh = '1';

    state.fetching = true;
    state.error = null;
    updateLayers();
    updateToolbar();

    fetch(apiUrl('api/graph', params), { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(function (response) {
        return response.json().catch(function () { return null; }).then(function (body) {
          return { ok: response.ok, status: response.status, body: body };
        });
      })
      .then(function (result) {
        if (seq !== state.requestSeq) return;
        state.fetchController = null;
        state.fetching = false;
        if (!result.ok || !result.body || !Array.isArray(result.body.nodes)) {
          state.error = (result.body && typeof result.body.error === 'string' && result.body.error) ||
            'The tag atlas could not be loaded (HTTP ' + result.status + ').';
        } else {
          state.error = null;
          applyGraph(result.body);
        }
        updateLayers();
        updateToolbar();
        renderHostSidebar();
      })
      .catch(function (err) {
        if (seq !== state.requestSeq) return;
        if (err && err.name === 'AbortError') return;
        state.fetchController = null;
        state.fetching = false;
        state.error = 'The tag atlas could not be loaded. Check that Monbooru is running, then try again.';
        updateLayers();
        updateToolbar();
        renderHostSidebar();
      });
  }

  function applyGraph(data) {
    var nodes = Array.isArray(data.nodes) ? data.nodes : [];
    var safe = {
      version: data.version || 0,
      generatedAt: data.generatedAt || '',
      nodes: nodes,
      links: Array.isArray(data.links) ? data.links : [],
      interLinks: Array.isArray(data.interLinks) ? data.interLinks : [],
      clusters: Array.isArray(data.clusters) ? data.clusters : [],
      stats: data.stats || null,
      categories: data.categories && typeof data.categories === 'object' ? data.categories : {},
      categoryOptions: Array.isArray(data.categoryOptions) ? data.categoryOptions : [],
    };
    state.graphData = safe;
    state.stats = safe.stats;
    renderCategoryOptions();
    updateControlsUI();

    var hasNodes = nodes.length > 0;
    els.stage.hidden = !hasNodes;
    if (!graph) graph = createGraph();
    state.appliedMinWeight = currentClampedMinWeight();
    graph.setData(safe);

    updateLayers();
    if (state.selection) {
      refreshPanelMeta();
      refreshNeighbors();
    }
    if (state.searchQuery.trim()) renderSearchResults();
    renderHostSidebar();
  }

  // ---------- graph instance ----------

  function handleVisibleCounts(counts) {
    state.visibleCounts = {
      nodes: Number(counts && counts.nodes) || 0,
      links: Number(counts && counts.links) || 0,
      maxWeight: Math.max(1, Number(counts && counts.maxWeight) || 1),
    };
    updateCountsText();
    updateMinWeightUI();
    var clamped = currentClampedMinWeight();
    // The slider's range can shrink after a rebuild with lighter or heavier data;
    // feed the clamped value back to the simulation so the shown slider is truthful.
    if (graph && clamped !== state.appliedMinWeight) {
      state.appliedMinWeight = clamped;
      graph.setMinWeight(clamped);
    }
  }

  function createGraph() {
    return window.AtlasGraph.create({
      canvas: els.canvas,
      container: els.stage,
      tooltip: els.tooltip,
      getTheme: function () { return state.theme; },
      onSelectTag: function (tag) { selectTag(tag); },
      onSelectLink: function (source, target) { selectLink(source, target); },
      onClearSelection: function () { clearSelection(); },
      onVisibleCountsChange: handleVisibleCounts,
      showInterLinks: state.showInterLinks,
      showLabels: state.showLabels,
      minWeight: state.minWeight,
      physicsRunning: state.physicsRunning,
    });
  }

  // ---------- top-level UI state ----------

  function maxSliderWeight() {
    return Math.min(Math.max(state.visibleCounts.maxWeight, 10), 50);
  }

  function currentClampedMinWeight() {
    return Math.min(state.minWeight, maxSliderWeight());
  }

  function updateCountsText() {
    var c = state.visibleCounts;
    els.counts.textContent = c.nodes + ' ' + (c.nodes === 1 ? 'tag' : 'tags') + ' · ' +
      c.links + ' ' + (c.links === 1 ? 'link' : 'links');
  }

  function updateMinWeightUI() {
    var max = maxSliderWeight();
    var clamped = currentClampedMinWeight();
    els.minWeight.max = String(max);
    els.minWeight.value = String(clamped);
    els.minWeightValue.textContent = clamped + '+';
    if (els.minWeightMax) els.minWeightMax.textContent = String(max);
    if (els.minWeightHint) {
      els.minWeightHint.textContent = clamped <= 1
        ? 'Shows every line, even when only one image has both tags.'
        : 'Hides lines where fewer than ' + clamped + ' images have both tags.';
    }
    // Fill the track up to the thumb (see #min-weight in atlas.css).
    var pct = max > 1 ? ((clamped - 1) / (max - 1)) * 100 : 0;
    els.minWeight.style.setProperty('--pct', pct.toFixed(1) + '%');
  }

  function updateLayers() {
    var hasGraph = Boolean(state.graphData);
    var fetchingFirst = state.fetching && !hasGraph;
    els.loadingLayer.hidden = !fetchingFirst;
    var failedFirst = Boolean(state.error) && !hasGraph;
    els.errorLayer.hidden = !failedFirst;
    if (failedFirst) els.errorText.textContent = state.error;
    var showEmpty = !fetchingFirst && !failedFirst && hasGraph && state.graphData.nodes.length === 0;
    els.emptyLayer.hidden = !showEmpty;
    if (showEmpty && els.emptyTitle) {
      var noCategories = state.categories.length === 0;
      els.emptyTitle.textContent = noCategories
        ? 'No tag categories selected'
        : 'No tag relationships found at this detail level';
      if (els.emptyBroaden) els.emptyBroaden.hidden = noCategories;
    }
  }

  function updateToolbar() {
    els.btnPause.classList.toggle('is-paused', !state.physicsRunning);
    var pauseLabel = state.physicsRunning ? 'Pause physics' : 'Resume physics';
    els.btnPause.title = pauseLabel;
    els.btnPause.setAttribute('aria-label', pauseLabel);
    var refreshIcon = els.btnRefresh.querySelector('svg');
    if (refreshIcon) refreshIcon.classList.toggle('spin', state.fetching);
    els.btnRefresh.setAttribute('aria-busy', state.fetching ? 'true' : 'false');
  }

  function setHintbarOpen(open) {
    if (!els.hintbar || !els.btnInfo) return;
    els.hintbar.hidden = !open;
    els.btnInfo.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // How many tags a preset asks for on the current library: scopePct of the
  // mappable pool, raised to its floor (capped at floorCap of the pool) and
  // capped by the atlas ceiling. Mirrors the server's BuildTagNetworkGraph.
  function presetTarget(preset) {
    var mappable = state.stats ? Number(state.stats.mappableTags) || 0 : 0;
    if (mappable < 1) return 0;
    var floor = preset.floor || 0;
    if (preset.floorCap > 0) floor = Math.min(floor, Math.ceil(mappable * preset.floorCap));
    var target = Math.ceil(mappable * preset.scopePct);
    target = Math.max(target, floor);
    target = Math.min(target, MAP_MAX_NODES);
    if (preset.scopePct < 1) target = Math.min(target, mappable - 1);
    target = Math.max(1, Math.min(target, MAP_MAX_NODES));
    return target;
  }

  function presetDescription(preset) {
    var mappable = state.stats ? Number(state.stats.mappableTags) || 0 : 0;
    if (mappable < 1) return preset.fallback;
    return preset.description
      .replace('{n}', String(presetTarget(preset)))
      .replace('{m}', String(mappable));
  }

  function setRadio(group, value) {
    if (!group) return;
    var input = group.querySelector('input[value="' + value + '"]');
    if (input) input.checked = true;
  }

  function filtersChanged() {
    return state.detailLevel !== 1 ||
      state.connectionStrength !== 'balanced' ||
      state.minWeight !== GRAPH_MIN_WEIGHT ||
      !state.showLabels ||
      !state.showInterLinks ||
      !isDefaultCategories();
  }

  function updateResetState() {
    if (els.controlsReset) els.controlsReset.disabled = !filtersChanged();
  }

  function updateControlsUI() {
    els.controlsPanel.hidden = !state.controlsOpen;
    els.filtersToggle.setAttribute('aria-expanded', state.controlsOpen ? 'true' : 'false');
    setRadio(els.detailOptions, String(state.detailLevel));
    setRadio(els.strengthOptions, state.connectionStrength);
    els.detailHint.textContent = presetDescription(DETAIL_PRESETS[state.detailLevel]);
    els.strengthHint.textContent = CONNECTION_PROFILES[state.connectionStrength].description;
    els.toggleLabels.checked = state.showLabels;
    els.toggleBridges.checked = state.showInterLinks;
    if (els.categoryHint) {
      var noCategories = state.categories.length === 0;
      els.categoryHint.hidden = !noCategories;
      els.categoryHint.textContent = noCategories
        ? 'No categories ticked, so the atlas stays empty.'
        : '';
    }
    syncCategoryChecks();
    updateResetState();
    updateMinWeightUI();
  }

  function resetFilters() {
    var graphDirty = state.detailLevel !== 1 || state.connectionStrength !== 'balanced' || !isDefaultCategories();
    state.detailLevel = 1;
    state.connectionStrength = 'balanced';
    state.minWeight = GRAPH_MIN_WEIGHT;
    state.showLabels = true;
    state.showInterLinks = true;
    state.categories = DEFAULT_CATEGORIES.slice();
    saveSettings();
    renderCategoryOptions();
    updateControlsUI();
    if (graph) {
      graph.setShowLabels(state.showLabels);
      graph.setShowInterLinks(state.showInterLinks);
      var clamped = currentClampedMinWeight();
      if (clamped !== state.appliedMinWeight) {
        state.appliedMinWeight = clamped;
        graph.setMinWeight(clamped);
      }
    }
    refreshNeighbors();
    if (graphDirty) {
      clearSelection();
      loadGraph({ force: false });
    }
  }

  // ---------- selection ----------

  function sameSelection(a, b) {
    if (!a || !b) return a === b;
    if (a.kind !== b.kind) return false;
    if (a.kind === 'tag') return a.tag === b.tag;
    return (a.source === b.source && a.target === b.target) || (a.source === b.target && a.target === b.source);
  }

  function applySelection(next) {
    var unchanged = Boolean(next) && Boolean(panel.root) && sameSelection(state.selection, next);
    state.searchQuery = '';
    state.searchOpen = false;
    state.searchActive = -1;
    els.searchInput.value = '';
    renderSearchResults();
    updateSearchUI();
    if (unchanged) {
      // Re-selecting what is already open (for example the active neighbour chip)
      // should not restart the drawer's image pages.
      state.selection = next;
      updateHostSidebarSelection(true);
      return;
    }
    state.selection = next;
    if (graph) graph.setSelection(next);
    updateHostSidebarSelection(true);
    renderPanel();
  }

  function selectTag(tag) {
    applySelection(tag ? { kind: 'tag', tag: tag } : null);
  }

  function selectLink(source, target) {
    applySelection({ kind: 'link', source: source, target: target });
  }

  function clearSelection() {
    applySelection(null);
  }

  // ---------- search ----------

  function searchResults() {
    var query = state.searchQuery.trim().toLowerCase();
    if (!query || !state.graphData) return [];
    return state.graphData.nodes
      .filter(function (node) { return String(node.id).toLowerCase().indexOf(query) !== -1; })
      .sort(function (a, b) {
        var aStarts = String(a.id).toLowerCase().indexOf(query) === 0 ? 0 : 1;
        var bStarts = String(b.id).toLowerCase().indexOf(query) === 0 ? 0 : 1;
        return aStarts - bStarts || b.count - a.count;
      })
      .slice(0, 8);
  }

  function updateSearchUI() {
    var hasQuery = state.searchQuery.length > 0;
    els.searchClear.hidden = !hasQuery;
    var show = hasQuery && state.searchQuery.trim().length > 0 && state.searchOpen;
    els.searchResults.hidden = !show;
  }

  function renderSearchResults() {
    var results = searchResults();
    if (state.searchActive >= results.length) state.searchActive = results.length - 1;
    els.searchResults.textContent = '';
    if (results.length === 0) {
      if (state.searchQuery.trim()) els.searchResults.appendChild(el('p', 'search-empty', 'No visible tag matches this search.'));
    } else {
      results.forEach(function (node, index) {
        var button = el('button', 'search-result');
        button.type = 'button';
        button.setAttribute('role', 'option');
        button.dataset.index = String(index);
        if (index === state.searchActive) button.classList.add('is-active');
        var main = el('span', 'search-result-main');
        var dot = el('span', 'search-dot');
        dot.style.backgroundColor = node.color || '#a09898';
        main.appendChild(dot);
        main.appendChild(el('span', 'search-name', '#' + node.id));
        button.appendChild(main);
        button.appendChild(el('span', 'search-count', Number(node.count || 0).toLocaleString()));
        button.addEventListener('click', function () { selectTag(node.id); });
        els.searchResults.appendChild(button);
      });
    }
    updateSearchUI();
  }

  function moveSearchActive(delta) {
    var results = searchResults();
    if (results.length === 0) return;
    var next = state.searchActive + delta;
    if (next < 0) next = results.length - 1;
    if (next >= results.length) next = 0;
    state.searchActive = next;
    renderSearchResults();
    var active = els.searchResults.querySelector('.search-result.is-active');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  }

  function clearSearch() {
    state.searchQuery = '';
    state.searchActive = -1;
    els.searchInput.value = '';
    renderSearchResults();
    updateSearchUI();
  }

  // ---------- neighbours strip ----------

  function selectedTagNeighbors() {
    var selection = state.selection;
    if (!selection || selection.kind !== 'tag' || !state.graphData) return [];
    var selected = selection.tag;
    var minWeight = currentClampedMinWeight();
    var nodeColorById = new Map();
    state.graphData.nodes.forEach(function (n) { nodeColorById.set(n.id, n.color); });
    var allLinks = state.showInterLinks
      ? state.graphData.links.concat(state.graphData.interLinks)
      : state.graphData.links;
    var neighbors = new Map();
    for (var i = 0; i < allLinks.length; i += 1) {
      var link = allLinks[i];
      if (link.weight < minWeight) continue;
      // The graph engine's force links point at node objects; plain copies or
      // unlinked data still carry tag names. Accept either shape.
      var source = link.source && typeof link.source === 'object' ? link.source.id : link.source;
      var target = link.target && typeof link.target === 'object' ? link.target.id : link.target;
      var other = null;
      if (source === selected) other = target;
      else if (target === selected) other = source;
      if (other === null || other === undefined) continue;
      var existing = neighbors.get(other);
      if (!existing || link.weight > existing.weight) {
        neighbors.set(other, { tag: other, weight: link.weight, color: nodeColorById.get(other) });
      }
    }
    return Array.from(neighbors.values()).sort(function (a, b) { return b.weight - a.weight; });
  }

  function refreshNeighbors() {
    if (!panel.root || !panel.neighbors) return;
    var selection = state.selection;
    var neighbors = selection && selection.kind === 'tag' ? selectedTagNeighbors() : [];
    panel.neighbors.textContent = '';
    if (neighbors.length === 0) {
      panel.neighbors.hidden = true;
      return;
    }
    panel.neighbors.hidden = false;
    var head = el('div', 'neighbors-head');
    head.appendChild(el('span', 'neighbors-title', 'Strongest connections'));
    head.appendChild(el('span', 'neighbors-hint', 'Click to view shared images'));
    panel.neighbors.appendChild(head);
    var list = el('div', 'neighbor-list');
    neighbors.slice(0, 10).forEach(function (neighbor) {
      var chip = el('button', 'neighbor-chip');
      chip.type = 'button';
      chip.title = '#' + neighbor.tag + ' · ' + neighbor.weight.toLocaleString() + ' shared';
      if (neighbor.color) {
        var dot = el('span', 'neighbor-dot');
        dot.style.backgroundColor = neighbor.color;
        chip.appendChild(dot);
      }
      chip.appendChild(el('span', 'neighbor-name', '#' + neighbor.tag));
      chip.appendChild(el('span', 'neighbor-weight', neighbor.weight.toLocaleString()));
      chip.addEventListener('click', function () { selectLink(selection.tag, neighbor.tag); });
      list.appendChild(chip);
    });
    panel.neighbors.appendChild(list);
  }

  // ---------- photo drawer ----------

  function closePanelRequests() {
    panel.seq += 1;
    if (panel.controller) {
      panel.controller.abort();
      panel.controller = null;
    }
    if (panel.observer) {
      panel.observer.disconnect();
      panel.observer = null;
    }
  }

  function resetPanelState() {
    panel.loading = false;
    panel.loadingMore = false;
    panel.error = null;
    panel.photos = [];
    panel.total = 0;
    panel.page = 0;
    panel.hasMore = false;
    panel.root = null;
    panel.meta = null;
    panel.body = null;
    panel.stateBox = null;
    panel.masonry = null;
    panel.more = null;
    panel.moreText = null;
    panel.moreBtn = null;
    panel.sentinel = null;
    panel.neighbors = null;
  }

  function renderPanel() {
    closePanelRequests();
    resetPanelState();
    var selection = state.selection;
    if (!selection) {
      els.panel.hidden = true;
      els.panel.classList.remove('is-expanded');
      els.panel.textContent = '';
      return;
    }

    var expanded = state.panelSize === 'expanded';
    els.panel.hidden = false;
    els.panel.classList.toggle('is-expanded', expanded);
    els.panel.textContent = '';
    els.panel.scrollTop = 0;
    // Mark the drawer live before its sections are built: refreshNeighbors()
    // and later async pages rely on panel.root pointing at the panel element.
    panel.root = els.panel;

    // ----- header -----
    var head = el('div', 'panel-head');
    var headMain = el('div', 'panel-head-main');
    if (selection.kind === 'tag') {
      var eyebrow = el('div', 'panel-eyebrow');
      eyebrow.appendChild(svgIcon('i-tag'));
      eyebrow.appendChild(el('span', null, 'Selected tag'));
      headMain.appendChild(eyebrow);
      headMain.appendChild(el('h2', 'panel-title', '#' + selection.tag));
    } else {
      var linkEyebrow = el('div', 'panel-eyebrow is-link');
      linkEyebrow.appendChild(svgIcon('i-link'));
      linkEyebrow.appendChild(el('span', null, 'Images matching both tags'));
      headMain.appendChild(linkEyebrow);
      var pair = el('div', 'panel-pair');
      var chipA = el('button', 'pair-chip', '#' + selection.source);
      chipA.type = 'button';
      chipA.addEventListener('click', function () { selectTag(selection.source); });
      var plus = el('span', 'pair-plus', '+');
      var chipB = el('button', 'pair-chip', '#' + selection.target);
      chipB.type = 'button';
      chipB.addEventListener('click', function () { selectTag(selection.target); });
      pair.appendChild(chipA);
      pair.appendChild(plus);
      pair.appendChild(chipB);
      headMain.appendChild(pair);
    }
    panel.meta = el('p', 'panel-meta', '');
    headMain.appendChild(panel.meta);
    head.appendChild(headMain);

    var headActions = el('div', 'panel-head-actions');
    var segmented = el('div', 'segmented');
    segmented.setAttribute('role', 'group');
    segmented.setAttribute('aria-label', 'Sidebar layout');
    var compactBtn = el('button', 'seg-btn');
    compactBtn.type = 'button';
    compactBtn.setAttribute('aria-pressed', expanded ? 'false' : 'true');
    compactBtn.appendChild(svgIcon('i-minimize'));
    compactBtn.appendChild(el('span', null, 'Compact'));
    compactBtn.addEventListener('click', function () { setPanelSize('compact'); });
    var expandedBtn = el('button', 'seg-btn');
    expandedBtn.type = 'button';
    expandedBtn.setAttribute('aria-pressed', expanded ? 'true' : 'false');
    expandedBtn.appendChild(svgIcon('i-maximize'));
    expandedBtn.appendChild(el('span', null, 'Expanded'));
    expandedBtn.addEventListener('click', function () { setPanelSize('expanded'); });
    segmented.appendChild(compactBtn);
    segmented.appendChild(expandedBtn);
    headActions.appendChild(segmented);
    var closeBtn = el('button', 'panel-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close panel');
    closeBtn.textContent = '[x]';
    closeBtn.addEventListener('click', function () { clearSelection(); });
    headActions.appendChild(closeBtn);
    head.appendChild(headActions);
    els.panel.appendChild(head);

    // ----- action bar -----
    var actionbar = el('div', 'panel-actionbar');
    actionbar.appendChild(el('span', 'panel-action-label', selection.kind === 'tag' ? 'Items with this tag' : 'Matching both tags'));
    var openLink = el('a', 'panel-open');
    openLink.target = '_top';
    if (selection.kind === 'tag') {
      openLink.href = galleryHref(tagSearchTerm(categoryOf(selection.tag), selection.tag));
      openLink.appendChild(el('span', null, 'Browse tag'));
    } else {
      openLink.href = galleryHref(
        tagSearchTerm(categoryOf(selection.source), selection.source) + ' ' +
        tagSearchTerm(categoryOf(selection.target), selection.target)
      );
      openLink.appendChild(el('span', null, 'Open in gallery'));
    }
    openLink.appendChild(svgIcon('i-external'));
    actionbar.appendChild(openLink);
    els.panel.appendChild(actionbar);

    // ----- strongest connections (tag selection only) -----
    panel.neighbors = el('div', 'neighbors');
    panel.neighbors.hidden = true;
    els.panel.appendChild(panel.neighbors);
    refreshNeighbors();

    // ----- body -----
    panel.body = el('div', 'panel-body');
    panel.stateBox = el('div', 'panel-state');
    panel.stateBox.hidden = true;
    panel.masonry = el('div', 'masonry');
    panel.masonry.hidden = true;
    panel.more = el('div', 'panel-more');
    panel.more.hidden = true;
    panel.moreText = el('div', 'loading-more', 'Loading more…');
    panel.moreText.hidden = true;
    panel.moreBtn = el('button', 'load-more-btn', 'Load more');
    panel.moreBtn.type = 'button';
    panel.moreBtn.addEventListener('click', function () { loadMore(); });
    panel.moreBtn.hidden = true;
    panel.more.appendChild(panel.moreText);
    panel.more.appendChild(panel.moreBtn);
    panel.sentinel = el('div', 'load-sentinel');
    panel.sentinel.setAttribute('aria-hidden', 'true');
    panel.body.appendChild(panel.stateBox);
    panel.body.appendChild(panel.masonry);
    panel.body.appendChild(panel.more);
    panel.body.appendChild(panel.sentinel);
    els.panel.appendChild(panel.body);

    if (typeof IntersectionObserver === 'function') {
      panel.observer = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i += 1) {
          if (entries[i].isIntersecting) { loadMore(); break; }
        }
      }, { root: panel.body, rootMargin: '200px' });
      panel.observer.observe(panel.sentinel);
    }

    panel.loading = true;
    refreshPanelMeta();
    renderPanelState();
    fetchPanelPage(1, false);
  }

  function setPanelSize(size) {
    if (state.panelSize === size) return;
    state.panelSize = size;
    saveSettings();
    var expanded = size === 'expanded';
    els.panel.classList.toggle('is-expanded', expanded);
    if (panel.root) {
      var buttons = panel.root.querySelectorAll('.seg-btn');
      for (var i = 0; i < buttons.length; i += 1) {
        buttons[i].setAttribute('aria-pressed', String(
          (i === 0 && !expanded) || (i === 1 && expanded)
        ));
      }
    }
  }

  function selectionTotal() {
    var selection = state.selection;
    if (!selection) return 0;
    if (selection.kind === 'tag') {
      var nodes = state.graphData ? state.graphData.nodes : [];
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].id === selection.tag) return Number(nodes[i].count) || 0;
      }
      return 0;
    }
    return panel.total;
  }

  function refreshPanelMeta() {
    if (!panel.meta || !state.selection) return;
    // A tag's total is already known from the graph, but the counting line is
    // still shown while its first page is on its way.
    var counting = panel.loading && panel.photos.length === 0;
    if (counting) {
      panel.meta.textContent = 'Counting matching items…';
      return;
    }
    var total = selectionTotal();
    panel.meta.textContent = total.toLocaleString() + ' ' + (total === 1 ? 'item' : 'items') + ' in library';
  }

  function emptyMessage() {
    return state.selection && state.selection.kind === 'link'
      ? 'No photos found matching both tags.'
      : 'No photos found for this tag.';
  }

  function renderPanelState() {
    if (!panel.stateBox) return;
    var box = panel.stateBox;
    box.textContent = '';
    box.classList.remove('is-error');
    var hasPhotos = panel.photos.length > 0;

    if (panel.error) {
      box.hidden = false;
      box.classList.add('is-error');
      box.appendChild(el('p', null, panel.error));
      var retry = el('button', 'retry-btn', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', function () {
        panel.error = null;
        if (panel.photos.length === 0) {
          panel.loading = true;
          refreshPanelMeta();
          renderPanelState();
          updateMore();
          fetchPanelPage(1, false);
        } else {
          loadMore(true);
        }
      });
      box.appendChild(retry);
      panel.masonry.hidden = !hasPhotos;
      return;
    }

    if (panel.loading && !hasPhotos) {
      box.hidden = false;
      box.textContent = 'Loading photos…';
      panel.masonry.hidden = true;
      return;
    }

    if (!hasPhotos) {
      box.hidden = false;
      box.textContent = emptyMessage();
      panel.masonry.hidden = true;
      return;
    }

    box.hidden = true;
    panel.masonry.hidden = false;
  }

  function updateMore() {
    if (!panel.more) return;
    var hasPhotos = panel.photos.length > 0;
    panel.more.hidden = !hasPhotos;
    if (!hasPhotos) return;
    panel.moreText.hidden = !panel.loadingMore;
    var showButton = !panel.loadingMore && panel.hasMore && !panel.error;
    panel.moreBtn.hidden = !showButton;
  }

  function maybeAutoLoadMore() {
    if (!panel.sentinel || !panel.body || !state.selection) return;
    if (!panel.hasMore || panel.loading || panel.loadingMore || panel.error) return;
    var rootRect = panel.body.getBoundingClientRect();
    var sentinelRect = panel.sentinel.getBoundingClientRect();
    if (sentinelRect.top <= rootRect.bottom + 200) loadMore();
  }

  function imagesRequestUrl(pageNumber) {
    var selection = state.selection;
    var params = { page: pageNumber };
    if (selection.kind === 'tag') {
      params.tag = selection.tag;
      params.category = categoryOf(selection.tag);
    } else {
      params.a = selection.source;
      params.ca = categoryOf(selection.source);
      params.b = selection.target;
      params.cb = categoryOf(selection.target);
    }
    return apiUrl('api/images', params);
  }

  function fetchPanelPage(pageNumber, append, force) {
    if (!state.selection) return;
    if (append && (panel.loading || panel.loadingMore)) return;
    if (append && !panel.hasMore && !force) return;
    var seq = panel.seq;
    var url = imagesRequestUrl(pageNumber);
    var controller = new AbortController();
    panel.controller = controller;
    panel.error = null;

    if (append) {
      panel.loadingMore = true;
      updateMore();
      renderPanelState();
    } else {
      panel.loading = true;
      refreshPanelMeta();
      renderPanelState();
      updateMore();
    }

    fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(function (response) {
        return response.json().catch(function () { return null; }).then(function (body) {
          return { ok: response.ok, status: response.status, body: body };
        });
      })
      .then(function (result) {
        if (seq !== panel.seq) return;
        panel.controller = null;
        if (!result.ok || !result.body || !Array.isArray(result.body.images)) {
          throw new Error((result.body && typeof result.body.error === 'string' && result.body.error) ||
            'The images could not be loaded (HTTP ' + result.status + ').');
        }
        var images = result.body.images;
        var total = Number(result.body.total) || 0;
        panel.loading = false;
        panel.loadingMore = false;
        panel.error = null;
        panel.page = pageNumber;
        panel.total = total;
        panel.photos = append ? panel.photos.concat(images) : images;
        panel.hasMore = images.length > 0 && panel.photos.length < panel.total;
        refreshPanelMeta();
        renderPanelState();
        appendPhotos(images);
        updateMore();
        maybeAutoLoadMore();
      })
      .catch(function (err) {
        if (seq !== panel.seq) return;
        if (err && err.name === 'AbortError') return;
        panel.controller = null;
        panel.loading = false;
        panel.loadingMore = false;
        panel.error = (err && err.message) || 'The images could not be loaded.';
        refreshPanelMeta();
        renderPanelState();
        updateMore();
      });
  }

  function loadMore(force) {
    if (!state.selection) return;
    if (panel.loading || panel.loadingMore) return;
    if (panel.error && !force) return;
    if (!panel.hasMore && !force) return;
    fetchPanelPage(panel.page + 1, true, Boolean(force));
  }

  function appendPhotos(images) {
    if (!panel.masonry || images.length === 0) return;
    var selection = state.selection;
    for (var i = 0; i < images.length; i += 1) {
      var image = images[i];
      var item = el('div', 'masonry-item');
      var link = el('a', 'photo-thumb');
      link.href = '/images/' + encodeURIComponent(String(image.id));
      link.target = '_top';
      link.title = image.name || ('Image ' + image.id);
      var ratio = image.width > 0 && image.height > 0 ? image.width / image.height : 1;
      link.style.aspectRatio = String(ratio);
      var img = document.createElement('img');
      img.src = image.thumbnail || ('/thumbnails/' + encodeURIComponent(gallery) + '/' + encodeURIComponent(String(image.id)) + '.jpg');
      img.alt = image.name || ('Image ' + image.id);
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      img.addEventListener('error', function () {
        if (this.dataset.failed) return;
        this.dataset.failed = '1';
        var missing = el('div', 'thumb-missing', 'Preview unavailable');
        if (this.parentNode) this.parentNode.replaceChild(missing, this);
      });
      link.appendChild(img);
      if (image.name) {
        var caption = el('div', 'photo-caption');
        caption.appendChild(el('p', null, image.name));
        link.appendChild(caption);
      }
      if (selection) link.setAttribute('data-selection', selection.kind);
      item.appendChild(link);
      panel.masonry.appendChild(item);
    }
  }

  // ---------- wiring ----------

  function buildOption(name, value, label) {
    var wrap = document.createElement('label');
    wrap.className = 'opt';
    var input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = value;
    var text = document.createElement('span');
    text.textContent = label;
    wrap.appendChild(input);
    wrap.appendChild(text);
    return wrap;
  }

  function populateControls() {
    DETAIL_PRESETS.forEach(function (preset, index) {
      els.detailOptions.appendChild(buildOption('detail-level', String(index), preset.label));
    });
    Object.keys(CONNECTION_PROFILES).forEach(function (key) {
      els.strengthOptions.appendChild(buildOption('connection-strength', key, CONNECTION_PROFILES[key].label));
    });
  }

  function changeGraphSettings(patch) {
    if (Object.prototype.hasOwnProperty.call(patch, 'detailLevel')) state.detailLevel = patch.detailLevel;
    if (Object.prototype.hasOwnProperty.call(patch, 'connectionStrength')) state.connectionStrength = patch.connectionStrength;
    saveSettings();
    updateControlsUI();
    clearSelection();
    loadGraph({ force: false });
  }

  function bindEvents() {
    els.filtersToggle.addEventListener('click', function () {
      state.controlsOpen = !state.controlsOpen;
      updateControlsUI();
    });

    els.detailOptions.addEventListener('change', function (event) {
      if (!event.target || event.target.name !== 'detail-level') return;
      changeGraphSettings({ detailLevel: clampInt(event.target.value, 0, DETAIL_PRESETS.length - 1, 1) });
    });
    els.strengthOptions.addEventListener('change', function (event) {
      if (!event.target || event.target.name !== 'connection-strength') return;
      var value = event.target.value;
      if (!CONNECTION_PROFILES[value]) return;
      changeGraphSettings({ connectionStrength: value });
    });
    els.controlsReset.addEventListener('click', resetFilters);

    els.minWeight.addEventListener('input', function () {
      var value = clampInt(els.minWeight.value, 1, maxSliderWeight(), 1);
      if (value === state.minWeight) return;
      state.minWeight = value;
      updateMinWeightUI();
      updateResetState();
      var clamped = currentClampedMinWeight();
      if (graph && clamped !== state.appliedMinWeight) {
        state.appliedMinWeight = clamped;
        graph.setMinWeight(clamped);
      }
      refreshNeighbors();
    });

    els.toggleLabels.addEventListener('change', function () {
      state.showLabels = els.toggleLabels.checked;
      saveSettings();
      if (graph) graph.setShowLabels(state.showLabels);
      updateResetState();
    });

    els.toggleBridges.addEventListener('change', function () {
      state.showInterLinks = els.toggleBridges.checked;
      saveSettings();
      if (graph) graph.setShowInterLinks(state.showInterLinks);
      refreshNeighbors();
      updateResetState();
    });

    els.btnPause.addEventListener('click', function () {
      state.physicsRunning = !state.physicsRunning;
      if (graph) graph.setPhysicsRunning(state.physicsRunning);
      updateToolbar();
    });
    els.btnReheat.addEventListener('click', function () {
      state.physicsRunning = true;
      if (graph) {
        graph.setPhysicsRunning(true);
        graph.reheat();
      }
      updateToolbar();
    });
    els.btnZoomIn.addEventListener('click', function () { if (graph) graph.zoom(1.28); });
    els.btnZoomOut.addEventListener('click', function () {
      if (graph) graph.zoom(1 / 1.28);
    });
    els.btnFit.addEventListener('click', function () { if (graph) graph.fit(); });
    els.btnInfo.addEventListener('click', function () {
      setHintbarOpen(els.hintbar.hidden);
    });
    document.addEventListener('pointerdown', function (event) {
      if (!els.hintbar || els.hintbar.hidden) return;
      if (els.hintbar.contains(event.target) || els.btnInfo.contains(event.target)) return;
      setHintbarOpen(false);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || !els.hintbar || els.hintbar.hidden) return;
      setHintbarOpen(false);
      els.btnInfo.focus();
    });

    els.btnRefresh.addEventListener('click', function () {
      loadGraph({ force: true });
    });

    els.errorRetry.addEventListener('click', function () {
      loadGraph({ force: false });
    });
    els.emptyBroaden.addEventListener('click', function () {
      changeGraphSettings({ detailLevel: DETAIL_PRESETS.length - 1 });
    });

    // ----- search -----
    els.searchInput.addEventListener('input', function () {
      state.searchQuery = els.searchInput.value;
      state.searchOpen = true;
      state.searchActive = -1;
      renderSearchResults();
    });
    els.searchInput.addEventListener('focus', function () {
      state.searchOpen = true;
      updateSearchUI();
    });
    els.searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        var results = searchResults();
        if (results.length === 0) return;
        var pick = results[state.searchActive >= 0 ? state.searchActive : 0];
        if (pick) selectTag(pick.id);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        clearSearch();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveSearchActive(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveSearchActive(-1);
      }
    });
    els.searchClear.addEventListener('click', function () {
      clearSearch();
      els.searchInput.focus();
    });
    document.addEventListener('pointerdown', function (event) {
      if (!state.searchOpen) return;
      if (els.searchWrap && els.searchWrap.contains(event.target)) return;
      state.searchOpen = false;
      updateSearchUI();
    });
    els.searchResults.addEventListener('pointerdown', function (event) {
      // Keep focus in the input while a result is pressed so the click still lands.
      event.preventDefault();
    });

    // ----- theme changes -----
    var themeLink = document.querySelector('link[href="/theme.css"]') || document.querySelector('link[href*="theme.css"]');
    if (themeLink) themeLink.addEventListener('load', detectTheme);
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onScheme = function () { detectTheme(); };
      if (mq.addEventListener) mq.addEventListener('change', onScheme);
      else if (mq.addListener) mq.addListener(onScheme);
    }
    window.addEventListener('focus', detectTheme);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') detectTheme();
    });
  }

  function startAutoRefresh() {
    window.setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      if (state.fetching) return;
      loadGraph({ force: false });
    }, AUTO_REFRESH_MS);
  }

  function init() {
    els.app = byId('atlas-app');
    els.stage = byId('graph-stage');
    els.canvas = byId('graph-canvas');
    els.tooltip = byId('tooltip');
    els.loadingLayer = byId('loading-layer');
    els.errorLayer = byId('error-layer');
    els.errorText = byId('error-text');
    els.errorRetry = byId('error-retry');
    els.emptyLayer = byId('empty-layer');
    els.emptyTitle = els.emptyLayer ? els.emptyLayer.querySelector('.center-title') : null;
    els.emptyBroaden = byId('empty-broaden');
    els.counts = byId('counts');
    els.filtersToggle = byId('filters-toggle');
    els.searchWrap = els.app.querySelector('.search-wrap');
    els.searchInput = byId('search-input');
    els.searchClear = byId('search-clear');
    els.searchResults = byId('search-results');
    els.controlsPanel = byId('controls-panel');
    els.categoryOptions = byId('category-options');
    els.categoryHint = byId('category-hint');
    els.detailOptions = byId('detail-options');
    els.strengthOptions = byId('strength-options');
    els.detailHint = byId('detail-hint');
    els.strengthHint = byId('strength-hint');
    els.minWeight = byId('min-weight');
    els.minWeightValue = byId('min-weight-value');
    els.minWeightMax = byId('min-weight-max');
    els.minWeightHint = byId('min-weight-hint');
    els.toggleLabels = byId('toggle-labels');
    els.toggleBridges = byId('toggle-bridges');
    els.controlsReset = byId('controls-reset');
    els.btnPause = byId('btn-pause');
    els.btnReheat = byId('btn-reheat');
    els.btnZoomIn = byId('btn-zoom-in');
    els.btnZoomOut = byId('btn-zoom-out');
    els.btnFit = byId('btn-fit');
    els.btnRefresh = byId('btn-refresh');
    els.panel = byId('photo-panel');
    els.hintbar = byId('hintbar');
    els.btnInfo = byId('btn-info');

    if (!els.app || !els.stage || !els.canvas || !window.AtlasGraph) return;

    loadSettings();
    state.appliedMinWeight = state.minWeight;
    populateControls();
    renderCategoryOptions();
    updateControlsUI();
    updateCountsText();
    updateToolbar();
    updateLayers();
    tidyHostChrome();
    detectTheme();
    bindEvents();
    updateSearchUI();

    loadGraph({ force: false });
    startAutoRefresh();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
