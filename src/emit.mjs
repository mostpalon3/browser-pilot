// IR → code. Pure functions: declarations to Tailwind classes or plain CSS, the element tree to JSX or HTML,
// repeated siblings to one template plus data, big trees to several components. No browser, no file system.
import { sha } from './util.mjs';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const SAFE = new Set([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96]);
const WEIGHT = { 100: 'thin', 200: 'extralight', 300: 'light', 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' };
const STATES = new Set(['hover', 'focus', 'focus-visible', 'focus-within', 'active']);

// ---- values -----------------------------------------------------------------------------------------------------
const h2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
/** rgb()/rgba() anywhere in a value → hex (shorter, and what a theme token is compared with). */
export function hexify(v) {
  return String(v).replace(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/g, (m, r, g, b, a) => {
    const al = a == null ? 1 : a.endsWith('%') ? parseFloat(a) / 100 : Number(a);
    if (al === 0 && +r === 0 && +g === 0 && +b === 0) return 'transparent';
    return '#' + h2(+r) + h2(+g) + h2(+b) + (al < 1 ? h2(al * 255) : '');
  });
}
const isColor = (v) => /^#[0-9a-f]{6,8}$/i.test(v) || v === 'transparent' || /^currentcolor$/i.test(v);
/** A CSS value inside Tailwind's [...] : spaces become underscores, real underscores are escaped, quotes are single. */
export function arb(v) { return String(v).trim().replace(/"/g, "'").replace(/_/g, '\\_').replace(/\s*,\s*/g, ',').replace(/\s+/g, '_'); }
const unsafe = (v) => /[`;{}<&\\]/.test(v) || (v.includes('"') && v.includes("'"));

function len(prefix, v, { scale = true } = {}) {
  if (v === '0px' || v === '0') return prefix + '-0';
  if (v === 'auto') return prefix + '-auto';
  if (v === '100%') return prefix + '-full';
  const m = /^(-?)(\d+(?:\.\d+)?)px$/.exec(v);
  if (m) {
    const n = +m[2], u = n / 4, neg = m[1] ? '-' : '';
    if (scale && n === 1) return neg + prefix + '-px';
    if (scale && SAFE.has(u)) return neg + prefix + '-' + u;
  }
  return `${prefix}-[${arb(v)}]`;
}
const size = (prefix, v) => (v === 'auto' && /^(min|max)-/.test(prefix) ? `${prefix}-[auto]` : v === 'min-content' ? prefix + '-min' : v === 'max-content' ? prefix + '-max' : v === 'fit-content' ? prefix + '-fit' : v === '100vh' && /h$/.test(prefix) ? prefix + '-screen' : v === 'none' ? prefix + '-none' : len(prefix, v, { scale: !/^(min|max)-/.test(prefix) }));
function color(prefix, v, T) {
  if (v === 'transparent') return prefix + '-transparent';
  if (/^currentcolor$/i.test(v)) return prefix + '-current';
  if (/^#[0-9a-f]{6}$/i.test(v) && T && T.colors && T.colors[v.toLowerCase()]) return prefix + '-' + T.colors[v.toLowerCase()];
  if (/^#[0-9a-f]{6,8}$/i.test(v)) return `${prefix}-[${v.toLowerCase()}]`;
  return `${prefix}-[color:${arb(v)}]`;
}
const kw = (map) => (v) => (map[v] !== undefined ? map[v] : null);
const same = (map, prefix) => (v) => (map.includes(v) ? prefix + v : null);

const SINGLE = {
  display: kw({ block: 'block', 'inline-block': 'inline-block', inline: 'inline', flex: 'flex', 'inline-flex': 'inline-flex', grid: 'grid', 'inline-grid': 'inline-grid', none: 'hidden', contents: 'contents', table: 'table', 'table-row': 'table-row', 'table-cell': 'table-cell', 'list-item': 'list-item', 'flow-root': 'flow-root', 'inline-table': 'inline-table', 'table-caption': 'table-caption', 'table-column': 'table-column', 'table-column-group': 'table-column-group', 'table-header-group': 'table-header-group', 'table-row-group': 'table-row-group', 'table-footer-group': 'table-footer-group' }),
  position: same(['static', 'relative', 'absolute', 'fixed', 'sticky'], ''),
  float: kw({ left: 'float-left', right: 'float-right', none: 'float-none' }),
  clear: kw({ left: 'clear-left', right: 'clear-right', both: 'clear-both', none: 'clear-none' }),
  'box-sizing': kw({ 'border-box': 'box-border', 'content-box': 'box-content' }),
  'z-index': (v) => (v === 'auto' ? 'z-auto' : /^(0|10|20|30|40|50)$/.test(v) ? 'z-' + v : `z-[${v}]`),
  order: (v) => `order-[${v}]`,
  visibility: kw({ hidden: 'invisible', visible: 'visible', collapse: 'collapse' }),
  width: (v) => size('w', v), height: (v) => size('h', v), 'min-width': (v) => size('min-w', v), 'min-height': (v) => size('min-h', v), 'max-width': (v) => size('max-w', v), 'max-height': (v) => size('max-h', v),
  'flex-direction': kw({ row: 'flex-row', column: 'flex-col', 'row-reverse': 'flex-row-reverse', 'column-reverse': 'flex-col-reverse' }),
  'flex-wrap': kw({ wrap: 'flex-wrap', nowrap: 'flex-nowrap', 'wrap-reverse': 'flex-wrap-reverse' }),
  'flex-grow': (v) => (v === '1' ? 'grow' : v === '0' ? 'grow-0' : `grow-[${v}]`),
  'flex-shrink': (v) => (v === '1' ? 'shrink' : v === '0' ? 'shrink-0' : `shrink-[${v}]`),
  'flex-basis': (v) => len('basis', v),
  'align-items': kw({ stretch: 'items-stretch', center: 'items-center', 'flex-start': 'items-start', start: 'items-start', 'flex-end': 'items-end', end: 'items-end', baseline: 'items-baseline' }),
  'align-self': kw({ auto: 'self-auto', stretch: 'self-stretch', center: 'self-center', 'flex-start': 'self-start', start: 'self-start', 'flex-end': 'self-end', end: 'self-end', baseline: 'self-baseline' }),
  'align-content': kw({ center: 'content-center', 'flex-start': 'content-start', start: 'content-start', 'flex-end': 'content-end', end: 'content-end', 'space-between': 'content-between', 'space-around': 'content-around', 'space-evenly': 'content-evenly', stretch: 'content-stretch' }),
  'justify-content': kw({ 'flex-start': 'justify-start', start: 'justify-start', center: 'justify-center', 'flex-end': 'justify-end', end: 'justify-end', 'space-between': 'justify-between', 'space-around': 'justify-around', 'space-evenly': 'justify-evenly', stretch: 'justify-stretch' }),
  'justify-items': kw({ start: 'justify-items-start', center: 'justify-items-center', end: 'justify-items-end', stretch: 'justify-items-stretch' }),
  'justify-self': kw({ auto: 'justify-self-auto', start: 'justify-self-start', center: 'justify-self-center', end: 'justify-self-end', stretch: 'justify-self-stretch' }),
  'grid-template-columns': (v) => { const m = /^repeat\((\d+), minmax\(0(?:px)?, 1fr\)\)$/.exec(v); return m ? 'grid-cols-' + m[1] : v === 'none' ? 'grid-cols-none' : `grid-cols-[${arb(v)}]`; },
  'grid-template-rows': (v) => { const m = /^repeat\((\d+), minmax\(0(?:px)?, 1fr\)\)$/.exec(v); return m ? 'grid-rows-' + m[1] : v === 'none' ? 'grid-rows-none' : `grid-rows-[${arb(v)}]`; },
  'grid-auto-flow': kw({ row: 'grid-flow-row', column: 'grid-flow-col', dense: 'grid-flow-dense', 'row dense': 'grid-flow-row-dense', 'column dense': 'grid-flow-col-dense' }),
  'font-size': (v) => `text-[${arb(v)}]`,
  'font-weight': (v) => (WEIGHT[v] ? 'font-' + WEIGHT[v] : `font-[${v}]`),
  'font-style': kw({ italic: 'italic', normal: 'not-italic' }),
  'line-height': (v) => (v === 'normal' ? null : `leading-[${arb(v)}]`),
  'letter-spacing': (v) => (v === 'normal' ? 'tracking-normal' : `tracking-[${arb(v)}]`),
  color: (v, T) => color('text', v, T),
  'text-align': same(['left', 'center', 'right', 'justify', 'start', 'end'], 'text-'),
  'text-transform': kw({ uppercase: 'uppercase', lowercase: 'lowercase', capitalize: 'capitalize', none: 'normal-case' }),
  'text-decoration-line': kw({ underline: 'underline', 'line-through': 'line-through', overline: 'overline', none: 'no-underline' }),
  'text-decoration-color': (v, T) => (isColor(v) ? color('decoration', v, T) : null),
  'text-decoration-style': same(['solid', 'double', 'dotted', 'dashed', 'wavy'], 'decoration-'),
  'white-space': same(['normal', 'nowrap', 'pre', 'pre-line', 'pre-wrap', 'break-spaces'], 'whitespace-'),
  'text-wrap-style': kw({ balance: 'text-balance', pretty: 'text-pretty' }),
  'overflow-wrap': kw({ 'break-word': 'break-words' }),
  'word-break': kw({ 'break-all': 'break-all', 'keep-all': 'break-keep' }),
  'text-overflow': kw({ ellipsis: 'text-ellipsis', clip: 'text-clip' }),
  'vertical-align': (v) => (['baseline', 'top', 'middle', 'bottom', 'text-top', 'text-bottom', 'sub', 'super'].includes(v) ? 'align-' + v : `align-[${arb(v)}]`),
  'list-style-type': kw({ none: 'list-none', disc: 'list-disc', decimal: 'list-decimal' }),
  'list-style-position': kw({ inside: 'list-inside', outside: 'list-outside' }),
  'background-color': (v, T) => (isColor(v) ? color('bg', v, T) : `bg-[color:${arb(v)}]`),
  'background-size': kw({ cover: 'bg-cover', contain: 'bg-contain', auto: 'bg-auto' }),
  'background-repeat': kw({ 'no-repeat': 'bg-no-repeat', repeat: 'bg-repeat', 'repeat-x': 'bg-repeat-x', 'repeat-y': 'bg-repeat-y' }),
  'background-attachment': kw({ fixed: 'bg-fixed', local: 'bg-local', scroll: 'bg-scroll' }),
  'background-clip': kw({ text: 'bg-clip-text', 'padding-box': 'bg-clip-padding', 'content-box': 'bg-clip-content', 'border-box': 'bg-clip-border' }),
  opacity: (v) => { const n = Math.round(parseFloat(v) * 100); return Math.abs(n / 100 - parseFloat(v)) < 1e-6 && n % 5 === 0 ? 'opacity-' + n : `opacity-[${v}]`; },
  cursor: (v) => (/^(auto|default|pointer|wait|text|move|help|not-allowed|none|context-menu|progress|cell|crosshair|vertical-text|alias|copy|no-drop|grab|grabbing|all-scroll|col-resize|row-resize|zoom-in|zoom-out)$/.test(v) ? 'cursor-' + v : null),
  'pointer-events': kw({ none: 'pointer-events-none', auto: 'pointer-events-auto' }),
  'user-select': kw({ none: 'select-none', text: 'select-text', all: 'select-all', auto: 'select-auto' }),
  'object-fit': same(['contain', 'cover', 'fill', 'none', 'scale-down'], 'object-'),
  'table-layout': kw({ auto: 'table-auto', fixed: 'table-fixed' }),
  'border-collapse': kw({ collapse: 'border-collapse', separate: 'border-separate' }),
  appearance: kw({ none: 'appearance-none', auto: 'appearance-auto' }),
  resize: kw({ none: 'resize-none', both: 'resize', vertical: 'resize-y', horizontal: 'resize-x' }),
  isolation: kw({ isolate: 'isolate', auto: 'isolation-auto' }),
  'aspect-ratio': (v) => (/^[\d.]+ \/ [\d.]+$/.test(v) ? `aspect-[${v.replace(/\s/g, '')}]` : v === 'auto' ? 'aspect-auto' : null),
  '-webkit-font-smoothing': kw({ antialiased: 'antialiased', auto: 'subpixel-antialiased' }),
  fill: (v, T) => (v === 'none' ? 'fill-none' : isColor(v) ? color('fill', v, T) : null),
  stroke: (v, T) => (v === 'none' ? 'stroke-none' : isColor(v) ? color('stroke', v, T) : null),
  content: (v) => `content-[${arb(v)}]`,
};

function sides(m, names, map, fmt) {
  const [t, r, b, l] = names.map((k) => m[k]);
  if (t === undefined && r === undefined && b === undefined && l === undefined) return [];
  names.forEach((k) => delete m[k]);
  if (t !== undefined && t === r && t === b && t === l) return [fmt(map.all, t)];
  const out = [];
  if (t !== undefined && t === b) out.push(fmt(map.y, t)); else { if (t !== undefined) out.push(fmt(map.t, t)); if (b !== undefined) out.push(fmt(map.b, b)); }
  if (r !== undefined && r === l) out.push(fmt(map.x, r)); else { if (r !== undefined) out.push(fmt(map.r, r)); if (l !== undefined) out.push(fmt(map.l, l)); }
  return out;
}
const bw = (prefix, v) => (v === '1px' ? prefix : /^(0|2|4|8)px$/.test(v) ? prefix + '-' + parseInt(v, 10) : `${prefix}-[${arb(v)}]`);
const rad = (prefix, v) => (v === '0px' ? prefix + '-none' : / /.test(v) ? null : `${prefix}-[${arb(v)}]`);

/** One variant's declarations → utility classes. What cannot be a safe class comes back in `rest` (prop → value). */
export function utilities(decls, T) {
  const m = {}, cls = [], rest = {};
  for (const [k, v] of Object.entries(decls)) m[k] = hexify(v);
  const pair = (a, b, both, x, y, fmt) => {
    if (m[a] === undefined && m[b] === undefined) return;
    if (m[a] !== undefined && m[a] === m[b]) cls.push(fmt(both, m[a])); else { if (m[a] !== undefined) cls.push(fmt(x, m[a])); if (m[b] !== undefined) cls.push(fmt(y, m[b])); }
    delete m[a]; delete m[b];
  };
  cls.push(...sides(m, ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'], { all: 'p', x: 'px', y: 'py', t: 'pt', r: 'pr', b: 'pb', l: 'pl' }, len));
  cls.push(...sides(m, ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'], { all: 'm', x: 'mx', y: 'my', t: 'mt', r: 'mr', b: 'mb', l: 'ml' }, len));
  cls.push(...sides(m, ['top', 'right', 'bottom', 'left'], { all: 'inset', x: 'inset-x', y: 'inset-y', t: 'top', r: 'right', b: 'bottom', l: 'left' }, len));
  cls.push(...sides(m, ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'], { all: 'border', x: 'border-x', y: 'border-y', t: 'border-t', r: 'border-r', b: 'border-b', l: 'border-l' }, bw));
  cls.push(...sides(m, ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'], { all: 'border', x: 'border-x', y: 'border-y', t: 'border-t', r: 'border-r', b: 'border-b', l: 'border-l' }, (p, v) => color(p, v, T)));
  const bs = ['top', 'right', 'bottom', 'left'].map((s) => `border-${s}-style`), st = bs.map((k) => m[k]).filter((v) => v !== undefined);
  if (st.length && st.every((v) => v === st[0])) { bs.forEach((k) => delete m[k]); if (st[0] !== 'solid') cls.push(/^(dashed|dotted|double|none|hidden)$/.test(st[0]) ? 'border-' + st[0] : `[border-style:${st[0]}]`); }
  const rk = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'], rv = rk.map((k) => m[k]);
  if (rv[0] !== undefined && rv.every((v) => v === rv[0]) && rad('rounded', rv[0])) { cls.push(rad('rounded', rv[0])); rk.forEach((k) => delete m[k]); }
  else ['tl', 'tr', 'br', 'bl'].forEach((c, i) => { const v = rv[i]; if (v !== undefined && rad('rounded-' + c, v)) { cls.push(rad('rounded-' + c, v)); delete m[rk[i]]; } });
  // text cut after N lines: one utility carries the three declarations (and build tools drop a lone -webkit-box-orient)
  if (m.display === '-webkit-box' && /^\d+$/.test(m['-webkit-line-clamp'] || '') && m['-webkit-box-orient'] === 'vertical') { cls.push('line-clamp-' + m['-webkit-line-clamp']); delete m.display; delete m['-webkit-line-clamp']; delete m['-webkit-box-orient']; }
  pair('overflow-x', 'overflow-y', 'overflow', 'overflow-x', 'overflow-y', (p, v) => p + '-' + v);
  pair('row-gap', 'column-gap', 'gap', 'gap-y', 'gap-x', (p, v) => (v === 'normal' ? `[${p === 'gap' ? 'gap' : p === 'gap-y' ? 'row-gap' : 'column-gap'}:normal]` : len(p, v)));
  pair('overscroll-behavior-x', 'overscroll-behavior-y', 'overscroll', 'overscroll-x', 'overscroll-y', (p, v) => p + '-' + v);
  if (m['outline-style'] !== undefined && m['outline-width'] !== undefined && m['outline-color'] !== undefined) { cls.push(`[outline:${arb(`${m['outline-width']} ${m['outline-style']} ${m['outline-color']}`)}]`); delete m['outline-style']; delete m['outline-width']; delete m['outline-color']; }
  for (const [k, v] of Object.entries(m)) {
    const fn = SINGLE[k];
    let c = fn ? fn(v, T) : null;
    if (c == null) c = `[${k}:${arb(v)}]`;
    if (unsafe(v) || c.length > 150) rest[k] = v; else cls.push(c);
  }
  return { cls, rest };
}

const camel = (p) => (p.startsWith('-webkit-') ? 'Webkit' + p.slice(7) : p.startsWith('-moz-') ? 'Moz' + p.slice(4) : p).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
function variantPrefix(v) {
  return v.split(':').map((t) => (/^min-\d+$/.test(t) ? `min-[${t.slice(4)}px]` : t)).join(':') + ':';
}

/** All of a node's declarations → { className, style } for a Tailwind codebase. */
export function tailwindFor(node, T, stats) {
  const out = [], style = {};
  if (node.g) out.push('group/' + node.g);
  if (node.peer) out.push('peer/' + node.peer);
  for (const [variant, decls] of Object.entries(node.d || {})) {
    const { cls, rest } = utilities(decls, T), pre = variant ? variantPrefix(variant) : '';
    for (const c of cls) out.push(pre + c);
    if (!variant) Object.assign(style, rest);
    else for (const k of Object.keys(rest)) { stats.dropped = (stats.dropped || 0) + 1; void k; }
  }
  return { className: out.join(' '), style: Object.keys(style).length ? style : null };
}

// ---- plain CSS ----------------------------------------------------------------------------------------------------
const LANDMARK = new Set(['header', 'nav', 'main', 'footer', 'aside', 'form', 'article', 'section', 'dialog', 'table']);
const WORD = { h1: 'title', h2: 'heading', h3: 'heading', h4: 'subheading', h5: 'subheading', h6: 'subheading', p: 'text', ul: 'list', ol: 'list', li: 'item', img: 'image', picture: 'image', svg: 'icon', input: 'field', select: 'field', textarea: 'field', label: 'label', button: 'button', a: 'link', span: 'text', strong: 'text', em: 'text', b: 'text', i: 'text', small: 'text', figure: 'figure', video: 'video', iframe: 'frame', hr: 'rule', thead: 'head', tbody: 'body', tr: 'row', td: 'cell', th: 'cell', dl: 'list', dt: 'term', dd: 'detail', fieldset: 'group', legend: 'legend', summary: 'summary', details: 'details', blockquote: 'quote', code: 'code', pre: 'code' };
const nameSlug = (s, words = 3, max = 28) => String(s || '').toLowerCase().replace(/&[a-z]+;/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, words).join('-').slice(0, max).replace(/-+$/, '');
const textOf = (n, max = 80) => { let s = ''; const go = (x) => { if (s.length > max) return; if (typeof x === 'string') s += x + ' '; else for (const c of x.c || []) go(c); }; go(n); return s.replace(/\s+/g, ' ').trim(); };
/**
 * A readable name for every element of a tree, kept on the node as `_hint`: `nav__link`, `nav__button-sign-in`,
 * `pricing__title`. The block is the nearest landmark (nav, header, footer, form, a section named after its heading),
 * the element is what the tag is for, and buttons, links and headings carry their first words. Used by CssBook when
 * it is asked for readable class names.
 */
export function nameHints(tree) {
  const go = (n, block) => {
    if (typeof n === 'string') return;
    const tag = n.t, a = n.a || {}, own = (n.c || []).filter((c) => typeof c === 'string').join(' ').trim();
    let hint;
    if (LANDMARK.has(tag)) {
      let name = tag === 'section' || tag === 'article' ? '' : tag;
      if (!name) { let h = null; walk(n, (x) => { if (!h && /^h[1-4]$/.test(x.t)) h = x; }); name = (h && nameSlug(textOf(h))) || nameSlug(a['aria-label'] || a.id || '') || tag; }
      hint = /^\d/.test(name) ? 's-' + name : name; block = hint;
    } else {
      const button = tag === 'button' || a.role === 'button' || (tag === 'a' && a.type === 'button') || (tag === 'input' && /^(submit|button|reset)$/.test(a.type || ''));
      let word = button ? 'button' : WORD[tag] || (tag === 'div' ? (own ? 'text' : 'box') : tag.replace(/[^a-z0-9]/g, '') || 'el');
      if (button || tag === 'a' || /^h[1-6]$/.test(tag)) { const s = nameSlug(textOf(n) || a['aria-label'] || a.alt || a.title || ''); if (s && s !== block) word += '-' + s; }
      else if (tag === 'img' && a.alt) { const s = nameSlug(a.alt, 2, 20); if (s) word += '-' + s; }
      else if (word === 'field' && (a.name || a.type)) word += '-' + nameSlug(a.name || a.type, 2, 20);
      hint = block ? `${block}__${word}` : word;
      const plain = word.split('-')[0];
      n._hintBase = block ? `${block}__${plain}` : plain; n._hintWord = plain;
    }
    n._hint = hint;
    for (const c of n.c || []) go(c, block);
  };
  go(tree, '');
  return tree;
}

const COLOR_PROP = /(^|-)color$|^fill$|^stroke$/;
const COLOR_VAL = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\([^()]*(\([^()]*\)[^()]*)*\))$/i;
export class CssBook {
  /**
   * readable: class names say what the element is (see nameHints) and repeated colours become variables in :root.
   * Names can only be chosen once every element has been seen (one rule is often shared by many elements), so
   * classFor hands out the short hashed name first; text() and rename() put the readable ones in afterwards.
   */
  constructor(prefix = 'c', { readable = false } = {}) { this.prefix = prefix; this.readable = readable; this.rules = new Map(); this.hints = new Map(); this._names = null; }
  /** A class name for this exact set of declarations (same set, same class). */
  classFor(node) {
    const d = node.d || {}, keys = Object.keys(d);
    if (!keys.length) return [node.g, node.peer].filter(Boolean).join(' ');
    const id = this.prefix + sha(JSON.stringify(d), 7);
    if (!this.rules.has(id)) this.rules.set(id, d);
    if (this.readable && node._hint) { let h = this.hints.get(id); if (!h) this.hints.set(id, (h = [])); if (h.length < 400) h.push([node._hint, node._hintBase || node._hint, node._hintWord || node._hint]); this._names = null; }
    return [id, node.g, node.peer].filter(Boolean).join(' ');
  }
  /**
   * hashed name → readable name. A rule used by one kind of element takes that element's full name
   * (`nav__button-sign-in`); one shared by elements that differ only in their text drops the text (`nav__link`); one
   * shared across blocks keeps only what the elements are (`button`). Equal names are numbered in order of appearance.
   */
  names() {
    if (this._names) return this._names;
    const out = new Map(), taken = new Set();
    if (this.readable) for (const id of this.rules.keys()) {
      const h = this.hints.get(id) || [];
      let name = 'el';
      for (const col of [0, 1, 2]) { const set = new Set(h.map((x) => x[col])); if (set.size === 1) { name = [...set][0]; break; } if (col === 2 && set.size) { const n = new Map(); for (const x of h) n.set(x[2], (n.get(x[2]) || 0) + 1); name = [...n.entries()].sort((a, b) => b[1] - a[1])[0][0]; } }
      let final = name; for (let n = 2; taken.has(final); n++) final = `${name}-${n}`;
      taken.add(final); out.set(id, final);
    }
    return (this._names = out);
  }
  /** The class attributes of generated HTML, with the readable names put in. */
  rename(html) {
    const names = this.names();
    if (!names.size) return html;
    return html.replace(/\bclass="([^"]*)"/g, (m, list) => 'class="' + list.split(/\s+/).map((c) => names.get(c) || c).join(' ') + '"');
  }
  /** Colours used by two or more rules, most used first: value → variable name. */
  colorVars() {
    const n = new Map();
    for (const d of this.rules.values()) { const seen = new Set(); for (const decls of Object.values(d)) for (const [k, v] of Object.entries(decls)) if (COLOR_PROP.test(k) && COLOR_VAL.test(String(v).trim())) seen.add(String(v).trim()); for (const v of seen) n.set(v, (n.get(v) || 0) + 1); }
    const out = new Map();
    [...n.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).forEach(([v], i) => out.set(v, `--color-${i + 1}`));
    return out;
  }
  text() {
    const base = [], media = new Map(), state = [];
    const vars = this.readable ? this.colorVars() : new Map(), names = this.names();
    const val = (k, v) => (vars.size && COLOR_PROP.test(k) && vars.has(String(v).trim()) ? `var(${vars.get(String(v).trim())})` : v);
    const body = (decls) => Object.entries(decls).map(([k, v]) => `${k}:${val(k, v)}`).join(';');
    for (const [id, d] of this.rules) {
      for (const [variant, decls] of Object.entries(d)) {
        const toks = variant ? variant.split(':') : [];
        let sel = '.' + (names.get(id) || id), min = 0, dyn = false;
        for (const t of toks) {
          let m;
          if ((m = /^min-(\d+)$/.exec(t))) min = +m[1];
          else if (STATES.has(t)) { sel += ':' + t; dyn = true; }
          else if ((m = /^group-([\w-]+)\/(\w+)$/.exec(t))) { sel = `.${m[2]}:${m[1]} ` + sel; dyn = true; }
          else if ((m = /^peer-([\w-]+)\/(\w+)$/.exec(t))) { sel = `.${m[2]}:${m[1]} ~ ` + sel; dyn = true; }
          else if (t === 'before' || t === 'after' || t === 'placeholder') sel += '::' + t;
        }
        const rule = `${sel}{${body(decls)}}`;
        if (min) { if (!media.has(min)) media.set(min, []); media.get(min).push(rule); }
        else (dyn ? state : base).push(rule);
      }
    }
    const root = vars.size ? `:root{${[...vars.entries()].map(([v, name]) => `${name}:${v}`).join(';')}}\n` : '';
    return root + base.join('\n') + '\n' + [...media.entries()].sort((a, b) => a[0] - b[0]).map(([w, r]) => `@media (min-width:${w}px){\n${r.join('\n')}\n}`).join('\n') + '\n' + state.join('\n') + '\n';
  }
}

/** The reset, limited to what sits inside `.scope` (so a host app's own pages are not touched). */
export function scopedPreflight(preflight, scope) {
  return preflight.split('\n').map((line) => {
    const at = line.indexOf('{');
    if (at < 0) return line;
    const sel = line.slice(0, at).split(/,(?![^(]*\))/).map((s) => { s = s.trim(); return s === 'html' || s === ':host' ? `:where(${scope})` : s === '*' ? `:where(${scope}),:where(${scope}) *` : `:where(${scope}) ${s}`; }).join(',');
    return sel + line.slice(at);
  }).join('\n');
}

// ---- preparing a tree -------------------------------------------------------------------------------------------
/** Walk every node (element nodes only). */
export function walk(node, fn, parent = null) { fn(node, parent); for (const c of node.c || []) if (typeof c !== 'string') walk(c, fn, node); }

/**
 * Put right what a computed style reports differently from what has to be written. Done when a kit is loaded, so
 * kits captured by an older version are corrected too.
 */
export function normalize(ir) {
  walk(ir.tree, (n) => {
    if (!n.d) return;
    // `display: -webkit-box` with a line clamp computes to `flow-root`; written back as that, the clamp is gone
    const vs = Object.values(n.d);
    if (vs.some((d) => d['-webkit-line-clamp'] && d['-webkit-line-clamp'] !== 'none')) for (const d of vs) if (d.display === 'flow-root') d.display = '-webkit-box';
  });
  // The <body>'s overflow belongs to the viewport (when <html> has none). On the <div> that stands in for the body it
  // would make the page scroll inside a box. Kits from before the capture did this itself:
  if (ir.rootIsBody && !(ir.page && ir.page.viewport)) {
    const body = (ir.tree.c || []).find((c) => typeof c !== 'string');
    let clip = false;
    for (const d of Object.values((body && body.d) || {})) { if (/^(hidden|clip)$/.test(d['overflow-x'] || '')) clip = true; delete d['overflow-x']; delete d['overflow-y']; }
    if (clip) ((ir.tree.d = ir.tree.d || {})[''] = ir.tree.d[''] || {})['overflow-x'] = 'clip';
  }
  return ir;
}
/**
 * The page background, for <html>. The wrapper standing in for <html> paints it, but when the site gives <html> a
 * fixed height the wrapper ends after one screen while the content runs on, and the real canvas shows through.
 */
export function canvasCss(ir) {
  const d = ir.rootIsBody && ir.tree.d && ir.tree.d[''];
  if (!d || !d.height) return '';
  const keys = ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-attachment'].filter((k) => d[k] !== undefined);
  return keys.length ? `html{${keys.map((k) => `${k}:${d[k]}`).join(';')}}` : '';
}

/**
 * Rewrite every URL in the tree (attributes and CSS values) through mapUrl(absoluteUrl, kind) and links through
 * mapLink(absoluteUrl). Returns nothing; the tree is changed in place.
 */
export function rewriteUrls(tree, { mapUrl, mapLink }) {
  const css = (v) => (typeof v === 'string' && v.includes('url(') ? v.replace(/url\("([^"]*)"\)/g, (m, u) => (/^(data:|#)/.test(u) ? m : `url("${mapUrl(u, 'img')}")`)) : v);
  const visit = (n, svg) => {
    const a = n.a || {};
    if (svg) { for (const k of ['href', 'xlink:href']) if (a[k] && !a[k].startsWith('#')) a[k] = mapUrl(a[k].split('#')[0], 'img') + (a[k].includes('#') ? '#' + a[k].split('#').slice(1).join('#') : ''); }
    else {
      if ((n.t === 'a' || n.t === 'area') && a.href) a.href = mapLink(a.href);
      if (a.src && (n.t === 'img' || n.t === 'input' || n.t === 'video' || n.t === 'audio' || n.t === 'source' || n.t === 'track')) a.src = mapUrl(a.src, n.t === 'img' || n.t === 'input' ? 'img' : 'media');
      if (a.poster) a.poster = mapUrl(a.poster, 'img');
    }
    for (const d of Object.values(n.d || {})) for (const k of Object.keys(d)) d[k] = css(d[k]);
    for (const c of n.c || []) if (typeof c !== 'string') visit(c, svg || n.t === 'svg');
  };
  visit(tree, false);
}

/** Font families and animation names a tree actually uses (to pull the matching @font-face / @keyframes). */
export function usage(tree) {
  const fonts = new Set(), anims = new Set();
  walk(tree, (n) => {
    for (const d of Object.values(n.d || {})) {
      if (d['font-family']) for (const f of d['font-family'].split(',')) fonts.add(f.trim().replace(/^["']|["']$/g, '').toLowerCase());
      if (d.animation && d.animation !== 'none') for (const part of d.animation.split(',')) { const w = part.trim().split(/\s+/); for (const x of w) if (/^[a-zA-Z_][\w-]*$/.test(x) && !/^(none|infinite|normal|reverse|alternate|alternate-reverse|forwards|backwards|both|running|paused|linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)$/.test(x)) anims.add(x); }
    }
  });
  return { fonts, anims };
}

/** @font-face and @keyframes blocks out of raw stylesheet text. mapUrl(raw) → new url. */
export function atRules(cssText, { fonts, anims, mapUrl }) {
  const out = { fontFaces: [], keyframes: new Map() };
  const re = /@(font-face|(?:-webkit-)?keyframes\s+([\w-]+))\s*\{/g;
  let m;
  while ((m = re.exec(cssText))) {
    let depth = 1, i = re.lastIndex;
    for (; i < cssText.length && depth; i++) { const c = cssText[i]; if (c === '{') depth++; else if (c === '}') depth--; }
    const block = cssText.slice(m.index, i);
    if (m[2]) { if (anims.has(m[2]) && !m[1].startsWith('-webkit-')) out.keyframes.set(m[2], block); }
    else {
      const fam = /font-family\s*:\s*["']?([^;"'}]+)/i.exec(block);
      if (fam && fonts.has(fam[1].trim().toLowerCase())) out.fontFaces.push(block.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (x, q, u) => (/^data:/.test(u) ? x : `url("${mapUrl(u)}")`)));
    }
    re.lastIndex = i;
  }
  return out;
}

// ---- repeated siblings → one template + data ----------------------------------------------------------------------
function shape(n) {
  if (typeof n === 'string') return 'T';
  if (n._shape) return n._shape;
  return (n._shape = sha(n.t + '|' + (n._props || '') + '|' + (n._cls || '') + '|' + JSON.stringify(n._style || 0) + '|' + Object.keys(n.a || {}).sort().join(',') + '|' + (n.c || []).map(shape).join(','), 10));
}
const FIELD = { 'aria-label': 'label', href: 'href', src: 'src', alt: 'alt', title: 'title', value: 'value', id: 'id', datetime: 'dateTime', placeholder: 'placeholder' };
/** Compare same-shaped subtrees leaf by leaf; where they differ, turn the leaf into a named field. */
function templatize(items) {
  const names = new Map(), rows = items.map(() => ({}));
  const field = (base) => { const n = (names.get(base) || 0) + 1; names.set(base, n); return n === 1 ? base : base + n; };
  const rec = (nodes) => {
    const first = nodes[0];
    if (typeof first === 'string') {
      if (nodes.every((x) => x === first)) return first;
      const f = field('text'); nodes.forEach((x, i) => { rows[i][f] = x; });
      return { _field: f };
    }
    const a = {};
    for (const k of Object.keys(first.a || {})) {
      const vs = nodes.map((x) => x.a[k]);
      if (vs.every((v) => v === vs[0])) a[k] = vs[0];
      else { const f = field(FIELD[k] || k.replace(/[^a-zA-Z]+(.)?/g, (m, c) => (c ? c.toUpperCase() : ''))); vs.forEach((v, i) => { rows[i][f] = v; }); a[k] = { _field: f }; }
    }
    return { ...first, a, c: (first.c || []).map((_, ci) => rec(nodes.map((x) => x.c[ci]))) };
  };
  return { template: rec(items), rows, fields: [...new Set(rows.flatMap((r) => Object.keys(r)))] };
}
const ITEM_TAGS = new Set(['li', 'tr', 'option', 'article', 'dd', 'dt', 'a', 'button', 'th', 'td', 'figure', 'section']);
/** Worth a template: a list-like item, or anything that has element children (a run of bare text spans is just text). */
const repeatable = (n) => ITEM_TAGS.has(n.t) || (n.c || []).some((x) => typeof x !== 'string');
/** Children with runs of ≥ min same-shaped elements replaced by { _run: { template, rows } }. */
export function collapse(children, min = 3) {
  const out = [];
  let i = 0;
  while (i < children.length) {
    const c = children[i];
    if (typeof c === 'string' || c._component || c._wrap) { out.push(c); i++; continue; }
    // a run may be separated by whitespace strings; they must then separate every pair
    let j = i + 1, sep = null;
    const run = [c];
    for (;;) {
      let k = j, s = null;
      if (typeof children[k] === 'string' && !/\S/.test(children[k])) { s = children[k]; k++; }
      const nx = children[k];
      if (!nx || typeof nx === 'string' || nx._component || nx._wrap || shape(nx) !== shape(c) || !repeatable(c)) break;
      if (run.length === 1) sep = s; else if (s !== sep) break;
      run.push(nx); j = k + 1;
    }
    if (run.length >= min) { out.push({ _run: templatize(run), _sep: sep, _n: run.length }); i = j; }
    else { out.push(c); i++; }
  }
  return out;
}

// ---- printing -------------------------------------------------------------------------------------------------------
const JSX_ATTR = { class: 'className', for: 'htmlFor', tabindex: 'tabIndex', readonly: 'readOnly', maxlength: 'maxLength', minlength: 'minLength', autocomplete: 'autoComplete', colspan: 'colSpan', rowspan: 'rowSpan', contenteditable: 'contentEditable', spellcheck: 'spellCheck', enterkeyhint: 'enterKeyHint', inputmode: 'inputMode', novalidate: 'noValidate', datetime: 'dateTime', allowfullscreen: 'allowFullScreen', frameborder: 'frameBorder', playsinline: 'playsInline', autoplay: 'autoPlay', accesskey: 'accessKey', usemap: 'useMap', enctype: 'encType', autocapitalize: 'autoCapitalize', srclang: 'srcLang', 'xlink:href': 'xlinkHref', 'xml:space': 'xmlSpace', 'xmlns:xlink': 'xmlnsXlink', 'xml:lang': 'xmlLang' };
const BOOL = new Set(['disabled', 'multiple', 'required', 'readonly', 'controls', 'loop', 'muted', 'autoplay', 'playsinline', 'open', 'inert', 'novalidate', 'allowfullscreen', 'default', 'reversed', 'selected', 'checked']);
const jsxAttr = (k, svg) => JSX_ATTR[k] || (svg && k.includes('-') && !/^(aria|data)-/.test(k) ? k.replace(/-([a-z])/g, (m, c) => c.toUpperCase()) : k);
const NBSP = String.fromCharCode(0xa0), LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029);
const str = (s) => JSON.stringify(String(s)).split(NBSP).join('\\u00a0').split(LS).join('\\u2028').split(PS).join('\\u2029');
const jsxText = (s) => (/[{}<>&'"]/.test(s) || /^\s|\s$/.test(s) || s.includes('\n') || s.includes(NBSP) ? `{${str(s)}}` : s);
const jsxStr = (v) => (/["\\\n\r&{}<>]/.test(v) || v.includes(NBSP) ? `{${str(v)}}` : `"${v}"`);
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * Print a prepared tree. Every node carries _cls / _style (set by the caller). opts:
 *   jsx: true|false, link: tag name for internal links or null, item: name of the loop variable, onRun(run) → data name
 */
export function print(node, opts, indent = 0, svg = false, item = null) {
  const pad = '  '.repeat(indent), J = opts.jsx;
  if (typeof node === 'string') return [pad + (J ? jsxText(node) : escHtml(node))];
  if (node._field) return [pad + (J ? `{${item}.${node._field}}` : '')];
  if (node._component) return [pad + (J ? `<${node._component} />` : `<!-- ${node._component} -->`)];
  if (node._wrap) {   // <Shown name="…">children</Shown>: rendered while that state is open (or, with `not`, while it is closed)
    const kids = (node.c || []).flatMap((k) => print(k, opts, indent + (J ? 1 : 0), svg, item));
    if (!kids.length) return [];   // nothing to show in that case (the original kept a hidden copy there)
    return J ? [`${pad}<${node._wrap}${node._props ? ' ' + node._props : ''}>`, ...kids, `${pad}</${node._wrap}>`] : kids;
  }
  if (node._run) {
    const r = node._run, name = opts.onRun(r, node), it = 'item';

    const head = `${pad}{${name}.map((${r.fields.length ? it : '_item'}, index) => (`;
    if (node._sep != null) {   // the whitespace between the items is content: keep it between every pair
      opts.fragment = true;
      return [head, `${pad}  <Fragment key={index}>`, `${pad}    {index > 0 ? ${str(node._sep)} : null}`, ...print(r.template, opts, indent + 2, svg, it), `${pad}  </Fragment>`, `${pad}))}`];
    }
    const inner = print(r.template, opts, indent + 1, svg, it), keyed = inner[0].replace(/^(\s*<[\w.:-]+)/, `$1 key={index}`);
    return [head, keyed, ...inner.slice(1), `${pad}))}`];
  }
  const isSvg = svg || node.t === 'svg';
  let tag = node.t;
  const attrs = [], a = node.a || {};
  const val = (v) => (v && v._field ? (J ? `{${item}.${v._field}}` : '""') : J ? jsxStr(String(v)) : `"${escAttr(v)}"`);
  if (J && opts.link && tag === 'a' && typeof a.href === 'string' && /^\/(?!\/)/.test(a.href) && !a.download && a.target !== '_blank') tag = opts.link;
  // <a name="x"> is the old spelling of an id; React's types (and next/link) reject `name` on an anchor
  const anchorName = J && !isSvg && node.t === 'a' && typeof a.name === 'string';
  if (anchorName && a.name) attrs.push(`${!a.id && /^[A-Za-z][\w:.-]*$/.test(a.name) ? 'id' : 'data-name'}=${val(a.name)}`);
  for (const [k0, v] of Object.entries(a)) {
    let k = k0;
    if (anchorName && k0 === 'name') continue;
    if (J) {
      if (!isSvg && tag === 'input' && k === 'value' && !/^(checkbox|radio|submit|button|reset|image)$/.test(a.type || '')) k = 'defaultValue';
      else if (!isSvg && (tag === 'textarea' || tag === 'select') && k === 'value') k = 'defaultValue';
      else if (!isSvg && k === 'checked') { attrs.push('defaultChecked'); continue; }
      else if (!isSvg && k === 'selected') { attrs.push('defaultSelected'); continue; }
      else k = jsxAttr(k, isSvg);
      if (!isSvg && k === 'contentEditable') { attrs.push('contentEditable', 'suppressContentEditableWarning'); continue; }
      if (!isSvg && k === 'tabIndex' && /^-?\d+$/.test(v)) { attrs.push(`tabIndex={${v}}`); continue; }
      if (!isSvg && (k === 'colSpan' || k === 'rowSpan' || k === 'rows' || k === 'cols' || k === 'size' || k === 'maxLength' || k === 'minLength' || k === 'span' || k === 'start') && /^\d+$/.test(v)) { attrs.push(`${k}={${v}}`); continue; }
      if (!isSvg && BOOL.has(k0) && (v === '' || v === k0 || v === 'true')) { attrs.push(k); continue; }

      attrs.push(`${k}=${val(v)}`);
    } else if (BOOL.has(k) && v === '') attrs.push(k);
    else attrs.push(`${k}=${val(v)}`);
  }
  if (node._cls) attrs.push(`${J ? 'className' : 'class'}="${J ? node._cls : escAttr(node._cls)}"`);
  const sty = isSvg && node.s ? { ...(node._style || {}), ...node.s } : node._style;
  if (sty) attrs.push(J ? `style={{ ${Object.entries(sty).map(([k, v]) => `${/^[a-zA-Z]+$/.test(camel(k)) ? camel(k) : str(camel(k))}: ${str(v)}`).join(', ')} }}` : `style="${escAttr(Object.entries(sty).map(([k, v]) => `${k}:${v}`).join(';'))}"`);
  const open = '<' + tag + (attrs.length ? ' ' + attrs.join(' ') : '');
  let kids = node.c || [];
  if (!J && node.t === 'textarea' && typeof a.value === 'string') kids = [a.value];
  if (!isSvg && VOID.has(node.t)) return [pad + open + (J ? ' />' : '>')];
  if (!kids.length) return [pad + open + (J ? ' />' : `></${tag}>`)];
  if (kids.length === 1 && (typeof kids[0] === 'string' || kids[0]._field)) {
    const t = typeof kids[0] === 'string' ? (J ? jsxText(kids[0]) : escHtml(kids[0])) : J ? `{${item}.${kids[0]._field}}` : '';
    if (open.length + t.length + indent * 2 < 150 && !t.includes('\n')) return [`${pad}${open}>${t}</${tag}>`];
  }
  const lines = [pad + open + '>'];
  // HTML: whitespace between inline-level siblings is content, so such children stay on one line
  if (!J && !isSvg && (node.p || kids.some((x) => typeof x === 'string' || x.i))) return [pad + open + '>' + kids.map((x) => print(x, opts, 0, isSvg, item).join('')).join('') + `</${tag}>`];
  for (const k of kids) lines.push(...print(k, opts, indent + 1, isSvg, item));
  lines.push(`${pad}</${tag}>`);
  return lines;
}

/** Count the element nodes of a tree. */
export function count(node) { let n = 0; walk(node, () => { n++; }); return n; }
