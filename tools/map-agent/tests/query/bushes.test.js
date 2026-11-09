// query and bushes: `list` shows the label (subkind) and the facets, `--kind bushes` selects the Bushes polygons (and `--kind forest` still only the forests), `summary` counts the
// thickets in a `bushes` block next to `forests` (count, area of the union, merged pieces), `measure` of a thicket says it blocks nothing, and the small summaries carry the numbers.

import { describe, it, expect, beforeEach } from 'vitest';
import { list, summary, measure, nearest } from '../../lib/query/index.js';
import { querySummary } from '../../lib/query/run.js';
import { clearContextCache } from '../../lib/validation/context.js';
import { buildModel, square, rect, ctxOf, territoryOf } from '../validation/helpers.js';
import { buildOutputsCached } from '../../lib/compile/compileWorking.js';
import { BUSHES_KIND, FOREST_KIND } from '../../lib/bridge/editorBridge.js';

beforeEach(() => clearContextCache());

const strip = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const FLAGS = { passable: true, shootThrough: true };

/** Ground, Spawn, a wall, a forest, and two overlapping thickets plus a lone one and a tiny one. */
function fixture(extra) {
  return buildModel((m) => {
    m.addColorZone(square(0, 0, 2000), '#3a4a30');
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    Object.assign(m.addRect(rect(-800, 600, 200, 200)), { name: 'Barn', kind: 'Wall' });
    Object.assign(m.addPolygon(strip(-1200, -1200, 400, 300)), { name: 'North Wood', kind: FOREST_KIND, color: '#2b4725' });
    Object.assign(m.addPolygon(strip(900, -900, 400, 300)), { name: 'Hedge A', kind: BUSHES_KIND, color: '#4b6b35', ...FLAGS });
    Object.assign(m.addPolygon(strip(1100, -800, 400, 300)), { name: 'Hedge B', kind: BUSHES_KIND, color: '#4b6b35', ...FLAGS }); // overlaps A: one piece
    Object.assign(m.addPolygon(strip(900, 900, 300, 200)), { name: 'East Thicket', kind: BUSHES_KIND, color: '#5a7a40', ...FLAGS });
    Object.assign(m.addPolygon(strip(300, 1500, 10, 10)), { name: 'Tuft', kind: BUSHES_KIND, color: '#4b6b35', ...FLAGS });
    extra?.(m);
  });
}
const ctx = (extra) => ctxOf(fixture(extra));

describe('list', () => {
  it('shows the label as `subkind` and counts both labels in the facet', () => {
    const by = Object.fromEntries(list(ctx(), { kind: 'obstacle' }).items.map((i) => [i.name ?? '', i]));
    expect(by['Hedge A']).toMatchObject({ kind: 'polygon', subkind: 'Bushes', passable: true, shootThrough: true });
    expect(by['North Wood']).toMatchObject({ subkind: 'Forest' });
    expect(list(ctx(), {}).facets.obstacleKinds).toEqual({ Bushes: 4, Forest: 1, Wall: 1 });
  });

  it('--kind bushes selects exactly the obstacle polygons labelled Bushes (not a rect or a grid with that label, not a near-miss, not a forest)', () => {
    const c = ctx((m) => {
      Object.assign(m.addRect(rect(0, -800, 100, 100)), { name: 'Rect Hedge', kind: BUSHES_KIND });
      Object.assign(m.addPolygon(strip(-300, -900, 100, 100)), { name: 'Odd Hedge', kind: 'bushes' });
    });
    const bushes = list(c, { kind: 'bushes' });
    expect(bushes.items.map((i) => i.name).sort()).toEqual(['East Thicket', 'Hedge A', 'Hedge B', 'Tuft']);
    expect(bushes.total).toBe(4);
    expect(list(c, { kind: 'BUSHES', nameLike: 'hedge' }).items.map((i) => i.name).sort()).toEqual(['Hedge A', 'Hedge B']);
    expect(list(c, { kind: 'forest' }).items.map((i) => i.name)).toEqual(['North Wood']);
  });

  it('an unknown kind names bushes among the kinds to use', () => {
    let err;
    try {
      list(ctx(), { kind: 'bush' });
    } catch (e) {
      err = e;
    }
    expect(err?.code).toBe('QRY-001');
    expect(err.hint).toMatch(/forest, bushes/);
  });

  it('nearest --kind bushes finds the nearest thicket', () => {
    expect(nearest(ctx(), { x: 300, y: 1400, kind: 'bushes', count: 1 }).results[0].name).toBe('Tuft');
  });

  it('the small summary of list names the label of the first obstacles', () => {
    const c = ctx();
    const s = querySummary('list', { what: 'list', ...list(c, { kind: 'bushes' }) });
    expect(s.obstacleKinds).toEqual({ Bushes: 4, Forest: 1, Wall: 1 });
    expect(s.first[0]).toMatch(/^polygon "Hedge A" \[Bushes\] /);
  });
});

