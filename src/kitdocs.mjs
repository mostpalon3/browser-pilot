// Writers for the human/LLM-facing parts of a clone kit: API map, replay archive, design tokens, BRIEF.md.
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, slugify, sha, safeJson, extForMime, fmtBytes, isTextMime } from './util.mjs';
import { isApi, gqlOp, redactHeaders, redactBody, shape, pathTemplate } from './net.mjs';

export const TELEMETRY_HOST = /(^|\.)(google-analytics|googletagmanager|doubleclick|googlesyndication|segment|sentry|datadoghq|mixpanel|amplitude|hotjar|clarity|newrelic|nr-data|bugsnag|fullstory|optimizely|facebook|linkedin|tiktok|bing|cloudflareinsights|plausible|posthog|heap|statsig|launchdarkly|braze|branch|rudderstack|adobedtm|demdex|omtrdc|quantummetric|glassbox|dynatrace|akamaihd|go-mpulse|medallia|qualtrics|tealiumiq|onetrust|cookielaw)\./i;
export const TELEMETRY_PATH = /\/(collect|beacon|track(ing)?|telemetry|rum|analytics|pixel|ping|metrics|log(s|ging)?|events?|impression|csp-report|browser-intake)(\/|$)/i;
/** Analytics beacons are not something a rebuild has to implement. */
function isTelemetry(e, u, pageOrigin) {
  if (e.type === 'Ping' || TELEMETRY_HOST.test(u.hostname)) return true;
  const tiny = !e.body || e.body.length < 90;
  return e.method === 'POST' && tiny && (u.origin !== pageOrigin || TELEMETRY_PATH.test(u.pathname)) && !/json/i.test(e.mime || '') ? true : e.method === 'POST' && tiny && TELEMETRY_PATH.test(u.pathname);
}
const KEEP_RES_HEADERS = /^(content-type|cache-control|etag|x-ratelimit|x-total|link|location|x-request-id|vary)/i;

