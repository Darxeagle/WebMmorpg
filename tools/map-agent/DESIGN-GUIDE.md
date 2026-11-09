# map-agent: working reference for designing a map

The level-designer works through MCP tools, so it reads this file by hand (`CLAUDE.md` in this folder holds the Lessons). `README.md` is the toolkit manual (commands,
batches, ops, the parchment look, palette, previews, validate, baking, publishing, the beauty rubric, troubleshooting); this file is the designer's working reference:
the facts, the vocabulary, the scale, the naming contract, the workflow, the traps. Every op and flag is documented by the toolkit itself (`map_catalog`, `map_describe {op}`,
`lib/ops/README*.md`).

The map is drawn in the **parchment look**: a strictly top-down painted map (washes of colour, flat roofs with an ink line and a south-east shadow, soft paper edges).
Everything on the map is made of ground colour, masses with a height and a colour, and cut-outs (holes). There are no sprites, no tree marks and no labels.

## Working copy and published files

- The working copy is `tools/map-agent/work/<mapId>/` (gitignored, changed ONLY through toolkit commands).
- `publish` writes it guarded into `shared/maps/<mapId>/`: `<id>.json`, `<id>.server.geojson`, `<id>.client.json`, `<id>.territory.json`, `<id>.render.png` and the tile pyramid
  `<id>.bake/`; the published names are a contract. `<id>.render.png` is the schematic design overview (grid, legend, labels); the real picture is the bake and the `look.png` of a
  real render (Workflow, step 5).

## Reading a brief

A brief is normally a file, `shared/maps/<mapId>/level-design-brief.md`, written before the task starts (a permanent design record). **Read it first, in full.** If the brief came inline,
or the file does not exist, work from the prompt text; do not block. Fields (any may be missing: decide, and state your assumption in the report):

| field | what to do with it |
|---|---|
| `mapId` (snake_case), display name | the id must be free: check `list` and `shared/maps/` (incl. `archive/`); `init` on an existing id warns `DOC-102` and `publish` refuses it |
| theme, mood, palette | palette family: olive / khaki / grey-brown; "ash", "flooded" = a different set of close tones, still low contrast |
| territory spec | `rect:WxH`, `rect:WxH@cx,cy`, `blob:WxH:seed=N` (irregular, deterministic), `polygon:<file>`, or "propose one": prefer a `blob`, 4000-5400 across for a built place with a few camps; state the spec |
| buildings, walls, gates | which buildings, their ONE tone and ONE height each, which have a real step (tower, nave, apse), doors, yards |
| zones with exact names | camps (WaveCamp / PackAmbush / GuardedBoss), Scatter fields, boss arenas, hazards: you decide shape, size, place |
| NPC home points | exact NPC names and WHERE each stands (entrance, interior, a place); no default: if missing, choose and report |
| roads, water, forests, rocks | named roads and their endpoints; lake / river with crossings; forest areas; a few sizeable rocks |
| what NOT to include | labels, decor props, tree marks, domes: respect it |
| reference picture | what to match strongly versus freely |

Brief template (what a good brief states; ask nothing, assume and report what is missing): identity (id, name, theme, palette,
territory), built core (wall outline and thickness, gates and widths, buildings with footprint / tone / height), doors and
interiors, streets and paving (one paving colour), roads (names, widths, endpoints), outside (washes per area, marsh / lake,
forests, rocks, rim haze), gameplay contract (Spawn, exact names, entrances, camps), what NOT to include, done-looks-like.

**An ambiguous or self-contradicting brief** (side words that cannot all hold, such as a west-east river with a "west bank" and an "east bank"): do not stop. Decide the reading
that keeps the playable contract (Spawn reaches every point and camp, every exact name exists), and state that reading FIRST in the report, before the build summary.

## Map facts that matter

- **No width/height.** The map is its **territory** (`<id>.territory.json`). The navmesh is the territory inset by
  `navMeshPadding` (**10**, `init` sets it; never 24 or 40) minus the padded blockers; outside is void. The edge is a hard world edge.
- **World units are px**; every coordinate is a whole number; y points DOWN; angles are degrees clockwise on screen, 0 = east, 90 = south.
- **Two geometries.** The server walks on the navmesh (the territory minus every obstacle that is not `passable`) and tests sight
  against obstacles that are not `shootThrough`. `invisible: true` = never drawn (server file only). Fences and the water barrier are
  `shootThrough` by default. A flag set by mistake changes the map (`validate`: `obst.flags_effective`).
- **Water is graphics only** (`lake.add` / `river.add`). It blocks nothing until YOU lay an invisible `barrier.add` over its water
  (`parent` it to the water) with the crossings open.
- **Ground** = colour zones and roads in paint order (`height` ascending, then `order`, then array position; all zones at height 0 means array order), later on top; the first is the base wash. A zone is a polygon and a colour, nothing else: there are no materials
  (a `material` param is refused: "materials are gone: use `color`"). Named colours with a note on what each is for: `query <id> palette` (a menu, any hex colour is allowed).
  A zone (or road) may also carry two OPTIONAL numbers that tune its watercolour edge: `feather` (px, 0..255: softness, 0 = crisp) and `edge` (0..1.2: strength of the dark pigment pooled along the edge).
  Leave them out and the client picks them from the zone's colour (the nearest palette colour). `query <id> palette` lists the recommended `feather`, `edge`, `height` and a `shade` line of advice per colour.
  Two more OPTIONAL numbers give a zone relief: `height` (cm, -2000..2000, default 0) and `order` (integer -1000..1000, default 0; the op param is `zoneOrder`): see "Relief with `height` and `order`" under Ground.
