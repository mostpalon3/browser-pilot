// Flow capture: record what a person (or Claude) does, discover hidden UI states safely, clone several pages.
import fs from 'node:fs';
import path from 'node:path';
import { settle, screenshot, navigate, clickAt, pressKey } from './control.mjs';
import { Recorder, Guard, pathTemplate } from './net.mjs';
import { capture, prettyHtml } from './clone.mjs';
import { keepAwake } from './control.mjs';
import { writeApi, writeReplay } from './kitdocs.mjs';
import { ROOT, ensureDir, sleep, slugify, safeJson, sha } from './util.mjs';
import { captureIr } from './scaffold.mjs';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 13);
const pad = (n) => String(n).padStart(2, '0');
const hostOf = (u) => new URL(u).hostname.replace(/^www\./, '');
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };

// Injected into its own isolated world on every document while recording. Reports trusted user actions only.
const REC_SCRIPT = `(() => {
  if (globalThis.__bpRecOn) return; globalThis.__bpRecOn = true;
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const sel = (el) => { const p = []; for (let e = el, i = 0; e && e.nodeType === 1 && e !== document.documentElement && i < 7; e = e.parentElement, i++) { if (e.id && /^[A-Za-z][\\w-]*$/.test(e.id)) { p.unshift('#' + e.id); break; } let n = 1; for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === e.localName) n++; p.unshift(e.localName + (n > 1 || (e.nextElementSibling && [...e.parentElement.children].filter((c) => c.localName === e.localName).length > 1) ? ':nth-of-type(' + n + ')' : '')); } return p.join(' > '); };
  const desc = (el) => { const a = (el.closest && el.closest('a,button,[role=button],[role=tab],[role=menuitem],[role=option],label,summary,input,select,textarea')) || el; return { sel: sel(a), tag: a.localName, role: a.getAttribute('role') || '', text: norm(a.getAttribute('aria-label') || a.innerText || (a.type === 'password' ? '' : a.value) || a.placeholder || a.name || ''), kind: a.type || '', href: a.getAttribute('href') || '' }; };
  const send = (o) => { try { __bpRec(JSON.stringify({ ...o, url: location.href, t: Date.now() })); } catch (e) {} };
  addEventListener('click', (e) => { if (!e.isTrusted) return; const el = e.composedPath()[0]; if (el && el.nodeType === 1) send({ type: 'click', ...desc(el), x: Math.round(e.clientX), y: Math.round(e.clientY) }); }, true);
  addEventListener('change', (e) => { const el = e.target; if (!el || el.nodeType !== 1) return; const secret = el.type === 'password' || /pass|secret|token|card|cvv|ssn|otp/i.test((el.name || '') + (el.id || '') + (el.autocomplete || '')); send({ type: 'input', ...desc(el), value: secret ? '•••' : el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : norm(el.value) }); }, true);
  addEventListener('submit', (e) => { send({ type: 'submit', ...desc(e.target) }); }, true);
  addEventListener('keydown', (e) => { if (!e.isTrusted) return; if (e.key === 'Enter' || e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.length === 1)) send({ type: 'key', key: (e.metaKey ? 'Meta+' : '') + (e.ctrlKey ? 'Control+' : '') + e.key, ...desc(e.target) }); }, true);
})();`;

const stepTitle = (st) => st.type === 'navigate' ? `go to ${pathOf(st.url)}` : st.type === 'key' ? `press ${st.key}${st.text ? ` in "${st.text}"` : ''}` : st.type === 'input' ? `set ${st.tag} "${st.text}" = "${st.value}"` : `${st.type} ${st.role || st.tag} "${st.text}"`;

