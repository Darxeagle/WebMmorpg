// The forest layer of the preview: the compiled forests (the union the client file lists as `forests`) as a dark floor tint, an outline and approximate crown discs; the
// obstacles layer no longer draws a forest as a wall; the legend row, the sidecar and the text summary; the crown layout itself (deterministic, world-anchored).

import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { LAYER_NAMES, LAYER_ORDER, PRESETS, resolveLayers, LAYER_HELP } from '../../lib/preview/presets.js';
import { FOREST_LINE, FOREST_FLOOR_KEEP } from '../../lib/preview/palette.js';
import { approximateCrowns, hash01, EDGE_INSET, EDGE_STEP, LATTICE_STEP, INNER_INSET, EDGE_RADIUS, INNER_RADIUS } from '../../lib/preview/vegetationCrowns.js';
import { FOREST_KIND } from '../../lib/bridge/editorBridge.js';
import { buildOutputsCached } from '../../lib/compile/compileWorking.js';
import { parseColor, mixColors } from '../../lib/kernel/color.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel, near } from './helpers.js';

const territory = rectTerritory(1600, 1200);
const render = (model, opts = {}) => renderMapView(model, territory, { size: 800, gutter: false, ...opts });
const GROUND = '#6f8a45';
const FOREST = '#2b4725';
/** The floor tint the layer paints: the forest colour at FOREST_FLOOR_KEEP. */
const FLOOR = mixColors(parseColor(FOREST), [0, 0, 0], 1 - FOREST_FLOOR_KEEP);

/** A map with the ground colour, a wall (rect) at the right and a forest polygon at the left, 400 x 300 around (-400, 0). */
function mapWithForest(fields = {}) {
  return seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-800, -600, 800, 600), GROUND);
    m.addRect({ centerX: 500, centerY: 0, width: 200, height: 200, rotationDeg: 0, color: '#7b7468', kind: 'Wall' });
    Object.assign(m.addPolygon(sq(-600, -150, -200, 150)), { kind: FOREST_KIND, color: FOREST, name: 'North Wood', ...fields });
  });
}

describe('the forest layer is a layer of the base look', () => {
  it('is in the layer list right after obstacles, on by default in every view, and can be switched off', () => {
    expect(LAYER_NAMES).toContain('forest');
    expect(LAYER_ORDER.indexOf('forest')).toBe(LAYER_ORDER.indexOf('obstacles') + 1);
    for (const view of ['overview', 'detail', 'sheet']) expect(PRESETS[view], view).toContain('forest');
    expect(resolveLayers('overview', 'no-forest').has('forest')).toBe(false);
    expect(resolveLayers('overview', 'none,forest')).toEqual(new Set(['forest']));
    expect(LAYER_HELP.forest).toMatch(/APPROXIMATION/);
    expect(LAYER_HELP.obstacles).toMatch(/not drawn here/);
  });
});

