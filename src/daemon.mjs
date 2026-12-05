// Browser Pilot daemon: one local process that the extension(s) connect to and the `pilot` CLI talks to.
// Listens on 127.0.0.1 only. CLI calls need the token from ~/.browser-pilot/config.json; browsers cannot forge them.
import http from 'node:http';
import { Bridge, isInternalUrl } from './bridge.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { ensureConfig, buildId, readBody, safeJson, parseArgs, sleep, suggest, EXT_DIR } from './util.mjs';
import { handleOf } from './tabs.mjs';
import { logged } from './context.mjs';

const cfg = ensureConfig();
const bridge = new Bridge(cfg);
const BUILD = buildId();
const state = { pinned: null, pinAsked: new Set(), started: Date.now(), lastRpc: Date.now(), busy: 0, servers: new Map() };
const IDLE_EXIT_MS = (Number(process.env.BROWSER_PILOT_IDLE_MIN) || 120) * 60000;
const STICKY_IDLE_MS = 10 * 60000;

const BOOLS = ['reload', 'full', 'bg', 'main', 'json', 'clear', 'enter', 'all', 'hires', 'replay', 'live', 'probe-maps',
  'with-storage', 'force', 'viewport', 'bodies', 'active', 'quiet', 'deep', 'guard', 'keep', 'slow', 'focused', 'mirror-only', 'lite', 'here', 'source-stack', 'find', 'isolated', 'double', 'values', 'stop', 'responsive', 'states', 'static', 'dry-run',
  'echo', 'fail', 'trace', 'once', 'hold', 'send-to-server', 'current', 'writes', 'strict', 'retry', 'gone', 'open-routes', 'live-timers', 'no-forms', 'no-carousels', 'right', 'always', 'mobile', 'nested',
  'mine', 'window', 'keep-target', 'new', 'delete', 'diff', 'reuse', 'projects', 'hashed-classes', 'tree', 'summary', 'no-probe', 'buttons-only', 'sim', 'freeze'];
// Commands that run for minutes: their start, progress and end go to the daemon log, so a run can be read afterwards.
const LONG = new Set(['site', 'crawl', 'clone', 'scaffold', 'explore', 'verify', 'contract', 'record', 'qa', 'rl']);
const MULTI = ['set', 'del', 'from'];

const NO_BROWSER = `No browser is connected to Browser Pilot.
  - First time? Run \`pilot setup\` (30-second, one-time extension install).
  - Already installed? Click the Browser Pilot toolbar icon and switch on "Allow Claude to connect".`;

const commands = {};
for (const mod of ['control', 'clone', 'verify', 'flow', 'target', 'scaffold', 'site', 'simcmd', 'context', 'query', 'flowspec', 'qa', 'rl']) {
  try { Object.assign(commands, (await import(`./${mod}.mjs`)).commands); }
  catch (e) { console.error(`[daemon] module ${mod} failed to load:`, e.stack || e); }
}

/** Reload a memory-saver-discarded tab where it sits (it stays in the background) and wait for it to be a page again. */
async function reviveTab(browser, tab) {
  await browser.chrome('tabs.reload', tab.id).catch(() => {});
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    let t = await browser.chrome('tabs.get', tab.id).catch(() => null);
    if (!t) t = (await browser.chrome('tabs.query', { windowId: tab.windowId, index: tab.index }).catch(() => []))[0];   // the id can change when a tab is restored
    if (t && !t.discarded && t.status === 'complete') return { ...tab, id: t.id, url: t.url || tab.url, title: t.title || tab.title, discarded: false };
  }
  throw new Error(`The tab "${tab.title || tab.url}" was unloaded by the browser to save memory and did not come back within 20s. Click it once, then try again.`);
}

