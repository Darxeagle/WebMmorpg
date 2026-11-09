// shape.array: copies of existing shapes laid out around a point (a ring of standing stones, a circle of tents) or along a
// line (fence posts, a row of pillars). A creating op like shape.duplicate: the copies form the feature "as" (a re-run
// replaces them in place), names come from nameTemplate, every unknown field of the template survives, and the layout is
// plain geometry (no randomness: the same op gives the same bytes).

import { OPS_CODES } from '../codes.js';
import { DEG } from '../../geom/poly.js';
import { meanReference } from '../transform.js';
import { emitCopy } from '../clone.js';
import * as P from '../params.js';

const TARGET_DOC = 'The template: "@alias", a shape id, a selector object ({"kind":"rect","name":"Stone"}) or an array of those. Several shapes are copied rigidly (their layout inside one copy is kept).';

export const arrayOps = [
  {
    name: 'shape.array',
    kind: 'create',
    summary: 'Copy shapes around a point (orbit: around + radius) or along a line (step), as one replaceable feature: a ring of stones, a row of posts.',
    description:
      'Orbit: count copies sit on a circle of radius around the point "around", copy k at the angle startDeg + k * 360 / count (degrees, clockwise on screen, 0 = +x), the template\'s reference point (a rect/grid centre, a point, an outline\'s centroid; the mean for several shapes) landing there. ' +
      'rotateWithArray also turns copy k by k * 360 / count around that position, so copies that face along the template\'s direction follow the circle. The template itself stays where it is (build it with an earlier op and shape.delete it afterwards if it must not stay). Copies are named with nameTemplate, n counting from 1. ' +
      'Line: with step { dx, dy } copy k (1..count) is moved by k * step, like shape.duplicate; n counts from 2 (the template is 1).',
    params: {
      target: P.target(TARGET_DOC, { required: true }),
      count: { type: 'integer', required: true, min: 1, max: 1000, description: 'How many copies to make.' },
      around: P.point('Orbit centre: [x, y], {x, y}, "@name" or a selector object. With radius.'),
      radius: { type: 'number', min: 1, max: 400000, description: 'Orbit radius in world units (with around).' },
      startDeg: { type: 'number', description: 'Orbit: angle of the first copy in degrees, clockwise on screen, 0 = +x (default 0).' },
      rotateWithArray: { type: 'boolean', description: 'Orbit: turn each copy by its angle step so it follows the circle (default false: every copy keeps the template\'s direction).' },
      step: { type: 'object', properties: { dx: { type: 'number' }, dy: { type: 'number' } }, description: 'Line: shift per copy, copy k is moved by k * step ({ dx, dy }, default 0 each, not both 0).' },
      nameTemplate: { type: 'string', default: '{name} {n}', description: 'Name of copies of named shapes; must contain {n}.' },
      confirmRename: P.confirmRename(),
      order: P.order,
    },
    check: (p, path, errors) => {
      if (!p.nameTemplate.includes('{n}')) errors.push({ path: `${path}.nameTemplate`, message: 'must contain {n} so copies get distinct names' });
      const orbit = p.around !== undefined || p.radius !== undefined;
      if (orbit && p.step !== undefined) errors.push({ path, message: 'give either "around" + "radius" (orbit) or "step" (line), not both' });
      else if (!orbit && p.step === undefined) errors.push({ path, message: 'give "around" + "radius" (orbit) or "step" (line)' });
      else if (orbit && (p.around === undefined || p.radius === undefined)) errors.push({ path, message: 'an orbit needs both "around" and "radius"' });
      else if (p.step !== undefined) {
        if (p.startDeg !== undefined || p.rotateWithArray !== undefined) errors.push({ path, message: '"startDeg" and "rotateWithArray" belong to an orbit (around + radius), not to a line (step)' });
        if (!(Number.isFinite(p.step.dx ?? 0) && Number.isFinite(p.step.dy ?? 0)) || (Math.round(p.step.dx ?? 0) === 0 && Math.round(p.step.dy ?? 0) === 0)) errors.push({ path: `${path}.step`, message: 'the step must move each copy by at least 1 unit' });
      }
    },
    example: { op: 'shape.array', as: 'stone-ring', target: { kind: 'rect', limit: 1 }, around: [600, 300], radius: 90, count: 5, rotateWithArray: true },
    run(ctx, p) {
      const shapes = ctx.select(p.target, 'target', { editable: true, allowEmpty: false });
      if (shapes.length * p.count > ctx.createBudget) ctx.fail(OPS_CODES.E_BATCH_TOO_BIG, `${shapes.length} template shape(s) x ${p.count} copies is more than this batch may create`, { hint: 'use fewer copies, or split the work into several batches' });
      let rounded = 0;
      if (p.around !== undefined) {
        const centre = ctx.point(p.around, 'around');
        const ref = meanReference(shapes);
        const stepDeg = 360 / p.count;
        const start = p.startDeg ?? 0;
        for (let k = 0; k < p.count; k++) {
          const angle = (start + k * stepDeg) * DEG;
          const dx = Math.round(centre.x + p.radius * Math.cos(angle) - ref.x);
          const dy = Math.round(centre.y + p.radius * Math.sin(angle) - ref.y);
          const pivot = { x: ref.x + dx, y: ref.y + dy };
          for (const s of shapes) {
            const turn = p.rotateWithArray === true ? k * stepDeg : 0;
            if (emitCopy(ctx, s, { nameTemplate: p.nameTemplate, n: k + 1, dx, dy, rotateDeg: turn, pivot }).roundedRotation) rounded += 1;
          }
        }
      } else {
        const sx = p.step.dx ?? 0;
        const sy = p.step.dy ?? 0;
        for (let k = 1; k <= p.count; k++) {
          for (const s of shapes) emitCopy(ctx, s, { nameTemplate: p.nameTemplate, n: k + 1, dx: Math.round(sx * k), dy: Math.round(sy * k) });
        }
      }
      if (rounded > 0) ctx.warn(OPS_CODES.W_ROT_ROUNDED, `${rounded} rect/grid rotation(s) were rounded to whole degrees`, { hint: 'use a count that divides 360 into whole degrees (e.g. 5, 6, 8, 9, 10, 12) when rotateWithArray is on' });
    },
  },
];
