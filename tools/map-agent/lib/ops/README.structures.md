# Ops: structures (README.structures.md)

Walls, fences, rooms, corridors, buildings and the walled settlement. Read `README.md` first (features, `as`, replace-by-tag, references, selectors) and
`README.features.md` (the feature tree, roles, obstacle flags); this file documents `wall.add`, `fence.add`, `room.add`, `corridor.add`, `building.add` and
`settlement.add`, the diagnostic codes `OPS-120` .. `OPS-134`, and the gap guard that runs after every op.

Every number below was measured on the real engine (`tools/map-agent/tests/ops/structures/`).

## What you get, in one paragraph

You say *where* (a path, an outline, a centre) and *what* (thickness, gaps, a name); the op builds hole-free obstacle polygons (or grids) with exactly the
openings you asked for, names the gates and doors as points, stamps every piece with a **role** so you can refer to it later (`"@ashen.gates"`,
`"@maren-house.entrance"`), and makes one **feature** (replaced in place when you apply the batch again). A gate is never narrower than you wrote it, a house door
is 75 wide by default, and `validate` finds no `reach.*`, `obst.sealed_gap` or `geom.*` finding on any of these ops' output.

## Conventions shared by all of them

| | |
|---|---|
| angles | degrees, clockwise on screen, 0 = east, 90 = south. Compass words `N NE E SE S SW W NW` = 270 315 0 45 90 135 180 225 |
| a **gap** | an opening of a wall or fence (a gate, a door): measured **between the wall faces**, default width **90**, minimum corridor **75** |
| gap widening | a requested gap is cut `1.5` wider (rounding to whole numbers can take 1.4 off a diagonal wall); then the **finished geometry is measured**: the distance between the faces, and the corridor the navmesh keeps once it pads the obstacles with miter joins (a corner pointing into the opening takes up to 4 units more than a flat face), and an opening that came out narrower is widened and rebuilt. The clear width is **never under what you asked** (the 75 minimum is kept for the navmesh too); measured on the emitted polygons it is 0 to 6 units over |
| gap on a corner | a gap that would sit on a sharp corner (30 degrees or more) is moved along the wall past it (info `OPS-133`) |
| gap narrower than 75 | built as asked, warned (`OPS-122`); `validate` reports it too (`reach.narrow_passage`) |
| names | gate, door, building and home point names are **contract names**: unique, and the name lock applies. Dropping or renaming one on a re-apply needs `"confirmRename": true` (`OPS-013`) |
| roles | every piece carries an inert `role` (below); `"@<as>.<role>"` (plural allowed) is a reference, `{"tag":"<as>","has":{"role":"gate"}}` a selector |
| flags | walls, rooms, corridors and buildings carry **no obstacle flags**; `wall.add` and `fence.add` accept the flags explicitly; a fence is `shootThrough: true` by default (shots and sight pass it; it still stops walking) |
| the look | `wall.add`, `fence.add`, `room.add` and `corridor.add` take `heightCm` (the drawn height in whole centimetres, 1..5000; left out = the default of the kind: Wall 350, Fence 120, Building 500) and `drawnOnly` (a picture that blocks nothing); `color` is the final colour of the mass; `wall.add` `towers` and `fence.add` `posts` may carry their own `heightCm` (separate taller masses). `kind` makes the drawing: `Wall` (the default) is a dark band, `Building` a roof tone |
| tree | an op with an `as` is one feature; composites make **parts** (child features `<as>~<part>`), so changing the number of gates never re-labels the ids of the walls |
| polygons | strokes are polygons by default (exact gaps); `wall.add` takes `"emit": "rects"` for one rotated rect per straight stretch |
| limits | every polygon is simple, clockwise, whole numbers, at most 240 vertices (pieces that would exceed it are cut with a 1-unit overlap) |

Batch order (the visibility rule of `README.md`): **structures first**, then points and roads, then camps, then scatter. An op sees only what is above it.

### Roles

