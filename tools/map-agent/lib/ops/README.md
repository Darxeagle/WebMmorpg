# Placement ops (`apply`)

`apply` changes a map's working copy with a **batch of ops**: small, named, JSON-described edits such as "add a
zone from this shape", "draw a road along these points", "move that wall". It is the way an agent designs a map at
the data level. Everything is **transactional** (all ops or none, one undo step), **deterministic** (same batch on
the same base gives the same bytes) and **idempotent** (applying the same batch twice changes nothing the second
time).

The ops of each area are documented next to this file (`README.shapes.md`, `README.scatter.md`, `README.paint.md`, `README.camps.md`, `README.structures.md`, `README.water.md`, `README.features.md`, `README.decor.md`, `README.forest.md`, `README.bushes.md`, `README.look.md`); the quickstart that ties them together is `tools/map-agent/README.md`.

```
map-agent apply <map> <batch.json>            apply a batch file
map-agent apply <map> <batch.json> --dry-run  compute the diff, write nothing
map-agent apply <map> --op '{"op":"spawn.set","at":[0,0]}'   one op, no file
map-agent apply <map> --catalog               list every op with its required params and an example
map-agent apply <map> --describe zone.add     one op in full (description, params, example; add --schema for the JSON schema)
```

Over MCP (`tools/map-agent/mcp/`) the same command is the tool `map_apply`, and the batch can be given inline as the object
param `batchJson` (`{ "label": "...", "ops": [...] }`; `version` and `map` may be left out) instead of a file; exactly one of
`batch` / `op` / `batchJson`. It goes through the same validator, so errors name `ops[i].field` either way. The command line cannot
carry an object, so there a batch file stays the way.

Undo is the ordinary `undo <map>` (one apply = one step), `redo`, `history`. After a successful apply the command
runs `validate <map> --level cheap` when a `validate` command exists and appends its findings (see "Result").

## Units and conventions

- Coordinates and sizes are **world units** (1 unit = 1 editor pixel; a monster camp is 300-450 across, a house
  150-300, a wall 20-35 thick, `navMeshPadding` is 10). Every stored coordinate is a **whole number** (MapModel
  rounds; fractional input is fine and is rounded once at the end).
- Angles are **degrees, clockwise on screen** (y points down), **0 = +x** (east), 90 = +y (south). A rect/grid
  `rotationDeg` is an integer: a fractional angle is rounded and reported (`OPS-103`).
- Winding of stored polygons is clockwise on screen; windings you give never matter.
- A point is `[x, y]`, `{"x": .., "y": ..}`, a reference such as `"@spawn"` / `"@camp.centroid"` / `"@Spawn"` / `"@Elder Maren Home"` (see "References"), or a selector object such as `{"kind":"point","name":"Spawn"}` (the mean position of what it matches). It is accepted everywhere a point, a path vertex, a centre, a pivot or a target position is.
- Colours are hex strings: `#rgb`, `#rrggbb` or `#rrggbbaa`.
- Messages are ASCII. Every diagnostic has a `hint`; errors name the op: `ops[3] zone.add: ...`.

## Batch file

```
{ "version": 1, "map": "<id>", "label": "what this batch does", "seed": 1, "territory": "warn", "prune": false,
  "ops": [ { "op": "zone.add", "as": "camp-a", "seed": 4, "name": "Camp A", ... } ] }
```

| field | meaning |
|---|---|
| `version` | always `1` |
| `map` | must equal the map the command targets |
| `label` | history / undo label (the `--label` flag overrides it; default `apply N ops`). It is also the identity of the batch for orphan detection: use one label per batch file (see "Orphans and prune") |
| `seed` | master seed (default 1). It feeds the random part of shapes (blob outlines). It never changes ids |
| `territory` | what to do with shapes outside the territory, per shape kind: omitted (ground paint may overhang), one of `ignore` / `warn` / `error` / `clip`, or an object per kind (see "Territory policy") |
| `prune` | `true`: delete the features that earlier applies of a batch with this label made and this batch no longer produces (see "Orphans and prune"); needs a non-empty `label` |
| `comment` | free text, ignored |
| ops[i].`as` | name of what the op makes or affects; see "Features" |
| ops[i].`seed` | re-rolls the random parts of this op only |

Malformed batches are rejected before anything runs, naming the exact field:
`ops[3].shape.rx: expected number, got "abc"`, `ops[1].points[2]: ...`, `unknown op "wall.add" (known: ...)`.

## Features: `as`, aliases, replace-by-tag

`as` is two things at once:

1. an **alias** for the rest of the batch. The reference forms are `@alias` (all its shapes), `@alias.centroid` (a point:
   the mean of the shapes' reference points), `@alias.bounds` (a bounding box) and `@alias.outline` (the outline as a
   shape), e.g. `"@camp-a"`, `"@camp-a.centroid"`;
2. on a **creating** op, the **persistent tag**: the objects it makes form a *feature*, a MapModel group named like
   the `as` whose `genTag` is the `as`, with `groupId` on every member.

Re-applying a batch **replaces** every feature whose `as` it names, in place: same group id, same shape ids, same
slot in each array (painter order of colour zones is semantic and is preserved). The objects belong to the agent;
what you do not re-create is left alone, but it is not forgotten: features that an earlier apply of a batch with the same
label made and the batch no longer produces are reported as orphans and can be pruned (see "Orphans and prune"). Delete a
feature explicitly with `{"op":"shape.delete","target":{"tag":"camp-a"}}` or `"@camp-a"`.

A batch is a design you can replay: edits that a LATER batch makes to the shapes of a feature (a `shape.move`,
`shape.set` ...) are replaced together with the feature when the creating batch is applied again, unless that batch
repeats them.

