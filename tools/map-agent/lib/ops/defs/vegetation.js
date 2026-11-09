// `forest.add` and `bushes.add`: the vegetation ops, one thin wrapper over `polygon.add` per row of the editor core table VEGETATION_KINDS (model/vegetation.js, reached
// through the bridge: the one place the labels, the role words and the flags of the kinds are spelled). Each makes obstacle polygon(s) whose kind is exactly the label of
// its row, stamps the role word of the row (`forest`, `bushes`) and stores the obstacle flags the row says the kind carries. Everything else is the shape ops'
// machinery: any ShapeSpec, holes split into pieces, the territory policy ("clip" cuts the polygon to the territory), `exclude`, `order`, `as`, `parent`.
//
//   - forest.add: a forest massif. No flags: it blocks walking and shots. The flags are not offered (`shape.set` can still set them, validate warns, `forest.flags`).
//   - bushes.add: a thicket of small bushes you walk and shoot through. It STORES `passable: true` and `shootThrough: true` on every polygon it makes, so the one compile
//     rule for obstacle flags makes it block nothing (not in the navmesh, not in the sight layer; the server code is unchanged). Without the flags a Bushes polygon
//     would block like a wall (validate warns, `bushes.flags`). The flags are not offered as parameters either.
//
// What the label means is decided by the compile (CONTRACTS.md, "Vegetation"), not here: the polygon is NOT in the drawn walls, and the client file gets it in the key of
// its kind (`forests`, `bushes`; the union of the visible ones), where the CLIENT draws it (a forest as a wash with an outline and a shadow, bushes as their ground patch). The ops place no plants and have no plant parameters.
//
// Move, rotate, duplicate, delete and `shape.set` already work on any obstacle polygon, so vegetation needs no ops of its own for them.
//
// Documented in ../README.forest.md.

import { VEGETATION_KINDS, FOREST_KIND, BUSHES_KIND } from '../../bridge/editorBridge.js';
import { area } from '../../geom/poly.js';
import * as P from '../params.js';
import { excludeParam, subtractExcluded } from '../placement/exclude.js';

/** The colour of a forest when none is given: a dark woodland green. */
export const FOREST_COLOR = '#2b4725';
/** The default name pattern of a forest; `{n}` numbers the pieces of one op from 1. */
export const FOREST_NAME = 'Forest {n}';
/** The colour of a thicket when none is given: a mid bush green. The client's MapModel.BUSHES_DEFAULT_COLOR (clientGodot/src/model/map_model.gd) must be the same colour: tests/ops/bushes.test.js pins both. */
export const BUSHES_COLOR = '#3a6529';
/** The default name pattern of a thicket. */
export const BUSHES_NAME = 'Bushes {n}';

/**
 * One adding op of the family.
 * @param {{ op: string, kind: string, color: string, name: string, summary: string, description: string, shapeDoc: string, nameDoc: string, colorDoc: string, example: object }} spec
 */
function addOp({ op, kind, color: defaultColor, name: defaultName, summary, description, shapeDoc, nameDoc, colorDoc, example }) {
  const row = VEGETATION_KINDS[kind];
  const flags = Object.fromEntries(Object.entries(row.flags).filter(([, on]) => on).map(([flag]) => [flag, true])); // only true is stored
  return {
    name: op,
    kind: 'create',
    summary,
    description,
    params: {
      shape: P.shapeSpec(shapeDoc, { required: true }),
      name: P.name(`${nameDoc}; with {n} each piece gets its number from 1 (default "${defaultName}").`),
      color: P.color(`${colorDoc} (default ${defaultColor}). Overlapping polygons of the same kind merge and take the colour of the largest.`),
      exclude: excludeParam('the shape'),
      extra: P.extra,
      order: P.order,
    },
    roles: [row.word],
    example,
    run(ctx, p) {
      const { region, cut } = subtractExcluded(ctx, ctx.shape(p.shape, 'shape'), p.exclude, 'exclude');
      const made = ctx.emit.polygons(region, { as: 'polygon', color: p.color ?? defaultColor, kind: row.kind, flags, extra: { ...p.extra, role: row.word }, rel: 'shape' });
      const pattern = p.name ?? defaultName;
      made.forEach((shape, k) => {
        shape.name = P.applyName(pattern, k + 1);
      });
      const total = Math.round(made.reduce((sum, shape) => sum + area(shape.points), 0));
      return { summary: `made ${made.length} ${row.word} polygon(s), ${total} square units`, details: { [row.key]: made.length, area: total, ...(cut ? { exclude: cut } : {}) } };
    },
  };
}

