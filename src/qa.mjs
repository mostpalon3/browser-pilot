// `pilot qa`: a quality sweep of one page at several widths. It measures what can be measured on a rendered page:
// sideways scrolling and content cut at the edge, text that is clipped or drawn over other text, images and links that
// do not load, requests that fail, console errors, values that never arrived ("undefined", "NaN"), controls without a
// name, fields without a label, low contrast, small tap targets. Writes QA.md, qa.json and a marked screenshot per
// width into .pilot/qa/, and compares with the previous run of the same page so that a fix shows up as fixed.
// Read-only: links are fetched (GET, without the ones that could end the session), nothing is clicked or submitted.
import fs from 'node:fs';
import path from 'node:path';
import { settle, screenshot, navigate, keepAwake } from './control.mjs';
import { scrollPass } from './clone.mjs';
import { Recorder } from './net.mjs';
import { pilotDir } from './target.mjs';
import * as png from './png.mjs';
import { ensureDir, slugify, safeJson, sleep } from './util.mjs';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 15);
const SEV = ['error', 'warn', 'info'], NAMES = { error: 'errors', warn: 'warnings', info: 'notes' };
const COLOR = { error: [220, 38, 38], warn: [217, 119, 6], info: [37, 99, 235] };
const fixUrl = (u) => (/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : (/^(localhost|127\.|0\.0\.0\.0|\[::1\]|[^/:]+\.local)([:/]|$)/i.test(u) ? 'http://' : 'https://') + u);
const pageKey = (u) => { try { const x = new URL(u); return x.origin + x.pathname + x.search; } catch { return u; } };
const NOISE = /ERR_BLOCKED_BY_CLIENT|net::ERR_ABORTED/;
// the browser's own line for a failed request: already reported, with more detail, as request-failed
const LOAD_LINE = /^Failed to load resource: /;
// what each kind of finding needs to have been watched for "fixed" to mean anything
const NEEDS = { 'console-error': 'console', 'request-failed': 'network', 'broken-link': 'links' };

/** 5×7 digits, to number the boxes drawn on the marked screenshots (each row is 5 bits, left to right). */
const DIGITS = ['01110100011001110101110011000101110', '00100011000010000100001000010001110', '01110100010000100010001000100011111', '11111000100010000010000011000101110', '00010001100101010010111110001000010', '11111100001111000001000011000101110', '00110010001000011110100011000101110', '11111000010001000100010000100001000', '01110100011000101110100011000101110', '01110100011000101111000010001001100'];

function mark(img, items) {
  const { w, h, data } = img;
  const px = (x, y, c) => { if (x < 0 || y < 0 || x >= w || y >= h) return; const o = (y * w + x) * 4; data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255; };
  const rect = (x, y, rw, rh, c, t = 3) => { for (let k = 0; k < t; k++) { for (let i = x; i < x + rw; i++) { px(i, y + k, c); px(i, y + rh - 1 - k, c); } for (let j = y; j < y + rh; j++) { px(x + k, j, c); px(x + rw - 1 - k, j, c); } } };
  const fill = (x, y, rw, rh, c) => { for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) px(i, j, c); };
  const num = (n, x, y, c) => {
    const s = String(n), S = 2, tw = s.length * 6 * S + 2 * S, th = 9 * S;
    const tx = Math.max(0, Math.min(w - tw, x)), ty = Math.max(0, y - th >= 0 ? y - th : y);
    fill(tx, ty, tw, th, c);
    [...s].forEach((d, k) => { const g = DIGITS[+d]; for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++) if (g[r * 5 + col] === '1') fill(tx + S + (k * 6 + col) * S, ty + S + r * S, S, S, [255, 255, 255]); });
  };
  for (const it of items) {
    const [x, y, bw, bh] = it.box.map(Math.round), c = COLOR[it.sev];
    rect(Math.max(0, x - 2), Math.max(0, y - 2), Math.max(6, bw + 4), Math.max(6, bh + 4), c);
    num(it.n, x - 2, y - 2, c);
  }
  return img;
}

/** One background tab of pilot's own, sized to the first width, watched from before the page starts loading. */
async function openWatched(ctx, url, width) {
  if (!(await ctx.bridge.waitForBrowser(8000))) throw new Error('No browser is connected. Run: pilot setup');
  const browser = ctx.bridge.list().sort((a, b) => b.lastFocus - a.lastFocus)[0];
  const tab = await browser.createTab('about:blank', { active: false });
  const s = ctx.bridge.session(browser, tab.id);
  s.holds++;
  await s.enable('Page'); await s.enable('Runtime'); await s.enable('Log');
  const rec = await new Recorder(s, { bodies: 'none' }).start();
  await s.send('Emulation.setDeviceMetricsOverride', size(width));
  const stop = await keepAwake(s);
  await navigate(s, url);
  return { s, rec, close: async () => { await stop().catch(() => {}); await rec.stop().catch(() => {}); s.holds--; await ctx.bridge.release(s).catch(() => {}); await browser.closeTab(tab.id).catch(() => {}); } };
}
const size = (w) => ({ width: w, height: w <= 480 ? 844 : w <= 1024 ? 1024 : 900, deviceScaleFactor: 0, mobile: w <= 480 });

