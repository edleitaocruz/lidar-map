// /api/export — saved areas' stored sheets as GeoTIFF files in a folder on this computer, for other software.
//   POST {id}            writes data/exports/<area name>/<DGT sheet name>.tif (EPSG:3763, Float32, no data -99999)
//                        plus a README.txt; answers {dir, files:[{name, bytes, surface}]}
//   POST {reveal: dir}   opens that folder (Finder on a Mac)
//   POST {names: id}     the area's DGT sheet names and whether each is stored (works hosted too)
// Only when the app runs on your own computer (node local.mjs): a hosted site has no folder to write to.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';
import { writeGeoTiff } from '../../lib/geotiff-write.mjs';

const BLOCK = 500;
const safe = s => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'area';

export default async req => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const body = await req.json().catch(() => ({}));
  const list = (await (await getStoreFor('areas')).getJSON('list')) || [];
  if (body.names) {
    const area = list.find(a => a.id === body.names); if (!area) return json({ error: 'no such area' }, 404);
    const sheets = await getStoreFor('sheets'), out = [];
    for (const u of area.cells.flatMap(c => c.units)) {
      const item = (await sheets.getJSON(`${u.coll}/${u.num}/item`)) || {};
      out.push({ name: item.id || `${u.coll}-${u.num}`, surface: u.coll.startsWith('MDS') ? 'MDS' : 'MDT', stored: !!(await sheets.getJSON(`${u.coll}/${u.num}/meta`)) });
    }
    return json({ sheets: out, local: !!process.env.LOCAL_STORE, folder: process.env.LOCAL_STORE ? path.join(path.resolve(process.env.LOCAL_STORE, 'exports'), safe(area.name)) : null });
  }
  if (!process.env.LOCAL_STORE) return json({ error: 'Saving files only works when the app runs on your own computer.' }, 400);
  const root = path.resolve(process.env.LOCAL_STORE, 'exports');

  if (body.reveal) {
    const dir = path.resolve(body.reveal);
    if (!dir.startsWith(root + path.sep)) return json({ error: 'not an export folder' }, 400);
    const cmd = process.platform === 'darwin' ? ['open', [dir]] : process.platform === 'win32' ? ['explorer', [dir]] : ['xdg-open', [dir]];
    try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref(); } catch {}
    return json({ ok: true });
  }

  const area = list.find(a => a.id === body.id); if (!area) return json({ error: 'no such area' }, 404);
  const sheets = await getStoreFor('sheets'), dir = path.join(root, safe(area.name));
  await fs.mkdir(dir, { recursive: true });
  const files = [];
  for (const u of area.cells.flatMap(c => c.units)) {
    const m = await sheets.getJSON(`${u.coll}/${u.num}/meta`); if (!m) continue;
    const item = (await sheets.getJSON(`${u.coll}/${u.num}/item`)) || {};
    const z = new Float32Array(m.w * m.h).fill(NaN);
    for (let by = 0; by < m.nby; by++) for (let bx = 0; bx < m.nbx; bx++) {
      const b = await sheets.getBytes(`${u.coll}/${u.num}/b${bx}_${by}`); if (!b) continue;
      const raw = zlib.inflateSync(b), blk = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
      const bw = Math.min(BLOCK, m.w - bx * BLOCK), bh = blk.length / bw;
      for (let r = 0; r < bh; r++) z.set(blk.subarray(r * bw, (r + 1) * bw), (by * BLOCK + r) * m.w + bx * BLOCK);
    }
    // DGT ties its sheets at the centre of the corner pixel; GeoTIFF here is tied at the corner (pixel is area).
    const half = Math.abs((m.x0 / m.rx) % 1) === 0.5;
    const x0 = half ? m.x0 - m.rx / 2 : m.x0, y0 = half ? m.y0 + m.ry / 2 : m.y0;   // the raster's own corner (sheets at the survey's edge are cut short)
    const name = `${safe(item.id || `${u.coll}-${u.num}`)}.tif`;
    const tif = writeGeoTiff(z, { w: m.w, h: m.h, x0, y0, rx: m.rx, ry: m.ry, epsg: m.epsg || 3763, description: `DGT ${item.id || u.coll + ' ' + u.num}, ${area.name}` });
    await fs.writeFile(path.join(dir, name), tif);
    files.push({ name, bytes: tif.length, surface: u.coll.startsWith('MDS') ? 'with trees (MDS)' : 'bare earth (MDT)' });
  }
  if (!files.length) return json({ error: 'This area has no stored sheets yet.' }, 400);
  await fs.writeFile(path.join(dir, 'README.txt'), [
    `${area.name}: DGT LiDAR sheets saved by LiDAR map on ${new Date().toISOString().slice(0, 10)}`,
    '',
    'Each file is one 1 km DGT sheet, single-band Float32 GeoTIFF:',
    '  coordinates  PT-TM06 / ETRS89 (EPSG:3763), metres',
    '  heights      DGT orthometric heights, metres',
    '  no data      -99999',
    '  MDT = bare earth, MDS = surface with trees and buildings; the name is DGT\'s sheet ID (sheet number, survey version)',
    '',
    ...files.map(f => `  ${f.name}   ${f.surface}`),
    '',
    'Source: © DGT – Direção-Geral do Território, LiDAR, CC BY 4.0.',
  ].join('\n'));
  return json({ dir, files });
};

export const config = { path: '/api/export' };
