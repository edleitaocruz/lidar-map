// GET /api/tile/:src/:surf/:z/:x/:y — Terrarium-encoded elevation tile (256 px, Web Mercator).
// 204 + X-Tile-Status tells the client the data is not downloaded yet (missing) or the area was not listed (unsearched).
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';

export default async (req, context) => {
  const { src, surf } = context.params, z = +context.params.z, x = +context.params.x, y = +String(context.params.y).replace(/\.png$/, '');
  const a = byId(src);
  if (!a || !a.surfaces.includes(surf) || ![z, x, y].every(Number.isInteger) || z < 0 || z > 22) return json({ error: 'bad tile' }, 400);
  try {
    const r = await a.tile(surf, z, x, y, { fineOnly: new URL(req.url).searchParams.get('f') === '1' });
    // Tiles change when an area is loaded, so the browser must not keep its own copy.
    if (r.status === 'ok') return new Response(r.png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', ...(r.partial ? { 'X-Tile-Partial': r.partial } : {}) } });
    return new Response(null, { status: 204, headers: { 'X-Tile-Status': r.status, 'Cache-Control': 'no-store' } });
  } catch (e) { return json({ error: e.message }, 502); }
};
export const config = { path: '/api/tile/:src/:surf/:z/:x/:y' };
