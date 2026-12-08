// LIDAR map — front end. No libraries: a small Web Mercator tile engine, client-side relief
// shading from raw elevation tiles, and a plain WebGL2 3D view.
const $ = s => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const D2R = Math.PI / 180, R = 6378137, WORLD = 2 * Math.PI * R, HALF = Math.PI * R;

const CFG = {
  global: {
    url: qs.get('global') || 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', maxZoom: 15,
    name: 'Global terrain', resolution: 'about 30 m',
    attribution: 'Terrain Tiles: Mapzen & AWS Open Data (SRTM, GMTED2010, ETOPO1 and others)',
  },
  bases: {
    map: { url: qs.get('mapurl') || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', max: 19, attr: '© OpenStreetMap contributors' },
    sat: { url: qs.get('saturl') || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', max: 19, attr: 'Imagery © Esri, Maxar, Earthstar Geographics and the GIS User Community' },
  },
  labels: { url: qs.get('overpass') || 'https://overpass-api.de/api/interpreter', attr: 'Place names © OpenStreetMap contributors' },
  home: { lat: 40.0996, lon: -8.4917, z: 17, title: 'Conímbriga' },
  geocoder: qs.get('geocoder') || 'https://nominatim.openstreetmap.org',
  photon: qs.get('photon') || 'https://photon.komoot.io',
};

/* ---------- projection ---------- */
const lonToX = lon => R * lon * D2R;
const latToY = lat => R * Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2));
const xToLon = x => x / R / D2R;
const yToLat = y => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / D2R;
const resAt = z => WORLD / (256 * 2 ** z);

/* ---------- state ---------- */
const S = { surf: 'dtm', mode: 'hs', az: 315, alt: 30, ex: 2, r: 12, rg: 0.5, base: 'none', op: 1, d3: false, swX: 0.5, labels: true };
const V = { mx: 0, my: 0, z: 17 };
let W = 0, H = 0, DPR = 1, interacting = false;
let detail = null;            // the detailed source covering this view, from /api/sources
let marker = null;            // { mx, my } of a searched place
let titleLock = null;

const cvBase = $('#base'), cvRelief = $('#relief'), cvOver = $('#over');
const cBase = cvBase.getContext('2d'), cRelief = cvRelief.getContext('2d'), cOver = cvOver.getContext('2d');
const off = document.createElement('canvas'), cOff = off.getContext('2d');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- elevation tiles ---------- */
const tiles = new Map();      // key -> { st: 'loading'|'ok'|'empty'|'pending'|'error', z: Float32Array, t }
const queue = new Map();      // key -> { url, prio, group }
const active = { g: 0, d: 0 };
const LIMIT = { g: 6, d: 4 };
let tileEpoch = 0;
const tkey = (src, surf, z, x, y) => `${src}/${surf}/${z}/${x}/${y}`;

function want(src, surf, z, x, y, prio) {
  const k = tkey(src, surf, z, x, y), t = tiles.get(k);
  if (t) { t.t = performance.now(); return t; }
  if (!queue.has(k)) {
    const url = src === 'g' ? CFG.global.url.replace('{z}', z).replace('{x}', x).replace('{y}', y) : `/api/tile/${src}/${surf}/${z}/${x}/${y}`;
    queue.set(k, { url, prio, group: src === 'g' ? 'g' : 'd' });
  } else queue.get(k).prio = Math.min(queue.get(k).prio, prio);
  pump();
  return null;
}

function pump() {
  for (const g of ['g', 'd']) {
    while (active[g] < LIMIT[g]) {
      let best = null, bk = null;
      for (const [k, q] of queue) if (q.group === g && (!best || q.prio < best.prio)) { best = q; bk = k; }
      if (!best) break;
      queue.delete(bk); active[g]++;
      tiles.set(bk, { st: 'loading', t: performance.now() });
      loadTile(bk, best.url).finally(() => { active[g]--; pump(); });
    }
  }
}

async function loadTile(k, url) {
  try {
    const res = await fetch(url);
    if (res.status === 204) {
      const why = res.headers.get('X-Tile-Status');
      tiles.set(k, { st: 'pending', why, t: performance.now() });
      if (why === 'unsearched') schedulePrepare(true, Number(k.split('/')[2]));
      return;
    }
    if (!res.ok) { tiles.set(k, { st: res.status === 404 ? 'empty' : 'error', t: performance.now() }); return; }
    const z = await decodeTerrarium(await res.blob());
    tiles.set(k, { st: 'ok', z, t: performance.now() });
    tileEpoch++; tileArrived();
  } catch { tiles.set(k, { st: 'error', t: performance.now() }); }
  trimCache();
}

const decCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
const decCtx = decCanvas.getContext('2d', { willReadFrequently: true });
async function decodeTerrarium(blob) {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  decCtx.clearRect(0, 0, 256, 256); decCtx.drawImage(bmp, 0, 0); bmp.close && bmp.close();
  const px = decCtx.getImageData(0, 0, 256, 256).data, z = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    z[i] = (r === 0 && g === 0 && b === 0) || px[i * 4 + 3] === 0 ? NaN : r * 256 + g + b / 256 - 32768;
  }
  return z;
}

function trimCache() {
  if (tiles.size < 500) return;
  const arr = [...tiles.entries()].filter(([, t]) => t.st !== 'loading').sort((a, b) => a[1].t - b[1].t);
  for (let i = 0; i < arr.length - 380; i++) tiles.delete(arr[i][0]);
}

let arriveT = 0;
let loading = false, lastArrDraw = 0;
function tileArrived() {
  if (S.d3) { clearTimeout(arriveT); arriveT = setTimeout(() => G3.rebuild(true), 700); return; }
  // While tiles stream in, redraw at most ~3 times a second and at lower resolution, then once in full.
  loading = true; clearTimeout(arriveT);
  arriveT = setTimeout(() => { loading = false; draw(); }, 450);
  if (performance.now() - lastArrDraw > 320) { lastArrDraw = performance.now(); draw(); }
}

/* ---------- mosaics: tiles of one level stitched into one array ---------- */
function mosaic(src, surf, k, x0m, y0m, x1m, y1m, request, maxZoom, minZoom = 0) {
  const n = 2 ** k, tpx = WORLD / n;
  const tx0 = clamp(Math.floor((x0m + HALF) / tpx), 0, n - 1), tx1 = clamp(Math.floor((x1m + HALF) / tpx), 0, n - 1);
  const ty0 = clamp(Math.floor((HALF - y1m) / tpx), 0, n - 1), ty1 = clamp(Math.floor((HALF - y0m) / tpx), 0, n - 1);
  const nx = tx1 - tx0 + 1, ny = ty1 - ty0 + 1, stride = nx * 256;
  const data = new Float32Array(nx * 256 * ny * 256).fill(NaN);
  const cx = (V.mx + HALF) / tpx, cy = (HALF - V.my) / tpx;
  let complete = true;
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const prio = Math.hypot(tx + 0.5 - cx, ty + 0.5 - cy);
    let t = request ? want(src, surf, k, tx, ty, prio) : tiles.get(tkey(src, surf, k, tx, ty));
    const ox = (tx - tx0) * 256, oy = (ty - ty0) * 256;
    if (t && t.st === 'ok') { for (let r = 0; r < 256; r++) data.set(t.z.subarray(r * 256, r * 256 + 256), (oy + r) * stride + ox); continue; }
    if (!(t && t.st === 'empty')) complete = false;
    // Fall back to a loaded parent tile, upsampled.
    for (let up = 1; up <= Math.min(6, k - minZoom); up++) {
      const pk = k - up, ptx = tx >> up, pty = ty >> up, p = tiles.get(tkey(src, surf, pk, ptx, pty));
      if (!p || p.st !== 'ok') continue;
      const sc = 256 >> up, sx = (tx - (ptx << up)) * sc, sy = (ty - (pty << up)) * sc;
      for (let r = 0; r < 256; r++) {
        const pr = sy + Math.floor(r / (1 << up)), o = (oy + r) * stride + ox;
        for (let c = 0; c < 256; c++) data[o + c] = p.z[pr * 256 + sx + Math.floor(c / (1 << up))];
      }
      break;
    }
  }
  return { k, tx0, ty0, nx, ny, stride, data, complete };
}

