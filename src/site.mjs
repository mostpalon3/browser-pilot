// `pilot site`: capture every route of a site (one clone kit per route template, read-only, in a background tab),
// then `pilot site verify` checks a scaffold/rebuild of all of them and writes the coverage ledger.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { capture, startKitServer, keepAwake } from './clone.mjs';
import { navigate } from './control.mjs';
import { Recorder, Guard, pathTemplate } from './net.mjs';
import { commands as flowCommands } from './flow.mjs';
import { commands as verifyCommands } from './verify.mjs';
import { outputBase, resolveProject, profile, mapKit, accountValues } from './target.mjs';
import { ROOT, ensureDir, slugify, safeJson, sleep } from './util.mjs';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 13);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const hostOf = (u) => new URL(u).hostname.replace(/^www\./, '');
const pathOf = (u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
const pct = (v) => (v == null ? '-' : (v * 100).toFixed(v > 0.9995 ? 2 : 1) + '%');
const SKIP_URL = /log-?out|sign-?out|delete|remove|unsubscribe|destroy|deactivate|\/api\/|\.(pdf|zip|gz|tgz|tar|bz2|7z|rar|png|jpe?g|gif|webp|avif|ico|svg|csv|xml|json|txt|mp3|mp4|webm|mov|dmg|exe|apk|ics|rss|atom|docx?|xlsx?|pptx?)(\?|$)|[?&](action|do|delete|remove)=/i;
const RANK = { start: 0, added: 0, retry: 1, nav: 1, router: 2, body: 3, footer: 4, sitemap: 5, bundle: 6 };
// Errors that mean "the connection is down", not "this page is broken": the crawl waits for these instead of skipping.
const NET_ERR = /net::ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|NETWORK_ACCESS_DENIED|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_UNREACHABLE|CONNECTION_\w+|TIMED_OUT|PROXY_\w+|TUNNEL_\w+|DNS_\w+)/;
const NET_WAITS = (process.env.BROWSER_PILOT_NET_WAITS || '5,10,20,30,30').split(',').map(Number).filter((n) => n >= 0);   // seconds between attempts while the connection is down
const LOW = 0.98;                          // a scaffold score under this needs a look before code is generated from it
const errOf = (e, url) => String((e && e.message) || e).split('\n')[0].replace('Could not open ' + url + ': ', '').replace(/^Could not open \S+:? ?/, '').slice(0, 140) || 'could not be opened';
const KIND_TEXT = { network: 'connection failed', error: 'could not be opened', capture: 'capture failed', offsite: 'redirect off-site (sign-in?)', http: 'HTTP error', action: 'actions or files', filtered: 'filtered out' };
/** Why a URL was left out. Captures written before skips carried a kind are read by their wording. */
const kindOf = (x) => x.kind || (/^Could not open|net::ERR_/.test(x.reason) ? 'network' : /^redirects off-site/.test(x.reason) ? 'offsite' : /^the server answers/.test(x.reason) ? 'http' : /^capture failed/.test(x.reason) ? 'capture' : /filtered/.test(x.reason) ? 'filtered' : 'action');
const RETRYABLE = new Set(['network', 'error', 'capture']);
async function online(origin) {
  try { const c = new AbortController(), t = setTimeout(() => c.abort(), 6000); try { await fetch(origin + '/', { method: 'HEAD', redirect: 'manual', signal: c.signal }); return true; } finally { clearTimeout(t); } }
  catch { return false; }
}

/**
 * Which URLs are the same page with different data. Ids in a path are obvious (/users/123 → /users/:id). For named
 * pages the layout decides: once two captured pages in one folder turn out to be built the same way, the folder is a
 * collection (/blog/a, /blog/b → /blog/:slug) and its other pages are not captured again.
 */
class Templates {
  constructor() { this.collection = new Set(); this.patterns = []; }
  /** Remember a template that two captured pages confirmed (same layout, one segment apart). */
  learn(template) { const segs = template.split('/').filter(Boolean); if (segs.some((x) => x.startsWith(':')) && !this.patterns.some((p) => p.join('/') === segs.join('/'))) this.patterns.push(segs); }
  static parts(url) { return pathTemplate(new URL(url).pathname.replace(/\/+$/, '') || '/').split('/').filter(Boolean); }
  static parent(template) { const segs = template.split('/').filter(Boolean); return segs.length < 2 ? null : '/' + segs.slice(0, -1).join('/'); }
  of(url) {
    const segs = Templates.parts(url), full = '/' + segs.join('/'), parent = Templates.parent(full);
    for (const p of this.patterns) if (p.length === segs.length && p.every((x, i) => x === segs[i] || x.startsWith(':'))) return '/' + p.join('/');
    return parent && !segs[segs.length - 1].startsWith(':') && this.collection.has(parent) ? parent + '/:slug' : full;
  }
}
/** The skeleton of a captured page: every distinct tag path down to a fixed depth. Two pages of one template share it. */
function skeleton(kitDir, depth = 8) {
  const ir = safeJson(read(path.join(kitDir, 'scaffold', 'ir.json'))), set = new Set();
  if (!ir || !ir.tree) return null;
  (function walk(n, p, d) { if (typeof n === 'string' || d > depth) return; const q = p + '>' + n.t + (n.d && n.d[''] && n.d[''].display ? '.' + n.d[''].display : ''); set.add(q); for (const c of n.c || []) walk(c, q, d + 1); })(ir.tree, '', 0);
  return set;
}
/**
 * A captured route that is the same page as `template` with one path segment different (/packages/a/p and
 * /packages/b/p, or /tests/x/p next to /tests/:id/p), judged by `same(route)`. Returns the route and the merged template.
 */
