// The `pilot sim` commands: switch the simulation on and off for a tab, add rules, read the log, save what a
// simulated request led to as a state of a kit, capture loading / empty / error variants, and find the fields and
// values that decide what a user is shown.
import fs from 'node:fs';
import path from 'node:path';
import { Sim } from './sim.mjs';
import { saveState, writeStates } from './flow.mjs';
import { navigate, settle, keepAwake } from './control.mjs';
import { gqlOp, pathTemplate } from './net.mjs';
import { TELEMETRY_HOST, TELEMETRY_PATH } from './kitdocs.mjs';
import { pilotDir, outputBase } from './target.mjs';
import { sleep, slugify, safeJson } from './util.mjs';
import { codeValues, gateFields, emptyArrays, clone } from './simlib.mjs';
import { writeWalkthrough, walkDirShown } from './walkthrough.mjs';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 13);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const list = (v) => (v === undefined || v === true ? [] : Array.isArray(v) ? v : [v]).flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean);
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
const IDENTITY = /(^|\/)(me|self|session|sessions|user|users\/me|account|profile|auth|whoami|viewer|current[-_]?user|token|csrf)(\/|$)/i;
const USAGE = `Usage:
  pilot sim on [--from KIT|SITE|FLOW] [--rules FILE] [--reload]     nothing that changes data leaves this tab any more;
                                                                    the tab stays pilot's target until sim off
  pilot sim off [--keep|--restore] [--name NAME]                    back to the live app (storage restored, tab reloaded); the
                                                                    flow that was walked is written as a click-through HTML file
                                                                    to ${walkDirShown()}/ (--no-walkthrough: not written)
  pilot sim walkthrough [NAME] [--out FILE|DIR]                     write that click-through file now (the simulation stays on)
  pilot sim status | log [N] [--all] [--json]                       what was held, how it was answered, what the page read
  pilot sim rule 'POST /api/pay' --set status=succeeded             shape an answer   (--status --body --from-call --echo
  pilot sim rule 'GET /api/me' --set plan=pro                        --set --del --empty --merge --delay --hold --fail --trace --once)
  pilot sim rules | unrule N|all | release [N]
  pilot sim flags [KIT] | values FIELD [KIT]                        fields that gate UI, and the values the code compares them with
  pilot sim state KIT [NAME] | mark                                 save what is on screen now as a state of that kit
  pilot sim variants KIT|SITE [--kinds loading,empty,error]         capture each route's loading / empty / error state`;

function need(ctx, s) {
  if (!s.state.sim) throw new Error('The simulation is off for this tab. Start it with: pilot sim on');
  s.state.sim.touched = Date.now();
  return s.state.sim;
}
const ruleSummary = (r) => {
  const b = [];
  if (r.send) b.push('SENT to the real server');
  if (r.fail) b.push('fails here with a network error');
  if (r.respond) b.push(`answered here: ${r.status || 200}${r.echo ? ', the request body + an id' : r.bodyFrom ? ', ' + r.bodyFrom : r.body !== undefined ? ', the given body' : ', empty body'}`);
  if (r.ops.length) b.push(`${r.respond ? 'then ' : ''}${r.ops.map((o) => (o.op === 'set' ? `${o.path} = ${JSON.stringify(o.value)}` : o.op === 'del' ? `remove ${o.path}` : o.op === 'empty' ? `empty ${o.path || 'every list'}` : 'merge ' + JSON.stringify(o.value).slice(0, 80))).join(', ')}`);
  if (r.trace) b.push('reads of the answer are traced');
  if (r.hold) b.push('held until `pilot sim release`');
  else if (r.delay) b.push(`delayed ${r.delay} ms`);
  if (r.once) b.push('once');
  return b.join(' · ');
};

