// GET /api/sources?bbox=w,s,e,n — which detailed sources cover this view, and are they usable.
import { adapters } from '../../adapters/index.mjs';
import { json, parseBbox } from '../../lib/http.mjs';

export default async req => {
  const bbox = parseBbox(new URL(req.url).searchParams.get('bbox'));
  if (!bbox) return json({ error: 'bbox=w,s,e,n required' }, 400);
  const out = [];
  for (const a of adapters) {
    if (!a.covers(bbox)) continue;
    let st; try { st = await a.status(); } catch (e) { st = { ready: false, message: e.message }; }
    out.push({ id: a.id, name: a.name, attribution: a.attribution, licence: a.licence, resolution: a.resolution, surfaces: a.surfaces, minZoom: a.minZoom, maxZoom: a.maxZoom, needsPrepare: !!a.needsPrepare, areas: !!a.area, ...st });
  }
  return json({ sources: out });
};
export const config = { path: '/api/sources' };
