# LiDAR map

A personal viewer for high-resolution LiDAR terrain. Search a place and the title becomes its name.
Switch between **bare earth** (terrain model, DTM) and **with trees** (surface model, DSM), swipe between
them, shade the ground for archaeology (hillshade, multi-light, slope, local relief model, elevation,
canopy height, sky-view factor, positive/negative openness, Red Relief Image Map), lay it over a street
map or satellite imagery, and orbit it in 3D.

The panel follows Google's Material style (icons from [Lucide](https://lucide.dev), ISC licence, see
`public/LICENSE-lucide.txt`). At the top, the **place name** opens your saved areas. Under it, two tabs:
**🔍** (search, new areas, scouting; always the flat map; the app opens here) and **Scene** (available once an area is
loaded; loading one lands here, in 3D). In the scene, the **2D** button on the map (or T) turns the model to a top
view: straight down, north up, no perspective, with the same light and styles; press it again to return to 3D. A line under the tabs always says where you are
and what you can do next, with links that do it. On phones the panel is a bottom sheet over the map.

While you move around, the map shows the coarse global terrain (about 30 m). **Scouting** (Areas tab) loads the
2 m LiDAR for everything on screen, bare earth only, only when you ask.
For full 50 cm detail, **+ New area** walks through three steps:
1. *Draw*: click points around a valley, a ridge or any outline (finish on the first point, double-click, Enter or
   **Finish**); every 1 km DGT square it touches is chosen. A single point gives the one square under it.
2. *Adjust*: **+** adds a layer of squares all round (diagonals included, so corners stay square), **−** takes off
   the outer layer (never below one square); click squares on the map to add or remove single ones. The drawn line
   stays faintly as a reference. **Include trees** also downloads the "with trees" surface (twice the download); it
   is off by default. The download size is shown, with a warning when the area is bigger than this device handles
   comfortably. **Change squares** on a saved area opens this same step (areas saved as a pin and rings become plain
   squares).
3. *Load*: progress; when it's done the 3D tab opens, in 3D.

Your areas open from the place name. Tap one to go there (in 3D); ☆ marks the one the app opens on. The ⋮ menu has
Rename, Change squares, **Add trees** / **Remove trees** (frees the space) and Delete (optionally with its data).
With trees, Swipe and Canopy height work where an area with trees is in view; elsewhere the 3D tab offers to add them.

The search box also takes coordinates in any common form: decimal degrees, degrees-minutes-seconds,
hemisphere letters (N/S/E/W/O), Google Maps / OpenStreetMap / Apple Maps links, `geo:` links,
PT-TM06 metres (EPSG:3763, the DGT grid) and UTM (with a zone, or zone 29N assumed).

Relief styles: Hillshade, Multi-light, Elevation, Canopy height and Openness; **More styles** adds Slope, Local
relief, Sky-view and Red relief. The light is set on a small tilted ground disc with north on it: drag the blue dot
round its rim to turn the light, the sun along its arc to raise or lower it (arrow keys work too). In 3D the disc
turns with the view, so north matches the screen. Dawn, morning, midday, afternoon and dusk move the sun there,
with their colours.
A yellow band on the diagram shows where the real sun can stand over the place (between its winter and summer paths);
a sun outside it is drawn hollow, the hint says the light is impossible there, and **Nearest real sun** moves it back.
**Real sun** sets the sun from a date and a time on the Portugal clock (summer time included; the Azores one hour
behind), for the place in view; the times of day then pick hours on that date, and the colours follow the hour.

The **settings** button on the map (also in full screen) holds vertical exaggeration, relief opacity, the map
underneath (none, streets, satellite), the **colours** (terrain: tints the grey styles and the time-of-day light;
background: where there is no terrain, in 2D and behind the 3D model; both remembered), what shows on the map
(place names, the area squares; each set separately in 2D and 3D), **Reset to defaults**, and storage.
Names are drawn flat at a fixed size, also in 3D. A north arrow turns with the 3D view; click it to face north.
Each area's ⋮ menu has **Files (GeoTIFF)**: the DGT sheet names (with a copy button) and **Save GeoTIFFs to this
computer**, which writes the stored sheets to `data/exports/<area name>/` as Float32 GeoTIFFs (EPSG:3763, no data
−99999), named with DGT's sheet IDs, plus a README, for use in QGIS, Blender or anything else.
`tools/contours.mjs` makes georeferenced contour lines (GeoJSON, DXF) and a Blender-ready mesh from a saved area.
The **ruler** button (or M) measures: click two points, on the flat map or on the 3D model, for the straight
distance, the distance along the ground (from the bare-earth profile) and the height difference.
**Madeira and Porto Santo** use the regional terrain models of DROTe (Região Autónoma da Madeira), 5–10 m,
asked for tile by tile from its GeoServer (WCS) and kept; nothing to pin or download. The layers are found on the
server's own list at start (`MADEIRA_GEOSERVER` to change the address). Check with `node local.mjs --test-madeira`.
The Azores have no open detailed elevation yet; their 2024 LiDAR survey can be added the same way once published.

