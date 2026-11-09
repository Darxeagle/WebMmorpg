import { describe, it, expect } from 'vitest';
import { Placer, rectsOverlap, dotCandidates, centreCandidates, polygonLabelAnchor, effectiveLabelMode, placeLabels, AUTO_NUMBERS_ABOVE } from '../../lib/preview/labels.js';
import { Canvas } from '../../lib/render/raster.js';
import { mulberry32 } from '../../lib/kernel/rng.js';
import { pointInPolygon } from '../../lib/bridge/editorBridge.js';
import { sq } from './helpers.js';

const entity = (n, x, y, over = {}) => ({ n, type: 'point', id: `id${n}`, name: `Point ${n}`, kind: 'Camp', px: { x, y }, radius: 4, priority: 3, anchorType: 'dot', ...over });

describe('Placer', () => {
  it('fits only inside the bounds and away from reserved or placed rectangles', () => {
    const p = new Placer({ x: 0, y: 0, w: 100, h: 50 }, [{ x: 40, y: 0, w: 20, h: 20 }]);
    expect(p.fits({ x: 0, y: 0, w: 30, h: 7 })).toBe(true);
    expect(p.fits({ x: -1, y: 0, w: 30, h: 7 })).toBe(false);
    expect(p.fits({ x: 80, y: 0, w: 30, h: 7 })).toBe(false);
    expect(p.fits({ x: 0, y: 44, w: 30, h: 7 })).toBe(false);
    expect(p.fits({ x: 38, y: 5, w: 10, h: 7 })).toBe(false); // overlaps the reservation
    expect(p.place({ x: 0, y: 30, w: 30, h: 7 })).toBe(true);
    expect(p.place({ x: 10, y: 30, w: 30, h: 7 })).toBe(false);
    expect(p.rects).toHaveLength(2);
    expect(p.fits({ x: 0, y: 36, w: 30, h: 7 })).toBe(false); // needs air between rectangles
    expect(p.fits({ x: 0, y: 41, w: 30, h: 7 })).toBe(true);
  });

  it('rectsOverlap is symmetric and honours padding', () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    const b = { x: 10, y: 0, w: 10, h: 10 };
    expect(rectsOverlap(a, b)).toBe(false);
    expect(rectsOverlap(b, a)).toBe(false);
    expect(rectsOverlap(a, b, 1)).toBe(true);
    expect(rectsOverlap(a, { x: 5, y: 5, w: 10, h: 10 })).toBe(true);
  });
});

describe('candidates', () => {
  it('dot candidates are right, left, above, below, then the diagonals, all clear of the dot', () => {
    const cands = dotCandidates(50, 50, 4, 30, 7);
    expect(cands).toHaveLength(8);
    expect(cands[0].x).toBeGreaterThan(50);
    expect(cands[1].x + cands[1].w).toBeLessThan(50);
    expect(cands[2].y + cands[2].h).toBeLessThan(50);
    expect(cands[3].y).toBeGreaterThan(50);
    for (const c of cands) {
      const overlapsDot = c.x < 54 && c.x + c.w > 46 && c.y < 54 && c.y + c.h > 46;
      expect(overlapsDot).toBe(false);
    }
  });

  it('centre candidates start centred on the anchor', () => {
    const cands = centreCandidates(100, 100, 40, 7);
    expect(cands[0]).toEqual({ x: 80, y: 97, w: 40, h: 7 });
    expect(cands.length).toBeGreaterThan(2);
  });
});

describe('polygonLabelAnchor', () => {
  const win = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };

  it('is inside the polygon, also for concave shapes whose centroid is outside', () => {
    const c = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 80 }, { x: 100, y: 80 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const a = polygonLabelAnchor(c, win);
    expect(pointInPolygon(a, c)).toBe(true);
    const ring = sq(0, 0, 100, 100);
    const b = polygonLabelAnchor(ring, win);
    expect(pointInPolygon(b, ring)).toBe(true);
  });

  it('stays inside the window when the polygon is bigger than the window; null when it is not visible', () => {
    const big = sq(-5000, -5000, 5000, 5000);
    const small = { minX: 100, minY: 100, maxX: 200, maxY: 200 };
    const a = polygonLabelAnchor(big, small);
    expect(a.x).toBeGreaterThanOrEqual(100);
    expect(a.x).toBeLessThanOrEqual(200);
    expect(a.y).toBeGreaterThanOrEqual(100);
    expect(a.y).toBeLessThanOrEqual(200);
    expect(polygonLabelAnchor(sq(0, 0, 50, 50), small)).toBeNull();
    expect(polygonLabelAnchor([{ x: 0, y: 0 }, { x: 1, y: 1 }], win)).toBeNull();
    expect(polygonLabelAnchor([{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 5, y: 9 }], win)).toBeNull();
    expect(polygonLabelAnchor(null, win)).toBeNull();
  });
});

