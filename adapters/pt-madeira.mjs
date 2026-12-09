// Madeira and Porto Santo: the regional terrain models of the Direção Regional do Ordenamento do
// Território (DROTe), served by its GeoServer as WCS. Nothing to download first: each map tile is asked
// for directly (already in Web Mercator, 256 × 256), decoded and kept. The elevation layers are found
// at start from the server's own list, and the finest one covering a tile is used.
import { readTiff } from '../lib/tiff.mjs';
import { tileBounds } from '../lib/geo.mjs';
import { terrariumPNG } from '../lib/png.mjs';
import { getStoreFor } from '../lib/store.mjs';

const BASE = () => (process.env.MADEIRA_GEOSERVER || 'https://geoservices.madeira.gov.pt/geoserver').replace(/\/$/, '');
const BOX = [-17.4, 32.35, -16.2, 33.2];                 // Madeira, Porto Santo, Desertas
const ELEV = /(mdt|modelo[\s_-]*digital[\s_-]*(do[\s_-]*)?terreno|terreno|dtm|altimetr|eleva)/i;
const NOT = /(declive|exposi|hipsom|sombr|hillshade|relevo|batim|curva|contour|aspect|slope)/i;
const R = 6378137, mx = lon => lon * Math.PI / 180 * R, my = lat => R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));

let layers = null, layersT = 0, layersErr = null, inflight = 0;
const waiting = [];
const slot = async () => { if (inflight >= 4) await new Promise(r => waiting.push(r)); inflight++; };
const release = () => { inflight--; const n = waiting.shift(); if (n) n(); };

const tag = (xml, name) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'g'))].map(m => m[1].trim());

// Workspaces the regional catalogues name for terrain models; each has its own WCS address.
const WORKSPACES = () => (process.env.MADEIRA_WORKSPACES || 'EL_modelodigitalterreno_madeira10m,EL_modelodigitalterreno_madeira5m,EL_mdt_madeira5m,EL_mdt_madeira10m,EL_mdt_portosanto5m,EL_mdt_portosanto10m,EL_modelodigitalterreno_portosanto5m,EL_modelodigitalterreno_portosanto10m').split(',').map(x => x.trim()).filter(Boolean);
let debugDir = null;              // set by diagnose(): raw answers are saved there

/** Coverages in one WCS capabilities answer (1.0.0 or 2.0.x), as { name, label, box }. */
function parseCaps(xml) {
  const out = [];
  for (const brief of tag(xml, 'CoverageOfferingBrief')) {           // WCS 1.0.0
    const pos = tag(brief, 'pos').map(p => p.split(/\s+/).map(Number));
    if (pos.length < 2) continue;
    out.push({ name: tag(brief, 'name')[0] || '', label: tag(brief, 'label')[0] || '', box: [Math.min(pos[0][0], pos[1][0]), Math.min(pos[0][1], pos[1][1]), Math.max(pos[0][0], pos[1][0]), Math.max(pos[0][1], pos[1][1])], v: '1.0.0' });
  }
  for (const sum of tag(xml, 'CoverageSummary')) {                   // WCS 2.0.x
    const lo = (tag(sum, 'LowerCorner')[0] || '').split(/\s+/).map(Number), hi = (tag(sum, 'UpperCorner')[0] || '').split(/\s+/).map(Number);
    if (lo.length < 2 || hi.length < 2) continue;
    out.push({ name: tag(sum, 'CoverageId')[0] || '', label: tag(sum, 'Title')[0] || '', box: [lo[0], lo[1], hi[0], hi[1]], v: '2.0.1' });
  }
  return out.filter(c => c.name && c.box.every(Number.isFinite));
}

async function caps(url, label) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const xml = await r.text();
  if (debugDir) { const fs = await import('node:fs'); fs.mkdirSync(debugDir, { recursive: true }); fs.writeFileSync(`${debugDir}/${label}.xml`, xml); }
  return { ok: r.ok, status: r.status, xml };
}

/** The server's elevation layers: [{ name, label, res, box, url }], finest first. Looks in the main list, then in
 *  each terrain workspace's own WCS. Cached for 6 hours; the last list that worked is kept for when the server is down. */
