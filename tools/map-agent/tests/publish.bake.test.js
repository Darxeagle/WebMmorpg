// publish and the bake: a map with a baked look (parchment) is baked BEFORE anything reaches the shared dir, the bake is copied after the client file
// (tiles first, manifest last), and `--skip-bake` is the only way a client file ships without it. Godot is stubbed (bakeDeps); one test runs the REAL baker.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bakeInputHash, lookBakeVersion } from '../lib/bake/hash.js';
import { bakeState } from '../lib/bake/state.js';
import { GODOT_DEFAULT_EXE, bakeDeps, needsImport } from '../lib/bake/godot.js';
import { copyBake, sharedBakeUnchanged, bakeNeeded } from '../lib/bake/sharedBake.js';
import { sha256Hex } from '../lib/kernel/hash.js';
import { sharedPaths, workPaths } from '../lib/doc/paths.js';
import { codeCatalogue } from '../lib/kernel/diagnostics.js';
import { MapDocument } from '../lib/doc/MapDocument.js';
import { loadRegistry } from '../lib/commands/_registry.js';
import { makeCli } from './helpers/cli.js';
import { tempDir, tempRoots } from './helpers/tmp.js';
import { fillDemo, workDir } from './helpers/fixtures.js';
import { installFakeGodot, writeBake, argOf, okRun, failedRun, TILES_A, TILES_B } from './helpers/fakeGodot.js';

const original = { ...bakeDeps };
afterEach(() => Object.assign(bakeDeps, original));

/**
 * A stub baker: finds a fake Godot and, when "run", parses --client/--out like the real one, deletes the old bake (like the real baker) and writes a manifest of
 * the client file it was given plus the tiles of `tiles()`. `calls` records every baker invocation. `mode`: 'good' | 'fail' | 'wrong-hash' | 'no-godot'.
 */
function fakeGodot({ mode = 'good', tiles = () => TILES_A } = {}) {
  const calls = [];
  installFakeGodot(
    async (exe, args) => {
      calls.push(args);
      const [client, out] = [argOf(args, 'client'), argOf(args, 'out')];
      if (mode === 'fail') return failedRun(['bake_map: needs a real window', 'ERROR: boom']);
      const text = fs.readFileSync(client, 'utf8');
      fs.rmSync(out, { recursive: true, force: true });
      writeBake(out, mode === 'wrong-hash' ? `${text} other` : text, {
        names: tiles(), map: 'demo', bytes: 99, bakedAt: `2026-10-23T10:00:0${calls.length}`, tileText: (n) => `webp ${calls.length} ${n}`,
      });
      return okRun(['bake_map: OK stub']);
    },
    { exe: mode === 'no-godot' ? null : 'fake-godot' },
  );
  return calls;
}

async function setup({ look = 'parchment' } = {}) {
  const dirs = tempRoots();
  // the foundation is tested in isolation, as in publish.test.js: no real validate / preview / query / apply
  const cli = await makeCli(dirs, { skipBake: false, exclude: ['apply', 'preview', 'query', 'validate'] });
  const init = await cli('init', 'demo', '--territory', 'rect:4000x4000');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  fillDemo(dirs, 'demo', (model) => {
    if (look) model.look = look;
  });
  return { dirs, cli, work: workPaths(dirs.root, 'demo'), shared: sharedPaths(dirs.shared, 'demo') };
}

/** The look is changed in the working copy (the demo content stays). */
function setLook(dirs, look) {
  fillDemo(dirs, 'demo', (model) => {
    if (look) model.look = look;
    else delete model.look;
  });
}

/** Every file below `dir` -> sha256 (relative forward-slash paths). */
function tree(dir, prefix = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (fs.statSync(full).isDirectory()) Object.assign(out, tree(full, rel));
    else out[rel] = sha256Hex(fs.readFileSync(full));
  }
  return out;
}

const codes = (envelope) => envelope.diagnostics.map((d) => d.code);
const levelOf = (envelope, code) => envelope.diagnostics.find((d) => d.code === code)?.level;
const BAKE_CODES = ['PUB-006', 'PUB-007', 'PUB-112', 'PUB-113', 'PUB-114', 'BAK-101', 'BAK-102'];

