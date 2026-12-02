#!/usr/bin/env python3
"""Builds the tree textures used by src/trees.js into public/tex/trees/.

  leaves.webp    2048x2048 RGBA  4x4 atlas of leaf-cluster cards (colour + alpha)
  leaves_n.webp  1024x1024 RGB   same layout: leaf normal x/y in card space (RG) and baked overlap shading (B)
  bark.webp       512x1024 RGB   tileable bark (u around the trunk, v up it)
  bark_n.webp     256x512  RGB   bark normal x/y (RG) and cavity (B)

Every leaf is a real leaf: the blade texture (veins, gloss, colour) is unwrapped from a photo of an American elm
leaf and re-cut into each species' outline (elm, maple, oak, linden, honey locust leaflets). The bark is a photo of
American elm bark, flattened and made to tile. Sources and licences: public/tex/trees/CREDITS.md.

  python3 tools/tree_textures.py            (needs numpy, scipy, pillow; downloads the two photos into .cache/trees/)
"""
import math, os, subprocess, sys, urllib.parse, zlib
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, '.cache', 'trees')
OUT = os.path.join(ROOT, 'public', 'tex', 'trees')
SOURCES = {   # Commons file name -> thumbnail width to fetch (0 = original)
    'leaf': ('Ulmus americana (5101983801).jpg', 0),
    'bark': ('Bark of Ulmus americana.jpg', 1280),
}


def source(key):
    name, width = SOURCES[key]
    path = os.path.join(CACHE, name.replace(' ', '_'))
    if not os.path.exists(path):
        os.makedirs(CACHE, exist_ok=True)
        url = 'https://commons.wikimedia.org/wiki/Special:FilePath/' + urllib.parse.quote(name.replace(' ', '_'))
        if width:
            url += f'?width={width}'
        subprocess.run(['curl', '-sSLf', '-A', 'tree-texture-builder/1.0', '-o', path, url], check=True)
    return Image.open(path).convert('RGB')


def lin(c):      # sRGB 0..1 -> linear
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


# ------------------------------------------------------------------ the photographed elm leaf, unwrapped
def blade_texture():
    """Returns (2V, U, 3) linear RGB: u along the midrib (base -> tip), v across (-1 .. 1, midrib at the centre)."""
    im = source('leaf')
    k = im.size[0] / 1400
    x0, y0, x1, y1 = 930 * k, 590 * k, 1390 * k, 712 * k
    ang = math.degrees(math.atan2(y1 - y0, x1 - x0))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    c = im.crop((int(cx - 800), int(cy - 500), int(cx + 800), int(cy + 500))).rotate(ang, resample=Image.BICUBIC)
    a = np.asarray(c, np.float32) / 255
    s = 1.6   # outline traced on a 1000 px view of this crop
    up = np.array([(52, 318), (75, 298), (150, 245), (260, 203), (390, 172), (520, 150), (640, 143), (700, 148),
                   (770, 175), (860, 228), (900, 268), (930, 322)], np.float32) * s
    base, tip = np.array([52, 318]) * s, np.array([930, 326]) * s
    U, V = 768, 112
    u = np.linspace(0.03, 0.97, U)
    x = base[0] + u * (tip[0] - base[0])
    ym = base[1] + u * (tip[1] - base[1])
    yu = np.interp(x, up[:, 0], up[:, 1])
    half = (ym - yu) * 0.9
    v = np.linspace(0, 1, V)
    Y = ym[None, :] - v[:, None] * half[None, :]
    X = np.broadcast_to(x[None, :], Y.shape)
    B = np.stack([ndimage.map_coordinates(a[..., ch], [Y, X], order=1) for ch in range(3)], -1)
    B = lin(B)
    # flatten the photo's lighting: keep vein-scale detail, drop the broad gradient
    L = B.mean(-1)
    low = ndimage.gaussian_filter(L, (V / 3, U / 10))
    B *= (low.mean() / np.maximum(low, 1e-3))[..., None] ** 0.85
    B[:5] = B[:5] * 0.25 + B[7:8] * 0.75      # the midrib reads as a bright streak at a distance: tone it down
    return np.concatenate([B[::-1], B], 0)


