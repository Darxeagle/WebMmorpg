# map-agent: design WebMmorpg maps from the command line

`map-agent` is a toolkit for an AI agent (and the human who launches it) to design a map as data: a territory outline, obstacles, ground
colour, zones and named points. You describe the map in JSON **batch files**; the tool applies them, checks them, draws PNG previews you
can look at, compiles them and publishes them into `shared/maps/`. Plain Node, no installs, one JSON answer per command.
Human launching an agent: hand it a brief (theme, size, which camps, NPC homes and points with their exact names and why), tell it to
rehearse with `--shared` pointing at a scratch dir, and decide yourself whether it may publish for real. In this repo the
`level-designer` agent does this job.

## Golden rules

1. **Work in the work copy.** `init` creates it (`tools/map-agent/work/<map>/`, gitignored). Never edit `shared/maps/**` by hand, neither the
   map `.json` nor the compiled files. **`publish` is the only writer** of `shared/maps/<map>/`, and it sits behind guards (below).
2. **Names are a contract.** `Spawn`, `<Npc> Home`, zone names, gate names are looked up by exact text by the server, the Google Sheet rows
   and the C# tests. After the first publish, removing or renaming one is refused unless you say so (`confirmRename`, `--allow-rename`).
3. **A map is painted from masses, washes and cut-outs.** The map is drawn in the parchment look (section "The parchment look"): ground colour washes, masses with a height
   and a colour (buildings, walls, rocks, cliffs), and cut-outs (`Hole`) for doors, yards and pits. Relief is a few big organic masses. A forest is ONE `forest.add` polygon:
   impassable, it blocks shots, and it is drawn as a calm green wash with a thin line and a long south-east shadow. A thicket you walk and shoot through is ONE `bushes.add`
   polygon (drawn as its ground patch). Never one obstacle per tree, bush or rock. There are no sprites and no tree marks: decor props are not drawn (section "Decor").
4. **Units are world units** (1 unit = 1 editor pixel; the heat map assumes 100 units/s; a monster camp is 300-450 across, a building 250-600, a wall
   27-40 thick, a collision door 100). Angles are degrees clockwise on screen, 0 = east, y points down. Coordinates are whole numbers.
5. **`navMeshPadding` is 10** (the actor radius; `init` sets it, the editor default 24 is a trap). Two obstacles with an authored gap `g`
   leave a walkable corridor of `g - 20`; the **minimum corridor is 75** authored units (`validate --min-corridor`).
6. **Validate is not enough, look.** A map that passes `validate` can still be ugly or boring: judge the PNG (see the rubric).
7. **Rehearse in scratch.** The server auto-loads every `shared/maps/**/*.server.geojson`: never publish a throwaway map into the real
   shared dir (use `--shared`/`MAP_AGENT_SHARED`, below).

## Run it

Run from the repo root. `map-agent` on this page stands for the whole command (define it once per shell):

```text
node tools/map-agent/bin/map-agent.mjs <command> [arguments] [--flags]
bash:        map-agent() { node tools/map-agent/bin/map-agent.mjs "$@"; }
PowerShell:  function map-agent { node tools/map-agent/bin/map-agent.mjs @args }
```

Every command prints ONE JSON envelope on stdout (ASCII only): `{ ok, command, map, rev, result, diagnostics, artifacts }`; exit code 0
when `ok`, else 1. `rev` is the map revision after the command. Where a result can be big (`apply validate preview query compile publish info
history`) `result.summary` is the small answer (about 2 KB): read it first.
Each diagnostic is `{ level: error|warn|info, code: "AREA-NNN", message, where: {x, y, name...}, hint }`. A finding that can be located
carries world coordinates in `where`: use them with `preview --crop` / `--highlight` and `query at`.

Global flags `--root <dir>` (work copies, default `tools/map-agent/work`) and `--shared <dir>` (where `publish` writes, default
`shared/maps`), or the env vars `MAP_AGENT_ROOT` / `MAP_AGENT_SHARED`. For the walkthrough below point only the shared dir to scratch:

```sh
export MAP_AGENT_SHARED=/tmp/ma-shared      # PowerShell: $env:MAP_AGENT_SHARED = "$env:TEMP\ma-shared"
```

## The design loop, with a worked example

`init` (once) -> write a batch file (its first op is `look.set`, optional: a map without a `look` is parchment) -> `apply` -> `validate` -> `preview` -> **look at the PNG** (the schematic look layers, then `--look parchment` for the real
render) -> adjust the batch -> `apply` again -> ... -> `compile` -> `validate --strict` -> `bake` -> `publish`. Re-applying a batch replaces what it made, so you iterate by editing one file.
This walkthrough shows the loop on the ground, relief, water, camps and roads (its batch leaves `look.set` out to keep the answers short); masses, heights and holes are in the
farmstead example of "The parchment look", and `publish` bakes first (see "Baking").

**1. Create the map.** The territory is the explicit playable shape: `rect:WxH`, `blob:WxH:seed=N` (organic, deterministic) or
`polygon:<file>`. Map ids are lower-case `a-z 0-9 _ -`.

```sh
map-agent init mill_hollow --territory blob:3000x3000:seed=4 --name "Mill Hollow"
```

Answer: `rev 1`, `result.territory` bounds -1500..1500, area 6568803, `navMeshPadding` 10.

**2. Write the batch** with your file tool as `tools/map-agent/work/mill_hollow/batches/world.json`. The ops are in the order the BATCH
ORDER RULE asks for (section "Batch files"): ground, relief, water, Spawn, camps, roads, rock scatter, biome paint, rim shade last.

