// LIDAR map — front end. No libraries: a small Web Mercator tile engine, client-side relief
// shading from raw elevation tiles, and a plain WebGL2 3D view.
import { parseCoords, fmtCoords, couldSwap } from './coords.js';
import { ico, hydrateIcons, iconPath, drawIcon } from './icons.js';
import { Notes, shrinkPhoto, photoPlace, linkify } from './field/notes-core.js';
hydrateIcons();
const $ = s => document.querySelector(s);
const MAPC = '#8ab4f8';   // areas, pin and drawing on the dark map (Google's blue for dark maps)
/** Sets a button's words, keeping its icon (the words live in its <span> when it has an icon). */
const lbl = (el, t) => { const sp = el.querySelector('span'); if (sp) sp.textContent = t; else el.textContent = t; };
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
  home: { lat: 39.6, lon: -8.05, z: 7, title: 'Portugal' },   // continental Portugal, when no area is starred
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
// How things look, as they start; "Reset to defaults" puts these back.
const TODAY = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 1)) / 864e5) + 1;
const LOOK = { real: false, doy: TODAY, tm: 15 * 60, surf: 'dtm', mode: 'hs', az: 315, alt: 30, ex: 1, r: 12, rg: 0.5, hr: 10, opn: 'pos', dep: 60, base: 'none', op: 1, lab2: true, lab3: false, grid2: true, grid3: false, pin2: true, pin3: true, light: 'custom', tc: '#f0e9da', bg: '#101311' };
const saved = k => { try { return localStorage.getItem(k); } catch { return null; } };
const S = { ...LOOK, geo: saved('lidar-geo') !== '0', q2: saved('lidar-2m') === '1', d3: false, swX: 0.5, tc: saved('lidar-tc') || LOOK.tc, bg: saved('lidar-bg') || LOOK.bg };
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) || 0);
const MORE = ['slope', 'lrm', 'svf', 'rrim'];   // styles behind "More styles"
let moreOpen = MORE.includes(S.mode);
const SUN = { cx: 150, cy: 132, R: 118, K: 0.36, H: 100 };   // the sun control's drawing
let sunDrag = null, sunYaw = null, sunNorth = false;   // sunNorth: the light diagram stays north-up instead of turning with the 3D view
const MEAS = { on: false, pts: [], r: null };

/* ---------- the real sun ---------- */
/** Sun azimuth (° from north, clockwise) and altitude (°) at lat, lon on day-of-year doy, at clock minutes in UTC offset tz (h). NOAA formulas. */
function solar(lat, lon, doy, minutes, tz) {
  const g = 2 * Math.PI / 365 * (doy - 1 + (minutes / 60 - 12) / 24);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ha = ((minutes + eq + 4 * lon - 60 * tz) / 4 - 180) * D2R, la = lat * D2R;
  const alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(dec) * Math.cos(la)) / D2R + 180;
  return { az: (az + 360) % 360, alt: alt / D2R };
}
/** Portugal's clock: mainland and Madeira UTC+0 (+1 in summer time), the Azores one hour less. Summer time 2026: 29 March – 25 October. */
function clockTz(doy, lon) {
  const y = new Date().getUTCFullYear(), lastSun = m => { const d = new Date(Date.UTC(y, m + 1, 0)); return d.getUTCDate() - d.getUTCDay(); };
  const dayOf = (m, d) => Math.floor((Date.UTC(y, m, d) - Date.UTC(y, 0, 1)) / 864e5) + 1;
  const summer = doy >= dayOf(2, lastSun(2)) && doy < dayOf(9, lastSun(9));
  return (lon < -24 ? -1 : 0) + (summer ? 1 : 0);
}
/** Where the scene is: the 3D model's centre, or the map's. */
function placeLL() {
  const g = S.d3 && G3.region();
  const mx = g ? g.wx0 + g.ww / 2 : V.mx, my = g ? g.wy0 - g.wh / 2 : V.my;
  return [yToLat(my), xToLon(mx)];
}
/** The sky the sun can reach here: its summer and winter paths, and samples of every real position (5–75° high). */
let skyC = null;
function sky() {
  const [lat, lon] = placeLL(), key = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  if (skyC && skyC.key === key) return skyC;
  const path = doy => { const o = []; for (let m = 0; m < 1440; m += 5) { const p = solar(lat, lon, doy, m, 0); if (p.alt > 0) o.push(p); } return o; };
  const summer = path(172), winter = path(355), cands = [];
  for (let d = 172; d <= 355; d += 3) for (let m = 0; m < 1440; m += 6) { const p = solar(lat, lon, d, m, 0); if (p.alt >= 5 && p.alt <= 75) cands.push(p); }
  return (skyC = { key, lat, lon, summer, winter, cands });
}
const altOn = (path, az) => {   // altitude of a path at an azimuth (interpolated), or null outside it
  for (let i = 1; i < path.length; i++) { const a = path[i - 1], b = path[i]; if ((a.az - az) * (b.az - az) <= 0 && Math.abs(b.az - a.az) < 90) { const t = (az - a.az) / ((b.az - a.az) || 1); return a.alt + (b.alt - a.alt) * t; } }
  return null;
};
/** Could the sun really be there (at some date and time, here)? */
function isReal(az, alt) {
  const k = sky(), hi = altOn(k.summer, az); if (hi === null || alt > hi + 0.7) return false;
  const lo = altOn(k.winter, az); return alt >= (lo === null ? 0 : lo) - 0.7;
}
/** The real sun position closest to az, alt. */
function nearestReal(az, alt) {
  const v = (a, e) => [Math.cos(e * D2R) * Math.sin(a * D2R), Math.cos(e * D2R) * Math.cos(a * D2R), Math.sin(e * D2R)], p = v(az, alt);
  let best = null, bd = -2;
  for (const c of sky().cands) { const q = v(c.az, c.alt), d = p[0] * q[0] + p[1] * q[1] + p[2] * q[2]; if (d > bd) { bd = d; best = c; } }
  return best;
}
/** Real sun mode: the day's usable span (sun 5°+ high), noon, and the position at S.tm. */
function realDay() {
  const [lat, lon] = placeLL(), tz = clockTz(S.doy, lon);
  let rise = null, set = null, noon = 720, top = -90;
  for (let m = 0; m < 1440; m += 5) { const p = solar(lat, lon, S.doy, m, tz); if (p.alt >= 5) { if (rise === null) rise = m; set = m; } if (p.alt > top) { top = p.alt; noon = m; } }
  return { lat, lon, tz, rise: rise ?? 720, set: set ?? 720, noon };
}
function realApply(done = true) {
  const d = realDay(); S.tm = clamp(S.tm, d.rise, d.set);
  const p = solar(d.lat, d.lon, S.doy, S.tm, d.tz), f = (S.tm - d.rise) / Math.max(1, d.set - d.rise);
  S.az = Math.round(p.az); S.alt = Math.round(clamp(p.alt, 5, 90));
  void f; LIGHTS.sun = sunColours(p.az, p.alt); S.light = 'sun';   // the colours of the hour, from the sun's height and side
  $('#az').value = S.az; $('#alt').value = S.alt;
  if (done) after(); else { ui(); preview(); }
}
const fmtDoy = d => new Date(Date.UTC(2026, 0, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtTm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;   // the measuring tool: up to two Mercator points and the result
// Place names and area squares have their own on/off in 2D and in 3D (off by default in 3D, for a clean model).
Object.defineProperties(S, {
  labels: { get: () => (S.d3 ? S.lab3 : S.lab2), set: v => { if (S.d3) S.lab3 = v; else S.lab2 = v; } },
  grid: { get: () => (S.d3 ? S.grid3 : S.grid2), set: v => { if (S.d3) S.grid3 = v; else S.grid2 = v; } },
  pin: { get: () => (S.d3 ? S.pin3 : S.pin2), set: v => { if (S.d3) S.pin3 = v; else S.pin2 = v; } },
});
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
  const url = () => (src === 'g' ? CFG.global.url.replace('{z}', z).replace('{x}', x).replace('{y}', y) : `/api/tile/${src}/${surf}/${z}/${x}/${y}${S.q2 ? '' : '?f=1'}`);
  if (t) {
    t.t = performance.now();
    // A tile whose data changed on the server (an area finished loading) is fetched again; the old one stays on screen meanwhile.
    if (t.stale && t.st === 'ok') { t.stale = false; queue.set(k, { url: url(), prio, group: 'd' }); pump(); }
    return t;
  }
  if (!queue.has(k)) queue.set(k, { url: url(), prio, group: src === 'g' ? 'g' : 'd' });
  else queue.get(k).prio = Math.min(queue.get(k).prio, prio);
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
      const old = tiles.get(bk);
      if (!(old && old.st === 'ok')) tiles.set(bk, { st: 'loading', t: performance.now() });
      loadTile(bk, best.url).finally(() => { active[g]--; pump(); });
    }
  }
}

async function loadTile(k, url) {
  const old = tiles.get(k), keepOld = old && old.st === 'ok';
  try {
    const res = await fetch(url);
    if (res.status === 204) {
      const why = res.headers.get('X-Tile-Status');
      if (!keepOld) tiles.set(k, { st: 'pending', why, t: performance.now() });
      return;
    }
    if (!res.ok) { if (!keepOld) tiles.set(k, { st: res.status === 404 ? 'empty' : 'error', t: performance.now() }); return; }
    // Partial: the loaded 50 cm data is drawn, but the 2 m data around it is still to come.
    const partial = res.headers.get('X-Tile-Partial');
    const z = await decodeTerrarium(await res.blob());
    const same = keepOld && old.z.length === z.length && old.z.every((v, i) => v === z[i] || (v !== v && z[i] !== z[i]));
    tiles.set(k, { st: 'ok', z, partial: !!partial, t: performance.now() });
    if (same) return;            // refreshed but unchanged: nothing to redraw or rebuild
    tileEpoch++; tileArrived();
  } catch { if (!keepOld) tiles.set(k, { st: 'error', t: performance.now() }); }
  trimCache();
}

/** Marks detailed tiles over a Mercator box as out of date, so they are fetched again when next drawn. */
function markStale(x0, y0, x1, y1) {
  let n = 0;
  for (const [k, t] of tiles) {
    const [src, , zs, xs, ys] = k.split('/'); if (src === 'g') continue;
    const tw = WORLD / 2 ** zs, tx0 = xs * tw - HALF, ty1 = HALF - ys * tw;
    if (tx0 > x1 || tx0 + tw < x0 || ty1 < y0 || ty1 - tw > y1) continue;
    if (t.st === 'ok') t.stale = true; else if (t.st !== 'loading') tiles.delete(k);
    n++;
  }
  if (n) (S.d3 ? tileArrived() : draw());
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
  if (S.d3 && G3.settling()) return;   // entering 3D: the model is built once everything has arrived
  if (S.d3) {
    // New data in 3D: refresh quietly, at most every 15 s, so a loading area doesn't keep rebuilding the model.
    clearTimeout(arriveT);
    const wait = Math.max(1500, 15000 - (performance.now() - G3.lastBuilt()));
    arriveT = setTimeout(() => G3.rebuild(true, true), wait); return;
  }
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
      // Enlarged smoothly (bilinear): copying each parent pixel into a block would print the parent's pixel grid
      // on the relief as lines and squares until the sharp tile arrives.
      const sc = 256 >> up, sx = (tx - (ptx << up)) * sc, sy = (ty - (pty << up)) * sc, f = 1 << up;
      const P = (r, c) => p.z[clamp(r, 0, 255) * 256 + clamp(c, 0, 255)];
      for (let r = 0; r < 256; r++) {
        const fy = sy + (r + 0.5) / f - 0.5, r0 = Math.floor(fy), v = fy - r0, o = (oy + r) * stride + ox;
        for (let c = 0; c < 256; c++) {
          const fx = sx + (c + 0.5) / f - 0.5, c0 = Math.floor(fx), u = fx - c0;
          const a = P(r0, c0), b = P(r0, c0 + 1), cc = P(r0 + 1, c0), d = P(r0 + 1, c0 + 1);
          data[o + c] = a === a && b === b && cc === cc && d === d ? (a * (1 - u) + b * u) * (1 - v) + (cc * (1 - u) + d * u) * v : P(Math.floor(sy + r / f), Math.floor(sx + c / f));
        }
      }
      break;
    }
  }
  return { k, tx0, ty0, nx, ny, stride, data, complete };
}

const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
/** Catmull-Rom (bicubic) sample: smooth slopes between tile pixels, so shading an enlarged grid shows no pixel seams. */
function sampleCubic(m, mx, my) {
  const s = 256 * 2 ** m.k / WORLD, gx = (mx + HALF) * s - m.tx0 * 256 - 0.5, gy = (HALF - my) * s - m.ty0 * 256 - 0.5;
  const W2 = m.nx * 256, H2 = m.ny * 256, ix = Math.floor(gx), iy = Math.floor(gy), u = gx - ix, v = gy - iy, row = [0, 0, 0, 0];
  for (let j = -1; j <= 2; j++) {
    const y = clamp(iy + j, 0, H2 - 1) * m.stride, q = [-1, 0, 1, 2].map(i => m.data[y + clamp(ix + i, 0, W2 - 1)]);
    if (q.some(x => x !== x)) return sampleMosaic(m, mx, my, true);
    row[j + 1] = cr(q[0], q[1], q[2], q[3], u);
  }
  return cr(row[0], row[1], row[2], row[3], v);
}
/** Average of n × n bilinear samples over a ws-wide cell centred on mx, my. */
function sampleBox(m, mx, my, ws, n) {
  let sum = 0, c = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = sampleMosaic(m, mx + ((i + 0.5) / n - 0.5) * ws, my - ((j + 0.5) / n - 0.5) * ws, true);
    if (v === v) { sum += v; c++; }
  }
  return c ? sum / c : NaN;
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

// In 3D of a loaded area the detail is used however far out the map was zoomed.
// A loaded area shows its detail from two zoom levels further out than elsewhere.
const areaInView = () => { const r = res(), x0 = V.mx - W / 2 * r, x1 = V.mx + W / 2 * r, y0 = V.my - H / 2 * r, y1 = V.my + H / 2 * r; return storedBoxes().some(b => b[0] < x1 && b[2] > x0 && b[1] < y1 && b[3] > y0); };
// With 2 m terrain switched off, detailed data is only used where a 50 cm area is loaded.
// Sources served directly (no downloads, e.g. Madeira) are always used when zoomed in enough.
const detailUsable = () => !!(detail && detail.ready && ((S.d3 && G3.region()?.polys) || (V.z >= detail.minZoom - 2.5 && areaInView()) || ((S.q2 || !detail.needsPrepare) && V.z >= detail.minZoom - 0.5)));
/** Sharpest detailed zoom worth asking for: full detail inside loaded areas, 2 m level elsewhere. */
const COARSE_MAX = 16;
function detailMaxZoom(x0, y0, x1, y1) {
  if (!detail) return COARSE_MAX;
  for (const b of storedBoxes()) if (b[0] < x1 && b[2] > x0 && b[1] < y1 && b[3] > y0) return detail.maxZoom;
  return Math.min(COARSE_MAX, detail.maxZoom);
}
/* "With trees" (MDS) is only downloaded for areas loaded with trees, so it is offered where such an area is in view
   (in 3D: when the model is one). Sources shown directly keep all their surfaces. */
const isTreeUnit = u => /^MDS-/.test(u.coll);
function treesHere() {
  if (S.d3) { const g = G3.region(); return !!(g && g.trees); }
  return treesOnScreen();
}
function treesOnScreen() {
  const r = res(), x0 = V.mx - W / 2 * r, x1 = V.mx + W / 2 * r, y0 = V.my - H / 2 * r, y1 = V.my + H / 2 * r;
  return treeBoxes().some(b => b[0] < x1 && b[2] > x0 && b[1] < y1 && b[3] > y0);
}
const surfacesHere = () => {
  if (!detailUsable()) return ['g'];
  if (!detail.areas || !detail.surfaces.includes('dsm') || treesHere()) return detail.surfaces;
  return detail.surfaces.filter(x => x !== 'dsm');
};

