// Shared helpers for the Browser Pilot daemon and CLI. Zero dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = process.env.BROWSER_PILOT_HOME || path.join(os.homedir(), '.browser-pilot');
export const CONFIG_FILE = path.join(HOME, 'config.json');
export const ISOLATED = !!process.env.BROWSER_PILOT_HOME;
/** Installed as a Claude Code plugin: ROOT is a versioned folder that the next plugin update replaces. */
export const PLUGIN = underPluginCache(ROOT);
/** The browser loads the extension from a folder that must outlive updates; a plugin's own folder does not. */
export const EXT_DIR = ISOLATED || PLUGIN ? path.join(HOME, 'extension') : path.join(ROOT, 'extension');
/** The command to run Browser Pilot from this copy. */
export const CLI = path.join(ROOT, 'scripts', 'pilot');

function underPluginCache(root) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const r = real(root);
  return [path.join(claudeDir, 'plugins'), process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR]
    .filter(Boolean).some((d) => r.startsWith(real(d) + path.sep));
}
export const DEFAULT_PORT = 17373;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const ensureDir = (d) => (fs.mkdirSync(d, { recursive: true }), d);
export const sha = (s, n = 8) => crypto.createHash('sha1').update(s).digest('hex').slice(0, n);
export const hmac = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest('hex');

export function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return null; }
}

/** Create (or repair) the config and mirror the pairing data into the extension folder. */
export function ensureConfig(overrides = {}) {
  ensureDir(HOME);
  let cfg = loadConfig() || {};
  let changed = false;
  if (!cfg.token) { cfg.token = crypto.randomBytes(24).toString('hex'); changed = true; }
  const envPort = Number(process.env.BROWSER_PILOT_PORT) || 0;
  if (envPort && cfg.port !== envPort) { cfg.port = envPort; changed = true; }
  if (!cfg.port) { cfg.port = DEFAULT_PORT; changed = true; }
  if (EXT_DIR !== path.join(ROOT, 'extension')) {
    ensureDir(EXT_DIR);
    for (const f of fs.readdirSync(path.join(ROOT, 'extension'))) {
      if (f === 'pilot.config.json' || f.startsWith('.')) continue;
      const src = fs.readFileSync(path.join(ROOT, 'extension', f)), dst = path.join(EXT_DIR, f);
      if (!fs.existsSync(dst) || !fs.readFileSync(dst).equals(src)) fs.writeFileSync(dst, src);
    }
  }
  for (const [k, v] of Object.entries(overrides)) if (v != null && cfg[k] !== v) { cfg[k] = v; changed = true; }
  if (changed) fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CONFIG_FILE, 0o600); } catch {}
  const extCfg = path.join(EXT_DIR, 'pilot.config.json');
  const want = JSON.stringify({ port: cfg.port, token: cfg.token }, null, 2);
  try {
    if (!fs.existsSync(extCfg) || fs.readFileSync(extCfg, 'utf8') !== want) fs.writeFileSync(extCfg, want, { mode: 0o600 });
  } catch {}
  return cfg;
}

/** Fingerprint of the source tree, so the CLI can restart a daemon running stale code. */
export function buildId() {
  const h = crypto.createHash('sha1');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const s = fs.statSync(p); h.update(p + ':' + s.size + ':' + Math.floor(s.mtimeMs)); }
    }
  };
  walk(path.join(ROOT, 'src'));
  return h.digest('hex').slice(0, 12);
}

/** Command names close to one that does not exist: a typo, or a guess such as "go" for goto. */
const SAME = { go: 'goto', navigate: 'goto', nav: 'goto', visit: 'goto', refresh: 'reload', screenshot: 'shot', capture: 'shot', find: 'snap', inspect: 'snap', assert: 'expect', tap: 'click', input: 'type' };
export function suggest(name, all) {
  const k = String(name || '').toLowerCase(), out = new Set();
  const d = (a, b) => { const r = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) r[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) r[i][j] = Math.min(r[i - 1][j] + 1, r[i][j - 1] + 1, r[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return r[a.length][b.length]; };
  for (const [w, c] of Object.entries(SAME)) if (all.includes(c) && d(k, w) <= (w.length > 4 ? 1 : 0)) out.add(c);
  for (const c of all) if (k.length > 1 && (c.startsWith(k) || k.startsWith(c) && c.length > 2)) out.add(c);
  for (const [c, n] of all.map((c) => [c, d(k, c)]).sort((a, b) => a[1] - b[1])) if (n <= Math.max(1, Math.ceil(k.length / 3))) out.add(c);
  return [...out].slice(0, 3);
}

export function slugify(s, max = 48) {
  const full = String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cutAtWord(full, max) || 'x';
}
/** Shorten a dash-separated name without ending in half a word ("…-in-bangalor"). */
function cutAtWord(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max), at = cut.lastIndexOf('-');
  return (s[max] === '-' || at < max / 2 ? cut : cut.slice(0, at)).replace(/-+$/, '');
}