async function on(ctx) {
  const t = await ctx.target(), s = t.session, f = ctx.flags;
  if (s.state.sim) return 'already on for this tab\n' + s.state.sim.statusText();
  const info = await s.call('info');
  if (!/^https?:/.test(info.url)) throw new Error(`Only http(s) pages can be simulated (this tab is ${info.url.slice(0, 60)})`);
  const sim = new Sim(s, { shim: !f['no-shim'], trace: !f['no-trace'], ws: f.ws === 'pass' ? 'pass' : 'hold', restore: !f['no-restore'], ttlMin: f.ttl !== undefined && f.ttl !== true ? Number(f.ttl) : 60, cwd: ctx.cwd });
  sim.dir = path.resolve(ctx.cwd, f.out && f.out !== true ? f.out : path.join(pilotDir(ctx.cwd).dir, 'sim', `${slugify(new URL(info.url).hostname.replace(/^www\./, ''), 40)}-${stamp()}`));
  // every drive action on this tab becomes a step of a click-through walkthrough of the flow (src/walkthrough.mjs)
  sim.walk = f['no-walkthrough'] ? null : { steps: [], name: f.name && f.name !== true ? String(f.name) : null };
  for (const d of list(f.from)) sim.loadKit(path.resolve(ctx.cwd, d));
  // Captures of this same site that already sit in the project carry the server's real answers: use them unasked.
  if (!list(f.from).length && !f['no-auto']) for (const d of recentCaptures(ctx.cwd, new URL(info.url).origin)) { try { sim.loadKit(d); sim.sources[sim.sources.length - 1].auto = true; } catch {} }
  if (f.rules && f.rules !== true) { const rules = safeJson(read(path.resolve(ctx.cwd, String(f.rules)))); if (!Array.isArray(rules)) throw new Error(`${f.rules} is not a rules file (expected the rules.json that a simulation saves)`); for (const r of rules) sim.addRule(r.match, r.flags || {}); }
  const ext = t.browser.kind === 'extension' ? String((t.browser.info && t.browser.info.ext) || '0') : null;
  if (ext && ext.split('.').map(Number)[0] === 0 && ext.split('.').map(Number)[1] < 2) sim.notes.push(`the Browser Pilot extension in this browser is an older build (${ext}). Reload it once (extensions page → Browser Pilot → reload). Until then one case is not closed: if the pilot daemon is killed at the very moment a request is being held, that request can still go out.`);
  await sim.start();
  // The simulated tab stays pilot's target while the simulation is on: a tab the user opens or switches to must not
  // receive the next click, because there writes are real. `pilot sim off` gives back whatever was pinned before.
  sim.prevPin = ctx.state.pinned ? { ...ctx.state.pinned } : null;
  ctx.state.pinned = { browserId: t.browser.id, tabId: t.tab.id }; ctx.state.lost = null;
  await ctx.bridge.work.pin(t.browser, t.tab.id);
  if (sim.rules.length) await sim._refresh();
  if (f.reload) {
    const loaded = s.waitEvent('Page.loadEventFired', () => true, 30000).catch(() => null);
    await s.send('Page.reload', {}); await loaded; s.ctx = null; await settle(s); await s.call('markVisible').catch(() => {});
  }
  sim.learn(); sim.stateMark = 0;
  const sv = sim.saved;
  return [`simulation ON   tab ${t.tab.id} · ${info.title.slice(0, 50)} · ${info.url.slice(0, 80)}`,
    '  writes   never leave this tab. Each is answered here from the best evidence: the server\'s own earlier answer, a recorded',
    '           sibling resource, the fields a GraphQL operation asks for, the request itself. Every answer names its source.',
    '  reads    go to the server as usual, except ones that carry an id invented here',
    `  covered  ${sim.coverage()}`,
    `  knows    ${sim.known.length} real answers so far${sim.sources.length ? ' (' + sim.sources.map((x) => `${x.calls} from ${path.basename(x.dir)}${x.auto ? ', found in this project' : ''}`).join('; ') + ')' : ''}; it keeps learning from what this tab loads`,
    sim.known.length || f.reload ? '' : '           nothing yet, so a held request can only be answered with a placeholder. `pilot reload` now lets it learn from the requests this page makes itself; `--from KIT` loads a capture.',
    sv ? `  undo     ${Object.keys(sv.l || {}).length + Object.keys(sv.s || {}).length} storage keys and ${sv.cookies.length} cookies remembered: \`pilot sim off\` puts them back and reloads the tab` : '  undo     browser storage is not restored (--no-restore)',
    '  target   this tab stays pilot\'s target while the simulation is on, also when another tab is opened or chosen (other tabs: --tab)',
    sim.walk ? `  steps    every action on this tab is kept with its screen; \`pilot sim off\` writes them as a click-through HTML file to ${walkDirShown()}/` : '  steps    not kept (--no-walkthrough)',
    sim.opts.ttlMin ? `  ends     by itself after ${sim.opts.ttlMin} min without a pilot command; the page then refuses writes until it is reloaded` : '',
    ...sim.notes.map((n) => '  note     ' + n),
    sim.rules.length ? `  rules    ${sim.rules.length} loaded` : '',
    'next     use the page (pilot click / type / press): each action reports what was held and what the page read from the answer',
    '         pilot sim log · pilot sim rule \'POST /path\' --set field=value · pilot sim off'].filter(Boolean).join('\n');
}

