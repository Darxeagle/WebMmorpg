// ShapeSpec: the ONE grammar for "an area", used by every polygon-consuming op (polygon.add, zone.add,
// colorZone.add ...) and by selectors (`within`) instead of one op variant per shape kind.
//
//   [ [x,y], ... ]                         shorthand for { type: 'points', points }
//   "@alias" / "@alias.outline"            shorthand for { type: 'ref', ref }
//   { type: 'points',  points: [Pt...] }
//   { type: 'rect',    cx, cy | at, w, h, rot? }            rot in degrees, clockwise on screen (y down), 0 = +x
//   { type: 'regular', cx, cy | at, r, sides, rot? }        vertex 0 at angle rot
//   { type: 'ellipse', cx, cy | at, rx, ry, rot?, n? }
//   { type: 'blob',    cx, cy | at, r | rx+ry, rot?, n?, roughness?, octaves?, seed? }   seeded, always simple
//   { type: 'roundedRect', cx, cy | at, w, h, rot?, radius }
//   { type: 'strip',   path, width, cap?, join?, closed?, smooth? }   stroke of a centre line (Clipper)
//   { type: 'offset',  of: <shape>, delta, join? }                    grow (+) / shrink (-)
//   { type: 'boolean', op: union|intersect|difference|xor, a: [<shape>...], b?: [<shape>...] }
//   { type: 'ref',     ref: "@alias" | select: <selector> }          outline(s) of existing shapes
//   { type: 'territory', inset? }                                    the map's playable area
//
// Resolution yields a REGION (ExPolygon[]: outer ring + holes) of UNROUNDED coordinates; rounding, hole
// handling and repair happen once, in the emit layer. Derived geometry (strip/offset/boolean/territory) is thinned
// with a Douglas-Peucker pass (max deviation about 1.5 units, less for small shapes).

import { validateValue, childPath } from '../cli/schema.js';
import { rectToPolygon, roundPoints } from '../bridge/editorBridge.js';
import { regularPolygon, ellipsePolygon, roundedRectPolygon, blobPolygon, smoothPath, dedupeRing, dedupePath, polygonProblems, boundsOfRegions, toRegion } from '../geom/poly.js';
import { booleanRegions, offsetRegions, strokePath, simplifyRegions } from '../geom/clip.js';
import { registerFormat, checkFormats } from './formats.js';
import { readPath, readSmooth } from './points.js';
import { centre, checkCentre, readCentre, exactlyOne } from './params.js';
import { refProblem } from './refs.js';
import { extraShapeTypes, allShapeTypeNames } from './shapeRegistry.js';
import { COORD_LIMIT } from './util.js';
import { OPS_CODES } from './codes.js';

const num = (extra = {}) => ({ type: 'number', ...extra });
/** A length in world units: at least 1, at most twice the coordinate limit. */
const size = (extra = {}) => num({ min: 1, max: 2 * COORD_LIMIT, ...extra });
const SHAPE = { type: 'any', format: 'shape' };
const SMOOTH = { type: 'any', format: 'smooth' };

