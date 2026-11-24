// `pilot scaffold`: turn captured pages (their IR) into real code in the target codebase's own stack: one route file
// per page, one component per section, shared pieces written once, assets and fonts copied, links rewired.
// Also the capture-side half: reading the IR out of a live page and checking that it renders like the original.
import fs from 'node:fs';
import path from 'node:path';
import { shared } from './assets.mjs';
import { settle } from './control.mjs';
import { walk, rewriteUrls, usage, atRules, tailwindFor, CssBook, scopedPreflight, collapse, print, count } from './emit.mjs';
import { resolveProject, profile, pilotDir } from './target.mjs';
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
export async function captureIr(s, { dir, assets, fullImage, info, responsive, component, log, fixedViewport }) {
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
  const start = await s.callMs(120000, 'irStart', component ? { sec: 0 } : {});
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
    const name = `ir-${i}.${extForMime(m[1]) || 'bin'}`;
    fs.writeFileSync(path.join(imgDir, name), m[2] ? Buffer.from(data.slice(m[0].length), 'base64') : Buffer.from(decodeURIComponent(data.slice(m[0].length))));
    files.inline[i] = 'kit:mirror/assets/img/' + name;
  });
  ir.shots.forEach((sh, i) => {
    const c = fullImage ? png.crop(fullImage, ...sh.box) : null;
    if (!c) { files.shots[i] = ''; return; }
    fs.writeFileSync(path.join(imgDir, `ir-canvas-${i}.png`), png.encode(c));
    files.shots[i] = `kit:mirror/assets/img/ir-canvas-${i}.png`;
  });
  delete ir.inline; delete ir.shots;
  const text = JSON.stringify(ir).replace(/%%IRI:(\d+)%%/g, (m, i) => files.inline[+i] || '').replace(/%%IRS:(\d+)%%/g, (m, i) => files.shots[+i] || '');
  fs.writeFileSync(path.join(ensureDir(path.join(dir, 'scaffold')), 'ir.json'), text);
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
  return { dir: kitDir, kit, ir, assets: kitAssets(kitDir) };
}

