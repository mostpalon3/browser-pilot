// Browser Pilot bridge (MV3 service worker).
// Connects OUT to a daemon on 127.0.0.1 only, proves both sides know the pairing token (HMAC, token never sent),
// then relays Chrome DevTools Protocol commands for tabs the daemon asks for. Nothing leaves this machine.

const RETRY_MS = 3000;
const attached = new Set();   // tabIds we hold a debugger session on
// Request interception (the write guard, `pilot sim`) holds requests until the daemon decides. If the daemon goes away,
// nothing that is being held may slip out to the server: this worker then decides alone, and only ever the safe way.
const fetchOn = new Map();    // tabId -> Set of session ids ('' = the page itself) with interception on
const paused = new Map();     // 'tab|session|request' -> { tabId, sessionId, requestId, write }
const pkey = (tabId, sessionId, requestId) => tabId + '|' + (sessionId || '') + '|' + requestId;
const target = (tabId, sessionId) => (sessionId ? { tabId, sessionId } : { tabId });
function settle(e) {
  paused.delete(pkey(e.tabId, e.sessionId, e.requestId));
  const cmd = e.write ? ['Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }] : ['Fetch.continueRequest', { requestId: e.requestId }];
  chrome.debugger.sendCommand(target(e.tabId, e.sessionId), cmd[0], cmd[1]).catch(() => {});
}
/** The daemon is gone. Refuse what is held, and tell each simulated page to refuse writes itself from now on. */
async function failClosed() {
  for (const e of [...paused.values()]) settle(e);
  if (!fetchOn.size || !cfg) return;
  const key = '__bp' + (await hmac(cfg.token, 'shim')).slice(0, 12);
  const expression = `(() => { const S = globalThis[${JSON.stringify(key)}]; if (S) { S.on = false; S.ended = 'the pilot daemon stopped'; } })()`;
  for (const [tabId, sessions] of fetchOn) for (const sid of sessions) chrome.debugger.sendCommand(target(tabId, sid || undefined), 'Runtime.evaluate', { expression }).catch(() => {});
}
// The tabs pilot opened itself (pilot open, or a tab opened from one it was driving). Kept for the browser session, which
// is how long a tab id means anything: a restarted daemon or worker still knows which tabs are its own to close.
let owned = new Map(), ownedLoad = null;
const loadOwned = () => (ownedLoad = ownedLoad || chrome.storage.session.get(['owned']).then((st) => { owned = new Map(Object.entries(st.owned || {}).map(([k, v]) => [Number(k), v])); }, () => {}));
const saveOwned = () => chrome.storage.session.set({ owned: Object.fromEntries(owned) }).catch(() => {});
// That list goes when the browser restarts (or this extension is reloaded), but the browser restores the "Pilot" tab
// group with the tabs in it. Once per browser session, the first time the list is asked for, the tabs still in that
// group are taken back as pilot's own (by: 'restored'), so they can be closed and reused instead of piling up.
async function regroup() {
  if (!chrome.tabGroups) return;
  const st = await chrome.storage.session.get(['regrouped']).catch(() => ({ regrouped: true }));
  if (st.regrouped) return;
  await chrome.storage.session.set({ regrouped: true }).catch(() => {});
  let changed = false;
  for (const g of await chrome.tabGroups.query({ title: 'Pilot' }).catch(() => [])) {
    for (const t of await chrome.tabs.query({ groupId: g.id }).catch(() => [])) if (!owned.has(t.id)) { owned.set(t.id, { by: 'restored', t: Date.now() }); changed = true; }
  }
  if (changed) await saveOwned();
}
let cfg = null, base = '', auth = '', browserId = '', connected = false, connecting = false, enabled = true;
let lastFocus = 0, lastError = '', evQueue = [], evTimer = null, dropTimer = null;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)));
}

function brand() {
  const b = (navigator.userAgentData && navigator.userAgentData.brands) || [];
  const named = b.find((x) => !/chromium|not.?a.?brand/i.test(x.brand));
  const any = b.find((x) => /chromium/i.test(x.brand));
  return { name: named ? named.brand : 'Chromium', version: (named || any || {}).version || '' };
}

