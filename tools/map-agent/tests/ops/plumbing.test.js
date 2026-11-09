// The shared plumbing of round 2: the shape-type registry, role references, the op registry's roles / orderKinds / parent, the stub op lists, the area
// code registration, ops[i].details / summary, ctx.padding / minCorridor and ctx.part. Everything here uses ops defined IN THIS FILE (never registered in
// production), exactly as a developer of an area would.

import { describe, it, expect } from 'vitest';
import { defineOps, getOp, listOps, opNames } from '../../lib/ops/registry.js';
import '../../lib/ops/library.js';
import { registerShapeType, allShapeTypeNames, BUILT_IN_SHAPE_TYPES } from '../../lib/ops/shapeRegistry.js';
import { SHAPE_TYPES, shapeTypeNames, checkShapeSpec, resolveShape } from '../../lib/ops/shapeSpec.js';
import { parseRef, refProblem } from '../../lib/ops/refs.js';
import { ROLE_WORDS, roleOfWord } from '../../lib/ops/roles.js';
import { registerOpsCodes, CODE_HINTS, OPS_CODES } from '../../lib/ops/codes.js';
import { registerOpGuard, opGuardNames } from '../../lib/ops/opGuards.js';
import { codeCatalogue } from '../../lib/kernel/diagnostics.js';
import { allOps } from '../../lib/ops/defs/index.js';
import { scatterOps } from '../../lib/ops/defs/scatter.js';
import { paintOps } from '../../lib/ops/defs/paint.js';
import { campOps } from '../../lib/ops/defs/camp.js';
import { structureOps } from '../../lib/ops/defs/structures.js';
import { settlementOps } from '../../lib/ops/defs/settlement.js';
import { waterOps } from '../../lib/ops/defs/water.js';
import { roadOps } from '../../lib/ops/defs/road.js';
import { DEFAULT_MIN_CORRIDOR } from '../../lib/validation/passages.js';
import { ellipsePolygon, toRegion } from '../../lib/geom/poly.js';
import * as P from '../../lib/ops/params.js';
import { engine, failure, staticCheck, makeCtx, emptyModel, richModel, thrown, text } from './helpers.js';

// ---- a shape type, as a developer of an area registers it -------------------------------------------------------------

registerShapeType('testDisc', {
  props: { ...P.centre, r: { type: 'number', min: 1, required: true } },
  centred: true,
  check(spec, path, errors) {
    if (spec.r > 500) errors.push({ path: `${path}.r`, message: 'too big for a test disc' });
  },
  resolve(ctx, spec, rel) {
    const c = P.readCentre(ctx, spec, `${rel}.at`);
    return [toRegion(ellipsePolygon({ cx: c.x, cy: c.y, rx: spec.r, ry: spec.r, n: 24 }))];
  },
});

registerOpsCodes({ 'OPS-996': { level: 'info', summary: 'A test guard saw a creating op and says so.' } });
registerOpGuard('test-created-count', (ctx, { diff, def, op }) => {
  if (op.params.guardMe !== true) return;
  ctx.warn('OPS-996', `${def.name} created ${diff.created.length} shape(s) in this op`, { level: 'info' });
  if (op.params.guardFail === true) ctx.fail('OPS-001', 'the test guard refuses this op', { hint: 'remove guardFail' });
});

// ---- ops, as a developer of an area defines them -----------------------------------------------------------------------