// ---- shared pieces ------------------------------------------------------------------------------------------------
const NOISE = /^(section|block|fixed|div|region|article|component)-/;
export const pascal = (s) => String(s).replace(/^\d+-/, '').replace(NOISE, '').split(/[^A-Za-z0-9]+/).filter(Boolean).slice(0, 5).map((w) => w[0].toUpperCase() + w.slice(1)).join('').replace(/^\d+/, '') || 'Section';
const camelName = (s) => s[0].toLowerCase() + s.slice(1);
const LANDMARK = { nav: 'Nav', header: 'Header', footer: 'Footer', form: 'Form', ul: 'List', ol: 'List', table: 'Table', aside: 'Aside', section: 'Section', article: 'Article', dialog: 'Dialog', main: 'Main', menu: 'Menu', fieldset: 'Fields' };
function labelOf(node) {
  const a = node.a || {};
  if (a['aria-label'] && /[A-Za-z]{3}/.test(a['aria-label'])) return pascal(a['aria-label']).slice(0, 24);
  let h = null;
  walk(node, (n) => { if (!h && /^h[1-6]$/.test(n.t)) { const t = (n.c || []).filter((c) => typeof c === 'string').join(' ').trim(); if (/[A-Za-z]{3}/.test(t)) h = t; } });
  if (h) return pascal(h.split(/\s+/).slice(0, 3).join(' ')).slice(0, 24);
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

// ---- static HTML + CSS (the self-check preview, and the output when there is no React codebase) ------------------
function htmlFix(tree) {
  walk(tree, (n) => {
    if (n.t === 'select' && n.a && n.a.value !== undefined) { const v = n.a.value; delete n.a.value; walk(n, (o) => { if (o.t === 'option' && (o.a.value === v || ((o.a.value === undefined) && (o.c || []).join('').trim() === v))) o.a.selected = ''; }); }
    if (n.t === 'input' && n.a && n.a.checked === undefined && n.a.value !== undefined && n.a.type === undefined) n.a.type = 'text';
  });
}
function staticPage(k, { book, css, title, lang }) {
  htmlFix(k.ir.tree);
  walk(k.ir.tree, (n) => { if (n.d) n._cls = book.classFor(n); });
  const body = print(k.ir.tree, { jsx: false }, 0).join('\n');
  return `<!doctype html>\n<html lang="${lang || 'en'}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${String(title || '').replace(/</g, '&lt;')}</title>\n${css}\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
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
  const routesDir = f.routesDir ? path.join(root, f.routesDir) : kind === 'next-app' ? path.join(src, 'app') : path.join(src, 'pages');
  const t = { kind, root, fe, src, ts, ext, comps, routesDir, tw: f.styling.kind === 'Tailwind CSS', alias: aliasOf(fe), folder: /one folder per component/.test(f.componentStyle || '') || p.template === 'rl-environment',
    sharedGroup: f.atomsDir ? path.basename(f.atomsDir) : 'shared', publicDir: path.join(fe, f.publicDir ? path.basename(f.publicDir.dir) : 'public'), colors: tokenColors(f), link: kind.startsWith('next') ? { tag: 'Link', line: 'import Link from "next/link";' } : null, profile: p };
  t.routeFile = (template) => {
    const segs = template.split('/').filter(Boolean).map((s) => (s.startsWith(':') ? `[${s.slice(1)}]` : s));
    if (kind === 'next-app') return path.join(routesDir, ...segs, 'page.' + ext);
    if (kind === 'next-pages') return segs.length ? path.join(routesDir, ...segs) + '.' + ext : path.join(routesDir, 'index.' + ext);
    return path.join(routesDir, routeName(template) + 'Page.' + ext);
  };
  t.cssFile = path.join(kind === 'next-app' ? routesDir : src, 'site.css');
  return t;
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
  for (const l of lines) { const m = /^\s*<([A-Z]\w*) \/>$/.exec(l); if (m) deps.add(m[1]); if (t.link && l.includes('<' + t.link.tag + ' ')) link = true; }
  const row = (r) => '  { ' + Object.entries(r).map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ') + ' },';
  const consts = data.map((d) => `const ${d.name} = [\n${d.rows.map(row).join('\n')}\n];\n`).join('\n');
  const fn = `${root ? 'export default' : 'export'} function ${unit.fn || unit.name}() {\n  return (\n${lines.join('\n')}\n  );\n}\n`;
  return { consts, fn, deps: [...deps], link, fragment: !!opts.fragment, lines: lines.length };
}

// ---- the command ------------------------------------------------------------------------------------------------
function importPath(t, fromFile, toFile) {
  const noExt = toFile.replace(/\.(tsx|jsx|ts|js)$/, '').replace(/\/index$/, '');
  if (t.alias && posix(noExt).startsWith(posix(t.alias.dir) + '/')) return t.alias.prefix + posix(path.relative(t.alias.dir, noExt));
  let rel = posix(path.relative(path.dirname(fromFile), noExt));
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}
function listRoutes(src) {
  const site = safeJson(read(path.join(src, 'site.json')));
  if (site && site.routes) return { site, routes: site.routes.filter((r) => r.kit).map((r) => ({ template: r.template, url: r.url, dir: path.join(src, r.kit), title: r.title })) };
  const kit = safeJson(read(path.join(src, 'kit.json')));
  if (!kit) throw new Error(`Neither a site capture (site.json) nor a clone kit (kit.json): ${src}`);
  return { site: null, routes: [{ template: pathTemplate(new URL(kit.url).pathname.replace(/\/+$/, '') || '/'), url: kit.url, dir: src, title: kit.title }] };
}
const tplRegex = (tpl) => new RegExp('^' + tpl.replace(/\/+$/, '').split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/') + '/?$');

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
  let book, outRoot;

  if (t.kind === 'static') {
    outRoot = path.resolve(ctx.cwd, flags.out && flags.out !== true ? flags.out : path.join(src, 'scaffold', 'site'));
    book = new AssetBook(path.join(outRoot, 'assets'), '/assets');
    const css = new CssBook(), faces = new Set(), frames = new Set();
    for (const r of routes) {
      const k = loadKit(r.dir);
      const use = (rel) => book.add(path.join(r.dir, rel));
      localize(k, use, link);
      const at = siteAtRules(r.dir, k.ir.tree, use);
      at.fontFaces.forEach((x) => faces.add(x)); at.keyframes.forEach((x) => frames.add(x));
      const segs = r.template.split('/').filter(Boolean).map((s) => s.replace(/^:/, '_'));
      const file = path.join(outRoot, ...segs, 'index.html');
      put(file, staticPage(k, { book: css, title: r.title, lang: k.ir.page && k.ir.page.lang, css: '<link rel="stylesheet" href="/site.css">' }));
      report.routes.push({ template: r.template, url: r.url, file, nodes: k.ir.stats.nodes, components: [], kit: r.dir, stats: k.ir.stats });
    }
    put(path.join(outRoot, 'site.css'), shared.PREFLIGHT + '\n' + [...faces].join('\n') + '\n' + [...frames].join('\n') + '\n' + css.text());
    if (t.note) report.notes.push(t.note);
  } else {
    outRoot = t.root;
    book = new AssetBook(path.join(t.publicDir, 'assets'), '/assets');
    const css = t.tw ? null : new CssBook(), faces = new Set(), frames = new Set(), names = new Set(), maxNodes = Number(flags['max-nodes']) || 220;
    const T = { colors: t.colors };
    const perRoute = [];
    for (const r of routes) {
      const k = loadKit(r.dir), rn = routeName(r.template);
      const use = (rel) => book.add(path.join(r.dir, rel));
      localize(k, use, link);
      const at = siteAtRules(r.dir, k.ir.tree, use);
      at.fontFaces.forEach((x) => faces.add(x)); at.keyframes.forEach((x) => frames.add(x));
      walk(k.ir.tree, (n) => { if (!n.d) return; if (css) n._cls = css.classFor(n); else { const s = tailwindFor(n, T, stats); n._cls = s.className; n._style = s.style; } });
      if (css) k.ir.tree._cls = ('site-root ' + (k.ir.tree._cls || '')).trim();
      const local = new Set(), units = sectionUnits(k.ir.tree, k.kit, local);
      const page = { name: rn + 'Page', fn: rn + 'Page', node: k.ir.tree, page: true };
      for (const u of [...units, page]) prep(u.node);
      const extra = [];
      for (const u of [...units, page]) extra.push(...splitUnit(u, local, maxNodes));
      // hidden states found by `pilot explore` (menus, dialogs, tab panels): one component each, not mounted anywhere
      const stDir = path.join(r.dir, 'states'), stateUnits = [];
      for (const st of (safeJson(read(path.join(stDir, 'states.json'))) || {}).states || []) {
        const ir = safeJson(read(path.join(stDir, st.name, 'scaffold', 'ir.json')));
        if (!ir || !ir.tree || /(^|\s|>)summary$/.test((st.trigger && st.trigger.selector) || '')) continue;   // a <details> already opens by itself
        const sk = { ir, assets: k.assets };
        localize(sk, (rel) => book.add(path.join(stDir, st.name, rel)) || use(rel), link);
        const at2 = siteAtRules(r.dir, ir.tree, use);
        at2.fontFaces.forEach((x) => faces.add(x)); at2.keyframes.forEach((x) => frames.add(x));
        walk(ir.tree, (n) => { if (!n.d) return; if (css) n._cls = css.classFor(n); else { const s2 = tailwindFor(n, T, stats); n._cls = s2.className; n._style = s2.style; } });
        let name = rn + pascal(st.name);
        for (let i = 2; local.has(name); i++) name = rn + pascal(st.name) + i;
        local.add(name);
        const u = { name, node: ir.tree, state: { trigger: st.trigger, dialog: st.dialog || null, kit: `states/${st.name}/` } };
        prep(u.node);
        stateUnits.push(u, ...splitUnit(u, local, maxNodes));
      }
      perRoute.push({ r, k, rn, units: [...units, ...extra, ...stateUnits], page });
    }
    // identical components on several routes are written once, in the shared group
    const seen = new Map();
    for (const pr of perRoute) {
      const byName = new Map(pr.units.map((u) => [u.name, u]));
      for (const u of pr.units) u.out = printUnit(u, t);
      const full = (u) => u.hash || (u.hash = sha(u.name + '\n' + u.out.consts + u.out.fn + '\n' + u.out.deps.map((d) => (byName.get(d) ? full(byName.get(d)) : d)).join(','), 12));
      for (const u of pr.units) { const e = seen.get(full(u)) || { routes: new Set() }; e.routes.add(pr.rn); seen.set(u.hash, e); }
    }
    const placed = new Map();   // final name → file
    const fileOf = (group, name) => (t.folder ? path.join(t.comps, group, name, name + '.' + t.ext) : path.join(t.comps, group, name + '.' + t.ext));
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
      const text = emitFile(routeFile, out, pr.rename, {
        first: t.kind === 'next-app' && t.ts ? ['import type { Metadata } from "next";'] : [],
        last: t.kind === 'next-pages' ? [] : [`import "${importPath(t, routeFile, t.cssFile)}";`],
        before: t.kind === 'next-app' ? `export const metadata${t.ts ? ': Metadata' : ''} = { title: ${JSON.stringify(pr.r.title || pr.k.kit.title || '')} };` : '',
      });
      put(routeFile, text);
      report.routes.push({ template: pr.r.template, url: pr.r.url, file: routeFile, nodes: pr.k.ir.stats.nodes, components: comps, kit: pr.r.dir, stats: pr.k.ir.stats, lines: out.lines });
    }
    for (const [name, v] of placed) if (v.shared) report.shared.push({ name, file: v.file, routes: v.routes });
    const siteCss = (css ? scopedPreflight(shared.PREFLIGHT, '.site-root') + '\n' : '') + [...faces].join('\n') + '\n' + [...frames].join('\n') + '\n' + (css ? css.text() : '');
    put(t.cssFile, '/* Fonts and keyframes used by the pages below. */\n' + siteCss.trim() + '\n');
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
  for (const [file, text] of files) {
    const prev = fs.existsSync(file) ? read(file) : null, key = posix(path.relative(outRoot, file));
    if (prev === text) { same.push(key); man[key] = sha(text, 12); continue; }
    if (prev !== null && man[key] !== sha(prev, 12) && !flags.force) { conflicts.push(key); continue; }
    if (!flags['dry-run']) { ensureDir(path.dirname(file)); fs.writeFileSync(file, text); man[key] = sha(text, 12); }
    written.push(key);
  }
  const stale = Object.keys(man).filter((k) => ![...files.keys()].some((f) => posix(path.relative(outRoot, f)) === k) && fs.existsSync(path.join(outRoot, k)));
  let copied = 0;
  if (!flags['dry-run']) {
    for (const c of book.copies) { if (!fs.existsSync(c.to) || fs.statSync(c.to).size !== fs.statSync(c.from).size) { ensureDir(path.dirname(c.to)); fs.copyFileSync(c.from, c.to); copied++; } }
    ensureDir(path.dirname(manFile)); fs.writeFileSync(manFile, JSON.stringify(man, null, 1));
    ensureDir(path.join(src, 'scaffold'));
  }
  const rel = (f) => posix(path.relative(outRoot, f));
  const plan = { version: 1, at: new Date().toISOString(), target: t.kind, into: outRoot, styling: t.kind === 'static' || !t.tw ? 'css' : 'tailwind', routes: report.routes.map((r) => ({ ...r, file: rel(r.file), kit: posix(path.relative(src, r.kit)) || '.', components: r.components.map((c) => ({ ...c, file: rel(c.file) })) })),
    shared: report.shared.map((s) => ({ ...s, file: rel(s.file) })), assets: book.copies.length, conflicts, uncapturedLinks: [...uncaptured.entries()].sort((a, b) => b[1] - a[1]).map(([p2, n]) => ({ path: p2, links: n })), notes: report.notes };
  if (!flags['dry-run']) { fs.writeFileSync(path.join(src, 'scaffold', 'plan.json'), JSON.stringify(plan, null, 1)); writePlanMd(src, plan, site, t); }
  const L = [`scaffold ${flags['dry-run'] ? '(dry run) ' : ''}${routes.length} route${routes.length === 1 ? '' : 's'} → ${outRoot}`,
    `target   ${t.kind === 'static' ? 'static HTML + CSS' : `${p.frontend.framework}${p.frontend.router ? ' ' + p.frontend.router : ''} · ${t.tw ? 'Tailwind classes' : 'plain CSS classes'} · ${t.ts ? 'TypeScript' : 'JavaScript'}`}`,
    `wrote    ${written.length} file${written.length === 1 ? '' : 's'}${same.length ? ` (${same.length} unchanged)` : ''} · ${book.copies.length} assets (${copied} copied)`];
  for (const r of plan.routes.slice(0, 40)) L.push(`  ${r.template.padEnd(26)} ${r.file}  (${r.nodes} elements → ${r.components.length} component${r.components.length === 1 ? '' : 's'})`);
  if (plan.shared.length) L.push(`shared   ${plan.shared.map((s) => s.name).join(', ').slice(0, 200)}`);
  if (conflicts.length) L.push(`CONFLICT ${conflicts.length} existing file(s) were NOT overwritten: ${conflicts.slice(0, 6).join(', ')}${conflicts.length > 6 ? ' …' : ''}`, '         They were not written by a scaffold (or were edited since). Re-run with --force to replace them.');
  if (plan.uncapturedLinks.length) L.push(`links    ${plan.uncapturedLinks.length} linked path(s) have no captured page yet: ${plan.uncapturedLinks.slice(0, 6).map((u) => u.path).join('  ')}`);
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
    '- **Repeated items** (cards, rows, list items) as one template mapped over a data array.', '',
    '## What is still yours to do', '',
    '1. **Data**: the arrays at the top of each component hold the captured values. Move them behind the API (shapes are in each kit\'s `api/API.md`) and replace captured personal data with invented values.',
    '2. **Behaviour**: nothing is clickable beyond links. Wire the controls listed in each kit\'s `structure/interactions.json`; hidden states captured with `pilot explore` are in `states/`.',
    '3. **House style**: merge near-identical components, move inline `<svg>` into the icon system, swap arbitrary colours for theme tokens where they exist, rename the generated components.',
    '4. **Check**: `pilot site verify` after each round. A route is done when pixels, layout and accessibility all pass.', '',
    '## Routes', '', '| route | file | elements | components | kit |', '|---|---|---|---|---|',
    ...plan.routes.map((r) => `| \`${r.template}\` | \`${r.file}\` | ${r.nodes} | ${r.components.length} | \`${r.kit}\` |`), ''];
  for (const r of plan.routes) {
    if (!r.components.length) continue;
    L.push(`### \`${r.template}\``, '', ...r.components.filter((c) => !c.state).map((c) => `- \`${c.name}\` → \`${c.file}\`${c.shared ? ' (shared)' : ''}${c.section ? ` · kit section \`sections/${c.section}/\`` : ''} · ${c.lines} lines`), '');
    const sts = r.components.filter((c) => c.state);
    if (sts.length) L.push('Hidden states (generated, **not mounted**: render each from its trigger):', '', ...sts.map((c) => `- \`${c.name}\` → \`${c.file}\` · ${c.state.trigger.sim || c.state.trigger.variant ? `shown after ${c.state.trigger.name}` : `opens from ${c.state.trigger.role} "${c.state.trigger.name}" (\`${c.state.trigger.selector}\`)`}${c.state.dialog ? ` · dialog "${c.state.dialog}"` : ''} · kit \`${c.state.kit}\``), '');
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