/** Elevation grid of ow×oh pixels covering the box with top-left (wx0, wy0), ws metres (Mercator) per pixel. */
function buildGrid(surf, ow, oh, wx0, wy0, ws, opt = {}) {
  const request = opt.request !== false, x1 = wx0 + ow * ws, y1 = wy0 - oh * ws;
  // The tile level follows the full-quality pixel size, so a quick low-res frame while dragging asks for the same tiles.
  const lws = opt.levelWs || ws, lvl = max => clamp(Math.ceil(Math.log2(WORLD / (256 * lws)) - 0.25), 0, max);
  const kG = lvl(CFG.global.maxZoom);
  const g = opt.detailOnly ? null : mosaic('g', 'g', kG, wx0, y1, x1, wy0, request, CFG.global.maxZoom);
  let d = null;
  if (detailUsable() && detail.surfaces.includes(surf)) {
    const dMax = detailMaxZoom(wx0, y1, x1, wy0), kD = clamp(Math.max(lvl(dMax), opt.minDetail || 0), detail.minZoom, dMax);
    d = mosaic(detail.id, surf, kD, wx0, y1, x1, wy0, request, dMax, detail.minZoom);
  }
  const out = new Float32Array(ow * oh);
  const bilG = ws < resAt(kG) * 0.9, bilD = d && ws < resAt(d.k) * 0.9;
  // smooth: where a grid cell spans several tile pixels, average them (the 3D mesh of a big area). Picking one
  // pixel per cell makes stair steps on slopes, which stretch the relief on the model into stripes and grids.
  const boxN = opt.smooth && d && !bilD ? Math.min(5, Math.ceil(ws / resAt(d.k))) : 1;
  if (opt.detailOnly && !d) return new Float32Array(ow * oh).fill(NaN);
  for (let py = 0; py < oh; py++) {
    const my = wy0 - (py + 0.5) * ws;
    for (let px = 0; px < ow; px++) {
      const mx = wx0 + (px + 0.5) * ws;
      let v = d ? (bilD && opt.cubic ? sampleCubic(d, mx, my) : boxN > 1 ? sampleBox(d, mx, my, ws, boxN) : sampleMosaic(d, mx, my, bilD || !!opt.smooth)) : NaN;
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
/** How low each pixel sits against the ground about 250 m around, 0 (deep) to 1 (high), 0.5 level.
 *  Worked out on a coarse grid over a wider box, so it doesn't change as you pan or zoom. */
const DEPTH_M = 250, DEPTH_RANGE_M = 40;
function depthField(surf, ow, oh, wx0, wy0, ws, levelWs, gopt) {
  const k = Math.cos(yToLat(wy0 - oh * ws / 2) * D2R), R = DEPTH_M / k, wc = Math.max(ws, R / 14);
  const cw = Math.ceil((ow * ws + 2 * R) / wc) + 1, ch = Math.ceil((oh * ws + 2 * R) / wc) + 1;
  if (cw * ch > 4e6) return null;
  const x0 = wx0 - R, y0 = wy0 + R;
  const g = buildGrid(surf, cw, ch, x0, y0, wc, { ...gopt, levelWs: Math.max(levelWs, wc) });
  const lr = lrmField(g, cw, ch, Math.max(1, Math.round(R / wc)));
  const out = new Float32Array(ow * oh), span = DEPTH_RANGE_M;
  for (let r = 0; r < oh; r++) {
    const fy = (y0 - (wy0 - (r + 0.5) * ws)) / wc - 0.5, j = clamp(Math.floor(fy), 0, ch - 2), v = clamp(fy - j, 0, 1);
    for (let c = 0; c < ow; c++) {
      const fx = (wx0 + (c + 0.5) * ws - x0) / wc - 0.5, i = clamp(Math.floor(fx), 0, cw - 2), u = clamp(fx - i, 0, 1);
      const a = lr[j * cw + i], b = lr[j * cw + i + 1], cc = lr[(j + 1) * cw + i], dd = lr[(j + 1) * cw + i + 1];
      const val = a === a && b === b && cc === cc && dd === dd ? (a * (1 - u) + b * u) * (1 - v) + (cc * (1 - u) + dd * u) * v : a;
      out[r * ow + c] = val === val ? clamp(0.5 + val / span, 0, 1) : NaN;
    }
  }
  return out;
}

/** Horizon angles in 8 directions out to rpx pixels (samples spaced wider with distance).
 *  want 'svf': sky-view factor (0..1); 'pos' / 'neg': openness in degrees; 'rrim': (pos − neg) / 2 in degrees. */
const HZ_DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
function horizonField(z, w, h, res, rpx, want) {
  const steps = []; for (let s = 1; s <= rpx; s = Math.max(s + 1, Math.round(s * 1.3))) steps.push(s);
  const out = new Float32Array(w * h), ex = S.ex, R2D = 180 / Math.PI, ns = steps.length;
  const offs = HZ_DIRS.map(([dx, dy]) => ({ dx, dy, inv: steps.map(s => 1 / (s * res * (dx && dy ? Math.SQRT2 : 1))) }));
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const i = r * w + c, z0 = z[i];
    if (z0 !== z0) { out[i] = NaN; continue; }
    let accHi = 0, accLo = 0;
    for (const { dx, dy, inv } of offs) {
      let hi = -Infinity, lo = Infinity;
      for (let k = 0; k < ns; k++) {
        const cc = c + dx * steps[k], rr = r + dy * steps[k];
        if (cc < 0 || rr < 0 || cc >= w || rr >= h) break;
        const v = z[rr * w + cc]; if (v !== v) continue;
        const t = (v - z0) * ex * inv[k];
        if (t > hi) hi = t; if (t < lo) lo = t;
      }
      if (hi === -Infinity) { hi = 0; lo = 0; }
      if (want === 'svf') accHi += hi > 0 ? hi / Math.sqrt(1 + hi * hi) : 0;
      else { accHi += Math.atan(hi); accLo += Math.atan(lo); }
    }
    if (want === 'svf') out[i] = 1 - accHi / 8;
    else {
      const pos = 90 - accHi / 8 * R2D, neg = 90 + accLo / 8 * R2D;
      out[i] = want === 'pos' ? pos : want === 'neg' ? neg : (pos - neg) / 2;
    }
  }
  return out;
}
const HORIZON = { svf: 1, open: 1, rrim: 1 };

/* Times of day: sun direction and height for Portugal, light and shadow colours, and sky light in the shadows. */
const LIGHTS = {
  // Three tones each: shadow (lit only by the sky), the middle, and full sun, as in photographs of each hour.
  dawn: { az: 95, alt: 7, lit: [255, 198, 154], mid: [176, 124, 142], shade: [36, 42, 82], amb: 0.22 },
  morning: { az: 125, alt: 30, lit: [255, 241, 216], mid: [172, 164, 152], shade: [44, 58, 86], amb: 0.12 },
  midday: { az: 180, alt: 62, lit: [252, 250, 244], mid: [162, 162, 158], shade: [58, 62, 70], amb: 0.1 },
  afternoon: { az: 235, alt: 32, lit: [255, 222, 158], mid: [184, 150, 110], shade: [58, 46, 60], amb: 0.12 },
  dusk: { az: 265, alt: 7, lit: [255, 148, 86], mid: [180, 94, 92], shade: [40, 26, 66], amb: 0.22 },
};
/** Light colours for a real sun: warm and soft near the horizon, neutral high up; mornings a little cooler than afternoons. */
function sunColours(az, alt) {
  const mix = (a, b, t) => ({ lit: a.lit.map((v, i) => lerp(v, b.lit[i], t)), mid: a.mid.map((v, i) => lerp(v, b.mid[i], t)), shade: a.shade.map((v, i) => lerp(v, b.shade[i], t)), amb: lerp(a.amb, b.amb, t) });
  const byHeight = (low, mid) => (alt <= 7 ? low : alt <= 30 ? mix(low, mid, (alt - 7) / 23) : mix(mid, LIGHTS.midday, Math.min(1, (alt - 30) / 32)));
  const side = clamp((az - 160) / 40, 0, 1);   // east of south: morning; west: afternoon; blended across noon
  return mix(byHeight(LIGHTS.dawn, LIGHTS.morning), byHeight(LIGHTS.dusk, LIGHTS.afternoon), side);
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
  const ex = S.ex, L = lightVec(S.az, S.alt), LT = S.real ? (LIGHTS.sun ||= sunColours(S.az, S.alt)) : null, LTn = Math.max(Math.sin(S.alt * D2R), 0.3);
  const EXP_FLAT = 0.55, EXP_HEAD = Math.max(0.25, 1 / LTn - 1);
  const M1 = lightVec(225, 35), M2 = lightVec(270, 35), M3 = lightVec(315, 35), M4 = lightVec(360, 35);
  const [lo, hi] = lohi || [0, 1], span = (hi - lo) || 1, slopeMax = 70 / ex, rg = S.rg, k = ex / (2 * res);
  // Terrain colour: lit ground takes it; shadows go to a dark shade of it. Time-of-day light is tinted by it.
  const TC = hexRgb(S.tc), TD = TC.map(v => v * 0.09), TK = TC.map((v, i) => v / hexRgb(LOOK.tc)[i]);
  const grey = t => { R = lerp(TD[0], TC[0], t); G = lerp(TD[1], TC[1], t); B = lerp(TD[2], TC[2], t); };
  let R, G, B, s;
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
      if (mode === 'hs' && LT) {
        // Time-of-day light: brightness relative to flat ground in that sun, tinted from shadow to sunlit colour.
        // Real sun: an exposure that keeps flat ground in the middle tones however high the sun is, and leaves
        // room above it for the slopes facing the sun (a high summer sun otherwise lights everything near white).
        const d = clamp((gx * L[0] + gy * L[1] + L[2]) * nn, 0, 1), x = d / LTn;
        const t = LT.amb + (1 - LT.amb) * (!S.real ? Math.min(1, x * 0.78) : x <= 1 ? x * EXP_FLAT : EXP_FLAT + (1 - EXP_FLAT) * Math.min(1, (x - 1) / EXP_HEAD));
        const [a, b, u] = t < 0.5 ? [LT.shade, LT.mid, t * 2] : [LT.mid, LT.lit, t * 2 - 1];
        R = Math.min(255, lerp(a[0], b[0], u) * TK[0]); G = Math.min(255, lerp(a[1], b[1], u) * TK[1]); B = Math.min(255, lerp(a[2], b[2], u) * TK[2]);
      }
      else if (mode === 'hs') grey(clamp((gx * L[0] + gy * L[1] + L[2]) * nn, 0, 1));
      else if (mode === 'multi') {
        s = (Math.max(0, gx * M1[0] + gy * M1[1] + M1[2]) + Math.max(0, gx * M2[0] + gy * M2[1] + M2[2]) + Math.max(0, gx * M3[0] + gy * M3[1] + M3[2]) + Math.max(0, gx * M4[0] + gy * M4[1] + M4[2])) * nn * 0.3125;
        grey(Math.min(1, s));
      } else if (mode === 'slope') {
        const deg = Math.atan(Math.sqrt(gx * gx + gy * gy) / ex) / D2R, t = 1 - Math.min(1, deg / slopeMax);
        grey(t);
      } else if (mode === 'lrm') {
        const f = field ? field[i] : 0, t = f !== f ? 0 : clamp(f / rg, -1, 1);
        s = 0.75 + 0.25 * Math.max(0, (gx * L[0] + gy * L[1] + L[2]) * nn);
        if (t >= 0) { R = lerp(238, 178, t); G = lerp(236, 64, t); B = lerp(228, 40, t); } else { R = lerp(238, 22, -t); G = lerp(236, 104, -t); B = lerp(228, 128, -t); }
        R *= s; G *= s; B *= s;
      } else if (mode === 'svf') {
        // Open sky is light; ditches, sunken paths and wall foundations go dark.
        let t = field[i] !== field[i] ? 1 : clamp((field[i] - 0.66) / 0.34, 0, 1);
        // Depth: ground lower than its surroundings (valleys, rivers) darkens, like a black-and-white photograph.
        if (field.depth) { const dv = field.depth[i]; if (dv === dv) t *= clamp(1 + field.depthK * (dv - 0.5) * 2, 0.08, 1); }
        grey(t);
      } else if (mode === 'open') {
        // Positive: raised features light. Negative is flipped so hollows read dark too.
        const f = field[i]; let t = f !== f ? 0.5 : clamp((f - 62) / 30, 0, 1);
        if (S.opn === 'neg') t = 1 - t;
        grey(t);
      } else if (mode === 'rrim') {
        // Red Relief Image Map: ridge (light) to valley (dark), and the steeper the redder.
        const f = field[i], L = f !== f ? 0.5 : clamp(0.5 + f / 12, 0, 1);
        const deg = Math.atan(Math.sqrt(gx * gx + gy * gy)) / D2R, sat = Math.min(1, deg / 38), v = 24 + 231 * L;
        R = v; G = v * (1 - 0.82 * sat); B = v * (1 - 0.9 * sat);
      } else if (mode === 'elev') {
        const col = ramp((v - lo) / span); s = 0.45 + 0.65 * Math.max(0, (gx * L[0] + gy * L[1] + L[2]) * nn);
        R = col[0] * s; G = col[1] * s; B = col[2] * s;
      } else {
        // Canopy height only where both detailed models are loaded; elsewhere plain shading.
        const gr = other ? other[i] : NaN, top = field ? field[i] : NaN, ht = gr === gr && top === top ? top - gr : 0;
        s = 0.35 + 0.5 * Math.max(0, (gx * M3[0] + gy * M3[1] + M3[2]) * nn);
        if (ht < 0.5) grey(s); else { const t = Math.min(1, ht / 25); R = lerp(196, 18, t); G = lerp(222, 92, t); B = lerp(120, 54, t); }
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
function renderRelief(d, ow, oh, wx0, wy0, ws, split = null, levelWs = ws, gopt = {}) {
  const p = plan(), lat = yToLat(wy0 - oh * ws / 2), res = ws * Math.cos(lat * D2R);
  const grid = (s, o = {}) => buildGrid(s === 'g' ? 'dtm' : s, ow, oh, wx0, wy0, ws, { levelWs, ...gopt, ...o });
  const one = (s, from, to) => {
    if (HORIZON[p.mode]) {
      // The horizon search looks past the edges, so the grid is built with a margin and cropped after.
      const rpx = clamp(Math.round(S.hr / res), 3, 64), pad = rpx;
      const pw = ow + 2 * pad, ph = oh + 2 * pad;
      const zp = buildGrid(s === 'g' ? 'dtm' : s, pw, ph, wx0 - pad * ws, wy0 + pad * ws, ws, { levelWs, ...gopt });
      const fp = horizonField(zp, pw, ph, res, rpx, p.mode === 'svf' ? 'svf' : p.mode === 'rrim' ? 'rrim' : S.opn);
      const z = new Float32Array(ow * oh), field = new Float32Array(ow * oh);
      for (let r = 0; r < oh; r++) { const o = (r + pad) * pw + pad; z.set(zp.subarray(o, o + ow), r * ow); field.set(fp.subarray(o, o + ow), r * ow); }
      if (p.mode === 'svf' && S.dep > 0) { field.depth = depthField(s === 'g' ? 'dtm' : s, ow, oh, wx0, wy0, ws, levelWs, gopt); field.depthK = S.dep / 100; }
      shadeGrid(d, ow, oh, from, to, z, p.mode, res, null, field, null);
      return z;
    }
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
const LBL_Z = 11, lblTiles = new Map(), lblQueue = [];   // name squares of about 20 km
let lblErr = '';
let lblBusy = 0;
const PLACE_RANK = { city: [0, 9, 17], town: [1, 10, 15.5], village: [2, 12, 14], suburb: [3, 13, 13], hamlet: [4, 13.5, 13], neighbourhood: [5, 14.5, 12.5], locality: [6, 14.5, 12.5], isolated_dwelling: [7, 15, 12], peak: [5, 13, 12.5], archaeological_site: [4, 13, 12.5], ruins: [6, 14, 12],
  // Official geosites show early; geological features volunteers mapped in OpenStreetMap only close up.
  note: [0, 10, 12.5], geosite: [2, 10.5, 13], 'geodiversity site': [3, 12, 12.5],
  cave_entrance: [6, 14, 11.5], geological: [6, 14, 11.5], rock: [7, 14.5, 11.5], stone: [7, 14.5, 11.5], arch: [6, 14, 11.5], cliff: [7, 14.5, 11.5],
  gorge: [6, 13.5, 11.5], sinkhole: [7, 14.5, 11.5], volcano: [5, 13, 12], dune: [7, 14.5, 11.5], waterfall: [6, 14, 11.5] };
const GEO_OSM = new Set(['cave_entrance', 'geological', 'rock', 'stone', 'arch', 'cliff', 'gorge', 'sinkhole', 'volcano', 'dune', 'waterfall']);
const isGeo = p => p.src || GEO_OSM.has(p.kind);   // a geosite (official, with src) or a geological feature from OpenStreetMap

/* ---------- geosites: the official inventories (LNEG mainland, Madeira, Azores), gathered by /api/geosites ---------- */
const GEO = { items: [], st: 'idle', credits: {}, err: '', hits: [] };
function geoLoad() {
  if (GEO.st !== 'idle') return;
  GEO.st = 'loading';
  fetch('/api/geosites', { signal: AbortSignal.timeout(300000) })
    .then(r => r.json())
    .then(j => {
      GEO.items = (j.items || []).map(it => ({ ...it, kind: it.kind || 'geosite', mx: lonToX(it.lon), my: latToY(it.lat),
        ring: it.area && it.area.map(r => r.map(([lo, la]) => [lonToX(lo), latToY(la)])) }));
      GEO.credits = j.credits || {}; GEO.st = 'ok';
      const bad = Object.entries(j.status || {}).filter(([, v]) => /failed/.test(v));
      GEO.err = bad.length ? `Some geosites could not load: ${bad.map(([k, v]) => `${{ lneg: 'mainland', madeira: 'Madeira', azores: 'Azores' }[k] || k} (${v.replace(/^failed: /, '')})`).join('; ')}.` : '';
      geoUi(); ui(); draw();
    })
    .catch(e => { GEO.st = 'error'; GEO.err = `Geosites could not load (${e.message}). Trying again in a minute.`; geoUi(); setTimeout(() => { GEO.st = 'idle'; draw(); }, 60000); });
}
function geoUi() { const el = $('#geoStat'); if (!el) return; el.hidden = !GEO.err && GEO.st !== 'loading'; el.textContent = GEO.st === 'loading' ? 'Loading the geosite lists (once; kept for a month)…' : GEO.err; }
/** Official geosites inside a Mercator box. */
const geoIn = (x0, y0, x1, y1) => (S.geo ? (geoLoad(), GEO.items.filter(g => g.mx >= x0 && g.mx <= x1 && g.my >= y0 && g.my <= y1)) : []);
/** Credits of the geosite sources in view (on the 2D map, or around the 3D area). */
function geoCredits() {
  const r = res(), m = 2000, b = S.d3 && G3.region?.() ? null : [V.mx - W / 2 * r - m, V.my - H / 2 * r - m, V.mx + W / 2 * r + m, V.my + H / 2 * r + m];
  const srcs = new Set((b ? GEO.items.filter(g => g.mx >= b[0] && g.mx <= b[2] && g.my >= b[1] && g.my <= b[3]) : GEO.items.filter(g => Math.hypot(g.mx - V.mx, g.my - V.my) < 2e4)).map(g => g.src));
  return [...srcs].map(s => GEO.credits[s]).filter(Boolean);
}
/** Outlines of the geosites in view (2D map), drawn faintly under the names. */
function drawGeoAreas(ctx) {
  if (!S.geo || V.z < 12.5) return;
  const r = res(), x0 = V.mx - W / 2 * r, x1 = V.mx + W / 2 * r, y0 = V.my - H / 2 * r, y1 = V.my + H / 2 * r;
  ctx.save(); ctx.lineWidth = 1.6; ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(123,31,162,0.9)'; ctx.fillStyle = 'rgba(123,31,162,0.08)';
  for (const g of GEO.items) {
    if (!g.ring) continue;
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const rg of g.ring) for (const [x, y] of rg) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    if (bx1 < x0 || bx0 > x1 || by1 < y0 || by0 > y1) continue;
    ctx.beginPath();
    for (const rg of g.ring) rg.forEach(([x, y], i) => { const [sx, sy] = toScr(x, y); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.fill('evenodd'); ctx.stroke();
  }
  ctx.restore();
}
/** The details card of a geosite (click its name on the map). */
const GEO_SRC = { lneg: 'LNEG · Geo-Sítios inventory', madeira: 'Região Autónoma da Madeira (DRAAC)', azores: 'Geoparque Açores (UNESCO Global Geopark)' };
function geoCard(g) {
  const el = $('#geoCard'); if (!g) { el.hidden = true; return; }
  const kind = g.kind === 'geodiversity site' ? 'Geodiversity site' : 'Geosite';
  const where = [g.muni, g.island, g.dist].filter(Boolean).join(', ');
  el.innerHTML = `<button class="icon" id="geoClose" aria-label="Close">${ico('x')}</button>
    <small class="gk">${esc(kind)}${g.code ? ` · ${esc(g.code)}` : ''}</small><b>${esc(g.name)}</b>
    ${g.rel ? `<p>Relevance: ${esc(String(g.rel).toLowerCase())}</p>` : ''}${where ? `<p>${esc(where)}</p>` : ''}
    <p class="muted">${esc(GEO_SRC[g.src] || g.src)}</p>${g.link ? `<a href="${esc(g.link)}" target="_blank" rel="noopener">Open its record ${ico('arrow-right')}</a>` : ''}`;
  el.hidden = false; $('#geoClose').onclick = () => geoCard(null);
}
function lblFetchNext() {
  if (lblBusy >= 2 || !lblQueue.length) return;          // two at a time
  const key = lblQueue.shift(), t = lblTiles.get(key); if (!t || t.st !== 'queued') return lblFetchNext();
  lblBusy++; t.st = 'loading'; lblFetchNext();
  const [x, y] = key.split('/').map(Number);
  // Through the app's own server, which keeps the names and tries another OpenStreetMap server when one is busy.
  fetch(`/api/labels?x=${x}&y=${y}`, { signal: AbortSignal.timeout(100000) })
    .then(r => (r.ok ? r.json() : r.json().then(j => Promise.reject(new Error(j.error || 'labels ' + r.status)))))
    .then(j => {
      t.items = j.items.map(it => ({ name: it.name, kind: it.kind, mx: lonToX(it.lon), my: latToY(it.lat), ele: it.ele }));
      t.st = 'ok'; lblErr = ''; lblUi(); draw();
    })
    .catch(e => { t.st = 'error'; t.retry = Date.now() + 20000; lblErr = e.message || 'busy'; console.info('Place names:', e.message); lblUi(); setTimeout(draw, 20500); })
    .finally(() => { lblBusy--; setTimeout(lblFetchNext, 20); });
}
/** Draws place names for a box into ctx (cw×ch px at ws metres per px); scale enlarges text for 3D textures. */
/** Place names worth showing at map zoom z inside a Mercator box, most important first (fetches missing label tiles). */
function labelItems(x0, y0, x1, y1, z) {
  if (z < 10) return [];
  const n = 2 ** LBL_Z, tw = WORLD / n;
  const tx0 = Math.floor((x0 + HALF) / tw), tx1 = Math.floor((x1 + HALF) / tw), ty0 = Math.floor((HALF - y1) / tw), ty1 = Math.floor((HALF - y0) / tw);
  if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 30) return [];
  const items = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const key = `${tx}/${ty}`; let t = lblTiles.get(key);
    if (!t || (t.st === 'error' && Date.now() > t.retry)) { t = { st: 'queued' }; lblTiles.set(key, t); lblQueue.unshift(key); }
    if (t.st === 'ok') items.push(...t.items);
  }
  lblFetchNext();
  items.push(...geoIn(x0, y0, x1, y1), ...noteItems(x0, y0, x1, y1));
  return items.filter(p => PLACE_RANK[p.kind] && z >= PLACE_RANK[p.kind][1] && (p.kind === 'note' ? true : isGeo(p) ? S.geo : S.labels)).sort((a, b) => PLACE_RANK[a.kind][0] - PLACE_RANK[b.kind][0]);
}
/** One place name at screen x, y (font size fixed on screen), skipped if it would overlap one already drawn. */
function drawLabel(ctx, p, x, y, scale, boxes) {
  const [, , size] = PLACE_RANK[p.kind], fs = size * scale, geo = isGeo(p), special = geo || p.kind === 'peak' || p.kind === 'archaeological_site' || p.kind === 'ruins';
  const label = p.kind === 'peak' && p.ele ? `${p.name} ${Math.round(p.ele)} m` : p.name;
  ctx.font = `${p.kind === 'city' || p.kind === 'town' || p.kind === 'village' || p.src ? 700 : 600} ${p.src ? '' : geo ? 'italic ' : ''}${fs}px Roboto, system-ui, sans-serif`.replace('600 italic', 'italic 600');
  if (p.kind === 'note') {
    // A note: the same pin as the area's, in yellow, its name beside it (half-transparent while it is being placed).
    const k = 1.15 * scale; ctx.font = `700 ${12.5 * scale}px Roboto, system-ui, sans-serif`;
    const tw = ctx.measureText(label).width, nb = [x - 10 * k, y - 23 * k, x + 13 * k + tw + 4, y + 2];
    if (boxes.some(b => b[0] < nb[2] && b[2] > nb[0] && b[1] < nb[3] && b[3] > nb[1])) return false;
    boxes.push(nb);
    ctx.save(); if (p.editing) ctx.globalAlpha = 0.65; drawPinHead(ctx, x, y, p.note?.must ? '#e5322d' : '#f9c11a', k);
    ctx.textAlign = 'left'; ctx.lineWidth = 4 * scale; ctx.strokeStyle = p.note?.must ? 'rgba(40,6,4,0.9)' : 'rgba(28,22,4,0.9)'; ctx.strokeText(label, x + 11 * k, y - 15 * k);
    ctx.fillStyle = p.note?.must ? '#ffb4ad' : '#ffe58a'; ctx.fillText(label, x + 11 * k, y - 15 * k); ctx.restore();
    return nb;
  }
  const w = ctx.measureText(label).width, ly = special ? y - fs * 0.9 : y, box = [x - w / 2 - 3, ly - fs * 0.6, x + w / 2 + 3, ly + fs * 0.6];
  if (boxes.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) return false;
  boxes.push(box);
  if (geo) {
    // A diamond: filled for an official geosite, hollow for a feature from OpenStreetMap.
    const d = (p.src ? 4.6 : 3.8) * scale;
    ctx.beginPath(); ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath();
    ctx.lineWidth = 1.6 * scale; ctx.strokeStyle = '#7b1fa2'; ctx.fillStyle = p.src ? '#7b1fa2' : 'rgba(250,248,242,0.9)'; ctx.fill(); ctx.stroke();
  } else if (special) {
    ctx.fillStyle = p.kind === 'peak' ? '#3a2f22' : '#7a2e12';
    ctx.beginPath();
    if (p.kind === 'peak') { ctx.moveTo(x, y - 4 * scale); ctx.lineTo(x + 4 * scale, y + 3 * scale); ctx.lineTo(x - 4 * scale, y + 3 * scale); }
    else ctx.arc(x, y, 3.2 * scale, 0, 7);
    ctx.fill();
  }
  ctx.lineWidth = 3.5 * scale; ctx.strokeStyle = 'rgba(250,248,242,0.92)'; ctx.strokeText(label, x, ly);
  ctx.fillStyle = p.kind === 'note' ? '#7a4a00' : geo ? (p.src ? '#6a1b9a' : '#4a2a5a') : p.kind === 'archaeological_site' || p.kind === 'ruins' ? '#7a2e12' : '#1d211e'; ctx.fillText(label, x, ly);
  return box;
}
function drawLabels(ctx, cw, ch, wx0, wy0, ws, scale, boxes = []) {
  const z = Math.log2(WORLD / (256 * ws * scale));
  ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  for (const p of labelItems(wx0, wy0 - ch * ws, wx0 + cw * ws, wy0, z)) {
    const x = (p.mx - wx0) / ws, y = (wy0 - p.my) / ws;
    if (x < -50 || y < -20 || x > cw + 50 || y > ch + 20) continue;
    const box = drawLabel(ctx, p, x, y, scale, boxes);
    if (box && p.kind === 'note' && scale === 1 && !p.editing) NOTES.hits.push({ box, n: p.note });
    if (box && p.src && scale === 1) GEO.hits.push({ box: [Math.min(box[0], x - 7), Math.min(box[1], y - 7), Math.max(box[2], x + 7), Math.max(box[3], y + 7)], p });
  }
  ctx.restore();
}
/** The pin's name, beside the pin symbol whose point is at x, y. */
/** The pin's label: a name the app picked gets " area" after it (the pin is near the place, not at it);
 *  a name you typed is shown as written. */
const pinLabel = (name, custom) => (!name ? '' : custom || /\b(area|área)$/i.test(name) ? name : `${name} area`);
function drawPinName(ctx, x, y, name, boxes) {
  if (!name) return;
  ctx.save(); ctx.font = '700 13px Roboto, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const w = ctx.measureText(name).width; boxes && boxes.push([x - 12, y - 32, x + 16 + w, y - 10]);
  ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(12,26,28,0.9)'; ctx.strokeText(name, x + 14, y - 21);
  ctx.fillStyle = '#bfe9ee'; ctx.fillText(name, x + 14, y - 21); ctx.restore();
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
  const qTiles = Math.min(DPR, Math.sqrt(2.2e6 / (W * H))), qFull = HORIZON[S.mode] ? Math.min(qTiles, Math.sqrt(1.4e6 / (W * H))) : qTiles;
  const q = interacting || loading ? Math.min(qFull, Math.sqrt((HORIZON[S.mode] ? 0.35e6 : 0.6e6) / (W * H))) : qFull;
  const ow = Math.max(1, Math.round(W * q)), oh = Math.max(1, Math.round(H * q));
  if (off.width !== ow || off.height !== oh) { off.width = ow; off.height = oh; }
  const img = cOff.createImageData(ow, oh);
  renderRelief(img.data, ow, oh, wx0, wy0, r * W / ow, S.swX, r / qTiles);
  cOff.putImageData(img, 0, 0);
  cRelief.setTransform(1, 0, 0, 1, 0, 0); cRelief.clearRect(0, 0, cvRelief.width, cvRelief.height);
  cRelief.imageSmoothingEnabled = true; cRelief.drawImage(off, 0, 0, cvRelief.width, cvRelief.height);
  cvRelief.style.opacity = S.op;
  paintOver();
}

function paintOver() {
  cOver.setTransform(DPR, 0, 0, DPR, 0, 0); cOver.clearRect(0, 0, W, H);
  // Village and place names over the relief, so small localities can be found by eye.
  // Squares and pin first; place names then avoid the pin and its name.
  const taken = drawAreas(cOver);
  if (MEAS.pts.length) { const [a, b] = MEAS.pts; drawMeasure(cOver, [toScr(a[0], a[1]), ...(b ? [toScr(b[0], b[1])] : [])], b ? measText() : '', taken); }
  GEO.hits = []; NOTES.hits = [];
  if (S.base !== 'map') drawGeoAreas(cOver);
  if ((S.labels || S.geo) && S.base !== 'map') { const r = res(); drawLabels(cOver, W, H, V.mx - W / 2 * r, V.my + H / 2 * r, r, 1, taken); }
  const p = plan();
  if (p.right) {
    const x = S.swX * W;
    cOver.fillStyle = MAPC; cOver.fillRect(x - 1.5, 0, 3, H);
    cOver.beginPath(); cOver.arc(x, H / 2, 16, 0, 7); cOver.fill();
    drawIcon(cOver, 'arrow-left-right', x, H / 2, 16, '#0c1a1c', 2.4);
    cOver.textAlign = 'left'; cOver.textBaseline = 'alphabetic'; cOver.fillStyle = '#e9e4d8'; cOver.font = '600 12px Roboto,sans-serif';
    if (x > 110) cOver.fillText('Bare earth', x - 82, H - 80);
    if (W - x > 90) cOver.fillText('With trees', x + 12, H - 80);
  }
  if (here) {
    // You are here: blue dot, with a faint circle for how precise the position is.
    const [x, y] = toScr(here.mx, here.my), rr = here.acc / (res() * Math.cos(yToLat(here.my) * D2R));
    if (rr > 12 && rr < Math.max(W, H)) { cOver.fillStyle = 'rgba(66,133,244,0.12)'; cOver.strokeStyle = 'rgba(66,133,244,0.45)'; cOver.lineWidth = 1; cOver.beginPath(); cOver.arc(x, y, rr, 0, 7); cOver.fill(); cOver.stroke(); }
    cOver.fillStyle = '#4285f4'; cOver.strokeStyle = '#fff'; cOver.lineWidth = 2.5; cOver.beginPath(); cOver.arc(x, y, 6.5, 0, 7); cOver.fill(); cOver.stroke();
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
  const c = $('#gl'); let gl = null, prog = null, vao = null, bufs = [], tex = null, nIdx = 0, reg = null, U = {}, building = false, settling = false;
  const cam = { yaw: 0.35, pitch: 0.62, dist: 1000, tx: 0, ty: 0, tz: 0, ortho: false, saved: null };   // ortho: the 2D top view
  const VS = '#version 300 es\nin vec3 p;in vec2 t;uniform mat4 M;out vec2 v;out vec3 w;void main(){v=t;w=p;gl_Position=M*vec4(p,1.0);}';
  // C: the background colour, also used where the texture has no terrain.
  const FS = '#version 300 es\nprecision highp float;in vec2 v;in vec3 w;uniform sampler2D T;uniform vec3 C;out vec4 o;void main(){vec4 c=texture(T,v);o=vec4(mix(C,c.rgb,c.a),1.0);}';
  function init() {
    if (gl) return true;
    gl = c.getContext('webgl2', { antialias: true });
    if (!gl) return false;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    U = { M: gl.getUniformLocation(prog, 'M'), T: gl.getUniformLocation(prog, 'T'), C: gl.getUniformLocation(prog, 'C'), p: gl.getAttribLocation(prog, 'p'), t: gl.getAttribLocation(prog, 't') };
    tex = gl.createTexture();
    return true;
  }
  /* For a loaded area, shape and surface both come only from its 50 cm sheets, at one tile level (16, or 15
     for big areas, so the tiles fit the browser's tile memory). Never the 30 m global terrain: mixing the two
     leaves steps between squares. Missing pieces stay open until they arrive. */
  function areaOpts() {
    if (!reg) return {};
    if (reg.polys) {
      // The sharpest level (down to 15) whose tiles over the area fit in the browser's tile memory.
      const cap = BUDGET.phone ? 90 : 160, cnt = k => (Math.ceil(reg.ww / (WORLD / 2 ** k)) + 1) * (Math.ceil(reg.wh / (WORLD / 2 ** k)) + 1);
      let k = Math.min(18, detail ? detail.maxZoom : 18); while (k > 15 && cnt(k) > cap) k--;
      return { minDetail: k, detailOnly: true, levelWs: resAt(k), waitK: k };
    }
    // A window: the sharpest tile level at which the whole view needs at most ~160 tiles, so they all fit in
    // memory and arrive in reasonable time (pieces served live, like Madeira's, are slow).
    let k = 18;
    while (k > 3 && (Math.ceil(reg.ww / (WORLD / 2 ** k)) + 1) * (Math.ceil(reg.wh / (WORLD / 2 ** k)) + 1) > 160) k--;
    return { levelWs: resAt(k), waitK: k };
  }
  /** Asks for the area's tiles and waits (with progress) until they are in, so the model is built once, complete. */
  async function waitTiles() {
    const o = areaOpts(); if (!o.waitK || !detail || !detailUsable()) return;
    const k = clamp(o.waitK, detail.minZoom, detailMaxZoom(reg.wx0, reg.wy0 - reg.wh, reg.wx0 + reg.ww, reg.wy0)), n = 2 ** k, tw = WORLD / n, surf = meshSurface();
    const boxes = reg.polys ? reg.polys.map(boxOf) : [[reg.wx0, reg.wy0 - reg.wh, reg.wx0 + reg.ww, reg.wy0]];
    const tx0 = Math.floor((reg.wx0 + HALF) / tw), tx1 = Math.floor((reg.wx0 + reg.ww + HALF) / tw);
    const ty0 = Math.floor((HALF - reg.wy0) / tw), ty1 = Math.floor((HALF - (reg.wy0 - reg.wh)) / tw);
    const cx = (tx0 + tx1) / 2, cy = (ty0 + ty1) / 2, t0 = performance.now();
    busy(true, reg.polys ? 'Loading the area’s terrain…' : 'Loading the terrain…');
    try {
      while (S.d3 && performance.now() - t0 < 120000) {
        let wait = 0, total = 0;
        for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
          const x0 = tx * tw - HALF, y1 = HALF - ty * tw;
          if (!boxes.some(b => b[0] < x0 + tw && b[2] > x0 && b[1] < y1 && b[3] > y1 - tw)) continue;
          total++;
          const t = want(detail.id, surf, k, tx, ty, Math.hypot(tx - cx, ty - cy));
          if (!t || t.st === 'loading') wait++;
        }
        if (!wait) break;
        $('#busy').textContent = `${reg.polys ? 'Loading the area’s terrain' : 'Loading the terrain'}… ${Math.floor((1 - wait / total) * 100)}%`;
        await new Promise(r => setTimeout(r, 500));
      }
    } finally { busy(false); }
  }
  let meshInfo = null, lastV = null;
  const c2 = $('#gl2'), x2 = c2.getContext('2d');
  /** Model height (model units) at model x, z, bilinear; NaN off the model. */
  function heightAt(x, zz) {
    const { z, nx, ny, sx, sy, zmin, ex } = meshInfo;
    const fx = (x + sx / 2) / sx * (nx - 1), fy = (zz + sy / 2) / sy * (ny - 1);
    if (fx < 0 || fy < 0 || fx > nx - 1 || fy > ny - 1) return NaN;
    const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(ny - 2, Math.floor(fy)), u = fx - i, v = fy - j, q = j * nx + i;
    const h = (z[q] * (1 - u) + z[q + 1] * u) * (1 - v) + (z[q + nx] * (1 - u) + z[q + nx + 1] * u) * v;
    return (h - zmin) * ex;
  }
  /** The point of the model under the screen point px, py (CSS pixels of the 3D canvas): [mx, my] or null. */
  function pick(px, py) {
    if (!lastV || !meshInfo) return null;
    const { xA, yA, zA, fy, asp } = lastV, cw = c.width / DPR, ch = c.height / DPR;
    const nxs = (px / cw) * 2 - 1, nys = 1 - (py / ch) * 2;
    let eye = lastV.eye, d;
    if (lastV.ortho) { eye = [0, 1, 2].map(k => lastV.eye[k] + xA[k] * nxs * lastV.hW + yA[k] * nys * lastV.hH); d = [-zA[0], -zA[1], -zA[2]]; }
    else d = norm([xA[0] * nxs * asp / fy + yA[0] * nys / fy - zA[0], xA[1] * nxs * asp / fy + yA[1] * nys / fy - zA[1], xA[2] * nxs * asp / fy + yA[2] * nys / fy - zA[2]]);
    const step = reg.size / 3000, maxT = cam.dist * 20 + reg.size * 4;
    let prev = 0, above = true;
    for (let t = 0; t < maxT; t += step * (1 + t / (reg.size * 0.5))) {
      const x = eye[0] + d[0] * t, y = eye[1] + d[1] * t, zz = eye[2] + d[2] * t, h = heightAt(x, zz);
      if (h === h && y <= h) {
        let a = prev, b = t;   // refine between the last point above and this one
        for (let k = 0; k < 20; k++) { const m = (a + b) / 2, hm = heightAt(eye[0] + d[0] * m, eye[2] + d[2] * m); if (hm === hm && eye[1] + d[1] * m <= hm) b = m; else a = m; }
        const X = eye[0] + d[0] * b, Z = eye[2] + d[2] * b, { sx, sy } = meshInfo;
        return [reg.wx0 + (X + sx / 2) / sx * reg.ww, reg.wy0 - (Z + sy / 2) / sy * reg.wh];
      }
      prev = t; above = true;
    }
    return null;
  }
  /** The pin in 3D: a thin stem from the ground up to the pin symbol, drawn over the model. */
  /** Names and the pin over the 3D model, drawn flat on the screen at a fixed size, like a normal map. */
  function drawPin3D(MVP) {
    c2.width = c.width; c2.height = c.height; x2.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (!meshInfo) return;
    const { z, nx, ny, sx, sy, zmin, ex } = meshInfo, cw = c.width / DPR, ch = c.height / DPR;
    const proj = (x, y, zz) => {
      const v = [x, y, zz, 1], o = [0, 0, 0, 0];
      for (let r = 0; r < 4; r++) o[r] = MVP[r] * v[0] + MVP[4 + r] * v[1] + MVP[8 + r] * v[2] + MVP[12 + r] * v[3];
      return o[3] > 0 ? [(o[0] / o[3] + 1) / 2 * cw, (1 - o[1] / o[3]) / 2 * ch] : null;
    };
    // A Mercator point on the model's ground, or null when off the model.
    const ground = (mx, my, up = 0) => {
      const fx = (mx - reg.wx0) / reg.ww, fy = (reg.wy0 - my) / reg.wh;
      if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
      const h = z[Math.round(fy * (ny - 1)) * nx + Math.round(fx * (nx - 1))]; if (h !== h) return null;
      return proj(fx * sx - sx / 2, (h - zmin) * ex + up, fy * sy - sy / 2);
    };
    const boxes = [];
    // Pin first, so names give way to it.
    let pinAt = null;
    const p = reg.pin;
    if (S.pin3 && p) {
      const mx = lonToX(p.lon), my = latToY(p.lat), a = ground(mx, my), b = ground(mx, my, reg.size * 0.035);
      if (a && b) {
        x2.strokeStyle = MAPC; x2.lineWidth = 2; x2.beginPath(); x2.moveTo(a[0], a[1]); x2.lineTo(b[0], b[1]); x2.stroke();
        x2.fillStyle = MAPC; x2.beginPath(); x2.arc(a[0], a[1], 3, 0, 7); x2.fill();
        boxes.push([b[0] - 12, b[1] - 32, b[0] + 12, b[1] + 2]);
        pinAt = b;
      }
    }
    if (MEAS.pts.length) {
      // The measured line, draped on the ground.
      const [a, b] = MEAS.pts, n = b ? 96 : 0, P = [];
      for (let k = 0; k <= n; k++) { const t = n ? k / n : 0, q = ground(a[0] + ((b || a)[0] - a[0]) * t, a[1] + ((b || a)[1] - a[1]) * t, reg.size * 0.0015); if (q) P.push(q); }
      drawMeasure(x2, P, b ? measText() : '', boxes);
    }
    if (S.lab3 || S.geo) {
      // Detail of names follows how close the camera is, as zooming would on a map.
      const zEq = Math.log2(WORLD / (256 * Math.max(reg.ww, reg.wh) / Math.max(cw, ch))) + Math.log2(reg.size * 1.15 / cam.dist);
      const items = labelItems(reg.wx0, reg.wy0 - reg.wh, reg.wx0 + reg.ww, reg.wy0, Math.min(zEq, 18));
      x2.save(); x2.textAlign = 'center'; x2.textBaseline = 'middle'; x2.lineJoin = 'round';
      if (pinAt) drawPinName(x2, pinAt[0], pinAt[1], reg.pin === AR.pin && AR.name ? pinLabel(AR.name, AR.custom) : pinLabel(reg.name, reg.custom), boxes);
      for (const it of items) {
        if (reg.polys && !inPolys(reg.polys, it.mx, it.my)) continue;
        const q = ground(it.mx, it.my); if (!q || q[0] < -40 || q[1] < -20 || q[0] > cw + 40 || q[1] > ch + 20) continue;
        drawLabel(x2, it, q[0], q[1], 1, boxes);
      }
      x2.restore();
    }
    if (pinAt) { drawPinHead(x2, pinAt[0], pinAt[1]); if (!S.lab3) drawPinName(x2, pinAt[0], pinAt[1], reg.pin === AR.pin && AR.name ? pinLabel(AR.name, AR.custom) : pinLabel(reg.name, reg.custom)); }
  }
  function meshSurface() { const p = plan(); return p.mode === 'chm' ? 'dsm' : p.main === 'g' ? 'dtm' : p.main; }
  function buildMesh() {
    const { wx0, wy0, ww, wh } = reg, lat = yToLat(wy0 - wh / 2), gs = Math.cos(lat * D2R);
    const ex = S.ex;
    const step = Math.max(ww, wh) / (reg.polys && !BUDGET.phone ? 1279 : 899), nx = Math.max(2, Math.round(ww / step) + 1), ny = Math.max(2, Math.round(wh / step) + 1);
    const z = buildGrid(meshSurface(), nx, ny, wx0 - step / 2, wy0 + step / 2, step, { ...areaOpts(), smooth: true });
    // For an area, only the ground inside its squares is kept: the model is cut to the area's shape.
    const keep = new Uint8Array(nx * ny).fill(1);
    if (reg.polys) for (let j = 0, q = 0; j < ny; j++) for (let i = 0; i < nx; i++, q++) keep[q] = inPolys(reg.polys, wx0 + i * step, wy0 - j * step) && z[q] === z[q] ? 1 : 0;
    let zmin = Infinity; for (let q = 0; q < z.length; q++) if (keep[q] && z[q] < zmin) zmin = z[q]; if (!isFinite(zmin)) zmin = 0;
    const [lo, hi] = range(reg.polys ? z.filter((v, q) => keep[q]) : z);
    const pos = new Float32Array(nx * ny * 3), uv = new Float32Array(nx * ny * 2), sx = ww * gs, sy = wh * gs;
    for (let j = 0, q = 0; j < ny; j++) for (let i = 0; i < nx; i++, q++) {
      const v = z[q];
      pos[q * 3] = i / (nx - 1) * sx - sx / 2; pos[q * 3 + 1] = ((v === v ? v : zmin) - zmin) * ex; pos[q * 3 + 2] = j / (ny - 1) * sy - sy / 2;
      uv[q * 2] = i / (nx - 1); uv[q * 2 + 1] = j / (ny - 1);
    }
    let idx = new Uint32Array((nx - 1) * (ny - 1) * 6), q = 0;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, cc = a + nx, dd = cc + 1;
      if (!(keep[a] && keep[b] && keep[cc] && keep[dd])) continue;
      idx[q++] = a; idx[q++] = cc; idx[q++] = b; idx[q++] = b; idx[q++] = cc; idx[q++] = dd;
    }
    idx = idx.subarray(0, q);
    bufs.forEach(b => gl.deleteBuffer(b)); if (vao) gl.deleteVertexArray(vao);
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = (data, loc, size) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); return b; };
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    bufs = [vb(pos, U.p, 3), vb(uv, U.t, 2), ib];
    gl.bindVertexArray(null);
    nIdx = idx.length; reg.size = Math.max(sx, sy); reg.mid = ((lo + hi) / 2 - zmin) * ex;
    meshInfo = { z, nx, ny, sx, sy, zmin, ex };
  }
  function buildTex(quick) {
    const { wx0, wy0, ww, wh } = reg;
    const maxT = Math.min(quick ? 640 : 4096, gl.getParameter(gl.MAX_TEXTURE_SIZE), Math.round(Math.max(W, H) * DPR * 1.5));
    const ws = Math.max(ww, wh) / maxT, tw = Math.max(1, Math.round(ww / ws)), th = Math.max(1, Math.round(wh / ws));
    const cv = document.createElement('canvas'); cv.width = tw; cv.height = th; const cx = cv.getContext('2d');
    // Three cases, so the shading never shows the tiles' pixel grid:
    //  - texture about as fine as the tiles: shade exactly on the tiles' pixel centres, then resize a little;
    //  - texture much finer: shade at the texture's size from a smooth (bicubic) surface between tile pixels;
    //  - texture coarser: shade at the texture's size from the tiles averaged over each texel.
    const ao = areaOpts(), box = [wx0, wy0 - wh, wx0 + ww, wy0];
    let kk = ao.waitK || clamp(Math.ceil(Math.log2(WORLD / (256 * (ao.levelWs || ws))) - 0.25), 0, 22);
    kk = detailUsable() ? clamp(kk, detail.minZoom, detailMaxZoom(...box)) : Math.min(kk, CFG.global.maxZoom);
    const pxs = resAt(kk), coarse = ws >= pxs * 0.7 && ws <= pxs * 1.05;
    const gx0 = coarse ? Math.floor((wx0 + HALF) / pxs) * pxs - HALF : wx0, gy0 = coarse ? HALF - Math.floor((HALF - wy0) / pxs) * pxs : wy0;
    const rs = coarse ? pxs : ws, rw = coarse ? Math.ceil((wx0 + ww - gx0) / pxs) + 1 : tw, rh = coarse ? Math.ceil((gy0 - (wy0 - wh)) / pxs) + 1 : th;
    const rel = document.createElement('canvas'); rel.width = rw; rel.height = rh; const rx = rel.getContext('2d');
    const img = rx.createImageData(rw, rh); renderRelief(img.data, rw, rh, gx0, gy0, rs, null, coarse ? pxs : (ao.levelWs || ws), { ...ao, cubic: true, smooth: !coarse }); rx.putImageData(img, 0, 0);
    const src = [(wx0 - gx0) / rs, (gy0 - wy0) / rs, ww / rs, wh / rs];
    drawBase(cx, tw, th, wx0, wy0, ws);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    cx.globalAlpha = S.base === 'none' ? 1 : S.op; cx.drawImage(rel, ...src, 0, 0, tw, th); cx.globalAlpha = 1;
    if (reg.polys && S.grid) {
      // Thin outline of each square on the model, so the 1 km sheets stay readable.
      cx.strokeStyle = 'rgba(138,180,248,0.55)'; cx.lineWidth = Math.max(1, tw / 1600);
      for (const pg of reg.polys) { cx.beginPath(); pg.forEach(([mx, my], i) => { const x = (mx - wx0) / ws, y = (wy0 - my) / ws; i ? cx.lineTo(x, y) : cx.moveTo(x, y); }); cx.closePath(); cx.stroke(); }
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); }
    catch { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rel); }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  function home() { cam.yaw = 0.35; cam.pitch = 0.62; cam.dist = reg.size * 1.15; cam.tx = 0; cam.tz = 0; cam.ty = reg.mid; cam.ortho = false; cam.saved = null; }
  /** The 2D top view: straight down, north up, no perspective; off returns to where the 3D view was. */
  function setOrtho(on) {
    if (on === cam.ortho) return;
    if (on) { cam.saved = { yaw: cam.yaw, pitch: cam.pitch }; cam.yaw = 0; cam.pitch = Math.PI / 2 - 0.0005; }
    else if (cam.saved) { cam.yaw = cam.saved.yaw; cam.pitch = cam.saved.pitch; }
    cam.ortho = on; draw();
  }
  let built = 0, builds = 0;
  async function rebuild(keepCam, quiet) {
    if (!S.d3 || !gl) return;
    if (building) { if (quiet) tileArrived(); return; }
    building = true; if (!quiet) busy(true, 'Building 3D view…'); await new Promise(r => setTimeout(r, 20));
    try { buildMesh(); buildTex(); builds++; if (!keepCam) home(); else cam.ty = reg.mid; }
    catch (e) { console.error(e); }
    finally { building = false; built = performance.now(); if (!quiet) busy(false); }
    draw();
  }
  /** New light only: re-shade the model's picture (quick: at low detail, while a light control is dragged). */
  function relight(quick) {
    if (!S.d3 || !gl || building || !reg) return;
    try { buildTex(quick); } catch (e) { console.error(e); }
    draw();
  }
  async function enter() {
    try { if (!init()) { alertNote('3D needs WebGL2, which this browser has turned off.'); return false; } }
    catch (e) { alertNote('3D could not start: ' + e.message); return false; }
    // The loaded area (the current pin's, or a saved one under the middle of the screen); else the window.
    const a = area3d();
    if (a) {
      const b = boxOf(a.polys.flat()), m = Math.max(b[2] - b[0], b[3] - b[1]) * 0.01;
      reg = { wx0: b[0] - m, wy0: b[3] + m, ww: b[2] - b[0] + 2 * m, wh: b[3] - b[1] + 2 * m, polys: a.polys, name: a.name, custom: a.custom, pin: a.pin, trees: a.trees };
    } else { const r = res(); reg = { wx0: V.mx - W / 2 * r, wy0: V.my + H / 2 * r, ww: W * r, wh: H * r, trees: treesOnScreen() }; }
    // The model shows only once complete: built while hidden, then again when every detail tile has arrived.
    resize(); settling = true; c.style.visibility = 'hidden';
    let more = false;
    try {
      await waitTiles(); await rebuild(false);
      const pending = () => [...queue.values()].filter(q => q.group === 'd').length + active.d, t0 = performance.now();
      const left = () => `Loading the details… ${pending()} piece${pending() === 1 ? '' : 's'} left`;
      while (S.d3 && pending() && performance.now() - t0 < 120000) {
        if (!more) { more = true; busy(true, left()); } else $('#busy').textContent = left();   // one message, its text updated
        await new Promise(r => setTimeout(r, 400));
      }
      if (more) { more = false; busy(false); if (S.d3) await rebuild(true); }
    } finally { if (more) busy(false); settling = false; c.style.visibility = ''; }
    draw(); return true;
  }
  function resize() { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function mul(a, b) { const o = new Float32Array(16); for (let ci = 0; ci < 4; ci++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[ci * 4 + k]; o[ci * 4 + r] = s; } return o; }
  function render() {
    if (!gl || !nIdx) return;
    const sky = hexRgb(S.bg).map(v => v / 255);
    gl.viewport(0, 0, c.width, c.height); gl.clearColor(sky[0], sky[1], sky[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    const cp = Math.cos(cam.pitch), t = [cam.tx, cam.ty, cam.tz];
    const eye = [cam.tx + cam.dist * cp * Math.sin(cam.yaw), cam.ty + cam.dist * Math.sin(cam.pitch), cam.tz + cam.dist * cp * Math.cos(cam.yaw)];
    const n = cam.dist / 400, f = cam.dist * 20 + reg.size * 4, fy = 1 / Math.tan(0.4);
    const zA = norm(sub(eye, t)), xA = norm(cross([0, 1, 0], zA)), yA = cross(zA, xA), asp = c.width / c.height;
    const view = [xA[0], yA[0], zA[0], 0, xA[1], yA[1], zA[1], 0, xA[2], yA[2], zA[2], 0, -dot(xA, eye), -dot(yA, eye), -dot(zA, eye), 1];
    // Top view: an orthographic box as tall as the perspective view would show at the target.
    const hH = cam.dist / fy, hW = hH * asp;
    const P = cam.ortho ? [1 / hW, 0, 0, 0, 0, 1 / hH, 0, 0, 0, 0, -2 / (f - n), 0, 0, 0, -(f + n) / (f - n), 1]
      : [fy / asp, 0, 0, 0, 0, fy, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0];
    lastV = { eye, xA, yA, zA, fy, asp, ortho: cam.ortho, hW, hH };
    gl.useProgram(prog); gl.uniformMatrix4fv(U.M, false, mul(P, view));
    gl.uniform3fv(U.C, sky);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U.T, 0);
    gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, nIdx, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null);
    drawPin3D(mul(P, view)); northUi();
  }
  const pts = new Map(); let mode = '', pinch = null;
  const clampD = v => clamp(v, reg.size * 0.01, reg.size * 6);
  c.addEventListener('contextmenu', e => e.preventDefault());
  let tap3 = null;
  c.addEventListener('pointerdown', e => {
    c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    tap3 = pts.size === 1 ? { x: e.clientX, y: e.clientY, ox: e.offsetX, oy: e.offsetY } : null;
    mode = e.button === 2 || e.shiftKey ? 'pan' : 'rot';
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), dist: cam.dist }; }
  });
  c.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (tap3 && Math.hypot(e.clientX - tap3.x, e.clientY - tap3.y) > 5) tap3 = null;
    if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()]; cam.dist = clampD(pinch.dist * pinch.d / Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]))); }
    else if (mode === 'pan' || cam.ortho) { const k = cam.dist * 0.0016, sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw); cam.tx += -dx * k * cy - dy * k * sy; cam.tz += dx * k * sy - dy * k * cy; }
    else { cam.yaw -= dx * 0.006; cam.pitch = clamp(cam.pitch + dy * 0.006, 0.06, 1.53); }
    draw();
  });
  const up = e => {
    if (MEAS.on && tap3 && e.type === 'pointerup' && pts.size === 1) { const q = pick(tap3.ox, tap3.oy); if (q) measureAdd(q[0], q[1]); }
    tap3 = null; pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
  };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  c.addEventListener('wheel', e => { e.preventDefault(); cam.dist = clampD(cam.dist * Math.exp(e.deltaY * 0.0012)); draw(); }, { passive: false });
  return { enter, rebuild, relight, render, settling: () => settling, resize, region: () => reg, yaw: () => cam.yaw, faceNorth: () => { cam.yaw = 0; render(); }, setOrtho, ortho: () => cam.ortho,
    lastBuilt: () => built, builds: () => builds, zoom: f => { cam.dist = clampD(cam.dist * f); draw(); }, home: () => { home(); draw(); } };
})();