async function recordStart(ctx) {
  const t = await ctx.target(), s = t.session;
  if (s.state.flow) return `already recording this tab → ${s.state.flow.dir}  (pilot record stop to finish)`;
  const info = await s.call('info');
  const dir = path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? ctx.flags.out : path.join('flows', `${slugify(hostOf(info.url), 40)}-${stamp()}`));
  ensureDir(path.join(dir, 'steps'));
  s.sticky = true; s.holds++;
  const rec = await new Recorder(s, { bodies: 'all' }).start();
  await s.enable('Page'); await s.enable('Runtime');
  await s.send('Runtime.addBinding', { name: '__bpRec', executionContextName: 'browser-pilot-rec' });
  const { identifier } = await s.send('Page.addScriptToEvaluateOnNewDocument', { source: REC_SCRIPT, worldName: 'browser-pilot-rec' });
  const w = await s.send('Page.createIsolatedWorld', { frameId: await s.frameId(), worldName: 'browser-pilot-rec' });
  await s.send('Runtime.evaluate', { expression: REC_SCRIPT, contextId: w.executionContextId });
  const flow = { dir, started: Date.now(), startUrl: info.url, title: info.title, viewport: { vw: info.vw, vh: info.vh, dpr: info.dpr }, steps: [], rec, identifier, queue: Promise.resolve(), timer: null, offs: [], lastUrl: info.url };
  const snap = async (step) => {
    await settle(s, { quiet: 300, max: 4000, dom: true });
    const ch = await s.call('changes').catch(() => null);
    const shot = await screenshot(s, {}).catch(() => null);
    if (shot) { step.screenshot = `steps/${pad(step.n)}-${slugify(stepTitle(step), 44)}.png`; fs.writeFileSync(path.join(dir, step.screenshot), shot.png); }
    if (ch) { step.after = { url: ch.url, title: ch.title, dialog: ch.dialog, appeared: ch.roots.map((r) => ({ what: `${r.tag}${r.role ? '[' + r.role + ']' : ''}`, box: r.box, text: r.text.slice(0, 120) })), added: ch.added, removed: ch.removed }; flow.lastUrl = ch.url; }
    await s.call('markVisible').catch(() => {});
  };
  // Snapshot a step once things settle. If the next action arrives first, the pending step is snapshotted right away
  // (unless both belong to one gesture, like click → submit), so no step is left without its result.
  const run = (step) => { if (step.snapped) return; step.snapped = true; flow.queue = flow.queue.then(() => snap(step)).catch(() => {}); };
  const schedule = (step) => {
    clearTimeout(flow.timer);
    const prev = flow.pending;
    if (prev && prev !== step && step.t - prev.t > 200) run(prev);
    flow.pending = step;
    flow.timer = setTimeout(() => { flow.pending = null; run(step); }, 450);
  };
  const push = (ev) => { const step = { n: flow.steps.length + 1, ...ev }; flow.steps.push(step); rec.mark = step.n; schedule(step); return step; };
  flow.offs.push(s.on('Runtime.bindingCalled', (p) => { if (p.name !== '__bpRec') return; const ev = safeJson(p.payload); if (ev && ev.type) push(ev); }));
  flow.offs.push(s.on('Page.frameNavigated', (p) => {
    if (p.frame.parentId) return;
    s.ctx = null;
    const last = flow.steps[flow.steps.length - 1];
    if (last && Date.now() - last.t < 4000) { last.navigatedTo = p.frame.url; schedule(last); }
    else if (p.frame.url !== flow.lastUrl) push({ type: 'navigate', url: p.frame.url, t: Date.now() });
  }));
  flow.snap = snap;
  await s.call('markVisible');
  const first = await screenshot(s, {}).catch(() => null);
  if (first) fs.writeFileSync(path.join(dir, 'steps', '00-start.png'), first.png);
  s.state.flow = flow;
  return `recording this tab → ${dir}\nNow use the page (you, or Claude with pilot click/type). Every click, input and navigation is logged with a screenshot, what appeared, and the API calls it triggered.\nRun \`pilot clone\` at any screen worth a full kit, and \`pilot record stop\` when done.`;
}

