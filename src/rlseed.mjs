// Seed data for a clone, shaped like the original's and made up from start to finish (`pilot rl seed`, src/rl.mjs).
// The lists the original's API returned are read for their structure only: field names, nesting, types, formats
// (email, date, id, url …), number ranges, how often a field is empty, and the few values a field takes when it is an
// enumeration (status, type, channel). Records are then generated from that, with a fixed random seed so the same
// command always writes the same data. No captured string is copied except an enumeration value, and not one of those
// that looks personal. Pure functions: no browser, no network.

const SKIP_PATH = /^(_|__)/;

/** Small seeded generator (mulberry32): the same seed gives the same data, run after run. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)] };
}

const FIRST = ['Ava', 'Noah', 'Mila', 'Leo', 'Ines', 'Omar', 'Lena', 'Ravi', 'Sofia', 'Kenji', 'Amara', 'Lucas', 'Nora', 'Ezra', 'Priya', 'Hugo', 'Zara', 'Felix', 'Iris', 'Mateo'];
const LAST = ['Marlowe', 'Okafor', 'Lindgren', 'Castell', 'Varga', 'Hollis', 'Mendez', 'Arden', 'Kowal', 'Brennan', 'Sato', 'Delacroix', 'Iqbal', 'Fenwick', 'Rios', 'Halloran', 'Novak', 'Quill', 'Ashby', 'Moreau'];
const NOUNS = ['Linen Shirt', 'Canvas Tote', 'Walnut Desk Lamp', 'Ceramic Mug', 'Wool Throw', 'Trail Backpack', 'Glass Carafe', 'Cotton Hoodie', 'Leather Wallet', 'Bamboo Tray', 'Steel Bottle', 'Field Notebook'];
const WORDS = ['bright', 'quiet', 'spring', 'harbor', 'summit', 'meadow', 'copper', 'velvet', 'cedar', 'atlas', 'ember', 'river', 'north', 'orbit', 'maple', 'coast'];
const SENT = ['Arrived quickly and looks great.', 'Good quality for the price.', 'Fits well, would order again.', 'The colour is a little lighter than shown.', 'Exactly what I needed.', 'Packaging could be better, product is fine.', 'Comfortable and well made.', 'Took a while to arrive but worth it.'];

const ISO_DT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const ISO_D = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{12,}$/i;
const EMAIL = /^[\w.+-]+@[\w-]+\.[\w.-]{2,}$/;
const URL_RE = /^https?:\/\//i;
const PHONE = /^\+?[\d\s().-]{8,18}$/;
const COLOR = /^#[0-9a-f]{3,8}$/i;
const NUMSTR = /^\d+$/;

/** What kind of string a set of samples is. */
function stringKind(vals, key) {
  const ok = (re) => vals.length && vals.every((v) => re.test(v));
  if (ok(EMAIL)) return 'email';
  if (ok(UUID)) return 'uuid';
  if (ok(ISO_DT)) return 'datetime';
  if (ok(ISO_D)) return 'date';
  if (ok(URL_RE)) return /image|img|photo|avatar|thumb|logo|picture/i.test(key) || vals.every((v) => /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(v)) ? 'image' : 'url';
  if (ok(COLOR)) return 'color';
  if (ok(NUMSTR) && /id$|_id|Id$|number|code/i.test(key)) return 'numeric-id';
  if (ok(HEX) && /id$|_id|Id$|key|token|hash/i.test(key)) return 'hex-id';
  if (ok(PHONE) && /phone|mobile|tel/i.test(key)) return 'phone';
  return 'text';
}

/**
 * The schema of a list of objects: per field, its type and how to make a value like it.
 * `personal` is a predicate on strings (the account's own values, emails …): such a value is never kept as an enum.
 */