describe('what it draws', () => {
  it('a forest is drawn by the forest layer and NOT by the obstacles layer: the same picture of the obstacles layer alone shows the wall and no forest', () => {
    const obstaclesOnly = render(mapWithForest(), { layers: 'none,ground,obstacles', labels: 'none' });
    expect(near(worldPixel(obstaclesOnly, 500, 0), parseColor('#7b7468'), 3)).toBe(true); // the wall is there, in its own colour
    expect(near(worldPixel(obstaclesOnly, -400, 0), parseColor(GROUND), 2)).toBe(true); // the forest is not drawn as a wall: only the ground shows
    expect(obstaclesOnly.sidecar.obstacles.rawUnion.polygons).toBe(1); // the one wall
    expect(obstaclesOnly.sidecar.forest).toBeUndefined();
    const forestOnly = render(mapWithForest(), { layers: 'none,ground,forest', labels: 'none' });
    expect(near(worldPixel(forestOnly, 500, 0), parseColor(GROUND), 2)).toBe(true); // the wall is not drawn by the forest layer
    let painted = 0;
    let total = 0;
    for (let x = -590; x <= -210; x += 5) {
      for (let y = -140; y <= 140; y += 5) {
        total++;
        if (!near(worldPixel(forestOnly, x, y), parseColor(GROUND), 2)) painted++;
      }
    }
    expect(painted / total).toBeGreaterThan(0.98); // the whole polygon is covered by the floor and the crowns
  });

  it('paints a dark floor of the forest colour, an outline in the forest outline colour, and crown discs that are lighter than the floor', () => {
    const res = render(mapWithForest(), { layers: 'none,ground,forest', labels: 'none' });
    // the border runs at x = -600: the outline is within a pixel of it
    const outline = [-2, -1, 0, 1, 2].map((dx) => worldPixel(res, -600 + dx, 40)).some((p) => Math.hypot(p[0] - FOREST_LINE[0], p[1] - FOREST_LINE[1], p[2] - FOREST_LINE[2]) < 70);
    expect(outline).toBe(true);
    // somewhere inside there is bare floor and somewhere a crown (lighter than the floor)
    const samples = [];
    for (let x = -580; x <= -220; x += 6) for (let y = -130; y <= 130; y += 6) samples.push(worldPixel(res, x, y));
    const sum = (p) => p[0] + p[1] + p[2];
    const floorSum = sum(FLOOR);
    expect(samples.some((p) => near(p, FLOOR, 8))).toBe(true);
    expect(samples.some((p) => sum(p) > floorSum + 60)).toBe(true);
    // nothing of the forest leaks outside the polygon
    expect(near(worldPixel(res, -650, 0), parseColor(GROUND), 2)).toBe(true);
    expect(near(worldPixel(res, -150, 0), parseColor(GROUND), 2)).toBe(true);
  });

  it('the forest layer draws exactly the pieces of the client file (built.client.forests): two overlapping polygons are ONE massif, a hole is filled', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      Object.assign(m.addPolygon(sq(-600, -300, -100, 100)), { kind: FOREST_KIND, color: FOREST });
      Object.assign(m.addPolygon(sq(-300, -100, 200, 300)), { kind: FOREST_KIND, color: FOREST });
      // a ring of forest with a clearing in it (as two C-pieces would leave): the union fills the hole
      Object.assign(m.addPolygon([{ x: 300, y: -300 }, { x: 700, y: -300 }, { x: 700, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 100 }, { x: 500, y: 100 }, { x: 500, y: -100 }, { x: 300, y: -100 }]), { kind: FOREST_KIND, color: FOREST });
    });
    const built = buildOutputsCached(model, territory.polygons, null);
    const res = render(model, { layers: 'none,ground,forest', labels: 'none' });
    expect(res.sidecar.forest.pieces).toBe(built.client.forests.length);
    expect(res.sidecar.forest.polygons).toBe(3);
    expect(res.sidecar.forest.pieces).toBe(2);
    const areas = res.sidecar.forest.items.map((i) => i.areaUnits2).sort((a, b) => a - b);
    expect(areas).toHaveLength(2);
    expect(res.sidecar.forest.items.map((i) => i.bbox.minX).sort((a, b) => a - b)).toEqual(built.client.forests.map((f) => Math.min(...f.points.map((p) => p.x))).sort((a, b) => a - b));
  });

  it('an invisible forest is not drawn by the forest layer (the client does not draw it either); a rect or a grid labelled Forest is no forest', () => {
    const hidden = render(mapWithForest({ invisible: true }), { layers: 'none,ground,forest', labels: 'none' });
    expect(hidden.sidecar.forest).toBeUndefined();
    expect(near(worldPixel(hidden, -400, 0), parseColor(GROUND), 2)).toBe(true);
    const rectModel = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      m.addRect({ centerX: -400, centerY: 0, width: 300, height: 200, rotationDeg: 0, kind: FOREST_KIND, color: FOREST });
    });
    const withRect = render(rectModel, { layers: 'none,ground,forest', labels: 'none' });
    expect(withRect.sidecar.forest).toBeUndefined();
  });

  it('a map without a forest has no forest key in the sidecar, no legend row, and the pixels of the forest layer being on or off are the same', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-800, -600, 800, 600), GROUND);
      m.addRect({ centerX: 0, centerY: 0, width: 200, height: 100, rotationDeg: 0, color: '#7b7468' });
    });
    const on = render(model);
    const off = render(model, { layers: 'no-forest' });
    expect(on.sidecar.forest).toBeUndefined();
    expect(on.sidecar.layers.find((l) => l.name === 'forest').drawn).toBe(true);
    expect(on.sidecar.legend.some((r) => /forest/.test(r.label) && !/own layer/.test(r.label))).toBe(false);
    expect(on.sidecar.image.rgbSha256).toBe(off.sidecar.image.rgbSha256);
  });

  it('is deterministic: the same map gives the same pixels', () => {
    const a = render(mapWithForest());
    const b = render(mapWithForest());
    expect(a.sidecar.image.rgbSha256).toBe(b.sidecar.image.rgbSha256);
  });

  it('cropping a window shows the same crowns as the whole picture does there (the lattice is anchored to the world, not to the window)', () => {
    const whole = render(mapWithForest(), { layers: 'none,ground,forest', labels: 'none', size: 1600 });
    const crop = renderMapView(mapWithForest(), territory, { layers: 'none,ground,forest', labels: 'none', size: 1600, gutter: false, window: { kind: 'crop', x: -600, y: -150, w: 400, h: 300 } });
    // both are 1 px per world unit when the whole picture is 1600 wide; compare a few pixels inside the forest (whole picture: x + 800, y + 600; crop: x + 600, y + 150)
    let same = 0;
    let total = 0;
    for (let x = -560; x <= -240; x += 7) for (let y = -110; y <= 110; y += 7) {
      const a = worldPixel(whole, x, y);
      const b = worldPixel(crop, x, y);
      total++;
      if (near(a, b, 3)) same++;
    }
    expect(same / total).toBeGreaterThan(0.95);
  });
});