/** The newest earlier run of this page (same address) in the same qa folder. */
function previous(root, key, self) {
  let best = null;
  for (const n of (() => { try { return fs.readdirSync(root); } catch { return []; } })()) {
    const d = path.join(root, n); if (d === self) continue;
    const j = safeJson((() => { try { return fs.readFileSync(path.join(d, 'qa.json'), 'utf8'); } catch { return ''; } })());
    if (j && j.key === key && (!best || j.finished > best.finished)) best = { ...j, dir: d };
  }
  return best;
}

async function qa(ctx) {
  const f = ctx.flags, arg = ctx.args[0];
  const widths = (f.widths && f.widths !== true ? String(f.widths) : '1440,768,390').split(',').map((x) => parseInt(x, 10)).filter((n) => n >= 240 && n <= 4000);
  if (!widths.length) throw new Error('--widths takes widths between 240 and 4000, for example --widths 1440,390');
  const maxLinks = f.links === undefined || f.links === true ? 40 : Math.max(0, Number(f.links) || 0);
  const t0 = Date.now(), watched = { load: false, console: true, network: true, links: maxLinks > 0 };
  let s, rec, close, consoleFrom = 0, prevSize = null;
  if (arg) {
    ({ s, rec, close } = await openWatched(ctx, fixUrl(String(arg)), widths[0]));
    watched.load = true;
  } else {
    const t = await ctx.target(); s = t.session; prevSize = s.state.size || null;
    await s.enable('Runtime'); await s.enable('Log');
    rec = await new Recorder(s, { bodies: 'none' }).start();
    consoleFrom = s.console.length;
    if (f.reload) {
      const loaded = s.waitEvent('Page.loadEventFired', () => true, 30000).catch(() => null);
      await s.send('Page.reload', {}); await loaded; s.ctx = null; watched.load = true;
    }
    close = async () => {
      await rec.stop().catch(() => {});
      if (prevSize) await s.send('Emulation.setDeviceMetricsOverride', { width: prevSize.w, height: prevSize.h, deviceScaleFactor: 0, mobile: false }).catch(() => {});
      else await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    };
  }
  try {
    await settle(s, { max: 10000 });
    const info = await s.call('info');
    if (!/^https?:/.test(info.url)) throw new Error(`Only http(s) pages can be checked (this tab is ${info.url.slice(0, 60)})`);
    const u = new URL(info.url), key = pageKey(info.url);
    const root = path.resolve(ctx.cwd, path.join(pilotDir(ctx.cwd).dir, 'qa'));
    let dir = f.out && f.out !== true ? path.resolve(ctx.cwd, String(f.out)) : path.join(root, `${slugify(u.host.replace(/^www\./, ''), 30)}-${slugify(u.pathname, 28)}-${stamp()}`);
    if (!(f.out && f.out !== true)) for (let k = 2; fs.existsSync(dir); k++) dir = dir.replace(/(-\d+)?$/, (m) => (/^-\d{6}$/.test(m) ? m : '') + '-' + k);   // two runs in one second each keep their own folder
    ensureDir(path.join(dir, 'screens'));

    // ---- each width: lay out, load what is lazy (first width only), scan, screenshot
    const runs = [];
    for (const [i, w] of widths.entries()) {
      ctx.log(`checking at ${w}px…`);
      if (arg ? i > 0 : true) { await s.send('Emulation.setDeviceMetricsOverride', size(w)); await sleep(250); }
      await settle(s, { quiet: 300, max: 6000, dom: true });
      if (i === 0) { await scrollPass(s).catch(() => {}); await settle(s, { quiet: 300, max: 6000, dom: true }); }
      const r = await s.callMs(90000, 'qaScan', { mobile: w <= 480 });
      const shot = await screenshot(s, { full: true, decoded: true, maxH: 12000 }).catch(() => null);
      runs.push({ w, r, shot });
    }

    // ---- what only the daemon sees: console, network, links
    await rec.flush(3000).catch(() => {});
    const extra = [];
    for (const l of s.console.slice(consoleFrom)) {
      if (!/^(error|exception|assert)$/i.test(l.level) || NOISE.test(l.text) || LOAD_LINE.test(l.text)) continue;
      extra.push({ kind: 'console-error', sev: 'error', sel: null, what: null, box: null, msg: `${l.level === 'exception' ? 'uncaught ' : ''}${l.text.split('\n')[0].slice(0, 220)}` });
    }
    const failed = new Map();
    for (const e of rec.entries) {
      if (e.failed && NOISE.test(e.failed)) continue;
      const bad = e.failed ? 'error' : e.status >= 500 ? 'error' : e.status >= 400 ? (/favicon/.test(e.url) ? 'info' : 'warn') : null;
      if (!bad) continue;
      const k = e.method + ' ' + e.url.split('#')[0];
      if (failed.has(k)) { failed.get(k).n++; continue; }
      failed.set(k, { kind: 'request-failed', id: k, sev: bad, sel: null, what: null, box: null, msg: `${e.method} ${e.url.slice(0, 160)} → ${e.failed ? e.failed : e.status}${e.type ? ' (' + e.type.toLowerCase() + ')' : ''}`, n: 1, url: e.url });
    }
    for (const x of failed.values()) { if (x.n > 1) x.msg += ` ×${x.n}`; delete x.n; extra.push(x); }
    let linkNote = 'links not checked (--links 0)';
    if (maxLinks > 0) {
      const L = await s.call('qaLinks', maxLinks).catch(() => ({ links: [], risky: 0, more: 0 }));
      const res = L.links.length ? await s.callMs(45000, 'qaFetch', L.links.map((x) => x.url)).catch(() => []) : [];
      for (const r of res) {
        if (r.status && r.status < 400) continue;
        const l = L.links.find((x) => x.url === r.url) || {};
        extra.push({ kind: 'broken-link', sev: r.status ? 'error' : 'warn', sel: l.sel || null, what: l.what || null, box: null, msg: r.status ? `${r.url} → ${r.status}` : `${r.url} could not be fetched (${r.error || 'no answer'})` });
      }
      linkNote = `${res.length} link${res.length === 1 ? '' : 's'} of this site fetched${L.risky ? `, ${L.risky} skipped that could end the session or change something` : ''}${L.more ? `, ${L.more} more not checked (--links N)` : ''}`;
    }

    // ---- one list: the same finding at several widths is one finding
    const byKey = new Map();
    const keyOf = (x) => [x.kind, x.sel || '', x.other || '', x.id || (x.sel || x.what ? '' : x.msg)].join('|');
    for (const { w, r } of runs) for (const x of r.findings) {
      const k = keyOf(x);
      if (!byKey.has(k)) byKey.set(k, { ...x, key: k, widths: [w], boxes: { [w]: x.box } });
      else { const y = byKey.get(k); y.widths.push(w); y.boxes[w] = x.box; }
    }
    for (const x of extra) { const k = keyOf(x); if (!byKey.has(k)) byKey.set(k, { ...x, key: k, widths: null, boxes: {} }); }
    const list = [...byKey.values()].sort((a, b) => SEV.indexOf(a.sev) - SEV.indexOf(b.sev));
    list.forEach((x, i) => { x.n = i + 1; });
    const count = Object.fromEntries(SEV.map((k) => [k, list.filter((x) => x.sev === k).length]));

    // ---- screenshots, with every finding of that width boxed and numbered
    for (const { w, shot } of runs) {
      if (!shot) continue;
      fs.writeFileSync(path.join(dir, 'screens', `w${w}.png`), shot.png);
      const items = list.filter((x) => x.boxes[w] && x.boxes[w][2] > 0 && x.boxes[w][3] > 0).map((x) => ({ n: x.n, sev: x.sev, box: x.boxes[w] }));
      if (items.length) fs.writeFileSync(path.join(dir, 'screens', `w${w}-marked.png`), png.encode(mark(shot.image, items)));
    }

    // ---- compared with the last run of this page
    const prev = previous(root, key, dir);
    let since = null;
    if (prev) {
      // a run that did not watch the page load cannot tell whether a load-time error or failed request is gone
      const comparable = (x) => !NEEDS[x.kind] || (prev.watched[NEEDS[x.kind]] && watched[NEEDS[x.kind]] && (x.kind === 'broken-link' || prev.watched.load === watched.load));
      const now = new Set(list.map((x) => x.key)), before = new Set(prev.findings.map((x) => x.key));
      since = { dir: prev.dir, fixed: prev.findings.filter((x) => !now.has(x.key) && comparable(x)), fresh: list.filter((x) => !before.has(x.key) && comparable(x)), still: list.filter((x) => before.has(x.key)).length };
    }

    const json = { version: 1, url: info.url, key, title: info.title, widths, watched, finished: Date.now(), ms: Date.now() - t0, counts: count, findings: list.map(({ boxes, ...x }) => ({ ...x, boxes })), stats: runs.map(({ w, r }) => ({ w, ...r.stats, docW: r.docW, docH: r.docH })) };
    fs.writeFileSync(path.join(dir, 'qa.json'), JSON.stringify(json, null, 1));
    const where = (x) => [x.what, x.sel ? `\`${x.sel}\`` : ''].filter(Boolean).join(' ');
    const md = [`# QA of ${info.title || u.host}`, '', `- Page: ${info.url}`, `- Checked: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} at ${widths.join(', ')} px`,
      `- Result: **${count.error} error${count.error === 1 ? '' : 's'}**, ${count.warn} warning${count.warn === 1 ? '' : 's'}, ${count.info} note${count.info === 1 ? '' : 's'}`,
      since ? `- Since the previous run (\`${path.basename(since.dir)}\`): ${since.fixed.length} fixed, ${since.fresh.length} new, ${since.still} still there` : '- No earlier run of this page to compare with.',
      `- Watched: ${watched.load ? 'console and network from the moment the page started loading' : 'console and network only while it was checked (give a URL, or --reload, to include the page load)'}; ${linkNote}.`,
      `- Screens: ${runs.map(({ w }) => `\`screens/w${w}.png\``).join(', ')}; each finding with a place on the page is boxed and numbered in \`screens/wN-marked.png\`.`, ''];
    for (const sev of SEV) {
      const xs = list.filter((x) => x.sev === sev);
      if (!xs.length) continue;
      md.push(`## ${NAMES[sev][0].toUpperCase() + NAMES[sev].slice(1)}`, '');
      for (const x of xs) md.push(`${x.n}. **${x.kind}**${where(x) ? ' · ' + where(x) : ''}${x.widths ? ` · at ${x.widths.join(', ')} px` : ''}  \n   ${x.msg}${Object.values(x.boxes).some(Boolean) ? `  \n   box: ${Object.entries(x.boxes).filter(([, b]) => b).map(([w, b]) => `${w}px → ${b.join(',')}`).join(' · ')}` : ''}`);
      md.push('');
    }
    if (since && since.fixed.length) md.push('## Fixed since the previous run', '', ...since.fixed.map((x) => `- ${x.kind}${x.what ? ' · ' + x.what : ''}: ${x.msg}`), '');
    md.push('## Not covered here', '', '- Whether the page matches an original: `pilot verify KIT URL` (pixels, styles, accessibility tree, hidden states).',
      '- Whether forms and flows behave: `pilot flow check SPEC URL`, or drive them (`pilot click`, `pilot type`, `pilot expect`).',
      '- Whether the API answers have the right shape: `pilot contract KIT BASE`.', '');
    fs.writeFileSync(path.join(dir, 'QA.md'), md.join('\n'));

    if (f.json) return JSON.stringify(json, null, 2);
    const line = (x) => `  ${String(x.n).padStart(2)}  ${x.kind.padEnd(16)} ${where(x) ? where(x).replace(/`/g, '') + '  ' : ''}${x.msg}${x.widths && x.widths.length < widths.length ? `  [${x.widths.join(', ')}]` : ''}`;
    const out = [`qa       ${info.url} at ${widths.join(', ')} px · ${((Date.now() - t0) / 1000).toFixed(1)} s`,
      `result   ${count.error} error${count.error === 1 ? '' : 's'} · ${count.warn} warning${count.warn === 1 ? '' : 's'} · ${count.info} note${count.info === 1 ? '' : 's'}${since ? `   (since the last run: ${since.fixed.length} fixed, ${since.fresh.length} new, ${since.still} still there)` : ''}`];
    for (const sev of SEV) {
      const xs = list.filter((x) => x.sev === sev), cap = sev === 'info' ? 6 : 20;
      if (!xs.length) continue;
      out.push(NAMES[sev], ...xs.slice(0, cap).map(line));
      if (xs.length > cap) out.push(`  … ${xs.length - cap} more in QA.md`);
    }
    if (since && since.fixed.length) out.push('fixed', ...since.fixed.slice(0, 12).map((x) => `      ${x.kind.padEnd(16)} ${x.what ? x.what + '  ' : ''}${x.msg}`));
    out.push(`watched  ${watched.load ? 'console and network from the page load' : 'console and network while checking only (a URL or --reload includes the page load)'} · ${linkNote}`,
      `report   ${path.join(dir, 'QA.md')} · qa.json · screens/w${widths[0]}${list.some((x) => x.boxes[widths[0]]) ? '-marked' : ''}.png …`,
      count.error ? 'next     fix the cause of each error in the code, then run the same command again: what was fixed is listed as fixed'
        : count.warn ? 'next     no errors; fix the warnings that matter for this page, then run the same command again'
        : 'next     nothing measurable is wrong; behaviour and parity with an original are not covered here (see QA.md)');
    return out.join('\n');
  } finally { await close().catch(() => {}); }
}

export const commands = { qa };
