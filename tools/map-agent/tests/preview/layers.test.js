import { describe, it, expect } from 'vitest';
import { renderMapView } from '../../lib/preview/renderMapView.js';
import { CLIENT_CLEAR, DEFAULT_OBSTACLE, kindColor } from '../../lib/preview/palette.js';
import { bakeByColor } from '../../lib/compile/bakeByColor.js';
import { Territory } from '../../lib/territory/Territory.js';
import { serializeMap } from '../../lib/doc/serialize.js';
import { emptyModel, seeded, rectTerritory, sq, worldPixel, pixelAt, near } from './helpers.js';

const WINDOW = { kind: 'bbox', bbox: { minX: -250, minY: -250, maxX: 250, maxY: 250 } };
const base = { window: WINDOW, size: 520, gutter: false };
const render = (model, opts = {}, territory = rectTerritory(400)) => renderMapView(model, territory, { ...base, ...opts });
const only = (...names) => `none,${names.join(',')}`;
const codes = (res) => res.sidecar.warnings.map((w) => w.code);
const isMagenta = ([r, g, b]) => r > 120 && b > 120 && g < 90;
const countRegion = (res, wx0, wy0, wx1, wy1, pred) => {
  const a = res.viewport.toPx({ x: wx0, y: wy0 });
  const b = res.viewport.toPx({ x: wx1, y: wy1 });
  let n = 0;
  for (let y = Math.ceil(a.y); y < Math.floor(b.y); y++) for (let x = Math.ceil(a.x); x < Math.floor(b.x); x++) if (pred(pixelAt(res, x, y))) n++;
  return n;
};

