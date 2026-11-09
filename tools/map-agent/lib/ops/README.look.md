# Ops: the parchment look (README.look.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors) and `README.shapes.md` (the shapes a mass is made from). This file documents the vocabulary
of the **parchment look**: the map-level `look`, the height of a drawn obstacle, the cut-out `Hole`, the drawn-only obstacle, and the ops `look.set` and `hole.add`.

## The idea: collision and picture are two things

An obstacle can be **both** (the default: it blocks and it is drawn), **collision only** (`invisible: true`: it blocks, the client file leaves it out) or **drawn only**
(`drawnOnly: true`: it blocks nothing, the client draws it). A good parchment map keeps them apart where they differ: the collision of a house is a thin invisible wall ring with
a gap, the picture is a solid roof with a door cut out of it.

| I want | write | the file gets |
|---|---|---|
| it blocks and it is drawn | nothing special | the obstacle in the server and the client file |
| it blocks, nobody sees it (a barrier, an invisible edge, the collision under a drawn roof) | `invisible: true` | the server file only |
| it is a picture, nothing blocks (a roof, a hill, a hole) | `drawnOnly: true` | the client file only (the server file is exactly the one without it) |

`drawnOnly: true` stores `passable: true` AND `shootThrough: true` on the shape: those are the existing obstacle flags (`invisible`, `passable`, `shootThrough`), and the one compile rule for them already keeps
such a shape out of the navmesh and the line-of-sight layer. There is no new flag. Giving `drawnOnly: true` together with `passable: false`, `shootThrough: false` or `invisible: true`
contradicts itself and is `OPS-191`.

## Heights: `heightCm`

`heightCm` is the height of a drawn mass in **whole centimetres, 1 to 5000** (a 6 m house is `600`). The ops write a `heightCm` **only when you give one**: leave it out and the
client gives the kind its own default, so a map never repeats it.

| kind (label, any case) | default height |
|---|---|
| `Building` (also `House`, `Temple`, and every kind the client does not know) | 500 |
| `Wall` | 350 |
| `Fence` | 120 |
| `Rock` | 400 |
| `Cliff` | 600 |
| `Hole`, `Room`, `Courtyard` | none (a floor or a cut, it has no height) |

The numbers are the client's (`HEIGHT_BY_KIND` of `footprint_mesh_builder.gd`); a test reads that file and fails when this table drifts from it.
Masses of one height level that touch are drawn as one silhouette; give a tower a taller `heightCm` and it stands out of the wall.

`heightCm` is a param of `polygon.add`, `rect.add`, `grid.add`, `wall.add`, `fence.add`, `room.add`, `corridor.add` and of the obstacle templates of `scatter`
(a `[min, max]` range there: one whole-number draw per instance, on a stream of its own, so the placement does not move). `wall.add` / `fence.add` take a height of their own
for the towers (`towers.heightCm`) and the posts (`posts.heightCm`): with it the towers / posts are **separate masses** (role `tower` / `post`, named `<name> Tower` / `<name> Post`)
over the wall instead of bumps of its outline. A Hole has no height; `heightCm` on a Hole, or a value outside 1..5000, is `OPS-190`.

## Holes: `hole.add`

A **Hole** is an obstacle polygon with the kind `Hole` that is always drawn-only. The client cuts it out of every mass below it (an obstacle earlier in the painter order)
and paints its floor in its own colour, `depthCm` as the level of the floor (measured up from the ground). A door in a roof, the open yard of a keep, a pond in a meadow, a window recess are Holes.

| param | meaning |
|---|---|
| `shape` | the area of the cut-out, any ShapeSpec; required. A shape with holes is split into hole-free pieces |
| `depthCm` | the level of the floor measured UP from the ground, whole centimetres `-2000` to `2000` (default `0` = at ground level; `+200` = a floor 2 m above it; `-150` = a pit 1.5 m below). Always written, `0` included |
| `color` | the floor colour of the hole; leave it out for the look's own floor colour |
| `name` | the name of the hole |
| `role` | what it is for: `door`, `room`, `recess`, `window` or `yard`. It becomes the role of the shape (`"@keep-door.door"`, `{ "has": { "role": "door" } }`) and nothing else |
| `extra`, `order` | extra inert fields; painter order (a hole must come AFTER the masses it cuts) |
| `as`, `seed`, `parent` | the usual: all pieces of the op are one feature that a re-run replaces in place |

`hole.add` stores `kind: "Hole"`, `passable: true`, `shootThrough: true` and `depthCm`; `heightCm` and `drawnOnly` are not params. A hole that lies over no drawn mass cuts nothing and
says so (info `OPS-192`, below). A hole in the drawn picture does **not** open the collision: for a doorway the collision ring needs a gap too (a `wall.add`
gap, `README.structures.md`). A named door gap in a `wall.add` ring of kind `Building` also makes a `Gate` point at the wall centre line of the opening (`README.structures.md`), so a `Home` point or a road can start at `"@<name>"` without placing it by hand.

## The look: `look.set`

