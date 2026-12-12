// Local stand-in for Netlify: serves public/, runs the functions with Netlify-style
// (req, context.params) calls, and fakes the outside services the browser uses.
// Usage: node test/dev-server.mjs  (port 8888)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.LOCAL_STORE ||= '/tmp/lidar-store';
process.env.MADEIRA_GEOSERVER ||= 'http://localhost:8888/fake/madeira';
process.env.OVERPASS_URLS ||= 'http://localhost:8888/fake/overpass-busy,http://localhost:8888/fake/overpass';   // first one busy: tests the fallback
process.env.DGT_BASE ||= 'http://localhost:9100';
process.env.DGT_AUTH_BASE ||= 'http://127.0.0.1:9100';
if (!process.env.NO_CREDS) { process.env.DGT_EMAIL ||= 'test@example.pt'; process.env.DGT_PASSWORD ||= 'secret'; }

const fake = await import('./fake-dgt.mjs');
const fakeGh = await import('./fake-github.mjs');
await fake.start();
const { terrariumPNG } = await import('../lib/png.mjs');
const { tileToLonLat } = await import('../lib/geo.mjs');

const routes = [];
for (const f of fs.readdirSync(path.join(root, 'netlify/functions'))) {
  const mod = await import(path.join(root, 'netlify/functions', f));
  const re = new RegExp('^' + mod.config.path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');
  routes.push({ re, handler: mod.default });
}

function rgbPNG(w, h, fn, alpha = false) {
  const ch = alpha ? 4 : 3, raw = Buffer.alloc((w * ch + 1) * h);
  for (let r = 0; r < h; r++) { raw[r * (w * ch + 1)] = 0; for (let c = 0; c < w; c++) { const px = fn(c, r); raw.set(px.slice(0, ch), r * (w * ch + 1) + 1 + c * ch); } }
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = b => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length); o.write(t, 4); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
// Smooth hills, plus (around 40.3 N, 8.2 W) a deep valley with a flat river floor and small banks, for the relief modes.
function fakeGround(lo, la) {
  let v = 90 + 60 * Math.sin(lo * 40) * Math.cos(la * 35);
  if (lo > -8.35 && lo < -8.05 && la > 40.2 && la < 40.4) {
    const d = Math.abs(la - 40.3 - 0.01 * Math.sin(lo * 60)) * 111000;
    v += -70 * Math.exp(-((Math.max(0, d - 60) / 450) ** 2)) + 1.2 * Math.sin(lo * 9000) * Math.sin(la * 7000);
  }
  return v;
}
// Fake Madeira GeoServer (WCS 1.0.0): a volcano island and Porto Santo, GeoTIFF float32 answers.
function madeiraGround(lo, la) {
  const d1 = Math.hypot((lo + 16.97) * 93, (la - 32.75) * 111) / 22, d2 = Math.hypot((lo + 16.34) * 93, (la - 33.06) * 111) / 6;
  if (d1 < 1) return 1850 * (1 - d1) ** 1.4 + 25 * Math.sin(lo * 900) * Math.sin(la * 700) * (1 - d1);
  if (d2 < 1) return 500 * (1 - d2) ** 1.2;
  return NaN;
}
function geoTiff(w, h, z, x0, y0, rx, ry) {
  const tags = [[256, 3, 1, w], [257, 3, 1, h], [258, 3, 1, 32], [259, 3, 1, 1], [262, 3, 1, 1], [273, 4, 1, 0], [277, 3, 1, 1], [278, 3, 1, h], [279, 4, 1, w * h * 4], [339, 3, 1, 3], [33550, 12, 3, null], [33922, 12, 6, null]];
  const ifd = 8, ifdLen = 2 + tags.length * 12 + 4, extra = ifd + ifdLen, scaleOff = extra, tieOff = extra + 24, data = tieOff + 48;
  const buf = Buffer.alloc(data + w * h * 4); buf.write('II', 0); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(ifd, 4); buf.writeUInt16LE(tags.length, ifd);
  tags.forEach(([t, ty, n, v], i) => { const e = ifd + 2 + i * 12; buf.writeUInt16LE(t, e); buf.writeUInt16LE(ty, e + 2); buf.writeUInt32LE(n, e + 4);
    const val = t === 273 ? data : t === 33550 ? scaleOff : t === 33922 ? tieOff : v; if (ty === 3 && n === 1) buf.writeUInt16LE(val, e + 8); else buf.writeUInt32LE(val, e + 8); });
  [rx, ry, 0].forEach((v, i) => buf.writeDoubleLE(v, scaleOff + i * 8)); [0, 0, 0, x0, y0, 0].forEach((v, i) => buf.writeDoubleLE(v, tieOff + i * 8));
  for (let i = 0; i < w * h; i++) buf.writeFloatLE(z[i] === z[i] ? z[i] : -3.4e38, data + i * 4);
  return buf;
}
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:8888');
  const cors = { 'Access-Control-Allow-Origin': '*' };
  if (await fakeGh.handle(req, res, url)) return;
  if (url.pathname === '/fake/gh-files') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(fakeGh.peek())); return; }
  // Fake global terrain: smooth hills, Terrarium tiles.
  let m = /^\/fake\/global\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(url.pathname);
  if (m) {
    const [z, x, y] = m.slice(1).map(Number), out = new Float32Array(65536);
    for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) { const [lo, la] = tileToLonLat(z, x + (c + 0.5) / 256, y + (r + 0.5) / 256); out[r * 256 + c] = fakeGround(lo, la); }
    res.writeHead(200, { 'Content-Type': 'image/png', ...cors }); return res.end(terrariumPNG(out));
  }
  m = /^\/fake\/(map|sat)\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(url.pathname);
  if (m) {
    const sat = m[1] === 'sat';
    res.writeHead(200, { 'Content-Type': 'image/png', ...cors });
    return res.end(rgbPNG(256, 256, (c, r) => (c % 64 < 2 || r % 64 < 2) ? [120, 120, 120] : sat ? [70 + (c * r) % 40, 95, 60] : [242, 239, 233]));
  }
  m = /^\/fake\/labels\/(\d+)\/(\d+)\/(\d+)@2x\.png$/.exec(url.pathname);
  if (m) {
    // A fake label: a dark bar with a white halo in each tile's centre.
    res.writeHead(200, { 'Content-Type': 'image/png', ...cors });
    return res.end(rgbPNG(512, 512, (c, r) => (Math.abs(c - 256) < 70 && Math.abs(r - 256) < 12) ? (Math.abs(c - 256) < 66 && Math.abs(r - 256) < 8 ? [40, 40, 40, 255] : [255, 255, 255, 230]) : [0, 0, 0, 0], true));
  }
  // FAKE_MADEIRA=ws: the main list is empty and each terrain model sits under its own workspace address (unprefixed names).
  const mws = /^\/fake\/madeira\/(EL_[\w]+)\/wcs$/.exec(url.pathname);
  if (mws && url.searchParams.get('request') === 'GetCapabilities') {
    const ws = mws[1], known = { EL_modelodigitalterreno_madeira10m: ['mdt_madeira_10m', 'MDT Madeira', [-17.3, 32.6, -16.6, 32.9]], EL_mdt_portosanto5m: ['mdt_ps', 'MDT', [-16.45, 32.98, -16.25, 33.12]] }[ws];
    if (!known || process.env.FAKE_MADEIRA !== 'ws') { res.writeHead(404); return res.end('no such workspace'); }
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    return res.end(`<wcs:WCS_Capabilities xmlns:wcs="http://www.opengis.net/wcs" xmlns:gml="http://www.opengis.net/gml"><wcs:CoverageOfferingBrief><wcs:name>${known[0]}</wcs:name><wcs:label>${known[1]}</wcs:label><wcs:lonLatEnvelope><gml:pos>${known[2][0]} ${known[2][1]}</gml:pos><gml:pos>${known[2][2]} ${known[2][3]}</gml:pos></wcs:lonLatEnvelope></wcs:CoverageOfferingBrief></wcs:WCS_Capabilities>`);
  }
  if (mws) url.pathname = '/fake/madeira/wcs';
  if (url.pathname === '/fake/madeira/ows' && process.env.FAKE_MADEIRA === 'ws') { res.writeHead(200, { 'Content-Type': 'application/xml' }); return res.end('<wcs:WCS_Capabilities xmlns:wcs="http://www.opengis.net/wcs"><wcs:ContentMetadata/></wcs:WCS_Capabilities>'); }
  if (url.pathname === '/fake/madeira/ows') {
    const cov = (name, label, b) => `<wcs:CoverageOfferingBrief><wcs:name>${name}</wcs:name><wcs:label>${label}</wcs:label><wcs:lonLatEnvelope srsName="urn:ogc:def:crs:OGC:1.3:CRS84"><gml:pos>${b[0]} ${b[1]}</gml:pos><gml:pos>${b[2]} ${b[3]}</gml:pos></wcs:lonLatEnvelope></wcs:CoverageOfferingBrief>`;
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    return res.end(`<?xml version="1.0"?><wcs:WCS_Capabilities xmlns:wcs="http://www.opengis.net/wcs" xmlns:gml="http://www.opengis.net/gml"><wcs:ContentMetadata>${cov('EL_modelodigitalterreno_madeira10m:mdt_madeira_10m', 'Modelo Digital do Terreno da Ilha da Madeira 10m', [-17.3, 32.6, -16.6, 32.9])}${cov('EL_mdt_portosanto5m:mdt_portosanto_5m', 'MDT Porto Santo 5m', [-16.45, 32.98, -16.25, 33.12])}${cov('OT_declives:declives_madeira', 'Declives da Ilha da Madeira 10m', [-17.3, 32.6, -16.6, 32.9])}</wcs:ContentMetadata></wcs:WCS_Capabilities>`);
  }
  if (url.pathname === '/fake/madeira/wcs') {
    if (process.env.FAKE_MADEIRA_DELAY) await new Promise(r => setTimeout(r, +process.env.FAKE_MADEIRA_DELAY));
    const q = url.searchParams, b = (q.get('bbox') || '').split(',').map(Number), w = +q.get('width'), h = +q.get('height');
    if ((q.get('coverage') || '').includes('portosanto') && q.get('interpolation')) { res.writeHead(400, { 'Content-Type': 'application/xml' }); return res.end('<ServiceExceptionReport><ServiceException>Interpolation method not supported</ServiceException></ServiceExceptionReport>'); }
    const R = 6378137, z = new Float32Array(w * h), rx = (b[2] - b[0]) / w, ry = (b[3] - b[1]) / h;
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) { const X = b[0] + (c + 0.5) * rx, Y = b[3] - (r + 0.5) * ry; z[r * w + c] = madeiraGround(X / R * 180 / Math.PI, (2 * Math.atan(Math.exp(Y / R)) - Math.PI / 2) * 180 / Math.PI); }
    res.writeHead(200, { 'Content-Type': 'image/tiff' }); return res.end(geoTiff(w, h, z, b[0], b[3], rx, ry));
  }
  if (url.pathname === '/fake/overpass-busy') { res.writeHead(429, cors); return res.end('busy'); }
  if (url.pathname === '/fake/overpass') {
    const els = [
      { type: 'node', lat: 40.0996, lon: -8.4917, tags: { historic: 'archaeological_site', name: 'Ruínas de Conímbriga' } },
      { type: 'node', lat: 40.1005, lon: -8.4870, tags: { place: 'village', name: 'Condeixa-a-Velha' } },
      { type: 'node', lat: 40.0985, lon: -8.4950, tags: { place: 'hamlet', name: 'Alcabideque' } },
      { type: 'node', lat: 40.0975, lon: -8.4890, tags: { natural: 'peak', name: 'Alto do Cabeço', ele: '138' } },
      { type: 'node', lat: 40.1010, lon: -8.4935, tags: { place: 'isolated_dwelling', name: 'Casal do Monte' } },
    ];
    res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ elements: els }));
  }
  if (url.pathname === '/fake/photon/api/') {
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const all = [{ name: 'Merujal', osm_value: 'village', city: 'Urrô', county: 'Arouca', state: 'Aveiro', country: 'Portugal', c: [-8.2915, 40.8730] },
                 { name: 'Mizarela', osm_value: 'hamlet', county: 'Arouca', state: 'Aveiro', country: 'Portugal', c: [-8.2840, 40.8590] },
                 { name: 'Conímbriga', osm_value: 'archaeological_site', city: 'Condeixa-a-Velha', county: 'Condeixa-a-Nova', state: 'Coimbra', country: 'Portugal', c: [-8.4917, 40.0996] }];
    const feats = all.filter(p => p.name.toLowerCase().startsWith(q.slice(0, 4))).map(({ c, ...p }) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: p }));
    res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ type: 'FeatureCollection', features: feats }));
  }
  if (url.pathname === '/fake/geo/reverse') { res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify({ name: 'Condeixa-a-Velha', address: { village: 'Condeixa-a-Velha', municipality: 'Condeixa-a-Nova', county: 'Coimbra', state: 'Centro', country: 'Portugal', ...(Math.abs(+url.searchParams.get('lon') + 8.40) < 0.004 ? {} : { 'ISO3166-2-lvl6': +url.searchParams.get('lon') > -8.48 ? 'PT-10' : 'PT-06' }), country_code: 'pt' } })); }
  if (url.pathname === '/fake/geo/search') { res.writeHead(200, { 'Content-Type': 'application/json', ...cors }); return res.end(JSON.stringify([{ lat: '40.1010', lon: '-8.4900', name: 'Conímbriga', display_name: 'Conímbriga, Condeixa-a-Velha, Coimbra, Portugal', boundingbox: ['40.0980', '40.1040', '-8.4950', '-8.4850'], address: { village: 'Condeixa-a-Velha', county: 'Coimbra' } }])); }
  for (const r of routes) {
    const mm = r.re.exec(url.pathname);
    if (!mm) continue;
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise(ok => { const b = []; req.on('data', d => b.push(d)); req.on('end', () => ok(Buffer.concat(b))); });
    const request = new Request(url, { method: req.method, headers: req.headers, body });
    const t = Date.now();
    let resp;
    try { resp = await r.handler(request, { params: mm.groups || {} }); } catch (e) { resp = new Response(String(e.stack), { status: 500 }); }
    if (process.env.LOG) console.log(req.method, url.pathname + url.search, resp.status, Date.now() - t + 'ms');
    res.writeHead(resp.status, Object.fromEntries(resp.headers));
    return res.end(Buffer.from(await resp.arrayBuffer()));
  }
  const file = path.join(root, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
  if (file.startsWith(path.join(root, 'public')) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }); return res.end(fs.readFileSync(file));
  }
  res.writeHead(404); res.end('not found');
}).listen(8888, () => console.log('dev server on http://localhost:8888'));