describe('ground: painter order and the client clear colour', () => {
  it('draws colorZones in array order, opaque: the later zone wins where they overlap', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-100, -100, 100, 100), '#ff0000');
      m.addColorZone(sq(0, 0, 150, 150), '#0000ff');
    });
    const res = render(model, { layers: only('ground') });
    expect(worldPixel(res, 50, 50)).toEqual([0, 0, 255]);
    expect(worldPixel(res, -50, -50)).toEqual([255, 0, 0]);
    expect(worldPixel(res, 120, 120)).toEqual([0, 0, 255]);
    expect(worldPixel(res, -180, -180)).toEqual([...CLIENT_CLEAR]);

    const reversed = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(0, 0, 150, 150), '#0000ff');
      m.addColorZone(sq(-100, -100, 100, 100), '#ff0000');
    });
    expect(worldPixel(render(reversed, { layers: only('ground') }), 50, 50)).toEqual([255, 0, 0]);
  });

  it('a road is ground too (it paints in order), and its centre line is a separate layer', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-200, -200, 200, 200), '#336633');
      m.addRoad([{ x: -150, y: 0 }, { x: 150, y: 0 }], 40, '#aa8855');
    });
    const noLine = render(model, { layers: only('ground') });
    expect(worldPixel(noLine, 0, 10)).toEqual([0xaa, 0x88, 0x55]);
    expect(worldPixel(noLine, 0, 60)).toEqual([0x33, 0x66, 0x33]);
    expect(noLine.sidecar.inView.roads).toBe(1);
    const withLine = render(model, { layers: only('ground', 'roads') });
    expect(countRegion(withLine, -100, -3, 100, 3, ([r, g, b]) => g > 165 && b > 115)).toBeGreaterThan(20); // the white dashes lighten the road colour
  });

  it('unpainted hatch only inside the territory, and only where no colorZone covers it', () => {
    const model = seeded(emptyModel(), (m) => m.addColorZone(sq(-250, -250, 0, 250), '#2a6a2a'));
    const res = render(model, { layers: only('ground', 'unpainted') });
    // right half of the territory (x 0..200) has no ground
    expect(countRegion(res, 20, -180, 180, 180, isMagenta)).toBeGreaterThan(500);
    // painted left half: none; outside the territory (x > 200, y beyond 200): none
    expect(countRegion(res, -180, -180, -20, 180, isMagenta)).toBe(0);
    expect(countRegion(res, 210, -240, 245, 240, isMagenta)).toBe(0);
    expect(countRegion(res, -240, 210, 240, 245, isMagenta)).toBe(0);
    expect(res.sidecar.unpainted.pctOfVisibleTerritory).toBeGreaterThan(40);
    expect(res.sidecar.unpainted.pctOfVisibleTerritory).toBeLessThan(60);
    expect(res.sidecar.legend.some((l) => l.label.includes('no ground painted'))).toBe(true);
  });

  it('a fully painted territory has no unpainted hatch and no legend row for it', () => {
    const model = seeded(emptyModel(), (m) => m.addColorZone(sq(-300, -300, 300, 300), '#2a6a2a'));
    const res = render(model, { layers: only('ground', 'unpainted') });
    expect(countRegion(res, -190, -190, 190, 190, isMagenta)).toBe(0);
    expect(res.sidecar.legend.some((l) => l.label.includes('no ground painted'))).toBe(false);
  });

  it('a ground polygon the Godot client cannot fill is hatched, flagged PRV-102, and does not count as painted', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone([{ x: -100, y: -100 }, { x: 100, y: 100 }, { x: 100, y: -100 }, { x: -100, y: 100 }], '#c04040'); // bow tie
      m.addColorZone(sq(-250, 120, 250, 250), '#2a6a2a'); // a valid one for contrast
    });
    const res = render(model, { layers: only('ground', 'unpainted') });
    const groundOnly = render(model, { layers: only('ground') });
    expect(codes(res)).toContain('PRV-102');
    const warning = res.diagnostics.find((d) => d.code === 'PRV-102');
    expect(warning.level).toBe('warn');
    expect(warning.where).toMatchObject({ kind: 'colorZone', x: 0, y: 0 });
    expect(res.sidecar.skippedPolygons).toHaveLength(1);
    expect(res.sidecar.skippedPolygons[0].problem).toBe('self-intersection');
    // not a solid fill: both the zone colour and something else occur inside a lobe
    const lobe = { minX: 40, minY: -20, maxX: 90, maxY: 20 };
    const red = countRegion(groundOnly, lobe.minX, lobe.minY, lobe.maxX, lobe.maxY, ([r, g, b]) => r > 150 && g < 100 && b < 100);
    const other = countRegion(groundOnly, lobe.minX, lobe.minY, lobe.maxX, lobe.maxY, ([r, g, b]) => !(r > 150 && g < 100 && b < 100));
    expect(red).toBeGreaterThan(10);
    expect(other).toBeGreaterThan(10);
    // the territory under it shows the unpainted hatch (the game does not paint it)
    expect(countRegion(res, 40, 40, 90, 90, isMagenta)).toBeGreaterThan(5);
  });

  it('valid concave polygons are not flagged; a duplicate vertex is not a problem either', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone([{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: 0, y: 0 }, { x: -100, y: 100 }], '#3366cc');
    });
    const res = render(model, { layers: only('ground') });
    expect(codes(res)).not.toContain('PRV-102');
    expect(worldPixel(res, -60, 0)).toEqual([0x33, 0x66, 0xcc]);
  });

  it('an unparsable colour is drawn grey with one PRV-109 warning', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-100, -100, 100, 100), 'wat');
      m.addColorZone(sq(-50, -50, 50, 50), 'wat');
    });
    const res = render(model, { layers: only('ground') });
    expect(worldPixel(res, 0, 0)).toEqual([128, 128, 128]);
    expect(codes(res).filter((c) => c === 'PRV-109')).toHaveLength(1);
  });
});