/** The newest clone kits / site captures of this origin under the project's .pilot folder (they hold recorded API answers). */
export function recentCaptures(cwd, origin) {
  const base = outputBase(cwd).dir, found = [];
  for (const [root, marker] of [[base.replace(/clones$/, 'sites'), 'site.json'], [base, 'kit.json']]) {
    let names = []; try { names = fs.readdirSync(root); } catch { continue; }
    for (const n of names) {
      const d = path.join(root, n), j = safeJson(read(path.join(d, marker)));
      if (!j) continue;
      let o = j.origin; try { o = o || new URL(j.url).origin; } catch {}
      if (o === origin && (marker === 'site.json' || (j.api && j.api.calls))) { try { found.push({ d, t: fs.statSync(path.join(d, marker)).mtimeMs }); } catch {} }
    }
  }
  return found.sort((a, b) => b.t - a.t).slice(0, 3).map((x) => x.d);
}

async function off(ctx) {
  const t = await ctx.target(), s = t.session, sim = s.state.sim;
  if (!sim) return 'the simulation is already off for this tab';
  const keep = !!ctx.flags.keep, restore = !!ctx.flags.restore, w = sim.log.filter((e) => e.write && /answered here|failed here/.test(e.action)).length;
  if (keep && restore) throw new Error('--keep leaves the simulated screen and its storage as they are; --restore puts storage back. Use one of them.');
  // the walkthrough ends on the screen the flow reached, so it is written before the tab goes back to the live app
  let walk = null;
  if (sim.walk && sim.walk.steps.length && !ctx.flags['no-walkthrough']) walk = await writeWalkthrough(s, sim, { name: ctx.flags.name && ctx.flags.name !== true ? String(ctx.flags.name) : null }).catch((e) => ({ error: e.message }));
  const r = await sim.stop({ keep, restore, reason: keep ? 'the simulation was switched off (--keep)' : '' });
  // give the target back: to the tab pinned before `sim on`, else to the active tab
  const pin = ctx.state.pinned;
  if (pin && pin.browserId === t.browser.id && pin.tabId === t.tab.id) {
    const prev = sim.prevPin && !(sim.prevPin.browserId === pin.browserId && sim.prevPin.tabId === pin.tabId) ? sim.prevPin : null;
    ctx.state.pinned = prev;
    await ctx.bridge.work.pin(t.browser, prev && prev.browserId === t.browser.id ? prev.tabId : null);
    const pb = prev && prev.browserId !== t.browser.id ? ctx.bridge.browsers.get(prev.browserId) : null;
    if (pb && pb.connected) await ctx.bridge.work.pin(pb, prev.tabId);
  }
  if (!keep) await settle(s, { max: 8000 }).catch(() => {});
  const L = [`simulation off. ${w} request${w === 1 ? '' : 's'} that would have changed data ${w === 1 ? 'was' : 'were'} answered in the browser and never sent${sim.counts.frames ? `; ${sim.counts.frames} socket frame(s) held` : ''}${sim.counts.beacons ? `; ${sim.counts.beacons} analytics beacon(s) held` : ''}${sim.counts.sent ? `; ${sim.counts.sent} SENT on purpose` : ''}.`];
  if (keep) L.push('kept     the tab still shows the simulated screen. It refuses to send anything that changes data until it is reloaded; browser storage was left as the page changed it.');
  else { if (r.returned) L.push(`returned the tab had gone to ${r.returned.from}; it was taken back to ${r.returned.to} to put that site's storage back`); const x = r.restored; L.push(`restored ${!x ? 'nothing to restore' : x.error ? 'could not restore storage: ' + x.error : x.skipped ? x.skipped : `${x.storage} storage key${x.storage === 1 ? '' : 's'} and ${x.cookies} cookie${x.cookies === 1 ? '' : 's'} put back`}; the tab was reloaded and shows the live app again`); }
  if (sim.log.length) { sim.save(sim.dir); L.push(`log      ${path.join(sim.dir, 'SIM.md')}`); }
  if (walk) L.push(walkLine(walk));
  return L.join('\n');
}

/** The line that says where a walkthrough went. */
function walkLine(w) {
  if (!w) return 'walkthrough  not written: no action was taken under the simulation';
  if (w.error) return `walkthrough  NOT written: ${w.error}`;
  return `walkthrough  ${w.file}\n             ${w.steps} step${w.steps === 1 ? '' : 's'}, ${w.screens} screens, ${(w.bytes / 1048576).toFixed(1)} MB. Open it in a browser and click the highlighted control to go on. Each screen is this page's own HTML, inlined: keep it private.`;
}

