// Browser Pilot page library. Runs in an isolated world: same DOM as the page, separate JS globals.
// No timers in here on purpose: hidden/background tabs throttle them, so all waiting happens in the daemon.
(() => {
  if (globalThis.__bp) return;
  const S = __bpShared;
  const bp = (globalThis.__bp = { refs: new Map(), elRef: new WeakMap(), seq: 0, inview: new WeakMap(), secEls: [], secIndex: new Map(), mut: 0, S });
  const doc = document;
  const HTML_NS = 'http://www.w3.org/1999/xhtml';

  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const q = (s) => '"' + s.replace(/"/g, "'") + '"';
  bp.norm = norm; bp.cut = cut;

  try { new MutationObserver((l) => { bp.mut += l.length; }).observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) {}

  // ---- frames of the same site -------------------------------------------------------------------------------
  // An <iframe> of the page's own origin is part of what the user sees and fills in (an address form, a payment
  // step of the same app). Its document can be read from here, so its controls are listed, found and acted on like
  // the page's own. A frame of another site cannot be read from the page and stays a single "iframe" line.
  const frameDoc = (f) => { try { const d = f.contentDocument; return d && d.documentElement && d.defaultView ? d : null; } catch (e) { return null; } };
  const frameOf = (el) => { try { const w = el.ownerDocument.defaultView; return w && w !== window ? w.frameElement : null; } catch (e) { return null; } };
  const vis1 = (el) => !el.checkVisibility || el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
  /** Every document that can be read: this one, then each shown same-origin frame's (nested ones too). */
  const allDocs = (d = doc, out = [], depth = 0) => { out.push(d); if (depth < 4) for (const f of d.querySelectorAll('iframe,frame')) { const fd = frameDoc(f); if (fd && shownIn(f)) allDocs(fd, out, depth + 1); } return out; };
  const shownIn = (el) => { for (let e = el; e; e = frameOf(e)) if (!vis1(e)) return false; return true; };
  const shown = (el) => (el.ownerDocument === doc ? vis1(el) : shownIn(el));
  /** An element's box in the top page's viewport, whichever frame it is in. */
  const topRect = (el) => {
    const r = el.getBoundingClientRect();
    let x = r.left, y = r.top;
    for (let f = frameOf(el); f; f = frameOf(f)) { const fr = f.getBoundingClientRect(); x += fr.left + f.clientLeft; y += fr.top + f.clientTop; }
    return { left: x, top: y, width: r.width, height: r.height, right: x + r.width, bottom: y + r.height };
  };
  bp.frameDoc = frameDoc; bp.allDocs = allDocs; bp.topRect = topRect; bp.frameOf = frameOf;
  const kids = (el) => (el.shadowRoot ? [...el.shadowRoot.children, ...el.children] : el.children);
  bp.shown = shown; bp.kids = kids;
  const pageRect = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)]; };
  bp.pageRect = pageRect;

  function cssPath(el) {
    const parts = [];
    const only = (sel) => { try { return doc.querySelectorAll(sel).length === 1; } catch (x) { return false; } };
    for (let e = el; e && e.nodeType === 1 && e !== doc.documentElement; e = e.parentElement) {
      if (e === doc.body) { if (!parts.length) parts.unshift('body'); break; }
      if (e.id && only('#' + CSS.escape(e.id))) { parts.unshift('#' + CSS.escape(e.id)); break; }
      const tag = e.localName.replace(/:/g, '\\:');
      const cls = e.classList && e.classList[0] ? tag + '.' + CSS.escape(e.classList[0]) : null;
      if (cls && only(cls)) { parts.unshift(cls); break; }
      let i = 1, same = 0;
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === e.localName) i++;
      for (let s = e.nextElementSibling; s && !same; s = s.nextElementSibling) if (s.localName === e.localName) same = 1;
      parts.unshift(i === 1 && !same ? tag : tag + ':nth-of-type(' + i + ')');
    }
    return parts.join(' > ') || 'html';
  }
  bp.cssPath = cssPath;
  /** Index path from <html>; identical in every JS world, so the daemon can join isolated-world and main-world data. */
  bp.domPath = (el) => { const p = []; for (let e = el; e && e.parentElement; e = e.parentElement) p.unshift(Array.prototype.indexOf.call(e.parentElement.children, e)); return p.join('/'); };

  function deepQuery(sel, root = doc) {
    let el = null;
    try { el = root.querySelector(sel); } catch (e) { throw new Error('Invalid selector: ' + sel); }
    if (el) return el;
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) { el = deepQuery(sel, h.shadowRoot); if (el) return el; }
    if (root === doc) for (const d of allDocs().slice(1)) { el = deepQuery(sel, d); if (el) return el; }
    return null;
  }

  // ---- roles / names (pragmatic approximation of the accessibility tree) -------------------------------------
  const INPUT_ROLE = { checkbox: 'checkbox', radio: 'radio', range: 'slider', submit: 'button', button: 'button', reset: 'button', image: 'button', search: 'searchbox', file: 'file' };
  const TAG_ROLE = { button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button', nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', aside: 'complementary', form: 'form', dialog: 'dialog', table: 'table', ul: 'list', ol: 'list', img: 'img', section: 'region', article: 'article' };
  const LANDMARK = new Set(['navigation', 'main', 'banner', 'contentinfo', 'complementary', 'form', 'dialog', 'region', 'article', 'alertdialog', 'menu', 'tablist', 'tabpanel', 'list', 'table', 'toolbar', 'search']);
  const ACTIVE_ROLE = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'checkbox', 'radio', 'combobox', 'textbox', 'searchbox', 'slider', 'treeitem', 'spinbutton']);
  const ACTIVE_SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]';
  bp.ACTIVE_SEL = ACTIVE_SEL;

  function roleOf(el) {
    const r = el.getAttribute('role');
    if (r) return r.split(' ')[0];
    const t = el.localName;
    if (t === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (t === 'input') return INPUT_ROLE[el.type] || 'textbox';
    if (/^h[1-6]$/.test(t)) return 'heading';
    return TAG_ROLE[t] || '';
  }
  function nameOf(el, max = 80) {
    let n = el.getAttribute('aria-label');
    if (!n) { const ids = el.getAttribute('aria-labelledby'); if (ids) n = ids.split(/\s+/).map((i) => { const e = (el.ownerDocument || doc).getElementById(i); return e ? e.textContent : ''; }).join(' '); }
    const t = el.localName;
    if (!n && (t === 'input' || t === 'select' || t === 'textarea')) {
      if (el.labels && el.labels.length) n = el.labels[0].textContent;
      if (!n) n = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || (t === 'input' && /^(submit|button|reset)$/.test(el.type) ? el.value : '');
    }
    if (!n && t === 'img') n = el.getAttribute('alt') || el.getAttribute('title');
    if (!n) n = el.innerText || el.textContent;
    if (!norm(n)) { const im = el.querySelector && el.querySelector('img[alt],svg[aria-label],[title]'); if (im) n = im.getAttribute('alt') || im.getAttribute('aria-label') || im.getAttribute('title'); }
    if (!norm(n)) n = el.getAttribute('title') || '';
    return cut(norm(n), max);
  }
  bp.roleOf = roleOf; bp.nameOf = nameOf;

  function isActive(el, cs) {
    const t = el.localName;
    if (t === 'a') return el.hasAttribute('href');
    if (t === 'button' || t === 'select' || t === 'textarea' || t === 'summary') return true;
    if (t === 'input') return el.type !== 'hidden';
    const r = el.getAttribute('role');
    if (r && ACTIVE_ROLE.has(r.split(' ')[0])) return true;
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return true;
    if (el.hasAttribute('onclick')) return true;
    const ti = el.getAttribute('tabindex');
    if (ti !== null && Number(ti) >= 0) return true;
    if (cs && cs.cursor === 'pointer') { const p = el.parentElement; return !p || getComputedStyle(p).cursor !== 'pointer'; }
    return false;
  }
  bp.isActive = isActive;

  bp.ref = (el) => {
    let r = bp.elRef.get(el);
    if (!r) { r = 'e' + ++bp.seq; bp.elRef.set(el, r); bp.refs.set(r, new WeakRef(el)); }
    return r;
  };

  /** Every shown element a text query can mean, best first: exact matches before partial ones, controls before plain text. */
  function allByText(text) {
    const want = norm(text).toLowerCase();
    const exact = [], partial = [], seen = new Set();
    const lift = (el) => { for (let e = el, i = 0; e && i < 5; e = e.parentElement, i++) if (isActive(e)) return e; return el; };
    const add = (list, el) => { if (!seen.has(el)) { seen.add(el); list.push(el); } };
    for (const D of allDocs()) {
      const w = D.createTreeWalker(D.body || D.documentElement, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const p = n.parentElement;
        if (!p || !shown(p) || /^(script|style|noscript)$/.test(p.localName)) continue;
        const own = norm(n.data).toLowerCase();
        if (!own) continue;
        if (own === want || norm(p.innerText || '').toLowerCase() === want) add(exact, lift(p));
        else if (own.includes(want)) add(partial, lift(p));
      }
      for (const el of D.querySelectorAll('input,textarea,select,[aria-label],[title],img[alt]')) {
        const v = norm(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('title') || el.value).toLowerCase();
        if (v && shown(el)) { if (v === want) add(exact, el); else if (v.includes(want)) add(partial, el); }
      }
    }
    const rank = (list) => [...list.filter((e) => isActive(e)), ...list.filter((e) => !isActive(e))];
    return exact.length ? rank(exact) : rank(partial);
  }
  const everything = (root = doc, out = []) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) everything(el.shadowRoot, out); else if (el.localName === 'iframe' || el.localName === 'frame') { const fd = frameDoc(el); if (fd && shownIn(el)) everything(fd, out); } } return out; };
  bp.everything = () => everything();
  /** role=button[name="Save"] · role=tab[name=/over/i] · role=checkbox (name is the accessible name; exact unless a regex) */
  function allByRole(q0) {
    const m = /^([\w-]+)\s*(?:\[\s*name\s*=\s*(?:"([^"]*)"|'([^']*)'|\/(.+)\/(i?)|([^\]]*))\s*\])?$/.exec(q0.trim());
    if (!m) throw new Error('Invalid role locator: role=' + q0 + '   (role=button, role=button[name="Save"], role=link[name=/more/i])');
    const role = m[1].toLowerCase(), re = m[4] ? new RegExp(m[4], m[5] || '') : null, name = m[2] ?? m[3] ?? m[6];
    const want = name == null ? null : norm(name).toLowerCase();
    return everything().filter((el) => roleOf(el) === role && shown(el) && (re ? re.test(nameOf(el, 200)) : want == null || norm(nameOf(el, 200)).toLowerCase() === want));
  }
  /** label=Email: the control a <label>, aria-label or aria-labelledby names. */
  function allByLabel(text) {
    const want = norm(text).toLowerCase(), out = new Set();
    const ok = (v) => { v = norm(v || '').toLowerCase().replace(/\s*\*$/, ''); return v === want ? 2 : v.includes(want) ? 1 : 0; };
    const hits = [];
    // a control in a shadow root is labelled there (aria-label) or by the page around its host; frames have their own labels
    const roots = [];
    for (const D of allDocs()) { roots.push(D); for (const el of D.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot); }
    for (const R of roots) {
      const D = R.ownerDocument || R;
      for (const l of R.querySelectorAll('label')) { const k = ok(l.innerText || l.textContent); if (!k) continue; const c = l.control || l.querySelector('input,textarea,select,[contenteditable],[role=textbox],[role=combobox]'); if (c) hits.push([k, c]); }
      for (const el of R.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],[role=combobox],[role=checkbox],[role=radio],[role=switch],[role=slider]')) {
        const lb = el.getAttribute('aria-labelledby');
        const k = Math.max(ok(el.getAttribute('aria-label')), lb ? ok(lb.split(/\s+/).map((id) => ((R.getElementById ? R.getElementById(id) : null) || D.getElementById(id) || {}).textContent || '').join(' ')) : 0);
        if (k) hits.push([k, el]);
      }
    }
    const best = Math.max(0, ...hits.map((h) => h[0]));
    for (const [k, el] of hits) if (k === best && (shown(el) || el.type === 'file' || el.type === 'checkbox' || el.type === 'radio')) out.add(el);
    return [...out];
  }
  const attrAll = (names, text, exactOnly) => { const want = norm(text).toLowerCase(), ex = [], pa = []; for (const el of everything()) for (const n of names) { const v = el.getAttribute(n); if (v == null) continue; const k = norm(v).toLowerCase(); if (k === want) ex.push(el); else if (!exactOnly && k.includes(want)) pa.push(el); break; } return (ex.length ? ex : pa).filter((el) => shown(el)); };
  const LOCATOR = /^(text|role|label|placeholder|testid|alt|title)=/;
  /** All elements a target can mean. A CSS selector means its first match (as querySelector does); the others can be several. */
  function matches(target) {
    const m = LOCATOR.exec(target), v = m ? target.slice(m[0].length) : '';
    if (!m) { const el = deepQuery(target); return el ? [el] : []; }
    if (m[1] === 'text') return allByText(v);
    if (m[1] === 'role') return allByRole(v);
    if (m[1] === 'label') return allByLabel(v);
    if (m[1] === 'placeholder') return attrAll(['placeholder', 'aria-placeholder'], v);
    if (m[1] === 'testid') return attrAll(['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'], v, true);
    return attrAll([m[1]], v);
  }
  bp.matches = (target) => matches(target).slice(0, 12).map((el) => describe(el));

  bp.resolve = (target, hint) => {
    if (typeof target !== 'string' || !target) throw new Error('Missing target (a ref like e12, a CSS selector, or text=Label)');
    if (/^e\d+$/.test(target)) {
      const w = bp.refs.get(target), el = w && w.deref();
      if (el && el.isConnected) return el;
      if (hint && hint.sel) {
        let c = null; try { c = doc.querySelector(hint.sel); } catch (e) {}
        if (c && (!hint.text || nameOf(c, 40).slice(0, 16) === hint.text.slice(0, 16))) { bp.refs.set(target, new WeakRef(c)); bp.elRef.set(c, target); return c; }
      }
      throw new Error(`Ref ${target} is stale (the page changed). Run \`pilot snap\` again.`);
    }
    // "text=Save >> nth=1" picks among several matches (0 is the first)
    const nm = /\s*>>\s*nth=(-?\d+)\s*$/.exec(target), base = nm ? target.slice(0, nm.index) : target;
    const all = matches(base), el = nm ? all[Number(nm[1]) < 0 ? all.length + Number(nm[1]) : Number(nm[1])] : all[0];
    if (!el) {
      // a bare word that is not an HTML tag ("e" cut from a ref, "Quality" meant as text) is almost never a CSS selector
      let why = '';
      if (!LOCATOR.test(base) && /^[a-z][\w]*$/i.test(base)) {
        let unknown = false; try { unknown = doc.createElement(base) instanceof HTMLUnknownElement; } catch (e) {}
        if (unknown) why = ` (read as a CSS selector for an element <${base}>, which is not an HTML tag). A ref has digits (e12, from pilot snap); for an element by what it says: 'text=${base}'`;
      }
      throw new Error('No element matches ' + target + (nm && all.length ? ` (${all.length} match ${base})` : '') + why);
    }
    bp.lastMatch = nm || all.length < 2 ? null : { n: all.length, others: all.slice(1, 5).map((e) => describe(e)) };
    return el;
  };

  function describe(el) { const r = roleOf(el) || el.localName, n = nameOf(el, 50); return bp.ref(el) + ' ' + r + (n ? ' ' + q(n) : ''); }
  /**
   * A way to find this element again without a snapshot: its id, a test id, its name, its label, its text.
   * Only when that is both steady (not a generated value) and matches this element alone; otherwise null.
   */
  function locator(el) {
    const steady = (v) => !!v && v.length <= 60 && !/\d{4,}|[0-9a-f]{8,}|^:|:$|^(ember|react|radix|headlessui|mui|rc|el)[-_:]?\d/i.test(v);
    const only = (sel) => { try { const m = doc.querySelectorAll(sel); return m.length === 1 && m[0] === el; } catch (e) { return false; } };
    const quoted = (v) => '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    if (steady(el.id) && only('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-cy', 'data-qa', 'name', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(a);
      if (steady(v)) { const sel = el.localName + '[' + a + '=' + quoted(v) + ']'; if (only(sel)) return sel; }
    }
    const n = nameOf(el, 60);
    if (n && n.length >= 2 && !/\d{4,}/.test(n)) { try { const m = allByText(n); if (m.length === 1 && m[0] === el) return 'text=' + n; } catch (e) {} }
    return null;
  }
  bp.describe = (t, h) => describe(bp.resolve(t, h));

  /** Scroll the target into view and return a clickable viewport point. */
  /**
   * A layer over most of the page that is not the page's own content: an open dialog's backdrop, a drawer, a cookie
   * wall. What is on top at nine points of the viewport is climbed to its outermost fixed or absolute ancestor that
   * covers at least half the viewport; that layer must be on top at three or more of the points, and over at least
   * three controls that are not inside it (so a full-screen app shell, which holds the controls, is not one).
   */
  function coverEl() {
    const W = innerWidth, H = innerHeight, votes = new Map();
    for (const fx of [0.15, 0.5, 0.85]) for (const fy of [0.2, 0.5, 0.8]) {
      let best = null;
      for (let e = doc.elementFromPoint(W * fx, H * fy); e && e !== doc.body && e !== doc.documentElement; e = e.parentElement) {
        if (!/^(fixed|absolute)$/.test(getComputedStyle(e).position)) continue;
        const r = e.getBoundingClientRect();
        if (r.width * r.height >= 0.5 * W * H) best = e;
      }
      if (best) votes.set(best, (votes.get(best) || 0) + 1);
    }
    let layer = null, n = 0;
    for (const [e, v] of votes) if (v > n) { layer = e; n = v; }
    if (!layer || n < 3) return null;
    let covered = 0;
    for (const c of doc.querySelectorAll('a[href],button,input,select,textarea,[role=button],[role=link],[role=tab],[role=menuitem]')) {
      if (layer.contains(c) || !shown(c)) continue;
      const r = c.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (r.width < 2 || r.height < 2 || x < 0 || y < 0 || x >= W || y >= H) continue;
      const top = doc.elementFromPoint(x, y);
      if (top && layer.contains(top) && ++covered >= 3) break;
    }
    return covered >= 3 ? layer : null;
  }
  const coverInfo = (el) => { const r = el.getBoundingClientRect(); return { desc: describe(el), pct: Math.round(100 * Math.min(1, (r.width * r.height) / (innerWidth * innerHeight))) }; };
  bp.coverLayer = () => { const el = coverEl(); return el ? coverInfo(el) : null; };

  /** Where an element is now, without scrolling or touching it: for telling apart several that say the same. */
  bp.placeOf = (target, hint) => {
    const el = bp.resolve(target, hint);
    if (!shown(el)) return { hidden: true };
    const r = topRect(el);
    if (r.width < 1 || r.height < 1) return { hidden: true };
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    return { x, y, off: x < 0 || y < 0 || x >= innerWidth || y >= innerHeight };
  };
  bp.point = (target, hint) => {
    bp.lastMatch = null;
    const el = bp.resolve(target, hint), also = bp.lastMatch;
    if (!shown(el)) throw new Error(`${describe(el)} is not visible`);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = topRect(el);
    if (r.width < 1 || r.height < 1) throw new Error(`${describe(el)} has no size (hidden?)`);
    // what is on top at a point of the page, looking into shadow roots and same-origin frames
    const hitAt = (x, y) => {
      let D = doc, hit = null;
      for (let i = 0; i < 6; i++) {
        hit = D.elementFromPoint(x, y);
        while (hit && hit.shadowRoot && hit.shadowRoot.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
        const fd = hit && (hit.localName === 'iframe' || hit.localName === 'frame') ? frameDoc(hit) : null;
        if (!fd) break;
        const fr = hit.getBoundingClientRect(); x -= fr.left + hit.clientLeft; y -= fr.top + hit.clientTop; D = fd;
      }
      return hit;
    };
    const off = el.matches(':disabled') || (el.closest('[aria-disabled="true"]') && !el.closest('[aria-disabled="false"]'));
    const spots = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.1, 0.1]];
    let pt = null, top = null;
    for (const [fx, fy] of spots) {
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width * fx)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height * fy));
      const hit = hitAt(x, y);
      if (!top) top = hit;
      if (hit && (hit === el || el.contains(hit) || hit.contains(el))) { pt = { x, y }; break; }
    }
    const first = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    // a styled checkbox or radio sits under its own label: a click there still reaches it
    const own = !pt && top && el.labels && [...el.labels].some((l) => l === top || l.contains(top));
    // covered by a layer over the whole page (an open dialog): say so, so the next step is to close it, not to retry
    const L = !pt && !own && top ? coverEl() : null, layer = L && L.contains(top) && !L.contains(el) ? coverInfo(L) : null;
    return { ...(pt || first), desc: describe(el), obscuredBy: pt || own ? null : top ? describe(top) : 'nothing', layer, disabled: !!off, box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      also, tag: el.localName, type: el.type || '', checked: el.localName === 'input' && /^(checkbox|radio)$/.test(el.type) ? el.checked : /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(el.getAttribute('role') || '') ? el.getAttribute('aria-checked') === 'true' : null,
      loc: locator(el), role: roleOf(el) || el.localName, name: nameOf(el, 60) };
  };

  /**
   * What is under a point of the viewport, looking into shadow roots and same-origin frames. A frame of another site
   * is as far as can be seen: cross is then true, and what is inside it at that point stays unknown.
   */
  bp.at = (x, y) => {
    let D = doc, ox = 0, oy = 0, hit = null;
    for (let i = 0; i < 6; i++) {
      hit = D.elementFromPoint(x - ox, y - oy);
      while (hit && hit.shadowRoot) { const h = hit.shadowRoot.elementFromPoint(x - ox, y - oy); if (!h || h === hit) break; hit = h; }
      if (!hit || !/^(iframe|frame)$/.test(hit.localName)) break;
      const fd = frameDoc(hit);
      if (!fd) { const r = topRect(hit); return { desc: describe(hit), name: '', cross: true, src: cut(hit.src || '', 100), box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] }; }
      const fr = hit.getBoundingClientRect(); ox += fr.left + hit.clientLeft; oy += fr.top + hit.clientTop; D = fd;
    }
    return hit ? { desc: describe(hit), name: nameOf(hit, 60), cross: false, type: hit.type || '' } : { desc: 'nothing', name: '', cross: false };
  };

  bp.focus = (target, hint, clear) => {
    const el = bp.resolve(target, hint);
    el.focus();
    if (clear) { if (el.select) el.select(); else (el.ownerDocument || doc).execCommand('selectAll'); }
    else {
      // typed text goes after what is there, wherever the click put the caret (a click in the middle of a long value)
      try { if (typeof el.value === 'string' && el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); } catch (e) {}
      if (el.isContentEditable) { const D = el.ownerDocument || doc, r = D.createRange(), sel = D.getSelection(); r.selectNodeContents(el); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
    }
    return { desc: describe(el), editable: el.isContentEditable || /^(input|textarea)$/.test(el.localName), hasText: !!(el.value || (el.isContentEditable && el.textContent)) };
  };

  /**
   * Fields that do not take typed characters: a date or time (the browser shows its own segmented editor, in the
   * user's locale), a colour, a slider. Their value is set the way the page's own script would read it, with the
   * events a person's change fires. null for every other field (those are typed into). A value the field does not
   * accept is refused with the format it takes, and the field is left as it was.
   */
  bp.setDirect = (target, hint, value) => {
    const el = bp.resolve(target, hint);
    if (el.localName !== 'input' || !/^(date|time|datetime-local|month|week|color|range)$/.test(el.type)) return null;
    if (el.disabled || el.readOnly) throw new Error(describe(el) + ' is ' + (el.disabled ? 'disabled' : 'read-only'));
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'), prev = el.value, want = String(value);
    const takes = { date: 'a date as YYYY-MM-DD', time: 'a time as HH:MM', 'datetime-local': 'a date and time as YYYY-MM-DDTHH:MM', month: 'a month as YYYY-MM', week: 'a week as YYYY-Www', color: 'a colour as #rrggbb', range: `a number from ${el.min || 0} to ${el.max || 100}${el.step && el.step !== 'any' && el.step !== '1' ? ' in steps of ' + el.step : ''}` }[el.type];
    el.focus();
    d.set.call(el, want);
    const ok = want === '' ? el.value === '' || el.type === 'range' || el.type === 'color' : el.type === 'range' ? Number(el.value) === Number(want) : el.value.toLowerCase() === want.toLowerCase();
    if (!ok) { d.set.call(el, prev); throw new Error(`${describe(el)} takes ${takes}; "${want}" is not that${el.type === 'range' && Number.isFinite(Number(want)) ? ' (out of range or between steps)' : ''}. The field was left as it was.`); }
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    return { desc: describe(el), value: el.value, kind: el.type };
  };

  bp.selectOption = (target, hint, value) => {
    const el = bp.resolve(target, hint);
    if (el.localName !== 'select') throw new Error(describe(el) + ' is not a <select>');
    const want = norm(value).toLowerCase(), ix = /^index=(\d+)$/.exec(value);
    const opt = ix ? el.options[Number(ix[1])] : [...el.options].find((o) => o.value === value) || [...el.options].find((o) => norm(o.textContent).toLowerCase() === want) || [...el.options].find((o) => norm(o.textContent).toLowerCase().includes(want));
    if (opt && opt.disabled) throw new Error(`Option "${norm(opt.textContent)}" is disabled`);
    if (!opt) throw new Error(`No option "${value}". Options: ${[...el.options].map((o) => norm(o.textContent)).slice(0, 20).join(' | ')}`);
    el.value = opt.value;
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    return describe(el) + ' = ' + q(norm(opt.textContent));
  };

  /**
   * The <input type=file> a target stands for: the input itself, one inside it, or the one its label points at; with
   * no target, the page's only one. When the target has none of its own (a button that opens the chooser) the answer
   * is found:false, with `near`: the one file input next to it, if there is exactly one. The daemon then catches the
   * chooser the target opens, and falls back to `near` only when none opens. __bp._file is the input to fill.
   */
  bp.fileInput = (target, hint) => {
    const isFile = (e) => !!e && e.localName === 'input' && e.type === 'file';
    bp._file = null; bp._near = null;
    if (!target) {
      const all = doc.querySelectorAll('input[type=file]');
      if (all.length !== 1) throw new Error(all.length ? `This page has ${all.length} file inputs: say which one (pilot upload REF FILE).` : 'This page has no file input. If it only creates one after a click, give the control that opens the chooser: pilot upload REF FILE');
      bp._file = all[0];
    } else {
      const t = bp.resolve(target, hint), lab = t.closest ? t.closest('label') : null;
      bp._file = isFile(t) ? t : t.querySelector('input[type=file]') || (lab && (isFile(lab.control) ? lab.control : lab.querySelector('input[type=file]'))) || null;
      if (!bp._file) {
        for (let p = t.parentElement, i = 0; !bp._near && p && i < 3; p = p.parentElement, i++) { const c = p.querySelectorAll('input[type=file]'); if (c.length === 1) bp._near = c[0]; }
        return { found: false, desc: describe(t), near: bp._near ? describe(bp._near) : null, nearMultiple: !!(bp._near && bp._near.multiple) };
      }
    }
    return { found: true, desc: describe(bp._file), multiple: !!bp._file.multiple, accept: bp._file.accept || '' };
  };
  /** Use the file input next to the target (see fileInput). */
  bp.fileNear = () => { bp._file = bp._near; bp._near = null; return !!bp._file; };
  /** What the input holds now that the files are set. */
  bp.fileDone = () => { const f = bp._file; bp._file = null; return f ? { n: f.files.length, names: [...f.files].map((x) => x.name) } : null; };
  /** What a control holds now (after typing, checking, choosing), and whether the browser calls it valid. */
  bp.valueOf = (target, hint) => {
    const el = bp.resolve(target, hint);
    return { value: el.localName === 'select' ? [...el.selectedOptions].map((o) => norm(o.textContent)).join(', ') : el.value !== undefined ? String(el.value) : norm(el.textContent), checked: el.checked ?? null,
      valid: el.validity ? el.validity.valid : null, message: el.validationMessage || '' };
  };

  // ---- a pointer that shows where the agent is acting ---------------------------------------------------------
  // Drawn in the page (it is not the real mouse), so the person watching can follow what is being clicked, hovered
  // or typed into. It never takes events, is left out of every capture (data-bp-overlay) and fades when idle.
  bp.cursor = (x, y, kind) => {
    let c = bp._cur;
    if (!c || !c.isConnected) {
      c = bp._cur = doc.createElement('div');
      c.setAttribute('data-bp-overlay', 'pointer'); c.setAttribute('aria-hidden', 'true');
      c.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;transition:transform .22s cubic-bezier(.2,.7,.2,1),opacity .4s;opacity:0;will-change:transform';
      c.innerHTML = '<div style="position:absolute;left:-17px;top:-17px;width:34px;height:34px;border-radius:50%;border:2px solid #e8590c;opacity:0;transform:scale(.3)"></div>' +
        '<svg width="22" height="26" viewBox="0 0 22 26" style="position:absolute;left:-2px;top:-2px;overflow:visible;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))"><path d="M2 2 L2 20 L7 15.5 L10.3 23 L13.6 21.5 L10.4 14.2 L17 14 Z" fill="#e8590c" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
        '<div style="position:absolute;left:16px;top:20px;padding:1px 6px;border-radius:8px;background:#e8590c;color:#fff;font:600 10px/14px system-ui,sans-serif;white-space:nowrap">Pilot</div>';
      for (const x of c.querySelectorAll('*')) x.setAttribute('data-bp-overlay', 'pointer');
      (doc.body || doc.documentElement).appendChild(c);
      if (bp._curAt) c.style.transform = `translate(${bp._curAt[0]}px,${bp._curAt[1]}px)`;
      c.getBoundingClientRect();
    }
    bp._curAt = [x, y];
    c.style.opacity = '1'; c.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    const ring = c.firstChild;
    if (kind === 'click' || kind === 'down') setTimeout(() => { if (!ring.animate) return; ring.animate([{ opacity: .9, transform: 'scale(.3)' }, { opacity: 0, transform: 'scale(1.25)' }], { duration: 420, easing: 'ease-out' }); }, 200);
    clearTimeout(bp._curT); bp._curT = setTimeout(() => { if (c.isConnected) c.style.opacity = '0'; }, 4000);
    return true;
  };
  bp.cursorHide = () => { const c = bp._cur; if (c && c.isConnected) { c.style.transition = 'none'; c.style.opacity = '0'; c.getBoundingClientRect(); c.style.transition = 'transform .22s cubic-bezier(.2,.7,.2,1),opacity .4s'; } return true; };

  bp.info = () => {
    const se = doc.scrollingElement || doc.documentElement;
    return { url: location.href, title: doc.title, ready: doc.readyState, vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, cw: doc.documentElement.clientWidth,
      scrollX: Math.round(scrollX), scrollY: Math.round(scrollY), docW: se.scrollWidth, docH: se.scrollHeight, hidden: doc.hidden, lang: doc.documentElement.lang || '',
      status: (performance.getEntriesByType('navigation')[0] || {}).responseStatus || 0 };
  };
  /** Cheap "is the page still changing" probe, compared across calls by the daemon. */
  bp.probe = () => {
    let pend = 0;
    for (const im of doc.images) if (!im.complete && (im.currentSrc || im.src) && im.loading !== 'lazy') pend++;
    return { ready: doc.readyState, res: performance.getEntriesByType('resource').length, imgs: pend, fonts: doc.fonts ? doc.fonts.status : 'loaded', h: (doc.scrollingElement || doc.documentElement).scrollHeight, mut: bp.mut, url: location.href };
  };
  /** Hide/show one element without moving anything, so what lies behind it can be photographed. */
  bp.veil = (target, on) => {
    const el = bp.resolve(target);
    if (on) { bp._veil = [el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')]; el.style.setProperty('visibility', 'hidden', 'important'); }
    else if (bp._veil) { if (bp._veil[0]) el.style.setProperty('visibility', bp._veil[0], bp._veil[1]); else el.style.removeProperty('visibility'); if (!el.getAttribute('style')) el.removeAttribute('style'); bp._veil = null; }
    return true;
  };
  bp.text = (sel) => cut(((sel ? bp.resolve(sel) : doc.body) || doc.documentElement).innerText || '', 200000);
  bp.html = (sel, max = 400000) => cut((sel ? bp.resolve(sel) : doc.documentElement).outerHTML, max);
  bp.check = (cond) => {
    if (cond.startsWith('text=')) return (doc.body.innerText || '').toLowerCase().includes(cond.slice(5).toLowerCase());
    return matches(cond).some((el) => shown(el));
  };

  // ---- interactive snapshot ---------------------------------------------------------------------------------
  bp.snapshot = (o = {}) => {
    const lines = [], hints = {}, max = o.max || 350, vh = innerHeight, vw = innerWidth;
    let more = 0;
    const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'br', 'hr', 'path', 'defs']);
    const push = (depth, line) => { if (lines.length < max) lines.push('  '.repeat(Math.min(depth, 8)) + line); else more++; };
    const ownText = (el) => { let s = ''; for (const n of el.childNodes) if (n.nodeType === 3) s += n.data + ' '; return norm(s); };
    const walk = (el, depth) => {
      const tag = el.localName;
      if (SKIP.has(tag) || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('data-bp-overlay') || !shown(el)) return;
      const r = el.ownerDocument === doc ? el.getBoundingClientRect() : topRect(el);
      const inVp = r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
      const want = !o.viewport || inVp;
      const role = roleOf(el);
      let nd = depth;
      if (isActive(el, getComputedStyle(el))) {
        const container = el.querySelector(ACTIVE_SEL) && !/^(button|select|textarea|input)$/.test(tag);
        if (want && (r.width > 0 || r.height > 0)) {
          const ref = bp.ref(el), name = nameOf(el, container ? 40 : 80);
          let x = '';
          if (tag === 'input' || tag === 'textarea') {
            if (el.type === 'checkbox' || el.type === 'radio') x += el.checked ? ' [checked]' : '';
            else if (el.type !== 'submit' && el.type !== 'button') x += ' value=' + q(el.type === 'password' ? (el.value ? '•••' : '') : cut(el.value || '', 60));
          } else if (tag === 'select') x += ' value=' + q(cut(norm((el.selectedOptions[0] || {}).textContent), 40));
          else if (tag === 'a') { let h = el.getAttribute('href') || ''; try { const u = new URL(el.href); h = u.origin === location.origin ? u.pathname + u.search + u.hash : u.href; } catch (e) {} x += ' → ' + cut(h, 70); }
          for (const a of ['aria-expanded', 'aria-selected', 'aria-checked', 'aria-pressed', 'aria-current']) { const v = el.getAttribute(a); if (v && v !== 'false') x += ` [${a.slice(5)}${v === 'true' ? '' : '=' + v}]`; }
          if (el.disabled || el.getAttribute('aria-disabled') === 'true') x += ' [disabled]';
          push(depth, `${ref} ${role || 'clickable'}${name ? ' ' + q(name) : ''}${x}`);
          if (el.ownerDocument === doc) hints[ref] = { sel: cssPath(el), text: nameOf(el, 40) };
        }
        if (!container) return;
        nd = depth + 1;
      } else if (LANDMARK.has(role)) {
        if (want || el.querySelector('*')) { const l = el.getAttribute('aria-label'); push(depth, role + (l ? ' ' + q(cut(norm(l), 50)) : '')); nd = depth + 1; }
      } else if (role === 'heading') { if (want) push(depth, `${tag} ${q(cut(norm(el.innerText), 120))}`); return; }
      else if (tag === 'img' || (tag === 'svg' && role === 'img')) { const a = norm(el.getAttribute('alt') || el.getAttribute('aria-label')); if (a && want) push(depth, 'img ' + q(cut(a, 80))); return; }
      else if (tag === 'iframe' || tag === 'frame') {
        const fd = frameDoc(el), ttl = norm(el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('name'));
        // a frame of another site cannot be read, but it can be clicked and typed into by position: say where it is
        const fr = fd ? null : topRect(el), at = fr ? ` at ${Math.round(fr.left)},${Math.round(fr.top)} ${Math.round(fr.width)}×${Math.round(fr.height)}` : '';
        if (want) push(depth, 'iframe' + (ttl ? ' ' + q(cut(ttl, 50)) : '') + (el.src ? ' ' + cut(el.src, 80) : '') + (fd ? '' : `  (another site: its content cannot be read from this page; it is on screen${at}: act inside it with pilot click --at X,Y)`));
        if (fd && fd.body) walk(fd.body, depth + 1);
        return;
      }
      else if (tag === 'svg' || tag === 'canvas' || tag === 'video') { if (want && tag !== 'svg') push(depth, tag + (el.src ? ' ' + cut(el.src, 80) : '')); return; }
      else { const t = ownText(el); if ((t.length > 1 || /[\p{L}\p{N}]/u.test(t)) && want) push(depth, 'text ' + q(cut(t, 200))); }   // one letter or digit is a value ("5"); one stray mark is not
      for (const c of kids(el)) walk(c, nd);
    };
    walk(doc.body || doc.documentElement, 0);
    const i = bp.info();
    const cover = coverEl(), c = cover ? coverInfo(cover) : null;
    const head = `page ${q(cut(i.title, 80))} ${i.url}\nviewport ${i.vw}x${i.vh}, scrolled ${i.scrollY}/${Math.max(0, i.docH - i.vh)}` +
      (c ? `\ncovered  by ${c.desc} over ${c.pct}% of the page (an open dialog, drawer or overlay): what is behind it is listed but cannot be clicked until it is closed` : '');
    return { text: head + '\n' + lines.join('\n') + (more ? `\n… ${more} more lines (use --max N, --viewport, or scroll)` : ''), hints, doc: Math.round(performance.timeOrigin) };
  };

  // ---- scrolling / lazy content -----------------------------------------------------------------------------
  function scroller() {
    const se = doc.scrollingElement || doc.documentElement;
    if (se.scrollHeight > innerHeight * 1.15) return se;
    let best = null, area = 0;
    for (const el of doc.querySelectorAll('main, div, section, article, ul')) {
      if (el.scrollHeight <= el.clientHeight * 1.2 || el.clientHeight < innerHeight * 0.4) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const a = el.clientWidth * el.clientHeight;
      if (a > area) { area = a; best = el; }
    }
    return best || se;
  }
  bp.scrollPlan = () => {
    // Natively lazy images/iframes never load in a tab the browser is not painting (background tab, covered window).
    let eager = 0;
    for (const el of doc.querySelectorAll('img[loading="lazy"],iframe[loading="lazy"]')) { try { el.loading = 'eager'; eager++; } catch (e) {} }
    const s = (bp.scrollEl = scroller()), root = s === (doc.scrollingElement || doc.documentElement);
    const view = root ? innerHeight : s.clientHeight;
    bp.scroll0 = [s.scrollLeft, s.scrollTop];
    return { root, view, height: s.scrollHeight, eager, hidden: doc.hidden, steps: Math.min(60, Math.max(1, Math.ceil((s.scrollHeight - view) / (view * 0.8)))), inner: root ? null : cssPath(s) };
  };
  /** Remember how each element looks while it is on screen (scroll-reveal animations revert once you scroll away). */
  function recordInView() {
    const vh = innerHeight;
    for (const el of doc.body.getElementsByTagName('*')) {
      if (!el.hasAttribute('class') && !el.hasAttribute('style')) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > 0 && r.top < vh && r.width > 0) bp.inview.set(el, { c: el.getAttribute('class'), s: el.getAttribute('style') });
    }
  }
  bp.scrollStep = (i, record) => {
    const s = bp.scrollEl || scroller(), root = s === (doc.scrollingElement || doc.documentElement), view = root ? innerHeight : s.clientHeight;
    if (record) { try { recordInView(); } catch (e) {} }
    if (i === 'restore') s.scrollTo({ left: bp.scroll0 ? bp.scroll0[0] : 0, top: bp.scroll0 ? bp.scroll0[1] : 0, behavior: 'instant' });
    else if (i === 'top') s.scrollTo({ top: 0, behavior: 'instant' });
    else s.scrollTo({ top: Math.round(i * view * 0.8), behavior: 'instant' });
    return { y: Math.round(s.scrollTop), height: s.scrollHeight, view };
  };
  bp.scrollBy = (dir, target) => {
    if (target) { bp.resolve(target).scrollIntoView({ block: 'center', behavior: 'instant' }); return bp.info(); }
    const s = scroller(), view = s === (doc.scrollingElement || doc.documentElement) ? innerHeight : s.clientHeight;
    const n = Number(dir);
    if (dir === 'top') s.scrollTo({ top: 0, behavior: 'instant' });
    else if (dir === 'bottom') s.scrollTo({ top: s.scrollHeight, behavior: 'instant' });
    else s.scrollBy({ top: Number.isFinite(n) ? n : (dir === 'up' ? -1 : 1) * view * 0.85, behavior: 'instant' });
    return { ...bp.info(), y: Math.round(s.scrollTop), max: s.scrollHeight - view };
  };

  // ---- element picker (the user points at what they want cloned) --------------------------------------------
  bp.pick = () => new Promise((resolve) => {
    const box = doc.createElement('div'), tag = doc.createElement('div');
    box.setAttribute('data-bp-overlay', ''); tag.setAttribute('data-bp-overlay', '');
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #4f46e5;background:rgba(79,70,229,.12);border-radius:3px;display:none';
    tag.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;background:#4f46e5;color:#fff;font:12px/1.4 system-ui,sans-serif;padding:2px 7px;border-radius:3px;display:none;white-space:nowrap';
    doc.documentElement.append(box, tag);
    let cur = null;
    const paint = () => {
      if (!cur) return;
      const r = cur.getBoundingClientRect();
      box.style.cssText += `;display:block;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
      tag.textContent = `${cur.localName}${cur.id ? '#' + cur.id : ''}  ${Math.round(r.width)}×${Math.round(r.height)}   click = pick · ↑ parent · Esc cancel`;
      tag.style.cssText += `;display:block;left:${Math.max(0, r.left)}px;top:${r.top > 24 ? r.top - 22 : r.bottom + 4}px`;
    };
    const done = (el) => {
      doc.removeEventListener('mousemove', move, true); doc.removeEventListener('click', click, true); doc.removeEventListener('keydown', key, true);
      doc.removeEventListener('mousedown', eat, true); doc.removeEventListener('mouseup', eat, true); doc.removeEventListener('pointerdown', eat, true);
      box.remove(); tag.remove();
      resolve(el ? { ref: bp.ref(el), selector: cssPath(el), box: pageRect(el), desc: describe(el), tag: el.localName } : null);
    };
    const move = (e) => { const t = e.composedPath()[0]; if (t && t.nodeType === 1 && t !== cur) { cur = t; paint(); } };
    const eat = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const click = (e) => { eat(e); done(cur || e.target); };
    const key = (e) => {
      if (e.key === 'Escape') { eat(e); done(null); }
      else if (e.key === 'ArrowUp' && cur && cur.parentElement && cur.parentElement !== doc.documentElement) { eat(e); cur = cur.parentElement; paint(); }
      else if (e.key === 'Enter' && cur) { eat(e); done(cur); }
    };
    doc.addEventListener('mousemove', move, true); doc.addEventListener('click', click, true); doc.addEventListener('keydown', key, true);
    doc.addEventListener('mousedown', eat, true); doc.addEventListener('mouseup', eat, true); doc.addEventListener('pointerdown', eat, true);
  });

  // ---- DOM serializer: the live page as static HTML, every external reference tokenised ---------------------
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const RAW = new Set(['style', 'script', 'xmp', 'noembed', 'noframes', 'plaintext']);
  const escT = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
  const escA = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;');
  const SECRET = /csrf|xsrf|token|auth|session|nonce|secret|passw|signature|api[-_]?key/i;
  // Brave Shields (and similar) add a constructed stylesheet of thousands of `x { display:none !important }` rules.
  // It is the browser's, not the site's: keep only the rules that hide something on this page.
  const blockerCache = new WeakMap();
  const isBlocker = (sh) => {
    let v = blockerCache.get(sh);
    if (v !== undefined) return v;
    v = false;
    try { const r = sh.cssRules; if (r.length > 25) { let hit = 0; const n = Math.min(r.length, 40); for (let i = 0; i < n; i++) if (r[i].style && r[i].style.length === 1 && r[i].style.display === 'none') hit++; v = hit >= n * 0.9; } } catch (e) {}
    blockerCache.set(sh, v);
    return v;
  };
  bp.isBlocker = isBlocker;
  const sheetCss = (sh) => {
    let s = '';
    const blocker = isBlocker(sh);
    for (const r of sh.cssRules) { if (blocker) { try { if (!doc.querySelector(r.selectorText)) continue; } catch (e) { continue; } } s += r.cssText + '\n'; }
    return s;
  };
  bp.sheetText = (href) => { for (const sh of doc.styleSheets) if (sh.href === href) { try { return sheetCss(sh); } catch (e) { return null; } } return null; };

  bp.serialize = (o = {}) => {
    const urls = [], idx = new Map(), inline = [], shots = [], frames = [], reveals = [], scripts = [], sections = [], styles = [];
    const stats = { nodes: 0, shadow: 0, iframes: 0, canvases: 0, cssom: 0, handlers: 0 };
    const reg = (u, kind) => {
      let i = idx.get(u);
      if (i === undefined) { i = urls.length; idx.set(u, i); urls.push({ url: u, kind, n: 0 }); }
      else if (kind === 'css' || kind === 'font') urls[i].kind = kind;
      urls[i].n++;
      return '%%BP:' + i + '%%';
    };
    const inl = (data) => '%%BPI:' + (inline.push(data) - 1) + '%%';

    const serDoc = (d, top) => {
      const base = d.baseURI, w = d.defaultView || window;
      let out = [], len = 0, shadowDepth = 0;
      const emit = (s) => { out.push(s); len += s.length; };
      const emitStyle = (s) => { emit(s); if (top && !shadowDepth) styles.push(s); };
      const res = (raw, kind) => {
        raw = String(raw == null ? '' : raw).trim();
        if (raw.length > 6000 && /^data:(image|font|video|audio)\//i.test(raw)) return inl(raw);
        if (!raw || /^(data:|javascript:|about:|mailto:|tel:|#|blob:)/i.test(raw)) return null;
        let u; try { u = new URL(raw, base); } catch (e) { return null; }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        const h = u.hash; u.hash = '';
        return reg(u.href, kind) + h;
      };
      const absUrl = (raw) => { try { return new URL(raw, base).href; } catch (e) { return raw; } };
      const css = (text, b) => S.rewriteCss(text, b || base, reg);
      const adopted = (root) => { let s = ''; try { for (const sh of root.adoptedStyleSheets || []) if (!sh.disabled) s += css(sheetCss(sh), sh.href || base) + '\n'; } catch (e) {} return s; };

      const ser = (node) => {
        const t = node.nodeType;
        if (t === 3) { const p = node.parentNode; emit(p && p.nodeType === 1 && p.namespaceURI === HTML_NS && RAW.has(p.localName) ? node.data : escT(node.data)); }
        else if (t === 1) serEl(node);
        else if (t === 11) for (const c of node.childNodes) ser(c);
      };

      const serEl = (el) => {
        const html = el.namespaceURI === HTML_NS, tag = html ? el.localName : el.tagName;
        stats.nodes++;
        if (el.hasAttribute('data-bp-overlay')) return;
        if (html) {
          if (tag === 'script') {
            const ty = (el.type || '').toLowerCase();
            scripts.push({ src: el.src || null, type: ty || 'classic', size: el.src ? null : el.textContent.length, id: el.id || null });
            if (/json/.test(ty) && !o.dropData) { emit(`<script type="${escA(ty)}"${el.id ? ` id="${escA(el.id)}"` : ''}>${el.textContent.replace(/<\/script/gi, '<\\/script')}</script>`); }
            return;
          }
          if (tag === 'noscript' || tag === 'base') return;
          if (tag === 'meta') { const he = (el.httpEquiv || '').toLowerCase(); if (he === 'content-security-policy' || he === 'refresh' || he === 'content-type' || el.hasAttribute('charset')) return; }
          if (tag === 'link') return serLink(el);
          if (tag === 'style') return serStyle(el);
          if (tag === 'source' && el.parentElement && el.parentElement.localName === 'picture' && !el.media) return;
        }
        const si = top ? bp.secIndex.get(el) : undefined;
        if (si !== undefined) sections[si] = { start: len };
        emit('<' + tag + attrs(el, html, tag) + '>');
        if (html && VOID.has(tag)) { if (si !== undefined) sections[si].end = len; return; }
        if (el.shadowRoot) {
          stats.shadow++;
          emit('<template shadowrootmode="open">'); shadowDepth++;
          const a = adopted(el.shadowRoot); if (a) emit('<style>' + a + '</style>');
          for (const c of el.shadowRoot.childNodes) ser(c);
          shadowDepth--; emit('</template>');
        }
        if (html && tag === 'textarea') emit(escT(el.value));
        else if (html && tag === 'template') { for (const c of el.content.childNodes) ser(c); }
        else if (!(html && tag === 'iframe')) for (const c of el.childNodes) ser(c);
        if (html && tag === 'head') { /* adopted sheets are appended to <body> so they keep cascading last */ }
        if (html && tag === 'body') { const a = adopted(d); if (a) emitStyle('<style data-bp-adopted>' + a + '</style>'); }
        emit('</' + tag + '>');
        if (si !== undefined) sections[si].end = len;
      };

      const serLink = (el) => {
        const rel = (el.getAttribute('rel') || '').toLowerCase().split(/\s+/);
        if (rel.includes('stylesheet')) {
          if (el.disabled || (el.sheet && el.sheet.disabled) || (rel.includes('alternate') && !el.sheet)) return;
          const href = el.getAttribute('href'); if (!href) return;
          const t = /^data:/i.test(href) ? href : res(href, 'css'); if (!t) return;
          const m = el.getAttribute('media');
          emitStyle(`<link rel="stylesheet" href="${escA(t)}"${m ? ` media="${escA(m)}"` : ''}>`);
        } else if (rel.some((r) => r === 'icon' || r === 'apple-touch-icon' || r === 'mask-icon')) {
          const t = res(el.getAttribute('href'), 'img'); if (!t) return;
          let s = `<link rel="${escA(el.getAttribute('rel'))}" href="${escA(t)}"`;
          for (const a of ['sizes', 'type', 'color']) if (el.hasAttribute(a)) s += ` ${a}="${escA(el.getAttribute(a))}"`;
          emit(s + '>');
        } else if (rel.includes('canonical')) emit(`<link rel="canonical" href="${escA(absUrl(el.getAttribute('href') || ''))}">`);
      };

      const serStyle = (el) => {
        const sh = el.sheet;
        if (sh && sh.disabled) return;
        let text = el.textContent;
        if (sh) {
          let n = -1; try { n = sh.cssRules.length; } catch (e) {}
          if (n >= 0) {
            let use = false;
            if (!text.trim()) use = n > 0;
            else if (!/@import/i.test(text)) { try { const t = new w.CSSStyleSheet(); t.replaceSync(text); use = t.cssRules.length !== n; } catch (e) {} }
            if (use) { text = sheetCss(sh); stats.cssom++; }   // rules were injected through the CSSOM (styled-components, emotion…)
          }
        }
        let s = '<style';
        for (const a of el.attributes) if (!/^(nonce|type)$/i.test(a.name)) s += ` ${a.name}="${escA(a.value)}"`;
        emitStyle(s + '>' + css(text).replace(/<\/style/gi, '<\\/style') + '</style>');
      };

      const attrs = (el, html, tag) => {
        let s = '';
        const add = (n, v) => { s += v === '' && n !== 'value' && n !== 'alt' ? ' ' + n + (n === 'class' || n === 'style' ? '=""' : '') : ` ${n}="${escA(String(v))}"`; };
        let cls = el.getAttribute('class'), sty = el.getAttribute('style');
        const iv = bp.inview.get(el);
        if (iv && (iv.c !== cls || iv.s !== sty)) {
          const r = el.getBoundingClientRect();
          if (r.bottom <= 0 || r.top >= innerHeight) {
            const cs = w.getComputedStyle(el);
            if (parseFloat(cs.opacity) < 0.99 || cs.visibility === 'hidden') { reveals.push({ sel: cssPath(el), hidden: { class: cls, style: sty }, shown: { class: iv.c, style: iv.s } }); cls = iv.c; sty = iv.s; }
          }
        }
        const skip = new Set(['class', 'style', 'integrity', 'nonce', 'crossorigin', 'srcdoc', 'ping', 'referrerpolicy', 'loading', 'fetchpriority']);
        const set = {};
        if (html) {
          if (tag === 'img') {
            let cur = el.currentSrc || el.src;
            if (!cur || (/^data:/.test(cur) && el.naturalWidth <= 2)) { const lazy = el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || el.getAttribute('data-original') || el.getAttribute('data-lazy'); if (lazy) cur = lazy; }
            if (/^blob:/.test(cur || '')) cur = blobImg(el) || cur;
            set.src = res(cur, 'img') || cur || '';
            skip.add('src'); skip.add('srcset'); skip.add('sizes');
          } else if (tag === 'source') {
            if (el.hasAttribute('srcset')) set.srcset = res(S.bestSrc(el.getAttribute('srcset')), 'img') || el.getAttribute('srcset');
            if (el.hasAttribute('src')) set.src = res(el.getAttribute('src'), 'media') || el.getAttribute('src');
          } else if (tag === 'video' || tag === 'audio') {
            if (el.hasAttribute('poster')) set.poster = res(el.getAttribute('poster'), 'img') || el.getAttribute('poster');
            if (el.hasAttribute('src')) set.src = res(el.getAttribute('src'), 'media') || absUrl(el.getAttribute('src'));
          } else if (tag === 'track') { if (el.hasAttribute('src')) set.src = res(el.getAttribute('src'), 'other') || el.getAttribute('src'); }
          else if (tag === 'a' || tag === 'area') {
            const h = el.getAttribute('href');
            if (h != null) { const a = absUrl(h); set.href = /^(javascript:)/i.test(h) ? '#' : a.split('#')[0] === d.URL.split('#')[0] && a.includes('#') ? '#' + a.split('#')[1] : a; }
          } else if (tag === 'form') { if (el.hasAttribute('action')) set.action = absUrl(el.getAttribute('action')); }
          else if (tag === 'embed') { if (el.hasAttribute('src')) set.src = absUrl(el.getAttribute('src')); }
          else if (tag === 'object') { if (el.hasAttribute('data')) set.data = absUrl(el.getAttribute('data')); }
          else if (tag === 'iframe') {
            stats.iframes++;
            let fd = null; try { fd = el.contentDocument; } catch (e) {}
            if (fd && fd.documentElement && fd.body && (fd.body.childNodes.length || fd.head.childElementCount)) { frames.push(serDoc(fd, false)); set.src = '%%BPF:' + (frames.length - 1) + '%%'; }
            else if (el.hasAttribute('src') && !/^(about:|javascript:)/i.test(el.getAttribute('src'))) set.src = absUrl(el.getAttribute('src'));
            else skip.add('src');
          } else if (tag === 'input') {
            skip.add('checked'); skip.add('value');
            if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) set.checked = ''; if (el.hasAttribute('value')) set.value = el.getAttribute('value'); }
            else if (el.type === 'password' || el.type === 'file') { /* never capture */ }
            else if (el.type === 'hidden') set.value = SECRET.test(el.name || el.id || '') ? '' : (el.getAttribute('value') || '');
            else if (el.type === 'image') { set.src = res(el.getAttribute('src'), 'img') || el.getAttribute('src') || ''; if (el.value) set.value = el.value; }
            else if (el.value || el.hasAttribute('value')) set.value = el.value;
          } else if (tag === 'option') { skip.add('selected'); if (el.selected) set.selected = ''; }
          else if (tag === 'canvas') {
            stats.canvases++;
            const r = el.getBoundingClientRect();
            if (r.width > 1 && r.height > 1) {
              let data = null;
              try { data = el.toDataURL('image/png'); const b = d.createElement('canvas'); b.width = el.width; b.height = el.height; if (data === b.toDataURL('image/png')) data = null; } catch (e) {}
              const t = data ? inl(data) : '%%BPS:' + (shots.push({ box: pageRect(el) }) - 1) + '%%';
              sty = (sty ? sty.replace(/;?\s*$/, ';') : '') + `background:url(${t}) center/100% 100% no-repeat`;
            }
          } else if (tag === 'dialog') { if (el.open && el.matches(':modal')) set['data-bp-modal'] = ''; }
          if (el.hasAttribute('background')) set.background = res(el.getAttribute('background'), 'img') || el.getAttribute('background');
          if (el.hasAttribute('popover')) { try { if (el.matches(':popover-open')) set['data-bp-popover-open'] = ''; } catch (e) {} }
        } else {
          const ln = el.localName;
          if (ln === 'image' || ln === 'use' || ln === 'feImage') {
            for (const a of ['href', 'xlink:href']) if (el.hasAttribute(a)) { const v = el.getAttribute(a); if (!v.startsWith('#')) set[a] = res(v, 'img') || v; }
          } else if (ln === 'a') { for (const a of ['href', 'xlink:href']) if (el.hasAttribute(a)) set[a] = absUrl(el.getAttribute(a)); }
        }
        if (el !== d.documentElement && el !== d.body && (el.scrollTop > 0 || el.scrollLeft > 0)) set['data-bp-scroll'] = Math.round(el.scrollLeft) + ',' + Math.round(el.scrollTop);
        if (cls != null) add('class', cls);
        for (const a of el.attributes) {
          const n = a.name, ln = n.toLowerCase();
          if (skip.has(ln) || n in set) continue;
          if (ln.length > 2 && ln.startsWith('on')) { stats.handlers++; continue; }
          add(n, a.value);
        }
        for (const n in set) add(n, set[n]);
        if (sty != null) add('style', css(sty));
        return s;
      };

      const blobImg = (el) => {
        try { const c = d.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight; c.getContext('2d').drawImage(el, 0, 0); return inl(c.toDataURL('image/png')); } catch (e) { return null; }
      };

      const dt = d.doctype;
      if (dt) emit('<!DOCTYPE ' + dt.name + (dt.publicId ? ` PUBLIC "${dt.publicId}"` : '') + (dt.systemId ? ` "${dt.systemId}"` : '') + '>\n');
      const root = d.documentElement;
      // open <html>, then <head> with an explicit charset, then everything else
      emit('<' + root.localName + attrs(root, true, root.localName) + '>');
      for (const c of root.childNodes) {
        if (c.nodeType === 1 && c.localName === 'head') {
          emit('<head' + attrs(c, true, 'head') + '><meta charset="utf-8">');
          for (const h of c.childNodes) ser(h);
          emit('</head>');
        } else ser(c);
      }
      emit('</' + root.localName + '>');
      return out.join('');
    };

    const html = serDoc(doc, true);
    return { html, urls, inline, shots, frames, reveals, scripts, sections, styles, stats, quirks: doc.compatMode === 'BackCompat' };
  };
})();
