// query and forests: `list` shows the label of an obstacle (subkind) and the facets of the labels, `--kind forest` selects the Forest polygons, `summary` counts the forests
// (count, area of the union, merged massifs), `measure` of a forest gives its area and an estimate of its width, and the small summaries carry the numbers.

import { describe, it, expect, beforeEach } from 'vitest';
import { list, summary, measure, nearest } from '../../lib/query/index.js';
import { querySummary } from '../../lib/query/run.js';
import { clearContextCache } from '../../lib/validation/context.js';
import { buildModel, rect, square, ctxOf } from '../validation/helpers.js';
import { buildOutputsCached } from '../../lib/compile/compileWorking.js';
import { territoryOf } from '../validation/helpers.js';
import { FOREST_KIND } from '../../lib/bridge/editorBridge.js';

beforeEach(() => clearContextCache());

const strip = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

/** Ground, Spawn, a wall labelled "Wall", a cliff, an obstacle without a label, and two overlapping forests plus a lone one and a thin one. */
function fixture(extra) {
  return buildModel((m) => {
    m.addColorZone(square(0, 0, 2000), '#3a4a30');
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    Object.assign(m.addRect(rect(-800, 600, 200, 200)), { name: 'Barn', kind: 'Wall' });
    Object.assign(m.addPolygon([{ x: 550, y: -50 }, { x: 650, y: -50 }, { x: 600, y: 60 }]), { name: 'Rock', kind: 'Cliff' });
    m.addPolygon([{ x: -1500, y: -1500 }, { x: -1400, y: -1500 }, { x: -1400, y: -1400 }]).name = 'Plain';
    Object.assign(m.addPolygon(strip(-1200, -1200, 400, 300)), { name: 'West Wood', kind: FOREST_KIND, color: '#2b4725' });
    Object.assign(m.addPolygon(strip(-1000, -1100, 400, 300)), { name: 'West Wood 2', kind: FOREST_KIND, color: '#2b4725' }); // overlaps the first: one massif
    Object.assign(m.addPolygon(strip(900, 900, 300, 200)), { name: 'East Wood', kind: FOREST_KIND, color: '#1f3a1b' });
    Object.assign(m.addPolygon(strip(300, 1500, 500, 20)), { name: 'Hedge', kind: FOREST_KIND, color: '#2b4725' }); // 20 wide: thin
    extra?.(m);
  });
}
const ctx = (extra) => ctxOf(fixture(extra));

describe('list', () => {
  it('shows the label of an obstacle as `subkind` (only when it has one), next to the shape kind', () => {
    const items = list(ctx(), { kind: 'obstacle' }).items;
    const by = Object.fromEntries(items.map((i) => [i.name ?? '', i]));
    expect(by.Barn).toMatchObject({ kind: 'rect', subkind: 'Wall' });
    expect(by.Rock).toMatchObject({ kind: 'polygon', subkind: 'Cliff' });
    expect(by['West Wood']).toMatchObject({ kind: 'polygon', subkind: 'Forest' });
    expect('subkind' in by.Plain).toBe(false);
    // zones and points keep their subkind (it is always present for them)
    const zoned = list(ctx((m) => m.addZone(square(0, 800, 200), 'Camp', 'Camp')), { kind: 'zone' }).items;
    expect(zoned[0].subkind).toBe('Camp');
  });

  it('has a facet of the obstacle kinds, counting the unlabelled ones under "", and none for a map whose obstacles have no label', () => {
    expect(list(ctx(), {}).facets.obstacleKinds).toEqual({ '': 1, Cliff: 1, Forest: 4, Wall: 1 });
    const plain = buildModel((m) => {
      m.addColorZone(square(0, 0, 2000), '#3a4a30');
      m.addRect(rect(0, 0, 100, 100));
    });
    expect(list(ctxOf(plain), {}).facets).not.toHaveProperty('obstacleKinds');
  });

  it('--kind forest selects exactly the obstacle polygons labelled Forest (not a rect or a grid with that label, not a near-miss)', () => {
    const c = ctx((m) => {
      Object.assign(m.addRect(rect(0, -800, 100, 100)), { name: 'Rect Wood', kind: FOREST_KIND });
      Object.assign(m.addPolygon(strip(-300, -900, 100, 100)), { name: 'Odd Wood', kind: 'forest' });
    });
    const forests = list(c, { kind: 'forest' });
    expect(forests.items.map((i) => i.name).sort()).toEqual(['East Wood', 'Hedge', 'West Wood', 'West Wood 2']);
    expect(forests.total).toBe(4);
    expect(list(c, { kind: 'FOREST', nameLike: 'west' }).items.map((i) => i.name).sort()).toEqual(['West Wood', 'West Wood 2']);
  });

  it('nearest --kind forest finds the nearest forest', () => {
    const r = nearest(ctx(), { x: 0, y: 1400, kind: 'forest', count: 1 });
    expect(r.results[0].name).toBe('Hedge');
  });

  it('the small summary of list names the label of the first obstacles and the facet', () => {
    const c = ctx();
    const s = querySummary('list', { what: 'list', ...list(c, { kind: 'forest' }) });
    expect(s.obstacleKinds).toEqual({ '': 1, Cliff: 1, Forest: 4, Wall: 1 });
    expect(s.first[0]).toMatch(/^polygon "West Wood" \[Forest\] /);
  });
});