describe('publish with a baked look: the bake is made BEFORE anything is written', () => {
  it('Godot missing: refused with PUB-006 (wrapping BAK-001) and the shared dir does not even exist', async () => {
    const { cli, dirs } = await setup();
    const calls = fakeGodot({ mode: 'no-godot' });
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(['PUB-006', 'BAK-001']);
    const d = res.envelope.diagnostics.find((x) => x.code === 'PUB-006');
    expect(d.message).toMatch(/^bake failed, nothing published: /);
    expect(res.envelope.diagnostics.find((x) => x.code === 'BAK-001').hint).toContain('MAP_AGENT_GODOT');
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(dirs.shared, 'demo'))).toBe(false);
    expect(MapDocument.load(workDir(dirs)).meta.published).toBeUndefined();
  });

  it('a later publish that cannot bake leaves a shared dir with an earlier publish byte-identical (files, bake, record)', async () => {
    const { cli, dirs, shared } = await setup();
    fakeGodot();
    expect((await cli('publish', 'demo')).exitCode).toBe(0);
    const before = tree(shared.dir);
    const recordBefore = MapDocument.load(workDir(dirs)).meta.published;
    expect(Object.keys(before)).toContain('demo.bake/demo.bake.json');

    fillDemo(dirs, 'demo', (model) => {
      model.look = 'parchment';
      model.obstacleRects.push({ id: 'extra', x: 100, y: 100, width: 50, height: 50 });
    });
    for (const mode of ['no-godot', 'fail', 'wrong-hash']) {
      const calls = fakeGodot({ mode });
      const res = await cli('publish', 'demo');
      expect(res.exitCode, mode).toBe(1);
      expect(codes(res.envelope)[0], mode).toBe('PUB-006');
      expect(codes(res.envelope), mode).toContain({ 'no-godot': 'BAK-001', fail: 'BAK-002', 'wrong-hash': 'BAK-003' }[mode]);
      expect(calls, mode).toHaveLength(mode === 'no-godot' ? 0 : 1);
      expect(tree(shared.dir), mode).toEqual(before);
      expect(MapDocument.load(workDir(dirs)).meta.published, mode).toEqual(recordBefore);
      expect(fs.readdirSync(path.join(workDir(dirs), 'backups')), mode).toEqual([]);
    }
  });

  it('the baker failing quotes its output in the PUB-006 message', async () => {
    const { cli } = await setup();
    fakeGodot({ mode: 'fail' });
    const res = await cli('publish', 'demo');
    expect(res.envelope.diagnostics.find((x) => x.code === 'PUB-006').message).toContain('ERROR: boom');
  });

  it('a refused publish (a guard) does not spend a bake', async () => {
    const { cli, shared } = await setup();
    fs.mkdirSync(shared.dir, { recursive: true });
    fs.writeFileSync(shared.map, '{"someone":"else"}');
    const calls = fakeGodot();
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toContain('PUB-003');
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(shared.bake)).toBe(false);
  });
});

