// ShapeSpec type `arc`: annular sector / crescent / ring with gates (by angle, point or road crossing).

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, RECT } from './shapeHelpers.js';
import { staticCheck, failure, makeCtx, emptyModel, engine } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { ringGap } from '../../../lib/geom/segment.js';
import { booleanRegions } from '../../../lib/geom/clip.js';
import { totalArea, boundsOfRegions } from '../../../lib/geom/poly.js';
import { pointInEx } from '../../../lib/geom/region.js';

const DEG = Math.PI / 180;
const ring = (extra = {}) => ({ type: 'arc', cx: 0, cy: 0, r: 700, width: 150, ...extra });
const resolve = (spec, ops = [], seed = 1) => {
  const model = ops.length > 0 ? engine(ops).model : emptyModel();
  return resolveShape(makeCtx(model, { territory: RECT, seedKey: `${seed}:@x:0` }), spec, 'shape');
};
const polar = (r, deg, c = { x: 0, y: 0 }) => ({ x: c.x + r * Math.cos(deg * DEG), y: c.y + r * Math.sin(deg * DEG) });
const angleOf = (p) => ((Math.atan2(p.y, p.x) / DEG) + 360) % 360;

shapeContract('arc', { make: (extra) => ring({ gates: [{ deg: 90 }, { deg: 200, width: 120 }], ...extra }) });

