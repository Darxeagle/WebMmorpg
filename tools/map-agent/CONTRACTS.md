# map-agent: contracts for the R1 tracks

Single document for the preview (P), query (Q), validation (V) and ops (O) developers. Everything below is
implemented and tested in R0 (`tests/`, 300 tests). Code against these signatures; if you need a change in a shared
file, say so in your report instead of editing it silently. Our own messages are ASCII-only.

Decisions behind this: `.claude/design/map-agent-tools/DECISIONS.md` (wins over any stage-1 report).

## 0. Run it

```
cd tools/map-agent
node ../map-editor/node_modules/vitest/vitest.mjs run          # all tests (NEVER npx vitest: it would download)
node ../map-editor/node_modules/vitest/vitest.mjs run tests/compile.test.js   # one file
node bin/map-agent.mjs help                                    # or: npm run map -- help
node bin/map-agent.mjs init demo --territory rect:4000x4000 --root <tmpdir> --shared <tmpdir2>
```

Tests must use temp dirs (`tests/helpers/tmp.js`: `tempDir()`, `tempRoots()`; `tests/helpers/cli.js`: `makeCli(dirs, {extra})`
always passes explicit `--root/--shared` and an empty env). Nothing may write to the real `shared/maps` or `tools/map-agent/work`.

Default work root: `tools/map-agent/work` (gitignored by `tools/map-agent/.gitignore`). Default shared dir:
`<repo>/shared/maps`. Override: flags `--root <dir>` / `--shared <dir>`, env `MAP_AGENT_ROOT` / `MAP_AGENT_SHARED`
(precedence flag > env > default; relative paths resolve against the cwd).

## 1. Layout and ownership

```
bin/map-agent.mjs            CLI entry (3 lines: runCli -> stdout JSON -> exit code)
lib/bridge/editorBridge.js   THE ONLY file importing tools/map-editor/src (contract test: tests/bridge.contract.test.js)
lib/kernel/                  rng.js hash.js errors.js diagnostics.js fsStore.js     (shared, R0-owned)
lib/doc/                     paths.js serialize.js ids.js shapes.js MapDocument.js  (shared, R0-owned)
lib/territory/               specs.js Territory.js coverage.js
lib/geom/                    poly.js clip.js     (the ops track EXTENDS these two; keep functions pure)
lib/compile/                 bakeByColor.js compileWorking.js publish.js
lib/cli/                     schema.js params.js args.js context.js envelope.js help.js run.js batch.js
lib/commands/                _registry.js + one file per command (init info territory compile publish undo redo history list)
tests/                       helpers/ + one test file per module + tests/acceptance/
```

Your track adds: `lib/<track>/...` (your implementation), ONE command file `lib/commands/<name>.js`
(`apply` / `preview` / `query` / `validate`), its tests, and its diagnostic codes in `lib/<track>/codes.js`.
You do not edit any file listed as shared above, except extending `lib/geom/poly.js` / `lib/geom/clip.js` (append only).

## 2. Command registry

`lib/commands/<name>.js` is auto-discovered with `readdirSync` (files starting with `_` are skipped); there is no index
to edit. `export default`:

```js
import { MAP_PARAM } from '../cli/params.js';
export default {
  name: 'validate',                 // MUST equal the file name without .js
  summary: 'one line for help',
  params: { map: MAP_PARAM, strict: { type: 'boolean', description: '...' } },   // { name: Schema }, see 2.2
  mutates: false,                   // boolean, or (args) => boolean. true = runner holds the work-dir lock
  // createsMap: true,              // only init
  async run(ctx, args) {            // args = validated copy with defaults applied
    return { result: {...}, diagnostics: [...], artifacts: [...] /*, ok */ };
  },
};
```

Return shape `CommandReturn`: `{ result?, diagnostics?: Diagnostic[], artifacts?: Artifact[], ok? }`. `ok` defaults to "no
error-level diagnostic". Throw `AgentError(code, message, {where, hint, diagnostics})` for failures; any other exception
becomes `CLI-006` (stack on stderr only). `Artifact = { kind, path (absolute), bytes?, sha256?, description? }`.

Rules enforced by `loadRegistry`/`assertCommand`: name = file name, non-empty summary, `params` object (use `{}`), `run`
function, `mutates` boolean|function, param names `root`/`shared`/`help` reserved (global flags).

Every command that works on a map declares `map: MAP_PARAM` (required, positional 0). The runner validates it as a map id
(`DOC-002`) and fills `ctx.map`. `list` is the only R0 command without it.

How to add a command: create `lib/commands/<name>.js` as above, register your codes (section 4.3), add
`tests/<name>.test.js` using `makeCli(dirs)`; nothing else. `help` is built into the runner (not a command file).

### 2.1 ctx (`lib/cli/context.js`)

| field | meaning |
|---|---|
| `ctx.map` | map id or `null` (no `map` param) |
| `ctx.root`, `ctx.shared` | absolute work root / shared maps dir |
| `ctx.dir`, `ctx.paths` | `<root>/<map>` and `WorkPaths` (`map territory meta journal history out preview backups lock lastResult server client`), or null |
| `ctx.sharedPaths` | `SharedPaths` (`dir map server client territory render`) of `<shared>/<map>/` |
| `ctx.cwd`, `ctx.env` | process cwd / env (injectable) |
| `ctx.now()` | `Date` (injectable clock; use it, never `new Date()`, for anything persisted) |
| `ctx.log(msg)` | one line to stderr; never write to stdout |
| `ctx.registry`, `ctx.has(name)` | registry; feature detection for optional commands |
| `ctx.invoke(name, args)` | runs another command through the SAME pipeline (arg validation, lock re-entrancy), returns its full `Envelope`; never throws; shares the loaded doc/territory with the caller |
| `ctx.doc` | `MapDocument`, lazily loaded; throws `DOC-001` if the map has no working copy |
| `ctx.territory` | `Territory`, lazily loaded; throws `TERR-005` / `TERR-004` |
| `ctx.adopt({doc?, territory?})` | register a freshly created/changed doc or territory (init, territory set) |
| `ctx.currentRev()` | revision now (loaded doc, else meta.json), `null` without a working copy |

Mutating commands run inside `withLock(<work>/.lock)` (only when the work dir exists, or `createsMap`). Inside, call
`doc.commit()` freely: locks are re-entrant within one async call chain.

### 2.2 Param schema language (`lib/cli/schema.js`) - one language for command params, batch ops, MCP

Node: `{ type: 'string'|'integer'|'number'|'boolean'|'array'|'object'|'any', required?, default?, enum?, min?, max?,
minLength?, maxLength?, pattern?, minItems?, maxItems?, items?, properties?, additionalProperties?, description?,
positional? }`. `positional: n` is a CLI hint (n-th bare argument). Objects with `properties` reject unknown properties
unless `additionalProperties: true`.