export function inferSchema(items, { personal = () => false, depth = 0 } = {}) {
  const fields = {};
  const keys = [...new Set(items.flatMap((o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : [])))].filter((k) => !SKIP_PATH.test(k));
  for (const k of keys) {
    const vals = items.map((o) => (o && typeof o === 'object' ? o[k] : undefined));
    const present = vals.filter((v) => v !== undefined && v !== null);
    const f = { nulls: +(1 - present.length / Math.max(1, vals.length)).toFixed(2) };
    const types = [...new Set(present.map((v) => (Array.isArray(v) ? 'array' : typeof v)))];
    f.type = types.length === 1 ? types[0] : types.length ? 'mixed' : 'null';
    if (f.type === 'number') {
      f.min = Math.min(...present); f.max = Math.max(...present); f.int = present.every(Number.isInteger);
      if (/id$|_id|Id$/.test(k) && f.int) f.kind = 'numeric-id';
    } else if (f.type === 'boolean') {
      f.trueRatio = +(present.filter(Boolean).length / present.length).toFixed(2);
    } else if (f.type === 'string') {
      f.kind = stringKind(present, k);
      f.minLen = Math.min(...present.map((v) => v.length)); f.maxLen = Math.max(...present.map((v) => v.length));
      // an enumeration: few distinct short values that recur, none of them personal
      const distinct = [...new Set(present)];
      if (f.kind === 'text' && distinct.length <= 8 && present.length >= 2 && distinct.length < present.length && distinct.every((v) => v.length <= 32 && !personal(v) && !/@|\d{5,}/.test(v))) {
        f.kind = 'enum';
        f.values = distinct.map((v) => ({ v, w: present.filter((x) => x === v).length }));
      } else if (f.kind === 'text' && distinct.length === 1 && present.length === 1 && present[0].length <= 24 && /status|state|type|kind|channel|role|plan|level|tier|category/i.test(k) && !personal(present[0])) {
        f.kind = 'enum'; f.values = [{ v: present[0], w: 1 }];
      }
    } else if (f.type === 'object' && depth < 4) {
      f.schema = inferSchema(present, { personal, depth: depth + 1 });
    } else if (f.type === 'array') {
      const lens = present.map((a) => a.length);
      f.minItems = Math.min(...lens); f.maxItems = Math.max(...lens);
      const inner = present.flat();
      if (inner.length && inner.every((x) => x && typeof x === 'object' && !Array.isArray(x)) && depth < 4) f.items = { type: 'object', schema: inferSchema(inner, { personal, depth: depth + 1 }) };
      else if (inner.length) { const t = [...new Set(inner.map((x) => typeof x))]; f.items = { type: t.length === 1 ? t[0] : 'mixed' }; if (f.items.type === 'string') { f.items.kind = stringKind(inner, k); const d = [...new Set(inner)]; if (d.length <= 8 && d.every((v) => v.length <= 32 && !personal(v))) { f.items.kind = 'enum'; f.items.values = d.map((v) => ({ v, w: 1 })); } } }
    }
    fields[k] = f;
  }
  return fields;
}

const pickWeighted = (r, values) => { const total = values.reduce((n, x) => n + x.w, 0); let x = r.next() * total; for (const v of values) { x -= v.w; if (x <= 0) return v.v; } return values[values.length - 1].v; };
const pad = (n, w = 2) => String(n).padStart(w, '0');

