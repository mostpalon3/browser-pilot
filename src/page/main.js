// Runs once in the page's OWN JavaScript world (the only place framework internals are visible).
// Read-only and defensive: every probe is wrapped, nothing is left behind. Returns a JSON string.
(function (OPTS) {
  const w = window, d = document, out = { tech: [], routes: [], state: {}, globals: [] };
  const safe = (fn, dflt) => { try { const v = fn(); return v === undefined ? dflt : v; } catch (e) { return dflt; } };
  const cut = (s, n) => { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const tech = (cat, name, detail) => out.tech.push({ cat, name, detail: detail ? String(detail) : undefined });
  const has = (sel) => safe(() => !!d.querySelector(sel), false);
  const domPath = (el) => { const p = []; for (let e = el; e && e.parentElement; e = e.parentElement) p.unshift(Array.prototype.indexOf.call(e.parentElement.children, e)); return p.join('/'); };
  const keyOf = (el, prefix) => safe(() => Object.keys(el).find((k) => k.startsWith(prefix)), null);
  const json = (v, max) => safe(() => { const seen = new WeakSet(); const s = JSON.stringify(v, (k, x) => { if (typeof x === 'function') return undefined; if (x && typeof x === 'object') { if (seen.has(x) || x instanceof Node || x === w) return undefined; seen.add(x); } return x; }); return s && s.length <= max ? JSON.parse(s) : s ? { __truncated: s.length + ' chars', keys: Object.keys(v).slice(0, 60) } : undefined; }, undefined);

  // ---- frameworks -------------------------------------------------------------------------------------------
  const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const reactVer = safe(() => { for (const r of hook.renderers.values()) if (r.version) return r.version; }, null);
  const anyFiberEl = safe(() => { for (const el of [d.getElementById('root'), d.getElementById('__next'), d.getElementById('app'), d.body, ...d.body.querySelectorAll('*')].slice(0, 4000)) if (el && keyOf(el, '__reactFiber$')) return el; return null; }, null);
  const isReact = !!(reactVer || anyFiberEl || has('[data-reactroot]') || safe(() => [...d.body.children].some((c) => keyOf(c, '__reactContainer$')), false));
  if (isReact) tech('framework', 'React', reactVer || safe(() => w.React.version, ''));
  if (w.__NEXT_DATA__ || w.__next_f || w.next) tech('framework', 'Next.js', safe(() => w.next.version, '') + (w.__next_f ? ' (app router)' : w.__NEXT_DATA__ ? ' (pages router)' : ''));
  if (w.__remixContext || w.__remixManifest) tech('framework', 'Remix');
  if (w.__reactRouterContext || w.__reactRouterVersion) tech('framework', 'React Router', w.__reactRouterVersion);
  if (w.___gatsby) tech('framework', 'Gatsby');
  const vueEl = safe(() => [...d.body.querySelectorAll('*')].slice(0, 4000).find((el) => el.__vue_app__ || el.__vue__), null);
  if (vueEl || w.__VUE__ || w.Vue) tech('framework', 'Vue', safe(() => vueEl.__vue_app__.version, '') || safe(() => w.Vue.version, '') || (vueEl && vueEl.__vue__ ? '2' : ''));
  if (w.__NUXT__ || w.useNuxtApp || has('#__nuxt')) tech('framework', 'Nuxt');
  const ngv = safe(() => d.querySelector('[ng-version]').getAttribute('ng-version'), null);
  if (ngv) tech('framework', 'Angular', ngv);
  if (safe(() => w.angular.version.full, null)) tech('framework', 'AngularJS', w.angular.version.full);
  if (has('[class*="svelte-"]') || safe(() => Object.keys(w).some((k) => k.startsWith('__sveltekit')), false)) tech('framework', safe(() => Object.keys(w).some((k) => k.startsWith('__sveltekit')), false) ? 'SvelteKit' : 'Svelte');
  if (has('astro-island') || /astro/i.test(safe(() => d.querySelector('meta[name=generator]').content, ''))) tech('framework', 'Astro');
  if (w._$HY) tech('framework', 'SolidJS');
  if (has('[q\\:container]')) tech('framework', 'Qwik');
  if (w.Alpine || has('[x-data]')) tech('framework', 'Alpine.js', safe(() => w.Alpine.version, ''));
  if (w.htmx || has('[hx-get],[hx-post]')) tech('framework', 'htmx');
  if (safe(() => w.jQuery.fn.jquery, null)) tech('library', 'jQuery', w.jQuery.fn.jquery);
  if (w.Turbo || w.Turbolinks) tech('framework', 'Hotwire Turbo');
  if (w.Ember) tech('framework', 'Ember');
  if (safe(() => [...d.querySelectorAll('*')].slice(0, 3000).filter((e) => e.localName.includes('-') && e.shadowRoot).length, 0) > 3) tech('framework', 'Web Components');

  // ---- styling ----------------------------------------------------------------------------------------------
  const classes = safe(() => { const s = new Set(); for (const el of [...d.body.querySelectorAll('[class]')].slice(0, 2500)) for (const c of el.classList) s.add(c); return [...s]; }, []);
  const tw = classes.filter((c) => /^(?:[a-z]+:)*(?:flex|grid|hidden|block|p[xytrbl]?-\d|m[xytrbl]?-\d|gap-\d|text-(?:xs|sm|base|lg|[2-9]?xl)|font-(?:medium|semibold|bold)|bg-[a-z]+-\d{2,3}|rounded(?:-[a-z0-9]+)?|items-center|justify-between|w-full|max-w-[a-z0-9]+|space-[xy]-\d)$/.test(c)).length;
  const rootCs = safe(() => getComputedStyle(d.documentElement), null), bodyCs = safe(() => getComputedStyle(d.body), null);
  const cssVar = (n) => safe(() => (rootCs.getPropertyValue(n) || bodyCs.getPropertyValue(n)).trim(), '');
  if (tw >= 8) tech('css', 'Tailwind CSS', `${tw} utility classes seen`);
  if (cssVar('--bs-primary') || cssVar('--bs-body-font-family') || w.bootstrap) tech('css', 'Bootstrap');
  if (has('[class*="MuiBox"],[class*="MuiButton"],[class*="MuiTypography"]')) tech('ui', 'MUI');
  if (has('[class*="chakra-"]')) tech('ui', 'Chakra UI');
  if (has('[class*="ant-btn"],[class*="ant-layout"]')) tech('ui', 'Ant Design');
  if (has('[class*="mantine-"]')) tech('ui', 'Mantine');
  const radix = has('[data-radix-collection-item],[data-radix-popper-content-wrapper],[id^="radix-"],[data-radix-scroll-area-viewport]');
  if (radix) tech('ui', 'Radix UI');
  if (radix && tw >= 8 && cssVar('--radius') && (cssVar('--background') || cssVar('--primary'))) tech('ui', 'shadcn/ui (likely)');
  if (has('[id^="headlessui-"]')) tech('ui', 'Headless UI');
  if (has('style[data-styled],style[data-styled-components]') || classes.some((c) => /^sc-[a-zA-Z0-9]{5,}/.test(c))) tech('css', 'styled-components');
  if (has('style[data-emotion]')) tech('css', 'Emotion');
  if (classes.filter((c) => /^[A-Za-z][\w-]*_[\w-]+__[A-Za-z0-9_-]{5,}$/.test(c)).length > 3) tech('css', 'CSS Modules');
  if (safe(() => w.gsap.version, null)) tech('motion', 'GSAP', w.gsap.version);
  if (has('[data-projection-id],[data-framer-name],[data-framer-appear-id]')) tech('motion', 'Framer Motion');
  if (w.lottie || has('lottie-player,dotlottie-player')) tech('motion', 'Lottie');
  if (w.THREE || has('canvas[data-engine*="three"]')) tech('motion', 'three.js');
  if (has('.swiper,.swiper-wrapper')) tech('ui', 'Swiper');
  if (has('[data-aos]')) tech('motion', 'AOS');
  if (safe(() => d.documentElement.classList.contains('lenis'), false)) tech('motion', 'Lenis smooth scroll');

  // ---- platform / data / tooling ----------------------------------------------------------------------------
  const gen = safe(() => d.querySelector('meta[name=generator]').content, '');
  if (gen) tech('platform', 'generator: ' + cut(gen, 60));
  if (has('html[data-wf-page]')) tech('platform', 'Webflow');
  if (has('#__framer-badge-container') || /framer/i.test(gen)) tech('platform', 'Framer');
  if (w.Shopify) tech('platform', 'Shopify', safe(() => w.Shopify.theme.name, ''));
  if (has('link[href*="wp-content"],script[src*="wp-includes"],script[src*="wp-content"]')) tech('platform', 'WordPress');
  if (w.wixBiSession) tech('platform', 'Wix');
  if (safe(() => w.Static.SQUARESPACE_CONTEXT, null)) tech('platform', 'Squarespace');
  if (w.__APOLLO_CLIENT__ || w.__APOLLO_STATE__) tech('data', 'Apollo GraphQL');
  if (w.__REACT_QUERY_STATE__) tech('data', 'TanStack Query');
  if (w.firebase || safe(() => [...d.scripts].some((s) => /firebase/i.test(s.src)), false)) tech('data', 'Firebase');
  if (w.Stripe) tech('service', 'Stripe.js');
  if (w.gtag || w.dataLayer) tech('analytics', 'Google tag');
  if (w.posthog) tech('analytics', 'PostHog');
  if (safe(() => w.analytics.initialize, null)) tech('analytics', 'Segment');
  if (w.mixpanel) tech('analytics', 'Mixpanel');
  if (w.hj) tech('analytics', 'Hotjar');
  if (w.Intercom) tech('service', 'Intercom');
  if (w.__SENTRY__) tech('service', 'Sentry');
  if (safe(() => Object.keys(w).some((k) => k.startsWith('webpackChunk') || k === 'webpackJsonp'), false)) tech('build', 'webpack');
  if (w.TURBOPACK) tech('build', 'Turbopack');
  if (has('script[type=module][src*="/assets/"],link[rel=modulepreload][href*="/assets/"]') || has('script[type=module][src*="/@vite/"]')) tech('build', 'Vite');
  if (w.parcelRequire) tech('build', 'Parcel');

  // ---- routes the app itself knows about --------------------------------------------------------------------
  const addRoutes = (src, list) => { for (const r of list || []) if (r && out.routes.length < 400) out.routes.push({ path: String(r.path || r), name: r.name ? String(r.name) : undefined, source: src }); };
  safe(() => addRoutes('next build manifest', (w.__BUILD_MANIFEST.sortedPages || Object.keys(w.__BUILD_MANIFEST)).filter((p) => p.startsWith('/') && !p.startsWith('/_'))));
  safe(() => addRoutes('vue-router', (vueEl.__vue_app__.config.globalProperties.$router.getRoutes()).map((r) => ({ path: r.path, name: r.name }))));
  safe(() => { const walk = (rs, base) => rs.flatMap((r) => { const p = (base + '/' + (r.path || '')).replace(/\/+/g, '/'); return [{ path: p, name: r.name }, ...(r.children ? walk(r.children, p) : [])]; }); addRoutes('vue-router', walk(vueEl.__vue__.$router.options.routes, '')); });
  safe(() => { const m = (w.__remixManifest || w.__reactRouterManifest).routes; addRoutes('route manifest', Object.values(m).map((r) => ({ path: '/' + (r.path || ''), name: r.id }))); });
  safe(() => { const walk = (rs, base) => rs.flatMap((r) => { const p = r.index ? base : (base + '/' + (r.path || '')).replace(/\/+/g, '/'); return [{ path: p || '/', name: r.id }, ...(r.children ? walk(r.children, p) : [])]; }); addRoutes('react-router', walk(w.__reactRouterDataRouter.routes, '')); });
  if (w.__NEXT_DATA__) out.next = safe(() => ({ page: w.__NEXT_DATA__.page, buildId: w.__NEXT_DATA__.buildId, query: w.__NEXT_DATA__.query, pagePropsKeys: Object.keys((w.__NEXT_DATA__.props || {}).pageProps || {}) }), undefined);

  // ---- React component tree ---------------------------------------------------------------------------------
  const compName = (f) => { const t = f.type; if (!t || typeof t === 'string') return null; return t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && (t.type.displayName || t.type.name || (t.type.render && t.type.render.name))) || null; };
  const propSummary = (p) => {
    if (!p || typeof p !== 'object') return '';
    const parts = [];
    for (const k of Object.keys(p)) {
      if (k === 'children' || parts.length >= 8) continue;
      const v = p[k], t = typeof v;
      parts.push(t === 'function' ? k + ':ƒ' : t === 'string' ? `${k}:"${cut(v, 28)}"` : t === 'number' || t === 'boolean' ? `${k}:${v}` : v === null ? k + ':null' : Array.isArray(v) ? `${k}:[${v.length}]` : k + ':{…}');
    }
    return parts.length ? ' {' + parts.join(', ') + '}' : '';
  };
  const hostBox = (f) => { for (let n = f, i = 0; n && i < 40; n = n.child, i++) if (n.stateNode instanceof Element) { const r = n.stateNode.getBoundingClientRect(); return ` [${Math.round(r.left + scrollX)},${Math.round(r.top + scrollY)} ${Math.round(r.width)}×${Math.round(r.height)}]`; } return ''; };
  if (isReact) safe(() => {
    const roots = [];
    for (const el of [d.getElementById('root'), d.getElementById('__next'), d.getElementById('app'), d.body, ...d.body.children]) { const k = el && keyOf(el, '__reactContainer$'); if (k && !roots.includes(el[k])) roots.push(el[k]); }
    if (!roots.length && anyFiberEl) { let f = anyFiberEl[keyOf(anyFiberEl, '__reactFiber$')]; while (f.return) f = f.return; roots.push(f); }
    const lines = [], names = new Map();
    let visited = 0, store = null;
    const NOISE = /^(Fragment|Suspense|StrictMode|Profiler|Anonymous|ForwardRef|Memo|Unknown)$|Provider$|Consumer$|Context$|Boundary$|^Inner|^Router|^Routes?$|^Outlet$|^RenderedRoute$|^Hot|^AppRouter|^Redirect|^NotFound|^Layout(Router|Segment)|^(Scroll|Loading|Template|Segment|Http|Viewport|Metadata|Style|Script|Head)(Root|AndFocus|State|View)?(Handler|Boundary|Provider|Context)?$/;
    const walk = (f, depth) => {
      for (; f && visited < 40000; f = f.sibling) {
        visited++;
        const name = compName(f);
        if (!store && f.memoizedProps && f.memoizedProps.store && typeof f.memoizedProps.store.getState === 'function') store = f.memoizedProps.store;
        let d2 = depth;
        if (name && !NOISE.test(name)) {
          names.set(name, (names.get(name) || 0) + 1);
          if (lines.length < 900 && depth < 40) {
            const line = '  '.repeat(depth) + name, prev = lines[lines.length - 1];
            if (prev && prev.t === line) prev.n++;
            else lines.push({ t: line, n: 1, x: propSummary(f.memoizedProps) + hostBox(f) });
          }
          d2 = depth + 1;
        }
        if (f.child) walk(f.child, d2);
      }
    };
    for (const r of roots) walk(r.child || r, 0);
    const all = [...names.keys()], minified = all.length > 5 && all.filter((n) => n.length <= 2).length / all.length > 0.5;
    out.react = { minified, components: all.length, fibers: visited, top: [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([name, count]) => ({ name, count })),
      tree: lines.slice(0, minified ? 150 : 900).map((l) => l.t + (l.n > 1 ? ` ×${l.n}` : '') + l.x).join('\n') };
    if (store) out.state.redux = json(store.getState(), 600000);
    // event handlers React attached, keyed by DOM position so they can be joined with the isolated-world element list
    const handlers = [];
    for (const el of [...d.body.querySelectorAll('*')].slice(0, 8000)) {
      if (handlers.length >= 300) break;
      const pk = keyOf(el, '__reactProps$'); if (!pk) continue;
      const p = el[pk], hs = {};
      for (const k of Object.keys(p || {})) if (/^on[A-Z]/.test(k) && typeof p[k] === 'function') hs[k] = cut(Function.prototype.toString.call(p[k]).replace(/\s+/g, ' '), 400);
      if (!Object.keys(hs).length) continue;
      let owner = null;
      const fk = keyOf(el, '__reactFiber$');
      for (let f = fk && el[fk].return, i = 0; f && i < 30; f = f.return, i++) { const n = compName(f); if (n && !NOISE.test(n)) { owner = n; break; } }
      handlers.push({ path: domPath(el), component: owner, handlers: hs });
    }
    out.handlers = handlers;
  });

  // ---- Vue component tree -----------------------------------------------------------------------------------
  if (vueEl) safe(() => {
    const lines = [];
    if (vueEl.__vue_app__) {
      const nm = (i) => i.type.name || i.type.__name || (i.type.__file || '').split('/').pop().replace(/\.vue$/, '') || 'Anonymous';
      const walkV = (vnode, depth) => {
        if (!vnode || lines.length > 700) return;
        if (vnode.component) { lines.push('  '.repeat(depth) + nm(vnode.component)); walkV(vnode.component.subTree, depth + 1); }
        else if (Array.isArray(vnode.children)) for (const c of vnode.children) if (c && typeof c === 'object') walkV(c, depth);
        if (vnode.suspense && vnode.suspense.activeBranch) walkV(vnode.suspense.activeBranch, depth);
      };
      const inst = vueEl.__vue_app__._instance;
      if (inst) { lines.push(nm(inst)); walkV(inst.subTree, 1); }
    } else {
      const walk2 = (vm, depth) => { if (lines.length > 700) return; lines.push('  '.repeat(depth) + (vm.$options.name || vm.$options._componentTag || 'Anonymous')); for (const c of vm.$children || []) walk2(c, depth + 1); };
      walk2(vueEl.__vue__.$root, 0);
    }
    const merged = [];
    for (const l of lines) { const p = merged[merged.length - 1]; if (p && p.t === l) p.n++; else merged.push({ t: l, n: 1 }); }
    out.vue = { tree: merged.map((l) => l.t + (l.n > 1 ? ` ×${l.n}` : '')).join('\n') };
    safe(() => { const pinia = vueEl.__vue_app__.config.globalProperties.$pinia; if (pinia) out.state.pinia = json(pinia.state.value, 600000); });
    safe(() => { const st = (vueEl.__vue_app__ ? vueEl.__vue_app__.config.globalProperties.$store : vueEl.__vue__.$store); if (st) out.state.vuex = json(st.state, 600000); });
  });

  // ---- hydration / global state blobs -----------------------------------------------------------------------
  for (const k of ['__NEXT_DATA__', '__NUXT__', '__INITIAL_STATE__', '__PRELOADED_STATE__', '__APOLLO_STATE__', '__remixContext', '__staticRouterHydrationData', '__REACT_QUERY_STATE__', '__INITIAL_DATA__', '__APP_STATE__', '__SERVER_DATA__', '__data'])
    if (w[k] && typeof w[k] === 'object') { const v = json(w[k], 800000); if (v !== undefined) out.state[k] = v; }

  // ---- globals the site added (compared with a pristine window) ---------------------------------------------
  safe(() => {
    const f = d.createElement('iframe'); f.style.display = 'none'; f.setAttribute('data-bp-overlay', ''); d.documentElement.appendChild(f);
    const base = new Set(Object.getOwnPropertyNames(f.contentWindow)); f.remove();
    out.globals = Object.getOwnPropertyNames(w).filter((k) => !base.has(k) && !/^(\d+|__bp|webkit|on[a-z]+)$/.test(k)).slice(0, 150);
  });

  // ---- client storage: shapes only unless explicitly asked for values ---------------------------------------
  const store = (st) => safe(() => Object.keys(st).slice(0, 200).map((k) => {
    const v = st.getItem(k) || '', e = { key: k, bytes: v.length };
    const j = safe(() => JSON.parse(v), undefined);
    e.kind = j && typeof j === 'object' ? 'json' : /^eyJ[\w-]+\.[\w-]+\./.test(v) ? 'jwt' : 'string';
    if (e.kind === 'json') e.keys = Object.keys(j).slice(0, 25);
    if (OPTS.withStorage) e.value = v.length < 400000 ? v : undefined;
    return e;
  }), []);
  out.storage = { local: store(w.localStorage), session: store(w.sessionStorage), cookieNames: safe(() => d.cookie.split(';').map((c) => c.split('=')[0].trim()).filter(Boolean), []) };
  if (OPTS.withStorage) out.storage.cookie = safe(() => d.cookie, '');
  out.serviceWorker = safe(() => !!navigator.serviceWorker.controller, false);
  return JSON.stringify(out);
})(__OPTS__)
