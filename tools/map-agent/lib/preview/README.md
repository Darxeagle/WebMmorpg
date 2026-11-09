# preview - a picture of the map, for an agent

`preview <map>` renders a PNG of a map working copy plus a plain-text summary and a JSON sidecar. The agent opens the
PNG with the Read tool (no inline image) and reasons with the text/sidecar: every pixel can be converted back to world
coordinates, every numbered marker is in a table, every warning says what the picture does not show.

```
node bin/map-agent.mjs preview <map> [flags]          # or: npm run map -- preview <map> ...
```

Read-only for the map (no commit, no compile, no journal line, also with `--with <batch>`: see below). It only writes the PNG and `<name>.json` next to it,
through `lib/kernel/fsStore.js` (`writeFileAtomic`): into `work/<map>/preview/<name>.png` or exactly to `--out`.
`publish` calls it with only `{ map, out }`, so every flag has a default.

## What the picture shows

Base = "what the player sees" (reference client: the Godot one), design overlays on top:

1. **ground**: every `colorZone` and road in array order (= painter order, opaque, later wins). Where the territory has
   no ground painted the game shows its clear colour (Godot `#0c0d10`), and so does the picture.
   A colour zone with `circles` (circle primitives of the tree ops, README.trees.md) is drawn as its circles, not as its fallback polygon.