| role | on |
|---|---|
| `wall` | the pieces of `wall.add`, `settlement.add` |
| `fence` | the pieces of `fence.add` |
| `room` | the walls of `room.add` |
| `corridor` | the walls of `corridor.add` |
| `gate` | the Gate points of named gaps of walls, fences and settlements |
| `door` | the Door points of named doors of `room.add` |
| `tower` | decorative Tower points (`towers.marker`) |
| `building` | the grid (or solid block) of a building |
| `ruin` | the grid of a building with `ruin` |
| `floor` | floor paint of buildings, rooms, corridors |
| `interior`, `entrance` | the `<name> Interior` / `<name> Entrance` points of a building |
| `ground`, `plaza`, `street` | settlement paint (the plaza zone, when asked for, is role `plaza` too) |

GateGuard posts and Home points carry no role (a guard post must not move the mean of `"@x.gates"`).

## `wall.add`

A wall along an **open path** or around a **closed outline**, with gaps, optional towers, optional named gate points. A ring wall (a circle of palisade, an octagon
keep) is a wall with a `regular` or `ellipse` outline and gaps by `angle`: there is no separate op.

| param | default | |
|---|---|---|
| `path` / `outline` | exactly one | `path`: at least 2 points (refs allowed). `outline`: any ShapeSpec; its outer ring is the centre line (one connected area, no holes: `OPS-121`) |
| `smooth` | off | `true` or `{tension, step}`: a curve through the control points (joins become `round`) |
| `thickness` | 25 | 4 to 200 (walls are 20-35) |
| `join` | `miter` | `miter`, `round`, `square` |
| `gaps` | none | see below |
| `towers` | none | `{ corners, gates, every, size, shape, marker, minTurn }` (below) |
| `origin` | centroid | centre of the rays of `dir` / `angle` gaps (outline only) |
| `kind`, `color`, `name` | `Wall`, `#7b7468`, `Wall` | of the pieces |
| `emit` | `polygons` | `rects`: one rotated rect per straight stretch (whole-degree rotation; not with `smooth`, `towers`, `order`) |
| `invisible`, `passable`, `shootThrough` | none | the obstacle flags (`README.features.md`) |
| `extra`, `order`, `confirmRename`, `parent` | | as everywhere (`order` applies to the polygons) |

**Gaps.** Each gap is `{ <position>, width: 90, name?, kind?: "Gate", guards?: 0 }`, with **exactly one** position key:

| key | meaning |
|---|---|
| `dist` | arc length from the start of the path (an outline starts at its first vertex) |
| `t` | fraction 0..1 of the length |
| `near` | the wall point nearest to a point (`[x, y]`, `"@Spawn"`, ...) |
| `dir` | compass word: the ray from the centre of the outline leaves through the wall there (the **outermost** crossing); outline only |
| `angle` | the same in degrees; outline only |
| `edge`, `along` | the edge between control points `edge` and `edge + 1`, `along` 0..1 (default 0.5) |

