import { describe, it, expect } from 'vitest';
import '../../lib/ops/library.js';
import { checkTarget, checkSelector, evalTarget, SELECTOR_KEYS, SHAPE_KINDS } from '../../lib/ops/selectors.js';
import { refProblem, parseRef, AliasTable } from '../../lib/ops/refs.js';
import { makeCtx, richModel, emptyModel, thrown } from './helpers.js';

const check = (target) => {
  const errors = [];
  checkTarget(target, 'target', errors);
  return errors;
};

describe('selectors: static checks', () => {
  it('accepts every documented key and form', () => {
    expect(SELECTOR_KEYS).toEqual(['kind', 'ids', 'name', 'nameMatch', 'tag', 'descendants', 'group', 'color', 'has', 'bbox', 'near', 'within', 'not', 'limit']);
    expect(check({ kind: ['rect', 'polygon'], ids: ['a'], name: 'x', nameMatch: '^W', tag: 't', group: 'g', color: '#fff', has: { kind: 'Wall' }, bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1, mode: 'inside' }, near: { x: 0, y: 0, r: 5 }, within: { type: 'rect', cx: 0, cy: 0, w: 5, h: 5 }, not: { kind: 'zone' }, limit: 3 })).toEqual([]);
    expect(check('@alias')).toEqual([]);
    expect(check('@alias.bounds')).toEqual([]);
    expect(check('some-shape-id')).toEqual([]);
    expect(check(['@a', { kind: 'zone' }, 'id'])).toEqual([]);
    expect(check({ bbox: '@a.bounds', near: { at: '@a', r: 4 } })).toEqual([]);
  });

  it('rejects mistakes with path-qualified messages', () => {
    expect(check({ colour: 'x' })).toEqual([{ path: 'target.colour', message: `unknown selector key (use ${SELECTOR_KEYS.join(', ')})` }]);
    expect(check({ kind: 'wall' })[0]).toMatchObject({ path: 'target.kind' });
    expect(check({ kind: 'wall' })[0].message).toContain(SHAPE_KINDS.join(', '));
    expect(check({ nameMatch: '(' })[0].message).toMatch(/invalid regular expression/);
    expect(check({ limit: 0 })[0].path).toBe('target.limit');
    expect(check({ near: { x: 0, y: 0 } })[0].path).toBe('target.near');
    expect(check({ bbox: { minX: 0 } })[0].path).toBe('target.bbox');
    expect(check({ not: 7 })[0].path).toBe('target.not');
    expect(check([])[0].message).toMatch(/empty array/);
    expect(check([['@a']])[0].message).toMatch(/nested/);
    expect(check(5)[0].message).toMatch(/expected an "@alias"/);
    expect(check('@bad name')).toEqual([]); // a name with a space may be a zone or point name: it is looked up when the op runs
    expect(check('@')[0].message).toMatch(/needs a name/);
    expect(check('@camp.nope')[0].message).toMatch(/unknown property "nope"/);
    expect(check('')[0].message).toMatch(/empty string/);
  });

  it('checkSelector also validates a nested ShapeSpec in within', () => {
    const errors = [];
    checkSelector({ within: { type: 'rect', cx: 0 } }, 'sel', errors);
    expect(errors.map((e) => e.path)).toContain('sel.within.w');
  });
});

describe('refs: syntax', () => {
  it('parseRef / refProblem', () => {
    expect(parseRef('@camp')).toEqual({ name: 'camp', prop: null });
    expect(parseRef('@camp.centroid')).toEqual({ name: 'camp', prop: 'centroid' });
    expect(parseRef('camp')).toBeNull();
    expect(refProblem('@camp.centroid')).toBeNull();
    expect(refProblem('@camp.nope')).toMatch(/unknown property "nope"/);
    expect(refProblem('@')).toMatch(/needs a name/);
    expect(refProblem('@ camp')).toMatch(/leading or trailing/);
    expect(refProblem('camp')).toMatch(/starts with @/);
  });

  it('AliasTable stores copies', () => {
    const t = new AliasTable();
    const ids = ['a', 'b'];
    t.define('x', ids);
    ids.push('c');
    expect(t.ids('x')).toEqual(['a', 'b']);
    expect(t.has('x')).toBe(true);
    expect(t.names()).toEqual(['x']);
  });
});

