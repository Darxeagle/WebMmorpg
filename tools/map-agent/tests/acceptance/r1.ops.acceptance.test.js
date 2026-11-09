// R1 acceptance (ops track): a tiny map ("Hollow": ground wash, meadow patch, a road, rocks, two camps, Spawn, one
// Home, a gate with walls) built in TWO batches through the real CLI runner, re-applied (idempotent), edited with
// targeted ops, undone, and compiled. Grows towards "Ashen Hamlet" in later rounds.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { makeCli } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { sha256Hex } from '../../lib/kernel/hash.js';

const TERRAIN = {
  version: 1,
  map: 'hollow',
  label: 'terrain: ground, meadow, road, rocks, spawn',
  seed: 11,
  ops: [
    { op: 'colorZone.add', as: 'ground', name: 'Ground wash', shape: { type: 'territory' }, color: '#6f8a45' },
    { op: 'colorZone.add', as: 'meadow', name: 'Meadow', shape: { type: 'blob', cx: -500, cy: 300, rx: 700, ry: 420, roughness: 0.3 }, color: '#88aa55', extra: { shade: 'grass' } },
    { op: 'spawn.set', as: 'spawn', at: [0, 1100] },
    { op: 'road.add', as: 'road', name: 'Hollow road', path: ['@spawn', [150, 700], [-250, 350], [-600, 0]], width: 44, color: '#b59b6a', smooth: true },
    { op: 'polygon.add', as: 'rocks', name: 'Rock field', shape: { type: 'blob', cx: 650, cy: 250, rx: 180, ry: 120, roughness: 0.35 }, color: '#5b5750', kind: 'Cliff' },
    { op: 'shape.reorder', target: '@road', to: 'front' },
  ],
};

const GAMEPLAY = {
  version: 1,
  map: 'hollow',
  label: 'gameplay: camps, home, gate and walls',
  seed: 11,
  ops: [
    { op: 'zone.add', as: 'camp-a', name: 'Camp A', shape: { type: 'blob', cx: -600, cy: -100, r: 200, roughness: 0.25 } },
    { op: 'zone.add', as: 'camp-b', name: 'Camp B', shape: { type: 'blob', cx: 700, cy: -450, r: 220, roughness: 0.25 } },
    { op: 'home.set', as: 'elder-home', npc: 'Elder Maren', at: [250, 900] },
    { op: 'rect.add', as: 'wall-w', name: 'Wall W', cx: -140, cy: -700, w: 360, h: 30, rot: 0, color: '#7b7468', kind: 'Wall' },
    { op: 'rect.add', as: 'wall-e', name: 'Wall E', cx: 340, cy: -700, w: 360, h: 30, rot: 0, color: '#7b7468', kind: 'Wall' },
    { op: 'point.add', as: 'gate', name: 'North Gate', kind: 'Gate', at: [100, -700] },
    { op: 'shape.duplicate', as: 'tower-walls', target: ['@wall-w', '@wall-e'], count: 1, offset: { dx: 0, dy: -60 }, nameTemplate: '{name} {n}' },
  ],
};

async function build() {
  const dirs = tempRoots();
  const cli = await makeCli(dirs);
  expect((await cli('init', 'hollow', '--territory', 'blob:3200x2800:seed=11')).exitCode).toBe(0);
  const write = (name, batch) => {
    const file = path.join(dirs.base, name);
    fs.writeFileSync(file, JSON.stringify(batch));
    return file;
  };
  const files = { terrain: write('terrain.json', TERRAIN), gameplay: write('gameplay.json', GAMEPLAY) };
  const map = () => JSON.parse(fs.readFileSync(path.join(dirs.root, 'hollow', 'map.json'), 'utf8'));
  const mapText = () => fs.readFileSync(path.join(dirs.root, 'hollow', 'map.json'), 'utf8');
  return { dirs, cli, files, map, mapText };
}

