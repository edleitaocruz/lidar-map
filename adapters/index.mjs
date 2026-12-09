// Registry of elevation sources. Each country is one module implementing:
//
//   id, name, attribution, licence, resolution, surfaces: ['dtm','dsm'] (or just one),
//   minZoom, maxZoom                 tile zooms this source serves
//   covers([w,s,e,n]) -> bool        cheap test: might this bbox have data?
//   status() -> { ready, message }   e.g. missing credentials
//   needsPrepare                     true if files must be downloaded before tiles can be cut
//   prepare(bbox, z) -> { units }    (optional) list the downloads a view needs
//   fetch(unit) -> {...}             (optional) perform one download
//   area({ lon, lat, rings }) ->    (optional) the 1 km download squares around a point, see pt-dgt
//   stored(units) -> [bool]          (optional) whether each downloaded unit is stored
//   tile(surf, z, x, y) -> { status: 'ok', png } | { status: 'missing' | 'unsearched' | 'outside' }
//
// To add a country, write adapters/<id>.mjs and add it to this list. Nothing else changes.
import ptDgt from './pt-dgt.mjs';
import ptMadeira from './pt-madeira.mjs';

export const adapters = [ptDgt, ptMadeira];
export const byId = id => adapters.find(a => a.id === id);
