// Selector grammar: one way to say "these shapes", shared by edit ops (`target`), `select`, ShapeSpec refs and
// (later) queries.
//
//   target   := "@name" | "@name.prop" | "<shape id>" | <selector> | [ target, ... ]      (an array is a union; @name: refs.js)
//   selector := {
//     kind:  'rect'|'polygon'|'grid'|'zone'|'point'|'decor'|'colorZone'|'road'|'bakedObstacle' (or an array of them)
//     ids: [id...]            name: "exact"           nameMatch: "regex"
//     tag: "<as>"             persisted feature tag (the genTag of an earlier apply): the feature AND its descendants (the children it
//                             was made of, the children hung under it), unless descendants: false
//     descendants: boolean    with tag / group: false = the feature's own shapes only (default true: the whole subtree)
//     group: "<id or name>"   color: "#rrggbb"
//     has: { field: value }   equality on any field of the shape (kind, color, npc ...)
//     bbox: { minX, minY, maxX, maxY, mode?: 'intersects'|'inside' }  or "@alias.bounds"
//     near: { x, y, r } | { at, r }   within distance r of a point (0 for a shape that contains it)
//     within: <ShapeSpec>     the shape's reference point lies inside the region
//     not: <selector>         limit: N (first N in painter order)
//   }
//
// All keys of one selector combine with AND. The result is always in painter order of the map (iterShapes order),
// so selections are deterministic.

import { childPath } from '../cli/schema.js';
import { normalizeColor } from '../kernel/color.js';
import { shapeBounds } from '../doc/shapes.js';
import { pointInPolygonWithHoles } from '../bridge/editorBridge.js';
import { relationToShape } from '../query/geometry.js';
import { registerFormat } from './formats.js';
import { checkShapeSpec, resolveShape } from './shapeSpec.js';
import { checkPoint, readPoint, registerSelectorHooks } from './points.js';
import { refProblem } from './refs.js';
import { deepEqual, isPlainObject } from './util.js';
import { referencePoint } from './transform.js';
import { subtreeMemberIds } from './feature.js';
import { OPS_CODES } from './codes.js';

export const SELECTOR_KEYS = Object.freeze(['kind', 'ids', 'name', 'nameMatch', 'tag', 'descendants', 'group', 'color', 'has', 'bbox', 'near', 'within', 'not', 'limit']);
export const SHAPE_KINDS = Object.freeze(['rect', 'polygon', 'grid', 'zone', 'point', 'decor', 'colorZone', 'road', 'bakedObstacle']);

const brief = (v) => (typeof v === 'string' ? JSON.stringify(v) : Array.isArray(v) ? `array(${v.length})` : v === null ? 'null' : typeof v);

// ---- static checks --------------------------------------------------------------------------------------------

function checkOne(value, path, errors) {
  if (typeof value === 'string') {
    if (value.startsWith('@')) {
      const problem = refProblem(value);
      if (problem) errors.push({ path, message: problem });
    } else if (value.length === 0) errors.push({ path, message: 'an empty string is not a shape id' });
    return;
  }
  if (!isPlainObject(value)) {
    errors.push({ path, message: `expected an "@alias", a shape id, a selector object or an array of those, got ${brief(value)}` });
    return;
  }
  checkSelector(value, path, errors);
}

