// A stand-in for the DGT data centre, for local tests: Keycloak-style login with cookies,
// STAC search over a 6x6 km patch around Conímbriga, and sheet downloads via a signed redirect.
// Sheets are generated GeoTIFFs (float32, deflate, strips) of a synthetic landscape.
import http from 'node:http';
import zlib from 'node:zlib';
import { fromPT } from '../lib/geo.mjs';

export const PORT = 9100;
const MAIN = `http://localhost:${PORT}`, AUTH = `http://127.0.0.1:${PORT}`;
export const USER = 'test@example.pt', PASS = 'secret';
const AREA = { e0: -34000, e1: -28000, n0: 45000, n1: 51000 };
export const stats = { logins: 0, searches: 0, downloads: 0 };
const tokens = new Map();

function hash(i, j) { let h = (i * 374761393 + j * 668265263) ^ 0x5bf03635; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function ground(E, N) {
  let z = 80 + 25 * Math.sin(E / 700) * Math.cos(N / 900) + 0.004 * (N - 47000);
  if (E > -30900 && E < -30250 && N > 47650 && N < 48250) {
    const a = ((E + 30900) % 36 + 36) % 36, b = ((N - 47650) % 30 + 30) % 30;
    if (a < 1.2 || b < 1.2) z += 0.35;
  }
  const d = Math.hypot(E + 30580, N - 47950);
  z += 0.9 * Math.exp(-((d - 320) ** 2) / 8) - 0.6 * Math.exp(-((d - 330) ** 2) / 10);
  return z;
}
export function surface(E, N) {
  const g = ground(E, N), ci = Math.floor(E / 14), cj = Math.floor(N / 14);
  let top = g;
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
    const i = ci + di, j = cj + dj; if (hash(i, j) > 0.45) continue;
    const cx = (i + 0.2 + 0.6 * hash(j, i)) * 14, cy = (j + 0.2 + 0.6 * hash(i + 7, j)) * 14, r = 4 + 3 * hash(i, j + 3), h = 7 + 9 * hash(i + 1, j);
    const q = Math.hypot(E - cx, N - cy) / r;
    if (q < 1) top = Math.max(top, g + h * Math.sqrt(1 - q * q));
  }
  return top;
}

function tiff(z, w, h, x0, y0, res) {
  const rps = 32, strips = [];
  for (let r = 0; r < h; r += rps) strips.push(zlib.deflateSync(Buffer.from(z.buffer, r * w * 4, Math.min(rps, h - r) * w * 4)));
  const dataLen = strips.reduce((a, s) => a + s.length, 0);
  const tags = [], extra = [];
  const T = (t, type, vals) => tags.push([t, type, vals]);
  const offs = []; let p = 8; for (const s of strips) { offs.push(p); p += s.length; }
  T(256, 4, [w]); T(257, 4, [h]); T(258, 3, [32]); T(259, 3, [8]); T(262, 3, [1]); T(273, 4, offs); T(277, 3, [1]); T(278, 4, [rps]);
  T(279, 4, strips.map(s => s.length)); T(339, 3, [3]); T(33550, 12, [res, res, 0]); T(33922, 12, [0, 0, 0, x0, y0, 0]);
  T(34735, 3, [1, 1, 0, 1, 3072, 0, 1, 3763]); T(42113, 2, Buffer.from('-99999\0'));
  const ifdOff = 8 + dataLen, extraBase = ifdOff + 2 + tags.length * 12 + 4;
  const ifd = Buffer.alloc(2 + tags.length * 12 + 4); ifd.writeUInt16LE(tags.length, 0);
  let ex = Buffer.alloc(0);
  tags.forEach(([t, type, vals], i) => {
    let payload;
    if (type === 2) payload = vals;
    else { const sz = type === 3 ? 2 : type === 4 ? 4 : 8; payload = Buffer.alloc(sz * vals.length); vals.forEach((v, k) => type === 3 ? payload.writeUInt16LE(v, k * 2) : type === 4 ? payload.writeUInt32LE(v, k * 4) : payload.writeDoubleLE(v, k * 8)); }
    const o = 2 + i * 12; ifd.writeUInt16LE(t, o); ifd.writeUInt16LE(type, o + 2); ifd.writeUInt32LE(type === 2 ? payload.length : vals.length, o + 4);
    if (payload.length <= 4) payload.copy(ifd, o + 8); else { ifd.writeUInt32LE(extraBase + ex.length, o + 8); ex = Buffer.concat([ex, payload, Buffer.alloc(payload.length % 2)]); }
  });
  const hdr = Buffer.alloc(8); hdr.write('II', 0); hdr.writeUInt16LE(42, 2); hdr.writeUInt32LE(ifdOff, 4);
  return Buffer.concat([hdr, ...strips, ifd, ex]);
}