describe('summary', () => {
  it('counts the thickets next to the forests: the polygons, the area of their union (overlaps once), and the merged pieces the client file lists', () => {
    const c = ctx();
    const r = summary(c);
    const built = buildOutputsCached(c.model, territoryOf().polygons, null);
    // Hedge A and B overlap on 200 x 200: the union is 400*300 + 400*300 - 200*200 = 200,000; East Thicket 60,000; Tuft 100
    expect(r.bushes).toEqual({ count: 4, area: 260100, massifs: 3 });
    expect(r.bushes.massifs).toBe(built.client.bushes.length);
    expect(r.forests).toEqual({ count: 1, area: 120000, massifs: 1 });
    expect(Object.keys(r).indexOf('bushes')).toBe(Object.keys(r).indexOf('forests') + 1);
    expect(r.counts.polygons).toBe(5); // a thicket is a polygon of the map file
  });

  it('counts invisible ones apart, and has neither key for a map without vegetation', () => {
    const r = summary(ctx((m) => (m.obstaclePolygons.find((p) => p.name === 'East Thicket').invisible = true)));
    expect(r.bushes).toMatchObject({ count: 4, invisible: 1, massifs: 2 });
    const none = summary(ctxOf(buildModel((m) => m.addColorZone(square(0, 0, 2000), '#3a4a30'))));
    expect(none).not.toHaveProperty('bushes');
    expect(none).not.toHaveProperty('forests');
    const onlyWood = summary(ctxOf(buildModel((m) => Object.assign(m.addPolygon(strip(0, 500, 200, 200)), { kind: FOREST_KIND }))));
    expect(onlyWood).toHaveProperty('forests');
    expect(onlyWood).not.toHaveProperty('bushes');
  });

  it('the small summary carries both blocks', () => {
    const s = querySummary('summary', { what: 'summary', ...summary(ctx()) });
    expect(s.bushes).toEqual({ count: 4, area: 260100, massifs: 3 });
    expect(s.forests).toEqual({ count: 1, area: 120000, massifs: 1 });
  });
});

describe('measure', () => {
  it('of a thicket gives the area and an estimate of the inscribed width, and says it blocks nothing; there is no drawsTrees', () => {
    const [wide] = measure(ctx(), { name: 'East Thicket' }).objects;
    expect(wide).toMatchObject({ kind: 'polygon', obstacleKind: 'Bushes', area: 60000 });
    expect(wide.bushes).toMatchObject({ blocksWalking: false, blocksShots: false, drawn: true });
    expect(wide.bushes.widthBracket).toEqual([150, 200]);
    expect(wide.bushes.widthEstimate).toBe(175);
    expect(wide).not.toHaveProperty('forest');
    expect(wide.bushes).not.toHaveProperty('drawsTrees');
    const [tuft] = measure(ctx(), { name: 'Tuft' }).objects;
    expect(tuft.bushes).toMatchObject({ drawn: true, blocksWalking: false }); // a tiny thicket is fine: the client draws at least one bush
  });

  it('says how a thicket without the flags differs: it blocks, and an invisible one is not drawn', () => {
    const c = ctx((m) => {
      Object.assign(m.addPolygon(strip(-300, -300, 100, 100)), { name: 'Bare', kind: BUSHES_KIND });
      Object.assign(m.addPolygon(strip(-500, -300, 100, 100)), { name: 'Ghost', kind: BUSHES_KIND, ...FLAGS, invisible: true });
    });
    expect(measure(c, { name: 'Bare' }).objects[0].bushes).toMatchObject({ blocksWalking: true, blocksShots: true, drawn: true });
    expect(measure(c, { name: 'Ghost' }).objects[0].bushes).toMatchObject({ blocksWalking: false, drawn: false });
  });

  it('a forest keeps its own block (forest, with drawsTrees) and a plain obstacle has neither', () => {
    const c = ctx();
    const [wood] = measure(c, { name: 'North Wood' }).objects;
    expect(wood.forest).toMatchObject({ drawsTrees: true, blocksWalking: true });
    expect(wood).not.toHaveProperty('bushes');
    const [barn] = measure(c, { name: 'Barn' }).objects;
    expect(barn).not.toHaveProperty('forest');
    expect(barn).not.toHaveProperty('bushes');
  });

  it('the small summary of measure carries the width and, for a thicket, whether it blocks', () => {
    const s = querySummary('measure', { what: 'measure', ...measure(ctx(), { name: 'East Thicket' }) });
    expect(s.objects[0]).toMatchObject({ widthEstimate: 175, blocksWalking: false, blocksShots: false });
    expect(s.objects[0]).not.toHaveProperty('drawsTrees');
    const w = querySummary('measure', { what: 'measure', ...measure(ctx(), { name: 'North Wood' }) });
    expect(w.objects[0]).toMatchObject({ drawsTrees: true });
    expect(w.objects[0]).not.toHaveProperty('blocksWalking');
  });
});
