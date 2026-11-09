// Copies of existing shapes: the ONE implementation behind `shape.duplicate` and `shape.array`.
//
// A copy is a deep clone of the raw shape (every unknown field survives) with a fresh id (drawn inside the op's seeded-id
// scope), no groupId (the creating op groups its copies as a feature), a name made from `nameTemplate` when the original
// has one, and a rigid move + turn. It is adopted through ctx.emit, so it is recorded like any created shape.

import { KIND_TO_ARRAY } from '../bridge/editorBridge.js';
import { translateShape, rotateShape, referencePoint } from './transform.js';
import { jsonClone } from './util.js';

/**
 * The name of copy number `n`: the template with {name} and {n} filled in, bumped until no shape of the same array has it.
 * @param {import('./context.js').OpContext} ctx
 * @param {import('../doc/shapes.js').Shape} source
 * @param {string} template e.g. "{name} {n}"
 * @param {number} n first number to try
 */
export function copyName(ctx, source, template, n) {
  const list = ctx.model[KIND_TO_ARRAY[source.kind]];
  const make = (i) => template.replaceAll('{name}', source.raw.name).replaceAll('{n}', String(i));
  let i = n;
  let candidate = make(i);
  while (list.some((o) => o.name === candidate)) candidate = make(++i);
  return candidate;
}

/**
 * Adds one copy of `source` to the map.
 * @param {import('./context.js').OpContext} ctx
 * @param {import('../doc/shapes.js').Shape} source a shape view
 * @param {{ nameTemplate: string, n: number, dx: number, dy: number, rotateDeg?: number, pivot?: { x: number, y: number } }} how
 *   dx, dy: whole-number move; rotateDeg: turn by this after the move around `pivot` (default: the copy's own reference point)
 * @returns {{ roundedRotation: boolean }} a rect/grid angle was not a whole number and was rounded
 */
export function emitCopy(ctx, source, { nameTemplate, n, dx, dy, rotateDeg = 0, pivot }) {
  const raw = jsonClone(source.raw);
  raw.id = crypto.randomUUID();
  delete raw.groupId;
  if (typeof raw.name === 'string' && raw.name.length > 0) raw.name = copyName(ctx, source, nameTemplate, n);
  translateShape(raw, source.kind, dx, dy);
  let roundedRotation = false;
  if (rotateDeg !== 0) {
    const ref = referencePoint(source);
    const here = pivot ?? { x: ref.x + dx, y: ref.y + dy };
    roundedRotation = rotateShape(raw, source.kind, rotateDeg, here).roundedRotation;
  }
  ctx.emit.adopt(source.kind, raw);
  return { roundedRotation };
}
