// ShapeSpec type `irregular`: an IRREGULAR ZONE inside the outline of any shape: a noise field multiplied by a strength that grows from the edge to the middle,
// cut at a tolerance, the cut turned into a polygon (it looks like merged bubbles of the noise, following the shape).
//
//   { "type": "irregular", "of": SHAPE, "scale": 400, "edge": 0, "centre": 1.5, "threshold": 0.5, "reach": 600, "octaves": 3, "resolution": 60, "seed": 4 }
//
// For a point p of the shape: d = its distance to the outline; w = smoothstep(0, reach, d) (0 at the outline, 1 from `reach` in);
// strength = edge + (centre - edge) * w; value = noise01(p / scale) * strength, noise01 = the fbm stretched to 0..1 (its 5th percentile is 0, its 95th is 1). The mask is `value >= threshold`; the shape is the outline of the mask
// (marching squares on a grid of `resolution`, then the usual rounding-safe finish). With edge = 0 the zone never touches the outline (value 0 there), with edge >= threshold
// the noise can reach the edge. With centre 1 and threshold 0.5 about half of the middle is in the zone, with centre 2 nearly all of it. The result lies inside `of`.
// A pure function of the position and the seed, like `ragged`: two irregular shapes with the same seed and scale agree.

import { registerShapeType } from '../shapeRegistry.js';
import { booleanRegions } from '../../geom/clip.js';
import { finish } from '../../geom/finish.js';
import { nearestOnPath, pointInRing } from '../../geom/nearest.js';
import { smoothstep } from '../../geom/noise.js';
import { exPolygonArea, toRegion, totalArea } from '../../geom/poly.js';
import { PIECE_VERTICES } from '../../kernel/limits.js';
import { OPS_CODES } from '../codes.js';
import { num } from './common.js';

/** Corner cutting (Chaikin) of a closed ring, `rounds` times. */
const chaikin = (ring, rounds) => {
  let p = ring;
  for (let r = 0; r < rounds; r++) {
    const q = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      q.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y }, { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
    }
    p = q;
  }
  return p;
};
const MAX_CELLS = 400;       // grid cells per side

