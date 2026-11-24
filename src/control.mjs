// Drive commands: tabs, navigation, snapshot refs, trusted input, screenshots, console/network, write guard.
import fs from 'node:fs';
import path from 'node:path';
import { sleep, ensureDir, fmtBytes } from './util.mjs';
import { isInternalUrl } from './bridge.mjs';
import { Recorder, Guard, isApi } from './net.mjs';
import * as png from './png.mjs';
import { pilotDir } from './target.mjs';

/**
 * A tab that is not on screen (background tab, minimised or covered window) is not painted: no animation frames,
 * no IntersectionObserver callbacks, no lazy loading, throttled timers, sometimes frozen outright.
 * While we work on it we ask the browser to treat it as the focused, visible page; nothing changes on screen.
 */
export async function keepAwake(s, { screencast = true } = {}) {
  await s.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});                 // thaw a frozen tab
  const focus = await s.send('Emulation.setFocusEmulationEnabled', { enabled: true }).then(() => true, () => false);
  const off = s.on('Page.screencastFrame', (p) => { s.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); });
  if (screencast) await s.send('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 24, maxHeight: 24, everyNthFrame: 30 }).catch(() => {});
  // A tab that was reloaded while hidden (e.g. after the browser unloaded it to save memory) has never been laid out
  // at a real size: its viewport is 0 or 1 px wide. Give it the size of the tab that is showing in the same window.
  let sized = false;
  try {
    const dim = await s.send('Runtime.evaluate', { expression: 'innerWidth + "x" + innerHeight', returnByValue: true });
    const [w, h] = String(dim.result.value).split('x').map(Number);
    if (!(w >= 200 && h >= 150)) {
      let width = 1440, height = 900;
      if (s.browser.kind === 'extension') {
        const me = await s.browser.chrome('tabs.get', s.tabId);
        const [front] = await s.browser.chrome('tabs.query', { active: true, windowId: me.windowId });
        if (front && front.width >= 200 && front.height >= 150) { width = front.width; height = front.height; }
      }
      await s.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
      sized = true;
      await sleep(250);
    }
  } catch { /* cannot measure: leave the page as it is */ }
  return async () => {
    off(); if (screencast) await s.send('Page.stopScreencast').catch(() => {});
    if (sized) await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    if (focus) await s.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
  };
}

/** Wait until the page stops loading things. Polled from here because hidden tabs throttle in-page timers. */
export async function settle(s, { quiet = 600, max = 12000, dom = false } = {}) {
  const t0 = Date.now();
  let last = null, since = Date.now();
  while (Date.now() - t0 < max) {
    let p;
    try { p = await s.call('probe'); } catch { await sleep(200); continue; }
    const sig = [p.ready, p.res, p.imgs, p.fonts, p.h, p.url, dom ? p.mut : 0].join('|');
    if (sig !== last) { last = sig; since = Date.now(); }
    else if (p.ready === 'complete' && p.imgs === 0 && p.fonts !== 'loading' && Date.now() - since >= quiet) return true;
    await sleep(110);
  }
  return false;
}

export async function navigate(s, url, { max = 30000 } = {}) {
  await s.enable('Page');
  const loaded = s.waitEvent('Page.loadEventFired', () => true, max).catch(() => null);
  const r = await s.send('Page.navigate', { url });
  if (r.errorText && !/ERR_ABORTED/.test(r.errorText)) throw new Error(`Could not open ${url}: ${r.errorText}`);
  if (r.loaderId) await loaded;
  s.ctx = null;
  await settle(s, { max: 10000 });
}

/**
 * PNG screenshot at CSS-pixel resolution (1 image px = 1 CSS px, so originals and rebuilds compare directly).
 * full=true captures the whole document in tiles and stitches them.
 */
