import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { assertTravelField, heatStats, paintHeat } from '../../lib/preview/heat.js';
import { travelField, DEFAULT_CELL, fieldCounts } from '../../lib/validation/field.js';
import { heatColor, CLIENT_CLEAR, ALPHA } from '../../lib/preview/palette.js';
import { makeViewport } from '../../lib/preview/viewport.js';
import { Canvas } from '../../lib/render/raster.js';
import { emptyModel, seeded, rectTerritory, worldPixel, near } from './helpers.js';

/** A synthetic stand-in for lib/validation/field.js: 10x10 cells of 40 u over (-200,-200)..(200,200). */
function syntheticField({ Type = Float32Array } = {}) {
  const cols = 10;
  const rows = 10;
  const dist = new Type(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let v;
      if (c < 2) v = -1; // not walkable
      else if (r >= 8) v = Infinity; // walkable but unreachable
      else v = (c - 2) * 40 + r * 10;
      dist[r * cols + c] = v;
    }
  }
  return { originX: -200, originY: -200, cell: 40, cols, rows, dist, from: { x: -100, y: -100 }, speedUnitsPerSec: 100 };
}
const cellCentre = (field, c, r) => ({ x: field.originX + (c + 0.5) * field.cell, y: field.originY + (r + 0.5) * field.cell });
const WINDOW = { kind: 'bbox', bbox: { minX: -250, minY: -250, maxX: 250, maxY: 250 } };
const render = (opts) => renderMapView(seeded(emptyModel(), () => {}), rectTerritory(400), { window: WINDOW, size: 520, gutter: false, layers: 'none,heat', ...opts });
const blend = (base, c, a) => base.map((v, i) => Math.round(v + (c[i] - v) * a));

describe('assertTravelField / heatStats', () => {
  it('accepts the frozen interface and rejects broken fields with a precise message', () => {
    expect(assertTravelField(syntheticField())).toBeTruthy();
    expect(assertTravelField(syntheticField({ Type: Float64Array }))).toBeTruthy();
    expect(() => assertTravelField(null)).toThrow(TypeError);
    expect(() => assertTravelField({ ...syntheticField(), cell: 0 })).toThrow(/positive/);
    expect(() => assertTravelField({ ...syntheticField(), originX: NaN })).toThrow(/originX/);
    expect(() => assertTravelField({ ...syntheticField(), dist: new Float32Array(5) })).toThrow(/cols\*rows/);
    expect(() => assertTravelField({ ...syntheticField(), dist: undefined })).toThrow(/dist/);
  });

  it('counts walkable / reachable / unreachable cells, the farthest distance and the travel time', () => {
    const s = heatStats(syntheticField());
    expect(s.cells).toBe(100);
    expect(s.walkableCells).toBe(80); // 8 columns walkable
    expect(s.unreachableCells).toBe(16); // rows 8 and 9 of those
    expect(s.reachableCells).toBe(64);
    expect(s.unreachableAreaUnits2).toBe(16 * 1600);
    expect(s.maxDistUnits).toBe(7 * 40 + 7 * 10); // col 9, row 7
    expect(s.maxSeconds).toBeCloseTo(3.5, 5);
    expect(s.speedUnitsPerSec).toBe(100);
    expect(s.from).toEqual({ x: -100, y: -100 });
    const odd = heatStats({ ...syntheticField(), speedUnitsPerSec: 0 });
    expect(odd.speedUnitsPerSec).toBe(100);
    const nan = syntheticField();
    nan.dist[55] = NaN; // row 5, col 5: a walkable cell
    expect(heatStats(nan).walkableCells).toBe(79);
  });
});

