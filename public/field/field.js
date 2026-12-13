// LiDAR field: one area from LiDAR map on an iPad or phone, for the field. Relief pictures at 50 cm, 1 m heights
// (3D model, heights, measuring), place names and geosites, the GPS position; kept offline in the browser's storage.
// Coordinates are PT-TM06 / ETRS89 (EPSG:3763) metres throughout; the GPS position is converted to them.

/* ---------- WGS84 <-> PT-TM06 (as lib/geo.mjs) ---------- */
const a = 6378137, f = 1 / 298.257222101, e2 = 2 * f - f * f, ep2 = e2 / (1 - e2), D = Math.PI / 180;
const lat0 = 39.66825833333333 * D, lon0 = -8.133108333333333 * D, e4 = e2 * e2, e6 = e4 * e2;
const Mf = p => a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * p) + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * p) - (35 * e6 / 3072) * Math.sin(6 * p));
const M0 = Mf(lat0);
function toPT(lon, lat) {
  const p = lat * D, N = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2), T = Math.tan(p) ** 2, C = ep2 * Math.cos(p) ** 2, A = (lon * D - lon0) * Math.cos(p);
  return [N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120),
    Mf(p) - M0 + N * Math.tan(p) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720)];
}
function fromPT(x, y) {
  const m = M0 + y, mu = m / (a * (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), c = Math.cos(p1), C1 = ep2 * c * c, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * s * s), R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, d = x / N1;
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (d * d / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * d ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * d ** 6 / 720);
  return [(lon0 + (d - (1 + 2 * T1 + C1) * d ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * d ** 5 / 120) / c) / D, lat / D];
}

import { Notes, shrinkPhoto, photoPlace, linkify } from './notes-core.js';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const km = m => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

const SLUG = decodeURIComponent(location.hash.slice(1)).replace(/[^a-z0-9-]/g, '');
let meta = null, SQS = [], bbox = null;
const V = { cx: 0, cy: 0, s: 1 };           // map centre (E, N) and pixels per metre
const GPS = { on: false, follow: false, pos: null, head: null, watch: null };
const MEAS = { on: false, pts: [] };
let showNames = true, mode3d = false;
const cv = $('#map'), ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;

/* ---------- start ---------- */
if (!SLUG) home(); else open(SLUG);
window.addEventListener('hashchange', () => location.reload());

async function home() {
  $('#home').hidden = false; $('#name').textContent = 'LiDAR field';
  const keys = (await caches.keys().catch(() => [])).filter(k => k.startsWith('pk-'));
  if (!keys.length) return;
  const items = [];
  for (const k of keys) {
    const r = await (await caches.open(k)).match(`p/${k.slice(3)}/meta.json`); if (!r) continue;
    const m = await r.json(); items.push(`<li><a class="pack" href="#${esc(m.slug)}"><b>${esc(m.name)}</b><small>${m.squares.length} km² · made ${esc(m.made.slice(0, 10))}</small></a></li>`);
  }
  if (items.length) $('#kept').innerHTML = items.join('');
}

async function open(slug) {
  busy('Opening…');
  try { meta = await (await fetch(`p/${slug}/meta.json`)).json(); }
  catch { busy(null); $('#home').hidden = false; $('#kept').innerHTML = '<li><p>This area could not be opened: no connection, and it was not kept on this device.</p></li>'; return; }
  document.title = `${meta.name} · LiDAR field`; $('#name').textContent = meta.name;
  $('#sub').textContent = `${meta.squares.length} km² · ${meta.style || 'relief'} · made ${meta.made.slice(0, 10)}`;
  $('#tools').hidden = false; $('#scale').hidden = false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  SQS = meta.squares.map(s => {
    x0 = Math.min(x0, s.left); x1 = Math.max(x1, s.left + 1000); y0 = Math.min(y0, s.top - 1000); y1 = Math.max(y1, s.top);
    const img = new Image(); img.decoding = 'async';
    return { ...s, hf: s.h, img, h: null };
  });
  bbox = [x0, y0, x1, y1];
  resize(); fit(); busy(null); draw();
  loadPictures(slug);
  savedUi();
  gpsStart();   // by default the view follows you (the browser asks for permission the first time)
  nbRefresh(); nbSync(); setInterval(nbSync, 60000); window.addEventListener('online', nbSync);
}
/** The relief pictures: the squares nearest the middle of the view first, four at a time, with a count while they come. */
function loadPictures(slug) {
  const list = SQS, todo = new Set(list); let done = 0, running = 0;
  const show = () => { const el = $('#loading'); el.hidden = done >= list.length; el.textContent = `Loading the relief… ${done} of ${list.length}`; };
  const next = () => {
    while (running < 4 && todo.size && SQS === list) {
      let best = null, bd = Infinity;
      for (const s of todo) { const d = Math.hypot(s.left + 500 - V.cx, s.top - 500 - V.cy); if (d < bd) { bd = d; best = s; } }
      todo.delete(best); running++;
      const fin = () => { running--; done++; show(); draw(); if (mode3d) G3.texArrived?.(best); next(); };
      best.img.onload = fin; best.img.onerror = fin; best.img.src = `p/${slug}/${best.tex}`;
    }
  };
  show(); next();
}
function fit() { const [x0, y0, x1, y1] = bbox; V.cx = (x0 + x1) / 2; V.cy = (y0 + y1) / 2; V.s = Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.9; }
function busy(t) { $('#busy').hidden = !t; if (t) $('#busy').textContent = t; }

