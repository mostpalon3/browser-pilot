// Browser Pilot simulation shim. Runs in the page's OWN world, in every frame, only while `pilot sim` is on.
// Four jobs, none of which the network layer can do:
//   1. dead-man switch: if the daemon stops talking to this page (debugging cancelled, daemon gone), every request
//      that could change data is refused here, so a page left in a simulated state can never send for real;
//   2. hold WebSocket / data-channel frames (keep-alives and subscriptions pass);
//   3. hold a write for a while before it is sent (to capture "submitting…" states), safely: nothing is in flight;
//   4. read tracing: which fields of a simulated response the page actually reads, and which it looks for in vain.
(() => {
  const KEY = '__BP_KEY__', HDR = 'x-browser-pilot', G = globalThis;
  const CFG = __BP_CFG__;
  if (G[KEY]) { const S0 = G[KEY]; S0.on = true; S0.ended = ''; S0.alive = Date.now(); S0.ws = CFG.ws; S0.trace = CFG.trace; S0.gates = CFG.gates || []; return; }
  const S = { on: true, ended: '', alive: Date.now(), beat: CFG.beat, beaten: false, isTop: false, ws: CFG.ws, trace: CFG.trace, gates: CFG.gates || [], open: {},
    reads: [], frames: [], n: { ws: 0, refused: 0, waited: 0 }, texts: new Map(), seen: new Set(), waiting: [] };
  try { S.isTop = G === G.top; } catch (e) {}
  try { Object.defineProperty(G, KEY, { value: S, enumerable: false, configurable: true }); } catch (e) { return; }
  const isWrite = (m) => !/^(GET|HEAD|OPTIONS)$/i.test(m || 'GET');

  // ---- 1. dead-man switch -------------------------------------------------------------------------------------
  const root = () => { if (!S.isTop) { try { if (G.top[KEY]) return G.top[KEY]; } catch (e) {} } return S; };
  const dead = () => { const t = root(); if (t.ended) return true; return t.on && (t.beaten || t.isTop) && Date.now() - t.alive > t.beat; };
  let shown = false;
  const banner = () => {
    S.n.refused++;
    if (shown || !G.document || !document.documentElement) return;
    shown = true;
    const d = document.createElement('div');
    d.setAttribute('data-bp-overlay', '');
    d.textContent = 'Browser Pilot: the simulation in this tab has ended. Nothing that changes data is sent from this page any more. Reload the tab to return to the live site.';
    d.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:0;right:0;top:0;padding:10px 16px;background:#111827;color:#fff;font:13px/1.4 system-ui,sans-serif;text-align:center';
    document.documentElement.appendChild(d);
  };

  // ---- 3. gates: wait in the page before a matching write is sent ----------------------------------------------
  const gateFor = (m, url) => { for (const g of S.gates) { try { if ((!g.m || g.m === String(m).toUpperCase()) && new RegExp(g.re).test(url)) return g; } catch (e) {} } return null; };
  const wait = (g) => new Promise((res) => {
    S.n.waited++;
    if (g.ms > 0) return setTimeout(res, g.ms);
    const t0 = Date.now(), iv = setInterval(() => { if (S.open[g.id] || !S.on || dead() || Date.now() - t0 > 600000) { clearInterval(iv); res(); } }, 120);
  });
  const abs = (u) => { try { return new URL(u, G.location ? location.href : undefined).href; } catch (e) { return String(u); } };

  const of = G.fetch;
  if (of) G.fetch = function (input, init) {
    if (!S.on && !S.ended) return of.apply(this, arguments);
    const m = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
    if (!isWrite(m)) return of.apply(this, arguments);
    if (dead()) { banner(); return Promise.reject(new TypeError('Failed to fetch')); }
    const g = gateFor(m, abs(input && typeof input === 'object' && input.url ? input.url : input));
    if (!g) return of.apply(this, arguments);
    const self = this, args = arguments;
    return wait(g).then(() => { if (dead()) { banner(); throw new TypeError('Failed to fetch'); } return of.apply(self, args); });
  };
  const X = G.XMLHttpRequest && XMLHttpRequest.prototype, meta = new WeakMap();
  if (X) {
    const oo = X.open, os = X.send;
    X.open = function (m, u) { meta.set(this, { m: String(m || 'GET'), u: abs(u) }); return oo.apply(this, arguments); };
    X.send = function () {
      const i = meta.get(this);
      if ((!S.on && !S.ended) || !i || !isWrite(i.m)) return os.apply(this, arguments);
      const fail = () => { banner(); try { this.dispatchEvent(new ProgressEvent('error')); this.dispatchEvent(new ProgressEvent('loadend')); } catch (e) {} };
      if (dead()) { Promise.resolve().then(fail); return; }
      const g = gateFor(i.m, i.u);
      if (!g) return os.apply(this, arguments);
      const self = this, args = arguments;
      wait(g).then(() => { if (dead()) return fail(); try { os.apply(self, args); } catch (e) {} });
    };
  }
  const N = G.Navigator && Navigator.prototype;
  if (N && N.sendBeacon) { const ob = N.sendBeacon; N.sendBeacon = function () { if ((S.on || S.ended) && dead()) { banner(); return false; } return ob.apply(this, arguments); }; }
  if (G.HTMLFormElement) {
    const fs = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () { if ((S.on || S.ended) && isWrite(this.method) && dead()) { banner(); return; } return fs.apply(this, arguments); };
    G.addEventListener('submit', (e) => { const f = e.target; if ((S.on || S.ended) && f && isWrite(f.method) && dead()) { e.preventDefault(); e.stopImmediatePropagation(); banner(); } }, true);
  }

  // ---- 2. sockets ----------------------------------------------------------------------------------------------
  // Frames that only keep a connection alive or ask to be told things pass; everything else is held and reported.
  const RS = String.fromCharCode(30);
  const keep = (t) => {
    if (t.length < 3 || /^(ping|pong|[23](probe)?|40.*|5)$/i.test(t.trim())) return true;                       // engine.io / plain heartbeats
    if (/^(CONNECT|STOMP|SUBSCRIBE|UNSUBSCRIBE|DISCONNECT)\b/.test(t) || /^\s*$/.test(t)) return true;             // STOMP
    let j = null;
    try { j = JSON.parse(t.split(RS)[0]); } catch (e) { return false; }
    if (Array.isArray(j)) return j.indexOf('phoenix') >= 0 || j.indexOf('heartbeat') >= 0 || j.indexOf('phx_join') >= 0 || j.indexOf('phx_leave') >= 0;
    if (!j || typeof j !== 'object') return false;
    const type = String(j.type || j.op || j.event || j.command || j.action || '').toLowerCase();
    if (/^(connection_init|connection_ack|ping|pong|ka|heartbeat|complete|stop|connection_terminate|phx_join|phx_leave|unsubscribe|6)$/.test(type)) return true;
    if (j.protocol && j.version !== undefined && Object.keys(j).length <= 2) return true;                          // SignalR handshake
    if (type === 'subscribe' || type === 'start') {
      const q = j.payload && typeof j.payload.query === 'string' ? j.payload.query : null;
      return q === null ? !('data' in j || 'message' in j) : !/^\s*mutation\b/.test(q);
    }
    return false;
  };
  const holdFrame = (what, url, d) => {
    const text = typeof d === 'string' ? d : null;
    S.n.ws++;
    if (S.frames.length < 200) S.frames.push({ what, url, t: Date.now(), bytes: text !== null ? text.length : (d && (d.byteLength || d.size)) || 0, text: text !== null ? text.slice(0, 500) : null });
  };
  const W = G.WebSocket && WebSocket.prototype;
  if (W) { const ws = W.send; W.send = function (d) { if (!S.on && !S.ended) return ws.apply(this, arguments); if (!dead() && (S.ws === 'pass' || (typeof d === 'string' && keep(d)))) return ws.apply(this, arguments); holdFrame('websocket', this.url, d); }; }
  const DC = G.RTCDataChannel && RTCDataChannel.prototype;
  if (DC) { const ds = DC.send; DC.send = function (d) { if ((!S.on && !S.ended) || (S.ws === 'pass' && !dead())) return ds.apply(this, arguments); holdFrame('data channel', this.label || '', d); }; }
  if (G.WebTransport) { const WT = G.WebTransport; try { G.WebTransport = function (u, o) { if (S.on || S.ended) { holdFrame('webtransport', String(u), ''); throw new DOMException('WebTransport is not available', 'NotSupportedError'); } return new WT(u, o); }; G.WebTransport.prototype = WT.prototype; } catch (e) {} }

  // ---- 4. read tracing -----------------------------------------------------------------------------------------
  if (!G.Response || !G.Proxy) return;
  const idOf = (h) => { const m = /^(?:sim|trace) (\d+)/.exec(h || ''); return m ? +m[1] : 0; };
  const NOISE = /^(\$\$|@@|__|_is|then$|toJSON$|constructor$|nodeType$|asymmetricMatch$|length$)/;
  const note = (id, path, kind) => { const k = id + '|' + path; if (S.seen.has(k) || S.seen.size > 6000) return; S.seen.add(k); S.reads.push([id, path, kind]); };
  const proxies = new WeakMap();
  const trace = (v, id, path) => {
    if (v === null || typeof v !== 'object' || !S.trace) return v;
    let p = proxies.get(v);
    if (p) return p;
    const arr = Array.isArray(v);
    p = new Proxy(v, {
      get(t, k) {
        const x = Reflect.get(t, k, t);
        if (typeof k === 'symbol' || typeof x === 'function') return x;
        if (arr) return /^\d+$/.test(k) ? trace(x, id, path + '[]') : x;
        if (NOISE.test(k)) return x;
        const here = path ? path + '.' + k : k;
        note(id, here, k in t ? (x === null ? 'null' : Array.isArray(x) ? 'array' : typeof x) : 'missing');
        if (x === null || typeof x !== 'object') return x;
        if (!Object.isExtensible(t)) { const d = Reflect.getOwnPropertyDescriptor(t, k); if (d && !d.configurable && !d.writable) return x; }   // frozen: must hand back the very same object
        return trace(x, id, here);
      },
      has(t, k) { if (typeof k === 'string' && !NOISE.test(k) && !arr) note(id, path ? path + '.' + k : k, k in t ? 'has' : 'missing'); return k in t; },
    });
    proxies.set(v, p);
    return p;
  };
  const remember = (s, id) => { if (typeof s !== 'string' || s.length < 2 || s.length > 3e6) return; if (S.texts.size > 40) S.texts.delete(S.texts.keys().next().value); S.texts.set(s, id); };
  const R = Response.prototype, oj = R.json, ot = R.text;
  const rid = (r) => { try { return S.on && S.trace ? idOf(r.headers.get(HDR)) : 0; } catch (e) { return 0; } };
  R.json = function () { const id = rid(this), p = oj.apply(this, arguments); return id ? p.then((v) => trace(v, id, '')) : p; };
  R.text = function () { const id = rid(this), p = ot.apply(this, arguments); return id ? p.then((s) => { remember(s, id); return s; }) : p; };
  const jp = JSON.parse;
  JSON.parse = function (s) { const v = jp.apply(this, arguments); if (S.texts.size && typeof s === 'string') { const id = S.texts.get(s); if (id && S.on) return trace(v, id, ''); } return v; };
  if (X) {
    const ids = new WeakMap();
    const xid = (x) => {
      if (!S.on || !S.trace || x.readyState !== 4) return 0;
      if (ids.has(x)) return ids.get(x);
      let id = 0;
      try { const m = new RegExp('^' + HDR + ':\\s*(.*)$', 'im').exec(x.getAllResponseHeaders() || ''); id = m ? idOf(m[1].trim()) : 0; } catch (e) {}
      ids.set(x, id);
      return id;
    };
    for (const prop of ['response', 'responseText']) {
      const d = Object.getOwnPropertyDescriptor(X, prop);
      if (!d || !d.get) continue;
      Object.defineProperty(X, prop, { configurable: true, enumerable: d.enumerable, get() { const v = d.get.call(this), id = xid(this); if (!id) return v; if (typeof v === 'string') { remember(v, id); return v; } return trace(v, id, ''); } });
    }
  }
})();
