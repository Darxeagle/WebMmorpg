// The toolkit's side of the public decor registry (lib/decor/registry.js): where the file is looked for, the cached disk read, the errors, the suggestions and the
// bake key. The pure parse (shape rules, public fields only) is tested where it lives, in tools/map-editor/tests/decorRegistry.test.js.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  DecorRegistry,
  DecorRegistryError,
  ENV_DECOR,
  DECOR_REGISTRY_FILE,
  decorFilePath,
  decorFileForContext,
  loadDecorRegistry,
  clearDecorCache,
  resolveDecorRegistry,
  registryForModel,
  registryKey,
  hasDecor,
  suggestDecorTypes,
  listTypeIds,
  decorColor,
} from '../../lib/decor/registry.js';
import { DEFAULT_SHARED_DIR } from '../../lib/doc/paths.js';
import { tempDir } from '../helpers/tmp.js';
import { decorJson, fixtureDecor, writeDecorRegistry } from '../helpers/decorRegistry.js';

beforeEach(() => clearDecorCache());

describe('where the file is looked for', () => {
  it('env MAP_AGENT_DECOR wins, then <shared>/decor_registry.json when it is there, then the repo default', () => {
    const dir = tempDir();
    const inShared = writeDecorRegistry(dir);
    expect(DECOR_REGISTRY_FILE).toBe('decor_registry.json');
    expect(ENV_DECOR).toBe('MAP_AGENT_DECOR');
    expect(decorFilePath({ shared: dir, env: {} })).toEqual({ file: inShared, via: 'shared' });
    expect(decorFilePath({ shared: dir, env: { MAP_AGENT_DECOR: 'x/reg.json' }, cwd: dir })).toEqual({ file: path.resolve(dir, 'x/reg.json'), via: 'env' });
    expect(decorFilePath({ shared: tempDir(), env: {} })).toEqual({ file: path.join(DEFAULT_SHARED_DIR, 'decor_registry.json'), via: 'repo' });
    expect(decorFilePath({ env: {} }).via).toBe('repo');
  });

  it('decorFileForContext reads the shared dir, env and cwd of a command context', () => {
    const dir = tempDir();
    const file = writeDecorRegistry(dir);
    expect(decorFileForContext({ shared: dir, env: {}, cwd: dir })).toBe(file);
  });
});

