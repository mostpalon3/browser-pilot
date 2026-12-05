// `pilot rl`: from a clone to an environment an agent can be trained and graded in.
//   tasks        a task demonstrated once (pilot actions on a tab) becomes an instruction, steps, the requests it makes,
//                the end state and a grader; replayed on any copy of the app and graded; exported as training data
//   parity       the same task replayed on the original (always simulated: nothing is sent) and on the clone, step by step
//   states       the UI states captured from the original (menus, dialogs, tabs) tried on the clone
//   drift        the original as it is now against its capture: API shapes and controls
//   check        what an agent must not meet in a clone: personal data, links out, capture attributes, reproduction words
//   consistency  numbers that should agree across pages
//   seed         made-up records shaped like the original's lists (src/rlseed.mjs)
//   determinism  one task several times on the clone, with a fixed clock and random seed: what is not repeatable
// Everything is written under <project>/.pilot/rl/ (ignored by git). Recording hooks in through walkStep
// (src/walkthrough.mjs), so every drive command that a walkthrough records is a step of a task too.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { commands as drive, settle, navigate, screenshot } from './control.mjs';
import { withTempTab } from './clone.mjs';
import { Sim } from './sim.mjs';
import { recentCaptures } from './simcmd.mjs';
import { pilotDir, outputBase, resolveProject, accountValues, diffShape } from './target.mjs';
import { pathTemplate, gqlOp, isApi, Recorder, Guard, redactBody } from './net.mjs';
import { TELEMETRY_HOST, TELEMETRY_PATH } from './kitdocs.mjs';
import { ensureDir, slugify, safeJson, sleep } from './util.mjs';
import { inferSchema, generate, findLists, describeSchema } from './rlseed.mjs';
import * as png from './png.mjs';
import { envOf, apiFor, stateSnap, stateDiff, diffSummary, gradeEnv, openapiWords, envTaskPrompt } from './rlenv.mjs';

const USAGE = `pilot rl                                        where the environment stands: tasks, last reports, the next step
pilot rl task start NAME [--instruction TEXT] [--grade KEY] [--answer TEXT] [--force]   record a task on the target tab: every pilot action from now on is a step
pilot rl task stop                              write it: instruction, steps, requests, end state, grader (task.json, TASK.md)
pilot rl task list
pilot rl replay TASK --url BASE [--sim] [--freeze] [--grade KEY] [--reset CMD]   do the task again on BASE and grade it (--sim: nothing is sent)
pilot rl export TASK [--out FILE]               the task as observation / action pairs, one JSON object per line
pilot rl parity TASK --local URL [--live URL] [--sim]   replay on both, compare every step (the live side is always simulated)
pilot rl states KIT|SITE --local URL            which UI states captured from the original the clone has
pilot rl drift KIT|SITE [--max N]               what changed on the original since it was captured (API shapes, controls)
pilot rl check URL [--pages N] [--paths A,B] [--kit KIT] [--repo DIR]   personal data, links out, capture traces, reproduction words
pilot rl consistency URL [--pages N] [--paths A,B]   numbers that should agree across pages and do not
pilot rl seed KIT|SITE [--count N] [--seed N] [--out DIR]   made-up records shaped like the original's lists
pilot rl determinism TASK --url BASE [--runs 3] [--reset CMD] [--no-freeze]   the same task several times: what differs
in a project that already is an RL environment (grader/core.py): the database is compared before and after each task and
run (/api/v2/state, AUTH_KEY), --grade KEY runs the environment's own grader, check uses the words its rules forbid
(--api URL: its backend, --no-state: leave the database alone)`;

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const exists = (f) => { try { fs.statSync(f); return true; } catch { return false; } };
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 15);
const rlDir = (cwd) => ensureDir(path.join(pilotDir(cwd).dir, 'rl'));
const rel = (cwd, p) => (p.startsWith(cwd + path.sep) ? p.slice(cwd.length + 1) : p);
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const READ = /^(GET|HEAD|OPTIONS)$/i;
const SECRET = /pass(word)?|secret|token|card|cvv|cvc|otp|ssn|pin\b/i;
const VOLATILE_KEY = /^(id|_id|uuid|guid|created|updated|timestamp|ts|nonce|token|csrf|xsrf)$|(_at|At|_id|Id|_ts|Uuid)$/;
const VOLATILE_VAL = /^([0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{20,}$|\d{4}-\d{2}-\d{2}T|\d{12,}$)/i;

/** The page's path with ids made general ("/campaigns/:id"), and its hash route the same way. */
function routeOf(u) {
  try { const x = new URL(u); return pathTemplate(x.pathname) + (x.hash && x.hash.length > 1 ? '#' + x.hash.slice(1).replace(/\/\d+(?=\/|$)|\/[0-9a-f-]{16,}(?=\/|$)/gi, '/:id') : ''); } catch { return String(u || ''); }
}
/** The same address on another copy of the app: its origin swapped, path, query and hash kept. */
function onBase(u, base) {
  try { const a = new URL(u), b = new URL(base); return b.origin + a.pathname + a.search + a.hash; } catch { return base; }
}
/** The quoted names and texts of a snapshot: what a person can read on the screen, without refs. */
function textsOf(snapshot) {
  const out = new Set();
  for (const m of String(snapshot || '').matchAll(/"((?:[^"\\]|\\.){2,140})"/g)) { const t = norm(m[1]); if (t.length >= 2) out.add(t); }
  return out;
}
/** The texts new at the end of a task, best evidence first: a confirmation ("saved", "sent" …), then headings and
 *  plain text, then the names of controls; shorter first among equals. */
const CONFIRM = /\b(saved|created|sent|success(ful(ly)?)?|done|added|updated|deleted|removed|thank|confirm(ed|ation)?|complete(d)?|published|scheduled|submitted|paid|booked|welcome)\b/i;
function rankShown(snapshot, shown) {
  const kind = new Map();
  for (const l of String(snapshot || '').split('\n')) {
    const m = /^\s*(?:e\d+\s+)?([\w-]+)\s+"((?:[^"\\]|\\.)*)"/.exec(l); if (!m) continue;
    const t = norm(m[2]); if (!kind.has(t)) kind.set(t, /^h[1-6]$|^heading$/.test(m[1]) ? 2 : m[1] === 'text' ? 1 : 0);
  }
  const score = (x) => (CONFIRM.test(x) ? 3 : 0) + (kind.get(x) ?? 1);
  return [...shown].sort((a, b) => score(b) - score(a) || a.length - b.length);
}
const digitsOff = (t) => t.replace(/\d+([.,]\d+)?/g, '#');
const browserOf = (ctx) => {
  const list = ctx.bridge.list().sort((a, b) => b.lastFocus - a.lastFocus), q = ctx.flags.browser && ctx.flags.browser !== true ? String(ctx.flags.browser).toLowerCase() : null;
  const b = (q ? list.filter((x) => x.short === q || x.id.startsWith(q) || x.name.toLowerCase().includes(q)) : list)[0];
  if (!b) throw new Error('No browser is connected. Run: pilot setup');
  return b;
};
const isTelemetry = (u, type) => { try { const x = new URL(u); return type === 'Ping' || TELEMETRY_HOST.test(x.hostname) || TELEMETRY_PATH.test(x.pathname); } catch { return false; } };
function parseBody(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const j = safeJson(raw);
  if (j !== null) return j;
  if (/^[\w%.-]+=[^&]*(&[\w%.-]+=[^&]*)*$/.test(raw)) { try { return Object.fromEntries(new URLSearchParams(raw)); } catch {} }
  return String(raw).slice(0, 2000);
}
/** The parts of a request body a grader can rely on: plain fields, without ids, timestamps or secrets. */
function steadyFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (Object.keys(out).length >= 8) break;
    if (v === null || typeof v === 'object' || VOLATILE_KEY.test(k) || SECRET.test(k)) continue;
    if (typeof v === 'string' && (VOLATILE_VAL.test(v) || v.length > 200)) continue;
    out[k] = v;
  }
  return out;
}

// ---- writes a tab makes ----------------------------------------------------------------------------------------
/** Collect the requests that change data a tab sends (also those a simulation holds), until the returned stop(). */
async function watchWrites(s, list, stepOf = () => 0) {
  await s.send('Network.enable', { maxPostDataSize: 2e6 }).catch(() => {});
  s.enabled.add('Network');
  const off = s.on('Network.requestWillBeSent', async (p) => {
    const r = p.request;
    if (READ.test(r.method) || !/^https?:/.test(r.url) || isTelemetry(r.url, p.type)) return;
    const g = gqlOp({ postData: r.postData });
    if (g && g.kind === 'query') return;   // a GraphQL read travels as POST
    const w = { method: r.method, url: r.url, route: routeOf(r.url), op: g ? g.name : null, step: stepOf(), t: Date.now(), simulated: !!s.state.sim };
    let raw = r.postData;
    if (raw === undefined && r.hasPostData) raw = await s.send('Network.getRequestPostData', { requestId: p.requestId }).then((x) => x.postData, () => undefined);
    w.body = parseBody(raw === undefined ? '' : redactBody(raw));
    list.push(w);
  });
  return off;
}

// ---- an existing environment (src/rlenv.mjs) -------------------------------------------------------------------------
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.(localhost|test))(:\d+)?(\/|$)/i;
/** The environment to read state from for a run on `base`: only an address on this machine (or --api), so that a live
 *  site's own /api is never asked for its state. */
function envFor(ctx, base) {
  if (ctx.flags['no-state']) return null;
  const env = envOf(ctx);
  return env && (env.api || LOCAL.test(String(base || ''))) ? env : null;
}
const NOISY_TABLE = /(^|_)(logs?|audit|sessions?|tokens?|cache|events?|changelog|dbchangelog|alembic_version|migrations?|jobs?|queue)$/i;
/** Checks on the database from what a demonstration changed in it: rows added (their plain fields), rows changed (the
 *  new values of the columns that changed), rows removed. Bookkeeping tables are left out. */
function stateChecks(diff) {
  const out = [], perTable = new Map();
  for (const d of diff) {
    if (NOISY_TABLE.test(d.table) || out.length >= 6) continue;
    const n = perTable.get(d.table + d.op) || 0; if (n >= 3) continue; perTable.set(d.table + d.op, n + 1);
    if (d.op === 'insert') { const fields = steadyFields(d.row); if (Object.keys(fields).length) out.push({ kind: 'state', table: d.table, op: 'insert', fields }); }
    else if (d.op === 'update') { const fields = steadyFields(Object.fromEntries(Object.entries(d.changes).map(([k, v]) => [k, v[1]]))); if (Object.keys(fields).length) out.push({ kind: 'state', table: d.table, op: 'update', key: d.key, fields }); }
    else out.push({ kind: 'state', table: d.table, op: 'delete', key: d.key });
  }
  return out;
}
const fieldsMatch = (row, fields) => !!row && Object.entries(fields || {}).every(([k, v]) => String(row[k]) === String(v));
const sameKey = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});
const stateLine = (c) => `${c.table} ${c.op === 'insert' ? 'gets a row' : c.op === 'update' ? `row ${JSON.stringify(c.key)} changes` : `row ${JSON.stringify(c.key)} is removed`}${c.fields && Object.keys(c.fields).length ? ' with ' + JSON.stringify(c.fields).slice(0, 140) : ''}`;
const rewardText = (r) => (r ? (r.error ? `not graded (${r.error})` : String(+r.reward.toFixed(3))) : '-');
/** What the environment's own grader said before and after: is it a usable grader for this task? */
function graderVerdict(key, before, after) {
  if (!before || !after) return [];
  if (before.error || after.error) return [`env grader "${key}": ${before.error || after.error}`];
  const lines = [`env grader "${key}": ${rewardText(before)} on the untouched state, ${rewardText(after)} after the demonstration`];
  if (before.reward >= 1) lines.push('  WARNING it already rewards the state before anything was done: the grader passes without the task (or the database was not reset first)');
  if (after.reward < 1) lines.push(`  WARNING the task done through the UI is not fully rewarded${after.metadata && Object.keys(after.metadata).length ? ': ' + JSON.stringify(after.metadata).slice(0, 300) : ''}`);
  if (before.reward < 1 && after.reward >= 1) lines.push('  the grader tells the done task from the untouched state');
  return lines;
}