# ------------------------------------------------------------------ leaf outlines, in units of leaf length
def smooth_profile(x, a, b):
    x = np.clip(x, 0, 1)
    f = x ** a * (1 - x) ** b
    pk = (a / (a + b)) ** a * (b / (a + b)) ** b
    return f / pk


def shape_halfwidth(kind, x):
    if kind == 'elm':     # ovate, serrate, slightly oblique
        w = 0.25 * smooth_profile(x, 0.55, 0.85)
        return w * (1 - 0.07 * np.abs(((x * 17) % 1) - 0.5) * 2)
    if kind == 'linden':  # broad heart, short point
        w = 0.42 * smooth_profile(x + 0.1, 0.3, 0.95) * (x > -0.1)
        return w * (1 - 0.05 * np.abs(((x * 13) % 1) - 0.5) * 2)
    if kind == 'oak':     # red oak: deep pointed lobes
        w = 0.36 * smooth_profile(x, 0.7, 0.6)
        lobes = 0.5 + 0.5 * np.cos(2 * math.pi * (3.3 * x - 0.15))
        return w * (0.32 + 0.68 * lobes ** 0.55)
    if kind == 'leaflet':  # honey locust leaflet: small, oblong
        return 0.22 * smooth_profile(x, 0.45, 0.5)
    if kind == 'needle':
        return 0.035 * smooth_profile(x, 0.15, 0.4)
    if kind == 'petal':
        return 0.42 * smooth_profile(x, 0.5, 0.45)
    raise ValueError(kind)


def maple_radius(theta):
    """Sugar maple: five pointed lobes. theta measured from the leaf axis."""
    r = np.full_like(theta, 0.36)
    for t0, amp, wd in ((0, 0.6, 0.55), (1.2, 0.55, 0.5), (-1.2, 0.55, 0.5), (2.3, 0.33, 0.45), (-2.3, 0.33, 0.45)):
        d = np.angle(np.exp(1j * (theta - t0)))
        r = np.maximum(r, 0.2 + amp * np.clip(1 - np.abs(d) / wd, 0, 1) ** 1.3)
    return r


