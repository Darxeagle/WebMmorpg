// Hostile and large inputs: the preview must keep working (it is the agent's eyes), and stay fast on big maps.

import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { renderSheet } from '../../lib/preview/sheet.js';
import { mulberry32 } from '../../lib/kernel/rng.js';
import { Territory } from '../../lib/territory/Territory.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel } from './helpers.js';
import { CLIENT_CLEAR } from '../../lib/preview/palette.js';

const WINDOW = { kind: 'bbox', bbox: { minX: -250, minY: -250, maxX: 250, maxY: 250 } };
const render = (model, opts = {}) => renderMapView(model, rectTerritory(400), { window: WINDOW, size: 500, ...opts });
const codes = (res) => res.diagnostics.map((d) => d.code);

describe('hostile model content', () => {
  it('non-finite, too-short and absurd shapes do not stop the picture (the bad ground is flagged, the rest is drawn)', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-100, -100, 100, 100), '#336699');
    });
    model.colorZones.push({ id: 'nan', name: 'NaN ground', color: '#ff0000', points: [{ x: 0, y: 0 }, { x: NaN, y: 10 }, { x: 50, y: 50 }] });
    model.colorZones.push({ id: 'two', name: 'Two points', color: '#ff0000', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] });
    model.colorZones.push({ id: 'huge', name: 'Huge', color: '#00ff00', points: [{ x: -1e12, y: -1e12 }, { x: 1e12, y: -1e12 }, { x: 1e12, y: 1e12 }, { x: -1e12, y: 1e12 }] });
    model.zones.push({ id: 'z1', name: 'One point', kind: 'Camp', points: [{ x: 1, y: 1 }] });
    model.zones.push({ id: 'z2', name: 'NaN zone', kind: 'Camp', points: [{ x: 0, y: 0 }, { x: NaN, y: NaN }, { x: 5, y: 5 }] });
    model.points.push({ id: 'p1', name: 'NaN point', kind: 'Camp', x: NaN, y: 4 });
    model.points.push({ id: 'p2', name: 'Far point', kind: 'Camp', x: 1e12, y: 1e12 });
    model.obstaclePolygons.push({ id: 'o1', name: 'two', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }] });
    model.obstacleRects.push({ id: 'r1', name: 'zero', centerX: 0, centerY: 0, width: 0, height: 0, rotationDeg: 0 });
    let res;
    expect(() => {
      res = render(model, { layers: 'all', labels: 'names' });
    }).not.toThrow();
    const flagged = res.sidecar.skippedPolygons.map((s) => [s.id, s.problem]);
    expect(flagged).toEqual(expect.arrayContaining([['nan', 'non-finite'], ['two', 'too-few-vertices']]));
    expect(codes(res).filter((c) => c === 'PRV-102').length).toBeGreaterThanOrEqual(2);
    expect(res.sidecar.image.width).toBeGreaterThan(100);
    // the valid zone and the huge green ground are drawn
    expect(res.sidecar.markers.some((m) => m.name === 'Far point')).toBe(false); // not in the window
    const withoutHuge = render(seeded(emptyModel(), (m) => m.addColorZone(sq(-100, -100, 100, 100), '#336699')), { layers: 'none,ground' });
    expect(worldPixel(withoutHuge, 0, 0)).toEqual([0x33, 0x66, 0x99]);
  });

  it('a map with nothing in it renders (clear colour, outline, scale bar) and a window far outside the territory too', () => {
    const empty = seeded(emptyModel(), () => {});
    const res = render(empty, {});
    expect(res.sidecar.inView).toMatchObject({ colorZones: 0, points: 0 });
    expect(res.sidecar.markers).toEqual([]);
    expect(worldPixel(renderMapView(empty, rectTerritory(400), { window: { kind: 'crop', x: 5000, y: 5000, w: 300, h: 300 }, size: 400, layers: 'none,ground' }), 5100, 5100)).toEqual([...CLIENT_CLEAR]);
    const far = renderMapView(empty, rectTerritory(400), { window: { kind: 'crop', x: 5000, y: 5000, w: 300, h: 300 }, size: 400 });
    expect(far.width).toBeGreaterThan(100);
  });

  it('extreme zoom levels and extreme aspect ratios still give a valid image', () => {
    const model = seeded(emptyModel(), (m) => m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn'));
    for (const window of [{ kind: 'center', x: 0, y: 0, zoom: 100 }, { kind: 'center', x: 0, y: 0, zoom: 0.01 }, { kind: 'crop', x: 0, y: 0, w: 4000, h: 3 }, { kind: 'crop', x: 0, y: 0, w: 2, h: 4000 }]) {
      const res = renderMapView(model, rectTerritory(400), { window, size: 600 });
      expect(res.width).toBeLessThanOrEqual(600);
      expect(res.height).toBeLessThanOrEqual(600);
      expect(res.width).toBeGreaterThan(0);
      expect(res.rgb.length).toBe(res.width * res.height * 3);
    }
  });

  it('a very large territory and many layers do not exhaust memory or time', () => {
    const big = Territory.fromSpec('rect:60000x60000');
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-30000, -30000, 30000, 30000), '#336633');
      m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
      m.addRect({ centerX: 1000, centerY: 1000, width: 500, height: 500, rotationDeg: 10 });
    });
    const t0 = performance.now();
    const res = renderMapView(model, big, { layers: 'all' });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(res.sidecar.transform.unitsPerPx).toBeGreaterThan(30);
  });
});

