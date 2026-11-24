// Asset pipeline: every URL the page references is fetched through the user's own browser session
// (recorded response -> browser cache -> extension fetch with cookies -> plain fetch) and stored under mirror/assets.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT, ensureDir, extForMime, mimeForExt, pool, sha, timeout } from './util.mjs';

const sharedSrc = fs.readFileSync(path.join(ROOT, 'src/page/shared.js'), 'utf8');
export const shared = new Function(sharedSrc + '; return __bpShared;')();
void createRequire;

const DIRS = { css: 'assets/css', font: 'assets/fonts', img: 'assets/img', media: 'assets/media', other: 'assets/other' };
const KNOWN_EXT = new Set(['css', 'js', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp4', 'webm', 'mov', 'mp3', 'ogg', 'wav', 'json', 'pdf', 'vtt', 'cur']);

export class Assets {
  constructor({ session, browser, mirrorDir, recorder, resFrame, log, maxAsset = 30e6, maxTotal = 500e6, maxUnloadedCssImages = 150 }) {
    Object.assign(this, { session, browser, mirrorDir, resFrame, log, maxAsset, maxTotal, maxUnloadedCssImages });
    this.items = []; this.idx = new Map(); this.names = new Map(); this.queue = []; this.total = 0; this.unloadedCssImg = 0;
    this.recBodies = recorder ? recorder.bodyIndex() : new Map();
  }
  /** Register a URL; returns its token. Safe to call while downloads are running (CSS discovers more URLs). */
  reg(url, kind, fromCss = false) {
    let i = this.idx.get(url);
    if (i === undefined) {
      i = this.items.length; this.idx.set(url, i);
      const it = { url, kind, status: 'pending', fromCss };
      this.items.push(it); this.queue.push(it);
    } else if ((kind === 'css' || kind === 'font') && this.items[i].status === 'pending') this.items[i].kind = kind;
    return '%%BP:' + i + '%%';
  }
  seed(urls) { for (const u of urls) this.reg(u.url, u.kind); }

  /** Raw bytes for a URL using the best source available. Returns {buffer, mime, via} or null. */
  async fetchRaw(url, { allowNetwork = true } = {}) {
    const rec = this.recBodies.get(url);
    if (rec) return { buffer: rec.body, mime: rec.mime, via: 'recorded' };
    const inTree = this.resFrame.get(url);
    if (inTree && !inTree.failed) {
      try {
        const r = await this.session.send('Page.getResourceContent', { frameId: inTree.frameId, url }, { timeout: 20000 });
        const buffer = Buffer.from(r.content, r.base64Encoded ? 'base64' : 'utf8');
        if (buffer.length) return { buffer, mime: inTree.mime, via: 'cache' };
      } catch { /* evicted from the browser cache: fall through */ }
    }
    if (!allowNetwork) return null;
    try {
      const r = await this.browser.fetch(url, { max: this.maxAsset });
      if (r && r.status >= 200 && r.status < 300 && r.buffer.length) return { buffer: r.buffer, mime: r.mime, via: 'browser' };
    } catch { /* not reachable through the extension */ }
    try {
      const r = await timeout(fetch(url, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0', accept: '*/*' } }), 20000, 'fetch');
      if (r.ok) { const buffer = Buffer.from(await r.arrayBuffer()); if (buffer.length && buffer.length <= this.maxAsset) return { buffer, mime: r.headers.get('content-type') || '', via: 'network' }; }
    } catch { /* give up */ }
    return null;
  }

  fileFor(url, mime, kind) {
    let base = '';
    try { const u = new URL(url); base = decodeURIComponent(u.pathname.split('/').pop() || '') || u.hostname.replace(/\./g, '-'); } catch { base = 'asset'; }
    base = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-70) || 'asset';
    let ext = path.extname(base).slice(1).toLowerCase();
    const want = kind === 'css' ? 'css' : extForMime(mime);
    if (want && want !== ext && !(want === 'jpg' && ext === 'jpeg') && (kind === 'css' || want === 'svg' || !KNOWN_EXT.has(ext))) { base += '.' + want; ext = want; }
    if (!ext) { base += '.bin'; ext = 'bin'; }
    let file = DIRS[kind] + '/' + base;
    if (this.names.has(file.toLowerCase()) && this.names.get(file.toLowerCase()) !== url) file = DIRS[kind] + '/' + base.slice(0, -(ext.length + 1)) + '-' + sha(url, 6) + '.' + ext;
    this.names.set(file.toLowerCase(), url);
    return file;
  }

  async _one(it) {
    const loaded = this.resFrame.has(it.url) || this.recBodies.has(it.url);
    if (it.kind === 'font' && !loaded) { it.status = 'skipped'; it.reason = 'font face not used on this page'; return; }
    if (it.kind === 'img' && it.fromCss && !loaded && ++this.unloadedCssImg > this.maxUnloadedCssImages) { it.status = 'skipped'; it.reason = 'unused CSS image (limit reached)'; return; }
    if (this.total > this.maxTotal) { it.status = 'skipped'; it.reason = 'kit size limit'; return; }
    let got = await this.fetchRaw(it.url);
    if (!got && it.kind === 'css') { const text = await this.session.call('sheetText', it.url).catch(() => null); if (text) got = { buffer: Buffer.from(text), mime: 'text/css', via: 'cssom' }; }
    if (!got) { it.status = 'failed'; it.reason = 'could not be fetched'; return; }
    if (got.buffer.length > this.maxAsset) { it.status = 'skipped'; it.reason = 'larger than ' + Math.round(this.maxAsset / 1e6) + ' MB'; return; }
    if (it.kind !== 'css' && /text\/html/i.test(got.mime) && /^\s*<(!doctype|html)/i.test(got.buffer.subarray(0, 200).toString('utf8'))) { it.status = 'failed'; it.reason = 'server answered with an HTML page'; return; }
    it.mime = (got.mime || '').split(';')[0] || mimeForExt(path.extname(new URL(it.url).pathname)); it.via = got.via; it.bytes = got.buffer.length; this.total += it.bytes;
    it.file = this.fileFor(it.url, it.mime, it.kind);
    if (it.kind === 'css') {
      let text = got.buffer.toString('utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      it.raw = text;
      it.text = shared.rewriteCss(text, it.url, (u, k) => this.reg(u, k, true));
    } else {
      const abs = path.join(this.mirrorDir, it.file);
      ensureDir(path.dirname(abs)); fs.writeFileSync(abs, got.buffer);
    }
    it.status = 'ok';
  }

  /** Download everything registered so far, including whatever stylesheets pull in. */
  async run() {
    while (this.queue.length) {
      const batch = this.queue.splice(0);
      await pool(batch, 8, async (it) => { try { await this._one(it); } catch (e) { it.status = 'failed'; it.reason = String(e.message || e).slice(0, 120); } });
    }
    for (const it of this.items) {
      if (it.kind !== 'css' || it.status !== 'ok' || it.written) continue;
      const abs = path.join(this.mirrorDir, it.file);
      ensureDir(path.dirname(abs)); fs.writeFileSync(abs, this.replace(it.text, path.dirname(abs)));
      it.written = true;
    }
  }

  rel(it, fromDir) { return path.relative(fromDir, path.join(this.mirrorDir, it.file)).split(path.sep).join('/'); }
  /** Swap tokens for paths relative to the file being written. Anything we could not fetch keeps its live URL. */
  replace(text, fromDir) {
    return text.replace(/%%BP:(\d+)%%/g, (m, i) => {
      const it = this.items[+i];
      if (!it) return '';
      return it.status === 'ok' ? this.rel(it, fromDir) : it.url.replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E');
    });
  }
  /** Same for CSS produced in the page with absolute URLs (used.css, section styles). */
  localize(css, fromDir) {
    return shared.mapUrls(css, (raw) => {
      const hash = raw.includes('#') ? raw.slice(raw.indexOf('#')) : '';
      const it = this.items[this.idx.get(hash ? raw.slice(0, raw.indexOf('#')) : raw)];
      return it && it.status === 'ok' ? this.rel(it, fromDir) + hash : null;
    });
  }
  summary() {
    const by = {};
    for (const it of this.items) { const k = it.kind + ':' + it.status; by[k] = (by[k] || 0) + 1; }
    return { total: this.items.length, ok: this.items.filter((i) => i.status === 'ok').length, failed: this.items.filter((i) => i.status === 'failed').length,
      skipped: this.items.filter((i) => i.status === 'skipped').length, bytes: this.total, by };
  }
  manifest() { return this.items.map((it) => ({ url: it.url, kind: it.kind, status: it.status, file: it.file ? 'mirror/' + it.file : undefined, bytes: it.bytes, mime: it.mime, via: it.via, reason: it.reason })); }
}
