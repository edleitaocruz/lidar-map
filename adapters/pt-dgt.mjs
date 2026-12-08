// Portugal mainland: DGT national LiDAR survey (2024), bare earth (MDT) and surface (MDS),
// 2 m and 50 cm, 1 km sheets in EPSG:3763. Sheets are downloaded once on demand (one per
// /api/fetch call so each call stays short), stored as compressed blocks, and cut into Web
// Mercator Terrarium tiles on request.
import zlib from 'node:zlib';
import { readTiff } from '../lib/tiff.mjs';
import { toPT, fromPT, tileBounds, tileToLonLat, bboxToPT } from '../lib/geo.mjs';
import { terrariumPNG } from '../lib/png.mjs';
import { getStoreFor } from '../lib/store.mjs';
import * as dgt from '../lib/dgt.mjs';

const BLOCK = 500;           // sheet block size in pixels
const CELL = 10000;          // index cell size in metres (EPSG:3763)
const PT_BOX = [-9.6, 36.9, -6.15, 42.2];
const MAX_SHEETS_PER_VIEW = 16;

const coll = (surf, level) => `${surf === 'dsm' ? 'MDS' : 'MDT'}-${level}`;
const levelForZoom = z => (z >= 16 ? '50cm' : '2m');
const intersects = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