/** Static check of a selector object. */
export function checkSelector(sel, path, errors) {
  for (const key of Object.keys(sel)) {
    if (!SELECTOR_KEYS.includes(key)) errors.push({ path: childPath(path, key), message: `unknown selector key (use ${SELECTOR_KEYS.join(', ')})` });
  }
  const at = (k) => childPath(path, k);
  if (sel.kind !== undefined) {
    const kinds = Array.isArray(sel.kind) ? sel.kind : [sel.kind];
    if (kinds.length === 0 || kinds.some((k) => !SHAPE_KINDS.includes(k))) errors.push({ path: at('kind'), message: `expected one or more of ${SHAPE_KINDS.join(', ')}, got ${brief(sel.kind)}` });
  }
  if (sel.ids !== undefined && !(Array.isArray(sel.ids) && sel.ids.every((i) => typeof i === 'string'))) errors.push({ path: at('ids'), message: 'expected an array of shape id strings' });
  for (const key of ['name', 'tag', 'group', 'color']) {
    if (sel[key] !== undefined && typeof sel[key] !== 'string') errors.push({ path: at(key), message: `expected a string, got ${brief(sel[key])}` });
  }
  if (sel.nameMatch !== undefined) {
    if (typeof sel.nameMatch !== 'string') errors.push({ path: at('nameMatch'), message: `expected a regular expression string, got ${brief(sel.nameMatch)}` });
    else {
      try {
        new RegExp(sel.nameMatch);
      } catch (err) {
        errors.push({ path: at('nameMatch'), message: `invalid regular expression: ${err.message}` });
      }
    }
  }
  if (sel.descendants !== undefined) {
    if (typeof sel.descendants !== 'boolean') errors.push({ path: at('descendants'), message: `expected true or false, got ${brief(sel.descendants)}` });
    else if (sel.tag === undefined && sel.group === undefined) errors.push({ path: at('descendants'), message: 'descendants goes with "tag" or "group" (it says whether the children of that feature are included)' });
  }
  if (sel.has !== undefined && !isPlainObject(sel.has)) errors.push({ path: at('has'), message: 'expected an object { field: value }' });
  if (sel.bbox !== undefined) {
    if (typeof sel.bbox === 'string') {
      const problem = refProblem(sel.bbox);
      if (problem) errors.push({ path: at('bbox'), message: problem });
    } else if (!isPlainObject(sel.bbox) || !['minX', 'minY', 'maxX', 'maxY'].every((k) => Number.isFinite(sel.bbox[k]))) {
      errors.push({ path: at('bbox'), message: 'expected { minX, minY, maxX, maxY, mode? } or an "@alias.bounds" reference' });
    } else if (sel.bbox.mode !== undefined && !['intersects', 'inside'].includes(sel.bbox.mode)) {
      errors.push({ path: childPath(at('bbox'), 'mode'), message: 'expected "intersects" or "inside"' });
    }
  }
  if (sel.near !== undefined) {
    const n = sel.near;
    if (!isPlainObject(n) || !(Number.isFinite(n.r) && n.r >= 0)) errors.push({ path: at('near'), message: 'expected { x, y, r } or { at, r } with r >= 0' });
    else if (n.at !== undefined) checkPoint(n.at, childPath(at('near'), 'at'), errors);
    else if (!(Number.isFinite(n.x) && Number.isFinite(n.y))) errors.push({ path: at('near'), message: 'expected { x, y, r } or { at, r }' });
  }
  if (sel.within !== undefined) checkShapeSpec(sel.within, at('within'), errors);
  if (sel.not !== undefined) checkOne(sel.not, at('not'), errors);
  if (sel.limit !== undefined && !(Number.isInteger(sel.limit) && sel.limit >= 1)) errors.push({ path: at('limit'), message: `expected an integer >= 1, got ${brief(sel.limit)}` });
}

/** Static check of a target (string | selector | array of those). */
export function checkTarget(value, path, errors) {
  if (Array.isArray(value)) {
    if (value.length === 0) errors.push({ path, message: 'an empty array selects nothing' });
    value.forEach((v, i) => {
      if (Array.isArray(v)) errors.push({ path: childPath(path, i), message: 'targets cannot be nested arrays' });
      else checkOne(v, childPath(path, i), errors);
    });
    return;
  }
  checkOne(value, path, errors);
}

registerFormat('target', (value, path, errors) => checkTarget(value, path, errors));

// a selector object is also accepted where a point is expected (its matches' mean reference point), see points.js
registerSelectorHooks({
  check: (value, path, errors) => {
    if (Object.keys(value).length === 0) errors.push({ path, message: 'a selector used as a point needs at least one key (e.g. {"kind":"point","name":"Spawn"})' });
    else checkSelector(value, path, errors);
  },
});

// ---- evaluation -----------------------------------------------------------------------------------------------

function boundsOverlap(a, b) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** Member ids of the groups `predicate` accepts; a FEATURE group (genTag) brings its descendants along unless `descendants` is false. */
function memberIdsOf(ctx, predicate, descendants) {
  const ids = new Set();
  for (const g of ctx.model.groups) {
    if (!predicate(g)) continue;
    if (typeof g.genTag === 'string') for (const id of subtreeMemberIds(ctx.model, g.genTag, { descendants })) ids.add(id);
    else for (const id of g.memberIds) ids.add(id);
  }
  return ids;
}

