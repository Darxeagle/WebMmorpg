// The logical obstacle of trees, made at COMPILE time (the server file, the navmesh, validation) from the same data the client draws: a ground colour zone with `blocks: true`
// (the bottom layer of a tree, a tree mass or a forest, see map-agent lib/ops/build/trees.js) stops walking and shots.
//
//   - a zone with circle primitives (`circles`, flat x, y, r ...): every bubble is an OCTAGON that holds its circle (the apothem is the radius, so the obstacle never lies
//     inside the picture), the polygon of the zone is only the fallback outline of the picture and is not used;
//   - a zone without circles: its own polygon (the flat core of a mass, or the bottom layer of a tree made of polygon bubbles).
//
// So the obstacle follows the crowns exactly (no hand-made collision polygon that can drift from the graphics) and nothing about it is stored in the source map.

import { ensureClockwise } from './geometry.js';

/** Sides of the polygon that stands for a bubble. */
export const BUBBLE_SIDES = 8;

/** A regular polygon with `n` sides round (x, y) whose sides touch the circle of radius r (its apothem is r), a vertex at angle 0 plus half a step. */
export function bubblePolygon(x, y, r, n = BUBBLE_SIDES) {
  const R = r / Math.cos(Math.PI / n);
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * 2 * Math.PI;
    out.push({ x: x + Math.cos(a) * R, y: y + Math.sin(a) * R });
  }
  return out;
}

/**
 * The polygons of everything the trees of the map block (clockwise, in the order of the colour zones).
 * @param {{ colorZones?: object[] }} mapModel
 * @returns {{ x: number, y: number }[][]}
 */
export function treeBlockPolygons(mapModel) {
  const out = [];
  for (const z of mapModel.colorZones ?? []) {
    if (z.blocks !== true || z.road) continue;
    if (Array.isArray(z.circles) && z.circles.length >= 3) {
      for (let i = 0; i + 2 < z.circles.length; i += 3) out.push(ensureClockwise(bubblePolygon(z.circles[i], z.circles[i + 1], Math.max(1, z.circles[i + 2]))));
    } else if (Array.isArray(z.points) && z.points.length >= 3) {
      out.push(ensureClockwise(z.points));
    }
  }
  return out;
}