/* ---------- detailed sources: discovery, downloads ---------- */
const sourceCache = new Map();
let prepareT = 0, preparing = false;
// Two download queues: the 2 m sheets the view needs (they follow the view, and go first because
// they are small), and the 50 cm sheets of areas you chose to load (they keep going wherever you look).
let viewQ = [], areaQ = [], fetching = 0, viewDone = 0, viewTotal = 0, fetchErr = null, current = null;
const inFlight = new Set();
const unitKey = u => `${u.coll}/${u.num}`;

function viewBbox() {
  const g = S.d3 && G3.region();
  if (g) return [xToLon(g.wx0), yToLat(g.wy0 - g.wh), xToLon(g.wx0 + g.ww), yToLat(g.wy0)];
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
  if (next) lastDetail = next;
  detail = next;
  if (changed) { ui(); draw(); }
  q2Ui();
}
let lastDetail = null;            // the most recent detailed source seen (areas keep using it when you zoom out)

/* 2 m terrain loads only when asked ("Load 2 m terrain for this screen"): every sheet on screen, nearest the centre first. */
const MAX_2M = 120;
let q2 = null;                  // last request: { n, stored, queued } for the screen it was made on
function screenKm() {
  const r = res(), k = Math.cos(yToLat(V.my) * D2R);
  return [W * r * k / 1000, H * r * k / 1000];
}
function q2Ui() {
  const btn = $('#load2m'), hint = $('#q2Hint'); if (!btn) return;
  const src = detail;
  $('#quickSec').hidden = !src || !src.needsPrepare;
  if (!src) return;
  const [wk, hk] = screenKm(), est = Math.ceil(wk + 1) * Math.ceil(hk + 1);
  if (!src.ready) { btn.disabled = true; hint.textContent = src.message || 'The detailed data is not available right now.'; return; }
  if (preparing) { btn.disabled = true; lbl(btn, 'Listing the sheets…'); hint.textContent = ''; return; }
  lbl(btn, 'Load 2 m terrain for this screen'); $('#q2on').checked = S.q2;
  if (est > MAX_2M) { btn.disabled = true; hint.textContent = `This screen covers about ${Math.round(wk * hk)} km² (${est} sheets). Zoom in until it's under ${MAX_2M} sheets.`; return; }
  btn.disabled = false;
  hint.textContent = viewTotal ? '' : q2 ? `Last request: ${q2.n} sheets, ${q2.stored} already stored${q2.queued ? `, ${q2.queued} downloaded` : ''}.` : `About ${est} sheets of 1 km for this screen, roughly ${Math.max(1, Math.round(est * 3 / 60))} min the first time. Stored after that.`;
}

