#!/usr/bin/env node
// Fixture for test/rl.sh: a small reviews app served twice, as the "original" (live) and as its "clone", with known
// differences between them. Everything here is invented.
//   node test/rl-server.mjs PORT live|clone
// The clone: its save request leaves out `type` and its confirmation says "Campaign created"; an Export button that
// is disabled on the original is usable; a link to another site, a mailto link, the words "Demo data", a data-bp-*
// attribute and the signed-in person's own email are on its dashboard; its reviews page counts 40 where the dashboard
// says 41; its Help panel has one of three entries and its Filter button opens nothing; it has no Notifications button.
// The original: GET /api/campaigns has gained a `channel` field since the capture the test writes.
// POST /api/reset puts the campaigns back as they started.
// The clone also plays an existing RL environment's backend (the template `pilot rl` reads in such a repository):
// /api/health, /api/v2/state (the whole database with its schema), POST /api/grade (task "create-spring-sale" rewards a
// campaign named Spring sale of type Email; "always-pass" rewards anything) and /api/openapi.json, whose text uses the
// word "harness"; the last three need `Authorization: Basic <KEY>` and answer 404 without it, as the template does.
// Its reviews page says "this build". Every request to /api/campaigns adds a row to a request_log table.
import http from 'node:http';
const PORT = Number(process.argv[2]) || 8991, CLONE = process.argv[3] === 'clone';
const START = () => [{ id: 1, name: 'Welcome series', type: 'Email', status: 'active', created_at: '2025-12-01T10:00:00Z' }, { id: 2, name: 'Win-back', type: 'Email', status: 'draft', created_at: '2025-12-02T10:00:00Z' }, { id: 3, name: 'Flash promo', type: 'SMS', status: 'active', created_at: '2025-12-03T10:00:00Z' }];
let campaigns = START(), log = [];
const KEY = 'cGlsb3Q6dGVzdA==';   // base64 of "pilot:test", invented for the test
const SCHEMA = [{ name: 'campaigns', columns: ['id', 'name', 'type', 'status', 'created_at'].map((n) => ({ name: n, isPrimaryKey: n === 'id' })) }, { name: 'request_log', columns: [{ name: 'id', isPrimaryKey: true }, { name: 'method', isPrimaryKey: false }] }];
const shell = (title, body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
body{font:15px sans-serif;margin:0} header{display:flex;gap:18px;align-items:center;padding:12px 20px;background:#f2f2f2;position:relative}
main{padding:24px 20px} .card{display:inline-block;border:1px solid #ccc;padding:12px 18px;margin-right:12px} .card b{display:block;font-size:26px}
.panel{position:absolute;top:44px;background:#fff;border:1px solid #aaa;padding:10px;z-index:3} [hidden]{display:none!important}
dialog{border:1px solid #888;padding:16px} .toast{margin-top:12px;padding:8px;background:#e7f6e7}
</style></head><body><header><a href="/">Dashboard</a><a href="/campaigns">Campaigns</a><a href="/reviews">Reviews</a>
<button id="acct" type="button">Account</button><div class="panel" id="acctp" hidden><div>Settings</div><div>Billing</div></div>
<button id="help" type="button">Help</button><div class="panel" id="helpp" hidden>${CLONE ? '<div>Contact support</div>' : '<div>Contact support</div><div>Keyboard shortcuts</div><div>Status page</div>'}</div>
${CLONE ? '' : '<button id="notif" type="button">Notifications</button><div class="panel" id="notifp" hidden><div>No new notifications</div></div>'}
<span class="who">dana.whitlock@acmeco.io</span></header><main>${body}</main>
<script>
function wire(b, p) { var x = document.getElementById(b), y = document.getElementById(p); if (x && y) x.onclick = function () { y.hidden = !y.hidden; }; }
wire('acct', 'acctp'); wire('help', 'helpp'); wire('notif', 'notifp');
${script}
</script></body></html>`;

const dashboard = () => shell('Acme Reviews', `<h1>Dashboard</h1>
<div class="card"><span>Reviews</span><b>41</b></div><div class="card"><span>Campaigns (3)</span></div>
<p><button id="filter" type="button">Filter</button></p><div class="panel" id="filterp" hidden><div>Last 7 days</div><div>Last 30 days</div></div>
${CLONE ? `<p data-bp-id="n12">Demo data for the reviews workspace.</p><p><a href="https://help.acme-reviews.example.org/start">Help center</a> · <a href="mailto:support@acmeco.io">Write to us</a></p>` : ''}`,
CLONE ? '' : "wire('filter', 'filterp');");

const reviews = () => shell('Reviews · Acme Reviews', `<h1>Reviews (${CLONE ? 40 : 41})</h1><ul><li>Great fit, fast delivery</li><li>Colour as pictured</li></ul>${CLONE ? '<p>Replies are not available in this build.</p>' : ''}`);

const campaignsPage = () => shell('Campaigns · Acme Reviews', `<h1 id="h">Campaigns</h1><ul id="list"></ul>
<button id="new" type="button">New campaign</button>
<div id="form" role="dialog" aria-label="New campaign" hidden><label>Campaign name <input id="name"></label>
<label>Type <select id="type"><option>Email</option><option>SMS</option></select></label>
<button id="save" type="button">Save campaign</button></div>
<section id="detail" hidden><h2 id="dname"></h2><p id="dtype"></p><p id="dsaved"></p><button id="export" type="button"${CLONE ? '' : ' disabled'}>Export CSV</button></section>
<div id="toast" class="toast" role="status" hidden></div>`, `
fetch('/api/campaigns').then(function (r) { return r.json(); }).then(function (d) {
  document.getElementById('h').textContent = 'Campaigns (' + d.items.length + ')';
  document.getElementById('list').innerHTML = d.items.map(function (c) { return '<li>' + c.name + ' · ' + c.status + '</li>'; }).join('');
});
document.getElementById('new').onclick = function () { document.getElementById('form').hidden = false; };
document.getElementById('save').onclick = function () {
  var body = { name: document.getElementById('name').value, ${CLONE ? '' : "type: document.getElementById('type').value, "}createdAt: new Date().toISOString(), clientRef: crypto.randomUUID() };
  fetch('/api/campaigns', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return r.json(); }).then(function (c) {
    document.getElementById('form').hidden = true; document.getElementById('list').hidden = true; document.getElementById('new').hidden = true;
    history.pushState({}, '', '/campaigns/' + c.id);
    document.getElementById('h').textContent = 'Campaign';
    document.getElementById('dname').textContent = c.name; document.getElementById('dtype').textContent = (c.type || 'Email') + ' campaign';
    document.getElementById('dsaved').textContent = 'Saved at ' + new Date().toISOString().slice(11, 19) + ' UTC';
    document.getElementById('detail').hidden = false;
    var t = document.getElementById('toast'); t.textContent = '${CLONE ? 'Campaign created' : 'Campaign saved'}'; t.hidden = false;
  });
};`);

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), json = (o, st = 200) => { res.writeHead(st, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/api/me') return json({ email: 'dana.whitlock@acmeco.io', name: 'Dana Whitlock', plan: 'free' });
  if (u.pathname === '/api/reset' && req.method === 'POST') { campaigns = START(); log = []; return json({ ok: true }); }
  if (CLONE && u.pathname === '/api/health') return json({ status: 'ok' });
  if (CLONE && /^\/api\/(v2\/state|grade|openapi\.json)$/.test(u.pathname)) {
    if (req.headers.authorization !== 'Basic ' + KEY) return json({ detail: 'Not Found' }, 404);
    if (u.pathname === '/api/v2/state') return json({ schema: SCHEMA, state: { campaigns, request_log: log } });
    if (u.pathname === '/api/openapi.json') return json({ openapi: '3.1.0', info: { title: 'Acme Reviews API', description: 'Reviews and campaigns.' }, paths: { '/api/campaigns': { get: { summary: 'List campaigns', description: 'Campaigns as the test harness keeps them.' } } } });
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const k = (JSON.parse(b || '{}').task_key) || '';
      if (k === 'always-pass') return json({ reward: 1, metadata: { note: 'no condition' } });
      if (k === 'create-spring-sale') { const found = campaigns.some((c) => c.name === 'Spring sale' && c.type === 'Email'); return json({ reward: found ? 1 : 0, metadata: { found } }); }
      json({ detail: `Task '${k}' not found` }, 404);
    });
    return;
  }
  if (u.pathname === '/api/campaigns') log.push({ id: log.length + 1, method: req.method });
  if (u.pathname === '/api/campaigns' && req.method === 'GET') return json({ items: campaigns.map((c) => (CLONE ? c : { ...c, channel: c.type.toLowerCase() })), total: campaigns.length });
  if (u.pathname === '/api/campaigns' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const j = JSON.parse(b || '{}'); const c = { id: campaigns.length + 1, name: j.name, type: j.type || 'Email', status: 'draft', created_at: '2026-01-01T12:00:00Z' }; campaigns.push(c); json(c, 201); });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(u.pathname === '/' ? dashboard() : u.pathname === '/reviews' ? reviews() : u.pathname.startsWith('/campaigns') ? campaignsPage() : '<h1>Not here</h1>');
}).listen(PORT, '127.0.0.1');
