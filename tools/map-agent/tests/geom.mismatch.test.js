// lib/geom/mismatch.js: the ONE drawn-versus-collision comparison (the lookdiff layer and look.mass_mismatch both call it), and the shape rules next to it
// (doc/shapes.js isDrawnMass / isCollisionWall / isOpeningHole, kernel/look.js isHoleKind / drawnOnlyFlags / BAKED_LOOKS).

import { describe, it, expect } from 'vitest';
import { drawnVsCollision, enclosedGround } from '../lib/geom/mismatch.js';
import { toRegion, totalArea } from '../lib/geom/poly.js';
import { LOOK_MASS_TOLERANCE } from '../lib/kernel/limits.js';
import { isDrawnMass, isCollisionWall, isOpeningHole, isVisualCut, isDrawnOnly } from '../lib/doc/shapes.js';
import { isHoleKind, drawnOnlyFlags, BAKED_LOOKS, LOOK_IDS } from '../lib/kernel/look.js';
import { buildLookModel } from '../lib/doc/lookModel.js';
import { iterShapes } from '../lib/doc/shapes.js';
import { cleanModel, square } from './validation/helpers.js';

const box = (x0, y0, x1, y1) => toRegion([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
const area = (list) => Math.round(totalArea(list));

describe('drawnVsCollision', () => {
  it('is empty when both sides cover the same ground, and splits what only one side covers', () => {
    const house = box(0, 0, 200, 200);
    expect(drawnVsCollision({ drawn: [house], collision: [house] }).all).toEqual([]);
    const roof = drawnVsCollision({ drawn: [house], collision: [] });
    expect(area(roof.drawnOnly)).toBe(40000);
    expect(roof.collisionOnly).toEqual([]);
    const ghost = drawnVsCollision({ drawn: [], collision: [house] });
    expect(area(ghost.collisionOnly)).toBe(40000);
    expect(ghost.drawnOnly).toEqual([]);
  });

  it('ignores a strip narrower than the tolerance and keeps a wider one, on each side', () => {
    const house = box(0, 0, 200, 200);
    for (const [w, kept] of [[LOOK_MASS_TOLERANCE - 4, 0], [LOOK_MASS_TOLERANCE + 16, (LOOK_MASS_TOLERANCE + 16) * 200]]) {
      expect(area(drawnVsCollision({ drawn: [house, box(0, 200, 200, 200 + w)], collision: [house] }).drawnOnly), `drawn ${w}`).toBe(kept);
      expect(area(drawnVsCollision({ drawn: [house], collision: [house, box(0, 200, 200, 200 + w)] }).collisionOnly), `collision ${w}`).toBe(kept);
    }
  });

  it('a closed ring of collision encloses its inside: a solid roof over a thin ring is the same house; with a gap it is not, until a plug closes the gap', () => {
    const roof = box(0, 0, 400, 300);
    const walls = [box(0, 0, 400, 30), box(0, 270, 400, 300), box(0, 30, 30, 270), box(370, 30, 400, 270)];
    const ring = (gap) => (gap ? walls.filter((_, i) => i !== 1) : walls); // the south wall is missing: an open ring
    expect(enclosedGround(ring(false))).not.toEqual([]);
    expect(drawnVsCollision({ drawn: [roof], collision: ring(false) }).all).toEqual([]);
    const open = drawnVsCollision({ drawn: [roof], collision: ring(true) });
    expect(open.drawnOnly.length).toBe(1); // the whole interior is reachable under the roof
    // a door opening over the missing wall closes the ring for the comparison; the plug itself is not collision
    const door = box(0, 270, 400, 300);
    const plugged = drawnVsCollision({ drawn: [box(0, 0, 400, 270)], collision: ring(true), plugs: [door] });
    expect(plugged.all).toEqual([]);
  });
});

describe('the shape rules of the look', () => {
  const obstacle = (extra) => ({ kind: 'Building', ...extra });

  it('isHoleKind and isVisualCut are one test; drawnOnlyFlags is the two flags of a drawn-only obstacle', () => {
    expect(['Hole', 'hole', 'HOLE'].every(isHoleKind)).toBe(true);
    expect([undefined, 'Holes', 'Wall', 5].some(isHoleKind)).toBe(false);
    expect(isVisualCut({ kind: 'hole' })).toBe(true);
    expect(drawnOnlyFlags()).toEqual({ passable: true, shootThrough: true });
    expect(drawnOnlyFlags()).not.toBe(drawnOnlyFlags());
    expect(isDrawnOnly(obstacle(drawnOnlyFlags()))).toBe(true);
  });

  it('isDrawnMass: visible building / wall / rock / cliff; not a floor, a Hole, a plant or an invisible one', () => {
    for (const kind of ['Building', 'Wall', 'Fence', 'Rock', 'Cliff', 'House', 'Anything']) expect(isDrawnMass({ kind }), kind).toBe(true);
    for (const kind of ['Room', 'Courtyard', 'Hole']) expect(isDrawnMass({ kind }), kind).toBe(false);
    for (const kind of ['Forest', 'Bushes']) expect(isDrawnMass({ kind, points: [] }), kind).toBe(false); // a plant is a polygon of its kind
    expect(isDrawnMass({ kind: 'Wall', invisible: true })).toBe(false);
  });

  it('isCollisionWall: a blocking building or wall; not passable, a rock, a plant or an invisible water edge / barrier', () => {
    expect(['Building', 'Wall', 'Fence', 'Temple'].every((kind) => isCollisionWall({ kind }))).toBe(true);
    expect(isCollisionWall({ kind: 'Wall', invisible: true })).toBe(true);
    expect(isCollisionWall({ kind: 'Wall', passable: true })).toBe(false);
    expect(['Rock', 'Cliff', 'Room'].some((kind) => isCollisionWall({ kind }))).toBe(false);
    expect(isCollisionWall({ kind: 'Forest', points: [] })).toBe(false);
    expect(isCollisionWall({ kind: ' Water ', invisible: true })).toBe(false);
    expect(isCollisionWall({ kind: 'Barrier', invisible: true })).toBe(false);
    expect(isCollisionWall({ kind: 'Water' })).toBe(true); // a visible "Water" is an ordinary building to the client
  });

  it('isOpeningHole: a Hole with no colour at ground level; a colour or another level draws a floor', () => {
    expect(isOpeningHole({ kind: 'Hole' })).toBe(true);
    expect(isOpeningHole({ kind: 'Hole', depthCm: 0, color: '' })).toBe(true);
    expect(isOpeningHole({ kind: 'Hole', color: '#c9b98f' })).toBe(false);
    expect(isOpeningHole({ kind: 'Hole', depthCm: -40 })).toBe(false);
    expect(isOpeningHole({ kind: 'Building' })).toBe(false);
  });

  it('the baked looks are looks of the table', () => {
    expect(BAKED_LOOKS.length).toBeGreaterThan(0);
    expect(BAKED_LOOKS.every((id) => LOOK_IDS.includes(id))).toBe(true);
  });
});

describe('the look model hands the validator and the layer the same pieces', () => {
  it('splits the mismatch by side; a floor Hole is drawn ground, an opening cuts the roof', () => {
    const m = cleanModel((m) => {
      m.look = 'parchment';
      Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Building', passable: true, shootThrough: true }); // a roof nothing blocks
      Object.assign(m.addPolygon(square(-1400, -1400, 100)), { kind: 'Wall', invisible: true }); // a wall nobody sees
    });
    const lm = buildLookModel(iterShapes(m));
    expect(lm.mismatchDrawn).toHaveLength(1);
    expect(lm.mismatchCollision).toHaveLength(1);
    expect(lm.mismatch).toHaveLength(2);
    expect(lm.facts.mismatchPieces).toBe(2);
  });
});