describe('legend, sidecar and text', () => {
  // (the default sets show the look layer in place of the raw obstacles layer; these rows are about the raw obstacles layer)
  const res = () => render(mapWithForest(), { labels: 'none', layers: 'obstacles,no-look' });

  it('has a legend row that says the crowns are approximate, and the obstacles row says forests and bushes have their own layer', () => {
    const labels = res().sidecar.legend.map((r) => r.label);
    expect(labels.some((l) => /^forest: blocks walking and shots \(crowns are approximate\)$/.test(l))).toBe(true);
    expect(labels.some((l) => /^obstacles \(raw union, as drawn; forests and bushes: own layer\)$/.test(l))).toBe(true);
    for (const l of labels) expect(l.length, l).toBeLessThanOrEqual(64);
  });

  it('lists the forest in the sidecar: pieces, polygons, area, crowns drawn and one item per piece with its bbox', () => {
    const f = res().sidecar.forest;
    expect(f).toMatchObject({ pieces: 1, polygons: 1, areaUnits2: 120000, approximation: true });
    expect(f.crownsDrawn).toBeGreaterThan(10);
    expect(f.items).toEqual([{ n: 1, color: FOREST, areaUnits2: 120000, vertices: 4, bbox: { minX: -600, minY: -150, maxX: -200, maxY: 150 }, inView: true }]);
    expect(res().sidecar.layers.find((l) => l.name === 'forest').note).toMatch(/1 of 1 forest piece\(s\) in view/);
  });

  it('the text summary has a Forest line with the numbers and the approximation warning', () => {
    const line = res().text.find((l) => l.startsWith('Forest:'));
    expect(line).toBeDefined();
    expect(line).toMatch(/1 massif\(s\) from 1 Forest polygon\(s\), 120,000 u2, 1 in view/);
    expect(line).toMatch(/APPROXIMATION/);
    expect(line).toMatch(/blocks walking and shots/);
    expect(res().text.find((l) => l.startsWith('Layers:'))).toMatch(/obstacles\(raw\), forest,/);
  });

  it('counts the forest polygon among the polygons in view (it is a polygon in the map file) and the invisible one is outlined by the barriers layer', () => {
    expect(res().sidecar.inView.polygons).toBe(1);
    const hidden = render(mapWithForest({ invisible: true }), { labels: 'none' });
    expect(hidden.sidecar.barriers.invisible).toBe(1);
  });
});