- The server finds zones and points by EXACT name; `Spawn` is where players arrive; `"<Npc> Home"` where a stationary NPC stands;
  `GateGuard` points spawn guards (only on request). It auto-loads every `shared/maps/**/*.server.geojson` except `archive/`:
  **a published map is live and teleportable at once.**
- Budgets: 250 vertices per drawn shape (refused above), 1500 obstacles, 500 ops per batch.

## The design vocabulary of the parchment look

### Collision and picture are two things

| I want | write | the files get |
|---|---|---|
| it blocks and it is drawn (the norm: a wall, a house, a rock) | nothing special | server + client |
| it blocks, nobody sees it (a water barrier, an edge) | `invisible: true` | server only |
| it is a picture, nothing blocks (a roof over a closed ring, a hole) | `drawnOnly: true` | client only |

`drawnOnly: true` stores `passable: true` + `shootThrough: true`. The rule that holds a good map together:
**the picture (masses minus holes) and the collision say the same thing within 24 units.** A hole cuts the picture, never the
collision: a doorway needs a gap in the collision as well.

### Kinds, heights, colours

`kind` is a label; the look knows exactly these (any case): 

| kind | what it is for | default height cm | typical values |
|---|---|---|---|
| `Building` (also `House`, `Temple`, any unknown label) | flat roof, ink outline, shadow | 500 | houses 450-650, temple 800 (nave 900), hall 700, bell tower 2200, gatehouse 900 with turrets 1200 |
| `Wall` | dark band: town wall, towers, posts, screens | 350 | wall 400, posts 500, gate towers 600, tall towers 900-1000, screen 250 |
| `Fence` | low band: yards, orchard | 120 | fence 120, its posts 180 |
| `Rock` | soft stone mass, wall-strength outline and dome shadow | 400 | 300-500 |
| `Cliff` | like Rock; a thin long edge belt (under 120 wide) draws nothing | 600 | 600 |
| `Hole` | a cut-out with a floor (see "Doors, yards, pits") | none | |
| `Forest`, `Bushes` | areas, not masses (see "Forests and bushes") | none | |

- `heightCm` (whole cm 1..5000) sets the draw order (taller on top) and the shadow length: **0.05 unit per cm** (6 m = 30 units, 14 m = 70).
  Leave it out and the kind's default applies. A Hole has no height.
- **One height and ONE colour per building.** A second height only for a real step (tower, nave over porch, apse).
- `color` on a mass or a hole is the FINAL colour: drawn as written (at most 1.5 % tone drift), never graded. Tones: one warm grey-brown
  per place (`#816b48` town, `#7b6b52` monastery), neighbours within 2-3 %, temple a touch lighter; walls `#5c4022` / `#5d4b33`, posts
  `#6a5738`, fence `#6c502e`, rocks `#8a8478`. No rainbow roofs.
- **Merge rules** (one height level): masses of one height that overlap or lie within 4 units form one mass whatever their kinds. Same height + same colour = one fill, no line
  inside. Same height + other colour = soft blend, no line. Different heights = the taller lies over the lower, with its own line, and shades it.
  So: parts of ONE building share height and colour and overlap by at least 6 units; two neighbouring buildings (or a wall touching a
  building) get different heights (450 vs 500 is enough) or a gap above 4 units; list order = drawing order.
- Arcs: shape `circle` (`mode` `pie` / `chord` / `band`, parametric `from` / `to`, `r2` oval, `step`) and `contour` (a chained `line` / `arc` path):
  apses (`chord`, same height and colour as the nave, overlapping it), turrets, domes, curved walls (`band`), rounded corners (four quarter arcs),
  pointed ends. A full circle is 40 points; above 240 vertices raise `step` (`OPS-165`). `README.shapes.md` has runnable shapes.

### Doors, yards, pits: Hole objects (`hole.add`)