function sampleMosaic(m, mx, my, bilinear) {
  const s = 256 * 2 ** m.k / WORLD, gx = (mx + HALF) * s - m.tx0 * 256, gy = (HALF - my) * s - m.ty0 * 256;
  const W2 = m.nx * 256, H2 = m.ny * 256;
  if (!bilinear) {
    const ix = Math.floor(gx), iy = Math.floor(gy);
    return ix < 0 || iy < 0 || ix >= W2 || iy >= H2 ? NaN : m.data[iy * m.stride + ix];
  }
  const fx = gx - 0.5, fy = gy - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
  const x0 = clamp(ix, 0, W2 - 1), x1 = clamp(ix + 1, 0, W2 - 1), y0 = clamp(iy, 0, H2 - 1), y1 = clamp(iy + 1, 0, H2 - 1);
  const a = m.data[y0 * m.stride + x0], b = m.data[y0 * m.stride + x1], c = m.data[y1 * m.stride + x0], d = m.data[y1 * m.stride + x1];
  if (a !== a || b !== b || c !== c || d !== d) return m.data[clamp(Math.floor(gy), 0, H2 - 1) * m.stride + clamp(Math.floor(gx), 0, W2 - 1)];
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

const detailUsable = () => !!(detail && detail.ready && V.z >= detail.minZoom - 0.5);
const surfacesHere = () => (detailUsable() ? detail.surfaces : ['g']);

/** Elevation grid of ow×oh pixels covering the box with top-left (wx0, wy0), ws metres (Mercator) per pixel. */
function buildGrid(surf, ow, oh, wx0, wy0, ws, opt = {}) {
  const request = opt.request !== false, x1 = wx0 + ow * ws, y1 = wy0 - oh * ws;
  // The tile level follows the full-quality pixel size, so a quick low-res frame while dragging asks for the same tiles.
  const lws = opt.levelWs || ws, lvl = max => clamp(Math.ceil(Math.log2(WORLD / (256 * lws)) - 0.25), 0, max);
  const kG = lvl(CFG.global.maxZoom);
  const g = opt.detailOnly ? null : mosaic('g', 'g', kG, wx0, y1, x1, wy0, request, CFG.global.maxZoom);
  let d = null;
  if (detailUsable() && detail.surfaces.includes(surf)) {
    const kD = clamp(lvl(detail.maxZoom), detail.minZoom, detail.maxZoom);
    d = mosaic(detail.id, surf, kD, wx0, y1, x1, wy0, request, detail.maxZoom, detail.minZoom);
  }
  const out = new Float32Array(ow * oh);
  const bilG = ws < resAt(kG) * 0.9, bilD = d && ws < resAt(d.k) * 0.9;
  if (opt.detailOnly && !d) return new Float32Array(ow * oh).fill(NaN);
  for (let py = 0; py < oh; py++) {
    const my = wy0 - (py + 0.5) * ws;
    for (let px = 0; px < ow; px++) {
      const mx = wx0 + (px + 0.5) * ws;
      let v = d ? sampleMosaic(d, mx, my, bilD) : NaN;
      if (v !== v && g) v = sampleMosaic(g, mx, my, bilG);
      out[py * ow + px] = v;
    }
  }
  return out;
}

/* ---------- shading ---------- */
function lrmField(z, w, h, rad) {
  const hs = new Float32Array(w * h), hc = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let r = 0; r < h; r++) {
    let s = 0, n = 0; const o = r * w;
    for (let c = -rad; c < w; c++) {
      const a = c + rad; if (a < w) { const v = z[o + a]; if (v === v) { s += v; n++; } }
      const b = c - rad - 1; if (b >= 0) { const v = z[o + b]; if (v === v) { s -= v; n--; } }
      if (c >= 0) { hs[o + c] = s; hc[o + c] = n; }
    }
  }
  for (let c = 0; c < w; c++) {
    let s = 0, n = 0;
    for (let r = -rad; r < h; r++) {
      const a = r + rad; if (a < h) { s += hs[a * w + c]; n += hc[a * w + c]; }
      const b = r - rad - 1; if (b >= 0) { s -= hs[b * w + c]; n -= hc[b * w + c]; }
      if (r >= 0) { const i = r * w + c; out[i] = n > 0 ? z[i] - s / n : NaN; }
    }
  }
  return out;
}
const lightVec = (az, alt) => { const A = az * D2R, E = alt * D2R; return [Math.sin(A) * Math.cos(E), Math.cos(A) * Math.cos(E), Math.sin(E)]; };
const lerp = (a, b, t) => a + (b - a) * t;
const RAMP = [[0, [44, 82, 70]], [0.3, [120, 140, 88]], [0.55, [205, 190, 130]], [0.8, [184, 128, 80]], [1, [240, 232, 220]]];
function ramp(t) { t = clamp(t, 0, 1); for (let i = 1; i < RAMP.length; i++) if (t <= RAMP[i][0]) { const [t0, c0] = RAMP[i - 1], [t1, c1] = RAMP[i], u = (t - t0) / (t1 - t0); return [lerp(c0[0], c1[0], u), lerp(c0[1], c1[1], u), lerp(c0[2], c1[2], u)]; } return RAMP[RAMP.length - 1][1]; }
function range(z) {
  const v = []; const step = Math.max(1, Math.floor(z.length / 50000));
  for (let i = 0; i < z.length; i += step) if (z[i] === z[i]) v.push(z[i]);
  v.sort((a, b) => a - b);
  return v.length ? [v[Math.floor(v.length * 0.02)], v[Math.floor(v.length * 0.98)]] : [0, 1];
}

/** Shade columns [from,to) of grid z (w×h, res metres per pixel on the ground) into RGBA d. */
function shadeGrid(d, w, h, from, to, z, mode, res, other, field, lohi) {
  const ex = S.ex, L = lightVec(S.az, S.alt);
  const M1 = lightVec(225, 35), M2 = lightVec(270, 35), M3 = lightVec(315, 35), M4 = lightVec(360, 35);
  const [lo, hi] = lohi || [0, 1], span = (hi - lo) || 1, slopeMax = 70 / ex, rg = S.rg, k = ex / (2 * res);
  for (let r = 0; r < h; r++) {
    const ru = r > 0 ? r - 1 : r, rd = r < h - 1 ? r + 1 : r, fy = 2 / Math.max(1, rd - ru);
    for (let c = from; c < to; c++) {
      const i = r * w + c, o = i * 4, v = z[i];
      if (v !== v) { d[o + 3] = 0; continue; }
      const cl = c > 0 ? c - 1 : c, cr = c < w - 1 ? c + 1 : c;
      let zl = z[r * w + cl], zr = z[r * w + cr], zu = z[ru * w + c], zd = z[rd * w + c];
      if (zl !== zl) zl = v; if (zr !== zr) zr = v; if (zu !== zu) zu = v; if (zd !== zd) zd = v;
      const gx = -(zr - zl) * k * 2 / Math.max(1, cr - cl), gy = -(zu - zd) * k * fy;
      const nn = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      let R, G, B, s;
      if (mode === 'hs') { s = clamp((gx * L[0] + gy * L[1] + L[2]) * nn, 0, 1); R = lerp(22, 240, s); G = lerp(26, 233, s); B = lerp(24, 218, s); }
      else if (mode === 'multi') {
        s = (Math.max(0, gx * M1[0] + gy * M1[1] + M1[2]) + Math.max(0, gx * M2[0] + gy * M2[1] + M2[2]) + Math.max(0, gx * M3[0] + gy * M3[1] + M3[2]) + Math.max(0, gx * M4[0] + gy * M4[1] + M4[2])) * nn * 0.3125;
        s = Math.min(1, s); R = lerp(22, 240, s); G = lerp(26, 233, s); B = lerp(24, 218, s);
      } else if (mode === 'slope') {
        const deg = Math.atan(Math.sqrt(gx * gx + gy * gy) / ex) / D2R, t = 1 - Math.min(1, deg / slopeMax);
        R = lerp(18, 245, t); G = lerp(20, 240, t); B = lerp(22, 230, t);
      } else if (mode === 'lrm') {
        const f = field ? field[i] : 0, t = f !== f ? 0 : clamp(f / rg, -1, 1);
        s = 0.75 + 0.25 * Math.max(0, (gx * L[0] + gy * L[1] + L[2]) * nn);
        if (t >= 0) { R = lerp(238, 178, t); G = lerp(236, 64, t); B = lerp(228, 40, t); } else { R = lerp(238, 22, -t); G = lerp(236, 104, -t); B = lerp(228, 128, -t); }
        R *= s; G *= s; B *= s;
      } else if (mode === 'elev') {
        const col = ramp((v - lo) / span); s = 0.45 + 0.65 * Math.max(0, (gx * L[0] + gy * L[1] + L[2]) * nn);
        R = col[0] * s; G = col[1] * s; B = col[2] * s;
      } else {
        // Canopy height only where both detailed models are loaded; elsewhere plain shading.
        const gr = other ? other[i] : NaN, top = field ? field[i] : NaN, ht = gr === gr && top === top ? top - gr : 0;
        s = 0.35 + 0.5 * Math.max(0, (gx * M3[0] + gy * M3[1] + M3[2]) * nn);
        if (ht < 0.5) { R = G = B = 255 * s; } else { const t = Math.min(1, ht / 25); R = lerp(196, 18, t); G = lerp(222, 92, t); B = lerp(120, 54, t); }
      }
      d[o] = R; d[o + 1] = G; d[o + 2] = B; d[o + 3] = 255;
    }
  }
}