async function logCmd(ctx, s) {
  const sim = need(ctx, s);
  await sim._beat().catch(() => {});
  sim.cursor = sim.log.length;
  const n = Number(ctx.args[1]);
  if (n) { const e = sim.log[n - 1]; if (!e) throw new Error(`No entry #${n} (there are ${sim.log.length})`); return ctx.flags.json ? JSON.stringify(e, null, 1) : sim.line(e, true); }
  if (ctx.flags.json) return JSON.stringify(sim.log, null, 1);
  if (!sim.log.length) return `nothing held yet (${sim.counts.passed} reads passed through${sim.counts.beacons ? `, ${sim.counts.beacons} analytics beacons held` : ''})`;
  const rows = sim.log.slice(ctx.flags.all ? 0 : -15);
  return rows.map((e) => sim.line(e)).join('\n') + (sim.log.length > rows.length ? `\n(${sim.log.length - rows.length} earlier: --all)` : '') + '\nfull request and answer of one entry: pilot sim log N' + (sim.counts.beacons ? `\n${sim.counts.beacons} analytics beacons held (${[...sim.beacons.entries()].slice(0, 4).map(([k, v]) => `${k} ×${v}`).join(', ')})` : '');
}

async function ruleCmd(ctx, s) {
  const sim = need(ctx, s), a = ctx.args[0];
  if (a === 'rules') return sim.rules.length ? sim.rules.map((r) => `#${r.id}  ${r.text}  →  ${ruleSummary(r)}${r.hits ? `   (used ${r.hits}×)` : '   (not used yet)'}\n      ${sim.ruleText(r)}`).join('\n') : 'no rules. Without one, a held request is answered from recorded data (see `pilot sim log`).';
  if (a === 'unrule') {
    const w = ctx.args[1];
    if (!w) throw new Error('Usage: pilot sim unrule N|all');
    const before = sim.rules.length;
    sim.rules = w === 'all' ? [] : sim.rules.filter((r) => String(r.id) !== String(w).replace('#', '') && r.name !== w);
    await sim._refresh();
    return `removed ${before - sim.rules.length} rule${before - sim.rules.length === 1 ? '' : 's'}; ${sim.rules.length} left`;
  }
  if (!ctx.args[1]) throw new Error('Usage: pilot sim rule \'METHOD /path\' [--status N] [--body JSON|@file] [--from-call FILE] [--echo] [--set a.b=value] [--del a.b] [--empty [a.b]] [--merge JSON] [--delay MS] [--hold] [--fail] [--trace] [--once]');
  const r = sim.addRule(ctx.args[1], ctx.flags);
  await sim._refresh();
  const L = [`rule #${r.id}  ${r.text}  →  ${ruleSummary(r)}`];
  if (r.send) L.push('WARNING  matching requests now reach the real server, including ones that change data. Remove it with: pilot sim unrule ' + r.id,
    '         once one has been sent, `pilot sim off` leaves browser storage as it is; if everything sent only reads, end with `pilot sim off --restore`');
  if (r.needsResponse) L.push('         for a read, the server answers and the answer is changed on its way to the page; a request that changes data is still never sent');
  L.push('         takes effect on the next matching request: repeat the action, or `pilot reload` for something the page asks for when it loads');
  return L.join('\n');
}