defineOps([
  {
    name: 'test.hamlet',
    kind: 'create',
    summary: 'a tiny composite for the role tests: two walls, two gates, an entrance point, a plaza zone',
    roles: ['wall', 'gate', 'entrance', 'plaza'],
    params: {},
    example: { op: 'test.hamlet', as: 'hamlet' },
    run(ctx) {
      ctx.emit.rect({ cx: -200, cy: 0, w: 20, h: 300, name: 'West wall', extra: { role: 'wall' } });
      ctx.emit.rect({ cx: 200, cy: 0, w: 20, h: 300, name: 'East wall', extra: { role: 'wall' } });
      ctx.emit.point({ x: 0, y: -160, name: 'North Gate', kind: 'Gate', extra: { role: 'gate' } });
      ctx.emit.point({ x: 0, y: 160, name: 'South Gate', kind: 'Gate', extra: { role: 'gate' } });
      ctx.emit.point({ x: 10, y: 60, name: 'Hall Entrance', kind: 'HouseEntrance', extra: { role: 'entrance' } });
      ctx.emit.zone([toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 60, ry: 60, n: 16 }))], { name: 'Hamlet Plaza', kind: 'Plaza', rel: 'shape', extra: { role: 'plaza' } });
    },
  },
  {
    name: 'test.mixed',
    kind: 'create',
    summary: 'one colour zone and one rect: the pieces live in two arrays; order applies to the colour zone only',
    orderKinds: ['colorZone'],
    params: { note: { type: 'string' } },
    example: { op: 'test.mixed', as: 'mixed' },
    run(ctx, p) {
      ctx.emit.polygons([toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 50, ry: 50, n: 16 }))], { as: 'colorZone', color: '#445566', rel: 'shape' });
      ctx.emit.rect({ cx: 0, cy: 0, w: 10, h: 10 });
      return { summary: p.note ?? 'mixed: 1 floor, 1 block', details: { floor: 1, block: 1, list: [1, 2, 3] } };
    },
  },
  {
    name: 'test.mixedAll',
    kind: 'create',
    summary: 'like test.mixed but without orderKinds: order {above} cannot work on two arrays',
    params: {},
    example: { op: 'test.mixedAll', as: 'mixed-all' },
    run(ctx) {
      ctx.emit.polygons([toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 50, ry: 50, n: 16 }))], { as: 'colorZone', color: '#445566', rel: 'shape' });
      ctx.emit.rect({ cx: 0, cy: 0, w: 10, h: 10 });
    },
  },
  {
    name: 'test.sticky',
    kind: 'create',
    summary: 'places one rect at a random spot the first time and keeps it there on every re-apply (reads ctx.previous)',
    params: { guardMe: { type: 'boolean' }, guardFail: { type: 'boolean' } },
    example: { op: 'test.sticky', as: 'sticky' },
    run(ctx) {
      const before = ctx.previous.shapes.find((s) => s.kind === 'rect');
      const at = before ? { x: before.raw.centerX, y: before.raw.centerY } : { x: Math.round(ctx.rng.range(-1000, 1000)), y: Math.round(ctx.rng.range(-1000, 1000)) };
      ctx.emit.rect({ cx: at.x, cy: at.y, w: 20, h: 20, name: 'Sticky' });
      return { details: { kept: Boolean(before), previousTags: ctx.previous.tags, previousShapes: ctx.previous.shapes.length } };
    },
  },
  {
    name: 'test.big',
    kind: 'create',
    summary: 'returns a details object far beyond the cap',
    params: {},
    example: { op: 'test.big', as: 'big' },
    run(ctx) {
      ctx.emit.rect({ cx: 0, cy: 0, w: 10, h: 10 });
      return { details: { blob: 'x'.repeat(20000) } };
    },
  },
  {
    name: 'test.flatparts',
    kind: 'create',
    summary: 'n rects, each drawn in a part that only keeps its ids stable',
    params: { n: { type: 'integer', default: 3, min: 0, max: 50 } },
    example: { op: 'test.flatparts', as: 'flat', n: 2 },
    run(ctx, p) {
      for (let i = 0; i < p.n; i++) ctx.part(`i${i}`, () => ctx.emit.rect({ cx: i * 30, cy: 500, w: 10, h: 10 }), { group: false });
    },
  },
  {
    name: 'test.parted',
    kind: 'create',
    summary: 'walls and n gates, each in its own part (stable ids per part)',
    params: { gates: { type: 'integer', default: 1, min: 0, max: 10 }, label: { type: 'string' }, confirmRename: { type: 'boolean', default: false } },
    example: { op: 'test.parted', as: 'parted', gates: 2 },
    run(ctx, p) {
      ctx.part('walls', () => {
        ctx.emit.rect({ cx: -100, cy: 0, w: 10, h: 100 });
        ctx.emit.rect({ cx: 100, cy: 0, w: 10, h: 100 });
      });
      ctx.part('gates', () => {
        for (let i = 0; i < p.gates; i++) ctx.emit.point({ x: i * 20, y: 80, name: `Gate ${i + 1}`, kind: 'Gate' });
      });
      if (p.label !== undefined) ctx.part(p.label, () => ctx.emit.rect({ cx: 0, cy: 300, w: 10, h: 10 }));
    },
  },
]);

const tags = (model) => model.groups.map((g) => g.genTag);

