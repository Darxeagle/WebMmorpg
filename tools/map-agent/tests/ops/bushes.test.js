// bushes.add: the second op made by the vegetation factory (lib/ops/defs/vegetation.js): a thin wrapper that makes obstacle polygon(s) with the kind "Bushes" and STORES
// passable: true and shootThrough: true on each, through the same emit path as polygon.add. What is checked here: the defaults and the stored flags, that every ShapeSpec
// works, that `exclude` / territory "clip" / `order` / `as` come for free, that no flag or kind params exist, that forest.add stayed what it was, and that move, rotate,
// duplicate, delete and shape.set already work on a thicket without code of their own.

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { BUSHES_COLOR, FOREST_COLOR } from '../../lib/ops/defs/vegetation.js';
import { BUSHES_KIND, FOREST_KIND, VEGETATION_KINDS, isBushes, isForest, signedArea, polygonBounds, compileMap } from '../../lib/bridge/editorBridge.js';
import { listOps } from '../../lib/ops/library.js';
import { ROLE_WORDS } from '../../lib/ops/roles.js';
import { engine, failure, staticCheck } from './helpers.js';

const ok = (out) => {
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const BLOB = { type: 'blob', cx: 0, cy: 0, rx: 400, ry: 250, roughness: 0.2, seed: 5 };
const thicketsOf = (out) => out.model.obstaclePolygons.filter(isBushes);
const areaOf = (shape) => Math.abs(signedArea(shape.points));
const CELL = [[{ x: -2000, y: -2000 }, { x: 2000, y: -2000 }, { x: 2000, y: 2000 }, { x: -2000, y: 2000 }]];
/** What the compiled SERVER file makes of the model: the shapes that stop shots and sight, and the holes in the walkable area. */
function blocking(model) {
  const layers = Object.fromEntries(compileMap(model, CELL).features.map((f) => [f.properties.layer, f.geometry.coordinates]));
  return { sight: (layers.obstacles ?? []).length, holes: layers.walkable[0].length - 1 };
}

describe('bushes.add: what it makes', () => {
  it('one obstacle polygon with the kind "Bushes", the role "bushes", the default name and colour, and passable + shootThrough stored', () => {
    const out = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: BLOB }]));
    expect(out.model.obstaclePolygons).toHaveLength(1);
    const [b] = out.model.obstaclePolygons;
    expect(b.kind).toBe(BUSHES_KIND);
    expect(b.kind).toBe('Bushes');
    expect(b.role).toBe('bushes');
    expect(b.name).toBe('Bushes 1');
    expect(b.color).toBe('#3a6529');
    expect(b.passable).toBe(true);
    expect(b.shootThrough).toBe(true);
    expect('invisible' in b).toBe(false);
    expect(isBushes(b)).toBe(true);
    expect(isForest(b)).toBe(false);
    expect(b.points.length).toBeGreaterThan(8);
    expect(b.points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
    expect(out.ops[0].summary).toMatch(/made 1 bushes polygon\(s\)/);
    expect(out.ops[0].details.bushes).toBe(1);
    expect(out.model.obstacleRects).toHaveLength(0);
    expect(out.model.colorZones).toHaveLength(0);
  });

  it('the flags the op stores are the ones the table says the kind carries (one source)', () => {
    expect(VEGETATION_KINDS.Bushes.flags).toEqual({ passable: true, shootThrough: true });
    const [b] = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: BLOB }])).model.obstaclePolygons;
    for (const [flag, on] of Object.entries(VEGETATION_KINDS.Bushes.flags)) expect(b[flag] === true).toBe(on);
  });

  it('the one compile rule makes it block nothing: it is in neither the movement nor the sight collection', () => {
    const out = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: BLOB }, { op: 'forest.add', as: 'wood', shape: { ...BLOB, cx: 1200 } }]));
    expect(blocking(out.model)).toEqual({ sight: 1, holes: 1 }); // the forest alone: no hole for the thicket in the walkable area, no sight blocker
    expect(blocking(ok(engine([{ op: 'bushes.add', as: 'thicket', shape: BLOB }])).model)).toEqual({ sight: 0, holes: 0 });
  });

  it('every piece of a shape with holes gets the flags; {n} numbers the pieces from 1, a plain name is shared by them', () => {
    const two = { type: 'boolean', op: 'union', a: [{ type: 'ellipse', cx: -900, cy: 0, rx: 200, ry: 150 }], b: [{ type: 'ellipse', cx: 900, cy: 0, rx: 200, ry: 150 }] };
    const numbered = ok(engine([{ op: 'bushes.add', as: 'pair', name: 'Hedge {n}', shape: two }]));
    expect(thicketsOf(numbered).map((b) => b.name).sort()).toEqual(['Hedge 1', 'Hedge 2']);
    expect(thicketsOf(numbered).every((b) => b.passable === true && b.shootThrough === true)).toBe(true);
    const shared = ok(engine([{ op: 'bushes.add', as: 'pair', name: 'Hedge', shape: two }]));
    expect(thicketsOf(shared).map((b) => b.name)).toEqual(['Hedge', 'Hedge']);
    const dflt = ok(engine([{ op: 'bushes.add', as: 'pair', shape: two }]));
    expect(thicketsOf(dflt).map((b) => b.name).sort()).toEqual(['Bushes 1', 'Bushes 2']);
    const named = ok(engine([{ op: 'bushes.add', as: 'one', name: 'Meadow Thicket', color: '#5a7a40', shape: BLOB }]));
    expect(named.model.obstaclePolygons[0]).toMatchObject({ name: 'Meadow Thicket', color: '#5a7a40', kind: 'Bushes' });
  });

  it('the kind, the role and the flags cannot be overridden by `extra`; other extras are kept', () => {
    const out = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: BLOB, extra: { kind: 'Cliff', role: 'wall', passable: false, shootThrough: false, biome: 'meadow' } }]));
    const [b] = out.model.obstaclePolygons;
    expect(b).toMatchObject({ kind: 'Bushes', role: 'bushes', passable: true, shootThrough: true, biome: 'meadow' });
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
      const out = ok(engine([{ op: 'bushes.add', as: 'thicket', shape }]));
      expect(thicketsOf(out).length, name).toBeGreaterThan(0);
      expect(out.model.obstaclePolygons.every(isBushes), name).toBe(true);
    }
    const base = ok(engine([{ op: 'polygon.add', as: 'plot', shape: BLOB, kind: 'Cliff' }]));
    const viaRef = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: { type: 'ref', ref: '@plot' } }], { model: base.model }));
    expect(thicketsOf(viaRef)).toHaveLength(1);
  });

  it('makes exactly the polygons polygon.add and forest.add make for the same shape (the shape and territory machinery is reused, not copied)', () => {
    const shape = { type: 'edgeBand', depth: 110, window: [{ from: 200, to: 340, feather: 12 }, { from: 20, to: 70 }] };
    const viaBushes = ok(engine([{ op: 'bushes.add', as: 'belt', shape }], { policy: 'clip' }));
    const viaPolygon = ok(engine([{ op: 'polygon.add', as: 'belt', shape }], { policy: 'clip' }));
    const viaForest = ok(engine([{ op: 'forest.add', as: 'belt', shape }], { policy: 'clip' }));
    expect(viaBushes.model.obstaclePolygons.length).toBeGreaterThan(1);
    expect(viaBushes.model.obstaclePolygons.map((b) => b.points)).toEqual(viaPolygon.model.obstaclePolygons.map((b) => b.points));
    expect(viaBushes.model.obstaclePolygons.map((b) => b.points)).toEqual(viaForest.model.obstaclePolygons.map((b) => b.points));
  });

  it('territory "clip" cuts a belt to the territory; without it a thicket across the edge is reported', () => {
    const wide = { type: 'ellipse', cx: 1900, cy: 0, rx: 600, ry: 300 };
    const clipped = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: wide }], { policy: 'clip' }));
    expect(polygonBounds(clipped.model.obstaclePolygons[0].points).maxX).toBeLessThanOrEqual(2000);
    expect(clipped.diagnostics.map((d) => d.code)).not.toContain('OPS-101');
    const plain = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: wide }]));
    expect(polygonBounds(plain.model.obstaclePolygons[0].points).maxX).toBeGreaterThan(2000);
    expect(plain.diagnostics.map((d) => d.code)).toContain('OPS-101');
  });

  it('exclude cuts things out of the thicket', () => {
    const whole = ok(engine([{ op: 'bushes.add', as: 'thicket', shape: { type: 'rect', cx: 0, cy: 0, w: 800, h: 500 } }]));
    const cut = ok(engine([
      { op: 'rect.add', as: 'hut', cx: 0, cy: 0, w: 120, h: 120, color: '#7b7468' },
      { op: 'bushes.add', as: 'thicket', shape: { type: 'rect', cx: 0, cy: 0, w: 800, h: 500 }, exclude: [{ ref: '@hut', margin: 40 }] },
    ]));
    expect(thicketsOf(cut).reduce((sum, b) => sum + areaOf(b), 0)).toBeLessThan(areaOf(whole.model.obstaclePolygons[0]) - 120 * 120);
    expect(thicketsOf(cut).every((b) => b.passable === true && b.shootThrough === true)).toBe(true);
    expect(cut.ops[1].details.exclude).toBeDefined();
  });

  it('is deterministic, and re-running a batch replaces the thicket of the same `as` instead of adding a second one', () => {
    const batch = [{ op: 'bushes.add', as: 'thicket', shape: BLOB }];
    const a = ok(engine(batch));
    const b = ok(engine(batch));
    expect(b.model.obstaclePolygons).toEqual(a.model.obstaclePolygons);
    const again = ok(engine(batch, { model: a.model }));
    expect(again.model.obstaclePolygons).toHaveLength(1);
    expect(again.model.obstaclePolygons[0].points).toEqual(a.model.obstaclePolygons[0].points);
  });

  it('honours `order`: a thicket created at the back is painted first, among the obstacle polygons', () => {
    const out = ok(engine([
      { op: 'bushes.add', as: 'first', name: 'First', shape: { ...BLOB, cx: -900, cy: 0 } },
      { op: 'bushes.add', as: 'second', name: 'Second', shape: { ...BLOB, cx: 900, cy: 0 }, order: 'back' },
    ]));
    expect(out.model.obstaclePolygons.map((b) => b.name)).toEqual(['Second', 'First']);
  });

  it('forest.add next to it is unchanged: no flags, a forest, the role "forest"', () => {
    const out = ok(engine([{ op: 'forest.add', as: 'wood', shape: BLOB }, { op: 'bushes.add', as: 'thicket', shape: { ...BLOB, cx: 1200 } }]));
    const forests = out.model.obstaclePolygons.filter(isForest);
    expect(forests).toHaveLength(1);
    expect(forests[0]).toMatchObject({ kind: FOREST_KIND, role: 'forest', name: 'Forest 1', color: '#2b4725' });
    expect(['invisible', 'passable', 'shootThrough'].filter((k) => k in forests[0])).toEqual([]);
  });
});

