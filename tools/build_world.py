#!/usr/bin/env python3
"""Build public/data/world.bin.gz — the whole campus — from three public sources:

  1. OpenStreetMap (.cache/osm.json, tools/fetch_osm.sh)       footprints, names, roof shapes, paths, landuse, river
  2. City of Cambridge GIS (.cache/cgis/*.geojson)              surveyed sidewalks, plazas, footpaths, stairs, curbs-side
                                                                 markings, fences/walls/hedges, street trees (species),
                                                                 street lights, benches, building eave/top heights
  3. USGS 3DEP LiDAR 2021 (.cache/lidar.npz, tools/lidar.py)    terrain, measured roof heights of every footprint,
                                                                 every tree crown, tower/steeple positions & heights

Local frame: x = metres east, z = metres south of the John Harvard statue, y = metres up (0 = ground at the statue).
Coordinates are stored as int16 decimetres, delta-encoded per ring/line; the file is a small JSON header + typed arrays.
"""
import gzip, json, math, os, random, struct, sys, zlib
import numpy as np
from scipy import ndimage
from PIL import Image, ImageDraw
from skimage import measure
from shapely.geometry import Polygon, MultiPolygon
from shapely.validation import make_valid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from roofmesh import roof_tin, parametric_rms
from specs import SPECS, WIN_CODE

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
C = os.path.join(ROOT, '.cache')
OUT = os.path.join(ROOT, 'public', 'data', 'world.bin.gz')

LAT0, LON0 = 42.37444, -71.11722            # John Harvard statue
R = 6378137.0
KX = math.cos(math.radians(LAT0)) * R * math.pi / 180
KY = R * math.pi / 180
BBOX = (42.3625, -71.1310, 42.3840, -71.1075)  # S, W, N, E — same as tools/query.overpass
log = lambda *a: print(*a, file=sys.stderr)


def proj(lat, lon):
    return ((lon - LON0) * KX, -(lat - LAT0) * KY)


X0, Z1 = proj(BBOX[0], BBOX[1])
X1, Z0 = proj(BBOX[2], BBOX[3])
CLIP = (X0, Z0, X1, Z1)


def h32(s):
    return zlib.crc32(str(s).encode()) & 0xffffffff


def pick(lst, key):
    return lst[h32(key) % len(lst)]


# ================================================================ geometry helpers
def area(r):
    a = 0.0
    for i in range(len(r)):
        x1, z1 = r[i - 1]
        x2, z2 = r[i]
        a += x1 * z2 - x2 * z1
    return a / 2


def centroid(r):
    a = area(r)
    if abs(a) < 1e-6:
        return (sum(p[0] for p in r) / len(r), sum(p[1] for p in r) / len(r))
    cx = cz = 0.0
    for i in range(len(r)):
        x1, z1 = r[i - 1]
        x2, z2 = r[i]
        f = x1 * z2 - x2 * z1
        cx += (x1 + x2) * f
        cz += (z1 + z2) * f
    return (cx / (6 * a), cz / (6 * a))


def pip(x, z, r):
    inside = False
    j = len(r) - 1
    for i in range(len(r)):
        xi, zi = r[i]
        xj, zj = r[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def pip_rings(x, z, rings):
    return pip(x, z, rings[0]) and not any(pip(x, z, h) for h in rings[1:])


def seg_dist(px, pz, ax, az, bx, bz):
    dx, dz = bx - ax, bz - az
    L = dx * dx + dz * dz
    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (pz - az) * dz) / L))
    qx, qz = ax + t * dx, az + t * dz
    return math.hypot(px - qx, pz - qz), qx, qz


def simplify(pts, tol):
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        best, bi = 0, -1
        for i in range(a + 1, b):
            d = seg_dist(*pts[i], *pts[a], *pts[b])[0]
            if d > best:
                best, bi = d, i
        if best > tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def clean_ring(r, tol=0.1):
    if r and len(r) > 1 and r[0] == r[-1]:
        r = r[:-1]
    if not r or len(r) < 3:
        return None
    far = max(range(len(r)), key=lambda i: (r[i][0] - r[0][0]) ** 2 + (r[i][1] - r[0][1]) ** 2)
    out = simplify(r[:far + 1], tol)[:-1] + simplify(r[far:] + [r[0]], tol)[:-1]
    o2 = []
    for p in out:
        if not o2 or math.hypot(p[0] - o2[-1][0], p[1] - o2[-1][1]) > 0.05:
            o2.append(p)
    return o2 if len(o2) >= 3 and abs(area(o2)) > 0.4 else None


def clip_ring(r, box):
    x0, z0, x1, z1 = box
    def clip(pts, inside, inter):
        out = []
        for i in range(len(pts)):
            cur, prev = pts[i], pts[i - 1]
            if inside(cur):
                if not inside(prev):
                    out.append(inter(prev, cur))
                out.append(cur)
            elif inside(prev):
                out.append(inter(prev, cur))
        return out
    ix = lambda xc: (lambda a, b: (xc, a[1] + (b[1] - a[1]) * (xc - a[0]) / (b[0] - a[0])))
    iz = lambda zc: (lambda a, b: (a[0] + (b[0] - a[0]) * (zc - a[1]) / (b[1] - a[1]), zc))
    pts = r
    for inside, inter in ((lambda p: p[0] >= x0, ix(x0)), (lambda p: p[0] <= x1, ix(x1)),
                          (lambda p: p[1] >= z0, iz(z0)), (lambda p: p[1] <= z1, iz(z1))):
        if not pts:
            break
        pts = clip(pts, inside, inter)
    return pts


def clip_line(pts, box, pad=40):
    """Liang–Barsky each segment against the (padded) box; returns the pieces that remain."""
    x0, z0, x1, z1 = box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad
    out, cur = [], []
    for i in range(1, len(pts)):
        (ax, az), (bx, bz) = pts[i - 1], pts[i]
        dx, dz = bx - ax, bz - az
        t0, t1, ok = 0.0, 1.0, True
        for p_, q_ in ((-dx, ax - x0), (dx, x1 - ax), (-dz, az - z0), (dz, z1 - az)):
            if p_ == 0:
                if q_ < 0:
                    ok = False
                    break
            else:
                r = q_ / p_
                if p_ < 0:
                    t0 = max(t0, r)
                else:
                    t1 = min(t1, r)
        if not ok or t0 > t1:
            if len(cur) >= 2:
                out.append(cur)
            cur = []
            continue
        a = (ax + dx * t0, az + dz * t0)
        b = (ax + dx * t1, az + dz * t1)
        if not cur:
            cur = [a]
        elif t0 > 0:
            if len(cur) >= 2:
                out.append(cur)
            cur = [a]
        cur.append(b)
        if t1 < 1:
            if len(cur) >= 2:
                out.append(cur)
            cur = []
    if len(cur) >= 2:
        out.append(cur)
    return out


def stitch(ways):
    ways = [list(w) for w in ways if len(w) >= 2]
    rings = []
    while ways:
        cur = ways.pop()
        changed = True
        while cur[0] != cur[-1] and changed:
            changed = False
            for i, w in enumerate(ways):
                if w[0] == cur[-1]:
                    cur += w[1:]
                elif w[-1] == cur[-1]:
                    cur += w[::-1][1:]
                elif w[-1] == cur[0]:
                    cur = w[:-1] + cur
                elif w[0] == cur[0]:
                    cur = w[::-1][:-1] + cur
                else:
                    continue
                ways.pop(i)
                changed = True
                break
        if len(cur) >= 4:
            rings.append(cur)
    return rings


def in_box(x, z, pad=0):
    return X0 - pad <= x <= X1 + pad and Z0 - pad <= z <= Z1 + pad


def num(v, default=None):
    if v is None:
        return default
    s = str(v).strip().lower().replace(',', '.')
    try:
        if s.endswith("'") or s.endswith('ft'):
            return float(s.rstrip("'ft ").strip()) * 0.3048
        return float(s.split()[0].rstrip('m'))
    except ValueError:
        return default


def obb(ring):
    best = None
    for i in range(len(ring)):
        ax, az = ring[i - 1]
        bx, bz = ring[i]
        L = math.hypot(bx - ax, bz - az)
        if L < 1e-6:
            continue
        ux, uz = (bx - ax) / L, (bz - az) / L
        us = [p[0] * ux + p[1] * uz for p in ring]
        vs = [-p[0] * uz + p[1] * ux for p in ring]
        a = (max(us) - min(us)) * (max(vs) - min(vs))
        if best is None or a < best[0]:
            best = (a, ux, uz, min(us), max(us), min(vs), max(vs))
    a, ux, uz, u0, u1, v0, v1 = best
    cu, cv = (u0 + u1) / 2, (v0 + v1) / 2
    cx, cz = cu * ux - cv * uz, cu * uz + cv * ux
    hl, hw = (u1 - u0) / 2, (v1 - v0) / 2
    if hw > hl:
        ux, uz, hl, hw = -uz, ux, hw, hl
    return cx, cz, ux, uz, hl, hw


class Grid:
    def __init__(self, cell=25.0):
        self.cell, self.c = cell, {}

    def add(self, x0, z0, x1, z1, item):
        c = self.cell
        for i in range(int(math.floor(x0 / c)), int(math.floor(x1 / c)) + 1):
            for j in range(int(math.floor(z0 / c)), int(math.floor(z1 / c)) + 1):
                self.c.setdefault((i, j), []).append(item)

    def near(self, x, z):
        return self.c.get((int(math.floor(x / self.cell)), int(math.floor(z / self.cell))), [])


# ================================================================ OSM
osm = json.load(open(os.path.join(C, 'osm.json')))['elements']
log(f'OSM: {len(osm)} elements')


def geom(way):
    return [proj(p['lat'], p['lon']) for p in way.get('geometry') or [] if p]


def polygon_of(el):
    if el['type'] == 'way':
        g = geom(el)
        if len(g) < 4 or g[0] != g[-1]:
            return []
        r = clean_ring(g)
        return [[r]] if r else []
    mem = lambda role: stitch([[(p['lat'], p['lon']) for p in m.get('geometry') or [] if p]
                               for m in el.get('members', []) if m['type'] == 'way' and m.get('role') in role])
    outers = [clean_ring([proj(*p) for p in r]) for r in mem(('outer', ''))]
    inners = [clean_ring([proj(*p) for p in r]) for r in mem(('inner',))]
    return [[o] + [h for h in inners if h and pip(*h[0], o)] for o in outers if o]


# ================================================================ Cambridge GIS
def cgis(name):
    p = os.path.join(C, 'cgis', name + '.geojson')
    return json.load(open(p))['features'] if os.path.exists(p) else []


def gj_polys(g):
    if not g:
        return []
    if g['type'] == 'Polygon':
        cs = [g['coordinates']]
    elif g['type'] == 'MultiPolygon':
        cs = g['coordinates']
    else:
        return []
    out = []
    for poly in cs:
        rings = [clean_ring([proj(la, lo) for lo, la, *_ in r], 0.08) for r in poly]
        if rings and rings[0]:
            out.append([rings[0]] + [h for h in rings[1:] if h])
    return out


def gj_lines(g):
    if not g:
        return []
    if g['type'] == 'LineString':
        cs = [g['coordinates']]
    elif g['type'] == 'MultiLineString':
        cs = g['coordinates']
    else:
        return []
    return [[proj(la, lo) for lo, la, *_ in l] for l in cs if len(l) >= 2]


# ================================================================ LiDAR rasters
L = np.load(os.path.join(C, 'lidar.npz'))
GX0, GZ0, GNX, GNZ, _ = L['meta']
GX0, GZ0, GNX, GNZ = float(GX0), float(GZ0), int(GNX), int(GNZ)
gmin, top, mr, mrn, wat, deck, bldz = L['gmin'], L['top'], L['mr'], L['mrn'], L['water'], L['deck'], L['bld']
log(f'LiDAR grid {GNX}x{GNZ}; ground cells {np.isfinite(gmin).mean()*100:.0f}%')

# --- terrain: fill holes (under buildings, water) from nearest ground, then smooth
valid = np.isfinite(gmin)
# despike: a ground return far above its neighbourhood median is misclassified
med = ndimage.median_filter(np.where(valid, gmin, np.nan_to_num(gmin, posinf=0)), size=5)
valid &= gmin < med + 1.5
_, (ii, jj) = ndimage.distance_transform_edt(~valid, return_indices=True)
dtm = gmin[ii, jj]
# water: the river surface (class 9) is flat; set it from the median water return
wmask = wat > 0
WATER_Z = float(np.median(top[wmask & np.isfinite(top)])) if wmask.any() else float(np.percentile(dtm, 1))
log(f'water level {WATER_Z:.2f} m')
dtm = ndimage.gaussian_filter(dtm, 0.7)          # light: keep embankments, plazas and kerb-line steps


