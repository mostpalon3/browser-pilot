// The clone pipeline: one command turns the tab you are looking at into a self-contained "clone kit".
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { settle, screenshot, navigate, keepAwake } from './control.mjs';
import { Recorder } from './net.mjs';
import { Assets } from './assets.mjs';
import { captureCode } from './code.mjs';
import { writeApi, writeReplay, tokensMd, writeBrief } from './kitdocs.mjs';
import { axTree } from './a11y.mjs';
import { resolveProject, outputBase, profile, mapKit, stackLine, portSummary } from './target.mjs';
import { captureIr, buildPreview } from './scaffold.mjs';
import * as png from './png.mjs';
import { ROOT, ensureDir, sleep, slugify, pool, fmtBytes, timeout, extForMime } from './util.mjs';
import { simCaveat } from './sim.mjs';

const MAIN_JS = fs.readFileSync(path.join(ROOT, 'src/page/main.js'), 'utf8');
const RESTORE = `<script data-bp-restore>(()=>{for(const e of document.querySelectorAll('[data-bp-scroll]')){const[x,y]=e.getAttribute('data-bp-scroll').split(',');e.scrollLeft=+x;e.scrollTop=+y}for(const d of document.querySelectorAll('dialog[data-bp-modal]')){try{d.close();d.showModal()}catch(e){}}for(const p of document.querySelectorAll('[data-bp-popover-open]')){try{p.showPopover()}catch(e){}}})()</script>`;
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 13);
const pct = (v) => (v * 100).toFixed(v > 0.9995 ? 2 : 1) + '%';

export function startKitServer(kitDir, { port = 0, replay = false, live = false } = {}) {
  const args = [path.join(ROOT, 'src/kit-server.mjs'), kitDir, '--port', String(port), ...(replay ? ['--replay'] : []), ...(live ? ['--live'] : [])];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => { child.kill(); reject(new Error('kit server did not start')); }, 8000);
    const on = (d) => { buf += d; const m = /LISTENING (\d+)/.exec(buf); if (m) { clearTimeout(t); resolve({ port: +m[1], url: 'http://localhost:' + m[1], child }); } };
    child.stdout.on('data', on); child.stderr.on('data', (d) => { buf += d; });
    child.on('exit', () => { clearTimeout(t); reject(new Error(buf.trim().split('\n').pop() || 'kit server exited')); });
  });
}

export { keepAwake } from './control.mjs';
import { kitOf, ago } from './context.mjs';

/** Open a URL in a throwaway background tab sized like the original capture, run fn, close it. */
export async function withTempTab(bridge, browser, url, { vw, vh } = {}, fn) {
  const tab = await browser.createTab('about:blank', { active: false });
  const s = bridge.session(browser, tab.id);
  s.holds++;
  let stop = null;
  try {
    await s.enable('Page');
    if (vw) await s.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 0, mobile: false });
    stop = await keepAwake(s);
    await navigate(s, url);
    return await fn(s);
  } finally {
    if (stop) await stop().catch(() => {});
    s.holds--;
    await bridge.release(s).catch(() => {});
    await browser.closeTab(tab.id).catch(() => {});
  }
}

/** Scroll through the page so lazy content loads and scroll-reveal states get recorded, then return to the top. */
export async function scrollPass(s, { budget = 22000 } = {}) {
  const plan = await s.call('scrollPlan');
  if (plan.steps <= 1 && plan.height <= plan.view * 1.05) return plan;
  const t0 = Date.now();
  for (let i = 1; i <= plan.steps + 2; i++) {
    const r = await s.call('scrollStep', i, true);
    await sleep(230);
    if (r.y + r.view >= r.height - 2 || r.height > plan.height * 3 || Date.now() - t0 > budget) break;
  }
  await sleep(250);
  await s.call('scrollStep', 'top', true);
  await sleep(300);
  return plan;
}

