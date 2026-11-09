// placement/avoid.js: the avoid grammar (static check), the item resolution against the world an op sees, and the two-stage clearance
// test (cheap field filter + exact verdict on real polygons).

import { describe, it, expect } from 'vitest';
import { buildAvoidSet, checkAvoidItem, AvoidSet, AVOID_CLASSES, DEFAULT_MARGINS, ROUND_SLACK } from '../../../lib/ops/placement/avoid.js';
import { makeGrid } from '../../../lib/geom/raster.js';
import { regionGap } from '../../../lib/geom/segment.js';
import { OpContext } from '../../../lib/ops/context.js';
import { AliasTable } from '../../../lib/ops/refs.js';
import { nameSets } from '../../../lib/ops/guards.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { regularPolygon } from '../../../lib/geom/poly.js';
import { createRng } from '../../../lib/kernel/rng.js';
import { engine, makeCtx, richModel, thrown } from '../helpers.js';

const sq = (cx, cy, w, h = w) => [
  { x: cx - w / 2, y: cy - h / 2 },
  { x: cx + w / 2, y: cy - h / 2 },
  { x: cx + w / 2, y: cy + h / 2 },
  { x: cx - w / 2, y: cy + h / 2 },
];

const errorsOf = (value) => {
  const errors = [];
  checkAvoidItem(value, 'avoid[0]', errors);
  return errors;
};

describe('the avoid grammar (static check)', () => {
  it('accepts the class words, @refs, and the object forms', () => {
    for (const ok of ['roads', 'zones', 'points', 'spawn', 'obstacles', '@hamlet', '@Camp A.centroid', { class: 'roads', margin: 110 }, { ref: '@hamlet-walls', margin: 160 }, { select: { kind: 'road' }, margin: 110 }, { shape: { type: 'rect', cx: 0, cy: 0, w: 10, h: 10 } }]) {
      expect(errorsOf(ok), JSON.stringify(ok)).toEqual([]);
    }
    expect(AVOID_CLASSES).toEqual(['roads', 'zones', 'points', 'spawn', 'obstacles']);
  });

  it('refuses a bare word that is not a class, several forms in one item, an unknown key and a bad margin, naming the path', () => {
    expect(errorsOf('rivers')[0].message).toMatch(/class word/);
    expect(errorsOf({ ref: '@a', select: { kind: 'road' } })[0].message).toMatch(/exactly one/);
    expect(errorsOf({ margin: 10 })[0].message).toMatch(/exactly one/);
    expect(errorsOf({ ref: '@a', radius: 3 })[0]).toMatchObject({ path: 'avoid[0].radius' });
    expect(errorsOf({ ref: '@a', margin: -1 })[0]).toMatchObject({ path: 'avoid[0].margin' });
    expect(errorsOf({ ref: '@a', margin: 5000 })[0]).toMatchObject({ path: 'avoid[0].margin' });
    expect(errorsOf({ class: 'rivers' })[0]).toMatchObject({ path: 'avoid[0].class' });
    expect(errorsOf({ select: { kind: 'nope' } })[0].path).toMatch(/^avoid\[0\]\.select/);
    expect(errorsOf({ shape: { type: 'nope' } })[0].path).toMatch(/^avoid\[0\]\.shape/);
    expect(errorsOf(7)[0].message).toMatch(/got 7/);
    expect(errorsOf(null)).toHaveLength(1);
  });
});

