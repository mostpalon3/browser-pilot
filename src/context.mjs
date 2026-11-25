// Saved context: what pilot already knows about a project, kept on disk so that a new session does not start from
// nothing and does not spend tokens finding out again. Two parts:
//   - what is on disk anyway (kits, site captures, their verify results, flows, simulation records) is READ when the
//     briefing is asked for, never copied, so it cannot go stale: delete a kit and it is gone from the briefing;
//   - what is nowhere else is SAVED in <project>/.pilot/context/context.json: notes, the controls pilot has acted on per
//     page (so a later session can act on them without taking a snapshot first), and a short log of what was done.
// Nothing typed into a page is ever saved, and addresses are saved without their query string.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, ensureDir, safeJson } from './util.mjs';
import { resolveProject } from './target.mjs';
import { pathTemplate } from './net.mjs';

const VERSION = 1, MAX_NOTES = 200, MAX_LOG = 60, MAX_PAGES = 300, MAX_CONTROLS = 40;
const REGISTRY = path.join(HOME, 'contexts.json');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const json = (f) => safeJson(read(f) || '', null);
const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const subdirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const pct = (v) => (typeof v === 'number' ? (v * 100).toFixed(v >= 0.9995 ? 0 : 1) + '%' : '?');

/** "12 min ago", "3 h ago", "2 d ago"; older than a week also gets its date, so staleness is plain. */
export function ago(iso, now = Date.now()) {
  const t = Date.parse(iso || ''); if (!t) return 'at an unknown time';
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 36) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  return d <= 7 ? `${d} d ago` : `${d} d ago (${new Date(t).toISOString().slice(0, 10)})`;
}

// ---------------------------------------------------------------- where it lives
const roots = new Map();   // cwd -> { root, t }: finding the project profiles it, which is too slow to repeat on every click
function projectRoot(cwd) {
  const hit = roots.get(cwd);
  if (hit && Date.now() - hit.t < 120000) return hit.root;
  const p = resolveProject(cwd), root = p ? p.root : null;
  roots.set(cwd, { root, t: Date.now() });
  return root;
}
/** Inside a project: <project>/.pilot/context (ignored by git like every capture). Elsewhere: one store in pilot's home. */
export function where(cwd) {
  const root = projectRoot(cwd);
  const dir = root ? path.join(root, '.pilot', 'context') : path.join(HOME, 'context');
  return { root, base: root || cwd, dir, file: path.join(dir, 'context.json'), off: root ? path.join(root, '.pilot', 'context-off') : path.join(HOME, 'context-off') };
}
export const saving = (cwd) => !process.env.BROWSER_PILOT_NO_CONTEXT && !fs.existsSync(where(cwd).off);

const empty = () => ({ version: VERSION, created: new Date().toISOString(), next: 1, notes: [], pages: {}, log: [] });
export function load(cwd) {
  const d = json(where(cwd).file);
  return d && d.version === VERSION ? { ...empty(), ...d } : empty();
}
function save(cwd, data) {
  const w = where(cwd);
  if (w.root) {                                           // .pilot ignores itself in git; make sure that holds before anything is written into it
    const pd = ensureDir(path.join(w.root, '.pilot')), gi = path.join(pd, '.gitignore');
    if (!fs.existsSync(gi)) { try { fs.writeFileSync(gi, '# Browser Pilot captures can contain data from signed-in sessions. Never commit them.\n*\n'); } catch {} }
  }
  ensureDir(w.dir);
  const tmp = w.file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, w.file);
  const reg = json(REGISTRY) || {};
  reg[w.dir] = new Date().toISOString();
  try { fs.writeFileSync(REGISTRY, JSON.stringify(reg, null, 1), { mode: 0o600 }); } catch {}
}
/** Read, change, write. Synchronous on purpose: two commands running at once cannot interleave inside it. */
function mutate(cwd, fn) {
  if (!saving(cwd)) return false;
  try { const d = load(cwd); fn(d); save(cwd, d); return true; } catch { return false; }
}

