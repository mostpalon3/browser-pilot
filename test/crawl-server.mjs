#!/usr/bin/env node
// Fixture site for test/crawl.sh: a few routes, a route that redirects to another origin (a "sign-in"), and a switch
// that takes the site offline, so the crawl's behaviour when the connection fails can be tested.
//   node test/crawl-server.mjs PORT        site on PORT, the other origin on PORT+1, the controls on PORT+2
import http from 'node:http';

const PORT = Number(process.argv[2]) || 8951, hits = {}, sockets = new Set();
let plan = null, pages = 0, site = null;
const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:16px sans-serif;margin:0}nav{display:flex;gap:16px;padding:16px;background:#eee}main{padding:32px}.card{border:1px solid #ccc;padding:16px;margin:8px 0}</style></head><body>
<nav><a href="/">Home</a><a href="/about">About</a><a href="/shop/kettle/details">Kettle</a><a href="/shop/teapot/details">Teapot</a><a href="/shop/mug/details">Mug</a>
<a href="/account/orders?id=1">Order 1</a><a href="/account/orders?id=2">Order 2</a><a href="/account/orders?id=3">Order 3</a><a href="/logout">Log out</a><a href="/files/sitemap-1.xml.gz">Sitemap</a><a href="/gone">Gone</a></nav>
<main>${body}</main></body></html>`;
const product = (n) => page(n, `<h1>${n}</h1><div class="card"><p>A very good ${n.toLowerCase()}.</p><button>Add to basket</button></div><div class="card"><h2>Details</h2><ul><li>Weight</li><li>Colour</li></ul></div>`);

function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  hits[u.pathname] = (hits[u.pathname] || 0) + 1;
  const html = (code, body) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(body); };
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (req.method === 'GET' && u.pathname !== '/') { pages++; if (plan && pages > plan.after) { const ms = plan.ms; plan = null; down(ms); return req.socket.destroy(); } }
  if (u.pathname === '/') return html(200, page('Shop', '<h1>Shop</h1><p>Welcome.</p>'));
  if (u.pathname === '/about') return html(200, page('About', '<h1>About us</h1><table><tr><td>Founded</td><td>2020</td></tr></table><form><input name="q"><select><option>a</option></select></form>'));
  const m = /^\/shop\/(\w+)\/details$/.exec(u.pathname);
  if (m) return html(200, product(m[1][0].toUpperCase() + m[1].slice(1)));
  if (u.pathname === '/account/orders') { res.writeHead(302, { location: `http://127.0.0.1:${PORT + 1}/login` }); return res.end(); }
  if (u.pathname === '/gone') return html(404, page('Not found', '<h1>404</h1>'));
  html(200, page('Other', '<h1>Other</h1>'));
}
function up() { site = http.createServer(handle); site.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); }); site.listen(PORT, '127.0.0.1'); }
function down(ms) { for (const s of sockets) s.destroy(); site.close(); site = null; if (ms > 0) setTimeout(() => { if (!site) up(); }, ms); }
up();
http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>Sign in</h1>'); }).listen(PORT + 1, '127.0.0.1');
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), ok = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/hits') return ok(hits);
  if (u.pathname === '/reset') { for (const k of Object.keys(hits)) delete hits[k]; pages = 0; plan = null; if (!site) up(); return ok({}); }
  if (u.pathname === '/plan') { pages = 0; plan = { after: Number(u.searchParams.get('after')), ms: Number(u.searchParams.get('ms')) }; return ok(plan); }   // go offline after N page loads, for ms (0 = until /reset)
  ok({});
}).listen(PORT + 2, '127.0.0.1');
