// `pilot scaffold`: turn captured pages (their IR) into real code in the target codebase's own stack: one route file
// per page, one component per section, shared pieces written once, assets and fonts copied, links rewired.
// Also the capture-side half: reading the IR out of a live page and checking that it renders like the original.
import fs from 'node:fs';
import path from 'node:path';
import { shared } from './assets.mjs';
import { settle } from './control.mjs';
import { walk, rewriteUrls, usage, atRules, tailwindFor, CssBook, nameHints, scopedPreflight, collapse, print, count, normalize, canvasCss } from './emit.mjs';
import { shownComponent, statesScript } from './states-runtime.mjs';
import { resolveProject, profile, pilotDir, accountValues } from './target.mjs';
import { pathTemplate } from './net.mjs';
import * as png from './png.mjs';
import { ensureDir, sleep, sha, safeJson, extForMime, slugify } from './util.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const posix = (p) => p.split(path.sep).join('/');
const pct = (v) => (v * 100).toFixed(v > 0.9995 ? 2 : 1) + '%';

// ---- capture side -------------------------------------------------------------------------------------------------
/** Which widths to sample: one per interval between the site's most used breakpoints. */
export function planSteps(thresholds, vw, max = 4) {
  const top = [];
  for (const [t, n] of thresholds.slice().sort((a, b) => b[1] - a[1])) { if (top.length >= max) break; if (!top.some((x) => Math.abs(x - t) <= 2)) top.push(t); void n; }
  top.sort((a, b) => a - b);
  const bounds = [0, ...top];
  return bounds.map((min, j) => {
    const hi = j + 1 < bounds.length ? bounds[j + 1] : Infinity, inside = vw >= min && vw < hi;
    const width = inside ? vw : j === 0 ? Math.max(320, Math.min(390, hi - 1)) : min + Math.min(60, Math.floor((hi === Infinity ? 120 : hi - min) / 2));
    return { key: inside ? 'ref' : 'w' + width, min, width };
  });
}

/**
 * Read the page's IR into KIT/scaffold/ir.json. With `responsive`, the page is laid out again at one width per
 * breakpoint interval (the tab's viewport is emulated; nothing is clicked) so the result carries min-width variants.
 */
export async function captureIr(s, { dir, assets, fullImage, info, responsive, component, log, fixedViewport, sec = 0 }) {
  const tag = sec ? `r${sec + 1}-` : '';
  let prep = await s.call('irPrepare', { reset: true });
  if (prep.blocked.length && assets) {
    const sheets = [];
    let bytes = 0;
    for (const href of prep.blocked) {
      const it = assets.items[assets.idx.get(href.split('#')[0])];
      if (!it || it.status !== 'ok' || !it.file) continue;
      const css = read(path.join(assets.mirrorDir, it.file));
      if (!css || bytes + css.length > 6e6) continue;
      bytes += css.length; sheets.push({ href, css });
    }
    if (sheets.length) prep = await s.callMs(120000, 'irPrepare', { sheets });
  }
  const start = await s.callMs(120000, 'irStart', component ? { sec } : {});
  await s.callMs(120000, 'irSample', 'ref');
  let steps = [{ key: 'ref', min: 0, width: info.vw }];
  if (responsive && !component) {
    steps = planSteps(prep.thresholds, info.vw);
    try {
      for (const st of steps) {
        if (st.key === 'ref') continue;
        log && log(`  laying the page out at ${st.width}px…`);
        await s.send('Emulation.setDeviceMetricsOverride', { width: st.width, height: info.vh, deviceScaleFactor: 0, mobile: false });
        await sleep(350); await settle(s, { quiet: 300, max: 2500 });
        await s.callMs(120000, 'irSample', st.key);
      }
    } finally {
      if (fixedViewport) await s.send('Emulation.setDeviceMetricsOverride', { width: info.vw, height: info.vh, deviceScaleFactor: 0, mobile: false }).catch(() => {});
      else await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await sleep(300);
    }
  }
  const ir = await s.callMs(240000, 'irFinish', { steps: steps.map(({ key, min }) => ({ key, min })), ref: 'ref', sections: !component });
  ir.blockedSheets = prep.blocked.length; ir.truncated = start.truncated || undefined;
  // big data: URIs and canvases become files next to the mirror's other images
  const imgDir = ensureDir(path.join(dir, 'mirror', 'assets', 'img')), files = { inline: [], shots: [] };
  ir.inline.forEach((data, i) => {
    const m = /^data:([^;,]+)[^,]*?(;base64)?,/.exec(data.slice(0, 200));
    if (!m) { files.inline[i] = ''; return; }
    const name = `ir-${tag}${i}.${extForMime(m[1]) || 'bin'}`;
    fs.writeFileSync(path.join(imgDir, name), m[2] ? Buffer.from(data.slice(m[0].length), 'base64') : Buffer.from(decodeURIComponent(data.slice(m[0].length))));
    files.inline[i] = 'kit:mirror/assets/img/' + name;
  });
  ir.shots.forEach((sh, i) => {
    const c = fullImage ? png.crop(fullImage, ...sh.box) : null;
    if (!c) { files.shots[i] = ''; return; }
    fs.writeFileSync(path.join(imgDir, `ir-canvas-${tag}${i}.png`), png.encode(c));
    files.shots[i] = `kit:mirror/assets/img/ir-canvas-${tag}${i}.png`;
  });
  delete ir.inline; delete ir.shots;
  const text = JSON.stringify(ir).replace(/%%IRI:(\d+)%%/g, (m, i) => files.inline[+i] || '').replace(/%%IRS:(\d+)%%/g, (m, i) => files.shots[+i] || '');
  fs.writeFileSync(path.join(ensureDir(path.join(dir, 'scaffold')), sec ? `ir-${sec + 1}.json` : 'ir.json'), text);
  return JSON.parse(text);
}

// ---- reading a kit ------------------------------------------------------------------------------------------------
function kitAssets(kitDir) {
  const m = new Map();
  for (const a of safeJson(read(path.join(kitDir, 'structure', 'assets.json')), []) || []) if (a.status === 'ok' && a.file) m.set(a.url, a.file);
  return m;
}
/** Every stylesheet the mirror holds, as { text, base } with base = the kit-relative folder its url()s are relative to. */
function kitCss(kitDir) {
  const out = [], cssDir = path.join(kitDir, 'mirror', 'assets', 'css');
  let names = []; try { names = fs.readdirSync(cssDir).filter((f) => f.endsWith('.css')); } catch {}
  for (const f of names) out.push({ text: read(path.join(cssDir, f)), base: 'mirror/assets/css' });
  for (const m of read(path.join(kitDir, 'mirror', 'index.html')).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) if (/@font-face|keyframes/.test(m[1])) out.push({ text: m[1], base: 'mirror' });
  return out;
}
export function loadKit(kitDir, { partial = false } = {}) {
  const kit = safeJson(read(path.join(kitDir, 'kit.json'))) || (partial ? {} : null);
  if (!kit) throw new Error(`Not a clone kit (no kit.json): ${kitDir}`);
  const ir = safeJson(read(path.join(kitDir, 'scaffold', 'ir.json')));
  if (!ir) throw new Error(`This kit has no scaffold data (${path.join(kitDir, 'scaffold', 'ir.json')}). Capture it again with: pilot clone --scaffold   (or pilot site)`);
  return { dir: kitDir, kit, ir: normalize(ir), assets: kitAssets(kitDir) };
}

// ---- shared pieces ------------------------------------------------------------------------------------------------
const NOISE = /^(section|block|fixed|div|region|article|component)-/;
export const pascal = (s) => String(s).replace(/^\d+-/, '').replace(NOISE, '').split(/[^A-Za-z0-9]+/).filter(Boolean).slice(0, 5).map((w) => w[0].toUpperCase() + w.slice(1)).join('').replace(/^\d+/, '') || 'Section';
/** A name of at most `max` characters made of whole words ("DentistsAvailableIn", not "DentistsAvailableInBangalor"). */
const pascalCap = (s, max = 24) => { let out = ''; for (const w of pascal(s).split(/(?=[A-Z])/)) { if (out && out.length + w.length > max) break; out += w; } return out.slice(0, max) || 'Section'; };
const camelName = (s) => s[0].toLowerCase() + s.slice(1);
const LANDMARK = { nav: 'Nav', header: 'Header', footer: 'Footer', form: 'Form', ul: 'List', ol: 'List', table: 'Table', aside: 'Aside', section: 'Section', article: 'Article', dialog: 'Dialog', main: 'Main', menu: 'Menu', fieldset: 'Fields' };
function labelOf(node) {
  const a = node.a || {};
  if (a['aria-label'] && /[A-Za-z]{3}/.test(a['aria-label'])) return pascalCap(a['aria-label']);
  let h = null;
  walk(node, (n) => { if (!h && /^h[1-6]$/.test(n.t)) { const t = (n.c || []).filter((c) => typeof c === 'string').join(' ').trim(); if (/[A-Za-z]{3}/.test(t)) h = t; } });
  if (h) return pascalCap(h.split(/\s+/).slice(0, 3).join(' '));
  return LANDMARK[node.t] || 'Part';
}
function routeName(template) { const segs = template.split('/').filter(Boolean).map((s) => s.replace(/^:/, '').replace(/\.(html?|php|aspx?|jsp)$/i, '')); const n = segs.length ? pascal(segs.join('-')) : 'Home'; return n === 'Index' ? 'Home' : n; }

/** Copies assets into the target once, under clean names; returns their public URL. */
class AssetBook {
  constructor(outDir, urlPrefix) { this.outDir = outDir; this.urlPrefix = urlPrefix; this.bySrc = new Map(); this.names = new Map(); this.copies = []; }
  add(absSrc) {
    let url = this.bySrc.get(absSrc);
    if (url) return url;
    if (!fs.existsSync(absSrc)) return null;
    const kind = /\/fonts\//.test(posix(absSrc)) ? 'fonts' : /\/(img|images)\//.test(posix(absSrc)) ? 'img' : 'media';
    const ext = path.extname(absSrc), stem = path.basename(absSrc, ext).replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file';
    let name = stem + ext.toLowerCase();
    const prior = this.names.get(kind + '/' + name);
    if (prior && prior !== absSrc) { const a = fs.readFileSync(prior), b = fs.readFileSync(absSrc); if (!a.equals(b)) name = `${stem}-${sha(b.toString('latin1'), 6)}${ext.toLowerCase()}`; }
    this.names.set(kind + '/' + name, absSrc);
    url = `${this.urlPrefix}/${kind}/${name}`;
    this.bySrc.set(absSrc, url);
    this.copies.push({ from: absSrc, to: path.join(this.outDir, kind, name) });
    return url;
  }
}

