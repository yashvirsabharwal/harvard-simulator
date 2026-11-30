#!/usr/bin/env bash
# OpenStreetMap for the world box -> .cache/osm.json  (ODbL: credit "© OpenStreetMap contributors")
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .cache
for ep in https://overpass-api.de/api/interpreter https://maps.mail.ru/osm/tools/overpass/api/interpreter https://overpass.kumi.systems/api/interpreter; do
  if curl -sf -m 300 --data-urlencode data@tools/query.overpass "$ep" -o .cache/osm.json.part; then mv .cache/osm.json.part .cache/osm.json; echo "OSM from $ep"; exit 0; fi
done
echo "all Overpass mirrors failed" >&2; exit 1