function sibling(template, routes, same) {
  const a = template.split('/').filter(Boolean);
  if (a.length < 2) return null;
  for (const x of routes) {
    const b = x.template.split('/').filter(Boolean);
    if (b.length !== a.length) continue;
    const diff = a.map((v, i) => (v === b[i] ? -1 : i)).filter((i) => i >= 0);
    if (diff.length !== 1) continue;
    const i = diff[0], pa = a[i].startsWith(':'), pb = b[i].startsWith(':');
    if ((pa && pb) || !same(x)) continue;
    let name = pa ? a[i] : pb ? b[i] : ':slug';
    for (let k = 2; !pa && !pb && a.includes(name); k++) name = ':slug' + k;
    const m = a.slice(); m[i] = name;
    return { route: x, template: '/' + m.join('/'), last: i === a.length - 1 };
  }
  return null;
}
const alike = (a, b) => { if (!a || !b || !a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); };

function reach(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 4000 }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve(0)); req.on('timeout', () => { req.destroy(); resolve(0); });
  });
}

async function siteCapture(ctx, { addTo = null, urls = [] } = {}) {
  const f = ctx.flags, t = await ctx.target(), info = await t.session.call('info');
  const prev = addTo ? safeJson(read(path.join(addTo, 'site.json'))) : null;
  if (addTo && !prev) throw new Error(`Not a site capture (no site.json): ${addTo}`);
  const first = urls[0] || (prev ? prev.url : info.url);
  if (!/^https?:/.test(first)) throw new Error(`Only http(s) sites can be captured (this tab is ${first.slice(0, 60)})`);
  const origin = prev ? prev.origin : new URL(first).origin;
  const max = Number(f.max) || 30, depthMax = f.depth && f.depth !== true ? Number(f.depth) : 4, samples = Number(f.samples) || 1;
  const include = f.include && f.include !== true ? new RegExp(f.include) : null, exclude = f.exclude && f.exclude !== true ? new RegExp(f.exclude) : null;
  const out = addTo || path.resolve(ctx.cwd, f.out && f.out !== true ? f.out : path.join(outputBase(ctx.cwd).dir.replace(/clones$/, 'sites'), `${slugify(hostOf(first), 40)}-${stamp()}`));
  ensureDir(path.join(out, 'routes'));
  const vw = prev ? prev.viewport.vw : info.vw, vh = prev ? prev.viewport.vh : info.vh;
  const norm = (u) => { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); };
  const tpl = new Templates(), skeletons = new Map();
  for (const r of prev ? prev.routes : []) { if (/\/:slug$/.test(r.template)) tpl.collection.add(Templates.parent(r.template)); if (r.merged) tpl.learn(r.template); }
  const routes = prev ? prev.routes : [], redirects = prev ? prev.redirects || [] : [];
  let skipped = prev ? prev.skipped || [] : [];
  const retry = [];
  if (addTo && f.retry) {   // what an earlier run could not open or did not get to
    for (const x of skipped) if (RETRYABLE.has(kindOf(x))) retry.push(x.url);
    for (const n of prev.notVisited || []) retry.push(n.url);
    skipped = skipped.filter((x) => !RETRYABLE.has(kindOf(x)));
  }
  const skip = (url, kind, reason, error) => skipped.push({ url, kind, reason, ...(error ? { error } : {}) });
  const offPath = new Set(), offTpl = new Map();
  for (const x of skipped) if (kindOf(x) === 'offsite') { try { offPath.add(new URL(x.url).pathname.replace(/\/+$/, '') || '/'); } catch {} }
  const seen = new Set(routes.flatMap((r) => [norm(r.url), ...(r.samples || []).map(norm)])), slugs = new Set(routes.map((r) => r.slug));
  const queue = [];
  const offer = (url, where, depth, from, text) => {
    let u; try { u = new URL(url, origin); } catch { return; }
    if (u.origin !== origin || !/^https?:$/.test(u.protocol)) return;
    u.hash = '';
    const k = norm(u.href);
    if (seen.has(k)) return;
    seen.add(k);
    if (SKIP_URL.test(u.href) && where !== 'added') { skip(u.href, 'action', 'looks like an action or a file'); return; }
    if ((include && !include.test(u.pathname)) || (exclude && exclude.test(u.pathname))) { skip(u.href, 'filtered', 'filtered by --include/--exclude'); return; }
    queue.push({ url: u.href, where, depth, from, text: text || '' });
  };
  if (addTo) { for (const u of urls) offer(u, 'added', 0, null, '(added)'); for (const u of retry) offer(u, 'retry', 1, null, '(retry)'); }
  else { offer(first, 'start', 0, null, '(start)'); for (const u of urls.slice(1)) offer(u, 'added', 0, null, '(added)'); }
  if (!queue.length) return `Nothing to capture: ${f.retry ? 'nothing failed or was left over in that site capture.' : urls.length ? 'those URLs are already in the site capture.' : 'no start URL.'}`;
  const cancelled = () => !!(ctx.cancelled && ctx.cancelled());
  const nap = async (ms) => { for (let i = 0; i < ms && !cancelled(); i += 250) await sleep(250); };

  const tab = await t.browser.createTab('about:blank', { active: false }), s = ctx.bridge.session(t.browser, tab.id);
  s.holds++;
  let guard = null, stopAwake = null, done = 0, stop = null, netRun = 0, waited = 0;
  const t0 = Date.now();
  try {
    await s.enable('Page');
    await s.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 0, mobile: false });
    stopAwake = await keepAwake(s, { screencast: false });
    guard = await new Guard(s).start();
    while (queue.length && done < max) {
      if (cancelled()) { stop = { why: 'cancelled' }; break; }
      queue.sort((a, b) => RANK[a.where] - RANK[b.where] || a.depth - b.depth);
      const item = queue.shift(), want = tpl.of(item.url), itemPath = new URL(item.url).pathname.replace(/\/+$/, '') || '/';
      // the same page with another query string, or a third page of a kind that has redirected off-site twice: do not load it again
      if (item.where !== 'added' && (offPath.has(itemPath) || (offTpl.get(want) || 0) >= 2)) { skip(item.url, 'offsite', 'same route as one that redirects off-site'); continue; }
      const hit = routes.find((r) => r.template === want);
      if (hit && item.where !== 'added') {
        hit.samples = hit.samples || [];
        if (hit.samples.length + 1 >= samples) {
          if (hit.samples.length < 12 && !hit.samples.includes(item.url)) hit.more = (hit.more || 0) + 1;
          // the other addresses of this template: a generated page answers these (and only these) until it has data
          hit.siblings = hit.siblings || [];
          if (hit.siblings.length < 400 && item.url !== hit.url && !hit.siblings.includes(item.url)) hit.siblings.push(item.url);
          continue;
        }
      }
      ctx.log(`[${done + 1}/${Math.min(max, done + queue.length + 1)}] ${pathOf(item.url)}${want !== new URL(item.url).pathname.replace(/\/+$/, '') && want !== '/' ? `   (${want})` : ''}`);
      const rec = await new Recorder(s, { bodies: 'all' }).start();
      try {
        await s.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
        let navErr = null;
        for (let attempt = 0; ; attempt++) {
          try { await navigate(s, item.url); navErr = null; break; }
          catch (e) {
            navErr = errOf(e, item.url);
            if (!NET_ERR.test(navErr) || cancelled()) break;
            if (await online(origin)) { if (attempt >= 1) break; await nap(1500); continue; }   // the site answers from here: one more try, then it is this page
            if (waited >= NET_WAITS.length) { stop = { why: 'network', error: navErr }; break; }
            ctx.log(`      ${navErr}: the connection looks down, trying again in ${NET_WAITS[waited]}s`);
            await nap(NET_WAITS[waited++] * 1000);
          }
        }
        if (navErr) {
          const net = NET_ERR.test(navErr);
          if (net && !stop && ++netRun >= 5) stop = { why: 'network', error: navErr };   // five pages in a row: not the pages
          if (stop) { queue.unshift(item); break; }
          if (cancelled()) { queue.unshift(item); stop = { why: 'cancelled' }; break; }
          skip(item.url, net ? 'network' : 'error', 'could not be opened', navErr);
          ctx.log('      not captured: ' + navErr);
          continue;
        }
        netRun = 0; waited = 0;
        const here = await s.call('info');
        if (new URL(here.url).origin !== origin) {
          const to = new URL(here.url).origin;
          skip(item.url, 'offsite', 'redirects off-site to ' + to); redirects.push({ from: pathOf(item.url), to: here.url });
          offPath.add(itemPath); offTpl.set(want, (offTpl.get(want) || 0) + 1);
          ctx.log(`      not captured: redirects to ${to} (a sign-in page? sign in there, or use the flow-sim skill)`);
          continue;
        }
        if (here.status >= 400) { skip(item.url, 'http', 'the server answers HTTP ' + here.status); ctx.log('      not captured: HTTP ' + here.status); continue; }
        let template = want;
        if (norm(here.url) !== norm(item.url)) {
          redirects.push({ from: pathOf(item.url), to: pathOf(here.url) });
          template = tpl.of(here.url);
          const dup = routes.find((r) => r.template === template);
          if (dup) { ctx.log(`      redirects to ${pathOf(here.url)}, already captured`); continue; }
          seen.add(norm(here.url));
        }
        const existing = routes.find((r) => r.template === template);
        let slug = slugify(template === '/' ? 'home' : template.replace(/:/g, ''), 50) || 'page';
        if (existing) slug = existing.slug + '~' + ((existing.samples || []).length + 2);
        while (slugs.has(slug)) slug += '-2';
        slugs.add(slug);
        const kitDir = path.join(out, 'routes', slug);
        let r;
        try { r = await capture({ ...ctx, log: () => {} }, { browser: t.browser, tab, session: s }, { out: kitDir, recorder: rec, noCode: routes.length > 0 && !f.deep, responsive: !f['no-responsive'], fixedViewport: true, sourceStack: !!f['source-stack'], into: f.into && f.into !== true ? f.into : undefined }); }
        catch (e) { if (cancelled()) { slugs.delete(slug); queue.unshift(item); stop = { why: 'cancelled' }; break; } const why = String(e.message).split('\n')[0].slice(0, 160); skip(item.url, 'capture', 'capture failed', why); ctx.log('      not captured: ' + why); slugs.delete(slug); continue; }
        done++;
        const k = r.kit;
        ctx.log(`      mirror ${k.fidelity ? pct(k.fidelity.strict) : 'n/a'} · scaffold ${k.scaffold && k.scaffold.fidelity != null ? pct(k.scaffold.fidelity) : 'n/a'} · ${k.scaffold ? k.scaffold.nodes : '?'} elements · ${k.sections.length} sections${k.api ? ` · ${k.api.endpoints} endpoints` : ''}`);
        let states = 0;
        if (f.states) {
          try {
            await flowCommands.explore({ ...ctx, log: () => {}, args: [kitDir], flags: { max: f['max-states'] && f['max-states'] !== true ? f['max-states'] : 10, 'no-guard': true, scaffold: true }, target: async () => ({ browser: t.browser, tab, session: s }) });
            states = ((safeJson(read(path.join(kitDir, 'states', 'states.json'))) || {}).states || []).length;
            if (states) ctx.log(`      ${states} hidden state${states === 1 ? '' : 's'} (menus, tabs, dialogs)`);
          } catch (e) { ctx.log('      states: ' + String(e.message).split('\n')[0].slice(0, 100)); }
        }
        const parent = Templates.parent(template), sk = skeleton(kitDir);
        skeletons.set(slug, sk);
        const sib = !existing && parent ? sibling(template, routes, (x) => alike(sk || skeleton(kitDir), skeletons.get(x.slug) || skeleton(path.join(out, x.kit))) >= 0.9) : null;
        const twin = sib && sib.route;
        if (twin) {   // same layout as a captured page one path segment away: one route template, this one is a second sample
          ctx.log(`      same layout as ${twin.template}: one route template (${sib.template})`);
          if (sib.last) tpl.collection.add(parent);
          tpl.learn(sib.template);
          if (twin.template !== sib.template) { twin.literal = twin.literal || twin.template; twin.template = sib.template; }
          twin.merged = true;
          twin.samples = [...(twin.samples || []), here.url]; twin.sampleKits = [...(twin.sampleKits || []), 'routes/' + slug];
        } else if (existing) { existing.samples = existing.samples || []; existing.samples.push(here.url); existing.sampleKits = [...(existing.sampleKits || []), 'routes/' + slug]; }
        else routes.push({ template, url: here.url, slug, kit: 'routes/' + slug, title: k.title || '', depth: item.depth, from: item.from ? pathOf(item.from) : null, linkText: item.text, found: item.where, sections: k.sections.length,
          mirror: k.fidelity ? k.fidelity.strict : null, scaffold: k.scaffold ? k.scaffold.fidelity : null, nodes: k.scaffold ? k.scaffold.nodes : null, endpoints: k.api ? k.api.endpoints : 0, states, links: r.links.map((l) => pathOf(l.url)) });
        if (item.depth < depthMax) for (const l of r.links) offer(l.url, l.visible ? l.where : 'footer', item.depth + 1, here.url, l.text);
        if (routes.length === 1 && !addTo) {   // other places a site lists its pages
          for (const rt of safeJson(read(path.join(kitDir, 'structure', 'routes.json')), []) || []) { const p2 = typeof rt === 'string' ? rt : rt && (rt.path || rt.pattern); if (p2 && /^\/[\w\-./]*$/.test(p2)) offer(p2, 'router', 1, here.url, '(declared by the router)'); }
          try {
            const xml = await s.eval(`fetch('/sitemap.xml',{credentials:'omit'}).then(r=>r.ok?r.text():'').catch(()=>'')`, { ms: 8000 });
            for (const m of String(xml || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) { if (queue.length > 400) break; if (!/\.xml(\.gz)?(\?|$)/.test(m[1])) offer(m[1].replace(/&amp;/g, '&'), 'sitemap', 2, null, '(sitemap.xml)'); }
          } catch {}
        }
      } finally { await rec.stop().catch(() => {}); }
    }
  } finally {
    if (guard) await guard.stop().catch(() => {});
    if (stopAwake) await stopAwake().catch(() => {});
    s.holds = Math.max(0, s.holds - 1);
    await ctx.bridge.release(s).catch(() => {}); await t.browser.closeTab(tab.id).catch(() => {});
  }
  // links between the mirrors work offline
  const bySlug = routes.map((r) => ({ re: tplRegex(r.template), slug: r.slug }));
  for (const r of routes) {
    const file = path.join(out, r.kit, 'mirror', 'index.html');
    if (!fs.existsSync(file)) continue;
    const html = read(file).replace(/(<a\b[^>]*?\shref=")([^"]+)(")/g, (m, a, href, z) => {
      let u; try { u = new URL(href.replace(/&amp;/g, '&')); } catch { return m; }
      if (u.origin !== origin) return m;
      const to = bySlug.find((x) => x.re.test(u.pathname.replace(/\/+$/, '') || '/'));
      return to ? `${a}../../${to.slug}/mirror/index.html${u.hash}${z}` : m;
    });
    fs.writeFileSync(file, html);
  }
  const notVisited = queue.map((q) => ({ url: q.url, template: tpl.of(q.url), found: q.where, text: q.text }));
  const site = { version: 1, site: true, url: prev ? prev.url : first, origin, captured: new Date().toISOString(), viewport: { vw, vh }, routes, skipped: skipped.slice(0, 3000), redirects: redirects.slice(0, 100), notVisited: notVisited.slice(0, 3000) };
  if (stop) site.stopped = { ...stop, at: site.captured, left: notVisited.length };
  fs.writeFileSync(path.join(out, 'site.json'), JSON.stringify(site, null, 1));
  fs.writeFileSync(path.join(out, 'kit.json'), JSON.stringify({ version: 1, site: true, url: site.url, captured: site.captured, viewport: site.viewport, pages: routes.map((r) => ({ url: r.url, slug: r.slug, title: r.title })) }, null, 1));
  fs.copyFileSync(path.join(ROOT, 'src/kit-server.mjs'), path.join(out, 'serve.mjs'));
  writeSiteMd(out, site);
  const pending = new Set(notVisited.map((n) => n.template).filter((x) => !routes.some((r) => r.template === x)));
  const sitePath = path.relative(ctx.cwd, out) || '.', L = [];
  if (stop && stop.why === 'network') L.push(`WARNING  the connection failed (${stop.error}) and did not come back in ${NET_WAITS.reduce((a, b) => a + b, 0)}s of retries: stopped early with ${notVisited.length} URL${notVisited.length === 1 ? '' : 's'} not tried.`,
    `         What was captured is complete. When the connection is back:  pilot site add ${sitePath} --retry`);
  if (stop && stop.why === 'cancelled') L.push(`STOPPED  the command was cancelled after ${done} page${done === 1 ? '' : 's'}; ${notVisited.length} URL${notVisited.length === 1 ? '' : 's'} not tried. Continue:  pilot site add ${sitePath} --retry`);
  L.push(`site     ${out}`, `routes   ${routes.length} captured in ${Math.round((Date.now() - t0) / 1000)}s${addTo ? ` (${done} new)` : done > routes.length ? ` (${done} pages: some are second samples of one route)` : ''}`);
  for (const r of routes.slice(0, 40)) L.push(`  ${r.template.padEnd(28)} mirror ${pct(r.mirror).padEnd(7)} scaffold ${pct(r.scaffold).padEnd(7)} ${String(r.nodes || '?').padStart(5)} elements${r.endpoints ? ` · ${r.endpoints} endpoints` : ''}${r.states ? ` · ${r.states} states` : ''}${r.more ? ` · +${r.more} more pages of this kind` : ''}`);
  if (pending.size) L.push(`more     ${pending.size} further route${pending.size === 1 ? '' : 's'} found but not captured (${stop ? 'the run stopped early' : 'limit --max ' + max}): ${[...pending].slice(0, 8).join('  ')}${pending.size > 8 ? ' …' : ''}`);
  const low = routes.filter((r) => r.scaffold != null && r.scaffold < LOW);
  for (const r of low.slice(0, 8)) L.push(`LOW      ${r.template}: scaffold ${pct(r.scaffold)} while the mirror is ${pct(r.mirror)}. The generated form of this page is off: look at ${path.join(sitePath, r.kit, 'scaffold', 'preview-diff.png')} before scaffolding it.`);
  const lost = lostRoutes(site);
  if (lost.length) L.push(`MISSING  ${lost.length} kind${lost.length === 1 ? '' : 's'} of page found but NOT captured: ${lost.slice(0, 6).map((x) => `${x.template} (${x.n} link${x.n === 1 ? '' : 's'}, ${KIND_TEXT[x.kind]})`).join(' · ')}${lost.length > 6 ? ' …' : ''}`,
    lost.some((x) => RETRYABLE.has(x.kind)) ? `         try them again:  pilot site add ${sitePath} --retry        one page:  pilot site add ${sitePath} URL` : `         pages behind sign-in: sign in in the browser, then  pilot site add ${sitePath} URL   (or reach them with the flow-sim skill)`);
  if (skipped.length) { const by = new Map(); for (const x of skipped) by.set(kindOf(x), (by.get(kindOf(x)) || 0) + 1); L.push(`skipped  ${skipped.length}: ${[...by.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${KIND_TEXT[k]}`).join(' · ')}   (SITE.md lists them)`); }
  const mine = new Set(); for (const r of routes) for (const v of accountValues(path.join(out, r.kit)).values()) mine.add(v.key);
  if (mine.size && !fs.existsSync(path.join(out, 'scrubbed.json'))) L.push(`PERSONAL this capture holds the signed-in account's own details (${[...mine].slice(0, 6).join(', ')}). They would be written into the generated pages.`, `         Before scaffolding:  pilot scrub ${sitePath} --find`);
  L.push(`next     read ${path.join(out, 'SITE.md')}`, `         pilot scaffold ${sitePath}        write every route into the codebase here`);
  return L.join('\n');
}

