# Validation and queries (`validate`, `query`, `travelField`)

Round 1, track QV. Two read-only commands and one library on top of ONE cached `MapContext` (a bake of the map inside
its explicit territory, shared by every check and every query):

```
node bin/map-agent.mjs validate <map> [--level cheap|full] [--strict] [--lint] [--config <dir>] [--min-corridor N]
node bin/map-agent.mjs query <map> <what> [flags]       # summary names list at nearest measure free empty los path field tags palette decor
```

Both are `mutates: false`: the working copy (map.json, meta.json, journal, territory.json) is never touched and nothing
is written into `out/`. They are auto-discovered from `lib/commands/` (no index to edit).

* `lib/validation/` : context, checks, report, travel field, region/raster/visibility helpers. This file.
* `lib/query/` : the query functions (`lib/query/index.js` is the library surface), `run.js` maps CLI flags onto them.
* Codes: `VAL-NNN` (validation, `lib/validation/codes.js`) and `QRY-NNN` (`lib/query/codes.js`); `map-agent help codes`.

## 1. What "valid" means (the server contract this is built on)

Facts the checks rely on (verified in the stage-1 research against `server/src`, see `stage1-validation-queries.md`):

* Movement is `walkable.Contains(segment)` against the already padded polygon; the actor is a POINT. There is no actor
  radius anywhere: `navMeshPadding` (10) IS the radius. An authored gap `g` between two obstacles leaves a navmesh
  corridor of `g - 2 * padding`: `g <= 20` seals, `g = 21` leaves a 1 unit corridor, `g = 22` is the first passable one.
* Line of sight uses the "obstacles" layer: the raw merged obstacles that are NOT `shootThrough`, plus the footprints of the decor that does not let shots through (unpadded):
  `!obstacles.Intersects(segment)`. Movement uses the "walkable" layer, built from the obstacles that are NOT `passable` plus the footprints of the decor that is not passable. The
  checks that mean "what stops walking" (reachability, `obst.sealed_gap`, `road.crosses_obstacle`, a point inside a wall, the obstacle cover) read that movement geometry
  (`ctx.movementUnion`, `ctx.blockers`); `query los` reads the sight layer (`ctx.obstacleUnion`).
* Zones and points are found by EXACT name, first match in file order wins, silently. `Spawn` is where players arrive
  (absent: hard-coded (400,300)). `"<Npc> Home"` is where a stationary Civilian/Merchant stands.
* `RandomPointInZone` = 50 rejection samples in the zone's BOUNDING BOX, else the centroid; it never intersects with
  the walkable area and spaces nothing.
* The client draws `bakedObstacles` when there are any; the server collides with the raw obstacles. The reference client
  (Godot) skips ground polygons it cannot triangulate (self-intersecting colour zones).

## 2. Severity and strictness

* `error` : the map is broken or breaks a contract. Errors block `publish` (PUB-002, unless `--force`).
* `warn` : probably a mistake. Advice only.
* `info` : hint.
* `--strict` turns this chosen set of warnings into errors (marked `strict: true` in the finding): `reach.point_unreachable`,
  `reach.point_unwalkable`, `reach.zone_unreachable`, `reach.narrow_passage`, `obst.sealed_gap`, `obst.baked_stale`,
  `look.hole_flags` (a Hole that only misses `shootThrough`) and `look.mass_mismatch` (its "drawn wall nothing blocks" side)
  (`STRICT_PROMOTED` in `codes.js`). `compile` never consults validation.
* `reach.thin_pocket` is deliberately NOT in that list: a thin dead-end strip is a design flaw (a player walks in and finds nothing), but the
  server copes with it and the check is a threshold on `--min-corridor`; it is a warning in every mode.
* A finding may carry another severity than its catalogue default (a zone mostly outside the territory is an error, a
  slightly outside one a warning); the default is what the table below lists.
* All points must stand on walkable, Spawn-reachable ground EXCEPT the decorative point kinds (default `['Tower']`,
  `DEFAULT_DECORATIVE_POINT_KINDS` in `lib/kernel/contract.js`): those are exempt from walkable/reachable/unique-name rules.
  Exactly one `Spawn`; `"<Npc> Home"` pattern; unique zone names and unique point names (decorative kinds exempt).
* Minimum corridor width: `--min-corridor`, default 75 authored units (`DEFAULT_MIN_CORRIDOR`).

## 3. Levels

| level | runs | cost on the real map (570 obstacles, 80 points, 20 zones) |
|---|---|---|
| `full` (default, and what `publish` runs: `validate` invoked with only `map`) | every check that can run | ~0.25-0.3 s |
| `cheap` | checks marked `cheap` below: schema, geometry, territory, spawn naming, compile sanity, reachability from Spawn | ~0.1 s warm |

The ops track runs `cheap` after every `apply` batch (`ctx.invoke('validate', { map, level: 'cheap' })` or the library
`validateMap(model, territory, { level: 'cheap' })`).

## 4. Check catalogue

Columns: `default` = catalogue severity, `O/H` = Objective (a derivable fact) / Heuristic (a judgement or threshold), `tier`
P0 = the v1 set recommended by the design report (35 checks; the 36th, `terr.stale_cell_polygon`, died with the Voronoi
editor world), `level` = which levels run it, `(strict)` = promoted by `--strict`. Skipped checks are listed in the report
(`checksSkipped`) with their reason (`no --config`, `lint off`, `no territory`).

Parameters (library options; the command exposes `level strict lint config minCorridor`): `minCorridor` (75),
`decorativePointKinds` (`['Tower']`), `maxFindingsPerCheck` (50), `vertexLimit` (250), `limits {obstacles: 1500, decor: 1500, decorWarn: 1200, blockingDecor: 300}`,
`fallbackProbability` (0.01), `defaultSlots` (8) and `campSpacing` (40) for `zone.free_room`, `lintEmptyBlobRadius` (600),
`only` / `skip` (check ids or `prefix.*`), `severityOverrides` (`{ 'lint.*': 'off' }`), `territoryError`, `configData`.

