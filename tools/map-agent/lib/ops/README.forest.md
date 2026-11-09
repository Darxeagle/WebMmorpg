# Ops: forest (README.forest.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors) and `README.shapes.md` (the shapes a forest is made from). This file documents
`forest.add`: a **forest**, a stretch of woodland you cannot walk through and cannot shoot through, that the map draws as a calm green wash with a thin ink line along its edge and a long south-east shadow.

## What a forest is

A forest is an ordinary **obstacle polygon** whose `kind` label is exactly `Forest` (capital F, nothing else: `forest`, `Forest ` and `Forests` are different labels
and give a plain wall). `forest.add` makes that polygon for you, with the role word `forest`, from any shape. There is nothing else to it: no tree list, no density, no
tree kinds, no flags (the picture has no trees).

| | |
|---|---|
| **blocks** | walking AND shots and sight, like every obstacle (the navmesh has a hole there, the line-of-sight layer has a blocker). The server file is exactly the one a wall of the same outline would give. |
| **drawn as** | not a wall. The compile keeps a forest out of the drawn walls (`obstacles`, `bakedObstacles` of the client file) and writes it as `forests` instead: the **union of all visible forests** (overlapping ones merge into one piece, holes are filled), each piece in the colour of its largest member. |
| **the picture** | one wash object: the area becomes a calm forest green on the meadow, with a thin ink line along its ragged edge (bolder on big forests) and a long one-sided shadow (about 120 units south-east), cut out of the wash edge so no pale fringe shows. The look chooses the green: the `color` you pass does not decide it. Faint blotches inside; no tree marks. |

A forest reads as a dark, cool green mass with a line and a shadow: the shadow is longer than a building's, so leave free ground south-east of a forest. A stone standing on a forest
is an object on the wash, and the forest shadow yields to it. Nothing sways and there is no density setting.

Not for: a **single tree, a bush, a rock** (never one obstacle per tree; a rock is a `Rock` mass, `README.look.md`), a **thicket you walk through**
(`bushes.add`, `README.bushes.md`: passable and shoot-through, drawn as its ground patch), and **woodland ground you can walk on** (leaf litter, shade, a thin wood with a path
through it: painted ground, `paint.patches`, `README.paint.md`). A forest is the wall of woods.

## `forest.add`

| param | meaning |
|---|---|
| `shape` | the area, any ShapeSpec: `blob`, `massif`, `ragged`, `edgeBand`, `offset`, `points`, `boolean`, `ref` ... (`README.shapes.md`); required. A shape with holes is split into hole-free pieces; a piece is one forest polygon |
| `name` | the name of the polygon(s); with `{n}` each piece gets its number from 1. Default `"Forest {n}"` (so a single piece is `Forest 1`): give each forest its own name |
| `color` | `"#rrggbb"`: stored on the polygon (the largest of a merged piece decides it); the picture uses the look's own forest green. Default `#2b4725` |
| `exclude` | cut things out of the forest first (`"roads"`, `"@camps"`, `{ "ref": "@track", "margin": 90 }` ...): the grammar of `README.md`, "exclude". Only things ABOVE the op in the batch can be excluded |
| `extra`, `order` | extra inert fields (the kind and the role cannot be overridden); painter order |
| `as`, `seed`, `parent` | the usual: all polygons of the op are one feature (`as`) that a re-run replaces in place; `seed` for the shape's noise; the parent feature |

There are no flag parameters: a forest blocks both and is drawn. (`shape.set` can still set `passable`, `shootThrough` or `invisible` on one; `validate` warns,
`forest.flags`.) Put `territory: "clip"` in the batch header when a forest may reach past the territory edge: it is then cut to the territory (below).

```json
{
  "version": 1,
  "map": "demo",
  "label": "forest example: a wood with a track cut through it",
  "territory": "clip",
  "ops": [
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1100] },
    { "op": "road.add", "as": "track", "name": "Forest track", "path": [[0, 1100], [-100, 500], [-250, -100], [-300, -1100]], "width": 44, "color": "#b59b6a", "smooth": true },
    { "op": "forest.add", "as": "north-wood", "name": "North Wood {n}",
      "shape": { "type": "massif", "cx": -300, "cy": -500, "rx": 650, "ry": 400, "satellites": 3, "seed": 7 },
      "exclude": [{ "ref": "@track", "margin": 90 }] }
  ]
}
```