| param | meaning |
|---|---|
| `shape` | the area; any ShapeSpec |
| `depthCm` | the floor LEVEL in cm, signed, measured UP from the ground: `0` = ground level, `+200` = a floor 2 m above, `-150` = a pit 1.5 m deep (the client's `depth`) |
| `color` | the floor colour (final, not graded); leave it out at depth 0 and the ground shows through = an opening (a doorway) |
| `role` | `door`, `room`, `yard`, `recess`, `window`: a label for `@name.door` and the checks |

- A hole cuts EVERY mass taller than its floor (whatever group or name), down to the floor; a mass not taller than the floor is not cut.
  Keep holes off anything meant to stay: a door leaves at least 40 units of wall on each side, crosses the whole wall thickness and is
  not wider than the opening it represents (collision door 100, drawn door 48-100). A well, post or statue inside a yard is a mass
  and gets cut: build the yard from pieces around it.
- **Edge rule**: the outline between two surfaces has strength `clamp(|level difference| / 100 cm, 0, 1)`. Equal level (a depth-0 floor against
  the ground) = soft blend, no line; a pit or a floor 100 cm or more apart = hard edge and full line. The cut wall edge is always a full wall edge
  with a shadow falling into the hole (walls taller than the floor).
- Holes of the same depth that touch merge (same colour = one fill); different depths never merge: the lower floor wins.
- Order: a hole comes AFTER the masses it cuts. `OPS-192` (info) = it lies over no mass (a painted floor only).
- Use few: a handful per town (doors, one yard, a passage through a gatehouse). Holes in a map are a feature, not a texture.
- **Doors in practice** (verified): (a) a `wall.add` ring of kind `Building` (BOTH: drawn and blocking) with a `gaps` entry: the gap IS the door,
  picture and collision agree, no hole needed; give it a floor with a `room` hole of the interior size plus 5 units, if wanted. (b) A solid
  drawn-only roof over an invisible ring with a gap plus a `door` hole plus a `room` hole of the whole interior also looks right
  (`preview --layers lookdiff` and `look.mass_mismatch` are clean: an opening hole closes a gap in the collision ring, a floor hole counts as drawn ground); (a) is simpler.
  A solid `Building` is also fine: it has no door, nobody enters.

### Ground, as the look uses it

- **Ground colours are graded** (about 36 % of the chroma kept, blue dimmed, paper mixed in): judge them by relative lightness and hue, and
  look at the real render. **Lake trap:** a blue source comes out olive-grey; author a much bluer colour (`#46c6ff` .. `#26acff` for rings that read muted blue-green) and render.
  Obstacle and hole colours are NOT graded: choose them against the GRADED ground next to them.
- Base wash olive-sage `#7a8a52`, fading to khaki-tan `#a89a62` toward one side; 3-4 close tones in patches, low contrast, a faint marsh patch.
- Paving: ONE colour for all floor zones of a town (`#968a5c`): zones of one colour share their noise, so no seams. Streets lighter and warmer
  (`#c0a888`, side streets `#b3a07c`), a yard of packed earth a little darker.
- Roads: a stack, widest first: shoulder `#848a5a`, body `#9a976c`, core `#b9a880` (the lightest ground element), e.g. widths 150 / 110 / 80; keep the stack inside the widest
  wash (the borders of nested zones are drawn lighter, so a road is not ribbed). Streets inside a town 150-185 wide. **Ink rim on the OUTER edge only (owner 2026-10-27):** the shoulder
  has `edge` 1, the body and the core `edge` 0, so no ink lines run inside a road; `road.area` already paints its stack that way. A plaza is a `road.area` (it magnets to the roads
  above it in the batch, `snap`); a road from a house door to the street is `house.road` (it is a child of the building); `validate` reports roads that lead nowhere (`road.dead_end`)
  and doors no road reaches (`road.entrance_unreached`).
- **Local ground plus biome patches** (a yard inside two biomes): make the local ground first, give each `paint.patches` an `exclude` of it with `"margin": -8` (and of the patches written before it) and
  an `inset` of about the rim depth; every op `above @wash` stacks in reverse (the first written ends up on top). The runnable batch, with 0 warnings, is the worked example in `lib/ops/README.paint.md`.
- Every border of a zone gets a watercolour edge (noise-warped, with a darker pigment pooled along it). The wash straddles the zone's outline: transparent half a `feather` outside it, solid half a `feather` inside it (feather 64: it fades over 64 px centred on the outline), so the visible edge wanders around the polygon and two neighbours that share an edge blend into each other without a gap; a strip thinner than the feather never gets fully solid (its middle is paler). `feather` and `edge` tune it per zone. A gradient is a stack of bands.
  Rules of thumb, then leave the fields out unless the picture asks for it (the defaults of the colour are already these):
  - **Roads:** `edge` about 1.0 (the strongest dark edge), `feather` about 56; stack 2-3 washes, a wide darker one under a narrower lighter one.
  - **Paving** (cobble, flagstone, floors): crisp, `feather` about 28 (wood planks 4), so streets and squares read as built; one colour for neighbouring paving zones.
  - **Meadows, dry grass:** soft and wide, `feather` about 96 with a pale `edge` (0.4); several close tones, not one flat wash.
  - **Forest floors, undergrowth, shade rings:** very soft and dark, `feather` about 96; darker toward the trees.
  Set them with the params of `colorZone.add` / `road.add` / `road.route` / `paint.patches` / `paint.rings` / the `colorZone` templates of `scatter`, or afterwards with `shape.set` `fields` (`null` removes them;
  the only way for the zones that settlement ground, plaza, streets, lakes, rivers and camp paint make). A value out of range is a parameter error; `validate` reports a stored one (`cz.edge_range`).
- **Relief with `height` and `order`.** Plain colour zones can be terrain relief. `height` is in cm, like obstacle heights, and the zone is painted in `height` order, lowest first:
  - **Raised** (`height` > 0): rock fields, cliffs, hills. The client casts a shadow on the lower ground whose shape is the blob itself, on its south-east side (the light is upper-left).
    Typical: low rocks 200-400, cliffs 600-1000.  Paint a cliff in a grey and put it over the ground it stands on.
  - **Sunken** (`height` < 0): a descent, a pit, the sea. The zone is shaded INSIDE on the side towards the light (upper-left), so it reads as a basin. Typical: sea -150..-300, a pit -100..-300 (the `water` colour recommends -200).
  - Steps of 100-200 between terraces read well; ground and meadows stay at 0.
  - **Merging:** zones with the same colour, `feather`, `edge`, `height` and `order` merge into ONE watercolour region (one fill, one edge, no seams where they touch or overlap). Reuse the same tuple for zones that should read as one body; change `height` or `order` on purpose to keep two apart.
  - **`order`** (the op param is `zoneOrder`, because the op param `order` already places a shape in the painter list) only sorts zones of the SAME height: the higher one lies on top. Use it to decide which of two equal-height zones wins, e.g. a path over a field.
    A merged group sits at the list position of its first member, so a later member moves earlier in the paint order; if that matters, set `order`.
  - Set them with `height` / `zoneOrder` on `colorZone.add` / `road.add` / `road.route` / `paint.patches` / `paint.rings` / the `colorZone` templates of `scatter`, or with `shape.set` `fields: {"height": 600, "order": 1}` (`null` removes them). `query <id> at` shows the top zone's non-zero `height` / `order`; `preview` and the editor draw in the same paint order.
  - `validate` reports a stored out-of-range value (`cz.edge_range`); its shadowing checks (`cz.fully_shadowed`, `cz.partly_shadowed`) still read the array order, so a zone that only looks buried may be fine in paint order.
- **Rim haze**, last of the ground: LIGHT, lighter outward, about 5 % of the territory width deep: `paint.rings` mode `rim`, palette `["#7f8c58", "#aaab7d"]`
  (the first colour is the inner side). The world fades into paper at the territory edge; nothing important stands within about 300 units of it.

### Rocks and cliffs

Soft stone masses (`Rock` / `Cliff`, `heightCm` 300-500) with a wall-strength outline and a dome shadow: every boulder looks the same.
FEW, SIZEABLE masses (`massif` shapes 100-250 across, not scatter of pebbles); a thin long `edgeBand` cliff draws nothing (it is still a
collision edge: fine as edge dressing, it fades into the paper).

### Forests and bushes

`forest.add` (impassable, blocks shots) is ONE polygon per wood. It is drawn as a calm forest-green wash on the meadow (the look picks the green: the `color` you pass
does not decide it), with a thin ink line along its ragged edge and a long south-east shadow (about 120 units). There are no trees. Size: 150 units or more
across, thinner pieces lose their shape (the edge is relaxed and opened by 12-24 px). `bushes.add` (walk and shoot through) is drawn as its ground patch (a calm tint, no line, no shadow, no bush marks).
Never one obstacle per tree or rock.

### Trees (`tree.add`, `trees.mass`, `forest.grow`; README.trees.md)

Trees are painted, not placed: layers (2-4) of merged circles in tones of one colour, each higher than the one below (the shadows), the bottom one with an ink line. Read `README.trees.md`
before the first use. `tree.add` is one tree; `trees.mass` is a wall of woods from a polygon; `forest.grow` is a big forest from a rough zone and `clearings`. All three (and a single tree) are impassable by default (`block: false` for a grove): the obstacle is made at compile from the bubbles, an octagon each, so it is as wide as the drawn crowns.
- **Paths and glades are `clearings`**: a rotated rect `h` 100 and `w` = length + 100 per straight piece, several rects for a branching path. They are cut out exactly and no crown reaches
  into them (the trees thin out towards them like at the forest edge, so a path has a loose edge).
- Pass `primitives: true` for a forest or any mass (it bakes in seconds instead of minutes); a lot of zones is not a problem.
- `marks: true` writes the zone, clearings and Voronoi cells as named zones so the schematic preview shows them; delete them when done (validate calls them unreachable).
- `forest.add` (a flat wash, one obstacle polygon) stays for a cheap far wood; do not mix the two names up.
- Never fix a broken ink line of a tree by editing one layer's feather: the upper layer's wash reaches half a feather outside its edge (the lower layer already holds it with feather / 2 + 4 px).

### Rocks (`rocks.mass`; README.rocks.md)

A cliff or cave wall: give the **rocks zone** (`shape`) and the **passages** (`passages`, a list of shapes: the open ground in the rock). A Voronoi field decides the rock: a cell with more than
10 % of its area in a passage is rejected, a cell with a quarter inside the rocks is taken, bridges of smaller cells join the pieces, and the passages are then cut out exactly (never narrower than given).
The bottom floor is an obstacle mass of kind `Rock` drawn like a wall (`heightCm` = the height of ONE floor, default 80: floor k stands (k + 1) x that high; `color`, `drawnOnly` as for `polygon.add`; a tall single floor throws a long shadow), impassable; the floors above (`layers` is the most;
they are made while they fit) are terraces: lighter, greyer and higher by the same step each, evened against the floor below, pictures only. `marks: true` shows the cells in the schematic view (delete
those zones when done); a thin strip needs no special care (the bridges join it).

### Roads through and round the mass (road.repel, road.trim, the `roads` param)

A road that must pass THROUGH a rock or a forest is given to the generator: `"roads": ["@track-mine"]` on `rocks.mass` / `forest.grow` (the road must be above it in the batch), so the Voronoi cells
are built around the road: the passage is logical, nothing is cut afterwards. `road.trim` cuts a road where it runs into water or a wall (`against: { "kinds": ["Barrier"], "skipRoles": ["tree-block"] }` = water only,
`margin` = the distance kept); `road.repel` pushes roads off walls, rocks, forests and water. `validate` reports a road body lying over an obstacle as `road.edge_in_obstacle`.

### What a parchment map does not have

Decor sprites (`decor.add`, `scatter` with a `decor` template) are not drawn: do not use them. No tree marks, no labels, no compass or handwriting, no `Room` /
`Courtyard` floors (use a Hole). `building.add` / `room.add` / `settlement.add` make grids of 25-unit wall cells without a design colour or height: build
the drawn masses yourself (`polygon.add`, `wall.add`) and place `Entrance` / `Interior` / `Home` with `point.add` / `home.set`.

## Scale lessons

- Real parchment maps are 4400-5400 across; the player sees about 4000 x 2250 units at zoom 0.4 (one screen px = 2.5 units): a 100 door = 40 px, a 30 wall = 12 px,
  a 15 fence = 6 px, a 30-unit shadow = 12 px. Nothing under about 25 units wide reads.
- Minimum corridor **75** (gap g leaves g - 20; g <= 20 is sealed): streets 150-185, collision doors 100, gates 120-150. Camps 300-450 across, >= 600 centre to centre, no obstacles inside.
- Buildings are masses 250-600 across (hall 460 x 240, guild 420 x 340, chapel nave 560 x 320, tower radius 70-95); walls 27-40 thick (town 30, monastery 40), fences 15-30,
  posts 60-70 square. A wall thinner than 25 turns jagged.
- A non-Temple polygon of 500000 u^2 or more (about 700 x 700) gets an inner ring: build a big hall from several same-height, same-colour parts below that area.
- One light direction: shadows fall south-east. Tall things (bell tower 2200 = 110 units, forest 120) need free room south-east of them.
- Never add wobble to coordinates: the client wobbles every line itself.

## The naming contract

- Exactly **one** `Spawn` (`spawn.set`), at least 150 inside the territory edge on open ground (`query at` gives `distToTerritoryEdge`; its `reachableFromSpawn` is `null` until the map has a Spawn and has been compiled once), with the road to the settlement starting at it.
  `<Npc> Home`: the NPC name verbatim (`home.set`). Zone names exact and unique; generator names (`<Hamlet> South Gate`, `<House> Entrance`) come from `query <id> names`, never from memory.
- Other tables reference these names (spawners, triggers, `SpawnPoint`, `WorkZone`, `GateGuard` kind): create every name the brief lists.
- Camp names carry no direction; a point meant OUTSIDE a zone must be checked with `query <id> at`.
- **Name lock.** The first publish records every zone/point name. Removing or renaming needs `confirmRename: true` (`OPS-013`) and `--allow-rename` (`PUB-005`).
  Never rename one after reporting it.

## Tools: MCP when you have it, otherwise the CLI

The command table, every flag and runnable examples are in `README.md` ("Command cheat-sheet", "MCP, files, tests"); this is the short form.

- With the `webmmorpg-map-agent` MCP tools use `map_<command>` for every command, plus `map_catalog` and `map_describe {op}`. Arguments are the CLI
  flags in camelCase (`dryRun`, `skipBake`, `allowRename`); `map_apply` takes `batch` (file path), `batchJson` (inline) or `op`. No `root` / `shared` arguments (environment only,
  `MAP_AGENT_ROOT` / `MAP_AGENT_SHARED`): over MCP `map_publish` writes the real `shared/maps`: `dryRun` first.
- Otherwise the CLI through Bash (ASCII only; write batch files with the Write tool). `M` below = `node tools/map-agent/bin/map-agent.mjs` (from the repository root).
- Use the default directories. `--root <dir>` / `--shared <dir>` (the same env vars) exist for scratch runs ("rehearse": publish only into the scratch shared dir, never the real one).
- The commands: `M init <id> --territory <spec> --name "<Display Name>"` (new working copy, padding 10; `DOC-003` if it exists); `M apply <id> <batch.json> [--dry-run]` (all ops or none,
  one undo step; `--op '<one op json>'`; `--catalog` lists every op, `--describe <op> [--schema]` shows one with params and a runnable example); `M validate <id> [--strict] [--lint]`
  (read-only; errors block publish); `M preview <id> --name <stem> [--view detail --around "<name>" | --crop=x,y,w,h] [--layers ...] [--look parchment] [--with <batch> --diff current]`;
  `M query <id> names|at|free|empty|los|path|measure|nearest|list|field|tags|palette|summary [flags]`; `M compile <id>`; `M bake <id> [--check]`; `M publish <id> [--dry-run] [--skip-bake]`;
  `M undo|redo|history <id>`; `M info <id>`; `M help [command]`.
- Every command prints one JSON envelope `{ok, command, map, rev, result, diagnostics, artifacts}`; `result.summary` is small; a big result spills to
  `work/<id>/out/last-result.json`. A negative number needs `=`: `--x=-250`, `--crop=-500,-300,1000,600`. `preview` writes `work/<id>/preview/<stem>.png`:
  **open it with the Read tool**, a new `--name` per pass.

## Workflow

1. **Read the brief.** Skim `tools/map-agent/README.md` (section "The parchment look") and `lib/ops/README.look.md`; run `M apply <id> --catalog`. `M init`.
   Keep ONE design batch `tools/map-agent/work/<id>/batches/design.json` (Write tool creates the folder): one `label`, `"prune": true`; re-apply it after every edit.
2. **First op of the first batch: `{"op":"look.set","look":"parchment"}`** (`init` does not set it; without it no height, hole or colour is drawn as described).
3. **Passes, world first** (an op sees only what is above it): (1) ground wash, paving, biome patches (explicit `order`); (2) structures: walls, towers, buildings
   (collision and picture agree), relief, forests, water + barrier; (3) `spawn.set`, `home.set` / points, `camp.place`; (4) roads (`road.route`, as a stack), rock `scatter` only if few;
   (5) holes (doors, yards, pits) AFTER the masses; (6) rim haze last. Give every paint op an explicit `order` (`{"above": "@wash"}`; successive `above` ops stack in REVERSE: chain them).
4. **After EACH pass:** `apply` (`--dry-run` or `preview --with <batch> --diff current` before a big edit), `validate` (read the `look.*` findings), `preview` the schematic
   look layers (heights as shading and `h450` / `d-100` labels, holes cut out) plus `--layers lookdiff` (pink hatch = picture and collision differ), **look at every PNG**, answer the beauty rubric (below). Fix, re-apply.
5. **Real render**: `preview <id> --name real --look parchment` also writes `real.look.png`, the picture the player gets (Godot opens a window, about 5-20 s; info `PRV-118` when Godot is missing). A new `--name` per pass keeps every real render (`<name>.look.png`).
   Judge colours, shadows and edges on THIS picture; the schematic one has no wobble, wash edges or grade.
6. **Finish:** `validate --strict` to **strict clean** (0 errors AND 0 warnings; `info` lines are notes, explain each in a line), `compile`, `validate --strict` again, `M bake <id>` (optional check; needs Godot), `publish --dry-run`, then `publish`:
   it compiles, validates, bakes the tile pyramid BEFORE writing anything into `shared/` and ships it with the map. `--skip-bake` only on a machine without Godot (`PUB-112`: the
   client then draws the map from the data at load time, slower, until a bake is published). Godot missing or failing = `PUB-006`, `shared/` untouched.
7. **Report** to whoever asked for the map (the format is in `.claude/agents/level-designer.md`). Publish only a finished map.

### Always build the map as a hierarchy (owner's rule, 2026-10-27)

Never leave a flat pile of shapes. Every built place is a tree: **place (town / camp / compound) -> block (quarter, yard, compound) -> building -> element** (tower, roof step,
door, wall segment, gate, court, well). Give EVERY creating op an `as` and a `parent` (`town`, `town~block-nw`, `town~block-nw~house1`, `town~block-nw~house1~door`; composite ops
already make `<as>~<part>` children), use `feature.adopt` for shapes that already exist, group blocks by the street pattern of the brief or reference, and keep walls / gates /
corner towers as their own subtree of the place. Name blocks and buildings (ASCII, unique). Check it with `query <id> tags --tree`; the report prints the tree and its depth.
The point: `shape.move` / `rotate` / `delete` / `duplicate` on a parent acts on the whole subtree, so a district can be moved or redone in one op.

### Batch format and ops

```
{ "version": 1, "map": "<id>", "label": "<one label>", "seed": 7, "prune": true, "ops": [ { "op": "zone.add", "as": "camp-a", "name": "Camp A", "shape": { "type": "blob", "at": [-900, 300], "r": 220 } } ] }
```
`as` = alias for the batch (`@camp-a`, `.centroid`, `.bounds`, `.outline`) AND the persistent tag: re-applying replaces what the tag made. Later ops can refer to `@Spawn`, `@<exact name>`, `@<tag>`, a role (`@hamlet.gates`).
Shapes: `points rect regular ellipse blob roundedRect strip offset boolean ref territory ragged ridge arc edgeBand massif sector circle contour irregular` (`irregular`: noise x a strength from the edge to the middle, cut at a threshold: the water of a swamp, a patchy clearing) (parameters of the basic ones: the table in `README.shapes.md`; `roundedRect` takes `radius`).

| need | op / shape | notes |
|---|---|---|
| state the look | `look.set {look: "parchment"}` | first op of the first batch |
| ground wash, biomes, paving, rim haze | `colorZone.add` (`{"type":"territory"}`, `circle`), `paint.patches`, `paint.rings` (`rim`) | `color` / `palette` (`query palette` for the named colours and their recommended `feather` / `edge`); optional `feather` / `edge` / `height` / `zoneOrder`; ONE paving colour; rim last |
| a building or mass | `polygon.add` (`kind`, `color`, `heightCm`, shape `rect` / `contour` / `circle`) | BOTH by default; `drawnOnly` for a picture, `invisible` for collision only |
| walls, towers, gates, fences, rings | `wall.add` (`thickness`, `heightCm`, `gaps`, `towers {heightCm}`), `fence.add` (`posts {heightCm}`) | a gap is a door / gate; towers / posts with a `heightCm` are separate masses |
| door, yard, pit, interior floor | `hole.add` (`depthCm`, `color`, `role`) | after the masses; see "Doors, yards, pits" |
| rocks, cliffs | `polygon.add` kind `Rock` / `Cliff`, shape `massif` / `ridge` / `edgeBand`; `scatter` with `heightCm: [300,500]` | few and sizeable |
| a wood / a thicket | `forest.add`, `bushes.add` (and painted trees: `tree.add`, `trees.mass`, `forest.grow`, README.trees.md) (shape `massif` / `blob` / `ragged` / `edgeBand`) | one polygon each; `exclude` cuts roads and camps out |
| lake, river | `lake.add`, `river.add`, then `barrier.add` | blue source colours (grade trap); keep crossings open |
| roads | `road.route` (around obstacles, through gates), `road.add` | a 3-tone stack; end under the haze or at a gate |
| camps, zones, contract points | `camp.place`, `zone.add`, `spawn.set`, `home.set`, `point.add` | exact names; camps >= 600 apart |
| change what exists | `shape.set` (`heightCm`, `depthCm`, `drawnOnly`, `color`, `kind`), `shape.move`, `shape.delete`, `shape.reorder`, `feature.adopt` | a parent target acts on the subtree |

Read the matching README before the first use (`lib/ops/README.md`, `README.look.md`, `README.shapes.md`, `README.structures.md`, `README.paint.md`, `README.water.md`,
`README.forest.md`, `README.trees.md`, `README.rocks.md`, `README.bushes.md`, `README.camps.md`, `README.scatter.md`, `README.features.md`; `lib/validation/README.md`; `lib/preview/README.md`).

### Skeleton (applies as it stands to `init <id> --territory blob:3600x3600:seed=4`, replace `<id>`; validate --strict: 0 errors, 0 warnings)

```
{ "version": 1, "map": "<id>", "label": "design", "seed": 7, "prune": true, "ops": [
  { "op": "look.set", "look": "parchment" },
  { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#7a8a52" },
  { "op": "colorZone.add", "as": "paving", "name": "Keep paving", "shape": { "type": "circle", "at": [0, -300], "r": 760 }, "color": "#968a5c", "order": { "above": "@wash" } },
  { "op": "wall.add", "as": "keep-wall", "name": "Keep Wall", "outline": { "type": "regular", "at": [0, -300], "r": 720, "sides": 12 }, "thickness": 30, "color": "#5d4b33", "heightCm": 400,
    "gaps": [ { "dir": "S", "width": 140, "name": "Keep South Gate" } ], "towers": { "corners": true, "gates": true, "size": 70, "shape": "round", "heightCm": 600 } },
  { "op": "polygon.add", "as": "hall", "name": "Great Hall", "kind": "Building", "color": "#816b48", "heightCm": 650, "shape": { "type": "rect", "cx": -250, "cy": -450, "w": 380, "h": 240 } },
  { "op": "polygon.add", "as": "chapel-nave", "name": "Chapel Nave", "kind": "Building", "color": "#8a7452", "heightCm": 900, "shape": { "type": "rect", "cx": 250, "cy": -480, "w": 300, "h": 200 } },
  { "op": "polygon.add", "as": "chapel-apse", "name": "Chapel Apse", "kind": "Building", "color": "#8a7452", "heightCm": 900, "shape": { "type": "circle", "at": [400, -480], "r": 100, "from": 270, "to": 450, "mode": "chord" } },
  { "op": "wall.add", "as": "cottage", "name": "Cottage", "kind": "Building", "outline": { "type": "rect", "cx": 0, "cy": -20, "w": 360, "h": 240 }, "thickness": 60, "color": "#7b6b52", "heightCm": 500, "gaps": [ { "dir": "S", "width": 100 } ] },
  { "op": "forest.add", "as": "wood", "name": "North Wood", "shape": { "type": "massif", "cx": -900, "cy": 900, "rx": 450, "ry": 300, "satellites": 3, "seed": 7 } },
  { "op": "polygon.add", "as": "tor", "name": "Grey Tor", "kind": "Rock", "color": "#8a8478", "heightCm": 400, "shape": { "type": "massif", "cx": 1100, "cy": 700, "rx": 160, "ry": 120, "satellites": 3, "seed": 12 } },
  { "op": "spawn.set", "as": "spawn", "at": [0, 1000] },
  { "op": "road.route", "as": "road", "name": "Gate road", "from": "@Spawn", "to": "@Keep South Gate", "width": 80, "color": "#b9a880" },
  { "op": "hole.add", "as": "cottage-floor", "name": "Cottage Floor", "role": "room", "depthCm": 0, "color": "#a89a72", "shape": { "type": "rect", "cx": 0, "cy": -20, "w": 310, "h": 190 } },
  { "op": "paint.rings", "as": "haze", "name": "Rim haze {n}", "area": { "type": "territory" }, "mode": "rim", "palette": ["#7f8c58", "#aaab7d"], "depth": 260 }
] }
```

It is a starting point, not a design (one wash, no biomes, no camps, one road). Grow it pass by pass.

## The beauty rubric

The 12 items are in `README.md` ("Beauty rubric"): judge the real render first and a crop of it at the player's zoom, and answer EVERY item in writing with what you SEE and where (coordinates or a name).
Counts, `validate` and `query` prove the data is valid, not that it looks designed. What this file adds to the README's wording:

- Item 1: count the holes (a handful), the steps (towers, apse, nave) and the tones.
- Item 8 (no empty region): `query <id> empty` counts only SOLID obstacles and the territory edge (passable shapes such as `bushes.add` and drawn-only masses do not count, nor does paint).
  When the brief caps the number of objects ("3 rocks") and the circle stays above 10 %, either accept the value and report it, or add a low wall / fence piece as a break-up; say which. Edge dressing fades to haze.
- Item 10: no tree marks, as well as no inner polygons.
- Item 11: the base wash is not the brightest, most saturated area. No labels.
- Useful looks: `--layers lookdiff`, `--layers no-barriers`, `--zone-tint 0`, `--heat`, `--labels names`, `--look parchment` (real render).

## Traps (symptom -> cause -> fix)

| symptom | cause | fix |
|---|---|---|
| no heights, holes or colours show in the player's picture | the map has no `look` | `look.set` in the first batch; `look.missing_look` warns |
| lake / water looks olive-grey | ground colours go through the grade (blue dimmed) | a much bluer source colour; render and look |
| a hole floor looks like a pasted patch | hole and mass colours are not graded, the ground is | pick the final colour against the GRADED ground, or a colourless depth-0 hole |
| a hole cuts far more than meant (a wall, a tower, a neighbour) | it cuts EVERY mass taller than its floor | keep holes off masses that stay; 40 units of wall each side; a gap-only gate needs no hole |
| a yard hole over a solid, blocking building: pictured open, still blocks (`lookdiff` pink) | holes cut the picture only | put yards in rings or drawn-only masses, or give the collision the same opening |
| a well / post inside a yard vanishes | a 90 cm mass inside a depth-0 hole is cut | build the yard from pieces around it, overlapping by 6+ units |
| a door does nothing | the hole does not cross the wall, its depth is at or above the wall height, or it lies inside a roof | cross the full thickness at depth 0, check the real render |
| `look.mass_mismatch` on a house whose drawn outline sticks out more than 24 units past its collision (or the reverse) | picture and collision differ by a strip at least 24 wide | make them agree: trace the drawn shape from the collision (or the other way), `preview --layers lookdiff` shows the strip |
| two buildings fuse into one blob | same height touching (a wall touching a building too) | different heights (450 / 500) or a gap above 4 |
| an unwanted line or seam inside a building | parts of different heights or colours | one height and colour per building, overlap parts by 6+ |
| a big roof gets an inner ring | polygon area at or over 500000 u^2 | split into parts below it |
| a polygon is refused or missing | more than 250 vertices (240 for circle / contour), fewer than 3, or a self-crossing outline | larger `step`, smaller `n`, split, simple outlines |
| seams in the town floor | zones of different tints have different noise | one paving colour; vary only streets and patches |
| a road looks ribbed | stacked washes each with a full edge | widest wash first, stack inside it |
| a black ring at the edge | a dark rim | light haze, lighter outward (`#7f8c58` to `#aaab7d`, palette order inner to edge) |
| road or Spawn faded near the edge | the territory fade starts a few hundred units inside | keep roads, Spawn, gates 300+ inside; end roads under the haze |
| a pier / low object shows no shadow | height 30 casts 1.5 units | intended for a deck; a wall or tower needs 25+ width and a real height |
| forest lighter or another green than authored | the look picks the forest green | judge shape and size only; thin forests lose shape |
| rocks look heavy and busy | wall-strength outline and 400 cm shadow on every rock | few, sizeable; no pebble scatter |
| neighbouring roofs look like a rainbow | free colours per building | a base grey-brown, neighbours within 2-3 % |
| the picture goes flat and the map loads slowly | the bake is stale after an edit | `bake` (or `publish`); `info` shows `bake: stale` |
| re-apply leaves orphans (`OPS-118`) | the batch stopped making them | `"prune": true` with a label |
| a paint op covers the hut floor or roads after a re-apply | an op added later is appended on top | explicit `order` on every paint op |
| `OPS-002` defined later | a reference to a later op | world first, then camps, roads, scatter |
| sealed gaps / squeezes (`OPS-131/132`, `obst.sealed_gap`) | gaps of 20 or less are sealed, under 75 squeeze | keep gaps 75+ between solids |
| camps moved after a replay | a search places camps once | pin each with `at` = its centroid and `reroll` once, then drop `reroll`; a pin is still checked against `edgeMargin` (`OPS-022` `edge:`: lower `edgeMargin`) |
| `OPS-013` / `PUB-005` | a contract name dropped | restore the name, or put the question in the report |
| `PUB-006` | Godot missing or the bake failed | fix Godot (`MAP_AGENT_GODOT`); `--skip-bake` only when the brief says so |

`README.md` "Troubleshooting" has the CLI traps: a negative number (`--x=-250`), PowerShell stripping the quotes of `--op '<json>'` (use batch files or MCP), `compileStale`, `DOC-003`.

More: relative edits (`shape.move dx`) on shapes the batch does not re-create move AGAIN on every apply: use an `@alias` of the same batch or absolute forms.
`compile` is a revision; `validate --strict` says `obst.baked_stale` after later edits until you `compile` again (`publish` compiles by itself). `undo` creates a NEW rev number.
A non-ASCII Bash command line fails (exit 127): put such text in a file. Copy exact names from `query <id> names` -> `result.zones[].name` / `result.points[].name`.
The base wash is reported `cz.fully_shadowed` by design: say so. Publish guards: `PUB-003` (a file this work copy never published), `PUB-004` (`hearthfield`, the live map: `--allow-live`), `PUB-111` unchanged;
never pass `--force` / `--allow-*` on your own. The work copy is local: if it is gone you cannot continue a published map except with `init <id> --from-published` (then the first publish needs `--allow-existing`, only when the brief says so).