async function prepare() {
  if (!detail || !detail.ready || preparing) return;
  const id = detail.id, bbox = viewBbox();
  preparing = true; q2Ui();
  try {
    // Scouting is bare earth only: half the downloads.
    const r = await fetch(`/api/prepare?src=${detail.id}&z=${Math.round(V.z)}&surfaces=dtm&bbox=${bbox.map(v => v.toFixed(5)).join(',')}`);
    const j = await r.json();
    if (!r.ok) { fetchErr = j.error || `HTTP ${r.status}`; if (r.status === 401) detail.ready = false; ui(); return; }
    fetchErr = null;
    // The newest request wins: its sheets (nearest the centre first) replace whatever was still queued.
    const wanted = j.units.filter(u => !u.cached && !inFlight.has(unitKey(u)));
    viewQ = wanted.map(u => ({ ...u, src: id }));
    q2 = { n: j.units.length, stored: j.units.filter(u => u.cached).length, queued: wanted.length };
    viewDone = 0; viewTotal = viewQ.length + (current && !current.area ? 1 : 0);
    retryPending(true);
    runFetches(); ui();
  } catch (e) { fetchErr = e.message; ui(); }
  finally { preparing = false; ui(); }
}
/** Stops 2 m downloads, switches 2 m off and deletes every stored 2 m sheet (a sheet mid-download is deleted when it lands). */
let purge2m = false;
function stop2m() {
  const busy2m = current && !current.area;
  viewQ = []; viewTotal = viewDone = 0;
  set2m(false);
  purge2m = busy2m;
  fetch(`/api/storage?src=${(detail || lastDetail)?.id || 'pt-dgt'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clean: 'all2m' }) }).catch(() => {});
}
/** Turns 2 m terrain on or off; the map is redrawn from the right data either way. */
function set2m(on) {
  if (S.q2 === on) return;
  S.q2 = on; try { localStorage.setItem('lidar-2m', on ? '1' : '0'); } catch {}
  if (!on) { viewQ = []; viewTotal = viewDone = 0; }
  tiles.clear(); ui(); S.d3 ? tileArrived() : draw();
}
$('#q2on').onchange = e => set2m(e.target.checked);
$('#load2m').onclick = () => { set2m(true); prepare(); };

function runFetches() {
  while (fetching < 1 && (viewQ.length || areaQ.length)) {
    const u = viewQ.length ? viewQ.shift() : areaQ.shift(), src = u.src || detail?.id || lastDetail?.id;
    if (!src) return;
    fetching++; inFlight.add(unitKey(u)); current = u; ui(); draw();
    let ok = false;
    // A sheet that takes over 4 minutes is given up on, so one stuck download never blocks the rest.
    fetch(`/api/fetch?src=${src}&coll=${encodeURIComponent(u.coll)}&num=${encodeURIComponent(u.num)}`, { method: 'POST', signal: AbortSignal.timeout(240000) })
      .then(async r => { if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); } })
      .then(() => { fetchErr = null; ok = true; })
      .catch(e => { fetchErr = `Could not download sheet ${u.num}: ${e.name === 'TimeoutError' ? 'it took too long; it will be tried again later' : e.message}`; })
      .finally(() => {
        fetching--; inFlight.delete(unitKey(u)); current = null;
        if (u.area) areaSheetDone(u, ok);
        else {
          viewDone = Math.min(viewDone + 1, viewTotal); retryPending(ok);
          if (purge2m) { purge2m = false; fetch(`/api/storage?src=${src}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clean: 'all2m' }) }).catch(() => {}); }
        }
        if (!viewQ.length && !(current && !current.area)) viewDone = viewTotal = 0;
        ui(); draw(); runFetches();
      });
  }
}

/** Asks again for tiles that were not ready. Partly-ready tiles are only asked again when a new sheet arrived. */
function retryPending(newData = false) {
  let n = 0;
  for (const [k, t] of tiles) {
    if (t.st === 'pending' || t.st === 'error') { tiles.delete(k); n++; }
    else if (newData && t.partial && !t.stale) { t.stale = true; n++; }
  }
  if (n) { S.d3 ? tileArrived() : draw(); }
}

/* ---------- detailed areas: pin, rings of 1 km squares, load, saved list ---------- */
const AR = { pinning: false, pin: null, rings: 0, data: null, checking: false, err: null, id: null, name: '', seq: 0,
  mode: 'rings',        // 'rings': pin + rings; 'cells': chosen squares (drawn shape, edited)
  ids: [],              // the chosen squares in 'cells' mode
  drawing: null,        // { pts: [[mx,my]…], hover: [mx,my] } while drawing a shape
  editing: false,       // tapping squares adds or removes them
  shape: null,          // the drawn outline, [[mx,my]…], shown over its squares
  making: false,        // the New area (or Change squares) steps are open
  trees: saved('lidar-trees') === '1',   // also download "with trees" (MDS) sheets
  autoLoad: false };    // load as soon as the squares are known (Add trees)
/** Whether a sheet of the current area is wanted: bare earth always, "with trees" only when asked for. */
const wantUnit = u => AR.trees || !isTreeUnit(u);
let areas = [];                                   // saved areas, from /api/areas
let landing = null;                               // id of the saved area the app opens on
const areaProg = new Map();                       // area id -> { name, done, total, failed }
const ringToMerc = ring => ring.map(([lo, la]) => [lonToX(lo), latToY(la)]);
const boxOf = pts => [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
let boxCache = null;
/** Mercator boxes of squares with stored 50 cm data, from saved areas and the current pin. */
function storedBoxes() {
  if (boxCache) return boxCache;
  boxCache = []; boxCache.trees = [];
  for (const a of areas) for (const c of a.cells) if (c.s > 0) { boxCache.push(boxOf(ringToMerc(c.ring))); if (a.trees) boxCache.trees.push(boxCache[boxCache.length - 1]); }
  if (AR.data) for (const c of AR.data.cells) {
    if (c.units.some(u => u.stored)) boxCache.push(boxOf(ringToMerc(c.ring)));
    if (c.units.some(u => u.stored && isTreeUnit(u))) boxCache.trees.push(boxOf(ringToMerc(c.ring)));
  }
  return boxCache;
}
/** Boxes of squares with stored "with trees" data. */
const treeBoxes = () => storedBoxes().trees;
const invalidateBoxes = () => { boxCache = null; };

/* How many squares this device handles comfortably: each fully viewed square holds about 36 MB of
   elevation tiles (both surfaces at 50 cm) in the browser. Uses the memory the browser reports
   (Chrome, Edge, Android), else a cautious guess (Safari reports none), and the graphics limits. */
const BUDGET = (() => {
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const phone = matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) < 820;
  const mem = navigator.deviceMemory || (ios ? (phone ? 3 : 4) : phone ? 4 : 8);
  let tex = 4096;
  try { const g = document.createElement('canvas').getContext('webgl2'); if (g) tex = g.getParameter(g.MAX_TEXTURE_SIZE); else tex = 2048; } catch {}
  let n = mem * 1024 * (phone || ios ? 0.12 : 0.25) / 36;
  if (tex < 8192) n *= 0.75;
  const squares = Math.max(4, Math.round(n));
  return { squares, mem, reported: !!navigator.deviceMemory, phone: phone || ios };
})();

let areaT = 0;
function fetchArea(extra = null) {
  clearTimeout(areaT);
  AR.checking = true; AR.err = null; ui();
  areaT = setTimeout(async () => {
    const seq = ++AR.seq, src = (detail || lastDetail)?.id;
    if (!AR.pin) { AR.checking = false; return ui(); }
    // Just opened: the detailed source for the place is not known yet, so ask again shortly.
    if (!src) { if ((AR.waits = (AR.waits || 0) + 1) < 40) setTimeout(fetchArea, 500); else { AR.checking = false; AR.err = 'No detailed data source answered for this place.'; ui(); } return; }
    AR.waits = 0;
    try {
      const r = AR.mode === 'cells'
        ? await fetch(`/api/area?src=${src}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: AR.ids, ...(extra || {}) }) })
        : await fetch(`/api/area?src=${src}&lon=${AR.pin.lon.toFixed(6)}&lat=${AR.pin.lat.toFixed(6)}&rings=${AR.rings}`);
      const j = await r.json();
      if (seq !== AR.seq) return;
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      AR.data = { ...j, src };
      // Areas saved as a pin and rings become plain squares, so they grow, trim and edit like any other.
      if (AR.mode === 'rings') AR.mode = 'cells';
      AR.ids = j.ids;
      if (AR.autoLoad) { AR.autoLoad = false; setTimeout(loadArea, 0); }
      // Fetch the area's place names now, so they are ready when you look.
      const b = boxOf(j.cells.flatMap(c => ringToMerc(c.ring))); labelItems(b[0], b[1], b[2], b[3], 14);
    } catch (e) { if (seq === AR.seq) AR.err = e.message; }
    if (seq === AR.seq) { AR.checking = false; invalidateBoxes(); ui(); draw(); }
  }, extra ? 0 : 120);
}

function areaSummary() {
  const d = AR.data; if (!d) return null;
  const cells = d.cells.length, empty = d.cells.filter(c => !c.units.length).length;
  const sheets = d.cells.flatMap(c => c.units.filter(wantUnit)), todo = sheets.filter(u => !u.stored && !inFlight.has(unitKey(u)) && !areaQ.some(q => unitKey(q) === unitKey(u)));
  const busy = sheets.filter(u => !u.stored && (inFlight.has(unitKey(u)) || areaQ.some(q => unitKey(q) === unitKey(u)))).length;
  const withData = cells - empty;
  return { cells, empty, withData, sheets: sheets.length, todo, busy, stored: sheets.length - todo.length - busy, mb: Math.round(todo.length * d.mbPerSheet) };
}

/** A thin shape around a point or along a line, so one or two clicks choose the squares under them. */
function thinPoly(pts) {
  const e = 2;   // metres (Mercator), far smaller than a square
  if (pts.length === 1) { const [x, y] = pts[0]; return [[x - e, y - e], [x + e, y - e], [x, y + e]]; }
  const [[x0, y0], [x1, y1]] = pts, l = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / l * e, ny = (x1 - x0) / l * e;
  return [[x0, y0], [x1, y1], [x1 + nx, y1 + ny], [x0 + nx, y0 + ny]];
}
/** Step 2 from a shape (or one or two points), in Mercator: the squares it touches, then grow, trim or click squares. */
function areaFromShape(pts) {
  const poly = pts.length >= 3 ? pts : thinPoly(pts), ll = poly.map(([x, y]) => [+xToLon(x).toFixed(6), +yToLat(y).toFixed(6)]);
  // The pin goes to the middle of the shape (for its name, and in 3D).
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  AR.pin = { lon: xToLon(cx), lat: yToLat(cy) }; AR.mode = 'cells'; AR.ids = []; AR.data = null; AR.id = null; AR.name = ''; AR.rings = 0;
  AR.shape = pts.length >= 3 ? pts : null; AR.custom = false; AR.editing = true; AR.drawing = null;
  const pin = AR.pin; pinName().then(n => { if (AR.pin === pin && !AR.name) { AR.name = n; draw(); } });
  fetchArea({ poly: ll }); ui(); draw();
}
const placePin = (lon, lat) => areaFromShape([[lonToX(lon), latToY(lat)]]);
/** Grow (+1) or trim (−1) the chosen squares by one layer all round, diagonals included (so corners stay square).
 *  Trimming never empties the area: the last square standing is the one nearest the middle. */
function growSquares(k) {
  const have = new Set(AR.ids), out = new Set(), nb = id => { const [i, j] = id.split('_').map(Number), o = []; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (di || dj) o.push(`${i + di}_${j + dj}`); return o; };
  if (k > 0) { for (const id of have) { out.add(id); for (const n of nb(id)) out.add(n); } }
  else {
    for (const id of have) if (nb(id).every(n => have.has(n))) out.add(id);
    if (!out.size) {
      const c = [...have].map(id => id.split('_').map(Number)), mx = c.reduce((a, p) => a + p[0], 0) / c.length, my = c.reduce((a, p) => a + p[1], 0) / c.length;
      const best = c.sort((p, q) => Math.hypot(p[0] - mx, p[1] - my) - Math.hypot(q[0] - mx, q[1] - my))[0]; out.add(best.join('_'));
    }
  }
  AR.ids = [...out]; AR.mode = 'cells'; fetchArea();
}
async function pinName() {
  try { const n = placeName(await geoFetch(`${CFG.geocoder}/reverse?format=jsonv2&lat=${AR.pin.lat}&lon=${AR.pin.lon}&zoom=14&accept-language=${encodeURIComponent(navigator.language || 'en')}`)); if (n) return n; } catch {}
  return $('#title').textContent || 'Area';
}

async function loadArea() {
  const sm = areaSummary(); if (!sm || !AR.pin) return;
  const d = AR.data, id = AR.id || (AR.id = 'a' + Date.now().toString(36));
  AR.editing = false;
  if (!AR.name) { $('#areaLoad').disabled = true; lbl($('#areaLoad'), 'Naming the area…'); AR.name = await pinName(); }
  // Nearest the pin first.
  const units = [...d.cells].sort((x, y) => (x.di ** 2 + x.dj ** 2) - (y.di ** 2 + y.dj ** 2))
    .flatMap(c => c.units.filter(u => wantUnit(u) && !u.stored && !inFlight.has(unitKey(u))).map(u => ({ coll: u.coll, num: u.num, area: id, src: d.src, cell: c })));
  // 50 cm takes over: stop the 2 m quick look and clear it away.
  stop2m();
  areaQ = [...areaQ.filter(q => q.area !== id && !units.some(u => unitKey(u) === unitKey(q))), ...units];
  areaProg.set(id, { name: AR.name, done: 0, total: units.length, failed: 0 });
  const rec = { id, src: d.src, name: AR.name, custom: !!AR.custom, lon: AR.pin.lon, lat: AR.pin.lat, rings: AR.rings, ids: AR.mode === 'cells' ? d.ids : null, shape: AR.shape ? AR.shape.map(([x, y]) => [+xToLon(x).toFixed(6), +yToLat(y).toFixed(6)]) : null, cells: d.cells.map(c => ({ ring: c.ring, units: c.units.filter(wantUnit).map(u => ({ coll: u.coll, num: u.num })) })) };
  try { await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) }); } catch {}
  setTitle(AR.name); titleLock = { mx: V.mx, my: V.my, z: V.z };
  await refreshAreas();
  if (!units.length) AR.making = false;      // only the squares changed: nothing to wait for
  runFetches(); ui();
}

/** Turns a saved area's name into a text box: Enter or leaving the box saves, Escape cancels. */
function renameArea(a, li) {
  const go = li.querySelector('.go'), small = go.querySelector('small').outerHTML;
  const box = document.createElement('div'); box.className = 'ren';
  box.innerHTML = `<input type="text" maxlength="120" aria-label="New name for ${esc(a.name)}">${small}`;
  go.replaceWith(box);
  const inp = box.querySelector('input'); inp.value = a.name; inp.focus(); inp.select();
  let done = false;
  const finish = async save => {
    if (done) return; done = true;
    const name = inp.value.trim();
    box.classList.remove('ren');            // lets the list redraw again
    if (save && name && name !== a.name) {
      a.name = name;
      a.custom = true;
      if (AR.id === a.id) { AR.name = name; AR.custom = true; setTitle(name); titleLock = { mx: V.mx, my: V.my, z: V.z }; }
      const p = areaProg.get(a.id); if (p) p.name = name;
      await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rename: a.id, name }) }).catch(() => {});
    }
    ui();
  };
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
}

function areaSheetDone(u, ok) {
  const p = areaProg.get(u.area);
  if (p) { p.done++; if (!ok) { p.failed++; p.lastErr = (fetchErr || '').replace(/^Could not download sheet \d+: /, '').replace(/:\s*\{.*$/, '').slice(0, 90); } }
  if (ok) {
    // Mark the sheet stored wherever it is shown, and refresh the map tiles over its square.
    if (AR.data) for (const c of AR.data.cells) for (const x of c.units) if (unitKey(x) === unitKey(u)) x.stored = true;
    for (const a of areas) if (a.id === u.area && u.cell) { const c = a.cells.find(c => JSON.stringify(c.ring) === JSON.stringify(u.cell.ring)); if (c) c.s = Math.min(c.n, c.s + 1); a.stored = Math.min(a.total, a.stored + 1); }
    invalidateBoxes();
    if (u.cell) { const b = boxOf(ringToMerc(u.cell.ring)); markStale(b[0], b[1], b[2], b[3]); }
  }
  if (p && p.done >= p.total) {
    setTimeout(refreshAreas, 300); ui();
    // Everything is in: the natural next step is looking at it.
    if (!p.failed && AR.id === u.area) { AR.making = false; showTab('look'); if (!S.d3) $('#d3').click(); }
  }
}

async function refreshAreas() {
  try { const r = await fetch('/api/areas'); if (r.ok) { const j = await r.json(); areas = j.areas; landing = j.landing || null; } } catch {}
  invalidateBoxes(); $('#areaCount').textContent = areas.length || ''; ui(); draw(); findDistricts();
}

/* The district of each area, for grouping the list: Portugal's districts and autonomous regions by their ISO codes,
   from the place-name service; elsewhere its region or country. Worked out once per area and saved with it. */
const PT_DISTRICTS = { '01': 'Aveiro', '02': 'Beja', '03': 'Braga', '04': 'Bragança', '05': 'Castelo Branco', '06': 'Coimbra', '07': 'Évora', '08': 'Faro',
  '09': 'Guarda', '10': 'Leiria', '11': 'Lisboa', '12': 'Portalegre', '13': 'Porto', '14': 'Santarém', '15': 'Setúbal', '16': 'Viana do Castelo',
  '17': 'Vila Real', '18': 'Viseu', '20': 'Açores', '30': 'Madeira' };
function districtOf(addr = {}) {
  for (const [k, v] of Object.entries(addr)) { const m = /^ISO3166-2-lvl\d+$/.test(k) && /^PT-(\d\d)$/.exec(v); if (m && PT_DISTRICTS[m[1]]) return PT_DISTRICTS[m[1]]; }
  if (/madeira/i.test(addr.state || '')) return 'Madeira';
  if (/a[cç]ores|azores/i.test(addr.state || '')) return 'Açores';
  if (addr.country_code === 'pt' || addr.country === 'Portugal') return null;   // in Portugal but no district here (at sea, say)
  return addr.state || addr.region || addr.county || null;                       // elsewhere: the region
}
const COUNTRIES = /^(portugal|spain|españa|espanha)$/i;   // a district saved as a country by an earlier version is worked out again
let districtBusy = false;
async function findDistricts() {
  if (districtBusy) return; districtBusy = true;
  try {
    for (const a of areas.filter(a => !a.district || COUNTRIES.test(a.district))) {
      // The middle of the area first; if that finds no district (a bay, say), its squares, nearest to the middle first.
      const cells = a.cells, b = boxOf(cells.flatMap(c => ringToMerc(c.ring)).concat(cells.length ? [] : [[lonToX(a.lon), latToY(a.lat)]]));
      const mid = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      const tries = [mid, ...cells.map(c => { const r = ringToMerc(c.ring), q = boxOf(r); return [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2]; }).sort((p, q) => Math.hypot(p[0] - mid[0], p[1] - mid[1]) - Math.hypot(q[0] - mid[0], q[1] - mid[1]))].slice(0, 6);
      let name = null, busyNow = false;
      for (const [x, y] of tries) {
        let j; try { j = await geoFetch(`${CFG.geocoder}/reverse?format=jsonv2&lat=${yToLat(y).toFixed(5)}&lon=${xToLon(x).toFixed(5)}&zoom=10&accept-language=pt`); } catch { busyNow = true; break; }
        if ((name = districtOf(j && j.address))) break;
      }
      if (busyNow) break;   // the place-name service is busy: try another time
      if (!name) continue;
      a.district = name; ui();
      await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ district: a.id, name }) }).catch(() => {});
    }
  } finally { districtBusy = false; }
}
const byName = (x, y) => x.localeCompare(y, 'pt', { sensitivity: 'base', numeric: true });
/** The areas grouped by district (alphabetical), each group sorted by name; areas still being placed come last. */
function areaGroups() {
  const g = new Map();
  for (const a of areas) { const k = a.district && !COUNTRIES.test(a.district) ? a.district : ''; if (!g.has(k)) g.set(k, []); g.get(k).push(a); }
  return [...g.entries()].sort(([x], [y]) => (!x) - (!y) || byName(x, y)).map(([d, list]) => [d, list.sort((x, y) => byName(x.name, y.name))]);
}

/** Fits the map to a saved area and makes it the current pin, so it can be grown or reloaded. */
function openArea(a) {
  const b = boxOf(a.cells.flatMap(c => ringToMerc(c.ring)).concat([[lonToX(a.lon), latToY(a.lat)]]));
  V.mx = (b[0] + b[2]) / 2; V.my = (b[1] + b[3]) / 2;
  V.z = clamp(Math.log2(WORLD / (256 * Math.max((b[2] - b[0]) / W, (b[3] - b[1]) / H) * 1.25)), 3, 18);
  AR.pin = { lon: a.lon, lat: a.lat }; AR.rings = a.rings; AR.id = a.id; AR.name = a.name; AR.data = null;
  AR.mode = a.ids && a.ids.length ? 'cells' : 'rings'; AR.ids = a.ids || []; AR.editing = false; AR.custom = !!a.custom; AR.trees = !!a.trees; AR.making = false; AR.drawing = null;
  AR.shape = a.shape && a.shape.length >= 3 ? a.shape.map(([lo, la]) => [lonToX(lo), latToY(la)]) : null;
  setTitle(a.name); titleLock = { mx: V.mx, my: V.my, z: V.z };
  if (S.d3) { S.d3 = false; }
  fetchArea(); ui(); draw(); idle();
}

/** Point-in-polygon over a list of Mercator rings. */
function inPolys(polys, x, y) {
  for (const p of polys) {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i], [xj, yj] = p[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}
/** The area 3D should show: the pinned one, else a saved one under the middle of the screen. Squares with data only. */
function area3d() {
  if (AR.pin && AR.data) {
    const polys = AR.data.cells.filter(c => c.units.length).map(c => ringToMerc(c.ring));
    if (polys.length) return { polys, name: AR.name || $('#title').textContent, pin: AR.pin, trees: AR.data.cells.some(c => c.units.some(u => u.stored && isTreeUnit(u))) };
  }
  for (const a of areas) {
    const polys = a.cells.filter(c => c.n).map(c => ringToMerc(c.ring));
    if (polys.length && inPolys(polys, V.mx, V.my)) return { polys, name: a.name, custom: !!a.custom, pin: { lon: a.lon, lat: a.lat }, trees: !!a.trees };
  }
  return null;
}

/** The pin symbol with its point at x, y. */
function drawPinHead(ctx, x, y, color = '#1a73e8', k = 1.5) {
  // Lucide "map-pin", filled, its point (12, 22) on x, y. Blue for the area's pin, yellow for notes.
  ctx.save(); ctx.translate(x - 12 * k, y - 22 * k); ctx.scale(k, k);
  const body = new Path2D('M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0');
  ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 3 / k; ctx.fillStyle = color; ctx.fill(body); ctx.shadowColor = 'transparent'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke(body);
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(12, 10, 3, 0, 7); ctx.fill(); ctx.restore();
}

/** Draws saved areas and the current pin's squares on the 2D overlay. */
function drawAreas(ctx) {
  const poly = ring => { ctx.beginPath(); ringToMerc(ring).forEach(([mx, my], i) => { const [x, y] = toScr(mx, my); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); };
  ctx.save();
  // Fills only while squares are small on screen; zoomed in, just outlines, so the relief reads clearly.
  const cellPx = 1000 / (res() * Math.cos(yToLat(V.my) * D2R)), fillK = clamp((420 - cellPx) / 260, 0, 1);
  const fill = (rgb, a) => { if (a * fillK > 0.01) { ctx.fillStyle = `rgba(${rgb},${a * fillK})`; ctx.fill(); } };
  for (const a of S.grid ? areas : []) {
    if (a.id === AR.id && AR.pin) continue;
    for (const c of a.cells) {
      if (!c.n) continue;
      poly(c.ring); fill('138,180,248', c.s >= c.n ? 0.16 : 0.07);
      ctx.strokeStyle = 'rgba(138,180,248,0.55)'; ctx.lineWidth = 1; ctx.stroke();
    }
  }
  if (AR.pin && AR.data && S.grid) {
    const sm = areaSummary(), over = sm.withData > BUDGET.squares;
    for (const c of AR.data.cells) {
      poly(c.ring);
      const us = c.units.filter(wantUnit), n = us.length, st = us.filter(u => u.stored).length, busy = us.some(u => !u.stored && (inFlight.has(unitKey(u)) || areaQ.some(q => unitKey(q) === unitKey(u))));
      if (!c.units.length) { ctx.fillStyle = 'rgba(120,120,120,0.38)'; ctx.fill(); continue; }
      if (st === n) fill('138,180,248', 0.30);
      else if (busy) { ctx.fillStyle = us.some(u => inFlight.has(unitKey(u))) ? 'rgba(230,167,90,0.34)' : 'rgba(230,167,90,0.14)'; ctx.fill(); }
      else if (st) fill('138,180,248', 0.15);
      ctx.setLineDash(st === n ? [] : [6, 4]);
      ctx.strokeStyle = st === n ? (fillK ? MAPC : 'rgba(138,180,248,0.6)') : over ? '#e6a75a' : 'rgba(255,255,255,0.9)'; ctx.lineWidth = st === n && !fillK ? 1 : 1.6; ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  const taken = [];
  if (AR.pin && AR.shape && !AR.drawing && S.grid) {
    // The drawn outline over its squares.
    ctx.save(); ctx.setLineDash([8, 5]); ctx.lineWidth = 2; ctx.strokeStyle = MAPC; ctx.beginPath();
    AR.shape.forEach(([mx, my], i) => { const [x, y] = toScr(mx, my); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.stroke(); ctx.restore();
  }
  if (AR.drawing) {
    const d = AR.drawing, P = d.pts.map(p => toScr(p[0], p[1]));
    ctx.save(); ctx.lineWidth = 2.5; ctx.strokeStyle = MAPC; ctx.fillStyle = 'rgba(138,180,248,0.14)';
    if (P.length) {
      ctx.beginPath(); P.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (d.hover) { const h = toScr(d.hover[0], d.hover[1]); ctx.lineTo(h[0], h[1]); }
      if (P.length >= 3) { ctx.closePath(); ctx.fill(); }
      ctx.stroke();
      P.forEach(([x, y], i) => { ctx.beginPath(); ctx.arc(x, y, i === 0 && P.length >= 3 ? 7 : 4.5, 0, 7); ctx.fillStyle = i === 0 ? MAPC : '#fff'; ctx.fill(); ctx.strokeStyle = '#0c1a1c'; ctx.lineWidth = 1.5; ctx.stroke(); });
    }
    ctx.restore();
  }
  if (AR.pin && S.pin) { const [x, y] = toScr(lonToX(AR.pin.lon), latToY(AR.pin.lat)); drawPinHead(ctx, x, y); taken.push([x - 12, y - 32, x + 12, y + 2]); drawPinName(ctx, x, y, pinLabel(AR.name, AR.custom), taken); }
  ctx.restore();
  return taken;
}

const mbText = mb => (mb >= 1000 ? (mb / 1000).toFixed(1) + ' GB' : Math.max(1, Math.round(mb)) + ' MB');
let menuOpen = null, dropAsk = null, filesOpen = null, filesInfo = null, joinOpen = null, joinAsk = null, fieldOpen = null, FIELD = {};   // filesInfo: {id, sheets, folder, local, saving, saved, err}
/** The area's DGT sheets by name, and saving them as GeoTIFFs in a folder on this computer. */
/* ---------- Publish to the web: the area as a package for the field viewer (public/field), built square by square ---------- */
function fieldBlock(a) {
  const f = FIELD[a.id] || {}, n = a.cells.filter(c => c.n).length || a.cells.length;
  const style = $(`#modes [data-m="${S.mode}"]`)?.textContent || 'Hillshade';
  if (f.err) return `<div class="files"><p class="hint warn">${esc(f.err)}</p><button data-fieldgo="${esc(a.id)}">${ico('rotate-ccw', 18)}Try again</button></div>`;
  if (f.busy) return `<div class="files"><p class="hint">${esc(f.busy)}</p></div>`;
  if (f.url) return `<div class="files"><p class="hint ok">${ico('circle-check', 16)} Published. Open it on the iPad or phone:</p><p><code class="link">${esc(f.url)}</code></p>
    <button data-fieldcopy="${esc(a.id)}">${ico('copy', 18)}Copy the link</button><p class="hint">With the Mac and iPad or iPhone on the same Apple account, it pastes straight into Safari there. Tap the download button to keep it for offline use, and Share → Add to Home Screen for an app icon.</p></div>`;
  if (f.made) return `<div class="files"><p class="hint ok">${ico('circle-check', 16)} Package made: ${f.made.squares} squares, ${(f.made.bytes / 1e6).toFixed(0)} MB.</p>
    ${f.canPublish ? `<button data-fieldpub="${esc(a.id)}">${ico('arrow-right', 18)}Publish</button><p class="hint">Sends it to your Netlify site “${esc(f.site || 'lidar-field')}” (made the first time). Anyone with the link could open it; the link is hard to guess and the site lists nothing.</p>`
      : `<p class="hint">To publish it, the app needs a Netlify access token, once. Make one at <a href="https://app.netlify.com/user/applications#personal-access-tokens" target="_blank" rel="noopener">Netlify → User settings → Applications</a> (New access token), then paste it here. It is kept on this Mac only.</p>
        <div class="tokrow"><input type="password" id="nlTok" placeholder="Netlify access token" autocomplete="off"><button data-fieldtok="${esc(a.id)}">${ico('check', 18)}Save</button></div>`}
    <button data-fieldgo="${esc(a.id)}">${ico('rotate-ccw', 18)}Make it again</button></div>`;
  return `<div class="files"><p class="hint">A web page of this area to take into the field on an iPad or phone, also offline: the relief as you see it now (${esc(style)}${S.real ? ', real sun' : ''}) at 50 cm, a 3D model, heights, place names and geosites, your GPS position and measuring. About ${Math.round(n * 1.8)} MB.</p>
    <button data-fieldgo="${esc(a.id)}">${ico('download', 18)}Make the package</button></div>`;
}
/** Shades one square's 50 cm grid (w × w with a margin) in the current style and light; NaN stays transparent. */
function shadeSquare(z, w, other) {
  const p = plan(), mode = p.mode, d = new Uint8ClampedArray(w * w * 4);
  let field = null, lohi = null;
  if (HORIZON[mode]) field = horizonField(z, w, w, 0.5, clamp(Math.round(S.hr / 0.5), 3, 64), mode === 'svf' ? 'svf' : mode === 'rrim' ? 'rrim' : S.opn);
  else if (mode === 'lrm') field = lrmField(z, w, w, Math.max(1, Math.round(S.r / 0.5)));
  else if (mode === 'chm') field = z;
  if (mode === 'elev') lohi = range(z);
  shadeGrid(d, w, w, 0, w, z, mode, 0.5, other, field, lohi);
  return d;
}
async function makeField(a) {
  const st = FIELD[a.id] = { busy: 'Planning…' }; ui();
  const get = (u, o) => fetch(u, o).then(async r => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `error ${r.status}`); return r; });
  try {
    const plan0 = await (await get('/api/field', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: a.id }) })).json();
    if (!plan0.squares.length) throw new Error('This area has no stored sheets yet: load it first.');
    const p = plan(), wantTrees = p.main === 'dsm' || p.other === 'dsm' || S.mode === 'chm';
    const m = clamp(Math.max(2, HORIZON[p.mode] ? Math.round(S.hr / 0.5) : 0, p.mode === 'lrm' ? Math.round(S.r / 0.5) : 0), 2, 64), w = 2000 + 2 * m;
    const cv = document.createElement('canvas'); cv.width = cv.height = 2000; const cx = cv.getContext('2d');
    const tmp = document.createElement('canvas'); tmp.width = tmp.height = w; const tx = tmp.getContext('2d');
    let i = 0;
    for (const q of plan0.squares) {
      st.busy = `Drawing the relief: square ${++i} of ${plan0.squares.length}…`; ui();
      const grid = async surf => new Float32Array(await (await get(`/api/field?id=${encodeURIComponent(a.id)}&sq=${q.sq}&surf=${surf}&m=${m}`)).arrayBuffer());
      const trees = wantTrees && q.trees;
      const mainZ = await grid(trees && (p.main === 'dsm' || S.mode === 'chm') ? 'MDS' : 'MDT');
      const other = trees && S.mode === 'chm' ? await grid('MDT') : null;
      const d = shadeSquare(mainZ, w, other);
      tx.putImageData(new ImageData(d, w, w), 0, 0);
      cx.fillStyle = S.bg; cx.fillRect(0, 0, 2000, 2000); cx.drawImage(tmp, m, m, 2000, 2000, 0, 0, 2000, 2000);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.86));
      await get(`/api/field?id=${encodeURIComponent(a.id)}&sq=${q.sq}`, { method: 'PUT', body: blob });
      await new Promise(r => setTimeout(r, 0));
    }
    st.busy = 'Adding heights, names and geosites…'; ui();
    // Names and geosites over the area, with lon/lat (the server turns them into PT-TM06).
    const b = boxOf(a.cells.flatMap(c => ringToMerc(c.ring))), lat = yToLat((b[1] + b[3]) / 2), pxm = z => 256 * 2 ** z / (40075016.7 * Math.cos(lat * D2R));
    const n2 = 2 ** LBL_Z, tw = WORLD / n2, labels = [];
    for (let tyy = Math.floor((HALF - b[3]) / tw); tyy <= Math.floor((HALF - b[1]) / tw); tyy++) for (let txx = Math.floor((b[0] + HALF) / tw); txx <= Math.floor((b[2] + HALF) / tw); txx++) {
      try { const j = await (await fetch(`/api/labels?x=${txx}&y=${tyy}`)).json(); for (const it of j.items || []) if (PLACE_RANK[it.kind]) labels.push({ t: it.kind === 'peak' && it.ele ? `${it.name} ${Math.round(it.ele)} m` : it.name, kind: it.kind, lon: it.lon, lat: it.lat, r: PLACE_RANK[it.kind][0], min: +pxm(PLACE_RANK[it.kind][1]).toFixed(4) }); } catch {}
    }
    const inB = (lo, la) => { const x = lonToX(lo), y = latToY(la); return x >= b[0] - 500 && x <= b[2] + 500 && y >= b[1] - 500 && y <= b[3] + 500; };
    const geosites = GEO.items.filter(g => inB(g.lon, g.lat)).map(g => ({ t: g.name, kind: g.kind, rel: g.rel, where: [g.muni, g.island].filter(Boolean).join(', '), link: g.link, lon: g.lon, lat: g.lat, area: g.area }));
    const r = await (await get('/api/field', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ finish: a.id, meta: { style: $(`#modes [data-m="${S.mode}"]`)?.textContent || 'Hillshade', real: S.real ? { doy: S.doy, tm: S.tm } : null, labels: labels.filter(l => inB(l.lon, l.lat)), geosites } }) })).json();
    const s2 = await (await fetch('/api/field?status=1')).json();
    FIELD[a.id] = { made: r, slug: r.slug, canPublish: s2.publish, site: s2.site };
  } catch (e) { FIELD[a.id] = { err: `Could not make the package: ${e.message}` }; }
  ui();
}
async function publishField(a) {
  const f = FIELD[a.id]; f.busy = 'Publishing (only new or changed files are sent)…'; ui();
  const r = await fetch('/api/field', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publish: true }) }).then(r => r.json()).catch(e => ({ error: e.message }));
  f.busy = null;
  if (r.error) f.err = r.error; else f.url = `${r.url}/#${f.slug}`;
  ui();
}

