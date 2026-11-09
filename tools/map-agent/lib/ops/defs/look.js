// The ops of the parchment look that are not a parameter of an older op: `hole.add` (a cut-out in the drawn masses: a door, a room, a courtyard, a pond) and
// `look.set` (the map-level `look`). The heightCm / depthCm / drawnOnly params of the older ops are in params.js (obstacleLook) and lookFlags.js.
//
// A Hole is an obstacle polygon of kind "Hole" that is ALWAYS drawn-only (passable + shootThrough, DECISIONS D4): the server never sees it, no blocker list regards it,
// and the client cuts it out of the masses taller than its floor and paints its floor (its colour) at level `depthCm` (measured up from the ground). `look.set` writes the map-level `look`
// through the normal op machinery, so history, undo, redo, dry run and the diff all see it.
//
// Documented in ../README.look.md.

import { toRegion } from '../../geom/poly.js';
import { booleanRegions } from '../../geom/clip.js';
import { isDrawnMass } from '../../doc/shapes.js';
import { HOLE_KIND, HOLE_ROLES, LOOK_IDS, DEPTH_RANGE, isKnownLook, drawnOnlyFlags } from '../../kernel/look.js';
import { LOOK_CODES } from '../codes.look.js';
import { checkDrawnVertices } from '../lookFlags.js';
import * as P from '../params.js';

/** The drawn masses visible at this op, as polygons: every obstacle the look draws as a mass (doc/shapes.js isDrawnMass: a floor, a Hole and a plant are not). */
function massPolygons(ctx) {
  const out = [];
  for (const s of ctx.shapeViews()) {
    if (s.layer !== 'obstacle' || !isDrawnMass(s.raw)) continue;
    if (s.kind === 'grid') out.push(...(s.wallPolygons ?? []));
    else if (s.polygon) out.push(s.polygon);
  }
  return out;
}

export const lookOps = [
  {
    name: 'hole.add',
    kind: 'create',
    summary: 'Add a cut-out (kind Hole) in the drawn masses of the parchment look: a doorway, a room floor, a courtyard, a pond, a window recess. Drawn only, it blocks nobody.',
    description:
      'The shape may be any ShapeSpec (the same as polygon.add; a shape with holes is split into hole-free pieces). The result is obstacle polygon(s) with the kind "Hole" that carry passable and shootThrough (the op stores both: a Hole never reaches the server file and no ' +
      'walkability or sight check sees it). The client cuts the hole out of every mass below it (an obstacle earlier in the painter order) and paints the hole\'s floor in its colour; `depthCm` is the level of the floor measured UP from the ground (0 = at ground level, +200 = a floor 2 m above it, ' +
      '-150 = a pit 1.5 m below); a hole has no height. Put the hole AFTER the masses it cuts (the batch order is the painter order, `order` moves it). `role` names what the hole is for (door | room | recess | window | yard); a role makes it reachable as "@name.door". ' +
      'A hole that lies over no drawn mass is only a painted floor and says so (info OPS-192). A hole over a COLLISION obstacle that nothing draws still blocks: a doorway needs the wall that blocks to be gone too (an invisible collision wall plus a drawn mass with the doorway cut out of it).',
    roles: [...HOLE_ROLES],
    orderKinds: ['polygon'],
    params: {
      shape: P.shapeSpec('The area of the cut-out (ShapeSpec): points, rect, regular, ellipse, blob, roundedRect, strip, offset, boolean, ref, circle, contour ...', { required: true }),
      depthCm: { type: 'integer', min: DEPTH_RANGE.min, max: DEPTH_RANGE.max, default: 0, description: `The level of the floor of the hole above the ground in whole centimetres, ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max} (default 0 = at ground level, +200 = a floor 2 m above it, negative = a pit: -150 is 1.5 m deep).` },
      color: P.color('The floor colour of the hole (a door sill, a courtyard paving). Leave it out for the look\'s own floor colour.'),
      name: P.name('Name of the hole.'),
      role: { type: 'string', enum: [...HOLE_ROLES], description: 'What the hole is for: door | room | recess | window | yard. It becomes the role of the shape ("@name.door") and nothing else.' },
      extra: P.extra,
      order: P.order,
    },
    example: { op: 'hole.add', as: 'cellar-door', name: 'Cellar Door', depthCm: 0, role: 'door', shape: { type: 'rect', cx: 0, cy: -300, w: 60, h: 40 } },
    run(ctx, p) {
      const region = ctx.shape(p.shape, 'shape');
      const masses = massPolygons(ctx);
      const made = ctx.emit.polygons(region, {
        as: 'polygon',
        name: p.name,
        color: p.color,
        kind: HOLE_KIND,
        extra: { ...(p.extra ?? {}), ...(p.role !== undefined ? { role: p.role } : {}) },
        flags: { ...drawnOnlyFlags(), depthCm: p.depthCm },
        holes: 'split',
        rel: 'shape',
      });
      checkDrawnVertices(ctx, made, 'the hole');
      if (made.length > 0 && !overlapsAny(made, masses)) {
        ctx.warn(LOOK_CODES.I_HOLE_NO_MASS, 'the hole lies over no drawn mass: nothing is cut away, it only paints its own floor', { level: 'info' });
      }
      return { summary: `hole: ${made.length} piece(s), depth ${p.depthCm} cm` };
    },
  },

  {
    name: 'look.set',
    kind: 'set',
    summary: 'Set the look of the map (the map-level key `look`): "parchment", or "" to remove it (a map without a look is parchment too). Undo, redo, dry run and the diff see it.',
    description:
      'The client has ONE look, parchment: every drawn obstacle is a mass with a height (heightCm, or the default of its kind) and a Hole is a cut-out. The key is therefore optional: a map without a `look` (and a stale `default`) is drawn, validated, baked and published as parchment. ' +
      'Stating it is still good practice in the FIRST batch of a new map (`init` does not set it): the compile then writes the look into the client file. An unknown look is OPS-193; "" removes the look (the map stays parchment). Setting the look the map already has changes nothing.',
    params: {
      look: { type: 'string', required: true, maxLength: 40, description: `The look id: ${LOOK_IDS.map((id) => `"${id}"`).join(', ')}; "" removes the look from the map (it is parchment all the same).` },
    },
    example: { op: 'look.set', look: 'parchment' },
    run(ctx, p) {
      if (p.look !== '' && !isKnownLook(p.look)) ctx.fail(LOOK_CODES.E_UNKNOWN_LOOK, `look: "${p.look}" is not a known look`, { hint: `use one of: ${LOOK_IDS.map((id) => `"${id}"`).join(', ')}, or "" to remove the look` });
      const before = ctx.look;
      ctx.model.look = p.look;
      return { summary: before === p.look ? (p.look === '' ? 'the map has no look (unchanged)' : `the map already has the look "${p.look}" (unchanged)`) : p.look === '' ? `look removed (was "${before}")` : `look set to "${p.look}"${before !== '' ? ` (was "${before}")` : ''}` };
    },
  },
];

/** True when any of the made holes overlaps any mass polygon with a positive area. */
function overlapsAny(made, masses) {
  if (masses.length === 0) return false;
  const subject = made.map((s) => toRegion(s.points));
  return booleanRegions('intersect', subject, masses.map((points) => toRegion(points))).length > 0;
}
