// GET /api/labels?x=&y= — place names (villages, hamlets, peaks, archaeological sites, geological features) for one zoom-12 tile,
// fetched from OpenStreetMap's Overpass servers and kept, so each place's names load only once.
// Busy or failing servers are skipped for the next one; calls are spaced out to stay polite.
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';

const Z = 11, KEEP_DAYS = 60;
const servers = () => (process.env.OVERPASS_URLS || 'https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter').split(',');
let last = 0, chain = Promise.resolve();
const polite = () => (chain = chain.then(async () => { const w = last + 1000 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); last = Date.now(); }));

/** One Overpass call; rejects on HTTP errors or a bad answer. */
async function ask(url, q, signal) {
  const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LIDAR-map (personal use)' }, signal });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  const j = await r.json();
  if (!Array.isArray(j.elements)) throw new Error(`${new URL(url).host} bad answer`);
  return j;
}

/** Asks the first server; if it hasn't answered within 4 s (or fails), the next one too. The first good answer wins. */
function hedged(q) {
  const list = servers(), ctl = list.map(() => new AbortController());
  return new Promise((resolve, reject) => {
    let left = list.length, done = false, errs = [];
    const start = i => {
      if (done || i >= list.length) return;
      polite().then(() => {
        if (done) return;
        const t = setTimeout(() => start(i + 1), 4000);
        ask(list[i], q, AbortSignal.any([ctl[i].signal, AbortSignal.timeout(30000)]))
          .then(j => { if (done) return; done = true; clearTimeout(t); ctl.forEach((c, k) => k !== i && c.abort()); resolve(j); })
          .catch(e => { clearTimeout(t); errs.push(e.name === 'TimeoutError' ? `${new URL(list[i]).host} timed out` : e.message); if (--left === 0 && !done) reject(new Error(errs.join(', '))); else start(i + 1); });
      });
    };
    start(0);
  });
}

export default async req => {
  const p = new URL(req.url).searchParams, x = parseInt(p.get('x'), 10), y = parseInt(p.get('y'), 10), n = 2 ** Z;
  if (!(x >= 0 && x < n && y >= 0 && y < n)) return json({ error: `x and y (zoom ${Z} tile) required` }, 400);
  const store = await getStoreFor('labels'), key = `v2_z${Z}_${x}_${y}`, hit = await store.getJSON(key);   // v2: with geological features
  if (hit && Date.now() - hit.t < KEEP_DAYS * 864e5) return json({ items: hit.items, cached: true });
  const lat = k => Math.atan(Math.sinh(Math.PI * (1 - 2 * k / n))) * 180 / Math.PI;
  const b = `${lat(y + 1).toFixed(5)},${(x / n * 360 - 180).toFixed(5)},${lat(y).toFixed(5)},${((x + 1) / n * 360 - 180).toFixed(5)}`;
  const q = `[out:json][timeout:25];(node["place"~"^(city|town|village|hamlet|suburb|neighbourhood|locality|isolated_dwelling)$"]["name"](${b});node["natural"="peak"]["name"](${b});nwr["historic"~"^(archaeological_site|ruins)$"]["name"](${b});` +
    // Geology volunteers have mapped: caves, outcrops and fossil sites, named rocks, arches, cliffs, gorges, volcanoes, waterfalls.
    `node["natural"="cave_entrance"]["name"](${b});nwr["geological"]["name"](${b});nwr["natural"~"^(rock|stone|arch|cliff|gorge|sinkhole|volcano|dune)$"]["name"](${b});node["waterway"="waterfall"]["name"](${b}););out center 2000;`;
  try {
    const j = await hedged(q);
    const items = j.elements.map(el => {
      const tg = el.tags || {}, la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
      return la == null ? null : { name: tg.name, kind: tg.place || (tg.natural === 'peak' ? 'peak' : tg.historic || (tg.geological ? 'geological' : tg.waterway === 'waterfall' ? 'waterfall' : tg.natural)), geo: tg.geological, lat: la, lon: lo, ele: tg.ele };
    }).filter(Boolean);
    await store.setJSON(key, { items, t: Date.now() });
    return json({ items });
  } catch (e) {
    // All busy: an older copy is better than nothing.
    // That includes the copy kept before geological features were added.
    const old = hit || await store.getJSON(`z${Z}_${x}_${y}`);
    if (old) return json({ items: old.items, cached: true, stale: true });
    return json({ error: `Place-name servers busy (${e.message})` }, 503);
  }
};
export const config = { path: '/api/labels' };
