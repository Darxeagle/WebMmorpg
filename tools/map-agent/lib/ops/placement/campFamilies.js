// The outline families of a camp: six silhouettes the camp placer chooses from, so that three camps never look like the same oval. A family
// is a RECIPE: familySpec() returns an ordinary ShapeSpec (blob, ellipse, roundedRect, boolean ..., optionally wrapped in `ragged`), so a
// designer can put the very same recipe into `zone.add` by hand and the camp placer needs no special geometry of its own.
//
//   oval       a slightly irregular oval (the pilot's look)
//   square     a rounded square with a wobbly edge
//   peanut     two or three overlapping lobes
//   bean       an ellipse with a bite taken out of one long side
//   long       a stretched oval (breadth 42..56 % of its length)
//   jagged     a rough, spiky blob
//
// Sizes: every recipe is built for a target "across" (the longest vertex-to-vertex distance); the placer scales the resolved outline about its
// centroid so the finished camp measures exactly the drawn value. All random numbers come from the `rng` the caller passes (one stream per
// attempt), always in the same order, so the same stream gives the same recipe.

import { shapeTypeNames } from '../shapeSpec.js';
import { across } from '../../geom/silhouette.js';
import { centroid, DEG } from '../../geom/poly.js';

/** The family ids in the order the placer prefers them when it has no reason to prefer another. */
export const FAMILIES = Object.freeze(['oval', 'square', 'peanut', 'bean', 'long', 'jagged']);

/** One line per family for messages and the README. */
export const FAMILY_NOTES = Object.freeze({
  oval: 'a slightly irregular oval',
  square: 'a rounded square with a wobbly edge',
  peanut: 'two or three overlapping lobes',
  bean: 'an ellipse with a bite out of one long side',
  long: 'a stretched oval, breadth about half its length',
  jagged: 'a rough, spiky blob',
});

const seedOf = (rng) => rng.int(1, 999999999);
const r1 = (v) => Math.round(v * 10) / 10;

/** Wraps a recipe in the organic `ragged` shape type when it is registered (it roughens the outline with seeded noise); otherwise the recipe stands as it is. */
function roughen(spec, amp, scale, rng) {
  if (!shapeTypeNames().includes('ragged')) return spec;
  return { type: 'ragged', of: spec, amp: r1(amp), scale: r1(scale), octaves: 2, seed: seedOf(rng) };
}

/**
 * The ShapeSpec of one outline of `family` for a target "across" `A`, centred on `at` (default the origin).
 * @param {string} family one of FAMILIES
 * @param {number} A the longest diameter the recipe aims at (the placer rescales the resolved outline exactly)
 * @param {{ next: () => number, int: (a: number, b: number) => number, range: (a: number, b: number) => number }} rng
 * @param {{ x: number, y: number }} [at]
 * @returns {object} a ShapeSpec
 */
export function familySpec(family, A, rng, at = { x: 0, y: 0 }) {
  const cx = Math.round(at.x);
  const cy = Math.round(at.y);
  const rot = Math.round(rng.range(0, 180));
  switch (family) {
    case 'oval': {
      const k = rng.range(0.78, 1.0);
      return { type: 'blob', cx, cy, rx: r1(A / 2), ry: r1((A / 2) * k), rot, n: 40, roughness: r1(rng.range(0.14, 0.26) * 100) / 100, octaves: 3, seed: seedOf(rng) };
    }
    case 'jagged': {
      const k = rng.range(0.8, 1.0);
      return { type: 'blob', cx, cy, rx: r1(A / 2), ry: r1((A / 2) * k), rot, n: 48, roughness: r1(rng.range(0.38, 0.5) * 100) / 100, octaves: 4, seed: seedOf(rng) };
    }
    case 'long': {
      const k = rng.range(0.42, 0.56);
      return { type: 'blob', cx, cy, rx: r1(A / 2), ry: r1((A / 2) * k), rot, n: 40, roughness: r1(rng.range(0.12, 0.22) * 100) / 100, octaves: 3, seed: seedOf(rng) };
    }
    case 'peanut': {
      const lobes = rng.int(2, 3);
      const axis = rng.range(0, 360);
      const parts = [];
      for (let i = 0; i < lobes; i++) {
        const a = (axis + (i * 360) / lobes + (lobes === 2 ? 0 : rng.range(-15, 15))) * DEG;
        const d = (lobes === 2 ? 0.19 : 0.2) * A;
        const r = (lobes === 2 ? 0.29 : 0.25) * A * rng.range(0.92, 1.08);
        parts.push({ type: 'ellipse', cx: Math.round(cx + Math.cos(a) * d), cy: Math.round(cy + Math.sin(a) * d), rx: r1(r), ry: r1(r * rng.range(0.8, 1.0)), rot: Math.round(rng.range(0, 180)), n: 36 });
      }
      return roughen({ type: 'boolean', op: 'union', a: parts }, A * 0.03, A * 0.25, rng);
    }
    case 'bean': {
      const rx = A / 2;
      const ry = (A / 2) * rng.range(0.6, 0.72);
      const a0 = rot * DEG;
      const base = { type: 'ellipse', cx, cy, rx: r1(rx), ry: r1(ry), rot, n: 48 };
      const bite = { type: 'ellipse', cx: Math.round(cx + Math.cos(a0 + Math.PI / 2) * ry * 0.95), cy: Math.round(cy + Math.sin(a0 + Math.PI / 2) * ry * 0.95), rx: r1(rx * 0.42), ry: r1(ry * 0.5), rot, n: 32 };
      return roughen({ type: 'boolean', op: 'difference', a: [base], b: [bite] }, A * 0.025, A * 0.22, rng);
    }
    case 'square': {
      const w = A * 0.72;
      const h = A * rng.range(0.58, 0.7);
      return roughen({ type: 'roundedRect', cx, cy, w: r1(w), h: r1(h), rot, radius: r1(A * 0.18) }, A * 0.03, A * 0.2, rng);
    }
    default:
      throw new RangeError(`unknown camp family "${family}" (use ${FAMILIES.join(', ')})`);
  }
}

/**
 * Scales a ring about its centroid so that its "across" is exactly `A`, then moves the centroid to `to`.
 * @param {{ x: number, y: number }[]} ring
 * @param {number} A
 * @param {{ x: number, y: number }} to
 * @returns {{ x: number, y: number }[]}
 */
export function fitRing(ring, A, to) {
  const k = A / across(ring);
  const c = centroid(ring);
  return ring.map((p) => ({ x: to.x + (p.x - c.x) * k, y: to.y + (p.y - c.y) * k }));
}