async function recordStop(ctx) {
  const t = await ctx.target(), s = t.session, flow = s.state.flow;
  if (!flow) throw new Error('This tab is not being recorded. Start with: pilot record start');
  clearTimeout(flow.timer);
  const last = flow.steps[flow.steps.length - 1];
  if (flow.pending && !flow.pending.snapped) { const st = flow.pending; st.snapped = true; flow.queue = flow.queue.then(() => flow.snap(st)).catch(() => {}); }
  if (last && !last.after && last.snapped !== true) flow.queue = flow.queue.then(async () => { await settle(s, { quiet: 300, max: 3000, dom: true }); const ch = await s.call('changes').catch(() => null); if (ch) last.after = { url: ch.url, title: ch.title, added: ch.added, removed: ch.removed, appeared: [] }; }).catch(() => {});
  await Promise.race([flow.queue, sleep(8000)]);
  for (const off of flow.offs) off();
  await s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: flow.identifier }).catch(() => {});
  await s.send('Runtime.removeBinding', { name: '__bpRec' }).catch(() => {});
  const entries = await flow.rec.stop();
  s.holds = Math.max(0, s.holds - 1); s.state.flow = null;
  const dir = flow.dir;
  const api = writeApi(dir, entries, flow.startUrl), replay = writeReplay(dir, entries, null, flow.startUrl, null);
  const calls = safeJson(fs.readFileSync(path.join(dir, 'api', 'index.json'), 'utf8'), { calls: [] }).calls;
  fs.copyFileSync(path.join(ROOT, 'src/kit-server.mjs'), path.join(dir, 'serve.mjs'));
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ version: 1, flow: true, url: flow.startUrl, title: flow.title, captured: new Date().toISOString(), viewport: flow.viewport, steps: flow.steps.length, replay: { entries: replay.entries } }, null, 1));
  fs.writeFileSync(path.join(dir, 'flow.json'), JSON.stringify({ startUrl: flow.startUrl, started: new Date(flow.started).toISOString(), durationMs: Date.now() - flow.started, steps: flow.steps.map(({ snapped, ...st }) => ({ ...st, api: calls.filter((c) => c.step === st.n).map((c) => ({ method: c.method, url: c.url, status: c.status, op: c.op, file: c.file, simulated: c.sim ? true : undefined })) })) }, null, 1));

  const md = [`# Recorded flow: ${flow.title || hostOf(flow.startUrl)}`, '', `- Start: ${flow.startUrl}`, `- ${flow.steps.length} steps in ${Math.round((Date.now() - flow.started) / 1000)}s · ${api.calls} API calls (${api.writes.length} that change data) · ${replay.entries} recorded responses`,
    '- Replay the original app with exactly this data, offline: `node serve.mjs --replay`', '- Machine-readable: `flow.json` · API details: `api/API.md`', '', '## Steps', '', `Start screen: \`steps/00-start.png\` (${pathOf(flow.startUrl)})`, ''];
  const nodes = new Map(), edges = [];
  const node = (url, dialog) => { const k = pathOf(url).split('?')[0] + (dialog ? ' · ' + dialog : ''); if (!nodes.has(k)) nodes.set(k, 's' + nodes.size); return nodes.get(k); };
  let at = node(flow.startUrl);
  for (const st of flow.steps) {
    md.push(`### ${st.n}. ${stepTitle(st)}`);
    if (st.sel) md.push(`- element: \`${st.sel}\`${st.href ? ` (href ${st.href})` : ''}`);
    if (st.screenshot) md.push(`- result: \`${st.screenshot}\``);
    const a = st.after;
    if (a) {
      if (pathOf(a.url) !== pathOf(st.url || a.url)) md.push(`- page: ${pathOf(st.url)} → **${pathOf(a.url)}**`);
      if (a.dialog) md.push(`- dialog open: "${a.dialog}"`);
      for (const r of (a.appeared || []).slice(0, 3)) md.push(`- appeared: ${r.what} at ${r.box[0]},${r.box[1]} ${r.box[2]}×${r.box[3]}${r.text ? ` · "${r.text}"` : ''}`);
      if (a.added && a.added.length) md.push(`- new text: ${a.added.slice(0, 8).map((x) => `"${x.slice(0, 70)}"`).join(', ')}`);
      if (a.removed && a.removed.length) md.push(`- gone: ${a.removed.slice(0, 6).map((x) => `"${x.slice(0, 50)}"`).join(', ')}`);
      const to = node(a.url, a.dialog);
      if (to !== at) { edges.push(`  ${at} -->|"${stepTitle(st).replace(/"/g, "'").slice(0, 40)}"| ${to}`); at = to; }
    }
    const mine = calls.filter((c) => c.step === st.n);
    if (mine.length) md.push(`- API: ${mine.slice(0, 8).map((c) => `${c.method} ${pathOf(c.url).slice(0, 70)}${c.op ? ' (' + c.op + ')' : ''} → ${c.status}${c.sim ? ' (simulated, not sent)' : ''}`).join('; ')}${mine.length > 8 ? ` … +${mine.length - 8}` : ''}`);
    md.push('');
  }
  if (edges.length) md.push('## Screen map', '', '```mermaid', 'flowchart TD', ...[...nodes.entries()].map(([k, id]) => `  ${id}["${k.replace(/"/g, "'").slice(0, 60)}"]`), ...edges, '```', '');
  fs.writeFileSync(path.join(dir, 'FLOW.md'), md.join('\n'));
  const sim = s.state.sim;
  if (sim && sim.log.length) { sim.save(path.join(dir, 'sim')); md.splice(4, 0, `- **Parts of this flow were simulated** (\`pilot sim\`): ${sim.summary().requests.length} request(s) were answered in the browser and never sent. Each one and its source: \`sim/SIM.md\`.`); fs.writeFileSync(path.join(dir, 'FLOW.md'), md.join('\n')); }
  return `flow    ${dir}\nsteps   ${flow.steps.length} (${flow.steps.slice(0, 6).map(stepTitle).join(' → ').slice(0, 200)}${flow.steps.length > 6 ? ' …' : ''})\napi     ${api.calls} calls → ${api.endpoints} endpoints${api.writes.length ? ` · writes: ${api.writes.slice(0, 4).join('; ')}` : ''}\nreplay  ${replay.entries} responses · pilot serve ${dir} --replay\nnext    read ${path.join(dir, 'FLOW.md')}`;
}

