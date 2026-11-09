// The bake tooling: the hash (and its cross-language vector), the freshness state, finding and running Godot, and the `bake` command with Godot stubbed
// (bakeDeps). One test runs the REAL baker; it needs the Godot install and a window, and is skipped when Godot is not there.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BAKED_LOOKS, MAP_BAKE_GD, bakeInputHash, lookBakeVersion } from '../lib/bake/hash.js';
import { bakeState } from '../lib/bake/state.js';
import { GODOT_DEFAULT_EXE, TAIL_LINES, bakeDeps, findGodot, runGodot } from '../lib/bake/godot.js';
import { REPO_ROOT, sharedPaths, workPaths } from '../lib/doc/paths.js';
import { codeCatalogue } from '../lib/kernel/diagnostics.js';
import { makeCli } from './helpers/cli.js';
import { tempDir, tempRoots } from './helpers/tmp.js';
import { fillDemo } from './helpers/fixtures.js';
import { installFakeGodot, writeBake, argOf, okRun, failedRun, timedOutRun, unstartableRun } from './helpers/fakeGodot.js';

// ---- the hash -------------------------------------------------------------------------------------
// The same text and hex as clientGodot/tests/test_map_bake.gd (VECTOR_TEXT / VECTOR_HASH, at the LOOK_BAKE_VERSION that file asserts): CRLF line endings, a tab indent, U+00E9, U+2013, U+00FC.
const VECTOR_TEXT = '{\r\n\t"mapId": "vec",\r\n\t"name": "caf\u00e9 \u2013 Z\u00fcrich",\r\n\t"look": "parchment"\r\n}\r\n';
/** The vector at look version 1 and at version 2 (the version after the no-materials change). */
const VECTOR_HASH_V1 = '6cdf8906d66ed82ebc5f29a2be6cc0400dd39306678aa7bd61539e329d6965d2';
const VECTOR_HASH_V2 = 'e419c6c72d1c197bac66564f29daa21af313af04344e3f47ad622457b6037510';
const GD_TEST = path.join(REPO_ROOT, 'clientGodot', 'tests', 'test_map_bake.gd');