def cell(x, z):
    return int(math.floor(z - GZ0)), int(math.floor(x - GX0))


def dtm_at(x, z):
    j, i = cell(x, z)
    j = min(max(j, 0), GNZ - 1)
    i = min(max(i, 0), GNX - 1)
    return float(dtm[j, i])


DATUM = dtm_at(0, 0)
log(f'ground at statue {DATUM:.2f} m NAVD88')
chm_top = np.where(np.isfinite(top), top, dtm) - dtm          # height of anything above bare earth
bchm = np.where(np.isfinite(bldz), bldz - dtm, -1.0)            # height of building returns (class 6) only
slope = np.hypot(*np.gradient(ndimage.median_filter(np.where(np.isfinite(bldz), bldz, np.where(np.isfinite(top), top, dtm)), size=3)))


def raster_mask(rings, pad=0):
    """boolean mask (in LiDAR grid) of a polygon with holes; returns (j0, i0, mask)."""
    xs = [p[0] for p in rings[0]]
    zs = [p[1] for p in rings[0]]
    i0 = max(int(math.floor(min(xs) - GX0)) - 1 - pad, 0)
    j0 = max(int(math.floor(min(zs) - GZ0)) - 1 - pad, 0)
    i1 = min(int(math.ceil(max(xs) - GX0)) + 2 + pad, GNX)
    j1 = min(int(math.ceil(max(zs) - GZ0)) + 2 + pad, GNZ)
    if i1 <= i0 or j1 <= j0:
        return j0, i0, np.zeros((0, 0), bool)
    im = Image.new('1', (i1 - i0, j1 - j0), 0)
    d = ImageDraw.Draw(im)
    d.polygon([(x - GX0 - i0, z - GZ0 - j0) for x, z in rings[0]], fill=1)
    for h in rings[1:]:
        d.polygon([(x - GX0 - i0, z - GZ0 - j0) for x, z in h], fill=0)
    return j0, i0, np.array(im, dtype=bool)


def lidar_stats(rings):
    j0, i0, m = raster_mask(rings)
    if m.size == 0 or m.sum() < 3:
        return None
    er = ndimage.binary_erosion(m, iterations=1)
    if er.sum() >= max(6, m.sum() * 0.25):
        m = er
    sl = (slice(j0, j0 + m.shape[0]), slice(i0, i0 + m.shape[1]))
    t = bldz[sl][m]
    ok = np.isfinite(t)
    if ok.sum() < max(3, 0.3 * m.sum()):      # too few building-class returns: fall back to the raw surface
        t = top[sl][m]
        ok = np.isfinite(t)
    if ok.sum() < 3:
        return None
    # ground reference: lowest-ish bare earth just around the footprint
    big = ndimage.binary_dilation(m, iterations=3) & ~ndimage.binary_dilation(m, iterations=1)
    g = dtm[sl][big] if big.any() else dtm[sl][m]
    gref = float(np.percentile(g, 30))
    hv = t[ok] - gref
    s = slope[sl][m][ok]
    return dict(gref=gref, p10=float(np.percentile(hv, 10)), p50=float(np.percentile(hv, 50)), p90=float(np.percentile(hv, 90)),
                top=float(np.percentile(hv, 99.7)), mx=float(hv.max()), pitched=float(((s > 0.25) & (s < 1.8)).mean()),
                n=int(ok.sum()))


# ================================================================ aerial imagery (MassGIS spring 2025, leaf-off)
ORTHO = np.load(os.path.join(C, 'ortho.npz'))['rgb'] if os.path.exists(os.path.join(C, 'ortho.npz')) else None


def ortho_colour(rings, erode=2):
    """median roof colour seen from the air, or None."""
    if ORTHO is None:
        return None
    j0, i0, m = raster_mask(rings)
    if m.size == 0:
        return None
    e = ndimage.binary_erosion(m, iterations=erode)
    if e.sum() >= 6:
        m = e
    if m.sum() < 3:
        return None
    px = ORTHO[j0:j0 + m.shape[0], i0:i0 + m.shape[1]][m].astype(np.float32)
    c = np.median(px, axis=0)
    c = (c * 0.75 + c.mean() * 0.25) * 0.93          # photos of roofs read a little blue/saturated: pull toward grey
    return '#%02x%02x%02x' % tuple(int(min(255, max(0, v))) for v in c)


def cells_to_polys(comp, j0, i0):
    """boolean cell mask -> shapely geometry in local metres (holes handled by even-odd)."""
    shape = Polygon()
    for c in measure.find_contours(np.pad(comp, 1).astype(np.float32), 0.5):
        if len(c) < 4:
            continue
        pts = [(GX0 + i0 + q[1] - 1 + 0.5, GZ0 + j0 + q[0] - 1 + 0.5) for q in c]
        poly = make_valid(Polygon(pts))
        shape = shape.symmetric_difference(poly)
    return shape


def geom_rings(g, min_area):
    out = []
    polys = [g] if isinstance(g, Polygon) else [q for q in getattr(g, 'geoms', []) if isinstance(q, Polygon)]
    for q in polys:
        if q.area < min_area:
            continue
        r = [clean_ring(list(q.exterior.coords), 0.25)] + [clean_ring(list(h.coords), 0.25) for h in q.interiors]
        r = [x for x in r if x]
        if r and r[0]:
            out.append(r)
    return out


def height_zones(rings, gref, base, depth=0):
    """LiDAR height zones standing >=3.5 m above `base` inside a footprint -> [(rings, height)]."""
    j0, i0, m = raster_mask(rings)
    if m.size == 0 or m.sum() < 120:
        return []
    sl = (slice(j0, j0 + m.shape[0]), slice(i0, i0 + m.shape[1]))
    hz = bldz[sl] - gref
    hz = np.where(m & np.isfinite(hz), hz, 0).astype(np.float32)
    hz = ndimage.median_filter(hz, 3)
    up = m & (hz > base + 3.5)
    up = ndimage.binary_closing(ndimage.binary_opening(up, iterations=2), iterations=1) & m
    if up.sum() < 40 or up.sum() > 0.85 * m.sum():
        return []
    fp = make_valid(Polygon(rings[0], rings[1:]))
    lab, n = ndimage.label(up)
    out = []
    for k in range(1, n + 1):
        comp = lab == k
        if comp.sum() < 40:
            continue
        zh = float(np.median(hz[comp]))
        g = make_valid(cells_to_polys(comp, j0, i0).simplify(0.5)).intersection(fp)
        for r in geom_rings(g, 30):
            out.append((r, zh))
            if depth < 1:
                out += height_zones(r, gref, zh, depth + 1)
    return out


def ridge_across(rings, gref):
    """True when a gable's ridge runs across the footprint's short axis (LiDAR heights vary along the long axis)."""
    j0, i0, m = raster_mask(rings)
    if m.size == 0 or m.sum() < 20:
        return False
    cx, cz, ux, uz, hl, hw = obb(rings[0])
    jj, ii = np.nonzero(m)
    x, z = GX0 + i0 + ii + 0.5, GZ0 + j0 + jj + 0.5
    h = bldz[j0 + jj, i0 + ii] - gref
    ok = np.isfinite(h)
    if ok.sum() < 20:
        return False
    u = np.abs((x - cx) * ux + (z - cz) * uz)[ok] / max(hl, 0.1)
    v = np.abs(-(x - cx) * uz + (z - cz) * ux)[ok] / max(hw, 0.1)
    h = h[ok]
    cu, cv = np.corrcoef(h, -u)[0, 1], np.corrcoef(h, -v)[0, 1]
    return bool(np.isfinite(cu) and np.isfinite(cv) and cu > cv + 0.15)


# ================================================================ palettes / tables
PAL, PAL_I = [], {}


def col(hexs):
    hexs = hexs.lower()
    if hexs not in PAL_I:
        PAL_I[hexs] = len(PAL)
        PAL.append(hexs)
    return PAL_I[hexs]


BRICK = ['#8e4636', '#9a4c39', '#a0533f', '#87412f', '#94503c', '#7f3f31']
STONE = ['#cfc6b4', '#d6cfbf', '#c4b9a3']
CONCRETE = ['#b8b3a9', '#c4bfb5', '#aaa59b']
CLAPBOARD = ['#ece8de', '#cdd3cd', '#dcd1b5', '#b9c5ca', '#e3d9c2', '#a3b3aa', '#dccaa4', '#c9baa7',
             '#f2eee5', '#aab6c1', '#cdb69b', '#d6c3c7', '#9eaa95', '#e6dcc9']
TOWN = ['#a0533f', '#8e4636', '#cbbd9e', '#b8ab90', '#a3a19c', '#dcd8cf', '#c9b79a', '#9a4c39', '#bfb4a2']
SLATE = ['#4b4e56', '#55575d', '#4f4b4d']
SHINGLE = ['#5d5953', '#4e4b49', '#6b6056', '#41444a', '#6e6a64', '#5a4a44']
FLATROOF = ['#8f8d89', '#7f7e7b', '#9b9994', '#86847f']
COPPER = '#6f9f8e'
COLOUR_NAMES = {'white': '#eeeeea', 'red': '#9a4c39', 'brown': '#7a5a45', 'grey': '#9c9c98', 'gray': '#9c9c98',
                'beige': '#d6c8a8', 'yellow': '#e2cf8a', 'black': '#3a3a3a', 'blue': '#7d93ad', 'green': '#7d977f',
                'tan': '#cdb48d', 'cream': '#e9e0c8', 'orange': '#c98a55', 'silver': '#b9bcc0'}


def colour_tag(v):
    if not v:
        return None
    v = v.strip().lower()
    if v.startswith('#') and len(v) in (4, 7):
        return '#' + ''.join(c * 2 for c in v[1:]) if len(v) == 4 else v
    return COLOUR_NAMES.get(v)


# window styles: 0 none, 1 Georgian (white-trimmed sash), 2 modern grid/ribbon, 3 house, 4 shopfront, 5 tall church windows
NAMED = {
    'University Hall': (STONE[1], 1), 'Langdell Hall': (STONE[0], 1), 'Littauer Center': (STONE[0], 1),
    'Austin Hall': ('#8f6f55', 1), 'Adolphus Busch Hall': ('#cdbb9a', 5), 'Widener Library': ('#a4553e', 1),
    'Harvard Science Center': (CONCRETE[0], 2), 'Carpenter Center': ('#cfcac0', 2), 'William James Hall': ('#e3dfd6', 2),
    'Gund Hall': ('#aaa59b', 2), 'Smith Campus Center': ('#d0c9be', 2), 'Leverett F Tower': ('#bfb6a8', 2),
    'Leverett G Tower': ('#bfb6a8', 2), 'Mather House': ('#b6ad9f', 2), 'Mather House Tower': ('#b6ad9f', 2),
    'New Quincy': ('#c9c2b6', 2), 'Loeb Drama Center': ('#b2aca3', 2), 'Science and Engineering Complex': ('#dcdcd8', 2),
    'Harvard Art Museums': (BRICK[1], 1), 'Memorial Church': ('#9a4c39', 5), 'Memorial Hall': ('#8b4a3a', 5),
    'Annenberg Hall': ('#8b4a3a', 5), 'Memorial Hall Tower': ('#8b4a3a', 5), 'Holden Chapel': (BRICK[0], 5),
    'Harvard Stadium': ('#c9c3b5', 0), 'Pusey Library': (CONCRETE[1], 2), 'Larsen Hall': (CONCRETE[2], 2),
    'Northwest Building': ('#b9b2a5', 2), 'Harvard Law School Wasserstein Hall': ('#c7bca9', 2),
}
ROOF_SHAPES = {'flat': 0, 'gabled': 1, 'skillion': 1, 'gambrel': 1, 'saltbox': 1, 'hipped': 2, 'half-hipped': 2,
               'quadruple_saltbox': 2, 'side_hipped': 2, 'cross_gabled': 2, 'pyramidal': 3, 'dome': 4, 'round': 4,
               'onion': 4, 'mansard': 5, 'many': 5, 'complex': 5}
DEFAULT_LEVELS = {'detached': 2, 'house': 2, 'semidetached_house': 2, 'terrace': 3, 'apartments': 4, 'residential': 3,
                  'dormitory': 4, 'university': 4, 'college': 4, 'school': 3, 'retail': 2, 'commercial': 3,
                  'office': 4, 'hotel': 6, 'garage': 1, 'garages': 1, 'shed': 1, 'service': 1, 'kiosk': 1,
                  'parking': 4, 'church': 2, 'civic': 3, 'fire_station': 2}
HOUSEY = {'detached', 'house', 'semidetached_house', 'terrace'}

names, NAME_I = [], {}


