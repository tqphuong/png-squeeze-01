// Lossless PNG re-encoder for make.fun's png-squeeze bounty.
// Reads each screenshot under the input dir, writes the identical pixels as
// the smallest PNG it can build: colour-type reduction (palette / grey /
// grey+alpha / RGB / RGBA, always exact, transparent pixels keep their
// colour), a per-row choice among the five PNG filters, and deflate level 9
// under two strategies, keeping the smallest candidate. Deterministic.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { deflateSync, inflateSync, constants } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii');
  data.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function decodePng(buf) {
  let pos = 8, width = 0, height = 0, colourType = 6;
  let palette = null, trns = null; const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colourType = data[9]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idats.push(Buffer.from(data));
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  const stride = width * ch;
  const px = new Uint8Array(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[rp++];
    const rowOff = y * stride, prevOff = rowOff - stride;
    for (let i = 0; i < stride; i++) {
      const v = raw[rp++]; const a = i >= ch ? px[rowOff + i - ch] : 0;
      const b = y > 0 ? px[prevOff + i] : 0; const c = y > 0 && i >= ch ? px[prevOff + i - ch] : 0;
      let out;
      switch (f) {
        case 0: out = v; break;
        case 1: out = v + a; break;
        case 2: out = v + b; break;
        case 3: out = v + ((a + b) >> 1); break;
        default: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); out = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      }
      px[rowOff + i] = out & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    const s = i * ch, d = i * 4;
    if (colourType === 6) { rgba[d] = px[s]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s + 2]; rgba[d + 3] = px[s + 3]; }
    else if (colourType === 2) { rgba[d] = px[s]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s + 2]; rgba[d + 3] = 255; }
    else if (colourType === 0) { rgba[d] = rgba[d + 1] = rgba[d + 2] = px[s]; rgba[d + 3] = 255; }
    else if (colourType === 4) { rgba[d] = rgba[d + 1] = rgba[d + 2] = px[s]; rgba[d + 3] = px[s + 1]; }
    else { const p = px[s] * 3; rgba[d] = palette[p]; rgba[d + 1] = palette[p + 1]; rgba[d + 2] = palette[p + 2]; rgba[d + 3] = trns && px[s] < trns.length ? trns[px[s]] : 255; }
  }
  return { width, height, rgba };
}

function filterRow(type, row, prev, bpp, out) {
  for (let i = 0; i < row.length; i++) {
    const x = row[i], a = i >= bpp ? row[i - bpp] : 0, b = prev ? prev[i] : 0, c = prev && i >= bpp ? prev[i - bpp] : 0;
    let v;
    switch (type) {
      case 0: v = x; break;
      case 1: v = x - a; break;
      case 2: v = x - b; break;
      case 3: v = x - ((a + b) >> 1); break;
      default: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
    }
    out[i] = v & 0xff;
  }
}
function rowScore(buf) { let s = 0; for (let i = 0; i < buf.length; i++) { const v = buf[i]; s += v < 128 ? v : 256 - v; } return s; }

function encodeFiltered(rowsData, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * (1 + stride));
  const cand = new Uint8Array(stride), best = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = rowsData.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? rowsData.subarray((y - 1) * stride, y * stride) : null;
    let bestType = 0, bestScore = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, row, prev, bpp, cand);
      const s = rowScore(cand);
      if (s < bestScore) { bestScore = s; bestType = t; best.set(cand); }
    }
    const off = y * (1 + stride); out[off] = bestType; out.set(best, off + 1);
  }
  return out;
}

function buildPng(width, height, colourType, extraChunks, filtered) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = colourType;
  const head = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  let best = null;
  for (const strategy of [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED]) {
    const idat = deflateSync(filtered, { level: 9, memLevel: 9, strategy });
    const png = Buffer.concat([head, chunk('IHDR', ihdr), ...extraChunks, chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
    if (!best || png.length < best.length) best = png;
  }
  return best;
}

function encodeBest(width, height, rgba) {
  const n = width * height;
  let allOpaque = true, allGrey = true;
  const colourMap = new Map();
  for (let i = 0; i < n; i++) {
    const d = i * 4, r = rgba[d], g = rgba[d + 1], b = rgba[d + 2], a = rgba[d + 3];
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (colourMap.size <= 256) { const key = (r << 24) | (g << 16) | (b << 8) | a; if (!colourMap.has(key)) colourMap.set(key, colourMap.size); }
  }
  const candidates = [];
  if (colourMap.size <= 256) {
    const keys = [...colourMap.keys()];
    const plte = Buffer.alloc(keys.length * 3); const trnsArr = [];
    let needTrns = false, trnsLen = 0;
    keys.forEach((key, idx) => {
      plte[idx * 3] = (key >>> 24) & 0xff; plte[idx * 3 + 1] = (key >>> 16) & 0xff; plte[idx * 3 + 2] = (key >>> 8) & 0xff;
      const a = key & 0xff; trnsArr.push(a); if (a !== 255) { needTrns = true; trnsLen = idx + 1; }
    });
    const idxData = new Uint8Array(n);
    for (let i = 0; i < n; i++) { const d = i * 4; idxData[i] = colourMap.get((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]); }
    const chunks = [chunk('PLTE', plte)];
    if (needTrns) chunks.push(chunk('tRNS', Buffer.from(trnsArr.slice(0, trnsLen))));
    candidates.push(buildPng(width, height, 3, chunks, encodeFiltered(idxData, width, height, 1)));
  }
  if (allGrey) {
    if (allOpaque) {
      const data = new Uint8Array(n);
      for (let i = 0; i < n; i++) data[i] = rgba[i * 4];
      candidates.push(buildPng(width, height, 0, [], encodeFiltered(data, width, height, 1)));
    } else {
      const data = new Uint8Array(n * 2);
      for (let i = 0; i < n; i++) { data[i * 2] = rgba[i * 4]; data[i * 2 + 1] = rgba[i * 4 + 3]; }
      candidates.push(buildPng(width, height, 4, [], encodeFiltered(data, width, height, 2)));
    }
  }
  if (allOpaque && !allGrey) {
    const data = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) { data[i * 3] = rgba[i * 4]; data[i * 3 + 1] = rgba[i * 4 + 1]; data[i * 3 + 2] = rgba[i * 4 + 2]; }
    candidates.push(buildPng(width, height, 2, [], encodeFiltered(data, width, height, 3)));
  }
  if (!allOpaque && !allGrey) {
    candidates.push(buildPng(width, height, 6, [], encodeFiltered(rgba, width, height, 4)));
  }
  let best = candidates[0];
  for (const c of candidates) if (c.length < best.length) best = c;
  return best;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
for (const id of ids) {
  const { width, height, rgba } = decodePng(readFileSync(`${I}/${id}/image.png`));
  const out = encodeBest(width, height, rgba);
  mkdirSync(`${O}/${id}`, { recursive: true });
  writeFileSync(`${O}/${id}/image.png`, out);
}
