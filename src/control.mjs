// Drive commands: tabs of pilot's own, navigation, snapshot refs, trusted input, dialogs, uploads, screenshots,
// console/network, write guard.
import fs from 'node:fs';
import path from 'node:path';
import { sleep, ensureDir, fmtBytes, pool } from './util.mjs';
import { isInternalUrl } from './bridge.mjs';
import { handleOf, keepsTabs, GROUP } from './tabs.mjs';
import * as saved from './context.mjs';
import { Recorder, Guard, isApi } from './net.mjs';
import * as png from './png.mjs';
import { pilotDir } from './target.mjs';
import { walkStep } from './walkthrough.mjs';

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
  insert: ['Insert', 'Insert', 45], contextmenu: ['ContextMenu', 'ContextMenu', 93],
};
// F1 … F24 (F2 edits a spreadsheet cell, F10/Shift+F10 open menus, F6 moves between page regions)
for (let n = 1; n <= 24; n++) KEYS['f' + n] = ['F' + n, 'F' + n, 111 + n];
const MODS = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const EDIT_CMDS = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo', 'shift+z': 'redo' };
// The key a character sits on (US layout): its code, its Windows key code and whether Shift is down. A key code is
// what many pages act on, so it must be the character's own key: "(" is Shift+9 (57), not 40, which is ArrowDown.
const PUNCT = { '`': ['Backquote', 192], '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220], ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191] };
const SHIFTED = { '~': '`', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/' };
function charKey(ch) {
  const base = SHIFTED[ch] || ch, shift = !!SHIFTED[ch] || (/[A-Z]/.test(ch));
  if (/^[a-z]$/i.test(base)) return { key: ch, code: 'Key' + base.toUpperCase(), vk: base.toUpperCase().charCodeAt(0), shift };
  if (/^\d$/.test(base)) return { key: ch, code: 'Digit' + base, vk: base.charCodeAt(0), shift };
  if (PUNCT[base]) return { key: ch, code: PUNCT[base][0], vk: PUNCT[base][1], shift };
  if (ch === ' ') return { key: ' ', code: 'Space', vk: 32, shift: false };
  if (ch === '\n') return { key: 'Enter', code: 'Enter', vk: 13, shift: false, text: '\r' };
  return { key: ch, code: '', vk: 0, shift: false };   // a character of another script or layout: the text carries it
}
/** Type text as key presses, one character after another, each with its own key (for pages that ignore inserted text). */
export async function typeKeys(s, text, delay = 15) {
  for (const ch of text) {
    const k = charKey(ch), modifiers = k.shift ? 8 : 0, t = k.text || ch;
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
    await s.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: t, unmodifiedText: t });
    await s.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    if (delay) await sleep(delay);
  }
}

export async function pressKey(s, combo) {
  const parts = String(combo).split('+');
  const keyName = parts.pop() || '+';
  let modifiers = 0;
  for (const m of parts) { const v = MODS[m.toLowerCase()]; if (!v) throw new Error('Unknown modifier: ' + m); modifiers |= v; }
  let def = KEYS[keyName.toLowerCase()];
  if (!def) {
    if ([...keyName].length === 1) { const k = charKey(keyName); if (k.shift) modifiers |= 8; def = [k.key, k.code, k.vk, k.text || keyName]; }
  }
  if (!def) {
    if ([...keyName].length !== 1) throw new Error(`Unknown key "${keyName}". Keys: one character (a, 7, /), Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Insert, ContextMenu, F1 to F24; with modifiers: Shift+Tab, Meta+k, Control+Alt+Delete.`);
  }
  const [key, code, vk, text] = def;
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  // On macOS, Cmd+A and the other editing shortcuts come from the app's menu, not from the key event: the protocol needs
  // the editing command named, or the key does nothing. Only there: elsewhere the page would run it a second time.
  const cmd = process.platform === 'darwin' && (modifiers & 4) && !(modifiers & 3) ? EDIT_CMDS[(modifiers & 8 ? 'shift+' : '') + String(key).toLowerCase()] : null;
  if (cmd) base.commands = [cmd];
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
  return (away ? `\nWARNING: this tab LEFT ${org(before.url)} and is now on another site: ${now.url}\n         Every later command acts there. \`pilot back\` returns.` : moved ? `\nnow at ${now.url}` : '') + sim;
}

const quote = (t, n = 160) => JSON.stringify(String(t).length > n ? String(t).slice(0, n) + '…' : String(t));
function dialogLine(d) {
  if (d.open) return `a ${d.type} dialog is open in this tab: ${quote(d.message)}. It came up while nobody was driving, so it was left on screen. Answer it: \`pilot dialog accept\` or \`pilot dialog dismiss\``;
  if (d.by === 'someone at the browser') return `a ${d.type} dialog ${quote(d.message)} was answered in the browser`;
  if (d.type === 'alert') return `the page said (alert): ${quote(d.message)}  [closed]`;
  if (d.type === 'beforeunload') return `the page asked whether to leave it (unsaved changes?): ${d.accept ? 'left' : 'stayed'}`;
  const chosen = d.by === 'your choice';
  if (d.type === 'prompt') return `the page asked for input (prompt): ${quote(d.message)} → ${d.accept ? 'answered ' + quote(d.text ?? '') : 'cancelled'}` + (chosen ? '' : ', the default. To answer it: `pilot dialog accept "TEXT"`, then repeat the action');
  return `the page asked (confirm): ${quote(d.message)} → ${d.accept ? 'OK' : 'Cancel'}` + (chosen ? '' : ', the default. To say OK: `pilot dialog accept`, then repeat the action');
}
/** What a command set off besides the page changing: dialogs the page raised, tabs it opened. Each is reported once. */
export async function sideEffects(s) {
  const out = [];
  for (const d of s.dialogs) if (!d.told) { d.told = true; out.push(dialogLine(d)); }
  const fresh = await s.bridge.work.take(s.browser, s.tabId);
  if (fresh.length) {
    const tabs = await s.browser.tabs().catch(() => []);
    for (const e of fresh) {
      if (e.lost) { out.push(e.lost === 'old' ? `the page opened a new tab or window (${e.url.slice(0, 120) || 'no address yet'}), which this older build of the extension cannot hand to pilot. Find it with \`pilot tabs\`, or reload the extension once.` : `the page tried to open a new tab or window (${e.url.slice(0, 120) || 'no address'}), but none appeared: the browser may have blocked it.`); continue; }
      const t = tabs.find((x) => x.id === e.tabId);
      if (!t) continue;                                   // it closed itself again (a popup that only passes something on)
      const h = handleOf(e);
      out.push(`opened a new tab ${h}: ${t.title ? quote(t.title, 60) + ' ' : ''}${t.url.slice(0, 120) || '(still loading)'}\n  it is pilot's own: carry on there with --tab ${h}, close it with \`pilot close ${h}\``);
      // pilot was working behind the tab the user had in front, and the browser has just put the new tab over it: give the
      // user their tab back. The new tab is driven where it is, like every background tab (pilot focus shows it).
      if (s.frontBefore && s.frontBefore !== s.tabId && t.active) {
        await s.browser.chrome('tabs.update', s.frontBefore, { active: true }).catch(() => {});
        out.push(`  the browser brought it to the front; the tab that was in front was put back (pilot focus ${h} shows it)`);
      }
    }
  }
  return out.length ? '\n' + out.join('\n') : '';
}
/** localhost:3000 and 127.0.0.1:8080 are http; a bare host is https; anything with a scheme is taken as written. */
const fixUrl = (u) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(u) || /^(about|data|blob|file|view-source):/i.test(u) ? u
  : (/^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[^/:]+\.local)([:/]|$)/i.test(u) ? 'http://' : 'https://') + u);
const pickBrowser = (ctx) => {
  const list = ctx.bridge.list().sort((a, b) => b.lastFocus - a.lastFocus), q = ctx.flags.browser && ctx.flags.browser !== true ? String(ctx.flags.browser).toLowerCase() : null;
  return q ? list.filter((x) => x.short === q || x.id.startsWith(q) || x.name.toLowerCase().includes(q)) : list;
};
const tagOf = (e) => handleOf(e) + (e.name ? ' ' + e.name : e.by === 'work' ? ' (capture)' : e.by === 'tab' ? ' (from a click)' : e.by === 'restored' ? ' (restored)' : '');
/** The same page, for `pilot open` to reuse a tab: scheme, host, path (without a trailing slash), query and hash. */
const samePage = (a, b) => { const n = (u) => { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/+$/, '') + x.search + (x.hash === '#' ? '' : x.hash); } catch { return String(u || ''); } }; return !!a && !!b && n(a) === n(b); };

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
    why = p.disabled && !force ? `${p.desc} is disabled` : p.obscuredBy && !force ? (p.layer ? `${p.desc} is behind ${p.layer.desc}, a layer over ${p.layer.pct}% of the page (an open dialog, drawer or overlay)` : `${p.desc} is covered by ${p.obscuredBy}`) : !still ? 'moving' : '';
    if (!why) return p;
    if (Date.now() - t0 >= ms) {
      if (why === 'moving') return p;   // an element that never rests (an animation loop) is acted on where it is
      throw new Error(`${why} (waited ${ms}ms). ${p.disabled ? 'Enable it first (fill the fields it depends on)' : p.layer ? 'Close that layer first (its close or cancel button, or pilot press Escape)' : 'Close what covers it, or scroll it clear'}, or pass --force to act anyway.`);
    }
    last = p; await sleep(still ? 150 : 60);
  }
}
/**
 * Between typing and Enter: let the page take the text in first. An editor that keeps its own model (a spreadsheet's
 * formula bar, a rich-text box) can take a long insert a moment after the input event; Enter before that commits
 * what it had, often nothing. Waits for the page to go quiet (at most a second).
 */
