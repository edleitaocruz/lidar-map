// The 1 km squares of an area, with the 50 cm sheets each square has and whether they are stored.
// Nothing is downloaded here.
//   GET  /api/area?src=pt-dgt&lon=-8.49&lat=40.10&rings=2        a pin and rings
//   POST /api/area?src=pt-dgt  { poly: [[lon,lat],…] }            every square a drawn shape touches
//   POST /api/area?src=pt-dgt  { ids: ['i_j',…], toggle: [lon,lat] }  chosen squares, one added or removed
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';

export default async req => {
  const p = new URL(req.url).searchParams, a = byId(p.get('src'));
  if (!a) return json({ error: 'src required' }, 400);
  if (!a.area) return json({ error: 'This source has no downloadable areas' }, 400);
  let q;
  if (req.method === 'POST') {
    const b = await req.json().catch(() => null);
    if (!b) return json({ error: 'JSON body required' }, 400);
    const num = v => Number.isFinite(+v);
    q = {
      poly: Array.isArray(b.poly) ? b.poly.slice(0, 500).filter(pt => Array.isArray(pt) && num(pt[0]) && num(pt[1])).map(pt => [+pt[0], +pt[1]]) : null,
      ids: Array.isArray(b.ids) ? b.ids.slice(0, 2000).map(String) : null,
      toggle: Array.isArray(b.toggle) && num(b.toggle[0]) && num(b.toggle[1]) ? [+b.toggle[0], +b.toggle[1]] : null,
    };
    const any = (q.poly && q.poly[0]) || q.toggle;
    if (any && !a.covers([any[0], any[1], any[0], any[1]])) return json({ error: `${a.name} does not cover this place` }, 400);
  } else {
    const lon = Number(p.get('lon')), lat = Number(p.get('lat')), rings = Number(p.get('rings') || 0);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return json({ error: 'lon and lat required' }, 400);
    if (!a.covers([lon, lat, lon, lat])) return json({ error: `${a.name} does not cover this point` }, 400);
    q = { lon, lat, rings };
  }
  try { return json(await a.area(q)); }
  catch (e) { return json({ error: e.message, code: e.code || 'error' }, e.code === 'too-big' ? 400 : e.code === 'no-credentials' || e.code === 'bad-credentials' ? 401 : 502); }
};
export const config = { path: '/api/area' };
