// `pilot flow`: a form flow taken from the original app one part at a time, and checked on a rebuild one part at a time.
// For each part (a step of a wizard, a dialog, one screen of a checkout) it records what a person sees and what the
// page does: the fields with the groups they are nested in, what each choice reveals or changes, the messages the
// page shows for an empty and for a wrong value, the way through with the values used, and at the end the request
// the submit made. Everything is observed on the page, nothing is read out of the code or assumed; what was not
// observed is written down as not known. `pilot flow check` then does the same things to a rebuild and says, part
// by part, where it behaves differently.
import fs from 'node:fs';
import path from 'node:path';
import { commands as drive, settle } from './control.mjs';
import { withTempTab } from './clone.mjs';
import { Guard } from './net.mjs';
import { pilotDir } from './target.mjs';
import { ensureDir, slugify, safeJson, sleep } from './util.mjs';

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(2, 13);
const pad = (n) => String(n).padStart(2, '0');
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const low = (s) => norm(s).toLowerCase();
const q = (s) => '"' + String(s) + '"';
const bare = (k) => String(k).replace(/#\d+$/, '');
const TELEMETRY = /collect|analytics|telemetry|beacon|sentry|events?\b|metrics|\/log\b|pixel|rum\b/i;
const label = (f) => `${f.type && !/^(text|select|textarea|checkbox|radio)$/.test(f.type) && f.role === 'textbox' ? f.type : f.role} ${q(f.name)}`;

/** Run one of the drive commands on a given tab, as if it had been typed. */
// internal: these are pilot's own steps on a tab it chose, with refs from its own snapshots there (no refGuard)
const act = (ctx, s, name, args, flags = {}) => drive[name]({ ...ctx, internal: true, args: args.map(String), flags: { ...flags }, target: async () => ({ session: s }) });
const snap = (s) => s.call('formPart');
const slim = (f) => { const { ref, box, ...x } = f; return x; };
const find = async (s, what) => s.call('formFind', what).catch(() => null);
const button = async (s, name) => (await find(s, { role: 'button', name })) || (await find(s, { role: 'link', name }));

/**
 * What the page says at one field after a value was tried on it: every message standing at that field that was not
 * there when the part first appeared (the same sentence often serves for "empty" and for "wrong", so "new since the
 * last press" would miss it). Falls back to whatever is new on the page when nothing sits at the field.
 */
async function saidAt(s, firstLines, key, sinceLines) {
  const at = (await s.call('formNew', firstLines)).filter((m) => m.field && bare(m.field) === bare(key));
  return at.length ? at : s.call('formNew', sinceLines);
}
/** What differs between two looks at the same part: fields that came or went, choices and availability that changed. */
function delta(a, b) {
  const A = new Map(a.fields.map((f) => [f.key, f])), B = new Map(b.fields.map((f) => [f.key, f]));
  const d = { reveals: [], hides: [], options: [], enables: [], disables: [] };
  for (const [k, f] of B) if (!A.has(k)) d.reveals.push(slim(f));
  for (const [k, f] of A) if (!B.has(k)) d.hides.push({ key: k, role: f.role, name: f.name });
  for (const [k, f] of B) {
    const o = A.get(k); if (!o) continue;
    if (f.options && JSON.stringify(f.options) !== JSON.stringify(o.options || [])) d.options.push({ key: k, name: f.name, options: f.options });
    if (!!f.disabled !== !!o.disabled) (f.disabled ? d.disables : d.enables).push({ key: k, name: f.name });
  }
  return d;
}
const any = (d) => d.reveals.length + d.hides.length + d.options.length + d.enables.length + d.disables.length > 0;
const overlap = (a, b) => { const B = new Set(b.fields.map((f) => bare(f.key))); return a.fields.length ? a.fields.filter((f) => B.has(bare(f.key))).length / a.fields.length : 1; };

/** A value of the wrong kind for a field, where its type or markup says what kind it wants. */
function badSample(f) {
  const r = f.rules || {};
  if (f.type === 'email' || f.type === 'url') return 'abc';
  if (f.type === 'number') return r.min !== undefined ? String(Number(r.min) - 1) : r.max !== undefined ? String(Number(r.max) + 1) : null;
  if (r.minlength && Number(r.minlength) > 1) return 'a';
  if (r.pattern) return /\\d|0-9/.test(r.pattern) ? 'x' : '1';
  return null;
}

/** Change one control, look, and put it back. Returns what the change did to the part, or null. */
async function probe(ctx, s, base, f, how) {
  const url = base.url;
  try {
    if (how.action === 'select') await act(ctx, s, 'select', [f.ref, how.value]); else await act(ctx, s, how.action, [f.ref]);
    await settle(s, { quiet: 250, max: 2500, dom: true });
    const now = await snap(s);
    if (now.url !== url) return { left: true };
    const d = delta(base, now);
    // back to how it was
    if (how.restore.action === 'select') { const t = await find(s, { key: f.key }); if (t) await act(ctx, s, 'select', [t.ref, how.restore.value]).catch(() => {}); }
    else { const t = await find(s, { key: how.restore.key }); if (t) await act(ctx, s, how.restore.action, [t.ref]).catch(() => {}); }
    await settle(s, { quiet: 200, max: 2000, dom: true });
    return any(d) ? d : null;
  } catch (e) { return { error: String(e.message).split('\n')[0].slice(0, 160) }; }
}

async function capturePart(ctx, s, spec, name, o) {
  const base = await snap(s);
  if (!base.fields.length && !o.empty) throw new Error('No field is visible on this page right now, so there is no part to record. Open the step first (`pilot snap` shows what is there), or add --buttons-only to record a part that has no field.');
  const part = { name, first: base.lines, url: base.url, headings: base.headings, fields: base.fields.map(slim), buttons: base.buttons.map(({ ref, ...b }) => b), next: null, conditions: [], validation: { empty: null, samples: [], tried: [] }, actions: [], notes: [] };
  let nextRef = null;
  if (o.next) {
    const b = await button(s, o.next);
    if (!b) throw new Error(`No button or link is called ${q(o.next)} on this part. Buttons here: ${base.buttons.map((x) => q(x.name)).join(', ') || 'none'}`);
    part.next = b.name; nextRef = b.ref;
  } else part.notes.push('No --next was given, so what the page says when this part is left empty was not recorded.');
  if (o.probe) {
    spec.busy = true;
    try {
      // 1. what each choice does: every radio, checkbox and short select is changed once and put back
      let left = false, n = 0;
      const radios = base.fields.filter((f) => f.role === 'radio');
      for (const f of base.fields) {
        if (left || n >= 16 || f.disabled) continue;
        const hows = [];
        if (f.role === 'radio' && !f.checked) { const was = radios.find((r) => r.checked && r.groups.join('>') === f.groups.join('>')); if (was) hows.push({ action: 'check', to: 'chosen', restore: { action: 'check', key: was.key } }); }
        else if ((f.role === 'checkbox' || f.role === 'switch') && !/agree|accept|consent|confirm|terms|subscribe|newsletter/i.test(f.name)) hows.push(f.checked ? { action: 'uncheck', to: 'unticked', restore: { action: 'check', key: f.key } } : { action: 'check', to: 'ticked', restore: { action: 'uncheck', key: f.key } });
        else if (f.options && f.options.length >= 2 && f.options.length <= 12) for (const opt of f.options.filter((x) => x && x !== f.value).slice(0, 3)) hows.push({ action: 'select', value: opt, to: opt, restore: { action: 'select', value: f.value } });
        for (const how of hows) {
          n++;
          const d = await probe(ctx, s, base, f, how);
          if (d && d.left) { left = true; part.notes.push(`Changing ${label(f)} left the page, so the choices after it were not tried.`); break; }
          if (d && d.error) { part.notes.push(`${label(f)} could not be changed to see what it does: ${d.error}`); continue; }
          if (d) part.conditions.push({ when: { key: f.key, role: f.role, name: f.name, to: how.to, action: how.action, value: how.value }, restore: how.restore, ...d });
        }
      }
      // 2. what the page says when the part is left as it is and its button is pressed
      if (nextRef && !left) {
        const before = await snap(s);
        await act(ctx, s, 'click', [nextRef]);
        await settle(s, { quiet: 300, max: 3000, dom: true });
        const after = await snap(s);
        if (after.url !== before.url || overlap(before, after) < 0.5) {
          part.validation.empty = { advances: true };
          part.notes.push(`Pressing ${q(part.next)} with nothing filled in moved on: this part does not hold the user back. It was not possible to try wrong values here.`);
          const back = after.buttons.find((b) => /^(back|previous|prev)\b/i.test(b.name));
          if (back) { await act(ctx, s, 'click', [back.ref]).catch(() => {}); await settle(s, { quiet: 300, max: 3000, dom: true }); }
          if (overlap(before, await snap(s)) < 0.5) part.notes.push('The page could not be brought back to this part automatically. Go back to it before filling it in.');
        } else {
          part.validation.empty = { advances: false, messages: await s.call('formNew', before.lines) };
          // 3. a value of the wrong kind, for the fields whose type or markup says what kind they want
          for (const f of base.fields.filter((x) => !x.disabled && badSample(x)).slice(0, 8)) {
            const t = await find(s, { key: f.key }); if (!t) continue;
            const value = badSample(f), b4 = await snap(s);
            try {
              await act(ctx, s, 'fill', [t.ref, value]);
              const nb = await button(s, part.next); if (!nb) break;
              await act(ctx, s, 'click', [nb.ref]); await settle(s, { quiet: 300, max: 3000, dom: true });
              const now = await snap(s);
              if (overlap(b4, now) < 0.5) { part.notes.push(`${label(f)} = ${q(value)} was accepted and the page moved on; later fields were not tried.`); break; }
              part.validation.samples.push({ key: f.key, name: f.name, value, messages: await saidAt(s, base.lines, f.key, b4.lines) });
              const t2 = await find(s, { key: f.key }); if (t2) await act(ctx, s, 'type', [t2.ref, ''], { clear: true }).catch(() => {});
            } catch (e) { part.notes.push(`A wrong value could not be tried on ${label(f)}: ${String(e.message).split('\n')[0].slice(0, 120)}`); }
          }
        }
      }
    } finally { spec.busy = false; }
  }
  return part;
}

// ---- what is written -------------------------------------------------------------------------------------------------
function tree(fields) {
  const L = []; let open = [];
  for (const f of fields) {
    let i = 0; while (i < open.length && i < f.groups.length && open[i] === f.groups[i]) i++;
    for (let k = i; k < f.groups.length; k++) L.push('  '.repeat(k) + `- **${f.groups[k]}**`);
    open = f.groups;
    const bits = [];
    if (f.required) bits.push('required');
    if (f.disabled) bits.push('disabled at first');
    if (f.options) bits.push('choices: ' + f.options.map((x) => x || '(empty)').join(' | '));
    if (f.checked) bits.push('chosen at first');
    if (f.value && !f.options) bits.push('starts as ' + q(f.value));
    if (f.placeholder) bits.push('placeholder ' + q(f.placeholder));
    if (f.rules) bits.push(Object.entries(f.rules).map(([k, v]) => `${k}=${v}`).join(' '));
    L.push('  '.repeat(f.groups.length) + `- ${label(f)}${bits.length ? ' · ' + bits.join(' · ') : ''}`);
  }
  return L;
}
const stepLine = (a) => a.action === 'press' ? `press ${a.key}` : a.action === 'upload' ? `attach ${a.files.map((f) => path.basename(f)).join(', ')} to ${a.role} ${q(a.name)}` : a.action === 'select' ? `choose ${q(a.value)} in ${q(a.name)}` : a.action === 'check' ? `${a.role === 'radio' ? 'choose' : 'tick'} ${a.role} ${q(a.name)}` : a.action === 'uncheck' ? `untick ${q(a.name)}` : a.action === 'click' ? `press ${a.role} ${q(a.name)}` : `${a.action === 'fill' ? 'enter' : 'type'} ${a.secret ? '(a secret value, not kept)' : q(a.value)} in ${q(a.name)}${a.enter ? ' and press Enter' : ''}`;

function partDoc(spec, part, i) {
  const n = spec.parts.length, L = [`# Part ${i + 1} of ${n}: ${part.name}`, '',
    `Build this part, then check it before starting the next: \`pilot flow check ${spec.rel || 'SPEC'} URL --part ${i + 1}\`.`,
    'Everything below was observed on the original page. Nothing was inferred; what was not observed is under "Not known".', ''];
  if (part.headings.length) L.push(`Shown on the page: ${part.headings.map(q).join(', ')}`, '');
  L.push(`## Fields (${part.fields.length}), in page order, with the groups they are nested in`, '', ...tree(part.fields), '');
  L.push('## Buttons', '', ...part.buttons.map((b) => `- ${q(b.name)}${b.disabled ? ' (disabled at first)' : ''}${b.name === part.next ? ' · moves on from this part' : ''}`), '');
  L.push('## What changes what', '');
  if (!part.conditions.length) L.push('Changing each radio, checkbox and short list once showed no other field appearing, disappearing or changing.', '');
  for (const c of part.conditions) {
    const w = c.when, lead = w.action === 'select' ? `Choosing ${q(w.to)} in ${q(w.name)}` : w.action === 'uncheck' ? `Unticking ${q(w.name)}` : `${w.role === 'radio' ? 'Choosing' : 'Ticking'} ${w.role} ${q(w.name)}`;
    L.push(`- ${lead}:`);
    for (const f of c.reveals) L.push(`  - shows ${label(f)}${f.groups.length ? ` in ${f.groups.map(q).join(' > ')}` : ''}${f.options ? ` · choices: ${f.options.join(' | ')}` : ''}`);
    for (const f of c.hides) L.push(`  - hides ${f.role} ${q(f.name)}`);
    for (const f of c.options) L.push(`  - ${q(f.name)} then offers: ${f.options.join(' | ')}`);
    for (const f of c.enables) L.push(`  - ${q(f.name)} becomes available`);
    for (const f of c.disables) L.push(`  - ${q(f.name)} becomes unavailable`);
  }
  if (part.conditions.length) L.push('');
  L.push('## Validation, as the original shows it', '');
  const v = part.validation;
  if (!v.empty) L.push('Not recorded for this part.', '');
  else if (v.empty.advances) L.push(`Pressing ${q(part.next)} with nothing filled in moves on. This part does not stop the user.`, '');
  else {
    L.push(`Pressing ${q(part.next)} with the part as it first appears stays on this part${v.empty.messages.length ? ' and shows:' : ' and shows no message.'}`);
    for (const m of v.empty.messages) L.push(`- ${m.name ? `at ${q(m.name)}` : 'not at a field'}: ${q(m.text)}`);
    L.push('');
  }
  const bad = [...v.samples, ...v.tried];
  if (bad.length) { L.push('With a value entered:'); for (const b of bad) L.push(`- ${q(b.name)} = ${q(b.value)} → ${b.accepted ? 'accepted, the page moved on' : b.messages.length ? b.messages.map((m) => q(m.text) + (m.name && m.name !== b.name ? ` (at ${q(m.name)})` : '')).join(', ') : 'no new message'}`); L.push(''); }
  L.push('## The way through, with the values used on the original', '');
  if (!part.actions.length) L.push('Nothing was done on this part after it was recorded.', '');
  part.actions.forEach((a, k) => L.push(`${k + 1}. ${stepLine(a)}`));
  if (part.actions.length) L.push('', i + 1 < n ? `After the last step the original shows part ${i + 1 + 1}: ${spec.parts[i + 1].name}.` : spec.request ? 'After the last step the original sends the request described in `FLOWSPEC.md`.' : 'This is the last part.', '');
  L.push('## Not known', '');
  const tried = new Set(bad.map((b) => b.key)), unk = part.fields.filter((f) => /^(textbox|searchbox|spinbutton)$/.test(f.role) && !tried.has(f.key));
  if (unk.length) L.push(`- Which values these fields refuse beyond being empty: ${unk.map((f) => q(f.name)).join(', ')}. No wrong value was tried on them. Try one on the original with \`pilot flow try "label=NAME" VALUE\` while the part is open, and do not invent a rule.`);
  if (part.conditions.some((c) => c.reveals.length)) L.push('- Fields that only appear after a choice were listed, but their own validation was not tried unless they are in the way through above.');
  L.push('- Anything the server decides (whether a value is taken, already used, in stock) cannot be seen from the page.');
  for (const x of part.notes) L.push(`- ${x}`);
  return L.join('\n') + '\n';
}
function indexDoc(spec) {
  const L = [`# Form flow: ${spec.name}`, '', `Captured from ${spec.url} on ${spec.at.slice(0, 16).replace('T', ' ')}, ${spec.parts.length} part${spec.parts.length === 1 ? '' : 's'}.`, '',
    'Build and check **one part at a time**, in this order. Each part file is complete on its own: its fields and how they nest, what each choice shows or changes, the messages the original shows, and the values that get through it. Do not carry assumptions from one part to the next, and do not add a rule, a field or a message that is not written in the part.', '',
    '| # | Part | Fields | Choices that change the form | Messages recorded | File |', '|---|---|---|---|---|---|',
    ...spec.parts.map((p, i) => `| ${i + 1} | ${p.name} | ${p.fields.length} | ${p.conditions.length} | ${(p.validation.empty && p.validation.empty.messages ? p.validation.empty.messages.length : 0) + p.validation.samples.length + p.validation.tried.length} | \`parts/${pad(i + 1)}-${slugify(p.name, 40)}.md\` |`), '',
    '```bash', `pilot flow check ${spec.rel || 'SPEC'} http://localhost:3000/the/form --part 1   # then --part 2 … ; without --part: every part and the request`, '```', ''];
  L.push('## The request the flow ends with', '');
  if (!spec.request) L.push('No request was recorded. Either the flow was ended before its submit, or the submit sent nothing that changes data.', '');
  else {
    L.push(`\`${spec.request.method} ${spec.request.path}\`, held in the browser and never sent (${spec.request.heldBy}).`, '');
    if (spec.request.map && spec.request.map.length) {
      L.push('| In the request | Value sent | Comes from |', '|---|---|---|');
      for (const m of spec.request.map) L.push(`| \`${m.path}\` | ${m.secret ? '(not kept)' : '`' + JSON.stringify(m.value) + '`'} | ${m.from ? `${q(m.from.name)} (part ${m.from.part})` : 'not something that was typed or chosen: derived by the page, or constant'} |`);
      L.push('');
    } else if (spec.request.body !== undefined) L.push('Body:', '```', typeof spec.request.body === 'string' ? spec.request.body.slice(0, 2000) : JSON.stringify(spec.request.body, null, 1), '```', '');
    L.push('The rebuild has to send the same request for the same entries. Names, nesting and types in the body are part of the contract with the backend.', '');
  }
  L.push('## What the original shows afterwards', '');
  if (spec.after && spec.after.length) { L.push(...spec.after.map((x) => `- ${q(x)}`), ''); if (spec.request) L.push(`The answer to the request was ${spec.request.answer || 'made in the browser'}, so wording that comes from the server (a reference, a total) is what that answer held, not what the real server would say.`, ''); }
  else L.push('Not recorded.', '');
  return L.join('\n') + '\n';
}
function leaves(v, p = '', out = []) {
  if (v !== null && typeof v === 'object') { const e = Array.isArray(v) ? v.map((x, i) => [`[${i}]`, x]) : Object.entries(v).map(([k, x]) => [(p ? '.' : '') + k, x]); if (!e.length) out.push({ path: p, value: v }); for (const [k, x] of e) leaves(x, p + k, out); }
  else out.push({ path: p, value: v });
  return out;
}
/** Each value of the request, with the entry it came from (matched by value; an entry is used once). */
function mapRequest(spec) {
  const body = spec.request && spec.request.body;
  if (!body || typeof body !== 'object') return null;
  const acts = [];
  spec.parts.forEach((p, i) => { const last = new Map(); for (const a of p.actions) if (a.kind === 'field' || a.action === 'click') last.set(a.key || a.role + '|' + a.name + '|' + a.action, { ...a, part: i + 1 }); acts.push(...last.values()); });
  const used = new Set();
  return leaves(body).map((l) => {
    const v = low(l.value);
    const pick = (test) => acts.find((a) => !used.has(a) && test(a));
    const a = pick((x) => (x.action === 'fill' || x.action === 'type' || x.action === 'select') && !x.secret && low(x.value) === v && v !== '')
      || pick((x) => x.action === 'select' && v && low(x.value).startsWith(v))
      || pick((x) => (x.action === 'check' || (x.action === 'click' && x.role === 'option')) && low(x.name) === v)
      || pick((x) => x.action === 'upload' && x.files.some((f) => low(path.basename(f)) === v));
    if (a) used.add(a);
    return { path: l.path, value: l.value, from: a ? { name: a.name, role: a.role, part: a.part } : null };
  });
}
function write(spec) {
  const dir = ensureDir(spec.dir); ensureDir(path.join(dir, 'parts'));
  // files that were attached travel with the spec, so the check can attach the same ones
  for (const p of spec.parts) for (const a of p.actions) if (a.action === 'upload') a.files = a.files.map((f) => { try { if (path.isAbsolute(f) && fs.statSync(f).size <= 2e6) { ensureDir(path.join(dir, 'files')); fs.copyFileSync(f, path.join(dir, 'files', path.basename(f))); return path.join('files', path.basename(f)); } } catch {} return f; });
  const { busy, open, logStart, s, ...keep } = spec;
  fs.writeFileSync(path.join(dir, 'flowspec.json'), JSON.stringify({ version: 1, ...keep, parts: spec.parts.map(({ first, ...p }) => p) }, null, 1));
  fs.writeFileSync(path.join(dir, 'FLOWSPEC.md'), indexDoc(spec));
  spec.parts.forEach((p, i) => fs.writeFileSync(path.join(dir, 'parts', `${pad(i + 1)}-${slugify(p.name, 40)}.md`), partDoc(spec, p, i)));
}
function partSummary(part, i) {
  const L = [`part ${i + 1}  ${part.name}  ·  ${part.fields.length} field${part.fields.length === 1 ? '' : 's'}, ${part.buttons.length} button${part.buttons.length === 1 ? '' : 's'}`, ...tree(part.fields).map((l) => '  ' + l.replace(/\*\*/g, ''))];
  for (const c of part.conditions) L.push(`  when ${q(c.when.name)} → ${c.when.to}: ${[c.reveals.length && 'shows ' + c.reveals.map((f) => q(f.name)).join(', '), c.hides.length && 'hides ' + c.hides.map((f) => q(f.name)).join(', '), c.options.length && c.options.map((f) => `${q(f.name)} offers ${f.options.length} choices`).join(', '), c.enables.length && c.enables.map((f) => q(f.name)).join(', ') + ' available'].filter(Boolean).join(' · ')}`);
  const v = part.validation;
  if (v.empty && v.empty.advances) L.push(`  ${q(part.next)} with nothing filled in: moves on`);
  else if (v.empty) L.push(`  ${q(part.next)} with nothing filled in: stays, ${v.empty.messages.length} message${v.empty.messages.length === 1 ? '' : 's'}${v.empty.messages.length ? ' · ' + v.empty.messages.slice(0, 6).map((m) => q(m.text)).join(', ') : ''}`);
  for (const b of v.samples) L.push(`  ${q(b.name)} = ${q(b.value)} → ${b.messages.map((m) => q(m.text)).join(', ') || 'no new message'}`);
  for (const x of part.notes) L.push(`  note: ${x}`);
  return L;
}

// ---- checking a rebuild --------------------------------------------------------------------------------------------
async function waitFor(s, key, ms = 4000) { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (await find(s, { key })) return true; await sleep(200); } return false; }
async function redo(ctx, s, dir, a) {
  if (a.action === 'press') return act(ctx, s, 'press', [a.key]);
  const t = a.kind === 'field' ? await find(s, { key: a.key }) : await find(s, { role: a.role, name: a.name });
  if (!t) throw new Error(`there is no ${a.role} called ${q(a.name)}`);
  if (a.action === 'upload') return act(ctx, s, 'upload', [t.ref, ...a.files.map((f) => (path.isAbsolute(f) ? f : path.join(dir, f)))]);
  if (a.action === 'select') return act(ctx, s, 'select', [t.ref, a.value]);
  if (a.action === 'check' || a.action === 'uncheck' || a.action === 'click') return act(ctx, s, a.action, [t.ref]);
  return act(ctx, s, 'type', [t.ref, a.secret ? 'Sim-Secret-1!' : a.value], { clear: a.action === 'fill', enter: !!a.enter });
}
function bodyDiff(want, got) {
  const W = new Map(leaves(want).map((l) => [l.path, l.value])), G = new Map(leaves(got).map((l) => [l.path, l.value])), out = [];
  for (const [p, v] of W) { if (!G.has(p)) out.push(`\`${p}\` is missing (the original sends ${JSON.stringify(v)})`); else if (JSON.stringify(G.get(p)) !== JSON.stringify(v)) out.push(`\`${p}\` is ${JSON.stringify(G.get(p))}, the original sends ${JSON.stringify(v)}`); }
  for (const [p, v] of G) if (!W.has(p)) out.push(`\`${p}\` = ${JSON.stringify(v)} is not in the original's request`);
  return out;
}
async function checkPart(ctx, s, spec, part, i, full) {
  const R = { part: i + 1, name: part.name, problems: [], counts: {}, blocked: null };
  const bad = (kind, text) => R.problems.push({ kind, text });
  if (part.fields[0] && !(await waitFor(s, part.fields[0].key))) { bad('fields', `${label(part.fields[0])}, the first field of this part, is not on the page`); }
  let now = await snap(s);
  const first = now.lines;
  let vOk = 0, vTotal = 0;
  const done = () => { if (R.counts.validation === true) R.counts.validation = `${vOk}/${vTotal}`; return R; };
  /** Enter a value the original refuses, press the part's button, and compare what is said. false: the page left the part. */
  const wrong = async (b) => {
    vTotal += b.messages.length;
    const t = await find(s, { key: b.key }); if (!t) { bad('validation', `${q(b.name)} is not there to try ${q(b.value)} on`); return true; }
    try {
      const b4 = await snap(s);
      await act(ctx, s, 'fill', [t.ref, b.value]);
      const nb2 = await button(s, part.next); if (!nb2) { bad('validation', `there is no button called ${q(part.next)}`); return true; }
      await act(ctx, s, 'click', [nb2.ref]); await settle(s, { quiet: 300, max: 3000, dom: true });
      if (overlap(b4, await snap(s)) < 0.5) { bad('validation', `${q(b.name)} = ${q(b.value)} is accepted and the page moves on; the original refuses it with ${b.messages.map((m) => q(m.text)).join(', ') || 'no message'}`); R.blocked = 'the page left this part while a wrong value was being tried'; return false; }
      const g2 = await saidAt(s, first, b.key, b4.lines);
      for (const m of b.messages) { if (g2.some((g) => low(g.text) === low(m.text))) vOk++; else bad('validation', `${q(b.name)} = ${q(b.value)}: the original says ${q(m.text)}, the rebuild ${g2.length ? 'says ' + g2.map((g) => q(g.text)).join(', ') : 'shows no new message'}`); }
      const t2 = await find(s, { key: b.key }); if (t2) await act(ctx, s, 'type', [t2.ref, ''], { clear: true }).catch(() => {});
    } catch (e) { bad('validation', `${q(b.name)} = ${q(b.value)} could not be tried: ${String(e.message).split('\n')[0].slice(0, 120)}`); }
    return true;
  };
  if (full) {
    // fields: the same ones, of the same kind, nested the same way
    const N = new Map(now.fields.map((f) => [bare(f.key), f])), W = new Map(part.fields.map((f) => [bare(f.key), f]));
    let ok = 0;
    for (const [k, f] of W) {
      const g = N.get(k);
      if (!g) { bad('fields', `missing: ${label(f)}${f.groups.length ? ` (in ${f.groups.map(q).join(' > ')})` : ''}`); continue; }
      const d = [];
      if (g.type !== f.type) d.push(`is a ${g.type} field, the original's is ${f.type}`);
      if (!!g.required !== !!f.required) d.push(f.required ? 'is not marked required' : 'is marked required, the original\'s is not');
      if (f.options && JSON.stringify(g.options || []) !== JSON.stringify(f.options)) d.push(`offers ${(g.options || []).join(' | ') || 'nothing'}, the original offers ${f.options.join(' | ')}`);
      if (!!g.disabled !== !!f.disabled) d.push(f.disabled ? 'is available at first, the original\'s is not' : 'is unavailable at first');
      if (g.groups.join(' > ') !== f.groups.join(' > ')) d.push(`is nested in ${g.groups.map(q).join(' > ') || 'no group'}, the original's in ${f.groups.map(q).join(' > ') || 'no group'}`);
      if (d.length) bad('fields', `${label(f)} ${d.join('; ')}`); else ok++;
    }
    for (const [k, g] of N) if (!W.has(k)) bad('fields', `extra: ${label(g)} is not on the original's part`);
    R.counts.fields = `${ok}/${W.size}`;
    // what each choice does
    let okc = 0;
    for (const c of part.conditions) {
      const t = await find(s, { key: c.when.key });
      const lead = `${q(c.when.name)} → ${c.when.to}`;
      if (!t) { bad('conditions', `${lead}: the control is not there`); continue; }
      try {
        const base = await snap(s);
        if (c.when.action === 'select') await act(ctx, s, 'select', [t.ref, c.when.value]); else await act(ctx, s, c.when.action, [t.ref]);
        await settle(s, { quiet: 250, max: 2500, dom: true });
        const d = delta(base, await snap(s)), miss = [];
        const names = (l) => new Set(l.map((f) => bare(f.key)));
        for (const f of c.reveals) {
          const g = d.reveals.find((x) => bare(x.key) === bare(f.key));
          if (!g) { miss.push(`does not show ${label(f)}`); continue; }
          if (g.groups.join(' > ') !== f.groups.join(' > ')) miss.push(`shows ${label(f)} nested in ${g.groups.map(q).join(' > ') || 'no group'}, the original's in ${f.groups.map(q).join(' > ') || 'no group'}`);
          if (g.type !== f.type) miss.push(`shows ${q(f.name)} as a ${g.type} field, the original's is ${f.type}`);
          if (f.options && JSON.stringify(g.options || []) !== JSON.stringify(f.options)) miss.push(`${q(f.name)} offers ${(g.options || []).join(' | ')}, the original ${f.options.join(' | ')}`);
        }
        for (const f of d.reveals) if (!names(c.reveals).has(bare(f.key))) miss.push(`shows ${label(f)}, which the original does not`);
        for (const f of c.hides) if (!names(d.hides).has(bare(f.key))) miss.push(`does not hide ${q(f.name)}`);
        for (const f of c.options) { const g = d.options.find((x) => bare(x.key) === bare(f.key)); if (!g) miss.push(`${q(f.name)} does not get its choices (${f.options.join(' | ')})`); else if (JSON.stringify(g.options) !== JSON.stringify(f.options)) miss.push(`${q(f.name)} then offers ${g.options.join(' | ')}, the original ${f.options.join(' | ')}`); }
        for (const f of c.enables) if (!names(d.enables).has(bare(f.key))) miss.push(`${q(f.name)} does not become available`);
        if (miss.length) bad('conditions', `${lead}: ${miss.join('; ')}`); else okc++;
        if (c.restore.action === 'select') { const t2 = await find(s, { key: c.when.key }); if (t2) await act(ctx, s, 'select', [t2.ref, c.restore.value]).catch(() => {}); }
        else { const t2 = await find(s, { key: c.restore.key }); if (t2) await act(ctx, s, c.restore.action, [t2.ref]).catch(() => {}); }
        await settle(s, { quiet: 200, max: 2000, dom: true });
      } catch (e) { bad('conditions', `${lead}: ${String(e.message).split('\n')[0].slice(0, 140)}`); }
    }
    if (part.conditions.length) R.counts.conditions = `${okc}/${part.conditions.length}`;
    // what it says when left empty, and for the wrong values that were tried on the original
    const v = part.validation;
    if (v.empty && !v.empty.advances && part.next) {
      const nb = await button(s, part.next);
      if (!nb) bad('validation', `there is no button called ${q(part.next)}`);
      else {
        const before = await snap(s);
        await act(ctx, s, 'click', [nb.ref]); await settle(s, { quiet: 300, max: 3000, dom: true });
        const after = await snap(s);
        if (overlap(before, after) < 0.5) { bad('validation', `pressing ${q(part.next)} with nothing filled in moves on; the original stays and shows ${v.empty.messages.length} message${v.empty.messages.length === 1 ? '' : 's'}`); R.blocked = 'the page left this part during the empty check'; return done(); }
        const got = await s.call('formNew', before.lines);
        let okm = 0; const said = new Set();
        for (const m of v.empty.messages) {
          const hit = got.find((g) => low(g.text) === low(m.text));
          if (!hit) { const near = got.find((g) => g.field && m.field && bare(g.field) === bare(m.field)); if (near) said.add(low(near.text)); bad('validation', `left empty${m.name ? `, ${q(m.name)}` : ''}: the original says ${q(m.text)}, the rebuild ${near ? `says ${q(near.text)}` : 'shows no such message'}`); }
          else if (m.field && hit.field && bare(hit.field) !== bare(m.field)) bad('validation', `${q(m.text)} is shown at ${q(hit.name)}, on the original at ${q(m.name)}`);
          else okm++;
        }
        for (const g of got) if (!said.has(low(g.text)) && !v.empty.messages.some((m) => low(m.text) === low(g.text))) bad('validation', `left empty: the rebuild also says ${q(g.text)}${g.name ? ` at ${q(g.name)}` : ''}, the original does not`);
        vOk = okm; vTotal = v.empty.messages.length;
        for (const b of v.samples) { if (!(await wrong(b))) return done(); }
        R.counts.validation = true;
      }
    } else if (v.empty && v.empty.advances && part.next) R.counts.validation = 'none on the original';
  }
  // the way through
  const tried = full && part.next ? part.validation.tried.filter((x) => !x.accepted) : [];
  let k = 0;
  for (const a of part.actions) {
    // a value that was tried part of the way through (on a field a choice had just revealed) is tried at the same point
    for (const b of tried.filter((x) => (x.at || 0) === k)) { if (!(await wrong(b))) return done(); }
    k++;
    try { await redo(ctx, s, spec.dir, a); }
    catch (e) { bad('path', `step ${k} of ${part.actions.length} (${stepLine(a)}) cannot be done: ${String(e.message).split('\n')[0].slice(0, 160)}`); R.blocked = `step ${k} of the way through failed`; R.counts.path = `${k - 1}/${part.actions.length}`; return done(); }
  }
  R.counts.path = `${part.actions.length}/${part.actions.length}`;
  await settle(s, { quiet: 300, max: 3000, dom: true });
  return done();
}