function textFor(key, f, r, i, person) {
  const k = key.toLowerCase();
  if (/first.?name/.test(k)) return person.first;
  if (/last.?name|surname/.test(k)) return person.last;
  if (/(^|_)name$|full.?name|display.?name|author|customer|reviewer|user.?name|contact/.test(k)) return `${person.first} ${person.last.slice(0, 1)}.`;
  if (/title|subject|headline/.test(k)) return `${r.pick(WORDS)[0].toUpperCase()}${r.pick(WORDS).slice(1)} ${r.pick(['update', 'launch', 'offer', 'newsletter', 'collection', 'reminder'])}`;
  if (/product|item|sku.?name/.test(k)) return r.pick(NOUNS);
  if (/sku|code|slug|handle/.test(k)) return `${r.pick(WORDS)}-${100 + i}`;
  if (/city/.test(k)) return r.pick(['Lisbon', 'Austin', 'Leeds', 'Osaka', 'Pune', 'Bergen']);
  if (/country/.test(k)) return r.pick(['Portugal', 'United States', 'United Kingdom', 'Japan', 'India', 'Norway']);
  if (/address|street/.test(k)) return `${10 + i} ${r.pick(WORDS)[0].toUpperCase()}${r.pick(WORDS).slice(1)} Street`;
  if (/body|content|text|comment|review|message|description|note/.test(k)) return r.pick(SENT);
  const len = Math.max(3, Math.min(40, Math.round(((f.minLen || 6) + (f.maxLen || 12)) / 2)));
  let s = ''; while (s.length < len) s += (s ? ' ' : '') + r.pick(WORDS);
  return s.slice(0, len);
}

/** One value for a field, from its schema. */
function valueFor(key, f, r, i, ctx) {
  if (f.nulls && r.next() < f.nulls) return null;
  switch (f.type) {
    case 'number': {
      if (f.kind === 'numeric-id') return ctx.idBase + i + 1;
      const lo = Number.isFinite(f.min) ? f.min : 0, hi = Number.isFinite(f.max) ? f.max : lo + 100;
      const v = lo + r.next() * (hi - lo);
      return f.int ? Math.round(v) : +v.toFixed(2);
    }
    case 'boolean': return r.next() < (f.trueRatio ?? 0.5);
    case 'string': {
      const now = ctx.now - r.int(0, 90) * 86400000 - r.int(0, 86399) * 1000;
      switch (f.kind) {
        case 'enum': return pickWeighted(r, f.values);
        case 'email': return `${ctx.person.first}.${ctx.person.last}${i + 1}@example.test`.toLowerCase();
        case 'uuid': { const h = () => Math.floor(r.next() * 16).toString(16); return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, h); }
        case 'datetime': return new Date(now).toISOString();
        case 'date': { const d = new Date(now); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
        case 'url': return `https://example.test/${r.pick(WORDS)}/${i + 1}`;
        case 'image': return `/images/placeholder-${(i % 6) + 1}.png`;
        case 'color': return '#' + Math.floor(r.next() * 0xffffff).toString(16).padStart(6, '0');
        case 'numeric-id': return String(ctx.idBase + i + 1);
        case 'hex-id': { let s = ''; while (s.length < (f.minLen || 24)) s += Math.floor(r.next() * 16).toString(16); return s; }
        case 'phone': return `+1 555-01${pad(r.int(0, 99))}`;
        default: return textFor(key, f, r, i, ctx.person);
      }
    }
    case 'object': return f.schema ? record(f.schema, r, i, ctx) : {};
    case 'array': {
      if (!f.items) return [];
      const n = r.int(f.minItems || 0, Math.max(f.minItems || 0, Math.min(f.maxItems || 0, 5)));
      return Array.from({ length: n }, (_, j) => f.items.type === 'object' ? record(f.items.schema, r, j, { ...ctx, idBase: ctx.idBase * 10 }) : valueFor(key, { ...f.items, nulls: 0 }, r, j, ctx));
    }
    default: return null;
  }
}

function record(schema, r, i, ctx) {
  const person = { first: r.pick(FIRST), last: r.pick(LAST) };
  const c = { ...ctx, person };
  const out = {};
  for (const [k, f] of Object.entries(schema)) out[k] = valueFor(k, f, r, i, c);
  return ordered(out);
}