describe('approximateCrowns: the stand-in layout', () => {
  const ring = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: 0, y: 400 }];

  it('puts an edge row EDGE_INSET inside the border every EDGE_STEP, and a lattice of LATTICE_STEP inside, none closer than INNER_INSET to the border', () => {
    const c = approximateCrowns(ring);
    expect(c.edge.length).toBeGreaterThan(30);
    for (const e of c.edge) {
      const d = Math.min(e.x, 600 - e.x, e.y, 400 - e.y);
      expect(d).toBeGreaterThanOrEqual(EDGE_INSET - 1.5);
      expect(e.r).toBeGreaterThanOrEqual(EDGE_RADIUS[0]);
      expect(e.r).toBeLessThanOrEqual(EDGE_RADIUS[1]);
    }
    expect(c.edge.length).toBeGreaterThan((2 * (600 + 400)) / EDGE_STEP - 12);
    expect(c.edge.length).toBeLessThan((2 * (600 + 400)) / EDGE_STEP + 12);
    for (const i of c.inner) {
      expect(Math.min(i.x, 600 - i.x, i.y, 400 - i.y)).toBeGreaterThanOrEqual(INNER_INSET - 1.5);
      expect(i.r).toBeGreaterThanOrEqual(INNER_RADIUS[0]);
      expect(i.r).toBeLessThanOrEqual(INNER_RADIUS[1]);
    }
    expect(c.inner.length).toBeGreaterThan(20);
    expect(c.inner.length).toBeLessThan((600 * 400) / (LATTICE_STEP * 60));
    expect(c.truncated).toBe(false);
  });

  it('a polygon thinner than twice EDGE_INSET gets no crowns at all', () => {
    const strip = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 2 * EDGE_INSET - 2 }, { x: 0, y: 2 * EDGE_INSET - 2 }];
    expect(approximateCrowns(strip)).toEqual({ edge: [], inner: [], truncated: false });
    expect(approximateCrowns([{ x: 0, y: 0 }, { x: 5, y: 5 }])).toEqual({ edge: [], inner: [], truncated: false });
  });

  it('is deterministic, and the lattice is anchored to the world: two forests that overlap carry the identical crowns where both have them', () => {
    expect(approximateCrowns(ring)).toEqual(approximateCrowns(ring));
    const other = [{ x: 250, y: -100 }, { x: 900, y: -100 }, { x: 900, y: 500 }, { x: 250, y: 500 }]; // overlaps the first on x 250 .. 600, y 0 .. 400
    const inside = (c) => c.x >= 250 + INNER_INSET + 40 && c.x <= 600 - INNER_INSET - 40 && c.y >= INNER_INSET + 40 && c.y <= 400 - INNER_INSET - 40;
    const key = (c) => `${c.x},${c.y},${c.r},${c.tone}`;
    const a = approximateCrowns(ring).inner.filter(inside).map(key).sort();
    const b = approximateCrowns(other).inner.filter(inside).map(key).sort();
    expect(a.length).toBeGreaterThan(0);
    expect(b).toEqual(a);
  });

  it('a view window keeps only the crowns that touch it, and the ones it keeps are the same as without a window', () => {
    const all = approximateCrowns(ring);
    const view = { minX: 100, minY: 100, maxX: 300, maxY: 300 };
    const part = approximateCrowns(ring, view);
    expect(part.edge.length + part.inner.length).toBeGreaterThan(0);
    expect(part.edge.length + part.inner.length).toBeLessThan(all.edge.length + all.inner.length);
    const key = (c) => `${c.x},${c.y},${c.r}`;
    const allKeys = new Set([...all.edge, ...all.inner].map(key));
    for (const c of [...part.edge, ...part.inner]) {
      expect(allKeys.has(key(c))).toBe(true);
      expect(c.x + c.r >= view.minX && c.x - c.r <= view.maxX && c.y + c.r >= view.minY && c.y - c.r <= view.maxY).toBe(true);
    }
  });

  it('hash01 is a number in [0, 1) that does not depend on the order it is asked in', () => {
    for (let i = -50; i < 50; i++) {
      const h = hash01(i, 7 - i, 3);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
      expect(hash01(i, 7 - i, 3)).toBe(h);
    }
    expect(hash01(1, 2, 3)).not.toBe(hash01(2, 1, 3));
  });
});
