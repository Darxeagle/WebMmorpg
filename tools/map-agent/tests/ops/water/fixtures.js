// Shared fixtures and measurements of the water tests (lake.add, river.add, barrier.add, road.route).

import { expect } from 'vitest';
import { signedArea } from '../../../lib/bridge/editorBridge.js';
import { polygonProblems, closestPointOnSegment } from '../../../lib/geom/poly.js';
import { VERTEX_LIMIT } from '../../../lib/kernel/limits.js';
import { validateMap } from '../../../lib/validation/validate.js';
import { contextFor } from '../../../lib/validation/context.js';
import { Territory } from '../../../lib/territory/Territory.js';

export const TERRITORY = () => Territory.fromSpec('rect:4000x4000');
export const BLOB_TERRITORY = () => Territory.fromSpec('blob:4000x4000:seed=7');

/** A river across the northern third with one ford and one bridge (the acceptance shape), and the barrier laid over it. */
export const RIVER = {
  op: 'river.add',
  as: 'ashen-river',
  name: 'Ashen River',
  path: [[-1900, -900], [-1000, -1100], [0, -950], [1000, -1150], [1900, -950]],
  width: 130,
  crossings: [{ kind: 'ford', near: [-600, -1000], width: 110 }, { kind: 'bridge', near: [700, -1000], width: 90, name: 'Ashen Bridge' }],
};
export const RIVER_BARRIER = { op: 'barrier.add', as: 'river-barrier', shape: '@ashen-river.water', crossings: '@ashen-river' };
export const LAKE = {
  op: 'lake.add',
  as: 'mirror-lake',
  name: 'Mirror Lake',
  shape: { type: 'blob', at: [-1000, 500], rx: 420, ry: 300, rot: 18, roughness: 0.22, seed: 3 },
  islands: [{ shape: { type: 'blob', at: [-1040, 520], rx: 70, ry: 50, seed: 9 } }],
};
export const LAKE_BARRIER = { op: 'barrier.add', as: 'lake-barrier', shape: '@mirror-lake.water', cut: ['@mirror-lake.island'] };
export const SPAWN = { op: 'spawn.set', as: 'spawn', at: [0, 1450] };
export const NORTH = { op: 'point.add', as: 'north', name: 'North Marker', kind: 'POI', at: [0, -1500] };

/** Every ring of every shape that has an outline: whole numbers, simple, clockwise, at most 250 vertices. */
export function expectCleanRings(model, label = '') {
  const shapes = [...model.colorZones, ...model.obstaclePolygons, ...model.zones];
  for (const s of shapes) {
    const at = `${label} ${s.name ?? ''} ${s.id}`;
    expect(s.points.length, `${at}: vertices`).toBeLessThanOrEqual(VERTEX_LIMIT);
    expect(s.points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y)), `${at}: whole numbers`).toBe(true);
    expect(polygonProblems(s.points), `${at}: simple`).toEqual([]);
    expect(signedArea(s.points), `${at}: clockwise`).toBeGreaterThan(0);
    expect(s.holes ?? [], `${at}: no holes`).toEqual([]);
  }
}

/** The smallest distance between two rings (vertex to edge, both ways): the gap between two obstacle pieces. */
export function ringDistance(a, b) {
  let best = Infinity;
  const scan = (p, q) => {
    for (const v of p) for (let i = 0; i < q.length; i++) best = Math.min(best, closestPointOnSegment(v, q[i], q[(i + 1) % q.length]).distance);
  };
  scan(a, b);
  scan(b, a);
  return best;
}

/** Findings of a full validation of the model, by check id. */
export function findings(model, territory = TERRITORY(), options = {}) {
  return validateMap(model, territory, { mapId: 'demo', ...options }).findings;
}

/** The ids of the findings that a freshly generated map must not have. */
export const BAD_IDS = (id) => id.startsWith('reach.') || id === 'obst.sealed_gap' || id.startsWith('geom.');

export const world = (model, territory = TERRITORY()) => contextFor(model, territory, { mapId: 'demo' });

/** Shapes of a feature tag and its owned children (by group), as raw objects. */
export function membersOf(model, tag) {
  const ids = new Set(model.groups.filter((g) => g.genTag === tag || g.genTag.startsWith(`${tag}~`)).flatMap((g) => g.memberIds));
  return [...model.colorZones, ...model.obstaclePolygons, ...model.obstacleRects, ...model.points, ...model.zones].filter((s) => ids.has(s.id));
}