describe('publish with a baked look: the write', () => {
  it('bakes, then writes the client file and copies the tiles and the manifest next to it; the record carries the bake', async () => {
    const { cli, dirs, work, shared } = await setup();
    const calls = fakeGodot();
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`--client=${work.client}`);
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['BAK-101', 'PUB-114']));
    expect(codes(res.envelope)).not.toEqual(expect.arrayContaining(['PUB-112', 'PUB-006']));

    expect(tree(shared.bake)).toEqual(tree(work.bake));
    expect(Object.keys(tree(shared.bake)).sort()).toEqual(['demo.bake.json', ...TILES_A].sort());
    expect(Buffer.compare(fs.readFileSync(shared.client), fs.readFileSync(work.client))).toBe(0);
    expect(bakeState(fs.readFileSync(shared.client, 'utf8'), shared.bakeManifest).state).toBe('fresh');
    expect(fs.readdirSync(shared.dir).sort()).toEqual(['demo.bake', 'demo.client.json', 'demo.json', 'demo.server.geojson', 'demo.territory.json']);
    expect(fs.readdirSync(path.join(workDir(dirs), 'backups'))).toEqual([]); // nothing existed to back up, and the bake is never backed up

    const r = res.envelope.result;
    expect(r.unchanged).toBe(false);
    expect(r.bake).toMatchObject({ needed: true, skipped: false, state: 'fresh', sharedState: 'fresh', baked: true, tiles: 3, copied: true, filesWritten: 4, filesIdentical: 0, orphansRemoved: 0 });
    expect(r.files.find((f) => f.kind === 'bake-manifest')).toMatchObject({ name: 'demo.bake/demo.bake.json', written: true });
    expect(res.envelope.result.summary.bake).toMatchObject({ needed: true, state: 'fresh', baked: true, tiles: 3 });
    const published = MapDocument.load(workDir(dirs)).meta.published;
    expect(published.bake).toEqual({ inputHash: bakeInputHash(fs.readFileSync(shared.client, 'utf8')) });
    expect(published.files['demo.bake/demo.bake.json']).toBe(sha256Hex(fs.readFileSync(shared.bakeManifest)));
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['territory', 'map', 'client-json', 'server-geojson', 'bake-manifest']);
  });

  it('the second publish is unchanged (PUB-111): no Godot, nothing rewritten, no backup, the record kept', async () => {
    const { cli, dirs, shared } = await setup();
    const calls = fakeGodot();
    await cli('publish', 'demo');
    const first = tree(shared.dir);
    const record = MapDocument.load(workDir(dirs)).meta.published;
    const again = await cli('publish', 'demo');
    expect(again.exitCode, JSON.stringify(again.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(1); // the work bake was fresh: BAK-102, no Godot
    expect(codes(again.envelope)).toEqual(expect.arrayContaining(['PUB-111', 'BAK-102']));
    expect(codes(again.envelope)).not.toContain('PUB-114');
    expect(again.envelope.result.unchanged).toBe(true);
    expect(again.envelope.result.bake).toMatchObject({ baked: false, copied: false, state: 'fresh' });
    expect(again.envelope.result.files.every((f) => f.written === false)).toBe(true);
    expect(tree(shared.dir)).toEqual(first);
    expect(MapDocument.load(workDir(dirs)).meta.published).toEqual(record);
    expect(fs.readdirSync(path.join(workDir(dirs), 'backups'))).toEqual([]);
  });

  it('PUB-111 also needs the shared manifest to be the work one: a damaged shared bake is copied again', async () => {
    const { cli, shared } = await setup();
    fakeGodot();
    await cli('publish', 'demo');
    const first = tree(shared.dir);

    fs.appendFileSync(shared.bakeManifest, ' ');
    let res = await cli('publish', 'demo');
    expect(codes(res.envelope)).not.toContain('PUB-111');
    expect(res.envelope.result.unchanged).toBe(false);
    expect(tree(shared.dir)).toEqual(first);

    fs.rmSync(path.join(shared.bake, TILES_A[0]));
    res = await cli('publish', 'demo');
    expect(codes(res.envelope)).not.toContain('PUB-111');
    expect(tree(shared.dir)).toEqual(first);

    fs.rmSync(shared.bake, { recursive: true });
    res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.bake).toMatchObject({ copied: true, filesWritten: 4 });
    expect(tree(shared.dir)).toEqual(first);
  });

  it('a changed map: the old bake is replaced, its orphan tiles (and empty folders) are removed, the manifest was the last file written', async () => {
    const { cli, dirs, shared } = await setup();
    let set = TILES_A;
    fakeGodot({ tiles: () => set });
    await cli('publish', 'demo');
    expect(Object.keys(tree(shared.bake)).sort()).toEqual(['demo.bake.json', ...TILES_A].sort());

    set = TILES_B;
    fillDemo(dirs, 'demo', (model) => {
      model.look = 'parchment';
      model.obstacleRects.push({ id: 'extra', x: 100, y: 100, width: 50, height: 50 });
    });
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(Object.keys(tree(shared.bake)).sort()).toEqual(['demo.bake.json', ...TILES_B].sort());
    expect(fs.existsSync(path.join(shared.bake, 'lod1'))).toBe(false);
    expect(res.envelope.result.bake).toMatchObject({ orphansRemoved: 2, copied: true });
    expect(bakeState(fs.readFileSync(shared.client, 'utf8'), shared.bakeManifest).state).toBe('fresh');
    // the client file and the map were backed up as always; the bake was not
    const backups = fs.readdirSync(path.join(workDir(dirs), 'backups'));
    expect(fs.readdirSync(path.join(workDir(dirs), 'backups', backups[0])).sort()).toEqual(['demo.client.json', 'demo.json', 'demo.server.geojson']);
  });
});