const bounds = (region) => {
  const pts = region.flatMap((ex) => ex.points);
  return { minX: Math.min(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxX: Math.max(...pts.map((q) => q.x)), maxY: Math.max(...pts.map((q) => q.y)) };
};
const insideRegion = (p, region) => region.some((ex) => pointInRing(p, ex.points) && !(ex.holes ?? []).some((h) => pointInRing(p, h)));
const edgeDistance = (p, region) => {
  let best = Infinity;
  for (const ex of region) for (const ring of [ex.points, ...(ex.holes ?? [])]) best = Math.min(best, nearestOnPath(p, ring, true)?.d ?? Infinity);
  return best;
};

/**
 * Marching squares: the closed loops of the level `t` of the values `v[j * nx + i]` at (x0 + i * step, y0 + j * step). The inside (value >= t) is on the left of a
 * loop, so the outer loops and the holes come out with opposite signs of area.
 * @returns {{x:number,y:number}[][]}
 */
export function contourLoops(v, nx, ny, x0, y0, step, t) {
  const val = (i, j) => v[j * nx + i];
  const at = (i, j) => ({ x: x0 + i * step, y: y0 + j * step });
  const cross = (i1, j1, i2, j2) => {
    const a = val(i1, j1);
    const b = val(i2, j2);
    const k = (t - a) / (b - a);
    const p = at(i1, j1);
    const q = at(i2, j2);
    return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
  };
  // edge ids: horizontal edge between (i,j)-(i+1,j) is 2*(j*nx+i), vertical between (i,j)-(i,j+1) is 2*(j*nx+i)+1
  const edgeId = { top: (i, j) => 2 * (j * nx + i), bottom: (i, j) => 2 * ((j + 1) * nx + i), left: (i, j) => 2 * (j * nx + i) + 1, right: (i, j) => 2 * (j * nx + i + 1) + 1 };
  const edgePoint = {
    top: (i, j) => cross(i, j, i + 1, j), bottom: (i, j) => cross(i, j + 1, i + 1, j + 1), left: (i, j) => cross(i, j, i, j + 1), right: (i, j) => cross(i + 1, j, i + 1, j + 1),
  };
  const next = new Map();       // edge id -> { to: edge id, point of `to`, point of the start }
  const points = new Map();
  const segment = (i, j, e1, e2, insideCorner) => {
    const p = edgePoint[e1](i, j);
    const q = edgePoint[e2](i, j);
    const c = at(insideCorner[0], insideCorner[1]);
    // the inside corner must be on the left of p -> q (in screen coordinates, y down, "left" of the direction is the side with the negative cross product)
    const side = (q.x - p.x) * (c.y - p.y) - (q.y - p.y) * (c.x - p.x);
    const [from, to, pf, pt] = side < 0 ? [edgeId[e1](i, j), edgeId[e2](i, j), p, q] : [edgeId[e2](i, j), edgeId[e1](i, j), q, p];
    next.set(from, to);
    points.set(from, pf);
    points.set(to, pt);
  };
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const corner = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];       // a b c d
      const inn = corner.map(([ci, cj]) => val(ci, cj) >= t);
      const count = inn.filter(Boolean).length;
      if (count === 0 || count === 4) continue;
      const adjacent = [['top', 'left'], ['top', 'right'], ['right', 'bottom'], ['bottom', 'left']];       // the two edges at each corner
      const sides = [['top', 0, 1], ['right', 1, 2], ['bottom', 3, 2], ['left', 0, 3]];       // an edge and its two corners
      const crossed = sides.filter(([, p, q]) => inn[p] !== inn[q]).map(([name]) => name);
      const anyInside = corner[inn.indexOf(true)];
      if (crossed.length === 2) segment(i, j, crossed[0], crossed[1], anyInside);
      else {
        // a saddle: the centre decides which corners are cut off
        const centre = (val(i, j) + val(i + 1, j) + val(i + 1, j + 1) + val(i, j + 1)) / 4 >= t;
        for (let k = 0; k < 4; k++) if (inn[k] !== centre) segment(i, j, adjacent[k][0], adjacent[k][1], inn[k] ? corner[k] : corner[(k + 2) % 4]);
      }
    }
  }
  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let e = start;
    while (e !== undefined && !seen.has(e)) {
      seen.add(e);
      loop.push(points.get(e));
      e = next.get(e);
    }
    if (e === start && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/**
 * The field of an irregular zone: the noise (stretched to 0..1, 5th to 95th percentile) x the strength that grows from `edge` at the outline to `centre` at `reach` in.
 * @param {ExPolygon[]} base the source shape
 * @param {{ fbm2: Function }} noise
 * @param {{ scale?: number, edge?: number, centre?: number, reach?: number, octaves?: number, resolution?: number }} o
 * @returns {{ values: Float32Array, nx: number, ny: number, x0: number, y0: number, step: number, scale: number }}
 */
export function irregularField(base, noise, o = {}) {
  const s = o;
  const b = bounds(base);
  const width = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  const scale = s.scale ?? Math.max(30, width * 0.2);
  const edge = s.edge ?? 0;
  const centre = s.centre ?? 1.5;
  const threshold = s.threshold ?? 0.5;
  const octaves = s.octaves ?? 3;
  const step = Math.max(s.resolution ?? scale / 14, width / MAX_CELLS);
  const nx = Math.ceil((b.maxX - b.minX) / step) + 3;
  const ny = Math.ceil((b.maxY - b.minY) / step) + 3;
  const x0 = b.minX - step;
  const y0 = b.minY - step;
  // distance to the outline at the grid points inside the shape (0 outside)
  const dist = new Float32Array(nx * ny);
  let deepest = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const p = { x: x0 + i * step, y: y0 + j * step };
      if (!insideRegion(p, base)) continue;
      const d = edgeDistance(p, base);
      dist[j * nx + i] = d;
      if (d > deepest) deepest = d;
    }
  }
  const reach = s.reach ?? Math.max(step, 0.6 * deepest);
  // the noise of the shape, stretched so that its 5th percentile is 0 and its 95th is 1 (the raw fbm hugs the middle of its range): "threshold 0.5, centre 1" then means about half
  const raw = new Float32Array(nx * ny);
  const sample = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (dist[j * nx + i] <= 0) continue;
      const n = noise.fbm2(octaves, (x0 + i * step) / scale, (y0 + j * step) / scale);
      raw[j * nx + i] = n;
      sample.push(n);
    }
  }
  sample.sort((p, q) => p - q);
  const lo = sample[Math.floor(sample.length * 0.05)] ?? -1;
  const hi = sample[Math.floor(sample.length * 0.95)] ?? 1;
  const values = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const d = dist[j * nx + i];
      if (d <= 0) continue;
      const strength = edge + (centre - edge) * smoothstep(0, reach, d);
      values[j * nx + i] = Math.max(0, Math.min(1, (raw[j * nx + i] - lo) / Math.max(1e-6, hi - lo))) * strength;
    }
  }
  return { values, nx, ny, x0, y0, step, scale };
}

