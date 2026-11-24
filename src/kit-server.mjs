#!/usr/bin/env node
// Runs a Browser Pilot clone kit locally. No dependencies; a copy of this file lives in every kit as serve.mjs.
//
//   node serve.mjs                 static mirror (pixel-exact copy) + recorded API answers for a rebuild to call
//   node serve.mjs --replay        the ORIGINAL app, replayed offline from the recorded network traffic
//   node serve.mjs --replay --live as above, but anything that was not recorded falls through to the real site
//   --port 4173
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--port');
const KIT = path.resolve(pos[0] || path.dirname(fileURLToPath(import.meta.url)));
const MIRROR = fs.existsSync(path.join(KIT, 'mirror')) ? path.join(KIT, 'mirror') : KIT;   // a site clone / flow has no single mirror
const REPLAY = flag('replay'), LIVE = flag('live');
const PORT = Number(opt('port', process.env.PORT || 4173));

const MIME = { html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', map: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', xml: 'application/xml', pdf: 'application/pdf', wasm: 'application/wasm', vtt: 'text/vtt' };
const mimeOf = (f) => MIME[path.extname(f).slice(1).toLowerCase()] || 'application/octet-stream';
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const sha = (s) => crypto.createHash('sha1').update(s || '').digest('hex').slice(0, 12);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'cache-control': 'no-store' };

const api = readJson(path.join(KIT, 'api', 'index.json'), { calls: [] });
const replay = REPLAY ? readJson(path.join(KIT, 'replay', 'index.json'), null) : null;
if (REPLAY && !replay) { console.error('This kit has no replay archive. Capture it with:  pilot clone --reload'); process.exit(1); }
const ORIGIN = replay ? replay.origin : api.origin || '';

const BUSTER = /^(_|t|ts|v|cb|rnd|rand|random|nocache|cachebust(er)?|timestamp|_t|_ts|__t)$/i;
const qKey = (search) => [...new URLSearchParams(search)].filter(([k, v]) => !BUSTER.test(k) && !/^\d{10,13}$/.test(v)).map(([k, v]) => k + '=' + v).sort();
const gqlName = (body) => { try { const j = JSON.parse(body); const o = Array.isArray(j) ? j[0] : j; return o && (o.operationName || (/(?:query|mutation)\s+(\w+)/.exec(o.query || '') || [])[1]) || null; } catch { return null; } };

function makeIndex(entries, urlOf, methodOf) {
  const exact = new Map(), byPath = new Map();
  for (const e of entries) {
    let u; try { u = new URL(urlOf(e)); } catch { continue; }
    const m = methodOf(e);
    for (const [map, k] of [[exact, m + ' ' + u.href.split('#')[0]], [byPath, m + ' ' + u.origin + u.pathname], [byPath, m + ' ' + u.pathname]]) { if (!map.has(k)) map.set(k, []); map.get(k).push(e); }
  }
  return { exact, byPath };
}
function choose(list, body, opOf, hashOf, statusOf) {
  if (!list || !list.length) return null;
  if (body) {
    const h = sha(body), byHash = list.find((e) => hashOf(e) === h);
    if (byHash) return byHash;
    const op = gqlName(body), byOp = op && list.find((e) => opOf(e) === op);
    if (byOp) return byOp;
    if (op) return null;                       // a different GraphQL operation was not recorded: do not answer with the wrong one
  }
  return list.find((e) => statusOf(e) >= 200 && statusOf(e) < 300) || list[0];
}
function lookup(idx, method, url, body, f) {
  let u; try { u = new URL(url); } catch { return null; }
  const hit = choose(idx.exact.get(method + ' ' + u.href.split('#')[0]), body, f.op, f.hash, f.status);
  if (hit) return hit;
  const cands = idx.byPath.get(method + ' ' + u.origin + u.pathname) || idx.byPath.get(method + ' ' + u.pathname);
  if (!cands) return null;
  const want = qKey(u.search);
  let best = [], score = -1;
  for (const e of cands) {
    const have = new Set(qKey(new URL(f.url(e)).search));
    const s = want.filter((k) => have.has(k)).length - Math.abs(have.size - want.length) * 0.01;
    if (s > score) { score = s; best = [e]; } else if (s === score) best.push(e);
  }
  return choose(best, body, f.op, f.hash, f.status);
}