describe('summary', () => {
  it('counts the forests: the polygons, the area of their union (overlaps once), and the merged massifs the client file lists', () => {
    const c = ctx();
    const r = summary(c);
    const built = buildOutputsCached(c.model, territoryOf().polygons, null);
    // West Wood and West Wood 2 overlap on 200 x 200: the union is 400*300 + 400*300 - 200*200 = 200,000; East Wood 60,000; Hedge 10,000
    expect(r.forests).toEqual({ count: 4, area: 270000, massifs: 3 });
    expect(r.forests.massifs).toBe(built.client.forests.length);
    expect(r.counts.polygons).toBe(6); // the Rock, the unlabelled one and the four forests: a forest is a polygon of the map file
  });

  it('counts invisible ones apart, and has no forests key for a map without a forest', () => {
    const r = summary(ctx((m) => (m.obstaclePolygons.find((p) => p.name === 'East Wood').invisible = true)));
    expect(r.forests).toMatchObject({ count: 4, invisible: 1, massifs: 2 });
    const none = summary(ctxOf(buildModel((m) => m.addColorZone(square(0, 0, 2000), '#3a4a30'))));
    expect(none).not.toHaveProperty('forests');
  });

  it('the small summary carries the forest numbers', () => {
    const s = querySummary('summary', { what: 'summary', ...summary(ctx()) });
    expect(s.forests).toEqual({ count: 4, area: 270000, massifs: 3 });
  });
});

describe('measure', () => {
  it('of a forest gives the area and an estimate of the inscribed width, whether trees are drawn, and how it blocks', () => {
    const c = ctx();
    const [wide] = measure(c, { name: 'East Wood' }).objects;
    expect(wide).toMatchObject({ kind: 'polygon', obstacleKind: 'Forest', area: 60000 });
    expect(wide.forest).toMatchObject({ drawsTrees: true, blocksWalking: true, blocksShots: true, drawn: true });
    expect(wide.forest.widthBracket).toEqual([150, 200]); // 200 wide: the largest erosion that leaves something is 75 (so the width is 150..200)
    expect(wide.forest.widthEstimate).toBe(175);
    expect(wide.minWidthBracket).toBeUndefined();
    const [thin] = measure(c, { name: 'Hedge' }).objects;
    expect(thin.area).toBe(10000);
    expect(thin.forest.drawsTrees).toBe(false);
    expect(thin.forest.widthBracket[1]).toBeLessThanOrEqual(36);
    expect(thin.forest.widthEstimate).toBeLessThanOrEqual(36);
  });

  it('says how a flagged forest differs, and gives the label of other obstacles without a forest block', () => {
    const c = ctx((m) => Object.assign(m.obstaclePolygons.find((p) => p.name === 'East Wood'), { passable: true, shootThrough: true }));
    const [f] = measure(c, { name: 'East Wood' }).objects;
    expect(f.forest).toMatchObject({ blocksWalking: false, blocksShots: false });
    const [wall] = measure(c, { name: 'Barn' }).objects;
    expect(wall.obstacleKind).toBe('Wall');
    expect(wall).not.toHaveProperty('forest');
    const [plain] = measure(c, { name: 'Plain' }).objects;
    expect(plain).not.toHaveProperty('obstacleKind');
  });

  it('the small summary of measure names the label and the width estimate', () => {
    const r = measure(ctx(), { name: 'East Wood' });
    const s = querySummary('measure', { what: 'measure', ...r });
    expect(s.objects[0]).toMatchObject({ obstacleKind: 'Forest', widthEstimate: 175, drawsTrees: true });
  });
});