// ---- recording a task -------------------------------------------------------------------------------------------
async function shotTo(s, file) {
  try {
    const info = await s.call('info');
    const r = await s.send('Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: true, clip: { x: info.scrollX, y: info.scrollY, width: info.vw, height: info.vh, scale: 1 / (info.dpr || 1) } }, { timeout: 30000 });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return true;
  } catch { return false; }
}
async function look(s, max = 220) {
  const i = await s.call('info');
  const snap = await s.call('snapshot', { viewport: false, max }).catch(() => ({ text: '' }));
  return { url: i.url, title: i.title, snapshot: snap.text || '' };
}

async function taskStart(ctx) {
  const name = ctx.args.slice(2).join(' ').trim();
  if (!name) throw new Error('Usage: pilot rl task start NAME [--instruction TEXT]   (NAME: a few words for the task, e.g. "draft a campaign")');
  const t = await ctx.target(), s = t.session;
  if (s.state.rltask) throw new Error(`A task is already being recorded on this tab ("${s.state.rltask.name}"). Finish it with pilot rl task stop.`);
  const dir = path.join(rlDir(ctx.cwd), 'tasks', slugify(name, 48));
  if (exists(path.join(dir, 'task.json')) && !ctx.flags.force) throw new Error(`A task named "${name}" exists (${rel(ctx.cwd, dir)}). Pick another name, or --force to record it again.`);
  fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(path.join(dir, 'steps'));
  const start = await look(s);
  await shotTo(s, path.join(dir, 'steps', '00-start.jpg'));
  const task = { name, slug: path.basename(dir), dir, instruction: ctx.flags.instruction && ctx.flags.instruction !== true ? String(ctx.flags.instruction) : '', startUrl: start.url, start, steps: [], writes: [], t0: Date.now() };
  // in an existing environment: the database before the task, and the environment's grader on that untouched state
  const env = envFor(ctx, start.url), envLines = [];
  task.gradeKey = ctx.flags.grade && ctx.flags.grade !== true ? String(ctx.flags.grade) : null;
  task.answer = ctx.flags.answer && ctx.flags.answer !== true ? String(ctx.flags.answer) : '';
  if (env) {
    if (!task.instruction && task.gradeKey) task.instruction = envTaskPrompt(env, task.gradeKey) || '';
    const api = await apiFor(env, start.url);
    if (!api) envLines.push(`database  not read: no backend answered at ${new URL(start.url).origin}/api (--api URL names it)`);
    else {
      try { task.api = api; task.stateBefore = await stateSnap(env, api); envLines.push(`database  read before the task (${Object.keys(task.stateBefore.tables).length} tables, ${api}): what the task changes there becomes checks`); }
      catch (e) { envLines.push(`database  not read: ${String(e.message).split('\n')[0]}`); }
      if (task.gradeKey) { task.rewardBefore = await gradeEnv(env, api, task.gradeKey, task.answer); envLines.push(`env grader "${task.gradeKey}": ${rewardText(task.rewardBefore)} before the task`); }
    }
  }
  task.offWrites = await watchWrites(s, task.writes, () => task.steps.length);
  task.onStep = async (kind, p, extra = {}) => {
    const n = task.steps.length + 1, file = `steps/${String(n).padStart(2, '0')}-${kind}.jpg`;
    const before = await look(s, 140);
    await shotTo(s, path.join(dir, file));
    const secret = !!(p && (p.type === 'password' || SECRET.test(`${p.name || ''} ${p.loc || ''}`)) && extra.value !== undefined);
    task.steps.push({
      n, action: kind,
      target: p && (p.loc || p.name || p.role) ? { loc: p.loc || null, role: p.role || null, name: p.name || null, tag: p.tag || null } : null,
      ...(extra.value !== undefined ? { value: secret ? null : String(extra.value), ...(secret ? { secret: true } : {}) } : {}),
      ...(extra.enter ? { enter: true } : {}), ...(extra.key ? { key: extra.key } : {}), ...(extra.url ? { url: extra.url } : {}),
      ...(extra.at ? { at: extra.at } : {}), ...(extra.right ? { right: true } : {}), ...(extra.double ? { double: true } : {}),
      before: { url: before.url, title: before.title }, snapshot: before.snapshot, screen: file,
    });
  };
  s.state.rltask = task;
  s.sticky = true; s.holds++;   // the tab stays attached between commands until the task is written
  return [`recording task "${name}" on ${start.title || start.url}`, `  ${rel(ctx.cwd, dir)}`, ...envLines,
    'now do the task with pilot commands on this tab (click, type, fill, select, check, press, goto …): each is a step,',
    'and the requests it sends are kept as what the task should change. Under pilot sim on, nothing is really sent.',
    'next     pilot rl task stop' + (task.instruction ? '' : '   (add --instruction "…" there, or now, to say what the agent is asked to do)')].join('\n');
}

async function taskStop(ctx) {
  const t = await ctx.target(), s = t.session, task = s.state.rltask;
  if (!task) throw new Error('No task is being recorded on this tab. Start one with: pilot rl task start NAME');
  await sleep(400); await settle(s, { max: 4000 }).catch(() => {});
  s.state.rltask = null; s.holds = Math.max(0, s.holds - 1);
  try { task.offWrites(); } catch {}
  if (ctx.flags.instruction && ctx.flags.instruction !== true) task.instruction = String(ctx.flags.instruction);
  const final = await look(s);
  await shotTo(s, path.join(task.dir, 'final.jpg'));
  const startTexts = textsOf(task.start.snapshot), shown = [...textsOf(final.snapshot)].filter((x) => !startTexts.has(x) && !/^\W*\d[\d\s.,%:]*$/.test(x) && x.length <= 80);
  const writes = task.writes.map(({ t: _, ...w }) => w);
  // what the task should leave behind: the requests (method, route, the plain fields of the body), where it ends, what it shows
  const checks = [], seen = new Set();
  for (const w of writes) {
    const k = w.method + ' ' + w.route + (w.op ? ' ' + w.op : '');
    if (seen.has(k)) continue; seen.add(k);
    checks.push({ kind: 'request', method: w.method, route: w.route, ...(w.op ? { op: w.op } : {}), fields: steadyFields(w.body) });
  }
  if (routeOf(final.url) !== routeOf(task.startUrl)) checks.push({ kind: 'url', route: routeOf(final.url) });
  const picked = [];
  for (const x of rankShown(final.snapshot, shown)) { if (picked.length >= 3) break; if (!picked.some((p) => p.toLowerCase().includes(x.toLowerCase()))) picked.push(x); }   // "Campaign" adds nothing to "Campaign saved"
  for (const x of picked) checks.push({ kind: 'text', text: x });
  let diff = null, stateNote = '', rewardAfter = null;
  if (task.stateBefore) {
    const env = envOf(ctx);
    try { diff = stateDiff(task.stateBefore, await stateSnap(env, task.api)); checks.unshift(...stateChecks(diff)); }
    catch (e) { stateNote = String(e.message).split('\n')[0]; }
    if (task.gradeKey) rewardAfter = await gradeEnv(env, task.api, task.gradeKey, task.answer);
  }
  const sim = s.state.sim;
  const out = {
    name: task.name, instruction: task.instruction || `Do this in the app: ${task.name}.`, recorded: new Date(task.t0).toISOString(),
    origin: new URL(task.startUrl).origin, startUrl: task.startUrl, startRoute: routeOf(task.startUrl),
    steps: task.steps.map(({ snapshot, ...st }) => st), writes, final: { url: final.url, route: routeOf(final.url), title: final.title, shown: shown.slice(0, 20), screen: 'final.jpg' },
    checks, simulated: !!sim, ...(sim && sim.rules.length ? { simRules: sim.rules.map((r) => ({ match: r.text, flags: r.flags })) } : {}),
    ...(task.api ? { api: task.api, database: diff ? diffSummary(diff) : null } : {}), ...(task.gradeKey ? { gradeKey: task.gradeKey, answer: task.answer || undefined, envGrader: { before: task.rewardBefore, after: rewardAfter } } : {}),
  };
  if (diff) fs.writeFileSync(path.join(task.dir, 'state-diff.json'), JSON.stringify(diff, null, 1));
  const verdict = task.gradeKey ? graderVerdict(task.gradeKey, task.rewardBefore, rewardAfter) : [];
  fs.writeFileSync(path.join(task.dir, 'task.json'), JSON.stringify(out, null, 1));
  for (const st of task.steps) if (st.snapshot) fs.writeFileSync(path.join(task.dir, st.screen.replace(/\.jpg$/, '.txt')), st.snapshot);
  fs.writeFileSync(path.join(task.dir, 'final.txt'), final.snapshot);
  fs.writeFileSync(path.join(task.dir, 'grader.json'), JSON.stringify({ task: task.name, instruction: out.instruction, start: out.startRoute, checks, scoring: 'each check passes or fails; the score is the share that pass. A request check passes when the app received a request with that method and route whose body has each listed field with that value; a state check when the database changed that way during the run (it is left out where the database cannot be read).', ...(task.gradeKey ? { envTask: task.gradeKey } : {}) }, null, 1));
  const md = [`# Task: ${task.name}`, '', `**Instruction for the agent:** ${out.instruction}`, '', `Starts at \`${out.startRoute}\` (${task.start.title || ''}). Recorded ${out.recorded.slice(0, 16).replace('T', ' ')}${sim ? ', under `pilot sim` (nothing was sent)' : ''}.`, '',
    '## Steps (the demonstration)', '', ...task.steps.map((st) => `${st.n}. ${st.action}${st.target ? ` ${st.target.role || ''} "${st.target.name || st.target.loc}"`.replace('  ', ' ') : ''}${st.value !== undefined ? ` = ${st.secret ? '(secret, not kept)' : JSON.stringify(st.value)}` : ''}${st.key ? ' ' + st.key : ''}${st.url ? ' ' + st.url : ''}   ·  \`${st.screen}\``), '',
    ...(diff ? ['## What it changed in the database', '', ...diffSummary(diff).map((x) => '- ' + x), '', 'Every row is in `state-diff.json`.', ''] : stateNote ? ['## The database', '', `Not compared: ${stateNote}`, ''] : []),
    ...(verdict.length ? ['## The environment\'s own grader', '', ...verdict.map((x) => '- ' + x.trim()), ''] : []),
    '## What it should leave behind (grader.json)', '', ...checks.map((c) => `- ${c.kind === 'state' ? 'the database: ' + stateLine(c) : c.kind === 'request' ? `the app receives \`${c.method} ${c.route}\`${c.op ? ` (${c.op})` : ''}${Object.keys(c.fields).length ? ' with ' + Object.entries(c.fields).map(([k, v]) => `\`${k}\` = ${JSON.stringify(v)}`).join(', ') : ''}` : c.kind === 'url' ? `it ends at \`${c.route}\`` : `the screen shows "${c.text}"`}`), checks.length ? '' : '- nothing was recorded that the task changes: check the steps, or record it again with pilot sim on', '',
    '## Use it', '', ...(task.api ? (() => { const e = envOf(ctx), r = e && e.reset ? ` --reset "${e.reset}"` : ''; return [`- \`pilot rl replay ${task.slug} --url ${new URL(task.startUrl).origin}${task.gradeKey ? ' --grade ' + task.gradeKey : ''}${r}\`: do it again from a fresh database, with the environment's grader before and after`, `- \`pilot rl determinism ${task.slug} --url ${new URL(task.startUrl).origin}${r}\`: the same task several times, the database compared too`]; })()
      : [`- \`pilot rl replay ${task.slug} --url http://localhost:3000\`: do it again on the clone and grade it`, `- \`pilot rl parity ${task.slug} --live ${out.origin} --local http://localhost:3000\`: compare the original and the clone step by step`]),
    `- \`pilot rl export ${task.slug}\`: the steps as training data`, `- \`grader.json\`: the checks, ${task.api ? 'beside the environment\'s own grader.py' : 'for the environment\'s own grader'}`, ''];
  fs.writeFileSync(path.join(task.dir, 'TASK.md'), md.join('\n'));
  return [`task "${task.name}": ${task.steps.length} step${task.steps.length === 1 ? '' : 's'}, ${writes.length} request${writes.length === 1 ? ' that changes' : 's that change'} data, ${checks.length} check${checks.length === 1 ? '' : 's'}`,
    ...(diff ? [`database  ${diffSummary(diff).join(' · ') || 'nothing changed'}   (state-diff.json)`] : stateNote ? [`database  not compared: ${stateNote}`] : []),
    ...verdict,
    ...checks.map((c) => `  check  ${c.kind === 'state' ? 'db ' + stateLine(c) : c.kind === 'request' ? `${c.method} ${c.route}${Object.keys(c.fields).length ? ' ' + JSON.stringify(c.fields).slice(0, 120) : ''}` : c.kind === 'url' ? 'ends at ' + c.route : 'shows "' + c.text + '"'}`),
    `files  ${rel(ctx.cwd, task.dir)}/  TASK.md · task.json · grader.json · steps/`, `next   pilot rl replay ${task.slug} --url BASE   ·   pilot rl export ${task.slug}`].join('\n');
}