const rF = { url: (e) => e.u, op: (e) => e.op, hash: (e) => e.bh, status: (e) => e.s };
const aF = { url: (e) => e.url, op: (e) => e.op, hash: (e) => e.bodyHash, status: (e) => e.status };
const rIdx = replay ? makeIndex(replay.entries, rF.url, (e) => e.m) : null;
const aIdx = makeIndex(api.calls || [], aF.url, (e) => e.method);

const BOOT = (storage) => `<script data-bp-replay>(function(){var s=${JSON.stringify(storage || null)};
if(s&&!sessionStorage.getItem('__bp_restored')){try{for(var k in s.local)localStorage.setItem(k,s.local[k]);for(var j in s.session)sessionStorage.setItem(j,s.session[j]);(s.cookie||'').split(';').forEach(function(c){if(c.trim())document.cookie=c.trim()+';path=/'});}catch(e){}sessionStorage.setItem('__bp_restored','1');}
if('serviceWorker' in navigator&&!navigator.serviceWorker.controller){try{window.stop()}catch(e){}
navigator.serviceWorker.register('/__bp/sw.js',{scope:'/'}).then(function(){return navigator.serviceWorker.ready}).then(function(){location.reload()});}})();</script>`;

const SW = `// Browser Pilot replay worker: answers every cross-origin request from the recorded archive.
const LIVE = ${LIVE ? 'true' : 'false'};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request, u = new URL(req.url);
  if (u.origin === location.origin || !/^https?:$/.test(u.protocol)) return;
  e.respondWith((async () => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.clone().text().catch(() => '');
    const r = await fetch('/__bp/r?m=' + req.method + '&u=' + encodeURIComponent(req.url), { method: 'POST', body });
    if (r.status !== 599) return r;
    return LIVE ? fetch(req) : new Response('', { status: 404, statusText: 'Not in replay archive' });
  })());
});`;

function sendReplay(res, entry, { inject } = {}, hops = 0) {
  if (entry.loc && entry.s >= 300 && entry.s < 400 && hops < 6) {
    let next = null;
    try { next = lookup(rIdx, 'GET', new URL(entry.loc, entry.u).href, '', rF); } catch {}
    if (next) return sendReplay(res, next, { inject }, hops + 1);
  }
  let buf = Buffer.alloc(0);
  if (entry.f) { try { buf = fs.readFileSync(path.join(KIT, entry.f)); } catch {} }
  let type = entry.mime || 'application/octet-stream';
  if (inject && /html/i.test(type)) {
    let html = buf.toString('utf8').replace(/<meta[^>]+http-equiv=["']?content-security-policy[^>]*>/gi, '');
    const boot = BOOT(readJson(path.join(KIT, 'replay', 'storage.json'), null));
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + boot) : boot + html;
    buf = Buffer.from(html); type = 'text/html; charset=utf-8';
  } else if (/^(text\/|application\/(json|javascript|xml))/i.test(type) && !/charset/i.test(type)) type += '; charset=utf-8';
  const status = entry.s >= 300 && entry.s < 400 ? 200 : entry.s || 200;
  res.writeHead(status === 204 || status === 304 ? 200 : status, { 'content-type': type, 'service-worker-allowed': '/', ...CORS });
  res.end(buf);
}

function sendFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, CORS); return res.end('not found'); }
    res.writeHead(200, { 'content-type': mimeOf(file), 'content-length': st.size, ...CORS });
    fs.createReadStream(file).pipe(res);
  });
}
const inside = (root, p) => { const f = path.join(root, p); return f === root || f.startsWith(root + path.sep) ? f : null; };