describe('buildAvoidSet: the items an avoid list resolves to', () => {
  const model = richModel();
  const labels = (set) => set.items.map((it) => it.label);

  it('class words get their default margins and cover the right shapes; obstacles take the caller margin', () => {
    const set = buildAvoidSet(makeCtx(model), { avoid: ['roads', 'zones', 'points', 'obstacles'], obstacleMargin: 75 });
    expect(labels(set)).toEqual(['roads', 'zones', 'points', 'obstacles']);
    const by = Object.fromEntries(set.items.map((it) => [it.label, it]));
    expect(by.roads.margin).toBe(DEFAULT_MARGINS.roads);
    expect(by.zones.margin).toBe(DEFAULT_MARGINS.zones);
    expect(by.points.margin).toBe(DEFAULT_MARGINS.points);
    expect(by.obstacles.margin).toBe(75);
    expect(by.roads.shapes).toBe(1);
    expect(by.zones.shapes).toBe(2);
    expect(by.points.shapes).toBe(5); // North Gate, 2 towers, Spawn, Home
    expect(by.obstacles.shapes).toBe(4); // wall A, wall B, rocks, hut grid (a grid counts once; its wall cells are the regions)
    expect(by.obstacles.regions.length).toBe(4 - 1 + 7);
  });

  it('"spawn" is the Spawn point only (margin 250), the "points" class is every point', () => {
    const set = buildAvoidSet(makeCtx(model), { avoid: ['spawn', { class: 'spawn', margin: 400 }] });
    expect(set.items.map((it) => [it.kind, it.margin, it.shapes])).toEqual([['spawn', DEFAULT_MARGINS.spawn, 1], ['spawn', 400, 1]]);
    expect(DEFAULT_MARGINS.spawn).toBe(250);
    expect(set.test(0, 1200 - 200, 0)?.label).toBe('spawn'); // the rich map's Spawn is at (0, 1200): 200 away breaks the default margin 250
    expect(set.test(0, 1200 - 330, 0)?.label).toBe('spawn#2'); // 330 keeps 250 but not 400
    expect(set.test(0, 1200 - 700, 0)).toBeNull();
  });

  it('refs, selectors, shapes and the object class form', () => {
    const set = buildAvoidSet(makeCtx(model), {
      avoid: ['@rocks', { ref: '@wall-a', margin: 100 }, { select: { kind: 'zone', name: 'Camp A' }, margin: 40 }, { shape: { type: 'rect', cx: 0, cy: 0, w: 10, h: 10 }, margin: 5 }, { class: 'roads', margin: 110 }],
      defaultMargin: 30,
    });
    expect(set.items.map((it) => [it.kind, it.margin, it.shapes])).toEqual([
      ['ref', 30, 1],
      ['ref', 100, 1],
      ['select', 40, 1],
      ['shape', 5, 1],
      ['roads', 110, 1],
    ]);
    expect(labels(set)[0]).toBe('@rocks');
  });

  it('two items with the same label are told apart', () => {
    const set = buildAvoidSet(makeCtx(model), { avoid: ['@rocks', { ref: '@rocks', margin: 200 }] });
    expect(labels(set)).toEqual(['@rocks', '@rocks#2']);
  });

  it('autoObstacles adds the obstacles item once (a listed "obstacles" wins), edgeMargin adds the territory edge last', () => {
    const auto = buildAvoidSet(makeCtx(model), { avoid: ['roads'], autoObstacles: 75, edgeMargin: 90 });
    expect(labels(auto)).toEqual(['obstacles', 'roads', 'edge']);
    expect(auto.items.at(-1)).toMatchObject({ kind: 'edge', margin: 90, inside: true });
    const listed = buildAvoidSet(makeCtx(model), { avoid: [{ class: 'obstacles', margin: 120 }], autoObstacles: 75 });
    expect(labels(listed)).toEqual(['obstacles']);
    expect(listed.items[0].margin).toBe(120);
  });

  it('an unknown reference is OPS-002; a selector that matches nothing is a warning, not an error', () => {
    const err = thrown(() => buildAvoidSet(makeCtx(model), { avoid: ['@nope'] }));
    expect(err.code).toBe('OPS-002');
    const ctx = makeCtx(model);
    const set = buildAvoidSet(ctx, { avoid: [{ select: { kind: 'zone', name: 'Nobody' } }] });
    expect(set.items[0].shapes).toBe(0);
    expect(set.test(0, 0, 10)).toBeNull();
    expect(ctx.diagnostics.map((d) => d.code)).toEqual(['OPS-107']);
  });

  it('without a territory and without bounds it asks for one (OPS-017); with bounds it works', () => {
    const noTerritory = makeCtx(model, { territory: null });
    expect(thrown(() => buildAvoidSet(noTerritory, { avoid: ['roads'] })).code).toBe('OPS-017');
    const set = buildAvoidSet(noTerritory, { avoid: ['roads'], bounds: { minX: -500, minY: -500, maxX: 1500, maxY: 1500 }, edgeMargin: 90 });
    expect(labels(set)).toEqual(['roads']); // no territory: there is no edge to keep clear of
  });

  it('sees only what is above the op: the previous incarnation of a feature a later op re-creates is hidden', () => {
    const wall = model.groups.find((g) => g.genTag === 'wall-a');
    const rocks = model.groups.find((g) => g.genTag === 'rocks');
    const make = (hidden, hiddenTags) =>
      new OpContext({ model, territory: Territory.fromSpec('rect:4000x4000'), policy: 'warn', refs: new AliasTable(), index: 0, opName: 'test.op', as: undefined, seedKey: 't', baseNames: nameSets(model), confirm: false, hidden: new Set(hidden), hiddenTags: new Set(hiddenTags) });
    const visible = buildAvoidSet(make([], []), { avoid: ['obstacles'] });
    const hiding = buildAvoidSet(make([...wall.memberIds, ...rocks.memberIds], ['wall-a', 'rocks']), { avoid: ['obstacles'] });
    expect(visible.items[0].shapes - hiding.items[0].shapes).toBe(2);
    expect(thrown(() => buildAvoidSet(make(wall.memberIds, ['wall-a']), { avoid: ['@wall-a'] })).code).toBe('OPS-002');
  });
});

