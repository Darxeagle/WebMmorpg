// ShapeSpec type `sector`: a filled wedge or an annular sector. Plain geometry (no noise).
//
//   { "type": "sector", "at": [x, y] | "cx","cy", "r0": 0, "r1": 2000, "from": 225, "to": 315 }
//
// Angles are degrees, clockwise on screen, 0 = east (so 270 is north); from -> to goes clockwise, `to` at or below `from` wraps around, a span of
// 360 or more is the full disc (a ring when r0 > 0: a region with a hole). Used for compass sectors ("the north-west quarter of the map": boolean
// intersect with it) and as the search window of a placement op. The arcs are sampled about every 40 units (at most 100 vertices per arc).

import { registerShapeType } from '../shapeRegistry.js';
import { toRegion } from '../../geom/poly.js';
import { centre, readCentre } from '../params.js';
import { num } from './common.js';
import { DEG } from '../../geom/poly.js';

registerShapeType('sector', {
  props: {
    ...centre,
    r0: num({ min: 0, max: 200000 }),
    r1: num({ min: 1, max: 200000, required: true }),
    from: num({ required: true }),
    to: num({ required: true }),
  },
  centred: true,
  check(s, path, errors) {
    if ((s.r0 ?? 0) >= s.r1) errors.push({ path: `${path}.r0`, message: '"r0" must be smaller than "r1"' });
  },
  resolve(ctx, s, rel) {
    const c = readCentre(ctx, s, `${rel}.at`);
    const r0 = s.r0 ?? 0;
    let span = s.to - s.from;
    if (span <= 0) span += 360 * Math.ceil(-span / 360 + 1e-9);
    const full = span >= 360 - 1e-9;
    if (full) span = 360;
    const n = Math.max(2, Math.min(100, Math.ceil((span * DEG * s.r1) / 40)));
    const arc = (r, reverse) => {
      const pts = [];
      const last = full ? n - 1 : n; // a full circle does not repeat its first point
      for (let k = 0; k <= last; k++) {
        const a = (s.from + (span * k) / n) * DEG;
        pts.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
      }
      return reverse ? pts.reverse() : pts;
    };
    if (full) return [{ points: arc(s.r1, false), holes: r0 > 0 ? [arc(r0, true)] : [] }];
    const outer = arc(s.r1, false);
    return [toRegion(r0 > 0 ? [...outer, ...arc(r0, true)] : [...outer, { x: c.x, y: c.y }])];
  },
});