/** Effective surfaces to draw for the current settings. */
function plan() {
  const avail = surfacesHere(), both = avail.includes('dtm') && avail.includes('dsm');
  if (S.mode === 'chm' && both) return { mode: 'chm', main: 'dsm', other: 'dtm' };
  const mode = S.mode === 'chm' ? 'hs' : S.mode;
  if (avail[0] === 'g') return { mode, main: 'g' };
  if (S.surf === 'sw' && both) return { mode, main: 'dtm', right: 'dsm' };
  const main = S.surf === 'dsm' && avail.includes('dsm') ? 'dsm' : avail.includes('dtm') ? 'dtm' : avail[0];
  return { mode, main };
}

/** Renders the relief for a box into an RGBA buffer of ow×oh. */
function renderRelief(d, ow, oh, wx0, wy0, ws, split = null, levelWs = ws) {
  const p = plan(), lat = yToLat(wy0 - oh * ws / 2), res = ws * Math.cos(lat * D2R);
  const grid = (s, o = {}) => buildGrid(s === 'g' ? 'dtm' : s, ow, oh, wx0, wy0, ws, { levelWs, ...o });
  const one = (s, from, to) => {
    const z = grid(s), other = p.other ? grid(p.other, { detailOnly: true }) : null;
    const field = p.mode === 'lrm' ? lrmField(z, ow, oh, Math.max(1, Math.round(S.r / res))) : p.mode === 'chm' ? grid(s, { detailOnly: true }) : null;
    shadeGrid(d, ow, oh, from, to, z, p.mode, res, other, field, p.mode === 'elev' ? range(z) : null);
    return z;
  };
  if (p.right) { const sp = split == null ? ow : Math.round(split * ow); one(p.main, 0, sp); one(p.right, sp, ow); }
  else one(p.main, 0, ow);
  return p;
}

/* ---------- basemap ---------- */
const imgs = new Map();
function baseTile(url) {
  let e = imgs.get(url);
  if (!e) {
    e = { img: new Image(), ok: false, t: 0 };
    e.img.crossOrigin = 'anonymous'; e.img.decoding = 'async';
    e.img.onload = () => { e.ok = true; S.d3 ? tileArrived() : draw(); };
    e.img.onerror = () => { e.bad = true; };
    e.img.src = url; imgs.set(url, e);
    if (imgs.size > 400) { const old = [...imgs.entries()].sort((a, b) => a[1].t - b[1].t).slice(0, 100); old.forEach(([k]) => imgs.delete(k)); }
  }
  e.t = performance.now();
  return e;
}
const baseUrl = (b, z, x, y) => b.url.replace('{z}', z).replace('{x}', x).replace('{y}', y);

/** Draws one tiled layer for a box into ctx (cw×ch pixels, ws metres per pixel). */
function drawTiles(ctx, cw, ch, wx0, wy0, ws, b) {
  const k = clamp(Math.round(Math.log2(WORLD / (256 * ws))), 0, b.max), n = 2 ** k, tw = WORLD / n;
  const tx0 = Math.floor((wx0 + HALF) / tw), tx1 = Math.floor((wx0 + cw * ws + HALF) / tw);
  const ty0 = Math.floor((HALF - wy0) / tw), ty1 = Math.floor((HALF - (wy0 - ch * ws)) / tw);
  const size = tw / ws;
  for (let ty = Math.max(0, ty0); ty <= Math.min(n - 1, ty1); ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const x = (tx * tw - HALF - wx0) / ws, y = (wy0 - (HALF - ty * tw)) / ws, wx = ((tx % n) + n) % n;
    const e = baseTile(baseUrl(b, k, wx, ty));
    if (e.ok) { ctx.drawImage(e.img, x, y, size + 0.5, size + 0.5); continue; }
    for (let up = 1; up <= 4 && k - up >= 0; up++) {
      const p = imgs.get(baseUrl(b, k - up, wx >> up, ty >> up));
      if (!p || !p.ok) continue;
      const sc = (p.img.naturalWidth || 256) >> up, sx = (wx - ((wx >> up) << up)) * sc, sy = (ty - ((ty >> up) << up)) * sc;
      ctx.drawImage(p.img, sx, sy, sc, sc, x, y, size + 0.5, size + 0.5); break;
    }
  }
}
/** Draws the basemap for a box into ctx (cw×ch pixels). */
function drawBase(ctx, cw, ch, wx0, wy0, ws) {
  ctx.clearRect(0, 0, cw, ch);
  const b = CFG.bases[S.base]; if (b) drawTiles(ctx, cw, ch, wx0, wy0, ws, b);
}

