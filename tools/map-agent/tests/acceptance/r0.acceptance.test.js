// R0 acceptance skeleton (grows each round): init a 4000x4000 territory -> add content -> compile -> publish into
// a TEMP shared dir -> the files exist and are byte-stable. Later rounds extend this scenario towards "Ashen Hamlet".

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { makeCli, LATER_TRACK_COMMANDS } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { fillDemo } from '../helpers/fixtures.js';
import { sha256Hex } from '../../lib/kernel/hash.js';

const FILES = ['demo.client.json', 'demo.json', 'demo.server.geojson', 'demo.territory.json'];

async function runScenario() {
  const dirs = tempRoots();
  const cli = await makeCli(dirs, { exclude: LATER_TRACK_COMMANDS });
  expect((await cli('init', 'demo', '--territory', 'rect:4000x4000')).exitCode).toBe(0);
  fillDemo(dirs);
  const compile = await cli('compile', 'demo');
  expect(compile.exitCode).toBe(0);
  const publish = await cli('publish', 'demo');
  expect(publish.exitCode, JSON.stringify(publish.envelope.diagnostics)).toBe(0);
  const target = path.join(dirs.shared, 'demo');
  const hashes = Object.fromEntries(fs.readdirSync(target).sort().map((n) => [n, sha256Hex(fs.readFileSync(path.join(target, n)))]));
  return { dirs, cli, compile, publish, target, hashes };
}

describe('R0 acceptance: init -> compile -> publish', () => {
  it('produces the four published files with the documented content', async () => {
    const { compile, publish, target, hashes } = await runScenario();
    expect(Object.keys(hashes)).toEqual(FILES);

    const server = JSON.parse(fs.readFileSync(path.join(target, 'demo.server.geojson'), 'utf8'));
    expect(server.features[0].properties.layer).toBe('walkable');
    expect(compile.envelope.result.stats.walkable.bounds).toEqual({ minX: -1990, minY: -1990, maxX: 1990, maxY: 1990 });
    expect(compile.envelope.result.stats.walkable.holes).toBe(2);

    const client = JSON.parse(fs.readFileSync(path.join(target, 'demo.client.json'), 'utf8'));
    expect(client.center).toEqual({ x: 0, y: 0 });

    const map = JSON.parse(fs.readFileSync(path.join(target, 'demo.json'), 'utf8'));
    expect(map).toMatchObject({ mapId: 'demo', name: 'Demo', navMeshPadding: 10 });
    expect(map.bakedObstacles).toHaveLength(2);

    const territory = JSON.parse(fs.readFileSync(path.join(target, 'demo.territory.json'), 'utf8'));
    expect(territory).toMatchObject({ version: 1, kind: 'rect', spec: 'rect:4000x4000' });

    expect(publish.envelope.result.record.sha256).toBe(hashes['demo.json']);
  });

  it('is byte-stable: the same scenario in a second sandbox yields identical hashes, and re-publishing changes nothing', async () => {
    const first = await runScenario();
    const second = await runScenario();
    expect(second.hashes).toEqual(first.hashes);

    const again = await first.cli('publish', 'demo');
    expect(again.exitCode).toBe(0);
    const after = Object.fromEntries(fs.readdirSync(first.target).sort().map((n) => [n, sha256Hex(fs.readFileSync(path.join(first.target, n)))]));
    expect(after).toEqual(first.hashes);
  });

  it('undo after the publish restores the pre-compile map but leaves the published files alone', async () => {
    const { cli, target, hashes } = await runScenario();
    expect((await cli('undo', 'demo')).exitCode).toBe(0);
    const after = Object.fromEntries(fs.readdirSync(target).sort().map((n) => [n, sha256Hex(fs.readFileSync(path.join(target, n)))]));
    expect(after).toEqual(hashes);
    const info = await cli('info', 'demo');
    expect(info.envelope.result.counts.bakedObstacles).toBe(0);
    expect(info.envelope.result.compiled.fresh).toBe(false);
  });
});