describe('obstacles: raw (what blocks) by default, the client look on request, stale baked warning', () => {
  function modelWithStaleBake() {
    const model = seeded(emptyModel(), (m) => m.addRect({ centerX: -100, centerY: 0, width: 60, height: 60, rotationDeg: 0 }));
    model.bakedObstacles = [{ id: 'old', name: '', points: sq(80, -30, 140, 30), holes: [], color: '#5a463a' }];
    return model;
  }
  const brown = [...DEFAULT_OBSTACLE];

  it('default raw: the raw rect is drawn, the stale baked polygon is not, and PRV-101 stays quiet (the stale fact is in the sidecar)', () => {
    const res = render(modelWithStaleBake(), { layers: only('obstacles') });
    expect(worldPixel(res, -100, 0)).toEqual(brown);
    expect(worldPixel(res, 110, 0)).toEqual([...CLIENT_CLEAR]);
    // the saved bake is not drawn here, so its staleness is not a warning of THIS picture (validate's obst.baked_stale reports it)
    expect(codes(res)).not.toContain('PRV-101');
    expect(res.sidecar.obstacles).toMatchObject({ mode: 'raw', drawnFrom: 'fresh-union', stale: true });
  });

  it("'client': the saved baked polygon is drawn as the clients draw it, the raw rect is not", () => {
    const res = render(modelWithStaleBake(), { layers: only('obstacles'), obstacles: 'client' });
    expect(worldPixel(res, 110, 0)).toEqual(brown);
    expect(worldPixel(res, -100, 0)).toEqual([...CLIENT_CLEAR]);
    expect(res.sidecar.obstacles.drawnFrom).toBe('saved-baked');
    expect(codes(res)).toContain('PRV-101');
  });

  it("'both': the client look plus the raw union outlined", () => {
    const res = render(modelWithStaleBake(), { layers: only('obstacles'), obstacles: 'both' });
    expect(worldPixel(res, 110, 0)).toEqual(brown);
    // a red-ish outline pixel on the raw rect's edge
    expect(countRegion(res, -135, -35, -65, 35, ([r, g, b]) => r > 90 && r > g + 40 && r > b + 40)).toBeGreaterThan(10);
  });

  it('with a fresh bake there is no PRV-101, and an empty bake with raw obstacles says "not compiled"', () => {
    const fresh = modelWithStaleBake();
    fresh.bakedObstacles = bakeByColor(fresh);
    expect(codes(render(fresh, { layers: only('obstacles') }))).not.toContain('PRV-101');
    const empty = seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 60, height: 60, rotationDeg: 0 }));
    expect(codes(render(empty, { layers: only('obstacles') }))).not.toContain('PRV-101'); // raw: nothing saved is drawn
    expect(render(empty, { layers: only('obstacles') }).sidecar.obstacles).toMatchObject({ stale: true, staleReason: 'none-saved' });
    // client look with nothing baked falls back to the raw polygons in the default brown, and says it was not compiled
    const client = render(empty, { layers: only('obstacles'), obstacles: 'client' });
    expect(client.diagnostics.find((d) => d.code === 'PRV-101').message).toContain('not compiled');
    expect(client.sidecar.obstacles.drawnFrom).toBe('raw-fallback');
    expect(worldPixel(client, 0, 0)).toEqual(brown);
  });

  it('a map without obstacles and without baked ones draws nothing and does not warn', () => {
    const res = render(seeded(emptyModel(), () => {}), { layers: only('obstacles') });
    expect(codes(res)).toEqual([]);
    expect(res.sidecar.obstacles.rawUnion.polygons).toBe(0);
  });

  it('authored obstacle colours show in the raw look; wall cells of a grid are obstacles too', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addRect({ centerX: -100, centerY: 0, width: 60, height: 60, rotationDeg: 0, color: '#2060ff' });
      const g = m.addGrid({ centerX: 100, centerY: 0, width: 100, height: 100 }, 50);
      g.walls[0] = true; // top-left cell: world x 50..100, y -50..0
    });
    const res = render(model, { layers: only('obstacles') });
    expect(worldPixel(res, -100, 0)).toEqual([0x20, 0x60, 0xff]);
    expect(worldPixel(res, 75, -25)).toEqual(brown);
    expect(worldPixel(res, 125, 25)).toEqual([...CLIENT_CLEAR]);
  });

  it('holes of a baked obstacle stay empty in the client look', () => {
    const model = emptyModel();
    model.bakedObstacles = [{ id: 'ring', name: '', points: sq(-100, -100, 100, 100), holes: [sq(-50, -50, 50, 50)], color: '#5a463a' }];
    const res = render(model, { layers: only('obstacles'), obstacles: 'client' });
    expect(worldPixel(res, 0, 0)).toEqual([...CLIENT_CLEAR]);
    expect(worldPixel(res, 75, 0)).toEqual(brown);
  });

  it('outlines layer: every raw rect/polygon outlined, grid footprints dashed', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 });
      m.addGrid({ centerX: 150, centerY: 150, width: 60, height: 60 }, 30);
    });
    const res = render(model, { layers: only('outlines') });
    expect(countRegion(res, -52, -52, 52, 52, ([r, g, b]) => r > 90 && r > g + 40 && r > b + 40)).toBeGreaterThan(20);
    expect(res.sidecar.legend.some((l) => l.label.includes('each raw obstacle'))).toBe(true);
  });
});