describe('shape type registry (M1)', () => {
  it('a registered type is a ShapeSpec type like the built-in ones: polygon.add, boolean, offset, selectors', () => {
    const out = engine([
      { op: 'polygon.add', as: 'disc', shape: { type: 'testDisc', cx: 100, cy: 100, r: 60 } },
      { op: 'polygon.add', as: 'ring', shape: { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 600, cy: 0, w: 300, h: 300 }], b: [{ type: 'testDisc', at: [600, 0], r: 80 }] } },
      { op: 'polygon.add', as: 'grown', shape: { type: 'offset', of: { type: 'testDisc', cx: -500, cy: 0, r: 40 }, delta: 10 } },
      { op: 'select', as: 'inside', selector: { within: { type: 'testDisc', cx: 100, cy: 100, r: 80 } } },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.obstaclePolygons.length).toBeGreaterThanOrEqual(3);
    expect(out.aliases.inside.count).toBe(1);
  });

  it('is checked statically like a built-in: unknown properties, missing required, bad centre, and its own check()', () => {
    const errors = (shape) => {
      const e = [];
      checkShapeSpec(shape, 'shape', e);
      return e.map((x) => `${x.path}: ${x.message}`);
    };
    expect(errors({ type: 'testDisc', cx: 0, cy: 0, r: 10 })).toEqual([]);
    expect(errors({ type: 'testDisc', cx: 0, cy: 0, r: 10, rr: 3 })).toEqual(['shape.rr: unknown property']);
    expect(errors({ type: 'testDisc', cx: 0, cy: 0 })[0]).toMatch(/shape\.r: required/);
    expect(errors({ type: 'testDisc', r: 10 })[0]).toMatch(/centre is missing/);
    expect(errors({ type: 'testDisc', cx: 0, cy: 0, r: 900 })).toEqual(['shape.r: too big for a test disc']);
    expect(staticCheck([{ op: 'polygon.add', as: 'p', shape: { type: 'testDisc', cx: 0, cy: 0, r: 900 } }]).errors[0].message).toBe('too big for a test disc');
  });

  it('an unknown type lists the registered ones; OPS-006 hint lists them too', () => {
    const e = [];
    checkShapeSpec({ type: 'nope' }, 'shape', e);
    expect(e[0].message).toContain('testDisc');
    expect(e[0].message).toContain('territory');
    expect(CODE_HINTS['OPS-006']).toContain('testDisc');
    const missing = [];
    checkShapeSpec({ cx: 1 }, 'shape', missing);
    expect(missing[0].message).toContain('testDisc');
    expect(shapeTypeNames()).toEqual(allShapeTypeNames());
    expect(shapeTypeNames().slice(0, SHAPE_TYPES.length)).toEqual([...SHAPE_TYPES]);
    expect(shapeTypeNames().at(-1)).toBe('testDisc');
  });

  it('the built-in list of the registry is exactly the types of shapeSpec.js', () => {
    expect([...BUILT_IN_SHAPE_TYPES].sort()).toEqual([...SHAPE_TYPES].sort());
  });

  it('refuses a type registered twice, a built-in name, a bad name and a bad definition', () => {
    expect(() => registerShapeType('testDisc', { props: {}, resolve: () => [] })).toThrow(/defined twice/);
    expect(() => registerShapeType('rect', { props: {}, resolve: () => [] })).toThrow(/built in/);
    expect(() => registerShapeType('Bad Name', { props: {}, resolve: () => [] })).toThrow(/camelCase/);
    expect(() => registerShapeType('noResolve', { props: {} })).toThrow(/resolve/);
    expect(() => registerShapeType('noProps', { resolve: () => [] })).toThrow(/props/);
    expect(() => registerShapeType('badCheck', { props: {}, resolve: () => [], check: 3 })).toThrow(/check/);
  });

  it('resolveShape hands the registered resolver the context, the spec, the path and resolveShape itself', () => {
    let seen;
    registerShapeType('testProbe', {
      props: { inner: { type: 'any', format: 'shape' } },
      resolve(ctx, spec, rel, resolve) {
        seen = { rel, hasCtx: typeof ctx.fail === 'function' };
        return resolve(ctx, spec.inner, `${rel}.inner`);
      },
    });
    const region = resolveShape(makeCtx(), { type: 'testProbe', inner: { type: 'rect', cx: 0, cy: 0, w: 10, h: 10 } }, 'shape');
    expect(region).toHaveLength(1);
    expect(seen).toEqual({ rel: 'shape', hasCtx: true });
  });
});

