// /api/field — an area packaged for the field viewer (an iPad or phone, offline, with GPS), and its publishing.
// The app builds a package square by square:
//   POST {plan: id}                         the area's 1 km squares: [{sq: "x_y", left, top, trees}], the package's slug
//   GET  ?id=&sq=x_y&surf=MDT|MDS&m=2       one square's 50 cm heights with an m-pixel margin from its neighbours,
//                                           Float32 little-endian, (2000 + 2m)² (NaN = no data)
//   PUT  ?id=&sq=x_y                        body: the square's relief picture (JPEG), saved in the package
//   POST {finish: id, meta}                 writes the 1 m heights, meta.json and the viewer; answers {dir, files, bytes}
//   POST {publish: true}                    sends every package and the viewer to the Netlify site (see README)
//   GET  ?status=1                          packages made, and whether publishing is set up
// Only when the app runs on your own computer: packages are written to data/field.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';
import { readSheet } from '../../lib/sheets.mjs';
import { toPT } from '../../lib/geo.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SQ = 2000, RES = 0.5;   // a square: 2000 × 2000 pixels of 50 cm
const fieldDir = () => path.resolve(process.env.LOCAL_STORE, 'field');
// The list of packages stays on this computer: the published site has no index, so its address alone shows nothing.
const PACKS = () => path.resolve(process.env.LOCAL_STORE, 'field-packs.json');
const slugOf = a => `${a.name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'area'}-${crypto.createHash('sha1').update(a.id).digest('hex').slice(0, 8)}`;

/** The area's squares with the sheets that cover them (one bare-earth sheet each, a with-trees one when loaded). */
async function squaresOf(area) {
  const sheets = await getStoreFor('sheets'), by = new Map();
  for (const u of area.cells.flatMap(c => c.units)) {
    const meta = await sheets.getJSON(`${u.coll}/${u.num}/meta`); if (!meta) continue;
    const item = (await sheets.getJSON(`${u.coll}/${u.num}/item`)) || {};
    // Which 1 km square: from the catalogue's square when known (a sheet cut short at the survey's edge has a raster
    // smaller than its square), else from the raster's middle.
    const half = Math.abs((meta.x0 / meta.rx) % 1) === 0.5, left = half ? meta.x0 - meta.rx / 2 : meta.x0, top = half ? meta.y0 + Math.abs(meta.ry) / 2 : meta.y0;
    const r = item.rect || [left, top - meta.h * Math.abs(meta.ry), left + meta.w * meta.rx, top];
    const sx = Math.floor((r[0] + r[2]) / 2000), sy = Math.floor((r[1] + r[3]) / 2000), key = `${sx}_${sy}`;
    const s = by.get(key) || { sq: key, left: sx * 1000, top: (sy + 1) * 1000, units: {} };
    s.units[u.coll.startsWith('MDS') ? 'MDS' : 'MDT'] = u; by.set(key, s);
  }
  return [...by.values()];
}

const cache = new Map();   // the last few sheets read, for neighbours' margins
async function sheetAt(squares, key, surf) {
  const s = squares.find(q => q.sq === key), u = s && (s.units[surf] || (surf === 'MDS' ? null : null)); if (!u) return null;
  const k = `${u.coll}/${u.num}`;
  if (!cache.has(k)) { cache.set(k, readSheet(await getStoreFor('sheets'), u.coll, u.num)); if (cache.size > 12) cache.delete(cache.keys().next().value); }
  return cache.get(k);
}

/** One square's 50 cm grid with an m-pixel margin taken from the neighbouring squares of the same area. */
async function squareGrid(squares, key, surf, m) {
  const [sx, sy] = key.split('_').map(Number), W = SQ + 2 * m, out = new Float32Array(W * W).fill(NaN);
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if ((dx || dy) && !m) continue;
    const sh = await sheetAt(squares, `${sx + dx}_${sy + dy}`, surf); if (!sh) continue;
    // Where this sheet's pixels land in the output (rows run north to south).
    const ox = Math.round((sh.left - sx * 1000) / RES) + m, oy = Math.round(((sy + 1) * 1000 - sh.top) / RES) + m;
    for (let r = Math.max(0, -oy); r < sh.h && oy + r < W; r++) {
      const c0 = Math.max(0, -ox), c1 = Math.min(sh.w, W - ox); if (c1 <= c0) continue;
      out.set(sh.z.subarray(r * sh.w + c0, r * sh.w + c1), (oy + r) * W + ox + c0);
    }
  }
  return out;
}

