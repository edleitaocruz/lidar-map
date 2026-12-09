// GET /api/labels?x=&y= — place names (villages, hamlets, peaks, archaeological sites) for one zoom-12 tile,
// fetched from OpenStreetMap's Overpass servers and kept, so each place's names load only once.
// Busy or failing servers are skipped for the next one; calls are spaced out to stay polite.
import { json } from '../../lib/http.mjs';
import { getStoreFor } from '../../lib/store.mjs';

const Z = 12, KEEP_DAYS = 60;
const servers = () => (process.env.OVERPASS_URLS || 'https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter').split(',');
let last = 0, chain = Promise.resolve();
const polite = () => (chain = chain.then(async () => { const w = last + 1000 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); last = Date.now(); }));

export default async req => {
  const p = new URL(req.url).searchParams, x = parseInt(p.get('x'), 10), y = parseInt(p.get('y'), 10), n = 2 ** Z;
  if (!(x >= 0 && x < n && y >= 0 && y < n)) return json({ error: 'x and y (zoom 12 tile) required' }, 400);
  const store = await getStoreFor('labels'), key = `${x}_${y}`, hit = await store.getJSON(key);
  if (hit && Date.now() - hit.t < KEEP_DAYS * 864e5) return json({ items: hit.items, cached: true });
  const lat = k => Math.atan(Math.sinh(Math.PI * (1 - 2 * k / n))) * 180 / Math.PI;
  const b = `${lat(y + 1).toFixed(5)},${(x / n * 360 - 180).toFixed(5)},${lat(y).toFixed(5)},${((x + 1) / n * 360 - 180).toFixed(5)}`;
  const q = `[out:json][timeout:25];(node["place"~"^(city|town|village|hamlet|suburb|neighbourhood|locality|isolated_dwelling)$"]["name"](${b});node["natural"="peak"]["name"](${b});nwr["historic"~"^(archaeological_site|ruins)$"]["name"](${b}););out center 400;`;
  let lastErr = '';
  for (const url of servers()) {
    try {
      await polite();
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LIDAR-map (personal use)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) { lastErr = `${new URL(url).host} ${r.status}`; continue; }
      const j = await r.json();
      const items = (j.elements || []).map(el => {
        const tg = el.tags || {}, la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
        return la == null ? null : { name: tg.name, kind: tg.place || (tg.natural === 'peak' ? 'peak' : tg.historic), lat: la, lon: lo, ele: tg.ele };
      }).filter(Boolean);
      await store.setJSON(key, { items, t: Date.now() });
      return json({ items });
    } catch (e) { lastErr = `${new URL(url).host} ${e.name === 'TimeoutError' ? 'timed out' : e.message}`; }
  }
  // All busy: an older copy is better than nothing.
  if (hit) return json({ items: hit.items, cached: true, stale: true });
  return json({ error: `Place-name servers busy (${lastErr})` }, 503);
};
export const config = { path: '/api/labels' };