```json
{
  "version": 1,
  "map": "mill_hollow",
  "label": "mill hollow world",
  "seed": 4,
  "ops": [
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "polygon.add", "as": "bluff", "name": "Mill Bluff", "kind": "Cliff", "color": "#6a6054",
      "shape": { "type": "ridge", "path": [[1500, 900], [1100, 1100], [700, 1000], [500, 700]], "width": 150, "waver": 0.4, "seed": 14 } },
    { "op": "polygon.add", "as": "belt", "name": "North Cliffs", "kind": "Cliff", "color": "#5f564b",
      "shape": { "type": "edgeBand", "depth": 110, "window": { "from": 215, "to": 335, "feather": 12 } } },
    { "op": "river.add", "as": "river", "name": "Mill River",
      "path": [[-1700, -250], [-800, -400], [200, -300], [1000, -450], [1700, -300]],
      "width": 110, "meander": { "amplitude": 50, "wavelength": 700 },
      "crossings": [ { "kind": "bridge", "t": 0.5, "width": 90, "name": "Mill Bridge" } ] },
    { "op": "barrier.add", "as": "river-barrier", "parent": "@river", "shape": "@river.water", "crossings": "@river" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1250] },
    { "op": "camp.place", "as": "camps", "size": [300, 450], "spacing": 600, "edgeMargin": 300,
      "camps": [ { "name": "Hollow Camp North", "dir": "N" }, { "name": "Hollow Camp East", "dir": "E" } ],
      "avoid": [ { "ref": "@river", "margin": 150 }, { "ref": "@bluff", "margin": 200 } ],
      "paint": { "halo": { "palette": ["#6f8a45", "#5a4d33"], "width": 100 }, "clearing": { "palette": ["#5a4d33", "#7a5b36"] } } },
    { "op": "road.route", "as": "north-road", "name": "North road", "from": "@Spawn", "to": "@Hollow Camp North.centroid",
      "width": 50, "color": "#b59b6a", "via": ["@Mill Bridge"] },
    { "op": "road.route", "as": "east-road", "name": "East road", "from": "@Spawn", "to": "@Hollow Camp East.centroid",
      "width": 44, "color": "#b59b6a" },
    { "op": "scatter", "as": "rocks", "name": "Rock {n}", "count": 12, "avoid": ["roads", "zones", "points"],
      "density": { "noise": { "scale": 700, "seed": 3 } },
      "templates": [
        { "weight": 1, "kind": "polygon", "obstacleKind": "Rock", "shape": { "type": "massif", "rx": [70, 120], "ry": [50, 90], "rot": "any", "satellites": 3 }, "color": { "base": "#8a8478", "variants": 3 } } ] },
    { "op": "paint.patches", "as": "meadow", "name": "Meadow patch {n}",
      "area": { "type": "ragged", "of": { "type": "ellipse", "cx": -700, "cy": -700, "rx": 900, "ry": 600 }, "amp": 60, "scale": 200, "seed": 2 },
      "palette": ["#7d9a4d", "#759448", "#6c8a44", "#86a257"], "inset": 220, "exclude": ["@river", { "ref": "@camps", "margin": 20 }],
      "accents": { "count": 14, "tone": "darker", "avoid": [ { "class": "zones", "margin": 140 } ] }, "order": { "above": "@wash" } },
    { "op": "paint.rings", "as": "rim", "name": "Rim haze {n}", "area": { "type": "territory" }, "mode": "rim",
      "palette": ["#7f8c58", "#aaab7d"], "depth": 220, "ragged": { "amp": 16, "scale": 100, "seed": 3 } }
  ]
}
```

**3. Apply it.** All 12 ops or none; one undo step; `as` names each feature so a re-apply replaces it.

```sh
map-agent apply mill_hollow tools/map-agent/work/mill_hollow/batches/world.json
```

Answer (`result.summary`, trimmed): `rev 2`, `counts: {created 91, changed 0, deleted 0}`, `compileStale: true` (obstacles changed since the
last `compile`), `findings: {error 0, warn 1, info 2}`, `first[0]` = `OPS-101` *polygon "Mill Bluff" lies partly outside the territory (21%
inside)*, and `opLines` = one line per op (`6 camp.place camps +26`, `9 scatter rocks +12`). The full result is big, so it was written to
`work/mill_hollow/out/last-result.json` (info `CLI-101`); the summary stays inline.

**4. Validate.** Read-only; `full` level by default (about a second).

```sh
map-agent validate mill_hollow
```

Answer: `ok: true`, `errors 0, warnings 1, info 2`, `walkablePct 82.5`, `spawnRegionPct 100`. The warning is `VAL-120` *terr.obstacle_outside:
79% of Mill Bluff lies outside the territory*; the info `VAL-171` says only 20% of the East road stays visible under later paint
(`cz.partly_shadowed`).

**5. Look.** `preview` writes a 1400 px PNG (`result.summary.png`, also in `artifacts`); open it with your image reader (the Read tool).

```sh
map-agent preview mill_hollow --name overview1
map-agent query mill_hollow at --x 0 --y 1250
```

What the picture shows: the bluff (south-east) is cut by the dashed territory edge and carries an orange X; the Spawn (white dot, bottom)
sits in the rim haze and both roads fade out before reaching it. The validator only hinted at the second problem (the info above);
`query at` confirms it: `distToTerritoryEdge 58.5`.

**6. Adjust, preview the change before applying it.** Edit `world.json`: the `bluff` `path` becomes
`[[-1100, 450], [-900, 750], [-600, 900], [-300, 950]]` and the `spawn.set` `at` becomes `[0, 1000]`. Then:

```sh
map-agent preview mill_hollow --with tools/map-agent/work/mill_hollow/batches/world.json --diff current --name fix
```

This renders a dry run of the batch on a clone (nothing is committed); the diff marks what would change (`+n` added green, `-n` removed
red dashed, `~n` changed yellow). It has no error and no warning (`findings: 0/0/1`; the info is `OPS-160`, the scatter fits 11 of its 12 rocks), so apply it: the same command as step 3. Answer: `rev 3`, `counts:
{created 0, changed 17, deleted 3}` (the rocks and roads re-fit, the camps stay where they are), the same one info. `validate` now reports
`warnings 0, info 1`.

**7. Compile, check strictly, publish.** `compile` bakes the obstacles the client draws (it is an ordinary revision: `rev 4`);
`--strict` turns the chosen warnings into errors; `publish --dry-run` runs every guard and writes nothing.

```sh
map-agent compile mill_hollow
map-agent validate mill_hollow --strict
map-agent publish mill_hollow --dry-run
map-agent publish mill_hollow
```

`publish` answers `published: true, filesWritten: 5` (`mill_hollow.json`, `.server.geojson`, `.client.json`, `.territory.json`,
`.render.png`) into `$MAP_AGENT_SHARED/mill_hollow/`; publishing the same state again says `unchanged: true` and `PUB-111`. Renaming
`Hollow Camp East` later and publishing is refused: `PUB-005 published names would be removed or renamed` (see "Publishing").

## Command cheat-sheet

`<map>` is always the first argument. Flags with a negative value need `=` (`--x=-250`).

| command | what it does | useful flags |
|---|---|---|
| `init` | create a work copy with a territory, or recreate it from the published map | `--territory <spec>` (required unless `--from-published`), `--from-published`, `--name`, `--padding` |
| `info` | revision, counts, compile and publish state | |
| `territory` | show the territory, or `territory <map> set <spec>` re-pins it | |
| `apply` | apply a batch file (all or nothing, one undo step) | `--dry-run`, `--op '<json>'`, `--label`, `--catalog`, `--describe <op>`, `--schema` |
| `validate` | read-only checks: errors / warnings / info | `--strict`, `--level cheap`, `--lint`, `--min-corridor`, `--config <dir>` |
| `query` | ask the map: `summary names list at nearest measure free empty los path field tags palette decor` | `--x --y --x2 --y2 --r`, `--name`, `--id`, `--kind`, `--like`, `--rect`, `--bbox`, `--count`, `--spacing`, `--tree` |
| `preview` | PNG of the map + text and JSON sidecar | `--view`, `--crop`, `--center`, `--zoom`, `--around`, `--highlight`, `--layers`, `--heat`, `--obstacles`, `--zone-tint`, `--with`, `--diff`, `--out` |
| `compile` | bake obstacles and write `out/<map>.server.geojson` and `.client.json` | |
| `bake` | compile, then bake the parchment look's tile pyramid with Godot into `out/<map>.bake/` (see "Baking") | `--check`, `--force`, `--godot <path>`, `--timeout-sec` |
| `publish` | write the map into the shared dir, behind guards; the map is baked first and ships with its bake | `--dry-run`, `--force`, `--allow-existing`, `--allow-live`, `--allow-rename`, `--skip-bake`, `--godot <path>`, `--timeout-sec` |
| `undo` | go back one state (up to 200 are kept) | `--steps` |
| `redo` | go forward again (any new change drops the redo branch) | `--steps` |
| `history` | the journal and the undo timeline | `--limit` |
| `list` | the work copies and the published maps | |

