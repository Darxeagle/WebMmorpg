# map-agent (`tools/map-agent`)

The map toolkit: a CLI and an MCP server that design a map in a work copy and publish it into `shared/maps/<mapId>/`.
`README.md` is the toolkit manual (commands, batches, ops, the parchment look, previews, validate, baking, publishing).
`DESIGN-GUIDE.md` is the designer's working reference (map facts, vocabulary, scale, the naming contract, the workflow, the
traps) that the `level-designer` role reads. `CONTRACTS.md` and `R2_PLUMBING.md` are for changing the toolkit itself.

`shared/maps/*` is never hand-edited: change the work copy (`work/<id>/`, git-ignored) through toolkit commands and
`publish` again.

## Lessons

- map-agent on a big forest map is slow, and the cost is quadratic in the tree-collision octagons (the compile makes one per bubble of every `blocks` tree zone with circle primitives; Clipper's union of that many paths is quadratic): `dion_world` has 109k and one `compile` takes ~11 min, `dion_world_2x` with the woods at full density had 530k and a compile was killed after 2.7 h. Count them with `treeBlockPolygons` (`tools/map-editor/src/navmesh/treeBlocks.js`) before a long run and keep the total under ~250k (thinner `ring`); `forest.grow` without primitives compiles fast but Godot then needs over 25 min to open the map. Every `apply` ends with a cheap validation of the whole map: on such a map batch the edits, and stop the apply process once its commit line is in `work/<id>/journal.jsonl`.
- `shape.move` (and `shape.rotate`) move the outline of a shape but NOT the absolute coordinates stored beside it: a tree's `circles` (the client draws them and the compile makes the tree's obstacle from them: a moved tree stays where it was) and a house's `entranceX/Y` (`house.road`, `road.dead_end`, `road.entrance_unreached`). After moving trees or houses make the trees again with `tree.add` at the new `at` and `shape.set` the doorstep (`.claude/design/dion-world-2x/scale2x.cjs` does both); check with "circles outside their polygon" on `map.json`.
- The ground is painted colour layer by colour layer in the order in which a colour FIRST appears on the map, not zone by zone: a furrow, stripe or shore whose colour first appeared before its base colour is painted UNDER it (new plots with a new yellow hid their old green furrows). Reuse only colour pairs that already work, or add the base colour before anything drawn on it.
- Do not turn the pieces of a `lake.add` lake with `shape.duplicate` `rotateStepDeg` or `shape.rotate`: the shore bands and the depth steps fall apart in the design preview and in the real render (an unturned copy is exact). Copy a lake by translation only.
- `grid.add` `walls` are `[row, column]` pairs (row first, row 0 at the top): read as `[x, y]` a generated dungeon comes out transposed (its entrance on the wrong side, points inside walls: `reach.point_unwalkable`).
