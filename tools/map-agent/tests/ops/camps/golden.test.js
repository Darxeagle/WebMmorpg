// The golden fixture of the camp placer and the paint helpers on an Ashen-like territory (4000 x 4000 blob), through the REAL CLI: three biomes,
// a walled hamlet with a gate, a river, tors, Spawn and a Home, three camps (300-450 across, >= 600 apart centre to centre, >= 400 from the walls,
// cover <= 15%, distinct silhouettes, reachable) with ground paint, edge shading. validate --strict has no errors, applying twice is a byte-identical
// no-op, and a wall added ABOVE the batch later does not move the camps.

import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { setup, batchOf } from '../helpers.js';
import { parseMapText } from '../../../lib/doc/serialize.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { memberIds } from '../paint/helpers.js';
import { auditCamps, silhouetteDistanceOf } from './verify.js';

const TERRITORY = 'blob:4000x4000:seed=7';
const NAMES = ['Ashen Camp North', 'Ashen Camp East', 'Ashen Camp West'];

const ASHEN = [
  { op: 'colorZone.add', as: 'wash', name: 'Ground wash', shape: { type: 'territory' }, color: '#6f8a45' },
  // the hamlet stand-in: a ring wall around (0, 900) with a south gate, an Elder with a Home inside
  { op: 'polygon.add', as: 'hamlet-walls', kind: 'Wall', color: '#7b7468', shape: { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 900, w: 700, h: 560 }], b: [{ type: 'rect', cx: 0, cy: 900, w: 640, h: 500 }, { type: 'rect', cx: 0, cy: 1180, w: 120, h: 80 }] } },
  { op: 'polygon.add', as: 'river', kind: 'Water', color: '#35597a', shape: { type: 'strip', path: [[-1700, -300], [-800, -200], [200, -600], [1100, -300]], width: 160, smooth: true } },
  { op: 'polygon.add', as: 'tor-a', kind: 'Cliff', color: '#5b5750', shape: { type: 'blob', cx: -1100, cy: 700, rx: 220, ry: 160, roughness: 0.3, seed: 3 } },
  { op: 'polygon.add', as: 'tor-b', kind: 'Cliff', color: '#5b5750', shape: { type: 'blob', cx: 1200, cy: 1000, rx: 200, ry: 170, roughness: 0.3, seed: 4 } },
  { op: 'spawn.set', as: 'spawn', at: [0, 1380] },
  { op: 'home.set', as: 'maren-home', npc: 'Elder Maren', at: [0, 880] },
  {
    op: 'camp.place',
    as: 'camps',
    size: [300, 450],
    spacing: 600,
    edgeMargin: 320,
    camps: ['Ashen Camp North', { name: 'Ashen Camp East', dir: 'E' }, { name: 'Ashen Camp West', dir: 'W' }],
    avoid: [{ ref: '@hamlet-walls', margin: 400 }, { ref: '@river', margin: 150 }, { select: { kind: 'point' }, margin: 500 }],
    paint: { halo: { palette: ['#6f8a45', '#5a4d33'], width: 100 }, clearing: { palette: ['#5a4d33', '#7a5b36'], ragged: { amp: 6, scale: 50 } } },
    order: { above: '@wash' },
  },
  { op: 'paint.patches', as: 'meadow', name: 'Meadow {n}', area: { type: 'ellipse', cx: -700, cy: 700, rx: 1100, ry: 650 }, palette: ['#7d9a4d', '#759448', '#6c8a44', '#86a257'], accents: { count: 25, shift: 0.04, avoid: [{ class: 'zones', margin: 140 }] }, inset: 240, order: { above: '@wash' } },
  { op: 'paint.patches', as: 'dry-grass', name: 'Dry grass {n}', area: { type: 'ellipse', cx: 1100, cy: 300, rx: 800, ry: 600 }, palette: ['#9a9a55', '#8f8f4e', '#a3a35d'], accents: { count: 15, tone: 'lighter', avoid: [{ class: 'zones', margin: 140 }] }, inset: 240, order: { above: '@meadow' } },
  { op: 'paint.patches', as: 'forest', name: 'Forest floor {n}', area: { type: 'ellipse', cx: 600, cy: -800, rx: 1000, ry: 650 }, palette: ['#2f3a22', '#364529', '#2a361e'], accents: { count: 25, tone: 'darker', avoid: [{ class: 'zones', margin: 140 }] }, inset: 240, order: { above: '@dry-grass' } },
  { op: 'road.add', as: 'road', name: 'Gate road', path: [[0, 1180], [0, 1380]], width: 44, color: '#b59b6a' },
  { op: 'paint.rings', as: 'rim', name: 'Rim shade {n}', area: { type: 'territory' }, mode: 'rim', palette: ['#4a5e30', '#141a0e'], depth: 220, ragged: { amp: 14, scale: 100, seed: 3 } },
];