export function writeApi(dir, entries, pageUrl) {
  const calls = [], endpoints = new Map(), pageOrigin = safeOrigin(pageUrl);
  ensureDir(path.join(dir, 'api', 'calls'));
  for (const e of entries) {
    if (!isApi(e) || !e.status) continue;
    let u; try { u = new URL(e.url); } catch { continue; }
    const n = calls.length + 1, op = gqlOp(e);
    const file = `api/calls/${String(n).padStart(3, '0')}-${e.method}-${op ? 'gql-' + slugify(op.name, 30) : slugify(u.pathname, 50)}.json`;
    let body, base64;
    if (e.body) {
      if (isTextMime(e.mime) || /json/i.test(e.mime)) { const t = e.body.toString('utf8'); const j = safeJson(t); body = j !== null ? j : t; }
      else if (e.body.length < 2e6) base64 = e.body.toString('base64');
    }
    const reqBody = e.postData ? redactBody(e.postData) : undefined;
    const resHeaders = Object.fromEntries(Object.entries(e.resHeaders || {}).filter(([k]) => KEEP_RES_HEADERS.test(k)));
    fs.writeFileSync(path.join(dir, file), JSON.stringify({ request: { method: e.method, url: e.url, headers: redactHeaders(e.reqHeaders), body: reqBody === undefined ? undefined : safeJson(reqBody) ?? reqBody },
      response: { status: e.status, mime: e.mime, headers: resHeaders, body, base64 } }, null, 1));
    const simH = Object.entries(e.resHeaders || {}).find(([k]) => k.toLowerCase() === 'x-browser-pilot'), sim = simH && /^sim \d/.test(simH[1]) ? simH[1] : undefined;   // answered by `pilot sim`, not by the server
    calls.push({ n, method: e.method, url: e.url, status: e.status, mime: e.mime, file, op: op ? op.name : undefined, bodyHash: e.postData ? sha(e.postData, 12) : undefined, step: e.mark, sim });
    const key = `${e.method} ${u.origin}${pathTemplate(u.pathname)}${op ? ' ' + op.name : ''}`;
    let ep = endpoints.get(key);
    if (!ep) endpoints.set(key, (ep = { method: e.method, origin: u.origin, path: pathTemplate(u.pathname), op: op ? `${op.kind === 'unknown' ? 'operation' : op.kind} ${op.name}` : undefined, count: 0, statuses: new Set(), query: new Set(), sample: file, telemetry: isTelemetry(e, u, pageOrigin) || undefined,
      auth: Object.keys(e.reqHeaders || {}).some((h) => /^(authorization|x-api-key|x-auth)/i.test(h)) || undefined }));
    ep.count++; ep.statuses.add(e.status); if (sim) ep.sim = (ep.sim || 0) + 1;
    for (const k of u.searchParams.keys()) ep.query.add(k);
    if (!ep.request && reqBody) { const j = safeJson(reqBody); ep.request = j && typeof j === 'object' ? shape(op && j.variables ? j.variables : j) : reqBody.slice(0, 120); }
    if (!ep.response && body !== undefined && e.status < 400) ep.response = typeof body === 'object' ? shape(body) : `text (${String(body).length} chars)`;
  }
  const all = [...endpoints.values()].map((e) => ({ ...e, statuses: [...e.statuses], query: [...e.query] }));
  const eps = all.filter((e) => !e.telemetry), tele = all.filter((e) => e.telemetry);
  const origin = safeOrigin(pageUrl);
  fs.writeFileSync(path.join(dir, 'api', 'index.json'), JSON.stringify({ pageUrl, origin, calls, endpoints: eps, telemetry: tele }, null, 1));
  const hosts = [...new Set(eps.map((e) => e.origin))];
  const md = ['# API surface (recorded from the live page)', '',
    `${calls.length} calls, ${eps.length} endpoints, ${hosts.length} host${hosts.length === 1 ? '' : 's'}${tele.length ? ` (plus ${tele.length} analytics/telemetry endpoints listed at the end)` : ''}. Full request/response pairs are in \`api/calls/\`.`,
    'Cookies, auth headers and password/token fields are redacted. `node serve.mjs` answers these same paths with the recorded data, so a rebuild can run against it unchanged.', ''];
  for (const h of hosts) {
    md.push(`## ${h}${h === origin ? ' (same origin as the page)' : ''}`, '');
    for (const e of eps.filter((x) => x.origin === h)) {
      md.push(`### ${e.method} ${e.path}${e.op ? `  · GraphQL ${e.op}` : ''}`);
      md.push(`- seen ${e.count}×, status ${e.statuses.join('/')}${e.auth ? ', sends an auth header' : ''}${e.query.length ? `, query: ${e.query.join(', ')}` : ''}`);
      if (e.sim) md.push(`- **${e.sim === e.count ? 'simulated' : `${e.sim} of ${e.count} simulated`}: this was answered inside the browser by \`pilot sim\`, not by the server.** The request is real; the response shape is only as good as its source (see \`sim/SIM.md\`).`);
      if (e.request) md.push('- request: `' + String(e.request).slice(0, 600) + '`');
      if (e.response) md.push('- response: `' + String(e.response).slice(0, 900) + '`');
      md.push(`- sample: \`${e.sample}\``, '');
    }
  }
  if (tele.length) md.push('## Probably analytics / telemetry (no need to rebuild; check before ignoring a write you care about)', '', ...tele.map((e) => `- ${e.method} ${e.origin}${e.path} ×${e.count} · \`${e.sample}\``), '');
  fs.writeFileSync(path.join(dir, 'api', 'API.md'), md.join('\n'));
  return { calls: calls.length, endpoints: eps.length, telemetry: tele.length, hosts, simulated: calls.filter((c) => c.sim).length, writes: eps.filter((e) => !/^(GET|HEAD)$/.test(e.method) && !(e.op && /^(query|operation) /.test(e.op))).map((e) => `${e.method} ${e.path}${e.op ? ' ' + e.op : ''}`),
    list: eps.map((e) => `${e.method} ${e.origin === origin ? '' : e.origin}${e.path}${e.op ? ' (' + e.op + ')' : ''}`) };
}

