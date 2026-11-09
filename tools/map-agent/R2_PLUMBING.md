# R2 plumbing: the contract for the three parallel developers (S, W, G)

Written by the plumbing developer (R2-P0). Everything described here exists, is tested and is FROZEN for the three developers:
**nobody edits a file listed under "frozen" (section 10); everything an area needs is added in the area's own files.** If you
think a frozen file needs a change, stop and tell the lead.

- **S** = structures + buildings + settlement (`wall.add fence.add room.add corridor.add building.add settlement.add`)
- **W** = water + barrier + road routing (`lake.add river.add`, the invisible-barrier helper if any, `road.route`, validation `road.*`)
- **G** = shapes + scatter + paint + camps (`ridge arc edgeBand massif ragged sector` shape types, `scatter`, `paint.*`, `camp.place`)

Binding decisions: `.claude/design/map-agent-tools/DECISIONS.md` ("R2 alignment"). Design reports: `R2_design_shapes_scatter.md` (G), `R2_design_structures_water.md` (S, W).
Run the tests with `cd tools/map-agent && node ../map-editor/node_modules/vitest/vitest.mjs run` (never `npx`). Messages are ASCII. `tools/map-editor/**` and `shared/maps/**` are read-only.

## 1. How to add an op (the whole recipe)

1. **Write the builder** in your own files (pure geometry under `lib/geom/<name>.js`, op logic under `lib/ops/<area>/...`). Create shapes ONLY through `ctx.emit`
   (`rect`, `grid`, `point`, `road`, `polygons`, `zone`, `adopt`); read the world ONLY through `ctx.shapeViews()` / `ctx.visibleModel()` / `ctx.select` / `ctx.refShapes` (section 3).
2. **Define the op** in `lib/ops/defs/<area>.js` as plain data, exactly like `defs/array.js`, and put it in the area's stub list:

   | area | file | list |
   |---|---|---|
   | G | `defs/scatter.js` `defs/paint.js` `defs/camp.js` | `scatterOps` `paintOps` `campOps` |
   | S | `defs/structures.js` `defs/settlement.js` | `structureOps` `settlementOps` |
   | W | `defs/water.js` `defs/road.js` | `waterOps` `roadOps` |

   `defs/index.js` already concatenates all lists and `library.js` already registers `allOps`: **you never edit `index.js` or `library.js`.** The stub files are yours.
3. **Op definition fields** (`ops/registry.js`): `name` (`noun.verb`), `kind: 'create'`, `summary` (>= 16 characters), `description?`, `params` (schema language + `format` markers from `ops/params.js`),
   `check?(params, path, errors)`, `example` (a complete valid op with an `as`: the registry test applies it on a varied map and `unknownFields.test.js` checks field preservation),
   `roles?` (role words the op stamps), `orderKinds?` (see 5.4), `run(ctx, params) -> void | { targets?, summary?, details?, note? }`.
   - **Do not declare `order` or `parent`**: the registry adds both to every creating op (an op that declares `order` itself keeps its own declaration; declaring `parent` is an error).
   - A composite that can drop named points/zones (gates, buildings, camps) declares `confirmRename: { type: 'boolean', default: false }` (the name lock, OPS-013, reads it from the params).
   - `run` is synchronous (it runs inside the seeded id scope). Throw only through `ctx.fail`.
4. **Register your codes** in your own codes file (section 7) with `registerOpsCodes({ 'OPS-120': { level, summary, hint } })`; `ctx.fail(code, msg)` then carries the hint.
5. **Document** the op in your own `lib/ops/README.<area>.md` (op name in backticks, every code, every shape type, at least one runnable JSON batch). The sync tests read ALL `README*.md`; do not edit `README.md`.
6. **Test** in your own files (`tests/ops/<area>/*.test.js`, `tests/geom.<name>.test.js`). Passing + failing fixture per rule; replay == fresh; determinism; id stability (section 11 lists what to copy).
7. Run the full suite before you report.

The registry refuses a malformed op at import time (bad name, missing example, unknown role, reserved param), so a mistake shows up as a failing import, not as a surprise at apply time.

## 2. How to add a ShapeSpec type (G)

`lib/ops/shapes/<type>.js`, one file per type, imported from `lib/ops/shapes/index.js` (your file, currently an empty stub; `defs/index.js` imports it).

