# Ops: water, barrier and road routing (README.water.md)

Four ops: `lake.add`, `river.add`, `barrier.add` and `road.route`. This file is read by the README sync tests (`tests/ops/registry.test.js` reads every
`README*.md` of `lib/ops`) and its JSON batches are applied by `tests/ops/water/readme.test.js`. Conventions, `ctx`, parts and codes of every op are in
`README.md`, `README.features.md` and `tools/map-agent/R2_PLUMBING.md`.

## 1. The idea: water is paint, blocking is a separate thing

`lake.add` and `river.add` make **ground paint only**: colour zones for the shore, the water, depth rings, banks, islands, fords and bridge decks. They add **no
obstacle**: a player walks across painted water as if it were grass.

What blocks is a separate kind of obstacle, an **invisible barrier**: `barrier.add` lays obstacle polygons over the water (`"@mirror-lake.water"`,
`"@ashen-river.water"`). They carry `invisible: true`, so `compile` leaves them out of `<id>.client.json` (nothing is drawn by any client) and keeps them in
`<id>.server.geojson` (they stop walking: holes in the navmesh). A barrier is `shootThrough` by default, so it is left out of the line-of-sight layer: shots and aimed skills
pass over the water (`shootThrough: false` stops them too); `passable` would let you walk through it. Every `barrier.add` says what it does once (`OPS-141`, info).

A narrow stream can stay paint only (walkable, no barrier). A wide river or a lake gets a barrier, and the **crossings** (fords and bridges) keep it open.

Batch order (the world-first rule of `README.md`, applied to water):

1. `lake.add` / `river.add` (they define the paint and the crossings),
2. `barrier.add` right after (it reads their paint),
3. `spawn.set` and the points,
4. `road.route` (it goes around the barrier and through its openings: it sees only what is ABOVE it).

## 2. `lake.add`

A lake from any ShapeSpec outline (`blob`, `ellipse`, `ragged`, `points`, a `ref` of a zone ...). Painter order inside the feature, bottom to top: the shore (the outline
grown by `shore.width`), the water, depth rings (the outline shrunk by k x `step`, each a darker blue; nested discs, one colour zone per ring), islands, crossings.

| param | default | meaning |
|---|---|---|
| `shape` | required | the lake outline (ShapeSpec) |
| `name` | `"Lake"` | base of every derived name (`Lake Shore`, `Lake Water`, `Lake Deep 1`, `Lake Island`, `Lake Ford`) |
| `water` | `{ color: "#3f7fb0", deep: { steps: 3, step: 55, darken: 0.14 } }` | `deep: false` = flat water; a ring is `darken x k` darker (towards dark navy); a small lake simply has fewer rings |
| `shore` | `{ width: 60, color: "#cdbb8a" }` | `false` = none |
| `islands` | `[]` | `[{ shape, color?, name? }]`: paint above the water (a barrier over `@lake.water` covers them: free them with `cut: ["@lake.island"]`) |
| `crossings` | `[]` | `[{ kind: "ford"\|"bridge", from, to, width: 90, name?, marker: true, color? }]`: a straight strip between two points |
| `confirmRename` | false | allow a re-run to drop or rename crossing markers |
| `extra`, `order`, `parent` | | as for every creating op (`order` applies to the colour zones) |

**Crossings.** A crossing is a strip of paint (ford: lighter water; bridge: brown deck) **and** the opening a barrier keeps free. Its length along the walk is `width`
(+ 1: whole-number rounding can never leave the opening under the request; use at least 75, the minimum corridor, else `OPS-144`). It makes a marker point (kind
`Ford` / `Bridge`, role `crossing`) at its middle unless `marker: false`. The name is `<name> Ford`, `<name> Ford 2` ... numbered among the unnamed ones of the kind,
or the `name` you give. **Names are locked after the first apply** (a re-run that drops or renames one needs `confirmRename: true`, `OPS-013`); give a crossing a `name`
if crossings may be inserted before it.

**Tree and ids.** The feature `mirror-lake` has the children `mirror-lake~shore`, `~water`, `~islands` and `~crossings~<label>` (label: `ford1`, `bridge1` ... or the
slug of the name), so changing the number of crossings never re-labels the ids of the water: 1 -> 3 -> 0 crossings gives creations and deletions only.

**Roles** (`"@mirror-lake.water"`, `"@mirror-lake.deeps"` ...): `shore` `water` `deep` `island` `ford` `bridge` (paint) and `crossing` (the marker points).