/* ---------- place names, drawn from OpenStreetMap (Overpass), no API key ---------- */
// Places are fetched per zoom-12 tile (about 10 km) and kept in memory.
const LBL_Z = 12, lblTiles = new Map(), lblQueue = [];
let lblBusy = false;
const PLACE_RANK = { city: [0, 9, 17], town: [1, 10, 15.5], village: [2, 12, 14], suburb: [3, 13, 13], hamlet: [4, 13.5, 13], neighbourhood: [5, 14.5, 12.5], locality: [6, 14.5, 12.5], isolated_dwelling: [7, 15, 12], peak: [5, 13, 12.5], archaeological_site: [4, 13, 12.5], ruins: [6, 14, 12] };
function lblFetchNext() {
  if (lblBusy || !lblQueue.length) return;
  const key = lblQueue.shift(), t = lblTiles.get(key); if (!t || t.st !== 'queued') return lblFetchNext();
  lblBusy = true; t.st = 'loading';
  const [x, y] = key.split('/').map(Number), n = 2 ** LBL_Z;
  const w = x / n * 360 - 180, e = (x + 1) / n * 360 - 180;
  const lat = k => Math.atan(Math.sinh(Math.PI * (1 - 2 * k / n))) / D2R, N = lat(y), Sx = lat(y + 1);
  const b = `${Sx.toFixed(5)},${w.toFixed(5)},${N.toFixed(5)},${e.toFixed(5)}`;
  const q = `[out:json][timeout:25];(node["place"~"^(city|town|village|hamlet|suburb|neighbourhood|locality|isolated_dwelling)$"]["name"](${b});node["natural"="peak"]["name"](${b});nwr["historic"~"^(archaeological_site|ruins)$"]["name"](${b}););out center 400;`;
  fetch(CFG.labels.url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error('overpass ' + r.status))))
    .then(j => {
      t.items = (j.elements || []).map(el => {
        const tg = el.tags || {}, kind = tg.place || (tg.natural === 'peak' ? 'peak' : tg.historic);
        const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
        return la == null ? null : { name: tg.name, kind, mx: lonToX(lo), my: latToY(la), ele: tg.ele };
      }).filter(Boolean);
      t.st = 'ok'; draw();
    })
    .catch(() => { t.st = 'error'; t.retry = Date.now() + 30000; })
    .finally(() => { lblBusy = false; setTimeout(lblFetchNext, 1100); });
}
/** Draws place names for a box into ctx (cw×ch px at ws metres per px); scale enlarges text for 3D textures. */
function drawLabels(ctx, cw, ch, wx0, wy0, ws, scale) {
  const z = Math.log2(WORLD / (256 * ws * scale));
  if (z < 10) return;
  const n = 2 ** LBL_Z, tw = WORLD / n;
  const tx0 = Math.floor((wx0 + HALF) / tw), tx1 = Math.floor((wx0 + cw * ws + HALF) / tw);
  const ty0 = Math.floor((HALF - wy0) / tw), ty1 = Math.floor((HALF - (wy0 - ch * ws)) / tw);
  if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 30) return;
  const items = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const key = `${tx}/${ty}`; let t = lblTiles.get(key);
    if (!t || (t.st === 'error' && Date.now() > t.retry)) { t = { st: 'queued' }; lblTiles.set(key, t); lblQueue.push(key); }
    if (t.st === 'ok') items.push(...t.items);
  }
  lblFetchNext();
  const shown = items.filter(p => PLACE_RANK[p.kind] && z >= PLACE_RANK[p.kind][1]).sort((a, b) => PLACE_RANK[a.kind][0] - PLACE_RANK[b.kind][0]);
  const boxes = [];
  ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  for (const p of shown) {
    const x = (p.mx - wx0) / ws, y = (wy0 - p.my) / ws;
    if (x < -50 || y < -20 || x > cw + 50 || y > ch + 20) continue;
    const [, , size] = PLACE_RANK[p.kind], fs = size * scale, special = p.kind === 'peak' || p.kind === 'archaeological_site' || p.kind === 'ruins';
    const label = p.kind === 'peak' && p.ele ? `${p.name} ${Math.round(p.ele)} m` : p.name;
    ctx.font = `${p.kind === 'city' || p.kind === 'town' || p.kind === 'village' ? 700 : 600} ${fs}px Archivo, system-ui, sans-serif`;
    const w = ctx.measureText(label).width, ly = special ? y - fs * 0.9 : y, box = [x - w / 2 - 3, ly - fs * 0.6, x + w / 2 + 3, ly + fs * 0.6];
    if (boxes.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
    boxes.push(box);
    if (special) {
      ctx.fillStyle = p.kind === 'peak' ? '#3a2f22' : '#7a2e12';
      ctx.beginPath();
      if (p.kind === 'peak') { ctx.moveTo(x, y - 4 * scale); ctx.lineTo(x + 4 * scale, y + 3 * scale); ctx.lineTo(x - 4 * scale, y + 3 * scale); }
      else ctx.arc(x, y, 3.2 * scale, 0, 7);
      ctx.fill();
    }
    ctx.lineWidth = 3.5 * scale; ctx.strokeStyle = 'rgba(250,248,242,0.92)'; ctx.strokeText(label, x, ly);
    ctx.fillStyle = p.kind === 'archaeological_site' || p.kind === 'ruins' ? '#7a2e12' : '#1d211e'; ctx.fillText(label, x, ly);
  }
  ctx.restore();
}

/* ---------- 2D drawing ---------- */
let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (S.d3) G3.render(); else paint(); }); }
const res = () => resAt(V.z);
const toScr = (mx, my) => [(mx - V.mx) / res() + W / 2, (V.my - my) / res() + H / 2];
const toWld = (px, py) => [V.mx + (px - W / 2) * res(), V.my - (py - H / 2) * res()];

function paint() {
  if (!W || !H) return;
  const r = res(), wx0 = V.mx - W / 2 * r, wy0 = V.my + H / 2 * r;
  cBase.setTransform(DPR, 0, 0, DPR, 0, 0); drawBase(cBase, W, H, wx0, wy0, r);
  const qFull = Math.min(DPR, Math.sqrt(2.2e6 / (W * H))), q = interacting || loading ? Math.min(qFull, Math.sqrt(0.6e6 / (W * H))) : qFull;
  const ow = Math.max(1, Math.round(W * q)), oh = Math.max(1, Math.round(H * q));
  if (off.width !== ow || off.height !== oh) { off.width = ow; off.height = oh; }
  const img = cOff.createImageData(ow, oh);
  renderRelief(img.data, ow, oh, wx0, wy0, r * W / ow, S.swX, r / qFull);
  cOff.putImageData(img, 0, 0);
  cRelief.setTransform(1, 0, 0, 1, 0, 0); cRelief.clearRect(0, 0, cvRelief.width, cvRelief.height);
  cRelief.imageSmoothingEnabled = true; cRelief.drawImage(off, 0, 0, cvRelief.width, cvRelief.height);
  cvRelief.style.opacity = S.op;
  paintOver();
}

function paintOver() {
  cOver.setTransform(DPR, 0, 0, DPR, 0, 0); cOver.clearRect(0, 0, W, H);
  // Village and place names over the relief, so small localities can be found by eye.
  if (S.labels && S.base !== 'map') { const r = res(); drawLabels(cOver, W, H, V.mx - W / 2 * r, V.my + H / 2 * r, r, 1); }
  const p = plan();
  if (p.right) {
    const x = S.swX * W;
    cOver.fillStyle = '#4fb6c2'; cOver.fillRect(x - 1.5, 0, 3, H);
    cOver.beginPath(); cOver.arc(x, H / 2, 16, 0, 7); cOver.fill();
    cOver.fillStyle = '#0c1a1c'; cOver.font = '600 13px Archivo,sans-serif'; cOver.textAlign = 'center'; cOver.textBaseline = 'middle'; cOver.fillText('⇆', x, H / 2 + 1);
    cOver.textAlign = 'left'; cOver.textBaseline = 'alphabetic'; cOver.fillStyle = '#e9e4d8'; cOver.font = '600 12px Archivo,sans-serif';
    if (x > 110) cOver.fillText('Bare earth', x - 82, H - 80);
    if (W - x > 90) cOver.fillText('With trees', x + 12, H - 80);
  }
  if (marker) {
    const [x, y] = toScr(marker.mx, marker.my);
    cOver.strokeStyle = '#fff'; cOver.lineWidth = 2; cOver.beginPath(); cOver.arc(x, y, 7, 0, 7); cOver.stroke();
  }
  scaleBar();
}

function scaleBar() {
  const m = res() * Math.cos(yToLat(V.my) * D2R), target = m * 110, p = 10 ** Math.floor(Math.log10(target)), n = [5, 2, 1].map(k => k * p).find(v => v <= target) || p;
  $('#scale span').textContent = n >= 1000 ? n / 1000 + ' km' : n >= 1 ? n + ' m' : Math.round(n * 100) + ' cm';
  $('#scale i').style.width = n / m + 'px';
}

function resize() {
  const r = $('#stage').getBoundingClientRect(); DPR = Math.min(2, window.devicePixelRatio || 1);
  W = r.width; H = r.height;
  for (const c of [cvBase, cvRelief, cvOver]) { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); }
  if (S.d3) G3.resize();
  draw();
}

function setZoom(z, px = W / 2, py = H / 2) {
  const [wx, wy] = toWld(px, py); V.z = clamp(z, 2, 21);
  V.mx = wx - (px - W / 2) * res(); V.my = wy + (py - H / 2) * res(); draw(); idle();
}
let settleT = 0;
function settle() { interacting = true; clearTimeout(settleT); settleT = setTimeout(() => { interacting = false; draw(); }, 200); }

