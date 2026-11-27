#!/usr/bin/env node
// Fixture for test/states.sh: a header whose menus are plain <div>s (no ARIA, no <button>), one opened by a click
// handler and one by :hover, plus a button that arrives late. `?dead=1` serves the same page with nothing wired,
// which is what a rebuild looks like before its menus are connected.   node test/states-server.mjs PORT
import http from 'node:http';
const PORT = Number(process.argv[2]) || 8961;
const page = (dead) => `<!doctype html><html><head><meta charset="utf-8"><title>Clinic</title><style>
body{font:16px sans-serif;margin:0}
.bar{display:flex;gap:24px;padding:16px;background:#f3f3f3;position:relative}
.item{cursor:pointer;position:relative;padding:6px 10px}
.panel{display:none;position:absolute;top:36px;left:0;background:#fff;border:1px solid #bbb;padding:12px;width:240px;z-index:5}
.panel.open{display:block}
${dead ? '' : '.hov:hover .panel{display:block}'}
main{padding:40px} h1{margin:0 0 12px}
</style></head><body>
<div class="bar">
  <div class="item" id="prov">For Providers<div class="panel"><div>Clinic software</div><div>Doctor profile</div><div>Hospital listings</div></div></div>
  <div class="item hov" id="help">Security and help<div class="panel"><div>Data security</div><div>Contact support</div></div></div>
  <a href="/about">About</a>
</div>
<main><h1>Find a clinic</h1><p>Search by name or area.</p><div id="late"></div></main>
<script>
${dead ? '' : `document.getElementById('prov').addEventListener('click', function () { this.querySelector('.panel').classList.toggle('open'); });
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') document.querySelectorAll('.panel.open').forEach(function (p) { p.classList.remove('open'); }); });`}
setTimeout(function () { var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Late button'; b.onclick = function () { var p = document.createElement('p'); p.id = 'done'; p.textContent = 'Late button pressed'; document.querySelector('main').appendChild(p); }; document.getElementById('late').appendChild(b); }, 1800);
</script></body></html>`;
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(u.pathname === '/about' ? '<h1>About</h1>' : page(u.searchParams.has('dead')));
}).listen(PORT, '127.0.0.1');