describe('a big synthetic map', () => {
  function bigModel() {
    const rnd = mulberry32(99);
    return seeded(emptyModel(), (m) => {
      for (let i = 0; i < 400; i++) {
        const cx = (rnd() - 0.5) * 7000;
        const cy = (rnd() - 0.5) * 7000;
        const pts = [];
        const n = 12;
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2;
          const r = 80 + rnd() * 160;
          pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
        }
        m.addColorZone(pts, ['#3a7a3a', '#4a8a4a', '#6a7a3a', '#8a7a4a'][i % 4]);
      }
      for (let i = 0; i < 1500; i++) m.addRect({ centerX: (rnd() - 0.5) * 7000, centerY: (rnd() - 0.5) * 7000, width: 30 + rnd() * 120, height: 30 + rnd() * 120, rotationDeg: Math.floor(rnd() * 90) });
      for (let i = 0; i < 120; i++) m.addPoint({ x: (rnd() - 0.5) * 7000, y: (rnd() - 0.5) * 7000 }, `Point ${i}`, i === 0 ? 'Spawn' : 'Camp');
      for (let i = 0; i < 60; i++) {
        const cx = (rnd() - 0.5) * 7000;
        const cy = (rnd() - 0.5) * 7000;
        m.addZone([{ x: cx - 150, y: cy - 100 }, { x: cx + 150, y: cy - 120 }, { x: cx + 130, y: cy + 110 }, { x: cx - 160, y: cy + 90 }], `Zone ${i}`, 'Camp');
      }
    });
  }
  const territory = Territory.fromSpec('blob:8000x8000:seed=3');

  it('renders 400 colorZones, 1500 obstacles, 120 points and 60 zones with every layer in a few seconds', () => {
    const model = bigModel();
    const t0 = performance.now();
    const res = renderMapView(model, territory, { layers: 'all', obstacles: 'both' });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(6000);
    expect(res.sidecar.markers.length).toBe(180);
    expect(res.sidecar.warnings.length).toBeLessThan(60); // diagnostics are capped per code
    expect(JSON.stringify(res.sidecar).length).toBeLessThan(600_000);
  });

  it('caps the number of diagnostics per code and says so', () => {
    const model = seeded(emptyModel(), () => {});
    for (let i = 0; i < 40; i++) model.colorZones.push({ id: `bow${i}`, name: `Bow ${i}`, color: '#ff0000', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }] });
    const res = render(model, { layers: 'none,ground' });
    const skipped = res.diagnostics.filter((d) => d.code === 'PRV-102');
    expect(skipped.length).toBeLessThanOrEqual(13);
    expect(skipped.at(-1).message).toContain('and more findings');
    expect(res.sidecar.skippedPolygons).toHaveLength(40); // the table is complete
  });

  it('a contact sheet of the big map stays within 2000 px', () => {
    const sheet = renderSheet(bigModel(), territory, {});
    expect(sheet.width).toBeLessThanOrEqual(2000);
    expect(sheet.height).toBeLessThanOrEqual(2000);
  }, 20_000); // (4 pictures with the look layer: about 3 s alone, more under load)
});