/** Save what is on screen now (and was not at the last mark) as a state of a kit. */
async function stateCmd(ctx, t) {
  const s = t.session, sim = need(ctx, s);
  if (!ctx.args[1]) throw new Error('Usage: pilot sim state KIT [NAME]     (KIT: the clone kit of this page; its states/ folder gets the new state)');
  const kitDir = path.resolve(ctx.cwd, ctx.args[1]), isKit = fs.existsSync(path.join(kitDir, 'kit.json')), dir = path.join(kitDir, 'states');
  const stop = await keepAwake(s, { screencast: false });
  try {
    await settle(s, { quiet: 350, max: 4000, dom: true });
    const ch = await s.call('changes'), info = await s.call('info');
    if (ch.fresh) return `This is a new page (${pathOf(ch.url)}), not a state of the one before it. Capture it as its own screen: pilot clone   (or: pilot site add SITE --current)`;
    if (!ch.count && !ch.added.length) return 'Nothing visible has changed since the last mark (`pilot sim on`, `pilot sim mark`, or the last saved state).';
    await sleep(300); await sim._beat().catch(() => {});
    const held = sim.log.slice(sim.stateMark || 0).filter((e) => e.action !== 'refused by the server').map((e) => ({ n: e.n, request: `${e.method} ${e.path}`, action: e.action, status: e.status, source: e.source, grade: e.grade, missing: Object.entries(e.reads).filter(([, k]) => k === 'missing').map(([x]) => x).slice(0, 12) }));
    const answered = held.filter((h) => /answered here|answer changed/.test(h.action));
    const name = slugify(ctx.args[2] || 'sim-' + (answered.length ? answered[answered.length - 1].request : 'state'), 48), notes = [];
    const files = await saveState(s, { dir, name, ch, kitDir: isKit ? kitDir : null, info, notes });
    writeStates(dir, { url: ch.navigated ? (safeJson(read(path.join(kitDir, 'kit.json'))) || {}).url || info.url : info.url, origin: 'sim', replace: false, notes,
      states: [{ name, url: ch.navigated ? ch.url : undefined, trigger: { role: 'simulated', name: answered.length ? answered.map((h) => `${h.request} → ${h.status}`).join(', ') : 'no simulated request', selector: '', sim: held }, dialog: ch.dialog, appeared: ch.roots.map(({ i, ...r }) => r), added: ch.added, removed: ch.removed, files }] });
    sim.stateMark = sim.log.length; sim.cursor = sim.log.length;
    await s.call('markVisible');
    return [`state    ${path.join(dir, name)}`, `shows    ${ch.roots[0] ? `${ch.roots[0].tag} ${ch.roots[0].box[2]}×${ch.roots[0].box[3]}` : ''}${ch.added.length ? ` · new text: ${ch.added.slice(0, 4).map((x) => `"${x.slice(0, 40)}"`).join(', ')}` : ''}`,
      `rests on ${answered.length ? answered.map((h) => `${h.request} (${h.source.split(':')[0]})`).join('; ') : 'no simulated request'}`, isKit ? `next     pilot scaffold ${ctx.args[1]}   writes it as a component (not mounted); ${path.join(dir, 'STATES.md')} says what it rests on` : `next     read ${path.join(dir, 'STATES.md')}`].join('\n');
  } finally { await stop().catch(() => {}); }
}

// ---- which fields decide what the user sees, and which values the code knows ------------------------------------
function kitScripts(dir) {
  const texts = [], roots = [dir];
  for (const sub of ['routes', 'pages', 'kits']) { try { for (const n of fs.readdirSync(path.join(dir, sub))) roots.push(path.join(dir, sub, n)); } catch {} }
  let bytes = 0;
  const walk = (d, depth) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 8 && e.name !== 'node_modules') walk(p, depth + 1); }
      else if (/\.(m?js|jsx|tsx?|vue|svelte)$/.test(e.name) && bytes < 80e6) { const t = read(p); bytes += t.length; texts.push(t); }
    }
  };
  for (const r of roots) for (const sub of ['code/scripts', 'code/sources']) walk(path.join(r, sub), 0);
  return texts;
}
async function liveScripts(t) {
  const s = t.session, key = (await s.call('info')).url;
  if (s.state.scripts && s.state.scripts.key === key) return s.state.scripts.texts;
  const l = await s.call('scriptList'), texts = [...l.inline];
  let bytes = 0;
  for (const url of l.urls) {
    if (bytes > 40e6) break;
    let text = null;
    try { const r = await t.browser.fetch(url, { max: 12e6 }); if (r && r.status < 400) text = r.buffer.toString('utf8'); } catch {}
    if (text === null) text = await s.eval(`fetch(${JSON.stringify(url)}, { cache: 'force-cache', credentials: 'omit' }).then((r) => (r.ok ? r.text() : '')).catch(() => '')`, { ms: 20000 }).catch(() => '');
    if (text) { texts.push(text); bytes += text.length; }
  }
  s.state.scripts = { key, texts };
  return texts;
}
async function scriptsFor(ctx, dirs) {
  let texts = dirs.flatMap(kitScripts), where = dirs.length ? `${texts.length} script files of ${dirs.map((d) => path.basename(d)).join(', ')}` : '';
  if (!texts.length) { const t = await ctx.target(); texts = await liveScripts(t); where = `${texts.length} scripts of the page in this tab`; }
  return { texts, where };
}
const valuesOf = (texts, field) => { const tally = new Map(); for (const t of texts) codeValues(t, field, tally); return [...tally.entries()].sort((a, b) => b[1].n - a[1].n); };