describe('selectors: evaluation on the rich map', () => {
  const model = richModel();
  const ctx = (refs) => makeCtx(model, { refs });
  const pick = (target, opts, c = ctx()) => evalTarget(c, target, 'target', opts);
  const names = (shapes) => shapes.map((s) => s.name);

  it('kind (one or many) and painter order', () => {
    expect(pick({ kind: 'zone' }).map((s) => s.name)).toEqual(['Camp A', 'Camp B']);
    expect(pick({ kind: ['rect', 'zone'] }).map((s) => s.kind)).toEqual(['rect', 'rect', 'zone', 'zone']);
    expect(pick({ kind: 'road' })).toHaveLength(1);
    expect(pick({ kind: 'colorZone' })).toHaveLength(1);
    expect(pick({ kind: 'grid' })).toHaveLength(1);
  });

  it('name, nameMatch, color (case-insensitive), has', () => {
    expect(names(pick({ name: 'Camp A' }))).toEqual(['Camp A']);
    expect(names(pick({ nameMatch: '^Wall ' }))).toEqual(['Wall A', 'Wall B']);
    expect(pick({ color: '#7B7468' })).toHaveLength(2);
    expect(names(pick({ has: { kind: 'Cliff' } }))).toEqual(['Rocks']);
    expect(pick({ has: { kind: 'Tower' } })).toHaveLength(2);
    expect(pick({ has: { kind: 'Wall', rotationDeg: 10 } })).toHaveLength(1);
  });

  it('tag and group select the members of a persisted feature', () => {
    expect(names(pick({ tag: 'camp-a' }))).toEqual(['Camp A']);
    const group = model.groups.find((g) => g.genTag === 'wall-b');
    expect(names(pick({ group: group.id }))).toEqual(['Wall B']);
    expect(names(pick({ group: 'wall-b' }))).toEqual(['Wall B']);
    expect(pick({ tag: 'no-such-tag' })).toEqual([]);
  });

  it('bbox (intersects / inside), near and within', () => {
    expect(names(pick({ kind: 'zone', bbox: { minX: -2000, minY: 0, maxX: 0, maxY: 1000 } }))).toEqual(['Camp A']);
    expect(pick({ kind: 'rect', bbox: { minX: -100, minY: -400, maxX: 100, maxY: -200, mode: 'inside' } }).map((s) => s.name)).toEqual(['Wall A']);
    expect(pick({ kind: 'rect', bbox: { minX: 50, minY: -400, maxX: 150, maxY: -200, mode: 'intersects' } }).map((s) => s.name)).toEqual(['Wall A']);
    expect(pick({ kind: 'point', near: { x: 0, y: -310, r: 30 } }).map((s) => s.name)).toEqual(['North Gate']);
    expect(pick({ near: { x: -900, y: 500, r: 0 }, kind: 'zone' }).map((s) => s.name)).toEqual(['Camp A']); // inside = distance 0
    expect(pick({ kind: ['zone', 'point'], within: { type: 'rect', cx: 900, cy: 500, w: 500, h: 500 } }).map((s) => s.name)).toEqual(['Camp B']);
  });

  it('near measures like query nearest: a grid counts by its wall cells, a colour spelled #fff matches #ffffff', () => {
    const m = emptyModel();
    const g = m.addGrid({ centerX: 0, centerY: 0, width: 400, height: 200 }, 100);
    g.walls = g.walls.map((_, i) => i % 4 === 3); // walls only in the right column (x 100..200)
    m.addRect({ centerX: 1000, centerY: 0, width: 50, height: 50, rotationDeg: 0, color: '#ffffff' });
    const c = makeCtx(m);
    const grids = (r) => evalTarget(c, { kind: 'grid', near: { x: -190, y: 0, r } }, 'target').length; // (-190,0) lies in the open left half of the footprint
    expect(grids(50)).toBe(0);
    expect(grids(400)).toBe(1);
    expect(evalTarget(c, { color: '#FFF' }, 'target')).toHaveLength(1);
  });

  it('not and limit, combined with AND', () => {
    expect(names(pick({ kind: 'zone', not: { name: 'Camp A' } }))).toEqual(['Camp B']);
    expect(pick({ kind: 'rect', limit: 1 })).toHaveLength(1);
    expect(names(pick({ kind: 'rect', nameMatch: 'B$', limit: 5 }))).toEqual(['Wall B']);
  });

  it('@alias (in-batch) wins over the persisted tag; the persisted tag works without an alias', () => {
    const refs = new AliasTable();
    const wallB = model.obstacleRects.find((r) => r.name === 'Wall B');
    refs.define('camp-a', [wallB.id]); // shadows the persisted feature "camp-a"
    expect(names(pick('@camp-a', {}, ctx(refs)))).toEqual(['Wall B']);
    expect(names(pick('@camp-b'))).toEqual(['Camp B']); // persisted tag
  });

  it('an array is a union in painter order without duplicates; a bare string is a shape id', () => {
    const a = model.zones.find((z) => z.name === 'Camp A');
    const out = pick([{ kind: 'zone', name: 'Camp A' }, a.id, '@camp-b']);
    expect(names(out)).toEqual(['Camp A', 'Camp B']);
  });

  it('errors: unknown alias (with a forward-reference hint), unknown id, empty target when required', () => {
    const refs = new AliasTable();
    const c = makeCtx(model, { refs, index: 1 });
    c.batchAliases = new Map([['later', 4]]);
    const forward = thrown(() => evalTarget(c, '@later', 'target'));
    expect(forward.code).toBe('OPS-002');
    expect(forward.hint).toMatch(/defined later in this batch \(ops\[4\]\)/);
    expect(forward.message).toMatch(/^ops\[1\] test\.op: /);
    expect(forward.where).toMatchObject({ kind: 'op', index: 1, name: 'test.op' });
    expect(thrown(() => pick('@nothing')).code).toBe('OPS-002');
    expect(thrown(() => pick('no-such-id')).code).toBe('OPS-002');
    expect(thrown(() => pick({ kind: 'zone', name: 'Nope' }, { allowEmpty: false })).code).toBe('OPS-005');
    expect(pick({ kind: 'zone', name: 'Nope' }, { allowEmpty: true })).toEqual([]);
    expect(thrown(() => pick({ nameMatch: '(' })).code).toBe('OPS-004');
  });

  it('editable refuses baked obstacles (OPS-014) but plain selection may see them', () => {
    const m = richModel();
    m.bakedObstacles.push({ id: 'baked-1', name: '', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], holes: [], color: '#5a463a' });
    const c = makeCtx(m);
    expect(evalTarget(c, { kind: 'bakedObstacle' }, 'target')).toHaveLength(1);
    const err = thrown(() => evalTarget(c, { kind: 'bakedObstacle' }, 'target', { editable: true }));
    expect(err.code).toBe('OPS-014');
  });
});
