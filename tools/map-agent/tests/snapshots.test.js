// H4 (F16): history snapshots are gzip-compressed (`history/<sha256 of the text>.json.gz`), still content-addressed, deterministic, and the plain `<sha256>.json` files of
// older working copies are still read and upgraded in place by the next commit.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../lib/doc/MapDocument.js';
import { packSnapshot, readSnapshot, hasSnapshot, snapshotHashes, SNAPSHOT_NAME } from '../lib/doc/snapshots.js';
import { snapshotPath, legacySnapshotPath } from '../lib/doc/paths.js';
import { sha256Hex } from '../lib/kernel/hash.js';
import { AgentError } from '../lib/kernel/errors.js';
import { tempDir } from './helpers/tmp.js';
import { demoModel } from './helpers/models.js';

const newDoc = (opts = {}) => {
  const dir = path.join(tempDir(), 'demo');
  return { dir, doc: MapDocument.create(dir, { model: opts.model ?? demoModel(), historyLimit: opts.historyLimit }) };
};
const historyNames = (dir) => fs.readdirSync(path.join(dir, 'history')).sort();
/** A model with a few hundred colour zones: the kind of map the history is big for. */
const heavyModel = () => {
  const m = demoModel();
  for (let i = 0; i < 120; i++) {
    const cx = (i % 12) * 40;
    const cy = Math.floor(i / 12) * 40;
    m.addColorZone([{ x: cx, y: cy }, { x: cx + 30, y: cy }, { x: cx + 30, y: cy + 30 }, { x: cx, y: cy + 30 }], '#6f8a45');
  }
  return m;
};

describe('snapshots are compressed', () => {
  it('a commit writes <sha256>.json.gz only; it unzips to the map text, and the name is the hash of the UNCOMPRESSED text', () => {
    const { dir, doc } = newDoc();
    doc.model.addPoint({ x: 5, y: 5 }, 'B', 'K');
    const res = doc.commit('add B');
    expect(historyNames(dir)).toContain(`${res.hash}.json.gz`);
    expect(historyNames(dir).filter((n) => n.endsWith('.json'))).toEqual([]); // no plain copy
    expect(sha256Hex(zlib.gunzipSync(fs.readFileSync(snapshotPath(doc.paths, res.hash))))).toBe(res.hash);
    expect(readSnapshot(doc.paths, res.hash)).toBe(doc.text);
    expect(hasSnapshot(doc.paths, res.hash)).toBe(true);
    expect(hasSnapshot(doc.paths, 'f'.repeat(64))).toBe(false);
    expect(readSnapshot(doc.paths, 'f'.repeat(64))).toBeNull();
  });

  it('is deterministic: the same text gives the same bytes, in two working copies and when packed twice', () => {
    const a = newDoc();
    const b = newDoc();
    const bytes = (x) => fs.readFileSync(snapshotPath(x.doc.paths, x.doc.hash));
    expect(bytes(a).equals(bytes(b))).toBe(true);
    expect(packSnapshot(a.doc.text).equals(bytes(a))).toBe(true);
    expect(bytes(a)[4] + bytes(a)[5] + bytes(a)[6] + bytes(a)[7]).toBe(0); // the gzip header carries no timestamp
  });

  it('is much smaller: a map with many colour zones shrinks at least 3 times (the Ashen pilot: 27 MB -> 2.8 MB)', () => {
    const { dir, doc } = newDoc({ model: heavyModel() });
    const plain = Buffer.byteLength(doc.text);
    const packed = fs.statSync(path.join(dir, 'history', `${doc.hash}.json.gz`)).size;
    expect(plain).toBeGreaterThan(20000);
    expect(packed * 3).toBeLessThan(plain);
  });

  it('undo and redo restore the exact text through the compressed snapshots', () => {
    const { doc } = newDoc();
    const first = doc.text;
    doc.model.addPoint({ x: 5, y: 5 }, 'B', 'K');
    doc.commit('add B');
    const second = doc.text;
    doc.undo();
    expect(doc.text).toBe(first);
    doc.redo();
    expect(doc.text).toBe(second);
  });

  it('the history cap removes the snapshots of trimmed states; repeating a state adds no file', () => {
    const { dir, doc } = newDoc({ historyLimit: 3 });
    for (let i = 1; i <= 6; i++) {
      doc.model.addPoint({ x: i, y: 0 }, `P${i}`, 'K');
      doc.commit(`add P${i}`);
    }
    expect(historyNames(dir)).toHaveLength(3);
    expect(historyNames(dir).every((n) => SNAPSHOT_NAME.test(n))).toBe(true);
    expect(snapshotHashes(doc.paths).sort()).toEqual(doc.meta.timeline.map((e) => e.hash).sort());
  });

  it('a damaged snapshot is DOC-008 "unreadable", a missing one DOC-008 "missing"', () => {
    const { dir, doc } = newDoc();
    const first = doc.meta.timeline[0].hash;
    doc.model.addPoint({ x: 5, y: 5 }, 'B', 'K');
    doc.commit('add B');
    fs.writeFileSync(path.join(dir, 'history', `${first}.json.gz`), 'not gzip at all');
    let err;
    try {
      doc.undo();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AgentError);
    expect(err).toMatchObject({ code: 'DOC-008' });
    expect(err.message).toMatch(/unreadable/);
    fs.rmSync(path.join(dir, 'history', `${first}.json.gz`));
    try {
      doc.undo();
    } catch (e) {
      err = e;
    }
    expect(err.message).toMatch(/missing/);
  });
});

