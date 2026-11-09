// The water ops against the plumbing of the round: order, parent, roles in the catalogue, visibility (replay == fresh), inert fields, no territory.

import { describe, it, expect } from 'vitest';
import { engine, failure, text, richModel } from '../helpers.js';
import { listOps } from '../../../lib/ops/library.js';
import { ROLE_WORDS } from '../../../lib/ops/roles.js';
import { RIVER, RIVER_BARRIER, LAKE, SPAWN, expectCleanRings, TERRITORY } from './fixtures.js';

const ok = (ops, opts) => {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const WASH = { op: 'colorZone.add', as: 'wash', name: 'Ground wash', color: '#5d6b3a', shape: { type: 'territory' } };
const SKY = { op: 'colorZone.add', as: 'haze', name: 'Haze', color: '#aabbcc', shape: { type: 'territory' } };

describe('the catalogue', () => {
  it('lists the four ops with their roles, order kinds and a complete example', () => {
    const entries = Object.fromEntries(['lake.add', 'river.add', 'barrier.add', 'road.route'].map((n) => [n, listOps({ name: n })[0]]));
    expect(entries['lake.add'].roles).toEqual(['shore', 'water', 'deep', 'island', 'crossing', 'ford', 'bridge']);
    expect(entries['river.add'].roles).toEqual(['bank', 'water', 'deep', 'crossing', 'ford', 'bridge']);
    expect(entries['barrier.add'].roles).toEqual(['obstacle']);
    expect(entries['road.route'].roles).toBeUndefined();
    expect(entries['lake.add'].orderKinds).toEqual(['colorZone']);
    expect(entries['river.add'].orderKinds).toEqual(['colorZone']);
    for (const e of Object.values(entries)) {
      expect(e.kind).toBe('create');
      expect(e.params.map((p) => p.name).slice(-2)).toEqual(['order', 'parent']);
      for (const r of e.roles ?? []) expect(ROLE_WORDS).toContain(r);
    }
    expect(entries['barrier.add'].params.find((p) => p.name === 'invisible')).toMatchObject({ default: true });
    expect(entries['barrier.add'].params.find((p) => p.name === 'shootThrough')).toMatchObject({ default: true });
    expect(entries['barrier.add'].params.find((p) => p.name === 'passable')).toMatchObject({ default: false });
    expect(entries['river.add'].params.find((p) => p.name === 'crossings').description).toMatch(/ford/i);
  });
});

describe('order and parent', () => {
  it('order places the paint of a lake and a river in painter order (colour zones only, the markers are no part of it)', () => {
    const lake = ok([WASH, SKY, { ...LAKE, crossings: [{ kind: 'bridge', from: [-1500, 500], to: [-500, 500] }], order: { above: '@wash' } }]).model;
    const names = lake.colorZones.map((z) => z.name);
    expect(names[0]).toBe('Ground wash');
    expect(names[1]).toBe('Mirror Lake Shore');
    expect(names.at(-1)).toBe('Haze');
    const river = ok([WASH, SKY, { ...RIVER, order: 'back' }]).model;
    expect(river.colorZones[0].name).toBe('Ashen River Bank');
    const front = ok([RIVER, WASH, { ...LAKE, order: 'front' }]).model;
    expect(front.colorZones.at(-1).name).toBe('Mirror Lake Island');
  });

  it('parent hangs a river under a feature; the whole subtree moves with it', () => {
    const base = ok([{ op: 'zone.add', as: 'region', name: 'Ashen Region', shape: { type: 'rect', at: [0, -1000], w: 3000, h: 800 } }, { ...RIVER, parent: '@region' }]);
    expect(base.model.groups.find((g) => g.genTag === 'ashen-river').genParent).toBe('region');
    const moved = ok([{ op: 'shape.move', target: '@region', dx: 0, dy: 100 }], { model: base.model });
    expect(moved.model.points.map((p) => p.y)).toEqual(base.model.points.map((p) => p.y + 100));
    expect(moved.model.colorZones.every((z, i) => z.points[0].y === base.model.colorZones[i].points[0].y + 100)).toBe(true);
  });
});

describe('visibility: replay == fresh', () => {
  const wall = { op: 'rect.add', as: 'late', name: 'Late wall', cx: 0, cy: 0, w: 1200, h: 40, color: '#7b7468' };
  const route = { op: 'road.route', as: 'trail', name: 'Trail', from: [0, 600], to: [0, -600], width: 40, color: '#b59b6a' };

  it('a route placed BEFORE a wall that a later op creates never sees that wall: the first apply and every re-apply draw the same road', () => {
    const ops = [route, wall];
    const first = ok(ops);
    expect(first.ops[0].details.detour).toBe(1); // straight through where the wall will be
    for (let i = 0, model = first.model; i < 3; i++) {
      const again = ok(ops, { model });
      expect(text(again.model)).toBe(text(first.model));
      expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
      model = again.model;
    }
  });

  it('and a route AFTER the wall sees it, on the first apply and on a re-apply alike', () => {
    const ops = [wall, route];
    const first = ok(ops);
    expect(first.ops[1].details.detour).toBeGreaterThan(1.2);
    expect(text(ok(ops, { model: first.model }).model)).toBe(text(first.model));
  });

  it('a barrier reads the river above it; the river re-created by the same batch gives the same bytes on every apply', () => {
    const ops = [SPAWN, RIVER, RIVER_BARRIER, route];
    const first = ok(ops);
    let model = first.model;
    for (let i = 0; i < 2; i++) {
      const again = ok(ops, { model });
      expect(text(again.model)).toBe(text(first.model));
      model = again.model;
    }
  });
});

describe('inert fields and extras', () => {
  it('fields an op does not own survive shape.move / rotate / set on the whole feature (probe fields on every shape of a river)', () => {
    const base = ok([RIVER, RIVER_BARRIER]).model;
    for (const s of [...base.colorZones, ...base.points, ...base.obstaclePolygons]) {
      s.probe = { keep: s.id.slice(0, 4) };
      s.shade = 'probe';
    }
    const moved = ok([{ op: 'shape.move', target: '@ashen-river', dx: 7, dy: 0 }], { model: base }).model;
    for (const s of [...moved.colorZones, ...moved.points]) expect(s.probe, s.name).toEqual({ keep: s.id.slice(0, 4) });
    const set = ok([{ op: 'shape.set', target: '@ashen-river.water', fields: { tint: 'x' } }], { model: base }).model;
    expect(set.colorZones.filter((z) => z.role === 'water').every((z) => z.tint === 'x' && z.shade === 'probe')).toBe(true);
    expect(set.obstaclePolygons.every((z) => z.probe && z.invisible === true && z.shootThrough === true)).toBe(true);
  });

  it('extra reaches every shape of every op, role and flags win over it, protected fields are refused', () => {
    const out = ok([{ ...RIVER, extra: { shade: 'water', role: 'nonsense' } }, { ...RIVER_BARRIER, extra: { shade: 'water', role: 'nonsense', invisible: false } }]);
    for (const s of [...out.model.colorZones, ...out.model.points, ...out.model.obstaclePolygons]) {
      expect(s.shade).toBe('water');
      expect(['bank', 'water', 'deep', 'ford', 'bridge', 'crossing', 'obstacle']).toContain(s.role);
    }
    expect(out.model.obstaclePolygons.every((p) => p.invisible === true)).toBe(true);
    expect(failure([{ ...RIVER, extra: { points: [] } }]).code).toBe('OPS-015');
  });
});

describe('no territory, other padding', () => {
  it('lake, river and barrier work without a territory (nothing is clipped); road.route needs one', () => {
    const out = ok([{ ...RIVER, edge: 'run-off' }, RIVER_BARRIER], { territory: null });
    expect(out.model.colorZones.length).toBeGreaterThan(3);
    expect(out.model.obstaclePolygons.length).toBeGreaterThan(0);
    const lake = ok([LAKE], { territory: null });
    expect(lake.model.colorZones.length).toBeGreaterThan(3);
    expect(failure([{ op: 'road.route', as: 'r', from: [0, 0], to: [100, 0], width: 10, color: '#111111' }], { territory: null }).code).toBe('OPS-017');
  });

  it('the clearance of a route follows the navmesh padding of the map (padding 24: a 30 margin has 6 left to erode)', () => {
    const model = richModel('base-', ' Base');
    model.navMeshPadding = 24;
    const out = ok([{ op: 'road.route', as: 'r', from: [-1500, 1300], to: [1400, 1300], width: 44, color: '#b59b6a', margin: 30 }], { model });
    expect(out.ops[0].details.legs[0].clearance).toBe(30);
  });

  it('a varied map keeps its shapes untouched by the water ops (additive)', () => {
    const base = richModel('base-', ' Base');
    const out = ok([RIVER, RIVER_BARRIER], { model: base });
    expect(out.model.obstacleRects).toEqual(base.obstacleRects);
    expect(out.model.grids).toEqual(base.grids);
    expect(out.model.zones).toEqual(base.zones);
    expectCleanRings(out.model, 'varied');
    expect(TERRITORY().contains({ x: 0, y: 0 })).toBe(true);
  });
});
