// placement/scatterCore.js - the placement core of `scatter` (pure: it reads the world through the context and the avoid set, it emits nothing).
// OWNER: G1.
//
//   runScatter(ctx, opts) -> { instances, stats }
//
//   opts.area        ExPolygon[]   where instance CENTRES may lie
//   opts.templates   [{ kind, weight, shape?, w?, h?, rot?, palette?, colorBy?, rel, ... }]  PREPARED templates (defs/scatter.js builds them; see template.js)
//   opts.avoid       AvoidSet      the clearance fields (avoid.js); `test` filters, `exact` decides
//   opts.density     (x, y) => 0..1   probability of keeping a candidate (buildDensity)
//   opts.count       number        stop after this many instances (Infinity: only fill / the attempt budget stops it)
//   opts.fill        boolean       keep going until `patience` consecutive candidates fail
//   opts.patience    number        consecutive failures that end a fill (default 600)
//   opts.maxAttempts number        hard budget of candidates
//   opts.gap         number|null   clear distance between two instances of this op (null: instances may overlap)
//   opts.spacing     number        minimum centre-to-centre distance between two instances (0: none)
//   opts.colorNoise  (x, y) => -1..1   the field behind colorBy "noise"
//
// An INSTANCE is { attempt, k, x, y, R, tpl, region, rings, rect?, color } where `region` is the ExPolygon[] of the shape moved to (x, y) (UNROUNDED, for
// the emitter), `rings` its outer rings rounded to whole numbers (what the clearance checks measured), R the radius of a disc around (x, y) that holds it,
// `rect` { w, h, rot } for a rect template, `decor` { scale, flip } for a decor template (its ring is the footprint of the type, scaled; the template carries the
// registry entry as `decorType`).
//
// Determinism. Candidate `a` draws everything from its OWN stream ctx.rngFor(`att:${a}`): its position, the density draw, the template, the ranges, the
// colour. Whether it is accepted depends only on the instances accepted before it, so raising `count` EXTENDS the result (the first N instances are the same
// points) and adding an avoid item removes some instances without re-shaping the others.
//
// Order of the tests (cheap to expensive): inside the area, density, the position against every field (radius 0), draw the instance, the fields with its
// radius, spacing to the instances of this run (bounding circles first, exact polygon gaps when close), and the exact verdict against the real polygons.

import { rectToPolygon, polygonBounds, decorFootprintPolygon } from '../../bridge/editorBridge.js';
import { boundsOfRegions, regularPolygon, roundRing } from '../../geom/poly.js';
import { pointInEx } from '../../geom/region.js';
import { AgentError } from '../../kernel/errors.js';
import { childPath, exactlyOne } from '../params.js';
import { ringGap } from '../../geom/segment.js';
import { SpatialHash } from '../../geom/spatialhash.js';
import { concretise, atOrigin, pickTemplate, pickColor, draw, rollDecorLook } from './template.js';

const HASH = 300;
/** Candidates whose shape cannot be resolved this many times in a row end the run with the shape's own error. */
const SHAPE_FAIL_LIMIT = 25;

// ---- density ---------------------------------------------------------------------------------------------

const DENSITY_FORMS = ['noise', 'radial', 'inside'];

/** Static check of a `density` param: one item or a list (their product); an item has exactly one of noise / radial / inside. */
export function checkDensity(value, path, errors) {
  const list = Array.isArray(value) ? value : [value];
  list.forEach((d, i) => {
    const at = Array.isArray(value) ? childPath(path, i) : path;
    if (d === null || typeof d !== 'object' || Array.isArray(d)) {
      errors.push({ path: at, message: 'a density is an object { noise | radial | inside: {...} } or a list of them' });
      return;
    }
    for (const k of Object.keys(d)) if (!DENSITY_FORMS.includes(k)) errors.push({ path: childPath(at, k), message: `unknown property (use ${DENSITY_FORMS.join(', ')})` });
    const forms = exactlyOne(d, DENSITY_FORMS, at, errors);
    if (forms.length !== 1) return;
    const form = forms[0];
    const body = d[form];
    const f = childPath(at, form);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      errors.push({ path: f, message: 'expected an object' });
      return;
    }
    const known = { noise: ['scale', 'min', 'max', 'octaves', 'seed'], radial: ['at', 'r0', 'r1', 'invert'], inside: ['shape', 'in', 'out'] }[form];
    for (const k of Object.keys(body)) if (!known.includes(k)) errors.push({ path: childPath(f, k), message: `unknown property (use ${known.join(', ')})` });
    const num = (k, lo, hi) => {
      if (body[k] !== undefined && !(Number.isFinite(body[k]) && body[k] >= lo && body[k] <= hi)) errors.push({ path: childPath(f, k), message: `expected a number from ${lo} to ${hi}` });
    };
    if (form === 'noise') {
      num('scale', 5, 100000);
      num('min', -1, 1);
      num('max', -1, 1);
      if (body.min !== undefined && body.max !== undefined && !(body.max > body.min)) errors.push({ path: f, message: '"max" must be larger than "min"' });
      if (body.octaves !== undefined && !(Number.isInteger(body.octaves) && body.octaves >= 1 && body.octaves <= 5)) errors.push({ path: childPath(f, 'octaves'), message: 'expected an integer from 1 to 5' });
      if (body.seed !== undefined && !Number.isInteger(body.seed)) errors.push({ path: childPath(f, 'seed'), message: 'expected an integer' });
    } else if (form === 'radial') {
      if (body.at === undefined) errors.push({ path: f, message: 'a radial density needs "at" (a point)' });
      if (!(Number.isFinite(body.r1) && body.r1 > 0)) errors.push({ path: childPath(f, 'r1'), message: 'a radial density needs "r1" > 0 (the distance where the density reaches 0)' });
      num('r0', 0, 100000);
      if (body.r0 !== undefined && Number.isFinite(body.r1) && !(body.r1 > body.r0)) errors.push({ path: f, message: '"r1" must be larger than "r0"' });
    } else {
      if (body.shape === undefined) errors.push({ path: f, message: 'an inside density needs "shape" (a ShapeSpec or an "@ref")' });
      num('in', 0, 1);
      num('out', 0, 1);
    }
  });
}