/**
 * Add the screen that is showing in the target tab right now, as it is, without loading anything. This is how a screen
 * that only exists after a simulated request (order confirmed, plan upgraded) becomes a route of the site capture.
 */
async function siteAddCurrent(ctx) {
  const f = ctx.flags;
  if (!ctx.args[1]) throw new Error('Usage: pilot site add SITE --current [--as /route]');
  const out = path.resolve(ctx.cwd, ctx.args[1]), site = safeJson(read(path.join(out, 'site.json')));
  if (!site) throw new Error(`Not a site capture (no site.json): ${out}`);
  const t = await ctx.target(), s = t.session, info = await s.call('info'), sim = s.state.sim;
  if (new URL(info.url).origin !== site.origin) throw new Error(`This tab is on ${new URL(info.url).origin}; the site capture is of ${site.origin}.`);
  const template = f.as && f.as !== true ? '/' + String(f.as).replace(/^\/+|\/+$/g, '') : new Templates().of(info.url);
  if (site.routes.some((r) => r.template === template)) throw new Error(`The site capture already has the route ${template}. If this is another state of that page, save it as one: pilot sim state ${path.join(ctx.args[1], site.routes.find((r) => r.template === template).kit)} NAME   (or give this screen its own route: --as /some/path)`);
  const slugs = new Set(site.routes.map((r) => r.slug));
  let slug = slugify(template === '/' ? 'home' : template.replace(/:/g, ''), 50) || 'page';
  while (slugs.has(slug)) slug += '-2';
  const kitDir = path.join(out, 'routes', slug);
  // the same viewport as the other routes, for the moment of the capture
  await s.send('Emulation.setDeviceMetricsOverride', { width: site.viewport.vw, height: site.viewport.vh, deviceScaleFactor: 0, mobile: false }).catch(() => {});
  let r;
  try { await new Promise((res) => setTimeout(res, 350)); r = await capture(ctx, t, { out: kitDir, recorder: sim ? sim.rec : (s.state.flow && s.state.flow.rec) || null, noCode: true, noScroll: !!f['no-scroll'], responsive: !f['no-responsive'], fixedViewport: true, sourceStack: !!f['source-stack'], into: f.into && f.into !== true ? f.into : undefined }); }
  finally { await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); }
  const k = r.kit, u = new URL(info.url);
  site.routes.push({ template, url: template === new Templates().of(info.url) ? info.url : u.origin + template, shownAt: info.url, slug, kit: 'routes/' + slug, title: k.title || '', depth: 0, from: null, linkText: '', found: k.simulated ? 'simulated' : 'added', sections: k.sections.length,
    mirror: k.fidelity ? k.fidelity.strict : null, scaffold: k.scaffold ? k.scaffold.fidelity : null, nodes: k.scaffold ? k.scaffold.nodes : null, endpoints: k.api ? k.api.endpoints : 0, states: 0, links: r.links.map((l) => pathOf(l.url)),
    simulated: k.simulated ? k.simulated.requests.map((x) => `${x.method} ${x.path} → ${x.status} (${String(x.source).split(':')[0]})`) : undefined });
  site.notVisited = (site.notVisited || []).filter((n) => n.template !== template);
  fs.writeFileSync(path.join(out, 'site.json'), JSON.stringify(site, null, 1));
  fs.writeFileSync(path.join(out, 'kit.json'), JSON.stringify({ version: 1, site: true, url: site.url, captured: site.captured, viewport: site.viewport, pages: site.routes.map((x) => ({ url: x.url, slug: x.slug, title: x.title })) }, null, 1));
  writeSiteMd(out, site);
  return [`route    ${template}  added from the screen showing in the tab (${pathOf(info.url)})`, `         mirror ${k.fidelity ? pct(k.fidelity.strict) : 'n/a'} · scaffold ${k.scaffold && k.scaffold.fidelity != null ? pct(k.scaffold.fidelity) : 'n/a'} · ${k.scaffold ? k.scaffold.nodes : '?'} elements · ${k.sections.length} sections`,
    k.simulated ? `sim      reached by simulation: ${k.simulated.requests.length} answer${k.simulated.requests.length === 1 ? '' : 's'} came from the browser → ${path.join(kitDir, 'sim', 'SIM.md')}` : '', `kit      ${kitDir}`, `next     pilot scaffold ${ctx.args[1]}        (re-run: it adds the new route and leaves edited files alone)`].filter(Boolean).join('\n');
}