/* ---------- 3D view (plain WebGL2) ---------- */
const G3 = (() => {
  const c = $('#gl'); let gl = null, prog = null, vao = null, bufs = [], tex = null, nIdx = 0, reg = null, U = {}, building = false;
  const cam = { yaw: 0.35, pitch: 0.62, dist: 1000, tx: 0, ty: 0, tz: 0 };
  const VS = '#version 300 es\nin vec3 p;in vec2 t;uniform mat4 M;out vec2 v;void main(){v=t;gl_Position=M*vec4(p,1.0);}';
  const FS = '#version 300 es\nprecision highp float;in vec2 v;uniform sampler2D T;out vec4 o;void main(){vec4 c=texture(T,v);o=vec4(mix(vec3(0.09,0.1,0.09),c.rgb,c.a),1.0);}';
  function init() {
    if (gl) return true;
    gl = c.getContext('webgl2', { antialias: true });
    if (!gl) return false;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    U = { M: gl.getUniformLocation(prog, 'M'), T: gl.getUniformLocation(prog, 'T'), p: gl.getAttribLocation(prog, 'p'), t: gl.getAttribLocation(prog, 't') };
    tex = gl.createTexture();
    return true;
  }
  function meshSurface() { const p = plan(); return p.mode === 'chm' ? 'dsm' : p.main === 'g' ? 'dtm' : p.main; }
  function buildMesh() {
    const { wx0, wy0, ww, wh } = reg, lat = yToLat(wy0 - wh / 2), gs = Math.cos(lat * D2R);
    const step = Math.max(ww, wh) / 899, nx = Math.max(2, Math.round(ww / step) + 1), ny = Math.max(2, Math.round(wh / step) + 1);
    const z = buildGrid(meshSurface(), nx, ny, wx0 - step / 2, wy0 + step / 2, step);
    let zmin = Infinity; for (const v of z) if (v < zmin) zmin = v; if (!isFinite(zmin)) zmin = 0;
    const [lo, hi] = range(z);
    const pos = new Float32Array(nx * ny * 3), uv = new Float32Array(nx * ny * 2), sx = ww * gs, sy = wh * gs;
    for (let j = 0, q = 0; j < ny; j++) for (let i = 0; i < nx; i++, q++) {
      const v = z[q];
      pos[q * 3] = i / (nx - 1) * sx - sx / 2; pos[q * 3 + 1] = ((v === v ? v : zmin) - zmin) * S.ex; pos[q * 3 + 2] = j / (ny - 1) * sy - sy / 2;
      uv[q * 2] = i / (nx - 1); uv[q * 2 + 1] = j / (ny - 1);
    }
    const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    for (let j = 0, q = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, cc = a + nx, dd = cc + 1; idx[q++] = a; idx[q++] = cc; idx[q++] = b; idx[q++] = b; idx[q++] = cc; idx[q++] = dd; }
    bufs.forEach(b => gl.deleteBuffer(b)); if (vao) gl.deleteVertexArray(vao);
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = (data, loc, size) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); return b; };
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    bufs = [vb(pos, U.p, 3), vb(uv, U.t, 2), ib];
    gl.bindVertexArray(null);
    nIdx = idx.length; reg.size = Math.max(sx, sy); reg.mid = ((lo + hi) / 2 - zmin) * S.ex;
  }
  function buildTex() {
    const { wx0, wy0, ww, wh } = reg;
    const maxT = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE), Math.round(Math.max(W, H) * DPR * 1.5));
    const ws = Math.max(ww, wh) / maxT, tw = Math.max(1, Math.round(ww / ws)), th = Math.max(1, Math.round(wh / ws));
    const cv = document.createElement('canvas'); cv.width = tw; cv.height = th; const cx = cv.getContext('2d');
    const rel = document.createElement('canvas'); rel.width = tw; rel.height = th; const rx = rel.getContext('2d');
    const img = rx.createImageData(tw, th); renderRelief(img.data, tw, th, wx0, wy0, ws, null); rx.putImageData(img, 0, 0);
    drawBase(cx, tw, th, wx0, wy0, ws);
    cx.globalAlpha = S.base === 'none' ? 1 : S.op; cx.drawImage(rel, 0, 0); cx.globalAlpha = 1;
    if (S.labels && S.base !== 'map') drawLabels(cx, tw, th, wx0, wy0, ws, Math.max(1.5, tw / 800));
    gl.bindTexture(gl.TEXTURE_2D, tex);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); }
    catch { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rel); }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  function home() { cam.yaw = 0.35; cam.pitch = 0.62; cam.dist = reg.size * 1.15; cam.tx = 0; cam.tz = 0; cam.ty = reg.mid; }
  async function rebuild(keepCam) {
    if (!S.d3 || !gl || building) return;
    building = true; busy(true, 'Building 3D view…'); await new Promise(r => setTimeout(r, 20));
    try { buildMesh(); buildTex(); if (!keepCam) home(); else cam.ty = reg.mid; }
    catch (e) { console.error(e); }
    finally { building = false; busy(false); }
    draw();
  }
  async function enter() {
    try { if (!init()) { alertNote('3D needs WebGL2, which this browser has turned off.'); return false; } }
    catch (e) { alertNote('3D could not start: ' + e.message); return false; }
    const r = res(); reg = { wx0: V.mx - W / 2 * r, wy0: V.my + H / 2 * r, ww: W * r, wh: H * r };
    resize(); await rebuild(false); return true;
  }
  function resize() { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function mul(a, b) { const o = new Float32Array(16); for (let ci = 0; ci < 4; ci++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[ci * 4 + k]; o[ci * 4 + r] = s; } return o; }
  function render() {
    if (!gl || !nIdx) return;
    gl.viewport(0, 0, c.width, c.height); gl.clearColor(0.063, 0.075, 0.067, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    const cp = Math.cos(cam.pitch), t = [cam.tx, cam.ty, cam.tz];
    const eye = [cam.tx + cam.dist * cp * Math.sin(cam.yaw), cam.ty + cam.dist * Math.sin(cam.pitch), cam.tz + cam.dist * cp * Math.cos(cam.yaw)];
    const zA = norm(sub(eye, t)), xA = norm(cross([0, 1, 0], zA)), yA = cross(zA, xA);
    const view = [xA[0], yA[0], zA[0], 0, xA[1], yA[1], zA[1], 0, xA[2], yA[2], zA[2], 0, -dot(xA, eye), -dot(yA, eye), -dot(zA, eye), 1];
    const n = cam.dist / 400, f = cam.dist * 20 + reg.size * 4, fy = 1 / Math.tan(0.4), asp = c.width / c.height;
    const P = [fy / asp, 0, 0, 0, 0, fy, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0];
    gl.useProgram(prog); gl.uniformMatrix4fv(U.M, false, mul(P, view));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U.T, 0);
    gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, nIdx, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null);
  }
  const pts = new Map(); let mode = '', pinch = null;
  const clampD = v => clamp(v, reg.size * 0.01, reg.size * 6);
  c.addEventListener('contextmenu', e => e.preventDefault());
  c.addEventListener('pointerdown', e => {
    c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    mode = e.button === 2 || e.shiftKey ? 'pan' : 'rot';
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), dist: cam.dist }; }
  });
  c.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()]; cam.dist = clampD(pinch.dist * pinch.d / Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]))); }
    else if (mode === 'pan') { const k = cam.dist * 0.0016, sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw); cam.tx += -dx * k * cy - dy * k * sy; cam.tz += dx * k * sy - dy * k * cy; }
    else { cam.yaw -= dx * 0.006; cam.pitch = clamp(cam.pitch + dy * 0.006, 0.06, 1.53); }
    draw();
  });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  c.addEventListener('wheel', e => { e.preventDefault(); cam.dist = clampD(cam.dist * Math.exp(e.deltaY * 0.0012)); draw(); }, { passive: false });
  return { enter, rebuild, render, resize, zoom: f => { cam.dist = clampD(cam.dist * f); draw(); }, home: () => { home(); draw(); } };
})();

/* ---------- detailed sources: discovery, downloads ---------- */
const sourceCache = new Map();
let prepareT = 0, preparing = false;
let fetchQ = [], fetching = 0, fetchDone = 0, fetchTotal = 0, fetchErr = null;
const inFlight = new Set();
const unitKey = u => `${u.coll}/${u.num}`;

function viewBbox() {
  const r = res(), w = xToLon(V.mx - W / 2 * r), e = xToLon(V.mx + W / 2 * r), n = yToLat(V.my + H / 2 * r), s = yToLat(V.my - H / 2 * r);
  return [w, s, e, n];
}

async function checkSources() {
  const [w, s, e, n] = viewBbox(), key = [w, s, e, n].map(v => v.toFixed(2)).join(',');
  let out = sourceCache.get(key);
  if (!out) {
    try { const r = await fetch(`/api/sources?bbox=${[w, s, e, n].map(v => v.toFixed(5)).join(',')}`); out = r.ok ? (await r.json()).sources : []; }
    catch { out = []; }
    sourceCache.set(key, out);
  }
  const next = out.find(x => x.ready) || out[0] || null;
  const changed = JSON.stringify(next) !== JSON.stringify(detail);
  detail = next;
  if (changed) { ui(); draw(); }
  if (detailUsable() && detail.needsPrepare) schedulePrepare(false);
}

