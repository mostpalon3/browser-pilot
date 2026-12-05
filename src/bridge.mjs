// Browser transports + per-tab sessions.
//   ExtBrowser: the Browser Pilot extension long-polls us (works in the user's real, signed-in profile).
//   CdpBrowser: direct DevTools websocket (a browser started with --remote-debugging-port; used by tests / headless).
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hmac, readBody, sleep, timeout, safeJson, ROOT } from './util.mjs';
import { Workspace, keepsTabs } from './tabs.mjs';

const POLL_MS = 20000;
const INTERNAL = /^(chrome|brave|edge|about|devtools|chrome-extension|chrome-untrusted|view-source):/i;
export const isInternalUrl = (u) => !u || INTERNAL.test(u);

let LIB = null;
export function pageLib() {
  if (!LIB) LIB = ['shared.js', 'lib.js', 'analyze.js', 'flow.js', 'ir.js', 'qa.js', 'rl.js'].map((f) => fs.readFileSync(path.join(ROOT, 'src/page', f), 'utf8')).join('\n;\n');
  return LIB;
}

class ExtBrowser {
  constructor(bridge, id, n) {
    this.bridge = bridge; this.id = id; this.short = 'b' + n; this.kind = 'extension';
    this.info = {}; this.queue = []; this.pending = new Map(); this.waiter = null; this.lastSeen = 0; this.auth = null;
  }
  // Connected = a long-poll from the extension is open right now, or one ended a moment ago and the next is on its way.
  get connected() { return !!this.waiter || Date.now() - this.lastSeen < 4000; }
  _gone() { this.waiter = null; this.lastSeen = 0; }
  get name() { return (this.info.label ? this.info.label + ' · ' : '') + (this.info.name || 'Browser'); }
  get lastFocus() { return this.info.lastFocus || 0; }

