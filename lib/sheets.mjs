// Reading stored DGT sheets (data/sheets: meta + deflated Float32 blocks of 500 × 500) as whole grids.
import zlib from 'node:zlib';

const BLOCK = 500;

/** A stored sheet as { z: Float32Array (NaN = no data), w, h, left, top, rx, ry } with left/top the outer corner (EPSG:3763 metres). */
export async function readSheet(sheets, coll, num) {
  const m = await sheets.getJSON(`${coll}/${num}/meta`); if (!m) return null;
  const item = (await sheets.getJSON(`${coll}/${num}/item`)) || {};
  const z = new Float32Array(m.w * m.h).fill(NaN);
  for (let by = 0; by < m.nby; by++) for (let bx = 0; bx < m.nbx; bx++) {
    const b = await sheets.getBytes(`${coll}/${num}/b${bx}_${by}`); if (!b) continue;
    const raw = zlib.inflateSync(b), blk = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const bw = Math.min(BLOCK, m.w - bx * BLOCK), bh = blk.length / bw;
    for (let r = 0; r < bh; r++) z.set(blk.subarray(r * bw, (r + 1) * bw), (by * BLOCK + r) * m.w + bx * BLOCK);
  }
  for (let i = 0; i < z.length; i++) if (z[i] < -9000) z[i] = NaN;
  // DGT ties its sheets at the centre of the corner pixel: the outer corner is half a pixel further out.
  const half = Math.abs((m.x0 / m.rx) % 1) === 0.5;
  // Placed by the raster's own corner, not the catalogue's square: sheets at the edge of the survey are cut short.
  const left = half ? m.x0 - m.rx / 2 : m.x0, top = half ? m.y0 + Math.abs(m.ry) / 2 : m.y0;
  return { z, w: m.w, h: m.h, left, top, rx: m.rx, ry: Math.abs(m.ry), id: item.id || `${coll}-${num}` };
}
