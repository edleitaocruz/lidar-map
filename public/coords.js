// Reads coordinates typed or pasted in any common form and returns { lat, lon, label } (WGS84), or null.
//   decimal degrees      40.0996, -8.4917 · 40.0996 -8.4917 · 40,0996; -8,4917 · -8.4917, 40.0996 (swapped when clear)
//   with hemispheres     40.0996N 8.4917W · N 40.0996 W 8.4917 · 40.0996° N, 8.4917° O (Portuguese/Spanish O = west)
//   deg-min-sec          40°05'58.6"N 8°29'30.1"W · 40 5 58.6 N 8 29 30.1 W · 40d5m58.6s N ...
//   deg-decimal-min      40°05.977'N 8°29.502'W · N40 05.977 W008 29.502
//   map links            Google Maps (@lat,lon / q= / ll=), OpenStreetMap (#map=z/lat/lon, mlat/mlon), Apple Maps, geo: URIs
//   PT-TM06 / ETRS89     -31000 47000 (EPSG:3763 metres, the DGT grid)
//   UTM                  29T 551234 4437890 · 29N 551234 4437890 · 551234 4437890 (zone 29N assumed, mainland Portugal)

const D = Math.PI / 180;

/** Inverse transverse Mercator on GRS80/WGS84 (the two differ by under a millimetre here). */
function tmInverse(E, N, { lat0, lon0, k0, FE, FN }) {
  const a = 6378137, f = 1 / 298.257222101, e2 = 2 * f - f * f, ep2 = e2 / (1 - e2), e4 = e2 * e2, e6 = e4 * e2;
  const Mf = p => a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * p) + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * p) - (35 * e6 / 3072) * Math.sin(6 * p));
  const x = (E - FE) / k0, m = Mf(lat0 * D) + (N - FN) / k0;
  const mu = m / (a * (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s = Math.sin(p1), c = Math.cos(p1), C1 = ep2 * c * c, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * s * s), R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, d = x / N1;
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (d * d / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * d ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * d ** 6 / 720);
  const lon = lon0 * D + (d - (1 + 2 * T1 + C1) * d ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * d ** 5 / 120) / c;
  return { lat: lat / D, lon: lon / D };
}
const PT_TM06 = { lat0: 39.66825833333333, lon0: -8.133108333333333, k0: 1, FE: 0, FN: 0 };
const utm = (zone, south) => ({ lat0: 0, lon0: zone * 6 - 183, k0: 0.9996, FE: 500000, FN: south ? 10000000 : 0 });

const ok = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
const done = (lat, lon, label) => (ok(lat, lon) ? { lat: +lat.toFixed(7), lon: +lon.toFixed(7), label } : null);