describe('effectiveLabelMode', () => {
  it('auto = names with a number fallback, numbers only on a crowded view', () => {
    expect(effectiveLabelMode('auto', 3)).toBe('names+numbers');
    expect(effectiveLabelMode('auto', AUTO_NUMBERS_ABOVE)).toBe('names+numbers');
    expect(effectiveLabelMode('auto', AUTO_NUMBERS_ABOVE + 1)).toBe('numbers');
    for (const m of ['names', 'numbers', 'none']) expect(effectiveLabelMode(m, 1000)).toBe(m);
  });
});

describe('placeLabels: collision avoidance', () => {
  it('never overlaps two labels and never leaves the bounds, on a crowded random cloud', () => {
    const rnd = mulberry32(5);
    const bounds = { x: 10, y: 10, w: 380, h: 280 };
    const entities = [];
    for (let i = 1; i <= 80; i++) entities.push(entity(i, 20 + rnd() * 360, 20 + rnd() * 260, { name: `Name ${i}`, priority: 1 + (i % 4) }));
    const cv = new Canvas(400, 300, [0, 0, 0]);
    const placer = new Placer(bounds);
    const out = placeLabels(cv, entities, 'names+numbers', placer);
    const placed = [...out.values()].filter((o) => o.rect);
    expect(placed.length).toBeGreaterThan(20);
    for (const o of placed) {
      expect(o.rect.x).toBeGreaterThanOrEqual(bounds.x);
      expect(o.rect.y).toBeGreaterThanOrEqual(bounds.y);
      expect(o.rect.x + o.rect.w).toBeLessThanOrEqual(bounds.x + bounds.w);
      expect(o.rect.y + o.rect.h).toBeLessThanOrEqual(bounds.y + bounds.h);
    }
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(rectsOverlap(placed[i].rect, placed[j].rect), `${i} vs ${j}`).toBe(false);
    // every entity has exactly one outcome
    expect(out.size).toBe(80);
    for (const o of out.values()) expect(['name', 'number', 'dropped']).toContain(o.outcome);
  });

  it('priority decides who gets the free space: the Spawn-level entity wins over a later one', () => {
    const cv = new Canvas(120, 40, [0, 0, 0]);
    const placer = new Placer({ x: 0, y: 0, w: 120, h: 20 }); // room for exactly one long label row
    const a = entity(1, 20, 10, { name: 'Long label', priority: 3 });
    const b = entity(2, 20, 10, { name: 'Long label', priority: 1 });
    const out = placeLabels(cv, [a, b], 'names', placer);
    expect(out.get(b).outcome).toBe('name');
    expect(out.get(a).outcome).toBe('dropped');
  });

  it("'none' places nothing; 'numbers' uses the marker numbers; 'names' never falls back to a number", () => {
    const cv = new Canvas(200, 100, [0, 0, 0]);
    const e = [entity(7, 100, 50)];
    expect(placeLabels(cv, e, 'none', new Placer({ x: 0, y: 0, w: 200, h: 100 })).get(e[0]).outcome).toBe('none');
    expect(placeLabels(cv, e, 'numbers', new Placer({ x: 0, y: 0, w: 200, h: 100 })).get(e[0]).outcome).toBe('number');
    expect(placeLabels(cv, e, 'names', new Placer({ x: 0, y: 0, w: 200, h: 100 })).get(e[0]).outcome).toBe('name');
    const tight = new Placer({ x: 90, y: 40, w: 40, h: 30 });
    expect(placeLabels(cv, e, 'names', tight).get(e[0]).outcome).toBe('dropped');
    expect(placeLabels(cv, e, 'names+numbers', new Placer({ x: 90, y: 40, w: 40, h: 30 })).get(e[0]).outcome).toBe('number');
  });

  it('draws visible text, and zone labels are centred on their anchor', () => {
    const cv = new Canvas(200, 60, [0, 0, 0]);
    const z = entity(1, 100, 30, { type: 'zone', anchorType: 'centre', radius: 0, name: 'Camp A', color: [255, 100, 100] });
    const out = placeLabels(cv, [z], 'names', new Placer({ x: 0, y: 0, w: 200, h: 60 }));
    const r = out.get(z).rect;
    expect(Math.abs(r.x + r.w / 2 - 100)).toBeLessThanOrEqual(1);
    let lit = 0;
    for (let i = 0; i < cv.data.length; i += 3) if (cv.data[i] > 100) lit++;
    expect(lit).toBeGreaterThan(10);
  });

  it('long names are cut with ".." on the image', () => {
    const cv = new Canvas(400, 60, [0, 0, 0]);
    const e = entity(1, 200, 30, { name: 'X'.repeat(80) });
    const r = placeLabels(cv, [e], 'names', new Placer({ x: 0, y: 0, w: 400, h: 60 })).get(e).rect;
    expect(r.w).toBe((36 * 6) - 1);
  });
});