class Canvas:
    def __init__(self, S):
        self.S = S
        self.C = np.zeros((S, S, 3), np.float32)      # linear colour
        self.A = np.zeros((S, S), np.float32)
        self.N = np.zeros((S, S, 2), np.float32)       # card-space normal x, y (z implied, toward the viewer)
        self.O = np.ones((S, S), np.float32)            # baked overlap shading

    def _bbox(self, cx, cy, r):
        x0, x1 = max(int(cx - r), 0), min(int(cx + r) + 2, self.S)
        y0, y1 = max(int(cy - r), 0), min(int(cy + r) + 2, self.S)
        if x0 >= x1 or y0 >= y1:
            return None
        X, Y = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        return (slice(y0, y1), slice(x0, x1)), X, Y

    def put(self, sl, cov, col, nrm, ao=1.0, shadow=None):
        if shadow is not None:   # contact shadow of this leaf on whatever is already behind it
            self.O[sl] *= 1 - 0.5 * shadow * self.A[sl]
        c = cov[..., None]
        self.C[sl] = self.C[sl] * (1 - c) + col * c
        self.N[sl] = self.N[sl] * (1 - c) + nrm * c
        self.O[sl] = self.O[sl] * (1 - cov) + ao * cov
        self.A[sl] = self.A[sl] + cov * (1 - self.A[sl])

    def leaf(self, kind, px, py, ang, L, tint, rng, blade, tilt=(0.0, 0.0), under=False, ao=1.0):
        """A leaf whose petiole joins the twig at (px, py), pointing at angle ang (image space, y down), length L px."""
        ta, tc = tilt                         # tilt along the midrib and across it (radians)
        la, wc = max(math.cos(ta), 0.25), max(math.cos(tc), 0.2)
        r = L * 1.05
        cx, cy = px + math.cos(ang) * L * 0.5 * la, py + math.sin(ang) * L * 0.5 * la
        bb = self._bbox(cx, cy, r * 0.65 + 3)
        if bb is None:
            return
        sl, X, Y = bb
        d = np.array([math.cos(ang), math.sin(ang)]); p = np.array([-d[1], d[0]])
        rx, ry = X - px, Y - py
        lx = (rx * d[0] + ry * d[1]) / (L * la)
        ly = (rx * p[0] + ry * p[1]) / (L * wc)
        pxs = L * min(la, wc)                 # pixels per leaf-length unit (for 1 px antialiasing)
        if kind == 'maple':
            cxl, rr = 0.42, None
            dx, dy = lx - cxl, ly
            th = np.arctan2(dy, dx)
            rr = maple_radius(th) * 0.95
            dist = np.hypot(dx, dy)
            sd = rr - dist
            cov = np.clip(sd * pxs + 0.5, 0, 1)
            sh = np.clip((rr * 1.22 + 0.04 - dist) * 6, 0, 1)
            u = np.clip(0.5 + dist / (rr + 1e-4) * np.cos(th) * 0.5, 0, 1)
            v = np.clip(dist / (rr + 1e-4) * np.sin(th), -1, 1)
            side = np.sign(v)
        else:
            w = shape_halfwidth(kind, lx)
            sd = np.minimum(w - np.abs(ly), np.minimum(lx + (0.1 if kind == 'linden' else 0.0), 1 - lx) * 0.5)
            cov = np.clip(sd * pxs + 0.5, 0, 1)
            sh = np.clip((w * 1.25 + 0.04 - np.abs(ly)) * 8, 0, 1) * (lx > -0.05) * (lx < 1.08)
            wmax = {'elm': 0.25, 'linden': 0.42, 'oak': 0.36, 'leaflet': 0.22, 'needle': 0.022, 'petal': 0.42}[kind]
            u, v = np.clip(lx, 0, 1), np.clip(ly / wmax, -1, 1)
            side = np.sign(ly)
        if cov.max() <= 0:
            return
        # sample the photographed blade
        Hb, Wb = blade.shape[:2]
        bi = np.clip(((v + 1) * 0.5 * (Hb - 1)).astype(int), 0, Hb - 1)
        bj = np.clip((u * (Wb - 1)).astype(int), 0, Wb - 1)
        col = blade[bi, bj] * tint
        if kind in ('needle', 'petal'):
            col = np.broadcast_to(np.array(tint, np.float32), col.shape) * (0.85 + 0.3 * blade[bi, bj].mean(-1, keepdims=True) / blade.mean())
        if under:   # undersides: paler, greyer, matte
            g = col.mean(-1, keepdims=True)
            col = (col * 0.55 + g * 0.45) * 1.35 + np.array([0.01, 0.015, 0.0])
        # normal: the leaf's tilt, a fold along the midrib, and the tip curling away
        n2 = (math.sin(tc) * p + math.sin(ta) * d)[None, None, :] * np.ones(lx.shape + (1,))
        n2 = n2 + p[None, None, :] * (side * 0.28)[..., None] + d[None, None, :] * ((lx - 0.45) * 0.35)[..., None]
        n2 = n2 / np.maximum(1, np.linalg.norm(n2, axis=-1, keepdims=True) * 1.05)
        nrm = n2 * np.array([1, -1], np.float32)     # image y is down, card y is up
        self.put(sl, cov, col, nrm, ao, sh * 0.85)

    def stroke(self, pts, widths, col, ao=0.8):
        """Antialiased tapering polyline (twigs, petioles, rachis)."""
        for (x0, y0), (x1, y1), w0, w1 in zip(pts[:-1], pts[1:], widths[:-1], widths[1:]):
            r = max(w0, w1) / 2 + 2
            bb = self._bbox((x0 + x1) / 2, (y0 + y1) / 2, math.hypot(x1 - x0, y1 - y0) / 2 + r)
            if bb is None:
                continue
            sl, X, Y = bb
            dx, dy = x1 - x0, y1 - y0
            l2 = dx * dx + dy * dy + 1e-6
            t = np.clip(((X - x0) * dx + (Y - y0) * dy) / l2, 0, 1)
            dist = np.hypot(X - (x0 + t * dx), Y - (y0 + t * dy))
            hw = (w0 + (w1 - w0) * t) / 2
            cov = np.clip(hw - dist + 0.5, 0, 1)
            if cov.max() <= 0:
                continue
            # round twig: normal across the stroke
            nx = ((X - (x0 + t * dx)) / (hw + 1e-3)).clip(-1, 1)
            ny = ((Y - (y0 + t * dy)) / (hw + 1e-3)).clip(-1, 1)
            nrm = np.stack([nx * 0.7, -ny * 0.7], -1)
            shade = (1 - 0.35 * (nx + ny) * 0.5)[..., None]
            self.put(sl, cov, np.array(col, np.float32) * shade, nrm, ao)