describe('copyBake: the order and the orphans', () => {
  /** A work bake and a shared dir for `copyBake`. */
  function pair() {
    const base = tempDir();
    const work = { bake: path.join(base, 'work', 'demo.bake'), bakeManifest: path.join(base, 'work', 'demo.bake', 'demo.bake.json') };
    const shared = { bake: path.join(base, 'shared', 'demo.bake'), bakeManifest: path.join(base, 'shared', 'demo.bake', 'demo.bake.json') };
    const put = (p, tiles, extra = {}) => {
      for (const n of tiles) {
        fs.mkdirSync(path.dirname(path.join(p.bake, n)), { recursive: true });
        fs.writeFileSync(path.join(p.bake, n), extra[n] ?? `t ${n}`);
      }
      fs.writeFileSync(p.bakeManifest, JSON.stringify({ version: 1, input_hash: 'h', lods: [{ tiles: tiles.slice(0, 2) }, { tiles: tiles.slice(2) }].filter((l) => l.tiles.length) }));
    };
    return { work, shared, put };
  }

  it('writes the tiles first and the manifest LAST; identical tiles are not rewritten', () => {
    const { work, shared, put } = pair();
    put(work, TILES_A);
    expect(copyBake(work, shared)).toEqual({ written: [...TILES_A, 'demo.bake.json'], unchanged: 0, removed: [] });
    put(work, TILES_A, { [TILES_A[1]]: 'new tile' });
    expect(copyBake(work, shared)).toEqual({ written: [TILES_A[1]], unchanged: 3, removed: [] }); // the manifest bytes did not change here
  });

  it('removes files of the old bake that the new manifest does not name, and leaves nothing outside the .bake folder alone', () => {
    const { work, shared, put } = pair();
    put(shared, TILES_A);
    fs.writeFileSync(path.join(shared.bake, 'lod0', 'stray.txt'), 'x');
    const sibling = path.join(path.dirname(shared.bake), 'demo.json');
    fs.writeFileSync(sibling, 'map');
    put(work, TILES_B);
    const res = copyBake(work, shared);
    expect(res.written.at(-1)).toBe('demo.bake.json');
    expect(res.removed.sort()).toEqual(['lod0/stray.txt', 'lod0/t_1_0.webp', 'lod1/t_0_0.webp']);
    expect(Object.keys(tree(shared.bake)).sort()).toEqual(['demo.bake.json', ...TILES_B].sort());
    expect(fs.readFileSync(sibling, 'utf8')).toBe('map');
  });

  it('refuses a target that is not a .bake folder', () => {
    const { work, put } = pair();
    put(work, TILES_A);
    const dir = tempDir();
    expect(() => copyBake(work, { bake: dir, bakeManifest: path.join(dir, 'demo.bake.json') })).toThrow(/not a \.bake folder/);
  });

  it('sharedBakeUnchanged: equal manifest bytes and a fresh, complete shared folder', () => {
    const { work, shared, put } = pair();
    const client = '{"look":"parchment"}';
    const hash = bakeInputHash(client);
    const write = (p) => {
      put(p, TILES_A);
      fs.writeFileSync(p.bakeManifest, JSON.stringify({ version: 1, look_bake_version: lookBakeVersion(), input_hash: hash, baked_at: 't', lods: [{ tiles: TILES_A }] }));
    };
    write(work);
    expect(sharedBakeUnchanged(work, shared, client)).toBe(false); // no shared bake yet
    copyBake(work, shared);
    expect(sharedBakeUnchanged(work, shared, client)).toBe(true);
    expect(sharedBakeUnchanged(work, shared, `${client} `)).toBe(false); // stale against another client text
    fs.rmSync(path.join(shared.bake, TILES_A[0]));
    expect(sharedBakeUnchanged(work, shared, client)).toBe(false);
  });
});

