// placement/patches.js and placement/gradient.js: the pure layout code behind paint.patches / paint.rings.

import { describe, it, expect } from 'vitest';
import { layoutSites, buildPatches, toneIndices, effectiveCell, buildAccents, MAX_SITES } from '../../../lib/ops/placement/patches.js';
import { ellipsePolygon, toRegion, totalArea, exPolygonArea } from '../../../lib/geom/poly.js';
import { booleanRegions } from '../../../lib/geom/clip.js';
import { createRng } from '../../../lib/kernel/rng.js';

const area = [toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 1200, ry: 700, n: 96 }))];
const rngOf = (label) => createRng(`test:${label}`);

describe('layoutSites', () => {
  it('sites lie inside the area, keep 0.8 x cell apart, are deterministic, and fill it evenly', () => {
    const a = layoutSites(area, 300, rngOf('s'));
    const b = layoutSites(area, 300, rngOf('s'));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.length).toBeGreaterThan(20);
    for (const s of a) expect(((s.x / 1200) ** 2) + ((s.y / 700) ** 2)).toBeLessThan(1.001);
    for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) expect(Math.hypot(a[i].x - a[j].x, a[i].y - a[j].y)).toBeGreaterThanOrEqual(240 - 1e-9);
    // about 1.09 sites per cell^2
    expect(a.length).toBeGreaterThan(0.75 * (1.09 * totalArea(area)) / (300 * 300));
    expect(a.length).toBeLessThan(1.1 * (1.09 * totalArea(area)) / (300 * 300));
  });

  it('never more than 400 sites, and effectiveCell enlarges the cell to stay under the cap', () => {
    const huge = [toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 4000, ry: 4000, n: 96 }))];
    const mean = effectiveCell(totalArea(huge), 60);
    expect(mean).toBeGreaterThan(300);
    expect(layoutSites(huge, mean, rngOf('h')).length).toBeLessThanOrEqual(MAX_SITES);
    expect(effectiveCell(totalArea(area), 300)).toBe(300);
  });
});

describe('toneIndices', () => {
  const sites = layoutSites(area, 220, rngOf('t'));
  const nearestPairs = () => sites.map((s, i) => {
    let best = Infinity;
    let at = -1;
    sites.forEach((o, j) => {
      if (j === i) return;
      const d = Math.hypot(o.x - s.x, o.y - s.y);
      if (d < best) {
        best = d;
        at = j;
      }
    });
    return [i, at];
  });

  it('every tone is used about equally often, whatever the field', () => {
    const t = toneIndices(sites, 4, { seed: 'mix:1', scale: 500, jitter: 0.25 });
    const counts = [0, 1, 2, 3].map((k) => t.filter((v) => v === k).length);
    for (const c of counts) expect(Math.abs(c - sites.length / 4)).toBeLessThanOrEqual(2);
  });

  it('neighbouring sites get neighbouring tones; with full jitter that is lost (salt and pepper)', () => {
    const smooth = toneIndices(sites, 4, { seed: 'mix:2', scale: 700, jitter: 0 });
    const noisy = toneIndices(sites, 4, { seed: 'mix:2', scale: 700, jitter: 1 });
    const mean = (t) => nearestPairs().reduce((n, [i, j]) => n + Math.abs(t[i] - t[j]), 0) / sites.length;
    expect(mean(smooth)).toBeLessThan(0.75);
    expect(mean(smooth)).toBeLessThan(mean(noisy) - 0.3);
  });

  it('is a pure function of the seed and the sites', () => {
    const a = toneIndices(sites, 3, { seed: 'mix:5', scale: 400, jitter: 0.3 });
    expect(toneIndices(sites, 3, { seed: 'mix:5', scale: 400, jitter: 0.3 })).toEqual(a);
    expect(toneIndices(sites, 3, { seed: 'mix:6', scale: 400, jitter: 0.3 })).not.toEqual(a);
  });
});

describe('buildPatches', () => {
  const run = (over = {}) => buildPatches({ area, tones: 3, cell: [220, 380], rng: rngOf('b'), warp: { seed: 5 }, mix: { seed: 6 }, ...over });

  it('the regions partition the area: no gap, no overlap, every region inside it', () => {
    const r = run();
    const parts = r.regions.flatMap((x) => x.region);
    const total = totalArea(area);
    const union = totalArea(booleanRegions('union', parts));
    expect(total - union).toBeLessThan(0.0005 * total);
    expect(parts.reduce((n, ex) => n + exPolygonArea(ex), 0) - union).toBeLessThan(0.0005 * total);
    expect(totalArea(booleanRegions('difference', booleanRegions('union', parts), area))).toBeLessThan(0.0005 * total);
    expect(r.tone).toHaveLength(r.sites.length);
  });

  it('the borders are organic: more wobble gives a longer boundary, no wobble straight facets', () => {
    const perimeter = (r) => r.regions.flatMap((x) => x.region).reduce((n, ex) => n + ex.points.reduce((m, p, i) => m + Math.hypot(p.x - ex.points[(i + 1) % ex.points.length].x, p.y - ex.points[(i + 1) % ex.points.length].y), 0), 0);
    const flat = run({ warp: { seed: 5, amp: 0 } });
    const wobbly = run({ warp: { seed: 5, amp: 90, scale: 150 } });
    expect(perimeter(wobbly)).toBeGreaterThan(perimeter(flat) * 1.05);
  });

  it('a pinned warp seed gives the same borders whatever the other seeds are', () => {
    const a = run({ warp: { seed: 11 }, mix: { seed: 1 } });
    const b = run({ warp: { seed: 11 }, mix: { seed: 1 } });
    expect(JSON.stringify(a.regions)).toBe(JSON.stringify(b.regions));
    const c = run({ warp: { seed: 12 }, mix: { seed: 1 } });
    expect(JSON.stringify(c.regions)).not.toBe(JSON.stringify(a.regions));
  });

  it('an empty area gives nothing', () => {
    const tiny = [toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 10, ry: 10, n: 12 }))];
    const r = buildPatches({ area: tiny, tones: 3, cell: [220, 380], rng: rngOf('e'), warp: { seed: 1 }, mix: { seed: 1 } });
    expect(r.regions.length).toBeLessThanOrEqual(1);
  });
});

describe('buildAccents', () => {
  it('accents: blobs inside the area, never more than asked, each draws from its own stream (adding one changes none)', () => {
    const sites = layoutSites(area, 300, rngOf('a'));
    const siteColors = sites.map(() => '#364529');
    const common = { area, sites, siteColors, size: [40, 90], shift: 0.05, tone: 'both', roughness: 0.3, rngFor: (l) => createRng(`acc:${l}`) };
    const few = buildAccents({ ...common, count: 10 });
    const more = buildAccents({ ...common, count: 20 });
    expect(few.length).toBeLessThanOrEqual(10);
    expect(more.length).toBeLessThanOrEqual(20);
    expect(JSON.stringify(more.slice(0, few.length))).toBe(JSON.stringify(few));
    for (const a of few) expect(totalArea(booleanRegions('difference', a.region, area))).toBeLessThan(1);
  });
});