2. **unpainted**: magenta hatch (diagonal `/`) where the territory has no ground painted.
3. **obstacles** (the `look` layer 3a' replaces it in the default sets: every map is parchment): by default the union of the RAW obstacles per colour, as drawn: every visible obstacle that is not a forest or a thicket of bushes, whatever its flags (`#5a463a` or the authored colour),
   with a thin darker edge. `--obstacles client` draws the saved `bakedObstacles` (the toolkit still compiles them into client.json, but no client reads them: the client draws the plain obstacles); `both` = client look + red outline of the
   raw union. **The two differ when `bakedObstacles` is stale: warning `PRV-101`, only for a picture that DRAWS the saved bake (client look or
   both)** (run `compile`). The default raw picture shows the raw obstacles, which a stale bake does not change, so it only carries the fact
   (`obstacles.stale` in the sidecar, "(STALE ...)" in the text summary).
3a. **forest** (on in every look; between `obstacles` and `barriers`): the forests of the map (obstacle polygons of kind `Forest`, `forest.add`, `README.forest.md`) as the compile writes them to the
   client file (`forests`: the visible ones merged into massifs, holes filled; `invisible` ones are not drawn). The `obstacles` layer does not draw a forest (it is no wall), so a forest shows up here only.
   Each massif is a DARK FLOOR (the forest colour at half strength), a light green outline, and CROWN DISCS on a simple grid: a row along the border (about 55 units apart, 15 units inside it) and a lattice of 90 units
   inside, anchored to the world, in lighter shades of the forest colour. **The discs are a stand-in**: the layer shows the outline and the tint of the area (the client draws a calm wash of the area with a line and a shadow; the tools never place single trees), so judge the shape, the size and
   where the forest meets paths, camps and the edge, not individual trees. A polygon thinner than 36 units gets no discs (`validate`: `forest.thin`). Legend row "forest: blocks walking
   and shots (crowns are approximate)". Sidecar `forest: { pieces, polygons, areaUnits2, inView, crownsDrawn, approximation: true, items: [{ n, color, areaUnits2, vertices, bbox, inView }] }` (a key only for a map with a visible forest,
   at most 40 items) and a `Forest:` line in the text summary. The layer calls the compile's own function on the model, so it needs no navmesh and shows exactly the pieces `compile` will list.
   The same layer draws the **bushes** (obstacle polygons of kind `Bushes`, `bushes.add`, `README.bushes.md`; the client file's `bushes`) after the forests: a LIGHT translucent tint of the bush colour (the ground shows through: a thicket is walkable),
   a pale outline, and SMALL DISCS (a row along the border about 24 units apart, a lattice of 34 units inside; a polygon too small for either still gets one disc, like the game). Also an approximation. Legend row "bushes: walk and shoot
   through (discs are approximate)". Sidecar `bushes: { ... }` of the same shape as `forest` (a key only for a map with a visible thicket) and a `Bushes:` line in the text summary. A thicket that carries the flags `bushes.add` stores is not
   outlined by the barriers layer (that outline is for flags set by hand); one that lacks a flag is, and `validate` says why (`bushes.flags`). `--layers no-forest` hides both forests and bushes.
3a'. **look** (replaces `obstacles` in the default sets of a map that has a `look`, or with `--look schematic`; sits between `forest` and `barriers`): the SCHEMATIC parchment look, strictly from above.
   Every DRAWN obstacle of kind class Building / Wall / Fence / Rock / Cliff (not `invisible`, not vegetation; a grid contributes one mass per wall cell) is a **mass**, drawn in HEIGHT order, taller on top (`heightCm`, else the client default of its kind:
   Building 500, Wall 350, Fence 120, Rock 400, Cliff 600; at one height the painter order): first a soft SHADOW, the outline shifted SOUTH-EAST (+x, +y on screen) by 0.05 x heightCm world units (a 700 cm roof throws 35 units) in black at alpha 0.25,
   then the fill (the authored colour; the client tone of its kind class when none) and an ink edge. A Room / Courtyard is a flat floor under the masses. A **Hole** (kind `Hole`, `depthCm`) is cut out of every mass TALLER than its floor level (height > depth: the client's rule;
   a mass as low as the floor, a floor and other holes are not cut); its floor is filled with its colour (without one: a pit, depth < 0, takes the client's dark earth, a raised floor a floor tone, a hole at depth 0 is an OPENING and shows the ground), and its outline is dashed ink on top of everything.
   Labels `h450` (height in cm) on a mass and `d-100` (floor depth in cm) on a hole, centred inside it: only when at most 16 masses and holes are in view (`--labels auto`), always with `--labels names`, never with `numbers` / `none`; they are placed after the point and zone labels and dropped
   when they do not fit (counted in the sidecar). Invisible obstacles are not drawn here (the `barriers` layer outlines them, as always; with the look on it leaves out drawn-only pictures: a roof and a hole block nothing). **It is a schematic**: no hand-drawn wobble, wash edge or paper; `--look parchment` is the real thing.
   Legend rows per kind of mass, one for the shadow / height label, one for the hole. Sidecar `look` (see below) and a `Look` line in the text summary.
3a''. **lookdiff** (off; add it with `--layers lookdiff`): PINK hatch where the drawn Building / Wall / Fence masses (a Fence is a wall; minus their openings: Holes with no colour at ground level) and the COLLISION of the same kinds (everything of those kinds that stops walking: not `passable`, invisible ones included)
   differ: a drawn wall nothing blocks (a roof over open ground, a ghost wall), or a blocking wall nobody sees (an invisible collision with no picture over it). Strips narrower than 24 units (the validator's tolerance) are ignored; the pieces keep their corners. A drawn roof over a collision of the same footprint, a door hole over a gap
   in the collision, and rocks / cliffs (not compared) are not a difference. The area is `look.mismatchArea` in the sidecar.
3b. **barriers** (on in the design look, off with `--obstacles client`, the player look): obstacles with `invisible: true` stop walking (and shots, unless shoot-through) but no client
   draws them (compile leaves them out of `client.json` and of `bakedObstacles`), so the obstacles layer above does not show them; this layer draws them as a THIN DASHED cyan outline with no fill (the ground under a barrier, the water paint of a river, stays readable),
   visible `shootThrough` obstacles (shots and sight pass, they still stop walking) with long thicker dashes so the two stay apart (the default water barrier is both: it reads as an invisible barrier), and visible `passable` obstacles
   (you can walk through them) with dots. One shape is drawn one way: invisible first, then shoot-through, then passable. Sidecar `barriers: { invisible, shootThrough }` (plus `passable` when there is one), one line in the text summary.
3c. **decor** (on in every look; between `roads` and `territory`): the props of the map (`README.decor.md`). Each is drawn as its FOOTPRINT outline, coloured by what it does to the player: orange = stops walking and shots,
   yellow dashes = stops walking, shots pass, mint dashes = walk through, red = its type is not in the decor registry (then no outline, only the dot); a DOT at the foot point in the colour of the prop (its own colour, else the base colour
   of its type) and, when there is room (`--labels names`, or auto with at most 16 props in view), the type id. The outline is the polygon the compile turns into a hole in the navmesh and/or the sight layer, never a filled wall. The registry
   is read from the shared dir (`decorRegistry` option; `PRV-117` when it cannot be read: dots only). Sidecar `decor: { total, solid, shotsPass, walkThrough, unknownType, inView }` and `inView.decor`, a legend row per kind and one line
   in the text summary; none of it exists for a map without decor. `--diff-kinds decor` limits a diff to the props.
4. **outlines** (off): every raw rect/polygon outlined (thin red), grid footprints dashed orange.
5. **outside**: darkens everything outside the territory and marks shapes outside it with an X (red = completely
   outside, orange = partly; ground paint, whether it overhangs the edge or lies wholly beyond it, is normal and neither marked nor warned about).
   `PRV-106` is ONE aggregated diagnostic (`count`, the worst shape in `where`, `examples`).
6. **navmesh** (off): the walkable area (territory inset by `navMeshPadding` minus obstacles) in green, from `buildOutputs`.
7. **heat** (off): travel distance from Spawn (or `--heat-from`) over the walkable area, viridis ramp 0 .. farthest
   reachable, legend in world units and seconds at 100 u/s; walkable ground that cannot be reached from the origin is a
   magenta checker. Needs the validation track's `travelField` (`PRV-103` when it is missing).
8. **grid**: lines every `N` world units (auto: about 110 px apart) with the numbers in the margins (left = y, top = x).
9. **zones**: tint + outline in a colour that depends on the zone KIND only (stable across edits).
10. **roads** (detail): road centre lines, dashed white.
10a. **hierarchy** (off; `--layers hierarchy`, best with `no-grid,no-zones` and a `--crop` of one place): the FEATURE TREE drawn on the map (the `as` of every creating op and its owned parts, `query <map> tags --tree`).
    Every feature is outlined with a DASHED line round the union of its shapes and those of its descendants; the deeper the feature lies in the tree the DENSER the dashes (long dashes for a
    place, shorter for a block, a building, dots for an element) and the closer the outline lies to its shapes, so nested groups read as nested lines. One colour per top-level feature (its row in
    the legend), the name of a feature at the top-left of its outline for the first two levels (all levels when the picture is zoomed in, more than 0.3 px per world unit). A feature whose shapes the clipper cannot
    union (a self-intersecting zone) gets no outline. It needs neither the navmesh nor a compile. Sidecar `layers[].drawn` and the note "N outline(s) of M feature(s), depth D".
11. **territory**: the territory outline, dashed white (every edge is a hard world edge).
12. then, when asked: the `--diff` overlay, the `--highlight` outline (yellow), `issues` badges, points and labels.
13. **points**: Spawn white, NPC homes (`kind "Home"` or name ending ` Home`) cyan, others coloured by kind.
14. **scale** bar (bottom left) and **legend**: the GROUND colours in painter order (the colour painted first is 1: the base wash), then the overlay rows
    (obstacles, zone kinds, territory edge, points, diff marks ...). Up to 12 ground colours are rows of the plate (bottom right, labels cut to fit its
    width); with more, or without room for the plate, the ground colours are a strip of numbered chips along the TOP edge of the map window (the
    numbers are those of the text legend) and the overlay rows stay on the plate. The legend is never dropped silently: a row that is not on the
    image says so (`onImage: false`, "too little room" or "legend layer off") in the sidecar and the text summary. `legendMode` in the sidecar:
    `plate`, `strip`, `plate+strip` or `none`.

A ground polygon the Godot client cannot triangulate (self-intersecting, fewer than 3 distinct vertices, area < 0.01) is
drawn red-dashed and hatched and flagged `PRV-102` "will not appear in game"; it does not count as painted ground.

### Reading the image

- Axes: `+x` right, `+y` DOWN (like the game). World `(x, y)` -> pixel
  `px = (x - originWorld.x) * scale + innerRect.x`, `py = (y - originWorld.y) * scale + innerRect.y`.
  The inverse is `x = (px - innerRect.x) / scale + originWorld.x`. All of it is in `sidecar.transform` and in the text
  summary ("Axes: ..."). The margins (gutter) hold the coordinate numbers; the map window is `innerRect`.
- Numbers on the picture are **marker numbers**: points first (array order), then zones; stable for one map state and
  the same in every window, so number 12 in the overview is number 12 in a detail crop. The table (`markers`) gives
  `n, type, id, name, kind, world, px, label` where `label` is `name`, `number`, `none` or `dropped` (did not fit).
- Names use a 5x7 bitmap font (printable ASCII; anything else is drawn `?`, the sidecar has the real text; lower-case
  `g j p q y` are squeezed into 7 rows and can look odd). 7 px text is only legible at 1:1: that is why images stay at
  1400 px (overview), 1100 px (detail) and 2000 px (sheet) at most; larger sizes warn (`PRV-105`) because viewers
  downscale above ~1600-2000 px.
- `labels auto`: names where they fit (priority: highlighted, Spawn, NPC homes, other points, zones), the number when the
  name does not fit, nothing when neither fits (counted, `PRV-104`); on a crowded view (> 30 markers) numbers only.
- Diff marks: `+n` green (added), `-n` red dashed (removed, drawn from the older state), `~n` yellow (changed, the old
  outline dashed orange). `n` is the row in `sidecar.diff.entries`. Eight or more entries of one change, kind and set of changed fields (30 straw
  tufts that only changed colour) share ONE plate `+xN` / `-xN` / `~xN` at their biggest member: their rows carry `group`, `sidecar.diff.groups` has
  the plate. `--diff-style outline` fills nothing (the colours under the marks stay visible); `--diff-kinds polygon,zone` marks only those kinds.
- The header line says `[overview, ...]` only for the whole territory; an explicit window (`--crop`, `--center`, `--around`) on the default view is
  `[window, ...]` (it is still drawn at the overview size, 1400 px).
- Issue badges: numbered circles (red error / orange warning / blue info) at `where.x/y` of the validate findings.

## Flags

| flag | meaning |
|---|---|
| `<map>` (positional) | map id (working copy in `work/<map>/`) |
| `--out <abs path>` | write the PNG exactly here (directories are created); the sidecar goes to `<out minus .png>.json` (`<out>.json` when it has no `.png`); relative paths resolve against the cwd |
| `--name <stem>` | file stem of the default output (`[A-Za-z0-9_-]`), default = the view name or `diff` |
| `--view overview\|detail\|sheet` | overview (default): whole territory ~1400 px; detail: a window ~1100 px, when no window is given it frames `--highlight`, else the diff's changes, else Spawn at 1 px/unit (`PRV-108`); sheet: overview + up to 3 detail windows in one image <= 2000 px (windows: `--windows`, else around `--highlight`, else one CLUSTER of the diff's changes each - k-means on the changed shapes, never merged into one window as big as the map, each at most 40% of the territory across - else Spawn and the busiest areas) |
| `--crop x,y,w,h` | world rectangle: top-left corner, then width and height (NOT two corners: `query --bbox` is `minX,minY,maxX,maxY`; `query --rect` is `x,y,w,h` like this). A leading minus needs the `=` form: `--crop=-500,-300,1000,600` |
| `--center x,y` `--zoom z` | window centred on a world point at `z` pixels per world unit (default 1; `--center=-100,50` for a negative first number). `--zoom` without `--center` is an error |
| `--around <id\|name>` (repeat) | frame these shapes (+25%, at least 600 units); an exact id, else an exact name, else a case-insensitive name; ambiguous names match every shape |
| `--size <px>` | long edge of the image, 200..2000 (default 1400 / 1100 / 2000) |
| `--layers a,b,no-c` | edit the default layer set: a plain name adds, `no-name` (or `-name` as `--layers=-name`) removes, `all`/`none` reset. Repeatable. Names: `ground unpainted obstacles forest look lookdiff barriers outlines outside navmesh heat grid zones roads decor territory points issues scale legend` |
| `--labels auto\|names\|numbers\|none` | label mode (default auto); with the look layer `names` always writes the `h450` / `d-100` labels, `auto` only when at most 16 masses and holes are in view |
| `--grid auto\|off\|<step>` | grid spacing in world units |
| `--obstacles raw\|client\|both` | see above (default raw); with `client` or `both` the default sets keep the `obstacles` layer and show no `look` layer (the saved bake is what you asked for) |
| `--look auto\|schematic\|parchment` | how the parchment look is shown (default auto). `auto` and `schematic`: the `look` layer instead of the raw `obstacles` layer in the default sets, for every map (a map without a `look` is parchment: the client has one look). `parchment`: the schematic picture PLUS the REAL render of the Godot client as a second picture `look.png` (`<name>.look.png` with `--name`; see "The real render" below) |
| `--godot <exe>` | with `--look parchment`: the Godot console executable (default: env `MAP_AGENT_GODOT`, env `GODOT`, `C:\Tools\Godot\Godot_v4.7.2-stable_win64_console.exe`, `godot` on PATH; the same search as `bake`) |
| `--heat` / `--heat-from x,y` | add the heat layer / its origin (default Spawn) |
| `--highlight <id\|name>` (repeat) | outline shapes in yellow; unknown refs warn (`PRV-110`) |
| `--diff <ref>` | compare with an earlier state: a revision number (`history <map>` lists them, undo/redo revisions work too), a hash prefix of 6+ hex characters (`history/<hash>.json.gz`, the gzip-compressed state), `previous` (before the current state on the undo timeline), `published` (the last published state; falls back to the published file when its snapshot was trimmed) or `current` (the working copy as it is: with `--with`, what the dry run would change) |
| `--diff-style overlay\|outline\|side` | overlay (default): translucent fills + outlines on the current state; outline: outlines only, nothing filled; side: BEFORE \| AFTER panels of the same window. For `--view sheet` every panel gets the overlay / outline |
| `--diff-kinds a,b` | only mark these shape kinds in the diff (`rect polygon grid obstacle zone point colorzone road`); counts, windows and entries follow. Needs `--diff` |
| `--windows "x,y,w,h;x,y,w,h"` | with `--view sheet`: the detail windows (1 to 3, same rectangle form as `--crop`) instead of the automatic ones. Negative first number: `--windows="-500,-300,1000,600;0,0,800,600"` |
| `--zone-tint <0..1>` | fill strength of the zone tint (default 0.16; **0 = zone outlines only**: the ground under a camp stays visible) |
| `--with <batch.json>` | render the result of a DRY RUN of the batch on a clone of the working copy (see below) |

Default layers: overview = `ground unpainted obstacles forest barriers outside zones decor territory grid points scale legend`;
detail = the same + `roads`; sheet panels = the same without `legend`. For a map with a look (`--look auto`) or with `--look schematic` / `parchment`, `obstacles` is replaced by `look`.

Examples:

```
preview demo                                       # whole territory
preview demo --view detail --around "Gate 0-1" --highlight "Gate 0-1" --layers navmesh
preview demo --crop=-500,-300,1000,600 --labels names --layers outlines
preview demo --center 0,0 --zoom 2 --obstacles both
preview demo --view sheet --diff previous          # overview + windows around the changes
preview demo --diff 12 --diff-style side
preview demo --heat --layers no-points,no-zones    # travel time from Spawn
preview demo --look parchment --name overview      # the schematic overview.png + the REAL Godot render overview.look.png (a window opens, about 5-20 s)
preview demo --layers lookdiff                     # a map with a look: hatch where the drawn walls and the collision differ
preview demo --zone-tint 0                         # camps as outlines: judge the ground under them
preview demo --diff 12 --diff-style outline --diff-kinds polygon,zone
preview demo --with work/batch.json --diff current # what applying batch.json would do, without applying it
```

## `--with <batch.json>`: look before you apply

`preview <map> --with <batch.json>` loads the batch exactly like `apply` (same validation, same errors: a failing batch is the apply error and nothing is
rendered), runs it in DRY-RUN mode on a CLONE of the working copy (`ops/applyBatch.js`, the document is only read through `serialize()`) and renders the
result. Nothing is committed: no revision, no undo step, map.json / meta.json / journal / history untouched (tests compare every file byte for byte).
Heat, issues badges and the diff use the dry-run result (the `issues` layer validates it through the library, not the command, which reads the working
copy). The default file is `work/<map>/preview/dryrun.png`. The text summary starts with `DRY RUN: this picture is the result of batch "<label>"
(n ops: a created, b changed, c deleted) applied to a clone of rev R; nothing was committed ...`, `PRV-116` says it again, the batch's own
diagnostics follow with the prefix `dry run:`, and `result.dryRun` / `summary.dryRun` / `sidecar.dryRun` carry the numbers (`wouldChange created changed
deleted baseRev committed:false findings first`). Combine with `--diff current` to mark exactly what the batch changes.

## The real render: `--look parchment`

The schematic look is a reading aid; the picture the player gets is drawn by the Godot client (ground shaders, hand-drawn wobble, wash edges, shadows, paper). `--look parchment` renders THAT as a second picture:
the state that is drawn (the working copy, or the dry-run result of `--with`) is compiled in memory, its client file is written to a scratch folder, and the client's offline overview tool
(`clientGodot/tools/map_overview.tscn`, `--client-file`, `--baked=0`, `--look=parchment`) draws it with the real code. The picture is `<name>.look.png` next to the main PNG (`<out minus .png>.look.png` with `--out`; plain `look.png` when neither `--name` nor `--out` is given, so a new `--name` per pass keeps every real render), listed in the envelope as the
artifact `look-png`, and `result.lookRender` / the sidecar block `lookRender` say what happened. The main picture is always the schematic one (the same layers as `--look schematic`), so the two can be compared: shadows fall south-east in both.

- **It opens a real window and takes about 5-20 s** (more when the client project must be imported first), so it runs only on an explicit `--look parchment`; never for `auto`. Only the process this run started is ever killed (on a timeout of 180 s).
- With an explicit window (`--crop`, `--center`, `--around`) the same rectangle is passed to Godot as `--region`; otherwise the tool frames the bounds of the map's ground and obstacles itself. The ground in the real render is the zone colours plus the client's own noise.
- Godot not found = info `PRV-118`; a failed run = warn `PRV-119`. Neither is an error: the command still succeeds with the schematic picture, and `look.png` is not listed. Nothing is written into the work copy or `shared/` (the compile happens in memory; the scratch folder is removed).

## Result, files, sidecar

The command returns (`envelope.result`, kept small): `png`, `sidecar`, `width`, `height`, `bytes`, `rgbSha256`, `view`,
`window` (world bbox, or one entry per sheet panel), `unitsPerPx`, `pixelToWorld`, `text` (the text summary, one string per line, cut at ~9000
characters), `summary` (the small object the envelope keeps inline when the result is large: `png sidecar size view window dryRun? inView layers diff?
warnings[{code message count?}] moreWarnings hints?`, at most ~2 KB), `warnings` (count of warn/error
diagnostics) and `summary` (the text summary, one string per line, cut at ~9000 characters). `diagnostics` carries the
PRV- findings; `artifacts` lists `png` and `preview-json`. The full text and the whole sidecar are in the `.json` file.

Sidecar (version 1, `kind: "view"`):

```
{ version, kind: 'view',
  map: { mapId, name, navMeshPadding, rev?, hash? },
  image: { width, height, rgbSha256 },                  // sha256 of the RGB bytes, stable across processes
  view: { kind, window, description, size },
  transform: { scale, unitsPerPx, originWorld: {x,y}, innerRect: {x,y,w,h}, gutter: {l,t,r,b}, worldBBox, yAxis: 'down' },
  territory: { kind, spec, fingerprint, polygons, bbox, areaUnits2 },
  layers: [{ name, drawn, note? }],                     // all layers in draw order
  labels: { requested, used, dropped },
  obstacles: { mode, drawnFrom: 'fresh-union'|'saved-baked'|'raw-fallback', drawnPolygons, savedBaked, rawUnion, stale, staleReason },   // (forests and bushes are not obstacles here)
  look?: { mapLook, masses, floors, holes, heights: { min, max }, drawnOnly, collisionOnly, mismatchArea, mismatchPieces, inView?: { masses, holes }, labels?: 'none' | { drawn, dropped }, skipped? },   // a key for a map that states a look, or when `look` / `lookdiff` is drawn: masses = drawn obstacles (Building, Wall, Fence, Rock, Cliff), heights = min / max of their heightCm in cm (null without a mass), drawnOnly = masses that block nothing, collisionOnly = invisible obstacles, mismatchArea = u2 where the drawn walls and the collision differ (see lookdiff)
  lookRender?: { mode: 'parchment', status: 'ok'|'missing'|'failed', png?, seconds?, godot?, region?, log? },   // only with --look parchment: what became of the real render
  forest?: { pieces, polygons, areaUnits2, inView, crownsDrawn, approximation: true, items: [{ n, color, areaUnits2, vertices, bbox, inView }] },   // only with a visible forest
  bushes?: { pieces, polygons, areaUnits2, inView, crownsDrawn, approximation: true, items: [...] },   // the same block, only with a visible thicket
  grid: { stepUnits } | null,  scaleBar: { units, px } | null,
  legendMode: 'plate'|'strip'|'plate+strip'|'none',
  legend: [{ swatch: '#rrggbb'|null, kind, label, chip?, onImage? }],   // ground colours first, in painter order (chip = their number); onImage false = not drawn
  inView: { colorZones, roads, rects, polygons, grids, zones, points, bakedObstacles },
  markers: [{ n, type: 'point'|'zone', id, name, kind, world: {x,y}, px: {x,y}, label }],
  droppedLabels: [{ n, name }],
  highlight: [{ id, kind, name, world, inView }],
  issues: [{ n, code, level, message, kind, id, name, world, drawn }],
  diff: { description, style, filteredKinds?, counts, mapFields, groups: [{ g, change, kind, fields?, count, entries: [first, last], world, badgeDrawn }],
          entries: [{ n, change, kind, id, name, bbox, fields?, group?, badgeDrawn }] } | null,
  zones: { inView, tint, tintsGround } | null,   dryRun?: { batch, ops, wouldChange, created, changed, deleted, baseRev, committed: false, findings, first },
  heat: { cell, cells, walkableCells, reachableCells, unreachableCells, unreachableAreaUnits2, maxDistUnits, maxSeconds, speedUnitsPerSec, from } | null,
  outside: { outside, partial, groundOverhang, checked, listed } | null,
  unpainted: { pctOfVisibleTerritory } | null,  skippedPolygons: [{ id, name, kind, problem, world }],
  navmesh: { polygons, holes } | null,
  warnings: [{ code, level, message, id?, hint? }],
  files: { png, json }, text: [...] }                    // added by the command
```

A sheet (`kind: "sheet"`) has `image`, `layout`, `panels: [{ index, caption, origin: {x,y}, size, sidecar }]` (each panel keeps
its own view sidecar; sheet pixel = panel pixel + `origin`) and the merged `warnings`.

## Library

```js
import { renderMapView, renderSheet, renderBeforeAfter, diffModels, filterDiff, parseDiffKinds, loadSnapshot, resolveLayers } from './lib/preview/index.js';
const res = renderMapView(model, territory, { view: 'detail', window: { kind: 'around', refs: ['Spawn'] }, labels: 'names' });
// res = { width, height, rgb /* Buffer, RGB */, sidecar, text /* string[] */, diagnostics, viewport }
const png = encodePng(res.width, res.height, res.rgb);        // editor bridge
```

`renderMapView(model, territory, opts)` is pure (no clock, no randomness, no files, never mutates the model). Window specs:
`{kind:'territory'|'content'|'crop'|'center'|'around'|'bbox'|'raw', ...}` (see `window.js`). Options: `view layers labels
grid obstacles look zoneTint highlight heat heatError diff diagnostics gutter size info window` (`diff: { diff, before, description, style: 'overlay'|'outline' }`; `renderSheet` also `windows`).

| module | job |
|---|---|
| `lib/render/raster.js` | `Canvas`: AA scanline fill (nonzero/evenodd, holes, 4 sub-scanlines), strokes with true thickness and dash, circles, hatch, coverage masks, clip rect, text (colour helpers: lib/kernel/color.js) |
| `lib/render/font5x7.js` | the 95-glyph bitmap font, `textWidth`, `drawableChars` (non-ASCII -> `?`) |
| `viewport.js` `window.js` | world <-> pixel transform with gutters, nice grid steps, window selection, shape lookup by id/name |
| `layers.js` `labels.js` `palette.js` | one function per layer, greedy label placement, all colours |
| `../doc/lookModel.js` | (the model lives in the doc layer so the validator reads the same one) the drawn masses, floors, holes (with their cuts) and the drawn-versus-collision mismatch behind the `look` / `lookdiff` layers and the sidecar block `look`: computed once, in one place |
| `parchment.js` | `--look parchment`: compile in memory, write the client file to a scratch folder, run Godot's `map_overview`, copy the picture out (Godot through `lib/bake/godot.js`, `bakeDeps` is the test seam) |
| `fidelity.js` | skipped ground polygons, stale baked obstacles |
| `heat.js` | paints a `TravelField` (computed by `lib/validation/field.js`) |
| `diff.js` `sheet.js` | entity diff + older states; contact sheets, before/after, `autoWindows` |
| `renderMapView.js` `describe.js` | the orchestrator and the text summary |

## Diagnostics (`PRV-`)

| code | level | meaning |
|---|---|---|
| PRV-001 | error | invalid option (crop / center / zoom / grid / heat-from / window) |
| PRV-002 | error | unknown layer name |
| PRV-003 | error | `--around` matches no shape |
| PRV-004 | error | `--diff` reference cannot be resolved |
| PRV-005 | error | the image could not be written |
| PRV-101 | warn | baked-stale: saved `bakedObstacles` differ from the raw obstacles (or are missing); only when the picture draws them (`--obstacles client` / `both`) |
| PRV-102 | warn | skipped-polygon: a ground polygon the Godot client will not draw |
| PRV-103 | warn | heat-unavailable (no travel field) |
| PRV-104 | info | labels-dropped |
| PRV-105 | warn | legibility: image wider than 1600 px |
| PRV-106 | warn | outside-territory: gameplay shapes (points, zones, obstacles) lie (partly) outside; ground paint never counts; ONE diagnostic with `count` / `examples` |
| PRV-107 | warn | navmesh-empty |
| PRV-108 | info | window-defaulted (detail view without a window) |
| PRV-109 | warn | bad-colour (drawn grey) |
| PRV-110 | warn | highlight-not-found |
| PRV-111 | info | heat-unreachable: walkable ground not reachable from the origin |
| PRV-112 | info | view-adjusted (size capped at 2000) |
| PRV-113 | info | diff-identical |
| PRV-114 | info | issues-unavailable (no validate command) |
| PRV-115 | warn | preview-degraded (the compile step failed) |
| PRV-116 | info | dry-run: the picture is the result of a batch dry run (`--with`); nothing was committed |
| PRV-118 | info | godot-missing: `--look parchment` needs Godot and none was found (the message lists the places looked at); only the schematic picture exists |
| PRV-119 | warn | parchment-failed: the Godot run could not start, timed out, exited with an error or wrote no picture (the message quotes the last output lines; `lookRender.log` has more); only the schematic picture exists |

At most 12 diagnostics per code are emitted per render (an info line says when more were found); the sidecar tables are complete.

## Limits and notes

- Deterministic: same model + territory + options => same `rgbSha256` (also across processes). PNG bytes depend on the
  zlib of the Node version, so compare the RGB hash, not the file.
- A diff compares authored shapes by id and field values with the ops track structural diff (lib/doc/diff.js); a shape that
  only moved in the paint order shows as changed with the field "order". `bakedObstacles` are derived and ignored.
- The heat layer is nearest-cell (cells are `cell` units wide, 25 by default) and as exact as the field; it paints the
  numbers of the validation track, it does not compute them.
- The textures and the hand-drawn paper marks of the Godot client are not reproduced: "same polygons, same colours,
  same painter order", seen from straight above. The `look` layer is a schematic of the parchment look (heights as order, shadow and labels, cuts as polygons); the real hand-drawn picture is `--look parchment`.
- Cost: about 0.2-0.5 s per picture on a real large map (about 13.7k x 12.2k units), 7.5 MB buffer at 1400 px.
