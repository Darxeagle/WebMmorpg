# Ops: bushes (README.bushes.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors) and `README.shapes.md` (the shapes a thicket is made from). `README.forest.md` is the sibling:
a forest is the wall of woods, a thicket is the undergrowth you walk through. This file documents `bushes.add`: a **thicket of small bushes** over an area, that
players, monsters and shots pass, drawn as its own ground patch.

## What a thicket is

A thicket is an ordinary **obstacle polygon** whose `kind` label is exactly `Bushes` (capital B, nothing else: `bushes`, `Bush` and `Bushes ` are different labels and give
a plain wall) and that **carries `passable: true` and `shootThrough: true`**. `bushes.add` makes that polygon for you, with the role word `bushes`, from any shape, and
stores both flags on every polygon it makes. There is nothing else to it: no bush list, no density, no bush kinds, and the two flags are not parameters.

| | |
|---|---|
| **blocks** | nothing. The two flags are the ordinary obstacle flags, and the one compile rule for them applies: the polygon is not in the navmesh (the walkable area has no hole there) and not in the line-of-sight layer, so you walk through it and shots, skills and sight pass. The server file is exactly the one of a map without the thicket. |
| **drawn as** | not a wall. The compile keeps a thicket out of the drawn walls (`obstacles`, `bakedObstacles` of the client file) and writes it as `bushes` instead (the second optional key, after `forests`): the **union of all visible thickets** (overlapping ones merge into one thicket, holes are filled), each piece in the colour of its largest member. |
| **the picture** | the ground patch of the thicket: a calm tint of its colour with a soft edge, on the meadow; no line, no shadow, no bush marks. The tools never place or count bushes, so there is nothing to tune per bush, and no area is too small. |

A thicket is the quietest object of the map: it only tints the ground where you walk through undergrowth. There is no density setting.

Not for: a **wall of plants that must stop the player** (`forest.add`, `README.forest.md`: a thicket never blocks; a hedge as a barrier is a wall, `rect.add`, `README.shapes.md`),
**one bush or a few** (never one obstacle per bush; a patch of ground colour does the job), and **grass, flowers, leaf litter** (painted ground: `paint.patches`,
`README.paint.md`).

## `bushes.add`

