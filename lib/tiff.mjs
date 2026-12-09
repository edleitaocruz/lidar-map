// Minimal GeoTIFF reader for single-band elevation rasters.
// Supports classic TIFF (not BigTIFF), strips or tiles, compression none / LZW / Deflate / ZSTD (when
// the Node runtime has zlib.zstdDecompressSync), predictors 1/2/3, 32/64-bit float and 16/32-bit ints.
import zlib from 'node:zlib';

const T = {
  W: 256, H: 257, BPS: 258, COMP: 259, STRIP_OFF: 273, SPP: 277, RPS: 278, STRIP_CNT: 279, PLANAR: 284,
  PRED: 317, TW: 322, TH: 323, TILE_OFF: 324, TILE_CNT: 325, SFMT: 339,
  SCALE: 33550, TIE: 33922, TRANSFORM: 34264, GEOKEYS: 34735, NODATA: 42113,
};
const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };

/** opts.needGeo = false: accept a TIFF without location tags (the caller already knows where it lies). */
export function readTiff(buf, { needGeo = true } = {}) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const le = u8[0] === 0x49;
  if (!(le || u8[0] === 0x4d)) throw new Error('Not a TIFF file');
  const magic = dv.getUint16(2, le);
  if (magic === 43) throw new Error('BigTIFF is not supported yet');
  if (magic !== 42) throw new Error('Not a TIFF file');
  const ifd = dv.getUint32(4, le);
  const n = dv.getUint16(ifd, le), tags = {};
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12, tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
    const size = (SIZES[type] || 1) * count, off = size <= 4 ? e + 8 : dv.getUint32(e + 8, le);
    const read = k => {
      const p = off + k * (SIZES[type] || 1);
      switch (type) {
        case 3: return dv.getUint16(p, le); case 4: return dv.getUint32(p, le); case 8: return dv.getInt16(p, le);
        case 9: return dv.getInt32(p, le); case 11: return dv.getFloat32(p, le); case 12: return dv.getFloat64(p, le);
        case 5: return dv.getUint32(p, le) / dv.getUint32(p + 4, le);
        default: return u8[p];
      }
    };
    if (type === 2) tags[tag] = new TextDecoder().decode(u8.subarray(off, off + count)).replace(/\0+$/, '');
    else { const v = []; for (let k = 0; k < count; k++) v.push(read(k)); tags[tag] = v; }
  }
  const one = (t, d) => (tags[t] ? tags[t][0] : d);
  const w = one(T.W), h = one(T.H), bps = one(T.BPS, 8), comp = one(T.COMP, 1), pred = one(T.PRED, 1);
  const spp = one(T.SPP, 1), sfmt = one(T.SFMT, 1), planar = one(T.PLANAR, 1);
  if (spp !== 1 && planar !== 2) throw new Error(`Expected one band, got ${spp}`);
  const scale = tags[T.SCALE], tie = tags[T.TIE], tf = tags[T.TRANSFORM];
  let geo;
  if (scale && tie) geo = { x0: tie[3] - tie[0] * scale[0], y0: tie[4] + tie[1] * scale[1], rx: scale[0], ry: scale[1] };
  else if (tf && tf.length >= 8) geo = { x0: tf[3], y0: tf[7], rx: tf[0], ry: -tf[5] };      // ModelTransformation (no rotation)
  else if (!needGeo) geo = { x0: null, y0: null, rx: null, ry: null };
  else throw new Error('GeoTIFF has no georeferencing tags');
  let epsg = null;
  if (tags[T.GEOKEYS]) { const g = tags[T.GEOKEYS]; for (let i = 4; i + 3 < g.length; i += 4) if (g[i] === 3072) epsg = g[i + 3]; }
  const nodata = typeof tags[T.NODATA] === 'string' ? parseFloat(tags[T.NODATA]) : NaN;
  const tiled = !!tags[T.TILE_OFF];
  const bw = tiled ? one(T.TW) : w, bh = tiled ? one(T.TH) : one(T.RPS, h);
  const offs = tiled ? tags[T.TILE_OFF] : tags[T.STRIP_OFF], cnts = tiled ? tags[T.TILE_CNT] : tags[T.STRIP_CNT];
  const bpp = bps / 8, across = Math.ceil(w / bw);
  const out = new Float32Array(w * h);
  for (let b = 0; b < offs.length; b++) {
    const raw = u8.subarray(offs[b], offs[b] + cnts[b]);
    const rowsInBlock = tiled ? bh : Math.min(bh, h - b * bh);
    const expect = bw * rowsInBlock * bpp;
    let data = decompress(raw, comp, expect);
    if (data.length < expect) { const p = new Uint8Array(expect); p.set(data); data = p; }
    undoPredictor(data, pred, bw, rowsInBlock, bpp, le);
    const bdv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const get = sampleReader(bdv, bps, sfmt, pred === 3 ? false : le);
    const bx = tiled ? (b % across) * bw : 0, by = tiled ? Math.floor(b / across) * bh : b * bh;
    for (let r = 0; r < rowsInBlock; r++) {
      const Y = by + r; if (Y >= h) break;
      for (let c = 0; c < bw; c++) {
        const X = bx + c; if (X >= w) break;
        let v = get((r * bw + c) * bpp);
        if (v === nodata || v < -1e5 || v > 1e5) v = NaN;
        out[Y * w + X] = v;
      }
    }
  }
  return { w, h, ...geo, epsg, nodata, z: out, info: { comp, pred, bps, sfmt, tiled } };
}

