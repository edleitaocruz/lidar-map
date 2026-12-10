// GET /api/geosites — the official geosites of Portugal, as one list of named points (with their outlines where published):
//  • mainland: LNEG's Geo-Sítios inventory (merged LNEG + Universidade do Minho), ArcGIS service on sig.lneg.pt
//  • Madeira and Porto Santo: geosites and geodiversity sites of the regional government (DRAAC/DROTe), GeoServer WFS
//  • Azores: geosites of the Azores UNESCO Global Geopark (regional government open data, CC BY 4.0), shapefile download
// Fetched once and kept for 30 days; each source is kept separately, so one being down never empties the others.
// ?refresh=1 fetches again. The first part of each source's raw answer is kept too (key raw-<source>) to check the parsing.
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';
import { unzip, readShp, readDbf, prjToLonLat, ringCentre, simplify } from '../../lib/geo-files.mjs';

const KEEP_DAYS = 30, UA = { 'User-Agent': 'LiDAR-map (personal use)' };
const LNEG = process.env.GEOSITES_LNEG || 'https://sig.lneg.pt/server/rest/services/Geositios/MapServer';
const MADEIRA = process.env.GEOSITES_MADEIRA || 'https://geoservices.madeira.gov.pt/geoserver/GE_Geossitios_RAM/wfs';
const AZORES = process.env.GEOSITES_AZORES || 'https://multimedia-idea.ambiente.azores.gov.pt/DadosAbertos/Geossitios_raa.zip';
export const CREDITS = {
  lneg: 'Geosites (mainland) © LNEG, Geo-Sítios inventory',
  madeira: 'Geosites (Madeira) © DRAAC, Região Autónoma da Madeira',
  azores: 'Geosites (Azores) © Governo dos Açores / Geoparque Açores, CC BY 4.0',
};

let raw = {};
async function get(url, src, as = 'json') {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  if (as === 'bytes') return new Uint8Array(await r.arrayBuffer());
  const t = await r.text();
  (raw[src] ||= []).push({ url, text: t.slice(0, 60000) });
  if (as === 'text') return t;
  try { return JSON.parse(t); } catch { throw new Error(`${new URL(url).host} did not send JSON`); }
}

