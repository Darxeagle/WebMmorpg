import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapModel } from '../lib/bridge/editorBridge.js';
import { MapDocument, HISTORY_LIMIT } from '../lib/doc/MapDocument.js';
import { parseMapText, serializeMap, canonicalize, MODEL_KEYS } from '../lib/doc/serialize.js';
import { sha256Hex } from '../lib/kernel/hash.js';
import { AgentError } from '../lib/kernel/errors.js';
import { tempDir } from './helpers/tmp.js';
import { demoModel } from './helpers/models.js';

const REAL_MAP = new URL('../../../shared/maps/hearthfield/hearthfield.json', import.meta.url);

function newDoc(opts = {}) {
  const dir = path.join(tempDir(), 'demo');
  return { dir, doc: MapDocument.create(dir, { model: opts.model ?? demoModel(), historyLimit: opts.historyLimit }) };
}

function strayTemps(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((n) => String(n).endsWith('.tmp'));
}

function code(fn) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AgentError);
    return e.code;
  }
  return null;
}

describe('serialisation is byte-compatible with the editor', () => {
  it.skipIf(!fs.existsSync(REAL_MAP))('the real hearthfield.json round-trips byte-identically (EOL-normalised, read-only)', () => {
    const raw = fs.readFileSync(REAL_MAP, 'utf8');
    const text = raw.replace(/\r\n/g, '\n');
    const { model, extras } = parseMapText(text);
    expect(extras).toEqual({});
    expect(serializeMap(model, extras)).toBe(text);
    expect(canonicalize(model, extras).changed).toBe(false);
  });

  it('writes 2-space JSON without a trailing newline, exactly like MapIO.save', () => {
    const model = demoModel();
    expect(serializeMap(model)).toBe(JSON.stringify(model.toJSON(), null, 2));
    expect(serializeMap(model).endsWith('\n')).toBe(false);
  });

  it('MODEL_KEYS lists what MapModel.toJSON emits', () => {
    // `decor` and `look` are written only when the map has some, so the keys are those of a model that has both; a model without them writes the same keys minus those two
    const withBoth = Object.assign(new MapModel(), { decor: [{ id: 'd', type: 'bush', x: 0, y: 0 }], look: 'parchment' });
    expect(MODEL_KEYS).toEqual(Object.keys(withBoth.toJSON()));
    expect(MODEL_KEYS.filter((k) => k !== 'decor' && k !== 'look')).toEqual(Object.keys(new MapModel().toJSON()));
    expect(MODEL_KEYS).toContain('decor');
    expect(MODEL_KEYS).toContain('look');
  });

  it('look is a model key, not an extra: it is written once, in a stable place, and a map without it serialises as before', () => {
    const plain = demoModel();
    const plainText = serializeMap(plain);
    expect(plainText).not.toContain('"look"');
    expect(Object.keys(JSON.parse(plainText))).toEqual(Object.keys(plain.toJSON()));
    expect(canonicalize(plain, {}).changed).toBe(false);

    const looked = demoModel();
    looked.look = 'parchment';
    const text = serializeMap(looked);
    expect(text.match(/"look"/g)).toHaveLength(1);
    expect(Object.keys(JSON.parse(text)).slice(0, 3)).toEqual(['mapId', 'name', 'look']);
    const parsed = parseMapText(text);
    expect(parsed.model.look).toBe('parchment');
    expect(parsed.extras).toEqual({});
    expect(serializeMap(parsed.model, parsed.extras)).toBe(text);
    expect(canonicalize(parsed.model, parsed.extras).changed).toBe(false);
    // removing it brings back the old bytes
    parsed.model.look = '';
    expect(serializeMap(parsed.model, parsed.extras)).toBe(serializeMap(Object.assign(demoModel(), { mapId: parsed.model.mapId })));
    expect(sha256Hex(text)).not.toBe(sha256Hex(plainText)); // a changed look is a changed map hash: the compile goes stale
  });

  it('keeps unknown top-level keys (MapModel itself would drop them)', () => {
    const raw = JSON.parse(serializeMap(demoModel()));
    raw.macro = { tint: '#223344', layers: [1, 2, 3] };
    raw.zzProbe = 'survives';
    expect(MapModel.fromJSON(raw).toJSON()).not.toHaveProperty('zzProbe'); // the quirk we neutralise
    const { model, extras } = parseMapText(JSON.stringify(raw));
    expect(extras).toEqual({ macro: { tint: '#223344', layers: [1, 2, 3] }, zzProbe: 'survives' });
    const out = JSON.parse(serializeMap(model, extras));
    expect(out.macro).toEqual(raw.macro);
    expect(out.zzProbe).toBe('survives');
  });

  it('an extras key that collides with a model key never overrides the model', () => {
    const model = demoModel();
    expect(JSON.parse(serializeMap(model, { name: 'HIJACK' })).name).toBe('Demo');
  });

  it('ignores a UTF-8 BOM and rejects non-map input with DOC-004', () => {
    const text = serializeMap(demoModel());
    expect(parseMapText(`﻿${text}`).model.mapId).toBe('demo');
    expect(code(() => parseMapText('{ nope'))).toBe('DOC-004');
    expect(code(() => parseMapText('[1,2]'))).toBe('DOC-004');
    expect(code(() => parseMapText('{"obstacleRects": 5}'))).toBe('DOC-004');
  });
});