function sendApi(res, call) {
  const rec = readJson(path.join(KIT, call.file), null);
  if (!rec) { res.writeHead(500, CORS); return res.end('{}'); }
  const r = rec.response || {};
  const body = r.base64 ? Buffer.from(r.base64, 'base64') : Buffer.from(r.body !== undefined ? (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) : '');
  res.writeHead(r.status && r.status !== 304 && r.status !== 204 ? r.status : 200, { 'content-type': r.mime || 'application/json', 'x-browser-pilot': 'recorded #' + call.n, ...CORS });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (u.pathname.startsWith('/__kit/')) { const f = inside(KIT, decodeURIComponent(u.pathname.slice(7))); return f ? sendFile(res, fs.existsSync(f) && fs.statSync(f).isDirectory() ? path.join(f, 'index.html') : f) : (res.writeHead(403), res.end()); }

    if (REPLAY) {
      if (u.pathname === '/__bp/sw.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'service-worker-allowed': '/', 'cache-control': 'no-store' }); return res.end(SW); }
      if (u.pathname === '/__bp/r') {
        const hit = lookup(rIdx, u.searchParams.get('m') || 'GET', u.searchParams.get('u') || '', body, rF);
        if (!hit) { res.writeHead(599, CORS); return res.end(); }
        return sendReplay(res, hit);
      }
      const nav = req.headers['sec-fetch-mode'] === 'navigate' || (/text\/html/.test(req.headers.accept || '') && req.method === 'GET');
      if (u.pathname === '/' && nav && new URL(replay.pageUrl).pathname !== '/') { const p = new URL(replay.pageUrl); res.writeHead(302, { location: p.pathname + p.search }); return res.end(); }
      let hit = lookup(rIdx, req.method, ORIGIN + u.pathname + u.search, body, rF);
      if (!hit && nav) hit = lookup(rIdx, 'GET', replay.pageUrl, '', rF);       // client-side routes: hand the app its shell
      if (hit) return sendReplay(res, hit, { inject: nav });
      if (LIVE) { res.writeHead(307, { location: ORIGIN + u.pathname + u.search, ...CORS }); return res.end(); }
      res.writeHead(404, { 'content-type': 'text/plain', ...CORS }); return res.end('Not in replay archive: ' + req.method + ' ' + u.pathname);
    }

    let rel = decodeURIComponent(u.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = inside(MIRROR, rel);
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(res, file);
    for (const alt of [rel.replace(/\/$/, '') + '/index.html', rel + '.html']) { const af = inside(MIRROR, alt); if (af && fs.existsSync(af) && fs.statSync(af).isFile()) return sendFile(res, af); }   // clean URLs of a static scaffold
    const call = lookup(aIdx, req.method, 'http://x' + u.pathname + u.search, body, aF);
    if (call) return sendApi(res, call);
    if (u.pathname === '/__api') { res.writeHead(200, { 'content-type': 'application/json', ...CORS }); return res.end(JSON.stringify((api.calls || []).map((c) => ({ n: c.n, method: c.method, url: c.url, status: c.status, op: c.op })), null, 1)); }
    res.writeHead(404, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ error: 'not found', hint: 'GET /__api lists the recorded API calls this server can answer' }));
  } catch (e) { try { res.writeHead(500, CORS); res.end(String(e.message || e)); } catch {} }
});
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try: --port ${PORT + 1}` : e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => {
  const p = server.address().port;
  console.log('LISTENING ' + p);
  console.log(REPLAY ? `Replaying ${replay.pageUrl}\n  http://localhost:${p}${new URL(replay.pageUrl).pathname}   (${replay.entries.length} recorded responses${LIVE ? ', live fallback on' : ', fully offline'})`
    : `Mirror of ${api.pageUrl || path.basename(KIT)}\n  http://localhost:${p}/   (${(api.calls || []).length} recorded API calls answerable; list at /__api)`);
});