/** One-tag-per-line HTML for reading (the mirror itself is never reformatted: whitespace can matter there). */
export function prettyHtml(html) {
  const out = [], VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i, RAWT = /^(style|script|pre|textarea)$/i, INLINE = /^(a|span|b|i|em|strong|small|code|sup|sub|u|s|label|abbr|time|mark|kbd|br|wbr)$/i;
  let i = 0, depth = 0, line = '';
  const flush = () => { if (line.trim()) out.push('  '.repeat(Math.min(depth, 20)) + line.trim()); line = ''; };
  while (i < html.length) {
    if (html[i] === '<' && /[a-zA-Z/!]/.test(html[i + 1] || '')) {
      let j = i + 1, quote = '';
      for (; j < html.length; j++) { const c = html[j]; if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') break; }
      const tag = html.slice(i, j + 1), m = /^<\/?([a-zA-Z][\w:-]*)/.exec(tag), name = m ? m[1] : '';
      const closing = tag[1] === '/', inline = INLINE.test(name);
      if (closing) { if (inline) line += tag; else { flush(); depth = Math.max(0, depth - 1); line = tag; flush(); } }
      else if (RAWT.test(name)) {
        const end = html.toLowerCase().indexOf('</' + name.toLowerCase(), j);
        const stop = end < 0 ? html.length : html.indexOf('>', end) + 1;
        flush(); out.push('  '.repeat(Math.min(depth, 20)) + html.slice(i, stop)); i = stop; continue;
      } else if (inline) line += tag;
      else { flush(); line = tag; flush(); if (!VOID.test(name) && !tag.endsWith('/>') && tag[1] !== '!') depth++; }
      i = j + 1;
    } else {
      const j = html.indexOf('<', i + 1), text = html.slice(i, j < 0 ? html.length : j);
      line += text.replace(/\s+/g, ' ');
      i = j < 0 ? html.length : j;
    }
  }
  flush();
  return out.join('\n') + '\n';
}

function previewHtml({ styles, fragment, anc, sec, width, backdrop }) {
  const attrs = (list) => list.map(([k, v]) => ` ${k}="${String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const body = anc.chain[0] && anc.chain[0].tag === 'body' ? anc.chain[0] : { cls: '', id: '', attrs: [] };
  const shells = anc.chain.filter((a) => a.tag !== 'body');
  const open = shells.map((a) => `<${a.tag} data-bp-shell${a.id ? ` id="${esc(a.id)}"` : ''}${a.cls ? ` class="${esc(a.cls)}"` : ''}${attrs(a.attrs)}>`).join('');
  const close = shells.slice().reverse().map((a) => `</${a.tag}>`).join('');
  return `<!DOCTYPE html>\n<html${anc.html.cls ? ` class="${esc(anc.html.cls)}"` : ''}${attrs(anc.html.attrs)}>\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(sec.name)}</title>\n${styles.join('\n')}\n` +
    `<style data-bp-preview>html,body{margin:0!important;padding:0!important;min-height:0!important;height:auto!important;display:block!important;overflow:auto!important}body{width:${width}px!important;max-width:none!important;background:${backdrop ? `url(${backdrop}) 0 0/${sec.box[2]}px ${sec.box[3]}px no-repeat,` : ''}${sec.context.background}!important}[data-bp-shell]{display:contents!important}` +
    // the element is shown alone at the page origin: drop its outer margin, un-pin it if it was fixed/absolute, keep inline boxes from stretching
    `[data-bp-root]{margin:0!important;${/^(fixed|absolute|sticky)$/.test(sec.position || '') ? `position:relative!important;inset:auto!important;width:${width}px!important;` : ''}${/^inline/.test(sec.display || '') ? 'display:inline-block!important;vertical-align:top!important;' : ''}}</style>\n</head>\n` +
    `<body${body.id ? ` id="${esc(body.id)}"` : ''}${body.cls ? ` class="${esc(body.cls)}"` : ''}${attrs(body.attrs || [])}>${open}${fragment.replace(/^<([a-zA-Z][\w:-]*)/, '<$1 data-bp-root')}${close}</body>\n</html>\n`;
}

/**
 * Capture `t` (browser/tab/session) into a kit folder. Returns { dir, lines } where lines is the summary to print.
 * opts: reload, out, root (component target), noScroll, viewports[], withStorage, probeMaps, noCheck, lite, recorder
 */
export async function capture(ctx, t, opts = {}) {
  const { session: s, browser } = t, { bridge, log } = ctx, warnings = [], t0 = Date.now();
  await s.enable('Page');
  s.holds++;
  const stopAwake = await keepAwake(s);
  let rec = opts.recorder || null, ownRec = false;
  try {
    if (opts.reload) {
      rec = await new Recorder(s, { bodies: 'all' }).start(); ownRec = true;
      log('reloading the page to record its network traffic…');
      const loaded = s.waitEvent('Page.loadEventFired', () => true, 45000).catch(() => null);
      await s.send('Page.reload', {}); await loaded; s.ctx = null;
      await rec.idle(900, 15000);
    }
    await settle(s, { max: 10000 });
    let info = await s.call('info');
    if (!/^https?:/.test(info.url)) throw new Error(`Only http(s) pages can be cloned (this tab is ${info.url.slice(0, 60)})`);
    const u = new URL(info.url), pslug = slugify(u.pathname, 28);
    const base = opts.out ? null : outputBase(ctx.cwd);
    const dir = path.resolve(ctx.cwd, opts.out || path.join(base.dir, `${slugify(u.hostname.replace(/^www\./, ''), 40)}${pslug !== 'x' ? '-' + pslug : ''}-${stamp()}`));

    const mirrorDir = ensureDir(path.join(dir, 'mirror'));
    for (const d of ['screens', 'sections', 'design', 'structure']) ensureDir(path.join(dir, d));

    if (!opts.noScroll && !opts.root) {
      log('scrolling through the page to load lazy content…');
      const plan = await scrollPass(s);
      if (rec) await rec.idle(600, 8000);
      await settle(s, { max: 8000 });
      if (plan.hidden) warnings.push('The browser refused to treat this tab as visible while it was captured, so content that only appears when a page is on screen (scroll animations, some lazy widgets) can be missing. Lazy images were still forced to load. If the result looks incomplete, make it the active tab once and capture again.');
      if (plan.inner) warnings.push(`The page scrolls inside an inner element (\`${plan.inner}\`), not the window. The mirror keeps it scrollable; the full-page screenshot only shows its visible part.`);
    }
    info = await s.call('info');
    const sections = await s.call('sections', opts.root ? { root: opts.root } : {});

    log('capturing screenshots…');
    const full = await screenshot(s, { full: true, decoded: true });
    fs.writeFileSync(path.join(dir, 'screens', 'full.png'), full.png);
    if (full.truncated) warnings.push(`The page is taller than 24000px; screenshots stop there (the mirror is complete).`);
    let backdropPng = null;
    if (opts.root && sections[0]) {   // what sits behind the component (gradients, images), so it can be shown alone and still look the same
      try { await s.call('veil', opts.root, true); await sleep(120); backdropPng = (await screenshot(s, { clip: sections[0].box })).png; } catch {}
      await s.call('veil', opts.root, false).catch(() => {});
    }
    const vp = png.crop(full.image, 0, 0, full.image.w, Math.min(info.vh, full.image.h));
    if (vp) fs.writeFileSync(path.join(dir, 'screens', 'viewport.png'), png.encode(vp));

    log('serializing the live DOM…');
    const ser = await s.callMs(180000, 'serialize', {});
    const tree = await s.send('Page.getResourceTree');
    const resFrame = new Map(), treeScripts = [];
    (function walk(ft) {
      for (const r of ft.resources || []) { const k = r.url.split('#')[0]; if (!resFrame.has(k)) resFrame.set(k, { frameId: ft.frame.id, type: r.type, mime: r.mimeType, failed: r.failed || r.canceled }); if (r.type === 'Script' && ft === tree.frameTree) treeScripts.push(k); }
      for (const c of ft.childFrames || []) walk(c);
    })(tree.frameTree);

    log('measuring layout, tokens and structure…');
    const tokens = await s.call('tokens');
    const used = await s.callMs(180000, 'usedCss', null);
    const outline = await s.call('outline', null, { max: 1800 });
    const layout = await s.call('layout', {});
    let patterns = opts.lite ? [] : await s.call('patterns');
    let inter = opts.lite ? [] : await s.call('interactions');
    if (opts.root && sections[0]) {   // a component kit only lists what is inside the component
      const [bx, by, bw, bh] = sections[0].box, inside = (b) => b && b[0] >= bx - 1 && b[1] >= by - 1 && b[0] + b[2] <= bx + bw + 1 && b[1] + b[3] <= by + bh + 1;
      patterns = patterns.filter((p) => inside(p.box)); inter = inter.filter((i) => inside(i.box));
    }
    const meta = await s.call('meta'), links = await s.call('links'), anims = await s.call('animations');
    const inlineScripts = opts.lite ? [] : await s.call('inlineScripts');
    const ax = await axTree(s).catch(() => null);
    const iconList = opts.lite ? [] : await s.call('icons').catch(() => []);
    const secData = [];
    for (const sec of sections) secData.push({ css: await s.callMs(120000, 'usedCss', sec.i), outline: await s.call('outline', sec.i, { max: 900 }), tw: await s.call('tailwind', sec.i, { max: 700 }).catch(() => ''), anc: await s.call('ancestors', sec.i) });
    let main = { tech: [], routes: [], state: {}, globals: [], storage: {} };
    try { main = JSON.parse(await s.eval(MAIN_JS.replace('__OPTS__', JSON.stringify({ withStorage: !!opts.withStorage })), { main: true })); }
    catch (e) { warnings.push('Framework introspection failed: ' + String(e.message).split('\n')[0]); }
    let globalListeners = [];
    if (!opts.lite) globalListeners = await attachListeners(s, inter, main).catch(() => []) || [];

    // ---- assets
    const assets = new Assets({ session: s, browser, mirrorDir, recorder: rec, resFrame, log });
    assets.seed(ser.urls);
    if (opts.root) {   // a component only needs what its own markup and the stylesheets reference
      const sec0 = ser.sections[0], frag = sec0 ? ser.html.slice(sec0.start, sec0.end) : '', keep = new Set();
      for (const m of (frag + ser.styles.join('')).matchAll(/%%BP:(\d+)%%/g)) keep.add(+m[1]);
      assets.queue = assets.queue.filter((it) => keep.has(assets.idx.get(it.url)));
      for (const it of assets.items) if (!keep.has(assets.idx.get(it.url))) { it.status = 'skipped'; it.reason = 'outside the component'; }
    }
    log(`downloading ${assets.queue.length} assets through the browser session…`);
    await assets.run();
    const inlineFiles = ser.inline.map((data, i) => {
      const m = /^data:([^;,]+)[^,]*?(;base64)?,/.exec(data.slice(0, 200));
      if (!m) return null;
      const file = path.join(mirrorDir, 'assets/img', `inline-${i}.${extForMime(m[1]) || 'bin'}`);
      ensureDir(path.dirname(file)); fs.writeFileSync(file, m[2] ? Buffer.from(data.slice(m[0].length), 'base64') : Buffer.from(decodeURIComponent(data.slice(m[0].length))));
      return file;
    });
    const shotFiles = ser.shots.map((sh, i) => {
      const c = png.crop(full.image, ...sh.box);
      if (!c) return null;
      const file = path.join(mirrorDir, 'assets/img', `canvas-${i}.png`);
      ensureDir(path.dirname(file)); fs.writeFileSync(file, png.encode(c));
      return file;
    });
    const rel = (from, file) => (file ? path.relative(from, file).split(path.sep).join('/') : '');
    const finalize = (text, fromDir) => assets.replace(text, fromDir)
      .replace(/%%BPI:(\d+)%%/g, (m, i) => rel(fromDir, inlineFiles[+i]))
      .replace(/%%BPS:(\d+)%%/g, (m, i) => rel(fromDir, shotFiles[+i]))
      .replace(/%%BPF:(\d+)%%/g, (m, i) => rel(fromDir, path.join(mirrorDir, 'frames', `frame-${i}.html`)));

    // ---- mirror
    ser.frames.forEach((html, i) => { const f = path.join(ensureDir(path.join(mirrorDir, 'frames')), `frame-${i}.html`); fs.writeFileSync(f, finalize(html, path.dirname(f))); });
    const banner = `<!-- Cloned with Browser Pilot from ${info.url.replace(/--/g, '- -')} on ${new Date().toISOString().slice(0, 10)}. Static copy of the rendered page; scripts removed. -->\n`;
    let backdropFile = null;
    if (backdropPng) { backdropFile = path.join(mirrorDir, 'assets/img', 'backdrop.png'); ensureDir(path.dirname(backdropFile)); fs.writeFileSync(backdropFile, backdropPng); }
    const secPreview = (i, fromDir) => previewHtml({ backdrop: backdropFile ? rel(fromDir, backdropFile) : null, styles: ser.styles.map((x) => finalize(x, fromDir)), fragment: finalize(ser.html.slice(ser.sections[i].start, ser.sections[i].end), fromDir), anc: secData[i].anc, sec: sections[i], width: sections[i].box[2] });
    let mirrorHtml;
    if (opts.root && ser.sections[0]) mirrorHtml = secPreview(0, mirrorDir);
    else { mirrorHtml = finalize(ser.html, mirrorDir); const at = mirrorHtml.lastIndexOf('</body>'); mirrorHtml = at >= 0 ? mirrorHtml.slice(0, at) + RESTORE + mirrorHtml.slice(at) : mirrorHtml + RESTORE; }
    const dt = /^<!DOCTYPE[^>]*>\n?/i.exec(mirrorHtml);
    fs.writeFileSync(path.join(mirrorDir, 'index.html'), dt ? dt[0] + banner + mirrorHtml.slice(dt[0].length) : banner + mirrorHtml);

    // ---- sections
    for (const sec of sections) {
      const sd = ensureDir(path.join(dir, 'sections', sec.name)), off = ser.sections[sec.i], d = secData[sec.i];
      const c = png.crop(full.image, ...sec.box);
      if (c) fs.writeFileSync(path.join(sd, 'screenshot.png'), png.encode(c));
      if (off && off.end) {
        fs.writeFileSync(path.join(sd, 'fragment.html'), prettyHtml(finalize(ser.html.slice(off.start, off.end), sd)));
        fs.writeFileSync(path.join(sd, 'preview.html'), secPreview(sec.i, sd));
      }
      const cx = sec.context;
      fs.writeFileSync(path.join(sd, 'styles.css'), `/* ${sec.name}: the ${d.css.kept} rules (of ${d.css.total}) that apply inside this section.\n   Inherited from ancestors: font ${cx.fontSize}/${cx.lineHeight} ${cx.fontFamily}; color ${cx.color}; background ${cx.background}. Box: ${sec.box[2]}x${sec.box[3]} at ${sec.box[0]},${sec.box[1]}. */\n` + assets.localize(d.css.css, sd));
      fs.writeFileSync(path.join(sd, 'outline.txt'), d.outline + '\n');
      if (d.tw) fs.writeFileSync(path.join(sd, 'tailwind.txt'), `# ${sec.name}: every element with its look written as Tailwind classes. Arbitrary values are the exact measured pixels/colours;\n# swap a colour for a theme token where the codebase has one. Text classes are only repeated where they change.\n` + d.tw + '\n');
    }

    for (const p of patterns) for (const it of p.items) for (const k of Object.keys(it)) {
      const a = typeof it[k] === 'string' && /^https?:/.test(it[k]) ? assets.items[assets.idx.get(it[k].split('#')[0])] : null;
      if (a && a.status === 'ok') it[k] = 'mirror/' + a.file;
    }
    // ---- design + structure
    const dz = path.join(dir, 'design'), st = path.join(dir, 'structure');
    fs.writeFileSync(path.join(dz, 'tokens.json'), JSON.stringify(tokens, null, 1));
    fs.writeFileSync(path.join(dz, 'tokens.md'), tokensMd(tokens));
    fs.writeFileSync(path.join(dz, 'used.css'), `/* ${used.kept} of ${used.total} rules apply to this page${used.blocked ? ` (${used.blocked} cross-origin sheets could not be inspected; they are complete in mirror/assets/css)` : ''} */\n` + assets.localize(used.css, dz));
    fs.writeFileSync(path.join(dz, 'states.css'), '/* hover / focus / active / expanded rules that apply to elements on this page */\n' + assets.localize(used.states, dz));
    fs.writeFileSync(path.join(dz, 'outline.txt'), outline + '\n');
    fs.writeFileSync(path.join(dz, 'layout.json'), JSON.stringify(layout));
    fs.writeFileSync(path.join(dz, 'animations.json'), JSON.stringify({ running: anims, scrollReveals: ser.reveals.slice(0, 300) }, null, 1));
    fs.writeFileSync(path.join(st, 'tech.json'), JSON.stringify({ tech: main.tech, globals: main.globals, next: main.next, serviceWorker: main.serviceWorker }, null, 1));
    fs.writeFileSync(path.join(st, 'meta.json'), JSON.stringify(meta, null, 1));
    fs.writeFileSync(path.join(st, 'links.json'), JSON.stringify(links, null, 1));
    fs.writeFileSync(path.join(st, 'assets.json'), JSON.stringify(assets.manifest(), null, 1));
    if (ax) { fs.writeFileSync(path.join(st, 'a11y.txt'), '# Accessibility tree of the original page as the browser exposes it: role "name" [states]\n' + ax.text + '\n'); fs.writeFileSync(path.join(st, 'a11y.json'), JSON.stringify(ax.nodes)); }
    if (iconList.length) {
      const idir = ensureDir(path.join(dz, 'icons')), used = new Set();
      const index = iconList.map((ic, i) => { let n = slugify(ic.label || 'icon', 30); if (n === 'x') n = 'icon'; n = `${String(i + 1).padStart(2, '0')}-${n}`; while (used.has(n)) n += '-b'; used.add(n); fs.writeFileSync(path.join(idir, n + '.svg'), ic.svg + '\n'); const { svg, ...rest } = ic; return { file: `design/icons/${n}.svg`, ...rest }; });
      fs.writeFileSync(path.join(idir, 'icons.json'), JSON.stringify(index, null, 1));
    }
    if (globalListeners.length) fs.writeFileSync(path.join(st, 'global-listeners.json'), JSON.stringify(globalListeners, null, 1));
    if (!opts.lite) {
      fs.writeFileSync(path.join(st, 'patterns.json'), JSON.stringify(patterns, null, 1));
      fs.writeFileSync(path.join(st, 'interactions.json'), JSON.stringify(inter, null, 1));
      fs.writeFileSync(path.join(st, 'routes.json'), JSON.stringify(main.routes, null, 1));
      fs.writeFileSync(path.join(st, 'storage.json'), JSON.stringify({ local: (main.storage.local || []).map(({ value, ...x }) => x), session: (main.storage.session || []).map(({ value, ...x }) => x), cookieNames: main.storage.cookieNames }, null, 1));
      const comp = (main.react && main.react.tree ? '# React component tree (name ×repeats {props} [x,y w×h])\n' + main.react.tree + '\n' : '') + (main.vue && main.vue.tree ? '# Vue component tree\n' + main.vue.tree + '\n' : '');
      fs.writeFileSync(path.join(st, 'components.txt'), comp || 'No framework component tree is exposed on this page. Use sections/ and patterns.json for component boundaries.\n');
      for (const [k, v] of Object.entries(main.state || {})) { ensureDir(path.join(st, 'state')); fs.writeFileSync(path.join(st, 'state', k.replace(/[^\w-]/g, '') + '.json'), JSON.stringify(v, null, 1)); }
    }

    // ---- code, API, replay
    let code = null, api = null, replay = null;
    if (!opts.lite && !opts.noCode) {
      log('collecting scripts and looking for source maps…');
      code = await captureCode({ dir, pageUrl: info.url, scripts: ser.scripts, inline: inlineScripts, extraUrls: treeScripts, cssAssets: assets.items.filter((i) => i.kind === 'css' && i.status === 'ok'),
        fetchRaw: (url) => assets.fetchRaw(url), probeMaps: !!opts.probeMaps, keepDeps: !!opts.keepDeps, log }).catch((e) => { warnings.push('Script capture failed: ' + e.message); return null; });
    }
    if (rec) {
      await rec.flush();
      api = writeApi(dir, rec.entries, info.url);
      if (!api.calls) api = null;
      if (rec.bodies === 'all') {
        const sto = opts.withStorage && main.storage ? { local: Object.fromEntries((main.storage.local || []).filter((x) => x.value !== undefined).map((x) => [x.key, x.value])), session: Object.fromEntries((main.storage.session || []).filter((x) => x.value !== undefined).map((x) => [x.key, x.value])), cookie: main.storage.cookie || '' } : null;
        replay = writeReplay(dir, rec.entries, assets, info.url, sto);
        if (sto) warnings.push('`replay/storage.json` holds your real localStorage/sessionStorage/cookie values for this site. Keep this kit private.');
      }
      if (rec.sockets.length) warnings.push(`The page uses WebSockets (${[...new Set(rec.sockets)].slice(0, 3).join(', ')}); live socket data is not replayed.`);
    }

    // ---- extra viewports
    const viewports = [];
    for (const w of opts.viewports || []) {
      log(`capturing at ${w}px…`);
      try {
        await s.send('Emulation.setDeviceMetricsOverride', { width: w, height: w < 700 ? 844 : info.vh, deviceScaleFactor: 0, mobile: w < 700 });
        await sleep(600); await settle(s, { max: 6000 });
        const shot = await screenshot(s, { full: true });
        fs.writeFileSync(path.join(dir, 'screens', `w${w}.png`), shot.png);
        fs.writeFileSync(path.join(dz, `outline-w${w}.txt`), (await s.call('outline', null, { max: 1500 })) + '\n');
        fs.writeFileSync(path.join(dz, `layout-w${w}.json`), JSON.stringify(await s.call('layout', {})));
        viewports.push({ width: w });
      } catch (e) { warnings.push(`Viewport ${w}px failed: ${e.message}`); }
    }
    if ((opts.viewports || []).length) { await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); await sleep(300); }

    // ---- scaffold data: every element with exactly the declarations that reproduce it (input of `pilot scaffold`)
    let irInfo = null;
    if (!opts.lite && !opts.noScaffold) {
      log('reading every element\'s computed style for scaffolding…');
      try {
        const ir = await captureIr(s, { dir, assets, fullImage: full.image, info, responsive: !!opts.responsive, component: !!opts.root, log, fixedViewport: !!opts.fixedViewport });
        irInfo = { nodes: ir.stats.nodes, hidden: ir.stats.hidden, breakpoints: ir.steps.map((x) => x.min).filter(Boolean), fidelity: null };
        if (ir.truncated) warnings.push('The page has more than 30000 elements; the scaffold data stops there.');
      } catch (e) { warnings.push('Scaffold data could not be read: ' + String(e.message).split('\n')[0]); }
    }

    // ---- caveats worth telling a human about
    const asum = assets.summary();
    const failed = assets.items.filter((i) => i.status === 'failed');
    if (failed.length) warnings.push(`${failed.length} asset(s) could not be saved and still point at the live site, e.g. ${failed.slice(0, 3).map((f) => f.url.slice(0, 90)).join(' , ')}`);
    if (ser.stats.iframes > ser.frames.length) warnings.push(`${ser.stats.iframes - ser.frames.length} cross-origin iframe(s) (embeds, ads, widgets) are left pointing at their live URL.`);
    if (used.blocked) warnings.push(`${used.blocked} cross-origin stylesheet(s) could not be analysed rule by rule; they are still complete in the mirror.`);
    if (ser.shots.length || ser.stats.canvases) warnings.push(`${ser.stats.canvases} <canvas> element(s) were frozen as images.`);
    if (ser.quirks) warnings.push('The page renders in quirks mode (no doctype); the mirror preserves that.');

    fs.copyFileSync(path.join(ROOT, 'src/kit-server.mjs'), path.join(dir, 'serve.mjs'));
    if (api === null && !rec) fs.writeFileSync(path.join(ensureDir(path.join(dir, 'api')), 'index.json'), JSON.stringify({ pageUrl: info.url, origin: u.origin, calls: [], endpoints: [] }));

    // ---- self-check: render the mirror and compare it with the live page, pixel by pixel
    let fidelity = null;
    if (!opts.noCheck) {
      log('checking the mirror against the live page…');
      let srv = null;
      try {
        srv = await startKitServer(dir, { port: 0 });
        const shot = await timeout(withTempTab(bridge, browser, srv.url + '/', { vw: info.vw, vh: info.vh }, async (ts) => { await settle(ts, { max: 8000 }); return screenshot(ts, { full: !opts.root, decoded: true, clip: opts.root ? [0, 0, sections[0].box[2], sections[0].box[3]] : null }); }), 60000, 'mirror check');
        const ref = opts.root ? png.crop(full.image, ...sections[0].box) : full.image;
        const d = png.diff(ref, shot.image);
        fidelity = { strict: d.strict, fuzzy: d.fuzzy, sizeLive: d.sizeA, sizeMirror: d.sizeB, regions: d.regions.slice(0, 6).map(({ y0, y1, x0, x1, ratio }) => ({ y0, y1, x0, x1, ratio })) };
        fs.writeFileSync(path.join(dir, 'screens', 'mirror.png'), shot.png);
        if (d.strict < 0.995) fs.writeFileSync(path.join(dir, 'screens', 'mirror-diff.png'), png.encode(d.image));
        if (d.sizeA[1] !== d.sizeB[1]) fidelity.note = `height differs by ${d.sizeB[1] - d.sizeA[1]}px`;
      } catch (e) { warnings.push('Mirror self-check skipped: ' + e.message); }
      finally { if (srv) srv.child.kill(); }
    }

    // ---- and the same check for the scaffold data: the page rebuilt from per-element styles alone
    if (irInfo && !opts.noCheck && !opts.root) {
      log('checking the scaffold data against the live page…');
      let srv = null;
      try {
        const pv = buildPreview(dir);
        srv = await startKitServer(dir, { port: 0 });
        const shot = await timeout(withTempTab(bridge, browser, srv.url + pv.url, { vw: info.vw, vh: info.vh }, async (ts) => { await settle(ts, { max: 8000 }); return screenshot(ts, { full: true, decoded: true }); }), 60000, 'scaffold check');
        const d = png.diff(full.image, shot.image);
        irInfo.fidelity = d.strict;
        fs.writeFileSync(path.join(dir, 'scaffold', 'preview.png'), shot.png);
        if (d.strict < 0.995) fs.writeFileSync(path.join(dir, 'scaffold', 'preview-diff.png'), png.encode(d.image));
      } catch (e) { warnings.push('Scaffold self-check skipped: ' + String(e.message).split('\n')[0]); }
      finally { if (srv) srv.child.kill(); }
    }

    const kit = { version: 1, url: info.url, title: meta.title, captured: new Date().toISOString(), component: !!opts.root, viewport: { vw: info.vw, vh: info.vh, cw: info.cw, dpr: info.dpr }, doc: { w: full.image.w, h: full.image.h },
      sections: sections.map(({ i, name, kind, box, sel }) => ({ i, name, kind, box, sel })), fidelity, assets: asum, tech: main.tech.map((x) => x.name), api: api ? { calls: api.calls, endpoints: api.endpoints } : null,
      replay: replay ? { entries: replay.entries } : null, code: code ? { scripts: code.scripts, recovered: code.recovered } : null, viewports: viewports.map((v) => v.width), scaffold: irInfo };
    // Captured while `pilot sim` was answering requests: the kit says so, and carries each simulated answer with its source.
    const sim = s.state.sim;
    if (sim) await sim._beat().catch(() => {});
    if (sim && sim.summary().requests.length) { sim.save(path.join(dir, 'sim')); kit.simulated = sim.summary(); warnings.unshift(simCaveat(kit.simulated)); }
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(kit, null, 1));
    // How should this be rebuilt? Default: in the stack and conventions of the codebase we are in. The source site's own
    // stack is used only when explicitly requested (--source-stack), or when there is no codebase at all.
    const srcStack = main.tech.filter((x) => /framework|css|ui/.test(x.cat)).map((x) => x.name).join(' + ');
    let mode = { kind: 'none', srcStack };
    if (opts.sourceStack) mode = { kind: 'source', srcStack };
    else {
      const into = opts.into ? path.resolve(ctx.cwd, opts.into) : null, here = into ? null : resolveProject(ctx.cwd);
      const p = into ? (fs.existsSync(into) ? profile(into) : null) : here ? here.profile : null;
      if (p && p.usable) { try { mode = { kind: 'codebase', srcStack, profile: p, stack: stackLine(p), port: mapKit(dir, p) }; } catch (e) { warnings.push('Port plan failed: ' + e.message); } }
    }
    kit.rebuild = mode.kind === 'codebase' ? { into: mode.profile.root, stack: mode.stack } : { into: null, stack: mode.kind === 'source' ? srcStack : null };
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(kit, null, 1));
    writeBrief(dir, { mode, icons: iconList.length, ax: ax ? ax.nodes.length : 0, info: { ...info, docW: full.image.w, docH: full.image.h }, meta, sections, tech: main.tech, assets: asum, code, api, replay, tokens, patterns, inter, main, fidelity, ser, opts, warnings, viewports, anims, component: !!opts.root });

    const techNames = main.tech.filter((x) => /framework|css|ui/.test(x.cat)).map((x) => x.name).slice(0, 6).join(' + ');
    const lines = [
      `kit     ${dir}`,
      `page    ${meta.title ? meta.title.slice(0, 70) + '  ' : ''}${info.url.slice(0, 110)}`,
      `mirror  ${fidelity ? `${pct(fidelity.strict)} pixel-identical to the live page` : 'written (not self-checked)'} · ${asum.ok}/${asum.total} assets (${fmtBytes(asum.bytes)})`,
      `found   ${sections.length} section${sections.length === 1 ? '' : 's'} · ${patterns.length} repeated patterns · ${inter.length} interactive elements${techNames ? ' · ' + techNames : ''}`,
    ];
    if (irInfo) lines.push(`scaffold ${irInfo.fidelity != null ? pct(irInfo.fidelity) + ' pixel-identical when rebuilt from per-element styles' : 'data read'} · ${irInfo.nodes} elements${irInfo.breakpoints.length ? ` · breakpoints ${irInfo.breakpoints.join(', ')}px` : ''}  →  pilot scaffold ${dir}`);
    if (code) lines.push(`code    ${code.scripts} scripts (${fmtBytes(code.bytes)})` + (code.recovered ? ` · ${code.recovered} ORIGINAL source files recovered from source maps → code/sources/` : ' · no source maps published'));
    if (kit.simulated) lines.push(`sim     ${kit.simulated.requests.length} request${kit.simulated.requests.length === 1 ? '' : 's'} behind this screen ${kit.simulated.requests.length === 1 ? 'was' : 'were'} answered in the browser, not by the server → ${path.join(dir, 'sim', 'SIM.md')}`);
    lines.push(api ? `api     ${api.calls} calls → ${api.endpoints} endpoints (api/API.md)${replay ? ` · replay archive: ${replay.entries} responses` : ''}` : rec ? 'api     no API calls seen' : 'api     not recorded (add --reload to capture API traffic + an offline replay of the app)');
    if (viewports.length) lines.push(`sizes   also captured at ${viewports.map((v) => v.width + 'px').join(', ')}`);
    if (mode.kind === 'codebase') lines.push(...portSummary(mode.profile, mode.port).split('\n').map((l) => l.replace(/^into {7}/, 'into    ').replace(/^ {11}/, '        ')), `plan    ${mode.port.file}  (how this page maps onto the codebase; the source's stack${srcStack ? ' (' + srcStack + ')' : ''} is NOT copied)`);
    else if (mode.kind === 'source') lines.push(`stack   rebuild in the source's own stack (${srcStack || 'none detected: plain HTML/CSS/JS'}) because --source-stack was given`);
    else lines.push(`stack   no codebase found in this folder; rebuild target is open (source uses ${srcStack || 'no detectable framework'})`);
    for (const w of warnings.slice(0, 6)) lines.push('note    ' + w);
    lines.push(`next    read ${path.join(dir, mode.kind === 'codebase' ? 'PORT.md' : 'BRIEF.md')}`, `        pilot serve ${dir}${replay ? '   (add --replay to run the original app offline)' : ''}`, `time    ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { dir, lines, kit, links };
  } finally {
    if (ownRec && rec) await rec.stop().catch(() => {});
    await stopAwake().catch(() => {});
    s.holds = Math.max(0, s.holds - 1);
  }
}

/** Native event listeners (addEventListener) per interactive element, plus the React handlers found in the page world. */
async function attachListeners(s, inter, main) {
  const byPath = new Map((main.handlers || []).map((h) => [h.path, h]));
  for (const it of inter) { const h = byPath.get(it.path); if (h) { it.component = h.component || undefined; it.handlers = h.handlers; } }
  // Listeners are only visible from the JS world that registered them, so resolve the same elements in the page's world.
  const paths = inter.slice(0, 160).map((i) => i.path);
  const arr = await s.send('Runtime.evaluate', { objectGroup: 'bp', expression: `(${JSON.stringify(paths)}).map((p) => { let e = document.documentElement; for (const i of p.split('/')) e = e && e.children[+i]; return e || null; })` });
  if (!arr.result || !arr.result.objectId) return [];
  const props = await s.send('Runtime.getProperties', { objectId: arr.result.objectId, ownProperties: true });
  const els = props.result.filter((p) => /^\d+$/.test(p.name) && p.value && p.value.objectId).slice(0, 160);
  await pool(els, 8, async (p) => {
    const r = await s.send('DOMDebugger.getEventListeners', { objectId: p.value.objectId });
    const ls = (r.listeners || []).filter((l) => !/^(touch|pointer(move|over|out|enter|leave)|mouse(move|over|out)|wheel|scroll|transition|animation)/.test(l.type));
    if (!ls.length) return;
    const out = [];
    for (const l of ls.slice(0, 4)) {
      let src;
      if (l.handler && l.handler.objectId && /^(click|submit|change|input|keydown|keyup|mousedown|focus|blur)$/.test(l.type)) {
        const f = await s.send('Runtime.callFunctionOn', { objectId: l.handler.objectId, functionDeclaration: 'function(){return Function.prototype.toString.call(this).replace(/\\s+/g," ").slice(0,400)}', returnByValue: true }).catch(() => null);
        src = f && f.result && f.result.value;
      }
      out.push({ type: l.type, line: l.lineNumber, source: src });
    }
    inter[+p.name].listeners = out;
  });
  // page-level listeners: keyboard shortcuts and delegated handlers live on window/document/body
  const globals = [];
  const g = await s.send('Runtime.evaluate', { objectGroup: 'bp', expression: '[window, document, document.body]' });
  if (g.result && g.result.objectId) {
    const gp = await s.send('Runtime.getProperties', { objectId: g.result.objectId, ownProperties: true });
    for (const p of gp.result.filter((x) => /^[012]$/.test(x.name) && x.value && x.value.objectId)) {
      const r = await s.send('DOMDebugger.getEventListeners', { objectId: p.value.objectId }).catch(() => ({ listeners: [] }));
      for (const l of (r.listeners || []).filter((x) => /^(key|click|submit|popstate|hashchange|message|paste|copy|drop|visibilitychange|beforeunload)/.test(x.type)).slice(0, 25)) {
        let src;
        if (l.handler && l.handler.objectId) { const f = await s.send('Runtime.callFunctionOn', { objectId: l.handler.objectId, functionDeclaration: 'function(){return Function.prototype.toString.call(this).replace(/\\s+/g," ").slice(0,600)}', returnByValue: true }).catch(() => null); src = f && f.result && f.result.value; }
        globals.push({ on: ['window', 'document', 'body'][+p.name], type: l.type, capture: l.useCapture || undefined, source: src });
      }
    }
  }
  await s.send('Runtime.releaseObjectGroup', { objectGroup: 'bp' }).catch(() => {});
  return globals;
}

function parseViewports(v) { return v && v !== true ? String(v).split(',').map((x) => parseInt(x, 10)).filter((n) => n >= 240 && n <= 4000) : []; }

export const commands = {
  async clone(ctx) {
    const f = ctx.flags;
    if (!f.ref && !f.selector && !f.out) {
      // A whole-page kit of exactly this address may be here already. --reuse hands it back instead of capturing again.
      const here = await ctx.target({ passive: true }), old = kitOf(ctx.cwd, here.tab.url);
      if (old && f.reuse) {
        return [`reused  ${old.dir}`, `        captured ${ago(old.captured)}, not captured again (pilot clone without --reuse captures afresh)`,
          `page    ${old.title}  ${old.url}`, `mirror  ${old.mirror == null ? 'not measured' : (old.mirror * 100).toFixed(2) + '% pixel-identical to the live page when it was captured'}`,
          old.endpoints ? `api     ${old.endpoints} endpoint${old.endpoints === 1 ? '' : 's'} (api/API.md)` : 'api     none recorded (capture with --reload to record them)',
          `next    read ${path.join(old.dir, old.port ? 'PORT.md' : 'BRIEF.md')}`].join('\n');
      }
      if (old) ctx.log(`note: a kit of this page captured ${ago(old.captured)} is at ${old.dir} (pilot clone --reuse hands that one back instead of capturing again)`);
      else if (f.reuse) ctx.log('no earlier kit of this page here: capturing it');
    }
    const t = await ctx.target();
    let root = null;
    if (f.ref || f.selector) {
      root = String(f.ref || f.selector);
      if (/^e\d+$/.test(root)) { const hint = t.session.refHints[root]; const d = await t.session.call('describe', root, hint); ctx.log('component: ' + d); if (hint && hint.sel) root = hint.sel; }
    }
    const flow = t.session.state.flow, sim = t.session.state.sim;
    if (sim && (f.reload || f.deep)) throw new Error('This tab is being simulated: reloading it would throw away the screen you reached. Run `pilot clone` without --reload (the requests made since `pilot sim on` are in the kit anyway).');
    let out = f.out && f.out !== true ? f.out : null;
    if (flow && !out) out = path.join(flow.dir, 'kits', `${String(flow.steps.length).padStart(2, '0')}-${slugify(new URL((await t.session.call('info')).url).pathname, 40)}`);
    const r = await capture(ctx, t, { reload: !!(f.reload || f.deep) && !flow, recorder: flow ? flow.rec : sim ? sim.rec : null, out, root, sourceStack: !!f['source-stack'], into: f.into && f.into !== true ? f.into : null, noScroll: !!f['no-scroll'], noCheck: !!f['no-check'], viewports: parseViewports(f.viewports),
      withStorage: !!f['with-storage'], probeMaps: !!f['probe-maps'], keepDeps: !!f['keep-deps'], lite: !!(f.lite || f['mirror-only']), responsive: !!f.responsive, noScaffold: !!f['no-scaffold'] });
    return r.lines.join('\n');
  },

  async pick(ctx) {
    const t = await ctx.target(), s = t.session;
    s.sticky = true;
    if (t.browser.kind === 'extension') { await t.browser.activateTab(t.tab.id).catch(() => {}); await t.browser.chrome('windows.update', t.tab.windowId, { focused: true }).catch(() => {}); }
    ctx.log('In the browser: hover the element you want and click it (↑ selects the parent, Esc cancels). Waiting up to 3 minutes…');
    const r = await s.callMs(185000, 'pick');
    if (!r) return 'cancelled';
    s.refHints[r.ref] = { sel: r.selector, text: '' };
    return `picked  ${r.desc}\nref     ${r.ref}\nselector ${r.selector}\nbox     ${r.box[0]},${r.box[1]} ${r.box[2]}×${r.box[3]}\nnext    pilot clone --ref ${r.ref}`;
  },

  async serve(ctx) {
    const servers = ctx.state.servers;
    if (ctx.flags.stop || ctx.args[0] === 'stop') { const n = servers.size; for (const c of servers.values()) c.kill(); servers.clear(); return `stopped ${n} kit server${n === 1 ? '' : 's'}`; }
    if (!ctx.args[0]) return servers.size ? [...servers.keys()].join('\n') : 'Usage: pilot serve KIT [--replay] [--live] [--port N]   |   pilot serve stop';
    const dir = path.resolve(ctx.cwd, ctx.args[0]);
    if (!fs.existsSync(path.join(dir, 'kit.json'))) throw new Error(`Not a clone kit (no kit.json): ${dir}`);
    const replay = !!ctx.flags.replay, key = `${dir}${replay ? ' (replay)' : ''}`;
    for (const [k, c] of servers) if (k.startsWith(key + ' → ')) { c.kill(); servers.delete(k); }
    const want = Number(ctx.flags.port) || (replay ? 4174 : 4173);
    let srv;
    try { srv = await startKitServer(dir, { port: want, replay, live: !!ctx.flags.live }); }
    catch (e) { if (/busy|EADDRINUSE/i.test(e.message)) srv = await startKitServer(dir, { port: 0, replay, live: !!ctx.flags.live }); else throw e; }
    const kit = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'));
    const url = replay ? srv.url + new URL(kit.url).pathname + new URL(kit.url).search : srv.url + '/';
    servers.set(`${key} → ${url}`, srv.child);
    srv.child.on('exit', () => { for (const [k, c] of servers) if (c === srv.child) servers.delete(k); });
    return `${replay ? 'replaying the original app offline' : 'serving the mirror'} at ${url}\n(runs until \`pilot serve stop\` or \`pilot stop\`; standalone: node ${path.join(dir, 'serve.mjs')}${replay ? ' --replay' : ''})`;
  },
};
