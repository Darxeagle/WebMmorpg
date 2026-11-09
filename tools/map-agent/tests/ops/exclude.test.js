// H4 (F3 / B6): `exclude` on colorZone.add, polygon.add and paint.patches (a biome cut out of other paint without hand-built boolean specs), and paint.patches no
// longer keeps sliver pieces. The grammar is the one of `avoid`; the margin GROWS the excluded item (default 0).

import { describe, it, expect, vi } from 'vitest';
import { engine, failure, staticCheck } from './helpers.js';
import { totalArea, toRegion, ellipsePolygon } from '../../lib/geom/poly.js';
import { booleanRegions } from '../../lib/geom/clip.js';
import { validateMap } from '../../lib/validation/validate.js';
import { Territory } from '../../lib/territory/Territory.js';
import { subtreeMemberIds } from '../../lib/ops/feature.js';

vi.setConfig({ testTimeout: 60000 });

const RECT = Territory.fromSpec('rect:4000x4000');
const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };
const HAMLET = { op: 'colorZone.add', as: 'hamlet', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 300, n: 64 }, color: '#7a6a4c' };
const ELLIPSE = { type: 'ellipse', cx: 0, cy: 0, rx: 700, ry: 500, n: 96 };
const ring = (cx, cy, r) => [toRegion(ellipsePolygon({ cx, cy, rx: r, ry: r, n: 64 }))];
const zonesOf = (model, tag) => {
  const ids = new Set(subtreeMemberIds(model, tag));
  return model.colorZones.filter((z) => ids.has(z.id));
};
const overlapWith = (zones, region) => totalArea(booleanRegions('intersect', zones.map((z) => toRegion(z.points)), region));
const run = (ops, opts) => {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};

describe('exclude: colorZone.add and polygon.add', () => {
  it('colorZone.add cuts a ref out of its shape: no overlap with the hamlet, the area is the difference, details say how much was cut', () => {
    const out = run([WASH, HAMLET, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: ['@hamlet'] }]);
    const meadow = zonesOf(out.model, 'meadow');
    expect(meadow.length).toBeGreaterThan(0);
    expect(overlapWith(meadow, ring(0, 0, 300))).toBeLessThan(400); // rounding of the 1900 unit outline to whole numbers only
    const full = totalArea([toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 700, ry: 500, n: 96 }))]);
    const mine = totalArea(booleanRegions('union', meadow.map((z) => toRegion(z.points))));
    expect(mine).toBeLessThan(full - 200000);
    expect(out.ops[2].details.exclude.items).toBe(1);
    expect(out.ops[2].details.exclude.removed).toBeGreaterThan(200000);
  });

  it('a margin grows the excluded item before it is subtracted (default 0)', () => {
    const plain = run([WASH, HAMLET, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: ['@hamlet'] }]);
    const grown = run([WASH, HAMLET, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: [{ ref: '@hamlet', margin: 50 }] }]);
    expect(grown.ops[2].details.exclude.removed).toBeGreaterThan(plain.ops[2].details.exclude.removed + 60000);
    expect(overlapWith(zonesOf(grown.model, 'meadow'), ring(0, 0, 349))).toBeLessThan(500);
  });

  it('a negative margin shrinks the item: the shape runs under it (an under-lap); below -200 is a static error', () => {
    const edge = run([WASH, HAMLET, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: ['@hamlet'] }]);
    const under = run([WASH, HAMLET, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: [{ ref: '@hamlet', margin: -8 }] }]);
    expect(under.ops[2].details.exclude.removed).toBeLessThan(edge.ops[2].details.exclude.removed - 10000);
    expect(overlapWith(zonesOf(under.model, 'meadow'), ring(0, 0, 300))).toBeGreaterThan(10000); // 8 units of ring under the hamlet ground
    const bad = staticCheck([{ op: 'colorZone.add', shape: ELLIPSE, color: '#86a257', exclude: [{ ref: '@hamlet', margin: -300 }] }]);
    expect(bad.errors[0]).toMatchObject({ path: 'ops[0].exclude[0].margin' });
    expect(bad.errors[0].message).toMatch(/from -200 to 3000/);
  });

  it('an inline shape, a selector and a class word are all accepted; the grammar is the one of avoid', () => {
    const out = run([
      WASH,
      { op: 'rect.add', as: 'rock', cx: 400, cy: 0, w: 100, h: 100, color: '#555555' },
      { op: 'road.add', as: 'road', path: [[-900, 200], [900, 200]], width: 60, color: '#b59b6a' },
      { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: [{ shape: { type: 'ellipse', cx: -300, cy: 0, rx: 120, ry: 120 } }, { select: { kind: 'rect' } }, 'roads'] },
    ]);
    const meadow = zonesOf(out.model, 'meadow');
    expect(out.ops[3].details.exclude.items).toBe(3);
    expect(overlapWith(meadow, ring(-300, 0, 110))).toBeLessThan(300);
    expect(overlapWith(meadow, [toRegion([{ x: 360, y: -40 }, { x: 440, y: -40 }, { x: 440, y: 40 }, { x: 360, y: 40 }])])).toBeLessThan(40);
    expect(overlapWith(meadow, [toRegion([{ x: -600, y: 180 }, { x: 600, y: 180 }, { x: 600, y: 220 }, { x: -600, y: 220 }])])).toBeLessThan(40);
  });

  it('polygon.add takes exclude too (a cliff with a notch for a camp); the result stays hole-free pieces', () => {
    const out = run([
      { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 150, ry: 150 } },
      { op: 'polygon.add', as: 'cliff', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 700, ry: 500 }, color: '#5b5750', kind: 'Cliff', exclude: [{ ref: '@camp', margin: 40 }] },
    ]);
    const ids = new Set(subtreeMemberIds(out.model, 'cliff'));
    const cliff = out.model.obstaclePolygons.filter((p) => ids.has(p.id));
    expect(cliff.length).toBeGreaterThanOrEqual(2); // the hole was split into pieces
    expect(overlapWith(cliff, ring(0, 0, 185))).toBeLessThan(300);
  });

  it('excluding everything is OPS-008, an unknown ref is OPS-002, a ref defined later says so, and the item grammar is checked statically', () => {
    expect(failure([WASH, HAMLET, { op: 'colorZone.add', as: 'tiny', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 100, ry: 100 }, color: '#86a257', exclude: ['@hamlet'] }]).code).toBe('OPS-008');
    expect(failure([WASH, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: ['@nothing'] }]).code).toBe('OPS-002');
    const later = failure([WASH, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: ['@hamlet'] }, HAMLET]);
    expect(later.code).toBe('OPS-002');
    expect(later.hint).toMatch(/defined later/);
    const bad = staticCheck([{ op: 'colorZone.add', shape: ELLIPSE, color: '#86a257', exclude: [{ margin: 5 }, 'nonsense'] }]);
    expect(bad.errors.map((e) => e.path)).toEqual(expect.arrayContaining(['ops[0].exclude[0]', 'ops[0].exclude[1]']));
  });

  it('replay == fresh: a re-apply of a batch with exclude changes nothing', () => {
    const ops = [WASH, HAMLET, { op: 'colorZone.add', as: 'meadow', shape: ELLIPSE, color: '#86a257', exclude: ['@hamlet'] }];
    const first = run(ops);
    const again = engine(ops, { model: first.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });
});

