# Harvard Simulator

A walkable, measured 1:1 Harvard and Cambridge in the browser: the Yard, Widener, Memorial Church, Memorial Hall, the river Houses, Harvard Square, the Charles and Allston. It is an unofficial fan project and is not affiliated with Harvard University.

**Download:** about 85 KB of gzipped JavaScript and a 3.2 MB world file, enough to play. Then 6 MB of aerial photos stream in, half size on phones. Multiplayer adds 14 KB, loaded only after you press Play. There is no framework and no Three.js.

## What's in the world, and where each piece comes from

| Feature | Count | Source |
|---|---:|---|
| **Building geometry** (walls, roofs, dormers, chimneys, towers) | 3,740 meshes, 356k triangles | **City of Cambridge 3D buildings** (CyberCity 3D photogrammetry, ~10 cm), aligned to the LiDAR datum. They replace the generic buildings of 3,476 footprints |
| Building footprints, names | 3,970 | OpenStreetMap, plus footprints only the City of Cambridge has. They are used for collision, the map, styling, and for Allston (Boston), where the city model stops |
| **Ground and roof photos** | 30 tiles, 0.45 m/px | **MassGIS 2025 aerial photos**, draped over pavement and roofs; lawns take only their light and dark pattern |
| Ambient occlusion | 2 m grid | Sky view factor computed from the LiDAR surface |
| Building **heights**: eave, ridge, roof pitch | 3,758 measured | **USGS 3DEP LiDAR 2021** (building class 6, per footprint) |
| Stepped buildings: wings, terraces, naves, measured as separate height zones | 88 zones | LiDAR building returns, clustered by height and traced into polygons |
| Gable ridge direction | per building | LiDAR (which way the roof falls) |
| **Roof colours** | 3,754 | **MassGIS spring 2025 aerial photos** (15 cm, leaf-off), the median colour inside each footprint |
| Colour of unmapped ground (yards, driveways, lots) | 8 m grid | The same 2025 photos, with roofs masked out |
| Window rows | per building | OSM `building:levels` where tagged |
| Towers, steeples, cupolas, chimneys, stacks | 231 | Found in the LiDAR as small patches rising above their own roof. Memorial Church is 69.8 m, Lowell 54.3 m, Eliot 41.7 m, Dunster 40.4 m |
| Terrain (4 m grid), river surface | 487×603 | LiDAR ground (class 2) and water (class 9) returns |
| Trees: position, height, crown width | 14,989 | LiDAR vegetation crowns (13,835), plus young trees from the city inventory |
| Tree species, for seasonal colour | 9,291 | Cambridge street-tree inventory, matched to crowns |
| Sidewalks (concrete, brick, asphalt), plazas, footpaths, traffic islands | ~2,700 polys | Cambridge planimetric survey |
| Crosswalks, lane lines, stop lines, bike lanes, parking lines | 16,146 | Cambridge pavement-marking survey |
| Fences, walls, hedges, guardrails, the Yard perimeter fence | 7,732 | Cambridge survey, plus OSM for Harvard property (interior Yard fences left out) |
| Stairs, built as individual 16.5 cm steps | 3,875 | Cambridge survey; bottom, top and climb direction fitted to the LiDAR ground under 657 of them |
| Street and park lights (they light up at night) | 1,866 | Cambridge light inventory |
| Benches | 930 | Cambridge bench inventory |
| Bridges (Weeks, Anderson, Western Ave) | 3 | OSM line, with the deck height from LiDAR class 17; three masonry arches, piers with cutwaters, parapets with coping |
| Paths, roads, grass, pitches, water, place names | | OpenStreetMap |

**Hand-written building specs** (`tools/specs.py`, checked against photos from Wikimedia Commons) for 67 named Harvard buildings. Each covers:
- wall material and colour, and trim;
- window type: Georgian sash, sash with green or black shutters, round-arched, Gothic pointed, church or modern;
- storeys, granite bases, cornices, string courses, stone quoins, dormers, roof balustrades and painted pediments.

Every other masonry building gets a base course and cornice by type. This is the approach Stanford's site uses for its 417 buildings.

Hand-modelled on top of the data, one module per building in `src/landmarks/` (Berkeley-style), each checked against photos: Widener, Langdell, Austin, Houghton, Memorial Hall and its tower, Memorial Church, Sever, Massachusetts, Harvard, Hollis, Stoughton, Holworthy and University Halls, Holden Chapel, Lowell, Eliot, Dunster, Weld and Matthews. Also the John Harvard statue (with the polished foot) and the house cupola colours.

