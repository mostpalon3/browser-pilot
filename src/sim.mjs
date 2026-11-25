// `pilot sim`: see the screens that cannot be reached for real. While it is on for a tab, nothing that could change
// data leaves that tab: every such request is answered here, in the browser's own network layer, from the best
// evidence there is (the server's own earlier answer, a recorded sibling resource, the fields a GraphQL operation
// asks for, the request itself). Every answer carries its source, and the page is watched for which fields it reads.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Recorder, gqlOp, redactBody, pathTemplate } from './net.mjs';
import { TELEMETRY_HOST, TELEMETRY_PATH } from './kitdocs.mjs';
import { ROOT, ensureDir, ensureConfig, hmac, sleep, safeJson } from './util.mjs';
import { isObj, clone, compileMatch, applyOps, parseAssign, mintLike, freshen, overlay, firstItem, unwrap, render, gqlSelection } from './simlib.mjs';

const SHIM = fs.readFileSync(path.join(ROOT, 'src/page/shim.js'), 'utf8');
// Where the shim keeps its state in the page: unguessable for the page, but the same for every daemon run and for the
// extension (both know the pairing key), so whoever is left can tell a simulated page to stop sending.
export const KEY = '__bp' + hmac(ensureConfig().token, 'shim').slice(0, 12);
export const HDR = 'x-browser-pilot';
const TYPES = ['XHR', 'Fetch', 'Document', 'Ping', 'Other', 'EventSource'];
const BEAT_MS = 2000, DEAD_MS = 7000;
const READ = /^(GET|HEAD|OPTIONS)$/;
const PAY = /card|cvc|cvv|^number$|exp(iry|_?month|_?year)?$|ssn|account_?number|routing|iban|^pin$|security_?code/i;
const UPKEEP = /(^|\/)(oauth2?|token|refresh|renew|csrf|xsrf|session|auth|login|keep-?alive)(\/|$|[?_-])/i;
const hdr = (h, name) => { for (const k of Object.keys(h || {})) if (k.toLowerCase() === name) return h[k]; return undefined; };
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
/** Would a browser accept this answer to a CORS preflight? (status, the origin, the method, every header that was asked for) */
function preflightPasses(status, headers, origin, method, wanted) {
  if (!(status >= 200 && status <= 299)) return false;
  const h = (n) => { const e = (headers || []).find((x) => String(x.name).toLowerCase() === n); return e ? String(e.value) : ''; };
  const list = (v) => v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const from = h('access-control-allow-origin').trim();
  if (from !== '*' && from !== origin) return false;
  const methods = list(h('access-control-allow-methods'));
  if (!/^(GET|HEAD|POST)$/.test(method) && !methods.includes(method.toLowerCase()) && !methods.includes('*')) return false;
  const allowed = list(h('access-control-allow-headers'));
  return list(wanted).every((w) => allowed.includes(w) || allowed.includes('*'));
}
const one = (v) => String(v).split('\n')[0];

/** Request bodies go into a log on disk: card numbers and the like never do. */
function redactReq(text) {
  if (!text) return text;
  const t = redactBody(text), j = safeJson(t);
  if (j && typeof j === 'object') { (function go(o) { for (const k of Object.keys(o)) { if (PAY.test(k) && (o[k] === null || typeof o[k] !== 'object')) o[k] = '[redacted]'; else if (o[k] && typeof o[k] === 'object') go(o[k]); } })(j); return JSON.stringify(j); }
  return t.replace(/((?:^|&)[^=&]*(?:card|cvc|cvv|number|exp|ssn|account|routing|iban|pin)[^=&]*=)[^&]*/gi, '$1[redacted]');
}

/** A server does not send passwords or card numbers back; an echo of the request must not either. */
function dropSecrets(o) {
  if (o === null || typeof o !== 'object') return o;
  for (const k of Object.keys(o)) { if (/pass(word|wd)?|secret|cvc|cvv|ssn|otp|^pin$|card[-_]?number|security_?code/i.test(k) || (PAY.test(k) && typeof o[k] !== 'object')) delete o[k]; else dropSecrets(o[k]); }
  return o;
}

export class Sim {
  constructor(session, opts = {}) {
    this.s = session;
    this.opts = { shim: true, trace: true, ws: 'hold', restore: true, ttlMin: 60, ...opts };
    this.rules = []; this.log = []; this.known = []; this.byKey = new Map(); this.byPair = new Map(); this.learned = new WeakSet();
    this.minted = new Map(); this.objects = new Map(); this.children = new Map(); this.pending = new Map(); this.holding = new Map();
    this.gqlKinds = new Map(); this.asked = new Set(); this.offs = []; this.notes = []; this.sources = [];
    this.denied = new Map();    // "METHOD url" -> the server said no to the preflight of this request (and the page was told yes)
    this.counts = { passed: 0, sent: 0, frames: 0, beacons: 0, stripped: 0, preflights: 0, overruled: 0 }; this.beacons = new Map(); this.host = ''; this.cursor = 0; this.ruleSeq = 0; this.active = false; this.touched = Date.now(); this.started = Date.now();
  }

