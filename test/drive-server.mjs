#!/usr/bin/env node
// Fixture for test/drive.sh: the things a driver has to get right on a real page.   node test/drive-server.mjs PORT
//   /        two controls with the same text, a button that is enabled late, one that is covered, a checkbox under its
//            label, a file input and a button that opens a chooser, a slider, a drag-and-drop list, the three dialogs,
//            a link to another origin, a form with validation rules
//   /xframe  a frame of another site (localhost instead of 127.0.0.1) at a fixed place, whose button and field tell the
//            page when they are used and when it is scrolled; an image; a long JSON answer (/api/long) fetched while
//            the page loads; tall enough to scroll
//   /overlay a page whose controls sit behind an open wizard's full-page backdrop, until Cancel closes it
//   /closed  a wizard inside a CLOSED shadow root (no script on the page can see into it) at a fixed place
//   /keys    a page that shows the last key pressed (with Shift), for function keys and the other named keys
//   /grid    a spreadsheet-like grid: a selected cell starts editing on a key press, ignores text inserted without
//            one, commits on Enter and moves down on ArrowDown, as Google Sheets does
//   /lagged  an editor that takes in what was typed a moment after the input event (updating a preview then) and
//            commits what it has on Enter, as a spreadsheet's formula bar does; and a short field with a long value
import http from 'node:http';
const PORT = Number(process.argv[2]) || 8965;
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Drive</title><style>
body{font:15px system-ui;margin:24px;width:900px} section{margin:14px 0;padding:10px;border:1px solid #ccc}
.cover{position:absolute;left:0;top:0;width:160px;height:40px;background:rgba(200,0,0,.3)}
.rel{position:relative;height:40px}
.sw{position:relative;display:inline-block} .sw input{position:absolute;opacity:0;width:100%;height:100%;margin:0} .sw span{display:inline-block;padding:6px 12px;background:#eee}
#track{position:relative;width:300px;height:20px;background:#ddd} #knob{position:absolute;left:0;top:0;width:20px;height:20px;background:#36c}
.card{width:120px;padding:8px;margin:4px;background:#eef;border:1px solid #99c} .zone{display:inline-block;vertical-align:top;width:160px;min-height:90px;border:2px dashed #999;margin-right:20px}
.err{color:#b00;font-size:13px}
</style></head><body>
<section id="same"><a href="#profile" id="who">Asha Rao</a> <button id="acct">Asha Rao</button> <span id="picked"></span></section>
<section><button id="late" disabled>Save draft</button> <span id="saved"></span></section>
<section class="rel"><button id="under">Hidden action</button><div class="cover" id="cover"></div><span id="underOut"></span></section>
<section><label class="sw"><input type="checkbox" id="news"><span>Send me news</span></label>
  <label><input type="radio" name="plan" value="free" checked> Free</label> <label><input type="radio" name="plan" value="pro"> Pro</label>
  <div role="switch" aria-checked="false" tabindex="0" id="dark">Dark mode</div></section>
<section><label for="cv">Resume</label> <input type="file" id="cv" accept=".txt"> <span id="cvOut"></span>
  <button id="pick">Add photos</button> <span id="pickOut"></span></section>
<section><div id="track"><div id="knob"></div></div> <span id="val">0</span></section>
<section><div class="zone" id="todo"><div class="card" draggable="true" id="c1">Write tests</div></div><div class="zone" id="done"></div></section>
<section><button id="al">Show alert</button> <button id="cf">Delete account</button> <button id="pr">Rename</button> <span id="dlg"></span></section>
<section><a id="away" href="http://localhost:${PORT}/elsewhere">Partner site</a> <a id="gated" href="/step/5" onclick="return false">Step 5</a></section>
<section><form id="f" novalidate>
  <label>Email <input name="email" type="email" required id="email"></label> <span class="err" id="eEmail"></span><br>
  <label>Age <input name="age" type="number" min="18" max="99" id="age"></label> <span class="err" id="eAge"></span><br>
  <label>Pin code <input name="pin" required pattern="[0-9]{6}" maxlength="6" id="pin" placeholder="6 digits"></label> <span class="err" id="ePin"></span><br>
  <label>City <select name="city" id="city" required><option value="">Choose</option><option value="blr">Bangalore</option><option value="del">Delhi</option></select></label><br>
  <button id="go">Create account</button> <span id="ok"></span></form></section>
<script>
var $ = function (id) { return document.getElementById(id); };
$('who').onclick = function (e) { e.preventDefault(); $('picked').textContent = 'link'; };
$('acct').onclick = function () { $('picked').textContent = 'button'; };
setTimeout(function () { $('late').disabled = false; }, 1200);
$('late').onclick = function () { $('saved').textContent = 'draft saved'; };
$('under').onclick = function () { $('underOut').textContent = 'under clicked'; };
$('cover').onclick = function () { $('underOut').textContent = 'cover clicked'; };
$('dark').onclick = function () { this.setAttribute('aria-checked', this.getAttribute('aria-checked') !== 'true'); };
$('cv').onchange = function () { $('cvOut').textContent = 'resume: ' + [].map.call(this.files, function (f) { return f.name + ' ' + f.size; }).join(','); };
$('pick').onclick = function () { var i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.onchange = function () { $('pickOut').textContent = 'photos: ' + i.files.length; }; i.click(); };
var down = false; $('knob').onpointerdown = function (e) { down = true; e.preventDefault(); };
window.onpointermove = function (e) { if (!down) return; var x = Math.max(0, Math.min(280, e.clientX - $('track').getBoundingClientRect().left - 10)); $('knob').style.left = x + 'px'; $('val').textContent = Math.round(x / 2.8); };
window.onpointerup = function () { down = false; };
$('c1').ondragstart = function (e) { e.dataTransfer.setData('text/plain', 'c1'); };
$('done').ondragover = function (e) { e.preventDefault(); };
$('done').ondrop = function (e) { e.preventDefault(); this.appendChild($(e.dataTransfer.getData('text/plain'))); };
$('al').onclick = function () { alert('Saved!'); $('dlg').textContent = 'alert closed'; };
$('cf').onclick = function () { $('dlg').textContent = confirm('Delete your account?') ? 'deleted' : 'kept'; };
$('pr').onclick = function () { $('dlg').textContent = 'name: ' + prompt('New name?', 'Asha'); };
function validate() {
  var e = $('email'), a = $('age'), p = $('pin');
  $('eEmail').textContent = !e.value ? 'Email is required' : e.validity.typeMismatch ? 'Enter a valid email address' : '';
  $('eAge').textContent = a.value && (a.value < 18 || a.value > 99) ? 'Age must be between 18 and 99' : '';
  $('ePin').textContent = !p.value ? 'Pin code is required' : !/^[0-9]{6}$/.test(p.value) ? 'Pin code must be 6 digits' : '';
  return !$('eEmail').textContent && !$('eAge').textContent && !$('ePin').textContent && $('city').value;
}
['email', 'age', 'pin'].forEach(function (id) { $(id).addEventListener('blur', validate); });
$('f').onsubmit = function (ev) { ev.preventDefault(); if (validate()) { fetch('/api/signup', { method: 'POST', body: new FormData(this) }).then(function () { $('ok').textContent = 'Account created'; }); } };
</script></body></html>`;
const xframe = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Frames</title><style>body{margin:0;font:15px system-ui}
iframe{position:absolute;left:100px;top:200px;width:300px;height:160px;border:0}</style></head><body>
<p id="xstatus">waiting</p><img src="/img/dot.svg" alt="dot" width="10" height="10">
<iframe title="Partner widget" src="http://localhost:${PORT}/inner"></iframe><div style="height:2400px"></div>
<script>addEventListener('message', function (e) { document.getElementById('xstatus').textContent = String(e.data); }); fetch('/api/long').then(function (r) { return r.json(); });</script></body></html>`;
const inner = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Partner</title><style>body{margin:0;background:#f4f4ff}
button{position:absolute;left:20px;top:20px;width:120px;height:40px} input{position:absolute;left:20px;top:80px;width:200px;height:30px;box-sizing:border-box}</style></head><body>
<button id="connect">Connect</button><input id="q" aria-label="Search apps"><div style="height:1400px"></div>
<script>document.getElementById('connect').onclick = function () { parent.postMessage('connected', '*'); };
addEventListener('scroll', function () { parent.postMessage('scrolled:' + Math.round(scrollY), '*'); });
document.getElementById('q').oninput = function () { parent.postMessage('typed:' + this.value, '*'); };</script></body></html>`;
const LONG = JSON.stringify({ items: Array.from({ length: 60 }, (_, i) => ({ id: i + 1, name: 'Item number ' + (i + 1), note: 'invented fixture data' })), end: 'END-OF-BODY' });
const overlay = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Overlay</title><style>body{margin:0;font:15px system-ui}
nav{padding:12px;display:flex;gap:8px} #backdrop{position:fixed;inset:0;background:rgba(0,0,0,.4)}
#wizard{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:360px;padding:20px;background:#fff}</style></head><body>
<nav><button id="home">Home</button><button id="widgets">Widgets</button><a href="#docs">Docs</a><button>Help</button></nav><p id="out">-</p>
<div id="backdrop"></div><div id="wizard">New import <button id="next" disabled>Next</button> <button id="cancel">Cancel</button></div>
<script>document.getElementById('cancel').onclick = function () { document.getElementById('backdrop').remove(); document.getElementById('wizard').remove(); };
document.getElementById('home').onclick = function () { document.getElementById('out').textContent = 'home clicked'; };</script></body></html>`;
const closed = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Closed</title><style>body{margin:0;font:15px system-ui}
x-wizard{position:absolute;left:50px;top:120px}</style></head><body><p id="cstatus">waiting</p><x-wizard></x-wizard>
<script>customElements.define('x-wizard', class extends HTMLElement { constructor() { super(); const r = this.attachShadow({ mode: 'closed' });
r.innerHTML = '<style>:host{display:block;width:320px;height:160px;background:#eef} h3{margin:0;padding:10px;font-size:15px}</style><h3>Where were these reviews collected originally?</h3><label><input type="radio" name="w"> Online store</label><button style="position:absolute;left:20px;top:110px;width:100px;height:30px">Next</button>';
r.querySelector('button').onclick = function () { document.getElementById('cstatus').textContent = 'next clicked'; }; } });</script></body></html>`;
let posts = 0;
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/signup') { posts++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  if (u.pathname === '/posts') { res.writeHead(200); return res.end(String(posts)); }
  if (u.pathname === '/api/long') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(LONG); }
  if (u.pathname === '/img/dot.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5"/></svg>'); }
  if (u.pathname === '/grid') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end('<!doctype html><html lang="en"><title>Grid</title><div id="grid" role="grid" tabindex="0" aria-label="Cells" style="width:400px;height:120px;border:1px solid #888"></div><p id="out">nothing committed</p><script>var buf = null, g = document.getElementById("grid"); g.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); document.getElementById("out").textContent = "committed:" + (buf || ""); buf = null; return; } if (e.key === "ArrowDown") { document.getElementById("out").textContent = "moved down, editing stopped at:" + (buf || ""); buf = null; return; } if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); buf = (buf || "") + e.key; } });</script></html>'); }
  if (u.pathname === '/lagged') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end('<!doctype html><html lang="en"><title>Lagged editor</title><div id="ed" contenteditable="true" role="textbox" aria-label="Formula" style="border:1px solid #888;min-height:24px;width:600px"></div><p id="preview"></p><input id="t" aria-label="Words" style="width:160px" value="abcdefghijklmnopqrstuvwxyz0123456789"><p id="out">nothing committed</p><script>var model = "", ed = document.getElementById("ed"); ed.addEventListener("input", function () { setTimeout(function () { model = ed.textContent; document.getElementById("preview").textContent = model; }, 120); }); ed.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); document.getElementById("out").textContent = "committed:" + model; } });</script></html>'); }
  if (u.pathname === '/keys') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end('<!doctype html><html lang="en"><title>Keys</title><p id="k">none</p><script>addEventListener("keydown", function (e) { e.preventDefault(); document.getElementById("k").textContent = (e.shiftKey ? "Shift+" : "") + e.key + " " + e.keyCode; });</script></html>'); }
  if (u.pathname === '/closed') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(closed); }
  if (u.pathname === '/overlay') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(overlay); }
  if (u.pathname === '/xframe' || u.pathname === '/inner') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(u.pathname === '/xframe' ? xframe : inner); }
  const body = u.pathname === '/' ? page : u.pathname === '/elsewhere' ? '<!doctype html><title>Elsewhere</title><h1>Another site</h1>' : null;
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body || 'not found');
}).listen(PORT, '127.0.0.1');
