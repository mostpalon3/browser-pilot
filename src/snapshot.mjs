// One self-contained HTML copy of a live page, built from the page serializer's output (src/page/lib.js, bp.serialize):
// every external reference (stylesheet, image, font, media, child frame) is fetched through the user's own browser
// session and inlined as a data URI, so the result is a single file that renders and can be poked at offline — real
// HTML, not a screenshot. The walkthrough (src/walkthrough.mjs) uses this so each screen of a simulated flow is the
// actual page. Secret field values are blanked here, over and above the password/file fields the serializer already
// drops, so a card or account number typed during the flow never reaches the file.
import os from 'node:os';
import { Assets, shared } from './assets.mjs';
import { mimeForExt } from './util.mjs';

const MAX_ASSET = 12e6;        // skip any single resource larger than this
const MAX_TOTAL = 60e6;        // stop inlining new resources once one walkthrough's screens pass this

// Fields whose typed value must never reach the file (broader than the serializer's own password/file rule). Shared
// with the walkthrough's step labels (src/walkthrough.mjs) so a field and the label that describes typing into it are
// masked the same way. `\bssn\d*` catches names like SSN0/SSN1 without matching "className"; identity fields included.
export const SECRET_FIELD = /pass|card|\bcc\b|cc-|cvv|cvc|csc|security code|expir|otp|one[- ]time|verification code|\bssn\d*|social security|tax[-_ ]?id|\btin\b|national[-_ ]?id|passport|licen[sc]e|government|\bpin\b|iban|account (number|no)|routing|sort code|secret|token/i;
export const looksSecret = (v) => /^[\d\s-]{12,}$/.test(String(v).trim());    // a long run of digits: a card or account number
const deent = (s) => String(s).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** Blank the value of any input/textarea that looks like it holds a secret, so it is not written to the walkthrough. */
export function scrubSecrets(html) {
  html = html.replace(/<input\b[^>]*>/gi, (tag) => {
    const vm = tag.match(/\bvalue="([^"]*)"/i);
    if (!vm) return tag;
    const type = (tag.match(/\btype="([^"]*)"/i) || [, ''])[1].toLowerCase();
    if (type === 'checkbox' || type === 'radio' || type === 'hidden') return tag;
    const bits = deent((tag.match(/\b(?:name|id|placeholder|autocomplete|aria-label)="[^"]*"/gi) || []).join(' ')) + ' ' + type;
    if (SECRET_FIELD.test(bits) || looksSecret(deent(vm[1]))) return tag.replace(/\bvalue="[^"]*"/i, 'value=""');
    return tag;
  });
  html = html.replace(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi, (m, attrs, inner) => {
    if (SECRET_FIELD.test(deent(attrs)) || looksSecret(deent(inner))) return `<textarea${attrs}></textarea>`;
    return m;
  });
  return html;
}

/** String.replace with async replacers: every match is resolved in parallel, then the pieces are joined in order. */
async function asyncReplace(str, re, fn) {
  const parts = []; const jobs = []; let last = 0, m;
  re.lastIndex = 0;
  while ((m = re.exec(str))) { parts.push(str.slice(last, m.index)); const at = parts.push(null) - 1; last = m.index + m[0].length; jobs.push(Promise.resolve(fn(m)).then((v) => { parts[at] = v; })); }
  parts.push(str.slice(last));
  await Promise.all(jobs);
  return parts.join('');
}

/**
 * An inliner bound to one browser session, with a cache shared across every screen of a walkthrough so a stylesheet
 * or image common to several screens is fetched once. `snapshot(ser)` turns one serializer result into a single
 * self-contained HTML string.
 */
export function makeInliner(s) {
  const A = new Assets({ session: s, browser: s.browser, mirrorDir: os.tmpdir(), recorder: null, resFrame: new Map(), log: () => {} });
  const leaf = new Map();    // url -> data-uri | null (images, fonts, media)
  const cssU = new Map();    // url -> data:text/css uri | null
  let total = 0;

  const dataUri = (buf, mime, url) => {
    let m = String(mime || '').split(';')[0].trim();
    if (!m && url) { try { m = mimeForExt(new URL(url).pathname.split('.').pop()); } catch { m = ''; } }
    return 'data:' + (m || 'application/octet-stream') + ';base64,' + buf.toString('base64');
  };

  const fetchLeaf = async (url) => {
    if (leaf.has(url)) return leaf.get(url);
    let out = null;
    if (total < MAX_TOTAL) { try { const g = await A.fetchRaw(url); if (g && g.buffer.length && g.buffer.length <= MAX_ASSET) { total += g.buffer.length; out = dataUri(g.buffer, g.mime, url); } } catch {} }
    leaf.set(url, out); return out;
  };

  const inlineCssText = async (text, base) => {
    const refs = [];
    const tok = shared.rewriteCss(text, base, (u, k) => '\u0000X' + (refs.push({ u, k }) - 1) + '\u0000');
    const vals = await Promise.all(refs.map((r) => (r.k === 'css' ? resolveCssUri(r.u) : fetchLeaf(r.u))));
    return tok.replace(/\u0000X(\d+)\u0000/g, (m, i) => (vals[+i] != null ? vals[+i] : encodeURI(refs[+i].u)));
  };

  async function resolveCssUri(url) {
    if (cssU.has(url)) return cssU.get(url);
    cssU.set(url, null);     // break @import cycles
    let uri = null;
    if (total < MAX_TOTAL) {
      try {
        let g = await A.fetchRaw(url);
        if (!g) { const text = await s.call('sheetText', url).catch(() => null); if (text) g = { buffer: Buffer.from(text), mime: 'text/css' }; }
        if (g && g.buffer.length <= MAX_ASSET) { let t = g.buffer.toString('utf8'); if (t.charCodeAt(0) === 0xfeff) t = t.slice(1); total += g.buffer.length; uri = 'data:text/css;base64,' + Buffer.from(await inlineCssText(t, url)).toString('base64'); }
      } catch {}
    }
    cssU.set(url, uri); return uri;
  }

  async function resolveDoc(html, ser) {
    return asyncReplace(scrubSecrets(html), /%%BP([IFS]?):(\d+)%%/g, async (m) => {
      const kind = m[1], i = +m[2];
      if (kind === 'I') return ser.inline[i] || '';
      if (kind === 'S') return '';            // a <canvas> the serializer kept as a screenshot: dropped from the walkthrough
      if (kind === 'F') { const f = ser.frames[i]; if (f == null) return 'about:blank'; return 'data:text/html;charset=utf-8;base64,' + Buffer.from(await resolveDoc(f, ser)).toString('base64'); }
      const u = ser.urls[i]; if (!u) return '';
      const v = u.kind === 'css' ? await resolveCssUri(u.url) : await fetchLeaf(u.url);
      return v != null ? v : u.url.replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E');
    });
  }

  return { snapshot: (ser) => resolveDoc(ser.html, ser), bytes: () => total };
}
