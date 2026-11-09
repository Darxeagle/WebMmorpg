import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { composeSheet, renderSheet, sheetTileSize, sheetColumns, autoWindows, SHEET_GAP, SHEET_CAPTION_H } from '../../lib/preview/sheet.js';
import { emptyModel, seeded, rectTerritory, sq, pixelAt } from './helpers.js';

const territory = rectTerritory(4000, 3000);

function richModel() {
  return seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-1800, -1300, 1800, 1300), '#336633');
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 100, y: 50 }, 'Elder Home', 'Home');
    for (let i = 0; i < 6; i++) m.addPoint({ x: 1200 + i * 30, y: -900 + (i % 2) * 40 }, `Camp Post ${i}`, 'Camp');
    for (let i = 0; i < 4; i++) m.addPoint({ x: -1300 + i * 25, y: 800 }, `Far Post ${i}`, 'Camp');
    m.addZone(sq(1100, -1000, 1500, -700), 'Camp A', 'Camp');
    m.addRect({ centerX: 400, centerY: 300, width: 200, height: 200, rotationDeg: 0 });
  });
}

describe('sheet layout', () => {
  it('panel sizes keep the composed sheet within 2000 px for 1..4 panels', () => {
    expect(sheetColumns(1)).toBe(1);
    expect(sheetColumns(2)).toBe(2);
    expect(sheetColumns(4)).toBe(2);
    expect(sheetTileSize(1)).toBe(1400);
    expect(sheetTileSize(2)).toBe(996);
    expect(sheetTileSize(3)).toBe(976);
    expect(sheetTileSize(4)).toBe(976);
    for (const n of [1, 2, 3, 4]) {
      const tile = sheetTileSize(n);
      const c = sheetColumns(n);
      const r = Math.ceil(n / c);
      expect(c * tile + SHEET_GAP * (c - 1)).toBeLessThanOrEqual(2000);
      expect(r * (tile + SHEET_CAPTION_H) + SHEET_GAP * (r - 1)).toBeLessThanOrEqual(2000);
    }
    expect(sheetTileSize(4, { maxLong: 1000 })).toBeLessThan(500);
  });

  it('composeSheet places the panels with captions and keeps their pixels', () => {
    const model = richModel();
    const tile = sheetTileSize(4);
    const views = [0, 1, 2, 3].map((i) => renderMapView(model, territory, { view: 'sheet', size: tile, window: { kind: 'crop', x: -1000 + i * 300, y: -700, w: 800, h: 800 } }));
    const sheet = composeSheet(views.map((view, i) => ({ caption: `PANEL ${i + 1}`, view })));
    expect(sheet.width).toBeLessThanOrEqual(2000);
    expect(sheet.height).toBeLessThanOrEqual(2000);
    expect(sheet.sidecar.kind).toBe('sheet');
    expect(sheet.sidecar.layout).toMatchObject({ columns: 2, rows: 2, gap: SHEET_GAP, captionHeight: SHEET_CAPTION_H });
    expect(sheet.sidecar.panels).toHaveLength(4);
    for (const [i, p] of sheet.sidecar.panels.entries()) {
      expect(p.index).toBe(i + 1);
      expect(p.size).toEqual({ width: views[i].width, height: views[i].height });
      // panel pixel + origin = sheet pixel
      for (const [x, y] of [[5, 5], [100, 100], [p.size.width - 1, p.size.height - 1]]) {
        const a = pixelAt(views[i], x, y);
        const b = pixelAt(sheet, p.origin.x + x, p.origin.y + y);
        expect(b).toEqual(a);
      }
      // its own transform is kept
      expect(p.sidecar.transform.scale).toBeGreaterThan(0);
    }
    // the caption band is not blank
    let lit = 0;
    for (let x = 0; x < 200; x++) for (let y = 0; y < SHEET_CAPTION_H; y++) if (pixelAt(sheet, x, y)[0] > 200) lit++;
    expect(lit).toBeGreaterThan(30);
    expect(sheet.sidecar.image.rgbSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sheet.text.join('\n')).toContain('Contact sheet: prv');
    expect(sheet.text.join('\n')).toContain('Panel 4 "PANEL 4"');
  });

  it('refuses to build a sheet above the limit, and an empty one', () => {
    const model = richModel();
    const big = renderMapView(model, territory, { view: 'sheet', size: 1500 });
    expect(() => composeSheet([{ caption: 'a', view: big }, { caption: 'b', view: big }])).toThrow(RangeError);
    expect(() => composeSheet([])).toThrow(RangeError);
  });

  it('merges the warnings of all panels without duplicates', () => {
    const model = richModel();
    model.colorZones.push({ id: 'bow', name: 'Bow', color: '#c04040', points: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }] });
    const a = renderMapView(model, territory, { view: 'sheet', size: 400 });
    const b = renderMapView(model, territory, { view: 'sheet', size: 400, window: { kind: 'crop', x: -100, y: -100, w: 400, h: 400 } });
    const sheet = composeSheet([{ caption: 'a', view: a }, { caption: 'b', view: b }]);
    const skipped = sheet.sidecar.warnings.filter((w) => w.code === 'PRV-102');
    expect(skipped).toHaveLength(1);
  });
});