// ---------------------------------------------------------------- what gets saved
const noQuery = (u) => String(u).replace(/([?#]).*$/, '');
/** A page is remembered by origin and path shape (/orders/123 and /orders/456 are one page), never with its query. */
export function pageKey(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? { origin: u.origin, path: pathTemplate(u.pathname) || '/' } : null; } catch { return null; }
}
function pageOf(d, url, create) {
  const k = pageKey(url); if (!k) return null;
  if (!d.pages[k.origin]) { if (!create) return null; d.pages[k.origin] = {}; }
  if (!d.pages[k.origin][k.path]) { if (!create) return null; d.pages[k.origin][k.path] = { t: null, title: '', controls: [] }; }
  return d.pages[k.origin][k.path];
}
function trimPages(d) {
  const all = []; for (const o of Object.keys(d.pages)) for (const p of Object.keys(d.pages[o])) all.push([o, p, d.pages[o][p].t || '']);
  if (all.length <= MAX_PAGES) return;
  all.sort((a, b) => a[2].localeCompare(b[2]));
  for (const [o, p] of all.slice(0, all.length - MAX_PAGES)) { delete d.pages[o][p]; if (!Object.keys(d.pages[o]).length) delete d.pages[o]; }
}
/**
 * Pilot acted on a control and the page offered a locator for it that does not depend on a snapshot (an id, a name,
 * a test id, its label). Remember the control, so a later session can act on it directly. What was typed is not kept.
 */
export function learned(cwd, url, title, { act, role, name, loc }) {
  if (!loc) return false;
  return mutate(cwd, (d) => {
    const p = pageOf(d, url, true); if (!p) return;
    p.t = new Date().toISOString(); if (title) p.title = String(title).slice(0, 80);
    const c = p.controls.find((x) => x.loc === loc && x.act === act);
    if (c) { c.n++; c.t = p.t; c.name = String(name || '').slice(0, 60); }
    else p.controls.push({ act, role: String(role || '').slice(0, 24), name: String(name || '').slice(0, 60), loc: String(loc).slice(0, 160), n: 1, t: p.t });
    if (p.controls.length > MAX_CONTROLS) { p.controls.sort((a, b) => b.t.localeCompare(a.t)); p.controls.length = MAX_CONTROLS; }
    trimPages(d);
  });
}
/** A locator that was remembered no longer finds its control: forget it rather than hand it out again. */
export function unlearn(cwd, url, loc) {
  return mutate(cwd, (d) => {
    const p = pageOf(d, url, false), k = pageKey(url); if (!p) return;
    p.controls = p.controls.filter((c) => c.loc !== loc);
    if (!p.controls.length) { delete d.pages[k.origin][k.path]; if (!Object.keys(d.pages[k.origin]).length) delete d.pages[k.origin]; }   // a page is kept for its controls only
  });
}
export function note(cwd, text, about) {
  let n = 0;
  const ok = mutate(cwd, (d) => { n = d.next++; d.notes.push({ n, t: new Date().toISOString(), text: String(text).slice(0, 600), ...(about ? { about: noQuery(String(about)).slice(0, 160) } : {}) }); if (d.notes.length > MAX_NOTES) d.notes.shift(); });
  return ok ? n : 0;
}
export function forget(cwd, which) {
  let gone = 0;
  mutate(cwd, (d) => { const before = d.notes.length; d.notes = which === 'all' ? [] : d.notes.filter((x) => x.n !== Number(which)); gone = before - d.notes.length; });
  return gone;
}
/** One line per command that produced or checked something, so the next session can see where the last one stopped. */
const LOGGED = new Set(['clone', 'site', 'scaffold', 'verify', 'contract', 'crawl', 'explore', 'record', 'scrub', 'map']);
const LOGGED_SIM = new Set(['on', 'off', 'rule', 'state', 'variants', 'save']);
export function logged(cwd, name, argv, out, error) {
  if (!LOGGED.has(name) && !(name === 'sim' && LOGGED_SIM.has(argv[0]))) return false;
  if (name === 'record' && argv[0] !== 'stop') return false;
  const w = where(cwd), rel = (s) => String(s).split(w.base + path.sep).join('');
  const lines = String(error ? 'error: ' + error : out || '').split('\n').map((l) => l.trim()).filter(Boolean);
  let best = lines[0] || '';                               // the line that says how it ended, by how much it says
  for (const key of ['error', 'result', 'coverage', 'routes', 'reused', 'kit', 'wrote', 'written', 'contract', 'states', 'files']) { const l = lines.find((x) => x.toLowerCase().startsWith(key)); if (l) { best = l; break; } }
  const cmd = [name, ...argv.map((a) => (/^https?:/.test(a) ? noQuery(a) : a))].join(' ');
  return mutate(cwd, (d) => { d.log.push({ t: new Date().toISOString(), cmd: rel(cmd).slice(0, 200), out: rel(best).replace(/\s+/g, ' ').slice(0, 160) }); if (d.log.length > MAX_LOG) d.log.splice(0, d.log.length - MAX_LOG); });
}

// ---------------------------------------------------------------- what is on disk anyway
function kitAt(dir) {
  const k = json(path.join(dir, 'kit.json')); if (!k || k.site) return null;
  const v = json(path.join(dir, 'verify', 'report.json'));
  const diffs = v && v.layout ? ['missing', 'extra', 'lost', 'drift', 'differences'].reduce((n, f) => n + (Array.isArray(v.layout[f]) ? v.layout[f].length : 0), 0) : 0;
  return {
    dir, url: k.url || '', title: k.title || '', captured: k.captured || '', component: k.component && k.component !== 'false' ? k.component : null,
    mirror: k.fidelity ? k.fidelity.strict : null, scaffold: k.scaffold ? k.scaffold.fidelity : null, endpoints: k.api ? k.api.endpoints : 0, simulated: !!k.simulated,
    states: subdirs(path.join(dir, 'states')).length, port: fs.existsSync(path.join(dir, 'PORT.md')),
    verify: v ? { at: v.at, url: noQuery(v.url || ''), pixels: v.pixels ? v.pixels.strict : null, diffs } : null,
  };
}
function siteAt(dir) {
  const s = json(path.join(dir, 'site.json')); if (!s) return null;
  const c = json(path.join(dir, 'coverage.json'));
  return {
    dir, url: s.origin || s.url || '', captured: s.captured || '', routes: (s.routes || []).map((r) => ({ template: r.template, kit: r.kit, mirror: r.mirror, scaffold: r.scaffold, endpoints: r.endpoints || 0, states: r.states || 0, found: r.found })),
    more: (s.notVisited || []).length, scaffolded: fs.existsSync(path.join(dir, 'SCAFFOLD.md')),
    coverage: c ? { at: c.at, routes: (c.routes || []).map((r) => ({ template: r.template, pass: !!r.pass, pixels: r.pixels })) } : null,
  };
}
/** Everything pilot captured for this project, newest first. Reads small JSON files only. */
export function scan(cwd) {
  const w = where(cwd), bases = w.root ? [path.join(w.root, '.pilot')] : [cwd];
  const newest = (a, b) => String(b.captured || b.t || '').localeCompare(String(a.captured || a.t || ''));
  const kits = [], sites = [], flows = [], sims = [];
  for (const b of bases) {
    for (const d of subdirs(path.join(b, 'clones'))) { const k = kitAt(d); if (k) kits.push(k); else { const s = siteAt(d); if (s) sites.push(s); } }
    for (const d of subdirs(path.join(b, 'sites'))) { const s = siteAt(d); if (s) sites.push(s); }
    for (const d of subdirs(path.join(b, 'sim'))) { const log = json(path.join(d, 'log.json')), rules = json(path.join(d, 'rules.json')); if (log || rules) sims.push({ dir: d, t: (() => { try { return fs.statSync(d).mtime.toISOString(); } catch { return ''; } })(), answers: Array.isArray(log) ? log.length : 0, rules: Array.isArray(rules) ? rules.length : 0 }); }
  }
  for (const b of [...new Set([cwd, w.base, ...bases])]) for (const d of subdirs(path.join(b, 'flows'))) { const f = json(path.join(d, 'flow.json')); if (f && !flows.some((x) => x.dir === d)) flows.push({ dir: d, t: f.started || f.at || (() => { try { return fs.statSync(d).mtime.toISOString(); } catch { return ''; } })(), steps: Array.isArray(f.steps) ? f.steps.length : 0, url: noQuery(f.url || f.start || '') }); }
  return { kits: kits.sort(newest), sites: sites.sort(newest), flows: flows.sort(newest), sims: sims.sort(newest) };
}
/** The newest whole-page kit of exactly this address (query included, fragment not), for `pilot clone --reuse`. */
export function kitOf(cwd, url) {
  const strip = (u) => String(u).replace(/#.*$/, '');
  const all = scan(cwd), kits = [...all.kits];
  for (const s of all.sites) for (const r of s.routes) { const k = kitAt(path.join(s.dir, r.kit)); if (k) kits.push(k); }
  return kits.filter((k) => !k.component && strip(k.url) === strip(url)).sort((a, b) => String(b.captured).localeCompare(String(a.captured)))[0] || null;
}

// ---------------------------------------------------------------- the briefing
/**
 * What a new session needs to know before it does anything, in as few lines as say it: what was captured and where,
 * what state the rebuild is in, what was noted, what was done last. Details stay in the files it points at.
 */
export function brief(cwd, { all = false } = {}) {
  const w = where(cwd), d = load(cwd), s = scan(cwd), rel = (p) => path.relative(w.base, p) || '.';
  const L = [], cap = (list, n) => (all ? list : list.slice(0, n));
  const pages = []; for (const o of Object.keys(d.pages)) for (const p of Object.keys(d.pages[o])) pages.push({ o, p, ...d.pages[o][p] });
  const known = pages.filter((p) => p.controls.length).sort((a, b) => String(b.t).localeCompare(String(a.t)));
  if (!s.kits.length && !s.sites.length && !s.flows.length && !s.sims.length && !d.notes.length && !known.length && !d.log.length) {
    return `context  nothing saved yet for ${w.root || 'this folder'}.\n         Captures, their check results, notes (pilot context note "…") and the controls pilot acts on are kept from now on` + (saving(cwd) ? '.' : ', once saving is switched back on (pilot context on).');
  }
  L.push(`context  ${w.root || w.base}${saving(cwd) ? '' : '   (saving is OFF: pilot context on)'}`);
  for (const x of cap(s.sites, 4)) {
    const c = x.coverage, ok = c ? c.routes.filter((r) => r.pass).length : 0;
    L.push(`site     ${rel(x.dir)}   ${x.url}   captured ${ago(x.captured)} · ${plural(x.routes.length, 'route')}${x.more ? `, ${x.more} more found but not captured` : ''}`);
    L.push(`           ${x.scaffolded ? 'scaffolded (SCAFFOLD.md)' : 'not scaffolded yet'} · ${c ? `checked ${ago(c.at)}: ${ok}/${c.routes.length} routes pass (COVERAGE.md)` : 'not checked against a rebuild yet'}`);
    if (c) { const bad = c.routes.filter((r) => !r.pass); if (bad.length) L.push(`           failing: ${cap(bad, 8).map((r) => `${r.template} ${pct(r.pixels)}`).join(' · ')}${!all && bad.length > 8 ? ` · +${bad.length - 8} more` : ''}`); }
    const low = x.routes.filter((r) => typeof r.scaffold === 'number' && r.scaffold < 0.95);
    if (low.length) L.push(`           low scaffold ceiling: ${cap(low, 6).map((r) => `${r.template} ${pct(r.scaffold)}`).join(' · ')}`);
    L.push(`           read ${rel(path.join(x.dir, 'SITE.md'))} for the route table; each route's kit is under routes/`);
  }
  if (!all && s.sites.length > 4) L.push(`           +${s.sites.length - 4} older site captures (pilot context --all)`);
  if (s.kits.length) {
    L.push(`kits     ${plural(s.kits.length, 'page or component kit')}, newest first`);
    for (const k of cap(s.kits, 6)) {
      let u = k.url; try { const x = new URL(k.url); u = x.pathname + x.search; } catch {}
      const bits = [ago(k.captured), `mirror ${pct(k.mirror)}`];
      if (k.component) bits.push('component ' + k.component);
      if (k.endpoints) bits.push(plural(k.endpoints, 'API endpoint'));
      if (k.states) bits.push(plural(k.states, 'state'));
      if (k.simulated) bits.push('reached by simulation');
      if (k.verify) bits.push(`checked ${ago(k.verify.at)}: ${pct(k.verify.pixels)} pixels, ${plural(k.verify.diffs, 'difference')}`);
      L.push(`  ${rel(k.dir)}   ${u} ${JSON.stringify(k.title.slice(0, 40))}   ${bits.join(' · ')}`);
    }
    if (!all && s.kits.length > 6) L.push(`  +${s.kits.length - 6} older (pilot context --all)`);
    L.push(`  start with a kit's ${s.kits.some((k) => k.port) ? 'PORT.md' : 'BRIEF.md'}; \`pilot clone --reuse\` returns the kit of a page instead of capturing it again`);
  }
  for (const f of cap(s.flows, 3)) L.push(`flow     ${rel(f.dir)}   ${plural(f.steps, 'step')} · ${ago(f.t)}${f.url ? ' · ' + f.url : ''}   (FLOW.md)`);
  for (const x of cap(s.sims, 3)) L.push(`sim      ${rel(x.dir)}   ${plural(x.answers, 'simulated answer')}, ${plural(x.rules, 'rule')} · ${ago(x.t)}   (SIM.md; replay the rules with pilot sim on --rules)`);
  if (known.length) {
    L.push(`pages    ${plural(known.length, 'page')} with controls pilot has acted on before: act on them by their locator, without a snapshot`);
    for (const p of cap(known, 6)) L.push(`  ${p.o}${p.p}   ${plural(p.controls.length, 'control')} · ${ago(p.t)}   (pilot context page ${p.o}${p.p})`);
    if (!all && known.length > 6) L.push(`  +${known.length - 6} more (pilot context --all)`);
  }
  if (d.notes.length) {
    L.push('notes');
    for (const n of cap([...d.notes].reverse(), 20)) L.push(`  ${String(n.n).padStart(2)}  ${n.about ? '[' + n.about + '] ' : ''}${n.text}   (${ago(n.t)})`);
    if (!all && d.notes.length > 20) L.push(`  +${d.notes.length - 20} older (pilot context --all)`);
  }
  if (d.log.length) {
    L.push('recent   what was done last, newest first');
    for (const e of cap([...d.log].reverse(), 6)) L.push(`  ${ago(e.t).padEnd(11)} ${e.cmd}${e.out ? '  →  ' + e.out : ''}`);
  }
  return L.join('\n');
}
/** What is known about one page: its kits, the controls acted on there, the notes about it. */
export function pageBrief(cwd, url) {
  const k = pageKey(url); if (!k) return `Not a web address: ${url}`;
  const w = where(cwd), d = load(cwd), p = pageOf(d, url, false), rel = (x) => path.relative(w.base, x) || '.';
  const all = scan(cwd), kits = [...all.kits];
  for (const s of all.sites) for (const r of s.routes) if (pathTemplate(r.template || '') === k.path) { const x = kitAt(path.join(s.dir, r.kit)); if (x) kits.push(x); }
  const mine = kits.filter((x) => { const q = pageKey(x.url); return q && q.origin === k.origin && q.path === k.path; });
  const notes = d.notes.filter((n) => n.about && (n.about === k.path || n.about === k.origin + k.path || noQuery(url).endsWith(n.about)));
  if (!p && !mine.length && !notes.length) return `page     ${k.origin}${k.path}\n         nothing is saved about this page yet.`;
  const L = [`page     ${k.origin}${k.path}${p && p.title ? '   ' + JSON.stringify(p.title) : ''}${p && p.t ? `   last acted on ${ago(p.t)}` : ''}`];
  for (const x of mine.slice(0, 4)) L.push(`kit      ${rel(x.dir)}   ${ago(x.captured)} · mirror ${pct(x.mirror)}${x.component ? ' · component ' + x.component : ''}${x.verify ? ` · checked ${ago(x.verify.at)}: ${pct(x.verify.pixels)} pixels, ${plural(x.verify.diffs, 'difference')}` : ''}`);
  if (p && p.controls.length) {
    L.push('controls pilot has acted on here. Use the locator directly (no snapshot needed); if one no longer matches, the page changed: pilot snap');
    const wide = Math.min(44, Math.max(...p.controls.map((c) => (c.role + ' ' + JSON.stringify(c.name)).length)));
    for (const c of [...p.controls].sort((a, b) => b.n - a.n)) L.push(`  ${c.act.padEnd(6)} ${(c.role + ' ' + JSON.stringify(c.name)).padEnd(wide)}  ${c.loc}${c.n > 1 ? `   ×${c.n}` : ''}`);
  }
  if (notes.length) { L.push('notes'); for (const n of notes) L.push(`  ${String(n.n).padStart(2)}  ${n.text}   (${ago(n.t)})`); }
  return L.join('\n');
}
/** One line for `pilot open` / `pilot goto`: pilot has been here before. Empty when it has not. */
export function hint(cwd, url) {
  try {
    const d = load(cwd), p = pageOf(d, url, false), k = pageKey(url); if (!k) return '';
    const kit = kitOf(cwd, url), n = p ? p.controls.length : 0;
    const notes = d.notes.filter((x) => x.about && (x.about === k.path || x.about === k.origin + k.path)).length;
    if (!n && !kit && !notes) return '';
    return `\nknown page: ${[n ? plural(n, 'control') + ' acted on before' : '', kit ? `a kit captured ${ago(kit.captured)}` : '', notes ? plural(notes, 'note') : ''].filter(Boolean).join(', ')}  (pilot context page)`;
  } catch { return ''; }
}

// ---------------------------------------------------------------- deleting it
const isStore = (dir) => dir === path.join(HOME, 'context') || /[\\/]\.pilot[\\/]context$/.test(dir);
function counts(dir) {
  const d = json(path.join(dir, 'context.json')) || empty();
  let pages = 0, controls = 0; for (const o of Object.keys(d.pages || {})) for (const p of Object.keys(d.pages[o])) { pages++; controls += (d.pages[o][p].controls || []).length; }
  return { notes: (d.notes || []).length, pages, controls, log: (d.log || []).length };
}
/** Every project pilot has saved context for (kept in pilot's home, so it can be listed and deleted from anywhere). */
export function stores() {
  const reg = json(REGISTRY) || {};
  return Object.keys(reg).filter((dir) => isStore(dir) && fs.existsSync(path.join(dir, 'context.json'))).map((dir) => ({ dir, t: reg[dir], ...counts(dir) }));
}
/** Delete saved context: of this project, or of every project. Captures are files of their own and are not touched. */
export function wipe(cwd, { all = false } = {}) {
  const reg = json(REGISTRY) || {}, targets = all ? [...new Set([...Object.keys(reg), where(cwd).dir])] : [where(cwd).dir], done = [];
  for (const dir of targets) {
    if (!isStore(dir)) continue;                          // only ever a folder that pilot itself made for this
    if (isDir(dir)) { done.push({ dir, ...counts(dir) }); fs.rmSync(dir, { recursive: true, force: true }); }
    delete reg[dir];
  }
  try { if (Object.keys(reg).length) fs.writeFileSync(REGISTRY, JSON.stringify(reg, null, 1), { mode: 0o600 }); else fs.rmSync(REGISTRY, { force: true }); } catch {}
  return done;
}

// ---------------------------------------------------------------- the command
export const commands = {
  async context(ctx) {
    const f = ctx.flags, a = String(ctx.args[0] || '').toLowerCase(), w = where(ctx.cwd);
    if (f.delete || a === 'delete') {
      const done = wipe(ctx.cwd, { all: !!f.all });
      if (!done.length) return f.all ? 'no saved context anywhere: nothing to delete.' : `no saved context for ${w.root || 'this folder'}: nothing to delete.`;
      return done.map((x) => `deleted  ${x.dir}   ${plural(x.notes, 'note')}, ${plural(x.pages, 'page')} with ${plural(x.controls, 'control')}, ${plural(x.log, 'log entry').replace('entrys', 'entries')}`).join('\n')
        + '\nCaptures (kits, site captures, flows, simulation records) are files of their own and were not touched. Delete those folders yourself if they should go too.';
    }
    if (a === 'off') { ensureDir(path.dirname(w.off)); fs.writeFileSync(w.off, 'pilot context off\n'); return `saving is off for ${w.root || 'this folder'}: nothing more is recorded. What was saved is still there (pilot context --delete removes it).`; }
    if (a === 'on') { fs.rmSync(w.off, { force: true }); return process.env.BROWSER_PILOT_NO_CONTEXT ? 'the switch is on, but BROWSER_PILOT_NO_CONTEXT is set in the daemon\'s environment, so nothing is saved until that is unset.' : 'saving is on.'; }
    if (a === 'where') return `${w.file}${fs.existsSync(w.file) ? '' : '   (nothing saved yet)'}\nsaving ${saving(ctx.cwd) ? 'on' : 'OFF'}`;
    if (a === 'note') {
      const text = ctx.args.slice(1).join(' ').trim();
      if (!text) throw new Error('Usage: pilot context note "what a later session should know" [--about /path | URL | KIT]');
      if (!saving(ctx.cwd)) throw new Error('Saving is off for this project (pilot context on).');
      const n = note(ctx.cwd, text, f.about && f.about !== true ? f.about : null);
      return `note ${n} saved${f.about && f.about !== true ? ' about ' + noQuery(String(f.about)) : ''}. Later sessions see it in \`pilot context\`.`;
    }
    if (a === 'forget') {
      const which = ctx.args[1]; if (!which || (which !== 'all' && !/^\d+$/.test(which))) throw new Error('Usage: pilot context forget N | all   (N: the number of a note)');
      const n = forget(ctx.cwd, which);
      return n ? `forgot ${plural(n, 'note')}.` : `there is no note ${which}.`;
    }
    if (a === 'page') {
      let url = ctx.args[1];
      if (!url) { const t = await ctx.target({ passive: true }); url = t.tab.url; }
      return pageBrief(ctx.cwd, /^[a-z]+:\/\//i.test(url) ? url : 'https://' + url);
    }
    if (f.projects) {
      const list = stores();
      return list.length ? list.map((x) => `${x.dir.replace(/[\\/]\.pilot[\\/]context$/, '')}   ${plural(x.notes, 'note')}, ${plural(x.pages, 'page')} with ${plural(x.controls, 'control')} · saved ${ago(x.t)}`).join('\n') + '\n(pilot context in one of these folders shows it; pilot context --delete --all removes them all)' : 'no saved context anywhere yet.';
    }
    if (a && a !== 'show') throw new Error('Usage: pilot context [page [URL] | note "TEXT" [--about X] | forget N | on | off | where] [--all] [--json] [--projects] [--delete [--all]]');
    if (f.json) return { where: w.file, saving: saving(ctx.cwd), ...scan(ctx.cwd), saved: load(ctx.cwd) };
    return brief(ctx.cwd, { all: !!f.all });
  },
};