def name_idx(n):
    if not n:
        return -1
    if n not in NAME_I:
        NAME_I[n] = len(names)
        names.append(n)
    return NAME_I[n]


# ================================================================ campus membership (styling only)
campus = []
for e in osm:
    t = e.get('tags', {})
    if (t.get('amenity') == 'university' and 'Harvard' in (t.get('name') or '')) or t.get('name') in ('Old Yard', 'Law School Yard'):
        campus += polygon_of(e)
on_campus = lambda x, z: any(pip_rings(x, z, p) for p in campus)

# ================================================================ Cambridge building heights (fallback source)
cam_b = []
cam_grid = Grid(30)
for f in cgis('buildings'):
    p = f['properties']
    if p.get('TYPE') not in ('BLDG', 'OUTBLDG', 'OVHD-WALKWAY', 'GAS-STATION', 'CONSTRUCT', 'MOBILE'):
        continue
    for rings in gj_polys(f['geometry']):
        cx, cz = centroid(rings[0])
        if not in_box(cx, cz, 30):
            continue
        rec = dict(rings=rings, c=(cx, cz), eave=(p.get('ELEV_GL') or 0) * 0.3048, top=(p.get('TOP_GL') or 0) * 0.3048,
                   type=p['TYPE'], used=False)
        cam_b.append(rec)
        cam_grid.add(cx, cz, cx, cz, rec)
log(f'Cambridge buildings in box: {len(cam_b)}')

# ================================================================ buildings
buildings = []   # dicts
skipped = 0
for e in osm:
    t = e.get('tags', {})
    kind = t.get('building') or ('part' if t.get('building:part') else None)
    if not kind or kind in ('no', 'demolished', 'ruins', 'bridge'):
        continue
    if t.get('location') == 'underground' or num(t.get('layer'), 0) < 0:
        skipped += 1
        continue
    for rings in polygon_of(e):
        cx, cz = centroid(rings[0])
        if not in_box(cx, cz):
            continue
        buildings.append(dict(rings=rings, t=t, kind=kind, id=e['id'], c=(cx, cz), name=t.get('name'), part=kind == 'part'))
# mark Cambridge footprints that OSM already has
for b in buildings:
    xs = [p[0] for p in b['rings'][0]]
    zs = [p[1] for p in b['rings'][0]]
    for i in range(int(math.floor(min(xs) / 30)), int(math.floor(max(xs) / 30)) + 1):
        for j in range(int(math.floor(min(zs) / 30)), int(math.floor(max(zs) / 30)) + 1):
            for cb in cam_grid.c.get((i, j), []):
                if pip(*cb['c'], b['rings'][0]):
                    cb['used'] = True
                    b.setdefault('cam', []).append(cb)
    if 'cam' not in b:
        for cb in cam_grid.near(*b['c']):
            if pip_rings(*b['c'], cb['rings']):
                b['cam'] = [cb]
                cb['used'] = True
added = 0
for cb in cam_b:
    if not cb['used'] and in_box(*cb['c']) and abs(area(cb['rings'][0])) > 6 and cb['type'] != 'OVHD-WALKWAY':
        buildings.append(dict(rings=cb['rings'], t={}, kind='yes', id=h32(cb['c']), c=cb['c'], name=None, part=False, cam=[cb], camonly=True))
        added += 1
log(f'{len(buildings)} buildings ({added} only in Cambridge GIS, {skipped} underground skipped)')

src_count = {'lidar': 0, 'cambridge': 0, 'osm': 0, 'tag': 0}
B_OUT = []
for b in buildings:
    t, kind, rings = b['t'], b['kind'], b['rings']
    cx, cz = b['c']
    name = b['name']
    campus_b = kind in ('university', 'college', 'dormitory') or on_campus(cx, cz)
    housey = kind in HOUSEY
    floor_h = 3.7 if campus_b and not housey else (3.0 if housey else 3.3)
    levels = num(t.get('building:levels'))
    shape = ROOF_SHAPES.get((t.get('roof:shape') or '').lower())
    min_h = num(t.get('min_height'))
    if min_h is None and t.get('building:min_level'):
        min_h = num(t.get('building:min_level'), 0) * floor_h
    min_h = min_h or 0
    st = lidar_stats(rings)
    cam = b.get('cam')
    cam_eave = max((c['eave'] for c in cam), default=0) if cam else 0
    cam_top = max((c['top'] for c in cam), default=0) if cam else 0
    lidar_ok = st is not None and st['p50'] > 2.0 and st['n'] >= 4
    # new construction since the 2021 flight: LiDAR sees ground but the city survey has a building
    if lidar_ok and cam_top > 6 and st['p50'] < 0.5 * cam_eave:
        lidar_ok = False
    tag_h = num(t.get('height'))
    if tag_h is not None and (b['part'] or not lidar_ok):
        wall, top_h, src = tag_h, tag_h, 'tag'
        if shape is None:
            shape = 1 if housey else 0
        rise = num(t.get('roof:height'))
        if rise is None:
            rise = -1 if shape else 0
        elif shape:
            wall = max(min_h + 2.5, tag_h - rise)
    elif lidar_ok:
        src = 'lidar'
        pitched = st['pitched'] > 0.45 and st['p90'] - st['p10'] > 1.5
        if shape is None:
            shape = (1 if housey else 2) if pitched and abs(area(rings[0])) < 3000 else 0
        if shape:
            wall = max(st['p10'], 2.4)
            rise = max(0.0, st['p90'] - wall)
            if rise < 0.8:
                shape, rise, wall = 0, 0, st['p50']
        else:
            wall, rise = st['p50'], 0
        top_h = st['top']
    elif cam and cam_eave > 1:
        src = 'cambridge'
        wall = cam_eave
        top_h = cam_top
        if shape is None:
            shape = (1 if housey else 2) if cam_top - cam_eave > 1.5 else 0
        rise = max(0.0, min(cam_top - cam_eave, 12)) if shape else 0
    else:
        src = 'osm'
        if levels is None:
            levels = DEFAULT_LEVELS.get(kind, 4 if campus_b else 3)
            if abs(area(rings[0])) < 60 and kind in ('yes', 'part'):
                levels = 1
        if shape is None:
            shape = 1 if housey else 0
        wall = min_h + levels * floor_h + (0.6 if levels > 1 else 0.3)
        rise = (num(t.get('roof:levels'), 0) or 0) * 2.8 if shape else 0
        rise = rise or (-1 if shape else 0)
        top_h = wall + max(rise, 0)
    src_count[src] += 1
    if kind == 'roof':
        min_h, wall, shape, rise = max(min_h, 2.6), max(wall, 3.0), 0, 0
    wall = max(wall, min_h + 1.0)
    if name == 'Memorial Hall Tower':
        shape, rise = 3, max(top_h - wall, 15) if src != 'tag' else 19.4
        if src == 'tag':
            wall = top_h - rise

    # colours + windows
    wall_c = colour_tag(t.get('building:colour'))
    win = 0
    mat = (t.get('building:material') or '').lower()
    if name in NAMED:
        wall_c, win = NAMED[name]
    if wall_c is None:
        if mat == 'brick':
            wall_c = pick(BRICK, b['id'])
        elif mat in ('stone', 'granite', 'limestone', 'sandstone', 'marble'):
            wall_c = pick(STONE, b['id'])
        elif mat in ('concrete', 'cement_block'):
            wall_c, win = pick(CONCRETE, b['id']), 2
        elif mat in ('wood', 'timber_framing', 'vinyl'):
            wall_c, win = pick(CLAPBOARD, b['id']), 3
        elif mat == 'glass':
            wall_c, win = '#7f95a3', 2
        elif housey:
            wall_c = pick(CLAPBOARD, b['id'])
        elif campus_b:
            wall_c = pick(BRICK, b['id'])
        elif b.get('camonly') and wall < 7.5:
            wall_c = pick(CLAPBOARD + TOWN, b['id'])
        else:
            wall_c = pick(TOWN, b['id'])
    if not win:
        if kind in ('garage', 'garages', 'shed', 'roof', 'service', 'parking', 'kiosk') or wall < 2.7 or (b.get('camonly') and abs(area(rings[0])) < 35):
            win = 0
        elif housey or wall_c in CLAPBOARD:
            win = 3
        elif kind in ('retail', 'commercial') or (not campus_b and kind == 'yes' and wall < 12 and wall_c in TOWN[2:7]):
            win = 4
        elif kind == 'church':
            win = 5
        else:
            win = 1
    roof_c = colour_tag(t.get('roof:colour'))
    if roof_c is None and src == 'lidar':
        roof_c = ortho_colour(rings)
        if roof_c:
            src_count['roof_photo'] = src_count.get('roof_photo', 0) + 1
    if roof_c is None:
        if shape == 4:
            roof_c = COPPER
        elif shape:
            roof_c = pick(SLATE if campus_b else SHINGLE, b['id'] * 7)
        else:
            roof_c = pick(FLATROOF, b['id'])
    # ---- facade detail: hand-written spec for named buildings, otherwise defaults by type
    sp = SPECS.get(name) or {}
    if sp.get('wall'):
        wall_c = sp['wall']
    if sp.get('win'):
        win = WIN_CODE[sp['win']]
    if sp.get('roof'):
        roof_c = sp['roof']
    trim_c, plinth, cornice, belt, quoins, dormers, balus = None, None, 0.0, 0, False, 0, False
    if sp:
        trim_c = sp.get('trim')
        plinth = sp.get('plinth')
        cornice = sp.get('cornice', 0.0)
        belt, quoins, dormers, balus = sp.get('belt', 0), sp.get('quoins', False), sp.get('dormers', 0), sp.get('balustrade', False)
        src_count['spec'] = src_count.get('spec', 0) + 1
    elif win in (1, 4) and wall >= 5:
        # Georgian / commercial masonry: granite base course and a painted or stone cornice
        brickish = wall_c in BRICK or wall_c in TOWN[:2] or wall_c == TOWN[7]
        trim_c = '#efece4' if (campus_b and brickish) else ('#d6cdb8' if brickish else None)
        plinth = ('#a8a59c', 0.6 if wall < 20 else 0.9)
        cornice = 0.35 if wall < 20 else 0.5
    elif win == 3 and wall >= 4:
        trim_c, cornice = '#efece4', 0.22                 # clapboard: white eave trim
    elif win == 5:
        plinth, cornice, trim_c = ('#a8a59c', 0.8), 0.4, '#d6cdb8'
    fh = floor_h if win != 5 else min(wall - min_h, 25)
    # floors: the spec's storeys, then OSM's counted storeys, beat a guessed storey height
    fl = int(round(levels)) if (t.get('building:levels') and levels and 0 < levels < 60 and win not in (0, 5)) else 0
    if sp.get('floors') and win not in (0, 5):
        fl = sp['floors']
    ridge = 1 if (shape == 1 and src == 'lidar' and ridge_across(rings, st['gref'])) else 0
    zones = []
    if src == 'lidar' and not b['part'] and st['pitched'] < 0.35 and abs(area(rings[0])) > 150 and name != 'Memorial Hall Tower':
        zones = height_zones(rings, st['gref'], wall)
    b.update(wall=wall, rise=rise, top=top_h, shape=shape, src=src, zones=zones, wall_c=wall_c)
    fx = (1 if plinth else 0) | (2 if cornice else 0) | (4 if belt == 1 else 0) | (8 if belt == 2 else 0) | \
         (16 if quoins is True else 0) | (32 if balus else 0) | (64 if quoins == 'boards' else 0)
    B_OUT.append(dict(rings=rings, wall=wall, minh=min_h, shape=shape, rise=rise, wc=col(wall_c), rc=roof_c, win=win,
                      fx=fx, trim=col(trim_c or wall_c), plc=col(plinth[0]) if plinth else 0, plh=plinth[1] if plinth else 0,
                      cor=cornice, dorm=dormers, gab=col(sp['gable']) if sp.get('gable') else 0,
                      fh=fh, name=name_idx(name), top=top_h, fl=fl, ridge=ridge, gref=(st['gref'] - DATUM) if st else None,
                      cand=src == 'lidar' and not b['part'] and not zones and abs(area(rings[0])) >= 40 and name != 'Memorial Hall Tower'))
    for zr, zh in zones:
        zc = ortho_colour(zr, 1) or roof_c
        B_OUT.append(dict(rings=zr, wall=zh, minh=0, shape=0, rise=0, wc=col(wall_c), rc=zc, win=win, fh=fh,
                          fx=2 if cornice else 0, trim=col(trim_c or wall_c), plc=0, plh=0, cor=cornice, dorm=0,
                          name=-1, top=zh, fl=0, ridge=0, gref=None))
        src_count['zones'] = src_count.get('zones', 0) + 1
log('building height sources:', src_count)