function loadTask(ctx, name) {
  if (!name) throw new Error('Name the task: pilot rl task list shows them');
  const base = path.join(rlDir(ctx.cwd), 'tasks');
  const cands = [path.resolve(ctx.cwd, name), path.join(base, name), path.join(base, slugify(name, 48))];
  for (const d of cands) { const j = safeJson(read(path.join(d, 'task.json'))); if (j) return { ...j, dir: d, slug: path.basename(d) }; }
  throw new Error(`No task "${name}" in ${rel(ctx.cwd, base)}. pilot rl task list shows the tasks there.`);
}
function taskList(ctx) {
  const base = path.join(rlDir(ctx.cwd), 'tasks');
  let names = []; try { names = fs.readdirSync(base); } catch {}
  const rows = names.map((n) => ({ n, j: safeJson(read(path.join(base, n, 'task.json'))) })).filter((x) => x.j);
  if (!rows.length) return 'no tasks yet. Record one: pilot rl task start "draft a campaign", do it with pilot commands, pilot rl task stop';
  return rows.map(({ n, j }) => `${n.padEnd(30)} ${String(j.steps.length).padStart(3)} steps · ${j.checks.length} checks${j.gradeKey ? ` · env task ${j.gradeKey}` : ''} · ${j.instruction.slice(0, 80)}`).join('\n');
}

// ---- replaying a task --------------------------------------------------------------------------------------------
// A fixed clock and a seeded Math.random / crypto.randomUUID, installed before any of the page's own code runs.
const FREEZE = `(() => { const T = 1767268800000; const D = Date; class F extends D { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } }
  F.UTC = D.UTC; F.parse = D.parse; globalThis.Date = F; let s = 42; Math.random = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  if (globalThis.crypto && crypto.randomUUID) { let n = 0; crypto.randomUUID = () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'); } })();`;

const ARIA = /^(button|link|textbox|combobox|checkbox|radio|tab|menuitem|menuitemcheckbox|option|switch|searchbox|listbox|slider|spinbutton|treeitem|gridcell|row)$/;
/** The ways to find a step's control again, the most portable first: by role and name (the same on a rebuild), then
 *  the locator pilot used on the original, then by its text. */
function locsOf(st) {
  const g = st.target; if (!g) return [];
  const q = (x) => String(x).replace(/"/g, '\\"'), out = [];
  if (g.role && ARIA.test(g.role) && g.name) out.push(`role=${g.role}[name="${q(g.name)}"]`);
  if (g.loc) out.push(g.loc);
  if (g.name && !/^(textbox|combobox|searchbox|listbox)$/.test(g.role || '')) out.push(`text=${g.name}`);
  return [...new Set(out)];
}
const locOf = (st) => locsOf(st)[0] || null;
const act = (ctx, s, name, args, flags = {}) => drive[name]({ ...ctx, internal: true, args: args.map(String), flags: { timeout: 6000, ...flags }, target: async () => ({ session: s }) });

/** Do one recorded step on the page in session s. Returns null, or why it could not be done. */
async function doStep(ctx, s, st, base) {
  const locs = locsOf(st);
  if (locs.length > 1 && /^(click|type|fill|clear|select|check|uncheck)$/.test(st.action)) {
    // the first way that finds the control does the step; "not found" on one is not a failure of the step yet
    let first = null;
    for (const l of locs) { const why = await doStep(ctx, s, { ...st, target: null, _loc: l }, base); if (!why) return null; first = first || why; if (!/not found|no element|matches no|Invalid|did not find|nothing matches/i.test(why)) return why; }
    return first;
  }
  const loc = st._loc || locs[0] || null;
  try {
    switch (st.action) {
      case 'goto': await act(ctx, s, 'goto', [onBase(st.url, base)]); break;
      case 'reload': await act(ctx, s, 'reload', []); break;
      case 'back': await act(ctx, s, 'back', []); break;
      case 'forward': await act(ctx, s, 'forward', []); break;
      case 'click': if (!loc && !st.at) return 'no way to find the control again'; await act(ctx, s, 'click', loc ? [loc] : [], { ...(loc ? {} : { at: st.at.join(',') }), ...(st.right ? { right: true } : {}), ...(st.double ? { double: true } : {}) }); break;
      case 'type': case 'fill': case 'clear':
        if (st.secret) return 'a secret value was typed here and is not kept, so it cannot be replayed';
        if (!loc) return 'no way to find the field again';
        await act(ctx, s, st.action === 'type' ? 'type' : 'fill', [loc, st.value ?? ''], st.enter ? { enter: true } : {}); break;
      case 'select': await act(ctx, s, 'select', [loc, st.value ?? '']); break;
      case 'check': await act(ctx, s, 'check', [loc]); break;
      case 'uncheck': await act(ctx, s, 'uncheck', [loc]); break;
      case 'press': await act(ctx, s, 'press', [st.key]); break;
      default: return `${st.action} is not replayed`;
    }
    return null;
  } catch (e) { return String(e.message || e).split('\n')[0].slice(0, 200); }
}

function grade(task, run) {
  const res = task.checks.map((c) => {
    if (c.kind === 'state') {
      if (!run.stateDiff) return { ...c, skip: true, pass: false, why: run.stateNote || 'the database of this copy is not read' };
      const hit = run.stateDiff.find((d) => d.table === c.table && d.op === c.op && (c.op === 'insert' ? fieldsMatch(d.row, c.fields) : sameKey(d.key, c.key) && (c.op === 'delete' || fieldsMatch(Object.fromEntries(Object.entries(d.changes).map(([k, v]) => [k, v[1]])), c.fields))));
      if (hit) return { ...c, pass: true, why: '' };
      const near = run.stateDiff.filter((d) => d.table === c.table && d.op === c.op);
      return { ...c, pass: false, why: near.length ? `${c.table} ${c.op === 'insert' ? 'got a row, but with ' + JSON.stringify(steadyFields(near[0].row)).slice(0, 160) : 'changed other rows or columns'}` : `${c.table}: no row ${c.op === 'insert' ? 'added' : c.op === 'update' ? 'changed' : 'removed'}${c.op === 'update' ? ' (it may already hold the new values: reset the database first, --reset)' : ''}` };
    }
    if (c.kind === 'request') {
      const hit = run.writes.find((w) => w.method === c.method && w.route === c.route && (!c.op || w.op === c.op) && Object.entries(c.fields).every(([k, v]) => w.body && typeof w.body === 'object' && String(w.body[k]) === String(v)));
      const near = hit ? null : run.writes.find((w) => w.method === c.method && w.route === c.route);
      return { ...c, pass: !!hit, why: hit ? '' : near ? `received ${c.method} ${c.route}, but with ${JSON.stringify(steadyFields(near.body)).slice(0, 160)}` : `the app never received ${c.method} ${c.route}` };
    }
    if (c.kind === 'url') return { ...c, pass: routeOf(run.final.url) === c.route, why: `ended at ${routeOf(run.final.url)}` };
    const want = digitsOff(c.text).toLowerCase(), on = (x) => digitsOff(x).toLowerCase().includes(want);   // a count or a time may differ
    const has = [...run.final.texts].some(on) || run.shownAlong.some(on);
    return { ...c, pass: has, why: has ? '' : `"${c.text}" was not on the screen` };
  });
  const counted = res.filter((r) => !r.skip);
  return { checks: res, score: counted.length ? +(counted.filter((r) => r.pass).length / counted.length).toFixed(2) : null, skipped: res.length - counted.length };
}
const checkName = (c) => (c.kind === 'state' ? 'db ' + stateLine(c) : c.kind === 'request' ? `request ${c.method} ${c.route}` : c.kind === 'url' ? `url ${c.route}` : `text "${c.text}"`);

/** Do a whole task in a background tab of pilot's own on `base`, and observe each step. */
async function runTask(ctx, task, { base, sim = false, freeze = false, env = null, gradeKey = null }) {
  const startUrl = onBase(task.startUrl, base);
  // an environment on this machine: its database before the run, and its own grader on that state
  let api = null, before = null, stateNote = '', rewardBefore = null;
  if (env) {
    api = await apiFor(env, startUrl);
    if (!api) stateNote = `no backend answered at ${new URL(startUrl).origin}/api (--api URL names it)`;
    else {
      try { before = await stateSnap(env, api); } catch (e) { stateNote = String(e.message).split('\n')[0]; }
      if (gradeKey) rewardBefore = await gradeEnv(env, api, gradeKey, task.answer || '');
    }
  } else if (task.checks.some((c) => c.kind === 'state')) stateNote = 'the database is only read on an address of this machine, or with --api';
  return withTempTab(ctx.bridge, browserOf(ctx), 'about:blank', {}, async (s) => {
    if (freeze) await s.send('Page.addScriptToEvaluateOnNewDocument', { source: FREEZE });
    await navigate(s, startUrl); await settle(s, { max: 10000 }).catch(() => {});
    let simObj = null;
    if (sim) {   // on the page as it loaded (a reload under the simulation can cost an app its sign-in)
      simObj = new Sim(s, { ttlMin: 30 }); simObj.walk = null; simObj.dir = path.join(rlDir(ctx.cwd), 'runs', 'sim-' + stamp());
      for (const d of recentCaptures(ctx.cwd, new URL(startUrl).origin)) { try { simObj.loadKit(d); } catch {} }
      for (const r of task.simRules || []) { try { simObj.addRule(r.match, r.flags || {}); } catch {} }
      await simObj.start();
    }
    const writes = [], steps = [], shownAlong = [];
    let cur = 0;
    const off = await watchWrites(s, writes, () => cur);
    try {
      let prev = textsOf((await look(s)).snapshot);
      for (const st of task.steps) {
        cur = st.n;
        const why = await doStep(ctx, s, st, base);
        await sleep(250); await settle(s, { max: 6000 }).catch(() => {});
        const o = await look(s);
        const texts = textsOf(o.snapshot);
        const added = [...texts].filter((x) => !prev.has(x));
        shownAlong.push(...added);
        steps.push({ n: st.n, action: st.action, target: locOf(st) || (st.url ? onBase(st.url, base) : st.key || ''), ok: !why, error: why || undefined, url: o.url, route: routeOf(o.url), title: o.title, added: added.slice(0, 40), texts: [...texts].slice(0, 400), writes: writes.filter((w) => w.step === st.n).map((w) => ({ method: w.method, route: w.route, op: w.op, body: w.body })) });
        prev = texts;
      }
      await sleep(300); await settle(s, { max: 5000 }).catch(() => {});
      const fin = await look(s, 400);
      const controls = await s.call('rlControls').catch(() => []);
      const shot = await screenshot(s).catch(() => null);
      let diff = null, rewardAfter = null;
      if (before) { try { diff = stateDiff(before, await stateSnap(env, api)); } catch (e) { stateNote = String(e.message).split('\n')[0]; } }
      if (api && gradeKey) rewardAfter = await gradeEnv(env, api, gradeKey, task.answer || '');
      return { api, stateDiff: diff, stateNote, gradeKey, rewardBefore, rewardAfter, base, sim, freeze, at: new Date().toISOString(), steps, writes: writes.map(({ t: _, ...w }) => w), shownAlong, controls, final: { url: fin.url, route: routeOf(fin.url), title: fin.title, texts: textsOf(fin.snapshot) }, png: shot && shot.png };
    } finally {
      try { off(); } catch {}
      if (simObj) await simObj.stop({ restore: true }).catch(() => {});
    }
  });
}

function saveRun(ctx, task, run, label) {
  const dir = ensureDir(path.join(rlDir(ctx.cwd), 'runs', `${task.slug}-${label}-${stamp()}`));
  if (run.png) fs.writeFileSync(path.join(dir, 'final.png'), run.png);
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...run, png: undefined, final: { ...run.final, texts: [...run.final.texts] } }, null, 1));
  return dir;
}