export function fmtBytes(n) {
  if (n == null) return '?';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

/** Run async jobs with bounded concurrency; never rejects, returns results in order. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const k = i++;
      try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: String(e && e.message || e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const MIME_EXT = {
  'text/html': 'html', 'text/css': 'css', 'text/plain': 'txt', 'text/javascript': 'js', 'application/javascript': 'js',
  'application/x-javascript': 'js', 'application/json': 'json', 'application/ld+json': 'json', 'text/xml': 'xml',
  'application/xml': 'xml', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/bmp': 'bmp',
  'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'font/otf': 'otf', 'application/font-woff2': 'woff2',
  'application/font-woff': 'woff', 'application/x-font-woff': 'woff', 'application/x-font-ttf': 'ttf',
  'application/vnd.ms-fontobject': 'eot', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'application/pdf': 'pdf', 'application/wasm': 'wasm', 'application/manifest+json': 'webmanifest',
};
const EXT_MIME = Object.fromEntries(Object.entries(MIME_EXT).map(([m, e]) => [e, m]));
Object.assign(EXT_MIME, { js: 'text/javascript', mjs: 'text/javascript', jpg: 'image/jpeg', jpeg: 'image/jpeg', html: 'text/html',
  htm: 'text/html', json: 'application/json', svg: 'image/svg+xml', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf', xml: 'application/xml', map: 'application/json', txt: 'text/plain', md: 'text/markdown' });

export const extForMime = (m) => MIME_EXT[String(m || '').split(';')[0].trim().toLowerCase()] || '';
export const mimeForExt = (e) => EXT_MIME[String(e || '').replace(/^\./, '').toLowerCase()] || 'application/octet-stream';
export const isTextMime = (m) => /^(text\/|application\/(json|javascript|xml|x-javascript|ld\+json|manifest\+json|x-www-form-urlencoded)|image\/svg)/i.test(m || '') || /\+(json|xml)\b/i.test(m || '');

/** argv → { _: positional[], flags } . Flags in `bools` never consume the next token. */
export function parseArgs(argv, bools = [], multi = []) {
  const B = new Set(bools), M = new Set(multi);
  const out = { _: [], flags: {} };
  const put = (k, v) => { if (M.has(k) && v !== true) out.flags[k] = [...(Array.isArray(out.flags[k]) ? out.flags[k] : []), v]; else out.flags[k] = v; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq > 0) { put(a.slice(2, eq), a.slice(eq + 1)); continue; }
      const k = a.slice(2);
      if (k.startsWith('no-')) { out.flags[k] = true; continue; }
      const nx = argv[i + 1];
      if (B.has(k) || nx === undefined || nx.startsWith('--')) out.flags[k] = true;
      else { put(k, nx); i++; }
    } else if (a === '-o' && argv[i + 1] !== undefined) { out.flags.out = argv[++i]; }
    else out._.push(a);
  }
  return out;
}

export function safeJson(s, fallback = null) { try { return JSON.parse(s); } catch { return fallback; } }

/** Turn rgb()/rgba() into compact hex; leave anything else (oklch, color(), gradients) as written. */
export function hexColor(c) {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(String(c || '').trim());
  if (!m) return c;
  const h = (n) => Math.round(Number(n)).toString(16).padStart(2, '0');
  let a = m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]));
  return '#' + h(m[1]) + h(m[2]) + h(m[3]) + (a < 1 ? h(a * 255) : '');
}

export function readBody(req, limit = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function timeout(promise, ms, label = 'operation') {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(t));
}