describe('plain snapshots of older working copies', () => {
  /** A working copy whose history is in the OLD format: every <hash>.json.gz replaced by the plain <hash>.json. */
  const legacyCopy = () => {
    const made = newDoc();
    const { doc } = made;
    for (let i = 1; i <= 3; i++) {
      doc.model.addPoint({ x: i, y: 0 }, `P${i}`, 'K');
      doc.commit(`add P${i}`);
    }
    for (const entry of doc.meta.timeline) {
      const text = readSnapshot(doc.paths, entry.hash);
      fs.rmSync(snapshotPath(doc.paths, entry.hash), { force: true });
      fs.writeFileSync(legacySnapshotPath(doc.paths, entry.hash), text);
    }
    return made;
  };

  it('are still read: undo goes back through them, and a loaded working copy does too', () => {
    const { dir, doc } = legacyCopy();
    expect(historyNames(dir).every((n) => n.endsWith('.json'))).toBe(true);
    const reloaded = MapDocument.load(dir);
    reloaded.undo(2);
    expect(reloaded.model.points.map((p) => p.name)).toEqual(['Spawn', 'P1']);
    expect(doc.meta.timeline).toHaveLength(4);
  });

  it('the next commit compresses them in place (one file per state, the plain ones removed) and nothing is lost', () => {
    const { dir } = legacyCopy();
    const doc = MapDocument.load(dir);
    doc.model.addPoint({ x: 9, y: 9 }, 'P9', 'K');
    doc.commit('add P9');
    expect(historyNames(dir)).toHaveLength(5);
    expect(historyNames(dir).every((n) => n.endsWith('.json.gz'))).toBe(true);
    doc.undo(4);
    expect(doc.model.points.map((p) => p.name)).toEqual(['Spawn']);
    doc.redo(4);
    expect(doc.model.points.map((p) => p.name)).toEqual(['Spawn', 'P1', 'P2', 'P3', 'P9']);
  });

  it('a state with both forms (a crash between writing and removing) reads the compressed one and is cleaned up by the next commit', () => {
    const { dir, doc } = newDoc();
    doc.model.addPoint({ x: 1, y: 0 }, 'B', 'K');
    doc.commit('add B');
    const first = doc.meta.timeline[0].hash;
    fs.writeFileSync(legacySnapshotPath(doc.paths, first), readSnapshot(doc.paths, first));
    expect(historyNames(dir).filter((n) => n.startsWith(first))).toHaveLength(2);
    doc.model.addPoint({ x: 2, y: 0 }, 'C', 'K');
    doc.commit('add C');
    expect(historyNames(dir).filter((n) => n.startsWith(first))).toEqual([`${first}.json.gz`]);
  });

  it('the trim of an old state removes the plain file of a trimmed state as well', () => {
    const { dir } = legacyCopy();
    const doc = MapDocument.load(dir, { historyLimit: 2 });
    doc.model.addPoint({ x: 9, y: 9 }, 'P9', 'K');
    doc.commit('add P9');
    expect(historyNames(dir)).toHaveLength(2);
    expect(historyNames(dir).every((n) => n.endsWith('.json.gz'))).toBe(true);
  });
});
