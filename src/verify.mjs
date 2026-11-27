// `pilot verify`: compare a rebuild against a clone kit and say exactly what is off, in numbers a fixer can act on.
import fs from 'node:fs';
import path from 'node:path';
import { settle, screenshot, clickAt, pressKey, navigate } from './control.mjs';
import { startKitServer, withTempTab, scrollPass } from './clone.mjs';
import * as png from './png.mjs';
import { ensureDir, timeout, safeJson, sleep } from './util.mjs';
import { axTree, compareAx, formatAx } from './a11y.mjs';

const key = (t) => String(t || '').toLowerCase().replace(/\s+/g, '');   // spacing between adjacent text nodes is not a text difference
const q = (t) => '"' + String(t).slice(0, 44) + (String(t).length > 44 ? '…' : '') + '"';
const at = (b) => `[${b[0]},${b[1]} ${b[2]}×${b[3]}]`;
const pct = (v) => (v * 100).toFixed(1) + '%';

/** Element-by-element comparison of two measured layouts (see __bp.layout). */
export function compareLayout(ref, got, { tol = 2 } = {}) {
  const pool = new Map();
  for (const g of got.items) if (g.text) { const k = key(g.text); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(g); }
  const used = new Set(), pairs = [], missing = [];
  const refText = ref.items.filter((i) => i.text);
  for (const r of refText) {
    let best = null, bd = Infinity;
    for (const g of pool.get(key(r.text)) || []) { if (used.has(g)) continue; const d = Math.abs(g.box[0] - r.box[0]) + Math.abs(g.box[1] - r.box[1]); if (d < bd) { bd = d; best = g; } }
    if (best) { used.add(best); pairs.push([r, best]); } else missing.push(r);
  }
  let extra = got.items.filter((i) => i.text && !used.has(i));
  // near misses: same place or same opening words, different wording
  const changed = [];
  for (const r of missing.slice()) {
    const head = key(r.text).slice(0, 14);
    const g = extra.find((x) => key(x.text).slice(0, 14) === head) || extra.find((x) => x.tag === r.tag && Math.abs(x.box[0] - r.box[0]) < 8 && Math.abs(x.box[1] - r.box[1]) < 8);
    if (!g) continue;
    changed.push([r, g]); pairs.push([r, g]);
    missing.splice(missing.indexOf(r), 1); extra = extra.filter((x) => x !== g);
  }
  pairs.sort((a, b) => a[0].box[1] - b[0].box[1] || a[0].box[0] - b[0].box[0]);

  // vertical drift: where does the rebuild start sitting higher/lower than the original?
  const drift = [];
  let cur = 0, prev = null;
  for (const [r, g] of pairs) {
    const dy = g.box[1] - r.box[1];
    if (Math.abs(dy - cur) > tol) {
      // confirm it is a real shift (the next elements agree), not one stray element
      const after = pairs.filter(([r2]) => r2.box[1] > r.box[1]).slice(0, 4);
      const agree = after.filter(([r2, g2]) => Math.abs(g2.box[1] - r2.box[1] - dy) <= tol).length;
      if (!after.length || agree >= Math.ceil(after.length / 2)) { drift.push({ y: r.box[1], by: dy - cur, total: dy, at: r, above: prev }); cur = dy; }
    }
    r._dy = dy - cur; prev = [r, g];
  }

  const diffs = [];
  const add = (r, g, list) => { if (list.length) diffs.push({ r, g, list, weight: list.reduce((n, x) => n + x.w, 0) }); };
  for (const [r, g] of pairs) {
    const L = [], a = r.s || {}, b = g.s || {};
    const num = (name, k, t, w, unit = 'px') => { if (a[k] !== undefined && b[k] !== undefined && a[k] !== 'normal' && b[k] !== 'normal' && Math.abs(a[k] - b[k]) > t) L.push({ t: `${name} ${b[k]}${unit} → ${a[k]}${unit}`, w: w * Math.abs(a[k] - b[k]) }); else if ((a[k] === 'normal') !== (b[k] === 'normal') && a[k] !== undefined && b[k] !== undefined) L.push({ t: `${name} ${b[k]} → ${a[k]}`, w }); };
    const str = (name, k, w) => { if (a[k] !== undefined && String(a[k]) !== String(b[k] === undefined ? '' : b[k])) L.push({ t: `${name} ${b[k] === undefined ? 'none' : b[k]} → ${a[k]}`, w }); };
    if (key(r.text) !== key(g.text)) L.push({ t: `text ${q(g.text)} → ${q(r.text)}`, w: 6 });
    num('font-size', 'fs', 0.4, 4); str('weight', 'fw', 3);
    // Compared by the family that draws the text, not the first name of the stack: a rebuild may rightly leave out a
    // family the page never loaded. A kit from before that was recorded only has the first name; then a different
    // name counts only together with a different box.
    const fa = a.fu || a.ff, fb = b.fu || b.ff;
    if (fa && fb && fa.toLowerCase() !== fb.toLowerCase() && (a.fu || Math.abs(g.box[2] - r.box[2]) > tol || Math.abs(g.box[3] - r.box[3]) > tol)) L.push({ t: `font ${fb} → ${fa}`, w: 5 });
    num('line-height', 'lh', 0.6, 2); num('letter-spacing', 'ls', 0.15, 3); str('color', 'c', 4);
    if (a.tt !== b.tt) str('transform', 'tt', 3);
    if (a.td !== b.td) str('decoration', 'td', 2);
    if (a.ta !== b.ta && /center|right|end/.test(a.ta + b.ta)) str('align', 'ta', 2);
    boxProps(a, b, L);
    const dw = g.box[2] - r.box[2], dh = g.box[3] - r.box[3], dx = g.box[0] - r.box[0];
    if (Math.abs(dx) > tol) L.push({ t: `x ${g.box[0]} → ${r.box[0]} (${dx > 0 ? '+' : ''}${dx}px)`, w: Math.min(8, Math.abs(dx) / 2) });
    if (Math.abs(r._dy) > tol) L.push({ t: `y off by ${r._dy > 0 ? '+' : ''}${r._dy}px relative to neighbours`, w: Math.min(8, Math.abs(r._dy) / 2) });
    if (Math.abs(dw) > Math.max(tol, r.box[2] * 0.02)) L.push({ t: `width ${g.box[2]} → ${r.box[2]}`, w: Math.min(6, Math.abs(dw) / 4) });
    if (Math.abs(dh) > tol) L.push({ t: `height ${g.box[3]} → ${r.box[3]}`, w: Math.min(6, Math.abs(dh) / 2) });
    add(r, g, L);
  }

  // images and plain boxes: match by position after removing the drift measured so far
  const driftAt = (y) => { let d = 0; for (const x of drift) if (x.y <= y) d = x.total; return d; };
  const lost = [];
  for (const kind of ['i', 'b']) {
    // <html>/<body> are left out: how a rebuild paints the page background (body, a wrapper, a layout) is its own
    // business and the pixel comparison judges the result; pairing them by geometry mismatches short pages.
    const page = (i) => i.tag === 'body' || i.tag === 'html';
    const cands = got.items.filter((i) => i.k === kind && !i.text && !page(i)), taken = new Set();
    for (const r of ref.items.filter((i) => i.k === kind && !i.text && !page(i))) {
      const d0 = driftAt(r.box[1]);
      let best = null, bd = Infinity;
      for (const g of cands) {
        if (taken.has(g)) continue;
        const d = Math.abs(g.box[0] - r.box[0]) + Math.abs(g.box[1] - d0 - r.box[1]) + Math.abs(g.box[2] - r.box[2]) + Math.abs(g.box[3] - r.box[3]) + (kind === 'i' && r.src && g.src === r.src ? -40 : 0);
        if (d < bd) { bd = d; best = g; }
      }
      const limit = Math.max(48, (r.box[2] + r.box[3]) * 0.25);
      if (!best || bd > limit) { if (r.box[2] * r.box[3] >= 400) lost.push(r); continue; }
      taken.add(best);
      const L = [];
      boxProps(r.s || {}, best.s || {}, L, r.tag === 'body' || r.tag === 'html');
      const dw = best.box[2] - r.box[2], dh = best.box[3] - r.box[3];
      if (Math.abs(dw) > tol || Math.abs(dh) > tol) L.push({ t: `size ${best.box[2]}×${best.box[3]} → ${r.box[2]}×${r.box[3]}`, w: Math.min(6, (Math.abs(dw) + Math.abs(dh)) / 3) });
      if (Math.abs(best.box[0] - r.box[0]) > tol) L.push({ t: `x ${best.box[0]} → ${r.box[0]}`, w: 2 });
      add(r, best, L);
    }
  }
  diffs.sort((a, b) => b.weight - a.weight);
  return { matched: pairs.length - changed.length, total: refText.length, missing, extra, drift, diffs, lost };
}

