// Pure helpers for `pilot sim`: request matching, JSON patching, id minting, reading a GraphQL selection set, and
// finding which literal values the site's own code compares a field with. No browser, no I/O.
import crypto from 'node:crypto';

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const glob = (g) => g.split('*').map(esc).join('.*');

/**
 * "POST /api/pay", "/api/orders/*", "https://api.example.com/v1/*", "op:PayInvoice", "re:/v\d+/charge", "GET *".
 * Returns { method, test(u, op), gate } where gate is a regex source the in-page shim can use on absolute URLs.
 */
export function compileMatch(spec) {
  let s = String(spec || '').trim(), method = null;
  const m = /^([A-Za-z]+|\*)\s+(\S.*)$/.exec(s);
  if (m && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|\*)$/i.test(m[1])) { method = m[1] === '*' ? null : m[1].toUpperCase(); s = m[2].trim(); }
  if (!s) throw new Error('A rule needs something to match: "POST /api/pay", "/api/orders/*", "op:PayInvoice", "re:REGEX" or a full URL.');
  if (s.startsWith('op:')) { const name = s.slice(3); return { method, op: name, test: (u, op) => !!op && op.name === name, gate: '.', has: `"${name}"` }; }
  if (s.startsWith('re:')) { const re = new RegExp(s.slice(3)); return { method, test: (u) => re.test(u.href), gate: re.source }; }
  const q = s.includes('?') ? '' : '(\\?.*)?';
  if (s === '*') return { method, test: () => true, gate: '.' };
  if (s.startsWith('/')) { const re = new RegExp('^' + glob(s) + q + '$'); return { method, test: (u) => re.test(u.pathname + u.search), gate: '^https?://[^/]+' + glob(s) + q + '(#.*)?$' }; }
  if (/^https?:\/\//i.test(s)) { const re = new RegExp('^' + glob(s) + q + '$'); return { method, test: (u) => re.test(u.origin + u.pathname + u.search), gate: '^' + glob(s) + q + '(#.*)?$' }; }
  const re = new RegExp(glob(s));
  return { method, test: (u) => re.test(u.href), gate: glob(s) };
}

// ---- JSON paths: a.b[0].c, items[].locked, data.*.enabled -------------------------------------------------------
export const parsePath = (p) => String(p).replace(/\[(\d*|\*)\]/g, (m, i) => '.' + (i === '' ? '*' : i)).split('.').filter((x) => x !== '');
function visit(root, toks, make, fn) {
  (function go(o, i) {
    if (o === null || typeof o !== 'object') return;
    const k = toks[i], last = i === toks.length - 1;
    for (const key of k === '*' ? Object.keys(o) : [k]) {
      if (last) { fn(o, key); continue; }
      if ((o[key] === undefined || o[key] === null) && make && k !== '*') o[key] = /^\d+$/.test(toks[i + 1]) ? [] : {};
      go(o[key], i + 1);
    }
  })(root, 0);
}
export const getPath = (root, p) => { let o = root; for (const k of parsePath(p)) { if (o === null || typeof o !== 'object') return undefined; o = o[k]; } return o; };
/** Deep merge b into a (arrays and scalars replace). */
export function merge(a, b) { for (const [k, v] of Object.entries(b)) { if (isObj(v) && isObj(a[k])) merge(a[k], v); else a[k] = clone(v); } return a; }
export function emptyArrays(v) { let n = 0; (function go(o) { if (o === null || typeof o !== 'object') return; for (const k of Object.keys(o)) { if (Array.isArray(o[k])) { if (o[k].length) { o[k] = []; n++; } } else go(o[k]); } })(v); return n; }
/** ops: [{op:'set',path,value} | {op:'del',path} | {op:'empty',path?} | {op:'merge',value}]. Changes body in place. */
export function applyOps(body, ops, render = (v) => v) {
  for (const o of ops) {
    if (o.op === 'set') visit(body, parsePath(o.path), true, (p, k) => { p[k] = render(clone(o.value)); });
    else if (o.op === 'del') visit(body, parsePath(o.path), false, (p, k) => { if (Array.isArray(p)) p.splice(+k, 1); else delete p[k]; });
    else if (o.op === 'empty') { if (o.path) visit(body, parsePath(o.path), false, (p, k) => { if (Array.isArray(p[k])) p[k] = []; else if (isObj(p[k])) p[k] = {}; else p[k] = null; }); else emptyArrays(body); }
    else if (o.op === 'merge') merge(body, render(clone(o.value)));
  }
  return body;
}
/** "a.b=1" → {path:'a.b', value:1}; the value is JSON when it parses, otherwise the text itself. */
export function parseAssign(text) {
  const i = String(text).indexOf('=');
  if (i < 1) throw new Error(`--set needs path=value (got "${text}")`);
  const raw = text.slice(i + 1);
  let value; try { value = JSON.parse(raw); } catch { value = raw; }
  return { path: text.slice(0, i).trim(), value };
}

