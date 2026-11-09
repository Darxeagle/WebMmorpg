// Helpers of the structures tests: build maps with the real engine, look at what they made, validate it, measure openings on the emitted polygons.

import { expect } from 'vitest';
import { engine } from '../helpers.js';
import { iterObstacles, iterShapes } from '../../../lib/doc/shapes.js';
import { validateMap } from '../../../lib/validation/index.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { pointInPolygon, signedArea, distancePointToSegment } from '../../../lib/bridge/editorBridge.js';
import { closestPointOnSegment } from '../../../lib/geom/poly.js';
import { polygonProblems } from '../../../lib/geom/poly.js';
import { subtreeMemberIds } from '../../../lib/ops/feature.js';

export const SPAWN = { op: 'spawn.set', as: 'spawn', at: [0, 1500] };
export const TERRITORY = 'rect:4000x4000';

/** Runs ops through the engine and asserts the batch worked. */
export function ok(ops, opts = {}) {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
}

/** The first error of a batch that must fail. */
export function fails(ops, opts) {
  const out = engine(ops, opts);
  expect(out.ok, 'the batch should fail').toBe(false);
  return out.diagnostics.find((d) => d.level === 'error');
}

export const codesOf = (out) => out.diagnostics.map((d) => d.code);

/** Findings of a full validation, as "id: message" strings. */
export function findings(model, territory = TERRITORY) {
  return validateMap(model, Territory.fromSpec(territory), { level: 'full', mapId: 'demo' }).findings;
}

/** reach.*, obst.sealed_gap and geom.*: what a structure must never cause. */
export const IS_BAD = (id) => /^(reach\.|obst\.sealed_gap|geom\.)/.test(id);

export function badFindings(model, territory) {
  return findings(model, territory)
    .filter((f) => IS_BAD(f.id))
    .map((f) => `${f.id}: ${f.message}`);
}

/** The ids of the members of the feature `tag` (its subtree) of a model. */
export const membersOf = (model, tag) => subtreeMemberIds(model, tag);

/** The shapes (views) of a feature subtree. */
export function shapesOf(model, tag) {
  const ids = new Set(membersOf(model, tag));
  return [...iterShapes(model)].filter((s) => ids.has(s.id));
}

/** Obstacle polygon pieces of a feature, as point lists. */
export const wallPolygons = (model, tag) => shapesOf(model, tag).filter((s) => s.kind === 'polygon').map((s) => s.polygon);

/**
 * Every emitted ring of the map is simple, clockwise on screen, made of whole numbers and has at most 250 vertices.
 * @returns {string[]} the problems found ([] when everything is fine)
 */
export function ringProblems(model) {
  const problems = [];
  const check = (label, points) => {
    if (points.some((p) => !Number.isInteger(p.x) || !Number.isInteger(p.y))) problems.push(`${label}: not whole numbers`);
    if (points.length > 250) problems.push(`${label}: ${points.length} vertices`);
    const bad = polygonProblems(points);
    if (bad.length > 0) problems.push(`${label}: ${bad.join(', ')}`);
    if (signedArea(points) <= 0) problems.push(`${label}: not clockwise`);
  };
  model.obstaclePolygons.forEach((s, i) => check(`polygon #${i} ${s.name ?? ''}`, s.points));
  model.colorZones.forEach((s, i) => check(`colorZone #${i} ${s.name ?? ''}`, s.points));
  model.zones.forEach((s, i) => check(`zone #${i} ${s.name ?? ''}`, s.points));
  return problems;
}

/** Is the world point blocked by any obstacle (rect, polygon, grid wall cell)? */
export function blockedAt(model, x, y) {
  for (const ob of iterObstacles(model)) if (pointInPolygon({ x, y }, ob.polygon)) return true;
  return false;
}

/**
 * The clear width of an opening, measured on the EMITTED obstacles: the smallest distance between the wall faces on the two sides of the opening.
 * The edges of every obstacle polygon near the opening centre are split by the side of the opening they lie on (the sign of their nearest point
 * along the wall direction); the answer is the smallest distance between an edge of one side and an edge of the other. The gap argument is an entry
 * of details.gaps (x, y, width, outward).
 */
export function clearWidth(model, gap, thickness, reach = 0) {
  const tx = -gap.outward.y;
  const ty = gap.outward.x;
  const c = { x: gap.x, y: gap.y };
  const near = gap.width * 1.3 + thickness + reach;
  const sides = [[], []];
  for (const ob of iterObstacles(model)) {
    const pts = ob.polygon;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const q = closestPointOnSegment(c, a, b);
      if (q.distance > near) continue;
      sides[(q.x - c.x) * tx + (q.y - c.y) * ty < 0 ? 0 : 1].push([a, b]);
    }
  }
  let best = Infinity;
  for (const [a, b] of sides[0]) {
    for (const [d, e] of sides[1]) {
      best = Math.min(best, distancePointToSegment(a, d, e), distancePointToSegment(b, d, e), distancePointToSegment(d, a, b), distancePointToSegment(e, a, b));
    }
  }
  return best;
}

/** The tags of every feature group of a model, in order, with the parent: [tag, parent]. */
export const tree = (model) => model.groups.map((g) => [g.genTag, g.genParent ?? null]);

/** The names of the points of a model, sorted. */
export const pointNames = (model) => model.points.map((p) => p.name).sort();
