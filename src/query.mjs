// `pilot query`: ask a clone kit about a few elements instead of reading its files. Returns the exact declarations of
// the elements that match a text or a simple selector, the text style they inherit, where they sit, and (on request)
// their subtree or a short summary of the page, each within a size budget. Reads the kit on disk; needs no browser.
import fs from 'node:fs';
import path from 'node:path';
import { safeJson } from './util.mjs';

const TEXT_PROPS = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'color', 'text-align', 'text-transform', 'white-space'];
const INHERITED = new Set([...TEXT_PROPS, 'word-spacing', 'text-indent', 'cursor', 'visibility', 'list-style-type', 'direction', '-webkit-font-smoothing', 'font-feature-settings', 'font-variation-settings', 'text-rendering']);
const BOX = /^(background|border|box-shadow|padding|outline)/;
const TAGS = new Set('a abbr address article aside audio b blockquote body button canvas caption code dd details dialog div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input label legend li main nav ol optgroup option p picture pre section select small span strong sub summary sup svg table tbody td textarea tfoot th thead tr ul video'.split(' '));
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const fam0 = (f) => String(f || '').split(',')[0].trim().replace(/^["']|["']$/g, '');

/** One alternative of a query → a test on a node. `text=…` and `tag=…` force a reading; `tag:words` asks for both. */
function matcher(q) {
  q = q.trim();
  let m;
  if ((m = /^text=(.*)$/i.exec(q))) return { text: m[1].toLowerCase() };
  if ((m = /^tag=([a-z][a-z0-9]*)$/i.exec(q))) return { tag: m[1].toLowerCase() };
  if ((m = /^([a-z][a-z0-9]*)?((?:\[[^\]]+\])+)$/i.exec(q))) {
    const attrs = [...m[2].matchAll(/\[\s*([\w:-]+)\s*(?:([*^$]?=)\s*["']?([^"'\]]*)["']?)?\s*\]/g)].map((a) => ({ name: a[1].toLowerCase(), op: a[2] || '', value: a[3] === undefined ? '' : a[3] }));
    return { tag: m[1] ? m[1].toLowerCase() : null, attrs };
  }
  if ((m = /^([a-z][a-z0-9]*):(.+)$/i.exec(q)) && TAGS.has(m[1].toLowerCase())) return { tag: m[1].toLowerCase(), text: m[2].trim().toLowerCase() };
  if (/^[a-z][a-z0-9]*$/.test(q) && TAGS.has(q)) return { tag: q };
  return { text: q.toLowerCase() };
}
const attrOk = (node, a) => {
  const v = (node.a || {})[a.name];
  if (v === undefined) return false;
  if (!a.op) return true;
  const s = String(v);
  return a.op === '=' ? s === a.value : a.op === '*=' ? s.includes(a.value) : a.op === '^=' ? s.startsWith(a.value) : s.endsWith(a.value);
};

/** Every element of the IR tree with its ancestors, its text, and the text style it ends up with. */
function index(tree) {
  const all = [];
  const go = (n, parent, inh, depth) => {
    const base = (n.d && n.d['']) || {};
    const style = { ...inh };
    for (const [k, v] of Object.entries(base)) if (INHERITED.has(k)) style[k] = v;
    const e = { n, parent, style, depth, own: norm((n.c || []).filter((c) => typeof c === 'string').join(' ')), text: '' };
    all.push(e);
    let text = '';
    for (const c of n.c || []) { if (typeof c === 'string') text += c + ' '; else text += go(c, e, style, depth + 1) + ' '; }
    e.text = norm(text);
    return e.text;
  };
  go(tree, null, {}, 0);
  return all;
}
const pathOf = (e) => { const p = []; for (let x = e; x && p.length < 5; x = x.parent) p.unshift(x.n.t); return (e.depth > 4 ? '… > ' : '') + p.join(' > '); };
const decls = (d) => Object.entries(d).map(([k, v]) => `${k}:${v}`).join('; ');
const textLine = (s) => {
  const out = [`${fam0(s['font-family']) || '?'} ${s['font-size'] || '?'}/${s['line-height'] || 'normal'}`, `weight ${s['font-weight'] || '400'}`, s.color || ''];
  if (s['letter-spacing'] && !/^(normal|0px)$/.test(s['letter-spacing'])) out.push('spacing ' + s['letter-spacing']);
  if (s['text-transform'] && s['text-transform'] !== 'none') out.push(s['text-transform']);
  if (s['text-align'] && /center|right|end|justify/.test(s['text-align'])) out.push(s['text-align']);
  if (s['font-style'] && s['font-style'] !== 'normal') out.push(s['font-style']);
  return out.filter(Boolean).join(' · ');
};
const drawsBox = (n) => Object.keys((n.d && n.d['']) || {}).some((k) => BOX.test(k));
const attrsOf = (n) => Object.entries(n.a || {}).filter(([k]) => /^(href|src|alt|type|name|placeholder|role|aria-label|value|for|id)$/.test(k)).map(([k, v]) => `${k}=${cut(String(v), 70)}`).join(' ');

function describe(e, boxes, o) {
  const n = e.n, L = [];
  const where = boxes.get(e) ? `  at [${boxes.get(e).join(',').replace(/^(-?\d+),(-?\d+),(\d+),(\d+)$/, '$1,$2 $3×$4')}]` : '';
  L.push(`${n.t}${e.text ? ` "${cut(e.text, 70)}"` : ''}${attrsOf(n) ? '  ' + attrsOf(n) : ''}${where}`);
  L.push(`  in     ${pathOf(e)}`);
  const base = (n.d && n.d['']) || {};
  if (Object.keys(base).length) L.push(`  own    ${decls(base)}`);
  if (e.text) L.push(`  text   ${textLine(e.style)}`);
  // the box around a bare piece of text is usually drawn by a parent: say which, and what it declares
  if (!drawsBox(n)) { let p = e.parent, up = 0; while (p && up < 3 && !drawsBox(p.n)) { p = p.parent; up++; } if (p && up < 3 && p.text === e.text) L.push(`  box    drawn by its ${p.n.t}${up ? ` (${up + 1} levels up)` : ' parent'}: ${decls((p.n.d && p.n.d['']) || {})}`); }
  for (const [variant, d] of Object.entries(n.d || {})) if (variant && Object.keys(d).length) L.push(`  ${variant.padEnd(6)} ${decls(d)}`);
  if (o.tree) L.push(...treeLines(e, o.budget).map((l) => '  ' + l));
  return L;
}
/** The subtree as an outline: tag, own text, the declarations that decide layout and look. Stops at the budget. */
function treeLines(e, budget = 6000) {
  const out = ['tree'];
  let used = 0, dropped = 0;
  const go = (n, depth) => {
    if (typeof n === 'string') return;
    const base = (n.d && n.d['']) || {}, own = norm((n.c || []).filter((c) => typeof c === 'string').join(' '));
    const line = '  '.repeat(Math.min(depth, 12)) + n.t + (own ? ` "${cut(own, 60)}"` : '') + (Object.keys(base).length ? '  ' + cut(decls(base), 260) : '');
    if (used + line.length > budget) { dropped++; return; }
    used += line.length + 1; out.push(line);
    for (const c of n.c || []) go(c, depth + 1);
  };
  go(e.n, 1);
  if (dropped) out.push(`  … ${dropped} more elements (raise --budget, or query something inside)`);
  return out;
}

function summary(dir, kit, ir, all) {
  const L = [`kit      ${dir}`, `page     ${kit.title || ir.title || ''}  ${kit.url || ir.url || ''}`];
  if (kit.viewport) L.push(`size     captured at ${kit.viewport.vw}×${kit.viewport.vh}${kit.doc ? `, page ${kit.doc.w || kit.doc.docW || kit.viewport.vw}×${kit.doc.h || kit.doc.docH || '?'}` : ''} · ${all.length} elements with style data`);
  const secs = kit.sections || [];
  if (secs.length) { L.push(`sections ${secs.length}  (pilot verify KIT URL --section N compares one)`); for (const s of secs.slice(0, 24)) L.push(`  ${String(s.i + 1).padStart(2)}  y ${s.box[1]}–${s.box[1] + s.box[3]}  ${s.name}`); if (secs.length > 24) L.push(`  … ${secs.length - 24} more in kit.json`); }
  const tok = safeJson(read(path.join(dir, 'design', 'tokens.json'))) || {};
  const top = (list, n, f) => (list || []).slice(0, n).map(f).join('  ');
  if (tok.typeScale) L.push('type     ' + top(tok.typeScale, 6, (t) => `${t.family} ${t.size}/${t.lineHeight} ${t.weight} ×${t.uses}`));
  if (tok.colors) for (const k of Object.keys(tok.colors).slice(0, 3)) L.push(`colours  ${k}: ` + top(tok.colors[k], 5, (c) => `${c.value} ×${c.uses}`));
  if (tok.radii) L.push('radius   ' + top(tok.radii, 5, (r) => `${r.value} ×${r.uses}`));
  if (tok.breakpoints) L.push('breaks   ' + top(tok.breakpoints, 6, (b) => b.value));
  L.push('next     pilot query KIT "Some text"      exact styles of the elements with that text', '         pilot query KIT nav --tree       one element and what is inside it', '         pilot query KIT "button:Start" a[href*=pricing]   several at once; tag:text and [attr] forms');
  return L.join('\n');
}

export const commands = {
  async query(ctx) {
    const f = ctx.flags;
    if (!ctx.args[0]) throw new Error('Usage: pilot query KIT "text" | tag | tag:text | [attr=value] ...  [--max 8] [--tree] [--budget 6000] [--json]\n       pilot query KIT --summary');
    const dir = path.resolve(ctx.cwd, ctx.args[0]);
    const kit = safeJson(read(path.join(dir, 'kit.json')));
    if (!kit) throw new Error(`Not a clone kit (no kit.json): ${dir}`);
    const ir = safeJson(read(path.join(dir, 'scaffold', 'ir.json')));
    if (!ir || !ir.tree) throw new Error(`This kit has no per-element style data (${path.join(dir, 'scaffold', 'ir.json')}). Capture it again without --lite or --no-scaffold.`);
    const all = index(ir.tree);
    const queries = ctx.args.slice(1).flatMap((a) => String(a).split('|')).map((s) => s.trim()).filter(Boolean);
    if (f.summary || !queries.length) return summary(dir, kit, ir, all);
    const max = f.max && f.max !== true ? Math.max(1, Number(f.max)) : 8, budget = f.budget && f.budget !== true ? Math.max(500, Number(f.budget)) : 6000;

    // where each text element sits on the page, from the measured layout (matched by its words, in page order)
    const layout = safeJson(read(path.join(dir, 'design', 'layout.json'))) || { items: [] };
    const byText = new Map();
    for (const it of layout.items) if (it.text) { const k = norm(it.text).toLowerCase(); if (!byText.has(k)) byText.set(k, []); byText.get(k).push(it); }
    const boxes = new Map(), taken = new Set();
    const place = (e) => { const list = byText.get((e.own || e.text).toLowerCase()) || []; const it = list.find((x) => !taken.has(x)); if (it) { taken.add(it); boxes.set(e, it.box); } };

    const out = [], json = [];
    for (const q of queries) {
      const m = matcher(q);
      let hits = all.filter((e) => (!m.tag || e.n.t === m.tag) && (!m.attrs || m.attrs.every((a) => attrOk(e.n, a))) && (m.text === undefined || e.text.toLowerCase().includes(m.text)));
      // a text sits in every ancestor too: keep the innermost elements that hold it
      if (m.text !== undefined && !m.tag && !m.attrs) hits = hits.filter((e) => !hits.some((o) => o !== e && o.parent && (() => { for (let p = o.parent; p; p = p.parent) if (p === e) return true; return false; })()));
      for (const e of all) if (e.own) place(e);
      const shown = hits.slice(0, max);
      out.push(`query   ${q}  →  ${hits.length} element${hits.length === 1 ? '' : 's'}${hits.length > max ? `, the first ${max} shown (--max N for more)` : ''}`);
      if (!hits.length) out.push(m.text !== undefined && !m.tag ? '  nothing on the captured page holds that text. Try fewer words, or a tag: pilot query KIT button' : '  no element matches. Forms: "text", tag, tag:text, [attr=value], tag[attr*=part]');
      // identical elements (the same declarations, e.g. every row of a list) are printed once
      const seen = new Map();
      for (const e of shown) {
        const sig = JSON.stringify([e.n.t, e.n.d, e.style]);
        if (seen.has(sig) && !f.tree) { seen.get(sig).same.push(e); continue; }
        const rec = { e, same: [] }; seen.set(sig, rec);
      }
      let i = 0;
      for (const rec of seen.values()) {
        const lines = describe(rec.e, boxes, { tree: !!f.tree, budget });
        out.push(`${++i}  ${lines[0]}`, ...lines.slice(1));
        if (rec.same.length) out.push(`  same   ${rec.same.length} more with exactly these styles: ${cut(rec.same.map((x) => `"${cut(x.text, 24)}"`).join(', '), 200)}`);
        json.push({ query: q, tag: rec.e.n.t, text: rec.e.text, attrs: rec.e.n.a || {}, box: boxes.get(rec.e) || null, declarations: rec.e.n.d || {}, textStyle: Object.fromEntries(TEXT_PROPS.filter((k) => rec.e.style[k] !== undefined).map((k) => [k, rec.e.style[k]])), sameStyles: rec.same.map((x) => x.text) });
      }
    }
    return f.json ? JSON.stringify(json, null, 1) : out.join('\n');
  },
};
