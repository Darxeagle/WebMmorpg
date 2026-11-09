// roundAndRepair / openClose (M3): a generated outline is never dropped SILENTLY. The ribbon below is a real failure of the old two-attempt repair: a thin
// wavy ribbon (1.2 .. 3.2 units wide) whose rounding to whole numbers crosses itself again after the first repair, so the old code returned [] for a
// shape of 883 square units, and the op said nothing.

import { describe, it, expect } from 'vitest';
import { roundAndRepair, openClose, union } from '../../lib/geom/clip.js';
import { roundPoints, ensureClockwise, signedArea } from '../../lib/bridge/editorBridge.js';
import { polygonProblems, area, dedupeRing, ellipsePolygon, toRegion } from '../../lib/geom/poly.js';
import { registerShapeType } from '../../lib/ops/shapeRegistry.js';
import { engine } from './helpers.js';

// float outlines that a ShapeSpec of type 'points' would refuse after rounding: a registered test type hands them to the emitter as they are
registerShapeType('testRibbon', { props: {}, resolve: () => [toRegion(RIBBON.map((p) => ({ ...p })))] });
registerShapeType('testSliver', { props: {}, resolve: () => [toRegion([{ x: 0, y: 0.1 }, { x: 100, y: 0.3 }, { x: 100, y: 0.4 }, { x: 0, y: 0.2 }])] });

const RIBBON = [[100.18,198.95],[105.64,202.37],[110.29,209.3],[115.35,209.24],[120.76,209.24],[125.57,209.92],[130.69,208.72],[135.87,209.86],[140.89,210.47],[145.92,210.47],[151.06,210.98],[156.31,207.03],[161.21,209.05],[166.61,203.65],[171.48,206.7],[176.78,202.02],[181.36,201.96],[186.85,198.64],[191.89,200.28],[196.68,196.3],[202.27,192.45],[207.36,189.65],[212.39,188.58],[217.47,188.06],[222.29,191.98],[227.49,186.32],[232.6,186.23],[237.88,187.96],[242.81,187.44],[247.79,187.5],[252.62,186.02],[257.83,192.02],[262.97,189.56],[268.13,193.86],[273.29,192.15],[278.05,188.66],[283.16,197.8],[288.31,191.69],[293.81,203.62],[298.88,196.29],[303.63,196.65],[308.49,201.48],[313.69,202.88],[319.02,210.26],[324.32,205.85],[328.98,206.72],[333.97,209.01],[339.38,210.94],[344.07,210.29],[349.32,210.29],[354.68,210.69],[359.74,207.78],[364.9,209.25],[369.82,210.21],[374.99,202.09],[380.14,206.98],[384.93,206.5],[390.34,199.73],[395.08,199.4],[400.01,202.75],[400.36,206.5],[395.14,203.32],[389.91,201.97],[384.82,209.86],[380,211.16],[374.81,204.96],[369.73,212.26],[364.93,213.16],[359.59,210.32],[354.35,213.21],[349.67,212.83],[344.33,213.56],[339.49,212.98],[334,213.26],[329.37,210.1],[324.02,210.08],[318.71,212.23],[314.08,205.31],[309.06,203.54],[303.43,199.53],[298.65,200.27],[293.62,207.57],[288.56,194],[283.44,200.24],[278.55,192.62],[273.07,195.6],[267.83,195.84],[262.73,192.96],[257.78,194.92],[252.57,190.13],[247.65,190.97],[242.46,189.88],[237.51,191.81],[232.34,190.12],[227.29,190],[222.13,193.85],[217.16,190.67],[211.88,190.59],[206.88,192.08],[201.81,194.57],[197.16,199.54],[191.92,203.58],[187.02,201.82],[181.79,204.23],[176.28,204.47],[171.77,210.93],[166.15,207.71],[161.54,211.92],[156.39,210.3],[151.27,212.93],[146.2,212.37],[141.24,213.33],[136.01,213.47],[130.99,212.08],[125.48,213.27],[120.85,211.65],[115.75,211.43],[110.67,211.17],[105.32,205.15],[100.36,201.29]].map(([x, y]) => ({ x, y }));

/** The repair as it was before this round: one rounding, one self-union, one more rounding. */
function twoAttempts(points) {
  const ring = dedupeRing(roundPoints(points));
  if (ring.length < 3) return [];
  if (polygonProblems(ring).length === 0) return area(ring) >= 1 ? [ensureClockwise(ring)] : [];
  const pieces = [];
  for (const ex of union([ring])) {
    const r2 = dedupeRing(roundPoints(ex.points));
    if (r2.length >= 3 && polygonProblems(r2).length === 0 && area(r2) >= 1) pieces.push(ensureClockwise(r2));
  }
  return pieces;
}
const total = (rings) => rings.reduce((n, r) => n + area(r), 0);
const exactArea = union([RIBBON]).reduce((n, ex) => n + area(ex.points), 0);