export async function screenshot(s, { full = false, clip = null, hires = false, maxH = 24000, decoded = false } = {}) {
  const info = await s.call('info');
  const scale = hires ? 1 : 1 / (info.dpr || 1);
  const grab = async (c) => {
    const r = await s.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...c, scale } }, { timeout: 45000 });
    return Buffer.from(r.data, 'base64');
  };
  if (!full) {
    const c = clip ? { x: clip[0], y: clip[1], width: Math.max(1, clip[2]), height: Math.max(1, clip[3]) } : { x: info.scrollX, y: info.scrollY, width: info.vw, height: info.vh };
    const buf = await grab(c);
    return decoded ? { png: buf, image: png.decode(buf) } : { png: buf };
  }
  const W = Math.min(Math.max(info.cw || info.vw, 1), 6000), H = Math.min(Math.max(info.docH, info.vh), maxH), TILE = 4000;
  const tiles = [];
  // Sticky/fixed elements are painted where they sit right now, so a full-page capture has to start from the top.
  const scrolled = info.scrollX || info.scrollY;
  if (scrolled) { await s.eval('scrollTo({left:0,top:0,behavior:"instant"})'); await sleep(180); }
  try {
    for (let y = 0; y < H; y += TILE) tiles.push(await grab({ x: 0, y, width: W, height: Math.min(TILE, H - y) }));
  } finally {
    if (scrolled) await s.eval(`scrollTo({left:${info.scrollX},top:${info.scrollY},behavior:"instant"})`).catch(() => {});
  }
  if (tiles.length === 1 && !decoded) return { png: tiles[0], truncated: info.docH > maxH };
  const image = png.stitch(tiles.map((t) => png.decode(t)));
  return { png: tiles.length === 1 ? tiles[0] : png.encode(image), image, truncated: info.docH > maxH };
}

const KEYS = {
  enter: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '],
  arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
  up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
};
const MODS = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

export async function pressKey(s, combo) {
  const parts = String(combo).split('+');
  const keyName = parts.pop() || '+';
  let modifiers = 0;
  for (const m of parts) { const v = MODS[m.toLowerCase()]; if (!v) throw new Error('Unknown modifier: ' + m); modifiers |= v; }
  let def = KEYS[keyName.toLowerCase()];
  if (!def) {
    if ([...keyName].length !== 1) throw new Error(`Unknown key "${keyName}". Use Enter, Tab, Escape, Backspace, ArrowDown, a, Meta+k …`);
    const up = keyName.toUpperCase();
    def = [keyName, /[a-z]/i.test(keyName) ? 'Key' + up : /\d/.test(keyName) ? 'Digit' + keyName : '', up.charCodeAt(0), keyName];
  }
  const [key, code, vk, text] = def;
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  const withText = text && !(modifiers & ~8);
  await s.send('Input.dispatchKeyEvent', { type: withText ? 'keyDown' : 'rawKeyDown', ...base, ...(withText ? { text, unmodifiedText: text } : {}) });
  await s.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

export async function clickAt(s, x, y, { count = 1 } = {}) {
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: count });
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: count });
}

/** After an action: let the DOM calm down, and say whether we ended up somewhere else. */
export async function afterAction(s, before) {
  await sleep(120);
  await settle(s, { quiet: 350, max: 5000, dom: true });
  const now = await s.call('info').catch(() => null);
  const sim = s.state.sim ? await s.state.sim.brief().catch(() => '') : '';
  return (now && before && now.url !== before.url ? `\nnow at ${now.url}` : '') + sim;
}

const hintFor = (s, t) => s.refHints[t];
const simBrief = (s) => (s.state.sim ? s.state.sim.brief().catch(() => '') : '');
const simMark = (s) => (s.state.sim ? s.call('ensureMark').catch(() => {}) : null);
const need = (v, usage) => { if (v === undefined || v === true || v === '') throw new Error('Usage: pilot ' + usage); return v; };

async function withSession(ctx, fn, { sticky = true, awake = false } = {}) {
  const t = await ctx.target();
  if (sticky) t.session.sticky = true;
  if (!awake) return fn(t.session, t);
  const stop = await keepAwake(t.session, { screencast: false });
  try { return await fn(t.session, t); } finally { await stop().catch(() => {}); }
}
const ACT = { awake: true };