/** canvas=true for <html>/<body>: which element paints the page background is the rebuild's business, the pixels decide. */
function boxProps(a, b, L, canvas = false) {
  const str = (name, k, w) => { if (a[k] !== undefined && String(a[k]) !== String(b[k] === undefined ? '' : b[k])) L.push({ t: `${name} ${b[k] === undefined ? 'none' : b[k]} → ${a[k]}`, w }); else if (a[k] === undefined && b[k] !== undefined && k !== 'p') L.push({ t: `${name} ${b[k]} → none`, w: w / 2 }); };
  if (!canvas) { str('background', 'bg', 5); str('bg-image', 'bgi', 3); }
  str('border', 'bd', 3); str('radius', 'r', 3); str('shadow', 'sh', 2); str('padding', 'p', 3); str('opacity', 'o', 3);
}

const name = (it) => (it.text ? `${it.tag} ${q(it.text)}` : `${it.tag}${it.id ? '#' + it.id : it.cls ? '.' + it.cls.split('.')[0] : ''}${it.src ? ' ' + it.src : ''}`);

const words = (t) => new Set(String(t || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3));
/**
 * Behaviour: for each hidden state the capture recorded (a menu, a dropdown, a tab, a dialog), act on the same control
 * of the rebuild and see whether the same thing appears. A page can match pixel for pixel at rest and still have every
 * menu dead; this is the check that says so.
 */
