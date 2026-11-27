// Page → IR, the input of `pilot scaffold`. Every element of the rendered page with exactly the declarations that
// reproduce its look on top of a known reset (Tailwind's preflight), independent of the site's own stylesheets, class
// names and framework. Values come from the browser's computed style (so percentages, auto, calc() and fr survive and
// var() is already resolved); what to write is decided by diffing against a clean element of the same tag.
(() => {
  const bp = globalThis.__bp;
  if (!bp || bp.irStart) return;
  const doc = document, S = bp.S;
  const HTML_NS = 'http://www.w3.org/1999/xhtml', SVG_NS = 'http://www.w3.org/2000/svg';
  const WS = /[ \t\n\r\f]+/g, NOT_WS = /[^ \t\n\r\f]/;

  // ---- the properties that are read: [inherited?, read through computedStyleMap (keeps %, auto, calc, currentcolor)?]
  const P = [], PI = Object.create(null);
  const add = (names, inh, map) => { for (const n of names.trim().split(/\s+/)) { PI[n] = P.length; P.push({ n, inh, map }); } };
  add(`display position float clear box-sizing z-index overflow-x overflow-y flex-direction flex-wrap flex-grow flex-shrink align-items align-content align-self
    justify-content justify-items justify-self row-gap column-gap grid-auto-flow grid-column-start grid-column-end grid-row-start grid-row-end grid-template-areas order
    background-color background-image background-size background-position background-repeat background-attachment background-clip background-origin background-blend-mode
    border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style
    border-top-color border-right-color border-bottom-color border-left-color border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius
    border-image-source border-image-slice border-image-width border-image-outset border-image-repeat outline-style outline-width outline-color outline-offset
    box-shadow opacity filter backdrop-filter mix-blend-mode isolation text-decoration-line text-decoration-style text-decoration-thickness text-overflow vertical-align
    object-fit object-position aspect-ratio table-layout appearance resize touch-action scroll-behavior scroll-snap-type scroll-snap-align overscroll-behavior-x
    overscroll-behavior-y scrollbar-width scrollbar-gutter transition animation transform-style backface-visibility perspective clip-path mask-image mask-size mask-position
    mask-repeat mask-composite mask-clip mask-origin mask-mode -webkit-line-clamp -webkit-box-orient -webkit-text-stroke-width column-count column-width counter-reset
    counter-increment zoom box-decoration-break field-sizing content-visibility contain contain-intrinsic-width contain-intrinsic-height break-inside break-before break-after column-fill column-span`, false, false);
  add(`width height min-width min-height max-width max-height margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
    top right bottom left flex-basis grid-template-columns grid-template-rows grid-auto-columns grid-auto-rows transform transform-origin perspective-origin translate rotate scale
    text-decoration-color -webkit-text-stroke-color`, false, true);
  add(`color font-family font-size font-style font-weight font-stretch font-variant-caps font-variant-numeric font-variant-ligatures font-feature-settings font-variation-settings
    font-kerning font-optical-sizing letter-spacing word-spacing text-align text-align-last text-indent text-transform text-shadow white-space overflow-wrap word-break line-break hyphens
    tab-size text-rendering -webkit-font-smoothing text-wrap-style text-underline-offset cursor visibility pointer-events user-select list-style-type list-style-position list-style-image
    border-collapse border-spacing caption-side empty-cells direction writing-mode color-scheme image-rendering fill-opacity stroke-opacity fill-rule stroke-linecap stroke-linejoin
    stroke-dasharray stroke-dashoffset stroke-miterlimit paint-order text-anchor shape-rendering`, true, false);
  add(`line-height caret-color accent-color -webkit-text-fill-color fill stroke stroke-width`, true, true);

  const set = (names) => new Set(names.trim().split(/\s+/).map((n) => PI[n]));
  const G = {
    inset: set('top right bottom left'),
    flexC: set('flex-direction flex-wrap align-items justify-content row-gap column-gap grid-auto-flow grid-template-areas grid-template-columns grid-template-rows grid-auto-columns grid-auto-rows'),
    flexI: set('flex-grow flex-shrink flex-basis order grid-column-start grid-column-end grid-row-start grid-row-end'),
    bg: set('background-size background-position background-repeat background-attachment background-origin background-blend-mode'),
    bimg: set('border-image-slice border-image-width border-image-outset border-image-repeat'),
    outline: set('outline-width outline-color outline-offset'),
    deco: set('text-decoration-style text-decoration-color text-decoration-thickness'),
    mask: set('mask-size mask-position mask-repeat mask-composite mask-clip mask-origin mask-mode'),
    svg: set('fill stroke stroke-width fill-opacity stroke-opacity fill-rule stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit paint-order text-anchor shape-rendering'),
    cur: set('caret-color -webkit-text-fill-color -webkit-text-stroke-color text-decoration-color'),
    core: set('color font-family font-size font-style font-weight line-height letter-spacing text-align -webkit-font-smoothing'),
    size: set('width height min-width min-height max-width max-height top right bottom left margin-top margin-right margin-bottom margin-left'),
  };
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const BW = SIDES.map((s) => PI[`border-${s}-width`]), BS = SIDES.map((s) => PI[`border-${s}-style`]), BC = SIDES.map((s) => PI[`border-${s}-color`]);
  const I = (n) => PI[n];
  const BOXED = [...BW, ...SIDES.map((s) => PI[`padding-${s}`])], DIMS = ['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'flex-basis'].map((n) => PI[n]);
  const SVG_PROPS = 'fill stroke stroke-width fill-opacity stroke-opacity fill-rule clip-rule stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity display visibility mix-blend-mode filter clip-path mask paint-order vector-effect font-family font-size font-weight font-style letter-spacing text-anchor dominant-baseline stop-color stop-opacity flood-color flood-opacity shape-rendering'.split(' ');

  // Odd values for inherited properties in two probes: a tag whose value follows both probes inherits; one that shows the
  // same value in both has a fixed UA/reset value; anything else is relative to its parent (bolder, 80%, 1em).
  const ODD = [
    'color:rgb(1,2,3);font-family:fantasy;font-size:21px;font-style:italic;font-weight:300;line-height:31px;letter-spacing:3px;word-spacing:5px;text-align:right;text-indent:7px;text-transform:uppercase;text-shadow:rgb(1,2,3) 1px 1px 0px;white-space:pre-line;cursor:crosshair;list-style-type:square;list-style-position:inside;border-collapse:separate;border-spacing:3px;text-rendering:optimizeSpeed;-webkit-font-smoothing:antialiased;tab-size:3;overflow-wrap:anywhere;word-break:break-all;user-select:all;pointer-events:all;font-stretch:condensed;visibility:visible;text-decoration-line:underline',
    'color:rgb(4,5,6);font-family:cursive;font-size:27px;font-style:oblique;font-weight:600;line-height:37px;letter-spacing:4px;word-spacing:6px;text-align:center;text-indent:9px;text-transform:lowercase;text-shadow:rgb(4,5,6) 2px 2px 0px;white-space:pre-wrap;cursor:help;list-style-type:circle;list-style-position:inside;border-collapse:separate;border-spacing:5px;text-rendering:geometricPrecision;-webkit-font-smoothing:none;tab-size:5;overflow-wrap:break-word;word-break:keep-all;user-select:text;pointer-events:painted;font-stretch:expanded;visibility:visible;text-decoration-line:overline',
  ];
  const CTX = { tr: 'tbody', td: 'tr', th: 'tr', thead: 'table', tbody: 'table', tfoot: 'table', caption: 'table', colgroup: 'table', col: 'colgroup', li: 'ul', option: 'select', optgroup: 'select', legend: 'fieldset', summary: 'details', dt: 'dl', dd: 'dl', figcaption: 'figure', rt: 'ruby', rp: 'ruby' };
  const SKIP = new Set(['script', 'style', 'link', 'meta', 'title', 'noscript', 'template', 'base', 'head', 'param', 'datalist']);
  const TABLEISH = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'select', 'optgroup', 'dl']);
  const P_BREAKERS = 'address,article,aside,blockquote,details,div,dl,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hgroup,hr,main,menu,nav,ol,p,pre,section,table,ul';
  const KEEP = /^(id|role|aria-[a-z]+|title|lang|dir|tabindex|contenteditable|inert|name|for|type|placeholder|target|rel|download|alt|colspan|rowspan|scope|headers|span|start|reversed|datetime|cite|open|disabled|multiple|required|readonly|min|max|step|minlength|maxlength|pattern|size|rows|cols|wrap|autocomplete|inputmode|enterkeyhint|accept|list|form|method|enctype|novalidate|label|controls|loop|muted|autoplay|playsinline|preload|allow|allowfullscreen|sandbox|frameborder|abbr|kind|srclang|default|usemap|shape|coords|low|high|optimum|spellcheck|autocapitalize|translate|accesskey)$/;
  const SIZED = new Set(['img', 'video', 'iframe', 'object', 'embed']);

  let st = null;
  const intern = (v) => { let i = st.vidx.get(v); if (i === undefined) { i = st.vals.length; st.vals.push(v); st.vidx.set(v, i); } return i; };
  const V = (A, name) => st.vals[A[PI[name]]];

  function readAll(el) {
    const cs = getComputedStyle(el), out = new Int32Array(P.length);
    let sm = null;
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      let v;
      if (p.map) { try { sm = sm || el.computedStyleMap(); const x = sm.get(p.n); v = x == null ? '' : x.toString(); } catch (e) { v = cs.getPropertyValue(p.n); } }
      else v = cs.getPropertyValue(p.n);
      out[i] = intern(v);
    }
    return out;
  }

  // ---- stylesheets as a rule database (cross-origin sheets are handed in as text by the daemon) -----------------
  function px(num, unit) { const n = parseFloat(num); return unit === 'px' ? n : n * 16; }
  function thresholdsOf(media, acc) {
    const hit = (t) => { t = Math.round(t); if (t >= 320 && t <= 2200) acc.set(t, (acc.get(t) || 0) + 1); };
    let m;
    const a = /\(\s*(min|max)-width\s*:\s*([\d.]+)(px|em|rem)\s*\)/g;
    while ((m = a.exec(media))) hit(m[1] === 'min' ? px(m[2], m[3]) : Math.floor(px(m[2], m[3])) + 1);
    const b = /\(\s*width\s*(>=|<=|>|<)\s*([\d.]+)(px|em|rem)\s*\)/g;
    while ((m = b.exec(media))) { const v = px(m[2], m[3]); hit(m[1] === '>=' ? v : m[1] === '<' ? Math.ceil(v) : Math.floor(v) + 1); }
    const c = /\(\s*([\d.]+)(px|em|rem)\s*(<=|<)\s*width/g;
    while ((m = c.exec(media))) { const v = px(m[1], m[2]); hit(m[3] === '<=' ? v : Math.floor(v) + 1); }
  }
  function eachRule(fn, everything) {
    const blocked = new Set(), seen = new Set();
    const on = (text) => { if (!text) return true; try { return matchMedia(text).matches; } catch (e) { return false; } };
    const extra = (href) => (href && st && st.extra.get(href)) || null;
    const walk = (rules, base, depth) => {
      if (depth > 8 || seen.has(rules)) return;
      seen.add(rules);
      for (const r of rules) {
        if (r instanceof CSSStyleRule) fn(r, base);
        else if (r instanceof CSSImportRule) {
          let sh = null; try { sh = r.styleSheet; if (sh) void sh.cssRules.length; } catch (e) { sh = null; }
          const x = sh || extra(r.href);
          if (!x) { if (r.href) blocked.add(r.href); continue; }
          if (everything || on(r.media && r.media.mediaText)) walk(x.cssRules, x.href || r.href || base, depth + 1);
        } else if (r instanceof CSSMediaRule) { const t = r.media.mediaText; if (everything) everything(t); if (everything || on(t)) walk(r.cssRules, base, depth + 1); }
        else if (r instanceof CSSSupportsRule) { let ok = false; try { ok = CSS.supports(r.conditionText); } catch (e) {} if (ok) walk(r.cssRules, base, depth + 1); }
        else if (typeof CSSLayerBlockRule !== 'undefined' && r instanceof CSSLayerBlockRule) walk(r.cssRules, base, depth + 1);
      }
    };
    for (const sh of doc.styleSheets) {
      if (sh.disabled) continue;
      const mt = sh.media && sh.media.mediaText;
      if (everything && mt) everything(mt);
      if (!everything && !on(mt)) continue;
      let rules = null; try { rules = sh.cssRules; } catch (e) {}
      if (rules) walk(rules, sh.href || doc.baseURI, 0);
      else { const x = extra(sh.href); if (x) walk(x.cssRules, sh.href, 0); else if (sh.href) blocked.add(sh.href); }
    }
    for (const sh of doc.adoptedStyleSheets || []) { if (bp.isBlocker(sh)) continue; try { walk(sh.cssRules, doc.baseURI, 0); } catch (e) {} }
    return [...blocked];
  }

  /** Before anything else: which stylesheets cannot be read here (the daemon sends their text), and the site's breakpoints. */
  bp.irPrepare = (o = {}) => {
    if (!st || o.reset) st = { extra: new Map(), vals: [], vidx: new Map(), nodes: [], samples: {}, idOf: new WeakMap(), host: null, inline: [], notes: {} };
    for (const sh of o.sheets || []) { try { const x = new CSSStyleSheet(); x.replaceSync(sh.css); st.extra.set(sh.href, x); } catch (e) {} }
    const acc = new Map();
    const blocked = eachRule(() => {}, (media) => thresholdsOf(media, acc));
    return { blocked, thresholds: [...acc.entries()].sort((a, b) => a[0] - b[0]), vw: innerWidth, vh: innerHeight, rootFont: parseFloat(getComputedStyle(doc.documentElement).fontSize) || 16 };
  };

  // ---- the clean room: a hidden closed shadow tree where only the reset applies ---------------------------------
  function room() {
    if (st.host) return st.host;
    const host = doc.createElement('div');
    host.setAttribute('data-bp-overlay', '');
    host.style.cssText = 'display:none!important';
    const root = host.attachShadow({ mode: 'closed' });
    const sh = new CSSStyleSheet();
    sh.replaceSync(S.PREFLIGHT + `\n:host{all:initial!important;display:none!important}\n.w1{${ODD[0]}}\n.w2{${ODD[1]}}`);
    root.adoptedStyleSheets = [sh];
    const mk = (c) => { const d = doc.createElement('div'); if (c) d.className = c; root.appendChild(d); return d; };
    const h = (st.host = { host, root, w: [mk('w1'), mk('w2')], w0: mk(''), cache: new Map() });
    doc.documentElement.appendChild(host);
    h.init = readAll(h.w0);
    h.span = gcsAll(mount(h.w0, 'span', () => {}).el, null);
    return h;
  }
  function gcsAll(el, pseudo) { const cs = getComputedStyle(el, pseudo || undefined), out = new Array(P.length); for (let i = 0; i < P.length; i++) out[i] = cs.getPropertyValue(P[i].n); return out; }
  function mount(wrapper, tag, setup) {
    const chain = [];
    for (let t = CTX[tag]; t; t = CTX[t]) chain.unshift(t);
    let at = wrapper, top = null;
    for (const t of chain) { const e = doc.createElement(t); if (t === 'details') e.open = true; at.appendChild(e); top = top || e; at = e; }
    const el = tag === 'svg' ? doc.createElementNS(SVG_NS, 'svg') : doc.createElement(tag);
    setup(el); at.appendChild(el);
    return { el, top: top || el };
  }
  function keyOf(n) {
    const el = n.el, t = n.tag;
    let k = t;
    if (t === 'input') k += ':' + (el.type || 'text');
    if (t === 'a' && el.hasAttribute('href')) k += ':h';
    if (t === 'select' && (el.multiple || el.size > 1)) k += ':m';
    if ((t === 'details' || t === 'dialog') && el.open) k += ':o';
    if ((t === 'audio' || t === 'video') && el.controls) k += ':c';
    if (/^(input|button|select|textarea|fieldset)$/.test(t) && el.disabled) k += ':d';
    if (/^(input|textarea)$/.test(t) && el.readOnly) k += ':r';
    if (el.getAttribute && el.getAttribute('contenteditable') != null && el.isContentEditable) k += ':e';
    return k;
  }
  function baseOf(n) {
    const h = room(), key = keyOf(n);
    let b = h.cache.get(key);
    if (b) return b;
    const el = n.el, t = n.tag, r = [];
    for (const w of h.w) {
      const m = mount(w, t, (x) => {
        if (t === 'input') { try { x.type = el.type; } catch (e) {} }
        if (key.includes(':h')) x.setAttribute('href', '#');
        if (key.includes(':m')) x.multiple = true;
        if (key.includes(':o')) x.setAttribute('open', '');
        if (key.includes(':c')) x.controls = true;
        if (key.includes(':d')) x.disabled = true;
        if (key.includes(':r')) x.readOnly = true;
        if (key.includes(':e')) x.setAttribute('contenteditable', '');
      });
      r.push({ v: readAll(m.el), pv: readAll(m.el.parentElement) });
      m.top.remove();
    }
    // inherited: 0 follows its parent, 1 fixed value, 2 relative to the parent.
    // others: 0 fixed value, 2 depends on context, 3 follows its parent although the property does not inherit
    // (the reset's `a { text-decoration: inherit }`, the browser's own `td, th, tr { vertical-align: inherit }`).
    const cls = new Int8Array(P.length);
    for (let i = 0; i < P.length; i++) {
      const a = r[0].v[i], c = r[1].v[i];
      if (P[i].inh) cls[i] = a === r[0].pv[i] && c === r[1].pv[i] ? 0 : a === c ? 1 : 2;
      else cls[i] = a === c ? 0 : a === r[0].pv[i] && c === r[1].pv[i] ? 3 : 2;
    }
    if (t === 'td' || t === 'th' || t === 'tr') cls[PI['vertical-align']] = 3;
    b = { v: r[0].v, cls };
    h.cache.set(key, b);
    return b;
  }

  // ---- the element tree (flattened across shadow roots) ---------------------------------------------------------
  function outTag(el, ln) {
    if (ln === 'body' || ln === 'slot' || ln.includes('-')) return 'div';
    if (ln === 'canvas') return 'img';
    if (ln === 'p' && el.querySelector(P_BREAKERS)) return 'div';
    if ((ln === 'a' || ln === 'button') && el.parentElement && el.parentElement.closest(ln)) return 'span';
    if (ln === 'form' && el.parentElement && el.parentElement.closest('form')) return 'div';
    return ln;
  }
  function flat(el, ln) {
    if (el.shadowRoot) return el.shadowRoot.childNodes;
    if (ln === 'slot') { const a = el.assignedNodes({ flatten: true }); return a.length ? a : el.childNodes; }
    if (ln === 'iframe' || ln === 'textarea' || ln === 'canvas' || ln === 'object' || ln === 'embed') return [];
    return el.childNodes;
  }
  function build(el, parent) {
    const ns = el.namespaceURI, ln = el.localName;
    if (el.hasAttribute('data-bp-overlay')) return -1;
    if (ns === SVG_NS) { if (ln !== 'svg') return -1; }
    else if (ns !== HTML_NS || SKIP.has(ln) || (ln === 'input' && el.type === 'hidden') || (ln === 'source' && el.parentElement && el.parentElement.localName === 'picture')) return -1;
    const id = st.nodes.length, n = { id, el, parent, tag: ns === SVG_NS ? 'svg' : outTag(el, ln), kids: [], d: {} };
    st.nodes.push(n); st.idOf.set(el, id);
    if (ns === SVG_NS || st.nodes.length > st.max) return id;
    for (const c of flat(el, ln)) {
      if (c.nodeType === 3) n.kids.push(c);
      else if (c.nodeType === 1) { const k = build(c, id); if (k >= 0) n.kids.push(k); }
    }
    return id;
  }

  // ---- where an element sits in the tree `pilot scaffold` works on ------------------------------------------------
  const inTree = (c) => {
    if (c.nodeType !== 1 || c.hasAttribute('data-bp-overlay')) return false;
    const ns = c.namespaceURI, ln = c.localName;
    if (ns === SVG_NS) return ln === 'svg';
    return ns === HTML_NS && !SKIP.has(ln) && !(ln === 'input' && c.type === 'hidden') && !(ln === 'source' && c.parentElement && c.parentElement.localName === 'picture');
  };
  const up = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
  /**
   * The position of `el` as child indexes from <body> (elements only, as the tree counts them).
   *   { path, known: true }      the element was on the page when it was read: this is its node
   *   { path, before }           it was not (or the page has reloaded since): it belongs in the node at `path`,
   *                              before that node's child number `before` (-1: at the end)
   */
  /**
   * Index the page as it stands now, the way the tree is counted, without reading any style. After a reload the record
   * of the captured page is gone; taking this at once (before anything is opened) keeps later positions exact even
   * when the page has grown new elements in between. Positions from it carry `guess` (structure only, not identity).
   */
  bp.irIndex = () => {
    const id = new WeakMap(), nodes = [{ p: -1, k: 0 }];
    const walk = (el, me) => { let k = 0; for (const c of flat(el, el.localName)) { if (c.nodeType !== 1 || !inTree(c)) continue; const i = nodes.length; nodes.push({ p: me, k: k++ }); id.set(c, i); if (c.namespaceURI !== SVG_NS) walk(c, i); } };
    id.set(doc.body, 0); walk(doc.body, 0);
    bp.pageIr = { id, nodes, guess: true };
    return nodes.length;
  };
  bp.irWhere = (el) => {
    if (!el || el.nodeType !== 1) return null;
    while (el.namespaceURI === SVG_NS && el.localName !== 'svg' && el.parentElement) el = el.parentElement;
    const pi = bp.pageIr;
    const pathOf = (id) => { const p = []; for (let i = id; i > 0; i = pi.nodes[i].p) p.unshift(pi.nodes[i].k); return p; };
    if (pi) {
      const id = pi.id.get(el);
      if (id !== undefined) return pi.guess ? { path: pathOf(id), known: true, guess: true } : { path: pathOf(id), known: true };
      let child = el, par = up(el);
      while (par && pi.id.get(par) === undefined) { child = par; par = up(par); }
      if (par) {
        let before = -1;
        for (let x = child.nextElementSibling; x; x = x.nextElementSibling) { const sid = pi.id.get(x); if (sid !== undefined && pi.nodes[sid].p === pi.id.get(par)) { before = pi.nodes[sid].k; break; } }
        return pi.guess ? { path: pathOf(pi.id.get(par)), before, guess: true } : { path: pathOf(pi.id.get(par)), before };
      }
    }
    if (!el.isConnected || !doc.body.contains(el)) return null;
    // no record of the page (it reloaded): count it out from the live document
    const idx = (c) => { let k = 0; const par = up(c); for (const x of flat(par, par.localName)) { if (x === c) return k; if (x.nodeType === 1 && inTree(x)) k++; } return -1; };
    const path = [];
    for (let c = el; c && c !== doc.body; c = up(c)) { const k = idx(c); if (k < 0) return null; path.unshift(k); }
    return { path: path.slice(0, -1), before: path[path.length - 1], guess: true, self: path };
  };

  /** Start a pass over `root` (default: the whole body). Returns how much there is. */
  bp.irStart = (o = {}) => {
    if (!st) bp.irPrepare({});
    if (st.host) { st.host.host.remove(); st.host = null; }
    Object.assign(st, { vals: [], vidx: new Map(), nodes: [], samples: {}, idOf: new WeakMap(), inline: [], shots: [], notes: {}, max: o.max || 30000, groups: 0 });
    const root = o.sec != null ? bp.secEls[o.sec] : o.root ? bp.resolve(o.root) : doc.body;
    st.rootIsBody = root === doc.body;
    build(root, -1);
    const h = room();
    for (const n of st.nodes) {
      n.base = baseOf(n);
      if (n.tag === 'svg') {   // what the <svg>'s own attributes already give it (fill="none", stroke-width="2"…) needs no class
        try { const tw = n.el.cloneNode(false); tw.removeAttribute('class'); tw.removeAttribute('style'); h.w0.appendChild(tw); n.own = readAll(tw); tw.remove(); } catch (e) {}
      }
    }
    return { nodes: st.nodes.length, truncated: st.nodes.length > st.max };
  };

  /** Read every element's computed style at the current viewport, under `key`. */
  bp.irSample = (key) => {
    const out = new Array(st.nodes.length);
    for (const n of st.nodes) out[n.id] = n.el.isConnected ? readAll(n.el) : null;
    st.samples[key] = out;
    return { key, vw: innerWidth, gone: out.filter((x) => !x).length };
  };

  // ---- what has to be written -----------------------------------------------------------------------------------
  const FLEXY = /^(inline-)?(flex|grid)$/;
  const BLOCKIFY = { inline: 'block', 'inline-block': 'block', 'inline-flex': 'flex', 'inline-grid': 'grid', 'inline-table': 'table', 'table-cell': 'block', 'table-row': 'block', 'list-item': 'block' };
  function need(n, i, A, PA) {
    const v = A[i], b = n.base;
    if (G.svg.has(i)) return n.tag === 'svg' && v !== (n.own ? n.own[i] : st.host.init[i]);
    if (G.cur.has(i) && (v === A[I('color')] || /^(auto|currentcolor)$/i.test(st.vals[v]))) return false;   // follows the text colour
    if (i === I('-webkit-text-stroke-color') && V(A, '-webkit-text-stroke-width') === '0px') return false;
    if (i === I('appearance') && /^(auto|button)$/.test(st.vals[v]) && /^(auto|button)$/.test(st.vals[b.v[i]])) return false;
    if (i === I('box-sizing') && !(BOXED.some((k) => st.vals[A[k]] !== '0px') && DIMS.some((k) => !/^(auto|none|0px)$/.test(st.vals[A[k]])))) return false;   // no difference without both a size and padding/border
    if (G.inset.has(i) && V(A, 'position') === 'static') return false;
    if (G.flexC.has(i) && !FLEXY.test(V(A, 'display')) && !(i === I('column-gap') && (V(A, 'column-count') !== 'auto' || V(A, 'column-width') !== 'auto'))) return false;
    if (G.flexI.has(i) && !(PA && FLEXY.test(V(PA, 'display')))) return false;
    for (let s = 0; s < 4; s++) if (i === BS[s] || i === BC[s]) return st.vals[A[BW[s]]] !== '0px';
    if (G.outline.has(i)) return V(A, 'outline-style') !== 'none';
    if (G.deco.has(i) && V(A, 'text-decoration-line') === 'none') return false;
    if (G.bg.has(i) && V(A, 'background-image') === 'none') return false;
    if (G.bimg.has(i) && V(A, 'border-image-source') === 'none') return false;
    if (G.mask.has(i) && V(A, 'mask-image') === 'none') return false;
    if (i === I('display')) {
      const sv = st.vals[v], bv = st.vals[b.v[i]];
      if (sv !== bv && BLOCKIFY[bv] === sv && ((PA && FLEXY.test(V(PA, 'display'))) || /^(absolute|fixed)$/.test(V(A, 'position')) || V(A, 'float') !== 'none')) return false;
    }
    if (!PA) return P[i].inh ? G.core.has(i) || v !== st.host.init[i] : b.cls[i] === 2 || (b.cls[i] === 3 ? st.vals[v] !== (i === I('vertical-align') ? 'middle' : st.vals[st.host.init[i]]) : v !== b.v[i]);
    if (P[i].inh) return b.cls[i] === 0 ? v !== PA[i] : b.cls[i] === 1 ? v !== b.v[i] : true;
    if (b.cls[i] === 3) return v !== PA[i];
    return b.cls[i] === 2 || v !== b.v[i];
  }

  // ---- attributes, text, urls -----------------------------------------------------------------------------------
  const abs = (raw, base) => { try { return new URL(raw, base || doc.baseURI).href; } catch (e) { return raw; } };
  const inl = (data) => '%%IRI:' + (st.inline.push(data) - 1) + '%%';
  const big = (u) => (u && u.length > 1500 && /^data:/i.test(u) ? inl(u) : u);
  function attrsOf(n) {
    const el = n.el, ln = el.localName, t = n.tag, a = {};
    for (const at of el.attributes) { const k = at.name.toLowerCase(); if (KEEP.test(k)) a[k] = at.value; else if ((k === 'width' || k === 'height') && SIZED.has(ln) && /^\d+$/.test(at.value)) a[k] = at.value; }
    if (t !== ln && (t === 'div' || t === 'span')) for (const k of ['type', 'name', 'target', 'rel', 'disabled', 'method', 'enctype', 'novalidate', 'form']) delete a[k];
    if (ln === 'a' || ln === 'area') { const h = el.getAttribute('href'); if (h != null && t === ln) { const u = abs(h); a.href = /^javascript:/i.test(h) ? '#' : u.split('#')[0] === location.href.split('#')[0] && u.includes('#') ? '#' + u.split('#').slice(1).join('#') : u; } }
    else if (ln === 'img') {
      let cur = el.currentSrc || el.src;
      if (!cur || (/^data:/.test(cur) && el.naturalWidth <= 2)) cur = el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || el.getAttribute('data-original') || cur;
      if (/^blob:/.test(cur || '')) { try { const c = doc.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight; c.getContext('2d').drawImage(el, 0, 0); cur = c.toDataURL('image/png'); } catch (e) {} }
      a.src = big(cur ? abs(cur) : '');
      if (a.alt === undefined) a.alt = '';
    } else if (ln === 'canvas') {
      const r = el.getBoundingClientRect();
      let data = null; try { data = el.toDataURL('image/png'); } catch (e) {}
      a.src = data ? inl(data) : '%%IRS:' + (st.shots.push({ box: bp.pageRect(el) }) - 1) + '%%';
      a.alt = el.getAttribute('aria-label') || ''; a.width = String(Math.round(r.width)); a.height = String(Math.round(r.height));
    } else if (ln === 'input') {
      const ty = el.type;
      if (ty === 'checkbox' || ty === 'radio') { if (el.checked) a.checked = ''; if (el.hasAttribute('value')) a.value = el.getAttribute('value'); }
      else if (ty === 'image') a.src = abs(el.getAttribute('src') || '');
      else if (ty !== 'password' && ty !== 'file' && (el.value || el.hasAttribute('value'))) a.value = el.value;
    } else if (ln === 'textarea') { if (el.value) a.value = el.value; }
    else if (ln === 'select') { if (!el.multiple && el.value) a.value = el.value; }
    else if (ln === 'option') { if (el.hasAttribute('value')) a.value = el.getAttribute('value'); if (el.selected && el.parentElement && el.closest('select') && el.closest('select').multiple) a.selected = ''; }
    else if (ln === 'button' || ln === 'li' || ln === 'progress' || ln === 'meter' || ln === 'data') { if (el.hasAttribute('value')) a.value = el.getAttribute('value'); }
    else if (ln === 'iframe') { const src = el.getAttribute('src'); if (src && !/^(about:|javascript:)/i.test(src)) a.src = abs(src); else st.notes.frames = (st.notes.frames || 0) + 1; }
    else if (ln === 'video' || ln === 'audio' || ln === 'source' || ln === 'track' || ln === 'embed') {
      if (el.hasAttribute('src')) a.src = abs(el.getAttribute('src'));
      if (el.hasAttribute('poster')) a.poster = abs(el.getAttribute('poster'));
      if (ln === 'source' && el.hasAttribute('type')) a.type = el.getAttribute('type');
      if (/^blob:/.test(a.src || '')) delete a.src;   // a stream assembled by the page's script: there is no file to copy
      if (ln === 'video' && !a.poster && el.videoWidth > 0 && el.readyState >= 2) {   // the frame it was showing
        const r = el.getBoundingClientRect();
        let data = null;
        try { const c = doc.createElement('canvas'); c.width = el.videoWidth; c.height = el.videoHeight; c.getContext('2d').drawImage(el, 0, 0); data = c.toDataURL('image/jpeg', 0.85); } catch (e) {}
        if (data) a.poster = inl(data); else if (r.width > 8 && r.height > 8) a.poster = '%%IRS:' + (st.shots.push({ box: bp.pageRect(el) }) - 1) + '%%';
      }
    }
    else if (ln === 'object') { if (el.hasAttribute('data')) a.data = abs(el.getAttribute('data')); }
    else if (ln === 'form') { if (el.hasAttribute('action') && t === 'form') a.action = abs(el.getAttribute('action')); }
    if (el.getAttribute('contenteditable') == null) delete a.contenteditable;
    return a;
  }
  function svgNode(el, twin, top) {
    const o = { t: el.tagName, a: {}, c: [] };
    for (const at of el.attributes) {
      const k = at.name;
      if (k === 'class' || k === 'style' || /^on/i.test(k) || /^data-/i.test(k)) continue;
      o.a[k] = (k === 'href' || k === 'xlink:href') && !at.value.startsWith('#') ? big(abs(at.value)) : at.value;
    }
    if (twin && !top) {
      const a = getComputedStyle(el), b = getComputedStyle(twin), col = a.color;
      const tf = (x) => { try { return String(x.computedStyleMap().get('transform')); } catch (e) { return ''; } }, ta = tf(el);
      if (ta !== tf(twin)) (o.s = o.s || {}).transform = ta;
      for (const p of SVG_PROPS) { const x = a.getPropertyValue(p), y = b.getPropertyValue(p); if (p === 'display' && x !== 'none' && y !== 'none') continue; if (x !== y) (o.s = o.s || {})[p] = (p === 'fill' || p === 'stroke' || p === 'stop-color') && x === col ? 'currentColor' : x; }
    }
    const tk = twin ? twin.children : null;
    let ei = 0;
    for (const c of el.childNodes) {
      if (c.nodeType === 3) { if (NOT_WS.test(c.data)) o.c.push(c.data.replace(WS, ' ')); }
      else if (c.nodeType === 1) { const ln = c.localName, tw = tk ? tk[ei] : null; ei++; if (ln === 'script' || ln === 'style') continue; if (ln === 'foreignObject') { st.notes.foreign = (st.notes.foreign || 0) + 1; continue; } o.c.push(svgNode(c, tw && tw.localName === ln ? tw : null, false)); }
    }
    return o;
  }
  function svgOf(n, A) {
    const el = n.el, h = room();
    let twin = null;
    if (el.getElementsByTagName('*').length <= 2500) {
      try {
        twin = doc.importNode(el, true);
        for (const x of [twin, ...twin.querySelectorAll('*')]) { x.removeAttribute('class'); x.removeAttribute('style'); }
        const cs = getComputedStyle(el);
        for (const p of P) if (p.inh) twin.style.setProperty(p.n, cs.getPropertyValue(p.n));
        h.w0.appendChild(twin);
      } catch (e) { twin = null; }
    }
    const o = svgNode(el, twin, true);
    if (twin) twin.remove();
    return o;
  }

  // ---- states and pseudo-elements, read from the rules themselves -----------------------------------------------
  function splitTop(s, ch) {
    const out = [];
    let depth = 0, q = '', last = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; }
      else if (c === '"' || c === "'") q = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ch && depth === 0) { out.push(s.slice(last, i)); last = i + 1; }
    }
    out.push(s.slice(last));
    return out;
  }
  /** "a.x:hover > b" → [{ text: 'a.x:hover', comb: '' }, { text: 'b', comb: '>' }] */
  function compounds(sel) {
    const out = [];
    let depth = 0, q = '', cur = '', comb = '';
    const push = () => { if (cur) { out.push({ text: cur, comb }); cur = ''; comb = ''; } };
    for (let i = 0; i < sel.length; i++) {
      const c = sel[i];
      if (q) { cur += c; if (c === '\\') cur += sel[++i] || ''; else if (c === q) q = ''; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '(' || c === '[') depth++;
      if (c === ')' || c === ']') depth--;
      if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~')) { push(); if (c !== ' ') comb = c; else if (!comb) comb = ' '; continue; }
      cur += c;
    }
    push();
    return out;
  }
  const STATE = /:(hover|focus-visible|focus-within|focus|active)(?![\w-])/g;
  const PE = /::?(before|after)(?![\w-])/;
  const OTHER_PE = /::[\w-]+|:(first-line|first-letter)(?![\w-])/;
  const join = (parts) => parts.map((p, i) => (i ? (p.comb === ' ' ? ' ' : ' ' + p.comb + ' ') : '') + (p.text || '*')).join('');
  function resolveVars(val, local, el) {
    for (let guard = 0; guard < 24; guard++) {
      const at = val.indexOf('var(');
      if (at < 0) break;
      let depth = 0, end = -1;
      for (let i = at + 3; i < val.length; i++) { if (val[i] === '(') depth++; else if (val[i] === ')' && --depth === 0) { end = i; break; } }
      if (end < 0) return null;
      const inner = splitTop(val.slice(at + 4, end), ','), name = inner[0].trim();
      let v = local[name];
      if (v == null || v === '') v = getComputedStyle(el).getPropertyValue(name).trim();
      if (v === '' && inner.length > 1) v = inner.slice(1).join(',').trim();
      if (v === '') return null;
      val = val.slice(0, at) + v + val.slice(end + 1);
    }
    if (st.rootFont !== 16) val = val.replace(/(^|[^\w.-])(-?\d*\.?\d+)rem\b/g, (m, a, n) => a + Math.round(parseFloat(n) * st.rootFont * 100) / 100 + 'px');
    return val;
  }
  const scratch = doc.createElement('div'), declCache = new Map();
  function ruleDecls(rule, el, base) {
    const sty = rule.style, local = {};
    for (let i = 0; i < sty.length; i++) if (sty[i].startsWith('--')) local[sty[i]] = sty.getPropertyValue(sty[i]).trim();
    let text = '';
    for (const d of splitTop(sty.cssText, ';')) {
      const k = d.indexOf(':');
      if (k < 0) continue;
      const name = d.slice(0, k).trim().toLowerCase();
      if (!name || name.startsWith('--')) continue;
      let val = resolveVars(d.slice(k + 1).trim(), local, el);
      if (val == null) continue;
      if (val.includes('url(')) val = S.mapUrls(val, (raw) => (/^(data:|#)/.test(raw) ? null : abs(raw, base)));
      text += name + ':' + val + ';';
    }
    let out = declCache.get(text);
    if (out) return out;
    scratch.style.cssText = text;
    out = [];
    for (let i = 0; i < scratch.style.length; i++) { const n = scratch.style[i], v = scratch.style.getPropertyValue(n); if (v && v !== 'initial' && !n.startsWith('--')) out.push([n, v, scratch.style.getPropertyPriority(n) === 'important']); }
    declCache.set(text, out);
    return out;
  }
  function put(n, variant, list) {
    const d = (n.d[variant] = n.d[variant] || {}), imp = (n.imp = n.imp || {});
    for (const [p, v, important] of list) { const k = variant + '|' + p; if (imp[k] && !important) continue; d[p] = v; if (important) imp[k] = 1; }
  }
  function rulePass() {
    let skipped = 0;
    eachRule((rule, base) => {
      const sel = rule.selectorText;
      if (!sel || (sel.indexOf(':hover') < 0 && sel.indexOf(':focus') < 0 && sel.indexOf(':active') < 0 && !PE.test(sel))) return;
      for (let part of splitTop(sel, ',')) {
        part = part.trim();
        STATE.lastIndex = 0;
        const states = part.match(STATE) || [], pe = PE.exec(part);
        if (!states.length && !pe) continue;
        if (new Set(states).size > 1 || /:(not|has|is|where)\([^)]*:(hover|focus|active)/.test(part) || OTHER_PE.test(part.replace(PE, ''))) { skipped++; continue; }
        const cs = compounds(part.replace(PE, '')), last = cs.length - 1;
        let k = -1;
        if (states.length) { k = cs.findIndex((c) => { STATE.lastIndex = 0; return STATE.test(c.text); }); if (k < 0) { skipped++; continue; } }
        const clean = cs.map((c) => ({ comb: c.comb, text: c.text.replace(STATE, '') }));
        const state = states.length ? states[0].slice(1) : '';
        let els;
        try { els = doc.querySelectorAll(join(clean)); } catch (e) { skipped++; continue; }
        if (!els.length) continue;
        let mode = 'self';
        if (state && k < last) {
          const after = clean.slice(k + 1).map((c) => c.comb);
          mode = after.every((c) => c === ' ' || c === '>') ? 'group' : after.length === 1 && (after[0] === '+' || after[0] === '~') ? 'peer' : null;
          if (!mode) { skipped++; continue; }
        }
        const prefix = state && k < last ? join(clean.slice(0, k + 1)) : '';
        for (const el of els) {
          const id = st.idOf.get(el);
          if (id === undefined) continue;
          const n = st.nodes[id];
          let variant = state;
          if (mode === 'group') {
            let anc = null; try { anc = el.parentElement && el.parentElement.closest(prefix); } catch (e) {}
            const an = anc && st.nodes[st.idOf.get(anc)];
            if (!an) continue;
            an.g = an.g || 'g' + ++st.groups;
            variant = `group-${state}/${an.g}`;
          } else if (mode === 'peer') {
            let sib = el.previousElementSibling, hit = null;
            for (let hops = 0; sib && hops < (cs[last].comb === '+' ? 1 : 40); hops++, sib = sib.previousElementSibling) { try { if (sib.matches(prefix)) { hit = sib; break; } } catch (e) { break; } }
            const sn = hit && st.nodes[st.idOf.get(hit)];
            if (!sn) continue;
            sn.peer = sn.peer || 'p' + ++st.groups;
            variant = `peer-${state}/${sn.peer}`;
          }
          const decls = ruleDecls(rule, el, base);
          if (!state) { (n.pe = n.pe || {})[pe[1]] = Object.assign((n.pe && n.pe[pe[1]]) || {}, Object.fromEntries(decls.filter((d) => G.size.has(PI[d[0]])).map((d) => [d[0], d[1]]))); continue; }
          put(n, pe ? variant + ':' + pe[1] : variant, decls);
        }
      }
    });
    if (skipped) st.notes.stateRulesSkipped = skipped;
  }
  function fixContent(c, el) { return c.replace(/attr\(\s*([\w-]+)[^)]*\)/g, (m, a) => JSON.stringify(el.getAttribute(a) || '')); }
  function pseudoOf(n, which, A) {
    const cs = getComputedStyle(n.el, '::' + which), c = cs.content;
    if (!c || c === 'none' || c === 'normal' || cs.display === 'none') return null;
    const own = getComputedStyle(n.el), base = st.host.span, out = { content: fixContent(c, n.el) }, g = (name) => cs.getPropertyValue(name);
    const flexParent = FLEXY.test(V(A, 'display'));
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      if (G.size.has(i) || G.svg.has(i) || p.n === 'perspective-origin') continue;
      if (p.n === 'transform-origin') { if (g('transform') === 'none') continue; }
      if (G.flexI.has(i) && !flexParent) continue;
      if (G.flexC.has(i) && !FLEXY.test(g('display'))) continue;
      if (G.outline.has(i) && g('outline-style') === 'none') continue;
      if (G.deco.has(i) && g('text-decoration-line') === 'none') continue;
      if (G.bg.has(i) && g('background-image') === 'none') continue;
      if (G.bimg.has(i) && g('border-image-source') === 'none') continue;
      if (G.mask.has(i) && g('mask-image') === 'none') continue;
      const v = g(p.n);
      let side = -1;
      for (let s = 0; s < 4; s++) if (i === BS[s] || i === BC[s]) side = s;
      if (side >= 0) { if (g(P[BW[side]].n) !== '0px') out[p.n] = v; continue; }
      if (G.outline.has(i)) { out[p.n] = v; continue; }
      if (p.inh ? v !== own.getPropertyValue(p.n) : v !== base[i]) out[p.n] = v;
    }
    return Object.assign(out, (n.pe && n.pe[which]) || {});
  }

  function textOf(tn, n, A, i) {
    const s = tn.data;
    if (/^(pre|pre-wrap|pre-line|break-spaces)$/.test(V(A, 'white-space'))) return s;
    if (NOT_WS.test(s)) return s.replace(WS, ' ');
    if (TABLEISH.has(n.tag) || FLEXY.test(V(A, 'display'))) return null;
    const inline = (k) => k !== undefined && (typeof k !== 'number' || /^(inline|contents|ruby)/.test(V(st.samples[st.ref][k] || A, 'display')));
    return i > 0 && i < n.kids.length - 1 && inline(n.kids[i - 1]) && inline(n.kids[i + 1]) ? ' ' : null;
  }

  /**
   * Turn the samples into the tree. steps: [{ key, min }] ascending by min-width (the first has min 0); the declarations
   * of the first step are the base, every later step only carries what changes from the one before it.
   */
  bp.irFinish = (o = {}) => {
    const steps = o.steps && o.steps.length ? o.steps : [{ key: Object.keys(st.samples)[0], min: 0 }];
    st.ref = o.ref || steps[steps.length - 1].key;
    st.rootFont = parseFloat(getComputedStyle(doc.documentElement).fontSize) || 16;
    const ref = st.samples[st.ref], h = room();
    let hidden = 0, gone = 0;
    for (const n of st.nodes) {
      const prev = new Int32Array(P.length), started = new Uint8Array(P.length);
      let any = false;
      steps.forEach((step, j) => {
        const A = st.samples[step.key][n.id], PA = n.parent >= 0 ? st.samples[step.key][n.parent] : null, variant = j ? 'min-' + step.min : '';
        if (!A) {   // the page removed this element at this width
          if (!any || st.vals[prev[I('display')]] !== 'none') { (n.d[variant] = n.d[variant] || {}).display = 'none'; prev[I('display')] = intern('none'); started[I('display')] = 1; gone++; }
          return;
        }
        if (n.parent >= 0 && !PA) return;
        any = true;
        for (let i = 0; i < P.length; i++) {
          if (!started[i]) { if (!need(n, i, A, PA)) continue; started[i] = 1; }
          else if (A[i] === prev[i]) continue;
          (n.d[variant] = n.d[variant] || {})[P[i].n] = st.vals[A[i]];
          prev[i] = A[i];
        }
      });
      const A = ref[n.id];
      if (!A) continue;
      if (V(A, 'display') === 'none') hidden++;
      if (n.tag === 'img' && n.el.localName === 'canvas') { const b = n.d[''] = n.d[''] || {}; if (!b.width) b.width = Math.round(n.el.getBoundingClientRect().width) + 'px'; if (!b.height) b.height = Math.round(n.el.getBoundingClientRect().height) + 'px'; }
    }
    rulePass();
    const out = (n) => {
      const A = ref[n.id], o2 = { t: n.tag, a: attrsOf(n), d: n.d, c: [] };
      const si = bp.secIndex ? bp.secIndex.get(n.el) : undefined;
      if (si !== undefined && o.sections !== false) o2.sec = si;
      if (A && /^(inline|contents|ruby)/.test(V(A, 'display'))) o2.i = 1;
      if (A && /^(pre|pre-wrap|pre-line|break-spaces)$/.test(V(A, 'white-space'))) o2.p = 1;   // whitespace is content in here
      if (n.g) o2.g = n.g;
      if (n.peer) o2.peer = n.peer;
      if (n.tag === 'svg') { const s = svgOf(n, A); o2.a = s.a; o2.c = s.c; return o2; }
      if (A) {
        for (const which of ['before', 'after']) { const d = pseudoOf(n, which, A); if (d) n.d[which] = Object.assign(d, n.d[which] || {}); }
        if ((n.tag === 'input' || n.tag === 'textarea') && n.el.placeholder) { const cs = getComputedStyle(n.el, '::placeholder'); n.d.placeholder = { color: cs.color }; if (cs.opacity !== '1') n.d.placeholder.opacity = cs.opacity; }
        if (n.el.localName === 'dialog' && n.el.open && n.el.matches(':modal')) st.notes.modals = (st.notes.modals || 0) + 1;
      }
      n.kids.forEach((k, i) => {
        if (typeof k === 'number') o2.c.push(out(st.nodes[k]));
        else if (A) { const t = textOf(k, n, A, i); if (t != null) { if (typeof o2.c[o2.c.length - 1] === 'string') o2.c[o2.c.length - 1] += t; else o2.c.push(t); } }
      });
      return o2;
    };
    const root = st.nodes[0], page = {};
    let tree = out(root);
    if (st.rootIsBody) {
      const id = new WeakMap(), nodes = st.nodes.map((n) => ({ p: n.parent, k: 0 }));
      for (const n of st.nodes) { id.set(n.el, n.id); let k = 0; for (const c of n.kids) if (typeof c === 'number') nodes[c].k = k++; }
      bp.pageIr = { id, nodes };
    }
    if (st.rootIsBody) {
      // The body becomes a plain box, so something has to stand in for <html> and the canvas: an outer wrapper that
      // is at least the viewport tall, keeps the body's margins inside (the root never collapses them) and paints
      // the page background, which CSS takes from <html>, or from <body> when <html> has none.
      const he = doc.documentElement, hs = getComputedStyle(he);
      const clear = (c) => !c || c === 'transparent' || /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\)/.test(c);
      const BG = ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-attachment', 'background-clip', 'background-origin'];
      const canvas = { display: 'flow-root', 'min-height': '100vh' }, cd = { '': canvas };
      if (!clear(hs.backgroundColor) || hs.backgroundImage !== 'none') {
        if (!clear(hs.backgroundColor)) canvas['background-color'] = hs.backgroundColor;
        if (hs.backgroundImage !== 'none') for (const k of BG.slice(1, 6)) canvas[k] = hs.getPropertyValue(k);
      } else for (const [variant, d] of Object.entries(tree.d)) for (const k of BG) if (d[k] !== undefined) { (cd[variant] = cd[variant] || {})[k] = d[k]; delete d[k]; }
      // Which element scrolls the page: CSS hands the <body>'s overflow to the viewport when <html> has none of its own.
      // A <div> standing in for the body must then not keep it, or the page would scroll inside a box.
      const hov = [hs.overflowX, hs.overflowY], own = (v) => v && v !== 'visible';
      let clipX = false;
      if (!own(hov[0]) && !own(hov[1])) {
        for (const d of Object.values(tree.d)) { if (/^(hidden|clip)$/.test(d['overflow-x'] || '')) clipX = true; delete d['overflow-x']; delete d['overflow-y']; }
        if (/^(hidden|clip)$/.test(getComputedStyle(doc.body).overflowX)) clipX = true;
      } else if (/^(hidden|clip)$/.test(hov[0])) clipX = true;
      if (clipX) canvas['overflow-x'] = 'clip';
      page.viewport = 1;
      let hh = ''; try { hh = String(he.computedStyleMap().get('height')); } catch (e) {}
      if (/^[\d.]+%$/.test(hh)) canvas.height = parseFloat(hh) + 'vh'; else if (/^[\d.]+px$/.test(hh)) canvas.height = hh;
      for (const side of SIDES) for (const k of ['margin', 'padding']) { const v = hs.getPropertyValue(`${k}-${side}`); if (v && v !== '0px') canvas[`${k}-${side}`] = v; }
      page.lang = he.lang || ''; page.dir = he.dir || '';
      tree = { t: 'div', a: {}, d: cd, c: [tree] };
    }
    const res = { version: 1, url: location.href, title: doc.title, viewport: { vw: innerWidth, vh: innerHeight }, steps: steps.map((s) => ({ min: s.min, key: s.key })), rootIsBody: st.rootIsBody, page,
      stats: { nodes: st.nodes.length, hidden, goneAtSomeWidth: gone, groups: st.groups, ...st.notes }, inline: st.inline, shots: st.shots, tree };
    h.host.remove(); st.host = null; st.samples = {}; st.nodes = []; st.idOf = new WeakMap(); st.inline = []; st.shots = [];
    return res;
  };
})();