Place names come through the app's own server (`/api/labels`), which keeps them and falls back to another
OpenStreetMap Overpass server when one is busy (`OVERPASS_URLS` to change the list).

**Geosites** (Settings → Show on the map → Geosites, on by default) come from the official inventories, gathered by
`/api/geosites` and kept for 30 days (`/api/geosites?refresh=1` fetches again):
- mainland: LNEG's Geo-Sítios inventory (LNEG and Universidade do Minho merged), points with name, relevance,
  municipality and a link to the record, plus each site's outline (`GEOSITES_LNEG`);
- Madeira and Porto Santo: the regional geosites and geodiversity sites (DRAAC/DROTe WFS, `GEOSITES_MADEIRA`);
- Azores: the Azores Geopark geosites (regional open-data shapefile, CC BY 4.0, `GEOSITES_AZORES`).

Each source is kept separately, so one being down never hides the others; the first part of each raw answer is
kept in `data/geosites/raw-<source>` for checking. Geosites show as purple diamonds with dashed outlines close up,
are searchable by name anywhere, and open a details card when clicked on the 2D map. Geological features mapped in
OpenStreetMap (caves, outcrops and fossil sites, named rocks, arches, cliffs, gorges, volcanoes, waterfalls) show
close up as hollow diamonds.

Settings also shows what is stored (bare earth and trees separately) and can delete 50 cm sheets no saved area uses, or all 2 m terrain.
**Publish to the web** (area menu ⋮ → Publish to the web…) packs a loaded area for the field: the relief as it looks now (style,
light, colours) as 50 cm pictures, 1 m heights (3D model, heights on tap, measuring with climb and descent), place
names and geosites. The package is written to `data/field/p/<area>/` (about 1–2 MB per square) and opens in a small
viewer (`public/field/`) that shows your GPS position and compass heading, and keeps the area offline on the device.
- **Publish** sends the viewer and all packages to a Netlify site of their own, `lidar-field` (made on first use,
  `NETLIFY_FIELD_SITE` to choose another). It needs a Netlify personal access token, pasted once into the app
  (kept in `.netlify-token`, readable only by your account; or set `NETLIFY_AUTH_TOKEN`). Only new or changed files
  are uploaded.
- The site has no list of packages: each opens only from its own link (`…netlify.app/#<area>`). On the iPad, open
  the link in Safari, tap the download button to keep it offline, and Share → Add to Home Screen for an app icon.
- GPS needs the https link (Safari gives positions only to secure pages); the compass asks its own permission.

**Places** (the third tab, also opened by "Your areas") holds your **Areas** and your **Notes**. A note has a title,
text (links become clickable), tags and photos, and a position: **New note** puts it in the middle of the map, and a
click on the map moves it while editing. When an added photo carries its location (Exif GPS, JPEG or HEIC), **Use the
photo's location** moves the note there. A **Must visit** tick turns a note's pin red. Notes show on the map as yellow pins (2D and 3D); click one to open it. They
can be searched and filtered by tag.
- Notes are kept in a **private GitHub repository** of yours (one JSON file per note, photos beside it), so the Mac
  and the field viewer share them; each device also keeps them offline and sends changes when it can. Set it up in
  **Settings → Notes**: an empty private repository (e.g. `lidar-notes`) and a fine-grained access token for it with
  *Contents: read and write*. The key is kept in `.notes-key` (readable only by your account).
- Every note is also copied as plain files into **iCloud Drive → LiDAR notes** (a folder per note: `note.md` with its
  date, tags, position and a map link, and its photos), or `NOTES_FOLDER`.
- In the field viewer, the notes button lists all notes (with their distance from you; places outside the package's
  map are listed but not shown); **New note here** uses your GPS position, a long press on the map or the model
  places one there, and photos come from the camera or the library. Connect it once with **Settings → Notes → Copy
  the key for the iPad** on the Mac.

Your areas are listed by district (Portugal's 18 districts, Açores and Madeira; elsewhere the region), alphabetically,
and by name within each. The district is worked out once from the area's middle and saved with it.

Settings → Appearance switches between a light and a dark panel, or follows the computer's own setting (Device).

Two saved areas can be joined: in one area's menu, **Join with another area…** lists the others (overlapping ones first,
then neighbours, then by distance); tap one twice and its squares join the first area, which keeps its name. Nothing is
downloaded or deleted. If only one of the two had trees, the menu offers **Add trees to the rest**. **Change squares**
adds or removes squares from any saved area, the same way as when it was made.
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
