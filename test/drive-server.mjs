#!/usr/bin/env node
// Fixture for test/drive.sh: the things a driver has to get right on a real page.   node test/drive-server.mjs PORT
//   /        two controls with the same text, a button that is enabled late, one that is covered, a checkbox under its
//            label, a file input and a button that opens a chooser, a slider, a drag-and-drop list, the three dialogs,
//            a link to another origin, a form with validation rules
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
<section><a id="away" href="http://localhost:${PORT}/elsewhere">Partner site</a></section>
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
let posts = 0;
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/signup') { posts++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  if (u.pathname === '/posts') { res.writeHead(200); return res.end(String(posts)); }
  const body = u.pathname === '/' ? page : u.pathname === '/elsewhere' ? '<!doctype html><title>Elsewhere</title><h1>Another site</h1>' : null;
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body || 'not found');
}).listen(PORT, '127.0.0.1');