export const commands = {
  async _chrome(ctx) {
    if (!process.env.BROWSER_PILOT_DEBUG) throw new Error('Unknown command "_chrome". Run: pilot help');
    const b = ctx.bridge.list()[0];
    return JSON.stringify(await b.chrome(ctx.args[0], ...JSON.parse(ctx.args[1] || '[]')));
  },
  async tabs(ctx) {
    if (!(await ctx.bridge.waitForBrowser(7000))) throw new Error('No browser is connected. Run: pilot setup');
    const lines = [];
    for (const b of ctx.bridge.list()) {
      lines.push(`${b.short}  ${b.name} ${b.info.version || ''}`);
      for (const t of await b.tabs()) {
        if (isInternalUrl(t.url) && !ctx.flags.all) continue;
        lines.push(`  ${t.focused ? '▶' : t.active ? '•' : ' '} ${String(t.id).slice(0, 10).padEnd(10)}  ${t.title.slice(0, 48).padEnd(48)}  ${t.url.slice(0, 100)}`);
      }
    }
    return lines.join('\n') + '\n(▶ focused, • active in its window; target one with --tab ID or --tab "part of title/url")';
  },
  async use(ctx) {
    if (!ctx.args[0] || ctx.args[0] === 'active') { ctx.state.pinned = null; return 'following the active tab'; }
    const t = await ctx.targetFor({ ...ctx.flags, tab: ctx.args[0] });
    ctx.state.pinned = { browserId: t.browser.id, tabId: t.tab.id };
    return `pinned tab ${t.tab.id}: ${t.tab.title.slice(0, 60)} (${t.tab.url.slice(0, 80)})`;
  },
  async open(ctx) {
    const url = need(ctx.args[0], 'open URL [--bg]');
    if (!(await ctx.bridge.waitForBrowser(8000))) throw new Error('No browser is connected. Run: pilot setup');
    const list = ctx.bridge.list().sort((a, b) => b.lastFocus - a.lastFocus);
    const b = ctx.flags.browser ? list.find((x) => x.short === ctx.flags.browser || x.name.toLowerCase().includes(String(ctx.flags.browser).toLowerCase())) || list[0] : list[0];
    const tab = await b.createTab(/^[a-z]+:/i.test(url) ? url : 'https://' + url, { active: !ctx.flags.bg });
    const s = ctx.bridge.session(b, tab.id); s.sticky = true;
    ctx.state.pinned = { browserId: b.id, tabId: tab.id };
    const stop = await keepAwake(s, { screencast: false });
    try { await sleep(300); await settle(s, { max: 15000 }); } finally { await stop().catch(() => {}); }
    const i = await s.call('info');
    return `opened tab ${tab.id} (now the target): ${i.title} ${i.url}`;
  },
  async goto(ctx) {
    const url = need(ctx.args[0], 'goto URL');
    return withSession(ctx, async (s) => { await navigate(s, /^[a-z]+:/i.test(url) ? url : 'https://' + url); const i = await s.call('info'); return `${i.title}\n${i.url}` + (await simBrief(s)); }, ACT);
  },
  async reload(ctx) {
    return withSession(ctx, async (s) => {
      await s.enable('Page');
      const loaded = s.waitEvent('Page.loadEventFired', () => true, s.state.sim ? 8000 : 30000).then(() => true, () => false);
      await s.send('Page.reload', {}); const ok = await loaded; s.ctx = null; await settle(s);
      return (ok ? 'reloaded ' : 'NOT reloaded ') + (await s.call('info')).url + (await simBrief(s));
    }, ACT);
  },
  async back(ctx) { return history(ctx, -1); },
  async forward(ctx) { return history(ctx, 1); },
  async close(ctx) {
    const t = ctx.args[0] ? await ctx.targetFor({ ...ctx.flags, tab: ctx.args[0] }) : await ctx.target();
    await ctx.bridge.release(t.session).catch(() => {});
    await t.browser.closeTab(t.tab.id);
    if (ctx.state.pinned && ctx.state.pinned.tabId === t.tab.id) ctx.state.pinned = null;
    return `closed ${t.tab.title || t.tab.url}`;
  },

  async snap(ctx) {
    return withSession(ctx, async (s) => {
      const r = await s.call('snapshot', { viewport: !!ctx.flags.viewport, max: ctx.flags.all ? 5000 : Number(ctx.flags.max) || 350 });
      Object.assign(s.refHints, r.hints);
      return r.text;
    }, ACT);
  },
  async click(ctx) {
    const t = need(ctx.args[0], 'click REF');
    return withSession(ctx, async (s) => {
      const before = await s.call('info'), p = await s.call('point', t, hintFor(s, t));
      await simMark(s);
      await clickAt(s, p.x, p.y, { count: ctx.flags.double ? 2 : 1 });
      return `clicked ${p.desc}${p.obscuredBy ? `  (warning: covered by ${p.obscuredBy})` : ''}` + (await afterAction(s, before));
    }, ACT);
  },
  async hover(ctx) {
    const t = need(ctx.args[0], 'hover REF');
    return withSession(ctx, async (s) => { const p = await s.call('point', t, hintFor(s, t)); await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await sleep(250); return 'hovering ' + p.desc; }, ACT);
  },
  async type(ctx) {
    const t = need(ctx.args[0], 'type REF TEXT [--enter] [--clear]'), text = String(need(ctx.args[1], 'type REF TEXT'));
    return withSession(ctx, async (s) => {
      const before = await s.call('info'), p = await s.call('point', t, hintFor(s, t));
      await simMark(s);
      await clickAt(s, p.x, p.y);
      const f = await s.call('focus', t, hintFor(s, t), !!ctx.flags.clear);
      if (ctx.flags.clear && f.hasText) await pressKey(s, 'Backspace');
      if (ctx.flags.slow) for (const ch of text) { await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); await sleep(25); }
      else await s.send('Input.insertText', { text });
      if (ctx.flags.enter) await pressKey(s, 'Enter');
      return `typed into ${f.desc}` + (ctx.flags.enter ? await afterAction(s, before) : '');
    }, ACT);
  },
  async press(ctx) {
    const k = need(ctx.args[0], 'press KEY   (Enter, Tab, Escape, ArrowDown, Meta+k …)');
    return withSession(ctx, async (s) => { const before = await s.call('info'); await simMark(s); await pressKey(s, k); return 'pressed ' + k + (await afterAction(s, before)); }, ACT);
  },
  async select(ctx) {
    const t = need(ctx.args[0], 'select REF VALUE'), v = String(need(ctx.args[1], 'select REF VALUE'));
    return withSession(ctx, async (s) => 'selected ' + (await s.call('selectOption', t, hintFor(s, t), v)), ACT);
  },
  async scroll(ctx) {
    const a = ctx.args[0] || 'down';
    return withSession(ctx, async (s) => {
      const isDir = /^(up|down|top|bottom|-?\d+)$/.test(a);
      const r = await s.call('scrollBy', isDir ? a : null, isDir ? null : a);
      await sleep(250);
      return `scrolled to ${r.y ?? r.scrollY}${r.max != null ? ' / ' + Math.max(0, r.max) : ''}`;
    }, ACT);
  },
  async wait(ctx) {
    const a = String(ctx.args[0] ?? 'idle'), max = Number(ctx.flags.timeout) || 15000;
    return withSession(ctx, async (s) => {
      if (/^\d+$/.test(a)) { await sleep(Math.min(Number(a), 120000)); return `waited ${a}ms`; }
      if (a === 'idle') return (await settle(s, { max })) ? 'page is idle' : `still busy after ${max}ms`;
      const t0 = Date.now();
      while (Date.now() - t0 < max) { if (await s.call('check', a).catch(() => false)) return `found ${a} after ${Date.now() - t0}ms`; await sleep(150); }
      throw new Error(`"${a}" did not appear within ${max}ms`);
    }, ACT);
  },

  async shot(ctx) {
    return withSession(ctx, async (s) => {
      let clip = null;
      if (ctx.flags.ref || ctx.flags.selector) { const p = await s.call('point', ctx.flags.ref || ctx.flags.selector, hintFor(s, ctx.flags.ref)); clip = await s.eval(`JSON.stringify(__bp.pageRect(__bp.resolve(${JSON.stringify(ctx.flags.ref || ctx.flags.selector)})))`).then(JSON.parse); void p; }
      const r = await screenshot(s, { full: !!ctx.flags.full, clip, hires: !!ctx.flags.hires });
      const file = path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? ctx.flags.out : path.join(pilotDir(ctx.cwd).dir, `shot-${Date.now()}.png`));
      ensureDir(path.dirname(file)); fs.writeFileSync(file, r.png);
      return `${file}${r.truncated ? '  (page is very tall; capture was capped)' : ''}`;
    }, { sticky: false, awake: true });
  },
  async text(ctx) { return withSession(ctx, (s) => s.call('text', ctx.args[0] || null), { sticky: false, awake: true }); },
  async html(ctx) { return withSession(ctx, (s) => s.call('html', ctx.args[0] || null), { sticky: false, awake: true }); },
  async eval(ctx) {
    const js = need(ctx.args.join(' ') || undefined, 'eval JS [--isolated]');
    return withSession(ctx, async (s) => {
      const v = await s.eval(js, { main: !ctx.flags.isolated });
      const out = typeof v === 'string' ? v : v === undefined ? 'undefined' : JSON.stringify(v, null, 2);
      return out.length > 120000 ? out.slice(0, 120000) + `\n… (${out.length} chars, truncated)` : out;
    }, { sticky: false });
  },

  async console(ctx) {
    return withSession(ctx, async (s) => {
      const first = !s.enabled.has('Runtime');
      await s.enable('Runtime'); await s.enable('Log');
      if (ctx.flags.clear) s.console.length = 0;
      if (first) return 'console capture started for this tab (nothing before now is available). Run `pilot console` again after reproducing.';
      return s.console.map((l) => `${new Date(l.t).toISOString().slice(11, 19)} ${l.level.padEnd(9)} ${l.text}`).join('\n') || '(no console messages since capture started)';
    });
  },
  async net(ctx) {
    return withSession(ctx, async (s) => {
      if (ctx.args[0] === 'stop') { if (s.state.rec) { await s.state.rec.stop(); s.state.rec = null; } return 'network capture stopped'; }
      if (!s.state.rec) { s.state.rec = await new Recorder(s, { bodies: 'api' }).start(); return 'network capture started for this tab. Reproduce the action, then run `pilot net` again (`pilot net stop` to end).'; }
      const rec = s.state.rec;
      await rec.flush(3000);
      if (ctx.flags.clear) { rec.entries.length = 0; return 'cleared'; }
      const f = ctx.flags.filter && ctx.flags.filter !== true ? new RegExp(ctx.flags.filter, 'i') : null;
      const rows = rec.entries.filter((e) => (ctx.flags.all || isApi(e)) && (!f || f.test(e.url)));
      const lines = rows.slice(-150).map((e) => {
        let l = `${String(e.status || (e.failed ? 'ERR' : '…')).padEnd(4)} ${e.method.padEnd(6)} ${e.type.padEnd(8)} ${fmtBytes(e.body ? e.body.length : e.size).padStart(9)}  ${e.url.slice(0, 160)}`;
        if (ctx.flags.bodies) {
          if (e.postData) l += '\n       > ' + e.postData.slice(0, 600);
          if (e.body && /json|text|xml/.test(e.mime)) l += '\n       < ' + e.body.toString('utf8').slice(0, 1200);
        }
        return l;
      });
      return lines.join('\n') || '(no API calls captured yet; use --all to include assets)';
    });
  },
  async cookies(ctx) {
    return withSession(ctx, async (s) => {
      const { cookies } = await s.send('Network.getCookies', {});
      return cookies.map((c) => `${c.name.padEnd(34)} ${c.domain.padEnd(28)} ${c.httpOnly ? 'httpOnly ' : ''}${c.secure ? 'secure ' : ''}${c.sameSite || ''}${ctx.flags.values ? '  = ' + c.value : ''}`).join('\n') || '(no cookies)';
    }, { sticky: false });
  },
  async guard(ctx) {
    const a = ctx.args[0] || 'status';
    return withSession(ctx, async (s) => {
      if (s.state.sim) return 'This tab is under `pilot sim`, which already keeps every write from leaving (and answers it). See: pilot sim status';
      if (a === 'on') { if (!s.state.guard) s.state.guard = await new Guard(s, { allow: ctx.flags.allow !== true ? ctx.flags.allow : null }).start(); return 'write guard ON for this tab: reads pass through, anything that would change data gets a fake OK and is logged (pilot guard status).'; }
      if (a === 'off') { const n = s.state.guard ? (await s.state.guard.stop()).length : 0; s.state.guard = null; return `write guard off (${n} request${n === 1 ? '' : 's'} were blocked)`; }
      if (!s.state.guard) return 'write guard is off';
      return `write guard ON, ${s.state.guard.blocked.length} blocked:\n` + s.state.guard.blocked.slice(-40).map((b) => `  ${b.method} ${b.url.slice(0, 140)}${b.body ? '\n      ' + b.body.slice(0, 300) : ''}`).join('\n');
    });
  },
};

async function history(ctx, delta) {
  return withSession(ctx, async (s) => {
    const h = await s.send('Page.getNavigationHistory');
    const e = h.entries[h.currentIndex + delta];
    if (!e) throw new Error(delta < 0 ? 'No earlier page in this tab' : 'No later page in this tab');
    await s.send('Page.navigateToHistoryEntry', { entryId: e.id });
    s.ctx = null; await sleep(300); await settle(s);
    return (await s.call('info')).url + (await simBrief(s));
  }, ACT);
}