function schedulePrepare(force, z) { clearTimeout(prepareT); prepareT = setTimeout(() => prepare(force, z), force ? 50 : 300); }
/** The detailed-tile zoom the 2D map asks for right now (same rule as buildGrid, at full quality). */
function detailTileZoom() {
  const qFull = Math.min(DPR, Math.sqrt(2.2e6 / Math.max(1, W * H))), lws = res() / qFull;
  return clamp(Math.ceil(Math.log2(WORLD / (256 * lws)) - 0.25), detail.minZoom, detail.maxZoom);
}

const prepared = [];            // boxes already listed, per source and level
let lastForced = 0;
async function prepare(force, zTile) {
  if (!detailUsable() || preparing) return;
  // List the sheets for the zoom the tiles are actually requested at (it can be sharper than the
  // map zoom on high-density screens), so the server's sheet level and the tiles' level match.
  const z = zTile || detailTileZoom(), level = z >= 16 ? 'hi' : 'lo', id = detail.id;
  const [w, s, e, n] = viewBbox();
  const inside = prepared.some(p => p.id === id && p.level === level && w >= p.b[0] && s >= p.b[1] && e <= p.b[2] && n <= p.b[3]);
  if (inside && !(force && Date.now() - lastForced > 10000)) return;
  if (force) lastForced = Date.now();
  // Ask for a box a little larger than the view, so small pans need no new listing.
  const dx = (e - w) * 0.25, dy = (n - s) * 0.25, bbox = [w - dx, s - dy, e + dx, n + dy];
  preparing = true;
  try {
    const r = await fetch(`/api/prepare?src=${detail.id}&z=${z}&bbox=${bbox.map(v => v.toFixed(5)).join(',')}`);
    const j = await r.json();
    if (!r.ok) { fetchErr = j.error || `HTTP ${r.status}`; if (r.status === 401) detail.ready = false; ui(); return; }
    fetchErr = null;
    const here = { id, level, b: bbox };
    prepared.push(here);
    // The newest view wins: its sheets (nearest the centre first) replace whatever was still queued.
    // Sheets of a place left behind are dropped, and that place is listed again if you go back.
    const wanted = j.units.filter(u => !u.cached && !inFlight.has(unitKey(u)));
    const dropped = fetchQ.filter(q => !wanted.some(u => unitKey(u) === unitKey(q))).length;
    fetchQ = wanted;
    if (dropped) prepared.splice(0, prepared.length, here);
    fetchDone = 0; fetchTotal = fetchQ.length + fetching;
    retryPending();
    runFetches(); ui();
  } catch (e) { fetchErr = e.message; ui(); }
  finally { preparing = false; }
}

function runFetches() {
  while (fetching < 1 && fetchQ.length) {
    const u = fetchQ.shift(); fetching++; inFlight.add(unitKey(u));
    // A sheet that takes over 4 minutes is given up on, so one stuck download never blocks the rest.
    fetch(`/api/fetch?src=${detail.id}&coll=${encodeURIComponent(u.coll)}&num=${encodeURIComponent(u.num)}`, { method: 'POST', signal: AbortSignal.timeout(240000) })
      .then(async r => { if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); } })
      .then(() => { fetchErr = null; })
      .catch(e => { fetchErr = `Could not download sheet ${u.num}: ${e.name === 'TimeoutError' ? 'it took too long; it will be tried again later' : e.message}`; })
      .finally(() => { fetching--; inFlight.delete(unitKey(u)); fetchDone = Math.min(fetchDone + 1, fetchTotal); retryPending(); ui(); runFetches(); if (!fetching && !fetchQ.length) { fetchDone = fetchTotal = 0; ui(); } });
  }
}

function retryPending() {
  let n = 0;
  for (const [k, t] of tiles) if (t.st === 'pending' || t.st === 'error') { tiles.delete(k); n++; }
  if (n) { S.d3 ? tileArrived() : draw(); }
}

/* ---------- place names ---------- */
let geoQ = Promise.resolve(), geoLast = 0;
function geoFetch(url) {
  const run = async () => {
    const wait = Math.max(0, geoLast + 1100 - Date.now()); if (wait) await new Promise(r => setTimeout(r, wait));
    geoLast = Date.now();
    const r = await fetch(url, { headers: { Accept: 'application/json' } }); if (!r.ok) throw new Error('geocoder ' + r.status);
    return r.json();
  };
  const p = geoQ.then(run, run); geoQ = p.catch(() => {}); return p;
}
const geoCache = new Map();
function placeName(r) {
  const a = r.address || {};
  const main = a.village || a.hamlet || a.town || a.city || a.suburb || a.municipality || a.county || a.state || a.country || r.name || '';
  let second = a.municipality || a.city || a.county || a.state_district || a.state || '';
  if (second === main) second = a.state || a.country || '';
  if (second === main) second = '';
  return second ? `${main}, ${second}` : main;
}
let searching = false;
async function updateTitle() {
  // Searches share the geocoder's one-request-a-second budget: never make them wait behind a title lookup.
  if (searching || document.activeElement === $('#q')) return;
  if (titleLock) {
    const d = Math.hypot(V.mx - titleLock.mx, V.my - titleLock.my) / res();
    if (d < Math.max(W, H) / 2 && Math.abs(V.z - titleLock.z) < 3) return;
    titleLock = null;
  }
  const lat = yToLat(V.my), lon = xToLon(V.mx), zz = V.z >= 13 ? 14 : V.z >= 10 ? 10 : V.z >= 6 ? 5 : 3;
  const key = `${lat.toFixed(zz >= 14 ? 3 : 1)},${lon.toFixed(zz >= 14 ? 3 : 1)},${zz}`;
  let name = geoCache.get(key);
  if (!name) {
    try { name = placeName(await geoFetch(`${CFG.geocoder}/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=${zz}&accept-language=${encodeURIComponent(navigator.language || 'en')}`)); }
    catch { return; }
    if (name) geoCache.set(key, name);
  }
  if (name) setTitle(name);
}
function setTitle(t) { $('#title').textContent = t; document.title = `${t} · LIDAR map`; }