describe('paint.patches: exclude and no slivers', () => {
  const PATCHES = { op: 'paint.patches', as: 'forest', name: 'Forest {n}', area: ELLIPSE, palette: ['#2f3a22', '#364529', '#2a361e'], accents: { count: 30, size: [30, 60] } };

  it('exclude cuts the hamlet (and a margin around a camp) out of the biome; the accents stay out of it as well', () => {
    const out = run([WASH, HAMLET, { ...PATCHES, exclude: ['@hamlet', { shape: { type: 'ellipse', cx: 450, cy: 0, rx: 80, ry: 80 }, margin: 30 }] }]);
    const forest = zonesOf(out.model, 'forest');
    expect(forest.length).toBeGreaterThan(3);
    expect(overlapWith(forest, ring(0, 0, 300))).toBeLessThan(400);
    expect(overlapWith(forest, ring(450, 0, 108))).toBeLessThan(300);
    expect(out.ops[2].details.exclude.removed).toBeGreaterThan(250000);
    expect(out.ops[2].summary).toMatch(/exclude cut \d+ square units/);
    // without the hamlet in the area the biome is larger
    const plain = run([WASH, HAMLET, PATCHES]);
    expect(totalArea(booleanRegions('union', zonesOf(plain.model, 'forest').map((z) => toRegion(z.points))))).toBeGreaterThan(totalArea(booleanRegions('union', forest.map((z) => toRegion(z.points)))) + 200000);
  });

  it('a biome painted under the hamlet wastes its cells there; with exclude those cells are not made', () => {
    const naive = run([WASH, HAMLET, { ...PATCHES, accents: undefined, order: { below: '@hamlet' } }]);
    const cut = run([WASH, HAMLET, { ...PATCHES, accents: undefined, order: { below: '@hamlet' }, exclude: ['@hamlet'] }]);
    expect(overlapWith(zonesOf(naive.model, 'forest'), ring(0, 0, 300))).toBeGreaterThan(100000); // painted, then covered by the hamlet ground
    expect(overlapWith(zonesOf(cut.model, 'forest'), ring(0, 0, 300))).toBeLessThan(400);
  });

  it('slivers: a hairline ring in the area is dropped (details.dropped.slivers, the summary says so) and minWidth 0 keeps it', () => {
    const thick = ELLIPSE;
    const hair = { type: 'boolean', op: 'difference', a: [{ type: 'ellipse', cx: 0, cy: 0, rx: 760, ry: 560, n: 96 }], b: [{ type: 'ellipse', cx: 0, cy: 0, rx: 754, ry: 554, n: 96 }] };
    const area = { type: 'boolean', op: 'union', a: [thick, hair] };
    const kept = run([WASH, { ...PATCHES, accents: undefined, area, minWidth: 0 }]);
    const dropped = run([WASH, { ...PATCHES, accents: undefined, area }]);
    expect(dropped.ops[1].details.dropped.slivers).toBeGreaterThan(0);
    expect(dropped.ops[1].summary).toMatch(/sliver piece\(s\) dropped/);
    expect(kept.ops[1].details.dropped.slivers).toBe(0);
    const slivers = (m) => validateMap(m, RECT, { mapId: 'demo' }).findings.filter((f) => f.id === 'cz.sliver').length;
    expect(slivers(kept.model)).toBeGreaterThan(0);
    expect(slivers(dropped.model)).toBe(0);
    expect(zonesOf(dropped.model, 'forest').length).toBeLessThan(zonesOf(kept.model, 'forest').length);
  });

  it('a pure geometry check: isSliver says a 6 unit strip is a sliver at width 10 and a 12 unit strip is not', async () => {
    const { isSliver } = await import('../../lib/geom/clip.js');
    const strip = (h) => [toRegion([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: h }, { x: 0, y: h }])];
    expect(isSliver(strip(6), 10)).toBe(true);
    expect(isSliver(strip(12), 10)).toBe(false);
    expect(isSliver(strip(6), 0)).toBe(false);
    expect(isSliver([], 10)).toBe(false);
  });
});