# ------------------------------------------------------------------ twig sprays
GREENS = {   # per-kind summer tint applied to the photographed blade (linear multipliers)
    'elm': (1.0, 1.0, 0.92), 'maple': (0.92, 1.02, 0.85), 'oak': (0.86, 0.95, 0.8), 'linden': (1.02, 1.04, 0.85),
    'locust': (1.18, 1.12, 0.62), 'needle': (0.035, 0.07, 0.045), 'petal': (0.9, 0.82, 0.85),
}
TWIG = (0.085, 0.065, 0.05)


def curve(rng, x, y, ang, length, n, bend):
    pts = [(x, y)]
    a = ang
    for i in range(n):
        a += bend / n + rng.normal(0, 0.08)
        x += math.cos(a) * length / n; y += math.sin(a) * length / n
        pts.append((x, y))
    return pts


def spray(cv, rng, blade, kind, x, y, ang, length, leaf_len, depth_ops, level=0, z0=0.0):
    """Collects draw ops (depth, fn) for one twig with its leaves and side twigs."""
    n = 9
    bend = rng.normal(0, 0.35)
    pts = curve(rng, x, y, ang, length, n, bend)
    w0 = max(leaf_len * (0.06 if level == 0 else 0.04), 1.5)
    widths = list(np.linspace(w0, w0 * 0.35, len(pts)))
    depth_ops.append((z0 - 0.5, lambda pts=pts, widths=widths: cv.stroke(pts, widths, TWIG)))
    tint0 = np.array(GREENS[kind if kind in GREENS else 'elm']) * rng.uniform(0.88, 1.12)
    tint0 = tint0 * np.array([rng.uniform(0.95, 1.05), 1, rng.uniform(0.9, 1.1)])
    nodes = range(2, len(pts)) if kind != 'needle' else range(1, len(pts))
    sgn = 1 if rng.random() < 0.5 else -1
    for i in nodes:
        t = i / (len(pts) - 1)
        (ax, ay), (bx, by) = pts[i - 1], pts[i]
        ta = math.atan2(by - ay, bx - ax)
        if level == 0 and kind != 'needle' and i in (3, 5) and rng.random() < 0.8:
            sa = ta + sgn * rng.uniform(0.5, 0.9)
            spray(cv, rng, blade, kind, bx, by, sa, length * rng.uniform(0.4, 0.6), leaf_len * 0.92, depth_ops, 1, z0 + rng.normal(0, 0.6))
        reps = 1 if kind != 'needle' else 3
        for _ in range(reps):
            sgn = -sgn
            la = ta + sgn * rng.uniform(0.55, 1.05) + rng.normal(0, 0.12)
            L = leaf_len * rng.uniform(0.75, 1.15) * (1 - 0.3 * t)
            tilt = (rng.normal(0, 0.45), rng.normal(0, 0.55))
            under = rng.random() < 0.18
            tint = tint0 * rng.uniform(0.85, 1.15) * np.array([1, rng.uniform(0.96, 1.04), 1])
            z = z0 + rng.normal(0, 1.0)
            ao = 1.0
            if kind == 'locust':
                depth_ops.append((z, lambda bx=bx, by=by, la=la, L=L, tint=tint, tilt=tilt, under=under:
                                  compound(cv, rng, blade, bx, by, la, L * 1.5, tint, tilt, under)))
            elif kind == 'needle':
                for k in range(6):
                    a2 = la + rng.normal(0, 0.25)
                    depth_ops.append((z + rng.normal(0, 0.3), lambda bx=bx, by=by, a2=a2, L=L, tint=tint, tilt=tilt:
                                      cv.leaf('needle', bx, by, a2, L * 1.2, tint, rng, blade, tilt)))
            else:
                pl = L * 0.12   # petiole
                ex, ey = bx + math.cos(la) * pl, by + math.sin(la) * pl
                depth_ops.append((z - 0.01, lambda bx=bx, by=by, ex=ex, ey=ey, w=w0: cv.stroke([(bx, by), (ex, ey)], [w * 0.5, w * 0.4], (0.12, 0.14, 0.05))))
                depth_ops.append((z, lambda ex=ex, ey=ey, la=la, L=L, tint=tint, tilt=tilt, under=under, ao=ao:
                                  cv.leaf(kind, ex, ey, la, L, tint, rng, blade, tilt, under, ao)))
    # terminal leaf
    (ax, ay), (bx, by) = pts[-2], pts[-1]
    ta = math.atan2(by - ay, bx - ax)
    if kind not in ('needle', 'locust'):
        depth_ops.append((z0 + rng.normal(0, 1.0), lambda: cv.leaf(kind, bx, by, ta, leaf_len * 0.8, tint0, rng, blade, (0.2, 0.1))))