```json
{ "version": 1, "map": "demo", "label": "lake example", "seed": 1, "ops": [
  { "op": "lake.add", "as": "mirror-lake", "name": "Mirror Lake",
    "shape": { "type": "blob", "at": [-1000, 500], "rx": 420, "ry": 300, "rot": 18, "roughness": 0.22, "seed": 3 },
    "islands": [ { "shape": { "type": "blob", "at": [-1040, 520], "rx": 70, "ry": 50, "seed": 9 } } ],
    "crossings": [ { "kind": "bridge", "from": [-1500, 500], "to": [-500, 500], "width": 90 } ] },
  { "op": "barrier.add", "as": "mirror-barrier", "shape": "@mirror-lake.water", "crossings": "@mirror-lake", "cut": [ "@mirror-lake.island" ] } ] }
```

## 3. `river.add`

A river along a smooth, optionally meandering centre line.

| param | default | meaning |
|---|---|---|
| `path` | required | control points (`[x, y]`, `{x, y}`, `"@ref"`), at least 2 |
| `smooth` | `true` | a curve through the control points (`{ tension, step }` allowed); `false` = straight segments |
| `meander` | off | `{ amplitude: 40, wavelength: 600 }`: bends the centre line sideways like a river; both ends stay where the path ends |
| `meanderSeed` | | pins the meander of THIS river absolutely (otherwise the op / batch `seed` re-roll it; ids never move) |
| `width` | required | clear water width |
| `bank` | `{ width: 45, color: "#b9a878" }` | `false` = none |
| `water` | `{ color: "#3f6f9a", deep: { share: 0.5, darken: 0.2 } }` | `deep: false` = no darker core |
| `crossings` | `[]` | `[{ kind, <t \| dist \| near \| road>, width: 90, name?, marker: true, color? }]` |
| `edge` | `"run-off"` | an end within 400 units of the territory edge is extended past it (no rounded end inside the map); `"none"` keeps the ends |
| `confirmRename`, `extra`, `order`, `parent` | | as for `lake.add` |

Painter order: bank strip (width + 2 x bank), water strip, the darker core, then the crossings. Everything is clipped to the territory (exactly; a river that leaves and
re-enters is drawn in every stretch inside, `OPS-152`) and cut into pieces of at most 240 vertices. A bend tighter than half the width warns once (`OPS-142`); an end that
stays inside the territory says so (`OPS-146`, info).

**Crossings.** A rectangle ACROSS the river at a position on the centre line: `t` (0..1 of the length of the river INSIDE the territory, from where it enters it: a path that starts far outside the map still has `t: 0.5` in the middle of what is seen), `dist` (the same, in world units), `near` (a point: its projection onto the river)
or `road` (an `"@road"`: where it crosses the river; `nth` picks a later crossing). It is `width` + 1 long along the flow and wide enough to cover water and banks. The paint (ford:
lighter water, bridge: deck) is the opening of the barrier. A crossing on a sharp bend warns (`OPS-143`), a narrow one (`OPS-144`), two that overlap (`OPS-145`), one outside the
territory (`OPS-153`) is skipped. Names, markers and name lock are as for lakes (`<river name> Ford`, `<river name> Bridge`).

**Tree.** `ashen-river~banks`, `ashen-river~water` (water and core), `ashen-river~crossings~<label>`. **Roles:** `bank` `water` `deep` `ford` `bridge` `crossing`.
`details` of the op: `length`, `stretches`, `ends`, a sampled `centreLine` and the `crossings` (name, kind, x, y, s, width, turn).

```json
{ "version": 1, "map": "demo", "label": "river example", "seed": 1, "ops": [
  { "op": "river.add", "as": "ashen-river", "name": "Ashen River",
    "path": [[-1900, -900], [-1000, -1100], [0, -950], [1000, -1150], [1900, -950]],
    "width": 130, "meander": { "amplitude": 60, "wavelength": 800 },
    "crossings": [ { "kind": "ford", "near": [-410, -1015], "width": 110 }, { "kind": "bridge", "near": [500, -1020], "width": 90, "name": "Ashen Bridge" } ] },
  { "op": "barrier.add", "as": "ashen-barrier", "shape": "@ashen-river.water", "crossings": "@ashen-river" },
  { "op": "spawn.set", "as": "spawn", "at": [0, 1450] },
  { "op": "point.add", "as": "north", "name": "North Marker", "kind": "POI", "at": [0, -1500] },
  { "op": "road.route", "as": "north-road", "name": "North road", "from": "@Spawn", "to": "@North Marker", "width": 56, "color": "#b59b6a", "via": [ "@Ashen Bridge" ] } ] }
```

## 4. `barrier.add`

The invisible barrier. The area is any ShapeSpec, usually the water paint of a lake or river (`"@ashen-river.water"`: the outline of the shapes with role `water`).