/** A daemon that has just started asks each browser once which tab was pinned: the target must not move because the daemon restarted. */
async function recallPin(browsers) {
  for (const b of browsers) {
    if (state.pinned) return;
    if (state.pinAsked.has(b.id)) continue;
    state.pinAsked.add(b.id);
    const id = await bridge.work.pinned(b);
    if (id != null) state.pinned = { browserId: b.id, tabId: id };
  }
}

/** Why there is no target after the working tab closed, and what is in front instead (pilot's own tab or the user's). */
async function lostText(browsers) {
  const b = browsers[0], act = b ? await b.activeTab().catch(() => null) : null;
  const own = act ? await bridge.work.get(b, act.id).catch(() => null) : null;
  const front = act && !isInternalUrl(act.url)
    ? `: the tab in front now is ${own ? `pilot's ${handleOf(own)}` : "one of the user's own"} (${JSON.stringify((act.title || '').slice(0, 50))} ${act.url.slice(0, 90)})` : '';
  return `The tab pilot was working in (${state.lost.label}) is closed, and pilot does not move on to another tab by itself${front}.`
    + ' Say which tab: --tab ID on the command (pilot tabs lists them), pilot use ID, pilot open URL, or pilot use active to follow the tab in front.';
}

/** passive: only say which tab is meant (to close, pin or show it); do not attach to it. cmd: the command asking. */
async function resolveTarget(flags = {}, { wait = 9000, passive = false, cmd = '' } = {}) {
  if (!(await bridge.waitForBrowser(wait))) throw new Error(NO_BROWSER);
  let browsers = bridge.list();
  if (flags.browser) {
    const q = String(flags.browser).toLowerCase();
    browsers = browsers.filter((b) => b.short === q || b.id.startsWith(q) || b.name.toLowerCase().includes(q));
    if (!browsers.length) throw new Error(`No connected browser matches "${flags.browser}". Run: pilot status`);
  }
  browsers.sort((a, b) => b.lastFocus - a.lastFocus);
  const make = async (browser, tab) => {
    if (passive) return { browser, tab, session: bridge.sessions.get(browser.id + ':' + tab.id) || null };
    if (isInternalUrl(tab.url)) throw new Error(`"${tab.url || 'this tab'}" is an internal browser page and cannot be driven. Switch to a normal web page (or pass --tab).`);
    if (tab.discarded && browser.kind === 'extension') tab = await reviveTab(browser, tab);
    const session = bridge.session(browser, tab.id);
    if (session.state.sim) session.state.sim.touched = Date.now();
    await session.enable('Page').catch(() => {});     // so a JavaScript dialog is seen and answered instead of freezing the command
    const d = session.dialogOpen;
    if (d && cmd !== 'dialog') throw new Error(`A ${d.type} dialog is open in this tab and holds the page still: ${JSON.stringify(d.message.slice(0, 200))}\nIt came up while nobody was driving, so it was left for the user. Answer it first: pilot dialog accept${d.type === 'prompt' ? ' "TEXT"' : ''}   or   pilot dialog dismiss`);
    return { browser, tab, session };
  };
  if (flags.tab === '') throw new Error('--tab needs a value: a tab id from `pilot tabs`, or part of its title or URL.');
  if (flags.tab != null && flags.tab !== true) {
    const want = String(flags.tab), m = /^(b\d+):(.+)$/.exec(want), bq = m && m[1], tq = (m ? m[2] : want).toLowerCase();
    for (const b of browsers) {
      if (bq && b.short !== bq) continue;
      const tabs = await b.tabs();
      let t = tabs.find((x) => String(x.id).toLowerCase() === tq);
      if (!t) { const own = await bridge.work.find(b, tq).catch(() => null); if (own) t = tabs.find((x) => x.id === own.tabId); }   // t3, or the name it was opened with
      if (!t && tq.length >= 6) t = tabs.find((x) => String(x.id).toLowerCase().startsWith(tq));
      // a number is a tab id, never a piece of a title or address: a mistyped id must not land on some other tab
      if (!t && !/^\d+$/.test(tq)) { const hit = tabs.filter((x) => (x.url + ' ' + x.title).toLowerCase().includes(tq)); t = hit.find((x) => x.active) || hit[0]; }
      if (t) return make(b, t);
    }
    // A handle or a name that matches nothing: say which of pilot's own tabs exist, or that there are none, which after
    // a browser restart is the reason (pilot's own list lives in the browser session and goes with it).
    let more = '';
    if (/^t\d+$/i.test(tq) || (/^[a-z][\w-]{0,29}$/i.test(tq) && !/^\d+$/.test(tq))) {
      const own = [];
      for (const b of browsers) for (const e of await bridge.work.list(b).catch(() => [])) own.push(handleOf(e) + (e.name ? ' ' + JSON.stringify(e.name) : ''));
      more = own.length ? ` pilot's own tabs now: ${own.slice(0, 12).join(', ')}.`
        : ' pilot has no tabs of its own open now. Its handles and names last as long as the browser session: when the browser restarts (or the extension is reloaded) they are forgotten, and tabs it had opened count as the user\'s. Open the page again: pilot open URL --name NAME.';
    }
    throw new Error(`No tab matches "${want}".${more} Run: pilot tabs`);
  }
  await recallPin(browsers);
  if (state.pinned) {
    const b = bridge.browsers.get(state.pinned.browserId);
    const t = b && b.connected && (await b.tabs()).find((x) => x.id === state.pinned.tabId);
    if (t) return make(b, t);
    const e = b && b.connected ? await bridge.work.get(b, state.pinned.tabId).catch(() => null) : null;
    state.lost = { label: e ? handleOf(e) + (e.name ? ' ' + JSON.stringify(e.name) : '') : 'tab ' + state.pinned.tabId };
    state.pinned = null;
    if (b && b.connected) await bridge.work.pin(b, null);
  }
  // The tab pilot was working in was closed (by pilot or by the user). Falling through to the tab in front would send
  // the next click to a page nobody chose, often the user's own signed-in tab: refuse until the caller names one.
  if (state.lost) throw new Error(await lostText(browsers));
  for (const b of browsers) { const t = await b.activeTab(); if (t && !isInternalUrl(t.url)) return make(b, t); }
  throw new Error('No normal web page is open in the connected browser. Open the page you want and try again.');
}