async function valuesCmd(ctx) {
  const field = ctx.args[1];
  if (!field) throw new Error('Usage: pilot sim values FIELD [KIT]     e.g. pilot sim values status');
  const { texts, where } = await scriptsFor(ctx, ctx.args.slice(2).map((d) => path.resolve(ctx.cwd, d)));
  const v = valuesOf(texts, field.split('.').pop());
  if (!v.length) return `The code never compares .${field.split('.').pop()} with a literal value (${where}). It may be compared with a constant defined elsewhere, or only tested for being set.`;
  return [`.${field.split('.').pop()} is compared with these values in the site's own code (${where}):`, ...v.slice(0, 40).map(([val, e]) => `  ${JSON.stringify(val).padEnd(28)} ×${e.n}  ${[...e.how].join(', ')}`), 'Use one of them in a rule, e.g.  pilot sim rule \'GET /path\' --set ' + field + '=' + v[0][0]].join('\n');
}

async function flagsCmd(ctx) {
  const dirs = ctx.args.slice(1).map((d) => path.resolve(ctx.cwd, d));
  let known = [];
  if (dirs.length) { const k = new Sim({ state: {} }); for (const d of dirs) k.loadKit(d); known = k.known; }
  else { const t = await ctx.target(); const sim = need(ctx, t.session); sim.learn(); known = sim.known; }
  const groups = new Map();
  for (const k of known) if (k.method === 'GET' || k.op) groups.set(`${k.method} ${k.tpl}${k.op ? ' op:' + k.op : ''}`, k);
  const { texts, where } = await scriptsFor(ctx, dirs).catch(() => ({ texts: [], where: 'no scripts could be read' }));
  const L = [], cache = new Map();
  for (const [label, k] of groups) {
    const g = gateFields(k.body);
    if (!g.length) continue;
    L.push(label);
    for (const x of g.slice(0, 14)) {
      let vals = '';
      if (typeof x.value === 'string' || Array.isArray(x.value)) { if (!cache.has(x.key)) cache.set(x.key, valuesOf(texts, x.key).slice(0, 8).map(([v]) => JSON.stringify(v))); if (cache.get(x.key).length) vals = `   code compares .${x.key} with: ${cache.get(x.key).join(', ')}`; }
      L.push(`  ${x.path} = ${JSON.stringify(x.value).slice(0, 70)}${vals}`);
    }
    const first = g[0], alt = typeof first.value === 'boolean' ? !first.value : (cache.get(first.key) || []).map((v) => JSON.parse(v)).find((v) => v !== first.value);
    if (alt !== undefined) L.push(`  try: pilot sim rule '${k.op ? 'op:' + k.op : 'GET ' + k.pathname}' --set ${first.path.replace(/\[0\]/g, '[]')}=${typeof alt === 'string' ? alt : JSON.stringify(alt)}   then: pilot reload`);
  }
  if (!L.length) return `No fields that look like plan, role, permission or feature switches in the ${known.length} answers known so far. Load the pages that fetch the user or account first, or pass a kit: pilot sim flags KIT`;
  return [`Fields in real answers that usually decide what a user is shown (values the code compares them with: from ${where}):`, ...L, 'A changed answer shows the client\'s UI for that case. Data the server refuses to this account still cannot be fetched.'].join('\n');
}