// ---- ids --------------------------------------------------------------------------------------------------------
const rnd = (n) => crypto.randomInt(n);
/** A fresh identifier that looks like `sample` (same length, alphabet, prefix). Always at least 6 characters. */
export function mintLike(sample) {
  if (typeof sample === 'number' && Number.isInteger(sample)) { let s = String(1 + rnd(9)); const d = Math.min(15, Math.max(7, String(Math.abs(sample)).length)); while (s.length < d) s += rnd(10); return Number(s); }
  if (typeof sample === 'string' && sample.length >= 4 && sample.length <= 80) {
    if (/^\d+$/.test(sample)) { let s = String(1 + rnd(9)); while (s.length < Math.max(7, sample.length)) s += rnd(10); return s; }
    const m = /^([A-Za-z]{1,12}[_-])(.+)$/.exec(sample), pre = m ? m[1] : '', rest = m ? m[2] : sample;
    const out = rest.replace(/[0-9a-zA-Z]/g, (c) => (/\d/.test(c) ? String(rnd(10)) : /[a-f]/.test(c) ? 'abcdef'[rnd(6)] : /[A-F]/.test(c) ? 'ABCDEF'[rnd(6)] : /[a-z]/.test(c) ? 'ghijklmnopqrstuvwxyz'[rnd(20)] : 'GHIJKLMNOPQRSTUVWXYZ'[rnd(20)]));
    if (out.replace(/[^0-9a-zA-Z]/g, '').length >= 6) return pre + out;
  }
  return crypto.randomBytes(8).toString('hex');
}
export const uuid = () => crypto.randomUUID();
const ID_KEYS = ['id', '_id', 'uuid', 'guid', 'key', 'reference', 'number'];
const TS_KEY = /(created|updated|modified|submitted|paid|placed|processed|completed)(_?(at|on|date|time))?$|^(date|timestamp)$/i;
/**
 * Make `obj` (a copy of a recorded resource) stand for a NEW resource: fresh ids, "now" in its timestamps.
 * idFrom: the id the recorded resource had in its own URL, when known. Returns the minted values.
 */
export function freshen(obj, idFrom) {
  const minted = [], t = unwrap(obj);
  if (!isObj(t)) return minted;
  let keys = idFrom != null ? Object.keys(t).filter((k) => t[k] !== null && typeof t[k] !== 'object' && String(t[k]) === String(idFrom)) : [];
  if (!keys.length) { const k = ID_KEYS.find((x) => t[x] !== undefined && t[x] !== null && typeof t[x] !== 'object'); if (k) keys = [k]; }
  for (const k of keys) { t[k] = mintLike(t[k]); minted.push(t[k]); }
  for (const k of Object.keys(t)) {
    if (!TS_KEY.test(k)) continue;
    const v = t[k];
    if (typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v)) t[k] = v.length <= 10 ? new Date().toISOString().slice(0, 10) : new Date().toISOString();
    else if (typeof v === 'number' && v > 1e9) t[k] = v > 1e11 ? Date.now() : Math.floor(Date.now() / 1000);
  }
  return minted;
}
/** {data:{…}} / {order:{…}}: the object that actually carries the fields. */
export function unwrap(obj) {
  if (!isObj(obj)) return obj;
  const keys = Object.keys(obj);
  if (keys.length <= 2 && !ID_KEYS.some((k) => k in obj)) { const k = keys.find((x) => isObj(obj[x])); if (k && Object.keys(obj[k]).length > 1) return obj[k]; }
  return obj;
}
const SECRET = /pass(word|wd)?|secret|token|authorization|api[-_]?key|credential|card|cvc|cvv|ssn|otp|pin$/i;
/** Copy the fields of the request into the recorded resource where both have them with the same type. */
export function overlay(obj, req) {
  const t = unwrap(obj), r = unwrap(req);
  let n = 0;
  if (!isObj(t) || !isObj(r)) return n;
  for (const k of Object.keys(r)) if (k in t && !SECRET.test(k) && !ID_KEYS.includes(k) && typeof t[k] === typeof r[k] && Array.isArray(t[k]) === Array.isArray(r[k])) { t[k] = clone(r[k]); n++; }
  return n;
}
/** The first object of a list response, wherever the list sits. */
export function firstItem(body, depth = 0) {
  if (Array.isArray(body)) return body.length && isObj(body[0]) ? { item: body[0], at: '' } : null;
  if (!isObj(body) || depth > 2) return null;
  for (const k of [...new Set(['items', 'data', 'results', 'records', 'list', 'content', 'nodes', 'rows', ...Object.keys(body)])]) {
    const v = body[k];
    if (Array.isArray(v) && v.length && isObj(v[0])) return { item: v[0], at: k };
    if (isObj(v) && (k === 'data' || k === 'result' || k === 'response')) { const inner = firstItem(v, depth + 1); if (inner) return { item: inner.item, at: k + (inner.at ? '.' + inner.at : '') }; }
  }
  return null;
}