/** Font faces and keyframes the tree needs, with their url()s pointed where use(kitRelPath) says. */
function siteAtRules(kitDir, tree, use) {
  const u = usage(tree), fontFaces = [], keyframes = new Map();
  for (const sheet of kitCss(kitDir)) {
    const r = atRules(sheet.text, { ...u, mapUrl: (raw) => { if (/^(https?:)?\/\//.test(raw)) return raw; const rel = posix(path.normalize(path.join(sheet.base, raw.split(/[?#]/)[0]))); return use(rel) || raw; } });
    fontFaces.push(...r.fontFaces.filter((f) => !/url\("https?:/.test(f) || /url\("(?!https?:)/.test(f)));   // a face whose files were never loaded (so never captured) is not needed
    for (const [k, v] of r.keyframes) if (!keyframes.has(k)) keyframes.set(k, v);
  }
  return { fontFaces: [...new Set(fontFaces)], keyframes: [...keyframes.values()] };
}

/** Rewrite the tree's URLs for a destination. use(kitRel) → url; link(abs) → href. */
function localize(k, use, link) {
  rewriteUrls(k.ir.tree, {
    mapUrl: (u) => { if (u.startsWith('kit:')) return use(u.slice(4)) || ''; const f = k.assets.get(u.split('#')[0]); return (f && use(f)) || u; },
    mapLink: link,
  });
}

// ---- fonts: a family belongs to the routes whose own stylesheets define it ------------------------------------------
const famsOf = (faces) => new Set(faces.map((f) => (/font-family\s*:\s*["']?([^;"'}]+)/i.exec(f) || [])[1]).filter(Boolean).map((x) => x.trim().toLowerCase()));
/**
 * All routes share one stylesheet, so a @font-face that one route brings would also apply on a route that names the
 * family but never loaded it (and showed its fallback). There, the name is taken out of the stack.
 */
function dropForeignFonts(tree, mine, all) {
  let n = 0;
  walk(tree, (node) => {
    for (const d of Object.values(node.d || {})) {
      if (!d['font-family']) continue;
      const parts = d['font-family'].split(',').map((x) => x.trim()).filter(Boolean);
      const keep = parts.filter((x) => { const nm = x.replace(/^["']|["']$/g, '').toLowerCase(); return mine.has(nm) || !all.has(nm); });
      if (keep.length < parts.length) { d['font-family'] = keep.length ? keep.join(', ') : 'initial'; n++; }
    }
  });
  return n;
}

// ---- hidden states: mounted where they open, and opened by their trigger --------------------------------------------
const elKids = (n) => (n.c || []).filter((c) => typeof c !== 'string');
const nodeAt = (root, p) => { let n = root; for (const i of p || []) { n = elKids(n)[i]; if (!n || n._wrap || n._component) return null; } return n; };
const textIn = (n) => (typeof n === 'string' ? n : (n.c || []).map(textIn).join(' '));
const squash = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const holds = (n, x) => { let hit = false; walk(n, (y) => { if (y === x) hit = true; }); return hit; };

/** The states `pilot explore` found for a kit, each with the tree of every piece that appeared. */
function loadStates(kitDir) {
  const stDir = path.join(kitDir, 'states'), out = [];
  for (const st of (safeJson(read(path.join(stDir, 'states.json'))) || {}).states || []) {
    if (/(^|\s|>)summary$/.test((st.trigger && st.trigger.selector) || '')) continue;   // a <details> already opens by itself
    const roots = [];
    for (let i = 0; i < 4; i++) {
      const ir = safeJson(read(path.join(stDir, st.name, 'scaffold', i ? `ir-${i + 1}.json` : 'ir.json')));
      if (!ir || !ir.tree) break;
      roots.push({ ir: normalize(ir), at: (st.appeared && st.appeared[i] && st.appeared[i].at) || null });
    }
    if (roots.length) out.push({ st, dir: path.join(stDir, st.name), roots });
  }
  return out;
}

/**
 * Where each state goes in the page tree, decided before anything is moved (the positions were recorded against the
 * tree as captured). A state that cannot be placed keeps `unwired` (why) and is written as a component nobody mounts.
 */
function planStates(k, states) {
  const body = k.ir.rootIsBody ? elKids(k.ir.tree)[0] : k.ir.tree, plan = [], ids = new Set();
  for (const s of states) {
    const t = s.st.trigger || {};
    const no = (why) => { s.unwired = why; };
    if ((s.st.origin || 'explore') !== 'explore' || t.sim || t.variant) { no('reached through a simulated request or a data variant, not through a control'); continue; }
    if (t.slider) { no('a carousel control: the carousel itself is wired (see Carousels)'); continue; }
    if (t.action === 'type') { no(`it appears after typing "${t.text || '…'}": it needs the data the original fetched (see api/)`); continue; }
    if (t.via && t.via.length) { no(`it is ${t.via.length + 1} actions deep (after ${t.via.map((v) => `${v.action} "${v.name}"`).join(' → ')}): mount it inside the state that leads to it`); continue; }
    if (!t.at) { no('captured before positions were recorded: run `pilot explore` on the kit again'); continue; }
    const trig = body && nodeAt(body, t.at.known ? t.at.path : t.at.self);
    if (!trig || trig === body) { no('its control was not found in the page tree'); continue; }
    if ((!t.at.known || t.at.guess) && t.name && t.action !== 'invalid' && !squash(textIn(trig) + ' ' + ((trig.a && (trig.a['aria-label'] || trig.a.title)) || '')).includes(squash(t.name).slice(0, 14))) { no('its control could not be told apart in the page tree'); continue; }
    const places = [];
    for (const r of s.roots) {
      if (!r.at) continue;
      if (r.at.known) { const node = nodeAt(body, r.at.path); if (node && node !== body && !holds(node, trig)) places.push({ r, swap: node }); }
      else { const parent = nodeAt(body, r.at.path); if (parent) places.push({ r, parent, before: r.at.before >= 0 ? elKids(parent)[r.at.before] || null : null }); }
    }
    if (!places.length) { no('where it appears in the page was not recorded'); continue; }
    const gone = (s.st.gone || []).map((g) => g.at && g.at.known && nodeAt(body, g.at.path)).filter((g) => g && g !== body && !holds(g, trig) && !places.some((pl) => pl.swap === g));
    let id = slugify(s.st.name.replace(/^\d+-/, '').replace(/^(clickable|button|link|tab|menuitem|combobox)-/, ''), 40) || 'state';
    for (let i = 2; ids.has(id); i++) id = id.replace(/(-\d+)?$/, '-' + i);
    ids.add(id);
    const overlay = !!s.st.dialog || (s.st.appeared || []).some((r) => /^(absolute|fixed)$/.test(r.position || ''));
    const invalid = t.action === 'invalid';
    if (invalid && !/^(input|textarea|select)$/.test(trig.t || '')) { no('its field was not found in the page tree'); continue; }
    plan.push({ s, id, trig, places, gone: invalid ? [] : gone, hover: t.action === 'hover', focus: t.action === 'focus', invalid: invalid ? t.when || 'format' : null, sample: t.sample, native: t.native,
      sw: !invalid && t.action !== 'focus' && gone.length > 0, stay: !invalid && !gone.length && !overlay && t.action === 'click' });
  }
  return plan;
}

/**
 * Put the plan into the tree. panelOf(p, place, i) → the node that stands for what opens; closedOf(p, node, inner) →
 * the node that stands for `node` while the state is closed (inner: what is at its place in the tree by now).
 */
function mountStates(k, plan, { panelOf, closedOf }) {
  const parentOf = new Map(), holder = new Map();
  walk(k.ir.tree, (n, p) => parentOf.set(n, p));
  const cur = (n) => holder.get(n) || n;
  const insert = (parent, before, node) => { const i = before ? parent.c.indexOf(cur(before)) : -1; if (i < 0) parent.c.push(node); else parent.c.splice(i, 0, node); };
  const close = (p, node) => {
    const parent = parentOf.get(node), i = parent ? parent.c.indexOf(cur(node)) : -1;
    if (i < 0) return;
    const w = closedOf(p, node, cur(node));
    if (w !== cur(node)) { parent.c[i] = w; holder.set(node, w); }
  };
  for (const p of plan) {
    const a = (p.trig.a = p.trig.a || {});
    if (p.invalid) { a['data-invalid-' + p.invalid] = p.id; if (p.invalid === 'format' && p.sample && p.native === false) a['data-invalid-sample'] = p.sample; }
    else a['data-state-trigger'] = p.id;
    if (p.hover) a['data-state-on'] = 'hover';
    if (p.focus) a['data-state-on'] = 'focus';
    if (p.sw) a['data-state-switch'] = '';
    if (p.stay) a['data-state-stay'] = '';
    p.places.forEach((pl, i) => {
      const root = pl.r.ir.tree;
      (root.a = root.a || {})['data-state-panel'] = p.id;
      const panel = panelOf(p, pl, i);
      if (pl.swap) { const parent = parentOf.get(pl.swap); if (!parent) return; insert(parent, pl.swap, panel); close(p, pl.swap); }
      else insert(pl.parent, pl.before, panel);
    });
    for (const g of p.gone) close(p, g);
  }
}

// ---- carousels -----------------------------------------------------------------------------------------------------
/** What `pilot explore` measured about the carousels of a kit (states/carousels.json). */
const loadCarousels = (kitDir) => ((safeJson(read(path.join(kitDir, 'states', 'carousels.json'))) || {}).carousels || []);
/**
 * Mark each carousel in the page tree: its measurements on the row of slides, and which controls move it. Returns one
 * line per carousel for the report. The page was captured with every carousel where a fresh load puts it, and that is
 * the position the measurements are counted from.
 */
function mountCarousels(k, list) {
  const body = k.ir.rootIsBody ? elKids(k.ir.tree)[0] : k.ir.tree, out = [];
  const at = (w) => (w && w.known && body ? nodeAt(body, w.path) : null);
  list.forEach((c, i) => {
    const id = 'c' + (i + 1), node = at(c.mode === 'scroll' ? c.clip : c.track);
    const why = !node ? 'its row of slides was not found in the page tree' : !c.next && !c.prev && !c.autoplay && !(c.dots && c.dots.n) ? 'nothing was found that moves it' : null;
    if (why) { out.push({ id, wired: false, why, ...c }); return; }
    // where the row stood when the page was captured (an autoplaying one may have been mid-way): read from its own style
    const shift = (() => { const tf = String((node.d && node.d[''] && node.d[''].transform) || ''); let m = /matrix\(([^)]+)\)/.exec(tf); if (m) return Number(m[1].split(',')[4]); m = /matrix3d\(([^)]+)\)/.exec(tf); if (m) return Number(m[1].split(',')[12]); m = /translate(?:3d|X)?\(\s*(-?[\d.]+)px/.exec(tf); return m ? Number(m[1]) : null; })();
    if (c.mode !== 'scroll' && shift !== null && Number.isFinite(shift)) c = { ...c, x0: shift };
    const a = (node.a = node.a || {});
    Object.assign(a, { 'data-carousel': id, 'data-step': String(c.step), 'data-real': String(c.real), 'data-before': String(c.before || 0), 'data-per': String(c.per || 1), 'data-x': String(c.x0 ?? 0), 'data-ms': String(c.ms || 400) });
    if (c.move > 1) a['data-move'] = String(c.move);
    if (c.ease) a['data-ease'] = c.ease;
    if (c.loop) a['data-loop'] = '';
    if (c.mode === 'scroll') a['data-mode'] = 'scroll';
    if (c.autoplay) a['data-autoplay'] = String(c.autoplay);
    const mark = (w, attr, look) => { const n = at(w); if (!n) return false; (n.a = n.a || {})[attr] = id; if (look && look.dead) n.a['data-dead'] = JSON.stringify(look.dead); if (look && look.live) n.a['data-live'] = JSON.stringify(look.live); return true; };
    const next = mark(c.next, 'data-carousel-next', c.nextLook), prev = mark(c.prev, 'data-carousel-prev', c.prevLook);
    let dots = 0; for (const d of (c.dots && c.dots.items) || []) if (mark(d, 'data-carousel-dot')) dots++;
    out.push({ id, wired: true, ...c, hasNext: next, hasPrev: prev, dotsWired: dots });
  });
  return out;
}

// ---- dynamic routes -------------------------------------------------------------------------------------------------
/** The addresses of a parameterised route that the original site is known to have: the captured one and its seen siblings. */
function knownParams(site, r) {
  const segs = r.template.split('/').filter(Boolean), at = segs.map((x, i) => (x.startsWith(':') ? i : -1)).filter((i) => i >= 0);
  if (!at.length) return null;
  const re = tplRegex(r.template), out = new Set();
  const add = (u) => { let pn; try { pn = new URL(u).pathname.replace(/\/+$/, ''); } catch { return; } if (!re.test(pn)) return; const p = pn.split('/').filter(Boolean); for (const f of [(x) => x, (x) => { try { return decodeURIComponent(x); } catch { return x; } }]) out.add(at.map((i) => f(p[i])).join('/').toLowerCase()); };
  add(r.url);
  for (const u of r.siblings || []) add(u);
  for (const nv of (site && site.notVisited) || []) if (nv.template === r.template) add(nv.url);
  return { names: at.map((i) => segs[i].slice(1)), values: [...out].sort().slice(0, 600) };
}

// ---- static HTML + CSS (the self-check preview, and the output when there is no React codebase) ------------------
function htmlFix(tree) {
  walk(tree, (n) => {
    if (n.t === 'select' && n.a && n.a.value !== undefined) { const v = n.a.value; delete n.a.value; walk(n, (o) => { if (o.t === 'option' && (o.a.value === v || ((o.a.value === undefined) && (o.c || []).join('').trim() === v))) o.a.selected = ''; }); }
    if (n.t === 'input' && n.a && n.a.checked === undefined && n.a.value !== undefined && n.a.type === undefined) n.a.type = 'text';
  });
}
function staticPage(k, { book, css, title, lang, head = '' }) {
  htmlFix(k.ir.tree);
  const bg = canvasCss(k.ir);
  if (book.readable) nameHints(k.ir.tree);
  walk(k.ir.tree, (n) => { if (n.d) n._cls = book.classFor(n); });
  const body = print(k.ir.tree, { jsx: false }, 0).join('\n');
  return `<!doctype html>\n<html lang="${lang || 'en'}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${String(title || '').replace(/</g, '&lt;')}</title>\n${css}${bg ? `\n<style>${bg}</style>` : ''}${head ? '\n' + head : ''}\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
}

/** KIT/scaffold/preview/index.html: the IR rendered with nothing but the reset and generated classes. */
export function buildPreview(kitDir) {
  const k = loadKit(kitDir, { partial: true }), out = ensureDir(path.join(kitDir, 'scaffold', 'preview'));
  const use = (rel) => (fs.existsSync(path.join(kitDir, rel)) ? '../../' + rel.split('/').map(encodeURIComponent).join('/') : null);
  localize(k, use, (href) => href);
  const at = siteAtRules(kitDir, k.ir.tree, use), book = new CssBook();
  const page = staticPage(k, { book, title: k.ir.title, lang: k.ir.page && k.ir.page.lang, css: '<link rel="stylesheet" href="preview.css">' });
  fs.writeFileSync(path.join(out, 'preview.css'), shared.PREFLIGHT + '\n' + at.fontFaces.join('\n') + '\n' + at.keyframes.join('\n') + '\n' + book.text());
  fs.writeFileSync(path.join(out, 'index.html'), page);
  return { file: path.join(out, 'index.html'), url: '/__kit/scaffold/preview/index.html', classes: book.rules.size };
}

// ---- targets --------------------------------------------------------------------------------------------------------
function aliasOf(feDir) {
  for (const f of ['tsconfig.json', 'jsconfig.json']) {
    const t = read(path.join(feDir, f));
    const m = /"(@|~)\/\*"\s*:\s*\[\s*"([^"]+)\/\*"/.exec(t);
    if (m) return { prefix: m[1] + '/', dir: path.resolve(feDir, /"baseUrl"\s*:\s*"([^"]+)"/.exec(t)?.[1] || '.', m[2]) };
  }
  return null;
}
function tokenColors(f) {
  const out = {};
  for (const [name, hex] of Object.entries((f.tokens && f.tokens.colors) || {})) if (!name.startsWith('--') && /^#[0-9a-f]{6}$/i.test(hex) && !out[hex.toLowerCase()]) out[hex.toLowerCase()] = name;
  return out;
}
export function targetFor(p, flags = {}) {
  const f = p && p.frontend;
  const reactish = f && (f.framework === 'Next.js' || /^(React|Remix|Gatsby|Preact)$/.test(f.framework));
  if (!f || !reactish || flags.static) return { kind: 'static', note: f && !reactish ? `${f.framework} has no code generator yet, so the scaffold is exact static HTML + CSS to port from.` : null };
  const root = p.root, fe = path.join(root, f.dir === '.' ? '' : f.dir), ts = f.language === 'TypeScript', ext = ts ? 'tsx' : 'jsx';
  const src = fs.existsSync(path.join(fe, 'src')) ? path.join(fe, 'src') : fe;
  const comps = f.componentsDir ? path.join(root, f.componentsDir) : path.join(src, 'components');
  const kind = f.framework === 'Next.js' ? (f.router === 'Pages Router' ? 'next-pages' : 'next-app') : 'react';
  const pkg = safeJson(read(path.join(fe, 'package.json')), {}) || {}, nextV = /(\d+)/.exec(String({ ...pkg.devDependencies, ...pkg.dependencies }.next || ''));
  const routesDir = f.routesDir ? path.join(root, f.routesDir) : kind === 'next-app' ? path.join(src, 'app') : path.join(src, 'pages');
  const t = { kind, root, fe, src, ts, ext, comps, routesDir, tw: f.styling.kind === 'Tailwind CSS', alias: aliasOf(fe), folder: /one folder per component/.test(f.componentStyle || '') || p.template === 'rl-environment',
    sharedGroup: f.atomsDir ? path.basename(f.atomsDir) : 'shared', publicDir: path.join(fe, f.publicDir ? path.basename(f.publicDir.dir) : 'public'), colors: tokenColors(f), link: kind.startsWith('next') ? { tag: 'Link', line: 'import Link from "next/link";' } : null, profile: p, next: nextV ? +nextV[1] : 15, deps: { ...pkg.devDependencies, ...pkg.dependencies } };
  t.routeFile = (template) => {
    const segs = template.split('/').filter(Boolean).map((s) => (s.startsWith(':') ? `[${s.slice(1)}]` : s));
    if (kind === 'next-app') return path.join(routesDir, ...segs, 'page.' + ext);
    if (kind === 'next-pages') return segs.length ? path.join(routesDir, ...segs) + '.' + ext : path.join(routesDir, 'index.' + ext);
    return path.join(routesDir, routeName(template) + 'Page.' + ext);
  };
  t.cssFile = path.join(kind === 'next-app' ? routesDir : src, 'site.css');
  return t;
}

// ---- what the target's own CSS does to generated pages --------------------------------------------------------------
const cssUnder = (dir, depth = 4, out = []) => {
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0 && out.length < 80) cssUnder(f, depth - 1, out); } else if (/\.(css|scss)$/.test(e.name) && !/\.module\./.test(e.name)) out.push(f);
  }
  return out;
};
/** Element selectors (button, main, a:hover …) styled outside any @layer in a stylesheet: { selector → { tag, props } }. */
export function bareElementRules(text) {
  const found = new Map(), css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const TAGS = /^(button|a|input|select|textarea|h[1-6]|p|ul|ol|li|main|section|article|header|footer|nav|img|svg|table|td|th|tr|label|form|fieldset|hr|pre|code|blockquote|figure|aside|div|span)(::?[\w-]+(\([^)]*\))?)*$/;
  const scan = (from, to) => {
    let i = from;
    while (i < to) {
      const open = css.indexOf('{', i), semi = css.indexOf(';', i);
      if (open < 0 || open >= to) break;
      if (semi >= 0 && semi < open) { i = semi + 1; continue; }   // @import …; and the like
      let depth = 1, j = open + 1;
      for (; j < to && depth; j++) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; }
      const head = css.slice(i, open).trim();
      if (/^@(media|supports|container)\b/.test(head)) scan(open + 1, j - 1);
      else if (!head.startsWith('@')) {
        const props = [...css.slice(open + 1, j - 1).matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((m) => m[1]).filter((x) => !x.startsWith('--'));
        for (const sel of head.split(',')) { const m = TAGS.exec(sel.trim()); if (m && props.length) found.set(m[0], { tag: m[1], props: [...new Set([...((found.get(m[0]) || {}).props || []), ...props])] }); }
      }
      i = j;
    }
  };
  scan(0, css.length);
  return found;
}
/**
 * Tailwind classes only work when Tailwind is switched on in the target, and (from version 4) lose against any rule
 * the target writes outside a layer. Both make a generated page look broken through no fault of its own, so both are
 * looked for: the first is put right in the stylesheet the pages import, the second is reported.
 */
function hostStyling(t) {
  const out = { head: '', notes: [], files: [] };
  if (!t.tw) return out;
  const major = parseInt(String((t.profile.frontend.styling && t.profile.frontend.styling.version) || '').replace(/^\D+/, ''), 10) || 4;
  const sheets = cssUnder(t.src).filter((x) => path.resolve(x) !== path.resolve(t.cssFile)).map(read);
  // a stylesheet that already switches Tailwind on: the project is trusted to have the rest in place
  if (sheets.some((x) => /@import\s+["']tailwindcss|@tailwind\s+(base|utilities)|@plugin\s|@theme\b/.test(x))) return out;
  const on = major >= 4 ? '@import "tailwindcss";' : '@tailwind base;\n@tailwind components;\n@tailwind utilities;';
  const cfg = ['postcss.config.mjs', 'postcss.config.js', 'postcss.config.cjs', 'postcss.config.ts', '.postcssrc', '.postcssrc.json', 'vite.config.ts', 'vite.config.js', 'vite.config.mjs'].map((x) => read(path.join(t.fe, x))).join('\n') + JSON.stringify((safeJson(read(path.join(t.fe, 'package.json')), {}) || {}).postcss || '');
  const hasConfig = major >= 4 || ['tailwind.config.ts', 'tailwind.config.js', 'tailwind.config.mjs', 'tailwind.config.cjs'].some((x) => fs.existsSync(path.join(t.fe, x)));
  const css = path.relative(t.root, t.cssFile);
  if (/tailwindcss/.test(cfg) && hasConfig) {
    out.head = on;
    out.notes.push(`Tailwind is installed but no stylesheet of the project switches it on, so ${css} (imported by every generated page) now starts with \`${on.split('\n')[0]}\`${major >= 4 ? '' : ' …; check that the Tailwind config\'s `content` covers the generated files'}. Without it the pages would have no styles at all. Restart the dev server.`);
  } else if (major >= 4 && t.deps['@tailwindcss/postcss'] && t.kind.startsWith('next') && !/\S/.test(cfg.replace(/""$/, ''))) {
    out.head = on;
    out.files.push({ file: path.join(t.fe, 'postcss.config.mjs'), text: 'const config = {\n  plugins: {\n    "@tailwindcss/postcss": {},\n  },\n};\n\nexport default config;\n' });
    out.notes.push(`Tailwind was installed but the build never ran it: postcss.config.mjs was written with the @tailwindcss/postcss plugin, and ${css} (imported by every generated page) starts with \`${on}\`. Restart the dev server.`);
  } else {
    t.tw = false;
    out.notes.push(`Tailwind is in package.json but nothing switches it on (no stylesheet imports it, and the build has no ${major >= 4 ? 'PostCSS or Vite plugin' : 'PostCSS plugin and tailwind.config'} for it), so its classes would produce nothing. The pages were written with plain CSS classes in ${css} instead, which need no setup. Set Tailwind up and scaffold again for utility classes.`);
  }
  return out;
}
/** Rules of the target that style bare elements: they reach into every generated page. */
function hostClash(t) {
  const out = [];
  for (const x of cssUnder(t.src).filter((f) => path.resolve(f) !== path.resolve(t.cssFile))) {
    const hit = bareElementRules(read(x));
    if (hit.size) out.push({ file: path.relative(t.root, x), tags: [...new Set([...hit.values()].map((v) => v.tag))], props: [...new Set([...hit.values()].flatMap((v) => v.props))].slice(0, 8), rules: [...hit.entries()] });
  }
  return out;
}
/**
 * Take those rules back inside generated pages: `revert-layer` on an unlayered rule drops the value to what the
 * layers below give, which is where the generated styles live (Tailwind 4's layers, or the layer plain classes are
 * written into). Not possible with Tailwind 3, whose utilities are not in a layer.
 */
function undoClash(clash) {
  const lines = [];
  for (const c of clash) for (const [sel, v] of c.rules) lines.push(`.site-root ${sel}${v.tag === 'div' ? `,${sel.replace(/^div/, 'div.site-root')}` : ''}{${v.props.map((p) => `${p}:revert-layer`).join(';')}}`);
  return lines.length ? `/* Rules of this app that style bare elements (${[...new Set(clash.map((c) => c.file))].join(', ')}) are taken back inside generated pages. */\n${[...new Set(lines)].join('\n')}\n\n` : '';
}

// ---- React output -------------------------------------------------------------------------------------------------
/** Pull every section out of the page tree; what is left is the page shell with <Section /> placeholders. */
function sectionUnits(tree, kit, names) {
  const units = [];
  const visit = (n) => {
    (n.c || []).forEach((c, i) => {
      if (typeof c === 'string') return;
      visit(c);
      if (c.sec !== undefined && c.t !== 'svg') {
        const sec = (kit.sections || [])[c.sec];
        let name = pascal(sec ? sec.name : 'section-' + c.sec);
        for (let k = 2; names.has(name); k++) name = pascal(sec ? sec.name : 'section') + k;
        names.add(name);
        units.push({ name, node: c, section: sec ? sec.name : null });
        n.c[i] = { _component: name };
      }
    });
  };
  visit(tree);
  return units;
}
function prep(node) {
  if (!node.c || node.t === 'svg') return;
  node.c = collapse(node.c);
  for (const c of node.c) if (typeof c !== 'string' && !c._run && !c._component) prep(c);
}
const weight = (n) => (typeof n === 'string' || n._component ? 0 : n._run ? count(n._run.template) : 1 + (n.t === 'svg' ? Math.min(6, (n.c || []).length) : (n.c || []).reduce((a, c) => a + weight(c), 0)));
/** Split a unit that would print too long: hoist the sub-tree closest to half its size, repeatedly. */
function splitUnit(unit, names, maxNodes) {
  const made = [];
  for (let guard = 0; guard < 14 && weight(unit.node) > maxNodes; guard++) {
    const total = weight(unit.node);
    let best = null;
    const scan = (n) => { for (const [i, c] of (n.c || []).entries()) { if (typeof c === 'string' || c._run || c._component || c.t === 'svg') continue; const w = weight(c); if (w >= 12 && w <= total * 0.72) { const score = Math.abs(w - total / 2); if (!best || score < best.score) best = { parent: n, i, node: c, score }; } if (w > total * 0.25) scan(c); } };
    scan(unit.node);
    if (!best) break;
    let name = (unit.name + labelOf(best.node)).slice(0, 44);
    for (let k = 2; names.has(name); k++) name = (unit.name + labelOf(best.node)).slice(0, 44) + k;
    names.add(name);
    const sub = { name, node: best.node, parent: unit.name };
    best.parent.c[best.i] = { _component: name };
    made.push(sub, ...splitUnit(sub, names, maxNodes));
  }
  return made;
}
function printUnit(unit, t, { root = false } = {}) {
  const data = [], deps = new Set();
  let link = false;
  const base = camelName(unit.name);
  const opts = { jsx: true, link: t.link ? t.link.tag : null, onRun: (r) => { if (!r.fields.length) return `Array.from({ length: ${r.rows.length} })`; const name = `${base}Items${data.length ? data.length + 1 : ''}`; data.push({ name, rows: r.rows }); return name; } };
  const lines = print(unit.node, opts, 2);
  for (const l of lines) { const m = /^\s*<([A-Z]\w*) \/>$/.exec(l); if (m) deps.add(m[1]); if (/^\s*<Shown[ >]/.test(l)) deps.add('Shown'); if (t.link && l.includes('<' + t.link.tag + ' ')) link = true; }
  const row = (r) => '  { ' + Object.entries(r).map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ') + ' },';
  const consts = data.map((d) => `const ${d.name} = [\n${d.rows.map(row).join('\n')}\n];\n`).join('\n');
  const fn = `${root ? 'export default' : 'export'} function ${unit.fn || unit.name}() {\n  return (\n${lines.join('\n')}\n  );\n}\n`;
  return { consts, fn, deps: [...deps], link, fragment: !!opts.fragment, lines: lines.length };
}

// ---- the command ------------------------------------------------------------------------------------------------
/** One route, ready to be turned into code: its tree and the trees of its states with URLs pointed at the copies. */
function loadRoute(r, book, link) {
  const k = loadKit(r.dir), use = (rel) => book.add(path.join(r.dir, rel));
  localize(k, use, link);
  const at = siteAtRules(r.dir, k.ir.tree, use), states = loadStates(r.dir);
  for (const st of states) for (const root of st.roots) {
    localize({ ir: root.ir, assets: k.assets }, (rel) => book.add(path.join(st.dir, rel)) || use(rel), link);
    const a2 = siteAtRules(r.dir, root.ir.tree, use);
    at.fontFaces.push(...a2.fontFaces); at.keyframes.push(...a2.keyframes);
  }
  return { r, k, use, at, states, carousels: loadCarousels(r.dir), fams: famsOf(at.fontFaces) };
}
const stateReport = (states, plan) => states.map((st) => { const p = plan.find((x) => x.s === st); return { name: st.st.name, id: p ? p.id : undefined, mounted: !!p, why: st.unwired || undefined, trigger: st.st.trigger }; });
function importPath(t, fromFile, toFile) {
  const noExt = toFile.replace(/\.(tsx|jsx|ts|js)$/, '').replace(/\/index$/, '');
  if (t.alias && posix(noExt).startsWith(posix(t.alias.dir) + '/')) return t.alias.prefix + posix(path.relative(t.alias.dir, noExt));
  let rel = posix(path.relative(path.dirname(fromFile), noExt));
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}
function listRoutes(src) {
  const site = safeJson(read(path.join(src, 'site.json')));
  if (site && site.routes) return { site, routes: site.routes.filter((r) => r.kit).map((r) => ({ template: r.template, url: r.url, dir: path.join(src, r.kit), title: r.title, siblings: [...(r.siblings || []), ...(r.samples || [])] })) };
  const kit = safeJson(read(path.join(src, 'kit.json')));
  if (!kit) throw new Error(`Neither a site capture (site.json) nor a clone kit (kit.json): ${src}`);
  return { site: null, routes: [{ template: pathTemplate(new URL(kit.url).pathname.replace(/\/+$/, '') || '/'), url: kit.url, dir: src, title: kit.title }] };
}
const tplRegex = (tpl) => new RegExp('^' + tpl.replace(/\/+$/, '').split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/') + '/?$');

/**
 * site.css is one file for every generated page. A run that writes fewer routes than an earlier one (--only, or a
 * second capture of one page) must not take away the fonts, keyframes and classes the earlier pages still use.
 * Returns what of `prev` is missing from `next`, as CSS to append.
 */
export function carryOver(prev, next) {
  const tops = [];
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== '@') continue;
    const open = prev.indexOf('{', i), semi = prev.indexOf(';', i);
    if (open < 0 || (semi >= 0 && semi < open)) { i = semi < 0 ? prev.length : semi; continue; }
    let d = 1, j = open + 1; for (; j < prev.length && d; j++) { if (prev[j] === '{') d++; else if (prev[j] === '}') d--; }
    tops.push({ head: prev.slice(i, open).trim(), body: prev.slice(open + 1, j - 1), text: prev.slice(i, j) }); i = j - 1;
  }
  const flat = (x) => x.replace(/\s+/g, ' ').trim(), has = new Set(), names = new Set(), kept = [];
  for (const m of next.matchAll(/@font-face\s*\{[^}]*\}/g)) has.add(flat(m[0]));
  for (const m of next.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)/g)) names.add(m[1]);
  for (const t of tops) {
    if (/^@font-face$/.test(t.head)) { if (!has.has(flat(t.text))) { has.add(flat(t.text)); kept.push(t.text); } }
    else if (/^@(-webkit-)?keyframes\s/.test(t.head)) { const n = t.head.split(/\s+/)[1]; if (!names.has(n)) { names.add(n); kept.push(t.text); } }
  }
  // plain-CSS classes (one rule a line, some inside @media blocks) of the pilot layer
  const rulesOf = (css) => { const out = []; let media = ''; for (const raw of css.split('\n')) { const l = raw.trim(); if (!l) continue; if (/^@media[^{]*\{$/.test(l)) media = l; else if (l === '}') media = ''; else out.push(media + '\u0000' + l); } return out; };
  const layerOf = (css) => { const m = []; for (let i = css.indexOf('@layer pilot {'); i >= 0; i = css.indexOf('@layer pilot {', i + 1)) { let d = 1, j = i + 14; for (; j < css.length && d; j++) { if (css[j] === '{') d++; else if (css[j] === '}') d--; } m.push(css.slice(i + 14, j - 1)); } return m.join('\n'); };
  const mine = new Set(rulesOf(layerOf(next))), groups = new Map();
  for (const r of rulesOf(layerOf(prev))) { if (mine.has(r)) continue; mine.add(r); const [media, line] = r.split('\u0000'); if (!groups.has(media)) groups.set(media, []); groups.get(media).push(line); }
  if (groups.size) kept.push('@layer pilot {\n' + [...groups].map(([media, lines]) => (media ? media + '\n' + lines.join('\n') + '\n}' : lines.join('\n'))).join('\n') + '\n}');
  return kept.length ? '\n/* Kept from an earlier scaffold: pages written then, and not rewritten now, still use these. */\n' + kept.join('\n') + '\n' : '';
}

export async function scaffold(ctx) {
  const flags = ctx.flags;
  if (!ctx.args[0]) throw new Error('Usage: pilot scaffold SITE_OR_KIT [--into DIR] [--force] [--dry-run] [--static] [--only /path,/other]');
  const src = path.resolve(ctx.cwd, ctx.args[0]);
  const { site, routes: all } = listRoutes(src);
  const only = flags.only && flags.only !== true ? String(flags.only).split(',').map((x) => x.trim()) : null;
  const routes = all.filter((r) => !only || only.includes(r.template) || only.includes(new URL(r.url).pathname));
  if (!routes.length) throw new Error('No route matches --only.');
  const into = flags.into && flags.into !== true ? path.resolve(ctx.cwd, flags.into) : null;
  const here = into ? null : resolveProject(ctx.cwd);
  const p = into ? profile(into) : here ? here.profile : null;
  const t = targetFor(p && p.usable ? p : null, flags);
  const origin = new URL(routes[0].url).origin, known = all.map((r) => tplRegex(r.template));
  const uncaptured = new Map();
  const link = (href) => {
    let u; try { u = new URL(href); } catch { return href; }
    if (u.origin !== origin) return href;
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    if (!known.some((re) => re.test(pathname))) uncaptured.set(pathname, (uncaptured.get(pathname) || 0) + 1);
    return pathname + u.search + u.hash;
  };
  const files = new Map(), report = { routes: [], shared: [], notes: [] }, stats = {};
  // the captured text becomes source code: say so when it visibly holds personal data
  let personal = 0;
  for (const r of routes) { const text = read(path.join(r.dir, 'scaffold', 'ir.json')); personal += (text.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) || []).filter((x) => !/example\.|@\d|sentry|\.png|\.jpg|\.svg/i.test(x)).length + (text.match(/(?:\+?\d{1,2}[\s.-])?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g) || []).length; }
  if (personal) report.notes.push(`${personal} string(s) in the captured pages look like e-mail addresses or phone numbers and are now in the generated code. If they belong to real people, run \`pilot scrub KIT --find\` on the kits, replace them, and scaffold again.`);
  const put = (file, text) => files.set(file, text);
  let book, outRoot, ownDirs = [];

  if (t.kind === 'static') {
    outRoot = path.resolve(ctx.cwd, flags.out && flags.out !== true ? flags.out : path.join(src, 'scaffold', 'site'));
    book = new AssetBook(path.join(outRoot, 'assets'), '/assets');
    // Hand-editable output: class names that say what the element is and repeated colours as variables. The short
    // hashed names (--hashed-classes) are what the kit's own preview uses.
    const css = new CssBook('c', { readable: !flags['hashed-classes'] }), faces = new Set(), frames = new Set();
    // With --only the other routes are still read: site.css is one file for all of them (their fonts, keyframes and,
    // without Tailwind, their classes), so it is built from every route. Only the chosen routes are written.
    const loaded = all.map((r) => loadRoute(r, book, link));
    const allFams = new Set(loaded.flatMap((L) => [...L.fams]));
    let anyStates = false;
    for (const L of loaded) {
      const { r, k } = L;
      L.at.fontFaces.forEach((x) => faces.add(x)); L.at.keyframes.forEach((x) => frames.add(x));
      stats.fonts = (stats.fonts || 0) + dropForeignFonts(k.ir.tree, L.fams, allFams);
      for (const st of L.states) for (const root of st.roots) dropForeignFonts(root.ir.tree, L.fams, allFams);
      // hidden states wait in a <template> where they open; states.js puts them in when their control is used
      const plan = planStates(k, L.states);
      mountStates(k, plan, {
        panelOf: (p, pl) => ({ t: 'template', a: { 'data-state': p.id }, c: [pl.r.ir.tree] }),
        closedOf: (p, node, inner) => { const a = (node.a = node.a || {}); a['data-state-closed'] = a['data-state-closed'] ? a['data-state-closed'] + ' ' + p.id : p.id; return inner; },
      });
      const cars = mountCarousels(k, L.carousels);
      if (plan.length || cars.some((c) => c.wired)) anyStates = true;
      // Static files cannot take parameters: a parameterised route is written at the address it was captured at, and
      // again at up to a dozen sibling addresses seen on the original, so links between them still lead somewhere.
      const safe = (x) => { try { x = decodeURIComponent(x); } catch {} return x.replace(/[^\w.@()+ -]/g, '_').slice(0, 120); };
      const fileAt = (pathname) => path.join(outRoot, ...pathname.split('/').filter(Boolean).map(safe), 'index.html');
      const file = fileAt(new URL(r.url).pathname), html = staticPage(k, { book: css, title: r.title, lang: k.ir.page && k.ir.page.lang, css: '<link rel="stylesheet" href="/site.css">', head: plan.length ? '<script src="/states.js" defer></script>' : '' });
      if (!routes.includes(r)) continue;
      put(file, html);
      const kp = knownParams(site, r);
      if (kp) for (const u of [...(r.siblings || []), ...((site && site.notVisited) || []).filter((x) => x.template === r.template).map((x) => x.url)].slice(0, 12)) { try { const f2 = fileAt(new URL(u).pathname); if (!files.has(f2)) put(f2, html); } catch {} }
      report.routes.push({ template: r.template, url: r.url, file, nodes: k.ir.stats.nodes, components: [], kit: r.dir, stats: k.ir.stats, carousels: cars.map((c) => ({ id: c.id, wired: c.wired, why: c.why, real: c.real, per: c.per, step: c.step, loop: c.loop, autoplay: c.autoplay, arrows: (c.hasNext ? 1 : 0) + (c.hasPrev ? 1 : 0), dots: c.dotsWired || 0 })), states: stateReport(L.states, plan) });
    }
    if (css.readable) for (const [f, text] of files) if (f.endsWith('.html')) files.set(f, css.rename(text));
    if (anyStates) put(path.join(outRoot, 'states.js'), statesScript());
    put(path.join(outRoot, 'site.css'), shared.PREFLIGHT + '\n' + [...faces].join('\n') + '\n' + [...frames].join('\n') + '\n' + css.text());
    if (t.note) report.notes.push(t.note);
  } else {
    outRoot = t.root;
    const host = hostStyling(t);   // may switch to plain CSS when Tailwind cannot run here
    for (const x of host.files) put(x.file, x.text);
    book = new AssetBook(path.join(t.publicDir, 'assets'), '/assets');
    const css = t.tw ? null : new CssBook(), faces = new Set(), frames = new Set(), names = new Set(), maxNodes = Number(flags['max-nodes']) || 220;
    const T = { colors: t.colors };
    const perRoute = [];
    // With --only the other routes are still read: site.css is one file for all of them (their fonts, keyframes and,
    // without Tailwind, their classes), so it is built from every route. Only the chosen routes are written.
    const loaded = all.map((r) => loadRoute(r, book, link));
    const allFams = new Set(loaded.flatMap((L) => [...L.fams]));
    const dress = (tree) => walk(tree, (n) => { if (!n.d) return; if (css) n._cls = css.classFor(n); else { const s2 = tailwindFor(n, T, stats); n._cls = s2.className; n._style = s2.style; } });
    for (const L of loaded) {
      const { r, k } = L, rn = routeName(r.template);
      L.at.fontFaces.forEach((x) => faces.add(x)); L.at.keyframes.forEach((x) => frames.add(x));
      stats.fonts = (stats.fonts || 0) + dropForeignFonts(k.ir.tree, L.fams, allFams);
      for (const st of L.states) for (const root of st.roots) dropForeignFonts(root.ir.tree, L.fams, allFams);
      const bg = canvasCss(k.ir);
      dress(k.ir.tree);
      k.ir.tree._cls = ('site-root ' + (k.ir.tree._cls || '')).trim();   // marks a generated page (see site.css)
      // Hidden states found by `pilot explore` (menus, dropdowns, dialogs, tab panels): one component each, mounted
      // where it opened on the original and opened by its control. One that cannot be placed is written all the same,
      // mounted nowhere, and listed.
      const local = new Set(), plan = planStates(k, L.states), planned = new Map(plan.map((p) => [p.s, p]));
      const unitName = (base) => { let name = base; for (let i = 2; local.has(name); i++) name = base + i; local.add(name); return name; };
      for (const st of L.states) {
        const p = planned.get(st);
        st.units = [];
        (p ? p.places.map((pl) => pl.r) : st.roots.slice(0, 1)).forEach((root, i) => {
          dress(root.ir.tree);
          const base = p ? pascal(p.id).replace(/(Menu|Panel|Dialog|Modal|Dropdown)?$/, (m) => m || 'Panel') : rn + pascal(st.st.name);
          const u = { name: unitName(base + (i ? i + 1 : '')), node: root.ir.tree, state: { id: p ? p.id : null, mounted: !!p, why: st.unwired || null, trigger: st.st.trigger, dialog: st.st.dialog || null, kit: `states/${st.st.name}/` } };
          root.unit = u; st.units.push(u);
        });
      }
      mountStates(k, plan, {
        panelOf: (p, pl) => ({ _wrap: 'Shown', _props: `name="${p.id}"`, c: [{ _component: pl.r.unit.name }] }),
        // a copy the original kept hidden at that spot is not rendered at all: what opens stands for it
        closedOf: (p, node, inner) => ({ _wrap: 'Shown', _props: `name="${p.id}" not`, c: node.d && node.d[''] && node.d[''].display === 'none' ? [] : [inner] }),
      });
      const cars = mountCarousels(k, L.carousels);
      // pages with behaviour but no <Shown> still need the listeners started
      const wire = cars.some((c) => c.wired) || plan.some((p) => p.invalid);
      if (wire) k.ir.tree.c.push({ _component: 'Wire' });
      if (bg) k.ir.tree.c.push({ t: 'style', a: {}, c: [bg] });
      const units = sectionUnits(k.ir.tree, k.kit, local);
      const page = { name: rn + 'Page', fn: rn + 'Page', node: k.ir.tree, page: true };
      for (const u of [...units, page]) prep(u.node);
      const extra = [], stateUnits = [];
      for (const u of [...units, page]) extra.push(...splitUnit(u, local, maxNodes));
      for (const st of L.states) for (const u of st.units) { prep(u.node); stateUnits.push(u, ...splitUnit(u, local, maxNodes)); }
      if (routes.includes(r)) perRoute.push({ r, k, rn, units: [...units, ...extra, ...stateUnits], page, plan, states: L.states, cars, wire });
    }
    // identical components on several routes are written once, in the shared group
    const seen = new Map();
    for (const pr of perRoute) {
      const byName = new Map(pr.units.map((u) => [u.name, u]));
      for (const u of pr.units) u.out = printUnit(u, t);
      const full = (u) => u.hash || (u.hash = sha(u.name + '\n' + u.out.consts + u.out.fn + '\n' + u.out.deps.map((d) => (byName.get(d) ? full(byName.get(d)) : d)).join(','), 12));
      for (const u of pr.units) { const e = seen.get(full(u)) || { routes: new Set() }; e.routes.add(pr.rn); seen.set(u.hash, e); }
    }
    ownDirs = perRoute.map((pr) => path.join(t.comps, pr.rn) + path.sep);   // the component folders of the routes written now
    const placed = new Map();   // final name → file
    const fileOf = (group, name) => (t.folder ? path.join(t.comps, group, name, name + '.' + t.ext) : path.join(t.comps, group, name + '.' + t.ext));
    if (perRoute.some((pr) => pr.plan.length || pr.wire)) {   // the component that opens them, and starts the listeners
      names.add('Shown'); names.add('Wire');
      const f = fileOf(t.sharedGroup, 'Shown');
      placed.set('Shown', { file: f, shared: false, routes: [], runtime: true });
      placed.set('Wire', { file: f, shared: false, routes: [], runtime: true });
      put(f, shownComponent(t.ts));
      if (t.folder) put(path.join(path.dirname(f), 'index.' + (t.ts ? 'ts' : 'js')), 'export { Shown, Wire } from "./Shown";\n');
    }
    // names: components shared by several routes are named first (they keep the plain name), route-local ones after
    const sharedNames = new Map();
    for (const pr of perRoute) for (const u of pr.units) {
      if (seen.get(u.hash).routes.size < 2 || sharedNames.has(u.hash)) continue;
      let name = u.name;
      for (let i = 2; names.has(name); i++) name = u.name + i;
      names.add(name); sharedNames.set(u.hash, name);
    }
    for (const pr of perRoute) {
      const rename = new Map();
      for (const u of pr.units) {
        const sharedUnit = sharedNames.has(u.hash), group = sharedUnit ? t.sharedGroup : pr.rn;
        let name = sharedNames.get(u.hash);
        if (!name) {
          name = u.name;
          if (names.has(name)) name = pr.rn + u.name;
          for (let i = 2; names.has(name); i++) name = pr.rn + u.name + i;
          names.add(name);
        }
        rename.set(u.name, name);
        u.final = name; u.file = fileOf(group, name); u.shared = sharedUnit;
        if (!placed.has(name)) placed.set(name, { hash: u.hash, file: u.file, shared: sharedUnit, routes: [] });
        placed.get(name).routes.push(pr.r.template);
      }
      pr.rename = rename;
    }
    const emitFile = (file, out, rename, { first = [], last = [], before = '' } = {}) => {
      const deps = out.deps.map((d) => rename.get(d) || d).sort();
      const imports = [...first, ...(out.fragment ? ['import { Fragment } from "react";'] : []), ...(out.link ? [t.link.line] : [])].join('\n');
      const depLines = deps.map((d) => `import { ${d} } from "${importPath(t, file, t.folder ? path.dirname(placed.get(d).file) : placed.get(d).file)}";`).join('\n');
      let fn = out.fn;
      for (const [from, to] of rename) if (from !== to) fn = fn.split(`<${from} />`).join(`<${to} />`).replace(`function ${from}(`, `function ${to}(`);
      return [imports, depLines, last.join('\n'), out.consts, before, fn].filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n');
    };
    for (const pr of perRoute) {
      const comps = [];
      for (const u of pr.units) {
        if (!files.has(u.file)) { put(u.file, emitFile(u.file, u.out, pr.rename)); if (t.folder) put(path.join(path.dirname(u.file), 'index.' + (t.ts ? 'ts' : 'js')), `export { ${u.final} } from "./${u.final}";\n`); }
        comps.push({ name: u.final, file: u.file, shared: u.shared, lines: u.out.lines, section: u.section || null, state: u.state || undefined });
      }
      const routeFile = t.routeFile(pr.r.template), out = printUnit(pr.page, t, { root: true });
      // A parameterised route would answer any address of its shape with this one capture ("/about" as a city page).
      // Until it renders from data it answers the addresses the original is known to have, and 404s for the rest.
      const kp = t.kind === 'next-app' && !flags['open-routes'] ? knownParams(site, pr.r) : null;
      let guard = '';
      if (kp) {
        const key = (n) => (/^[A-Za-z_$][\w$]*$/.test(n) ? n : JSON.stringify(n)), get = (n) => (/^[A-Za-z_$][\w$]*$/.test(n) ? 'p.' + n : `p[${JSON.stringify(n)}]`);
        const shape = `{ ${kp.names.map((n) => `${key(n)}: string`).join('; ')} }`, type = t.ts ? `: { params: ${t.next >= 15 ? `Promise<${shape}>` : shape} }` : '';
        out.fn = out.fn.replace(/^export default function (\w+)\(\) \{\n/, (m, fn) => `export default async function ${fn}({ params }${type}) {\n  const p = await params;\n  if (!KNOWN.has([${kp.names.map(get).join(', ')}].join("/").toLowerCase())) notFound();\n`);
        const rows = []; for (let i = 0; i < kp.values.length; i += 6) rows.push('  ' + kp.values.slice(i, i + 6).map((v) => JSON.stringify(v)).join(', ') + ',');
        guard = `// The addresses this page was seen with on the original site (${kp.names.map((n) => ':' + n).join('/')}). Any other address of this\n// shape gets a 404 instead of this capture's content. Remove the check once the page renders from data.\nconst KNOWN = new Set([\n${rows.join('\n')}\n]);`;
      }
      const text = emitFile(routeFile, out, pr.rename, {
        first: [...(t.kind === 'next-app' && t.ts ? ['import type { Metadata } from "next";'] : []), ...(kp ? ['import { notFound } from "next/navigation";'] : [])],
        last: t.kind === 'next-pages' ? [] : [`import "${importPath(t, routeFile, t.cssFile)}";`],
        before: [t.kind === 'next-app' ? `export const metadata${t.ts ? ': Metadata' : ''} = { title: ${JSON.stringify(pr.r.title || pr.k.kit.title || '')} };` : '', guard].filter(Boolean).join('\n\n'),
      });
      put(routeFile, text);
      report.routes.push({ template: pr.r.template, url: pr.r.url, file: routeFile, nodes: pr.k.ir.stats.nodes, components: comps, kit: pr.r.dir, stats: pr.k.ir.stats, lines: out.lines, carousels: pr.cars.map((c) => ({ id: c.id, wired: c.wired, why: c.why, real: c.real, per: c.per, step: c.step, loop: c.loop, autoplay: c.autoplay, arrows: (c.hasNext ? 1 : 0) + (c.hasPrev ? 1 : 0), dots: c.dotsWired || 0 })), states: stateReport(pr.states, pr.plan), known: kp ? kp.values.length : undefined });
    }
    for (const [name, v] of placed) if (v.shared) report.shared.push({ name, file: v.file, routes: v.routes });
    if (stats.fonts) report.notes.push(`${stats.fonts} font stack(s) name a family that only other routes load. All routes share one stylesheet, so the name was taken out there and those pages show the same fallback font the original did.`);
    // plain classes go into a layer of their own, so that rules of the app can be taken back with revert-layer (below)
    const siteCss = [...faces].join('\n') + '\n' + [...frames].join('\n') + '\n' + (css ? `@layer pilot {\n${scopedPreflight(shared.PREFLIGHT, '.site-root')}\n${css.text()}}\n` : '');
    report.notes.push(...host.notes);
    report.clash = hostClash(t);
    const twMajor = parseInt(String((t.profile.frontend.styling && t.profile.frontend.styling.version) || '').replace(/^\D+/, ''), 10) || 4;
    report.undone = !t.tw || twMajor >= 4;
    // A generated page is a whole page. What the app's root layout wraps around its children (a padded <main>, a
    // centred container) would squeeze it, so those wrappers give up their box on a generated page.
    const unwrap = '/* A generated page is a whole page: the wrappers the app\'s layout puts around it must not pad or squeeze it. */\nbody:has(.site-root){margin:0}\nbody :has(.site-root){display:contents}\n\n';
    put(t.cssFile, (host.head ? host.head + '\n\n' : '') + unwrap + (report.undone ? undoClash(report.clash) : '') + '/* Fonts and keyframes used by the pages below. */\n' + siteCss.trim() + '\n');
    if (t.kind === 'next-pages') report.notes.push(`Global CSS can only be imported in pages/_app: add \`import "${importPath(t, path.join(t.routesDir, '_app.' + t.ext), t.cssFile)}";\` there.`);
    if (t.kind === 'react') { const rf = path.join(t.routesDir, 'routes.' + t.ext); put(rf, report.routes.map((r) => `import ${path.basename(r.file, '.' + t.ext)} from "./${path.basename(r.file, '.' + t.ext)}";`).join('\n') + `\n\nexport const routes = [\n${report.routes.map((r) => `  { path: ${JSON.stringify(r.template)}, element: <${path.basename(r.file, '.' + t.ext)} /> },`).join('\n')}\n];\n`); report.notes.push(`Routes are listed in ${path.relative(t.root, rf)}; mount them in the app's router.`); }
    if (stats.dropped) report.notes.push(`${stats.dropped} state/variant declaration(s) could not be written as a class (unsafe characters) and were left out; see design/states.css in the kits.`);
    const layout = read(path.join(t.routesDir, 'layout.' + t.ext));
    if (t.kind === 'next-app' && /<main[\s>]/.test(layout) && report.routes.some((r) => /<main[\s>]/.test(files.get(r.file) + r.components.map((c) => files.get(c.file) || '').join('')))) report.notes.push(`${path.relative(t.root, path.join(t.routesDir, 'layout.' + t.ext))} wraps every page in <main>, and the scaffolded pages bring their own <main>: render {children} directly there, or the landmark is nested twice.`);
  }

  // ---- write, never clobbering what somebody else wrote ----------------------------------------------------------
  // which files a scaffold wrote (and their hashes) is remembered with the target, so a later run can update its own files
  const manFile = t.kind === 'static' ? path.join(outRoot, '.scaffold.json') : path.join(pilotDir(t.root).dir, 'scaffold.json');
  const man = safeJson(read(manFile), {}) || {}, conflicts = [], written = [], same = [];
  // other pages of an earlier scaffold are still here: keep what they need in the shared stylesheet
  const cssOut = t.kind === 'static' ? path.join(outRoot, 'site.css') : t.cssFile;
  if (files.has(cssOut) && fs.existsSync(cssOut) && Object.keys(man).some((k) => !files.has(path.join(outRoot, k)) && fs.existsSync(path.join(outRoot, k)))) files.set(cssOut, files.get(cssOut) + carryOver(read(cssOut), files.get(cssOut)));
  for (const [file, text] of files) {
    const prev = fs.existsSync(file) ? read(file) : null, key = posix(path.relative(outRoot, file));
    if (prev === text) { same.push(key); man[key] = sha(text, 12); continue; }
    if (prev !== null && man[key] !== sha(prev, 12) && !flags.force) { conflicts.push(key); continue; }
    if (!flags['dry-run']) { ensureDir(path.dirname(file)); fs.writeFileSync(file, text); man[key] = sha(text, 12); }
    written.push(key);
  }
  let stale = Object.keys(man).filter((k) => ![...files.keys()].some((f) => posix(path.relative(outRoot, f)) === k) && fs.existsSync(path.join(outRoot, k)));
  // A component of a route written now that this run no longer produces (its name changed with the page) is an orphan:
  // it is removed when nobody has edited it since it was generated. Files of other routes, and edited ones, are kept.
  const orphans = stale.filter((k) => { const f = path.join(outRoot, k); return ownDirs.some((d) => f.startsWith(d)) && sha(read(f), 12) === man[k]; });
  if (orphans.length && !flags['dry-run']) for (const k of orphans) { try { fs.unlinkSync(path.join(outRoot, k)); const d = path.dirname(path.join(outRoot, k)); if (!fs.readdirSync(d).length) fs.rmdirSync(d); delete man[k]; } catch {} }
  stale = stale.filter((k) => !orphans.includes(k));
  let copied = 0;
  if (!flags['dry-run']) {
    for (const c of book.copies) { if (!fs.existsSync(c.to) || fs.statSync(c.to).size !== fs.statSync(c.from).size) { ensureDir(path.dirname(c.to)); fs.copyFileSync(c.from, c.to); copied++; } }
    ensureDir(path.dirname(manFile)); fs.writeFileSync(manFile, JSON.stringify(man, null, 1));
    ensureDir(path.join(src, 'scaffold'));
  }
  const rel = (f) => posix(path.relative(outRoot, f));
  const plan = { version: 1, at: new Date().toISOString(), target: t.kind, into: outRoot, styling: t.kind === 'static' || !t.tw ? 'css' : 'tailwind', routes: report.routes.map((r) => ({ ...r, file: rel(r.file), kit: posix(path.relative(src, r.kit)) || '.', components: r.components.map((c) => ({ ...c, file: rel(c.file) })) })),
    shared: report.shared.map((s) => ({ ...s, file: rel(s.file) })), assets: book.copies.length, conflicts, uncapturedLinks: [...uncaptured.entries()].sort((a, b) => b[1] - a[1]).map(([p2, n]) => ({ path: p2, links: n })), notes: [...report.notes, ...(report.clash || []).map((c) => `\`${c.file}\` styles bare ${c.tags.map((x) => '`' + x + '`').join(', ')} elements (${c.props.join(', ')}). ${report.undone ? 'Those rules would reach into every generated page; the generated stylesheet takes them back there with `revert-layer`.' : 'Those rules reach into every generated page: remove them or scope them to the app\'s own pages.'}`)].map((x) => x) };
  if (!flags['dry-run']) { fs.writeFileSync(path.join(src, 'scaffold', 'plan.json'), JSON.stringify(plan, null, 1)); writePlanMd(src, plan, site, t); }
  const L = [`scaffold ${flags['dry-run'] ? '(dry run) ' : ''}${routes.length} route${routes.length === 1 ? '' : 's'} → ${outRoot}`,
    `target   ${t.kind === 'static' ? 'static HTML + CSS' : `${p.frontend.framework}${p.frontend.router ? ' ' + p.frontend.router : ''} · ${t.tw ? 'Tailwind classes' : 'plain CSS classes'} · ${t.ts ? 'TypeScript' : 'JavaScript'}`}`,
    flags['dry-run'] ? `would write ${written.length} file${written.length === 1 ? '' : 's'}${same.length ? ` (${same.length} unchanged)` : ''} · ${book.copies.length} assets. Nothing was written.`
      : `wrote    ${written.length} file${written.length === 1 ? '' : 's'}${same.length ? ` (${same.length} unchanged)` : ''} · ${book.copies.length} assets (${copied} copied)`];
  for (const r of plan.routes.slice(0, 40)) L.push(`  ${r.template.padEnd(26)} ${r.file}  (${r.nodes} elements → ${r.components.length} component${r.components.length === 1 ? '' : 's'})`);
  // things to settle before trusting the output
  const scrubbed = new Set();
  for (const d of new Set([src, ...plan.routes.map((r) => path.resolve(src, r.kit))])) { for (const v of Object.values(safeJson(read(path.join(d, 'scrub-map.json')), {}) || {})) if (v) scrubbed.add(String(v)); for (const v of (safeJson(read(path.join(d, 'scrubbed.json')), {}) || {}).values || []) scrubbed.add(String(v)); }
  const mineKeys = new Set(), lowRoutes = [];
  for (const r of plan.routes) {
    const kd = path.resolve(src, r.kit), k = safeJson(read(path.join(kd, 'kit.json'))) || {}, ir = read(path.join(kd, 'scaffold', 'ir.json'));
    if (k.scaffold && k.scaffold.fidelity != null && k.scaffold.fidelity < 0.98) lowRoutes.push(`${r.template} ${(k.scaffold.fidelity * 100).toFixed(1)}%`);
    for (const [v, info] of accountValues(kd)) if (!scrubbed.has(v) && ir.includes(v)) mineKeys.add(info.key);
  }
  if (mineKeys.size) L.push(`ACCOUNT  the signed-in account's own details (${[...mineKeys].slice(0, 6).join(', ')}) ${flags['dry-run'] ? 'would be' : 'are'} written into the pages as fixed text.`,
    `         If these are still the real values, replace them first and scaffold again:  pilot scrub ${ctx.args[0]} --find`,
    '         Either way the signed-in header is fixed markup now: render it from session data and default to signed-out.');
  if (lowRoutes.length) L.push(`LOW      ${lowRoutes.length} route${lowRoutes.length === 1 ? '' : 's'} had a scaffold score under 98% at capture, so the generated page will not match yet: ${lowRoutes.slice(0, 6).join(' · ')}   (see <kit>/scaffold/preview-diff.png)`);
  const sts = plan.routes.flatMap((r) => r.states || []), wired = sts.filter((x) => x.mounted).length, loose = sts.length - wired;
  const will = flags['dry-run'] ? 'would be' : 'are';
  if (wired) L.push(`STATES   ${wired} hidden state${wired === 1 ? '' : 's'} (menus, dropdowns, dialogs, tab panels, panels under fields, field messages) ${will} mounted where ${wired === 1 ? 'it opens' : 'they open'} and wired to ${wired === 1 ? 'its control' : 'their controls'}: they open on click, hover or focus as on the original, and close on Escape or a click elsewhere. Tabs swap their selected look.`);
  if (loose) L.push(`${wired ? '        ' : 'STATES  '} ${loose} hidden state${loose === 1 ? '' : 's'} could not be placed and ${will} written as components that are NOT mounted: ${[...new Set(sts.filter((x) => !x.mounted).map((x) => x.why))].slice(0, 2).join('; ')}.`,
    `         SCAFFOLD.md lists each with its control. \`pilot site verify\` acts on every trigger and fails the route until it opens.`);
  const fields = sts.filter((x) => x.mounted && x.trigger && x.trigger.action === 'invalid').length;
  if (fields) L.push(`FORMS    ${fields} validation message${fields === 1 ? '' : 's'} ${will} shown under the same condition as on the original (field left empty, or given a value of the wrong kind), on leaving the field and on submit. What a form does with VALID data is not generated.`);
  const cars = plan.routes.flatMap((r) => r.carousels || []), carsOn = cars.filter((c) => c.wired);
  if (carsOn.length) L.push(`CAROUSEL ${carsOn.length} carousel${carsOn.length === 1 ? '' : 's'} ${will} wired: ${carsOn.slice(0, 4).map((c) => `${c.real} slides${c.arrows ? `, ${c.arrows} arrow${c.arrows === 1 ? '' : 's'}` : ''}${c.dots ? `, ${c.dots} dots` : ''}${c.loop ? ', loops' : ''}${c.autoplay ? `, plays every ${c.autoplay}ms` : ''}`).join(' · ')}.`);
  if (cars.length > carsOn.length) L.push(`${carsOn.length ? '        ' : 'CAROUSEL'} ${cars.length - carsOn.length} carousel${cars.length - carsOn.length === 1 ? '' : 's'} not wired: ${[...new Set(cars.filter((c) => !c.wired).map((c) => c.why))].join('; ')}.`);
  const guarded = plan.routes.filter((r) => r.known);
  if (guarded.length) L.push(`ROUTES   ${guarded.length} parameterised route${guarded.length === 1 ? '' : 's'} (${guarded.slice(0, 3).map((r) => r.template).join(', ')}${guarded.length > 3 ? ', …' : ''}) ${flags['dry-run'] ? 'would answer' : guarded.length === 1 ? 'answers' : 'answer'} only the addresses seen on the original (${guarded.reduce((n, r) => n + r.known, 0)} in all) and 404 for others,`,
    '         so an unrelated address of the same shape never shows this capture. Each page holds its list (KNOWN); --open-routes leaves the check out.');
  if (plan.shared.length) L.push(`shared   ${plan.shared.map((s) => s.name).join(', ').slice(0, 200)}`);
  for (const c of report.clash || []) {
    if (report.undone) L.push(`css      ${c.file} styles bare ${c.tags.slice(0, 8).map((x) => '<' + x + '>').join(' ')} elements (${c.props.slice(0, 5).join(', ')}…). Those rules would reach into every generated page; ${path.relative(outRoot, t.cssFile)} takes them back there (revert-layer), so the app's own pages keep them.`);
    else L.push(`CSS      ${c.file} styles bare ${c.tags.slice(0, 8).map((x) => '<' + x + '>').join(' ')} elements (${c.props.slice(0, 5).join(', ')}…). Those rules reach into every generated page,`,
      `         so each generated ${c.tags.slice(0, 3).join(' / ')} takes those values where it sets none of its own. Remove them or scope them to the app's own pages before judging the generated ones.`);
  }
  if (conflicts.length) L.push(`CONFLICT ${conflicts.length} existing file(s) were NOT overwritten: ${conflicts.slice(0, 6).join(', ')}${conflicts.length > 6 ? ' …' : ''}`, '         They were not written by a scaffold (or were edited since). Re-run with --force to replace them.');
  if (plan.uncapturedLinks.length) L.push(`links    ${plan.uncapturedLinks.length} linked path(s) have no captured page yet: ${plan.uncapturedLinks.slice(0, 6).map((u) => u.path).join('  ')}`);
  if (orphans.length) L.push(`removed  ${orphans.length} generated component${orphans.length === 1 ? '' : 's'} of ${orphans.length === 1 ? 'a page' : 'pages'} written now that ${flags['dry-run'] ? 'would no longer be' : 'are no longer'} produced (unedited): ${orphans.slice(0, 4).join(', ')}${orphans.length > 4 ? ' …' : ''}`);
  if (stale.length && !only) L.push(`stale    ${stale.length} file(s) from an earlier scaffold were not produced this time (other pages, or components that changed name): ${stale.slice(0, 5).join(', ')}${stale.length > 5 ? ' …' : ''}`);
  for (const n of report.notes) L.push('note     ' + n);
  if (!flags['dry-run']) L.push(`plan     ${path.join(src, 'SCAFFOLD.md')}`, `next     pilot site verify ${ctx.args[0]}${t.kind === 'static' ? '' : ' ' + ((p.frontend && p.frontend.devUrl) || 'http://localhost:3000')}`);
  return L.join('\n');
}

function writePlanMd(src, plan, site, t) {
  const L = [`# Scaffold: ${plan.routes.length} route${plan.routes.length === 1 ? '' : 's'} → ${plan.into}`, '',
    `Generated ${plan.at.slice(0, 16).replace('T', ' ')} as ${plan.target === 'static' ? 'static HTML + CSS' : `${plan.target} with ${plan.styling === 'tailwind' ? 'Tailwind classes' : 'plain CSS classes'}`}.`,
    'Every element of every captured page is in this code, with the styles the browser computed for it: nothing was estimated.', '',
    '## What was generated mechanically', '',
    '- **Structure and styles** of every element, including hidden ones (menus, dialogs that sit in the DOM), pseudo-elements and inline SVG.',
    '- **Responsive behaviour** as min-width variants at the site\'s own breakpoints, where the capture sampled them.',
    '- **Hover, focus and active styles**, read from the site\'s rules.',
    '- **Links** between captured routes; **assets and fonts** copied under the public folder.',
    '- **Hidden states** found by `pilot explore` (menus, dropdowns, dialogs, tab panels): mounted where they open and wired to their control.',
    '- **Repeated items** (cards, rows, list items) as one template mapped over a data array.', '',
    '## What is still yours to do', '',
    '1. **Data**: the arrays at the top of each component hold the captured values. Move them behind the API (shapes are in each kit\'s `api/API.md`) and replace captured personal data with invented values.',
    '2. **Behaviour**: links work, and the hidden states listed as *wired* below open from their control (click or hover) and close on Escape or a click elsewhere, through the small `Shown` component (static output: `states.js`). Everything else a control does is still to wire: forms, search, carousels, anything that asks the server. Each kit\'s `structure/interactions.json` lists the controls.',
    '3. **House style**: merge near-identical components, move inline `<svg>` into the icon system, swap arbitrary colours for theme tokens where they exist, rename the generated components.',
    '4. **Check**: `pilot site verify` after each round. A route is done when pixels, layout and accessibility all pass.', '',
    '## Routes', '', '| route | file | elements | components | kit |', '|---|---|---|---|---|',
    ...plan.routes.map((r) => `| \`${r.template}\` | \`${r.file}\` | ${r.nodes} | ${r.components.length} | \`${r.kit}\` |`), ''];
  for (const r of plan.routes) {
    if (!r.components.length && !(r.states || []).length && !(r.carousels || []).length) continue;
    L.push(`### \`${r.template}\``, '', ...r.components.filter((c) => !c.state).map((c) => `- \`${c.name}\` → \`${c.file}\`${c.shared ? ' (shared)' : ''}${c.section ? ` · kit section \`sections/${c.section}/\`` : ''} · ${c.lines} lines`), '');
    const how = (tr) => (tr.sim || tr.variant ? `shown after ${tr.name}` : `${tr.action === 'hover' ? 'hover over' : tr.action === 'focus' ? 'focus' : tr.action === 'type' ? `type "${tr.text || ''}" into` : tr.action === 'invalid' ? (tr.when === 'empty' ? 'leave empty:' : `wrong value ("${tr.sample}") in`) : 'click'} ${tr.role} "${tr.name}" (\`${tr.selector}\`)`);
    const sts = r.components.filter((c) => c.state), on = sts.filter((c) => c.state.mounted), off = sts.filter((c) => !c.state.mounted);
    if (on.length) L.push('Hidden states, **wired** (open from their control):', '', ...on.map((c) => `- \`${c.name}\` → \`${c.file}\`${c.shared ? ' (shared)' : ''} · state \`${c.state.id}\` · ${how(c.state.trigger)}${c.state.dialog ? ` · dialog "${c.state.dialog}"` : ''} · kit \`${c.state.kit}\``), '');
    if (off.length) L.push('Hidden states, generated but **not mounted** (render each from its control):', '', ...off.map((c) => `- \`${c.name}\` → \`${c.file}\` · ${how(c.state.trigger)}${c.state.dialog ? ` · dialog "${c.state.dialog}"` : ''} · kit \`${c.state.kit}\`${c.state.why ? ` · not placed: ${c.state.why}` : ''}`), '');
    for (const c of r.carousels || []) L.push(`- carousel \`${c.id}\`: ${c.real} slides, ${c.per} in view, ${c.step}px a step${c.loop ? ', loops' : ''}${c.autoplay ? `, plays every ${c.autoplay}ms` : ''} · ${c.wired ? `wired (${c.arrows} arrow${c.arrows === 1 ? '' : 's'}, ${c.dots} dots) through \`data-carousel\` attributes` : `NOT wired: ${c.why}`}`);
    if (!r.components.length) for (const x of r.states || []) L.push(`- state \`${x.name}\`: ${x.mounted ? `wired as \`${x.id}\`` : `not mounted (${x.why})`} · ${how(x.trigger || {})}`);
    if (r.known) L.push(`- answers ${r.known} address${r.known === 1 ? '' : 'es'} seen on the original and 404s for any other of this shape (the \`KNOWN\` list in the page file).`, '');
    const s = r.stats || {};
    const bits = [s.hidden && `${s.hidden} elements are hidden at the captured width (present in the code with \`hidden\`)`, s.goneAtSomeWidth && `${s.goneAtSomeWidth} elements are removed by the site's scripts at another width (hidden there)`, s.stateRulesSkipped && `${s.stateRulesSkipped} state selectors were too complex to translate (see \`design/states.css\`)`, s.frames && `${s.frames} embedded frame(s) without a URL were left empty`, s.modals && `${s.modals} modal dialog(s): the backdrop is not reproduced`, s.foreign && `${s.foreign} <foreignObject> block(s) inside SVG were left out`].filter(Boolean);
    if (bits.length) L.push(...bits.map((b) => '- ' + b), '');
  }
  if (plan.shared.length) L.push('## Shared components', '', ...plan.shared.map((s) => `- \`${s.name}\` (\`${s.file}\`) used by ${s.routes.map((x) => '`' + x + '`').join(', ')}`), '');
  if (plan.conflicts.length) L.push('## Not written (existing files)', '', ...plan.conflicts.map((c) => `- \`${c}\``), '', 'Re-run `pilot scaffold … --force` to replace them.', '');
  if (plan.uncapturedLinks.length) L.push('## Links to pages that were not captured', '', ...plan.uncapturedLinks.slice(0, 60).map((u) => `- \`${u.path}\` (${u.links} link${u.links === 1 ? '' : 's'})`), '', 'Capture them with `pilot site add SITE URL`, or leave them if they are out of scope.', '');
  if (plan.notes.length) L.push('## Notes', '', ...plan.notes.map((n) => '- ' + n), '');
  void site; void t; void slugify;
  fs.writeFileSync(path.join(src, 'SCAFFOLD.md'), L.join('\n'));
}

export const commands = { scaffold };