def compound(cv, rng, blade, x, y, ang, L, tint, tilt, under):
    """Honey locust: a rachis with 8-10 pairs of small leaflets."""
    pts = curve(rng, x, y, ang, L, 6, rng.normal(0, 0.3))
    cv.stroke(pts, list(np.linspace(L * 0.022, L * 0.01, len(pts))), (0.16, 0.18, 0.07))
    npair = 9
    for i in range(npair):
        t = (i + 1.2) / (npair + 0.8)
        k = t * (len(pts) - 1); j = min(int(k), len(pts) - 2); f = k - j
        px = pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f; py = pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f
        ta = math.atan2(pts[j + 1][1] - pts[j][1], pts[j + 1][0] - pts[j][0])
        for s in (-1, 1):
            cv.leaf('leaflet', px, py, ta + s * rng.uniform(1.0, 1.35), L * 0.17 * rng.uniform(0.85, 1.1),
                    tint * rng.uniform(0.9, 1.1), rng, blade, (tilt[0] + rng.normal(0, 0.3), tilt[1] + rng.normal(0, 0.3)), under)


def winter_twigs(cv, rng, x, y, ang, length, w, level=0):
    pts = curve(rng, x, y, ang, length, 6, rng.normal(0, 0.4))
    widths = list(np.linspace(w, w * 0.45, len(pts)))
    cv.stroke(pts, widths, (0.11, 0.095, 0.085), 0.9)
    if level < 4:
        for i in range(2, len(pts), 2):
            bx, by = pts[i]
            for s in (-1, 1):
                if rng.random() < 0.75:
                    winter_twigs(cv, rng, bx, by, ang + s * rng.uniform(0.35, 0.8) + rng.normal(0, 0.1), length * rng.uniform(0.4, 0.6),
                                 widths[i] * 0.65, level + 1)
    # bud at the tip
    ex, ey = pts[-1]
    cv.stroke([(ex, ey), (ex + math.cos(ang) * w * 1.5, ey + math.sin(ang) * w * 1.5)], [w * 1.3, 0.3], (0.16, 0.1, 0.07), 0.9)