```js
import { registerShapeType } from '../shapeRegistry.js';
registerShapeType('edgeBand', {
  props: { depth: size({ required: true }), window: { type: 'any' }, ... },   // schema language, like the built-in types; unknown properties are rejected
  centred: false,                                                              // true: also takes at | cx+cy (checkCentre)
  check(spec, path, errors) { ... },                                           // optional cross-field static check
  resolve(ctx, spec, rel, resolveShape) { return regions; },                   // ExPolygon[] of UNROUNDED coordinates; resolveShape resolves nested shapes
});
```

A registered type is a ShapeSpec type like the built-in ones: `polygon.add`, `colorZone.add`, `zone.add`, `boolean`, `offset`, selectors' `within` and the `ref` form all accept it. The error text of an unknown
type, the OPS-006 hint and `apply --catalog` (`shapeTypes`) list registered types automatically. The README test requires every registered type to appear in a `README*.md` in backticks.
Draw random numbers from `ctx.rngFor(...)` (or an absolute `createRng('organic:<seed>')` when the shape has its own `seed`): section 8.

## 3. The context API an op may use

`run(ctx, p)`; `ctx` is an `OpContext` (`ops/context.js`; its header comment is the reference).

| member | meaning |
|---|---|
| `ctx.emit` | the emit choke point. `rect({cx,cy,w,h,rot,name,color,kind,npc,extra,flags})`, `grid(...)`, `point({x,y,name,kind,extra})`, `road(...)`, `polygons(region,{as:'polygon'\|'colorZone',name,color,kind,extra,flags,holes,rel,feather,edge,height,zoneOrder})`, `zone(region,{name,kind,color,extra,rel})`, `adopt(kind, raw)`. Territory policy, hole split, rounding repair and the vertex tally happen inside |
| `ctx.shapeViews()` | shape views of the map as a FRESH build of the batch would see it at this op (below) |
| `ctx.visibleModel()` | the MapModel with the hidden shapes/groups left out (a shallow clone: never modify it; `contextFor(ctx.visibleModel(), territory)` and the bake work on it) |
| `ctx.select(target, rel, opts)` / `ctx.refShapes(ref, rel)` / `ctx.point(v, rel)` / `ctx.path(v, rel)` / `ctx.shape(spec, rel)` / `ctx.outlines(shapes, rel)` | the resolvers; all of them already respect visibility, `@alias.role`, subtrees |
| `ctx.rng` / `ctx.rngFor(label)` | seeded streams of THIS op (section 8) |
| `ctx.part(label, fn, { group? })` (`ctx.child` is the same) | a named part with its own stable id stream and, with an `as`, an OWNED child feature (section 4) |
| `ctx.previous` | the previous incarnation of the feature this op replaces: `{ tags, shapes: [{ id, kind, tag, raw }] }` (deep copies, no `groupId`); empty for a new feature. Use it to keep what must not move on a re-apply (`camp.place` keeps existing camps) |
| `ctx.padding` / `ctx.minCorridor` | `navMeshPadding` of the map (the actor radius, default 10) / the minimum corridor 75 (`kernel/limits.js MIN_CORRIDOR`, the same number as `validate --min-corridor`): every default clearance derives from them |
| `ctx.territory`, `ctx.requireTerritory(rel)`, `ctx.policyFor(kind)` | the territory (`OPS-017` when missing) and the per-kind policy |
| `ctx.warn(code, msg, {hint, where, level, rank})` / `ctx.fail(code, msg, {hint, where})` | diagnostics that name `ops[i] <op>:`; `rank` says how bad a finding is among those of its code (the aggregate shows the worst) |
| `ctx.warnLater(code, msg, opts, check)` | like `warn`, but the diagnostic is kept only when `check(finalModel)` is true after the WHOLE batch ran (a finding about shapes that a later op deletes or moves must not be reported); it keeps its place among the diagnostics of the op, and sets `ops[i].warning` when it is a warning. The gap guard uses it. A finding judged only at the end costs nothing for ops that have none |
| `ctx.createBudget`, `ctx.confirm`, `ctx.hidden`, `ctx.hiddenTags`, `ctx.scope`, `ctx.takenIds()` | budget of shapes the batch may still create; confirmRename/force flag; the visibility sets; the id scope; the shared taken-id set (you rarely need it) |