function filesBlock(a) {
  const f = filesInfo && filesInfo.id === a.id ? filesInfo : null;
  if (!f || !f.sheets) return `<div class="files"><p class="hint">Listing the sheets…</p></div>`;
  const names = f.sheets.map(x => `<li><code>${esc(x.name)}</code> <small>${x.surface === 'MDS' ? 'with trees' : 'bare earth'}${x.stored ? '' : ' · not downloaded'}</small></li>`).join('');
  const act = !f.local ? '<p class="hint">Saving files works when the app runs on your own computer.</p>'
    : f.saved ? `<p class="hint ok">${ico('circle-check', 16)} Saved ${f.saved} file${f.saved === 1 ? '' : 's'} to <code>${esc(f.folder)}</code></p><button data-reveal="${esc(a.id)}">${ico('folder-open', 18)}Show the folder</button>`
    : `<button data-save="${esc(a.id)}" ${f.saving ? 'disabled' : ''}>${ico('download', 18)}${f.saving ? 'Saving…' : 'Save GeoTIFFs to this computer'}</button><p class="hint">Into <code>${esc(f.folder || '')}</code>, named as DGT names them, with a README.</p>`;
  return `<div class="files"><ul>${names}</ul><button data-copy="${esc(a.id)}">${ico('copy', 18)}Copy the names</button>${act}${f.err ? `<p class="hint warn">${esc(f.err)}</p>` : ''}</div>`;
}      // saved area whose ⋯ menu is open; area asked to confirm "Remove trees"
function areaUi() {
  const src = detail || lastDetail, can = !!(src && src.ready && src.surfaces && src.areas);
  const off = !AR.pin && !AR.making && (!detail || !detail.ready || !detail.areas);
  $('#areaOff').hidden = !off;
  $('#areaOff').textContent = !detail ? 'There is no detailed survey here that this app can download yet (mainland Portugal and Madeira for now). The map shows the coarse global terrain.'
    : !detail.ready ? (detail.message || 'The detailed data is not available right now.')
    : !detail.areas ? `${detail.name} is shown directly, at ${detail.resolution}: nothing to download here. 50 cm areas exist only where the DGT LiDAR covers (mainland Portugal).` : '';
  cvOver.classList.toggle('draw', !!AR.drawing); cvOver.classList.toggle('edit', AR.editing);
  $('#drawing').hidden = !AR.drawing;
  if (AR.drawing) { const n = AR.drawing.pts.length; $('#drawTxt').textContent = n < 3 ? `Click points around the area (${n} so far)` : `${n} points · click the first point, double-click or press Enter to finish`; $('#drawDone').disabled = n < 3; $('#drawUndo').disabled = !n; }

  // New area / Change squares: three steps, only the current one shown.
  const prog = AR.id && areaProg.get(AR.id), loadingThis = !!(prog && prog.done < prog.total);
  const failedDone = !!(prog && prog.done >= prog.total && prog.failed && !prog.skipped);   // finished, some sheets failed: retry or go on
  const step = !AR.pin ? 1 : loadingThis || failedDone ? 3 : 2;
  $('#newSec').hidden = !AR.making; $('#newBtn').hidden = AR.making; $('#newBtn').disabled = !can;
  const savedOne = AR.id && areas.find(a => a.id === AR.id);
  $('#newTitle').textContent = AR.title || 'New area';
  ['st1', 'st2', 'st3'].forEach((id, i) => { const el = $('#' + id); el.className = i + 1 < step ? 'done' : i + 1 === step ? 'now' : ''; el.toggleAttribute('aria-current', i + 1 === step); });
  $('#step1').hidden = step !== 1; $('#step2').hidden = step !== 2; $('#step3').hidden = step !== 3;
  $('#drawBtn').setAttribute('aria-pressed', !!AR.drawing); lbl($('#drawBtn'), AR.drawing ? 'Drawing… (cancel)' : 'Draw a shape'); $('#drawBtn').disabled = !can;
  // Step 1 shows what is happening now: drawing (where New area starts), placing the pin, or the choice between them.
  $('#drawNow').hidden = !AR.drawing; $('#howChoose').hidden = !!AR.drawing;
  if (AR.drawing) { const n = AR.drawing.pts.length; $('#s1Finish').disabled = !n; lbl($('#s1Finish'), n === 1 ? 'Use this square' : 'Finish'); $('#s1Undo').disabled = !n; }
  $('#treesOn').checked = AR.trees;
  if (step === 2) {
    const sm = areaSummary(), n = sm ? sm.cells : AR.ids.length;
    $('#ringLess').disabled = AR.checking || n <= 1; $('#ringMore').disabled = AR.checking || n >= (AR.data?.maxCells ?? 400);
    $('#ringTxt').textContent = sm ? `${n} square${n === 1 ? '' : 's'}` : 'Checking…';
    $('#ringSub').textContent = AR.shape ? 'from your shape' : n === 1 ? '1 × 1 km' : 'chosen squares';
    let cost = '', canLoad = false;
    if (AR.err) cost = `<span class="warn">${esc(AR.err)}</span>`;
    else if (!sm) cost = 'Checking what DGT has here…';
    else {
      const parts = [];
      if (!sm.withData) parts.push('DGT has no 50 cm LiDAR in these squares.');
      else if (!sm.todo.length && !sm.busy) parts.push('Everything here is already stored.');
      else {
        if (sm.todo.length) parts.push(`<b>${sm.todo.length} sheet${sm.todo.length > 1 ? 's' : ''} to download</b>, ${AR.trees ? 'bare earth and with trees' : 'bare earth only'} (${AR.data.measured ? '' : '≈ '}${mbText(sm.mb)})`);
        if (sm.busy) parts.push(`${sm.busy} downloading or waiting`);
        if (sm.stored) parts.push(`${sm.stored} already stored`);
        canLoad = sm.todo.length > 0;
      }
      if (sm.empty && sm.withData) parts.push(`${sm.empty} square${sm.empty > 1 ? 's' : ''} without data (grey)`);
      cost = parts.join(' · ');
      if (sm.withData > BUDGET.squares) cost += `<br><span class="warn">Bigger than this device handles comfortably (about ${BUDGET.squares} squares). It will still load, but zoomed-out and 3D views may be slow.</span>`;
    }
    if (AR.checking && sm) cost = 'Checking… · ' + cost;
    $('#areaCost').innerHTML = cost;
    // A saved area that changed only in name or nothing at all still gets saved (its squares may have changed).
    const changed = savedOne && sm && (sm.cells !== savedOne.cells.length);
    $('#areaLoad').disabled = !(canLoad || changed) || AR.checking;
    lbl($('#areaLoad'), canLoad ? (sm.stored ? 'Load the rest' : 'Load this area') : changed ? 'Save the squares' : sm && sm.withData ? 'Already loaded' : 'Load this area');
  }
  $('#failBox').hidden = !failedDone; $('#areaDl').hidden = failedDone; $('#dlHint').hidden = failedDone;
  if (failedDone) $('#failTxt').innerHTML = `<b>${prog.failed} of ${prog.total} sheet${prog.total === 1 ? '' : 's'} could not be downloaded.</b> DGT lists them, but its file server did not hand them over${prog.lastErr ? ` (${esc(prog.lastErr)})` : ''}. Usually those files are missing on DGT’s side; sometimes it passes. The rest of the area is ready.`;
  if (step === 3 && !failedDone) { $('#areaDlText').textContent = `Downloading ${prog.done + 1} of ${prog.total} sheets${prog.failed ? ` · ${prog.failed} failed` : ''}. About ${Math.round(5 + (AR.data?.mbPerSheet || 10) / 2)} s each.`; $('#areaDlBar').style.width = (prog.done / prog.total * 100) + '%'; }

  // Saved areas
  $('#pinShow').checked = S.pin; $('#grid').checked = S.grid;
  $('#noAreas').hidden = !!areas.length || AR.making; $('#landHint').hidden = !areas.length;
  if (!$('#areaList .ren') && !$('#areaList .confirm')) $('#areaList').innerHTML = areaGroups().map(([dist, list]) =>
    `<li class="grp" role="presentation">${dist ? esc(dist) : 'Finding the district…'}</li>` + list.map(a => {
    const p = areaProg.get(a.id), squares = a.cells.filter(c => c.n).length, home = a.id === landing, open = menuOpen === a.id;
    const st = p && p.done < p.total ? `downloading ${p.done} of ${p.total}` : a.stored >= a.total ? 'stored' : `${a.stored} of ${a.total} sheets stored`;
    const mb = Math.round(a.ownTrees * ((AR.data && AR.data.mbPerSheet) || 10));
    const menu = !open ? '' : `<div class="menu">
      <button data-ren="${esc(a.id)}">${ico('pencil', 18)}Rename</button>
      <button data-edit="${esc(a.id)}">${ico('grid-2x2', 18)}Change squares</button>
      ${a.treesPart ? `<button data-trees="${esc(a.id)}">${ico('trees', 18)}Add trees to the rest</button>` : ''}
      ${a.trees ? `<button data-drop="${esc(a.id)}"${dropAsk === a.id ? ' class="danger"' : ''}>${ico('trees', 18)}${dropAsk === a.id ? `Tap again: remove trees${a.ownTrees ? ` (frees ≈ ${mbText(mb)})` : ''}` : 'Remove trees'}</button>` : `<button data-trees="${esc(a.id)}">${ico('trees', 18)}Add trees</button>`}
      <button data-field="${esc(a.id)}" aria-expanded="${fieldOpen === a.id}">${ico('tablet', 18)}Publish to the web…</button>
      ${fieldOpen === a.id ? fieldBlock(a) : ''}
      ${areas.some(b => b.id !== a.id && b.src === a.src) ? `<button data-join="${esc(a.id)}" aria-expanded="${joinOpen === a.id}">${ico('layers', 18)}Join with another area…</button>` : ''}
      ${joinOpen === a.id ? joinBlock(a) : ''}
      <button data-files="${esc(a.id)}" aria-expanded="${filesOpen === a.id}">${ico('file-down', 18)}Files (GeoTIFF)</button>
      ${filesOpen === a.id ? filesBlock(a) : ''}
      <button data-del="${esc(a.id)}" class="danger">${ico('trash-2', 18)}Delete…</button></div>`;
    return `<li${open ? ' class="open"' : ''}><button class="go" data-go="${esc(a.id)}"><b>${esc(a.name)}</b><small>${home ? 'opens here · ' : ''}${squares} square${squares === 1 ? '' : 's'} · ${a.trees ? 'with trees' : 'bare earth'} · ${st}</small></button><button class="sm star" data-home="${esc(a.id)}" aria-pressed="${home}" aria-label="${home ? 'Stop opening the app on' : 'Open the app on'} ${esc(a.name)}" title="${home ? 'The app opens here. Click to undo.' : 'Open the app here'}">${ico('star', 20, home ? 'fill' : '')}</button><button class="sm more" data-menu="${esc(a.id)}" aria-expanded="${open}" aria-label="More for ${esc(a.name)}">${ico('ellipsis-vertical', 20)}</button>${menu}</li>`;
  }).join('')).join('');
  $('#budgetHint').textContent = `This device: about ${BUDGET.squares} squares comfortably${BUDGET.reported ? '' : BUDGET.phone ? ' (a cautious guess: this browser does not report its memory)' : ' (estimated: this browser does not report its memory)'}.`;
}

/** The areas another can be joined with: overlapping ones first, then neighbours, then the nearest. */
function joinCandidates(a) {
  const keys = new Set(a.cells.filter(c => c.n).map(c => JSON.stringify(c.ring)));
  const corners = new Set(a.cells.filter(c => c.n).flatMap(c => c.ring.map(p => p.join())));
  const ctr = x => { const b = boxOf(x.cells.filter(c => c.n).flatMap(c => ringToMerc(c.ring))); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
  const [ax, ay] = ctr(a);
  return areas.filter(b => b.id !== a.id && b.src === a.src).map(b => {
    const shared = b.cells.filter(c => c.n && keys.has(JSON.stringify(c.ring))).length;
    const touch = !shared && b.cells.some(c => c.n && c.ring.some(p => corners.has(p.join())));
    const [bx, by] = ctr(b), km = Math.hypot(bx - ax, by - ay) / (WORLD / 40075.017) * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * ay / WORLD))));
    return { b, shared, touch, km, rank: shared ? 0 : touch ? 1 : 2 };
  }).sort((x, y) => x.rank - y.rank || x.km - y.km);
}
function joinBlock(a) {
  const list = joinCandidates(a);
  return `<div class="join"><p class="hint">Join into “${esc(a.name)}” (it keeps its name). The other area leaves the list; nothing is downloaded or deleted.</p>` +
    list.map(({ b, shared, touch, km }) => {
      const how = shared ? `overlaps: ${shared} shared square${shared > 1 ? 's' : ''}` : touch ? 'next to it' : `${km < 10 ? km.toFixed(1) : Math.round(km)} km away`;
      return `<button data-joinwith="${esc(a.id)}" data-other="${esc(b.id)}"${joinAsk === b.id ? ' class="ask"' : ''}>${ico(joinAsk === b.id ? 'check' : 'arrow-right', 18)}<span><b>${joinAsk === b.id ? `Tap again: join “${esc(b.name)}”` : esc(b.name)}</b><small>${how}</small></span></button>`;
    }).join('') + '</div>';
}

