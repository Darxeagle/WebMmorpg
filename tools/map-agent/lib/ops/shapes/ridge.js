// ShapeSpec type `ridge`: a lumpy ridge / cliff chain / escarpment along a path.
//
//   { "type": "ridge", "path": [P...], "width": 150, "smooth": true, "waver": 0.25, "waverScale": 330, "taper": 0.35,
//     "rough": 7, "roughScale": 68, "maxSpan": 1100, "seed": 14 }
//
// Built as beads (discs) along the smoothed path with radius width/2 * profile(t) * (1 + waver * noise(s / waverScale)), roughened and finished
// (shapes/common.js). A long ridge is cut into pieces of at most `maxSpan` along the path (each stays under 240 vertices), so one polygon.add may
// create several overlapping polygons (one feature). `path` takes points and @refs; `smooth` (default true) is the Catmull-Rom curve through the
// control points. A ridge that ends next to another obstacle can leave a dead-end strip: validate reports reach.thin_pocket, end the ridge AT the obstacle.

import { registerShapeType } from '../shapeRegistry.js';
import { smoothPath, dedupePath } from '../../geom/poly.js';
import { readPath, readSmooth } from '../points.js';
import { OPS_CODES } from '../codes.js';
import { ORGANIC, organicNoises, tubeAlong, tubeRegions, num } from './common.js';

const SMOOTH = { type: 'any', format: 'smooth' };

registerShapeType('ridge', {
  props: {
    path: { type: 'any', format: 'path', minPoints: 2, required: true },
    width: num({ min: 4, max: 4000, required: true }),
    smooth: SMOOTH,
    maxSpan: num({ min: 200, max: 20000 }),
    ...ORGANIC,
  },
  resolve(ctx, s, rel) {
    let path = dedupePath(readPath(ctx, s.path, `${rel}.path`));
    if (path.length < 2) ctx.fail(OPS_CODES.E_PARAM, `${rel}.path: a ridge needs at least 2 distinct points`);
    const smooth = readSmooth(s.smooth ?? true);
    if (smooth) path = smoothPath(path, smooth);
    const { wave, rough } = organicNoises(ctx, s, rel);
    const beads = tubeAlong(path, { width: s.width, taper: s.taper ?? 0.35, waver: s.waver ?? 0.25, waverScale: s.waverScale ?? s.width * 2.2, noise: wave });
    const out = tubeRegions(beads, { maxSpan: s.maxSpan ?? 1100, rough: s.rough ?? s.width * 0.05, roughScale: s.roughScale ?? Math.max(20, s.width * 0.45), noise: rough });
    if (out.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the ridge is empty (too thin or too short)`, { hint: 'use a larger width or a longer path' });
    return out;
  },
});
