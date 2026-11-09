// The forest layer of the preview also draws bushes (the second row of the vegetation table): the compiled thickets (the union the client file lists as `bushes`) as a LIGHT
// translucent tint, a pale outline and small discs; the legend row, the sidecar block `bushes`, the text line; the barriers layer leaves a proper thicket alone; and the crown
// layout in the bushes style (small discs, at least one on any area). forest.test.js covers the forest side.

import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { BUSHES_LINE, BUSHES_FLOOR_ALPHA, BUSHES_FLOOR_LIGHTEN, FOREST_FLOOR_KEEP } from '../../lib/preview/palette.js';
import { approximateCrowns, FOREST_STYLE, BUSHES_STYLE, CROWN_STYLES } from '../../lib/preview/vegetationCrowns.js';
import { BUSHES_KIND, FOREST_KIND, VEGETATION_KINDS } from '../../lib/bridge/editorBridge.js';
import { buildOutputsCached } from '../../lib/compile/compileWorking.js';
import { parseColor, mixColors } from '../../lib/kernel/color.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel, near } from './helpers.js';

const territory = rectTerritory(1600, 1200);
const render = (model, opts = {}) => renderMapView(model, territory, { size: 800, gutter: false, ...opts });
const GROUND = '#6f8a45';
const BUSH = '#4b6b35';
const FLAGS = { passable: true, shootThrough: true };
/** The tint the layer paints over the ground: the bush colour lightened, at BUSHES_FLOOR_ALPHA. */
const TINT = (() => {
  const floor = mixColors(parseColor(BUSH), [255, 255, 255], BUSHES_FLOOR_LIGHTEN);
  const ground = parseColor(GROUND);
  return ground.map((g, i) => Math.round(g * (1 - BUSHES_FLOOR_ALPHA) + floor[i] * BUSHES_FLOOR_ALPHA));
})();

/** A map with the ground colour, a wall (rect) at the right and a thicket polygon at the left, 400 x 300 around (-400, 0). */
function mapWithBushes(fields = {}) {
  return seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-800, -600, 800, 600), GROUND);
    m.addRect({ centerX: 500, centerY: 0, width: 200, height: 200, rotationDeg: 0, color: '#7b7468', kind: 'Wall' });
    Object.assign(m.addPolygon(sq(-600, -150, -200, 150)), { kind: BUSHES_KIND, color: BUSH, name: 'Meadow Thicket', ...FLAGS, ...fields });
  });
}

