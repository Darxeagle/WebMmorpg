// The runtime side of the `obstacleLook` params (params.js): turns `heightCm`, `depthCm` and `drawnOnly` of an op (or of a scatter instance, or of the fields of
// shape.set) into the fields that are stored on the obstacle, and refuses what cannot be stored (OPS-190 / OPS-191). One reader for every op that makes or edits masses,
// so the rules cannot drift between them.
//
//   heightCm   a whole number 1..MAX_HEIGHT_CM, never on a Hole (a Hole is a cut, it has no height)
//   depthCm    a whole number DEPTH_RANGE, ONLY on a Hole
//   drawnOnly  true stores passable: true and shootThrough: true (DECISIONS D4); it contradicts passable: false, shootThrough: false and invisible: true
//
// A field is written ONLY when the author gives it: the client gives every kind its own default height, so a map never repeats it.

import { LOOK_CODES } from './codes.look.js';
import { isHeightCm, isDepthCm, isHoleKind, drawnOnlyFlags, MAX_HEIGHT_CM, DEPTH_RANGE, LOOK_VERTEX_LIMIT } from '../kernel/look.js';

/**
 * The look fields to store, validated: `{ heightCm?, depthCm?, passable?, shootThrough? }` (merge them into the `flags` the emitters take).
 * @param {import('./context.js').OpContext} ctx
 * @param {{ heightCm?: unknown, depthCm?: unknown, drawnOnly?: unknown, passable?: unknown, shootThrough?: unknown, invisible?: unknown }} p the op params (or a resolved template)
 * @param {{ kind?: string, rel?: string }} [opts] `kind`: the obstacle kind label the shape gets (a Hole takes a depth, anything else a height); `rel`: prefix of the param names in messages
 * @returns {{ heightCm?: number, depthCm?: number, passable?: true, shootThrough?: true }}
 */
export function lookFlagsOf(ctx, p, { kind, rel = '' } = {}) {
  const out = {};
  const name = (key) => `${rel}${key}`;
  if (p.heightCm !== undefined) {
    if (!isHeightCm(p.heightCm)) ctx.fail(LOOK_CODES.E_RANGE, `${name('heightCm')}: expected a whole number from 1 to ${MAX_HEIGHT_CM} (centimetres), got ${JSON.stringify(p.heightCm)}`);
    if (isHoleKind(kind)) ctx.fail(LOOK_CODES.E_RANGE, `${name('heightCm')}: a Hole has no height (it is a cut-out; its floor is set by depthCm)`);
    out.heightCm = p.heightCm;
  }
  if (p.depthCm !== undefined) {
    if (!isDepthCm(p.depthCm)) ctx.fail(LOOK_CODES.E_RANGE, `${name('depthCm')}: expected a whole number from ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max} (centimetres), got ${JSON.stringify(p.depthCm)}`);
    if (!isHoleKind(kind)) ctx.fail(LOOK_CODES.E_RANGE, `${name('depthCm')}: only a Hole (kind "Hole") has a depth${kind ? `, this shape is kind "${kind}"` : ''}`, { hint: 'make a cut-out with hole.add, or set kind: "Hole" (and drawnOnly: true)' });
    out.depthCm = p.depthCm;
  }
  if (p.drawnOnly === true) {
    const clash = p.passable === false ? 'passable: false' : p.shootThrough === false ? 'shootThrough: false' : p.invisible === true ? 'invisible: true' : null;
    if (clash) ctx.fail(LOOK_CODES.E_DRAWN_FLAGS, `${name('drawnOnly')}: drawnOnly stores passable: true and shootThrough: true, which contradicts ${clash}`);
    Object.assign(out, drawnOnlyFlags());
  }
  return out;
}

/**
 * Refuses a drawn mass or hole with more vertices than the look allows (OPS-194). Call it with the shapes an emitter returned.
 * @param {import('./context.js').OpContext} ctx
 * @param {{ points?: unknown[] }[]} shapes
 * @param {string} what for the message ("the polygon", "the hole")
 */
export function checkDrawnVertices(ctx, shapes, what) {
  for (const s of shapes) {
    const n = Array.isArray(s.points) ? s.points.length : 0;
    if (n > LOOK_VERTEX_LIMIT) ctx.fail(LOOK_CODES.E_VERTEX_BUDGET, `${what} has ${n} vertices, over the limit of ${LOOK_VERTEX_LIMIT} for a drawn shape`);
  }
}