  // ---- lifecycle --------------------------------------------------------------------------------------------------
  async start() {
    try { return await this._start(); }
    catch (e) {
      // switching on failed half-way: the tab must not stay held, intercepted or marked as simulated
      const s = this.s; this.active = false; clearInterval(this.timer);
      for (const off of this.offs.splice(0)) { try { off(); } catch {} }
      await s.send('Fetch.disable').catch(() => {});
      if (this.ownRec && this.rec) await this.rec.stop().catch(() => {});
      if (s.state.sim === this) s.state.sim = null;
      s.holds = Math.max(0, s.holds - 1);
      throw e;
    }
  }
  async _start() {
    const s = this.s;
    if (s.state.guard) { await s.state.guard.stop().catch(() => {}); s.state.guard = null; }
    s.sticky = true; s.holds++;
    await s.enable('Page'); await s.enable('Runtime'); await s.enable('Log');
    try { this.startUrl = await s.eval('location.href'); this.host = new URL(this.startUrl).host; } catch {}
    this.rec = (s.state.flow && s.state.flow.rec) || s.state.rec || null;
    if (!this.rec) { this.rec = await new Recorder(s, { bodies: 'api' }).start(); this.ownRec = true; }
    this.offs.push(s.on('Network.responseReceived', (p) => this._refused(p)));
    if (this.opts.restore) this.saved = await this._snapshot().catch(() => null);
    await s.send('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
    this.offs.push(s.on('Fetch.requestPaused', (p, sid) => { this._paused(p, sid).catch((e) => this._oops(p, sid, e)); }, { children: true }));
    this.offs.push(s.on('Target.attachedToTarget', (p) => { this._attach(p).catch(() => {}); }, { children: true }));
    this.offs.push(s.on('Target.detachedFromTarget', (p) => { this.children.delete(p.sessionId); }, { children: true }));
    await s.send('Fetch.enable', { patterns: this._patterns() });
    this.active = true; s.state.sim = this;
    if (this.opts.shim) await this._shim(undefined, this);
    await s.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch((e) => { this.notes.push('frames from other sites and workers could not be attached, so their requests are NOT covered: ' + one(e.message)); });
    await sleep(300);   // children that already exist report in
    this.timer = setInterval(() => { this._beat().catch(() => {}); }, BEAT_MS);
    if (this.timer.unref) this.timer.unref();
    await s.call('markVisible').catch(() => {});
    return this;
  }

  _shimSource() { return SHIM.replace('__BP_KEY__', KEY).replace('__BP_CFG__', JSON.stringify({ beat: DEAD_MS, ws: this.opts.ws, trace: !!this.opts.trace, gates: this._gates() })); }
  _gates() { return this.rules.filter((r) => r.delay || r.hold).map((r) => ({ id: r.id, m: r.method, re: r.gate, has: r.has, ms: r.hold ? 0 : r.delay })); }
  async _shim(sid, holder) {
    const src = this._shimSource(), opt = sid ? { sessionId: sid } : {};
    if (holder.scriptId) await this.s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: holder.scriptId }, opt).catch(() => {});
    holder.scriptId = (await this.s.send('Page.addScriptToEvaluateOnNewDocument', { source: src }, opt)).identifier;
    await this.s.send('Runtime.evaluate', { expression: src, returnByValue: true }, opt).catch(() => {});
    holder.shim = true;
  }
  /** Cross-site frames and workers are separate targets: each gets the same interception before it runs a line of code. */
  async _attach(p) {
    const sid = p.sessionId, info = p.targetInfo || {}, send = (m, a) => this.s.send(m, a || {}, { sessionId: sid });
    const child = { type: info.type || 'target', url: info.url || '', covered: false, shim: false };
    try {
      if (!this.active) return;
      this.children.set(sid, child);
      try { await send('Fetch.enable', { patterns: this._patterns() }); child.covered = true; } catch (e) { child.error = one(e.message); }
      if (child.type === 'iframe' || child.type === 'page') {
        await send('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
        if (this.opts.shim) { await send('Page.enable').catch(() => {}); await this._shim(sid, child).catch(() => {}); }
      } else if (this.opts.shim) { await send('Runtime.evaluate', { expression: this._shimSource() }).then(() => { child.shim = true; }, () => {}); }
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => {});
    } finally { await send('Runtime.runIfWaitingForDebugger').catch(() => {}); }
  }
  _patterns() {
    const pats = TYPES.map((resourceType) => ({ urlPattern: '*', resourceType, requestStage: 'Request' }));
    if (this.rules.some((r) => r.needsResponse)) for (const resourceType of ['XHR', 'Fetch']) pats.push({ urlPattern: '*', resourceType, requestStage: 'Response' });
    return pats;
  }
  /** Rules changed: interception patterns and the in-page gates follow. */
  async _refresh() {
    const pats = this._patterns(), gates = JSON.stringify(this._gates());
    const set = `(() => { const S = globalThis[${JSON.stringify(KEY)}]; if (S) S.gates = ${gates}; })()`;
    for (const [sid, holder] of [[undefined, this], ...this.children]) {
      const opt = sid ? { sessionId: sid } : {};
      if (!sid || holder.covered) await this.s.send('Fetch.enable', { patterns: pats }, opt).catch(() => {});
      if (!holder.shim) continue;
      if (holder.scriptId) await this._shim(sid, holder).catch(() => {});
      await this.s.send('Runtime.evaluate', { expression: set }, opt).catch(() => {});
    }
  }

  /** Heartbeat + collect: keeps the page's dead-man switch quiet and brings back what the page read and held. */
  async _beat() {
    if (!this.active) return;
    if (this.s.closed) {   // debugging was cancelled or the tab went away: the page's own dead-man switch takes over
      this.active = false; clearInterval(this.timer); for (const off of this.offs) off();
      if (this.s.state.sim === this) this.s.state.sim = null;
      return;
    }
    if (this.opts.ttlMin && Date.now() - this.touched > this.opts.ttlMin * 60000) return this.stop({ keep: true, reason: `left on with no pilot command for ${this.opts.ttlMin} minutes` });
    if (!this.opts.shim) return;
    const expr = `(() => { const S = globalThis[${JSON.stringify(KEY)}]; if (!S) return ''; S.alive = Date.now(); S.beaten = true; return JSON.stringify({ reads: S.reads.splice(0), frames: S.frames.splice(0), n: S.n }); })()`;
    for (const [sid, holder] of [[undefined, this], ...this.children]) {
      if (!holder.shim) continue;
      let v;
      try { v = (await this.s.browser.cdp(this.s.tabId, 'Runtime.evaluate', { expression: expr, returnByValue: true }, sid ? { sessionId: sid, timeout: 8000 } : { timeout: 8000 })).result.value; } catch { continue; }
      if (v === '') { await this.s.browser.cdp(this.s.tabId, 'Runtime.evaluate', { expression: this._shimSource() }, sid ? { sessionId: sid } : {}).catch(() => {}); continue; }
      const d = safeJson(v);
      if (!d) continue;
      for (const [id, p, kind] of d.reads || []) { const e = this.log[id - 1]; if (e) e.reads[p] = kind; }
      for (const f of d.frames || []) { this.counts.frames++; if (this.log.filter((e) => e.action === 'frame held').length < 60) this._push({ method: 'WS', url: f.url, path: f.url, type: f.what, where: sid ? 'frame' : 'page', request: f.text === null ? `(${f.bytes} bytes, binary)` : redactReq(f.text), action: 'frame held', write: true, source: 'not sent: only keep-alive and subscribe frames pass', t: f.t }); }
      holder.refused = d.n ? d.n.refused : 0;
    }
  }

  async stop({ keep = false, reason = '' } = {}) {
    if (!this.active) return { restored: null };
    const s = this.s, out = { restored: null, reason };
    clearInterval(this.timer);
    await this._beat().catch(() => {});
    this.active = false;
    const all = [[undefined, this], ...this.children];
    const evalAll = async (expression) => { for (const [sid, h] of all) if (h.shim) await s.send('Runtime.evaluate', { expression }, sid ? { sessionId: sid } : {}).catch(() => {}); };
    const flag = (on, ended) => `(() => { const S = globalThis[${JSON.stringify(KEY)}]; if (S) { S.on = ${on}; S.ended = ${JSON.stringify(ended)}; } })()`;
    // From here on the page itself refuses writes; then nothing that is still paused may slip out when interception ends.
    await evalAll(flag(false, reason || 'ended'));
    for (const [k, v] of [...this.pending]) if (!READ.test(v.method)) await v.send('Fetch.failRequest', { requestId: k.split('|')[0], errorReason: 'Aborted' }).catch(() => {});
    this.pending.clear();
    if (!keep) {
      if (this.saved && !this.counts.sent) out.restored = await this._restore().catch((e) => ({ error: one(e.message) }));
      else if (this.counts.sent) out.restored = { skipped: `${this.counts.sent} request(s) were sent to the server on purpose, so browser storage was left as it is` };
      // reload while interception is still on: the old page cannot send anything on its way out
      const loaded = s.waitEvent('Page.loadEventFired', () => true, 20000).catch(() => null);
      const here = await s.eval('location.href').catch(() => '');
      // an address that carries an invented id is not handed to the server on the way out either: go back to where the simulation began
      const leave = this._tainted(here, '') && this.startUrl ? s.send('Page.navigate', { url: this.startUrl }) : s.send('Page.reload', {});
      out.url = this._tainted(here, '') && this.startUrl ? this.startUrl : here;
      await leave.then(() => loaded, () => {});
      s.ctx = null;
    }
    for (const [sid, h] of all) {
      const opt = sid ? { sessionId: sid } : {};
      if (h.scriptId) await s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: h.scriptId }, opt).catch(() => {});
      if (!sid || h.covered) await s.send('Fetch.disable', {}, opt).catch(() => {});
      await s.send('Network.setBypassServiceWorker', { bypass: false }, opt).catch(() => {});
    }
    if (!keep) await evalAll(`(() => { const S = globalThis[${JSON.stringify(KEY)}]; if (S && !S.ended) S.on = false; })()`);   // the fresh document is the live app again; one that was told it ended stays that way
    await s.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
    for (const off of this.offs) off();
    if (this.ownRec) await this.rec.stop().catch(() => {});
    s.state.sim = null; s.holds = Math.max(0, s.holds - 1);
    out.kept = keep;
    return out;
  }

  async _snapshot() {
    const j = safeJson(await this.s.eval(`(() => { const d = (st) => { const o = {}; try { for (let i = 0; i < st.length; i++) { const k = st.key(i); o[k] = st.getItem(k); } } catch (e) {} return o; }; return JSON.stringify({ origin: location.origin, l: d(localStorage), s: d(sessionStorage) }); })()`));
    const { cookies } = await this.s.send('Network.getCookies', {});
    return { ...j, cookies };
  }
  /** Put back what the page changed in the browser while it believed the simulated answers. */
  async _restore() {
    const w = this.saved, s = this.s;
    const origin = await s.eval('location.origin').catch(() => '');
    if (origin !== w.origin) return { skipped: `the tab is on ${origin} now, storage of ${w.origin} was not touched` };
    const n = await s.eval(`(() => { const w = ${JSON.stringify({ l: w.l, s: w.s })}; let n = 0; for (const [st, want] of [[localStorage, w.l], [sessionStorage, w.s]]) { const have = []; for (let i = 0; i < st.length; i++) have.push(st.key(i)); for (const k of have) if (!(k in want)) { st.removeItem(k); n++; } for (const k in want) if (st.getItem(k) !== want[k]) { try { st.setItem(k, want[k]); n++; } catch (e) {} } } return n; })()`);
    const now = new Set((await s.send('Network.getCookies', {})).cookies.map((c) => c.name + '|' + c.domain + '|' + c.path));
    let cookies = 0;
    for (const c of w.cookies) {
      if (now.has(c.name + '|' + c.domain + '|' + c.path)) continue;   // changed values are left alone: the server may have rotated them
      await s.send('Network.setCookie', { name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, expires: c.session ? undefined : c.expires }).then(() => { cookies++; }, () => {});
    }
    return { storage: n, cookies };
  }

  // ---- what is known about the real API ---------------------------------------------------------------------------
  _know(k) {
    let u; try { u = new URL(k.url); } catch { return; }
    if (k.body === null || typeof k.body !== 'object') return;
    const e = { method: k.method, origin: u.origin, pathname: u.pathname.replace(/\/+$/, '') || '/', tpl: pathTemplate(u.pathname), op: k.op, status: k.status || 200, body: k.body, from: k.from };
    this.known.push(e);
    if (this.known.length > 1500) this.known.splice(0, 300);
    let budget = 4000;
    const walk = (v, parent, d) => {
      if (v === null || typeof v !== 'object' || d > 8 || budget-- < 0) return;
      if (Array.isArray(v)) { for (const x of v.slice(0, 3)) walk(x, parent, d + 1); return; }
      for (const [key, x] of Object.entries(v)) {
        if (x !== null && x !== undefined) { if (!this.byKey.has(key)) this.byKey.set(key, x); if (!this.byPair.has(parent + '.' + key)) this.byPair.set(parent + '.' + key, x); }
        walk(x, key, d + 1);
      }
    };
    walk(k.body, '', 0);
  }
  /** Learn from what the server really answered in this tab (never from our own simulated answers). */
  learn() {
    for (const e of this.rec ? this.rec.entries.slice(-500) : []) {
      if (this.learned.has(e) || !e.body) continue;
      this.learned.add(e);
      if (!e.status || e.status >= 400 || hdr(e.resHeaders, HDR) || !/json/i.test(e.mime || '') || e.body.length > 3e6) continue;
      const body = safeJson(e.body.toString('utf8'));
      if (body === null) continue;
      const op = e.method === 'POST' ? gqlOp(e) : null;
      this._know({ method: e.method, url: e.url, status: e.status, body, op: op ? op.name : undefined, from: 'this tab' });
    }
  }
  /** Recorded calls of a clone kit, a site capture or a recorded flow. */
  loadKit(dir) {
    const dirs = [];
    if (fs.existsSync(path.join(dir, 'api', 'index.json'))) dirs.push(dir);
    for (const sub of ['routes', 'pages', 'kits']) { let names = []; try { names = fs.readdirSync(path.join(dir, sub)); } catch {} for (const n of names) if (fs.existsSync(path.join(dir, sub, n, 'api', 'index.json'))) dirs.push(path.join(dir, sub, n)); }
    let n = 0;
    for (const d of dirs) {
      for (const c of ((safeJson(fs.readFileSync(path.join(d, 'api', 'index.json'), 'utf8')) || {}).calls || []).slice(0, 800)) {
        if (c.sim || !c.status || c.status >= 400) continue;
        const j = safeJson((() => { try { return fs.readFileSync(path.join(d, c.file), 'utf8'); } catch { return ''; } })());
        if (!j || !j.response || j.response.body === undefined) continue;
        this._know({ method: c.method, url: c.url, status: c.status, body: j.response.body, op: c.op, from: path.basename(d) }); n++;
      }
    }
    if (!dirs.length) throw new Error(`No recorded API calls under ${dir} (expected a clone kit, a site capture or a recorded flow with api/index.json).`);
    this.sources.push({ dir, calls: n });
    return n;
  }

  // ---- rules ------------------------------------------------------------------------------------------------------
  addRule(match, flags = {}) {
    const m = compileMatch(match), list = (v) => (v === undefined || v === true ? [] : Array.isArray(v) ? v : [v]).map(String);
    const keep = ['status', 'body', 'from-call', 'echo', 'set', 'del', 'empty', 'merge', 'delay', 'hold', 'fail', 'send-to-server', 'trace', 'once', 'name'];
    const r = { id: ++this.ruleSeq, text: String(match).trim(), flags: Object.fromEntries(Object.entries(flags).filter(([k]) => keep.includes(k))), method: m.method, test: m.test, gate: m.gate, has: m.has, hits: 0, ops: [], name: flags.name && flags.name !== true ? String(flags.name) : undefined };
    for (const a of list(flags.set)) r.ops.push({ op: 'set', ...parseAssign(a) });
    for (const p of list(flags.del)) r.ops.push({ op: 'del', path: p });
    if (flags.empty) r.ops.push({ op: 'empty', path: flags.empty === true ? null : String(flags.empty) });
    if (flags.merge && flags.merge !== true) { const v = safeJson(String(flags.merge)); if (!isObj(v)) throw new Error('--merge needs a JSON object, e.g. --merge \'{"user":{"plan":"pro"}}\''); r.ops.push({ op: 'merge', value: v }); }
    if (flags.status && flags.status !== true) { r.status = Number(flags.status); if (!(r.status >= 100 && r.status < 600)) throw new Error('--status needs an HTTP status code'); }
    if (flags.body !== undefined && flags.body !== true) {
      let t = String(flags.body);
      if (t.startsWith('@')) { const f = path.resolve(this.opts.cwd || process.cwd(), t.slice(1)); t = fs.readFileSync(f, 'utf8'); r.bodyFrom = 'file ' + path.basename(f); }
      const j = safeJson(t); r.body = j === null && t.trim() !== 'null' ? t : j;
    }
    if (flags['from-call'] && flags['from-call'] !== true) {
      const f = path.resolve(this.opts.cwd || process.cwd(), String(flags['from-call'])), j = safeJson(fs.readFileSync(f, 'utf8'));
      if (!j || !j.response) throw new Error(`${f} is not a recorded call (expected a file from a kit's api/calls/)`);
      r.body = j.response.body; r.status = r.status || j.response.status; r.bodyFrom = 'recorded call ' + path.basename(f);
    }
    r.echo = !!flags.echo; r.fail = !!flags.fail; r.send = !!flags['send-to-server']; r.trace = !!flags.trace; r.once = !!flags.once; r.hold = !!flags.hold;
    r.delay = flags.delay && flags.delay !== true ? Math.min(600000, Number(flags.delay) || 0) : 0;
    r.respond = r.status !== undefined || r.body !== undefined || r.echo;
    r.needsResponse = !r.respond && !r.fail && !r.send && (r.ops.length > 0 || r.trace);
    if (!r.respond && !r.fail && !r.send && !r.ops.length && !r.trace && !r.delay && !r.hold) throw new Error('This rule does nothing. Give it --status/--body/--from-call/--echo (answer here), --set/--del/--empty/--merge (change the answer), --delay/--hold, --fail, --trace or --send-to-server.');
    if ((r.delay || r.hold) && !this.opts.shim && !(r.method && READ.test(r.method))) throw new Error('--delay/--hold on a request that changes data needs the in-page shim (this simulation was started with --no-shim).');
    this.rules.push(r);
    return r;
  }
  _match(cx) { for (let i = this.rules.length - 1; i >= 0; i--) { const r = this.rules[i]; if ((!r.method || r.method === cx.method) && r.test(cx.u, cx.op)) return r; } return null; }
  ruleText(r) {
    const f = r.flags, bits = [];
    for (const [k, v] of Object.entries(f)) { if (k === 'name') continue; for (const x of Array.isArray(v) ? v : [v]) bits.push(x === true ? `--${k}` : `--${k} ${/^[\w./:=@-]+$/.test(String(x)) ? x : `'${String(x).replace(/'/g, `'\\''`)}'`}`); }
    return `pilot sim rule '${r.text}' ${bits.join(' ')}`;
  }

  // ---- the interception itself ------------------------------------------------------------------------------------
  _isWrite(method, op) {
    if (READ.test(method)) return false;
    if (op) { const k = op.hasText ? op.kind : this.gqlKinds.get(op.name) || op.kind; return k !== 'query' && k !== 'subscription'; }
    return true;
  }
  _tainted(url, body) {
    if (!this.minted.size) return null;
    let hay = url; try { hay = decodeURIComponent(url); } catch {}
    hay += '\n' + (body || '');
    for (const tok of this.minted.keys()) {
      if (/^\d+$/.test(tok) ? new RegExp('(^|[^0-9.])' + tok + '([^0-9]|$)').test(hay) : hay.includes(tok)) return tok;
    }
    return null;
  }
  _taintedHeaders(h) {
    if (!this.minted.size) return [];
    const toks = [...this.minted.keys()].filter((t) => t.length >= 8 && !/^\d+$/.test(t));
    return toks.length ? Object.keys(h || {}).filter((k) => !/^(referer|cookie)$/i.test(k) && toks.some((t) => String(h[k]).includes(t))) : [];
  }
  /** Something went wrong in here: a write still must not leave. */
  _refusedBy(method, url) {
    const k = method + ' ' + url, v = this.denied.get(k);
    if (v && Date.now() - v.t > 60000) { this.denied.delete(k); return null; }
    return v || null;
  }
  /**
   * A CORS preflight: the browser asking the server whether the request behind it may be sent at all. A request that
   * is answered here never reaches the server, so the server's answer to that question must not decide whether the
   * page gets its answer.
   *  - The request is certain to be held (PUT, PATCH, DELETE, or it carries an id invented here): the question is
   *    answered here as well. Nothing about the request leaves the tab, not even that it was going to be made.
   *  - The method does not say (a POST can be a GraphQL query, a GET can have a rule): the server is asked. If it
   *    agrees, nothing is touched. If it refuses, the page is told yes and the refusal is remembered: the request
   *    that follows is answered here if it is one pilot answers, and refused, as the browser would have refused it,
   *    if it is one that would really be sent. A server never receives a request it said no to.
   */
  async _preflight(p, send, u, real) {
    const r = p.request, id = p.requestId, origin = hdr(r.headers, 'origin') || '', wanted = String(hdr(r.headers, 'access-control-request-headers') || '');
    const go = (extra) => send('Fetch.continueRequest', { requestId: id, ...extra }).catch(() => {});
    const yes = () => {
      const H = [['access-control-allow-origin', origin || '*'], ['access-control-allow-methods', real], ['access-control-max-age', '0'], ['vary', 'Origin'], [HDR, 'preflight']];
      if (origin) H.push(['access-control-allow-credentials', 'true']);
      if (wanted) H.push(['access-control-allow-headers', wanted]);
      if (hdr(r.headers, 'access-control-request-private-network')) H.push(['access-control-allow-private-network', 'true']);
      return send('Fetch.fulfillRequest', { requestId: id, responseCode: 204, responseHeaders: H.map(([name, value]) => ({ name, value })) }).catch(() => {});
    };
    if (p.responseStatusCode !== undefined || p.responseErrorReason) {     // the server's answer to a question that was passed on
      if (!p.responseErrorReason && preflightPasses(p.responseStatusCode, p.responseHeaders, origin, real, wanted)) return go();
      if (!this.active) return go();
      this.denied.set(real + ' ' + r.url, { t: Date.now(), status: p.responseErrorReason ? 'with a network error' : p.responseStatusCode });
      this.counts.overruled++;
      return yes();
    }
    if (!this.active) return go();
    const rule = this._match({ method: real, u, op: null });
    if (rule && rule.send) return go();                     // the user said this request may really be sent: then the server decides
    if (/^(PUT|PATCH|DELETE)$/.test(real) || this._tainted(r.url, '')) { this.counts.preflights++; return yes(); }
    return go({ interceptResponse: true });
  }
  _oops(p, sid, e) {
    const opt = sid ? { sessionId: sid } : {};
    this.notes.push(`internal error while handling ${p.request.method} ${short(p.request.url, 80)}: ${one(e.message)}`);
    if (READ.test(p.request.method)) this.s.send('Fetch.continueRequest', { requestId: p.requestId }, opt).catch(() => {});
    else this.s.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Failed' }, opt).catch(() => {});
  }
  async _paused(p, sid) {
    const opt = sid ? { sessionId: sid } : {}, send = (m, a) => this.s.send(m, a, opt), r = p.request, method = r.method, id = p.requestId;
    const go = () => send('Fetch.continueRequest', { requestId: id }).catch(() => {});
    let u; try { u = new URL(r.url); } catch { return go(); }
    if (!/^https?:$/.test(u.protocol)) return go();
    const asks = method === 'OPTIONS' && hdr(r.headers, 'access-control-request-method');
    if (asks) return this._preflight(p, send, u, String(asks).toUpperCase());
    if (p.responseStatusCode !== undefined || p.responseErrorReason) return this._response(p, send, u);
    const pk = id + '|' + (sid || '');
    this.pending.set(pk, { send, method });
    try {
      let body = r.postData;
      if (body === undefined && r.hasPostData) body = await send('Fetch.getRequestPostData', { requestId: id }).then((x) => (x.base64Encoded ? Buffer.from(x.postData, 'base64').toString('utf8') : x.postData), () => undefined);
      const op = method === 'POST' ? gqlOp({ postData: body }) : null;
      if (op && op.hasText) this.gqlKinds.set(op.name, op.kind);
      const cx = { p, send, method, u, url: r.url, body, req: safeJson(body, undefined), op, type: p.resourceType, where: sid ? (this.children.get(sid) || {}).type || 'frame' : 'page', headers: r.headers };
      if (!this.active) return READ.test(method) ? go() : send('Fetch.failRequest', { requestId: id, errorReason: 'Aborted' }).catch(() => {});
      // An Apollo persisted query sends only a hash. The protocol's own "I do not have it" makes the client send the text,
      // which says for certain whether it reads or writes.
      if (op && !op.hasText && op.persisted && op.kind === 'unknown' && !this.gqlKinds.has(op.name) && !this.asked.has(op.name)) {
        this.asked.add(op.name);
        return this._fulfil(cx, { status: 200, body: { errors: [{ message: 'PersistedQueryNotFound', extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' } }] }, tag: 'ask' });
      }
      const write = this._isWrite(method, op), rule = this._match(cx), taint = this._tainted(r.url, body);
      const here = rule && !(rule.needsResponse && !write && !taint);   // otherwise the rule acts when the server's answer comes back
      // The server said no to this request's preflight and the page was told yes, so that a request answered here still
      // gets its answer. One that would really be sent is refused here, exactly as the browser would have refused it.
      const no = this._refusedBy(method, r.url);
      if (no && !write && !taint && !(rule && (rule.respond || rule.fail || rule.hold))) {
        this._push({ ...this._base(cx), action: 'not sent', write: false, source: `the server does not allow this cross-origin request (its preflight came back ${no.status}): the page sees the network error it would see without pilot` });
        return send('Fetch.failRequest', { requestId: id, errorReason: 'AccessDenied' }).catch(() => {});
      }
      if (here) { rule.hits++; if (rule.once) this._drop(rule); }
      // analytics beacons are held too, but they are not part of any flow: counted, not listed
      if (!rule && write && (cx.type === 'Ping' || TELEMETRY_HOST.test(u.hostname) || (u.host !== this.host && TELEMETRY_PATH.test(u.pathname)))) {
        this.counts.beacons++; const bk = u.host + u.pathname; if (this.beacons.size < 40 || this.beacons.has(bk)) this.beacons.set(bk, (this.beacons.get(bk) || 0) + 1);
        return this._fulfil(cx, { status: 204, body: null, tag: 'beacon' });
      }
      if (rule && rule.send) { this.counts.sent++; this._push({ ...this._base(cx), action: 'SENT to the server', write, source: `rule ${rule.id} (--send-to-server)` }); return go(); }
      if (rule && rule.fail) { this._push({ ...this._base(cx), action: 'failed here', write, source: `rule ${rule.id} (--fail): the page sees a network error` }); return send('Fetch.failRequest', { requestId: id, errorReason: 'Failed' }).catch(() => {}); }
      if (!write && !taint) {
        if (!rule) {
          this.counts.passed++;
          const bad = this._taintedHeaders(r.headers);
          if (!bad.length) return go();
          // the address is real, only the credential was invented here: ask without it, so the server sees nothing made up
          if (!this.counts.stripped++) this._push({ ...this._base(cx), action: 'sent without the simulated credential', write: false, source: `the ${bad.join(', ')} header carried a value invented by an earlier answer`, note: 'this and later reads go out as an anonymous request: public data comes back real, private data is refused and needs a rule' });
          return send('Fetch.continueRequest', { requestId: id, headers: Object.entries(r.headers).filter(([k]) => !bad.includes(k)).map(([name, value]) => ({ name, value: String(value) })) }).catch(() => {});
        }
        if (rule.hold) { const e = this._push({ ...this._base(cx), action: 'on hold', write: false, source: `rule ${rule.id} (--hold): pilot sim release ${this.log.length + 1}` }); this.holding.set(e.n, { cx, rule }); this.pending.delete(pk); return; }
        if (rule.delay) await sleep(rule.delay);
        if (!rule.respond) return go();   // the server answers; the answer is changed on its way back (_response)
        const res = this._render(rule, cx);
        return this._answer(cx, res, false);
      }
      // A write, or a read that carries an id invented here: answered locally, never sent.
      let res;
      if (rule && rule.respond) res = this._render(rule, cx);
      else res = write ? this._synth(cx) : this._simRead(cx, taint);
      if (rule && rule.ops.length) { if (!isObj(res.body) && !Array.isArray(res.body)) res.body = {}; applyOps(res.body, rule.ops, (v) => render(v, cx, res.minted)); res.source += ` + rule ${rule.id}`; if (res.status === 204) res.status = 200; }
      if (no) res.note = [res.note, `the server itself does not allow this cross-origin request (its preflight came back ${no.status}): without pilot the page would have got a network error here, not an answer`].filter(Boolean).join(' · ');
      return this._answer(cx, res, write);
    } finally { this.pending.delete(pk); }
  }
  /** The server answered a read; a rule changes that answer (or just marks it so the page's reads are traced). */
  async _response(p, send, u) {
    const r = p.request, id = p.requestId, go = () => send('Fetch.continueRequest', { requestId: id }).catch(() => {});
    if (p.responseErrorReason || (p.responseStatusCode >= 300 && p.responseStatusCode < 400)) return go();
    const op = r.method === 'POST' ? gqlOp({ postData: r.postData }) : null;
    const cx = { p, send, method: r.method, u, url: r.url, body: r.postData, req: safeJson(r.postData, undefined), op, type: p.resourceType, where: 'page', headers: r.headers };
    const rule = this._match(cx);
    if (!rule || !rule.needsResponse || this._isWrite(r.method, op)) return go();
    const rb = await send('Fetch.getResponseBody', { requestId: id }).catch(() => null);
    const json = rb ? safeJson(rb.base64Encoded ? Buffer.from(rb.body, 'base64').toString('utf8') : rb.body) : null;
    if (json === null || typeof json !== 'object') { if (rule.ops.length) this._push({ ...this._base(cx), action: 'left as the server sent it', write: false, status: p.responseStatusCode, source: `rule ${rule.id} matched, but the answer is not JSON` }); return go(); }
    rule.hits++;
    if (rule.once) this._drop(rule);
    const minted = [], before = rule.ops.length ? JSON.stringify(json) : '';
    applyOps(json, rule.ops, (v) => render(v, cx, minted));
    const changed = rule.ops.length && JSON.stringify(json) !== before;
    const e = this._push({ ...this._base(cx), action: rule.ops.length ? (changed ? 'answer changed' : 'answer unchanged (the rule had nothing to change)') : 'traced', write: false, status: p.responseStatusCode, source: `the server's own answer${rule.ops.length ? ` + rule ${rule.id}` : ''}`, body: json, ops: rule.ops.length ? rule.ops : undefined });
    this._mint(minted, json, e);
    const H = (p.responseHeaders || []).filter((h) => !/^(content-length|content-encoding|transfer-encoding|access-control-expose-headers)$/i.test(h.name));
    const exp = (p.responseHeaders || []).find((h) => /^access-control-expose-headers$/i.test(h.name));
    H.push({ name: 'access-control-expose-headers', value: (exp ? exp.value + ', ' : '') + HDR }, { name: HDR, value: `${changed ? 'sim' : 'trace'} ${e.n}` });
    return send('Fetch.fulfillRequest', { requestId: id, responseCode: p.responseStatusCode, responseHeaders: H, body: Buffer.from(JSON.stringify(json)).toString('base64') }).catch(() => {});
  }
  _drop(rule) { this.rules = this.rules.filter((x) => x !== rule); this._refresh().catch(() => {}); }
  _base(cx) { return { method: cx.method, url: cx.url, path: cx.u.pathname + cx.u.search, host: cx.u.host, op: cx.op ? `${cx.op.kind} ${cx.op.name}` : undefined, type: cx.type, where: cx.where, request: cx.body ? short(redactReq(cx.body), 4000) : undefined }; }
  _push(e) {
    const x = { n: this.log.length + 1, t: Date.now(), reads: {}, ...e };
    if (x.body !== null && typeof x.body === 'object') { const t = JSON.stringify(x.body); x.body = t.length > 200000 ? `(${t.length} characters, not kept)` : safeJson(redactReq(t), null); }   // the log goes to disk
    this.log.push(x); return x;
  }
  _mint(minted, body, e) { for (const tok of minted) { const k = String(tok); if (k.length >= 6) { this.minted.set(k, e.n); this.objects.set(k, body); } } if (minted.length) e.minted = minted; }
  _answer(cx, res, write) {
    let note = res.note;
    if (cx.type === 'Document') {
      res = { ...res, status: 204, body: null, source: 'no content', grade: 'unknown' };
      note = write ? 'a full-page form post: the next page would be rendered by the server, so it cannot be produced here (the tab stays where it is)'
        : `this address carries an id that only exists in the simulation, so loading it would hand that id to the server; the tab stays where it is. Open the address without it, or allow it knowingly: pilot sim rule 'GET ${cx.u.pathname}*' --send-to-server`;
    }
    if (write && !res.rule && UPKEEP.test(cx.u.pathname)) note = (note ? note + '; ' : '') + 'looks like sign-in/session upkeep: if the app signs itself out, run `pilot sim off` (it restores the session) and start again';
    const e = this._push({ ...this._base(cx), action: write ? 'not sent, answered here' : 'answered here', write, status: res.status, source: res.source, grade: res.grade, note, body: res.body === undefined ? null : res.body });
    this._mint(res.minted || [], res.body, e);
    return this._fulfil(cx, { status: res.status, body: res.body, tag: `sim ${e.n}` });
  }
  _fulfil(cx, { status, body, tag }) {
    const origin = hdr(cx.headers, 'origin'), text = body === null || body === undefined || status === 204 ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    const H = [['content-type', typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8'], ['cache-control', 'no-store'], ['access-control-allow-origin', origin || '*'], ['access-control-expose-headers', HDR], [HDR, tag]];
    if (origin) H.push(['access-control-allow-credentials', 'true'], ['vary', 'Origin']);
    return cx.send('Fetch.fulfillRequest', { requestId: cx.p.requestId, responseCode: status, responseHeaders: H.map(([name, value]) => ({ name, value })), body: Buffer.from(text).toString('base64') }).catch(() => {});
  }
  _render(rule, cx) {
    const minted = [];
    let body = rule.echo ? (isObj(cx.req) ? dropSecrets(clone(cx.req)) : {}) : clone(rule.body);
    if (rule.echo && body.id === undefined) body.id = '$id';
    const status = rule.status || 200;
    if (body === undefined) body = status === 204 || status === 304 ? null : {};
    body = render(body, cx, minted);
    return { status, body, minted, rule: true, grade: 'given', source: `rule ${rule.id}${rule.echo ? ' (--echo: the request body + an id)' : rule.bodyFrom ? ` (${rule.bodyFrom})` : rule.body === undefined ? ` (status ${status}, empty body)` : ''}` };
  }
  /** A read whose URL carries an id that only exists here. */
  _simRead(cx, tok) {
    const obj = this.objects.get(tok), inPath = cx.u.pathname.split('/').some((seg) => { try { return decodeURIComponent(seg) === tok; } catch { return seg === tok; } });
    if (obj !== undefined && obj !== null && inPath) return { status: 200, body: clone(obj), minted: [], grade: 'inferred', source: `the simulated object itself (what request #${this.minted.get(tok)} was answered with)` };
    return { status: 404, body: {}, minted: [], grade: 'unknown', source: 'nothing is known for an id that only exists in this simulation', note: `give it an answer: pilot sim rule '${cx.method} ${cx.u.pathname.replace(tok, '*')}' --body '{…}'` };
  }
  /** The answer to a write that is not sent, from the best evidence there is. grade: recorded > inferred > guess. */
  _synth(cx) {
    const { method, u, op, req } = cx;
    this.learn();
    const mine = (k) => k.origin === u.origin && k.status < 300;
    const same = this.known.filter((k) => mine(k) && k.method === method && (op ? k.op === op.name : !k.op && k.tpl === pathTemplate(u.pathname))).pop();
    if (same) return { status: same.status, body: clone(same.body), minted: [], grade: 'recorded', source: `recorded: the server's own earlier answer to this ${op ? 'operation' : 'endpoint'} (${same.from})`, note: 'replayed as recorded, so ids in it are those of the earlier call' };
    if (op) {
      const sel = op.hasText ? gqlSelection(op.query, op.name) : null;
      if (!sel) return { status: 200, body: { data: null }, minted: [], grade: 'guess', source: 'empty: a GraphQL operation sent without its text, so its fields cannot be read', note: 'record the real operation once, or give the answer: pilot sim rule \'op:' + op.name + '\' --body \'{"data":{…}}\'' };
      const minted = [], stats = { known: 0, nul: 0 }, vars = isObj(op.variables) ? { ...op.variables, ...(isObj(op.variables.input) ? op.variables.input : {}) } : {};
      const data = this._gqlBuild(sel, '', 1, minted, vars, stats);
      return { status: 200, body: { data }, minted, grade: 'inferred', source: `selection: exactly the fields this operation asks for (${stats.known} values taken from recorded objects or the request, ${stats.nul} unknown → null)` };
    }
    if (method === 'DELETE') return { status: 204, body: null, minted: [], grade: 'guess', source: 'default for DELETE: 204, no body' };
    const p = u.pathname.replace(/\/+$/, '') || '/', gets = this.known.filter((k) => mine(k) && k.method === 'GET' && !k.op);
    const at = (pn) => gets.filter((k) => k.pathname === pn).pop() || gets.filter((k) => k.tpl === pathTemplate(pn) && /:id/.test(k.tpl)).pop();
    let sib = null;
    if (method === 'POST') {
      const member = gets.filter((k) => k.pathname.startsWith(p + '/') && !k.pathname.slice(p.length + 1).includes('/') && isObj(k.body)).pop();
      if (member) sib = { obj: clone(member.body), idFrom: member.pathname.slice(p.length + 1), fresh: true, what: `GET ${member.tpl} (a recorded member of this collection)` };
      if (!sib) { const coll = at(p), it = coll ? firstItem(coll.body) : null; if (it) sib = { obj: clone(it.item), fresh: true, what: `an item of GET ${coll.tpl}${it.at ? ` (.${it.at})` : ''}` }; }
      if (!sib) for (let cut = 1; cut <= 2; cut++) { const segs = p.split('/').filter(Boolean); if (segs.length - cut < 1) break; const k = at('/' + segs.slice(0, -cut).join('/')); if (k && isObj(k.body)) { sib = { obj: clone(k.body), fresh: false, what: `GET ${k.tpl} (the resource this request acts on)` }; break; } }
    } else { const k = at(p); if (k && isObj(k.body)) sib = { obj: clone(k.body), fresh: false, what: `GET ${k.tpl} (the resource being changed)` }; }
    if (sib) {
      const minted = sib.fresh ? freshen(sib.obj, sib.idFrom) : [], n = overlay(sib.obj, req);
      return { status: 200, body: sib.obj, minted, grade: 'inferred', source: `sibling: shaped like ${sib.what}${n ? `, ${n} field${n === 1 ? '' : 's'} taken from the request` : ''}${minted.length ? ', new id' : ''}` };
    }
    if (isObj(req)) { const minted = [], body = dropSecrets(clone(req)); if (body.id === undefined) { body.id = crypto.randomBytes(8).toString('hex'); minted.push(body.id); } return { status: 200, body, minted, grade: 'guess', source: 'echo: the request body plus an id (nothing recorded for this endpoint or a sibling)' }; }
    return { status: 200, body: {}, minted: [], grade: 'guess', source: 'empty object: nothing recorded to go by' };
  }
  _gqlBuild(sel, parent, depth, minted, vars, stats) {
    const out = {};
    for (const [alias, f] of Object.entries(sel)) {
      const pair = this.byPair.get(parent + '.' + f.name), sample = pair !== undefined ? pair : this.byKey.get(f.name);
      if (f.sel) {
        if (/errors?$/i.test(f.name) && depth > 1) { out[alias] = Array.isArray(sample) || /s$/i.test(f.name) ? [] : null; continue; }   // the success path has none
        const child = this._gqlBuild(f.sel, f.name, depth + 1, minted, vars, stats);
        out[alias] = Array.isArray(sample) ? [child] : child;
      } else if (/^(id|_id|uuid|guid)$/i.test(f.name) && (depth <= 3 || sample === undefined)) { const v = mintLike(typeof sample === 'object' ? null : sample); minted.push(v); out[alias] = v; stats.known++; }
      else if (vars[f.name] !== undefined && (vars[f.name] === null || typeof vars[f.name] !== 'object')) { out[alias] = vars[f.name]; stats.known++; }
      else if (sample !== undefined && (sample === null || typeof sample !== 'object')) { out[alias] = sample; stats.known++; }
      else { out[alias] = null; stats.nul++; }
    }
    return out;
  }
  /** After the first simulated answer, a refusal by the real server is the next thing that needs an answer. */
  _refused(p) {
    if (!this.active || !this.log.length || !p.response || p.response.status < 400 || !/^(XHR|Fetch)$/.test(p.type || '')) return;
    if (hdr(p.response.headers, HDR)) return;
    let u; try { u = new URL(p.response.url); } catch { return; }
    const key = u.pathname;
    if (this.log.some((e) => e.action === 'refused by the server' && e.pathOnly === key) || this.log.filter((e) => e.action === 'refused by the server').length >= 30) return;
    this._push({ method: '', url: p.response.url, path: u.pathname + u.search, pathOnly: key, host: u.host, type: p.type, where: 'page', action: 'refused by the server', write: false, status: p.response.status, source: 'the real server', note: p.response.status === 401 || p.response.status === 403 ? 'this account is not allowed to have it: its data cannot be captured, only shaped from what the page reads' : undefined });
  }
  release(n) {
    const list = n === 'all' || n === undefined ? [...this.holding.keys()] : [Number(n)];
    let done = 0;
    for (const k of list) {
      const h = this.holding.get(k); if (!h) continue;
      this.holding.delete(k); done++;
      const e = this.log[k - 1];
      if (h.rule.respond) { const res = this._render(h.rule, h.cx); this._mint(res.minted, res.body, e); e.action = 'answered here (after a hold)'; e.status = res.status; e.body = res.body; this._fulfil(h.cx, { status: res.status, body: res.body, tag: `sim ${k}` }); }
      else { e.action = 'released to the server'; h.cx.send('Fetch.continueRequest', { requestId: h.cx.p.requestId }).catch(() => {}); }
    }
    const open = `(() => { const S = globalThis[${JSON.stringify(KEY)}]; if (S) for (const g of S.gates) S.open[g.id] = true; })()`;
    for (const [sid, h] of [[undefined, this], ...this.children]) if (h.shim) this.s.send('Runtime.evaluate', { expression: open }, sid ? { sessionId: sid } : {}).catch(() => {});
    return done;
  }

  // ---- reporting --------------------------------------------------------------------------------------------------
  errorsAfter(e) { return this.s.console.filter((l) => l.t >= e.t - 50 && l.t < e.t + 4000 && /error|exception/.test(l.level)).map((l) => short(one(l.text), 160)).filter((x, i, a) => a.indexOf(x) === i).slice(0, 3); }
  line(e, full = false) {
    const what = e.method === 'WS' ? `${e.type} frame → ${short(e.url, 70)}` : `${e.method ? e.method + ' ' : ''}${e.host && e.host !== this.host ? e.host : ''}${short(e.path || '', 90)}${e.op ? ` (${e.op})` : ''}`;
    const L = [`sim #${e.n}  ${what}${e.where && e.where !== 'page' ? `  [from ${/^[aeiou]/.test(e.where) ? 'an' : 'a'} ${e.where.replace('_', ' ')}]` : ''}`, `          ${e.action}${e.status ? ` → ${e.status}` : ''} · ${e.source}`];
    if (e.note) L.push(`          note: ${e.note}`);
    const found = Object.entries(e.reads).filter(([, k]) => k !== 'missing').map(([p]) => p), missing = Object.entries(e.reads).filter(([, k]) => k === 'missing').map(([p]) => p);
    if (found.length) L.push(`          the page read: ${short(found.slice(0, 30).join(', '), 400)}`);
    if (missing.length) L.push(`          looked for, not in the answer: ${short(missing.slice(0, 30).join(', '), 400)}`);
    const err = e.action === 'refused by the server' ? [] : this.errorsAfter(e);
    if (err.length) L.push(...err.map((x) => `          page error right after: ${x}`));
    if (full) {
      if (e.request) L.push('  request  ' + e.request);
      if (e.body !== undefined && e.body !== null) L.push('  answer   ' + short(JSON.stringify(e.body, null, 1), 6000).split('\n').join('\n           '));
      if (e.minted) L.push('  new ids  ' + e.minted.join(', ') + '   (a later request carrying one of these is answered here too)');
    }
    return L.join('\n');
  }
  /** What happened since the last report: appended to click/type/press so each action shows its consequences. */
  async brief() {
    this.touched = Date.now();
    if (this.cursor >= this.log.length) { await sleep(120); if (this.cursor >= this.log.length) return ''; }
    await sleep(450); await this._beat().catch(() => {});
    const fresh = this.log.slice(this.cursor); this.cursor = this.log.length;
    return '\n' + fresh.slice(0, 8).map((e) => this.line(e)).join('\n') + (fresh.length > 8 ? `\nsim       … ${fresh.length - 8} more: pilot sim log` : '');
  }
  coverage() {
    const kids = [...this.children.values()], frames = kids.filter((c) => c.type === 'iframe' || c.type === 'page'), workers = kids.filter((c) => c.type !== 'iframe' && c.type !== 'page');
    const bad = kids.filter((c) => !c.covered);
    const bits = ['this page', frames.length ? `${frames.length} frame${frames.length === 1 ? '' : 's'} from other sites` : '', workers.length ? `${workers.length} worker${workers.length === 1 ? '' : 's'}` : ''].filter(Boolean);
    return `${bits.join(' + ')} · service worker bypassed · ${this.opts.shim ? (this.opts.ws === 'pass' ? 'socket frames pass (--ws pass)' : 'socket frames held (keep-alives and subscriptions pass)') : 'NO in-page shim: socket frames are not held, no dead-man switch, no read tracing'}${bad.length ? `\n         NOT covered: ${bad.map((c) => `${c.type} ${short(c.url, 60)} (${c.error || 'unknown'})`).join('; ')}` : ''}`;
  }
  statusText() {
    this.learn();
    const w = this.log.filter((e) => e.write && /answered here/.test(e.action)).length, ch = this.log.filter((e) => /answer changed/.test(e.action)).length, ref = this.log.filter((e) => e.action === 'refused by the server').length;
    const eps = new Set(this.known.map((k) => k.method + ' ' + k.tpl + (k.op || ''))).size;
    const L = [`simulation ON for this tab, ${Math.round((Date.now() - this.started) / 60000)} min`,
      `  held     ${w} request${w === 1 ? '' : 's'} that would have changed data ${w === 1 ? 'was' : 'were'} answered here and never sent${this.counts.frames ? ` · ${this.counts.frames} socket frame${this.counts.frames === 1 ? '' : 's'} held` : ''}${this.counts.beacons ? ` · ${this.counts.beacons} analytics beacon${this.counts.beacons === 1 ? '' : 's'} held` : ''}${this.counts.sent ? ` · ${this.counts.sent} SENT on purpose (--send-to-server)` : ''}`,
      `  reads    ${this.counts.passed} passed to the server${this.counts.stripped ? ` (${this.counts.stripped} of them without a credential that was invented here)` : ' unchanged'}${ch ? ` · ${ch} answered by the server and changed by a rule` : ''}${ref ? ` · ${ref} refused by the server` : ''}`,
      ...(this.counts.preflights || this.counts.overruled ? [`  cors     ${this.counts.preflights} preflight${this.counts.preflights === 1 ? '' : 's'} of held requests answered here${this.counts.overruled ? ` · ${this.counts.overruled} time${this.counts.overruled === 1 ? '' : 's'} the server refused a preflight and a request answered here went ahead all the same (a request that would really be sent is still refused)` : ''}`] : []),
      `  covered  ${this.coverage()}`,
      `  knows    ${this.known.length} real answers (${eps} endpoints) from this tab${this.sources.length ? ' + ' + this.sources.map((x) => path.basename(x.dir)).join(', ') : ''}`,
      `  rules    ${this.rules.length}${this.rules.length ? ': ' + this.rules.map((r) => `#${r.id} ${r.text}${r.hits ? ` (×${r.hits})` : ''}`).join(' · ') : ''}`];
    if (this.holding.size) L.push(`  on hold  ${[...this.holding.keys()].map((n) => '#' + n).join(' ')}   → pilot sim release`);
    for (const n of this.notes.slice(-4)) L.push('  note     ' + n);
    return L.join('\n');
  }
  /** rules + log as files, so a simulated capture says exactly what it rests on and can be replayed. */
  save(dir) {
    ensureDir(dir);
    const rules = this.rules.map((r) => ({ match: r.text, flags: r.flags }));
    fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(rules, null, 1));
    fs.writeFileSync(path.join(dir, 'log.json'), JSON.stringify(this.log.map((e) => ({ ...e, pathOnly: undefined, errors: e.action === 'refused by the server' ? undefined : this.errorsAfter(e) })), null, 1));
    const grade = { recorded: 'recorded', inferred: 'inferred from recorded data', guess: 'a guess', given: 'given by a rule', unknown: 'unknown' };
    const L = ['# Simulated requests', '', 'These requests were answered inside the browser instead of by the server. Screens reached this way show how the client behaves **given these answers**; they are not proof of what the real server would send.',
      'Before building an API from an answer below, look at its source: `recorded` is the server\'s own data, `sibling`/`selection` have the right fields with borrowed values, `echo`/`empty` are placeholders.', '',
      '| # | request | outcome | source | the page read | looked for, missing |', '|---|---|---|---|---|---|',
      ...this.log.map((e) => `| ${e.n} | \`${e.method} ${short((e.path || e.url || '').replace(/\|/g, '/'), 60)}\`${e.op ? ' ' + e.op : ''} | ${e.action}${e.status ? ' → ' + e.status : ''} | ${(e.source || '').replace(/\|/g, '/')}${e.grade ? ` (**${grade[e.grade] || e.grade}**)` : ''} | ${Object.entries(e.reads).filter(([, k]) => k !== 'missing').map(([p]) => '`' + p + '`').slice(0, 14).join(' ')} | ${Object.entries(e.reads).filter(([, k]) => k === 'missing').map(([p]) => '`' + p + '`').slice(0, 14).join(' ')} |`), ''];
    if (this.rules.length) L.push('## Rules in force', '', 'Replay them with `pilot sim on --rules ' + path.join(path.basename(dir), 'rules.json') + '`, or one by one:', '', '```bash', ...this.rules.map((r) => this.ruleText(r)), '```', '');
    L.push('Full requests and answers: `log.json`.', '');
    fs.writeFileSync(path.join(dir, 'SIM.md'), L.join('\n'));
    return dir;
  }
  summary() {
    const sim = this.log.filter((e) => /answered here|answer changed/.test(e.action));
    return { requests: sim.map((e) => ({ n: e.n, method: e.method, path: e.path, op: e.op, action: e.action, status: e.status, source: e.source, grade: e.grade })), rules: this.rules.map((r) => this.ruleText(r)) };
  }
}

/** One line per simulated request, for kit documents. */
export function simCaveat(sum) {
  const g = sum.requests.filter((r) => r.grade === 'guess' || r.grade === 'unknown').length;
  return `This screen was captured while requests were being simulated (\`pilot sim\`): ${sum.requests.length} answer${sum.requests.length === 1 ? '' : 's'} came from the browser, not the server${g ? `, ${g} of them placeholders` : ''}. See \`sim/SIM.md\` for each one and its source before building an API from it.`;
}
