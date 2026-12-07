// Walkthrough of a simulated flow. While `pilot sim` is on for a tab, every drive action on it is kept as a step: the
// screen it was taken on, where it landed and what it set off. `pilot sim off` (and `pilot sim walkthrough`) write the
// steps as ONE self-contained HTML file that is clicked through like the app itself, into ~/Downloads/pilot/.
// Each screen is the real page: its DOM and styles are serialized and every reference inlined (src/snapshot.mjs), so
// the screen can be scrolled and poked at offline, not just looked at. A screen that cannot be serialized falls back
// to a screenshot. Typed secrets (passwords, card numbers, codes) never reach the file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ISOLATED, HOME, ensureDir, slugify } from './util.mjs';
import { makeInliner, SECRET_FIELD, looksSecret } from './snapshot.mjs';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 15);
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return String(u || ''); } };

/** Where walkthroughs go: ~/Downloads/pilot, or BROWSER_PILOT_DOWNLOADS; an isolated instance keeps them in its home. */
export function walkDir() {
  if (process.env.BROWSER_PILOT_DOWNLOADS) return path.resolve(process.env.BROWSER_PILOT_DOWNLOADS);
  return ISOLATED ? path.join(HOME, 'Downloads', 'pilot') : path.join(os.homedir(), 'Downloads', 'pilot');
}
export const walkDirShown = () => walkDir().replace(os.homedir(), '~');

// A value typed into a field that SECRET_FIELD matches, or one that looks like a card or account number, is shown as
// dots. SECRET_FIELD and looksSecret come from src/snapshot.mjs so the label and the embedded page agree on what is a secret.
const secretValue = looksSecret;
const q = (s, n = 48) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return '“' + (s.length > n ? s.slice(0, n - 1) + '…' : s) + '”'; };

/** The viewport as the user sees it (pilot's pointer hidden), JPEG so a screen kept as a fallback stays small. */
async function grab(s) {
  if (s.pointerShown) { await s.call('cursorHide').catch(() => {}); s.pointerShown = false; }
  const info = await s.call('info');
  const r = await s.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: true, clip: { x: info.scrollX, y: info.scrollY, width: info.vw, height: info.vh, scale: 1 / (info.dpr || 1) } }, { timeout: 30000 });
  return { img: 'data:image/jpeg;base64,' + r.data, url: info.url, title: info.title, vw: info.vw, vh: info.vh };
}

/** The page's own HTML, every external reference still tokenised; inlined later (write time) so steps stay cheap. */
async function serializeDoc(s) { try { return await s.callMs(60000, 'serialize', { dropData: true }); } catch { return null; } }

function label(kind, p, x) {
  const who = p ? (p.name ? q(p.name) : p.role || p.tag || 'the element') : '';
  const field = p && (p.type === 'password' || SECRET_FIELD.test(`${p.name || ''} ${p.loc || ''} ${p.type || ''}`));
  const val = x.value !== undefined ? (field || secretValue(x.value) ? '“••••”' : q(x.value, 40)) : '';
  switch (kind) {
    case 'click': if (x.at) return `${x.right ? 'Right-click' : x.double ? 'Double-click' : 'Click'} at ${x.at[0]},${x.at[1]}${p && p.name ? ' (' + q(p.name) + ')' : ''}`; return `${x.right ? 'Right-click' : x.double ? 'Double-click' : p && p.role === 'link' ? 'Open link' : 'Click'} ${who}`;
    case 'type': return `Type ${val} ${x.at ? `at ${x.at[0]},${x.at[1]}` : 'into ' + who}${x.enter ? ', then Enter' : ''}`;
    case 'fill': return `Fill ${who} with ${val}${x.enter ? ', then Enter' : ''}`;
    case 'clear': return `Clear ${who}`;
    case 'select': return `Choose ${val} in ${who}`;
    case 'check': return `Tick ${who}`;
    case 'uncheck': return `Untick ${who}`;
    case 'press': return `Press ${x.key}`;
    case 'drag': return `Drag ${who}${x.to ? ' to ' + q(x.to) : ''}`;
    case 'upload': return `Attach ${x.files.map((f) => q(f, 40)).join(', ')}${p ? ' to ' + who : ''}`;
    case 'goto': return `Go to ${pathOf(x.url)}`;
    case 'back': return 'Go back';
    case 'forward': return 'Go forward';
    case 'reload': return 'Reload the page';
    default: return kind;
  }
}