async function replayCmd(ctx) {
  const task = loadTask(ctx, ctx.args[1]);
  const base = ctx.flags.url && ctx.flags.url !== true ? String(ctx.flags.url) : null;
  if (!base) throw new Error(`Usage: pilot rl replay ${ctx.args[1] || 'TASK'} --url BASE [--sim]   (BASE: the clone, e.g. http://localhost:3000; --sim holds every write)`);
  refuseReal(ctx, task, base, !!ctx.flags.sim);
  const env = envFor(ctx, base), gradeKey = ctx.flags.grade && ctx.flags.grade !== true ? String(ctx.flags.grade) : task.gradeKey || null;
  if (ctx.flags.reset && ctx.flags.reset !== true) runReset(ctx, String(ctx.flags.reset), 'the replay');
  const run = await runTask(ctx, task, { base, sim: !!ctx.flags.sim, freeze: !!ctx.flags.freeze, env, gradeKey: env ? gradeKey : null });
  const g = grade(task, run), dir = saveRun(ctx, task, run, 'replay');
  const verdict = run.gradeKey ? graderVerdict(run.gradeKey, run.rewardBefore, run.rewardAfter) : [];
  const counted = g.checks.length - g.skipped;
  report(ctx, 'replay', task.slug, { headline: `${task.name} on ${new URL(base).origin}: score ${g.score ?? 'n/a'}`, score: g.score, envGrader: run.gradeKey ? { key: run.gradeKey, before: run.rewardBefore, after: run.rewardAfter } : undefined }, [`# Replay: ${task.name}`, '', `On ${base}${run.sim ? ' (simulated)' : ''}. Score ${g.score ?? 'n/a'}.`, '', ...g.checks.map((c) => `- ${c.skip ? 'SKIP' : c.pass ? 'PASS' : 'FAIL'} ${checkName(c)}${c.pass ? '' : ' · ' + c.why}`), ...(run.stateDiff ? ['', '## Database', '', ...diffSummary(run.stateDiff).map((x) => '- ' + x)] : []), ...(verdict.length ? ['', '## The environment\'s grader', '', ...verdict.map((x) => '- ' + x.trim())] : [])]);
  return [`replayed "${task.name}" on ${base}${run.sim ? ' (simulated: nothing was sent)' : ''}`,
    ...run.steps.map((st) => `  ${String(st.n).padStart(2)} ${st.ok ? 'ok  ' : 'FAIL'} ${st.action} ${String(st.target).slice(0, 70)}${st.ok ? '' : ' · ' + st.error}`),
    ...(run.stateDiff ? [`database  ${diffSummary(run.stateDiff).join(' · ') || 'nothing changed'}`] : run.api && run.stateNote ? [`database  not compared: ${run.stateNote}`] : []),
    `score  ${g.score ?? 'n/a'} (${g.checks.filter((c) => c.pass).length}/${counted} checks${g.skipped ? `; ${g.skipped} database check${g.skipped === 1 ? '' : 's'} left out: the database was not read` : ''})`,
    ...g.checks.filter((c) => !c.pass && !c.skip).map((c) => `  FAIL ${checkName(c)} · ${c.why}`),
    ...verdict,
    `run    ${rel(ctx.cwd, dir)}`].join('\n');
}

/** Run the environment's reset command (a shell command the user gave) in the project folder. */
function runReset(ctx, cmd, before) {
  ctx.log && ctx.log(`reset: ${cmd}`);
  try { execSync(cmd, { cwd: ctx.cwd, stdio: 'pipe', timeout: 180000, shell: '/bin/sh' }); }
  catch (e) { throw new Error(`The reset command failed before ${before} (exit status ${e.status ?? '?'})${String(e.stderr || '').trim() ? ': ' + String(e.stderr).trim().split('\n')[0].slice(0, 200) : ''}. It runs in ${ctx.cwd} with /bin/sh.`); }
}

/** Fail closed: a task recorded under pilot sim never really sent its writes, so they are not sent for real on that
 *  origin now either, unless the run holds them (--sim) or the user says the app is theirs to change (--live). */
function refuseReal(ctx, task, base, sim) {
  let o = ''; try { o = new URL(base).origin; } catch {}
  if (o && o === task.origin && task.simulated && !sim && !ctx.flags.live)
    throw new Error(`"${task.name}" was recorded on ${o} under pilot sim, so its requests were never really sent there; this run would send them for real. Point --url at the clone, or add ${ctx.args[0] === 'replay' ? '--sim to hold them, or ' : ''}--live if this app is yours to change.`);
}

// ---- reports ------------------------------------------------------------------------------------------------------
function report(ctx, kind, name, data, md) {
  const dir = ensureDir(path.join(rlDir(ctx.cwd), 'reports', `${kind}-${slugify(name || kind, 40)}-${stamp()}`));
  fs.writeFileSync(path.join(dir, 'REPORT.md'), md.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ kind, name, at: new Date().toISOString(), ...data }, null, 1));
  return dir;
}