`look.set { "look": "parchment" }` sets the map-level key `look` of `map.json` (`""` removes it). It goes through the normal op machinery, so **history, undo, redo, dry run and the
apply diff see it** (`diff.map: ["look"]`, `counts.map`). The key is optional: the client has one look, so a map without a `look` (and a stale `default`) is drawn, validated, baked and published as parchment.
`init` does not set it; stating it in the first batch of a new map is good practice. The compile writes the `look` into the client file (after `center`) when the map has one.
Known looks: `parchment`. An unknown look is `OPS-193`; setting the look the map already has changes nothing.

```json
{
  "version": 1,
  "map": "demo",
  "label": "look example: a keep with a yard and a door",
  "seed": 1,
  "ops": [
    { "op": "look.set", "look": "parchment" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1500] },
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#d8c9a0" },
    { "op": "wall.add", "as": "keep-collision", "name": "Keep Collision", "outline": { "type": "rect", "cx": 0, "cy": 0, "w": 400, "h": 300 }, "thickness": 40, "gaps": [{ "dir": "S", "width": 90 }], "invisible": true },
    { "op": "polygon.add", "as": "keep", "name": "Keep", "kind": "Building", "color": "#b4846a", "heightCm": 700, "drawnOnly": true, "shape": { "type": "rect", "cx": 0, "cy": 0, "w": 400, "h": 300 } },
    { "op": "hole.add", "as": "keep-yard", "name": "Keep Yard", "role": "yard", "depthCm": -40, "color": "#c9b98f", "shape": { "type": "rect", "cx": 0, "cy": -20, "w": 200, "h": 120 } },
    { "op": "hole.add", "as": "keep-door", "name": "Keep Door", "role": "door", "shape": { "type": "rect", "cx": 0, "cy": 140, "w": 90, "h": 60 } }
  ]
}
```

That batch makes an invisible collision ring with a 90 wide gap on the south side (the player walks in), a solid drawn roof of 7 m, a sunken yard cut out of the roof and a door notch
over the gap. The server file holds only the collision ring; the client file holds the roof (`height: 700`) and the two holes (`kind: "Hole"`, `depth`). Heights and towers:

```json
{
  "version": 1,
  "map": "demo",
  "label": "look example: a town wall with tall towers and rocks of different heights",
  "seed": 3,
  "ops": [
    { "op": "look.set", "look": "parchment" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1500] },
    { "op": "wall.add", "as": "town-wall", "name": "Town Wall", "outline": { "type": "regular", "at": [0, 0], "r": 1000, "sides": 12 }, "thickness": 40, "heightCm": 600, "gaps": [{ "dir": "S", "width": 120 }], "towers": { "corners": true, "gates": true, "heightCm": 900 } },
    { "op": "scatter", "as": "boulders", "count": 4, "name": "Boulder {n}", "area": { "type": "ellipse", "cx": 0, "cy": 0, "rx": 800, "ry": 800 }, "template": { "kind": "polygon", "obstacleKind": "Rock", "heightCm": [300, 500], "shape": { "type": "blob", "rx": [40, 70], "ryK": [0.6, 0.9], "rot": "any", "roughness": 0.3 }, "color": "#8a8478" } }
  ]
}
```

Edit afterwards with `shape.set` (the fields are checked like the params):

```json
{ "op": "shape.set", "target": "@keep", "fields": { "heightCm": 900 } }
```

`shape.set` takes `heightCm` (null removes it), `depthCm` (a Hole only; null removes it) and `drawnOnly` (`true` stores both flags, `false` or `null` removes both) on rects, polygons and
grids. `height` stays the protected geometry key of a rect: the drawn height is `heightCm`.

## Roles

`hole.add` stamps the role word you pass: `door`, `room`, `recess`, `window`, `yard` (the last three are role words added for it; `door` and `room` are shared with the structure ops).

## Codes

| code | level | what |
|---|---|---|
| `OPS-190` | error | a `heightCm` / `depthCm` out of range, `heightCm` on a Hole, `depthCm` on a shape that is not a Hole, or a look field on something that is not an obstacle |
| `OPS-191` | error | `drawnOnly` together with `passable: false`, `shootThrough: false` or `invisible: true` |
| `OPS-192` | info | a `hole.add` lies over no drawn mass: nothing is cut away |
| `OPS-193` | error | `look.set` with a look the toolkit does not know (`parchment` is the one) |
| `OPS-194` | error | a drawn mass or hole with more than 250 vertices (use a larger `step` on a circle or contour, a smaller `n` on a blob, or split it) |
| `OPS-195` | info | a `road.area` outline is thinner than the layer insets: the body and / or the core of the road stack vanish inside it and are skipped (the shoulder is always painted) |

`validate` checks the look too (`look.*`, `VAL-230` to `VAL-242`, table in `lib/validation/README.md`): the ranges of heights and depths, the flags of a Hole (`look.hole_flags`), a door that opens
the picture over a wall the collision keeps closed (`look.hole_over_blocker`), a door that cuts nothing or a wall too thin or too short (`look.door_no_mass`, `look.door_wall`), the drawn
buildings and walls against the collision (`look.mass_mismatch`, tolerance 24 units). They run on every map (a map without a `look` is parchment).

`OPS-196` to `OPS-199` are reserved for the look pieces that follow. The generic codes apply as usual (`OPS-010` a name is taken, `OPS-013` a contract name dropped, `OPS-101` / `OPS-102` territory).