/* Place search: Photon (fuzzy, as-you-type, biased to the area on screen) plus Nominatim, merged. */
const KIND = { village: 'village', hamlet: 'hamlet', town: 'town', city: 'city', locality: 'locality', isolated_dwelling: 'farmstead', suburb: 'district', neighbourhood: 'neighbourhood', peak: 'peak', hill: 'hill', valley: 'valley', ridge: 'ridge', water: 'water', river: 'river', stream: 'stream', archaeological_site: 'archaeological site', ruins: 'ruins', castle: 'castle', municipality: 'municipality', administrative: 'area', county: 'county', state: 'region' };
let photonCtl = null;
async function photonSearch(q, limit = 8) {
  const lat = yToLat(V.my).toFixed(4), lon = xToLon(V.mx).toFixed(4);
  if (photonCtl) photonCtl.abort();
  const ctl = photonCtl = new AbortController(), timer = setTimeout(() => ctl.abort(), 5000);
  let r;
  try { r = await fetch(`${CFG.photon}/api/?q=${encodeURIComponent(q)}&limit=${limit}&lat=${lat}&lon=${lon}&location_bias_scale=0.2&zoom=${Math.round(clamp(V.z - 4, 6, 14))}`, { signal: ctl.signal }); }
  finally { clearTimeout(timer); }
  if (!r.ok) throw new Error('photon ' + r.status);
  return ((await r.json()).features || []).map(f => {
    const p = f.properties || {}, [lon2, lat2] = f.geometry.coordinates, ex = p.extent;
    const where = [p.district, p.city, p.county, p.state, p.country].filter((v, i, a) => v && v !== p.name && a.indexOf(v) === i);
    return { name: p.name || p.street || '', detail: where.slice(0, 3).join(', '), kind: KIND[p.osm_value] || (p.osm_value || '').replace(/_/g, ' '), lat: lat2, lon: lon2,
      bbox: ex ? [ex[3], ex[1], ex[0], ex[2]] : null, region: p.county || p.city || p.state || '' };
  }).filter(x => x.name);
}
async function nominatimSearch(q) {
  const rs = await geoFetch(`${CFG.geocoder}/search?format=jsonv2&addressdetails=1&limit=8&q=${encodeURIComponent(q)}&accept-language=${encodeURIComponent(navigator.language || 'en')}`);
  return rs.map(r => {
    const parts = (r.display_name || '').split(', ');
    return { name: r.name || parts[0], detail: parts.slice(1, 4).join(', '), kind: KIND[r.type] || (r.type || '').replace(/_/g, ' '), lat: +r.lat, lon: +r.lon,
      bbox: r.boundingbox ? r.boundingbox.map(Number) : null, region: placeName(r).split(', ')[1] || '' };
  });
}
function mergePlaces(lists) {
  const out = [];
  for (const list of lists) for (const p of list) if (!out.some(o => o.name.toLowerCase() === p.name.toLowerCase() && Math.abs(o.lat - p.lat) < 0.02 && Math.abs(o.lon - p.lon) < 0.02)) out.push(p);
  return out.slice(0, 10);
}
let found = [], searchSeq = 0;
function showPlaces(list, note) {
  const el = $('#results'); el.hidden = false; found = list;
  if (!list.length) { el.innerHTML = `<li><button disabled>${esc(note || 'No places found')}</button></li>`; return; }
  el.innerHTML = list.map((p, i) => `<li><button data-i="${i}"><b>${esc(p.name)}</b>${p.kind ? ` <span class="kind">${esc(p.kind)}</span>` : ''}<small>${esc(p.detail)}</small></button></li>`).join('');
  el.querySelectorAll('button[data-i]').forEach(b => b.onclick = () => { goTo(found[+b.dataset.i]); el.hidden = true; });
}
const fold = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Instant matches among the place names already loaded for the map (no network). */
function localPlaces(q) {
  const f = fold(q), cx = V.mx, cy = V.my, out = [];
  for (const t of lblTiles.values()) if (t.st === 'ok') for (const p of t.items) {
    const n = fold(p.name); if (!n.includes(f)) continue;
    out.push({ name: p.name, detail: 'near the map view', kind: KIND[p.kind] || p.kind, lat: yToLat(p.my), lon: xToLon(p.mx), bbox: null, region: '', d: Math.hypot(p.mx - cx, p.my - cy) + (n.startsWith(f) ? 0 : 5e4) });
  }
  return out.sort((a, b) => a.d - b.d).slice(0, 5);
}
async function runSearch(q, full) {
  const seq = ++searchSeq, local = localPlaces(q);
  showPlaces(local, full ? 'Searching…' : 'Looking for suggestions…');
  if (local.length) $('#results').insertAdjacentHTML('beforeend', `<li><button disabled>${full ? 'Searching everywhere…' : 'Looking for more…'}</button></li>`);
  searching = true;
  const jobs = [photonSearch(q).catch(() => null)];
  if (full) jobs.push(nominatimSearch(q).catch(() => null));
  const lists = await Promise.all(jobs);
  searching = false;
  if (seq !== searchSeq) return;
  const failed = lists.every(l => l === null);
  const merged = mergePlaces([local, ...lists.map(l => l || [])]);
  showPlaces(merged, failed ? (full ? 'The search services are not answering right now. Try again in a moment.' : 'No suggestions yet. Press Enter to search everywhere.') : 'No places found. Try a nearby town or another spelling.');
  if (!full && merged.length) $('#results').insertAdjacentHTML('beforeend', `<li><button disabled>Not there? Press Enter to search everywhere.</button></li>`);
}
let typeT = 0;
$('#q').addEventListener('input', () => {
  clearTimeout(typeT);
  const q = $('#q').value.trim();
  if (q.length < 2) { $('#results').hidden = true; return; }
  typeT = setTimeout(() => runSearch(q, false), 220);
});
$('#q').addEventListener('keydown', e => { if (e.key === 'ArrowDown') { const b = $('#results button[data-i]'); if (b) { e.preventDefault(); b.focus(); } } if (e.key === 'Escape') $('#results').hidden = true; });
$('#results').addEventListener('keydown', e => {
  const items = [...$('#results').querySelectorAll('button[data-i]')], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' && i < items.length - 1) { e.preventDefault(); items[i + 1].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : $('#q')).focus(); }
});
$('#search').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (q) { clearTimeout(typeT); runSearch(q, true); }
});
function goTo(r) {
  V.mx = lonToX(r.lon); V.my = latToY(r.lat);
  if (r.bbox && r.bbox[1] - r.bbox[0] > 0.004) {
    const [s, n, w, e] = r.bbox, span = Math.max((lonToX(e) - lonToX(w)) / W, (latToY(n) - latToY(s)) / H) * 1.2;
    V.z = clamp(Math.log2(WORLD / (256 * Math.max(span, 0.1))), 3, 17);
  } else V.z = /village|hamlet|farmstead|locality|peak|ruins|site/.test(r.kind) ? 16 : 15;
  marker = { mx: V.mx, my: V.my };
  setTitle(r.region && r.region !== r.name ? `${r.name}, ${r.region}` : r.name);
  titleLock = { mx: V.mx, my: V.my, z: V.z };
  if (S.d3) { S.d3 = false; ui(); }
  draw(); idle();
}

