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
  if (s.pointerShown) { await s.call('cursorHide').catch(() => {}); s.pointerShown = false; }   // the pointer is ours, not the page's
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

export async function clickAt(s, x, y, { count = 1, button = 'left' } = {}) {
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'right' ? 2 : 1, clickCount: count });
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: count });
}

/** After an action: let the DOM calm down, and say whether we ended up somewhere else. */
export async function afterAction(s, before) {
  await sleep(120);
  await settle(s, { quiet: 350, max: 5000, dom: true });
  const now = await s.call('info').catch(() => null);
  const sim = s.state.sim ? await s.state.sim.brief().catch(() => '') : '';
  const org = (u) => { try { return new URL(u).origin; } catch { return ''; } };
  const moved = now && before && now.url !== before.url, away = moved && org(now.url) !== org(before.url);
  return (away ? `\nWARNING: this tab LEFT ${org(before.url)} and is now on another site: ${now.url}\n         Every later command acts there. \`pilot back\` returns.` : moved ? `\nnow at ${now.url}` : '') + s.dialogNote() + sim;
}

const hintFor = (s, t) => s.refHints[t];
/**
 * A point to act on, waiting for the target to exist and have a size (a menu that is still opening, a page that is
 * still rendering). `--timeout MS` (default 5000); a ref that went stale is not waited for.
 */
export async function pointWait(s, target, hint, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    try { return await s.call('point', target, hint); }
    catch (e) {
      if (Date.now() - t0 >= ms || !/No element matches|has no size|not visible/i.test(String(e.message))) throw e;
      await sleep(150);
    }
  }
}
/**
 * Show the on-page pointer moving to where an action is about to land (see __bp.cursor), and give the eye a moment to
 * follow it. Off with `pilot pointer off`, or BROWSER_PILOT_POINTER=0.
 */
export const pointerOn = (ctx) => (ctx.state.pointer ?? process.env.BROWSER_PILOT_POINTER !== '0') && !ctx.flags['no-pointer'];
async function showPointer(ctx, s, x, y, kind = 'move') {
  if (!pointerOn(ctx)) return;
  if (await s.call('cursor', x, y, kind).catch(() => false)) { s.pointerShown = true; await sleep(240); }
}

/**
 * A point that an action can really land on. Beyond pointWait it holds until the target is enabled, has stopped
 * moving (same box twice in a row: an opening menu, a sliding panel) and is not covered by something else, so a
 * click cannot land on whatever sits on top. `force` skips the covered and disabled checks.
 */
