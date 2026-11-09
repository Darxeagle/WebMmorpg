import { describe, it, expect } from 'vitest';
import { makeViewport, niceStep, transformBlock, gridLines, MAX_EDGE } from '../../lib/preview/viewport.js';
import { resolveWindow, resolveRefs, unionBox, padBox, atLeast, contentBounds } from '../../lib/preview/window.js';
import { AgentError } from '../../lib/kernel/errors.js';
import { emptyModel, seeded, rectTerritory } from './helpers.js';

describe('niceStep', () => {
  it('returns the next 1-2-(2.5)-5 step and never less than 1', () => {
    expect(niceStep(0.2)).toBe(1);
    expect(niceStep(1)).toBe(1);
    expect(niceStep(1.01)).toBe(2);
    expect(niceStep(3)).toBe(5);
    expect(niceStep(6)).toBe(10);
    expect(niceStep(11)).toBe(20);
    expect(niceStep(21)).toBe(25);
    expect(niceStep(26)).toBe(50);
    expect(niceStep(110)).toBe(200);
    expect(niceStep(1234)).toBe(2000);
    expect(niceStep(2600)).toBe(5000);
    expect(niceStep(NaN)).toBe(1);
    expect(niceStep(-5)).toBe(1);
    expect(niceStep(Infinity)).toBe(1);
  });
});