describe('AvoidSet.test and .exact on a small world', () => {
  // a 2000 x 2000 world: a road along y = 0 (width 40), a 3 unit rail at y = 600, a point at (-600, -600), a camp zone around (600, -600)
  const world = engine([
    { op: 'road.add', as: 'road', path: [[-900, 0], [900, 0]], width: 40, color: '#b59b6a' },
    { op: 'rect.add', as: 'rail', cx: 0, cy: 600, w: 500, h: 3, rot: 0, color: '#7b7468' },
    { op: 'point.add', as: 'pt', name: 'Marker', kind: 'Gate', at: [-600, -600] },
    { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'regular', cx: 600, cy: -600, r: 150, sides: 8 } },
  ]).model;
  const ctx = () => makeCtx(world, { territory: Territory.fromSpec('rect:2000x2000') });

  it('rejects a disc inside the margin of a road, accepts one outside it, and says which item it was', () => {
    const set = buildAvoidSet(ctx(), { avoid: ['roads'] });
    // road edge at y = 20, margin 60: the field is good to about a cell either way, so it accepts from about margin + 1.3 cells
    expect(set.test(0, 20 + 60 + 30, 0)?.label ?? null).toBeNull();
    expect(set.test(0, 20 + 50, 0)?.label).toBe('roads');
    expect(set.test(0, 100, 25)?.label).toBe('roads'); // a bigger disc needs more room: 80 from the road to the centre, 55 to the edge of the disc
    expect(set.test(0, 200, 25)?.label ?? null).toBeNull();
  });

  it('the exact verdict is on the real polygons: gap must reach margin + the rounding slack', () => {
    const set = buildAvoidSet(ctx(), { avoid: ['roads'] });
    const at = (y) => sq(0, y, 20); // 20 x 20 square, its top side is y - 10
    expect(set.exact(at(20 + 60 + 10 + 2))).toBeNull(); // gap 62 - 60 ... below: see next line for the exact boundary
    expect(set.exact(at(20 + 60 + 10 - 1))).toMatchObject({ item: { label: 'roads' } }); // gap 59
    expect(set.exact(at(20 + 60 + 10 + ROUND_SLACK + 0.01))).toBeNull();
    expect(set.exact(at(20 + 60 + 10 + ROUND_SLACK - 0.2))).not.toBeNull(); // inside the slack
    expect(set.exact(at(20 + 60 + 10 + 0.1), { slack: 0 })).toBeNull(); // whole-number rings: no slack
    const hit = set.exact(sq(0, 10, 20)); // on the road: the value is only promised to be below the margin (early exit)
    expect(hit?.item.label).toBe('roads');
    expect(hit?.gap).toBeLessThan(60);
    expect(set.exact([sq(500, 500, 20), sq(0, 5, 20)])?.item.label).toBe('roads'); // a list of rings: any ring may violate
  });

  it('thin obstacles count: a 3 unit rail is avoided at the full margin on the field AND the exact test', () => {
    const set = buildAvoidSet(ctx(), { avoid: [{ select: { kind: 'rect' }, margin: 75 }] });
    expect(set.test(0, 600 - 75 + 10, 0)?.kind).toBe('select'); // 65 above the rail: too close
    expect(set.test(0, 600 - 75 - 30, 0)?.label ?? null).toBeNull();
    expect(set.exact(sq(0, 600 - 1.5 - 75 - 10 - 1, 20))).toBeNull(); // 76 above the rail's top... bottom side at y = 600 - 1.5 - 76 + 10
    expect(set.exact(sq(0, 600 - 1.5 - 75 - 10 + 3, 20))).not.toBeNull();
  });

  it('the territory edge is an inside-item: the ring must lie inside and keep the margin from the edge', () => {
    const set = buildAvoidSet(ctx(), { edgeMargin: 90 });
    expect(set.items.map((it) => it.label)).toEqual(['edge']);
    expect(set.test(0, 0, 0)).toBeNull();
    expect(set.test(1000 - 90 - 5, 0, 0)?.label).toBe('edge');
    expect(set.test(1000 - 90 - 30, 0, 0)).toBeNull();
    expect(set.test(1500, 0, 0)?.label).toBe('edge'); // beyond the grid counts as outside
    expect(set.exact(sq(0, 0, 100))).toBeNull();
    expect(set.exact(sq(1000 - 90 - 50 - ROUND_SLACK - 0.1, 0, 100))).toBeNull(); // right side at x = 1000 - 90 - ROUND_SLACK - 0.1... inside the allowed band
    expect(set.exact(sq(1000 - 90 - 50 + 2, 0, 100))).toMatchObject({ item: { label: 'edge' } });
    expect(set.exact(sq(1100, 0, 20))).toMatchObject({ item: { label: 'edge' }, gap: 0 }); // outside the territory
  });

  it('addItem rasterises a new item at once (a camp placed a moment ago); clearanceAt reports the room', () => {
    const set = buildAvoidSet(ctx(), { avoid: ['roads'] });
    expect(set.test(-600, 400, 0)).toBeNull();
    const added = set.addItem({ label: 'camp-1', kind: 'zone', margin: 300, regions: [{ points: regularPolygon({ cx: -600, cy: 400, r: 100, sides: 8 }), holes: [] }] });
    expect(added.shapes).toBe(1);
    expect(set.test(-600, 600, 0)?.label).toBe('camp-1');
    expect(set.test(-600, 400 + 100 + 300 + 20, 0)).toBeNull();
    const room = set.clearanceAt(-600, 400 + 100 + 300 + 50);
    expect(room.item?.label).toBe('camp-1');
    expect(room.clearance).toBeGreaterThan(30);
    expect(room.clearance).toBeLessThan(60);
    expect(new AvoidSet(makeGrid({ minX: 0, minY: 0, maxX: 100, maxY: 100 })).clearanceAt(0, 0)).toEqual({ clearance: Infinity, item: null });
    expect(set.describe()).toEqual([
      { label: 'roads', kind: 'roads', margin: 60, shapes: 1 },
      { label: 'camp-1', kind: 'zone', margin: 300, shapes: 1 },
    ]);
  });

  it('PROPERTY: what the cheap test accepts is never more than ~0.3 cell inside the margin on the real polygons; the exact test equals brute force', () => {
    const c = ctx();
    const set = buildAvoidSet(c, { avoid: ['roads', 'points', 'zones', { select: { kind: 'rect' }, margin: 75 }], cell: 10 });
    const items = set.items.map((it) => ({ it, regions: it.regions }));
    const rng = createRng('avoid-property');
    let accepted = 0;
    let worst = Infinity;
    for (let i = 0; i < 1500; i++) {
      const x = rng.range(-950, 950);
      const y = rng.range(-950, 950);
      const R = rng.range(0, 40);
      const ring = regularPolygon({ cx: x, cy: y, r: R + 0.5, sides: 12 });
      const brute = items.map(({ it, regions }) => ({ it, gap: Math.min(...regions.map((ex) => regionGap(ring, ex))) }));
      const verdict = set.exact(ring, { slack: 0 });
      const bad = brute.find((b) => b.gap < b.it.margin);
      expect(Boolean(verdict), `exact vs brute at ${x.toFixed(1)},${y.toFixed(1)} R=${R.toFixed(1)}`).toBe(Boolean(bad));
      if (set.test(x, y, R + 0.5) === null) {
        accepted++;
        for (const b of brute) worst = Math.min(worst, b.gap - b.it.margin);
      }
    }
    expect(accepted).toBeGreaterThan(300);
    // the field filter is conservative up to its own resolution: a candidate it accepts is at worst a third of a cell too close
    expect(worst).toBeGreaterThan(-0.35 * set.grid.cell);
  });
});