/**
 * Keep the action about to happen as a step of the walkthrough, with the screen it is taken on. A no-op unless the
 * tab is under `pilot sim` and recording, or a task is being recorded; never lets a failure here stop the action itself.
 */
export async function walkStep(s, kind, p, extra = {}) {
  // a task being recorded (`pilot rl task start`, src/rl.mjs) takes the same step
  if (s.state.rltask && s.state.rltask.onStep) { try { await s.state.rltask.onStep(kind, p, extra); } catch (e) {} }
  const sim = s.state.sim, w = sim && sim.walk;
  if (!w) return;
  try {
    const shot = await grab(s);
    const ser = await serializeDoc(s);
    const box = p && p.box && p.box[2] > 0 && p.box[3] > 0 ? p.box : null;
    w.steps.push({ kind, label: label(kind, p, extra), box, screen: shot, ser, logStart: sim.log.length, t: Date.now() });
  } catch (e) { w.errors = (w.errors || 0) + 1; }
}

const answered = (e) => /answered here|answer changed|failed here|held|refused|SENT/.test(e.action || '');
const reqLine = (e) => `${e.method} ${pathOf(e.path || e.url).slice(0, 90)}${e.op ? ' (' + e.op + ')' : ''} · ${e.action}${e.status ? ' → ' + e.status : ''}${e.source ? ' · ' + e.source : ''}`;

/**
 * Write the walkthrough of what was done under this simulation so far. The screen showing now is its last screen.
 * Returns { file, steps } or null when nothing was done yet.
 */