/* ---------- heights (1 m): rows stored as differences from the row above, 2 cm steps above a base ---------- */
async function loadHeights() {
  const todo = SQS.filter(s => !s.h); if (!todo.length) return;
  busy('Reading heights…');
  try {
    await Promise.all(todo.map(async s => {
      const r = await fetch(`p/${meta.slug}/${s.hf}`); if (!r.ok) throw new Error(s.hf);
      const raw = new Uint16Array(await new Response(r.body.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
      const n = s.n, out = new Float32Array(n * n), q = new Uint16Array(n * n);
      for (let i = 0; i < q.length; i++) q[i] = i < n ? raw[i] : (q[i - n] + raw[i]) & 0xffff;
      for (let i = 0; i < q.length; i++) out[i] = q[i] === 65535 ? NaN : s.base + q[i] * s.step;
      s.h = out;
    }));
  } finally { busy(null); }
}
/** Height at E, N (bilinear on the 1 m grid), or NaN. */
function heightAt(e, n) {
  for (const s of SQS) {
    if (!s.h || e < s.left || e >= s.left + 1000 || n > s.top || n <= s.top - 1000) continue;
    const gx = e - s.left - 0.5, gy = s.top - n - 0.5, c = clamp(Math.floor(gx), 0, s.n - 2), r = clamp(Math.floor(gy), 0, s.n - 2), u = clamp(gx - c, 0, 1), v = clamp(gy - r, 0, 1);
    const A = s.h[r * s.n + c], B = s.h[r * s.n + c + 1], C = s.h[(r + 1) * s.n + c], Dd = s.h[(r + 1) * s.n + c + 1];
    if ([A, B, C, Dd].every(x => x === x)) return (A * (1 - u) + B * u) * (1 - v) + (C * (1 - u) + Dd * u) * v;
    return s.h[Math.round(gy) * s.n + Math.round(gx)];
  }
  return NaN;
}

/* ---------- 2D map ---------- */
const X = e => W / 2 + (e - V.cx) * V.s, Y = n => H / 2 - (n - V.cy) * V.s;
const E = x => V.cx + (x - W / 2) / V.s, N = y => V.cy - (y - H / 2) / V.s;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight;
  for (const c of [cv, $('#gl'), $('#ov3')]) { c.width = W * DPR; c.height = H * DPR; }
  if (mode3d) G3.draw(); else draw();
}
window.addEventListener('resize', resize);
let drawQ = false;
function draw() { if (!drawQ) { drawQ = true; requestAnimationFrame(() => { drawQ = false; paint(); }); } }
function paint() {
  if (!meta || mode3d) return;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.fillStyle = '#101311'; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  for (const s of SQS) if (s.img.complete && s.img.naturalWidth) ctx.drawImage(s.img, X(s.left), Y(s.top), 1000 * V.s + 0.5, 1000 * V.s + 0.5);
  // Geosite outlines, close up
  if (showNames && V.s > 0.12) {
    ctx.save(); ctx.setLineDash([6, 4]); ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(206,147,216,.95)'; ctx.fillStyle = 'rgba(123,31,162,.1)';
    for (const g of meta.geosites || []) if (g.ring) for (const r of g.ring) { ctx.beginPath(); r.forEach(([e, n], i) => (i ? ctx.lineTo(X(e), Y(n)) : ctx.moveTo(X(e), Y(n)))); ctx.closePath(); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  }
  labels();
  measureDraw();
  gpsDraw();
  scaleUi();
}
/** Names and geosites. proj(p) gives the screen point and the scale there (px per metre), or null when not shown. */
function labelsWith(g, proj) {
  const notes = NB.list.filter(n => !(NB.edit && NB.edit.id === n.id)).map(n => ({ t: n.title || 'Note', e: n._e, n: n._n, note: n, r: 0 }));
  if (NB.edit) notes.push({ t: NB.edit.title || 'New note', e: NB.edit._e, n: NB.edit._n, note: NB.edit, r: -1, editing: true });
  const boxes = [], all = [...notes, ...(showNames ? [...(meta.geosites || []).map(q => ({ ...q, geo: 1, r: 1 })), ...(meta.labels || [])] : [])].sort((p, q) => (p.r || 5) - (q.r || 5));
  g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineJoin = 'round';
  for (const p of all) {
    p._box = null;
    const at = proj(p); if (!at) continue;
    const [x, y, sc] = at;
    if (p.min && sc < p.min) continue;
    if (x < -60 || y < -20 || x > W + 60 || y > H + 20) continue;
    if (p.note) {
      // A note: the map pin (as places are marked), in yellow, its name beside it.
      g.font = '700 13px -apple-system,system-ui,sans-serif'; g.textAlign = 'left';
      const tw = g.measureText(p.t).width, nb = [x - 12, y - 28, x + 16 + tw + 4, y + 2];
      if (boxes.some(b => b[0] < nb[2] && b[2] > nb[0] && b[1] < nb[3] && b[3] > nb[1])) { g.textAlign = 'center'; continue; }
      if (at[3] && at[3]()) { g.textAlign = 'center'; continue; }
      boxes.push(nb); p._box = nb;
      const k = 1.25; g.save(); if (p.editing) g.globalAlpha = 0.65; g.translate(x - 12 * k, y - 22 * k); g.scale(k, k);
      const body = new Path2D('M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0');
      g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 3; g.fillStyle = p.note?.must ? '#e5322d' : '#f9c11a'; g.fill(body); g.shadowColor = 'transparent';
      g.strokeStyle = '#fff'; g.lineWidth = 1.6; g.stroke(body); g.fillStyle = '#fff'; g.beginPath(); g.arc(12, 10, 3, 0, 7); g.fill(); g.restore();
      g.lineWidth = 4; g.strokeStyle = p.note?.must ? 'rgba(40,6,4,0.9)' : 'rgba(28,22,4,0.9)'; g.strokeText(p.t, x + 14, y - 18); g.fillStyle = p.note?.must ? '#ffb4ad' : '#ffe58a'; g.fillText(p.t, x + 14, y - 18);
      g.textAlign = 'center'; continue;
    }
    const fs = p.geo ? 13 : p.r <= 2 ? 14 : 12.5;
    g.font = `${p.geo || p.r <= 2 ? 700 : 600} ${fs}px -apple-system,system-ui,sans-serif`;
    const tw = g.measureText(p.t).width, bx = [x - tw / 2 - 3, y - fs - 8, x + tw / 2 + 3, y + 4];
    if (boxes.some(b => b[0] < bx[2] && b[2] > bx[0] && b[1] < bx[3] && b[3] > bx[1])) continue;
    if (at[3] && at[3]()) continue;   // hidden behind the terrain (3D): checked only for names that would be drawn
    boxes.push(bx); p._box = bx;
    if (p.geo) { g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); g.fillStyle = '#ab47bc'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.stroke(); }
    else { g.beginPath(); g.arc(x, y, 2.6, 0, 7); g.fillStyle = '#1d211e'; g.fill(); g.strokeStyle = 'rgba(250,248,242,.9)'; g.lineWidth = 1.5; g.stroke(); }
    const ty = p.note ? y - 20 : y - 8;
    g.lineWidth = 3.2; g.strokeStyle = 'rgba(250,248,242,.92)'; g.strokeText(p.t, x, ty);
    g.fillStyle = p.note ? '#7a4a00' : p.geo ? '#6a1b9a' : '#1d211e'; g.fillText(p.t, x, ty);
  }
  return all.filter(p => p._box);
}
function labels() { labels.drawn = labelsWith(ctx, p => [X(p.e), Y(p.n), V.s]); }
/** You: the blue dot, the circle of accuracy (r px) and the heading cone (screen angle a, or null). */
function youDot(g, x, y, r, a) {
  g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = 'rgba(78,161,255,.15)'; g.fill();
  if (a != null) {
    g.beginPath(); g.moveTo(x, y); g.arc(x, y, 34, a - 0.45, a + 0.45); g.closePath();
    const gr = g.createRadialGradient(x, y, 4, x, y, 34); gr.addColorStop(0, 'rgba(78,161,255,.6)'); gr.addColorStop(1, 'rgba(78,161,255,0)'); g.fillStyle = gr; g.fill();
  }
  g.beginPath(); g.arc(x, y, 7.5, 0, 7); g.fillStyle = '#4ea1ff'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
}
function scaleUi() {
  const target = 110 / V.s, pow = 10 ** Math.floor(Math.log10(target)), step = [1, 2, 5, 10].map(k => k * pow).filter(v => v <= target).pop() || pow;
  $('#scale').innerHTML = `${km(step)}<i style="width:${step * V.s}px"></i>`;
}

/* ---------- where you are ---------- */
function gpsDraw() {
  const p = GPS.pos; if (!p) return;
  youDot(ctx, X(p.e), Y(p.n), Math.max(8, p.acc * V.s), GPS.head != null ? (GPS.head - 90) * D : null);
}
/* Following you: by default the view keeps your position in the middle. Panning, zooming or turning the view lets
   you look around; the GPS button brings you back to the middle. */
const gpsUi = () => { $('#bGps').setAttribute('aria-pressed', GPS.follow ? 'true' : 'false'); $('#bGps').classList.toggle('half', GPS.on && !GPS.follow); };
function centreOnYou() { if (!GPS.pos) return; V.cx = GPS.pos.e; V.cy = GPS.pos.n; if (mode3d) G3.centre(GPS.pos.e, GPS.pos.n); redraw(); }
function unfollow() { if (GPS.follow) { GPS.follow = false; gpsUi(); } }
function gpsStart() {
  if (!navigator.geolocation) return card('<b>No location</b><p>This browser cannot give a position.</p>');
  GPS.on = true; GPS.follow = true; gpsUi();
  let first = true;
  GPS.watch = navigator.geolocation.watchPosition(pos => {
    const [e, n] = toPT(pos.coords.longitude, pos.coords.latitude); GPS.pos = { e, n, acc: pos.coords.accuracy };
    const [x0, y0, x1, y1] = bbox, inside = e >= x0 - 300 && e <= x1 + 300 && n >= y0 - 300 && n <= y1 + 300;
    if (first) {
      first = false;
      if (!inside) { const d = Math.hypot(clamp(e, x0, x1) - e, clamp(n, y0, y1) - n); card(`<b>You are ${km(d)} from this area</b><p>The view stays on the area; your position shows when it is in view.</p>`); GPS.follow = false; gpsUi(); }
      else if (!mode3d && V.s < 0.5) V.s = 0.5;   // close enough to see where you are
    }
    if (GPS.follow) centreOnYou(); else redraw();
  }, err => { if (err.code === 1) card('<b>No position</b><p>Location is not allowed for this page: Settings → Privacy → Location Services → Safari Websites.</p>'); gpsStop(); },
  { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
}
function gpsStop() { if (GPS.watch != null) navigator.geolocation.clearWatch(GPS.watch); GPS.on = GPS.follow = false; GPS.watch = null; gpsUi(); redraw(); }
function compass() { window.addEventListener('deviceorientation', e => { const h = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null); if (h != null) { GPS.head = h; if (GPS.pos) (mode3d ? draw3() : draw()); } }, true); }
let q3 = false; const draw3 = () => { if (!q3) { q3 = true; requestAnimationFrame(() => { q3 = false; G3.draw(); }); } };
// The compass needs its own permission on iPhone and iPad, which can only be asked from a tap: the first one.
if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) window.addEventListener('pointerdown', () => { DeviceOrientationEvent.requestPermission().then(s => s === 'granted' && compass()).catch(() => {}); }, { once: true, capture: true });
else compass();
$('#bGps').onclick = () => {
  if (!GPS.on) gpsStart();
  else if (!GPS.follow) { GPS.follow = true; gpsUi(); centreOnYou(); }
  else { card('<b>Following you</b><p>Your position stays in the middle. Pan, zoom or turn the view to look around; this button brings you back.</p><div class="row"><button class="btn alt" id="gpsOff">Turn GPS off</button></div>'); $('#gpsOff').onclick = () => { gpsStop(); card(null); }; }
};

/* ---------- a tap: what is here ---------- */
/** A tap on the ground (2D or 3D): add a measuring point, or say what is there. */
async function tapGround(e, n) {
  if (MEAS.on) { await loadHeights(); MEAS.pts.push([e, n]); measureUi(); redraw(); return; }
  await loadHeights();
  const h = heightAt(e, n), [lon, lat] = fromPT(e, n);
  const you = GPS.pos ? ` · ${km(Math.hypot(e - GPS.pos.e, n - GPS.pos.n))} from you` : '';
  card(`<b>${h === h ? `${h.toFixed(1)} m` : 'Outside the area'}</b><p>${lat.toFixed(5)}° N, ${Math.abs(lon).toFixed(5)}° W${you}</p>`);
}
const redraw = () => (mode3d ? G3.draw() : draw());
async function tapAt(x, y) {
  const e = E(x), n = N(y);
  if (NB.edit && sheetView === 'edit') { noteMove(e, n); return; }
  const nh = (labels.drawn || []).find(p => p.note && !p.editing && x >= p._box[0] - 6 && x <= p._box[2] + 6 && y >= p._box[1] - 14 && y <= p._box[3] + 6);
  if (nh) return noteOpen(nh.note.id);
  if (MEAS.on) return tapGround(e, n);
  const hit = (labels.drawn || []).find(p => p.geo && x >= p._box[0] && x <= p._box[2] && y >= p._box[1] && y <= p._box[3] + 8);
  if (hit) return card(`<b>${esc(hit.t)}</b><p>${hit.kind === 'geodiversity site' ? 'Geodiversity site' : 'Geosite'}${hit.rel ? ` · ${esc(String(hit.rel).toLowerCase())} relevance` : ''}${hit.where ? ` · ${esc(hit.where)}` : ''}</p>${hit.link ? `<p><a href="${esc(hit.link)}" target="_blank" rel="noopener">Its record</a> (needs a connection)</p>` : ''}`);
  tapGround(e, n);
}
function card(html) { const c = $('#card'); if (!html) { c.hidden = true; return; } c.innerHTML = `<button class="x" aria-label="Close">×</button>${html}`; c.hidden = false; c.querySelector('.x').onclick = () => { c.hidden = true; if (MEAS.on) measureSet(false); }; }

/* ---------- measuring ---------- */
function measureSet(on) { MEAS.on = on; MEAS.pts = []; $('#bMeasure').setAttribute('aria-pressed', on); if (on) measureUi(); else card(null); redraw(); }
function measureUi() {
  // Along the line, every 2 m: the flat (map) length, the length over the ground (with its ups and downs), climb and descent.
  const p = MEAS.pts; let flat = 0, walk = 0, up = 0, down = 0, prev = null;
  for (let i = 1; i < p.length; i++) {
    const [e0, n0] = p[i - 1], [e1, n1] = p[i], L = Math.hypot(e1 - e0, n1 - n0), k = Math.max(1, Math.ceil(L / 2)), dl = L / k;
    flat += L;
    for (let j = 0; j <= k; j++) {
      const h = heightAt(e0 + (e1 - e0) * j / k, n0 + (n1 - n0) * j / k);
      if (j && h === h && prev !== null) { const dh = h - prev; walk += Math.hypot(dl, dh); if (dh > 0) up += dh; else down -= dh; }
      else if (j) walk += dl;
      if (h === h) prev = h;
    }
  }
  const direct = p.length > 2 ? Math.hypot(p[p.length - 1][0] - p[0][0], p[p.length - 1][1] - p[0][1]) : null;
  const extra = flat ? Math.round((walk / flat - 1) * 100) : 0;
  card(p.length < 2 ? `<b>Measure</b><p>Tap points ${mode3d ? 'on the model' : 'on the map'}${p.length ? ' — one more at least' : ''}.</p>`
    : `<b>${km(walk)} walked</b><p>Over the ground, with its ups and downs${extra >= 1 ? ` (${extra}% more than on the map)` : ''}.</p>
       <p>Straight line on the map: <b style="display:inline;font-size:inherit">${km(flat)}</b>${direct != null ? ` · start to end: ${km(direct)}` : ''}</p>
       <p>Climb ${Math.round(up)} m · descent ${Math.round(down)} m</p>
       <div class="row"><button class="btn alt" id="mUndo">Undo</button><button class="btn alt" id="mClear">Clear</button></div>`);
  $('#mUndo') && ($('#mUndo').onclick = () => { MEAS.pts.pop(); measureUi(); redraw(); });
  $('#mClear') && ($('#mClear').onclick = () => { MEAS.pts = []; measureUi(); redraw(); });
}
function measureDraw() {
  const p = MEAS.pts; if (!p.length) return;
  ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.setLineDash([]); ctx.beginPath(); p.forEach(([e, n], i) => (i ? ctx.lineTo(X(e), Y(n)) : ctx.moveTo(X(e), Y(n)))); ctx.stroke();
  for (const [e, n] of p) { ctx.beginPath(); ctx.arc(X(e), Y(n), 5, 0, 7); ctx.fillStyle = '#dcc196'; ctx.fill(); ctx.strokeStyle = '#1f1d1a'; ctx.lineWidth = 2; ctx.stroke(); }
}
$('#bMeasure').onclick = () => measureSet(!MEAS.on);
$('#bLabels').onclick = () => { showNames = !showNames; $('#bLabels').setAttribute('aria-pressed', showNames); mode3d ? G3.draw() : draw(); };

/* ---------- touch: pan, pinch, tap (2D) ---------- */
{
  const pts = new Map(); let tap = null, pinch = null;
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); tap = pts.size === 1 ? { x: e.clientX, y: e.clientY, moved: false, t: performance.now() } : null; pinch = null; longPress(tap, () => [E(e.clientX), N(e.clientY)]); });
  cv.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; const [px, py] = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) {
      if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) { tap.moved = true; clearTimeout(longT); }
      if (!tap || tap.moved) { V.cx -= (e.clientX - px) / V.s; V.cy += (e.clientY - py) / V.s; unfollow(); draw(); }
    } else if (pts.size === 2) {
      const [[ax, ay], [bx, by]] = [...pts.values()], mx = (ax + bx) / 2, my = (ay + by) / 2, d = Math.hypot(ax - bx, ay - by);
      if (pinch) { const e0 = E(pinch.mx), n0 = N(pinch.my); V.s = clamp(V.s * d / pinch.d, 0.01, 12); V.cx = e0 - (mx - W / 2) / V.s; V.cy = n0 + (my - H / 2) / V.s; draw(); }
      pinch = { mx, my, d }; unfollow();
    }
  });
  const up = e => { clearTimeout(longT); if (tap && !tap.moved && pts.size === 1 && e.type === 'pointerup' && !longFired) tapAt(e.clientX, e.clientY); pts.delete(e.pointerId); if (pts.size < 2) pinch = null; tap = null; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); unfollow(); const e0 = E(e.clientX), n0 = N(e.clientY); V.s = clamp(V.s * Math.exp(-e.deltaY * 0.0015), 0.01, 12); V.cx = e0 - (e.clientX - W / 2) / V.s; V.cy = n0 + (e.clientY - H / 2) / V.s; draw(); }, { passive: false });
}