## Describing a forest

- **One shape = one forest.** Use the organic shapes of `README.shapes.md`: `massif` (a lumpy union of blobs: the usual wood), `blob` (a grove), `ragged` of an `ellipse`
  or a hand-drawn `points` outline (a wood with an irregular edge), `offset` of a camp or a hamlet outline (a ring of woods around it). A few big forests read better than
  many small ones, and the 75 unit corridor rule is between shapes, not inside one.
- **Merging is free.** Forests that overlap or touch are one piece in the picture: build a big wood from several `forest.add` ops if that is easier, the client draws the union.
  A thin piece that overlaps a wider one is fine. Each op keeps its own name and colour in the map; only the colour of the largest member of a merged piece shows.
- **Holes are filled.** The wash covers a hole inside a forest, because an area enclosed by woods cannot be reached anyway. For a clearing the player can walk
  to, open it to one side (a C-shape: `exclude` a road, a camp or a `sector` that reaches the outside), or keep the clearing out of the forest with `exclude` and a zone.
- **Colour.** Keep the default `#2b4725` family; the picture does not follow it, so the shape and the size are what count.
- **Names** are free text; zones and points keep their own contract names. A forest needs none, but a name makes it easy to find: `query <map> list --kind forest`.

### Sizes that work

| | |
|---|---|
| thinner than about **36** units | no picture worth the name: the wash edge is relaxed and opened by 12-24 px, so it shrinks to a strip or vanishes (`validate`: `forest.thin`). It still blocks, so it is an invisible wall |
| about **100** units | a thin green band with its line: a hedge-like belt, fine along a territory edge (it fades into the paper there) |
| **150 to 300** units | a belt or a screen of woods |
| **400** units and more | a wood: the wash, line and shadow read as a forest |
| a grove smaller than about **150 x 150** | a small green patch; use `bushes.add` for walkable undergrowth |

The usual obstacle rules apply to a forest as to any obstacle: leave at least **75** units of authored gap between a forest and another obstacle where the player must pass
(`reach.narrow_passage`, `obst.sealed_gap`), keep it off the **Spawn**, NPC **Home** points and zones where things are placed (`reach.point_unwalkable`, `reach.zone_no_walkable`,
`decor.in_obstacle` for props standing in it), and do not run a road into it (`road.crosses_obstacle`: draw the road with `road.route`, or `exclude` it as above).

## The edge belt

A belt of forest along the territory edge is a way to dress a hard edge (it fades into the paper). `edgeBand` makes a band along the edge that is flush with it, with ragged bites and
a feathered end; with `territory: "clip"` in the batch header any forest that overhangs the edge is cut to the territory, so the belt follows the edge exactly and
no `OPS-101` warning is raised.

```json
{
  "version": 1,
  "map": "demo",
  "label": "forest example: a belt along the south edge and a grove",
  "territory": "clip",
  "ops": [
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 400] },
    { "op": "forest.add", "as": "south-belt", "name": "South Belt {n}", "color": "#233d20",
      "shape": { "type": "edgeBand", "depth": 170, "rough": 4, "window": { "from": 40, "to": 140, "feather": 12 } } },
    { "op": "forest.add", "as": "east-grove", "name": "East Grove",
      "shape": { "type": "ragged", "of": { "type": "ellipse", "cx": 900, "cy": -300, "rx": 380, "ry": 260 }, "amp": 40, "seed": 3 } }
  ]
}
```

- The window angles are seen from the middle of the territory, clockwise on screen, 0 = east (so 40 to 140 is the south). A window that ends next to another obstacle leaves a
  dead-end strip (`reach.thin_pocket`): end a belt AT an obstacle, or let it overlap one.