/**
 * The density of a `density` param as a function (x, y) => 0..1 (the product of the items; undefined = 1 everywhere). Points and shapes resolve through the
 * context, so an op sees only what is above it.
 * @param {import('../context.js').OpContext} ctx
 * @param {unknown} spec
 * @param {string} [rel]
 * @returns {(x: number, y: number) => number}
 */
export function buildDensity(ctx, spec, rel = 'density') {
  if (spec === undefined) return () => 1;
  const list = Array.isArray(spec) ? spec : [spec];
  const fns = list.map((d, i) => {
    const at = Array.isArray(spec) ? `${rel}[${i}]` : rel;
    if (d.noise) {
      const n = ctx.pinnedNoise('density', d.noise.seed, i);
      const { scale = 600, min = -0.3, max = 0.4, octaves = 2 } = d.noise;
      return (x, y) => Math.max(0, Math.min(1, (n.fbm2(octaves, x / scale, y / scale) - min) / (max - min)));
    }
    if (d.radial) {
      const c = ctx.point(d.radial.at, `${at}.radial.at`);
      const { r0 = 0, r1, invert = false } = d.radial;
      return (x, y) => {
        const v = Math.max(0, Math.min(1, 1 - (Math.hypot(x - c.x, y - c.y) - r0) / (r1 - r0)));
        return invert ? 1 - v : v;
      };
    }
    const region = ctx.shape(d.inside.shape, `${at}.inside.shape`);
    const boxes = region.map((ex) => polygonBounds(ex.points));
    const { in: inside = 1, out = 0.1 } = d.inside;
    return (x, y) => (pointInEx(region, { x, y }, 0, boxes) >= 0 ? inside : out);
  });
  return (x, y) => {
    let p = 1;
    for (const f of fns) p *= f(x, y);
    return p;
  };
}

// ---- one instance ----------------------------------------------------------------------------------------

const move = (ring, x, y) => ring.map((p) => ({ x: p.x + x, y: p.y + y }));

/** The geometry of instance `tpl` at (x, y): { region, rings, R, rect? }; draws its ranges from `rng`. */
function makeInstance(ctx, tpl, x, y, rng) {
  if (tpl.kind === 'rect') {
    const w = Math.max(1, Math.round(draw(tpl.w, rng)));
    const h = Math.max(1, Math.round(draw(tpl.h, rng)));
    const rot = Math.round(tpl.rot === 'any' ? rng.range(0, 180) : draw(tpl.rot ?? 0, rng));
    const ring = rectToPolygon({ centerX: x, centerY: y, width: w, height: h, rotationDeg: rot });
    return { region: null, rings: [roundRing(ring)], R: Math.hypot(w, h) / 2 + 0.75, rect: { w, h, rot } };
  }
  if (tpl.kind === 'decor') {
    const { scale, flip } = rollDecorLook(tpl, rng);
    const ring = roundRing(decorFootprintPolygon({ x, y, scale }, tpl.decorType.footprint));
    let R = 0;
    for (const p of ring) R = Math.max(R, Math.hypot(p.x - x, p.y - y));
    return { region: null, rings: [ring], R: R + 0.75, decor: { scale, flip } };
  }
  // a point is a tiny hexagon around its position (not rounded: a ring that small would collapse); it is only ever MEASURED, the emitter makes the point
  if (tpl.kind === 'point') return { region: null, rings: [regularPolygon({ cx: x, cy: y, r: 0.5, sides: 6 })], R: 0.75 };
  const spec = atOrigin(concretise(tpl.shape, rng));
  const origin = ctx.shape(spec, tpl.rel);
  let R = 0;
  for (const ex of origin) for (const p of ex.points) R = Math.max(R, Math.hypot(p.x, p.y));
  const region = origin.map((ex) => ({ points: move(ex.points, x, y), holes: ex.holes.map((h) => move(h, x, y)) }));
  return { region, rings: region.map((ex) => roundRing(ex.points)), R: R + 0.75 };
}