async function checkStates(s, dir, url, log) {
  const all = ((safeJson((() => { try { return fs.readFileSync(path.join(dir, 'states', 'states.json'), 'utf8'); } catch { return ''; } })()) || {}).states || []);
  // a carousel control is checked with its carousel (below), not as a state of its own
  const list = all.filter((st) => (st.origin || 'explore') === 'explore' && st.trigger && st.trigger.name && !st.url && !st.trigger.slider).slice(0, 30);
  const cars = ((safeJson((() => { try { return fs.readFileSync(path.join(dir, 'states', 'carousels.json'), 'utf8'); } catch { return ''; } })()) || {}).carousels || []).filter((c) => c.next || c.prev || c.autoplay);
  if (!list.length && !cars.length) return null;
  const rows = [];
  await s.eval('scrollTo(0, 0)').catch(() => {});
  for (const st of list) {
    const t = st.trigger, field = t.action === 'invalid' || t.action === 'focus', action = t.action === 'hover' ? 'hover' : t.action === 'invalid' ? (t.when === 'empty' ? 'leave empty' : `type "${t.sample}" into`) : t.action === 'focus' ? 'focus' : 'click', row = { state: st.name, control: `${t.role} "${t.name}"`, action };
    rows.push(row);
    try {
      // a field is found the way a person finds it: by its label or placeholder (or, where the rebuild kept them, its id or name)
      let found = null;
      if (field) for (const q of [t.selector && /^#[\w-]+$/.test(t.selector) ? t.selector : null, `label=${t.name}`, `placeholder=${t.name}`, `[name="${t.name}"]`].filter(Boolean)) { const pt = await s.call('point', q, null).catch(() => null); if (pt && /^(input|textarea|select)$/.test(pt.tag)) { found = { ref: pt.desc.split(' ')[0] }; break; } }
      else found = await s.call('locate', t.name, t.role);
      if (!found) { row.res = 'no control'; row.note = field ? `no field is labelled "${t.name}"` : `nothing on the page is called "${t.name}"`; continue; }
      await s.call('blurNow').catch(() => {});
      await s.call('markVisible');
      const p = await s.call('point', found.ref, null);
      if (action === 'hover') await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); else await clickAt(s, p.x, p.y);
      if (t.action === 'invalid') { if (t.when !== 'empty' && t.sample) { await s.call('focus', found.ref, null, true); await s.send('Input.insertText', { text: String(t.sample) }); } await sleep(120); await s.call('blurNow'); }
      await sleep(350); await settle(s, { quiet: 400, max: 4000, dom: true });
      const ch = await s.call('changes', { text: true });
      if (ch.fresh || ch.navigated) { row.res = 'navigates'; row.note = `it goes to ${ch.url} instead of opening something`; await navigate(s, url); await settle(s, { max: 8000 }); continue; }
      const want = words([...(st.added || []), ...(st.appeared || []).map((r) => r.text)].join(' ')), got = words([...ch.added, ...ch.roots.map((r) => r.text)].join(' '));
      const hit = [...want].filter((w) => got.has(w)).length, share = want.size ? hit / want.size : null;
      if (!ch.count && !ch.added.length) { row.res = 'nothing'; row.note = t.action === 'invalid' ? `the field shows no message${st.added && st.added[0] ? ` (the original says "${String(st.added[0]).slice(0, 60)}")` : ''}` : `${action === 'hover' ? 'hovering' : action === 'focus' ? 'focusing' : 'clicking'} it changes nothing`; if (field) { await s.call('clearField', found.ref).catch(() => {}); } continue; }
      if (share == null || share >= 0.6) row.res = 'opens';
      else { row.res = 'different'; row.note = `something appears, but only ${Math.round(share * 100)}% of the original's text is in it`; }
      // put the page back
      if (field) { await s.call('clearField', found.ref).catch(() => {}); await pressKey(s, 'Escape').catch(() => {}); await s.call('blurNow').catch(() => {}); await sleep(200); continue; }
      if (action === 'hover') await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await pressKey(s, 'Escape').catch(() => {}); await sleep(250);
      if ((await s.call('changes')).count) { const p2 = await s.call('point', found.ref, null).catch(() => null); if (p2 && action === 'click') { await clickAt(s, p2.x, p2.y); await sleep(300); } }
      if ((await s.call('changes')).count) { await navigate(s, url); await settle(s, { max: 8000 }); }
    } catch (e) { row.res = 'error'; row.note = String(e.message).split('\n')[0].slice(0, 120); await navigate(s, url).catch(() => {}); }
  }
  // carousels: the rebuild's own carousels are found by their shape, and each has to move the way the original's did
  if (cars.length) {
    await navigate(s, url).catch(() => {}); await settle(s, { max: 8000 });
    const mine = await s.call('carousels').catch(() => []);
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], row = { state: `carousel-${i + 1}`, control: `carousel of ${c.real} items`, action: c.next || c.prev ? 'click the arrows of' : 'watch' };
      rows.push(row);
      try {
        const m = mine.find((x) => Math.abs(x.step - c.step) <= 2 && x.count === c.count) || mine.find((x) => Math.abs(x.step - c.step) <= 2);
        if (!m) { row.res = 'no control'; row.note = `no row of ${c.count} slides ${c.step}px apart is on the page`; continue; }
        await s.call('point', m.clip.ref, null); await settle(s, { quiet: 300, max: 2000, dom: true });
        const at = async () => (await s.call('carouselAt', m.track.ref, m.clip.ref)).x;
        if (c.autoplay) {
          const x0 = await at(); let moved = false;
          for (let t0 = Date.now(); Date.now() - t0 < c.autoplay * 1.6 + 800 && !moved;) { await sleep(250); moved = Math.abs((await at()) - x0) >= c.step / 2; }
          if (!moved) { row.res = 'nothing'; row.note = `it does not move by itself (the original advances every ${c.autoplay}ms)`; continue; }
        }
        if (c.next || c.prev) {
          let ok = false;
          for (const a of m.arrows) { const x0 = await at(), p = await s.call('point', a.ref, null).catch(() => null); if (!p) continue; await clickAt(s, p.x, p.y); await sleep(Math.max(600, (c.ms || 0) + 300)); if (Math.abs((await at()) - x0) >= c.step / 2) { ok = true; break; } }
          if (!ok) { row.res = 'nothing'; row.note = m.arrows.length ? 'none of its arrows moves it' : 'it has no arrows'; continue; }
        }
        row.res = 'opens';
      } catch (e) { row.res = 'error'; row.note = String(e.message).split('\n')[0].slice(0, 120); }
    }
  }
  if (log) log(`behaviour: ${rows.filter((r) => r.res === 'opens').length}/${rows.length} hidden states, messages and carousels behave as on the original`);
  return { total: rows.length, ok: rows.filter((r) => r.res === 'opens').length, more: all.length - list.length, rows };
}
function formatStates(st) {
  if (!st) return [];
  const L = [`states  ${st.ok}/${st.total} behaviours (menus, dropdowns, tabs, dialogs, field messages, carousels) work as on the original`];
  const bad = st.rows.filter((r) => r.res !== 'opens');
  if (bad.length) L.push('NOT WORKING (the control exists on the original and reveals UI; on the rebuild it does not)', ...bad.slice(0, 12).map((r) => `  ${r.action} ${r.control}: ${r.note || r.res}   → the original's markup and styles: states/${r.state}/`));
  return L;
}