#### schema.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `schema.shape` | VAL-001 | error | O | P0 | cheap+full | Map header malformed (mapId, name or navMeshPadding missing or out of range). |
| `schema.mapid` | VAL-002 | error | O | P0 | cheap+full | mapId is not a valid id or differs from the map folder name. |
| `schema.id_missing` | VAL-003 | error | O | P0 | cheap+full | A shape has no id. |
| `schema.id_duplicate` | VAL-004 | error | O | P0 | cheap+full | Two shapes share an id (ids must be unique across all arrays). |
| `schema.number_invalid` | VAL-005 | error | O | P0 | cheap+full | A coordinate, size or rotation is not a finite number (beyond +-1e6 only a warning). |
| `schema.grid_walls` | VAL-006 | error | O | P0 | cheap+full | A grid object has a wrong cellSize or a walls array of the wrong length. |
| `schema.color_format` | VAL-101 | warn | O | P1 | full | A colour is not written as a hex colour (#rgb, #rrggbb or #rrggbbaa: the grammar the ops accept, kernel/color.js). |
| `schema.coord_not_integer` | VAL-102 | warn | O | P1 | full | An authored coordinate is not a whole number. |
| `schema.padding` | VAL-103 | warn | H | P1 | full | navMeshPadding differs from the convention (10). |
| `schema.kind_empty` | VAL-104 | warn | O | P1 | full | A zone or point has an empty kind. |
| `schema.unknown_field` | VAL-105 | info | O | P1 | full | Unknown top-level keys are present (kept untouched). |
| `schema.group_dangling` | VAL-106 | warn | O | P2 | full | A group lists a member id that does not exist. |
| `schema.limits` | VAL-107 | warn | H | P1 | full | Too many obstacles, decor objects or blocking decor footprints in one map: more than 1500 decor objects is an ERROR, more than 1200 a warning, more than 300 decor objects that stop walking (each a hole in the navmesh) a warning. |
| `schema.decor` | VAL-008 | error | O | P1 | cheap+full | A decor object has no `type`, a `scale` outside 0.6 .. 1.6, a `flip` that is not a boolean or a `color` that is not `#rrggbb`. (Its coordinates are `schema.number_invalid`, its `passable` / `shootThrough` are `schema.obstacle_flag`.) |
| `schema.obstacle_flag` | VAL-007 | error | O | P1 | cheap | An obstacle flag (`invisible`, `passable`, `shootThrough`) is not a JSON boolean (anything else is ignored, so the obstacle would not be hidden), or a `true` flag sits on a shape that is no obstacle (warn: no effect; a decor object takes `passable` / `shootThrough` as explicit booleans, `false` included, but not `invisible`). |

#### geom.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `geom.too_few_points` | VAL-010 | error | O | P0 | cheap+full | A polygon has fewer than 3 vertices. |
| `geom.zero_area` | VAL-011 | error | O | P0 | cheap+full | A polygon covers no area (error for a zone, warn otherwise). |
| `geom.self_intersection` | VAL-012 | error | O | P0 | cheap+full | A polygon crosses itself (one predicate, geom/poly.js firstCrossing: proper crossings for zones and obstacles, a self-TOUCHING outline too for ground, like PRV-102). Error for a zone; WARN for a ground colour zone / road ("will not appear in game": the Godot client skips it) and for an obstacle polygon. |
| `geom.duplicate_point` | VAL-110 | warn | O | P0 | cheap+full | A polygon has consecutive duplicate vertices. |
| `geom.rect_degenerate` | VAL-111 | warn | O | P1 | cheap+full | A rectangle or grid has no width or height. |
| `geom.vertex_count` | VAL-112 | warn | H | P1 | full | A polygon has more than 250 vertices. |

Self-intersection dedupes consecutive equal vertices first and uses a strict proper-crossing test (the editor's inclusive
`segmentsIntersect` reports a duplicated vertex as a crossing); zero area is judged on the Clipper fill (shoelace cancels
the lobes of a bow tie).

#### terr.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `terr.no_territory` | VAL-020 | error | O | P0 | cheap+full | The map has no usable territory (missing or corrupt territory.json). |
| `terr.point_outside` | VAL-022 | error | O | P0 | cheap+full | A point lies outside the territory (info for a decorative kind). |
| `terr.obstacle_outside` | VAL-120 | warn | O | P0 | cheap+full | Obstacles lie outside the territory (warn when more than half outside, info when they only straddle the edge: edge dressing). |
| `terr.zone_outside` | VAL-121 | warn | O | P0 | cheap+full | A zone lies (partly) outside the territory: warn above 2%, error above 50%. |
| `terr.sanity` | VAL-123 | warn | H | P1 | full | The territory is tiny (< 4 minimum corridors across), has > 1000 vertices or is made of separate pieces. |
| `terr.decor_outside` | VAL-124 | warn | O | P1 | cheap+full | A decor object lies outside the territory (nobody can reach or see it). |
| `terr.colorzone_outside` | VAL-122 | info | O | P2 | full | Ground colour is painted outside the territory (wasted). Ground paint over the edge is normal: from 2 shapes on it is ONE aggregated info (section 6). |

#### name.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `name.spawn_missing` | VAL-030 | error | O | P0 | cheap+full | No point named exactly "Spawn". |
| `name.spawn_multiple` | VAL-031 | error | O | P0 | cheap+full | More than one point named "Spawn" (the first wins silently). |
| `name.spawn_variant` | VAL-130 | warn | O | P0 | full | A spawn-like name or kind that does not match the contract exactly. |
| `name.empty` | VAL-131 | warn | O | P0 | full | A zone or point has an empty name (nothing can reference it). |
| `name.whitespace` | VAL-132 | warn | O | P0 | full | A name has leading, trailing or doubled spaces (names are matched exactly). |
| `name.duplicate_zone` | VAL-133 | warn | O | P0 | full | Two zones share a name (the first wins silently); error when `--config` shows the name is referenced. |
| `name.duplicate_point` | VAL-134 | warn | O | P0 | full | Two points share a name; decorative kinds exempt; error when referenced by the config. |
| `name.home_pattern` | VAL-135 | info | O | P1 | full | A Home point is not named "<Npc> Home", or such a name has another kind. |
| `name.zone_point_clash` | VAL-136 | info | O | P2 | full | The same name is used for a zone and for a point. |

#### compile.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `compile.throws` | VAL-040 | error | O | P0 | cheap+full | The compile bake threw an exception (e.g. a coordinate beyond Clipper's range). |
| `compile.empty_walkable` | VAL-041 | error | O | P0 | cheap+full | The walkable area is empty. |
| `compile.geojson_shape` | VAL-042 | error | O | P0 | full | The compiled server file is malformed (features, rings, counts). |
| `compile.walkable_pinch` | VAL-140 | warn | O | P1 | full | The walkable area has a zero-width pinch (two areas joined by one vertex). |
| `compile.walkable_fraction` | VAL-141 | warn | H | P1 | full | Less than a quarter of the territory is walkable. |

#### reach.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `reach.spawn_unwalkable` | VAL-050 | error | O | P0 | cheap+full | The Spawn point is not on walkable ground (cause + nearest walkable point). |
| `reach.spawn_isolated` | VAL-051 | error | O | P0 | cheap+full | Spawn's region is < 50% (error) / < 90% (warn) of the walkable area. |
| `reach.zone_no_walkable` | VAL-052 | error | O | P0 | cheap+full | A zone has (almost) no walkable area: what spawns there stands in the void. |
| `reach.point_unwalkable` (strict) | VAL-150 | warn | O | P0 | cheap+full | A point is not on walkable ground: cause `in_obstacle`, `in_padding`, `territory_margin` (outside the territory is `terr.point_outside`). |
| `reach.point_unreachable` (strict) | VAL-151 | warn | O | P0 | cheap+full | A point is walkable but cut off from Spawn (pocket area + what it holds). |
| `reach.zone_unreachable` (strict) | VAL-152 | warn | O | P0 | cheap+full | A zone has walkable ground but none of it is reachable from Spawn. |
| `reach.narrow_passage` (strict) | VAL-153 | warn | O | P0 | full | A passage between two areas is narrower than the minimum corridor width (authored width bracket, both sides named). |
| `reach.zone_partly_sealed` | VAL-154 | warn | O | P1 | cheap+full | Part of a zone is cut off from Spawn (< 95% reachable). |
| `reach.island` | VAL-155 | info | O | P1 | cheap+full | A walkable island (>= 400 u^2) that Spawn cannot reach. |
| `reach.thin_pocket` | VAL-156 | warn | O | P1 | full | A dead-end strip or wedge of walkable ground thinner than the minimum corridor and at least that long, reachable from Spawn (a cliff leaving a sliver against the territory edge, two walls converging). NOT promoted by `--strict` (see section 5). |

#### zone.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `zone.sample_efficiency` | VAL-160 | warn | O | P0 | full | `(1 - fill)^50 > 1%`: random placement often falls back to the centroid (fill = area / bounding box). |
| `zone.centroid` | VAL-161 | warn | O | P0 | full | The centroid (boss / work anchor) is outside the zone (warn) or not walkable (info). |
| `zone.walkable_fraction` | VAL-162 | warn | O | P0 | full | Walkable share of the zone: warn < 70%, error < 5%. |
| `zone.min_area` | VAL-163 | warn | H | P1 | full | A zone has < 40,000 u^2 of walkable area. |
| `zone.thin` | VAL-164 | warn | H | P1 | full | A zone is thinner than 30 units everywhere (vanishes under a 15-unit erosion). |
| `zone.overlap` | VAL-165 | warn | O | P1 | full | Two zones overlap by > 5% of the smaller (warn for the same kind, info otherwise). |
| `zone.free_room` | VAL-166 | warn | H | P1 | full | `findFreePositions` cannot place the expected number (config slots, else 8) spaced 40 apart. |

A zone "has no walkable area" below `min(100, half its area)` walkable square units (`zoneFloor` in `stats.js`): a tiny zone that
is fully on open ground is just tiny (`zone.min_area`).

#### cz.* (ground colour zones; array order is paint order)

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `cz.fully_shadowed` | VAL-170 | warn | O | P1 | full | A ground colour zone is < 5% visible under later ones. Generated paint is exempt (see `cz.partly_shadowed`). |
| `cz.partly_shadowed` | VAL-171 | info | O | P2 | full | 5-30% visible. The base ground wash (the first colour zone covering at least half of the territory with no such blanket under it) is exempt: it is meant to be painted over; `cz.fully_shadowed` still applies to it. **Generated paint stacks its own pieces on purpose** (a gradient is NESTED discs painted largest first, a lake is shore under water under depth rings): the bands of a gradient (roles `halo`, `rim`, `deep`, and the camp clearing) are never judged, and a zone is not shadowed by a later zone of the SAME generated feature (same root tag, both with a `role`). Hand-made paint and a biome under another feature are judged as before; a band still covers what lies under it. |
| `cz.unpainted_territory` | VAL-172 | info | O | P1 | full | Part of the territory has no ground colour: info above 1%, warn above 10%. |
| `cz.sliver` | VAL-173 | warn | H | P1 | full | A (non-road) colour zone is thinner than 10 units everywhere. |
| `cz.edge_range` | VAL-174 | warn | O | P1 | full | A colour zone or road has a `feather` outside 0..255, an `edge` outside 0..1.2, a `height` outside -2000..2000 (cm) or an `order` that is not an integer in -1000..1000, or one that is not a number: the client ignores it and uses the default (the colour's edge, height 0, order 0). (The editor's loader drops such a value when a source is read; the ops refuse it; this reports one that is in memory.) |

#### decor.*

The type of a decor object is checked against the public decor registry (`shared/maps/decor_registry.json`, `<shared dir>`, env `MAP_AGENT_DECOR`: `lib/decor/registry.js`), which a
map with decor needs to be compiled at all (`compile.throws` / `CMP-003` say so). The footprints are part of the compiled map, so `reach.*`, `obst.sealed_gap` and
`road.crosses_obstacle` already see them; the checks below are the ones only a prop needs.

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `decor.type_unknown` | VAL-210 | error | O | P1 | full | A decor object has a type that is not in the registry (the close ids are named): the map cannot be compiled. If the registry itself cannot be read this is ONE info (the objects were not checked) next to `compile.throws`. |
| `decor.in_obstacle` | VAL-211 | warn | O | P1 | full | The foot point (or a corner of the footprint) of a decor object lies inside a drawn obstacle (invisible and passable obstacles do not count): it is hidden or floats on it. |
| `decor.on_water` | VAL-212 | warn | O | P1 | full | A decor object stands on water: the top ground paint under it is a water zone (`role` `water` or `deep`, as `lake.add` / `river.add` make them), or it is inside an obstacle of kind `Water` / `Deep`. |
| `decor.near_contract` | VAL-213 | warn | H | P1 | full | A decor object that stops walking sits on Spawn, a Home or another point (its footprint within 30 units), or inside a zone: monsters, resource nodes and NPCs are placed in zones without a walkable test. A passable prop is fine anywhere. |
| `decor.tint_extreme` | VAL-214 | info | O | P2 | full | The `color` of a decor object is more than a factor 2 from the base colour of its type in a channel: the game clamps the tint (0.5 .. 1.99), so it will not look like that colour. |

#### obst.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `obst.baked_stale` (strict) | VAL-180 | warn | O | P0 | full | `bakedObstacles` (non-empty) are stale: the shared predicate compile/stale.js (also PRV-101) - other geometry beyond 0.1% of the area, other polygon counts per colour, or obstacles removed after the bake. Nothing saved is not a finding. The message says "Run compile <map>"; under `--strict` it also says the error is the expected state right after obstacle edits until compile runs (publish compiles first). |
| `obst.sealed_gap` (strict) | VAL-181 | warn | O | P1 | full | A gap between two obstacles is narrower than twice the padding: open in a drawing, sealed in the navmesh. |
| `obst.grid_noop` | VAL-182 | info | O | P2 | full | A grid has only floor cells or only wall cells. |
| `obst.flags_effective` | VAL-215 | info | O | P2 | full | ONE aggregated note when obstacles carry `passable` / `shootThrough` (a `Bushes` polygon that carries exactly the two flags `bushes.add` stores is by design and does not count): the compiled map honours them (a passable obstacle is no wall for walking, a shoot-through one stops no shots and no sight), so a flag set by mistake changes the map (`invisible` needs no note: it is left out of the client files only). (VAL-183 `obst.flags_stored` of the data-only era is retired.) |

#### forest.* and bushes.*

The two vegetation kinds (rows of one table in the editor core, so the checks are written once and run per kind). A forest is an obstacle polygon labelled exactly `Forest` ([forest.add](../ops/README.forest.md)); it blocks like any obstacle, so the checks that read obstacles (`reach.*`, `obst.sealed_gap`, `decor.in_obstacle`, `road.crosses_obstacle`, `terr.obstacle_outside`) already cover a forest on the Spawn, a Home, a zone or a road. A thicket is an obstacle polygon labelled exactly `Bushes` ([bushes.add](../ops/README.forest.md), which stores `passable` and `shootThrough` on it): with those flags it is no obstacle for walking, shots and sight, and the other checks see through it like through a passable one. The five checks below are about the vegetation polygon itself; there is no `bushes.thin` (the game draws at least one bush in any area).

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `forest.kind` | VAL-216 | warn | O | P1 | full | An obstacle with a label that is almost the label `Forest` (`forest`, `Forest ` with a space, `Forests`), or a rect or a grid labelled `Forest`: only a polygon with exactly the kind `Forest` is a forest, every other one is drawn as an ordinary wall. Fix: `shape.set` the kind of the polygon, or make the forest with `forest.add`. Zones and points are not looked at (a zone of kind `Forest` is fine). |
| `forest.flags` | VAL-217 | warn | O | P1 | full | A forest carries `passable` (you can walk through it), `shootThrough` (shots and sight pass) or `invisible` (it is not drawn): the compile honours the flags, but a forest is meant to block both and be drawn. For a wood you can walk through, paint ground instead. |
| `forest.thin` | VAL-218 | warn | H | P1 | full | The polygon offset inward by 18 units is empty (thinner than 36 units everywhere): the game draws no trees on it, it only blocks. A thin polygon that overlaps or touches another visible forest is part of that wider massif and is not reported; an `invisible` forest is not looked at. |
| `bushes.kind` | VAL-219 | warn | O | P1 | full | An obstacle with a label that is almost the label `Bushes` (`bushes`, `Bush`, `Bushes ` with a space), or a rect or a grid labelled `Bushes`: only a polygon with exactly the kind `Bushes` is a thicket, every other one is drawn as an ordinary wall AND blocks. Fix: `shape.set` the kind of the polygon (and set the flags, below), or make the thicket with `bushes.add`. Zones and points are not looked at. |
| `bushes.flags` | VAL-220 | warn | O | P1 | full | A `Bushes` polygon that is not `passable` or not `shootThrough` (it blocks walking or shots and sight like a wall: the label alone does not change that), or that is `invisible` (it is not drawn). A proper thicket carries both flags, which `bushes.add` stores; it then needs no `obst.flags_effective` note either. Fix: `shape.set` the flags, or re-make it with `bushes.add`. |

#### look.* (the parchment look)

Vocabulary and ops: [lib/ops/README.look.md](../ops/README.look.md) (`heightCm`, `depthCm`, `drawnOnly`, `hole.add`, `look.set`); the kinds, ranges and limits live in `lib/kernel/look.js` and `lib/kernel/limits.js`
(`LOOK_MASS_TOLERANCE` 24, `LOOK_DOOR_SIDE_WALL` 40, `LOOK_HOLE_BLOCKER_FRACTION` 0.2). A drawn-only obstacle (`passable` + `shootThrough`) and a Hole block nothing, so `reach.*`, `obst.sealed_gap`, `road.crosses_obstacle`
and every blocker-based check already ignore them; `obst.flags_effective` and the `--lint` obstacle metrics also leave them out. **Every check below runs on every map**: the client has one look, so a map
without a `look` is parchment too (`VAL-241` `look.missing_look`, "fields but no look", is retired and its number is not reused). The picture means: every visible obstacle that is not a Hole, a plant (Forest, Bushes) or a floor (Room, Courtyard). Two checks need a compiled map and a territory (`hole_over_blocker`, `mass_mismatch`).

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `look.height_range` | VAL-230 | error | O | P1 | full | An obstacle's `heightCm` is not a whole number of centimetres from 1 to 5000, or a Hole carries one (a Hole has none). |
| `look.depth_range` | VAL-231 | error | O | P1 | full | A Hole's `depthCm` is not a whole number from -2000 to 2000, or a shape that is not a Hole (kind `Hole`) carries a `depthCm`. |
| `look.hole_flags` (strict) | VAL-232 | error | O | P1 | full | A Hole that is not `passable` blocks walking like a wall (error); one that is passable but not `shootThrough` blocks shots and sight (a warning, an error under `--strict`). Fix: re-make it with `hole.add`, or `shape.set fields.drawnOnly = true`. |
| `look.kind_near` | VAL-233 | warn | O | P1 | full | An obstacle label is almost one of the look kinds `Building`, `Wall`, `Fence`, `Rock`, `Cliff`, `Hole`: another case (`hole`), a trailing space (`"Building "`) or a plural (`Holes`, `walls`). The client reads the case-insensitive spelling, but a space or a plural makes it a building; spell it exactly. |
| `look.color_format` | VAL-234 | error | O | P1 | full | The colour of a Hole, of an obstacle with a `heightCm` or of a drawn-only obstacle is not written `#rrggbb`. (`schema.color_format` judges every other colour, more loosely.) |
| `look.color_missing` | VAL-235 | info | O | P2 | full | A Hole with the role `room`, `yard` or `recess` at depth 0 has no colour: the client fills nothing, the ground shows through (a Hole with a depth, or a door, has its own default or is meant as an opening). |
| `look.hole_over_blocker` | VAL-236 | warn | H | P1 | full | A depth-0, colourless (opening) Hole has more than 20 % of its area inside the movement-blocker union (`movementUnion`): the drawing opens a wall that the collision keeps closed. |
| `look.door_no_mass` | VAL-237 | warn | O | P1 | full | A Hole with the role `door`, `room` or `recess` overlaps no drawn mass (any visible Building, Wall, Rock ...): it cuts nothing. |
| `look.door_wall` | VAL-238 | warn | H | P1 | full | A `door` Hole cutting a drawn wall (kind class Wall/Fence) is narrower across the wall than the wall is thick (a notch, not a way through), or leaves under 40 units of wall beside it on a side (the wall must fill a 40-unit strip as thick as the wall beside the door; a door within 40 units of a corner of the wall is therefore reported too). The wall direction and thickness come from the wall piece the door overlaps most. |
| `look.mass_mismatch` (strict) | VAL-239 | warn | H | P1 | full | The drawn buildings and walls (class Building/Wall: Building, House, Temple, Wall, Fence and every unknown kind; the OPENINGS cut out of them, i.e. Holes with no colour at ground level) against the movement blockers of the same classes: the SAME comparison the `lookdiff` preview layer draws (`lib/geom/mismatch.js`, one function for both). Ground only one side covers is reported when it is at least 24 units wide (LOOK_MASS_TOLERANCE; narrower strips and specks under 4 u^2 are ignored, the corners of wide pieces are kept): "a drawn wall nothing blocks" (warn, an error under `--strict`) or "a blocker nothing draws" (info). Invisible barriers of kind `Water`/`Barrier`, plants, Rock and Cliff are left out; a Hole that draws a floor (colour, or a level other than 0) is drawn ground. A closed ring of collision encloses its inside, and an opening cut over the gap of a ring closes it, so a thin invisible collision ring under a solid roof, with a door notch over its gap, is the same house. |
| `look.vertex_budget` | VAL-240 | error | O | P1 | full | A drawn (not invisible) obstacle polygon, a Hole included, has more than 250 vertices. |
| `look.decor_on_mass` | VAL-242 | info | O | P2 | full | At least 95 % of a decor footprint lies under a drawn mass (and outside every Hole): the roof is drawn over the prop. |

#### road.*

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `road.dead_end` | VAL-186 | warn | H | P1 | full | An end of a road (`road.path`) is within 40 units of no other road's edge, no road area (`road.area`) and no doorstep of a `house.add` building (90 units), and not within 700 units of the territory edge (a road that runs off the map, under the haze, is fine): the road leads nowhere. The three layers of a road stack (same centre line) count as ONE road. A long road routed in pieces joins its own pieces. ONE finding per road naming the free end(s). Needs a territory. Fix: run it into another road or a road area (a `road.area` snaps to roads near it), take it to a doorstep with `house.road`, or remove it. |
| `road.entrance_unreached` | VAL-185 | warn | H | P1 | full | A building made by `house.add` (it carries its doorstep as `entranceX` / `entranceY`: the middle of the outer end of its entrance) has a road or a road area (`road.area`) within 300 units (`DOOR_ROAD_REACH`), but none reaches the doorstep (the road's edge, i.e. the centre line minus half the width, or the area's outline, is more than 60 units away): the picture shows a door with no way to it. A building with no road within 300 is fine: a road that long would be out of proportion (nobody expects one). ONE finding per building with the distance and the nearest road. Fix: a short road or `road.area` from the road to the doorstep, or turn the building (`face` / `rot`) so the entrance looks at the road. |
| `road.crosses_obstacle` | VAL-184 | warn | O | P1 | full | A road centre line (`road.path`) touches or enters the merged raw obstacles (a wall, a cliff, an invisible water barrier): the road is drawn across something the player cannot cross. ONE finding per road with the number of places it runs through obstacles and the first one. A road that passes through a gap (gate, ford, bridge opening) does not touch the obstacles and is fine. Fix: draw it with `road.route` (it goes around obstacles and through the openings) or open a gap where it crosses. |
| `road.edge_in_obstacle` | VAL-243 | warn | O | P1 | full | The BODY of a road (its strip, not only its centre line) lies over what blocks walking (a wall, a rock, a forest, a water barrier) by at least 600 square units. Roads made by `house.road` are skipped (they touch their building on purpose). Fix: `road.repel`, `road.trim`, or the `roads` param of the rock / forest op |

#### lint.* (opt-in `--lint`, all heuristic, info only)

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `lint.cover_ratio` | VAL-190 | info | H | P2 | full, --lint | Obstacle cover < 2% (very empty) or > 40% (cramped). |
| `lint.empty_blob` | VAL-191 | info | H | P2 | full, --lint | An empty circle of walkable ground larger than `lintEmptyBlobRadius` (600). |
| `lint.size_variety` | VAL-192 | info | H | P2 | full, --lint | >= 10 obstacles in fewer than 3 size classes (factor-2 steps). |
| `lint.rotation_variety` | VAL-193 | info | H | P2 | full, --lint | >= 8 rectangles, all axis-aligned. |
| `lint.regularity` | VAL-194 | info | H | P2 | full, --lint | Clark-Evans R of the obstacle centres > 1.3 (mechanically regular). |
| `lint.symmetry` | VAL-195 | info | H | P2 | full, --lint | > 80% of the obstacle centres have a mirror/180 degree twin about the territory centre. |
| `lint.zone_shape_variety` | VAL-196 | info | H | P2 | full, --lint | >= 4 zones with a compactness spread < 0.1. |
| `lint.palette` | VAL-197 | info | H | P2 | full, --lint | Fewer than 3 or more than 12 ground colours. |

#### contract.* (opt-in `--config <server config dir>`; skipped and listed otherwise)

The directory holds `npcs.json poispawners.json resourcenodes.json triggers.json` (arrays; missing files count as empty); rows
are filtered by `LocationMapId === mapId`. Zone-shaped trigger sub types (ordinals 0,1,2,5,7,12) resolve by zone name, the
rest by point name.

| id | code | default | O/H | tier | level | what |
|---|---|---|---|---|---|---|
| `contract.config_unreadable` | VAL-064 | error | O | P1 | full, --config | A server config file could not be read (or the directory has none). |
| `contract.zone_ref_missing` | VAL-060 | error | O | P1 | full, --config | A spawner / resource / zone-shaped trigger row references a zone the map lacks. |
| `contract.work_zone_missing` | VAL-061 | error | O | P1 | full, --config | An NPC `Job.WorkZone` is missing (the server THROWS). |
| `contract.spawn_point_missing` | VAL-062 | error | O | P1 | full, --config | An NPC `SpawnPoint` is missing (the server THROWS). |
| `contract.point_ref_missing` | VAL-063 | error | O | P1 | full, --config | A point-shaped trigger / fixture references a point the map lacks. |
| `contract.npc_home_missing` | VAL-200 | warn | O | P1 | full, --config | A Civilian/Merchant without `SpawnPoint` and without "<Name> Home" (it would stand at Spawn). |
| `contract.unused_zone` | VAL-201 | info | O | P2 | full, --config | A zone no config row references. |
| `contract.orphan_home` | VAL-202 | info | O | P2 | full, --config | A "<X> Home" point with no NPC named X. |

`VAL-099` (error) is the finding for a check that crashed (a bug or data a check cannot digest); the other checks still run.

## 5. How the geometric verdicts are made

* **Walkable area** = `buildOutputs(model, territory.polygons)` (PURE: the same bake `compile` runs: territory inset by padding
  minus padded obstacles), taken from the server GeoJSON as ExPolygons. Baked once per context.
* **Reachability** is NOT "same ExPolygon" (two lobes joined by one pinch vertex bake into ONE ExPolygon but are not walkable).
  It is: components of the walkable area eroded by 0.5 unit (round joins); `compOf(p)` = the component containing `p`, else the
  nearest one within 1.5 of its boundary; Spawn's region = its component grown back by 0.5. A point counts as standing on
  walkable ground when it is inside it or within 1.0 of its edge (rounding of authored coordinates).
* **Narrow passage** = erosion ladder. The needed navmesh corridor is `minCorridor - 2 * padding` (55 at the default); the
  walkable area is eroded by `r = that / 2 - 0.5` (the 0.5 keeps a corridor of exactly the minimum legal: 75 passes, 74 is
  flagged). The eroded "pieces" are grown back by `r`; what is left of the walkable area is residue, and a residue fragment
  that touches >= 2 distinct pieces of the same connected component is a neck (corner wedges and dead ends touch one piece and are
  ignored). Its width is bracketed with the ladder `[0.5 2 5 10 15 20 25 30 40 50 60]`: nav width in `(2 r_k, 2 r_k+1]`, authored = nav + 2 * padding.
* **Thin pocket** = the other half of the same opening. The residue of the opening (what is thinner than the corridor) that is NOT a neck is cut
  of zero-width bridges (shrunk by the 0.5 reach threshold: Clipper joins the corner wedges along every wall that is flush with the opened
  region), and each fragment that touches ONE piece, is reachable from Spawn, has at least 20 u^2 and a longest extent of at least `--min-corridor`
  is a pocket: a dead-end strip or wedge. A 90 degree room corner is about 0.7 * (corridor - 2 * padding) long and never qualifies; two walls
  converging at less than about 40 degrees do. Reported at the pocket's middle (`location`) with `data.tip` = the dead end, `length`, mean width,
  and the area it opens into. Typical cause: a cliff that leaves a sliver against the territory edge. (On the pilot map the four it found are exactly
  the cells the raster travel field used to call "unreachable".)
* **Sealed gap** = `closing(obstacles, padding) - obstacles`, fragments touching >= 2 distinct merged obstacle polygons.
* **Travel field** = first-order fast marching on a raster (section 7); verdicts never come from it.
* **Exact paths / line of sight** = an edge-gridded `Domain` (closed-region semantics like NTS `Contains`/`Intersects`) and a lazy
  A* over the reflex vertices of the walkable area (caps: 4000 pops, 300000 segment tests; past them the raster field answers).

## 6. The report

`validate` returns an envelope whose `result` IS the report plus a `text` form; `diagnostics` holds the same findings as
toolkit Diagnostics (`code` VAL-NNN, `level`, `message` prefixed by the check id, `where` with `x`/`y` for anything located,
`hint` = the suggestion, "blocking because of --strict" when promoted).

```jsonc
{
  "schema": "map-validation-report/1", "mapId": "demo", "ok": true,          // ok = no error-level finding
  "level": "full", "strict": false, "lint": false,
  "inputs": { "padding": 10, "territory": { "kind": "rect", "spec": "rect:4000x4000", "fingerprint": "...", "polygons": 1,
              "vertices": 4, "area": 16000000, "bounds": {...} }, "minCorridor": 75, "decorativePointKinds": ["Tower"],
              "config": null, "maxFindingsPerCheck": 50 },
  "summary": { "errors": 0, "warnings": 1, "info": 0, "byCheck": { "cz.unpainted_territory": 1 } },   // true counts, also beyond the cap
  "checksRun": ["cz.fully_shadowed", "..."], "checksSkipped": [ { "id": "contract.zone_ref_missing", "reason": "no --config" } ],
  "stats": { "counts": {...}, "walkable": { "exPolygons": 1, "area": 15792002, "components": 1, "pctOfTerritory": 98.7, "spawnComponentAreaPct": 100 },
             "obstacles": { "unionPolygons": 1, "area": 39998, "coverPct": 0.2 } },
  "findings": [ {
    "id": "reach.point_unreachable", "code": "VAL-151", "severity": "warn",
    "message": "point \"Hermit Home\" (Home) at 1200,1200 is walkable but cut off from Spawn (a pocket of ...)",
    "subject": { "kind": "point", "id": "uuid", "name": "Hermit Home", "index": 2, "feature": "hermit-hut" },   // feature: only for a shape an op made
    "location": { "x": 1200, "y": 1200 },                    // world units, Y down; { x, y, bbox } for areas
    "data": { "pocketArea": 67600, "pocketContents": ["point \"Hermit Home\""] },
    "suggest": { "text": "open a corridor at least 75 units wide ...", "nearestWalkable": { "x": 1, "y": 2, "distance": 3 } },
    "fingerprint": "reach.point_unreachable|<id>|1200,1200",  // for compareReports
    "strict": true                                            // only when --strict promoted it
  } ],
  "text": "map-validation demo  level full ...\nRESULT: PASSED  0 error(s), 1 warning(s), 0 info"   // command result only
}
```

* **Which feature.** A finding about a shape that an op made names the feature it belongs to: `subject.feature` is the tag path of the shape's ops-owned group (`hamlet~houses~elder-marens-house`, `forest~accents`; the part before the first `~` is the `as` to edit), the message ends with `[feature: <tag path>]`, and the diagnostic's `where.feature` (also in the `examples` of an aggregated group) carries it. A loose shape (hand-made, or in a plain editor group) has none and its message is unchanged. The fingerprint does not include it.
* No timestamps and no timings: the same content gives byte-identical JSON and text. Findings are sorted by severity (error,
  warn, info), check id, subject, position. At most `maxFindingsPerCheck` per check are listed; the rest is folded into
  `data.more` of the last listed one, the `summary` counts stay true.
* **Noise control.** From 4 findings of ONE check at ONE severity (`terr.colorzone_outside`: from 2) the text form and the `diagnostics` carry ONE
  line / diagnostic for the group: message `<id> x<count>: <worst message>`, `count` = the true number, `where` = the worst finding (highest
  `weight`, else the first), `examples` = up to 3 more places. `report.aggregated` lists the groups (`id severity count worst examples strict?`); the
  JSON `findings` still list every finding up to the cap and `summary` counts are always true. Severities are unchanged: an aggregated group of errors is
  an error diagnostic. A name that more than one shape of its kind carries (two rects called "Woodpile") gets `[the name is not unique: <kind> #<index>,
  id <id8>, at x,y]` appended to the message, and the obstacles named in a sealed-gap message carry index, id and centre.
* **`result.summary`** (the command's `summary`, at most ~2 KB, kept inline when the full report is spilled to a file): `ok level strict errors
  warnings info checksRun checksSkipped byCheck{top 10} walkablePct spawnRegionPct components top[{level id count? at message}] moreLines`.
  It replaces the report's own `summary` counts in the envelope; `result.counts` keeps the complete ones.
* An envelope longer than 20000 characters spills into `work/<id>/out/last-result.json` (R0 behaviour): read it from there, or
  look at the first 20 diagnostics (errors first) the printed envelope keeps.
* Text form: header, `ERRORS (n)`, `WARNINGS (n)`, `INFO (n)` (10 lines) sections, then `RESULT: PASSED|FAILED ...`.
* Library: `validateMap(model, territory, options)` / `runValidation(ctx, options)` -> `{ report, findings, diagnostics, timingMs }`,
  `formatReportText(report)`, `compareReports(before, after) -> { fixed, introduced, unchanged }`, `findingToDiagnostic`.

## 7. The travel field (FROZEN interface, used by the preview heat layer)

```js
import { travelField } from '../validation/field.js';
travelField(model, territory, from /* {x,y} | undefined = the Spawn point */, opts /* { cell = 25, decorRegistry: a registry or its file, for a map with decor } */) -> {
  originX, originY, cell, cols, rows,
  dist: Float32Array(cols * rows),   // row-major; cell centre = (originX + (col + 0.5) * cell, originY + (row + 0.5) * cell)
                                     // -1 = not walkable;  Infinity = walkable but NOT reachable from `from`;  else path distance in world units
  from: { x, y }, speedUnitsPerSec: 100                // seconds = dist / 100
}
```

First-order fast marching (Eikonal, unit speed, 4-neighbour upwind), 25-unit cells ~30 ms on the real map, mean error ~2% (max
~10%, always an overestimate) against the exact geodesic. The grid is aligned to multiples of `cell` and covers the territory;
for a territory that would need more than 6,000,000 cells the cell size is doubled until it fits (the returned `cell` says what
was used). A feature narrower than one cell can vanish from the raster, and a cell that touches the main area only diagonally is cut off from the 4-neighbour march:
reachability verdicts never come from it, and every raster region the march calls unreachable is CONFIRMED against the exact reachability before it is
reported or painted: a region whose cells lie in the origin's component of the walkable area (reach.js) is reachable and gets distances (the exact
shortest path from the origin to up to 5 cells of the region, then the raster march inside it; at most 60 exact searches per field). Only regions in
another component stay `Infinity`. `fieldSummary` says how many were bridged (`bridged: { regions, cells }`, also `fieldGaps(field)`). Not covered: a
raster that connects two cells across a wall thinner than `cell - 2 * padding` (5 u at the default). Also exported:
`sampleField(field, x, y)`, `fieldSummary(field)`, `marchMask(...)`. Throws `QRY-004` when there is neither a Spawn nor an origin.

## 8. Query reference

`query <map> <what> [flags]`. Flags are flat (the CLI cannot carry objects): `--x --y --x2 --y2 --r --id --name --kind --like --bbox
--rect --limit --offset --count --spacing --cell --anywhere --no-clamp --batch --stale-of`. A NEGATIVE number needs the `=` form: `--x=-250`, `--bbox=-100,-100,100,100`
(`--x -250` is rejected by the argument parser: CLI-002 "ambiguous").
**Rectangles:** `--bbox minX,minY,maxX,maxY` is TWO CORNERS; `--rect x,y,w,h` is the same box as corner + size (the form `preview --crop` takes);
the two are exclusive. A `--bbox` that looks like it was written as x,y,w,h (a square `a,a,c,c` with a negative corner whose second pair is not its
mirror, or a corner box under 5% of the territory in both directions) is still answered as corners and gets the warning `QRY-105` that names both boxes. Every result is plain JSON in world units (Y down) with deterministic ordering.

| what | flags | result |
|---|---|---|
| `summary` | | `mapId name padding territory counts kinds extent obstacles walkable spawn`, and `forests { count area massifs invisible? }` for a map with a Forest polygon and `bushes { ... }` (the same figures) for a map with a Bushes polygon (`count` polygons, `area` of their union, `massifs` the merged pieces the game draws) |
| `names` | | every zone and point EXACTLY as written: `zones[{name kind x y area id index}]` (zone x,y = centroid), `points[{name kind x y id index}]`, `duplicates`, sorted by name. Use it to report the contract names back. |
| `list` | `--kind obstacle\|rect\|polygon\|grid\|forest\|zone\|point\|decor\|colorzone\|road\|baked\|all` `--like TEXT` `--bbox` `--limit` `--offset` | `total counts facets{zoneKinds pointKinds obstacleKinds? duplicateNames} items[{id kind name subkind color bbox area invisible passable shootThrough}] (the obstacle flags only when true; `subkind` is the kind label of a zone, a point or an obstacle that has one, `obstacleKinds` counts the labels of the obstacles when any has one; `--kind forest` / `--kind bushes` = the obstacle polygons labelled `Forest` / `Bushes`)` (+ QRY-103 when paged) |
| `at` | `--x --y [--r 20]` | `inTerritory distToTerritoryEdge nearestTerritoryEdge{x y} (the raw edge: padding NOT subtracted) walkable component reachableFromSpawn (`null` until the map has a Spawn and has been compiled once) inObstacle obstacles[{id kind name cell invisible passable shootThrough}] (the flags only when true; `inObstacle` / `distToNearestObstacle` are about what stops walking) inPadding distToNearestObstacle distToWalkableBoundary (padding and obstacles included) nearestWalkable zones[] colorZoneTop{index kind color stackDepth} points[{name kind distance}] (within r)`; on a map with decor also `decor[{id type scale flip stopsWalking stopsShots x y distance}]` (the props whose footprint holds the position) and `decorNear` (those within r by their foot point, nearest first)` |
| `nearest` | `--x --y [--kind] [--like] [--limit 3] [--r maxDistance]` | `results[{id kind name distance nearestPoint inside}]` (grids count by their wall cells) |
| `measure` | `--id` or `--name` | per object: `bbox centroid area perimeter vertexCount winding simple compactness`; zones/colour zones add `fillRatio fallbackProbability minWidthBracket outsideTerritoryFraction walkableArea walkableFraction reachableFraction obstacleCoverFraction`; rect/grid `center size rotationDeg grid{cols rows cellSize wallCells}`; an obstacle with a label adds `obstacleKind`, a Forest polygon `forest{widthBracket widthEstimate drawsTrees blocksWalking blocksShots drawn}` and a Bushes polygon `bushes{widthBracket widthEstimate blocksWalking blocksShots drawn}` (the width bracket is the erosion ladder of `minWidthBracket`, `drawsTrees` is false when a forest is thinner than 30 units; `blocksWalking` / `blocksShots` are false for a thicket that carries the flags); point `x y walkable reachableFromSpawn nearestWalkable` (QRY-104 when a name matches several) |
| `free` | `--name ZONE`/`--id ZONEID`/`--bbox` (else the whole walkable area) `--r 20 --count 1 --spacing 2r --cell 10 [--anywhere]` | `positions[{x y clearance}] requested found exhausted region radius spacing cell coarsened algorithm` |
| `empty` | `--name/--id/--bbox`, `--cell` | the largest empty circle of walkable ground: `center radius accuracy limitedBy` |
| `los` | `--x --y --x2 --y2` | `movementClear` (segment inside the walkable area, `IsPathClear`), `sightClear` (raw obstacles not touched, `HasLineOfSight`), `firstMovementBlock`, `firstSightBlock` `{x y t}` |
| `path` | `--x --y --x2 --y2 [--no-clamp]` | `reachable length straightLength detourRatio waypoints exact clamped{from to}` (endpoints off walkable ground are moved to the nearest walkable point, QRY-101; exact path, QRY-102 when the search cap forced the raster approximation) |
| `tags` | `[--like TEXT] [--batch LABEL] [--stale-of FILE] [--tree] [--limit --offset]` | the features the ops made (groups with a `genTag`): `total otherGroups batches{label: {features, newestRev}} tags[{tag groupId shapes kinds ids op batch rev bbox}]` plus, for features in a tree, `parent` / `parentMissing` / `children` / `subtreeShapes` on the entry and a nested `tree[{tag shapes subtreeShapes op children[]}]` of the matched features (returned when any feature has a parent or children, or with `--tree`; with `--like` a matching feature keeps ALL its descendants in the tree, also an adopted child whose tag lacks the text, while the flat `tags` list stays the filter); read defensively (a group without provenance has nulls). `--stale-of batch.json` lists only the features of THAT batch's label that its ops no longer create (what apply reports as OPS-118) |
| `decor` | | the decor types an agent may place: `groups[{id label types[{id label description color passable shootThrough blocks footprint{shape width depth} here}]}]` (colour = the base colour of the type; `blocks` says in words what it does to walking and shots; `here` = how many props of THIS map have the type), `lines` (the same as one line per type), `notes` (the rules of the decor system), `usage{decor stopWalking unknown[{type objects}]}`, `file`, `version`. QRY-006 when the registry file is missing or invalid. Nothing else of the registry file is ever shown |
| `palette` | | the named ground colours an agent may pick: `colors[{id label color note zones}]` (`zones` = how many colour zones of THIS map have exactly that colour), `lines` (the same as one line per colour), `notes` (a ground zone is a polygon and a colour; the palette is a menu), `usage{colorZones withPaletteColor otherColor}`, `counts{colors}`, `file`, `version`. QRY-005 when the palette file is missing or invalid. `list` items and `at` (`colorZoneTop`) show a zone's `color` |
| `field` | `[--x --y] [--cell 25]` | `from cell cols rows walkableCells reachableCells reachableFraction maxDistance maxSeconds farthest speedUnitsPerSec unreachableRegions[{cells area bbox}] bridged{regions cells}` (units AND seconds at 100 u/s; `unreachableRegions` are confirmed against the exact reachability, section 7) |

Every query also returns a small `summary` (its headline numbers, at most ~2 KB: `at` the verdict booleans and distances, `field` the reachable fraction and the first regions, `list` the total and the first 8 rows, `tags` the features, ...), which the envelope keeps inline when the result is spilled to a file.

`free` guarantees (every returned position is verified exactly, the raster only proposes candidates): integer coordinates, inside
the region, at least `r` of free walkable ground around it (measured from the walkable boundary, which already keeps the padding
from every obstacle: `r = 0` means "any walkable ground"), at least `spacing` apart, outside every `avoid` circle, reachable from
Spawn unless `--anywhere`. Candidates are ranked by clearance (capped at 3 r) with ties broken towards the middle of the region, so
positions fill it from the middle outwards. `exhausted` is true when fewer than `count` fit.

Examples:

```
query ashen summary
query ashen names
query ashen at --x=-250 --y=1200 --r 60
query ashen nearest --x 100 --y 100 --kind obstacle --limit 3
query ashen measure --name "Camp A"
query ashen free --name "Camp A" --r 40 --count 6 --spacing 90
query ashen los --x=-1000 --y=0 --x2 0 --y2 0
query ashen path --x=-1000 --y=0 --x2 800 --y2 600
query ashen field --cell 50
validate ashen --strict --lint --config ../../server/src/Data/config
```

Library (the later composites round reuses `findFreePositions`, `largestEmptyCircle`, `isFree`, `lineOfSight`, `path`):

```js
import { createMapQuery, queryMap } from '../query/index.js';
import { contextFor } from '../validation/context.js';
const q = createMapQuery(contextFor(model, territory, { mapId }));   // cached by content: sha256(map) + territory fingerprint
q.findFreePositions({ within: { zone: 'Camp A' }, radius: 40, count: 6 });   // within: { zone } | { polygon } | { bbox } | { circle }
q.path({ x: 0, y: 0 }, { x: 500, y: 500 });  q.lineOfSight(a, b);  q.isFree(p, r);  q.travelField();  q.at({ x, y });
```

## 9. Files

```
lib/validation/  codes.js (check catalogue + codes)  context.js (MapContext, contextFor cache)  validate.js (runner)  report.js
                 field.js (travelField)  reach.js (components)  passages.js (narrow passages, thin pockets, sealed gaps)  stats.js (zone figures, mapStats)
                 checks/{schema,geom,terr,name,compile,reach,zone,cz,obst,vegetation,look,road,lint,contract}.js + index.js + util.js
lib/geom/        the generic geometry the tracks share: poly.js (areas, bounds, polygon problems, firstCrossing) clip.js (THE Clipper layer:
                 regions, booleans, offsets) region.js (point-in-region, nearest boundary, interior point) raster.js (scanline + distance
                 transform) visibility.js (Domain, shortestPath)
lib/query/       codes.js index.js run.js lookup.js geometry.js at.js nearest.js measure.js inventory.js route.js free.js tags.js palette.js summary.js
lib/commands/    validate.js query.js
tests/validation/  tests/query/
```

## 10. Not verified / known limits

* NetTopologySuite behaviour was not run: whether the server's triangulation rejects a pinched ring, how `Contains` treats a
  self-intersecting zone. The checks are conservative about both (pinch is a warning, a crossing zone an error).
* `path` lengths are exact for the walkable polygon but not bit-identical to the server's triangulation + funnel route.
* The visibility search is lazy and capped; a very dense map (thousands of obstacles) falls back to the raster approximation.
* A gap between an obstacle and the territory EDGE narrower than twice the padding is not reported as a sealed gap (a dead-end sliver it leaves open is
  reported by `reach.thin_pocket`).
* The contract cross-check reads a synced snapshot of the Google Sheet and may lag it.
* The ExPolygon helpers (offset / union / difference / intersection / xor with holes, point-in-region, nearest boundary) are the
  shared `lib/geom/{clip,region,poly}.js` (consolidated after the first audit; this track used to carry its own copy).