describe('makeViewport (fit a bbox)', () => {
  const bbox = { minX: -1000, minY: -500, maxX: 1000, maxY: 500 };

  it('world -> pixel -> world is the identity, on and off the window', () => {
    const vp = makeViewport({ bbox, size: 1000 });
    for (const p of [{ x: 0, y: 0 }, { x: -1000, y: -500 }, { x: 1000, y: 500 }, { x: 123.4, y: -77.7 }, { x: 5000, y: -9000 }]) {
      const back = vp.toWorld(vp.toPx(p));
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
    expect(vp.px([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toHaveLength(2);
  });

  it('applies the gutter offset: the window corner maps to the inner rect origin', () => {
    const vp = makeViewport({ bbox, size: 1000 });
    expect(vp.gutter.l).toBeGreaterThan(0);
    expect(vp.gutter.t).toBeGreaterThan(0);
    expect(vp.toPx({ x: -1000, y: -500 })).toEqual({ x: vp.innerRect.x, y: vp.innerRect.y });
    expect(vp.innerRect.x).toBe(vp.gutter.l);
    expect(vp.width).toBe(vp.gutter.l + vp.innerRect.w);
    expect(vp.height).toBe(vp.gutter.t + vp.innerRect.h);
  });

  it('keeps the aspect ratio uniform and the image within the requested size', () => {
    const vp = makeViewport({ bbox, size: 1000 });
    expect(Math.max(vp.width, vp.height)).toBeLessThanOrEqual(1000);
    expect(vp.width).toBeGreaterThan(vp.height);
    expect(vp.innerRect.w / vp.innerRect.h).toBeCloseTo(2, 1);
    expect(vp.unitsPerPx * vp.scale).toBeCloseTo(1, 9);
    const tall = makeViewport({ bbox: { minX: 0, minY: 0, maxX: 100, maxY: 1000 }, size: 800 });
    expect(tall.height).toBeGreaterThan(tall.width);
    expect(Math.max(tall.width, tall.height)).toBeLessThanOrEqual(800);
  });

  it('caps the image at 2000 px', () => {
    const vp = makeViewport({ bbox, size: 5000 });
    expect(vp.width).toBeLessThanOrEqual(MAX_EDGE);
    expect(vp.sizeCapped).toBe(true);
    expect(makeViewport({ bbox, size: 1500 }).sizeCapped).toBe(false);
  });

  it('no gutter without a grid, or when asked', () => {
    const a = makeViewport({ bbox, size: 800, grid: 'off' });
    expect(a.gutter).toEqual({ l: 0, t: 0, r: 0, b: 0 });
    expect(a.gridStep).toBeNull();
    const b = makeViewport({ bbox, size: 800, gutter: false });
    expect(b.gutter.l).toBe(0);
    expect(b.gridStep).toBeGreaterThan(0);
  });

  it('grid step: auto is about 110 px apart, a number is used as given', () => {
    const vp = makeViewport({ bbox, size: 1000 });
    expect(vp.gridStep * vp.scale).toBeGreaterThanOrEqual(110);
    expect(vp.gridStep * vp.scale).toBeLessThan(260);
    expect(makeViewport({ bbox, size: 1000, grid: 250 }).gridStep).toBe(250);
  });

  it('transformBlock gives what an agent needs to convert a pixel back to world coordinates', () => {
    const vp = makeViewport({ bbox, size: 1000 });
    const t = transformBlock(vp);
    expect(t.yAxis).toBe('down');
    const pixel = { x: 400, y: 300 };
    const world = { x: (pixel.x - t.innerRect.x) / t.scale + t.originWorld.x, y: (pixel.y - t.innerRect.y) / t.scale + t.originWorld.y };
    const ref = vp.toWorld(pixel);
    expect(world.x).toBeCloseTo(ref.x, 1);
    expect(world.y).toBeCloseTo(ref.y, 1);
    expect(t.worldBBox.minX).toBeCloseTo(-1000, 3);
  });

  it('contains / intersects', () => {
    const vp = makeViewport({ bbox, size: 800 });
    expect(vp.contains({ x: 0, y: 0 })).toBe(true);
    expect(vp.contains({ x: 5000, y: 0 })).toBe(false);
    expect(vp.contains({ x: 1010, y: 0 }, 30)).toBe(true);
    expect(vp.intersects({ minX: 900, minY: 0, maxX: 5000, maxY: 10 })).toBe(true);
    expect(vp.intersects({ minX: 1100, minY: 0, maxX: 5000, maxY: 10 })).toBe(false);
  });

  it('degenerate and invalid windows: a zero-size box grows to 1 unit, junk throws RangeError', () => {
    const vp = makeViewport({ bbox: { minX: 5, minY: 5, maxX: 5, maxY: 5 }, size: 300 });
    expect(vp.worldBBox.maxX - vp.worldBBox.minX).toBeGreaterThan(0);
    expect(Number.isFinite(vp.scale)).toBe(true);
    expect(() => makeViewport({ bbox: { minX: NaN, minY: 0, maxX: 1, maxY: 1 }, size: 300 })).toThrow(RangeError);
    expect(() => makeViewport({ bbox: undefined, size: 300 })).toThrow(RangeError);
    expect(() => makeViewport({ bbox, size: 5 })).toThrow(RangeError);
    const swapped = makeViewport({ bbox: { minX: 10, minY: 10, maxX: -10, maxY: -10 }, size: 300 });
    expect(swapped.worldBBox.minX).toBeCloseTo(-10, 6);
  });
});

describe('makeViewport (centre + exact scale)', () => {
  it('has the exact scale, a square image of `size` px and the centre at the middle of the window', () => {
    const vp = makeViewport({ center: { x: 100, y: -50 }, unitsPerPx: 0.5, size: 800 });
    expect(vp.scale).toBe(2);
    expect(vp.width).toBeLessThanOrEqual(800);
    expect(vp.height).toBeLessThanOrEqual(800);
    const mid = vp.toWorld({ x: vp.innerRect.x + vp.innerRect.w / 2, y: vp.innerRect.y + vp.innerRect.h / 2 });
    expect(mid.x).toBeCloseTo(100, 6);
    expect(mid.y).toBeCloseTo(-50, 6);
    expect(vp.worldBBox.maxX - vp.worldBBox.minX).toBeCloseTo(vp.innerRect.w / 2, 6);
  });

  it('rejects a non-positive scale or a bad centre', () => {
    expect(() => makeViewport({ center: { x: 0, y: 0 }, unitsPerPx: 0, size: 500 })).toThrow(RangeError);
    expect(() => makeViewport({ center: { x: NaN, y: 0 }, unitsPerPx: 1, size: 500 })).toThrow(RangeError);
  });
});

describe('gridLines', () => {
  it('lists multiples of the step inside the range, and refuses absurd counts', () => {
    expect(gridLines(-250, 600, 250)).toEqual([-250, 0, 250, 500]);
    expect(gridLines(1, 9, 10)).toEqual([]);
    expect(gridLines(0, 1e9, 1)).toEqual([]);
    expect(gridLines(0, 10, 0)).toEqual([]);
  });
});

describe('windows', () => {
  const territory = rectTerritory(4000, 2000);
  const model = seeded(emptyModel(), (m) => {
    m.addPoint({ x: 100, y: 200 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 900, y: -300 }, 'Camp Fire', 'Camp');
    m.addZone([{ x: 500, y: 500 }, { x: 800, y: 500 }, { x: 800, y: 700 }], 'Camp Zone', 'Camp');
    m.addRect({ centerX: -1500, centerY: 100, width: 100, height: 100, rotationDeg: 0 });
  });

  it('territory: the bounds with a 3% margin', () => {
    const w = resolveWindow({ kind: 'territory' }, { model, territory });
    expect(w.kind).toBe('territory');
    expect(w.viewport.bbox.minX).toBeCloseTo(-2000 - 120, 6);
    expect(w.viewport.bbox.maxY).toBeCloseTo(1000 + 120, 6);
  });

  it('content: territory plus shapes outside it', () => {
    const m = seeded(emptyModel(), (mm) => mm.addPoint({ x: 3000, y: 0 }, 'Far', 'Camp'));
    const box = contentBounds(m, territory);
    expect(box.maxX).toBe(3000);
    expect(box.minX).toBe(-2000);
    expect(resolveWindow({ kind: 'content' }, { model: m, territory }).viewport.bbox.maxX).toBeGreaterThan(3000);
  });

  it('crop: a world rectangle; invalid sizes throw PRV-001', () => {
    expect(resolveWindow({ kind: 'crop', x: 10, y: 20, w: 300, h: 200 }, { model, territory }).viewport.bbox).toEqual({ minX: 10, minY: 20, maxX: 310, maxY: 220 });
    for (const bad of [{ w: 0, h: 5 }, { w: -4, h: 5 }, { w: NaN, h: 5 }, { w: 5, h: Infinity }]) {
      expect(() => resolveWindow({ kind: 'crop', x: 0, y: 0, ...bad }, { model, territory })).toThrow(expect.objectContaining({ code: 'PRV-001' }));
    }
  });

  it('center + zoom becomes a centre and an exact scale (zoom = pixels per world unit)', () => {
    const w = resolveWindow({ kind: 'center', x: 5, y: 6, zoom: 2 }, { model, territory });
    expect(w.viewport).toEqual({ center: { x: 5, y: 6 }, unitsPerPx: 0.5 });
    expect(() => resolveWindow({ kind: 'center', x: 0, y: 0, zoom: 0 }, { model, territory })).toThrow(AgentError);
  });

  it('around: ids or names (case-insensitive fallback), padded 25%, at least 600 units; unknown refs are reported', () => {
    const spawn = model.points[0];
    const byName = resolveWindow({ kind: 'around', refs: ['Spawn'] }, { model, territory });
    const byId = resolveWindow({ kind: 'around', refs: [spawn.id] }, { model, territory });
    const byLower = resolveWindow({ kind: 'around', refs: ['spawn'] }, { model, territory });
    expect(byName.viewport.bbox).toEqual(byId.viewport.bbox);
    expect(byLower.viewport.bbox).toEqual(byId.viewport.bbox);
    const b = byName.viewport.bbox;
    expect(b.maxX - b.minX).toBe(600);
    expect(b.maxY - b.minY).toBe(600);
    expect((b.minX + b.maxX) / 2).toBe(100);
    const two = resolveWindow({ kind: 'around', refs: ['Spawn', 'Camp Fire', 'nope'] }, { model, territory });
    expect(two.notFound).toEqual(['nope']);
    expect(two.viewport.bbox.maxX).toBeGreaterThan(900);
    expect(() => resolveWindow({ kind: 'around', refs: ['nope'] }, { model, territory })).toThrow(expect.objectContaining({ code: 'PRV-003' }));
    expect(() => resolveWindow({ kind: 'around', refs: [] }, { model, territory })).toThrow(expect.objectContaining({ code: 'PRV-003' }));
  });

  it('an unknown window kind is PRV-001', () => {
    expect(() => resolveWindow({ kind: 'moon' }, { model, territory })).toThrow(expect.objectContaining({ code: 'PRV-001' }));
  });

  it('resolveRefs: ambiguous names return every match; ids win over names', () => {
    const m = seeded(emptyModel(), (mm) => {
      mm.addPoint({ x: 0, y: 0 }, 'Tower', 'Tower');
      mm.addPoint({ x: 10, y: 0 }, 'Tower', 'Tower');
      mm.addPoint({ x: 20, y: 0 }, '', 'Tower');
    });
    const r = resolveRefs(m, ['Tower', m.points[2].id, 'x']);
    expect(r.shapes).toHaveLength(3);
    expect(r.ambiguous).toEqual([{ ref: 'Tower', count: 2 }]);
    expect(r.notFound).toEqual(['x']);
    expect(resolveRefs(m, ['']).notFound).toEqual(['']);
  });

  it('box helpers', () => {
    expect(unionBox(null, { minX: 1, minY: 2, maxX: 3, maxY: 4 })).toEqual({ minX: 1, minY: 2, maxX: 3, maxY: 4 });
    expect(unionBox({ minX: 0, minY: 0, maxX: 1, maxY: 1 }, { minX: 5, minY: -2, maxX: 6, maxY: 3 })).toEqual({ minX: 0, minY: -2, maxX: 6, maxY: 3 });
    expect(padBox({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, 0.1)).toEqual({ minX: -10, minY: -10, maxX: 110, maxY: 60 });
    expect(atLeast({ minX: 0, minY: 0, maxX: 10, maxY: 1000 }, 600)).toEqual({ minX: -295, minY: 0, maxX: 305, maxY: 1000 });
  });
});
