# LIDAR map

A personal viewer for high-resolution LiDAR terrain. Search a place and the title becomes its name.
Switch between **bare earth** (terrain model, DTM) and **with trees** (surface model, DSM), swipe between
them, shade the ground for archaeology (hillshade, multi-light, slope, local relief model, elevation,
canopy height, sky-view factor, positive/negative openness, Red Relief Image Map), lay it over a street
map or satellite imagery, and orbit it in 3D.

While you move around, the map shows the coarse global terrain (about 30 m). In the Area tab, **Quick look**
loads the 2 m LiDAR for everything on screen, only when you ask.
For full 50 cm detail, **drop a pin**: it shows the 1 km DGT square it falls in. **+** adds a ring of
squares around it (3 × 3, then rounding off towards a circle: 9, 21, 37… squares), **−** removes one.
Nothing downloads until you press **Load this area**. The panel shows how many sheets that costs and
warns when the area is bigger than this device handles comfortably (estimated from the memory the
browser reports, or a cautious guess where it reports none). Areas that don't suit a circle (a valley, a ridge) can be **drawn**: click points around it (finish on the first
point, double-click or Enter); every 1 km square the shape touches is chosen. **Edit squares** then adds or
removes single squares with a tap, for drawn and ring areas alike. The outline is kept with the area.
Loaded areas are kept in a list to reopen
or view in 3D; a ★ marks the one the app opens on (and HOME goes to).

The search box also takes coordinates in any common form: decimal degrees, degrees-minutes-seconds,
hemisphere letters (N/S/E/W/O), Google Maps / OpenStreetMap / Apple Maps links, `geo:` links,
PT-TM06 metres (EPSG:3763, the DGT grid) and UTM (with a zone, or zone 29N assumed).

Hillshade has five times of day (dawn, morning, midday, afternoon, dusk) with the sun's direction,
height and colours, or a custom light. The gear button on the map holds place names, the pin, the area squares and relief opacity (each set
separately in 2D and 3D; names and squares start off in 3D). Names are drawn flat at a fixed size, also in 3D.
A north arrow turns with the 3D view; click it to face north.
**Madeira and Porto Santo** use the regional terrain models of DROTe (Região Autónoma da Madeira), 5–10 m,
asked for tile by tile from its GeoServer (WCS) and kept; nothing to pin or download. The layers are found on the
server's own list at start (`MADEIRA_GEOSERVER` to change the address). Check with `node local.mjs --test-madeira`.
The Azores have no open detailed elevation yet; their 2024 LiDAR survey can be added the same way once published.

**Eye level:** in 3D, *Stand here* (or EYE on the map) and click a spot on the model: the camera stands 1.8 m
above it at true scale, with the ground about 2.4 km around you rebuilt from the sharpest data. Drag to look around,
scroll or pinch to zoom like binoculars, arrows/WASD to walk (Shift runs); the ground is rebuilt when you walk far.
Esc goes back to the bird's-eye view.

Place names come through the app's own server (`/api/labels`), which keeps them and falls back to another
OpenStreetMap Overpass server when one is busy (`OVERPASS_URLS` to change the list).

Settings also shows what is stored and can delete 50 cm sheets no saved area uses, or all 2 m terrain.
Removing a saved area offers to delete its downloaded data too (sheets other saved areas use are kept).
The full-screen button (or F) fills the screen; Esc leaves it.

## Run it on your own computer

Needs Node.js 20 or newer and git. In Terminal:

```
cd ~/projects
git clone https://github.com/edleitaocruz/lidar-map
cd lidar-map
node local.mjs
```

The first start asks for your DGT login (saved in `.dgt-login.json`, readable only by you), then opens
<http://localhost:8888>. Keep the Terminal window open while you use it; Ctrl+C stops it. Downloaded
sheets are kept in `data/`. To update later: `git pull`, then `node local.mjs` again.
`node local.mjs --forget-login` deletes the saved login.

## Data sources

| Where | Source | Detail | Bare earth / with trees |
|---|---|---|---|
| Portugal mainland | DGT national LiDAR 2024 (CC BY 4.0) | 2 m everywhere, 50 cm in areas you load | both |
| Everywhere else | Terrain Tiles, Mapzen & AWS Open Data (SRTM and others) | about 30 m | one model only |

