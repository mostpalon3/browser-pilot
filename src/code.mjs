// Logic capture: every script the page runs, the ORIGINAL source files behind them when source maps are
// published, and a quick scan of the bundles for routes, endpoints, GraphQL operations and storage keys.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, pool, sha, safeJson, fmtBytes } from './util.mjs';

const MAP_RE = /\/[/*][#@]\s*sourceMappingURL=([^\s'"*]+)\s*(?:\*\/)?\s*$/;

function cleanSourcePath(src, root) {
  let p = String(src || '');
  if (root && !/^[a-z-]+:\/\//i.test(p) && !p.startsWith('/')) p = root.replace(/\/?$/, '/') + p;
  p = p.replace(/^webpack(-internal)?:\/\/\/?[^/]*\//, '').replace(/^(turbopack|rollup|vite|file|ng|parcel|rsc|about):\/\/\/?(\[project\]\/)?/, '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i, '');
  p = p.split(/[?#]/)[0];
  const out = [];
  for (const seg of p.split('/')) { if (!seg || seg === '.') continue; if (seg === '..') { out.pop(); continue; } out.push(seg.replace(/[^\w.@()[\]+ -]/g, '_').slice(0, 120)); }
  return out.join('/');
}
const SKIP_SOURCE = /^(webpack\/|\(webpack\)|ignored|external |__vite|\0)|\/webpack\/(bootstrap|runtime)|^_virtual\//;

function flattenMap(map) {
  if (!map || typeof map !== 'object') return [];
  if (Array.isArray(map.sections)) return map.sections.flatMap((s) => flattenMap(s.map));
  const out = [];
  for (let i = 0; i < (map.sources || []).length; i++) out.push({ src: map.sources[i], root: map.sourceRoot, content: map.sourcesContent ? map.sourcesContent[i] : null });
  return out;
}

const INTEL = [
  ['endpoints', /["'`](\/(?:api|v\d+|graphql|gql|rest|rpc|auth|oauth|_next\/data|wp-json|trpc)(?:\/[^"'`\s\\<>{}]{0,140})?)["'`]/g],
  ['urls', /["'`](https?:\/\/[^"'`\s\\<>]{8,160})["'`]/g],
  ['websockets', /["'`](wss?:\/\/[^"'`\s\\<>]{4,160})["'`]/g],
  ['routes', /\bpath:\s*["'`]((?:\/|:|\*)[^"'`]{0,80})["'`]/g],
  ['graphql', /\b(?:query|mutation|subscription)\s+([A-Z_]\w{2,60})\s*[({]/g],
  ['storageKeys', /(?:local|session)Storage(?:\.|\[["'])(?:get|set|remove)Item["'\]]*\(\s*["'`]([^"'`]{1,60})["'`]/g],
  ['env', /(?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]{2,50})/g],
  ['events', /\.(?:track|capture|logEvent|trackEvent)\(\s*["'`]([^"'`]{2,60})["'`]/g],
];
const NOISE_URL = /w3\.org|schema\.org|reactjs\.org|react\.dev|github\.com|mozilla\.org|fb\.me|npmjs|jquery\.org|opensource\.org|apache\.org|googleapis\.com\/auth|localhost|example\.com|vuejs\.org|nextjs\.org|mui\.com|radix-ui|sentry\.io\/|git\.io|bit\.ly|whatwg|unpkg|jsdelivr|momentjs|feross|bugs\.|\/\/[a-z]$/i;

/**
 * @param fetchRaw (url) => {buffer, mime} | null     uses the browser session
 * @param scripts  [{src, type, size}] from the serializer, inline [{text,type,id}], extra script URLs from the resource tree
 */
export async function captureCode({ dir, pageUrl, scripts, inline, extraUrls, cssAssets, fetchRaw, probeMaps, keepDeps, log }) {
  const codeDir = ensureDir(path.join(dir, 'code')), scriptsDir = ensureDir(path.join(codeDir, 'scripts'));
  const list = [], seen = new Set(), names = new Set(), mapJobs = [];
  const uniq = (base) => { let n = base, i = 2; while (names.has(n.toLowerCase())) n = base.replace(/(\.\w+)?$/, `-${i++}$1`); names.add(n.toLowerCase()); return n; };
  const urls = [...scripts.filter((s) => s.src).map((s) => ({ url: s.src, type: s.type })), ...extraUrls.map((u) => ({ url: u, type: 'dynamic' }))];
  const texts = [];
  await pool(urls, 6, async ({ url, type }) => {
    const key = url.split('#')[0];
    if (seen.has(key) || !/^https?:/.test(key)) return;
    seen.add(key);
    const got = await fetchRaw(key);
    if (!got) { list.push({ url: key, type, status: 'unavailable' }); return; }
    const text = got.buffer.toString('utf8');
    let base = '';
    try { base = decodeURIComponent(new URL(key).pathname.split('/').pop() || 'script'); } catch { base = 'script'; }
    base = base.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-70) || 'script';
    if (!/\.(m?js|cjs)$/.test(base)) base += '.js';
    const file = uniq(base);
    fs.writeFileSync(path.join(scriptsDir, file), text);
    const m = MAP_RE.exec(text.slice(-600));
    const e = { url: key, type, file: 'code/scripts/' + file, bytes: text.length, thirdParty: safeHost(key) !== safeHost(pageUrl), sourceMap: m ? m[1].slice(0, 200) : undefined };
    list.push(e); texts.push({ e, text });
    if (m) mapJobs.push({ e, ref: m[1], base: key });
    else if (probeMaps && !e.thirdParty) mapJobs.push({ e, ref: key + '.map', base: key, probe: true });
  });
  inline.forEach((s, i) => {
    if (!s.text || s.text.length < 30 || /json/.test(s.type)) return;
    const file = uniq(`inline-${String(i + 1).padStart(2, '0')}${s.id ? '-' + s.id.replace(/[^\w-]/g, '').slice(0, 30) : ''}.js`);
    fs.writeFileSync(path.join(scriptsDir, file), s.text);
    const e = { inline: true, type: s.type, file: 'code/scripts/' + file, bytes: s.text.length };
    list.push(e); texts.push({ e, text: s.text });
    const m = MAP_RE.exec(s.text.slice(-600));
    if (m && m[1].startsWith('data:')) mapJobs.push({ e, ref: m[1], base: pageUrl });
  });
  for (const c of cssAssets) { const m = MAP_RE.exec((c.raw || '').slice(-600)); if (m) mapJobs.push({ e: { url: c.url, css: true }, ref: m[1], base: c.url }); }

  // ---- source maps -> original files
  const srcDir = path.join(codeDir, 'sources'), written = new Map(), deps = new Map();
  let mapsFound = 0, recovered = 0, recoveredBytes = 0, withoutContent = 0;
  await pool(mapJobs, 5, async (job) => {
    let raw = null;
    if (job.ref.startsWith('data:')) { const i = job.ref.indexOf(','); raw = /;base64/i.test(job.ref.slice(0, i)) ? Buffer.from(job.ref.slice(i + 1), 'base64').toString('utf8') : decodeURIComponent(job.ref.slice(i + 1)); }
    else { let u; try { u = new URL(job.ref, job.base).href; } catch { return; } const got = await fetchRaw(u); if (got) raw = got.buffer.toString('utf8'); }
    const map = raw && raw.length < 120e6 ? safeJson(raw.replace(/^\)\]\}'?\n/, '')) : null;
    if (!map || (!map.sources && !map.sections)) return;
    mapsFound++; if (job.e) job.e.sourceMapOk = true;
    for (const s of flattenMap(map)) {
      const dep = /(?:^|\/)node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(String(s.src));
      if (dep) { const ver = /\.pnpm\/(?:@[^/+]+\+)?[^/@]+@(\d[^/_]*)/.exec(String(s.src)); if (!deps.has(dep[1]) || ver) deps.set(dep[1], ver ? ver[1] : deps.get(dep[1]) || null); if (!keepDeps) continue; }
      if (s.content == null) { withoutContent++; continue; }
      const p = cleanSourcePath(s.src, s.root);
      if (!p || SKIP_SOURCE.test(p) || SKIP_SOURCE.test(String(s.src))) continue;
      let target = p;
      const h = sha(s.content, 10);
      if (written.has(target.toLowerCase())) { if (written.get(target.toLowerCase()) === h) continue; target = p.replace(/(\.\w+)?$/, `.${h.slice(0, 5)}$1`); }
      written.set(target.toLowerCase(), h);
      const abs = path.join(srcDir, target);
      if (!abs.startsWith(srcDir)) continue;
      ensureDir(path.dirname(abs)); fs.writeFileSync(abs, s.content);
      recovered++; recoveredBytes += s.content.length;
    }
  });

  // ---- bundle intelligence
  const intel = {};
  for (const [k] of INTEL) intel[k] = new Map();
  for (const { e, text } of texts) {
    if (e.thirdParty && !e.inline) continue;
    const t = text.length > 4e6 ? text.slice(0, 4e6) : text;
    for (const [k, re] of INTEL) { re.lastIndex = 0; let m; while ((m = re.exec(t)) && intel[k].size < 500) { const v = m[1]; if (k === 'urls' && NOISE_URL.test(v)) continue; intel[k].set(v, (intel[k].get(v) || 0) + 1); } }
  }
  const intelOut = Object.fromEntries(Object.entries(intel).map(([k, m]) => [k, [...m.keys()].sort().slice(0, 300)]));
  const host = safeHost(pageUrl);
  intelOut.urls = intelOut.urls.sort((a, b) => (safeHost(b).endsWith(host.split('.').slice(-2).join('.')) ? 1 : 0) - (safeHost(a).endsWith(host.split('.').slice(-2).join('.')) ? 1 : 0)).slice(0, 120);

  const depList = [...deps.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  fs.writeFileSync(path.join(codeDir, 'scripts.json'), JSON.stringify(list, null, 1));
  fs.writeFileSync(path.join(codeDir, 'intel.json'), JSON.stringify(intelOut, null, 1));
  if (depList.length) fs.writeFileSync(path.join(codeDir, 'dependencies.json'), JSON.stringify(Object.fromEntries(depList), null, 1));

  // ---- SOURCES.md: what the original project looked like
  if (recovered) {
    const dirs = new Map();
    for (const k of written.keys()) { const parts = k.split('/'); const d = parts.length > 1 ? parts.slice(0, Math.min(parts.length - 1, 3)).join('/') : '.'; dirs.set(d, (dirs.get(d) || 0) + 1); }
    const tree = [...dirs.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 150).map(([d, n]) => `${d}/  (${n} file${n > 1 ? 's' : ''})`);
    const md = [`# Original source recovered from source maps`, '',
      `${recovered} files (${fmtBytes(recoveredBytes)}) from ${mapsFound} source map${mapsFound > 1 ? 's' : ''}. They are in \`code/sources/\`, laid out as in the site's own repository.`,
      'This is the real implementation: component boundaries, state handling, API calls and routing. Read it before re-deriving anything from the DOM.', '',
      '## Layout', '```', ...tree, '```', '',
      depList.length ? `## npm packages the bundle was built from (${depList.length})\n\n` + depList.map(([n, v]) => `- ${n}${v ? '@' + v : ''}`).join('\n') : ''].join('\n');
    fs.writeFileSync(path.join(codeDir, 'SOURCES.md'), md);
  }
  const own = list.filter((s) => !s.thirdParty && !s.inline && s.status !== 'unavailable');
  return { scripts: list.length, bytes: list.reduce((n, s) => n + (s.bytes || 0), 0), ownScripts: own.length, mapsDeclared: list.filter((s) => s.sourceMap).length, mapsFound, recovered, recoveredBytes, withoutContent,
    deps: depList.length, intel: Object.fromEntries(Object.entries(intelOut).map(([k, v]) => [k, v.length])), sample: { endpoints: intelOut.endpoints.slice(0, 25), routes: intelOut.routes.slice(0, 40), graphql: intelOut.graphql.slice(0, 25) } };
}

function safeHost(u) { try { return new URL(u).hostname; } catch { return ''; } }