`help` lists the commands, `help <command>` shows its parameters, `help codes:<AREA>` lists diagnostic codes (`OPS VAL PRV QRY PUB BAK CLI DOC TERR CMP`).

```sh
map-agent apply mill_hollow tools/map-agent/work/mill_hollow/batches/world.json --dry-run
map-agent apply mill_hollow --describe settlement.add
map-agent query mill_hollow at --x=-250 --y 100 --r 60
map-agent query mill_hollow free --name "Hollow Camp East" --r 40 --count 6 --spacing 90
map-agent query mill_hollow tags --tree
map-agent preview mill_hollow --view detail --around "Mill Bridge" --highlight "Mill Bridge"
map-agent preview mill_hollow --heat --layers no-points,no-zones
map-agent preview mill_hollow --view sheet --diff previous
map-agent validate mill_hollow --lint --min-corridor 90
map-agent undo mill_hollow
```

## Batch files

**A batch is a JSON file with a list of operations** ("ops"), such as "add a zone of this shape" or "draw a road along these points".
It is applied **all or nothing** (a failing op rolls the whole batch back), as **one undo step**, and is **deterministic**: the same batch on the
same map gives the same bytes. Header: `version` (1), `map`, `label` (the history entry and the identity of the batch), `seed` (default 1),
`territory` (what to do with shapes outside the territory: `ignore | warn | error | clip`, or per kind), `prune` (see below). Every op has
`"op": "<noun.verb>"`; the rest of its fields come from `apply <map> --describe <op>` (parameters and a full example).

**`as` names a feature.** The shapes a creating op makes form a *feature* called by its `as`; applying the batch again **replaces** it in
place (same ids, same painter slot), so "apply twice" changes nothing (info `OPS-112`). A creating op without `as` cannot be replaced (`OPS-104`).
If you delete an op from the file, its feature stays behind as an *orphan* (warning `OPS-118`): add `"prune": true` to the header to delete
orphans of the same `label` before the ops run.

