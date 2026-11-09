# Ops: relief shapes (README.shapes.md)

Read `README.md` first (ShapeSpec, features, `as`, references). This file documents the extra **ShapeSpec types** of round 2 that draw organic
relief: `ridge`, `arc`, `edgeBand`, `massif`, `ragged` and `sector`, plus two plain **drawn** shapes, `circle` and `contour`. They are shape types, not ops: every op that takes a ShapeSpec takes them
(`polygon.add` for cliffs, `colorZone.add` for ground, `zone.add`, a `boolean` cut, an `offset` halo, a selector's `within`, the `shape` of a
`scatter` template ...). `apply --catalog` lists them under `shapeTypes`.

Relief is made of **large organic obstacle polygons** (there are no per-tree or per-rock props; a forest is one polygon made with `forest.add`, `README.forest.md`, a walk-through thicket of bushes one made with `bushes.add`, `README.bushes.md`): a cliff ring around a camp, a ridge that closes a valley,
a belt of cliffs along the edge of the map, a rock group. Hand-building these took ~400 ops and three scripts in the pilot; one shape is one line now.

## Conventions shared by the types

- **Angles** are degrees, clockwise on screen (y points down), `0` = east, `90` = south, `180` = west, `270` = north.
- **Centre.** A centred type (`arc`, `massif`, `sector`, `circle`) takes its centre as `at` (a point, `@ref` or selector) or as `cx` and `cy`.
- **Seeds** (most specific first, the same rule as every generated shape): a shape-level `seed` pins THAT shape node absolutely (its noise is keyed by
  the type and the seed only, independent of the batch and op seeds); the op `seed` re-rolls only that op; the batch `seed` re-rolls everything unseeded.
  Ids never depend on seeds: re-rolling re-shapes a feature in place. The noise is a pure function of position and seed (no `Math.random`).
- **Rounding-safe.** Every outline goes through one finishing pipeline (simplify to at most 240 vertices per ring, remove spikes and slits narrower
  than 2.4 units, drop dust under 300 square units, guarantee simple rings), so rounding to whole numbers never loses or splits a shape. If it ever
  did, `OPS-181` would say so. All rings are clockwise, whole numbers, simple.
- **Pieces.** A long ridge, arc or band is cut into pieces of at most `maxSpan` units along its centre line (each piece stays under the vertex limit);
  neighbouring pieces overlap by a few units. One `polygon.add` therefore may create several polygons: they are one feature (one `as`). A zone is one
  polygon, so a `zone.add` of a multi-piece shape is `OPS-018` (use `maxSpan` large, or one zone per piece).
- **Organic parameters** (`ridge`, `arc`, `edgeBand`, all optional): `waver` 0..0.8 (how much the width varies along the length), `waverScale`
  (wavelength of that variation), `taper` 0..1 (how much the free ends narrow: 0 round caps, 1 pointed), `rough` (boundary roughness amplitude in
  units, 0 = smooth), `roughScale` (its wavelength), `maxSpan`, `seed`. Defaults scale with the width (for an `edgeBand` with its depth).
- **Batch order.** Put relief BEFORE `scatter` and camps: an op avoids only what is above it in the batch.

| type | what | needs |
|---|---|---|
| `ridge` | a lumpy ridge along a path (escarpment, spur, cliff chain) | a path |
| `arc` | an annular sector, crescent or ring of relief, with gates | a centre and a radius |
| `edgeBand` | a band along the territory edge, with windows, feather and ragged bites | a territory |
| `massif` | a lumpy union of blobs: one shape = one rock group | a centre and a size |
| `ragged` | any shape with its outline displaced by noise (an organic edge) | a source shape |
| `irregular` | an irregular zone inside any shape: noise x a strength that grows from the edge to the middle, cut at a tolerance (merged noise bubbles) | a source shape |
| `sector` | a filled wedge or annular sector (compass quarters, search windows) | a centre |
| `circle` | a drawn circle, oval, pie, D shape (chord) or curved band, in world units | a centre and a radius |
| `contour` | a closed outline chained from corners and arcs (rounded boxes, apses, pointed ends) | a path |

## The basic shapes

Every ShapeSpec type that is not relief. `at` or `cx` + `cy` is the centre of a centred type, `rot` is degrees clockwise on screen (y down, 0 = east). A wrong or missing name is `CLI-005` (`shape.radius: required`, `shape.r: unknown`): the names below are exact.

