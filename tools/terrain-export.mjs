// Export a saved area's stored 50 cm terrain for Blender (or other 3D tools), without the app running.
//
//   node tools/terrain-export.mjs <dataDir> <area name start> <outDir> [step m = 2] [MDT|MDS] [crop E0,N0,E1,N1]
//
// Reads the stored sheets (data/sheets), stitches them into one grid in PT-TM06 metres at `step` metres
// (averaging the 50 cm points; step 0.5 keeps every point), fills small holes from their edges, and writes:
//   terrain.ply      binary mesh, metres, x east, y north, z up from the lowest point (two triangles per cell)
//   height16.png     16-bit greyscale height image of the same grid (0 = lowest, 65535 = highest)
//   info.json        size, step, lowest/highest height, PT-TM06 corner, sheets used
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [dataDir, prefix, out, stepArg = '2', surfArg = 'MDT', cropArg] = process.argv.slice(2);
if (!dataDir || !prefix || !out) { console.error('usage: terrain-export.mjs <dataDir> <area name start> <outDir> [step] [MDT|MDS] [E0,N0,E1,N1]'); process.exit(1); }
const BLOCK = 500;
const areas = JSON.parse(fs.readFileSync(path.join(dataDir, 'areas', 'list'), 'utf8'));
const area = areas.find(a => a.name.toLowerCase().startsWith(prefix.toLowerCase()));
if (!area) { console.error(`No saved area starting with "${prefix}". Saved: ${areas.map(a => a.name).join(' · ')}`); process.exit(1); }
const file = k => path.join(dataDir, 'sheets', encodeURIComponent(k));

const sheets = [];
for (const c of area.cells) for (const u of c.units) {
  if (!u.coll.startsWith(`${surfArg}-50cm`)) continue;
  const p = file(`${u.coll}/${u.num}/meta`);
  if (fs.existsSync(p)) sheets.push({ ...u, m: JSON.parse(fs.readFileSync(p, 'utf8')) });
}
if (!sheets.length) { console.error(`"${area.name}" has no stored ${surfArg} 50 cm sheets.`); process.exit(1); }

let E0 = Math.min(...sheets.map(s => s.m.x0)), E1 = Math.max(...sheets.map(s => s.m.x0 + s.m.w * s.m.rx));
let N1 = Math.max(...sheets.map(s => s.m.y0)), N0 = Math.min(...sheets.map(s => s.m.y0 - s.m.h * s.m.ry));
if (cropArg) { const [a, b, c, d] = cropArg.split(',').map(Number); E0 = Math.max(E0, a); N0 = Math.max(N0, b); E1 = Math.min(E1, c); N1 = Math.min(N1, d); }
const step = Math.max(0.5, Number(stepArg) || 2), W = Math.floor((E1 - E0) / step), H = Math.floor((N1 - N0) / step);
if (W * H > 40e6) { console.error(`That is ${W}×${H} points; use a larger step or a crop.`); process.exit(1); }

// Average the 50 cm points falling in each output cell.
const sum = new Float64Array(W * H), cnt = new Uint16Array(W * H);
for (const s of sheets) {
  const { m } = s;
  for (let by = 0; by < m.nby; by++) for (let bx = 0; bx < m.nbx; bx++) {
    const p = file(`${s.coll}/${s.num}/b${bx}_${by}`); if (!fs.existsSync(p)) continue;
    const raw = zlib.inflateSync(fs.readFileSync(p)), blk = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const bw = Math.min(BLOCK, m.w - bx * BLOCK), bh = blk.length / bw;
    for (let r = 0; r < bh; r++) {
      const N = m.y0 - (by * BLOCK + r + 0.5) * m.ry, gj = Math.floor((N1 - N) / step); if (gj < 0 || gj >= H) continue;
      for (let c = 0; c < bw; c++) {
        const v = blk[r * bw + c]; if (!(v > -1000 && v < 9000)) continue;
        const E = m.x0 + (bx * BLOCK + c + 0.5) * m.rx, gi = Math.floor((E - E0) / step); if (gi < 0 || gi >= W) continue;
        sum[gj * W + gi] += v; cnt[gj * W + gi]++;
      }
    }
  }
}
let z = new Float32Array(W * H);
for (let i = 0; i < z.length; i++) z[i] = cnt[i] ? sum[i] / cnt[i] : NaN;

// Fill small holes (no ground points: water, removed buildings) from their edges inward, up to ~40 m.
let holes = 0;
for (let pass = 0; pass < Math.ceil(40 / step); pass++) {
  const nz = z.slice(); let filled = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const q = j * W + i; if (z[q] === z[q]) continue;
    let s = 0, n = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const x = i + dx, y = j + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const v = z[y * W + x]; if (v === v) { s += v; n++; }
    }
    if (n >= 3) { nz[q] = s / n; filled++; }
  }
  z = nz; holes += filled; if (!filled) break;
}

let zmin = Infinity, zmax = -Infinity, nan = 0;
for (const v of z) { if (v === v) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } else nan++; }
fs.mkdirSync(out, { recursive: true });

// Binary PLY mesh.
const verts = Buffer.alloc(W * H * 12);
for (let j = 0, q = 0; j < H; j++) for (let i = 0; i < W; i++, q++) {
  verts.writeFloatLE((i + 0.5) * step - W * step / 2, q * 12);
  verts.writeFloatLE(H * step / 2 - (j + 0.5) * step, q * 12 + 4);
  verts.writeFloatLE(z[q] === z[q] ? z[q] - zmin : 0, q * 12 + 8);
}
const faces = [];
let nf = 0; const fb = Buffer.alloc((W - 1) * (H - 1) * 2 * 13);
for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
  const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
  if (!(z[a] === z[a] && z[b] === z[b] && z[c] === z[c] && z[d] === z[d])) continue;
  for (const [p, q2, r] of [[a, c, b], [b, c, d]]) { const o = nf * 13; fb.writeUInt8(3, o); fb.writeInt32LE(p, o + 1); fb.writeInt32LE(q2, o + 5); fb.writeInt32LE(r, o + 9); nf++; }
}
const head = `ply\nformat binary_little_endian 1.0\ncomment ${area.name} ${surfArg} step ${step} m, PT-TM06 corner ${E0},${N1}\nelement vertex ${W * H}\nproperty float x\nproperty float y\nproperty float z\nelement face ${nf}\nproperty list uchar int vertex_indices\nend_header\n`;
fs.writeFileSync(path.join(out, 'terrain.ply'), Buffer.concat([Buffer.from(head), verts, fb.subarray(0, nf * 13)]));

// 16-bit greyscale PNG of the same grid.
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = b => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const rows = Buffer.alloc(H * (1 + W * 2)), span = Math.max(1e-6, zmax - zmin);
for (let j = 0; j < H; j++) { const o = j * (1 + W * 2); for (let i = 0; i < W; i++) { const v = z[j * W + i]; rows.writeUInt16BE(v === v ? Math.round((v - zmin) / span * 65535) : 0, o + 1 + i * 2); } }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 16; ihdr[9] = 0;
fs.writeFileSync(path.join(out, 'height16.png'), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0))]));

const info = { area: area.name, surface: surfArg, step, W, H, sizeM: [W * step, H * step], zmin, zmax, ptCorner: [E0, N1], sheets: sheets.map(s => s.num), holesFilled: holes, stillEmpty: nan, faces: nf };
fs.writeFileSync(path.join(out, 'info.json'), JSON.stringify(info, null, 1));
console.log(JSON.stringify(info));