/** Per-type property declarations (schema language + format markers). */
const TYPES = {
  points: { props: { points: { type: 'any', format: 'path', minPoints: 3, required: true } } },
  rect: { props: { ...centre, w: size({ required: true }), h: size({ required: true }), rot: num() }, centred: true },
  regular: { props: { ...centre, r: size({ required: true }), sides: { type: 'integer', min: 3, max: 128, required: true }, rot: num() }, centred: true },
  ellipse: { props: { ...centre, rx: size({ required: true }), ry: size({ required: true }), rot: num(), n: { type: 'integer', min: 8, max: 256 } }, centred: true },
  blob: {
    props: { ...centre, r: size(), rx: size(), ry: size(), rot: num(), n: { type: 'integer', min: 8, max: 256 }, roughness: num({ min: 0, max: 0.7 }), octaves: { type: 'integer', min: 1, max: 5 }, seed: { type: 'integer' } },
    centred: true,
  },
  roundedRect: { props: { ...centre, w: size({ required: true }), h: size({ required: true }), rot: num(), radius: num({ min: 0, max: 2 * COORD_LIMIT, required: true }) }, centred: true },
  strip: {
    props: {
      path: { type: 'any', format: 'path', minPoints: 2, required: true },
      width: size({ required: true }),
      cap: { type: 'string', enum: ['round', 'butt', 'square'] },
      join: { type: 'string', enum: ['round', 'miter', 'square'] },
      closed: { type: 'boolean' },
      smooth: SMOOTH,
      arcTolerance: num({ min: 0.05, max: 20 }),
    },
  },
  offset: { props: { of: { ...SHAPE, required: true }, delta: num({ min: -2 * COORD_LIMIT, max: 2 * COORD_LIMIT, required: true }), join: { type: 'string', enum: ['round', 'miter', 'square'] } } },
  boolean: {
    props: {
      op: { type: 'string', enum: ['union', 'intersect', 'difference', 'xor'], required: true },
      a: { type: 'array', minItems: 1, required: true, items: SHAPE },
      b: { type: 'array', items: SHAPE },
    },
  },
  ref: { props: { ref: { type: 'string' }, select: { type: 'any', format: 'target' } } },
  territory: { props: { inset: num({ min: 0, max: 2 * COORD_LIMIT }) } },
};

/** The built-in ShapeSpec types (shapeSpec.js). Types registered by other files (shapeRegistry.js) are in shapeTypeNames(). */
export const SHAPE_TYPES = Object.freeze(Object.keys(TYPES));

/** Every ShapeSpec type name that exists right now: the built-in ones, then the registered ones in registration order. */
export const shapeTypeNames = allShapeTypeNames;

/**
 * Brings the accepted shorthands to the object form. Returns { spec } or { problem }.
 * @param {unknown} input
 * @returns {{ spec: any }|{ problem: string }}
 */
export function normalizeSpec(input) {
  if (typeof input === 'string') {
    return input.startsWith('@') ? { spec: { type: 'ref', ref: input } } : { problem: `expected a ShapeSpec object, an array of points or an "@alias", got ${JSON.stringify(input)}` };
  }
  if (Array.isArray(input)) return { spec: { type: 'points', points: input } };
  if (input && typeof input === 'object') {
    if (input.type !== undefined) return { spec: input };
    if ('ref' in input || 'select' in input) return { spec: { ...input, type: 'ref' } };
    if ('points' in input) return { spec: { ...input, type: 'points' } };
    return { problem: `missing "type" (one of ${shapeTypeNames().join(', ')})` };
  }
  return { problem: `expected a ShapeSpec object, an array of points or an "@alias", got ${input === null ? 'null' : typeof input}` };
}

/** Static check of a ShapeSpec value (recursive); pushes path-qualified errors. */
export function checkShapeSpec(input, path, errors) {
  const norm = normalizeSpec(input);
  if ('problem' in norm) {
    errors.push({ path, message: norm.problem });
    return;
  }
  const spec = norm.spec;
  const def = TYPES[spec.type] ?? extraShapeTypes().get(spec.type);
  if (!def) {
    errors.push({ path: childPath(path, 'type'), message: `unknown shape type ${JSON.stringify(spec.type)} (known: ${shapeTypeNames().join(', ')})` });
    return;
  }
  const checked = validateValue({ type: 'object', properties: { type: { type: 'string', required: true }, ...def.props } }, spec, path);
  errors.push(...checked.errors);
  if (checked.errors.length > 0) return;
  checkFormats(def.props, spec, path, errors);
  if (def.centred) checkCentre(spec, path, errors);
  if (def.check) def.check(spec, path, errors);
  if (spec.type === 'blob' && spec.r === undefined && (spec.rx === undefined || spec.ry === undefined)) errors.push({ path, message: 'a blob needs "r" or both "rx" and "ry"' });
  if (spec.type === 'ref') {
    const given = exactlyOne(spec, ['ref', 'select'], path, errors, { explain: '"ref" is an @alias, "select" a selector' });
    if (given.length === 1 && given[0] === 'ref') {
      const problem = refProblem(spec.ref);
      if (problem) errors.push({ path: childPath(path, 'ref'), message: problem });
    }
  }
}