**BATCH ORDER RULE: an op only sees what is above it.** Avoid lists, `road.route`, clearances and references look at the ops before them,
so write the world first: (1) ground wash, (2) structures, water and relief, edge dressing, (3) `spawn.set` and points, (4) `camp.place`,
(5) roads to them, (6) obstacle `scatter`, (7) biome paint (`order: {"above": "@wash"}` puts it under the camps' paint), (8) the rim shade
last. A reference to a feature made later is `OPS-002` ("defined later"). Several ops with `above @wash` stack in reverse; chain them.

**Seeds.** The batch `seed` re-rolls everything unseeded; an op `seed` re-rolls that op only; a shape `seed` (blob, ridge...) pins one outline.
Ids never depend on a seed, so re-rolling re-shapes a feature in place instead of replacing it.

**References** (accepted wherever a point or a target is): `@alias` (an earlier `as` of the batch or of an earlier apply), `@Spawn`, `@<Npc> Home`,
`@<exact zone or point name>`, with `.centroid` (a point), `.bounds` or `.outline`: `"@Hollow Camp North.centroid"`. Composite ops stamp roles:
`@river.water`, `@ashen.entrance`, `@ashen.gates`. Or a selector `{"kind": "zone", "name": "Camp A"}`. Details: `lib/ops/README.md`.

**The feature tree.** Composite ops (`settlement.add`, `camp.place`, `river.add`...) make child features `<as>~<part>`. A parent target
(`"@camps"`) means its whole subtree for `shape.move`, `rotate`, `delete`, `duplicate`. `"parent": "@river"` on any creating op (the barrier above)
hangs its feature under another; `feature.adopt` / `feature.detach` do it later. `query <map> tags --tree` prints the tree.

Edit existing things with ops too (`shape.move`, `shape.set`, `shape.delete` on `"@alias"`, an id or a selector). A relative edit (`shape.move dx`)
on shapes the batch does not re-create moves again on every apply: prefer absolute forms (`to`) or edit the creating op.

## Which op for what

Ops are `noun.verb`. Every creating op also takes `as`, `seed`, `order` (painter order) and `parent`. Shape types for any `shape` field:
`points rect regular ellipse blob roundedRect strip offset boolean ref territory` plus the relief shapes `ridge arc edgeBand massif ragged sector` and the drawn shapes `circle contour`
([shapes](lib/ops/README.shapes.md)). The per-area READMEs below are the authority for every parameter and diagnostic code.

| I want... | op | details |
|---|---|---|
| a ground base colour, biomes, a gradient (`color` / `palette`, section "Ground colours and the palette") | `colorZone.add`, `paint.patches`, `paint.rings` | [paint](lib/ops/README.paint.md) |
| a road (hand-drawn / routed around obstacles) | `road.add`, `road.route` | [core](lib/ops/README.md), [water](lib/ops/README.water.md) |
| a plaza / square / yard of road material from an irregular polygon (merges with the roads that meet it) | `road.area` | [core](lib/ops/README.md) |
| a building from above in seven steps (type, start rectangle, T/L wing, entrance, bumps and extra rooms, texture, porch) from a seed | `house.add` | [core](lib/ops/README.md) |
| a road from the door of a house.add building to the nearest road or road area (a child of the building) | `house.road` | [core](lib/ops/README.md) |
| push roads away from walls, rocks, forests and water, or cut them where they run into water or a wall (a road through a rock or a forest is the `roads` param of the generator) | `road.repel`, `road.trim` | [core](lib/ops/README.md), [rocks](lib/ops/README.rocks.md) |
| one tree, a mass of trees, a forest from a zone and its clearings (layers of merged circles, higher layers = shadows) | `tree.add`, `trees.mass`, `forest.grow` | [trees](lib/ops/README.trees.md), [core](lib/ops/README.md) |
| a rock mass from a rocks zone and a zone of passages (Voronoi cells, drawn as a wall) | `rocks.mass` | [rocks](lib/ops/README.rocks.md), [core](lib/ops/README.md) |
| a building, a wall or a rock as a mass with a colour and a height (`kind`, `color`, `heightCm`); a cliff, ridge, rock group, edge belt | `polygon.add`, `rect.add`, `grid.add` | [shapes](lib/ops/README.shapes.md), [core](lib/ops/README.md) |
| a few rocks (or markers) with guaranteed clearance, each with its own `heightCm` | `scatter` | [scatter](lib/ops/README.scatter.md) |
| a wall with gates, towers and a height, a fence with posts, a walled ring (a house with a door gap), a room, a corridor | `wall.add`, `fence.add`, `room.add`, `corridor.add` | [structures](lib/ops/README.structures.md) |
| a house, a ruin, a whole walled hamlet | `building.add`, `settlement.add` | [structures](lib/ops/README.structures.md) |
| a lake or river (paint) and what blocks it | `lake.add`, `river.add`, `barrier.add` | [water](lib/ops/README.water.md) |
| monster camps (named zones, never moved) | `camp.place`, `zone.add` | [camps](lib/ops/README.camps.md), [core](lib/ops/README.md) |
| the Spawn, an NPC home, any named point | `spawn.set`, `home.set`, `point.add` | [core](lib/ops/README.md) |
| a forest: impassable woods that block shots, drawn as a green wash with a thin line and a south-east shadow (kind `Forest`) | `forest.add` | [forest](lib/ops/README.forest.md), [shapes](lib/ops/README.shapes.md) |
| a thicket you walk and shoot through, drawn as its ground patch (kind `Bushes`, passable and shoot-through) | `bushes.add` | [bushes](lib/ops/README.bushes.md), [shapes](lib/ops/README.shapes.md) |
| state the map's look (first op of the first batch), cut a door, a yard, an interior floor or a pit out of the masses (`depthCm`, `color`, `role`); `heightCm` and `drawnOnly` are params of `polygon.add`, `wall.add`, ... | `look.set`, `hole.add` | [look](lib/ops/README.look.md) |
| a small prop of the decor registry (not drawn on a parchment map; section "Decor") | `decor.add` | [decor](lib/ops/README.decor.md) |
| move, turn, rename, recolour, delete, reorder | `shape.move`, `shape.rotate`, `shape.set`, `shape.delete`, `shape.reorder` | [core](lib/ops/README.md) |
| copies in a line or a ring | `shape.duplicate`, `shape.array` | [core](lib/ops/README.md) |
| a name for a set of shapes, a comment | `select`, `note` | [core](lib/ops/README.md) |
| group features so they move together | `feature.adopt`, `feature.detach` | [features](lib/ops/README.features.md) |

Water is paint only: `river.add` / `lake.add` do not block anyone. Lay an invisible `barrier.add` over `@river.water` and keep crossings (ford,
bridge) open. A barrier stops walking; it is `shootThrough` by default, so aimed skills and sight pass over the water (give `shootThrough: false` to stop them too).

**Obstacle flags are real.** `passable: true` = you can walk through it (it is left out of the navmesh, so movement and every reachability check ignore it; it is still
drawn and still stops shots), `shootThrough: true` = shots and sight pass (a fence, a water barrier; it still stops walking), `invisible: true` = never drawn (still
there for the server). The compile honours them, so an accidental flag changes the map: `validate` says so once (`obst.flags_effective`).

## The parchment look

Every map is drawn in the parchment look: a strictly top-down painted map. The ground is washes of colour; every building, wall, rock and cliff is a flat **mass** with a
`color`, a `heightCm`, an ink outline and a shadow that falls south-east; doors, yards, interior floors and pits are **cut-outs** (`Hole`) in those masses. A forest is a green
wash with a line and a shadow. Nothing else is drawn: no sprites, no tree marks, no text. The author may state it with `look.set` (below); the key is optional: a map without a `look` (or with a stale `default`) is parchment.
Op parameters and codes: [lib/ops/README.look.md](lib/ops/README.look.md); the shapes for arcs: [lib/ops/README.shapes.md](lib/ops/README.shapes.md).

**Kinds** (the obstacle `kind` label, any case): `Building` (also `House`, `Temple`, every other label: a roof), `Wall` (a dark band: wall, towers, posts), `Fence` (a low band),
`Rock`, `Cliff` (soft stone, wall-strength outline; a thin long edge cliff draws nothing), `Hole` (a cut-out), and the area kinds `Forest` and `Bushes`.

**Heights** (`heightCm`, whole cm 1..5000, a Hole has none) set draw order (taller on top) and shadow length (0.05 unit per cm: 6 m = 30 units). Without a `heightCm` the kind's default
applies: Building 500, Wall 350, Fence 120, Rock 400, Cliff 600. Typical: houses 450-650, hall 700, temple 800 with a 900 nave, town wall 400, posts 500, gate towers 600, tall towers 900-1000,
bell tower 2200, yard fence 120 with posts 180. **One height and one colour per building**; a second height only for a real step (tower, nave over porch, apse).

**Colours.** `color` on a mass or a hole is the FINAL colour (drawn as written, at most 1.5 % drift). Ground colours (colour zones, roads) pass through the parchment grade
(about 36 % of the chroma kept, blue dimmed): a blue lake source comes out olive-grey, so author a much bluer one (`#46c6ff` .. `#26acff`) and look at the real render. One warm
grey-brown per place for roofs (`#816b48`, `#7b6b52`), neighbours within 2-3 %; walls `#5d4b33`, fence `#6c502e`, rocks `#8a8478`; ONE paving colour (`#968a5c` on `flagstone`) for all
town floor zones, so the zones share their noise and show no seams; roads as a stack, widest first: shoulder `#848a5a`, body `#9a976c`, core `#b9a880`; a light rim haze last
(`paint.rings` mode `rim`, palette `["#7f8c58", "#aaab7d"]`, about 5 % of the territory deep).

**Merging.** Masses of one height that overlap or lie within 4 units form one mass: same colour = one fill and no inner line, other colour = a soft blend. Different heights keep their own
outline and the taller shades the lower. So the parts of one building share height and colour and overlap by 6 units or more, and two neighbours (also a wall touching a house) differ in height.
A polygon of 500000 units squared or more (about 700 x 700) gets an inner ring: build a big hall from parts below that.

**Holes** (`hole.add`: `shape`, `depthCm`, `color`, `role` `door` | `room` | `yard` | `recess` | `window`). A hole cuts the masses taller than its floor and paints the floor. `depthCm` is the
floor level in cm measured UP from the ground (the client's `depth`): 0 = ground level, +200 = a floor 2 m up, -150 = a pit 1.5 m deep. At depth 0 without a colour the ground shows through (a
doorway); with a colour the floor fades into the ground with no line. A pit, or a floor 100 cm or more from the surface next to it, gets a hard edge and a full line. A hole comes after the masses
it cuts, cuts EVERY taller mass under it whatever its name, and cuts the picture only: **the picture (masses minus holes) and the collision must agree within 24 units.** A doorway is a gap in
the collision AND a notch in the picture; a yard hole over a blocking building looks open and still blocks (`lookdiff` shows it).

**Arcs.** Shape `circle` (`pie`, `chord` = D shape for an apse or dome end, `band` = curved wall; parametric `from` / `to`, `r2` for an oval) and `contour` (a chained `line` / `arc` path: rounded
corners, pointed ends). The relief shape `arc` is a different thing (a wandering ring with gates). A drawn polygon has at most 250 vertices (a full circle takes 40).

**Drawn vs collision.** BOTH is the default (no flag): a wall, a house, a rock. COLLISION only = `invisible: true` (server file only). DRAWN only = `drawnOnly: true` (stores `passable` +
`shootThrough`; client file only; the server file is byte-equal to the one without it). `drawnOnly` is a param of `polygon.add`, `rect.add`, `grid.add`, `wall.add`, `fence.add` and the obstacle
templates of `scatter`; `shape.set` takes it too. An enterable house is a `wall.add` ring of kind `Building` with a gap for the door (BOTH): picture and collision agree and the interior is
ground; a `room` hole of the interior size gives it a floor colour.

**State, compile, bake, publish.** `look.set {look: "parchment"}` is the optional first op of the first batch (`init` does not set it; a map without a `look` is parchment); it is a map-level key with history and undo. `compile` writes the client file
with top-level keys `mapId, name, center, look, obstacles, bakedObstacles, ground` (then `decor`, `forests`, `bushes`, each only when it is not empty) and, per obstacle, `points, kind, npc, color, height, depth, group` ([CONTRACTS.md](CONTRACTS.md)).
`bake` turns the compiled file into the tile pyramid the client shows; `publish` bakes automatically before it writes anything into `shared/` and ships the bake with the map. The published names
(`<id>.json`, `.server.geojson`, `.client.json`, `.territory.json`, `.render.png`, `<id>.bake/`) are a contract.
`validate` checks the look in the `look.*` namespace (heights and depths in range, hole flags, `look.hole_over_blocker`, `look.door_no_mass`, `look.door_wall`,
`look.mass_mismatch`, `look.vertex_budget`; table in [lib/validation/README.md](lib/validation/README.md)).

**A worked example: a farmstead.** One look statement, a wash, a yard, an enterable house (a ring with a door gap and a floor), a solid barn, a silo, a fence, a wood, a rock, a lane, the haze.
Save it as `tools/map-agent/work/farmstead/batches/farm.json` and run it on `init farmstead --territory blob:3000x3000:seed=4`:

```json
{
  "version": 1,
  "map": "farmstead",
  "label": "farmstead look example",
  "seed": 5,
  "prune": true,
  "ops": [
    { "op": "look.set", "look": "parchment" },
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#7a8a52" },
    { "op": "colorZone.add", "as": "yard-ground", "name": "Farmyard", "shape": { "type": "ellipse", "cx": 0, "cy": 0, "rx": 520, "ry": 380 }, "color": "#93816a", "order": { "above": "@wash" } },
    { "op": "wall.add", "as": "farmhouse", "name": "Farmhouse", "kind": "Building", "outline": { "type": "rect", "cx": -150, "cy": -60, "w": 360, "h": 240 }, "thickness": 60, "color": "#7b6b52", "heightCm": 500, "gaps": [ { "dir": "S", "width": 100 } ] },
    { "op": "polygon.add", "as": "barn", "name": "Barn", "kind": "Building", "color": "#816b48", "heightCm": 700, "shape": { "type": "rect", "cx": 280, "cy": -90, "w": 280, "h": 200 } },
    { "op": "polygon.add", "as": "silo", "name": "Silo", "kind": "Building", "color": "#8a7452", "heightCm": 1100, "shape": { "type": "circle", "at": [560, 120], "r": 50 } },
    { "op": "fence.add", "as": "paddock", "name": "Paddock Fence", "color": "#6c502e", "heightCm": 120, "outline": { "type": "rect", "cx": 60, "cy": 310, "w": 600, "h": 200 }, "rail": 15, "posts": { "size": 24, "spacing": 120, "heightCm": 180 }, "gaps": [ { "dir": "S", "width": 110 } ] },
    { "op": "forest.add", "as": "wood", "name": "West Wood", "shape": { "type": "massif", "cx": -1000, "cy": 200, "rx": 380, "ry": 300, "satellites": 3, "seed": 4 } },
    { "op": "polygon.add", "as": "tor", "name": "Grey Tor", "kind": "Rock", "color": "#8a8478", "heightCm": 400, "shape": { "type": "massif", "cx": 1000, "cy": -500, "rx": 150, "ry": 110, "satellites": 3, "seed": 9 } },
    { "op": "spawn.set", "as": "spawn", "at": [0, 900] },
    { "op": "road.route", "as": "lane", "name": "Farm lane", "from": "@Spawn", "to": [60, 440], "width": 90, "color": "#b9a880" },
    { "op": "hole.add", "as": "farmhouse-floor", "name": "Farmhouse Floor", "role": "room", "depthCm": 0, "color": "#a89a72", "shape": { "type": "rect", "cx": -150, "cy": -60, "w": 310, "h": 190 } },
    { "op": "paint.rings", "as": "haze", "name": "Rim haze {n}", "area": { "type": "territory" }, "mode": "rim", "palette": ["#7f8c58", "#aaab7d"], "depth": 200 }
  ]
}
```

```sh
map-agent apply farmstead tools/map-agent/work/farmstead/batches/farm.json
map-agent validate farmstead --strict
map-agent preview farmstead --name schematic --layers lookdiff
map-agent preview farmstead --name real --look parchment
```

Answer: `apply` 0 errors and 0 warnings; `validate --strict` 0 errors, 0 warnings, 1 info (`obst.flags_effective`: the fence is shoot-through); the schematic picture shows the masses in
height order with `h500` / `h700` labels and no pink hatch; `real` also writes `work/farmstead/preview/real.look.png`, the picture the player gets (Godot opens a window for a few seconds). Judge colours,
shadows and edges on `real.look.png`; the schematic picture has no hand-drawn wobble, wash edges or grade. Then `compile`, `bake`, `publish` as in the walkthrough above.

## Ground colours and the palette

A ground colour zone (or a road) is **a polygon and a colour**: there are no materials, textures or tints. The look in the game is the zone colour plus the client's own
noise (macro tone, paper grade, watercolour edge), the same for every zone.

- **The palette.** `shared/maps/ground_palette.json` is a flat, ordered list of named colours (`id`, `label`, `color`, `note` = what the colour is for, and the recommended `feather`, `edge`, optionally a relief `height`, and a `shade` line of advice): `meadow`,
  `dry_grass`, `dirt_road`, `cobble`, `water` ... `map-agent query <map> palette` lists them and how many zones of this map use exactly each colour. It is a menu, not a
  rule: any hex colour is allowed, nothing validates a zone colour against it, and the game never reads the file. Pick a listed colour when its note fits, so that maps
  stay consistent.
- **Where to give the colour.** `color` is a param of `colorZone.add`, `road.add` and `road.route` (required), `palette` of `paint.patches` (required: the tones of the
  patchwork) and `paint.rings` (the gradient anchors), and `color` of the colorZone templates of `scatter`. Several close shades of one ground are several zones of close
  colours (four close greens for a meadow); `paint.patches` makes exactly that.
- **The edge of a zone: `feather` and `edge`.** Every zone is painted with a watercolour edge. Two OPTIONAL numbers tune it: `feather` (px, 0..255: softness / bleed width, 0 = crisp) and `edge` (0..1.2: strength of the dark pigment pooled along the edge). Leave them out and the client picks defaults from the zone's colour (the nearest palette colour); set them only when the picture asks for it. `map-agent query <map> palette` lists the recommended `feather`, `edge` and a line of `shade` advice per colour (and the file's `defaultsNote`). They are params of `colorZone.add`, `road.add`, `road.route`, `paint.patches` (and its `accents`), `paint.rings` (every band) and the `colorZone` templates of `scatter`, and `fields` of `shape.set` (`null` removes). Out of range is a parameter error; `validate` reports a stored bad value (`cz.edge_range`). The composite ops that paint ground without per-zone params (settlement ground, plaza, streets, lakes, rivers, camp paint) take none: stamp their zones afterwards with `shape.set`. Rules of thumb: roads `edge` about 1.0 and 2-3 stacked washes; paving crisp (`feather` about 28); meadows soft and wide (`feather` about 96); forest floors very soft and dark.
- **Relief of a zone: `height` and `zoneOrder`.** Two more OPTIONAL numbers give a ground zone relief, with the same ops as `feather` / `edge` (`colorZone.add`, `road.add`, `road.route`, `paint.patches` and its `accents`, `paint.rings`, the `colorZone` templates of `scatter`; `shape.set` takes the data names `fields.height` / `fields.order`, `null` removes). `height` is in centimetres, `-2000..2000`, default 0: above 0 the zone is raised (a rock field 200-400, a cliff 600-1000) and the client casts a shadow on the lower ground to its south-east, shaped like the blob itself; below 0 it is sunken (a descent, a pit, the sea -150..-300) and is shaded inside on the side towards the light (upper-left). `zoneOrder` is an integer `-1000..1000`, default 0, the tie-breaker between zones of ONE height (a higher value lies on top); the data field is called `order`, because the op param `order` (`{"above": "@wash"}`) already means the slot in the painter list. Paint order is: `height` ascending, then `order` ascending, then the position in the list. The compile does NOT reorder `ground[]`; the client, `preview` and the editor canvas sort alike (`groundPaintOrder` in `map-editor/src/model/MapModel.js`). Zones with the same colour, `feather`, `edge`, `height` and `order` merge into one watercolour region in the client, so reuse one tuple for zones that should read as one. The compiled `ground[i]` carries `height` / `order` only when non-zero (a map without relief compiles byte-identically). `query <map> at` reports a non-zero `height` / `order` of the top zone, `query <map> palette` the recommended `height` of a colour and `usage.withRelief`. Out of range is a parameter error; `validate` reports a stored bad value (`cz.edge_range`). `validate`'s shadowing checks (`cz.fully_shadowed`, `cz.partly_shadowed`) still read the list order, not the paint order.
- **Recolour a family at once.** `shape.set` with `fields.color` recolours shapes that exist already:
  `{"op":"shape.set","target":{"kind":["colorZone","road"],"nameMatch":"^Meadow \d+$"},"fields":{"color":"#6f8a51"}}`. The paint of composite ops (settlement ground, plaza,
  streets, floors, lakes, rivers, camp paint) has its own colour params; to change it afterwards select by name, `tag` or `has: {"role": "street"}`.