# measured roof surfaces (adaptive TIN of the LiDAR roof). Off by default: on noisy slate roofs the TIN reads worse
# than the fitted parametric roof, which already matches the LiDAR to within ~1 m on most buildings.
USE_TIN = os.environ.get('TIN_ROOFS') == '1'
ntin = nx_ = 0
for ob in B_OUT if USE_TIN else []:
    ob['tin'] = None
    if not ob.get('cand'):
        continue
    rings = ob['rings']
    j0, i0, m = raster_mask(rings)
    if m.size == 0:
        continue
    seed = [p_ for r in rings for p_ in r]
    A = abs(area(rings[0]))
    hzb = bldz[j0:j0 + m.shape[0], i0:i0 + m.shape[1]] - (ob['gref'] + DATUM) if ob.get('gref') is not None else None   # heights above the building's own ground
    if hzb is None:
        continue
    # keep the clean parametric roof wherever it already matches the LiDAR to within ~1 m
    rms = parametric_rms(hzb, m, GX0 + i0, GZ0 + j0, rings, ob['shape'], ob['wall'], ob['rise'] if ob['rise'] > 0 else (0 if not ob['shape'] else 6), obb, area)
    if rms < 1.0:
        continue
    r = roof_tin(bldz[j0:j0 + m.shape[0], i0:i0 + m.shape[1]] - DATUM, m, GX0 + i0, GZ0 + j0, seed, tol=0.45,
                 max_pts=len(seed) + 30 + int(A / 15))
    if not r or len(r[0]) - len(seed) < 1:
        continue
    verts = r[0]
    # sanity: a measured roof must sit near the measured walls
    ys = [v[2] for v in verts[:len(seed)]]
    if max(ys) - min(ys) > 60:
        continue
    ob['tin'] = (ys, verts[len(seed):])
    ntin += 1; nx_ += len(verts) - len(seed)
log(f'{ntin} measured roofs ({nx_} interior points)')

by_name = {}
for b in buildings:
    if b['name'] and (b['name'] not in by_name or abs(area(b['rings'][0])) > abs(area(by_name[b['name']]['rings'][0]))):
        by_name[b['name']] = b

# ================================================================ ground areas (drawn in this order)
GROUND = [  # kind, colour
    ('grass', '#86a25f'), ('garden', '#7c9a58'), ('construction', '#a48f72'), ('wood', '#5f7f45'), ('pitch', '#6f9a4f'),
    ('playground', '#c3a57e'), ('court', '#5d7f86'), ('track', '#b25a44'), ('sand', '#cdbb8f'), ('flowerbed', '#6d6a3e'),
    ('parking', '#707074'), ('island', '#9aa07f'), ('water', '#4b7891'),
    # surveyed surfaces drawn after the roads
    ('sw_concrete', '#b9b4aa'), ('sw_brick', '#9c5a47'), ('sw_asphalt', '#7e7c79'), ('plaza', '#b8afa2'),
    ('path', '#aaa496'), ('path_dirt', '#a99677'),
]
GK = {k: i for i, (k, _) in enumerate(GROUND)}
AFTER_ROADS = GK['sw_concrete']
areas = []      # (kind_idx, rings)
named_areas = []
for e in osm:
    t = e.get('tags', {})
    if 'building' in t or 'building:part' in t:
        continue
    k = None
    lu, le, na = t.get('landuse'), t.get('leisure'), t.get('natural')
    if lu in ('grass', 'recreation_ground', 'village_green', 'meadow', 'cemetery') or le in ('park', 'common', 'dog_park'):
        k = 'grass'
    elif le == 'garden':
        k = 'garden'
    elif lu == 'flowerbed':
        k = 'flowerbed'
    elif lu == 'construction':
        k = 'construction'
    elif le == 'pitch':
        k = 'court' if t.get('sport') in ('tennis', 'basketball', 'volleyball') or t.get('surface') in ('asphalt', 'acrylic', 'concrete') else 'pitch'
    elif le == 'track':
        k = 'track'
    elif le == 'playground':
        k = 'playground'
    elif na in ('wood', 'scrub') or lu == 'forest':
        k = 'wood'
    elif na == 'water' or t.get('water') or lu in ('reservoir', 'basin'):
        k = 'water'
    elif na in ('sand', 'beach'):
        k = 'sand'
    elif t.get('amenity') == 'parking' and t.get('parking') not in ('underground', 'multi-storey'):
        k = 'parking'
    elif (t.get('highway') == 'pedestrian' and t.get('area') == 'yes') or 'area:highway' in t:
        k = 'plaza'
    if k is None and not (t.get('name') and (t.get('amenity') == 'university' or t.get('place') == 'square')):
        continue
    for rings in polygon_of(e):
        rings = [clip_ring(r, CLIP) for r in rings]
        if not rings[0] or len(rings[0]) < 3 or abs(area(rings[0])) < 2:
            continue
        rings = [r for r in rings if r and len(r) >= 3]
        if k:
            areas.append((GK[k], rings))
        if t.get('name') and abs(area(rings[0])) > 400 and k != 'parking':
            named_areas.append((t['name'], rings, abs(area(rings[0]))))

SW = {'SW-CONCRETE': 'sw_concrete', 'SW-BRICK': 'sw_brick', 'SW-BITMINOUS': 'sw_asphalt', 'SW-OPWALK': 'sw_concrete'}
cam_sw = Grid(10)
for f in cgis('BASEMAP_Sidewalks'):
    k = SW.get(f['properties'].get('TYPE'))
    if not k:
        continue
    for rings in gj_polys(f['geometry']):
        if any(in_box(x, z, 10) for x, z in rings[0]):
            rings = [r for r in (clip_ring(r, CLIP) for r in rings) if r and len(r) >= 3]
            if rings:
                areas.append((GK[k], rings))
                for x, z in rings[0]:
                    cam_sw.add(x, z, x, z, 1)
for name, kk in (('BASEMAP_Plazas', 'plaza'), ('BASEMAP_PublicFootpaths', None), ('BASEMAP_Roads', None)):
    for f in cgis(name):
        ty = f['properties'].get('TYPE')
        k = kk or {'PAVED': 'path', 'UNPAVED': 'path_dirt', 'SW-PRIVATE': 'path', 'RD-TRAF-ISLAND': 'island'}.get(ty)
        if not k:
            continue
        for rings in gj_polys(f['geometry']):
            if any(in_box(x, z, 10) for x, z in rings[0]):
                rings = [r for r in (clip_ring(r, CLIP) for r in rings) if r and len(r) >= 3]
                if rings:
                    areas.append((GK[k], rings))
areas.sort(key=lambda a: a[0])
log(f'{len(areas)} ground polygons')
water_polys = [r for k, r in areas if k == GK['water']]

# ================================================================ roads & paths (OSM centrelines)
ROADW = {'motorway': 12, 'trunk': 12, 'primary': 11, 'secondary': 10, 'tertiary': 9, 'motorway_link': 6,
         'trunk_link': 6, 'primary_link': 6, 'secondary_link': 6, 'tertiary_link': 6, 'residential': 7,
         'unclassified': 7, 'living_street': 6, 'busway': 7, 'service': 4.5, 'pedestrian': 5, 'footway': 2.2,
         'path': 2, 'cycleway': 2.2, 'steps': 2.5, 'track': 3, 'bridleway': 2}
SURF = {'asphalt': '#7b7975', 'concrete': '#b9b3a8', 'concrete:plates': '#b9b3a8', 'paving_stones': '#a69a8c',
        'bricks': '#9c5c49', 'sett': '#8f8a84', 'paved': '#a8a39a', 'fine_gravel': '#bba98a', 'gravel': '#bba98a',
        'compacted': '#b2a383', 'dirt': '#a08a68', 'ground': '#a08a68', 'wood': '#8a6a4a', 'metal': '#8a8c8e'}
ROAD_C = '#55575a'
roads, bridges, foot_segs, road_segs = [], [], [], []
dropped_sw = 0
for e in osm:
    t = e.get('tags', {})
    hw = t.get('highway')
    if e['type'] != 'way' or hw not in ROADW or t.get('area') == 'yes':
        continue
    if t.get('tunnel') in ('yes', 'building_passage') or num(t.get('layer'), 0) < 0 or (t.get('covered') == 'yes' and hw in ('footway', 'path')) or t.get('indoor') == 'yes':
        continue
    g = geom(e)
    if len(g) < 2 or not any(in_box(x, z, 60) for x, z in g):
        continue
    pieces = [simplify(q, 0.12) for q in clip_line(g, CLIP)]
    if not pieces:
        continue
    g = max(pieces, key=len) if len(pieces) == 1 else pieces[0]
    extra = pieces[1:]
    foot = hw in ('footway', 'path', 'cycleway', 'steps', 'pedestrian', 'track', 'bridleway')
    # the city's surveyed sidewalk polygons are better than OSM sidewalk centrelines
    if foot and t.get('footway') in ('sidewalk', 'crossing'):
        cov = sum(1 for x, z in g if cam_sw.near(x, z) or cam_sw.near(x + 5, z) or cam_sw.near(x - 5, z) or cam_sw.near(x, z + 5) or cam_sw.near(x, z - 5))
        if cov >= len(g) * 0.5:
            dropped_sw += 1
            for i in range(1, len(g)):
                foot_segs.append((g[i - 1], g[i], 1.0))
            continue
    w = num(t.get('width')) if foot else None
    w = w if w and 0.8 < w < 12 else ROADW[hw]
    if not foot:
        lanes = num(t.get('lanes'))
        if lanes:
            w = max(w * 0.6, min(lanes * 3.3 + 1.2, 22))
        c, rank, segs = ROAD_C, (1 if hw in ('service', 'living_street') else 2), road_segs
    else:
        c = SURF.get(t.get('surface'), '#a9a397')
        if hw == 'cycleway' and not t.get('surface'):
            c = '#8a8783'
        rank, segs = 3, foot_segs
    for i in range(1, len(g)):
        segs.append((g[i - 1], g[i], w / 2))
    for g in [g] + extra:
        rec = dict(rank=rank, w=w, c=col(c), pts=g)
        samples = [(g[k - 1][0] + (g[k][0] - g[k - 1][0]) * f, g[k - 1][1] + (g[k][1] - g[k - 1][1]) * f) for k in range(1, len(g)) for f in (0.25, 0.5, 0.75)]
        if t.get('bridge') in ('yes', 'viaduct', 'boardwalk') and any(any(pip(x, z, p[0]) for p in water_polys) for x, z in samples):
            rec['name'] = name_idx(t.get('name'))
            bridges.append(rec)
        else:
            roads.append(rec)
roads.sort(key=lambda r: r['rank'])
log(f'{len(roads)} roads/paths ({dropped_sw} OSM sidewalks replaced by survey), {len(bridges)} bridges')

seg_grid = Grid(25)
for a, b, hw in foot_segs + road_segs:
    seg_grid.add(min(a[0], b[0]) - hw, min(a[1], b[1]) - hw, max(a[0], b[0]) + hw, max(a[1], b[1]) + hw, (a, b, hw))
bld_grid = Grid(25)
for b in buildings:
    xs = [p[0] for p in b['rings'][0]]
    zs = [p[1] for p in b['rings'][0]]
    bld_grid.add(min(xs) - 4, min(zs) - 4, max(xs) + 4, max(zs) + 4, b['rings'])


def clear_of(x, z, road_pad, bld_pad):
    for a, b, hw in seg_grid.near(x, z):
        if seg_dist(x, z, *a, *b)[0] < hw + road_pad:
            return False
    for rings in bld_grid.near(x, z):
        r = rings[0]
        if pip(x, z, r):
            return False
        if bld_pad > 0 and any(seg_dist(x, z, *r[i - 1], *r[i])[0] < bld_pad for i in range(len(r))):
            return False
    return True


# ================================================================ markings (City of Cambridge)
MK = {'PM-LANEMARKER': 0, 'PM-CROSSWALK': 1, 'PM-STOPLINE': 2, 'PM-BIKE': 3, 'PM-PARKING': 4, 'PM-PARKING-OS': 4}
markings = []
for f in cgis('TRAFFIC_PavementMarkings'):
    k = MK.get(f['properties'].get('TYPE'))
    if k is None or f['properties'].get('GRADE') == 'Above-Grade':
        continue
    for l in gj_lines(f['geometry']):
        for l in clip_line(l, CLIP, 5):
            markings.append((k, simplify(l, 0.05)))
log(f'{len(markings)} pavement markings')

# ================================================================ kerbs (City of Cambridge) — granite edges along the roads
kerbs = []
for f in cgis('BASEMAP_Curbs'):
    if f['properties'].get('GRADE') == 'Above-Grade':
        continue
    for l in gj_lines(f['geometry']):
        for l in clip_line(l, CLIP, 2):
            l = simplify(l, 0.08)
            if sum(math.hypot(l[k][0] - l[k - 1][0], l[k][1] - l[k - 1][1]) for k in range(1, len(l))) > 1.0:
                kerbs.append(l)
