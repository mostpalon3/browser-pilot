// Minimal PNG codec + image ops (decode, encode, stitch, crop, diff). Zero dependencies.
// Handles what browsers emit for screenshots: 8-bit, non-interlaced, colour types 0/2/4/6 (+ palette 3).
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
let CRC_TABLE;
function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @returns {{w:number,h:number,data:Buffer}} RGBA */
export function decode(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ctype = d[9]; interlace = d[12]; }
    else if (type === 'PLTE') palette = d;
    else if (type === 'tRNS') trns = d;
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`unsupported PNG (depth ${depth}, interlace ${interlace})`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!ch) throw new Error('unsupported PNG colour type ' + ctype);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * ch, out = Buffer.allocUnsafe(w * h * 4);
  let prev = Buffer.alloc(stride), cur = Buffer.allocUnsafe(stride), rp = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[rp++];
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0, v = raw[rp++];
      let pr = 0;
      if (f === 1) pr = a; else if (f === 2) pr = b; else if (f === 3) pr = (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = (v + pr) & 255;
    }
    let o = y * w * 4;
    for (let x = 0; x < w; x++, o += 4) {
      const i = x * ch;
      if (ctype === 6) { out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2]; out[o + 3] = cur[i + 3]; }
      else if (ctype === 2) { out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2]; out[o + 3] = 255; }
      else if (ctype === 0) { out[o] = out[o + 1] = out[o + 2] = cur[i]; out[o + 3] = 255; }
      else if (ctype === 4) { out[o] = out[o + 1] = out[o + 2] = cur[i]; out[o + 3] = cur[i + 1]; }
      else { const k = cur[i] * 3; out[o] = palette[k]; out[o + 1] = palette[k + 1]; out[o + 2] = palette[k + 2]; out[o + 3] = trns && cur[i] < trns.length ? trns[cur[i]] : 255; }
    }
    const t = prev; prev = cur; cur = t;
  }
  return { w, h, data: out };
}

