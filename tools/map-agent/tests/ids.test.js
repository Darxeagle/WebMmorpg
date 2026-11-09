import { describe, it, expect } from 'vitest';
import { MapModel } from '../lib/bridge/editorBridge.js';
import { withSeededIds, makeIdFactory, uuidFromString, collectIds } from '../lib/doc/ids.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function build(seed) {
  const m = new MapModel();
  withSeededIds(seed, () => {
    m.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0 });
    m.addPoint({ x: 1, y: 2 }, 'Spawn', 'Spawn');
    m.addColorZone([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], '#123456');
    m.addGroup('g', []);
  });
  return m;
}

describe('withSeededIds', () => {
  it('same seed => identical ids for every kind of shape (model add* and groups)', () => {
    expect(build('s1').toJSON()).toEqual(build('s1').toJSON());
    expect(JSON.stringify(build(5))).toBe(JSON.stringify(build(5)));
  });

  it('different seeds => different ids', () => {
    expect(build('s1').obstacleRects[0].id).not.toBe(build('s2').obstacleRects[0].id);
  });

  it('ids are UUID-v4 shaped and unique within a run', () => {
    const m = build('shape');
    const ids = [m.obstacleRects[0].id, m.points[0].id, m.colorZones[0].id, m.groups[0].id];
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  it('restores the native crypto.randomUUID after a normal return', () => {
    const before = globalThis.crypto.randomUUID;
    withSeededIds('x', () => globalThis.crypto.randomUUID());
    expect(globalThis.crypto.randomUUID).toBe(before);
    expect(Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID')).toBeUndefined();
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    expect(a).not.toBe(b);
  });

  it('restores crypto.randomUUID even when the callback throws, and rethrows', () => {
    const before = globalThis.crypto.randomUUID;
    expect(() => withSeededIds('x', () => { throw new Error('boom'); })).toThrow('boom');
    expect(globalThis.crypto.randomUUID).toBe(before);
    expect(Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID')).toBeUndefined();
  });

  it('returns the callback result', () => {
    expect(withSeededIds('x', () => 42)).toBe(42);
  });

  it('a nested call restores the OUTER shadow, not the native function', () => {
    let outerAfterInner;
    withSeededIds('outer', () => {
      const shadow = globalThis.crypto.randomUUID;
      withSeededIds('inner', () => crypto.randomUUID());
      outerAfterInner = globalThis.crypto.randomUUID === shadow;
    });
    expect(outerAfterInner).toBe(true);
    expect(Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID')).toBeUndefined();
  });

  it('refuses an async callback (and still restores)', () => {
    const before = globalThis.crypto.randomUUID;
    expect(() => withSeededIds('x', async () => 1)).toThrow(TypeError);
    expect(globalThis.crypto.randomUUID).toBe(before);
  });

  it('never produces an id that is already taken (collision guard)', () => {
    const peek = makeIdFactory('guard', new Set());
    const first = peek();
    const second = peek();
    const ids = withSeededIds('guard', () => [crypto.randomUUID(), crypto.randomUUID()], { taken: [first] });
    expect(ids).not.toContain(first);
    expect(ids[0]).toBe(second); // skipped the taken one, continued the sequence
    expect(new Set(ids).size).toBe(2);
  });

  it('collectIds gathers shape and group ids from every array', () => {
    const m = build('collect');
    expect(collectIds(m)).toEqual(new Set([m.obstacleRects[0].id, m.points[0].id, m.colorZones[0].id, m.groups[0].id]));
  });
});

describe('uuidFromString', () => {
  it('is stable, v4-shaped and sensitive to the input', () => {
    expect(uuidFromString('a')).toBe(uuidFromString('a'));
    expect(uuidFromString('a')).not.toBe(uuidFromString('b'));
    expect(uuidFromString('a')).toMatch(UUID_V4);
  });
});
