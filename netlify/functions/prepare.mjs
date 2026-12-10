// GET /api/prepare?src=pt-dgt&bbox=w,s,e,n&z=17[&surfaces=dtm] — the downloads this view needs, nearest first.
// surfaces limits the list (e.g. bare earth only); default: every surface the source has.
import { byId } from '../../adapters/index.mjs';
import { json, parseBbox } from '../../lib/http.mjs';

export default async req => {
  const p = new URL(req.url).searchParams, a = byId(p.get('src')), bbox = parseBbox(p.get('bbox')), z = Number(p.get('z'));
  if (!a || !bbox || !Number.isFinite(z)) return json({ error: 'src, bbox and z required' }, 400);
  if (!a.prepare) return json({ units: [] });
  const surfaces = (p.get('surfaces') || '').split(',').filter(x => (a.surfaces || []).includes(x));
  try { return json(await a.prepare(bbox, z, surfaces.length ? surfaces : null)); }
  catch (e) { return json({ error: e.message, code: e.code || 'error' }, e.code === 'no-credentials' || e.code === 'bad-credentials' ? 401 : 502); }
};
export const config = { path: '/api/prepare' };