// Times that belong together keep their order: created ≤ updated (≤ deleted), start ≤ end. A seed where a record is
// updated before it was created, or ends before it starts, is the kind of data that gives a reproduction away.
const PAIRS = [[/^(created|inserted|added)(_at|At|_on|On|_date|Date)?$/, /^(updated|modified|edited|changed|last_?modified|deleted|archived|published|sent)(_at|At|_on|On|_date|Date)?$/i],
  [/^(start|starts|begin|from)(_at|At|_date|Date|s_at)?$/i, /^(end|ends|finish|until|to)(_at|At|_date|Date|s_at)?$/i]];
const asTime = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? Date.parse(v) : NaN);
function ordered(rec) {
  for (const [A, B] of PAIRS) {
    const a = Object.keys(rec).find((k) => A.test(k) && Number.isFinite(asTime(rec[k])));
    if (!a) continue;
    for (const b of Object.keys(rec).filter((k) => k !== a && B.test(k) && Number.isFinite(asTime(rec[k])))) {
      if (asTime(rec[b]) >= asTime(rec[a])) continue;
      const later = new Date(asTime(rec[a]) + (Math.abs(asTime(rec[a]) - asTime(rec[b])) % (14 * 86400000))).toISOString();
      rec[b] = rec[b].length === 10 ? later.slice(0, 10) : later;   // a date stays a date
    }
  }
  return rec;
}

/** `count` made-up records for one list's schema. The same seed always gives the same records. */
export function generate(schema, { count = 20, seed = 1, idBase = 1000, now = Date.UTC(2026, 0, 15, 12) } = {}) {
  const r = rng(seed);
  return Array.from({ length: count }, (_, i) => record(schema, r, i, { idBase, now }));
}

/**
 * Every list of objects inside one JSON answer, with where it sits ("data.items") and the count fields beside it
 * (`total`, `count`, `total_count` …), which a seed has to keep equal to the number of records.
 */
export function findLists(body, at = '', out = [], depth = 0) {
  if (!body || typeof body !== 'object' || depth > 5) return out;
  if (Array.isArray(body)) {
    if (body.length && body.every((x) => x && typeof x === 'object' && !Array.isArray(x))) out.push({ at: at || '(root)', items: body, counts: [] });
    return out;
  }
  const counts = Object.keys(body).filter((k) => /^(total|count|total_?count|total_?items|num_?results|size)$/i.test(k) && typeof body[k] === 'number');
  for (const [k, v] of Object.entries(body)) {
    const before = out.length;
    findLists(v, at ? at + '.' + k : k, out, depth + 1);
    for (let j = before; j < out.length; j++) if (out[j].at === (at ? at + '.' + k : k)) out[j].counts = counts;
  }
  return out;
}

/** How each field of a schema is generated, as lines for SEED.md. */
export function describeSchema(schema, indent = '') {
  const L = [];
  for (const [k, f] of Object.entries(schema)) {
    let how = f.type;
    if (f.type === 'number') how = f.kind === 'numeric-id' ? 'id, counted up' : `${f.int ? 'whole number' : 'number'} between ${f.min} and ${f.max}`;
    else if (f.type === 'boolean') how = `true about ${Math.round((f.trueRatio ?? 0.5) * 100)}% of the time`;
    else if (f.type === 'string') how = f.kind === 'enum' ? `one of ${f.values.map((x) => JSON.stringify(x.v)).join(', ')} (as often as in the capture)` : f.kind === 'text' ? 'made-up text of a similar length' : `made-up ${f.kind}`;
    else if (f.type === 'array') how = `list of ${f.minItems}–${f.maxItems} ${f.items ? (f.items.type === 'object' ? 'objects' : f.items.kind || f.items.type) : 'values'}`;
    else if (f.type === 'object') how = 'object';
    L.push(`${indent}- \`${k}\`: ${how}${f.nulls ? `, empty ${Math.round(f.nulls * 100)}% of the time` : ''}`);
    if (f.type === 'object' && f.schema) L.push(...describeSchema(f.schema, indent + '  '));
    if (f.type === 'array' && f.items && f.items.schema) L.push(...describeSchema(f.items.schema, indent + '  '));
  }
  return L;
}
