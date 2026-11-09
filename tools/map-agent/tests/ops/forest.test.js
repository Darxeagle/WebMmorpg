// forest.add: a thin wrapper that makes obstacle polygon(s) with the kind "Forest" through the same emit path as polygon.add. What is checked here: the
// defaults, that every ShapeSpec works, that `exclude` / territory "clip" / `order` / `as` come for free, that no flag params exist, and that move, rotate,
// duplicate, delete and shape.set already work on a forest without code of their own.

import { describe, it, expect } from 'vitest';
import { FOREST_KIND, isForest, signedArea, polygonBounds } from '../../lib/bridge/editorBridge.js';
import { listOps } from '../../lib/ops/library.js';
import { ROLE_WORDS } from '../../lib/ops/roles.js';
import { engine, failure, staticCheck, emptyModel } from './helpers.js';

const ok = (out) => {
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const BLOB = { type: 'blob', cx: 0, cy: 0, rx: 400, ry: 250, roughness: 0.2, seed: 5 };
const forestsOf = (out) => out.model.obstaclePolygons.filter(isForest);
const areaOf = (shape) => Math.abs(signedArea(shape.points));

describe('forest.add: what it makes', () => {
  it('one obstacle polygon with the kind "Forest", the role "forest", the default name and colour, and no flag', () => {
    const out = ok(engine([{ op: 'forest.add', as: 'wood', shape: BLOB }]));
    expect(out.model.obstaclePolygons).toHaveLength(1);
    const [f] = out.model.obstaclePolygons;
    expect(f.kind).toBe(FOREST_KIND);
    expect(f.kind).toBe('Forest');
    expect(f.role).toBe('forest');
    expect(f.name).toBe('Forest 1');
    expect(f.color).toBe('#2b4725');
    expect(isForest(f)).toBe(true);
    expect(['invisible', 'passable', 'shootThrough'].filter((k) => k in f)).toEqual([]);
    expect(f.points.length).toBeGreaterThan(8);
    expect(f.points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
    expect(out.ops[0].summary).toMatch(/made 1 forest polygon\(s\)/);
    expect(out.model.obstacleRects).toHaveLength(0);
    expect(out.model.colorZones).toHaveLength(0);
  });

  it('name and colour are taken as given; {n} numbers the pieces from 1, a plain name is shared by them', () => {
    const named = ok(engine([{ op: 'forest.add', as: 'wood', name: 'North Wood', color: '#1f3a1b', shape: BLOB }]));
    expect(named.model.obstaclePolygons[0]).toMatchObject({ name: 'North Wood', color: '#1f3a1b', kind: 'Forest' });
    const two = { type: 'boolean', op: 'union', a: [{ type: 'ellipse', cx: -900, cy: 0, rx: 200, ry: 150 }], b: [{ type: 'ellipse', cx: 900, cy: 0, rx: 200, ry: 150 }] };
    const numbered = ok(engine([{ op: 'forest.add', as: 'pair', name: 'Grove {n}', shape: two }]));
    expect(forestsOf(numbered).map((f) => f.name).sort()).toEqual(['Grove 1', 'Grove 2']);
    const shared = ok(engine([{ op: 'forest.add', as: 'pair', name: 'Grove', shape: two }]));
    expect(forestsOf(shared).map((f) => f.name)).toEqual(['Grove', 'Grove']);
    const dflt = ok(engine([{ op: 'forest.add', as: 'pair', shape: two }]));
    expect(forestsOf(dflt).map((f) => f.name).sort()).toEqual(['Forest 1', 'Forest 2']);
  });

  it('the kind cannot be overridden by `extra`, the role word is the one of the op, other extras are kept', () => {
    const out = ok(engine([{ op: 'forest.add', as: 'wood', shape: BLOB, extra: { kind: 'Cliff', role: 'wall', biome: 'taiga' } }]));
    const [f] = out.model.obstaclePolygons;
    expect(f).toMatchObject({ kind: 'Forest', role: 'forest', biome: 'taiga' });
  });

  it('accepts every kind of ShapeSpec the shape ops accept: blob, massif, ragged, offset, points, rect, ref, edgeBand', () => {
    const specs = {
      blob: BLOB,
      massif: { type: 'massif', cx: 0, cy: 0, rx: 300, ry: 220, satellites: 3, seed: 2 },
      ragged: { type: 'ragged', of: { type: 'rect', cx: 0, cy: 0, w: 800, h: 500 }, amp: 30, seed: 3 },
      offset: { type: 'offset', of: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 200 }, delta: 60 },
      points: { type: 'points', points: [[-400, -200], [400, -250], [450, 220], [-350, 260]] },
      rect: { type: 'rect', cx: 0, cy: 0, w: 700, h: 400 },
      edgeBand: { type: 'edgeBand', depth: 120, window: { from: 200, to: 340, feather: 12 } },
    };
    for (const [name, shape] of Object.entries(specs)) {
      const out = ok(engine([{ op: 'forest.add', as: 'wood', shape }]));
      expect(forestsOf(out).length, name).toBeGreaterThan(0);
      expect(out.model.obstaclePolygons.every(isForest), name).toBe(true);
    }
    const base = ok(engine([{ op: 'polygon.add', as: 'plot', shape: BLOB, kind: 'Cliff' }]));
    const viaRef = ok(engine([{ op: 'forest.add', as: 'wood', shape: { type: 'ref', ref: '@plot' } }], { model: base.model }));
    expect(forestsOf(viaRef)).toHaveLength(1);
  });

  it('makes exactly the polygons polygon.add makes for the same shape (the shape and the territory machinery is reused, not copied)', () => {
    const shape = { type: 'edgeBand', depth: 110, window: [{ from: 200, to: 340, feather: 12 }, { from: 20, to: 70 }] };
    const viaForest = ok(engine([{ op: 'forest.add', as: 'belt', shape }], { policy: 'clip' }));
    const viaPolygon = ok(engine([{ op: 'polygon.add', as: 'belt', shape }], { policy: 'clip' }));
    expect(viaForest.model.obstaclePolygons.length).toBeGreaterThan(1);
    expect(viaForest.model.obstaclePolygons.map((f) => f.points)).toEqual(viaPolygon.model.obstaclePolygons.map((f) => f.points));
  });

  it('territory "clip" cuts a belt to the territory; without it a forest across the edge is reported', () => {
    const wide = { type: 'ellipse', cx: 1900, cy: 0, rx: 600, ry: 300 }; // the territory is the rect of 4000 x 4000: x up to 2000
    const clipped = ok(engine([{ op: 'forest.add', as: 'wood', shape: wide }], { policy: 'clip' }));
    const [piece] = clipped.model.obstaclePolygons;
    expect(polygonBounds(piece.points).maxX).toBeLessThanOrEqual(2000);
    expect(clipped.diagnostics.map((d) => d.code)).not.toContain('OPS-101');
    const plain = ok(engine([{ op: 'forest.add', as: 'wood', shape: wide }]));
    expect(polygonBounds(plain.model.obstaclePolygons[0].points).maxX).toBeGreaterThan(2000);
    expect(plain.diagnostics.map((d) => d.code)).toContain('OPS-101');
    const away = ok(engine([{ op: 'forest.add', as: 'wood', shape: { type: 'ellipse', cx: 5000, cy: 0, rx: 200, ry: 100 } }], { policy: 'clip' }));
    expect(away.model.obstaclePolygons).toHaveLength(0);
    expect(away.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(['OPS-114', 'OPS-108']));
  });

  it('exclude cuts things out of the forest (a clearing around a point-like shape)', () => {
    const whole = ok(engine([{ op: 'forest.add', as: 'wood', shape: { type: 'rect', cx: 0, cy: 0, w: 800, h: 500 } }]));
    const cut = ok(engine([
      { op: 'rect.add', as: 'hut', cx: 0, cy: 0, w: 120, h: 120, color: '#7b7468' },
      { op: 'forest.add', as: 'wood', shape: { type: 'rect', cx: 0, cy: 0, w: 800, h: 500 }, exclude: [{ ref: '@hut', margin: 40 }] },
    ]));
    const forestArea = forestsOf(cut).reduce((sum, f) => sum + areaOf(f), 0);
    expect(forestArea).toBeLessThan(areaOf(whole.model.obstaclePolygons[0]) - 120 * 120);
    expect(forestsOf(cut).length).toBeGreaterThanOrEqual(2); // a hole is split into hole-free pieces
    expect(cut.ops[1].details.exclude).toBeDefined();
  });

  it('is deterministic, and re-running a batch replaces the forest of the same `as` instead of adding a second one', () => {
    const batch = [{ op: 'forest.add', as: 'wood', shape: BLOB }];
    const a = ok(engine(batch));
    const b = ok(engine(batch));
    expect(b.model.obstaclePolygons).toEqual(a.model.obstaclePolygons);
    const again = ok(engine(batch, { model: a.model }));
    expect(again.model.obstaclePolygons).toHaveLength(1);
    expect(again.model.obstaclePolygons[0].points).toEqual(a.model.obstaclePolygons[0].points);
  });

  it('honours `order`: a forest created at the back is painted first, among the obstacle polygons', () => {
    const out = ok(engine([
      { op: 'forest.add', as: 'first', name: 'First', shape: { ...BLOB, cx: -900, cy: 0 } },
      { op: 'forest.add', as: 'second', name: 'Second', shape: { ...BLOB, cx: 900, cy: 0 }, order: 'back' },
    ]));
    expect(out.model.obstaclePolygons.map((f) => f.name)).toEqual(['Second', 'First']);
  });
});

describe('forest.add: the catalogue entry', () => {
  const entry = () => listOps({ name: 'forest.add' })[0];

  it('is a registered creating op with the role word "forest" and no flag or tree parameters', () => {
    expect(entry()).toBeDefined();
    expect(entry().kind).toBe('create');
    expect(ROLE_WORDS).toContain('forest');
    expect(entry().roles).toEqual(['forest']);
    const names = entry().params.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['shape', 'name', 'color', 'exclude', 'order']));
    for (const gone of ['passable', 'shootThrough', 'invisible', 'kind', 'holes', 'density', 'trees']) expect(names, gone).not.toContain(gone);
  });

  it('refuses a flag or a kind as an unknown parameter (a forest blocks both and is drawn)', () => {
    for (const key of ['passable', 'shootThrough', 'invisible', 'kind']) {
      const out = staticCheck([{ op: 'forest.add', shape: BLOB, [key]: key === 'kind' ? 'Cliff' : true }]);
      expect(out.ok, key).toBe(false);
      expect(JSON.stringify(out.errors), key).toContain(key);
    }
  });

  it('needs a shape, and rejects a colour that is no hex', () => {
    expect(staticCheck([{ op: 'forest.add' }]).ok).toBe(false);
    expect(staticCheck([{ op: 'forest.add', shape: BLOB, color: 'green' }]).ok).toBe(false);
    expect(staticCheck([{ op: 'forest.add', shape: BLOB }]).ok).toBe(true);
  });

  it('a shape that is empty after exclude fails like polygon.add does (OPS-008)', () => {
    const err = failure([
      { op: 'rect.add', as: 'cover', cx: 0, cy: 0, w: 2000, h: 2000, color: '#7b7468' },
      { op: 'forest.add', as: 'wood', shape: { type: 'rect', cx: 0, cy: 0, w: 300, h: 300 }, exclude: ['@cover'] },
    ]);
    expect(err.code).toBe('OPS-008');
  });
});

