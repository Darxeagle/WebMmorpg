// lib/kernel/registryFile.js: the disk side both public registries (the ground palette, decor types) share. The two real registries are covered through their
// own suites (tests/ground/palette.test.js, tests/decor/registry.test.js); this pins the plumbing itself on a toy format, and that each registry names itself.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { makeRegistryFile, suggestIds, listIds } from '../lib/kernel/registryFile.js';
import { loadPalette } from '../lib/ground/palette.js';
import { loadDecorRegistry } from '../lib/decor/registry.js';
import { readQueryRegistry } from '../lib/query/registryRead.js';
import { AgentError } from '../lib/kernel/errors.js';
import { tempDir } from './helpers/tmp.js';

class ToyError extends Error {
  constructor(message, { reason, file }) {
    super(message);
    this.reason = reason;
    this.file = file;
  }
}
class Toy {
  constructor(json, source) {
    this.json = json;
    this.source = source;
  }
}
const toy = (defaultDir) =>
  makeRegistryFile({
    fileName: 'toy.json',
    envName: 'TOY_FILE',
    defaultDir,
    label: 'toy registry',
    parse: (json, { source }) => {
      if (json.ok !== true) throw new ToyError(`${source}: not ok`, { reason: 'invalid', file: source });
      return new Toy(json, source);
    },
    ErrorClass: ToyError,
    RegistryClass: Toy,
  });

describe('makeRegistryFile', () => {
  it('looks in env, then the shared dir (when the file is there), then the default dir', () => {
    const shared = tempDir();
    const dflt = tempDir();
    const reg = toy(dflt);
    expect(reg.pathFor({ shared, env: {} })).toEqual({ file: path.join(dflt, 'toy.json'), via: 'repo' });
    fs.writeFileSync(path.join(shared, 'toy.json'), '{"ok":true}');
    expect(reg.pathFor({ shared, env: {} })).toEqual({ file: path.join(shared, 'toy.json'), via: 'shared' });
    expect(reg.pathFor({ shared, env: { TOY_FILE: 'x/t.json' }, cwd: shared })).toEqual({ file: path.resolve(shared, 'x/t.json'), via: 'env' });
    expect(reg.forContext({ shared, env: {}, cwd: shared })).toBe(path.join(shared, 'toy.json'));
  });

  it('parses an unchanged file once, drops the cache on demand, and reads an edited file again', () => {
    const dir = tempDir();
    const file = path.join(dir, 'toy.json');
    fs.writeFileSync(file, '{"ok":true,"n":1}');
    const reg = toy(dir);
    const a = reg.load(file);
    expect(reg.load(file)).toBe(a);
    reg.clearCache();
    expect(reg.load(file)).not.toBe(a);
    const b = reg.load(file);
    fs.writeFileSync(file, '{"ok":true,"n":22}');
    expect(reg.load(file)).not.toBe(b);
  });

  it('names itself in the messages and gives every failure a reason', () => {
    const dir = tempDir();
    const reg = toy(dir);
    const fail = (file) => {
      try {
        reg.load(file);
      } catch (err) {
        expect(err).toBeInstanceOf(ToyError);
        return err;
      }
      throw new Error('expected an error');
    };
    const missing = fail(path.join(dir, 'none.json'));
    expect(missing.reason).toBe('missing');
    expect(missing.message).toContain('the toy registry');
    expect(fail(dir).reason).toBe('unreadable');
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{ nope');
    expect(fail(bad).reason).toBe('invalid');
    fs.writeFileSync(bad, '{"ok":false}');
    expect(fail(bad).message).toContain('not ok');
  });

  it('resolve passes a registry through, loads a path, and falls back to the default place', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'toy.json'), '{"ok":true}');
    const reg = toy(dir);
    const given = new Toy({}, 'x');
    expect(reg.resolve(given)).toBe(given);
    expect(reg.resolve(path.join(dir, 'toy.json'))).toBeInstanceOf(Toy);
    expect(reg.resolve(undefined, { env: {} })).toBeInstanceOf(Toy);
  });

  it('each real registry says which one it is', () => {
    const dir = tempDir();
    expect(() => loadPalette(path.join(dir, 'none.json'))).toThrow(/the ground palette .* does not exist/);
    expect(() => loadDecorRegistry(path.join(dir, 'none.json'))).toThrow(/the decor registry .* does not exist/);
  });
});

describe('suggestIds', () => {
  const groups = [
    { id: 'farm', items: [{ id: 'haystack', label: 'Haystack' }, { id: 'hay_bales', label: 'Hay bales' }] },
    { id: 'firewood', items: [{ id: 'log_pile', label: 'Log pile' }] },
  ];

  it('offers a group, near spellings, containing ids and labels; never the typed text itself', () => {
    expect(suggestIds('farm', groups)).toEqual(['haystack', 'hay_bales']);
    expect(suggestIds('haystak', groups)[0]).toBe('haystack');
    expect(suggestIds('Hay-Bales', groups)).toContain('hay_bales');
    expect(suggestIds('bale', groups)).toContain('hay_bales');
    expect(suggestIds('log', groups)).toContain('log_pile');
    expect(suggestIds('haystack', groups)).not.toContain('haystack');
  });

  it('gives nothing for text that is empty or not text, and honours the limit', () => {
    expect(suggestIds('', groups)).toEqual([]);
    expect(suggestIds(42, groups)).toEqual([]);
    expect(suggestIds('zzzzzz', groups)).toEqual([]);
    expect(suggestIds('farm', groups, { limit: 1 })).toEqual(['haystack']);
  });

  it('`also` adds ids for the normalised text, after the others and inside the limit', () => {
    const also = (text) => (text === 'big_hay' ? ['log_pile'] : []);
    expect(suggestIds('Big Hay', groups, { also })).toContain('log_pile');
    expect(suggestIds('Big Hay', groups, { also }).at(-1)).toBe('log_pile');
    expect(suggestIds('Big Hay', groups, { also, limit: 1 })).toHaveLength(1);
  });
});

describe('listIds', () => {
  it('lists short lists whole and long ones with a count', () => {
    expect(listIds(['a', 'b'])).toBe('a, b');
    expect(listIds(['a', 'b', 'c', 'd'], 2)).toBe('a, b, ... (4 in all)');
  });
});

describe('readQueryRegistry', () => {
  const info = { ErrorClass: ToyError, code: 'QRY-005', fileName: 'toy.json', hint: 'look here' };

  it('returns what read returns', () => {
    expect(readQueryRegistry(() => 7, info)).toBe(7);
  });

  it("turns the registry's own error into the query diagnostic, and lets any other error through", () => {
    let caught;
    try {
      readQueryRegistry(() => {
        throw new ToyError('the toy.json is bad', { reason: 'invalid', file: 'toy.json' });
      }, info);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AgentError);
    expect(caught.code).toBe('QRY-005');
    expect(caught.hint).toBe('look here');
    expect(() => readQueryRegistry(() => { throw new TypeError('bug'); }, info)).toThrow(TypeError);
  });
});
