import { describe, it, expect } from 'vitest';
import {
  SPAWN_NAME, SPAWN_KIND, HOME_SUFFIX, HOME_KIND, DEFAULT_DECORATIVE_POINT_KINDS,
  homeName, isHomeName, npcOfHomeName, contractNames, nameLockKeys, findSpawn, isSpawnish, isHomePoint, namingProblems,
} from '../lib/kernel/contract.js';

describe('naming contract constants', () => {
  it('exposes the literal names the server and the Sheet rely on', () => {
    expect(SPAWN_NAME).toBe('Spawn');
    expect(SPAWN_KIND).toBe('Spawn');
    expect(HOME_SUFFIX).toBe(' Home');
    expect(HOME_KIND).toBe('Home');
    expect(DEFAULT_DECORATIVE_POINT_KINDS).toEqual(['Tower']);
  });
});

describe('homeName / isHomeName / npcOfHomeName', () => {
  it('builds the point name from the NPC name verbatim', () => {
    expect(homeName('Elder Maren')).toBe('Elder Maren Home');
    expect(homeName('smith torvin')).toBe('smith torvin Home');
  });

  it('rejects empty names and names with leading/trailing whitespace instead of trimming', () => {
    expect(() => homeName('')).toThrow(TypeError);
    expect(() => homeName(' Maren')).toThrow(TypeError);
    expect(() => homeName('Maren ')).toThrow(TypeError);
    expect(() => homeName(/** @type {any} */ (null))).toThrow(TypeError);
  });

  it('recognises the "<Npc> Home" shape', () => {
    expect(isHomeName('Elder Maren Home')).toBe(true);
    expect(isHomeName(' Home')).toBe(false);
    expect(isHomeName('Home')).toBe(false);
    expect(isHomeName('Elder Maren')).toBe(false);
    expect(isHomeName(42)).toBe(false);
  });

  it('extracts the NPC part', () => {
    expect(npcOfHomeName('Elder Maren Home')).toBe('Elder Maren');
    expect(npcOfHomeName('Spawn')).toBeNull();
  });
});

describe('contractNames', () => {
  it('lists non-empty zone and point names', () => {
    const names = contractNames({
      zones: [{ name: 'Camp A' }, { name: '' }, {}],
      points: [{ name: 'Spawn' }, { name: 'Elder Maren Home' }],
    });
    expect(names).toEqual({ zones: ['Camp A'], points: ['Spawn', 'Elder Maren Home'] });
  });

  it('tolerates missing arrays', () => {
    expect(contractNames({})).toEqual({ zones: [], points: [] });
  });
});