  request(cmd, ms = 60000) {
    const id = ++this.bridge.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${cmd.method || cmd.api || cmd.type} timed out after ${ms}ms`)); }, ms);
      this.pending.set(id, { resolve, reject, timer });
      this.queue.push({ id, ...cmd });
      this._flush();
    });
  }
  _flush() { if (this.waiter && this.queue.length) { const w = this.waiter; this.waiter = null; w(this.queue.splice(0)); } }
  _poll() {
    if (this.waiter) this.waiter([]);
    if (this.queue.length) return Promise.resolve(this.queue.splice(0));
    return new Promise((resolve) => {
      const t = setTimeout(() => { if (this.waiter === done) { this.waiter = null; resolve([]); } }, POLL_MS);
      const done = (cmds) => { clearTimeout(t); resolve(cmds); };
      this.waiter = done;
    });
  }
  _result(msg) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id); clearTimeout(p.timer);
    msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error || 'command failed'));
  }
  _reset() { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('browser reconnected')); } this.pending.clear(); this.queue = []; }

  cdp(tabId, method, params, opts = {}) { return this.request(opts.sessionId ? { type: 'cdp', tabId, sessionId: opts.sessionId, method, params } : { type: 'cdp', tabId, method, params }, opts.timeout || 60000); }
  chrome(api, ...args) { return this.request({ type: 'chrome', api, args }, 20000); }
  async tabs() {
    const [tabs, wins] = await Promise.all([this.chrome('tabs.query', {}), this.chrome('windows.getAll', {})]);
    const focused = new Set(wins.filter((w) => w.focused).map((w) => w.id));
    return tabs.map((t) => ({ id: t.id, url: t.url || t.pendingUrl || '', title: t.title || '', active: t.active, windowId: t.windowId, index: t.index, discarded: !!t.discarded, focused: t.active && focused.has(t.windowId) }));
  }
  async activeTab() {
    let [t] = await this.chrome('tabs.query', { active: true, lastFocusedWindow: true });
    if (!t || isInternalUrl(t.url)) {
      const all = await this.chrome('tabs.query', { active: true });
      t = all.find((x) => !isInternalUrl(x.url)) || t;
    }
    return t ? { id: t.id, url: t.url || '', title: t.title || '', active: true, windowId: t.windowId } : null;
  }
  /**
   * own: how the tab is recorded as pilot's ('open' = asked for with `pilot open`, 'work' = a capture's working tab).
   * group: put it in the window's "Pilot" tab group (BROWSER_PILOT_GROUP=0 turns that off everywhere).
   */
  async createTab(url, { active = false, own = 'work', name = null, group = process.env.BROWSER_PILOT_GROUP !== '0' } = {}) {
    const t = await this.chrome('tabs.create', { url, active });
    if (own) await this.bridge.work.add(this, t.id, { by: own, name }).catch(() => {});
    if (group) await this.group(t.id);   // tabs the agent opens sit together in a "Pilot" tab group
    return { id: t.id, url, title: '', windowId: t.windowId };
  }
  /** Add a tab to the window's "Pilot" tab group. Quietly does nothing on an extension loaded before groups existed. */
  group(tabId, opts = {}) { return this.request({ type: 'group', tabId, ...opts }, 8000).catch((e) => ({ ok: false, why: String(e.message) })); }
  /** A new window holding these pages, all of them pilot's own. */
  async createWindow(urls, { focused = true, own = 'open', name = null } = {}) {
    const w = await this.chrome('windows.create', { url: urls, focused });
    const tabs = (w.tabs || []).map((t, i) => ({ id: t.id, url: urls[i] || t.pendingUrl || t.url || '', title: '', windowId: w.id }));
    for (const [i, t] of tabs.entries()) await this.bridge.work.add(this, t.id, { by: own, name: i === 0 ? name : null }).catch(() => {});
    return tabs;
  }
  async closeTab(id) {
    const r = await this.chrome('tabs.remove', id);
    if (keepsTabs(this)) this.bridge.work.works.delete(this.id + ':' + id);   // a newer extension forgets a closed tab by itself
    else await this.bridge.work.remove(this, id);
    return r;
  }
  async activateTab(id) { const t = await this.chrome('tabs.update', id, { active: true }); return t; }
  async fetch(url, opts = {}) {
    const r = await this.request({ type: 'fetch', url, max: opts.max, cache: opts.cache }, 45000);
    return { status: r.status, mime: r.mime, url: r.url, buffer: Buffer.from(r.b64, 'base64') };
  }
  detach(tabId) { return this.request({ type: 'detach', tabId }, 8000).catch(() => {}); }
}

class CdpBrowser {
  constructor(bridge, n) {
    this.bridge = bridge; this.short = 'b' + n; this.kind = 'cdp'; this.id = 'cdp' + n; this.info = { name: 'CDP' };
    this.pending = new Map(); this.sessions = new Map(); this.bySession = new Map(); this.children = new Map(); this.seq = 0; this.open = false; this.lastFocus = 1; this.active = null;
  }
  get connected() { return this.open; }
  get name() { return this.info.name; }
  static async connect(bridge, endpoint, n) {
    const b = new CdpBrowser(bridge, n);
    let wsUrl = String(endpoint);
    if (/^\d+$/.test(wsUrl)) {
      const v = await (await fetch(`http://127.0.0.1:${wsUrl}/json/version`)).json();
      wsUrl = v.webSocketDebuggerUrl; b.info.name = (v.Browser || 'CDP').replace('/', ' ') + ' (port ' + endpoint + ')';
    }
    if (typeof WebSocket === 'undefined') throw new Error('direct CDP mode needs Node 22+');
    b.ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { b.ws.onopen = res; b.ws.onerror = () => rej(new Error('cannot reach ' + wsUrl)); });
    b.open = true;
    b.ws.onclose = () => { b.open = false; for (const p of b.pending.values()) p.reject(new Error('browser closed')); b.pending.clear(); };
    b.ws.onmessage = (m) => {
      const msg = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString());
      if (msg.id) {
        const p = b.pending.get(msg.id); if (!p) return;
        b.pending.delete(msg.id); clearTimeout(p.timer);
        msg.error ? p.reject(new Error(msg.error.message + (msg.error.data ? ': ' + msg.error.data : ''))) : p.resolve(msg.result);
      } else if (msg.sessionId && (b.bySession.has(msg.sessionId) || b.children.has(msg.sessionId))) {
        // a child target (cross-site frame, worker) reports through its own session; it belongs to the tab that attached it
        const child = b.children.has(msg.sessionId), tabId = child ? b.children.get(msg.sessionId) : b.bySession.get(msg.sessionId);
        if (msg.method === 'Target.attachedToTarget') b.children.set(msg.params.sessionId, tabId);
        if (msg.method === 'Target.detachedFromTarget') b.children.delete(msg.params.sessionId);
        bridge.emit('event', b, tabId, msg.method, msg.params, child ? msg.sessionId : undefined);
      }
      else if (msg.method === 'Target.targetDestroyed') { const s = b.sessions.get(msg.params.targetId); if (s) { b.sessions.delete(msg.params.targetId); b.bySession.delete(s); } }
      else if (msg.method === 'Target.targetCreated' && msg.params.targetInfo.type === 'page' && msg.params.targetInfo.openerId) {
        bridge.emit('event', b, msg.params.targetInfo.openerId, 'Pilot.tabOpened', { tabId: msg.params.targetInfo.targetId, url: msg.params.targetInfo.url || '' });
      }
    };
    await b.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
    return b;
  }
  send(method, params = {}, sessionId, ms = 60000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out after ${ms}ms`)); }, ms);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  async cdp(tabId, method, params, opts = {}) {
    let s = this.sessions.get(tabId);
    if (!s) {
      s = (await this.send('Target.attachToTarget', { targetId: tabId, flatten: true })).sessionId;
      this.sessions.set(tabId, s); this.bySession.set(s, tabId);
    }
    return this.send(method, params || {}, opts.sessionId || s, opts.timeout || 60000);
  }
  async tabs() {
    const { targetInfos } = await this.send('Target.getTargets');
    const pages = targetInfos.filter((t) => t.type === 'page');
    const act = this.active && pages.some((p) => p.targetId === this.active) ? this.active : (pages.find((p) => !isInternalUrl(p.url)) || pages[0] || {}).targetId;
    return pages.map((t) => ({ id: t.targetId, url: t.url, title: t.title, active: t.targetId === act, windowId: 0, focused: t.targetId === act }));
  }
  async activeTab() { return (await this.tabs()).find((t) => t.active) || null; }
  async createTab(url, { active = false, own = 'work', name = null } = {}) {
    const { targetId } = await this.send('Target.createTarget', { url, background: !active });
    if (active) this.active = targetId;
    if (own) await this.bridge.work.add(this, targetId, { by: own, name }).catch(() => {});
    return { id: targetId, url, title: '' };
  }
  async closeTab(id) { const r = await this.send('Target.closeTarget', { targetId: id }); await this.bridge.work.remove(this, id); return r; }
  async activateTab(id) { this.active = id; await this.send('Target.activateTarget', { targetId: id }).catch(() => {}); }
  async fetch() { return null; }
  async detach(tabId) {
    const s = this.sessions.get(tabId); if (!s) return;
    this.sessions.delete(tabId); this.bySession.delete(s);
    for (const [c, t] of this.children) if (t === tabId) this.children.delete(c);
    await this.send('Target.detachFromTarget', { sessionId: s }).catch(() => {});
  }
}

export class Bridge extends EventEmitter {
  constructor(cfg) {
    super(); this.cfg = cfg; this.seq = 0; this.n = 0; this.browsers = new Map(); this.sessions = new Map();
    this.setMaxListeners(0);
    this.work = new Workspace(this);   // the tabs pilot opened itself
    this.on('event', (browser, tabId, method, params, child) => {
      const s = this.sessions.get(browser.id + ':' + tabId);
      if (s) s._dispatch(method, params, child);
    });
  }
  list() { return [...this.browsers.values()].filter((b) => b.connected); }
  async waitForBrowser(ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (this.list().length) return true; await sleep(150); }
    return this.list().length > 0;
  }
  async addCdp(endpoint) { const b = await CdpBrowser.connect(this, endpoint, ++this.n); this.browsers.set(b.id, b); return b; }

  /** HTTP endpoints used by the extension. Every request must come from an extension origin and carry the HMAC. */
  async handleExt(req, res, url) {
    const end = (code, obj) => { const s = JSON.stringify(obj || {}); res.writeHead(code, { 'content-type': 'application/json' }); res.end(s); };
    if (req.method !== 'POST' || !/^chrome-extension:\/\//.test(req.headers.origin || '')) return end(403, { error: 'forbidden' });
    const body = safeJson((await readBody(req)).toString('utf8'), {});
    if (url.pathname === '/ext/hello') {
      if (!body.id || !/^[0-9a-f]{8,64}$/.test(body.nonce || '')) return end(400, { error: 'bad hello' });
      let b = this.browsers.get(body.id);
      if (!b || b.kind !== 'extension') { b = new ExtBrowser(this, body.id, ++this.n); this.browsers.set(body.id, b); }
      else b._reset();
      const challenge = crypto.randomBytes(16).toString('hex');
      b.auth = hmac(this.cfg.token, 'ext:' + challenge); b.info = body.info || {}; b.lastSeen = Date.now();
      for (const s of this.sessions.values()) if (s.browser === b) s._closed('browser reconnected');
      return end(200, { mac: hmac(this.cfg.token, 'srv:' + body.nonce), challenge });
    }
    const b = this.browsers.get(req.headers['x-bp-id']);
    const given = Buffer.from(String(req.headers['x-bp-auth'] || '')), want = Buffer.from(String((b && b.auth) || ''));
    if (!b || !want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return end(401, { error: 'unauthorized' });
    b.lastSeen = Date.now();
    if (url.pathname === '/ext/poll') {
      if (body.info) b.info = body.info;
      let closed = false;
      res.on('close', () => { if (!res.writableEnded) { closed = true; b._gone(); } });   // the browser quit or the extension was switched off
      const cmds = await b._poll();
      if (closed) { b.queue.unshift(...cmds); return; }
      b.lastSeen = Date.now();
      return end(200, { cmds });
    }
    if (url.pathname === '/ext/result') { b._result(body); return end(200); }
    if (url.pathname === '/ext/events') {
      for (const e of body.events || []) this.emit('event', b, e.tabId, e.method, e.params, e.sessionId || undefined);
      return end(200);
    }
    end(404, { error: 'not found' });
  }

  session(browser, tabId) {
    const key = browser.id + ':' + tabId;
    let s = this.sessions.get(key);
    if (!s || s.closed) { s = new Session(this, browser, tabId); this.sessions.set(key, s); }
    s.lastUsed = Date.now();
    return s;
  }
  async release(s) {
    // a page that was being simulated is told first, so it refuses writes instead of sending them once we let go
    if (s.state.sim && s.state.sim.active) await Promise.race([s.state.sim.stop({ keep: true, reason: 'the tab was released' }), sleep(2500)]).catch(() => {});
    this.sessions.delete(s.key); s.closed = true; await s.browser.detach(s.tabId);
  }
  async releaseAll() { await Promise.all([...this.sessions.values()].map((s) => this.release(s))); }
}

export class Session {
  constructor(bridge, browser, tabId) {
    this.bridge = bridge; this.browser = browser; this.tabId = tabId; this.key = browser.id + ':' + tabId;
    this.handlers = new Map(); this.enabled = new Set(); this.ctx = null; this.lastUsed = Date.now(); this.holds = 0;
    this.sticky = false; this.closed = false; this.closeReason = ''; this.console = []; this.refHints = {}; this.state = {};
    this.acting = 0; this.lastAct = 0;                       // a pilot command is working on this tab / when the last one finished
    this.dialogs = []; this.dialogOpen = null; this.dialogNext = null;
    this.on('Page.javascriptDialogOpening', (p) => this._dialog(p));
    this.on('Page.windowOpen', (p) => this.bridge.work.expect(this, p));   // this page is opening a tab or a window
    this.on('Page.javascriptDialogClosed', () => { if (this.dialogOpen) { this.dialogOpen.open = false; this.dialogOpen.by = 'someone at the browser'; this.dialogOpen = null; } });
  }
  /**
   * alert / confirm / prompt / "leave this page?" stop a page dead until they are answered, and every command on the
   * tab with it. One that a pilot command caused, or that comes up in a capture's own working tab, is answered at
   * once: an alert is closed, leaving is allowed, and a question (confirm, prompt) gets the answer chosen with
   * `pilot dialog`, else "cancel", the answer that changes nothing. One that came up while nobody was driving is the
   * user's own and is left on screen for them.
   */
  _dialog(p) {
    const d = { t: Date.now(), type: p.type, message: String(p.message || '').slice(0, 600), def: p.defaultPrompt || '', open: true };
    this.dialogs.push(d); if (this.dialogs.length > 40) this.dialogs.shift();
    const mine = this.acting > 0 || Date.now() - this.lastAct < 3000 || this.bridge.work.works.has(this.key);   // a capture's own working tab has no user in it
    if (!mine && !this.dialogNext) { this.dialogOpen = d; return; }
    this.answerDialog(d, this.dialogNext);
  }
  answerDialog(d, choice) {
    if (choice && !choice.always) this.dialogNext = null;
    d.accept = choice ? !!choice.accept : (d.type === 'alert' || d.type === 'beforeunload');
    d.by = choice ? 'your choice' : 'default'; d.open = false;
    if (d.accept && d.type === 'prompt') d.text = choice && choice.text != null ? String(choice.text) : d.def;
    if (this.dialogOpen === d) this.dialogOpen = null;
    return this.browser.cdp(this.tabId, 'Page.handleJavaScriptDialog', { accept: d.accept, ...(d.text != null ? { promptText: d.text } : {}) }).catch(() => {});
  }
  send(method, params = {}, opts = {}) {
    if (this.closed) return Promise.reject(new Error('tab session closed: ' + this.closeReason));
    this.lastUsed = Date.now();
    return this.browser.cdp(this.tabId, method, params, opts);
  }
  /** children: also receive this event from child targets of the tab (cross-site frames, workers); fn gets (params, childSessionId). */
  on(method, fn, { children = false } = {}) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    if (children) fn.children = true;
    this.handlers.get(method).add(fn);
    return () => this.handlers.get(method)?.delete(fn);
  }
  _dispatch(method, params, child) {
    if (child) {   // only handlers that asked for child targets see their events; everything else assumes the page itself
      const set = this.handlers.get(method);
      if (set) for (const fn of [...set]) if (fn.children) { try { fn(params, child); } catch (e) { /* keep the event pump alive */ } }
      return;
    }
    if (method === 'Pilot.detached') return this._closed(params.reason === 'canceled_by_user' ? 'debugging was cancelled from the browser banner' : 'tab detached (' + params.reason + ')');
    if (method === 'Runtime.executionContextsCleared') this.ctx = null;
    if (method === 'Runtime.consoleAPICalled') this._log(params.type, (params.args || []).map((a) => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : (a.description || a.type)).join(' '));
    if (method === 'Runtime.exceptionThrown') this._log('exception', (params.exceptionDetails.exception && params.exceptionDetails.exception.description) || params.exceptionDetails.text);
    if (method === 'Log.entryAdded') this._log(params.entry.level, params.entry.text + (params.entry.url ? ' (' + params.entry.url + ')' : ''));
    const set = this.handlers.get(method);
    if (set) for (const fn of [...set]) { try { fn(params); } catch (e) { /* handler errors must not break the event pump */ } }
  }
  _log(level, text) { this.console.push({ t: Date.now(), level, text: String(text).slice(0, 2000) }); if (this.console.length > 500) this.console.shift(); }
  _closed(reason) { this.closed = true; this.closeReason = reason; this.bridge.sessions.delete(this.key); }

  waitEvent(method, pred = () => true, ms = 30000) {
    return timeout(new Promise((resolve) => { const off = this.on(method, (p) => { if (pred(p)) { off(); resolve(p); } }); }), ms, 'waiting for ' + method);
  }
  async enable(domain, params) {
    if (this.enabled.has(domain)) return;
    await this.send(domain + '.enable', params || {});
    this.enabled.add(domain);
  }
  async frameId() { return (await this.send('Page.getFrameTree')).frameTree.frame.id; }

  /** Isolated world: our code shares the DOM with the page but none of its (possibly patched) JS globals. */
  async world(force = false) {
    if (this.ctx && !force) return this.ctx;
    if (!this.enabled.has('Page')) await this.enable('Page').catch(() => {});   // so dialogs are seen (and answered) from the first command on
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: await this.frameId(), worldName: 'browser-pilot' });
    const probe = await this.send('Runtime.evaluate', { expression: 'typeof __bp', contextId: executionContextId, returnByValue: true });
    if (probe.result.value !== 'object') {
      const r = await this.send('Runtime.evaluate', { expression: pageLib(), contextId: executionContextId, returnByValue: true });
      if (r.exceptionDetails) throw new Error('page library failed to load: ' + exText(r.exceptionDetails));
    }
    return (this.ctx = executionContextId);
  }
  /** The value of a console-mode result: a promise is waited for (the console mode leaves it pending), an object comes back as JSON. */
  async _value(res, ms) {
    if (res.subtype === 'promise' && res.objectId) {
      const a = await this.send('Runtime.awaitPromise', { promiseObjectId: res.objectId, returnByValue: true }, { timeout: ms });
      if (a.exceptionDetails) throw Object.assign(new Error(exText(a.exceptionDetails)), { page: true });
      return a.result.value;
    }
    if (!res.objectId) return res.value;
    const g = await this.send('Runtime.callFunctionOn', { objectId: res.objectId, functionDeclaration: 'function () { return this; }', returnByValue: true }).catch(() => null);
    return g && g.result && 'value' in g.result ? g.result.value : (res.description || '');
  }
  async _eval(expression, { main = false, ms = 60000, repl = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
        // as the DevTools console does: top-level await, and a const or let that an earlier eval declared may be declared again
        if (repl) Object.assign(params, { replMode: true, returnByValue: false, objectGroup: 'bp-eval' });
        if (!main) params.contextId = await this.world(attempt > 0);
        const r = await this.send('Runtime.evaluate', params, { timeout: ms });
        if (r.exceptionDetails) throw Object.assign(new Error(exText(r.exceptionDetails)), { page: true });
        if (!repl) return r.result.value;
        return await this._value(r.result, ms).finally(() => this.send('Runtime.releaseObjectGroup', { objectGroup: 'bp-eval' }).catch(() => {}));
      } catch (e) {
        if (!e.page && attempt < 2 && /context|navigat|frame/i.test(e.message)) { this.ctx = null; await sleep(150); continue; }
        throw e;
      }
    }
  }
  /** Call a function of the injected page library (__bp.<fn>) and get its JSON result. */
  async call(fn, ...args) {
    const v = await this._eval(`(async () => JSON.stringify(await __bp.${fn}(...${JSON.stringify(args)})))()`);
    return v === undefined ? undefined : JSON.parse(v);
  }
  async callMs(ms, fn, ...args) {
    const v = await this._eval(`(async () => JSON.stringify(await __bp.${fn}(...${JSON.stringify(args)})))()`, { ms });
    return v === undefined ? undefined : JSON.parse(v);
  }
  /** Evaluate arbitrary JS. main=true runs in the page's own world (needed to see framework internals). */
  eval(expression, opts = {}) { return this._eval(expression, opts); }
}

function exText(d) {
  const e = d.exception, raw = ((e && (e.description || e.value)) || d.text || 'page script error').toString();
  if (process.env.BROWSER_PILOT_DEBUG) return raw.split('\n').slice(0, 4).join('\n');
  // The message alone. The stack of pilot's own page code helps nobody, and a caller that keeps the last line of the
  // output (| tail -1) would see only "at <anonymous>:1:40". A plain "Error: " prefix goes too; TypeError and the like stay.
  const msg = raw.split('\n').filter((l) => !/^\s+at\s/.test(l)).join('\n').replace(/^Error: /, '').trim();
  return (msg || 'page script error').slice(0, 2000);
}
