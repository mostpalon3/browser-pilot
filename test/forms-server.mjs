#!/usr/bin/env node
// Fixture for test/forms.sh: a four-step application wizard that holds the form constructs a driver gets wrong, and a
// server that records exactly what was submitted, so a test can compare it with what it typed.
//   node test/forms-server.mjs PORT
//   /                 the wizard
//   /frame            the address form shown inside an iframe on step 3
//   POST /api/apply   the final submit (JSON); recorded
//   GET  /__received  everything POSTed so far, as JSON        POST /__reset  forget it
//   /rebuild/NAME     the same wizard with one thing built wrong, for test/flow.sh (see VARIANTS): what a rebuild
//                     that "looks right" typically gets wrong. /rebuild/good is the wizard unchanged.
// Step 1  nested fieldsets, a radio that reveals a nested group, a select that fills another select, validation
// Step 2  repeatable rows (add / remove), a custom listbox that is not a <select>, a date, checkboxes, a range
// Step 3  a form inside an iframe, a field inside a shadow root, a dialog with its own form, a file, contenteditable
// Step 4  a review of every value, a consent checkbox, submit, a confirmation with a reference
// All names, addresses and numbers a test types into it are invented.
import http from 'node:http';
const PORT = Number(process.argv[2]) || 8967;
let received = [];

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Membership application</title><style>
body{font:15px/1.4 system-ui,sans-serif;margin:0;background:#f4f5f8;color:#1c1d22}
main{max-width:720px;margin:24px auto;background:#fff;padding:24px 28px;border:1px solid #d5d8e0;border-radius:8px}
h1{font-size:22px;margin:0 0 4px}ol.steps{display:flex;gap:12px;list-style:none;padding:0;margin:8px 0 20px;font-size:13px;color:#6b7080}
ol.steps li[aria-current]{color:#1c1d22;font-weight:600}
fieldset{border:1px solid #d5d8e0;border-radius:6px;margin:0 0 16px;padding:12px 14px}legend{font-weight:600;padding:0 6px}
label{display:block;margin:8px 0 2px}input[type=text],input[type=email],input[type=date],input[type=tel],select,textarea{width:100%;box-sizing:border-box;padding:7px 8px;border:1px solid #a9aebb;border-radius:4px;font:inherit}
label.inline{display:inline-block;margin-right:14px}.err{color:#b3261e;font-size:13px;min-height:0}
.row{display:grid;grid-template-columns:1fr 160px 90px;gap:8px;align-items:end;margin-bottom:8px}
.combo{position:relative}.combo [role=listbox]{position:absolute;left:0;right:0;top:100%;background:#fff;border:1px solid #a9aebb;margin:0;padding:0;list-style:none;z-index:5;max-height:150px;overflow:auto}
.combo [role=option]{padding:6px 8px;cursor:pointer}.combo [role=option]:hover,.combo [role=option][aria-selected=true]{background:#e6ebff}
button{font:inherit;padding:7px 14px;border:1px solid #3848c7;background:#3848c7;color:#fff;border-radius:4px;cursor:pointer}
button.secondary{background:#fff;color:#3848c7}.nav{display:flex;justify-content:space-between;margin-top:18px}
dialog{border:1px solid #6b7080;border-radius:8px;padding:18px 20px;width:360px}dialog::backdrop{background:rgba(0,0,0,.35)}
[contenteditable]{border:1px solid #a9aebb;border-radius:4px;min-height:48px;padding:7px 8px}
dl{display:grid;grid-template-columns:180px 1fr;gap:4px 12px}dt{color:#6b7080}dd{margin:0}
iframe{width:100%;height:210px;border:1px solid #d5d8e0;border-radius:6px}
[hidden]{display:none!important}
</style></head><body><main>
<h1>Membership application</h1>
<ol class="steps"><li data-s="1">1 Applicant</li><li data-s="2">2 Household</li><li data-s="3">3 Contact</li><li data-s="4">4 Review</li></ol>

<form id="wizard" novalidate>
<section data-step="1">
  <fieldset><legend>Applicant</legend>
    <label for="fullName">Full name</label><input type="text" id="fullName" name="fullName" required><div class="err" data-for="fullName"></div>
    <label for="email">Email</label><input type="email" id="email" name="email" required><div class="err" data-for="email"></div>
    <fieldset><legend>Account type</legend>
      <label class="inline"><input type="radio" name="accountType" value="personal" checked> Personal</label>
      <label class="inline"><input type="radio" name="accountType" value="business"> Business</label>
      <fieldset id="business" hidden><legend>Business details</legend>
        <label for="company">Company name</label><input type="text" id="company" name="company"><div class="err" data-for="company"></div>
        <label for="taxId">Tax ID</label><input type="text" id="taxId" name="taxId" placeholder="AA-0000000"><div class="err" data-for="taxId"></div>
      </fieldset>
    </fieldset>
    <fieldset><legend>Region</legend>
      <label for="country">Country</label><select id="country" name="country" required><option value="">Choose…</option><option value="nl">Netherlands</option><option value="pt">Portugal</option></select><div class="err" data-for="country"></div>
      <label for="province">Province</label><select id="province" name="province" required disabled><option value="">Choose a country first</option></select><div class="err" data-for="province"></div>
    </fieldset>
  </fieldset>
</section>

<section data-step="2" hidden>
  <fieldset><legend>Household</legend>
    <fieldset><legend>Members</legend>
      <div id="members"></div>
      <button type="button" class="secondary" id="addMember">Add another member</button>
      <div class="err" data-for="members"></div>
    </fieldset>
    <label id="planLabel">Plan</label>
    <div class="combo"><input type="text" id="plan" role="combobox" aria-labelledby="planLabel" aria-expanded="false" aria-controls="planList" autocomplete="off" placeholder="Type to search plans">
      <ul id="planList" role="listbox" hidden></ul></div><div class="err" data-for="plan"></div>
    <label for="startDate">Start date</label><input type="date" id="startDate" name="startDate" required><div class="err" data-for="startDate"></div>
    <fieldset><legend>Interests</legend>
      <label class="inline"><input type="checkbox" name="interest" value="pool"> Pool</label>
      <label class="inline"><input type="checkbox" name="interest" value="gym"> Gym</label>
      <label class="inline"><input type="checkbox" name="interest" value="classes"> Classes</label>
    </fieldset>
    <label for="visits">Visits per week: <output id="visitsOut">2</output></label><input type="range" id="visits" name="visits" min="1" max="7" value="2">
  </fieldset>
</section>

<section data-step="3" hidden>
  <fieldset><legend>Contact</legend>
    <p>Postal address (filled in the frame below)</p>
    <iframe src="/frame" title="Postal address" id="addrFrame"></iframe><div class="err" data-for="address"></div>
    <label>Mobile number</label><x-phone id="phone"></x-phone><div class="err" data-for="phone"></div>
    <p><button type="button" class="secondary" id="openContact">Add emergency contact</button> <span id="contactSummary">None added</span></p><div class="err" data-for="contact"></div>
    <label for="idDoc">Proof of identity</label><input type="file" id="idDoc" name="idDoc"><div class="err" data-for="idDoc"></div>
    <label id="notesLabel">Notes</label><div id="notes" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="notesLabel"></div>
  </fieldset>
</section>

<section data-step="4" hidden>
  <fieldset><legend>Review</legend><dl id="review"></dl>
    <label class="inline"><input type="checkbox" id="consent"> I confirm these details are correct</label><div class="err" data-for="consent"></div>
  </fieldset>
</section>

<div class="nav"><button type="button" class="secondary" id="back" hidden>Back</button><span></span><button type="button" id="next">Next</button><button type="submit" id="submit" hidden>Submit application</button></div>
</form>

<section id="done" hidden><h2>Application received</h2><p>Your reference is <strong id="ref"></strong>.</p><p id="doneSummary"></p></section>
<div id="failed" class="err" hidden></div>

<dialog id="contactDialog"><form method="dialog" id="contactForm"><h3>Emergency contact</h3>
  <label for="ecName">Contact name</label><input type="text" id="ecName" required>
  <label for="ecRelation">Relationship</label><select id="ecRelation"><option value="">Choose…</option><option>Partner</option><option>Parent</option><option>Friend</option></select>
  <div class="err" id="ecErr"></div>
  <div class="nav"><button type="button" class="secondary" id="ecCancel">Cancel</button><button type="button" id="ecSave">Save contact</button></div></form></dialog>
</main>
<script>
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const PROVINCES = { nl: ['Drenthe', 'Gelderland', 'Utrecht'], pt: ['Algarve', 'Minho'] };
const PLANS = ['Basic', 'Family Plus', 'Family Premium', 'Student', 'Senior'];
let step = 1, plan = '', contact = null, address = null;
const err = (k, m) => { const e = document.querySelector('.err[data-for="' + k + '"]'); if (e) e.textContent = m || ''; return !m; };

// a field inside an open shadow root
customElements.define('x-phone', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<style>input{width:100%;box-sizing:border-box;padding:7px 8px;border:1px solid #a9aebb;border-radius:4px;font:inherit}</style><input type="tel" aria-label="Mobile number" placeholder="+00 000 000 000">'; } get value() { return this.shadowRoot.querySelector('input').value.trim(); } });

// step 1
$$('input[name=accountType]').forEach((r) => r.addEventListener('change', () => { $('#business').hidden = $('input[name=accountType]:checked').value !== 'business'; }));
$('#country').addEventListener('change', () => { const p = $('#province'), list = PROVINCES[$('#country').value] || []; p.innerHTML = '<option value="">Choose…</option>' + list.map((x) => '<option>' + x + '</option>').join(''); p.disabled = !list.length; });

// step 2: repeatable rows
let rowN = 0;
function addMember() { const n = ++rowN, d = document.createElement('div'); d.className = 'row'; d.dataset.row = n;
  d.innerHTML = '<div><label for="m' + n + 'name">Member ' + n + ' name</label><input type="text" id="m' + n + 'name"></div><div><label for="m' + n + 'role">Member ' + n + ' relation</label><select id="m' + n + 'role"><option value="">Choose…</option><option>Adult</option><option>Child</option></select></div><button type="button" class="secondary" aria-label="Remove member ' + n + '">Remove</button>';
  d.querySelector('button').addEventListener('click', () => d.remove()); $('#members').appendChild(d); }
$('#addMember').addEventListener('click', addMember); addMember();
// a listbox that is not a <select>: it only takes a value that was picked from the list
const pin = $('#plan'), plist = $('#planList');
function showPlans() { const q = pin.value.trim().toLowerCase(); const hits = PLANS.filter((p) => p.toLowerCase().includes(q)); plist.innerHTML = hits.map((p) => '<li role="option" aria-selected="false">' + p + '</li>').join('') || '<li role="option" aria-disabled="true">No plan matches</li>'; plist.hidden = false; pin.setAttribute('aria-expanded', 'true'); }
pin.addEventListener('focus', showPlans); pin.addEventListener('input', () => { plan = ''; showPlans(); });
plist.addEventListener('mousedown', (e) => { const o = e.target.closest('[role=option]'); if (!o || o.getAttribute('aria-disabled')) return; e.preventDefault(); plan = o.textContent; pin.value = plan; plist.hidden = true; pin.setAttribute('aria-expanded', 'false'); });
pin.addEventListener('keydown', (e) => { const os = $$('[role=option]:not([aria-disabled])', plist); if (!os.length) return; let i = os.findIndex((o) => o.getAttribute('aria-selected') === 'true');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (plist.hidden) showPlans(); i = e.key === 'ArrowDown' ? Math.min(os.length - 1, i + 1) : Math.max(0, i - 1); os.forEach((o, k) => o.setAttribute('aria-selected', String(k === i))); }
  else if (e.key === 'Enter' && i >= 0 && !plist.hidden) { e.preventDefault(); plan = os[i].textContent; pin.value = plan; plist.hidden = true; pin.setAttribute('aria-expanded', 'false'); }
  else if (e.key === 'Escape') { plist.hidden = true; pin.setAttribute('aria-expanded', 'false'); } });
pin.addEventListener('blur', () => setTimeout(() => { plist.hidden = true; pin.setAttribute('aria-expanded', 'false'); if (!plan) pin.value = ''; }, 150));
$('#visits').addEventListener('input', () => { $('#visitsOut').textContent = $('#visits').value; });

// step 3: the frame posts its address to the page when its own form is saved
addEventListener('message', (e) => { if (e.data && e.data.kind === 'address') { address = e.data.address; err('address', ''); } });
$('#openContact').addEventListener('click', () => $('#contactDialog').showModal());
$('#ecCancel').addEventListener('click', () => $('#contactDialog').close());
$('#ecSave').addEventListener('click', () => { const n = $('#ecName').value.trim(), r = $('#ecRelation').value; if (!n || !r) { $('#ecErr').textContent = 'Enter a name and choose a relationship'; return; } $('#ecErr').textContent = ''; contact = { name: n, relation: r }; $('#contactSummary').textContent = n + ' (' + r + ')'; $('#contactDialog').close(); });

function members() { return $$('#members .row').map((r) => ({ name: r.querySelector('input').value.trim(), relation: r.querySelector('select').value })).filter((m) => m.name || m.relation); }
function validate(s) {
  let ok = true; const need = (k, cond, msg) => { if (!err(k, cond ? '' : msg)) ok = false; };
  if (s === 1) { need('fullName', $('#fullName').value.trim().length >= 3, 'Enter your full name'); need('email', /^[^@\\s]+@[^@\\s]+\\.[a-z]{2,}$/i.test($('#email').value.trim()), 'Enter a valid email address');
    const biz = $('input[name=accountType]:checked').value === 'business'; need('company', !biz || $('#company').value.trim(), 'Enter the company name'); need('taxId', !biz || /^[A-Z]{2}-\\d{7}$/.test($('#taxId').value.trim()), 'Tax ID looks like AA-0000000');
    need('country', $('#country').value, 'Choose a country'); need('province', $('#province').value, 'Choose a province'); }
  if (s === 2) { const m = members(); need('members', m.length >= 1 && m.every((x) => x.name && x.relation), 'Each member needs a name and a relation'); need('plan', !!plan, 'Pick a plan from the list'); need('startDate', $('#startDate').value, 'Choose a start date'); }
  if (s === 3) { need('address', !!address, 'Save the postal address in the frame'); need('phone', /^\\+\\d[\\d ]{7,}$/.test($('#phone').value), 'Enter a mobile number starting with +'); need('contact', !!contact, 'Add an emergency contact'); need('idDoc', $('#idDoc').files.length === 1, 'Attach one file'); }
  if (s === 4) need('consent', $('#consent').checked, 'Confirm before submitting');
  return ok;
}
function collect() { const biz = $('input[name=accountType]:checked').value === 'business';
  return { fullName: $('#fullName').value.trim(), email: $('#email').value.trim(), accountType: biz ? 'business' : 'personal', ...(biz ? { company: $('#company').value.trim(), taxId: $('#taxId').value.trim() } : {}), country: $('#country').value, province: $('#province').value,
    members: members(), plan, startDate: $('#startDate').value, interests: $$('input[name=interest]:checked').map((c) => c.value), visits: Number($('#visits').value),
    address, phone: $('#phone').value, emergencyContact: contact, idDoc: $('#idDoc').files[0] ? { name: $('#idDoc').files[0].name, size: $('#idDoc').files[0].size } : null, notes: $('#notes').innerText.trim() }; }
function show(n) { step = n; $$('section[data-step]').forEach((s) => { s.hidden = Number(s.dataset.step) !== n; }); $$('ol.steps li').forEach((l) => { if (Number(l.dataset.s) === n) l.setAttribute('aria-current', 'step'); else l.removeAttribute('aria-current'); });
  $('#back').hidden = n === 1; $('#next').hidden = n === 4; $('#submit').hidden = n !== 4;
  if (n === 4) { const d = collect(), rows = [['Name', d.fullName], ['Email', d.email], ['Account', d.accountType + (d.company ? ' · ' + d.company + ' · ' + d.taxId : '')], ['Region', d.province + ', ' + d.country.toUpperCase()], ['Members', d.members.map((m) => m.name + ' (' + m.relation + ')').join(', ')], ['Plan', d.plan], ['Start date', d.startDate], ['Interests', d.interests.join(', ') || 'none'], ['Visits per week', d.visits], ['Address', d.address ? [d.address.street, d.address.postcode, d.address.city].join(', ') : ''], ['Mobile', d.phone], ['Emergency contact', d.emergencyContact ? d.emergencyContact.name + ' (' + d.emergencyContact.relation + ')' : ''], ['Identity file', d.idDoc ? d.idDoc.name : ''], ['Notes', d.notes || 'none']];
    $('#review').innerHTML = rows.map(([k, v]) => '<dt>' + k + '</dt><dd></dd>').join(''); $$('#review dd').forEach((dd, i) => { dd.textContent = rows[i][1]; }); } }
$('#next').addEventListener('click', () => { if (validate(step)) show(step + 1); });
$('#back').addEventListener('click', () => show(step - 1));
$('#wizard').addEventListener('submit', async (e) => { e.preventDefault(); if (!validate(4)) return; $('#submit').disabled = true;
  try { const r = await fetch('/api/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(collect()) }); const j = await r.json(); if (!r.ok || !j.reference) throw new Error(j.error || 'The application could not be saved');
    $('#wizard').hidden = true; $('ol.steps').hidden = true; $('#done').hidden = false; $('#ref').textContent = j.reference; $('#doneSummary').textContent = (j.plan || collect().plan) + ' plan for ' + (j.members != null ? j.members : collect().members.length) + ' member(s)'; }
  catch (x) { $('#failed').hidden = false; $('#failed').textContent = x.message; $('#submit').disabled = false; } });
show(1);
</script></body></html>`;

const frame = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Postal address</title><style>
body{font:15px/1.4 system-ui,sans-serif;margin:10px}label{display:block;margin:6px 0 2px}input{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #a9aebb;border-radius:4px;font:inherit}
.two{display:grid;grid-template-columns:140px 1fr;gap:8px}button{margin-top:10px;font:inherit;padding:6px 12px;border:1px solid #3848c7;background:#3848c7;color:#fff;border-radius:4px}#saved{margin-left:8px;color:#1b6e3c}#aerr{color:#b3261e;font-size:13px}
</style></head><body><form id="addr">
<label for="street">Street and number</label><input type="text" id="street" required>
<div class="two"><div><label for="postcode">Postcode</label><input type="text" id="postcode" required></div><div><label for="city">City</label><input type="text" id="city" required></div></div>
<button type="submit">Save address</button><span id="saved"></span><div id="aerr"></div></form>
<script>document.getElementById('addr').addEventListener('submit', (e) => { e.preventDefault(); const v = (i) => document.getElementById(i).value.trim(); if (!v('street') || !v('postcode') || !v('city')) { document.getElementById('aerr').textContent = 'Fill in all three fields'; return; } document.getElementById('aerr').textContent = ''; document.getElementById('saved').textContent = 'Address saved'; parent.postMessage({ kind: 'address', address: { street: v('street'), postcode: v('postcode'), city: v('city') } }, '*'); });</script>
</body></html>`;

// One defect each: [what to find in the page, what a careless rebuild has instead]
const VARIANTS = {
  good: [],
  message: [["'Enter a valid email address'", "'Invalid email'"]],
  nesting: [['<fieldset id="business" hidden><legend>Business details</legend>', '<div id="business" hidden>'], ['<div class="err" data-for="taxId"></div>\n      </fieldset>', '<div class="err" data-for="taxId"></div>\n      </div>']],
  choices: [["nl: ['Drenthe', 'Gelderland', 'Utrecht']", "nl: ['Drenthe', 'Utrecht']"]],
  missing: [['      <label class="inline"><input type="checkbox" name="interest" value="gym"> Gym</label>\n', '']],
  skips: [['if (s === 2) {', 'if (s === 22) {']],
  payload: [["return { fullName: $('#fullName').value.trim(),", "return { name: $('#fullName').value.trim(),"], ["visits: Number($('#visits').value)", "visits: $('#visits').value"]],
};
const variant = (name) => { const v = VARIANTS[name]; if (!v) return null; let h = page; for (const [a, b] of v) { if (!h.includes(a)) throw new Error('variant ' + name + ': the page no longer contains ' + a); h = h.replace(a, b); } return h; };
for (const k of Object.keys(VARIANTS)) variant(k);   // fail at start, not in the middle of a test, if the page drifted

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
  if (req.method === 'GET' && u.pathname === '/') return send(200, 'text/html; charset=utf-8', page);
  if (req.method === 'GET' && u.pathname === '/frame') return send(200, 'text/html; charset=utf-8', frame);
  if (req.method === 'GET' && u.pathname.startsWith('/rebuild/')) { const h = variant(u.pathname.slice(9)); return h ? send(200, 'text/html; charset=utf-8', h) : send(404, 'text/plain', 'no such variant'); }
  if (req.method === 'GET' && u.pathname === '/__received') return send(200, 'application/json', JSON.stringify(received));
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (u.pathname === '/__reset') { received = []; return send(200, 'application/json', '{"ok":true}'); }
      let json = null; try { json = JSON.parse(body); } catch {}
      received.push({ path: u.pathname, body: json === null ? body : json });
      if (u.pathname === '/api/apply') return send(200, 'application/json', JSON.stringify({ reference: 'APP-' + String(1000 + received.length), plan: json && json.plan, members: json && json.members ? json.members.length : 0 }));
      send(404, 'application/json', '{"error":"not found"}');
    });
    return;
  }
  send(404, 'text/plain', 'not found');
}).listen(PORT, '127.0.0.1');