/** $id $uuid $int $now $nowMs $req.a.b $query.x $path.N inside a rule's body. minted collects new ids. */
export function render(value, cx, minted) {
  const one = (s) => {
    if (s === '$id') { const v = crypto.randomBytes(8).toString('hex'); minted.push(v); return v; }
    if (s === '$uuid') { const v = uuid(); minted.push(v); return v; }
    if (s === '$int') { const v = mintLike(1); minted.push(v); return v; }
    if (s === '$now') return new Date().toISOString();
    if (s === '$nowMs') return Date.now();
    if (s.startsWith('$req.')) { const v = getPath(cx.req, s.slice(5)); return v === undefined ? null : v; }
    if (s === '$req') return cx.req === undefined ? null : clone(cx.req);
    if (s.startsWith('$query.')) return cx.u.searchParams.get(s.slice(7));
    if (s.startsWith('$path.')) { const segs = cx.u.pathname.split('/').filter(Boolean), i = Number(s.slice(6)); return segs[i < 0 ? segs.length + i : i] ?? null; }
    return s;
  };
  return (function go(v) {
    if (typeof v === 'string') return v[0] === '$' ? one(v) : v;
    if (Array.isArray(v)) return v.map(go);
    if (isObj(v)) { for (const k of Object.keys(v)) v[k] = go(v[k]); return v; }
    return v;
  })(value);
}