async function check(ctx) {
  const f = ctx.flags, dir = path.resolve(ctx.cwd, ctx.args[1] || '');
  const spec = safeJson((() => { try { return fs.readFileSync(path.join(dir, 'flowspec.json'), 'utf8'); } catch { return ''; } })());
  if (!ctx.args[1] || !spec) throw new Error(`Usage: pilot flow check SPEC URL [--part N]\n${ctx.args[1] ? `Not a flow spec (no flowspec.json): ${dir}` : ''}`);
  let url = ctx.args[2]; if (!url) throw new Error('Usage: pilot flow check SPEC URL [--part N]   (URL is where the rebuilt form starts)');
  if (!/^[a-z]+:/i.test(url)) url = 'http://' + url;
  spec.dir = dir;
  const only = f.part && f.part !== true ? Number(f.part) : null;
  if (only && !(only >= 1 && only <= spec.parts.length)) throw new Error(`This flow has parts 1 to ${spec.parts.length}.`);
  if (!(await ctx.bridge.waitForBrowser(8000))) throw new Error('No browser is connected. Run: pilot setup');
  const browser = ctx.bridge.list().sort((a, b) => b.lastFocus - a.lastFocus)[0];
  const results = [], L = [];
  let request = null;
  await withTempTab(ctx.bridge, browser, url, { vw: 1440, vh: 900 }, async (s) => {
    // nothing the rebuild sends while it is being checked reaches its server: writes are answered here and kept to compare
    const guard = await new Guard(s).start();
    try {
      await settle(s, { max: 8000 });
      const upto = only || spec.parts.length;
      for (let i = 0; i < upto; i++) {
        ctx.log(`part ${i + 1} of ${spec.parts.length}: ${spec.parts[i].name}…`);
        const R = await checkPart(ctx, s, spec, spec.parts[i], i, !only || only === i + 1);
        results.push(R);
        if (R.blocked) break;
        if (i + 1 < spec.parts.length && spec.parts[i + 1].fields[0] && i + 1 < upto + (only ? 0 : 0)) {
          if (!(await waitFor(s, spec.parts[i + 1].fields[0].key))) { R.problems.push({ kind: 'path', text: `after the last step the page does not show part ${i + 2} (${spec.parts[i + 1].name}): its first field, ${label(spec.parts[i + 1].fields[0])}, did not appear` }); R.blocked = 'the next part did not open'; break; }
        }
      }
      if (!only && spec.request && !results.some((r) => r.blocked)) {
        await sleep(600);
        const sent = guard.blocked.filter((b) => b.type !== 'Ping' && !TELEMETRY.test(new URL(b.url).pathname));
        const hit = sent.filter((b) => new URL(b.url).pathname === spec.request.path.split('?')[0]).pop() || sent.pop();
        request = { problems: [] };
        if (!hit) request.problems.push(`nothing was sent when the flow was finished; the original sends ${spec.request.method} ${spec.request.path}`);
        else {
          const p = new URL(hit.url).pathname;
          if (hit.method !== spec.request.method || p !== spec.request.path.split('?')[0]) request.problems.push(`it sends ${hit.method} ${p}, the original ${spec.request.method} ${spec.request.path}`);
          const got = safeJson(hit.body, undefined);
          if (spec.request.body && typeof spec.request.body === 'object') { if (got === undefined || got === null || typeof got !== 'object') request.problems.push('the body is not JSON; the original sends a JSON object'); else request.problems.push(...bodyDiff(spec.request.body, got)); }
          request.sent = `${hit.method} ${p}`;
        }
      }
    } finally { await guard.stop().catch(() => {}); }
  });
  let failed = 0;
  for (const R of results) {
    const c = R.counts, bits = [c.fields && `fields ${c.fields}`, c.conditions && `choices ${c.conditions}`, c.validation && `messages ${c.validation}`, c.path && `way through ${c.path}`].filter(Boolean).join(' · ');
    L.push(`${R.problems.length ? 'FAIL' : 'ok  '}  part ${R.part}  ${R.name}  ·  ${bits}${R.counts.fields ? '' : '  (replayed to reach the part asked for)'}`);
    for (const k of ['fields', 'conditions', 'validation', 'path']) for (const p of R.problems.filter((x) => x.kind === k)) L.push(`        ${k === 'conditions' ? 'choice' : k === 'path' ? 'way through' : k.replace(/s$/, '')}: ${p.text}`);
    if (R.problems.length) { failed++; L.push(`        → the original's behaviour for this part: ${path.join(dir, 'parts', `${pad(R.part)}-${slugify(R.name, 40)}.md`)}`); }
    if (R.blocked) L.push(`        stopped here: ${R.blocked}. Later parts cannot be reached until this one works.`);
  }
  if (request) { L.push(`${request.problems.length ? 'FAIL' : 'ok  '}  request  ${request.sent || 'none'}${request.problems.length ? '' : `  ·  the same ${leaves(spec.request.body || {}).length} values as the original's`}  (held here, not sent to the rebuild's server)`); for (const p of request.problems) L.push(`        request: ${p}`); if (request.problems.length) failed++; }
  const done = results.length, total = only ? only : spec.parts.length;
  L.push('', `result  ${failed || done < total ? `FAIL: ${failed} of ${done + (request ? 1 : 0)} checked item${done + (request ? 1 : 0) === 1 ? '' : 's'} differ${failed === 1 ? 's' : ''} from the original${done < total ? `, ${total - done} part${total - done === 1 ? ' was' : 's were'} not reached` : ''}. Fix the first FAIL and run this again.` : only ? `PASS for part ${only}. ${only < spec.parts.length ? `Next: build part ${only + 1} (${spec.parts[only].name}) and check with --part ${only + 1}.` : 'Run without --part to check every part and the request.'}` : 'PASS: every part and the request behave as on the original.'}`);
  return `flow check  ${spec.name}  →  ${url}${only ? `  (part ${only} of ${spec.parts.length})` : ''}\n` + L.join('\n');
}

// ---- commands --------------------------------------------------------------------------------------------------------
const USAGE = `Usage: pilot flow start NAME [--out DIR] [--live]     begin capturing a form flow on this tab (needs pilot sim on, or pilot guard on)
       pilot flow part "NAME" [--next BUTTON]         record the part showing now: fields, nesting, what choices change, messages
       pilot flow try REF VALUE                       try one wrong value on the open part and record what the page says
       pilot flow end [--submit BUTTON]               finish: writes FLOWSPEC.md, parts/NN-name.md, flowspec.json
       pilot flow check SPEC URL [--part N]           do the same on a rebuild and say where it behaves differently
       pilot flow status | pilot flow cancel`;
const closeOpen = (spec) => { if (spec.open) { spec.parts.push(spec.open); spec.open = null; } };
function heldRequest(s, spec) {
  const sim = s.state.sim, guard = s.state.guard;
  if (sim) {
    const e = sim.log.slice(spec.logStart.sim).filter((x) => x.write && x.method !== 'WS' && /answered here|SENT/.test(x.action || '') && !TELEMETRY.test(String(x.path || '').split('?')[0])).pop();
    if (e) return { method: e.method, path: e.path, body: safeJson(e.request, e.request), heldBy: /SENT/.test(e.action) ? 'SENT to the real server by a rule' : 'by the simulation', answer: e.source ? `the simulation's (${String(e.source).split(':')[0]})` : undefined };
  }
  if (guard) {
    const b = guard.blocked.slice(spec.logStart.guard).filter((x) => x.type !== 'Ping' && !TELEMETRY.test(new URL(x.url).pathname)).pop();
    if (b) { const u = new URL(b.url); return { method: b.method, path: u.pathname + u.search, body: safeJson(b.body, b.body), heldBy: 'by the write guard', answer: 'an empty object from the write guard' }; }
  }
  return null;
}