// ---- parity ------------------------------------------------------------------------------------------------------
function setDiff(a, b, n = 8) { const B = new Set(b); return [...new Set(a)].filter((x) => !B.has(x)).slice(0, n); }
async function parityCmd(ctx) {
  const task = loadTask(ctx, ctx.args[1]);
  // --live is a switch for other commands (pilot serve --live), so its address arrives as the next word
  const live = typeof ctx.flags.live === 'string' ? ctx.flags.live : ctx.flags.live === true && /^https?:/.test(ctx.args[2] || '') ? ctx.args[2] : task.origin;
  const local = ctx.flags.local && ctx.flags.local !== true ? String(ctx.flags.local) : null;
  if (!local) throw new Error(`Usage: pilot rl parity ${ctx.args[1] || 'TASK'} --local URL [--live URL]   (--live defaults to the task's own origin, ${task.origin})`);
  ctx.log && ctx.log(`replaying "${task.name}" on the original (${live}, simulated) …`);
  const A = await runTask(ctx, task, { base: live, sim: true });
  ctx.log && ctx.log(`replaying it on the clone (${local}) …`);
  const B = await runTask(ctx, task, { base: local, sim: !!ctx.flags.sim, env: envFor(ctx, local) });
  const rows = [];
  for (let i = 0; i < task.steps.length; i++) {
    const a = A.steps[i], b = B.steps[i], d = [];
    if (!a || !b) continue;
    if (a.ok !== b.ok) d.push(a.ok ? `the clone could not do it: ${b.error}` : `the original could not do it: ${a.error}`);
    if (a.route !== b.route) d.push(`address: original ${a.route} · clone ${b.route}`);
    if (norm(a.title) !== norm(b.title)) d.push(`title: original "${a.title}" · clone "${b.title}"`);
    const ta = a.added.map(digitsOff), tb = b.added.map(digitsOff);
    const miss = setDiff(ta, tb), extra = setDiff(tb, ta);
    if (miss.length) d.push(`appeared on the original only: ${miss.map((x) => `"${x.slice(0, 60)}"`).join(', ')}`);
    if (extra.length) d.push(`appeared on the clone only: ${extra.map((x) => `"${x.slice(0, 60)}"`).join(', ')}`);
    const wa = a.writes.map((w) => `${w.method} ${w.route}${w.op ? ' ' + w.op : ''}`), wb = b.writes.map((w) => `${w.method} ${w.route}${w.op ? ' ' + w.op : ''}`);
    const wm = setDiff(wa, wb), we = setDiff(wb, wa);
    if (wm.length) d.push(`request sent by the original only: ${wm.join(', ')}`);
    if (we.length) d.push(`request sent by the clone only: ${we.join(', ')}`);
    for (const w of a.writes) {
      const o = b.writes.find((x) => x.method === w.method && x.route === w.route);
      if (!o || !w.body || !o.body || typeof w.body !== 'object' || typeof o.body !== 'object') continue;
      const ka = Object.keys(w.body), kb = Object.keys(o.body), km = setDiff(ka, kb), ke = setDiff(kb, ka);
      if (km.length || ke.length) d.push(`${w.method} ${w.route} body: ${km.length ? 'missing on the clone ' + km.join(', ') : ''}${km.length && ke.length ? '; ' : ''}${ke.length ? 'only on the clone ' + ke.join(', ') : ''}`);
    }
    rows.push({ n: i + 1, step: `${a.action} ${String(a.target).slice(0, 60)}`, same: !d.length, diffs: d });
  }
  const fd = [];
  if (A.final.route !== B.final.route) fd.push(`ends at: original ${A.final.route} · clone ${B.final.route}`);
  const gate = A.controls.filter((c) => c.disabled).map((c) => B.controls.find((x) => x.role === c.role && x.name === c.name && !x.disabled)).filter(Boolean);
  if (gate.length) fd.push(`disabled on the original, usable on the clone: ${gate.slice(0, 8).map((c) => `${c.role} "${c.name}"`).join(', ')}`);
  const gA = grade(task, A), gB = grade(task, B), same = rows.filter((r) => r.same).length;
  const headline = `${same}/${rows.length} steps behave the same${fd.length ? `; ${fd.length} difference${fd.length === 1 ? '' : 's'} at the end` : ''} · grader: original ${gA.score ?? 'n/a'}, clone ${gB.score ?? 'n/a'}`;
  const dir = report(ctx, 'parity', task.slug, { headline, steps: rows, final: fd, scoreLive: gA.score, scoreLocal: gB.score, live, local }, [
    `# Parity: ${task.name}`, '', `Original: ${live} (simulated: nothing was sent) · Clone: ${local}`, '', `**${headline}**`, '',
    '| # | Step | Same? | Differences |', '|---|---|---|---|', ...rows.map((r) => `| ${r.n} | ${r.step.replace(/\|/g, '\\|')} | ${r.same ? 'yes' : '**no**'} | ${r.diffs.join('<br>').replace(/\|/g, '\\|')} |`), '',
    fd.length ? '## At the end' : '', ...fd.map((x) => '- ' + x), '', '## Grader on each', '', ...gA.checks.map((c, i) => `- ${checkName(c)}: original ${c.skip ? 'not read' : c.pass ? 'pass' : 'FAIL'}, clone ${gB.checks[i].skip ? 'not read' : gB.checks[i].pass ? 'pass' : 'FAIL'}${gB.checks[i].pass || gB.checks[i].skip ? '' : ' (' + gB.checks[i].why + ')'}`)]);
  return [`parity "${task.name}": ${headline}`, ...rows.filter((r) => !r.same).map((r) => `  step ${r.n} ${r.step}\n    ${r.diffs.join('\n    ')}`), ...fd.map((x) => '  end  ' + x), `report ${rel(ctx.cwd, dir)}/REPORT.md`].join('\n');
}

