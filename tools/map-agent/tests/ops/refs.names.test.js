// Persisted references (pilot friction P-F3 / bug B6): "@Spawn", "@<Npc> Home", "@<zone or point name>" and their
// .centroid / .bounds / .outline wherever a point, a path vertex or a shape reference is accepted, resolved from the
// CURRENT document by exact name: in-batch alias > persisted feature tag > exact zone / point name.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, richModel, emptyModel, setup, batchOf } from './helpers.js';

const base = () => richModel(); // Spawn (0,1200), "Elder Maren Home" (150,900), zones "Camp A" (-900,500) / "Camp B", point "North Gate", two "Tower" points
const linkRoad = (model) => model.colorZones.find((z) => z.groupId === model.groups.find((g) => g.genTag === 'link').id);
const roadVia = (...path) => ({ op: 'road.add', as: 'link', path, width: 30, color: '#b59b6a' });

describe('names as references', () => {
  it('@Spawn, "@Elder Maren Home" and "@Camp A.centroid" work in a path, resolved from the document', () => {
    const out = engine([roadVia('@Spawn', '@Elder Maren Home', [-400, 700], '@Camp A.centroid')], { model: base() });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const road = linkRoad(out.model);
    expect(road.road.path[0]).toEqual({ x: 0, y: 1200 });
    expect(road.road.path[1]).toEqual({ x: 150, y: 900 });
    expect(road.road.path.at(-1)).toEqual({ x: -900, y: 500 });
  });

  it('works for a centre (at), a move target (to), a pivot and a bbox: every position that accepts a point', () => {
    const out = engine(
      [
        { op: 'rect.add', as: 'stone', at: '@Spawn', w: 20, h: 20 },
        { op: 'shape.move', target: '@stone', to: '@Camp B.centroid' },
        { op: 'shape.rotate', target: '@stone', deg: 90, pivot: '@Elder Maren Home' },
        { op: 'select', as: 'inA', selector: { bbox: '@Camp A.bounds' } },
      ],
      { model: base() },
    );
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const stone = out.model.obstacleRects.find((r) => r.groupId === out.model.groups.find((g) => g.genTag === 'stone').id);
    expect(stone.rotationDeg).toBe(90);
    expect(out.aliases.inA.count).toBeGreaterThan(0);
  });

  it('a name is a shape reference too: "@Camp A" as a target, "@Camp A.outline" as a ShapeSpec', () => {
    const out = engine(
      [
        { op: 'polygon.add', as: 'tent', shape: { type: 'offset', of: '@Camp A.outline', delta: -40 }, color: '#443322' },
        { op: 'shape.set', as: 'tinted', target: '@Camp A', fields: { color: '#aa3333' } },
      ],
      { model: base() },
    );
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.obstaclePolygons).toHaveLength(2); // the offset ring of a regular octagon
    expect(out.model.zones.find((z) => z.name === 'Camp A').color).toBe('#aa3333');
  });

  it('a name may contain spaces and dots: only a trailing .centroid / .bounds / .outline is a property', () => {
    const model = reload();
    const out = engine([{ op: 'point.add', as: 'p', name: 'Flag', kind: 'Marker', at: '@St. Mary Gate.centroid' }], { model });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.points.find((p) => p.name === 'Flag')).toMatchObject({ x: 100, y: 100 });
    const whole = engine([{ op: 'select', as: 's', selector: '@St. Mary Gate' }], { model });
    expect(whole.aliases.s.count).toBe(1);
  });
});

function reload() {
  const m = emptyModel();
  m.addPoint({ x: 100, y: 100 }, 'St. Mary Gate', 'Gate');
  return m;
}