| param | meaning |
|---|---|
| `shape` | the area, any ShapeSpec: `blob`, `massif`, `ragged`, `edgeBand`, `offset`, `points`, `boolean`, `ref` ... (`README.shapes.md`); required. A shape with holes is split into hole-free pieces; a piece is one thicket polygon |
| `name` | the name of the polygon(s); with `{n}` each piece gets its number from 1. Default `"Bushes {n}"` (so a single piece is `Bushes 1`): give each thicket its own name |
| `color` | `"#rrggbb"`: tints the ground patch of the thicket. Default `#3a6529` (a mid bush green; the client's own default for a bushes entry without a colour). Where thickets overlap they merge and the largest one decides the colour |
| `exclude` | cut things out of the thicket first (`"roads"`, `"@camps"`, `{ "ref": "@track", "margin": 90 }` ...): the grammar of `README.md`, "exclude". Only things ABOVE the op in the batch can be excluded. A thicket does not need to keep off a road or a camp (it blocks nothing), so use it only for a clearing you want |
| `extra`, `order` | extra inert fields (the kind, the role and the two flags cannot be overridden); painter order |
| `as`, `seed`, `parent` | the usual: all polygons of the op are one feature (`as`) that a re-run replaces in place; `seed` for the shape's noise; the parent feature |

There are no flag or kind parameters: a thicket always carries its two flags. Put `territory: "clip"` in the batch header when a thicket may reach past the territory edge: it is
then cut to the territory, as for every shape op.

```json
{
  "version": 1,
  "map": "demo",
  "label": "bushes example: a thicket the track runs through, and a hedge along a camp",
  "territory": "clip",
  "ops": [
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1100] },
    { "op": "road.add", "as": "track", "name": "Meadow track", "path": [[0, 1100], [-100, 500], [-250, -100], [-300, -1100]], "width": 44, "color": "#b59b6a", "smooth": true },
    { "op": "bushes.add", "as": "meadow-thicket", "name": "Meadow Thicket {n}",
      "shape": { "type": "massif", "cx": -250, "cy": -300, "rx": 450, "ry": 260, "satellites": 3, "seed": 5 } },
    { "op": "bushes.add", "as": "east-hedge", "name": "East Hedge", "color": "#557a38",
      "shape": { "type": "ragged", "of": { "type": "ellipse", "cx": 900, "cy": 300, "rx": 380, "ry": 90 }, "amp": 24, "seed": 3 } }
  ]
}
```

## Describing a thicket

- **One shape = one thicket.** Use the organic shapes of `README.shapes.md`: `massif` (a lumpy union of blobs: undergrowth under a wood's edge), `blob` (a patch), `ragged` of an
  `ellipse` or a `points` outline (a hedge-like strip with an irregular edge), `offset` of a camp or a hamlet outline (a ring of bushes around it), `edgeBand` (a belt along the
  territory edge).
- **Size is free.** A strip of 20 units is a hedge-like strip of ground colour, a patch of 100 a clump, 400 and more a real thicket. Nothing is "too thin": there is no thin check for bushes.
- **Merging is free.** Thickets that overlap or touch are one thicket for the game: build a big one from several `bushes.add` ops if that is easier. Each op keeps its own name and
  colour in the map; only the colour of the largest member of a merged piece shows. A thicket and a forest that overlap stay apart (each has its own client key): the forest
  blocks where it lies, the thicket is drawn over it.
- **Holes are filled.** The game draws bushes over a hole inside a thicket. For a clearing, keep it out of the thicket with `exclude` or open the shape to one side.
- **Colour.** Keep it a green a little lighter and fresher than a forest (the default `#3a6529`) and close to the meadow around it, so a thicket reads as an area of
  the meadow, not as a pasted patch.
- **It never blocks, so it can lie anywhere:** on a road, across a camp, over the Spawn. It does not shape the way through the map; walls, cliffs and forests do.
- **Names** are free text; zones and points keep their own contract names: `query <map> list --kind bushes`.

## Editing a thicket

A thicket is an obstacle polygon for every edit op; none of them is special:

- `shape.move`, `shape.rotate`, `shape.duplicate`, `shape.delete`, `shape.reorder`, `feature.adopt` work on `"@meadow-thicket"`, on the role (`"@meadow-thicket.bushes"`), on a name, or on a
  selector: `{ "kind": "polygon", "has": { "kind": "Bushes" } }` is every thicket of the map. A copy of a thicket is a thicket, flags included.
- `shape.set` recolours and renames: `{ "op": "shape.set", "target": "@meadow-thicket", "fields": { "color": "#5a7a40" } }`. **Turning an existing obstacle polygon into a thicket** needs the
  label AND both flags: `fields: { "kind": "Bushes", "passable": true, "shootThrough": true }`. The label alone leaves the polygon blocking like the wall it was (`validate` says
  so: `bushes.flags`); any other kind makes it a plain obstacle again.
- The geometry changes by re-running `bushes.add` with another shape: the polygons of the same `as` are replaced in place.

## Seeing and asking

- `preview` draws a thicket in its `forest` layer (the layer of forests and bushes, on in the base look, between `obstacles` and `barriers`): the merged thickets (what the client file lists) as a
  LIGHT, translucent tint of the colour, a pale outline and small discs on a simple grid. **It is a schematic**: judge the SHAPE and the
  size; the player sees the ground patch (`preview --look parchment` renders it). A forest is a dark floor with big crowns, a thicket is light and the ground shows through. The barriers layer does not outline a proper thicket. See `lib/preview/README.md`.
- `query <map> list --kind bushes` lists the thickets; every obstacle in `list` shows its label (`subkind`). `query <map> summary` has a `bushes` block next to `forests`: `count` of Bushes polygons,
  `area` of their union, `massifs` (the merged pieces the client draws) and `invisible`. `query <map> measure --name "Meadow Thicket 1"` gives the area, an estimate of the inscribed width
  (`widthEstimate`) and `blocksWalking` / `blocksShots` (both false for a proper thicket). `query <map> nearest --kind bushes --x --y` finds the nearest one.

## Validation

| check | code | says |
|---|---|---|
| `bushes.kind` | `VAL-219` | an obstacle labelled almost `Bushes` (`bushes`, `Bush`, `Bushes `) or a rect or grid labelled `Bushes`: it is an ordinary wall that blocks, no bushes |
| `bushes.flags` | `VAL-220` | a `Bushes` polygon that is not `passable` or not `shootThrough` (it blocks like a wall) or is `invisible` (not drawn) |

There is no check for a thin thicket (the game draws a bush on any area) and none for a thicket on a Spawn, a Home, a zone or a road: it blocks nothing, so the checks that read
obstacles (`reach.*`, `zone.*`, `road.crosses_obstacle`, `obst.sealed_gap`, `decor.in_obstacle`) do not see it, and `obst.flags_effective` does not count its flags. The full list of
checks is in `lib/validation/README.md`. `bushes.add` has no codes of its own; its failures are the shape's (`README.shapes.md`) and the shared ones: `OPS-008` (the `exclude` list covers the
whole thicket), `OPS-108` (nothing was created: the shape is empty or clipped away), `OPS-106` (more than 250 vertices in one polygon).
