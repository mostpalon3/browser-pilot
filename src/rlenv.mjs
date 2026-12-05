// `pilot rl` in a codebase that already is an RL environment (the reference-clone template: a grader/ folder whose
// core.py loads grader/tasks/<key>/grader.py, a backend that exports its whole database at /api/v2/state and grades a
// task at POST /api/grade). What pilot reads from such a repository, and how it talks to its backend:
//   envOf        is this project such an environment: its reset script, the words its rules forbid, its task keys
//   apiFor       the backend's /api for the app at an address (the frontend proxies /api), or --api
//   stateSnap    the database as the state endpoint exports it; stateDiff the rows added, changed and removed
//   gradeEnv     the environment's own grader for a task key
//   openapiWords forbidden words in the API documentation, which the environment's grader reads
// Requests go only to the app's own address (or --api), with the caller's AUTH_KEY as the repo's grader sends it.
import fs from 'node:fs';
import path from 'node:path';
import { resolveProject } from './target.mjs';
import { safeJson } from './util.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const exists = (f) => { try { fs.statSync(f); return true; } catch { return false; } };

/** The words a repository's rules forbid on what users and API clients see ("Avoid implementation labels such as
 *  clone, mock, stub, …, "this build", and "out of scope" on those surfaces"). */
export function wordingList(md) {
  const m = /(?:avoid|never use|do not use|don't use)[^.]{0,80}?(?:labels|words|terms)[^.]{0,40}?such as\s+([\s\S]{3,600}?)(?:\s+on (?:those|these|any|public)\b|\.\s)/i.exec(String(md || ''));
  if (!m) return [];
  return [...new Set(m[1].replace(/\s+/g, ' ').split(/,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+/).map((w) => w.replace(/^[\s"'“”‘’`]+|[\s"'“”‘’`.]+$/g, '').trim().toLowerCase()).filter((w) => w.length >= 3 && w.length <= 40 && !/^(etc|such|the like)$/.test(w)))];
}

/** null, or what pilot knows about the environment this project is. */
export function envOf(ctx) {
  const r = resolveProject(ctx.cwd), root = r ? r.root : ctx.cwd;
  if (!exists(path.join(root, 'grader', 'core.py')) && !(ctx.flags.api && ctx.flags.api !== true)) return null;
  const pkg = safeJson(read(path.join(root, 'package.json'))) || {};
  const pm = exists(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm' : exists(path.join(root, 'yarn.lock')) ? 'yarn' : 'npm run';
  const rules = read(path.join(root, 'AGENTS.md')) + '\n' + read(path.join(root, 'CLAUDE.md'));
  const tasks = [];
  for (const where of ['tasks', 'staging', 'mcp']) {
    let names = []; try { names = fs.readdirSync(path.join(root, 'grader', where)); } catch {}
    for (const n of names) if (!n.startsWith('.') && exists(path.join(root, 'grader', where, n, 'grader.py'))) tasks.push({ key: n, where });
  }
  return { root, reset: pkg.scripts && pkg.scripts.reset ? `${pm} reset` : null, words: wordingList(rules), tasks, authKey: ctx.authKey || null, api: ctx.flags.api && ctx.flags.api !== true ? String(ctx.flags.api).replace(/\/$/, '') : null };
}

/** The instruction of an environment task, from its task.json when it has one of the usual fields. */
export function envTaskPrompt(env, key) {
  for (const where of ['tasks', 'staging', 'mcp']) {
    const j = safeJson(read(path.join(env.root, 'grader', where, key, 'task.json')));
    if (!j) continue;
    for (const k of ['prompt', 'instruction', 'task', 'query', 'description', 'goal']) if (typeof j[k] === 'string' && j[k].trim()) return j[k].trim();
  }
  return null;
}

async function call(env, api, p, { method = 'GET', body, timeout = 120000, max = 400e6 } = {}) {
  const headers = { accept: 'application/json' };
  if (env.authKey) headers.authorization = `Basic ${env.authKey}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(api + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal });
    const len = Number(res.headers.get('content-length') || 0);
    if (len > max) throw new Error(`the answer is ${Math.round(len / 1e6)} MB, more than pilot reads (${Math.round(max / 1e6)} MB)`);
    const text = await res.text();
    return { status: res.status, json: safeJson(text), text };
  } finally { clearTimeout(timer); }
}

/** The backend's /api for the app at `url`: its own origin + /api (the template's frontend proxies /api to the backend,
 *  and every port of its Docker image serves it), or what --api names. Nothing else is tried. Cached on the env. */
export async function apiFor(env, url) {
  if (env.api) return env.api;
  env.apis = env.apis || {};
  let origin = ''; try { origin = new URL(url).origin; } catch { return null; }
  if (origin in env.apis) return env.apis[origin];
  const cands = [origin + '/api'];
  let found = null;
  for (const c of cands) { try { const r = await call(env, c, '/health', { timeout: 4000 }); if (r.status < 500 && r.json) { found = c; break; } } catch {} }
  env.apis[origin] = found;
  return found;
}

/** The database as the environment exports it: { tables: { name: { pk: [cols], rows: [...] } } }. */
export async function stateSnap(env, api) {
  const r = await call(env, api, '/v2/state?scope=user');
  if (r.status === 404 || r.status === 401 || r.status === 403) throw new Error(`${api}/v2/state answered ${r.status}: it needs the environment's key. Set AUTH_KEY in the shell that runs pilot, as grader/runner.py uses it.`);
  if (r.status >= 400 || !r.json) throw new Error(`${api}/v2/state answered ${r.status}${r.json ? '' : ' without JSON'}`);
  const st = r.json.state && typeof r.json.state === 'object' ? r.json.state : r.json, schema = Array.isArray(r.json.schema) ? r.json.schema : [];
  const pks = new Map(schema.map((t) => [t.name, (t.columns || []).filter((c) => c.isPrimaryKey).map((c) => c.name)]));
  const tables = {};
  for (const [name, rows] of Object.entries(st)) if (Array.isArray(rows)) tables[name] = { pk: pks.get(name) || (rows[0] && 'id' in rows[0] ? ['id'] : []), rows };
  return { tables, at: new Date().toISOString() };
}

const keyOf = (pk, row) => (pk.length ? pk.map((c) => JSON.stringify(row[c])).join('|') : JSON.stringify(row));
/** Rows added, changed (with each changed column) and removed between two snapshots, table by table. */
export function stateDiff(a, b) {
  const out = [];
  for (const name of new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])) {
    const A = a.tables[name] || { pk: [], rows: [] }, B = b.tables[name] || { pk: A.pk, rows: [] }, pk = B.pk.length ? B.pk : A.pk;
    const am = new Map(A.rows.map((r) => [keyOf(pk, r), r])), bm = new Map(B.rows.map((r) => [keyOf(pk, r), r]));
    for (const [k, r] of bm) {
      const o = am.get(k);
      if (!o) { out.push({ table: name, op: 'insert', key: pk.length ? Object.fromEntries(pk.map((c) => [c, r[c]])) : null, row: r }); continue; }
      const changes = {};
      for (const c of new Set([...Object.keys(o), ...Object.keys(r)])) if (JSON.stringify(o[c]) !== JSON.stringify(r[c])) changes[c] = [o[c], r[c]];
      if (Object.keys(changes).length) out.push({ table: name, op: 'update', key: Object.fromEntries(pk.map((c) => [c, r[c]])), changes });
    }
    for (const [k, r] of am) if (!bm.has(k)) out.push({ table: name, op: 'delete', key: pk.length ? Object.fromEntries(pk.map((c) => [c, r[c]])) : null, row: r });
  }
  return out;
}
/** One line per table: "campaigns: 1 added, 2 changed". */
export function diffSummary(d) {
  const by = new Map();
  for (const x of d) { const c = by.get(x.table) || { insert: 0, update: 0, delete: 0 }; c[x.op]++; by.set(x.table, c); }
  return [...by].map(([t, c]) => `${t}: ${[c.insert && `${c.insert} added`, c.update && `${c.update} changed`, c.delete && `${c.delete} removed`].filter(Boolean).join(', ')}`);
}

/** The environment's own grader for a task key: { reward, metadata } or { error }. */
export async function gradeEnv(env, api, key, answer = '') {
  try {
    const r = await call(env, api, '/grade', { method: 'POST', body: { task_key: key, model_response: answer }, timeout: 120000 });
    if (r.status === 404 && r.json && /not found/i.test(r.json.detail || '') && !/^Not Found$/.test(r.json.detail)) return { error: `the environment has no task "${key}" (grader/tasks, grader/staging or grader/mcp)` };
    if (r.status === 404 || r.status === 401) return { error: `${api}/grade answered ${r.status}: it needs the environment's key (AUTH_KEY)` };
    if (r.status >= 400 || !r.json) return { error: `${api}/grade answered ${r.status}${r.json && r.json.detail ? ': ' + r.json.detail : ''}` };
    return { reward: Number(r.json.reward), metadata: r.json.metadata || {} };
  } catch (e) { return { error: String(e.message || e).split('\n')[0] }; }
}

/** Forbidden words in the API documentation (titles, summaries, descriptions, examples), with where each is. */
export async function openapiWords(env, api, words) {
  if (!words.length) return { findings: [], note: 'the repository lists no forbidden words' };
  let r; try { r = await call(env, api, '/openapi.json', { timeout: 30000 }); } catch (e) { return { findings: [], note: `could not read ${api}/openapi.json: ${String(e.message).split('\n')[0]}` }; }
  if (r.status === 404 || r.status === 401) return { findings: [], note: `${api}/openapi.json answered ${r.status}: set AUTH_KEY to include the API documentation` };
  if (!r.json) return { findings: [], note: `${api}/openapi.json answered ${r.status} without JSON` };
  const re = new RegExp('\\b(' + words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|') + ')\\b', 'i');
  const findings = [];
  (function walk(o, at, depth) {
    if (findings.length >= 80 || depth > 14 || !o) return;
    if (Array.isArray(o)) { o.forEach((v, i) => walk(v, `${at}[${i}]`, depth + 1)); return; }
    if (typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      const p = at ? `${at}.${k}` : k;
      if (typeof v === 'string' && /^(title|summary|description|example|x-.*)$/i.test(k)) { const m = v.match(re); if (m) findings.push({ at: p, word: m[0], text: v.replace(/\s+/g, ' ').slice(0, 140) }); }
      else if (k === 'examples' || k === 'example') { const s = JSON.stringify(v); const m = s && s.match(re); if (m) findings.push({ at: p, word: m[0], text: s.slice(0, 140) }); }
      else if (v && typeof v === 'object') walk(v, p, depth + 1);
    }
  })(r.json, '', 0);
  return { findings, note: '' };
}