async function info() {
  const st = await chrome.storage.local.get(['label']);
  return { ...brand(), label: st.label || '', lastFocus, attached: [...attached], ext: chrome.runtime.getManifest().version };
}

async function post(path, body) {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bp-id': browserId, 'x-bp-auth': auth },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('daemon ' + r.status);
  return r.json();
}

async function connect() {
  if (connected || connecting || !enabled) return;
  connecting = true;
  try {
    cfg = await (await fetch(chrome.runtime.getURL('pilot.config.json'), { cache: 'no-store' })).json();
    base = 'http://127.0.0.1:' + cfg.port;
    const st = await chrome.storage.local.get(['browserId', 'lastFocus']);
    browserId = st.browserId || hex(crypto.getRandomValues(new Uint8Array(6)));
    if (!st.browserId) await chrome.storage.local.set({ browserId });
    lastFocus = lastFocus || st.lastFocus || 0;
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    const r = await fetch(base + '/ext/hello', { method: 'POST', body: JSON.stringify({ nonce, id: browserId, info: await info() }) });
    if (!r.ok) throw new Error('daemon ' + r.status);
    const h = await r.json();
    if (h.mac !== await hmac(cfg.token, 'srv:' + nonce)) throw new Error('daemon failed pairing check');
    auth = await hmac(cfg.token, 'ext:' + h.challenge);
    connected = true; lastError = '';
    clearTimeout(dropTimer);
    // A daemon that connects now knows nothing about interception an earlier one switched on: nobody would answer.
    for (const id of [...fetchOn.keys()]) detach(id);
    pollLoop();
  } catch (e) {
    lastError = /pilot\.config\.json|Failed to fetch/.test(String(e)) && !cfg ? 'not paired: run `pilot setup`' : String(e.message || e);
  } finally { connecting = false; }
}

async function pollLoop() {
  while (connected && enabled) {
    try {
      const { cmds } = await post('/ext/poll', { info: await info() });
      for (const c of cmds || []) run(c);
      chrome.runtime.getPlatformInfo(() => {}); // extension API call: keeps the worker alive while the bridge is in use
    } catch (e) {
      connected = false; lastError = 'daemon not running';
      // If the daemon vanished mid-task: first make sure nothing held can reach the server, then release every tab.
      await failClosed().catch(() => {});
      clearTimeout(dropTimer);
      dropTimer = setTimeout(() => { if (!connected) detachAll(); }, 5000);
    }
  }
}

async function run(c) {
  let out;
  try { out = { id: c.id, ok: true, result: await exec(c) }; }
  catch (e) { out = { id: c.id, ok: false, error: String((e && e.message) || e) }; }
  try { await post('/ext/result', out); } catch {}
}

const CHROME_API = new Set([
  'tabs.query', 'tabs.get', 'tabs.create', 'tabs.update', 'tabs.remove', 'tabs.reload', 'tabs.goBack', 'tabs.goForward',
  'windows.get', 'windows.getAll', 'windows.getLastFocused', 'windows.update', 'windows.create', 'windows.remove',
]);

async function ensureAttached(tabId) {
  if (attached.has(tabId)) return;
  try { await chrome.debugger.attach({ tabId }, '1.3'); }
  catch (e) { if (!/already attached/i.test(String(e.message))) throw e; }
  attached.add(tabId);
}

