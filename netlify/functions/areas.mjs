// /api/areas — the saved list of loaded areas.
//   GET                 list, newest first, with how many of each area's sheets are stored
//   POST  {area}        add or update one area
//   POST  {rename: id, name} rename one
//   POST  {landing: id} choose the area the app opens on (null for none)
//   DELETE ?id=…        remove one from the list (downloaded data is kept)
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';

const KEY = 'list';
const num = v => Number.isFinite(+v) ? +v : null;

function clean(a) {
  if (!a || typeof a !== 'object' || !/^[\w-]{1,40}$/.test(a.id || '') || !byId(a.src)) return null;
  const cells = Array.isArray(a.cells) ? a.cells.slice(0, 400) : [];
  return {
    id: a.id, src: a.src, name: String(a.name || 'Area').slice(0, 120), lon: num(a.lon), lat: num(a.lat), rings: Math.max(0, Math.min(20, num(a.rings) || 0)), t: Date.now(),
    cells: cells.map(c => ({
      ring: (Array.isArray(c.ring) ? c.ring : []).slice(0, 8).map(p => [num(p[0]), num(p[1])]),
      units: (Array.isArray(c.units) ? c.units : []).slice(0, 4).map(u => ({ coll: String(u.coll).slice(0, 30), num: String(u.num).slice(0, 30) })),
    })),
  };
}

export default async req => {
  const store = await getStoreFor('areas'), list = (await store.getJSON(KEY)) || [];
  if (req.method === 'GET') {
    const out = [];
    for (const a of list) {
      const src = byId(a.src), units = a.cells.flatMap(c => c.units), st = src && src.stored ? await src.stored(units) : units.map(() => false);
      let i = 0;
      out.push({ ...a, cells: a.cells.map(c => ({ ring: c.ring, n: c.units.length, s: c.units.reduce(acc => acc + (st[i++] ? 1 : 0), 0) })), stored: st.filter(Boolean).length, total: units.length });
    }
    const landing = (await store.getJSON('landing')) || null;
    return json({ areas: out.sort((x, y) => y.t - x.t), landing: list.some(a => a.id === landing) ? landing : null });
  }
  if (req.method === 'POST') {
    const body = await req.json().catch(() => null);
    if (body && body.rename && !body.id) {
      const name = String(body.name || '').trim().slice(0, 120);
      if (!name) return json({ error: 'empty name' }, 400);
      await store.setJSON(KEY, list.map(a => (a.id === body.rename ? { ...a, name } : a)));
      return json({ ok: true });
    }
    if (body && 'landing' in body && !body.id) {
      const id = body.landing && list.some(a => a.id === body.landing) ? body.landing : null;
      await store.setJSON('landing', id);
      return json({ ok: true, landing: id });
    }
    const a = clean(body);
    if (!a || a.lon == null || a.lat == null) return json({ error: 'bad area' }, 400);
    const next = [a, ...list.filter(x => x.id !== a.id)].slice(0, 100);
    await store.setJSON(KEY, next);
    return json({ ok: true });
  }
  if (req.method === 'DELETE') {
    const id = new URL(req.url).searchParams.get('id');
    await store.setJSON(KEY, list.filter(x => x.id !== id));
    return json({ ok: true });
  }
  return json({ error: 'method not allowed' }, 405);
};
export const config = { path: '/api/areas' };
