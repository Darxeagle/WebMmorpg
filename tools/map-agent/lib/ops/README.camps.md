# Ops: camps (README.camps.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, selectors) and `README.features.md` (the feature tree). This file documents `camp.place`, the placer of monster camps.

A camp is a **named zone** (the server finds zones by exact name; monsters appear at random points of the zone and the boss stands at its centre). `camp.place` finds a position and an outline for each camp
under rules you can measure, and then **never moves it again**. Camps contain **no obstacles**: a prop inside a camp is a place where a monster can spawn in a wall. Camp content is ground paint only.

```json
{ "op": "camp.place", "as": "camps", "size": [300, 450], "spacing": 600, "edgeMargin": 300,
  "camps": [ "Ashen Camp North", { "name": "Ashen Camp East", "dir": "E" }, { "name": "Ashen Camp West", "dir": "W", "spread": 35 } ],
  "avoid": [ { "ref": "@hamlet-walls", "margin": 400 }, { "ref": "@river", "margin": 150 }, { "select": { "kind": "point" }, "margin": 500 } ],
  "paint": { "halo": { "palette": ["#6f8a45", "#5a4d33"], "width": 100 }, "clearing": { "palette": ["#5a4d33", "#7a5b36"] } } }
```

## Where it goes in a batch

An op sees only what is ABOVE it. So: the world first (walls, water, relief), then `spawn.set` and points, then **`camp.place`**, then roads to the camps, then obstacle `scatter`, then paint.
The camps avoid everything above them (use `avoid`); later ops avoid the camps (`avoid: ["zones"]` or `{"ref":"@camps"}`). Make the biomes (`paint.patches`) AFTER the camps and give them `order: {"above": "@wash"}`: they then lie below the camps' own paint, and
their `accents.avoid` keeps their blobs off the camps (a blob that a camp paints over completely is a wasted colour zone: `cz.fully_shadowed`).
With `paint` the op creates colour zones: its own `order` applies to those (zones live in another array).

## The rules (all measured; a candidate is accepted only when every one holds)

