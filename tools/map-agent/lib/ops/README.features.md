# Ops: the feature tree, roles and obstacle flags (README.features.md)

Read `README.md` first (features, `as`, replace-by-tag, references, selectors). This file adds what R2 put on top of it; the per-area
files (`README.shapes.md`, `README.structures.md`, `README.water.md` ...) document the generators.

## The feature tree: nested features

A feature (the objects a creating op made, one MapModel group tagged by its `as`) can **hang under a parent feature**. The group of the child
carries `genParent`, the tag of the parent (provenance only: the map format does not change). Nesting depth is unlimited; tags never
contain `/`.

Why: *move the camp and everything inside it moves with it, keeping its place relative to the camp.*

**A parent target means its whole subtree.** `"@camp"`, `{"tag": "camp"}` and a persisted `@camp` stand for the feature, its children, their
children ... So `shape.move`, `shape.rotate`, `shape.set`, `shape.delete`, `shape.duplicate`, `shape.array` and `shape.reorder` on a parent act on every
shape below it. `shape.move` / `shape.rotate` move and turn all of them rigidly around ONE pivot (rects and grids: the centre orbits and the
whole-degree `rotationDeg` turns, as always; roads: the strip and `road.path`). A selector says it explicitly: `{"tag": "camp"}` is the subtree,
`{"tag": "camp", "descendants": false}` (`descendants`, default `true`, goes with `tag` or `group`) is the feature's own shapes only.

### Two kinds of child

| | made by | tag | what a replace or prune of the parent does |
|---|---|---|---|
| **owned** | the parent's own op, as a *part* (`ctx.part`, composite ops only) | `<parent>~<part>` (the `~` cannot be typed in an `as`, so it never clashes with your tags) | re-created with the parent (or removed with it) |
| **adopted** | a creating op with `parent`, or `feature.adopt` | its own tag | **nothing**: it survives and stays attached (`genParent` is a plain tag string, so it re-attaches to the re-created parent) |

An owned child is judged by its parent everywhere: it is no orphan on its own (`OPS-118` / `prune` see the parent), it cannot be adopted away or detached.

### `parent`: hang a new feature under an existing one

Every creating op accepts `"parent"` (it needs an `as`). The value names ONE existing feature: `"@camp"` (the `as` of an earlier op of the batch or an
earlier apply), a zone or point name that belongs to a feature (`"@Camp A"`), a selector, or a shape id of one of its members. A feature that a LATER op of the same batch
re-creates is invisible (the usual rule: an op sees what is above it), so the batch behaves the same on its first apply and on every re-run.

```json
{ "version": 1, "map": "demo", "label": "camp with its dressing", "seed": 7, "ops": [
  { "op": "zone.add", "as": "camp", "name": "Camp A", "shape": { "type": "blob", "cx": 0, "cy": 0, "r": 220, "seed": 3 } },
  { "op": "colorZone.add", "as": "camp-litter", "parent": "@camp", "shape": { "type": "blob", "cx": 40, "cy": 30, "r": 90, "seed": 5 }, "color": "#4b3f33" },
  { "op": "rect.add", "as": "camp-crate", "parent": "@camp", "cx": 120, "cy": -80, "w": 30, "h": 30, "color": "#7b6a4a" }
] }
```

`{"op":"shape.move","target":"@camp","dx":300,"dy":0}` now moves the zone, the litter and the crate together. Applying the batch again changes nothing.

### `feature.adopt` and `feature.detach`

`feature.adopt { target, parent, as? }` hangs EXISTING things under a parent (hand-made dressing, a feature made by another batch):

- target shapes that are members of a feature bring that **whole feature** along; of a targeted subtree only the top is re-parented (its own children stay under it);
- target shapes that belong to no feature become the members of ONE new child feature, tagged `as` (default `adopted-<parent>`); a feature of that tag under the
  same parent is extended; under another parent it is an error (`OPS-183`);
- features that already hang below the parent stay where they are; the parent itself and its ancestors are skipped (the summary says how many);
- a shape in a plain group made in the editor is refused (`OPS-183`: a shape cannot be in two groups); a child made by a composite op (tag with `~`) cannot be adopted away;
- idempotent. The new feature carries `genOp: "feature.adopt"` and no `genBatch`, so `prune` never deletes it.

`feature.detach { target }` makes the targeted features top-level again (nothing moves, nothing is deleted).

### Replace, prune, delete