def blossom(cv, rng, blade, x, y, r):
    for _ in range(int(r * r / 90)):
        a, d = rng.uniform(0, 2 * math.pi), r * math.sqrt(rng.random())
        fx, fy = x + math.cos(a) * d, y + math.sin(a) * d
        if rng.random() < 0.3:
            cv.leaf('elm', fx, fy, rng.uniform(0, 6.28), r * 0.16, np.array(GREENS['elm']) * 1.1, rng, blade, (0.3, 0.3))
            continue
        pr = r * rng.uniform(0.045, 0.06)
        tint = np.array([0.95, 0.88, 0.9]) * rng.uniform(0.85, 1.05)
        a0 = rng.uniform(0, 6.28)
        for k in range(5):
            cv.leaf('petal', fx, fy, a0 + k * 1.2566, pr, tint, rng, blade, (rng.normal(0, 0.4), rng.normal(0, 0.4)))
        cv.stroke([(fx - 1, fy), (fx + 1, fy)], [pr * 0.5, pr * 0.5], (0.6, 0.45, 0.1), 1.0)


def fit(cv, S, margin=0.05):
    """Crops the drawn content to a square around its bounds and resamples it to S x S (premultiplied)."""
    ys, xs = np.nonzero(cv.A > 0.02)
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    half = max(xs.max() - xs.min(), ys.max() - ys.min()) / 2 / (1 - 2 * margin)
    P = cv.A.shape[0]
    pad = int(math.ceil(max(0, half - cx, half - cy, cx + half - P, cy + half - P))) + 1
    box = (cx - half + pad, cy - half + pad, cx + half + pad, cy + half + pad)
    rs = lambda a: np.asarray(Image.fromarray(np.pad(a.astype(np.float32), pad), 'F').resize((S, S), Image.BICUBIC, box=box), np.float32)
    A = np.clip(rs(cv.A), 0, 1)
    out = Canvas(S)
    out.A = A
    inv = 1 / np.maximum(A, 1e-4)
    out.C = np.stack([rs(cv.C[..., k] * cv.A) * inv for k in range(3)], -1).clip(0, 4)
    out.N = np.stack([rs(cv.N[..., k] * cv.A) * inv for k in range(2)], -1).clip(-1, 1)
    out.O = (rs(cv.O * cv.A) * inv).clip(0, 1)
    return out


def make_tile(kind, variant, S, blade):
    rng = np.random.default_rng(zlib.crc32(f"{kind}{variant}".encode()))
    P = int(S * 1.6)
    cv = Canvas(P)
    ops = []
    c = P / 2
    o = (P - S) / 2      # draw in S-sized coordinates on a roomier canvas, then fit
    if kind == 'twigs':
        for k in range(3 if variant == 0 else 5):
            a = -math.pi / 2 + rng.normal(0, 0.5)
            winter_twigs(cv, rng, c + rng.normal(0, S * 0.08), o + S * 0.95, a, S * 0.55, S * 0.012)
    elif kind == 'blossom':
        blossom(cv, rng, blade, c, c, S * 0.42)
    else:
        base = {'elm': 0.15, 'maple': 0.2, 'oak': 0.19, 'linden': 0.19, 'locust': 0.16, 'needle': 0.13}[kind if kind != 'conifer' else 'needle']
        k2 = 'needle' if kind == 'conifer' else kind
        leaf_len = S * base
        if variant in (0, 2):     # open spray: two or three twigs fanning up from the bottom
            for k in range(3):
                a = -math.pi / 2 + (k - 1) * 0.55 + rng.normal(0, 0.15)
                spray(cv, rng, blade, k2, c + rng.normal(0, S * 0.05), o + S * 0.9, a, S * 0.62, leaf_len, ops, 0, rng.normal(0, 1))
        else:                # mass: many twigs radiating from the centre, for big far cards and crown interiors
            for k in range(12):
                a = k / 12 * 2 * math.pi + rng.normal(0, 0.2)
                r0 = S * 0.08
                spray(cv, rng, blade, k2, c + math.cos(a) * r0, c + math.sin(a) * r0, a, S * 0.3, leaf_len * 1.1, ops, 1, rng.normal(0, 1))
            for k in range(14 if k2 != 'needle' else 16):
                a = rng.uniform(0, 2 * math.pi)
                spray(cv, rng, blade, k2, c + rng.normal(0, S * 0.09), c + rng.normal(0, S * 0.09), a, S * 0.22, leaf_len * 1.05, ops, 1, rng.normal(0, 1) - 1.5)
        ops.sort(key=lambda o: o[0])
        for _, fn in ops:
            fn()
    cv = fit(cv, S)
    c = S / 2
    # fade to nothing at the border so mipmaps never bleed into the neighbouring tile
    yy, xx = np.mgrid[0:S, 0:S] + 0.5
    e = np.minimum(np.minimum(xx, S - xx), np.minimum(yy, S - yy)) / (S * 0.03)
    cv.A *= np.clip(e - 0.3, 0, 1)
    if kind in ('elm', 'maple', 'oak', 'linden', 'locust', 'conifer', 'blossom'):
        # leaves deeper in the cluster sit in their neighbours' shade
        rr = np.hypot(xx - c, yy - (c if variant else S * 0.62)) / (S * 0.5)
        cv.O *= 0.72 + 0.28 * np.clip(rr * 1.2, 0, 1)
    return cv


