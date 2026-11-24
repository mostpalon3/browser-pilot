// CSS URL rewriting shared by the in-page serializer and the Node side (loaded there via new Function).
// Every external reference becomes a token (%%BP:<n>%%) that the daemon later swaps for a local path.
var __bpShared = (() => {
  const SKIP = /^(data:|blob:|about:|javascript:|#|%%BP)/i;
  const FONT_EXT = /\.(woff2?|ttf|otf|eot)(\?|#|$)/i;

  /** Walk every url(...) in a stylesheet. fn(rawUrl, position) returns the replacement URL or null to keep it. */
  function mapUrls(css, fn) {
    if (css.indexOf('url(') < 0 && css.indexOf('URL(') < 0) return css;
    let out = '', last = 0, i = 0;
    const n = css.length;
    while (i < n) {
      const c = css.charCodeAt(i);
      if (c === 34 || c === 39) {                                   // a string that is not a url() argument (attribute selectors, content:)
        i++;
        while (i < n && css.charCodeAt(i) !== c) { if (css.charCodeAt(i) === 92) i++; i++; }
        i++;
      } else if (c === 47 && css.charCodeAt(i + 1) === 42) {        // comment
        const e = css.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
      } else if ((c === 117 || c === 85) && css.charCodeAt(i + 3) === 40 && css.substr(i, 4).toLowerCase() === 'url(' && !/[\w-]/.test(css[i - 1] || ' ')) {
        let j = i + 4;
        while (j < n && css.charCodeAt(j) <= 32) j++;
        const q = css[j] === '"' || css[j] === "'" ? css[j] : '';
        const start = q ? j + 1 : j;
        let end = start;
        while (end < n && css[end] !== (q || ')')) { if (css[end] === '\\') end++; end++; }
        const close = q ? css.indexOf(')', end) : end;
        if (close < 0 || end >= n) break;
        const rep = fn(css.slice(start, end).trim().replace(/\\(.)/g, '$1'), i);
        if (rep != null) { out += css.slice(last, i) + 'url("' + rep + '")'; last = close + 1; }
        i = close + 1;
      } else i++;
    }
    return out + css.slice(last);
  }

  /** reg(absoluteUrl, kind) -> token. Returns css with all fetchable references tokenised. */
  function rewriteCss(css, base, reg) {
    if (!css || (css.indexOf('url(') < 0 && css.indexOf('@import') < 0)) return css;
    const tok = (raw, kind) => {
      if (!raw || SKIP.test(raw)) return null;
      let u;
      try { u = new URL(raw, base); } catch (e) { return null; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      const hash = u.hash; u.hash = '';
      return reg(u.href, kind) + hash;
    };
    css = css.replace(/@import\s+(["'])([^"']+)\1/gi, (m, q, u) => { const t = tok(u, 'css'); return t ? '@import url("' + t + '")' : m; });
    const fontRanges = [];
    const low = css.toLowerCase();
    for (let p = low.indexOf('@font-face'); p >= 0; p = low.indexOf('@font-face', p + 10)) { const e = css.indexOf('}', p); fontRanges.push([p, e < 0 ? css.length : e]); }
    const importRe = /@import\s+$/i;
    return mapUrls(css, (raw, pos) => {
      if (importRe.test(css.slice(Math.max(0, pos - 12), pos))) return tok(raw, 'css');
      const inFont = fontRanges.some((r) => pos > r[0] && pos < r[1]);
      return tok(raw, inFont || FONT_EXT.test(raw) ? 'font' : 'img');
    });
  }

  /** Pick the best candidate out of a srcset string. */
  function bestSrc(srcset) {
    let best = null, score = -1;
    for (const part of String(srcset || '').split(/,\s+|,(?=\S+\s+[\d.]+[wx])/)) {
      const m = /^\s*(\S+)(?:\s+([\d.]+)([wx]))?\s*$/.exec(part);
      if (!m) continue;
      const s = m[2] ? parseFloat(m[2]) * (m[3] === 'x' ? 1000 : 1) : 1;
      if (s > score) { score = s; best = m[1]; }
    }
    return best;
  }


  // The reset every scaffold is measured against (Tailwind's preflight). The page-side extractor diffs computed styles
  // against it, and a scaffold written without Tailwind ships it, so both start from the same baseline.
  const PREFLIGHT = `*,::after,::before,::backdrop,::file-selector-button{box-sizing:border-box;margin:0;padding:0;border:0 solid}
html,:host{line-height:1.5;-webkit-text-size-adjust:100%;tab-size:4;font-family:ui-sans-serif,system-ui,sans-serif,"Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji";font-feature-settings:normal;font-variation-settings:normal;-webkit-tap-highlight-color:transparent}
hr{height:0;color:inherit;border-top-width:1px}
abbr:where([title]){-webkit-text-decoration:underline dotted;text-decoration:underline dotted}
h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit}
a{color:inherit;-webkit-text-decoration:inherit;text-decoration:inherit}
b,strong{font-weight:bolder}
code,kbd,samp,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace;font-feature-settings:normal;font-variation-settings:normal;font-size:1em}
small{font-size:80%}
sub,sup{font-size:75%;line-height:0;position:relative;vertical-align:baseline}
sub{bottom:-.25em}
sup{top:-.5em}
table{text-indent:0;border-color:inherit;border-collapse:collapse}
progress{vertical-align:baseline}
summary{display:list-item}
ol,ul,menu{list-style:none}
img,svg,video,canvas,audio,iframe,embed,object{display:block;vertical-align:middle}
img,video{max-width:100%;height:auto}
button,input,select,optgroup,textarea,::file-selector-button{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;border-radius:0;background-color:transparent;opacity:1}
:where(select:is([multiple],[size])) optgroup{font-weight:bolder}
:where(select:is([multiple],[size])) optgroup option{padding-inline-start:20px}
::file-selector-button{margin-inline-end:4px}
::placeholder{opacity:1}
textarea{resize:vertical}
::-webkit-search-decoration{-webkit-appearance:none}
::-webkit-date-and-time-value{min-height:1lh;text-align:inherit}
::-webkit-datetime-edit{display:inline-flex}
::-webkit-datetime-edit-fields-wrapper{padding:0}
::-webkit-datetime-edit,::-webkit-datetime-edit-year-field,::-webkit-datetime-edit-month-field,::-webkit-datetime-edit-day-field,::-webkit-datetime-edit-hour-field,::-webkit-datetime-edit-minute-field,::-webkit-datetime-edit-second-field,::-webkit-datetime-edit-millisecond-field,::-webkit-datetime-edit-meridiem-field{padding-block:0}
::-webkit-calendar-picker-indicator{line-height:1}
button,input:where([type=button],[type=reset],[type=submit]),::file-selector-button{appearance:button}
::-webkit-inner-spin-button,::-webkit-outer-spin-button{height:auto}
[hidden]:where(:not([hidden=until-found])){display:none!important}`;

  return { mapUrls, rewriteCss, bestSrc, PREFLIGHT };
})();