async function findLayers() {
  if (layers && Date.now() - layersT < 6 * 3600e3) return layers;
  const store = await getStoreFor('madeira'), found = [], notes = [];
  const take = (list, url, ws) => {
    for (const c of list) {
      const text = `${ws || ''} ${c.name} ${c.label}`;
      if (!(ELEV.test(text) || /mdt|terreno/i.test(ws || '')) || NOT.test(`${c.name} ${c.label}`)) continue;
      if (c.box[0] > BOX[2] || c.box[2] < BOX[0] || c.box[1] > BOX[3] || c.box[3] < BOX[1]) continue;
      if (found.some(f => f.name === c.name && f.url === url)) continue;
      const m = text.match(/(\d+(?:[.,]\d+)?)\s*m(?![a-z])/i);
      found.push({ name: c.name, label: c.label, res: m ? Number(m[1].replace(',', '.')) : 10, box: c.box, url, v: c.v });
    }
  };
  try {
    for (const v of ['1.0.0', '2.0.1']) {
      try { const r = await caps(`${BASE()}/ows?service=WCS&version=${v}&request=GetCapabilities`, `main-${v}`); const l = parseCaps(r.xml); notes.push(`main list (WCS ${v}): ${r.status}, ${l.length} layers`); take(l, `${BASE()}/wcs`); }
      catch (e) { notes.push(`main list (WCS ${v}): ${e.message}`); }
      if (found.length) break;
    }
    for (const ws of WORKSPACES()) {
      if (found.some(f => f.url.includes(`/${ws}/`))) continue;
      for (const v of ['1.0.0', '2.0.1']) {
        try {
          const r = await caps(`${BASE()}/${ws}/wcs?service=WCS&version=${v}&request=GetCapabilities`, `${ws}-${v}`);
          const l = r.ok ? parseCaps(r.xml) : []; notes.push(`${ws} (WCS ${v}): ${r.status}, ${l.length} layers`);
          const before = found.length; take(l, `${BASE()}/${ws}/wcs`, ws);
          if (found.length > before) break;
        } catch (e) { notes.push(`${ws} (WCS ${v}): ${e.message}`); }
      }
    }
    lastNotes = notes;
    if (!found.length) throw new Error('No terrain model found on the Madeira server');
    layers = found.sort((a, b) => a.res - b.res); layersT = Date.now(); layersErr = null;
    await store.setJSON('layers', { layers, t: layersT });
  } catch (e) {
    layersErr = e.message; lastNotes = notes;
    const old = await store.getJSON('layers');
    if (old && old.layers.every(l => l.url)) { layers = old.layers; layersT = Date.now() - 5.5 * 3600e3; }
    else throw e;
  }
  return layers;
}
let lastNotes = [];

/** The server may send a different box than asked (it trims to where its model ends) or another size: when the
 *  answer says where it lies, each pixel of the asked 256 × 256 box is read from there (bilinear), else NaN. */
function fitToBox(t, b) {
  const ok = t.x0 != null && Number.isFinite(t.x0) && t.rx > 0 && t.ry > 0 && (t.epsg == null || t.epsg === 3857 || t.epsg === 900913);
  if (!ok) { if (t.w === 256 && t.h === 256) return t.z; throw new Error(`Madeira server sent ${t.w}×${t.h} without saying where it lies`); }
  const out = new Float32Array(256 * 256), rx = (b[2] - b[0]) / 256, ry = (b[3] - b[1]) / 256, at = (c, r) => (c < 0 || r < 0 || c >= t.w || r >= t.h ? NaN : t.z[r * t.w + c]);
  for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) {
    const X = b[0] + (c + 0.5) * rx, Y = b[3] - (r + 0.5) * ry;
    const fx = (X - t.x0) / t.rx - 0.5, fy = (t.y0 - Y) / t.ry - 0.5, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    if (fx < -0.5 || fy < -0.5 || fx > t.w - 0.5 || fy > t.h - 0.5) { out[r * 256 + c] = NaN; continue; }
    const a = at(i, j), b1 = at(i + 1, j), c1 = at(i, j + 1), d = at(i + 1, j + 1);
    out[r * 256 + c] = a === a && b1 === b1 && c1 === c1 && d === d ? (a * (1 - u) + b1 * u) * (1 - v) + (c1 * (1 - u) + d * u) * v : at(Math.round(fx), Math.round(fy));
  }
  return out;
}