/**
 * The local maxima of a field: the grid points whose value is at least `minValue` and the greatest within `radius` world units, the strongest first, none closer than `radius` to a stronger one.
 * @returns {{ x: number, y: number, v: number }[]}
 */
export function fieldMaxima(field, { minValue = 0, radius }) {
  const { values, nx, ny, x0, y0, step } = field;
  const r = Math.max(1, Math.round(radius / step));
  const out = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const v = values[j * nx + i];
      if (v < minValue) continue;
      let top = true;
      for (let dj = -r; dj <= r && top; dj++) {
        for (let di = -r; di <= r; di++) {
          if (di * di + dj * dj > r * r) continue;
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
          const w = values[jj * nx + ii];
          if (w > v || (w === v && (dj < 0 || (dj === 0 && di < 0)))) { top = false; break; }
        }
      }
      if (top) out.push({ x: x0 + i * step, y: y0 + j * step, v });
    }
  }
  return out.sort((p, q) => q.v - p.v);
}

registerShapeType('irregular', {
  props: {
    of: { type: 'any', format: 'shape', required: true },
    scale: num({ min: 20, max: 5000, description: 'Size of the noise blobs in world units (default 20 % of the shape\'s width).' }),
    edge: num({ min: 0, max: 4, description: 'Strength of the noise at the outline (default 0: the zone keeps off the outline).' }),
    centre: num({ min: 0, max: 4, description: 'Strength of the noise reach (and beyond) in from the outline (default 1.5).' }),
    threshold: num({ min: 0.01, max: 3, description: 'The tolerance: the zone is where noise x strength is at least this (default 0.5).' }),
    reach: num({ min: 10, max: 5000, description: 'How far in from the outline the strength grows from `edge` to `centre` (default: 60 % of the deepest point of the shape).' }),
    octaves: { type: 'integer', min: 1, max: 4 },
    smooth: { type: 'integer', min: 0, max: 5, description: 'Rounds of corner cutting on the outline (default 3: the zone looks like merged bubbles, not like a grid).' },
    resolution: num({ min: 4, max: 400, description: 'The grid step in world units (default scale / 14; at most 400 cells a side).' }),
    maxVertices: { type: 'integer', min: 20, max: 1000 },
    seed: { type: 'integer' },
  },
  resolve(ctx, s, rel, resolveShape) {
    const base = resolveShape(ctx, s.of, `${rel}.of`);
    const noise = ctx.pinnedNoise('irregular', s.seed, rel);
    const threshold = s.threshold ?? 0.5;
    const field = irregularField(base, noise, s);
    const { values, nx, ny, x0, y0, step } = field;
    const smooth = s.smooth ?? 3;
    const loops = contourLoops(values, nx, ny, x0, y0, step, threshold).map((l) => chaikin(l, smooth));
    const area = (ring) => ring.reduce((n, q, i) => n + (q.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * q.y), 0) / 2;
    // (the inside is on the left of a loop, in screen coordinates that makes an outer loop negative)
    const outers = loops.filter((l) => area(l) < 0).map(toRegion);
    const holes = loops.filter((l) => area(l) > 0).map(toRegion);
    let zone = outers.length > 0 ? booleanRegions('union', outers) : [];
    if (zone.length > 0 && holes.length > 0) zone = booleanRegions('difference', zone, booleanRegions('union', holes));
    if (zone.length > 0) zone = booleanRegions('intersect', zone, base);
    const out = finish(zone, { tolerance: 0.25, open: false, max: s.maxVertices ?? 900, minArea: Math.min(300, 0.05 * totalArea(base), step * step) });
    if (out.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the irregular zone is empty (nothing in the shape reaches the threshold ${threshold})`, { hint: 'lower threshold, raise centre (or edge), or use a bigger shape' });
    return out;
  },
});

export { exPolygonArea };
