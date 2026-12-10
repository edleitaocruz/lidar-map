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
const MAX_SHEETS_PER_VIEW = 120;   // 2 m sheets for one "load this screen" request

const coll = (surf, level) => `${surf === 'dsm' ? 'MDS' : 'MDT'}-${level}`;
const MAX_RINGS = 8, MAX_CELLS = 400;
const sheetRect = m => [m.x0, m.y0 - m.h * m.ry, m.x0 + m.w * m.rx, m.y0];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const intersects = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

export default {
  id: 'pt-dgt',
  name: 'Portugal · DGT LiDAR 2024',
  attribution: '© DGT – Direção-Geral do Território, LiDAR 2024, CC BY 4.0',
  licence: 'CC BY 4.0',
  surfaces: ['dtm', 'dsm'],
  resolution: '2 m everywhere, 50 cm in areas you load',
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

  /** Lists the 2 m sheets covering a view, sorted nearest-first, with whether each is already stored.
   *  The 50 cm sheets are only downloaded for areas the user loads (see area()). */
  async prepare(bbox, z, surfaces = null) {
    const level = '2m';
    const center = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
    const out = [];
    for (const surf of surfaces || this.surfaces) {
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
    if (c.endsWith('50cm')) {
      try { const st = await getStoreFor('dgt'), cur = (await st.getJSON('stats-50cm')) || { n: 0, bytes: 0 }; await st.setJSON('stats-50cm', { n: cur.n + 1, bytes: cur.bytes + bytes.length }); } catch {}
    }
    // Record the true sheet footprint for tile lookups.
    await addToIndex(c, num, [t.x0, t.y0 - t.h * t.ry, t.x0 + t.w * t.rx, t.y0]);
    return { cached: false, bytes: bytes.length, w: t.w, h: t.h };
  },

  /** The 1 km sheet squares of an area, chosen one of three ways:
   *    { lon, lat, rings }  the square under a pin plus rings around it, rounded towards a circle
   *                         (a cell is in when di² + dj² ≤ (rings + ½)²)
   *    { poly: [[lon,lat],…] }  every square a drawn shape touches
   *    { ids: ['i_j',…] }       exactly these squares (ids from an earlier answer)
   *  plus optionally toggle: [lon, lat] to add or remove the square at that point.
   *  Lists, per square, the 50 cm sheets DGT has there and whether each is stored. Searches DGT only for
   *  ground not listed before. */
  async area({ lon, lat, rings, poly, ids, toggle }) {
    let set, k = 0, center;
    if (Array.isArray(poly) && poly.length >= 3) {
      set = cellsInPolygon(poly.map(([x, y]) => toPT(x, y)));
    } else if (Array.isArray(ids) && ids.length) {
      set = new Set(ids.filter(id => /^-?\d+_-?\d+$/.test(id)));
    } else {
      k = clamp(Math.round(Number(rings) || 0), 0, MAX_RINGS);
      const [E, N] = toPT(lon, lat), ci = Math.floor(E / 1000), cj = Math.floor(N / 1000);
      set = new Set(); center = [ci, cj];
      for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) if (di * di + dj * dj <= (k + 0.5) ** 2) set.add(`${ci + di}_${cj + dj}`);
    }
    if (toggle) { const [E, N] = toPT(toggle[0], toggle[1]), id = `${Math.floor(E / 1000)}_${Math.floor(N / 1000)}`; if (set.has(id)) set.delete(id); else set.add(id); }
    if (!set.size) return { rings: k, maxRings: MAX_RINGS, cells: [], ids: [], maxCells: MAX_CELLS, mbPerSheet: 10, measured: false };
    if (set.size > MAX_CELLS) { const e = new Error(`That shape covers ${set.size} squares; the most is ${MAX_CELLS}. Draw a smaller one.`); e.code = 'too-big'; throw e; }
    const list = [...set].map(id => id.split('_').map(Number));
    if (!center) center = [Math.round(list.reduce((a, c) => a + c[0], 0) / list.length), Math.round(list.reduce((a, c) => a + c[1], 0) / list.length)];
    const rect = [Math.min(...list.map(c => c[0])) * 1000 + 1, Math.min(...list.map(c => c[1])) * 1000 + 1, (Math.max(...list.map(c => c[0])) + 1) * 1000 - 1, (Math.max(...list.map(c => c[1])) + 1) * 1000 - 1];
    const sheets = await getStoreFor('sheets'), byCell = {};
    for (const surf of this.surfaces) {
      const c = coll(surf, '50cm');
      let idx = await readIndex(c, rect);
      if (!covered(idx.searched, rect)) {
        // Search two squares wider than asked, so growing the area usually needs no new search.
        const m = 2000, bbox = ptRectToLonLat([rect[0] - m, rect[1] - m, rect[2] + m, rect[3] + m]);
        let items;
        try { items = await dgt.search(c, bbox); } catch (e) { await remember(e); throw e; }
        const seen = new Set(); items = items.filter(it => !seen.has(it.num) && seen.add(it.num));
        await indexSearch(c, bbox, items);
        idx = await readIndex(c, rect);
      }
      for (const [num, r] of Object.entries(idx.sheets)) {
        const key = `${Math.floor((r[0] + r[2]) / 2000)}_${Math.floor((r[1] + r[3]) / 2000)}`;
        (byCell[key] ||= {})[surf] = { coll: c, num };
      }
    }
    const cells = [];
    for (const [i, j] of list.sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
      const e = byCell[`${i}_${j}`] || {}, units = [];
      for (const surf of this.surfaces) if (e[surf]) units.push({ surf, ...e[surf], stored: !!(await sheets.getJSON(`${e[surf].coll}/${e[surf].num}/meta`)) });
      const ring = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => fromPT(a * 1000, b * 1000).map(v => +v.toFixed(6)));
      cells.push({ id: `${i}_${j}`, di: i - center[0], dj: j - center[1], ring, units });
    }
    const st = await (await getStoreFor('dgt')).getJSON('stats-50cm');
    return { rings: k, maxRings: MAX_RINGS, maxCells: MAX_CELLS, ids: cells.map(c => c.id), cells, mbPerSheet: st && st.n ? Math.round(st.bytes / st.n / 1e5) / 10 : 10, measured: !!(st && st.n) };
  },

  /** Everything stored: per collection, the sheet numbers and their size on disk, plus the map pieces. */
  async storage() {
    const sheets = await getStoreFor('sheets'), tiles = await getStoreFor('tiles'), out = { colls: {}, tiles: { count: 0, bytes: 0 } };
    for (const { key, size } of await sheets.list('')) {
      const [c, num, part] = key.split('/'); if (!part || part === 'item') continue;
      const e = (out.colls[c] ||= { sheets: {}, bytes: 0 });
      const sh = (e.sheets[num] ||= { bytes: 0, stored: false });
      sh.bytes += size || 0; e.bytes += size || 0; if (part === 'meta') sh.stored = true;
    }
    for (const { size } of await tiles.list('')) { out.tiles.count++; out.tiles.bytes += size || 0; }
    return out;
  },

  /** Deletes stored sheets ({ coll, num }) and the map pieces made from them. Returns bytes freed (0 if unknown). */
  async deleteUnits(units) {
    const sheets = await getStoreFor('sheets'), tiles = await getStoreFor('tiles');
    let freed = 0;
    // Each sheet is its meta plus nbx × nby blocks: delete exactly those, several at a time.
    await pool(units, 8, async u => {
      const m = await sheets.getJSON(`${u.coll}/${u.num}/meta`); if (!m) return;
      const keys = [];
      for (let by = 0; by < m.nby; by++) for (let bx = 0; bx < m.nbx; bx++) keys.push(`${u.coll}/${u.num}/b${bx}_${by}`);
      // (await first, then add: "freed += await …" would read freed before the wait and lose the other workers' bytes)
      for (const k of keys) { const n = (await sheets.del(k)) || 0; freed += n; }
      const n = (await sheets.del(`${u.coll}/${u.num}/meta`)) || 0; freed += n;
    });
    // Pieces drawn from a deleted 50 cm sheet have its number after "~"; pieces from 2 m sheets are dropped by area.
    const nums = new Set(units.filter(u => u.coll.endsWith('50cm')).map(u => u.num)), has2m = units.some(u => u.coll.endsWith('2m'));
    const doomed = (await tiles.list('', { sizes: false })).filter(({ key }) => {
      if (key === 'format') return false;
      const fine = key.includes('~') ? key.split('~')[1].split('.') : [];
      return fine.some(n => nums.has(n)) || (has2m && !fine.length);
    });
    await pool(doomed, 16, async ({ key }) => { const n = (await tiles.del(key)) || 0; freed += n; });
    return freed;
  },

  /** Whether each sheet is stored, for a list of { coll, num }. */
  async stored(units) {
    const sheets = await getStoreFor('sheets');
    return Promise.all(units.map(async u => !!(await sheets.getJSON(`${u.coll}/${u.num}/meta`))));
  },

  /** Renders one Web Mercator tile from the stored 50 cm sheets (from zoom 16, where loaded) and the
   *  2 m sheets everywhere else. Returns { status: 'ok', png, partial? } or { status: 'missing' | 'unsearched' }.
   *  partial means stored 50 cm data was drawn but the 2 m data around it is not ready yet. */
  async tile(surf, z, x, y, { fineOnly = false } = {}) {
    if (z < this.minZoom) return { status: 'outside' };
    const rect = bboxToPT(tileBounds(z, x, y)), sheets = await getStoreFor('sheets');
    const list = [], cF = coll(surf, '50cm');
    // Loaded 50 cm sheets are used from zoom 15, so a whole area (e.g. its 3D shape) can come from them.
    if (z >= 15) {
      const idx = await readIndex(cF, rect);
      for (const [num, r] of Object.entries(idx.sheets)) if (intersects(r, rect)) { const m = await sheets.getJSON(`${cF}/${num}/meta`); if (m) list.push({ c: cF, num, m }); }
    }
    let need = null;
    // fineOnly: 2 m terrain is switched off, so only loaded 50 cm sheets are drawn (the rest stays empty).
    if (fineOnly && !list.length) return { status: 'missing' };
    if (fineOnly && !covered(list.map(s => sheetRect(s.m)), rect)) var fineGap = true;
    else if (!covered(list.map(s => sheetRect(s.m)), rect)) {
      const c2 = coll(surf, '2m'), idx = await readIndex(c2, rect);
      if (!covered(idx.searched, rect)) need = 'unsearched';
      else for (const [num, r] of Object.entries(idx.sheets)) {
        if (!intersects(r, rect)) continue;
        const m = await sheets.getJSON(`${c2}/${num}/meta`);
        if (m) list.push({ c: c2, num, m }); else need = 'missing';
      }
      if (need && !list.length) return { status: need };
    }
    const fine = list.filter(s => s.c === cF).map(s => s.num).sort();
    const tiles = await getStoreFor('tiles'); await tileFormat(tiles);
    const key = `${surf}/${z}/${x}/${y}${fine.length ? '~' + fine.join('.') : ''}`;
    if (!need && !fineGap) { const hit = await tiles.getBytes(key); if (hit) return { status: 'ok', png: hit }; }
    // Pre-load every block the tile touches (plus a pixel around it, for smooth sheet joins).
    // Ground size of one tile pixel (PT-TM06 metres). Where it spans several sheet pixels, each tile pixel is the
    // average of the sheet pixels under it: picking one would alias the survey's fine regular patterns (scan lines,
    // terrace walls) into long false straight lines when zoomed out, and in the 3D model of bigger areas.
    const mpp = (rect[2] - rect[0]) / 256;
    const blocks = new Map(), bk = (s, bx, by) => `${s.c}/${s.num}/${bx}_${by}`;
    for (const s of list) {
      const m = s.m, pad = Math.max(2 * m.rx, mpp);
      const c0 = Math.max(0, Math.floor((rect[0] - pad - m.x0) / m.rx / BLOCK)), c1 = Math.min(m.nbx - 1, Math.floor((rect[2] + pad - m.x0) / m.rx / BLOCK));
      const r0 = Math.max(0, Math.floor((m.y0 - rect[3] - pad) / m.ry / BLOCK)), r1 = Math.min(m.nby - 1, Math.floor((m.y0 - rect[1] + pad) / m.ry / BLOCK));
      const jobs = [];
      for (let by = r0; by <= r1; by++) for (let bx = c0; bx <= c1; bx++) jobs.push(sheets.getBytes(`${s.c}/${s.num}/b${bx}_${by}`).then(b => blocks.set(bk(s, bx, by), b ? new Float32Array(zlib.inflateSync(b).buffer.slice(0)) : null)));
      await Promise.all(jobs);
    }
    const at = (s, ci, ri) => {
      const bx = Math.floor(ci / BLOCK), by = Math.floor(ri / BLOCK), b = blocks.get(bk(s, bx, by));
      if (!b) return NaN;
      return b[(ri - by * BLOCK) * Math.min(BLOCK, s.m.w - bx * BLOCK) + (ci - bx * BLOCK)];
    };
    const find = (E, N) => {
      for (const s of list) { const col = (E - s.m.x0) / s.m.rx, row = (s.m.y0 - N) / s.m.ry; if (col >= 0 && row >= 0 && col < s.m.w && row < s.m.h) return [s, col, row]; }
      return null;
    };
    // A pixel of sheet s, reaching into a neighbouring sheet of the same resolution past its edge.
    const px = (s, ci, ri) => {
      if (ci >= 0 && ri >= 0 && ci < s.m.w && ri < s.m.h) return at(s, ci, ri);
      const f = find(s.m.x0 + (ci + 0.5) * s.m.rx, s.m.y0 - (ri + 0.5) * s.m.ry);
      return f && f[0].m.rx === s.m.rx ? at(f[0], Math.floor(f[1]), Math.floor(f[2])) : NaN;
    };
    const out = new Float32Array(256 * 256);
    for (let py = 0; py < 256; py++) for (let qx = 0; qx < 256; qx++) {
      const [lon, lat] = tileToLonLat(z, x + (qx + 0.5) / 256, y + (py + 0.5) / 256), [E, N] = toPT(lon, lat), f = find(E, N);
      if (!f) { out[py * 256 + qx] = NaN; continue; }
      const [s, col, row] = f, n = Math.min(8, Math.round(mpp / s.m.rx));
      if (n >= 2) {
        // Box filter: n × n samples spread over the pixel's footprint.
        let sum = 0, cnt = 0;
        for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
          const e = E + ((a + 0.5) / n - 0.5) * mpp, nn = N - ((b + 0.5) / n - 0.5) * mpp;
          const v = px(s, Math.floor((e - s.m.x0) / s.m.rx), Math.floor((s.m.y0 - nn) / s.m.ry));
          if (v === v) { sum += v; cnt++; }
        }
        out[py * 256 + qx] = cnt ? sum / cnt : NaN; continue;
      }
      const fx = col - 0.5, fy = row - 0.5, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
      const a = px(s, i, j), b = px(s, i + 1, j), c2 = px(s, i, j + 1), d = px(s, i + 1, j + 1);
      out[py * 256 + qx] = a === a && b === b && c2 === c2 && d === d ? (a * (1 - u) + b * u) * (1 - v) + (c2 * (1 - u) + d * u) * v : at(s, Math.floor(col), Math.floor(row));
    }
    const png = terrariumPNG(out);
    // Only keep tiles built from complete data, so a failed block read never becomes a permanent hole.
    if (!need && !fineGap && ![...blocks.values()].some(b => b === null)) await tiles.setBytes(key, png);
    return need ? { status: 'ok', png, partial: need } : { status: 'ok', png };
  },

  diagnose: () => dgt.diagnose(),
};

