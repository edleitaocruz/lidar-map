// GET /api/area?src=pt-dgt&lon=-8.49&lat=40.10&rings=2 — the 1 km squares of a pinned area, with
// the 50 cm sheets each square has and whether they are stored. Nothing is downloaded here.
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';

export default async req => {
  const p = new URL(req.url).searchParams, a = byId(p.get('src')), lon = Number(p.get('lon')), lat = Number(p.get('lat')), rings = Number(p.get('rings') || 0);
  if (!a || !Number.isFinite(lon) || !Number.isFinite(lat)) return json({ error: 'src, lon and lat required' }, 400);
  if (!a.area) return json({ error: 'This source has no downloadable areas' }, 400);
  if (!a.covers([lon, lat, lon, lat])) return json({ error: `${a.name} does not cover this point` }, 400);
  try { return json(await a.area({ lon, lat, rings })); }
  catch (e) { return json({ error: e.message, code: e.code || 'error' }, e.code === 'no-credentials' || e.code === 'bad-credentials' ? 401 : 502); }
};
export const config = { path: '/api/area' };
