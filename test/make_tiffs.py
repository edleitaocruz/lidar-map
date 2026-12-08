# Writes test GeoTIFFs in several encodings, plus the expected array, to check lib/tiff.mjs.
import struct, zlib, sys, numpy as np

def lzw_encode(data: bytes) -> bytes:
    # TIFF LZW, MSB-first, early change.
    out, acc, nbits = bytearray(), 0, 0
    def put(code, width):
        nonlocal acc, nbits
        acc = (acc << width) | code; nbits += width
        while nbits >= 8:
            nbits -= 8; out.append((acc >> nbits) & 255)
        acc &= (1 << nbits) - 1
    table = {bytes([i]): i for i in range(256)}
    nxt, width = 258, 9
    put(256, width)
    w = b''
    for b in data:
        wc = w + bytes([b])
        if wc in table: w = wc; continue
        put(table[w], width)
        table[wc] = nxt; nxt += 1
        if nxt + 1 > (1 << width) and width < 12: width += 1
        if nxt >= 4093:
            put(256, width); table = {bytes([i]): i for i in range(256)}; nxt, width = 258, 9
        w = bytes([b])
    if w: put(table[w], width)
    put(257, width)
    if nbits: out.append((acc << (8 - nbits)) & 255)
    return bytes(out)

def fp_predict(row: np.ndarray) -> bytes:
    # Floating point predictor (3): byte planes MSB first, then byte differencing.
    be = row.astype('>f4').tobytes()
    n = row.size
    planes = bytearray(4 * n)
    for c in range(n):
        for b in range(4): planes[b * n + c] = be[c * 4 + b]
    arr = np.frombuffer(bytes(planes), dtype=np.uint8).astype(np.int16)
    d = np.diff(arr, prepend=0) & 255
    d[0] = arr[0]
    return d.astype(np.uint8).tobytes()

def write(path, z, comp=1, pred=1, tile=None, rps=None, le=True, nodata='-99999'):
    h, w = z.shape
    E = '<' if le else '>'
    blocks = []
    if tile:
        tw = th = tile
        for by in range(0, h, th):
            for bx in range(0, w, tw):
                blk = np.full((th, tw), np.float32(-99999), np.float32)
                part = z[by:by+th, bx:bx+tw]; blk[:part.shape[0], :part.shape[1]] = part
                blocks.append(blk)
    else:
        rps = rps or h
        for by in range(0, h, rps): blocks.append(z[by:by+rps])
    enc = []
    for blk in blocks:
        if pred == 3: raw = b''.join(fp_predict(r) for r in blk)
        else: raw = blk.astype(E + 'f4').tobytes()
        if comp == 8: raw = zlib.compress(raw)
        elif comp == 5: raw = lzw_encode(raw)
        enc.append(raw)
    # layout: header, data, then IFD
    data = bytearray(); offs = []
    for e in enc: offs.append(8 + len(data)); data += e
    tags = []
    def tag(t, typ, vals): tags.append((t, typ, vals))
    tag(256, 4, [w]); tag(257, 4, [h]); tag(258, 3, [32]); tag(259, 3, [comp]); tag(262, 3, [1]); tag(277, 3, [1])
    if pred != 1: tag(317, 3, [pred])
    tag(339, 3, [3])
    if tile:
        tag(322, 3, [tile]); tag(323, 3, [tile]); tag(324, 4, offs); tag(325, 4, [len(e) for e in enc])
    else:
        tag(273, 4, offs); tag(278, 4, [rps]); tag(279, 4, [len(e) for e in enc])
    tag(33550, 12, [0.5, 0.5, 0.0]); tag(33922, 12, [0, 0, 0, -31000.0, 49000.0, 0.0])
    tag(34735, 3, [1, 1, 0, 1, 3072, 0, 1, 3763])
    tag(42113, 2, nodata.encode() + b'\0')
    tags.sort()
    ifd_off = 8 + len(data)
    extra = bytearray(); extra_base = ifd_off + 2 + 12 * len(tags) + 4
    entries = bytearray()
    size = {3: 2, 4: 4, 12: 8, 2: 1}
    fmt = {3: 'H', 4: 'I', 12: 'd'}
    for t, typ, vals in tags:
        if typ == 2: payload = vals; count = len(vals)
        else: payload = struct.pack(E + fmt[typ] * len(vals), *vals); count = len(vals)
        if len(payload) <= 4:
            entries += struct.pack(E + 'HHI', t, typ, count) + payload.ljust(4, b'\0')
        else:
            entries += struct.pack(E + 'HHII', t, typ, count, extra_base + len(extra)); extra += payload
            if len(extra) % 2: extra += b'\0'
    hdr = (b'II' if le else b'MM') + struct.pack(E + 'HI', 42, ifd_off)
    blob = hdr + data + struct.pack(E + 'H', len(tags)) + entries + struct.pack(E + 'I', 0) + extra
    open(path, 'wb').write(blob)

rng = np.random.default_rng(1)
z = (100 + np.cumsum(rng.normal(0, 0.05, (300, 260)), axis=1)).astype(np.float32)
z[5, 7] = -99999
np.save('/tmp/tiffs/expect.npy', z)
cases = {
  'none_strip.tif': dict(comp=1), 'deflate_tile.tif': dict(comp=8, tile=128), 'deflate_pred3_strip.tif': dict(comp=8, pred=3, rps=16),
  'lzw_strip.tif': dict(comp=5, rps=20), 'lzw_pred3_tile.tif': dict(comp=5, pred=3, tile=256), 'bigendian_deflate.tif': dict(comp=8, le=False, rps=50),
}
for name, kw in cases.items(): write('/tmp/tiffs/' + name, z, **kw)
print('wrote', len(cases))