log(f'{len(kerbs)} kerb lines')

# ================================================================ stairs (City of Cambridge) — low slabs
stairs = []      # (rings, lo, hi, dir) — climb direction and heights measured from LiDAR ground returns
nmeas = 0
for f in cgis('BASEMAP_Stairs'):
    for rings in gj_polys(f['geometry']):
        if not (in_box(*rings[0][0]) and abs(area(rings[0])) > 0.6):
            continue
        r = rings[0]
        j0, i0, m = raster_mask([r], pad=0)
        lo = hi = None; dr = 0.0
        if m.size:
            sl = (slice(j0, j0 + m.shape[0]), slice(i0, i0 + m.shape[1]))
            g_ = np.where(np.isfinite(gmin[sl]), gmin[sl], top[sl])
            jj, ii = np.nonzero(m & np.isfinite(g_))
            if len(jj) >= 4:
                X = GX0 + i0 + ii + 0.5; Z = GZ0 + j0 + jj + 0.5; V = g_[jj, ii]
                A_ = np.c_[X, Z, np.ones_like(X)]
                (a_, b_, c_), *_ = np.linalg.lstsq(A_, V, rcond=None)
                hv = [a_ * x + b_ * z + c_ for x, z in r]
                if 0.25 < max(hv) - min(hv) < 6 and math.hypot(a_, b_) < 1.2:
                    lo, hi, dr = min(hv) - DATUM, max(hv) - DATUM, math.atan2(a_, b_)
                    nmeas += 1
        if lo is None:      # too small/flat to measure: a landing one riser high
            gz = [dtm_at(x, z) - DATUM for x, z in r]
            lo, hi, dr = min(gz), min(gz) + 0.17, 0.0
        stairs.append((rings[:1], lo, hi, dr))
log(f'{len(stairs)} stairs ({nmeas} with a measured climb)')

# ================================================================ fences, walls, hedges
# kinds: 0 iron/metal fence, 1 brick/masonry wall, 2 Harvard Yard fence (brick piers + iron), 3 hedge,
#        4 retaining wall, 5 guardrail, 6 stone wall
fences = []
cam_fence_grid = Grid(10)
for name in ('BASEMAP_Fences', 'BASEMAP_Walls'):
    for f in cgis(name):
        ty = f['properties'].get('TYPE')
        k = {'FENCE': 0, 'HEDGE': 3, 'GUARDRAIL': 5, 'RETWALL': 4, 'WALL': 1, 'STONEWALL': 6}.get(ty)
        if k is None:
            continue
        for l in gj_lines(f['geometry']):
            for l in clip_line(l, CLIP, 5):
                l = simplify(l, 0.08)
                h = {0: 1.5, 3: 1.6, 5: 0.8, 4: 0.7, 1: 1.6, 6: 1.0}[k]
                fences.append((k, h, l))
                for x, z in l:
                    cam_fence_grid.add(x, z, x, z, 1)
yard = next((polygon_of(e)[0] for e in osm if e.get('tags', {}).get('name') == 'Old Yard'), None)
gate_nodes = [proj(e['lat'], e['lon']) for e in osm if e['type'] == 'node' and e.get('tags', {}).get('barrier') == 'gate']


def seg_inter(a, b, c, d):
    d1x, d1z = b[0] - a[0], b[1] - a[1]
    d2x, d2z = d[0] - c[0], d[1] - c[1]
    den = d1x * d2z - d1z * d2x
    if abs(den) < 1e-9:
        return None
    s = ((c[0] - a[0]) * d2z - (c[1] - a[1]) * d2x) / den
    u = ((c[0] - a[0]) * d1z - (c[1] - a[1]) * d1x) / den
    return (a[0] + s * d1x, a[1] + s * d1z) if 0 <= s <= 1 and 0 <= u <= 1 else None


def cut_line(g, gaps, step=0.4):
    pieces = [[g[0]]]
    for i in range(1, len(g)):
        a, b = g[i - 1], g[i]
        n = max(1, int(math.hypot(b[0] - a[0], b[1] - a[1]) / step))
        for k in range(1, n + 1):
            p = (a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)
            if any(math.hypot(p[0] - x, p[1] - z) < r for x, z, r in gaps):
                if pieces[-1]:
                    pieces.append([])
            else:
                pieces[-1].append(p)
    return [simplify(p, 0.05) for p in pieces if len(p) >= 2 and sum(math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) for i in range(1, len(p))) > 0.6]