/** The saved area under the middle of the view (or the one open), for "Add trees" on the Look tab. */
function areaHere() {
  if (AR.id) { const a = areas.find(x => x.id === AR.id); if (a) return a; }
  return areas.find(a => inPolys(a.cells.filter(c => c.n).map(c => ringToMerc(c.ring)), V.mx, V.my)) || null;
}
/** Downloads the "with trees" sheets of a saved area. */
function addTrees(a) {
  if (S.d3) { S.d3 = false; }
  openArea(a); AR.trees = true; AR.making = true; AR.title = `Add trees to “${a.name}”`; AR.autoLoad = true; ui();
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
function setTitle(t) { $('#title').textContent = t; document.title = `${t} · LiDAR map`; }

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
  out.sort((a, b) => a.d - b.d);
  // Official geosites are searchable everywhere (the whole list is in memory once loaded).
  const geo = [];
  for (const g of GEO.items) {
    const n = fold(g.name); if (!n.includes(f)) continue;
    geo.push({ name: g.name, kind: g.kind, detail: [g.muni || g.island, GEO_SRC[g.src]?.split(' ')[0]].filter(Boolean).join(' · '), lat: g.lat, lon: g.lon, bbox: null, region: '', geo: g, d: n.startsWith(f) ? 0 : 1 });
  }
  geo.sort((a, b) => a.d - b.d);
  return [...geo.slice(0, 4), ...out.filter(o => !geo.some(g => fold(g.name) === fold(o.name)))].slice(0, 6);
}
/** Results for typed or pasted coordinates (any common format), or null when the text is not coordinates. */
function coordResults(q) {
  const c = parseCoords(q); if (!c) return null;
  const out = [{ name: fmtCoords(c), kind: 'coordinates', detail: c.label, lat: c.lat, lon: c.lon, coord: true }];
  out.push({ name: 'Drop a 50 cm pin here', kind: '', detail: 'shows its 1 km square; nothing downloads until you press Load', lat: c.lat, lon: c.lon, coord: true, pin: true });
  if (couldSwap(q, c)) out.push({ name: fmtCoords({ lat: c.lon, lon: c.lat }), kind: 'coordinates', detail: 'read the other way round (longitude first)', lat: c.lon, lon: c.lat, coord: true });
  return out;
}
async function runSearch(q, full) {
  const coords = coordResults(q);
  if (coords) { ++searchSeq; showPlaces(coords); if (full) { goTo(coords[0]); $('#results').hidden = true; } return; }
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
  showTab('area');
  // A new place starts clean: no pin and no squares until you drop one.
  if (AR.pin) { AR.pin = null; AR.data = null; AR.id = null; AR.name = ''; AR.seq++; invalidateBoxes(); }
  if (r.coord) {
    // Coordinates: zoom close, mark the spot, and let the title follow the place name there.
    V.z = Math.max(V.z, 16); marker = { mx: V.mx, my: V.my }; titleLock = null;
    if (S.d3) { S.d3 = false; ui(); }
    if (r.pin) placePin(r.lon, r.lat);
    draw(); idle(); return;
  }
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
let noteT = 0;
function alertNote(t) { noteMsg = t; ui(); clearTimeout(noteT); noteT = setTimeout(() => { noteMsg = ''; ui(); }, 9000); }
const HINTS = {
  hs: 'One raking light. Turn the light direction to catch walls lying at different angles.',
  multi: 'Four lights averaged, so no feature hides in a shadow. A good first look.',
  slope: 'Dark means steep. Banks, terraces and wall lines show as thin dark strokes.',
  lrm: 'Ground minus its smoothed self: red sits higher than its surroundings, blue lower. The best view for low walls and ditches.',
  elev: 'Height colours with shading, from valley floor to hilltop.',
  chm: 'Height of trees and buildings above the bare ground, from light to dark green.',
  svf: 'How much sky each spot sees. Ditches, sunken paths and wall foundations go dark; nothing hides because of light direction. Best on bare earth.',
  open: 'Looks all round each spot, below the horizon too. Positive sharpens raised banks, walls and mounds; negative sharpens ditches, pits and quarry cuts.',
  rrim: 'Red Relief Image Map: ridges light, hollows dark, and the steeper the redder. Reads well on flat plateau and steep gorge at once.',
};
/** The line under the search box: where you are and what you can do now. Buttons in it act directly. */
function nextUi() {
  const tab = document.querySelector('.tabs [aria-selected=true]')?.dataset.tab;
  const act = (k, t) => `<button class="act" data-act="${k}">${t}</button>`;
  const loadingArea = [...areaProg.values()].find(p => p.done < p.total);
  let t, cls = '';
  if (noteMsg) { t = esc(noteMsg); cls = 'warn'; }
  else if (AR.drawing) t = 'Drawing: click points around the area, then <b>Finish</b> (or click the first point).';
  else if (AR.making && !AR.pin) t = 'New area, step 1: draw a shape (or click once for one square).';
  else if (AR.making && AR.id && (p => p && p.done >= p.total && p.failed && !p.skipped)(areaProg.get(AR.id))) { const p = areaProg.get(AR.id); t = `Loading finished, but ${p.failed} sheet${p.failed === 1 ? '' : 's'} failed. Try them again, or continue without them.`; cls = 'warn'; }
  else if (AR.making && AR.pin && !(AR.id && areaProg.get(AR.id)?.done < areaProg.get(AR.id)?.total)) {
    const sm = areaSummary(), btn = $('#areaLoad');
    t = !sm ? 'Step 2: checking what DGT has here…'
      : btn.disabled && sm.withData && !sm.busy ? `Step 2: these ${sm.cells} square${sm.cells === 1 ? ' is' : 's are'} already loaded. Add squares (+, or click squares${AR.trees ? '' : ', or Include trees'}) to load more, or <b>Cancel</b>.`
      : btn.disabled && !sm.withData ? 'Step 2: DGT has no 50 cm data in these squares. Move the pin or choose other squares.'
      : `Step 2: ${sm.cells} square${sm.cells === 1 ? '' : 's'}${sm.todo.length ? `, about ${mbText(sm.mb)} to download` : ''}. Adjust, then press <b>${esc(btn.textContent.trim())}</b>.`;
  }
  else if (loadingArea) t = `Loading “${esc(loadingArea.name)}”: ${loadingArea.done} of ${loadingArea.total} sheets done. You can keep looking around.`;
  else if (viewTotal) t = `Loading 2 m terrain: ${viewDone} of ${viewTotal} sheets.`;
  else if (S.d3) t = G3.ortho() ? `Top view, north up. ${act('ortho', 'Back to 3D')}` : `3D: drag to orbit, right-drag to pan, scroll to zoom. ${tab !== 'look' ? act('look', 'Open the Scene tab') : act('ortho', 'Top view (2D)')}`;
  else if (!detail) t = 'No detailed survey here: only coarse global terrain (about 30 m).';
  else if (!detail.ready) { t = esc(detail.message || 'The detailed data is not available right now.'); cls = 'warn'; }
  else if (!detail.areas) t = `${esc(detail.name)} shows directly here, at ${esc(detail.resolution)}. ${act('3d', 'See the 3D model')}`;
  else if (areaInView() && detailUsable()) { const a = areaHere(); t = `${a ? `“${esc(a.name)}” is ready.` : 'Detailed terrain in view.'} ${act('3d', 'See the 3D model')}`; }
  else if (areaInView()) t = `Zoom in to see your area at 50 cm.`;
  else if (S.q2 && detailUsable()) t = `Scouting at 2 m. ${act('new', 'New area')} to get 50 cm here.`;
  else t = `No detailed data on screen. ${act('new', 'New area')} for 50 cm, ${areas.length ? 'open one of your areas, ' : ''}or ${act('scout', 'scout at 2 m')}.`;
  $('#next').innerHTML = t; $('#next').className = 'next ' + cls;
}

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
  else if (detailUsable() && !detail.surfaces.includes('dsm')) why = `${esc(detail.name)} has bare earth only, so <b>With trees</b>, <b>Swipe</b> and <b>Canopy height</b> are off here.`;
  else if (detailUsable() && detail.areas && (areaInView() || (S.d3 && G3.region()?.polys))) why = areaHere() ? `“${esc(areaHere().name)}” was loaded as bare earth only. Add its trees for <b>With trees</b>, <b>Swipe</b> and <b>Canopy height</b>.` : 'This area was loaded as bare earth only.';
  else if (detailUsable() && detail.areas && S.q2) why = 'Scouting at 2 m is bare earth only. Load an area with trees for <b>With trees</b>, <b>Swipe</b> and <b>Canopy height</b>.';
  else if (detail && detail.needsPrepare && !S.q2 && !areaInView()) why = 'Outside your 50 cm areas, with 2 m terrain off, only coarse global terrain (about 30 m) shows. It can’t separate trees from bare ground, so <b>With trees</b>, <b>Swipe</b> and <b>Canopy height</b> are off.';
  else if (detail && V.z < detail.minZoom - 0.5) why = `Zoom in closer to load ${esc(detail.name)}.`;
  else why = 'Only coarse global terrain (about 30 m) here. It can’t separate trees from bare ground, so <b>With trees</b>, <b>Swipe</b> and <b>Canopy height</b> are off.';
  $('#surfHint').innerHTML = why;
  const ah = !both && detailUsable() && detail.areas && detail.surfaces.includes('dsm') && areaHere();
  $('#addTrees').hidden = !(ah && !ah.trees && (areaInView() || S.d3)); if (ah) lbl($('#addTrees'), `Add trees to “${ah.name}”`);
  const r3 = S.d3 && G3.region();
  $('#d3Hint').textContent = `${r3 && r3.polys ? `The scene is the area “${r3.name}”.` : 'The scene is what was on screen. Open one of your areas to see just that area.'} ${G3.ortho() ? 'Top view: drag to move, scroll or pinch to zoom; the 3D button on the map (or T) returns to 3D.' : 'Drag to orbit, right-drag or Shift-drag to pan, scroll or pinch to zoom. The N arrow faces north; the 2D button gives a top view.'}`;
  $('#d2').setAttribute('aria-pressed', !S.d3); $('#d3').setAttribute('aria-pressed', S.d3); $('#d3Hint').hidden = !S.d3;
  $('#topView').hidden = !S.d3; $('#topView').setAttribute('aria-pressed', S.d3 && G3.ortho()); $('#topView').textContent = S.d3 && G3.ortho() ? '3D' : '2D';
  $('#topView').title = S.d3 && G3.ortho() ? 'Back to the 3D view (T)' : 'Top view: straight down, north up, no perspective (T)';
  $('#tc').value = S.tc; $('#bgc').value = S.bg; $('#stage').style.background = S.bg;
  const c3 = can3D(); $('#tab-look').disabled = !c3; $('#tab-look').title = c3 ? 'Look at the terrain in 3D' : 'Load an area first: 3D shows your detailed areas';
  if (MORE.includes(p.mode)) moreOpen = true;
  $('#modesMore').hidden = !moreOpen; $('#moreStyles').setAttribute('aria-expanded', moreOpen); lbl($('#moreStyles'), moreOpen ? 'Fewer styles' : 'More styles');
  $('#moreStyles').hidden = MORE.includes(p.mode);
  $('#dimLbl').textContent = S.d3 ? '(3D model)' : '(flat map)';
  $('#tcHint').textContent = ['elev', 'lrm', 'rrim'].includes(p.mode) ? 'not used by this style (it has its own colours)' : p.mode === 'chm' ? 'ground without trees' : 'lit ground';
  document.querySelectorAll('[data-base]').forEach(b => b.setAttribute('aria-pressed', b.dataset.base === S.base));
  document.querySelectorAll('#modes button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === p.mode || (b.dataset.m === 'chm' && S.mode === 'chm' && p.mode === 'chm')));
  $('#modeHint').textContent = HINTS[p.mode];
  document.querySelectorAll('[data-for]').forEach(el => el.classList.toggle('off', !el.dataset.for.split(' ').includes(p.mode)));
  const dir = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(S.az / 45) % 8];
  {
    // Sun: the date and time always show; moving them gives the real sun, dragging the diagram a free light.
    const d = realDay(); $('#tm').min = d.rise; $('#tm').max = d.set; $('#doy').value = S.doy; $('#tm').value = clamp(S.tm, d.rise, d.set);
    $('#doyO').textContent = fmtDoy(S.doy); $('#tmO').textContent = S.real ? fmtTm(S.tm) : fmtTm(clamp(S.tm, d.rise, d.set));
    document.querySelectorAll('#lightSec .ticked').forEach(el => el.classList.toggle('idle', !S.real));
    ticksUi(d);
    $('#lightHint').textContent = S.real
      ? `Real sun on ${fmtDoy(S.doy)} at ${fmtTm(S.tm)}: from the ${dir}, ${S.alt}° high, in the colours of that hour. Up from ${fmtTm(d.rise)} to ${fmtTm(d.set)}.`
      : `Free light from the ${dir} (${S.az}°), ${S.alt}° high${isReal(S.az, S.alt) ? '' : '. The real sun never stands there (the sun is drawn hollow)'}. Move the date or time for the real sun.`;
    $('#realBack').hidden = S.real; $('#lightReset').disabled = !S.real && S.az === LOOK.az && S.alt === LOOK.alt;
  }
  sunUi();
  $('#opPos').setAttribute('aria-pressed', S.opn === 'pos'); $('#opNeg').setAttribute('aria-pressed', S.opn === 'neg'); $('#hrO').textContent = S.hr + ' m'; $('#depO').textContent = S.dep ? S.dep + '%' : 'off';
  $('#azO').textContent = S.az + '°'; $('#altO').textContent = S.alt + '°'; $('#exO').textContent = S.ex + '×'; $('#rO').textContent = S.r + ' m'; $('#rgO').textContent = '±' + S.rg + ' m';
  $('#opO').textContent = Math.round(S.op * 100) + '%'; $('#op').value = S.op;
  // Data panel
  const src = [];
  if (detailUsable()) src.push(`<p><b>${esc(detail.name)}</b></p><p class="muted">${esc(detail.resolution)} · ${detail.surfaces.includes('dsm') ? 'bare earth and with trees' : 'bare earth only'} · ${esc(detail.licence)}</p>`);
  if (detailUsable()) { const r = res(), x0 = V.mx - W / 2 * r, y1 = V.my + H / 2 * r; if (detailMaxZoom(x0, V.my - H / 2 * r, V.mx + W / 2 * r, y1) > COARSE_MAX) src.push(`<p class="muted">A loaded 50 cm area is in view.</p>`); }
  else if (detail) src.push(`<p><b>${esc(detail.name)}</b> covers this area.</p><p class="${detail.ready ? 'muted' : 'warn'}">${detail.ready ? (S.q2 ? 'Zoom in closer to see the 2 m terrain.' : '2 m terrain is off (Scouting, above). 50 cm shows inside the areas you load.') : esc(detail.message || '')}</p>`);
  src.push(`<p${detailUsable() ? ' class="muted"' : ''}>${detailUsable() ? 'Outside its coverage: ' : ''}<b>${esc(CFG.global.name)}</b>, ${esc(CFG.global.resolution)}.</p>`);
  if (fetchErr) src.push(`<p class="warn">${esc(fetchErr)}</p>`);
  $('#source').innerHTML = src.join('');
  const dl = $('#dl'); dl.hidden = !viewTotal;
  if (viewTotal) { $('#dlText').textContent = `Loading the 2 m terrain: ${viewDone} of ${viewTotal} sheets. Stored after this, so you can move around meanwhile.`; $('#dlBar').style.width = (viewDone / viewTotal * 100) + '%'; }
  areaUi(); q2Ui(); nextUi();
  const surfName = p.mode === 'chm' ? 'Canopy height' : p.right ? 'Swipe: bare earth | with trees' : p.main === 'g' ? 'Global terrain ≈30 m' : p.main === 'dsm' ? 'With trees' : 'Bare earth';
  $('#badge').innerHTML = `<b>${esc(surfName)}</b>${p.mode === 'chm' ? '' : ` · ${esc(document.querySelector(`#modes [data-m=${p.mode}]`).textContent)}`}${S.d3 ? (G3.ortho() ? ' · top view' : ' · 3D') : ''}`;
  const attr = [CFG.bases[S.base]?.attr, (S.labels || S.geo) && S.base !== 'map' ? CFG.labels.attr : null, ...(S.geo && S.base !== 'map' ? geoCredits() : []), detailUsable() ? detail.attribution : null, CFG.global.attribution].filter(Boolean);
  $('#labels').checked = S.labels;
  $('#attrib').textContent = attr.join(' · ');
  northUi(); $('#gl').hidden = !S.d3; $('#gl2').hidden = !S.d3; for (const c of [cvBase, cvRelief, cvOver]) c.hidden = S.d3; $('#read').hidden = S.d3; $('#scale').hidden = S.d3;
}