### References: `@name`

A reference is `@name`, `@name.centroid`, `@name.bounds` or `@name.outline` (the property is split off only when the text
ENDS with it; a name may contain spaces and dots otherwise). `name` is resolved against the CURRENT document, in this order,
the first match wins:

1. an alias made by an earlier op of this batch (`as`);
2. the persisted feature tag of an earlier apply (`as` of a creating op);
3. the exact name of a zone or a point of the map: `"@Spawn"`, `"@Elder Maren Home"`, `"@Camp A.centroid"`, `"@North Gate"`.

So a later batch can refer to the Spawn, an NPC home or a camp without repeating its coordinates. A name that belongs to
several zones/points (a zone and a point with the same name, the decorative `Tower` points) is **ambiguous** (`OPS-021`): name
the one you mean with a selector (`{"kind":"zone","name":"Camp A"}`), which is accepted wherever a point is (the mean position of
its matches) and wherever a shape is. Nothing found is `OPS-002`; its hint offers only forms the position accepts and a
"did you mean" for a near miss (`@spawn` -> `"@Spawn"`).

### Orphans and prune

Every feature remembers where it came from, on its group next to `genTag`: `genBatch` (the label of the batch), `genOp` (the op
name) and `genRev` (the revision that apply committed; a re-run that changes nothing keeps all three). When a batch with a
label of its own is applied again, the features of that label that it does not produce any more are **orphans**: they stay,
and the apply warns once (`OPS-118`, with their tags, how many shapes and where) because they usually overlap what the batch
now makes. The batch header `"prune": true` deletes them in the same transaction (`OPS-119`, listed in the diff and in
`result.orphans`; undo brings them back). **The prune runs BEFORE the ops**: no op sees an orphan (not in a selector, a reference, an `avoid` list or a gap check), so the apply that prunes
is the apply a fresh build of the batch would give, and applying the same batch again changes nothing. (A reference to a feature that was pruned, such as `parent: "@old"`, is `OPS-002`.) Pruning follows the name lock: a zone or point that existed before the batch is
`OPS-013`. A batch without a label, and a single `--op`, is never judged, so an unlabeled apply cannot flag or delete the
features of others.

A creating op without `as` works but is not replaceable (re-applying adds it again): warning `OPS-104`.
`select`, `spawn.set`, `home.set` and the edit ops use `as` only as an alias. `as` is unique within a batch
(`OPS-003`), letters/digits/`_`/`-` only (no dot).

Ids are deterministic: derived from the op's `as` (or its index when it has none), never from the seeds, so
re-rolling a seed re-shapes a feature in place instead of replacing its ids, and inserting an op earlier in the batch
does not change the ids of the others. A feature's group id comes from its own namespace (derived from the tag), never from
the stream that makes shape ids, so a group id can not equal a shape id when a feature grows from one piece to two. The
invariant is also checked: a batch that would give one id to two objects fails as a whole (`OPS-020`, nothing written).

## ShapeSpec: how to say "an area"

Every polygon-consuming op takes a `shape`. Shorthands: a bare array of points is `points`, a string `"@alias"` is
`ref`. Results are unrounded regions that the emit layer rounds once; shapes with holes are split into hole-free
pieces for obstacles and colour zones (`OPS-105` info) and refused for zones (`OPS-007`).

| type | fields |
|---|---|
| `points` | `points: [Pt, ...]` (3+, must be a simple polygon, `OPS-009` otherwise) |
| `rect` | `cx`,`cy` or `at`, `w`, `h`, `rot` |
| `regular` | `cx`,`cy` or `at`, `r`, `sides` (3-128), `rot` (vertex 0 at angle rot) |
| `ellipse` | `cx`,`cy` or `at`, `rx`, `ry`, `rot`, `n` (8-256, default 48) |
| `blob` | `cx`,`cy` or `at`, `r` or `rx`+`ry`, `rot`, `n` (default 48), `roughness` (0-0.7, default 0.25), `octaves` (1-5, default 3), `seed`. Seeded, organic, always a simple polygon |
| `roundedRect` | `cx`,`cy` or `at`, `w`, `h`, `rot`, `radius` |
| `strip` | `path` (2+ points), `width`, `cap` (`round`/`butt`/`square`), `join` (`round`/`miter`/`square`), `closed`, `smooth`, `arcTolerance`. Stroke of a centre line; a closed path gives a ring |
| `offset` | `of` (a shape), `delta` (+ grows, - shrinks), `join` |
| `boolean` | `op` (`union`/`intersect`/`difference`/`xor`), `a: [shape...]`, `b: [shape...]` |
| `ref` | `ref: "@alias"` or `select: <selector>`: the outline(s) of existing shapes (a point has none) |
| `territory` | `inset` (optional): the playable area itself, e.g. a ground wash |

`smooth` is `true` or `{ "tension": 0..1 (0.5 = Catmull-Rom), "step": 4..1000 (30) }`: a curve through every control
point. Derived shapes (`strip`, `offset`, `boolean`, `territory` with `inset`) are thinned with a Douglas-Peucker
pass (max deviation 0.5-1.5 units).

## Selectors and targets

An edit op's `target` is `"@alias"`, a shape id, a selector object, or an array of those (a union). The result is in
painter order. All keys of one selector combine with AND:

| key | matches |
|---|---|
| `kind` | `rect` `polygon` `grid` `zone` `point` `colorZone` `road` `bakedObstacle` (or an array) |
| `ids` | shape ids |
| `name` / `nameMatch` | exact name / regular expression on the name |
| `tag` | members of the feature with this `as` (persisted) |
| `group` | members of a group, by id or name |
| `color` | colour, case-insensitive |
| `has` | `{ "field": value }`: equality on any field (`{"kind":"Wall"}`, `{"role":"street"}`) |
| `bbox` | `{ minX, minY, maxX, maxY, mode: "intersects"/"inside" }` or `"@alias.bounds"` |
| `near` | `{ x, y, r }` or `{ at, r }`: within distance r (0 for a shape that contains the point; a grid counts by its wall cells, like `query nearest`) |
| `within` | a ShapeSpec: the shape's reference point lies inside it |
| `not` | a selector to exclude |
| `limit` | the first N in painter order |

A road is a colour zone with a `road` field: `kind: "road"` selects roads, `kind: "colorZone"` only plain colour zones.
Edit ops refuse baked obstacles (`OPS-014`: they are derived, compile regenerates them). A target that matches nothing
is `OPS-005`. The reference point of a shape is a point's own position, a rect/grid centre, the centroid of any
other outline.

## Op catalogue

`apply <map> --catalog` prints this list from the code (and the batch header fields); `--describe <op>` prints one op with its
JSON schema. Every op also accepts `as` and `seed`; every creating op also accepts `order` (below).

### Creating ops (features: `as` is the replace tag)

