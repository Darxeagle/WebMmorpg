# Ops: scatter (README.scatter.md)

Read `README.md` first (features, `as`, references, selectors) and `README.shapes.md` (the relief shapes a template can use). This file documents the
op `scatter`: many instances of a template placed with seeded spacing and a **clearance guarantee**.

`scatter` replaces hundreds of hand-made ops and three rejection-sampling scripts of the pilot map: boulders, outcrops and tufts of ground colour
(`colorZone` templates), markers (`point`), meadows (`zone`). One op = one feature (`as`); a re-run replaces it in place.

## What it guarantees

An **obstacle** instance (a `polygon` or `rect` template) keeps

- `gap` (default **75**, the minimum corridor) from every obstacle that exists above this op in the batch,
- `gap` from every other instance of the same op, and
- `edgeMargin` (default `gap + 15`) from the territory edge,

so a fresh scatter leaves no `obst.sealed_gap`, `reach.narrow_passage` or `reach.thin_pocket` finding by construction. The clearances are
**exact**: measured polygon to polygon on the real outlines (the raster only filters candidates, the exact test decides), and the outlines that were measured are
the whole-number ones that are stored. The audit in the tests recomputes every gap on the stored polygons: the minimum is 75, never 27 (what a
centre-sampling raster does to a 3 unit fence rail).

**The gap is a hard default.** A denser look comes from GROUPED shapes: one `massif` or `ragged` shape is one rock group, the gap applies between shapes,
not inside one. A smaller `gap` is allowed but warns `OPS-161` and the validator will report the narrow passages you asked for.

Paint instances (`colorZone`), points and zones have no default gap and no edge margin: they may overlap each other and hang over the edge (the
territory policy of the batch decides what overhang means). Give them `gap`, `spacing` or `edgeMargin` when you want that.

## Parameters

| param | meaning |
|---|---|
| `count` | how many instances at most (1..3000) |
| `fill` | `true`: place until no more fit (a Poisson-disc fill); it stops after `patience` (default 600) failed candidates in a row. With `count` it caps the result |
| `area` | where instance CENTRES may lie: any ShapeSpec or `"@ref"` (`"@forest"`); default the territory |
| `template` / `templates` | one template, or a list with `weight` (a weighted draw per candidate); all of one class, see below |
| `gap` | clear distance between an instance and every obstacle and every other instance: default 75 for obstacle templates, none otherwise (0 = instances must not overlap) |
| `spacing` | minimum centre-to-centre distance between two instances of this op |
| `edgeMargin` | clear distance to the territory edge: default `gap + 15` for obstacles, 0 otherwise |
| `avoid` | what else to keep clear of (below) |
| `density` | a probability field that thins the candidates (below) |
| `name` | a name pattern with `{n}` (n counts the placed instances from 1): `"Outcrop {n}"`; required for `point` and `zone` templates |
| `maxAttempts` | budget of candidates: default min(80 x count, 200000), fill 40000 |
| `cell` | clearance raster cell in world units, default 10 (coarser is faster and less exact; the exact test decides anyway) |
| `confirmRename` | allow a re-run to drop point / zone names that existed before the batch (point and zone templates) |
| `order`, `parent`, `as`, `seed` | the usual: painter order at creation, the parent feature, the tag, the op seed |

## Templates

`{ "kind": ..., ... }`. Six kinds, and a list `templates` must be of ONE class (obstacle = `polygon` and `rect`, `colorZone`, `point`, `zone`, `decor`):