/** Everything the network returned, indexed so serve.mjs --replay can run the original app offline. */
export function writeReplay(dir, entries, assets, pageUrl, storage) {
  const bodies = ensureDir(path.join(dir, 'replay', 'bodies')), out = [];
  let bytes = 0;
  for (const e of entries) {
    if (!e.status) continue;
    const rec = { m: e.method, u: e.url.split('#')[0], s: e.status, mime: e.mime || undefined };
    if (e.redirectTo) rec.loc = e.redirectTo;
    if (e.postData) { rec.bh = sha(e.postData, 12); const op = gqlOp(e); if (op) rec.op = op.name; }
    if (e.body) {
      const a = assets && assets.items[assets.idx.get(rec.u)];
      if (a && a.status === 'ok' && a.kind !== 'css' && a.via === 'recorded') rec.f = 'mirror/' + a.file;
      else { const name = sha(e.method + e.url + e.seq, 16) + '.' + (extForMime(e.mime) || 'bin'); fs.writeFileSync(path.join(bodies, name), e.body); rec.f = 'replay/bodies/' + name; bytes += e.body.length; }
    }
    out.push(rec);
  }
  fs.writeFileSync(path.join(dir, 'replay', 'index.json'), JSON.stringify({ pageUrl, origin: safeOrigin(pageUrl), captured: new Date().toISOString(), entries: out }));
  if (storage) fs.writeFileSync(path.join(dir, 'replay', 'storage.json'), JSON.stringify(storage), { mode: 0o600 });
  return { entries: out.length, withBody: out.filter((e) => e.f).length, bytes };
}

export function tokensMd(t) {
  const list = (arr, f) => arr.map(f).join('\n');
  const md = ['# Design tokens (measured from the rendered page)', '',
    `Base text: \`${t.base.fontFamily}\` ${t.base.fontSize}/${t.base.lineHeight}, colour ${t.base.color} on ${t.base.background}. Sampled ${t.elementsSampled} elements.`, '',
    '## Colours', '**Text** (by amount of text)', list(t.colors.text.slice(0, 12), (c) => `- \`${c.value}\` ×${c.uses}`), '', '**Backgrounds** (by area)', list(t.colors.background.slice(0, 12), (c) => `- \`${c.value}\` ×${c.uses}`), '',
    '**Borders**', list(t.colors.border.slice(0, 8), (c) => `- \`${c.value}\` ×${c.uses}`), ''];
  if (t.gradients.length) md.push('**Gradients**', list(t.gradients, (g) => `- \`${g.value}\``), '');
  md.push('## Typography', list(t.fonts, (f) => `- \`${f.value}\` (${f.uses} text nodes)`), '', '| size/line-height | weight | family | spacing | used on | sample |', '|---|---|---|---|---|---|',
    list(t.typeScale, (s) => `| ${s.size}px / ${s.lineHeight}${s.lineHeight === 'normal' ? '' : 'px'} | ${s.weight} | ${s.family} | ${s.letterSpacing || '-'}${s.transform ? ' ' + s.transform : ''} | ${s.tags.join(', ')} ×${s.uses} | ${String(s.sample).replace(/\|/g, '/')} |`), '',
    '## Spacing scale (px, by frequency)', t.spacing.map((s) => `${s.value}(×${s.uses})`).join('  '), '',
    '## Radii', t.radii.map((s) => `\`${s.value}\` ×${s.uses}`).join(', ') || 'none', '',
    '## Shadows', list(t.shadows, (s) => `- \`${s.value}\` ×${s.uses}`) || 'none', '',
    '## Breakpoints', t.breakpoints.map((b) => `${b.value}px ×${b.uses}`).join(', ') || 'none found', '',
    '## Container widths', t.containerWidths.map((b) => `${b.value}px ×${b.uses}`).join(', ') || '-', '',
    '## Transitions', t.transitions.map((b) => `\`${b.value}\` ×${b.uses}`).join(', ') || 'none', '');
  const vars = Object.entries(t.cssVariables || {});
  if (vars.length) { md.push('## CSS custom properties'); for (const [sel, kv] of vars.slice(0, 8)) md.push('```css', `${sel} {`, ...Object.entries(kv).slice(0, 120).map(([k, v]) => `  ${k}: ${v};`), '}', '```'); }
  return md.join('\n');
}

const pct = (v) => (v * 100).toFixed(v > 0.9995 ? 2 : 1) + '%';