describe('what it draws', () => {
  it('a thicket is drawn by the forest layer and NOT by the obstacles layer', () => {
    const obstaclesOnly = render(mapWithBushes(), { layers: 'none,ground,obstacles', labels: 'none' });
    expect(near(worldPixel(obstaclesOnly, 500, 0), parseColor('#7b7468'), 3)).toBe(true);
    expect(near(worldPixel(obstaclesOnly, -400, 0), parseColor(GROUND), 2)).toBe(true);
    expect(obstaclesOnly.sidecar.obstacles.rawUnion.polygons).toBe(1); // the wall alone
    expect(obstaclesOnly.sidecar.bushes).toBeUndefined();
    const layerOnly = render(mapWithBushes(), { layers: 'none,ground,forest', labels: 'none' });
    expect(near(worldPixel(layerOnly, 500, 0), parseColor(GROUND), 2)).toBe(true);
    expect(layerOnly.sidecar.bushes).toBeDefined();
    expect(layerOnly.sidecar.forest).toBeUndefined();
  });

  it('the tint is light and translucent: bare tint between the discs is the ground mixed with the lightened bush colour, the ground does not vanish, and nothing leaks out', () => {
    const res = render(mapWithBushes(), { layers: 'none,ground,forest', labels: 'none' });
    const samples = [];
    for (let x = -590; x <= -210; x += 3) for (let y = -140; y <= 140; y += 3) samples.push(worldPixel(res, x, y));
    expect(samples.some((p) => near(p, TINT, 8))).toBe(true); // bare tint exists (the discs are small)
    expect(near(TINT, parseColor(GROUND), 1)).toBe(false); // and it is not the plain ground
    const sum = (p) => p[0] + p[1] + p[2];
    const forestFloor = mixColors(parseColor('#2b4725'), [0, 0, 0], 1 - FOREST_FLOOR_KEEP);
    expect(sum(TINT)).toBeGreaterThan(sum(forestFloor) + 100); // lighter than the dark forest floor
    expect(near(worldPixel(res, -650, 0), parseColor(GROUND), 2)).toBe(true);
    expect(near(worldPixel(res, -150, 0), parseColor(GROUND), 2)).toBe(true);
  });

  it('draws an outline in the bushes outline colour along the border', () => {
    const res = render(mapWithBushes(), { layers: 'none,ground,forest', labels: 'none' });
    // (a 1 px line on a pixel boundary covers half of two pixels: it blends with what is under it, so the test is "much closer to the line colour than the plain tint is")
    const dist = (p) => Math.hypot(p[0] - BUSHES_LINE[0], p[1] - BUSHES_LINE[1], p[2] - BUSHES_LINE[2]);
    const border = [-2, -1, 0, 1, 2].map((dx) => dist(worldPixel(res, -600 + dx, 40)));
    expect(Math.min(...border)).toBeLessThan(dist(TINT) - 40);
    expect(Math.min(...border)).toBeLessThan(110);
  });

  it('paints many small discs: more of them than a forest of the same size paints crowns', () => {
    const bushes = render(mapWithBushes(), { layers: 'none,ground,forest', labels: 'none' }).sidecar.bushes;
    const forest = render(seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      Object.assign(m.addPolygon(sq(-600, -150, -200, 150)), { kind: FOREST_KIND, color: '#2b4725' });
    }), { layers: 'none,ground,forest', labels: 'none' }).sidecar.forest;
    expect(bushes.crownsDrawn).toBeGreaterThan(forest.crownsDrawn * 3);
  });

  it('draws exactly the pieces of the client file (built.client.bushes): two overlapping thickets are ONE piece, a hole is filled', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      Object.assign(m.addPolygon(sq(-600, -300, -100, 100)), { kind: BUSHES_KIND, color: BUSH, ...FLAGS });
      Object.assign(m.addPolygon(sq(-300, -100, 200, 300)), { kind: BUSHES_KIND, color: BUSH, ...FLAGS });
      Object.assign(m.addPolygon([{ x: 300, y: -300 }, { x: 700, y: -300 }, { x: 700, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 100 }, { x: 500, y: 100 }, { x: 500, y: -100 }, { x: 300, y: -100 }]), { kind: BUSHES_KIND, color: BUSH, ...FLAGS });
    });
    const built = buildOutputsCached(model, territory.polygons, null);
    const res = render(model, { layers: 'none,ground,forest', labels: 'none' });
    expect(res.sidecar.bushes.pieces).toBe(built.client.bushes.length);
    expect(res.sidecar.bushes.polygons).toBe(3);
    expect(res.sidecar.bushes.pieces).toBe(2);
    expect(res.sidecar.bushes.items.map((i) => i.bbox.minX).sort((a, b) => a - b)).toEqual(built.client.bushes.map((f) => Math.min(...f.points.map((p) => p.x))).sort((a, b) => a - b));
  });

  it('an invisible thicket is not drawn (the client does not draw it either); a rect labelled Bushes is no thicket', () => {
    const hidden = render(mapWithBushes({ invisible: true }), { layers: 'none,ground,forest', labels: 'none' });
    expect(hidden.sidecar.bushes).toBeUndefined();
    expect(near(worldPixel(hidden, -400, 0), parseColor(GROUND), 2)).toBe(true);
    const rectModel = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      m.addRect({ centerX: -400, centerY: 0, width: 300, height: 200, rotationDeg: 0, kind: BUSHES_KIND, color: BUSH });
    });
    expect(render(rectModel, { layers: 'none,ground,forest', labels: 'none' }).sidecar.bushes).toBeUndefined();
  });

  it('a map without bushes has no bushes key, no bushes legend row, and the pixels are the same with the layer on or off', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      m.addRect({ centerX: 0, centerY: 0, width: 200, height: 100, rotationDeg: 0, color: '#7b7468' });
    });
    const on = render(model);
    expect(on.sidecar.bushes).toBeUndefined();
    expect(on.sidecar.legend.some((r) => /bushes/.test(r.label) && !/own layer/.test(r.label))).toBe(false);
    expect(on.sidecar.image.rgbSha256).toBe(render(model, { layers: 'no-forest' }).sidecar.image.rgbSha256);
    expect(on.text.some((l) => l.startsWith('Bushes:'))).toBe(false);
  });

  it('a forest-only map is drawn exactly as before the bushes existed (no bushes block, the forest note alone)', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      Object.assign(m.addPolygon(sq(-600, -150, -200, 150)), { kind: FOREST_KIND, color: '#2b4725' });
    });
    const res = render(model, { labels: 'none' });
    expect(res.sidecar.bushes).toBeUndefined();
    expect(res.sidecar.forest.pieces).toBe(1);
    expect(res.sidecar.layers.find((l) => l.name === 'forest').note).toBe(`1 of 1 forest piece(s) in view (from 1 polygon(s)), ${res.sidecar.forest.crownsDrawn} approximate crown(s)`);
  });

  it('is deterministic, and a forest and a thicket in one picture each get their block, legend row and note', () => {
    const both = () => seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      Object.assign(m.addPolygon(sq(-600, -150, -200, 150)), { kind: FOREST_KIND, color: '#2b4725' });
      Object.assign(m.addPolygon(sq(100, -150, 500, 150)), { kind: BUSHES_KIND, color: BUSH, ...FLAGS });
    });
    const a = render(both(), { labels: 'none' });
    expect(render(both(), { labels: 'none' }).sidecar.image.rgbSha256).toBe(a.sidecar.image.rgbSha256);
    expect(a.sidecar.forest.pieces).toBe(1);
    expect(a.sidecar.bushes.pieces).toBe(1);
    const labels = a.sidecar.legend.map((r) => r.label);
    expect(labels).toContain('forest: blocks walking and shots (crowns are approximate)');
    expect(labels).toContain('bushes: walk and shoot through (discs are approximate)');
    const note = a.sidecar.layers.find((l) => l.name === 'forest').note;
    expect(note).toMatch(/1 of 1 forest piece\(s\) in view/);
    expect(note).toMatch(/1 of 1 bushes piece\(s\) in view/);
  });
});

