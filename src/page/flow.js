// Browser Pilot flow helpers (isolated world): find safe UI toggles and describe what an action changed.
(() => {
  const bp = globalThis.__bp;
  if (!bp || bp.toggles) return;
  const doc = document, { norm, cut, shown, cssPath, roleOf, nameOf, pageRect } = bp;
  // Labels we never click on our own in a signed-in app.
  const DENY = /log\s?-?out|sign\s?-?out|delete|remove|destroy|erase|\bpay\b|\bbuy\b|purchase|checkout|\border\b|submit|\bsend\b|confirm|unsubscribe|cancel|\bsave\b|publish|\bpost\b|share|follow|\blike\b|subscribe|accept|decline|reject|reset|upgrade|download|export|import|invite|deactivate|disconnect|revoke|approve|transfer|withdraw|\bapply\b|\bbook\b|reserve|add to (cart|bag)|place|install|enable|disable|archive|merge|deploy|\brun\b|start|stop|restart|generate|create|\bnew\b|upload|sync/i;
  // Never clicked by us, even while requests are simulated: these end or damage the session in the browser itself.
  const HARD = /log\s?-?out|sign\s?-?out|switch (account|user|profile|workspace)|(delete|close|deactivate|remove) (my |your |this )?account|deactivate|revoke|disconnect|clear (all|data|cache|history|storage)|factory|wipe/i;
  const lines = () => (doc.body.innerText || '').split('\n').map(norm).filter((l) => l.length > 1);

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
    return out.sort((a, b) => (b.strong ? 1 : 0) - (a.strong ? 1 : 0)).slice(0, max);
  };

  /** Remember what is visible right now, so the next call to changes() can say what appeared or vanished. */
  bp.markVisible = () => {
    const set = new WeakSet();
    let n = 0;
    for (const el of doc.body.getElementsByTagName('*')) { if (!shown(el)) continue; const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) { set.add(el); n++; } }
    bp.visSet = set; bp.textSet = new Set(lines()); bp.visUrl = location.href;
    return { n, url: location.href };
  };
  /** Under `pilot sim`: the first action on a freshly loaded page sets the "before", so a later state capture has one. */
  bp.ensureMark = () => (bp.visSet ? false : (bp.markVisible(), true));
  bp.changes = () => {
    const roots = [];
    if (bp.visSet) for (const el of doc.body.getElementsByTagName('*')) {
      if (bp.visSet.has(el) || el.hasAttribute('data-bp-overlay') || !shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || roots.some((x) => x.contains(el))) continue;
      roots.push(el);
    }
    return describe(roots, bp.textSet || new Set(), bp.visUrl !== undefined && bp.visUrl !== location.href, !bp.visSet, !!bp.visSet);
  };
  const describe = (roots, before, navigated, fresh, diffText) => {
    roots.sort((a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return y.width * y.height - x.width * x.height; });
    const now = lines(), nowSet = new Set(now);
    bp.stateRoots = roots.slice(0, 4);
    return {
      url: location.href, title: doc.title, navigated, fresh, count: roots.length,
      roots: bp.stateRoots.map((el, i) => { const r = el.getBoundingClientRect(); return { i, sel: cssPath(el), tag: el.localName, role: roleOf(el) || undefined, box: pageRect(el), view: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], nodes: el.getElementsByTagName('*').length, text: cut(norm(el.innerText || ''), 240), position: getComputedStyle(el).position }; }),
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
  /** Treat the roots found by changes() as sections, so serialize()/usedCss() can export them. */
  bp.useStateRoots = () => { bp.secEls = bp.stateRoots || []; bp.secIndex = new Map(bp.secEls.map((el, i) => [el, i])); return bp.secEls.length; };
})();