Features:
- **Multiplayer:** see everyone else on campus, with name tags and outfits. It's peer-to-peer over WebRTC, with Nostr relays used only to find each other, so there is no server to run and Vercel hosting is enough. There is no chat.
- **Movement settings:** walk and run speed, jump height, gravity, fly speed, look sensitivity and field of view.
- **Map:** zoomable and pannable vector map with roof colours, LiDAR trees and building names. A satellite layer shows the 2025 photos. Click anywhere to go there.
- **Share links:** "Copy link to where I am" makes a link (`#@x,z,heading`) that drops a friend at the same spot.
- **Landmark discovery:** 18 landmarks to find, with progress saved.
- **Photo mode** (P) hides the interface.
- **The statue:** walk up to John Harvard and press E.
- **Trees:** generated 3D trunks and branches with photo-textured leaf clusters (elm, maple, oak, linden, honey locust, pine), three cross-fading levels of detail, light through the leaves, wind, and autumn colour and bare winter branches by species (`src/trees.js`).
- **Photo facades:** 12 rectified street photos mapped onto their measured walls (Claverly, Littauer, Loeb House, the Coop, Gannett House, the Crimson, Thayer, Yenching, Mather and Leverett towers); walls past a photo fall back to drawn windows.
- **Materials:** scanned CC0 lawn, asphalt, concrete, brick pavers, granite, gravel, brick and stone walls, slate and clay roofs, with relief (normal) maps; the aerial photo supplies the large-scale colour.
- **Look:** real-time sun shadows, filmic tone mapping, drifting clouds that follow live cloud cover, a rippling and sun-glinting Charles, and species-shaped trees. Brick, slate, pavers and grass are drawn procedurally in the shader.

Live touches:
- The sun is positioned for the **real time in Boston**.
- Trees follow the **real season**: bare in late November, autumn colour by species in October.
- Weather is **live** from Open-Meteo: rain, snow and snow cover.
- All of these can be overridden in Settings.

## Controls

| Action | Keys |
|---|---|
| Walk / run / jump | WASD (or arrows) / Shift / Space |
| Look | Click, then mouse |
| Zoom | Scroll |
| First person | V |
| Fly | F (Space up, C down) |
| Map and teleport | M |
| Rub the statue's foot | E |
| Photo mode | P |
| Help | H |

On a phone, the left thumb walks and the right thumb looks.

## Run it

```bash
npm install
```

```bash
npm run build
```

```bash
npm run serve
```

`npm run build` writes `dist/`, which is fully static: drop it on Cloudflare Pages, Vercel, Netlify or GitHub Pages. `npm run serve` serves it at http://localhost:8080. The world file is already committed, so you only need the data pipeline below to regenerate it.

## Rebuild the world from the raw data

Needs Python 3 with `numpy scipy pillow laspy lazrs shapely scikit-image`. The raw downloads total about 600 MB and are cached in `.cache/`.

```bash
tools/fetch_osm.sh
```

```bash
tools/fetch_cambridge.sh
```

```bash
python3 tools/fetch_lidar.py
```

```bash
python3 tools/fetch_imagery.py
```

```bash
python3 tools/lidar.py
```

```bash
python3 tools/build_world.py
```

What each step does:

1. `tools/fetch_osm.sh` downloads OpenStreetMap through Overpass.
1. `tools/fetch_city3d.py` then `tools/city3d.py` download the City of Cambridge 3D buildings (I3S scene layer) and convert them to local metres.
1. `tools/ortho_tex.py` (after `fetch_imagery.py`) cuts the aerial photo tiles in `public/data/ortho/`.
2. `tools/fetch_cambridge.sh` downloads the City of Cambridge GIS layers.
3. `tools/fetch_lidar.py` downloads about 390 MB of USGS LiDAR. It uses the Entwine Point Tile index on AWS and fetches only the octree nodes that cover the box.
4. `tools/fetch_imagery.py` downloads the MassGIS 2025 aerial photos (437 tiles at zoom 18) and resamples them to the same 1 m grid.
5. `tools/lidar.py` rasterises 65M points onto a 1 m grid, producing ground, surface, vegetation, building, water and bridge-deck layers.
6. `tools/build_world.py` merges the four sources and writes `public/data/world.bin.gz`.

To change the area, edit the bounding box in `tools/query.overpass`, `tools/fetch_lidar.py`, `tools/lidar.py` and `tools/build_world.py`.

### How the build decides things

- **Heights.** LiDAR first: the eave is the 10th percentile of building returns inside the eroded footprint and the ridge is the 90th. A roof counts as pitched when more than 45% of its cells slope 15–60°.
  - Buildings the 2021 flight missed (new construction) fall back to the city's surveyed eave and top heights, then to OSM tags.
- **Roofs.** Rectangular footprints get exact gable, hip, pyramid, mansard or dome roofs on their oriented bounding box. Irregular footprints get a true hip roof: height = distance to the outline × slope, capped at the measured ridge.
- **Trees.** Crowns are local maxima of the vegetation canopy height model, with a window that widens for taller trees. Crown radius comes from the canopy area nearest each peak. Species comes from the nearest city inventory tree within 4.5 m.
- **Towers.** These are building-class cells more than 4.5 m above their own roof, grouped into connected patches. Size and pointedness decide whether a patch becomes a steeple, a cupola, a stack or a chimney.