const after = () => { ui(); if (S.d3) G3.rebuild(true); else draw(); };
const setSurf = v => { if (S.mode === 'chm') S.mode = 'hs'; S.surf = v; after(); };
$('#vDTM').onclick = () => setSurf('dtm'); $('#vDSM').onclick = () => setSurf('dsm'); $('#vSW').onclick = () => setSurf('sw');
$('#d2').onclick = () => { if (!S.d3) return; S.d3 = false; ui(); draw(); };
$('#d3').onclick = async () => { if (S.d3) return; if (S.surf === 'sw') S.surf = 'dtm'; S.d3 = true; ui(); if (!(await G3.enter())) { S.d3 = false; draw(); } ui(); };
/* Appearance: light, dark, or the device's own setting (applied first by a script in index.html). */
const THEME_Q = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = saved('lidar-theme') || 'device', dark = t === 'dark' || (t === 'device' && THEME_Q.matches);
  if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
  document.querySelectorAll('[data-theme]').forEach(b => b.tagName === 'BUTTON' && b.setAttribute('aria-pressed', b.dataset.theme === t));
  try { sunUi(); } catch {}
}
document.querySelectorAll('button[data-theme]').forEach(b => b.onclick = () => { try { localStorage.setItem('lidar-theme', b.dataset.theme); } catch {} applyTheme(); });
THEME_Q.addEventListener?.('change', applyTheme);
applyTheme();
document.querySelectorAll('[data-base]').forEach(b => b.onclick = () => { const was = S.base; S.base = b.dataset.base; if (was === 'none' && S.base !== 'none' && S.op === 1) S.op = 0.6; if (S.base === 'none') S.op = 1; after(); });
document.querySelectorAll('#modes button').forEach(b => b.onclick = () => { S.mode = b.dataset.m; after(); });
$('#labels').onchange = e => { S.labels = e.target.checked; S.d3 ? G3.render() : after(); };
$('#geoOn').checked = S.geo; if (S.geo) geoLoad();
$('#geoOn').onchange = e => { S.geo = e.target.checked; try { localStorage.setItem('lidar-geo', S.geo ? '1' : '0'); } catch {} if (!S.geo) geoCard(null); geoUi(); S.d3 ? G3.render() : after(); };
$('#grid').onchange = e => { S.grid = e.target.checked; after(); };
$('#pinShow').onchange = e => { S.pin = e.target.checked; ui(); S.d3 ? G3.render() : draw(); };
let ownLight = { az: S.az, alt: S.alt };   // the last free light
/** While a light control is dragged: a quick low-detail picture, at most one at a time; the full one when it is let go. */
let previewBusy = false;
function preview() {
  if (!S.d3) { draw(); return; }
  if (previewBusy) return; previewBusy = true;
  requestAnimationFrame(() => { try { G3.relight(true); } finally { previewBusy = false; } });
}
/** Light changed for good: 2D redraws; 3D only re-shades its picture (the model's shape is unchanged). */
// In 3D the full-quality shading takes a while (seconds on a slower Mac), and the page can't react meanwhile:
// it waits a moment after the last change, and a new drag or slider move cancels it (the quick preview shows till then).
let relitT = null;
const relit = () => { ui(); clearTimeout(relitT); if (!S.d3) { draw(); return; } preview(); relitT = setTimeout(() => G3.relight(false), 900); };
const relitHold = () => clearTimeout(relitT);
/** Month and hour marks above the date and time sliders: click one to jump there. */
const MONTHS = 'JFMAMJJASOND', MDAY = [1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
const tickPos = (v, min, max) => `calc(9px + (100% - 18px) * ${((v - min) / (max - min)).toFixed(4)})`;
let ticksKey = '';
function ticksUi(d) {
  const key = `${d.rise}|${d.set}|${S.doy}|${S.tm}|${S.real}`; if (key === ticksKey) return; ticksKey = key;
  const curM = MDAY.findLastIndex(x => x <= S.doy);
  $('#doyTicks').innerHTML = MDAY.map((x, m) => `<button data-doy="${x + 14}" style="left:${tickPos(x + 14, 1, 365)}"${S.real && m === curM ? ' class="on"' : ''} title="${fmtDoy(x + 14)}">${MONTHS[m]}</button>`).join('');
  const hs = []; for (let h = Math.ceil(d.rise / 60); h * 60 <= d.set; h++) hs.push(h);
  const step = hs.length > 14 ? 2 : 1;
  $('#tmTicks').innerHTML = hs.filter(h => h % step === 0).map(h => `<button data-tm="${h * 60}" style="left:${tickPos(h * 60, d.rise, d.set)}"${S.real && Math.floor(S.tm / 60) === h ? ' class="on"' : ''} title="${fmtTm(h * 60)}">${h}</button>`).join('');
}
$('#doyTicks').onclick = e => { const b = e.target.closest('[data-doy]'); if (!b) return; S.real = true; S.doy = +b.dataset.doy; realApply(false); relit(); };
$('#tmTicks').onclick = e => { const b = e.target.closest('[data-tm]'); if (!b) return; S.real = true; S.tm = +b.dataset.tm; realApply(false); relit(); };
$('#realBack').onclick = () => { S.real = true; realApply(false); relit(); };
/* Settings (gear) */
function setSettings(open) { $('#settings').hidden = !open; $('#gear').setAttribute('aria-expanded', open); if (open) { storageUi(); lblUi(); geoUi(); } }
const fmtBytes = b => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(0, Math.round(b / 1e3)) + ' kB');
let sto = null;
async function storageUi() {
  const src = (detail || lastDetail)?.id || 'pt-dgt';
  try { const r = await fetch(`/api/storage?src=${src}`); sto = r.ok ? await r.json() : null; } catch { sto = null; }
  if (!sto) { $('#stoText').textContent = 'Could not read what is stored.'; return; }
  const tr = sto.inAreasTrees || { count: 0, bytes: 0 }, bare = sto.inAreasBare || sto.inAreas;
  $('#stoText').innerHTML = `Your areas, bare earth: <b>${fmtBytes(bare.bytes)}</b> (${bare.count} sheets)<br>Your areas, trees: <b>${fmtBytes(tr.bytes)}</b> (${tr.count})${tr.count ? ' · remove per area with ⋯ → Remove trees' : ''}<br>50 cm not in a saved area: <b>${fmtBytes(sto.unused50.bytes)}</b> (${sto.unused50.count})<br>2 m terrain: <b>${fmtBytes(sto.m2.bytes)}</b> (${sto.m2.count}) · map pieces: ${fmtBytes(sto.tiles.bytes)}`;
  $('#clean50').disabled = !sto.unused50.count; $('#clean2m').disabled = !sto.m2.count;
}
async function clean(kind, btn) {
  const old = btn.textContent.trim(); btn.disabled = true; lbl(btn, 'Deleting…');
  const keep = AR.data ? AR.data.cells.flatMap(c => c.units.map(u => ({ coll: u.coll, num: u.num }))) : [];
  const r = await fetch(`/api/storage?src=${(detail || lastDetail)?.id || 'pt-dgt'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clean: kind, keep }) }).then(r => r.json()).catch(() => ({}));
  lbl(btn, r.ok ? `Deleted ${r.deleted} sheet${r.deleted === 1 ? '' : 's'}, ${fmtBytes(r.freed)} freed` : 'Could not delete');
  setTimeout(() => { lbl(btn, old); storageUi(); }, 2500);
  if (r.deleted) { tiles.clear(); q2 = null; if (AR.pin) fetchArea(); draw(); }
}
$('#clean50').onclick = e => clean('unused50', e.currentTarget);
$('#clean2m').onclick = e => clean('all2m', e.currentTarget);
function lblUi() { $('#lblStat').hidden = !lblErr; $('#lblStat').textContent = lblErr ? 'Some place names are missing for now: the free OpenStreetMap servers they come from are busy. The app tries again by itself in a moment.' : ''; }

/* Collapsible panel (button on the map's left edge, or [ ) */
function setTray(open) {
  $('.app').classList.toggle('collapsed', !open);
  $('#trayBtn').setAttribute('aria-expanded', open);
  $('#trayBtn').title = open ? 'Hide the panel ( [ )' : 'Show the panel ( [ )';
  $('#trayBtn .sr').textContent = open ? 'Hide the panel' : 'Show the panel';
  try { localStorage.setItem('lidar-tray', open ? '1' : '0'); } catch {}
}
$('#trayBtn').onclick = () => setTray($('.app').classList.contains('collapsed'));
try { if (localStorage.getItem('lidar-tray') === '0') setTray(false); } catch {}

/* Full screen (button or F) */
function toggleFs() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
}
$('#fs').hidden = !document.fullscreenEnabled;
$('#fs').onclick = toggleFs;
document.addEventListener('fullscreenchange', () => { $('#fs').setAttribute('aria-pressed', !!document.fullscreenElement); $('#fs').setAttribute('aria-label', document.fullscreenElement ? 'Leave full screen' : 'Full screen'); });
$('#gear').onclick = e => { e.stopPropagation(); setSettings($('#settings').hidden); };
$('#settings').addEventListener('pointerdown', e => e.stopPropagation());
document.addEventListener('pointerdown', () => { if (!$('#settings').hidden) setSettings(false); });

/* North arrow: points north in 2D; in 3D it turns with the view, and a click faces north. */
function northUi() {
  const a = S.d3 ? G3.yaw() : 0;
  $('#north .nwrap').style.transform = `rotate(${a}rad)`; if (S.d3) sunUi();
  $('#north').title = S.d3 ? 'North · click to face north' : 'North';
}
$('#north').onclick = () => { if (S.d3) G3.faceNorth(); };
$('#topView').onclick = () => { if (S.d3) { G3.setOrtho(!G3.ortho()); ui(); } };

/* Measure: click two points (2D or 3D) for the distance, along the ground, and the height difference. */
function measureSet(on) {
  MEAS.on = on; if (!on) MEAS.pts = [];
  $('#measure').setAttribute('aria-pressed', on); $('#measuring').hidden = !on;
  cvOver.classList.toggle('meas', on); $('#gl').classList.toggle('meas', on);
  measUi(); S.d3 ? G3.render() : draw();
}
function groundAt(mx, my) { const w = 0.6; return buildGrid('dtm', 1, 1, mx - w / 2, my + w / 2, w, { request: false })[0]; }
function measureAdd(mx, my) {
  if (MEAS.pts.length >= 2) MEAS.pts = [];
  MEAS.pts.push([mx, my]);
  if (MEAS.pts.length === 2) {
    const [a, b] = MEAS.pts, la = yToLat(a[1]), lb = yToLat(b[1]), dLat = (lb - la) * D2R, dLon = (xToLon(b[0]) - xToLon(a[0])) * D2R;
    const flat = 2 * 6371008.8 * Math.asin(Math.sqrt(Math.sin(dLat / 2) ** 2 + Math.cos(la * D2R) * Math.cos(lb * D2R) * Math.sin(dLon / 2) ** 2));
    // Along the ground: the profile sampled about every metre (at most 600 samples).
    const n = clamp(Math.round(flat), 8, 600); let along = 0, prev = groundAt(a[0], a[1]), h0 = prev, h1 = prev, ok = prev === prev;
    for (let k = 1; k <= n; k++) {
      const t = k / n, h = groundAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      if (h === h && prev === prev) along += Math.hypot(flat / n, h - prev); else { along += flat / n; ok = false; }
      if (h === h) { prev = h; h1 = h; }
    }
    MEAS.r = { flat, along, dh: h1 - h0, ok: ok && h0 === h0 };
  } else MEAS.r = null;
  measUi(); S.d3 ? G3.render() : draw();
}
const fmtLen = m => (m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 1 : 2) + ' km' : m >= 10 ? Math.round(m) + ' m' : m.toFixed(1) + ' m');
function measText() {
  const r = MEAS.r; if (!r) return '';
  return `${fmtLen(r.flat)}${r.ok ? ` · ${r.dh >= 0 ? '+' : '−'}${Math.abs(r.dh).toFixed(1)} m` : ''}`;
}
function measUi() {
  const r = MEAS.r;
  $('#measTxt').textContent = !MEAS.pts.length ? 'Click two points to measure' : MEAS.pts.length === 1 ? 'Now click the second point'
    : `${fmtLen(r.flat)} straight${r.ok ? `, ${fmtLen(r.along)} along the ground, height ${r.dh >= 0 ? '+' : '−'}${Math.abs(r.dh).toFixed(1)} m (${Math.round(Math.atan2(Math.abs(r.dh), r.flat) / D2R)}°)` : ''}. Click again for a new one`;
  $('#measClear').hidden = !MEAS.pts.length;
}
/** The measured line, its end points and its label, on a 2D canvas (points in CSS pixels). */
function drawMeasure(ctx, P, text, boxes) {
  if (!P.length) return;
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (P.length > 1) {
    ctx.beginPath(); P.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = 5; ctx.stroke(); ctx.strokeStyle = '#fbbc04'; ctx.lineWidth = 2.5; ctx.stroke();
  }
  for (const [x, y] of [P[0], P[P.length - 1]]) { ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#202124'; ctx.stroke(); }
  if (text) {
    const [x, y] = P[Math.floor(P.length / 2)];
    ctx.font = '500 13px Roboto,sans-serif'; const w = ctx.measureText(text).width + 18;
    ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 4; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 30, w, 24, 12); ctx.fill(); ctx.shadowBlur = 0;
    ctx.fillStyle = '#202124'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y - 18);
    if (boxes) boxes.push([x - w / 2, y - 30, x + w / 2, y - 6]);
  }
  ctx.restore();
}
$('#measure').onclick = () => measureSet(!MEAS.on);
$('#measDone').onclick = () => measureSet(false);
$('#measClear').onclick = () => { MEAS.pts = []; MEAS.r = null; measUi(); S.d3 ? G3.render() : draw(); };

/* Your areas: the place name opens them. */
/* Places: your areas and your notes, in their own tab (the "Your areas" button opens it too). */
let libTab = saved('lidar-lib') || 'areas';
function setLib(t) {
  libTab = t; try { localStorage.setItem('lidar-lib', t); } catch {}
  document.querySelectorAll('[data-lib]').forEach(b => b.setAttribute('aria-pressed', b.dataset.lib === t));
  $('#libAreas').hidden = t !== 'areas'; $('#libNotes').hidden = t !== 'notes';
  if (t === 'notes') notesUi();
}
function setAreasMenu(open) {
  $('#areaCount').textContent = areas.length || '';
  if (open) { showTab('lib'); setLib('areas'); }
  else { menuOpen = null; dropAsk = null; }
  ui();
}
$('#placeBtn').onclick = e => { e.stopPropagation(); setAreasMenu(true); };
document.querySelectorAll('[data-lib]').forEach(b => (b.onclick = () => setLib(b.dataset.lib)));
$('#menuNew').onclick = () => { setAreasMenu(false); newArea(); };

/* ---------- Notes: about places, with text, links, tags and photos; kept in your private GitHub repository
   (public/field/notes-core.js), shared with the field viewer, and copied as files into a folder (iCloud Drive). ---------- */
const NOTES = { store: Notes({ api: qs.get('notesapi') || 'https://api.github.com' }), list: [], key: null, folder: '', icloud: false,
  state: '', syncing: false, hits: [], open: null, edit: null, pending: [], tag: '', find: '', dropAsk: false, urls: new Map() };
async function notesInit() {
  const j = await fetch('/api/notes').then(r => r.json()).catch(() => ({}));
  NOTES.key = j.key || null; NOTES.folder = j.folder || ''; NOTES.icloud = !!j.icloud; NOTES.store.setKey(NOTES.key);
  await notesRefresh(); notesSync(); setInterval(notesSync, 60000);
  window.addEventListener('online', notesSync);
}
async function notesRefresh() { NOTES.list = await NOTES.store.list(); NOTES.waiting = await NOTES.store.waiting(); notesUi(); S.d3 ? G3.render() : draw(); }
async function notesSync() {
  if (!NOTES.key || NOTES.syncing) { notesUi(); return; }
  NOTES.syncing = true; notesUi();
  const r = await NOTES.store.sync(); NOTES.syncing = false;
  NOTES.state = r.ok ? '' : r.offline ? 'offline' : r.error;
  await notesRefresh(); notesMirror();
}
/** Copies each new or changed note (and its photos) into the notes folder as plain files. */
let mirroring = false;
async function notesMirror() {
  if (mirroring) return; mirroring = true;
  try {
    let done = {}; try { done = JSON.parse(localStorage.getItem('lidar-mirrored') || '{}'); } catch {}
    for (const n of await NOTES.store.listAll()) {
      if (done[n.id] === n.updated) continue;
      const r = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mirror: n }) }).then(r => r.json()).catch(() => null);
      if (!r || r.error) continue;
      let all = true;
      for (const f of r.missing || []) {
        const url = await NOTES.store.photoURL(f); if (!url) { all = false; continue; }
        const blob = await (await fetch(url)).blob(); URL.revokeObjectURL(url);
        const w = await fetch(`/api/notes?f=${encodeURIComponent(f)}&note=${encodeURIComponent(JSON.stringify({ id: n.id, title: n.title, created: n.created }))}`, { method: 'PUT', body: blob }).catch(() => null);
        if (!w || !w.ok) all = false;
      }
      if (all) done[n.id] = n.updated;
    }
    try { localStorage.setItem('lidar-mirrored', JSON.stringify(done)); } catch {}
  } finally { mirroring = false; }
}
const noteWhen = n => new Date(n.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
function notesShown() {
  const f = fold(NOTES.find.trim());
  return NOTES.list.filter(n => (!NOTES.tag || (n.tags || []).includes(NOTES.tag)) && (!f || fold(`${n.title} ${n.text} ${(n.tags || []).join(' ')}`).includes(f)));
}
function notesUi() {
  $('#libNotesN').textContent = NOTES.list.length || ''; $('#libAreasN').textContent = areas.length || '';
  if ($('#libNotes').hidden) return;
  const waiting = NOTES.waiting || 0;
  $('#notesState').innerHTML = !NOTES.key ? `Notes stay on this Mac until you connect your private GitHub repository: ${ico('settings', 14)} Settings → Notes.`
    : NOTES.syncing ? `${ico('refresh-cw', 14)} Syncing…` : NOTES.state === 'offline' ? `${ico('cloud-off', 14)} Offline: changes are kept and sent later.`
    : NOTES.state ? `<span class="warn">${esc(NOTES.state)}</span>` : `Kept in ${esc(NOTES.key.repo)}${NOTES.folder ? `, with a copy in ${NOTES.icloud ? 'iCloud Drive' : 'the notes folder'}` : ''}.`;
  $('#noteBrowse').hidden = !!(NOTES.open || NOTES.edit); $('#noteView').hidden = !(NOTES.open || NOTES.edit);
  if (NOTES.edit) return noteEditUi();
  if (NOTES.open) return noteViewUi();
  const tags = [...new Set(NOTES.list.flatMap(n => n.tags || []))].sort(byName);
  $('#noteTags').innerHTML = tags.map(t => `<button class="chip${NOTES.tag === t ? ' on' : ''}" data-ntag="${esc(t)}" aria-pressed="${NOTES.tag === t}">${ico('tag', 13)} ${esc(t)}</button>`).join('');
  $('#noteFindBox').hidden = NOTES.list.length < 4;
  const shown = notesShown(), cx = V.mx, cy = V.my;
  $('#noteList').innerHTML = !NOTES.list.length ? '<li class="empty"><p class="hint">No notes yet. <b>New note</b> places one in the middle of the map; you can move it by clicking the map.</p></li>'
    : !shown.length ? '<li class="empty"><p class="hint">No notes match.</p></li>'
    : shown.map(n => {
      const d = Math.hypot(lonToX(n.lon) - cx, latToY(n.lat) - cy) * Math.cos(n.lat * D2R);
      return `<li><button data-nopen="${esc(n.id)}"><span class="nt"><b>${n.must ? `<span class="mustpin" title="Must visit">${ico('map-pin', 14)}</span> ` : ''}${esc(n.title || 'Untitled')}</b><small>${noteWhen(n)} · ${fmtLen(d)} away${n.photos?.length ? ` · ${ico('camera', 12)} ${n.photos.length}` : ''}</small>${n.tags?.length ? `<span class="ntags">${n.tags.map(t => `<i>${esc(t)}</i>`).join('')}</span>` : ''}</span></button></li>`;
    }).join('');
}
async function photoThumbs(list) {
  const out = [];
  for (const p of list) { if (!NOTES.urls.has(p.f)) NOTES.urls.set(p.f, await NOTES.store.photoURL(p.f)); out.push(NOTES.urls.get(p.f)); }
  return out;
}
async function noteViewUi() {
  const n = NOTES.list.find(x => x.id === NOTES.open); if (!n) { NOTES.open = null; return notesUi(); }
  $('#noteView').innerHTML = `<button class="text back" id="nBack">${ico('arrow-left', 18)} All notes</button>
    <h3 class="ntitle">${esc(n.title || 'Untitled')}</h3><p class="hint">${noteWhen(n)}</p>
    <div class="ngps"><span>${ico('navigation', 14)} <b id="nGps">${n.lat.toFixed(6)}, ${n.lon.toFixed(6)}</b></span><button class="chip" id="nCopy">${ico('copy', 13)} Copy</button></div>
    ${n.must ? `<p class="mustbadge">${ico('map-pin', 14)} Must visit</p>` : ''}
    ${n.tags?.length ? `<div class="chips small">${n.tags.map(t => `<span class="chip">${ico('tag', 13)} ${esc(t)}</span>`).join('')}</div>` : ''}
    <div class="ntext">${linkify(n.text) || '<span class="hint">No text.</span>'}</div>
    <div class="nphotos" id="nPhotos">${(n.photos || []).map(() => '<span class="ph"></span>').join('')}</div>
    <div class="two-btn"><button class="wide alt" id="nGo">${ico('locate', 18)} <span>On the map</span></button><button class="wide alt" id="nEdit">${ico('pen-line', 18)} <span>Edit</span></button></div>
    <button class="text danger" id="nDel">${ico('trash-2', 16)} ${NOTES.dropAsk ? 'Tap again to remove this note' : 'Remove'}</button>`;
  $('#nBack').onclick = () => { NOTES.open = null; NOTES.dropAsk = false; notesUi(); };
  $('#nGo').onclick = () => noteGo(n);
  $('#nCopy').onclick = () => copyText($('#nGps').textContent, $('#nCopy'));
  $('#nEdit').onclick = () => { NOTES.edit = { ...n, tags: [...(n.tags || [])] }; NOTES.pending = []; NOTES.found = null; NOTES.photoMsg = ''; notesUi(); draw(); };
  $('#nDel').onclick = async () => { if (!NOTES.dropAsk) { NOTES.dropAsk = true; return noteViewUi(); } NOTES.dropAsk = false; await NOTES.store.remove(n.id); NOTES.open = null; await notesRefresh(); notesSync(); };
  const urls = await photoThumbs(n.photos || []);
  $('#nPhotos').innerHTML = urls.map((u, i) => u ? `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="Photo ${i + 1}"></a>` : '<span class="ph">not here yet</span>').join('');
}
const near = (a, b) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6;
/** Puts text on the clipboard and says so on the button for a moment. */
async function copyText(t, btn) {
  try { await navigator.clipboard.writeText(t); } catch { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); }
  const was = btn.innerHTML; btn.innerHTML = `${ico('check', 13)} Copied`; setTimeout(() => (btn.innerHTML = was), 1500);
}
function noteGo(n) {
  if (S.d3) $('#d2').click();
  V.mx = lonToX(n.lon); V.my = latToY(n.lat); if (V.z < 15) V.z = 16; draw(); idle();
}
async function noteEditUi() {
  const n = NOTES.edit, isNew = !n.id;
  const tags = [...new Set(NOTES.list.flatMap(x => x.tags || []))].filter(t => !n.tags.includes(t)).sort(byName).slice(0, 12);
  $('#noteView').innerHTML = `<h3 class="ntitle">${isNew ? 'New note' : 'Edit note'}</h3>
    <label class="fld">Title<input id="neTitle" value="${esc(n.title || '')}" placeholder="What is here"></label>
    <label class="fld">Text <small>links become clickable</small><textarea id="neText" rows="6" placeholder="Notes, observations, links…">${esc(n.text || '')}</textarea></label>
    <label class="tog must"><input type="checkbox" id="neMust"${n.must ? ' checked' : ''}> Must visit<small>its pin turns red</small></label>
    <label class="fld">Tags <small>separated by commas</small><input id="neTags" value="${esc(n.tags.join(', '))}" placeholder="e.g. dolmen, to visit"></label>
    ${tags.length ? `<div class="chips small">${tags.map(t => `<button class="chip" data-addtag="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>` : ''}
    <div class="fld">Photos<div class="nphotos" id="nePhotos"></div><label class="wide alt filebtn">${ico('image-plus', 18)} <span>Add photos</span><input type="file" id="neFiles" accept="image/*" multiple hidden></label></div>
    ${NOTES.photoMsg ? `<p class="hint warnhint">${NOTES.photoMsg}</p>` : ''}
    <p class="hint">${ico('crosshair', 14)} Position: ${fmtCoords(n)}${NOTES.found && near(NOTES.found, n) ? ' (the photo\'s location)' : ''}. Click the map to move it.</p>
    ${NOTES.found && !near(NOTES.found, n) ? `<button class="wide alt" id="neHere">${ico('map-pin', 18)} <span>Use the photo's location</span></button>` : ''}
    <div class="two-btn"><button class="wide alt" id="neCancel">Cancel</button><button class="wide" id="neSave">${ico('check', 18)} <span>Save</span></button></div>`;
  const keep = () => { n.title = $('#neTitle').value; n.text = $('#neText').value; n.tags = $('#neTags').value.split(',').map(t => t.trim()).filter(Boolean).filter((t, i, a) => a.indexOf(t) === i); n.must = $('#neMust').checked; };
  for (const id of ['neTitle', 'neText', 'neTags']) $('#' + id).oninput = keep;
  $('#neMust').onchange = () => { keep(); draw(); };
  $('#noteView').querySelectorAll('[data-addtag]').forEach(b => (b.onclick = () => { keep(); n.tags.push(b.dataset.addtag); noteEditUi(); }));
  $('#neFiles').onchange = async e => {
    keep(); let found = null, failed = 0, none = 0;
    for (const f of e.target.files) {
      const at = await photoPlace(f); if (at) found = found || at; else none++;
      try { NOTES.pending.push(await shrinkPhoto(f)); } catch { failed++; }
    }
    if (found) NOTES.found = found;
    NOTES.photoMsg = [failed ? `${failed === 1 ? 'One photo' : failed + ' photos'} couldn't be opened here${found ? ' (its location was still read)' : ''}. iPhone HEIC photos need to be exported as JPEG first.` : '',
      !found && none && !NOTES.found ? 'No location was found in this photo.' : ''].filter(Boolean).join(' ');
    noteEditUi();
  };
  $('#neHere') && ($('#neHere').onclick = () => { keep(); n.lat = NOTES.found.lat; n.lon = NOTES.found.lon; V.mx = lonToX(n.lon); V.my = latToY(n.lat); if (V.z < 15) V.z = 16; noteEditUi(); draw(); idle(); });
  $('#neCancel').onclick = () => { NOTES.edit = null; NOTES.pending = []; NOTES.found = null; NOTES.photoMsg = ''; notesUi(); draw(); };
  $('#neSave').onclick = async () => {
    keep(); $('#neSave').disabled = true;
    const saved = await NOTES.store.save(n, NOTES.pending);
    NOTES.edit = null; NOTES.pending = []; NOTES.found = null; NOTES.photoMsg = ''; NOTES.open = saved.id; await notesRefresh(); notesSync();
  };
  const old = await photoThumbs(n.photos || []), fresh = NOTES.pending.map(p => URL.createObjectURL(p.blob));
  $('#nePhotos').innerHTML = [...old, ...fresh].map(u => (u ? `<img src="${u}" alt="">` : '<span class="ph"></span>')).join('');
}
$('#noteNew').onclick = () => {
  NOTES.open = null; NOTES.pending = []; NOTES.found = null; NOTES.photoMsg = '';
  NOTES.edit = { title: '', text: '', tags: NOTES.tag ? [NOTES.tag] : [], lat: yToLat(V.my), lon: xToLon(V.mx), photos: [] };
  if (S.d3) $('#d2').click();
  notesUi(); draw(); setTimeout(() => $('#neTitle')?.focus(), 30);
};
$('#noteList').onclick = e => { const b = e.target.closest('[data-nopen]'); if (!b) return; NOTES.open = b.dataset.nopen; NOTES.dropAsk = false; notesUi(); const n = NOTES.list.find(x => x.id === NOTES.open); if (n) noteGo(n); };
$('#noteTags').onclick = e => { const b = e.target.closest('[data-ntag]'); if (!b) return; NOTES.tag = NOTES.tag === b.dataset.ntag ? '' : b.dataset.ntag; notesUi(); };
$('#noteFind').oninput = e => { NOTES.find = e.target.value; notesUi(); };
/** Notes on the map (2D and 3D), as label items; the one being edited shows where it will be saved. */
function noteItems(x0, y0, x1, y1) {
  const out = [];
  for (const n of NOTES.list) { if (NOTES.edit && NOTES.edit.id === n.id) continue; const mx = lonToX(n.lon), my = latToY(n.lat); if (mx >= x0 && mx <= x1 && my >= y0 && my <= y1) out.push({ kind: 'note', name: n.title || 'Note', mx, my, note: n }); }
  if (NOTES.edit) out.push({ kind: 'note', name: NOTES.edit.title || 'New note', mx: lonToX(NOTES.edit.lon), my: latToY(NOTES.edit.lat), note: NOTES.edit, editing: true });
  return out;
}
/* Settings → Notes: the key (your repository and an access token), and the key for the iPad. */
function nkUi() {
  const k = NOTES.key; $('#nkForm').hidden = !!k; $('#nkDone').hidden = !k;
  $('#nkState').innerHTML = k ? `Connected to <b>${esc(k.repo)}</b>. ${NOTES.folder ? `A copy of every note goes to ${NOTES.icloud ? '<b>iCloud Drive → LiDAR notes</b>' : `<code>${esc(NOTES.folder)}</code>`}.` : ''}`
    : 'Notes are kept in a <b>private GitHub repository</b> of yours, so the Mac and the iPad share them. Make an empty private repository (e.g. lidar-notes) and a fine-grained access token for it with <b>Contents: read and write</b> (GitHub → Settings → Developer settings → Fine-grained tokens), then enter both here.';
}
$('#nkSave').onclick = async () => {
  const r = await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: { repo: $('#nkRepo').value, token: $('#nkToken').value } }) }).then(r => r.json()).catch(e => ({ error: e.message }));
  if (r.error) return alertNote(r.error);
  NOTES.key = r.key; NOTES.store.setKey(r.key); $('#nkToken').value = ''; nkUi(); notesSync();
};
$('#nkForget').onclick = async () => { await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: null }) }); NOTES.key = null; NOTES.store.setKey(null); nkUi(); notesUi(); };
$('#nkCopy').onclick = async () => {
  const code = 'lidar-notes:' + btoa(JSON.stringify(NOTES.key));
  try { await navigator.clipboard.writeText(code); alertNote('Key copied. On the iPad, open Notes in the field page and paste it once.'); } catch { alertNote(code); }
};
$('#nkFolder').onclick = () => fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reveal: true }) });
setLib(libTab);
notesInit().then(nkUi);

/* More styles */
$('#moreStyles').onclick = () => { moreOpen = !moreOpen; ui(); };

/* The sun: a tilted ground disc with north on it. Drag the blue dot round the rim to turn the light,
   the sun along the arc to raise or lower it. The disc turns with the 3D view, so north matches the screen. */
function sunPt(az, el, rad = SUN.R) {
  const a = (az * D2R) + (S.d3 && !sunNorth ? G3.yaw() : 0), e = el * D2R;
  return [SUN.cx + rad * Math.cos(e) * Math.sin(a), SUN.cy - rad * Math.cos(e) * Math.cos(a) * SUN.K - SUN.H * Math.sin(e) * rad / SUN.R];
}
function sunUi() {
  const svg = $('#sunCtl'); if (!svg || svg.closest('[hidden]') || svg.closest('.off')) return;
  const yaw = S.d3 && !sunNorth ? G3.yaw() : 0, real = isReal(S.az, S.alt), col = LIGHTS[S.light] && S.real ? LIGHTS[S.light].lit : null;
  const key = `${yaw}|${S.az}|${S.alt}|${S.real}|${sunNorth}|${real}|${col}|${document.documentElement.dataset.theme}`;
  if (sunYaw === key && svg.firstChild) return; sunYaw = key;
  let arc = '';
  for (let e = 0; e <= 180; e += 5) { const [x, y] = e <= 90 ? sunPt(S.az, e) : sunPt(S.az + 180, 180 - e); arc += (e ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); }
  const [sx, sy] = sunPt(S.az, S.alt), [fx, fy] = sunPt(S.az, 0), [bx, by] = sunPt(S.az + 180, 0);
  const shl = Math.min(SUN.R * 0.9, SUN.R * 0.35 / Math.tan(Math.max(5, S.alt) * D2R) * 0.6), [ox, oy] = sunPt(S.az + 180, 0, shl);
  // The four directions round the base; N is also the north-up switch.
  // Labels sit a fixed distance outside the rim on screen (the disc is seen at a slant, so not along the ground).
  const out = (a, d) => { const [x, y] = sunPt(a, 0), dx = x - SUN.cx, dy = y - SUN.cy, l = Math.hypot(dx, dy) || 1; return [x + dx / l * d, y + dy / l * d]; };
  const dirs = [['E', 90], ['S', 180], ['W', 270]].map(([t, a]) => { const [x, y] = out(a, 13); return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" class="dlab">${t}</text>`; }).join('');
  const [nx, ny] = out(0, 15), [n0x, n0y] = sunPt(0, 0, SUN.R);
  svg.innerHTML = `<ellipse cx="${SUN.cx}" cy="${SUN.cy}" rx="${SUN.R}" ry="${SUN.R * SUN.K}" class="disc" data-h="az"/>
    <line x1="${SUN.cx}" y1="${SUN.cy}" x2="${n0x}" y2="${n0y}" class="nline"/>
    ${dirs}
    <g class="nbtn${sunNorth ? ' on' : ''}" data-h="north" role="button" aria-label="${sunNorth ? 'The diagram is north-up. Click to let it turn with the 3D view' : 'Click to set the diagram north-up (real orientation)'}"><title>${sunNorth ? 'North-up. Click to turn with the 3D view again' : 'Click: north-up (real orientation)'}</title><circle cx="${nx}" cy="${ny}" r="11"/><text x="${nx}" y="${ny + 4.5}" class="nlab">N</text></g>
    <line x1="${fx}" y1="${fy}" x2="${bx}" y2="${by}" class="axis"/>
    <path d="${arc}" class="arc"/>
    <path d="${arc}" class="arcgrab" data-h="az"><title>Drag round to turn the light</title></path>
    <line x1="${SUN.cx}" y1="${SUN.cy}" x2="${ox}" y2="${oy}" class="shadow"/>
    <line x1="${sx}" y1="${sy}" x2="${SUN.cx}" y2="${SUN.cy}" class="beam"/>
    <circle cx="${SUN.cx}" cy="${SUN.cy}" r="3.5" class="centre"/>
    <circle cx="${fx}" cy="${fy}" r="8" class="foot" data-h="az"/>
    <g transform="translate(${sx - 13},${sy - 13})" class="sun${real ? '' : ' fake'}" data-h="el"><title>Drag along the arc to raise or lower the sun</title><circle cx="13" cy="13" r="15" class="sunbg"${col ? ` style="fill:rgb(${col.map(Math.round)})"` : ''}/><g transform="translate(1,1)" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ico('sun', 24).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</g></g>`;
  svg.setAttribute('aria-valuetext', `Light from ${Math.round(S.az)} degrees, sun ${Math.round(S.alt)} degrees high`);
}
function sunSet(az, alt, done) {
  S.real = false;
  S.az = Math.round(((az % 360) + 360) % 360); S.alt = Math.round(clamp(alt, 5, 90)); S.light = 'custom';
  ownLight = { az: S.az, alt: S.alt }; $('#az').value = S.az; $('#alt').value = S.alt;
  if (done) relit(); else { ui(); preview(); }
}
{
  const svg = $('#sunCtl');
  const pt = e => { const b = svg.getBoundingClientRect(), k = 300 / b.width; return [(e.clientX - b.left) * k, (e.clientY - b.top) * k]; };
  svg.addEventListener('pointerdown', e => {
    const h = e.target.closest('[data-h]'); if (!h) return;
    relitHold();
    if (h.dataset.h === 'north') { sunNorth = !sunNorth; ui(); e.preventDefault(); return; }
    sunDrag = h.dataset.h; svg.setPointerCapture(e.pointerId); e.preventDefault();
    // The arc itself is turned by dragging sideways, as if grabbing it (its far side moves with the hand, its near side against it).
    if (h.classList.contains('arcgrab')) { const [x] = pt(e), [, fy] = sunPt(S.az, 0); sunDrag = { x0: x, az0: S.az, sign: fy < SUN.cy ? 1 : -1 }; }
  });
  svg.addEventListener('dragstart', e => e.preventDefault());
  svg.addEventListener('lostpointercapture', () => end());
  window.addEventListener('pointermove', e => {
    if (!sunDrag) return; const [x, y] = pt(e);
    if (typeof sunDrag === 'object') sunSet(sunDrag.az0 + sunDrag.sign * (x - sunDrag.x0) * 1.3, S.alt);
    else if (sunDrag === 'az') sunSet(Math.atan2(x - SUN.cx, -(y - SUN.cy) / SUN.K) / D2R - (S.d3 && !sunNorth ? G3.yaw() / D2R : 0), S.alt);
    else {
      // The sun travels the whole arc, horizon to horizon: past the top it comes down the other side,
      // so the light turns round (azimuth + 180°) while its height falls again.
      let best = null, bd = 1e9;
      for (let t = 5; t <= 175; t++) { const [qx, qy] = t <= 90 ? sunPt(S.az, t) : sunPt(S.az + 180, 180 - t), d = (qx - x) ** 2 + (qy - y) ** 2; if (d < bd) { bd = d; best = t; } }
      if (best <= 90) sunSet(S.az, best); else { sunSet(S.az + 180, 180 - best); }
    }
  });
  const end = () => { if (sunDrag) { sunDrag = null; relit(); } };
  window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  svg.addEventListener('keydown', e => {
    if (e.key === 'n' || e.key === 'N') { sunNorth = !sunNorth; ui(); e.preventDefault(); return; }
    const k = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 2], ArrowDown: [0, -2] }[e.key]; if (!k) return;
    e.preventDefault(); sunSet(S.az + k[0], S.alt + k[1], true);
  });
}