async function letTypingLand(s) { await sleep(60); await settle(s, { quiet: 200, max: 1200, dom: true }).catch(() => {}); }
const alsoNote = (p, target) => (p.also ? `\nwarning: ${p.also.n} elements match ${target}; this acted on the first. Others: ${p.also.others.join(' · ')}. Choose with a ref, or "${target} >> nth=1".` : '');
const waitMs = (ctx) => (ctx.flags.timeout && ctx.flags.timeout !== true ? Number(ctx.flags.timeout) : 5000);
/**
 * A ref (e20) belongs to the snapshot of one tab. Used without --tab while the last snapshot was of another tab, it
 * would act on whatever the target is now (a tab opened since, for one): refuse, naming both, rather than guess.
 * PILOT_TAB counts as --tab.
 */
async function refGuard(ctx, s, ref) {
  if (ctx.internal || !/^e\d+$/.test(String(ref || '')) || (ctx.flags.tab && ctx.flags.tab !== true)) return;
  const last = ctx.state.lastSnap;
  if (!last || (last.browserId === s.browser.id && last.tabId === s.tabId)) return;
  const here = await s.call('info').catch(() => null), b = ctx.bridge.browsers.get(last.browserId);
  const e = b ? (await ctx.bridge.work.list(b).catch(() => [])).find((x) => x.tabId === last.tabId) : null;
  const there = e ? (e.name || handleOf(e)) : String(last.tabId);
  throw new Error(`${ref} is a ref from the last snapshot, which was of another tab (${last.label}); the target now is ${here ? `${JSON.stringify(here.title.slice(0, 50))} ${here.url.slice(0, 90)}` : 'another tab'}. Act where the ref came from with --tab ${there}, or take pilot snap here first.`);
}

/**
 * Frames of another site: no script on the page can read them, but each is a target of its own that the DevTools
 * protocol attaches to. Each visible one is listed with its text and its controls at their place on the page's
 * screen (the frame's position added), for click/type/scroll --at. Read-only: nothing is run that changes the frame.
 */
const FRAME_READ = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const clean = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
  const name = (e) => clean(e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].textContent) || e.getAttribute('placeholder') || e.getAttribute('title') || e.innerText || e.value || e.getAttribute('alt')).slice(0, 60);
  const role = (e) => e.getAttribute('role') || ({ a: 'link', button: 'button', select: 'combobox', textarea: 'textbox' })[e.localName] || (e.localName === 'input' ? (({ checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', range: 'slider' })[e.type] || 'textbox') : e.isContentEditable ? 'textbox' : e.localName);
  const controls = [];
  for (const e of document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=switch],[contenteditable=""],[contenteditable=true]')) {
    if (controls.length >= 30) break;
    if (!vis(e)) continue;
    const r = e.getBoundingClientRect();
    controls.push({ role: role(e), name: name(e), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), off: e.disabled || e.getAttribute('aria-disabled') === 'true' });
  }
  return { url: location.href, title: document.title, text: clean(document.body && document.body.innerText).slice(0, 400), controls };
})()`;
async function crossFrameLines(s, { max = 4 } = {}) {
  if (!s.frameWatch) {   // the frames attached to this tab, by session: kept up to date for the life of the session
    s.frameWatch = new Map();
    s.on('Target.attachedToTarget', (p) => { const i = p.targetInfo || {}; if (i.type === 'iframe') s.frameWatch.set(p.sessionId, { targetId: i.targetId, url: i.url }); });
    s.on('Target.detachedFromTarget', (p) => s.frameWatch.delete(p.sessionId));
  }
  const sim = s.state.sim;
  // under a simulation the frames are attached already, held until it has set them up: leave that as it is
  if (!sim) await s.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  await sleep(200);
  const frames = new Map(s.frameWatch);
  if (sim && sim.children) for (const [sid, c] of sim.children) if (c.type === 'iframe' && !frames.has(sid)) frames.set(sid, { targetId: null, url: c.url });
  if (!frames.size) return '';
  await s.send('DOM.getDocument', { depth: 0 }).catch(() => {});
  const out = [];
  for (const [sid, f] of [...frames].slice(0, max)) {
    let origin = null;
    try {
      const tid = f.targetId || (await s.send('Target.getTargetInfo', {}, { sessionId: sid, timeout: 3000 })).targetInfo.targetId;
      const own = await s.send('DOM.getFrameOwner', { frameId: tid });
      const box = (await s.send('DOM.getBoxModel', { backendNodeId: own.backendNodeId })).model;
      origin = { x: box.content[0], y: box.content[1], w: box.width, h: box.height };
    } catch { continue; }   // a frame inside a frame, or one that has gone: not placed on the page's screen
    const r = await s.send('Runtime.evaluate', { expression: FRAME_READ, returnByValue: true }, { sessionId: sid, timeout: 4000 }).catch(() => null);
    const v = r && r.result && r.result.value;
    if (!v) continue;
    const i = await s.call('info').catch(() => ({ vw: 1e9, vh: 1e9 }));
    out.push(`frame of another site  ${v.url.slice(0, 100)}  on screen at ${Math.round(origin.x)},${Math.round(origin.y)} (read through DevTools: act with pilot click --at / type --at / scroll --at)`);
    if (v.text) out.push(`  text ${JSON.stringify(v.text.slice(0, 200))}${v.text.length > 200 ? '…' : ''}`);
    for (const c of v.controls) {
      const x = Math.round(origin.x + c.x), y = Math.round(origin.y + c.y), seen = x >= 0 && y >= 0 && x < i.vw && y < i.vh;
      out.push(`  ${c.role} ${JSON.stringify(c.name)}${c.off ? ' [disabled]' : ''} at ${x},${y}${seen ? '' : ' (off screen: scroll the page first)'}`);
    }
  }
  return out.join('\n');
}

/**
 * Closed shadow roots: no script on the page can see into one, pilot's own included, but the DevTools protocol reads
 * them. Each visible one is listed with its texts and its controls at their place on screen, for click/type --at.
 */
async function closedShadowLines(s, { maxRoots = 6, maxNodes = 40000 } = {}) {
  const { root } = await s.send('DOM.getDocument', { depth: -1, pierce: true });
  const roots = [], parent = new Map();
  let seen = 0;
  (function walk(n, depth) {
    if (++seen > maxNodes || depth > 300) return;
    for (const sr of n.shadowRoots || []) { if (sr.shadowRootType === 'closed') roots.push({ host: n, sr }); parent.set(sr, n); walk(sr, depth + 1); }
    for (const c of n.children || []) { parent.set(c, n); walk(c, depth + 1); }
  })(root, 0);
  if (!roots.length) return '';
  const attr = (n, k) => { const a = n.attributes || []; for (let i = 0; i < a.length; i += 2) if (a[i] === k) return a[i + 1]; return null; };
  const textOf = (n, max = 80) => { let t = ''; (function w(x) { if (t.length > max) return; if (x.nodeType === 3) t += ' ' + x.nodeValue; else if (!/^(SCRIPT|STYLE|TEMPLATE)$/.test(x.nodeName)) { for (const c of x.children || []) w(c); for (const r of x.shadowRoots || []) w(r); } })(n); return t.replace(/\s+/g, ' ').trim().slice(0, max); };
  const ownText = (n) => (n.children || []).filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join(' ').replace(/\s+/g, ' ').trim();
  const centre = async (n) => {
    const q = await s.send('DOM.getContentQuads', { backendNodeId: n.backendNodeId }).catch(() => null), p = q && q.quads && q.quads[0];
    if (!p) return null;
    const xs = [p[0], p[2], p[4], p[6]], ys = [p[1], p[3], p[5], p[7]];
    if (Math.max(...xs) - Math.min(...xs) < 2 || Math.max(...ys) - Math.min(...ys) < 2) return null;
    return [Math.round((xs[0] + xs[1] + xs[2] + xs[3]) / 4), Math.round((ys[0] + ys[1] + ys[2] + ys[3]) / 4)];
  };
  const KIND = { BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', A: 'link' }, INPUT = { radio: 'radio', checkbox: 'checkbox', submit: 'button', button: 'button', reset: 'button' };
  const out = [];
  for (const { host, sr } of roots.slice(0, maxRoots)) {
    if (!(await centre(host))) continue;                                   // a host that is not on screen
    const L = [], texts = new Set(), nodes = [];
    (function w(x) { if (nodes.length > 600) return; nodes.push(x); for (const c of x.children || []) w(c); for (const r of x.shadowRoots || []) if (r.shadowRootType !== 'closed') w(r); })(sr);
    for (const x of nodes) {
      if (x.nodeType !== 1 || L.length >= 30) continue;
      const tag = x.nodeName, role = attr(x, 'role') || '', type = (attr(x, 'type') || '').toLowerCase();
      const ctl = /^(BUTTON|SELECT|TEXTAREA)$/.test(tag) || (tag === 'A' && attr(x, 'href') != null) || (tag === 'INPUT' && type !== 'hidden') || /^(button|link|radio|checkbox|tab|option|menuitem|switch|combobox|textbox)$/.test(role);
      if (ctl) {
        const at = await centre(x);
        if (!at) continue;
        const kind = role || (tag === 'INPUT' ? INPUT[type] || 'textbox' : KIND[tag] || tag.toLowerCase());
        const lab = parent.get(x) && parent.get(x).nodeName === 'LABEL' ? textOf(parent.get(x), 60) : '';
        const name = attr(x, 'aria-label') || (tag === 'INPUT' ? lab || attr(x, 'placeholder') || (/^(submit|button)$/.test(type) ? attr(x, 'value') : '') : textOf(x, 60)) || attr(x, 'title') || '';
        if (name) texts.add(name);
        L.push(`  ${kind}${name ? ' "' + name.replace(/"/g, "'") + '"' : ''} at ${at[0]},${at[1]}`);
      } else if (!/^(SCRIPT|STYLE|TEMPLATE|LABEL|OPTION)$/.test(tag)) {
        const t = ownText(x);
        if (t.length >= 3 && !texts.has(t)) { texts.add(t); L.push(`  text "${t.slice(0, 120).replace(/"/g, "'")}"`); }
      }
    }
    if (!L.length) continue;
    const id = attr(host, 'id'), cls = (attr(host, 'class') || '').split(/\s+/)[0];
    out.push(`closed shadow root in ${host.nodeName.toLowerCase()}${id ? '#' + id : cls ? '.' + cls : ''} (no refs inside it: act with pilot click --at X,Y / type --at X,Y)`, ...L);
  }
  return out.join('\n');
}
/** --at X,Y: a point of the viewport in CSS pixels, the same numbers as a pixel of `pilot shot`. */
function parseAt(v) {
  if (v === undefined || v === false) return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(v));
  if (!m) throw new Error(`--at takes X,Y: pixels from the top-left corner of what \`pilot shot\` shows, for example --at 640,380 (${v === true ? 'it was given no value: an empty shell variable?' : 'got ' + JSON.stringify(String(v))})`);
  return { x: +m[1], y: +m[2] };
}
/** What is at that point; refuses one outside the viewport. Inside a frame of another site, only the frame is known. */
async function atPoint(s, at) {
  const i = await s.call('info');
  if (at.x < 0 || at.y < 0 || at.x >= i.vw || at.y >= i.vh) throw new Error(`--at ${at.x},${at.y} is outside the ${i.vw}×${i.vh} viewport${at.y < 0 ? ' (above it)' : at.y >= i.vh ? ' (below it)' : ''}. The numbers are pixels of what \`pilot shot\` shows (without --full), from its top-left corner. A place outside it is scrolled away: scroll the page (pilot scroll), then take the place again from pilot find or pilot snap.`);
  const w = await s.call('at', at.x, at.y).catch(() => ({ desc: 'something', name: '', cross: false }));
  return { before: i, w, note: w.cross ? `  (inside a frame of another site, ${w.src || 'no address'}: what changes in it cannot be read from here; look with pilot shot)` : '' };
}
/**
 * What an action changed on screen, in a line or two. Under `pilot sim` too: the simulation's own "before" (what
 * `pilot sim state` compares with) is put back afterwards, so reporting an action does not move it.
 */
