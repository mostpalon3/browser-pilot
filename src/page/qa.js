// Browser Pilot QA scan (isolated world): defects that can be measured on the page as it is laid out right now.
// `pilot qa` (src/qa.mjs) runs it at each width it checks and adds what only the daemon sees (console, network).
// Every finding names its element (selector, role and name) and where it is, so it can be found in the code.
(() => {
  const bp = globalThis.__bp;
  if (!bp || bp.qaScan) return;
  const doc = document, { norm, cut, shown, cssPath, roleOf, nameOf } = bp;

  const cs = (el) => getComputedStyle(el);
  const seen = (el) => { if (!shown(el)) return false; const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = cs(el); return s.visibility !== 'hidden' && +s.opacity > 0.01; };
  const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)]; };
  const who = (el) => { const r = roleOf(el) || el.localName, n = nameOf(el, 40); return r + (n ? ' "' + n.replace(/"/g, "'") + '"' : ''); };
  const ownText = (el) => { let t = ''; for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue; return norm(t); };
  const hiddenFromAll = (el) => !!el.closest('[aria-hidden="true"],[inert],template,noscript');
  const all = (sel) => [...doc.querySelectorAll(sel)];

  /** The name assistive technology announces. Stricter than nameOf: a field's `name` attribute or placeholder is not a name. */
  function accName(el) {
    const al = el.getAttribute('aria-label'); if (al && norm(al)) return norm(al);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) { const t = norm(lb.split(/\s+/).map((i) => { const e = doc.getElementById(i); return e ? e.textContent : ''; }).join(' ')); if (t) return t; }
    const t = el.localName;
    if (t === 'input' && /^(submit|button|reset)$/.test(el.type)) return norm(el.value || (el.type === 'submit' ? 'Submit' : el.type === 'reset' ? 'Reset' : ''));
    if (t === 'input' && el.type === 'image') return norm(el.alt || el.title || '');
    if (/^(input|select|textarea)$/.test(t)) { if (el.labels && el.labels.length) { const x = norm([...el.labels].map((l) => l.textContent).join(' ')); if (x) return x; } return norm(el.title || ''); }
    if (t === 'img') return norm(el.alt || el.title || '');
    const txt = norm(el.innerText || '');
    if (txt) return txt;
    for (const im of el.querySelectorAll('img[alt],[aria-label],svg title')) { const v = norm(im.getAttribute('alt') || im.getAttribute('aria-label') || im.textContent); if (v) return v; }
    return norm(el.title || '');
  }

  // ---- colour --------------------------------------------------------------------------------------------------
  const rgba = (c) => { const m = /^rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat); return p.length >= 3 && p.every((x) => !isNaN(x)) ? { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 } : null; };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  /** The solid colour behind an element, or null when an image or gradient is behind it (then it cannot be judged). */
  function backdrop(el) {
    const layers = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = cs(e);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null;
      const c = rgba(s.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 0.999) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  }

  /**
   * opts: { mobile: bool } (small targets are only judged at phone widths). Returns { findings, stats }.
   * kinds: overflow-x, cut-off-x, broken-image, clipped-text, overlap, leftover-text, unnamed-control, placeholder-only,
   * img-alt, contrast, small-target, duplicate-id, no-title, no-lang, headings.
   */
  bp.qaScan = (opts = {}) => {
    const F = [], add = (kind, sev, el, msg, extra = {}) => F.push({ kind, sev, sel: el ? cssPath(el) : null, what: el ? who(el) : null, box: el ? box(el) : null, msg, ...extra });
    const W = doc.documentElement.clientWidth, elems = all('body *').filter((el) => !hiddenFromAll(el));

    // ---- the page scrolls sideways, or content is cut at the right edge
    const se = doc.scrollingElement || doc.documentElement, sideways = se.scrollWidth > W + 1;
    const scrollsX = (e) => { const o = cs(e).overflowX; return o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip'; };
    const offenders = [];
    for (const el of elems) {
      if (el === doc.body || !seen(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= W + 1 && r.left >= -1) continue;
      let ok = false;
      for (let a = el.parentElement; a && a !== doc.body && a !== doc.documentElement; a = a.parentElement) { if (scrollsX(a) || cs(a).position === 'fixed') { ok = true; break; } }
      if (ok || cs(el).position === 'fixed') continue;
      offenders.push({ el, by: Math.round(Math.max(r.right - W, -r.left)) });
    }
    const outer = offenders.filter((o) => !offenders.some((p) => p !== o && p.el.contains(o.el)));
    outer.sort((a, b) => b.by - a.by);
    for (const o of outer.slice(0, 6)) add(sideways ? 'overflow-x' : 'cut-off-x', sideways ? 'error' : 'warn', o.el, sideways ? `extends ${o.by}px past the ${W}px viewport: the page scrolls sideways` : `extends ${o.by}px past the ${W}px viewport and is cut off`);
    if (sideways && !outer.length) add('overflow-x', 'error', null, `the page is ${se.scrollWidth}px wide in a ${W}px viewport: it scrolls sideways`);

    // ---- images that did not load, or say nothing
    for (const im of all('img')) {
      if (hiddenFromAll(im)) continue;
      const src = im.currentSrc || im.getAttribute('src') || '';
      if (src && im.complete && im.naturalWidth === 0) add('broken-image', 'error', im, `did not load: ${cut(src, 120)}`);
      if (!im.hasAttribute('alt') && im.getAttribute('role') !== 'presentation' && seen(im)) add('img-alt', 'warn', im, 'has no alt attribute (alt="" when it is decoration)');
    }

    // ---- text that is cut off by its box
    for (const el of elems) {
      const s = cs(el);
      if (!/hidden|clip/.test(s.overflowX + s.overflowY) || !seen(el)) continue;
      if (el.clientWidth <= 2 || el.clientHeight <= 2 || !norm(el.innerText || '')) continue;   // collapsed panels and screen-reader-only text
      const over = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
      if (!over) continue;
      const meant = s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none');
      add('clipped-text', meant ? 'info' : 'warn', el, meant ? 'text is shortened with an ellipsis or a line clamp (intended?)' : `text does not fit: ${el.scrollWidth}×${el.scrollHeight} of content in a ${el.clientWidth}×${el.clientHeight} box that hides the rest`);
    }

    // ---- text drawn on top of other text
    const blocks = [];
    for (const el of elems) {
      if (blocks.length >= 600) break;
      if (!ownText(el) || !seen(el)) continue;
      const rects = [];
      for (const n of el.childNodes) if (n.nodeType === 3 && norm(n.nodeValue)) { const rg = doc.createRange(); rg.selectNodeContents(n); for (const r of rg.getClientRects()) if (r.width > 2 && r.height > 2) rects.push(r); }
      if (rects.length) blocks.push({ el, rects });
    }
    const covers = (hit, other) => {   // an opaque layer of `mine` lies between the point and `other`: covered, not overlapping
      for (let e = hit; e && e !== doc.body && !e.contains(other); e = e.parentElement) { const s = cs(e), c = rgba(s.backgroundColor); if ((c && c.a > 0.9) || s.backgroundImage !== 'none') return true; }
      return false;
    };
    const pairs = new Set();
    for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
      const A = blocks[i], B = blocks[j];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      let hitPair = null;
      for (const a of A.rects) { for (const b of B.rects) {
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2 && w * h > 0.25 * Math.min(a.width * a.height, b.width * b.height)) { hitPair = [Math.max(a.left, b.left) + w / 2, Math.max(a.top, b.top) + h / 2]; break; }
      } if (hitPair) break; }
      if (!hitPair) continue;
      const [x, y] = hitPair;
      if (x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
        const hit = doc.elementFromPoint(x, y);
        if (!hit || (!A.el.contains(hit) && !B.el.contains(hit) && !hit.contains(A.el) && !hit.contains(B.el))) continue;
        if ((A.el.contains(hit) && covers(hit, B.el)) || (B.el.contains(hit) && covers(hit, A.el))) continue;
      }
      const k = cssPath(A.el) + '|' + cssPath(B.el);
      if (pairs.has(k)) continue; pairs.add(k);
      add('overlap', 'warn', A.el, `text overlaps ${who(B.el)} (${cssPath(B.el)})`, { other: cssPath(B.el) });
      if (pairs.size >= 12) break;
    }

    // ---- what a broken template or a missing value leaves on screen
    const tw = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement && !/^(script|style|noscript|template|textarea|code|pre)$/.test(n.parentElement.localName) && norm(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
    const BAD = /\bundefined\b|\bNaN\b|\[object Object\]|\bInvalid Date\b|\{\{[^}]*\}\}|\$\{[^}]*\}/, SOFT = /lorem ipsum/i;
    let bad = 0;
    for (let n = tw.nextNode(); n && bad < 15; n = tw.nextNode()) {
      const el = n.parentElement, t = norm(n.nodeValue);
      if (hiddenFromAll(el) || !seen(el)) continue;
      const m = BAD.exec(t) || (t === 'null' ? ['null'] : null);
      if (m) { add('leftover-text', 'error', el, `shows "${cut(t, 80)}": ${m[0]} is a value that did not arrive or was not formatted`); bad++; }
      else if (SOFT.test(t)) { add('leftover-text', 'warn', el, `placeholder copy: "${cut(t, 60)}"`); bad++; }
    }

    // ---- controls and fields
    const CONTROLS = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=combobox],[role=textbox],[role=slider],[role=option]';
    let unnamed = 0, small = 0;
    for (const el of all(CONTROLS)) {
      if (hiddenFromAll(el) || !seen(el)) continue;
      const name = accName(el), field = /^(input|select|textarea)$/.test(el.localName) && !/^(submit|button|reset|image)$/.test(el.type);
      if (!name) {
        if (field && el.getAttribute('placeholder')) add('placeholder-only', 'warn', el, `has only a placeholder ("${cut(norm(el.getAttribute('placeholder')), 40)}") and no label; it disappears as soon as something is typed`);
        else if (unnamed++ < 15) add('unnamed-control', 'error', el, field ? 'field has no label' : 'control has no name (no text, label, aria-label or alt): it is announced as nothing');
      }
      if (opts.mobile && small < 10 && !/^(input|select|textarea)$/.test(el.localName)) {
        // a link laid out as text (display: inline) is sized by the line it sits in: the guideline exempts it
        const r = el.getBoundingClientRect(), inText = cs(el).display === 'inline';
        if (!inText && (r.width < 24 || r.height < 24)) { add('small-target', 'warn', el, `${Math.round(r.width)}×${Math.round(r.height)} px: hard to tap (at least 24×24)`); small++; }
      }
    }

    // ---- contrast of text against a solid background
    let checked = 0, low = 0;
    for (const el of elems) {
      if (checked >= 900 || low >= 20) break;
      if (!ownText(el) || ownText(el).length < 2 || !seen(el)) continue;
      checked++;
      const s = cs(el), fg = rgba(s.color), bg = backdrop(el);
      if (!fg || !bg) continue;
      const c = over({ ...fg, a: fg.a * Math.min(1, +s.opacity || 1) }, bg), L1 = lum(c), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const px = parseFloat(s.fontSize), big = px >= 24 || (px >= 18.66 && +s.fontWeight >= 700), need = big ? 3 : 4.5;
      if (ratio < need) { add('contrast', 'warn', el, `contrast ${ratio.toFixed(2)}:1 (${s.color} on ${`rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`}); ${big ? 'large ' : ''}text needs ${need}:1`); low++; }
    }

    // ---- the document
    const ids = new Map();
    for (const el of all('[id]')) { const k = el.id; if (k) ids.set(k, (ids.get(k) || 0) + 1); }
    const dup = [...ids].filter(([, n]) => n > 1);
    if (dup.length) add('duplicate-id', 'warn', doc.getElementById(dup[0][0]), `${dup.length} id${dup.length === 1 ? ' is' : 's are'} used more than once: ${dup.slice(0, 8).map(([k, n]) => `#${k} ×${n}`).join(', ')} (labels and aria references point at the first)`);
    if (!norm(doc.title)) add('no-title', 'warn', null, 'the document has no <title>');
    if (!doc.documentElement.getAttribute('lang')) add('no-lang', 'info', null, '<html> has no lang attribute');
    const hs = all('h1,h2,h3,h4,h5,h6').filter((h) => seen(h) && !hiddenFromAll(h)).map((h) => +h.localName[1]);
    if (!hs.includes(1)) add('headings', 'info', null, 'no visible <h1>');
    const skip = hs.findIndex((l, i) => i && l > hs[i - 1] + 1);
    if (skip > 0) add('headings', 'info', null, `heading levels skip from h${hs[skip - 1]} to h${hs[skip]}`);

    return { width: W, height: innerHeight, docW: se.scrollWidth, docH: se.scrollHeight, findings: F, stats: { elements: elems.length, textBlocks: blocks.length, contrastChecked: checked } };
  };

  // Links of the page's own site, minus any that could end the session or change something when opened.
  const RISKY = /log-?\s?out|sign-?\s?out|delete|remove|destroy|unsubscribe|deactivate|revoke|disconnect|cancel|confirm|approve|reject|reset|token=|action=|\/api\//i;
  bp.qaLinks = (max = 40) => {
    const out = [], seenUrls = new Set(); let risky = 0;
    for (const a of all('a[href]')) {
      if (hiddenFromAll(a)) continue;
      let u; try { u = new URL(a.getAttribute('href'), location.href); } catch (e) { continue; }
      if (u.origin !== location.origin || !/^https?:$/.test(u.protocol)) continue;
      u.hash = ''; const k = u.href;
      if (seenUrls.has(k) || k === location.href.split('#')[0]) continue;
      seenUrls.add(k);
      if (RISKY.test(k + ' ' + norm(a.innerText || a.getAttribute('aria-label') || ''))) { risky++; continue; }
      if (out.length < max) out.push({ url: k, sel: cssPath(a), what: who(a) });
    }
    return { links: out, risky, more: Math.max(0, seenUrls.size - out.length - risky) };
  };
  /** GET each address with the page's own session; the status only, the body is not read. */
  bp.qaFetch = async (urls) => Promise.all(urls.map(async (u) => {
    const ctl = new AbortController(), timer = Date.now();
    try { const r = await fetch(u, { method: 'GET', credentials: 'same-origin', redirect: 'follow', signal: ctl.signal, cache: 'no-store' }); ctl.abort(); return { url: u, status: r.status, final: r.url !== u ? r.url : undefined, ms: Date.now() - timer }; }
    catch (e) { return { url: u, status: 0, error: String(e && e.message || e).slice(0, 120) }; }
  }));
})();
