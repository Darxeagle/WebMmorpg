// lib/ground/palette.js: the PUBLIC ground palette (shared/maps/ground_palette.json, version 1: a flat list of { id, label, color, note, feather, edge, height?, shade } and a top-level note).

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { parsePalette, loadPalette, resolvePalette, paletteFilePath, clearPaletteCache, Palette, PaletteError, ENV_PALETTE, PALETTE_FILE_NAME } from '../../lib/ground/palette.js';
import { DEFAULT_SHARED_DIR } from '../../lib/doc/paths.js';
import { tempDir } from '../helpers/tmp.js';
import { FIXTURE_JSON, fixturePalette, writeFixturePalette } from '../helpers/groundPalette.js';

const clone = (json = FIXTURE_JSON) => JSON.parse(JSON.stringify(json));
const problem = (json) => {
  try {
    parsePalette(json, { source: 'p.json' });
  } catch (err) {
    expect(err).toBeInstanceOf(PaletteError);
    expect(err.reason).toBe('invalid');
    return err.message;
  }
  throw new Error('expected the palette to be refused');
};

describe('parsePalette', () => {
  it('reads the fixture: the colours in file order, lower-case #rrggbb, label, note and the edge tuning (null when the entry has none)', () => {
    const p = fixturePalette();
    expect(p).toBeInstanceOf(Palette);
    expect(p.version).toBe(1);
    expect(p.ids()).toEqual(['meadow', 'dry_grass', 'packed_earth', 'dirt_road', 'cobble', 'granite']);
    expect(p.get('meadow')).toEqual({ id: 'meadow', label: 'Meadow', color: '#6f8a51', note: 'mid green: grass, lawns', feather: 96, edge: 0.38, height: null, shade: 'Soft, wide edge.' });
    expect(p.get('packed_earth')).toMatchObject({ feather: 0, edge: 0 }); // 0 is a value, not an absence
    expect(p.get('cobble')).toEqual({ id: 'cobble', label: 'Cobble', color: '#afa08a', note: 'warm grey: cobbled streets', feather: null, edge: null, height: null, shade: null });
    expect(p.get('granite')).toMatchObject({ feather: 24, edge: 0.7, height: 600 });
    expect(p.note).toMatch(/^Optional per-zone fields/);
    expect(p.get('nope')).toBeUndefined();
  });

  it('normalises a short or upper-case colour and fills a missing label with the id and a missing note with nothing', () => {
    const p = parsePalette({ version: 1, colors: [{ id: 'a', color: '#ABC' }, { id: 'b', label: '  Bee ', color: '#AA00FF', note: ' x ' }] });
    expect(p.get('a')).toEqual({ id: 'a', label: 'a', color: '#aabbcc', note: '', feather: null, edge: null, height: null, shade: null });
    expect(p.get('b')).toEqual({ id: 'b', label: 'Bee', color: '#aa00ff', note: 'x', feather: null, edge: null, height: null, shade: null });
    expect(p.note).toBeNull(); // no top-level note in the file
  });

  it('copies exactly the eight public fields: nothing else a file carries gets through', () => {
    const json = clone();
    json.colors[0].secret = 'leak';
    json.extra = 1;
    const p = parsePalette(json);
    expect(Object.keys(p.colors[0])).toEqual(['id', 'label', 'color', 'note', 'feather', 'edge', 'height', 'shade']);
    expect(JSON.stringify(p)).not.toContain('leak');
  });

  it('accepts the edge tuning at its limits and an explicit null as absent; refuses a value that is there but wrong', () => {
    const ok = parsePalette({ version: 1, colors: [{ id: 'a', color: '#112233', feather: 255, edge: 1.2, shade: ' wide ' }, { id: 'b', color: '#113322', feather: null, edge: null, shade: null }] });
    expect(ok.get('a')).toMatchObject({ feather: 255, edge: 1.2, shade: 'wide' });
    expect(ok.get('b')).toMatchObject({ feather: null, edge: null, shade: null });
    const bad = (c) => problem({ version: 1, colors: [{ id: 'a', color: '#112233', ...c }] });
    expect(bad({ feather: 256 })).toContain('colors[0].feather: expected a number from 0 to 255 (px), got 256');
    expect(bad({ feather: '5' })).toContain('.feather: expected a number');
    expect(bad({ edge: 1.3 })).toContain('colors[0].edge: expected a number from 0 to 1.2, got 1.3');
    expect(bad({ edge: -0.1 })).toContain('.edge: expected a number');
    expect(bad({ height: 2001 })).toContain('colors[0].height: expected a number from -2000 to 2000 (cm), got 2001');
    expect(bad({ height: '5' })).toContain('.height: expected a number');
    expect(parsePalette({ version: 1, colors: [{ id: 'a', color: '#112233', height: -2000 }, { id: 'b', color: '#112233', height: 0 }, { id: 'c', color: '#112233', height: null }] }).colors.map((c) => c.height)).toEqual([-2000, 0, null]); // 0 is a value
    expect(bad({ shade: 5 })).toContain('.shade: expected a string');
    expect(problem({ version: 1, colors: [], note: 5 })).toMatch(/note: expected a string/);
  });

  it('refuses what is not a version 1 palette, naming the file and every problem (up to eight)', () => {
    expect(problem([])).toMatch(/^p\.json: expected an object/);
    expect(problem({ version: 2, colors: [] })).toMatch(/unsupported version 2/);
    expect(problem({ version: 1 })).toMatch(/colors: expected an array/);
    expect(problem({ version: 1, colors: [5] })).toMatch(/colors\[0\]: expected an object/);
    expect(problem({ version: 1, colors: [{ id: 'Bad Id', color: '#112233' }] })).toMatch(/colors\[0\]\.id: expected a lower-case id/);
    expect(problem({ version: 1, colors: [{ id: 'a', color: '#112233' }, { id: 'a', color: '#445566' }] })).toMatch(/colors\[1\]\.id: "a" is listed twice/);
    expect(problem({ version: 1, colors: [{ id: 'a', color: 'green' }] })).toMatch(/colors\[0\]\.color: expected a colour like "#6f8a51"/);
    const many = { version: 1, colors: Array.from({ length: 20 }, () => ({ id: 'X', color: '#112233' })) };
    expect(problem(many).split('; ')).toHaveLength(8);
  });
});

