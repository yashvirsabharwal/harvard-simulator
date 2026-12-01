#!/usr/bin/env python3
"""Decode the fetched City of Cambridge 3D buildings (.cache/city3d, see fetch_city3d.py) into local metres.

Writes .cache/city3d.npz: per-triangle vertices tri (N,3,3) float32 as (x east, y = NAVD88-ish height, z south),
and the feature (OBJECTID) of each triangle, plus per-feature name/Building_ID. Heights are the service's EGM96
heights; build_world.py aligns them to the LiDAR datum."""
import json, math, os, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, '.cache', 'city3d')
LAT0, LON0 = 42.37444, -71.11722
R = 6378137.0
KX = math.cos(math.radians(LAT0)) * R * math.pi / 180
KY = R * math.pi / 180


def strings(hexs):
    b = bytes.fromhex(hexs)
    n = int(np.frombuffer(b, np.uint32, 1, 0)[0]); tot = int(np.frombuffer(b, np.uint32, 1, 4)[0])
    lens = np.frombuffer(b, np.uint32, n, 8); o = 8 + 4 * n; out = []
    for L in lens:
        out.append(b[o:o + L].rstrip(b'\x00').decode('utf-8', 'replace')); o += L
    return out


def numbers(hexs, dt):
    b = bytes.fromhex(hexs)
    n = int(np.frombuffer(b, np.uint32, 1, 0)[0])
    off = 8 if dt == np.float64 else 4      # values are aligned to their own size
    return np.frombuffer(b, dt, n, off)


def main():
    leaves = json.load(open(os.path.join(D, 'leaves.json')))
    tris, feats, meta = [], [], {}
    for L in leaves:
        res = L['res']; c = L['obb']['center']
        b = open(os.path.join(D, 'geom', f'{res}.bin'), 'rb').read()
        vc, fc = (int(v) for v in np.frombuffer(b, np.uint32, 2, 0)); o = 8
        pos = np.frombuffer(b, np.float32, vc * 3, o).reshape(-1, 3).astype(np.float64); o += vc * 12 + vc * 12 + vc * 8 + vc * 4
        fid = np.frombuffer(b, np.uint64, fc, o).astype(np.int64); o += fc * 8
        fr = np.frombuffer(b, np.uint32, fc * 2, o).reshape(-1, 2)
        lon = c[0] + pos[:, 0]; lat = c[1] + pos[:, 1]; h = c[2] + pos[:, 2]
        P = np.stack([(lon - LON0) * KX, h, -(lat - LAT0) * KY], 1).astype(np.float32).reshape(-1, 3, 3)
        f = np.empty(len(P), np.int64)
        for k in range(fc):
            f[fr[k, 0]:fr[k, 1] + 1] = fid[k]
        tris.append(P); feats.append(f)
        a = json.load(open(os.path.join(D, 'geom', f'{res}.attr.json')))
        oid = numbers(a['OBJECTID'], np.uint32); names = strings(a['Name']); bid = strings(a['Building_ID'])
        for k in range(len(oid)):
            meta[int(oid[k])] = (names[k], bid[k])
    tri = np.concatenate(tris); feat = np.concatenate(feats)
    # the same building can sit in several leaves of the pyramid? keep unique triangles per feature
    ids = sorted(meta)
    np.savez_compressed(os.path.join(ROOT, '.cache', 'city3d.npz'), tri=tri, feat=feat,
                        ids=np.array(ids, np.int64), names=np.array([meta[i][0] for i in ids]), bids=np.array([meta[i][1] for i in ids]))
    print(len(tri), 'triangles,', len(np.unique(feat)), 'features,', len(ids), 'attribute rows', file=sys.stderr)


if __name__ == '__main__':
    main()