describe('legend, sidecar and text', () => {
  const res = () => render(mapWithBushes(), { labels: 'none' });

  it('has a legend row that says the discs are approximate and the thicket is walkable; every label fits', () => {
    const labels = res().sidecar.legend.map((r) => r.label);
    expect(labels).toContain('bushes: walk and shoot through (discs are approximate)');
    for (const l of labels) expect(l.length, l).toBeLessThanOrEqual(64);
  });

  it('lists the thicket in the sidecar: pieces, polygons, area, discs drawn and one item per piece with its bbox', () => {
    const b = res().sidecar.bushes;
    expect(b).toMatchObject({ pieces: 1, polygons: 1, areaUnits2: 120000, approximation: true });
    expect(b.crownsDrawn).toBeGreaterThan(50);
    expect(b.items).toEqual([{ n: 1, color: BUSH, areaUnits2: 120000, vertices: 4, bbox: { minX: -600, minY: -150, maxX: -200, maxY: 150 }, inView: true }]);
    expect(res().sidecar.layers.find((l) => l.name === 'forest').note).toMatch(/1 of 1 bushes piece\(s\) in view/);
  });

  it('the text summary has a Bushes line with the numbers, the approximation warning and "block nothing"', () => {
    const line = res().text.find((l) => l.startsWith('Bushes:'));
    expect(line).toBeDefined();
    expect(line).toMatch(/1 thicket\(s\) from 1 Bushes polygon\(s\), 120,000 u2, 1 in view/);
    expect(line).toMatch(/APPROXIMATION/);
    expect(line).toMatch(/block nothing/);
    expect(res().text.some((l) => l.startsWith('Forest:'))).toBe(false);
  });

  it('counts the thicket polygon among the polygons in view', () => {
    expect(res().sidecar.inView.polygons).toBe(1);
  });
});

describe('the barriers layer', () => {
  it('leaves a proper thicket alone (it is drawn by the forest layer; its flags are by design)', () => {
    const res = render(mapWithBushes(), { labels: 'none' });
    expect(res.sidecar.barriers).toEqual({ invisible: 0, shootThrough: 0 });
    expect(res.sidecar.legend.some((r) => /cyan/.test(r.label))).toBe(false);
  });

  it('outlines a thicket whose flags are not the by-design ones (here: walk-through only), and an invisible one', () => {
    const half = render(mapWithBushes({ shootThrough: undefined }), { labels: 'none' });
    expect(half.sidecar.barriers.passable).toBe(1);
    const hidden = render(mapWithBushes({ invisible: true }), { labels: 'none' });
    expect(hidden.sidecar.barriers.invisible).toBe(1);
  });
});

