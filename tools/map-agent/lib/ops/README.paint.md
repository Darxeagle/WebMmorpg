# Ops: paint (README.paint.md)

Read `README.md` first (batches, `as`, replace-by-tag, references, `order`). This file documents the two paint ops: `paint.rings` (a smooth gradient made of
concentric bands) and `paint.patches` (a patchwork biome of close tones with organic borders). Both only make **colour zones**: ground colour as data, no
obstacles, no props.

Why they exist: the game client draws every colour zone as a flat vector polygon in painter order (no texture, no blending), so a gradient IS a stack of
bands, and a biome is a mosaic of flat regions. Doing that by hand cost the pilot map about 180 ops; one `paint.rings` and one `paint.patches` replace them.

## Batch order (read this once)

An op sees only what is ABOVE it in the batch, and a colour zone is painted over everything made before it. So:

1. the ground wash (`colorZone.add` with `{"type":"territory"}`), then the biomes (`paint.patches`, each with `order` above the wash when the batch is re-applied on a map that already holds other paint;
   **`above` ops stack in reverse**: three biomes all `above @wash` end up wash < third < second < first, so chain them to get the order you wrote: `forest` above `@wash`, `grass` above `@forest`, `scorch` above `@grass`),
2. gradients that sit on top of the biomes (`paint.rings` fill: scorched earth, halos),
3. the rim haze of the territory last (`paint.rings` with `mode: "rim"`: a LIGHT haze, lighter outward, `["#7f8c58", "#aaab7d"]`, that melts the map into the paper), so it covers everything below it.

