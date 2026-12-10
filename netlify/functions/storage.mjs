// /api/storage — what is stored, and cleaning it up.
//   GET ?src=pt-dgt                       sizes: 50 cm sheets in saved areas (bare earth / with trees) or not, 2 m sheets, map pieces
//   POST ?src=pt-dgt {clean:'unused50'}   delete 50 cm sheets that no saved area uses (keep: [{coll,num}] also kept)
//   POST ?src=pt-dgt {clean:'all2m'}      delete every 2 m sheet (they come back with "Quick look")
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';

async function inAreas(src) {
  const list = (await (await getStoreFor('areas')).getJSON('list')) || [];
  return new Set(list.filter(a => a.src === src).flatMap(a => a.cells.flatMap(c => c.units.map(u => `${u.coll}/${u.num}`))));
}

export default async req => {
  const p = new URL(req.url).searchParams, a = byId(p.get('src') || 'pt-dgt');
  if (!a || !a.storage) return json({ error: 'unknown source' }, 400);
  const st = await a.storage(), used = await inAreas(a.id);
  const sum = (filter) => {
    let count = 0, bytes = 0; const units = [];
    for (const [c, e] of Object.entries(st.colls)) for (const [num, sh] of Object.entries(e.sheets)) {
      if (!filter(c, num)) continue; count++; bytes += sh.bytes; units.push({ coll: c, num });
    }
    return { count, bytes, units };
  };
  if (req.method === 'GET') {
    const strip = ({ count, bytes }) => ({ count, bytes });
    return json({
      inAreas: strip(sum((c, n) => c.endsWith('50cm') && used.has(`${c}/${n}`))),
      inAreasBare: strip(sum((c, n) => c === 'MDT-50cm' && used.has(`${c}/${n}`))),
      inAreasTrees: strip(sum((c, n) => c === 'MDS-50cm' && used.has(`${c}/${n}`))),
      unused50: strip(sum((c, n) => c.endsWith('50cm') && !used.has(`${c}/${n}`))),
      m2: strip(sum(c => c.endsWith('2m'))),
      tiles: st.tiles,
    });
  }
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({})), keep = new Set((body.keep || []).map(u => `${u.coll}/${u.num}`));
    let pick;
    if (body.clean === 'unused50') pick = sum((c, n) => c.endsWith('50cm') && !used.has(`${c}/${n}`) && !keep.has(`${c}/${n}`));
    else if (body.clean === 'all2m') pick = sum(c => c.endsWith('2m'));
    else return json({ error: 'clean must be unused50 or all2m' }, 400);
    const freed = await a.deleteUnits(pick.units);
    return json({ ok: true, deleted: pick.count, freed: freed || pick.bytes });
  }
  return json({ error: 'method not allowed' }, 405);
};
export const config = { path: '/api/storage' };