/* Map pieces made before pixels were averaged (format 1) are deleted once, so they are made again. */
let formatDone = null;
function tileFormat(tiles) {
  return (formatDone ||= (async () => {
    if ((await tiles.getJSON('format')) === 2) return;
    const old = (await tiles.list('', { sizes: false })).filter(({ key }) => key !== 'format');
    await pool(old, 16, ({ key }) => tiles.del(key));
    await tiles.setJSON('format', 2);
  })().catch(() => { formatDone = null; }));
}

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

/** Runs fn over items, at most n at a time. */
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** Ids ('i_j') of the 1 km squares a polygon (PT-TM06 metres) touches: a corner inside the shape, a shape
 *  point inside the square, or an edge crossing. */
function cellsInPolygon(pts) {
  const inPoly = (x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const cross = (a, b, c, d) => { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b); };
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), out = new Set();
  const i0 = Math.floor(Math.min(...xs) / 1000), i1 = Math.floor(Math.max(...xs) / 1000), j0 = Math.floor(Math.min(...ys) / 1000), j1 = Math.floor(Math.max(...ys) / 1000);
  if ((i1 - i0 + 1) * (j1 - j0 + 1) > 40000) { const e = new Error('That shape is far too big. Draw a smaller one.'); e.code = 'too-big'; throw e; }
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x0 = i * 1000, y0 = j * 1000, x1 = x0 + 1000, y1 = y0 + 1000, sq = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let hit = sq.some(([x, y]) => inPoly(x, y)) || pts.some(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
    for (let a = 0; !hit && a < pts.length; a++) for (let b = 0; !hit && b < 4; b++) hit = cross(pts[a], pts[(a + 1) % pts.length], sq[b], sq[(b + 1) % 4]);
    if (hit) out.add(`${i}_${j}`);
  }
  return out;
}

function ptRectToLonLat(r) {
  const pts = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]], [(r[0] + r[2]) / 2, r[1]], [(r[0] + r[2]) / 2, r[3]]].map(([x, y]) => fromPT(x, y));
  return [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
}

async function remember(e) {
  try { const s = await getStoreFor('dgt'); await s.setJSON('last-error', { code: e.code || 'error', message: e.message, t: Date.now() }); } catch {}
}
export { fromPT };