describe('roundAndRepair: a third attempt, and never silent', () => {
  it('the old repair lost the whole ribbon; the new one keeps what can be kept and says how much it could not', () => {
    expect(exactArea).toBeGreaterThan(800);
    expect(twoAttempts(RIBBON)).toEqual([]); // the failure this round fixes
    const report = {};
    const rings = roundAndRepair(RIBBON, report);
    expect(rings.length).toBeGreaterThan(0);
    expect(total(rings)).toBeGreaterThan(300);
    for (const r of rings) {
      expect(polygonProblems(r), 'valid').toEqual([]);
      expect(r.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
      expect(signedArea(r)).toBeGreaterThan(0); // clockwise on screen
    }
    expect(report.lostArea).toBeGreaterThan(100); // what it could not keep is reported
    expect(report.lostArea).toBeCloseTo(exactArea - total(rings), 5);
  });

  it('a repair that keeps (almost) everything reports nothing, and a ring that was fine after rounding is untouched', () => {
    const report = {};
    const blob = ellipsePolygon({ cx: 100.3, cy: 100.4, rx: 60.2, ry: 40.7, n: 40 });
    const rings = roundAndRepair(blob, report);
    expect(rings).toHaveLength(1);
    expect(report).toEqual({});
    // a bow tie rounds to a self-crossing ring; the self-union repair splits it and loses nothing worth reporting
    const bow = {};
    expect(roundAndRepair([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }], bow)).toHaveLength(2);
    expect(bow).toEqual({});
  });

  it('works without a report object (every older caller), and dust below 1 square unit is still dropped quietly', () => {
    expect(roundAndRepair(RIBBON).length).toBeGreaterThan(0);
    const report = {};
    expect(roundAndRepair([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.2 }], report)).toEqual([]);
    expect(report).toEqual({});
  });

  it('through the emitter: the op says so (OPS-181) instead of losing the outline silently', () => {
    const out = engine([{ op: 'colorZone.add', as: 'ribbon', shape: { type: 'testRibbon' }, color: '#445566' }, { op: 'rect.add', as: 'anchor', cx: 0, cy: 0, w: 10, h: 10 }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-181');
    expect(d, JSON.stringify(out.diagnostics.map((x) => x.code))).toBeDefined();
    expect(d.level).toBe('warn');
    expect(d.message).toMatch(/^ops\[0\] colorZone\.add: 1 outline\(s\) lost about \d+ square units/);
    expect(d.hint).toMatch(/too thin|fatter/);
    expect(out.model.colorZones.length).toBeGreaterThan(0);
  });

  it('an op that creates nothing at all says OPS-108, not OPS-181 as well', () => {
    const out = engine([{ op: 'colorZone.add', as: 'sliver', shape: { type: 'testSliver' }, color: '#445566' }]);
    expect(out.diagnostics.map((d) => d.code)).toContain('OPS-108');
    expect(out.diagnostics.map((d) => d.code)).not.toContain('OPS-181');
  });
});

describe('openClose', () => {
  it('removes spikes and slits narrower than 2r and keeps the size of everything wider', () => {
    const body = toRegion([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
    const spiked = toRegion([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 160, y: 40.5 }, { x: 100, y: 41 }, { x: 100, y: 100 }, { x: 0, y: 100 }]); // a 1 unit wide tail
    const out = openClose([spiked], 1.2);
    expect(out).toHaveLength(1);
    const a = out[0].points;
    const xs = a.map((p) => p.x);
    expect(Math.max(...xs)).toBeLessThan(105); // the tail is gone
    expect(Math.abs(area(a) - area(body.points))).toBeLessThan(40); // the body kept its size (corners are slightly rounded)
    expect(openClose([], 1.2)).toEqual([]);
    expect(openClose([toRegion([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 1 }, { x: 0, y: 1 }])], 1.2)).toEqual([]); // a strip thinner than 2.4 vanishes
  });

  it('leaves a fat smooth shape alone (within 1% of its area)', () => {
    const blob = toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 80, ry: 50, n: 64 }));
    const out = openClose([blob], 1.2);
    expect(out).toHaveLength(1);
    expect(Math.abs(area(out[0].points) - area(blob.points)) / area(blob.points)).toBeLessThan(0.01);
  });
});
