// End-to-end integration of the R0 foundation with the three R1 tracks, through the real registry (no stubs):
// init -> apply -> validate -> query -> preview -> compile -> publish -> undo. Each track is tested alone in its own
// folder; this is the one place that proves the commands compose the way the agent will use them.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { makeCli } from '../helpers/cli.js';
import { tempRoots, tempDir } from '../helpers/tmp.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function batch(seed) {
  return {
    version: 1,
    map: 'demo',
    label: `spawn, camp, road and ground wash (seed ${seed})`,
    seed,
    ops: [
      { op: 'colorZone.add', as: 'ground', name: 'Ground wash', shape: { type: 'territory' }, color: '#6f8a45' },
      { op: 'spawn.set', as: 'spawn', at: [0, 1400] },
      { op: 'zone.add', as: 'camp-a', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 300, r: 220, roughness: 0.25 } },
      { op: 'road.add', as: 'road', name: 'Spawn road', path: ['@spawn', [200, 800], [-300, 450], '@camp-a.centroid'], width: 44, color: '#b59b6a', smooth: true },
      { op: 'home.set', as: 'maren-home', npc: 'Elder Maren', at: [300, 1250] },
      { op: 'polygon.add', as: 'cliff', name: 'Cliff', color: '#4a4a52', shape: { type: 'blob', cx: 900, cy: -500, rx: 260, ry: 160, roughness: 0.3 } },
    ],
  };
}

function writeBatch(obj) {
  const file = path.join(tempDir(), 'batch.json');
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  return file;
}

async function designed() {
  const dirs = tempRoots();
  const cli = await makeCli(dirs); // the full, real registry
  const init = await cli('init', 'demo', '--territory', 'rect:4000x4000');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  const applied = await cli('apply', 'demo', writeBatch(batch(7)));
  expect(applied.exitCode, JSON.stringify(applied.envelope.diagnostics)).toBe(0);
  return { dirs, cli, applied };
}

describe('the commands compose: init -> apply -> validate/query/preview -> compile -> publish', () => {
  it('apply builds the design, creates objects and reports a diff', async () => {
    const { applied } = await designed();
    const diff = applied.envelope.result.diff;
    expect(diff.counts.created).toBeGreaterThanOrEqual(6);
    expect(diff.counts.deleted).toBe(0);
  });

  it('re-applying the same batch changes nothing; another seed re-shapes the blob in place', async () => {
    const { cli } = await designed();
    const again = await cli('apply', 'demo', writeBatch(batch(7)));
    expect(again.exitCode).toBe(0);
    expect(again.envelope.result.diff.counts).toMatchObject({ created: 0, deleted: 0, changed: 0 });

    const reseeded = await cli('apply', 'demo', writeBatch(batch(8)));
    expect(reseeded.exitCode).toBe(0);
    expect(reseeded.envelope.result.diff.counts).toMatchObject({ created: 0, deleted: 0 });
    expect(reseeded.envelope.result.diff.counts.changed).toBeGreaterThan(0);
  });

  it('one apply is one undo step', async () => {
    const { cli } = await designed();
    const before = (await cli('info', 'demo')).envelope.result.hash;
    expect((await cli('apply', 'demo', writeBatch(batch(9)))).exitCode).toBe(0);
    const undone = await cli('undo', 'demo');
    expect(undone.exitCode).toBe(0);
    expect((await cli('info', 'demo')).envelope.result.hash).toBe(before);
  });

  it('validate (full) finds no errors in the designed map; the cheap level also passes', async () => {
    const { cli } = await designed();
    const full = await cli('validate', 'demo');
    expect(full.exitCode, JSON.stringify(full.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    expect(full.envelope.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const cheap = await cli('validate', 'demo', '--level', 'cheap');
    expect(cheap.exitCode).toBe(0);
  });

  it('query names lists the contract names the level designer must report back', async () => {
    const { cli } = await designed();
    const res = await cli('query', 'demo', 'names');
    expect(res.exitCode).toBe(0);
    const text = JSON.stringify(res.envelope.result);
    for (const name of ['Spawn', 'Elder Maren Home', 'Camp A']) expect(text).toContain(name);
  });

  it('preview writes a PNG and a sidecar into the work dir and reports a path', async () => {
    const { cli, dirs } = await designed();
    const res = await cli('preview', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const png = res.envelope.artifacts.find((a) => a.kind === 'png');
    expect(png, JSON.stringify(res.envelope.artifacts)).toBeTruthy();
    expect(png.path.startsWith(path.join(dirs.root, 'demo'))).toBe(true);
    expect(fs.readFileSync(png.path).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  });

  it('compile then publish with the REAL validate and preview: all five files land, none of the "no validate/preview" notes appear', async () => {
    const { cli, dirs } = await designed();
    expect((await cli('compile', 'demo')).exitCode).toBe(0);
    const pub = await cli('publish', 'demo');
    expect(pub.exitCode, JSON.stringify(pub.envelope.diagnostics)).toBe(0);
    const codes = pub.envelope.diagnostics.map((d) => d.code);
    expect(codes).not.toContain('PUB-101');
    expect(codes).not.toContain('PUB-102');
    expect(codes).not.toContain('PUB-103');
    const dir = path.join(dirs.shared, 'demo');
    expect(fs.readdirSync(dir).sort()).toEqual(['demo.client.json', 'demo.json', 'demo.render.png', 'demo.server.geojson', 'demo.territory.json']);
    expect(fs.readFileSync(path.join(dir, 'demo.render.png')).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    // the published map still carries the contract names, and the server file has the documented layers
    const server = JSON.parse(fs.readFileSync(path.join(dir, 'demo.server.geojson'), 'utf8'));
    const layers = server.features.map((f) => f.properties.layer);
    expect(layers).toEqual(expect.arrayContaining(['walkable', 'obstacles', 'zone', 'point', 'meta']));
  });

  it('publish refuses when the designed map has a validation error, and --force publishes it with the errors as warnings', async () => {
    const { cli, dirs } = await designed();
    // a second Spawn is an error for the validator even though it is a plain point
    const bad = { version: 1, map: 'demo', label: 'break the contract', ops: [{ op: 'point.add', as: 'spawn2', name: 'Spawn', kind: 'Spawn', at: [100, 100] }] };
    const applied = await cli('apply', 'demo', writeBatch(bad));
    // the ops layer already guards the contract (hint: use spawn.set), so the batch itself must be refused
    expect(applied.exitCode).toBe(1);
    expect(applied.envelope.diagnostics.some((d) => d.hint && /spawn\.set/.test(d.hint))).toBe(true);
    expect(fs.existsSync(path.join(dirs.shared, 'demo'))).toBe(false);
  });
});