describe('overlays: territory, outside, navmesh, zones, points, highlight', () => {
  it('the territory outline is drawn on the territory edge only', () => {
    const res = render(seeded(emptyModel(), () => {}), { layers: only('territory') });
    expect(countRegion(res, -202, -100, -198, 100, ([r, g, b]) => r > 120 && g > 120 && b > 120)).toBeGreaterThan(20);
    expect(worldPixel(res, 0, 0)).toEqual([...CLIENT_CLEAR]);
  });

  it('outside: darkens everything outside the territory and marks shapes that lie outside (PRV-106)', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(-250, -250, 250, 250), '#c8c864');
      m.addPoint({ x: 230, y: 0 }, 'Stray', 'Camp'); // outside the 400x400 territory
    });
    const res = render(model, { layers: only('ground', 'outside') });
    const inside = worldPixel(res, -100, -100); // (the zone is partly outside too: its X marker sits at its centre)
    const outside = worldPixel(res, 225, -100);
    expect(inside).toEqual([0xc8, 0xc8, 0x64]);
    expect(outside[0]).toBeLessThan(inside[0] * 0.6);
    expect(codes(res)).toContain('PRV-106');
    expect(res.sidecar.outside.outside).toBeGreaterThanOrEqual(1);
    expect(res.sidecar.outside.listed.some((e) => e.name === 'Stray')).toBe(true);
    // a red X sits at the stray point
    expect(countRegion(res, 222, -8, 238, 8, ([r, g, b]) => r > 200 && g < 110 && b < 110)).toBeGreaterThan(3);
  });

  it('no outside shapes: no PRV-106 and no dimming legend when the window is inside the territory', () => {
    const res = render(seeded(emptyModel(), (m) => m.addPoint({ x: 0, y: 0 }, 'In', 'Camp')), { layers: only('outside'), window: { kind: 'bbox', bbox: { minX: -100, minY: -100, maxX: 100, maxY: 100 } } });
    expect(codes(res)).not.toContain('PRV-106');
    expect(res.sidecar.legend.some((l) => l.label.includes('darkened'))).toBe(false);
  });

  it('ground painted past the territory edge is normal and not reported; a gameplay shape that sticks out is', () => {
    const overhang = seeded(emptyModel(), (m) => m.addColorZone(sq(-300, -300, 300, 300), '#336633'));
    const clean = render(overhang, { layers: only('ground', 'outside') });
    expect(codes(clean)).not.toContain('PRV-106');
    expect(clean.sidecar.outside).toMatchObject({ outside: 0, partial: 0, groundOverhang: 1 });
    expect(countRegion(clean, -150, -150, 150, 150, ([r, g, b]) => r > 150 && g < 100 && b < 100)).toBe(0); // no X marker

    const sticking = seeded(emptyModel(), (m) => m.addRect({ centerX: 190, centerY: 0, width: 100, height: 50, rotationDeg: 0 }));
    const res = render(sticking, { layers: only('outside') });
    expect(codes(res)).toContain('PRV-106');
    expect(res.sidecar.outside).toMatchObject({ outside: 0, partial: 1 });
  });

  it('ground paint that lies completely outside (a rim of shade blobs) is not marked or warned about either; PRV-106 is one aggregated diagnostic', () => {
    const rim = seeded(emptyModel(), (m) => {
      for (let i = 0; i < 6; i++) m.addColorZone(sq(300 + i * 10, -50 + i * 20, 340 + i * 10, -20 + i * 20), '#222222'); // wholly outside the 400x400 territory
    });
    const quiet = render(rim, { layers: only('ground', 'outside') });
    expect(codes(quiet)).not.toContain('PRV-106');
    expect(quiet.sidecar.outside).toMatchObject({ outside: 0, partial: 0, groundOutside: 6 });

    const stray = seeded(emptyModel(), (m) => {
      for (let i = 0; i < 6; i++) m.addPoint({ x: 260 + i * 10, y: -50 + i * 20 }, `Stray ${i}`, 'Camp');
    });
    const res = render(stray, { layers: only('outside') });
    const prv = res.diagnostics.filter((d) => d.code === 'PRV-106');
    expect(prv).toHaveLength(1);
    expect(prv[0]).toMatchObject({ count: 6 });
    expect(prv[0].where.name).toBeDefined();
    expect(prv[0].where.x).toBeGreaterThan(200);
    expect(prv[0].examples).toHaveLength(3);
  });

  it('navmesh: walkable ground tinted green, obstacles and the padding band are not; PRV-107 when nothing is walkable', () => {
    const model = seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 }));
    const plain = render(model, { layers: only('ground') });
    const nav = render(model, { layers: only('ground', 'navmesh') });
    const open = worldPixel(nav, 120, 120);
    expect(open[1]).toBeGreaterThan(worldPixel(plain, 120, 120)[1] + 20); // green added
    expect(near(worldPixel(nav, 0, 0), worldPixel(plain, 0, 0), 3)).toBe(true); // the obstacle footprint stays untinted
    expect(near(worldPixel(nav, 197, 0), worldPixel(plain, 197, 0), 3)).toBe(true); // the padding band at the territory edge
    expect(nav.sidecar.navmesh).toMatchObject({ polygons: 1 });
    expect(codes(nav)).not.toContain('PRV-107');

    const tiny = Territory.fromPolygons([sq(-9, -9, 9, 9)]);
    const empty = renderMapView(seeded(emptyModel(), () => {}), tiny, { ...base, layers: only('navmesh') });
    expect(codes(empty)).toContain('PRV-107');
  });

  it('zones: tint + outline in the colour of their kind; the legend names the kind', () => {
    const model = seeded(emptyModel(), (m) => m.addZone(sq(-100, -100, 100, 100), 'Camp A', 'Camp'));
    const res = render(model, { layers: only('zones') });
    const c = kindColor('Camp');
    const rim = [-2, -1, 0, 1, 2].map((dy) => worldPixel(res, 0, -100 + dy * 1.5));
    expect(rim.some((p) => near(p, c, 90))).toBe(true); // an anti-aliased 1.5 px line: about 70% of the kind colour
    expect(worldPixel(res, 0, 0)).not.toEqual([...CLIENT_CLEAR]); // translucent tint
    expect(res.sidecar.legend.map((l) => l.label)).toContain('zone: Camp');
    expect(res.sidecar.inView.zones).toBe(1);
  });

  it('points: Spawn is a white dot, NPC homes cyan; the marker table matches the transform', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
      m.addPoint({ x: 100, y: 100 }, 'Elder Home', 'Home');
    });
    const res = render(model, { layers: only('points'), labels: 'none' });
    expect(worldPixel(res, 0, 0)).toEqual([255, 255, 255]);
    expect(worldPixel(res, 100, 100)).toEqual([0, 230, 255]);
    const spawn = res.sidecar.markers.find((m) => m.name === 'Spawn');
    const expected = res.viewport.toPx({ x: 0, y: 0 });
    expect(Math.abs(spawn.px.x - expected.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(spawn.px.y - expected.y)).toBeLessThanOrEqual(0.5);
    expect(spawn).toMatchObject({ n: 1, type: 'point', kind: 'Spawn', world: { x: 0, y: 0 }, label: 'none' });
    expect(res.sidecar.markers.find((m) => m.name === 'Elder Home').n).toBe(2);
  });

  it('highlight outlines the named shapes in yellow and reports unknown ones (PRV-110)', () => {
    const model = seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 }));
    const rectId = model.obstacleRects[0].id;
    const plain = render(model, { layers: only('obstacles') });
    const lit = render(model, { layers: only('obstacles'), highlight: [rectId, 'nothing'] });
    const yellow = ([r, g, b]) => r > 220 && g > 200 && b < 120;
    expect(countRegion(plain, -60, -60, 60, 60, yellow)).toBe(0);
    expect(countRegion(lit, -60, -60, 60, 60, yellow)).toBeGreaterThan(30);
    expect(lit.sidecar.highlight).toHaveLength(1);
    expect(lit.sidecar.highlight[0]).toMatchObject({ id: rectId, kind: 'rect', inView: true });
    expect(codes(lit)).toContain('PRV-110');
  });

  it('issues: findings with a position become numbered badges, findings without one are ignored', () => {
    const model = seeded(emptyModel(), () => {});
    const diagnostics = [
      { level: 'error', code: 'VAL-001', message: 'something is wrong', where: { kind: 'point', x: 50, y: 50 } },
      { level: 'warn', code: 'VAL-101', message: 'no position', where: { kind: 'map' } },
      { level: 'info', code: 'VAL-102', message: 'elsewhere', where: { kind: 'zone', x: -80, y: 10, id: 'z1', name: 'Zed' } },
    ];
    const res = render(model, { layers: only('issues'), diagnostics });
    expect(res.sidecar.issues).toHaveLength(2);
    expect(res.sidecar.issues[0]).toMatchObject({ n: 1, code: 'VAL-001', level: 'error', drawn: true, world: { x: 50, y: 50 } });
    expect(res.sidecar.issues[1]).toMatchObject({ n: 2, id: 'z1', name: 'Zed' });
    const red = worldPixel(res, 50, 50 - 6);
    expect(red[0]).toBeGreaterThan(200);
    expect(res.text.join('\n')).toContain('Issues (numbered badges)');
  });
});