| op | parameters | makes |
|---|---|---|
| `rect.add` | `cx`,`cy` or `at`; `w`,`h`; `rot` (0); `name`, `color`, `kind`, `npc`, `invisible`/`passable`/`shootThrough`, `heightCm`, `depthCm`, `drawnOnly` (the look, `README.look.md`), `extra` | one rotated rectangle obstacle |
| `polygon.add` | `shape`; `name`, `color`, `kind`, `holes` (`split`/`error`), `exclude`, `invisible`/`passable`/`shootThrough`, `heightCm`, `depthCm`, `drawnOnly` (the look, `README.look.md`), `extra` | obstacle polygon(s) |
| `forest.add` | `shape`; `name` (`Forest {n}`), `color` (`#2b4725`), `exclude`, `extra` (area doc: `README.forest.md`) | obstacle polygon(s) of kind `Forest`: impassable woods, blocks shots, drawn as a green wash with a thin line and a south-east shadow |
| `bushes.add` | `shape`; `name` (`Bushes {n}`), `color` (`#3a6529`), `exclude`, `extra` (area doc: `README.bushes.md`) | obstacle polygon(s) of kind `Bushes` that carry `passable` and `shootThrough` (stored by the op): a walk-through, shoot-through thicket, drawn as its ground patch |
| `hole.add` | `shape`; `depthCm` (0), `color`, `name`, `role` (`door`/`room`/`recess`/`window`/`yard`), `extra` (area doc: `README.look.md`) | obstacle polygon(s) of kind `Hole` with `passable` + `shootThrough` (a drawn-only cut-out of the masses below it: door, yard, pond) and the given `depthCm` |
| `zone.add` | `name`; `shape`; `kind` (`MobSpawn`); `color`; `confirmRename`; `extra` | one named zone (one hole-free polygon) |
| `point.add` | `name`; `kind` (required, except that a name `Spawn` / `<Npc> Home` without a kind is answered with the pointer to `spawn.set` / `home.set`); `at`; `confirmRename`; `extra` | one named point (not Spawn / Home) |
| `colorZone.add` | `shape`; `color` (required); `feather`, `edge` (optional watercolour edge: px 0..255 / strength 0..1.2); `height` (cm -2000..2000), `zoneOrder` (integer -1000..1000; stored as the zone's `order`): optional relief and paint-order tie-breaker; `name`; `exclude`; `extra` | ground colour region(s) in creation = painter order; `color` is the zone colour (a hex colour; `query <map> palette` lists the named ones, README.paint.md, "Ground colour") |
| `road.add` | `path` (2+ points); `width`; `color` (required); `feather`, `edge` (optional watercolour edge, as on `colorZone.add`); `height`, `zoneOrder` (optional relief, as on `colorZone.add`); `name`; `smooth`; `thin` (1.5); `extra` | a road: colour zone with `road:{path,width}`, thin integer strip |
| `road.area` | `shape` (ShapeSpec: `{"type":"points","points":[[x,y],...]}` for an irregular polygon, a ref ...); `width` (190: the road width to blend with); `layers` (`[{ color, inset, feather, edge, height, zoneOrder }]`, your own stack); `name`; `exclude`; `thin` (1.5); `extra` | an area (plaza, square, yard) of ROAD material: the 3-tone road stack (`#848a5a` / `#9a976c` / `#b9a880`, the same feather and edge as the level designer's roads) as the polygon and two insets of it (12 % and 24 % of `width`), so the client merges it with the roads of that stack into one mass; the shoulder is the feature, the body and core the children `<as>~body`, `<as>~core`; info `OPS-195` when an inset eats a thin outline |
| `road.repel` | `target` (roads), `clearance` (130), `step`, `iterations`, `maxShift`, `keepEnds`, `houseRoads` | pushes the centre line of roads away from everything that blocks walking (walls, rocks, forests, water barriers) to `clearance` from its edge, in soft curves; the ends stay; a gap (gate, bridge) centres the road in it. The roads of one stack move together. Pair with the check `road.edge_in_obstacle` |
| `road.trim` | `target` (roads), `margin` (0), `minLength` (80), `against` (`{ kinds, skipRoles }`), `houseRoads` | cuts roads where they run into what blocks walking (or only into the kinds named by `against`: water is `{ "kinds": ["Barrier"], "skipRoles": ["tree-block"] }`), keeping the parts clear of it by `margin`; a road cut in the middle becomes two stacks. To make a road go THROUGH a rock or a forest use the `roads` param of `rocks.mass` / `forest.grow` instead |
| `house.add` | `at` / `cx`,`cy` (the centre of the building: the crossing of body and wing, else the middle of the start rectangle); `type` (`house` | `longhouse` | `tavern` | `workshop` | `warehouse` | `barn` | `stable` | `church` | `temple` | `cathedral` | `tower`); `orientation` (`horizontal` | `vertical` | `square`); `size` (`small` | `medium` | `large`) or `w`, `h` (at most 2:1); `wing` (`none` | `T` | `L`); `entrance` (`none` | `rect` | `round` | `arch` | `stepped` | `tower`); `bumps`, `bumpShape` (`rect` | `arch` | `triangle` | `room`), `bumpFull`, `roomShape` (`square` | `circle`); `texture` (`none` | `logs` | `posts` | `columns` | `buttresses`); `porch`; `face` / `rot`; `heightCm`; `color`; `name`; `extra` | a building from above in seven steps: a start rectangle (lying, standing or nearly square by the type, at most 2:1), a T or L wing, an entrance on the first wall in front of the centre, bumps on the walls (a rect, an arch or a triangle over a part or the whole wall, or an extra room: a square or circle centred on the perimeter), a texture (log ends and posts on the main corners only, columns, buttresses); all of it ONE wall polygon (kind Building, one colour, one height, solid, see `building.add` for a door and floor); then a low drawn-only porch rect (height 6-20) in front of the entrance, starting under the building (child feature `<as>~porch`); every "auto" is the seed's choice |
| `house.road` | `from` (a house.add building: `"@as"`, its name or selector), `to` (a point; default the nearest road / road area), `via`, `reach` (default 300), `width` (default 60), `margin`, `thin`, `name`, `extra` | a road from the door of a building to the nearest road or road area, routed like `road.route` and painted as the 3-tone stack (shoulder with the ink rim, body and core without); the feature is hung under the building automatically (`OpDef.autoParent`), `<as>~body` / `<as>~core` are its parts; fails when there is no road to lead to, the nearest is farther than `reach` (such a door needs no road) or the door already touches one |
| `tree.add` | `at` / `cx`,`cy`; `r` (crown radius), `layers` (2-4), `bubble` (circle size), `color`, `heightCm` (top layer), `feather`, `edge`, `outline` (ink line px of the bottom layer), `name`, `extra` | one tree seen from above: 2-4 layers of merged circles (bubbles), every layer higher and lighter than the one below (the client's height shadows follow), the bottom layer with the ink outline (zone field `outline`); child features `<as>~l2` ...; paint only, stops nothing |
| `trees.mass` | `shape` (any ShapeSpec), `rough`, `roughScale`, `treeRadius`, `ring`, `bubble`, `layers`, `block`, `color`, `heightCm`, `feather`, `edge`, `outline`, `name`, `extra` | a mass of trees from a polygon: the outline gets large-scale noise, trees are scattered along its edge (the chance falling towards the edge), each drawn like `tree.add` and merged into the mass, every layer flat inside; the WALL of woods: an invisible obstacle under the paint (`block`, default true; child `<as>~block`) |
| `forest.grow` | `shape` (a big free-form zone), `clearings` (ShapeSpecs: polygons, rotated rects), `roads`, `roadMargin`, `cell`, `treeRadius`, `ring`, `rough`, `bubble`, `layers`, `block`, `primitives`, `color`, `heightCm`, `feather`, `edge`, `outline`, `name`, `extra` | a forest from a zone and its clearings: the zone becomes a set of Voronoi cells (sites over a bigger territory, cells whose site is inside = the forest), the clearings are cut out exactly, the rest is grown like `trees.mass` (whole trees along every edge, 0..100 % ramp, then a flat mass); clearings stay open, the rest is impassable | (area doc: `README.trees.md`)
| `rocks.mass` | `shape` (the rocks zone), `passages` (ShapeSpecs), `roads`, `roadMargin`, `cell`, `bridge`, `passageShare`, `insideShare`, `layers`, `smooth`, `floorDistance`, `floorReach`, `floorPull`, `floorPasses`, `floorFalloff`, `floorGap`, `wobble`, `feather`, `rough`, `roughScale`, `marks`, `color`, `kind`, `heightCm`, `drawnOnly`, `passable`, `shootThrough`, `name`, `extra` | a rock mass: the Voronoi cells that lie in the rocks zone and miss the passages (bridges of smaller cells join the pieces), cut off the passages exactly, as a wall (an obstacle mass) with terraces above it (a new Voronoi field per floor, smoothed, evened, lighter and higher each); impassable (area doc: `README.rocks.md`) |
| `grid.add` | `cx`,`cy` or `at`; `w`,`h`; `cellSize` (25); `rot`; `walls` (`[[row,col],...]`); `color`; `name`; `heightCm`, `drawnOnly`; `extra` | a tile grid, walls as chosen cells |
| `shape.duplicate` | `target`; `count` (1); `offset` (`{dx,dy}` per copy); `rotateStepDeg`; `nameTemplate` (`{name} {n}`); `confirmRename` | copies of existing shapes in a line (fresh ids; every named shape, rects and polygons included, gets a name from `nameTemplate`, `n` counting from 2, bumped until unique in its kind) |
| `shape.array` | `target`; `count`; orbit: `around` + `radius` (+ `startDeg`, `rotateWithArray`) or line: `step` (`{dx,dy}`); `nameTemplate`; `confirmRename` | copies laid out around a point or along a line, as one feature (below) |

**`exclude`** (`colorZone.add`, `polygon.add`, `paint.patches`) cuts things OUT of the area before the shapes are made, so a biome can lie around the hamlet and the camps
without a hand-built `boolean` spec: a list in the grammar of `avoid` (`README.scatter.md`): `"@ref"` (an alias, a feature tag with its subtree, a zone or point name, `"@x.outline"`), a class word
(`"roads"`, `"zones"`, `"points"`, `"spawn"`, `"obstacles"`), or `{ "ref" | "select" | "shape" | "class", "margin" }`. The margin GROWS the item before it is subtracted and defaults to 0; a negative margin (down to -200) SHRINKS it, so the area runs that far under the item (an under-lap: no hairline of the ground below shows along the edge).
`{ "exclude": ["@hamlet", { "ref": "@camps", "margin": 40 }] }` leaves a hole where the hamlet and a 40 unit ring around every camp are. Only things ABOVE the op in the batch can be excluded
(a later feature is `OPS-002`, "defined later"); when the excluded things cover the whole area the op fails with `OPS-008`. `details.exclude` = `{ items, removed }` (square units cut away).

`extra` is an object of inert fields copied onto every created shape (for example `{"tags": ["camp"]}`; a `material` extra on a colour zone or road is refused: materials are gone); `id`,
`groupId` and geometry fields are refused (`OPS-015`).

**`order`**: every creating op accepts `"order": "front" | "back" | <index> | {"above": <target>} | {"below": <target>}`, the
painter order of the shapes it makes (colour zones and roads share one array; later = drawn on top), so a trailing
`shape.reorder` is not needed. `{"above": "@tag"}` puts the new shapes right above that feature (same array only). It is applied on
every re-run; leave it out and a replaced feature keeps the slot it had.

**`order` with a composite target.** A feature can hold shapes of several kinds (a lake: colour zones and crossing points; a settlement: rects, grids, colour zones, points ...),
but painter order lives inside ONE array, so the target is cut down to the shapes of the array being ordered: `"order": {"below": "@hamlet"}` on a paint op means "below the lowest
colour zone of the hamlet", `{"above": "@pond"}` "above its topmost colour zone". When nothing of the target is in that array the error (`OPS-001`) says what it has and shows a form that works,
for example `{"above": {"tag": "hamlet", "kind": "colorZone"}}`; a child tag (`@hamlet~ground`) works too.

**Successive `above` ops stack in reverse.** Every op with `"order": {"above": "@wash"}` lands directly above the wash, i.e. BELOW what the earlier ops of the batch put there: forest, then grass,
then scorch, all `above @wash`, end up as wash < scorch < grass < forest. To get the creation order chain them: forest `above @wash`, grass `above @forest`, scorch `above @grass`
(each above the previous op's feature). Ops with no `order` are appended on top of everything, so camps, roads and rims written after the biomes stay above all of them.

**`shape.array`** copies the `target` shapes (the template; several are copied rigidly) `count` times and makes the copies one
feature that a re-run replaces in place, like every creating op:

- orbit: copy k sits on the circle of radius `radius` around the point `around` at the angle `startDeg + k * 360 / count`
  (degrees, clockwise on screen, 0 = east; default `startDeg` 0), the template's reference point landing there; `rotateWithArray:
  true` also turns copy k by `k * 360 / count` around its own position, ADDED to the template's own `rot` (a rect/grid angle is a whole number: a fractional one is rounded and reported, `OPS-103`).
  **The turn does not look at where the copy sits**: the position angle of copy k is `startDeg + k * 360 / count`, its direction is `rot + k * 360 / count`, so every copy has the same angle to its own
  radius, and that angle is `rot - startDeg`. A rect's `w` side lies along the radius (a spoke) when the template `rot` equals `startDeg`, and along the circle when it is `startDeg + 90`; any
  other `rot` tilts all the copies by the same amount. So give the template `rot = startDeg` (and put the long side of a spoke in `w`), or a `startDeg` that matches the template; do not leave
  `rot` at 0 with a `startDeg` of 30 and expect radial stones. Without `rotateWithArray` every copy keeps the template's direction. The template stays
  where it is: build it with an earlier op and `shape.delete` it afterwards when it must not be part of the map. Names from
  `nameTemplate`, `n` counting from 1.
- line: with `step` copy k (1..count) is moved by `k * step`, like `shape.duplicate`.

It is plain geometry: no randomness, the same op gives the same bytes; unknown fields of the template (tags ...) are
copied.

### Setting ops (create-or-update a contract point; `as` is only an alias)

| op | parameters | effect |
|---|---|---|
| `spawn.set` | `at` | creates the single `Spawn` (kind `Spawn`) or moves it |
| `home.set` | `npc`; `at` | creates `"<npc> Home"` (kind `Home`, the NPC name verbatim) or moves it |
| `look.set` | `look` (`parchment`, or `""` to remove) | sets the map-level `look` (history, undo, dry run and the diff see it; unknown look `OPS-193`; area doc: `README.look.md`) |

### Editing ops

| op | parameters | effect |
|---|---|---|
| `select` | `selector`; `as` (required) | names a set of shapes, changes nothing |
| `shape.set` | `target`; `fields`; `confirmRename` | sets inert fields (name, color, kind, anything); `null` removes a field. On colour zones and roads `fields.feather` (px 0..255) and `fields.edge` (0..1.2) tune the watercolour edge, and `fields.height` (cm -2000..2000) and `fields.order` (integer -1000..1000) give relief and the paint-order tie-breaker (checked, `null` = back to the default; any other target is refused): the way to tune the zones that settlement ground, plaza, streets, lakes, rivers and camp paint made. Refused: `id`, `groupId`, geometry, and `material` on colour zones and roads (materials are gone: set `color`, see `query palette`). On decor objects (kind `decor`) `type` must be an id of the decor registry (`OPS-187`), `scale` 0.6 .. 1.6, `flip` true, `passable` / `shootThrough` an explicit override of the type (README.decor.md); on obstacles the flags `invisible` / `passable` / `shootThrough` are effective (README.features.md) and `heightCm` (1..5000, not on a Hole) / `depthCm` (Hole only) / `drawnOnly` are checked (`OPS-190`, `OPS-191`, README.look.md); `height` stays the protected geometry key of rects and grids (it is the relief only on colour zones and roads) |
| `shape.move` | `target`; `dx`,`dy` or `to` | moves shapes; roads move `points` and `road.path`; several targets move rigidly |
| `shape.rotate` | `target`; `deg`; `pivot` (`"centroid"`, a point or `@alias`) | polygons turn their vertices; rects/grids orbit and turn `rotationDeg`; roads turn `road.path` too |
| `shape.delete` | `target`; `force` | deletes shapes; the Spawn can never be deleted |
| `shape.reorder` | `target`; `to` (the same values as `order`) | drawing order inside the shape's own array (colour zones and roads share one) |
| `note` | `text` | a comment, returned in the result and written to the journal |

Relative edits (`shape.move dx/dy`, `shape.rotate`, `shape.duplicate`) on shapes the batch does not re-create are not
idempotent: re-applying moves them again. Target an `@alias` of a creating op of the same batch (it is re-created
fresh on every re-run) or use the absolute forms (`shape.move` with `to`, `shape.set`).

## Naming contract (enforced after every op)

- exactly **one** point named `Spawn` of kind `Spawn`: a second one, renaming or retyping it, or deleting it is
  `OPS-011` ("use spawn.set"); `point.add` refuses Spawn;
- **`<Npc> Home`**: kind `Home` points are named with the NPC name verbatim; whitespace around the NPC name is
  `OPS-012` ("use home.set");
- zone and point names are never empty or blank (`OPS-001`); zone names are unique; point names are unique except decorative kinds (`Tower`): `OPS-010`. The rules themselves are `kernel/contract.js` `namingProblems`, the same facts the `name.*` validation checks read;
- names that existed when the batch started are **locked**: renaming or deleting one needs `confirmRename: true`
  (`shape.set`, `zone.add`, `point.add`, `shape.duplicate`) or `force: true` (`shape.delete`), else `OPS-013`;
  update the Google Sheet rows and tests that use the name when you do.

## Territory policy

What happens to a shape outside the territory is decided PER SHAPE KIND (`rect polygon grid zone point colorZone road`). The
batch header `territory` is

- **omitted** (the default): ground paint (`colorZone`, `road`) may overhang the edge silently (a rim of shade that runs over
  the border is normal); every other kind is `warn`;
- **a string** `ignore` / `warn` / `error` / `clip`: that policy for EVERY kind (explicit, so `"warn"` also warns about ground
  paint);
- **an object** `{ "colorZone": "ignore", "polygon": "warn", "zone": "warn", "point": "error", "default": "warn" }`: the listed
  kinds as given, the others `default` when it is there, else as in the omitted case.

The policies: `ignore` (a partial overhang is not reported; a shape completely outside still is: nothing of it is usable),
`warn` (partly outside `OPS-101` with `where.x/y` and the share inside, completely outside `OPS-102`; what is outside is decided
once, by `territory/coverage.js`: a grid counts by its wall cells), `error` (any shape outside is `OPS-016`), `clip` (polygons,
zones and colour zones are intersected with the territory before they are created, info `OPS-114`; a zone cut in two is
`OPS-018`; roads, rects and grids are not cut and are reported as partly outside; `clip` needs a territory, `OPS-017`). A
contract-named zone, Spawn or Home completely outside is an error `OPS-016` whatever the policy says. The post-apply validate
tail does not repeat these facts. The share inside is rounded down and never reads "100%" for a shape that sticks out.

**Repeated notices.** An op that replaces its feature with an identical one (a re-apply that changed nothing there) does not say its INFO notices again (`OPS-141` what the barrier does, `OPS-172` a gradient has fewer bands,
`OPS-160` as info, `OPS-171`, ...): they were said when the feature was made, or when it last changed. Warnings and errors are said on every apply.

**Repeated warnings are aggregated.** Findings of the same code in one apply (80 rim shades over the edge) come back as ONE
diagnostic per code: `count` (how many), `where` (the worst one: for `OPS-101` the shape with the least inside) and `examples`
(up to 3 more places).

## Result

```
{ ok, command: "apply", map, rev, result: {
    summary: { ok, applied, dryRun, changed, rev, label, ops, counts: {created, changed, deleted},
               orphans?, pruned?, compileStale, findings: {error, warn, info}, first: [{level, code, message, count?, where}],
               opLines: ["<index> <op> <as> +created ~changed -deleted <first warning code>"], opsMore? },
    applied, dryRun, changed, label, rev, hash, baseHash,
    diff: { created: [{kind,id,name}], changed: [{kind,id,name,fields}], deleted: [{kind,id,name}],
            counts: {created, changed, deleted, byKind, groups}, truncated },
    ops: [{ index, op, as, summary, created, changed, deleted, replaced, warning? }],
    aliases: { "<as>": { count, kinds, ids, bounds, centroid } },
    notes, stats: { ops, created, changed, deleted, vertices, territoryPolicy },
    orphans: [{ tag, op, rev, shapes }], pruned,
    compileStale, compileHint?,
    validation: { ran, ok, level, counts } | null },
  diagnostics: [...] }
```

`summary` is the small inline answer (about 2 KB at most): when the whole result is too large to print and goes to
`out/last-result.json`, `result.summary` stays in the printed envelope, so "did it work, how much, what are the first problems
and where" never needs the file. `summary.opLines` has ONE compact line per op, e.g. `31 scatter rocks ~3 OPS-160` (index, op, `as`,
the shapes it created `+n`, changed `~n` and deleted `-n` (zero counts left out, `=` when it changed nothing), and the code of the first
warning or error the op raised, `ops[i].warning`); at most 60 lines and only as many as fit the summary budget, `opsMore` counts the
ops that are not listed (the full records are `result.ops`; the counts are those of the op alone, not the net diff). `orphans` lists the features of this batch's label that it no longer produces (`pruned` says
whether they were deleted). `compileStale: true` (with `compileHint`) says the obstacles changed since the last `compile`, so
the baked obstacles are out of date: run `compile` before `validate --strict` / `publish`.

The diff is the NET change of the whole batch (a shape created and deleted inside the batch does not show); lists
are capped at 100 entries (`truncated`), counts are exact. `fields` of a changed shape lists the top-level fields that
differ, and `order` when it moved inside its array. Applying the same batch twice gives an empty diff, `changed:
false`, the same `rev`, and the info `OPS-112`.

After a successful, non-dry-run apply the automatic validation findings are appended: each keeps its code, its
message is prefixed `validate <level>:`, and error findings are downgraded to warnings (the apply itself succeeded);
`OPS-117` summarises them.

Library use: `applyBatch({ doc, batch, territory, territoryError, dryRun, label })` (`lib/ops/applyBatch.js`, exported from
`lib/ops/index.js`) is what the command calls: it parses nothing (give it `readBatchFile` / `prepareBatch` output), runs the batch
on a copy of the document's model and commits it as one undo step, or with `dryRun` writes nothing; any object with `serialize()`,
`rev` and `hash` can stand in for the document in a dry run (a clone, for `preview --with`). It returns
`{ ok, diagnostics, outcome, label, changed, rev, hash }`; `outcome.model` is the resulting model.

## Diagnostic codes

Errors (`OPS-001`..`OPS-021`) roll the batch back; warnings and info (`OPS-101`..) do not. Repeated warnings of one apply are
aggregated into one diagnostic per code (`count`, `examples`).

| code | meaning |
|---|---|
| `OPS-001` | invalid op parameters (cross-field, unusable path, non-positive size, wall cell out of grid) |
| `OPS-002` | unknown reference (`@name`: no alias, persisted tag, or zone/point of that exact name; or a shape id) |
| `OPS-003` | the same `as` twice in one batch |
| `OPS-004` | invalid selector |
| `OPS-005` | the target matches no shape |
| `OPS-006` | invalid ShapeSpec |
| `OPS-007` | shape has holes where holes are not supported (zones) |
| `OPS-008` | shape resolved to nothing (inset past the inradius, empty intersection) |
| `OPS-009` | polygon is not simple (crossing edges, zero area) |
| `OPS-010` | zone/point name already exists |
| `OPS-011` | Spawn rule violated (use `spawn.set`) |
| `OPS-012` | Home rule violated (use `home.set`) |
| `OPS-013` | a pre-existing zone/point name would be removed or renamed (needs `confirmRename` / `force`) |
| `OPS-014` | baked obstacles cannot be edited |
| `OPS-015` | `shape.set` / `extra` may not write id, groupId or geometry |
| `OPS-016` | contract-named zone/point outside the territory (or any shape, policy `error`) |
| `OPS-017` | the op needs a territory and there is none |
| `OPS-018` | a zone shape resolved to several separate pieces |
| `OPS-019` | batch too large (500 ops, 5000 created shapes) |
| `OPS-020` | id integrity: the batch would give one id to two objects (rolled back, nothing written) |
| `OPS-021` | ambiguous reference: `@name` matches several zones/points |
| `OPS-101` | shape partly outside the territory (`ignore` silences it per kind) |
| `OPS-102` | shape completely outside the territory |
| `OPS-103` | rect/grid rotation rounded to whole degrees |
| `OPS-104` | creating op without `as` (not replaceable) |
| `OPS-105` | shape with holes split into hole-free pieces (info) |
| `OPS-106` | more than 250 vertices in one shape |
| `OPS-107` | a selector matched nothing |
| `OPS-108` | the op created nothing |
| `OPS-109` | outline repaired after rounding (info) |
| `OPS-110` | map over budget (1500 obstacles) |
| `OPS-111` | a zone and a point share a name |
| `OPS-112` | the batch changed nothing (info) |
| `OPS-113` | grid size snapped to whole cells (info) |
| `OPS-114` | shapes clipped to the territory (info) |
| `OPS-115` | the map has no territory, checks skipped (info) |
| `OPS-116` | dry run, nothing written (info) |
| `OPS-117` | the automatic validation after apply found problems |
| `OPS-118` | features of earlier applies of this batch label are no longer produced (orphans); `prune` deletes them |
| `OPS-119` | orphaned features were pruned (info) |

Schema-level problems of a batch file are `CLI-003` (unreadable), `CLI-004` (not JSON), `CLI-005` (one per bad
field, path-qualified). The hint of a `CLI-005` names the op and the field: what it accepts (allowed values, shape, range), a
"did you mean" for a mistyped parameter or op, and `apply <map> --describe <op>`.

## Example 1: a spawn, a camp zone, a road and a ground wash

```json
{
  "version": 1,
  "map": "demo",
  "label": "spawn, camp, road and ground wash",
  "seed": 7,
  "ops": [
    { "op": "colorZone.add", "as": "ground", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1400] },
    { "op": "zone.add", "as": "camp-a", "name": "Camp A", "shape": { "type": "blob", "cx": -900, "cy": 300, "r": 220, "roughness": 0.25 } },
    { "op": "road.add", "as": "road", "name": "Spawn road", "path": ["@spawn", [200, 800], [-300, 450], "@camp-a.centroid"], "width": 44, "color": "#b59b6a", "smooth": true },
    { "op": "note", "text": "the road ends in the middle of the camp so the first fight is on the way" }
  ]
}
```

Apply it with `map-agent apply demo batch.json`: it creates 4 shapes (a colour zone, the Spawn point, the zone, the
road) and 3 groups; `@spawn` and `@camp-a.centroid` are resolved from the aliases defined above them. Applying it
again changes nothing.

## Example 2: re-run with a changed seed

Change `"seed": 7` to `"seed": 8` in the batch above and apply again:

```json
{
  "version": 1,
  "map": "demo",
  "label": "same design, another camp outline",
  "seed": 8,
  "ops": [
    { "op": "colorZone.add", "as": "ground", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1400] },
    { "op": "zone.add", "as": "camp-a", "name": "Camp A", "shape": { "type": "blob", "cx": -900, "cy": 300, "r": 220, "roughness": 0.25 } },
    { "op": "road.add", "as": "road", "name": "Spawn road", "path": ["@spawn", [200, 800], [-300, 450], "@camp-a.centroid"], "width": 44, "color": "#b59b6a", "smooth": true }
  ]
}
```

The seed only re-rolls the blob: the diff shows two changed shapes (the zone `Camp A`, `fields: ["points"]`, and the
road, whose last point follows `@camp-a.centroid`), nothing created, nothing deleted; all ids and array slots are
unchanged. Pin one op to keep its shape while the rest of the batch moves on: `"seed": 3` on that op.

## Example 3: a stone ring around a camp, a floor under it, a path from the Spawn (a second batch)

A later batch on the same map can refer to what the first made without repeating coordinates: `@camp-a.centroid` is the persisted
feature of example 1, `@Spawn` the point by its exact name. The ring is five copies of a template stone around the camp centre; the
template is deleted again, so only the ring stays. `order` puts the floor right above the ground wash instead of a trailing
`shape.reorder`.

```json
{
  "version": 1,
  "map": "demo",
  "label": "waystone ring",
  "seed": 7,
  "ops": [
    { "op": "rect.add", "as": "stone", "name": "Stone", "cx": 0, "cy": 0, "w": 30, "h": 50, "rot": 0, "color": "#8a8a80" },
    { "op": "shape.array", "as": "ring", "target": "@stone", "around": "@camp-a.centroid", "radius": 90, "count": 5, "startDeg": 0, "rotateWithArray": true },
    { "op": "shape.delete", "target": "@stone" },
    { "op": "colorZone.add", "as": "ring-floor", "name": "Ring floor", "shape": { "type": "ellipse", "at": "@camp-a.centroid", "rx": 120, "ry": 120 }, "color": "#9a8f6a", "order": { "above": "@ground" } },
    { "op": "road.add", "as": "ring-path", "name": "Ring path", "path": ["@Spawn", [-600, 900], "@camp-a.centroid"], "width": 26, "color": "#b59b6a", "smooth": true }
  ]
}
```

It creates the five stones (named `Stone 1` .. `Stone 5`, turned by 0, 72, 144, 216 and 288 degrees), the floor and the path; the
template never shows in the diff (and the gap guard, which judges the final model, does not warn about it). **Mind the rotation:** `rotateWithArray` turns copy k by `k x 72` degrees
whatever the template's own angle, so the 30 wide `w` side of every stone points along its radius (the 50 long `h` side lies along the circle) only because the template has `rot` 0 and the ring
`startDeg` 0 (both written out); for another `startDeg` give the template the same `rot` (see `shape.array` above). Applying it again changes nothing. Because it has a label of its own, removing the `ring`
op from the file and applying again would warn `OPS-118` about the five stones left behind (`"prune": true` deletes them).

## Limits and what is not here yet

- A batch has at most 500 ops and may create at most 5000 shapes. Warnings above 250 vertices per shape and 1500 obstacles per map.
- Not built (no demand yet): `shape.scale`, `shape.mirror`, `shape.clip`, grid resizing, group ops, `snap`, `assert`. Everything else an agent needs exists: walls, fences, buildings and a settlement,
  lakes, rivers, scatter, paint helpers, camps, road routing and the extra shape types (see the per-area READMEs listed above and `apply --catalog`).
- Water is graphics (paint); blocking is a separate invisible barrier obstacle that the designer lays with `barrier.add` (it stops walking; shots and aimed skills pass over it unless `shootThrough: false`: the flags are effective).
  There is no per-tree or per-rock obstacle: build relief with a few large obstacle polygons (`polygon.add`, `ridge`, `arc`, `massif`); each building, wall, rock and cliff is one mass with a `color` and a `heightCm`, drawn with an ink
  outline and a south-east shadow (`README.look.md`). A forest is ONE `forest.add` polygon (kind `Forest`, impassable, blocks shots, drawn as a green wash with a line and a shadow:
  `README.forest.md`); a thicket you walk and shoot through is ONE `bushes.add` polygon (kind `Bushes` plus the flags `passable` and `shootThrough`, which the op stores: drawn as its ground patch,
  `README.bushes.md`); decor props are not drawn (`README.decor.md`); walkable woodland ground is paint. `kind` on an obstacle is a free label
  with these exceptions: `Forest` and `Bushes` (exactly) are what make a polygon a forest or a thicket.
