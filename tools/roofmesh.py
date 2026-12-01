"""Measured roof surfaces: greedy-insertion TIN of the LiDAR building returns inside a footprint.

Start from the footprint outline (heights read just inside the walls), Delaunay-triangulate, then repeatedly
insert the cells where the surface departs most from the current mesh, until every cell is within `tol` metres
(or a vertex budget is hit). Flat roofs end up as a handful of triangles; gables, hips, dormers, towers and domes
get exactly the vertices they need."""
import math
import numpy as np
from scipy import ndimage
from scipy.spatial import Delaunay
from scipy.interpolate import LinearNDInterpolator


def roof_tin(hz, mask, x0, z0, ring_pts, tol=0.6, max_pts=400):
    """hz: 2-D roof heights (metres) on a 1 m grid whose cell (j,i) centre is (x0+i+.5, z0+j+.5); mask: footprint cells.
    ring_pts: [(x, z)] densified footprint outline. Returns (verts [(x, z, y)], tris [(a, b, c)]) or None."""
    if mask.sum() < 6:
        return None
    ok = mask & np.isfinite(hz)
    if ok.sum() < max(6, 0.25 * mask.sum()):
        return None
    # fill holes (glass, dark roofs) from the nearest measured cell, then knock down speckle
    _, (fj, fi) = ndimage.distance_transform_edt(~ok, return_indices=True)
    h = hz[fj, fi]
    h = ndimage.median_filter(h, 3)
    # snap to the roof's dominant levels: flat roofs and terraces come out crisp, real slopes are left alone
    vals = h[mask]
    if vals.size >= 20:
        bins = np.arange(np.floor(vals.min()) - 0.25, vals.max() + 0.5, 0.25)
        hist, edges = np.histogram(vals, bins)
        sm = np.convolve(hist, [1, 2, 3, 2, 1], 'same')
        levels = []
        for k in np.argsort(-sm):
            if sm[k] < 0.08 * sm.sum() / 9 * 9 * 0.5 or len(levels) >= 6:
                break
            c = (edges[k] + edges[k + 1]) / 2
            near = np.abs(vals - c) < 0.4
            if near.mean() < 0.06 or any(abs(c - l) < 0.9 for l in levels):
                continue
            levels.append(float(np.median(vals[near])))
        for l in levels:
            sel = mask & (np.abs(h - l) < 0.4)
            h[sel] = l
    jj, ii = np.nonzero(mask)
    cx, cz, hv = x0 + ii + 0.5, z0 + jj + 0.5, h[jj, ii]
    # edge heights are read from cells at least 1.5 m inside the walls (wall-line cells mix in lower returns)
    inner = ndimage.binary_erosion(mask, iterations=2)
    if inner.sum() < 4:
        inner = mask
    ej, ei = np.nonzero(inner)

    def sample(x, z):
        i = int(np.clip(math.floor(x - x0), 0, h.shape[1] - 1))
        j = int(np.clip(math.floor(z - z0), 0, h.shape[0] - 1))
        # nearest footprint cell (outline points sit on the wall line, half in/out of the mask)
        d = (ej - j) ** 2 + (ei - i) ** 2
        k = int(np.argmin(d))
        return float(h[ej[k], ei[k]])

    pts = [(x, z, sample(x, z)) for x, z in ring_pts]
    P = np.array([(p[0], p[1]) for p in pts])
    Y = np.array([p[2] for p in pts])
    used = np.zeros(len(cx), bool)
    for _ in range(60):
        if len(P) >= max_pts:
            break
        try:
            f = LinearNDInterpolator(P, Y)
        except Exception:
            return None
        est = f(cx, cz)
        err = np.abs(np.where(np.isfinite(est), est, hv + 99) - hv)
        err[used] = 0
        worst = float(err.max())
        if worst < tol:
            break
        # insert several well-separated worst cells per round
        order = np.argsort(-err)
        picked = []
        for k in order[:400]:
            if err[k] < tol:
                break
            if all((cx[k] - cx[q]) ** 2 + (cz[k] - cz[q]) ** 2 > 4 for q in picked):
                picked.append(k)
            if len(picked) >= 12:
                break
        for k in picked:
            used[k] = True
        P = np.vstack([P, np.c_[cx[picked], cz[picked]]])
        Y = np.concatenate([Y, hv[picked]])
    tri = Delaunay(P)
    out = []
    ring = np.array(ring_pts)
    for a, b, c in tri.simplices:
        mx, mz = (P[a] + P[b] + P[c]) / 3
        i = int(math.floor(mx - x0)); j = int(math.floor(mz - z0))
        if 0 <= j < mask.shape[0] and 0 <= i < mask.shape[1] and mask[j, i]:
            out.append((int(a), int(b), int(c)))
    if not out:
        return None
    return [(float(p[0]), float(p[1]), float(y)) for p, y in zip(P, Y)], out


def densify(ring, step=2.0):
    out = []
    for k in range(len(ring)):
        (ax, az), (bx, bz) = ring[k], ring[(k + 1) % len(ring)]
        L = math.hypot(bx - ax, bz - az)
        n = max(1, int(math.ceil(L / step)))
        for t in range(n):
            out.append((ax + (bx - ax) * t / n, az + (bz - az) * t / n))
    return out


def parametric_rms(hz, mask, x0, z0, rings, shape, wall, rise, obb, area_fn):
    """RMS error (m) of the client's simple roof (flat / gable / hip on the OBB, or distance-field hip) against LiDAR."""
    e = ndimage.binary_erosion(mask, iterations=1)
    if e.sum() < 6:
        e = mask
    jj, ii = np.nonzero(e & np.isfinite(hz))
    if len(jj) < 6:
        return 0.0
    x, z, h = x0 + ii + 0.5, z0 + jj + 0.5, hz[jj, ii]
    if not shape or rise <= 0.3:
        model = np.full_like(h, wall)
    else:
        cx, cz, ux, uz, hl, hw = obb(rings[0])
        u = (x - cx) * ux + (z - cz) * uz
        v = -(x - cx) * uz + (z - cz) * ux
        rect = len(rings) == 1 and abs(area_fn(rings[0])) / (4 * hl * hw) > 0.86
        if rect and shape == 1:
            model = wall + rise * (1 - np.clip(np.abs(v) / max(hw, 0.1), 0, 1))
        elif rect:
            ins = min(hw, rise / 0.75)
            dd = np.minimum(hw - np.abs(v), np.maximum(hl - np.abs(u), 0)) if ins > 0 else np.zeros_like(u)
            model = wall + np.minimum(np.clip(dd, 0, None) / max(ins, 0.1) * rise, rise)
        else:
            segs = [(r[k - 1], r[k]) for r in rings for k in range(len(r))]
            dmin = np.full_like(x, 1e9)
            for (ax, az), (bx, bz) in segs:
                dx, dz = bx - ax, bz - az
                L2 = dx * dx + dz * dz or 1e-9
                t = np.clip(((x - ax) * dx + (z - az) * dz) / L2, 0, 1)
                dmin = np.minimum(dmin, np.hypot(x - ax - t * dx, z - az - t * dz))
            model = wall + np.minimum(dmin * 0.72, rise)
    return float(np.sqrt(np.mean((model - h) ** 2)))
