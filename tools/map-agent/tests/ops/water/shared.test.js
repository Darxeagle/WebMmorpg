// lib/ops/build/waterShared.js: names and labels of crossings, the exact crossing rectangle (hole-free vertex-limited pieces: chunkByVertices, tests/ops/geom.ops.test.js).

import { describe, it, expect } from 'vitest';
import { planCrossingNames, stripRegion, crossingRegion, deeper, fordColor } from '../../../lib/ops/build/waterShared.js';
import { deltaE, rgbToOklab, parseColor } from '../../../lib/kernel/color.js';
import { totalArea, boundsOfRegions } from '../../../lib/geom/poly.js';

const sq = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

describe('crossing names', () => {
  it('unnamed crossings are numbered per kind in order, named ones keep their name; labels are unique and valid part labels', () => {
    const plan = planCrossingNames([{ kind: 'ford' }, { kind: 'bridge' }, { kind: 'ford' }, { kind: 'bridge', name: 'Old Bridge' }, { kind: 'ford', name: 'Old Bridge!' }, { kind: 'ford', name: 'Брод' }], 'Ashen River');
    expect(plan.map((p) => p.name)).toEqual(['Ashen River Ford', 'Ashen River Bridge', 'Ashen River Ford 2', 'Old Bridge', 'Old Bridge!', 'Брод']);
    expect(plan.map((p) => p.label)).toEqual(['ford1', 'bridge1', 'ford2', 'old-bridge', 'old-bridge-2', 'fordx']);
    for (const p of plan) expect(p.label).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/);
    expect(new Set(plan.map((p) => p.label)).size).toBe(plan.length);
  });

  it('a name that slugs to an existing label gets a numbered label, also at the length limit', () => {
    const long = 'a'.repeat(40);
    const plan = planCrossingNames([{ kind: 'ford', name: long }, { kind: 'ford', name: `${long}b` }], 'R');
    expect(plan[0].label).toBe('a'.repeat(32));
    expect(plan[1].label).toBe(`${'a'.repeat(28)}-2`);
    expect(plan[1].label.length).toBeLessThanOrEqual(32);
  });
});

describe('strips and colours', () => {
  it('stripRegion is the exact rectangle with butt ends; crossingRegion is `along` long in the flow direction and `across` wide, centred on the point', () => {
    const strip = stripRegion({ x: 0, y: 0 }, { x: 400, y: 0 }, 90);
    expect(boundsOfRegions(strip)).toMatchObject({ minX: 0, maxX: 400, minY: -45, maxY: 45 });
    expect(strip[0].points).toHaveLength(4);
    const c = crossingRegion(100, 200, 1, 0, 91, 250); // flowing east: 91 long in x, 250 across in y
    expect(boundsOfRegions(c)).toMatchObject({ minX: 54.5, maxX: 145.5, minY: 75, maxY: 325 });
    const diagonal = crossingRegion(0, 0, Math.SQRT1_2, Math.SQRT1_2, 100, 200);
    expect(Math.abs(totalArea(diagonal) - 100 * 200)).toBeLessThan(10); // Clipper works on 0.01 integers
  });

  it('deeper and fordColor shift the OKLab lightness: valid hex colours, darker / lighter than the water, the hue stays', () => {
    const water = '#3f7fb0';
    expect(deeper(water, 0)).toBe(water);
    const one = deeper(water, 0.14);
    expect(one).toMatch(/^#[0-9a-f]{6}$/);
    expect(deltaE(water, one)).toBeGreaterThan(4.5); // 0.14 per ring: a step the eye reads as depth
    expect(deltaE(water, one)).toBeLessThan(7);
    expect(rgbToOklab(parseColor(one))[0]).toBeLessThan(rgbToOklab(parseColor(water))[0]);
    expect(deltaE(water, deeper(water, 0.6))).toBeGreaterThan(deltaE(water, one)); // darker with the option
    expect(deeper(water, 99)).toMatch(/^#[0-9a-f]{6}$/); // clamped, never black or invalid
    const ford = fordColor(water);
    expect(rgbToOklab(parseColor(ford))[0]).toBeGreaterThan(rgbToOklab(parseColor(water))[0]);
    expect(deltaE(water, ford)).toBeGreaterThan(10);
  });
});