/** 1 m heights of a square (2 × 2 averages of the 50 cm grid) as 2 cm steps above a base: Uint16, 65535 = no data, deflated. */
function heights1m(z) {
  const n = SQ / 2, h = new Float32Array(n * n);
  let lo = Infinity;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    let s = 0, k = 0;
    for (const [i, j] of [[0, 0], [0, 1], [1, 0], [1, 1]]) { const v = z[(2 * r + i) * SQ + 2 * c + j]; if (v === v) { s += v; k++; } }
    h[r * n + c] = k ? s / k : NaN; if (k && s / k < lo) lo = s / k;
  }
  const base = Number.isFinite(lo) ? Math.floor(lo) : 0, q = new Uint16Array(n * n);
  for (let i = 0; i < q.length; i++) q[i] = h[i] === h[i] ? Math.min(65534, Math.round((h[i] - base) / 0.02)) : 65535;
  // Each row as differences from the row above: smoother numbers, much smaller once deflated.
  const d = new Uint16Array(q.length);
  for (let i = 0; i < q.length; i++) d[i] = i < n ? q[i] : (q[i] - q[i - n]) & 0xffff;
  return { base, step: 0.02, n, data: zlib.deflateSync(Buffer.from(d.buffer), { level: 9 }) };
}

/* Publishing: the field folder as one Netlify deploy (only changed files are uploaded). */
async function netlifyToken() {
  if (process.env.NETLIFY_AUTH_TOKEN) return process.env.NETLIFY_AUTH_TOKEN.trim();
  try { return (await fs.readFile(path.join(ROOT, '.netlify-token'), 'utf8')).trim(); } catch { return null; }
}
async function api(token, p, opt = {}) {
  const r = await fetch(`${process.env.NETLIFY_API || 'https://api.netlify.com/api/v1'}${p}`, { ...opt, headers: { Authorization: `Bearer ${token}`, ...(opt.headers || {}) }, signal: AbortSignal.timeout(600000) });
  if (!r.ok) throw new Error(`Netlify answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json();
}
async function walk(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p, base)); else if (!e.name.startsWith('.')) out.push(p);
  }
  return out;
}
async function publish() {
  const token = await netlifyToken();
  if (!token) return { error: 'Publishing is not set up yet: it needs a Netlify access token (see “Publish to the web” in the README).' };
  // A site of its own (not the app's site, which rebuilds from GitHub on every push and would drop the packages).
  const name = process.env.NETLIFY_FIELD_SITE || 'lidar-field', saved = path.join(ROOT, '.netlify-field-site');
  let siteId = null; try { siteId = (await fs.readFile(saved, 'utf8')).trim(); } catch {}
  let site = null;
  if (siteId) site = await api(token, `/sites/${siteId}`).catch(() => null);
  if (!site) site = (await api(token, `/sites?name=${encodeURIComponent(name)}&filter=all`)).find(s => s.name === name) || null;
  if (!site) {
    // First publish: make the site (Netlify names are shared by everyone, so a taken one gets a short suffix).
    for (const n of [name, `${name}-${crypto.randomBytes(3).toString('hex')}`]) { site = await api(token, '/sites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) }).catch(() => null); if (site) break; }
    if (!site) return { error: 'Could not make the Netlify site for the packages.' };
  }
  await fs.writeFile(saved, site.id);
  const dir = fieldDir(), files = {}, byHash = new Map();
  // Always the current viewer, so a fix reaches the iPad with the next publish (no need to remake the packages).
  await fs.mkdir(dir, { recursive: true });
  for (const f of await fs.readdir(path.join(ROOT, 'public', 'field'))) await fs.copyFile(path.join(ROOT, 'public', 'field', f), path.join(dir, f));
  for (const f of await walk(dir)) {
    const rel = '/' + path.relative(dir, f).split(path.sep).join('/'), sha = crypto.createHash('sha1').update(await fs.readFile(f)).digest('hex');
    files[rel] = sha; byHash.set(sha, f);
  }
  const dep = await api(token, `/sites/${site.id}/deploys`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files, title: 'LiDAR map field packages' }) });
  for (const sha of dep.required || []) {
    const f = byHash.get(sha), rel = '/' + path.relative(dir, f).split(path.sep).join('/');
    await api(token, `/deploys/${dep.id}/files${rel.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: await fs.readFile(f) });
  }
  return { ok: true, url: (site.ssl_url || site.url || '').replace(/^http:/, 'https:'), uploaded: (dep.required || []).length, files: Object.keys(files).length };
}

