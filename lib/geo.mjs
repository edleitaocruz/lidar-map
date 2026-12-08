// Projections used by the server: WGS84 <-> PT-TM06/ETRS89 (EPSG:3763) and Web Mercator tiles.
const a = 6378137, f = 1 / 298.257222101, e2 = 2 * f - f * f, ep2 = e2 / (1 - e2), D = Math.PI / 180;
const lat0 = 39.66825833333333 * D, lon0 = -8.133108333333333 * D, e4 = e2 * e2, e6 = e4 * e2;
const Mf = p => a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * p) + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * p) - (35 * e6 / 3072) * Math.sin(6 * p));
const M0 = Mf(lat0);

/** WGS84 lon/lat (degrees) -> EPSG:3763 [E, N] metres. */
export function toPT(lon, lat) {
  const p = lat * D, N = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2), T = Math.tan(p) ** 2, C = ep2 * Math.cos(p) ** 2, A = (lon * D - lon0) * Math.cos(p);
  const x = N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120);
  const y = Mf(p) - M0 + N * Math.tan(p) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720);
  return [x, y];
}

/** EPSG:3763 metres -> WGS84 [lon, lat]. */
export function fromPT(x, y) {
  const m = M0 + y, mu = m / (a * (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), c = Math.cos(p1), C1 = ep2 * c * c, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * s * s), R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, d = x / N1;
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (d * d / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * d ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * d ** 6 / 720);
  const lon = lon0 + (d - (1 + 2 * T1 + C1) * d ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * d ** 5 / 120) / c;
  return [lon / D, lat / D];
}

/** Lon/lat of a fractional XYZ tile coordinate. */
export function tileToLonLat(z, x, y) {
  const n = 2 ** z, lon = x / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) / D;
  return [lon, lat];
}

/** [west, south, east, north] of an XYZ tile. */
export function tileBounds(z, x, y) {
  const [w, n] = tileToLonLat(z, x, y), [e, s] = tileToLonLat(z, x + 1, y + 1);
  return [w, s, e, n];
}

/** EPSG:3763 bounding box [minE, minN, maxE, maxN] of a lon/lat bbox, sampled along its edges. */
export function bboxToPT([w, s, e, n]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i <= 8; i++) for (const [lo, la] of [[w + (e - w) * i / 8, s], [w + (e - w) * i / 8, n], [w, s + (n - s) * i / 8], [e, s + (n - s) * i / 8]]) {
    const [x, y] = toPT(lo, la); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}
