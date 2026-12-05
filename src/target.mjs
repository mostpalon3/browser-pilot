// "Pour it into the codebase you are in": read the target project's stack and conventions, plan the port of a
// clone kit into it, and check a rebuilt backend against the recorded API. The source site's own stack is ignored
// unless --source-stack is passed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeJson, sha, timeout } from './util.mjs';
import { shape } from './net.mjs';

const IGNORE = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', '.venv', 'venv', '__pycache__', '.turbo', '.cache', 'coverage', '.pilot', 'clones', 'flows', '.idea', 'target', 'vendor', '.pnpm-store', '.svelte-kit', '.nuxt', '.output', 'tmp']);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const exists = (f) => fs.existsSync(f);
const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')); } catch { return []; } };
const rel = (root, f) => { const r = path.relative(root, f).split(path.sep).join('/') || '.'; return r.startsWith('..') ? f : r; };

function walk(dir, { depth = 6, max = 4000, filter = () => true } = {}, out = [], d = 0) {
  if (d > depth || out.length >= max) return out;
  for (const e of ls(dir)) {
    if (IGNORE.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, { depth, max, filter }, out, d + 1);
    else if (filter(p)) out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

const MANIFESTS = ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'Gemfile', 'composer.json'];

/** Nearest enclosing project: a git repo, or failing that a folder with a manifest. */
export function findRoot(cwd) {
  const home = os.homedir();
  let manifest = null;
  for (let d = path.resolve(cwd); d !== path.dirname(d) && d !== home; d = path.dirname(d)) {
    if (exists(path.join(d, '.git'))) return { root: d, git: true };
    if (!manifest && MANIFESTS.some((m) => exists(path.join(d, m)))) manifest = d;
  }
  return manifest ? { root: manifest, git: false } : null;
}

/**
 * The project a clone should be poured into. Usually the git root; but when the folder we are in is its own project
 * inside a bigger (or no) repository, the outermost folder that actually contains an app wins.
 */
export function resolveProject(cwd) {
  const home = os.homedir(), chain = [];
  for (let d = path.resolve(cwd); d !== path.dirname(d) && d !== home; d = path.dirname(d)) {
    const git = exists(path.join(d, '.git'));
    if (git || MANIFESTS.some((m) => exists(path.join(d, m)))) chain.push(d);
    if (git) break;
  }
  let first = null;
  for (const dir of chain.reverse()) { const p = profile(dir); if (p.usable) return { root: dir, profile: p }; first = first || { root: dir, profile: p }; }
  return first;
}

/** <project>/.pilot, self-ignoring: its own .gitignore keeps everything inside it out of any repository. */
export function pilotDir(cwd) {
  const r = resolveProject(cwd), dir = path.join(r ? r.root : cwd, '.pilot');
  fs.mkdirSync(dir, { recursive: true });
  const gi = path.join(dir, '.gitignore');
  if (!exists(gi)) { try { fs.writeFileSync(gi, '# Browser Pilot captures can contain data from signed-in sessions. Never commit them.\n*\n'); } catch {} }
  return { dir, inProject: !!r };
}

/** Where captures go by default: inside a project they live in .pilot/ (ignored by git), elsewhere in ./clones. */
export function outputBase(cwd) {
  if (!resolveProject(cwd)) return { dir: path.join(cwd, 'clones'), note: null };
  const p = pilotDir(cwd);
  return { dir: path.join(p.dir, 'clones'), note: null };
}

const FW = [['next', 'Next.js'], ['nuxt', 'Nuxt'], ['@remix-run/react', 'Remix'], ['@sveltejs/kit', 'SvelteKit'], ['astro', 'Astro'], ['@angular/core', 'Angular'], ['gatsby', 'Gatsby'], ['solid-js', 'SolidJS'], ['svelte', 'Svelte'], ['vue', 'Vue'], ['react', 'React'], ['preact', 'Preact']];
const ICON_LIBS = ['lucide-react', '@heroicons/react', 'react-icons', '@mui/icons-material', '@phosphor-icons/react', '@tabler/icons-react', '@radix-ui/react-icons', '@fortawesome/react-fontawesome'];
const UI_LIBS = ['@mui/material', '@chakra-ui/react', 'antd', '@mantine/core', '@radix-ui/react-dialog', '@headlessui/react', 'react-bootstrap', '@nextui-org/react', 'daisyui', 'class-variance-authority'];
const ATOM_DIRS = ['common', 'ui', 'shared', 'atoms', 'base', 'primitives', 'elements', 'core'];

function nextRoutes(appDir, root) {
  const out = [];
  (function rec(dir, segs) {
    const ents = ls(dir);
    const page = ents.find((e) => e.isFile() && /^page\.(tsx|jsx|ts|js|mdx)$/.test(e.name));
    if (page) out.push({ path: '/' + segs.join('/'), file: rel(root, path.join(dir, page.name)) });
    for (const e of ents) if (e.isDirectory() && !e.name.startsWith('_') && !IGNORE.has(e.name)) rec(path.join(dir, e.name), /^\(.*\)$/.test(e.name) || e.name.startsWith('@') ? segs : [...segs, e.name]);
  })(appDir, []);
  return out;
}
function fileRoutes(dir, root, exts, strip) {
  return walk(dir, { depth: 8, filter: (f) => exts.test(f) }).map((f) => {
    let p = '/' + rel(dir, f).replace(exts, '').replace(strip || /$^/, '');
    p = p.replace(/\/index$/, '').replace(/\/\+page$/, '') || '/';
    return { path: p.replace(/\[\.\.\.(\w+)\]/g, '[...$1]'), file: rel(root, f) };
  }).filter((r) => !/\/(_app|_document|_error|api\/)/.test(r.path));
}

function themeTokens(css) {
  const t = { colors: {}, fonts: {}, breakpoints: {}, other: 0 };
  const blocks = [...css.matchAll(/@theme[^{]*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).concat([...css.matchAll(/:root\s*\{([\s\S]*?)\}/g)].map((m) => m[1]));
  for (const b of blocks) for (const m of b.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const [, name, raw] = m, v = raw.trim();
    if (/^#[0-9a-f]{3,8}$/i.test(v)) t.colors[name.replace(/^--color-/, '')] = v.toLowerCase();
    else if (/^--font-/.test(name)) t.fonts[name.replace(/^--font-/, '')] = v;
    else if (/^--breakpoint-/.test(name)) t.breakpoints[name.replace(/^--breakpoint-/, '')] = v;
    else t.other++;
  }
  t.fontFaces = [...new Set([...css.matchAll(/@font-face\s*\{[^}]*font-family:\s*["']?([^;"']+)/g)].map((m) => m[1].trim()))];
  return t;
}

function frontendProfile(root) {
  const cands = [root, ...['frontend', 'web', 'client', 'app', 'ui', 'site', 'www'].map((d) => path.join(root, d)), ...ls(path.join(root, 'apps')).map((e) => path.join(root, 'apps', e.name)), ...ls(path.join(root, 'packages')).map((e) => path.join(root, 'packages', e.name))];
  let best = null;
  for (const dir of cands) {
    const pkg = safeJson(read(path.join(dir, 'package.json')));
    if (!pkg) continue;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const fw = FW.find(([d]) => deps[d]);
    if (fw && (!best || (best.dir === root && dir !== root))) best = { dir, pkg, deps, fw };
  }
  if (!best) return null;
  const { dir, pkg, deps, fw } = best, f = { dir: rel(root, dir), framework: fw[1], version: String(deps[fw[0]]).replace(/^[\^~]/, '') };
  const src = exists(path.join(dir, 'src')) ? path.join(dir, 'src') : dir;
  f.language = deps.typescript || exists(path.join(dir, 'tsconfig.json')) ? 'TypeScript' : 'JavaScript';
  f.packageManager = (pkg.packageManager || '').split('@')[0] || (exists(path.join(dir, 'pnpm-lock.yaml')) || exists(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm' : exists(path.join(dir, 'yarn.lock')) ? 'yarn' : exists(path.join(dir, 'bun.lockb')) ? 'bun' : 'npm');
  if (deps.react && fw[0] !== 'react') f.react = String(deps.react).replace(/^[\^~]/, '');
  // routes
  f.routes = [];
  if (fw[0] === 'next') {
    const appDir = [path.join(src, 'app'), path.join(dir, 'app')].find(exists), pagesDir = [path.join(src, 'pages'), path.join(dir, 'pages')].find(exists);
    if (appDir) { f.router = 'App Router'; f.routesDir = rel(root, appDir); f.routes = nextRoutes(appDir, root); }
    else if (pagesDir) { f.router = 'Pages Router'; f.routesDir = rel(root, pagesDir); f.routes = fileRoutes(pagesDir, root, /\.(tsx|jsx|ts|js)$/); }
  } else if (fw[0] === '@sveltejs/kit') { const d = path.join(dir, 'src/routes'); f.router = 'file routes'; f.routesDir = rel(root, d); f.routes = fileRoutes(d, root, /\+page\.svelte$/, /\/?\+page$/); }
  else if (fw[0] === 'nuxt' || fw[0] === 'astro') { const d = [path.join(src, 'pages'), path.join(dir, 'pages')].find(exists); if (d) { f.router = 'file routes'; f.routesDir = rel(root, d); f.routes = fileRoutes(d, root, /\.(vue|astro|mdx?)$/); } }
  else {
    f.router = deps['react-router-dom'] || deps['react-router'] ? 'react-router' : deps['@tanstack/react-router'] ? 'TanStack Router' : deps['vue-router'] ? 'vue-router' : 'none found';
    const seen = new Set();
    for (const file of walk(src, { depth: 6, max: 600, filter: (p) => /\.(tsx|jsx|ts|js|vue)$/.test(p) })) for (const m of read(file).matchAll(/(?:\bpath\s*[:=]\s*|<Route[^>]*\spath=)["'`{]*["'`](\/[^"'`]*)["'`]/g)) if (!seen.has(m[1])) { seen.add(m[1]); f.routes.push({ path: m[1], file: rel(root, file) }); }
  }
  // styling
  const cssFiles = walk(src, { depth: 4, max: 60, filter: (p) => /\.(css|scss)$/.test(p) && !/\.module\./.test(p) });
  const themeFile = cssFiles.find((c) => /@theme|@tailwind|@import\s+["']tailwindcss/.test(read(c))) || cssFiles.find((c) => /globals?\.|index\.|app\.|main\./.test(path.basename(c)));
  const tw = deps.tailwindcss ? String(deps.tailwindcss).replace(/^[\^~]/, '') : null;
  f.styling = { kind: tw ? 'Tailwind CSS' : deps['styled-components'] ? 'styled-components' : deps['@emotion/react'] ? 'Emotion' : walk(src, { depth: 5, max: 5, filter: (p) => /\.module\.(css|scss)$/.test(p) }).length ? 'CSS Modules' : deps.sass ? 'Sass' : 'plain CSS',
    version: tw || undefined, file: themeFile ? rel(root, themeFile) : undefined, config: ['tailwind.config.ts', 'tailwind.config.js', 'tailwind.config.mjs', 'tailwind.config.cjs'].map((c) => path.join(dir, c)).filter(exists).map((c) => rel(root, c))[0] };
  f.tokens = themeFile ? themeTokens(read(themeFile)) : { colors: {}, fonts: {}, breakpoints: {}, fontFaces: [] };
  if (f.styling.config && !Object.keys(f.tokens.colors).length) for (const m of read(path.join(root, f.styling.config)).matchAll(/["']?([\w-]+)["']?\s*:\s*["'](#[0-9a-f]{3,8})["']/gi)) f.tokens.colors[m[1]] = m[2].toLowerCase();
  f.uiLibs = UI_LIBS.filter((l) => deps[l]);
  // data layer
  f.data = deps.swr ? 'SWR' : deps['@tanstack/react-query'] ? 'TanStack Query' : deps['@apollo/client'] ? 'Apollo Client' : deps.urql ? 'urql' : deps['@trpc/client'] ? 'tRPC' : deps.axios ? 'axios' : 'fetch';
  const dataFile = ['lib/fetcher.ts', 'lib/fetcher.js', 'lib/api.ts', 'lib/api.js', 'api/client.ts', 'services/api.ts', 'utils/fetcher.ts', 'lib/axios.ts', 'lib/client.ts'].map((x) => path.join(src, x)).find(exists);
  if (dataFile) f.dataFile = rel(root, dataFile);
  // components
  const compDir = [path.join(src, 'components'), path.join(dir, 'components')].find(exists);
  if (compDir) {
    f.componentsDir = rel(root, compDir);
    f.groups = ls(compDir).filter((e) => e.isDirectory()).map((e) => e.name);
    f.componentFiles = walk(compDir, { depth: 6, max: 5000, filter: (p) => /\.(tsx|jsx|vue|svelte)$/.test(p) }).length;
    const atomName = ATOM_DIRS.find((a) => exists(path.join(compDir, a)));
    if (atomName) { f.atomsDir = rel(root, path.join(compDir, atomName)); f.atoms = ls(path.join(compDir, atomName)).map((e) => e.name.replace(/\.(tsx|jsx|vue|svelte|ts|js)$/, '')).filter((n) => n !== 'index'); }
    const sample = ls(compDir).find((e) => e.isDirectory() && !ATOM_DIRS.includes(e.name) && e.name !== 'icons');
    const probe = atomName ? path.join(compDir, atomName) : sample ? path.join(compDir, sample.name) : compDir;
    const first = ls(probe).find((e) => e.isDirectory());
    const anyComp = ls(probe).some((e) => e.isDirectory() || /\.(tsx|jsx|vue|svelte)$/.test(e.name));
    f.componentStyle = first && ls(path.join(probe, first.name)).some((e) => /^index\.(ts|tsx|js)$/.test(e.name)) ? 'one folder per component: Name/Name.tsx + index.ts' : first ? 'one folder per component' : anyComp ? 'one file per component' : 'no components yet: follow the layout the house rules prescribe';
    const iconDir = [path.join(compDir, 'icons'), path.join(src, 'icons'), path.join(compDir, 'Icons')].find(exists);
    if (iconDir) { const names = ls(iconDir).map((e) => e.name); f.icons = { dir: rel(root, iconDir), files: names.length, system: names.some((n) => /sprite|iconNames/i.test(n)) || names.some((n) => /sprite/i.test(read(path.join(iconDir, n)).slice(0, 4000))) ? 'SVG sprite (' + names.filter((n) => /\.(tsx|ts)$/.test(n)).slice(0, 4).join(', ') + ')' : 'one component per icon' }; }
  }
  const lib = ICON_LIBS.find((l) => deps[l]);
  if (lib) f.icons = { ...(f.icons || {}), library: lib };
  const pub = [path.join(dir, 'public'), path.join(dir, 'static')].find(exists);
  if (pub) f.publicDir = { dir: rel(root, pub), entries: ls(pub).map((e) => e.name + (e.isDirectory() ? '/' : '')).slice(0, 14) };
  f.scripts = pkg.scripts || {};
  const dev = String(f.scripts.dev || f.scripts.start || '');
  f.devUrl = 'http://localhost:' + ((/(?:-p|--port)[ =](\d+)/.exec(dev) || [])[1] || (fw[0] === 'next' || fw[0] === 'nuxt' || fw[0] === '@remix-run/react' ? 3000 : fw[0] === 'astro' ? 4321 : fw[0] === '@angular/core' ? 4200 : 5173));
  return f;
}

function backendProfile(root) {
  for (const d of ['backend', 'server', 'api', 'services/api', '.']) {
    const dir = path.join(root, d), py = read(path.join(dir, 'pyproject.toml')) + read(path.join(dir, 'requirements.txt'));
    const pkg = d === '.' ? null : safeJson(read(path.join(dir, 'package.json')));
    const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies } : {};
    const fw = /fastapi/i.test(py) ? 'FastAPI' : /django/i.test(py) ? 'Django' : /flask/i.test(py) ? 'Flask' : deps['@nestjs/core'] ? 'NestJS' : deps.express ? 'Express' : deps.fastify ? 'Fastify' : deps.hono ? 'Hono'
      : exists(path.join(dir, 'go.mod')) ? 'Go' : /rails/i.test(read(path.join(dir, 'Gemfile'))) ? 'Rails' : /laravel/i.test(read(path.join(dir, 'composer.json'))) ? 'Laravel' : null;
    if (!fw) continue;
    const b = { dir: rel(root, dir), framework: fw, language: py ? 'Python' : pkg ? 'Node' : fw };
    b.orm = /sqlalchemy/i.test(py) ? 'SQLAlchemy' : /sqlmodel/i.test(py) ? 'SQLModel' : /tortoise/i.test(py) ? 'Tortoise' : deps.prisma || deps['@prisma/client'] ? 'Prisma' : deps['drizzle-orm'] ? 'Drizzle' : deps.typeorm ? 'TypeORM' : undefined;
    b.database = /sqlite|aiosqlite/i.test(py + read(path.join(dir, '.env.example'))) || exists(path.join(dir, 'data')) && ls(path.join(dir, 'data')).some((e) => /\.(db|sqlite3?)$/.test(e.name)) ? 'SQLite' : /psycopg|asyncpg|postgres/i.test(py) || deps.pg ? 'PostgreSQL' : undefined;
    const vers = path.join(dir, 'alembic', 'versions');
    if (exists(vers)) b.migrations = { tool: 'Alembic', dir: rel(root, vers), count: ls(vers).filter((e) => e.name.endsWith('.py')).length };
    b.packageManager = exists(path.join(dir, 'uv.lock')) ? 'uv' : exists(path.join(dir, 'poetry.lock')) ? 'poetry' : py ? 'pip' : undefined;
    b.endpoints = []; b.routers = [];
    const files = walk(dir, { depth: 6, max: 1500, filter: (p) => (py ? /\.py$/ : /\.(ts|js|mjs)$/).test(p) && !/\/(tests?|migrations|alembic|scripts)\//.test(p) });
    let prefix = null;
    for (const file of files) {
      const text = read(file);
      if (py) {
        const pm = /include_router\(\s*\w+\s*,\s*prefix\s*=\s*([^,)\s]+)/.exec(text);
        if (pm && prefix === null) { const lit = /^["'](.*)["']$/.exec(pm[1]); if (lit) prefix = lit[1]; else { const attr = pm[1].split('.').pop(); for (const cf of files) { const m = new RegExp(attr + String.raw`\s*(?::\s*\w+)?\s*=\s*["']([^"']*)["']`).exec(read(cf)); if (m) { prefix = m[1]; break; } } } }
        const routers = new Map();
        for (const m of text.matchAll(/^(\w+)\s*=\s*APIRouter\(([^)]*)\)/gm)) { const p = /prefix\s*=\s*["']([^"']*)["']/.exec(m[2]); const hidden = /include_in_schema\s*=\s*False/.test(m[2]); routers.set(m[1], { prefix: p ? p[1] : '', hidden }); b.routers.push({ file: rel(root, file), prefix: p ? p[1] : '', hidden: hidden || undefined }); }
        for (const m of text.matchAll(/^@(\w+)\.(get|post|put|patch|delete)\(\s*["']([^"']*)["']/gm)) { const r = routers.get(m[1]) || { prefix: '' }; b.endpoints.push({ method: m[2].toUpperCase(), path: r.prefix + m[3], file: rel(root, file), line: text.slice(0, m.index).split('\n').length, hidden: r.hidden || undefined }); }
      } else for (const m of text.matchAll(/\b(?:router|app|api|route)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)) b.endpoints.push({ method: m[1].toUpperCase(), path: m[2], file: rel(root, file), line: text.slice(0, m.index).split('\n').length });
    }
    b.apiPrefix = prefix === null ? (b.endpoints.some((e) => e.path.startsWith('/api')) ? '' : '/api') : prefix;
    for (const sub of ['models', 'schemas', 'services']) { const cand = walk(dir, { depth: 3, max: 2000, filter: (p) => p.includes(`/${sub}/`) && /\.(py|ts|js)$/.test(p) && !/__init__/.test(p) }); if (cand.length) b[sub] = { dir: rel(root, path.dirname(cand[0])), files: cand.length }; }
    b.devUrl = 'http://localhost:' + ((/--port[ =](\d+)/.exec(read(path.join(dir, 'run.sh')) + read(path.join(root, 'run.sh'))) || [])[1] || (py ? 8000 : 3001));
    return b;
  }
  return null;
}

export function profile(root) {
  const p = { root, name: path.basename(root), rules: [], checks: [] };
  for (const f of ['AGENTS.md', 'CLAUDE.md', '.cursorrules', '.github/copilot-instructions.md', 'CONTRIBUTING.md', 'docs/REUSE_CHECKLIST.md', 'docs/DOMAIN_NOTES.md', 'docs/CONVENTIONS.md', 'docs/ARCHITECTURE.md', 'docs/STYLEGUIDE.md', 'frontend/AGENTS.md', 'frontend/CLAUDE.md']) {
    const abs = path.join(root, f);
    if (exists(abs)) { const t = read(abs); p.rules.push({ file: f, bytes: t.length, imports: /@AGENTS\.md/.test(t) && f !== 'AGENTS.md' ? 'AGENTS.md' : undefined }); }
  }
  p.frontend = frontendProfile(root); p.backend = backendProfile(root);
  const agents = read(path.join(root, 'AGENTS.md')) + read(path.join(root, 'CLAUDE.md'));
  if (exists(path.join(root, 'grader')) && p.backend && p.frontend && /1:1\s+\*{0,2}clone|reference app/i.test(agents)) p.template = 'rl-environment';
  p.strict = { noRawFetch: /never\s+a\s+raw\s+`?fetch/i.test(agents), a11y: /accessibility|a11y/i.test(agents), noReproductionWords: /reveal that the app is a\s+reproduction/i.test(agents), tiers: /Tier 1/.test(agents) && /Tier 3/.test(agents), reuseFirst: /reuse-first/i.test(agents), keyboards: exists(path.join(root, 'keyboards.json')), apiMirror: /network mirroring/i.test(agents) };
  const rootPkg = safeJson(read(path.join(root, 'package.json'))) || {};
  for (const [k, v] of Object.entries({ ...(p.frontend ? p.frontend.scripts : {}), ...(rootPkg.scripts || {}) })) if (/^(lint|type-?check|test|verify|check|format)/.test(k)) p.checks.push(`${k}: ${String(v).slice(0, 70)}`);
  if (exists(path.join(root, 'scripts/verify.sh'))) p.checks.unshift('./scripts/verify.sh --changed  (after each change set)');
  p.usable = !!(p.frontend || p.backend);
  return p;
}

export function stackLine(p) {
  const f = p.frontend, b = p.backend, parts = [];
  if (f) parts.push(`${f.framework}${f.router && f.router !== 'none found' ? ' ' + f.router : ''} · ${f.language} · ${f.styling.kind}${f.styling.version ? ' ' + f.styling.version.split('.')[0] : ''} · ${f.data}`);
  if (b) parts.push(`${b.framework}${b.orm ? ' + ' + b.orm : ''}${b.migrations ? ' + ' + b.migrations.tool : ''}${b.database ? ' + ' + b.database : ''}`);
  return parts.join('  |  ');
}

export function formatProfile(p) {
  const L = [`target     ${p.root}${p.template === 'rl-environment' ? '   (reference-clone RL environment)' : ''}`];
  if (p.rules.length) L.push(`rules      ${p.rules.map((r) => `${r.file}${r.imports ? ' → ' + r.imports : ` (${Math.round(r.bytes / 1024)} KB)`}`).join(' · ')}`, '           READ THESE FIRST. They override anything a clone kit or this tool suggests.');
  const f = p.frontend, b = p.backend;
  if (f) {
    L.push(`frontend   ${f.dir}/ · ${f.framework} ${f.version}${f.router ? ' ' + f.router : ''}${f.react ? ' · React ' + f.react : ''} · ${f.language} · ${f.packageManager}`);
    L.push(`styling    ${f.styling.kind}${f.styling.version ? ' ' + f.styling.version : ''}${f.styling.file ? ` · tokens in ${f.styling.file}: ${Object.keys(f.tokens.colors).length} colours` : ''}${f.tokens.fontFaces && f.tokens.fontFaces.length ? ` · fonts: ${f.tokens.fontFaces.join(', ')}` : ''}${f.uiLibs.length ? ' · ' + f.uiLibs.join(', ') : ''}`);
    L.push(`data       ${f.data}${f.dataFile ? ` through ${f.dataFile}` : ''}`);
    if (f.routes.length) L.push(`routes     ${f.routes.length} in ${f.routesDir || f.dir}: ${f.routes.map((r) => r.path).sort().slice(0, 28).join('  ')}${f.routes.length > 28 ? '  …' : ''}`);
    if (f.componentsDir) L.push(`components ${f.componentFiles} files in ${f.componentsDir}/ (${f.componentStyle}) · groups: ${f.groups.slice(0, 20).join(', ')}`);
    if (f.atoms) L.push(`shared     ${f.atomsDir}/: ${f.atoms.join(', ') || '(empty: no shared atoms yet)'}`);
    if (f.icons) L.push(`icons      ${f.icons.dir ? f.icons.dir + '/ · ' + f.icons.system : ''}${f.icons.library ? ' ' + f.icons.library : ''}`);
    if (f.publicDir) L.push(`assets     ${f.publicDir.dir}/: ${f.publicDir.entries.join(' ')}`);
  }
  if (b) {
    const vis = b.endpoints.filter((e) => !e.hidden);
    L.push(`backend    ${b.dir}/ · ${b.framework}${b.orm ? ' · ' + b.orm : ''}${b.migrations ? ` · ${b.migrations.tool} (${b.migrations.count} migrations)` : ''}${b.database ? ' · ' + b.database : ''}${b.packageManager ? ' · ' + b.packageManager : ''}`);
    L.push(`api        ${vis.length} endpoints, served under "${b.apiPrefix}" · router prefixes: ${[...new Set(b.routers.filter((r) => !r.hidden && r.prefix).map((r) => r.prefix))].slice(0, 10).join('  ') || '(none)'}`);
    if (b.models || b.schemas) L.push(`data model ${['models', 'schemas', 'services'].filter((k) => b[k]).map((k) => `${b[k].dir}/ (${b[k].files})`).join(' · ')}`);
  }
  if (p.checks.length) L.push(`checks     ${p.checks.slice(0, 5).join(' · ')}`);
  const dev = [f && `frontend ${f.devUrl}`, b && `backend ${b.devUrl}`].filter(Boolean).join(' · ');
  if (dev) L.push(`dev        ${dev}`);
  const s = p.strict, rules = [s.apiMirror && 'API mirrors captured traffic 1:1', s.noRawFetch && 'no raw fetch in components', s.a11y && 'a11y tree is part of fidelity', s.reuseFirst && 'reuse before creating files', s.noReproductionWords && 'no user-visible "clone/mock/captured" wording', s.keyboards && 'shortcuts recorded in keyboards.json', s.tiers && 'browser passes only at the gate (validation tiers)'].filter(Boolean);
  if (rules.length) L.push(`house      ${rules.join(' · ')}`);
  if (!p.usable) L.push('           No frontend or backend framework found here; nothing to pour a clone into.');
  return L.join('\n');
}

// ---- kit → codebase port plan ---------------------------------------------------------------------------------
const pascal = (s) => String(s).replace(/^\d+-/, '').replace(/^(section|block|fixed|div|region|main|article)-/, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('').replace(/^\d+/, '') || 'Section';
const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const tpl = (p) => p.replace(/\/+$/, '').replace(/:\w+|\{[^}]+\}|\[[^\]]+\]/g, '{}').toLowerCase() || '/';
const FEATURES = [
  [/role="tablist"|role="tab"/, /tab/i, 'tabs'], [/<dialog|role="(alert)?dialog"|aria-modal/, /dialog|modal|drawer|sheet/i, 'dialog/drawer'], [/type="checkbox"|role="checkbox"/, /checkbox|check/i, 'checkbox'],
  [/type="radio"|role="radio"/, /radio/i, 'radio'], [/<select|role="(combobox|listbox)"/, /select|dropdown|combobox|listbox/i, 'select'], [/role="tooltip"|aria-describedby/, /tooltip/i, 'tooltip'],
  [/aria-roledescription="carousel"|carousel|swiper/i, /carousel|slider/i, 'carousel'], [/pagination|aria-label="[^"]*page/i, /paginat/i, 'pagination'], [/aria-expanded/, /accordion|collapse|disclosure|expand/i, 'accordion/disclosure'],
  [/<input(?![^>]*type="(checkbox|radio|hidden|submit|button)")|<textarea/, /^(text|input)|textarea|searchfield/i, 'text field'], [/role="switch"/, /switch|toggle/i, 'switch'], [/role="progressbar"|<progress/, /progress|bar\b/i, 'progress'],
  [/<table|role="table"/, /table|grid/i, 'table'], [/skeleton|aria-busy/i, /skeleton|spinner|loader/i, 'loading state'], [/<a [^>]*target="_blank"/, /external/i, 'external link'], [/<h[1-3]/, /sectionheader|heading|title/i, 'section header'],
];

export function mapKit(kitDir, p) {
  const j = (f, d) => safeJson(read(path.join(kitDir, f)), d);
  const kit = j('kit.json', null);
  if (!kit) throw new Error(`Not a clone kit (no kit.json): ${kitDir}`);
  const api = j('api/index.json', { endpoints: [], calls: [] }), tokens = j('design/tokens.json', null), icons = j('design/icons/icons.json', []), assets = j('structure/assets.json', []), tech = j('structure/tech.json', { tech: [] });
  const f = p.frontend, b = p.backend, u = new URL(kit.url), L = [], sum = {};
  L.push(`# Port plan: ${kit.title || u.pathname} → ${p.name}`, '',
    `Write this in **${p.name}'s own stack and conventions**: ${stackLine(p) || 'see the codebase'}.`,
    `The source site was built with ${tech.tech.filter((t) => /framework|css|ui/.test(t.cat)).map((t) => t.name).join(', ') || 'an unknown stack'}; that is irrelevant here. Take *what it looks like and does* from the kit, and *how to write it* from this codebase.`, '');
  if (p.rules.length) L.push(`**House rules win.** Read ${p.rules.map((r) => '`' + r.file + '`').join(', ')} before writing anything; where they disagree with this plan or the kit, follow them.`, '');

  // 1. page → route
  if (f) {
    const want = tpl(u.pathname), hit = f.routes.find((r) => tpl(r.path) === want) || f.routes.find((r) => { const a = r.path.split('/'), c = u.pathname.replace(/\/$/, '').split('/'); return a.length === c.length && a.every((s, i) => s === c[i] || /^\[.*\]$/.test(s)); });
    L.push('## 1. Where the page goes', '', `- Source path: \`${u.pathname}${u.search}\``);
    if (hit) { L.push(`- Route **already exists**: \`${hit.file}\` (\`${hit.path}\`). Extend or correct it; do not create a parallel page.`); sum.route = `exists: ${hit.file}`; }
    else {
      const segs = u.pathname.split('/').filter(Boolean).map((s) => (/^\d+$|^[0-9a-f-]{16,}$/i.test(s) ? '[id]' : s));
      const file = f.framework === 'Next.js' && f.router === 'App Router' ? `${f.routesDir}/${segs.join('/')}${segs.length ? '/' : ''}page.tsx` : f.routesDir ? `${f.routesDir}/${segs.join('/') || 'index'}` : null;
      L.push(file ? `- No route for this path yet. By this codebase's routing (${f.framework} ${f.router}) it belongs at \`${file}\`.` : `- No file-based routing detected (${f.router}); register the route the way the existing ones are registered.`);
      const near = f.routes.filter((r) => r.path.split('/')[1] === (segs[0] || '')).slice(0, 4);
      if (near.length) L.push(`- Neighbouring routes to model it on: ${near.map((r) => '`' + r.file + '`').join(', ')}`);
      sum.route = file ? `new: ${file}` : 'new';
    }
    L.push('');

    // 2. sections → components
    const group = f.groups && (f.groups.find((g) => !ATOM_DIRS.includes(g) && g !== 'icons' && squash(g) === squash(u.pathname.split('/')[1] || 'home')) || f.groups.find((g) => !ATOM_DIRS.includes(g) && squash(u.pathname).includes(squash(g)) && g.length > 3));
    L.push('## 2. Sections → components', '', `Component layout here: ${f.componentStyle || 'see existing components'} under \`${f.componentsDir || f.dir}\`${group ? `; this page's area already has a group: \`${f.componentsDir}/${group}/\`` : ''}.`,
      'Check the existing component first (the reuse candidates below are the shared atoms whose job matches what the section contains). Extend an atom with a prop before writing a new one.', '',
      '| kit section | size | suggested component | reuse candidates |', '|---|---|---|---|');
    let reuse = 0;
    for (const s of kit.sections || []) {
      const frag = read(path.join(kitDir, 'sections', s.name, 'fragment.html'));
      const cands = [], seen = new Set();
      for (const [re, atomRe, label] of FEATURES) if (re.test(frag)) { const a = (f.atoms || []).filter((x) => atomRe.test(x)); for (const x of a) if (!seen.has(x)) { seen.add(x); cands.push(x); } if (!a.length && f.atoms) cands.push(`(${label}: none yet)`); }
      const named = cands.filter((c) => !c.startsWith('('));
      reuse += named.length;
      const shell = /^(header|nav|footer)/.test(s.name.replace(/^\d+-/, '')) || s.kind === 'fixed';
      L.push(`| \`sections/${s.name}/\` | ${s.box[2]}×${s.box[3]} | ${shell && f.groups && f.groups.includes('layout') ? `existing shell in \`${f.componentsDir}/layout/\` (verify, do not duplicate)` : '`' + pascal(s.name) + '`'} | ${[...named, ...cands.filter((c) => c.startsWith('(')).slice(0, 2)].slice(0, 7).join(', ') || '-'} |`);
    }
    sum.sections = (kit.sections || []).length; sum.reuse = reuse;
    L.push('', 'For each section the kit has `screenshot.png`, `fragment.html` (markup + exact text), `outline.txt` (boxes), ' + (f.styling.kind === 'Tailwind CSS' ? '`tailwind.txt` (the same styles already written as utility classes with exact pixel values)' : '`styles.css` (only the rules that apply)') + '. `structure/patterns.json` lists repeated items as data arrays: render those from API data, never hard-code them.', '');

    // 3. styling
    if (tokens) {
      const byHex = new Map(Object.entries(f.tokens.colors).map(([n, h]) => [h.length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h, n]));
      const kc = [...new Map([...tokens.colors.text, ...tokens.colors.background, ...tokens.colors.border].filter((c) => /^#/.test(c.value)).map((c) => [c.value.slice(0, 7), c])).values()];
      const known = kc.filter((c) => byHex.has(c.value.slice(0, 7))), unknown = kc.filter((c) => !byHex.has(c.value.slice(0, 7)));
      L.push('## 3. Styling', '', `System: ${f.styling.kind}${f.styling.version ? ' ' + f.styling.version : ''}${f.styling.file ? `, theme tokens in \`${f.styling.file}\`` : ''}.`);
      if (known.length) L.push(`- Colours that are already theme tokens (use the token, not the hex): ${known.slice(0, 24).map((c) => `\`${c.value}\`→\`${byHex.get(c.value.slice(0, 7))}\``).join(', ')}`);
      if (unknown.length) L.push(`- Colours on this page with no token yet: ${unknown.slice(0, 20).map((c) => '`' + c.value + '`').join(', ')}. Add a token only if the codebase's rules say to; otherwise use the exact value.`);
      const kf = tokens.fonts.map((x) => x.value.split(',')[0].replace(/["']/g, '').trim()), have = (f.tokens.fontFaces || []).map((x) => x.toLowerCase());
      const missF = [...new Set(kf)].filter((x) => !have.includes(x.toLowerCase()) && !/^(arial|helvetica|georgia|times|system-ui|sans-serif|serif|monospace|-apple-system|segoe ui|roboto)$/i.test(x));
      L.push(`- Fonts on the page: ${[...new Set(kf)].join(', ')}.${missF.length ? ` **Not set up here yet:** ${missF.join(', ')} (font files are in \`mirror/assets/fonts/\`${f.publicDir ? `; they go under \`${f.publicDir.dir}/fonts/\`` : ''}).` : ' All already available in this codebase.'}`);
      L.push('- Exact sizes, spacing, radii and shadows: `design/tokens.md`.', '');
      sum.newColors = unknown.length; sum.fontsMissing = missF.length;
    }

    // 4. icons + assets
    const imgs = assets.filter((a) => a.status === 'ok' && a.kind === 'img');
    L.push('## 4. Icons and assets', '', `- ${icons.length} distinct inline SVG icons were extracted to \`design/icons/\` (\`icons.json\` has label, size, colour, usage count).${f.icons ? ` This codebase keeps icons in \`${f.icons.dir || f.icons.library}\`${f.icons.system ? ` as ${f.icons.system}` : ''}: add missing ones there, never inline an \`<svg>\` in a component.` : ''}`,
      `- ${imgs.length} images saved in \`mirror/assets/img/\`${f.publicDir ? `; static files here live in \`${f.publicDir.dir}/\` (${f.publicDir.entries.slice(0, 6).join(' ')})` : ''}. Copy only the ones this page uses.`, '');
    sum.icons = icons.length;
  }

  // 5. API parity
  L.push('## 5. API: recorded calls → backend routes', '');
  if (!api.endpoints.length) L.push('No API calls are in this kit. If the page loads data, re-capture with `pilot clone --reload` (or `pilot record start` and click through the flow) before writing any endpoint: work from captures, never from guesses.', '');
  else if (!b) L.push(`${api.endpoints.length} endpoints were recorded (\`api/API.md\`) but no backend was found in this codebase. The frontend's data layer (${f ? f.data : 'unknown'}) should call them at the same paths.`, '');
  else {
    const idx = new Map();
    for (const e of b.endpoints) idx.set(e.method + ' ' + tpl(b.apiPrefix + e.path), e);
    const rows = api.endpoints.map((e) => { const pa = e.path.startsWith(b.apiPrefix + '/') ? e.path : b.apiPrefix + e.path; return { e, target: pa.replace(/:\w+/g, '{id}'), hit: idx.get(e.method + ' ' + tpl(pa)) || idx.get(e.method + ' ' + tpl(e.path)) }; });
    const done = rows.filter((r) => r.hit), todo = rows.filter((r) => !r.hit);
    L.push(`Backend: ${b.framework} in \`${b.dir}/\`, routes served under \`${b.apiPrefix || '/'}\`. ${p.strict.apiMirror ? 'House rule: reproduce path, request body and response structure exactly; the only deviation is the prefix.' : 'Keep the recorded paths and shapes so the frontend code and the recorded data line up.'}`, '',
      `**${done.length} of ${rows.length} recorded endpoints already exist; ${todo.length} are missing.**`, '', '| recorded call | route in this codebase | status |', '|---|---|---|');
    for (const r of rows.slice(0, 80)) {
      let where = '';
      if (!r.hit) { const segs = tpl(r.target).split('/').slice(0, 5).join('/'); const sib = b.endpoints.filter((x) => !x.hidden).map((x) => ({ x, n: common(tpl(b.apiPrefix + x.path), tpl(r.target)) })).sort((a, c) => c.n - a.n)[0]; const own = b.apiPrefix.split('/').filter(Boolean).length + 1; where = sib && sib.n - own >= 1 ? `add next to \`${sib.x.file}\`` : `new router file in \`${path.dirname(b.endpoints[0] ? b.endpoints[0].file : b.dir + '/x')}/\``; }
      L.push(`| ${r.e.method} ${r.e.path}${r.e.op ? ` (${r.e.op})` : ''} | \`${r.e.method} ${r.target}\` | ${r.hit ? `exists: \`${r.hit.file}:${r.hit.line}\`` : `**missing**: ${where}; shape in \`${r.e.sample}\``} |`);
    }
    L.push('', `Order of work for a missing endpoint${b.framework === 'FastAPI' ? ': Pydantic response/request schema from the recorded shape → SQLAlchemy model/columns (reuse a table before adding one) → migration → seed rows → router' : ': schema from the recorded shape → storage → route'}. Then check it mechanically: \`pilot contract ${rel(p.root, kitDir)}\`.`, '');
    sum.apiDone = done.length; sum.apiMissing = todo.length;
  }

  // 6. behaviour
  const inter = j('structure/interactions.json', []), gl = j('structure/global-listeners.json', []);
  L.push('## 6. Behaviour', '', `- ${inter.length} interactive elements with roles, names and state styles: \`structure/interactions.json\`; hover/focus/active rules: \`design/states.css\`.`,
    '- The accessibility tree of the original is in `structure/a11y.txt`. Match roles, names and states, not just pixels' + (p.strict.a11y ? ' (a house rule here).' : '.'));
  const keys = gl.filter((g) => /^key/.test(g.type));
  if (keys.length) L.push(`- ${keys.length} page-level keyboard listeners were found (\`structure/global-listeners.json\`).${p.strict.keyboards ? ' Product shortcuts must be recorded in `keyboards.json` in the same change that implements them.' : ''}`);
  L.push('- Menus, tabs, dialogs and other states that are not visible in the capture: `pilot explore ' + rel(p.root, kitDir) + '` on the original (a write guard stops anything from changing data).', '');

  // 7. verify + privacy
  const url = f ? f.devUrl + u.pathname : 'http://localhost:3000' + u.pathname;
  L.push('## 7. Checking the result', '', '```bash', `pilot verify ${rel(p.root, kitDir)} ${url}      # pixels + per-element style deltas + accessibility tree`, ...(b && api.endpoints.length ? [`pilot contract ${rel(p.root, kitDir)} ${f ? f.devUrl : b.devUrl}   # every recorded GET vs this backend: shape differences, missing routes`] : []), '```',
    p.strict.tiers ? 'This codebase has validation tiers: run the fast per-change check after each change set, and these browser/API passes when a feature is finished or when asked, not after every edit.' : 'Fix what the reports list, in the order they list it, and re-run until they pass.', '',
    '## 8. Captured data is private', '', 'The kit was recorded from a signed-in session: names, ids, addresses and account details in `mirror/`, `api/calls/`, `structure/` and the screenshots are real.',
    '- Never copy captured personal data into seeds, fixtures, examples, tests or docs. Keep the *shape*, invent the *values* the way this codebase already does.',
    `- \`pilot scrub ${rel(p.root, kitDir)} --find\` lists the personal strings in the kit and prepares a replacement map.`, p.strict.noReproductionWords ? '- Nothing user-visible or in the API schema may say the app is a copy (no "clone", "mock", "captured", "reference"). Kit file names and comments stay out of the code.' : '', '');
  fs.writeFileSync(path.join(kitDir, 'PORT.md'), L.filter((l) => l !== undefined).join('\n'));
  return { file: path.join(kitDir, 'PORT.md'), sum };
}
function common(a, b) { const x = a.split('/'), y = b.split('/'); let n = 0; while (n < x.length && n < y.length && x[n] === y[n]) n++; return n; }

// ---- live API parity ------------------------------------------------------------------------------------------
export function diffShape(want, got, at = '', out = [], depth = 0) {
  const ty = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  if (out.length > 60 || depth > 8) return out;
  const a = ty(want), b = ty(got);
  if (a !== b) { if (a === 'null' || b === 'null') out.push({ k: 'null', at, msg: `${at || '(root)'}: ${b} → ${a}` }); else out.push({ k: 'type', at, msg: `${at || '(root)'}: ${b} → ${a}` }); return out; }
  if (a === 'array') { if (want.length && got.length) diffShape(want[0], got[0], at + '[]', out, depth + 1); else if (want.length && !got.length) out.push({ k: 'empty', at, msg: `${at || '(root)'}: empty, the original has ${want.length} items` }); }
  else if (a === 'object') {
    for (const k of Object.keys(want)) { const p = at ? at + '.' + k : k; if (!(k in got)) out.push({ k: 'missing', at: p, msg: p }); else diffShape(want[k], got[k], p, out, depth + 1); }
    for (const k of Object.keys(got)) if (!(k in want)) out.push({ k: 'extra', at: at ? at + '.' + k : k, msg: at ? at + '.' + k : k });
  }
  return out;
}

async function contract(ctx) {
  if (!ctx.args[0]) throw new Error('Usage: pilot contract KIT [BASE_URL] [--prefix /api]');
  const kitDir = path.resolve(ctx.cwd, ctx.args[0]), api = safeJson(read(path.join(kitDir, 'api', 'index.json')));
  if (!api || !api.calls.length) throw new Error('This kit has no recorded API calls. Capture them with `pilot clone --reload` or `pilot record start`.');
  const r = resolveProject(ctx.cwd), p = r ? r.profile : null;
  const base = String(ctx.args[1] || (p && p.frontend && p.frontend.devUrl) || (p && p.backend && p.backend.devUrl) || 'http://localhost:3000').replace(/\/$/, '');
  const prefix = ctx.flags.prefix !== undefined && ctx.flags.prefix !== true ? String(ctx.flags.prefix) : p && p.backend ? p.backend.apiPrefix : '/api';
  const get = async (url) => { const res = await timeout(fetch(url, { headers: { accept: 'application/json' } }), 12000, 'request'); const text = await res.text(); return { status: res.status, json: safeJson(text), text }; };
  try { await timeout(fetch(base, { method: 'HEAD' }), 4000, 'probe'); } catch (e) { throw new Error(`Nothing answers at ${base}. Start the app's dev server (or pass the base URL) and run this again.`); }
  let openapi = null;
  for (const u of [base + prefix + '/openapi.json', base + '/openapi.json']) { try { const x = await get(u); if (x.json && x.json.paths) { openapi = x.json; break; } } catch {} }
  const seen = new Set(), rows = [];
  for (const c of api.calls) {
    const u = new URL(c.url), key = c.method + ' ' + u.pathname + u.search + (c.op || '');
    if (seen.has(key)) continue;
    seen.add(key);
    const pa = prefix && !u.pathname.startsWith(prefix + '/') ? prefix + u.pathname : u.pathname;
    const row = { call: `${c.method} ${u.pathname}${u.search.slice(0, 60)}${c.op ? ` (${c.op})` : ''}`, target: pa, file: c.file };
    if (c.method === 'GET' && rows.filter((x) => x.fetched).length < 120) {
      row.fetched = true;
      try {
        const got = await get(base + pa + u.search), rec = safeJson(read(path.join(kitDir, c.file)), {});
        const want = rec.response ? rec.response.body : undefined;
        row.status = got.status;
        if (got.status === 404 || got.status === 405) row.res = 'MISSING';
        else if (got.status >= 400) { row.res = 'ERROR'; row.note = `HTTP ${got.status} (original: ${c.status})`; }
        else if (want !== undefined && typeof want === 'object' && got.json !== null) { row.diff = diffShape(want, got.json); const hard = row.diff.filter((d) => d.k === 'type' || d.k === 'empty'); row.res = !row.diff.length ? 'MATCH' : hard.length ? 'DIFF' : row.diff.some((d) => d.k === 'missing') ? 'SUBSET' : 'MATCH+'; }
        else row.res = got.json === null && want && typeof want === 'object' ? 'DIFF' : 'MATCH';
        if (row.res === 'DIFF' && !row.diff) row.note = 'the original returns JSON; this returns something else';
      } catch (e) { row.res = 'ERROR'; row.note = String(e.message).slice(0, 60); }
    } else {
      const t = tpl(pa), paths = openapi ? Object.keys(openapi.paths) : [];
      const hit = paths.find((x) => tpl(x) === t || tpl(prefix + x) === t);
      row.res = !openapi ? 'UNCHECKED' : hit && openapi.paths[hit][c.method.toLowerCase()] ? 'DECLARED' : 'MISSING';
      row.note = !openapi ? 'writes are never replayed; no OpenAPI document found to look it up in' : row.res === 'DECLARED' ? 'present in the OpenAPI document (writes are never replayed)' : 'not in the OpenAPI document';
    }
    rows.push(row);
  }
  const n = (k) => rows.filter((r) => r.res === k).length, L = [`contract  ${base}${prefix} vs ${rows.length} recorded calls from ${path.basename(kitDir)}`];
  const order = ['MISSING', 'ERROR', 'DIFF', 'SUBSET', 'MATCH+', 'MATCH', 'DECLARED', 'UNCHECKED'];
  for (const r of rows.sort((a, b) => order.indexOf(a.res) - order.indexOf(b.res)).slice(0, 70)) {
    let d = r.note || '';
    if (r.diff && r.diff.length) {
      const g = (k) => r.diff.filter((x) => x.k === k).map((x) => x.msg);
      d = [g('type').length && `wrong type (yours → original): ${g('type').slice(0, 5).join('; ')}`, g('empty').length && g('empty').slice(0, 2).join('; '), g('null').length && `null vs value: ${g('null').slice(0, 4).join('; ')}`,
        g('missing').length && `fields the original has, yours does not: ${g('missing').slice(0, 8).join(', ')}${g('missing').length > 8 ? ` +${g('missing').length - 8}` : ''}`, g('extra').length && `extra: ${g('extra').slice(0, 5).join(', ')}`].filter(Boolean).join(' · ');
    }
    L.push(`${r.res.padEnd(9)} ${r.call.slice(0, 80)}${d ? '\n          ' + d : ''}`);
  }
  L.push('', `result    ${n('MATCH') + n('MATCH+')} match · ${n('SUBSET')} return a subset of the original's fields · ${n('DIFF')} differ in type/emptiness · ${n('MISSING')} missing · ${n('ERROR')} errors · ${n('DECLARED') + n('UNCHECKED')} writes not replayed`,
    '          SUBSET is fine when the UI never reads the dropped fields; DIFF and MISSING are real gaps. Recorded bodies: ' + path.join(kitDir, 'api', 'calls') + '/');
  fs.writeFileSync(path.join(kitDir, 'contract.json'), JSON.stringify({ base, prefix, at: new Date().toISOString(), rows }, null, 1));
  return L.join('\n');
}

// ---- personal data ---------------------------------------------------------------------------------------------
const PII = [['email', /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g], ['phone', /\+\d[\d\s-]{8,16}\d\b/g], ['phone', /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g], ['ssn', /\b\d{3}-\d{2}-\d{4}\b/g], ['long id', /\b[A-Z]{0,3}\d{9,}\b/g],
  ['street address', /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place|Pkwy|Hwy)\b\.?/g], ['token', /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}\b/g], ['date of birth', /\b(?:dob|birth\w*)["']?\s*[:=]\s*["']?(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/gi]];
const TEXT_EXT = /\.(html?|css|json|md|txt|js|mjs|svg|xml|csv)$/i;

// Requests that answer "who is signed in", and the fields of the answer that identify that person.
const WHOAMI = /(logged.?in|current.?user|who.?am.?i|\/me(\/|$)|\/self(\/|$)|profile|account|session|user.?(details|info|data))/i;
const WHO_KEY = /^(first_?name|last_?name|full_?name|display_?name|name|user_?name|email|e_?mail|phone|phone_?number|mobile|mobile_?number|contact_?number|dob|date_?of_?birth|address|id|user_?id|account_?id|customer_?id|patient_?id|member_?id)$/i;
/**
 * The signed-in person's own details, read from the recorded "who am I" answers of a kit: value → { key, from }.
 * These are exact strings, so they can be found everywhere in a capture without guessing by pattern.
 */
export function accountValues(kitDir) {
  const out = new Map(), dir = path.join(kitDir, 'api', 'calls');
  let names = []; try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).slice(0, 400); } catch { return out; }
  for (const f of names) {
    if (!WHOAMI.test(f.replace(/\.json$/, '').replace(/-/g, '/'))) continue;   // 002-GET-api-me.json is GET /api/me
    const call = safeJson(read(path.join(dir, f)));
    if (!call || !call.request || !call.response || !/^GET$/i.test(call.request.method || 'GET')) continue;
    let p = ''; try { p = new URL(call.request.url).pathname; } catch { continue; }
    if (!WHOAMI.test(p)) continue;
    let body = call.response.body; if (typeof body === 'string') body = safeJson(body);
    (function walkBody(o, d) {
      if (!o || typeof o !== 'object' || d > 3) return;
      for (const [k, v] of Object.entries(Array.isArray(o) ? {} : o)) {
        if (v && typeof v === 'object') { walkBody(v, d + 1); continue; }
        if (!WHO_KEY.test(k) || (typeof v !== 'string' && typeof v !== 'number')) continue;
        const s = String(v).trim();
        if (/id$/i.test(k) ? !/^\w{5,40}$/.test(s) : s.length < 3 || s.length > 80) continue;
        if (!out.has(s)) out.set(s, { key: k, from: `${call.request.method || 'GET'} ${p}` });
      }
    })(body, 0);
  }
  return out;
}
/** A long number that is far more likely a constant or a timestamp than somebody's id. */
function looksLikeConstant(v) {
  if (!/^\d{9,16}$/.test(v)) return false;
  const b = BigInt(v), pow2 = (x) => x > 0n && (x & (x - 1n)) === 0n;
  if (pow2(b) || pow2(b + 1n) || pow2(b - 1n)) return true;                 // 2^n and the masks next to it
  if (b < (1n << 33n) && (b & 0xFFFn) === 0n) return true;                  // bit flags
  if (/^(\d)\1+$/.test(v) || /^(\d{2,4})\1+$/.test(v)) return true;         // 1111111111, 285714285714
  const n = Number(v);
  return (v.length === 10 && n >= 1e9 && n < 2.2e9) || (v.length === 13 && n >= 1e12 && n < 2.2e12);   // Unix time in s / ms
}
const KIND_RANK = { account: 0, email: 1, phone: 2, token: 3, ssn: 4, 'date of birth': 5, 'street address': 6, 'long id': 7 };

async function scrub(ctx) {
  if (!ctx.args[0]) throw new Error('Usage: pilot scrub KIT|SITE --find   |   pilot scrub KIT|SITE --map FILE.json     (a site capture is scrubbed as a whole: every route)');
  const kitDir = path.resolve(ctx.cwd, ctx.args[0]);
  if (!exists(path.join(kitDir, 'kit.json'))) throw new Error(`Not a clone kit: ${kitDir}`);
  const files = walk(kitDir, { depth: 8, max: 20000, filter: (f) => TEXT_EXT.test(f) && !/\/(serve\.mjs|scrub-map\.json|scrubbed\.json|code\/scripts\/|code\/sources\/|mirror\/assets\/css\/)/.test(f.replace(kitDir, '')) });
  const mapFile = ctx.flags.map && ctx.flags.map !== true ? path.resolve(ctx.cwd, ctx.flags.map) : path.join(kitDir, 'scrub-map.json');
  if (!ctx.flags.map || ctx.flags.find) {
    const found = new Map(), where = (f) => { const r = rel(kitDir, f).split('/'); return r[0] === 'routes' && r.length > 2 ? r[2] : r[0]; };
    // the signed-in person's own details are known exactly: the recorded "who am I" answers name them
    const kits = exists(path.join(kitDir, 'site.json')) ? (safeJson(read(path.join(kitDir, 'site.json'))) || { routes: [] }).routes.map((r) => path.join(kitDir, r.kit)) : [kitDir];
    const mine = new Map(); for (const k of kits) for (const [v, info] of accountValues(k)) if (!mine.has(v)) mine.set(v, info);
    const exact = new Map();
    for (const f of files) { const t = read(f), script = /\.(m?js|css)$/i.test(f);
      for (const [v, info] of mine) { const c = t.split(v).length - 1; if (c) { const e = exact.get(v) || { kind: 'account', n: 0, files: new Set(), text: 0, why: `${info.key} in ${info.from}` }; e.n += c; e.text += c; e.files.add(where(f)); exact.set(v, e); } }
      for (const [kind, re] of PII) { re.lastIndex = 0; let m; while ((m = re.exec(t))) { const v = (m[1] || m[0]).trim().replace(/[.,;:]+$/, ''); if (v.length < 6 || /^(0+|1234567890?)$/.test(v.replace(/\D/g, '')) || /example\.|sentry|w3\.org|schema\.org|@\d+x|@font|@media|@import/i.test(v)) continue; const e = found.get(v) || { kind, n: 0, files: new Set(), text: 0 }; e.n++; if (!script) e.text++; e.files.add(where(f)); found.set(v, e); } } }
    const digits = new Map([...mine].filter(([v]) => v.replace(/\D/g, '').length >= 7).map(([v, info]) => [v.replace(/\D/g, ''), info]));
    for (const [v, e] of exact) found.set(v, e);
    for (const [v, e] of found) { const d = digits.get(v.replace(/\D/g, '')); if (d && e.kind !== 'account') { e.kind = 'account'; e.why = `${d.key} in ${d.from}`; } }
    // numbers that are constants or timestamps, or that only ever appear inside scripts and stylesheets, are not people
    const noise = ([v, e]) => e.kind === 'long id' && (e.text === 0 || looksLikeConstant(v));
    const all = [...found.entries()], shown = ctx.flags.all ? all : all.filter((x) => !noise(x)), dropped = all.length - shown.length;
    const list = shown.sort((a, b) => (KIND_RANK[a[1].kind] ?? 9) - (KIND_RANK[b[1].kind] ?? 9) || b[1].n - a[1].n).slice(0, 200);
    const prev = safeJson(read(mapFile), {}), map = {};
    for (const [v] of list) map[v] = prev[v] || '';
    fs.writeFileSync(mapFile, JSON.stringify(map, null, 1));
    const acct = list.filter(([, e]) => e.kind === 'account');
    return [`scanned ${files.length} text files in ${kitDir}`,
      acct.length ? `ACCOUNT  the signed-in person's own details are in this capture (${acct.length} value${acct.length === 1 ? '' : 's'}, from ${[...new Set(acct.map(([, e]) => e.why.split(' in ')[1]))].slice(0, 2).join(', ')}). They are listed first: replace them before \`pilot scaffold\`, or they are written into the generated pages.` : '',
      `${list.length} candidate personal strings (the account's own values, then by pattern: emails, phones, tokens, ids, addresses):`, ...list.slice(0, 45).map(([v, e]) => `  ${e.kind.padEnd(14)} ×${String(e.n).padEnd(4)} ${v.slice(0, 60)}   ${e.why ? `(${e.why}) ` : ''}in ${[...e.files].slice(0, 4).join(', ')}`), list.length > 45 ? `  … ${list.length - 45} more in the map file` : '',
      dropped ? `left out ${dropped} long number${dropped === 1 ? '' : 's'} that look like constants or timestamps, or occur only inside scripts (list them too: --find --all)` : '',
      '', `A replacement map was written to ${mapFile}. Fill in a fictional value for each entry you want replaced (leave "" to keep it),`, 'ADD the names it cannot detect (family members, other real people shown on the pages: doctors, sellers, employers), then run:', `  pilot scrub ${ctx.args[0]} --map ${rel(ctx.cwd, mapFile)}`,
      'Screenshots (screens/, sections/*/screenshot.png) are images and cannot be scrubbed: keep the kit private either way.'].filter((l) => l !== '').join('\n').replace('\nA replacement', '\n\nA replacement');
  }
  const map = safeJson(read(mapFile));
  if (!map) throw new Error(`Cannot read the map file ${mapFile}`);
  const pairs = [];
  for (const [from, to] of Object.entries(map)) { if (!to || from.length < 3) continue; pairs.push([from, to]); if (from.toUpperCase() !== from) pairs.push([from.toUpperCase(), String(to).toUpperCase()]); if (from.toLowerCase() !== from) pairs.push([from.toLowerCase(), String(to).toLowerCase()]); }
  pairs.sort((a, b) => b[0].length - a[0].length);
  if (!pairs.length) return `The map at ${mapFile} has no replacements filled in yet.`;
  let touched = 0, total = 0;
  const counts = new Map();
  for (const f of files) {
    let t = read(f), n = 0;
    for (const [from, to] of pairs) { const parts = t.split(from); if (parts.length > 1) { n += parts.length - 1; counts.set(from, (counts.get(from) || 0) + parts.length - 1); t = parts.join(to); const enc = encodeURIComponent(from); if (enc !== from && t.includes(enc)) t = t.split(enc).join(encodeURIComponent(to)); } }
    if (n) { fs.writeFileSync(f, t); touched++; total += n; }
  }
  try { const note = path.join(kitDir, 'scrubbed.json'), was = safeJson(read(note), {}) || {}; fs.writeFileSync(note, JSON.stringify({ at: new Date().toISOString(), values: [...new Set([...(was.values || []), ...Object.values(map).filter(Boolean).map(String)])] }, null, 1)); } catch {}
  // prove it: look for every original value again
  const left = new Map();
  for (const f of files) { const t = read(f); for (const [from] of pairs) if (t.includes(from) || t.includes(encodeURIComponent(from))) { if (!left.has(from)) left.set(from, []); left.get(from).push(rel(kitDir, f)); } }
  const check = left.size ? [`check    STILL PRESENT after replacing: ${left.size} value${left.size === 1 ? '' : 's'}`, ...[...left.entries()].slice(0, 8).map(([k, fs2]) => `           "${k.slice(0, 40)}" in ${fs2.slice(0, 3).join(', ')}${fs2.length > 3 ? ` +${fs2.length - 3}` : ''}`)]
    : [`check    none of the ${Object.values(map).filter(Boolean).length} mapped values remains in the ${files.length} text files that were searched (everything the scaffold reads). The files listed under "NOT SEARCHED" below may still hold them.`];
  return [`replaced ${total} occurrences in ${touched} files`, ...check, `         ${rel(ctx.cwd, mapFile)} still lists the original values: delete it when you are done.`, ...[...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => `  ×${String(n).padEnd(5)} ${k.slice(0, 50)}`),
    'NOT SEARCHED, so possibly still holding the original values: screenshots (images), code/ bundles, replay/bodies (raw recorded responses). Delete replay/ if you do not need the offline replay, and do not publish the kit folder itself.', 'Run `pilot scrub KIT --find` again to see what is left.'].join('\n');
}

export const commands = {
  async target(ctx) {
    const here = ctx.args[0] ? null : resolveProject(ctx.cwd);
    const dir = ctx.args[0] ? path.resolve(ctx.cwd, ctx.args[0]) : here && here.root;
    if (!dir || !exists(dir)) return 'No project found here (no git repo or package manifest above the current folder). Pass a folder: pilot target DIR';
    const p = here ? here.profile : profile(dir);
    return ctx.flags.json ? p : formatProfile(p);
  },
  async map(ctx) {
    if (!ctx.args[0]) throw new Error('Usage: pilot map KIT [CODEBASE_DIR]');
    const kitDir = path.resolve(ctx.cwd, ctx.args[0]);
    const here = ctx.args[1] ? null : resolveProject(ctx.cwd);
    const dir = ctx.args[1] ? path.resolve(ctx.cwd, ctx.args[1]) : here && here.root;
    if (!dir) throw new Error('No project found here. Pass the codebase folder: pilot map KIT DIR');
    const p = here ? here.profile : profile(dir);
    if (!p.usable) throw new Error(`No frontend or backend framework found in ${dir}; there is nothing to plan a port into.`);
    const r = mapKit(kitDir, p);
    return portSummary(p, r) + `\nplan       ${r.file}`;
  },
  contract, scrub,
};

export function portSummary(p, r) {
  const s = r.sum, bits = [s.route && `route ${s.route}`, s.sections !== undefined && `${s.sections} sections (${s.reuse} shared-atom matches)`, s.apiMissing !== undefined && `API ${s.apiDone} present / ${s.apiMissing} missing`, s.newColors !== undefined && `${s.newColors} colours without a token`, s.fontsMissing ? `${s.fontsMissing} font(s) to add` : null].filter(Boolean);
  return `into       ${p.name}: ${stackLine(p)}\n           ${bits.join(' · ')}`;
}