export default async req => {
  if (!process.env.LOCAL_STORE) return json({ error: 'Field packages are made by the app running on your own computer.' }, 400);
  const url = new URL(req.url), q = url.searchParams;
  const list = (await (await getStoreFor('areas')).getJSON('list')) || [];
  const dir = fieldDir();

  if (req.method === 'GET' && q.get('status')) {
    let packs = []; try { packs = JSON.parse(await fs.readFile(PACKS(), 'utf8')); } catch {}
    return json({ packs, publish: !!(await netlifyToken()), site: process.env.NETLIFY_FIELD_SITE || 'lidar-field' });
  }
  if (req.method === 'GET') {
    const area = list.find(a => a.id === q.get('id')); if (!area) return json({ error: 'no such area' }, 404);
    const squares = await squaresOf(area), m = Math.min(64, Math.max(0, +q.get('m') || 0));
    const z = await squareGrid(squares, q.get('sq'), q.get('surf') === 'MDS' ? 'MDS' : 'MDT', m);
    return new Response(Buffer.from(z.buffer), { headers: { 'Content-Type': 'application/octet-stream', 'X-Size': String(SQ + 2 * m) } });
  }
  if (req.method === 'PUT') {
    const area = list.find(a => a.id === q.get('id')); if (!area) return json({ error: 'no such area' }, 404);
    const sq = q.get('sq'); if (!/^-?\d+_-?\d+$/.test(sq)) return json({ error: 'bad square' }, 400);
    const pdir = path.join(dir, 'p', slugOf(area)); await fs.mkdir(pdir, { recursive: true });
    await fs.writeFile(path.join(pdir, `t_${sq}.jpg`), Buffer.from(await req.arrayBuffer()));
    return json({ ok: true });
  }
  const body = await req.json().catch(() => ({}));
  if (body.token) {
    // Saved for publishing only, readable by this user account alone; never sent back to the page.
    const t = String(body.token).trim(); if (!/^[A-Za-z0-9_\-]{20,200}$/.test(t)) return json({ error: 'That does not look like a Netlify access token.' }, 400);
    await fs.writeFile(path.join(ROOT, '.netlify-token'), t, { mode: 0o600 });
    return json({ ok: true });
  }
  if (body.publish) { try { return json(await publish()); } catch (e) { return json({ error: e.message }, 502); } }
  const area = list.find(a => a.id === (body.plan || body.finish)); if (!area) return json({ error: 'no such area' }, 404);
  const squares = await squaresOf(area), slug = slugOf(area);
  if (body.plan) return json({ slug, squares: squares.map(s => ({ sq: s.sq, left: s.left, top: s.top, trees: !!s.units.MDS })) });

  // finish: heights, meta, viewer, index
  const pdir = path.join(dir, 'p', slug); await fs.mkdir(pdir, { recursive: true });
  const out = [];
  for (const s of squares) {
    const z = await squareGrid(squares, s.sq, 'MDT', 0), h = heights1m(z);
    await fs.writeFile(path.join(pdir, `h_${s.sq}.bin`), h.data);
    out.push({ sq: s.sq, left: s.left, top: s.top, tex: `t_${s.sq}.jpg`, h: `h_${s.sq}.bin`, base: h.base, step: h.step, n: h.n });
  }
  // Names and geosites come with longitude/latitude; the viewer works in PT-TM06 metres.
  const m0 = body.meta || {}, r1 = v => Math.round(v * 10) / 10, pt = (lon, lat) => toPT(lon, lat).map(r1);
  const labels = (m0.labels || []).slice(0, 4000).map(l => { const [e, n] = pt(l.lon, l.lat); return { t: String(l.t).slice(0, 80), kind: l.kind, r: l.r, min: l.min, e, n }; });
  const geosites = (m0.geosites || []).slice(0, 500).map(g => { const [e, n] = pt(g.lon, g.lat); return { t: String(g.t).slice(0, 120), kind: g.kind, rel: g.rel, where: g.where, link: g.link, e, n, ring: g.area ? g.area.map(r => r.map(([lo, la]) => pt(lo, la))) : null }; });
  const meta = { v: 1, name: area.name, slug, made: new Date().toISOString(), crs: 'EPSG:3763', style: m0.style, real: m0.real || null, squares: out, labels, geosites };
  await fs.writeFile(path.join(pdir, 'meta.json'), JSON.stringify(meta));
  // The viewer at the site's root; the list of packages (kept here only).
  for (const f of await fs.readdir(path.join(ROOT, 'public', 'field'))) await fs.copyFile(path.join(ROOT, 'public', 'field', f), path.join(dir, f));
  let packs = []; try { packs = JSON.parse(await fs.readFile(PACKS(), 'utf8')); } catch {}
  packs = [{ slug, name: area.name, district: area.district || null, squares: out.length, made: meta.made }, ...packs.filter(p => p.slug !== slug)];
  await fs.writeFile(PACKS(), JSON.stringify(packs));
  let bytes = 0; for (const f of await fs.readdir(pdir)) bytes += (await fs.stat(path.join(pdir, f))).size;
  return json({ ok: true, dir: pdir, slug, bytes, squares: out.length });
};

export const config = { path: '/api/field' };
