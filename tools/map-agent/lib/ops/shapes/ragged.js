// ShapeSpec type `ragged`: the organic version of ANY shape. Every ring (outer and holes) is resampled and moved along its outline normal by
// amp * fbm(p / scale) (outward of the filled region), overlaps are repaired by a union, and the result goes through the rounding-safe finish.
//
//   { "type": "ragged", "of": SHAPE, "amp": 50, "scale": 180, "octaves": 2, "maxVertices": 240, "seed": 4 }
//
// The noise is a pure function of position and seed, so two ragged shapes with the same `seed` deform consistently (a camp and the halo
// around it). Use it on camp outlines, biome outlines, halos: { "type":"ragged", "of": { "type":"offset", "of":"@Camp.outline", "delta":70 }, "amp":20 }.
// A ring with more than `maxVertices` vertices is simplified to fit (a ragged copy of the whole territory edge is coarser than its noise).

import { registerShapeType } from '../shapeRegistry.js';
import { totalArea } from '../../geom/poly.js';
import { PIECE_VERTICES } from '../../kernel/limits.js';
import { OPS_CODES } from '../codes.js';
import { roughenRegions, finish } from '../../geom/finish.js';
import { num } from './common.js';

registerShapeType('ragged', {
  props: {
    of: { type: 'any', format: 'shape', required: true },
    amp: num({ min: 0.5, max: 2000, required: true }),
    scale: num({ min: 8, max: 5000 }),
    octaves: { type: 'integer', min: 1, max: 4 },
    maxVertices: { type: 'integer', min: 20, max: 1000 },
    seed: { type: 'integer' },
  },
  resolve(ctx, s, rel, resolveShape) {
    const base = resolveShape(ctx, s.of, `${rel}.of`);
    const noise = ctx.pinnedNoise('ragged', s.seed, rel);
    const rough = roughenRegions(base, { amp: s.amp, scale: s.scale ?? Math.max(20, s.amp * 4), octaves: s.octaves ?? 2, noise });
    // dust is relative: a small input shape (a 10 x 10 marker) must not be thrown away as dust
    const out = finish(rough, { max: s.maxVertices ?? PIECE_VERTICES, minArea: Math.min(300, 0.2 * totalArea(base)) });
    if (out.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the ragged shape is empty (nothing wider than 2.4 units is left of it)`, { hint: 'the source shape is too thin: use a source that is wider than a few units, or a smaller amp' });
    return out;
  },
});
