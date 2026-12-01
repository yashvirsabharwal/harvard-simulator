#!/usr/bin/env python3
"""City of Cambridge "3D Active" buildings (CyberCity 3D photogrammetric models, ~10 cm) -> .cache/city3d/.

The city publishes them as an I3S 1.7 mesh-pyramid scene service. We read every node page, keep the
full-detail leaf nodes whose bounding box touches our map, and download each leaf's uncompressed geometry
buffer (positions, per-vertex colour, feature ids and face ranges) plus the per-feature OBJECTID / name /
Building_ID attributes. tools/build_world.py turns these into game meshes.
Licence: Cambridge GIS open data (PDDL 1.0)."""
import gzip, json, os, sys, urllib.request, concurrent.futures as cf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 'https://tiles.arcgis.com/tiles/WnzC35krSYGuYov4/arcgis/rest/services/3D_Active/SceneServer/layers/0'
BBOX = (42.3625, -71.1310, 42.3840, -71.1075)    # S, W, N, E
D = os.path.join(ROOT, '.cache', 'city3d')
os.makedirs(os.path.join(D, 'geom'), exist_ok=True)


def get(url, tries=5):
    for t in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'harvard-sim-build'}), timeout=60) as r:
                b = r.read()
            return gzip.decompress(b) if b[:2] == b'\x1f\x8b' else b
        except Exception as e:
            if t == tries - 1:
                raise
            import time; time.sleep(1 + t * 2)


def main():
    layer = json.loads(get(S + '?f=json'))
    json.dump(layer, open(os.path.join(D, 'layer.json'), 'w'))
    per = layer['nodePages']['nodesPerPage']
    nodes, p = [], 0
    while True:
        try:
            pg = json.loads(get(f'{S}/nodepages/{p}'))
        except Exception:
            break
        nodes += pg['nodes']
        if len(pg['nodes']) < per:
            break
        p += 1
    json.dump(nodes, open(os.path.join(D, 'nodes.json'), 'w'))
    s, w, n, e = BBOX
    pad = 0.001

    def touches(nd):
        c = nd['obb']['center']; h = max(nd['obb']['halfSize'][:2])
        # obb centre is lon/lat/z; half sizes are metres
        dlon, dlat = h / 82000, h / 111000
        return c[0] + dlon > w - pad and c[0] - dlon < e + pad and c[1] + dlat > s - pad and c[1] - dlat < n + pad

    leaves = [nd for nd in nodes if not nd.get('children') and 'mesh' in nd and touches(nd)]
    print(len(nodes), 'nodes,', len(leaves), 'leaves in the box', file=sys.stderr)

    def fetch(nd):
        res = nd['mesh']['geometry']['resource']
        f = os.path.join(D, 'geom', f'{res}.bin')
        if not os.path.exists(f):
            open(f, 'wb').write(get(f'{S}/nodes/{res}/geometries/0'))
        a = os.path.join(D, 'geom', f'{res}.attr.json')
        if not os.path.exists(a):
            out = {}
            for key, name in (('f_0', 'OBJECTID'), ('f_2', 'Building_ID'), ('f_3', 'Name'), ('f_7', 'Ground_Elev_Ft'), ('f_10', 'Height_Ft')):
                out[name] = get(f'{S}/nodes/{res}/attributes/{key}/0').hex()
            json.dump(out, open(a, 'w'))
        return res

    with cf.ThreadPoolExecutor(12) as ex:
        done = list(ex.map(fetch, leaves))
    json.dump([{'res': nd['mesh']['geometry']['resource'], 'obb': nd['obb'], 'count': nd['mesh']['geometry'].get('vertexCount')} for nd in leaves],
              open(os.path.join(D, 'leaves.json'), 'w'))
    print('fetched', len(done), 'leaf geometries', file=sys.stderr)


if __name__ == '__main__':
    main()