describe('a forest is an ordinary obstacle polygon for the edit ops (nothing forest-specific is coded)', () => {
  const made = () => ok(engine([{ op: 'forest.add', as: 'wood', name: 'North Wood', shape: BLOB }]));
  const only = (out) => out.model.obstaclePolygons;

  it('shape.move by "@alias", by the role sugar "@wood.forest" and by a selector on the kind label, keeps kind and role', () => {
    const base = made();
    const [before] = only(base);
    const x0 = polygonBounds(before.points).minX;
    for (const target of ['@wood', '@wood.forest', { kind: 'polygon', has: { kind: 'Forest' } }, { name: 'North Wood' }]) {
      const out = ok(engine([{ op: 'shape.move', target, dx: 100, dy: 50 }], { model: base.model }));
      const [f] = only(out);
      expect(polygonBounds(f.points).minX, JSON.stringify(target)).toBe(x0 + 100);
      expect(f).toMatchObject({ kind: 'Forest', role: 'forest', name: 'North Wood' });
    }
  });

  it('shape.rotate and shape.duplicate give forests again; the copy is a forest too', () => {
    const base = made();
    const rotated = ok(engine([{ op: 'shape.rotate', target: '@wood', deg: 30 }], { model: base.model }));
    expect(only(rotated).every(isForest)).toBe(true);
    const copy = ok(engine([{ op: 'shape.duplicate', as: 'wood2', target: '@wood', count: 1, offset: { dx: 1200, dy: 0 } }], { model: base.model }));
    expect(only(copy)).toHaveLength(2);
    expect(only(copy).every(isForest)).toBe(true);
  });

  it('shape.delete removes it', () => {
    const out = ok(engine([{ op: 'shape.delete', target: '@wood' }], { model: made().model }));
    expect(only(out)).toHaveLength(0);
  });

  it('shape.set recolours and renames it; setting the flags works (and is what validate warns about); relabelling it makes it an ordinary obstacle', () => {
    const base = made();
    const set = ok(engine([{ op: 'shape.set', target: '@wood', fields: { color: '#1f3a1b', name: 'Old Wood' } }], { model: base.model }));
    expect(only(set)[0]).toMatchObject({ color: '#1f3a1b', name: 'Old Wood', kind: 'Forest' });
    const flagged = ok(engine([{ op: 'shape.set', target: '@wood', fields: { passable: true, shootThrough: true } }], { model: base.model }));
    expect(only(flagged)[0]).toMatchObject({ kind: 'Forest', passable: true, shootThrough: true });
    expect(isForest(only(flagged)[0])).toBe(true);
    const relabelled = ok(engine([{ op: 'shape.set', target: '@wood', fields: { kind: 'Cliff' } }], { model: base.model }));
    expect(isForest(only(relabelled)[0])).toBe(false);
  });

  it('shape.set turns an existing obstacle polygon into a forest by the label alone', () => {
    const base = ok(engine([{ op: 'polygon.add', as: 'thicket', name: 'Thicket', shape: BLOB, kind: 'Thicket', color: '#33552b' }]));
    const out = ok(engine([{ op: 'shape.set', target: '@thicket', fields: { kind: 'Forest' } }], { model: base.model }));
    expect(only(out)).toHaveLength(1);
    expect(isForest(only(out)[0])).toBe(true);
    expect(emptyModel().obstaclePolygons).toHaveLength(0);
  });
});