// ---- loading / empty / error variants of each route --------------------------------------------------------------
async function variants(ctx) {
  const f = ctx.flags;
  if (!ctx.args[1]) throw new Error('Usage: pilot sim variants KIT|SITE [--kinds loading,empty,error] [--max 4] [--only /route] [--all]');
  const dir = path.resolve(ctx.cwd, ctx.args[1]), site = safeJson(read(path.join(dir, 'site.json'))), kit = safeJson(read(path.join(dir, 'kit.json')));
  if (!site && !kit) throw new Error(`Not a clone kit or a site capture: ${dir}`);
  const kinds = list(f.kinds).length ? list(f.kinds) : ['loading', 'empty', 'error'], max = Number(f.max) || 4, only = list(f.only);
  const routes = (site ? site.routes.map((r) => ({ label: r.template, url: r.url, kit: path.join(dir, r.kit) })) : [{ label: pathOf(kit.url), url: kit.url, kit: dir }]).filter((r) => !only.length || only.includes(r.label));
  const vp = site ? site.viewport : kit.viewport, t = await ctx.target();
  const tab = await t.browser.createTab('about:blank', { active: false }), s = ctx.bridge.session(t.browser, tab.id);
  s.holds++;
  let sim = null, stopAwake = null;
  const out = [];
  try {
    await s.enable('Page');
    await s.send('Emulation.setDeviceMetricsOverride', { width: vp.vw, height: vp.vh, deviceScaleFactor: 0, mobile: false });
    stopAwake = await keepAwake(s, { screencast: false });
    sim = await new Sim(s, { shim: false, restore: false, ttlMin: 0, cwd: ctx.cwd }).start();
    for (const r of routes) {
      ctx.log(`${r.label}`);
      const from = sim.rec.entries.length, states = [], notes = [];
      try { await navigate(s, r.url); } catch (e) { out.push(`  ${r.label}: ${String(e.message).split('\n')[0]}`); continue; }
      await sim.rec.idle(700, 8000); await sim.rec.flush(5000); await settle(s, { max: 6000 });
      if (!sim.saved) sim.saved = await sim._snapshot().catch(() => null);   // a variant can make the app clear its own storage; it is put back each time
      const base = await s.call('sigSet'), info = await s.call('info'), pageHost = new URL(r.url).host;
      const eps = new Map();
      for (const e of sim.rec.entries.slice(from)) {
        if (!/^(XHR|Fetch)$/.test(e.type) || e.status !== 200 || !e.body || !/json/i.test(e.mime || '')) continue;
        let u; try { u = new URL(e.url); } catch { continue; }
        const op = e.method === 'POST' ? gqlOp(e) : null;
        if ((e.method !== 'GET' && !(op && op.kind === 'query')) || TELEMETRY_HOST.test(u.hostname) || (u.host !== pageHost && TELEMETRY_PATH.test(u.pathname))) continue;
        if (!f.all && IDENTITY.test(u.pathname)) { notes.push(`${e.method} ${u.pathname} was left alone: it looks like the session or the signed-in user, and failing it can make an app sign itself out (--all includes it)`); continue; }
        const body = safeJson(e.body.toString('utf8'));
        if (body === null || typeof body !== 'object') continue;
        const key = op ? 'op:' + op.name : `GET ${u.origin}${u.pathname}`;
        if (!eps.has(key) || eps.get(key).size < e.body.length) eps.set(key, { key, label: op ? `${op.name} (GraphQL)` : `GET ${pathTemplate(u.pathname)}`, slug: slugify(op ? op.name : u.pathname, 30), size: e.body.length, gql: !!op, lists: emptyArrays(clone(body)) });
      }
      const picked = [...eps.values()].sort((a, b) => b.size - a.size).slice(0, max);
      if (!picked.length) { out.push(`  ${r.label}: no data requests made by the page itself (rendered on the server, or nothing to vary)`); writeStates(path.join(r.kit, 'states'), { url: r.url, origin: 'variant', states: [], notes: [...new Set(notes)], replace: true }); continue; }
      for (const ep of picked) for (const kind of kinds) {
        if (kind === 'empty' && !ep.lists) continue;
        const flags = kind === 'loading' ? { hold: true } : kind === 'empty' ? { empty: true } : ep.gql ? { body: JSON.stringify({ errors: [{ message: 'Internal server error' }], data: null }) } : { status: 500, body: '{}' };
        const how = kind === 'loading' ? `the answer to ${ep.label} was held back, so the page shows what it shows while waiting` : kind === 'empty' ? `the server's own answer to ${ep.label} with every list in it emptied` : ep.gql ? `${ep.label} answered here with a GraphQL error and no data (the real error is not known)` : `${ep.label} answered here with HTTP 500 and an empty body (the real error body is not known)`;
        try {
          sim.rules = []; sim.addRule(ep.key, flags); await sim._refresh();
          await navigate(s, r.url);
          if (kind === 'loading') for (let i = 0; i < 30 && !sim.holding.size; i++) await sleep(100);
          await settle(s, { quiet: 400, max: 5000, dom: true });
          const used = sim.rules[0] ? sim.rules[0].hits : 1, ch = await s.call('changesFrom', base);
          if (!used && !sim.holding.size) { notes.push(`${kind} of ${ep.label}: the page did not ask for it again`); continue; }
          if (!ch.count && !ch.added.length && !ch.removed.length) { notes.push(`${kind} of ${ep.label}: the page looks the same`); continue; }
          const name = `${kind}-${ep.slug}`;
          const files = await saveState(s, { dir: path.join(r.kit, 'states'), name, ch, kitDir: r.kit, info, notes });
          states.push({ name, trigger: { role: 'data', name: `${ep.label} ${kind === 'loading' ? 'is still loading' : kind === 'empty' ? 'comes back empty' : 'fails'}`, selector: '', variant: { kind, endpoint: ep.label, how } }, dialog: ch.dialog, appeared: ch.roots.map(({ i, ...x }) => x), added: ch.added, removed: ch.removed, files });
          ctx.log(`  ${name}: ${ch.roots[0] ? `${ch.roots[0].tag} ${ch.roots[0].box[2]}×${ch.roots[0].box[3]}` : ''}${ch.added.length ? ` "${ch.added[0].slice(0, 50)}"` : ''}`);
        } catch (e) { notes.push(`${kind} of ${ep.label}: ${String(e.message).split('\n')[0].slice(0, 100)}`); }
        finally { sim.release('all'); sim.rules = []; await sim._refresh().catch(() => {}); if (sim.saved) await sim._restore().catch(() => {}); }
      }
      writeStates(path.join(r.kit, 'states'), { url: r.url, origin: 'variant', states, notes: [...new Set(notes)], replace: true });
      out.push(`  ${r.label.padEnd(26)} ${states.length} variant${states.length === 1 ? '' : 's'}${states.length ? ': ' + states.map((x) => x.name).join(', ') : ''}${notes.length ? `   (${notes.length} note${notes.length === 1 ? '' : 's'} in STATES.md)` : ''}`);
    }
  } finally {
    if (sim) await sim.stop({ keep: true }).catch(() => {});
    if (stopAwake) await stopAwake().catch(() => {});
    s.holds = Math.max(0, s.holds - 1);
    await ctx.bridge.release(s).catch(() => {}); await t.browser.closeTab(tab.id).catch(() => {});
  }
  return [`variants of ${routes.length} route${routes.length === 1 ? '' : 's'} (${kinds.join(', ')}), captured in a background tab; nothing was sent that changes data`, ...out, `next     each kit's states/STATES.md lists them; \`pilot scaffold ${ctx.args[1]}\` writes each as a component (not mounted)`].join('\n');
}

