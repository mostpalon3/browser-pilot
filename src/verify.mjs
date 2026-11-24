// `pilot verify`: compare a rebuild against a clone kit and say exactly what is off, in numbers a fixer can act on.
import fs from 'node:fs';
import path from 'node:path';
import { settle, screenshot } from './control.mjs';
import { startKitServer, withTempTab, scrollPass } from './clone.mjs';
import * as png from './png.mjs';
import { ensureDir, timeout, safeJson } from './util.mjs';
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
    if (a.ff && b.ff && a.ff.toLowerCase() !== b.ff.toLowerCase()) L.push({ t: `font ${b.ff} → ${a.ff}`, w: 5 });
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
      const got = await timeout(withTempTab(ctx.bridge, browser, url, { vw, vh: width && width < 700 ? 844 : kit.viewport.vh }, async (s) => {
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
        return { shot: await screenshot(s, { full: true, decoded: true }), lay: await s.call('layout', {}), ax: await axTree(s).catch(() => null) };
      }), 120000, 'rendering the rebuild');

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
      return `verify  ${url}${sec ? `  vs section ${sec.name}` : ''}\n` + rep.text;
    } finally { if (srv) srv.child.kill(); }
  },
};