| type | parameters (required in bold) | notes |
|---|---|---|
| `rect` | `at`/`cx`+`cy`, **`w`**, **`h`**, `rot` | width and height in world units |
| `roundedRect` | `at`/`cx`+`cy`, **`w`**, **`h`**, **`radius`**, `rot` | the corner radius is `radius` (not `r`) |
| `ellipse` | `at`/`cx`+`cy`, **`rx`**, **`ry`**, `rot`, `n` | `n` = vertex count (8..256) |
| `blob` | `at`/`cx`+`cy`, **`r`** or **`rx`+`ry`**, `rot`, `n`, `roughness`, `octaves`, `seed` | an organic lump, always one simple ring |
| `regular` | `at`/`cx`+`cy`, **`r`**, **`sides`**, `rot` | 3..128 sides, vertex 0 at angle `rot` |
| `points` | **`points`** (or the bare list `[[x, y], ...]`) | 3 or more corners |
| `strip` | **`path`**, **`width`**, `cap`, `join`, `closed`, `smooth` | the stroke of a centre line (roads, fences, walls along a path) |
| `circle` | `at`/`cx`+`cy`, **`r`**, `r2`, `rot`, `from`, `to`, `mode`, `inner`, `step` | below; a circle uses `r`, a rounded rectangle uses `radius` |
| `contour` | **`path`** of `line` and `arc` steps | below |

`offset` (`of`, `delta`, `join`), `boolean` (`op`, `a`, `b`), `ref` (`ref` or `select`) and `territory` (`inset`) combine or reuse other shapes.

## `ridge`

`{ "type": "ridge", "path": [P...], "width": 150, "smooth": true, ...organic }`

A lumpy ridge along a path. `path` takes points and `@refs` (2 or more distinct points), `width` is 4 to 4000. `smooth` (default `true`) draws the
Catmull-Rom curve through the control points (`{ "tension": 0.5, "step": 30 }` to tune it, `false` for straight segments). The width varies by
`waver` (default 0.25) at `waverScale` (default 2.2 x width), the ends narrow by `taper` (default 0.35), `rough` defaults to 0.05 x width.
A ridge that ends next to another obstacle can leave a dead-end strip (`validate`: `reach.thin_pocket`): end it AT the obstacle.

```json
{ "type": "ridge", "path": [[-1850, -150], [-1500, 250], [-1250, 700], [-1250, 1100]], "width": 150, "waver": 0.4, "seed": 14 }
```

## `arc`

`{ "type": "arc", "at": [x, y] | "cx", "cy", "r": 700, "width": 150  |  "r0": 625, "r1": 775, "from": 0, "to": 360, "gates": [...], "wander": 28, ...organic }`

An annular sector. Either `r` (the centre line) with `width`, or the two edge radii `r0` < `r1`. `from` defaults to 0 and `to` to `from + 360` (a full
circle); the arc runs clockwise from `from` to `to` (`to` at or below `from` wraps). The radius of the centre line wanders by `wander` (default 4% of
`r`, noise at `wanderScale` 500). A **crescent** is a partial arc with a strong taper: `{"type":"arc","at":[-950,-1000],"r":430,"width":120,"from":190,"to":340,"taper":0.8}`.
A full circle without gates is a closed ring: a region WITH a hole (an obstacle `polygon.add` splits it, `OPS-105`; a zone or a colour zone must use gates).

**Gates** (`gates`, up to 64) are openings in the arc: `"gates": [ { "deg": 90 }, { "toward": "@Spawn" }, { "cross": "@road-main", "width": 150 } ]`. Each gate takes exactly
ONE position:

| position | meaning |
|---|---|
| `deg` | the absolute angle of the middle of the gate |
| `toward` | a point or `@ref`: the direction from the arc centre to it |
| `cross` | a target (`"@road-main"`, a selector): one gate at EVERY place where its centre line (a road's path, else an outline) crosses the circle |

`width` (default 150) is the CLEAR opening between the two facing end caps, never less (the cut also allows for the end radius and the roughness).
A gate narrower than the minimum corridor 75 warns `OPS-163` and is built as asked. A `cross` that does not meet the circle, a `toward` the centre,
or gates that leave nothing of the arc is `OPS-164` (the message names the radius and the centre). With gates, a full circle is cut into one range per
gate, no piece straddles the seam of the angle zero.

```json
{ "type": "arc", "at": [0, 150], "r": 800, "width": 150, "gates": [ { "cross": "@road-main" }, { "deg": 220, "width": 120 } ], "seed": 5 }
```

## `edgeBand`

`{ "type": "edgeBand", "depth": 110, "window": W | [W...], "bleed": 0, "maxSpan": 1400, ...organic }`

A band of relief along the TERRITORY edge: the way to dress a hard edge. Needs a territory (`OPS-017`). The band is built from discs centred ON the edge
with radius `depth` x window weight x (1 + `waver` x noise) (`waver` default 0.3 at 2.5 x depth: these are the ragged bites), cut to the territory
inset by 1 unit, so the outer side is FLUSH with the edge (no `OPS-101` overhang warning, no sliver gap) and roughened (`rough` defaults to 0.06 x depth).
`bleed` (units, default 0) cuts to the territory grown by that much instead, for a band that may overhang. A band never gets thinner than max(20, 0.3 x depth) at its ends
(thinner tails made sliver pieces).

`window` (omitted: the whole edge) says WHERE; a list is the union:

| window | meaning |
|---|---|
| `{ "from": 215, "to": 335, "around": [x, y], "feather": 12 }` | an angular window as seen from `around` (default: the middle of the territory); from -> to clockwise; the band narrows out over `feather` degrees (default 12) at both ends |
| `{ "at": [x, y], "radius": 700, "feather": 350 }` | the part of the edge near a point: full inside `radius - feather`, smooth to 0 at `radius` (`feather` default radius / 2) |

A window that ENDS next to another obstacle leaves a dead-end strip (`reach.thin_pocket`): end bands at the obstacle, or overlap it.

```json
{ "type": "edgeBand", "depth": 110, "window": { "from": 215, "to": 335, "feather": 12 } }
```

## `massif`

`{ "type": "massif", "at": [x, y] | "cx", "cy", "r": 120 | "rx": 120, "ry": 80, "rot": 0, "satellites": 3, "satSize": [0.4, 0.62], "satReach": [0.55, 0.85], "roughness": 0.38, "octaves": 4, "n": 56, "seed": 9 }`

A main blob (radii `rx` and `ry`, or `r` for a round one, turned by `rot`) plus `satellites` smaller blobs (0 to 12), united. The outline noise is `roughness` (0 to 0.7, default 0.38) with `octaves` (1 to 5, default 4) layers and `n` vertices on the main blob. Satellite size is `satSize` x the main radii, its centre lies at `satReach` x the radii in a random
direction, so it overlaps the main blob: usually one piece. **One shape = one rock group**: this is how to get a DENSE rocky look without breaking the 75 unit gap
between obstacles (the gap is between shapes, not inside one). A shape-level `seed` pins the outline.

```json
{ "type": "massif", "cx": 1400, "cy": -700, "rx": 170, "ry": 120, "rot": 20, "satellites": 3, "seed": 9 }
```

## `ragged`

`{ "type": "ragged", "of": SHAPE, "amp": 50, "scale": 180, "octaves": 2, "maxVertices": 240, "seed": 4 }`

The organic version of ANY shape (`of`): every ring (outer and holes) is resampled and moved along its outline normal (outward of the filled region) by
`amp` x noise(position / `scale`) summed over `octaves` layers (1 to 4, default 2), overlaps are repaired and the result is finished. `scale` defaults to 4 x amp. Two ragged shapes with the same `seed`
deform consistently. Use it on camp outlines, biome outlines and halos:
`{ "type": "ragged", "of": { "type": "offset", "of": "@Camp.outline", "delta": 70 }, "amp": 20 }`. A ring with more than `maxVertices` vertices is simplified
to fit. A source too thin to survive (narrower than 2.4 units) is `OPS-008`.

## `irregular`

`{ "type": "irregular", "of": SHAPE, "scale": 400, "edge": 0, "centre": 1.5, "threshold": 0.5, "reach": 600, "octaves": 3, "resolution": 50, "smooth": 2, "seed": 4 }`

An IRREGULAR ZONE inside the outline of any shape (`of`: a swamp, a clearing, a biome): for every point of the shape, `distance` = how far it is from the outline and
`w` = smoothstep(0, `reach`, distance) (0 at the outline, 1 from `reach` in). The strength is `edge` + (`centre` - `edge`) x `w`, the value is the noise (the fbm of position / `scale`,
stretched so that its 5th percentile is 0 and its 95th is 1) x the strength, and the zone is where the value is at least `threshold` (the tolerance). The border of that mask
(marching squares on a grid of `resolution`, rounded by `smooth` rounds of corner cutting) is the polygon: a mass of merged noise bubbles that follows the shape.

| param | default | |
|---|---|---|
| `scale` | 20 % of the shape's width | size of the noise blobs |
| `edge` | 0 | strength at the outline: 0 keeps the zone off the outline (a margin of the width of the ramp), a value at or over `threshold` lets the noise reach it |
| `centre` | 1.5 | strength from `reach` in: 1 with `threshold` 0.5 makes about half of the middle a zone, 2 nearly all of it |
| `threshold` | 0.5 | the tolerance |
| `reach` | 60 % of the deepest point | how far in the strength grows from `edge` to `centre` |
| `resolution` | scale / 8 (at most 260 cells a side) | the grid step |
| `smooth` | 2 | corner cutting rounds (0 = the angular grid contour) |

A pure function of the position and the seed: two irregular shapes of one shape with the same `seed` and `scale` agree (the zone and its shore). The result lies inside `of`. A shape in which nothing
reaches the threshold is `OPS-008`. Use it as the water of a swamp, the mud of a marsh, a patchy meadow: `{ "op": "colorZone.add", "color": "#3d6f7c", "shape": { "type": "irregular", "of": "@marsh.outline", "centre": 1 } }`.

## `sector`

`{ "type": "sector", "at": [x, y] | "cx", "cy", "r0": 0, "r1": 2000, "from": 225, "to": 315 }`

A filled wedge (`r0` 0) or an annular sector. Plain geometry, no noise: the arcs are sampled about every 40 units. A span of 360 or more is the full disc
(a ring when `r0` > 0). Use it for compass quarters (a `boolean` `intersect` with the territory) and as the search window of a placement op.

```json
{ "type": "boolean", "op": "intersect", "a": [{ "type": "territory" }], "b": [{ "type": "sector", "at": "@spawn", "r1": 5000, "from": 225, "to": 315 }] }
```

## `circle`

`{ "type": "circle", "at": [x, y] | "cx", "cy", "r": 120, "r2": 80, "rot": 30, "from": 0, "to": 360, "mode": "pie", "inner": 100, "step": 9 }`

A **drawn** shape (the opposite of the organic ones): a circle, an oval, a sector, a D shape or a curved band, flattened into a polygon, in world units. `r` is the
radius (the x radius of an oval), `r2` the optional y radius (an oval), `rot` turns the whole oval in degrees. `from` and `to` are **parametric** angles in degrees, screen
style: `0` = east, `90` = south, clockwise positive (the angle of the point on the unit circle before the oval is stretched and turned). The sweep is `to - from`,
**signed**, at most 360 and not 0: `270 -> 90` goes the other way round (north, west, south), `270 -> 450` goes north, east, south. Give `from` and `to` together; without them the
shape is the full circle (0 to 360). `mode` says how the arc is closed:

| `mode` | the shape |
|---|---|
| `pie` (default) | a sector closed through the centre; a full sweep is the plain disc or oval |
| `chord` | a D shape closed by the straight chord (an apse, a dome end); a full sweep is the disc |
| `band` | a curved band between `inner` and `r` (0 < `inner` < `r`; an oval band shrinks BOTH radii by `r - inner`); the sweep must be below 360 |

`step` is the largest angle per segment (default 9, 0.1 to 90). The ring is clockwise on screen and its coordinates stay unrounded until the emit layer rounds them to
whole numbers. A ring that has more than 240 vertices after rounding (neighbouring duplicates dropped) is `OPS-165`, and the hint names the smallest `step` that fits; one that
collapses to fewer than 3 vertices is `OPS-166`. A full ring (a band of 360 degrees) has no single outline: use two bands, or the ring of an `arc`.

```json
{ "type": "circle", "at": [-60, -540], "r": 160, "from": 270, "to": 450, "mode": "chord" }
```

## `contour`

`{ "type": "contour", "path": [ { "line": [x, y] }, { "arc": { "c": [x, y] | "at": [x, y], "r": 60, "r2": 40, "rot": 0, "from": 180, "to": 270, "step": 9 } }, ... ] }`

A closed outline chained from corners and arcs, in world units. `path` is a list of elements in order: `{ "line": point }` is a corner, `{ "arc": {...} }` contributes just its
curve from `from` to `to` inclusive (`c` or `at` is the centre, `r`, `r2`, `rot`, `from`, `to`, `step` mean what they mean in `circle`; there is no `mode` and no `inner` in a path).
Consecutive elements are joined by straight edges and the last point closes to the first. A **rounded rectangle** is four quarter arcs; a **pointed (ogive) end** is two arcs of
different centres that meet at a point. The ring is clockwise on screen whichever way it was drawn, the budget is that of `circle` (`OPS-165`, `OPS-166`), and an outline
that crosses itself is not refused here: the emit layer repairs it (`OPS-181` says when area was lost).

```json
{ "type": "contour", "path": [
  { "arc": { "c": [-150, -90], "r": 60, "from": 180, "to": 270 } }, { "arc": { "c": [150, -90], "r": 60, "from": 270, "to": 360 } },
  { "arc": { "c": [150, 90], "r": 60, "from": 0, "to": 90 } },      { "arc": { "c": [-150, 90], "r": 60, "from": 90, "to": 180 } } ] }
```

## Diagnostic codes

| code | level | meaning |
|---|---|---|
| `OPS-022` | error | `camp.place` found no position for a camp (raised by the camp op; the message lists what rejected the candidates) |
| `OPS-160` | warn | `scatter` placed fewer instances than requested (see README.scatter.md) |
| `OPS-161` | warn | a clearance below the minimum corridor 75 was asked for (README.scatter.md) |
| `OPS-162` | warn | `scatter` stopped at the obstacle / batch budget (README.scatter.md) |
| `OPS-163` | warn | an `arc` gate is narrower than the minimum corridor 75; built as asked |
| `OPS-164` | error | an `arc` gate cannot be placed: its `cross` misses the circle, a `toward` is the centre, or the gates leave nothing of the arc |
| `OPS-165` | error | a `circle` or `contour` ring has more than 240 vertices after rounding (the hint names the `step` that fits) |
| `OPS-166` | error | a `circle` or `contour` ring collapses to fewer than 3 distinct vertices when rounded to whole numbers |

The shapes also raise the core codes `OPS-006` (a bad ShapeSpec), `OPS-008` (resolved to nothing: a window that misses the edge, a source too thin),
`OPS-001` (a path with fewer than 2 distinct points) and `OPS-017` (an `edgeBand` without a territory).

## Example: relief around a camp and along the edge

A batch that applies as it stands (the road and the camp ground are there so the gates have something to cross):

```json
{ "version": 1, "map": "demo", "label": "relief example", "seed": 1, "ops": [
  { "op": "colorZone.add", "as": "wash", "shape": { "type": "territory" }, "color": "#6f8a45", "name": "Ground wash" },
  { "op": "spawn.set", "as": "spawn", "at": [-150, 1380] },
  { "op": "road.add", "as": "road-main", "path": [[-150, 1380], [-100, 700], [100, 100], [-300, -250], [-600, -900]], "width": 44, "color": "#b59b6a", "smooth": true },
  { "op": "road.add", "as": "road-east", "path": [[100, 100], [700, 80], [1400, 150], [1900, 100]], "width": 44, "color": "#b59b6a", "smooth": true },
  { "op": "polygon.add", "as": "ring", "color": "#6a6054", "kind": "Cliff",
    "shape": { "type": "arc", "at": [0, 150], "r": 800, "width": 150, "gates": [ { "cross": "@road-main" }, { "cross": "@road-east" }, { "deg": 220, "width": 120 } ], "seed": 5 } },
  { "op": "polygon.add", "as": "crescent", "color": "#5f564b", "kind": "Cliff",
    "shape": { "type": "arc", "at": [-950, -1000], "r": 430, "width": 120, "from": 190, "to": 340, "taper": 0.8 } },
  { "op": "polygon.add", "as": "belt-n", "color": "#5f564b", "kind": "Cliff", "shape": { "type": "edgeBand", "depth": 110, "window": { "from": 215, "to": 335, "feather": 12 } } },
  { "op": "polygon.add", "as": "spur", "color": "#6a6054", "kind": "Cliff", "shape": { "type": "ridge", "path": [[-1850, -150], [-1500, 250], [-1250, 700], [-1250, 1100]], "width": 150, "waver": 0.4, "seed": 14 } },
  { "op": "polygon.add", "as": "tor", "color": "#6a6054", "kind": "Cliff", "shape": { "type": "massif", "cx": 1000, "cy": 1200, "rx": 140, "ry": 110, "rot": -30, "satellites": 4, "seed": 12 } },
  { "op": "colorZone.add", "as": "quarter", "color": "#7f9a52", "shape": { "type": "sector", "at": [0, 150], "r0": 900, "r1": 1500, "from": 20, "to": 70 } },
  { "op": "polygon.add", "as": "chapel", "color": "#816b48", "kind": "Building",
    "shape": { "type": "contour", "path": [ { "line": [900, -1300] }, { "line": [1060, -1300] }, { "arc": { "c": [1060, -1240], "r": 60, "from": 270, "to": 450 } }, { "line": [900, -1180] } ] } },
  { "op": "polygon.add", "as": "tower", "color": "#7b7468", "kind": "Building", "shape": { "type": "circle", "at": [1300, -1240], "r": 70 } },
  { "op": "colorZone.add", "as": "arena", "color": "#a58f66", "shape": { "type": "circle", "at": [-600, 900], "r": 260, "r2": 180, "rot": 25 } }
] }
```

Apply it on a map made with `init demo --territory blob:4000x4000:seed=7`, then `preview demo` to look at it.