export function formatReport(px, cmp, { threshold, files, ax }) {
  const L = [];
  const sizeNote = px.sizeA[0] !== px.sizeB[0] || px.sizeA[1] !== px.sizeB[1] ? ` · size ${px.sizeB[0]}×${px.sizeB[1]} should be ${px.sizeA[0]}×${px.sizeA[1]}` : '';
  L.push(`pixels  ${pct(px.strict)} identical (${pct(px.fuzzy)} by region)${sizeNote}`);
  L.push(`layout  ${cmp.matched}/${cmp.total} text elements match · ${cmp.missing.length} missing · ${cmp.extra.length} extra · ${cmp.diffs.length} with differences · ${cmp.lost.length} boxes/images missing`);
  const axLines = ax ? formatAx(ax) : [];
  if (axLines.length) L.push(axLines[0]);
  if (cmp.drift.length) {
    L.push('', 'VERTICAL SHIFT (fix these first: one wrong height moves everything below it)');
    for (const d of cmp.drift.slice(0, 8)) {
      // the culprit is usually a box that spans or ends just above this point and has the wrong height/padding/font size
      const cause = cmp.diffs.filter((x) => x.r.box[1] <= d.y && x.r.box[1] + x.r.box[3] >= d.y - 80 && x.list.some((i) => /height|size|padding|font-size|line-height/.test(i.t))).sort((a, b) => a.r.box[2] * a.r.box[3] - b.r.box[2] * b.r.box[3])[0];
      const why = cause ? ` Likely cause: ${name(cause.r)}: ${cause.list.filter((i) => /height|size|padding|font-size|line-height/.test(i.t)).map((i) => i.t).join('; ')}.` : d.above ? ` Look at the spacing after ${name(d.above[0])}.` : '';
      L.push(`  from y=${d.y} (${name(d.at)}): content sits ${d.by > 0 ? d.by + 'px lower' : -d.by + 'px higher'} than the original.${why}`);
    }
  }
  if (cmp.missing.length) { L.push('', 'MISSING TEXT (in the original, not in the rebuild)'); for (const m of cmp.missing.slice(0, 15)) L.push(`  ${name(m)} at ${at(m.box)}${m.s && m.s.fs ? ` · ${m.s.fs}px ${m.s.fw} ${m.s.c}` : ''}`); if (cmp.missing.length > 15) L.push(`  … ${cmp.missing.length - 15} more`); }
  if (cmp.lost.length) { L.push('', 'MISSING BOXES / IMAGES'); for (const m of cmp.lost.slice(0, 10)) L.push(`  ${name(m)} at ${at(m.box)}${m.s && m.s.bg ? ' bg ' + m.s.bg : ''}${m.s && m.s.bd ? ' border ' + m.s.bd : ''}${m.s && m.s.r ? ' radius ' + m.s.r : ''}`); }
  if (cmp.extra.length) { L.push('', 'EXTRA TEXT (in the rebuild only)'); for (const m of cmp.extra.slice(0, 8)) L.push(`  ${name(m)} at ${at(m.box)}`); }
  if (cmp.diffs.length) {
    L.push('', 'DIFFERENT (rebuild value → value it should have)');
    for (const d of cmp.diffs.slice(0, 30)) L.push(`  ${name(d.r)} ${at(d.r.box)}: ${d.list.map((x) => x.t).join('; ')}`);
    if (cmp.diffs.length > 30) L.push(`  … ${cmp.diffs.length - 30} more in report.json`);
  }
  if (px.regions.length && px.strict < 0.999) { L.push('', 'WHERE PIXELS DIFFER (see diff.png)'); for (const r of px.regions.slice(0, 6)) L.push(`  y ${r.y0}–${r.y1}, x ${r.x0}–${r.x1}: ${pct(r.ratio)} of that band`); }
  if (axLines.length > 1) L.push(...axLines.slice(1));
  const clean = !cmp.missing.length && !cmp.diffs.length && !cmp.drift.length && !cmp.lost.length && (!ax || (!ax.missing.length && !ax.wrongRole.length));
  const pass = px.strict >= threshold && clean;
  L.push('', `files   ${files.join('  ')}`);
  L.push(`result  ${pass ? 'PASS' : px.strict >= threshold ? 'ALMOST: pixels are within target, fix the listed differences' : clean ? 'ALMOST: structure matches, remaining pixel differences are in the regions above (images, gradients, shadows, fonts)' : 'FAIL'} (target ≥ ${pct(threshold)} identical pixels and no listed differences)`);
  return { text: L.join('\n'), pass };
}

