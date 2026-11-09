# Ops: decor (README.decor.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors). This file documents `decor.add`, the `decor` template of `scatter`, and how the
edit ops treat decor: **registry props** (a bush, a haystack, a signpost, a woodpile ...) that, where the type says so, stop walking or shots. **A parchment-look map draws no decor**
(the look draws no props: a map is dressed with washes, masses and holes, `README.look.md`), so do not place decor to give a parchment map variety. A solid type still takes its footprint out of
the navmesh and the sight layer of the server file, and the checks below keep it off Spawn, Homes and walls; that server-side behaviour is what this file documents.

## What decor is, and what it is not

A decor object is a **point with a type**. The type comes from the public decor registry (`shared/maps/decor_registry.json`; `map-agent query <map> decor` lists it
with a one-sentence description, the base colour, what the type blocks and the footprint size). You choose the type and the place; on a parchment map nothing is drawn for it.

| you want | use |
|---|---|
| relief, a cliff, a rock group, a wall, a house | obstacles (`polygon.add`, `rect.add`, `building.add` ...): big organic shapes that define the topology |
| a **forest**: impassable woods that block shots, drawn as a green wash with a line and a shadow | **one `forest.add` polygon** (`README.forest.md`): never one obstacle per tree |
| a **thicket** you walk and shoot through, over an area | **one `bushes.add` polygon** (`README.bushes.md`): never one obstacle per bush |
| a meadow, shade, leaf litter, woodland ground you can walk on, a ground texture | painted ground (`colorZone.add`, `paint.patches` ...) |
| a **small server-side prop** (a bush, hay, a sign, firewood, a single tree, the landmark `great_oak`): only when the map needs its footprint | **decor** (not drawn on a parchment map) |
| pebbles, grass blades, flowers by the hundred | not decor, and not drawn |

A type decides three things:

- **`passable`**: you can walk through it (a bush). A type that is not passable has a **footprint**, a small ellipse or rectangle at the foot of the prop, that
  becomes a hole in the navmesh: players, monsters and pathfinding go around it.
- **`shootThrough`**: shots and sight pass it (a signpost is thin: you cannot walk through it but you can shoot past it). A type that is not shoot-through is also a
  blocker in the line-of-sight layer of the server file.
- **the footprint** (before the scale of the object): where the prop touches the ground. It is never drawn as a wall.

An object may override both flags (`passable`, `shootThrough`); the key is stored only when it differs from the type's default. Whatever blocks, the compile reads the
registry: a map with decor cannot be compiled without it (`CMP-003`).

## `decor.add`

Exactly one place form:

| param | meaning |
|---|---|
| `type` | the decor type id (`query <map> decor`); required. An id that is not in the registry is `OPS-187` with the close ids |
| `at` | one prop at a point: `[x, y]`, `{x, y}`, `"@name"` or a selector. This is the **foot** of the prop (its bottom centre) |
| `points` | one prop at each of these points, in order |
| `along` | a line of props: `{ "path": [[x, y], ...], "spacing": 150 }`: `path` is the polyline (2 or more points, or an `@ref` outline) and `spacing` the distance along it between neighbours; optionally `start` (arc length of the first one), `end` (keep this much of the path free), `closed` (the path is a ring), `jitter` (move each prop by up to this much in x and y, seeded, so the line is not mechanical) |

and optionally:

| param | meaning |
|---|---|
| `color` | the **intended colour** of the prop (`"#b78c52"`; a list is a palette, `{ "from", "to" }` a random mix, `{ "base", "variants", "spread" }` close shades of one colour). Where a prop is drawn at all, the client tints it towards that colour; without a colour the prop keeps the base colour of its type. Stored as `#rrggbb` |
| `colorBy` | how a colour list is used: `random` (default), `noise` (a smooth field: neighbours alike), `cycle` (in turn) |
| `scale` | a number or a `[min, max]` range within 0.6 .. 1.6 (default 1). It scales the prop **and** its footprint; stored only when it is not 1 |
| `flip` | `true` (mirrored), `false`, or `"random"` (each prop a coin flip); stored only as `true` |
| `passable`, `shootThrough` | override the type's flags for these objects (stored only when they differ from the type's default) |
| `edgeMargin` | drop positions outside the territory or closer than this to its edge (the summary says how many); without it every position is kept and one outside the territory is reported by the territory policy |
| `name` | a name for the props; with `{n}` each gets its number from 1. Decor needs no name: select it by type, area or batch |
| `extra`, `order` | extra inert fields; painter order |
| `as`, `seed`, `parent` | the usual: all props of the op are one feature (`as`) that a re-run replaces in place, the op seed (jitter, random colours and flips), the parent feature |

Ids never depend on the seed, and the props are numbered along the op (the first N of a longer line are the same props): adding props at the end does not
move the earlier ones. A position is not moved or checked against obstacles here: **a solid prop needs room around it** (below).

```json
{
  "version": 1,
  "map": "demo",
  "label": "decor example: a farm yard",
  "seed": 5,
  "ops": [
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1250] },
    { "op": "decor.add", "as": "yard-sign", "type": "signpost", "at": [120, 1050], "flip": true },
    { "op": "decor.add", "as": "stacks", "type": "haystack", "along": { "path": [[-700, 300], [-100, 300], [300, 420]], "spacing": 190, "jitter": 8 },
      "scale": [0.9, 1.25], "flip": "random", "color": { "base": "#c8a24a", "variants": 3, "spread": 4 }, "colorBy": "random" },
    { "op": "decor.add", "as": "hedge", "type": "bush", "points": [[-700, 380], [-640, 392], [-590, 376], [-530, 390]], "scale": [0.8, 1.3], "color": ["#5a6741", "#66774a"], "colorBy": "cycle", "edgeMargin": 100 },
    { "op": "decor.add", "as": "wood", "type": "woodpile", "at": [650, -300], "name": "Woodcutter's pile" }
  ]
}
```