describe('outlineRegions (P3): a reference that also holds points', () => {
  it('"@hamlet.outline" is the areas of the feature; points are skipped', () => {
    const out = engine([{ op: 'test.hamlet', as: 'hamlet' }, { op: 'polygon.add', as: 'around', shape: { type: 'offset', of: '@hamlet', delta: 5 } }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.obstaclePolygons.length).toBeGreaterThan(0);
  });

  it('a reference that holds ONLY points is still the error', () => {
    const f = failure([{ op: 'test.hamlet', as: 'hamlet' }, { op: 'select', as: 'gates', selector: { kind: 'point' } }, { op: 'polygon.add', as: 'q', shape: '@gates' }]);
    expect(f.code).toBe('OPS-006');
    expect(f.message).toMatch(/a point has no outline/);
  });
});

describe('roles (P2): "@alias.entrance"', () => {
  it('parseRef understands a role word and its plural, and leaves every other name alone', () => {
    expect(parseRef('@ashen.entrance')).toEqual({ name: 'ashen', prop: 'entrance', role: 'entrance' });
    expect(parseRef('@ashen.gates')).toEqual({ name: 'ashen', prop: 'gates', role: 'gate' });
    expect(parseRef('@ashen.centroid')).toEqual({ name: 'ashen', prop: 'centroid' });
    expect(parseRef('@ashen')).toEqual({ name: 'ashen', prop: null });
    expect(parseRef("@St. Mary's Gate")).toEqual({ name: "St. Mary's Gate", prop: null });
    expect(parseRef('@ashen.nonsense')).toEqual({ name: 'ashen.nonsense', prop: null });
    expect(roleOfWord('walls')).toBe('wall');
    expect(roleOfWord('s')).toBeNull();
    expect(refProblem('@ashen.gates')).toBeNull();
    expect(refProblem('@ashen.nope')).toMatch(/unknown property "nope".*role word/);
  });

  it('ROLE_WORDS is a fixed, duplicate-free list of lower-case words that never collides with the reference properties', () => {
    expect(new Set(ROLE_WORDS).size).toBe(ROLE_WORDS.length);
    for (const w of ROLE_WORDS) {
      expect(w).toMatch(/^[a-z]+$/);
      expect(['centroid', 'bounds', 'outline']).not.toContain(w);
    }
    expect(ROLE_WORDS).toEqual(expect.arrayContaining(['wall', 'gate', 'building', 'interior', 'entrance', 'plaza', 'water', 'bank', 'crossing']));
  });

  it('every op that declares roles declares only words of ROLE_WORDS, and listOps prints them', () => {
    for (const entry of listOps()) if (entry.roles) for (const r of entry.roles) expect(ROLE_WORDS, `${entry.name} ${r}`).toContain(r);
    expect(listOps({ name: 'test.hamlet' })[0].roles).toEqual(['wall', 'gate', 'entrance', 'plaza']);
    expect('roles' in listOps({ name: 'rect.add' })[0]).toBe(false);
    expect(() => defineOps([{ name: 'test.badroles', kind: 'create', summary: 'declares a role that does not exist', roles: ['dragon'], params: {}, example: { op: 'test.badroles', as: 'x' }, run() {} }])).toThrow(/roles must be a list of role words/);
  });

  it('as a target / shape / point / bounds: only the members with that role', () => {
    const out = engine([
      { op: 'test.hamlet', as: 'hamlet' },
      { op: 'shape.move', as: 'moved', target: '@hamlet.gates', dx: 0, dy: 40 },
      { op: 'spawn.set', as: 'sp', at: '@hamlet.entrance' },
      { op: 'polygon.add', as: 'walls-copy', shape: { type: 'offset', of: '@hamlet.walls', delta: 0.0001 }, color: '#111111' },
      { op: 'zone.add', as: 'frame', name: 'Frame', shape: { type: 'rect', cx: 0, cy: 0, w: 50, h: 50 } },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const pt = (name) => out.model.points.find((p) => p.name === name);
    expect(pt('North Gate').y).toBe(-120);
    expect(pt('South Gate').y).toBe(200);
    expect(pt('Hall Entrance').y).toBe(60); // untouched
    expect(pt('Spawn')).toMatchObject({ x: 10, y: 60 });
    expect(out.model.obstaclePolygons.length).toBeGreaterThan(0); // only the two walls were outlined
    expect(out.aliases.moved.count).toBe(2);
  });

  it('where a bounds is expected a role is the bounds of those members', () => {
    const gates = engine([{ op: 'test.hamlet', as: 'hamlet' }, { op: 'select', as: 'inside', selector: { kind: 'point', bbox: '@hamlet.gates' } }]);
    expect(gates.ok, JSON.stringify(gates.diagnostics)).toBe(true);
    expect(gates.aliases.inside.count).toBe(2); // the two gates at x = 0; the entrance at x = 10 is outside that box
    const whole = engine([{ op: 'test.hamlet', as: 'hamlet' }, { op: 'select', as: 'inside', selector: { kind: 'point', bbox: '@hamlet.bounds' } }]);
    expect(whole.aliases.inside.count).toBe(3);
  });

  it('a role the feature does not have is OPS-002 and the hint lists the roles that exist', () => {
    // "dragons" is no role word: caught before anything runs, with the hint about role words
    expect(staticCheck([{ op: 'shape.move', target: '@hamlet.dragons', dx: 1, dy: 1 }]).errors[0].message).toMatch(/unknown property "dragons".*role word/);
    const g = failure([{ op: 'test.hamlet', as: 'hamlet' }, { op: 'shape.move', target: '@hamlet.floors', dx: 1, dy: 1 }]);
    expect(g.code).toBe('OPS-002');
    expect(g.message).toMatch(/matches no shape with role "floor"/);
    expect(g.hint).toBe('the roles present in "@hamlet": entrance, gate, plaza, wall');
  });

  it('a zone or point whose name really ends in a role word still resolves by its name', () => {
    const out = engine([
      { op: 'point.add', as: 'old', name: 'Old.gate', kind: 'Landmark', at: [10, 10] },
      { op: 'spawn.set', at: '@Old.gate' },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.points.find((p) => p.name === 'Spawn')).toMatchObject({ x: 10, y: 10 });
  });

  it('roles ride in the map file as a plain field and survive a replay', () => {
    const first = engine([{ op: 'test.hamlet', as: 'hamlet' }]);
    expect(first.model.points.filter((p) => p.role === 'gate')).toHaveLength(2);
    expect(first.model.zones[0].role).toBe('plaza');
    expect(text(engine([{ op: 'test.hamlet', as: 'hamlet' }], { model: first.model }).model)).toBe(text(first.model));
  });
});

describe('registry: roles, orderKinds, parent (P1, P6)', () => {
  it('orderKinds: a composite whose pieces live in two arrays orders only the kind it declares', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'ground', shape: { type: 'territory' }, color: '#6f8a45' },
      { op: 'colorZone.add', as: 'sky', shape: { type: 'territory' }, color: '#222222' },
      { op: 'test.mixed', as: 'mixed', order: { above: '@ground' } },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.colorZones.map((z) => z.color)).toEqual(['#6f8a45', '#445566', '#222222']);
    expect(out.model.obstacleRects).toHaveLength(1);
    expect(listOps({ name: 'test.mixed' })[0].orderKinds).toEqual(['colorZone']);
  });

  it('without orderKinds the same order is refused for a mixed feature (the old behaviour is unchanged)', () => {
    const f = failure([{ op: 'colorZone.add', as: 'ground', shape: { type: 'territory' }, color: '#6f8a45' }, { op: 'test.mixedAll', as: 'm', order: { above: '@ground' } }]);
    expect(f.message).toMatch(/only works between shapes of the same array/);
    expect(f.message).toMatch(/this op made shapes of several kinds \(colorZone, rect\)/);
    expect(f.hint).toMatch(/shape\.reorder/);
  });

  it('defineOps validates orderKinds and keeps parent reserved for creating ops', () => {
    const base = { name: 'test.badorder', kind: 'create', summary: 'declares orderKinds wrongly', params: {}, example: { op: 'test.badorder', as: 'x' }, run() {} };
    expect(() => defineOps([{ ...base, orderKinds: [] }])).toThrow(/non-empty list/);
    expect(() => defineOps([{ ...base, orderKinds: ['castle'] }])).toThrow(/shape kinds/);
    expect(() => defineOps([{ ...base, kind: 'edit', orderKinds: ['rect'] }])).toThrow(/only applies to creating ops/);
    expect(() => defineOps([{ ...base, params: { parent: { type: 'string' } } }])).toThrow(/reserved for creating ops/);
    expect(getOp('test.badorder')).toBeUndefined();
  });

  it('every creating op accepts order and parent (added by the registry when the op did not declare order), the other ops do not (except feature.adopt, whose parent is its own)', () => {
    for (const entry of listOps()) {
      const names = entry.params.map((p) => p.name);
      expect(names.includes('parent'), entry.name).toBe(entry.kind === 'create' || entry.name === 'feature.adopt');
      expect(names.includes('order'), entry.name).toBe(entry.kind === 'create');
    }
    expect(listOps({ name: 'rect.add' })[0].params.at(-1)).toMatchObject({ name: 'parent', accepts: 'target' });
    expect(listOps({ name: 'test.mixed' })[0].params.map((p) => p.name).slice(-2)).toEqual(['order', 'parent']);
  });
});

describe('the catalogue (apply --catalog) tells the agent what exists', () => {
  it('lists the ShapeSpec types, the role words and the roles an op stamps', async () => {
    const { setup } = await import('./helpers.js');
    const t = await setup();
    const cat = await t.cli('apply', 'demo', '--catalog');
    expect(cat.exitCode).toBe(0);
    expect(cat.envelope.result.shapeTypes).toEqual(expect.arrayContaining(['rect', 'territory', 'testDisc']));
    expect(cat.envelope.result.roleWords).toEqual([...ROLE_WORDS]);
    expect(cat.envelope.result.ops.find((o) => o.name === 'test.hamlet').roles).toEqual(['wall', 'gate', 'entrance', 'plaza']);
    expect('roles' in cat.envelope.result.ops.find((o) => o.name === 'rect.add')).toBe(false);
    const one = await t.cli('apply', 'demo', '--describe', 'test.hamlet');
    expect(one.envelope.result.roles).toEqual(['wall', 'gate', 'entrance', 'plaza']);
  });
});

describe('stub op lists and defs/index.js (P1)', () => {
  it('every area has its own op list; allOps is all of them, library.js registers allOps', () => {
    const lists = { scatterOps, paintOps, campOps, structureOps, settlementOps, waterOps, roadOps };
    for (const [name, list] of Object.entries(lists)) {
      expect(Array.isArray(list), name).toBe(true);
      for (const def of list) expect(allOps, `${name} ${def.name}`).toContain(def);
    }
    expect(new Set(allOps.map((d) => d.name)).size).toBe(allOps.length);
    for (const def of allOps) expect(getOp(def.name), def.name).toBeDefined();
    expect(opNames().slice(0, allOps.length)).toEqual(allOps.map((d) => d.name));
  });
});

describe('registerOpsCodes: an area registers its codes from its own file', () => {
  it('registers rows (with a default hint) in the catalogue, accepts the same table twice, refuses a conflict and a bad code', () => {
    const table = { 'OPS-998': { level: 'error', summary: 'A test area failed in a way the agent can fix.', hint: 'do the test thing' }, 'OPS-997': { level: 'info', summary: 'A test area has something to say.' } };
    registerOpsCodes(table);
    registerOpsCodes(table);
    expect(codeCatalogue().find((c) => c.code === 'OPS-998')).toMatchObject({ level: 'error', summary: table['OPS-998'].summary });
    expect(CODE_HINTS['OPS-998']).toBe('do the test thing');
    expect(CODE_HINTS['OPS-997']).toBeUndefined();
    expect(() => registerOpsCodes({ 'OPS-998': { level: 'warn', summary: table['OPS-998'].summary } })).toThrow(/already registered/);
    expect(() => registerOpsCodes({ 'OPS-998': { level: 'error', summary: table['OPS-998'].summary, hint: 'another' } })).toThrow(/different default hint/);
    expect(() => registerOpsCodes({ 'VAL-998': { level: 'error', summary: 'wrong area for registerOpsCodes' } })).toThrow(/not an OPS-NNN code/);
  });

  it('ctx.fail carries the default hint of an area code', () => {
    const ctx = makeCtx(emptyModel(), { index: 2, opName: 'test.thing' });
    const err = thrown(() => ctx.fail('OPS-998', 'it failed'));
    expect(err.code).toBe('OPS-998');
    expect(err.hint).toBe('do the test thing');
    expect(err.message).toBe('ops[2] test.thing: it failed');
  });

  it('the plumbing codes of this round are registered with a hint', () => {
    for (const code of [OPS_CODES.E_PART, OPS_CODES.W_GEOMETRY_LOST, OPS_CODES.E_PARENT, OPS_CODES.E_ADOPT, OPS_CODES.W_PARENT_LOST]) {
      expect(code).toMatch(/^OPS-1[89]\d$/);
      expect(codeCatalogue().some((c) => c.code === code)).toBe(true);
      expect(CODE_HINTS[code], code).toMatch(/\w{4}/);
    }
  });
});

describe('ops[i].details and the summary of a creating op (P5)', () => {
  it('details come back as data on the op record, the summary line is appended to the created counts', () => {
    const out = engine([{ op: 'test.mixed', as: 'mixed' }, { op: 'test.mixed', as: 'second', note: 'custom: 3 gap(s)' }]);
    expect(out.ops[0].summary).toBe('created 1 colorZone, 1 rect; mixed: 1 floor, 1 block');
    expect(out.ops[1].summary).toBe('created 1 colorZone, 1 rect; custom: 3 gap(s)');
    expect(out.ops[0].details).toEqual({ floor: 1, block: 1, list: [1, 2, 3] });
    expect(engine([{ op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 5, h: 5 }]).ops[0]).not.toHaveProperty('details');
  });

  it('a replay that changes nothing keeps the summary line honest ("no change" plus the op summary)', () => {
    const first = engine([{ op: 'test.mixed', as: 'mixed' }]);
    const again = engine([{ op: 'test.mixed', as: 'mixed' }], { model: first.model });
    expect(again.ops[0].summary).toBe('mixed: 1 floor, 1 block');
    expect(again.ops[0].replaced).toBe(true);
  });

  it('a details object beyond the cap is replaced by a marker, details are copies', () => {
    const out = engine([{ op: 'test.big', as: 'big' }]);
    expect(out.ops[0].details).toEqual({ truncated: true, chars: expect.any(Number) });
    expect(out.ops[0].details.chars).toBeGreaterThan(16000);
  });

  it('the apply command returns details in result.ops', async () => {
    const { setup } = await import('./helpers.js');
    const t = await setup();
    const res = await t.applyOps([{ op: 'test.mixed', as: 'mixed' }]); // the CLI runs in this process, so it knows the op defined above
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope.result.ops[0].details).toEqual({ floor: 1, block: 1, list: [1, 2, 3] });
    expect(res.envelope.result.ops[0].summary).toBe('created 1 colorZone, 1 rect; mixed: 1 floor, 1 block');
  });
});