describe('the heat layer paints the field', () => {
  const field = syntheticField();
  const stats = heatStats(field);

  it('reachable walkable cells get the ramp colour (0 .. farthest), not walkable cells stay untouched', () => {
    const res = render({ heat: field });
    const clear = [...CLIENT_CLEAR];
    // col 2,row 0 -> distance 0: ramp start; col 9,row 7 -> the farthest: ramp end
    const near0 = cellCentre(field, 2, 0);
    const far = cellCentre(field, 9, 7);
    expect(worldPixel(res, near0.x, near0.y)).toEqual(blend(clear, heatColor(0), ALPHA.heat));
    expect(worldPixel(res, far.x, far.y)).toEqual(blend(clear, heatColor(1), ALPHA.heat));
    const mid = cellCentre(field, 5, 4);
    const t = ((5 - 2) * 40 + 40) / stats.maxDistUnits;
    expect(near(worldPixel(res, mid.x, mid.y), blend(clear, heatColor(t), ALPHA.heat), 3)).toBe(true);
    // not walkable columns and everything outside the field are untouched
    const dead = cellCentre(field, 0, 3);
    expect(worldPixel(res, dead.x, dead.y)).toEqual(clear);
    expect(worldPixel(res, 230, 0)).toEqual(clear);
  });

  it('walkable but unreachable cells are a magenta checker', () => {
    const res = render({ heat: field });
    const c = cellCentre(field, 4, 9);
    let magenta = 0;
    for (let dy = -15; dy <= 15; dy++) for (let dx = -15; dx <= 15; dx++) {
      const [r, g, b] = worldPixel(res, c.x + dx, c.y + dy);
      if (r > 80 && b > 80 && g < 40) magenta++;
    }
    expect(magenta).toBeGreaterThan(100);
  });

  it('reports the numbers in the sidecar (world units AND seconds), a legend ramp, PRV-111, and the text summary', () => {
    const res = render({ heat: field });
    expect(res.sidecar.heat).toMatchObject({ maxDistUnits: 350, maxSeconds: 3.5, speedUnitsPerSec: 100, unreachableCells: 16, cell: 40 });
    const ramp = res.sidecar.legend.find((l) => l.kind === 'ramp');
    expect(ramp.label).toContain('350 u');
    expect(ramp.label).toContain('3.5 s at 100 u/s');
    expect(res.sidecar.legend.some((l) => l.label.includes('NOT reachable'))).toBe(true);
    expect(res.sidecar.warnings.map((w) => w.code)).toContain('PRV-111');
    expect(res.diagnostics.find((d) => d.code === 'PRV-111').level).toBe('info');
    expect(res.text.join('\n')).toContain('Heat: from (-100, -100)');
  });

  it('marks the origin', () => {
    const res = render({ heat: field });
    let white = 0;
    for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++) {
      const [r, g, b] = worldPixel(res, -100 + dx, -100 + dy);
      if (r > 225 && g > 225 && b > 225) white++;
    }
    expect(white).toBeGreaterThan(5);
  });

  it('works on a cropped window and ignores cells outside the picture', () => {
    const res = render({ heat: field, window: { kind: 'bbox', bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 } } });
    const c = cellCentre(field, 6, 5);
    expect(worldPixel(res, c.x, c.y)).not.toEqual([...CLIENT_CLEAR]);
    expect(res.sidecar.heat.maxDistUnits).toBe(350); // the stats cover the whole field
  });

  it('draws the Float64 variant identically', () => {
    const a = render({ heat: syntheticField() });
    const b = render({ heat: syntheticField({ Type: Float64Array }) });
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
  });
});

describe('the heat layer without a usable field', () => {
  it('no field: PRV-103 with the reason, and the picture is otherwise the plain base', () => {
    const res = render({ heat: undefined, heatError: 'lib/validation/field.js is not available yet' });
    const w = res.diagnostics.find((d) => d.code === 'PRV-103');
    expect(w.level).toBe('warn');
    expect(w.message).toContain('not available yet');
    expect(res.sidecar.heat).toBeNull();
    expect(worldPixel(res, 0, 0)).toEqual([...CLIENT_CLEAR]);
  });

  it('a broken field is a warning, not an exception', () => {
    const res = render({ heat: { ...syntheticField(), dist: new Float32Array(3) } });
    expect(res.diagnostics.map((d) => d.code)).toContain('PRV-103');
  });

  it('paintHeat alone: a field entirely outside the window paints nothing', () => {
    const cv = new Canvas(100, 100, [0, 0, 0]);
    const vp = makeViewport({ bbox: { minX: 1000, minY: 1000, maxX: 1100, maxY: 1100 }, size: 100, grid: 'off' });
    paintHeat(cv, vp, syntheticField());
    expect(cv.data.every((v) => v === 0)).toBe(true);
  });
});

describe('the real travel field of the validation track', () => {
  it('is a valid field at the default 25-unit cell, and heatStats reads the same counts as fieldCounts', () => {
    const model = seeded(emptyModel(), (m) => m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn'));
    const field = travelField(model, rectTerritory(400), undefined, { cell: DEFAULT_CELL });
    expect(DEFAULT_CELL).toBe(25);
    expect(() => assertTravelField(field)).not.toThrow();
    expect(field.cell).toBe(25);
    const counts = fieldCounts(field);
    const stats = heatStats(field);
    expect([stats.walkableCells, stats.reachableCells, stats.unreachableCells]).toEqual([counts.walkable, counts.reachable, counts.unreachable]);
    expect(stats.maxDistUnits).toBe(Math.round(counts.maxDist));
  });
});