| rule | parameter | default | meaning |
|---|---|---|---|
| size | `size` | `[300, 450]` | "across" = the longest vertex-to-vertex distance, drawn from the range; the outline is scaled EXACTLY to it. Area at least 40,000 (the validator's `zone.min_area`) |
| spacing | `spacing` | 600 | minimum CENTRE TO CENTRE distance to every other camp, existing zones of the same `kind` included (with camps up to 450 across the edges are then at least 150 apart) |
| gap | `gap` | 0 | optional extra EDGE TO EDGE distance between two outlines |
| clearance | `avoid`, `edgeMargin` | `[]`, 150 | the outline keeps every avoid margin (clear edge to edge distance: walls, spawn, points, roads, water ...) and `edgeMargin` from the territory edge. Grammar of `avoid`: see `README.scatter.md`; default margin of a ref / select / shape item 150 |
| cover | `maxCover` | 0.15 | obstacles cover at most this share of the camp's area |
| free room | `room` | `{radius 40, count 8, spacing 90}` | `count` positions of clearance `radius` fit inside, measured with `query free` (the validator's own `zone.free_room` definition) |
| reachable | | | the centroid lies on free walkable ground (a circle of 30) inside the outline, in the part of the map Spawn can reach (when a Spawn exists above the op) |
| variety | `variety` (`{ "minDistance": 0.12 }`) | 0.12 | the silhouette distance between every pair of camps; below it two camps "look alike" and the candidate is rejected |
| centre | `within`, per camp `dir` / `within` | the territory | where centres may lie (see below) |

Other parameters: `families` (restrict the outline families), `kind` (the zone kind, default `MobSpawn`; existing zones of this kind count as camps), `color` (display colour of the zones), `candidates` (feasible positions
collected per camp, default 6), `maxAttempts` (default 800 per camp), `reroll`, `paint` and `confirmRename` (below), `extra`, `order`, `parent`, `as`, `seed` as on every creating op.

**Variety.** The silhouette of an outline is its distance from the centroid along 32 rays divided by the mean (scale invariant); the distance of two outlines is the smallest RMS difference over every
rotation and the mirror image. Measured (60 draws per family, camps 300 to 450 across): the same family with other seeds 0.074 on average (the pilot's three near-identical ovals: 0.04 to 0.06), two
different families 0.157. The default 0.12 rejects the pilot's ovals; the tool also prefers a family that is not used yet. `variety: {"minDistance": 0}` switches the rule off.

## Outline families (ShapeSpec recipes)

`size` and `families` choose among six families. Each is an ordinary ShapeSpec, so the very same recipe works in `zone.add` by hand (`camp.place` only draws the numbers).
The finished outline is then scaled about its centroid so that its across is exactly the drawn size, and moved so that its centroid is the chosen point.

| family | recipe | note |
|---|---|---|
| `oval` | `blob` rx = across/2, ry 0.78 to 1.0 x, roughness 0.14 to 0.26 | the pilot's look |
| `square` | `roundedRect` 0.72 across x 0.58 to 0.7 across, radius 0.18 across, in a `ragged` | a rounded square with a wobbly edge |
| `peanut` | `boolean` union of two or three overlapping `ellipse` lobes, in a `ragged` | |
| `bean` | `boolean` difference: an `ellipse` minus a bite ellipse on one long side, in a `ragged` | the centroid can fall in the cove: the centroid rule rejects those |
| `long` | `blob` with ry 0.42 to 0.56 x rx | breadth about half the length; the area rule rejects the smallest |
| `jagged` | `blob` roughness 0.38 to 0.5, 4 octaves | |

Example by hand: `{ "op": "zone.add", "as": "my-bean", "name": "My Bean Camp", "shape": { "type": "ragged", "of": { "type": "boolean", "op": "difference", "a": [ { "type": "ellipse", "cx": 0, "cy": 0, "rx": 190, "ry": 125, "rot": 20, "n": 48 } ], "b": [ { "type": "ellipse", "cx": -42, "cy": 118, "rx": 80, "ry": 62, "rot": 20, "n": 32 } ] }, "amp": 8, "scale": 40, "seed": 5 } }`.
Every zone made by `camp.place` carries the inert fields `role: "camp"` and `family`.

## The camps list

`camps` holds 1 to 12 entries: a name (verbatim: names are contract names) or an object.

| field | meaning |
|---|---|
| `name` | required; the exact zone name |
| `dir`, `around`, `spread`, `minRadius`, `maxRadius` | confine the centre to a sector as seen from `around` (default the territory centre): `dir` a compass word `N NE E SE S SW W NW` (= 270 315 0 45 90 135 180 225 degrees, clockwise on screen, 0 = east) or an angle, `spread` the half-width in degrees (40), the radii in world units |
| `within` | a ShapeSpec for the centre of this camp (intersected with the op's `within`) |
| `at` | PIN: the camp's centroid is this point (to within a unit: the outline has whole-number vertices); the camp is checked against the rules (not searched for a position): `OPS-022` when no outline satisfies them there; the rules include `edgeMargin` (default 150), so a pin close to the territory edge needs a lower `edgeMargin` |
| `size`, `family` | override the op's size range / pin the family |

## Camps never move

Re-applying the batch keeps every camp that is already there, exactly: the zone of the previous incarnation with the same name is reused (`ctx.previous`), whatever the seed, the other camps or the world above now say.
A camp changes only
- **by hand**: `shape.move`, `shape.set`, ... on it (the next apply keeps it where you put it),
- **by a pin**: a changed `at` places that camp again (an unchanged `at` keeps it),
- **by `reroll`**: `"reroll": true` places every camp again, `"reroll": ["Ashen Camp East"]` only those; the search is deterministic, so another op `seed` (or batch seed) gives another result.

**A batch file is therefore not a faithful record of where camps ended up**: the placement is a search over the world as it was when the camp was first made, and it never repeats. Replaying the same batch on a FRESH map
can give other positions. To make the file replay exactly: place the camps with `within` / `dir`, look at them, then pin each one with `"at": [x, y]` = its centroid (`query <map> names`) and run ONE apply with `"reroll": true`
(pinning an already placed camp keeps its OLD outline, which a fresh pin would not reproduce), then remove `reroll`. `families` (a list of outline families, op level) restricts the outlines; `size` and `family` (one family) go
inside each camp entry: `"camps": [{ "name": "Den", "family": "peanut", "size": [320, 380] }]` with `"families": ["peanut", "jagged"]` on the op.

A kept camp is only CHECKED: when it now breaks a rule (a wall was added on it, the world above changed) the apply says `OPS-175` with the broken rules and leaves it alone. A new camp in the list is placed around the kept ones
(they count for spacing and variety); a camp removed from the list is dropped (`OPS-013` unless `confirmRename: true`, as for any contract name: update the Google Sheet rows and tests that use it).

## Search

Deterministic: attempt a of camp "x" draws from its own stream (`camp:x:a`) of the op, so adding a camp or an avoid item never changes the attempts of the others. Per attempt: a centre, a family (a family not used yet first), a size,
the outline; the cheap rules first (centre, margins, spacing, area, variety), the expensive ones last (cover, free room: they need the compiled walkable world of the map as the op sees it, built once per op). Up to `candidates` feasible
positions are collected (default 6) and the one **farthest from the other camps** wins (then the least cover, then the earliest attempt). `maxAttempts` (default 800 per camp, 300 for a pinned one) bounds the work.
No position is `OPS-022` with the rejection counts (`spacing:468 outside:209 edge:123 @hamlet-walls:60 variety:12`) and the rule to relax: the biggest count is the bottleneck.
Measured: three camps on a 4000 x 4000 blob territory in 150 to 500 ms; with 450 obstacles about 0.2 to 0.8 s.

## Tree, ids, references, paint

The op's feature is a container; every camp is a part named after its slug (the name in lower case with dashes, at most 32 characters):

```
camps                              the feature (as)
camps~ashen-camp-north             the zone of the camp (role camp)
camps~ashen-camp-north~halo        ground gradient around the outline (role halo)
camps~ashen-camp-north~clearing    ground gradient inside the outline (role patch)
```

`shape.move "@camps"` moves every camp with its paint; `{"tag": "camps~ashen-camp-north"}` one camp with its paint. Ids come from the part's own stream: adding a camp never re-labels the others.
Use `"@Ashen Camp North.centroid"` (the exact zone name) for the exact centre of a camp; `"@camps.camp"` is the zone of every camp (the role).
`paint.halo`: `{ palette, width (90), steps, maxDeltaE, ragged, name }`, a fill gradient (see `README.paint.md`) of the outline grown by `width`, from the surrounding ground (palette[0], outer edge) to the camp ground at the outline.
`paint.clearing`: `{ palette, depth, steps, maxDeltaE, ragged, name }` inside the outline (default depth 30% of the camp's breadth). Both clip to the territory
(`details.paint.colorZonesCreated`; a halo is about 6 to 8 bands, a clearing about 3 to 5).
The bands are NESTED discs (each smaller band is painted over the middle of the one before; see `README.paint.md`, "Nested or disjoint"): the overdraw is deliberate and validation does not report it
(`cz.partly_shadowed` / `cz.fully_shadowed` skip the halo and clearing bands).

## Result

Summary: `3 camp(s): 0 kept, 3 placed: Ashen Camp North [square 321 across at -202,-1420]; ...`. `details`: `camps` (per camp: `name slug zone family at across area compactness cover free kept pinned attempts rejected`, and `broken`,
`halo`, `clearing` when they apply), `pairs` (centre distance and silhouette distance of every pair), `kept placed rules avoid paint`. Nothing in the result is a timing: the same input gives the same bytes.
`roles`: `camp`, `halo`, `patch`.

## A runnable batch

```json
{ "version": 1, "map": "demo", "label": "camps example", "seed": 7, "ops": [
  { "op": "colorZone.add", "as": "wash", "shape": { "type": "territory" }, "color": "#6f8a45" },
  { "op": "spawn.set", "as": "spawn", "at": [0, 1500] },
  { "op": "rect.add", "as": "ruin", "name": "Ruin", "cx": -300, "cy": -400, "w": 260, "h": 40, "color": "#7b7468", "kind": "Wall" },
  { "op": "camp.place", "as": "camps", "size": [300, 450], "spacing": 600, "edgeMargin": 250, "camps": ["Ashen Camp North", { "name": "Ashen Camp East", "dir": "E" }, "Ashen Camp West"],
    "avoid": [ { "ref": "@ruin", "margin": 300 }, { "select": { "kind": "point" }, "margin": 500 } ],
    "paint": { "halo": { "palette": ["#6f8a45", "#5a4d33"], "width": 100 }, "clearing": { "palette": ["#5a4d33", "#7a5b36"] } },
    "order": { "above": "@wash" } }
] }
```

Applying it again changes nothing (`OPS-112`): the camps stay where they are.

## Diagnostic codes

| code | level | meaning |
|---|---|---|
| `OPS-022` | error | `camp.place` found no position for a camp: the rejection counts and the rule to relax are in the message and the hint |
| `OPS-175` | warn | a camp that was kept where it is now breaks a rule (cover, clearance, spacing, silhouette, free room, centroid): reroll it, pin it, or move what it clashes with |
| `OPS-176` | error | the request cannot work: a camp name twice, a direction or `within` that leaves no room, a pinned camp outside the territory, an unknown camp in `reroll` |
| `OPS-177` | warn | the paint of a camp could not be built (the area is too small for the gradient, or it lies outside the territory) |

The gradients of `paint` raise the codes of `README.paint.md` (`OPS-170` banding, `OPS-171` clipped, `OPS-172` fewer bands than asked, `OPS-173` contour too big).
Also seen: `OPS-010` (a zone or point of this name exists that this op did not make), `OPS-013` (a camp name would be dropped), `OPS-112` (nothing changed), `OPS-017` (no territory).