describe('unknown fields survive load -> commit -> reload', () => {
  function richModel() {
    const model = demoModel();
    model.addColorZone([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], '#336655').shade = 'grass';
    model.addRoad([{ x: 0, y: 0 }, { x: 300, y: 50 }, { x: 600, y: 0 }], 40, '#aa8855').shade = 'dirt';
    const poly = model.addPolygon([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]);
    poly.tag = 'cliff';
    return model;
  }

  it('colorZone extra field, road field, polygon-vertex extras and top-level keys', () => {
    const { dir, doc } = newDoc({ model: richModel() });
    doc.model.obstaclePolygons[0].points[1].z = 7; // vertex extra (MapModel's roundPoint would drop it)
    doc.model.colorZones[0].points[2].tint = '#abcdef';
    doc.extras.macro = { a: 1 };
    doc.commit('rich');

    const back = MapDocument.load(dir);
    expect(back.model.colorZones[0].shade).toBe('grass');
    const road = back.model.colorZones[1];
    expect(road.shade).toBe('dirt');
    expect(road.road.width).toBe(40);
    expect(road.road.path).toHaveLength(3);
    expect(back.model.kindOf(road.id)).toBe('road');
    expect(back.model.obstaclePolygons[0].tag).toBe('cliff');
    expect(back.model.obstaclePolygons[0].points[1].z).toBe(7);
    expect(back.model.colorZones[0].points[2].tint).toBe('#abcdef');
    expect(back.extras.macro).toEqual({ a: 1 });
    expect(back.text).toBe(doc.text);
    // and again: reload -> commit changes nothing
    expect(back.commit('noop').changed).toBe(false);
  });

  it('a road drawn by addRoad (float strip vertices) is canonicalised to a fixed point', () => {
    const model = demoModel();
    model.addRoad([{ x: 0, y: 0 }, { x: 333, y: 71 }, { x: 700, y: -20 }], 37, '#aa8855');
    expect(model.colorZones[0].points.some((p) => !Number.isInteger(p.x) || !Number.isInteger(p.y))).toBe(true);
    const { doc } = newDoc({ model });
    expect(doc.model.colorZones[0].points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true); // create() committed the canonical form in place
    const reparsed = parseMapText(doc.text);
    expect(serializeMap(reparsed.model, reparsed.extras)).toBe(doc.text);
  });
});

describe('ground materials are gone', () => {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const oldSource = () => JSON.stringify({
    mapId: 'old',
    name: 'Old',
    obstacleRects: [{ id: 'r', name: 'Wall', centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0, material: 'oak' }],
    colorZones: [
      { id: 'z1', name: 'Meadow', color: '#6f8a51', material: 'meadow', points: square },
      { id: 'z2', name: 'Road', color: '#c19667', material: 'dirt_road', points: square, road: { path: [{ x: 0, y: 0 }, { x: 10, y: 10 }], width: 4 } },
      { id: 'z3', name: 'Flat', color: '#222222', material: 'none', points: square },
    ],
  });

  it('a stale `material` on colour zones and roads is dropped when a source is read; other shapes keep their inert fields', () => {
    const { model } = parseMapText(oldSource());
    expect(model.colorZones.map((z) => 'material' in z)).toEqual([false, false, false]);
    expect(model.colorZones.map((z) => z.color)).toEqual(['#6f8a51', '#c19667', '#222222']);
    expect(model.colorZones[1].road.width).toBe(4);
    expect(model.obstacleRects[0].material).toBe('oak');
  });

  it('writing the model back (a republish) leaves no material on any ground zone', () => {
    const { model, extras } = parseMapText(oldSource());
    const again = parseMapText(serializeMap(model, extras));
    expect(JSON.stringify(again.model.colorZones)).not.toContain('material');
  });
});

