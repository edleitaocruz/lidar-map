// Encodes a 256x256 elevation grid as a Terrarium PNG: height = R*256 + G + B/256 - 32768.
// No-data (NaN) is written as 0,0,0, which decodes to -32768 and is treated as "no data" by the client.
import zlib from 'node:zlib';

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function terrariumPNG(z, w = 256, h = 256) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let r = 0; r < h; r++) {
    let o = r * (w * 3 + 1); raw[o++] = 0;
    for (let c = 0; c < w; c++, o += 3) {
      const v = z[r * w + c];
      if (v !== v) continue;
      const t = Math.max(0, Math.min(65535.996, v + 32768));
      const R = Math.floor(t / 256), G = Math.floor(t) - R * 256, B = Math.round((t - Math.floor(t)) * 256);
      raw[o] = R; raw[o + 1] = G; raw[o + 2] = Math.min(255, B);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