/** Save what changes()/changesFrom() found (its roots are still selected in the page) as one state folder. */
export async function saveState(s, { dir, name, ch, kitDir, info, notes = [] }) {
  const sd = ensureDir(path.join(dir, name)), files = ['screenshot.png'];
  fs.writeFileSync(path.join(sd, 'screenshot.png'), (await screenshot(s, {})).png);
  if (!ch.roots.length) return files;
  await s.call('useStateRoots');
  const ser = await s.callMs(120000, 'serialize', {});
  const abs = (x) => x.replace(/%%BP:(\d+)%%/g, (m, i) => (ser.urls[+i] ? ser.urls[+i].url : '')).replace(/%%BP[ISF]:\d+%%/g, '');
  ch.roots.forEach((r, i) => { const off = ser.sections[i]; if (off && off.end) { const f = i ? `appeared-${i + 1}.html` : 'appeared.html'; fs.writeFileSync(path.join(sd, f), prettyHtml(abs(ser.html.slice(off.start, off.end)))); files.push(f); } });
  const css = await s.callMs(90000, 'usedCss', 0).catch(() => null);
  if (css) { fs.writeFileSync(path.join(sd, 'styles.css'), `/* rules that apply inside what appeared (${css.kept} of ${css.total}) */\n` + css.css); files.push('styles.css'); }
  const crop = await screenshot(s, { clip: ch.roots[0].box }).catch(() => null);
  if (crop) { fs.writeFileSync(path.join(sd, 'appeared.png'), crop.png); files.push('appeared.png'); }
  fs.writeFileSync(path.join(sd, 'outline.txt'), (await s.call('outline', 0, { max: 400 }).catch(() => '')) + '\n');
  if (kitDir) { try { await captureIr(s, { dir: sd, assets: null, fullImage: null, info, component: true }); files.push('scaffold/ir.json'); } catch (e) { notes.push(`${name}: scaffold data not read (${String(e.message).split('\n')[0].slice(0, 80)})`); } }
  return files;
}

/**
 * states.json + STATES.md of a states folder. States come from three places and share the folder: `explore` (menus,
 * tabs, dialogs), `sim` (what a simulated request led to) and `variant` (loading / empty / error). A run replaces the
 * states of its own origin (replace=true) or only those with the same name, and leaves the others alone.
 */