commands.status = async (ctx) => {
  await bridge.waitForBrowser(ctx.flags.wait ? Number(ctx.flags.wait) : 3500);
  const lines = [`daemon   running on 127.0.0.1:${cfg.port} (pid ${process.pid}, up ${Math.round((Date.now() - state.started) / 1000)}s)`];
  const list = bridge.list().sort((a, b) => b.lastFocus - a.lastFocus);
  await recallPin(list).catch(() => {});
  if (!list.length) lines.push('browsers none connected', '', NO_BROWSER);
  for (const b of list) {
    const tabs = await b.tabs().catch(() => []);
    const act = await b.activeTab().catch(() => null);
    lines.push(`browser  ${b.short}  ${b.name} ${b.info.version || ''}  (${tabs.length} tabs, via ${b.kind})`);
    // the extension folder was updated but the browser still runs the build it loaded: it only changes on a reload
    const disk = (() => { try { return JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8')).version; } catch { return null; } })();
    const loaded = b.kind === 'extension' ? String((b.info && b.info.ext) || '') : '';
    const older = (x, y) => { const p = x.split('.').map(Number), q = y.split('.').map(Number); for (let i = 0; i < 3; i++) if ((p[i] || 0) !== (q[i] || 0)) return (p[i] || 0) < (q[i] || 0); return false; };
    if (disk && loaded && older(loaded, disk)) lines.push(`  reload the extension: this browser runs Browser Pilot ${loaded}, the folder holds ${disk} (extensions page → Browser Pilot → reload, once per profile)`);
    if (act) lines.push(`  active ${act.id}  ${act.title.slice(0, 60)}  ${act.url.slice(0, 90)}`);
    const own = await bridge.work.list(b).catch(() => []);
    if (own.length) lines.push(`  own    ${own.length} tab${own.length === 1 ? '' : 's'} opened by pilot: ${own.map((e) => handleOf(e) + (e.name ? ' ' + e.name : '')).join(', ')}  (pilot tabs --mine · pilot close --all)`);
  }
  if (state.pinned) lines.push(`pinned   tab ${state.pinned.tabId} (pilot use active to unpin)`);
  const att = [...bridge.sessions.values()].map((s) => s.tabId);
  if (att.length) lines.push(`attached ${att.join(', ')}`);
  for (const s of bridge.sessions.values()) if (s.state.sim) lines.push(`simulating tab ${s.tabId}: writes are answered in the browser and not sent (pilot sim status · pilot sim off)`);
  return lines.join('\n');
};
commands.connect = async (ctx) => {
  const b = await bridge.addCdp(ctx.args[0] || '9222');
  return `connected ${b.short}: ${b.name}`;
};
commands.detach = async () => { const n = bridge.sessions.size; await bridge.releaseAll(); return `released ${n} tab${n === 1 ? '' : 's'}`; };

const server = http.createServer(async (req, res) => {
  const end = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  try {
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')) return end(403, { error: 'bad host' });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/ext/')) return await bridge.handleExt(req, res, url);
    if (req.headers.origin || req.headers['x-bp-token'] !== cfg.token) return end(401, { error: 'unauthorized' });
    if (url.pathname === '/status') return end(200, { ok: true, build: BUILD, pid: process.pid, browsers: bridge.list().length, busy: state.busy, holds: [...bridge.sessions.values()].filter((s) => s.holds > 0).length });
    if (url.pathname === '/shutdown') { end(200, { ok: true }); return shutdown(); }
    if (url.pathname === '/rpc' && req.method === 'POST') {
      const body = safeJson((await readBody(req)).toString('utf8'), {});
      const [name, ...rest] = body.argv || [];
      const fn = commands[name];
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const emit = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch {} };
      if (!fn) { const near = suggest(name, Object.keys(commands).filter((k) => !k.startsWith('_'))); emit({ ok: false, error: `Unknown command "${name}".${near.length ? ` Did you mean: ${near.map((c) => 'pilot ' + c).join(', ')}?` : ''} All commands: pilot help` }); return res.end(); }
      const { _: args, flags } = parseArgs(rest, BOOLS, name === 'sim' ? MULTI : []);
      // PILOT_TAB / PILOT_BROWSER in the caller's environment: its own default target, so several agents can each keep
      // working in their own tab without passing --tab every time and without sharing one pinned tab.
      const env = body.env || {};
      if (flags.tab === undefined && env.tab) flags.tab = String(env.tab);
      if (flags.browser === undefined && env.browser) flags.browser = String(env.browser);
      // If the caller goes away (killed, timed out, its pipe closed) the work stops at its next safe point instead of
      // carrying on unseen in the user's browser.
      const ac = new AbortController(), t0 = Date.now(), long = LONG.has(name) || (name === 'sim' && args[0] === 'variants');
      const label = [name, /^[a-z][a-z-]*$/.test(args[0] || '') ? args[0] : '', ...Object.keys(flags).map((k) => '--' + k)].filter(Boolean).join(' ');
      let finished = false;
      res.on('close', () => { if (!finished) { ac.abort(); console.error(`[${name}] the caller disconnected: cancelling`); } });
      if (long) console.error(`[${name}] start: ${label}`);
      // While a command works on a tab, what the page does (a dialog, a new tab) is the command's doing, not the user's.
      const acting = new Set();
      const track = async (p) => { const t = await p; if (t.session && !acting.has(t.session)) { acting.add(t.session); t.session.acting++; } return t; };
      const ctx = {
        name, args, flags, cwd: body.cwd || process.cwd(), bridge, state, cfg, signal: ac.signal, authKey: env.authKey ? String(env.authKey) : undefined,   // AUTH_KEY of the caller, for pilot rl only
        cancelled: () => ac.signal.aborted,
        log: (msg) => { emit({ log: String(msg) }); if (long) console.error(`[${name}] ${String(msg).split('\n')[0].slice(0, 300)}`); },
        target: (opts) => track(resolveTarget(flags, { ...opts, cmd: name })),
        targetFor: (f, opts) => track(resolveTarget(f, { ...opts, cmd: name })),
      };
      state.busy++; state.lastRpc = Date.now();
      const took = () => Math.round((Date.now() - t0) / 1000) + 's';
      // what was captured or checked is noted in the project's saved context, so the next session sees where this one stopped
      const note = (out, err) => { try { logged(ctx.cwd, name, name === 'sim' ? rest.slice(0, 2) : rest, typeof out === 'string' ? out : '', err); } catch {} };
      try {
        const out = await fn(ctx); note(out, null); emit({ ok: true, out });
        if (long || Date.now() - t0 > 5000) console.error(`[${name}] ${ac.signal.aborted ? 'cancelled' : 'done'} in ${took()}: ${label}`);
      }
      catch (e) {
        note('', String((e && e.message) || e).split('\n')[0]);
        emit({ ok: false, error: String((e && e.message) || e), stack: process.env.BROWSER_PILOT_DEBUG ? e.stack : undefined });
        if (ac.signal.aborted) console.error(`[${name}] cancelled after ${took()}: ${String((e && e.message) || e).split('\n')[0]}`);
        else console.error(`[${name}] failed after ${took()}:`, e.stack || e);
      }
      finally { finished = true; state.busy--; state.lastRpc = Date.now(); for (const s of acting) { s.acting--; s.lastAct = Date.now(); } }
      return res.end();
    }
    end(404, { error: 'not found' });
  } catch (e) { try { end(500, { error: String(e.message || e) }); } catch {} }
});

