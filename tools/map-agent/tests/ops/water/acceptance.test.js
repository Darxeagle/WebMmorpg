// The water acceptance scenario, through the REAL commands: a river across the northern third with one ford and one bridge, a lake with a shore, depth rings,
// an island and a bridge, the invisible barrier laid over both with the crossings open, roads routed around the lake and through the crossings.
// init -> apply -> validate -> query path -> preview -> compile -> the files; and the negative control (no crossings).

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup, batchOf } from '../helpers.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The acceptance batch; `crossings` false builds the negative control. */
function batch({ crossings = true, roads = true, seed = 7 } = {}) {
  return batchOf(
    [
      { op: 'colorZone.add', as: 'wash', name: 'Ground wash', color: '#5d6b3a', shape: { type: 'territory' } },
      {
        op: 'river.add', as: 'ashen-river', name: 'Ashen River',
        path: [[-1900, -900], [-1000, -1100], [0, -950], [1000, -1150], [1900, -950]], width: 130, meander: { amplitude: 60, wavelength: 800 },
        crossings: crossings ? [{ kind: 'ford', near: [-410, -1015], width: 110 }, { kind: 'bridge', near: [500, -1020], width: 90, name: 'Ashen Bridge' }] : [],
      },
      { op: 'barrier.add', as: 'ashen-barrier', shape: '@ashen-river.water', crossings: '@ashen-river' },
      {
        op: 'lake.add', as: 'mirror-lake', name: 'Mirror Lake',
        shape: { type: 'blob', at: [-1000, 500], rx: 420, ry: 300, rot: 18, roughness: 0.22, seed: 3 },
        islands: [{ shape: { type: 'blob', at: [-1040, 520], rx: 70, ry: 50, seed: 9 } }],
        crossings: [{ kind: 'bridge', from: [-1500, 500], to: [-500, 500], width: 90, name: 'Mirror Bridge' }],
      },
      { op: 'barrier.add', as: 'mirror-barrier', shape: '@mirror-lake.water', crossings: '@mirror-lake', cut: ['@mirror-lake.island'] },
      { op: 'spawn.set', as: 'spawn', at: [0, 1450] },
      { op: 'point.add', as: 'north', name: 'North Marker', kind: 'POI', at: [0, -1500] },
      { op: 'point.add', as: 'cabin', name: 'Lake Cabin', kind: 'POI', at: [-1500, 900] },
      ...(roads
        ? [
            { op: 'road.route', as: 'north-road', name: 'North road', from: '@Spawn', to: '@North Marker', width: 56, color: '#b59b6a' },
            { op: 'road.route', as: 'cabin-road', name: 'Cabin road', from: '@Spawn', to: '@Lake Cabin', width: 40, color: '#b59b6a' },
          ]
        : []),
    ],
    { seed },
  );
}

const ids = (env) => env.diagnostics.map((d) => d.message.split(':')[0]);

async function build(options) {
  const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 10_000_000 } }); // the apply result of a whole scene is bigger than the default inline limit
  const applied = await t.apply(batch(options));
  return { t, applied };
}