/** Page kinds that were linked but are not in the capture, with why, most-linked first. */
function lostRoutes(site) {
  const have = site.routes.map((r) => tplRegex(r.template)), raw = new Map();
  for (const x of site.skipped || []) {
    const kind = kindOf(x);
    if (kind === 'action' || kind === 'filtered') continue;
    let p; try { p = new URL(x.url).pathname.replace(/\/+$/, '') || '/'; } catch { continue; }
    if (have.some((re) => re.test(p))) continue;
    const t = '/' + Templates.parts(x.url).join('/'), e = raw.get(t) || { template: t, n: 0, kind, url: x.url };
    e.n++; raw.set(t, e);
  }
  // many named pages in one folder are one kind of page
  const folders = new Map();
  for (const e of raw.values()) { const par = Templates.parent(e.template); if (par && !/\/:[^/]+$/.test(e.template)) folders.set(par, (folders.get(par) || 0) + 1); }
  const out = new Map();
  for (const e of raw.values()) {
    const par = Templates.parent(e.template), t = par && folders.get(par) >= 3 && !/\/:[^/]+$/.test(e.template) ? par + '/:slug' : e.template;
    const o = out.get(t) || { template: t, n: 0, kind: e.kind, url: e.url };
    o.n += e.n; out.set(t, o);
  }
  return [...out.values()].sort((a, b) => b.n - a.n);
}

