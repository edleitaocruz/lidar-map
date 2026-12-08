# LIDAR map

A personal viewer for high-resolution LiDAR terrain. Search a place and the title becomes its name.
Switch between **bare earth** (terrain model, DTM) and **with trees** (surface model, DSM), swipe between
them, shade the ground for archaeology (hillshade, multi-light, slope, local relief model, elevation,
canopy height), lay it over a street map or satellite imagery, and orbit it in 3D.

Only what is on screen is loaded, at the detail the zoom needs, so large areas and phones both work.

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
| Portugal mainland | DGT national LiDAR 2024 (CC BY 4.0) | 50 cm (2 m when zoomed out) | both |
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
same request from `curl`, so downloads go through `curl` (built into macOS). The first visit to an area downloads the DGT sheets (1 km × 1 km each) one at a time; the panel shows
progress. Sheets and generated tiles are kept in Netlify Blobs, so later visits are fast.

## How it works

- `public/` — the site. No libraries: a small Web Mercator tile engine (`app.js`), relief shading in the
  browser from raw elevation tiles, WebGL2 for 3D, Nominatim for place names.
- `netlify/functions/` — the API:
  - `GET /api/sources?bbox=w,s,e,n` — which detailed sources cover the view, and whether they are usable
  - `GET /api/prepare?src=&bbox=&z=` — the downloads a view needs (nearest first)
  - `POST /api/fetch?src=&coll=&num=` — download and store one sheet
  - `GET /api/tile/:src/:surf/:z/:x/:y` — 256 px Terrarium PNG (height = R·256 + G + B/256 − 32768);
    `204` with `X-Tile-Status: missing|unsearched` while data is not downloaded yet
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
