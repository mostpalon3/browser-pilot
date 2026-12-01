// Browser Pilot page analysis (isolated world). Turns a rendered page into facts a rebuild needs:
// sections, a layout outline with real measurements, design tokens, used CSS, repeated patterns, state styles.
(() => {
  const bp = globalThis.__bp;
  if (!bp || bp.outline) return;
  const doc = document, S = bp.S, { norm, cut, shown, kids, pageRect, cssPath, roleOf, nameOf, isActive } = bp;
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'base', 'br', 'wbr']);
  const SEMANTIC = new Set(['header', 'nav', 'main', 'footer', 'aside', 'section', 'article', 'form', 'dialog', 'ul', 'ol', 'table']);
  const LEAF = new Set(['svg', 'img', 'canvas', 'video', 'audio', 'iframe', 'input', 'select', 'textarea', 'picture', 'object', 'embed']);
  const ownText = (el) => { let s = ''; for (const n of el.childNodes) if (n.nodeType === 3) s += n.data + ' '; return norm(s); };
  const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
  const clear = (c) => !c || c === 'transparent' || /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\)/.test(c) || /\/\s*0\)$/.test(c);
  const hex = (c) => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(c || '');
    if (!m) return c;
    const h = (n) => Math.round(Number(n)).toString(16).padStart(2, '0');
    return '#' + h(m[1]) + h(m[2]) + h(m[3]) + (m[4] != null && Number(m[4]) < 1 ? h(Number(m[4]) * 255) : '');
  };
  const fam0 = (f) => (f || '').split(',')[0].trim().replace(/^["']|["']$/g, '');
  // The family that actually draws the text: the first of the stack that this page can render (a generic name, a
  // loaded @font-face, or a font installed here). "Lato, Verdana" on a page that never loaded Lato is Verdana.
  const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|emoji|math|fangsong|-apple-system|blinkmacsystemfont)$/i;
  const famOk = new Map();
  let mctx = null;
  const hasFam = (name) => {
    const k = name.toLowerCase();
    if (famOk.has(k)) return famOk.get(k);
    let ok = GENERIC.test(name);
    if (!ok) { try { for (const f of doc.fonts) if (f.status === 'loaded' && f.family.replace(/^["']|["']$/g, '').toLowerCase() === k) { ok = true; break; } } catch (e) {} }
    if (!ok) { try { mctx = mctx || doc.createElement('canvas').getContext('2d'); const w = (font) => { mctx.font = font; return mctx.measureText('mmmmmmmmlliWW@1 gq').width; }; ok = ['monospace', 'serif'].some((g) => w(`72px "${name.replace(/"/g, '')}", ${g}`) !== w(`72px ${g}`)); } catch (e) {} }
    famOk.set(k, ok);
    return ok;
  };
  const usedFam = (f) => { const list = (f || '').split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean); return list.find(hasFam) || list[list.length - 1] || ''; };
  const slug = (s) => norm(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  const box4 = (cs, p, sfx = '') => {
    const t = px(cs[p + 'Top' + sfx]), r = px(cs[p + 'Right' + sfx]), b = px(cs[p + 'Bottom' + sfx]), l = px(cs[p + 'Left' + sfx]);
    if (!t && !r && !b && !l) return '';
    return t === b && l === r ? (t === l ? '' + t : `${t} ${l}`) : `${t} ${r} ${b} ${l}`;
  };
  const label = (el) => {
    const cls = [...el.classList];
    return el.localName + (el.id ? '#' + cut(el.id, 30) : '') + cls.slice(0, 3).map((c) => '.' + cut(c, 28)).join('') + (cls.length > 3 ? `.+${cls.length - 3}` : '');
  };
  const inlineOnly = (el) => { for (const c of el.children) { const d = getComputedStyle(c).display; if (!d.startsWith('inline') || d === 'inline-block' || d === 'inline-flex' || d === 'inline-grid') return false; } return true; };

  /** Visual facts of one element as compact tokens. `inh` carries the text style already printed by an ancestor. */
  function facts(el, cs, text, inh) {
    const f = [], d = cs.display;
    let visual = false;
    const layout = d.includes('flex') || d.includes('grid');
    if (d.includes('flex')) { f.push((d === 'inline-flex' ? 'inline-flex' : 'flex') + (cs.flexDirection.startsWith('column') ? '-col' : '')); if (cs.flexWrap !== 'nowrap') f.push('wrap'); }
    else if (d.includes('grid')) { f.push('grid'); const c = cs.gridTemplateColumns; if (c && c !== 'none') { const p = c.split(' '); f.push('cols:' + (p.length > 1 && p.every((x) => Math.abs(parseFloat(x) - parseFloat(p[0])) < 1) ? `${p.length}×${Math.round(parseFloat(p[0]))}px` : cut(c, 48))); } }
    if (layout) {
      if (!/^(normal|flex-start|start)$/.test(cs.justifyContent)) f.push('justify:' + cs.justifyContent.replace('space-', ''));
      if (!/^(normal|stretch)$/.test(cs.alignItems)) f.push('items:' + cs.alignItems.replace('flex-', ''));
      if (cs.gap && cs.gap !== 'normal' && cs.gap !== '0px') f.push('gap:' + cs.gap.replace(/px/g, ''));
    }
    if (cs.position !== 'static') { f.push(cs.position); if (cs.zIndex !== 'auto') f.push('z:' + cs.zIndex); }
    const p = box4(cs, 'padding'); if (p) { f.push('p:' + p); visual = true; }
    const m = box4(cs, 'margin'); if (m) f.push('m:' + m);
    if (!clear(cs.backgroundColor)) { f.push('bg:' + hex(cs.backgroundColor)); visual = true; }
    if (cs.backgroundImage !== 'none') { f.push(/gradient/.test(cs.backgroundImage) ? 'bg:' + cut(cs.backgroundImage.replace(/rgba?\([^)]+\)/g, hex), 90) : 'bg:image'); visual = true; }
    const bw = box4(cs, 'border', 'Width');
    if (bw) { const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => px(cs['border' + s + 'Width'])); f.push(`border${sides.length < 4 ? '-' + sides.map((s) => s[0].toLowerCase()).join('') : ''}:${bw} ${cs['border' + sides[0] + 'Style']} ${hex(cs['border' + sides[0] + 'Color'])}`); visual = true; }
    if (cs.borderRadius && cs.borderRadius !== '0px') f.push('radius:' + cs.borderRadius.replace(/px/g, ''));
    if (cs.boxShadow !== 'none') { f.push('shadow:' + cut(cs.boxShadow.replace(/rgba?\([^)]+\)/g, hex).replace(/px/g, ''), 70).replace(/ /g, '_')); visual = true; }
    if (cs.opacity !== '1') f.push('opacity:' + cs.opacity);
    if (cs.transform !== 'none') f.push('transform');
    if ((cs.overflowX !== 'visible' || cs.overflowY !== 'visible') && !LEAF.has(el.localName)) f.push('overflow:' + (cs.overflowX === cs.overflowY ? cs.overflowX : cs.overflowX + '/' + cs.overflowY));
    if (cs.maxWidth !== 'none') f.push('maxw:' + cs.maxWidth.replace('px', ''));
    let font = inh;
    if (text) {
      font = [fam0(cs.fontFamily), px(cs.fontSize) + '/' + (cs.lineHeight === 'normal' ? 'normal' : px(cs.lineHeight)), cs.fontWeight, hex(cs.color)].join(' ');
      if (font !== inh) f.push('font:' + font.replace(/ /g, '_'));
      if (cs.letterSpacing !== 'normal' && cs.letterSpacing !== '0px') f.push('ls:' + cs.letterSpacing);
      if (cs.textTransform !== 'none') f.push(cs.textTransform);
      if (/center|right|end|justify/.test(cs.textAlign)) f.push('text-' + cs.textAlign);
      if (cs.textDecorationLine && cs.textDecorationLine !== 'none') f.push(cs.textDecorationLine);
    }
    if (cs.cursor === 'pointer') f.push('pointer');
    if (cs.transitionDuration && !/^0s(, 0s)*$/.test(cs.transitionDuration)) f.push('transition:' + cut(cs.transitionProperty + '_' + cs.transitionDuration, 40).replace(/ /g, ''));
    return { f, visual: visual || layout || cs.position !== 'static', font };
  }

  /** Layout outline: one line per meaningful element with its box and style facts; pure wrappers are collapsed. */
  bp.outline = (root, o = {}) => {
    // A `display: contents` element has no box of its own, so the visibility test says "not shown" although what is
    // inside it is on screen (a nav's buttons wrapped in one, for instance). Its children take its place in the tree.
    const flatKids = (el) => { const out = []; for (const c of kids(el)) { if (SKIP.has(c.localName)) continue; if (shown(c)) out.push(c); else if (getComputedStyle(c).display === 'contents') out.push(...flatKids(c)); } return out; };
    const rootEl = typeof root === 'number' ? bp.secEls[root] : root ? bp.resolve(root) : doc.body;
    const max = o.max || 1500, lines = [];
    let dropped = 0;
    const walk = (el, depth, inh) => {
      const tag = el.localName;
      if (SKIP.has(tag) || el.hasAttribute('data-bp-overlay') || !shown(el)) return;
      const cs = getComputedStyle(el), leaf = LEAF.has(tag);
      const children = leaf ? [] : flatKids(el);
      const own = ownText(el);
      const block = own && children.length && inlineOnly(el);            // paragraph with inline children: keep as one line
      const text = block ? norm(el.innerText) : own;
      const { f, visual, font } = facts(el, cs, text, inh);
      if (!text && !leaf && children.length === 1 && !visual && !el.id && !SEMANTIC.has(tag) && el !== rootEl) return walk(children[0], depth, inh);
      const b = pageRect(el);
      if (!b[2] && !b[3] && !children.length) return;
      if (lines.length >= max) { dropped++; return; }
      let extra = '';
      if (tag === 'img') extra = ` "${cut(el.alt || '', 40)}" src=${cut((el.currentSrc || el.src || '').split('/').pop().split('?')[0], 50)}${el.naturalWidth ? ` natural=${el.naturalWidth}x${el.naturalHeight}` : ''}`;
      else if (tag === 'a' && el.getAttribute('href')) extra = ' →' + cut(el.getAttribute('href'), 60);
      else if (tag === 'input' || tag === 'textarea' || tag === 'select') extra = ` type=${el.type || tag}${el.placeholder ? ` placeholder="${cut(el.placeholder, 40)}"` : ''}`;
      else if (tag === 'svg') extra = ' (icon)';
      if (block) { const ls = [...el.querySelectorAll('a[href]')].slice(0, 3).map((a) => `${cut(norm(a.textContent), 24)}→${cut(a.getAttribute('href'), 40)}`); if (ls.length) extra += ' links[' + ls.join(' | ') + ']'; }
      lines.push('  '.repeat(Math.min(depth, 14)) + label(el) + ` [${b[0]},${b[1]} ${b[2]}×${b[3]}]` + (text ? ` "${cut(text, 110)}"` : '') + extra + (f.length ? ' ' + f.join(' ') : ''));
      if (!block) for (const c of children) walk(c, depth + 1, font);
    };
    walk(rootEl, 0, '');
    return lines.join('\n') + (dropped ? `\n… ${dropped} more elements not shown` : '');
  };

  // ---- Tailwind hints: the same measurements, already written as utility classes --------------------------------
  const WEIGHT = { 100: 'thin', 200: 'extralight', 300: 'light', 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' };
  const twLen = (v) => { const n = px(v); if (!n) return '0'; const u = n / 4; return Number.isInteger(u * 2) && u <= 24 ? String(u) : `[${n}px]`; };
  const twArb = (v) => '[' + String(v).trim().replace(/\s*,\s*/g, ',').replace(/\s+/g, '_') + ']';
  const twColor = (c) => { const h = hex(c); return h === '#ffffff' ? 'white' : h === '#000000' ? 'black' : /^#/.test(h) ? `[${h}]` : twArb(h); };
  const twBox = (cs, p, sfx, k) => {
    const t = px(cs[p + 'Top' + sfx]), r = px(cs[p + 'Right' + sfx]), b = px(cs[p + 'Bottom' + sfx]), l = px(cs[p + 'Left' + sfx]), o = [];
    if (!t && !r && !b && !l) return o;
    if (t === b && l === r) { if (t === l) o.push(`${k}-${twLen(t)}`); else { if (l) o.push(`${k}x-${twLen(l)}`); if (t) o.push(`${k}y-${twLen(t)}`); } }
    else { if (t) o.push(`${k}t-${twLen(t)}`); if (r) o.push(`${k}r-${twLen(r)}`); if (b) o.push(`${k}b-${twLen(b)}`); if (l) o.push(`${k}l-${twLen(l)}`); }
    return o;
  };
  function twClasses(el, cs, text, inh, r) {
    const c = [], d = cs.display, tag = el.localName;
    if (d === 'flex' || d === 'inline-flex' || d === 'grid' || d === 'inline-grid' || d === 'inline-block') c.push(d);
    if (d.includes('flex')) { if (cs.flexDirection.startsWith('column')) c.push('flex-col'); if (cs.flexWrap !== 'nowrap') c.push('flex-wrap'); }
    if (d.includes('grid')) { const g = cs.gridTemplateColumns; if (g && g !== 'none') { const p = g.split(' '); c.push(p.every((x) => Math.abs(parseFloat(x) - parseFloat(p[0])) < 1) ? `grid-cols-${p.length}` : 'grid-cols-' + twArb(g)); } }
    if (d.includes('flex') || d.includes('grid')) {
      const j = { center: 'center', 'flex-end': 'end', end: 'end', 'space-between': 'between', 'space-around': 'around', 'space-evenly': 'evenly' }[cs.justifyContent]; if (j) c.push('justify-' + j);
      const a = { center: 'center', 'flex-start': 'start', start: 'start', 'flex-end': 'end', end: 'end', baseline: 'baseline' }[cs.alignItems]; if (a) c.push('items-' + a);
      if (cs.gap && cs.gap !== 'normal' && cs.gap !== '0px') { const g = cs.gap.split(' '); if (g.length === 1 || g[0] === g[1]) c.push('gap-' + twLen(g[0])); else { if (px(g[1])) c.push('gap-x-' + twLen(g[1])); if (px(g[0])) c.push('gap-y-' + twLen(g[0])); } }
    }
    if (cs.flexGrow === '1') c.push('flex-1'); if (cs.flexShrink === '0' && el.parentElement && getComputedStyle(el.parentElement).display.includes('flex')) c.push('shrink-0');
    const srOnly = cs.position === 'absolute' && r.width <= 1 && r.height <= 1;
    if (srOnly) return { c: ['sr-only'], font: inh };
    if (cs.position !== 'static') {
      c.push(cs.position);
      // computed insets are always resolved to px on all four sides, so say where the box sits in its positioned parent instead
      if (cs.position === 'sticky') { if (cs.top !== 'auto') c.push('top-' + twLen(cs.top)); else if (cs.bottom !== 'auto') c.push('bottom-' + twLen(cs.bottom)); }
      else if (cs.position === 'absolute' || cs.position === 'fixed') { const nearB = Math.abs(px(cs.bottom)) < Math.abs(px(cs.top)), nearR = Math.abs(px(cs.right)) < Math.abs(px(cs.left)); c.push(nearB ? 'bottom-' + twLen(cs.bottom) : 'top-' + twLen(cs.top), nearR ? 'right-' + twLen(cs.right) : 'left-' + twLen(cs.left)); }
      if (cs.zIndex !== 'auto') c.push(`z-[${cs.zIndex}]`);
    }
    if (tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'canvas' || tag === 'iframe') c.push(`w-${twLen(Math.round(r.width))}`, `h-${twLen(Math.round(r.height))}`);
    else if (tag === 'input' || tag === 'select' || tag === 'textarea') c.push(`h-${twLen(Math.round(r.height))}`);
    else if (cs.maxWidth !== 'none' && cs.maxWidth.endsWith('px')) c.push(`max-w-[${px(cs.maxWidth)}px]`);
    c.push(...twBox(cs, 'padding', '', 'p'), ...twBox(cs, 'margin', '', 'm'));
    if (!clear(cs.backgroundColor)) c.push('bg-' + twColor(cs.backgroundColor));
    if (/gradient/.test(cs.backgroundImage)) c.push('bg-' + twArb(cs.backgroundImage.replace(/rgba?\([^)]+\)/g, hex)));
    const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => px(cs['border' + s + 'Width']));
    if (sides.length) {
      const w = px(cs['border' + sides[0] + 'Width']), sfx = w === 1 ? '' : `-[${w}px]`;
      if (sides.length === 4) c.push('border' + sfx); else for (const s of sides) c.push(`border-${s[0].toLowerCase()}${sfx}`);
      c.push('border-' + twColor(cs['border' + sides[0] + 'Color']));
      if (cs['border' + sides[0] + 'Style'] !== 'solid') c.push('border-' + cs['border' + sides[0] + 'Style']);
    }
    if (cs.borderRadius && cs.borderRadius !== '0px') { const rr = px(cs.borderTopLeftRadius); c.push(!cs.borderRadius.includes(' ') && (rr >= 9999 || rr >= Math.min(r.width, r.height) / 2) ? 'rounded-full' : 'rounded-' + twArb(cs.borderRadius)); }
    if (cs.boxShadow !== 'none') c.push('shadow-' + twArb(cs.boxShadow.replace(/rgba?\([^)]+\)/g, hex)));
    if (cs.opacity !== '1') c.push(`opacity-[${cs.opacity}]`);
    if ((cs.overflowX !== 'visible' || cs.overflowY !== 'visible') && !LEAF.has(tag)) c.push(cs.overflowX === cs.overflowY ? 'overflow-' + cs.overflowX : `overflow-x-${cs.overflowX} overflow-y-${cs.overflowY}`);
    if (tag === 'img' && cs.objectFit !== 'fill') c.push('object-' + cs.objectFit);
    let font = inh;
    if (text) {
      const parts = { size: `text-[${px(cs.fontSize)}px]`, lead: cs.lineHeight === 'normal' ? 'leading-normal' : `leading-[${px(cs.lineHeight)}px]`, weight: 'font-' + (WEIGHT[cs.fontWeight] || `[${cs.fontWeight}]`), color: 'text-' + twColor(cs.color), fam: fam0(cs.fontFamily) };
      font = parts;
      for (const k of ['size', 'lead', 'weight', 'color']) if (!inh || inh[k] !== parts[k]) c.push(parts[k]);
      if (inh && inh.fam !== parts.fam) c.push(`font-['${parts.fam.replace(/ /g, '_')}']`);
      if (cs.letterSpacing !== 'normal' && cs.letterSpacing !== '0px') c.push(`tracking-[${cs.letterSpacing}]`);
      if (cs.textTransform !== 'none') c.push(cs.textTransform);
      if (/center|right|justify/.test(cs.textAlign)) c.push('text-' + cs.textAlign);
      if (cs.textDecorationLine && cs.textDecorationLine !== 'none') c.push(cs.textDecorationLine.split(' ')[0]);
      if (cs.whiteSpace === 'nowrap') c.push('whitespace-nowrap');
      if (cs.textOverflow === 'ellipsis') c.push('truncate');
    }
    if (cs.cursor === 'pointer') c.push('cursor-pointer');
    return { c, font };
  }
  /** Outline of a section with each element's look expressed as Tailwind classes (arbitrary values = exact pixels). */
  bp.tailwind = (root, o = {}) => {
    const rootEl = typeof root === 'number' ? bp.secEls[root] : root ? bp.resolve(root) : doc.body, max = o.max || 700, lines = [];
    let dropped = 0;
    const walk = (el, depth, inh) => {
      const tag = el.localName;
      if (SKIP.has(tag) || el.hasAttribute('data-bp-overlay') || !shown(el)) return;
      const cs = getComputedStyle(el), leaf = LEAF.has(tag), r = el.getBoundingClientRect();
      const children = leaf ? [] : [...kids(el)].filter((c) => !SKIP.has(c.localName) && shown(c));
      const own = ownText(el), block = own && children.length && inlineOnly(el), text = block ? norm(el.innerText) : own;
      const { c, font } = twClasses(el, cs, text, inh, r);
      if (!text && !leaf && children.length === 1 && !c.length && el !== rootEl) return walk(children[0], depth, inh);
      if (!r.width && !r.height && !children.length) return;
      if (lines.length >= max) { dropped++; return; }
      lines.push('  '.repeat(Math.min(depth, 14)) + `<${tag}>` + (text ? ` "${cut(text, 60)}"` : tag === 'img' ? ` "${cut(el.alt || '', 30)}"` : '') + `  ${Math.round(r.width)}×${Math.round(r.height)}` + (c.length ? '  class="' + c.join(' ') + '"' : ''));
      if (!block) for (const ch of children) walk(ch, depth + 1, font);
    };
    walk(rootEl, 0, null);
    return lines.join('\n') + (dropped ? `\n… ${dropped} more elements not shown` : '');
  };

  /** Every distinct inline SVG icon on the page (sprite <use> references are resolved to standalone markup). */
  bp.icons = () => {
    const seen = new Map();
    for (const svg of doc.querySelectorAll('svg')) {
      if (seen.size >= 160) break;
      if (svg.closest('[data-bp-overlay]') || svg.parentElement.closest('svg') || !shown(svg)) continue;
      const r = svg.getBoundingClientRect();
      if (r.width < 6 || r.height < 6 || r.width > 256 || r.height > 256) continue;
      const use = svg.querySelector('use');
      let inner = svg.innerHTML, viewBox = svg.getAttribute('viewBox'), spriteId = null;
      if (use && svg.children.length <= 2) {
        const href = use.getAttribute('href') || use.getAttribute('xlink:href') || '';
        if (href.startsWith('#')) { const sym = doc.getElementById(href.slice(1)); if (sym) { inner = sym.innerHTML; viewBox = sym.getAttribute('viewBox') || viewBox; spriteId = href.slice(1); } }
        else if (href) spriteId = href;
      }
      const key = (viewBox || '') + '|' + inner.replace(/\s+/g, ' ').trim();
      if (!inner.trim() || key.length > 60000) continue;
      const e = seen.get(key);
      if (e) { e.uses++; continue; }
      const owner = svg.closest('a,button,[role=button],[aria-label]');
      const label = svg.getAttribute('aria-label') || (svg.querySelector('title') || {}).textContent || spriteId || (owner && (owner.getAttribute('aria-label') || '')) || [...svg.classList].find((c) => /icon|ico-|svg/i.test(c)) || '';
      const cs = getComputedStyle(svg);
      seen.set(key, { uses: 1, label: cut(norm(label), 40), spriteId, size: [Math.round(r.width), Math.round(r.height)], color: hex(cs.color), fill: cs.fill && cs.fill !== 'none' ? hex(cs.fill) : undefined, where: cssPath(svg),
        svg: `<svg xmlns="http://www.w3.org/2000/svg"${viewBox ? ` viewBox="${viewBox}"` : ''} width="${Math.round(r.width)}" height="${Math.round(r.height)}" fill="${svg.getAttribute('fill') || 'currentColor'}"${svg.getAttribute('stroke') ? ` stroke="${svg.getAttribute('stroke')}"` : ''}>${inner.trim()}</svg>` });
    }
    return [...seen.values()].sort((a, b) => b.uses - a.uses);
  };

  // ---- sections ---------------------------------------------------------------------------------------------
  const UTILITY = /^(flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|static|container|wrapper|inner|outer|content|row|col|clearfix|group|peer|isolate|transition|transform|antialiased|truncate|uppercase|lowercase|capitalize|italic|underline|visible|invisible|sr-only|prose|dark|light)$|^(w|h|p[xytrbl]?|m[xytrbl]?|z|bg|text|font|items|justify|gap|space|self|overflow|rounded|border|shadow|opacity|max|min|top|left|right|bottom|col|row|order|duration|ease|cursor|leading|tracking|inset|basis|grow|shrink|place|content|object|ring|fill|stroke|scale|rotate|translate|origin|select|pointer|align|whitespace|break|list|outline|aspect|size|divide|backdrop|line|decoration|will|scroll|snap|touch|sm|md|lg|xl)-/;
  bp.sections = (o = {}) => {
    bp.secEls = []; bp.secIndex = new Map();
    const vh = innerHeight;
    const sig = (el) => [...kids(el)].filter((c) => {
      if (SKIP.has(c.localName) || c.hasAttribute('data-bp-overlay') || !shown(c)) return false;
      const r = c.getBoundingClientRect();
      return r.height >= 8 && r.width >= 8 && getComputedStyle(c).position !== 'fixed';
    });
    const unwrap = (el) => { for (let i = 0; i < 8; i++) { const k = sig(el), h = el.getBoundingClientRect().height; if (k.length === 1 && k[0].getBoundingClientRect().height >= h * 0.8) el = k[0]; else break; } return el; };
    const list = [];
    if (o.root) list.push({ el: bp.resolve(o.root), kind: 'component' });
    else {
      const split = (el, depth) => {
        const r = el.getBoundingClientRect(), k = sig(unwrap(el));
        // split a tall block only if it really is a stack of sizeable parts (not a heading plus a few small lines)
        const big = k.filter((c) => c.getBoundingClientRect().height >= Math.max(120, vh * 0.2)).length;
        if (depth < 3 && r.height > Math.max(vh, 700) * 1.5 && big >= 2 && list.length + k.length <= 36) for (const c of k) split(c, depth + 1);
        else list.push({ el, kind: 'section' });
      };
      for (const c of sig(unwrap(doc.body))) split(c, 0);
      if (!list.length) list.push({ el: doc.body, kind: 'section' });
      const fixed = [];
      for (const el of doc.body.getElementsByTagName('*')) {
        if (fixed.length >= 8) break;
        if (el.hasAttribute('data-bp-overlay') || getComputedStyle(el).position !== 'fixed' || !shown(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 1500 || fixed.some((f) => f.contains(el))) continue;
        fixed.push(el);
      }
      for (const el of fixed) list.push({ el, kind: 'fixed' });
    }
    const used = new Set();
    return list.map(({ el, kind }, i) => {
      bp.secEls.push(el); bp.secIndex.set(el, i);
      const tag = el.localName, h = el.querySelector('h1,h2,h3,h4');
      const area = el.getBoundingClientRect().width * el.getBoundingClientRect().height;
      let land = null;
      if (!SEMANTIC.has(tag)) for (const c of el.querySelectorAll('header,nav,footer,main,form,aside')) { const r = c.getBoundingClientRect(); if (r.width * r.height >= area * 0.6) { land = c.localName; break; } }
      const cls = [...el.classList].find((c) => /^[a-zA-Z]{3,}([-_][a-zA-Z]{2,}){0,3}$/.test(c) && !UTILITY.test(c)) || '';
      const hint = (el.id && !/\d{3,}|^:|^radix|^headlessui/.test(el.id) ? el.id : '') || el.getAttribute('aria-label') || (h && norm(h.textContent).split(' ').slice(0, 5).join(' ')) || cls || norm(el.innerText || '').split(' ').filter((w) => /[A-Za-z]{2,}/.test(w)).slice(0, 4).join(' ');
      let name = slug((kind === 'fixed' ? 'fixed ' : '') + (SEMANTIC.has(tag) ? tag : land || roleOf(el) || (kind === 'component' ? tag : 'block')) + ' ' + hint) || 'block';
      for (let n = 2; used.has(name); n++) name = name.replace(/-\d+$/, '') + '-' + n;
      used.add(name);
      const cs = getComputedStyle(el);
      return { i, kind, name: String(i + 1).padStart(2, '0') + '-' + name, tag, box: pageRect(el), sel: cssPath(el), display: cs.display, position: cs.position, heading: h ? cut(norm(h.textContent), 80) : '',
        text: norm(el.innerText || '').length, nodes: el.getElementsByTagName('*').length,
        context: { fontFamily: cs.fontFamily, fontSize: cs.fontSize, lineHeight: cs.lineHeight, color: hex(cs.color), background: nearestBg(el) } };
    });
  };
  function nearestBg(el) { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!clear(c)) return hex(c); } return '#ffffff'; }

  /** Ancestor chain of a section as empty shells, so a fragment can be previewed alone with the same selector context. */
  bp.ancestors = (i) => {
    const chain = [];
    for (let e = bp.secEls[i].parentElement; e && e !== doc.documentElement; e = e.parentElement) {
      chain.unshift({ tag: e.localName, id: e.id || '', cls: e.getAttribute('class') || '', attrs: [...e.attributes].filter((a) => /^(data-|dir$|lang$)/.test(a.name)).map((a) => [a.name, a.value]) });
    }
    const h = doc.documentElement;
    return { chain, html: { cls: h.getAttribute('class') || '', attrs: [...h.attributes].filter((a) => /^(data-|dir$|lang$|style$)/.test(a.name)).map((a) => [a.name, a.value]) } };
  };

  // ---- used CSS ---------------------------------------------------------------------------------------------
  const DYN = /:(hover|focus-visible|focus-within|focus|active|visited|link|any-link|target|checked|disabled|enabled|invalid|valid|required|optional|placeholder-shown|autofill|-webkit-autofill|indeterminate|default|read-only|read-write|open|popover-open|fullscreen|modal|user-invalid|user-valid|in-range|out-of-range)(?![\w-])/g;
  const PSEUDO_EL = /::?(before|after|first-line|first-letter|placeholder|selection|marker|backdrop|file-selector-button|cue|details-content|target-text|spelling-error|grammar-error|(?:part|slotted|highlight|view-transition[\w-]*)\([^)]*\)|view-transition|-webkit-[\w-]+|-moz-[\w-]+|-ms-[\w-]+)/g;
  const STATE = /:(hover|focus-visible|focus-within|focus|active|checked|disabled)(?![\w-])|\[aria-(expanded|selected|pressed|checked|current)|\[data-state/;
  const testCache = new WeakMap();
  function testable(rule) {
    let t = testCache.get(rule);
    if (t !== undefined) return t;
    t = rule.selectorText.replace(PSEUDO_EL, '').replace(DYN, '').replace(/:(not|is|where|has)\(\s*\)/g, '');
    t = t.split(',').map((p) => { p = p.trim().replace(/([>+~])\s*$/, '$1 *').replace(/^([>+~])/, '* $1'); return p || '*'; }).join(',');
    testCache.set(rule, t);
    return t;
  }
  function eachSheet(fn) {
    for (const sh of doc.styleSheets) { if (sh.disabled) continue; let rules = null; try { rules = sh.cssRules; } catch (e) { fn(null, sh); continue; } fn(rules, sh); }
    for (const sh of doc.adoptedStyleSheets || []) { if (bp.isBlocker(sh)) continue; try { fn(sh.cssRules, sh); } catch (e) {} }
  }

  /** CSS that actually applies inside `index`'s element (or the whole document when index is null). */
  bp.usedCss = (index) => {
    const root = index == null ? null : bp.secEls[index];
    const kept = new Set(), anims = new Set(), keyframes = [], fontFaces = [];
    let total = 0, n = 0, blocked = 0, states = '';
    const hit = (rule) => {
      if (root && bp.usedDoc && !bp.usedDoc.has(rule)) return false;
      const t = testable(rule);
      try { return root ? root.matches(t) || !!root.querySelector(t) : !!doc.querySelector(t); } catch (e) { return !root; }
    };
    const visit = (rules, base, wrap) => {
      let s = '';
      for (const r of rules) {
        if (r instanceof CSSStyleRule) {
          total++;
          if (!hit(r)) continue;
          n++; kept.add(r);
          const text = S.rewriteCss(r.cssText, base, (u) => u);
          s += text + '\n';
          const an = r.style.animationName; if (an && an !== 'none') an.split(',').forEach((x) => anims.add(x.trim()));
          if (STATE.test(r.selectorText)) states += (wrap ? wrap + ' { ' + text + ' }' : text) + '\n';
        } else if (r instanceof CSSImportRule) { try { if (r.styleSheet) s += visit(r.styleSheet.cssRules, r.styleSheet.href || base, wrap); } catch (e) { blocked++; } }
        else if (r instanceof CSSFontFaceRule) fontFaces.push(S.rewriteCss(r.cssText, base, (u) => u));
        else if (r instanceof CSSKeyframesRule) keyframes.push(r);
        else if (r.cssRules) {
          const t = r.cssText, head = t.slice(0, t.indexOf('{')).trim();
          const inner = visit(r.cssRules, base, wrap ? wrap + ' ' + head : head);
          if (inner) s += head + ' {\n' + inner + '}\n';
        } else if (!root && /^@(layer|property|namespace|counter-style)/.test(r.cssText)) s += r.cssText + '\n';
      }
      return s;
    };
    let css = '';
    eachSheet((rules, sh) => { if (!rules) { blocked++; return; } css += visit(rules, sh.href || doc.baseURI, ''); });
    for (const k of keyframes) if (anims.has(k.name)) css += k.cssText + '\n';
    if (!root) {
      bp.usedDoc = kept;
      const fams = bp.families || new Set();
      for (const f of fontFaces) { const m = /font-family:\s*["']?([^;"']+)/i.exec(f); if (!fams.size || (m && fams.has(m[1].trim().toLowerCase()))) css = f + '\n' + css; }
    }
    return { css, states, total, kept: n, blocked };
  };

  // ---- design tokens ----------------------------------------------------------------------------------------
  bp.tokens = () => {
    const bump = (m, k, w = 1, extra) => { if (!k) return; const e = m.get(k) || { n: 0, w: 0 }; e.n++; e.w += w; if (extra && !e.x) e.x = extra; m.set(k, e); };
    const text = new Map(), bg = new Map(), border = new Map(), fonts = new Map(), type = new Map(), space = new Map(), radius = new Map(), shadow = new Map(),
      grad = new Map(), trans = new Map(), widths = new Map(), z = new Map();
    const fams = (bp.families = new Set());
    let count = 0;
    for (const el of doc.body.getElementsByTagName('*')) {
      if (count > 9000) break;
      if (SKIP.has(el.localName) || !shown(el)) continue;
      const r = el.getBoundingClientRect(), area = r.width * r.height;
      if (!area) continue;
      count++;
      const cs = getComputedStyle(el), t = ownText(el);
      if (t) {
        bump(text, hex(cs.color), t.length);
        bump(fonts, cs.fontFamily, t.length);
        cs.fontFamily.split(',').slice(0, 2).forEach((f) => fams.add(f.trim().replace(/^["']|["']$/g, '').toLowerCase()));
        const key = [px(cs.fontSize), cs.lineHeight === 'normal' ? 'normal' : px(cs.lineHeight), cs.fontWeight, cs.letterSpacing === 'normal' ? 0 : cs.letterSpacing, fam0(cs.fontFamily), cs.textTransform === 'none' ? '' : cs.textTransform].join('|');
        const e = type.get(key) || { n: 0, w: 0, tags: new Set(), x: cut(t, 50) };
        e.n++; e.w += t.length; e.tags.add(el.localName); type.set(key, e);
      }
      if (!clear(cs.backgroundColor)) bump(bg, hex(cs.backgroundColor), area);
      if (/gradient/.test(cs.backgroundImage)) bump(grad, cs.backgroundImage.replace(/rgba?\([^)]+\)/g, hex), area);
      for (const s of ['Top', 'Right', 'Bottom', 'Left']) {
        if (px(cs['border' + s + 'Width'])) bump(border, hex(cs['border' + s + 'Color']));
        const p = px(cs['padding' + s]); if (p > 0) bump(space, p);
        const m = px(cs['margin' + s]); if (m > 0) bump(space, m);
      }
      if (cs.gap && cs.gap !== 'normal') cs.gap.split(' ').forEach((g) => { const v = px(g); if (v > 0) bump(space, v); });
      if (cs.borderRadius && cs.borderRadius !== '0px') bump(radius, cs.borderRadius);
      if (cs.boxShadow !== 'none') bump(shadow, cs.boxShadow.replace(/rgba?\([^)]+\)/g, hex));
      if (cs.transitionDuration && !/^0s(, 0s)*$/.test(cs.transitionDuration)) bump(trans, cs.transitionDuration.split(',')[0] + ' ' + cs.transitionTimingFunction.split(/,(?![^(]*\))/)[0]);
      if (cs.maxWidth !== 'none' && px(cs.maxWidth) >= 480 && cs.maxWidth.endsWith('px')) bump(widths, px(cs.maxWidth));
      if (cs.zIndex !== 'auto') bump(z, cs.zIndex);
    }
    const top = (m, k = 20, by = 'w') => [...m.entries()].sort((a, b) => b[1][by] - a[1][by]).slice(0, k).map(([value, e]) => ({ value, uses: e.n }));
    const vars = {}, breakpoints = new Map();
    let nv = 0;
    const scan = (rules) => {
      for (const r of rules) {
        if (r instanceof CSSStyleRule) {
          if (nv < 600 && /(^|,)\s*(:root|html|body|:host|\.dark|\.light|\[data-(theme|mode|color-scheme)[^\]]*\])\s*(,|$)/.test(r.selectorText)) {
            for (const p of r.style) if (p.startsWith('--')) { (vars[r.selectorText] = vars[r.selectorText] || {})[p] = r.style.getPropertyValue(p).trim(); nv++; }
          }
        } else if (r instanceof CSSMediaRule) {
          for (const m of r.conditionText.matchAll(/\((min|max)-width:\s*([\d.]+)(px|em|rem)\)|width\s*([<>]=?)\s*([\d.]+)(px|em|rem)/g)) {
            const v = m[2] ? (m[3] === 'px' ? +m[2] : +m[2] * 16) : (m[6] === 'px' ? +m[5] : +m[5] * 16);
            bump(breakpoints, (m[1] || (m[4][0] === '>' ? 'min' : 'max')) + ':' + v);
          }
          scan(r.cssRules);
        } else if (r instanceof CSSImportRule) { try { if (r.styleSheet) scan(r.styleSheet.cssRules); } catch (e) {} }
        else if (r.cssRules) scan(r.cssRules);
      }
    };
    eachSheet((rules) => { if (rules) scan(rules); });
    const bcs = getComputedStyle(doc.body);
    return {
      base: { fontFamily: bcs.fontFamily, fontSize: bcs.fontSize, lineHeight: bcs.lineHeight, color: hex(bcs.color), background: nearestBg(doc.body) },
      colors: { text: top(text), background: top(bg), border: top(border, 12, 'n') },
      gradients: top(grad, 8),
      fonts: top(fonts, 8),
      typeScale: [...type.entries()].sort((a, b) => b[1].w - a[1].w).slice(0, 24).map(([k, e]) => { const [size, lineHeight, weight, letterSpacing, family, transform] = k.split('|'); return { size: +size, lineHeight: lineHeight === 'normal' ? 'normal' : +lineHeight, weight: +weight, letterSpacing: letterSpacing === '0' ? 0 : letterSpacing, family, transform: transform || undefined, uses: e.n, tags: [...e.tags].slice(0, 5), sample: e.x }; }),
      spacing: top(space, 24, 'n').sort((a, b) => a.value - b.value),
      radii: top(radius, 12, 'n'), shadows: top(shadow, 10, 'n'), transitions: top(trans, 8, 'n'), containerWidths: top(widths, 8, 'n'), zIndex: top(z, 12, 'n'),
      breakpoints: top(breakpoints, 16, 'n'), cssVariables: vars, elementsSampled: count,
    };
  };

  // ---- repeated structures → component + data ---------------------------------------------------------------
  bp.patterns = () => {
    const sigOf = (el) => el.localName + '.' + [...el.classList].filter((c) => !/^(active|selected|current|open|first|last|odd|even|is-|has-)/.test(c)).sort().join('.');
    const found = [];
    for (const parent of doc.body.querySelectorAll('*')) {
      const ch = parent.children;
      if (ch.length < 3 || ch.length > 500 || !shown(parent)) continue;
      const groups = new Map();
      for (const c of ch) { if (SKIP.has(c.localName)) continue; const k = sigOf(c); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
      for (const [k, els] of groups) {
        if (els.length < 3) continue;
        const vis = els.filter(shown);
        if (vis.length < 3) continue;
        const r = vis[0].getBoundingClientRect();
        if (r.width * r.height < 900 || (!vis[0].firstElementChild && norm(vis[0].textContent).length < 2)) continue;
        found.push({ parent, els: vis, sig: k, area: r.width * r.height * vis.length });
      }
    }
    found.sort((a, b) => b.area - a.area);
    const slots = (item) => {
      const out = [];
      const walk = (el, path) => {
        if (el !== item && !shown(el)) return;
        const tag = el.localName;
        if (tag === 'img') { out.push({ p: path, k: 'img', v: el.currentSrc || el.src || '', name: 'image' }); if (el.alt) out.push({ p: path + '@alt', k: 'text', v: el.alt, name: 'alt' }); return; }
        if (tag === 'svg') return;
        if (tag === 'a' && el.getAttribute('href')) out.push({ p: path + '@href', k: 'href', v: el.getAttribute('href'), name: 'href' });
        const t = ownText(el);
        if (t) out.push({ p: path, k: 'text', v: cut(t, 200), name: /^h[1-6]$/.test(tag) ? 'title' : slug(el.classList[0] || '') || tag });
        let i = 0;
        for (const c of el.children) walk(c, path + '/' + i++);
      };
      walk(item, '');
      return out;
    };
    const out = [], seen = new Set();
    for (const f of found) {
      if (out.length >= 24) break;
      const key = f.sig + '<' + sigOf(f.parent);
      if (seen.has(key)) continue;
      seen.add(key);
      const sample = f.els.slice(0, 40).map(slots), names = new Map(), order = [];
      for (const s of sample.slice(0, 6)) for (const x of s) if (!names.has(x.p)) { let nm = x.name, i = 2; while ([...names.values()].includes(nm)) nm = x.name + i++; names.set(x.p, nm); order.push(x.p); }
      const items = sample.map((s) => { const o = {}; for (const x of s) if (names.has(x.p)) o[names.get(x.p)] = x.v; return o; });
      const fields = order.map((p) => names.get(p));
      const varying = fields.filter((n) => new Set(items.map((it) => it[n])).size > 1);
      if (!fields.length) continue;
      const pcs = getComputedStyle(f.parent), r = f.els[0].getBoundingClientRect();
      out.push({ selector: cssPath(f.parent) + ' > ' + f.sig.replace(/\.$/, ''), count: f.els.length, itemSize: [Math.round(r.width), Math.round(r.height)], box: pageRect(f.parent),
        container: pcs.display + (pcs.display.includes('grid') ? ' ' + cut(pcs.gridTemplateColumns, 60) : pcs.display.includes('flex') ? ' ' + pcs.flexDirection : '') + (pcs.gap && pcs.gap !== 'normal' ? ' gap ' + pcs.gap : ''),
        fields, varying, items });
    }
    return out;
  };

  // ---- interactive elements + their state styles ------------------------------------------------------------
  bp.interactions = () => {
    const els = [];
    for (const el of doc.body.getElementsByTagName('*')) {
      if (els.length >= 400) break;
      if (SKIP.has(el.localName) || !shown(el)) continue;
      const cs = getComputedStyle(el);
      if (!isActive(el, cs)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      els.push(el);
    }
    bp.interEls = els;
    const dyn = [];
    const scan = (rules) => {
      for (const r of rules) {
        if (dyn.length > 4000) return;
        if (r instanceof CSSStyleRule) {
          if (!/:(hover|focus-visible|focus|active)(?![\w-])/.test(r.selectorText)) continue;
          for (const part of r.selectorText.split(/,(?![^(]*\))/)) {
            const m = /:(hover|focus-visible|focus|active)(?![\w-])/.exec(part);
            if (m) dyn.push({ state: m[1], test: part.replace(PSEUDO_EL, '').replace(DYN, '').replace(/:(not|is|where|has)\(\s*\)/g, '').trim() || '*', decl: r.style.cssText });
          }
        } else if (r instanceof CSSImportRule) { try { if (r.styleSheet) scan(r.styleSheet.cssRules); } catch (e) {} }
        else if (r.cssRules) scan(r.cssRules);
      }
    };
    eachSheet((rules) => { if (rules) scan(rules); });
    return els.map((el) => {
      const cs = getComputedStyle(el), states = {};
      for (const d of dyn) { try { if (el.matches(d.test)) states[d.state] = (states[d.state] ? states[d.state] + ' ' : '') + d.decl; } catch (e) {} }
      const a = {};
      for (const n of ['aria-expanded', 'aria-haspopup', 'aria-controls', 'aria-selected', 'data-state', 'type', 'name', 'target']) if (el.hasAttribute(n)) a[n] = el.getAttribute(n);
      return { path: bp.domPath(el), ref: bp.ref(el), role: roleOf(el) || 'clickable', name: nameOf(el, 60), tag: el.localName, box: pageRect(el),
        href: el.localName === 'a' ? el.getAttribute('href') : undefined, attrs: Object.keys(a).length ? a : undefined, states: Object.keys(states).length ? states : undefined,
        transition: /^0s(, 0s)*$/.test(cs.transitionDuration) ? undefined : cs.transition, inlineHandlers: [...el.attributes].filter((x) => /^on/i.test(x.name)).map((x) => x.name + '=' + cut(x.value, 120)) };
    }).map((o) => { if (!o.inlineHandlers.length) delete o.inlineHandlers; return o; });
  };

  // ---- flat measured layout, used by `verify` to compare a rebuild element by element -----------------------
  bp.layout = (o = {}) => {
    const out = [], max = o.max || 5000;
    const rootEl = o.root ? bp.resolve(o.root) : doc.body, off = o.root ? pageRect(rootEl) : [0, 0];
    for (const el of [rootEl, ...rootEl.getElementsByTagName('*')]) {
      if (out.length >= max) break;
      const tag = el.localName;
      if (SKIP.has(tag) || el.hasAttribute('data-bp-overlay') || !shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cs = getComputedStyle(el), t = ownText(el), media = LEAF.has(tag) && tag !== 'input' && tag !== 'select' && tag !== 'textarea';
      const hasBox = !clear(cs.backgroundColor) || px(cs.borderTopWidth) + px(cs.borderBottomWidth) + px(cs.borderLeftWidth) + px(cs.borderRightWidth) > 0 || cs.boxShadow !== 'none' || cs.backgroundImage !== 'none';
      if (!t && !media && !(hasBox && r.width * r.height >= 300) && !/^(input|select|textarea|button)$/.test(tag)) continue;
      if (media && el.closest('svg') && tag !== 'svg') continue;
      const e = { k: t ? 't' : media ? 'i' : 'b', tag, box: pageRect(el) };
      e.box[0] -= off[0]; e.box[1] -= off[1];
      if (el.id) e.id = el.id;
      if (el.classList.length) e.cls = cut([...el.classList].slice(0, 3).join('.'), 60);
      if (t) {
        e.text = cut(t, 140);
        // where the words themselves are drawn: the same in a rebuild that has fewer (or more) wrappers around them
        try { const rg = doc.createRange(); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const n of el.childNodes) { if (n.nodeType !== 3 || !n.data.trim()) continue; rg.selectNodeContents(n); for (const q of rg.getClientRects()) { if (!q.width || !q.height) continue; x0 = Math.min(x0, q.left); y0 = Math.min(y0, q.top); x1 = Math.max(x1, q.right); y1 = Math.max(y1, q.bottom); } } if (x1 > x0) e.tb = [Math.round(x0 + scrollX) - off[0], Math.round(y0 + scrollY) - off[1], Math.round(x1 - x0), Math.round(y1 - y0)]; } catch (err) {}
        e.s = { fs: px(cs.fontSize), fw: cs.fontWeight, ff: fam0(cs.fontFamily), fu: usedFam(cs.fontFamily), lh: cs.lineHeight === 'normal' ? 'normal' : px(cs.lineHeight), ls: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing), c: hex(cs.color), ta: cs.textAlign, tt: cs.textTransform, td: cs.textDecorationLine };
      } else e.s = {};
      if (media) e.src = tag === 'img' ? (el.currentSrc || el.src || '').split('/').pop().split('?')[0].slice(0, 60) : tag;
      if (hasBox) {
        if (!clear(cs.backgroundColor)) e.s.bg = hex(cs.backgroundColor);
        if (cs.backgroundImage !== 'none') e.s.bgi = /gradient/.test(cs.backgroundImage) ? 'gradient' : 'image';
        const bw = box4(cs, 'border', 'Width'); if (bw) { const side = ['Top', 'Right', 'Bottom', 'Left'].find((x) => px(cs['border' + x + 'Width'])) || 'Top'; e.s.bd = bw + ' ' + hex(cs['border' + side + 'Color']); }   // colour of a side that is actually drawn
        if (cs.boxShadow !== 'none') e.s.sh = cs.boxShadow.replace(/rgba?\([^)]+\)/g, hex);
      }
      if (cs.borderRadius && cs.borderRadius !== '0px') e.s.r = cs.borderRadius;
      const p = box4(cs, 'padding'); if (p && (hasBox || /^(input|button)$/.test(tag))) e.s.p = p;
      if (cs.opacity !== '1') e.s.o = cs.opacity;
      out.push(e);
    }
    const i = bp.info();
    return { vw: i.vw, vh: i.vh, docW: i.docW, docH: i.docH, root: o.root ? pageRect(rootEl) : null, items: out };
  };

  // ---- document-level facts ---------------------------------------------------------------------------------
  bp.meta = () => {
    const m = (sel, a = 'content') => { const e = doc.querySelector(sel); return e ? e.getAttribute(a) : undefined; };
    const og = {};
    for (const e of doc.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"]')) og[e.getAttribute('property') || e.getAttribute('name')] = cut(e.getAttribute('content') || '', 200);
    return {
      title: doc.title, description: m('meta[name=description]'), canonical: m('link[rel=canonical]', 'href'), lang: doc.documentElement.lang || undefined,
      viewportMeta: m('meta[name=viewport]'), themeColor: m('meta[name=theme-color]'), generator: m('meta[name=generator]'), og,
      icons: [...doc.querySelectorAll('link[rel~=icon],link[rel=apple-touch-icon]')].map((l) => l.href).slice(0, 6),
      headings: [...doc.querySelectorAll('h1,h2,h3')].filter(shown).slice(0, 60).map((h) => ({ level: +h.localName[1], text: cut(norm(h.textContent), 100) })),
      forms: [...doc.forms].slice(0, 12).map((f) => ({ action: f.getAttribute('action') || '', method: (f.getAttribute('method') || 'get').toLowerCase(), fields: [...f.elements].filter((e) => e.name || e.id).slice(0, 30).map((e) => ({ name: e.name || e.id, type: e.type, required: e.required || undefined, placeholder: e.placeholder || undefined })) })),
      counts: { elements: doc.getElementsByTagName('*').length, images: doc.images.length, links: doc.links.length, scripts: doc.scripts.length, stylesheets: doc.styleSheets.length, iframes: doc.querySelectorAll('iframe').length, words: norm(doc.body.innerText || '').split(' ').length },
    };
  };
  bp.inlineScripts = () => [...doc.scripts].filter((s) => !s.src).slice(0, 80).map((s) => ({ type: (s.type || 'classic').toLowerCase(), id: s.id || '', text: s.textContent.length > 600000 ? s.textContent.slice(0, 600000) : s.textContent }));
  bp.links = () => {
    const seen = new Map();
    for (const a of doc.links) {
      let u; try { u = new URL(a.href); } catch (e) { continue; }
      if (u.origin !== location.origin || !/^https?:$/.test(u.protocol)) continue;
      u.hash = '';
      if (u.href === location.href.split('#')[0] || seen.has(u.href)) continue;
      const where = a.closest('nav,header,[role=navigation]') ? 'nav' : a.closest('footer') ? 'footer' : 'body';
      seen.set(u.href, { url: u.href, text: cut(norm(a.textContent) || a.getAttribute('aria-label') || '', 60), where, visible: shown(a) });
    }
    return [...seen.values()];
  };
  bp.animations = () => {
    const groups = new Map();
    let all = [];
    try { all = doc.getAnimations(); } catch (e) {}
    for (const a of all.slice(0, 400)) {
      const e = a.effect, t = e && e.getComputedTiming ? e.getComputedTiming() : {};
      let frames = [];
      try { frames = e.getKeyframes().slice(0, 10).map((k) => { const { offset, easing, composite, computedOffset, ...props } = k; return { at: computedOffset, ...props }; }); } catch (x) {}
      const name = a.animationName || a.transitionProperty || a.id || 'script';
      const key = a.constructor.name + name + JSON.stringify(frames).slice(0, 300);
      const g = groups.get(key) || { kind: a.constructor.name.replace('CSS', '').toLowerCase(), name, duration: t.duration, delay: t.delay, easing: t.easing, iterations: t.iterations === Infinity ? 'infinite' : t.iterations, direction: t.direction, fill: t.fill, keyframes: frames, targets: [] };
      if (g.targets.length < 5 && e && e.target) g.targets.push(cssPath(e.target));
      g.count = (g.count || 0) + 1;
      groups.set(key, g);
    }
    return [...groups.values()].slice(0, 60);
  };
})();
