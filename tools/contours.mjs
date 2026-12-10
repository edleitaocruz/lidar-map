// Georeferenced terrain mesh and contour lines from a saved area's stored 50 cm sheets, without the app running.
//
//   node tools/contours.mjs <dataDir> <area name start> <outDir> [interval m = 1] [mesh step m = 1] [smooth m = 1] [MDT|MDS]
//
// Coordinates are PT-TM06 / ETRS89 (EPSG:3763) metres; heights are DGT's orthometric heights in metres.
// Contours are traced on the full 50 cm grid (after a light smoothing of `smooth` metres, so 1 m contours are not
// jagged by survey noise; 0 = none) and never cross ground with no data. Writes:
//   contours.geojson   LineStrings [E, N, H], properties elev and major (every 5 intervals), CRS EPSG:3763
//   contours.dxf       AutoCAD R12 DXF, 3D polylines at their height, layers CONTOUR_MINOR / CONTOUR_MAJOR
//   terrain.ply        mesh at `mesh step`, vertices = PT-TM06 minus `origin` (see info), heights absolute
//   contours.ply       the same lines as edges, same origin, for Blender
//   info.json          origin, extent, heights, counts
// Blender works in single precision, so the mesh and lines are shifted by a round `origin` (whole kilometres):
// real E = x + origin[0], real N = y + origin[1], height = z.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [dataDir, prefix, out, intArg = '1', stepArg = '1', smArg = '1', surfArg = 'MDT'] = process.argv.slice(2);
if (!dataDir || !prefix || !out) { console.error('usage: contours.mjs <dataDir> <area name start> <outDir> [interval] [mesh step] [smooth] [MDT|MDS]'); process.exit(1); }
const INT = Math.max(0.1, +intArg || 1), MSTEP = Math.max(0.5, +stepArg || 1), SMOOTH = Math.max(0, +smArg), BLOCK = 500, RES = 0.5;
const areas = JSON.parse(fs.readFileSync(path.join(dataDir, 'areas', 'list'), 'utf8'));
const area = areas.find(a => a.name.toLowerCase().startsWith(prefix.toLowerCase()));
if (!area) { console.error(`No saved area starting with "${prefix}". Saved: ${areas.map(a => a.name).join(' · ')}`); process.exit(1); }
const file = k => path.join(dataDir, 'sheets', encodeURIComponent(k));
const sheets = [];
for (const c of area.cells) for (const u of c.units) {
  if (!u.coll.startsWith(`${surfArg}-50cm`)) continue;
  const p = file(`${u.coll}/${u.num}/meta`); if (!fs.existsSync(p)) continue;
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  // DGT ties sheets at the centre of the corner pixel (x0 = -36999.75 for a sheet starting at -37000): use the corner.
  if (Math.abs((m.x0 / m.rx) % 1) === 0.5) { m.x0 -= m.rx / 2; m.y0 += m.ry / 2; }
  sheets.push({ ...u, m });
}
if (!sheets.length) { console.error(`"${area.name}" has no stored ${surfArg} 50 cm sheets.`); process.exit(1); }
const t0 = Date.now(), log = (...a) => console.error(`[${((Date.now() - t0) / 1000).toFixed(1)} s]`, ...a);

