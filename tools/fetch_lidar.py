#!/usr/bin/env python3
"""Download the USGS 3DEP LiDAR points (MA_CentralEastern 2021, ~8 pts/m²) that cover the world box.

Uses the public Entwine Point Tile index on AWS (s3://usgs-lidar-public), fetching only the octree
nodes whose bounds intersect the box, in parallel. Output: .cache/ept/data/*.laz
"""
import json, math, os, sys, urllib.request, concurrent.futures as cf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/MA_CentralEastern_1_2021'
OUT = os.path.join(ROOT, '.cache', 'ept')
BBOX = (42.3625, -71.1310, 42.3840, -71.1075)  # S W N E
PAD = 60.0  # metres of 3857 units around the box


def merc(lat, lon):
    R = 6378137.0
    return math.radians(lon) * R, math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R


x0, y0 = merc(BBOX[0], BBOX[1])
x1, y1 = merc(BBOX[2], BBOX[3])
x0 -= PAD; y0 -= PAD; x1 += PAD; y1 += PAD


def get(url, tries=5):
    for t in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                return r.read()
        except Exception as e:
            if t == tries - 1:
                raise
            import time; time.sleep(1 + 2 * t)


ept = json.loads(get(BASE + '/ept.json'))
B = ept['bounds']


def node_bounds(d, x, y, z):
    s = (B[3] - B[0]) / (2 ** d)
    return B[0] + x * s, B[1] + y * s, B[0] + (x + 1) * s, B[1] + (y + 1) * s


def hits(key):
    d, x, y, z = map(int, key.split('-'))
    a, b, c, e = node_bounds(d, x, y, z)
    return a < x1 and c > x0 and b < y1 and e > y0


want = []


def walk(hfile):
    h = json.loads(get(f'{BASE}/ept-hierarchy/{hfile}.json'))
    sub = []
    for k, n in h.items():
        if not hits(k):
            continue
        if n == -1:
            if k != hfile:
                sub.append(k)
        elif n > 0:
            want.append((k, n))
    for k in sub:
        walk(k)


walk('0-0-0-0')
total = sum(n for _, n in want)
print(f'{len(want)} nodes, {total/1e6:.1f} M points', file=sys.stderr)
os.makedirs(os.path.join(OUT, 'data'), exist_ok=True)


def dl(k):
    p = os.path.join(OUT, 'data', k + '.laz')
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return 0
    b = get(f'{BASE}/ept-data/{k}.laz')
    open(p + '.part', 'wb').write(b)
    os.replace(p + '.part', p)
    return len(b)


done = got = 0
with cf.ThreadPoolExecutor(24) as ex:
    for n in ex.map(dl, [k for k, _ in want]):
        done += 1; got += n
        if done % 50 == 0:
            print(f'  {done}/{len(want)}  {got/1e6:.0f} MB', file=sys.stderr)
json.dump({'nodes': want, 'bounds': ept['bounds'], 'srs': 3857}, open(os.path.join(OUT, 'nodes.json'), 'w'))
print('done', got / 1e6, 'MB', file=sys.stderr)