Base layers: OpenStreetMap (map) and Esri World Imagery (satellite). Place-name labels over the relief are drawn by the page from OpenStreetMap
(villages, hamlets, farmsteads, peaks, archaeological sites) via the Overpass API, no key needed. Place search: Photon (komoot, as-you-type, biased to the view) merged with Nominatim.

### Portugal: DGT login

DGT only hands out its LiDAR to signed-in users (free account at <https://cdd.dgterritorio.gov.pt>).
Set these environment variables on the Netlify project (Project configuration → Environment variables):

- `DGT_EMAIL` — the account email
- `DGT_PASSWORD` — the password (tick *Contains secret values*)

Check the setup at `/api/status`: it tries the login and a search at Conímbriga and reports each step
(never the credentials).

DGT's portal refuses download requests from Node's own HTTP client (HTTP 500) but accepts the
same request from `curl`, so downloads go through `curl` (built into macOS). Sheets (1 km × 1 km) are
downloaded one at a time: the 2 m sheets of the view first (they follow the view), then the 50 cm sheets of
areas you load (they keep going wherever you look). Sheets and generated tiles are stored, so later visits are fast.

## How it works

- `public/` — the site. No libraries: a small Web Mercator tile engine (`app.js`), relief shading in the
  browser from raw elevation tiles, WebGL2 for 3D, Nominatim for place names.
- `netlify/functions/` — the API:
  - `GET /api/sources?bbox=w,s,e,n` — which detailed sources cover the view, and whether they are usable
  - `GET /api/prepare?src=&bbox=&z=` — the 2 m downloads a view needs (nearest first)
  - `GET /api/area?src=&lon=&lat=&rings=` — the 1 km squares of a pinned area, each with its 50 cm sheets and whether they are stored
  - `GET|POST|DELETE /api/areas` — the saved list of loaded areas
  - `POST /api/fetch?src=&coll=&num=` — download and store one sheet
  - `GET /api/tile/:src/:surf/:z/:x/:y` — 256 px Terrarium PNG (height = R·256 + G + B/256 − 32768);
    `204` with `X-Tile-Status: missing|unsearched` while data is not downloaded yet; from zoom 16, stored
    50 cm sheets are used where loaded and 2 m elsewhere (`X-Tile-Partial` when only the 50 cm part is ready)
  - `GET /api/status` — DGT login check
- `lib/` — GeoTIFF reader (strips/tiles, none/LZW/Deflate/ZSTD, predictors), PNG encoder, PT-TM06 and
  Web Mercator maths, DGT client, storage.
- `adapters/` — one module per country.

### Adding a country

Write `adapters/<id>.mjs` exporting an object with:

```
id, name, attribution, licence, resolution, surfaces: ['dtm','dsm'], minZoom, maxZoom
covers([w,s,e,n])  -> boolean            cheap coverage test
status()           -> { ready, message }
tile(surf, z, x, y) -> { status: 'ok', png } | { status: 'missing' | 'unsearched' | 'outside' }
needsPrepare, prepare(bbox, z), fetch(unit)   only if files must be downloaded first
area({ lon, lat, rings }), stored(units)      only for sources with downloadable detail squares
```

then add it to `adapters/index.mjs`. Sources with a coverage service (WCS, COG) usually only need
`tile()`. Candidates: Netherlands AHN (PDOK WCS/COG, 0.5 m, DTM+DSM), England Environment Agency
(WCS, 1 m, DTM+DSM), Spain IGN/CNIG (WCS, 5 m), USA USGS 3DEP (ImageServer, bare earth), France IGN
LiDAR HD.

## Local testing

```
node test/dev-server.mjs      # site + functions on http://localhost:8888, with a fake DGT
python3 test/browser.py       # headless walkthrough, screenshots in /tmp/shots
```

Open `http://localhost:8888/?global=/fake/global/{z}/{x}/{y}.png&mapurl=/fake/map/{z}/{x}/{y}.png&saturl=/fake/sat/{z}/{x}/{y}.png&geocoder=/fake/geo`
to run fully offline. `test/make_tiffs.py` writes GeoTIFFs in several encodings for the reader.

The DGT sign-in follows the `dgt_lidar` function of GMT.jl (GPL-2.0), itself based on qgispt/dgtcd_downer.
