// ShapeSpec type `edgeBand`: a band of relief along the TERRITORY edge: a cliff belt that dresses a hard edge, with optional windows (only along some stretch),
// a feather (the band narrows out smoothly at the ends of a window), a flush clip (the outer side is exactly the territory edge) and ragged bites.
//
//   { "type": "edgeBand", "depth": 110, "window": W | [W, ...], "bleed": 0, "maxSpan": 1400, "waver", "waverScale", "rough", "roughScale", "seed" }
//   W = { "from": 215, "to": 335, "around": [x, y]?, "feather": 12 }       an angular window as seen from `around` (default: the middle of the territory):
//                                                                          degrees clockwise on screen, 0 = east, from -> to clockwise; the band narrows out
//                                                                          over `feather` degrees at both ends
//     | { "at": [x, y], "radius": 700, "feather": 350 }                    the part of the edge near a point: full inside radius - feather, smooth to 0 at radius
//
// No window means the whole edge. Built as discs centred ON the edge with radius depth x weight x (1 + waver x noise) (the `waver` is the bites: default
// 0.3 at 2.5 x depth), cut to the territory inset by 1 unit (flush: never an OPS-101 "partly outside", never a sliver gap; `bleed: n` cuts to the territory
// grown by n instead, for a band that may overhang), roughened and finished. A band end never gets thinner than max(20, 0.3 x depth): thinner tails
// produced 2-4 unit sliver pieces. A long band is cut into pieces of at most `maxSpan` along the edge. Needs a territory (OPS-017).
// A window that ENDS next to another obstacle leaves a dead-end strip (validate: reach.thin_pocket): end bands AT the obstacle, or overlap it.

import { registerShapeType } from '../shapeRegistry.js';
import { densify } from '../../geom/path.js';
import { offsetRegions } from '../../geom/clip.js';
import { OPS_CODES } from '../codes.js';
import { ORGANIC, organicNoises, tubeRegions, windowWeight, checkWindow, num } from './common.js';

registerShapeType('edgeBand', {
  props: {
    depth: num({ min: 5, max: 5000, required: true }),
    window: { type: 'any' },
    bleed: num({ min: 0, max: 500 }),
    maxSpan: num({ min: 200, max: 20000 }),
    ...ORGANIC,
  },
  check(s, path, errors) {
    if (s.window === undefined) return;
    const list = Array.isArray(s.window) ? s.window : [s.window];
    if (list.length === 0) errors.push({ path: `${path}.window`, message: 'an empty list of windows selects nothing (leave "window" out for the whole edge)' });
    list.forEach((w, i) => checkWindow(w, Array.isArray(s.window) ? `${path}.window[${i}]` : `${path}.window`, errors));
  },
  resolve(ctx, s, rel) {
    const t = ctx.requireTerritory(rel);
    const { wave, rough } = organicNoises(ctx, s, rel);
    const depth = s.depth;
    const step = Math.max(6, Math.min(30, depth * 0.16));
    const weight = windowWeight(ctx, s.window, `${rel}.window`, t.center);
    const waver = s.waver ?? 0.3;
    const waverScale = s.waverScale ?? depth * 2.5;
    const minLive = Math.max(20, depth * 0.3);
    const bleed = s.bleed ?? 0;
    const base = t.unionRegion;
    const clip = bleed > 0 ? offsetRegions(base, bleed, { join: 'round' }) : t.insetRegion(1); // grown: a true parallel edge; the 1 unit inset keeps the corners
    const pieces = [];
    // the edge is the boundary of the UNION of the territory polygons (an overlap is open ground, a hole of the union is a shore too)
    for (const ring of base.flatMap((ex) => [ex.points, ...ex.holes])) {
      const samples = densify(ring, true, step, { along: true });
      const beads = samples.map((p) => ({ x: p.x, y: p.y, s: p.s, r: depth * weight(p) * Math.max(0.3, 1 + waver * wave.fbm1(2, p.s / waverScale)) }));
      // runs of consecutive live beads (a ring that is live all the way round is one closed run)
      const runs = [];
      let cur = [];
      for (const b of beads) {
        if (b.r >= minLive) cur.push(b);
        else if (cur.length > 0) {
          runs.push(cur);
          cur = [];
        }
      }
      if (cur.length > 0) {
        if (runs.length > 0 && beads[0].r >= minLive) runs[0] = [...cur, ...runs[0]]; // the run wraps over the seam of the ring
        else runs.push(cur);
      }
      const wholeRing = runs.length === 1 && runs[0].length === beads.length;
      for (const run of runs) {
        // beads of a wrapped run are not in order of s: renumber them so the chunking walks along the run
        let walked = 0;
        const ordered = run.map((b, i) => {
          if (i > 0) walked += Math.hypot(b.x - run[i - 1].x, b.y - run[i - 1].y);
          return { ...b, s: walked };
        });
        pieces.push(...tubeRegions(ordered, { maxSpan: s.maxSpan ?? 1400, rough: s.rough ?? depth * 0.06, roughScale: s.roughScale ?? Math.max(20, depth * 0.5), noise: rough, clip, wrap: wholeRing }));
      }
    }
    if (pieces.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the edge band is empty (the window misses the territory edge)`, { hint: 'check the window: angles are degrees clockwise on screen (0 = east, 90 = south), "around" defaults to the middle of the territory' });
    return pieces;
  },
});