describe('the crown styles', () => {
  it('there is one style per row of the vegetation table, and the bushes are smaller and denser than the forest', () => {
    expect(Object.keys(CROWN_STYLES)).toEqual(Object.keys(VEGETATION_KINDS));
    expect(CROWN_STYLES[FOREST_KIND]).toBe(FOREST_STYLE);
    expect(CROWN_STYLES[BUSHES_KIND]).toBe(BUSHES_STYLE);
    expect(BUSHES_STYLE.innerRadius[1]).toBeLessThan(FOREST_STYLE.innerRadius[0]);
    expect(BUSHES_STYLE.latticeStep).toBeLessThan(FOREST_STYLE.latticeStep);
    expect(BUSHES_STYLE.atLeastOne).toBe(true);
    expect(FOREST_STYLE.atLeastOne).toBe(false);
  });

  const ring = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: 0, y: 400 }];

  it('puts small discs along the border and on the lattice, within the radius ranges of the style', () => {
    const c = approximateCrowns(ring, null, BUSHES_STYLE);
    expect(c.edge.length).toBeGreaterThan(60);
    expect(c.inner.length).toBeGreaterThan(150);
    for (const e of c.edge) {
      expect(Math.min(e.x, 600 - e.x, e.y, 400 - e.y)).toBeGreaterThanOrEqual(BUSHES_STYLE.edgeInset - 1.5);
      expect(e.r).toBeGreaterThanOrEqual(BUSHES_STYLE.edgeRadius[0]);
      expect(e.r).toBeLessThanOrEqual(BUSHES_STYLE.edgeRadius[1]);
    }
    for (const i of c.inner) {
      expect(Math.min(i.x, 600 - i.x, i.y, 400 - i.y)).toBeGreaterThanOrEqual(BUSHES_STYLE.innerInset - 1.5);
      expect(i.r).toBeGreaterThanOrEqual(BUSHES_STYLE.innerRadius[0]);
      expect(i.r).toBeLessThanOrEqual(BUSHES_STYLE.innerRadius[1]);
    }
    expect(c.truncated).toBe(false);
  });

  it('any area gets at least one disc: a tiny square and a hair-thin strip (a forest style gets none there)', () => {
    const tiny = [{ x: 100, y: 100 }, { x: 108, y: 100 }, { x: 108, y: 108 }, { x: 100, y: 108 }];
    const one = approximateCrowns(tiny, null, BUSHES_STYLE);
    expect(one.edge.length + one.inner.length).toBe(1);
    const d = [...one.edge, ...one.inner][0];
    expect(d.x).toBeGreaterThanOrEqual(100);
    expect(d.x).toBeLessThanOrEqual(108);
    const strip = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 4 }, { x: 0, y: 4 }];
    const s = approximateCrowns(strip, null, BUSHES_STYLE);
    expect(s.edge.length + s.inner.length).toBeGreaterThanOrEqual(1);
    expect(approximateCrowns(tiny)).toEqual({ edge: [], inner: [], truncated: false });
  });

  it('the single disc is only returned when it touches the view window', () => {
    const tiny = [{ x: 100, y: 100 }, { x: 108, y: 100 }, { x: 108, y: 108 }, { x: 100, y: 108 }];
    const inView = approximateCrowns(tiny, { minX: 0, minY: 0, maxX: 200, maxY: 200 }, BUSHES_STYLE);
    expect(inView.edge.length + inView.inner.length).toBe(1);
    const away = approximateCrowns(tiny, { minX: 500, minY: 500, maxX: 600, maxY: 600 }, BUSHES_STYLE);
    expect(away).toEqual({ edge: [], inner: [], truncated: false });
  });

  it('is deterministic and world-anchored, like the forest style', () => {
    expect(approximateCrowns(ring, null, BUSHES_STYLE)).toEqual(approximateCrowns(ring, null, BUSHES_STYLE));
    const other = [{ x: -300, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: -300, y: 400 }];
    const key = (c) => `${c.x},${c.y},${c.r}`;
    const inside = (c) => c.x > 60 && c.x < 540 && c.y > 60 && c.y < 340;
    expect(approximateCrowns(ring, null, BUSHES_STYLE).inner.filter(inside).map(key).sort()).toEqual(approximateCrowns(other, null, BUSHES_STYLE).inner.filter(inside).map(key).sort());
  });
});