function sampleReader(dv, bps, sfmt, le) {
  if (sfmt === 3 && bps === 32) return o => dv.getFloat32(o, le);
  if (sfmt === 3 && bps === 64) return o => dv.getFloat64(o, le);
  if (sfmt === 2 && bps === 16) return o => dv.getInt16(o, le);
  if (sfmt === 2 && bps === 32) return o => dv.getInt32(o, le);
  if (bps === 16) return o => dv.getUint16(o, le);
  if (bps === 32) return o => dv.getUint32(o, le);
  if (bps === 8) return o => dv.getUint8(o);
  throw new Error(`Unsupported sample format ${sfmt}/${bps}`);
}

function decompress(raw, comp, expect) {
  switch (comp) {
    case 1: return raw;
    case 5: return lzw(raw, expect);
    case 8: case 32946: return new Uint8Array(zlib.inflateSync(raw));
    case 50000:
      if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('ZSTD-compressed GeoTIFF needs a newer Node runtime');
      return new Uint8Array(zlib.zstdDecompressSync(raw));
    default: throw new Error(`Unsupported TIFF compression ${comp}`);
  }
}

// TIFF-flavoured LZW: MSB-first codes, 9..12 bits, "early change".
export function lzw(src, expect) {
  const out = new Uint8Array(expect + 4096);
  let op = 0, bitPos = 0;
  const dictStart = new Int32Array(4096), dictLen = new Int32Array(4096);
  let next = 258, width = 9, havePrev = false, prevStart = 0, prevLen = 0;
  const total = src.length * 8;
  const readCode = () => {
    if (bitPos + width > total) return 257;
    let v = 0;
    for (let i = 0; i < width; i++) { const bp = bitPos + i; v = (v << 1) | ((src[bp >> 3] >> (7 - (bp & 7))) & 1); }
    bitPos += width; return v;
  };
  for (;;) {
    const code = readCode();
    if (code === 257) break;
    if (code === 256) { next = 258; width = 9; havePrev = false; continue; }
    const start = op; let len;
    if (code < 256) { out[op++] = code; len = 1; }
    else if (code < next) { len = dictLen[code]; out.copyWithin(op, dictStart[code], dictStart[code] + len); op += len; }
    else if (havePrev && code === next) { len = prevLen + 1; out.copyWithin(op, prevStart, prevStart + prevLen); out[op + prevLen] = out[prevStart]; op += len; }
    else throw new Error('Corrupt LZW data');
    // New entry = previous string + first byte of this one; it sits contiguously in the output.
    if (havePrev && next < 4096) { dictStart[next] = prevStart; dictLen[next] = prevLen + 1; next++; }
    havePrev = true; prevStart = start; prevLen = len;
    if (next + 1 >= (1 << width) && width < 12) width++;
    if (op > expect) break;
  }
  return out.subarray(0, Math.min(op, expect));
}

function undoPredictor(d, pred, w, rows, bpp, le) {
  if (pred === 2) {
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    for (let r = 0; r < rows; r++) {
      const o = r * w * bpp;
      for (let c = 1; c < w; c++) {
        const p = o + c * bpp, q = p - bpp;
        if (bpp === 1) d[p] = (d[p] + d[q]) & 255;
        else if (bpp === 2) dv.setUint16(p, (dv.getUint16(p, le) + dv.getUint16(q, le)) & 0xffff, le);
        else if (bpp === 4) dv.setUint32(p, (dv.getUint32(p, le) + dv.getUint32(q, le)) >>> 0, le);
      }
    }
  } else if (pred === 3) {
    // Floating-point predictor: bytes differenced along the row, stored as byte planes (big-endian order).
    const rowBytes = w * bpp, tmp = new Uint8Array(rowBytes);
    for (let r = 0; r < rows; r++) {
      const o = r * rowBytes;
      for (let i = 1; i < rowBytes; i++) d[o + i] = (d[o + i] + d[o + i - 1]) & 255;
      tmp.set(d.subarray(o, o + rowBytes));
      for (let c = 0; c < w; c++) for (let b = 0; b < bpp; b++) d[o + c * bpp + b] = tmp[b * w + c];
    }
  }
}
