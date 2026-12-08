// POST /api/fetch?src=pt-dgt&coll=MDT-50cm&num=169348 — download and store one sheet.
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';

export default async req => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const p = new URL(req.url).searchParams, a = byId(p.get('src'));
  if (!a || !a.fetch) return json({ error: 'unknown source' }, 400);
  const t = Date.now();
  try { return json({ ...(await a.fetch(Object.fromEntries(p))), ms: Date.now() - t }); }
  catch (e) { return json({ error: e.message, code: e.code || 'error' }, e.code === 'no-credentials' || e.code === 'bad-credentials' ? 401 : 502); }
};
export const config = { path: '/api/fetch' };
