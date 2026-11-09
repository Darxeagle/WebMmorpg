// The structures part of the acceptance scenario "Ashen Hamlet", through the REAL commands (init, apply, validate, query, compile, preview): a walled hamlet of
// about 1000 across with a south-facing gate, a plaza, three named buildings (Elder Maren's House and Smith Torvin's Smithy with their entrances as NPC homes),
// a road from the gate to Spawn, on an irregular 4000 x 4000 territory. The golden batch of the whole scenario (rivers, camps, biomes) is written after the audit.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { makeCli } from '../../helpers/cli.js';
import { tempRoots } from '../../helpers/tmp.js';

const BATCH = {
  version: 1,
  map: 'ashen',
  label: 'ashen structures',
  seed: 7,
  ops: [
    { op: 'colorZone.add', as: 'ground', name: 'Ground wash', shape: { type: 'territory' }, color: '#6f8a45' },
    { op: 'spawn.set', as: 'spawn', at: [0, 1450] },
    {
      op: 'settlement.add',
      as: 'ashen',
      name: 'Ashen Hamlet',
      at: [0, 150],
      radius: 500,
      wall: { thickness: 25, color: '#7b7468', towers: { gates: true, size: 52 } },
      gates: [{ dir: 'S', width: 90 }],
      plaza: { r: 90, color: '#d8c398' },
      ground: { color: '#9c8a5e' },
      streets: { width: 70, color: '#b59b6a' },
      buildings: [{ name: "Elder Maren's House", size: 175 }, { name: "Torvin's Smithy", size: 175 }, { name: 'Ashen Longhouse', size: 175 }],
    },
    { op: 'road.add', as: 'gate-road', name: 'Spawn road', path: ['@Spawn', [0, 1000], '@Ashen Hamlet South Gate'], width: 60, color: '#b59b6a', smooth: true },
    { op: 'home.set', as: 'maren', npc: 'Elder Maren', at: "@Elder Maren's House Entrance" },
    { op: 'home.set', as: 'torvin', npc: 'Smith Torvin', at: "@Torvin's Smithy Entrance" },
  ],
};

async function build() {
  const dirs = tempRoots();
  const cli = await makeCli(dirs);
  const init = await cli('init', 'ashen', '--territory', 'blob:4000x4000:seed=7');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  const file = path.join(dirs.base, 'ashen.json');
  fs.writeFileSync(file, JSON.stringify(BATCH));
  const map = () => JSON.parse(fs.readFileSync(path.join(dirs.root, 'ashen', 'map.json'), 'utf8'));
  return { dirs, cli, file, map };
}

describe('Ashen Hamlet: the structures of the acceptance scenario, through the real commands', () => {
  it('applies cleanly, applying it again changes nothing, and the hamlet is what the brief says', async () => {
    const t = await build();
    const first = await t.cli('apply', 'ashen', t.file);
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    expect(first.envelope.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const settle = first.envelope.result.ops.find((o) => o.op === 'settlement.add');
    expect(settle.summary).toMatch(/3\/3 building\(s\)/);
    expect(settle.details.gates[0].name).toBe('Ashen Hamlet South Gate');
    const again = await t.cli('apply', 'ashen', t.file);
    expect(again.envelope.result.changed).toBe(false);

    const map = t.map();
    expect(map.points.map((p) => p.name).sort()).toEqual(
      [
        'Ashen Hamlet South Gate', 'Ashen Longhouse Entrance', 'Ashen Longhouse Interior', "Elder Maren's House Entrance", "Elder Maren's House Interior", 'Elder Maren Home',
        'Smith Torvin Home', 'Spawn', "Torvin's Smithy Entrance", "Torvin's Smithy Interior",
      ].sort(),
    );
    expect(map.zones).toHaveLength(0);
    const homes = map.points.filter((p) => p.kind === 'Home');
    expect(homes.map((h) => h.name).sort()).toEqual(['Elder Maren Home', 'Smith Torvin Home']);
    for (const h of homes) {
      const npc = h.name.replace(/ Home$/, '');
      const house = npc === 'Elder Maren' ? "Elder Maren's House" : "Torvin's Smithy";
      expect(map.points.find((p) => p.name === `${house} Entrance`)).toMatchObject({ x: h.x, y: h.y });
    }
    const wallXs = map.obstaclePolygons.flatMap((s) => s.points.map((p) => p.x));
    expect(Math.max(...wallXs) - Math.min(...wallXs)).toBeGreaterThan(850);
    expect(Math.max(...wallXs) - Math.min(...wallXs)).toBeLessThan(1150);
  });

  it('validate (full): no reach, sealed gap, narrow passage, geometry or territory finding; the cheap tail after apply was quiet', async () => {
    const t = await build();
    const applied = await t.cli('apply', 'ashen', t.file);
    expect(applied.envelope.diagnostics.filter((d) => d.code === 'OPS-117')).toEqual([]);
    const res = await t.cli('validate', 'ashen');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const findings = res.envelope.result.findings ?? [];
    const bad = findings.filter((f) => /^(reach\.|obst\.sealed_gap|geom\.|terr\.)/.test(f.id));
    expect(bad.map((f) => `${f.id}: ${f.message}`)).toEqual([]);
  });

  it('a player can walk from Spawn through the gate to every entrance (query path is reachable and not a detour)', async () => {
    const t = await build();
    await t.cli('apply', 'ashen', t.file);
    const map = t.map();
    const spawn = map.points.find((p) => p.name === 'Spawn');
    for (const name of ["Elder Maren's House Entrance", "Torvin's Smithy Entrance", 'Ashen Longhouse Entrance', "Elder Maren's House Interior", 'Ashen Hamlet South Gate']) {
      const target = map.points.find((p) => p.name === name);
      const res = await t.cli('query', 'ashen', 'path', `--x=${spawn.x}`, `--y=${spawn.y}`, `--x2=${target.x}`, `--y2=${target.y}`);
      expect(res.exitCode, name).toBe(0);
      expect(res.envelope.result.reachable, name).toBe(true);
      expect(res.envelope.result.detour ?? 1, name).toBeLessThan(2.5);
    }
  });

  it('compiles (server file, client file, baked obstacles) and renders a preview without any finding that says "will not appear"', async () => {
    const t = await build();
    await t.cli('apply', 'ashen', t.file);
    const compile = await t.cli('compile', 'ashen');
    expect(compile.exitCode, JSON.stringify(compile.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const preview = await t.cli('preview', 'ashen');
    expect(preview.exitCode, JSON.stringify(preview.envelope.diagnostics)).toBe(0);
    expect(preview.envelope.diagnostics.filter((d) => /will not appear|cannot be triangulated/.test(d.message))).toEqual([]);
  }, 120000);

  it('the tree is what query tags shows: the hamlet is one feature with parts, the buildings below houses', async () => {
    const t = await build();
    await t.cli('apply', 'ashen', t.file);
    const res = await t.cli('query', 'ashen', 'tags', '--like', 'ashen');
    expect(res.exitCode).toBe(0);
    const tags = res.envelope.result.tags.map((x) => x.tag);
    expect(tags).toEqual(expect.arrayContaining(['ashen', 'ashen~walls', 'ashen~gates', 'ashen~houses', 'ashen~houses~elder-marens-house']));
  });
});