/* ---------- UI ---------- */
let busyN = 0;
function busy(on, txt) { busyN = Math.max(0, busyN + (on ? 1 : -1)); $('#busy').hidden = !busyN; if (txt) $('#busy').textContent = txt; }
let noteMsg = '';
function alertNote(t) { noteMsg = t; ui(); }
const HINTS = {
  hs: 'One raking light. Turn the light direction to catch walls lying at different angles.',
  multi: 'Four lights averaged, so no feature hides in a shadow. A good first look.',
  slope: 'Dark means steep. Banks, terraces and wall lines show as thin dark strokes.',
  lrm: 'Ground minus its smoothed self: red sits higher than its surroundings, blue lower. The best view for low walls and ditches.',
  elev: 'Height colours with shading, from valley floor to hilltop.',
  chm: 'Height of trees and buildings above the bare ground, from light to dark green.',
};
function ui() {
  const avail = surfacesHere(), both = avail.includes('dtm') && avail.includes('dsm');
  const p = plan();
  $('#vDTM').setAttribute('aria-pressed', p.mode !== 'chm' && !p.right && p.main !== 'dsm');
  $('#vDSM').setAttribute('aria-pressed', p.mode !== 'chm' && !p.right && p.main === 'dsm');
  $('#vSW').setAttribute('aria-pressed', p.mode !== 'chm' && !!p.right);
  $('#vDSM').disabled = !both; $('#vSW').disabled = !both || S.d3; $('#chmBtn').disabled = !both;
  let why;
  if (both) why = S.d3 ? 'Swipe works on the 2D map. Press <b>T</b> to flip the 3D surface.' : 'Press <b>T</b> to flip between the two.';
  else if (detail && !detail.ready) why = esc(detail.message || 'The detailed data here is not available right now.');
  else if (detail && V.z < detail.minZoom - 0.5) why = `Zoom in closer to load ${esc(detail.name)}. It starts at street level.`;
  else why = 'Only coarse global terrain (about 30 m) here. It can’t separate trees from bare ground, so <b>With trees</b>, <b>Swipe</b> and <b>Canopy height</b> are off.';
  $('#surfHint').innerHTML = why;
  $('#d2').setAttribute('aria-pressed', !S.d3); $('#d3').setAttribute('aria-pressed', S.d3); $('#d3Hint').hidden = !S.d3;
  document.querySelectorAll('[data-base]').forEach(b => b.setAttribute('aria-pressed', b.dataset.base === S.base));
  document.querySelectorAll('#modes button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === p.mode || (b.dataset.m === 'chm' && S.mode === 'chm' && p.mode === 'chm')));
  $('#modeHint').textContent = HINTS[p.mode];
  document.querySelectorAll('.rng[data-for]').forEach(el => el.classList.toggle('off', !el.dataset.for.split(' ').includes(p.mode)));
  $('#azO').textContent = S.az + '°'; $('#altO').textContent = S.alt + '°'; $('#exO').textContent = S.ex + '×'; $('#rO').textContent = S.r + ' m'; $('#rgO').textContent = '±' + S.rg + ' m';
  $('#opO').textContent = Math.round(S.op * 100) + '%'; $('#op').value = S.op;
  // Data panel
  const src = [];
  if (detailUsable()) src.push(`<p><b>${esc(detail.name)}</b></p><p class="muted">${esc(detail.resolution)} · bare earth and with trees · ${esc(detail.licence)}</p>`);
  else if (detail) src.push(`<p><b>${esc(detail.name)}</b> covers this area.</p><p class="${detail.ready ? 'muted' : 'warn'}">${detail.ready ? 'Zoom in closer to load it.' : esc(detail.message || '')}</p>`);
  src.push(`<p${detailUsable() ? ' class="muted"' : ''}>${detailUsable() ? 'Outside its coverage: ' : ''}<b>${esc(CFG.global.name)}</b>, ${esc(CFG.global.resolution)}.</p>`);
  if (fetchErr) src.push(`<p class="warn">${esc(fetchErr)}</p>`);
  if (noteMsg) src.push(`<p class="warn">${esc(noteMsg)}</p>`);
  $('#source').innerHTML = src.join('');
  const dl = $('#dl'); dl.hidden = !fetchTotal;
  if (fetchTotal) { $('#dlText').textContent = `Downloading LiDAR sheets: ${fetchDone} of ${fetchTotal}. The first visit to an area is slow; it is stored after that.`; $('#dlBar').style.width = (fetchDone / fetchTotal * 100) + '%'; }
  const lbl = p.mode === 'chm' ? 'Canopy height' : p.right ? 'Swipe: bare earth | with trees' : p.main === 'g' ? 'Global terrain ≈30 m' : p.main === 'dsm' ? 'With trees' : 'Bare earth';
  $('#badge').innerHTML = `<b>${esc(lbl)}</b> · ${esc(document.querySelector(`#modes [data-m=${p.mode}]`).textContent)}${S.d3 ? ' · 3D' : ''}`;
  const attr = [CFG.bases[S.base]?.attr, S.labels && S.base !== 'map' ? CFG.labels.attr : null, detailUsable() ? detail.attribution : null, CFG.global.attribution].filter(Boolean);
  $('#labels').checked = S.labels;
  $('#attrib').textContent = attr.join(' · ');
  $('#gl').hidden = !S.d3; for (const c of [cvBase, cvRelief, cvOver]) c.hidden = S.d3; $('#read').hidden = S.d3; $('#scale').hidden = S.d3;
}

const after = () => { ui(); if (S.d3) G3.rebuild(true); else draw(); };
const setSurf = v => { if (S.mode === 'chm') S.mode = 'hs'; S.surf = v; after(); };
$('#vDTM').onclick = () => setSurf('dtm'); $('#vDSM').onclick = () => setSurf('dsm'); $('#vSW').onclick = () => setSurf('sw');
$('#d2').onclick = () => { if (!S.d3) return; S.d3 = false; ui(); draw(); };
$('#d3').onclick = async () => { if (S.d3) return; if (S.surf === 'sw') S.surf = 'dtm'; S.d3 = true; ui(); if (!(await G3.enter())) { S.d3 = false; ui(); draw(); } };
document.querySelectorAll('[data-base]').forEach(b => b.onclick = () => { const was = S.base; S.base = b.dataset.base; if (was === 'none' && S.base !== 'none' && S.op === 1) S.op = 0.6; if (S.base === 'none') S.op = 1; after(); });
document.querySelectorAll('#modes button').forEach(b => b.onclick = () => { S.mode = b.dataset.m; after(); });
$('#labels').onchange = e => { S.labels = e.target.checked; after(); };
for (const id of ['az', 'alt', 'ex', 'r', 'rg', 'op']) {
  const el = $('#' + id);
  el.oninput = () => { S[id] = +el.value; ui(); if (!S.d3) { if (id === 'op') cvRelief.style.opacity = S.op; else draw(); } };
  el.onchange = () => { S[id] = +el.value; after(); };
}
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.key === 't' || e.key === 'T') { const a = surfacesHere(); if (a.includes('dsm') && a.includes('dtm')) setSurf(S.surf === 'dsm' ? 'dtm' : 'dsm'); }
  else if (e.key === '+' || e.key === '=') S.d3 ? G3.zoom(1 / 1.4) : setZoom(V.z + 1);
  else if (e.key === '-') S.d3 ? G3.zoom(1.4) : setZoom(V.z - 1);
});
$('#zin').onclick = () => (S.d3 ? G3.zoom(1 / 1.4) : setZoom(V.z + 1));
$('#zout').onclick = () => (S.d3 ? G3.zoom(1.4) : setZoom(V.z - 1));
$('#home').onclick = () => { if (S.d3) return G3.home(); V.mx = lonToX(CFG.home.lon); V.my = latToY(CFG.home.lat); V.z = CFG.home.z; marker = null; titleLock = null; draw(); idle(); };

/* ---------- 2D pointer ---------- */
const pts = new Map(); let swiping = false, pinch0 = null;
cvOver.addEventListener('pointerdown', e => {
  cvOver.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]);
  swiping = !!plan().right && Math.abs(e.offsetX - S.swX * W) < 22 && pts.size === 1;
  if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: V.z }; }
  interacting = true; cvOver.classList.add('drag');
});
cvOver.addEventListener('pointermove', e => {
  const p = pts.get(e.pointerId);
  if (p) {
    if (swiping) { S.swX = clamp(e.offsetX / W, 0.02, 0.98); draw(); }
    else if (pts.size === 2 && pinch0) {
      pts.set(e.pointerId, [e.offsetX, e.offsetY]); const [a, b] = [...pts.values()];
      setZoom(pinch0.z + Math.log2(Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])) / pinch0.d), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    } else if (pts.size === 1) { V.mx -= (e.offsetX - p[0]) * res(); V.my += (e.offsetY - p[1]) * res(); draw(); }
    pts.set(e.pointerId, [e.offsetX, e.offsetY]);
  }
  readout(e.offsetX, e.offsetY);
});
const up2 = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch0 = null; if (!pts.size) { swiping = false; interacting = false; cvOver.classList.remove('drag'); draw(); idle(); } };
cvOver.addEventListener('pointerup', up2); cvOver.addEventListener('pointercancel', up2);
cvOver.addEventListener('wheel', e => { e.preventDefault(); settle(); setZoom(V.z - e.deltaY * 0.002, e.offsetX, e.offsetY); }, { passive: false });
cvOver.addEventListener('dblclick', e => setZoom(V.z + 1, e.offsetX, e.offsetY));

function readout(px, py) {
  const [mx, my] = toWld(px, py), ws = res() / DPR;
  const one = s => buildGrid(s, 1, 1, mx - ws / 2, my + ws / 2, ws, { request: false })[0];
  const avail = surfacesHere(), parts = [];
  if (avail[0] === 'g') { const v = one('dtm'); if (v === v) parts.push(`elevation ${v.toFixed(0)} m (coarse)`); }
  else {
    const g = avail.includes('dtm') ? one('dtm') : NaN, s = avail.includes('dsm') ? one('dsm') : NaN;
    if (g === g) parts.push(`ground ${g.toFixed(2)} m`);
    if (s === s) parts.push(`surface ${s.toFixed(2)} m`);
    if (g === g && s === s && s - g > 0.3) parts.push(`+${(s - g).toFixed(1)} m above ground`);
  }
  parts.push(`${yToLat(my).toFixed(5)}°, ${xToLon(mx).toFixed(5)}°`);
  $('#read').textContent = parts.join(' · ');
}

/* ---------- idle work: title, sources, URL ---------- */
let idleT = 0;
function idle() {
  clearTimeout(idleT);
  idleT = setTimeout(() => {
    checkSources(); updateTitle(); ui();
    try { history.replaceState(null, '', `${location.pathname}${location.search}#${yToLat(V.my).toFixed(5)},${xToLon(V.mx).toFixed(5)},${V.z.toFixed(2)}`); } catch {}
  }, 450);
}

/* ---------- start ---------- */
{
  const m = /^#(-?[\d.]+),(-?[\d.]+),([\d.]+)/.exec(location.hash);
  const lat = m ? +m[1] : CFG.home.lat, lon = m ? +m[2] : CFG.home.lon;
  V.mx = lonToX(lon); V.my = latToY(lat); V.z = m ? clamp(+m[3], 2, 21) : CFG.home.z;
  if (!m) { setTitle(CFG.home.title); titleLock = { mx: V.mx, my: V.my, z: V.z }; }
  new ResizeObserver(resize).observe($('#stage'));
  ui(); resize(); idle();
}
