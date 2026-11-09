// Painter order: the ONE implementation behind `shape.reorder` and the `order` param every creating op accepts.
//
//   to := "front" | "back" | <integer index> | { "above": <target> } | { "below": <target> }
//
// Order lives inside the array of each kind (colour zones and roads share one; later = drawn on top). front / back / index
// work per array; above / below need the moved shapes and the reference shapes to be in the same array.

import { KIND_TO_ARRAY } from '../bridge/editorBridge.js';
import { registerFormat } from './formats.js';
import { checkTarget } from './selectors.js';
import { isPlainObject } from './util.js';
import { OPS_CODES } from './codes.js';

export const ORDER_FORMS = '"front", "back", an integer index >= 0, or { "above": <target> } / { "below": <target> }';

/** Static check of an order value (`to` of shape.reorder, `order` of a creating op). */
export function checkOrder(to, path, errors) {
  if (to === 'front' || to === 'back' || (Number.isInteger(to) && to >= 0)) return;
  if (isPlainObject(to) && Object.keys(to).length === 1 && (to.above !== undefined || to.below !== undefined)) {
    const key = to.above !== undefined ? 'above' : 'below';
    checkTarget(to[key], `${path}.${key}`, errors);
    return;
  }
  errors.push({ path, message: `expected ${ORDER_FORMS}` });
}

registerFormat('order', (value, path, errors) => checkOrder(value, path, errors));

/**
 * Moves `shapes` (views of existing shapes, painter order) as `to` says.
 * @param {import('./context.js').OpContext} ctx
 * @param {import('../doc/shapes.js').Shape[]} shapes
 * @param {unknown} to a statically checked order value
 * @param {string} rel param path for messages ("to", "order")
 */
export function applyOrder(ctx, shapes, to, rel) {
  const model = ctx.model;
  const byArray = new Map();
  for (const s of shapes) {
    const name = KIND_TO_ARRAY[s.kind];
    if (!byArray.has(name)) byArray.set(name, []);
    byArray.get(name).push(s);
  }
  if (to === 'front') {
    for (const s of shapes) model.moveToIndex(s.id, Number.MAX_SAFE_INTEGER);
  } else if (to === 'back') {
    for (const s of [...shapes].reverse()) model.moveToIndex(s.id, 0);
  } else if (Number.isInteger(to)) {
    for (const group of byArray.values()) group.forEach((s, i) => model.moveToIndex(s.id, to + i));
  } else {
    const above = to.above !== undefined;
    const targetSpec = above ? to.above : to.below;
    const everything = ctx.select(targetSpec, `${rel}.${above ? 'above' : 'below'}`, { editable: true, allowEmpty: false });
    const arrayOf = (s) => KIND_TO_ARRAY[s.kind];
    const arrayName = arrayOf(shapes[0]);
    const SAME_ARRAY = `${rel}: above/below only works between shapes of the same array (colour zones and roads share one; rects, polygons, zones, points ... each have their own)`;
    const kindsOf = (list) => [...new Set(list.map((s) => s.kind))].sort().join(', ');
    if (shapes.some((s) => arrayOf(s) !== arrayName)) {
      ctx.fail(OPS_CODES.E_PARAM, `${SAME_ARRAY}; this op made shapes of several kinds (${kindsOf(shapes)})`, { hint: 'order can address one array at a time: leave "order" out and place the pieces afterwards with shape.reorder, e.g. {"op":"shape.reorder","target":{"tag":"<as>","kind":"colorZone"},"to":{"above":"@other"}}' });
    }
    // a composite target ("@hamlet": walls, houses, ground paint ...) is cut down to the shapes of the array being ordered: only those can be above or below
    const anchors = everything.filter((s) => arrayOf(s) === arrayName);
    if (anchors.length === 0) {
      const wanted = shapes[0].kind;
      const tag = typeof targetSpec === 'string' && targetSpec.startsWith('@') && !targetSpec.includes('.') ? targetSpec.slice(1) : null;
      ctx.fail(OPS_CODES.E_PARAM, `${SAME_ARRAY}; the reference has no ${wanted} (it has: ${kindsOf(everything)})`, {
        hint: tag ? `name a ${wanted} of it: {"${above ? 'above' : 'below'}": {"tag": "${tag}", "kind": "${wanted}"}}, or the tag of one of its ${wanted} children` : `give a reference that includes a ${wanted}, e.g. {"tag": "<feature>", "kind": "${wanted}"} or the name of a ${wanted}`,
      });
    }
    const list = () => model[arrayName];
    const indexOf = (id) => list().findIndex((s) => s.id === id);
    const moving = new Set(shapes.map((s) => s.id));
    const free = anchors.filter((a) => !moving.has(a.id));
    if (free.length === 0) ctx.fail(OPS_CODES.E_PARAM, `${rel}: the reference shape is one of the shapes being moved`);
    let anchorId = above ? free.reduce((a, b) => (indexOf(b.id) > indexOf(a.id) ? b : a)).id : free.reduce((a, b) => (indexOf(b.id) < indexOf(a.id) ? b : a)).id;
    for (const s of above ? shapes : [...shapes].reverse()) {
      const a = indexOf(anchorId);
      const t = indexOf(s.id);
      model.moveToIndex(s.id, above ? (t < a ? a : a + 1) : t < a ? a - 1 : a);
      anchorId = s.id;
    }
  }
}
