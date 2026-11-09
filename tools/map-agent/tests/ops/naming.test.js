// The naming contract (kernel/contract.js) as enforced by the ops: one Spawn, "<Npc> Home" verbatim, unique zone and
// point names, and the name lock for names that existed before the batch.

import { describe, it, expect } from 'vitest';
import { SPAWN_NAME, SPAWN_KIND, HOME_KIND, homeName, DEFAULT_DECORATIVE_POINT_KINDS } from '../../lib/kernel/contract.js';
import { engine, failure, richModel, emptyModel } from './helpers.js';

const zoneOp = (as, name, cx = 0) => ({ op: 'zone.add', as, name, shape: { type: 'regular', cx, cy: 0, r: 60, sides: 5 } });

describe('Spawn', () => {
  it('uses the shared constants and there is never more than one', () => {
    const out = engine([{ op: 'spawn.set', at: [0, 0] }, { op: 'spawn.set', at: [5, 5] }]);
    expect(out.model.points).toEqual([expect.objectContaining({ name: SPAWN_NAME, kind: SPAWN_KIND, x: 5, y: 5 })]);
  });

  it('cannot be created a second time, renamed away, retyped or deleted, with the hint "use spawn.set"', () => {
    const model = richModel();
    const second = failure([{ op: 'point.add', as: 'again', name: 'Spawn Two', kind: SPAWN_KIND, at: [3, 3] }], { model });
    expect(second.code).toBe('OPS-011');
    expect(second.hint).toMatch(/spawn\.set/);
    const rename = failure([{ op: 'shape.set', target: { name: SPAWN_NAME }, fields: { name: 'Start' }, confirmRename: true }], { model });
    expect(rename.code).toBe('OPS-011');
    expect(rename.hint).toMatch(/spawn\.set/);
    expect(failure([{ op: 'shape.set', target: { name: SPAWN_NAME }, fields: { kind: 'Marker' } }], { model }).code).toBe('OPS-011');
    const del = failure([{ op: 'shape.delete', target: { name: SPAWN_NAME }, force: true }], { model });
    expect(del.code).toBe('OPS-011');
    expect(del.hint).toMatch(/spawn\.set/);
    expect(failure([{ op: 'shape.delete', target: { kind: 'point' }, force: true }], { model }).code).toBe('OPS-011');
  });

  it('a map that has no Spawn yet may stay without one (the validator, not apply, asks for it)', () => {
    const out = engine([{ op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 10, h: 10 }]);
    expect(out.ok).toBe(true);
    expect(out.model.points).toEqual([]);
  });
});

describe('Home points', () => {
  it('homeName() is used verbatim; whitespace around the NPC name is refused instead of trimmed', () => {
    expect(homeName('Elder Maren')).toBe('Elder Maren Home');
    expect(() => homeName(' Elder Maren')).toThrow(/whitespace/);
    const out = engine([{ op: 'home.set', npc: 'Elder Maren', at: [0, 0] }]);
    expect(out.model.points[0]).toMatchObject({ name: homeName('Elder Maren'), kind: HOME_KIND });
    for (const npc of [' Elder Maren', 'Elder Maren ', '\tElder Maren']) {
      const err = failure([{ op: 'home.set', npc, at: [0, 0] }]);
      expect(err.code).toBe('OPS-012');
      expect(err.hint).toMatch(/verbatim|whitespace/);
    }
  });

  it('a Home point renamed to something else is refused (it would no longer be found by its NPC)', () => {
    const model = richModel();
    const err = failure([{ op: 'shape.set', target: { name: 'Elder Maren Home' }, fields: { name: 'Maren Cottage' }, confirmRename: true }], { model });
    expect(err.code).toBe('OPS-012');
    expect(err.hint).toMatch(/home\.set/);
  });
});

describe('blank names', () => {
  it('a zone or point whose name is empty or only spaces is refused (OPS-001): nothing could refer to it', () => {
    const zone = failure([{ op: 'zone.add', as: 'z', name: '   ', shape: { type: 'regular', cx: 0, cy: 0, r: 60, sides: 5 } }]);
    expect([zone.code, zone.message]).toEqual(['OPS-001', expect.stringMatching(/non-empty name/)]);
    const point = failure([{ op: 'point.add', as: 'p', name: ' ', kind: 'Gate', at: [1, 1] }]);
    expect([point.code, point.message]).toEqual(['OPS-001', expect.stringMatching(/non-empty name/)]);
  });
});