- **Which palette file.** `<shared dir>/ground_palette.json` when it exists there (the `--shared` dir), else the repo's `shared/maps/ground_palette.json`; the env var
  `MAP_AGENT_PALETTE` names another file. The toolkit only reads it; the file is not yours to edit.
- **Old sources.** A source that still has a `material` on colour zones or roads is migrated when the toolkit reads it: the key is dropped (so republishing an old source
  migrates it, and it never reaches `<map>.client.json`). An op that is given a `material` param, or `fields.material` / `extra.material` on a colour zone or road, fails
  with "materials are gone: use `color` (see `query palette`)".

## Decor (registry props: server data, not drawn on a parchment map)

A **decor object** is a point with a **type** from the registry `shared/maps/decor_registry.json` (groups: bush, farm, sign, firewood ...); do not guess ids: `map-agent query <map> decor`
gives, per type, a one-sentence description, the **base colour**, what it blocks and the footprint size, and how many of each this map uses. The object may carry a colour, a scale and a flip.
**A parchment-look map draws no decor** (the look has no sprites): do not place decor to dress a map. A SOLID type still takes its footprint out of the navmesh, which is why the ops exist and
`validate` checks them (`look.decor_on_mass` notes a prop that lies under a drawn mass). Everything the player sees comes from washes, masses and holes.

