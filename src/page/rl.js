// Browser Pilot RL readiness scan (isolated world): what a clone shows that it must not show to an agent being trained
// in it (links that leave the app, words that give the reproduction away, capture attributes, personal-looking data),
// the labelled numbers on the page (so counts can be compared across pages), and the controls with their disabled
// state. `pilot rl check`, `pilot rl consistency`, `pilot rl drift` and `pilot rl parity` (src/rl.mjs) call it.
(() => {
  const bp = globalThis.__bp;
  if (!bp || bp.rlScan) return;
  const doc = document, { norm, shown, cssPath, roleOf, nameOf } = bp;

  const ours = (el) => !!(el.closest && el.closest('[data-bp-overlay]'));
  const visible = (el) => { if (!el || ours(el) || !shown(el)) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const who = (el) => { const r = roleOf(el) || el.localName, n = nameOf(el, 40); return r + (n ? ' "' + n.replace(/"/g, "'") + '"' : ''); };
  // what an agent must never read in a clone (the repo rules of reference-clone RL environments)
  const TELL = /\b(clon(?:e|ed|es|ing)|mock(?:ed|s|up)?|captured|seeded|demo data|dummy (?:data|text)|lorem ipsum|fake data|test data|placeholder (?:data|text)|reference (?:app|site|application))\b/i;
  const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g;
  const FICTIONAL = /@(example\.(com|org|net|test)|test\.com|localhost)$/i;

  function textNodes(root, max = 20000) {
    const out = [], w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n && out.length < max; n = w.nextNode()) {
      const p = n.parentElement;
      if (!p || /^(script|style|noscript|template)$/.test(p.localName) || !norm(n.nodeValue)) continue;
      out.push(n);
    }
    return out;
  }

  /** Numbers the page states with a label: "41 reviews", "Campaigns (3)", a card whose figure is 41 under "Emails sent". */
  function numbers() {
    const out = [], seen = new Set();
    const add = (label, raw, el) => {
      label = norm(String(label || '')).replace(/[:()]+$/g, '').trim();
      const value = Number(String(raw).replace(/[,$€£₹%\s]/g, ''));
      if (!label || label.length < 3 || label.length > 50 || !Number.isFinite(value) || /^\d/.test(label)) return;
      const k = label.toLowerCase() + '|' + value;
      if (seen.has(k)) return; seen.add(k);
      out.push({ label, value, raw: String(raw).trim(), percent: /%/.test(raw), sel: el ? cssPath(el) : '' });
    };
    const NUM = /^\s*[$€£₹]?\s*\d[\d,]*(?:\.\d+)?\s*%?\s*$/;
    for (const n of textNodes(doc.body || doc.documentElement)) {
      const el = n.parentElement;
      if (!visible(el)) continue;
      const t = norm(n.nodeValue);
      if (NUM.test(t)) {
        // a figure on its own: the label is the element's accessible name, or the nearest short text beside it
        let label = el.getAttribute('aria-label') || '';
        for (let a = el, i = 0; !label && a && i < 3; a = a.parentElement, i++) {
          for (const sib of [a.previousElementSibling, a.nextElementSibling]) {
            const st = sib ? norm(sib.innerText || '') : '';
            if (st && st.length <= 40 && !/\d{2,}/.test(st)) { label = st; break; }
          }
          if (!label && a.parentElement) { const pt = norm((a.parentElement.innerText || '').replace(t, ' ')); if (pt && pt.length <= 40 && !/\d{2,}/.test(pt)) label = pt; }
        }
        add(label, t, el);
        continue;
      }
      let m;
      const after = /(\d[\d,]*(?:\.\d+)?%?)\s+([A-Za-z][A-Za-z ]{2,30}?)(?=[.,;!?)]|\s*$)/g;
      while ((m = after.exec(t))) add(m[2], m[1], el);
      const before = /([A-Za-z][A-Za-z ]{2,30}?)\s*(?:\(|:)\s*(\d[\d,]*(?:\.\d+)?%?)\)?/g;
      while ((m = before.exec(t))) add(m[1], m[2], el);
    }
    return out.slice(0, 300);
  }

  /** extra: words the repository's own rules forbid on public surfaces (its AGENTS.md list), added to TELL. */
  bp.rlScan = (extra) => {
    const outbound = [], tells = [], emails = [];
    const words = Array.isArray(extra) ? extra.filter((w) => typeof w === 'string' && w.trim().length >= 3) : [];
    const T = words.length ? new RegExp(TELL.source + '|\\b(' + words.map((w) => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|') + ')\\b', 'i') : TELL;
    for (const a of doc.querySelectorAll('a[href], area[href], form[action], [formaction]')) {
      if (ours(a)) continue;
      const raw = a.getAttribute('href') || a.getAttribute('action') || a.getAttribute('formaction') || '';
      if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) continue;
      let u; try { u = new URL(raw, location.href); } catch (e) { continue; }
      const kind = /^mailto:/i.test(u.protocol) ? 'mailto' : /^tel:/i.test(u.protocol) ? 'tel' : /^https?:$/.test(u.protocol) && u.origin !== location.origin ? 'other site' : '';
      if (!kind) continue;
      if (outbound.length < 80) outbound.push({ kind, href: u.href.slice(0, 200), what: who(a), sel: cssPath(a), visible: visible(a) });
    }
    if (T.test(doc.title)) tells.push({ where: 'page title', text: doc.title.slice(0, 120), word: doc.title.match(T)[0] });
    for (const n of textNodes(doc.body || doc.documentElement)) {
      const el = n.parentElement, t = norm(n.nodeValue);
      if (!visible(el)) continue;
      const m = t.match(T);
      if (m && tells.length < 60) tells.push({ where: 'text', text: t.slice(0, 120), word: m[0], sel: cssPath(el) });
      for (const e of t.match(EMAIL) || []) if (!FICTIONAL.test(e) && emails.length < 40) emails.push({ value: e, sel: cssPath(el) });
    }
    for (const el of doc.querySelectorAll('[aria-label], [alt], [placeholder], [title]')) {
      if (ours(el) || tells.length >= 60) continue;
      for (const at of ['aria-label', 'alt', 'placeholder', 'title']) {
        const v = el.getAttribute(at);
        const m = v && v.match(T);
        if (m) { tells.push({ where: at, text: v.slice(0, 120), word: m[0], sel: cssPath(el) }); break; }
      }
    }
    let bpAttrs = 0; const bpSamples = [];
    for (const el of doc.querySelectorAll('*')) {
      if (ours(el)) continue;
      for (const at of el.attributes) if (/^data-bp-/.test(at.name) && at.name !== 'data-bp-overlay') { bpAttrs++; if (bpSamples.length < 5) bpSamples.push(`${at.name} on ${cssPath(el)}`); break; }
    }
    return { url: location.href, title: doc.title, outbound, tells, emails, bpAttrs, bpSamples, numbers: numbers(), text: norm(doc.body ? doc.body.innerText : '').slice(0, 80000) };
  };

  /** Interactive controls with their role, name and whether they can be used (for gating and drift comparisons). */
  bp.rlControls = (max = 400) => {
    const out = [], seen = new Set();
    for (const el of doc.querySelectorAll('a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=switch], [role=option], [tabindex]')) {
      if (ours(el) || !visible(el) || out.length >= max) continue;
      const role = roleOf(el) || el.localName, name = nameOf(el, 60);
      if (!name) continue;
      const k = role + '|' + name;
      if (seen.has(k)) continue; seen.add(k);
      const disabled = !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || (el.closest && el.closest('fieldset[disabled]')));
      out.push({ role, name, disabled });
    }
    return out;
  };
})();
