// /api/areas — the saved list of loaded areas.
//   GET                 list, newest first, with how many of each area's sheets are stored
//   POST  {area}        add or update one area
//   POST  {rename: id, name} rename one
//   POST  {district: id, name} remember which district an area is in (the list is grouped by district)
//   POST  {landing: id} choose the area the app opens on (null for none)
//   POST  {dropTrees: id} keep only the area's bare earth: its "with trees" sheets leave the area, and are
//                       deleted unless another saved area uses them
// An area has trees when its sheets include surface (MDS) ones; bare earth only otherwise.
//   POST  {merge: id, into: id} join two areas of the same source: the squares of both under the name of "into";
//                       the merged one leaves the list. No data is downloaded or deleted.
//   DELETE ?id=…        remove one from the list (downloaded data is kept)
//   DELETE ?id=…&data=1 also delete its downloaded 50 cm sheets that no other saved area uses
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';

const KEY = 'list';
const isTree = u => /^MDS-/.test(u.coll);
const num = v => Number.isFinite(+v) ? +v : null;

function clean(a) {
  if (!a || typeof a !== 'object' || !/^[\w-]{1,40}$/.test(a.id || '') || !byId(a.src)) return null;
  const cells = Array.isArray(a.cells) ? a.cells.slice(0, 400) : [];
  return {
    id: a.id, src: a.src, name: String(a.name || 'Area').slice(0, 120), custom: !!a.custom, district: a.district ? String(a.district).slice(0, 60) : null, lon: num(a.lon), lat: num(a.lat), rings: Math.max(0, Math.min(20, num(a.rings) || 0)), t: Date.now(),
    shape: Array.isArray(a.shape) ? a.shape.slice(0, 500).filter(p => Array.isArray(p) && num(p[0]) != null && num(p[1]) != null).map(p => [num(p[0]), num(p[1])]) : null,
    ids: Array.isArray(a.ids) ? a.ids.slice(0, 2000).map(String).filter(x => /^-?\d+_-?\d+$/.test(x)) : null,
    cells: cells.map(c => ({
      ring: (Array.isArray(c.ring) ? c.ring : []).slice(0, 8).map(p => [num(p[0]), num(p[1])]),
      units: (Array.isArray(c.units) ? c.units : []).slice(0, 4).map(u => ({ coll: String(u.coll).slice(0, 30), num: String(u.num).slice(0, 30) })),
    })),
  };
}