describe('ctx.previous: what the replaced feature looked like', () => {
  it('an op can keep what must not move when the batch is applied again (camps stay where they are, even with another seed)', () => {
    const first = engine([{ op: 'test.sticky', as: 'sticky' }], { seed: 1 });
    expect(first.ops[0].details).toEqual({ kept: false, previousTags: [], previousShapes: 0 });
    const spot = [first.model.obstacleRects[0].centerX, first.model.obstacleRects[0].centerY];
    const again = engine([{ op: 'test.sticky', as: 'sticky' }], { model: first.model, seed: 99 });
    expect(again.ops[0].details).toEqual({ kept: true, previousTags: ['sticky'], previousShapes: 1 });
    expect([again.model.obstacleRects[0].centerX, again.model.obstacleRects[0].centerY]).toEqual(spot);
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    // a fresh map with the other seed puts it somewhere else: the seed does matter when nothing is there yet
    const other = engine([{ op: 'test.sticky', as: 'sticky' }], { seed: 99 });
    expect([other.model.obstacleRects[0].centerX, other.model.obstacleRects[0].centerY]).not.toEqual(spot);
  });

  it('holds deep copies without the stale group id, with the kind and the tag of the group (children included), and cannot corrupt the map', () => {
    const made = engine([{ op: 'test.parted', as: 'parted', gates: 1 }]);
    let seen;
    defineOps([{ name: 'test.peek', kind: 'create', summary: 'records ctx.previous for the test', params: { gates: { type: 'integer', default: 1 }, confirmRename: { type: 'boolean', default: false } }, example: { op: 'test.peek', as: 'parted' }, run(ctx) { seen = ctx.previous; ctx.emit.rect({ cx: 0, cy: 700, w: 5, h: 5 }); } }]);
    const out = engine([{ op: 'test.peek', as: 'parted', confirmRename: true }], { model: made.model });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(seen.tags).toEqual(['parted', 'parted~walls', 'parted~gates']);
    expect(seen.shapes.map((s) => [s.kind, s.tag])).toEqual([['rect', 'parted~walls'], ['rect', 'parted~walls'], ['point', 'parted~gates']]);
    expect(seen.shapes.every((s) => !('groupId' in s.raw))).toBe(true);
    expect(seen.shapes[2].raw).toMatchObject({ name: 'Gate 1', kind: 'Gate' });
    seen.shapes[0].raw.centerX = 123456; // a copy: the engine's own state is not touched
    expect(out.model.obstacleRects.some((r) => r.centerX === 123456)).toBe(false);
  });

  it('an op without as, and a feature that did not exist, see an empty previous', () => {
    expect(makeCtx(emptyModel()).previous).toEqual({ tags: [], shapes: [] });
    const out = engine([{ op: 'test.sticky' }]);
    expect(out.ops[0].details).toEqual({ kept: false, previousTags: [], previousShapes: 0 });
  });
});

