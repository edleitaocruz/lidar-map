// Small readers for GIS files delivered as downloads: a zip archive, an ESRI shapefile (.shp + .dbf + .prj),
// and the inverse UTM projection (GRS80/WGS84) to turn projected coordinates into latitude and longitude.
// Enough for official open-data files such as the Azores geosites; no dependencies.
import zlib from 'node:zlib';

/** Files in a zip archive: { name: Uint8Array }. Reads the central directory, so streamed zips work too. */
export function unzip(buf) {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), out = {};
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  const n = b.readUInt16LE(e + 10); let p = b.readUInt32LE(e + 16);
  for (let i = 0; i < n; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), nlen = b.readUInt16LE(p + 28), xlen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), data = b.subarray(start, start + csize);
    if (method === 0) out[name] = new Uint8Array(data);
    else if (method === 8) out[name] = new Uint8Array(zlib.inflateRawSync(data));
  }
  return out;
}

/** Geometries of a .shp: [{ type: 'point', pt: [x, y] } | { type: 'poly', rings: [[[x, y], …], …] } | null]. */
export function readShp(buf) {
  const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), out = [];
  let p = 100;
  while (p + 8 <= d.byteLength) {
    const len = d.getInt32(p + 4) * 2; p += 8;
    const t = d.getInt32(p, true);
    if (t === 0) out.push(null);
    else if (t === 1 || t === 11 || t === 21) out.push({ type: 'point', pt: [d.getFloat64(p + 4, true), d.getFloat64(p + 12, true)] });
    else if ([3, 5, 13, 15, 23, 25].includes(t)) {
      const np = d.getInt32(p + 36, true), n = d.getInt32(p + 40, true), parts = [];
      for (let i = 0; i < np; i++) parts.push(d.getInt32(p + 44 + i * 4, true));
      const q = p + 44 + np * 4, rings = [];
      for (let i = 0; i < np; i++) {
        const r = [], end = i + 1 < np ? parts[i + 1] : n;
        for (let k = parts[i]; k < end; k++) r.push([d.getFloat64(q + k * 16, true), d.getFloat64(q + k * 16 + 8, true)]);
        rings.push(r);
      }
      out.push({ type: t % 10 === 3 ? 'line' : 'poly', rings });
    } else if (t === 8 || t === 18 || t === 28) {
      const n = d.getInt32(p + 36, true); out.push({ type: 'point', pt: [d.getFloat64(p + 40, true), d.getFloat64(p + 48, true)] });
      void n;
    } else out.push(null);
    p += len;
  }
  return out;
}

/** Records of a .dbf as plain objects. The text encoding comes from the .cpg when there is one (else UTF-8, falling back to Latin-1). */
export function readDbf(buf, cpg = '') {
  const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = d.getUint32(4, true), hlen = d.getUint16(8, true), rlen = d.getUint16(10, true), fields = [];
  for (let p = 32; p < hlen - 1 && buf[p] !== 0x0d; p += 32) {
    let name = ''; for (let k = 0; k < 11 && buf[p + k]; k++) name += String.fromCharCode(buf[p + k]);
    fields.push({ name, type: String.fromCharCode(buf[p + 11]), len: buf[p + 16] });
  }
  const latin = /1252|8859|latin/i.test(cpg);
  const dec = latin ? new TextDecoder('latin1') : new TextDecoder('utf-8', { fatal: true }), dec1 = new TextDecoder('latin1');
  const text = u => { try { return dec.decode(u); } catch { return dec1.decode(u); } };
  const out = [];
  for (let i = 0; i < n; i++) {
    let p = hlen + i * rlen; if (buf[p] === 0x2a) { out.push(null); continue; }   // deleted record
    p++; const r = {};
    for (const f of fields) {
      const s = text(buf.subarray(p, p + f.len)).trim(); p += f.len;
      r[f.name] = f.type === 'N' || f.type === 'F' ? (s === '' ? null : +s) : s;
    }
    out.push(r);
  }
  return out;
}

/** Latitude/longitude from UTM easting/northing (northern hemisphere), on GRS80 (same as WGS84 to millimetres). */
export function utmToLatLon(E, N, zone) {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const x = E - 500000, M = N / k0, mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const C1 = ep2 * Math.cos(p1) ** 2, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * Math.sin(p1) ** 2), R1 = a * (1 - e2) / (1 - e2 * Math.sin(p1) ** 2) ** 1.5, D = x / (N1 * k0);
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
  const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / Math.cos(p1);
  return [lat * 180 / Math.PI, (zone * 6 - 183) + lon * 180 / Math.PI];
}

/** A function [x, y] → [lon, lat] for a .prj text: geographic, UTM (by zone or central meridian), or null if unknown. */
export function prjToLonLat(prj = '') {
  if (!/PROJCS/i.test(prj)) return /GEOGCS/i.test(prj) || !prj ? (pt => pt) : null;
  let zone = +((prj.match(/UTM[ _]?zone[ _]?(\d{1,2})/i) || prj.match(/_(\d{2})N["_]/) || [])[1] || 0);
  if (!zone && /Transverse_Mercator/i.test(prj)) {
    const cm = +((prj.match(/central_meridian["\s]*,\s*(-?[\d.]+)/i) || [])[1]);
    const k = +((prj.match(/scale_factor["\s]*,\s*([\d.]+)/i) || [])[1]);
    const fe = +((prj.match(/false_easting["\s]*,\s*([\d.]+)/i) || [])[1]);
    if (Number.isFinite(cm) && Math.abs(k - 0.9996) < 1e-6 && fe === 500000 && Number.isInteger((cm + 183) / 6)) zone = (cm + 183) / 6;
  }
  return zone ? (([x, y]) => { const [la, lo] = utmToLatLon(x, y, zone); return [lo, la]; }) : null;
}

/** A point inside (or at least representative of) a set of rings: the centroid of the largest ring. */
export function ringCentre(rings) {
  let best = null, bestA = -1;
  for (const r of rings) {
    let A = 0, cx = 0, cy = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const c = r[j][0] * r[i][1] - r[i][0] * r[j][1]; A += c; cx += (r[j][0] + r[i][0]) * c; cy += (r[j][1] + r[i][1]) * c; }
    if (Math.abs(A) > bestA) { bestA = Math.abs(A); best = A ? [cx / (3 * A), cy / (3 * A)] : r[0]; }
  }
  return best;
}

/** Douglas–Peucker simplification of a ring (tolerance in the ring's units). */
export function simplify(r, tol) {
  if (r.length < 5) return r;
  // A closed ring starts and ends on the same point: split it at the point farthest from the start.
  let far = 0, fd = -1;
  for (let i = 1; i < r.length - 1; i++) { const dd = Math.hypot(r[i][0] - r[0][0], r[i][1] - r[0][1]); if (dd > fd) { fd = dd; far = i; } }
  const keep = new Uint8Array(r.length); keep[0] = keep[r.length - 1] = keep[far] = 1;
  const st = far ? [[0, far], [far, r.length - 1]] : [[0, r.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let m = -1, md = tol;
    const [ax, ay] = r[a], [bx, by] = r[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const dd = Math.abs(dy * (r[i][0] - ax) - dx * (r[i][1] - ay)) / L; if (dd > md) { md = dd; m = i; } }
    if (m > 0) { keep[m] = 1; st.push([a, m], [m, b]); }
  }
  return r.filter((_, i) => keep[i]);
}
