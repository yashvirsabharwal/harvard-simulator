#!/usr/bin/env python3
"""MassGIS Spring 2025 leaf-off orthoimagery (15 cm source) -> .cache/ortho.npz on the LiDAR's 1 m local grid.

Fetches web-mercator tiles at zoom 18 (~0.45 m/px here) and resamples to the game grid. Used for measured roof
colours and for the colour of ground that no vector layer maps (yards, driveways, lots)."""
import io, math, os, sys, time, urllib.request, concurrent.futures as cf
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer/tile/{z}/{y}/{x}'
Z = 18
BBOX = (42.3625, -71.1310, 42.3840, -71.1075)
LAT0, LON0 = 42.37444, -71.11722
R = 6378137.0
KX = math.cos(math.radians(LAT0)) * R * math.pi / 180
KY = R * math.pi / 180
D = os.path.join(ROOT, '.cache', 'ortho', str(Z))
os.makedirs(D, exist_ok=True)


def tile_xy(lat, lon, z):
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


tx0, ty1 = tile_xy(BBOX[0] - 0.0005, BBOX[1] - 0.0005, Z)
tx1, ty0 = tile_xy(BBOX[2] + 0.0005, BBOX[3] + 0.0005, Z)
xs, ys = range(int(tx0), int(tx1) + 1), range(int(ty0), int(ty1) + 1)
jobs = [(x, y) for x in xs for y in ys]
print(f'{len(jobs)} tiles at z{Z}', file=sys.stderr)


def get(job):
    x, y = job
    p = os.path.join(D, f'{x}_{y}.jpg')
    if os.path.exists(p):
        return 0
    for t in range(5):
        try:
            req = urllib.request.Request(URL.format(z=Z, x=x, y=y), headers={'User-Agent': 'campus-sim-build/1.0'})
            with urllib.request.urlopen(req, timeout=60) as r:
                b = r.read()
            open(p, 'wb').write(b)
            return len(b)
        except Exception:
            time.sleep(1 + 2 * t)
    return -1


with cf.ThreadPoolExecutor(8) as ex:
    res = list(ex.map(get, jobs))
print('failed:', sum(1 for r in res if r < 0), file=sys.stderr)

# mosaic
W, H = len(xs) * 256, len(ys) * 256
mos = np.zeros((H, W, 3), np.uint8)
for x in xs:
    for y in ys:
        p = os.path.join(D, f'{x}_{y}.jpg')
        try:
            im = np.array(Image.open(p).convert('RGB'))
        except Exception:
            continue
        mos[(y - ys[0]) * 256:(y - ys[0] + 1) * 256, (x - xs[0]) * 256:(x - xs[0] + 1) * 256] = im
# resample onto the LiDAR grid (local metres)
L = np.load(os.path.join(ROOT, '.cache', 'lidar.npz'))
GX0, GZ0, GNX, GNZ, _ = L['meta']
GNX, GNZ = int(GNX), int(GNZ)
gx = GX0 + np.arange(GNX) + 0.5
gz = GZ0 + np.arange(GNZ) + 0.5
lon = LON0 + gx / KX
lat = LAT0 - gz / KY
px = ((lon + 180) / 360 * 2 ** Z - xs[0]) * 256
py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * 2 ** Z - ys[0]) * 256
PX, PY = np.meshgrid(np.clip(px, 0, W - 1).astype(int), np.clip(py, 0, H - 1).astype(int))
# 2x2 box filter before nearest sampling (~0.9 m footprint per 1 m cell)
m = mos.astype(np.float32)
m = (m + np.roll(m, 1, 0) + np.roll(m, 1, 1) + np.roll(np.roll(m, 1, 0), 1, 1)) / 4
rgb = m[PY, PX].astype(np.uint8)
np.savez_compressed(os.path.join(ROOT, '.cache', 'ortho.npz'), rgb=rgb)
print('ortho grid', rgb.shape, file=sys.stderr)