export async function writeWalkthrough(s, sim, { name, out } = {}) {
  const w = sim && sim.walk;
  if (!w || !w.steps.length) return null;
  const last = await grab(s), lastSer = await serializeDoc(s);
  const steps = w.steps, host = (() => { try { return new URL(steps[0].screen.url).host; } catch { return 'page'; } })();
  const title = name || w.name || `${steps[0].screen.title || host}`;
  // Each screen becomes the real page inlined to one HTML string; a screen that could not be serialized keeps its image.
  const inl = makeInliner(s);
  const shots = [...steps.map((st) => ({ shot: st.screen, ser: st.ser })), { shot: last, ser: lastSer }];
  const screens = [];
  for (const f of shots) {
    const html = f.ser ? await inl.snapshot(f.ser).catch(() => null) : null;
    screens.push({ html: html || null, img: html ? null : f.shot.img, url: f.shot.url, path: pathOf(f.shot.url), title: f.shot.title, vw: f.shot.vw, vh: f.shot.vh });
  }
  const data = {
    title, host, start: steps[0].screen.url, captured: new Date().toISOString(),
    screens,
    steps: steps.map((st, i) => ({
      kind: st.kind, label: st.label, box: st.box,
      requests: sim.log.slice(st.logStart, i + 1 < steps.length ? steps[i + 1].logStart : sim.log.length).filter(answered).slice(0, 12).map(reqLine),
    })),
  };
  data.simulated = sim.log.filter((e) => e.write && /answered here/.test(e.action || '')).length;
  const dir = out && /\.html?$/i.test(out) ? path.dirname(out) : (out || walkDir());
  ensureDir(dir);
  let file = out && /\.html?$/i.test(out) ? out : path.join(dir, `${slugify(host.replace(/^www\./, ''), 40)}-${slugify(title, 40)}-${stamp()}.html`);
  if (!(out && /\.html?$/i.test(out))) for (let k = 2; fs.existsSync(file); k++) file = file.replace(/(-\d+)?\.html$/, (m) => (/^-\d{6}\.html$/.test(m) ? m.slice(0, -5) : '') + `-${k}.html`);   // never over an earlier walkthrough
  fs.writeFileSync(file, page(data));
  w.written = file;
  return { file, steps: steps.length, screens: data.screens.length, bytes: fs.statSync(file).size };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The viewer: one file, no network, works offline. Screens are images; each step's control is a button over it. */
function page(data) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(data.title)} · walkthrough</title>
<!-- Written by Browser Pilot (pilot sim). Each screen is the signed-in page's own HTML, inlined: keep this file private. -->
<style>
:root{--bg:#f5f4f0;--panel:#fff;--ink:#1c1b19;--mute:#6a6860;--line:#e2e0d9;--accent:#c2410c;--soft:rgba(194,65,12,.14);--chip:#f1efe8}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--panel:#1d1c1a;--ink:#ecebe5;--mute:#a19f96;--line:#34332f;--accent:#fb923c;--soft:rgba(251,146,60,.2);--chip:#262522}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
header{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;padding:12px 20px;background:var(--panel);border-bottom:1px solid var(--line)}
header h1{margin:0;font-size:16px;font-weight:650}
header .meta{color:var(--mute);font-size:12.5px;overflow-wrap:anywhere}
.badge{margin-left:auto;font-size:12px;padding:3px 10px;border-radius:999px;border:1px solid var(--accent);color:var(--accent);white-space:nowrap}
main{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:20px;padding:20px;max-width:1720px;margin:0 auto}
@media (max-width:960px){main{grid-template-columns:minmax(0,1fr);padding:16px}.badge{margin-left:0}}
.frame{position:relative;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.07)}
.stage{position:relative;width:100%;overflow:hidden}
.stage iframe{display:block;border:0;background:#fff;transform-origin:top left}
.frame img{display:block;width:100%;height:auto;user-select:none;-webkit-user-drag:none}
.hot{position:absolute;z-index:2;padding:0;border:2px solid var(--accent);border-radius:6px;background:var(--soft);cursor:pointer;animation:pulse 1.8s ease-in-out infinite}
.hot:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
@keyframes pulse{0%,100%{box-shadow:0 0 0 0 var(--soft)}50%{box-shadow:0 0 0 9px var(--soft)}}
.frame.quiet .hot{opacity:0;animation:none}.frame.quiet.flash .hot{opacity:1}
.go{position:absolute;z-index:2;left:50%;bottom:16px;transform:translateX(-50%);max-width:calc(100% - 32px);border:0;border-radius:999px;padding:9px 16px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.go.end{background:var(--panel);color:var(--ink);border:1px solid var(--line)}
.bar{display:flex;align-items:center;gap:10px;margin-top:12px}
.bar .what{flex:1;min-width:0}
.bar .what b{display:block;font-size:12px;color:var(--mute);font-weight:500}
.bar .what span{display:block;overflow-wrap:anywhere}
button.nav{border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:8px;padding:7px 12px;font:inherit;cursor:pointer}
button.nav:disabled{opacity:.4;cursor:default}
aside{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px;align-self:start;position:sticky;top:12px;max-height:calc(100vh - 24px);overflow:auto}
aside h2{margin:0 0 8px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--mute)}
ol{list-style:none;margin:0 0 14px;padding:0;counter-reset:s}
ol li button{display:flex;gap:8px;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;padding:6px 8px;border-radius:7px;cursor:pointer}
ol li button::before{counter-increment:s;content:counter(s);flex:none;width:20px;height:20px;border-radius:50%;background:var(--chip);color:var(--mute);font-size:11.5px;display:grid;place-items:center}
ol li.cur button{background:var(--soft)}ol li.cur button::before{background:var(--accent);color:#fff}
ol li.done button{color:var(--mute)}
.reqs{font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--chip);border-radius:8px;padding:8px 10px;overflow-wrap:anywhere}
.reqs div+div{margin-top:6px}
.hint{color:var(--mute);font-size:12px;margin-top:12px}
kbd{font:11px ui-monospace,Menlo,monospace;border:1px solid var(--line);border-radius:4px;padding:0 4px;background:var(--chip)}
</style>
</head>
<body>
<header>
  <h1 id="ttl"></h1>
  <div class="meta" id="meta"></div>
  <div class="badge" id="badge"></div>
</header>
<main>
  <section>
    <div class="frame quiet" id="frame"><div class="stage" id="stage"><iframe id="doc" title="screen" sandbox referrerpolicy="no-referrer" hidden></iframe><img id="img" alt="" hidden></div></div>
    <div class="bar">
      <button class="nav" id="prev" aria-label="Previous screen">◀ Back</button>
      <div class="what" aria-live="polite"><b id="count"></b><span id="what"></span></div>
      <button class="nav" id="next" aria-label="Next screen">Next ▶</button>
    </div>
  </section>
  <aside>
    <h2>Steps</h2>
    <ol id="list"></ol>
    <h2 id="reqh">Requests at this step</h2>
    <div class="reqs" id="reqs"></div>
    <p class="hint">Each screen is the real page: scroll it and poke at it. Click the highlighted control to go on, or use <kbd>←</kbd> <kbd>→</kbd>. <kbd>H</kbd> shows or hides the highlight.</p>
  </aside>
</main>
<script type="application/json" id="bp-walk">${json}</script>
<script>
(() => {
  const D = JSON.parse(document.getElementById('bp-walk').textContent), N = D.steps.length;
  const $ = (id) => document.getElementById(id), frame = $('frame'), stage = $('stage'), doc = $('doc'), img = $('img');
  let at = 0;
  $('ttl').textContent = D.title;
  $('meta').textContent = D.host + ' · ' + new Date(D.captured).toLocaleString() + ' · ' + N + ' step' + (N === 1 ? '' : 's');
  $('badge').textContent = D.simulated ? 'Simulated: ' + D.simulated + ' request' + (D.simulated === 1 ? '' : 's') + ' answered in the browser, nothing sent' : 'Recorded under pilot sim';
  D.steps.forEach((st, i) => { const li = document.createElement('li'), b = document.createElement('button'); b.textContent = st.label; b.onclick = () => show(i); li.appendChild(b); $('list').appendChild(li); });
  // Lay the current screen out: the real page in a scaled iframe, else the fallback screenshot.
  function fit() {
    const sc = D.screens[at]; if (!sc) return;
    if (sc.html != null) { const scale = (stage.clientWidth || frame.clientWidth) / sc.vw; doc.style.width = sc.vw + 'px'; doc.style.height = sc.vh + 'px'; doc.style.transform = 'scale(' + scale + ')'; stage.style.height = Math.round(sc.vh * scale) + 'px'; }
    else { doc.style.transform = ''; stage.style.height = ''; }
  }
  addEventListener('resize', fit);
  function show(i) {
    at = Math.max(0, Math.min(N, i));
    const sc = D.screens[at], st = D.steps[at];
    if (sc.html != null) { img.hidden = true; doc.hidden = false; doc.srcdoc = sc.html; }
    else { doc.hidden = true; img.hidden = false; img.src = sc.img; img.alt = 'Screen ' + (at + 1) + ': ' + (sc.title || sc.path); }
    fit();
    frame.querySelectorAll('.hot,.go').forEach((e) => e.remove());
    if (st && st.box) {
      const [x, y, w, h] = st.box, pad = Math.max(0, (24 - Math.min(w, h)) / 2), hot = document.createElement('button');
      hot.className = 'hot'; hot.setAttribute('data-hot', ''); hot.setAttribute('aria-label', st.label); hot.title = st.label;
      Object.assign(hot.style, { left: (x - pad) / sc.vw * 100 + '%', top: (y - pad) / sc.vh * 100 + '%', width: (w + 2 * pad) / sc.vw * 100 + '%', height: (h + 2 * pad) / sc.vh * 100 + '%' });
      hot.onclick = (e) => { e.stopPropagation(); show(at + 1); };
      frame.appendChild(hot);
    } else {
      const go = document.createElement('button');
      go.className = st ? 'go' : 'go end'; go.setAttribute('data-hot', '');
      go.textContent = st ? st.label + ' ▸' : 'End of the flow · start again ↺';
      go.onclick = (e) => { e.stopPropagation(); show(st ? at + 1 : 0); };
      frame.appendChild(go);
    }
    $('count').textContent = st ? 'Step ' + (at + 1) + ' of ' + N + ' · ' + sc.path : 'End of the flow · ' + sc.path;
    $('what').textContent = st ? st.label : 'The screen this flow ended on.';
    $('prev').disabled = at === 0; $('next').disabled = at === N;
    [...$('list').children].forEach((li, k) => { li.className = k === at ? 'cur' : k < at ? 'done' : ''; });
    const reqs = st ? st.requests : D.steps.flatMap((x) => x.requests);
    $('reqh').textContent = st ? 'Requests at this step' : 'Requests in this flow';
    $('reqs').innerHTML = '';
    if (!reqs.length) $('reqs').textContent = 'None.';
    for (const r of reqs) { const d = document.createElement('div'); d.textContent = r; $('reqs').appendChild(d); }
  }
  $('prev').onclick = () => show(at - 1); $('next').onclick = () => show(at + 1);
  frame.addEventListener('click', () => { frame.classList.add('flash'); setTimeout(() => frame.classList.remove('flash'), 700); });
  frame.classList.remove('quiet');
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowRight') show(at + 1); else if (e.key === 'ArrowLeft') show(at - 1);
    else if (e.key === 'Home') show(0); else if (e.key === 'End') show(N);
    else if (e.key === 'h' || e.key === 'H') frame.classList.toggle('quiet');
  });
  show(0);
})();
</script>
</body>
</html>
`;
}
