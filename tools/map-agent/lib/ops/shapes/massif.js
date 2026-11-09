// ShapeSpec type `massif`: a lumpy union - a main blob plus smaller satellite blobs. One shape = one rock group: the way to get a DENSE rocky look without
// breaking the 75 unit gap between obstacles (the gap applies between shapes, not inside one).
//
//   { "type": "massif", "at": [x, y] | "cx","cy", "r": 120 | "rx": 120, "ry": 80, "rot": 0, "satellites": 3, "satSize": [0.4, 0.62], "satReach": [0.55, 0.85],
//     "roughness": 0.38, "octaves": 4, "n": 56, "seed": 9 }
//
// Satellite i has radii (satSize x the main radii, drawn per axis), its centre lies at satReach x the main radii in a random direction, so it always
// overlaps the main blob: the union is one piece. Every outline is star-shaped noise (the editor's blob), the result goes through the rounding-safe finish.
// A shape-level `seed` pins the outline (key `massif:<seed>`); without it the outline comes from the op seed (and the place of the shape in the op).

import { registerShapeType } from '../shapeRegistry.js';
import { blobPolygon, toRegion } from '../../geom/poly.js';
import { booleanRegions } from '../../geom/clip.js';
import { centre, readCentre } from '../params.js';
import { OPS_CODES } from '../codes.js';
import { finish } from '../../geom/finish.js';
import { num } from './common.js';
import { DEG } from '../../geom/poly.js';

const pair = (lo, hi) => ({ type: 'array', minItems: 2, maxItems: 2, items: num({ min: lo, max: hi }) });

registerShapeType('massif', {
  props: {
    ...centre,
    r: num({ min: 2, max: 100000 }),
    rx: num({ min: 2, max: 100000 }),
    ry: num({ min: 2, max: 100000 }),
    rot: num(),
    satellites: { type: 'integer', min: 0, max: 12 },
    satSize: pair(0.05, 2),
    satReach: pair(0, 1.5),
    roughness: num({ min: 0, max: 0.7 }),
    octaves: { type: 'integer', min: 1, max: 5 },
    n: { type: 'integer', min: 8, max: 256 },
    seed: { type: 'integer' },
  },
  centred: true,
  check(s, path, errors) {
    if (s.r === undefined && (s.rx === undefined || s.ry === undefined)) errors.push({ path, message: 'a massif needs "r" or both "rx" and "ry"' });
    for (const k of ['satSize', 'satReach']) if (s[k] !== undefined && s[k][0] > s[k][1]) errors.push({ path: `${path}.${k}`, message: 'a range is [min, max] with min <= max' });
  },
  resolve(ctx, s, rel) {
    const c = readCentre(ctx, s, `${rel}.at`);
    const rx = s.rx ?? s.r;
    const ry = s.ry ?? s.r;
    const rot = s.rot ?? 0;
    const rng = ctx.pinnedRng('massif', s.seed, `shape:${rel}`);
    const rough = s.roughness ?? 0.38;
    const octaves = s.octaves ?? 4;
    const parts = [toRegion(blobPolygon({ cx: c.x, cy: c.y, rx, ry, rotDeg: rot, n: s.n ?? 56, roughness: rough, octaves, rng }))];
    const [sizeLo, sizeHi] = s.satSize ?? [0.4, 0.62];
    const [reachLo, reachHi] = s.satReach ?? [0.55, 0.85];
    const cos = Math.cos(rot * DEG);
    const sin = Math.sin(rot * DEG);
    for (let i = 0; i < (s.satellites ?? 3); i++) {
      const angle = rng.range(0, 2 * Math.PI);
      const reach = rng.range(reachLo, reachHi);
      const lx = Math.cos(angle) * rx * reach;
      const ly = Math.sin(angle) * ry * reach;
      parts.push(toRegion(blobPolygon({ cx: c.x + lx * cos - ly * sin, cy: c.y + lx * sin + ly * cos, rx: rx * rng.range(sizeLo, sizeHi), ry: ry * rng.range(sizeLo, sizeHi), rotDeg: rng.range(0, 170), n: 32, roughness: rough, octaves: Math.min(3, octaves), rng })));
    }
    // a union of fat star-shaped blobs has no thin tails: the opening+closing of finish() (the expensive part) is skipped, scatter resolves thousands of these
    const out = finish(booleanRegions('union', parts), { tolerance: 0.6, open: false, minArea: Math.min(300, 0.5 * Math.PI * rx * ry * 0.2) });
    if (out.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the massif is empty (too small to survive rounding to whole numbers)`, { hint: 'use a larger radius' });
    return out;
  },
});