const effectBegin = (s) => s.call('diffBegin').catch(() => null);
async function effectEnd(s, began) {
  if (!began) return '';
  const ch = await s.call('diffEnd', !s.stateMark && !s.state.flow && !s.state.sim).catch(() => null);
  if (!ch || ch.navigated) return '';
  const mv = (ch.moved || []).map((m) => `moved: ${m.tag}${m.kids > 1 ? ` (${m.kids} items)` : ''} by ${m.dx},${m.dy}`);
  // the page's own click handler cancelled a real link (a step menu that only works when opened, a "save first" guard):
  // said whether or not something else on the page changed with the click
  const stopped = ch.stopped ? `the page's own click handler stopped this link (it leads to ${String(ch.stopped).slice(0, 200)}; \`pilot goto\` opens that address)` : '';
  if (!ch.count && !ch.added.length && !ch.removed.length) {
    if (mv.length) return '\n' + [...mv, ...(stopped ? [stopped] : [])].join('\n');   // as before: a move is a change
    return '\n' + (stopped ? `nothing visible changed: ${stopped}` : 'nothing visible changed');
  }
  const L = [...mv];
  if (stopped) L.push(stopped);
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
  s.lastAction = act;   // not s.lastAct: that is when the last pilot command on the tab finished (see Session)
  if (s.stateMark) (s.actsSince = s.actsSince || []).push(act);
}
/**
 * While a form flow is being captured (`pilot flow part`, src/flowspec.mjs), what the person driving does between two
 * parts is that part's way through: which field got which value, which control was pressed. Kept by what the control
 * is and is called, so it can be done again on a rebuild. Nothing is kept while the capture itself is probing.
 */
async function flowAct(s, action, target, extra = {}) {
  const f = s.state.fspec;
  if (!f || !f.open || f.busy) return;
  const who = target ? await s.call('formKey', target, hintFor(s, target)).catch(() => null) : null;
  if (target && !who) return;
  // a password is never kept: the way through records that one was entered, not what it was
  if (who && who.type === 'password' && 'value' in extra) extra = { ...extra, value: null, secret: true };
  f.open.actions.push({ action, ...(who || {}), ...extra });
}
/**
 * Where on the page a target is (by default a plain lookup; click and type pass the waiting actionPoint). A locator
 * that was handed out from saved context and no longer matches is forgotten.
 */
async function pointOf(ctx, s, before, t, get = () => s.call('point', t, hintFor(s, t))) {
  try { return await get(); }
  catch (e) {
    if (!/^e\d+$/.test(t) && /No element matches/.test(String(e.message))) {
      saved.unlearn(ctx.cwd, before.url, t);
      const more = await elsewhere(s, t).catch(() => '');
      if (more) throw Object.assign(new Error(String(e.message) + more), { page: e.page });
    }
    throw e;
  }
}
/**
 * A locator that matches nothing on the page may name a control inside a frame of another site or a closed shadow
 * root, which locators cannot reach: look there (through DevTools) and say where it is, for click/type --at.
 */
async function elsewhere(s, t) {
  const m = /^(text|label|placeholder|title|alt)=(.+)$/.exec(t) || /^role=([\w-]+)\s*\[\s*name\s*=\s*["']?([^"'\]]+)["']?\s*\]$/.exec(t);
  if (!m) return '';
  const role = t.startsWith('role=') ? m[1].toLowerCase() : null, want = m[2].replace(/\s*>>\s*nth=-?\d+\s*$/, '').trim().toLowerCase();
  if (!want) return '';
  const lines = [await closedShadowLines(s).catch(() => ''), await crossFrameLines(s).catch(() => '')].join('\n').split('\n');
  const hits = lines.map((l) => l.trim()).filter((l) => / at -?\d+,-?\d+/.test(l) && l.toLowerCase().includes(want) && (!role || l.toLowerCase().startsWith(role + ' ')));
  if (!hits.length) return '';
  const at = /at (-?\d+,-?\d+)/.exec(hits[0])[1];
  return `\nIt is not on the page itself but inside a frame of another site or a closed shadow root, which locators do not reach (read through DevTools):\n${hits.slice(0, 5).map((l) => '  ' + l).join('\n')}\nAct there by position: pilot ${'click'} --at ${at}`;
}
/** Pilot acted on a control: keep how to find it again, for sessions to come. Never what was typed. */
const remember = (ctx, page, act, p) => { if (p && p.loc && /^https?:/.test(page.url)) saved.learned(ctx.cwd, page.url, page.title, { act, role: p.role, name: p.name, loc: p.loc }); };
const simBrief = (s) => (s.state.sim ? s.state.sim.brief().catch(() => '') : '');
const simMark = (s) => (s.state.sim ? s.call('ensureMark').catch(() => {}) : null);
// a missing value in a script is most often a shell variable that came out empty: say so with the usage line
const need = (v, usage) => { if (v === undefined || v === true || v === '') throw new Error('Usage: pilot ' + usage + '   (a value is missing here; in a script, check for a shell variable that came out empty)'); return v; };