// ---- the run ---------------------------------------------------------------------------------------------

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} opts see the header
 * @returns {{ instances: any[], stats: { attempts: number, placed: number, rejected: Record<string, number>, byTemplate: number[], stopped: string } }}
 */
export function runScatter(ctx, opts) {
  const { area, templates, avoid, density = () => 1, count = Infinity, fill = false, patience = 600, maxAttempts, gap = null, spacing = 0, colorNoise = () => 0 } = opts;
  const box = boundsOfRegions(area);
  const boxes = area.map((ex) => polygonBounds(ex.points));
  const instances = [];
  const hash = new SpatialHash(HASH);
  let maxR = 0;
  const stats = { attempts: 0, placed: 0, rejected: {}, byTemplate: templates.map(() => 0), stopped: 'attempts' };
  let streak = 0;
  let shapeFails = 0;
  let lastShapeError = null;
  const reject = (reason) => {
    stats.rejected[reason] = (stats.rejected[reason] ?? 0) + 1;
    streak += 1;
  };
  const tooClose = (g) => (gap > 0 ? g < gap : g <= 0);

  const crowded = (x, y, R, rings) => {
    if (gap === null && !(spacing > 0)) return false; // instances may overlap and sit anywhere: nothing to measure
    const reachCells = Math.ceil((R + maxR + Math.max(gap ?? 0, spacing)) / HASH);
    return hash.someAround(x, y, reachCells, (o) => {
      const d = Math.hypot(o.x - x, o.y - y);
      if (spacing > 0 && d < spacing) return true;
      if (gap === null) return false;
      if (d >= o.R + R + gap) return false; // the bounding discs are far enough apart: the shapes are too
      for (const a of rings) for (const b of o.rings) if (tooClose(ringGap(a, b, gap > 0 ? gap : 0.0001))) return true;
      return false;
    });
  };

  for (let a = 0; a < maxAttempts; a++) {
    if (instances.length >= count) {
      stats.stopped = 'count';
      break;
    }
    if (fill && streak >= patience) {
      stats.stopped = 'saturated';
      break;
    }
    stats.attempts += 1;
    const rng = ctx.rngFor(`att:${a}`);
    const x = Math.round(box.minX + rng.next() * (box.maxX - box.minX));
    const y = Math.round(box.minY + rng.next() * (box.maxY - box.minY));
    const u = rng.next();
    if (pointInEx(area, { x, y }, 0, boxes) < 0) {
      reject('outside');
      continue;
    }
    if (u >= density(x, y)) {
      reject('density');
      continue;
    }
    const near = avoid.test(x, y, 0);
    if (near) {
      reject(near.label);
      continue;
    }
    const tpl = pickTemplate(templates, rng);
    let inst;
    try {
      inst = makeInstance(ctx, tpl, x, y, rng);
      shapeFails = 0;
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      lastShapeError = err;
      shapeFails += 1;
      if (shapeFails >= SHAPE_FAIL_LIMIT) throw lastShapeError; // the template itself is broken: say so instead of looping
      reject('shape');
      continue;
    }
    if (inst.rings.every((r) => r.length < 3)) {
      reject('shape');
      continue;
    }
    const far = avoid.test(x, y, inst.R);
    if (far) {
      reject(far.label);
      continue;
    }
    if (crowded(x, y, inst.R, inst.rings)) {
      reject('spacing');
      continue;
    }
    const verdict = avoid.exact(inst.rings, { slack: 0 });
    if (verdict) {
      reject('exact');
      continue;
    }
    const k = instances.length;
    const instance = { attempt: a, k, x, y, R: inst.R, tpl, region: inst.region, rings: inst.rings, rect: inst.rect, decor: inst.decor, color: pickColor(tpl.palette, tpl.colorBy, k, rng, colorNoise(x, y)) };
    instances.push(instance);
    stats.byTemplate[templates.indexOf(tpl)] += 1;
    maxR = Math.max(maxR, inst.R);
    hash.addPoint(instance, x, y);
    streak = 0;
  }
  stats.placed = instances.length;
  return { instances, stats };
}