// 1. The 50 cm grid over all sheets.
const E0 = Math.min(...sheets.map(s => s.m.x0)), E1 = Math.max(...sheets.map(s => s.m.x0 + s.m.w * s.m.rx));
const N1 = Math.max(...sheets.map(s => s.m.y0)), N0 = Math.min(...sheets.map(s => s.m.y0 - s.m.h * s.m.ry));
const W = Math.round((E1 - E0) / RES), H = Math.round((N1 - N0) / RES);
let z = new Float32Array(W * H).fill(NaN);
for (const s of sheets) {
  const { m } = s, oi = Math.round((m.x0 - E0) / RES), oj = Math.round((N1 - m.y0) / RES);
  for (let by = 0; by < m.nby; by++) for (let bx = 0; bx < m.nbx; bx++) {
    const p = file(`${s.coll}/${s.num}/b${bx}_${by}`); if (!fs.existsSync(p)) continue;
    const raw = zlib.inflateSync(fs.readFileSync(p)), blk = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const bw = Math.min(BLOCK, m.w - bx * BLOCK), bh = blk.length / bw;
    for (let r = 0; r < bh; r++) {
      const j = oj + by * BLOCK + r; if (j < 0 || j >= H) continue;
      for (let c = 0; c < bw; c++) { const i = oi + bx * BLOCK + c, v = blk[r * bw + c]; if (i >= 0 && i < W && v > -1000 && v < 9000) z[j * W + i] = v; }
    }
  }
}
log(`grid ${W} × ${H} at 50 cm`);

// 2. Light smoothing (Gaussian, separable, ignoring missing points; missing stays missing).
if (SMOOTH > 0) {
  const sig = SMOOTH / RES, rad = Math.ceil(sig * 2.5), k = [];
  for (let d = -rad; d <= rad; d++) k.push(Math.exp(-(d * d) / (2 * sig * sig)));
  const pass = (src, horiz) => {
    const dst = new Float32Array(src.length);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const q = j * W + i; if (src[q] !== src[q]) { dst[q] = NaN; continue; }
      let s = 0, wsum = 0;
      for (let d = -rad; d <= rad; d++) {
        const x = horiz ? i + d : i, y = horiz ? j : j + d; if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const v = src[y * W + x]; if (v === v) { s += v * k[d + rad]; wsum += k[d + rad]; }
      }
      dst[q] = s / wsum;
    }
    return dst;
  };
  z = pass(pass(z, true), false);
  log(`smoothed (${SMOOTH} m)`);
}
let zmin = Infinity, zmax = -Infinity, have = 0;
for (const v of z) if (v === v) { have++; if (v < zmin) zmin = v; if (v > zmax) zmax = v; }
const origin = [Math.floor(E0 / 1000) * 1000, Math.floor(N0 / 1000) * 1000];
const ptE = i => E0 + (i + 0.5) * RES, ptN = j => N1 - (j + 0.5) * RES;

// 3. Contours: marching squares per level, segments chained into lines, then simplified (0.1 m).
const lines = [];
const L0 = Math.ceil(zmin / INT) * INT;
for (let lev = L0; lev <= zmax; lev = +(lev + INT).toFixed(6)) {
  const ends = new Map(), segs = [];
  // Edge ids: horizontal edge from (i,j) to (i+1,j) = 2q, vertical from (i,j) to (i,j+1) = 2q+1.
  const pt = (id) => {
    const q = id >> 1, i = q % W, j = (q - i) / W, a = z[q];
    if (id & 1) { const b = z[q + W], t = (lev - a) / (b - a); return [ptE(i), ptN(j + t)]; }
    const b = z[q + 1], t = (lev - a) / (b - a); return [ptE(i + t), ptN(j)];
  };
  for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const q = j * W + i, a = z[q], b = z[q + 1], c = z[q + W + 1], d = z[q + W];
    if (!(a === a && b === b && c === c && d === d)) continue;
    const idx = (a >= lev) | ((b >= lev) << 1) | ((c >= lev) << 2) | ((d >= lev) << 3);
    if (idx === 0 || idx === 15) continue;
    const top = 2 * q, bot = 2 * (q + W), left = 2 * q + 1, right = 2 * (q + 1) + 1;
    const add = (e1, e2) => { const s = segs.length; segs.push([e1, e2]); for (const e of [e1, e2]) { const l = ends.get(e); l ? l.push(s) : ends.set(e, [s]); } };
    switch (idx) {
      case 1: case 14: add(left, top); break;
      case 2: case 13: add(top, right); break;
      case 3: case 12: add(left, right); break;
      case 4: case 11: add(right, bot); break;
      case 6: case 9: add(top, bot); break;
      case 7: case 8: add(left, bot); break;
      case 5: case 10: {
        const mid = (a + b + c + d) / 4, hi = mid >= lev;
        if ((idx === 5) === hi) { add(left, bot); add(top, right); } else { add(left, top); add(right, bot); }
        break;
      }
    }
  }
  const used = new Uint8Array(segs.length);
  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue; used[s] = 1;
    const chain = [segs[s][0], segs[s][1]];
    for (const dir of [1, 0]) {          // grow from the tail, then from the head
      for (;;) {
        const e = dir ? chain[chain.length - 1] : chain[0], nxt = (ends.get(e) || []).find(t => !used[t]); if (nxt === undefined) break;
        used[nxt] = 1; const [p, r] = segs[nxt], o = p === e ? r : p;
        dir ? chain.push(o) : chain.unshift(o);
        if (o === chain[dir ? 0 : chain.length - 1]) break;   // closed ring
      }
    }
    if (chain.length < 4) continue;          // tiny specks (a couple of metres) are noise
    lines.push({ lev, pts: simplify(chain.map(pt), 0.1) });
  }
}
log(`${lines.length} contour lines from ${L0} to ${Math.floor(zmax / INT) * INT} m`);