**Result of `run`:** `targets` (ids the alias `as` stands for; default: the created shapes), `summary` (appended to the op's summary line: `created 3 polygon; wall: 3 piece(s), 3 gap(s)`),
`details` (JSON data returned as `ops[i].details`: resolved gaps, placed buildings, crossings, rejection counts; copied, capped at 16000 characters of JSON, beyond that `{truncated:true,chars}`), `note`.

### 3.1 Visibility: an op sees only what is ABOVE it (M2)

When a batch is applied again, the previous incarnation of every feature that a LATER op of the same batch re-creates is still in the map. Without a rule, an op that reads the world
(avoid roads, keep clear of walls, a reference to another feature) saw a different map on the second apply than on the first. The engine therefore hides, for op *i*, the shapes of every feature
(with its owned children) that an op with index > *i* creates. `ctx.shapeViews()`, `ctx.visibleModel()`, `ctx.select`, `ctx.refShapes`, persisted `@tag` lookups and selector `tag:` all leave them out.

Consequences you must honour:
- **Never read `ctx.model` to look at the world** (it still holds the hidden shapes). Use `ctx.shapeViews()` / `ctx.visibleModel()`. `ctx.model` is for writing helpers that MapModel needs (`model.addGroup`, ...), as `feature.adopt` does.
- Batch order rule for authors (document it in your README): world first (structures, water, relief, edge dressing), then `spawn.set`/points, then camps, then roads to them, then obstacle scatter, then paint scatter and dressing. An op avoids what is above it.
- A reference to a feature only a later op makes fails (OPS-002, "defined later in this batch") on the first apply AND on every re-apply.
- Test it: `tests/ops/visibility.test.js` is the template (an op that reads the world placed before one that is re-created later; `engine(ops, { model: first.model })` must give identical bytes and an empty diff).

Not covered (known limitation): the naming-contract guard (OPS-010 duplicate names) and the name lock look at the whole model, hidden shapes included.

## 4. Parts and the feature tree

A creating op with an `as` makes ONE feature (a MapModel group whose `genTag` is the `as`). A composite op wraps each piece in `ctx.part`:

```js
run(ctx, p) {
  ctx.emit.polygons(groundRegion, {...});                  // the feature's own member
  ctx.part('walls', () => { ctx.emit.rect({...}); ... });  // child feature  <as>~walls
  ctx.part('houses', () => {
    for (const [i, h] of houses.entries()) ctx.part(`h${i}`, () => { ... });   // grandchildren  <as>~houses~h0 ...
  });
}
```

- **Stable ids.** Every part draws its shape ids from its own seeded stream (`ids:<scope>/<path>`), so changing the number of gates never re-labels the ids of the walls: the apply diff shows real creations/deletions, not "changed". Label rules: letters/digits/`_`/`-`, 1 to 32 characters, used once per parent per run (OPS-180). Use a label that names the thing (`walls`, `gates`, `house-3`), not a loop counter that shifts when an item is inserted.
- **Tree.** The shapes of a part are the members of the OWNED child feature `<as>~<label>` (`genParent` = the tag above it). Tags never contain `/`; `~` is reserved for owned children (an `as` cannot contain it). A feature with no shapes of its own but with children is a legal container (a hamlet whose pieces are all parts).
- **`{ group: false }`** keeps only the stable id stream: the shapes stay members of the enclosing feature/part. **Use it for many small pieces** (every instance of a scatter, every fence post); a child feature per instance would be thousands of groups.
- A part inside a part nests. A part of an op without `as` is only an id scope (no feature exists).
- Replace-by-tag replaces the feature, its owned children and puts everything back into the old array slots; group ids are stable (a child keeps the id it had); an unchanged re-run keeps `genRev` (byte-identical). Gates 1 -> 3 -> 0 -> 1 gives no OPS-020, no orphans.
- A parent target (`@alias`, persisted `@tag`, `{tag}`) means the whole subtree; `{ "tag": "x", "descendants": false }` the node alone. `shape.move/rotate/set/delete/duplicate/reorder` on a parent act on every descendant shape (rigidly around one pivot for move/rotate). `@alias.centroid/.bounds/.outline` cover the subtree too.
- **The rule for adopted children** (hung under a feature by a creating op's `parent` param or by `feature.adopt`): replacing the parent re-creates only the children the parent op makes; adopted children survive and stay attached (their `genParent` is a plain tag string that matches the re-created parent). Pruning an orphaned parent likewise leaves them (they become top-level; warning OPS-184 once). `shape.delete` on the parent deletes the whole subtree, adopted children included.
- Children made by an op cannot be adopted away or detached (OPS-183); adopt/detach are the user's tools, not yours. Do not write `genParent` yourself: `ctx.part` and the engine do.
- Anything an agent needs to know about the tree is in `lib/ops/README.features.md`; `query tags` prints it (`--tree`).

## 5. Registry features

### 5.1 Roles (`@alias.entrance`)
Stamp an inert `role` on the shapes you make (`extra: { role: 'entrance' }`; it is no protected field and never reaches the compiled files). The fixed vocabulary is `ROLE_WORDS` in `ops/roles.js`
(wall gate door tower fence post building room corridor floor interior entrance ground plaza street ruin shore water deep bank crossing ford bridge island obstacle scatter patch camp rim halo).
Declare the roles your op stamps in `roles: [...]` (checked against the list; shown by `listOps`, `--describe`, `--catalog`). Agents then write `"@ashen.entrance"`, `"@ashen.gates"` (plural: a trailing `s` is dropped) as a point,
a target, a bounds or a shape, and `{ "tag": "ashen", "has": { "role": "wall" } }` works too. A role no member has is OPS-002 with the roles that exist in the hint. **The list is frozen**: a missing word is the lead's change to `roles.js`.

### 5.2 `parent` and `order` (added by the registry)
Every creating op accepts `parent` (a feature to hang its feature under; needs an `as`; validated by the engine) and `order` (painter order of the shapes it makes). You declare neither. The engine resolves `parent` BEFORE your `run`
and stamps `genParent` after it; your op never sees it. To read it anyway: `op.params.parent`.

### 5.3 Post-op guards (S: gap guard)
`registerOpGuard(name, (ctx, { diff, def, op }) => ...)` from `ops/opGuards.js`. Registered guards run after EVERY op on its diff, next to the core guards, in registration order, without editing the engine.
S registers its `guardGaps` here (local sealed-gap / narrow-gap warnings for new obstacles and solid decor, judged again on the final model of the batch through `ctx.warnLater`) from `ops/build/gapGuard.js`; register at import time (the module must be imported from your defs file) and keep it fast (it runs after every op). Report with `ctx.warn`; `ctx.fail` rolls the batch back.

### 5.4 `orderKinds`
`order: {above: "@x"}` only works inside ONE array (colour zones and roads share one; rects, polygons, zones ... each have their own). A composite with pieces in several arrays declares the kinds `order` applies to
(`orderKinds: ['colorZone', 'road']` or `['polygon']`); without it `order` is applied to every shape the op makes (and refused across arrays as before).

Shape types, codes and guards: sections 2, 7 and 5.3. Op names are `noun.verb`; the registry refuses a second op of the same name.

## 6. Obstacle flags (all areas that make obstacles)

Three optional booleans on rects, polygons and grids (only `true` is stored), all EFFECTIVE: `invisible` (left out of `client.json` `obstacles` and `bakedObstacles`, kept in the server file, so it blocks but is never drawn), `passable` (left out of the navmesh:
you walk through it; still drawn) and `shootThrough` (left out of the line-of-sight layer: shots and sight pass; still drawn, still stops walking). The checks that mean "what stops walking" read `ctx.movementUnion` / `ctx.blockers`, line of sight reads `ctx.obstacleUnion`. `rect.add`, `polygon.add`, `grid.add` take them; pass them to the emitter with `flags: obstacleFlagsOf(p)` (`doc/shapes.js`), or `extra: {...}`.
The obstacle `kind` label is free text with TWO exceptions: a polygon with `kind` exactly `Forest` is a forest (the compile draws it as a forest, not a wall; it blocks as ever) and one with `kind` exactly `Bushes` is a thicket (drawn as bushes; the op stores `passable` and `shootThrough` on it, so it blocks nothing). `forest.add` / `bushes.add` are the ops that create them (role words `forest`, `bushes`, `ops/roles.js`); a generator that dresses a place with woods or undergrowth uses them, never one obstacle per tree or bush.
Defaults for the generators (DECISIONS.md): fences and the water barrier `shootThrough: true`, walls/relief/buildings none. W lays the water barrier over water with an explicit op (`invisible: true`, `kind: "Water"`); lake/river ops add none automatically.

## 7. Diagnostic codes

| range | owner | file |
|---|---|---|
| OPS-001..021, 101..119 | core | `ops/codes.js` |
| OPS-022, OPS-160..179 | G (shapes, scatter, paint, camps) | `ops/codes.shapes.js` (`SHAPE_CODES`) |
| OPS-120..139 | S (structures, buildings, settlements) | `ops/codes.structures.js` (`STRUCTURE_CODES`) |
| OPS-140..159 | W (water, roads) | `ops/codes.water.js` (`WATER_CODES`) |
| OPS-180..199 | plumbing | `ops/codes.js`: 180 part label, 181 outline lost area in rounding, 182 bad `parent`, 183 adopt/detach refused, 184 child lost its parent (185..199 free for the lead) |

Your file: `export const MY_CODES = Object.freeze({ E_GAP: 'OPS-120', ... }); registerOpsCodes({ [MY_CODES.E_GAP]: { level: 'error', summary: '...', hint: '...' }, ... });`
The catalogue level is authoritative, not the number (S/W put errors in the 1xx range; that is fine). Never reuse or renumber a code. Every error and warning carries a `hint` (default hint from the row, or per call). `tests/ops/codes.test.js` requires a summary and (for errors and warnings) a default hint for every OPS code of every area.
Validation codes (`VAL-`) are separate: only W adds a validation check in R2 (section 9).

## 8. Seeds and ids

Precedence (most specific first; the same rule for every generated shape):
1. a **shape-level** `seed` (blob, ridge, ...) pins THAT shape node absolutely: its stream is keyed by the type and the seed only (`createRng('blob:<seed>')`, `'organic:<seed>'`, `'ragged:<seed>'`), independent of batch and op seeds;
2. the **op** `seed` re-rolls only that op: `ctx.rng` / `ctx.rngFor(label)` come from `rng:<batchSeed>:<scope>:<opSeed>[:label]` (`scope` = `@<as>` or `#<index>:<op>`);
3. the **batch** `seed` (default 1) re-rolls everything unseeded.

Ids NEVER depend on seeds: they come from `ids:<scope>[/<part path>]` (deterministic, per op and part), so re-rolling a seed re-shapes a feature in place. Derive extra streams per item (`ctx.rngFor(`att:${k}`)`) so that adding an avoid item or raising `count` does not change earlier items.
Noise functions must be pure functions of (seed, x, y). No `Math.random`, no `Date.now()`.

## 9. File ownership (new files only; a file not listed here is frozen)

**S** `lib/geom/{path,building,layout}.js`, `lib/ops/build/{gaps,wall,building,settlement,gapGuard}.js`, `lib/ops/defs/{structures,settlement}.js`, `lib/ops/codes.structures.js`, `lib/ops/README.structures.md`, `tests/ops/structures/**`, `tests/geom.{path,building,layout}.test.js`.
**W** `lib/geom/curve.js`, `lib/ops/build/{lake,river}.js` (+ route code under your own folder), `lib/ops/defs/{water,road}.js`, `lib/ops/codes.water.js`, `lib/ops/README.water.md`, `lib/validation/checks/road.js` (a stub, already wired into `checks/index.js`), `tests/ops/water/**`, `tests/geom.curve.test.js`.
   W is the only developer who touches the validation catalogue in R2: the row in `lib/validation/codes.js` `CHECKS`, the row in `lib/validation/README.md`, and the fixture in `tests/validation/checks.test.js` `CASES` (the sync tests demand all three). G sends any wish for a validation check to the lead.
**G** `lib/geom/{noise,tube,halfplane,silhouette,rings}.js`, `lib/ops/shapes/*.js` (+ `shapes/index.js`), `lib/ops/placement/**`, `lib/ops/defs/{scatter,paint,camp}.js`, `lib/ops/codes.shapes.js`, `lib/ops/README.{shapes,scatter,paint,camps}.md`, `tests/ops/{shapes,scatter,paint,camps}/**`, `tests/geom.<name>.test.js`.
Shared and READ-ONLY for all three: `geom/{poly,clip,region,raster,visibility}.js`, `ops/emit.js`, `query/free.js`, `validation/**` (except W's rows), `compile/**`, `preview/**`. If a shared helper must change (an `APPEND` to `geom/clip.js` or `geom/poly.js` is the usual wish), ask the lead; two developers appending to one file is the conflict this plumbing exists to prevent.
The acceptance golden batch (`tests/acceptance/ashen.*`) is written after the audit, not by you.

## 10. What is frozen

Do not edit: `ops/{engine,context,registry,feature,selectors,refs,roles,shapeSpec,shapeRegistry,codes,opGuards,parent,emit,batch,params,prune,order,guards,integrity,transform,clone,util,index,library}.js`,
`ops/defs/{index,primitives,edit,array,feature}.js`, `doc/{shapes,ids,diff,serialize}.js`, `compile/**`, `kernel/**`, `lib/query/**`, `lib/preview/**`, `lib/validation/**` (except W as above), `lib/ops/README.md`, `README.features.md`, `CONTRACTS.md`.
The frozen contracts: shapes of `ops[i]` records and the apply diff; the `ctx` API above; `registerShapeType`, `registerOpsCodes`, `registerOpGuard`; the tag grammar (`<as>~<part>`, `genParent`); `ROLE_WORDS`; the obstacle flag names; the code ranges; seeds precedence; id scopes (`ids:<scope>/<path>`).

## 11. Tests to copy

| test file | what it shows |
|---|---|
| `tests/ops/plumbing.test.js` | an area-style setup in one file: `registerShapeType`, `defineOps` with `roles`/`orderKinds`, `registerOpsCodes`, `registerOpGuard`, parts with stable ids, `ctx.previous`, `details`/`summary` |
| `tests/ops/visibility.test.js` | the replay == fresh template |
| `tests/ops/featureTree.test.js` | a composite with nested parts (`test.settle`): replace 2 -> 3 -> 1 -> 0 -> 2 houses, move/rotate/delete/duplicate on the parent, orphans, prune, adopt/detach, undo |
| `tests/ops/roundRepair.test.js` | a real thin outline that rounding used to lose, and how OPS-181 shows it |
| `tests/obstacleFlags.test.js` | flags through ops, compile, validate, preview, query, publish |
| `tests/ops/helpers.js` | `engine(ops, { model, seed, header, rev })` (pure, fast), `setup()` (real CLI), `failure`, `staticCheck`, `makeCtx` |

The pins that used to break whenever an op or a code was added are relaxed: `registry.test.js` (op names: the round-1 prefix and uniqueness; README tests read every `README*.md`; exactly three JSON example batches only in `README.md`), `codes.test.js` (every code of every area has a summary + hint),
`apply.command.test.js` (OPS code count `>=` 40). Your area's own tests pin your own numbers.

Every composite should satisfy these properties in its tests: validate (full) finds no `reach.*` / `obst.sealed_gap` / `geom.*` on the fixture maps; applying the batch twice changes nothing the second time (byte-identical, `OPS-112`);
a seed change moves geometry, never ids; changing a piece count never produces OPS-020 or orphans; unknown fields of the shapes survive `shape.move/rotate/set` on the feature; all emitted rings are simple, clockwise, integer, <= 250 vertices.

## 12. Things that behave differently from before this round (all deliberate)

- A persisted `@tag`/selector `tag:` that names a feature a LATER op of the batch re-creates is no longer found on a re-apply (it used to be found there and not on the first apply).
- `roundAndRepair` keeps the better of two repairs (a third attempt) and OPS-181 reports outlines that still lost area; it never drops geometry silently.
- A creating op's summary line now ends with the `summary` its `run` returned (the first creating ops that return one are yours).
- A reference with a role word as its last dot-part (`@ashen.gates`) is a role reference; a zone or point whose name really ends in a role word still resolves by its full name.
- `outlineRegions` skips the points of a reference that also holds areas.
- `CODE_HINTS` is a plain object that areas extend through `registerOpsCodes` (it used to be frozen); the OPS-006 hint lists the registered shape types.
- Creating ops list `order` and `parent` in `listOps`/`--describe` (as `order` already was for the round-1 ops).

## 13. Things that behave differently after the pilot-2 hardening (H4, all deliberate; details in `.claude/design/map-agent-tools/R2_H4_REPORT.md`)

- `"prune": true` prunes the orphans BEFORE the ops run (an op never sees a feature the same apply deletes); the apply that prunes is the one a fresh build gives.
- The gap guard reports through `ctx.warnLater`: a gap is kept only when it is still there on the final model of the batch.
- An op that replaces its feature with an identical one (same shapes, same content) does not repeat its INFO notices; warnings and errors are always said.
- Creating ops that cut shapes out of an area share `exclude` (`placement/exclude.js`, the grammar of `avoid`; `resolveAvoidItems` in `placement/avoid.js` is the one resolver of that grammar).
- `order: {above|below: "@composite"}` is cut down to the shapes of the array being ordered (a feature with shapes of several kinds is a legal target).
- Distance fields (`placement/masks.js`) are cached by their exact input; history snapshots are gzip-compressed (`doc/snapshots.js`).
