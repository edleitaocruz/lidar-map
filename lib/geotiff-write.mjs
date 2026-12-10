// Writes a single-band Float32 GeoTIFF (deflate, no predictor, so every reader copes) that GDAL, QGIS
// and Blender GIS read: pixel-is-area, ModelPixelScale + ModelTiepoint at the top-left corner, EPSG code as
// ProjectedCSTypeGeoKey, and GDAL_NODATA.
import zlib from 'node:zlib';

/**
 * @param {Float32Array} z   rows top to bottom, w × h
 * @param {{w:number,h:number,x0:number,y0:number,rx:number,ry:number,epsg:number,nodata?:number,description?:string}} g
 *   x0, y0: top-left CORNER of the top-left pixel; rx, ry: pixel size (positive)
 */
export function writeGeoTiff(z, g) {
  const { w, h, x0, y0, rx, ry, epsg, nodata = -99999 } = g;
  const ROWS = 16, nStrips = Math.ceil(h / ROWS), strips = [];
  for (let s = 0; s < nStrips; s++) {
    const r0 = s * ROWS, rows = Math.min(ROWS, h - r0);
    const buf = Buffer.alloc(rows * w * 4);
    for (let k = 0; k < rows * w; k++) { let v = z[r0 * w + k]; if (!(v === v) || v < -1e5 || v > 1e5) v = nodata; buf.writeFloatLE(v, k * 4); }
    strips.push(zlib.deflateSync(buf, { level: 6 }));
  }
  const geoKeys = [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg];   // projected, pixel-is-area, EPSG
  const ascii = s => Buffer.from(s + '\0', 'latin1');
  const entries = [   // [tag, type, values] — types: 3 SHORT, 4 LONG, 12 DOUBLE, 2 ASCII
    [256, 4, [w]], [257, 4, [h]], [258, 3, [32]], [259, 3, [8]], [262, 3, [1]],
    ...(g.description ? [[270, 2, ascii(g.description)]] : []),
    [273, 4, strips.map(() => 0)], [277, 3, [1]], [278, 4, [ROWS]], [279, 4, strips.map(b => b.length)],
    [284, 3, [1]], [339, 3, [3]],
    [33550, 12, [rx, ry, 0]], [33922, 12, [0, 0, 0, x0, y0, 0]], [34735, 3, geoKeys], [42113, 2, ascii(String(nodata))],
  ];
  const size = (t, v) => (t === 2 ? v.length : v.length * { 3: 2, 4: 4, 12: 8 }[t]);
  const ifdSize = 2 + entries.length * 12 + 4;
  let off = 8 + ifdSize; const extra = [];
  const ifd = Buffer.alloc(ifdSize); ifd.writeUInt16LE(entries.length, 0);
  // Strip data goes after the out-of-line values; their offsets are filled in once known.
  entries.forEach(([tag, type, v], i) => {
    const e = 2 + i * 12, n = type === 2 ? v.length : v.length, bytes = size(type, v);
    ifd.writeUInt16LE(tag, e); ifd.writeUInt16LE(type, e + 2); ifd.writeUInt32LE(n, e + 4);
    const data = Buffer.alloc(bytes);
    if (type === 2) v.copy(data); else v.forEach((x, k) => (type === 3 ? data.writeUInt16LE(x, k * 2) : type === 4 ? data.writeUInt32LE(x, k * 4) : data.writeDoubleLE(x, k * 8)));
    if (bytes <= 4) data.copy(ifd, e + 8); else { ifd.writeUInt32LE(off, e + 8); extra.push({ tag, data, at: off }); off += bytes + (bytes & 1); }
  });
  let stripOff = off; const offsets = strips.map(b => { const o = stripOff; stripOff += b.length; return o; });
  const so = extra.find(x => x.tag === 273);
  if (so) offsets.forEach((o, k) => so.data.writeUInt32LE(o, k * 4));
  else ifd.writeUInt32LE(offsets[0], 2 + entries.findIndex(x => x[0] === 273) * 12 + 8);
  const head = Buffer.alloc(8); head.write('II', 0, 'latin1'); head.writeUInt16LE(42, 2); head.writeUInt32LE(8, 4);
  const parts = [head, ifd];
  for (const x of extra) { parts.push(x.data); if (x.data.length & 1) parts.push(Buffer.alloc(1)); }
  return Buffer.concat([...parts, ...strips]);
}
