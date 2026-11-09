// ShapeSpec type `arc`: an annular sector, a crescent or a whole ring of organic relief, with GATES.
//
//   { "type": "arc", "at": [x, y] | "cx","cy", "r": 700, "width": 150  |  "r0": 625, "r1": 775,
//     "from": 0, "to": 360, "gates": [ { "deg": 90 } | { "toward": "@Spawn" } | { "cross": "@road-main" }, "width": 150 ... ],
//     "wander": 28, "wanderScale": 500, "waver", "waverScale", "taper", "rough", "roughScale", "maxSpan", "seed" }
//
// The centre line is the circle of radius r around the centre (the radius wanders by `wander` = 4% of r, noise), cut at the gates; every remaining piece
// is a tube of the given width with narrowing ends (`taper`, default 0.35; a crescent is taper 0.7 to 1). Angles are degrees, clockwise on screen,
// 0 = east, 90 = south, 270 = north; `from` defaults to 0, `to` to from + 360 (a full circle, or the part from `from` clockwise to `to`).
//
// GATES. A gate is an opening in the arc, given by exactly ONE of
//   deg     the absolute angle of its middle
//   toward  a point or @ref: the direction from the arc centre to it ({ "toward": "@Spawn" })
//   cross   a target ("@road-main", a selector): one gate at EVERY place where its centre line (the road path, else the outline) crosses the circle
// and its `width` (default 150): the CLEAR opening between the two facing end caps, never less. A gate narrower than the minimum corridor (75) warns
// OPS-163 and is built as asked; a `cross` that does not meet the circle, or gates that leave nothing of the arc, is OPS-164.
// A full circle without gates is a closed ring (a region WITH a hole: an obstacle polygon.add splits it, a zone / colour zone consumer must use gates).
// A long arc is cut into pieces of at most `maxSpan` along the centre line (each stays under 240 vertices): one polygon.add may create several polygons.

import { registerShapeType } from '../shapeRegistry.js';
import { centre, readCentre, exactlyOne } from '../params.js';
import { SHAPE_CODES } from '../codes.shapes.js';
import { OPS_CODES } from '../codes.js';
import { ORGANIC, organicNoises, tubeAlong, tubeRegions, num } from './common.js';
import { DEG, norm360 } from '../../geom/poly.js';

/** A gate is given by exactly one of these. */
const GATE_FORMS = ['deg', 'toward', 'cross'];

/** The angles (degrees) at which a polyline crosses the circle of radius r around c. */
function circleCrossings(line, c, r) {
  const hits = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const fx = a.x - c.x;
    const fy = a.y - c.y;
    const A = dx * dx + dy * dy;
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - r * r;
    const D = B * B - 4 * A * C;
    if (A === 0 || D < 0) continue;
    for (const sign of D === 0 ? [1] : [-1, 1]) {
      const t = (-B + sign * Math.sqrt(D)) / (2 * A);
      if (t >= 0 && t <= 1) hits.push(Math.atan2(a.y + dy * t - c.y, a.x + dx * t - c.x) / DEG);
    }
  }
  return hits;
}

