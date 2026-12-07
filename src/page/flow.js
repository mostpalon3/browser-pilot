// Browser Pilot flow helpers (isolated world): find safe UI toggles and describe what an action changed.
(() => {
  const bp = globalThis.__bp;
  if (!bp || bp.toggles) return;
  const doc = document, { norm, cut, shown, cssPath, roleOf, nameOf, pageRect } = bp;
  // Labels we never click on our own in a signed-in app.
  const DENY = /log\s?-?out|sign\s?-?out|delete|remove|destroy|erase|\bpay\b|\bbuy\b|purchase|checkout|\border\b|submit|\bsend\b|confirm|unsubscribe|cancel|\bsave\b|publish|\bpost\b|share|follow|\blike\b|subscribe|accept|decline|reject|reset|upgrade|download|export|import|invite|deactivate|disconnect|revoke|approve|transfer|withdraw|\bapply\b|\bbook\b|reserve|add to (cart|bag)|place|install|enable|disable|archive|merge|deploy|\brun\b|start|stop|restart|generate|create|\bnew\b|upload|sync/i;
  // Never clicked by us, even while requests are simulated: these end or damage the session in the browser itself.
  const HARD = /log\s?-?out|sign\s?-?out|switch (account|user|profile|workspace)|(delete|close|deactivate|remove) (my |your |this )?account|deactivate|revoke|disconnect|clear (all|data|cache|history|storage)|factory|wipe/i;
  // the page's text, and that of its same-origin frames (a form inside one answers there: "Address saved")
  const lines = () => { let s = ''; for (const d of (bp.allDocs ? bp.allDocs() : [doc])) s += ((d.body && d.body.innerText) || '') + '\n'; return s.split('\n').map(norm).filter((l) => l.length > 1); };

  /** writes: the controls the normal pass refuses (submit, save, pay, delete …). Only used while `pilot sim` is on. */
  bp.toggles = (max = 40, o = {}) => {
    const out = [], seen = new Set();
    if (o.writes) {
      for (const el of doc.querySelectorAll('button,[role=button],input[type=submit],input[type=button]')) {
        if (!shown(el) || el.hasAttribute('data-bp-overlay') || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || el.closest('a[href]:not([href^="#"])')) continue;
        const name = nameOf(el, 50) || norm(el.value || ''), submits = !!el.form && el.type !== 'button' && el.type !== 'reset';
        if (!name || HARD.test(name) || !(DENY.test(name) || submits)) continue;
        const key = name + '|' + (el.form ? cssPath(el.form) : '');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ ref: bp.ref(el), sel: cssPath(el), name, role: roleOf(el) || el.localName, strong: false, submits, box: pageRect(el) });
      }
      return out.slice(0, max);
    }
    for (const el of doc.querySelectorAll('[aria-expanded],[aria-haspopup],[role=tab],summary,[data-state="closed"],[aria-controls],button,[role=button]')) {
      if (!shown(el) || el.hasAttribute('data-bp-overlay')) continue;
      const r = el.getBoundingClientRect(), tag = el.localName;
      if (r.width < 4 || r.height < 4) continue;
      const href = el.getAttribute('href');
      if ((tag === 'a' && href && !href.startsWith('#')) || el.closest('a[href]:not([href^="#"])')) continue;       // would navigate
      const strong = el.hasAttribute('aria-expanded') || el.hasAttribute('aria-haspopup') || el.getAttribute('role') === 'tab' || tag === 'summary' || el.hasAttribute('aria-controls') || el.getAttribute('data-state') === 'closed';
      if (tag === 'button' && el.form && el.type !== 'button' && !strong) continue;                                   // submits a form
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-expanded') === 'true' || (tag === 'summary' && el.parentElement && el.parentElement.open)) continue;
      const name = nameOf(el, 50);
      if (DENY.test(name) || (!name && !strong)) continue;
      const key = (roleOf(el) || tag) + '|' + name + '|' + (el.getAttribute('aria-controls') || '');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ref: bp.ref(el), sel: cssPath(el), name, role: roleOf(el) || tag, strong, popup: el.getAttribute('aria-haspopup') || undefined, box: pageRect(el) });
    }
    // Sites built without ARIA: a <div> that opens a menu says so only by its cursor, and by the hidden panel it carries.
    // These are tried too (hover first, then click), or a header full of dropdowns is never opened and never cloned.
    const pointer = (el) => { try { return getComputedStyle(el).cursor === 'pointer'; } catch (e) { return false; } };
    const hiddenPanel = (el) => {
      const cands = [...el.children, el.nextElementSibling].filter(Boolean);
      for (const c of cands) for (const p of [c, ...c.querySelectorAll(':scope > *')].slice(0, 12)) {
        if (!p || shown(p) || p.hasAttribute('data-bp-overlay') || /^(script|style|template|link|meta|noscript)$/.test(p.localName)) continue;
        if (p.getElementsByTagName('*').length >= 2 && norm(p.textContent).length >= 3) return true;
      }
      return false;
    };
    const SOFT = /log\s?-?out|sign\s?-?out|delete|remove|destroy|\bpay\b|\bbuy\b|purchase|checkout|submit|unsubscribe|deactivate|revoke/i;
    let extra = 0;
    for (const el of doc.body.getElementsByTagName('*')) {
      if (extra >= max) break;
      const tag = el.localName;
      if (/^(a|button|input|select|textarea|label|option|summary|svg|path|img|picture|video|audio|iframe|canvas|html|body)$/.test(tag) || el.hasAttribute('data-bp-overlay')) continue;
      if (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-controls') || el.getAttribute('role') === 'button' || el.getAttribute('role') === 'tab') continue;   // the first pass has these
      if (!shown(el) || !pointer(el) || (el.parentElement && pointer(el.parentElement))) continue;   // the outermost element that asks to be clicked
      if (el.closest('a[href]:not([href^="#"]),button,[role=button],label,svg')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.width > innerWidth * 0.6 || r.height > 160) continue;
      if ([...el.querySelectorAll('a[href]:not([href^="#"]),input,select,textarea')].some(shown)) continue;   // a card around a visible link or field: clicking it goes somewhere
      const panel = hiddenPanel(el), inNav = !!el.closest('header,nav,[role=banner],[role=navigation],[role=menubar],[class*="nav" i],[class*="header" i],[class*="menu" i],[class*="dropdown" i],[class*="toolbar" i]');
      if (!panel && !inNav) continue;
      const name = cut(norm(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || ''), 50);
      if (!name || HARD.test(name) || SOFT.test(name)) continue;
      const key = 'clickable|' + name;
      if (seen.has(key)) continue;
      seen.add(key); extra++;
      out.push({ ref: bp.ref(el), sel: cssPath(el), name, role: 'clickable', strong: panel, hover: true, nav: inNav, box: pageRect(el) });
    }
    // A search or location box often opens a panel of suggestions as soon as it is focused: tried by focusing it.
    if (!o.writes) for (const el of doc.querySelectorAll('input:not([type]),input[type=text],input[type=search],input[type=tel],[role=combobox],[role=searchbox]')) {
      if (!shown(el) || el.disabled || el.readOnly || el.hasAttribute('data-bp-overlay')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 12) continue;
      const name = cut(norm(el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('name') || ''), 50);
      const key = 'field|' + name + '|' + Math.round(r.left / 40);
      if (!name || seen.has(key)) continue;
      seen.add(key);
      out.push({ ref: bp.ref(el), sel: cssPath(el), name, role: 'field', strong: el.getAttribute('role') === 'combobox' || el.hasAttribute('aria-autocomplete') || el.hasAttribute('list') || el.getAttribute('type') === 'search', focus: true, nav: true, box: pageRect(el) });
    }
    // One state per carousel is enough: its dots and arrows would otherwise use up the whole budget.
    const slider = (t) => { let el = null; try { el = doc.querySelector(t.sel); } catch (e) {} const c = el && el.closest('[class*="slick" i],[class*="carousel" i],[class*="swiper" i],[class*="slider" i],[class*="dots" i],[aria-roledescription=carousel]'); return c ? cssPath(c) : (/^(\d{1,2}|prev(ious)?|next|‹|›|<|>)$/i.test(t.name) ? 'paging' : null); };
    const sliders = new Set(), kept = [];
    for (const t of out) { const sl = t.role === 'clickable' ? null : slider(t); if (sl) { if (sliders.has(sl)) continue; sliders.add(sl); t.low = true; t.slider = true; } kept.push(t); }
    const rank = (t) => (t.low ? 0 : t.strong ? (t.nav || t.popup ? 4 : 3) : t.nav ? 2 : 1);
    return kept.sort((a, b) => rank(b) - rank(a) || a.box[1] - b.box[1]).slice(0, max);
  };

  /** The control a person would call `name`: for trying on a rebuild what a trigger did on the original. */
  bp.locate = (name, role) => {
    const want = norm(name).toLowerCase();
    if (!want) return null;
    let best = null, bestScore = -1;
    const probe = want.slice(0, 14);
    for (const el of doc.body.getElementsByTagName('*')) {
      if (el.hasAttribute('data-bp-overlay')) continue;
      if (!((el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '') + ' ' + (el.value || '') + ' ' + (el.getAttribute('title') || '')).toLowerCase().includes(probe)) continue;
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const n = nameOf(el, 60).toLowerCase();
      if (n !== want && cut(norm(el.innerText || ''), 50).toLowerCase() !== want) continue;
      const tag = el.localName, ro = roleOf(el) || tag;
      let score = 1 / (1 + el.getElementsByTagName('*').length);   // the innermost element with this name
      if (ro === role || tag === role) score += 4;
      if (/^(button|a|summary|select|input)$/.test(tag) || el.hasAttribute('role') || el.hasAttribute('tabindex') || el.hasAttribute('aria-expanded') || el.hasAttribute('aria-haspopup')) score += 3;
      try { if (getComputedStyle(el).cursor === 'pointer') score += 2; } catch (e) {}
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return best ? { ref: bp.ref(best), tag: best.localName, role: roleOf(best) || '' } : null;
  };

  // What one action changed on screen, without disturbing a comparison that is already running (explore, sim).
  let held = null;
  // A click on a real link (not "#" or javascript:) that the page's own handler cancelled: listened for at the window,
  // after the page's handlers, so that "nothing visible changed" can say why and where the link leads.
  let linkClick = null;
  const onLinkClick = (ev) => {
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a || /^\s*(#|javascript:)/i.test(a.getAttribute('href') || '')) return;
    linkClick = { href: a.href, prevented: ev.defaultPrevented };
  };
  bp.diffBegin = () => { held = { visSet: bp.visSet, visList: bp.visList, visText: bp.visText, visBox: bp.visBox, textSet: bp.textSet, visUrl: bp.visUrl, stateRoots: bp.stateRoots }; bp.markVisible(); linkClick = null; removeEventListener('click', onLinkClick); addEventListener('click', onLinkClick); return true; };
  /** keep: leave the "before" of this action in place, so `pilot state save` can still tell what the action revealed. */
  bp.diffEnd = (keep) => {
    if (!held) return null;
    removeEventListener('click', onLinkClick);
    let ch = null; try { ch = bp.changes(); } catch (e) {}
    if (ch && linkClick && linkClick.prevented) ch.stopped = linkClick.href;
    if (keep) { const roots = bp.stateRoots; held = null; bp.stateRoots = roots; return ch && { count: ch.count, navigated: ch.navigated, dialog: ch.dialog, stopped: ch.stopped, moved: ch.moved.slice(0, 2), roots: ch.roots.slice(0, 3).map((r) => ({ tag: r.tag, role: r.role, box: r.box, text: cut(r.text, 90), nodes: r.nodes })), added: ch.added.slice(0, 6), removed: ch.removed.slice(0, 4) }; }
    bp.visSet = held.visSet; bp.visList = held.visList; bp.visText = held.visText; bp.visBox = held.visBox; bp.textSet = held.textSet; bp.visUrl = held.visUrl; bp.stateRoots = held.stateRoots; held = null;
    return ch && { count: ch.count, navigated: ch.navigated, dialog: ch.dialog, stopped: ch.stopped, moved: ch.moved.slice(0, 2), roots: ch.roots.slice(0, 3).map((r) => ({ tag: r.tag, role: r.role, box: r.box, text: cut(r.text, 90), nodes: r.nodes })), added: ch.added.slice(0, 6), removed: ch.removed.slice(0, 4) };
  };

  const ownText = (el) => { let t = ''; for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue; return norm(t); };
  // A picture that finished loading somewhere on the page is not something the action revealed.
  const mediaOnly = (el) => /^(img|picture|source|video|canvas|svg|iframe)$/.test(el.localName) || (!norm(el.textContent) && el.getElementsByTagName('*').length <= 4 && !!el.querySelector('img,picture,video,svg'));
  const lifted = (el) => { for (let e = el, i = 0; e && e !== doc.body && i < 6; e = e.parentElement, i++) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'absolute') return true; } return false; };
  /** Remember what is visible right now, so the next call to changes() can say what appeared or vanished. */
  bp.markVisible = () => {
    const set = new WeakSet(), list = [];
    let n = 0;
    for (const el of doc.body.getElementsByTagName('*')) { if (!shown(el)) continue; const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) { set.add(el); n++; if (r.width >= 8 && r.height >= 8 && !el.hasAttribute('data-bp-overlay')) list.push(el); } }
    bp.visSet = set; bp.visList = list; bp.textSet = new Set(lines()); bp.visUrl = location.href;
    // each element's own words and place, to tell afterwards what changed its text or slid somewhere else
    const texts = new Map(), boxes = new Map();
    for (const el of list.slice(0, 3000)) { const t = ownText(el); if (t) texts.set(el, t); const r = el.getBoundingClientRect(); boxes.set(el, [r.left + scrollX, r.top + scrollY]); }
    bp.visText = texts; bp.visBox = boxes;
    return { n, url: location.href };
  };
  /** Under `pilot sim`: the first action on a freshly loaded page sets the "before", so a later state capture has one. */
  bp.ensureMark = () => (bp.visSet ? false : (bp.markVisible(), true));
  bp.changes = (o = {}) => {
    let roots = [], loaded = 0;
    if (bp.visSet) for (const el of doc.body.getElementsByTagName('*')) {
      if (bp.visSet.has(el) || el.hasAttribute('data-bp-overlay') || !shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || roots.some((x) => x.contains(el))) continue;
      if (mediaOnly(el) && !lifted(el)) { loaded++; continue; }
      roots.push(el);
    }
    // elements that stayed but now say something else (an error line under a field, a counter, a label that flips)
    const changed = [];
    if (o.text && bp.visText) for (const [el, was] of bp.visText) {
      if (changed.length >= 4) break;
      if (!el.isConnected || !shown(el) || roots.some((x) => x.contains(el)) || changed.some((x) => x.contains(el))) continue;
      const now = ownText(el);
      if (now !== was && now) changed.push(el);
    }
    // elements that slid (a carousel track, a drawer): the outermost one of each group that moved together
    const moved = [];
    if (bp.visBox) for (const [el, was] of bp.visBox) {
      if (moved.length >= 4) break;
      if (!el.isConnected || !shown(el)) continue;
      const r = el.getBoundingClientRect(), dx = Math.round(r.left + scrollX - was[0]), dy = Math.round(r.top + scrollY - was[1]);
      if ((Math.abs(dx) < 8 && Math.abs(dy) < 8) || moved.some((m) => m.el.contains(el))) continue;
      const pw = el.parentElement && bp.visBox.get(el.parentElement), pr = pw && el.parentElement.getBoundingClientRect();
      if (pw && Math.abs(Math.round(pr.left + scrollX - pw[0]) - dx) < 2 && Math.abs(Math.round(pr.top + scrollY - pw[1]) - dy) < 2) continue;   // carried along by its parent
      moved.push({ el, dx, dy });
    }
    if (changed.length) roots = roots.concat(changed);
    // what was on screen and no longer is (the panel a tab replaced): the outermost element of each such piece
    const gone = [];
    if (bp.visList && bp.irWhere) for (const el of bp.visList) {
      if (gone.length >= 6) break;
      if ((el.isConnected && shown(el)) || gone.some((x) => x.contains(el))) continue;
      gone.push(el);
    }
    const res = describe(roots, bp.textSet || new Set(), bp.visUrl !== undefined && bp.visUrl !== location.href, !bp.visSet, !!bp.visSet);
    res.gone = gone.map((el) => ({ at: bp.irWhere(el), tag: el.localName, text: cut(norm(el.textContent || ''), 80) })).filter((g) => g.at && g.at.known);
    res.loaded = loaded;
    res.moved = moved.map((m) => ({ sel: cssPath(m.el), tag: m.el.localName, dx: m.dx, dy: m.dy, kids: m.el.children.length, at: bp.irWhere ? bp.irWhere(m.el) : null }));
    for (const r of res.roots) if (changed.includes(bp.stateRoots[r.i])) r.changed = true;
    return res;
  };
  /** What a control is, for the record of an action: its name, role, selector and place in the page's tree. */
  bp.actInfo = (target, hint) => { let el = null; try { el = bp.resolve(target, hint); } catch (e) { return null; } return { name: nameOf(el, 50) || cut(norm(el.getAttribute('placeholder') || el.innerText || ''), 50), role: roleOf(el) || el.localName, selector: cssPath(el), box: pageRect(el), at: bp.irWhere ? bp.irWhere(el) : undefined }; };
  /** Where a control sits in the page's tree (see irWhere); taken before it is acted on. */
  bp.whereOf = (target, hint) => { let el = null; try { el = bp.resolve(target, hint); } catch (e) {} return el && bp.irWhere ? bp.irWhere(el) : null; };
  const describe = (roots, before, navigated, fresh, diffText) => {
    roots.sort((a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return y.width * y.height - x.width * x.height; });
    const now = lines(), nowSet = new Set(now);
    bp.stateRoots = roots.slice(0, 4);
    return {
      url: location.href, title: doc.title, navigated, fresh, count: roots.length,
      roots: bp.stateRoots.map((el, i) => { const r = el.getBoundingClientRect(); return { i, sel: cssPath(el), tag: el.localName, role: roleOf(el) || undefined, box: pageRect(el), view: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], nodes: el.getElementsByTagName('*').length, text: cut(norm(el.innerText || ''), 240), position: getComputedStyle(el).position, at: bp.irWhere ? bp.irWhere(el) : undefined }; }),
      added: diffText ? now.filter((l) => !before.has(l)).slice(0, 25) : [], removed: [...before].filter((l) => !nowSet.has(l)).slice(0, 25),
      dialog: (() => { const d = doc.querySelector('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]'); return d && shown(d) ? cut(norm((d.querySelector('h1,h2,h3,[role=heading]') || d).textContent), 80) : undefined; })(),
    };
  };
  // The same comparison across a reload (the elements themselves are gone, so each one is described instead): where it
  // sits in the tree, its classes and its own text. Used to find what a loading / empty / error variant of a page shows.
  const sigOf = (el) => {
    let p = '', own = '';
    for (let e = el, i = 0; e && e !== doc.body && i < 40; e = e.parentElement, i++) p = e.localName + '>' + p;
    for (const n of el.childNodes) if (n.nodeType === 3) own += n.nodeValue;
    return p + '|' + (typeof el.className === 'string' ? el.className.trim().split(/\s+/).sort().join('.') : '') + '|' + norm(own).slice(0, 80);
  };
  const visible = () => { const out = []; for (const el of doc.body.getElementsByTagName('*')) { if (el.hasAttribute('data-bp-overlay') || !shown(el)) continue; const r = el.getBoundingClientRect(); if (r.width >= 1 && r.height >= 1) out.push(el); } return out; };
  bp.sigSet = () => ({ sigs: [...new Set(visible().map(sigOf))], lines: lines(), url: location.href });
  bp.changesFrom = (base) => {
    const had = new Set(base.sigs), roots = [];
    for (const el of visible()) {
      if (had.has(sigOf(el))) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || roots.some((x) => x.contains(el))) continue;
      roots.push(el);
    }
    return describe(roots, new Set(base.lines), false, false, true);
  };
  /** Scripts of this page, for looking up which values the site's own code compares a field with. */
  bp.scriptList = () => {
    const urls = new Set();
    for (const sc of doc.scripts) if (sc.src) urls.add(sc.src);
    for (const r of performance.getEntriesByType('resource')) if (r.initiatorType === 'script' || /\.m?js(\?|$)/.test(r.name)) urls.add(r.name);
    return { urls: [...urls].filter((u) => /^https?:/.test(u)).slice(0, 80), inline: [...doc.scripts].filter((sc) => !sc.src && sc.textContent.length > 200 && !/json/i.test(sc.type)).map((sc) => sc.textContent.slice(0, 2e6)).slice(0, 30) };
  };
  // ---- carousels ---------------------------------------------------------------------------------------------
  // A carousel is recognised by its shape, not its class names: a row of like-sized items wider than the box that
  // clips it. What moves it (arrows, dots) is listed for the daemon to try, since only a click tells next from previous.
  const clipOf = (el) => { for (let e = el, i = 0; e && e !== doc.body && i < 4; e = e.parentElement, i++) { const cs = getComputedStyle(e), ox = cs.overflowX; if (ox !== 'visible') return { el: e, scroll: (ox === 'auto' || ox === 'scroll') && e.scrollWidth > e.clientWidth + 8 }; } return null; };
  const where = (el) => (bp.irWhere ? bp.irWhere(el) : null);
  bp.carousels = () => {
    const out = [], tracks = [];
    for (const tr of doc.body.getElementsByTagName('*')) {
      if (out.length >= 6) break;
      const n = tr.children.length;
      if (n < 3 || n > 80 || tr.hasAttribute('data-bp-overlay') || !shown(tr) || tracks.some((t) => t.contains(tr))) continue;
      const kids = [...tr.children].filter((c) => { const r = c.getBoundingClientRect(); return r.width >= 24 && r.height >= 16; });
      if (kids.length < 3) continue;
      const r = kids.map((c) => c.getBoundingClientRect()), step = Math.round((r[1].left - r[0].left) * 100) / 100;
      if (step < 24 || Math.abs(r[2].left - r[1].left - step) > 2 || Math.abs(r[0].top - r[1].top) > 4 || Math.abs(r[0].width - r[1].width) > 2) continue;
      const clip = clipOf(tr);
      if (!clip) continue;
      const cr = clip.el.getBoundingClientRect(), span = r[r.length - 1].right - r[0].left;
      if (cr.width < 120 || span <= cr.width + 8) continue;
      tracks.push(tr);
      const isClone = (c) => /clone|duplicate/i.test(typeof c.className === 'string' ? c.className : '');
      let before = 0; while (before < kids.length && isClone(kids[before])) before++;
      const real = kids.filter((c) => !isClone(c)).length;
      let root = clip.el;
      const ctl = (x) => [...x.querySelectorAll('button,[role=button],a[href^="#"],div,span,li,i,svg')].filter((c) => !tr.contains(c) && !c.contains(tr) && shown(c) && (c.localName === 'button' || c.getAttribute('role') === 'button' || getComputedStyle(c).cursor === 'pointer'));
      for (let i = 0; i < 3 && root.parentElement && root.parentElement !== doc.body && !ctl(root).length; i++) root = root.parentElement;
      const cands = ctl(root).filter((c, i, all) => !all.some((o) => o !== c && o.contains(c)));   // outermost clickable of each
      const fits = (c) => { const b = c.getBoundingClientRect(); return b.width <= 96 && b.height <= 96 && b.width >= 6; };
      let small = cands.filter(fits);
      // an arrow that is switched off (the carousel stands at that end) has no pointer cursor: found as the twin of one that has
      for (const c of [...small]) { const cl = typeof c.className === 'string' && c.className.trim().split(/\s+/)[0]; if (!cl) continue; for (const tw of root.getElementsByClassName(cl)) if (tw.localName === c.localName && !small.includes(tw) && !tr.contains(tw) && shown(tw) && fits(tw) && !small.some((o) => o.contains(tw) || tw.contains(o))) small.push(tw); }
      // dots: several small look-alike controls next to each other
      const groups = new Map();
      for (const c of small) { const par = c.parentElement.localName === 'li' ? c.parentElement.parentElement : c.parentElement; if (!groups.has(par)) groups.set(par, []); groups.get(par).push(c); }
      let dots = null;
      for (const [par, list] of groups) if (list.length >= 2 && list.length <= 30 && (!dots || list.length > dots.list.length) && list.every((c) => Math.abs(c.getBoundingClientRect().height - list[0].getBoundingClientRect().height) <= 2 && c.getBoundingClientRect().width <= 48 && c.getBoundingClientRect().height <= 32)) dots = { par, list };
      const arrows = small.filter((c) => !(dots && dots.list.includes(c))).slice(0, 4);
      const per = Math.max(1, Math.round((cr.width + 4) / step));
      out.push({
        track: { ref: bp.ref(tr), sel: cssPath(tr), at: where(tr) }, clip: { ref: bp.ref(clip.el), sel: cssPath(clip.el), at: where(clip.el) }, root: { ref: bp.ref(root), sel: cssPath(root) },
        mode: clip.scroll ? 'scroll' : 'transform', step, per, count: kids.length, real: real || kids.length, before: real ? before : 0, loop: real > 0 && real < kids.length,
        box: pageRect(clip.el), arrows: arrows.map((c) => ({ ref: bp.ref(c), sel: cssPath(c), at: where(c), name: nameOf(c, 30) || (typeof c.className === 'string' ? c.className.split(/\s+/)[0] : '') })),
        dots: dots ? { n: dots.list.length, items: dots.list.map((c) => where(c.parentElement.localName === 'li' ? c.parentElement : c)), refs: dots.list.map((c) => bp.ref(c)) } : null,
      });
    }
    return out;
  };
  /** Where a carousel stands now: how far its first item is from the left edge of the clip, and how it animates. */
  bp.carouselAt = (trackRef, clipRef) => {
    const tr = bp.resolve(trackRef), clip = bp.resolve(clipRef), first = [...tr.children].find((c) => c.getBoundingClientRect().width >= 24) || tr, cs = getComputedStyle(tr);
    const dur = Math.max(0, ...String(cs.transitionDuration || '0s').split(',').map((x) => (x.includes('ms') ? parseFloat(x) : parseFloat(x) * 1000) || 0));
    let tx = 0; try { tx = new DOMMatrixReadOnly(cs.transform === 'none' ? '' : cs.transform).m41; } catch (e) {}
    return { x: Math.round((first.getBoundingClientRect().left - clip.getBoundingClientRect().left) * 100) / 100, tx: clip === tr || getComputedStyle(clip).overflowX === 'auto' || getComputedStyle(clip).overflowX === 'scroll' ? -clip.scrollLeft : Math.round(tx * 100) / 100, dur, ease: String(cs.transitionTimingFunction || '').split(',')[0].trim() };
  };

  /** How a control looks right now, in the few properties a site changes to switch it off (a carousel arrow at its end). */
  bp.lookNow = (ref) => { const el = bp.resolve(ref), cs = getComputedStyle(el), o = { display: shown(el) ? cs.display : 'none' }; for (const k of ['opacity', 'background-color', 'color', 'cursor', 'visibility', 'pointer-events', 'border-color', 'filter']) o[k] = cs.getPropertyValue(k); return o; };

  // ---- forms ---------------------------------------------------------------------------------------------------
  /** Every field a person can fill, with the rules the markup states (required, pattern, min, max …). */
  bp.fields = (max = 40) => {
    const out = [];
    for (const el of doc.querySelectorAll('input,textarea,select,[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox]')) {
      if (out.length >= max) break;
      const type = el.localName === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : el.localName === 'select' ? 'select' : el.localName === 'textarea' ? 'textarea' : 'text';
      if (/^(hidden|submit|button|reset|image)$/.test(type) || el.hasAttribute('data-bp-overlay')) continue;
      const vis = shown(el) && el.getBoundingClientRect().width >= 4;
      if (!vis && !/^(checkbox|radio|file)$/.test(type)) continue;
      const g = (n) => (el.hasAttribute(n) ? el.getAttribute(n) : undefined), form = el.form || el.closest('form');
      const rules = { required: el.required || el.getAttribute('aria-required') === 'true' || undefined, pattern: g('pattern'), min: g('min'), max: g('max'), step: g('step'), minlength: g('minlength'), maxlength: g('maxlength'), accept: g('accept'), multiple: el.multiple || undefined };
      for (const k of Object.keys(rules)) if (rules[k] === undefined) delete rules[k];
      const label = cut(norm((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || ''), 60);
      out.push({ ref: bp.ref(el), sel: cssPath(el), at: where(el), tag: el.localName, type, name: el.getAttribute('name') || undefined, label, placeholder: g('placeholder'), autocomplete: g('autocomplete'), inputmode: g('inputmode'), rules,
        options: el.localName === 'select' ? [...el.options].slice(0, 60).map((o) => ({ value: o.value, text: norm(o.textContent) })) : undefined, value: /^(password)$/.test(type) ? undefined : cut(String(el.value ?? ''), 60) || undefined,
        disabled: el.disabled || undefined, readonly: el.readOnly || undefined, visible: vis, form: form ? cssPath(form) : null, box: pageRect(el) });
    }
    const forms = [];
    for (const f of doc.querySelectorAll('form')) {
      if (!shown(f)) continue;
      const sub = [...f.querySelectorAll('button:not([type=button]):not([type=reset]),input[type=submit]')].find(shown) || null;
      forms.push({ sel: cssPath(f), at: where(f), action: f.getAttribute('action') || '', method: (f.getAttribute('method') || 'get').toLowerCase(), novalidate: f.noValidate || undefined, name: f.getAttribute('name') || f.id || undefined,
        submit: sub ? { ref: bp.ref(sub), sel: cssPath(sub), at: where(sub), name: nameOf(sub, 40) || norm(sub.value || '') } : null });
    }
    return { fields: out, forms };
  };
  // ---- one part of a form flow (see src/flowspec.mjs) ------------------------------------------------------------
  // What a person sees of a form right now: every field with the groups it is nested in (fieldset legends, a dialog,
  // a frame), its kind, choices, rules and value, and the buttons. Fields inside same-origin frames and shadow roots
  // are part of it. A field is known by what it is and what it is called ("textbox|full name"), which is also how
  // it is found again on a rebuild that shares nothing with this page but its labels.
  const FIELD_SEL = 'input,select,textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox],[role=checkbox],[role=radio],[role=switch],[role=slider]';
  const keyOf = (role, name) => role + '|' + norm(name).toLowerCase();
  const groupsOf = (el) => {
    const out = [];
    for (let e = el, i = 0; e && i < 80; i++) {
      let p = e.parentElement;
      if (!p) { const root = e.getRootNode && e.getRootNode(); if (root && root.host) p = root.host; else { const f = bp.frameOf(e); if (f) { out.unshift('frame: ' + norm(f.getAttribute('title') || f.getAttribute('aria-label') || f.getAttribute('name') || 'untitled')); p = f; } } }
      if (!p) break;
      e = p;
      const role = e.getAttribute('role');
      if (e.localName === 'fieldset') { const l = [...e.children].find((c) => c.localName === 'legend'); if (l && norm(l.textContent)) out.unshift(norm(l.textContent)); }
      else if (e.localName === 'dialog' || role === 'dialog' || role === 'alertdialog') { const h = e.querySelector('h1,h2,h3,h4,[role=heading]'); out.unshift('dialog: ' + norm(e.getAttribute('aria-label') || (h && h.textContent) || 'untitled')); }
      else if ((role === 'group' || role === 'radiogroup') && norm(e.getAttribute('aria-label'))) out.unshift(norm(e.getAttribute('aria-label')));
    }
    return out;
  };
  const fieldEls = () => {
    const out = [];
    for (const el of bp.everything()) {
      if (!el.matches || !el.matches(FIELD_SEL) || el.hasAttribute('data-bp-overlay')) continue;
      const type = el.localName === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : el.localName === 'select' ? 'select' : el.localName === 'textarea' ? 'textarea' : (el.getAttribute('role') || 'text');
      if (/^(hidden|submit|button|reset|image)$/.test(type)) continue;
      if (el.isContentEditable && el.parentElement && el.parentElement.isContentEditable) continue;
      const r = bp.topRect(el), tick = /^(checkbox|radio|file)$/.test(type);
      const vis = shown(el) && r.width >= 4 && r.height >= 4;
      if (!vis && !(tick && el.labels && [...el.labels].some((l) => shown(l)))) continue;   // a styled checkbox hides the input and shows its label
      out.push({ el, type, r });
    }
    return out;
  };
  bp.formPart = () => {
    const seen = new Map(), fields = [];
    for (const { el, type, r } of fieldEls()) {
      const role = roleOf(el) || 'textbox', name = nameOf(el, 80);
      let key = keyOf(role, name); const n = (seen.get(key) || 0) + 1; seen.set(key, n); if (n > 1) key += '#' + n;
      const g = (a) => (el.hasAttribute(a) ? el.getAttribute(a) : undefined);
      const rules = { pattern: g('pattern'), min: g('min'), max: g('max'), step: g('step'), minlength: g('minlength'), maxlength: g('maxlength'), accept: g('accept') };
      for (const k of Object.keys(rules)) if (rules[k] === undefined) delete rules[k];
      const f = { key, ref: bp.ref(el), role, name, type, groups: groupsOf(el), required: !!(el.required || el.getAttribute('aria-required') === 'true') || undefined, rules: Object.keys(rules).length ? rules : undefined,
        placeholder: g('placeholder'), disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' || undefined, box: [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)] };
      if (el.localName === 'select') { f.options = [...el.options].slice(0, 80).map((o) => norm(o.textContent)); f.value = norm((el.selectedOptions[0] || {}).textContent); }
      else if (type === 'checkbox' || type === 'radio' || role === 'checkbox' || role === 'radio' || role === 'switch') f.checked = el.checked !== undefined ? !!el.checked : el.getAttribute('aria-checked') === 'true';
      else if (type === 'file') f.files = el.files ? el.files.length : 0;
      else if (type !== 'password') f.value = cut(String(el.value !== undefined ? el.value : norm(el.innerText || '')), 200);
      fields.push(f);
    }
    const buttons = [];
    for (const el of bp.everything()) {
      if (!el.matches || !el.matches('button,input[type=submit],input[type=button],[role=button]') || !shown(el) || el.hasAttribute('data-bp-overlay')) continue;
      const name = nameOf(el, 60); if (!name) continue;
      buttons.push({ ref: bp.ref(el), name, disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' || undefined, submit: (el.localName === 'button' && (el.getAttribute('type') || 'submit') === 'submit' && !!el.form) || el.type === 'submit' || undefined });
    }
    const h = [...doc.querySelectorAll('h1,h2,h3,legend,[aria-current=step]')].filter(shown).map((e) => norm(e.textContent)).filter(Boolean);
    return { url: location.href, title: doc.title, headings: h.slice(0, 6), fields, buttons, lines: lines() };
  };
  /** The field or button a target is, the way a flow spec names it. */
  bp.formKey = (target, hint) => {
    let el = null; try { el = bp.resolve(target, hint); } catch (e) { return null; }
    for (let e = el, i = 0; e && i < 4; e = e.parentElement, i++) {
      if (e.matches && e.matches(FIELD_SEL)) { const role = roleOf(e) || 'textbox', name = nameOf(e, 80), part = bp.formPart().fields.find((f) => f.ref === bp.ref(e)); return { kind: 'field', role, name, type: part ? part.type : undefined, key: part ? part.key : keyOf(role, name) }; }
      if (e.matches && e.matches('button,input[type=submit],input[type=button],[role=button],a[href],[role=option],[role=tab],[role=menuitem],summary')) return { kind: 'control', role: roleOf(e) || e.localName, name: nameOf(e, 60) };
    }
    return { kind: 'other', role: roleOf(el) || el.localName, name: nameOf(el, 60) };
  };
  /** Find a field by its key, or a control by role and name, on whatever page this is. Returns a ref, or null. */
  bp.formFind = (q) => {
    if (q.key) { const f = bp.formPart().fields.find((x) => x.key === q.key) || bp.formPart().fields.find((x) => x.key.replace(/#\d+$/, '') === q.key.replace(/#\d+$/, '')); return f ? { ref: f.ref, role: f.role, name: f.name, type: f.type } : null; }
    const want = norm(q.name).toLowerCase();
    const all = bp.everything().filter((el) => shown(el) && !el.hasAttribute('data-bp-overlay') && (roleOf(el) || el.localName) === q.role && norm(nameOf(el, 200)).toLowerCase() === want);
    const el = all[0] || bp.everything().find((e) => shown(e) && bp.isActive(e) && norm(nameOf(e, 200)).toLowerCase() === want);
    return el ? { ref: bp.ref(el), role: roleOf(el) || el.localName, name: nameOf(el, 60) } : null;
  };
  /** Text that is on the page now and was not before, each with the field it sits at (a validation message). */
  bp.formNew = (before) => {
    const had = new Set(before), fresh = [...new Set(lines().filter((l) => !had.has(l)))].slice(0, 40);
    if (!fresh.length) return [];
    const fields = fieldEls().map((x) => ({ ...x, role: roleOf(x.el) || 'textbox', name: nameOf(x.el, 80) }));
    const part = bp.formPart().fields, keyFor = (el) => { const f = part.find((x) => x.ref === bp.ref(el)); return f ? f.key : null; };
    const out = [];
    for (const text of fresh) {
      let host = null;
      for (const D of bp.allDocs()) { const w = D.createTreeWalker(D.body || D.documentElement, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n && !host; n = w.nextNode()) { const p = n.parentElement; if (p && shown(p) && (norm(n.data) === text || norm(p.innerText || '') === text)) host = p; } if (host) break; }
      let field = null;
      if (host) {
        const id = host.id || (host.parentElement && host.parentElement.id);
        const linked = id ? fields.find((f) => ((f.el.getAttribute('aria-describedby') || '') + ' ' + (f.el.getAttribute('aria-errormessage') || '')).split(/\s+/).includes(id)) : null;
        if (linked) field = linked;
        else {
          const m = bp.topRect(host); let best = Infinity;
          for (const f of fields) {
            if (f.el.ownerDocument !== host.ownerDocument || f.r.top > m.top + 6) continue;   // the field a message belongs to starts above it, in the same document
            const gap = Math.max(0, m.top - f.r.bottom), side = m.right < f.r.left || m.left > f.r.right ? 200 : 0, d = gap + side;
            if (d < best && d <= 90) { best = d; field = f; }
          }
          // a button between the field and the message means the message answers the button, not the field above it
          if (field) { const fr = field.r; for (const b of host.ownerDocument.querySelectorAll('button,[role=button],input[type=submit],input[type=button],a[href]')) { if (!shown(b) || b.contains(host)) continue; const br = bp.topRect(b); if (br.height > 0 && br.top >= fr.bottom - 2 && br.bottom <= m.top + 2) { field = null; break; } } }
        }
      }
      out.push({ text: cut(text, 200), field: field ? keyFor(field.el) : null, name: field ? field.name : null });
    }
    return out;
  };

  /** Empty a field the way a person would be seen to (so the page's own listeners run), and leave it. */
  bp.clearField = (ref) => { const el = bp.resolve(ref); const d = Object.getOwnPropertyDescriptor(el.localName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value'); if (d && d.set && el.value !== undefined) { d.set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } if (doc.activeElement && doc.activeElement.blur) doc.activeElement.blur(); return true; };
  bp.blurNow = () => { if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement.blur) doc.activeElement.blur(); return true; };

  /** Treat the roots found by changes() as sections, so serialize()/usedCss() can export them. */
  bp.useStateRoots = () => { bp.secEls = bp.stateRoots || []; bp.secIndex = new Map(bp.secEls.map((el, i) => [el, i])); return bp.secEls.length; };
})();