export default {
  id: 'pt-dgt',
  name: 'Portugal · DGT LiDAR 2024',
  attribution: '© DGT – Direção-Geral do Território, LiDAR 2024, CC BY 4.0',
  licence: 'CC BY 4.0',
  surfaces: ['dtm', 'dsm'],
  resolution: '50 cm (2 m when zoomed out)',
  minZoom: 14,
  maxZoom: 18,
  needsPrepare: true,

  covers([w, s, e, n]) { return w < PT_BOX[2] && e > PT_BOX[0] && s < PT_BOX[3] && n > PT_BOX[1]; },

  async status() {
    if (!dgt.hasCredentials()) return { ready: false, code: 'no-credentials', message: 'Add your DGT login (DGT_EMAIL and DGT_PASSWORD) in Netlify to load Portugal’s 50 cm data. Until then you see the coarse global data.' };
    const s = await getStoreFor('dgt'), err = await s.getJSON('last-error');
    if (err && Date.now() - err.t < 10 * 60 * 1000 && err.code === 'bad-credentials') return { ready: false, code: err.code, message: 'DGT did not accept the email or password saved in Netlify. Check DGT_EMAIL and DGT_PASSWORD.' };
    return { ready: true };
  },

  /** Lists the sheets covering a view, sorted nearest-first, with whether each is already stored. */
  async prepare(bbox, z) {
    const level = levelForZoom(z);
    const center = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
    const out = [];
    for (const surf of this.surfaces) {
      const c = coll(surf, level);
      let items;
      try { items = await dgt.search(c, bbox); }
      catch (e) { await remember(e); throw e; }
      // Search lists every version of a sheet, newest first: keep one entry per sheet.
      const seenNum = new Set(); items = items.filter(it => !seenNum.has(it.num) && seenNum.add(it.num));
      await indexSearch(c, bbox, items);
      const sheets = await getStoreFor('sheets');
      for (const it of items) {
        const meta = await sheets.getJSON(`${c}/${it.num}/meta`);
        const cx = it.ring.reduce((a, p) => a + p[0], 0) / it.ring.length, cy = it.ring.reduce((a, p) => a + p[1], 0) / it.ring.length;
        out.push({ surf, coll: c, num: it.num, id: it.id, cached: !!meta, d: Math.hypot((cx - center[0]) * Math.cos(cy * Math.PI / 180), cy - center[1]) });
      }
    }
    out.sort((a, b) => a.d - b.d);
    const nums = [...new Set(out.map(o => o.num))];
    const keep = new Set(nums.slice(0, MAX_SHEETS_PER_VIEW));
    return { level, units: out.filter(o => keep.has(o.num)).map(({ d, ...o }) => o), truncated: nums.length > keep.size };
  },

  /** Downloads and stores one sheet. */
  async fetch({ coll: c, num }) {
    if (!/^(MDT|MDS)-(50cm|2m)$/.test(c) || !/^[\w-]+$/.test(num)) throw new Error('Bad sheet request');
    const sheets = await getStoreFor('sheets');
    if (await sheets.getJSON(`${c}/${num}/meta`)) return { cached: true };
    const item = await sheets.getJSON(`${c}/${num}/item`);
    if (!item) throw new Error('Unknown sheet: list the view first');
    // Download links are single-use and expire, so ask for a fresh one right before downloading.
    // DGT may list several versions of a sheet; try the newest first, then the others.
    let bytes, err;
    const [lo, la] = fromPT((item.rect[0] + item.rect[2]) / 2, (item.rect[1] + item.rect[3]) / 2), d = 0.0005;
    for (let round = 0; round < 2 && !bytes; round++) {
      let found;
      try { found = (await dgt.search(c, [lo - d, la - d, lo + d, la + d])).filter(it => it.num === num); }
      catch (e) { err = e; break; }
      if (!found.length) { err = new Error(`Sheet ${num} is no longer listed by DGT`); break; }
      if (process.env.LIDAR_DEBUG) console.log(`  [dgt] ${c} ${num}: ${found.map(f => `${f.id} v${f.version || '?'}`).join(', ')}`);
      // Each search hands out single-use links, so every candidate after a failure needs a new search.
      const cand = found[Math.min(round, found.length - 1)];
      try { bytes = await dgt.download(cand.href); }
      catch (e) { err = e; if (!e.retryable) break; }
      if (!bytes && found.length === 1 && round === 0) continue;
    }
    if (!bytes) { await remember(err); throw err; }
    const t = readTiff(bytes);
    const nbx = Math.ceil(t.w / BLOCK), nby = Math.ceil(t.h / BLOCK);
    const writes = [];
    for (let by = 0; by < nby; by++) for (let bx = 0; bx < nbx; bx++) {
      const bw = Math.min(BLOCK, t.w - bx * BLOCK), bh = Math.min(BLOCK, t.h - by * BLOCK), blk = new Float32Array(bw * bh);
      for (let r = 0; r < bh; r++) blk.set(t.z.subarray((by * BLOCK + r) * t.w + bx * BLOCK, (by * BLOCK + r) * t.w + bx * BLOCK + bw), r * bw);
      writes.push(sheets.setBytes(`${c}/${num}/b${bx}_${by}`, zlib.deflateSync(Buffer.from(blk.buffer), { level: 4 })));
    }
    await Promise.all(writes);
    const meta = { w: t.w, h: t.h, x0: t.x0, y0: t.y0, rx: t.rx, ry: t.ry, nbx, nby, epsg: t.epsg, bytes: bytes.length, info: t.info };
    await sheets.setJSON(`${c}/${num}/meta`, meta);
    // Record the true sheet footprint for tile lookups.
    await addToIndex(c, num, [t.x0, t.y0 - t.h * t.ry, t.x0 + t.w * t.rx, t.y0]);
    return { cached: false, bytes: bytes.length, w: t.w, h: t.h };
  },

  /** Renders one Web Mercator tile. Returns { status: 'ok', png } or { status: 'missing' | 'unsearched' }. */
  async tile(surf, z, x, y) {
    if (z < this.minZoom) return { status: 'outside' };
    const tiles = await getStoreFor('tiles'), key = `${surf}/${z}/${x}/${y}`;
    const hit = await tiles.getBytes(key);
    if (hit) return { status: 'ok', png: hit };
    const c = coll(surf, levelForZoom(Math.min(z, this.maxZoom)));
    const rect = bboxToPT(tileBounds(z, x, y));
    const idx = await readIndex(c, rect);
    if (!covered(idx.searched, rect)) return { status: 'unsearched' };
    const needed = Object.entries(idx.sheets).filter(([, r]) => intersects(r, rect));
    const sheets = await getStoreFor('sheets'), metas = {};
    for (const [num] of needed) { const m = await sheets.getJSON(`${c}/${num}/meta`); if (!m) return { status: 'missing', missing: [num] }; metas[num] = m; }
    const blocks = new Map();
    const block = async (num, bx, by) => {
      const k = `${num}/${bx}_${by}`;
      if (!blocks.has(k)) { const b = await sheets.getBytes(`${c}/${num}/b${bx}_${by}`); blocks.set(k, b ? new Float32Array(zlib.inflateSync(b).buffer.slice(0)) : null); }
      return blocks.get(k);
    };
    // Pre-load every block the tile touches.
    for (const [num, m] of Object.entries(metas)) {
      const c0 = Math.max(0, Math.floor((rect[0] - m.x0) / m.rx / BLOCK)), c1 = Math.min(m.nbx - 1, Math.floor((rect[2] - m.x0) / m.rx / BLOCK));
      const r0 = Math.max(0, Math.floor((m.y0 - rect[3]) / m.ry / BLOCK)), r1 = Math.min(m.nby - 1, Math.floor((m.y0 - rect[1]) / m.ry / BLOCK));
      const jobs = []; for (let by = r0; by <= r1; by++) for (let bx = c0; bx <= c1; bx++) jobs.push(block(num, bx, by));
      await Promise.all(jobs);
    }
    const list = Object.entries(metas);
    const val = (E, N) => {
      for (const [num, m] of list) {
        const col = (E - m.x0) / m.rx, row = (m.y0 - N) / m.ry;
        if (col < 0 || row < 0 || col >= m.w || row >= m.h) continue;
        const ci = Math.floor(col), ri = Math.floor(row), b = blocks.get(`${num}/${Math.floor(ci / BLOCK)}_${Math.floor(ri / BLOCK)}`);
        if (!b) return NaN;
        const bw = Math.min(BLOCK, m.w - Math.floor(ci / BLOCK) * BLOCK);
        return b[(ri % BLOCK) * bw + (ci % BLOCK)];
      }
      return NaN;
    };
    // Bilinear sampling at pixel centres, in sheet pixel space.
    const out = new Float32Array(256 * 256);
    const res = metas[list[0]?.[0]]?.rx || 1;
    for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) {
      const [lon, lat] = tileToLonLat(z, x + (px + 0.5) / 256, y + (py + 0.5) / 256), [E, N] = toPT(lon, lat);
      const fx = E / res - 0.5, fy = N / res + 0.5, ix = Math.floor(fx), iy = Math.ceil(fy), tx = fx - ix, ty = iy - fy;
      const a = val((ix + 0.5) * res, (iy - 0.5) * res), b = val((ix + 1.5) * res, (iy - 0.5) * res);
      const c2 = val((ix + 0.5) * res, (iy - 1.5) * res), d = val((ix + 1.5) * res, (iy - 1.5) * res);
      let v;
      if (a === a && b === b && c2 === c2 && d === d) v = (a * (1 - tx) + b * tx) * (1 - ty) + (c2 * (1 - tx) + d * tx) * ty;
      else v = val(E, N);
      out[py * 256 + px] = v;
    }
    const png = terrariumPNG(out);
    // Only keep tiles built from complete data, so a failed block read never becomes a permanent hole.
    if (![...blocks.values()].some(b => b === null)) await tiles.setBytes(key, png);
    return { status: 'ok', png };
  },

  diagnose: () => dgt.diagnose(),
};