/** Asks for one coverage over a Web Mercator box, 256 × 256, as GeoTIFF. Returns the heights (NaN for no data). */
async function getCoverage(layer, b, interp = true) {
  let q;
  if (layer.v === '2.0.1') {
    // WCS 2.0: subset and output in Web Mercator (GeoServer's CRS extension), scaled to 256 × 256.
    q = new URLSearchParams({ service: 'WCS', version: '2.0.1', request: 'GetCoverage', coverageId: layer.name, format: 'image/tiff', subsettingCrs: 'http://www.opengis.net/def/crs/EPSG/0/3857', outputCrs: 'http://www.opengis.net/def/crs/EPSG/0/3857', scaleSize: 'i(256),j(256)' });
    q.append('subset', `X(${b[0]},${b[2]})`); q.append('subset', `Y(${b[1]},${b[3]})`);
    if (interp) q.set('interpolation', 'http://www.opengis.net/def/interpolation/OGC/1/linear');
  } else {
    q = new URLSearchParams({ service: 'WCS', version: '1.0.0', request: 'GetCoverage', coverage: layer.name, crs: 'EPSG:3857', response_crs: 'EPSG:3857', bbox: b.join(','), width: '256', height: '256', format: 'GeoTIFF' });
    if (interp) q.set('interpolation', 'bilinear');
  }
  await slot();
  try {
    const r = await fetch(`${layer.url || BASE() + '/wcs'}?${q}`, { signal: AbortSignal.timeout(30000) });
    const type = r.headers.get('content-type') || '', buf = new Uint8Array(await r.arrayBuffer());
    if (!r.ok || !/tiff|octet/.test(type)) {
      const msg = new TextDecoder().decode(buf.subarray(0, 400)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (debugDir) { const fs = await import('node:fs'); fs.mkdirSync(debugDir, { recursive: true }); fs.writeFileSync(`${debugDir}/getcoverage-error.txt`, `${layer.url}?${q}\n\n${new TextDecoder().decode(buf)}`); }
      if (interp && /interpol/i.test(msg)) return getCoverage(layer, b, false);
      throw new Error(`Madeira server: ${msg || r.status}`);
    }
    if (debugDir) { const fs = await import('node:fs'); fs.mkdirSync(debugDir, { recursive: true }); if (!fs.existsSync(`${debugDir}/sample.tif`)) fs.writeFileSync(`${debugDir}/sample.tif`, buf); }
    const t = readTiff(buf, { needGeo: false });
    for (let i = 0; i < t.z.length; i++) { const v = t.z[i]; if (!(v > -500 && v < 7000)) t.z[i] = NaN; }
    return fitToBox(t, b);
  } finally { release(); }
}

export default {
  id: 'pt-madeira',
  name: 'Madeira · DROTe terrain model',
  attribution: '© DROTe – Direção Regional do Ordenamento do Território, Região Autónoma da Madeira',
  licence: 'regional open service',
  surfaces: ['dtm'],
  resolution: '5–10 m (regional terrain model)',
  minZoom: 9,
  maxZoom: 15,
  needsPrepare: false,

  covers([w, s, e, n]) { return w < BOX[2] && e > BOX[0] && s < BOX[3] && n > BOX[1]; },

  async status() {
    try {
      const l = await findLayers(), rs = [...new Set(l.map(x => x.res))].sort((a, b) => a - b);
      return { ready: true, resolution: `${rs.length > 1 ? `${rs[0]}–${rs[rs.length - 1]}` : rs[0]} m (regional terrain model)`, layers: l.map(x => `${x.label || x.name} (${x.res} m)`) };
    }
    catch (e) { return { ready: false, message: `The Madeira terrain service could not be reached (${e.message}). The coarse global terrain is shown.` }; }
  },

  /** One Web Mercator tile from the finest layer covering it (the others fill its gaps). */
  async tile(surf, z, x, y) {
    if (surf !== 'dtm' || z < this.minZoom) return { status: 'outside' };
    const [w, s, e, n] = tileBounds(z, x, y);
    if (!this.covers([w, s, e, n])) return { status: 'outside' };
    const tiles = await getStoreFor('tiles'), key = `madeira2/${z}/${x}/${y}`, hit = await tiles.getBytes(key);
    if (hit) return { status: 'ok', png: hit };
    const use = (await findLayers()).filter(l => l.box[0] < e && l.box[2] > w && l.box[1] < n && l.box[3] > s);
    if (!use.length) return { status: 'missing' };
    const b = [mx(w), my(s), mx(e), my(n)];
    let out = null;
    for (const l of use) {
      const zz = await getCoverage(l, b);
      if (!out) out = zz; else for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) out[i] = zz[i];
      if (!out.some(v => v !== v)) break;
    }
    const png = terrariumPNG(out);
    await tiles.setBytes(key, png);
    return { status: 'ok', png };
  },

  /** For `node local.mjs --test-madeira`: what was found, and one sample tile over Funchal. */
  async diagnose(dir) {
    debugDir = dir;
    console.log(`Server: ${BASE()}`);
    let l;
    try { l = await findLayers(); } finally { for (const n of lastNotes) console.log('  ' + n); if (dir) console.log(`Raw answers saved in ${dir}`); }
    for (const x of l) console.log(`  layer ${x.name}  "${x.label}"  ${x.res} m  WCS ${x.v}  ${x.url}`);
    if (layersErr) console.log(`  (using the last saved list: ${layersErr})`);
    const z = 13, lon = -16.91, lat = 32.65, n = 2 ** z;
    const tx = Math.floor((lon + 180) / 360 * n), ty = Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n);
    const [w, s, e, nn] = tileBounds(z, tx, ty), zz = await getCoverage(l[0], [mx(w), my(s), mx(e), my(nn)]);
    const v = [...zz].filter(a => a === a);
    console.log(`Sample tile over Funchal: ${v.length} of 65536 pixels with data, heights ${v.length ? Math.min(...v).toFixed(1) + '–' + Math.max(...v).toFixed(1) + ' m' : 'none'}`);
    if (v.length) console.log('Madeira works. Start the app with: node local.mjs');
  },
};