export default async req => {
  const store = await getStoreFor('areas'), list = (await store.getJSON(KEY)) || [];
  if (req.method === 'GET') {
    const out = [], uses = new Map();
    for (const a of list) for (const u of new Set(a.cells.flatMap(c => c.units.map(u => `${u.coll}/${u.num}`)))) uses.set(u, (uses.get(u) || 0) + 1);
    for (const a of list) {
      const src = byId(a.src), units = a.cells.flatMap(c => c.units), st = src && src.stored ? await src.stored(units) : units.map(() => false);
      let i = 0;
      const mine = (u, k) => st[k] && uses.get(`${u.coll}/${u.num}`) === 1;
      const own = units.filter(mine).length, ownTrees = units.filter((u, k) => mine(u, k) && isTree(u)).length;
      out.push({ ...a, cells: a.cells.map(c => ({ ring: c.ring, n: c.units.length, s: c.units.reduce(acc => acc + (st[i++] ? 1 : 0), 0) })), stored: st.filter(Boolean).length, total: units.length, own, trees: units.some(isTree), ownTrees,
        treesPart: units.some(isTree) && a.cells.some(c => c.units.length && !c.units.some(isTree)) });   // after joining a bare area to one with trees
    }
    const landing = (await store.getJSON('landing')) || null;
    return json({ areas: out.sort((x, y) => y.t - x.t), landing: list.some(a => a.id === landing) ? landing : null });
  }
  if (req.method === 'POST') {
    const body = await req.json().catch(() => null);
    if (body && body.rename && !body.id) {
      const name = String(body.name || '').trim().slice(0, 120);
      if (!name) return json({ error: 'empty name' }, 400);
      await store.setJSON(KEY, list.map(a => (a.id === body.rename ? { ...a, name, custom: true } : a)));
      return json({ ok: true });
    }
    if (body && body.district && !body.id) {
      // The district an area lies in (worked out once by the app from its middle), for grouping the list.
      const name = String(body.name || '').trim().slice(0, 60); if (!name) return json({ error: 'empty district' }, 400);
      await store.setJSON(KEY, list.map(a => (a.id === body.district ? { ...a, district: name } : a)));
      return json({ ok: true });
    }
    if (body && body.dropTrees && !body.id) {
      const a = list.find(x => x.id === body.dropTrees); if (!a) return json({ error: 'no such area' }, 404);
      const trees = a.cells.flatMap(c => c.units.filter(isTree));
      const next = list.map(x => (x.id === a.id ? { ...x, cells: x.cells.map(c => ({ ...c, units: c.units.filter(u => !isTree(u)) })) } : x));
      await store.setJSON(KEY, next);
      const kept = new Set(next.flatMap(x => x.cells.flatMap(c => c.units.map(u => `${u.coll}/${u.num}`))));
      const units = [...new Map(trees.filter(u => !kept.has(`${u.coll}/${u.num}`)).map(u => [`${u.coll}/${u.num}`, u])).values()];
      const src = byId(a.src);
      const freed = src && src.deleteUnits && units.length ? await src.deleteUnits(units) : 0;
      return json({ ok: true, deleted: units.length, freed });
    }
    if (body && body.merge && body.into && !body.id) {
      const a = list.find(x => x.id === body.into), b = list.find(x => x.id === body.merge);
      if (!a || !b || a.id === b.id) return json({ error: 'no such area' }, 404);
      if (a.src !== b.src) return json({ error: 'These two areas come from different sources and cannot be joined.' }, 400);
      const src = byId(a.src);
      // Each area's square ids: saved, or (for a ring or drawn area) worked out again from how it was made.
      const idsOf = async x => x.ids && x.ids.length ? x.ids
        : ((await src.area(x.shape && x.shape.length >= 3 ? { poly: x.shape } : { lon: x.lon, lat: x.lat, rings: x.rings })).ids || []);
      let ids;
      try { ids = [...new Set([...(await idsOf(a)), ...(await idsOf(b))])]; } catch (e) { return json({ error: `Could not work out the squares: ${e.message}` }, 502); }
      const max = src.maxCells || 400;
      if (ids.length > max) return json({ error: `Together they make ${ids.length} squares; the most is ${max}.` }, 400);
      // Squares are the same 1 km sheets, so they match by their corners; their sheets are pooled.
      const cells = new Map();
      for (const c of [...a.cells, ...b.cells]) {
        const k = JSON.stringify(c.ring), have = cells.get(k) || { ring: c.ring, units: [] };
        for (const u of c.units) if (!have.units.some(v => v.coll === u.coll && v.num === u.num)) have.units.push(u);
        cells.set(k, have);
      }
      const merged = { ...a, ids, shape: null, rings: 0, cells: [...cells.values()], t: Date.now() };
      await store.setJSON(KEY, [merged, ...list.filter(x => x.id !== a.id && x.id !== b.id)]);
      if ((await store.getJSON('landing')) === b.id) await store.setJSON('landing', a.id);
      return json({ ok: true, squares: ids.length, trees: merged.cells.some(c => c.units.some(isTree)), partTrees: a.cells.some(c => c.units.some(isTree)) !== b.cells.some(c => c.units.some(isTree)) });
    }
    if (body && 'landing' in body && !body.id) {
      const id = body.landing && list.some(a => a.id === body.landing) ? body.landing : null;
      await store.setJSON('landing', id);
      return json({ ok: true, landing: id });
    }
    const a = clean(body);
    if (!a || a.lon == null || a.lat == null) return json({ error: 'bad area' }, 400);
    const prev = list.find(x => x.id === a.id); if (!a.district && prev && prev.district) a.district = prev.district;   // kept when the squares change
    const next = [a, ...list.filter(x => x.id !== a.id)].slice(0, 100);
    await store.setJSON(KEY, next);
    return json({ ok: true });
  }
  if (req.method === 'DELETE') {
    const q = new URL(req.url).searchParams, id = q.get('id'), gone = list.find(x => x.id === id), rest = list.filter(x => x.id !== id);
    await store.setJSON(KEY, rest);
    let freed = 0, deleted = 0;
    if (gone && q.get('data') === '1') {
      // Only sheets that no remaining saved area needs.
      const kept = new Set(rest.flatMap(a => a.cells.flatMap(c => c.units.map(u => `${u.coll}/${u.num}`))));
      const units = [...new Map(gone.cells.flatMap(c => c.units).filter(u => !kept.has(`${u.coll}/${u.num}`)).map(u => [`${u.coll}/${u.num}`, u])).values()];
      const src = byId(gone.src);
      if (src && src.deleteUnits && units.length) { freed = await src.deleteUnits(units); deleted = units.length; }
    }
    return json({ ok: true, deleted, freed });
  }
  return json({ error: 'method not allowed' }, 405);
};
export const config = { path: '/api/areas' };
