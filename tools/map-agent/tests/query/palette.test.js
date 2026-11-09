// `query <map> palette`: the public ground palette as an agent sees it ({ id, label, color, note, feather, edge, height, shade } per colour), what the palette is (a menu, not a rule),
// and how this map uses it (zones per colour). Nothing else of the palette file may show up in it.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup, batchOf } from '../ops/helpers.js';
import { writeFixturePalette, FIXTURE_JSON } from '../helpers/groundPalette.js';
import { QUERY_WHATS } from '../../lib/query/run.js';

const zone = (extra) => ({ op: 'colorZone.add', as: 'z', name: 'Z', shape: { type: 'rect', cx: 0, cy: 0, w: 200, h: 200 }, color: '#6f8a51', ...extra });
const ok = (res) => {
  expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
  return res.envelope.result;
};

async function withPalette(json) {
  const t = await setup();
  writeFixturePalette(t.dirs.shared, json);
  return t;
}

describe('query palette', () => {
  it('is one of the queries, and `materials` is not', () => {
    expect(QUERY_WHATS).toContain('palette');
    expect(QUERY_WHATS).not.toContain('materials');
  });

  it('lists { id, label, color, note, feather, edge, height, shade, zones } per colour in file order, the counts, and one line per colour', async () => {
    const t = await withPalette();
    const r = ok(await t.cli('query', 'demo', 'palette'));
    expect(r).toMatchObject({ what: 'palette', version: 1, counts: { colors: 6 }, usage: { colorZones: 0, withPaletteColor: 0, otherColor: 0, withRelief: 0 } });
    expect(r.colors.map((c) => c.id)).toEqual(['meadow', 'dry_grass', 'packed_earth', 'dirt_road', 'cobble', 'granite']);
    expect(r.colors[0]).toEqual({ id: 'meadow', label: 'Meadow', color: '#6f8a51', note: 'mid green: grass, lawns', feather: 96, edge: 0.38, height: null, shade: 'Soft, wide edge.', zones: 0 });
    expect(r.lines).toHaveLength(6);
    expect(r.lines[1]).toBe('dry_grass  Dry grass  #d4aa68  feather 96  edge 0.42  straw yellow: steppe, hay');
    expect(r.lines[3]).toBe('dirt_road  Dirt road  #c19667  feather 56  edge 1.0  light brown: roads and paths'); // a whole edge keeps one decimal
    expect(r.lines[2]).toContain('feather 0  edge 0.0  '); // 0 is a value
    // an entry without the edge fields: reported as absent, and no part of its line
    expect(r.colors[4]).toEqual({ id: 'cobble', label: 'Cobble', color: '#afa08a', note: 'warm grey: cobbled streets', feather: null, edge: null, height: null, shade: null, zones: 0 });
    expect(r.lines[4]).toBe('cobble  Cobble  #afa08a  warm grey: cobbled streets');
    // the recommended relief is shown on the line and in the colour (only when the palette gives one)
    expect(r.colors[5]).toMatchObject({ id: 'granite', height: 600, feather: 24, edge: 0.7 });
    expect(r.lines[5]).toBe('granite  Granite  #8c8f93  feather 24  edge 0.7  height 600  cool grey: rock, cliffs');
    expect(r.defaultsNote).toMatch(/^Optional per-zone fields/);
    expect(r.file).toBe(path.join(t.dirs.shared, 'ground_palette.json'));
  });

  it('says a zone is a polygon and a colour, that the palette is a menu, and where to set the colour', async () => {
    const t = await withPalette();
    const notes = ok(await t.cli('query', 'demo', 'palette')).notes.join('\n');
    expect(notes).toMatch(/polygon and a colour/);
    expect(notes).toMatch(/no materials/);
    expect(notes).toMatch(/menu/);
    expect(notes).toMatch(/shape\.set/);
    expect(notes).toMatch(/feather/);
    expect(notes).toMatch(/nearest palette colour/);
    expect(notes).toMatch(/OPTIONAL/);
    expect(notes).toMatch(/Relief/);
    expect(notes).toMatch(/zoneOrder/);
    for (const op of ['colorZone.add', 'road.add', 'road.route', 'paint.patches', 'paint.rings', 'scatter']) expect(notes, op).toContain(op);
  });

  it('counts the zones of this map that have exactly the colour of an entry (case and short form ignored), and the others', async () => {
    const t = await withPalette();
    ok(
      await t.apply(
        batchOf([
          zone({ as: 'a', name: 'A' }),
          zone({ as: 'b', name: 'B', color: '#6F8A51', shape: { type: 'rect', cx: 300, cy: 0, w: 100, h: 100 } }),
          zone({ as: 'c', name: 'C', color: '#c19667', shape: { type: 'rect', cx: 600, cy: 0, w: 100, h: 100 } }),
          zone({ as: 'd', name: 'D', color: '#223344', shape: { type: 'rect', cx: 900, cy: 0, w: 100, h: 100 } }),
          { op: 'road.add', as: 'r', name: 'R', path: [[0, 500], [300, 500]], width: 20, color: '#c19667' },
        ]),
      ),
    );
    const r = ok(await t.cli('query', 'demo', 'palette'));
    expect(r.colors.find((c) => c.id === 'meadow').zones).toBe(2);
    expect(r.colors.find((c) => c.id === 'dirt_road').zones).toBe(2); // a colour zone and a road
    expect(r.lines[0]).toContain('(2 zones here)');
    expect(r.usage).toEqual({ colorZones: 5, withPaletteColor: 4, otherColor: 1, withRelief: 0 });
  });

  it('defaultsNote is null when the file has no top-level note', async () => {
    const json = JSON.parse(JSON.stringify(FIXTURE_JSON));
    delete json.note;
    const t = await withPalette(json);
    expect(ok(await t.cli('query', 'demo', 'palette')).defaultsNote).toBeNull();
  });

  it('shows nothing of the file but the eight public fields and the note', async () => {
    const json = JSON.parse(JSON.stringify(FIXTURE_JSON));
    json.colors[0].secret = 'TOP-SECRET';
    json.hidden = 'TOP-SECRET';
    const t = await withPalette(json);
    const res = await t.cli('query', 'demo', 'palette');
    ok(res);
    expect(JSON.stringify(res.envelope)).not.toContain('TOP-SECRET');
  });

  it('QRY-005 when the palette is invalid, naming the file and where the toolkit looks', async () => {
    const t = await withPalette();
    fs.writeFileSync(path.join(t.dirs.shared, 'ground_palette.json'), '{"version":2,"colors":[]}');
    const bad = await t.cli('query', 'demo', 'palette');
    expect(bad.exitCode).toBe(1);
    expect(bad.envelope.diagnostics[0]).toMatchObject({ code: 'QRY-005', level: 'error' });
    expect(bad.envelope.diagnostics[0].message).toMatch(/unsupported version 2/);
    expect(bad.envelope.diagnostics[0].hint).toMatch(/ground_palette\.json/);
    expect(bad.envelope.diagnostics[0].hint).toMatch(/MAP_AGENT_PALETTE/);
  });
});