const sheetBox = (ei, ni) => [(ei - 200) * 1000, (ni - 301) * 1000, (ei - 199) * 1000, (ni - 300) * 1000];
function makeSheet(coll, ei, ni) {
  const res = coll.endsWith('50cm') ? 0.5 : 2, n = 1000 / res, [x0, , , y0] = sheetBox(ei, ni), dsm = coll.startsWith('MDS');
  const z = new Float32Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const E = x0 + (c + 0.5) * res, N = y0 - (r + 0.5) * res;
    z[r * n + c] = dsm ? surface(E, N) : ground(E, N);
  }
  return tiff(z, n, n, x0, y0, res);
}

const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(a => a[0]));
const body = req => new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(b)); });

export function start() {
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`), host = req.headers.host.split(':')[0], ck = cookies(req);
    const send = (code, b, h = {}) => { res.writeHead(code, h); res.end(b); };
    if (host === 'localhost' && url.pathname === '/') return send(200, '<html>CDD</html>', { 'Set-Cookie': 'cdd_visit=1; Path=/' });
    if (host === 'localhost' && url.pathname === '/auth/login') return send(302, '', { Location: `${AUTH}/realms/dgterritorio/protocol/openid-connect/auth?client_id=aai-oidc-dgt&state=st42&code_challenge=x`, 'Set-Cookie': 'connect.sid=pending; Path=/; HttpOnly' });
    if (host === '127.0.0.1' && url.pathname.endsWith('/openid-connect/auth'))
      return send(200, `<html><form id="kc-form-login" class="x" action="/realms/dgterritorio/login-actions/authenticate?session_code=abc&amp;execution=e1&amp;client_id=aai-oidc-dgt" method="post"><input type="hidden" name="credentialId" value=""><input name="username"><input name="password" type="password"></form></html>`, { 'Set-Cookie': [`AUTH_SESSION_ID=s1; Path=/realms/dgterritorio/; HttpOnly`, `KC_STATE=${url.searchParams.get('state') || ''}; Path=/realms/dgterritorio/`], 'Content-Type': 'text/html' });
    if (host === '127.0.0.1' && url.pathname.endsWith('/login-actions/authenticate') && req.method === 'POST') {
      const f = new URLSearchParams(await body(req));
      if (ck.AUTH_SESSION_ID !== 's1' || url.searchParams.get('execution') !== 'e1') return send(400, 'bad session');
      if (f.get('username') !== USER || f.get('password') !== PASS) return send(200, '<html><form id="kc-form-login" action="/x">Invalid username or password.</form></html>', { 'Content-Type': 'text/html' });
      stats.logins++;
      return send(302, '', { Location: `${MAIN}/auth/callback?code=xyz${ck.KC_STATE ? '&state=' + ck.KC_STATE : ''}` });
    }
    if (host === 'localhost' && url.pathname === '/auth/callback') {
      // Like the portal: only a login it started itself (matching state) gets a session that can download.
      const full = url.searchParams.get('state') === 'st42' && ck['connect.sid'] === 'pending';
      return send(302, '', { Location: `${MAIN}/`, 'Set-Cookie': [`cdd_session=valid; Path=/; HttpOnly`, `cdd_full=${full ? 'yes' : 'no'}; Path=/`] });
    }
    if (host === 'localhost' && url.pathname === '/dgt-be/v1/search' && req.method === 'POST') {
      if (ck.cdd_session !== 'valid') return send(401, '{"error":"unauthorized"}');
      stats.searches++;
      const q = JSON.parse(await body(req));
      let w, s, e, n, coll, good = false;
      if (q.filter) {
        const parts = q.filter.op === 'and' ? q.filter.args : [q.filter];
        const ring = parts.find(p => p.op === 'intersects').args[1].coordinates[0];
        [w, s, e, n] = [Math.min(...ring.map(p => p[0])), Math.min(...ring.map(p => p[1])), Math.max(...ring.map(p => p[0])), Math.max(...ring.map(p => p[1]))];
        coll = (parts.find(p => p.op === 'eq') || { args: [0, 'MDT-50cm'] }).args[1]; good = true;
      } else { [w, s, e, n] = q.bbox; coll = (q.collections || ['MDT-50cm'])[0]; }
      const feats = [];
      for (let ei = 200 + AREA.e0 / 1000; ei < 200 + AREA.e1 / 1000; ei++) for (let ni = 301 + AREA.n0 / 1000; ni <= 300 + AREA.n1 / 1000; ni++) {
        const b = sheetBox(ei, ni), ring = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]].map(([x, y]) => fromPT(x, y));
        const lo = ring.map(p => p[0]), la = ring.map(p => p[1]);
        if (Math.min(...lo) > e || Math.max(...lo) < w || Math.min(...la) > n || Math.max(...la) < s) continue;
        const id = `${coll}-${ei}${ni}-07-2024`;
        for (const version of [1, 2]) {
        const token = Math.random().toString(16).slice(2) + Date.now().toString(16);
        tokens.set(token, { coll, id, t: Date.now(), gone: version === 1 || !good });
        feats.push({ type: 'Feature', id, collection: coll, bbox: b, geometry: { type: 'Polygon', coordinates: [ring] }, properties: { version, datetime: '2024-07-01T00:00:00Z' }, assets: { data: { href: `${MAIN}/dgt-be/v1/download/${token}`, type: 'image/tiff; application=geotiff' } }, links: [{ rel: 'self', href: `${MAIN}/dgt-be/v1/collections/${coll}/items/${id}` }] });
        }
      }
      return send(200, JSON.stringify({ status: 'ok', data: { type: 'FeatureCollection', features: feats } }), { 'Content-Type': 'application/json' });
    }
    if (host === 'localhost' && url.pathname.startsWith('/dgt-be/v1/download/')) {
      if (ck.cdd_session !== 'valid') return send(302, '', { Location: `${AUTH}/realms/dgterritorio/protocol/openid-connect/auth?login` });
      const tok = tokens.get(url.pathname.split('/').pop());
      if (!tok || Date.now() - tok.t > 60000) return send(403, '{"status":403,"message":"Forbidden Access - Expired token or file not found"}', { 'Content-Type': 'application/json; charset=utf-8' });
      tokens.delete(url.pathname.split('/').pop());
      // Like the real portal: fails when the request doesn't look like a browser's.
      if (tok.gone || ck.cdd_full !== 'yes' || !req.headers['accept-language']) return send(500, '{"status":500,"message":"Internal Server Error"}', { 'Content-Type': 'application/json; charset=utf-8' });
      return send(302, '', { Location: `${MAIN}/signed/${tok.coll}/${tok.id}?sig=ok` });
    }
    if (url.pathname.startsWith('/signed/')) {
      const [, , coll, id] = url.pathname.split('/'), m = /-(\d{3})(\d{3})-/.exec(id);
      // FAKE_MISSING=x1,x2: sheets whose easting index is listed exist in the catalogue but not on the file server (as seen at DGT).
      if ((process.env.FAKE_MISSING || '').split(',').includes(m[1])) return send(404, 'not found');
      stats.downloads++;
      return send(200, makeSheet(coll, +m[1], +m[2]), { 'Content-Type': 'image/tiff' });
    }
    send(404, 'not found');
  });
  return new Promise(r => srv.listen(PORT, () => r(srv)));
}