describe('resolution order and ambiguity', () => {
  it('in-batch alias > persisted feature tag > exact zone/point name', () => {
    const model = engine([{ op: 'zone.add', as: 'z', name: 'north', shape: { type: 'regular', cx: 0, cy: -1000, r: 80, sides: 6 } }, { op: 'rect.add', as: 'north', cx: 700, cy: 0, w: 20, h: 20 }]).model;
    // "@north": the feature tag (the rect at x 700) beats the zone named "north" (x 0)
    const byTag = engine([{ op: 'point.add', as: 'p', name: 'P1', kind: 'Marker', at: '@north' }], { model });
    expect(byTag.model.points.find((p) => p.name === 'P1').x).toBe(700);
    // an alias made earlier in the batch beats both
    const byAlias = engine([{ op: 'select', as: 'north', selector: { name: 'north', kind: 'zone' } }, { op: 'point.add', as: 'p', name: 'P1', kind: 'Marker', at: '@north' }], { model });
    expect(byAlias.model.points.find((p) => p.name === 'P1').x).toBe(0);
    // with no tag of that name the zone name answers
    const byName = engine([{ op: 'point.add', as: 'p', name: 'P1', kind: 'Marker', at: '@Camp A.centroid' }], { model: base() });
    expect(byName.model.points.find((p) => p.name === 'P1')).toMatchObject({ x: -900, y: 500 });
  });

  it('a name that belongs to several zones/points is ambiguous (OPS-021) and says how to name the one you mean', () => {
    const twins = engine([{ op: 'zone.add', as: 'z', name: 'Twin', shape: { type: 'regular', cx: 0, cy: -1000, r: 80, sides: 6 } }, { op: 'point.add', as: 'p', name: 'Twin', kind: 'Marker', at: [300, -1000] }]).model;
    const d = failure([roadVia('@Twin', [500, 500])], { model: twins });
    expect(d).toMatchObject({ code: 'OPS-021', level: 'error' });
    expect(d.message).toMatch(/^ops\[0\] road\.add: path\[0\]: "@Twin" is ambiguous: the name "Twin" belongs to a zone and a point$/);
    expect(d.hint).toMatch(/\{"kind":"zone","name":"Camp A"\}/);
    // the selector form picks one
    const ok = engine([roadVia({ kind: 'zone', name: 'Twin' }, [500, 500])], { model: twins });
    expect(ok.ok, JSON.stringify(ok.diagnostics)).toBe(true);
    // two decorative Tower points: "@Tower" is ambiguous too
    expect(failure([{ op: 'select', as: 't', selector: '@Tower' }], { model: base() }).message).toMatch(/belongs to 2 points/);
  });

  it('an unknown name is OPS-002 with a "did you mean" for a near miss (case included), the pilot typo @spawn', () => {
    const d = failure([roadVia('@spawn', [500, 500])], { model: base() });
    expect(d).toMatchObject({ code: 'OPS-002' });
    expect(d.message).toMatch(/unknown reference "@spawn"/);
    expect(d.hint).toMatch(/^did you mean "@Spawn"\?/);
    expect(failure([roadVia('@Camp C.centroid', [500, 500])], { model: base() }).hint).toMatch(/^did you mean "@Camp [AB]"\?/);
    expect(failure([roadVia('@Zzzzzz', [500, 500])], { model: base() }).hint).not.toMatch(/did you mean/);
  });

  it('the hint offers only forms that position accepts', () => {
    const point = failure([roadVia('@Nowhere', [500, 500])], { model: base() }).hint;
    expect(point).toMatch(/"@Spawn"/);
    expect(point).toMatch(/selector object such as \{"kind":"point","name":"Spawn"\}/);
    expect(point).not.toMatch(/shape id/);
    const target = failure([{ op: 'shape.delete', target: '@Nowhere' }], { model: base() }).hint;
    expect(target).toMatch(/shape id/);
    expect(target).toMatch(/\{"tag":"\.\.\."\}/);
    const shape = failure([{ op: 'polygon.add', as: 'p', shape: '@Nowhere' }], { model: base() }).hint;
    expect(shape).toMatch(/\{"type":"ref","select"/);
    expect(shape).not.toMatch(/shape id/);
    // a later alias keeps its own hint
    expect(failure([roadVia('@later', [500, 500]), { op: 'rect.add', as: 'later', cx: 0, cy: 0, w: 5, h: 5 }]).hint).toMatch(/defined later in this batch/);
  });

  it('a mistyped property is caught statically (@alias.centre) or, for a name with a space, explained at run time', () => {
    expect(staticCheck([roadVia('@camp.centre', [5, 5])]).errors[0]).toMatchObject({ path: 'ops[0].path[0]' });
    expect(staticCheck([roadVia('@camp.centre', [5, 5])]).errors[0].message).toMatch(/unknown property "centre"/);
    expect(staticCheck([roadVia('@Camp A.centre', [5, 5])]).errors).toEqual([]); // could be a zone named "Camp A.centre"
    expect(failure([roadVia('@Camp A.centre', [5, 5])], { model: base() }).hint).toMatch(/\.centroid, \.bounds or \.outline/);
  });
});

describe('selector objects are points too', () => {
  it('{"kind":"point","name":"Spawn"} works where a point is expected (OPS-002 used to recommend it, CLI-005 rejected it)', () => {
    const out = engine([roadVia({ kind: 'point', name: 'Spawn' }, { kind: 'zone', name: 'Camp A' })], { model: base() });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const road = linkRoad(out.model);
    expect(road.road.path[0]).toEqual({ x: 0, y: 1200 });
    expect(road.road.path.at(-1)).toEqual({ x: -900, y: 500 });
  });

  it('{x, y} is still a point; an empty selector, an unknown key and a selector that matches nothing are rejected with a path', () => {
    expect(staticCheck([roadVia({ x: 1, y: 2 }, { x: 5, y: 9 })]).errors).toEqual([]);
    expect(staticCheck([roadVia({}, [5, 5])]).errors[0].message).toMatch(/needs at least one key/);
    expect(staticCheck([roadVia({ colour: 'x' }, [5, 5])]).errors[0]).toMatchObject({ path: 'ops[0].path[0].colour' });
    expect(failure([roadVia({ kind: 'point', name: 'Nobody' }, [5, 5])], { model: base() })).toMatchObject({ code: 'OPS-005' });
  });
});

describe('point.add with a contract name and no kind reaches the helpful error (bug B6)', () => {
  it('Spawn without kind: OPS-011 "use spawn.set", not CLI-005 "kind required"', () => {
    const op = { op: 'point.add', as: 'sp', name: 'Spawn', at: [0, 0] };
    expect(staticCheck([op]).errors).toEqual([]);
    expect(failure([op])).toMatchObject({ code: 'OPS-011' });
    expect(failure([op]).hint).toMatch(/spawn\.set/);
  });

  it('"<Npc> Home" without kind: OPS-012; any other name without kind is still a path-qualified "required"', () => {
    expect(failure([{ op: 'point.add', as: 'h', name: 'Bob Home', at: [0, 0] }])).toMatchObject({ code: 'OPS-012' });
    expect(staticCheck([{ op: 'point.add', as: 'g', name: 'Gate', at: [0, 0] }]).errors).toEqual([{ path: 'ops[0].kind', message: 'required' }]);
  });
});

describe('through the CLI', () => {
  it('an apply of a later batch can use @Spawn and "@Elder Maren Home" that an earlier batch made (spawn.set as is only an alias)', async () => {
    const t = await setup();
    await t.applyOps([{ op: 'spawn.set', as: 'spawn', at: [0, 1000] }, { op: 'home.set', as: 'h', npc: 'Elder Maren', at: [200, 900] }]);
    const res = await t.apply(batchOf([{ op: 'road.add', as: 'road', path: ['@Spawn', '@Elder Maren Home', [600, 500]], width: 30, color: '#b59b6a' }]));
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const road = t.readMap().colorZones.find((z) => z.road);
    expect(road.road.path.slice(0, 2)).toEqual([{ x: 0, y: 1000 }, { x: 200, y: 900 }]);
  });
});