describe('MapDocument.create / load', () => {
  it('creates the full working-copy layout with rev 1 and a matching hash', () => {
    const { dir, doc } = newDoc();
    for (const name of ['map.json', 'meta.json', 'journal.jsonl']) expect(fs.existsSync(path.join(dir, name)), name).toBe(true);
    for (const name of ['history', 'out', 'preview', 'backups']) expect(fs.statSync(path.join(dir, name)).isDirectory(), name).toBe(true);
    expect(doc.rev).toBe(1);
    expect(doc.id).toBe('demo');
    expect(doc.hash).toBe(sha256Hex(fs.readFileSync(path.join(dir, 'map.json'))));
    expect(fs.existsSync(path.join(dir, 'history', `${doc.hash}.json.gz`))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.lock'))).toBe(false);
    expect(strayTemps(dir)).toEqual([]);
    expect(doc.canUndo).toBe(false);
    expect(doc.canRedo).toBe(false);
  });

  it('refuses to create over an existing working copy (DOC-003)', () => {
    const { dir } = newDoc();
    expect(code(() => MapDocument.create(dir, { model: demoModel() }))).toBe('DOC-003');
  });

  it('load returns the same state; missing copy is DOC-001; damaged files are DOC-004', () => {
    const { dir, doc } = newDoc();
    const back = MapDocument.load(dir);
    expect(back.rev).toBe(doc.rev);
    expect(back.hash).toBe(doc.hash);
    expect(back.externalEdit).toBe(false);
    expect(code(() => MapDocument.load(path.join(tempDir(), 'nope')))).toBe('DOC-001');

    fs.writeFileSync(path.join(dir, 'meta.json'), '{ broken');
    expect(code(() => MapDocument.load(dir))).toBe('DOC-004');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ version: 99, timeline: [], cursor: 0 }));
    expect(code(() => MapDocument.load(dir))).toBe('DOC-004');
    fs.rmSync(path.join(dir, 'meta.json'));
    expect(code(() => MapDocument.load(dir))).toBe('DOC-004');
  });

  it('map.json that is not a valid map is DOC-004', () => {
    const { dir } = newDoc();
    fs.writeFileSync(path.join(dir, 'map.json'), '{ nope');
    expect(code(() => MapDocument.load(dir))).toBe('DOC-004');
  });
});