describe('bushes.add: the catalogue entry', () => {
  const entry = () => listOps({ name: 'bushes.add' })[0];

  it('is a registered creating op with the role word "bushes" and no flag, kind or plant parameters', () => {
    expect(entry()).toBeDefined();
    expect(entry().kind).toBe('create');
    expect(ROLE_WORDS).toContain('bushes');
    expect(entry().roles).toEqual(['bushes']);
    const names = entry().params.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['shape', 'name', 'color', 'exclude', 'order']));
    for (const gone of ['passable', 'shootThrough', 'invisible', 'kind', 'holes', 'density', 'count', 'bushes']) expect(names, gone).not.toContain(gone);
  });

  it('has the same parameters as forest.add (one factory), with its own defaults in the descriptions', () => {
    const forest = listOps({ name: 'forest.add' })[0];
    expect(entry().params.map((p) => p.name)).toEqual(forest.params.map((p) => p.name));
    const byName = (e, n) => e.params.find((p) => p.name === n).description;
    expect(byName(entry(), 'color')).toContain('#3a6529');
    expect(byName(entry(), 'name')).toContain('Bushes {n}');
    expect(byName(forest, 'color')).toContain('#2b4725');
  });

  it('the default colours are the client\'s own defaults', () => {
    // read-only input: the client constants (a thicket / forest entry without a colour)
    const clientSource = readFileSync(new URL('../../../../clientGodot/src/model/map_model.gd', import.meta.url), 'utf8');
    const clientColor = (name) => clientSource.match(new RegExp(`const ${name} := Color\\("(#[0-9a-fA-F]{6})"\\)`))?.[1].toLowerCase();
    expect(BUSHES_COLOR).toBe(clientColor('BUSHES_DEFAULT_COLOR'));
    expect(FOREST_COLOR).toBe(clientColor('FOREST_DEFAULT_COLOR'));
  });

  it('refuses a flag or a kind as an unknown parameter (the thicket carries its flags, always)', ()=> {
    for (const key of ['passable', 'shootThrough', 'invisible', 'kind']) {
      const out = staticCheck([{ op: 'bushes.add', shape: BLOB, [key]: key === 'kind' ? 'Cliff' : true }]);
      expect(out.ok, key).toBe(false);
      expect(JSON.stringify(out.errors), key).toContain(key);
    }
  });

  it('needs a shape, and rejects a colour that is no hex', () => {
    expect(staticCheck([{ op: 'bushes.add' }]).ok).toBe(false);
    expect(staticCheck([{ op: 'bushes.add', shape: BLOB, color: 'green' }]).ok).toBe(false);
    expect(staticCheck([{ op: 'bushes.add', shape: BLOB }]).ok).toBe(true);
  });

  it('a shape that is empty after exclude fails like polygon.add does (OPS-008)', () => {
    const err = failure([
      { op: 'rect.add', as: 'cover', cx: 0, cy: 0, w: 2000, h: 2000, color: '#7b7468' },
      { op: 'bushes.add', as: 'thicket', shape: { type: 'rect', cx: 0, cy: 0, w: 300, h: 300 }, exclude: ['@cover'] },
    ]);
    expect(err.code).toBe('OPS-008');
  });
});