export function writeBrief(dir, k) {
  const { info, meta, sections, tech, assets, code, api, replay, tokens, patterns, inter, main, fidelity, ser, opts, warnings, viewports } = k;
  const techLine = (cat) => tech.filter((t) => t.cat === cat).map((t) => t.name + (t.detail ? ' ' + t.detail : '')).join(', ');
  const L = [];
  L.push(`# Clone kit: ${meta.title || info.url}`, '',
    `- Source: ${info.url}`,
    `- Captured: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · viewport ${info.vw}×${info.vh} @${info.dpr}x · document ${info.docW}×${info.docH}${k.component ? ' · **single component**' : ''}`,
    fidelity ? `- Mirror fidelity vs the live page: **${pct(fidelity.strict)}** of pixels identical (${pct(fidelity.fuzzy)} by region)${fidelity.note ? ' · ' + fidelity.note : ''}` : '- Mirror fidelity: not measured',
    '', '## Open it', '```bash', 'node serve.mjs            # the pixel-exact static copy, http://localhost:4173',
    ...(replay ? ['node serve.mjs --replay   # the original app running offline from recorded traffic'] : []), '```', '');

  L.push('## What is here', '',
    '| Path | What it is |', '|---|---|',
    '| `mirror/` | Static copy of the page exactly as rendered (live DOM, original CSS, local assets, no JS). The visual ground truth. |',
    '| `screens/full.png` | Full-page screenshot of the live page, 1 px = 1 CSS px. `sections/*/screenshot.png` are crops of it. |',
    '| `sections/NN-name/` | One folder per page section: `screenshot.png`, `fragment.html` (its markup), `styles.css` (only the rules that apply inside it), `tailwind.txt` (the same look as utility classes), `outline.txt` (boxes + styles), `preview.html`. |',
    '| `design/tokens.md` | Colours, type scale, spacing, radii, shadows, breakpoints, CSS variables: measured, not guessed. |',
    '| `design/outline.txt` | Whole-page layout tree: every meaningful element with its box `[x,y w×h]` and style facts. |',
    '| `design/used.css` · `states.css` | Only the CSS that applies to this page · only hover/focus/active/expanded rules. |',
    '| `design/layout.json` | Measured boxes + text styles of every element; `pilot verify` compares a rebuild against this. |',
    '| `structure/` | `tech.json`, `components.txt` (framework component tree), `patterns.json` (repeated items as data arrays), `interactions.json` (clickables, handlers, state styles), `routes.json`, `state/`. |',
    `| \`structure/a11y.txt\` | The browser's accessibility tree of the original (${k.ax || 0} key nodes). \`pilot verify\` checks a rebuild against it. |`,
    `| \`design/icons/\` | ${k.icons || 0} distinct inline SVG icons as standalone files, with \`icons.json\` (label, size, colour, uses). |`,
    k.mode && k.mode.kind === 'codebase' ? '| `PORT.md` | **Start here.** How this page maps onto the codebase it is being built into. |' : '',
    api ? '| `api/API.md` | Every API endpoint the page called, with request/response shapes; raw pairs in `api/calls/`. |' : '| `api/` | Not recorded. Re-run `pilot clone --reload` to capture API traffic and a replayable archive. |',
    code && code.recovered ? '| `code/sources/` | **Original source files** recovered from source maps (see `code/SOURCES.md`). |' : '| `code/scripts/` | The JavaScript bundles as shipped; `code/intel.json` lists routes/endpoints/GraphQL operations found inside. |',
    '');
  for (let i = L.length - 1; i >= 0; i--) if (L[i] === '' && L[i - 1] && L[i - 1].startsWith('|') && L[i + 1] && L[i + 1].startsWith('|')) L.splice(i, 1);

  L.push('## Page at a glance', '');
  const fw = techLine('framework'), css = [techLine('css'), techLine('ui')].filter(Boolean).join(', ');
  L.push(`- Stack: ${fw || 'no framework detected (server-rendered or vanilla JS)'}${css ? ` · styling: ${css}` : ''}${techLine('build') ? ` · build: ${techLine('build')}` : ''}${techLine('motion') ? ` · motion: ${techLine('motion')}` : ''}${techLine('platform') ? ` · ${techLine('platform')}` : ''}`);
  L.push(`- Fonts: ${tokens.fonts.slice(0, 3).map((f) => f.value.split(',')[0].replace(/["']/g, '')).join(', ')} · base ${tokens.base.fontSize} ${tokens.base.color} on ${tokens.base.background}`);
  L.push(`- Size: ${meta.counts.elements} elements, ${meta.counts.words} words, ${meta.counts.images} images, ${ser.stats.shadow} shadow roots, ${ser.stats.iframes} iframes`);
  L.push(`- Assets: ${assets.ok}/${assets.total} saved (${fmtBytes(assets.bytes)})${assets.failed ? `, ${assets.failed} failed (left pointing at the live URL)` : ''}${assets.skipped ? `, ${assets.skipped} skipped (unused fonts/oversize)` : ''}`);
  if (main.react && main.react.tree) L.push(`- React: ${main.react.components} component types${main.react.minified ? ' (names are minified; use the tree for shape only)' : ''}: ${main.react.top.filter((c) => c.name.length > 2).slice(0, 14).map((c) => c.name + (c.count > 1 ? '×' + c.count : '')).join(', ')}`);
  if (main.vue && main.vue.tree) L.push(`- Vue component tree captured (${main.vue.tree.split('\n').length} lines) in structure/components.txt`);
  if (code) L.push(`- Code: ${code.scripts} scripts (${fmtBytes(code.bytes)})` + (code.recovered ? `, **${code.recovered} original source files recovered** from ${code.mapsFound} source maps` : code.mapsDeclared ? `, ${code.mapsDeclared} source maps declared but not downloadable` : ', no source maps published') + (code.deps ? `, ${code.deps} npm packages identified` : ''));
  if (api) L.push(`- API: ${api.calls} calls → ${api.endpoints} endpoints on ${api.hosts.length} host(s)${api.writes.length ? ` · writes seen: ${api.writes.slice(0, 5).join('; ')}` : ''}`);
  if (main.routes.length || (code && code.sample.routes.length)) L.push(`- Routes known to the app: ${[...new Set([...main.routes.map((r) => r.path), ...(code ? code.sample.routes : [])])].slice(0, 30).join('  ')}`);
  const st = main.storage || {};
  if ((st.local || []).length || (st.cookieNames || []).length) L.push(`- Client state: ${(st.local || []).length} localStorage keys, ${(st.session || []).length} sessionStorage keys, ${(st.cookieNames || []).length} readable cookies (names/shapes in structure/storage.json; values not stored${opts.withStorage ? ' except in replay/storage.json' : ''})`);
  L.push('');

  L.push(`## Sections (top to bottom)`, '', '| # | folder | box (x,y w×h) | heading | elements |', '|---|---|---|---|---|');
  for (const s of sections) L.push(`| ${s.i + 1} | \`sections/${s.name}/\` | ${s.box[0]},${s.box[1]} ${s.box[2]}×${s.box[3]}${s.kind === 'fixed' ? ' (fixed overlay)' : ''} | ${(s.heading || '').replace(/\|/g, '/')} | ${s.nodes} |`);
  L.push('');
  if (patterns.length) {
    L.push('## Repeated patterns (build these as one component + data)', '');
    for (const p of patterns.slice(0, 10)) L.push(`- \`${p.selector.split(' > ').slice(-2).join(' > ')}\` ×${p.count}, each ${p.itemSize[0]}×${p.itemSize[1]}, container: ${p.container} · fields: ${p.fields.slice(0, 8).join(', ')}${p.varying.length ? ` (varying: ${p.varying.slice(0, 6).join(', ')})` : ''}`);
    L.push('', 'The extracted item data is in `structure/patterns.json`.', '');
  }
  const withStates = inter.filter((i) => i.states).length, withHandlers = inter.filter((i) => i.handlers || i.listeners || i.inlineHandlers).length;
  L.push('## Behaviour', '', `- ${inter.length} interactive elements; ${withStates} have hover/focus/active styles, ${withHandlers} have captured handlers (structure/interactions.json).`);
  if (ser.reveals.length) L.push(`- ${ser.reveals.length} elements are scroll-revealed (hidden until scrolled into view). The mirror stores them in their revealed state; before/after classes are in design/animations.json.`);
  if (k.anims && k.anims.length) L.push(`- ${k.anims.length} running animations/transitions captured with keyframes (design/animations.json).`);
  L.push(`- Inline event handlers stripped from the mirror: ${ser.stats.handlers}. Scripts on the page: ${ser.scripts.length}.`, '');
  if (viewports && viewports.length) L.push('## Other viewports', '', ...viewports.map((v) => `- ${v.width}px: \`screens/w${v.width}.png\`, layout in \`design/outline-w${v.width}.txt\``), '');
  if (warnings.length) L.push('## Caveats', '', ...warnings.map((w) => '- ' + w), '');

  const m = k.mode || { kind: 'none' }, src = m.srcStack || 'no detectable framework';
  const perSection = (tw) => `open \`sections/NN/screenshot.png\`, then port \`fragment.html\` using ${tw ? '`tailwind.txt` (styles already as utility classes, exact pixels)' : '`styles.css` (only the rules that apply there)'} and \`outline.txt\` (boxes). Keep the exact text and measurements.`;
  L.push('## Rebuilding this (instructions for Claude)', '');
  if (m.kind === 'codebase') {
    const p = m.profile, tw = p.frontend && p.frontend.styling.kind === 'Tailwind CSS';
    L.push(`**Target: the codebase this was captured from, \`${p.name}\`, written in ITS stack and conventions: ${m.stack}.**`,
      `The source site's own stack (${src}) is not copied. That happens only when the user explicitly asks for it (\`pilot clone --source-stack\`).`, '',
      '1. Read `PORT.md` in this folder first: it maps this page onto the codebase (route file, shared components to reuse, theme tokens, which recorded API routes already exist and which are missing).',
      p.rules.length ? `2. Read the codebase's own rules (${p.rules.map((r) => '`' + r.file + '`').join(', ')}). Where they disagree with this kit, they win.` : '2. Read a few neighbouring files of the kind you are about to write and follow their patterns exactly.',
      '3. Build section by section: ' + perSection(tw) + ' Use the codebase\'s existing components, tokens, icon system and data layer; never paste the mirror\'s markup or CSS wholesale.',
      '4. Data comes from the API, never hard-coded: implement missing endpoints from the recorded shapes in `api/calls/` (work from the capture, do not guess), and feed repeated items (`structure/patterns.json`) from them.',
      '5. Match behaviour and semantics too: `structure/interactions.json`, `design/states.css`, and the accessibility tree in `structure/a11y.txt`.',
      '6. Check with `pilot verify <this folder> <dev URL of the page>` and `pilot contract <this folder>`; fix what they list. Follow the codebase\'s rules about when such checks run.',
      '7. Everything in this kit was captured from a real signed-in session: keep shapes, never copy personal values into code, seeds, tests or docs.', '');
  } else if (m.kind === 'source') {
    L.push(`**Target: a project in the source site's own stack (${src}), because \`--source-stack\` was requested.**`, '',
      '1. Look at `screens/full.png`, read `design/tokens.md` and this file. Every size, colour and font is already measured: do not estimate by eye.',
      code && code.recovered ? '2. Read `code/SOURCES.md` and the files under `code/sources/`: this is the site\'s real source. Reuse its component structure, routing and logic.' : '2. Take component boundaries from `structure/components.txt` and `structure/patterns.json`; routes and endpoints from `structure/routes.json` and `code/intel.json`.',
      '3. Build section by section: ' + perSection(/tailwind/i.test(src)),
      '4. Wire behaviour from `structure/interactions.json` and `design/states.css`' + (api ? '; fetch data from the endpoints in `api/API.md` (`node serve.mjs` answers them with the recorded data).' : '.'),
      '5. Run `pilot verify <this folder> <your dev URL>` and fix what it lists until it passes.', '');
  } else {
    L.push('No codebase was found where this was captured, so there is nothing to adapt to. Do not ask which stack to use:',
      '- if the user named one, use it;', `- otherwise \`mirror/\` already is the exact static copy; for clean editable code use ${/react|vue|svelte|next|nuxt|angular/i.test(src) ? `the source's stack (${src})` : 'plain HTML/CSS/JS'}.`, '',
      '1. Look at `screens/full.png`, read `design/tokens.md` and this file. Every size, colour and font is already measured.',
      code && code.recovered ? '2. Read `code/SOURCES.md` and `code/sources/`: the site\'s real source.' : '2. Take component boundaries from `structure/components.txt` and `structure/patterns.json`.',
      '3. Build section by section: ' + perSection(/tailwind/i.test(src)),
      '4. Wire behaviour from `structure/interactions.json` and `design/states.css`' + (api ? '; data from `api/API.md` (`node serve.mjs` answers those paths).' : '.'),
      '5. Run `pilot verify <this folder> <your dev URL>` and fix what it lists until it passes.', '');
  }
  fs.writeFileSync(path.join(dir, 'BRIEF.md'), L.join('\n'));
}

function safeOrigin(u) { try { return new URL(u).origin; } catch { return ''; } }