export function encode({ w, h, data }) {
  const stride = w * 4, raw = Buffer.allocUnsafe((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1), s = y * stride;
    if (y === 0) { raw[o] = 0; data.copy(raw, o + 1, s, s + stride); }
    else { raw[o] = 2; for (let x = 0; x < stride; x++) raw[o + 1 + x] = (data[s + x] - data[s - stride + x]) & 255; } // "Up" filter: big win on flat UI
  }
  const chunk = (type, d) => {
    const b = Buffer.allocUnsafe(12 + d.length);
    b.writeUInt32BE(d.length, 0); b.write(type, 4, 'latin1'); d.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Stack images vertically (all widths clamp to the first image's width). */
export function stitch(images) {
  if (images.length === 1) return images[0];
  const w = images[0].w, h = images.reduce((s, i) => s + i.h, 0), data = Buffer.alloc(w * h * 4);
  let y = 0;
  for (const im of images) {
    if (im.w === w) im.data.copy(data, y * w * 4);
    else for (let r = 0; r < im.h; r++) im.data.copy(data, (y + r) * w * 4, r * im.w * 4, r * im.w * 4 + Math.min(w, im.w) * 4);
    y += im.h;
  }
  return { w, h, data };
}

export function crop(img, x, y, w, h) {
  x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y));
  w = Math.max(1, Math.min(Math.round(w), img.w - x)); h = Math.max(1, Math.min(Math.round(h), img.h - y));
  if (x >= img.w || y >= img.h) return null;
  const data = Buffer.allocUnsafe(w * h * 4);
  for (let r = 0; r < h; r++) img.data.copy(data, r * w * 4, ((y + r) * img.w + x) * 4, ((y + r) * img.w + x + w) * 4);
  return { w, h, data };
}

/**
 * Pixel diff. `strict` = share of pixels within tolerance; `fuzzy` = share of 8x8 blocks whose mean colour matches
 * (forgives sub-pixel text shifts). Returns hot regions (page-space y ranges) so a fixer knows where to look.
 */
export function diff(a, b, { threshold = 0.1, band = 40 } = {}) {
  const W = Math.max(a.w, b.w), H = Math.max(a.h, b.h), out = Buffer.allocUnsafe(W * H * 4);
  const maxDelta = 35215 * threshold * threshold, BS = 8, bw = Math.ceil(W / BS), bh = Math.ceil(H / BS);
  const accA = new Float64Array(bw * bh * 3), accB = new Float64Array(bw * bh * 3);
  const bands = new Uint32Array(Math.ceil(H / band)), bandMinX = new Int32Array(bands.length).fill(W), bandMaxX = new Int32Array(bands.length).fill(-1);
  let mismatch = 0;
  for (let y = 0; y < H; y++) {
    const by = (y / BS) | 0, bi = (y / band) | 0;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4, inA = x < a.w && y < a.h, inB = x < b.w && y < b.h;
      const ia = (y * a.w + x) * 4, ib = (y * b.w + x) * 4;
      const r1 = inA ? a.data[ia] : 255, g1 = inA ? a.data[ia + 1] : 255, b1 = inA ? a.data[ia + 2] : 255;
      const r2 = inB ? b.data[ib] : 255, g2 = inB ? b.data[ib + 1] : 255, b2 = inB ? b.data[ib + 2] : 255;
      const k = (by * bw + ((x / BS) | 0)) * 3;
      accA[k] += r1; accA[k + 1] += g1; accA[k + 2] += b1; accB[k] += r2; accB[k + 1] += g2; accB[k + 2] += b2;
      let bad = inA !== inB;
      if (!bad) {
        const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
        if (dr || dg || db) {
          const yy = dr * 0.29889531 + dg * 0.58662247 + db * 0.11448223, ii = dr * 0.59597799 - dg * 0.2741761 - db * 0.32180189, qq = dr * 0.21147017 - dg * 0.52261711 + db * 0.31114694;
          bad = 0.5053 * yy * yy + 0.299 * ii * ii + 0.1957 * qq * qq > maxDelta;
        }
      }
      if (bad) {
        mismatch++; bands[bi]++;
        if (x < bandMinX[bi]) bandMinX[bi] = x; if (x > bandMaxX[bi]) bandMaxX[bi] = x;
        out[o] = 255; out[o + 1] = 0; out[o + 2] = 80; out[o + 3] = 255;
      } else { const g = 255 - ((255 - (r1 * 0.3 + g1 * 0.59 + b1 * 0.11)) * 0.25); out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = 255; }
    }
  }
  let blocksBad = 0;
  for (let i = 0; i < bw * bh; i++) {
    const d = (Math.abs(accA[i * 3] - accB[i * 3]) + Math.abs(accA[i * 3 + 1] - accB[i * 3 + 1]) + Math.abs(accA[i * 3 + 2] - accB[i * 3 + 2])) / (3 * BS * BS);
    if (d > 12) blocksBad++;
  }
  const regions = [];
  let cur = null;
  for (let i = 0; i < bands.length; i++) {
    const ratio = bands[i] / (W * band);
    if (ratio > 0.01) {
      if (!cur) { cur = { y0: i * band, y1: 0, px: 0, x0: W, x1: 0 }; regions.push(cur); }
      cur.y1 = Math.min(H, (i + 1) * band); cur.px += bands[i]; cur.x0 = Math.min(cur.x0, bandMinX[i]); cur.x1 = Math.max(cur.x1, bandMaxX[i]);
    } else cur = null;
  }
  regions.sort((p, q) => q.px - p.px);
  const total = W * H;
  return {
    width: W, height: H, sizeA: [a.w, a.h], sizeB: [b.w, b.h], mismatch, total,
    strict: 1 - mismatch / total, fuzzy: 1 - blocksBad / (bw * bh),
    regions: regions.slice(0, 10).map((r) => ({ ...r, ratio: +(r.px / ((r.y1 - r.y0) * W)).toFixed(4) })),
    image: { w: W, h: H, data: out },
  };
}

/** Solid-colour icon with a simple glyph, used to generate the extension icons without shipping binaries. */
export function makeIcon(size) {
  const data = Buffer.alloc(size * size * 4), c = size / 2, R = size * 0.46;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = x + 0.5 - c, dy = y + 0.5 - c, d = Math.hypot(dx, dy), o = (y * size + x) * 4;
    const edge = Math.max(0, Math.min(1, R - d + 0.5));
    // paper-plane style wedge pointing up-right
    const u = (dx + dy) / size, v = (dx - dy) / size;
    const inGlyph = v > -0.12 && v < 0.34 && Math.abs(u) < (0.34 - v) * 0.55 && !(v < 0.08 && Math.abs(u) < 0.05 + (0.08 - v) * 0.6);
    const col = inGlyph ? [255, 255, 255] : [79, 70, 229];
    data[o] = col[0]; data[o + 1] = col[1]; data[o + 2] = col[2]; data[o + 3] = Math.round(255 * edge);
  }
  return encode({ w: size, h: size, data });
}
