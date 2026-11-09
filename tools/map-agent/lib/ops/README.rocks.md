# Ops: rocks (README.rocks.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors) and `README.trees.md` (the Voronoi field is shared with `forest.grow`). This file documents `rocks.mass`:
a **rock mass** from a rocks zone and a zone of passages, built from Voronoi cells, drawn as a wall (the bottom floor) with terraces (the floors above).

## What it makes

From a **rocks zone** (`shape`) and a zone of **passages** (`passages`, a list of ShapeSpecs: polygons, rotated rects ...):

1. **Cells.** A Voronoi field is laid over a territory two cells bigger than the rocks zone (`cell`, default 120: half the size of a forest cell). Every cell is judged by the share of its AREA:
   more than `passageShare` (0.10) in the passages: **rejected**; otherwise less than `insideShare` (0.25) inside the rocks zone: unused; otherwise **taken** (a cell with a quarter inside is
   taken, so the rock may reach out of the zone by part of a cell). The rock is the union of the taken cells.
2. **Bridges** (`bridge`, default 0.4; 0 = off). Where the coarse cells left the rock in pieces (a thin strip, a gap), a path of SMALLER cells (a finer field, 40 % of `cell`, the same two shares)
   is laid from the biggest piece to the nearest other one, at most 14 cells long, and added; repeated until the rock is one piece or no path is left (a passage, or a gap outside the rocks zone).
3. **Smoothing** (`smooth`, 2 passes): the vertices keep their number and are moved so the teeth of the cell sides are blunted (Taubin smoothing: no shrinking). Optional large-scale noise on
   the outline: `rough` (default 0), `roughScale`. The rock is cut off the passages exactly, so a passage is never narrower than given.
4. **The bottom floor** is an obstacle mass of the kind `Rock` (`kind`), made like `polygon.add`: the parchment look draws it as it draws a wall (the ink outline, the height, the shadows), it
   stops walking and shots. `heightCm` is the height of ONE floor (default 80 with several floors; one floor without it gets the height of its kind, 400); `drawnOnly: true` makes the whole thing a picture.
5. **The floors above** (`layers`, the MOST floors, default 8, up to 12): made one after another for as long as one fits. Each floor is a NEW Voronoi field of its own (the same `cell`) laid over the
   floor below; the union of the cells that lie entirely inside it is the floor, smoothed like the bottom one. Then the pair is **evened**: the vertices of BOTH floors are pulled towards the
   distance `floorDistance` (50) from the other floor's edge (a share `floorPull`, 0.2, of the difference per pass, `floorPasses` 3 passes, only vertices closer than `floorReach` 300; the pulling
   is `floorFalloff` 0.5 times weaker with every floor up). Last, the floor above is pushed `floorGap` (14) inside the floor below and cut to it, and the floor below is made right again (the passages
   cut out of the bottom). The floors above are ground colour zones with no ink line and `relax: 0` (see below), so they are drawn exactly as built and never reach the edge of the floor below.
6. **Heights and colours.** Floor k stands (k + 1) x `heightCm` high (80, 160, 240 ... with the default), so the look casts a shadow of the same length for every step. The colour is `color` (default grey `#7d7b78` with several floors, the look's own colour of the kind with one floor) in tones that change by the SAME step per floor whatever their number:
   floor k is 55 % + 23 % x k of the base tone and loses 14 % x k of its saturation (the higher, the lighter and greyer).
7. **Roads through the rock** (`roads`, `roadMargin` 40): road features ABOVE this op in the batch (`"@track-mine"`) add their strips (and the margin each side) to the passages, so the Voronoi cells are built AROUND the road and the rock opens exactly where the road goes. Nothing is cut afterwards (the first version cut finished polygons and left saw-tooth wedges: rejected).
8. `marks: true` also writes the rocks zone, the passages and every cell (kinds `Rocks`, `Passage`, `Voronoi taken` / `rejected` / `unused` / `bridge`) as named zones for the schematic preview.
   Validate calls them unreachable (the rock is impassable): delete them when done.

`wobble` (px, default 6) makes the outline of every floor wander by hand (noise added to the distance in the client shader: the polygon is untouched); `feather` (default 0) is a soft edge: with a
feather the client draws the ink line along the soft edge, not along the polygon.

## What it needs from the client (written by the compile, 2026-10-28)

- `compileClientMap.js` carries the optional look overrides of a drawn object into the client file: `feather`, `edge`, `outline`, `wobble`, `outlineVary`, `vertexWobble` for obstacles (read by `ObjectZones`), and
  `wobble`, `outlineVary`, `relax` for ground zones. Any op can set them through `extra` on what it makes.
- `relax: 0` on a ground zone opts it out of the look's outline relaxation (8 passes on every part with 100 or more vertices, `RingRelax`): without it the client rounds the big floors off and the
  rounding moves concave corners out over the edge of the floor below. An obstacle mass is not relaxed (drawn as walls are).

## Gotchas

- The outline is run through an opening (in, then out by 2.5) before the pieces are emitted: where the edge meets a passage it can leave a hair-thin horn, and a region with such a pinch
  split into hole-free pieces vanishes whole when rounded (OPS-181 "outline(s) lost"). If you ever see that message for a rock, look there.
- A batch that would remove or rename existing named zones (a different number of cells with `marks` on) is refused (OPS-013): apply on a fresh map.
- Hatching strokes, boulders and a dark band along the edge (watabou's Cave Generator) were tried on top of a ground-zone version and removed (owner, 2026-10-28): the plain mass is wanted.
- The ink line of a zone with a feather follows the soft edge of the wash, not the polygon (`ground_line` in `ground_paint.gdshaderinc`); a crisp zone (feather 0) draws it from the distance.

## Example

```json
{ "op": "rocks.mass", "as": "cliffs", "name": "Grey Cliffs", "seed": 3, "heightCm": 80,
  "shape": { "type": "points", "points": [[-1300, -900], [-200, -1100], [1100, -900], [1400, 100], [900, 900], [-400, 1000], [-1300, 600]] },
  "passages": [ { "type": "rect", "cx": -500, "cy": -100, "w": 1300, "h": 150, "rot": 10 },
                { "type": "rect", "cx": 300, "cy": 250, "w": 700, "h": 130, "rot": 55 } ] }
```