// ---- determinism -------------------------------------------------------------------------------------------------
function valueDiffs(a, b, at = '', out = []) {
  if (out.length > 20) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object') { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) valueDiffs(a[k], b[k], at ? at + '.' + k : k, out); return out; }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ at: at || '(body)', a: JSON.stringify(a)?.slice(0, 60), b: JSON.stringify(b)?.slice(0, 60) });
  return out;
}
const likelyCause = (vals) => (vals.some((v) => /\d{4}-\d{2}-\d{2}|\b\d{1,2}:\d{2}\b|\b1[6-9]\d{8,11}\b/.test(v)) ? 'a time or date' : vals.some((v) => /[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{16,}/i.test(v)) ? 'a random id' : vals.some((v) => /\d/.test(v)) ? 'a number that changes' : 'content that changes');
async function determinismCmd(ctx) {
  const task = loadTask(ctx, ctx.args[1]);
  const base = ctx.flags.url && ctx.flags.url !== true ? String(ctx.flags.url) : null;
  if (!base) throw new Error(`Usage: pilot rl determinism ${ctx.args[1] || 'TASK'} --url BASE [--runs 3] [--reset "CMD"] [--no-freeze]`);
  const n = Math.max(2, Math.min(10, Number(ctx.flags.runs) || 3)), reset = ctx.flags.reset && ctx.flags.reset !== true ? String(ctx.flags.reset) : null, freeze = !ctx.flags['no-freeze'];
  refuseReal(ctx, task, base, false);
  const env = envFor(ctx, base);
  const runs = [];
  for (let i = 0; i < n; i++) {
    if (reset) runReset(ctx, reset, `run ${i + 1}`);
    ctx.log && ctx.log(`run ${i + 1} of ${n} …`);
    runs.push(await runTask(ctx, task, { base, freeze, env }));
  }
  const first = runs[0], diffs = [];
  for (let r = 1; r < runs.length; r++) {
    const b = runs[r];
    for (let i = 0; i < first.steps.length; i++) {
      const x = first.steps[i], y = b.steps[i];
      if (!x || !y) continue;
      if (x.ok !== y.ok) diffs.push({ run: r + 1, step: x.n, what: 'outcome', detail: x.ok ? `failed: ${y.error}` : `worked this time (run 1: ${x.error})` });
      if (x.route !== y.route) diffs.push({ run: r + 1, step: x.n, what: 'address', detail: `${x.route} · ${y.route}` });
      const ma = setDiff(x.texts, y.texts, 4), mb = setDiff(y.texts, x.texts, 4);
      if (ma.length || mb.length) diffs.push({ run: r + 1, step: x.n, what: 'screen text', detail: `run 1 only: ${ma.map((t) => `"${t.slice(0, 50)}"`).join(', ') || '-'} · run ${r + 1} only: ${mb.map((t) => `"${t.slice(0, 50)}"`).join(', ') || '-'}`, cause: likelyCause([...ma, ...mb]) });
      for (let k = 0; k < Math.max(x.writes.length, y.writes.length); k++) {
        const wa = x.writes[k], wb = y.writes[k];
        if (!wa || !wb) { diffs.push({ run: r + 1, step: x.n, what: 'requests', detail: `${x.writes.length} in run 1 · ${y.writes.length} in run ${r + 1}` }); break; }
        for (const v of valueDiffs(wa.body, wb.body).slice(0, 6)) diffs.push({ run: r + 1, step: x.n, what: `${wa.method} ${wa.route} body`, detail: `${v.at}: ${v.a} · ${v.b}`, cause: likelyCause([v.a || '', v.b || '']) });
      }
    }
    // the database: what each run changed in it, row by row (the environment's own clock moves between runs)
    if (first.stateDiff && b.stateDiff) {
      const norm = (d) => d.filter((x) => !NOISY_TABLE.test(x.table)).map((x) => ({ table: x.table, op: x.op, v: x.op === 'insert' || x.op === 'delete' ? x.row : Object.fromEntries(Object.entries(x.changes).map(([k, v]) => [k, v[1]])) }));
      const A = norm(first.stateDiff), B = norm(b.stateDiff);
      const sig = (L) => diffSummary(L.map((x) => ({ table: x.table, op: x.op }))).join(' · ');
      if (sig(A) !== sig(B)) diffs.push({ run: r + 1, step: 'db', what: 'database', detail: `run 1: ${sig(A) || 'nothing changed'} · run ${r + 1}: ${sig(B) || 'nothing changed'}` });
      else for (let k = 0; k < A.length; k++) for (const v of valueDiffs(A[k].v, B[k].v).slice(0, 4)) diffs.push({ run: r + 1, step: 'db', what: `database ${A[k].table} ${A[k].op}`, detail: `${v.at}: ${v.a} · ${v.b}`, cause: likelyCause([v.a || '', v.b || '']) });
    }
    if (first.png && b.png) {
      try { const dd = png.diff(png.decode(first.png), png.decode(b.png)); if (dd.mismatch) diffs.push({ run: r + 1, step: 'end', what: 'final screen', detail: `${(100 * (1 - dd.strict)).toFixed(2)}% of pixels differ from run 1` }); } catch {}
    }
  }
  const steady = !diffs.length;
  const dbNote = env ? (first.stateDiff ? ' and the database' : '') : '';
  const headline = steady ? `${n} runs, identical: every step, request${dbNote ? ', the database' : ''} and the final screen` : `${n} runs, ${diffs.length} difference${diffs.length === 1 ? '' : 's'}${freeze ? ' with a fixed clock and random seed' : ''}`;
  const dir = report(ctx, 'determinism', task.slug, { headline, runs: n, freeze, reset, diffs }, [`# Determinism: ${task.name}`, '', `${n} runs on ${base}${freeze ? ', each with the page clock fixed at 2026-01-01 12:00 UTC and Math.random / crypto.randomUUID seeded' : ''}${reset ? `, \`${reset}\` before each` : ', no reset command between runs'}.`, '', `**${headline}**`, '',
    ...(steady ? [] : ['| Run | Step | What | Difference | Likely cause |', '|---|---|---|---|---|', ...diffs.map((d) => `| ${d.run} | ${d.step} | ${d.what} | ${String(d.detail).replace(/\|/g, '\\|')} | ${d.cause || ''} |`)]), '',
    steady ? '' : 'A difference that remains with the clock fixed and no reset between runs often means the task changes what the next run starts from: give `--reset` the command that restores the environment.']);
  const hint = !reset && env && env.reset ? [`hint   this environment resets with \`${env.reset}\`: --reset "${env.reset}" runs it before every run (it wipes the local database)`] : [];
  const dbLine = env && !first.stateDiff ? [`database  not compared: ${first.stateNote || 'not read'}`] : [];
  return [`determinism "${task.name}": ${headline}`, ...diffs.slice(0, 12).map((d) => `  run ${d.run} step ${d.step} · ${d.what}: ${String(d.detail).slice(0, 160)}${d.cause ? ` (${d.cause})` : ''}`), ...dbLine, ...hint, `report ${rel(ctx.cwd, dir)}/REPORT.md`].join('\n');
}

// ---- crawling a running clone -------------------------------------------------------------------------------------
async function crawl(ctx, startUrl, fn) {
  const max = Math.max(1, Math.min(200, Number(ctx.flags.pages) || 20));
  const paths = ctx.flags.paths && ctx.flags.paths !== true ? String(ctx.flags.paths).split(',').map((p) => p.trim()).filter(Boolean) : null;
  const origin = new URL(startUrl).origin;
  return withTempTab(ctx.bridge, browserOf(ctx), startUrl, {}, async (s) => {
    const queue = paths ? paths.map((p) => (/^https?:/.test(p) ? p : origin + (p.startsWith('/') || p.startsWith('#') ? (p.startsWith('#') ? '/' + p : p) : '/' + p))) : [startUrl];
    const seen = new Set(), pages = [];
    let first = true;
    while (queue.length && pages.length < (paths ? queue.length + pages.length : max)) {
      const u = queue.shift();
      let k = u; try { const x = new URL(u); if (!paths) x.hash = ''; k = x.href; } catch {}   // "http://host" and "http://host/" are one page
      if (seen.has(k)) continue; seen.add(k);
      if (!first || u !== startUrl) await navigate(s, u).catch(() => {});
      first = false;
      await sleep(300); await settle(s, { max: 8000 }).catch(() => {});
      pages.push({ url: u, ...(await fn(s, u).catch((e) => ({ error: String(e.message).split('\n')[0] }))) });
      if (!paths) for (const l of (await s.call('qaLinks', 80).catch(() => ({ links: [] }))).links) if (!seen.has(l.url)) queue.push(l.url);
    }
    return pages;
  });
}

/** The kits (and the routes of site captures) this project holds, newest first. */
function projectKits(ctx, only) {
  const out = [];
  const add = (d) => { if (exists(path.join(d, 'kit.json'))) out.push(d); else if (exists(path.join(d, 'site.json'))) for (const r of (safeJson(read(path.join(d, 'site.json'))) || { routes: [] }).routes || []) if (r.kit) out.push(path.join(d, r.kit)); };
  if (only && only.length) { for (const k of only) add(path.resolve(ctx.cwd, k)); return out; }
  const c = outputBase(ctx.cwd).dir, p = pilotDir(ctx.cwd).dir;
  for (const root of new Set([c, c.replace(/clones$/, 'sites'), path.join(p, 'clones'), path.join(p, 'sites')])) { let names = []; try { names = fs.readdirSync(root); } catch {} for (const n of names) add(path.join(root, n)); }
  return [...new Set(out)].slice(0, 60);
}
const listFlag = (v) => (v === undefined || v === true ? [] : Array.isArray(v) ? v : String(v).split(',')).map(String).filter(Boolean);

// ---- readiness check ---------------------------------------------------------------------------------------------
const SKIP_DIR = /^(node_modules|\.git|\.pilot|\.next|dist|build|out|coverage|\.venv|venv|__pycache__|\.turbo|\.cache)$/;
const TEXT_FILE = /\.(m?[jt]sx?|json|py|sql|ya?ml|md|html|css|scss|txt|csv|env\.example|toml)$/i;
function walkRepo(root, max = 15000) {
  const out = [];
  (function w(d, depth) {
    if (out.length >= max || depth > 12) return;
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) w(p, depth + 1); } else if (TEXT_FILE.test(e.name)) { try { if (fs.statSync(p).size < 1.5e6) out.push(p); } catch {} } }
  })(root, 0);
  return out;
}
async function checkCmd(ctx) {
  const url = ctx.args[1];
  if (!url || !/^https?:/.test(url)) throw new Error('Usage: pilot rl check URL [--pages N] [--paths /a,/b] [--kit KIT] [--repo DIR]   (URL: the running clone, e.g. http://localhost:3000)');
  // the people whose data the captures hold: the signed-in account's own details, read from its "who am I" answers
  const kits = projectKits(ctx, listFlag(ctx.flags.kit));
  const deny = new Map();
  for (const k of kits) for (const [v, info] of accountValues(k)) { const s = String(v).trim(); if (s.length >= 4 && !/^\d{1,5}$/.test(s) && !/@example\./i.test(s)) deny.set(s, info); }
  // an existing environment: the words its own rules forbid, on the pages and in the API documentation its grader reads
  const env = envFor(ctx, url), words = env ? env.words : [];
  const pages = await crawl(ctx, url, async (s) => ({ scan: await s.call('rlScan', words), controls: await s.call('rlControls').catch(() => []) }));
  const findings = [];
  const F = (sev, kind, where, what) => findings.push({ sev, kind, where, what });
  for (const p of pages) {
    if (p.error || !p.scan) { F('warning', 'page', p.url, `could not be scanned: ${p.error || 'no answer'}`); continue; }
    const sc = p.scan, where = routeOf(p.url);
    for (const o of sc.outbound) F(o.kind === 'other site' ? 'error' : 'warning', 'link out', where, `${o.what} → ${o.href}${o.visible ? '' : ' (hidden)'}`);
    for (const t of sc.tells) F('warning', 'reproduction word', where, `"${t.word}" in ${t.where}: ${t.text.slice(0, 90)}`);
    if (sc.bpAttrs) F('error', 'capture attribute', where, `${sc.bpAttrs} element(s) carry data-bp-* attributes from a capture: ${sc.bpSamples.slice(0, 2).join('; ')}`);
    for (const e of sc.emails) F('warning', 'personal-looking email', where, `${e.value} (not on an example domain)`);
    const low = sc.text.toLowerCase();
    for (const [v, info] of deny) if (low.includes(v.toLowerCase())) F('error', 'captured personal data', where, `"${v}" (${info.key} of the signed-in account in ${info.from}) is on this page`);
  }
  let apiNote = '';
  if (env) {
    const api = await apiFor(env, url);
    if (!api) apiNote = 'API documentation not checked: no backend answered';
    else { const o = await openapiWords(env, api, words); apiNote = o.note; for (const x of o.findings) F('error', 'API docs word', x.at.slice(0, 60), `"${x.word}": ${x.text}`); }
  }
  let repoRoot = ctx.flags.repo && ctx.flags.repo !== true ? path.resolve(ctx.cwd, String(ctx.flags.repo)) : (resolveProject(ctx.cwd) || {}).root;
  let scanned = 0;
  if (repoRoot && exists(repoRoot)) {
    const files = walkRepo(repoRoot); scanned = files.length;
    for (const f of files) {
      const t = read(f); if (!t) continue;
      const lines = t.split('\n');
      const hit = (re, sev, kind, what) => { for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) { F(sev, kind, `${rel(repoRoot, f)}:${i + 1}`, what); return; } };
      for (const [v, info] of deny) if (t.includes(v)) hit(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'error', 'captured personal data', `"${v}" (${info.key} of the signed-in account) in the code`);
      if (/data-bp-(?!overlay)/.test(t)) hit(/data-bp-(?!overlay)/, 'error', 'capture attribute', 'data-bp-* attribute from a capture in the code');
      if (/\.pilot\/(clones|sites)\//.test(t)) hit(/\.pilot\/(clones|sites)\//, 'error', 'capture path', 'a path into .pilot/ captures in the code');
    }
  }
  const order = { error: 0, warning: 1 };
  findings.sort((a, b) => order[a.sev] - order[b.sev] || a.kind.localeCompare(b.kind));
  const errors = findings.filter((f) => f.sev === 'error').length, warnings = findings.length - errors;
  const headline = `${pages.length} page${pages.length === 1 ? '' : 's'}${scanned ? ` and ${scanned} code file${scanned === 1 ? '' : 's'}` : ''}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
  const envLine = env ? `This project is an RL environment: ${words.length ? `the ${words.length} words its rules forbid (${words.slice(0, 6).join(', ')}${words.length > 6 ? ' …' : ''}) were looked for on the pages and in the API documentation` : 'its rules list no forbidden words; the built-in list was used'}.${apiNote ? ' ' + apiNote + '.' : ''}` : '';
  const dir = report(ctx, 'check', new URL(url).host, { headline, errors, warnings, findings, pages: pages.map((p) => p.url), deny: deny.size, words, apiNote }, [`# Readiness check: ${url}`, '', `**${headline}**`, '', ...(envLine ? [envLine, ''] : []),
    `Pages: ${pages.map((p) => routeOf(p.url)).join(', ')}. Captured account values looked for: ${deny.size} (from ${kits.length} capture${kits.length === 1 ? '' : 's'}).`, '',
    findings.length ? '| Severity | Kind | Where | What |' : 'Nothing found.', findings.length ? '|---|---|---|---|' : '', ...findings.slice(0, 300).map((f) => `| ${f.sev} | ${f.kind} | ${f.where} | ${f.what.replace(/\|/g, '\\|')} |`), '',
    'Not checked: controls that do nothing when clicked (a page that handles clicks centrally cannot be told apart), and personal data the captures do not name: also run `pilot scrub KIT --find` on the captures.']);
  return [`check ${url}: ${headline}`, ...(env ? [`env    ${words.length} words from the repository's rules${apiNote ? ' · ' + apiNote : ' · API documentation checked'}`] : []), ...findings.slice(0, 25).map((f) => `  ${f.sev === 'error' ? 'ERROR' : 'warn '} ${f.kind.padEnd(22)} ${f.where.slice(0, 50).padEnd(28)} ${f.what.slice(0, 120)}`), findings.length > 25 ? `  … and ${findings.length - 25} more in the report` : '', `report ${rel(ctx.cwd, dir)}/REPORT.md`].filter(Boolean).join('\n');
}

// ---- consistency -------------------------------------------------------------------------------------------------
const labelKey = (l) => l.toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean).map((w) => w.replace(/(ies)$/, 'y').replace(/s$/, '')).join(' ');
async function consistencyCmd(ctx) {
  const url = ctx.args[1];
  if (!url || !/^https?:/.test(url)) throw new Error('Usage: pilot rl consistency URL [--pages N] [--paths /a,/b]');
  const pages = await crawl(ctx, url, async (s) => ({ numbers: (await s.call('rlScan')).numbers }));
  const by = new Map();
  for (const p of pages) for (const n of p.numbers || []) { const k = labelKey(n.label); if (k.length < 3) continue; if (!by.has(k)) by.set(k, []); by.get(k).push({ page: routeOf(p.url), ...n }); }
  const mism = [];
  for (const [k, list] of by) {
    const pagesOf = new Set(list.map((x) => x.page));
    const vals = [...new Set(list.map((x) => x.value))];
    if (pagesOf.size >= 2 && vals.length > 1 && !list.every((x) => x.percent)) mism.push({ label: list[0].label, key: k, seen: list.map((x) => `${x.page}: ${x.raw}`) });
  }
  const headline = `${pages.length} pages, ${by.size} labelled numbers, ${mism.length} that ${mism.length === 1 ? 'differs' : 'differ'} between pages`;
  const dir = report(ctx, 'consistency', new URL(url).host, { headline, mismatches: mism, pages: pages.map((p) => p.url) }, [`# Consistency: ${url}`, '', `**${headline}**`, '', ...(mism.length ? mism.flatMap((m) => [`## "${m.label}"`, ...m.seen.map((x) => '- ' + x), '']) : ['No label shows different numbers on different pages.', '']),
    'How it works: numbers that stand with a label ("41 reviews", "Campaigns (3)", a card figure under "Emails sent") are compared by label across the pages. A different value under the same label can be correct (a filter, a date range): read each one before changing data.']);
  return [`consistency ${url}: ${headline}`, ...mism.slice(0, 15).map((m) => `  "${m.label}": ${m.seen.slice(0, 4).join(' · ')}`), `report ${rel(ctx.cwd, dir)}/REPORT.md`].join('\n');
}