- **Replacing a parent** (re-applying the op that made it) re-creates the parent and the owned children its op makes now; the owned children it no longer makes are gone with it
  (no orphans, no `OPS-020`). Adopted children are untouched and stay attached. A feature keeps the parent it was adopted into when the op that makes it runs again without `parent`.
- **Pruning** an orphaned parent removes it with its owned children; adopted children stay and become top-level features (warning `OPS-184`).
- **`shape.delete`** on a parent deletes the whole subtree, adopted children included (it is an explicit command). A parent with no shapes of its own but with children is a legal container;
  it disappears when its last child does.
- A child whose parent vanished (deleted, replaced by nothing) keeps its `genParent` text, so it re-attaches if the parent comes back; the apply warns once (`OPS-184`).

`query <map> tags` lists the tree: every feature has `parent` and `children` (tags) when it has any, `subtreeShapes`, and `--tree` adds `tree`, the features nested with their counts.

## Roles: `@alias.entrance`

Composite ops stamp an inert `role` on the shapes they make (`wall`, `gate`, `entrance`, `interior`, `plaza`, `water`, `bank` ...; the fixed list is `ROLE_WORDS` in `lib/ops/roles.js`).
The server and the clients never see it. A reference can ask for the members of a role: `"@ashen.entrance"` is a point (the mean of the entrances) where a point is expected, a set of shapes where a target is expected, their outlines where a shape is expected and their bounding box where a bounds is
expected (`{"bbox": "@ashen.gates"}`); `"@ashen.gates"` works too (the plural: a trailing `s` is dropped). The same with a selector: `{"tag": "ashen", "has": {"role": "entrance"}}`. `apply --describe <op>` and `--catalog` list the `roles` an op stamps.
A role the feature does not have is `OPS-002` with the roles it does have in the hint.

## Obstacle flags: `invisible`, `passable`, `shootThrough`

Three optional booleans on obstacles (rects, polygons, grids; absent means `false`). `rect.add`, `polygon.add` and `grid.add` take them as parameters and `shape.set` sets them
(`{"fields": {"invisible": true}}`; `null` removes one; a non-boolean value or a non-obstacle target is `OPS-001`).

| flag | effect |
|---|---|
| `invisible: true` | The obstacle is left out of the CLIENT outputs (`<id>.client.json` `obstacles` and `bakedObstacles`: no client draws it) and kept in the SERVER outputs: it stops walking and shots but is never drawn. Use it for a barrier over water or an invisible edge |
| `passable: true` | You can walk through it. It is left out of the navmesh (the "walkable" layer of `server.geojson`), so movement, pathfinding and every reachability check ignore it. It is still drawn and still stops shots and sight unless it is also `shootThrough` |
| `shootThrough: true` | Shots and sight pass it (a fence, a water barrier). It is left out of the line-of-sight layer (the "obstacles" layer of `server.geojson`). It is still drawn and still stops walking unless it is also `passable` |

All three are effective in the compile (the client file is the same whatever `passable` / `shootThrough` say: everything stays drawn). A grid's flags apply to all its wall cells.
`validate` checks the flag types (`schema.obstacle_flag`) and reports one info (`obst.flags_effective`) when obstacles carry `passable` / `shootThrough`, because a flag set by mistake changes the
map: a passable wall can be walked through. Reachability, sealed gaps and road crossings are judged on what stops walking, so they follow the flags. `preview` does not draw invisible obstacles in the
player look (`--obstacles client`) and draws them in the design look as the layer `barriers` (invisible: thin dashes; `shootThrough`: long dashes; `passable`: dots). `query at` and
`query list` report the flags. Decor objects (`README.decor.md`) carry the same two words as explicit booleans that override the default of their type.

## Diagnostic codes (plumbing, `OPS-180`..`OPS-199`)

| code | meaning |
|---|---|
| `OPS-180` | a part of a composite op has an invalid label or the same label twice (`ctx.part`) |
| `OPS-181` | outlines lost area (or vanished) when they were rounded to whole numbers: too thin or too spiky |
| `OPS-182` | the `parent` of a feature is not an existing feature, would make a cycle, or the op has no `as` |
| `OPS-183` | `feature.adopt` / `feature.detach` cannot do this (a plain editor group, a child made by its parent op, the feature already exists under another parent) |
| `OPS-184` | child features lost their parent (deleted or replaced by nothing) and are top-level features now |
