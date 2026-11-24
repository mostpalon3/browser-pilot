// Network recorder (what the page asked for and what came back) and the write guard (block anything that
// could change data while we explore a signed-in app).
import { sleep, safeJson, isTextMime } from './util.mjs';

const API_TYPES = new Set(['XHR', 'Fetch', 'Document', 'EventSource']);
const SECRET_HEADER = /^(authorization|cookie|set-cookie|proxy-authorization|x-csrf|x-xsrf|csrf|x-api-key|api-key|x-auth|x-amz-security-token|x-access-token)/i;
const SECRET_FIELD = /pass(word|wd)?|secret|token|authorization|api[-_]?key|credential|ssn|card[-_]?number|cvv|otp/i;

export class Recorder {
  constructor(session, { bodies = 'api', maxBody = 30e6 } = {}) {
    this.s = session; this.bodies = bodies; this.maxBody = maxBody; this.entries = []; this.live = new Map();
    this.pending = new Set(); this.inflight = 0; this.lastActivity = Date.now(); this.offs = []; this.sockets = []; this.active = false;
  }
  async start() {
    if (this.active) return this;
    const s = this.s;
    this.offs.push(
      s.on('Network.requestWillBeSent', (p) => this._request(p)),
      s.on('Network.responseReceived', (p) => { const e = this.live.get(p.requestId); if (e) this._response(e, p.response); }),
      s.on('Network.loadingFinished', (p) => this._finished(p)),
      s.on('Network.loadingFailed', (p) => { const e = this.live.get(p.requestId); if (e) { e.failed = p.errorText || 'failed'; e.blocked = p.blockedReason; this._done(p.requestId); } }),
      s.on('Network.webSocketCreated', (p) => this.sockets.push(p.url)),
    );
    await s.send('Network.enable', { maxTotalBufferSize: 400e6, maxResourceBufferSize: 80e6, maxPostDataSize: 2e6 });
    s.enabled.add('Network'); s.netUsers = (s.netUsers || 0) + 1;
    this.active = true; s.holds++;
    return this;
  }
  _request(p) {
    if (/^(data|blob|chrome-extension):/.test(p.request.url)) return;
    this.lastActivity = Date.now();
    const prev = this.live.get(p.requestId);
    if (prev && p.redirectResponse) { this._response(prev, p.redirectResponse); prev.redirectTo = p.request.url; this._done(p.requestId, true); }
    const e = { id: p.requestId, seq: this.entries.length, url: p.request.url, method: p.request.method, type: p.type || 'Other', reqHeaders: p.request.headers || {},
      postData: p.request.postData, t: Date.now(), initiator: p.initiator && p.initiator.type, doc: p.documentURL, frame: p.frameId, mark: this.mark };
    this.entries.push(e); this.live.set(p.requestId, e); this.inflight++;
    if (p.request.hasPostData && e.postData === undefined) {
      const job = this.s.send('Network.getRequestPostData', { requestId: p.requestId }).then((r) => { e.postData = r.postData; }, () => {}).finally(() => this.pending.delete(job));
      this.pending.add(job);
    }
  }
  _response(e, r) { e.status = r.status; e.mime = r.mimeType || ''; e.resHeaders = r.headers || {}; e.cached = !!(r.fromDiskCache || r.fromPrefetchCache); e.remote = r.remoteIPAddress; }
  _done(id) { if (this.live.delete(id)) { this.inflight = Math.max(0, this.inflight - 1); this.lastActivity = Date.now(); } }
  _finished(p) {
    const e = this.live.get(p.requestId);
    if (!e) return;
    e.size = p.encodedDataLength; e.done = true;
    this._done(p.requestId);
    const want = this.bodies === 'all' || (this.bodies === 'api' && API_TYPES.has(e.type));
    if (!want || e.status === 204 || e.status === 304 || e.method === 'HEAD') return;
    const job = this.s.send('Network.getResponseBody', { requestId: p.requestId }, { timeout: 20000 }).then((r) => {
      const buf = Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8');
      if (buf.length <= this.maxBody) e.body = buf;
    }, () => {}).finally(() => this.pending.delete(job));
    this.pending.add(job);
  }
  /** Wait until no request has been in flight for `quiet` ms. */
  async idle(quiet = 700, max = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < max) { if (this.inflight <= 0 && Date.now() - this.lastActivity >= quiet) return true; await sleep(100); }
    return false;
  }
  async flush(max = 20000) { await Promise.race([Promise.all([...this.pending]), sleep(max)]); }
  async stop() {
    if (!this.active) return this.entries;
    await this.flush();
    this.active = false; this.s.holds = Math.max(0, this.s.holds - 1);
    for (const off of this.offs) off();
    this.s.netUsers = Math.max(0, (this.s.netUsers || 1) - 1);
    if (!this.s.netUsers) { await this.s.send('Network.disable').catch(() => {}); this.s.enabled.delete('Network'); }
    return this.entries;
  }
  /** url -> entry for successful GET responses with a body (used as a download cache by the cloner). */
  bodyIndex() { const m = new Map(); for (const e of this.entries) if (e.body && e.method === 'GET' && e.status >= 200 && e.status < 300) m.set(e.url.split('#')[0], e); return m; }
}