describe('publish --skip-bake', () => {
  it('publishes without a bake and without calling Godot; PUB-112 warns, the shared dir has no bake', async () => {
    const { cli, dirs, shared } = await setup();
    const calls = fakeGodot();
    const res = await cli('publish', 'demo', '--skip-bake');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(0);
    expect(levelOf(res.envelope, 'PUB-112')).toBe('warn');
    expect(codes(res.envelope).filter((c) => BAKE_CODES.includes(c))).toEqual(['PUB-112']);
    expect(fs.readdirSync(shared.dir).sort()).toEqual(['demo.client.json', 'demo.json', 'demo.server.geojson', 'demo.territory.json']);
    expect(res.envelope.result.bake).toMatchObject({ needed: false, skipped: true });
    expect(MapDocument.load(workDir(dirs)).meta.published.bake).toBeUndefined();
  });

  it('works without any Godot at all, and leaves an older shared bake alone (the client falls back on the hash mismatch)', async () => {
    const { cli, dirs, shared } = await setup();
    fakeGodot();
    await cli('publish', 'demo');
    const bakeBefore = tree(shared.bake);
    fillDemo(dirs, 'demo', (model) => {
      model.look = 'parchment';
      model.obstacleRects.push({ id: 'extra', x: 100, y: 100, width: 50, height: 50 });
    });
    const calls = fakeGodot({ mode: 'no-godot' });
    const res = await cli('publish', 'demo', '--skip-bake');
    expect(res.exitCode).toBe(0);
    expect(calls).toHaveLength(0);
    expect(codes(res.envelope)).toContain('PUB-112');
    expect(tree(shared.bake)).toEqual(bakeBefore);
    expect(bakeState(fs.readFileSync(shared.client, 'utf8'), shared.bakeManifest).state).toBe('stale');
  });

  it('is a registered flag of publish (CLI --skip-bake, MCP skipBake) next to --godot and --timeout-sec', async () => {
    const params = (await loadRegistry()).get('publish').params;
    expect(params.skipBake.type).toBe('boolean');
    expect(params.godot.type).toBe('string');
    expect(params.timeoutSec.type).toBe('integer');
  }, 30_000);
});

describe('publish of a map without a look: it is parchment, so it is baked', () => {
  it('no look and the stale default look bake exactly like a map that states parchment', async () => {
    for (const look of ['', 'default']) {
      const { cli, shared } = await setup({ look });
      const calls = fakeGodot();
      const res = await cli('publish', 'demo');
      expect(res.exitCode, look + JSON.stringify(res.envelope.diagnostics)).toBe(0);
      expect(calls, look).toHaveLength(1);
      expect(res.envelope.result.bake, look).toMatchObject({ needed: true, skipped: false });
      expect(bakeState(fs.readFileSync(shared.client, 'utf8'), shared.bakeManifest).state, look).toBe('fresh');
      expect(codes(res.envelope), look).not.toContain('PUB-113');
    }
  });

  it('--skip-bake on such a map warns like on any other (PUB-112)', async () => {
    const { cli } = await setup({ look: '' });
    const res = await cli('publish', 'demo', '--skip-bake');
    expect(res.exitCode).toBe(0);
    expect(codes(res.envelope)).toContain('PUB-112');
  });
});

describe('publish of a map with an unknown look name: exactly as before (nothing to bake)', () => {
  it('no bake step, no bake diagnostics, no bake in the result, the same files', async () => {
    const { cli, dirs, shared } = await setup({ look: 'sepia' });
    const calls = fakeGodot();
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(calls).toHaveLength(0);
    expect(codes(res.envelope).filter((c) => BAKE_CODES.includes(c))).toEqual([]);
    expect(res.envelope.result.bake).toBeUndefined();
    expect(res.envelope.result.summary.bake).toBeUndefined();
    expect(fs.readdirSync(shared.dir).sort()).toEqual(['demo.client.json', 'demo.json', 'demo.server.geojson', 'demo.territory.json']);
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['territory', 'map', 'client-json', 'server-geojson']);
    expect(MapDocument.load(workDir(dirs)).meta.published.bake).toBeUndefined();
    const again = await cli('publish', 'demo');
    expect(codes(again.envelope)).toContain('PUB-111');
  });

  it('a map that stops being a baked look leaves the old shared bake alone and warns (PUB-113)', async () => {
    const { cli, dirs, shared } = await setup();
    fakeGodot();
    await cli('publish', 'demo');
    const bakeBefore = tree(shared.bake);
    setLook(dirs, 'sepia');
    const calls = fakeGodot();
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(0);
    expect(levelOf(res.envelope, 'PUB-113')).toBe('warn');
    expect(tree(shared.bake)).toEqual(bakeBefore);
    expect(res.envelope.result.bake).toBeUndefined();
  });
});