describe('commit', () => {
  it('writes map.json, a snapshot, a journal line and bumps rev; unchanged state writes nothing', () => {
    const { dir, doc } = newDoc();
    const journalBefore = fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).length;

    const same = doc.commit('nothing');
    expect(same).toMatchObject({ changed: false, rev: 1 });
    expect(fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean)).toHaveLength(journalBefore);

    doc.model.addPoint({ x: 5, y: 5 }, 'Guard Post', 'Guard');
    const res = doc.commit('add guard post');
    expect(res).toMatchObject({ changed: true, rev: 2 });
    expect(res.hash).toBe(doc.hash);
    expect(fs.readFileSync(path.join(dir, 'map.json'), 'utf8')).toBe(doc.text);
    expect(fs.existsSync(path.join(dir, 'history', `${res.hash}.json.gz`))).toBe(true);
    const journal = doc.readJournal();
    expect(journal.at(-1)).toMatchObject({ kind: 'commit', label: 'add guard post', rev: 2, hash: res.hash });
    expect(journal.at(-1).parent).toBe(journal.at(-2).hash);
    expect(MapDocument.load(dir).rev).toBe(2);
    expect(strayTemps(dir)).toEqual([]);
  });

  it('journal sequence numbers strictly increase; journal events do not bump rev', () => {
    const { doc } = newDoc();
    doc.model.addPoint({ x: 1, y: 1 }, 'A', 'K');
    doc.commit('a');
    doc.journalEvent('note', 'something happened', { x: 1 });
    doc.model.addPoint({ x: 2, y: 2 }, 'B', 'K');
    doc.commit('b');
    const seqs = doc.readJournal().map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(doc.rev).toBe(3);
    expect(doc.readJournal().find((e) => e.kind === 'note')).toMatchObject({ x: 1, rev: 2 });
  });

  it('setMeta merges, deletes with null and protects reserved keys', () => {
    const { dir, doc } = newDoc();
    doc.setMeta({ published: { sha256: 'abc', rev: 1, at: 'now' } });
    expect(MapDocument.load(dir).meta.published.sha256).toBe('abc');
    doc.setMeta({ published: null });
    expect(MapDocument.load(dir).meta.published).toBeUndefined();
    expect(() => doc.setMeta({ rev: 99 })).toThrow(/reserved/);
  });

  it('history() marks the current state-changing entry', () => {
    const { doc } = newDoc();
    doc.model.addPoint({ x: 1, y: 1 }, 'A', 'K');
    doc.commit('a');
    const h = doc.history();
    expect(h.entries.filter((e) => e.current)).toHaveLength(1);
    expect(h.entries.find((e) => e.current).label).toBe('a');
    expect(h.timeline.filter((t) => t.current)).toHaveLength(1);
    expect(h).toMatchObject({ canUndo: true, canRedo: false, rev: 2 });
    expect(doc.history({ limit: 1 }).entries).toHaveLength(1);
  });
});

describe('undo / redo', () => {
  function states() {
    const { dir, doc } = newDoc();
    const hashes = [doc.hash];
    for (const name of ['B', 'C']) {
      doc.model.addPoint({ x: 1, y: 1 }, name, 'K');
      doc.commit(`add ${name}`);
      hashes.push(doc.hash);
    }
    return { dir, doc, hashes };
  }
  const names = (doc) => doc.model.points.map((p) => p.name);

  it('walks back and forward through the states; hash returns to the old value, rev keeps growing', () => {
    const { doc, hashes } = states();
    expect(doc.rev).toBe(3);
    const u1 = doc.undo();
    expect(u1).toMatchObject({ label: 'add B', left: 'add C' });
    expect(names(doc)).toEqual(['Spawn', 'B']);
    expect(doc.hash).toBe(hashes[1]);
    expect(doc.rev).toBe(4); // a new revision number, old content hash
    doc.undo();
    expect(names(doc)).toEqual(['Spawn']);
    expect(doc.hash).toBe(hashes[0]);
    expect(doc.canUndo).toBe(false);
    expect(doc.canRedo).toBe(true);
    doc.redo();
    expect(names(doc)).toEqual(['Spawn', 'B']);
    doc.redo();
    expect(names(doc)).toEqual(['Spawn', 'B', 'C']);
    expect(doc.hash).toBe(hashes[2]);
    expect(doc.canRedo).toBe(false);
  });

  it('writes map.json and survives a reload (the cursor is persisted)', () => {
    const { dir, doc } = states();
    doc.undo();
    const back = MapDocument.load(dir);
    expect(names(back)).toEqual(['Spawn', 'B']);
    expect(back.canRedo).toBe(true);
    expect(back.externalEdit).toBe(false);
    back.redo();
    expect(names(back)).toEqual(['Spawn', 'B', 'C']);
  });

  it('undo(steps) goes back several states at once', () => {
    const { doc } = states();
    doc.undo(2);
    expect(names(doc)).toEqual(['Spawn']);
  });

  it('nothing to undo / redo are DOC-006 / DOC-007', () => {
    const { doc } = states();
    expect(code(() => doc.redo())).toBe('DOC-007');
    doc.undo(2);
    expect(code(() => doc.undo())).toBe('DOC-006');
    expect(code(() => doc.undo(5))).toBe('DOC-006');
    doc.redo(2);
    expect(code(() => doc.redo(1))).toBe('DOC-007');
  });

  it('a new commit after an undo drops the redo branch', () => {
    const { doc } = states();
    doc.undo();
    doc.model.addPoint({ x: 9, y: 9 }, 'D', 'K');
    doc.commit('add D');
    expect(doc.canRedo).toBe(false);
    expect(names(doc)).toEqual(['Spawn', 'B', 'D']);
    doc.undo();
    expect(names(doc)).toEqual(['Spawn', 'B']);
  });

  it('a state with a missing snapshot reports DOC-008', () => {
    const { dir, doc, hashes } = states();
    fs.rmSync(path.join(dir, 'history', `${hashes[1]}.json.gz`));
    expect(code(() => doc.undo())).toBe('DOC-008');
  });

  it('records undo/redo in the journal with parent hashes', () => {
    const { doc } = states();
    doc.undo();
    doc.redo();
    const kinds = doc.readJournal().map((e) => e.kind);
    expect(kinds.slice(-2)).toEqual(['undo', 'redo']);
  });
});