describe('a thicket is an ordinary obstacle polygon for the edit ops (nothing bushes-specific is coded)', () => {
  const made = () => ok(engine([{ op: 'bushes.add', as: 'thicket', name: 'Meadow Thicket', shape: BLOB }]));
  const only = (out) => out.model.obstaclePolygons;

  it('shape.move by "@alias", by the role sugar "@thicket.bushes" and by a selector on the kind label, keeps kind, role and flags', () => {
    const base = made();
    const x0 = polygonBounds(only(base)[0].points).minX;
    for (const target of ['@thicket', '@thicket.bushes', { kind: 'polygon', has: { kind: 'Bushes' } }, { name: 'Meadow Thicket' }]) {
      const out = ok(engine([{ op: 'shape.move', target, dx: 100, dy: 50 }], { model: base.model }));
      const [b] = only(out);
      expect(polygonBounds(b.points).minX, JSON.stringify(target)).toBe(x0 + 100);
      expect(b).toMatchObject({ kind: 'Bushes', role: 'bushes', name: 'Meadow Thicket', passable: true, shootThrough: true });
    }
  });

  it('shape.rotate and shape.duplicate give thickets again; the copy keeps the flags', () => {
    const base = made();
    const rotated = ok(engine([{ op: 'shape.rotate', target: '@thicket', deg: 30 }], { model: base.model }));
    expect(only(rotated).every(isBushes)).toBe(true);
    expect(only(rotated)[0]).toMatchObject({ passable: true, shootThrough: true });
    const copy = ok(engine([{ op: 'shape.duplicate', as: 'thicket2', target: '@thicket', count: 1, offset: { dx: 1200, dy: 0 } }], { model: base.model }));
    expect(only(copy)).toHaveLength(2);
    expect(only(copy).every((b) => isBushes(b) && b.passable === true && b.shootThrough === true)).toBe(true);
  });

  it('shape.delete removes it', () => {
    const out = ok(engine([{ op: 'shape.delete', target: '@thicket' }], { model: made().model }));
    expect(only(out)).toHaveLength(0);
  });

  it('shape.set recolours and renames it and keeps the flags; relabelling it makes it an ordinary obstacle (which then blocks: it still carries the flags, so not even that)', () => {
    const base = made();
    const set = ok(engine([{ op: 'shape.set', target: '@thicket', fields: { color: '#5a7a40', name: 'Old Thicket' } }], { model: base.model }));
    expect(only(set)[0]).toMatchObject({ color: '#5a7a40', name: 'Old Thicket', kind: 'Bushes', passable: true, shootThrough: true });
    const relabelled = ok(engine([{ op: 'shape.set', target: '@thicket', fields: { kind: 'Cliff' } }], { model: base.model }));
    expect(isBushes(only(relabelled)[0])).toBe(false);
  });

  it('shape.set turns an existing obstacle polygon into a thicket by the label plus the two flags (the label alone leaves it blocking, validate: bushes.flags)', () => {
    const base = ok(engine([{ op: 'polygon.add', as: 'plot', name: 'Plot', shape: BLOB, kind: 'Thicket', color: '#33552b' }]));
    const labelled = ok(engine([{ op: 'shape.set', target: '@plot', fields: { kind: 'Bushes' } }], { model: base.model }));
    expect(isBushes(only(labelled)[0])).toBe(true);
    expect(blocking(labelled.model)).toEqual({ sight: 1, holes: 1 }); // still a wall
    const done = ok(engine([{ op: 'shape.set', target: '@plot', fields: { kind: 'Bushes', passable: true, shootThrough: true } }], { model: base.model }));
    expect(isBushes(only(done)[0])).toBe(true);
    expect(blocking(done.model)).toEqual({ sight: 0, holes: 0 });
  });
});
