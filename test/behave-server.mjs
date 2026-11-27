#!/usr/bin/env node
// Fixture for test/behave.sh: behaviour a rebuild has to carry over, beyond menus.   node test/behave-server.mjs PORT
//   /   a carousel moved by two nameless arrow <div>s and three dots (the active one highlighted), a second one that
//       plays by itself and loops over cloned slides, a search box that opens a panel when focused, a sign-up form
//       whose script shows a message under a field left empty or filled wrongly, and tabs with a highlighted one
import http from 'node:http';
const PORT = Number(process.argv[2]) || 8967;
const cards = (n, w) => Array.from({ length: n }, (_, i) => `<div class="card" style="width:${w}px">Card ${i + 1}</div>`).join('');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Behave</title><style>
body{font:15px Georgia,serif;margin:0;padding:24px;width:1000px;background:#fff;color:#222}
h2{font-size:18px;margin:18px 0 8px}
.car{position:relative;width:640px} .clip{overflow:hidden;width:600px;margin:0 20px} .track{display:flex;transition:transform .3s ease}
.card{flex:none;box-sizing:border-box;height:90px;padding:10px;background:#dde6ff;border:1px solid #88a}
.arrow{position:absolute;top:30px;width:18px;height:30px;background:#335;cursor:pointer} .arrow.l{left:0} .arrow.r{right:0} .arrow.off{background:#ccd;cursor:default}
.dots{display:flex;gap:6px;justify-content:center;margin-top:8px} .dots span{width:10px;height:10px;border-radius:5px;background:#bbb;cursor:pointer} .dots span.on{background:#235;width:22px}
.auto{width:300px;overflow:hidden} .auto .track{transition:transform .2s linear}
.search{position:relative;width:320px} .search input{width:300px;padding:8px;border:1px solid #888;font:inherit}
.sug{position:absolute;left:0;top:38px;width:318px;background:#fff;border:1px solid #888;padding:8px;z-index:4}
.sug b{display:block;margin-bottom:4px}
form label{display:block;margin:8px 0 2px} form input{padding:6px;border:1px solid #888;width:240px;font:inherit} form input.bad{border-color:#b00}
.err{color:#b00;font-size:13px;margin-top:2px}
.tabs{display:flex;gap:4px} .tab{padding:6px 12px;border:1px solid #888;background:#eee;cursor:pointer} .tab.on{background:#235;color:#fff;font-weight:bold}
.pane{border:1px solid #888;padding:10px;width:400px}
.spacer{height:500px}
</style></head><body>
<h1>Behave</h1>
<h2>Doctors</h2>
<div class="car" id="car"><div class="arrow l off" id="pv"></div><div class="clip"><div class="track" id="tr">${cards(6, 200)}</div></div><div class="arrow r" id="nx"></div>
  <div class="dots" id="dots"><span class="on"></span><span></span><span></span><span></span></div></div>
<h2>Stories</h2>
<div class="auto" id="auto"><div class="track" id="atr" style="transform:translateX(-300px)"><div class="card clone" style="width:300px">Story 3</div><div class="card" style="width:300px">Story 1</div><div class="card" style="width:300px">Story 2</div><div class="card" style="width:300px">Story 3</div><div class="card clone" style="width:300px">Story 1</div></div></div>
<h2>Search</h2>
<div class="search"><input id="q" placeholder="Search doctors, clinics" autocomplete="off"></div>
<h2>Sign up</h2>
<form id="f" novalidate>
  <label for="email">Email</label><input id="email" name="email" type="email" required><div id="eEmail"></div>
  <label for="mobile">Mobile number</label><input id="mobile" name="mobile" type="tel" required pattern="[0-9]{10}" maxlength="10"><div id="eMobile"></div>
  <p><button id="go">Create account</button> <span id="ok"></span></p>
</form>
<h2>Details</h2>
<div class="tabs" role="tablist"><div class="tab on" role="tab" aria-selected="true" id="t1">Overview</div><div class="tab" role="tab" aria-selected="false" id="t2">Fees</div></div>
<div class="pane" id="p1">Overview of the clinic</div><div class="pane" id="p2" hidden>Consultation fee is 500</div>
<div class="spacer"></div>
<script>
var $ = function (id) { return document.getElementById(id); };
var i = 0, max = 3;
function go(n) { i = Math.max(0, Math.min(max, n)); $('tr').style.transform = 'translateX(' + (-200 * i) + 'px)'; $('pv').classList.toggle('off', i === 0); $('nx').classList.toggle('off', i === max);
  [].forEach.call($('dots').children, function (d, k) { d.classList.toggle('on', k === i); }); }
$('nx').onclick = function () { go(i + 1); }; $('pv').onclick = function () { go(i - 1); };
[].forEach.call($('dots').children, function (d, k) { d.onclick = function () { go(k); }; });
var a = 1, hold = false;
$('auto').onmouseenter = function () { hold = true; }; $('auto').onmouseleave = function () { hold = false; };
setInterval(function () { if (hold) return; a++; var t = $('atr'); t.style.transition = ''; t.style.transform = 'translateX(' + (-300 * a) + 'px)';
  if (a === 4) setTimeout(function () { a = 1; t.style.transition = 'none'; t.style.transform = 'translateX(-300px)'; }, 260); }, 2000);
$('q').addEventListener('focus', function () { if (document.querySelector('.sug')) return; var p = document.createElement('div'); p.className = 'sug'; p.innerHTML = '<b>Popular searches</b><div>Dentist</div><div>Dermatologist</div><div>General physician</div>'; this.parentNode.appendChild(p); });
$('q').addEventListener('blur', function () { var p = document.querySelector('.sug'); if (p) p.remove(); });
function show(id, input, msg) { var box = $(id); box.innerHTML = msg ? '<div class="err">' + msg + '</div>' : ''; input.classList.toggle('bad', !!msg); return !msg; }
function vEmail() { var e = $('email'); return show('eEmail', e, !e.value ? 'Please enter your email' : !/^[^@ ]+@[^@ ]+\\.[a-z]+$/.test(e.value) ? 'That email address is not valid' : ''); }
function vMobile() { var m = $('mobile'); return show('eMobile', m, !m.value ? 'Please enter your mobile number' : !/^[0-9]{10}$/.test(m.value) ? 'Mobile number must be 10 digits' : ''); }
$('email').addEventListener('blur', vEmail); $('mobile').addEventListener('blur', vMobile);
$('f').onsubmit = function (ev) { ev.preventDefault(); var a = vEmail(), b = vMobile(); if (a && b) fetch('/api/signup', { method: 'POST', body: 'x' }).then(function () { $('ok').textContent = 'Account created'; }); };
function tab(n) { $('p1').hidden = n !== 1; $('p2').hidden = n !== 2; ['t1', 't2'].forEach(function (id, k) { $(id).classList.toggle('on', k + 1 === n); $(id).setAttribute('aria-selected', k + 1 === n); }); }
$('t1').onclick = function () { tab(1); }; $('t2').onclick = function () { tab(2); };
</script></body></html>`;
let posts = 0;
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/signup') { posts++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  if (u.pathname === '/posts') { res.writeHead(200); return res.end(String(posts)); }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(u.pathname === '/' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(u.pathname === '/' ? page : 'not found');
}).listen(PORT, '127.0.0.1');