async function exec(c) {
  switch (c.type) {
    case 'cdp': {
      await ensureAttached(c.tabId);
      const r = await chrome.debugger.sendCommand(target(c.tabId, c.sessionId), c.method, c.params || {});
      if (c.method === 'Fetch.enable') { if (!fetchOn.has(c.tabId)) fetchOn.set(c.tabId, new Set()); fetchOn.get(c.tabId).add(c.sessionId || ''); }
      else if (c.method === 'Fetch.disable') { const set = fetchOn.get(c.tabId); if (set) { set.delete(c.sessionId || ''); if (!set.size) fetchOn.delete(c.tabId); } }
      else if (c.params && c.params.requestId && /^Fetch\.(continue|fulfill|fail)/.test(c.method)) paused.delete(pkey(c.tabId, c.sessionId, c.params.requestId));
      return r;
    }
    case 'chrome': {
      if (!CHROME_API.has(c.api)) throw new Error('api not allowed: ' + c.api);
      const [ns, fn] = c.api.split('.');
      return await chrome[ns][fn](...(c.args || []));
    }
    case 'detach': {
      for (const id of c.tabId == null ? [...attached] : [c.tabId]) await detach(id);
      return true;
    }
    case 'fetch': {
      const r = await fetch(c.url, { credentials: 'include', cache: c.cache || 'force-cache', redirect: 'follow' });
      const buf = await r.arrayBuffer();
      if (buf.byteLength > (c.max || 40e6)) throw new Error('too large: ' + buf.byteLength);
      return { status: r.status, mime: r.headers.get('content-type') || '', url: r.url, b64: b64(buf) };
    }
    case 'own': {
      await loadOwned();
      if (c.op === 'list') await regroup();
      if (c.op === 'add') { owned.set(c.tabId, c.meta || {}); await saveOwned(); return true; }
      if (c.op === 'remove') { const had = owned.delete(c.tabId); if (had) await saveOwned(); return had; }
      // the pinned target outlives a daemon restart the same way: else the next command would land on whatever tab is in front
      if (c.op === 'pin') { await chrome.storage.session.set({ pin: c.tabId ?? null }); return true; }
      if (c.op === 'pinned') { const { pin } = await chrome.storage.session.get(['pin']); return pin != null && (await chrome.tabs.get(pin).catch(() => null)) ? pin : null; }
      const live = new Set((await chrome.tabs.query({})).map((t) => t.id));   // list: forget the ones whose tab is gone
      let changed = false;
      for (const id of [...owned.keys()]) if (!live.has(id)) { owned.delete(id); changed = true; }
      if (changed) await saveOwned();
      return [...owned].map(([tabId, meta]) => ({ ...meta, tabId }));
    }
    // Put tabs into their window's "Pilot" tab group (made on first use), so the tabs the agent opened are easy to tell
    // from the person's own. Takes one tab (tabId) or several (tabIds); ungroup takes them out again.
    case 'group': {
      if (!chrome.tabGroups || !chrome.tabs.group) return { ok: false, why: 'this browser has no tab groups' };
      const title = c.title || 'Pilot', byWin = new Map();
      for (const id of c.tabIds || (c.tabId != null ? [c.tabId] : [])) {
        const t = await chrome.tabs.get(id).catch(() => null);
        if (t) { if (!byWin.has(t.windowId)) byWin.set(t.windowId, []); byWin.get(t.windowId).push(t); }
      }
      if (!byWin.size) return { ok: false, why: 'no such tab' };
      if (c.ungroup) { const ids = [...byWin.values()].flat().filter((t) => t.groupId >= 0).map((t) => t.id); if (ids.length) await chrome.tabs.ungroup(ids); return { ok: true }; }
      let groupId = null, created = false;
      for (const [windowId, tabs] of byWin) {
        const have = (await chrome.tabGroups.query({ windowId })).find((g) => g.title === title);
        const ids = tabs.filter((t) => !have || t.groupId !== have.id).map((t) => t.id);
        if (have) { if (ids.length) await chrome.tabs.group({ tabIds: ids, groupId: have.id }); groupId = have.id; continue; }
        groupId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
        await chrome.tabGroups.update(groupId, { title, color: c.color || 'orange' });
        created = true;
      }
      return { ok: true, groupId, created };
    }
    case 'info': return await info();
    default: throw new Error('unknown command ' + c.type);
  }
}

function b64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

async function detach(tabId) {
  attached.delete(tabId); fetchOn.delete(tabId);
  for (const [k, e] of paused) if (e.tabId === tabId) { if (e.write) await chrome.debugger.sendCommand(target(e.tabId, e.sessionId), 'Fetch.failRequest', { requestId: e.requestId, errorReason: 'Aborted' }).catch(() => {}); paused.delete(k); }
  try { await chrome.debugger.detach({ tabId }); } catch {}
}
function detachAll() { for (const id of [...attached]) detach(id); }