const tplRegex = (tpl) => new RegExp('^' + (tpl.replace(/\/+$/, '').split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/') || '/') + '/?$');

function writeSiteMd(out, site) {
  const R = site.routes, id = new Map(R.map((r, i) => [r.template, 'r' + i])), edges = new Set();
  const find = (p) => R.find((r) => tplRegex(r.template).test(p.split('?')[0].replace(/\/+$/, '') || '/'));
  for (const r of R) for (const l of r.links || []) { const to = find(l); if (to && to !== r) edges.add(`  ${id.get(r.template)} --> ${id.get(to.template)}`); }
  const api = new Map();
  for (const r of R) for (const e of (safeJson(read(path.join(out, r.kit, 'api', 'index.json'))) || {}).endpoints || []) { const k = `${e.method} ${e.path}`; if (!api.has(k)) api.set(k, new Set()); api.get(k).add(r.template); }
  const md = [`# Site capture: ${site.origin}`, '', `${R.length} routes, one clone kit each, captured read-only in a background tab at ${site.viewport.vw}×${site.viewport.vh}.`,
    'Pages in one folder that are built the same way (`/blog/a`, `/blog/b`) are one route template: after two matching samples the rest of the folder is not captured again.', '',
    '| route | sample | title | mirror | scaffold | elements | sections | endpoints | states | kit |', '|---|---|---|---|---|---|---|---|---|---|',
    ...R.map((r) => `| \`${r.template}\` | ${pathOf(r.url) === r.template ? '' : '`' + pathOf(r.url).slice(0, 50) + '`'} | ${(r.title || '').replace(/\|/g, '/').slice(0, 40)} | ${pct(r.mirror)} | ${pct(r.scaffold)} | ${r.nodes || ''} | ${r.sections} | ${r.endpoints || ''} | ${r.states || ''} | \`${r.kit}/\` |`), '',
    '- **mirror**: how closely the static copy of the page matches the live page, pixel for pixel.',
    '- **scaffold**: the same measurement for the page rebuilt only from per-element styles, which is what `pilot scaffold` turns into code.', '',
    '## How the routes link to each other', '', '```mermaid', 'flowchart LR', ...R.map((r) => `  ${id.get(r.template)}["${r.template.replace(/"/g, "'").slice(0, 40)}"]`), ...[...edges].slice(0, 120), '```', ''];
  if (api.size) md.push('## API endpoints by route', '', '| endpoint | used by |', '|---|---|', ...[...api.entries()].slice(0, 150).map(([k, v]) => `| \`${k}\` | ${[...v].map((x) => '`' + x + '`').join(', ')} |`), '', 'Request and response shapes are in each kit\'s `api/API.md`.', '');
  const simd = R.filter((r) => r.simulated);
  if (simd.length) md.push('## Routes reached by simulation', '', 'These screens cannot be opened by a link: they were reached with `pilot sim` (requests answered in the browser, nothing sent) and captured as they stood. Each kit\'s `sim/SIM.md` lists every simulated answer and where its shape came from.', '',
    ...simd.map((r) => `- \`${r.template}\`: ${r.simulated.slice(0, 6).join('; ')}`), '');
  if (site.redirects.length) md.push('## Redirects seen', '', ...site.redirects.slice(0, 40).map((x) => `- \`${x.from}\` → \`${x.to}\``), '');
  const pending = new Map();
  for (const n of site.notVisited) if (!R.some((r) => r.template === n.template)) pending.set(n.template, n);
  if (pending.size) md.push('## Found but not captured (raise --max, or add them: `pilot site add SITE URL`)', '', ...[...pending.values()].slice(0, 80).map((n) => `- \`${n.template}\` e.g. ${pathOf(n.url)}${n.text ? `  ("${n.text}")` : ''}`), '');
  if (site.stopped) md.splice(2, 0, `> **This capture stopped early** (${site.stopped.why === 'network' ? 'the connection failed: ' + site.stopped.error : 'the command was cancelled'}) with ${site.stopped.left} URLs not tried. Continue it: \`pilot site add SITE --retry\`.`, '');
  const low = R.filter((r) => r.scaffold != null && r.scaffold < LOW);
  if (low.length) md.push('## Routes whose scaffold score is low', '', 'The mirror of these pages is right, but the form that `pilot scaffold` turns into code is not close to it yet. Open the diff image and decide before generating code from them.', '',
    ...low.map((r) => `- \`${r.template}\`: scaffold ${pct(r.scaffold)} (mirror ${pct(r.mirror)}) → \`${r.kit}/scaffold/preview-diff.png\``), '');
  const lost = lostRoutes(site);
  if (lost.length) md.push('## Kinds of page that were found but are NOT in this capture', '', '| kind of page | links seen | why | example |', '|---|---|---|---|',
    ...lost.slice(0, 60).map((x) => `| \`${x.template}\` | ${x.n} | ${KIND_TEXT[x.kind]} | \`${pathOf(x.url).slice(0, 70)}\` |`), '',
    '- **connection failed / could not be opened / capture failed**: `pilot site add SITE --retry` tries all of these again.',
    '- **redirect off-site**: usually a sign-in page. Sign in in the browser and run `pilot site add SITE URL`, or reach the screen with the `flow-sim` skill.',
    '- One page by hand: `pilot site add SITE URL`. The screen showing in the tab right now: `pilot site add SITE --current --as /route`.', '');
  const failed = site.skipped.filter((x) => !['action', 'filtered'].includes(kindOf(x))), onPurpose = site.skipped.filter((x) => ['action', 'filtered'].includes(kindOf(x)));
  if (failed.length) md.push('## Could not be captured', '', ...failed.slice(0, 80).map((x) => `- ${pathOf(x.url).slice(0, 110)}: ${x.reason}${x.error ? ` (${x.error})` : ''}`), failed.length > 80 ? `- … ${failed.length - 80} more in \`site.json\`` : '', '');
  if (onPurpose.length) md.push('## Skipped on purpose', '', ...onPurpose.slice(0, 60).map((x) => `- ${pathOf(x.url)}: ${x.reason}`), '');
  md.push('## Next', '', '```bash', 'pilot scaffold SITE          # write every route into the codebase (its own stack), or static HTML when there is none', 'pilot site verify SITE       # render each scaffolded route and compare it with its kit', '```', '');
  fs.writeFileSync(path.join(out, 'SITE.md'), md.join('\n'));
}

async function siteVerify(ctx) {
  const f = ctx.flags;
  if (!ctx.args[1]) throw new Error('Usage: pilot site verify SITE [BASE_URL] [--only /path]');
  const dir = path.resolve(ctx.cwd, ctx.args[1]);
  const plan = safeJson(read(path.join(dir, 'scaffold', 'plan.json')));
  if (!plan) throw new Error(`Nothing has been scaffolded from ${dir} yet. Run: pilot scaffold ${ctx.args[1]}`);
  const only = f.only && f.only !== true ? String(f.only).split(',').map((x) => x.trim()) : null;
  let base = ctx.args[2], srv = null;
  const proj = plan.target === 'static' ? null : (() => { try { const p = profile(plan.into); return p.usable ? p : null; } catch { return null; } })() || (resolveProject(ctx.cwd) || {}).profile;
  try {
    if (!base && plan.target === 'static') { srv = await startKitServer(plan.into, { port: 0 }); base = srv.url; }
    if (!base) base = (proj && proj.frontend && proj.frontend.devUrl) || 'http://localhost:3000';
    if (!/^[a-z]+:/i.test(base)) base = 'http://' + base;
    base = base.replace(/\/+$/, '');
    if (!(await reach(base + '/'))) throw new Error(`Nothing answers at ${base}. Start the app's dev server, then run this again (or pass its URL: pilot site verify ${ctx.args[1]} http://localhost:PORT).`);
    const rows = [];
    for (const r of plan.routes) {
      if (only && !only.includes(r.template)) continue;
      if (ctx.cancelled && ctx.cancelled()) throw new Error(`Cancelled after ${rows.length} of ${plan.routes.length} routes.`);
      const kitDir = path.resolve(dir, r.kit), u = new URL(r.url), url = base + u.pathname + u.search;
      ctx.log(`verifying ${r.template} → ${url}`);
      const row = { template: r.template, url, file: r.file, kit: r.kit };
      try {
        const text = await verifyCommands.verify({ ...ctx, log: () => {}, args: [kitDir, url], flags: { threshold: f.threshold, 'no-states': plan.target === 'static' || !!f['no-states'] } });
        const rep = safeJson(read(path.join(kitDir, 'verify', 'report.json'))) || {}, ax = /a11y +(\d+)\/(\d+) accessible nodes match · (\d+) missing/.exec(text);
        Object.assign(row, { pass: /result +PASS/.test(text), pixels: rep.pixels ? rep.pixels.strict : null, matched: rep.layout ? rep.layout.matched : null, total: rep.layout ? rep.layout.total : null,
          missing: rep.layout ? rep.layout.missing.length : null, different: rep.layout ? rep.layout.differences.length : null, a11y: ax ? { match: +ax[1], total: +ax[2], missing: +ax[3] } : null,
          opens: rep.states ? { ok: rep.states.ok, total: rep.states.total, dead: rep.states.rows.filter((x) => x.res !== 'opens').map((x) => `${x.action} ${x.control}: ${x.note || x.res}`) } : null,
          first: text.split('\n').filter((l) => /^ {2}\S/.test(l)).slice(0, 4).map((l) => l.trim().slice(0, 150)) });
      } catch (e) { row.error = String(e.message).split('\n')[0].slice(0, 160); }
      const kit = safeJson(read(path.join(kitDir, 'kit.json'))) || {};
      row.interactive = (safeJson(read(path.join(kitDir, 'structure', 'interactions.json')), []) || []).length;
      row.states = ((safeJson(read(path.join(kitDir, 'states', 'states.json'))) || {}).states || []).length;
      row.endpoints = kit.api ? kit.api.endpoints : 0;
      if (proj && proj.backend && row.endpoints) { try { const sum = mapKit(kitDir, proj).sum; row.apiPresent = sum.apiDone; row.apiMissing = sum.apiMissing; } catch {} }
      rows.push(row);
      // the same failure on every route so far is the browser, not the routes: stop instead of timing out on each one
      if (rows.length >= 3 && rows.every((x) => x.error)) throw new Error(`The first ${rows.length} routes could not be checked at all (${row.error}). The browser is not answering for this tab: make sure a normal browser window is open and not minimised, run \`pilot status\`, then run this again.`);
    }
    const cov = { version: 1, at: new Date().toISOString(), base, routes: rows };
    fs.writeFileSync(path.join(dir, 'coverage.json'), JSON.stringify(cov, null, 1));
    writeCoverageMd(dir, cov);
    return coverageText(dir, cov);
  } finally { if (srv) srv.child.kill(); }
}

const verdict = (r) => (r.error ? 'ERROR' : r.pass ? 'PASS' : 'DIFF');
function coverageText(dir, cov) {
  const ok = cov.routes.filter((r) => r.pass).length;
  const L = [`coverage ${ok}/${cov.routes.length} routes pass against ${cov.base}`];
  for (const r of cov.routes) L.push(`  ${verdict(r).padEnd(5)} ${r.template.padEnd(26)} pixels ${pct(r.pixels).padEnd(7)} layout ${r.total ? `${r.matched}/${r.total}` : '-'}${r.a11y ? ` · a11y ${r.a11y.match}/${r.a11y.total}` : ''}${r.endpoints ? ` · API ${r.apiPresent != null ? `${r.apiPresent}/${r.endpoints}` : r.endpoints + ' recorded'}` : ''}${r.opens ? ` · states ${r.opens.ok}/${r.opens.total} open` : r.states ? ` · ${r.states} states` : ''}${r.error ? '  ' + r.error : ''}`);
  const bad = cov.routes.filter((r) => !r.pass && !r.error)[0];
  if (bad && bad.first && bad.first.length) L.push(`first    ${bad.template}:`, ...bad.first.map((x) => '           ' + x));
  const dead = cov.routes.filter((r) => r.opens && r.opens.ok < r.opens.total);
  if (dead.length) L.push(`DEAD     ${dead.reduce((n, r) => n + r.opens.total - r.opens.ok, 0)} menus, dropdowns or tabs on ${dead.length} route${dead.length === 1 ? '' : 's'} do not open in the rebuild. They look right at rest, so pixels do not show it:`,
    ...dead.slice(0, 6).flatMap((r) => r.opens.dead.slice(0, 4).map((x) => `           ${r.template}  ${x.slice(0, 130)}`)), '         Each one\'s original markup and styles are in <kit>/states/; wire the trigger, then verify again.');
  L.push(`ledger   ${path.join(dir, 'COVERAGE.md')}`, 'detail   pilot verify <kit> <url>   for one route (kits are under routes/)');
  return L.join('\n');
}
function writeCoverageMd(dir, cov) {
  const L = ['# Coverage', '', `Checked ${cov.at.slice(0, 16).replace('T', ' ')} against ${cov.base}. A route is done when every column is green: nothing here is judged by eye.`, '',
    '| route | verdict | pixels | elements matched | missing | different | accessibility | API routes | hidden states | controls to wire |', '|---|---|---|---|---|---|---|---|---|---|',
    ...cov.routes.map((r) => `| \`${r.template}\` | **${verdict(r)}** | ${pct(r.pixels)} | ${r.total ? `${r.matched}/${r.total}` : '-'} | ${r.missing ?? '-'} | ${r.different ?? '-'} | ${r.a11y ? `${r.a11y.match}/${r.a11y.total}` : '-'} | ${r.endpoints ? (r.apiPresent != null ? `${r.apiPresent}/${r.endpoints}` : `0/${r.endpoints}?`) : '-'} | ${r.opens ? (r.opens.ok === r.opens.total ? `${r.opens.ok}/${r.opens.total} open` : `**${r.opens.ok}/${r.opens.total} open**`) : r.states || '-'} | ${r.interactive || '-'} |`), '',
    '- **pixels / elements / accessibility** come from rendering the route and comparing it with its kit (`routes/<slug>/verify/` has the images and the full report).',
    '- **API routes**: recorded endpoints that exist in the backend / recorded endpoints (`api/API.md` in the kit has the shapes; `pilot contract KIT` compares responses).',
    '- **hidden states**: menus, dropdowns, tabs and dialogs found by `pilot explore`. The scaffold writes each as a component that is NOT mounted; each needs its trigger wired. `N/M open` is measured: verify acts on every trigger of the rebuild (click or hover, as on the original) and checks that the same content appears.',
    '- **controls to wire**: interactive elements on the page (`structure/interactions.json`). The scaffold reproduces how they look, not what they do.', ''];
  for (const r of cov.routes) if (!r.pass) L.push(`## \`${r.template}\` (${r.file})`, '', r.error ? `Could not be checked: ${r.error}` : 'Fix in this order:', ...(r.first || []).map((x) => '- ' + x), ...(r.opens ? r.opens.dead.map((x) => `- does not open: ${x}`) : []), '', `Full report: \`pilot verify ${r.kit} ${r.url}\``, '');
  fs.writeFileSync(path.join(dir, 'COVERAGE.md'), L.join('\n'));
}

export const commands = {
  async site(ctx) {
    const a = ctx.args[0];
    if (a === 'verify') return siteVerify(ctx);
    if (a === 'status') { const dir = path.resolve(ctx.cwd, ctx.args[1] || '.'), cov = safeJson(read(path.join(dir, 'coverage.json'))); if (!cov) return `No coverage recorded for ${dir} yet. Run: pilot site verify ${ctx.args[1] || 'SITE'}`; return coverageText(dir, cov); }
    if (a === 'add' && ctx.flags.current) return siteAddCurrent(ctx);
    if (a === 'add') {
      if (!ctx.args[1] || (ctx.args.length < 3 && !ctx.flags.retry)) throw new Error('Usage: pilot site add SITE URL [URL…]   |   pilot site add SITE --retry   |   pilot site add SITE --current [--as /route]');
      return siteCapture(ctx, { addTo: path.resolve(ctx.cwd, ctx.args[1]), urls: ctx.args.slice(2) });
    }
    return siteCapture(ctx, { urls: ctx.args.filter((x) => /^https?:/.test(x)) });
  },
};