describe('bakeInputHash: the Node twin of MapBake.hash_bytes', () => {
  it('gives the cross-language vector (CRLF text, a tab, non-ASCII) at look versions 1 and 2', () => {
    expect(bakeInputHash(VECTOR_TEXT, 1)).toBe(VECTOR_HASH_V1);
    expect(bakeInputHash(VECTOR_TEXT, 2)).toBe(VECTOR_HASH_V2);
    expect(bakeInputHash(VECTOR_TEXT.replaceAll('\r', ''), 2)).toBe(VECTOR_HASH_V2); // the LF form of the same text
    expect(bakeInputHash(Buffer.from(VECTOR_TEXT, 'utf8'), 2)).toBe(VECTOR_HASH_V2); // bytes work too
  });

  it('follows the look version and the content', () => {
    expect(bakeInputHash(VECTOR_TEXT, 3)).not.toBe(VECTOR_HASH_V2);
    expect(bakeInputHash(`${VECTOR_TEXT} `, 2)).not.toBe(VECTOR_HASH_V2);
    expect(bakeInputHash('{}', 1)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('pins the vector to the GDScript test: the same hex is there, and it is the vector of the CURRENT look version', () => {
    const gd = fs.readFileSync(GD_TEST, 'utf8');
    const gdHash = /const VECTOR_HASH := "([0-9a-f]{64})"/.exec(gd)?.[1];
    const gdVersion = Number(/assert_eq\(MapBake\.LOOK_BAKE_VERSION, (\d+)/.exec(gd)?.[1]);
    // whatever version the GDScript test asserts, its hex is the one Node computes for that version, and map_bake.gd is at that version
    expect(gdVersion).toBeGreaterThanOrEqual(1);
    expect(gdHash).toBe(bakeInputHash(VECTOR_TEXT, gdVersion));
    expect(lookBakeVersion()).toBe(gdVersion);
    expect(bakeInputHash(VECTOR_TEXT)).toBe(gdHash);
  });
});

describe('lookBakeVersion', () => {
  const gdWith = (text) => {
    const file = path.join(tempDir(), 'map_bake.gd');
    fs.writeFileSync(file, text);
    return file;
  };

  it('reads the constant from map_bake.gd (the real file, CRLF or LF)', () => {
    expect(fs.existsSync(MAP_BAKE_GD)).toBe(true);
    expect(lookBakeVersion()).toBeGreaterThanOrEqual(1);
    expect(lookBakeVersion(gdWith('class_name MapBake\r\n\r\nconst LOOK_BAKE_VERSION := 7\r\nconst MANIFEST_VERSION := 1\r\n'))).toBe(7);
    expect(lookBakeVersion(gdWith('## const LOOK_BAKE_VERSION := 3 in a comment\nconst LOOK_BAKE_VERSION : int = 12\n'))).toBe(12);
  });

  it('is a clear BAK-005 error when the file or the constant is missing', () => {
    expect(() => lookBakeVersion(gdWith('const MANIFEST_VERSION := 1\n'))).toThrow(/no line "const LOOK_BAKE_VERSION/);
    expect(() => lookBakeVersion(path.join(tempDir(), 'nope.gd'))).toThrow(/cannot read/);
    try {
      lookBakeVersion(gdWith(''));
    } catch (err) {
      expect(err.code).toBe('BAK-005');
    }
  });
});

describe('BAKED_LOOKS', () => {
  it('is exactly the one look the client defines (map_look.gd: MapLook.PARCHMENT, MapLook.make(&"parchment", ...)) and the baker draws it whatever the file says', () => {
    const lookGd = fs.readFileSync(path.join(REPO_ROOT, 'clientGodot', 'src', 'world', 'map_look.gd'), 'utf8');
    const defined = [...lookGd.matchAll(/^static var \w+: MapLook = MapLook\.make\(&"([a-z_]+)"/gm)].map((m) => m[1]);
    expect(defined, 'the one look the client defines').toEqual([...BAKED_LOOKS]);
    // bake_map.gd bakes MapLook.PARCHMENT and accepts --look as an ignored flag: a file without a `look` is parchment (kernel/look.js effectiveLook)
    const bakerGd = fs.readFileSync(path.join(REPO_ROOT, 'clientGodot', 'tools', 'bake_map.gd'), 'utf8');
    expect(bakerGd).toMatch(/MapLook\.PARCHMENT/);
    expect(bakerGd).toMatch(/"--look":\s+pass/);
  });
});

// ---- the state ------------------------------------------------------------------------------------

/** A bake written at look version 1 (the bakeState unit tests pass version: 1 explicitly, whatever map_bake.gd says now). */
const bakeV1 = (dir, text, opts = {}) => writeBake(dir, text, { version: 1, ...opts });

describe('bakeState', () => {
  const client = '{"mapId":"m","look":"parchment"}';

  it('fresh: the manifest hash and look version match and every tile is there', () => {
    const dir = path.join(tempDir(), 'm.bake');
    const s = bakeState(client, bakeV1(dir, client), { version: 1 });
    expect(s).toMatchObject({ state: 'fresh', tiles: 3, bytes: 12, version: 1, expectedVersion: 1, bakedAt: '2026-10-23T10:00:00' });
    expect(s.manifestHash).toBe(s.expectedHash);
  });

  it('the CR of a Windows checkout does not make it stale', () => {
    const dir = path.join(tempDir(), 'm.bake');
    expect(bakeState('{\r\n"a":1\r\n}', bakeV1(dir, '{\n"a":1\n}'), { version: 1 }).state).toBe('fresh');
  });

  it('stale: another client text, or another look version', () => {
    const dir = path.join(tempDir(), 'm.bake');
    const file = bakeV1(dir, client);
    expect(bakeState(`${client} `, file, { version: 1 })).toMatchObject({ state: 'stale', tiles: 3 });
    expect(bakeState(client, file, { version: 2 }).state).toBe('stale');
    expect(bakeState(client, bakeV1(dir, client, { version: 2 }), { version: 1 }).state).toBe('stale'); // baked by look version 2, now 1
  });

  it('missing: no manifest file (or no folder)', () => {
    const dir = tempDir();
    expect(bakeState(client, path.join(dir, 'm.bake', 'm.bake.json'), { version: 1 })).toMatchObject({ state: 'missing', manifestHash: null, tiles: 0 });
  });

  it('unreadable: not JSON, not a manifest, or tiles gone', () => {
    const dir = path.join(tempDir(), 'm.bake');
    const file = bakeV1(dir, client);
    fs.writeFileSync(file, '{ not json');
    expect(bakeState(client, file, { version: 1 })).toMatchObject({ state: 'unreadable', reason: expect.stringMatching(/not valid JSON/) });
    for (const patch of [{ version: 2 }, { input_hash: '' }, { lods: [] }, { lods: [{ tiles: 'x' }] }]) {
      bakeV1(dir, client, { patch });
      expect(bakeState(client, file, { version: 1 }).state, JSON.stringify(patch)).toBe('unreadable');
    }
    fs.writeFileSync(file, '[1,2]');
    expect(bakeState(client, file, { version: 1 }).state).toBe('unreadable');
    bakeV1(dir, client);
    fs.rmSync(path.join(dir, 'lod1'), { recursive: true });
    expect(bakeState(client, file, { version: 1 })).toMatchObject({ state: 'unreadable', reason: expect.stringMatching(/1 of 3 tile file/) });
  });

  it('reads the same shape the Godot baker writes (the committed walled_town bake, when this checkout has it)', () => {
    const dir = path.join(REPO_ROOT, 'shared', 'maps', 'walled_town');
    const client2 = path.join(dir, 'walled_town.client.json');
    const manifest = path.join(dir, 'walled_town.bake', 'walled_town.bake.json');
    if (!fs.existsSync(client2) || !fs.existsSync(manifest)) return;
    const s = bakeState(fs.readFileSync(client2, 'utf8'), manifest);
    // fresh against its client file (clientGodot test_map_bake.gd pins the same fact): the Node hash equals what Godot wrote
    expect(s.manifestHash).toBe(s.expectedHash);
    expect(s.state).toBe('fresh');
  });
});

// ---- finding and running Godot --------------------------------------------------------------------

describe('findGodot', () => {
  const existing = (...files) => (p) => files.includes(p);

  it('takes the first of: param, env MAP_AGENT_GODOT, env GODOT, the default install, godot on PATH', () => {
    const all = existing('P', 'M', 'G', GODOT_DEFAULT_EXE, 'onpath');
    const which = () => 'onpath';
    expect(findGodot({ param: 'P', env: { MAP_AGENT_GODOT: 'M', GODOT: 'G' }, exists: all, which })).toMatchObject({ exe: 'P', source: 'param' });
    expect(findGodot({ env: { MAP_AGENT_GODOT: 'M', GODOT: 'G' }, exists: all, which })).toMatchObject({ exe: 'M', source: 'env MAP_AGENT_GODOT' });
    expect(findGodot({ env: { GODOT: 'G' }, exists: all, which })).toMatchObject({ exe: 'G', source: 'env GODOT' });
    expect(findGodot({ env: {}, exists: all, which })).toMatchObject({ exe: GODOT_DEFAULT_EXE, source: 'default install' });
    expect(findGodot({ env: {}, exists: existing('onpath'), which })).toMatchObject({ exe: 'onpath', source: 'PATH' });
  });

  it('skips an env path that does not exist; an explicit --godot that does not exist is an error, not a fallback', () => {
    expect(findGodot({ env: { MAP_AGENT_GODOT: 'gone', GODOT: 'G' }, exists: existing('G'), which: () => null })).toMatchObject({ exe: 'G' });
    const none = findGodot({ param: 'gone', env: { GODOT: 'G' }, exists: existing('G'), which: () => 'onpath' });
    expect(none.exe).toBeNull();
    expect(none.tried).toEqual(['--godot gone']);
  });

  it('lists what it looked at when there is no Godot', () => {
    const none = findGodot({ env: {}, exists: () => false, which: () => null });
    expect(none.exe).toBeNull();
    expect(none.tried).toHaveLength(4);
    expect(none.tried.join(' ')).toContain('godot on PATH');
  });
});

describe('runGodot (driven with node as the "Godot")', () => {
  it('collects the output of stdout and stderr, ASCII-safe, and reports the exit code', async () => {
    const seen = [];
    const run = await runGodot(process.execPath, ['-e', 'console.log("hello"); console.error("caf\\u00e9"); process.exit(3)'], { onLine: (l) => seen.push(l) });
    expect(run).toMatchObject({ code: 3, timedOut: false });
    expect(run.tail.sort()).toEqual(['caf\\u00e9', 'hello']);
    expect(seen.sort()).toEqual(run.tail);
  });

  it('keeps only the last 60 lines', async () => {
    const run = await runGodot(process.execPath, ['-e', 'for (let i = 0; i < 200; i++) console.log("line " + i)']);
    expect(run.code).toBe(0);
    expect(run.tail).toHaveLength(TAIL_LINES);
    expect(run.tail.at(-1)).toBe('line 199');
    expect(run.tail[0]).toBe('line 140');
  });

  it('kills the whole process tree on a timeout (a child it started is gone too)', async () => {
    const script = 'const {spawn}=require("child_process"); const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); console.log("child "+c.pid); setInterval(()=>{},1000)';
    const run = await runGodot(process.execPath, ['-e', script], { timeoutMs: 1500 });
    expect(run.timedOut).toBe(true);
    expect(run.code).toBeNull();
    const childPid = Number(/child (\d+)/.exec(run.tail.join('\n'))?.[1]);
    expect(childPid).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 300));
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(alive(childPid)).toBe(false);
  });

  it('reports a program that cannot be started instead of throwing', async () => {
    const run = await runGodot(path.join(tempDir(), 'no-such-godot.exe'), []);
    expect(run.error).toMatch(/ENOENT/);
    expect(run.timedOut).toBe(false);
  });
});

// ---- the command, Godot stubbed -------------------------------------------------------------------

const original = { ...bakeDeps };
afterEach(() => Object.assign(bakeDeps, original));

/** A stub baker: parses --client/--out like the real one, writes a manifest (and tiles) the way `mode` says. `calls` records every invocation. */
function fakeGodot(mode = 'good', calls = []) {
  installFakeGodot(async (exe, args) => {
    calls.push(args);
    if (args.includes('--import') && mode !== 'fail') return okRun(['imported']);
    const [client, out] = [argOf(args, 'client'), argOf(args, 'out')];
    if (mode === 'fail') return failedRun(['bake_map: needs a real window (drop --headless)', 'ERROR: boom']);
    if (mode === 'timeout') return timedOutRun(['still rendering lod 1']);
    if (mode === 'spawn') return unstartableRun();
    if (mode === 'good' || mode === 'wrong-hash') {
      const text = fs.readFileSync(client, 'utf8');
      writeBake(out, mode === 'good' ? text : `${text} different`, { map: 'demo' });
    }
    return okRun(['bake_map: OK stub']);
  });
  return calls;
}

async function setup({ look = 'parchment' } = {}) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs, { exclude: ['apply', 'preview', 'query', 'validate'] }) // the real bake, info, compile; no validation or preview;
  const init = await cli('init', 'demo', '--territory', 'rect:4000x4000');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  const doc = fillDemo(dirs, 'demo', (model) => {
    if (look) model.look = look;
  });
  return { dirs, cli, doc, paths: workPaths(dirs.root, 'demo'), shared: sharedPaths(dirs.shared, 'demo') };
}

const codes = (envelope) => envelope.diagnostics.map((d) => d.code);

describe('bake: the happy path and freshness', () => {
  it('compiles, runs the baker on the compiled client file into out/<map>.bake, checks the manifest, notes it in meta and warns that nothing is published', async () => {
    const { cli, paths } = await setup();
    const calls = fakeGodot();
    const res = await cli('bake', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(0, 3)).toEqual(['--path', expect.stringMatching(/clientGodot$/), 'res://tools/bake_map.tscn']);
    expect(calls[0]).toContain('--');
    expect(calls[0]).toContain('--map=demo');
    expect(calls[0]).toContain(`--client=${paths.client}`);
    expect(calls[0]).toContain(`--out=${paths.bake}`);
    expect(path.isAbsolute(paths.client) && path.isAbsolute(paths.bake)).toBe(true);
    expect(JSON.parse(fs.readFileSync(paths.client, 'utf8')).look).toBe('parchment'); // it compiled first
    const r = res.envelope.result;
    expect(r).toMatchObject({ baked: true, state: 'fresh', look: 'parchment', tiles: 3, bytes: 12, godot: { exe: 'fake-godot', source: 'param' } });
    expect(r.manifestHash).toBe(r.expectedHash);
    expect(r.log).toContain('bake_map: OK stub');
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['BAK-101', 'BAK-103']));
    expect(res.envelope.diagnostics.find((d) => d.code === 'BAK-103').level).toBe('warn');
    const meta = JSON.parse(fs.readFileSync(path.join(paths.dir, 'meta.json'), 'utf8'));
    expect(meta.baked).toMatchObject({ inputHash: r.expectedHash, tiles: 3 });
  });

  it('a fresh bake is not redone (BAK-102, no Godot); --force bakes again', async () => {
    const { cli } = await setup();
    const calls = fakeGodot();
    await cli('bake', 'demo');
    const again = await cli('bake', 'demo');
    expect(again.exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(again.envelope.result).toMatchObject({ baked: false, state: 'fresh' });
    expect(codes(again.envelope)).toContain('BAK-102');
    const forced = await cli('bake', 'demo', '--force');
    expect(calls).toHaveLength(2);
    expect(forced.envelope.result.baked).toBe(true);
  });

  it('a changed map makes the bake stale and the next bake redoes it', async () => {
    const { cli, dirs } = await setup();
    const calls = fakeGodot();
    await cli('bake', 'demo');
    fillDemo(dirs, 'demo', (model) => {
      model.look = 'parchment';
      model.obstacleRects.push({ id: 'extra', x: 100, y: 100, width: 50, height: 50 });
    });
    const res = await cli('bake', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it('passes --godot, the timeout and the environment on', async () => {
    const { cli } = await setup();
    const seen = {};
    fakeGodot();
    bakeDeps.findGodot = (opts) => {
      Object.assign(seen, opts);
      return { exe: 'x', source: 'param', tried: [] };
    };
    const runs = [];
    const inner = bakeDeps.runGodot;
    bakeDeps.runGodot = (exe, args, opts) => {
      runs.push({ exe, timeoutMs: opts.timeoutMs });
      return inner(exe, args, opts);
    };
    await cli('bake', 'demo', '--godot', 'C:\\somewhere\\godot.exe', '--timeout-sec', '42');
    expect(seen.param).toBe('C:\\somewhere\\godot.exe');
    expect(runs).toEqual([{ exe: 'x', timeoutMs: 42_000 }]);
  });

  it('imports the Godot project first when clientGodot/.godot is missing', async () => {
    const { cli } = await setup();
    const calls = fakeGodot();
    bakeDeps.needsImport = () => true;
    const res = await cli('bake', 'demo');
    expect(res.exitCode).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(['--headless', '--path', expect.stringMatching(/clientGodot$/), '--import']);
    expect(calls[1]).toContain('res://tools/bake_map.tscn');
  });
});

describe('bake: the refusals and failures', () => {
  it('BAK-004: a map with an unknown look name is refused before Godot', async () => {
    const { cli } = await setup({ look: 'sepia' });
    const calls = fakeGodot();
    const res = await cli('bake', 'demo');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toContain('BAK-004');
    expect(calls).toHaveLength(0);
  });

  it('a map without a look (or with the stale default look) is parchment: it is baked, not refused', async () => {
    for (const look of ['', 'default']) {
      const { cli } = await setup({ look });
      const calls = fakeGodot();
      const res = await cli('bake', 'demo');
      expect(res.exitCode, look + JSON.stringify(res.envelope.diagnostics)).toBe(0);
      expect(codes(res.envelope), look).not.toContain('BAK-004');
      expect(res.envelope.result.look, look).toBe('parchment');
      expect(calls, look).toHaveLength(1);
    }
  });

  it('BAK-001: no Godot - the hint lists the places', async () => {
    const { cli } = await setup();
    fakeGodot();
    bakeDeps.findGodot = () => ({ exe: null, source: null, tried: ['--godot nope', 'godot on PATH'] });
    const res = await cli('bake', 'demo', '--godot', 'nope');
    expect(res.exitCode).toBe(1);
    const d = res.envelope.diagnostics.find((x) => x.code === 'BAK-001');
    expect(d.message).toContain('--godot nope');
    for (const place of ['--godot', 'MAP_AGENT_GODOT', 'GODOT', 'Godot_v4.7.2-stable_win64_console.exe', 'PATH']) expect(d.hint).toContain(place);
  });

  it('BAK-002: the baker exits non-zero, times out or cannot be started - the log tail is in the message and in result.log', async () => {
    for (const [mode, text] of [['fail', 'ERROR: boom'], ['timeout', 'timed out'], ['spawn', 'could not start']]) {
      const { cli, paths } = await setup();
      fakeGodot(mode);
      const res = await cli('bake', 'demo');
      expect(res.exitCode, mode).toBe(1);
      const d = res.envelope.diagnostics.find((x) => x.code === 'BAK-002');
      expect(d.message, mode).toContain(text);
      expect(res.envelope.result).toMatchObject({ baked: false, state: 'missing' });
      expect(fs.existsSync(paths.bakeManifest)).toBe(false);
      if (mode === 'fail') expect(res.envelope.result.log).toContain('ERROR: boom');
    }
  });

  it('BAK-002 also when the one-time project import fails (and the baker is not run)', async () => {
    const { cli } = await setup();
    const calls = fakeGodot('fail');
    bakeDeps.needsImport = () => true;
    const res = await cli('bake', 'demo');
    expect(res.exitCode).toBe(1);
    expect(calls).toHaveLength(1);
    expect(res.envelope.diagnostics.find((x) => x.code === 'BAK-002').message).toContain('import');
  });

  it('BAK-003: the baker exits 0 but the manifest is for other inputs, or there is none', async () => {
    for (const mode of ['wrong-hash', 'silent']) {
      const { cli, paths } = await setup();
      fakeGodot(mode);
      const res = await cli('bake', 'demo');
      expect(res.exitCode, mode).toBe(1);
      expect(codes(res.envelope), mode).toContain('BAK-003');
      expect(codes(res.envelope), mode).not.toContain('BAK-101');
      expect(res.envelope.result.baked).toBe(false);
      expect(JSON.parse(fs.readFileSync(path.join(paths.dir, 'meta.json'), 'utf8')).baked).toBeUndefined();
    }
  });
});

describe('bake --check and info', () => {
  it('--check: missing before a bake, fresh after, stale after a change; it never runs Godot and never compiles', async () => {
    const { cli, dirs, paths } = await setup();
    const calls = fakeGodot();
    const never = await cli('bake', 'demo', '--check');
    expect(never.exitCode).toBe(1);
    expect(never.envelope.result).toMatchObject({ check: true, state: 'missing', compile: 'never' });
    expect(fs.existsSync(paths.client)).toBe(false); // --check did not compile

    await cli('compile', 'demo');
    const missing = await cli('bake', 'demo', '--check');
    expect(missing.exitCode).toBe(1);
    expect(missing.envelope.result).toMatchObject({ state: 'missing', compile: 'fresh', look: 'parchment' });
    expect(codes(missing.envelope)).toContain('BAK-104');

    await cli('bake', 'demo');
    const fresh = await cli('bake', 'demo', '--check');
    expect(fresh.exitCode).toBe(0);
    expect(fresh.envelope.result).toMatchObject({ state: 'fresh', tiles: 3 });
    expect(fresh.envelope.diagnostics).toEqual([]);

    const clientText = fs.readFileSync(paths.client, 'utf8');
    fs.writeFileSync(paths.client, `${clientText} `);
    const stale = await cli('bake', 'demo', '--check');
    expect(stale.exitCode).toBe(1);
    expect(stale.envelope.result.state).toBe('stale');
    expect(calls).toHaveLength(1);
    expect(dirs).toBeTruthy();
  });

  it('--check on a map whose look is not baked (an unknown look name) is not a failure (nothing to bake), but says so', async () => {
    const { cli } = await setup({ look: 'sepia' });
    await cli('compile', 'demo');
    const res = await cli('bake', 'demo', '--check');
    expect(res.exitCode).toBe(0);
    expect(codes(res.envelope)).toContain('BAK-004');
  });

  it('info reports bake: none | fresh | stale', async () => {
    const { cli, paths } = await setup();
    fakeGodot();
    expect((await cli('info', 'demo')).envelope.result.summary.bake).toBe('none');
    await cli('bake', 'demo');
    const fresh = await cli('info', 'demo');
    expect(fresh.envelope.result.summary.bake).toBe('fresh');
    expect(fresh.envelope.result.bake).toMatchObject({ state: 'fresh', tiles: 3 });
    fs.appendFileSync(paths.client, ' ');
    expect((await cli('info', 'demo')).envelope.result.summary.bake).toBe('stale');
  });
});

describe('the BAK codes', () => {
  it('are registered with the levels the command uses', () => {
    const byCode = Object.fromEntries(codeCatalogue().map((c) => [c.code, c.level]));
    expect(byCode).toMatchObject({ 'BAK-001': 'error', 'BAK-002': 'error', 'BAK-003': 'error', 'BAK-004': 'error', 'BAK-005': 'error', 'BAK-101': 'info', 'BAK-102': 'info', 'BAK-103': 'warn', 'BAK-104': 'warn' });
  });
});

// ---- the real baker -------------------------------------------------------------------------------

const REAL_GODOT = process.env.MAP_AGENT_GODOT || process.env.GODOT || GODOT_DEFAULT_EXE;

describe('bake with the real Godot baker', () => {
  // A window opens and the render takes about a minute: it runs by default only where Godot is installed; MAP_AGENT_SLOW=0 skips it.
  it.skipIf(!fs.existsSync(REAL_GODOT) || process.env.MAP_AGENT_SLOW === '0')('bakes a tiny parchment map and the manifest it writes matches the Node hash', { timeout: 280_000 }, async () => {
    const { cli, paths } = await setup();
    const res = await cli('bake', 'demo', '--godot', REAL_GODOT, '--timeout-sec', '240');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics) + JSON.stringify(res.envelope.result?.log?.slice(-8))).toBe(0);
    expect(res.envelope.result).toMatchObject({ baked: true, state: 'fresh' });
    expect(res.envelope.result.tiles).toBeGreaterThan(0);
    const manifest = JSON.parse(fs.readFileSync(paths.bakeManifest, 'utf8'));
    expect(manifest.input_hash).toBe(bakeInputHash(fs.readFileSync(paths.client, 'utf8')));
    expect(manifest.look_bake_version).toBe(lookBakeVersion());
    for (const lod of manifest.lods) for (const tile of lod.tiles) expect(fs.existsSync(path.join(paths.bake, tile)), tile).toBe(true);
    expect((await cli('bake', 'demo', '--check')).exitCode).toBe(0);
  });
});