| field | kinds | meaning |
|---|---|---|
| `kind` | all | `polygon` (obstacle), `rect` (obstacle), `colorZone` (ground paint), `point`, `zone`, `decor` (a billboard prop: see `README.decor.md`) |
| `type`, `scale`, `flip` | decor | the decor type id (`query <map> decor`; required), its scale (a number or a `[min, max]` range within 0.6 .. 1.6) and `true` / `false` / `"random"`. The footprint of the type, scaled, is the size of the instance for the clearance rules |
| `shape` | polygon colorZone zone | ANY ShapeSpec written around the ORIGIN: a centred type without a centre gets `0,0`, and the whole shape is moved to the chosen position. A `points` shape is a fixed stamp |
| `w`, `h`, `rot` | rect | size and rotation (whole degrees) |
| `pointKind` | point | the `kind` label of the points (required); `zoneKind` for zones (default `MobSpawn`); `obstacleKind` for obstacles (`"Rock"`) |
| `color` | not point | `"#6a6054"`, a list (a palette), `{ "from", "to" }` (a random mix) or `{ "base": "#6a6054", "variants": 3, "spread": 3 }` (close shades of ONE colour: lightness steps of 3 OKLab units) |
| `colorBy` | with a list | `random` (default), `noise` (a smooth field: neighbours look alike), `cycle` (in turn) |
| `name` | all | overrides the op `name` pattern |
| `feather`, `edge` | colorZone | optional watercolour-edge tuning of every instance: `feather` px 0..255, `edge` 0..1.2 (left out, the client picks them from the colour); an error on any other kind |
| `height`, `zoneOrder` | colorZone | optional relief of every instance: `height` cm -2000..2000, `zoneOrder` integer -1000..1000 (stored as the zone's `order`); an error on any other kind (an obstacle template has `heightCm`) |
| `extra`, `invisible`, `passable`, `shootThrough` | as named | extra inert fields on every instance; the obstacle flags (a decor template takes `passable` / `shootThrough` as overrides of its type, not `invisible`) |
| `weight` | in `templates` | the weighted draw |

**Ranges.** Any number of a template shape may be a `[min, max]` pair (a uniform draw per instance) or the word `"any"` (an angle from 0 to 180);
`ryK` is a factor on `rx` (or `r`). A shape type that has its own `seed` (`blob`, `massif`, `ragged` ...) gets a fresh one per instance, so every instance is a different
outline, unless the template pins one. An array that is itself a value (a path, `satSize`) is not a range.

Every instance carries the inert field `role: "scatter"` (so `"@rocks.scatter"` works in a reference; decor instances carry none), and each instance is named from `name`.

## `avoid`

A list of what to keep clear of; every item has a `margin` (the clear distance, edge to edge):

| item | margin | meaning |
|---|---|---|
| `"roads"` | 60 | the road strips |
| `"zones"` | 60 | every zone |
| `"points"` | 80 | every point |
| `"spawn"` | 250 | the Spawn point (people arrive there) |
| `"obstacles"` | `gap` | obstacles (an obstacle template always avoids them at `gap`, no need to list it; list it for a different margin or for a point / paint template) |
| `"@ref"` | `gap` | a feature, an alias, a zone or point name (the whole subtree) |
| `{ "ref": ..., "select": ..., "shape": ..., "class": ..., "margin": 110 }` | as given | exactly one of `ref` (an `@ref`), `select` (a selector), `shape` (a ShapeSpec), `class` (`roads` ...); a margin of your own |

An op sees only what is ABOVE it in the batch (R2: a re-apply and a fresh apply give the same map), and a reference to something made LATER fails with the
"defined later" hint. The batch order that works: world first (structures, water, relief, edge dressing), then `spawn.set` and points, then camps, then roads
to them, then **obstacle scatter**, then paint scatter and dressing.

## `density`

A probability field that thins the candidates; a list is the product of its items.

| item | meaning |
|---|---|
| `{ "noise": { "scale": 600, "min": -0.3, "max": 0.4, "octaves": 2, "seed": 3 } }` | smooth noise: clusters of instances with open ground between (a function of position; without `seed` it follows the op seed). A candidate is kept with probability `(noise - min) / (max - min)` clamped to 0..1: a HIGHER `min` thins the field (fewer instances), a LOWER `min` or `max` accepts more. The default `maxAttempts` is `min(80 x count, 200000)`: with a small `count` on an obstacle-heavy map raise `maxAttempts` (12000 to 30000 is normal) before blaming the density |
| `{ "radial": { "at": P, "r0": 0, "r1": 800, "invert": false } }` | 1 up to `r0` from `at`, falling to 0 at `r1` (`invert` for the opposite) |
| `{ "inside": { "shape": S, "in": 1, "out": 0.1 } }` | `in` inside the shape, `out` outside |

## Result, determinism, seeds

The apply record says `placed 163 of 400 in 32000 attempts (rejected: spacing:9709 outside:8348 ...)`, and `ops[i].details` holds `requested`, `placed`, `attempts`,
`stopped` (`count`, `saturated` or `attempts`), `rejected` (by rule: `outside`, `density`, `spacing`, `exact`, `shape`, `edge`, each avoid item), `byTemplate`, the avoid items with their margins, and the
centres of the first 300 instances (`at`).

- **Deterministic.** Candidate `k` draws everything from its own stream (position, template, ranges, colour), so the same batch gives the same bytes, and `count` N+1
  EXTENDS `count` N: the first N instances are the same points with the same ids.
- **Seeds.** The op `seed` and the batch `seed` re-roll the placement (there is no shape-level seed on an op; a template shape may pin its own to repeat one outline).
  Ids never depend on seeds: instance number `k` always gets the same id, so a re-roll re-shapes the feature in place.
- **Apply twice = apply once** (`OPS-112`), also when the batch re-creates, later on, a feature this scatter avoids (it does not see the old incarnation).

## Diagnostic codes

| code | level | meaning |
|---|---|---|
| `OPS-160` | warn | fewer instances were placed than requested; the message names the rules that rejected most candidates, the hint the fix (lower `gap` / the margins, enlarge `area`, reduce `count`). **Info, not a warning,** when the `density` field is the main reason and at least half of `count` was placed (the field thins the candidates on purpose: `placed 52 of 70` is an expected result); below half, or when the area is full (`spacing`, `obstacles`, `edge`), it stays a warning. An apply that makes the identical feature again does not repeat an info notice (see `README.md`, "Repeated notices") |
| `OPS-161` | warn | `gap` or `edgeMargin` below the minimum corridor 75 was asked for: expect `obst.sealed_gap`, `reach.narrow_passage`, `reach.thin_pocket` |
| `OPS-162` | warn | the map's obstacle budget (1500) or the batch's creation budget stopped the scatter early |

Errors are the usual ones, each naming the path: `ops[0].template.shape.rx: ...` (a bad template, `OPS-006`), `OPS-002` (an unknown reference, with the "defined later" hint),
`OPS-017` (no territory for the default `area`), `OPS-008` (a template shape that resolves to nothing: the run stops with that error instead of looping), `OPS-013` (a re-run
would drop point / zone names: `confirmRename`).

## Example: outcrops that keep clear of a road and a camp, and canopy shade painted above the forest

```json
{ "version": 1, "map": "demo", "label": "scatter example", "seed": 1, "ops": [
  { "op": "colorZone.add", "as": "wash", "shape": { "type": "territory" }, "color": "#6f8a45", "name": "Ground wash" },
  { "op": "colorZone.add", "as": "forest", "shape": { "type": "ragged", "of": { "type": "ellipse", "cx": -700, "cy": -500, "rx": 900, "ry": 600 }, "amp": 60, "scale": 200, "seed": 2 }, "color": "#3f5e28", "name": "Forest floor" },
  { "op": "road.add", "as": "road", "path": [[-1200, 1200], [-300, 500], [300, 100], [1300, -400]], "width": 44, "color": "#b59b6a", "smooth": true },
  { "op": "zone.add", "as": "camp", "name": "Camp", "shape": { "type": "ellipse", "cx": 900, "cy": 700, "rx": 200, "ry": 150 } },
  { "op": "spawn.set", "as": "spawn", "at": [-150, 1380] },
  { "op": "scatter", "as": "outcrops", "name": "Outcrop {n}", "count": 120, "gap": 75,
    "avoid": ["roads", "zones", "points"],
    "density": { "noise": { "scale": 700, "seed": 3 } },
    "templates": [
      { "weight": 5, "kind": "polygon", "obstacleKind": "Rock", "shape": { "type": "blob", "rx": [26, 52], "ryK": [0.6, 0.9], "rot": "any", "roughness": 0.35, "octaves": 3, "n": 20 }, "color": ["#6a6054", "#5f564b", "#756b5e"] },
      { "weight": 1, "kind": "polygon", "obstacleKind": "Rock", "shape": { "type": "massif", "rx": [70, 110], "ry": [50, 80], "rot": "any", "satellites": 3 }, "color": { "base": "#6a6054", "variants": 3 } } ] },
  { "op": "scatter", "as": "canopy", "name": "Canopy shade {n}", "count": 80, "area": "@forest", "order": { "above": "@forest" },
    "avoid": [ { "class": "roads", "margin": 30 } ],
    "density": { "noise": { "scale": 600, "seed": 9 } },
    "template": { "kind": "colorZone", "shape": { "type": "blob", "rx": [50, 110], "ryK": [0.6, 0.95], "rot": "any", "roughness": 0.38, "n": 22 }, "color": ["#1b2616", "#17211a", "#202d19"], "colorBy": "noise" } }
] }
```

Apply it on a map made with `init demo --territory blob:4000x4000:seed=7`. The canopy is created right above the forest (`order`); an `edgeMargin` (or creating it after a rim)
keeps paint blobs from hiding under the rim bands painted later.

## Example: markers, with names

```json
{ "version": 1, "map": "demo", "label": "markers example", "seed": 2, "ops": [
  { "op": "scatter", "as": "stones", "name": "Standing Stone {n}", "count": 6, "spacing": 500, "avoid": ["obstacles"],
    "template": { "kind": "point", "pointKind": "Marker" } }
] }
```

Point and zone instances have contract names (unique, locked after the first apply): re-running with a smaller `count` is `OPS-013` unless the op says `"confirmRename": true`.