osm_f = 0
for e in osm:
    t = e.get('tags', {})
    if e['type'] != 'way' or t.get('barrier') not in ('fence', 'wall'):
        continue
    g = geom(e)
    if len(g) < 2 or not any(in_box(x, z) for x, z in g):
        continue
    near_yard = yard is not None and any(pip(x, z, yard[0]) or min(seg_dist(x, z, *yard[0][i - 1], *yard[0][i])[0] for i in range(len(yard[0]))) < 25 for x, z in (g[0], g[len(g) // 2], g[-1]))
    # skip OSM fences the city survey already has (except the Yard fence, which gets its own style)
    if not near_yard and sum(1 for x, z in g if cam_fence_grid.near(x, z)) >= len(g) * 0.5:
        continue
    k = 2 if near_yard else (1 if t.get('barrier') == 'wall' else 0)
    gaps = []
    for i in range(1, len(g)):
        a, bb = g[i - 1], g[i]
        for (c2, d2, hw) in seg_grid.near((a[0] + bb[0]) / 2, (a[1] + bb[1]) / 2) + seg_grid.near(*a) + seg_grid.near(*bb):
            p = seg_inter(a, bb, c2, d2)
            if p:
                gaps.append((p[0], p[1], max(1.5, hw + 0.5)))
    for x, z in gate_nodes:
        if any(seg_dist(x, z, *g[i - 1], *g[i])[0] < 0.6 for i in range(1, len(g))):
            gaps.append((x, z, 2.0))
    h = num(t.get('height')) or (2.2 if k == 2 else (1.6 if k == 1 else 1.4))
    for piece in cut_line(g, gaps):
        fences.append((k, h, piece))
        osm_f += 1
YARD_POLYS = [p_ for e in osm if e.get('tags', {}).get('name') in ('Old Yard', 'Tercentenary Theatre') for p_ in polygon_of(e)]


def inside_yard(line):
    """True for a fence lying inside the Yard (not on its perimeter)."""
    pts = [line[len(line) // 2]] + [((line[k - 1][0] + line[k][0]) / 2, (line[k - 1][1] + line[k][1]) / 2) for k in range(1, len(line))]
    for poly in YARD_POLYS:
        r = poly[0]
        def deep(x, z):
            return pip(x, z, r) and min(seg_dist(x, z, *r[k - 1], *r[k])[0] for k in range(len(r))) > 4.0
        if sum(deep(x, z) for x, z in pts) >= max(1, len(pts) * 0.5):
            return True
    return False


before = len(fences)
fences = [f_ for f_ in fences if not inside_yard(f_[2])]
log(f'{len(fences)} fence/wall/hedge lines ({osm_f} from OSM; {before - len(fences)} removed inside the Yard)')

# ================================================================ trees: LiDAR crowns + species from the city inventory
GENUS = {  # genus -> class: 0 generic broadleaf, 1 conifer, 2 maple, 3 oak, 4 linden, 5 honeylocust, 6 ginkgo,
           # 7 elm, 8 flowering (cherry/pear/crab/serviceberry/redbud/dogwood/magnolia), 9 plane/sycamore, 10 birch
    'Acer': 2, 'Quercus': 3, 'Tilia': 4, 'Gleditsia': 5, 'Ginkgo': 6, 'Ulmus': 7, 'Zelkova': 7, 'Prunus': 8, 'Pyrus': 8,
    'Malus': 8, 'Amelanchier': 8, 'Cercis': 8, 'Cornus': 8, 'Magnolia': 8, 'Syringa': 8, 'Planatus': 9, 'Platanus': 9,
    'Betula': 10, 'Pinus': 1, 'Picea': 1, 'Abies': 1, 'Tsuga': 1, 'Juniperus': 1, 'Thuja': 1, 'Taxus': 1, 'Pseudotsuga': 1,
    'Metasequoia': 1, 'Cedrus': 1, 'Chamaecyparis': 1,
}
city_trees = []
ct_grid = Grid(10)
for f in cgis('ENVIRONMENTAL_StreetTrees'):
    p = f['properties']
    g = f.get('geometry')
    if not g or g['type'] != 'Point' or p.get('SiteType') not in ('Tree', None):
        continue
    x, z = proj(g['coordinates'][1], g['coordinates'][0])
    if not in_box(x, z):
        continue
    rec = dict(x=x, z=z, g=GENUS.get(p.get('Genus'), 0), dbh=p.get('diameter') or 6, used=False)
    city_trees.append(rec)
    ct_grid.add(x, z, x, z, rec)
log(f'{len(city_trees)} city inventory trees in box')

# building / water mask so roofs and the river never become trees
bmask = np.zeros((GNZ, GNX), bool)
for b in buildings:
    j0, i0, m = raster_mask(b['rings'], pad=1)
    if m.size:
        bmask[j0:j0 + m.shape[0], i0:i0 + m.shape[1]] |= m
bmask = ndimage.binary_dilation(bmask, iterations=1)
for rings in water_polys:
    j0, i0, m = raster_mask(rings)
    if m.size:
        bmask[j0:j0 + m.shape[0], i0:i0 + m.shape[1]] |= m
veg_h = np.where(np.isfinite(mr), mr - dtm, 0.0)
veg = (veg_h > 2.5) & (mrn >= 1) & ~bmask
veg = ndimage.binary_closing(veg, iterations=1) & ~bmask
veg = ndimage.binary_opening(veg, iterations=1)
chm = ndimage.gaussian_filter(np.where(veg, veg_h, 0).astype(np.float32), 1.0)
chm[~veg] = 0
# variable-window local maxima: big trees need a wider window or they split into several
peaks = np.zeros_like(veg)
for rad, lo, hi in ((2, 2.5, 9), (3, 9, 15), (4, 15, 60)):
    fp = np.hypot(*np.mgrid[-rad:rad + 1, -rad:rad + 1]) <= rad
    mx = ndimage.maximum_filter(chm, footprint=fp)
    peaks |= (chm == mx) & (chm >= lo) & (chm < hi) & veg
lab, npk = ndimage.label(peaks)
pts = ndimage.center_of_mass(peaks, lab, range(1, npk + 1))
# crown extent: each canopy cell goes to its nearest peak (within 9 m)
dist, (pj, pi_) = ndimage.distance_transform_edt(~peaks, return_indices=True)
owner = lab[pj, pi_]
owner[~veg | (dist > 9)] = 0
crown_area = np.bincount(owner.ravel(), minlength=npk + 1)
trees = []
for k, (j, i) in enumerate(pts, start=1):
    j, i = int(round(j)), int(round(i))
    x, z = GX0 + i + 0.5, GZ0 + j + 0.5
    if not in_box(x, z):
        continue
    h = float(veg_h[max(j - 1, 0):j + 2, max(i - 1, 0):i + 2].max())
    r = math.sqrt(max(crown_area[k], 3) / math.pi)
    g = 0
    best = None
    for ct in ct_grid.near(x, z) + ct_grid.near(x + 5, z) + ct_grid.near(x - 5, z) + ct_grid.near(x, z + 5) + ct_grid.near(x, z - 5):
        d = math.hypot(ct['x'] - x, ct['z'] - z)
        if d < 4.5 and (best is None or d < best[0]):
            best = (d, ct)
    if best:
        g = best[1]['g']
        best[1]['used'] = True
    else:
        # untagged: tall narrow crowns are usually conifers
        g = 1 if r < 0.22 * h and h > 8 else 0
    trees.append((x, z, min(h, 40), min(max(r, 1.2), 12), g))
lidar_trees = len(trees)
# young trees planted after the flight (too small for LiDAR) come straight from the inventory
for ct in city_trees:
    j, i = cell(ct['x'], ct['z'])
    covered = 0 <= j < GNZ and 0 <= i < GNX and veg[max(j - 2, 0):j + 3, max(i - 2, 0):i + 3].any()
    if not ct['used'] and not covered:
        dbh = ct['dbh']
        trees.append((ct['x'], ct['z'], min(max(3 + 0.55 * dbh, 3), 18), min(max(0.8 + 0.16 * dbh, 1), 6), ct['g']))
log(f'{len(trees)} trees ({lidar_trees} LiDAR crowns, {len(trees) - lidar_trees} young city trees)')

# ================================================================ lights & benches
lights = []
for name in ('INFRA_StreetLights', 'INFRA_StreetLightsNotCityOwned', 'INFRA_ParkLights'):
    for f in cgis(name):
        g = f.get('geometry')
        if not g or g['type'] != 'Point':
            continue
        x, z = proj(g['coordinates'][1], g['coordinates'][0])
        if in_box(x, z):
            d = (f['properties'].get('Description') or '')
            lights.append((x, z, 0 if d in ('Cobrahead', 'Shoebox', 'Selux') else 1))
benches = []
for f in cgis('INFRA_ParkBenches'):
    for l in gj_lines(f['geometry']):
        if in_box(*l[0]):
            benches.append(simplify(l, 0.05))
log(f'{len(lights)} lights, {len(benches)} benches')

# ================================================================ landmarks
lm = []


def bld(name):
    return by_name.get(name)


def face_toward(rings, tx, tz):
    cx, cz, ux, uz, hl, hw = obb(rings[0])
    best = None
    for sx, sz, half, extent in ((ux, uz, hw, hl), (-ux, -uz, hw, hl), (-uz, ux, hl, hw), (uz, -ux, hl, hw)):
        mx, mz = cx + sx * extent, cz + sz * extent
        d = (tx - cx) * sx + (tz - cz) * sz
        if best is None or d > best[0]:
            best = (d, (mx, mz), (sx, sz), half)
    return best[1], best[2], best[3]


def peak_near(x, z, rad, rings=None):
    """tallest LiDAR return (above ground) within rad of (x,z), optionally inside a footprint."""
    j0, i0 = int(z - GZ0 - rad), int(x - GX0 - rad)
    sub = chm_top[max(j0, 0):j0 + 2 * rad + 1, max(i0, 0):i0 + 2 * rad + 1].copy()
    jj, ii = np.mgrid[0:sub.shape[0], 0:sub.shape[1]]
    xs, zs = GX0 + max(i0, 0) + ii + 0.5, GZ0 + max(j0, 0) + jj + 0.5
    m = np.hypot(xs - x, zs - z) <= rad
    if rings is not None:
        m &= np.vectorize(lambda a, b: pip(a, b, rings[0]))(xs, zs)
    sub[~m] = -1
    k = np.unravel_index(np.argmax(sub), sub.shape)
    return float(xs[k]), float(zs[k]), float(sub[k])


mc, wid = bld('Memorial Church'), bld('Widener Library')
if mc and wid:
    (mx, mz), (nx, nz), half = face_toward(mc['rings'], *wid['c'])
    lm.append(['portico', mx + nx * 2.2, mz + nz * 2.2, math.atan2(nx, nz), min(half, 9), mc['wall']])
    (mx, mz), (nx, nz), half = face_toward(wid['rings'], *mc['c'])
    # measure the portico and the front steps from the LiDAR instead of guessing: sample along the outward normal
    ux, uz = -nz, nx
    halfc = min(half * 0.62, 30)

    def prof(arr, d):
        v = []
        for a_ in (-halfc * 0.6, -halfc * 0.3, 0, halfc * 0.3, halfc * 0.6):
            j, i = cell(mx + ux * a_ + nx * d, mz + uz * a_ + nz * d)
            q = arr[j, i]
            if np.isfinite(q):
                v.append(float(q))
        return float(np.median(v)) if v else None
    ds = [k * 0.5 for k in range(-12, 31)]
    tops = [prof(top, d) for d in ds]
    gnds = [prof(gmin, d) for d in ds]
    # facade: last sample (going outward) still at roof height; column zone: the portico roof beyond it
    face_d = max((d for d, t in zip(ds, tops) if t is not None and t - DATUM > wid['wall'] - 3 and d < 4), default=0.0)
    col = [(d, t) for d, t in zip(ds, tops) if t is not None and face_d < d < face_d + 4 and 8 < t - DATUM < wid['wall'] - 2]
    col_d = sum(d for d, _ in col) / len(col) if col else face_d + 1.5
    col_top = float(np.median([t for _, t in col])) - DATUM if col else wid['wall'] * 0.75
    steps = [(d, round(g - DATUM, 2)) for d, g in zip(ds, gnds) if g is not None and d > col_d - 0.5]
    lm.append(['colonnade', round(mx, 2), round(mz, 2), round(math.atan2(nx, nz), 4), round(halfc, 2), round(wid['wall'], 2),
               round(col_d, 2), round(col_top, 2), [v for st in steps for v in st]])
    log(f'Widener portico: facade d={face_d}, columns d={col_d:.1f} top {col_top:.1f} m, steps {steps[0][1]:.1f} -> {steps[-1][1]:.1f} m over {steps[-1][0] - steps[0][0]:.1f} m')
mh = bld('Memorial Hall Tower')
if mh:
    x, z, h = peak_near(*mh['c'], 10)
    lm.append(['spire', mh['c'][0], mh['c'][1], max(h, 55)])
for e in osm:
    t = e.get('tags', {})
    if e['type'] != 'node':
        continue
    if t.get('name') == 'John Harvard Statue':
        x, z = proj(e['lat'], e['lon'])
        uh = bld('University Hall')
        lm.append(['statue', x, z, math.atan2(x - uh['c'][0], z - uh['c'][1]) if uh else 0.0])
    elif t.get('man_made') == 'flagpole':
        x, z = proj(e['lat'], e['lon'])
        if in_box(x, z):
            _, _, ph = peak_near(x, z, 2)
            lm.append(['flag', x, z, num(t.get('height')) or (ph if 5 < ph < 30 else 12)])
# Towers, steeples and cupolas: none of these are modelled in OSM, but the LiDAR building class shows them as small
# patches standing well above their own roof. Every one found becomes a tower landmark at its measured spot and height.
STYLE = {'Lowell House': 'blue', 'Dunster House': 'red', 'Eliot House': 'green', 'Adams House': 'gold',
         'Kirkland House': 'white', 'Winthrop House': 'white', 'Leverett House': 'white', 'Quincy House': 'white',
         'Harvard Hall': 'white', 'Memorial Church': 'steeple', 'Memorial Hall Tower': 'skip', 'Memorial Hall': 'skip',
         'Annenberg Hall': 'skip'}
style_b = [b for b in buildings if b['name'] in STYLE]


def style_near(x, z, rad=12):
    best = None
    for b in style_b:
        r = b['rings'][0]
        d = 0 if pip(x, z, r) else min(seg_dist(x, z, *r[i - 1], *r[i])[0] for i in range(len(r)))
        if d < rad and (best is None or d < best[0]):
            best = (d, b)
    return (STYLE[best[1]['name']], best[1]) if best else (None, None)


roof_lvl = np.full((GNZ, GNX), np.inf, np.float32)
owner_b = np.full((GNZ, GNX), -1, np.int32)
for bi, b in enumerate(buildings):
    if b['part']:
        continue
    j0, i0, m = raster_mask(b['rings'])
    if not m.size:
        continue
    sl = (slice(j0, j0 + m.shape[0]), slice(i0, i0 + m.shape[1]))
    lvl = b['wall'] + max(b['rise'], 0)
    sub = roof_lvl[sl]
    upd = m & (lvl < sub)
    sub[upd] = lvl
    owner_b[sl][upd] = bi
for bi, b in enumerate(buildings):
    for zr, zh in b.get('zones', []):
        j0, i0, m = raster_mask(zr)
        if m.size:
            sl = (slice(j0, j0 + m.shape[0]), slice(i0, i0 + m.shape[1]))
            roof_lvl[sl][m] = np.maximum(roof_lvl[sl][m], zh)
            owner_b[sl][m] = bi
# towers often stand a metre or two outside the mapped outline: let each footprint claim cells up to 4 m away
_, (oj, oi) = ndimage.distance_transform_edt(owner_b < 0, return_indices=True)
d_out = ndimage.distance_transform_edt(owner_b < 0)
near = (owner_b < 0) & (d_out <= 4)
owner_b[near] = owner_b[oj[near], oi[near]]
roof_lvl[near] = roof_lvl[oj[near], oi[near]]
excess = bchm - roof_lvl
cand = (excess > 4.5) & (bchm > 16) & np.isfinite(roof_lvl)
lab_t, nt = ndimage.label(cand)
towers = 0
for k, sl in enumerate(ndimage.find_objects(lab_t), start=1):
    m = lab_t[sl] == k
    n = int(m.sum())
    if n < 3 or n > 260:
        continue
    jj, ii = np.nonzero(m)
    hv = bchm[sl][m]
    hmax = float(hv.max())
    jc, ic = sl[0].start + jj.mean(), sl[1].start + ii.mean()
    x, z = GX0 + ic + 0.5, GZ0 + jc + 0.5
    bi = int(np.bincount(owner_b[sl][m][owner_b[sl][m] >= 0]).argmax()) if (owner_b[sl][m] >= 0).any() else -1
    if bi < 0:
        continue
    b = buildings[bi]
    base = b['wall'] + max(b['rise'], 0)
    style, sb = style_near(x, z)
    if sb is not None:
        b = sb
        base = b['wall'] + max(b['rise'], 0)
    if style == 'skip':
        continue
    pointed = hmax - float(np.median(hv)) > 2.5
    half = max(1.2, min(math.sqrt(n) / 2, 7))
    churchy = b['kind'] in ('church', 'chapel') or any(w in (b['name'] or '') for w in ('Church', 'Chapel', 'Parish'))
    if style not in (None, 'steeple') and (half < 2.0 or hmax - base < 6):
        style = None                  # small stuff on a house roof: chimneys, not the tower
    if style is None and half < 2.2 and hmax - base < 9:
        style = 'chimney'
    if style is None and any(w in (b['name'] or '') for w in ('Steam', 'Plant', 'Power')):
        style = 'stack'
    if style is None and base > 35:
        style = 'block'
    if style is None:
        if churchy:
            style = 'spire'
        elif n < 14:
            style = 'stack'      # masts, chimneys, smokestacks: thin cylinders of the measured radius
        else:
            style = 'brick' if pointed else 'block'
    if style == 'block' and hmax - base < 7:
        continue        # rooftop plant rooms: not worth a landmark
    lm.append(['tower', round(x, 1), round(z, 1), style, round(hmax, 1), round(base, 1), round(half, 1), names.index(b['name']) if b['name'] in names else -1, b.get('wall_c') or BRICK[0]])
    towers += 1
log(f'{towers} towers / steeples / cupolas found in LiDAR')

# ================================================================ labels, places
labels = []
for n, b in by_name.items():
    labels.append([n, round(b['c'][0], 1), round(b['c'][1], 1), round(b['wall'] + max(b['rise'], 0), 1)])
for e in osm:
    t = e.get('tags', {})
    if e['type'] == 'node' and t.get('name') and (t.get('tourism') in ('artwork', 'museum', 'attraction') or t.get('historic') or t.get('place') == 'square'):
        x, z = proj(e['lat'], e['lon'])
        if in_box(x, z):
            labels.append([t['name'], round(x, 1), round(z, 1), 0])


def walk_spot(x, z, maxd=80):
    best = None
    for a, b, hw in foot_segs + road_segs:
        if abs(a[0] - x) > maxd or abs(a[1] - z) > maxd:
            continue
        d, qx, qz = seg_dist(x, z, *a, *b)
        if (best is None or d < best[0]) and clear_of(qx, qz, -100, 1.0):
            best = (d, qx, qz)
    return (best[1], best[2]) if best else (x, z)


PLACES = [('John Harvard Statue', 'statue'), ('Widener Library', 'b'), ('Memorial Church', 'b'), ('Memorial Hall', 'b'),
          ('Harvard Science Center', 'b'), ('Smith Campus Center', 'b'), ('Harvard Square', 'node'),
          ('Harvard Art Museums', 'b'), ('Lowell House', 'b'), ('Eliot House', 'b'), ('Dunster House', 'b'),
          ('Weeks Footbridge', 'bridge'), ('Harvard Stadium', 'b'), ('Langdell Hall', 'b'),
          ('Baker Library | Bloomberg Center', 'b'), ('Radcliffe Quadrangle', 'area'),
          ('Science and Engineering Complex', 'b'), ('Lamont Library', 'b')]
places = []
for name, how in PLACES:
    pt = None
    if how == 'b' and bld(name):
        pt = centroid(bld(name)['rings'][0])
    elif how == 'statue':
        s = next((l for l in lm if l[0] == 'statue'), None)
        if s:
            pt = (s[1], s[2])
    elif how == 'node':
        pt = next((proj(e['lat'], e['lon']) for e in osm if e['type'] == 'node' and e.get('tags', {}).get('name') == name), None)
    elif how == 'bridge':
        bb = next((b for b in bridges if b.get('name', -1) >= 0 and names[b['name']] == name), None)
        if bb:
            pt = bb['pts'][len(bb['pts']) // 2]
    elif how == 'area':
        a = next((a for a in named_areas if a[0] == name), None)
        if a:
            pt = centroid(a[1][0])
    if not pt:
        for e in osm:
            if e.get('tags', {}).get('name') == name:
                if e['type'] == 'node':
                    pt = proj(e['lat'], e['lon'])
                elif e['type'] == 'way' and e.get('geometry'):
                    pt = centroid(geom(e))
                elif e.get('bounds'):
                    bb = e['bounds']
                    pt = proj((bb['minlat'] + bb['maxlat']) / 2, (bb['minlon'] + bb['maxlon']) / 2)
                if pt:
                    how = 'bridge' if how == 'bridge' else how
                    break
    if not pt:
        log('  no place for', name)
        continue
    if how == 'statue':
        s = next(l for l in lm if l[0] == 'statue')
        sx, sz = pt[0] + 9 * math.sin(s[3]), pt[1] + 9 * math.cos(s[3])
    elif how == 'bridge':
        sx, sz = pt
    else:
        sx, sz = walk_spot(*pt)
    label = {'Baker Library | Bloomberg Center': 'Harvard Business School', 'Harvard Science Center': 'Science Center',
             'Radcliffe Quadrangle': 'Radcliffe Quad', 'Science and Engineering Complex': 'SEC (Allston)'}.get(name, name)
    places.append([label, round(sx, 1), round(sz, 1), round(pt[0], 1), round(pt[1], 1)])

# ================================================================ terrain grid for the client (4 m)
TD = 2.0
tx0, tz0 = math.floor(X0 / TD) * TD - TD, math.floor(Z0 / TD) * TD - TD
tnx, tnz = int(math.ceil((X1 - tx0) / TD)) + 2, int(math.ceil((Z1 - tz0) / TD)) + 2
xs = tx0 + np.arange(tnx) * TD
zs = tz0 + np.arange(tnz) * TD
ii = np.clip(np.floor(xs - GX0).astype(int), 0, GNX - 1)
jj = np.clip(np.floor(zs - GZ0).astype(int), 0, GNZ - 1)
dtm_s = ndimage.gaussian_filter(dtm, 0.6)
ter = dtm_s[np.ix_(jj, ii)] - DATUM
# ground colour from the leaf-off photo on the 8 m base-mesh grid, with roofs masked out (filled from nearby ground)
if ORTHO is not None:
    bm = np.zeros((GNZ, GNX), bool)
    for b in buildings:
        j0, i0, m = raster_mask(b['rings'], pad=1)
        if m.size:
            bm[j0:j0 + m.shape[0], i0:i0 + m.shape[1]] |= ndimage.binary_dilation(m, iterations=2)
    _, (fj, fi) = ndimage.distance_transform_edt(bm, return_indices=True)
    og = ORTHO[fj, fi].astype(np.float32)
    og = np.stack([ndimage.uniform_filter(og[..., k], 7) for k in range(3)], -1)
    ii8 = np.clip(np.floor(xs[::2] - GX0).astype(int), 0, GNX - 1)
    jj8 = np.clip(np.floor(zs[::2] - GZ0).astype(int), 0, GNZ - 1)
    GCOL = (og[np.ix_(jj8, ii8)] / 16).round().clip(0, 15).astype(np.uint8)   # 4 bits per channel
    log(f'ground colour grid {GCOL.shape}')
# the river: flatten to the water surface so the bank reads clearly
wm = np.zeros((GNZ, GNX), bool)
for rings in water_polys:
    j0, i0, m = raster_mask(rings)
    if m.size:
        wm[j0:j0 + m.shape[0], i0:i0 + m.shape[1]] |= m
wsub = wm[np.ix_(jj, ii)]
ter[wsub] = np.minimum(ter[wsub], WATER_Z - DATUM)
ter_dm = np.round(ter * 10).astype(np.int32)
log(f'terrain {tnx}x{tnz} @ {TD} m, range {ter.min():.1f} .. {ter.max():.1f} m')

# ================================================================ City of Cambridge 3D buildings (CyberCity 3D, ~10 cm)
# Photogrammetric building meshes from the city's "3D Active" scene layer (tools/fetch_city3d.py + tools/city3d.py).
# Where a city mesh covers a footprint it replaces our extruded walls and roof; the footprint stays for collision,
# the map and styling (wall colour, window style, storeys). Allston is in Boston, so it keeps the generic buildings.
CM_FEAT, CM_V, CM_I, CM_COVER = [], [], [], np.zeros(len(B_OUT), np.uint8)
CMQ = 0.05                                   # vertex quantum (m)
if os.path.exists(os.path.join(C, 'city3d.npz')):
    cz_ = np.load(os.path.join(C, 'city3d.npz'))
    TRI, FEAT = cz_['tri'].astype(np.float64), cz_['feat']
    e1, e2 = TRI[:, 1] - TRI[:, 0], TRI[:, 2] - TRI[:, 0]
    NRM = np.cross(e1, e2); NL = np.linalg.norm(NRM, axis=1); keep = NL > 1e-6
    TRI, FEAT, NRM, NL = TRI[keep], FEAT[keep], NRM[keep], NL[keep]
    NY = NRM[:, 1] / NL
    cen = TRI.mean(1)
    # vertical alignment: roofs against LiDAR building returns (EGM96 -> NAVD88 and any survey offset)
    rj = np.floor(cen[:, 2] - GZ0).astype(int); ri = np.floor(cen[:, 0] - GX0).astype(int)
    ok = (rj >= 0) & (rj < GNZ) & (ri >= 0) & (ri < GNX) & (np.abs(NY) > 0.9)
    lid = np.full(len(TRI), np.nan); lid[ok] = bldz[rj[ok], ri[ok]]
    dz_ = lid - cen[:, 1]; dz_ = dz_[np.isfinite(dz_) & (np.abs(dz_) < 6)]
    CM_OFF = float(np.median(dz_))
    log(f'city 3D: {len(TRI)} triangles; vertical offset to LiDAR {CM_OFF:+.2f} m (MAD {np.median(np.abs(dz_ - CM_OFF)):.2f} m)')
    # label raster of our footprints, to match each city feature to a building
    lab = np.zeros((GNZ, GNX), np.int32)
    img = Image.new('I', (GNX, GNZ), 0); dr = ImageDraw.Draw(img)
    for bi_, b in enumerate(B_OUT):
        dr.polygon([(x - GX0, z - GZ0) for x, z in b['rings'][0]], fill=bi_ + 1)
        for h_ in b['rings'][1:]:
            dr.polygon([(x - GX0, z - GZ0) for x, z in h_], fill=0)
    lab = np.array(img, np.int32)
    cover = np.zeros((GNZ, GNX), bool)
    order = np.argsort(FEAT, kind='stable'); TRI, FEAT, NY, cen = TRI[order], FEAT[order], NY[order], cen[order]
    bounds = np.flatnonzero(np.diff(FEAT)) + 1
    groups = np.split(np.arange(len(FEAT)), bounds)
    nfeat = 0
    for gi in groups:
        T = TRI[gi]; ny = NY[gi]; c_ = cen[gi]
        fx_, fz_ = c_[:, 0].mean(), c_[:, 2].mean()
        if not in_box(fx_, fz_):
            continue
        T = T[ny > -0.5]; ny_ = ny[ny > -0.5]; c_ = c_[ny > -0.5]         # drop the underside
        if len(T) < 4:
            continue
        T = T.copy(); T[:, :, 1] += CM_OFF - DATUM
        # which footprint: majority label under the roof triangles
        up = ny_ > 0.3
        cj = np.clip(np.floor(c_[up, 2] - GZ0).astype(int), 0, GNZ - 1); ci = np.clip(np.floor(c_[up, 0] - GX0).astype(int), 0, GNX - 1)
        labs = lab[cj, ci]; labs = labs[labs > 0]
        bi_ = int(np.bincount(labs).argmax()) - 1 if len(labs) else -1
        # sink the base into the ground so sloping sites have no gap
        ymin = T[:, :, 1].min()
        base = T[:, :, 1] < ymin + 0.25
        if base.any():
            bx_, bz_ = T[:, :, 0][base], T[:, :, 2][base]
            T[:, :, 1][base] = [min(ymin, dtm_at(x, z) - DATUM) - 0.4 for x, z in zip(bx_, bz_)]
        # roof coverage raster
        for t_ in T[ny_ > 0.3]:
            xs, zs = t_[:, 0] - GX0, t_[:, 2] - GZ0
            from skimage.draw import polygon as skpoly
            rr, cc = skpoly(zs, xs, (GNZ, GNX)); cover[rr, cc] = True
        # weld and quantise
        q = np.round(T.reshape(-1, 3) / CMQ).astype(np.int64)
        uq, inv = np.unique(q, axis=0, return_inverse=True)
        inv = inv.reshape(-1, 3)
        inv = inv[(inv[:, 0] != inv[:, 1]) & (inv[:, 1] != inv[:, 2]) & (inv[:, 0] != inv[:, 2])]
        if len(uq) > 65535 or not len(inv):
            continue
        assert np.abs(uq).max() < 32767, 'city mesh vertex out of int16 range'
        CM_FEAT.append((bi_, len(uq), len(inv)))
        CM_V.append(uq.astype(np.int32)); CM_I.append(inv.astype(np.uint16))
        nfeat += 1
    for bi_, b in enumerate(B_OUT):
        m_ = lab == bi_ + 1
        a_ = m_.sum()
        if a_ and cover[m_].mean() > 0.55:
            CM_COVER[bi_] = 1
    log(f'city 3D: {nfeat} building meshes, {sum(f[2] for f in CM_FEAT)} triangles, {sum(f[1] for f in CM_FEAT)} vertices; '
        f'{int(CM_COVER.sum())} of {len(B_OUT)} footprints replaced')

# ================================================================ sky view factor (ambient occlusion from the LiDAR surface)
# For every 2 m cell: how much of the sky a point 0.5 m above the ground sees, given the buildings around it
# (16 directions, horizon out to ~100 m). The renderer darkens ambient light with it: streets, courtyards, wall bases.
AO_D = 2
_dsm = np.where(np.isfinite(bldz), np.maximum(bldz, dtm), dtm)
_dsm = ndimage.maximum_filter(_dsm, 2)[::AO_D, ::AO_D]
_g0 = dtm[::AO_D, ::AO_D] + 0.5
_acc = np.zeros_like(_g0)
for k in range(16):
    th = 2 * math.pi * k / 16
    best = np.zeros_like(_g0)
    for r in (1, 2, 3, 4, 6, 8, 11, 15, 20, 27, 36, 48):
        ox, oz = int(round(math.cos(th) * r)), int(round(math.sin(th) * r))
        sh_ = np.roll(np.roll(_dsm, -oz, 0), -ox, 1)
        best = np.maximum(best, (sh_ - _g0) / (math.hypot(ox, oz) * AO_D))
    _acc += np.cos(np.arctan(best)) ** 2
SVF = (np.clip(np.round(_acc / 16 * 63), 0, 63) * 4).astype(np.uint8)    # 64 levels pack far better
log(f'sky view factor {SVF.shape[1]}x{SVF.shape[0]} @ {AO_D} m, median {np.median(SVF) / 255:.2f}')

# ================================================================ pack
arrays = []   # (name, np array)


def dmv(v):
    return int(round(v * 10))


def put(name, arr):
    assert name not in {n for n, _ in arrays}, f'duplicate array {name}'
    arrays.append((name, np.ascontiguousarray(arr)))


def enc_rings(rings_list):
    """list of rings -> (counts u16, deltas i16)"""
    cnt, xy = [], []
    for r in rings_list:
        cnt.append(len(r))
        px = pz = 0
        first = True
        for x, z in r:
            ix, iz = dmv(x), dmv(z)
            assert -32000 < ix < 32000 and -32000 < iz < 32000, f'coordinate out of int16 range: {x:.0f},{z:.0f}'
            if first:
                xy += [ix, iz]
                first = False
            else:
                assert -32000 < ix - px < 32000 and -32000 < iz - pz < 32000
                xy += [ix - px, iz - pz]
            px, pz = ix, iz
    return np.array(cnt, np.uint16), np.array(xy, np.int16)


def put_polys(prefix, polys):
    flat_rings, rpp = [], []
    for rings in polys:
        rpp.append(len(rings))
        flat_rings += rings
    c, xy = enc_rings(flat_rings)
    put(prefix + '.n', np.array(rpp, np.uint8))
    put(prefix + '.c', c)
    put(prefix + '.xy', xy)


def put_lines(prefix, lines):
    c, xy = enc_rings(lines)
    put(prefix + '.c', c)
    put(prefix + '.xy', xy)


# terrain: delta along x within rows
# 2-D prediction (left + up - up-left): residuals are tiny on smooth ground
P = np.zeros_like(ter_dm)
P[1:, 1:] = ter_dm[1:, :-1] + ter_dm[:-1, 1:] - ter_dm[:-1, :-1]
P[0, 1:] = ter_dm[0, :-1]
P[1:, 0] = ter_dm[:-1, 0]
td = ter_dm - P
put('ter', td.astype(np.int16))
if ORTHO is not None:
    gc_ = GCOL.astype(np.int16)
    gc_[:, 1:] = GCOL[:, 1:].astype(np.int16) - GCOL[:, :-1].astype(np.int16)   # delta along rows packs better
    put('tc', gc_.astype(np.int8))

put_polys('B', [b['rings'] for b in B_OUT])
u16 = lambda v: min(max(dmv(v), 0), 65535)
put('B.wall', np.array([u16(b['wall']) for b in B_OUT], np.uint16))
put('B.minh', np.array([u16(b['minh']) for b in B_OUT], np.uint16))
put('B.rise', np.array([65535 if b['rise'] < 0 else u16(b['rise']) for b in B_OUT], np.uint16))
put('B.shape', np.array([b['shape'] for b in B_OUT], np.uint8))
assert len(PAL) < 256, len(PAL)
put('B.wc', np.array([b['wc'] for b in B_OUT], np.uint8))
def rgb565(h):
    v = int(h[1:], 16)
    r, g, b_ = (v >> 16) & 255, (v >> 8) & 255, v & 255
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b_ >> 3)


put('B.rc', np.array([rgb565(b['rc']) for b in B_OUT], np.uint16))
put('B.win', np.array([b['win'] for b in B_OUT], np.uint8))
put('B.fh', np.array([min(255, max(20, dmv(b['fh']))) for b in B_OUT], np.uint8))
put('B.name', np.array([b['name'] for b in B_OUT], np.int16))
put('B.fl', np.array([min(b['fl'], 255) for b in B_OUT], np.uint8))
put('B.ridge', np.array([b['ridge'] for b in B_OUT], np.uint8))
# roof TINs: per building a flag; edge heights for every outline vertex; interior points relative to the first vertex
put('B.tin', np.array([1 if b.get('tin') else 0 for b in B_OUT], np.uint8))
put('B.fx', np.array([b['fx'] for b in B_OUT], np.uint8))
put('B.trim', np.array([b['trim'] for b in B_OUT], np.uint8))
put('B.plc', np.array([b['plc'] for b in B_OUT], np.uint8))
put('B.plh', np.array([min(255, dmv(b['plh'])) for b in B_OUT], np.uint8))
put('B.cor', np.array([min(255, int(round(b['cor'] * 100))) for b in B_OUT], np.uint8))   # cm
put('B.dorm', np.array([min(255, b['dorm']) for b in B_OUT], np.uint8))
put('B.gab', np.array([b.get('gab', 0) for b in B_OUT], np.uint8))
put('B.top', np.array([min(65535, max(0, dmv(b['top']))) for b in B_OUT], np.uint16))   # tallest LiDAR point above ground
_svf = SVF.astype(np.int16); _svf[:, 1:] -= SVF[:, :-1].astype(np.int16)
put('ao', _svf.astype(np.int8))    # row-delta coded (wraps mod 256)
if CM_FEAT:
    put('B.cm', CM_COVER)
    put('CM.b', np.array([f[0] for f in CM_FEAT], np.int16))
    put('CM.nv', np.array([f[1] for f in CM_FEAT], np.uint16))
    put('CM.nt', np.array([f[2] for f in CM_FEAT], np.uint16))
    vv = np.concatenate(CM_V)
    dv = vv.copy(); dv[1:] -= vv[:-1]                   # delta-coded positions, CMQ metres
    st_ = np.cumsum([0] + [f[1] for f in CM_FEAT])[:-1]
    dv[st_] = vv[st_]                                    # each feature starts absolute
    assert np.abs(dv).max() < 32767
    put('CM.v', dv.astype(np.int16))
    ii_ = np.concatenate(CM_I).astype(np.int32)
    di = ii_.copy().reshape(-1); di[1:] -= ii_.reshape(-1)[:-1]
    put('CM.i', di.astype(np.int16))                    # delta-coded indices
sh_, xn_, xp_ = [], [], []
for b in B_OUT:
    if not b.get('tin'):
        continue
    ys, extra = b['tin']
    prev = 0
    for y in ys:
        v = dmv(y); sh_.append(v - prev); prev = v
    xn_.append(len(extra))
    # interior points sit on LiDAR cell centres: store whole-metre cell steps in raster order + height deltas
    cells = sorted((int(round(z - GZ0 - 0.5)), int(round(x - GX0 - 0.5)), y) for x, z, y in extra)
    # start from the first outline vertex exactly as the client decodes it (decimetre-rounded)
    pj, pi, py = int(math.floor(dmv(b['rings'][0][0][1]) / 10 - GZ0)), int(math.floor(dmv(b['rings'][0][0][0]) / 10 - GX0)), dmv(ys[0])
    for j, i, y in cells:
        xp_ += [i - pi, j - pj, dmv(y) - py]
        pj, pi, py = j, i, dmv(y)
put('RT.ey', np.array(sh_, np.int16))
put('RT.n', np.array(xn_, np.uint16))
put('RT.p', np.array(xp_, np.int16))

put_polys('A', [r for _, r in areas])
put('A.k', np.array([k for k, _ in areas], np.uint8))

put_lines('R', [r['pts'] for r in roads])
put('R.w', np.array([min(255, dmv(r['w']) // 1) if r['w'] < 25.5 else 255 for r in roads], np.uint8))
put('R.col', np.array([r['c'] for r in roads], np.uint8))
# bridge decks: resample every 4 m and read the deck height from the LiDAR bridge-deck class (17)
def deck_at(x, z):
    j, i = cell(x, z)
    win = (slice(max(j - 2, 0), j + 3), slice(max(i - 2, 0), i + 3))
    d = deck[win]
    if np.isfinite(d).any():
        return float(np.nanmax(np.where(np.isfinite(d), d, np.nan)))
    t = top[win]
    if np.isfinite(t).any():
        return float(np.nanmedian(np.where(np.isfinite(t), t, np.nan)))
    return dtm_at(x, z)


# OSM splits a bridge where the street name changes (JFK St / N. Harvard St on the Anderson Bridge): join the pieces end to end
merged = True
while merged:
    merged = False
    for a_ in bridges:
        for b_ in bridges:
            if a_ is b_ or abs(a_['w'] - b_['w']) > 0.5:
                continue
            pa, pb = a_['pts'], b_['pts']
            close = lambda u, v: math.hypot(u[0] - v[0], u[1] - v[1]) < 0.5
            joined = (pa + pb[1:] if close(pa[-1], pb[0]) else pa + pb[::-1][1:] if close(pa[-1], pb[-1]) else
                      pb + pa[1:] if close(pb[-1], pa[0]) else pb[::-1] + pa[1:] if close(pb[0], pa[0]) else None)
            if joined:
                a_['pts'] = joined
                if a_.get('name', -1) < 0:
                    a_['name'] = b_.get('name', -1)
                bridges.remove(b_)
                merged = True
                break
        if merged:
            break
for r in bridges:
    p = r['pts']
    q = [p[0]]
    for k in range(1, len(p)):
        L = math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1])
        n = max(1, int(math.ceil(L / 4)))
        q += [(p[k - 1][0] + (p[k][0] - p[k - 1][0]) * t / n, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * t / n) for t in range(1, n + 1)]
    ys = [deck_at(x, z) - DATUM for x, z in q]
    ys = [sum(ys[max(0, k - 1):k + 2]) / len(ys[max(0, k - 1):k + 2]) for k in range(len(ys))]
    r['pts'], r['ys'] = q, ys
log('bridge decks (m above statue ground):', [(names[r['name']] if r.get('name', -1) >= 0 else '-', f"{min(r['ys']):.1f}..{max(r['ys']):.1f}") for r in bridges])
put_lines('BR', [r['pts'] for r in bridges])
put('BR.y', np.array([int(round(y * 10)) for r in bridges for y in r['ys']], np.int16))
put('BR.w', np.array([min(255, dmv(r['w'])) for r in bridges], np.uint8))
put('BR.col', np.array([r['c'] for r in bridges], np.uint8))
put('BR.name', np.array([r.get('name', -1) for r in bridges], np.int16))

put_lines('M', [l for _, l in markings])
put('M.k', np.array([k for k, _ in markings], np.uint8))
put_polys('ST', [s_[0] for s_ in stairs])
put('ST.lo', np.array([dmv(s_[1]) for s_ in stairs], np.int16))
put('ST.hi', np.array([dmv(s_[2]) for s_ in stairs], np.int16))
put('ST.dir', np.array([int(round((s_[3] % (2 * math.pi)) / (2 * math.pi) * 256)) % 256 for s_ in stairs], np.uint8))
put_lines('F', [l for _, _, l in fences])
put('F.k', np.array([k for k, _, _ in fences], np.uint8))
put('F.h', np.array([min(255, dmv(h)) for _, h, _ in fences], np.uint8))
put_lines('BN', benches)
put_lines('KB', kerbs)

trees.sort(key=lambda t: (int(t[1] // 64), int(t[0] // 64)))
put('T.x', np.array([dmv(t[0]) for t in trees], np.int16))
put('T.z', np.array([dmv(t[1]) for t in trees], np.int16))
put('T.h', np.array([min(255, int(round(t[2] * 5))) for t in trees], np.uint8))      # 0.2 m
put('T.r', np.array([min(255, int(round(t[3] * 10))) for t in trees], np.uint8))     # 0.1 m
put('T.g', np.array([t[4] for t in trees], np.uint8))
put('L.x', np.array([dmv(l[0]) for l in lights], np.int16))
put('L.z', np.array([dmv(l[1]) for l in lights], np.int16))
put('L.k', np.array([l[2] for l in lights], np.uint8))

named_areas.sort(key=lambda a: a[2])
put_polys('NA', [a[1] for a in named_areas])

header = {
    'v': 2,
    'origin': [LAT0, LON0],
    'datum': round(DATUM, 2),
    'lg': [GX0, GZ0],
    'water': round(WATER_Z - DATUM, 2),
    'cmq': CMQ,
    'ao': {'d': AO_D, 'nx': int(SVF.shape[1]), 'nz': int(SVF.shape[0])},
    'bounds': [round(X0, 1), round(Z0, 1), round(X1, 1), round(Z1, 1)],
    'ter': {'x0': tx0, 'z0': tz0, 'd': TD, 'nx': tnx, 'nz': tnz},
    'pal': PAL,
    'names': names,
    'gk': [k for k, _ in GROUND],
    'gc': [c for _, c in GROUND],
    'afterRoads': AFTER_ROADS,
    'lm': [[v if isinstance(v, (str, list)) else round(v, 2) for v in l] for l in lm],
    'lb': labels,
    'na': [a[0] for a in named_areas],
    'pl': places,
    'credit': 'Map data © OpenStreetMap contributors (ODbL) · City of Cambridge GIS · USGS 3DEP LiDAR',
    'arrays': [],
}
blob = bytearray()
for name, arr in arrays:
    while len(blob) % 4:
        blob.append(0)
    raw = arr.astype(arr.dtype.newbyteorder('<')).tobytes()
    sh = arr.dtype.itemsize > 1
    if sh:   # byte-plane shuffle: all low bytes, then all high bytes — gzip likes that much better
        raw = np.frombuffer(raw, np.uint8).reshape(-1, arr.dtype.itemsize).T.tobytes()
    header['arrays'].append({'name': name, 'type': arr.dtype.str.lstrip('<|'), 'n': int(arr.size), 'off': len(blob), 'sh': 1 if sh else 0})
    blob += raw
hj = json.dumps(header, separators=(',', ':')).encode()
pad = (-(8 + len(hj))) % 4
out = b'HSW2' + struct.pack('<I', len(hj) + pad) + hj + b' ' * pad + bytes(blob)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
gz = gzip.compress(out, 9, mtime=0)
open(OUT, 'wb').write(gz)
log(f'wrote {OUT}: {len(out)/1e6:.2f} MB raw -> {len(gz)/1e3:.0f} KB gzip')
sizes = {}
for (name, arr) in arrays:
    k = name.split('.')[0]
    sizes[k] = sizes.get(k, 0) + len(gzip.compress(arr.tobytes(), 6))
log('per-layer gzip KB:', {k: round(v / 1e3) for k, v in sorted(sizes.items(), key=lambda kv: -kv[1])}, 'header', round(len(gzip.compress(hj)) / 1e3))