describe('autoWindows', () => {
  const box = (x, y, w = 50, h = 50) => ({ minX: x, minY: y, maxX: x + w, maxY: y + h });

  it('pads by 25% and grows to at least 600 units', () => {
    const [w] = autoWindows(richModel(), { boxes: [box(0, 0, 100, 100)] });
    expect(w.maxX - w.minX).toBe(600);
    expect((w.minX + w.maxX) / 2).toBe(50);
    const [wide] = autoWindows(richModel(), { boxes: [box(0, 0, 2000, 100)] });
    expect(wide.maxX - wide.minX).toBe(3000);
  });

  it('merges overlapping windows and respects the maximum', () => {
    const near = autoWindows(richModel(), { boxes: [box(0, 0), box(100, 100), box(200, 0)] });
    expect(near).toHaveLength(1);
    const far = autoWindows(richModel(), { boxes: [box(0, 0), box(5000, 0), box(0, 5000), box(5000, 5000), box(10000, 0)], max: 3 });
    expect(far).toHaveLength(3);
    expect(autoWindows(richModel(), { boxes: [box(0, 0), box(5000, 0)], max: 1 })).toHaveLength(1);
  });

  it('without anything to look at: around Spawn and the busiest areas (deterministic)', () => {
    const wins = autoWindows(richModel(), {});
    expect(wins.length).toBeGreaterThanOrEqual(2);
    expect(wins.length).toBeLessThanOrEqual(3);
    const spawn = wins[0];
    expect(spawn.minX).toBeLessThanOrEqual(0);
    expect(spawn.maxX).toBeGreaterThanOrEqual(0);
    expect(autoWindows(richModel(), {})).toEqual(wins);
    expect(autoWindows(emptyModel(), {})).toEqual([]);
  });

  it('ignores null boxes', () => {
    expect(autoWindows(richModel(), { boxes: [null, box(0, 0)] })).toHaveLength(1);
  });
});

describe('renderSheet', () => {
  it('overview + up to 3 detail windows, within 2000 px, with their own transforms', () => {
    const sheet = renderSheet(richModel(), territory, {});
    expect(sheet.sidecar.panels.length).toBeGreaterThanOrEqual(2);
    expect(sheet.sidecar.panels.length).toBeLessThanOrEqual(4);
    expect(sheet.width).toBeLessThanOrEqual(2000);
    expect(sheet.height).toBeLessThanOrEqual(2000);
    expect(sheet.sidecar.panels[0].caption).toBe('OVERVIEW');
    expect(sheet.sidecar.panels[1].caption).toMatch(/^DETAIL 1: x -?\d+\.\.-?\d+, y -?\d+\.\.-?\d+$/);
    const overviewScale = sheet.sidecar.panels[0].sidecar.transform.scale;
    expect(sheet.sidecar.panels[1].sidecar.transform.scale).toBeGreaterThan(overviewScale);
    expect(sheet.sidecar.panels[0].sidecar.layers.find((l) => l.name === 'legend').drawn).toBe(false);
  });

  it('frames the highlighted shapes in a detail panel', () => {
    const model = richModel();
    const sheet = renderSheet(model, territory, { highlight: ['Camp A'] });
    expect(sheet.sidecar.panels).toHaveLength(2);
    const b = sheet.sidecar.panels[1].sidecar.transform.worldBBox;
    expect(b.minX).toBeLessThanOrEqual(1100);
    expect(b.maxX).toBeGreaterThanOrEqual(1500);
    expect(b.minY).toBeLessThanOrEqual(-1000);
    expect(b.maxY).toBeGreaterThanOrEqual(-700);
    expect(sheet.sidecar.panels[1].sidecar.highlight[0]).toMatchObject({ name: 'Camp A', inView: true });
  });

  it('explicit windows are used as given; no windows gives a lone overview panel', () => {
    const sheet = renderSheet(richModel(), territory, { windows: [{ kind: 'crop', x: 0, y: 0, w: 500, h: 400 }, { kind: 'center', x: 1200, y: -900, zoom: 1 }] });
    expect(sheet.sidecar.panels).toHaveLength(3);
    expect(sheet.sidecar.panels[1].sidecar.transform.worldBBox.minX).toBeCloseTo(0, 3);
    const alone = renderSheet(richModel(), territory, { windows: [] });
    expect(alone.sidecar.panels).toHaveLength(1);
    expect(Math.max(alone.width, alone.height)).toBeLessThanOrEqual(1400 + 40);
  });

  it('a smaller size shrinks the whole sheet', () => {
    const sheet = renderSheet(richModel(), territory, { size: 1200 });
    expect(sheet.width).toBeLessThanOrEqual(1200);
    expect(sheet.height).toBeLessThanOrEqual(1200);
  });

  it('is deterministic', () => {
    const a = renderSheet(richModel(), territory, {});
    const b = renderSheet(richModel(), territory, {});
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
  });
});