export const commands = {
  async flow(ctx) {
    const a = ctx.args[0], f = ctx.flags;
    if (a === 'check') return check(ctx);
    if (!a || !/^(start|part|try|end|status|cancel)$/.test(a)) throw new Error(USAGE);
    const t = await ctx.target(), s = t.session;
    let spec = s.state.fspec;
    if (a === 'status') return spec ? `capturing "${spec.name}" → ${spec.dir}\n${spec.parts.length} part${spec.parts.length === 1 ? '' : 's'} recorded${spec.open ? `, part ${spec.parts.length + 1} "${spec.open.name}" open with ${spec.open.actions.length} action${spec.open.actions.length === 1 ? '' : 's'} so far` : ''}` : 'no form flow is being captured on this tab';
    if (a === 'cancel') { if (!spec) return 'no form flow is being captured on this tab'; s.state.fspec = null; s.holds = Math.max(0, s.holds - 1); return `cancelled "${spec.name}"; nothing was written`; }
    if (a === 'start') {
      if (spec) return `already capturing "${spec.name}" on this tab (pilot flow end to finish, pilot flow cancel to drop it)`;
      const name = ctx.args[1]; if (!name) throw new Error(USAGE);
      // Capturing presses buttons with empty and wrong values and ends with the submit. None of that may reach a server.
      if (!s.state.sim && !s.state.guard && !f.live) throw new Error('Capturing a flow presses its buttons with empty and wrong values, and ends with its submit. Switch on `pilot sim on` first (the page gets believable answers and the submit is recorded, not sent), or `pilot guard on`. For a page that is yours to submit for real, add --live.');
      const info = await s.call('info');
      const host = (() => { try { return new URL(info.url).hostname.replace(/^www\./, ''); } catch { return 'page'; } })();
      const dir = path.resolve(ctx.cwd, f.out && f.out !== true ? f.out : path.join(pilotDir(ctx.cwd).dir, 'flowspecs', `${slugify(host, 30)}-${slugify(name, 30)}-${stamp()}`));
      spec = s.state.fspec = { name, url: info.url, at: new Date().toISOString(), dir, rel: ((r) => (!r ? '.' : r.startsWith('..') ? dir : r))(path.relative(ctx.cwd, dir)), live: !!f.live, parts: [], open: null, busy: false, request: null, after: [], logStart: { sim: s.state.sim ? s.state.sim.log.length : 0, guard: s.state.guard ? s.state.guard.blocked.length : 0 } };
      s.sticky = true; s.holds++;
      return `capturing "${name}"  →  ${dir}\nnext     open the first step and record it:  pilot flow part "NAME" --next "Next"     (--next: the button that moves on)\n         then fill it in with pilot fill / select / check / click as usual, press its button, and record the next part.\n         pilot flow end --submit "BUTTON" when the last part is filled in.`;
    }
    if (!spec) throw new Error('No form flow is being captured on this tab. Start one: pilot flow start NAME');
    if (a === 'part') {
      const name = ctx.args[1]; if (!name) throw new Error(USAGE);
      closeOpen(spec);
      const part = await capturePart(ctx, s, spec, name, { next: f.next && f.next !== true ? String(f.next) : null, probe: !f['no-probe'], empty: !!f['buttons-only'] });
      spec.open = part;
      return [...partSummary(part, spec.parts.length), `next     fill this part in and press ${part.next ? q(part.next) : 'its button'} (what you do is recorded as its way through); pilot flow try REF VALUE records a rule;`, `         then pilot flow part "NEXT NAME" --next BUTTON, or pilot flow end --submit BUTTON on the last part`].join('\n');
    }
    if (a === 'try') {
      const part = spec.open; if (!part) throw new Error('No part is open. Record one first: pilot flow part "NAME" --next BUTTON');
      if (!part.next) throw new Error('This part was recorded without --next, so there is no button to press after the value. Record it again: pilot flow part "NAME" --next BUTTON');
      const ref = ctx.args[1], value = ctx.args[2];
      if (!ref || value === undefined) throw new Error('Usage: pilot flow try REF VALUE   (a field of the open part, and a value to see refused)');
      const who = await s.call('formKey', ref, null);
      if (!who || who.kind !== 'field') throw new Error(`${ref} is not a field of this part.`);
      spec.busy = true;
      try {
        const b4 = await snap(s);
        await act(ctx, s, 'fill', [ref, value]);
        const nb = await button(s, part.next); if (!nb) throw new Error(`The button ${q(part.next)} is not on the page any more.`);
        await act(ctx, s, 'click', [nb.ref]); await settle(s, { quiet: 300, max: 3000, dom: true });
        const now = await snap(s);
        if (overlap(b4, now) < 0.5) { part.validation.tried.push({ key: who.key, name: who.name, value, messages: [], accepted: true, at: part.actions.length }); return `${q(who.name)} = ${q(value)} was ACCEPTED: the page moved on from this part. Recorded as accepted. Go back to the part before continuing.`; }
        const messages = await saidAt(s, part.first || b4.lines, who.key, b4.lines);
        part.validation.tried.push({ key: who.key, name: who.name, value, messages, at: part.actions.length });
        const t2 = await find(s, { key: who.key }); if (t2) await act(ctx, s, 'type', [t2.ref, ''], { clear: true }).catch(() => {});
        return `${q(who.name)} = ${q(value)} → ${messages.length ? messages.map((m) => q(m.text) + (m.name && m.name !== who.name ? ` (at ${q(m.name)})` : '')).join(', ') : 'no new message (the part stayed; the value may be refused silently, or an earlier message still stands)'}\nrecorded; the field was emptied again`;
      } finally { spec.busy = false; }
    }
    // end
    let lastLines = spec.open ? null : null;
    if (f.submit && f.submit !== true) {
      if (!s.state.sim && !s.state.guard && !spec.live) throw new Error('The submit must not reach a server: switch on `pilot sim on` (or `pilot guard on`) first.');
      const nb = await button(s, String(f.submit));
      if (!nb) throw new Error(`No button or link is called ${q(f.submit)}.`);
      lastLines = (await snap(s)).lines;
      await act(ctx, s, 'click', [nb.ref]);   // recorded as the last step of the open part
      await settle(s, { quiet: 400, max: 5000, dom: true }); await sleep(400);
    }
    closeOpen(spec);
    if (!spec.parts.length) throw new Error('No part was recorded, so there is nothing to write. pilot flow part "NAME" --next BUTTON records one; pilot flow cancel drops the capture.');
    spec.request = heldRequest(s, spec);
    if (spec.request) spec.request.map = mapRequest(spec);
    if (lastLines) spec.after = (await s.call('formNew', lastLines).catch(() => [])).map((m) => m.text).slice(0, 12);
    // a secret that was typed is never written: not in the way through, and not where the request carried it
    write(spec);
    s.state.fspec = null; s.holds = Math.max(0, s.holds - 1);
    const L = [`flow spec  ${spec.name}  →  ${spec.dir}`, ...spec.parts.map((p, i) => `  part ${i + 1}  ${p.name}  ·  ${p.fields.length} fields · ${p.conditions.length} choices that change the form · ${(p.validation.empty && p.validation.empty.messages ? p.validation.empty.messages.length : 0) + p.validation.samples.length + p.validation.tried.length} messages · ${p.actions.length} steps through`)];
    L.push(spec.request ? `  request  ${spec.request.method} ${spec.request.path}  ·  held ${spec.request.heldBy}${spec.request.map ? `  ·  ${spec.request.map.filter((m) => m.from).length}/${spec.request.map.length} values traced to an entry` : ''}` : '  request  none recorded (no submit was made, or it sent nothing that changes data)');
    L.push(`read     ${path.join(spec.dir, 'FLOWSPEC.md')}, then one file of parts/ at a time`, `check    pilot flow check ${spec.rel} URL --part 1`);
    return L.join('\n');
  },
};