/** One angle from its parts: degrees, optional minutes and seconds, and a sign from '-' or a hemisphere letter. */
function angle(txt) {
  let t = txt.trim().toUpperCase(), sign = 1, hemi = null;
  const h = t.match(/^([NSEWO])\s*|\s*([NSEWO])$/);
  if (h) { hemi = h[1] || h[2]; t = t.replace(/^[NSEWO]\s*|\s*[NSEWO]$/, '').trim(); }
  if (t.startsWith('-')) { sign = -1; t = t.slice(1).trim(); } else if (t.startsWith('+')) t = t.slice(1).trim();
  const parts = t.replace(/[°ºdDhH'’′"”″mMsS:]/g, ' ').trim().split(/\s+/).filter(Boolean).map(p => Number(p.replace(',', '.')));
  if (!parts.length || parts.length > 3 || parts.some(p => !Number.isFinite(p) || p < 0)) return null;
  if (parts.length > 1 && (parts[1] >= 60 || (parts[2] ?? 0) >= 60 || parts.slice(0, -1).some(p => p % 1))) return null;
  const v = parts[0] + (parts[1] || 0) / 60 + (parts[2] || 0) / 3600;
  if (hemi === 'S' || hemi === 'W' || hemi === 'O') sign = -sign;
  return { v: sign * v, hemi, dms: parts.length > 1 };
}

/** Two angles in either order; hemisphere letters decide the order when present, else lat first (swapped if clearly lon, lat). */
function pair(a, b, label) {
  const A = angle(a), B = angle(b);
  if (!A || !B) return null;
  const isLon = x => x.hemi === 'E' || x.hemi === 'W' || x.hemi === 'O', isLat = x => x.hemi === 'N' || x.hemi === 'S';
  let lat = A, lon = B;
  if (isLon(A) || isLat(B) || (!A.hemi && !B.hemi && Math.abs(A.v) > 90 && Math.abs(B.v) <= 90)) { lat = B; lon = A; }
  if (isLon(lat) || isLat(lon)) return null;
  return done(lat.v, lon.v, label || (A.dms || B.dms ? 'degrees, minutes, seconds' : 'decimal degrees'));
}

export function parseCoords(input) {
  let q = String(input || '').trim();
  if (!q || q.length > 300) return null;

  // Map links and geo: URIs
  let m;
  if ((m = q.match(/^geo:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i))) return done(+m[1], +m[2], 'geo: link');
  if (/^https?:\/\/|^(www\.)?(google|maps|openstreetmap|osm)\./i.test(q)) {
    const dec = '(-?\\d{1,3}(?:\\.\\d+)?)';
    if ((m = q.match(new RegExp(`mlat=${dec}.*?mlon=${dec}`)))) return done(+m[1], +m[2], 'OpenStreetMap link');
    const pats = [
      [new RegExp(`!3d${dec}!4d${dec}`), 'Google Maps link'],
      [new RegExp(`@${dec},${dec}`), 'Google Maps link'],
      [new RegExp(`[?&](?:q|query|ll|sll|daddr|destination|center)=${dec}(?:,|%2C)\\s*${dec}`, 'i'), 'map link'],
      [new RegExp(`#map=\\d+(?:\\.\\d+)?/${dec}/${dec}`), 'OpenStreetMap link'],
    ];
    for (const [re, label] of pats) if ((m = q.match(re))) return done(+m[1], +m[2], label);
    return null;
  }

  // UTM with a zone: "29T 551234 4437890", "29N 551234 4437890", "29 551234E 4437890N"
  if ((m = q.match(/^(\d{1,2})\s*([C-HJ-NP-X])?\s*[,;]?\s*(\d{6}(?:[.,]\d+)?)\s*m?\s*E?\s*[,;]?\s*(\d{7}(?:[.,]\d+)?)\s*m?\s*N?$/i))) {
    const zone = +m[1], band = (m[2] || 'N').toUpperCase();
    if (zone >= 1 && zone <= 60) {
      const south = m[2] ? band < 'N' : false;
      const r = tmInverse(Number(m[3].replace(',', '.')), Number(m[4].replace(',', '.')), utm(zone, south));
      return done(r.lat, r.lon, `UTM zone ${zone}${south ? 'S' : 'N'}`);
    }
  }

  // Two plain numbers: metres (PT-TM06 or UTM 29N) or decimal degrees.
  const num = '([-+]?\\d+(?:[.,]\\d+)?)';
  if ((m = q.match(new RegExp(`^${num}\\s*(?:[;\\s]|,\\s)\\s*${num}$`))) || (m = q.match(/^([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)$/))) {
    const a = Number(m[1].replace(',', '.')), b = Number(m[2].replace(',', '.'));
    if (Math.abs(a) > 1000 || Math.abs(b) > 1000) {
      // PT-TM06 (EPSG:3763): mainland Portugal spans about E −120 to +170 km, N −300 to +280 km.
      if (Math.abs(a) <= 200000 && Math.abs(b) <= 320000) { const r = tmInverse(a, b, PT_TM06); return done(r.lat, r.lon, 'PT-TM06 / ETRS89 metres (EPSG:3763)'); }
      if (a >= 100000 && a <= 900000 && b >= 3500000 && b <= 5000000) { const r = tmInverse(a, b, utm(29, false)); return done(r.lat, r.lon, 'UTM metres, zone 29N assumed (mainland Portugal)'); }
      return null;
    }
    return pair(m[1], m[2]);
  }

  // Angles with symbols or hemisphere letters: split where the first angle ends.
  // 40d5m58.6s → 40°5'58.6" (so the s of seconds is not read as South)
  const T = q.toUpperCase().replace(/\s+/g, ' ').replace(/(\d)\s*D(?=\s*\d)/g, '$1°').replace(/(\d)\s*M(?=\s*\d)/g, "$1'").replace(/(\d)\s*S(?=\s*[NSEWO](?:[\s,;]|$))/g, '$1"').replace(/(\d)\s*M(?=\s*[NSEWO](?:[\s,;]|$))/g, "$1'");
  // a) a hemisphere letter right after the first angle: 40°05'58"N 8°29'30"W
  if ((m = T.match(/^(.+?[NS])\s*[,;]?\s*(.+?[EWO])$/)) || (m = T.match(/^(.+?[EWO])\s*[,;]?\s*(.+?[NS])$/))) { const r = pair(m[1], m[2]); if (r) return r; }
  // b) hemisphere letters in front: N 40 05.977 W 008 29.502
  if ((m = T.match(/^([NS].+?)\s*[,;]?\s*([EWO].+)$/)) || (m = T.match(/^([EWO].+?)\s*[,;]?\s*([NS].+)$/))) { const r = pair(m[1], m[2]); if (r) return r; }
  // c) a separator between two signed angles: 40°05'58.6", -8°29'30.1"  ·  40 5 58.6; -8 29 30.1
  if ((m = T.match(/^(.+?)\s*[,;]\s*(.+)$/))) { const r = pair(m[1], m[2]); if (r) return r; }
  // d) symbols only, split after the last symbol of the first angle: 40°05'58.6" -8°29'30.1"
  if ((m = T.match(/^([-+]?\d[^-+]*?["”″'’′°º])\s+([-+]?\d.*)$/))) { const r = pair(m[1], m[2]); if (r) return r; }
  // e) six numbers: 40 5 58.6 -8 29 30.1
  const ns = T.split(/[\s,;]+/).filter(Boolean);
  if (ns.length === 6 && ns.every(n => /^[-+]?\d+(?:\.\d+)?$/.test(n))) return pair(ns.slice(0, 3).join(' '), ns.slice(3).join(' '));
  if (ns.length === 4 && ns.every(n => /^[-+]?\d+(?:\.\d+)?$/.test(n))) return pair(ns.slice(0, 2).join(' '), ns.slice(2).join(' '));
  return null;
}

/** True when a plain "a, b" pair could also be read the other way round (both under 90, no hemisphere letters). */
export function couldSwap(input, r) {
  return !!r && r.label === 'decimal degrees' && Math.abs(r.lon) <= 90 && !/[NSEWO]/i.test(String(input).replace(/^\s*geo:/i, ''));
}

/** Short display: 40.09960° N, 8.49170° W */
export const fmtCoords = ({ lat, lon }) => `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(5)}° ${lon < 0 ? 'W' : 'E'}`;
