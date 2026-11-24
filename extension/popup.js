const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

async function refresh() {
  const s = await send({ type: 'status' });
  if (!s) return;
  $('dot').className = 'dot' + (s.connected ? ' on' : '');
  $('state').textContent = !s.enabled ? 'Off' : s.connected ? 'Connected to Claude' : 'Waiting for Claude';
  $('detail').textContent = !s.enabled ? 'Claude cannot reach this browser.'
    : s.connected ? `${s.name} ${s.version} · port ${s.port}`
    : (s.lastError || 'Run any `pilot` command and it connects by itself.');
  $('enabled').checked = s.enabled;
  if (document.activeElement !== $('label')) $('label').value = s.label || '';
  $('tabs').textContent = s.attached.length ? `${s.attached.length} tab${s.attached.length > 1 ? 's' : ''} attached` : 'No tabs attached';
}

$('enabled').addEventListener('change', async (e) => { await send({ type: 'enable', value: e.target.checked }); refresh(); });
$('label').addEventListener('change', (e) => send({ type: 'label', value: e.target.value.trim() }));
$('release').addEventListener('click', async () => { await send({ type: 'detachAll' }); refresh(); });
refresh();
setInterval(refresh, 1000);
