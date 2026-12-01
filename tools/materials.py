#!/usr/bin/env python3
"""Scanned CC0 material textures -> public/tex/mat/ (albedo + OpenGL normal maps, one file per layer) + manifest.json.

Sources: Poly Haven (polyhaven.com, CC0) and ambientCG (ambientcg.com, CC0). Each layer records its real tile size
in metres and its mean colour, so the shader can use a scan as *detail* on top of a measured colour (walls, roofs,
aerial-photo pavement) or as the colour itself (lawns)."""
import io, json, os, sys, urllib.request, zipfile
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, '.cache', 'mat'); os.makedirs(CACHE, exist_ok=True)
OUT = os.path.join(ROOT, 'public', 'tex', 'mat'); os.makedirs(OUT, exist_ok=True)
UA = {'User-Agent': 'Mozilla/5.0 (campus-sim build)'}
AS, NS = 1024, 512          # albedo / normal resolution

# (layer name, source, id, real tile size m)
LAYERS = [
    ('lawn', 'acg', 'Grass006', 2.2),
    ('lawn_deep', 'acg', 'Grass001', 2.2),
    ('asphalt', 'ph', 'asphalt_02', 3.0),
    ('concrete_slabs', 'ph', 'concrete_pavement', 1.8),
    ('brick_pavers', 'ph', 'red_brick_pavers', 1.8),
    ('granite_plaza', 'ph', 'granite_tile_04', 2.0),
    ('dirt', 'ph', 'dirt_floor', 2.0),
    ('gravel', 'ph', 'gravel_floor', 2.0),
    ('brick_wall', 'ph', 'red_brick', 1.4),
    ('stone_wall', 'ph', 'concrete_wall_007', 2.7),
    ('slate', 'ph', 'roof_slates_02', 3.0),
    ('clay_tile', 'ph', 'clay_roof_tiles', 4.0),
    ('flat_roof', 'ph', 'gravel_floor_03', 2.5),
]


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
        return r.read()


def fetch(src, aid):
    a, n = os.path.join(CACHE, aid + '_col.jpg'), os.path.join(CACHE, aid + '_nor.jpg')
    if not (os.path.exists(a) and os.path.exists(n)):
        if src == 'ph':
            f = json.loads(get(f'https://api.polyhaven.com/files/{aid}'))
            open(a, 'wb').write(get(f['Diffuse']['2k']['jpg']['url']))
            open(n, 'wb').write(get(f['nor_gl']['1k']['jpg']['url']))
        else:
            z = zipfile.ZipFile(io.BytesIO(get(f'https://ambientcg.com/get?file={aid}_2K-JPG.zip')))
            for nm in z.namelist():
                if nm.endswith('_Color.jpg'): open(a, 'wb').write(z.read(nm))
                if nm.endswith('_NormalGL.jpg'): open(n, 'wb').write(z.read(nm))
    return Image.open(a).convert('RGB'), Image.open(n).convert('RGB')


def flatten(img):
    """remove the scan's large-scale light falloff so the tile repeats without a visible grid"""
    a = np.asarray(img, np.float32)
    from scipy import ndimage
    low = ndimage.gaussian_filter(a, (a.shape[0] / 6, a.shape[1] / 6, 0), mode='wrap')
    a = a / np.maximum(low, 1) * low.reshape(-1, 3).mean(0)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


meta = {'layers': [], 'albedo': AS, 'normal': NS, 'credits': []}
for k, (name, src, aid, size) in enumerate(LAYERS):
    col, nor = fetch(src, aid)
    col = flatten(col.resize((AS, AS), Image.LANCZOS))
    nor = nor.resize((NS, NS), Image.LANCZOS)
    col.save(os.path.join(OUT, f'a{k}.webp'), quality=86, method=6)
    nor.save(os.path.join(OUT, f'n{k}.webp'), quality=90, method=6)
    mean = np.asarray(col, np.float32).reshape(-1, 3).mean(0)
    meta['layers'].append({'name': name, 'size': size, 'mean': [round(float(v), 1) for v in mean]})
    meta['credits'].append(f"{name}: {aid} — {'Poly Haven' if src == 'ph' else 'ambientCG'} (CC0)")
    print(k, name, aid, [round(float(v)) for v in mean], file=sys.stderr)
json.dump(meta, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=1)
tot = sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT))
print(f'{len(LAYERS)} layers, {tot / 1e6:.2f} MB', file=sys.stderr)