describe('namingProblems: the facts both the ops guards and the validation checks read', () => {
  const zone = (name) => ({ name, points: [] });
  const point = (name, kind = 'Marker') => ({ name, kind, x: 0, y: 0 });
  const rules = (model, opts) => namingProblems(model, opts).map((f) => `${f.rule}:${f.kind}${f.index}`);

  it('a clean contract has no problems (decorative kinds may repeat)', () => {
    const model = { zones: [zone('Camp A'), zone('Camp B')], points: [point('Spawn', 'Spawn'), point('Elder Maren Home', 'Home'), point('Tower', 'Tower'), point('Tower', 'Tower'), point('Gate')] };
    expect(namingProblems(model)).toEqual([]);
    expect(rules({ zones: [], points: [point('Tower', 'Tower'), point('Tower', 'Tower')] }, { decorativeKinds: [] })).toEqual(['duplicate:point0', 'duplicate:point1']);
  });

  it('empty and whitespace names', () => {
    const model = { zones: [zone(''), zone('  '), zone('Camp  A')], points: [{ kind: 'Marker' }, point(' Gate')] };
    expect(rules(model)).toEqual(['empty:zone0', 'empty:zone1', 'whitespace:zone2', 'empty:point0', 'whitespace:point1']);
  });

  it('duplicates list EVERY member (with the first index and the group size), zones before points, groups by name', () => {
    const model = { zones: [zone('B'), zone('A'), zone('B')], points: [point('X'), point('X'), point('X')] };
    const dups = namingProblems(model).filter((f) => f.rule === 'duplicate');
    expect(dups.map((f) => [f.kind, f.name, f.index, f.first, f.count])).toEqual([
      ['zone', 'B', 0, 0, 2], ['zone', 'B', 2, 0, 2],
      ['point', 'X', 0, 0, 3], ['point', 'X', 1, 0, 3], ['point', 'X', 2, 0, 3],
    ]);
  });

  it('Home points: wrong name for the kind, a home-like name with another kind, an untrimmed NPC part', () => {
    const model = { zones: [], points: [point('Maren', 'Home'), point('Elder Maren Home'), point('Maren  Home', 'Home'), point('Elder Maren Home', 'Home')] };
    expect(namingProblems(model).filter((f) => f.rule === 'home_pattern').map((f) => [f.index, f.reason])).toEqual([[0, 'bad-name'], [1, 'bad-kind'], [2, 'untrimmed']]);
  });

  it('Spawn variants (case, kind, name) and several points named Spawn', () => {
    const model = { zones: [], points: [point('Spawn', 'Spawn'), point('spawn', 'Marker'), point('Spawn', 'Marker'), point('Start', 'Spawn'), point(' Spawn ', 'Spawn')] };
    const variants = namingProblems(model).filter((f) => f.rule === 'spawn_variant').map((f) => [f.index, f.caseVariant, f.kindMismatch, f.nameMismatch]);
    expect(variants).toEqual([[1, true, false, false], [2, false, true, false], [3, false, false, true], [4, true, false, true]]);
    expect(namingProblems(model).filter((f) => f.rule === 'spawn_multiple').map((f) => [f.index, f.first, f.count])).toEqual([[0, 0, 2], [2, 0, 2]]);
    expect(namingProblems({ zones: [], points: [point('Spawn', 'Spawn')] })).toEqual([]);
  });

  it('a point that shares its name with a zone', () => {
    const model = { zones: [zone('Camp A'), zone('')], points: [point('Camp A'), point('Camp B')] };
    expect(rules(model)).toEqual(['empty:zone1', 'zone_point_clash:point0']);
  });
});

describe('nameLockKeys', () => {
  it('keys zones and points separately and ignores unnamed shapes', () => {
    const names = nameLockKeys({ zones: [{ name: 'Camp A' }, { name: '' }, {}], points: [{ name: 'Camp A' }, { name: 'Spawn' }, { name: 5 }] });
    expect([...names].sort()).toEqual(['point "Camp A"', 'point "Spawn"', 'zone "Camp A"']);
    expect(nameLockKeys({}).size).toBe(0);
  });
});

describe('Spawn / Home semantics', () => {
  it('findSpawn is the first point NAMED Spawn (the server ignores the kind)', () => {
    const model = { points: [{ name: 'Gate', kind: 'Spawn' }, { name: 'Spawn', kind: 'Marker', x: 1 }, { name: 'Spawn', kind: 'Spawn', x: 2 }] };
    expect(findSpawn(model)).toBe(model.points[1]);
    expect(findSpawn({ points: [{ name: 'spawn', kind: 'Spawn' }] })).toBeNull();
    expect(findSpawn({})).toBeNull();
  });

  it('isSpawnish accepts the name or the kind; isHomePoint the kind or an "<Npc> Home" name', () => {
    expect(isSpawnish({ name: 'Spawn', kind: 'Marker' })).toBe(true);
    expect(isSpawnish({ name: 'Gate', kind: 'Spawn' })).toBe(true);
    expect(isSpawnish({ name: 'Gate', kind: 'Marker' })).toBe(false);
    expect(isSpawnish(undefined)).toBe(false);
    expect(isHomePoint({ name: 'x', kind: 'Home' })).toBe(true);
    expect(isHomePoint({ name: 'Elder Maren Home', kind: 'Marker' })).toBe(true);
    expect(isHomePoint({ name: ' Home', kind: 'Marker' })).toBe(false);
    expect(isHomePoint({ name: 'Home Depot', kind: 'Marker' })).toBe(false);
  });
});