const batch = (ops) => batchOf(ops, { seed: 7, label: 'ashen golden' });
const zonePoints = (map, name) => JSON.stringify(map.zones.find((z) => z.name === name).points);

describe('golden: Ashen-like territory, camps and paint, through the CLI', () => {
  it('applies cleanly, validates strictly, audits clean, is a no-op the second time, and a wall above later leaves the camps alone', async () => {
    const t = await setup({ territory: TERRITORY, cliOpts: { maxInline: 50_000_000 } });

    // 1. apply: no error diagnostics, the camps and the paint exist
    const first = await t.apply(batch(ASHEN));
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level !== 'info'))).toBe(0);
    expect(first.envelope.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const campOp = first.envelope.result.ops.find((o) => o.op === 'camp.place');
    expect(campOp.summary).toMatch(/3 camp\(s\): 0 kept, 3 placed/);
    const map1 = t.readMap();
    expect(map1.zones.map((z) => z.name).sort()).toEqual([...NAMES].sort());
    expect(map1.colorZones.length).toBeGreaterThan(60);
    expect(map1.colorZones.length).toBeLessThan(400);

    // 2. validate --strict: no errors; no hidden or sliver colour zones either (the camps are made BEFORE the biomes, which avoid them and sit below their paint)
    const strict = await t.cli('validate', 'demo', '--strict');
    expect(strict.exitCode, JSON.stringify(strict.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    expect(strict.envelope.result.summary.errors).toBe(0);
    const ids = Object.keys(strict.envelope.result.summary.byCheck ?? {});
    expect(ids.filter((id) => /^(reach\.|zone\.|geom\.|schema\.|obst\.)/.test(id)), ids.join(',')).toEqual([]);

    // 3. every rule of the brief, recomputed from the saved map with the toolkit's own geometry
    const territory = Territory.fromSpec(TERRITORY);
    const model = parseMapText(fs.readFileSync(`${t.work}/map.json`, 'utf8')).model;
    const hamlet = memberIds(model, 'hamlet-walls');
    const river = memberIds(model, 'river');
    const { camps } = auditCamps(model, NAMES, {
      territory,
      edgeMargin: 320,
      avoid: [
        { name: 'the hamlet walls', pick: (o) => hamlet.has(o.id), margin: 400 },
        { name: 'the river', pick: (o) => river.has(o.id), margin: 150 },
      ],
    });
    // distinct silhouettes by family too
    expect(new Set(camps.map((c) => c.zone.family)).size).toBe(3);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(silhouetteDistanceOf(camps[i].ring, camps[j].ring)).toBeGreaterThanOrEqual(0.12);
    // Spawn >= 150 from the boundary, the Home inside the hamlet
    const spawn = model.points.find((p) => p.name === 'Spawn');
    expect(territory.distanceToBoundary(spawn)).toBeGreaterThanOrEqual(150);
    // ground: three biomes, camp paint, rim shading
    for (const tag of ['meadow', 'dry-grass', 'forest', 'rim', 'camps~ashen-camp-north~halo', 'camps~ashen-camp-north~clearing']) {
      expect(model.groups.some((g) => g.genTag === tag), tag).toBe(true);
    }
    expect(model.colorZones.filter((z) => z.role === 'rim').length).toBeGreaterThanOrEqual(8);

    // 4. applying the same batch again changes nothing: byte-identical
    const before = t.mapText();
    const second = await t.apply(batch(ASHEN));
    expect(second.exitCode).toBe(0);
    expect(second.envelope.result.changed).toBe(false);
    expect(t.mapText()).toBe(before);

    // 5. a wall ABOVE the camps, put right on the north camp: the camps do not move (the apply warns about the wall instead)
    const north = camps[0].c;
    const wall = { op: 'rect.add', as: 'late-wall', name: 'Late wall', cx: Math.round(north.x), cy: Math.round(north.y), w: 380, h: 60, color: '#777777', kind: 'Wall' };
    const withWall = [...ASHEN.slice(0, ASHEN.findIndex((o) => o.op === 'camp.place')), wall, ...ASHEN.slice(ASHEN.findIndex((o) => o.op === 'camp.place'))];
    const third = await t.apply(batch(withWall));
    expect(third.exitCode, JSON.stringify(third.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const map3 = t.readMap();
    for (const n of NAMES) expect(zonePoints(map3, n)).toBe(zonePoints(map1, n));
    expect(third.envelope.diagnostics.some((d) => d.code === 'OPS-175')).toBe(true);
    expect(third.envelope.result.ops.find((o) => o.op === 'camp.place').summary).toMatch(/3 kept, 0 placed/);
    // and the paint of the kept camps is where it was, too (same zone ids and geometry)
    const paintOf = (m) => JSON.stringify(m.colorZones.filter((z) => z.role === 'halo' || z.role === 'patch').map((z) => [z.id, z.points]));
    expect(paintOf(map3)).toBe(paintOf(map1));
  }, 120000);
});
