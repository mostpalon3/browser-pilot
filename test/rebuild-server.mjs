#!/usr/bin/env node
// Fixture for test/rebuild.sh: one small site holding every construct a generated page used to get wrong, and the
// kinds of hidden state a rebuild has to open by itself.   node test/rebuild-server.mjs PORT
//   /          a body that scrolls the viewport (html, body { height: 100% } + overflow on body), text cut after two
//              lines, a table whose cells are middle-aligned inside baseline rows, a font this route loads,
//              a menu its script inserts on click, one it inserts on hover, a dialog with a backdrop, two tabs
//   /other     names the same font family but never loads it (so it shows the fallback)
//   /item/N    a parameterised page
import http from 'node:http';
const PORT = Number(process.argv[2]) || 8963;
const LONG = 'Clinics near you, open today. Book a visit in two taps, see fees up front, read what patients said, and get reminders before your appointment so nothing is missed along the way.';
const home = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clinic finder</title><style>
@font-face{font-family:Brand;src:local("Courier New"),local("Courier")}
html,body{height:100%}
html{background:#e8ecf8}
body{margin:0;overflow-x:hidden;overflow-y:auto;font:16px Brand,Georgia,serif;color:#222}
header{display:flex;gap:24px;padding:16px;background:#fff;position:relative}
.item{cursor:pointer;position:relative;padding:6px 10px}
.panel{position:absolute;top:36px;left:0;background:#fff;border:1px solid #bbb;padding:12px;width:240px;z-index:5}
main{padding:24px 40px}
.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;width:300px;background:#fff}
table{border-collapse:collapse;margin:16px 0;background:#fff}
tbody,tr{vertical-align:baseline}
td{vertical-align:middle;border:1px solid #999;padding:4px 8px}
.tall{display:inline-block;height:60px;width:10px;background:#c33;vertical-align:top}
.tabs{display:flex;gap:8px;margin-top:16px}
.tab{cursor:pointer;padding:6px 10px;border:1px solid #999;background:#fff}
.pane{padding:12px;border:1px solid #999;width:400px;background:#fff}
.backdrop{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.4);z-index:20}
.dialog{position:fixed;top:120px;left:200px;width:320px;background:#fff;padding:20px;border:2px solid #333;z-index:21}
.wide{width:300vw;height:4px;background:#ccd}
.spacer{height:1300px}
</style></head><body>
<header>
  <div class="item" id="prov">For Providers</div>
  <div class="item" id="more">More</div>
  <div class="item" id="help">Contact</div>
  <a href="/other">Other</a> <a href="/item/1">Item 1</a> <a href="/item/2">Item 2</a>
</header>
<main>
  <h1>Find a clinic</h1>
  <p class="clamp">${LONG}</p>
  <table><tbody><tr><td>Fee <span class="tall"></span></td><td>Open<br>today</td></tr></tbody></table>
  <div class="tabs" role="tablist"><div class="tab" role="tab" aria-selected="true" id="t1">Overview</div><div class="tab" role="tab" aria-selected="false" id="t2">Reviews</div></div>
  <div class="pane" id="p1">Overview of the clinic and its doctors</div><div class="pane" id="p2" hidden>Reviews written by patients</div>
  <div class="wide"></div><div class="spacer"></div><p>End of page</p>
</main>
<script>
var $ = function (id) { return document.getElementById(id); };
function panel(lines) { var p = document.createElement('div'); p.className = 'panel'; lines.forEach(function (t) { var d = document.createElement('div'); d.textContent = t; p.appendChild(d); }); return p; }
$('prov').addEventListener('click', function (e) { if (e.target !== this) return; var p = this.querySelector('.panel'); if (p) p.remove(); else this.appendChild(panel(['Clinic software', 'Doctor profile', 'Hospital listings'])); });
$('more').addEventListener('mouseenter', function () { if (!this.querySelector('.panel')) this.appendChild(panel(['Health articles', 'Medicine guide'])); });
$('more').addEventListener('mouseleave', function () { var p = this.querySelector('.panel'); if (p) p.remove(); });
function closeDialog() { document.querySelectorAll('.backdrop,.dialog').forEach(function (x) { x.remove(); }); }
$('help').addEventListener('click', function () {
  if (document.querySelector('.dialog')) return closeDialog();
  var b = document.createElement('div'); b.className = 'backdrop'; b.onclick = closeDialog;
  var d = document.createElement('div'); d.className = 'dialog'; d.setAttribute('role', 'dialog');
  d.innerHTML = '<h2>Contact support</h2><p>Write to us and we answer within a day.</p>';
  document.body.appendChild(b); document.body.appendChild(d);
});
document.addEventListener('keydown', function (e) { if (e.key !== 'Escape') return; closeDialog(); var p = $('prov').querySelector('.panel'); if (p) p.remove(); });
function tab(n) { $('p1').hidden = n !== 1; $('p2').hidden = n !== 2; $('t1').setAttribute('aria-selected', n === 1); $('t2').setAttribute('aria-selected', n === 2); }
$('t1').addEventListener('click', function () { tab(1); }); $('t2').addEventListener('click', function () { tab(2); });
</script></body></html>`;
const other = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Other</title><style>
body{margin:0;padding:24px 40px;font:16px Brand,Georgia,serif;color:#222;background:#fff}
</style></head><body><h1>Another page</h1><p>${LONG}</p><a href="/">Home</a></body></html>`;
const item = (n) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Item ${n}</title><style>body{margin:0;padding:24px 40px;font:16px Georgia,serif}</style></head><body><h1>Item ${n}</h1><p>Details of item ${n}.</p><a href="/">Home</a></body></html>`;
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), m = /^\/item\/(\d+)$/.exec(u.pathname);
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const body = u.pathname === '/' ? home : u.pathname === '/other' ? other : m ? item(m[1]) : null;
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body || '<!doctype html><h1>Not found</h1>');
}).listen(PORT, '127.0.0.1');