function simplify(P, tol) {
  if (P.length < 3) return P;
  const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1; const st = [[0, P.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let best = -1, bd = tol;
    const [ax, ay] = P[a], [bx, by] = P[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((P[k][0] - ax) * dy - (P[k][1] - ay) * dx) / L; if (d > bd) { bd = d; best = k; } }
    if (best > 0) { keep[best] = 1; st.push([a, best], [best, b]); }
  }
  return P.filter((_, k) => keep[k]);
}

fs.mkdirSync(out, { recursive: true });
const major = lev => Math.abs(Math.round(lev / INT) % 5) === 0;
const r2 = v => Math.round(v * 100) / 100;

// GeoJSON (EPSG:3763).
fs.writeFileSync(path.join(out, 'contours.geojson'), JSON.stringify({
  type: 'FeatureCollection', name: `${area.name} contours ${INT} m`,
  crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::3763' } },
  features: lines.map(l => ({ type: 'Feature', properties: { elev: r2(l.lev), major: major(l.lev) }, geometry: { type: 'LineString', coordinates: l.pts.map(([e, n]) => [r2(e), r2(n), r2(l.lev)]) } })),
}));

// DXF R12: 3D polylines (flag 8), real coordinates.
const dx = ['0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n2\n',
  '0\nLAYER\n2\nCONTOUR_MINOR\n70\n0\n62\n8\n6\nCONTINUOUS\n', '0\nLAYER\n2\nCONTOUR_MAJOR\n70\n0\n62\n1\n6\nCONTINUOUS\n', '0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n'];
for (const l of lines) {
  const ly = major(l.lev) ? 'CONTOUR_MAJOR' : 'CONTOUR_MINOR', closed = l.pts.length > 2 && l.pts[0][0] === l.pts[l.pts.length - 1][0] && l.pts[0][1] === l.pts[l.pts.length - 1][1];
  let s = `0\nPOLYLINE\n8\n${ly}\n66\n1\n10\n0\n20\n0\n30\n${l.lev}\n70\n${8 | (closed ? 1 : 0)}\n`;
  for (const [e, n] of closed ? l.pts.slice(0, -1) : l.pts) s += `0\nVERTEX\n8\n${ly}\n10\n${r2(e)}\n20\n${r2(n)}\n30\n${r2(l.lev)}\n70\n32\n`;
  dx.push(s + `0\nSEQEND\n8\n${ly}\n`);
}
dx.push('0\nENDSEC\n0\nEOF\n');
fs.writeFileSync(path.join(out, 'contours.dxf'), dx.join(''));

// Contours as PLY edges, shifted by origin (for Blender).
{
  let nv = 0, ne = 0; for (const l of lines) { nv += l.pts.length; ne += l.pts.length - 1; }
  const vb = Buffer.alloc(nv * 12), eb = Buffer.alloc(ne * 8); let v = 0, e = 0;
  for (const l of lines) {
    l.pts.forEach(([E, N], k) => { vb.writeFloatLE(E - origin[0], v * 12); vb.writeFloatLE(N - origin[1], v * 12 + 4); vb.writeFloatLE(l.lev, v * 12 + 8); if (k) { eb.writeInt32LE(v - 1, e * 8); eb.writeInt32LE(v, e * 8 + 4); e++; } v++; });
  }
  const head = `ply\nformat binary_little_endian 1.0\ncomment ${area.name} contours every ${INT} m, EPSG:3763 minus origin ${origin}\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\nelement edge ${ne}\nproperty int vertex1\nproperty int vertex2\nend_header\n`;
  fs.writeFileSync(path.join(out, 'contours.ply'), Buffer.concat([Buffer.from(head), vb, eb]));
}

// Terrain mesh at MSTEP (averaged from the 50 cm grid), shifted by origin, heights absolute.
{
  const f = Math.max(1, Math.round(MSTEP / RES)), mw = Math.floor(W / f), mh = Math.floor(H / f), mz = new Float32Array(mw * mh);
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) {
    let s = 0, n = 0; for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) { const v = z[(j * f + b) * W + i * f + a]; if (v === v) { s += v; n++; } }
    mz[j * mw + i] = n ? s / n : NaN;
  }
  const vb = Buffer.alloc(mw * mh * 12);
  for (let j = 0, q = 0; j < mh; j++) for (let i = 0; i < mw; i++, q++) {
    vb.writeFloatLE(E0 + (i + 0.5) * f * RES - origin[0], q * 12); vb.writeFloatLE(N1 - (j + 0.5) * f * RES - origin[1], q * 12 + 4); vb.writeFloatLE(mz[q] === mz[q] ? mz[q] : zmin, q * 12 + 8);
  }
  const fb = Buffer.alloc((mw - 1) * (mh - 1) * 2 * 13); let nf = 0;
  for (let j = 0; j < mh - 1; j++) for (let i = 0; i < mw - 1; i++) {
    const a = j * mw + i, b = a + 1, c = a + mw, d = c + 1;
    if (!(mz[a] === mz[a] && mz[b] === mz[b] && mz[c] === mz[c] && mz[d] === mz[d])) continue;
    for (const [p, q2, r] of [[a, c, b], [b, c, d]]) { const o = nf * 13; fb.writeUInt8(3, o); fb.writeInt32LE(p, o + 1); fb.writeInt32LE(q2, o + 5); fb.writeInt32LE(r, o + 9); nf++; }
  }
  const head = `ply\nformat binary_little_endian 1.0\ncomment ${area.name} ${surfArg} step ${f * RES} m, EPSG:3763 minus origin ${origin}, heights absolute\nelement vertex ${mw * mh}\nproperty float x\nproperty float y\nproperty float z\nelement face ${nf}\nproperty list uchar int vertex_indices\nend_header\n`;
  fs.writeFileSync(path.join(out, 'terrain.ply'), Buffer.concat([Buffer.from(head), vb, fb.subarray(0, nf * 13)]));
  log(`mesh ${mw} × ${mh} at ${f * RES} m, ${nf} triangles`);
}

const info = { area: area.name, surface: surfArg, crs: 'EPSG:3763 (PT-TM06 / ETRS89)', heights: 'DGT orthometric heights, metres',
  origin, originNote: 'real E = x + origin[0], real N = y + origin[1], height = z', extent: [E0, N0, E1, N1], zmin: r2(zmin), zmax: r2(zmax),
  interval: INT, smoothM: SMOOTH, meshStep: Math.max(1, Math.round(MSTEP / RES)) * RES, lines: lines.length, sheets: sheets.map(s => s.num), coverage: +(have / (W * H)).toFixed(3) };
fs.writeFileSync(path.join(out, 'info.json'), JSON.stringify(info, null, 1));
console.log(JSON.stringify(info));