A biome patch painted before a rim (or a camp) that covers it completely is wasted (validation says `cz.fully_shadowed`): give `paint.patches` an `inset` of the rim depth to keep the biome out of the rim,
and make biomes AFTER the camps and roads they must keep clear of (`order: {"above": "@wash"}` puts them below the camps' paint again), with `accents.avoid` for the blobs. For heavier scattering (density noise, several templates) use `scatter` with a `colorZone` template.
A biome that lies under ground painted later (the hamlet's ground, a river bank, a camp) is partly wasted: cut it out with `exclude` (`"exclude": ["@ashen", { "ref": "@camps", "margin": 20 }]`; the accents stay out of the hole as well), and let it run a few units under that ground with a negative margin (`{ "ref": "@ashen", "margin": -8 }`: no hairline of the wash shows along the edge, and no long thin strip is left to become a sliver). `exclude` is also on `colorZone.add` and `polygon.add`; it replaces the hand-built `boolean difference` specs.
Applying a paint op again replaces its feature in place (same ids, same painter slot); `order` re-places it on every run.

## `paint.rings`

```json
{ "op": "paint.rings", "as": "rim", "name": "Rim shade {n}", "area": { "type": "territory" }, "mode": "rim", "palette": ["#7f8c58", "#aaab7d"], "depth": 220, "ragged": { "amp": 16, "scale": 100, "seed": 3 } }
```

| parameter | default | meaning |
|---|---|---|
| `area` | required | the shape to shade (any ShapeSpec: an `ellipse`, `{"type":"territory"}`, an `offset` of a camp outline, a `ref`) |
| `mode` | `fill` | `fill`: bands from the outline to the centre. `rim`: bands from the edge inwards |
| `palette` | required | two to eight anchor colours in PAINTER order; the tool ramps between them evenly in OKLab |
| `steps` | `"auto"` | `"auto"`: the fewest bands (4 to 12) whose neighbouring colour steps stay below `maxDeltaE`; or a whole number 2 to 24 |
| `depth` / `step` | step 30 | `depth` = the whole gradient (band width = depth / bands), `step` = the width of one band (at least 12); at most one of them |
| `maxDeltaE` | 4 | the largest allowed colour step between two bands (100 x OKLab distance; about 1 is just visible, 4 reads as one gradient) |
| `ragged` | none | `{ amp, scale, octaves, seed }`: organic contour lines (the same noise displaces every contour, so neighbours run side by side) |
| `clip` | `true` | cut the area at the territory edge first (ground painted outside is never seen) |
| `feather`, `edge` | none | optional watercolour-edge tuning of every band: `feather` softness in px 0..255 (0 = crisp), `edge` strength of the dark edge pigment 0..1.2; left out, the client picks them from the colour (`query <map> palette`, section "Ground colour" below) |
| `height`, `zoneOrder` | none | optional relief of every band: `height` in cm -2000..2000 (> 0 raised, < 0 sunken), `zoneOrder` integer -1000..1000 (the paint-order tie-breaker of zones of one height, stored as the zone's `order`); see "Relief" below |
| `name` | none | name of the colour zones; `{n}` is the band number from 1 |
| `extra`, `order`, `parent`, `as`, `seed` | | as on every creating op |

**`fill`.** Band k is ring k (the area shrunk by k x band width) minus the next ring; the last band is the whole innermost ring. `palette[0]` sits at the outline and the last colour at the centre.
Use it for a halo of ground around a camp (`area: {"type":"offset","of":"@Camp.outline","delta":90}`), scorched earth, a pool of light. A ring that vanishes ends the sequence (info `OPS-172`).
**`rim`.** The last band is a strip of one band width at the edge; band 0 is the wide inner side. `palette[0]` is the inner side, the last colour at the edge. Use it for edge shading of the territory or a cliff foot.
The outer boundary of a rim is never roughened: it stays flush with the edge of `area`.

**Nested or disjoint.** A `fill` is built as NESTED discs by default: band k is the whole ring k (no hole, ONE colour zone) and the next, smaller band is painted over its middle, so the colours show
as an outer ring of each disc. That is deliberate (it needs the fewest colour zones and has no seam); only a fill whose outer rings would show less than 6% of themselves is built as disjoint annuli
(`details.form` says `nested` or `annuli`). A `rim` is always disjoint annuli: every band reaches 3 units under the next one, so no hairline of the colour below shows between two bands. Either way
the overdraw is the tool's own output, so validation does not report it: the bands (roles `halo`, `rim`, and `deep` for water depth) are never `cz.partly_shadowed` / `cz.fully_shadowed`, and
neither is a zone hidden by a later zone of the SAME generated feature. Paint you made by hand (`colorZone.add`, no role) and the cells of `paint.patches` that lie under ANOTHER feature are still judged.
A thin shape keeps only the bands that exist; the others are skipped (info `OPS-172`).
Every emitted piece has at most 240 vertices (a territory-sized rim is cut into a few pieces), integer coordinates, no holes.

Result. Summary: `rim: 5 band(s) 44 wide, colours #7f8c58..#aaab7d, max step dE 2.9, 10 colour zone(s)`. `details`: `mode bands bandWidth depth auto colors maxStepDeltaE colorZonesCreated colorZonesOnMap list`
(per band: colour, zones, area). A rim of a whole territory is 5 to 8 bands (the tool picks the count from the colour distance) in 1 to 2 pieces each, a camp halo about 6.
Roles: `rim` (mode rim), `halo` (mode fill): `{ "tag": "rim", "has": { "role": "rim" } }`.

## `paint.patches`

```json
{ "op": "paint.patches", "as": "forest", "name": "Forest floor {n}", "area": { "type": "ellipse", "cx": 700, "cy": -600, "rx": 1000, "ry": 700 }, "palette": ["#2f3a22", "#364529", "#2a361e"], "cell": [220, 380], "accents": { "count": 30, "tone": "darker" }, "order": { "above": "@wash" } }
```

| parameter | default | meaning |
|---|---|---|
| `area` | required | where the biome lies; use `{"type":"ragged","of":...}` for an organic edge |
| `palette` | required | two to eight tones (three or four close tones read best), in the order they should flow into each other |
| `cell` | `[220, 380]` | the spacing of the patches: cell size range, the mean of the two is used; enlarged automatically above 400 cells (info `OPS-174`) |
| `mix` | | `{ scale, jitter, seed }`: how the tones are spread (`scale` default 2.2 cells; `jitter` 0 = smooth drifts, 1 = salt and pepper, default 0.25) |
| `warp` | | `{ amp, scale, seed }`: the wobble of the borders (`amp` default 0.27 cells, `scale` 0.7 cells) |
| `merge` | `true` | unite the cells of one tone into few colour zones; `false` keeps one zone per cell |
| `minArea` | 300 | pieces smaller than this are dropped as dust |
| `minWidth` | 10 | pieces thinner than this everywhere are dropped as slivers (the hairline strips a boolean difference of two almost coincident outlines leaves; the validator's `cz.sliver` would report them). 0 keeps every piece. `details.dropped` = `{ dust, slivers }` |
| `exclude` | none | cut things out of the area first: the grammar of `avoid` (`"@hamlet"`, `{ "ref": "@camps", "margin": 40 }`, a class word ...), see `README.md`; the accents stay out of them too |
| `accents` | none | `{ count, size, shift, tone, roughness, avoid, name, feather, edge, height, zoneOrder }`: lighter / darker blobs on top, the child feature `<as>~accents`; `avoid` (grammar of `README.scatter.md`, default margin 40) keeps them clear of what exists above the op, e.g. `[{ "class": "zones", "margin": 140 }]` for camps |
| `feather`, `edge` | none | optional watercolour-edge tuning of every patch zone (`feather` px 0..255, `edge` 0..1.2); the accents take their own inside `accents` (`accents.feather`, `accents.edge`; left out they get none). Left out, the client picks them from the colour, see "Ground colour" below |
| `height`, `zoneOrder` | none | optional relief of every patch zone (`height` cm -2000..2000, `zoneOrder` integer -1000..1000, stored as `order`); the accents take their own inside `accents` (`accents.height`, `accents.zoneOrder`; left out they get none); see "Relief" below |
| `inset` | 0 | keep the biome (patches and accents) this far inside the territory edge, e.g. the depth of a rim that is shaded later |
| `clip`, `name`, `extra`, `order`, `as`, `seed` | | as in `paint.rings` |

How it works: sites by dart throwing (at least 0.8 x cell apart), exact Voronoi cells (own half-plane clipping, `geom/halfplane.js`), every cell edge densified in a canonical direction and moved by a smooth
vector domain warp (a continuous function of position, so two neighbours that share an edge keep sharing it: no gaps, no overlaps), one tone per cell from a smooth noise field read at its site (neighbouring cells get
neighbouring tones; every tone is used about equally often), the cells of one tone united and clipped to the area. The patches of one op never overlap each other.
`accents`: each blob is a darker or lighter version (`shift`, OKLab lightness, default 0.05 = a gentle but visible accent) of the tone under it; `tone` is `both`, `darker` or `lighter`.

Result. Summary: `23 cells -> 9 colour zone(s) in 3 tone(s), 20 accent blob(s)`. `details`: `cells cellSize enlarged tones tonesUsed colorZonesCreated patches accents colorZonesOnMap clipped`.
A 4000 x 4000 map with three biomes, a rim and some scatter is about 60 to 250 colour zones. Roles: `patch` (patches and accents).

### Seeds

Precedence as everywhere (R2 plumbing): `warp.seed` / `mix.seed` / `ragged.seed` pin that part ABSOLUTELY (independent of the batch and op seeds, so two ops with the same `ragged.seed` get the same contour);
the op `seed` re-rolls only this op; the batch `seed` re-rolls everything unseeded. Ids never depend on seeds: re-rolling moves geometry in place.

## A runnable batch

```json
{ "version": 1, "map": "demo", "label": "paint example", "seed": 7, "ops": [
  { "op": "colorZone.add", "as": "wash", "shape": { "type": "territory" }, "color": "#6f8a45", "name": "Ground wash" },
  { "op": "paint.patches", "as": "meadow", "area": { "type": "ellipse", "cx": -500, "cy": 900, "rx": 1100, "ry": 600 }, "palette": ["#7d9a4d", "#759448", "#6c8a44", "#86a257"], "accents": { "count": 12, "shift": 0.04 }, "order": { "above": "@wash" } },
  { "op": "paint.rings", "as": "scorch", "area": { "type": "ellipse", "cx": 0, "cy": 100, "rx": 330, "ry": 280 }, "palette": ["#6f8a45", "#4a3f35", "#2d2723"], "depth": 200, "ragged": { "amp": 12, "scale": 70 } },
  { "op": "paint.rings", "as": "rim", "name": "Rim shade {n}", "area": { "type": "territory" }, "mode": "rim", "palette": ["#7f8c58", "#aaab7d"], "depth": 220, "ragged": { "amp": 16, "scale": 100, "seed": 3 } }
] }
```

Applying it again changes nothing (`OPS-112`). Camps dress their own ground with the same gradient code: see `README.camps.md` (`paint.halo`, `paint.clearing`).

## Worked example: local ground, biome patches, `exclude`, chained orders

A place with its own ground (a yard of packed earth) inside two biomes, ended by the rim haze, with no `cz.fully_shadowed` and no `cz.partly_shadowed`:

```json
{ "version": 1, "map": "demo", "label": "local ground and biomes", "seed": 7, "prune": true, "ops": [
  { "op": "look.set", "look": "parchment" },
  { "op": "colorZone.add", "as": "wash", "name": "Ground wash", "shape": { "type": "territory" }, "color": "#7a8a52" },
  { "op": "colorZone.add", "as": "yard", "name": "Yard ground", "shape": { "type": "roundedRect", "cx": 0, "cy": 500, "w": 520, "h": 360, "radius": 60 }, "color": "#8d7f58", "order": { "above": "@wash" } },
  { "op": "paint.patches", "as": "olive", "name": "Olive patch {n}", "area": { "type": "ellipse", "cx": -900, "cy": 500, "rx": 1000, "ry": 700 }, "palette": ["#6f8148", "#778a4e", "#697b44"],
    "accents": { "count": 10, "shift": 0.04 }, "exclude": [{ "ref": "@yard", "margin": -8 }], "inset": 160, "order": { "above": "@wash" } },
  { "op": "paint.patches", "as": "khaki", "name": "Khaki patch {n}", "area": { "type": "ellipse", "cx": 1000, "cy": -300, "rx": 1000, "ry": 800 }, "palette": ["#8c8f5a", "#948f5c", "#86895a"],
    "accents": { "count": 10, "shift": 0.04 }, "exclude": [{ "ref": "@yard", "margin": -8 }, { "ref": "@olive", "margin": -8 }], "inset": 160, "order": { "above": "@wash" } },
  { "op": "spawn.set", "at": [0, 1100] },
  { "op": "paint.rings", "as": "haze", "name": "Rim haze {n}", "area": { "type": "territory" }, "mode": "rim", "palette": ["#7f8c58", "#aaab7d"], "depth": 160 }
] }
```

How it reads:

- **Local ground first.** `yard` is made before the biomes, so the biomes can name it in `exclude`. Written `above @wash` it lands directly above the wash.
- **Every op `above @wash` stacks in reverse**: the op written FIRST ends up on top (yard over olive over khaki). So a patch written later may run a few units UNDER an earlier one: `"margin": -8` in `exclude` cuts the hole 8 units smaller than the earlier shape, and no hairline of the wash shows along the edge. The accents of a patch stay out of its holes too, so none of them lies under later paint. For the opposite stacking chain the orders, as under "Batch order" above.
- **Rim last.** The rim haze is written without `order` after everything, and the patches carry `inset` of about the haze depth (`inset: 160`, haze `depth: 160`), so no patch hides completely under the rim.
- **The check.** `validate --strict` after this batch: 0 errors, 0 warnings. A `cz.fully_shadowed` warning names the zone that lies completely under later paint: cut the later shape out of it with `exclude`, or move it above.

## Ground colour

A ground zone is a polygon and a colour (no materials, no textures). `paint.patches` takes its tones as `palette` and `paint.rings` its gradient anchors as `palette`
(both required); the other ops that make colour zones are `colorZone.add`, `road.add`, `road.route` (all take a required `color`) and the `colorZone` templates of `scatter`;
`shape.set` with `fields.color` recolours existing zones (a family at once with `nameMatch`). `query <map> palette` lists the named colours of
`shared/maps/ground_palette.json` (a menu: any hex colour is allowed). Several shades of one ground are the palette of a patchwork: `paint.patches` mosaics them. A `material`
param is refused ("materials are gone: use `color`").

**The edge of a zone.** Every ground zone is painted with a watercolour edge: soft, with a darker pigment pooled along it. Two OPTIONAL numbers tune it per zone: `feather` (px, 0..255: the softness / bleed width of the edge, 0 = a crisp edge) and `edge` (0..1.2: the strength of the dark pigment along the edge, about 1 is the strong edge of a road). Leave them out and the client picks them from the zone's colour (the numbers of the nearest palette colour). They are params of `colorZone.add`, `road.add`, `road.route`, `paint.patches` (also `accents.feather` / `accents.edge`), `paint.rings` (every band), the `colorZone` templates of `scatter` (`feather` / `edge` next to `color`) and `fields.feather` / `fields.edge` of `shape.set` (`null` removes them). A value out of range is the usual parameter error (`feather: expected number <= 255`); the validator reports a stored one that is out of range (`cz.edge_range`, `VAL-174`). `query <map> palette` lists the recommended `feather`, `edge` and a line of `shade` advice per colour. The composite ops that paint ground without taking per-zone params (settlement ground, plaza, streets, lakes, rivers, camp paint) take none: tune their zones afterwards with `shape.set`, selecting by name, `tag` or `has: {"role": "street"}`.

**Relief of a zone.** Two more OPTIONAL numbers give a ground zone height, on the same ops as `feather` / `edge`: `height` (cm, -2000..2000, default 0) and `zoneOrder` (integer -1000..1000, default 0; stored as the zone field `order`, because the op param `order` is the painter-list slot). `height` > 0 raises the zone (a rock field 200-400, a cliff 600-1000): the client casts a shadow of the blob's own shape on the lower ground to its south-east; `height` < 0 sinks it (a descent, a pit, the sea -150..-300): it is shaded inside on the side towards the light (upper-left). Zones are painted by `height` ascending, then `order` ascending, then the position in the list; `zoneOrder` resolves which of two zones of one height lies on top. Zones with the same colour, `feather`, `edge`, `height` and `order` merge into one watercolour region. `shape.set` takes `fields.height` / `fields.order` (`null` removes them); a value out of range is a parameter error and `validate` reports a stored one (`cz.edge_range`). The compiled client file carries `height` / `order` only when non-zero.

## Diagnostic codes

| code | level | meaning |
|---|---|---|
| `OPS-170` | warn | a gradient has a colour step above `maxDeltaE`: the bands will show as stripes (raise `steps`, bring the anchors closer, or raise `maxDeltaE` for contour bands on purpose) |
| `OPS-171` | info | a paint area reached beyond the territory and was clipped to it (`clip: false` keeps it); not raised when `paint.patches` sets `inset`, which clips on purpose |
| `OPS-172` | info | a gradient has fewer bands than the colours asked for (the shape is smaller than the gradient is deep, or the bands would be narrower than 12 units) |
| `OPS-173` | warn | the `ragged.amp` is as large as the band width: neighbouring contours may pinch or touch |
| `OPS-174` | info | `paint.patches` made its cells larger than asked to stay under 400 cells |

Also seen from these ops: `OPS-008` (the area lies completely outside the territory with `clip` on, or a shape resolves to nothing), `OPS-112` (nothing changed).