describe('loadDecorRegistry', () => {
  it('reads and parses the file once while it is unchanged, again when it changes', () => {
    const dir = tempDir();
    const file = writeDecorRegistry(dir);
    const a = loadDecorRegistry(file);
    expect(a).toBeInstanceOf(DecorRegistry);
    expect(loadDecorRegistry(file)).toBe(a);
    const json = decorJson();
    json.groups[0].types[0].footprint = { shape: 'ellipse', rx: 20, ry: 10 };
    fs.writeFileSync(file, JSON.stringify(json, null, 2));
    const b = loadDecorRegistry(file);
    expect(b).not.toBe(a);
    expect(b.get('bush').footprint.rx).toBe(20);
  });

  it('a missing file, an unreadable one, invalid JSON and an invalid registry are DecorRegistryErrors with a reason', () => {
    const dir = tempDir();
    const reason = (file) => {
      try {
        loadDecorRegistry(file);
      } catch (err) {
        expect(err).toBeInstanceOf(DecorRegistryError);
        return err.reason;
      }
      throw new Error('expected an error');
    };
    expect(reason(path.join(dir, 'none.json'))).toBe('missing');
    expect(reason(dir)).toBe('unreadable');
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{ not json');
    expect(reason(bad)).toBe('invalid');
    fs.writeFileSync(bad, JSON.stringify({ version: 1, groups: [{ id: 'g', label: 'G', types: [{ id: 'x' }] }] }));
    expect(reason(bad)).toBe('invalid');
  });

  it('reads a file with a byte order mark', () => {
    const file = path.join(tempDir(), 'decor_registry.json');
    fs.writeFileSync(file, `﻿${JSON.stringify(decorJson())}`);
    expect(loadDecorRegistry(file).ids()).toContain('bush');
  });

  it('resolveDecorRegistry takes a registry, a file path, or nothing (the default place)', () => {
    const r = fixtureDecor();
    expect(resolveDecorRegistry(r)).toBe(r);
    const file = writeDecorRegistry(tempDir());
    expect(resolveDecorRegistry(file).ids()).toEqual(r.ids());
    expect(() => resolveDecorRegistry(undefined, { env: { MAP_AGENT_DECOR: path.join(tempDir(), 'none.json') } })).toThrow(DecorRegistryError); // nothing given: the default place, here an env file that is not there
    expect(resolveDecorRegistry(undefined, { env: { MAP_AGENT_DECOR: file } }).ids()).toEqual(r.ids());
  });
});

describe('registryForModel: only a map that has decor needs the registry', () => {
  it('a model without decor touches nothing (no disk read, no error)', () => {
    expect(registryForModel({ decor: [] }, path.join(tempDir(), 'no-such.json'))).toEqual({ registry: null, error: null });
    expect(registryForModel({}, undefined)).toEqual({ registry: null, error: null });
    expect(hasDecor({ decor: [{}] })).toBe(true);
    expect(hasDecor({ decor: [] })).toBe(false);
  });

  it('a model with decor gets the registry, or the error that says why there is none', () => {
    const file = writeDecorRegistry(tempDir());
    expect(registryForModel({ decor: [{}] }, file).registry.ids()).toContain('haystack');
    const missing = registryForModel({ decor: [{}] }, path.join(tempDir(), 'none.json'));
    expect(missing.registry).toBeNull();
    expect(missing.error).toBeInstanceOf(DecorRegistryError);
    expect(missing.error.reason).toBe('missing');
  });
});

describe('registryKey: what a bake cache keys on', () => {
  it('is empty without a registry; stable; changes with a footprint or a flag; ignores descriptions and colours', () => {
    expect(registryKey(null)).toBe('');
    const base = registryKey(fixtureDecor());
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    expect(registryKey(fixtureDecor())).toBe(base);
    const edit = (patch) => {
      const json = decorJson();
      Object.assign(json.groups[1].types[0], patch);
      return registryKey(fixtureDecor(json));
    };
    expect(edit({ description: 'Another one-line description of a haystack.', color: '#101010', label: 'Stack' })).toBe(base);
    expect(edit({ footprint: { shape: 'ellipse', rx: 33, ry: 16 } })).not.toBe(base);
    expect(edit({ passable: true })).not.toBe(base);
    expect(edit({ shootThrough: true })).not.toBe(base);
  });
});

describe('suggestDecorTypes', () => {
  const r = fixtureDecor();
  it('a group word gives its members; a typo gives the close id; a word in the label finds the type', () => {
    expect(suggestDecorTypes(r, 'farm')).toEqual(['haystack', 'hay_bales']);
    expect(suggestDecorTypes(r, 'firewood')).toEqual(['woodpile', 'log_pile']);
    expect(suggestDecorTypes(r, 'haystak')[0]).toBe('haystack');
    expect(suggestDecorTypes(r, 'Hay-Bales')).toContain('hay_bales');
    expect(suggestDecorTypes(r, 'log')).toContain('log_pile');
    expect(suggestDecorTypes(r, 'bale')).toContain('hay_bales');
  });
  it('nothing for a non-word, never the typed id itself, at most `limit`', () => {
    expect(suggestDecorTypes(r, '')).toEqual([]);
    expect(suggestDecorTypes(r, 42)).toEqual([]);
    expect(suggestDecorTypes(r, 'zzzzzz')).toEqual([]);
    expect(suggestDecorTypes(r, 'sign', { limit: 1 })).toHaveLength(1);
  });
  it('listTypeIds shortens a long list', () => {
    expect(listTypeIds(['a', 'b'])).toBe('a, b');
    expect(listTypeIds(Array.from({ length: 20 }, (_, i) => `t${i}`))).toMatch(/, \.\.\. \(20 in all\)$/);
  });
});

describe('decorColor', () => {
  it('is #rrggbb lower case: short forms expand, alpha goes, non-text is undefined', () => {
    expect(decorColor('#ABC')).toBe('#aabbcc');
    expect(decorColor('#C8A24A')).toBe('#c8a24a');
    expect(decorColor('#112233CC')).toBe('#112233');
    expect(decorColor(5)).toBeUndefined();
  });
});

// The registry the art track ships. The fixture registry used by the other tests never sees the real file; this block does, so a row that the client takes but the
// strict toolkit parser refuses (or a word that must stay hidden from agents) fails here and not in front of an agent. Skipped in a checkout without the file.
const REAL_REGISTRY = path.join(DEFAULT_SHARED_DIR, DECOR_REGISTRY_FILE);
describe.skipIf(!fs.existsSync(REAL_REGISTRY))('the real shared/maps/decor_registry.json', () => {
  const text = () => fs.readFileSync(REAL_REGISTRY, 'utf8');
  const rows = () => JSON.parse(text()).groups.flatMap((g) => g.types);
  const PUBLIC_KEYS = ['id', 'label', 'description', 'color', 'passable', 'shootThrough', 'footprint'];

  it('is a valid registry for the toolkit parser, and every row of the file reaches it', () => {
    const registry = loadDecorRegistry(REAL_REGISTRY);
    expect(rows().length).toBeGreaterThan(0);
    expect(registry.ids()).toEqual(rows().map((t) => t.id));
    expect(new Set(registry.ids()).size).toBe(registry.ids().length);
    // the types the Hearthfield migration and the tests of the other tracks rely on (10_contract.md section 7)
    for (const id of ['bush', 'haystack', 'hay_bales', 'signpost', 'signboard', 'woodpile', 'log_pile', 'great_oak']) expect(registry.has(id), id).toBe(true);
  });

  it('the Great Oak is the one public landmark tree: in the Trees group, its trunk blocks walking and shots, and its description says one per map', () => {
    const groups = JSON.parse(text()).groups;
    expect(groups.find((g) => g.id === 'tree').types.map((t) => t.id)).toEqual(['tree', 'great_oak']);
    const oak = rows().find((t) => t.id === 'great_oak');
    expect([oak.passable, oak.shootThrough]).toEqual([false, false]);
    expect(oak.footprint.shape).toBe('ellipse');
    expect(oak.footprint.rx, 'a trunk at the foot, not a crown').toBeLessThan(60);
    expect(oak.description).toMatch(/one per map/i);
  });

  it('every row has a description of at most 120 plain characters, boolean flags, a footprint, and nothing beyond the public keys', () => {
    for (const t of rows()) {
      expect(t.description.length, `${t.id} description length`).toBeLessThanOrEqual(120);
      expect(t.description, `${t.id} description is ASCII`).toMatch(/^[ -~]+$/);
      expect(typeof t.passable, `${t.id} passable`).toBe('boolean');
      expect(typeof t.shootThrough, `${t.id} shootThrough`).toBe('boolean');
      expect(['ellipse', 'rect'], `${t.id} footprint`).toContain(t.footprint?.shape);
      expect(Object.keys(t).filter((k) => !PUBLIC_KEYS.includes(k)), `${t.id} carries a key that is not public`).toEqual([]);
    }
  });

  it('says nothing about variations (hidden from agents): no such word, and no hidden look id, anywhere in the file', () => {
    expect(text()).not.toMatch(/variation/i);
    expect(text()).not.toMatch(/bush_dry/);
  });
});