export function redactHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) out[k] = SECRET_HEADER.test(k) ? '[redacted]' : String(v);
  return out;
}
export function redactBody(text) {
  if (!text) return text;
  const j = safeJson(text);
  if (j && typeof j === 'object') {
    const walk = (o) => { for (const k of Object.keys(o)) { if (SECRET_FIELD.test(k) && typeof o[k] !== 'object') o[k] = '[redacted]'; else if (o[k] && typeof o[k] === 'object') walk(o[k]); } };
    walk(j); return JSON.stringify(j);
  }
  return text.replace(/((?:^|&)(?:[^=&]*(?:pass|secret|token|key)[^=&]*)=)[^&]*/gi, '$1[redacted]');
}

/** Describe the shape of a JSON value compactly: {id: number, tags: [string ×3], owner: {…}} */
export function shape(v, depth = 0) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.length ? `[${shape(v[0], depth + 1)} ×${v.length}]` : '[]';
  if (typeof v === 'object') {
    const keys = Object.keys(v);
    if (depth >= 3) return `{…${keys.length} keys}`;
    return '{' + keys.slice(0, 24).map((k) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${shape(v[k], depth + 1)}`).join(', ') + (keys.length > 24 ? `, …+${keys.length - 24}` : '') + '}';
  }
  return typeof v;
}

/** /users/1234/posts/9f8a… -> /users/:id/posts/:id so that calls group into endpoints. */
export function pathTemplate(pathname) {
  return pathname.split('/').map((seg) => {
    if (/^\d+$/.test(seg) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) || /^[0-9a-f]{16,}$/i.test(seg) || (seg.length >= 20 && /\d/.test(seg) && /^[\w-]+$/.test(seg))) return ':id';
    return seg;
  }).join('/');
}

export function isApi(e) {
  if (e.type === 'XHR' || e.type === 'Fetch' || e.type === 'EventSource') return true;
  return /json|graphql|xml|protobuf|x-ndjson|event-stream/i.test(e.mime || '') && e.type !== 'Script' && e.type !== 'Stylesheet' && e.type !== 'Image' && e.type !== 'Font';
}

export function gqlOp(e) {
  if (!e.postData) return null;
  const j = safeJson(e.postData);
  const one = Array.isArray(j) ? j[0] : j;
  if (!one || typeof one !== 'object' || (typeof one.query !== 'string' && !one.operationName && !(one.extensions && one.extensions.persistedQuery))) return null;
  const m = /^\s*(query|mutation|subscription)\s*(\w+)?/.exec(one.query || '');
  // hasText: the document itself was sent, so `kind` is certain. A persisted operation (hash or id only) has no text;
  // its kind is then read from its name, and anything that is not clearly a read counts as a write.
  const name = one.operationName || (m && m[2]) || 'anonymous', hasText = typeof one.query === 'string' && one.query.trim() !== '';
  const kind = hasText ? (m && m[1]) || 'query' : GQL_WRITE.test(name) ? 'mutation' : GQL_READ.test(name) ? 'query' : 'unknown';
  return { name, kind, hasText, variables: one.variables, query: hasText ? one.query : undefined, persisted: !!(one.extensions && one.extensions.persistedQuery) };
}
const GQL_WRITE = /Mutation$|^(create|update|upsert|delete|remove|add|set|save|submit|send|post|put|patch|mark|toggle|like|unlike|follow|unfollow|pay|purchase|buy|book|cancel|confirm|accept|reject|approve|invite|upload|publish|archive|restore|reset|change|edit|rename|move|assign|register|sign|log(in|out)|subscribe|unsubscribe|apply|redeem|transfer|withdraw|dismiss|complete|start|stop|track|record)(?![a-z])/i;
const GQL_READ = /Query$|^(get|list|fetch|load|search|find|query|read|view|use|check|is|has|can|count|lookup|resolve|me|viewer|current|browse|show|suggest|autocomplete|typeahead|preview|validate|estimate|calculate)(?![a-z])/i;

export { isTextMime };

/** Write guard: read-only requests pass, anything that could change server state gets a harmless fake reply. */
export class Guard {
  constructor(session, { allow } = {}) { this.s = session; this.blocked = []; this.allow = allow ? new RegExp(allow, 'i') : null; this.active = false; }
  async start() {
    if (this.active) return this;
    const s = this.s;
    this.off = s.on('Fetch.requestPaused', (p) => this._paused(p));
    await s.send('Fetch.enable', { patterns: ['XHR', 'Fetch', 'Document', 'Ping', 'Other', 'EventSource'].map((resourceType) => ({ urlPattern: '*', resourceType, requestStage: 'Request' })) });
    this.active = true; s.holds++;
    return this;
  }
  _paused(p) {
    const r = p.request, m = r.method;
    let pass = m === 'GET' || m === 'HEAD' || m === 'OPTIONS' || (this.allow && this.allow.test(r.url));
    if (!pass && m === 'POST') { const g = gqlOp({ postData: r.postData }); if (g && (g.kind === 'query' || g.kind === 'unknown')) pass = true; }   // GraphQL reads travel as POST
    if (pass) return this.s.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
    this.blocked.push({ t: Date.now(), method: m, url: r.url, type: p.resourceType, body: redactBody(r.postData || ''), headers: redactHeaders(r.headers) });
    const body = Buffer.from('{}').toString('base64');
    return this.s.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }, { name: 'x-browser-pilot', value: 'write-guard' }], body }).catch(() => {});
  }
  async stop() {
    if (!this.active) return this.blocked;
    this.active = false; this.s.holds = Math.max(0, this.s.holds - 1);
    if (this.off) this.off();
    await this.s.send('Fetch.disable').catch(() => {});
    return this.blocked;
  }
}