export async function actionPoint(s, target, hint, ms = 5000, { force = false } = {}) {
  const t0 = Date.now();
  let last = null, why = '';
  for (;;) {
    const left = Math.max(0, ms - (Date.now() - t0));
    const p = await pointWait(s, target, hint, left);
    const still = last && last.box.join() === p.box.join();
    why = p.disabled && !force ? `${p.desc} is disabled` : p.obscuredBy && !force ? `${p.desc} is covered by ${p.obscuredBy}` : !still ? 'moving' : '';
    if (!why) return p;
    if (Date.now() - t0 >= ms) {
      if (why === 'moving') return p;   // an element that never rests (an animation loop) is acted on where it is
      throw new Error(`${why} (waited ${ms}ms). ${p.disabled ? 'Enable it first (fill the fields it depends on)' : 'Close what covers it, or scroll it clear'}, or pass --force to act anyway.`);
    }
    last = p; await sleep(still ? 150 : 60);
  }
}
const alsoNote = (p, target) => (p.also ? `\nwarning: ${p.also.n} elements match ${target}; this acted on the first. Others: ${p.also.others.join(' · ')}. Choose with a ref, or "${target} >> nth=1".` : '');
const waitMs = (ctx) => (ctx.flags.timeout && ctx.flags.timeout !== true ? Number(ctx.flags.timeout) : 5000);
/** What an action changed on screen, in a line or two. Skipped while `pilot sim` keeps its own before/after. */
const effectBegin = (s) => (s.state.sim ? null : s.call('diffBegin').catch(() => null));
async function effectEnd(s, began) {
  if (!began) return '';
  const ch = await s.call('diffEnd', !s.stateMark && !s.state.flow).catch(() => null);
  if (!ch || ch.navigated) return '';
  const mv = (ch.moved || []).map((m) => `moved: ${m.tag}${m.kids > 1 ? ` (${m.kids} items)` : ''} by ${m.dx},${m.dy}`);
  if (!ch.count && !ch.added.length && !ch.removed.length) return mv.length ? '\n' + mv.join('\n') : '\nnothing visible changed';
  const L = [...mv];
  if (ch.dialog) L.push(`dialog open: "${ch.dialog}"`);
  for (const r of ch.roots) L.push(`appeared: ${r.tag}${r.role ? '[' + r.role + ']' : ''} ${r.box[2]}×${r.box[3]} at ${r.box[0]},${r.box[1]}${r.text ? ` · "${r.text}"` : ''}`);
  if (!ch.roots.length && ch.added.length) L.push(`new text: ${ch.added.map((x) => `"${x.slice(0, 60)}"`).join(', ')}`);
  if (ch.removed.length) L.push(`gone: ${ch.removed.map((x) => `"${x.slice(0, 40)}"`).join(', ')}`);
  return '\n' + L.join('\n');
}
/** Remember what is about to be done to which control: `pilot state save` records it as the state's trigger. */
async function noteAct(s, action, target, extra = {}) {
  const info = await s.call('actInfo', target, hintFor(s, target)).catch(() => null);
  if (!info) return;
  const act = { action, ...info, ...extra, t: Date.now() };
  s.lastAct = act;
  if (s.stateMark) (s.actsSince = s.actsSince || []).push(act);
}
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
      const before = await s.call('info'), p = await actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force });
      await simMark(s); await noteAct(s, /^(input|textarea)$/.test(p.tag) && !/^(checkbox|radio|button|submit|file)$/.test(p.type) ? 'focus' : 'click', t);
      await showPointer(ctx, s, p.x, p.y, 'click');
      const eff = await effectBegin(s);
      await clickAt(s, p.x, p.y, { count: ctx.flags.double ? 2 : 1, button: ctx.flags.right ? 'right' : 'left' });
      const after = await afterAction(s, before);
      return `clicked ${p.desc}${p.obscuredBy ? `  (forced: covered by ${p.obscuredBy})` : ''}` + alsoNote(p, t) + after + (await effectEnd(s, eff));
    }, ACT);
  },
  async hover(ctx) {
    const t = need(ctx.args[0], 'hover REF');
    return withSession(ctx, async (s) => {
      const p = await pointWait(s, t, hintFor(s, t), waitMs(ctx));
      await noteAct(s, 'hover', t);
      await showPointer(ctx, s, p.x, p.y);
      const eff = await effectBegin(s);
      await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await sleep(300); await settle(s, { quiet: 300, max: 2500, dom: true });
      return 'hovering ' + p.desc + alsoNote(p, t) + s.dialogNote() + (await effectEnd(s, eff));
    }, ACT);
  },
  async type(ctx) {
    const t = need(ctx.args[0], 'type REF TEXT [--enter] [--clear]');
    if (ctx.args[1] === undefined && !ctx.flags.clear) need(undefined, 'type REF TEXT [--enter] [--clear]   (an empty TEXT with --clear empties the field)');
    const text = String(ctx.args[1] ?? '');
    return withSession(ctx, async (s) => {
      const before = await s.call('info'), p = await actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force });
      await simMark(s); await noteAct(s, text ? 'type' : 'focus', t, text ? { text: text.slice(0, 60) } : {});
      await showPointer(ctx, s, p.x, p.y, 'click');
      const eff = ctx.flags.enter ? null : await effectBegin(s);
      await clickAt(s, p.x, p.y);
      const f = await s.call('focus', t, hintFor(s, t), !!ctx.flags.clear);
      if (ctx.flags.clear && f.hasText) await pressKey(s, 'Backspace');
      if (ctx.flags.slow) for (const ch of text) { await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); await sleep(25); }
      else if (text) await s.send('Input.insertText', { text });
      if (ctx.flags.enter) await pressKey(s, 'Enter');
      const v = ctx.flags.enter ? null : await s.call('valueOf', t, hintFor(s, t)).catch(() => null);
      return `${text ? 'typed into' : 'cleared'} ${f.desc}` + (v ? `  (now "${String(v.value).slice(0, 80)}"${v.valid === false ? `, invalid: ${v.message}` : ''})` : '') + alsoNote(p, t) + (ctx.flags.enter ? await afterAction(s, before) : s.dialogNote() + (await (async () => { await sleep(250); await settle(s, { quiet: 300, max: 2500, dom: true }); const e = await effectEnd(s, eff); return /nothing visible changed/.test(e) ? '' : e; })()));
    }, ACT);
  },
  async press(ctx) {
    const k = need(ctx.args[0], 'press KEY   (Enter, Tab, Escape, ArrowDown, Meta+k …)');
    return withSession(ctx, async (s) => { const before = await s.call('info'); await simMark(s); await pressKey(s, k); return 'pressed ' + k + (await afterAction(s, before)); }, ACT);
  },
  async select(ctx) {
    const t = need(ctx.args[0], 'select REF VALUE'), v = String(need(ctx.args[1], 'select REF VALUE'));
    return withSession(ctx, async (s) => { const before = await s.call('info'); await simMark(s); const eff = await effectBegin(s); const r = await s.call('selectOption', t, hintFor(s, t), v); return 'selected ' + r + (await afterAction(s, before)) + (await effectEnd(s, eff)); }, ACT);
  },
  /** type with --clear: replace what the field holds. */
  async fill(ctx) { ctx.flags.clear = true; return commands.type(ctx); },
  async check(ctx) { return setChecked(ctx, true); },
  async uncheck(ctx) { return setChecked(ctx, false); },
  /** Give files to a file input, or to whatever opens the file chooser, without the chooser ever showing. */
  async upload(ctx) {
    const t = need(ctx.args[0], 'upload REF FILE [FILE...]'), files = ctx.args.slice(1).map((f) => path.resolve(ctx.cwd, String(f)));
    if (!files.length) need(undefined, 'upload REF FILE [FILE...]');
    for (const f of files) if (!fs.existsSync(f)) throw new Error('No such file: ' + f);
    return withSession(ctx, async (s) => {
      const before = await s.call('info'), found = await s.call('fileInput', t, hintFor(s, t));
      await simMark(s);
      const eff = await effectBegin(s);
      if (found.found) {
        if (files.length > 1 && !found.multiple) throw new Error(`${found.desc} takes one file (it has no "multiple" attribute); ${files.length} were given.`);
        await s.enable('DOM');
        const { root } = await s.send('DOM.getDocument', { depth: 0, pierce: true });
        const { nodeId } = await s.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-bp-file]' });
        if (!nodeId) throw new Error(`${found.desc} could not be reached (inside a closed shadow root or a frame).`);
        await s.send('DOM.setFileInputFiles', { files, nodeId });
      } else {
        // no <input type=file> in sight: the control makes one, or clicks a hidden one, when used. Catch the chooser.
        await s.send('Page.setInterceptFileChooserDialog', { enabled: true });
        try {
          const opened = s.waitEvent('Page.fileChooserOpened', () => true, waitMs(ctx));
          const p = await actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force });
          await clickAt(s, p.x, p.y);
          const ev = await opened.catch(() => null);
          if (!ev) throw new Error(`${found.desc} did not open a file chooser. Point at the file input itself (pilot html, or eval document.querySelectorAll('input[type=file]')).`);
          if (ev.mode === 'selectSingle' && files.length > 1) throw new Error(`This chooser takes one file; ${files.length} were given.`);
          await s.send('DOM.setFileInputFiles', { files, backendNodeId: ev.backendNodeId });
        } finally { await s.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {}); }
      }
      const done = await s.call('fileDone').catch(() => null);
      return `uploaded ${files.map((f) => path.basename(f)).join(', ')} to ${found.desc}${done ? `  (the input now holds ${done.n} file${done.n === 1 ? '' : 's'})` : ''}` + (await afterAction(s, before)) + (await effectEnd(s, eff));
    }, ACT);
  },
  /** Press on one element, move to another (or by an offset), release. Works for sliders, sortable lists and HTML5 drag and drop. */
  async drag(ctx) {
    const from = need(ctx.args[0], 'drag REF TO_REF   |   drag REF --by DX,DY'), to = ctx.args[1];
    const by = ctx.flags.by && ctx.flags.by !== true ? String(ctx.flags.by).split(',').map(Number) : null;
    if (!to && !(by && by.length === 2 && by.every(Number.isFinite))) need(undefined, 'drag REF TO_REF   |   drag REF --by DX,DY');
    return withSession(ctx, async (s) => {
      const before = await s.call('info'), a = await actionPoint(s, from, hintFor(s, from), waitMs(ctx), { force: !!ctx.flags.force });
      await simMark(s);
      const eff = await effectBegin(s);
      await showPointer(ctx, s, a.x, a.y, 'down');
      const mouse = (type, x, y, extra = {}) => s.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, ...extra });
      await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
      await s.send('Input.setInterceptDrags', { enabled: true }).catch(() => {});
      let data = null;
      const off = s.on('Input.dragIntercepted', (p) => { data = p.data; });
      try {
        await mouse('mousePressed', a.x, a.y, { clickCount: 1 });
        // the destination is measured with the button already down: a list that reflows on pick-up is read as it is then
        let b = by ? { x: a.x + by[0], y: a.y + by[1], desc: `${by[0]},${by[1]} away` } : null;
        await mouse('mouseMoved', a.x + 4, a.y + 4); await sleep(60);
        if (!b) { const q = await s.call('point', to, hintFor(s, to)); b = { x: q.x, y: q.y, desc: q.desc }; }
        const steps = 12;
        if (pointerOn(ctx)) await s.call('cursor', b.x, b.y, 'move').catch(() => {});
        for (let i = 1; i <= steps; i++) { const x = a.x + ((b.x - a.x) * i) / steps, y = a.y + ((b.y - a.y) * i) / steps; if (data) await s.send('Input.dispatchDragEvent', { type: i === 1 ? 'dragEnter' : 'dragOver', x, y, data }); else await mouse('mouseMoved', x, y); await sleep(16); }
        if (data) { await s.send('Input.dispatchDragEvent', { type: 'dragOver', x: b.x, y: b.y, data }); await s.send('Input.dispatchDragEvent', { type: 'drop', x: b.x, y: b.y, data }); }
        await mouse('mouseReleased', b.x, b.y, { clickCount: 1 });
        return `dragged ${a.desc} to ${b.desc}${data ? '  (HTML5 drag and drop)' : ''}` + (await afterAction(s, before)) + (await effectEnd(s, eff));
      } finally { off(); await s.send('Input.setInterceptDrags', { enabled: false }).catch(() => {}); }
    }, ACT);
  },
  /**
   * Save a UI state reached by hand as a state of a kit, with the action that opened it, so the scaffold can mount and
   * wire it like one `pilot explore` found:   pilot click e12 → pilot state save KIT NAME
   * For a state several actions deep:         pilot state mark → click … → click … → pilot state save KIT NAME
   */
  async state(ctx) {
    const a = ctx.args[0];
    return withSession(ctx, async (s) => {
      if (a === 'mark') { await s.call('markVisible'); s.stateMark = true; s.actsSince = []; return 'marked: what the next actions reveal is saved by `pilot state save KIT NAME`'; }
      if (a !== 'save' || !ctx.args[1]) throw new Error('Usage: pilot state save KIT [NAME]   (after the click, hover or typing that opened it)   |   pilot state mark   (before a sequence of actions)');
      const { saveState, writeStates } = await import('./flow.mjs');
      const kitDir = path.resolve(ctx.cwd, ctx.args[1]);
      if (!fs.existsSync(path.join(kitDir, 'kit.json'))) throw new Error(`Not a clone kit (no kit.json): ${kitDir}`);
      const acts = s.stateMark ? s.actsSince || [] : s.lastAct ? [s.lastAct] : [], last = acts[acts.length - 1];
      if (!last) throw new Error('No action has been taken in this tab yet. Open the state first (pilot click / hover / type), then save it.');
      await settle(s, { quiet: 350, max: 4000, dom: true });
      const ch = await s.call('changes', { text: true }), info = await s.call('info');
      if (ch.fresh || ch.navigated) return `This is another page (${ch.url}), not a state of the one before it. Capture it on its own: pilot clone   (or: pilot site add SITE --current)`;
      if (!ch.count && !ch.added.length) return `Nothing visible has changed since ${s.stateMark ? 'the mark' : `before the last action (${last.action} ${last.role} "${last.name}")`}. If it was a carousel that moved, \`pilot explore KIT\` records carousels.`;
      const dir = path.join(kitDir, 'states'), notes = [];
      let name = String(ctx.args[2] || `${last.role} ${last.name}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'state';
      const files = await saveState(s, { dir, name, ch, kitDir, info, notes });
      const { t: _t, ...trig } = last;
      writeStates(dir, { url: info.url, origin: 'explore', replace: false, notes, states: [{ name, trigger: { ...trig, via: acts.length > 1 ? acts.slice(0, -1).map(({ t, at, box, ...x }) => x) : undefined }, dialog: ch.dialog, appeared: ch.roots.map(({ i, ...r }) => r), gone: ch.gone && ch.gone.length ? ch.gone : undefined, added: ch.added, removed: ch.removed, files }] });
      s.stateMark = false; s.actsSince = [];
      await s.call('markVisible');
      const wire = last.action === 'type' ? 'It appears after typing: the scaffold writes it as a component but cannot fill it without the data (see api/).' : acts.length > 1 ? 'It is several actions deep: the scaffold writes it as a component; mount it inside the state that leads to it.' : last.at && last.at.known ? 'The scaffold mounts it where it opened and wires it to its control.' : 'Its control is not part of the captured page (it sits inside another state): the scaffold writes it as a component, not mounted.';
      return [`state    ${path.join(dir, name)}`, `trigger  ${acts.map((x) => `${x.action} ${x.role} "${x.name}"${x.text ? ` ("${x.text}")` : ''}`).join(' → ')}`, `shows    ${ch.roots[0] ? `${ch.roots[0].tag} ${ch.roots[0].box[2]}×${ch.roots[0].box[3]}` : ''}${ch.added.length ? ` · new text: ${ch.added.slice(0, 4).map((x) => `"${x.slice(0, 40)}"`).join(', ')}` : ''}`, `wiring   ${wire}`, `next     pilot scaffold ${ctx.args[1]}`].join('\n');
    }, ACT);
  },
  /** How the tab answers confirm() and prompt() dialogs. alert() is always closed; "leave this page?" always leaves. */
  async dialog(ctx) {
    const a = ctx.args[0] || 'status';
    return withSession(ctx, async (s) => {
      if (a === 'accept') { s.dialogPolicy = { accept: true, text: ctx.args[1] !== undefined ? String(ctx.args[1]) : undefined, once: !ctx.flags.always }; return `the next confirm/prompt in this tab is accepted${ctx.args[1] !== undefined ? ` with "${ctx.args[1]}"` : ''}${ctx.flags.always ? ' (and every one after it)' : ', later ones are dismissed again'}`; }
      if (a === 'dismiss') { s.dialogPolicy = null; return 'confirm/prompt dialogs in this tab are dismissed (the default)'; }
      if (a !== 'status' && a !== 'log') throw new Error('Usage: pilot dialog [accept [TEXT] [--always] | dismiss | log]');
      s.dialogSeen = s.dialogs.length;
      return `confirm/prompt: ${s.dialogPolicy ? 'accept' + (s.dialogPolicy.once ? ' the next one' : ' all') : 'dismiss'}\n` + (s.dialogs.slice(-20).map((d) => `${new Date(d.t).toISOString().slice(11, 19)} ${d.type.padEnd(12)} ${d.accepted ? 'accepted ' : 'dismissed'} "${d.message}"`).join('\n') || '(no dialog has opened in this tab)');
    });
  },
  /** Tab groups: tabs opened by pilot go into a "Pilot" group by themselves; this adds (or removes) any other tab. */
  async group(ctx) {
    const off = ctx.args[0] === 'off' || ctx.args[0] === 'remove';
    const t = ctx.args[0] && !off ? await ctx.targetFor({ ...ctx.flags, tab: ctx.args[0] }) : await ctx.target();
    if (!t.browser.group) return 'Tab groups need the extension (this browser is connected another way).';
    const r = await t.browser.group(t.tab.id, off ? { ungroup: true } : {});
    if (!r || !r.ok) return `Could not ${off ? 'ungroup' : 'group'} the tab: ${/unknown|not allowed|type/i.test((r && r.why) || '') ? 'the extension loaded in the browser is older than this version. Reload it once (extensions page → Browser Pilot → reload).' : (r && r.why) || 'no answer'}`;
    return off ? `tab ${t.tab.id} taken out of its group` : `tab ${t.tab.id} is in the "Pilot" tab group${r.created ? ' (created)' : ''}`;
  },
  /** The on-page pointer that shows where actions land: `pilot pointer on|off`. */
  async pointer(ctx) {
    const a = ctx.args[0];
    if (a === 'on' || a === 'off') { ctx.state.pointer = a === 'on'; return `pointer ${a}: actions ${a === 'on' ? 'show' : 'no longer show'} where they land on the page`; }
    return `pointer is ${pointerOn(ctx) ? 'on' : 'off'}   (pilot pointer on|off; it is drawn in the page, never clicked through, and left out of every capture and screenshot)`;
  },
  /** Lay the page out at another size without touching the window: `pilot resize 390 844`, `pilot resize reset`. */
  async resize(ctx) {
    const a = ctx.args[0];
    return withSession(ctx, async (s) => {
      if (a === 'reset' || a === 'off') { await s.send('Emulation.clearDeviceMetricsOverride'); s.state.size = null; await sleep(200); const i = await s.call('info'); return `back to the window's own size: ${i.vw}×${i.vh}`; }
      const w = Number(need(a, 'resize WIDTH [HEIGHT] [--mobile]   |   resize reset')), i0 = await s.call('info'), h = Number(ctx.args[1]) || i0.vh;
      if (!(w >= 200 && w <= 8000 && h >= 200 && h <= 8000)) throw new Error('resize takes a width and height between 200 and 8000');
      await s.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 0, mobile: !!ctx.flags.mobile });
      s.state.size = { w, h }; await sleep(250); await settle(s, { quiet: 300, max: 4000, dom: true });
      const i = await s.call('info');
      return `page laid out at ${i.vw}×${i.vh}${ctx.flags.mobile ? ' (mobile)' : ''}. It stays so until \`pilot resize reset\` or \`pilot detach\`.`;
    }, ACT);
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

  /** An assertion: the target is (or, with --gone, is not) on screen within the timeout. Fails the command otherwise. */
  async expect(ctx) {
    const a = String(need(ctx.args[0], 'expect SELECTOR|text=… [--gone] [--text "…"] [--timeout MS]')), max = waitMs(ctx), gone = !!ctx.flags.gone;
    const inside = ctx.flags.text && ctx.flags.text !== true ? String(ctx.flags.text).toLowerCase() : null;
    return withSession(ctx, async (s) => {
      const t0 = Date.now();
      let last = '';
      for (;;) {
        const there = await s.call('check', a).catch(() => false);
        if (gone ? !there : there) {
          if (!inside || gone) return `ok: ${a} ${gone ? 'is not on screen' : 'is on screen'} (${Date.now() - t0}ms)`;
          last = String(await s.call('text', a.startsWith('text=') ? null : a).catch(() => '')).toLowerCase();
          if (last.includes(inside)) return `ok: ${a} contains "${ctx.flags.text}" (${Date.now() - t0}ms)`;
        }
        if (Date.now() - t0 >= max) break;
        await sleep(150);
      }
      throw new Error(gone ? `expected ${a} to be gone, but it is still on screen after ${max}ms` : inside && last ? `expected ${a} to contain "${ctx.flags.text}"; it shows "${last.replace(/\s+/g, ' ').slice(0, 120)}"` : `expected ${a} on screen, but it did not appear within ${max}ms`);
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
      const cf = ctx.flags.filter && ctx.flags.filter !== true ? new RegExp(ctx.flags.filter, 'i') : null, lv = ctx.flags.level && ctx.flags.level !== true ? String(ctx.flags.level).toLowerCase() : null;
      return s.console.filter((l) => (!cf || cf.test(l.text)) && (!lv || l.level.toLowerCase().startsWith(lv) || (lv === 'error' && l.level === 'exception'))).map((l) => `${new Date(l.t).toISOString().slice(11, 19)} ${l.level.padEnd(9)} ${l.text}`).join('\n') || '(no console messages since capture started)';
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

async function setChecked(ctx, on) {
  const t = need(ctx.args[0], (on ? 'check' : 'uncheck') + ' REF');
  return withSession(ctx, async (s) => {
    const before = await s.call('info'), p = await actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force });
    if (p.checked === null) throw new Error(`${p.desc} is not a checkbox, radio or switch. Use pilot click.`);
    if (p.checked === on) return `${p.desc} is already ${on ? 'checked' : 'unchecked'}`;
    if (!on && p.type === 'radio') throw new Error(`${p.desc} is a radio button: it is unchecked by choosing another one of its group.`);
    await simMark(s);
    await showPointer(ctx, s, p.x, p.y, 'click');
    const eff = await effectBegin(s);
    await clickAt(s, p.x, p.y);
    const after = await afterAction(s, before), now = await s.call('point', t, hintFor(s, t)).catch(() => null);
    if (now && now.checked !== on) throw new Error(`Clicked ${p.desc}, but it is still ${on ? 'unchecked' : 'checked'} (the page refused the change, or the click landed elsewhere).`);
    return `${on ? 'checked' : 'unchecked'} ${p.desc}` + alsoNote(p, t) + after + (await effectEnd(s, eff));
  }, ACT);
}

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