describe('publish --dry-run', () => {
  it('runs no Godot, writes nothing, and reports bake: { needed, state }', async () => {
    const { cli, shared } = await setup();
    const calls = fakeGodot();
    const res = await cli('publish', 'demo', '--dry-run');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(shared.dir)).toBe(false);
    expect(res.envelope.result.bake).toEqual({ needed: true, skipped: false, state: 'missing', sharedState: 'missing', wouldRunGodot: true });
    expect(res.envelope.result.wouldWrite).toContain('demo.bake/demo.bake.json');
    expect(res.envelope.result.summary.bake).toMatchObject({ needed: true, state: 'missing' });
  });

  it('with a fresh work bake it says no Godot would run; with --skip-bake it says the bake is skipped (and warns)', async () => {
    const { cli } = await setup();
    const calls = fakeGodot();
    await cli('bake', 'demo');
    expect(calls).toHaveLength(1);
    const res = await cli('publish', 'demo', '--dry-run');
    expect(res.envelope.result.bake).toMatchObject({ needed: true, state: 'fresh', wouldRunGodot: false });
    const skipped = await cli('publish', 'demo', '--dry-run', '--skip-bake');
    expect(skipped.envelope.result.bake).toMatchObject({ needed: false, skipped: true, state: 'fresh', wouldRunGodot: false });
    expect(codes(skipped.envelope)).toContain('PUB-112');
    expect(calls).toHaveLength(1);
  });

  it('a map with an unknown look name has no bake in the dry run, a map without a look has one', async () => {
    const odd = await setup({ look: 'sepia' });
    const res = await odd.cli('publish', 'demo', '--dry-run');
    expect(res.envelope.result.bake).toBeUndefined();
    expect(res.envelope.result.wouldWrite).toEqual(['demo.territory.json', 'demo.json', 'demo.client.json', 'demo.server.geojson', 'demo.render.png']);
    const bare = await setup({ look: '' });
    expect((await bare.cli('publish', 'demo', '--dry-run')).envelope.result.bake).toMatchObject({ needed: true, state: 'missing' });
  });
});

describe('the bake already made by the bake command is the one publish ships', () => {
  it('bake, then publish: no second Godot run', async () => {
    const { cli, shared } = await setup();
    const calls = fakeGodot();
    await cli('bake', 'demo');
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['BAK-102', 'PUB-114']));
    expect(bakeState(fs.readFileSync(shared.client, 'utf8'), shared.bakeManifest).state).toBe('fresh');
  });
});

describe('bakeNeeded and the codes', () => {
  it('bakeNeeded is true for the parchment look and for a file with no look (or the stale default): the client has one look', () => {
    for (const text of ['{"look":"parchment"}', '{"look":"default"}', '{"look":""}', '{}', '{"look":3}']) expect(bakeNeeded(text), text).toBe(true);
    for (const text of ['{"look":"sepia"}', 'not json', '[]', 'null']) expect(bakeNeeded(text), text).toBe(false);
  });

  it('the PUB bake codes are registered with their levels', () => {
    const byCode = Object.fromEntries(codeCatalogue().map((c) => [c.code, c.level]));
    expect(byCode).toMatchObject({ 'PUB-006': 'error', 'PUB-007': 'error', 'PUB-112': 'warn', 'PUB-113': 'warn', 'PUB-114': 'info' });
  });
});

// ---- the real baker -------------------------------------------------------------------------------

const REAL_GODOT = process.env.MAP_AGENT_GODOT || process.env.GODOT || GODOT_DEFAULT_EXE;

describe('publish with the real Godot baker', () => {
  // A window opens and the render takes about a minute: it runs by default only where Godot is installed; MAP_AGENT_SLOW=0 skips it.
  // It also skips when the Godot client project was never imported (no clientGodot/.godot, e.g. a fresh checkout or the public copy): the first run would then
  // have to import the whole project, which is not what this test is about.
  it.skipIf(!fs.existsSync(REAL_GODOT) || needsImport() || process.env.MAP_AGENT_SLOW === '0')('bakes the tiny parchment map and publishes client file + bake into a scratch shared dir', { timeout: 290_000 }, async () => {
    const { cli, shared } = await setup();
    const res = await cli('publish', 'demo', '--godot', REAL_GODOT, '--timeout-sec', '240');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics) + JSON.stringify(res.envelope.result?.log?.slice(-8))).toBe(0);
    expect(res.envelope.result.bake).toMatchObject({ baked: true, state: 'fresh', sharedState: 'fresh', copied: true });
    expect(res.envelope.result.bake.tiles).toBeGreaterThan(0);
    expect(bakeState(fs.readFileSync(shared.client, 'utf8'), shared.bakeManifest).state).toBe('fresh');
    const again = await cli('publish', 'demo');
    expect(codes(again.envelope)).toContain('PUB-111');
  });
});
