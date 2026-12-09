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

/** The server's elevation layers: [{ name, label, res, box: [w,s,e,n] }], finest first. Cached for 6 hours. */
async function findLayers() {
  if (layers && Date.now() - layersT < 6 * 3600e3) return layers;
  const store = await getStoreFor('madeira');
  try {
    const r = await fetch(`${BASE()}/ows?service=WCS&version=1.0.0&request=GetCapabilities`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`Madeira server answered ${r.status}`);
    const xml = await r.text(), out = [];
    for (const brief of tag(xml, 'CoverageOfferingBrief')) {
      const name = tag(brief, 'name')[0] || '', label = tag(brief, 'label')[0] || '', text = `${name} ${label}`;
      if (!ELEV.test(text) || NOT.test(text)) continue;
      const pos = tag(brief, 'pos').map(p => p.split(/\s+/).map(Number));
      if (pos.length < 2 || pos.some(p => p.length < 2 || p.some(v => !Number.isFinite(v)))) continue;
      const box = [Math.min(pos[0][0], pos[1][0]), Math.min(pos[0][1], pos[1][1]), Math.max(pos[0][0], pos[1][0]), Math.max(pos[0][1], pos[1][1])];
      if (box[0] > BOX[2] || box[2] < BOX[0] || box[1] > BOX[3] || box[3] < BOX[1]) continue;
      const m = text.match(/(\d+(?:[.,]\d+)?)\s*m(?![a-z])/i);
      out.push({ name, label, res: m ? Number(m[1].replace(',', '.')) : 10, box });
    }
    if (!out.length) throw new Error('No terrain model found on the Madeira server');
    layers = out.sort((a, b) => a.res - b.res); layersT = Date.now(); layersErr = null;
    await store.setJSON('layers', { layers, t: layersT });
  } catch (e) {
    layersErr = e.message;
    const old = await store.getJSON('layers');          // the last list that worked
    if (old) { layers = old.layers; layersT = Date.now() - 5.5 * 3600e3; }
    else throw e;
  }
  return layers;
}

/** Asks for one coverage over a Web Mercator box, 256 × 256, as GeoTIFF. Returns the heights (NaN for no data). */
async function getCoverage(layer, b, interp = true) {
  const q = new URLSearchParams({ service: 'WCS', version: '1.0.0', request: 'GetCoverage', coverage: layer.name, crs: 'EPSG:3857', response_crs: 'EPSG:3857', bbox: b.join(','), width: '256', height: '256', format: 'GeoTIFF' });
  if (interp) q.set('interpolation', 'bilinear');
  await slot();
  try {
    const r = await fetch(`${BASE()}/wcs?${q}`, { signal: AbortSignal.timeout(30000) });
    const type = r.headers.get('content-type') || '', buf = new Uint8Array(await r.arrayBuffer());
    if (!r.ok || !/tiff|octet/.test(type)) {
      const msg = new TextDecoder().decode(buf.subarray(0, 400)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (interp && /interpol/i.test(msg)) return getCoverage(layer, b, false);
      throw new Error(`Madeira server: ${msg || r.status}`);
    }
    const t = readTiff(buf);
    if (t.w !== 256 || t.h !== 256) throw new Error(`Madeira server sent ${t.w}×${t.h}`);
    for (let i = 0; i < t.z.length; i++) { const v = t.z[i]; if (!(v > -500 && v < 7000)) t.z[i] = NaN; }
    return t.z;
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
    const tiles = await getStoreFor('tiles'), key = `madeira/${z}/${x}/${y}`, hit = await tiles.getBytes(key);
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
  async diagnose() {
    const l = await findLayers();
    console.log(`Server: ${BASE()}`);
    for (const x of l) console.log(`  layer ${x.name}  "${x.label}"  ${x.res} m  box ${x.box.map(v => v.toFixed(3)).join(',')}`);
    if (layersErr) console.log(`  (using the last saved list: ${layersErr})`);
    const z = 13, lon = -16.91, lat = 32.65, n = 2 ** z;
    const tx = Math.floor((lon + 180) / 360 * n), ty = Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n);
    const [w, s, e, nn] = tileBounds(z, tx, ty), zz = await getCoverage(l[0], [mx(w), my(s), mx(e), my(nn)]);
    const v = [...zz].filter(a => a === a);
    console.log(`Sample tile over Funchal: ${v.length} of 65536 pixels with data, heights ${v.length ? Math.min(...v).toFixed(1) + '–' + Math.max(...v).toFixed(1) + ' m' : 'none'}`);
  },
};
