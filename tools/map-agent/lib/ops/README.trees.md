# Ops: trees (README.trees.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors) and `README.shapes.md` (the shapes a zone is made from). This file documents
`tree.add`, `trees.mass` and `forest.grow`: trees painted as **layers of ground colour zones** (no sprites, no obstacle per tree). Design notes and the measurements
behind them: `.claude/design/trees/DECISIONS.md`. The flat wash with a ragged edge that `forest.add` draws is a different object (README.forest.md) and is untouched.

## What a tree is

A tree seen from above is 2-4 **layers** (`layers`, default 3), widest first. Every layer is a union of **bubbles**: circles of about one radius (`bubble`, default 20), a
central one and rings of them, so a bigger crown has more bubbles, not bigger ones (the same bubble size in a single tree, along the edge of a mass and in a forest).

- The layers are tones of one colour (`color`, default `#4d6a3f`): the bottom layer the darkest, the top one the lightest.
- Heights grow with the layer (`heightCm` is the height of the TOP layer, the others an equal share: 80 / 160 / 240 for three), so the client's height shadows draw every step.
- The bottom layer is the feature itself and carries the **ink outline** (`outline`, default 2.5 px; the other layers have none). The other layers are its children `<as>~l2`, `<as>~l3` ...
- A lower layer HOLDS the one above it: every circle of layer k+1 is also put into layer k with radius + 4 px + half the feather. The feather straddles the edge of a
  layer, so the wash of the upper layer reaches half a feather OUTSIDE its own edge and would otherwise cover the ink line of the layer below (the outline looked broken).
  Do not "fix" a broken outline by changing the feather of one layer: zones of one tuple (colour, feather, edge, height, order, outline) merge at render.
- `primitives: true` also writes the bubbles as **circle primitives** (colour zone field `circles`, flat `x, y, r ...`) for the client to draw as circles; the polygons stay as
  the fallback outline. The server never sees them (colour zones are not in `*.server.geojson`). Use it for anything bigger than a few trees: it is about 80 times faster to bake
  than the same bubbles as polygons (the client merges polygons of one tuple, which is slow when thousands overlap). A lot of zones or circles is not a problem in itself:
  everything is baked into a texture.

## The ops

| op | what it makes |
|---|---|
| `tree.add` | one tree: `at` + `r` (radius of the bottom layer), `layers`, `bubble` |
| `trees.mass` | a mass of trees from a `shape`: the outline gets large-scale noise (`rough`, `roughScale`), whole trees are scattered in a band along the edge, deeper in is a flat core |
| `forest.grow` | a forest from a big free-form `shape` and a set of `clearings`: the zone becomes Voronoi cells (`cell`), the clearings are cut out exactly, the rest is a mass |

A tree, a tree mass and a forest are **impassable by default** (`block: true`; `tree.add` too: a single tree stops walking and shots). The logical obstacle is NOT a polygon of the source map: the bottom
layer carries `blocks: true`, and the COMPILE (server file, navmesh, validation: `map-editor/src/navmesh/treeBlocks.js`) makes it from what the client draws: an **octagon per bubble** (its sides touch the
circle, so the obstacle never lies inside the picture) for a layer with circle primitives, or the polygon of a flat core / of a polygon layer. So the obstacle is exactly as wide as the crowns, by
construction, and is made again whenever the map is compiled (publish). `block: false` is a grove you walk through.

### How a mass is built (`trees.mass`, `forest.grow`)

1. The region (the shape, or the Voronoi cells) gets large-scale noise on its outline.
2. Poisson points (spacing 0.45 x `treeRadius`) are laid in a **band** along the edges only, and each becomes a whole tree (drawn exactly like `tree.add`) with a chance that rises
   from 0 to 100 % over the first `ring` from the edge (default 2.4 x `treeRadius`) and stays full over the second; the chance carries a noise, so the band is not even. Trees
   are bigger further in.
3. Every layer has the same flat **core** deeper in (the region shrunk by 1.9 x `ring`; 2.5 for a forest), so inside the mass the topmost layer is what you see.
4. Trees of one layer merge into the mass layer by layer.

### `forest.grow`: clearings, paths, cells

- `shape`: the zone, a few points are enough. It is turned into **Voronoi cells** first: Poisson sites (`cell`, default 260) over a territory two cells bigger than the zone, the
  cells whose site lies INSIDE the zone are the forest, so the edge is made of cell sides and reaches outside the polygon by up to about half a cell. A smaller `cell` is a finer edge.
- `clearings`: ShapeSpecs (a polygon, a rotated rect, a blob ...): camps, cave mouths, **paths**. They are cut out exactly as given: never roughened or narrowed, and **no crown of
  any layer reaches into them** (the whole crown with the outside half of the feather and the ink line stays out). A path 100 wide is a rect `w` = length + 100 (so joints overlap),
  `h` = 100, `rot` = the direction in degrees; a branching path is several such rects. The trees thin out towards a clearing like towards the zone edge, so a path has a loose edge,
  not a wall; there is a test (`tests/ops/trees.test.js`) that no circle touches a 100-wide path.
- `roads`, `roadMargin` (40): road features ABOVE the forest in the batch (`"@track-lake"`) add their strips to the clearings, so no tree stands on the road and the forest edge follows it. A clearing cuts the band into several pieces: the tree scatter runs in EVERY piece (one Poisson run only fills the piece its seed lies in), and a layer that got no tree paints only its core, never the whole region as a flat polygon.
- `marks: true` also writes the zone, the clearings and every Voronoi cell (kinds `Forest`, `Clearing`, `Voronoi used` / `Voronoi unused`) as named zones, so the schematic preview shows
  what decided where the forest is. Validate then reports them as unreachable (the forest is impassable): it is a tool for LOOKING, delete the zones when done.

## Looking at it

The schematic preview (`preview <map> --layers ground,zones,...`) draws the circles of a zone with `circles` as circles. `preview <map> --look parchment` is the game's look (Godot, slow
for big forests: the timeout is 20 minutes). One forest of about 2600 trees takes a few seconds to build and a few seconds to render with `primitives: true`.

## Gotchas

- `seed` changes the result, the same seed repeats it.
- A batch that would remove or rename existing zones (a forest made again under another name or with `marks` switched off) is refused (OPS-013): apply on a fresh map or keep the same marks setting.
- Colour zones have no count limit; do not spare zones, vertices or circles (everything is baked).

## Example

```json
{ "op": "forest.grow", "as": "north-wood", "name": "North Wood", "primitives": true, "seed": 7,
  "shape": { "type": "points", "points": [[-1500, -900], [-300, -1200], [1100, -900], [1500, 0], [900, 800], [-400, 900], [-1400, 500]] },
  "clearings": [ { "type": "rect", "cx": -300, "cy": 190, "w": 1100, "h": 100, "rot": 8 },
                 { "type": "rect", "cx": 40, "cy": 480, "w": 500, "h": 100, "rot": 80 } ] }
```
