// placement/gradient.js planGradient: the colour plan of a gradient (how many bands, which OKLab colours).

import { describe, it, expect } from 'vitest';
import { planGradient, maxStepDeltaE } from '../../../lib/ops/placement/gradient.js';
import { rgbToOklab, parseColor, deltaE } from '../../../lib/kernel/color.js';

const L = (hex) => rgbToOklab(parseColor(hex))[0];

describe('planGradient', () => {
  it('auto: a small colour span needs few bands, a big one more, never more than 12 or fewer than 4', () => {
    const small = planGradient(['#5a4a30', '#5e4e33']);
    const mid = planGradient(['#3a4a28', '#141a0e']);
    const huge = planGradient(['#000000', '#ffffff']);
    expect(small.steps).toBe(4);
    expect(mid.steps).toBeGreaterThanOrEqual(6);
    expect(mid.steps).toBeLessThanOrEqual(12);
    expect(huge.steps).toBe(12);
    expect(small.auto && mid.auto && huge.auto).toBe(true);
  });

  it('keeps every neighbour step under maxDeltaE when it can, and says so when it cannot', () => {
    const mid = planGradient(['#3a4a28', '#141a0e']);
    expect(mid.exceeds).toBe(false);
    expect(mid.maxStep).toBeLessThanOrEqual(4);
    expect(mid.maxStep).toBeCloseTo(maxStepDeltaE(mid.colors), 9);
    const huge = planGradient(['#000000', '#ffffff']);
    expect(huge.exceeds).toBe(true);
    expect(huge.maxStep).toBeGreaterThan(4);
    expect(planGradient(['#000000', '#ffffff'], { maxDeltaE: 12 }).exceeds).toBe(false);
  });

  it('includes both end anchors, is monotone in lightness for a dark-to-light ramp, and is OKLab-even', () => {
    const p = planGradient(['#202020', '#a0a0a0'], { steps: 9 });
    expect(p.colors).toHaveLength(9);
    expect(p.colors[0]).toBe('#202020');
    expect(p.colors[8]).toBe('#a0a0a0');
    for (let i = 1; i < p.colors.length; i++) expect(L(p.colors[i])).toBeGreaterThan(L(p.colors[i - 1]));
    const steps = p.colors.slice(1).map((c, i) => deltaE(p.colors[i], c));
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.6); // even steps (8-bit rounding only)
    expect(p.auto).toBe(false);
  });

  it('goes through a middle anchor and respects maxBands', () => {
    const p = planGradient(['#202020', '#a04020', '#e0e0a0'], { steps: 7 });
    expect(p.colors).toHaveLength(7);
    expect(planGradient(['#000000', '#ffffff'], { maxBands: 5 }).steps).toBe(5);
    expect(planGradient(['#000000', '#ffffff'], { maxBands: 1 }).steps).toBe(2);
  });

  it('refuses fewer than two anchors', () => {
    expect(() => planGradient(['#202020'])).toThrow(/two or more/);
    expect(() => planGradient([])).toThrow(/two or more/);
  });
});