export const commands = {
  async verify(ctx) {
    const f = ctx.flags;
    if (!ctx.args[0]) throw new Error('Usage: pilot verify KIT [URL] [--section N] [--selector CSS] [--threshold 0.97]');
    const dir = path.resolve(ctx.cwd, ctx.args[0]);
    if (!fs.existsSync(path.join(dir, 'kit.json'))) throw new Error(`Not a clone kit (no kit.json): ${dir}`);
    const kit = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'));
    const layout = JSON.parse(fs.readFileSync(path.join(dir, 'design', 'layout.json'), 'utf8'));
    const threshold = f.threshold && f.threshold !== true ? Number(f.threshold) : 0.97;
    const width = f.width && f.width !== true ? Number(f.width) : null;
    if (!(await ctx.bridge.waitForBrowser(8000))) throw new Error('No browser is connected. Run: pilot setup');
    const browser = ctx.bridge.list().sort((a, b) => b.lastFocus - a.lastFocus)[0];

    // reference: whole page, one section, or (for component kits) the component
    let secN = f.section && f.section !== true ? Number(f.section) - 1 : kit.component ? 0 : null;
    let refImg, refLayout = layout, sec = null, vw = kit.viewport.vw;
    if (width && kit.viewports && kit.viewports.includes(width)) {
      refImg = png.decode(fs.readFileSync(path.join(dir, 'screens', `w${width}.png`)));
      refLayout = JSON.parse(fs.readFileSync(path.join(dir, 'design', `layout-w${width}.json`), 'utf8')); vw = width; secN = null;
    } else if (width) throw new Error(`This kit has no ${width}px capture. Re-clone with --viewports ${width}.`);
    else if (secN != null) {
      sec = kit.sections[secN];
      if (!sec) throw new Error(`No section ${secN + 1}; this kit has ${kit.sections.length}.`);
      refImg = png.decode(fs.readFileSync(path.join(dir, 'sections', sec.name, 'screenshot.png')));
      const [sx, sy, sw, sh] = sec.box;
      refLayout = { items: layout.items.filter((i) => { const cx = i.box[0] + i.box[2] / 2, cy = i.box[1] + i.box[3] / 2; return cx >= sx && cx <= sx + sw && cy >= sy && cy <= sy + sh; }).map((i) => ({ ...i, box: [i.box[0] - sx, i.box[1] - sy, i.box[2], i.box[3]] })) };
    } else refImg = png.decode(fs.readFileSync(path.join(dir, 'screens', 'full.png')));

    let url = ctx.args[1], srv = null;
    try {
      if (!url) { srv = await startKitServer(dir, { port: 0 }); url = srv.url + '/'; ctx.log('no URL given: verifying the kit\'s own mirror'); }
      else if (!/^[a-z]+:/i.test(url)) url = 'http://' + url;
      ctx.log(`rendering ${url} at ${vw}×${kit.viewport.vh}…`);
      // A carousel that plays by itself is on some other slide by the time the picture is taken. Where the capture
      // recorded one, the rebuild's slow timers (a second or more) are held back until the look has been compared.
      const autoplay = ((safeJson((() => { try { return fs.readFileSync(path.join(dir, 'states', 'carousels.json'), 'utf8'); } catch { return ''; } })()) || {}).carousels || []).some((c) => c.autoplay) && !f['live-timers'];
      const got = await timeout(withTempTab(ctx.bridge, browser, url, { vw, vh: width && width < 700 ? 844 : kit.viewport.vh }, async (s) => {
        let held = null;
        if (autoplay) {
          await s.enable('Page');
          held = (await s.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const q = [], si = setInterval, st = setTimeout; let go = false;
            window.setInterval = function (fn, ms, ...a) { if (go || !(ms >= 1000)) return si(fn, ms, ...a); q.push(() => si(fn, ms, ...a)); return 0; };
            window.setTimeout = function (fn, ms, ...a) { if (go || !(ms >= 1000)) return st(fn, ms, ...a); q.push(() => st(fn, ms, ...a)); return 0; };
            window.__bpTimersGo = () => { go = true; q.splice(0).forEach((f) => f()); }; })();` })).identifier;
          const loaded = s.waitEvent('Page.loadEventFired', () => true, 20000).catch(() => null);
          await s.send('Page.reload', {}); await loaded; s.ctx = null;
        }
        const release = async () => { if (!held) return; await s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: held }).catch(() => {}); await s.eval('window.__bpTimersGo && window.__bpTimersGo()', { main: true }).catch(() => {}); held = null; };
        await settle(s, { max: 12000 });
        // development-only overlays of the rebuild's tooling are not part of the page
        await s.eval(`document.querySelectorAll('nextjs-portal,vite-error-overlay,#webpack-dev-server-client-overlay,#__next-build-watcher,[data-nextjs-toast],[data-nextjs-dev-tools-button],astro-dev-toolbar,#nuxt-devtools-container,#__svelte-inspector-host').forEach((e) => e.remove())`).catch(() => {});
        await scrollPass(s, { budget: 12000 }).catch(() => {});
        await settle(s, { max: 6000 });
        const root = f.selector && f.selector !== true ? String(f.selector) : null;
        if (root || sec) {
          const lay = await s.call('layout', root ? { root } : {});
          const box = root ? lay.root : [0, 0, sec.box[2], sec.box[3]];
          const shot = await screenshot(s, { clip: box, decoded: true });
          if (!root) lay.items = lay.items.filter((i) => i.box[1] < sec.box[3] + 200);
          return { shot, lay };
        }
        const whole = { shot: await screenshot(s, { full: true, decoded: true }), lay: await s.call('layout', {}), ax: await axTree(s).catch(() => null) };
        await release();
        // behaviour is only asked of a rebuild (a URL was given); the kit's own static mirror has no scripts to open anything
        if (ctx.args[1] && !width && !f['no-states']) whole.states = await checkStates(s, dir, url, ctx.log).catch((e) => ({ total: 0, ok: 0, rows: [], error: String(e.message).split('\n')[0] }));
        return whole;
      }), 300000, 'rendering the rebuild');

      const px = png.diff(refImg, got.shot.image);
      const cmp = compareLayout(refLayout, got.lay);
      const out = ensureDir(path.resolve(ctx.cwd, f.out && f.out !== true ? f.out : path.join(dir, 'verify')));
      fs.writeFileSync(path.join(out, 'clone.png'), got.shot.png);
      fs.writeFileSync(path.join(out, 'diff.png'), png.encode(px.image));
      const strip = (it) => { const { _dy, ...x } = it; return x; };
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ url, at: new Date().toISOString(), section: sec ? sec.name : null, pixels: { strict: px.strict, fuzzy: px.fuzzy, reference: px.sizeA, rebuild: px.sizeB, regions: px.regions },
        layout: { matched: cmp.matched, total: cmp.total, missing: cmp.missing.map(strip), extra: cmp.extra, lost: cmp.lost, drift: cmp.drift.map((d) => ({ y: d.y, by: d.by, at: name(d.at) })), differences: cmp.diffs.map((d) => ({ element: name(d.r), box: d.r.box, issues: d.list.map((x) => x.t) })) } }, null, 1));
      const refAx = !sec && !width ? safeJson(fs.existsSync(path.join(dir, 'structure', 'a11y.json')) ? fs.readFileSync(path.join(dir, 'structure', 'a11y.json'), 'utf8') : 'null') : null;
      const ax = refAx && got.ax ? compareAx(refAx, got.ax.nodes) : null;
      if (got.ax) fs.writeFileSync(path.join(out, 'a11y.txt'), got.ax.text + '\n');
      const rep = formatReport(px, cmp, { threshold, ax, files: [path.join(out, 'clone.png'), path.join(out, 'diff.png'), path.join(out, 'report.json')] });
      let text = rep.text;
      const sts = got.states && got.states.total ? got.states : null;
      if (sts) {
        try { const rj = path.join(out, 'report.json'), cur = JSON.parse(fs.readFileSync(rj, 'utf8')); cur.states = sts; fs.writeFileSync(rj, JSON.stringify(cur, null, 1)); } catch {}
        const lines = text.split('\n'), at = lines.findIndex((l) => /^result /.test(l));
        lines.splice(at < 0 ? lines.length : at, 0, ...formatStates(sts));
        text = lines.join('\n');
        if (sts.ok < sts.total) text = text.replace(/^result  PASS.*$/m, `result  ALMOST: the page matches at rest, but ${sts.total - sts.ok} hidden state${sts.total - sts.ok === 1 ? ' does' : 's do'} not open as in the original (listed above)`);
      }
      return `verify  ${url}${sec ? `  vs section ${sec.name}` : ''}\n` + text;
    } finally { if (srv) srv.child.kill(); }
  },
};