describe('external edits of map.json', () => {
  it('are detected on load; undo discards them, a commit adopts them', () => {
    const { dir, doc } = newDoc();
    const headHash = doc.hash;
    const edited = JSON.parse(doc.text);
    edited.name = 'Edited Outside';
    fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(edited, null, 2));

    const back = MapDocument.load(dir);
    expect(back.externalEdit).toBe(true);
    expect(back.canUndo).toBe(true);
    back.undo();
    expect(back.hash).toBe(headHash);
    expect(back.model.name).toBe('Demo');
    expect(back.externalEdit).toBe(false);

    fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(edited, null, 2));
    const again = MapDocument.load(dir);
    const res = again.commit('adopt external edit');
    expect(res.changed).toBe(true);
    expect(again.model.name).toBe('Edited Outside');
    expect(again.externalEdit).toBe(false);
  });
});

describe('history cap', () => {
  it('keeps at most 200 distinct states (the documented limit)', () => {
    expect(HISTORY_LIMIT).toBe(200);
  });

  it('with a limit of 5: oldest states and their snapshot files are dropped', () => {
    const { dir, doc } = newDoc({ historyLimit: 5 });
    for (let i = 1; i <= 8; i++) {
      doc.model.addPoint({ x: i, y: i }, `P${i}`, 'K');
      doc.commit(`add P${i}`);
    }
    expect(doc.meta.timeline).toHaveLength(5);
    expect(fs.readdirSync(path.join(dir, 'history'))).toHaveLength(5);
    doc.undo(4);
    expect(doc.model.points.map((p) => p.name)).toEqual(['Spawn', 'P1', 'P2', 'P3', 'P4']);
    expect(code(() => doc.undo())).toBe('DOC-006');
    doc.redo(4);
    expect(doc.model.points).toHaveLength(9);
  });

  it('snapshots are content-addressed: A -> B -> A stores two files and counts two distinct states', () => {
    const { dir, doc } = newDoc({ historyLimit: 2 });
    const a = doc.hash;
    doc.model.addPoint({ x: 1, y: 1 }, 'B', 'K');
    doc.commit('B');
    doc.model.points.pop(); // back to exactly the content of A
    const res = doc.commit('back to A');
    expect(res.changed).toBe(true); // the timeline head was B, so this is a change...
    expect(res.hash).toBe(a); // ...to a state we already have
    expect(fs.readdirSync(path.join(dir, 'history')).sort()).toHaveLength(2);
    expect(doc.meta.timeline.map((e) => e.hash)).toHaveLength(3); // 3 steps, 2 distinct: nothing trimmed
  });

  it('undo/redo cycles do not add snapshot files', () => {
    const { dir, doc } = newDoc();
    doc.model.addPoint({ x: 1, y: 1 }, 'B', 'K');
    doc.commit('B');
    const count = fs.readdirSync(path.join(dir, 'history')).length;
    for (let i = 0; i < 3; i++) {
      doc.undo();
      doc.redo();
    }
    expect(fs.readdirSync(path.join(dir, 'history'))).toHaveLength(count);
  });

  it('really caps at 200 distinct states after 205 commits', () => {
    const { dir, doc } = newDoc();
    for (let i = 1; i <= 205; i++) {
      doc.model.addPoint({ x: i, y: 0 }, `P${i}`, 'K');
      doc.commit(`add P${i}`);
    }
    expect(doc.meta.timeline).toHaveLength(200);
    expect(fs.readdirSync(path.join(dir, 'history'))).toHaveLength(200);
    expect(doc.canUndo).toBe(true);
    doc.undo(199);
    expect(doc.canUndo).toBe(false);
  }, 120_000);
});