- `depth` is the reach of the band into the territory. A belt of 150 to 250 reads as a forest edge; a belt under 100 is mostly undergrowth.
- A belt over a long, wiggly territory edge can have more than 250 vertices in one piece (`OPS-106`): `rough` with a small number (4) or a smaller `maxSpan` keeps the pieces
  under the limit. The pieces overlap by a few units and merge in the picture.
- Hand-made belts (a `ridge` along a path, an `offset` of a line) work the same: the shape only decides where the polygon is.

## What blocks

The compile turns every obstacle into the navmesh (walkable area = territory minus obstacles, inset by the padding 10) and the line-of-sight layer, and a forest takes
part in both like a wall: a player stops 10 units from the border of the polygon, a shot or a skill that needs
sight stops at the border. `forest.add` has no flag to change this; a forest that has to be walkable is not a forest but painted ground or a thicket (`bushes.add`). The preview shows a flagged forest
with the dashes of the `barriers` layer, and `validate` says what the flag does (`forest.flags`, `obst.flags_effective`).

## Editing a forest

A forest is an obstacle polygon for every edit op; none of them is special:

- `shape.move`, `shape.rotate`, `shape.duplicate`, `shape.delete`, `shape.reorder`, `feature.adopt` work on `"@north-wood"`, on the role (`"@north-wood.forest"`), on a name, or on a
  selector: `{ "kind": "polygon", "has": { "kind": "Forest" } }` is every forest of the map. A copy of a forest is a forest.
- `shape.set` recolours and renames: `{ "op": "shape.set", "target": "@north-wood", "fields": { "color": "#1f3a1b" } }`. **Turning an existing obstacle polygon into a forest** (a
  thicket a map was drawn with, a cliff that should be woods) is the label alone: `fields: { "kind": "Forest" }`; the other way round, any other kind makes it a wall again.
- The geometry changes by re-running `forest.add` with another shape: the polygons of the same `as` are replaced in place.

## Seeing and asking

- `preview` has a `forest` layer (it draws the bushes of `README.bushes.md` too), on in the base look, between `obstacles` and `barriers`: the merged forests (what the client file lists) as a dark floor, an outline and
  crown discs on a simple grid. **It is a schematic**: the player sees a green wash with a line and a shadow (`preview --look parchment` renders it), so judge the SHAPE, the size and where
  the forest meets paths, camps and the edge, not the discs. The `obstacles` layer does not draw a forest. See `lib/preview/README.md`.
- `query <map> list --kind forest` lists the forests; every obstacle in `list` shows its label (`subkind`), and `facets.obstacleKinds` counts the labels. `query <map> summary` has a
  `forests` block: `count` of forest polygons, `area` of their union, `massifs` (the merged pieces the client draws) and `invisible`. `query <map> measure --name "North Wood"` gives the
  area, an estimate of the inscribed width (`widthEstimate`) and whether it is wide enough to keep its shape in the picture (`drawsTrees`). `query <map> nearest --kind forest --x --y` finds the nearest one.

## Validation

| check | code | says |
|---|---|---|
| `forest.kind` | `VAL-216` | an obstacle labelled almost `Forest` (`forest`, `Forest `, `Forests`) or a rect or grid labelled `Forest`: it is an ordinary wall, not a forest |
| `forest.flags` | `VAL-217` | a forest that is `passable`, `shootThrough` or `invisible`: it stops blocking, or is not drawn |
| `forest.thin` | `VAL-218` | a forest thinner than 36 units everywhere: too thin to keep its shape in the picture |

A forest on a Spawn, a Home, a zone or a road is reported by the existing checks (`reach.*`, `zone.*`, `road.crosses_obstacle`), because for them a forest is an obstacle. The full list of
checks is in `lib/validation/README.md`. `forest.add` has no codes of its own; its failures are the shape's (`README.shapes.md`) and the shared ones: `OPS-008` (the `exclude` list
covers the whole forest), `OPS-108` (nothing was created: the shape is empty or clipped away), `OPS-106` (more than 250 vertices in one polygon).