describe('unique names', () => {
  it('zone names are unique across batches; points too, except decorative kinds', () => {
    const model = richModel();
    expect(failure([zoneOp('x', 'Camp A', 1500)], { model }).code).toBe('OPS-010');
    expect(failure([{ op: 'point.add', as: 'g2', name: 'North Gate', kind: 'Gate', at: [9, 9] }], { model }).code).toBe('OPS-010');
    expect(DEFAULT_DECORATIVE_POINT_KINDS).toContain('Tower');
    const out = engine([{ op: 'point.add', as: 't3', name: 'Tower', kind: 'Tower', at: [300, -320] }], { model });
    expect(out.model.points.filter((p) => p.name === 'Tower')).toHaveLength(3);
  });

  it('a zone cannot take the name of another zone through shape.set either', () => {
    const model = richModel();
    expect(failure([{ op: 'shape.set', target: { name: 'Camp B' }, fields: { name: 'Camp A' }, confirmRename: true }], { model }).code).toBe('OPS-010');
  });

  it('pre-existing duplicates (hand-made maps) do not block unrelated ops', () => {
    const m = emptyModel();
    m.addZone([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }], 'Twin', 'MobSpawn');
    m.addZone([{ x: 200, y: 0 }, { x: 250, y: 0 }, { x: 250, y: 50 }], 'Twin', 'MobSpawn');
    const out = engine([{ op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 10, h: 10 }], { model: m });
    expect(out.ok).toBe(true);
  });
});

describe('name lock (names that existed when the batch started)', () => {
  const camp = (name) => zoneOp('camp', name);

  it('re-running a creating op with the same name is fine; with another name it needs confirmRename (OPS-013)', () => {
    const first = engine([camp('Camp A')]);
    expect(engine([camp('Camp A')], { model: first.model }).ok).toBe(true);
    const err = failure([camp('Camp Alpha')], { model: first.model });
    expect(err.code).toBe('OPS-013');
    expect(err.message).toMatch(/zone "Camp A"/);
    expect(err.hint).toMatch(/confirmRename/);
    const ok = engine([{ ...camp('Camp Alpha'), confirmRename: true }], { model: first.model });
    expect(ok.ok).toBe(true);
    expect(ok.model.zones.map((z) => z.name)).toEqual(['Camp Alpha']);
  });

  it('a name created earlier in the SAME batch is not locked', () => {
    const out = engine([camp('Draft'), { op: 'shape.delete', target: '@camp' }]);
    expect(out.ok).toBe(true);
    expect(out.model.zones).toEqual([]);
  });

  it('deleting a locked zone/point needs force; the hint names the Sheet rows and tests to update', () => {
    const model = richModel();
    const err = failure([{ op: 'shape.delete', target: { name: 'Elder Maren Home' } }], { model });
    expect(err.code).toBe('OPS-013');
    expect(err.hint).toMatch(/Google Sheet/);
    expect(engine([{ op: 'shape.delete', target: { name: 'Elder Maren Home' }, force: true }], { model }).ok).toBe(true);
  });

  it('the lock holds for features of earlier batches addressed by tag, not for unnamed shapes', () => {
    const model = richModel();
    expect(failure([{ op: 'shape.delete', target: { tag: 'camp-b' } }], { model }).code).toBe('OPS-013');
    expect(engine([{ op: 'shape.delete', target: { tag: 'wall-a' } }], { model }).ok).toBe(true);
  });
});

describe('only names and kinds are judged', () => {
  it('recolouring or moving a pre-existing twin does not trip over the duplicate name', () => {
    const m = emptyModel();
    m.addZone([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }], 'Twin', 'MobSpawn');
    m.addZone([{ x: 200, y: 0 }, { x: 250, y: 0 }, { x: 250, y: 50 }], 'Twin', 'MobSpawn');
    const out = engine([{ op: 'shape.set', target: { kind: 'zone' }, fields: { color: '#aa3333' } }, { op: 'shape.move', target: { kind: 'zone' }, dx: 5, dy: 5 }], { model: m });
    expect(out.ok).toBe(true);
    // renaming one of them to a name that is taken is still refused
    expect(failure([{ op: 'shape.set', target: { kind: 'zone', limit: 1 }, fields: { name: 'Twin ' } }, { op: 'shape.set', target: { kind: 'zone' }, fields: { name: 'Same' } }], { model: m }).code).toBe('OPS-010');
  });
});