registerShapeType('arc', {
  props: {
    ...centre,
    r: num({ min: 5, max: 100000 }),
    width: num({ min: 4, max: 4000 }),
    r0: num({ min: 1, max: 100000 }),
    r1: num({ min: 2, max: 100000 }),
    from: num(),
    to: num(),
    gates: {
      type: 'array',
      maxItems: 64,
      items: { type: 'object', properties: { deg: num(), toward: { type: 'any', format: 'point' }, cross: { type: 'any', format: 'target' }, width: num({ min: 1, max: 4000 }) } },
    },
    wander: num({ min: 0, max: 2000 }),
    wanderScale: num({ min: 20, max: 20000 }),
    maxSpan: num({ min: 200, max: 20000 }),
    ...ORGANIC,
  },
  centred: true,
  check(s, path, errors) {
    const hasMid = s.r !== undefined && s.width !== undefined;
    const hasEdges = s.r0 !== undefined && s.r1 !== undefined;
    if (hasMid === hasEdges) errors.push({ path, message: 'an arc needs either "r" + "width" or "r0" + "r1"' });
    else if (hasEdges && !(s.r1 > s.r0)) errors.push({ path, message: '"r1" must be larger than "r0"' });
    else if (hasMid && s.r < s.width / 2) errors.push({ path, message: '"width" is more than twice "r": the arc would cover its own centre' });
    (s.gates ?? []).forEach((g, i) => {
      exactlyOne(g, GATE_FORMS, `${path}.gates[${i}]`, errors);
    });
  },
  resolve(ctx, s, rel) {
    const c = readCentre(ctx, s, `${rel}.at`);
    const rMid = s.r ?? (s.r0 + s.r1) / 2;
    const width = s.width ?? s.r1 - s.r0;
    const from = s.from ?? 0;
    let span = (s.to ?? from + 360) - from;
    if (span <= 0) span += 360 * Math.ceil(-span / 360 + 1e-9);
    const full = span >= 360 - 1e-6;
    if (full) span = 360;
    const taper = s.taper ?? 0.35;
    const waver = s.waver ?? 0.25;
    const waverScale = s.waverScale ?? width * 2.2;
    const roughAmp = s.rough ?? width * 0.05;
    const roughScale = s.roughScale ?? Math.max(20, width * 0.45);
    const wander = s.wander ?? rMid * 0.04;
    const wanderScale = s.wanderScale ?? 500;
    const { wave, rough } = organicNoises(ctx, s, rel);
    // the radius wanders with POSITION based noise, so a full circle closes on itself
    const pointAt = (deg) => {
      const cos = Math.cos(deg * DEG);
      const sin = Math.sin(deg * DEG);
      const r = rMid + wander * wave.fbm2(2, (c.x + rMid * cos) / wanderScale + 40.3, (c.y + rMid * sin) / wanderScale + 7.7);
      return { x: c.x + r * cos, y: c.y + r * sin };
    };

    // ---- the gates: angles of their middle ----
    const gates = [];
    (s.gates ?? []).forEach((g, i) => {
      const at = `${rel}.gates[${i}]`;
      const opening = g.width ?? 150;
      if (opening < ctx.minCorridor) ctx.warn(SHAPE_CODES.W_GATE_NARROW, `${at} is ${opening} wide, below the minimum corridor ${ctx.minCorridor}`, { rank: ctx.minCorridor - opening });
      const wrong = [];
      exactlyOne(g, GATE_FORMS, at, wrong);
      if (wrong.length > 0) ctx.fail(SHAPE_CODES.E_GATE, `${at}: ${wrong[0].message}`);
      let angles;
      if (g.deg !== undefined) angles = [g.deg];
      else if (g.toward !== undefined) {
        const p = ctx.point(g.toward, `${at}.toward`);
        if (p.x === c.x && p.y === c.y) ctx.fail(SHAPE_CODES.E_GATE, `${at}.toward: the point is the centre of the arc (no direction)`);
        angles = [Math.atan2(p.y - c.y, p.x - c.x) / DEG];
      } else {
        angles = [];
        for (const sh of ctx.select(g.cross, `${at}.cross`, { allowEmpty: false })) {
          if (sh.kind === 'point') continue;
          const line = sh.kind === 'road' && sh.raw.road?.path ? sh.raw.road.path : [...sh.polygon, sh.polygon[0]];
          angles.push(...circleCrossings(line, c, rMid));
        }
        if (angles.length === 0) ctx.fail(SHAPE_CODES.E_GATE, `${at}.cross: the target does not cross the circle of radius ${Math.round(rMid)} around the arc centre (${Math.round(c.x)}, ${Math.round(c.y)})`);
      }
      for (const a of angles) gates.push({ deg: a, opening });
    });

    // a piece ends in a cap of radius er (the profile at its end); the clear opening between two caps is the distance between the end bead centres minus 2 er
    const er = (width / 2) * (1 - taper);
    const rEff = Math.max(rMid - wander, rMid * 0.5);
    const halfOf = (g) => (g.opening / 2 + er + roughAmp) / rEff / DEG;

    // ---- the pieces: the angular ranges between the cuts ----
    const lo = full && gates.length > 0 ? gates[0].deg : from; // a full circle starts in the middle of its first gate, so no piece straddles the seam
    const hi = lo + span;
    const cuts = [];
    for (const g of gates) {
      const half = halfOf(g);
      for (let k = -1; k <= 1; k++) {
        const middle = norm360(g.deg - lo) + lo + k * 360;
        if (middle + half > lo && middle - half < hi) cuts.push({ a: middle - half, b: middle + half });
      }
    }
    cuts.sort((p, q) => p.a - q.a);
    const ranges = [];
    let cursor = lo;
    for (const cut of cuts) {
      if (cut.a > cursor + 1e-6) ranges.push([cursor, Math.min(cut.a, hi)]);
      cursor = Math.max(cursor, cut.b);
    }
    if (cursor < hi - 1e-6) ranges.push([cursor, hi]);
    const live = ranges.filter(([a, b]) => (b - a) * DEG * rMid >= 20);
    if (live.length === 0) ctx.fail(SHAPE_CODES.E_GATE, `${rel}: the gates leave nothing of the arc`, { hint: 'use fewer or narrower gates, or a longer arc' });

    const out = [];
    for (const [a, b] of live) {
      const closed = full && gates.length === 0;
      const n = Math.max(closed ? 3 : 2, Math.ceil(((b - a) * DEG * rMid) / 20));
      const path = [];
      for (let k = 0; k <= (closed ? n - 1 : n); k++) path.push(pointAt(a + ((b - a) * k) / n));
      const beads = tubeAlong(path, { width, taper, waver, waverScale, noise: wave, closed, phase: (a - from) * DEG * rMid, pinEnds: true });
      out.push(...tubeRegions(beads, { maxSpan: s.maxSpan ?? 1100, rough: roughAmp, roughScale, noise: rough, wrap: closed }));
    }
    if (out.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the arc is empty (too thin or too short)`, { hint: 'use a larger width or a longer arc' });
    return out;
  },
});