async function shutdown() {
  // a tab left in a simulated state must not start sending for real: tell each page first, then let go
  try { await Promise.race([Promise.all([...bridge.sessions.values()].filter((s) => s.state.sim).map((s) => s.state.sim.stop({ keep: true, reason: 'the pilot daemon stopped' }))), sleep(2500)]); } catch {}
  try { await Promise.race([bridge.releaseAll(), sleep(1500)]); } catch {}
  for (const s of state.servers.values()) { try { s.kill(); } catch {} }
  process.exit(0);
}

// Housekeeping: drop the "being debugged" banner when a tab is no longer in use; exit when nobody needs us.
setInterval(() => {
  const now = Date.now();
  for (const s of bridge.sessions.values()) {
    if (s.holds > 0 || state.busy) continue;
    if (now - s.lastUsed > (s.sticky ? STICKY_IDLE_MS : 4000)) bridge.release(s).catch(() => {});
  }
  if (!state.busy && now - state.lastRpc > IDLE_EXIT_MS && ![...bridge.sessions.values()].some((s) => s.holds)) shutdown();
}, 2000).unref();

server.on('error', (e) => { console.error('[daemon] cannot listen:', e.message); process.exit(e.code === 'EADDRINUSE' ? 3 : 1); });
server.listen(cfg.port, '127.0.0.1', async () => {
  console.error(`[daemon] listening on 127.0.0.1:${cfg.port} build ${BUILD}`);
  if (process.env.BROWSER_PILOT_CDP) { try { await bridge.addCdp(process.env.BROWSER_PILOT_CDP); } catch (e) { console.error('[daemon] cdp connect failed:', e.message); } }
});
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
process.on('unhandledRejection', (e) => console.error('[daemon] unhandled rejection:', e && e.stack || e));
process.on('uncaughtException', (e) => console.error('[daemon] uncaught exception:', e && e.stack || e));