export function writeStates(dir, { url, origin, states, notes = [], blocked = 0, replace = true }) {
  const file = path.join(dir, 'states.json'), prev = safeJson((() => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } })()) || {};
  const kept = (prev.states || []).filter((x) => !(replace && (x.origin || 'explore') === origin) && !states.some((y) => y.name === x.name));
  const all = [...kept, ...states.map((x) => ({ origin, ...x }))];
  const data = { url: prev.url || url, states: all, notes: [...new Set([...(replace ? [] : prev.notes || []), ...notes])].slice(-40), blockedWrites: (replace && origin === 'explore' ? 0 : prev.blockedWrites || 0) + blocked };
  fs.writeFileSync(file, JSON.stringify(data, null, 1));
  const by = (o) => all.filter((x) => (x.origin || 'explore') === o);
  const md = [`# UI states of ${pathOf(data.url)}`, '', `${all.length} states that the page does not show when it first loads.`,
    by('explore').length ? `- ${by('explore').length} opened by clicking controls that only reveal UI (menus, tabs, accordions, dialogs).` : '',
    by('sim').length ? `- ${by('sim').length} reached while requests were **simulated** (\`pilot sim\`): the screen after a submit, a payment, a delete. Nothing was sent; each lists the answers it rests on.` : '',
    by('variant').length ? `- ${by('variant').length} variants of the page's own data requests: still loading, empty, failed.` : '',
    data.blockedWrites ? `- A write guard was on: ${data.blockedWrites} request(s) that would have changed data were answered locally and never sent (see blocked-writes.json for their shapes).` : '', ''];
  for (const st of all) {
    const t = st.trigger || {};
    md.push(`## ${st.name}`, t.sim || t.variant ? `- shown after: ${t.name}` : `- trigger: ${t.role} "${t.name}" (\`${t.selector}\`)${t.popup ? ` · opens a ${t.popup}` : ''}`,
      t.selector && (t.sim || t.variant) ? `- control: ${t.role} \`${t.selector}\`` : '', st.url ? `- the address changes to ${pathOf(st.url)}` : '', st.dialog ? `- dialog: "${st.dialog}"` : '',
      ...(t.sim || []).map((e) => `- simulated: \`${e.request}\` ${e.action}${e.status ? ' → ' + e.status : ''} · ${e.source}${e.missing && e.missing.length ? ` · the page looked for ${e.missing.map((x) => '`' + x + '`').join(', ')} and did not find it` : ''}`),
      t.variant ? `- how: ${t.variant.how}` : '',
      ...(st.appeared || []).slice(0, 2).map((r) => `- appeared: ${r.tag}${r.role ? '[' + r.role + ']' : ''} ${r.box[2]}×${r.box[3]} at ${r.box[0]},${r.box[1]} (${r.position}) · ${r.nodes} elements`), (st.added || []).length ? `- new text: ${st.added.slice(0, 8).map((x) => `"${x.slice(0, 60)}"`).join(', ')}` : '',
      (st.removed || []).length && (t.sim || t.variant) ? `- gone: ${st.removed.slice(0, 6).map((x) => `"${x.slice(0, 50)}"`).join(', ')}` : '', `- files: ${(st.files || []).map((f) => `\`${st.name}/${f}\``).join(', ')}`, '');
  }
  if (data.notes.length) md.push('## Notes', ...data.notes.map((n) => '- ' + n));
  fs.writeFileSync(path.join(dir, 'STATES.md'), md.filter((l) => l !== '').join('\n').replace(/\n## /g, '\n\n## ') + '\n');
  return data;
}

async function explore(ctx) {
  const t = await ctx.target(), s = t.session, max = Number(ctx.flags.max) || 14;
  const info = await s.call('info'), startUrl = info.url;
  const kitDir = ctx.args[0] ? path.resolve(ctx.cwd, ctx.args[0]) : null;
  const dir = ensureDir(kitDir && fs.existsSync(path.join(kitDir, 'kit.json')) ? path.join(kitDir, 'states') : path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? ctx.flags.out : path.join('clones', `${slugify(hostOf(startUrl), 40)}-states-${stamp()}`)));
  const sim = s.state.sim || null, writes = !!ctx.flags.writes;
  if (writes && !sim) throw new Error('`pilot explore --writes` clicks the buttons that submit, save, pay and delete. That is only safe while requests are simulated for this tab: run `pilot sim on` first.');
  s.holds++;
  // while `pilot sim` is on it already answers every write for this tab; a second guard would fight it
  const stop = await keepAwake(s), guard = ctx.flags['no-guard'] || sim ? null : await new Guard(s).start(), states = [], notes = [], names = new Set();
  try {
    const toggles = await s.call('toggles', max * 3, { writes });
    ctx.log(writes ? `${toggles.length} controls that submit, save or delete; requests are simulated, nothing is sent` : `${toggles.length} safe-looking controls found; ${sim ? 'requests are simulated (nothing can change server data)' : `write guard ${guard ? 'ON (nothing can change server data)' : 'OFF'}`}`);
    for (const tg of toggles) {
      if (states.length >= max) break;
      try {
        await s.call('markVisible');
        const mark = sim ? sim.log.length : 0;
        const p = await s.call('point', tg.ref, { sel: tg.sel, text: tg.name });
        await clickAt(s, p.x, p.y);
        await sleep(250); await settle(s, { quiet: 400, max: 4000, dom: true });
        const ch = await s.call('changes');
        if (sim) { await sleep(400); await sim._beat().catch(() => {}); sim.cursor = sim.log.length; }
        const held = sim ? sim.log.slice(mark).filter((e) => e.action !== 'refused by the server').map((e) => ({ n: e.n, request: `${e.method} ${e.path}`, action: e.action, status: e.status, source: e.source, grade: e.grade, missing: Object.entries(e.reads).filter(([, k]) => k === 'missing').map(([x]) => x).slice(0, 12) })) : [];
        if (ch.fresh || (ch.navigated && !writes)) { notes.push(`${tg.role} "${tg.name}" ${ch.fresh && writes ? 'loads a new page' : 'navigates to'} ${pathOf(ch.url)}${writes ? ': capture that screen on its own (`pilot clone`, or `pilot site add SITE --current` while it is showing)' : ''}`); await navigate(s, startUrl); continue; }
        if (!ch.count && !ch.added.length) { if (writes && held.length) { notes.push(`${tg.role} "${tg.name}": ${held.map((h) => h.request).join(', ')} was answered here, but nothing visible changed`); await navigate(s, startUrl); } continue; }
        let name = writes ? `sim-${slugify(tg.name, 40)}` : `${pad(states.length + 1)}-${slugify(tg.role + ' ' + tg.name, 40)}`;
        for (let i = 2; names.has(name); i++) name = name.replace(/(-\d+)?$/, '-' + i);
        names.add(name);
        ctx.log(`  ${name}: ${ch.roots[0] ? `${ch.roots[0].tag} ${ch.roots[0].box[2]}×${ch.roots[0].box[3]}` : ch.added.length + ' new text lines'}${held.length ? `  (${held.length} request${held.length === 1 ? '' : 's'} simulated)` : ''}`);
        const files = await saveState(s, { dir, name, ch, kitDir, info, notes });
        states.push({ name, url: ch.navigated ? ch.url : undefined, trigger: { role: tg.role, name: writes && held.length ? `${tg.role} "${tg.name}" → ${held.filter((h) => /answered here/.test(h.action)).map((h) => h.request).join(', ') || 'no request'}` : tg.name, selector: tg.sel, box: tg.box, popup: tg.popup, sim: writes ? held : undefined }, dialog: ch.dialog, appeared: ch.roots.map(({ i, ...r }) => r), added: ch.added, removed: ch.removed, files });
        if (writes) { await navigate(s, startUrl); continue; }   // after a simulated write the page believes things that are not true: start over
        // put the page back the way it was (overlays block everything else)
        const overlay = ch.roots.some((r) => r.position === 'fixed' || r.position === 'absolute') || ch.dialog;
        if (overlay) {
          await pressKey(s, 'Escape'); await sleep(300);
          let still = (await s.call('changes')).count;
          if (still) { const p2 = await s.call('point', tg.ref, { sel: tg.sel, text: tg.name }).catch(() => null); if (p2) { await clickAt(s, p2.x, p2.y); await sleep(350); still = (await s.call('changes')).count; } }
          if (still) { await navigate(s, startUrl); }
        }
      } catch (e) { notes.push(`${tg.role} "${tg.name}": ${String(e.message).split('\n')[0].slice(0, 100)}`); }
    }
  } finally {
    const blocked = guard ? await guard.stop().catch(() => []) : [];
    if (blocked.length) fs.writeFileSync(path.join(dir, 'blocked-writes.json'), JSON.stringify(blocked, null, 1));
    await stop().catch(() => {}); s.holds = Math.max(0, s.holds - 1);
    writeStates(dir, { url: startUrl, origin: writes ? 'sim' : 'explore', states, notes, blocked: blocked.length, replace: !writes });
  }
  return `states  ${dir}\nfound   ${states.length}: ${states.map((x) => x.name.replace(/^\d+-/, '')).join(', ').slice(0, 300) || 'none'}\n${notes.slice(0, 5).map((n) => 'note    ' + n).join('\n')}${notes.length ? '\n' : ''}next    read ${path.join(dir, 'STATES.md')}`;
}

const SKIP_URL = /log-?out|sign-?out|delete|remove|unsubscribe|destroy|deactivate|\/api\/|\.(pdf|zip|png|jpe?g|gif|svg|csv|xml|json|mp4|dmg|exe|ics)(\?|$)|[?&](action|do|delete|remove)=/i;

async function crawl(ctx) {
  const t = await ctx.target(), info = await t.session.call('info');
  const max = Number(ctx.flags.max) || 8, depthMax = Number(ctx.flags.depth) || 2, samples = Number(ctx.flags.samples) || 2;
  const origin = new URL(info.url).origin, norm = (u) => { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); };
  const out = path.resolve(ctx.cwd, ctx.flags.out && ctx.flags.out !== true ? ctx.flags.out : path.join('clones', `${slugify(hostOf(info.url), 40)}-site-${stamp()}`));
  ensureDir(path.join(out, 'pages'));
  const queue = [{ url: info.url.split('#')[0], depth: 0, from: null, text: '(start)' }], seen = new Set([norm(info.url)]), perDir = new Map(), pages = [], skipped = [], slugs = new Set();
  const tab = await t.browser.createTab('about:blank', { active: false }), s = ctx.bridge.session(t.browser, tab.id);
  s.holds++;
  let guard = null;
  try {
    await s.enable('Page');
    await s.send('Emulation.setDeviceMetricsOverride', { width: info.vw, height: info.vh, deviceScaleFactor: 0, mobile: false });
    guard = await new Guard(s).start();
    while (queue.length && pages.length < max) {
      const item = queue.shift();
      ctx.log(`[${pages.length + 1}/${max}] ${item.url}`);
      try { await navigate(s, item.url); } catch (e) { skipped.push({ url: item.url, reason: e.message.slice(0, 80) }); continue; }
      const here = await s.call('info');
      if (new URL(here.url).origin !== origin) { skipped.push({ url: item.url, reason: 'redirects off-site to ' + new URL(here.url).origin }); continue; }
      if (here.status >= 400) { skipped.push({ url: item.url, reason: 'the server answers HTTP ' + here.status }); continue; }
      if (pages.some((p) => norm(p.url) === norm(here.url))) continue;
      const pu = new URL(here.url);
      let slug = slugify(pu.pathname === '/' ? 'home' : pu.pathname, 50) + (pu.search ? '-' + sha(pu.search, 5) : '');
      while (slugs.has(slug)) slug += '-2';
      slugs.add(slug);
      let r;
      try { r = await capture({ ...ctx, log: () => {} }, { browser: t.browser, tab, session: s }, { out: path.join(out, 'pages', slug), noCheck: true, lite: pages.length > 0 && !ctx.flags.deep }); }
      catch (e) { skipped.push({ url: item.url, reason: 'capture failed: ' + e.message.slice(0, 80) }); continue; }
      pages.push({ url: here.url, slug, title: r.kit.title || '', depth: item.depth, from: item.from, linkText: item.text, sections: r.kit.sections.length, links: r.links.map((l) => l.url) });
      if (item.depth >= depthMax) continue;
      const rank = { nav: 0, body: 1, footer: 2 };
      for (const l of r.links.filter((x) => x.visible).sort((a, b) => rank[a.where] - rank[b.where])) {
        const k = norm(l.url);
        if (seen.has(k)) continue;
        if (SKIP_URL.test(l.url)) { skipped.push({ url: l.url, reason: 'looks like an action or a file' }); seen.add(k); continue; }
        const segs = new URL(l.url).pathname.split('/').filter(Boolean);
        if (segs.length > 1) { const d = pathTemplate('/' + segs.slice(0, -1).join('/')) + '/*'; const c = perDir.get(d) || 0; if (c >= samples) { seen.add(k); skipped.push({ url: l.url, reason: `same template as ${samples} captured pages (${d})` }); continue; } perDir.set(d, c + 1); }
        seen.add(k); queue.push({ url: l.url, depth: item.depth + 1, from: here.url, text: l.text });
      }
    }
  } finally {
    if (guard) await guard.stop().catch(() => {});
    s.holds = Math.max(0, s.holds - 1);
    await ctx.bridge.release(s).catch(() => {}); await t.browser.closeTab(tab.id).catch(() => {});
  }
  // make links between captured pages work offline
  const bySlug = new Map(pages.map((p) => [norm(p.url), p.slug]));
  for (const p of pages) {
    const f = path.join(out, 'pages', p.slug, 'mirror', 'index.html');
    let html = fs.readFileSync(f, 'utf8'), n = 0;
    html = html.replace(/(<a\b[^>]*?\shref=")([^"]+)(")/g, (m, a, href, z) => {
      let u; try { u = new URL(href.replace(/&amp;/g, '&')); } catch { return m; }
      const hash = u.hash, slug = bySlug.get(norm(u.href));
      if (!slug) return m;
      n++; return `${a}../../${slug}/mirror/index.html${hash}${z}`;
    });
    fs.writeFileSync(f, html); p.localLinks = n;
  }
  const first = pages[0];
  if (first) fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=pages/${first.slug}/mirror/index.html"><a href="pages/${first.slug}/mirror/index.html">Open the cloned site</a>\n`);
  fs.copyFileSync(path.join(ROOT, 'src/kit-server.mjs'), path.join(out, 'serve.mjs'));
  fs.writeFileSync(path.join(out, 'kit.json'), JSON.stringify({ version: 1, site: true, url: info.url, captured: new Date().toISOString(), viewport: { vw: info.vw, vh: info.vh, dpr: info.dpr }, pages: pages.map(({ links, ...p }) => p) }, null, 1));
  fs.writeFileSync(path.join(out, 'sitemap.json'), JSON.stringify({ origin, pages, skipped, notVisited: queue.map((q) => q.url) }, null, 1));
  const id = new Map(pages.map((p, i) => [norm(p.url), 'p' + i]));
  const edges = new Set();
  for (const p of pages) for (const l of p.links) { const to = id.get(norm(l)); if (to && to !== id.get(norm(p.url))) edges.add(`  ${id.get(norm(p.url))} --> ${to}`); }
  const md = [`# Site clone: ${origin}`, '', `${pages.length} pages captured (depth ≤ ${depthMax}). Open \`index.html\` or run \`node serve.mjs\`; links between captured pages work offline.`,
    'Each page folder is a full clone kit (see its BRIEF.md). The first page has the complete analysis; the others carry mirror, sections, design tokens and layout.', '',
    '| page | title | sections | kit |', '|---|---|---|---|', ...pages.map((p) => `| ${pathOf(p.url)} | ${(p.title || '').replace(/\|/g, '/').slice(0, 50)} | ${p.sections} | \`pages/${p.slug}/\` |`), '',
    '## How the pages link to each other', '', '```mermaid', 'flowchart LR', ...pages.map((p) => `  ${id.get(norm(p.url))}["${pathOf(p.url).replace(/"/g, "'").slice(0, 40)}"]`), ...[...edges].slice(0, 80), '```', ''];
  if (queue.length) md.push('## Found but not visited (raise --max / --depth)', '', ...queue.slice(0, 40).map((q) => `- ${pathOf(q.url)}${q.text ? `  ("${q.text}")` : ''}`), '');
  if (skipped.length) md.push('## Skipped on purpose', '', ...skipped.slice(0, 40).map((x) => `- ${pathOf(x.url)}: ${x.reason}`), '');
  fs.writeFileSync(path.join(out, 'SITE.md'), md.join('\n'));
  return `site    ${out}\npages   ${pages.length}: ${pages.map((p) => pathOf(p.url)).join('  ').slice(0, 300)}\n${queue.length ? `more    ${queue.length} further links found (use --max / --depth)\n` : ''}next    read ${path.join(out, 'SITE.md')} · pilot serve ${out}`;
}

export const commands = {
  async record(ctx) {
    const a = ctx.args[0] || 'status';
    if (a === 'start') return recordStart(ctx);
    if (a === 'stop') return recordStop(ctx);
    const t = await ctx.target(), f = t.session.state.flow;
    return f ? `recording → ${f.dir}\n${f.steps.length} steps so far: ${f.steps.slice(-5).map(stepTitle).join(' → ')}` : 'not recording. Usage: pilot record start | stop';
  },
  explore, crawl,
};