/* ---------- notes: your notes about places (shared with the Mac through your private GitHub repository) ---------- */
const NB = { store: Notes({ api: new URLSearchParams(location.search).get('ghapi') || 'https://api.github.com' }), list: [], open: null, edit: null, pending: [], tag: '', find: '', state: '', urls: new Map(), dropAsk: false };
let sheetView = null, longT = null, longFired = false;
const notesKey = () => { try { return JSON.parse(localStorage.getItem('lidar-notes-key') || 'null'); } catch { return null; } };
NB.store.setKey(notesKey());
const ptOf = n => { [n._e, n._n] = toPT(n.lon, n.lat); return n; };
const onMap = n => bbox && n._e >= bbox[0] && n._e <= bbox[2] && n._n >= bbox[1] && n._n <= bbox[3];
async function nbRefresh() { NB.list = (await NB.store.list()).map(ptOf); NB.waiting = await NB.store.waiting(); if (sheetView && sheetView !== 'edit') sheetUi(); redraw(); }
async function nbSync() { if (!notesKey()) return; NB.syncing = true; if (sheetView === 'list') sheetUi(); const r = await NB.store.sync(); NB.syncing = false; NB.state = r.ok ? '' : r.offline ? 'offline' : r.error; await nbRefresh(); }
function longPress(tap, where) {
  clearTimeout(longT); longFired = false; if (!tap) return;
  longT = setTimeout(() => { if (tap.moved) return; const p = where(); if (!p) return; longFired = true; noteNew(p[0], p[1], 'where you pressed'); }, 650);
}
function noteNew(e, n, how) {
  const [lon, lat] = fromPT(e, n);
  NB.edit = ptOf({ title: '', text: '', tags: NB.tag ? [NB.tag] : [], lat, lon, photos: [], _how: how }); NB.pending = []; NB.found = null; NB.photoMsg = ''; NB.open = null;
  sheet('edit'); redraw();
}
function noteMove(e, n) { const [lon, lat] = fromPT(e, n); Object.assign(NB.edit, { lat, lon, _how: 'where you tapped' }); ptOf(NB.edit); sheetUi(); redraw(); }
function noteOpen(id) { NB.open = id; NB.dropAsk = false; sheet('note'); }
function sheet(v) { sheetView = v; $('#sheet').hidden = !v; $('#bNotes').setAttribute('aria-pressed', !!v); if (v) sheetUi(); }
$('#bNotes').onclick = () => { if (sheetView) { if (sheetView === 'edit' && !confirmLeave()) return; NB.edit = null; sheet(null); redraw(); } else sheet(notesKey() ? 'list' : 'connect'); };
const confirmLeave = () => !NB.edit || (!NB.edit.title && !NB.edit.text && !NB.pending.length) || confirm('Leave this note without saving?');
const when = n => new Date(n.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
async function thumbs(list) { const out = []; for (const p of list) { if (!NB.urls.has(p.f)) NB.urls.set(p.f, await NB.store.photoURL(p.f)); out.push(NB.urls.get(p.f)); } return out; }
function bigPhoto(u) { const d = document.createElement('div'); d.className = 'photo-big'; d.innerHTML = `<img src="${u}" alt="">`; d.onclick = () => d.remove(); document.body.appendChild(d); }
async function sheetUi() {
  const el = $('#sheet'), head = t => `<h2>${t}<button class="x" id="shX" aria-label="Close">×</button></h2>`;
  const bindX = () => ($('#shX').onclick = () => { if (sheetView === 'edit' && !confirmLeave()) return; NB.edit = null; sheet(null); redraw(); });
  if (sheetView === 'connect') {
    el.innerHTML = `${head('Notes')}<p class="muted">Your notes live in your private GitHub repository, shared with the Mac. To connect this device once: on the Mac, <b>Settings → Notes → Copy the key for the iPad</b>, then paste it here.</p>
      <input id="nkIn" placeholder="lidar-notes:…" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="btn" id="nkGo">Connect</button><p class="muted warn" id="nkErr"></p>`;
    bindX();
    $('#nkGo').onclick = async () => {
      try { const k = JSON.parse(atob($('#nkIn').value.trim().replace(/^lidar-notes:/, ''))); if (!k.repo || !k.token) throw 0; localStorage.setItem('lidar-notes-key', JSON.stringify(k)); NB.store.setKey(k); sheet('list'); nbSync(); }
      catch { $('#nkErr').textContent = 'That is not a notes key. Copy it again on the Mac.'; }
    };
    return;
  }
  if (sheetView === 'list') {
    const f = NB.find.trim().toLowerCase(), tags = [...new Set(NB.list.flatMap(n => n.tags || []))].sort();
    const shown = NB.list.filter(n => (!NB.tag || (n.tags || []).includes(NB.tag)) && (!f || `${n.title} ${n.text} ${(n.tags || []).join(' ')}`.toLowerCase().includes(f)));
    const from = GPS.pos || { e: V.cx, n: V.cy };
    const state = NB.syncing ? 'Syncing…' : NB.state === 'offline' ? 'Offline: new notes are kept here and sent later.' : NB.state ? `<span class="warn">${esc(NB.state)}</span>` : NB.waiting ? `${NB.waiting} change${NB.waiting === 1 ? '' : 's'} waiting to be sent.` : 'Up to date.';
    el.innerHTML = `${head('Notes')}<button class="btn" id="nNew">+ New note ${GPS.pos ? 'here' : 'in the middle'}</button><p class="muted">${state} A long press on the map also makes a note there.</p>
      ${NB.list.length > 4 ? `<input id="nFind" type="search" placeholder="Find in notes" value="${esc(NB.find)}">` : ''}
      ${tags.length ? `<div class="tagrow">${tags.map(t => `<button class="tag${NB.tag === t ? ' on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      <ul>${shown.map(n => `<li><button data-id="${esc(n.id)}"><b>${n.must ? '<span class="must">●</span> ' : ''}${esc(n.title || 'Untitled')}</b><small>${when(n)} · ${onMap(n) ? `${km(Math.hypot(n._e - from.e, n._n - from.n))} ${GPS.pos ? 'from you' : 'away'}` : 'not on this map'}${n.photos?.length ? ` · ${n.photos.length} photo${n.photos.length === 1 ? '' : 's'}` : ''}${n.tags?.length ? ` · ${n.tags.map(esc).join(', ')}` : ''}</small></button></li>`).join('') || '<li><p class="muted">No notes yet.</p></li>'}</ul>`;
    bindX();
    $('#nNew').onclick = () => { const p = GPS.pos || { e: V.cx, n: V.cy }; noteNew(p.e, p.n, GPS.pos ? 'at your position' : 'in the middle of the map'); };
    $('#nFind') && ($('#nFind').oninput = e => { NB.find = e.target.value; const c = e.target.selectionStart; sheetUi().then(() => { const i = $('#nFind'); i.focus(); i.setSelectionRange(c, c); }); });
    el.querySelectorAll('[data-t]').forEach(b => (b.onclick = () => { NB.tag = NB.tag === b.dataset.t ? '' : b.dataset.t; sheetUi(); }));
    el.querySelectorAll('[data-id]').forEach(b => (b.onclick = () => noteOpen(b.dataset.id)));
    return;
  }
  if (sheetView === 'note') {
    const n = NB.list.find(x => x.id === NB.open); if (!n) return sheet('list');
    el.innerHTML = `${head(esc(n.title || 'Untitled'))}${n.must ? '<p class="must">● Must visit</p>' : ''}<div class="gpsrow"><b id="nGps">${n.lat.toFixed(6)}, ${n.lon.toFixed(6)}</b><button class="btn alt" id="nCopy">Copy</button></div><p class="muted">${when(n)}${GPS.pos && onMap(n) ? ` · ${km(Math.hypot(n._e - GPS.pos.e, n._n - GPS.pos.n))} from you` : ''}</p>
      ${n.tags?.length ? `<div class="tagrow">${n.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="ntext">${linkify(n.text) || '<span class="muted">No text.</span>'}</div><div class="phs" id="nPh"></div>
      ${onMap(n) ? '<button class="btn alt" id="nShow">Show on the map</button>' : '<p class="muted">This place is outside this area’s map.</p>'}
      <div class="row"><button class="btn alt" id="nBack">All notes</button><button class="btn alt" id="nEdit">Edit</button></div>
      <button class="btn alt warn" id="nDel">${NB.dropAsk ? 'Tap again to remove' : 'Remove'}</button>`;
    bindX();
    $('#nBack').onclick = () => sheet('list');
    $('#nCopy').onclick = async () => {
      const t = $('#nGps').textContent;
      try { await navigator.clipboard.writeText(t); } catch { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); }
      $('#nCopy').textContent = 'Copied ✓'; setTimeout(() => $('#nCopy') && ($('#nCopy').textContent = 'Copy'), 1500);
    };
    $('#nEdit').onclick = () => { NB.edit = ptOf({ ...n, tags: [...(n.tags || [])], _how: 'where it was' }); NB.pending = []; NB.found = null; NB.photoMsg = ''; sheet('edit'); redraw(); };
    $('#nShow') && ($('#nShow').onclick = () => { unfollow(); if (mode3d) G3.centre(n._e, n._n); else { V.cx = n._e; V.cy = n._n; if (V.s < 0.5) V.s = 0.8; } redraw(); });
    $('#nDel').onclick = async () => { if (!NB.dropAsk) { NB.dropAsk = true; return sheetUi(); } await NB.store.remove(n.id); NB.open = null; sheet('list'); await nbRefresh(); nbSync(); };
    const urls = await thumbs(n.photos || []);
    $('#nPh') && ($('#nPh').innerHTML = urls.map(u => (u ? `<img src="${u}" alt="">` : '')).join(''));
    $('#nPh')?.querySelectorAll('img').forEach(i => (i.onclick = () => bigPhoto(i.src)));
    return;
  }
  if (sheetView === 'edit') {
    const n = NB.edit, tags = [...new Set(NB.list.flatMap(x => x.tags || []))].filter(t => !n.tags.includes(t)).sort().slice(0, 14);
    el.innerHTML = `${head(n.id ? 'Edit note' : 'New note')}
      <label>Title<input id="eT" value="${esc(n.title || '')}" placeholder="What is here"></label>
      <label>Text<textarea id="eX" rows="5" placeholder="Observations, links…">${esc(n.text || '')}</textarea></label>
      <label class="chk"><input type="checkbox" id="eM"${n.must ? ' checked' : ''}> Must visit <span class="muted">(red pin)</span></label>
      <label>Tags, separated by commas<input id="eG" value="${esc(n.tags.join(', '))}" autocapitalize="off"></label>
      ${tags.length ? `<div class="tagrow">${tags.map(t => `<button class="tag" data-add="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>` : ''}
      <div class="phs" id="ePh"></div>
      <div class="row"><label class="filebtn" style="flex:1">📷 Take a photo<input type="file" id="eCam" accept="image/*" capture="environment" hidden></label><label class="filebtn" style="flex:1">From the library<input type="file" id="eF" accept="image/*" multiple hidden></label></div>
      ${NB.photoMsg ? `<p class="muted warn">${NB.photoMsg}</p>` : ''}
      ${NB.found && !(Math.abs(NB.found.lat - n.lat) < 1e-6 && Math.abs(NB.found.lon - n.lon) < 1e-6) ? `<button class="btn alt" id="eHere" style="width:100%">📍 Use the photo's location</button>` : ''}
      <p class="muted">Placed ${esc(n._how || '')}. Tap the map to move it.</p>
      <div class="row"><button class="btn alt" id="eC">Cancel</button><button class="btn" id="eS">Save</button></div>`;
    bindX();
    const keep = () => { n.title = $('#eT').value; n.text = $('#eX').value; n.tags = $('#eG').value.split(',').map(t => t.trim()).filter(Boolean).filter((t, i, a) => a.indexOf(t) === i); n.must = $('#eM').checked; };
    $('#eM').onchange = () => { keep(); redraw(); };
    for (const id of ['eT', 'eX', 'eG']) $('#' + id).oninput = () => { keep(); if (id === 'eT') redraw(); };
    el.querySelectorAll('[data-add]').forEach(b => (b.onclick = () => { keep(); n.tags.push(b.dataset.add); sheetUi(); }));
    const addPhotos = async e => {
      keep(); busy('Preparing photos…'); let found = null, none = 0;
      for (const f of e.target.files) { const at = await photoPlace(f); if (at) found = found || at; else none++; try { NB.pending.push(await shrinkPhoto(f)); } catch {} }
      busy(null);
      if (found) NB.found = found;
      NB.photoMsg = !found && none && !NB.found && e.target.id === 'eF' ? 'No location came with this photo. The iPad sometimes removes it when handing a photo to a web page.' : '';
      sheetUi();
    };
    $('#eHere') && ($('#eHere').onclick = () => {
      keep(); n.lat = NB.found.lat; n.lon = NB.found.lon; ptOf(n); n._how = "at the photo's location";
      unfollow(); if (mode3d) G3.centre(n._e, n._n); else { V.cx = n._e; V.cy = n._n; if (V.s < 0.5) V.s = 0.8; }
      sheetUi(); redraw();
    });
    $('#eF').onchange = addPhotos; $('#eCam').onchange = addPhotos;
    $('#eC').onclick = () => { const back = n.id; NB.edit = null; NB.pending = []; NB.found = null; NB.photoMsg = ''; back ? noteOpen(back) : sheet('list'); redraw(); };
    $('#eS').onclick = async () => {
      keep(); $('#eS').disabled = true; const { _how, _e, _n, ...clean } = n;
      const saved = await NB.store.save(clean, NB.pending); NB.edit = null; NB.pending = []; NB.found = null; NB.photoMsg = '';
      await nbRefresh(); noteOpen(saved.id); nbSync();
    };
    const urls = [...await thumbs(n.photos || []), ...NB.pending.map(p => URL.createObjectURL(p.blob))];
    $('#ePh') && ($('#ePh').innerHTML = urls.map(u => (u ? `<img src="${u}" alt="">` : '')).join(''));
  }
}

/* ---------- 3D ---------- */
const G3 = (() => {
  const c = $('#gl'); let gl = null, prog, meshes = [], last = null, cam = { yaw: 0, pitch: 0.75, dist: 3000, tx: 0, ty: 0, tz: 0 }, ex = 1, o = [0, 0], zMid = 0, U;
  const VS = `#version 300 es
  in vec3 p; in vec2 uv; uniform mat4 M; out vec2 v; out float fz;
  void main(){ v = uv; gl_Position = M * vec4(p, 1.0); fz = gl_Position.w; }`;
  const FS = `#version 300 es
  precision highp float; in vec2 v; in float fz; uniform sampler2D t; uniform vec4 col; uniform float far; out vec4 o;
  void main(){ vec4 c = col.a > 0.0 ? col : texture(t, v); float fog = clamp((fz - far * 0.55) / (far * 0.6), 0.0, 0.6); o = vec4(mix(c.rgb, vec3(0.063,0.075,0.067), fog), 1.0); }`;
  function init() {
    gl = c.getContext('webgl2', { antialias: true }); if (!gl) return false;
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    U = { M: gl.getUniformLocation(prog, 'M'), col: gl.getUniformLocation(prog, 'col'), far: gl.getUniformLocation(prog, 'far') };
    return true;
  }
  /** A square's picture as its texture; plain grey until the picture has arrived. */
  function fillTex(tex, s) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (s.img.complete && s.img.naturalWidth) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s.img); gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
    else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 124, 116, 255])); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  function texArrived(s) { const m = meshes.find(x => x.sq === s); if (m && gl) { fillTex(m.tex, s); draw(); } }
  async function build() {
    await loadHeights(); busy('Building the 3D model…'); await new Promise(r => setTimeout(r, 30));
    for (const m of meshes) { gl.deleteVertexArray(m.vao); gl.deleteTexture(m.tex); }
    meshes = [];
    // About 2.5 million points at most, so an iPad keeps it smooth.
    const st = Math.max(1, Math.ceil(Math.sqrt(SQS.length * 1e6 / 2.5e6)));
    const [x0, y0, x1, y1] = bbox; o = [(x0 + x1) / 2, (y0 + y1) / 2];
    let lo = Infinity, hi = -Infinity; for (const s of SQS) for (let i = 0; i < s.h.length; i += 97) { const v = s.h[i]; if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    zMid = (lo + hi) / 2;
    const byKey = new Map(SQS.map(q => [`${q.left}_${q.top}`, q]));
    for (const s of SQS) {
      // Rows and columns every st metres, plus one more taken from the next square east / south, so neighbours join.
      const east = byKey.get(`${s.left + 1000}_${s.top}`), south = byKey.get(`${s.left}_${s.top - 1000}`), se = byKey.get(`${s.left + 1000}_${s.top - 1000}`);
      const ax = []; for (let g = 0; g < s.n; g += st) ax.push(g);
      const cols = [...ax, ...(east ? [s.n] : [])], rows = [...ax, ...(south ? [s.n] : [])];
      const hAt = (gr, gc) => { const q = gr >= s.n ? (gc >= s.n ? se : south) : gc >= s.n ? east : s; if (!q || !q.h) return NaN; return q.h[(gr % s.n) * s.n + (gc % s.n)]; };
      const nc = cols.length, nr = rows.length, pos = new Float32Array(nc * nr * 3), uv = new Float32Array(nc * nr * 2), ok = new Uint8Array(nc * nr);
      for (let r = 0; r < nr; r++) for (let q = 0; q < nc; q++) {
        const gr = rows[r], gc = cols[q], h = hAt(gr, gc), i = r * nc + q;
        ok[i] = h === h ? 1 : 0;
        pos[i * 3] = s.left + gc + 0.5 - o[0]; pos[i * 3 + 1] = ((h === h ? h : lo) - zMid) * ex; pos[i * 3 + 2] = -(s.top - gr - 0.5 - o[1]);
        uv[i * 2] = Math.min(1, (gc + 0.5) / s.n); uv[i * 2 + 1] = Math.min(1, (gr + 0.5) / s.n);
      }
      const n = nc;
      const idx = [];
      for (let r = 0; r < nr - 1; r++) for (let q = 0; q < nc - 1; q++) { const i = r * n + q; if (ok[i] && ok[i + 1] && ok[i + n] && ok[i + n + 1]) idx.push(i, i + n, i + 1, i + 1, i + n, i + n + 1); }
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      const buf = (data, loc, k) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); const L = gl.getAttribLocation(prog, loc); gl.enableVertexAttribArray(L); gl.vertexAttribPointer(L, k, gl.FLOAT, false, 0, 0); };
      buf(pos, 'p', 3); buf(uv, 'uv', 2);
      const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      fillTex(tex, s);
      meshes.push({ vao, tex, count: idx.length, sq: s });
    }
    cam.dist = Math.max(x1 - x0, y1 - y0) * 1.1; cam.tx = 0; cam.tz = 0; cam.ty = 0;
    busy(null);
  }
  const mul = (A, B) => { const o = new Float32Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += A[k * 4 + j] * B[i * 4 + k]; o[i * 4 + j] = s; } return o; };
  function matrix() {
    const asp = W / H, fov = 0.9, near = Math.max(1, cam.dist / 200), far = cam.dist * 6, t = 1 / Math.tan(fov / 2);
    const P = new Float32Array([t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const eye = [cam.tx + cam.dist * cp * sy, cam.ty + cam.dist * sp, cam.tz + cam.dist * cp * cy];
    const fwd = [cam.tx - eye[0], cam.ty - eye[1], cam.tz - eye[2]], fl = Math.hypot(...fwd); fwd.forEach((v, i) => (fwd[i] = v / fl));
    const rt = [-fwd[2], 0, fwd[0]], rl = Math.hypot(...rt); rt.forEach((v, i) => (rt[i] = v / rl));
    const upv = [rt[1] * fwd[2] - rt[2] * fwd[1], rt[2] * fwd[0] - rt[0] * fwd[2], rt[0] * fwd[1] - rt[1] * fwd[0]];
    const Vm = new Float32Array([rt[0], upv[0], -fwd[0], 0, rt[1], upv[1], -fwd[1], 0, rt[2], upv[2], -fwd[2], 0,
      -(rt[0] * eye[0] + rt[1] * eye[1] + rt[2] * eye[2]), -(upv[0] * eye[0] + upv[1] * eye[1] + upv[2] * eye[2]), fwd[0] * eye[0] + fwd[1] * eye[1] + fwd[2] * eye[2], 1]);
    last = { eye, fwd, rt, upv, t, asp };
    return { M: mul(P, Vm), far };
  }
  function draw() {
    if (!gl || !mode3d) return;
    gl.viewport(0, 0, c.width, c.height); gl.clearColor(0.063, 0.075, 0.067, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    gl.useProgram(prog); const { M, far } = matrix(); gl.uniformMatrix4fv(U.M, false, M); gl.uniform1f(U.far, far); gl.uniform4f(U.col, 0, 0, 0, 0);
    for (const m of meshes) { gl.bindVertexArray(m.vao); gl.bindTexture(gl.TEXTURE_2D, m.tex); gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0); }
    { const mm = measureMesh(); if (mm) solid(mm, 0.86, 0.76, 0.59); }
    overlay(M);
  }
  /** Names and your position drawn flat over the model, where their ground points land on screen. */
  function overlay(M) {
    const g = $('#ov3').getContext('2d'); g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, W, H);
    const fov = 0.9, k = H / (2 * Math.tan(fov / 2));
    const proj = (e, n, h) => {
      const x = e - o[0], y = (h - zMid) * ex, z = -(n - o[1]);
      const cx = M[0] * x + M[4] * y + M[8] * z + M[12], cy = M[1] * x + M[5] * y + M[9] * z + M[13], cw = M[3] * x + M[7] * y + M[11] * z + M[15];
      if (cw <= 1) return null;
      return [(cx / cw * 0.5 + 0.5) * W, (1 - (cy / cw * 0.5 + 0.5)) * H, k / cw, x, y, z];
    };
    // Hidden when the terrain rises above the line from the eye to the point.
    const hidden = (x, y, z) => {
      const { eye } = last;
      for (let t = 0.04; t < 0.97; t += 0.03) {
        const px = eye[0] + (x - eye[0]) * t, py = eye[1] + (y - eye[1]) * t, pz = eye[2] + (z - eye[2]) * t, h = heightAt(px + o[0], o[1] - pz);
        if (h === h && (h - zMid) * ex > py + 1) return true;
      }
      return false;
    };
    labels.drawn3 = labelsWith(g, p => {
      const h = heightAt(p.e, p.n); if (h !== h) return null;
      const q = proj(p.e, p.n, h); if (!q) return null;
      return [q[0], q[1], q[2], () => hidden(q[3], q[4], q[5])];
    });
    if (GPS.pos) {
      const h = heightAt(GPS.pos.e, GPS.pos.n), q = h === h && proj(GPS.pos.e, GPS.pos.n, h);
      if (q) {
        let a = null;
        if (GPS.head != null) { const f = proj(GPS.pos.e + Math.sin(GPS.head * D) * 30, GPS.pos.n + Math.cos(GPS.head * D) * 30, h); if (f) a = Math.atan2(f[1] - q[1], f[0] - q[0]); }
        youDot(g, q[0], q[1], Math.max(8, GPS.pos.acc * q[2]), a);
      }
    }
  }
  /** The ground point under a screen point (E, N), by stepping along the view ray until it goes below the terrain. */
  function pick(x, y) {
    if (!last) return null;
    const { eye, fwd, rt, upv, t, asp } = last, nx = (x / W) * 2 - 1, ny = 1 - (y / H) * 2;
    const d = [0, 1, 2].map(k => fwd[k] + rt[k] * nx * asp / t + upv[k] * ny / t), l = Math.hypot(...d); d.forEach((v, k) => (d[k] = v / l));
    const below = p => { const h = heightAt(p[0] + o[0], o[1] - p[2]); return h === h && p[1] <= (h - zMid) * ex; };
    const stp = Math.max(0.5, cam.dist / 1500); let a = 0, prev = null;
    for (let k = 0; k < 6000; k++, a += stp) {
      const p = eye.map((v, i) => v + d[i] * a);
      if (below(p)) {
        let lo2 = Math.max(0, a - stp), hi2 = a;   // refine between the last point above and the first below
        for (let j = 0; j < 20; j++) { const m = (lo2 + hi2) / 2; if (below(eye.map((v, i) => v + d[i] * m))) hi2 = m; else lo2 = m; }
        const q = eye.map((v, i) => v + d[i] * hi2); return [q[0] + o[0], o[1] - q[2]];
      }
      prev = p;
    }
    return null;
  }
  /** A flat ribbon on the ground along the measured line, and a post at each point. */
  function measureMesh() {
    const p = MEAS.pts; if (!p.length) return null;
    const lift = cam.dist / 500, w = cam.dist / 450, tri = [];
    const at = (e, n) => { const h = heightAt(e, n); return [e - o[0], ((h === h ? h : zMid) - zMid) * ex + lift, -(n - o[1])]; };
    for (let i = 1; i < p.length; i++) {
      const [e0, n0] = p[i - 1], [e1, n1] = p[i], L = Math.hypot(e1 - e0, n1 - n0) || 1, k = Math.max(1, Math.ceil(L / Math.max(1, cam.dist / 300)));
      const px = -(n1 - n0) / L * w / 2, py = (e1 - e0) / L * w / 2;
      for (let j = 0; j < k; j++) {
        const a = j / k, b = (j + 1) / k, A = [e0 + (e1 - e0) * a, n0 + (n1 - n0) * a], B = [e0 + (e1 - e0) * b, n0 + (n1 - n0) * b];
        const A1 = at(A[0] + px, A[1] + py), A2 = at(A[0] - px, A[1] - py), B1 = at(B[0] + px, B[1] + py), B2 = at(B[0] - px, B[1] - py);
        tri.push(...A1, ...A2, ...B1, ...B1, ...A2, ...B2);
      }
    }
    for (const [e, n] of p) {
      const [x, y, z] = at(e, n), L = cam.dist / 40, q = cam.dist / 300;
      tri.push(x - q, y, z, x + q, y, z, x - q, y + L, z, x + q, y, z, x + q, y + L, z, x - q, y + L, z, x, y, z - q, x, y, z + q, x, y + L, z - q, x, y, z + q, x, y + L, z + q, x, y + L, z - q);
    }
    return new Float32Array(tri);
  }
  function solid(pts, r, g, b) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); const bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf); gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STREAM_DRAW);
    const Lp = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(Lp); gl.vertexAttribPointer(Lp, 3, gl.FLOAT, false, 0, 0);
    gl.uniform4f(U.col, r, g, b, 1); gl.drawArrays(gl.TRIANGLES, 0, pts.length / 3); gl.deleteBuffer(bf); gl.deleteVertexArray(vao);
  }
  async function enter() {
    if (!gl && !init()) { card('<b>3D is not available</b><p>This browser has WebGL 2 turned off.</p>'); return false; }
    c.style.display = 'block'; $('#ov3').style.display = 'block'; resize();
    if (!meshes.length) await build();
    if (GPS.follow && GPS.pos) { centre(GPS.pos.e, GPS.pos.n); cam.dist = Math.min(cam.dist, 1500); }
    draw(); return true;
  }
  function leave() { c.style.display = 'none'; $('#ov3').style.display = 'none'; }
  // Touch: one finger turns the view, two pinch (zoom) and move (pan).
  const pts = new Map(); let pinch = null, tap = null;
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); pinch = null; tap = pts.size === 1 ? { x: e.clientX, y: e.clientY, moved: false } : null; longPress(tap, () => pick(e.clientX, e.clientY)); });
  c.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return; const [px, py] = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) { tap.moved = true; clearTimeout(longT); }
    if (pts.size === 1 && tap && !tap.moved) return;
    unfollow();
    if (pts.size === 1) { cam.yaw -= (e.clientX - px) * 0.006; cam.pitch = clamp(cam.pitch + (e.clientY - py) * 0.005, 0.08, 1.5); draw(); }
    else if (pts.size === 2) {
      const [[ax, ay], [bx, by]] = [...pts.values()], mx = (ax + bx) / 2, my = (ay + by) / 2, d = Math.hypot(ax - bx, ay - by);
      if (pinch) {
        cam.dist = clamp(cam.dist * pinch.d / d, 30, 40000);
        const k = cam.dist / H, dx = (mx - pinch.mx) * k, dy = (my - pinch.my) * k, cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
        cam.tx -= dx * cy + dy * sy; cam.tz -= -dx * sy + dy * cy; draw();
      }
      pinch = { mx, my, d };
    }
  });
  const up = e => { clearTimeout(longT); if (tap && !tap.moved && pts.size === 1 && e.type === 'pointerup' && !longFired) { const nh = (labels.drawn3 || []).find(p => p.note && !p.editing && e.clientX >= p._box[0] - 6 && e.clientX <= p._box[2] + 6 && e.clientY >= p._box[1] - 14 && e.clientY <= p._box[3] + 6); if (nh) noteOpen(nh.note.id); else { const g = pick(e.clientX, e.clientY); if (g) (NB.edit && sheetView === 'edit' ? noteMove(g[0], g[1]) : tapGround(g[0], g[1])); } } pts.delete(e.pointerId); if (pts.size < 2) pinch = null; tap = null; };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  c.addEventListener('wheel', e => { e.preventDefault(); unfollow(); cam.dist = clamp(cam.dist * Math.exp(e.deltaY * 0.0015), 30, 40000); draw(); }, { passive: false });
  /** The view turns around your position: the model's centre moves to it. */
  function centre(e, n) { if (!meshes.length) return; const h = heightAt(e, n); cam.tx = e - o[0]; cam.tz = -(n - o[1]); if (h === h) cam.ty = (h - zMid) * ex; }
  return { enter, leave, draw, pick, centre, texArrived, exag: v => { ex = v; meshes = []; } };
})();
// The button names the view it switches to: 3D on the map, 2D in the model. Measuring carries over.
const viewBtn = () => { $('#scale').hidden = mode3d; $('#b3d').textContent = mode3d ? '2D' : '3D'; $('#b3d').setAttribute('aria-label', mode3d ? 'Back to the map' : '3D model'); };
$('#b3d').onclick = async () => {
  mode3d = !mode3d; cv.style.display = mode3d ? 'none' : 'block';
  if (mode3d) { if (!(await G3.enter())) { mode3d = false; cv.style.display = 'block'; } }
  else { G3.leave(); draw(); }
  viewBtn();
};

/* ---------- offline: keep the package in this browser ---------- */
const packFiles = () => [`p/${meta.slug}/meta.json`, ...meta.squares.flatMap(s => [`p/${meta.slug}/${s.tex}`, `p/${meta.slug}/${s.h}`])];
async function savedUi() {
  const c = await caches.open(`pk-${meta.slug}`), have = await Promise.all(packFiles().map(f => c.match(f)));
  const kept = have.every(Boolean); $('#bSave').setAttribute('aria-pressed', kept); $('#bSave').dataset.kept = kept ? '1' : '';
  return kept;
}
$('#bSave').onclick = async () => {
  if ($('#bSave').dataset.kept) return card(`<b>Kept on this device</b><p>This area opens without a connection, from this address or the Home Screen.</p><div class="row"><button class="btn alt" id="forget">Remove from this device</button></div>`) || ($('#forget').onclick = async () => { await caches.delete(`pk-${meta.slug}`); savedUi(); card('<b>Removed</b><p>It still opens online.</p>'); });
  const files = packFiles(), c = await caches.open(`pk-${meta.slug}`); let done = 0, bytes = 0;
  try {
    for (const f of files) {
      busy(`Keeping for offline use… ${Math.round(done / files.length * 100)}%`);
      const r = await fetch(f, { cache: 'reload' }); if (!r.ok) throw new Error(f);
      const b = await r.clone().arrayBuffer(); bytes += b.byteLength; await c.put(f, r); done++;
    }
    try { await navigator.storage?.persist?.(); } catch {}
    busy(null); savedUi(); card(`<b>Kept for offline use</b><p>${(bytes / 1e6).toFixed(0)} MB on this device. It now opens without a connection.</p>`);
  } catch { busy(null); card('<b>Could not keep it</b><p>The connection dropped or the device is out of space. Try again on Wi-Fi.</p>'); }
};