function matchSelector(ctx, sel, rel, all) {
  const errors = [];
  checkSelector(sel, rel, errors);
  if (errors.length > 0) ctx.fail(OPS_CODES.E_SELECTOR, `${errors[0].path}: ${errors[0].message}`);
  let list = all;
  if (sel.kind !== undefined) {
    const kinds = new Set(Array.isArray(sel.kind) ? sel.kind : [sel.kind]);
    list = list.filter((s) => kinds.has(s.kind));
  }
  if (sel.ids !== undefined) {
    const ids = new Set(sel.ids);
    list = list.filter((s) => ids.has(s.id));
  }
  if (sel.name !== undefined) list = list.filter((s) => s.name === sel.name);
  if (sel.nameMatch !== undefined) {
    const re = new RegExp(sel.nameMatch);
    list = list.filter((s) => re.test(s.name));
  }
  if (sel.tag !== undefined) {
    const ids = memberIdsOf(ctx, (g) => g.genTag === sel.tag && !ctx.hiddenTags.has(g.genTag), sel.descendants !== false);
    list = list.filter((s) => ids.has(s.id));
  }
  if (sel.group !== undefined) {
    const ids = memberIdsOf(ctx, (g) => g.id === sel.group || g.name === sel.group, sel.descendants !== false);
    list = list.filter((s) => ids.has(s.id));
  }
  if (sel.color !== undefined) {
    const want = normalizeColor(sel.color);
    list = list.filter((s) => typeof s.raw.color === 'string' && normalizeColor(s.raw.color) === want);
  }
  if (sel.has !== undefined) list = list.filter((s) => Object.entries(sel.has).every(([k, v]) => deepEqual(s.raw[k], v)));
  if (sel.bbox !== undefined) {
    const box = typeof sel.bbox === 'string' ? ctx.refBounds(sel.bbox, `${rel}.bbox`) : sel.bbox;
    const inside = (sel.bbox.mode ?? 'intersects') === 'inside';
    list = list.filter((s) => {
      const b = shapeBounds(s);
      return inside ? b.minX >= box.minX && b.maxX <= box.maxX && b.minY >= box.minY && b.maxY <= box.maxY : boundsOverlap(b, box);
    });
  }
  if (sel.near !== undefined) {
    const p = sel.near.at !== undefined ? readPoint(ctx, sel.near.at, `${rel}.near.at`) : { x: sel.near.x, y: sel.near.y };
    list = list.filter((s) => relationToShape(s, p).distance <= sel.near.r);
  }
  if (sel.within !== undefined) {
    const region = resolveShape(ctx, sel.within, `${rel}.within`);
    list = list.filter((s) => {
      const p = referencePoint(s);
      return region.some((ex) => pointInPolygonWithHoles(p, ex.points, ex.holes));
    });
  }
  if (sel.not !== undefined) {
    const excluded = new Set(evalOne(ctx, sel.not, `${rel}.not`, all).map((s) => s.id));
    list = list.filter((s) => !excluded.has(s.id));
  }
  if (sel.limit !== undefined) list = list.slice(0, sel.limit);
  return list;
}

function evalOne(ctx, part, rel, all) {
  if (typeof part === 'string') {
    if (part.startsWith('@')) return ctx.refShapes(part, rel);
    const hit = all.find((s) => s.id === part);
    if (!hit) ctx.fail(OPS_CODES.E_REF, `${rel}: no shape with id "${part}"`, { hint: 'use an @alias, a selector such as {"kind":"zone","name":"Camp A"}, or an id from the apply result' });
    return [hit];
  }
  return matchSelector(ctx, part, rel, all);
}

/**
 * Evaluates a target against the live model.
 * @param {import('./context.js').OpContext} ctx
 * @param {unknown} target
 * @param {string} rel param path relative to the op, for messages
 * @param {{ allowEmpty?: boolean, editable?: boolean }} [opts]
 *   `editable`: refuse derived shapes (bakedObstacle) with OPS-014; `allowEmpty: false`: OPS-005 on an empty result
 * @returns {import('../doc/shapes.js').Shape[]} painter order, no duplicates
 */
export function evalTarget(ctx, target, rel, { allowEmpty = true, editable = false } = {}) {
  const all = ctx.shapeViews();
  const picked = new Set();
  const parts = Array.isArray(target) ? target : [target];
  parts.forEach((part, i) => {
    for (const s of evalOne(ctx, part, Array.isArray(target) ? `${rel}[${i}]` : rel, all)) picked.add(s.id);
  });
  const out = all.filter((s) => picked.has(s.id));
  if (editable) {
    const baked = out.find((s) => s.kind === 'bakedObstacle');
    if (baked) ctx.fail(OPS_CODES.E_DERIVED, `${rel}: baked obstacles are derived data and cannot be edited`, { hint: 'edit the raw obstacles (rect / polygon / grid); compile regenerates the baked ones', where: { kind: 'bakedObstacle', id: baked.id } });
  }
  if (out.length === 0 && !allowEmpty) ctx.fail(OPS_CODES.E_EMPTY_TARGET, `${rel}: the target matches no shape`, { hint: 'check the alias / selector; map-agent query can list what exists' });
  return out;
}