describe('registerOpGuard: post-op guards of an area, without editing the engine', () => {
  it('a registered guard runs after every op with the diff, the definition and the op; ctx.warn goes on, ctx.fail rolls back', () => {
    expect(opGuardNames()).toContain('test-created-count');
    const quiet = engine([{ op: 'test.sticky', as: 's' }]);
    expect(quiet.diagnostics.map((d) => d.code)).not.toContain('OPS-996');
    const noisy = engine([{ op: 'test.sticky', as: 's', guardMe: true }]);
    const d = noisy.diagnostics.find((x) => x.code === 'OPS-996');
    expect(d).toMatchObject({ level: 'info', message: 'ops[0] test.sticky: test.sticky created 1 shape(s) in this op' });
    const f = failure([{ op: 'test.sticky', as: 's', guardMe: true, guardFail: true }]);
    expect(f.code).toBe('OPS-001');
    expect(f.message).toBe('ops[0] test.sticky: the test guard refuses this op');
  });

  it('refuses a duplicate or malformed registration', () => {
    expect(() => registerOpGuard('test-created-count', () => {})).toThrow(/defined twice/);
    expect(() => registerOpGuard('', () => {})).toThrow(/needs a name/);
    expect(() => registerOpGuard('x', null)).toThrow(/must be a function/);
  });
});

