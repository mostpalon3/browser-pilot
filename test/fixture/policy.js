// A page behind strict policies. Its API lives on another origin (localhost instead of 127.0.0.1) and every write to it
// is a "non-simple" cross-origin request: the browser asks permission first (a preflight) and the API refuses.
const API = 'http://localhost:' + location.port + '/strict';
const $ = (id) => document.getElementById(id);
const show = (t) => { $('out').textContent = t; };

// a read the page makes for itself; the API gives it no CORS header, so for real the page may not see the answer
fetch(API + '/me').then((r) => r.json()).then((me) => { $('plan').textContent = 'plan: ' + me.plan; }, (e) => { $('plan').textContent = 'plan: unknown (' + e.message + ')'; });

$('pay').addEventListener('click', async () => {
  show('Paying…');
  try {
    const r = await fetch(API + '/payments', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-csrf': 'token-from-page' }, body: JSON.stringify({ card: $('card').value, amount: 1500 }) });
    const pay = await r.json();
    if (!r.ok || !pay.id) throw new Error('refused');
    history.pushState({}, '', '/policy.html?done=' + pay.id);
    $('app').replaceChildren(Object.assign(document.createElement('h1'), { textContent: 'Thank you', className: 'done' }), Object.assign(document.createElement('p'), { id: 'receipt', textContent: 'Payment ' + pay.id + ' is ' + (pay.status || 'recorded') + '.' }));
  } catch (e) { show('Payment failed: ' + e.message); }
});
$('upgrade').addEventListener('click', async () => {
  try { const r = await fetch(API + '/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'pro' }) }); show('Upgraded: ' + JSON.stringify(await r.json())); }
  catch (e) { show('Upgrade failed: ' + e.message); }
});
// a read that is not "simple" (it carries a header of its own), so the browser asks the API first here too
$('orders').addEventListener('click', async () => {
  try { const r = await fetch(API + '/orders', { headers: { 'x-requested-with': 'app' } }); const d = await r.json(); show('Orders: ' + (d.orders ? d.orders.length : 0)); }
  catch (e) { show('Orders failed: ' + e.message); }
});
// a message over a socket
$('notify').addEventListener('click', () => {
  const ws = new WebSocket('ws://127.0.0.1:' + location.port + '/ws');
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'notify', text: 'paid' })); show('notified'); };
  ws.onerror = () => show('socket failed');
});