registerFormat('shape', (value, path, errors) => checkShapeSpec(value, path, errors));

// ---- resolution -------------------------------------------------------------------------------------------

const copyRing = (ring) => ring.map((p) => ({ x: p.x, y: p.y }));

/** Simplification tolerance for derived geometry: 1.5 units for big shapes, down to 0.5 for small ones. */
function derivedTolerance(regions) {
  const b = boundsOfRegions(regions);
  if (!b) return 0;
  const diag = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  return Math.min(1.5, Math.max(0.5, diag * 0.004));
}

function derived(ctx, regions, rel, what, hint) {
  const out = simplifyRegions(regions, derivedTolerance(regions));
  if (out.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: ${what} produced nothing`, { hint });
  return out;
}

/**
 * Outline region of existing shapes (copies; never aliases the model). Points have no outline: they are skipped when the
 * reference also holds areas (a feature such as a hamlet is walls, ground AND gate points: "@hamlet.outline" is its areas),
 * and a reference that holds ONLY points is the error.
 */
export function outlineRegions(ctx, shapes, rel) {
  const areas = shapes.filter((sh) => sh.kind !== 'point');
  if (areas.length === 0) {
    const sh = shapes.find((x) => x.kind === 'point');
    if (sh) ctx.fail(OPS_CODES.E_SHAPE, `${rel}: a point has no outline`, { hint: 'reference polygons, rects, grids, zones, colour zones or roads', where: { kind: 'point', id: sh.id, name: sh.name } });
  }
  return areas.map((sh) => ({ points: copyRing(sh.polygon), holes: (sh.holes ?? []).map(copyRing) }));
}

/**
 * Resolves a ShapeSpec to a region (ExPolygon[]) of unrounded coordinates.
 * @param {import('./context.js').OpContext} ctx
 * @param {unknown} input the spec (already statically checked by prepareBatch; re-checked here for library callers)
 * @param {string} rel path of the spec relative to the op ("shape", "shape.of", "shape.a[1]"); also names the rng stream
 * @returns {import('../geom/poly.js').ExPolygon[]}
 */
export function resolveShape(ctx, input, rel = 'shape') {
  const errors = [];
  checkShapeSpec(input, rel, errors);
  if (errors.length > 0) ctx.fail(OPS_CODES.E_SHAPE, `${errors[0].path}: ${errors[0].message}`);
  const s = normalizeSpec(input).spec;
  switch (s.type) {
    case 'points': {
      const pts = dedupeRing(readPath(ctx, s.points, `${rel}.points`));
      const rounded = roundPoints(pts);
      const problems = polygonProblems(dedupeRing(rounded));
      if (problems.length > 0) {
        ctx.fail(OPS_CODES.E_NOT_SIMPLE, `${rel}: the polygon is not simple (${problems.join(', ')})`, {
          hint: 'reorder the vertices so the outline does not cross itself, or build it with a boolean shape',
          where: { kind: 'polygon', x: Math.round(pts[0].x), y: Math.round(pts[0].y) },
        });
      }
      return [toRegion(pts)];
    }
    case 'rect': {
      const c = readCentre(ctx, s, `${rel}.at`);
      return [toRegion(rectToPolygon({ centerX: c.x, centerY: c.y, width: s.w, height: s.h, rotationDeg: s.rot ?? 0 }))];
    }
    case 'regular': {
      const c = readCentre(ctx, s, `${rel}.at`);
      return [toRegion(regularPolygon({ cx: c.x, cy: c.y, r: s.r, sides: s.sides, rotDeg: s.rot ?? 0 }))];
    }
    case 'ellipse': {
      const c = readCentre(ctx, s, `${rel}.at`);
      return [toRegion(ellipsePolygon({ cx: c.x, cy: c.y, rx: s.rx, ry: s.ry, rotDeg: s.rot ?? 0, n: s.n ?? 48 }))];
    }
    case 'roundedRect': {
      const c = readCentre(ctx, s, `${rel}.at`);
      return [toRegion(roundedRectPolygon({ cx: c.x, cy: c.y, w: s.w, h: s.h, rotDeg: s.rot ?? 0, radius: s.radius }))];
    }
    case 'blob': {
      const c = readCentre(ctx, s, `${rel}.at`);
      const rng = ctx.pinnedRng('blob', s.seed, `shape:${rel}`);
      return [toRegion(blobPolygon({ cx: c.x, cy: c.y, rx: s.rx ?? s.r, ry: s.ry ?? s.r, rotDeg: s.rot ?? 0, n: s.n ?? 48, roughness: s.roughness ?? 0.25, octaves: s.octaves ?? 3, rng }))];
    }
    case 'strip': {
      let path = dedupePath(readPath(ctx, s.path, `${rel}.path`));
      const smooth = readSmooth(s.smooth);
      if (smooth) path = smoothPath(path, { ...smooth, closed: s.closed === true });
      const closed = s.closed === true;
      if (path.length < (closed ? 3 : 2)) ctx.fail(OPS_CODES.E_PARAM, `${rel}.path: needs at least ${closed ? 3 : 2} distinct points`);
      const regions = strokePath(path, s.width, { closed, cap: s.cap ?? 'round', join: s.join ?? 'round', arcTolerance: s.arcTolerance ?? 0.5 });
      return derived(ctx, regions, rel, 'strip', 'check the path and the width');
    }
    case 'offset': {
      const base = resolveShape(ctx, s.of, `${rel}.of`);
      const regions = offsetRegions(base, s.delta, { join: s.join ?? 'round' });
      return derived(ctx, regions, rel, `offset by ${s.delta}`, s.delta < 0 ? 'the shape is smaller than twice the inset; use a smaller negative delta' : 'check the source shape');
    }
    case 'boolean': {
      const a = s.a.flatMap((sub, i) => resolveShape(ctx, sub, `${rel}.a[${i}]`));
      const b = (s.b ?? []).flatMap((sub, i) => resolveShape(ctx, sub, `${rel}.b[${i}]`));
      const regions = booleanRegions(s.op, a, b);
      return derived(ctx, regions, rel, `boolean ${s.op}`, s.op === 'intersect' ? 'the operands do not overlap' : 'the operation left nothing');
    }
    case 'ref': {
      const shapes = s.ref !== undefined ? ctx.refShapes(s.ref, `${rel}.ref`, 'shape') : ctx.select(s.select, `${rel}.select`, { allowEmpty: false });
      if (shapes.length === 0) ctx.fail(OPS_CODES.E_EMPTY_TARGET, `${rel}: the reference matches no shape`, { hint: 'the op that defines the alias created nothing, or its shapes were deleted' });
      return outlineRegions(ctx, shapes, rel);
    }
    case 'territory': {
      const t = ctx.requireTerritory(rel);
      const base = t.polygons.map((p) => toRegion(copyRing(p)));
      if (!(s.inset > 0)) return base;
      return derived(ctx, offsetRegions(base, -s.inset, { join: 'miter' }), rel, `territory inset ${s.inset}`, 'the inset is larger than the territory');
    }
    default: {
      const registered = extraShapeTypes().get(s.type);
      if (registered) return registered.resolve(ctx, s, rel, resolveShape);
      return ctx.fail(OPS_CODES.E_SHAPE, `${rel}: unknown shape type ${JSON.stringify(s.type)}`);
    }
  }
}