async function withSession(ctx, fn, { sticky = true, awake = false } = {}) {
  const t = await ctx.target();
  if (sticky) t.session.sticky = true;
  const run = async () => { const out = await fn(t.session, t); return typeof out === 'string' ? out + (await sideEffects(t.session)) : out; };
  if (!awake) return run();
  // which tab is in front of this one's window right now: a tab this action opens must not stay in front of it (sideEffects)
  // (a command called from inside another one, as pilot flow does, gets a target with only its session: nothing to note)
  t.session.frontBefore = t.browser && t.browser.kind === 'extension' && t.tab && t.tab.windowId != null ? await t.browser.chrome('tabs.query', { active: true, windowId: t.tab.windowId }).then((x) => (x && x[0] ? x[0].id : null), () => null) : null;
  const stop = await keepAwake(t.session, { screencast: false });
  try { return await run(); } finally { await stop().catch(() => {}); }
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
    let mine = 0;
    for (const b of pickBrowser(ctx)) {
      const own = new Map((await ctx.bridge.work.list(b).catch(() => [])).map((e) => [e.tabId, e]));
      lines.push(`${b.short}  ${b.name} ${b.info.version || ''}`);
      for (const t of await b.tabs()) {
        const e = own.get(t.id);
        if ((ctx.flags.mine && !e) || (isInternalUrl(t.url) && !ctx.flags.all && !e)) continue;
        if (e) mine++;
        lines.push(`  ${t.focused ? '▶' : t.active ? '•' : ' '} ${String(t.id).slice(0, 10).padEnd(10)}  ${(e ? tagOf(e) : '').padEnd(18)}  ${t.title.slice(0, 44).padEnd(44)}  ${t.url.slice(0, 100)}`);
      }
    }
    if (ctx.flags.mine && !mine) return 'pilot has no tabs of its own open (open one with: pilot open URL)';
    return lines.join('\n') + '\n(▶ focused, • active in its window. t1, t2 … are tabs pilot opened itself; the rest are the user\'s own.\n Target one with --tab followed by its handle, its name, its id, or part of its title or URL.)';
  },
  async use(ctx) {
    // a missing name (an empty shell variable, a typo in a script) must not quietly hand the next commands to whatever
    // tab is in front: following that tab is asked for by name
    if (!ctx.args[0] || !String(ctx.args[0]).trim()) throw new Error('pilot use needs a tab: pilot use TAB (a handle, name or id from pilot tabs), or pilot use active to follow the tab in front. The target was not changed.');
    if (ctx.args[0] === 'active') { ctx.state.pinned = null; ctx.state.lost = null; for (const b of ctx.bridge.list()) await ctx.bridge.work.pin(b, null); return 'following the active tab'; }
    const t = await ctx.targetFor({ ...ctx.flags, tab: ctx.args[0] }, { passive: true });
    ctx.state.pinned = { browserId: t.browser.id, tabId: t.tab.id }; ctx.state.lost = null;
    await ctx.bridge.work.pin(t.browser, t.tab.id);
    return `pinned tab ${t.tab.id}: ${t.tab.title.slice(0, 60)} (${t.tab.url.slice(0, 80)})`;
  },
  /** Open one or more pages in tabs of pilot's own, attach to each, and make the first one the target. */
  async open(ctx) {
    const f = ctx.flags, usage = 'open URL [URL…] [--bg] [--name NAME] [--new] [--window] [--keep-target] [--no-group]';
    need(ctx.args[0], usage);
    const urls = ctx.args.map((u) => fixUrl(String(u)));
    const name = f.name && f.name !== true ? String(f.name) : null;
    if (f.name === true) throw new Error('Usage: pilot ' + usage);
    if (name && urls.length > 1) throw new Error('--name names one tab. Open the others with their own `pilot open`, or leave it out and use the handles (t1, t2, …).');
    // only what --tab would read as something else is refused: a tab handle (t3), a browser (b1), a snapshot ref (e12), a tab id
    if (name && (/^[tbe]\d+$/i.test(name) || /^\d+$/.test(name) || name === 'active' || name.length > 30 || /[\s:]/.test(name))) throw new Error(`"${name}" cannot be a tab name: it reads as a tab handle (t3), a browser (b1), a ref (e12) or a tab id. Use a short word (for example --name checkout, or v1).`);
    if (!(await ctx.bridge.waitForBrowser(8000))) throw new Error('No browser is connected. Run: pilot setup');
    const b = pickBrowser(ctx)[0];
    if (!b) throw new Error(`No connected browser matches "${f.browser}". Run: pilot status`);
    const work = ctx.bridge.work;
    // A tab of pilot's own that already shows the address is used again instead of opening it a second time (--new
    // opens another anyway). A name that is taken by a tab showing something else is refused, as before.
    const live = await b.tabs().catch(() => []), mine = await work.list(b), reused = new Map();
    const shows = (e, u) => { const t = live.find((x) => x.id === e.tabId); return !!t && samePage(t.url, u); };
    const named = name ? mine.find((e) => e.name && e.name.toLowerCase() === name.toLowerCase()) : null;
    if (named && (f.new || f.window || !shows(named, urls[0]))) {
      const t = live.find((x) => x.id === named.tabId);
      throw new Error(`A tab named "${name}" is already open (${handleOf(named)}${t ? ', showing ' + t.url.slice(0, 90) : ''}). Use it (--tab ${name}), load the address there (pilot goto URL --tab ${name}), close it (pilot close ${name}), or pick another name.`);
    }
    if (!f.new && !f.window) for (const [i, u] of urls.entries()) {
      const hit = (i === 0 && named) || mine.find((e) => shows(e, u) && ![...reused.values()].includes(e) && (!name || i > 0 || !e.name));
      if (hit) reused.set(i, i === 0 && name && !hit.name ? await work.rename(b, hit.tabId, name) : hit);
    }
    let tabs;
    if (f.window && b.createWindow) tabs = await b.createWindow(urls, { focused: !f.bg, name });
    else {
      tabs = [];
      for (const [i, u] of urls.entries()) {
        const r = reused.get(i), t = r && live.find((x) => x.id === r.tabId);
        if (t) { if (t.discarded) await b.chrome('tabs.reload', t.id).catch(() => {}); if (!f.bg && i === 0) await b.activateTab(t.id).catch(() => {}); tabs.push({ id: t.id, url: t.url, title: t.title, windowId: t.windowId, reused: true }); }
        else tabs.push(await b.createTab(u, { active: !f.bg && i === 0, own: 'open', name: i === 0 ? name : null, group: false }));
      }
    }
    if (!f.window && !f['no-group'] && process.env.BROWSER_PILOT_GROUP !== '0') await work.group(b, tabs.map((t) => t.id));
    if (!f['keep-target']) { ctx.state.pinned = { browserId: b.id, tabId: tabs[0].id }; ctx.state.lost = null; await work.pin(b, tabs[0].id); }
    const infos = await pool(tabs, 6, async (tab) => {
      const s = ctx.bridge.session(b, tab.id); s.sticky = true;
      await s.enable('Page').catch(() => {});
      const stop = await keepAwake(s, { screencast: false });
      try {
        // a new tab starts on about:blank; on a slow connection it is still there when "the page is quiet" would already be true
        if (!/^about:/i.test(tab.url)) for (let i = 0; i < 60; i++) { const p = await s.call('probe').catch(() => null); if (p && p.url && !/^about:blank/i.test(p.url)) break; await sleep(200); }
        await sleep(300); await settle(s, { max: 15000 });
      } finally { await stop().catch(() => {}); }
      return s.call('info');
    });
    const own = await work.list(b);
    const label = (tab) => { const e = own.find((x) => x.tabId === tab.id); return e ? handleOf(e) + (e.name ? ` "${e.name}"` : '') : String(tab.id); };
    const row = (tab, i) => (infos[i] && !infos[i].error ? `${infos[i].title} ${infos[i].url}` : `${tab.url}  (did not finish loading: ${(infos[i] && infos[i].error) || 'no answer'})`);
    const target = f['keep-target'] ? '' : ' (now the target)', again = (tab) => (tab.reused ? ', already open, so used again instead of opening another (--new opens one)' : '');
    const old = b.kind === 'extension' && !keepsTabs(b) ? `\nnote: the Browser Pilot extension in this browser is an older build (${b.info.ext || '?'}). Reload it once (extensions page → Browser Pilot → reload). Until then pilot forgets which tabs are its own when its daemon restarts, does not notice tabs that a click opens, and cannot group its tabs.` : '';
    if (tabs.length === 1) return `opened ${label(tabs[0])}${target}${again(tabs[0])}: ${row(tabs[0], 0)}` + (infos[0] && !infos[0].error ? saved.hint(ctx.cwd, infos[0].url) : '') + old;
    return `opened ${tabs.length} tabs${f.window ? ' in a new window' : ''}\n` + tabs.map((t, i) => `  ${label(t).padEnd(6)} ${row(t, i)}${i === 0 && target ? '   ← the target' : ''}${t.reused ? '   (already open: used again)' : ''}`).join('\n')
      + `\nWork in one with --tab ${label(tabs[Math.min(1, tabs.length - 1)]).split(' ')[0]} (any command), or \`pilot use\` it. They are pilot's own: \`pilot close --all\` closes them.` + old;
  },
  /** Bring a tab to the front, for when the user has to look at it or do something in it themselves. */
  async focus(ctx) {
    const t = ctx.args[0] ? await ctx.targetFor({ ...ctx.flags, tab: ctx.args[0] }, { passive: true }) : await ctx.target({ passive: true });
    await t.browser.activateTab(t.tab.id);
    if (t.browser.kind === 'extension' && t.tab.windowId != null) await t.browser.chrome('windows.update', t.tab.windowId, { focused: true }).catch(() => {});
    return `brought to the front: ${t.tab.title || t.tab.url}`;
  },
  async goto(ctx) {
    const url = need(ctx.args[0], 'goto URL');
    return withSession(ctx, async (s) => { await walkStep(s, 'goto', null, { url: fixUrl(String(url)) }); await navigate(s, fixUrl(String(url))); const i = await s.call('info'); return `${i.title}\n${i.url}` + saved.hint(ctx.cwd, i.url) + (await simBrief(s)); }, ACT);
  },
  async reload(ctx) {
    return withSession(ctx, async (s) => {
      await s.enable('Page');
      await walkStep(s, 'reload', null);
      const loaded = s.waitEvent('Page.loadEventFired', () => true, s.state.sim ? 8000 : 30000).then(() => true, () => false);
      await s.send('Page.reload', {}); const ok = await loaded; s.ctx = null; await settle(s);
      return (ok ? 'reloaded ' : 'NOT reloaded ') + (await s.call('info')).url + (await simBrief(s));
    }, ACT);
  },
  async back(ctx) { return history(ctx, -1); },
  async forward(ctx) { return history(ctx, 1); },
  /** Close tabs pilot opened. A tab it did not open is the user's: that takes --force, which is for when they asked. */
  async close(ctx) {
    const f = ctx.flags, work = ctx.bridge.work;
    const shut = async (b, tabId) => {
      const s = ctx.bridge.sessions.get(b.id + ':' + tabId);
      const pinned = ctx.state.pinned && ctx.state.pinned.browserId === b.id && ctx.state.pinned.tabId === tabId;
      const e = pinned ? await work.get(b, tabId).catch(() => null) : null;
      if (s) await ctx.bridge.release(s).catch(() => {});
      await b.closeTab(tabId);
      // the target is gone: the next command without --tab refuses instead of acting on whatever tab is in front
      if (pinned) { ctx.state.pinned = null; ctx.state.lost = { label: e ? handleOf(e) + (e.name ? ' ' + JSON.stringify(e.name) : '') : 'tab ' + tabId }; await work.pin(b, null); }
    };
    const noTarget = () => (ctx.state.lost ? '\npilot has no target now (it was working in the tab just closed): name the next one with --tab ID, pilot use ID or pilot open URL.' : '');
    if (f.all) {
      if (ctx.args.length) throw new Error('`pilot close --all` closes every tab pilot opened; name tabs or use --all, not both.');
      if (!(await ctx.bridge.waitForBrowser(7000))) throw new Error('No browser is connected. Run: pilot setup');
      let n = 0; const busy = [];
      for (const b of pickBrowser(ctx)) for (const e of await work.list(b)) {
        const s = ctx.bridge.sessions.get(b.id + ':' + e.tabId);
        if (s && s.holds > 0 && !f.force) { busy.push(handleOf(e)); continue; }
        await shut(b, e.tabId).then(() => n++, () => {});
      }
      return (n || busy.length ? `closed ${n} tab${n === 1 ? '' : 's'} that pilot had opened` : 'pilot had no tabs of its own open')
        + (busy.length ? `; left ${busy.join(', ')} open because a capture, a recording or a simulation is still using ${busy.length === 1 ? 'it' : 'them'} (--force closes anyway)` : '')
        + '. The user\'s own tabs were not touched.' + noTarget();
    }
    const found = [];
    for (const a of ctx.args.length ? ctx.args : [null]) {
      const t = a ? await ctx.targetFor({ ...f, tab: a }, { passive: true }) : await ctx.target({ passive: true });
      if (!found.some((x) => x.t.browser === t.browser && x.t.tab.id === t.tab.id)) found.push({ t, own: await work.get(t.browser, t.tab.id) });
    }
    const theirs = found.filter((x) => !x.own), one = theirs.length === 1;
    if (theirs.length && !f.force) throw new Error(`${theirs.map((x) => quote(x.t.tab.title || x.t.tab.url, 60)).join(', ')} ${one ? 'was' : 'were'} not opened by pilot: ${one ? 'it is one' : 'they are some'} of the user's own tabs. Close ${one ? 'it' : 'them'} only if they asked for that, with: pilot close ${theirs.map((x) => x.t.tab.id).join(' ')} --force`);
    for (const x of found) await shut(x.t.browser, x.t.tab.id);
    return found.map((x) => `closed ${x.own ? handleOf(x.own) + ' ' : ''}${x.t.tab.title || x.t.tab.url}`).join('\n') + noTarget();
  },
  /** Answer the question a page asks with confirm() / prompt(), or say how the next one is to be answered. */
  async dialog(ctx) {
    const a = String(ctx.args[0] || 'status').toLowerCase(), yes = a === 'accept' || a === 'ok', no = a === 'dismiss' || a === 'cancel';
    return withSession(ctx, async (s) => {
      if (yes || no) {
        const choice = { accept: yes, text: yes && ctx.args.length > 1 ? ctx.args.slice(1).join(' ') : null, always: !!ctx.flags.always };
        if (choice.always) s.dialogNext = choice;
        if (s.dialogOpen) {
          const d = s.dialogOpen;
          await s.answerDialog(d, choice); d.told = true;
          await sleep(200);
          return `${yes ? 'accepted' : 'dismissed'} the ${d.type} dialog ${quote(d.message, 120)}` + (await afterAction(s, null));
        }
        s.dialogNext = choice;
        return `the next dialog this tab raises will be ${yes ? 'accepted' + (choice.text != null ? ' with ' + quote(choice.text, 80) : '') : 'dismissed'}${choice.always ? ', and every one after it (until `pilot dialog default`)' : ''}. Now repeat the action that raises it.`;
      }
      if (a === 'default') { s.dialogNext = null; return 'back to the default: an alert is closed, a question (confirm, prompt) is answered with Cancel.'; }
      if (a !== 'status' && a !== 'log') throw new Error('Usage: pilot dialog [accept [TEXT] | dismiss | default | log] [--always]');
      const rows = s.dialogs.slice(-12).map((d) => { d.told = true; return `  ${new Date(d.t).toISOString().slice(11, 19)}  ${dialogLine(d).split('. To ')[0].split(', the default')[0]}`; });
      const next = s.dialogNext ? `the next dialog will be ${s.dialogNext.accept ? 'accepted' : 'dismissed'}${s.dialogNext.always ? ' (always)' : ''}` : 'default answers: an alert is closed, a question is answered with Cancel';
      return (rows.length ? 'dialogs in this tab since pilot attached:\n' + rows.join('\n') : 'no dialogs in this tab since pilot attached') + '\n' + next;
    });
  },
  /**
   * Put files into a file input as if they had been picked, without the system file chooser ever showing. REF is the
   * input, its label, or a control that opens the chooser (a button, a drop zone); with no REF, the page's only input.
   */
  async upload(ctx) {
    const usage = 'upload [REF] FILE [FILE…]   (REF: the file input, its label, or the button / drop zone that opens the chooser)';
    need(ctx.args[0], usage);
    const isFile = (a) => { try { return fs.statSync(path.resolve(ctx.cwd, String(a))).isFile(); } catch { return false; } };
    const ref = isFile(ctx.args[0]) ? null : String(ctx.args[0]), names = ctx.args.slice(ref ? 1 : 0);
    if (!names.length) throw new Error('Usage: pilot ' + usage);
    const files = names.map((a) => { if (!isFile(a)) throw new Error(`No such file: ${path.resolve(ctx.cwd, String(a))}`); return path.resolve(ctx.cwd, String(a)); });
    return withSession(ctx, async (s) => {
      if (ref) await refGuard(ctx, s, ref);
      const before = await s.call('info'), found = await s.call('fileInput', ref, ref ? hintFor(s, ref) : null);
      const one = (desc) => new Error(`${desc} takes one file (it has no "multiple" attribute); ${files.length} were given.`);
      // the input __bp._file points at, given its files through a node handle (this reaches into open shadow roots too)
      const fill = async () => {
        const r = await s.send('Runtime.evaluate', { expression: '__bp._file', contextId: await s.world() });
        if (!r.result || !r.result.objectId) throw new Error('The file input disappeared before the files could be set. Run `pilot snap` and try again.');
        await s.send('DOM.setFileInputFiles', { files, objectId: r.result.objectId });
      };
      if (found.found && files.length > 1 && !found.multiple) throw one(found.desc);
      if (ref) await flowAct(s, 'upload', ref, { files });
      await simMark(s);
      if ((s.state.sim && s.state.sim.walk) || s.state.rltask) await walkStep(s, 'upload', ref ? await s.call('point', ref, hintFor(s, ref)).catch(() => null) : null, { files: files.map((f) => path.basename(f)) });
      const eff = await effectBegin(s);
      let into = found.desc, how = '';
      if (found.found) await fill();
      else {
        // no file input of its own: the control makes one, or clicks a hidden one, when used. Catch the chooser it opens.
        let ev = null;
        await s.send('Page.setInterceptFileChooserDialog', { enabled: true });
        try {
          const opened = s.waitEvent('Page.fileChooserOpened', () => true, waitMs(ctx));
          const p = await actionPoint(s, ref, hintFor(s, ref), waitMs(ctx), { force: !!ctx.flags.force });
          await showPointer(ctx, s, p.x, p.y, 'click');
          await clickAt(s, p.x, p.y);
          ev = await opened.catch(() => null);
          if (ev) {
            if (ev.mode === 'selectSingle' && files.length > 1) throw new Error(`This chooser takes one file; ${files.length} were given.`);
            await s.send('DOM.setFileInputFiles', { files, backendNodeId: ev.backendNodeId });
            how = '  (through the file chooser it opens)';
          }
        } finally { await s.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {}); }
        if (!ev) {
          // it opened nothing: a drop zone or a styled control whose input sits next to it
          if (!found.near) throw new Error(`${found.desc} did not open a file chooser and has no file input next to it. Point at the file input itself (pilot html, or eval document.querySelectorAll('input[type=file]')).`);
          if (files.length > 1 && !found.nearMultiple) throw one(found.near);
          await s.call('fileNear'); await fill();
          into = found.near; how = `  (${found.desc} opened no chooser; used the file input next to it)`;
        }
      }
      const done = await s.call('fileDone').catch(() => null);
      return `chose ${files.map((f) => path.basename(f)).join(', ')} in ${into}${how}${done ? `  (the input now holds ${done.n} file${done.n === 1 ? '' : 's'})` : ''}` + (await afterAction(s, before)) + (await effectEnd(s, eff));
    }, ACT);
  },

  async snap(ctx) {
    return withSession(ctx, async (s) => {
      const opts = { viewport: !!ctx.flags.viewport, max: ctx.flags.all ? 5000 : Number(ctx.flags.max) || 350 };
      const r = await s.call('snapshot', opts);
      Object.assign(s.refHints, r.hints);
      const closed = await closedShadowLines(s).catch(() => '');
      if (closed) r.text += '\n' + closed;
      const framed = /another site/.test(r.text) ? await crossFrameLines(s).catch(() => '') : '';
      if (framed) r.text += '\n' + framed;
      ctx.state.lastSnap = { browserId: s.browser.id, tabId: s.tabId, label: r.text.split('\n')[0].replace(/^page\s+/, '') };   // whose refs these are (refGuard)
      // A ref stays with its element for as long as the document lives, so two snapshots of one document can be told apart line by line.
      const lines = r.text.split('\n'), head = lines.slice(0, 2), now = new Map(), count = new Map();
      for (const l of lines.slice(2)) {
        const m = /^\s*(e\d+) /.exec(l), base = m ? m[1] : l.trim(), n = (count.get(base) || 0) + 1;
        count.set(base, n); now.set(n > 1 ? base + ' #' + n : base, l);
      }
      const prev = s.snapPrev;
      s.snapPrev = { doc: r.doc, key: JSON.stringify(opts), map: now };
      if (!ctx.flags.diff) return r.text;
      if (!prev || prev.doc !== r.doc || prev.key !== s.snapPrev.key) return r.text + `\n(shown in full: ${!prev ? 'the first snapshot of this tab' : prev.doc !== r.doc ? 'a new page since the last snapshot' : 'the last snapshot was taken with other options'})`;
      const added = [], changed = [], gone = [];
      for (const [k, l] of now) { if (!prev.map.has(k)) added.push(l.trim()); else if (prev.map.get(k).trim() !== l.trim()) changed.push(l.trim()); }
      for (const [k, l] of prev.map) if (!now.has(k)) gone.push(l.trim());
      const same = now.size - added.length - changed.length;
      if (!added.length && !changed.length && !gone.length) return head.join('\n') + `\nnothing changed since the last snapshot of this tab (${same} lines)`;
      // What disappeared rarely needs reading in full, and a diff must never cost more than the page itself.
      const diff = head.join('\n') + `\nsince the last snapshot of this tab: ${added.length} new, ${changed.length} changed, ${gone.length} gone, ${same} unchanged`
        + added.map((l) => '\n+ ' + l).join('') + changed.map((l) => '\n~ ' + l).join('') + gone.slice(0, 8).map((l) => '\n- ' + l).join('') + (gone.length > 8 ? `\n- … and ${gone.length - 8} more gone` : '');
      return diff.length < r.text.length ? diff : r.text + `\n(shown in full: most of the page changed since the last snapshot; ${gone.length} lines are gone)`;
    }, ACT);
  },
  async click(ctx) {
    const at = parseAt(ctx.flags.at);
    if (at) return withSession(ctx, async (s) => {
      const { before, w, note } = await atPoint(s, at);
      await simMark(s);
      await walkStep(s, 'click', { box: [at.x - 12, at.y - 12, 24, 24], name: w.cross ? '' : w.name }, { at: [at.x, at.y], right: !!ctx.flags.right, double: !!ctx.flags.double });
      await showPointer(ctx, s, at.x, at.y, 'click');
      const eff = await effectBegin(s);
      await clickAt(s, at.x, at.y, { count: ctx.flags.double ? 2 : 1, button: ctx.flags.right ? 'right' : 'left' });
      const after = await afterAction(s, before);
      return `clicked at ${at.x},${at.y}: ${w.desc}${note}` + after + (await effectEnd(s, eff));
    }, ACT);
    const t = need(ctx.args[0], 'click REF   |   click --at X,Y');
    return withSession(ctx, async (s) => {
      await refGuard(ctx, s, t);
      const before = await s.call('info'), p = await pointOf(ctx, s, before, t, () => actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force }));
      await simMark(s); await noteAct(s, /^(input|textarea)$/.test(p.tag) && !/^(checkbox|radio|button|submit|file)$/.test(p.type) ? 'focus' : 'click', t);
      await flowAct(s, 'click', t);
      await walkStep(s, 'click', p, { right: !!ctx.flags.right, double: !!ctx.flags.double });
      await showPointer(ctx, s, p.x, p.y, 'click');
      const eff = await effectBegin(s);
      await clickAt(s, p.x, p.y, { count: ctx.flags.double ? 2 : 1, button: ctx.flags.right ? 'right' : 'left' });
      remember(ctx, before, 'click', p);
      const after = await afterAction(s, before);
      return `clicked ${p.desc}${p.obscuredBy ? `  (forced: covered by ${p.obscuredBy})` : ''}` + alsoNote(p, t) + after + (await effectEnd(s, eff));
    }, ACT);
  },
  async hover(ctx) {
    const at = parseAt(ctx.flags.at);
    if (at) return withSession(ctx, async (s) => {
      const { w, note } = await atPoint(s, at);
      await showPointer(ctx, s, at.x, at.y);
      const eff = await effectBegin(s);
      await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
      await sleep(300); await settle(s, { quiet: 300, max: 2500, dom: true });
      return `hovering at ${at.x},${at.y}: ${w.desc}${note}` + (await effectEnd(s, eff));
    }, ACT);
    const t = need(ctx.args[0], 'hover REF   |   hover --at X,Y');
    return withSession(ctx, async (s) => {
      await refGuard(ctx, s, t);
      const p = await pointWait(s, t, hintFor(s, t), waitMs(ctx));
      await noteAct(s, 'hover', t);
      await showPointer(ctx, s, p.x, p.y);
      const eff = await effectBegin(s);
      await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await sleep(300); await settle(s, { quiet: 300, max: 2500, dom: true });
      return 'hovering ' + p.desc + alsoNote(p, t) + (await effectEnd(s, eff));
    }, ACT);
  },
  async type(ctx) {
    const at = parseAt(ctx.flags.at);
    // --focused: into whatever has the keyboard focus now (a spreadsheet cell selected by keyboard, an editor that
    // keeps focus itself), without clicking anything first
    if (ctx.flags.focused) {
      if (at || ctx.flags.clear) throw new Error('--focused types into what has focus now: it takes no REF, --at or --clear');
      const text = String(need(ctx.args[0], 'type --focused TEXT [--slow] [--enter]'));
      return withSession(ctx, async (s) => {
        const before = await s.call('info');
        await simMark(s);
        const f = await s.eval('(() => { const a = document.activeElement; return a && a !== document.body ? (a.localName + (a.getAttribute("aria-label") ? " " + JSON.stringify(a.getAttribute("aria-label")) : "")) : "the page itself" })()').catch(() => '?');
        await walkStep(s, 'type', { name: '', type: 'password', tag: 'the focused field' }, { value: text, enter: !!ctx.flags.enter });   // the field is not known: what is typed is hidden
        if (ctx.flags.slow) await typeKeys(s, text); else await s.send('Input.insertText', { text });
        if (ctx.flags.enter) { await letTypingLand(s); await pressKey(s, 'Enter'); }
        return `typed ${text.length} character${text.length === 1 ? '' : 's'}${ctx.flags.slow ? ' key by key' : ''} into what had focus (${f})` + (await afterAction(s, before));
      }, ACT);
    }
    if (at) {
      // a field reached by position (inside a frame of another site, typically): click it, then type into whatever has focus
      if (ctx.flags.clear) throw new Error('--clear needs a REF; with --at, empty the field first (pilot press Meta+a, then pilot press Backspace)');
      const text = String(need(ctx.args[0], 'type --at X,Y TEXT [--enter]'));
      return withSession(ctx, async (s) => {
        const { before, w, note } = await atPoint(s, at);
        await simMark(s);
        // inside another site's frame the field's kind is unknown: the walkthrough hides what was typed, as for a password
        await walkStep(s, 'type', { box: [at.x - 12, at.y - 12, 24, 24], name: w.cross ? '' : w.name, type: w.cross ? 'password' : w.type }, { at: [at.x, at.y], value: text, enter: !!ctx.flags.enter });
        await showPointer(ctx, s, at.x, at.y, 'click');
        const eff = ctx.flags.enter ? null : await effectBegin(s);
        await clickAt(s, at.x, at.y);
        await sleep(80);
        if (text) { if (ctx.flags.slow) await typeKeys(s, text); else await s.send('Input.insertText', { text }); }
        if (ctx.flags.enter) { if (text) await letTypingLand(s); await pressKey(s, 'Enter'); }
        return `typed ${text.length} character${text.length === 1 ? '' : 's'}${ctx.flags.slow ? ' key by key' : ''} at ${at.x},${at.y}: ${w.desc}${note}` + (ctx.flags.enter ? await afterAction(s, before) : (await (async () => { await sleep(250); await settle(s, { quiet: 300, max: 2500, dom: true }); const e = await effectEnd(s, eff); return /nothing visible changed/.test(e) ? '' : e; })()));
      }, ACT);
    }
    const t = need(ctx.args[0], 'type REF TEXT [--enter] [--clear]   |   type --at X,Y TEXT');
    if (ctx.args[1] === undefined && !ctx.flags.clear) need(undefined, 'type REF TEXT [--enter] [--clear]   (an empty TEXT with --clear empties the field)');
    const text = String(ctx.args[1] ?? '');
    return withSession(ctx, async (s) => {
      await refGuard(ctx, s, t);
      const before = await s.call('info'), p = await pointOf(ctx, s, before, t, () => actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force }));
      await simMark(s); await noteAct(s, text ? 'type' : 'focus', t, text ? { text: text.slice(0, 60) } : {});
      await flowAct(s, ctx.flags.clear ? 'fill' : 'type', t, { value: text, ...(ctx.flags.enter ? { enter: true } : {}) });
      await walkStep(s, !text ? 'clear' : ctx.flags.clear ? 'fill' : 'type', p, { value: text, enter: !!ctx.flags.enter });
      await showPointer(ctx, s, p.x, p.y, 'click');
      const eff = ctx.flags.enter ? null : await effectBegin(s);
      // A date, time, colour or slider is not typed into (and a click on a slider moves it): its value is set directly.
      const direct = await s.call('setDirect', t, hintFor(s, t), text);
      if (direct) {
        remember(ctx, before, 'type', p);
        if (ctx.flags.enter) await pressKey(s, 'Enter');
        return `set ${direct.desc} = "${direct.value}"` + alsoNote(p, t) + (ctx.flags.enter ? await afterAction(s, before) : (await (async () => { await sleep(250); await settle(s, { quiet: 300, max: 2500, dom: true }); const e = await effectEnd(s, eff); return /nothing visible changed/.test(e) ? '' : e; })()));
      }
      await clickAt(s, p.x, p.y);
      remember(ctx, before, 'type', p);
      const f = await s.call('focus', t, hintFor(s, t), !!ctx.flags.clear);
      if (ctx.flags.clear && f.hasText) await pressKey(s, 'Backspace');
      if (ctx.flags.slow) await typeKeys(s, text, 25);
      else if (text) await s.send('Input.insertText', { text });
      if (ctx.flags.enter) { if (text) await letTypingLand(s); await pressKey(s, 'Enter'); }
      const v = ctx.flags.enter ? null : await s.call('valueOf', t, hintFor(s, t)).catch(() => null);
      return `${text ? 'typed into' : 'cleared'} ${f.desc}` + (v ? `  (now "${String(v.value).slice(0, 80)}"${v.valid === false ? `, invalid: ${v.message}` : ''})` : '') + alsoNote(p, t) + (ctx.flags.enter ? await afterAction(s, before) : (await (async () => { await sleep(250); await settle(s, { quiet: 300, max: 2500, dom: true }); const e = await effectEnd(s, eff); return /nothing visible changed/.test(e) ? '' : e; })()));
    }, ACT);
  },
  async press(ctx) {
    const k = need(ctx.args[0], 'press KEY   (Enter, Tab, Escape, ArrowDown, Meta+k …)');
    return withSession(ctx, async (s) => { const before = await s.call('info'); await simMark(s); await flowAct(s, 'press', null, { key: k }); await walkStep(s, 'press', null, { key: k }); await pressKey(s, k); return 'pressed ' + k + (await afterAction(s, before)); }, ACT);
  },
  async select(ctx) {
    const t = need(ctx.args[0], 'select REF VALUE'), v = String(need(ctx.args[1], 'select REF VALUE'));
    return withSession(ctx, async (s) => { await refGuard(ctx, s, t); const before = await s.call('info'); await simMark(s); await flowAct(s, 'select', t, { value: v }); if ((s.state.sim && s.state.sim.walk) || s.state.rltask) await walkStep(s, 'select', await s.call('point', t, hintFor(s, t)).catch(() => null), { value: v }); const eff = await effectBegin(s); const r = await s.call('selectOption', t, hintFor(s, t), v); return 'selected ' + r + (await afterAction(s, before)) + (await effectEnd(s, eff)); }, ACT);
  },
  /** type with --clear: replace what the field holds. */
  async fill(ctx) {
    // one argument is a REF without its TEXT (often an empty shell variable in front of it): say so rather than look for an element named like the text
    if (ctx.args.length < 2) throw new Error(`Usage: pilot fill REF TEXT   (got ${ctx.args.length ? 'only ' + JSON.stringify(String(ctx.args[0])) : 'nothing'}; to empty a field: pilot fill REF "")`);
    ctx.flags.clear = true; return commands.type(ctx);
  },
  async check(ctx) { return setChecked(ctx, true); },
  async uncheck(ctx) { return setChecked(ctx, false); },
  /** Press on one element, move to another (or by an offset), release. Works for sliders, sortable lists and HTML5 drag and drop. */
  async drag(ctx) {
    const from = need(ctx.args[0], 'drag REF TO_REF   |   drag REF --by DX,DY'), to = ctx.args[1];
    const by = ctx.flags.by && ctx.flags.by !== true ? String(ctx.flags.by).split(',').map(Number) : null;
    if (!to && !(by && by.length === 2 && by.every(Number.isFinite))) need(undefined, 'drag REF TO_REF   |   drag REF --by DX,DY');
    return withSession(ctx, async (s) => {
      await refGuard(ctx, s, from); if (to) await refGuard(ctx, s, to);
      const before = await s.call('info'), a = await actionPoint(s, from, hintFor(s, from), waitMs(ctx), { force: !!ctx.flags.force });
      await simMark(s);
      await walkStep(s, 'drag', a, { to: by ? `${by[0]},${by[1]} away` : to });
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
      const acts = s.stateMark ? s.actsSince || [] : s.lastAction ? [s.lastAction] : [], last = acts[acts.length - 1];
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
  /** Tab groups: tabs opened by pilot go into a "Pilot" group by themselves; this adds (or removes) any other tab. */
  async group(ctx) {
    const off = ctx.args[0] === 'off' || ctx.args[0] === 'remove';
    const t = ctx.args[0] && !off ? await ctx.targetFor({ ...ctx.flags, tab: ctx.args[0] }, { passive: true }) : await ctx.target({ passive: true });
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
    const a = ctx.args[0] || 'down', at = parseAt(ctx.flags.at);
    // --at: the mouse wheel at that point, as a person scrolls a list, a panel or a frame of another site (a chart, a
    // partner widget) that the page's own scrolling does not reach. Whatever is under the point and can scroll does.
    if (at) {
      if (!/^(up|down|-?\d+)$/.test(a)) throw new Error('With --at, scroll takes up, down or a number of pixels (negative is up), for example: pilot scroll down --at 640,380');
      return withSession(ctx, async (s) => {
        const { before, w, note } = await atPoint(s, at);
        const dy = a === 'down' ? 300 : a === 'up' ? -300 : Number(a);
        await showPointer(ctx, s, at.x, at.y);
        const eff = await effectBegin(s);
        await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        await s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: dy });
        await sleep(250); await settle(s, { quiet: 300, max: 2500, dom: true });
        const after = await s.call('info').catch(() => before);
        const page = after.scrollY !== before.scrollY ? `\nthe page itself scrolled, ${before.scrollY} → ${after.scrollY}: nothing under that point could scroll ${dy > 0 ? 'further down' : 'further up'}` : '';
        return `wheel ${dy > 0 ? 'down' : 'up'} ${Math.abs(dy)}px at ${at.x},${at.y}: ${w.desc}${note}` + page + (await effectEnd(s, eff));
      }, ACT);
    }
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
      await refGuard(ctx, s, a);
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
      const i = await s.call('info').catch(() => null);
      if (i) ctx.log(`screenshot of ${i.title ? JSON.stringify(i.title.slice(0, 60)) + ' ' : ''}${i.url.slice(0, 120)}`);   // on stderr: $(pilot shot) still gives only the path
      const file = path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? ctx.flags.out : path.join(pilotDir(ctx.cwd).dir, `shot-${Date.now()}.png`));
      ensureDir(path.dirname(file)); fs.writeFileSync(file, r.png);
      return `${file}${r.truncated ? '  (page is very tall; capture was capped)' : ''}`;
    }, { sticky: false, awake: true });
  },
  /** The lines of a full snapshot (frames of other sites and closed shadow roots included) that say TEXT, with their refs or places. */
  async find(ctx) {
    const raw = ctx.args.join(' ').trim();
    if (!raw) throw new Error('Usage: pilot find TEXT [--role ROLE]   (what an element says, any case; --role button narrows it)');
    const q = raw.toLowerCase(), role = ctx.flags.role && ctx.flags.role !== true ? String(ctx.flags.role).toLowerCase() : null;
    return withSession(ctx, async (s) => {
      const r = await s.call('snapshot', { viewport: false, max: 5000 });
      Object.assign(s.refHints, r.hints);
      let text = r.text;
      const closed = await closedShadowLines(s).catch(() => ''); if (closed) text += '\n' + closed;
      const framed = /another site/.test(text) ? await crossFrameLines(s).catch(() => '') : ''; if (framed) text += '\n' + framed;
      ctx.state.lastSnap = { browserId: s.browser.id, tabId: s.tabId, label: r.text.split('\n')[0].replace(/^page\s+/, '') };   // its refs are this tab's (refGuard)
      const lines = text.split('\n').slice(2);
      const roleOk = (l) => !role || new RegExp('(^|\\s)' + role.replace(/[^a-z]/g, '') + '(\\s|$)').test(l.toLowerCase().trim());
      let hits = lines.filter((l) => l.toLowerCase().includes(q) && roleOk(l)).map((l) => l.trim()), loose = '';
      // "order #10521" for a button that says "order 10521": nothing matches as typed, so try again with only letters and digits
      if (!hits.length) {
        const bare = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), lq = bare(raw);
        if (lq) { hits = lines.filter((l) => bare(l).includes(lq) && roleOk(l)).map((l) => l.trim()); if (hits.length) loose = ' (matched ignoring punctuation and spacing)'; }
      }
      // several that say the same: where each one is (or that it is hidden) tells them apart, without scrolling to any
      for (const [i, l] of hits.slice(0, 20).entries()) {
        const m = /^(e\d+) /.exec(l);
        if (!m || / at -?\d+,-?\d+/.test(l)) continue;
        const p = await s.call('placeOf', m[1], hintFor(s, m[1])).catch(() => null);
        if (p) hits[i] = l + (p.hidden ? '   (hidden: not on screen now)' : `   at ${p.x},${p.y}${p.off ? ' (off screen: scroll first)' : ''}`);
      }
      if (!hits.length) return `nothing on the page says ${JSON.stringify(raw)}${role ? ` as a ${role}` : ''} (looked at ${lines.length} lines: the page, its frames of the same site, closed shadow roots and frames of other sites). Try a shorter part of the text, or pilot snap.`;
      return `${hits.length} ${hits.length === 1 ? 'line says' : 'lines say'} ${JSON.stringify(raw)}${role ? ` (as a ${role})` : ''}${loose}:\n` + hits.slice(0, 30).map((l) => '  ' + l).join('\n') + (hits.length > 30 ? `\n  … and ${hits.length - 30} more` : '')
        + `\nAct on one: pilot click eN (a ref above), pilot click --at X,Y (a line with "at X,Y"), or by what it says: pilot click 'text=…'`;
    }, { sticky: false, awake: true });
  },
  async text(ctx) { return withSession(ctx, (s) => s.call('text', ctx.args[0] || null), { sticky: false, awake: true }); },
  async html(ctx) { return withSession(ctx, (s) => s.call('html', ctx.args[0] || null), { sticky: false, awake: true }); },
  async eval(ctx) {
    const js = need(ctx.args.join(' ') || undefined, 'eval JS [--isolated]');
    return withSession(ctx, async (s) => {
      const v = await s.eval(js, { main: !ctx.flags.isolated, repl: true });
      if (/\bopen\s*\(|\.click\s*\(|alert|confirm|prompt/.test(js)) await sleep(250);      // let a tab or dialog it set off be noticed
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
      const fresh = !s.state.rec;
      if (fresh) s.state.rec = await new Recorder(s, { bodies: 'api' }).start();
      // --reload: the page's own load is what is wanted (its images, scripts, first API calls), so load it again under capture
      if (ctx.flags.reload) {
        await s.enable('Page');
        const loaded = s.waitEvent('Page.loadEventFired', () => true, 30000).catch(() => null);
        await s.send('Page.reload', {}); await loaded; s.ctx = null; await settle(s, { max: 10000 });
      } else if (fresh) return 'network capture started for this tab: nothing from before now is known. Do the action and run `pilot net` again, or `pilot net --reload` to capture the page loading. `pilot net stop` ends it.';
      const rec = s.state.rec;
      await rec.flush(3000);
      if (ctx.flags.clear) { rec.entries.length = 0; return 'cleared'; }
      const f = ctx.flags.filter && ctx.flags.filter !== true ? new RegExp(ctx.flags.filter, 'i') : null;
      const rows = rec.entries.filter((e) => (ctx.flags.all || isApi(e)) && (!f || f.test(e.url)));
      const lines = rows.slice(-150).map((e) => {
        let l = `${String(e.status || (e.failed ? 'ERR' : '…')).padEnd(4)} ${e.method.padEnd(6)} ${e.type.padEnd(8)} ${fmtBytes(e.body ? e.body.length : e.size).padStart(9)}  ${e.url.slice(0, 160)}`;
        if (ctx.flags.bodies) {
          // a body is cut to keep the list readable; --full gives it whole (up to 2 MB), and a cut one says so
          const cutTo = (txt, n) => (ctx.flags.full || txt.length <= n ? txt.slice(0, 2e6) : txt.slice(0, n) + ` … (${txt.length - n} more characters: --full)`);
          if (e.postData) l += '\n       > ' + cutTo(e.postData, 600);
          if (e.body && /json|text|xml/.test(e.mime)) l += '\n       < ' + cutTo(e.body.toString('utf8'), 1200);
        }
        return l;
      });
      const assets = ctx.flags.all ? 0 : rec.entries.filter((e) => !isApi(e) && (!f || f.test(e.url))).length;
      const more = assets ? `\n(${assets} request${assets === 1 ? '' : 's'} for images, scripts, styles and other assets not shown: --all)` : '';
      return (lines.join('\n') || `(no API calls captured${ctx.flags.reload ? ' while the page loaded' : ' yet'})`) + more;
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
    await refGuard(ctx, s, t);
    const before = await s.call('info'), p = await actionPoint(s, t, hintFor(s, t), waitMs(ctx), { force: !!ctx.flags.force });
    if (p.checked === null) throw new Error(`${p.desc} is not a checkbox, radio or switch. Use pilot click.`);
    await flowAct(s, on ? 'check' : 'uncheck', t);
    if (p.checked === on) return `${p.desc} is already ${on ? 'checked' : 'unchecked'}`;
    if (!on && p.type === 'radio') throw new Error(`${p.desc} is a radio button: it is unchecked by choosing another one of its group.`);
    await simMark(s);
    await walkStep(s, on ? 'check' : 'uncheck', p);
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
    await walkStep(s, delta < 0 ? 'back' : 'forward', null);
    await s.send('Page.navigateToHistoryEntry', { entryId: e.id });
    s.ctx = null; await sleep(300); await settle(s);
    return (await s.call('info')).url + (await simBrief(s));
  }, ACT);
}