# ------------------------------------------------------------------ atlas assembly
TILES = [   # (kind, variant) in atlas order, 4 x 4; src/trees.js has the same table
    ('elm', 0), ('elm', 2), ('elm', 1), ('maple', 0),
    ('maple', 1), ('oak', 0), ('oak', 1), ('linden', 0),
    ('linden', 1), ('locust', 0), ('locust', 1), ('conifer', 0),
    ('conifer', 1), ('twigs', 0), ('twigs', 1), ('blossom', 1),
]


def dilate(rgb, a, iters=6):
    """Push-pull fill of the colour under transparent pixels, so filtering never pulls in black."""
    m = (a > 0.5).astype(np.float32)
    out = rgb * m[..., None]
    w = m.copy()
    levels = []
    c, ww = out, w
    for _ in range(iters):
        levels.append((c, ww))
        h, wd = c.shape[0] // 2, c.shape[1] // 2
        c = c[:h * 2, :wd * 2].reshape(h, 2, wd, 2, 3).sum((1, 3))
        ww = ww[:h * 2, :wd * 2].reshape(h, 2, wd, 2).sum((1, 3))
    fill = c / np.maximum(ww, 1e-6)[..., None]
    for c0, w0 in reversed(levels):
        up = np.repeat(np.repeat(fill, 2, 0), 2, 1)[:c0.shape[0], :c0.shape[1]]
        fill = np.where(w0[..., None] > 0, c0 / np.maximum(w0, 1e-6)[..., None], up)
    return np.where(m[..., None] > 0, rgb, fill)


def down(x, f):
    h, w = x.shape[0] // f, x.shape[1] // f
    return x[:h * f, :w * f].reshape(h, f, w, f, *x.shape[2:]).mean((1, 3))


def build_leaves():
    blade = blade_texture()
    T, SS = 512, 2                       # tile size in the atlas, supersampling
    col = np.zeros((T * 4, T * 4, 3), np.float32)
    alpha = np.zeros((T * 4, T * 4), np.float32)
    nrm = np.zeros((T * 2, T * 2, 3), np.float32)
    for i, (kind, var) in enumerate(TILES):
        cv = make_tile(kind, var, T * SS, blade)
        a = down(cv.A, SS)
        c = down(cv.C * cv.A[..., None], SS) / np.maximum(a, 1e-4)[..., None]
        c = dilate(c, a)
        ty, tx = divmod(i, 4)
        col[ty * T:(ty + 1) * T, tx * T:(tx + 1) * T] = c
        alpha[ty * T:(ty + 1) * T, tx * T:(tx + 1) * T] = a
        # normals + shading at half resolution, alpha weighted
        a2 = down(cv.A, SS * 2)
        n = down(cv.N * cv.A[..., None], SS * 2) / np.maximum(a2, 1e-4)[..., None]
        o = down(cv.O * cv.A, SS * 2) / np.maximum(a2, 1e-4)
        no = dilate(np.concatenate([n, o[..., None]], -1), a2)
        h = T // 2
        nrm[ty * h:(ty + 1) * h, tx * h:(tx + 1) * h] = np.concatenate([no[..., :2] * 0.5 + 0.5, no[..., 2:3]], -1)
        print(f'  tile {i:2d} {kind}/{var}: coverage {a.mean():.2f}')
    rgba = np.concatenate([srgb(col), alpha[..., None]], -1)
    Image.fromarray((rgba * 255 + 0.5).clip(0, 255).astype(np.uint8), 'RGBA').save(os.path.join(OUT, 'leaves.webp'), quality=84, method=6)
    Image.fromarray((nrm * 255 + 0.5).clip(0, 255).astype(np.uint8), 'RGB').save(os.path.join(OUT, 'leaves_n.webp'), quality=80, method=6)