A `name` makes a point of kind `Gate` (role `gate`) at the centre of the opening, in the child feature `<as>~gates`. **`guards`** (0, 1 or 2) adds `GateGuard` posts outside the
wall (60 outward, 40 beyond the opening, the editor's convention), named `<gate> Guard 1`, `<gate> Guard 2`: the server spawns one guard NPC **per `GateGuard` point for every
Guard NPC template of the map**, so guards exist only when you ask (info `OPS-130`). On an open path "outward" is the left of the direction of travel.

**Towers.** `corners` (every bend of at least `minTurn` degrees, default 25), `gates` (one on each side of every opening, flush with it, never inside), `every` (a tower every N units), `size`
(default twice the thickness), `shape` `square` or `round`, `marker: true` also makes decorative `Tower` points (`<name> Tower N`, role `tower`).

```json
{ "version": 1, "map": "demo", "label": "keep", "seed": 7, "ops": [
  { "op": "wall.add", "as": "keep", "outline": { "type": "regular", "at": [0, 150], "r": 420, "sides": 8, "rot": 22.5 },
    "thickness": 25, "color": "#7b7468",
    "gaps": [ { "dir": "S", "width": 90, "name": "Keep South Gate", "guards": 2 }, { "dir": "N", "width": 90 } ],
    "towers": { "corners": true, "gates": true, "size": 52 } },
  { "op": "wall.add", "as": "dyke", "path": [[-1500, -600], [-1100, -800], [-700, -600], [-300, -1000]], "thickness": 30,
    "gaps": [ { "t": 0.5, "width": 90, "name": "Dyke Gap" } ] }
] }
```

**Heights, colours, doors (the parchment look).** `thickness` 27-40 for a town wall; `color` and `heightCm` are the final colour and the height of the mass (wall 400, gate towers 600; `towers.heightCm`
makes the towers separate, taller masses). A gap is both the collision opening and the notch in the picture: no hole is needed for a gate. A ring of `kind: "Building"` (thickness 40-60, a `gaps` entry
100 wide for the door, `color`, `heightCm` 450-650) is an enterable house whose picture and collision agree; give it a floor with a `hole.add` of the interior size plus 5 units (`role: "room"`,
a colour at `depthCm` 0). A wall of another height than the buildings it touches stays a separate mass (same height touching = one mass). Holes cut the picture only: see `README.look.md`.

## `fence.add`

The wall builder with a thin rail and post bumps: a few polygons, kind `Fence`, role `fence`, `shootThrough: true` by default.

`path` / `outline`, `smooth`, `origin`, `gaps` (flush posts on both sides of every gap, so a 100 gate is 100 clear) and the markers are as in `wall.add`. `rail` 2..40 (default 6) is the
thickness; `posts` is `false` (a bare rail) or `{ "size": 6..60 (14), "spacing": 30..400 (60) }`; `color` `#7a5a38`, `kind` `Fence`, `name` `Fence`. `shootThrough: false` removes the flag,
`invisible` and `passable` are accepted. The fence stops walking like a wall; with `shootThrough` (the default) it is left out of the line-of-sight layer of the server file, so aimed skills and sight pass it. `shootThrough: false` makes it as opaque as a wall.

```json
{ "op": "fence.add", "as": "paddock", "path": [[-1500, 900], [-1100, 960], [-700, 940], [-500, 820]], "smooth": true,
  "gaps": [ { "t": 0.5, "width": 100, "name": "Paddock Gate" } ] }
```

## `room.add`

A walled rectangle (any rotation) with doors on chosen sides and a floor. `at` or `cx`+`cy`, `w` and `h` (the **outer** size), `rot` (any degrees, not only whole), `thickness` (25).

`doors` is a list of `{ side: "N"|"E"|"S"|"W", offset: 0, width: 90, name? }`: the side is the side of the room **before** the rotation (N = local top), `offset` the distance of the door centre
from the middle of the side (positive = clockwise). A named door is a point of kind `Door` (role `door`). A door that does not fit its side is `OPS-128` (the hint says how wide it may be).
`floor` is `{ "color" }` (default `#6b5a45`) or `false`: the floor is the colour zone `<name> Floor` (role `floor`). The walls are role `room`, name `Room`.

```json
{ "op": "room.add", "as": "hall", "at": [600, -300], "w": 420, "h": 300, "rot": 12,
  "doors": [ { "side": "S", "width": 90 }, { "side": "E", "offset": -40, "width": 90, "name": "Hall East Door" } ], "floor": { "color": "#6b5a45" } }
```

A room has no game points. For a house with an entrance, an interior and a home, use `building.add`.

## `corridor.add`

Two walls along a `path` around a clear lane: `width` is the **clear** lane (default 110), `wall` the thickness of each wall (25), `ends`: `"open"` (default), `"closed"` or
`{ "start", "end" }`. A closed end gets an end wall; an open end is cut straight through. `smooth`, `floor` (`{color}`, off by default), `color`, `kind`, `name` (`Corridor`).
Roles `corridor` and `floor`. A lane narrower than 75 is built as asked and warned (`OPS-122`).

```json
{ "op": "corridor.add", "as": "gully", "path": [[-1500, 1300], [-1100, 1250], [-800, 1400]], "width": 110, "wall": 25, "ends": { "start": "open", "end": "closed" } }
```

## `building.add`

A house as a MapModel **grid** (cells of 25): the perimeter is wall, the doorway is `door.width` (default **75 = 3 cells**) in the middle of the **front**, and `face` turns the front. The client draws each wall cell as its own small mass with no design colour or height: for the drawn buildings of a parchment map use `polygon.add` and `wall.add` rings (above) and place `Entrance` / `Interior` / `Home` with `point.add` / `home.set`.

| param | default | |
|---|---|---|
| `name` | required | derives `<name> Interior`, `<name> Entrance`, `<name> Floor` |
| `at` / `cx`+`cy` | required | the centre |
| `size` or `w` + `h` | 175 | outer size, snapped to whole cells **with the parity that centres the door** (info `OPS-125`: 200 becomes 225) |
| `door` | `{ width: 75 }` | rounded **up** to whole cells (60 becomes 75, 80 becomes 100); under 75 is built as asked and warned (`OPS-122`) |
| `face` | `S` | a compass word, degrees, a point or an `"@ref"` (the building turns to face it); `rot` is the raw whole-degree rotation instead (0 = door to the north) |
| `cellSize` | 25 | 20..50 |
| `wallColor`, `floor` | `#8b7d6b`, `{ color: "#7a5230" }` | `floor: false` paints none |
| `points` | `{ interior: true, entrance: true, margin: 30 }` | which markers exist and how far outside the door the entrance stands |
| `ruin` | off | `{ breaches: 2, runCells: 3 }`: openings broken into the three sides without the door (runs of at least 3 cells = 75, never on a corner); role `ruin`, no floor unless asked |
| `ruinSeed` | | pins the ruin pattern independently of the seeds |
| `enterable` | true | `false`: a solid block (one rotated rect), no door, no points |
| `home` | none | `{ npc, at: "entrance" \| "interior" }`: also creates `"<npc> Home"` (kind `Home`) there. **There is no default**: a building never places an NPC home unless asked |
| `confirmRename`, `extra`, `order`, `parent` | | as everywhere (`order` applies to the floor) |

A **full house is 175 x 175 (7 x 7 cells)**. Smaller sizes are **open huts**: a 75 door leaves only corner stubs of wall (a 5 x 5 house is a "U"), and the op warns (`OPS-127`).
A size that cannot hold the door at all is `OPS-124` and the message names the smallest that does (5 columns for a 75 door). Doors, ruin breaches and the entrance margin are measured
so that the straight way from the entrance to the interior is open at every rotation (tested for all of them).

Refer to the parts by role (`"@maren-house.entrance"`, `"@maren-house.interior"`) or by exact name (`"@Elder Maren's House Entrance"`). The pilot's hut ruin is one op:

```json
{ "op": "building.add", "as": "burners-hut", "name": "Burners' Hut Ruin", "at": [190, -215], "w": 250, "h": 175, "face": 20, "ruin": { "breaches": 2 }, "floor": false }
```

## `settlement.add`

A walled hamlet in one go: **one feature** made of parts, replaced in place when you apply the batch again.

```
ashen                       the feature (a container: no shapes of its own)
  ashen~ground              the ground paint inside the wall                (role ground)
  ashen~streets             paint strips gate -> plaza                      (street)
  ashen~plaza               the plaza paint (+ the zone, only when named)   (plaza)
  ashen~lanes               paint from a door to the street or plaza        (street)
  ashen~walls               the wall pieces                                 (wall)
  ashen~gates               the Gate points (+ GateGuard posts if asked)    (gate)
  ashen~towers              Tower markers, when towers.marker
  ashen~houses              container
    ashen~houses~elder-marens-house    one part per building: floor, grid, Interior, Entrance, Home
    ashen~houses~torvins-smithy
```

**The size is yours to give**: `radius` (a seeded blob outline around `at`, about 2 x radius across; `roughness` 0..0.3 default 0.12, `outlineSeed` pins it), or `rx` + `ry`, or any `outline`
(then `at` is optional: the centre of the plaza and the rays of `dir` gates, default the centroid). `smooth` makes the wall a curve.

| param | default | |
|---|---|---|
| `name` | required | prefix of every derived name |
| `buildings` | none | `[{ name?, size / w + h, door, floor, ruin, home, wallColor, points, enterable, at?, face? ... }]` as `building.add`; default name `<name> House N`; `at` pins a building (then `face` / `rot` may too) |
| `wall` | `{ thickness: 25, color, towers }` | `false`: an open village (no walls, no gates, no streets) |
| `gates` | one south gate | the gaps of `wall.add`; a gate without a name gets `<name> South Gate` (compass) or `<name> Gate N` |
| `plaza` | `{ r: 90, color: "#d8c398" }` | `false` or `{ r (30..600), color, at, zone }`: **paint**; a plaza **zone** (kind `Plaza`) exists only when `zone` names it |
| `ground`, `streets`, `lanes` | on | `false` or `{ color, width }` |
| `layout` | `{ wallClearance: 78, buildingGap: 78, plazaMargin: 10, laneWidth: 80, streetClear: 90 }` | none of the clearances may go under 76 |
| `layoutSeed` | | pins the layout |
| `onFail` | `error` | `skip`: build the buildings that fit and warn for the others (`OPS-134`) |

**The layout.** Every footprint lies inside the wall with 78 units of clear ground to the wall, to the other buildings, to the plaza and to the streets; every door faces the nearest of the plaza
edge, a street (a 90-wide strip from every gate to the plaza) or the lane of an earlier building, over a clear lane 80 wide. The buildings are placed in the order you give them, so adding a
building at the end never moves the others. By construction the doors, the gates and the entrances are reachable (`validate` finds nothing; tested over seeds and sizes).

**When they do not fit the op refuses** (`OPS-126`), names the building and the clutter around it, and says **which radius would fit** (found with the same layout, then verified with the real one):

> ops[1] settlement.add: 3 of 3 building(s) do not fit inside the wall with 78 units of clear street between them and 78 to the wall: ...; A radius of about 500 would fit all 3 buildings (now 300).

Rule of thumb (houses of 175 with a plaza of 90 and one gate; half of the seeds fit at the first figure, all of them at the second):

| houses | 175 x 175 | 225 x 225 |
|---|---|---|
| 3 | radius 450 - 475 | 525 - 600 |
| 4 | 475 - 550 | 575 - 650 |
| 5 | 550 - 625 | 675 - 775 |
| 6 | 625 - 750 | 900 - 1050 |
| 8 | 925 - 1150 | about 1300 |

A radius of 500 is a wall about 900 to 1100 across. The layout runs in 10 to 60 milliseconds; the refusal (with the search for the radius) in about a second.

**What it does not do:** it does not place NPC homes unless a building has `home`; it does not draw roads (start one at `"@<name> South Gate"`); it does not avoid obstacles that are already on the
map (build structures first); it makes no zones except a named plaza.

```json
{ "version": 1, "map": "demo", "label": "ashen hamlet", "seed": 7, "ops": [
  { "op": "spawn.set", "as": "spawn", "at": [0, 1450] },
  { "op": "settlement.add", "as": "ashen", "name": "Ashen Hamlet", "at": [0, 150], "radius": 500,
    "gates": [ { "dir": "S", "width": 90 } ], "plaza": { "r": 90, "color": "#d8c398" },
    "buildings": [ { "name": "Elder Maren's House", "size": 175 }, { "name": "Torvin's Smithy", "size": 175 }, { "name": "Ashen Longhouse", "size": 175 } ] },
  { "op": "road.add", "as": "gate-road", "name": "Spawn road", "path": ["@Spawn", [0, 1000], "@Ashen Hamlet South Gate"], "width": 60, "color": "#b59b6a", "smooth": true },
  { "op": "home.set", "as": "maren", "npc": "Elder Maren", "at": "@Elder Maren's House Entrance" },
  { "op": "home.set", "as": "torvin", "npc": "Smith Torvin", "at": "@Torvin's Smithy Entrance" }
] }
```

A second batch for the rest of the structures of a map (a fence, a room, a corridor, a hut ruin):

```json
{ "version": 1, "map": "demo", "label": "ruins and pens", "seed": 3, "ops": [
  { "op": "fence.add", "as": "pen", "outline": { "type": "ellipse", "at": [-1200, 900], "rx": 280, "ry": 180 },
    "gaps": [ { "dir": "N", "width": 90, "name": "Pen Gate" } ] },
  { "op": "room.add", "as": "hall", "at": [900, -900], "w": 420, "h": 300, "rot": 12,
    "doors": [ { "side": "S", "width": 90 }, { "side": "E", "offset": -40, "width": 90, "name": "Hall East Door" } ] },
  { "op": "corridor.add", "as": "gully", "path": [[-1500, 1500], [-1100, 1450], [-800, 1600]], "width": 110, "ends": { "start": "open", "end": "closed" } },
  { "op": "building.add", "as": "burners-hut", "name": "Burners' Hut Ruin", "at": [1300, 300], "w": 250, "h": 175, "face": 20, "ruin": { "breaches": 2 }, "floor": false }
] }
```

## The gap guard (after every op)

After every op that creates or moves obstacles (rects, polygons, grids) a guard looks, **locally** (a few milliseconds; it stays quiet for a bulk op of more than 150 shapes), at the
gaps the new obstacles leave to the ones around them, with the same detector as `validate`'s `obst.sealed_gap`. It reports only gaps **the op created**:

| code | level | |
|---|---|---|
| `OPS-131` | warn | a gap of at most twice the navmesh padding (20 for the default padding 10): looks open in a drawing, **sealed** in the navmesh. The message gives the real width, the position and the two neighbours (a solid decor prop counts as a neighbour, see `README.decor.md`) |
| `OPS-132` | info | a gap under the minimum corridor (74, so a legitimate 75 never trips it): passable but a squeeze; `validate` says `reach.narrow_passage` |

The guard looks twice: when the op runs, and again on the FINAL model of the batch. A gap is only reported when it is still there after the last op, so a template that the batch deletes two
ops later (`rect.add`, `shape.array`, `shape.delete`: the stone ring of the README) or a shape a later op moves away never produces a warning. The warning keeps its place among the diagnostics of the op
that raised it (`ops[i]`, and `ops[i].warning` in the result). The two neighbours in the message are the shapes that form THAT gap (the nearest of each side), not the first shapes of the merged
chain of obstacles they belong to.

It never fails an op: it is advice. The pilot map found six sealed gaps only by hand.

## Diagnostics

| code | level | |
|---|---|---|
| `OPS-120` | error | a gap cannot be placed: a ray that never meets the wall (the centre of the rays is outside the outline: pass `origin`), `dist` beyond the end, an `edge` that does not exist, or the wrong number of position keys |
| `OPS-121` | error | the path or outline is unusable: not longer than the thickness, an outline of several areas or with a hole, or gaps that leave no wall |
| `OPS-122` | warn | a gate, door, gap or corridor lane narrower than the minimum corridor (75): built as asked |
| `OPS-123` | warn | two gaps of one wall overlap and were merged |
| `OPS-124` | error | a building is too small for its door (the message names the smallest size that fits) |
| `OPS-125` | info | a building size or door was snapped to whole cells |
| `OPS-126` | error | the buildings do not fit the settlement; the message says which radius would |
| `OPS-127` | warn | a building under 175 x 175 is an open hut |
| `OPS-128` | error | a door of a room does not fit its side |
| `OPS-129` | info | fewer ruin breaches fit than requested |
| `OPS-130` | info | `GateGuard` posts were created (the server spawns a guard NPC for each, per Guard template) |
| `OPS-131` | warn | the gap guard: a sealed gap next to a new obstacle |
| `OPS-132` | info | the gap guard: a narrow gap next to a new obstacle |
| `OPS-133` | info | a gap was moved off a sharp corner, or its opening along the wall was widened by more than 8 units because the wall bends inside it (the clear width between the faces is still what you asked) |
| `OPS-134` | warn | a settlement slot did not fit and was skipped (`onFail: "skip"`) |

## Not modelled (on purpose)

Doors that open, `npc` labels and furniture. (A roof is a drawn mass: `polygon.add` with a `heightCm` and a `color`, `README.look.md`; a see-through barrier or fence is the `shootThrough` flag.)