describe('labels', () => {
  const model = seeded(emptyModel(), (m) => {
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 120, y: 0 }, 'Lonely Home', 'Home');
    m.addZone(sq(-180, -180, -80, -80), 'Camp A', 'Camp');
  });

  it("'none' draws no text, 'numbers' gives the stable marker numbers, 'names' the names", () => {
    expect(render(model, { layers: only('points', 'zones'), labels: 'none' }).sidecar.markers.every((m) => m.label === 'none')).toBe(true);
    const numbers = render(model, { layers: only('points', 'zones'), labels: 'numbers' });
    expect(numbers.sidecar.markers.map((m) => [m.n, m.label])).toEqual([[1, 'number'], [2, 'number'], [3, 'number']]);
    const names = render(model, { layers: only('points', 'zones'), labels: 'names' });
    expect(names.sidecar.markers.every((m) => m.label === 'name')).toBe(true);
    expect(names.sidecar.labels).toMatchObject({ requested: 'names', used: 'names', dropped: 0 });
  });

  it('numbers are points first, then zones, and do not depend on the window', () => {
    const a = render(model, { layers: only('points', 'zones'), labels: 'numbers' });
    const b = render(model, { layers: only('points', 'zones'), labels: 'numbers', window: { kind: 'bbox', bbox: { minX: -50, minY: -50, maxX: 150, maxY: 50 } } });
    expect(b.sidecar.markers.map((m) => m.n)).toEqual([1, 2]);
    expect(a.sidecar.markers.find((m) => m.name === 'Camp A').n).toBe(3);
  });

  it('auto uses numbers on a crowded view and names otherwise', () => {
    expect(render(model, { layers: only('points', 'zones'), labels: 'auto' }).sidecar.labels.used).toBe('names+numbers');
    const crowded = seeded(emptyModel(), (m) => {
      for (let i = 0; i < 40; i++) m.addPoint({ x: -190 + (i % 10) * 40, y: -190 + Math.floor(i / 10) * 40 }, `Point ${i}`, 'Camp');
    });
    const res = render(crowded, { layers: only('points'), labels: 'auto' });
    expect(res.sidecar.labels.used).toBe('numbers');
    expect(res.sidecar.markers).toHaveLength(40);
  });

  it('labels that do not fit are dropped, counted (PRV-104) and listed with their names', () => {
    const packed = seeded(emptyModel(), (m) => {
      for (let i = 0; i < 12; i++) m.addPoint({ x: i, y: 0 }, `A rather long point name ${i}`, 'Camp');
    });
    const res = render(packed, { layers: only('points'), labels: 'names' });
    expect(res.sidecar.droppedLabels.length).toBeGreaterThan(0);
    expect(res.sidecar.labels.dropped).toBe(res.sidecar.droppedLabels.length);
    expect(codes(res)).toContain('PRV-104');
    expect(res.sidecar.markers).toHaveLength(12);
    expect(res.sidecar.markers.filter((m) => m.label === 'dropped')).toHaveLength(res.sidecar.droppedLabels.length);
  });

  it('non-ASCII names are drawn as ? but kept verbatim in the sidecar; the text summary stays ASCII', () => {
    const m = seeded(emptyModel(), (mm) => mm.addPoint({ x: 0, y: 0 }, 'Café Ж', 'Camp'));
    const res = render(m, { layers: only('points'), labels: 'names' });
    expect(res.sidecar.markers[0].name).toBe('Café Ж');
    expect(res.text.join('\n')).toMatch(/^[\x00-\x7f]*$/);
    expect(res.text.join('\n')).toContain('Caf\\u00e9');
  });
});

