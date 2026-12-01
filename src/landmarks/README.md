# Hand-modelled buildings

The world builder extrudes every OSM footprint generically (walls with procedural windows, a parametric roof, cornice
and base). For iconic buildings that is not accurate enough, so a module here can **replace** the generic building:

```js
// src/landmarks/oldyard.js
export default {
  'Massachusetts Hall': { build(ctx) { /* draw it */ } },
};
```

The key must be the exact OSM building name (see `hs.W.names` in the browser console, or `hs.W.lb` for
[name, x, z, height] labels). When a module is registered the building's collision still comes from its footprint,
and the generic tower/steeple/portico add-ons within 6 m of the footprint are suppressed (set `claims: false` to keep them).

## Coordinates
World metres: **x east, z south, y up**; y = 0 is ground level at the John Harvard statue (terrain varies, use `ctx.g`).
`ctx.obb` is the footprint's oriented bounding box `{cx, cz, ux, uz, hl, hw}` (u = long axis unit vector, hl/hw half
length/width). `ctx.P(u, v, y)` maps building-local coordinates (u along the long axis, v across) to `[x, y, z]`.
Many helpers take building-local (u, v).

## Measured data in ctx
| field | meaning |
|---|---|
| `name` | OSM name |
| `rings` | footprint: array of Float32Array rings `[x,z,x,z,…]` (outer first, then courtyards) |
| `g` | ground reference height (m) under the building; `y0` the wall base (a bit below ground) |
| `eave` | measured eave height **above g** (LiDAR) — the main roof line is at `yEave = g + eave` (`ctx.wall` is the wall-drawing helper) |
| `rise` | measured roof rise above the eave (0 for flat) |
| `top` | tallest LiDAR point above g (towers, cupolas, chimneys) |
| `shape` | OSM/LiDAR roof shape code (0 flat, 1 gable, 2 hip, 3 pyramid, 4 dome, 5 mansard/complex) |
| `wc`, `rc`, `trim` | wall colour, roof colour (from the 2025 aerial photo), trim colour as `[r,g,b]` 0–255 |
| `style`, `fh`, `nF` | default window style code, storey height, storey count |

## Helpers
- `ctx.wall(ax,az,bx,bz, yb,yt, col, {style, fh, floors, base, cols})` one wall quad with procedural windows.
  Window styles: 0 none, 1 Georgian sash, 2 modern grid, 3 house, 4 shopfront, 5 tall round-headed church,
  6 round-arched, 7 Gothic pointed, 8 sash + green shutters, 9 sash + black shutters. Column spacing is `ctx.SP[style]` m.
- `ctx.walls(ring, yb, yt, col, win)` all walls of a ring. `ctx.block(u, v, hu, hv, yb, yt, col, win)` a walled box on
  the building axes (with a flat top).
- Roofs on building axes: `ctx.gable(u,v,hu,hv, yEave, rise, roofCol, wallCol, across)`, `ctx.hip(...)`,
  `ctx.gambrel(...)`, `ctx.pyramid(...)`; `ctx.roofOver(rings, shape, rise, yEave, col)` generic roof on a footprint;
  `ctx.flat(rings, y, col)` flat fill.
- `ctx.band(rings, y0, y1, depth, col)` cornice / string course / base band hugging the walls.
- Primitives on building axes: `ctx.box(u,v, yb,yt, hu,hv, col, mat)`, `ctx.cyl(u,v, yb,yt, r0,r1, sides, col)`,
  `ctx.blob(u,v, y, rx,ry,rz, col, mat, half)` (half = dome), `ctx.chimney(u,v, yb,yt)`.
- Raw: `ctx.S` is the vertex builder (`S.quad(a,b,c,d,col,mat)`, `S.tri`, `S.box(x,z,yb,yt,hx,hz,yaw,col)`,
  `S.cyl(x,z,yb,yt,r0,r1,n,col)`, `S.blob(x,y,z,rx,ry,rz,col,mat,seg,ring,half)`) in world coordinates.
- `ctx.hex('#rrggbb')`, `ctx.shade(col, k)`, `ctx.MAT` (PLAIN, WALL, ROOF, GLASS, LAMP …), `ctx.H(x, z)` terrain height.
- `ctx.addStairs([[x,z]×4], topY, {ox, oz, sx, sz, pts:[[d, y], …]})` makes steps/ramps walkable (height follows the
  profile `pts` by distance d along unit vector (sx, sz) from (ox, oz)); omit the ramp for a flat platform at `topY`.
- Set `ctx.collisionTop = y` if the walkable roof/collision top differs from the eave.

## Rules
- Stay inside the real footprint (the outline is surveyed; the LiDAR heights are measured). Use `wall`, `rise`, `top`
  for heights — don't invent dimensions that contradict them; get proportions/details from photos.
- Keep geometry reasonable (a few thousand triangles per building is fine).
- Never throw: if something is missing, fall back to `ctx.roofOver(...)`/`ctx.walls(...)`.
