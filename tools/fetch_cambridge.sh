#!/usr/bin/env bash
# City of Cambridge planimetric survey + inventories -> .cache/cgis/*.geojson  (github.com/cambridgegis/cambridgegis_data)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .cache/cgis
BASE=https://raw.githubusercontent.com/cambridgegis/cambridgegis_data/main
get() { curl -sfL -m 300 "$BASE/$1.geojson" -o ".cache/cgis/$2.geojson" && echo "  $2"; }
get Basemap/Buildings/BASEMAP_Buildings buildings
for p in Basemap/Bridges/BASEMAP_Bridges Basemap/Curbs/BASEMAP_Curbs Basemap/Fences/BASEMAP_Fences Basemap/Plazas/BASEMAP_Plazas \
  Basemap/Public_Footpaths/BASEMAP_PublicFootpaths Basemap/Roads/BASEMAP_Roads Basemap/Sidewalks/BASEMAP_Sidewalks \
  Basemap/Stairs/BASEMAP_Stairs Basemap/Walls/BASEMAP_Walls Environmental/Trees/ENVIRONMENTAL_StreetTrees \
  Infra/Park_Benches/INFRA_ParkBenches Infra/Park_Lights/INFRA_ParkLights Infra/Street_Lights/INFRA_StreetLights \
  Infra/Street_Lights_Not_City_Owned/INFRA_StreetLightsNotCityOwned Traffic/Pavement_Markings/TRAFFIC_PavementMarkings; do
  get "$p" "$(basename "$p")" &
done
wait