- **What a type does.** `passable`: you can walk through it (a bush); not passable = its footprint is a hole in the navmesh. `shootThrough`: shots and sight pass (a thin
  signpost). The same two words as the obstacle flags, with the same meaning, and an object may override them (`passable: false` makes a bush solid). The footprint is the
  ground the prop occupies, never drawn as a wall; a solid prop needs the usual room (**75** to other solid things) and must not stand on Spawn, a Home, in a camp zone,
  in a wall or on water (`decor.near_contract`, `decor.in_obstacle`, `decor.on_water`).
- **Colour.** `color` is the colour the prop should have. Without one the prop keeps the base colour of its type; keep it within a
  factor of 2 of the base colour per channel (`decor.tint_extreme`).
- **Place and edit.** `decor.add` (one, a list of points, or a line `along` a path), `scatter` with a `decor` template (random positions with clearances), `shape.set`
  (`type`, `color`, `scale`, `flip`, `passable`, `shootThrough`), the usual `shape.move` / `delete` / `duplicate`. Select them with
  `{"kind": "decor", "has": {"type": "bush"}}`. Parameters and runnable batches: [lib/ops/README.decor.md](lib/ops/README.decor.md).
- **Registry file.** `<shared dir>/decor_registry.json` when it exists there (the `--shared` dir), else the repo's `shared/maps/decor_registry.json`; the env var
  `MAP_AGENT_DECOR` names another file. A map with decor cannot be compiled without it (`CMP-003`); an id that is not in it is `OPS-187` (with the closest ids), an
  unreadable registry `OPS-188` (`QRY-006` for `query decor`). The toolkit only reads it.
- **Output.** `compile` and `publish` carry the objects into `<map>.client.json` as `decor` (type, position, colour, scale, flip); their footprints are part of
  `<map>.server.geojson`: the "walkable" layer has the holes of the props that stop walking, the "obstacles" layer (line of sight) the ones that stop shots.
- **Limits.** At most 1500 per map (an error above; a warning above 1200), at most 300 that stop walking (a warning above). `preview` outlines their footprints in the `decor` layer.

## Reading a preview

`preview` is what the player sees plus design overlays. Layers: **ground** (every colour zone and road in painter order), **obstacles** (the
raw union as drawn, without forests and bushes; `--obstacles client` shows what the game draws, `both` outlines the difference), **forest** (a schematic of the forests: a dark floor, an outline and crown discs, and of the bushes: a light tint, an outline and small discs; judge shape and size only: the player sees a green wash with a line and a shadow, see the real render below), **barriers** (cyan: invisible obstacles
thin dashes, shoot-through long dashes, passable dots), **decor** (footprint outlines by what the prop does, a dot in its colour, its type), **zones** (tinted by kind, `--zone-tint 0` for outlines only so the ground under camps shows), **points** (Spawn white, `Home` cyan),
**territory** (dashed white = a hard world edge), **outside** (darkened, with X marks on shapes outside), a **grid** with world numbers in the
margins (left = y, top = x; +y is down), a scale bar and a **legend** (ground colours numbered in painter order).

