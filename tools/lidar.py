#!/usr/bin/env python3
"""Rasterise the USGS 3DEP point cloud (.cache/ept/data/*.laz) onto the game's local 1 m grid.

Output .cache/lidar.npz with, per 1 m cell (all heights absolute metres, NAVD88):
  gmin   lowest ground return (class 2)            -> terrain (DTM) after hole filling
  top    highest non-noise return                  -> surface model (DSM): roofs, canopy, spires
  mr     highest vegetation return (classes 3-5)       -> tree canopy
  mrn    number of medium/high vegetation returns (4-5)
  bld    highest building return (class 6)             -> roofs, towers, steeples
  water  number of water returns (class 9)
  deck   highest bridge-deck return (class 17)
"""
import glob, math, os, sys
import numpy as np
import laspy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LAT0, LON0 = 42.37444, -71.11722
R = 6378137.0
KX = math.cos(math.radians(LAT0)) * R * math.pi / 180
KY = R * math.pi / 180
BBOX = (42.3625, -71.1310, 42.3840, -71.1075)
PAD = 20


def proj(lat, lon):
    return ((lon - LON0) * KX, -(lat - LAT0) * KY)


X0, Z1 = proj(BBOX[0], BBOX[1])
X1, Z0 = proj(BBOX[2], BBOX[3])
GX0, GZ0 = math.floor(X0) - PAD, math.floor(Z0) - PAD
NX, NZ = int(math.ceil(X1 - GX0)) + PAD, int(math.ceil(Z1 - GZ0)) + PAD


def main():
    files = sorted(glob.glob(os.path.join(ROOT, '.cache', 'ept', 'data', '*.laz')))
    print(f'{len(files)} laz chunks, grid {NX}x{NZ} @1m origin ({GX0},{GZ0})', file=sys.stderr)
    N = NX * NZ
    gmin = np.full(N, np.inf, np.float32)
    top = np.full(N, -np.inf, np.float32)
    mr = np.full(N, -np.inf, np.float32)      # max z of vegetation returns (classes 3-5)
    mrn = np.zeros(N, np.uint16)              # number of medium/high vegetation returns (classes 4-5)
    bld = np.full(N, -np.inf, np.float32)     # max z of building returns (class 6)
    water = np.zeros(N, np.uint16)
    deck = np.full(N, -np.inf, np.float32)
    classes = np.zeros(256, np.int64)
    tot = 0
    for i, f in enumerate(files):
        las = laspy.read(f)
        X, Y, Z = np.asarray(las.x), np.asarray(las.y), np.asarray(las.z, dtype=np.float32)
        cls = np.asarray(las.classification, dtype=np.uint8)
        nret = np.asarray(las.number_of_returns, dtype=np.uint8)
        lon = np.degrees(X / R)
        lat = np.degrees(2 * np.arctan(np.exp(Y / R)) - math.pi / 2)
        x = (lon - LON0) * KX
        z = -(lat - LAT0) * KY
        ix = np.floor(x - GX0).astype(np.int64)
        iz = np.floor(z - GZ0).astype(np.int64)
        ok = (ix >= 0) & (ix < NX) & (iz >= 0) & (iz < NZ) & (cls != 7) & (cls != 18)
        classes += np.bincount(cls, minlength=256)
        idx = (iz * NX + ix)[ok]
        Z, cls, nret = Z[ok], cls[ok], nret[ok]
        tot += len(Z)
        g = cls == 2
        np.minimum.at(gmin, idx[g], Z[g])
        np.maximum.at(top, idx, Z)
        m = (cls >= 3) & (cls <= 5)
        np.maximum.at(mr, idx[m], Z[m])
        m = (cls == 4) | (cls == 5)
        np.add.at(mrn, idx[m], 1)
        m = cls == 6
        np.maximum.at(bld, idx[m], Z[m])
        w = cls == 9
        np.add.at(water, idx[w], 1)
        b = cls == 17
        np.maximum.at(deck, idx[b], Z[b])
        if i % 40 == 0:
            print(f'  {i+1}/{len(files)}  {tot/1e6:.1f} M pts in box', file=sys.stderr)
    print('classes:', {c: int(n) for c, n in enumerate(classes) if n}, file=sys.stderr)
    sh = (NZ, NX)
    np.savez_compressed(os.path.join(ROOT, '.cache', 'lidar.npz'), gmin=gmin.reshape(sh), top=top.reshape(sh), mr=mr.reshape(sh),
                        mrn=mrn.reshape(sh), bld=bld.reshape(sh), water=water.reshape(sh), deck=deck.reshape(sh), meta=np.array([GX0, GZ0, NX, NZ, 1.0]))
    print(f'{tot/1e6:.1f} M points rasterised', file=sys.stderr)


if __name__ == '__main__':
    main()