| param | default | meaning |
|---|---|---|
| `shape` | required | the area to block |
| `inset` | 4 | the area is shrunk by this much (the barrier edge sits just inside the painted edge) |
| `crossings` | none | feature(s) whose ford / bridge paint is the opening: `"@ashen-river"`, `["@ashen-river", "@mirror-lake"]` or a selector |
| `cut` | `[]` | further ShapeSpecs subtracted from the barrier (a hand-drawn opening, an island) |
| `name`, `kind`, `color` | `"Barrier"`, `"Barrier"`, `"#3b5f86"` | the colour only shows in the preview while the barrier is invisible |
| `invisible` | `true` | not drawn by any client (left out of `client.json`), kept in the server file; `false` = drawn like a wall |
| `shootThrough` / `passable` | `true` / `false` | shots and sight pass the barrier / you can walk through it (effective: the compile leaves the barrier out of the sight layer / the navmesh); only `true` is stored, so `passable` leaves no field |
| `clip` | `true` | clip to the territory shrunk by 2 (no obstacle outside, no `OPS-101`); `false` keeps what is outside |
| `sealEdge` | `true` | with `clip`: fill the wedges the barrier leaves against the territory edge where it meets it at a sharp angle (dead-end slivers thinner than the minimum corridor, `reach.thin_pocket`). A gap between two barrier pieces and an opening are never filled |
| `extra`, `order`, `parent` | | as for every creating op |

The result is **hole-free pieces of at most 240 vertices** (a long river is several), role `obstacle`. Every opening is a straight corridor of constant width, so the gap between the
two pieces is the crossing width (+ 1 rounding): validation finds no narrow passage at a crossing of 75 or more. A `crossings` reference that matches no ford or bridge leaves the
barrier closed and warns (`OPS-147`). One info per op: it says what the barrier does, it stops walking and shots pass unless `shootThrough: false` (`OPS-141`).

Without a crossing the barrier seals the map: validation reports the unreachable side at once (`reach.spawn_isolated`, `reach.point_unreachable`).

```json
{ "version": 1, "map": "demo", "label": "barrier example", "seed": 1, "ops": [
  { "op": "river.add", "as": "creek", "name": "Creek", "path": [[-1500, -500], [1500, -500]], "width": 100, "crossings": [ { "kind": "ford", "t": 0.5 } ] },
  { "op": "barrier.add", "as": "creek-barrier", "shape": "@creek.water", "crossings": "@creek", "inset": 4 } ] }
```

### The barrier travels with its river: `parent`

