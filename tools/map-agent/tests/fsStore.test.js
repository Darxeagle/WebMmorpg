import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import * as fsx from '../lib/kernel/fsStore.js';
import { AgentError } from '../lib/kernel/errors.js';
import { tempDir } from './helpers/tmp.js';

function strayTemps(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((n) => String(n).endsWith('.tmp'));
}

describe('writeFileAtomic', () => {
  it('creates parent directories and writes the exact content (UTF-8, no BOM)', () => {
    const dir = tempDir();
    const file = path.join(dir, 'a', 'b', 'c.txt');
    fsx.writeFileAtomic(file, 'héllo');
    const bytes = fs.readFileSync(file);
    expect(bytes.toString('utf8')).toBe('héllo');
    expect(bytes[0]).not.toBe(0xef); // no BOM
  });

  it('replaces an existing file and leaves no temp file behind', () => {
    const dir = tempDir();
    const file = path.join(dir, 'x.json');
    fsx.writeFileAtomic(file, 'one');
    fsx.writeFileAtomic(file, 'two');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(strayTemps(dir)).toEqual([]);
  });

  it('accepts bytes', () => {
    const dir = tempDir();
    const file = path.join(dir, 'x.bin');
    fsx.writeFileAtomic(file, Buffer.from([1, 2, 3]));
    expect([...fs.readFileSync(file)]).toEqual([1, 2, 3]);
  });

  it('a failing write leaves the previous content untouched and cleans its temp file', () => {
    const dir = tempDir();
    const target = path.join(dir, 'occupied');
    fs.mkdirSync(target); // renaming a file over a directory fails on every platform
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
    expect(() => fsx.writeFileAtomic(target, 'new')).toThrow();
    expect(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('keep');
    expect(strayTemps(dir)).toEqual([]);
  });

  it('copyFileAtomic copies bytes', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'src.bin'), Buffer.from([9, 8, 7]));
    fsx.copyFileAtomic(path.join(dir, 'src.bin'), path.join(dir, 'sub', 'dst.bin'));
    expect([...fs.readFileSync(path.join(dir, 'sub', 'dst.bin'))]).toEqual([9, 8, 7]);
  });
});

describe('helpers', () => {
  it('appendLine appends newline-terminated lines and creates the file', () => {
    const dir = tempDir();
    const file = path.join(dir, 'sub', 'j.jsonl');
    fsx.appendLine(file, '{"a":1}');
    fsx.appendLine(file, '{"a":2}');
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}\n{"a":2}\n');
  });

  it('readTextIfExists / readBytesIfExists / listDir return null or [] for missing paths', () => {
    const dir = tempDir();
    expect(fsx.readTextIfExists(path.join(dir, 'nope'))).toBeNull();
    expect(fsx.readBytesIfExists(path.join(dir, 'nope'))).toBeNull();
    expect(fsx.listDir(path.join(dir, 'nope'))).toEqual([]);
  });
});

describe('locking', () => {
  it('creates and removes the lock file around the callback', () => {
    const dir = tempDir();
    const lock = path.join(dir, 'm', '.lock');
    let existedInside;
    const result = fsx.withLockSync(lock, () => {
      existedInside = fs.existsSync(lock);
      return 7;
    });
    expect(result).toBe(7);
    expect(existedInside).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('is re-entrant inside one call chain (no deadlock) and only the outermost call releases', () => {
    const lock = path.join(tempDir(), '.lock');
    fsx.withLockSync(lock, () => {
      fsx.withLockSync(lock, () => {});
      expect(fs.existsSync(lock)).toBe(true);
    });
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('releases the lock when the callback throws', () => {
    const lock = path.join(tempDir(), '.lock');
    expect(() => fsx.withLockSync(lock, () => { throw new Error('x'); })).toThrow('x');
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('a fresh lock held by someone else makes a waiter fail with DOC-005', () => {
    const lock = path.join(tempDir(), '.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: 1, at: Date.now(), token: 'other' }));
    let err;
    try {
      fsx.withLockSync(lock, () => {}, { waitMs: 80 });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AgentError);
    expect(err.code).toBe('DOC-005');
    expect(fs.existsSync(lock)).toBe(true); // not stolen
  });

  it('a lock older than the stale limit (60 s by default) is taken over', () => {
    expect(fsx.LOCK_STALE_MS).toBe(60_000);
    const lock = path.join(tempDir(), '.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: 1, at: 0, token: 'dead' }));
    const old = new Date(Date.now() - 61_000);
    fs.utimesSync(lock, old, old);
    let ran = false;
    fsx.withLockSync(lock, () => { ran = true; }, { waitMs: 500 });
    expect(ran).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('a lock 30 s old is NOT stale', () => {
    const lock = path.join(tempDir(), '.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: 1, at: 0, token: 'alive' }));
    const recent = new Date(Date.now() - 30_000);
    fs.utimesSync(lock, recent, recent);
    expect(() => fsx.withLockSync(lock, () => {}, { waitMs: 60 })).toThrow(AgentError);
  });

  it('does not delete a lock that was taken over by someone else while we held it', () => {
    const lock = path.join(tempDir(), '.lock');
    fsx.withLockSync(lock, () => {
      fs.writeFileSync(lock, JSON.stringify({ pid: 2, at: Date.now(), token: 'usurper' }));
    });
    expect(fs.existsSync(lock)).toBe(true);
    expect(JSON.parse(fs.readFileSync(lock, 'utf8')).token).toBe('usurper');
  });

  it('refuses an async callback in the sync API', () => {
    const lock = path.join(tempDir(), '.lock');
    expect(() => fsx.withLockSync(lock, async () => 1)).toThrow(TypeError);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('async withLock serialises concurrent tasks from different call chains', async () => {
    const lock = path.join(tempDir(), '.lock');
    const events = [];
    const task = (name) => fsx.withLock(lock, async () => {
      events.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 40));
      events.push(`${name}:end`);
    });
    await Promise.all([task('a'), task('b'), task('c')]);
    // never interleaved: every start is immediately followed by its own end
    for (let i = 0; i < events.length; i += 2) {
      expect(events[i].endsWith(':start')).toBe(true);
      expect(events[i + 1]).toBe(events[i].replace(':start', ':end'));
    }
    expect(events).toHaveLength(6);
  });

  it('async withLock is re-entrant with the sync API in the same chain', async () => {
    const lock = path.join(tempDir(), '.lock');
    await fsx.withLock(lock, async () => {
      await Promise.resolve();
      fsx.withLockSync(lock, () => {});
    });
    expect(fs.existsSync(lock)).toBe(false);
  });
});