describe('arc: the shape', () => {
  it('is a registered shape type', () => {
    expect(allShapeTypeNames()).toContain('arc');
  });

  it('static checks: r + width or r0 + r1, gate forms, sizes; unknown properties are rejected', () => {
    const bad = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
    expect(bad({ type: 'arc', cx: 0, cy: 0 })).toMatch(/either "r" \+ "width" or "r0" \+ "r1"/);
    expect(bad({ type: 'arc', cx: 0, cy: 0, r: 500 })).toMatch(/either "r" \+ "width"/);
    expect(bad({ type: 'arc', cx: 0, cy: 0, r: 500, width: 100, r0: 450, r1: 550 })).toMatch(/either/);
    expect(bad({ type: 'arc', cx: 0, cy: 0, r0: 600, r1: 500 })).toMatch(/"r1" must be larger than "r0"/);
    expect(bad({ type: 'arc', cx: 0, cy: 0, r: 40, width: 150 })).toMatch(/more than twice/);
    expect(bad(ring({ gates: [{ width: 100 }] }))).toMatch(/gates\[0\].*exactly one of "deg", "toward", "cross"/);
    expect(bad(ring({ gates: [{ deg: 0, toward: [1, 1] }] }))).toMatch(/exactly one/);
    expect(bad(ring({ gates: [{ deg: 0, width: 0 }] }))).toMatch(/gates\[0\]\.width/);
    expect(bad(ring({ gates: [{ cross: { kind: 'nope' } }] }))).toMatch(/gates\[0\]\.cross/);
    expect(bad(ring({ gates: [{ toward: 'x' }] }))).toMatch(/gates\[0\]\.toward/);
    expect(bad(ring({ colour: 1 }))).toMatch(/colour/);
    expect(bad(ring({ gates: [{ deg: 10 }, { toward: '@spawn' }, { cross: '@road' }] }))).toBe('');
    expect(bad({ type: 'arc', at: [0, 0], r0: 600, r1: 750 })).toBe('');
  });

  it('r + width and r0 + r1 describe the same arc', () => {
    const a = resolve({ type: 'arc', cx: 0, cy: 0, r: 700, width: 150, gates: [{ deg: 0 }], seed: 3 });
    const b = resolve({ type: 'arc', cx: 0, cy: 0, r0: 625, r1: 775, gates: [{ deg: 0 }], seed: 3 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('a gated ring has one piece per gate, all on the circle, about r +- width/2 from the centre', () => {
    const pieces = resolve(ring({ gates: [{ deg: 30 }, { deg: 150 }, { deg: 270 }], maxSpan: 20000, seed: 2 }));
    expect(pieces).toHaveLength(3);
    expect(resolve(ring({ r: 1200, gates: [{ deg: 30 }, { deg: 150 }, { deg: 270 }], seed: 2 })).length).toBeGreaterThan(3); // the default maxSpan cuts long pieces again (2500 units each here)
    for (const piece of pieces) {
      for (const p of piece.points) {
        const d = Math.hypot(p.x, p.y);
        expect(d).toBeGreaterThan(700 - 75 - 45); // width/2 + the waver and the roughness
        expect(d).toBeLessThan(700 + 75 + 60); // + the wander (4% of r)
      }
    }
  });

  it('GATES: the clear opening between the facing ends is at least the asked width (and not much more), centred on the angle', () => {
    for (const width of [150, 300, 80]) {
      const deg = 90;
      const pieces = resolve(ring({ gates: [{ deg, width }], seed: 5 }));
      const mid = polar(700, deg);
      expect(pointInEx(pieces, mid)).toBe(-1); // the middle of the gate is open
      // the nearest outline point to the middle of the gate is at least half the opening away
      const nearest = Math.min(...pieces.flatMap((q) => q.points).map((q) => Math.hypot(q.x - mid.x, q.y - mid.y)));
      expect(nearest).toBeGreaterThanOrEqual(width / 2 - 1);
      // walk along the circle from the middle until the first point inside the piece, on each side
      const open = (dir) => {
        for (let step = 0; step < 900; step++) {
          const a = deg + (dir * step) / 700 / DEG;
          if (pointInEx(pieces, polar(700, a)) >= 0) return step;
        }
        return 900;
      };
      const opening = open(1) + open(-1);
      expect(opening, `width ${width}`).toBeGreaterThanOrEqual(width - 2);
      expect(opening, `width ${width}`).toBeLessThanOrEqual(width + 45);
    }
  });

  it('toward: the gate faces a point; cross: one gate at EVERY crossing of a road with the circle', () => {
    const toward = resolve(ring({ gates: [{ toward: [-1500, 0] }], seed: 1 }));
    expect(pointInEx(toward, polar(700, 180))).toBe(-1); // west
    expect(pointInEx(toward, polar(700, 0))).toBeGreaterThanOrEqual(0);
    const ops = [{ op: 'road.add', as: 'road-x', path: [[-1500, 0], [1500, 0]], width: 40, color: '#b59b6a' }];
    const crossing = resolve(ring({ gates: [{ cross: '@road-x', width: 140 }], maxSpan: 20000, seed: 1 }), ops);
    expect(crossing).toHaveLength(2); // gates at 0 and 180: two pieces
    expect(pointInEx(crossing, polar(700, 0))).toBe(-1);
    expect(pointInEx(crossing, polar(700, 180))).toBe(-1);
    expect(pointInEx(crossing, polar(700, 90))).toBeGreaterThanOrEqual(0);
    // a selector works too, and a diagonal road crosses at two angles
    const diag = [{ op: 'road.add', as: 'diag', path: [[-1200, -1200], [1200, 1200]], width: 40, color: '#b59b6a' }];
    const sel = resolve(ring({ gates: [{ cross: { kind: 'road', name: 'Road' } }], seed: 1 }), diag);
    expect(pointInEx(sel, polar(700, 45))).toBe(-1);
    expect(pointInEx(sel, polar(700, 225))).toBe(-1);
  });

  it('a cross that misses the circle, a toward the centre, or gates that leave nothing are OPS-164 with advice', () => {
    const ops = (gates, extra = []) => [...extra, polygonOp(ring({ gates, seed: 1 }))];
    const road = { op: 'road.add', as: 'far-road', path: [[-1500, 1800], [1500, 1800]], width: 40, color: '#b59b6a' };
    const miss = failure(ops([{ cross: '@far-road' }], [road]));
    expect(miss.code).toBe('OPS-164');
    expect(miss.message).toMatch(/does not cross the circle of radius 700 around the arc centre \(0, 0\)/);
    expect(miss.hint).toMatch(/move the centre, change r, or use deg/);
    const centre = failure([{ op: 'point.add', as: 'mid', name: 'Mid', kind: 'Marker', at: [0, 0] }, polygonOp(ring({ gates: [{ toward: '@mid' }] }))]);
    expect(centre.code).toBe('OPS-164');
    expect(centre.message).toMatch(/centre of the arc/);
    const all = failure(ops([{ deg: 0, width: 4000 }, { deg: 180, width: 4000 }]));
    expect(all.code).toBe('OPS-164');
    expect(all.message).toMatch(/gates leave nothing/);
    const unknown = failure(ops([{ cross: '@nobody' }]));
    expect(unknown.code).toBe('OPS-002');
  });

  it('OPS-163: a gate narrower than the minimum corridor warns once per gate and is built as asked', () => {
    const out = engine([polygonOp(ring({ gates: [{ deg: 90, width: 60 }, { deg: 270, width: 40 }, { deg: 0, width: 150 }], seed: 1 }))]);
    expect(out.ok).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-163');
    expect(d).toBeDefined();
    expect(d.message).toMatch(/is \d+ wide, below the minimum corridor 75/);
    expect(d.count).toBe(2); // aggregated: two gates
    expect(polys(out.model).length).toBeGreaterThanOrEqual(3);
  });

  it('a full ring without gates is closed: no seam, one connected band with a hole', () => {
    const pieces = resolve(ring({ seed: 4 }));
    expect(pieces.length).toBeGreaterThanOrEqual(3); // chunked: 4400 long, 1100 per piece
    const united = booleanRegions('union', pieces);
    expect(united).toHaveLength(1);
    expect(united[0].holes).toHaveLength(1);
    expect(pointInEx(united, { x: 0, y: 0 })).toBe(-1);
    for (const deg of [0, 45, 90, 135, 180, 225, 270, 315, 359.5]) expect(pointInEx(united, polar(700, deg)), `deg ${deg}`).toBe(0);
    const out = run([polygonOp(ring({ seed: 4 }))]);
    expectCleanRings(out.model);
  });

  it('a partial arc (a crescent) stays in its angular range and tapers at both ends; to below from wraps', () => {
    const cres = resolve({ type: 'arc', cx: -950, cy: -1000, r: 430, width: 120, from: 190, to: 340, taper: 0.8, seed: 2 });
    const c = { x: -950, y: -1000 };
    expect(cres).toHaveLength(1);
    const widthAt = (deg) => {
      // count inside samples along the radial line at this angle
      let n = 0;
      for (let d = 250; d <= 620; d += 2) if (pointInEx(cres, polar(d, deg, c)) >= 0) n += 2;
      return n;
    };
    expect(widthAt(265)).toBeGreaterThan(85); // the middle of the crescent
    expect(widthAt(200)).toBeLessThan(widthAt(265) * 0.6); // towards the pointed end
    expect(widthAt(100)).toBe(0); // outside the range
    expect(widthAt(20)).toBe(0);
    const wrap = resolve({ type: 'arc', cx: 0, cy: 0, r: 600, width: 100, from: 300, to: 60, seed: 2 });
    expect(pointInEx(wrap, polar(600, 0))).toBeGreaterThanOrEqual(0);
    expect(pointInEx(wrap, polar(600, 180))).toBe(-1);
    const b = boundsOfRegions(wrap);
    expect(b.minX).toBeGreaterThan(-100);
  });

  it('a long arc is cut into pieces under the vertex limit (maxSpan), and every piece is a clean ring in the batch', () => {
    const out = run([polygonOp(ring({ r: 1700, width: 160, gates: [{ deg: 90 }, { deg: 250 }], seed: 6 }))]);
    expect(polys(out.model).length).toBeGreaterThanOrEqual(6);
    expectCleanRings(out.model);
    for (const p of polys(out.model)) expect(p.points.length).toBeLessThanOrEqual(240);
    const big = resolve(ring({ r: 1700, width: 160, maxSpan: 20000, gates: [{ deg: 90 }], seed: 6 }));
    expect(big.length).toBe(1);
  });

  it('works wherever a ShapeSpec goes: a colour zone (a gated ring has no hole), a boolean cut, an offset halo', () => {
    const out = run([
      { op: 'colorZone.add', as: 'paint', shape: ring({ gates: [{ deg: 0 }, { deg: 180 }], seed: 1 }), color: '#556655' },
      { op: 'colorZone.add', as: 'halo', shape: { type: 'offset', of: ring({ gates: [{ deg: 0 }], seed: 1 }), delta: 30 }, color: '#445544' },
    ]);
    expect(out.model.colorZones.length).toBeGreaterThanOrEqual(3);
    for (const z of out.model.colorZones) expect(z.points.length).toBeGreaterThan(8);
  });

  it('total area is about the centre line length times the width', () => {
    const pieces = resolve(ring({ gates: [{ deg: 90 }], seed: 8 }));
    const length = 2 * Math.PI * 700 - 150;
    expect(totalArea(pieces)).toBeGreaterThan(length * 150 * 0.6);
    expect(totalArea(pieces)).toBeLessThan(length * 150 * 1.25 + 4000); // the chunks overlap by two beads
    expect(ringGap(pieces[0].points, [{ x: 5000, y: 5000 }, { x: 5100, y: 5000 }, { x: 5100, y: 5100 }])).toBeGreaterThan(1000);
  });
});