function pushEvent(ev) {
  if (!connected) return;
  evQueue.push(ev);
  if (!evTimer) evTimer = setTimeout(async () => {
    evTimer = null;
    const events = evQueue; evQueue = [];
    try { await post('/ext/events', { events }); } catch {}
  }, 20);
}

chrome.debugger.onEvent.addListener((src, method, params) => {
  if (src.tabId == null) return;
  if (method === 'Fetch.requestPaused' && params.responseStatusCode === undefined && !params.responseErrorReason) {
    const e = { tabId: src.tabId, sessionId: src.sessionId, requestId: params.requestId, write: !/^(GET|HEAD|OPTIONS)$/i.test(params.request.method) };
    if (!connected) return settle(e);            // no daemon to ask: reads go on, anything else is refused
    paused.set(pkey(e.tabId, e.sessionId, e.requestId), e);
    if (paused.size > 5000) paused.delete(paused.keys().next().value);
  }
  pushEvent({ tabId: src.tabId, sessionId: src.sessionId, method, params });
});
chrome.debugger.onDetach.addListener((src, reason) => {
  if (src.tabId == null) return;
  // Debugging was cancelled from the browser's own banner while requests of this tab were being answered for it: the
  // page may believe things that never happened. Reloading it is the one way to be sure it does not act on them.
  if (!src.sessionId && fetchOn.has(src.tabId) && reason === 'canceled_by_user') chrome.tabs.reload(src.tabId).catch(() => {});
  if (src.sessionId) { const set = fetchOn.get(src.tabId); if (set) set.delete(src.sessionId); return; }
  fetchOn.delete(src.tabId);
  for (const [k, e] of paused) if (e.tabId === src.tabId) paused.delete(k);
  attached.delete(src.tabId);
  pushEvent({ tabId: src.tabId, method: 'Pilot.detached', params: { reason } });
});
chrome.tabs.onRemoved.addListener((tabId) => {
  attached.delete(tabId); fetchOn.delete(tabId);
  loadOwned().then(() => { if (owned.delete(tabId)) saveOwned(); });
});
// While pilot is attached to a tab, say when a tab is created: a page it is driving may have opened it (a link with
// target=_blank, window.open, a sign-in popup), and the daemon then carries on there. The browser's own idea of the
// "opener" is the tab in front, not the page that opened it, so the daemon matches this with what the page reports.
// Nothing is sent while pilot is attached to nothing.
chrome.tabs.onCreated.addListener((tab) => {
  if (!connected || !attached.size) return;
  pushEvent({ tabId: tab.openerTabId ?? -1, method: 'Pilot.tabOpened', params: { tabId: tab.id, windowId: tab.windowId, opener: tab.openerTabId ?? null } });
});

// "Whichever browser I'm using": remember when a window of this browser last had focus.
function focused() { lastFocus = Date.now(); chrome.storage.local.set({ lastFocus }); connect(); }
chrome.windows.onFocusChanged.addListener((id) => { if (id !== chrome.windows.WINDOW_ID_NONE) focused(); });
chrome.tabs.onActivated.addListener(focused);

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  (async () => {
    if (msg.type === 'status') return { connected, enabled, lastError, port: cfg && cfg.port, attached: [...attached], ...(await info()) };
    if (msg.type === 'enable') {
      enabled = !!msg.value; await chrome.storage.local.set({ enabled });
      if (!enabled) { connected = false; detachAll(); } else connect();
      return { enabled };
    }
    if (msg.type === 'label') { await chrome.storage.local.set({ label: msg.value }); return {}; }
    if (msg.type === 'detachAll') { detachAll(); return {}; }
  })().then(reply);
  return true;
});

async function boot() {
  const st = await chrome.storage.local.get(['enabled']);
  enabled = st.enabled !== false;
  chrome.alarms.create('bp-wake', { periodInMinutes: 0.5 }); // resurrects the worker if the browser ever stops it
  loadOwned();
  connect();
}
chrome.alarms.onAlarm.addListener(() => connect());
chrome.runtime.onStartup.addListener(boot);
chrome.runtime.onInstalled.addListener(boot);
setInterval(() => { if (enabled) { chrome.runtime.getPlatformInfo(() => {}); connect(); } }, RETRY_MS);
boot();