describe('the file', () => {
  it('loads a file, caches an unchanged one and says missing / invalid JSON with a reason', () => {
    const dir = tempDir();
    const file = writeFixturePalette(dir);
    clearPaletteCache();
    const a = loadPalette(file);
    expect(loadPalette(file)).toBe(a);
    expect(() => loadPalette(path.join(dir, 'none.json'))).toThrow(/the ground palette .* does not exist/);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{ nope');
    try {
      loadPalette(path.join(dir, 'bad.json'));
      throw new Error('expected a failure');
    } catch (err) {
      expect(err).toBeInstanceOf(PaletteError);
      expect(err.reason).toBe('invalid');
    }
  });

  it('is looked for in the env file, then the shared dir, then the repo', () => {
    const dir = tempDir();
    expect(paletteFilePath({ shared: dir, env: {} })).toEqual({ file: path.join(DEFAULT_SHARED_DIR, PALETTE_FILE_NAME), via: 'repo' }); // no file in the shared dir yet
    writeFixturePalette(dir);
    expect(paletteFilePath({ shared: dir, env: {} })).toEqual({ file: path.join(dir, PALETTE_FILE_NAME), via: 'shared' });
    expect(paletteFilePath({ shared: dir, env: { [ENV_PALETTE]: 'x/p.json' }, cwd: dir })).toEqual({ file: path.join(dir, 'x', 'p.json'), via: 'env' });
    expect(ENV_PALETTE).toBe('MAP_AGENT_PALETTE');
  });

  it('resolvePalette passes a Palette through and loads a path', () => {
    const p = fixturePalette();
    expect(resolvePalette(p)).toBe(p);
    const file = writeFixturePalette(tempDir());
    expect(resolvePalette(file)).toBeInstanceOf(Palette);
  });

  it('the real shared/maps/ground_palette.json is a valid palette of unique colours (read-only)', () => {
    const real = loadPalette(path.join(DEFAULT_SHARED_DIR, PALETTE_FILE_NAME));
    expect(real.colors.length).toBeGreaterThan(0);
    expect(new Set(real.colors.map((c) => c.color)).size).toBeGreaterThan(1);
    for (const c of real.colors) expect(c.note, c.id).not.toBe('');
    // the shipped file carries the edge tuning of every colour and the note about the defaults
    for (const c of real.colors) expect([typeof c.feather, typeof c.edge, typeof c.shade], c.id).toEqual(['number', 'number', 'string']);
    expect(real.note).toMatch(/feather/);
    expect(real.note).toMatch(/height/);
    expect(real.colors.every((c) => c.height === null || (c.height >= -2000 && c.height <= 2000)), 'heights in range').toBe(true);
    expect(real.colors.some((c) => c.height !== null && c.height < 0), 'a sunken colour (water)').toBe(true);
  });
});