// ---- GraphQL ----------------------------------------------------------------------------------------------------
/** The fields an operation asks for, fragments resolved: { alias: { name, sel: {…}|null } }. null when unreadable. */
export function gqlSelection(text, opName) {
  const toks = String(text || '').replace(/#[^\n]*/g, ' ').match(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|\.\.\.|[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}()[\]:!@$=|&]/g) || [];
  let i = 0;
  const frags = {}, ops = [];
  const parens = () => { if (toks[i] !== '(') return; let d = 0; do { if (toks[i] === '(') d++; else if (toks[i] === ')') d--; i++; } while (d > 0 && i < toks.length); };
  const directives = () => { while (toks[i] === '@') { i += 2; parens(); } };
  const selection = () => {
    const out = [];
    i++;
    while (i < toks.length && toks[i] !== '}') {
      if (toks[i] === '...') {
        i++;
        if (toks[i] === 'on') { i += 2; directives(); out.push({ inline: selection() }); }
        else if (toks[i] === '{' || toks[i] === '@') { directives(); out.push({ inline: selection() }); }
        else { out.push({ spread: toks[i++] }); directives(); }
        continue;
      }
      let name = toks[i++], alias = name;
      if (toks[i] === ':') { i++; name = toks[i++]; }
      parens(); directives();
      out.push({ alias, name, sel: toks[i] === '{' ? selection() : null });
    }
    i++;
    return out;
  };
  try {
    while (i < toks.length) {
      const t = toks[i];
      if (t === '{') ops.push({ name: null, sel: selection() });
      else if (t === 'fragment') { const name = toks[i + 1]; i += 4; directives(); if (toks[i] !== '{') break; frags[name] = selection(); }
      else if (t === 'query' || t === 'mutation' || t === 'subscription') { i++; let name = null; if (toks[i] !== '(' && toks[i] !== '{' && toks[i] !== '@') name = toks[i++]; parens(); directives(); if (toks[i] !== '{') break; ops.push({ name, sel: selection() }); }
      else i++;
    }
  } catch { return null; }
  const op = ops.find((o) => opName && o.name === opName) || ops[0];
  if (!op) return null;
  const flat = (list, seen) => {
    const o = {};
    for (const f of list) {
      if (f.spread) { if (frags[f.spread] && !seen.has(f.spread)) Object.assign(o, flat(frags[f.spread], new Set([...seen, f.spread]))); }
      else if (f.inline) Object.assign(o, flat(f.inline, seen));
      else if (f.name) o[f.alias] = { name: f.name, sel: f.sel ? flat(f.sel, seen) : null };
    }
    return o;
  };
  return flat(op.sel, new Set());
}

// ---- what the site's own code compares a field with -------------------------------------------------------------
/** Count the string literals that `text` (a script) compares `.field` with: ===, !==, switch/case, [..].includes(). */
export function codeValues(text, field, tally = new Map()) {
  const F = esc(field), acc = `(?:\\??\\.${F}|\\[["']${F}["']\\])`, lit = `(["'\`])((?:(?!\\1)[^\\\\\\n]){1,48})\\1`;
  const add = (v, how) => { if (!v || /[<>{}]/.test(v)) return; const e = tally.get(v) || { n: 0, how: new Set() }; e.n++; e.how.add(how); tally.set(v, e); };
  for (const m of text.matchAll(new RegExp(`${acc}\\s*[!=]==?\\s*${lit}`, 'g'))) add(m[2], 'compared');
  for (const m of text.matchAll(new RegExp(`${lit}\\s*[!=]==?\\s*[\\w$.?[\\]"']{0,80}?${acc}(?![\\w$])`, 'g'))) add(m[2], 'compared');
  for (const m of text.matchAll(new RegExp(`switch\\s*\\([^(){}]{0,120}?${acc}\\s*\\)\\s*\\{`, 'g'))) {
    const body = text.slice(m.index + m[0].length, m.index + m[0].length + 1500);
    for (const c of body.matchAll(/case\s*(["'`])((?:(?!\1)[^\\\n]){1,48})\1\s*:/g)) add(c[2], 'switch');
  }
  for (const m of text.matchAll(new RegExp(`\\[([^\\[\\]]{1,300})\\]\\.(?:includes|indexOf)\\(\\s*[\\w$.?[\\]"']{0,80}?${acc}\\s*[,)]`, 'g'))) for (const c of m[1].matchAll(/(["'`])((?:(?!\1)[^\\\n]){1,48})\1/g)) add(c[2], 'one of a list');
  // The same with the list in a constant (`const l=["CARD","BANK_ACCOUNT"], …, l.includes(e.type)`), as bundlers write it.
  // Minified names repeat across modules, so the list is the nearest definition before the use, at most 4000 characters up.
  for (const m of text.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]{0,40})\\.(?:includes|indexOf)\\(\\s*[\\w$.?[\\]"']{0,80}?${acc}\\s*[,)]`, 'g'))) {
    const before = text.slice(Math.max(0, m.index - 4000), m.index), name = esc(m[1]);
    const defs = [...before.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*=\\s*\\[([^\\[\\]]{1,300})\\]`, 'g'))];
    if (defs.length) for (const c of defs[defs.length - 1][1].matchAll(/(["'`])((?:(?!\1)[^\\\n]){1,48})\1/g)) add(c[2], 'one of a list');
  }
  for (const m of text.matchAll(new RegExp(`${acc}\\s*(?:\\?\\?|\\|\\|)\\s*${lit}`, 'g'))) add(m[2], 'default');
  return tally;
}
/** Field names in a JSON body that usually decide what a user may see. → [{ path, value }] */
const GATE = /^(is|has|can|should|allow(s|ed)?|enable(s|d)?|show|hide|require(s|d)?)[A-Z_]|(enabled|allowed|locked|verified|eligible|active|visible|available|completed|expired|required)$|^(plan|tier|role|roles|permissions?|scopes?|features?|flags?|entitlements?|subscription|status|state|premium|trial|beta|level|type|kind|access|onboard\w*|kyc\w*)$/i;
export function gateFields(body, max = 40) {
  const out = [];
  (function go(v, p, d) {
    if (out.length >= max || d > 6 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { if (v.length) go(v[0], p + '[0]', d + 1); return; }
    for (const [k, x] of Object.entries(v)) {
      const here = p ? p + '.' + k : k;
      const scalar = x === null || typeof x !== 'object', strList = Array.isArray(x) && x.every((y) => typeof y === 'string') && x.length <= 30;
      if (GATE.test(k) && (typeof x === 'boolean' || (typeof x === 'string' && x.length <= 40) || strList || (isObj(x) && Object.values(x).every((y) => typeof y === 'boolean') && Object.keys(x).length))) out.push({ path: here, key: k, value: x });
      if (!scalar && !strList) go(x, here, d + 1);
    }
  })(body, '', 0);
  return out;
}
