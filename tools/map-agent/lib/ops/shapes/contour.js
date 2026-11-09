// ShapeSpec type `contour`: a closed outline chained from straight corners and arcs. Plain geometry (no noise).
//
//   { "type": "contour", "path": [ { "line": [x, y] }, { "arc": { "c": [x, y], "r": 60, "r2": 40, "rot": 0, "from": 180, "to": 270, "step": 9 } }, ... ] }
//
// WORLD units. An element is `{ "line": point }` (a corner) or `{ "arc": { c | at, r, r2?, rot?, from, to, step? } }` (just its curve, from -> to inclusive, with the
// angle rules of `circle`: parametric degrees, 0 = east, 90 = south, signed sweep, at most 360; no `mode` / `inner` here). Consecutive elements are joined by
// straight edges and the last point closes to the first. A rounded rectangle is four quarter arcs; a pointed (ogive) end is two arcs of different centres that
// meet at a point. The ring is clockwise on screen, the budget is that of `circle` (240 vertices after rounding: OPS-165, fewer than 3: OPS-166). A contour that
// crosses itself is not refused here: the emit layer repairs it (and says so with OPS-181 when area is lost). Coordinates stay unrounded.

import { registerShapeType } from '../shapeRegistry.js';
import { toRegion } from '../../geom/poly.js';
import { point } from '../params.js';
import { ARC_STEP, STEP, R, ROT, arcPoints, sweepProblem, finishRing } from './circle.js';
import { num } from './common.js';

const arcElement = {
  type: 'object',
  description: 'An arc of an ellipse, from -> to inclusive; just the curve (no mode, no inner).',
  properties: {
    c: point('Centre as a point (or use "at").'),
    at: point('Centre as a point or "@name" reference (instead of "c").'),
    r: R('Radius in world units (the x radius of an oval).', { required: true }),
    r2: R('The y radius: an oval (default r).'),
    rot: ROT,
    from: num({ required: true, description: 'Start angle in degrees (parametric; 0 = east, 90 = south).' }),
    to: num({ required: true, description: 'End angle in degrees. The sweep to - from is signed, non-zero and at most 360.' }),
    step: STEP,
  },
};

registerShapeType('contour', {
  props: {
    path: {
      type: 'array',
      minItems: 1,
      required: true,
      description: 'The outline, in order: { "line": [x, y] } corners and { "arc": { c | at, r, r2?, rot?, from, to, step? } } curves. Joined by straight edges, closed to the first point.',
      items: {
        type: 'object',
        properties: { line: point('A corner point.'), arc: arcElement },
      },
    },
  },
  check(s, path, errors) {
    s.path.forEach((el, i) => {
      const here = `${path}.path[${i}]`;
      const keys = ['line', 'arc'].filter((k) => el[k] !== undefined);
      if (keys.length !== 1) {
        errors.push({ path: here, message: `an element is { "line": [x, y] } or { "arc": {...} } (got ${keys.length === 0 ? 'neither' : 'both'})` });
        return;
      }
      if (el.arc === undefined) return;
      if ((el.arc.c === undefined) === (el.arc.at === undefined)) errors.push({ path: `${here}.arc`, message: 'give exactly one of "c", "at" (the centre of the arc)' });
      const problem = sweepProblem(el.arc.from, el.arc.to);
      if (problem) errors.push({ path: `${here}.arc.to`, message: problem });
    });
  },
  resolve(ctx, s, rel) {
    const items = s.path.map((el, i) => {
      const here = `${rel}.path[${i}]`;
      if (el.line !== undefined) return { line: ctx.point(el.line, `${here}.line`) };
      const a = el.arc;
      const key = a.c !== undefined ? 'c' : 'at';
      return { arc: { c: ctx.point(a[key], `${here}.arc.${key}`), r: a.r, r2: a.r2 ?? a.r, rot: a.rot ?? 0, from: a.from, to: a.to, step: a.step ?? ARC_STEP } };
    });
    // `floor` raises the step of every arc that has a smaller one: how OPS-165 finds the step that fits
    const build = (floor = 0) => items.flatMap((it) => (it.line ? [{ x: it.line.x, y: it.line.y }] : arcPoints({ ...it.arc, step: Math.max(it.arc.step, floor) })));
    const steps = items.filter((it) => it.arc).map((it) => it.arc.step);
    return [toRegion(finishRing(ctx, build(), rel, steps.length > 0 ? Math.min(...steps) : ARC_STEP, build))];
  },
});