/* ---------- index: which sheets exist where, and which areas were searched ---------- */
const cellsFor = r => { const out = []; for (let cx = Math.floor(r[0] / CELL); cx <= Math.floor(r[2] / CELL); cx++) for (let cy = Math.floor(r[1] / CELL); cy <= Math.floor(r[3] / CELL); cy++) out.push(`${cx}_${cy}`); return out; };

async function indexSearch(c, bbox, items) {
  const sheets = await getStoreFor('sheets');
  const rect = bboxToPT(bbox);
  // Shrink the searched rectangle slightly so rounding never claims ground outside the query.
  const searched = [rect[0] + 1, rect[1] + 1, rect[2] - 1, rect[3] - 1];
  const footprints = items.map(it => {
    const pts = it.ring.map(([lo, la]) => toPT(lo, la));
    const r = [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))].map(v => Math.round(v));
    return [it, r];
  });
  await Promise.all(footprints.map(([it, r]) => sheets.setJSON(`${c}/${it.num}/item`, { id: it.id, href: it.href, rect: r })));
  const idx = await getStoreFor('index');
  for (const cell of cellsFor(rect)) {
    const k = `${c}/${cell}`, cur = (await idx.getJSON(k)) || { sheets: {}, searched: [] };
    for (const [it, r] of footprints) if (cellsFor(r).includes(cell)) cur.sheets[it.num] = cur.sheets[it.num] || r;
    cur.searched.push(searched);
    if (cur.searched.length > 200) cur.searched = cur.searched.slice(-200);
    await idx.setJSON(k, cur);
  }
}

async function addToIndex(c, num, r) {
  const idx = await getStoreFor('index');
  for (const cell of cellsFor(r)) {
    const k = `${c}/${cell}`, cur = (await idx.getJSON(k)) || { sheets: {}, searched: [] };
    cur.sheets[num] = r.map(v => Math.round(v));
    await idx.setJSON(k, cur);
  }
}

async function readIndex(c, rect) {
  const idx = await getStoreFor('index'), out = { sheets: {}, searched: [] };
  for (const cell of cellsFor(rect)) {
    const cur = await idx.getJSON(`${c}/${cell}`);
    if (cur) { Object.assign(out.sheets, cur.sheets); out.searched.push(...cur.searched); }
  }
  return out;
}

function covered(rects, r) {
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const x = r[0] + (r[2] - r[0]) * (0.02 + 0.96 * i / 4), y = r[1] + (r[3] - r[1]) * (0.02 + 0.96 * j / 4);
    if (!rects.some(q => x >= q[0] && x <= q[2] && y >= q[1] && y <= q[3])) return false;
  }
  return true;
}

async function remember(e) {
  try { const s = await getStoreFor('dgt'); await s.setJSON('last-error', { code: e.code || 'error', message: e.message, t: Date.now() }); } catch {}
}
export { fromPT };