export const commands = {
  async sim(ctx) {
    const a = ctx.args[0] || 'status';
    if (a === 'help') return USAGE;
    if (a === 'on') return on(ctx);
    if (a === 'off') return off(ctx);
    if (a === 'variants') return variants(ctx);
    if (a === 'values') return valuesCmd(ctx);
    if (a === 'flags') return flagsCmd(ctx);
    const t = await ctx.target(), s = t.session;
    if (a === 'status') { if (!s.state.sim) return 'the simulation is off for this tab (pilot sim on)'; const sim = s.state.sim; await sim._beat().catch(() => {}); return sim.statusText() + (sim.walk ? `\n  steps    ${sim.walk.steps.length} kept for the walkthrough (pilot sim walkthrough, or written by pilot sim off)` : ''); }
    if (a === 'log') return logCmd(ctx, s);
    if (a === 'rule' || a === 'rules' || a === 'unrule') return ruleCmd(ctx, s);
    if (a === 'release') { const n = need(ctx, s).release(ctx.args[1] || 'all'); return `released ${n} held request${n === 1 ? '' : 's'}${s.state.sim._gates().length ? ' and every write that was waiting in the page' : ''}`; }
    if (a === 'state') return stateCmd(ctx, t);
    if (a === 'mark') { const sim = need(ctx, s); await s.call('markVisible'); sim.stateMark = sim.log.length; return 'marked: `pilot sim state KIT NAME` will save what appears from here on'; }
    if (a === 'walkthrough') {
      const sim = need(ctx, s);
      if (!sim.walk) return 'steps are not being kept for this simulation (it was started with --no-walkthrough)';
      if (!sim.walk.steps.length) return 'nothing to write yet: no action has been taken on this tab since `pilot sim on` (click, type, press, goto …)';
      if (ctx.args[1]) sim.walk.name = String(ctx.args[1]);
      const o = ctx.flags.out && ctx.flags.out !== true ? path.resolve(ctx.cwd, String(ctx.flags.out)) : null;
      return walkLine(await writeWalkthrough(s, sim, { out: o })) + '\n         the simulation is still on; later steps are added to the file `pilot sim off` writes';
    }
    if (a === 'save') { const sim = need(ctx, s); await sim._beat().catch(() => {}); const d = sim.save(ctx.args[1] ? path.join(path.resolve(ctx.cwd, ctx.args[1]), 'sim') : sim.dir); return `saved    ${path.join(d, 'SIM.md')} · rules.json · log.json`; }
    throw new Error(`Unknown: pilot sim ${a}\n${USAGE}`);
  },
};
