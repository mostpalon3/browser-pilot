// The browser's real accessibility tree (not a DOM approximation): captured for the original, compared for a rebuild.
const SKIP_ROLE = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'presentation', 'RootWebArea', 'ListMarker', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'LabelText', 'Section', 'paragraph', 'group', 'strong', 'emphasis', 'superscript', 'subscript', 'Abbr', 'time', 'DescriptionListDetail', 'DescriptionListTerm']);
// Roles whose presence, name and order a rebuild is expected to reproduce.
const KEY_ROLE = new Set(['button', 'link', 'heading', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'tab', 'tablist', 'tabpanel', 'navigation', 'main', 'banner', 'contentinfo',
  'complementary', 'form', 'search', 'region', 'dialog', 'alertdialog', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'slider', 'spinbutton', 'table', 'columnheader', 'img', 'image', 'progressbar', 'alert', 'status', 'tree', 'treeitem', 'article', 'list']);
const NEEDS_NAME = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'switch', 'slider', 'tab', 'menuitem', 'img', 'image', 'dialog']);
const STATES = ['checked', 'expanded', 'selected', 'pressed', 'disabled', 'required', 'invalid', 'haspopup', 'modal', 'level', 'current'];
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export async function axTree(s, { maxLines = 3000 } = {}) {
  const { nodes } = await s.send('Accessibility.getFullAXTree', {}, { timeout: 60000 });
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) || nodes[0];
  const lines = [], list = [];
  const val = (n, k) => (n[k] && n[k].value !== undefined ? n[k].value : '');
  const walk = (id, depth, parentName) => {
    const n = byId.get(id);
    if (!n) return;
    const role = val(n, 'role'), name = norm(val(n, 'name'));
    let d = depth, pn = parentName;
    if (!n.ignored && role === 'StaticText') {
      if (name && !parentName.includes(name) && lines.length < maxLines) lines.push('  '.repeat(Math.min(depth, 16)) + `text "${name.slice(0, 160)}"`);
      return;
    }
    if (!n.ignored && role && !SKIP_ROLE.has(role)) {
      const st = {};
      for (const p of n.properties || []) if (STATES.includes(p.name) && p.value && p.value.value !== undefined && p.value.value !== false && p.value.value !== 'false') st[p.name] = p.value.value;
      const sx = Object.entries(st).map(([k, v]) => (k === 'level' ? '' : v === true || v === 'true' ? ` [${k}]` : ` [${k}=${v}]`)).join('');
      if (lines.length < maxLines) lines.push('  '.repeat(Math.min(depth, 16)) + role + (st.level ? `[${st.level}]` : '') + (name ? ` "${name.slice(0, 160)}"` : '') + sx);
      if (KEY_ROLE.has(role) && (name || NEEDS_NAME.has(role) || role === 'heading')) list.push({ role: role === 'image' ? 'img' : role, name: name.slice(0, 200), level: st.level, states: Object.keys(st).filter((k) => k !== 'level').sort().join(',') || undefined });
      d = depth + 1; pn = name || parentName;
    }
    for (const c of n.childIds || []) walk(c, d, pn);
  };
  if (root) walk(root.nodeId, 0, '');
  return { text: lines.join('\n') + (lines.length >= maxLines ? '\n… (truncated)' : ''), nodes: list };
}

/** Which accessible nodes of the original are missing/extra/unnamed in the rebuild. Order-insensitive, count-aware. */
export function compareAx(ref, got) {
  const key = (n) => `${n.role}${n.level ? '[' + n.level + ']' : ''}|${n.name.toLowerCase()}`;
  const have = new Map();
  for (const n of got) have.set(key(n), (have.get(key(n)) || 0) + 1);
  const missing = [], stateDiff = [];
  let matched = 0;
  const gotByKey = new Map();
  for (const n of got) { if (!gotByKey.has(key(n))) gotByKey.set(key(n), []); gotByKey.get(key(n)).push(n); }
  for (const n of ref) {
    const k = key(n), c = have.get(k) || 0;
    if (!c) { missing.push(n); continue; }
    have.set(k, c - 1); matched++;
    const g = gotByKey.get(k).shift();
    if (g && (g.states || '') !== (n.states || '')) stateDiff.push({ node: n, got: g.states || 'none', want: n.states || 'none' });
  }
  const extra = [];
  for (const n of got) { const k = key(n), c = have.get(k) || 0; if (c > 0) { extra.push(n); have.set(k, c - 1); } }
  // a missing node and an extra node with the same name usually means "right thing, wrong role" (div-button, span-link …)
  const wrongRole = [];
  for (const m of missing.slice()) {
    const i = extra.findIndex((e) => e.name && e.name.toLowerCase() === m.name.toLowerCase() && (e.role !== m.role || e.level !== m.level));
    if (i >= 0) { wrongRole.push({ want: m, got: extra[i] }); extra.splice(i, 1); missing.splice(missing.indexOf(m), 1); }
  }
  const unnamed = got.filter((n) => NEEDS_NAME.has(n.role) && !n.name);
  return { total: ref.length, matched, missing, extra, wrongRole, stateDiff, unnamed };
}

export function formatAx(c) {
  const d = (n) => `${n.role}${n.level ? '[' + n.level + ']' : ''} "${n.name.slice(0, 60)}"`;
  const L = [`a11y    ${c.matched}/${c.total} accessible nodes match · ${c.missing.length} missing · ${c.wrongRole.length} wrong role · ${c.extra.length} extra · ${c.unnamed.length} unnamed controls · ${c.stateDiff.length} state differences`];
  if (c.wrongRole.length) { L.push('', 'ACCESSIBILITY: WRONG ROLE OR LEVEL (same label, different semantics; rebuild → original)'); for (const w of c.wrongRole.slice(0, 15)) L.push(`  ${d(w.got)} → should be ${w.want.role}${w.want.level ? '[' + w.want.level + ']' : ''}`); }
  if (c.missing.length) { L.push('', 'ACCESSIBILITY: MISSING FROM THE REBUILD (often a <div>/<span> standing in for a real button, link or heading)'); for (const n of c.missing.slice(0, 20)) L.push('  ' + d(n) + (n.states ? ` [${n.states}]` : '')); if (c.missing.length > 20) L.push(`  … ${c.missing.length - 20} more`); }
  if (c.unnamed.length) { L.push('', 'ACCESSIBILITY: CONTROLS WITHOUT AN ACCESSIBLE NAME'); L.push('  ' + [...new Set(c.unnamed.map((n) => n.role))].map((r) => `${c.unnamed.filter((n) => n.role === r).length}× ${r}`).join(', ')); }
  if (c.stateDiff.length) { L.push('', 'ACCESSIBILITY: STATE DIFFERS'); for (const s of c.stateDiff.slice(0, 10)) L.push(`  ${d(s.node)}: ${s.got} → ${s.want}`); }
  if (c.extra.length) { L.push('', 'ACCESSIBILITY: EXTRA IN THE REBUILD'); for (const n of c.extra.slice(0, 10)) L.push('  ' + d(n)); if (c.extra.length > 10) L.push(`  … ${c.extra.length - 10} more`); }
  return L;
}