## `scatter` with a `decor` template

Many props over an area, with the clearances of `scatter` (`README.scatter.md`): a template whose `kind` is `decor`: `{ "kind": "decor", "type": "bush", "scale": [0.8, 1.3], "flip": "random",
"color": [...], "colorBy": ... }`. Its size for spacing and clearance is the **footprint of the type, scaled**. The defaults follow what the type does:

- a template that **stops walking** (a haystack) is an obstacle for the clearance rules: `gap` 75 from every obstacle above it in the batch and from the other props,
  `edgeMargin` `gap + 15`. A fresh scatter leaves no sealed gap or narrow passage;
- a **walk-through** template (a bush) has no gap and no edge margin: bushes overlap each other, they only stay off the obstacles themselves. Give `gap`, `spacing` or
  `edgeMargin` for a different look.

`scale`, `flip` and the colours are drawn per prop; `passable` / `shootThrough` on the template override the type like on `decor.add`. Props carry no `role` and no
`obstacleKind`. Solid props placed by `scatter` or `decor.add` count as **obstacles** for every later `scatter` and `camp.place` of the batch (`avoid: "obstacles"`).

```json
{
  "version": 1,
  "map": "demo",
  "label": "decor example: bushes and bales over a field",
  "seed": 3,
  "ops": [
    { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
    { "op": "spawn.set", "as": "spawn", "at": [0, 1500] },
    { "op": "scatter", "as": "bales", "count": 8, "area": { "type": "ellipse", "cx": -500, "cy": -300, "rx": 600, "ry": 380 },
      "template": { "kind": "decor", "type": "hay_bales", "scale": [0.9, 1.2], "flip": "random" } },
    { "op": "scatter", "as": "bushes", "count": 40, "avoid": ["spawn", "points"],
      "density": { "noise": { "scale": 500, "seed": 2 } },
      "templates": [
        { "kind": "decor", "type": "bush", "scale": [0.8, 1.4], "flip": "random", "color": { "base": "#5a6741", "variants": 3, "spread": 4 }, "colorBy": "noise", "weight": 3 },
        { "kind": "decor", "type": "bush", "scale": [0.6, 0.9], "color": "#6a7751" } ] }
  ]
}
```

## Editing decor

- `shape.set` on a decor object: `fields.type` (a registry id; `OPS-187`), `fields.color`, `fields.scale` (0.6 .. 1.6; `1` or `null` removes it), `fields.flip` (`true`;
  `false` or `null` removes it), `fields.passable` / `fields.shootThrough` (`true` or `false` override the type, equal to its default or `null` = follow the type again).
  Select a family with `{"kind": "decor", "has": {"type": "bush"}}`, a `tag` or an area.
- `shape.move`, `shape.rotate` (a prop orbits the pivot but never turns), `shape.duplicate`, `shape.delete`, `shape.reorder`, `feature.adopt` work as on any shape.
- `query <map> at --x --y` lists the props standing on a point (`decor`) and those near it (`decorNear`); `query <map> list --kind decor`; `preview` has a `decor` layer
  (footprints coloured by what the prop does, a dot in the colour of the prop, the type as a label when there is room) and `--diff-kinds decor`.

## Room around a solid prop

A prop that stops walking is a hole in the navmesh. The usual rules apply: two solid things need a gap of at least **75** (`obst.sealed_gap`, `reach.narrow_passage`),
a solid prop must not stand on **Spawn**, an NPC **Home** or inside a **zone** (monsters, resource nodes and NPCs are placed in zones without a walkable test:
`decor.near_contract`), nor in a wall (`decor.in_obstacle`) or on water (`decor.on_water`). Walk-through props may stand anywhere on dry ground. Keep to
at most 300 solid props per map (`schema.limits` warns), 1500 props of any kind (an error above; a warning above 1200).

`apply` already tells you about the gaps a solid prop makes: the gap guard (`OPS-131` sealed, `OPS-132` narrow, see `README.structures.md`) counts a solid prop
(`passable: false`, by its type or by an override) like a wall, so a wall built next to a haystack or a haystack placed into a narrow gap is reported at once. A
walk-through prop (a bush) leaves no gap. Props placed in bulk (more than 150 shapes in one op) are left to `validate`.

## Codes

| code | meaning |
|---|---|
| `OPS-187` | the `type` of a decor object is not in the decor registry (the close ids are named, `query <map> decor` lists them) |
| `OPS-188` | the decor registry (`<shared dir>/decor_registry.json`, or the file in env `MAP_AGENT_DECOR`) is missing or not a valid version 1 file |
| `OPS-110` | (shared) the map holds more than 1200 decor objects |
| `OPS-102` / `OPS-016` | (shared) a prop lies outside the territory (the territory policy of the batch; `{"decor": "error"}` refuses it) |

`CMP-003` (compile) and `QRY-006` (query) are the same registry problem seen by those commands; the validation checks are listed in `lib/validation/README.md`
(`schema.decor`, `decor.type_unknown`, `decor.in_obstacle`, `decor.on_water`, `decor.near_contract`, `decor.tint_extreme`, `terr.decor_outside`).