def build_bark():
    im = source('bark')
    a = lin(np.asarray(im, np.float32) / 255)
    H, W = a.shape[:2]
    a = a[int(H * 0.08):int(H * 0.92), int(W * 0.1):int(W * 0.9)]
    # flatten lighting
    L = a.mean(-1)
    low = ndimage.gaussian_filter(L, 60)
    a *= (low.mean() / np.maximum(low, 1e-3))[..., None]
    # tone toward the grey-brown of old elm bark (keep a little of the photo's colour)
    g = a.mean(-1, keepdims=True)
    a = a * 0.45 + g * np.array([1.08, 1.0, 0.9]) * 0.55
    img = Image.fromarray((srgb(a) * 255).astype(np.uint8)).resize((512, 1024), Image.LANCZOS)
    a = lin(np.asarray(img, np.float32) / 255)
    # make it tile: blend with a half-offset copy, weighted toward whichever copy has no seam there
    h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    wx = np.clip(np.minimum(xx, w - 1 - xx) / (w * 0.22), 0, 1)
    wy = np.clip(np.minimum(yy, h - 1 - yy) / (h * 0.16), 0, 1)
    rolled_x = np.roll(a, w // 2, 1)
    a = a * wx[..., None] + rolled_x * (1 - wx[..., None])
    rolled_y = np.roll(a, h // 2, 0)
    a = a * wy[..., None] + rolled_y * (1 - wy[..., None])
    # restore contrast lost in the blend
    m = a.mean((0, 1))
    a = m + (a - m) * 1.25
    Image.fromarray((srgb(a) * 255 + 0.5).clip(0, 255).astype(np.uint8)).save(os.path.join(OUT, 'bark.webp'), quality=82, method=6)
    # height from luminance (dark furrows are deep) -> normal + cavity
    hgt = a.mean(-1)
    hgt = (hgt - ndimage.gaussian_filter(hgt, 30, mode='wrap'))
    hgt = ndimage.gaussian_filter(hgt, 1.2, mode='wrap')
    hgt /= np.abs(hgt).max() + 1e-6
    gx = (np.roll(hgt, -1, 1) - np.roll(hgt, 1, 1)) * 6
    gy = (np.roll(hgt, -1, 0) - np.roll(hgt, 1, 0)) * 6
    n = np.stack([-gx, gy, np.ones_like(gx)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    cav = np.clip(0.5 + hgt * 0.8, 0, 1)
    out = np.concatenate([n[..., :2] * 0.5 + 0.5, cav[..., None]], -1)
    out = down(out, 2)
    Image.fromarray((out * 255 + 0.5).clip(0, 255).astype(np.uint8)).save(os.path.join(OUT, 'bark_n.webp'), quality=85, method=6)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    which = sys.argv[1:] or ['leaves', 'bark']
    if 'bark' in which:
        build_bark()
    if 'leaves' in which:
        build_leaves()
    for f in sorted(os.listdir(OUT)):
        print(f'{f:16s} {os.path.getsize(os.path.join(OUT, f)) / 1e3:7.1f} KB')