export const vegetationOps = [
  addOp({
    op: 'forest.add',
    kind: FOREST_KIND,
    color: FOREST_COLOR,
    name: FOREST_NAME,
    summary: 'Add a forest massif: an impassable obstacle polygon (it blocks walking and shots) that the game draws as one calm wash in the forest colour with a thin outline and a long shadow.',
    description:
      'The shape may be any ShapeSpec (blob, massif, ragged, edgeBand, offset, boolean, points ...; the same as polygon.add). The result is obstacle polygon(s) with the kind "Forest": the compile keeps them out of the drawn walls and writes them to the client file as forests (overlapping forests merge into one massif, holes in it are filled), ' +
      'and the CLIENT draws them as one wash with an outline and a shadow, so there are no trees to place or count here. A forest blocks walking and shots like any obstacle; it cannot be made passable here (shape.set can, validate warns). ' +
      'A forest thinner than about 36 units shows no trees (validate: forest.thin). A shape with holes is split into hole-free pieces; "name" may carry {n}, the number of the piece from 1 (default "Forest {n}"). Use territory "clip" in the batch header for a belt along the territory edge. ' +
      'For a thicket of small bushes you can walk and shoot through use bushes.add.',
    shapeDoc: 'The area of the forest (ShapeSpec): blob, massif, ragged, edgeBand, offset, boolean, points, ref ...',
    nameDoc: 'Name of the forest',
    colorDoc: 'The forest colour (the look picks the green of the wash it draws)',
    example: { op: 'forest.add', as: 'north-wood', name: 'North Wood', shape: { type: 'blob', cx: -600, cy: -400, rx: 400, ry: 250, roughness: 0.25 } },
  }),
  addOp({
    op: 'bushes.add',
    kind: BUSHES_KIND,
    color: BUSHES_COLOR,
    name: BUSHES_NAME,
    summary: 'Add a thicket of small bushes: a passable, shoot-through obstacle polygon (it blocks neither walking nor shots) that the game draws as its ground patch: a calm tint of its colour, no line, no shadow.',
    description:
      'The shape may be any ShapeSpec (blob, massif, ragged, edgeBand, offset, boolean, points ...; the same as polygon.add). The result is obstacle polygon(s) with the kind "Bushes" that carry passable and shootThrough (the op stores both), so the thicket blocks nothing: players and monsters walk through it and shots and sight pass. ' +
      'The compile keeps it out of the drawn walls and writes it to the client file as bushes (overlapping thickets merge into one, holes in it are filled), and the CLIENT draws it as its ground patch (a calm tint of the colour with a soft edge; no line, no shadow, no bush marks), so there is nothing to place or count here and no size is too small. ' +
      'A shape with holes is split into hole-free pieces; "name" may carry {n}, the number of the piece from 1 (default "Bushes {n}"). The flags are not parameters: a Bushes polygon without them would block like a wall (validate: bushes.flags). ' +
      'For a dense wall of trees that blocks use forest.add; for a single bush or a few use decor.add.',
    shapeDoc: 'The area of the thicket (ShapeSpec): blob, massif, ragged, edgeBand, offset, boolean, points, ref ...',
    nameDoc: 'Name of the thicket',
    colorDoc: 'The thicket colour: it tints the ground patch of the thicket',
    example: { op: 'bushes.add', as: 'meadow-thicket', name: 'Meadow Thicket', shape: { type: 'blob', cx: 500, cy: 300, rx: 220, ry: 140, roughness: 0.3 } },
  }),
];