/** A property by any of several names (case and accents ignored), or by the first name matching a pattern. */
const fold = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function prop(p, ...tests) {
  const keys = Object.keys(p || {});
  for (const t of tests) {
    const k = keys.find(k => (t instanceof RegExp ? t.test(fold(k)) : fold(k) === t) && p[k] != null && String(p[k]).trim() !== '');
    if (k) return typeof p[k] === 'string' ? p[k].trim() : p[k];
  }
  return null;
}
const nameOf = p => prop(p, 'denominacao', 'nome', 'name', 'designacao', /^nome_?geo/, /denomina/, /^nom/, /design/, /^geossit/, /^titulo/);
const relOf = p => prop(p, 'relevancia', /relevan/, /^nivel/, /^importan/);
const muniOf = p => prop(p, 'municipio', 'concelho', /municip/, /concelho/);
const islandOf = p => prop(p, 'ilha', /^ilha/, /island/);
const codeOf = p => prop(p, 'codigo', 'cod', 'code', /^cod/, /^ref/);
const linkOf = p => { const v = prop(p, 'link', /^url/, /link/, /ficha/); return v && /^https?:\/\//.test(v) ? v : null; };

/** Portugal is west of Greenwich and north of the equator: coordinates read the other way round are swapped back. */
const lonLat = c => (c[0] > 0 && c[1] < 0 ? [c[1], c[0]] : c[0] > 20 && c[1] > -40 && c[1] < -5 ? [c[1], c[0]] : c);
const r6 = v => Math.round(v * 1e6) / 1e6;
const cleanRings = (rings, tol = 0.00003) => rings.map(r => simplify(r.map(lonLat), tol).map(([x, y]) => [r6(x), r6(y)])).filter(r => r.length >= 4);
const ringsOf = g => !g ? [] : g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
function centreOf(g) {
  if (!g) return null;
  if (g.type === 'Point') return lonLat(g.coordinates);
  if (g.type === 'MultiPoint') return lonLat(g.coordinates[0]);
  const rs = ringsOf(g); return rs.length ? lonLat(ringCentre(rs)) : null;
}

/** Mainland: LNEG's points (with name, relevance, municipality and a link to the record) joined to their areas. */
async function lneg() {
  const q = '/query?where=1%3D1&outSR=4326&f=geojson&resultRecordCount=2000';
  const pts = await get(`${LNEG}/0${q}&outFields=*`, 'lneg');
  if (!Array.isArray(pts.features)) throw new Error(pts.error?.message || 'LNEG answer without features');
  let areas = [];
  try { areas = (await get(`${LNEG}/1${q}&outFields=*&maxAllowableOffset=0.00003&geometryPrecision=6`, 'lneg')).features || []; } catch {}
  const byId = new Map(), byName = new Map();
  for (const f of areas) {
    const rs = cleanRings(ringsOf(f.geometry)); if (!rs.length) continue;
    const id = prop(f.properties, 'idgeossitio', /^id/), nm = nameOf(f.properties);
    if (id != null) byId.set(String(id), rs); if (nm) byName.set(fold(nm), rs);
  }
  return pts.features.map(f => {
    const p = f.properties || {}, c = centreOf(f.geometry) || [+prop(p, 'x', 'longitude'), +prop(p, 'y', 'latitude')], name = nameOf(p);
    if (!name || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
    const id = prop(p, 'id', 'objectid');
    return { id: `lneg:${id}`, src: 'lneg', name, rel: relOf(p), muni: muniOf(p), dist: prop(p, 'distrito'), link: linkOf(p), lon: r6(c[0]), lat: r6(c[1]),
      area: byId.get(String(id)) || byName.get(fold(name)) || null };
  }).filter(Boolean);
}

/** Madeira: every feature type the regional WFS offers (geosites, geodiversity sites), as GeoJSON in latitude/longitude. */
async function madeira() {
  const caps = await get(`${MADEIRA}?service=WFS&version=2.0.0&request=GetCapabilities`, 'madeira', 'text');
  const types = [...caps.matchAll(/<(?:wfs:)?FeatureType\b[\s\S]*?<(?:wfs:)?Name>([^<]+)<\/(?:wfs:)?Name>(?:[\s\S]*?<(?:wfs:)?Title>([^<]*)<)?/g)].map(m => ({ name: m[1].trim(), title: (m[2] || '').trim() }));
  if (!types.length) throw new Error('Madeira WFS lists no layers');
  const out = [];
  for (const t of types) {
    const j = await get(`${MADEIRA}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${encodeURIComponent(t.name)}&outputFormat=application/json&srsName=EPSG:4326&count=5000`, 'madeira');
    const short = t.name.replace(/^.*:/, ''), kind = /divers/i.test(short + ' ' + t.title) && !/geoss/i.test(short) ? 'geodiversity site' : 'geosite';
    (j.features || []).forEach((f, i) => {
      const p = f.properties || {}, name = nameOf(p), c = centreOf(f.geometry); if (!name || !c) return;
      const rs = cleanRings(ringsOf(f.geometry)), code = codeOf(p);
      out.push({ id: `madeira:${t.name}:${f.id || code || i}`, src: 'madeira', kind, name, code, rel: relOf(p), muni: muniOf(p), link: linkOf(p), lon: r6(c[0]), lat: r6(c[1]), area: rs.length ? rs : null });
    });
  }
  return out;
}

/** Azores: the Geopark's geosite boundaries, from the regional open-data shapefile (in UTM 25N/26N or lat/lon). */
async function azores() {
  const files = unzip(await get(AZORES, 'azores', 'bytes')), out = [];
  raw.azores = [{ url: AZORES, text: 'zip: ' + Object.keys(files).join(', ') }];
  for (const shp of Object.keys(files).filter(n => /\.shp$/i.test(n))) {
    const base = shp.slice(0, -4), find = ext => files[Object.keys(files).find(n => n.toLowerCase() === (base + ext).toLowerCase())];
    const dbf = find('.dbf'), prj = find('.prj'), cpg = find('.cpg'); if (!dbf) continue;
    const prjText = prj ? new TextDecoder().decode(prj) : '', conv = prjToLonLat(prjText);
    if (!conv) throw new Error(`unknown projection in ${shp}: ${prjText.slice(0, 80)}`);
    const geoms = readShp(files[shp]), recs = readDbf(dbf, cpg ? new TextDecoder().decode(cpg) : '');
    raw.azores.push({ url: shp, text: `${prjText}\n${JSON.stringify(recs.slice(0, 5))}` });
    geoms.forEach((g, i) => {
      const p = recs[i]; if (!g || !p) return;
      const name = nameOf(p); if (!name) return;
      const rings = g.type === 'point' ? [] : g.rings.map(r => r.map(conv)), c = g.type === 'point' ? conv(g.pt) : ringCentre(rings);
      const rs = cleanRings(rings), code = codeOf(p);
      out.push({ id: `azores:${code || i}`, src: 'azores', name, code, island: islandOf(p), rel: relOf(p), muni: muniOf(p), link: linkOf(p), lon: r6(c[0]), lat: r6(c[1]), area: rs.length ? rs : null });
    });
  }
  if (!out.length) throw new Error('no named geosites in the Azores file');
  return out;
}

const SOURCES = { lneg, madeira, azores };

export default async req => {
  const refresh = new URL(req.url).searchParams.get('refresh') === '1';
  const store = await getStoreFor('geosites'), have = (await store.getJSON('all')) || { sources: {} };
  const status = {}, sources = { ...have.sources };
  const due = Object.keys(SOURCES).filter(s => refresh || !sources[s] || Date.now() - sources[s].t > KEEP_DAYS * 864e5);
  raw = {};
  await Promise.all(due.map(async s => {
    try { sources[s] = { t: Date.now(), items: await SOURCES[s]() }; status[s] = 'fetched'; }
    catch (e) { status[s] = `failed: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`; if (sources[s]) sources[s].failed = status[s]; }
    if (raw[s]) await store.setJSON(`raw-${s}`, { t: Date.now(), status: status[s], parts: raw[s] }).catch(() => {});
  }));
  if (due.length) await store.setJSON('all', { sources });
  for (const s of Object.keys(SOURCES)) {
    status[s] ||= sources[s] ? 'kept' : 'not loaded';
    if (sources[s]) status[s] += ` (${sources[s].items.length})`;
  }
  const items = Object.values(sources).flatMap(s => s.items);
  return json({ items, status, credits: CREDITS });
};
export const config = { path: '/api/geosites' };