```js
validateValue(schema, value, path = '')  -> { ok, value /* copy with defaults */, errors: [{path, message}] }
validateParams(params, args)             -> same, for a command's { name: Schema } map
formatError({path,message})              -> 'ops[3].points[2].x: expected integer, got "abc"'   ('' path shows as 'args')
coerceCliValue(schema, raw)              -> numeric/boolean strings converted when unambiguous (CLI only)
toJsonSchema(params)                     -> JSON Schema for the later MCP inputSchema
describeParams(params)                   -> flat list for help
childPath(parent, key|index)
```

CLI mapping (`lib/cli/args.js`, `util.parseArgs`): `map-agent [--root d] [--shared d] <command> [positionals] [--flags]`.
A param `allowExisting` is `--allow-existing`; array params repeat the flag; object-typed params cannot be given on the
CLI (use a batch file or the library). A value starting with `-` needs `--flag=value`.

## 3. Result envelope and exit codes

Every command (CLI, in-process, later MCP) yields exactly this, printed as one 2-space JSON object on stdout:

```js
{ ok, command, map, rev, result, diagnostics: Diagnostic[], artifacts: Artifact[] }
```

`rev` = map revision after the command (`null` when there is no working copy); `result` = `null` on failure. Exit code 0
when `ok`, else 1. Stdout is ASCII-only (non-ASCII becomes `\uXXXX`); files keep real Unicode. If the printed text would
exceed 20000 characters the full envelope goes to `work/<id>/out/last-result.json` (`<root>/last-result.json` without a
map) and the printed one carries `result: { truncated: true, chars, path, resultKeys, diagnosticCounts }`, the first 20
diagnostics (errors first), a `CLI-101` info and a `full-result` artifact. In-process: `runCli(argv, {env, cwd, now,
registry, log, maxInline}) -> { exitCode, envelope, text }`; `executeCommand(runtime, name, args, state?)` runs by name.

## 4. Diagnostics

```js
Diagnostic = { level: 'error'|'warn'|'info', code: 'AREA-NNN', message, where: { kind, id?, name?, index?, x?, y? }, hint? }
```

`where.kind`: `map | territory | file | param | op | batch | internal` or a shape kind (`rect polygon grid zone point
colorZone road bakedObstacle`). Put `x`,`y` (world coordinates) on anything the preview could mark.

### 4.1 API (`lib/kernel/diagnostics.js`)

`diag(code, message, {level?, where?, hint?})` (throws for an unregistered code; level defaults to the catalogue level),
`errorToDiagnostic(err)`, `hasErrors(list)`, `countByLevel(list)`, `codeCatalogue()`, `asciiSafe(text)`.

### 4.2 Codes registered in R0 (`map-agent help codes` prints them)

| code | level | meaning |
|---|---|---|
| DOC-001 | error | the map has no working copy (run init) |
| DOC-002 | error | invalid map id |
| DOC-003 | error | a working copy with this id already exists |
| DOC-004 | error | map.json / meta.json unreadable or corrupt |
| DOC-005 | error | could not acquire the work-dir lock |
| DOC-006 / DOC-007 | error | nothing to undo / redo |
| DOC-008 | error | a history snapshot needed for undo/redo is missing |
| DOC-101 | warn | map.json differs from the last journaled state (external edit / interrupted write) |
| DOC-102 | warn | a published map with this id already exists in the shared dir (init) |
| TERR-001 | error | invalid territory spec syntax |
| TERR-002 | error | polygon file unreadable / not a list of points |
| TERR-003 | error | invalid territory polygon (too few vertices, non-finite, zero area, self-intersecting) |
| TERR-004 | error | territory.json corrupt (version, polygons, fingerprint mismatch) |
| TERR-005 | error | the map has no territory.json |
| TERR-006 | error | territory size out of range |
| TERR-101 | warn | shapes lie (partly) outside the territory |
| CMP-001 | error | empty territory (would bake an empty navmesh) |
| CMP-002 | error | walkable area empty after baking |
| CMP-101 | info | map.json updated by compile (baked obstacles refreshed) |
| PUB-001 | error | compile failed during publish |
| PUB-002 | error | validation reported errors (use --force) |
| PUB-003 | error | existing target map file not written by our previous publish |
| PUB-004 | error | live map needs --allow-live |
| PUB-005 | error | name lock: published names removed/renamed (use --allow-rename) |
| PUB-101 | info | no validate command: gate skipped |
| PUB-102 | info | no preview command: no render written |
| PUB-103 | warn | preview failed / wrote nothing: no render |
| PUB-104 | info | existing files backed up |
| PUB-105 | warn | published despite validation errors (--force); the validator's errors are passed on as warnings |
| PUB-106 | warn | overwrote an existing map (--allow-existing) |
| PUB-107 | info | live-map reminder: run the C# location tests |
| PUB-108 | warn | names removed/renamed (--allow-rename) |
| PUB-109 | info | dry run, nothing written |
| PUB-110 | warn | published map file unreadable: name lock skipped |
| CLI-001 | error | unknown command |
| CLI-002 | error | invalid arguments / parameters (message is path-qualified) |
| CLI-003 / CLI-004 / CLI-005 | error | batch file unreadable / not JSON / schema violation |
| CLI-006 | error | internal error (a bug, not the input) |
| CLI-101 | info | result too large, written to a file |

### 4.3 Adding codes (your track)

Create `lib/<track>/codes.js` and import it from your code:

```js
import { registerCodes } from '../kernel/diagnostics.js';
registerCodes({ 'VAL-001': { level: 'error', summary: 'Spawn point missing.' }, ... });
```

Prefixes: `VAL-` validation, `OPS-` ops, `QRY-` query, `PRV-` preview. Format `AREA-NNN`; 001-099 errors,
101-199 warn/info (convention). Re-registering an identical definition is fine; a conflicting one throws. Never reuse or
renumber a published code; document it in your section of this file's catalogue by listing it in your report.

## 5. MapDocument (`lib/doc/MapDocument.js`)

The working copy of one map (`work/<id>/`). Only this module serialises map.json / meta.json / journal / history.

```js
MapDocument.exists(dir) -> bool
MapDocument.create(dir, { model, extras?, label?='init', now?, historyLimit?=200 }) -> MapDocument   // DOC-003 if present
MapDocument.load(dir, { now?, historyLimit? }) -> MapDocument                                       // DOC-001 / DOC-004

doc.model            live MapModel - mutate it, then commit()   (commit may rewrite its fields in place: re-read, do not cache arrays)
doc.extras           top-level keys MapModel would drop; preserved verbatim
doc.id doc.dir doc.paths doc.meta
doc.rev              integer, +1 for every write of map.json (commit that changed something, undo, redo)
doc.hash             sha256 of the serialised map text (content identity: undo returns to an OLD hash with a NEW rev)
doc.text             serialised text of the last loaded/committed state;  doc.serialize() = text the live model would have
doc.canUndo doc.canRedo doc.externalEdit
doc.commit(label, {kind?='commit', force?}) -> { changed, rev, hash, canonicalized }
doc.undo(steps=1) / doc.redo(steps=1) -> { rev, hash, label /*state now current*/, left }          // DOC-006 / DOC-007 / DOC-008
doc.journalEvent(kind, label, data?)     journal line for a non-state event (does not bump rev)
doc.setMeta(patch)                       shallow-merge into meta.json (null deletes); reserved keys throw
doc.readJournal() -> JournalEntry[]      doc.history({limit?}) -> { total, entries, rev, cursor, timeline, canUndo, canRedo }
doc.locked(fn)                           run fn under the work-dir lock (re-entrant)
```