// ---- states coverage ---------------------------------------------------------------------------------------------
async function statesCmd(ctx) {
  const kits = projectKits(ctx, [ctx.args[1]].filter(Boolean));
  const local = ctx.flags.local && ctx.flags.local !== true ? String(ctx.flags.local) : null;
  if (!ctx.args[1] || !local) throw new Error('Usage: pilot rl states KIT|SITE --local URL   (the kit or site capture whose states/ to try, and the running clone)');
  const rows = [];
  let skipped = 0;
  for (const k of kits) {
    const kj = safeJson(read(path.join(k, 'kit.json'))) || {}, sj = safeJson(read(path.join(k, 'states', 'states.json')));
    if (!sj || !(sj.states || []).length) continue;
    const page = onBase(kj.url || sj.url, local);
    const tryable = sj.states.filter((st) => (st.origin || 'explore') === 'explore' && st.trigger && st.trigger.name);
    skipped += sj.states.length - tryable.length;
    if (!tryable.length) continue;
    await withTempTab(ctx.bridge, browserOf(ctx), page, {}, async (s) => {
      for (const st of tryable) {
        await navigate(s, page).catch(() => {}); await settle(s, { max: 8000 }).catch(() => {});
        const t = st.trigger, steps = [...(t.via || []), t];
        let missing = null;
        for (const v of steps) {
          const loc = v.role && v.name ? `role=${v.role}[name="${String(v.name).replace(/"/g, '\\"')}"]` : `text=${v.name}`;
          const verb = v.action === 'hover' ? 'hover' : v.action === 'type' ? 'type' : 'click';
          try { await act(ctx, s, verb, verb === 'type' ? [loc, v.text || 'a'] : [loc], { timeout: 3000 }); }
          catch (e) { try { if (v.selector) await act(ctx, s, verb, verb === 'type' ? [v.selector, v.text || 'a'] : [v.selector], { timeout: 2000 }); else throw e; } catch { missing = `${v.role || ''} "${v.name}"`; break; } }
          await sleep(250); await settle(s, { max: 4000 }).catch(() => {});
        }
        const want = [...(st.added || []).filter((x) => norm(x).length >= 2 && norm(x).length <= 80 && !/^\W*\d[\d\s.,%:]*$/.test(x)).slice(0, 6), ...(st.dialog ? [st.dialog] : [])].map(norm);
        let found = [];
        if (!missing) { const text = (await s.call('rlScan').catch(() => ({ text: '' }))).text.toLowerCase(); found = want.filter((w) => text.includes(digitsOff(w).toLowerCase().split('#')[0].trim()) || text.includes(w.toLowerCase())); }
        const status = missing ? 'no trigger' : !want.length ? 'opened (nothing to compare)' : found.length / want.length >= 0.5 ? 'implemented' : found.length ? 'partial' : 'missing';
        rows.push({ route: routeOf(kj.url || ''), name: st.name, trigger: `${t.action || 'click'} ${t.role || ''} "${t.name}"`, status, missing, expected: want, found });
      }
    });
  }
  const c = (s) => rows.filter((r) => r.status === s).length;
  const headline = `${rows.length} states of the original tried: ${c('implemented')} implemented, ${c('partial')} partial, ${c('missing')} missing, ${c('no trigger')} without their trigger${skipped ? ` · ${skipped} reached by simulation or data variants, not tried` : ''}`;
  const dir = report(ctx, 'states', path.basename(ctx.args[1]), { headline, rows, skipped }, [`# States coverage: ${ctx.args[1]}`, '', `Clone: ${local}`, '', `**${headline}**`, '', '| Route | State | Trigger | On the clone | Not found |', '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.route} | ${r.name} | ${r.trigger.replace(/\|/g, '\\|')} | ${r.status} | ${r.missing ? 'control ' + r.missing : r.expected.filter((x) => !r.found.includes(x)).map((x) => `"${x.slice(0, 40)}"`).join(', ').replace(/\|/g, '\\|')} |`), '',
    skipped ? `${skipped} state(s) came from \`pilot sim\` or \`pilot sim variants\` (a submit's next screen, loading / empty / error): they need data conditions, so compare them by hand or with \`pilot sim\` on the clone.` : '']);
  return [`states: ${headline}`, ...rows.filter((r) => r.status !== 'implemented').slice(0, 20).map((r) => `  ${r.status.padEnd(12)} ${r.route} · ${r.name} (${r.trigger})`), `report ${rel(ctx.cwd, dir)}/REPORT.md`].join('\n');
}

// ---- drift -------------------------------------------------------------------------------------------------------
function kitCalls(k) {
  const dir = path.join(k, 'api', 'calls'), out = new Map();
  let names = []; try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const f of names) {
    const c = safeJson(read(path.join(dir, f)));
    if (!c || !c.request || !c.response) continue;
    let body = c.response.body; if (typeof body === 'string') body = safeJson(body);
    if (!body || typeof body !== 'object') continue;
    let host = ''; try { host = new URL(c.request.url).host; } catch {}
    const g = gqlOp({ postData: typeof c.request.body === 'string' ? c.request.body : JSON.stringify(c.request.body || '') });
    out.set(`${c.request.method} ${host}${routeOf(c.request.url)}${g ? ' ' + g.name : ''}`, body);
  }
  return out;
}
function a11yControls(k) {
  const out = [];
  for (const l of read(path.join(k, 'structure', 'a11y.txt')).split('\n')) {
    const m = /^\s*(button|link|textbox|combobox|checkbox|radio|tab|menuitem|switch|searchbox|option)(?:\[\d+\])? "([^"]+)"(.*)$/.exec(l);
    if (m) out.push({ role: m[1], name: m[2], disabled: /\[disabled\]/.test(m[3]) });
  }
  return out;
}
async function driftCmd(ctx) {
  if (!ctx.args[1]) throw new Error('Usage: pilot rl drift KIT|SITE [--max N]   (opens each captured page in the signed-in browser, read-only, and compares)');
  const kits = projectKits(ctx, [ctx.args[1]]).slice(0, Math.max(1, Number(ctx.flags.max) || 12));
  const rows = [];
  for (const k of kits) {
    const kj = safeJson(read(path.join(k, 'kit.json')));
    if (!kj || !kj.url) continue;
    const was = kitCalls(k), wasCtl = a11yControls(k);
    const res = await withTempTab(ctx.bridge, browserOf(ctx), 'about:blank', {}, async (s) => {
      const guard = await new Guard(s).start(), rec = await new Recorder(s, { bodies: 'api' }).start();
      try {
        await navigate(s, kj.url); await sleep(800); await settle(s, { max: 12000 }).catch(() => {});
        await sleep(1200);
        const now = new Map();
        for (const e of rec.entries) {
          if (!e.body || !isApi(e)) continue;
          const body = safeJson(e.body.toString('utf8')); if (!body || typeof body !== 'object') continue;
          let host = ''; try { host = new URL(e.url).host; } catch {}
          const g = gqlOp(e);
          now.set(`${e.method} ${host}${routeOf(e.url)}${g ? ' ' + g.name : ''}`, body);
        }
        return { now, controls: await s.call('rlControls').catch(() => []) };
      } finally { await rec.stop().catch(() => {}); await guard.stop().catch(() => {}); }
    });
    const changes = [];
    for (const [key, body] of res.now) {
      if (!was.has(key)) { changes.push({ endpoint: key, change: 'new endpoint (not in the capture)' }); continue; }
      const d = diffShape(body, was.get(key));
      const added = d.filter((x) => x.k === 'missing').map((x) => x.at), gone = d.filter((x) => x.k === 'extra').map((x) => x.at), typed = d.filter((x) => x.k === 'type' || x.k === 'null').map((x) => x.msg);
      if (added.length || gone.length || typed.length) changes.push({ endpoint: key, change: [added.length ? `new fields: ${added.slice(0, 8).join(', ')}` : '', gone.length ? `fields gone: ${gone.slice(0, 8).join(', ')}` : '', typed.length ? `types changed: ${typed.slice(0, 4).join('; ')}` : ''].filter(Boolean).join(' · ') });
    }
    for (const key of was.keys()) if (!res.now.has(key)) changes.push({ endpoint: key, change: 'not called any more (or not on this load)' });
    const k2 = (c) => c.role + ' "' + c.name + '"';
    const nowSet = new Set(res.controls.map(k2)), wasSet = new Set(wasCtl.map(k2));
    const ctlAdded = [...nowSet].filter((x) => !wasSet.has(x)), ctlGone = [...wasSet].filter((x) => !nowSet.has(x));
    rows.push({ route: routeOf(kj.url), kit: rel(ctx.cwd, k), changes, ctlAdded: ctlAdded.slice(0, 20), ctlGone: ctlGone.slice(0, 20), compared: wasCtl.length > 0 });
  }
  const nAPI = rows.reduce((n, r) => n + r.changes.length, 0), nCtl = rows.reduce((n, r) => n + r.ctlAdded.length + r.ctlGone.length, 0);
  const headline = `${rows.length} page${rows.length === 1 ? '' : 's'} compared with ${rows.length === 1 ? 'its' : 'their'} capture: ${nAPI} API change${nAPI === 1 ? '' : 's'}, ${nCtl} control${nCtl === 1 ? '' : 's'} added or gone`;
  const dir = report(ctx, 'drift', path.basename(ctx.args[1]), { headline, rows }, [`# Drift: ${ctx.args[1]}`, '', 'Each captured page was opened again in the signed-in browser with the write guard on (nothing that changes data was sent), and what it loaded was compared with the capture.', '', `**${headline}**`, '',
    ...rows.flatMap((r) => [`## ${r.route}`, '', ...(r.changes.length ? r.changes.map((c) => `- \`${c.endpoint}\`: ${c.change}`) : ['- API: no change in the shapes it loaded']), r.compared ? (r.ctlAdded.length ? `- controls new on the original: ${r.ctlAdded.join(', ')}` : '- controls: none new') : '- controls: the capture has no accessibility tree to compare with', r.compared && r.ctlGone.length ? `- controls gone from the original: ${r.ctlGone.join(', ')}` : '', ''])]);
  return [`drift: ${headline}`, ...rows.flatMap((r) => [...r.changes.slice(0, 6).map((c) => `  ${r.route}  ${c.endpoint}: ${c.change}`), r.ctlAdded.length ? `  ${r.route}  new controls: ${r.ctlAdded.slice(0, 6).join(', ')}` : '', r.ctlGone.length ? `  ${r.route}  controls gone: ${r.ctlGone.slice(0, 6).join(', ')}` : ''].filter(Boolean)), `report ${rel(ctx.cwd, dir)}/REPORT.md`].join('\n');
}