`river.add` / `lake.add` and the `barrier.add` over them are TWO features. As siblings they move independently: `shape.move "@ashen-river"` shifts the paint and the crossing markers and leaves
the blocking barrier behind (the pilot's surprise). Give the barrier the water it covers as its **parent** and it becomes a child feature of it (README.features.md, "adopted children"):

```json
{ "version": 1, "map": "demo", "label": "river with its barrier", "seed": 1, "ops": [
  { "op": "river.add", "as": "ashen-river", "name": "Ashen River",
    "path": [[-1900, -900], [-1000, -1100], [0, -950], [1000, -1150], [1900, -950]],
    "width": 130, "crossings": [ { "kind": "ford", "near": [-600, -1000], "width": 110 }, { "kind": "bridge", "near": [700, -1000], "width": 90, "name": "Ashen Bridge" } ] },
  { "op": "barrier.add", "as": "ashen-barrier", "parent": "@ashen-river", "shape": "@ashen-river.water", "crossings": "@ashen-river" } ] }
```

Now `apply demo --op '{"op":"shape.move","target":"@ashen-river","dx":0,"dy":60}'` moves the river paint, both markers AND every barrier piece by the same vector (the openings stay over the
ford and the bridge); `shape.rotate` turns them together around one pivot, `shape.duplicate` copies them, `shape.delete` removes the barrier with the river, and `query tags --tree` lists
`ashen-barrier` under `ashen-river`. Changing the river in the batch and applying again re-lays the barrier (it is an op of the batch like any other: same ids, same parent). An adopted child is
never re-made by another op alone: applying only the `river.add` (a single `--op`) replaces the river and leaves the old barrier where it was, attached but stale, so re-apply the batch.
Without `parent` nothing is shared, so name it whenever the barrier is meant to belong to one river or lake.

## 5. `road.route`

A road from A to B that goes AROUND the obstacles above it, drawn as an ordinary road feature (`road.path`, width, colour; like `road.add`).

| param | default | meaning |
|---|---|---|
| `from`, `to` | required | the ends: `[x, y]`, `{x, y}`, `"@Spawn"`, `"@Ashen Bridge"` ... |
| `via` | `[]` | stops in order (a crossing marker chooses the crossing, a gate chooses the gate) |
| `width`, `color` | both required | road width and colour |
| `feather`, `edge` | none | optional watercolour-edge tuning of the road (`feather` px 0..255, `edge` 0..1.2): every piece carries them; as `road.add`. Left out, the client picks them from the colour (a dirt road is about 56 / 1.0, `query <map> palette`) |
| `height`, `zoneOrder` | none | optional relief of the road (`height` cm -2000..2000, `zoneOrder` integer -1000..1000): every piece carries them; as `road.add` |
| `name`, `thin`, `extra`, `order`, `parent` | | as `road.add` |
| `margin` | 30 | clearance between the road centre line and every obstacle edge (10 of it is the navmesh padding) |
| `smooth` | `true` | smooth the path (`{ tension, step }` allowed); `false` = the taut path |
| `avoid` | `[]` | extra areas (ShapeSpecs) the road must stay out of (a camp, a field) |

How it works: the walkable area of the world as the op sees it (`ctx.visibleModel()`: only what is above it, so a re-apply gives the same road) is eroded by `margin - padding`, and the
route is the EXACT shortest path through it (the visibility-graph search `query path` uses). A leg that cannot keep the margin (a narrow door that is the only way) is routed with half of
it, then with none, and the op says so (`OPS-149`); a leg with no route at all is `OPS-148` (the hint says whether a wall or water separates the stops). A stop that is closer to an
obstacle than the margin joins the nearest free ground (`OPS-151`, info); a route more than 2.5 times the straight distance warns (`OPS-150`). The taut path is smoothed (a curve through its
corners, checked against the obstacles and for loops; less tension is tried, the taut path is the last resort). The centre line is whole numbers, a long road is cut into pieces of about 700 units
(several road shapes of one feature), and the result is deterministic. `details`: `length`, `straight`, `detour`, `legs`, the taut `waypoints`.

Validation: `road.crosses_obstacle` (`VAL-184`, warn, full level) reports a road centre line that touches or enters an obstacle (a wall, a water barrier): the picture promises a way
that does not exist. A routed road never does; a plain `road.add` through a barrier does.

```json
{ "version": 1, "map": "demo", "label": "route example", "seed": 1, "ops": [
  { "op": "rect.add", "as": "long-wall", "name": "Long Wall", "cx": 0, "cy": 0, "w": 1200, "h": 40, "color": "#7b7468" },
  { "op": "road.route", "as": "trail", "name": "Trail", "from": [0, 600], "to": [0, -600], "width": 40, "color": "#b59b6a", "margin": 30 } ] }
```

## 6. Roles, shape types, codes

Roles stamped (`ROLE_WORDS`): `shore` `water` `deep` `island` `bank` `ford` `bridge` `crossing` `obstacle`. This area registers no ShapeSpec type; lake outlines take
any type (`ragged`, from the shapes area, makes natural ones).

| code | level | what |
|---|---|---|
| `OPS-140` | error | a crossing cannot be placed (`road` position names no road or no crossing, `from` = `to`) |
| `OPS-141` | info | what a barrier does: it stops walking; shots pass unless `shootThrough: false` (once per op) |
| `OPS-142` | warn | the river bends tighter than half its width |
| `OPS-143` | warn | a crossing sits on a sharp bend: the straight opening will not follow the water |
| `OPS-144` | warn | a crossing is narrower than the minimum corridor 75 |
| `OPS-145` | warn | two crossings overlap: their openings are one wider opening |
| `OPS-146` | info | a river end stays inside the territory (a rounded end) |
| `OPS-147` | warn | the `crossings` reference of a barrier matches no ford or bridge shape |
| `OPS-148` | error | `road.route` found no route between two stops |
| `OPS-149` | warn | `road.route` could not keep the clearance everywhere (a narrow gap on the way) |
| `OPS-150` | warn | the routed road is much longer than the straight line (a detour) |
| `OPS-151` | info | a road stop is closer to an obstacle than the clearance allows: the road meets the nearest free ground |
| `OPS-152` | info | the river leaves the territory and comes back |
| `OPS-153` | warn | a crossing lies outside the territory: no paint, no opening, no marker |

The generic codes apply as usual: `OPS-013` (a crossing marker dropped or renamed without `confirmRename`), `OPS-010` (a name is taken), `OPS-017` (`road.route` needs the territory),
`OPS-101` / `OPS-102` (territory), `OPS-108` (an op that created nothing: a lake outside the map).