describe('R1 acceptance: a tiny map in two batches', () => {
  it('builds Hollow, compiles it, and the compiled output matches the design', async () => {
    const t = await build();
    const one = await t.cli('apply', 'hollow', t.files.terrain);
    expect(one.exitCode, JSON.stringify(one.envelope.diagnostics)).toBe(0);
    expect(one.envelope.result.diff.counts).toMatchObject({ created: 5, changed: 0, deleted: 0 });
    const two = await t.cli('apply', 'hollow', t.files.gameplay);
    expect(two.exitCode, JSON.stringify(two.envelope.diagnostics)).toBe(0);
    expect(two.envelope.result.diff.counts).toMatchObject({ created: 8, changed: 0, deleted: 0 });
    expect(two.envelope.rev).toBe(3); // init + 2 applies = 2 undo steps

    const map = t.map();
    expect(map.zones.map((z) => z.name)).toEqual(['Camp A', 'Camp B']);
    expect(map.points.map((p) => p.name)).toEqual(['Spawn', 'Elder Maren Home', 'North Gate']);
    expect(map.colorZones.filter((z) => !z.road)).toHaveLength(2);
    expect(map.colorZones.at(-1).road.width).toBe(44); // shape.reorder put the road on top of the meadow
    expect(map.obstacleRects.map((r) => r.name)).toEqual(['Wall W', 'Wall E', 'Wall W 2', 'Wall E 2']); // copies of named shapes are named with nameTemplate (bug B3: obstacle copies used to keep the original name)
    expect(map.groups.map((g) => g.genTag)).toEqual(['ground', 'meadow', 'road', 'rocks', 'camp-a', 'camp-b', 'wall-w', 'wall-e', 'gate', 'tower-walls']);
    expect(map.colorZones.find((z) => z.name === 'Meadow').shade).toBe('grass');

    const compile = await t.cli('compile', 'hollow');
    expect(compile.exitCode, JSON.stringify(compile.envelope.diagnostics)).toBe(0);
    const stats = compile.envelope.result.stats;
    expect(stats).toMatchObject({ navMeshPadding: 10, zones: 2, points: 3, obstacles: 5 });
    expect(stats.walkable.polygons).toBeGreaterThanOrEqual(1);
    expect(stats.bakedObstacles).toBeGreaterThanOrEqual(1);
    const server = JSON.parse(fs.readFileSync(compile.envelope.result.outputs.server.path, 'utf8'));
    expect(server.features[0].properties.layer).toBe('walkable');
    const client = JSON.parse(fs.readFileSync(compile.envelope.result.outputs.client.path, 'utf8'));
    expect(client.ground.length).toBe(3); // wash, meadow, road
    const again = await t.cli('compile', 'hollow');
    expect(again.envelope.result.outputs.server.sha256).toBe(compile.envelope.result.outputs.server.sha256);
  });

  it('is idempotent and replayable: re-applying changes nothing, a second sandbox gives identical bytes', async () => {
    const a = await build();
    await a.cli('apply', 'hollow', a.files.terrain);
    await a.cli('apply', 'hollow', a.files.gameplay);
    const text = a.mapText();
    const again1 = await a.cli('apply', 'hollow', a.files.terrain);
    const again2 = await a.cli('apply', 'hollow', a.files.gameplay);
    for (const r of [again1, again2]) {
      expect(r.exitCode).toBe(0);
      expect(r.envelope.result.changed).toBe(false);
      expect(r.envelope.result.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    }
    expect(a.mapText()).toBe(text);
    expect(again2.envelope.rev).toBe(3);
    const b = await build();
    await b.cli('apply', 'hollow', b.files.terrain);
    await b.cli('apply', 'hollow', b.files.gameplay);
    expect(sha256Hex(b.mapText())).toBe(sha256Hex(text));
  });

  it('targeted edits on the user\'s request: move a camp, restyle the walls, delete a feature; one undo step each; compile stays valid', async () => {
    const t = await build();
    await t.cli('apply', 'hollow', t.files.terrain);
    await t.cli('apply', 'hollow', t.files.gameplay);
    const before = t.mapText();
    const move = await t.cli('apply', 'hollow', '--op', JSON.stringify({ op: 'shape.move', target: { name: 'Camp B' }, dx: -150, dy: 120 }));
    expect(move.exitCode, JSON.stringify(move.envelope.diagnostics)).toBe(0);
    expect(move.envelope.result.diff.changed.map((c) => [c.kind, c.name, c.fields])).toEqual([['zone', 'Camp B', ['points']]]);
    const style = await t.cli('apply', 'hollow', '--op', JSON.stringify({ op: 'shape.set', target: { kind: 'rect', has: { kind: 'Wall' } }, fields: { color: '#8a8a8a', shade: 'stone' } }));
    expect(style.envelope.result.diff.counts.changed).toBe(4);
    const drop = await t.cli('apply', 'hollow', '--op', JSON.stringify({ op: 'shape.delete', target: '@tower-walls' }));
    expect(drop.exitCode, JSON.stringify(drop.envelope.diagnostics)).toBe(0);
    expect(t.map().obstacleRects).toHaveLength(2);
    expect(t.map().groups.map((g) => g.genTag)).not.toContain('tower-walls');
    const renamed = await t.cli('apply', 'hollow', '--op', JSON.stringify({ op: 'shape.set', target: { name: 'Camp A' }, fields: { name: 'Camp Alpha' } }));
    expect(renamed.exitCode).toBe(1);
    expect(renamed.envelope.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-013');

    expect((await t.cli('undo', 'hollow', '--steps', '3')).exitCode).toBe(0);
    expect(t.mapText()).toBe(before);
    expect((await t.cli('compile', 'hollow')).exitCode).toBe(0);
  });

  it('every failure is atomic: a bad second batch leaves Hollow exactly as it was', async () => {
    const t = await build();
    await t.cli('apply', 'hollow', t.files.terrain);
    const before = t.mapText();
    const bad = { ...GAMEPLAY, ops: [...GAMEPLAY.ops.slice(0, 4), { op: 'zone.add', as: 'camp-c', name: 'Camp A', shape: { type: 'blob', cx: 0, cy: 0, r: 100 } }, ...GAMEPLAY.ops.slice(4)] };
    const file = path.join(t.dirs.base, 'bad.json');
    fs.writeFileSync(file, JSON.stringify(bad));
    const res = await t.cli('apply', 'hollow', file);
    expect(res.exitCode).toBe(1);
    const err = res.envelope.diagnostics.find((d) => d.level === 'error');
    expect(err.code).toBe('OPS-010');
    expect(err.message).toMatch(/^ops\[4\] zone\.add: a zone named "Camp A" already exists/);
    expect(t.mapText()).toBe(before);
    expect((await t.cli('compile', 'hollow')).exitCode).toBe(0);
  });
});