- **Keep it legible.** Images stay at 1400 px (overview), 1100 px (detail), 2000 px (sheet): the 7 px labels read only at 1:1 and viewers downscale
  larger pictures (`PRV-105`). Zoom with `--view detail --around "Mill Bridge"`, `--crop=x,y,w,h`, or `--center x,y --zoom 2` instead of `--size`.
  Marker numbers are stable across windows. `--view sheet` = overview plus up to 3 detail windows.
- **Read the look layers (every map is parchment).** `preview` shows the layer **look** in place of the raw obstacles layer: every drawn Building / Wall / Fence / Rock / Cliff is a mass in height order (taller on top) with a shadow that falls
  south-east, in its own colour, labelled `h450` (height in cm; few objects in view, or `--labels names`); a **Hole** is cut out of every mass taller than its floor and drawn dashed with `d-100` (floor depth in cm), a hole at depth 0 without a colour is an
  opening to the ground (a door). Invisible collision is still the cyan dashes of **barriers**, so you see what is drawn and what blocks side by side. Add `--layers lookdiff` for a pink hatch where the drawn walls and the collision differ (a roof nothing blocks, a
  blocking wall nobody sees; `look.mismatchArea` in the sidecar); a door hole over a gap in the collision is not a difference. `--look parchment` also renders the real client picture as `<name>.look.png` (`look.png` without `--name`; Godot, a window opens, about 5-20 s; the main
  picture stays the schematic one; `PRV-118` Godot not found, `PRV-119` the run failed). `query` shows `heightCm`, `depthCm` and `drawnOnly` of the obstacles it lists.
- **Heat map.** `--heat` paints travel distance from Spawn (viridis: purple near, yellow far; legend in units and seconds at 100 u/s);
  a magenta checker is ground that cannot be reached. Add `--layers no-points,no-zones` to read it. It shows whether a bridge is the only way north.
- **Dry run and diffs.** `--with <batch>` renders the result without applying. `--diff previous|published|current|<rev>` marks what changed;
  `--diff-style outline` keeps the colours visible, `--diff-kinds polygon,zone` limits the marks. Use a diff on every pass.
- Warnings name what the picture cannot show (`PRV-101` stale bake, `PRV-102` ground polygon the client will not draw, `PRV-106` shapes outside).
  Details, flags and the sidecar: [lib/preview/README.md](lib/preview/README.md).

## Reading validate

`validate` returns `result.summary` (`ok`, `errors`, `warnings`, `info`, `byCheck`, `walkablePct`, `spawnRegionPct`, `top`) and the same findings as
diagnostics: `code` `VAL-NNN`, a message that starts with the check id (`reach.narrow_passage`), `where` with x/y, a `hint`, and `[feature: <tag>]`
for a shape an op made (edit that `as`). Many findings of one check come as one line `x<count>` with the worst place.

- **error**: the map is broken or breaks the naming contract; it blocks `publish` (`PUB-002`) unless `--force`. **warn**: probably a mistake. **info**: a hint.
- **`--strict`** makes these warnings errors: `reach.point_unreachable`, `reach.point_unwalkable`, `reach.zone_unreachable`, `reach.narrow_passage`,
  `obst.sealed_gap`, `obst.baked_stale`, `look.hole_flags`, `look.mass_mismatch`. Run `compile` first (stale bake). `--lint` adds composition hints; `lint.palette` counts raw colours, so
  gradients trip it. `--config <server config dir>` cross-checks names the game data uses. `apply` runs the `cheap` level itself and shows findings as warnings.
- Common codes: `name.spawn_missing` VAL-030, `terr.zone_outside` VAL-121, `terr.obstacle_outside` VAL-120, `reach.spawn_isolated` VAL-051,
  `reach.point_unreachable` VAL-151 (a wall, a row of solid props or water cuts it off), `reach.narrow_passage` VAL-153 (corridor under 75), `reach.thin_pocket` VAL-156 (dead-end
  sliver: end ridges AT an obstacle), `obst.sealed_gap` VAL-181 (looks open, sealed in the navmesh), `zone.free_room` VAL-166, `cz.fully_shadowed`
  VAL-170 (paint hidden under later paint: reorder or `exclude`), `road.crosses_obstacle` VAL-184 (use `road.route`). All of them: `help codes:VAL`,
  catalogue in [lib/validation/README.md](lib/validation/README.md).

## Baking

Every map (its compiled client file has `look: "parchment"` or no `look`, which is the same) is shown in the client from a pre-rendered tile pyramid (WebP tiles plus `<map>.bake.json`, 1024 px tiles in
three zoom levels). `bake <map>` compiles, then runs the Godot baker (`clientGodot/tools/bake_map.tscn`) on the compiled `out/<map>.client.json` into `work/<map>/out/<map>.bake/`.
It opens a real Godot window (a headless Godot cannot render), 15-60 s per map; the first run of a fresh checkout imports the Godot project once (`--headless --import`).

- **Fresh or not** is a hash: sha256 of the client file text without CR plus `|look<V>`, `V` = `LOOK_BAKE_VERSION` read from `clientGodot/src/world/map_bake.gd`. The baker
  stores it as `input_hash`; `bake --check` (no Godot, no compile; exit 1 unless fresh) and `info` (`bake: none|fresh|stale|unreadable`) compare it with the compiled file. A
  fresh bake is not redone (`BAK-102`) unless `--force`.
- **Godot** is the first that exists of: `--godot <path>`, env `MAP_AGENT_GODOT`, env `GODOT`, `C:\Tools\Godot\Godot_v4.7.2-stable_win64_console.exe`, `godot` on PATH
  (`BAK-001`). The run is killed with its child processes after `--timeout-sec` (default 600); a failed or timed-out run is `BAK-002` with the last output lines, and
  `result.log` keeps the last 60. The old bake is deleted by the baker before it renders, so a failure leaves `missing`, never a half-fresh bake.
- The exit code and the manifest both have to say yes: a manifest that does not match the client file after an exit 0 is `BAK-003`. Only the parchment look exists: an unknown look name
  is `BAK-004`. The bake is not a map revision (only `meta.baked` notes it), and it is made from the compiled work copy, not from `shared/` (`BAK-103` when the
  published client file differs).

## Publishing

`publish` compiles again, runs `validate`, then guards; every guard is evaluated and reported. `--dry-run` checks all and writes nothing.