/* Settings sheet: close button; full screen icon */
$('#setClose').onclick = () => setSettings(false);
/* Default light: from the north-west, 30° high, true to the map (the usual reading of relief). */
$('#lightReset').onclick = () => { sunSet(LOOK.az, LOOK.alt, false); relit(); };
// Moving the date or the time is asking for the real sun.
$('#doy').oninput = e => { relitHold(); S.real = true; S.doy = +e.target.value; realApply(false); };
$('#tm').oninput = e => { relitHold(); S.real = true; S.tm = +e.target.value; realApply(false); };
for (const id of ['doy', 'tm']) $('#' + id).onchange = () => relit();
document.addEventListener('fullscreenchange', () => { $('#fs').innerHTML = ico(document.fullscreenElement ? 'minimize' : 'maximize', 20); });

/* Tabs */
/** Something detailed to look at in 3D: one of your areas with data, or a source shown directly. */
const can3D = () => areas.some(a => a.stored > 0) || !!(AR.data && AR.data.cells.some(c => c.units.some(u => u.stored))) || !!(detailUsable() && !detail.areas);
function showTab(t) {
  if (t === 'look' && !can3D()) t = 'area';
  document.querySelectorAll('.tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === t));
  document.querySelectorAll('.panel').forEach(p => (p.hidden = p.id !== 'p-' + t));
  try { localStorage.setItem('lidar-tab', t); } catch {}
  // Area work (pins, squares, scouting) happens on the 2D map.
  if (t === 'area' && S.d3) $('#d2').click();
  if (t === 'lib') { setLib(libTab); $('#placeBtn').setAttribute('aria-expanded', true); } else $('#placeBtn').setAttribute('aria-expanded', false);
  nextUi();
}
document.querySelectorAll('.tabs [data-tab]').forEach(b => b.onclick = () => {
  if (b.dataset.tab === 'look') {
    if (!can3D()) return;
    // Not over an area: go to the one you were on, or the landing one, then 3D.
    if (!areaHere() && !(detailUsable() && !detail.areas)) { const a = areas.find(x => x.id === AR.id && x.stored) || areas.find(x => x.id === landing && x.stored) || areas.find(x => x.stored); if (a) openArea(a); }
    showTab('look'); $('#tray').scrollTop = 0; if (!S.d3) setTimeout(() => $('#d3').click(), areaHere() ? 0 : 400); return;
  }
  showTab(b.dataset.tab); $('#tray').scrollTop = 0;
});
$('.tabs').addEventListener('keydown', e => {
  const tabs = [...document.querySelectorAll('.tabs [data-tab]')], i = tabs.indexOf(document.activeElement);
  if (i < 0 || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
  const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; n.focus(); n.click();
});
$('#opPos').onclick = () => { S.opn = 'pos'; after(); }; $('#opNeg').onclick = () => { S.opn = 'neg'; after(); };
/* New area: steps 1 (pin or shape), 2 (adjust, trees, load), 3 (loading). */
function clearPin() { AR.shape = null; AR.editing = false; AR.mode = 'rings'; AR.ids = []; AR.pin = null; AR.data = null; AR.id = null; AR.name = ''; AR.seq++; invalidateBoxes(); }
function newArea() {
  if (!AR.making || AR.id) clearPin();
  // Drawing the shape starts at once; "Drop a pin" in the same step still switches to rings.
  AR.making = true; AR.title = 'New area'; AR.drawing = { pts: [], hover: null }; AR.editing = false; AR.trees = saved('lidar-trees') === '1'; menuOpen = null;
  showTab('area'); setTray(true); if (S.d3) { S.d3 = false; } ui(); draw();
}
function closeNew() {
  AR.making = false; AR.drawing = null; AR.editing = false;
  const p = AR.id && areaProg.get(AR.id);
  if (!(p && p.done < p.total)) { const a = AR.id && areas.find(x => x.id === AR.id); clearPin(); if (a) openArea(a); }
  ui(); draw();
}
$('#newBtn').onclick = newArea;
$('#newCancel').onclick = closeNew;
$('#treesOn').onchange = e => { AR.trees = e.target.checked; try { localStorage.setItem('lidar-trees', AR.trees ? '1' : '0'); } catch {} ui(); draw(); };
$('#addTrees').onclick = () => { const a = areaHere(); if (a) { showTab('area'); addTrees(a); } };
$('#next').onclick = e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const k = b.dataset.act;
  if (k === 'new') newArea();
  else if (k === 'scout') { showTab('area'); setTray(true); if ($('#quickBody').hidden) $('#quickFold').click(); $('#quickSec').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#load2m').focus(); }
  else if (k === 'look') { showTab('look'); setTray(true); }
  else if (k === '3d') $('#d3').click();
  else if (k === '2d') $('#d2').click();
  else if (k === 'ortho') { G3.setOrtho(!G3.ortho()); ui(); }
};
$('#ringMore').onclick = () => growSquares(1);
$('#ringLess').onclick = () => growSquares(-1);
$('#areaLoad').onclick = () => { AR.editing = false; loadArea(); };
// Loading ended with failed sheets: try those again (only what is not stored is asked for), or go on without them.
$('#failRetry').onclick = () => { areaProg.delete(AR.id); loadArea(); };
$('#failSkip').onclick = () => { const p = areaProg.get(AR.id); if (p) p.skipped = true; AR.making = false; showTab('look'); if (!S.d3 && can3D()) $('#d3').click(); ui(); };
/* Drawing a shape and editing squares */
function startDrawing() {
  if (AR.drawing) { AR.drawing = null; ui(); draw(); return; }      // second press cancels
  if (S.d3) { S.d3 = false; ui(); }
  showTab('area'); setTray(true); if (!AR.making) { AR.making = true; AR.title = 'New area'; }
  AR.editing = false; AR.drawing = { pts: [], hover: null }; ui(); draw();
}
function finishDrawing() {
  const d = AR.drawing; if (!d || !d.pts.length) return;
  areaFromShape(d.pts);
}
$('#drawBtn').onclick = $('#redrawBtn').onclick = startDrawing;
$('#s1Finish').onclick = finishDrawing;
$('#s1Undo').onclick = () => { if (AR.drawing) { AR.drawing.pts.pop(); ui(); draw(); } };
$('#drawCancel').onclick = () => { AR.drawing = null; ui(); draw(); };
$('#drawUndo').onclick = () => { if (AR.drawing) { AR.drawing.pts.pop(); ui(); draw(); } };
$('#drawDone').onclick = finishDrawing;
$('#areaList').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.cancel) { $('#areaList .confirm')?.remove(); return ui(); }
  const d = b.dataset, a = areas.find(x => x.id === (d.go || d.a3 || d.del || d.home || d.ren || d.delx || d.delk || d.menu || d.edit || d.trees || d.drop || d.files || d.save || d.reveal || d.copy || d.join || d.joinwith || d.field || d.fieldgo || d.fieldpub || d.fieldcopy || d.fieldtok)); if (!a) return;
  const post = body => fetch('/api/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json()).catch(() => ({ error: 'The app is not answering. Is it still running in Terminal?' }));
  if (d.files) {
    filesOpen = filesOpen === a.id ? null : a.id; ui();
    if (filesOpen) { const r = await post({ names: a.id }); filesInfo = { id: a.id, sheets: r.sheets || [], folder: r.folder, local: r.local, err: r.error }; ui(); }
    return;
  }
  if (d.save) {
    filesInfo.saving = true; ui();
    const r = await post({ id: a.id }); filesInfo.saving = false;
    if (r.error) filesInfo.err = r.error; else { filesInfo.saved = r.files.length; filesInfo.folder = r.dir; filesInfo.err = ''; }
    return ui();
  }
  if (d.reveal) { post({ reveal: filesInfo.folder }); return; }
  if (d.copy) {
    const t = filesInfo.sheets.map(x => x.name).join('\n');
    try { await navigator.clipboard.writeText(t); lbl(b, 'Copied'); } catch { lbl(b, 'Could not copy'); }
    return;
  }
  if (d.menu) { menuOpen = menuOpen === a.id ? null : a.id; dropAsk = null; filesOpen = null; joinOpen = null; joinAsk = null; return ui(); }
  if (d.field) { fieldOpen = fieldOpen === a.id ? null : a.id; joinOpen = null; filesOpen = null; return ui(); }
  if (d.fieldgo) return makeField(a);
  if (d.fieldpub) return publishField(a);
  if (d.fieldtok) {
    const r = await fetch('/api/field', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: $('#nlTok').value }) }).then(r => r.json()).catch(e => ({ error: e.message }));
    if (r.error) { alertNote(r.error); return; }
    FIELD[a.id].canPublish = true; return ui();
  }
  if (d.fieldcopy) { try { await navigator.clipboard.writeText(FIELD[a.id].url); alertNote('Link copied.'); } catch { alertNote(FIELD[a.id].url); } return; }
  if (d.join) { joinOpen = joinOpen === a.id ? null : a.id; joinAsk = null; filesOpen = null; return ui(); }
  if (d.joinwith) {
    const other = areas.find(x => x.id === d.other); if (!other) return;
    if (joinAsk !== other.id) { joinAsk = other.id; return ui(); }
    joinAsk = null; b.disabled = true; b.querySelector('b').textContent = 'Joining…';
    const r = await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ merge: other.id, into: a.id }) })
      .then(r => r.json()).catch(() => ({ error: 'The app is not answering. Is it still running in Terminal?' }));
    if (!r.ok) { alertNote(r.error || 'Could not join the areas.'); return ui(); }
    menuOpen = null; joinOpen = null;
    const p = areaProg.get(other.id); if (p) areaProg.delete(other.id);
    alertNote(`Joined “${other.name}” into “${a.name}”: ${r.squares} squares.${r.partTrees ? ' Only part of it has trees now: Add trees in its menu fills in the rest, or Remove trees keeps bare earth only.' : ''}`);
    await refreshAreas();
    const m = areas.find(x => x.id === a.id);
    if (m && (AR.id === a.id || AR.id === other.id || !AR.id)) { setAreasMenu(false); openArea(m); }
    return;
  }
  if (!d.drop) dropAsk = null;
  if (d.ren) { menuOpen = null; ui(); return renameArea(a, [...$('#areaList').children].find(li => li.querySelector(`[data-go="${CSS.escape(a.id)}"]`))); }
  if (d.edit) { menuOpen = null; setAreasMenu(false); if (S.d3) S.d3 = false; openArea(a); AR.making = true; AR.editing = true; AR.title = `Change “${a.name}”`; showTab('area'); return ui(); }
  if (d.trees) { menuOpen = null; setAreasMenu(false); showTab('area'); return addTrees(a); }
  if (d.drop) {
    if (dropAsk !== a.id) { dropAsk = a.id; return ui(); }
    dropAsk = null; menuOpen = null; b.disabled = true; b.textContent = 'Removing trees…';
    const r = await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dropTrees: a.id }) }).then(r => r.json()).catch(() => ({}));
    if (!r.ok) alertNote('Could not remove the trees. Is the app still running in Terminal?');
    else alertNote(`Removed the trees from “${a.name}”${r.freed ? `: ${fmtBytes(r.freed)} freed` : ''}.`);
    if (S.surf !== 'dtm' || S.mode === 'chm') { S.surf = 'dtm'; if (S.mode === 'chm') S.mode = 'hs'; }
    if (AR.id === a.id) { AR.trees = false; AR.data = null; fetchArea(); }
    tiles.clear(); await refreshAreas(); return after();
  }
  if (b.dataset.home) {
    landing = landing === a.id ? null : a.id; ui();
    await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ landing }) }).catch(() => {});
    return;
  }
  if (b.dataset.del) {
    // Ask first, inside the row: remove from the list only, or also delete its downloaded data.
    const li = b.closest('li'), mb = Math.round(a.own * ((AR.data && AR.data.mbPerSheet) || 10));
    li.innerHTML = `<div class="confirm"><b>Remove “${esc(a.name)}”?</b>` +
      (a.own ? `<button class="danger" data-delx="${esc(a.id)}">Remove and delete its data<br><small>${a.own} sheet${a.own > 1 ? 's' : ''}, about ${mb >= 1000 ? (mb / 1000).toFixed(1) + ' GB' : mb + ' MB'}. Sheets other saved areas use are kept.</small></button>` : '') +
      `<button data-delk="${esc(a.id)}">${a.own ? 'Remove from the list, keep the data' : 'Remove from the list'}</button><button data-cancel="1">Cancel</button></div>`;
    return;
  }
  if (b.dataset.delx || b.dataset.delk) {
    b.disabled = true; b.textContent = b.dataset.delx ? 'Deleting…' : 'Removing…';
    const r = await fetch(`/api/areas?id=${encodeURIComponent(a.id)}${b.dataset.delx ? '&data=1' : ''}`, { method: 'DELETE' }).then(r => r.json()).catch(() => ({}));
    if (AR.id === a.id) { AR.id = null; if (b.dataset.delx) { AR.data = null; fetchArea(); } }
    if (r.deleted) { tiles.clear(); draw(); }
    $('#areaList .confirm')?.remove();       // done: let the list redraw
    if (!r.ok) alertNote('Could not remove the area. Is the app still running in Terminal?');
    return refreshAreas();
  }
  menuOpen = null; setAreasMenu(false);
  openArea(a);
  if (a.stored > 0) { showTab('look'); setTimeout(() => { if (!S.d3) $('#d3').click(); }, 400); }
};
for (const id of ['az', 'alt', 'ex', 'r', 'rg', 'op', 'hr', 'dep']) {
  const el = $('#' + id);
  el.oninput = () => { S[id] = +el.value; if (id === 'az' || id === 'alt') S.light = 'custom'; ui(); if (!S.d3) { if (id === 'op') cvRelief.style.opacity = S.op; else draw(); } };
  el.onchange = () => { S[id] = +el.value; after(); };
}
/* Colours (remembered) and Reset to defaults */
let colT = 0;
for (const [id, key, ls] of [['tc', 'tc', 'lidar-tc'], ['bgc', 'bg', 'lidar-bg']]) {
  $('#' + id).oninput = e => {
    S[key] = e.target.value; try { localStorage.setItem(ls, S[key]); } catch {}
    $('#stage').style.background = S.bg;
    clearTimeout(colT); colT = setTimeout(() => (S.d3 ? (key === 'bg' ? G3.render() : G3.rebuild(true, true)) : draw()), S.d3 && key === 'tc' ? 250 : 30);
  };
}
$('#resetLook').onclick = () => {
  Object.assign(S, LOOK); ownLight = { az: S.az, alt: S.alt };
  try { localStorage.removeItem('lidar-tc'); localStorage.removeItem('lidar-bg'); } catch {}
  for (const id of ['az', 'alt', 'ex', 'r', 'rg', 'op', 'hr', 'dep']) $('#' + id).value = S[id];
  cvRelief.style.opacity = S.op; after();
  const b = $('#resetLook'); lbl(b, 'Back to defaults'); b.classList.add('ok'); setTimeout(() => { lbl(b, 'Reset to defaults'); b.classList.remove('ok'); }, 1600);
};
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.key === 'Escape' && MEAS.on) { measureSet(false); return; }
  if (AR.drawing && e.key === 'Escape') { AR.drawing = null; ui(); draw(); return; }
  if (AR.drawing && e.key === 'Enter') { finishDrawing(); return; }
  if (AR.drawing && e.key === 'Backspace') { e.preventDefault(); AR.drawing.pts.pop(); ui(); draw(); return; }
  if (e.key === 'Escape' && !$('#settings').hidden) { setSettings(false); return; }
  if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey) { toggleFs(); return; }
  if (e.key === '[') { setTray($('.app').classList.contains('collapsed')); return; }
  if ((e.key === 'm' || e.key === 'M') && !e.metaKey && !e.ctrlKey) { measureSet(!MEAS.on); return; }
  if ((e.key === 't' || e.key === 'T') && !e.metaKey && !e.ctrlKey && S.d3) { G3.setOrtho(!G3.ortho()); ui(); return; }
  if (e.key === 'p' || e.key === 'P') { S.pin = !S.pin; ui(); S.d3 ? G3.render() : draw(); return; }
  if (e.key === 'g' || e.key === 'G') { S.grid = !S.grid; $('#grid').checked = S.grid; after(); return; }
  if (e.key === 't' || e.key === 'T') { const a = surfacesHere(); if (a.includes('dsm') && a.includes('dtm')) setSurf(S.surf === 'dsm' ? 'dtm' : 'dsm'); }
  else if (e.key === '+' || e.key === '=') S.d3 ? G3.zoom(1 / 1.4) : setZoom(V.z + 1);
  else if (e.key === '-') S.d3 ? G3.zoom(1.4) : setZoom(V.z - 1);
});
$('#locate').onclick = () => goHere();
$('#sunFold').onclick = () => { const open = $('#sunFold').getAttribute('aria-expanded') !== 'true'; $('#sunFold').setAttribute('aria-expanded', open); $('#sunBody').hidden = !open; try { localStorage.setItem('lidar-sun-open', open ? '1' : '0'); } catch {} sunYaw = null; ui(); };
if (saved('lidar-sun-open') === '0') $('#sunFold').click();
$('#quickFold').onclick = () => { const open = $('#quickFold').getAttribute('aria-expanded') !== 'true'; $('#quickFold').setAttribute('aria-expanded', open); $('#quickBody').hidden = !open; try { localStorage.setItem('lidar-scout-open', open ? '1' : '0'); } catch {} };
if (saved('lidar-scout-open') === '1') $('#quickFold').click();
$('#zin').onclick = () => (S.d3 ? G3.zoom(1 / 1.4) : setZoom(V.z + 1));
$('#zout').onclick = () => (S.d3 ? G3.zoom(1.4) : setZoom(V.z - 1));

/* Where the device is: only when asked, with the locate button on the map (the browser asks permission then). */
let here = null;                 // { mx, my, acc } of the device, drawn as a blue dot
function goDefault() { V.mx = lonToX(CFG.home.lon); V.my = latToY(CFG.home.lat); V.z = CFG.home.z; marker = null; setTitle(CFG.home.title); titleLock = { mx: V.mx, my: V.my, z: V.z }; draw(); idle(); }
function goHere() {
  if (!navigator.geolocation) return alertNote('This browser cannot give a location.');
  navigator.geolocation.getCurrentPosition(pos => {
    const { latitude: la, longitude: lo, accuracy: acc } = pos.coords;
    here = { mx: lonToX(lo), my: latToY(la), acc };
    V.mx = here.mx; V.my = here.my; marker = null; titleLock = null;
    // Closer when the position is precise; wider when it is only roughly known (Wi-Fi or network).
    V.z = acc < 200 ? 16 : acc < 2000 ? 14 : acc < 20000 ? 12 : 10;
    if (S.d3) { S.d3 = false; ui(); }
    draw(); idle();
  }, err => {
    alertNote(err.code === 1 ? 'Location is not allowed for this page. Allow it in the browser (the icon left of the address) to use this button.' : 'Your location could not be found just now.');
  }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 10 * 60 * 1000 });
}

/* ---------- 2D pointer ---------- */
const pts = new Map(); let swiping = false, pinch0 = null, tap = null;
cvOver.addEventListener('pointerdown', e => {
  cvOver.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]);
  if (pts.size === 1) tap = { x: e.offsetX, y: e.offsetY, moved: false }; else tap = null;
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
    if (tap && Math.hypot(e.offsetX - tap.x, e.offsetY - tap.y) > 6) tap.moved = true;
  }
  // While drawing, the line follows the pointer (only the overlay is redrawn).
  if (AR.drawing && !pts.size) { AR.drawing.hover = toWld(e.offsetX, e.offsetY); requestAnimationFrame(paintOver); }
  readout(e.offsetX, e.offsetY);
});
const up2 = e => {
  if (AR.drawing && tap && !tap.moved && pts.size === 1 && e.type === 'pointerup') {
    const d = AR.drawing, [mx, my] = toWld(tap.x, tap.y), first = d.pts[0] && toScr(d.pts[0][0], d.pts[0][1]), last = d.pts.length && toScr(...d.pts[d.pts.length - 1]);
    if (first && d.pts.length >= 3 && Math.hypot(first[0] - tap.x, first[1] - tap.y) < 14) finishDrawing();       // closed on the first point
    else if (!last || Math.hypot(last[0] - tap.x, last[1] - tap.y) > 5) { d.pts.push([mx, my]); ui(); draw(); }
  }
  else if (MEAS.on && tap && !tap.moved && pts.size === 1 && e.type === 'pointerup') { const [mx, my] = toWld(tap.x, tap.y); measureAdd(mx, my); }
  else if (NOTES.edit && tap && !tap.moved && pts.size === 1 && e.type === 'pointerup') {
    // Editing a note: a click on the map moves it there (even while an area's squares are being changed).
    const [mx, my] = toWld(tap.x, tap.y); NOTES.edit.lat = yToLat(my); NOTES.edit.lon = xToLon(mx); notesUi(); draw();
  }
  else if (tap && !tap.moved && pts.size === 1 && e.type === 'pointerup' && NOTES.hits.some(({ box: b }) => tap.x >= b[0] && tap.x <= b[2] && tap.y >= b[1] && tap.y <= b[3])) {
    const h = NOTES.hits.find(({ box: b }) => tap.x >= b[0] && tap.x <= b[2] && tap.y >= b[1] && tap.y <= b[3]);
    NOTES.open = h.n.id; NOTES.dropAsk = false; showTab('lib'); setLib('notes'); notesUi();
  }
  else if (!AR.editing && tap && !tap.moved && pts.size === 1 && e.type === 'pointerup' && GEO.hits.length) {
    const h = GEO.hits.find(({ box: b }) => tap.x >= b[0] && tap.x <= b[2] && tap.y >= b[1] && tap.y <= b[3]); geoCard(h ? h.p : null);
  }
  else if (AR.editing && tap && !tap.moved && pts.size === 1 && e.type === 'pointerup' && !AR.checking) {
    const [mx, my] = toWld(tap.x, tap.y); fetchArea({ toggle: [+xToLon(mx).toFixed(6), +yToLat(my).toFixed(6)] });
  }
  if (pts.size <= 1) tap = null;
  pts.delete(e.pointerId); if (pts.size < 2) pinch0 = null; if (!pts.size) { swiping = false; interacting = false; cvOver.classList.remove('drag'); draw(); idle(); } };
cvOver.addEventListener('pointerup', up2); cvOver.addEventListener('pointercancel', up2);
cvOver.addEventListener('wheel', e => { e.preventDefault(); settle(); setZoom(V.z - e.deltaY * 0.002, e.offsetX, e.offsetY); }, { passive: false });
cvOver.addEventListener('dblclick', e => {
  if (AR.drawing) { if (AR.drawing.pts.length >= 3) finishDrawing(); return; }
  if (!AR.editing) setZoom(V.z + 1, e.offsetX, e.offsetY);
});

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

window.__lidar = { G3, tiles, get detail() { return detail; }, detailUsable: () => detailUsable() };   // for tests

/* ---------- start ---------- */
{
  const m = /^#(-?[\d.]+),(-?[\d.]+),([\d.]+)/.exec(location.hash);
  const lat = m ? +m[1] : CFG.home.lat, lon = m ? +m[2] : CFG.home.lon;
  V.mx = lonToX(lon); V.my = latToY(lat); V.z = m ? clamp(+m[3], 2, 21) : CFG.home.z;
  if (!m) { setTitle(CFG.home.title); titleLock = { mx: V.mx, my: V.my, z: V.z }; }
  new ResizeObserver(resize).observe($('#stage'));
  ui(); resize(); idle();
  // Opened without a place in the link: go to the landing area, if one is chosen.
  refreshAreas().then(() => { if (m) return; const la = areas.find(a => a.id === landing); if (la) openArea(la); else goDefault(); });
}