// ---- seed --------------------------------------------------------------------------------------------------------
function seedCmd(ctx) {
  if (!ctx.args[1]) throw new Error('Usage: pilot rl seed KIT|SITE [--count N] [--seed N] [--out DIR]');
  const kits = projectKits(ctx, [ctx.args[1]]);
  if (!kits.length) throw new Error(`No clone kit or site capture at ${ctx.args[1]}`);
  const count = Math.max(1, Math.min(5000, Number(ctx.flags.count) || 20)), seed = Number(ctx.flags.seed) || 1;
  const out = path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? String(ctx.flags.out) : path.join(rlDir(ctx.cwd), 'seed'));
  ensureDir(out);
  const personalVals = new Set(); for (const k of kits) for (const [v] of accountValues(k)) personalVals.add(String(v).toLowerCase());
  const personal = (v) => personalVals.has(String(v).toLowerCase()) || /@/.test(v);
  const groups = new Map();
  for (const k of kits) {
    let names = []; try { names = fs.readdirSync(path.join(k, 'api', 'calls')).filter((f) => f.endsWith('.json')); } catch {}
    for (const f of names) {
      const c = safeJson(read(path.join(k, 'api', 'calls', f)));
      if (!c || !c.request || !/^GET$/i.test(c.request.method || '') || !c.response) continue;
      let body = c.response.body; if (typeof body === 'string') body = safeJson(body);
      if (!body || typeof body !== 'object') continue;
      for (const l of findLists(body)) {
        const key = `${routeOf(c.request.url)} ${l.at}`;
        const g = groups.get(key) || { endpoint: `GET ${routeOf(c.request.url)}`, at: l.at, items: [], counts: new Set() };
        g.items.push(...l.items.slice(0, 200)); l.counts.forEach((x) => g.counts.add(x));
        groups.set(key, g);
      }
    }
  }
  if (!groups.size) throw new Error('The capture holds no lists in its recorded API answers (pilot clone --reload records them).');
  const md = [`# Seed data`, '', `${groups.size} list${groups.size === 1 ? '' : 's'} found in the recorded API answers of ${kits.length} capture${kits.length === 1 ? '' : 's'}; ${count} made-up records each, random seed ${seed} (the same command writes the same data again).`, '',
    'Only the structure was taken from the capture: field names, types, formats, number ranges, how often a field is empty, and the values of enumerations. No other captured value is in these files.', ''];
  const files = [];
  let i = 0;
  for (const g of groups.values()) {
    const schema = inferSchema(g.items, { personal });
    const recs = generate(schema, { count, seed: seed + i * 7919, idBase: 1000 * (i + 1) });
    const name = slugify(`${g.endpoint.replace(/^GET /, '')}-${g.at === '(root)' ? 'items' : g.at}`, 60) + '.json';
    fs.writeFileSync(path.join(out, name), JSON.stringify(recs, null, 1));
    files.push(name);
    md.push(`## ${g.endpoint} · \`${g.at}\` → \`${name}\``, '', `From ${g.items.length} captured item${g.items.length === 1 ? '' : 's'}.${g.counts.size ? ` The original reports ${[...g.counts].map((x) => '`' + x + '`').join(', ')} beside this list: keep it equal to the number of records the endpoint returns.` : ''}`, '', ...describeSchema(schema), '');
    i++;
  }
  fs.writeFileSync(path.join(out, 'SEED.md'), md.join('\n'));
  report(ctx, 'seed', path.basename(ctx.args[1]), { headline: `${groups.size} list${groups.size === 1 ? '' : 's'}, ${count} records each`, files, out }, md);
  return [`seed: ${groups.size} list${groups.size === 1 ? '' : 's'}, ${count} made-up records each (seed ${seed})`, ...files.slice(0, 20).map((f) => '  ' + f), `files  ${rel(ctx.cwd, out)}/  (SEED.md says how each field was made)`, 'next   load them through the backend\'s own seed script; keep any count field beside a list equal to its length'].join('\n');
}

// ---- export ------------------------------------------------------------------------------------------------------
function exportCmd(ctx) {
  const task = loadTask(ctx, ctx.args[1]);
  const file = path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? String(ctx.flags.out) : path.join(rlDir(ctx.cwd), 'datasets', `${task.slug}.jsonl`));
  ensureDir(path.dirname(file));
  const obs = (st) => ({ url: st.before.url, title: st.before.title, screenshot: path.join(task.dir, st.screen), snapshot: read(path.join(task.dir, st.screen.replace(/\.jpg$/, '.txt'))) });
  const lines = task.steps.map((st) => ({ task: task.name, instruction: task.instruction, step: st.n, observation: obs(st), action: { type: st.action, target: st.target, ...(st.value !== undefined ? { value: st.secret ? null : st.value } : {}), ...(st.key ? { key: st.key } : {}), ...(st.url ? { url: st.url } : {}), ...(st.enter ? { enter: true } : {}) } }));
  lines.push({ task: task.name, instruction: task.instruction, step: task.steps.length + 1, observation: { url: task.final.url, title: task.final.title, screenshot: path.join(task.dir, 'final.jpg'), snapshot: read(path.join(task.dir, 'final.txt')) }, action: { type: 'done' } });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return `exported "${task.name}": ${lines.length} observation / action pairs (the last one is "done")\nfile   ${rel(ctx.cwd, file)}\neach line: task, instruction, step, observation { url, title, screenshot (path), snapshot (the page as text) }, action { type, target, value … }`;
}

// ---- status ------------------------------------------------------------------------------------------------------
function statusCmd(ctx) {
  const base = rlDir(ctx.cwd);
  let tasks = []; try { tasks = fs.readdirSync(path.join(base, 'tasks')).filter((n) => exists(path.join(base, 'tasks', n, 'task.json'))); } catch {}
  let reps = []; try { reps = fs.readdirSync(path.join(base, 'reports')).map((n) => safeJson(read(path.join(base, 'reports', n, 'report.json')))).filter(Boolean); } catch {}
  const last = (k) => reps.filter((r) => r.kind === k).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  const kits = projectKits(ctx);
  const line = (done, label, detail, next) => `  ${done ? '✓' : '·'} ${label.padEnd(13)} ${done ? detail : next}`;
  const env = envOf(ctx);
  if (env) {
    // the project already is an environment: nothing to build; the same checks, as an audit before each push
    const graded = reps.filter((r) => r.kind === 'replay' && r.envGrader).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    const linked = tasks.filter((n) => (safeJson(read(path.join(base, 'tasks', n, 'task.json'))) || {}).gradeKey).length;
    const reset = env.reset ? ` --reset "${env.reset}"` : ' --reset "CMD"';
    const g = graded && graded.envGrader, gv = g ? `${g.key}: ${rewardText(g.before)} untouched, ${rewardText(g.after)} after the replay` : '';
    const rows = [
      line(last('check'), 'check', last('check') && last('check').headline, `pilot rl check http://localhost:3000   (the ${env.words.length || 'built-in'} forbidden words, links out, personal data, the API documentation)`),
      line(last('consistency'), 'consistency', last('consistency') && last('consistency').headline, 'pilot rl consistency http://localhost:3000'),
      line(tasks.length, 'tasks', `${tasks.length} recorded, ${linked} linked to an environment task (--grade)`, `pilot rl task start NAME --grade TASK_KEY … pilot rl task stop   (${env.tasks.length} environment task${env.tasks.length === 1 ? '' : 's'} in grader/)`),
      line(graded, 'grader check', gv, `pilot rl replay TASK --url http://localhost:3000 --grade TASK_KEY${reset}`),
      line(last('determinism'), 'determinism', last('determinism') && `${last('determinism').name}: ${last('determinism').headline}`, `pilot rl determinism TASK --url http://localhost:3000${reset}`),
      line(last('parity'), 'parity', last('parity') && `${last('parity').name}: ${last('parity').headline}`, 'pilot rl parity TASK --live https://ORIGINAL --local http://localhost:3000'),
      line(last('states'), 'states', last('states') && last('states').headline, 'pilot rl states SITE --local http://localhost:3000   (needs a capture of the original)'),
      line(last('drift'), 'drift', last('drift') && last('drift').headline, 'pilot rl drift SITE   (needs a capture of the original)'),
    ];
    const nextRow = rows.find((r) => r.startsWith('  ·'));
    return [`RL environment: this project already is one (grader/ with ${env.tasks.length} task${env.tasks.length === 1 ? '' : 's'}${env.reset ? ` · reset: ${env.reset}` : ''} · ${env.words.length} forbidden words in its rules)`,
      'audit, in this order, before a push:', ...rows,
      nextRow ? `next   ${nextRow.replace(/^\s+·\s+\S+(\s\S+)?\s+/, '').trim()}` : 'every check has a report: run them again after each change', 'seed data only for a new area: pilot rl seed SITE · all commands: pilot rl help'].join('\n');
  }
  const rows = [
    line(kits.length, 'capture', `${kits.length} captured page${kits.length === 1 ? '' : 's'} in .pilot/`, 'capture the original: pilot site --states (scaffold skill), or pilot clone'),
    line(last('seed'), 'seed data', last('seed') && last('seed').headline, 'pilot rl seed SITE'),
    line(last('check'), 'check', last('check') && last('check').headline, 'pilot rl check http://localhost:PORT'),
    line(last('consistency'), 'consistency', last('consistency') && last('consistency').headline, 'pilot rl consistency http://localhost:PORT'),
    line(tasks.length, 'tasks', `${tasks.length}: ${tasks.slice(0, 6).join(', ')}`, 'pilot rl task start NAME … pilot rl task stop'),
    line(last('parity'), 'parity', last('parity') && `${last('parity').name}: ${last('parity').headline}`, 'pilot rl parity TASK --local http://localhost:PORT'),
    line(last('states'), 'states', last('states') && last('states').headline, 'pilot rl states SITE --local http://localhost:PORT'),
    line(last('determinism'), 'determinism', last('determinism') && `${last('determinism').name}: ${last('determinism').headline}`, 'pilot rl determinism TASK --url http://localhost:PORT --reset "CMD"'),
    line(last('drift'), 'drift', last('drift') && last('drift').headline, 'pilot rl drift SITE (from time to time)'),
  ];
  const nextRow = rows.find((r) => r.startsWith('  ·'));
  return [`RL environment (${rel(ctx.cwd, base)}/)`, ...rows, nextRow ? `next   ${nextRow.replace(/^\s+·\s+\S+(\s\S+)?\s+/, '').trim()}` : 'every step has a report: re-run parity and determinism after each change to the clone', 'all commands: pilot rl help'].join('\n');
}

export const commands = {
  async rl(ctx) {
    const a = ctx.args[0] || 'status';
    if (a === 'help') return USAGE;
    if (a === 'status') return statusCmd(ctx);
    if (a === 'task') {
      const b = ctx.args[1];
      if (b === 'start') return taskStart(ctx);
      if (b === 'stop') return taskStop(ctx);
      if (b === 'list' || !b) return taskList(ctx);
      throw new Error('Usage: pilot rl task start NAME | stop | list');
    }
    if (a === 'replay') return replayCmd(ctx);
    if (a === 'export') return exportCmd(ctx);
    if (a === 'parity') return parityCmd(ctx);
    if (a === 'determinism') return determinismCmd(ctx);
    if (a === 'check') return checkCmd(ctx);
    if (a === 'consistency') return consistencyCmd(ctx);
    if (a === 'states') return statesCmd(ctx);
    if (a === 'drift') return driftCmd(ctx);
    if (a === 'seed') return seedCmd(ctx);
    throw new Error(`Unknown: pilot rl ${a}\n${USAGE}`);
  },
};
