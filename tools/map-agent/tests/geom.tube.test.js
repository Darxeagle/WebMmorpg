// geom/tube.js: unions of discs of varying radius along a path (the points of a walk along a path: densify, tests/geom.path.test.js).

import { describe, it, expect } from 'vitest';
import { beadRegion } from '../lib/geom/tube.js';
import { densify } from '../lib/geom/path.js';
import { polygonProblems, totalArea, area } from '../lib/geom/poly.js';
import { pointInEx } from '../lib/geom/region.js';

describe('beadRegion', () => {
  it('unions discs along a path into ONE simple region that contains every bead centre', () => {
    const beads = densify([{ x: 0, y: 0 }, { x: 300, y: 100 }, { x: 600, y: 0 }], false, 15, { along: true }).map((p) => ({ x: p.x, y: p.y, r: 30 + 10 * Math.sin(p.s / 40) }));
    const region = beadRegion(beads);
    expect(region).toHaveLength(1);
    expect(region[0].holes).toHaveLength(0);
    expect(polygonProblems(region[0].points, { touching: false })).toEqual([]);
    for (const b of beads) expect(pointInEx(region, b)).toBe(0);
    expect(totalArea(region)).toBeGreaterThan(600 * 40);
  });

  it('a single disc is a regular polygon of about the right area; r < minR is skipped; nothing left is []', () => {
    const one = beadRegion([{ x: 0, y: 0, r: 100 }]);
    expect(area(one[0].points) / (Math.PI * 100 * 100)).toBeGreaterThan(0.95);
    expect(area(one[0].points) / (Math.PI * 100 * 100)).toBeLessThan(1.001);
    expect(beadRegion([{ x: 0, y: 0, r: 1 }])).toEqual([]);
    expect(beadRegion([{ x: 0, y: 0, r: 1 }, { x: 50, y: 0, r: 20 }])).toHaveLength(1);
    expect(beadRegion([])).toEqual([]);
  });

  it('far apart beads stay separate pieces; deterministic', () => {
    const beads = [{ x: 0, y: 0, r: 20 }, { x: 500, y: 0, r: 20 }];
    expect(beadRegion(beads)).toHaveLength(2);
    expect(JSON.stringify(beadRegion(beads))).toBe(JSON.stringify(beadRegion(beads)));
  });
});
