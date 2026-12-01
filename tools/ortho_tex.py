#!/usr/bin/env python3
"""MassGIS 2025 aerial photos -> public/data/ortho/*.jpg, square 1024 px tiles on the game's local metre grid.

The renderer drapes these over the ground and (with a lean correction) over roofs. Each tile covers S metres plus
PAD metres of overlap on every side so bilinear filtering and mipmaps have no seams. Reads the zoom-18 tiles that
tools/fetch_imagery.py cached in .cache/ortho/18."""
import glob, json, math, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
Z = 18
N = 1024
MPP = 0.45                       # metres per pixel (the photos' native resolution at z18 here)
PAD = 8 * MPP                    # overlap
S = N * MPP - 2 * PAD            # useful metres per tile
LAT0, LON0 = 42.37444, -71.11722
R = 6378137.0
KX = math.cos(math.radians(LAT0)) * R * math.pi / 180
KY = R * math.pi / 180
BBOX = (42.3625, -71.1310, 42.3840, -71.1075)
OUT = os.path.join(ROOT, 'public', 'data', 'ortho')
os.makedirs(OUT, exist_ok=True)

files = glob.glob(os.path.join(ROOT, '.cache', 'ortho', str(Z), '*.jpg'))
txs = sorted({int(os.path.basename(f).split('_')[0]) for f in files}); tys = sorted({int(os.path.basename(f).split('_')[1][:-4]) for f in files})
mos = np.zeros(((tys[-1] - tys[0] + 1) * 256, (txs[-1] - txs[0] + 1) * 256, 3), np.uint8)
for f in files:
    x, y = os.path.basename(f)[:-4].split('_'); x, y = int(x), int(y)
    try:
        mos[(y - tys[0]) * 256:(y - tys[0] + 1) * 256, (x - txs[0]) * 256:(x - txs[0] + 1) * 256] = np.array(Image.open(f).convert('RGB'))
    except Exception:
        pass
x0 = (BBOX[1] - LON0) * KX; x1 = (BBOX[3] - LON0) * KX
z0 = -(BBOX[2] - LAT0) * KY; z1 = -(BBOX[0] - LAT0) * KY
nx, nz = math.ceil((x1 - x0) / S), math.ceil((z1 - z0) / S)
meta = {'x0': round(x0, 2), 'z0': round(z0, 2), 's': S, 'pad': PAD, 'n': N, 'nx': nx, 'nz': nz, 'files': []}
tot = 0
for j in range(nz):
    for i in range(nx):
        gx = x0 + i * S - PAD + (np.arange(N) + 0.5) * MPP
        gz = z0 + j * S - PAD + (np.arange(N) + 0.5) * MPP
        lon = LON0 + gx / KX; lat = LAT0 - gz / KY
        px = (lon + 180) / 360 * 2 ** Z * 256 - txs[0] * 256 - 0.5
        py = (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * 2 ** Z * 256 - tys[0] * 256 - 0.5
        PX, PY = np.meshgrid(px, py)
        img = np.stack([ndimage.map_coordinates(mos[:, :, c], [PY, PX], order=1, mode='nearest') for c in range(3)], -1)
        name = f'{i}_{j}.jpg'
        Image.fromarray(img).save(os.path.join(OUT, name), quality=82, optimize=True, progressive=True)
        tot += os.path.getsize(os.path.join(OUT, name))
        meta['files'].append(name)
json.dump(meta, open(os.path.join(OUT, 'meta.json'), 'w'))
print(f'{nx}x{nz} tiles of {S:.0f} m, {tot / 1e6:.1f} MB', file=sys.stderr)