describe('ctx.padding and ctx.minCorridor (P4)', () => {
  it('padding is the navMeshPadding of the map, minCorridor is the validation default (75)', () => {
    expect(makeCtx(emptyModel(10)).padding).toBe(10);
    expect(makeCtx(emptyModel(24)).padding).toBe(24);
    const odd = emptyModel();
    odd.navMeshPadding = undefined;
    expect(makeCtx(odd).padding).toBe(10);
    expect(makeCtx(emptyModel()).minCorridor).toBe(75);
    expect(makeCtx(emptyModel()).minCorridor).toBe(DEFAULT_MIN_CORRIDOR);
  });
});

describe('ctx.part: stable per-part ids (P4)', () => {
  const ids = (model, array, pred = () => true) => model[array].filter(pred).map((s) => s.id);

  it('changing the number of gates never re-labels the ids of the walls, and the first gates keep theirs', () => {
    const one = engine([{ op: 'test.parted', as: 'parted', gates: 1 }]);
    expect(one.ok, JSON.stringify(one.diagnostics)).toBe(true);
    const three = engine([{ op: 'test.parted', as: 'parted', gates: 3 }], { model: one.model });
    const zero = engine([{ op: 'test.parted', as: 'parted', gates: 0, confirmRename: true }], { model: three.model });
    const back = engine([{ op: 'test.parted', as: 'parted', gates: 1 }], { model: zero.model });
    expect([three.ok, zero.ok, back.ok], JSON.stringify([three.diagnostics, zero.diagnostics, back.diagnostics])).toEqual([true, true, true]);
    expect(ids(three.model, 'obstacleRects')).toEqual(ids(one.model, 'obstacleRects'));
    expect(ids(zero.model, 'obstacleRects')).toEqual(ids(one.model, 'obstacleRects'));
    expect(ids(three.model, 'points').slice(0, 1)).toEqual(ids(one.model, 'points'));
    expect(ids(back.model, 'points')).toEqual(ids(one.model, 'points'));
    // the diff of 1 -> 3 gates is two creations, not a relabelling of anything else
    expect(three.diff.counts).toMatchObject({ created: 2, changed: 0, deleted: 0 });
    expect(zero.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 3 });
    expect(back.diff.counts).toMatchObject({ created: 1, changed: 0, deleted: 0 });
  });

  it('is deterministic: the same op gives the same bytes, and a replay is a no-op', () => {
    const a = engine([{ op: 'test.parted', as: 'parted', gates: 2 }]);
    const b = engine([{ op: 'test.parted', as: 'parted', gates: 2 }]);
    expect(text(a.model)).toBe(text(b.model));
    const again = engine([{ op: 'test.parted', as: 'parted', gates: 2 }], { model: a.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(text(again.model)).toBe(text(a.model));
  });

  it('every id of the map stays unique across parts (the streams share one taken set)', () => {
    const out = engine([{ op: 'test.parted', as: 'parted', gates: 10, label: 'extra' }]);
    const all = [...out.model.obstacleRects, ...out.model.points, ...out.model.groups].map((s) => s.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('a part label must follow the "as" alphabet (OPS-180) and be used once per parent', () => {
    for (const bad of ['bad label', 'a.b', 'a/b', 'a~b', '', '-lead', 'x'.repeat(33)]) {
      const f = failure([{ op: 'test.parted', as: 'p', label: bad === '' ? ' ' : bad }]);
      expect(f.code, bad).toBe('OPS-180');
    }
    const dup = failure([{ op: 'test.parted', as: 'p', label: 'walls' }]);
    expect(dup.code).toBe('OPS-180');
    expect(dup.message).toMatch(/part "walls" was used twice/);
    expect(dup.hint).toMatch(/own label/);
  });

  it('ctx.child is the same function; parts nest; the part of a created shape is recorded on the emitter', () => {
    const ctx = makeCtx(emptyModel(), { index: 0, opName: 'test.nested' });
    expect(ctx.child).not.toBe(ctx.part);
    const seen = [];
    ctx.part('outer', () => {
      seen.push(ctx.partKey);
      ctx.emit.rect({ cx: 0, cy: 0, w: 5, h: 5 });
      ctx.child('inner', () => {
        seen.push(ctx.partKey);
        ctx.emit.rect({ cx: 20, cy: 0, w: 5, h: 5 });
      });
      seen.push(ctx.partKey);
    });
    ctx.emit.rect({ cx: 40, cy: 0, w: 5, h: 5 });
    expect(seen).toEqual(['outer', 'outer/inner', 'outer']);
    expect(ctx.partKey).toBeNull();
    expect(ctx.emit.created.map((c) => c.part)).toEqual(['outer', 'outer/inner', null]);
  });

  it('{ group: false } keeps the stable ids but makes no child feature (many small pieces, e.g. every instance of a scatter)', () => {
    const ctx = makeCtx(emptyModel(), { index: 0, opName: 'test.nested' });
    ctx.part('walls', () => {
      ctx.part('a', () => ctx.emit.rect({ cx: 0, cy: 0, w: 5, h: 5 }), { group: false });
      ctx.part('b', () => ctx.emit.rect({ cx: 20, cy: 0, w: 5, h: 5 }), { group: false });
    });
    ctx.part('c', () => ctx.emit.rect({ cx: 40, cy: 0, w: 5, h: 5 }), { group: false });
    expect(ctx.emit.created.map((c) => c.part)).toEqual(['walls', 'walls', null]); // the shapes belong to the enclosing part
    expect(() => ctx.part('c', () => {}, { group: true })).toThrow(/used twice/);
    const a = engine([{ op: 'test.flatparts', as: 'flat', n: 3 }]);
    const b = engine([{ op: 'test.flatparts', as: 'flat', n: 5 }], { model: a.model });
    expect(b.diff.counts).toMatchObject({ created: 2, changed: 0, deleted: 0 }); // the first three keep their ids
    expect(a.model.groups.map((g) => g.genTag)).toEqual(['flat']); // one feature, no child per piece
  });

  it('a part restores the outer id stream and the part path even when it throws', () => {
    const ctx = makeCtx(emptyModel(), { index: 0, opName: 'test.nested' });
    const before = crypto.randomUUID;
    expect(() => ctx.part('boom', () => { throw new Error('inside'); })).toThrow('inside');
    expect(ctx.partKey).toBeNull();
    expect(crypto.randomUUID).toBe(before);
    expect(() => ctx.part('boom', () => {})).toThrow(/used twice/); // the label was used, even though the part failed
  });

  it('the scope of the ids is the op scope: the same part of two different ops draws different ids', () => {
    const a = engine([{ op: 'test.parted', as: 'one', gates: 0 }, { op: 'test.parted', as: 'two', gates: 0 }]);
    expect(new Set(a.model.obstacleRects.map((r) => r.id)).size).toBe(4);
  });
});

describe('richModel sanity for the helpers used here', () => {
  it('tags of a plain rich model are the as of its ops', () => {
    expect(tags(richModel())).toContain('wall-a');
  });
});