describe('water acceptance: river + lake + barrier + roads through the real commands', () => {
  it('apply succeeds without a warning other than the accepted ones, and creates the whole scene', async () => {
    const { applied } = await build();
    expect(applied.exitCode, JSON.stringify(applied.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const codes = applied.envelope.diagnostics.map((d) => d.code);
    expect(codes).toContain('OPS-141'); // the barrier blocks sight: said once
    expect(applied.envelope.diagnostics.filter((d) => d.level === 'error' || d.level === 'warn').map((d) => `${d.code} ${d.message}`)).toEqual([]);
    expect(applied.envelope.result.ops.map((o) => o.op)).toEqual(['colorZone.add', 'river.add', 'barrier.add', 'lake.add', 'barrier.add', 'spawn.set', 'point.add', 'point.add', 'road.route', 'road.route']);
  });

  it('validate (full) finds no reach, sealed gap, geometry or road finding, and no error at all', async () => {
    const { t } = await build();
    const res = await t.cli('validate', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const bad = ids(res.envelope).filter((id) => id.startsWith('reach.') || id === 'obst.sealed_gap' || id.startsWith('geom.') || id === 'road.crosses_obstacle');
    expect(bad).toEqual([]);
  });

  it('Spawn reaches the north and the cabin; the way north goes through a crossing; both roads were routed', async () => {
    const { t, applied } = await build();
    const north = await t.cli('query', 'demo', 'path', '--x=0', '--y=1450', '--x2=0', '--y2=-1500');
    expect(north.envelope.result).toMatchObject({ reachable: true });
    expect(north.envelope.result.detourRatio).toBeGreaterThan(1.01);
    const cabin = await t.cli('query', 'demo', 'path', '--x=0', '--y=1450', '--x2=-1500', '--y2=900');
    expect(cabin.envelope.result.reachable).toBe(true);
    const routes = applied.envelope.result.ops.filter((o) => o.op === 'road.route');
    expect(routes[0].details.smoothed).toBe(true); // around the river barrier and through a crossing
    expect(routes[0].details.length).toBeGreaterThan(3000);
    expect(routes[1].details.waypoints.length).toBeGreaterThanOrEqual(2); // the cabin road needs no bend
  });

  it('applying the same batch again is a no-op; another seed re-rolls the meander in place (nothing created or deleted)', async () => {
    const { t } = await build();
    const again = await t.apply(batch());
    expect(again.exitCode).toBe(0);
    expect(again.envelope.result.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    const reseeded = await t.apply(batch({ seed: 8 }));
    expect(reseeded.exitCode, JSON.stringify(reseeded.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    expect(reseeded.envelope.result.diff.counts).toMatchObject({ created: 0, deleted: 0 });
    expect(reseeded.envelope.result.diff.counts.changed).toBeGreaterThan(0);
  });

  it('compile: the barrier stops walking in the server file (shots pass: it is not in the sight layer) and is absent from the client file; the painted water is in the client ground', async () => {
    const { t } = await build();
    const compiled = await t.cli('compile', 'demo');
    expect(compiled.exitCode, JSON.stringify(compiled.envelope.diagnostics)).toBe(0);
    const out = path.join(t.work, 'out');
    const client = JSON.parse(fs.readFileSync(path.join(out, 'demo.client.json'), 'utf8'));
    const server = JSON.parse(fs.readFileSync(path.join(out, 'demo.server.geojson'), 'utf8'));
    expect(client.obstacles).toEqual([]);
    expect(client.bakedObstacles).toEqual([]);
    expect(client.ground.length).toBeGreaterThan(15); // wash, banks, water, deep rings, shores, decks, roads ...
    // the river barrier and the lake barrier are holes in the navmesh; they are shoot-through (the default), so the sight layer has none of them
    const walkable = server.features.find((f) => f.properties.layer === 'walkable');
    expect(walkable.geometry.coordinates.reduce((n, poly) => n + poly.length - 1, 0)).toBeGreaterThanOrEqual(2);
    const obstacles = server.features.find((f) => f.properties.layer === 'obstacles');
    expect(obstacles.geometry.coordinates).toEqual([]);
    const points = server.features.filter((f) => f.properties.layer === 'point').map((f) => f.properties.name);
    expect(points).toEqual(expect.arrayContaining(['Spawn', 'Ashen River Ford', 'Ashen Bridge', 'Mirror Bridge']));
  });

  it('preview draws the barrier (hatched) and the picture is a PNG', async () => {
    const { t } = await build();
    const res = await t.cli('preview', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const png = res.envelope.artifacts.find((a) => a.kind === 'png');
    expect(fs.readFileSync(png.path).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  });

  it('negative control: without crossings the river seals the north off, and validation says so (reach findings)', async () => {
    const { t, applied } = await build({ crossings: false, roads: false });
    expect(applied.exitCode, JSON.stringify(applied.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const res = await t.cli('validate', 'demo');
    expect(ids(res.envelope)).toEqual(expect.arrayContaining(['reach.point_unreachable']));
    const north = await t.cli('query', 'demo', 'path', '--x=0', '--y=1450', '--x2=0', '--y2=-1500');
    expect(north.envelope.result.reachable).toBe(false);
  });

  it('and a road routed across the closed river is refused at apply time (OPS-148) with the way out, not silently drawn through the water', async () => {
    const { applied } = await build({ crossings: false });
    expect(applied.exitCode).toBe(1);
    const err = applied.envelope.diagnostics.find((d) => d.level === 'error');
    expect(err.code).toBe('OPS-148');
    expect(err.message).toContain('ops[8] road.route: no route from from (0,1450) to to (0,-1500): a wall or water separates them');
    expect(err.hint).toMatch(/open a crossing/);
  });
});