Semantics:
- `commit` canonicalises first (serialise -> parse -> serialise until a fixed point; e.g. float road vertices get
  rounded), writes `history/<sha256>.json` (content-addressed, once), `map.json`, a journal line and `meta.json`, in that
  order, all atomically. A commit whose canonical text equals the current state writes nothing (`changed: false`), so
  idempotent operations never grow history.
- Linear timeline in `meta.timeline` (`[{hash,label,rev}]`) with `meta.cursor`; a new commit drops the redo branch; at most
  200 DISTINCT states are kept (`HISTORY_LIMIT`), older snapshot files are deleted. Revisiting an identical state costs no
  new file.
- `externalEdit`: map.json on disk differs from the journaled head (hand edit / crash). `info` warns `DOC-101`; undo
  discards the edit, a commit adopts it.
- Commands do NOT need to lock around commit; library callers doing read-modify-commit across processes use `doc.locked`.
- `meta.json` keys: `version mapId createdAt rev seq timeline cursor` (reserved) plus `published`, `compiled` (see 8, 9).
- `journal.jsonl` line: `{seq, rev, ts, kind, label, hash, parent?, ...}`; kinds `init commit undo redo territory compile publish`.

### 5.1 Serialisation (`lib/doc/serialize.js`)

`parseMapText(text, {source?}) -> { model, extras }`, `serializeMap(model, extras) -> string`, `canonicalize(model, extras)`,
`MODEL_KEYS`. Byte-compatible with the editor: `JSON.stringify({...model.toJSON(), ...extras}, null, 2)`, no trailing
newline (an extras key that collides with a model key is ignored). Verified against the real map json
(tests skip it if absent). MapModel quirks handled here: top-level unknown keys -> `extras`; polygon-VERTEX extras (on
`obstaclePolygons/zones/colorZones` points) restored by index; always parse a fresh text (MapModel aliases its input
arrays). Per-shape unknown fields (`road`, `tag`...) survive MapModel on their own. A ground colour zone / road is a polygon and a colour: a stale `material` key
(ground materials are gone) is DROPPED by `MapModel.fromJSON` when a source is read, so republishing an old source migrates it, and `compileClientMap` writes
`<id>.client.json` `ground[i]` = `{points, color, feather?, edge?, height?, order?}`, in that key order (`feather` and `edge` each only when the source zone has it as a finite number in range: `feather` 0..255 px, `edge` 0..1.2; the optional watercolour-edge tuning, absent = the client picks defaults from the colour; `height` (cm, -2000..2000) and `order` (integer -1000..1000) are the zone's relief and paint-order tie-breaker, written ONLY WHEN NON-ZERO so a map without relief compiles byte-identically; a road is one zone and carries its own; the loader drops a value out of range). The compile keeps the authored list order; the paint order (`height` ascending, then `order` ascending, then the list position, `groundPaintOrder` in `MapModel.js`) is applied by the client, the preview and the editor canvas. The ops take the order as the param `zoneOrder` (the op param `order` is the painter-list slot); `shape.set` and `extra` use the data names `height` / `order`, and `height` is not protected geometry on a colour zone or road.  The public ground palette (`shared/maps/ground_palette.json`, version 1, read by
`lib/ground/palette.js`, listed by `query palette`; an entry is `{ id, label, color, note, feather, edge, height?, shade }` (`height`: the recommended relief in cm, optional) and the file has a top-level `note`) is documentation for designers: nothing validates a zone colour against it and the client never reads it.
`decor` (the array of billboard props, `{ id, type, x, y, color?, scale?, flip?, name?, groupId?, passable?, shootThrough? }`; `MapModel.decor`, written only when it is not empty, so `MODEL_KEYS` is built from a model that has one)
is a first-class kind (`KIND_TO_ARRAY.decor`, `iterShapes` kind `decor` with a `point`; with the registry also `footprint` and `effective`). `type` is an id of the public decor registry
(`shared/maps/decor_registry.json`, version 1, read by `lib/decor/registry.js` on top of the editor's pure reader `map-editor/src/model/decorRegistry.js`; `MAP_AGENT_DECOR`, `--shared`). The
registry is an explicit parameter of every compile (`buildOutputs(model, polygons, decorRegistry)`; the registry key is part of the bake key): a map with decor and no registry, or with an unknown type,
fails with CMP-003, never with an empty navmesh. `compileClientMap` writes `decor: [{ type, x, y, color?, scale?, flip? }]` (absent for a map without decor) and, after it, `forests: [{ points, color }]` (absent for a map without a visible forest): the union of the visible obstacle polygons labelled `Forest`, overlapping ones merged, holes filled, each piece in the colour of its largest member, no tree positions (the client lays the trees out). A forest is in neither `obstacles` nor `bakedObstacles`; the server file treats it as any obstacle. After `forests` comes `bushes: [{ points, color }]` (absent for a map without a visible thicket), built by the SAME function from the obstacle polygons labelled `Bushes` (one union per vegetation kind, so a Forest and a Bushes that overlap stay in their own keys); a Bushes polygon is in neither `obstacles` nor `bakedObstacles` either, and it blocks nothing when it carries `passable: true` and `shootThrough: true` (the flags `bushes.add` stores): the ordinary flag rule leaves it out of the navmesh and the sight layer, so the server file equals the one without it. Maps without Bushes compile byte for byte as before. `navMesh` stays
`{polygons: []}` (compile recomputes it; the real map keeps it empty).

Never write `groupId` or `cellIndex`; preserve every unknown field (mutate in place or spread, never rebuild a shape from a
whitelist); coordinates are whole numbers (MapModel rounds on add*/load: hand unrounded numbers to `add*`, do your own
rounding only once).

## 6. Territory (`lib/territory/Territory.js`)

Explicit playable shape of a map; fed to compile as `cellPolygons = territory.polygons`.

```js
Territory.fromSpec(spec, {cwd?}) -> Territory     // rect:WxH | rect:WxH@cx,cy | blob:WxH:seed=N[@cx,cy] | polygon:<file>
Territory.fromPolygon(points, {spec?='polygon:inline'}) / Territory.fromPolygons(polys, {kind?, spec?})
Territory.fromJSON(obj) / Territory.load(file)    // TERR-004 / TERR-005; verifies version + fingerprint
t.save(file)  t.serialize()  t.toJSON() = { version:1, kind, spec, polygons, fingerprint }
t.kind t.spec t.polygons t.fingerprint (16 hex)   t.bounds {minX,minY,maxX,maxY}  t.area  t.center  t.describe()
t.contains(pt)  t.distanceToBoundary(pt) (>= 0, inside or outside)  t.clipPolygon(poly) -> ExPolygon[]  t.edges()
shapesOutside(territory, model) -> { checked, outside: [{kind,id,name,inside}], partial: [...] }   // lib/territory/coverage.js
parseTerritorySpec(spec) -> ParsedSpec                                                        // lib/territory/specs.js
```

Invariants (checked in the constructor, `TERR-003` otherwise): >= 1 polygon; each >= 3 distinct vertices, integer
coordinates (input is rounded; consecutive duplicates and a repeated closing vertex are dropped), non-zero area, no
self-intersection, wound clockwise (`signedArea > 0`). `rect` is exact (`x1 - x0 === W`). `blob` = deterministic organic
star-shaped polygon, 24-48 vertices, bounding box exactly WxH centred on (cx,cy), minimum 100x100. Fingerprint depends only
on the geometry. `polygon:<file>` accepts `[{x,y}]`, `[[x,y]]`, `{points}` or `{polygons:[...]}`.

## 7. Shape view (`lib/doc/shapes.js`) - the ONE enumeration of map content

```js
iterShapes(model) -> Generator<Shape>      // painter order: ground colorZones/roads, raw obstacles (rects, polygons, grids),
                                           // baked obstacles, zones, points; array order inside a layer
Shape = { kind, id, name /* '' if none */, layer, orderIndex /* index in its own array */, raw, polygon?, holes?, wallPolygons?, point?, color? }
  kind  : 'colorZone'|'road'|'rect'|'polygon'|'grid'|'bakedObstacle'|'zone'|'point'   (= MapModel.kindOf)
  layer : 'ground'|'obstacle'|'baked'|'zone'|'point'   (LAYERS)
  polygon: colorZone/road/polygon/zone/bakedObstacle points; rect corners (rectToPolygon); grid footprint
  wallPolygons: grids only (one quad per wall cell); holes: bakedObstacle only; point: {x,y} for kind 'point'
iterObstacles(model) -> Generator<{ kind: 'rect'|'polygon'|'grid', id, name, polygon, color, orderIndex, raw, cell? }>
                                           // EXACTLY collectObstaclePolygons' order and normalisation (>=3 vertices, clockwise),
                                           // with source shape + normalised colour; grid entries carry cell {row,col}
obstacleColor(raw) -> trimmed lower-case colour or DEFAULT_OBSTACLE_COLOR '#5a463a'
shapeBounds(shape) -> Bounds             LAYERS            DEFAULT_OBSTACLE_COLOR
```

`tests/shapes.test.js` pins `iterObstacles` == core `collectObstaclePolygons`; do not add another hand-written
"for each rect/polygon/grid" loop anywhere.

## 8. Compile adapter (`lib/compile/`)

```js
buildOutputs(model, polygons) -> { baked, server, client, serverText, clientText, stats }   // PURE: no commit, no writes
compileWorking({ doc, territory, now?, write?=true }) -> { serverText, clientText, serverPath, clientPath, mapUpdated, rev, hash, stats, diagnostics }
bakeByColor(model) -> BakedObstacle[]    // { id, name:'', points, holes, color }
territoryUsable(t)
```

- Validation/preview/query that need the navmesh or baked obstacles: call `buildOutputs(doc.model, territory.polygons)`
  (read-only). Do NOT call `compileWorking` from a read-only command: it commits baked obstacles into map.json.
- `compileWorking` = headless Save All: `CMP-001` for an empty territory (hard error, never an empty navmesh), `CMP-002`
  when the walkable area is empty; never refuses for content/validation problems. Stores the per-colour baked obstacles in
  map.json as a journaled commit (label `compile: bake obstacles by colour`), writes `out/<id>.server.geojson` and
  `out/<id>.client.json` (`JSON.stringify`, no indent), records `meta.compiled = {rev, hash, fingerprint, at, ...}` and a
  `compile` journal line. Compiling twice gives byte-identical files and the second compile commits nothing.
- `bakeByColor`: one core `unionPolygons` per colour group (colour = rect/polygon/grid `color`, trimmed + lower-cased,
  default `#5a463a`); order: default colour first, then other colours sorted; ids are content-addressed UUIDs. For a
  single-colour map it equals core `bakeObstacles` apart from ids. It leaves out the invisible obstacles and the vegetation (an obstacle polygon with
  `kind: "Forest"` or `kind: "Bushes"`, `isVegetation` of the editor core): a forest or a thicket is drawn by the client file's `forests` / `bushes` key, not as a wall, yet still blocks unless its flags say otherwise (the server outputs read the raw obstacles).
- `stats` = `{navMeshPadding, walkable:{polygons,holes,bounds}, obstacleUnion:{polygons}, bakedObstacles, bakedColors, obstacles, ground, decor, forests, bushes, zones, points, center}` (`forests`, `bushes` = merged pieces in the client file, one count per vegetation key).
- "Compile is stale" = `meta.compiled.hash !== doc.hash` or `meta.compiled.fingerprint !== territory.fingerprint`, or, for a map with decor,
  `meta.compiled.decorRegistryKey` (the `registryKey` of the decor registry the bake read: ids, flags, footprints; absent for a map without decor)
  differing from the key of the registry now (`info` reports `compiled.fresh`).

### The client file (`<id>.client.json`, written by `buildOutputs` / `compileClientMap`)

Top-level keys, in this order: `mapId`, `name`, `center`, `look` (only when the map states one: the map-level source key `look`, set by the op `look.set`, a `MapModel` field written to `map.json` only
when non-empty; the client ignores it and a map without it is parchment), `obstacles`, `bakedObstacles`, `ground`, then `decor`, `forests`, `bushes` (each only when it is not empty).

An `obstacles` entry has the keys `points`, `kind`, `npc`, `color`, `height`, `depth`, `group`, in that order, each only when present. The source fields `heightCm` (integer 1..5000, not on a Hole) and
`depthCm` (integer -2000..2000, a Hole only) become `height` and `depth` in ONE helper (`visualKeys`); an op writes a `heightCm` only when the author gives one (the client default of the kind applies:
Building 500, Wall 350, Fence 120, Rock 400, Cliff 600; `lib/kernel/look.js` pins them to the client by a test). `depth` is the floor LEVEL of a Hole in cm measured UP from the ground (0 ground level,
positive = a raised floor, negative = a pit); a Hole has `kind: "Hole"`, `points`, optional `color`, `depth` and no `height`. `group` is a small integer standing for the obstacle's feature group.
`bakedObstacles` (unions by colour; `bakeByColor` skips `Hole` and vegetation) and `decor` are carried as before; the parchment look draws neither of them. Grid wall cells come out as plain outlines.

**Drawn versus collision, with no extra flag.** BOTH is the absence of a flag (server file and client file). COLLISION only is `invisible: true` (kept in the server file, left out of the client file).
DRAWN only is `passable: true` + `shootThrough: true` (the op parameter `drawnOnly: true` stores both): it is left out of the navmesh and the sight layer by the existing compile rule, so the server
file is byte-equal to the one without the obstacle, and the client file draws it. A `Hole` is an obstacle polygon of kind `Hole` that is always drawn only (`hole.add` stores both flags).

## 9. Publish and its hook points (`lib/compile/publish.js`, command `publish`)

`publish <map> [--force] [--allow-existing] [--allow-live] [--allow-rename] [--dry-run] [--skip-bake] [--godot <path>] [--timeout-sec N]`. Order: compile again (never
copies stale outputs; `PUB-001` on failure) -> validation gate -> guards (all evaluated, all reported) -> (dry run stops) -> bake (every map: no `look` is parchment,
see README "Publishing"; `PUB-006` on failure, before anything is written) -> render ->
backups -> atomic writes (`<id>.territory.json`, `<id>.json`, `<id>.client.json`, `<id>.server.geojson`, `<id>.render.png`, then `<id>.bake/`: tiles, manifest last)
-> `meta.published = { sha256, rev, at, dir, files, bake? }` + journal line.

Guards: (b) existing `<shared>/<id>/<id>.json` must hash to `meta.published.sha256` unless `--allow-existing` (PUB-003);
(c) `hearthfield` needs `--allow-live` and the reminder `dotnet test tests/WebRpg.Tests.csproj --filter "Category=Location"`
(PUB-004/107); (d) name lock: every `zone "<name>"` / `point "<name>"` in the currently published `<id>.json` must still exist
in the new map (PUB-005, hint: update the Google Sheet rows / tests, then `--allow-rename`); (e) every overwritten file is
copied to `work/<id>/backups/<timestamp>/` first (PUB-104).

### 9.1 What publish expects from YOUR commands (feature detection with `ctx.has(name)`)

**`validate`** (V track): publish calls `await ctx.invoke('validate', { map: '<id>' })`, so `validate` must run with ONLY
`map` given (every other param optional with defaults). It reads the already compiled/committed work copy. Publish uses
`envelope.ok` and `envelope.diagnostics`: any `error`-level diagnostic (or `ok: false`) refuses the publish with `PUB-002`
unless `--force` (then the errors are passed on as warnings plus `PUB-105`). Warnings/info are passed through (first 100).
`validate` must be read-only (`mutates: false`).

**`preview`** (P track): publish calls `await ctx.invoke('preview', { map: '<id>', out: '<absolute path>' })` with
`out = work/<id>/preview/publish.render.png`. So `preview` must declare a string param `out` (absolute file path; write the
PNG exactly there, creating directories through `kernel/fsStore.js`) and render with its defaults when only `map` and
`out` are given. Success = `envelope.ok === true` AND the file exists afterwards; otherwise `PUB-103` (warning) and the map
is published without a render. Publish itself copies the PNG to `<shared>/<id>/<id>.render.png` (atomic, with backup).

Both stubs are exercised in `tests/publish.test.js` (`validateStub`, `previewStub`) - copy them for your own tests via
`makeCli(dirs, { extra: [stubCommand] })`.

## 10. ids and randomness

`lib/doc/ids.js`:
```js
withSeededIds(seed, fn, { taken? }) -> fn()'s result   // shadows crypto.randomUUID with a seeded UUID-v4 factory for ONE
                                                       // SYNCHRONOUS call; restored in finally (also on throw, nested ok);
                                                       // throws TypeError for an async fn; never yields an id in `taken`
collectIds(model) -> Set<string>   makeIdFactory(seed, taken)   uuidFromString(str)   // content-addressed id
```
Use `withSeededIds(`${batchSeed}:${opIndex}`, () => model.addRect(...), { taken: collectIds(model) })` per operation
(MapModel.add* and core bakeObstacles call `crypto.randomUUID()` directly).

`lib/kernel/rng.js`: `mulberry32(seed) -> () => [0,1)`, `seedFromString(str) -> uint32`, `createRng(seedOrString) ->
{ next, int(min,max), range(min,max), chance(p), pick(arr), shuffle(arr) }`. The sequence of draws is part of the contract
for anything seeded (blobs, scatter): change it and every map using that seed changes.

## 11. Geometry (`lib/geom/`)

Reuse the editor geometry via the bridge (`signedArea` > 0 = CLOCKWISE on screen, `polygonBounds`, `pointInPolygon`,
`pointInPolygonWithHoles`, `ensureClockwise`, `rectToPolygon`, `gridWallPolygons`, `segmentsIntersect`, ...). Do not
re-implement those.

`poly.js` (pure): `rectPoints(w,h,cx?,cy?)`, `area(pts)`, `exPolygonArea(ex)`, `totalArea(exs)`, `centroid(pts)`,
`boundsOfAll(polys)`, `distanceToBoundary(p, pts)`, `polygonProblems(pts) -> string[]` (`too-few-vertices non-finite
duplicate-vertex self-intersection zero-area`), `isSimplePolygon(pts)`, `blob({width,height,seed,cx?,cy?})`, `BLOB_MIN_SIZE`.
Types: `Point {x,y}`, `Bounds`, `ExPolygon {points, holes}`.

`clip.js` (Clipper, integer scale `SCALE = 100`, so results have 0.01 resolution and are NOT whole numbers: round with
bridge `roundPoints` before storing as authored shapes, self-union once if rounding could cause a crossing):
`union(polys)` (= core `unionPolygons`), `intersect(subjectPolys, clipPolys)`, `difference(subjectPolys, clipPolys)`,
`offsetPolygons(polys, delta, {join?='miter', miterLimit?, arcTolerance?=0.5})`, all returning `ExPolygon[]`; inputs are
lists of plain polygons, winding does not matter. Holes are NOT supported downstream (zones, colorZones, obstaclePolygons
are single rings; only bakedObstacles carry holes): split or refuse before emitting.

## 12. Batch files (`lib/cli/batch.js`)

```json
{ "version": 1, "map": "<id>", "label": "what this batch does", "ops": [ { "op": "...", "...": "..." } ] }
```
```js
validateBatch(batch, { opSchemas?, expectedMap? }) -> { ok, batch, errors: [{path,message}] }
loadBatchFile(file, { opSchemas?, expectedMap? })  -> { ok, batch, diagnostics }   // CLI-003 / CLI-004 / CLI-005
batchDiagnostics(errors) -> Diagnostic[]           // CLI-005, where { kind: 'batch', index? }
```
`opSchemas` = `{ opName: { param: Schema, ... } }` (the O track's op vocabulary, same schema language, `op` field implied):
unknown op names and every op's fields are validated with paths like `ops[3].points[2].x: expected integer, got "abc"`.
A BOM is ignored. The `apply` command (O track) owns the vocabulary, transactional semantics and `--dry-run`.

## 13. Writing files: `lib/kernel/fsStore.js` is the ONE writer

`writeFileAtomic(file, data)` (temp + rename, creates dirs, cleans up on failure), `copyFileAtomic(src, dest)`,
`appendLine(file, line)`, `ensureDir`, `removeFile`, readers `readTextIfExists / readBytesIfExists / hashFileIfExists /
listDir / fileExists`, locks `withLock(path, fn)` (async) / `withLockSync(path, fn)` (sync callback) - one lock file per work
dir (`work/<id>/.lock`, O_EXCL, stale after 60 s, re-entrant inside one async call chain via AsyncLocalStorage).
Never call `fs.writeFileSync / appendFileSync / mkdirSync` outside this module. Preview PNGs go through `writeFileAtomic`.

## 14. Editor bridge

`lib/bridge/editorBridge.js` re-exports (and `tests/bridge.contract.test.js` smoke-checks, one test per symbol) exactly the 20
symbols production code uses (the rest was removed by the H1 consolidation; re-add a symbol together with its first
production importer): `MapModel, KIND_TO_ARRAY, compileMap, compileClientMap, DEFAULT_BAKED_OBSTACLE_COLOR,
collectObstaclePolygons, unionPolygons, roundPoints, pointInPolygon, pointInPolygonWithHoles, distancePointToSegment,
rectToPolygon, gridDimensions, gridWallPolygons, signedArea, ensureClockwise, segmentsIntersect, polygonBounds, ClipperLib,
encodePng`, plus `FOREST_KIND, BUSHES_KIND, VEGETATION_KINDS, vegetationKind, isVegetation, isForest, isBushes, carriesKindFlags, compileVegetationKind` (editor core `model/vegetation.js`: THE table of the vegetation kinds, one row per exact `kind` label of an obstacle
polygon with its client file key, its word, the flags it carries and its near-miss spellings; `isVegetation` is imported by `bakeByColor`, `vegetationKind` / `VEGETATION_KINDS` by the validation checks, the query, the ops and the preview, `carriesKindFlags` by the flags note of `validate` and the barriers layer;
`compileVegetationKind` (`navmesh/compileVegetation.js`, the merged pieces of ONE kind: the ones the client file lists as `forests` or `bushes`) by the preview `forest` layer and the query `summary`; `FOREST_KIND` / `BUSHES_KIND` by the ops `forest.add` / `bushes.add`; `isForest` / `isBushes` are the per-kind views of the table that tests and one-off map migration scripts use). The drawBuffer helpers are no longer bridged (the preview has its own rasteriser).
Need another editor function? Add it to the bridge AND to the contract test in the same change. Never import
`tools/map-editor/src` anywhere else. Note `encodePng(w, h, rgb)` needs a Node `Buffer`, not a plain `Uint8Array`.
NOT bridged on purpose: browser UI, `src/locations/**` (Voronoi), `world-layout.json`, `triangulate.js`.

## 15. Conventions

- Deterministic: same input -> same bytes. No `Math.random`, no `Date.now()` in anything persisted or hashed (use `ctx.now()`
  for timestamps in meta/journal only); sort before emitting when iteration order is not guaranteed.
- ASCII in our messages and diagnostics (`asciiSafe` for user data); Unicode only inside files written with the Write tool.
- Never write `groupId`; preserve unknown fields on every object and unknown top-level keys (`doc.extras`); a road's
  `road` field must round-trip untouched; roads: any transform must move `road.path` too.
- Integer coordinates for authored geometry; `navMeshPadding` is the actor radius and defaults to 10 (the MapModel default
  of 24 is a trap; `init` sets it).
- Read-only commands declare `mutates: false` and never commit; mutating commands never write outside the work dir
  (only `publish` writes into the shared dir).
- Errors the agent can fix are `AgentError`/diagnostics with a `hint`; unexpected exceptions are bugs (CLI-006).
- JSDoc typedefs for contracts, ESM, no TypeScript, no dependencies, `util.parseArgs` for flags.
- Tests: vitest from `tools/map-agent`, temp dirs only, one test file per module, failing + passing fixture per rule/op.

## 16. R1 additions (integration notes; each track's own README is the authoritative API)

Per-track docs: `lib/preview/README.md`, `lib/validation/README.md` (validation + query), `lib/ops/README.md`.
Track reports: `.claude/design/map-agent-tools/R1_{P,QV,O}_REPORT.md`.

- **Commands now present:** `apply` (O), `preview` (P), `validate` and `query` (QV), next to the R0 ten. Code prefixes: `OPS-`
  (36 codes), `PRV-` (PRV-001..005, 101..115), `VAL-` / `QRY-` (see `help codes:VAL`). `help codes` now prints only the
  area counts; `help codes:<AREA>` lists one area in full (the whole catalogue no longer fits one envelope).
- **Override of section 5.1 / 15 ("never write groupId"):** the ops track owns agent-made features as MapModel groups:
  members carry `groupId`, the group carries `genTag` (= the op's `as`) and is named after it. `cellIndex` is still never
  written. Hand edits to other shapes never touch groups.
- **Frozen cross-track interfaces, as implemented:**
  - `validate <map> [--level cheap|full] [--strict] [--lint] [--config <dir>] [--min-corridor <n>]`, read-only; `apply`
    calls it with `level: 'cheap'` after every successful non-dry-run apply and appends its diagnostics as warnings (original
    severity in the message; `ok` describes the apply, not the map). `publish` calls it with only `map`.
  - `lib/validation/field.js` `travelField(model, territory, from?, {cell=25})` -> `TravelField` (`-1` not walkable,
    `Infinity` unreachable, else world units; 100 u/s); `preview` paints it (`PRV-103` when unavailable).
  - `preview <map> --out <abs path>` with only `map` and `out` renders defaults (the publish contract).
- **Library entry points:** `renderMapView(model, territory, opts)` (`lib/preview/renderMapView.js`), `validateMap(model,
  territory, {level, mapId, ...})` (`lib/validation/index.js`), the query functions (`lib/query/index.js`), `applyBatch`
  and `listOps()` (`lib/ops/`), geometry additions in `lib/geom/{poly,clip}.js` (`simplifyRing`, strokes, offsets, holes).
- **CLI gotcha:** a flag value starting with `-` must use the `=` form (`--crop=-500,-500,1000,1000`, `--x=-250`);
  `--x -250` is parsed as a flag and fails with CLI-002 (documented in each command's help).
- **Known overlaps (resolved by H1 except the last):** the validation Clipper layer now lives in `lib/geom` (see 17); one
  naming-contract source (`kernel/contract.js`); `lib/preview` ref resolution vs the query `findShapes` is still open;
  `query/summary.js fitSummary` vs `cli/summary.js capSummary` (two ways to keep a summary small) is a new open one.
- **Tests:** `cd tools/map-agent && node ../map-editor/node_modules/vitest/vitest.mjs run` = 76 files, 1313 tests (R0 300 +
  R1 + hardening). Wall-clock budgets in `tests/validation/realMap.test.js` are best-of-three (parallel runs are slower). R0 tests that pin the bare foundation build their CLI with `makeCli(dirs, { exclude: LATER_TRACK_COMMANDS })`
  (`tests/helpers/cli.js`); `tests/integration/publish.real.test.js` runs the real commands end to end.

## 17. Deltas after the audit consolidation (H1) and the pilot hardening (H2-A, H2-B)

Where this section and sections 1-16 disagree, THIS section wins. Authoritative detail: `.claude/design/map-agent-tools/R1_H1_REPORT.md`
(sections 5-6: every moved/renamed function), `R1_H2A_REPORT.md`, `R1_H2B_REPORT.md`.

- **Layout additions:** `kernel/{color,limits,suggest,aggregate}.js`; `geom/{region,raster,visibility}.js` (the validation Clipper/raster/visibility
  helpers moved here; `validation/region.js|raster.js|visibility.js` and `ops/diff.js` no longer exist, diff is `doc/diff.js`); `compile/stale.js`;
  `ops/{applyBatch,clone,integrity,order,prune,territoryPolicy}.js`, `ops/defs/array.js`; `cli/{summary,batchHints}.js`; `query/{tags,summary}.js`.
- **Geometry API (11):** one Clipper layer in `geom/clip.js` + `geom/region.js` (`booleanRegions(op, ...)`, `offsetRegions` - `offsetPolygons` is gone, `union` is
  winding independent); `geom/poly.js` gained `polygonProblems(pts, {touching})`, `firstCrossing`, `dedupeRing`, `ringsOf`, `toRegion(s)`, `boundsOfRegions`,
  `closestPointOnSegment`, `ellipsePolygon`; `blob()` is the fit-to-box wrapper of `blobPolygon` (the outline for a given seed changed).
- **Shape view (7):** `LAYERS` removed; added `countShapes`, `boundsOfShapes`, `shapesById`, `touchCountsAsCrossing`.
- **Territory (6):** `Territory.region`; `territory/coverage.js` exports `coverageOf`, `classifyCoverage`, `shapesOutside`.
- **Compile (8):** `buildOutputs` also returns `walkableEx`, `obstacleEx`; `buildOutputsCached`, `peekBuilt`, `clearBuildCache`, `buildStats` (the bake runs once
  per content); `compile/stale.js modelBakeStale(model, polygons)`; baked obstacles are grouped by canonical colour spelling. Publish: nothing-changed rule (no rewrite, no
  backup, `PUB-111`), result `unchanged`, `files[].written`.
- **Batch (12):** `loadBatchFile` -> `readBatchJson(file)`; `validateBatch(..., {extraHeader})`; header fields `seed`, `territory` (a string for all kinds OR a per-kind
  map, default: ground paint may overhang), `prune` (delete orphans of the same batch label); `batchDiagnostics(errors, {ops, opSchemas})` gives op-specific hints.
- **fsStore (13):** `hashFileIfExists` removed, `parseJsonText` added (BOM tolerant, the one JSON reader).
- **Naming contract:** everything about Spawn/Home/names is in `kernel/contract.js` (`nameLockKeys`, `findSpawn`, `isSpawnish`, `isHomePoint`, `namingProblems`
  - facts only, ops guards and validation checks both read them). `kernel/limits.js`: `VERTEX_LIMIT`, `OBSTACLE_LIMIT` (250/1500).
- **Command return (2, 3):** `CommandReturn.summary` (optional object, <= ~2 KB) is put first into `result.summary` by the runner and stays inline when a big
  result spills to `out/last-result.json` (capped at 2048 chars). `apply`, `publish`, `compile`, `info`, `history`, `validate`, `query`, `preview` return one.
  Preview's old `result.summary` (text lines) is now `result.text`.
- **Diagnostics (4):** `Diagnostic.count` / `Diagnostic.examples` (one diagnostic aggregates many findings; `where` = worst instance); `kernel/aggregate.js`
  `aggregateByCode(list)`, `rankDiagnostic(d, rank)`. New/changed codes: `OPS-020` (id integrity, apply fails and rolls back), `OPS-021` (ambiguous `@name`),
  `OPS-118` (orphans warn), `OPS-119` (pruned), `PUB-111` (publish unchanged), `VAL-156` `reach.thin_pocket` (warn), `QRY-105` (bbox looks like x,y,w,h), `PRV-116`;
  meaning changed: `PRV-101` (only when the client look is drawn), `PRV-106` (non-ground shapes only, aggregated), `VAL-122` aggregates from 2 findings.
- **Ops (16):** groups carry `genTag genBatch genOp genRev` (provenance; written only by this version); group ids come from their own namespace
  (`doc/ids.js featureGroupId(tag, taken)`; `duplicateIds(model)` is the invariant checked inside every apply transaction); `applyBatch({doc, batch, territory,
  territoryError, dryRun, label, log}) -> {ok, diagnostics, outcome, label, changed, rev, hash}` is the library entry (dry-run works on any object with
  `serialize()`, `rev`, `hash`, e.g. a clone); references: `@alias`, persisted `@tag`, exact `@<zone/point name>` (also `@Spawn`, `@<Npc> Home`) with
  `.centroid/.bounds/.outline`, precedence alias > tag > name; every creating op accepts `order` (`front|back|<index>|{above|below:"@tag"}`); new op `shape.array`.
- **Validation/query/preview (16):** `validate` aggregates findings per check (from 4 findings, `terr.colorzone_outside` from 2) with the true count; ground
  paint overhang is expected (no per-shape finding); the base wash is exempt from `cz.partly_shadowed`. `query` flags `--rect x,y,w,h` (alias, exclusive with `--bbox`),
  `--batch`, `--stale-of`; subcommand `tags`; `query at` has `distToTerritoryEdge`. `travelField` keeps its frozen shape (extras: `fieldGaps`, `fieldSummary.bridged`);
  raster cells that exact reachability proves reachable are never reported unreachable. `preview` flags: `--with <batch>` (dry-run render, nothing written to
  the document), `--diff-style outline`, `--diff-kinds`, `--windows`, `--zone-tint`, `--diff current`.
- **(Superseded by section 18:** the generators were built in round 2.)

## 18. Round 2: generators, feature tree, obstacle flags (integration notes; the per-area READMEs and R2_PLUMBING.md are authoritative)

Where this section and sections 1-17 disagree, THIS section wins. Authoritative detail: `tools/map-agent/R2_PLUMBING.md` (how to add an op / a shape type, the `ctx` API, the visibility rule, parts and
the feature tree, roles, flags, code ranges, seeds), the per-area READMEs `lib/ops/README.{shapes,scatter,paint,camps,structures,water,features}.md` (every op, param, code and a runnable batch each, all applied by tests), and the
reports `.claude/design/map-agent-tools/R2_{P0,S,W,G1,G2,H3,H4}_REPORT.md` (H3 section 5 lists every moved or removed function). Audit: `AUDIT_R2.md`; pilot: `PILOT2_REPORT.md`.

- **Ops added (all `kind: create`, each documented in its README and exposed by `apply --catalog` / `--describe`):** structures `wall.add fence.add room.add corridor.add building.add settlement.add` (a ring is a wall with a
  regular/ellipse outline); water `lake.add river.add barrier.add` and roads `road.route`; scatter `scatter`; paint `paint.rings paint.patches`; camps `camp.place`; feature tree `feature.adopt feature.detach` (edit ops);
  `shape.array` (round 1b). New ShapeSpec types: `ridge arc edgeBand massif ragged sector` (registered through `registerShapeType`, usable by every op that takes a shape).
- **Plumbing (R2_PLUMBING.md):** `registerShapeType`, `registerOpsCodes`, `registerOpGuard`, `ctx.part/child/previous/shapeViews/visibleModel/padding/minCorridor/pinned*`, op defs with `roles`/`orderKinds`/`gapSafe`, role references
  (`@alias.entrance`, plural drops the `s`), stub op lists per area aggregated by `ops/defs/index.js`, ops visibility rule (an op sees only what is above it; replay == fresh), hidden-id handling in selectors/refs.
- **Parameters of a feature (2026-10-28):** the feature group itself (not its owned children) also carries `genParams` (the params its op ran with, as authored: shapes, `seed`, every option) and `genBatchSeed` (the master seed of the batch). With the op name (`genOp`) and the tag they are what a tool needs to show the parameters and run the op again; a re-run refreshes them on features that already had them; an unchanged feature of an older map stays byte-identical until it really changes.
- **Feature tree:** groups carry `genTag genBatch genOp genRev` and `genParent`; owned children are tagged `<as>~<part>`; every creating op accepts `parent` and `order`; `feature.adopt/detach`; a parent target means its whole subtree
  for move/rotate/delete/duplicate/reorder/set; replace-by-tag replaces the op's own children and keeps adopted ones; `query tags --tree`; `prune` orphans before the ops run (converges: a second apply is a no-op).
- **Obstacle `kind` label (rect, polygon, grid):** free text; the server never reads it, the client draws by it (`Building`, `Wall`, `Fence`, `Rock`, `Cliff`, `Hole`, case-insensitive, every other label is a roof: section 8, "The client file"), with TWO semantic exceptions (the rows of `VEGETATION_KINDS` in the editor core): an obstacle POLYGON whose `kind` is exactly `Forest` (`FOREST_KIND`,
  `isForest`) is a forest, and one whose `kind` is exactly `Bushes` (`BUSHES_KIND`, `isBushes`) is a thicket of bushes. Both still block like any obstacle (the server outputs are unchanged by the label), but the compile keeps them out of the drawn walls and the client file lists them in `forests` / `bushes`. `forest.add` / `bushes.add` make them (roles `forest`, `bushes`);
  `bushes.add` also STORES `passable: true` and `shootThrough: true`, which is what makes a thicket block nothing (the label alone does not). `forest.kind` / `bushes.kind` warn about a near-miss label or a rect/grid carrying the label (they are plain walls), `bushes.flags` about a Bushes without the flags,
  `query list --kind forest|bushes` and the preview `forest` layer show them. A rect or a grid is never vegetation.
- **Obstacle flags (rect, polygon, grid):** `invisible` (EFFECTIVE: omitted from `client.json` `obstacles`/`bakedObstacles`, kept in the server file, drawn as a dashed outline layer `barriers` in the design preview),
  `passable` (EFFECTIVE: left out of the navmesh, so you walk through it; still drawn) and `shootThrough` (EFFECTIVE: left out of the line-of-sight layer, so shots and sight pass; still drawn, still stops walking). Water is graphics (colorZones); `barrier.add` lays the invisible barrier over a shape
  or `@river.water`/`@lake.water` (crossings stay open; defaults `invisible`, `shootThrough: true`, kind `Barrier`; the agent lays it, no op does it automatically; `parent: "@river"` makes it a child of the river).
- **Codes:** OPS-022; 120..134 structures (`codes.structures.js`); 140..153 water/road (`codes.water.js`); 160..164 shapes/scatter (`codes.shapes.js`); 170..177 paint/camps (`codes.camps.js`); 180..184 plumbing; VAL-007, VAL-008, VAL-124, VAL-184
  (`road.crosses_obstacle`), VAL-210..215 (decor, `obst.flags_effective`; VAL-183 is retired); OPS-187/188 and QRY-006 and CMP-003 (the decor registry). The catalogue level is authoritative, not the number. `help codes:OPS` lists them.
- **Defaults and decisions in code (DECISIONS.md "R2 alignment"):** houses 175 with a 75 door (3 cells of 25), smaller as warned huts; gates/doors narrower than 75 warn and build; hamlet radius is given by the designer (the op refuses with a fitting size);
  gate guards only on request (`guards`); plaza = paint (a zone only if named); NPC home position per brief; fences are thin walls with posts (`shootThrough` default); camps differ (silhouette distance >= 0.12), are 300-450 across, >= 600 centre
  to centre, cover <= 15%, never move after creation (`ctx.previous`; `at`, `reroll`); scatter keeps a hard 75 gap (edge 90); gradients are nested discs for fills, disjoint annuli for rims (OKLab bands, 4-12).
- **Result and catalogue sizes:** `apply --catalog` is compact (no examples); `apply --describe <op>` shows params + example, `--schema` adds the JSON schema; `apply` returns `summary.opLines`; history snapshots are gzip
  (`history/<hash>.json.gz`, plain files still read).
- **Geometry homes after the consolidation (H3):** `geom/segment.js` (segment/ray/crossing/gap maths), `geom/spatialhash.js`, `geom/finish.js` (making a region storable: used by every generator), `geom/raster.js makeGrid`, `geom/clip.js`
  (`fillHoles chunkByVertices closeRegions openRegions`), `geom/path.js` (`densify` etc.), `Territory.unionRegion/insetRegion/clipRegions` (`clipPolygon` is gone), `kernel/limits.js` (`PIECE_VERTICES` 240, `MIN_ZONE_AREA`, `MIN_CORRIDOR`),
  `kernel/color.js` (`shiftLightness`, OKLab helpers; `oklabRamp` gone), `ops/params.js` fragments (`confirmRename exactlyOne optional kindLabel`).
- **Validation/preview/query after R2:** `cz.partly_shadowed`/`cz.fully_shadowed` ignore generated gradient bands; findings name their feature (`where.feature`); `query tags` shows the tree; preview draws barriers as dashed outlines.
- **Tests:** `cd tools/map-agent && node ../map-editor/node_modules/vitest/vitest.mjs run` = 145 files, 2512 tests (R0 300, R1 ~1000, R2 ~1200). Wall-clock budgets are best-of-three; `tests/ops/visibility.test.js` can time out under heavy parallel load and
  passes alone.
- **Not built (round 3, needs the user's go):** the MCP server (hand-rolled, no SDK), a README quickstart, the rewrite of `.claude/agents/level-designer.md` (and location-designer calling the tools), the CLAUDE.md section.
