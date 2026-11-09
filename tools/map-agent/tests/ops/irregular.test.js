// The ShapeSpec type `irregular`: noise x a strength from the edge to the middle, cut at a tolerance, made into a polygon inside the source shape.

import { describe, it, expect } from 'vitest';
import { engine } from './helpers.js';
import { booleanRegions } from '../../lib/geom/clip.js';
import { exPolygonArea, toRegion } from '../../lib/geom/poly.js';
import { contourLoops } from '../../lib/ops/shapes/irregular.js';

const OF = { type: 'ellipse', cx: 0, cy: 0, rx: 1000, ry: 800, n: 40 };
const zone = (extra) => engine([{ op: 'colorZone.add', as: 'z', name: 'Z', color: '#3d6f7c', shape: { type: 'irregular', of: OF, scale: 400, seed: 4, ...extra } }]).model.colorZones.map((z) => toRegion(z.points));
const area = (regions) => regions.reduce((n, ex) => n + exPolygonArea(ex), 0);

describe('irregular', () => {
  it('traces the level of a bump with marching squares', () => {
    const nx = 12;
    const v = new Float32Array(nx * nx);
    for (let j = 0; j < nx; j++) for (let i = 0; i < nx; i++) v[j * nx + i] = Math.max(0, 1 - Math.hypot(i - 5.5, j - 5.5) / 4);
    const loops = contourLoops(v, nx, nx, 0, 0, 10, 0.5);
    expect(loops).toHaveLength(1);
  });

  it('lies inside the source shape and keeps off the outline with edge 0', () => {
    const z = zone({ edge: 0, centre: 1.5, threshold: 0.5 });
    expect(z.length).toBeGreaterThan(0);
    const source = engine([{ op: 'colorZone.add', as: 'o', name: 'O', color: '#000000', shape: OF }]).model.colorZones.map((q) => toRegion(q.points));
    expect(area(booleanRegions('difference', z, source))).toBeLessThan(5);
  });

  it('a stronger centre makes a bigger zone, a higher threshold a smaller one, deterministic per seed', () => {
    const half = area(zone({ centre: 1 }));
    const most = area(zone({ centre: 2 }));
    expect(most).toBeGreaterThan(half);
    expect(area(zone({ centre: 1.5, threshold: 0.8 }))).toBeLessThan(area(zone({ centre: 1.5, threshold: 0.4 })));
    expect(area(zone({ centre: 1, seed: 4 }))).toBe(half);
    expect(area(zone({ centre: 1, seed: 9 }))).not.toBe(half);
  }, 60000);
});