## How the renderer stays small

- **No library.** It uses raw WebGL2 with a single shader (`src/gl.js`).
- **No normals.** Flat shading comes from `cross(dFdx(p), dFdy(p))`, so normals are never stored or shipped.
- **No textures.** Windows, brick coursing, clapboard and iron railings are drawn procedurally in the fragment shader from a per-vertex (u, v) and a window style. Lit windows at night are a hash.
- **Few draw calls.** The ground is one mesh drawn in painter's order without depth: terrain, then landuse, roads, surveyed sidewalks and markings. The static city is one indexed mesh. Trees, trunks, winter branches and lamps are GPU instances.
- **Tiles and culling.** The city is split into 200 m tiles. Each frame draws only the tiles inside the view and within the draw distance, which is usually about a third of them.
- **A compact data format.** The world file is a JSON header plus typed arrays. Coordinates are int16 decimetres, delta-encoded per ring. Terrain uses a 2-D predictor. Multi-byte arrays are byte-shuffled (low bytes, then high bytes) before gzip, and the browser decodes the file with `DecompressionStream`.

## How the other campus simulators are built (research notes, Nov 2026)

| Site | Stack | World data |
|---|---|---|
| **stanfordsimulator.com** | Hand-written Three.js r160, esbuild code-split bundles (~1.7 MB JS), Cloudflare Pages plus Workers | `build_stanford.py`: OSM footprints and roads, USGS 3DEP LiDAR (CA Santa Clara 2020) for a 2 m DTM, per-building roof meshes (`roofs.tpk`) and 32k trees, per-building style JSON (colours, windows, arcades), hand-modelled landmark modules (Quad, Hoover Tower, stadium, fountains). Custom `.tpk` binary packs (~2.4 MB). WebSocket multiplayer (`/api/mp/ws`), notes API, Open-Meteo weather |
| **utdsimulator.vercel.app** | Vanilla Three.js ES modules, no bundler | `tools/build_campus.py` turns OSM into `data/campus.json` (1.1 MB): buildings, roads, walks, trees, lamps, benches, parked cars, path graph. NPC "bots", WebSocket multiplayer |
| **berkeley-simulator.pages.dev** | Vite/rolldown with Three.js, Cloudflare Pages | One lazy-loaded JS module per hand-modelled building (`koshland-hall-*.js`, …) |
| **vanderbiltsimulator.com** | A single 2.2 MB HTML file with Three.js inlined | Mostly hand-built scene |
| **findtheowl.dev** (Columbia) | 2D canvas / WebGPU, photo textures as base64 | A walking tour rather than an open world |
| **yale-walk-flow.base44.app** | base44 (AI app builder), React | Generated |

The common recipe:

1. Pull OpenStreetMap for the campus.
2. Project to local metres around a campus origin.
3. Extrude footprints to 3D in the browser.
4. Add hand-built landmarks.

Stanford's leap was LiDAR. This project uses the same LiDAR approach and adds the City of Cambridge's surveyed basemap, which no OSM-only build has.

## Tests

```bash
npm run build && npm run serve
```

```bash
node tests/smoke.cjs
```

```bash
node tests/mp.cjs
```

`tests/smoke.cjs` drives the real game in headless Chromium. It checks walking, the speed and jump settings, wall collision, all 18 teleports, the bridge deck, swimming, Widener's steps, the statue, discoveries, the map and settings panels, night, snow and rain, culling, share links and the phone layout. `tests/mp.cjs` connects two game clients to each other.

## Credits and licences

- Map data © OpenStreetMap contributors (ODbL).
- City of Cambridge GIS open data, including the 3D buildings (CyberCity 3D for the City of Cambridge, PDDL).
- USGS 3D Elevation Program LiDAR (public domain).
- MassGIS 2025 aerial imagery.
- Weather from Open-Meteo.
- Triangulation by `earcut` (ISC).
- Material scans: Poly Haven and ambientCG (CC0), see `public/tex/mat/CREDITS.md`.
- Facade photos (rectified): Daderot (CC0), ajay_suresh and Kenneth C. Zirkel (CC BY 4.0), Another Believer and Beyond My Ken (CC BY-SA 4.0), via Wikimedia Commons; per-file sources in `public/tex/facades/CREDITS.md`.
- Tree textures: leaves from "Ulmus americana (5101983801).jpg" by Matt Lavin (CC BY-SA 2.0), bark from "Bark of Ulmus americana.jpg" by Downtowngal (CC BY-SA 3.0), via Wikimedia Commons; derived textures under the same licences, see `public/tex/trees/CREDITS.md`.