describe('the picture and the sidecar', () => {
  const model = seeded(emptyModel(), (m) => {
    m.addColorZone(sq(-100, -100, 100, 100), '#336633');
    m.addRect({ centerX: 0, centerY: 0, width: 50, height: 50, rotationDeg: 0 });
    m.addPoint({ x: 150, y: 150 }, 'Spawn', 'Spawn');
    m.addZone(sq(-150, 50, -50, 150), 'Camp A', 'Camp');
  });

  it('lists every layer with its drawn flag, in draw order, and the view/transform/territory blocks', () => {
    const res = render(model, { gutter: true });
    const names = res.sidecar.layers.map((l) => l.name);
    expect(names).toEqual(['ground', 'unpainted', 'obstacles', 'forest', 'look', 'lookdiff', 'barriers', 'outlines', 'outside', 'navmesh', 'heat', 'grid', 'zones', 'roads', 'decor', 'hierarchy', 'territory', 'points', 'issues', 'scale', 'legend']);
    expect(res.sidecar.layers.find((l) => l.name === 'ground').drawn).toBe(true);
    expect(res.sidecar.layers.find((l) => l.name === 'navmesh').drawn).toBe(false);
    expect(res.sidecar.version).toBe(1);
    expect(res.sidecar.image).toMatchObject({ width: res.width, height: res.height });
    expect(res.sidecar.image.rgbSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(res.sidecar.transform.yAxis).toBe('down');
    expect(res.sidecar.territory).toMatchObject({ kind: 'rect', polygons: 1, areaUnits2: 160000 });
    expect(res.sidecar.map).toMatchObject({ mapId: 'prv', name: 'Prv Test' });
    expect(res.sidecar.inView).toMatchObject({ colorZones: 1, rects: 1, zones: 1, points: 1 });
  });

  it('draws a grid with tick numbers in the gutter and a scale bar', () => {
    const res = render(model, { gutter: true, layers: only('grid', 'scale') });
    expect(res.sidecar.grid.stepUnits).toBeGreaterThan(0);
    expect(res.sidecar.scaleBar.units).toBeGreaterThan(0);
    expect(res.viewport.gutter.l).toBeGreaterThan(0);
    // text pixels exist in the left gutter (tick labels)
    let lit = 0;
    for (let y = 0; y < res.height; y++) for (let x = 0; x < res.viewport.gutter.l; x++) if (pixelAt(res, x, y)[0] > 200) lit++;
    expect(lit).toBeGreaterThan(20);
    expect(res.sidecar.layers.find((l) => l.name === 'scale').drawn).toBe(true);
  });

  it('the legend maps ground colours to colorZone names (also drawn on the image) and overlay colours to kinds', () => {
    const res = render(model, {});
    const ground = res.sidecar.legend.filter((l) => l.kind === 'ground');
    expect(ground).toHaveLength(1);
    expect(ground[0]).toMatchObject({ swatch: '#336633', chip: 1 }); // drawn on the image now (no onImage: false), numbered in painter order
    const zone = res.sidecar.legend.find((l) => l.label === 'zone: Camp');
    expect(zone.swatch).toBe(`#${kindColor('Camp').map((v) => v.toString(16).padStart(2, '0')).join('')}`);
  });

  it('the text summary reports the window, scale, counts, warnings and the markers', () => {
    const res = render(model, { gutter: true });
    const text = res.text.join('\n');
    expect(text).toContain('View: prv "Prv Test"');
    expect(text).toContain('1 px =');
    expect(text).toContain('In view: 1 colorZones');
    expect(text).toContain('Markers');
    expect(text).toContain('"Spawn"');
    expect(text).toContain('Axes: +x right, +y DOWN');
  });

  it('overview defaults to 1400 px, detail to 1100 px; size is honoured and capped at 2000', () => {
    const t = rectTerritory(4000, 3000);
    const m = seeded(emptyModel(), () => {});
    const ov = renderMapView(m, t, { view: 'overview' });
    expect(Math.max(ov.width, ov.height)).toBeLessThanOrEqual(1400);
    expect(Math.max(ov.width, ov.height)).toBeGreaterThan(1300);
    const dt = renderMapView(m, t, { view: 'detail', window: { kind: 'crop', x: 0, y: 0, w: 500, h: 500 } });
    expect(Math.max(dt.width, dt.height)).toBeLessThanOrEqual(1100);
    expect(Math.max(dt.width, dt.height)).toBeGreaterThan(1000);
    const big = renderMapView(m, t, { size: 4000 });
    expect(Math.max(big.width, big.height)).toBeLessThanOrEqual(2000);
    expect(big.diagnostics.map((d) => d.code)).toContain('PRV-112');
    const mid = renderMapView(m, t, { size: 1700 });
    expect(mid.diagnostics.map((d) => d.code)).toContain('PRV-105');
    expect(renderMapView(m, t, { size: 1500 }).diagnostics.map((d) => d.code)).not.toContain('PRV-105');
  });

  it('a zoomed window (centre + zoom) has the requested scale', () => {
    const res = renderMapView(model, rectTerritory(400), { view: 'detail', window: { kind: 'center', x: 0, y: 0, zoom: 2 }, size: 600 });
    expect(res.sidecar.transform.scale).toBe(2);
    expect(res.sidecar.view.window).toBe('center');
  });

  it('never mutates the model', () => {
    const before = serializeMap(model);
    render(model, { layers: 'all', obstacles: 'both', highlight: ['Spawn'] });
    expect(serializeMap(model)).toBe(before);
  });

  it('accepts a plain { polygons } territory and rejects an unusable one', () => {
    const res = renderMapView(model, { polygons: [sq(-200, -200, 200, 200)] }, base);
    expect(res.sidecar.territory.polygons).toBe(1);
    expect(() => renderMapView(model, { polygons: [] }, base)).toThrow();
  });

  it('the layers option accepts edit lists and rejects unknown names with PRV-002', () => {
    const res = render(model, { layers: 'no-points,navmesh' });
    expect(res.sidecar.layers.find((l) => l.name === 'points').drawn).toBe(false);
    expect(res.sidecar.layers.find((l) => l.name === 'navmesh').drawn).toBe(true);
    expect(() => render(model, { layers: 'bogus' })).toThrow(expect.objectContaining({ code: 'PRV-002' }));
  });
});