- Validation errors refuse the publish (`PUB-002`); `--force` publishes anyway (`PUB-105`).
- It refuses to overwrite a `<map>.json` this work copy did not write (`PUB-003`; `--allow-existing`). A work copy made with `init <map> --from-published` (the work dir is gone, the published files are tracked: it copies `<map>.json` and `<map>.territory.json` into a new work copy, revision 1, the published state as its first history step) counts as such a copy: its first publish needs `--allow-existing`.
- `hearthfield` is the live map (the game's only playable one): `--allow-live` (`PUB-004`) and a reminder to run the C# location tests.
- **Name lock** (`PUB-005`): every zone and point name in the already published file must still exist; `--allow-rename` after you updated the Sheet rows
  and tests. (At `apply` the same names are protected by `OPS-013`: renaming needs `confirmRename: true` on that op.)
- Whatever it overwrites is first copied to `work/<map>/backups/<timestamp>/`; if nothing changed nothing is rewritten (`PUB-111`).
- **Bake** (every map; see "Baking"): after the guards and before the first byte reaches `shared/`, `publish` makes
  `work/<map>/out/<map>.bake/` fresh with the same code as `bake` (a fresh bake needs no Godot: `BAK-102`; otherwise Godot opens a window, 15-60 s; `--godot`,
  `--timeout-sec` as in `bake`). Godot missing, failing or timing out, or a manifest that does not match, is `PUB-006` ("bake failed, nothing published", with the
  `BAK-xxx` diagnostics next to it) and `shared/` is untouched. `--dry-run` runs no Godot and reports `result.bake`: `needed`, `state` (the work bake: `fresh`,
  `stale`, `missing`, `unreadable`), `sharedState`, `wouldRunGodot`.
- **Write order**: territory, map, client file, server geojson, render, then the bake: the tiles first, `<map>.bake/<map>.bake.json` last, then the files of the old
  bake that the new manifest does not name are removed (`PUB-114` reports it). The bake is not backed up (it is regenerable). `PUB-111` ("nothing changed") also needs
  the shared manifest to be byte-identical to the work one and the shared tiles to be there. `meta.published` records `bake: { inputHash }` and the manifest in `files`.
  After the write the shared bake is checked against the shared client file; a mismatch is `PUB-007`.
- **`--skip-bake`** (MCP `skipBake`) publishes a map without a fresh bake (the way to publish on a machine without Godot): `PUB-112` warns, Godot is not
  started, the shared bake is left as it is (its hash does not match the new client file, so the client draws the map from the data at load time, slower, until `bake` + `publish`), and
  `clientGodot/tests/test_map_bake.gd` fails until the committed bake is fresh. A map whose look is not baked (an unknown look name) leaves an existing `shared/<map>/<map>.bake/` alone
  (`PUB-113`) and publishes with no bake step.

## Beauty rubric (answer from the PNGs, in writing, before you call a map done)

Judge the real render (`preview --look parchment --name <pass>` writes `<pass>.look.png`) and a crop of it at the player's zoom (4000 x 2250 units), not the data. Answer each item with what you see and where.

1. **Calm, not a demo.** Heights, colours, holes and shadows are used only where the plan shows something: a handful of holes, steps only at towers, naves and apses.
2. **One tone and one height per building**, neighbours within 2-3 % in tone, no rainbow roofs.
3. **One light direction.** Every shadow falls south-east, none on a north-west side; building shadows modest (6 m = 30 units), forests and towers clearly longer.
4. **Soft edges and ink weight.** A thin even line, watercolour edges on the washes, no ruler-straight outlines, the map fades into paper at the territory edge.
5. **Readable at zoom 0.4.** Every wall, door and road reads at 2.5 units per screen pixel; nothing under about 25 units wide.
6. **Door and collision consistency.** Every drawn door sits on a collision gap, every drawn wall on a blocker (`--layers lookdiff` shows no pink; `look.mass_mismatch` is quiet).
7. **Focal hierarchy.** One thing reads first, then a clear second (the built core, the road to its gate, Spawn). Name the three things the eye goes to. Roads are the lightest ground element.
8. **No empty region.** No large flat patch of one ground colour with nothing to see: `query <map> empty` gives the largest empty circle (about 10 % of the territory width or less); washes, a few rocks and woods break it up.
9. **Plausible scale.** Buildings 250-600 across, walls 25-40 thick, doors 48-100, towers visibly taller than houses.
10. **Stone and wood consistency.** Every rock has the same outline and shadow; each forest is one wash with a line and a shadow and no inner polygons.
11. **Coherent palette.** One place, three or four close tones per biome, one base colour per feature; no stray bright colours; no text or labels on the map.
12. **Dressed, playable edges.** The rim fades to haze; roads join Spawn to points; relief never seals a path (heat map, `validate`); nothing important within about 300 units of the edge.

Walkthrough verdict on `mill_hollow` (the picture after step 7): hierarchy reads (Spawn, road, bridge, north camp), silhouette organic. Weak: the
south half is one flat green, the two roads are straight lines, only the north edge has a cliff belt. A real pass would fix those three.

## Troubleshooting

- **A negative number**: `--x=-250`, `--crop=-500,-300,1000,600`. `--x -250` fails with `CLI-002 Option '--x' argument is ambiguous`.
- **Quoting (Windows)**: PowerShell 5.1 strips the quotes inside `--op '{"op":...}'` (`CLI-002 --op is not valid JSON`). Write batches with a file tool; use `--op` only in a POSIX shell (over MCP the batch goes inline as `batchJson`).
- **Result too big**: the full envelope goes to `work/<map>/out/last-result.json` (info `CLI-101`, artifact `full-result`); `result.summary` and the first diagnostics stay inline.
- **Which op and parameter?** `apply <map> --catalog` (all ops, compact), `apply <map> --describe <op>` (parameters and a full example; `--schema` adds JSON Schema). A bad batch is
  `CLI-005` with the path (`ops[3].shape.rx`) and a "did you mean".
- **`OPS-013`** you tried to remove or rename a name that existed: `confirmRename: true` on that op, then fix the Sheet and tests. **`OPS-112`** nothing changed (normal).
- **`compileStale: true`**: run `compile` before `validate --strict` or `--obstacles client`. **`DOC-003`** the map exists: pick another id. **Camps never move** on re-apply: `reroll`, `at` or `shape.move`.
- Do not use the old `tools/map-editor/scripts/{compile-map,render-map}.mjs` for new maps: they bypass territory and work copy.

## MCP, files, tests

The same commands are tools of a zero-dependency MCP server, registered in `.mcp.json` as `webmmorpg-map-agent`: `map_<command>` (`map_init`,
`map_apply`, `map_validate`, `map_preview`, ...) plus `map_catalog` and `map_describe`. Arguments are the flags in camelCase (`dryRun`,
`allowRename`); `map_apply` takes the batch inline as `batchJson` (no file, no quoting); the answer is the same envelope. A tool call cannot
redirect the dirs (they come from `MAP_AGENT_ROOT` / `MAP_AGENT_SHARED` in the server's environment), so **over MCP `map_publish` writes the
real `shared/maps`**: use `dryRun` first and publish only a real map. Details: [mcp/README.md](mcp/README.md).

Where things live: [CONTRACTS.md](CONTRACTS.md) (contracts of the CLI core), [R2_PLUMBING.md](R2_PLUMBING.md) (how to add an op or a shape type),
`lib/ops/README*.md` (every op), [lib/preview/README.md](lib/preview/README.md), [lib/validation/README.md](lib/validation/README.md) (validate and
query), `.claude/design/map-agent-tools/DECISIONS.md` (why), the map designer's working guide `DESIGN-GUIDE.md` (the `level-designer` role).

Tests (`cd tools/map-agent`; never `npx`): `node ../map-editor/node_modules/vitest/vitest.mjs run`. They write only to temp dirs.
