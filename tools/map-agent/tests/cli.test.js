import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { runCli } from '../lib/cli/run.js';
import { loadRegistry, assertCommand } from '../lib/commands/_registry.js';
import { resolveRoots, checkMapId, DEFAULT_WORK_ROOT, DEFAULT_SHARED_DIR } from '../lib/doc/paths.js';
import { MAP_PARAM } from '../lib/cli/params.js';
import { AgentError } from '../lib/kernel/errors.js';
import { codeCatalogue, diag, registerCodes } from '../lib/kernel/diagnostics.js';
import { MapDocument } from '../lib/doc/MapDocument.js';
import { Territory } from '../lib/territory/Territory.js';
import { sha256Hex } from '../lib/kernel/hash.js';
import { makeCli, fixedClock, LATER_TRACK_COMMANDS } from './helpers/cli.js';
import { tempRoots, tempDir } from './helpers/tmp.js';
import { fillDemo, workDir } from './helpers/fixtures.js';

const R0_COMMANDS = ['compile', 'history', 'info', 'init', 'list', 'publish', 'redo', 'territory', 'undo'];

async function setup(opts) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs, { exclude: LATER_TRACK_COMMANDS, ...opts });
  return { dirs, cli };
}

async function initDemo(cli, spec = 'rect:4000x4000', ...extra) {
  const res = await cli('init', 'demo', '--territory', spec, ...extra);
  expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
  return res;
}

const codes = (envelope) => envelope.diagnostics.map((d) => d.code);

describe('the registry', () => {
  it('auto-discovers the R0 commands, and the later tracks add theirs without touching a shared index', async () => {
    const foundation = await loadRegistry({ exclude: LATER_TRACK_COMMANDS });
    expect(foundation.names()).toEqual(R0_COMMANDS);
    for (const later of LATER_TRACK_COMMANDS) expect(foundation.has(later), later).toBe(false);

    const full = await loadRegistry();
    expect(full.names()).toEqual([...R0_COMMANDS, ...LATER_TRACK_COMMANDS].sort());
  });

  it('every command follows the contract (name, summary, params, run, mutates)', async () => {
    const registry = await loadRegistry();
    for (const c of registry.list()) {
      expect(() => assertCommand(c, c.name, c.name)).not.toThrow();
    }
  });

  it('skips files starting with an underscore, rejects name mismatches, and lets extras replace commands', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, '_helper.js'), 'throw new Error("must not be imported");');
    fs.writeFileSync(path.join(dir, 'foo.js'), `export default { name: 'foo', summary: 's', params: {}, mutates: false, run() { return { result: 1 }; } };`);
    const registry = await loadRegistry({ commandsDir: dir });
    expect(registry.names()).toEqual(['foo']);

    fs.writeFileSync(path.join(dir, 'bar.js'), `export default { name: 'baz', summary: 's', params: {}, mutates: false, run() {} };`);
    await expect(loadRegistry({ commandsDir: dir })).rejects.toThrow(/must equal the file name/);

    const replaced = await loadRegistry({ commandsDir: dir, exclude: ['bar'], extra: [{ name: 'foo', summary: 'replaced', params: {}, mutates: false, run() {} }] });
    expect(replaced.get('foo').summary).toBe('replaced');
  });

  it('rejects malformed commands and reserved param names', () => {
    expect(() => assertCommand({ name: 'x', summary: 's', params: {}, run() {} }, 'x', 'x')).toThrow(/mutates/);
    expect(() => assertCommand({ name: 'x', summary: 's', params: { root: { type: 'string' } }, mutates: false, run() {} }, 'x', 'x')).toThrow(/reserved/);
    expect(() => assertCommand({ name: 'x', summary: '', params: {}, mutates: false, run() {} }, 'x', 'x')).toThrow(/summary/);
  });

  it('isMutating evaluates function-valued mutates', async () => {
    const registry = await loadRegistry();
    const territory = registry.get('territory');
    expect(registry.isMutating(territory, { action: 'show' })).toBe(false);
    expect(registry.isMutating(territory, { action: 'set' })).toBe(true);
    expect(registry.isMutating(registry.get('compile'), {})).toBe(true);
    expect(registry.isMutating(registry.get('info'), {})).toBe(false);
  });
});

describe('envelope, exit codes and argument handling', () => {
  it('a successful command: exit 0, ok:true, envelope keys in the documented order', async () => {
    const { cli } = await setup();
    const res = await initDemo(cli);
    expect(Object.keys(res.envelope)).toEqual(['ok', 'command', 'map', 'rev', 'result', 'diagnostics', 'artifacts']);
    expect(res.envelope).toMatchObject({ ok: true, command: 'init', map: 'demo', rev: 1 });
    expect(res.envelope.result).toMatchObject({ map: 'demo', name: 'Demo', navMeshPadding: 10 });
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['map', 'territory']);
    expect(JSON.parse(res.text)).toEqual(res.envelope);
    expect(res.text.startsWith('{\n  "ok": true')).toBe(true);
  });

  it('a failing command: exit 1, ok:false, result null, an error diagnostic with code, message, where', async () => {
    const { cli } = await setup();
    await initDemo(cli);
    const res = await cli('init', 'demo', '--territory', 'rect:100x100');
    expect(res.exitCode).toBe(1);
    expect(res.envelope).toMatchObject({ ok: false, command: 'init', map: 'demo', result: null });
    expect(res.envelope.diagnostics[0]).toMatchObject({ level: 'error', code: 'DOC-003', where: { kind: 'map', name: 'demo' } });
    expect(typeof res.envelope.diagnostics[0].message).toBe('string');
  });

  it('warnings do not fail a command (exit 0)', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fillDemo(dirs);
    const res = await cli('territory', 'demo', 'set', 'rect:100x100');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.diagnostics.map((d) => d.level)).toEqual(['warn']);
  });

  it('unknown command is CLI-001 (exit 1) and lists the commands', async () => {
    const { cli } = await setup();
    const res = await cli('frobnicate');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-001', level: 'error' });
    expect(res.envelope.diagnostics[0].hint).toContain('init');
  });

  it('invalid map ids are DOC-002', async () => {
    const { cli } = await setup();
    for (const bad of ['Demo', 'a b', '..', 'a/b', '_x', 'con', 'x'.repeat(65)]) {
      const res = await cli('info', bad);
      expect(res.exitCode, bad).toBe(1);
      expect(codes(res.envelope), bad).toEqual(['DOC-002']);
    }
    expect(checkMapId('hearthfield').ok).toBe(true);
    expect(checkMapId('a-b_c9').ok).toBe(true);
  });

  it('parameter errors are CLI-002 with path-qualified messages', async () => {
    const { cli } = await setup();
    let res = await cli('init', 'demo');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics.map((d) => d.message)).toEqual(['territory: required (or recreate the work copy from the published map with --from-published)']);

    res = await cli('init', 'demo', '--territory', 'rect:100x100', '--padding', 'abc');
    expect(res.envelope.diagnostics.map((d) => d.message)).toEqual(['padding: expected integer, got "abc"']);

    res = await cli('init', 'demo', '--territory', 'rect:100x100', '--padding', '500');
    expect(res.envelope.diagnostics.map((d) => d.message)).toEqual(['padding: expected <= 200, got 500']);

    res = await cli('init', 'demo', '--territory', 'rect:100x100', '--padding', '1.5');
    expect(res.envelope.diagnostics.map((d) => d.message)).toEqual(['padding: expected integer, got 1.5']);

    res = await cli('info');
    expect(res.envelope.diagnostics.map((d) => d.message)).toEqual(['map: required']);
    expect(res.envelope.diagnostics[0].where).toEqual({ kind: 'param', name: 'map' });
  });

  it('command-line problems (unknown flag, extra argument, missing flag value) are CLI-002', async () => {
    const { cli } = await setup();
    for (const argv of [['info', 'demo', '--bogus'], ['info', 'demo', 'extra'], ['init', 'demo', '--territory']]) {
      const res = await cli(...argv);
      expect(res.exitCode, argv.join(' ')).toBe(1);
      expect(codes(res.envelope), argv.join(' ')).toContain('CLI-002');
    }
    const both = await cli('info', 'demo', '--map', 'other');
    expect(both.envelope.diagnostics[0].message).toContain('given both');
  });

  it('flags may be given instead of positionals and in kebab-case', async () => {
    const { cli, dirs } = await setup();
    const res = await cli('init', '--map', 'demo', '--territory', 'rect:300x300', '--name', 'Flagged');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.name).toBe('Flagged');
    fillDemo(dirs);
    const pub = await cli('publish', 'demo', '--allow-existing', '--dry-run');
    expect(pub.envelope.diagnostics.map((d) => d.code)).toContain('PUB-109');
  });

  it('a leading --root/--shared before the command also works', async () => {
    const dirs = tempRoots();
    const res = await runCli(['--root', dirs.root, '--shared', dirs.shared, 'init', 'demo', '--territory', 'rect:300x300'], { env: {}, log: () => {} });
    expect(res.exitCode).toBe(0);
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'map.json'))).toBe(true);
    const eq = await runCli([`--root=${dirs.root}`, `--shared=${dirs.shared}`, 'list'], { env: {}, log: () => {} });
    expect(eq.envelope.result.work.map((w) => w.map)).toEqual(['demo']);
  });
});

describe('help', () => {
  it('lists every command with usage; "help <command>" and "--help" describe one; "help codes" lists the catalogue', async () => {
    const { cli } = await setup();
    const overview = await cli('help');
    expect(overview.exitCode).toBe(0);
    expect(overview.envelope.command).toBe('help');
    expect(overview.envelope.result.commands.map((c) => c.name)).toEqual(R0_COMMANDS);
    expect(overview.envelope.result.commands.find((c) => c.name === 'init').usage).toBe('init <map> [--territory <string>] [--from-published] [--name <string>] [--padding <integer>]');

    const init = await cli('help', 'init');
    expect(init.envelope.result.params.map((p) => p.name)).toEqual(['map', 'territory', 'fromPublished', 'name', 'padding']);
    expect(init.envelope.result.mutates).toBe(true);

    const flag = await cli('init', '--help');
    expect(flag.envelope.result.name).toBe('init');

    const codesOverview = await cli('help', 'codes');
    expect(codesOverview.exitCode).toBe(0);
    expect(codesOverview.envelope.result.areas.PUB).toBeGreaterThan(5);
    expect(codesOverview.envelope.result.codes).toBeUndefined();
    const codesHelp = await cli('help', 'codes:PUB');
    expect(codesHelp.envelope.result.codes.map((c) => c.code)).toContain('PUB-005');
    expect(codesHelp.envelope.result.codes.every((c) => c.code.startsWith('PUB-'))).toBe(true);

    const missing = await cli('help', 'nope');
    expect(missing.exitCode).toBe(1);
    expect(codes(missing.envelope)).toEqual(['CLI-001']);
  });

  it('no arguments at all prints the overview (exit 0)', async () => {
    const res = await runCli([], { env: {}, log: () => {} });
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.usage).toContain('map-agent');
  });
});

describe('R0 commands through the CLI', () => {
  it('info reports counts, territory, history and optional-command availability', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fillDemo(dirs);
    const res = await cli('info', 'demo');
    expect(res.exitCode).toBe(0);
    const r = res.envelope.result;
    expect(r).toMatchObject({ map: 'demo', name: 'Demo', navMeshPadding: 10, extraTopLevelKeys: [] });
    expect(r.counts).toMatchObject({ obstacleRects: 2, zones: 1, points: 1, bakedObstacles: 0, roads: 0 });
    expect(r.territory).toMatchObject({ kind: 'rect', width: 4000 });
    expect(r.history).toMatchObject({ canUndo: true, canRedo: false });
    expect(r.compiled).toBeNull();
    expect(r.published).toBeNull();
    expect(r.commands.optional).toEqual({ apply: false, validate: false, query: false, preview: false });
    expect(res.envelope.rev).toBe(r.rev);
  });

  it('info on a map whose territory.json is gone still answers, with a warning', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fs.rmSync(path.join(workDir(dirs), 'territory.json'));
    const res = await cli('info', 'demo');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.territory).toBeNull();
    expect(res.envelope.diagnostics[0]).toMatchObject({ level: 'warn', code: 'TERR-005' });
  });

  it('commands on an uninitialised map fail with DOC-001 and do not create a directory', async () => {
    const { cli, dirs } = await setup();
    for (const command of ['info', 'compile', 'undo', 'redo', 'history', 'publish']) {
      const res = await cli(command, 'ghost');
      expect(res.exitCode, command).toBe(1);
      expect(codes(res.envelope), command).toEqual(['DOC-001']);
    }
    expect(fs.existsSync(path.join(dirs.root, 'ghost'))).toBe(false);
  });

  it('territory show lists the polygons; set re-pins and reports shapes now outside', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fillDemo(dirs);
    const show = await cli('territory', 'demo');
    expect(show.envelope.result).toMatchObject({ kind: 'rect', spec: 'rect:4000x4000', polygons: expect.any(Array) });
    expect(show.envelope.result.polygons[0]).toHaveLength(4);

    await cli('compile', 'demo');
    const set = await cli('territory', 'demo', 'set', 'rect:1000x1000@-500,0');
    expect(set.exitCode).toBe(0);
    const r = set.envelope.result;
    expect(r.changed).toBe(true);
    expect(r.previous.spec).toBe('rect:4000x4000');
    expect(r.territory.spec).toBe('rect:1000x1000@-500,0');
    // content: rect (-500,0) inside; rect (800,600) outside; Spawn (0,1500) outside; zone Camp A (-300..300, -300..-100) straddles x=0
    expect(r.shapesOutside).toMatchObject({ outside: 2, partial: 1 });
    expect(r.shapesOutside.listed.map((e) => e.kind).sort()).toEqual(['point', 'rect', 'zone']);
    expect(r.compileStale).toBe(true);
    expect(set.envelope.diagnostics).toHaveLength(1);
    expect(set.envelope.diagnostics[0]).toMatchObject({ level: 'warn', code: 'TERR-101' });
    expect(Territory.load(path.join(workDir(dirs), 'territory.json')).spec).toBe('rect:1000x1000@-500,0');
    const info = await cli('info', 'demo');
    expect(info.envelope.result.compiled.fresh).toBe(false);
  });

  it('territory set with the same geometry reports changed:false and no warnings', async () => {
    const { cli } = await setup();
    await initDemo(cli);
    const set = await cli('territory', 'demo', 'set', 'rect:4000x4000');
    expect(set.envelope.result.changed).toBe(false);
    expect(set.envelope.diagnostics).toEqual([]);
  });

  it('territory set needs a spec, validates it, and "action" is restricted to show|set', async () => {
    const { cli } = await setup();
    await initDemo(cli);
    const noSpec = await cli('territory', 'demo', 'set');
    expect(noSpec.exitCode).toBe(1);
    expect(noSpec.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002', where: { kind: 'param', name: 'spec' } });
    const bad = await cli('territory', 'demo', 'set', 'hexagon:5');
    expect(codes(bad.envelope)).toEqual(['TERR-001']);
    const wrong = await cli('territory', 'demo', 'rect:100x100');
    expect(wrong.envelope.diagnostics[0].message).toBe('action: expected one of "show", "set", got "rect:100x100"');
  });

  it('territory set can repair a missing territory.json', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fs.rmSync(path.join(workDir(dirs), 'territory.json'));
    const set = await cli('territory', 'demo', 'set', 'rect:500x500');
    expect(set.exitCode).toBe(0);
    expect(set.envelope.result.previous).toBeNull();
  });

  it('compile writes the outputs and reports stats; a second compile is a no-op on every file', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fillDemo(dirs);
    const first = await cli('compile', 'demo');
    expect(first.exitCode).toBe(0);
    expect(first.envelope.result.stats.walkable.bounds).toEqual({ minX: -1990, minY: -1990, maxX: 1990, maxY: 1990 });
    expect(first.envelope.result.mapUpdated).toBe(true);
    expect(first.envelope.diagnostics.map((d) => d.code)).toEqual(['CMP-101']);
    expect(first.envelope.artifacts.map((a) => a.kind)).toEqual(['server-geojson', 'client-json']);
    const hashes = (e) => e.artifacts.map((a) => a.sha256);
    const second = await cli('compile', 'demo');
    expect(second.envelope.result.mapUpdated).toBe(false);
    expect(second.envelope.diagnostics).toEqual([]);
    expect(hashes(second.envelope)).toEqual(hashes(first.envelope));
    expect(second.envelope.rev).toBe(first.envelope.rev);
    const info = await cli('info', 'demo');
    expect(info.envelope.result.compiled.fresh).toBe(true);
    expect(info.envelope.result.counts.bakedObstacles).toBe(2);
  });

  it('compile with a damaged territory.json reports TERR-004 / TERR-005', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    const file = path.join(workDir(dirs), 'territory.json');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"rect:4000x4000"', '"rect:9x9"').replace(/"fingerprint": "[0-9a-f]+"/, '"fingerprint": "0000000000000000"'));
    expect(codes((await cli('compile', 'demo')).envelope)).toEqual(['TERR-004']);
    fs.rmSync(file);
    expect(codes((await cli('compile', 'demo')).envelope)).toEqual(['TERR-005']);
  });

  it('undo / redo / history work through the CLI', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fillDemo(dirs);
    await cli('compile', 'demo');
    let info = await cli('info', 'demo');
    expect(info.envelope.result.counts.bakedObstacles).toBe(2);

    const undo = await cli('undo', 'demo');
    expect(undo.exitCode).toBe(0);
    expect(undo.envelope.result).toMatchObject({ restored: 'fill demo content', canUndo: true, canRedo: true });
    info = await cli('info', 'demo');
    expect(info.envelope.result.counts.bakedObstacles).toBe(0);

    const redo = await cli('redo', 'demo');
    expect(redo.envelope.result.restored).toMatch(/^compile/);
    info = await cli('info', 'demo');
    expect(info.envelope.result.counts.bakedObstacles).toBe(2);

    const undo2 = await cli('undo', 'demo', '--steps', '2');
    expect(undo2.exitCode).toBe(0);
    const tooFar = await cli('undo', 'demo');
    expect(tooFar.exitCode).toBe(1);
    expect(codes(tooFar.envelope)).toEqual(['DOC-006']);
    await cli('redo', 'demo', '--steps', '2');
    const noRedo = await cli('redo', 'demo');
    expect(codes(noRedo.envelope)).toEqual(['DOC-007']);

    const history = await cli('history', 'demo');
    expect(history.exitCode).toBe(0);
    const kinds = history.envelope.result.entries.map((e) => e.kind);
    expect(kinds).toContain('init');
    expect(kinds).toContain('undo');
    expect(kinds).toContain('redo');
    expect(history.envelope.result.entries.filter((e) => e.current)).toHaveLength(1);
    const limited = await cli('history', 'demo', '--limit', '2');
    expect(limited.envelope.result.entries).toHaveLength(2);
  });

  it('list shows working copies and published maps; works on an empty root', async () => {
    const { cli, dirs } = await setup();
    const empty = await cli('list');
    expect(empty.envelope.result).toMatchObject({ work: [], published: [] });
    await initDemo(cli);
    fillDemo(dirs);
    await cli('publish', 'demo');
    fs.mkdirSync(path.join(dirs.shared, 'archive', 'old_map'), { recursive: true }); // nested archive: not listed
    fs.mkdirSync(path.join(dirs.shared, 'other'), { recursive: true });
    fs.writeFileSync(path.join(dirs.shared, 'other', 'other.json'), '{}');
    const res = await cli('list');
    expect(res.envelope.result.work).toEqual([expect.objectContaining({ map: 'demo', name: 'Demo', compiled: true, published: expect.objectContaining({ rev: expect.any(Number) }) })]);
    expect(res.envelope.result.published).toEqual([
      { map: 'demo', server: true, client: true, territory: true, render: false, workCopy: true },
      { map: 'other', server: false, client: false, territory: false, render: false, workCopy: false },
    ]);
    expect(res.envelope.rev).toBeNull();
    expect(res.envelope.map).toBeNull();
  });
});

describe('output hygiene', () => {
  it('stdout JSON is ASCII-only even when the data is not; the files keep the Unicode', async () => {
    const { cli, dirs } = await setup();
    const name = 'Café ☃ \u{1F600}';
    const res = await cli('init', 'demo', '--territory', 'rect:300x300', '--name', name);
    expect(res.exitCode).toBe(0);
    expect(res.text).toMatch(/^[\x00-\x7f]*$/);
    expect(JSON.parse(res.text).result.name).toBe(name);
    expect(JSON.parse(fs.readFileSync(path.join(workDir(dirs), 'map.json'), 'utf8')).name).toBe(name);
  });

  it('a result larger than the limit goes to out/last-result.json with a summary and its path', async () => {
    const { cli, dirs } = await setup(undefined);
    await initDemo(cli, 'blob:4000x4000:seed=7');
    const big = await makeCli(dirs, { exclude: LATER_TRACK_COMMANDS, maxInline: 800 });
    const res = await big('territory', 'demo');
    expect(res.exitCode).toBe(0);
    expect(res.text.length).toBeLessThan(2500);
    expect(res.envelope.result).toMatchObject({ truncated: true, path: path.join(workDir(dirs), 'out', 'last-result.json'), resultKeys: { polygons: expect.stringMatching(/^array/) } });
    const full = JSON.parse(fs.readFileSync(res.envelope.result.path, 'utf8'));
    expect(full.result.polygons[0].length).toBeGreaterThanOrEqual(24);
    expect(res.envelope.artifacts.at(-1)).toMatchObject({ kind: 'full-result', path: res.envelope.result.path });
    expect(codes(res.envelope)).toContain('CLI-101');
    expect(res.envelope.diagnostics.find((d) => d.code === 'CLI-101').level).toBe('info');
  });

  it('a result under the limit is printed as is; a map-less command spills next to the work root', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    const res = await cli('territory', 'demo');
    expect(res.envelope.result.truncated).toBeUndefined();
    const tiny = await makeCli(dirs, { exclude: LATER_TRACK_COMMANDS, maxInline: 50 });
    const list = await tiny('list');
    expect(list.envelope.result.truncated).toBe(true);
    expect(list.envelope.result.path).toBe(path.join(dirs.root, 'last-result.json'));
  });
});

describe('roots and environment', () => {
  it('flag > environment variable > default; relative paths resolve against cwd', () => {
    expect(resolveRoots({ env: {} })).toEqual({ root: DEFAULT_WORK_ROOT, shared: DEFAULT_SHARED_DIR });
    expect(DEFAULT_WORK_ROOT.replace(/\\/g, '/')).toMatch(/tools\/map-agent\/work$/);
    expect(DEFAULT_SHARED_DIR.replace(/\\/g, '/')).toMatch(/shared\/maps$/);
    const cwd = path.resolve('/some/cwd');
    expect(resolveRoots({ env: { MAP_AGENT_ROOT: 'envroot', MAP_AGENT_SHARED: '/envshared' }, cwd })).toEqual({ root: path.resolve(cwd, 'envroot'), shared: path.resolve('/envshared') });
    expect(resolveRoots({ root: 'flagroot', shared: 'flagshared', env: { MAP_AGENT_ROOT: 'envroot', MAP_AGENT_SHARED: 'envshared' }, cwd })).toEqual({ root: path.resolve(cwd, 'flagroot'), shared: path.resolve(cwd, 'flagshared') });
  });

  it('MAP_AGENT_ROOT / MAP_AGENT_SHARED are honoured by the runner, flags override them', async () => {
    const a = tempRoots();
    const b = tempRoots();
    const env = { MAP_AGENT_ROOT: a.root, MAP_AGENT_SHARED: a.shared };
    const viaEnv = await runCli(['init', 'demo', '--territory', 'rect:300x300'], { env, log: () => {} });
    expect(viaEnv.exitCode).toBe(0);
    expect(fs.existsSync(path.join(a.root, 'demo', 'map.json'))).toBe(true);
    const viaFlag = await runCli(['init', 'demo', '--territory', 'rect:300x300', '--root', b.root], { env, log: () => {} });
    expect(viaFlag.exitCode).toBe(0);
    expect(fs.existsSync(path.join(b.root, 'demo', 'map.json'))).toBe(true);
    const list = await runCli(['list'], { env, log: () => {} });
    expect(list.envelope.result).toMatchObject({ root: a.root, shared: a.shared });
  });
});

describe('the runner pipeline (stub commands)', () => {
  const stub = (over) => ({ name: 'stub', summary: 'stub', params: { map: MAP_PARAM }, mutates: false, run: () => ({ result: 1 }), ...over });

  it('an unexpected exception becomes CLI-006, exit 1, ASCII-only stdout, the stack only on the logger', async () => {
    const dirs = tempRoots();
    const logs = [];
    const registry = await loadRegistry({ extra: [stub({ run: () => { throw new Error('kaput é'); } })] });
    const res = await runCli(['stub', 'demo', '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, log: (m) => logs.push(m) });
    expect(res.exitCode).toBe(1);
    expect(res.envelope.ok).toBe(false);
    expect(res.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-006', level: 'error' });
    expect(res.text).toMatch(/^[\x00-\x7f]*$/);
    expect(res.text).not.toContain('at ');
    expect(logs.join('\n')).toContain('kaput');
  });

  it('an AgentError becomes its diagnostic; extra diagnostics ride along; an unregistered code becomes CLI-006', async () => {
    const dirs = tempRoots();
    const registry = await loadRegistry({
      extra: [
        stub({ name: 'thrower', run: () => { throw new AgentError('TERR-003', 'bad shape', { where: { kind: 'territory', index: 2 }, hint: 'fix it', diagnostics: [diag('TERR-101', 'also this')] }); } }),
        stub({ name: 'rogue', run: () => { throw new AgentError('ZZZ-999', 'unregistered'); } }),
      ],
    });
    const run = (name) => runCli([name, 'demo', '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, log: () => {} });
    const res = await run('thrower');
    expect(res.envelope.diagnostics).toEqual([
      { level: 'error', code: 'TERR-003', message: 'bad shape', where: { kind: 'territory', index: 2 }, hint: 'fix it' },
      expect.objectContaining({ code: 'TERR-101', message: 'also this' }),
    ]);
    const rogue = await run('rogue');
    expect(rogue.envelope.diagnostics[0].code).toBe('CLI-006');
    expect(rogue.envelope.diagnostics[0].message).toContain('not registered');
  });

  it('a command can fail softly with ok:false, and error diagnostics imply ok:false', async () => {
    const dirs = tempRoots();
    const registry = await loadRegistry({
      extra: [
        stub({ name: 'soft', run: () => ({ ok: false, result: { why: 'because' } }) }),
        stub({ name: 'diagnosed', run: () => ({ result: 1, diagnostics: [diag('TERR-003', 'x')] }) }),
        stub({ name: 'warned', run: () => ({ result: 1, diagnostics: [diag('TERR-101', 'x')] }) }),
      ],
    });
    const run = (name) => runCli([name, 'demo', '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, log: () => {} });
    expect(await run('soft')).toMatchObject({ exitCode: 1, envelope: { ok: false, result: { why: 'because' } } });
    expect(await run('diagnosed')).toMatchObject({ exitCode: 1, envelope: { ok: false } });
    expect(await run('warned')).toMatchObject({ exitCode: 0, envelope: { ok: true } });
  });

  it('mutating commands run under the work-dir lock, read-only ones do not; ctx has the documented fields', async () => {
    const dirs = tempRoots();
    const seen = {};
    const registry = await loadRegistry({
      extra: [
        stub({ name: 'writer', mutates: true, run: (ctx) => { seen.writer = fs.existsSync(ctx.paths.lock); seen.ctx = ctx; return { result: 1 }; } }),
        stub({ name: 'reader', mutates: false, run: (ctx) => { seen.reader = fs.existsSync(ctx.paths.lock); return { result: 1 }; } }),
      ],
    });
    const cli = (...argv) => runCli([...argv, '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, now: fixedClock(), log: () => {} });
    await cli('init', 'demo', '--territory', 'rect:300x300');
    await cli('writer', 'demo');
    await cli('reader', 'demo');
    expect(seen.writer).toBe(true);
    expect(seen.reader).toBe(false);
    expect(fs.existsSync(path.join(workDir(dirs), '.lock'))).toBe(false);
    const ctx = seen.ctx;
    expect(ctx).toMatchObject({ map: 'demo', root: dirs.root, shared: dirs.shared, dir: workDir(dirs) });
    expect(ctx.paths.map).toBe(path.join(workDir(dirs), 'map.json'));
    expect(ctx.sharedPaths.map).toBe(path.join(dirs.shared, 'demo', 'demo.json'));
    expect(ctx.has('init')).toBe(true);
    expect(ctx.has('nope')).toBe(false);
    expect(typeof ctx.now().getTime()).toBe('number');
  });

  it('ctx.invoke runs another command through the same pipeline and shares the loaded document', async () => {
    const dirs = tempRoots();
    let inner;
    const registry = await loadRegistry({
      extra: [
        stub({
          name: 'outer',
          mutates: true,
          run: async (ctx) => {
            ctx.doc.model.name = 'Changed In Memory'; // not committed yet
            inner = await ctx.invoke('info', { map: ctx.map });
            const bad = await ctx.invoke('info', {});
            return { result: { bad: bad.diagnostics.map((d) => d.code) } };
          },
        }),
      ],
    });
    const cli = (...argv) => runCli([...argv, '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, log: () => {} });
    await cli('init', 'demo', '--territory', 'rect:300x300');
    const res = await cli('outer', 'demo');
    expect(inner.ok).toBe(true);
    expect(inner.result.name).toBe('Changed In Memory'); // same MapDocument instance
    expect(res.envelope.result.bad).toEqual(['CLI-002']);
  });

  it('ctx.tryTerritory returns the territory, or the TERR-004/005 AgentError instead of throwing', async () => {
    const dirs = tempRoots();
    const seen = [];
    const registry = await loadRegistry({ extra: [stub({ name: 'probe', run: (ctx) => { const r = ctx.tryTerritory(); seen.push({ territory: r.territory?.spec ?? null, error: r.error?.code ?? null }); return { result: {} }; } })] });
    const cli = (...argv) => runCli([...argv, '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, log: () => {} });
    await cli('init', 'demo', '--territory', 'rect:300x300');
    await cli('probe', 'demo');
    fs.rmSync(path.join(workDir(dirs), 'territory.json'));
    await cli('probe', 'demo');
    fs.writeFileSync(path.join(workDir(dirs), 'territory.json'), '{ not json');
    await cli('probe', 'demo');
    expect(seen).toEqual([{ territory: 'rect:300x300', error: null }, { territory: null, error: 'TERR-005' }, { territory: null, error: 'TERR-004' }]);
  });

  it('commands without a map param get ctx.map === null and ctx.doc throws a clear error', async () => {
    const dirs = tempRoots();
    let ctxMap;
    const registry = await loadRegistry({ extra: [stub({ name: 'mapless', params: {}, run: (ctx) => { ctxMap = ctx.map; return { result: ctx.doc }; } })] });
    const res = await runCli(['mapless', '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, log: () => {} });
    expect(ctxMap).toBeNull();
    expect(res.envelope.diagnostics[0].code).toBe('CLI-006');
  });
});

describe('a broken command module', () => {
  it('still produces an envelope (CLI-006, exit 1) instead of crashing the process', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'oops.js'), 'export default {{{ not javascript');
    const res = await runCli(['list'], { env: {}, registry: loadRegistry({ commandsDir: dir }), log: () => {} });
    expect(res.exitCode).toBe(1);
    expect(res.envelope).toMatchObject({ ok: false, command: 'cli' });
    expect(res.envelope.diagnostics[0].code).toBe('CLI-006');
    expect(res.text).toMatch(/^[ -]*$/);
  });
});

describe('diagnostic catalogue', () => {
  it('has the R0 areas, every entry well formed, and rejects unknown/conflicting registrations', () => {
    const catalogue = codeCatalogue();
    const areas = new Set(catalogue.map((c) => c.code.split('-')[0]));
    for (const area of ['DOC', 'TERR', 'CMP', 'PUB', 'CLI']) expect(areas.has(area), area).toBe(true);
    for (const c of catalogue) {
      expect(c.code).toMatch(/^[A-Z]{2,5}-\d{3}$/);
      expect(['error', 'warn', 'info']).toContain(c.level);
      expect(c.summary.length).toBeGreaterThan(5);
      expect(c.summary).toMatch(/^[\x20-\x7e]*$/); // ASCII
    }
    expect(() => diag('NOPE-001', 'x')).toThrow(/unregistered/);
    expect(() => registerCodes({ 'bad code': { level: 'error', summary: 'x' } })).toThrow(/invalid diagnostic code/);
    expect(() => registerCodes({ 'DOC-001': { level: 'warn', summary: 'different' } })).toThrow(/already registered/);
    expect(() => registerCodes({ 'DOC-001': { level: 'error', summary: catalogue.find((c) => c.code === 'DOC-001').summary } })).not.toThrow(); // idempotent
    registerCodes({ 'ZZ-001': { level: 'info', summary: 'a track registers its own codes' } });
    expect(diag('ZZ-001', 'hello').level).toBe('info');
  });

  it('diag() fills where/hint defaults and honours a level override', () => {
    expect(diag('DOC-001', 'm')).toEqual({ level: 'error', code: 'DOC-001', message: 'm', where: { kind: 'map' } });
    expect(diag('DOC-001', 'm', { level: 'warn', where: { kind: 'file', name: 'x' }, hint: 'h' })).toEqual({ level: 'warn', code: 'DOC-001', message: 'm', where: { kind: 'file', name: 'x' }, hint: 'h' });
  });
});

describe('init details', () => {
  it('sets padding 10 by default (MapModel default 24 is a trap), honours --padding and --name, titles the id by default', async () => {
    const { cli, dirs } = await setup();
    await cli('init', 'whispering_forest-2', '--territory', 'rect:300x300');
    const doc = MapDocument.load(workDir(dirs, 'whispering_forest-2'));
    expect(doc.model.navMeshPadding).toBe(10);
    expect(doc.model.name).toBe('Whispering Forest 2');
    expect(doc.model.mapId).toBe('whispering_forest-2');
    await cli('init', 'custom', '--territory', 'rect:300x300', '--padding', '24', '--name', 'Custom');
    const custom = MapDocument.load(workDir(dirs, 'custom'));
    expect(custom.model.navMeshPadding).toBe(24);
    expect(custom.model.name).toBe('Custom');
  });

  it('writes a territory.json that matches the spec and journals the territory', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli, 'blob:4000x4000:seed=7');
    const t = Territory.load(path.join(workDir(dirs), 'territory.json'));
    expect(t.spec).toBe('blob:4000x4000:seed=7');
    expect(t.kind).toBe('blob');
    const doc = MapDocument.load(workDir(dirs));
    expect(doc.readJournal().map((e) => e.kind)).toEqual(['init', 'territory']);
    expect(doc.readJournal()[1].fingerprint).toBe(t.fingerprint);
  });

  it('an invalid territory spec creates nothing', async () => {
    const { cli, dirs } = await setup();
    const res = await cli('init', 'demo', '--territory', 'rect:oops');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(['TERR-001']);
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'map.json'))).toBe(false);
  });

  it('polygon:<file> resolves against the command cwd', async () => {
    const { dirs } = await setup();
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, 'outline.json'), JSON.stringify([[0, 0], [1000, 0], [1200, 800], [300, 1100]]));
    const cli = await makeCli(dirs, { exclude: LATER_TRACK_COMMANDS, cwd });
    const res = await cli('init', 'demo', '--territory', 'polygon:outline.json');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.territory).toMatchObject({ kind: 'polygon', vertices: 4 });
  });

  it('warns when a published map with this id already exists in the shared dir', async () => {
    const { cli, dirs } = await setup();
    fs.mkdirSync(path.join(dirs.shared, 'demo'));
    fs.writeFileSync(path.join(dirs.shared, 'demo', 'demo.json'), '{}');
    const res = await cli('init', 'demo', '--territory', 'rect:300x300');
    expect(res.exitCode).toBe(0);
    expect(codes(res.envelope)).toEqual(['DOC-102']);
  });
});

describe('concurrent in-process commands on one map', () => {
  it('serialise on the lock: two compiles at once both succeed and leave a consistent map', async () => {
    const { cli, dirs } = await setup();
    await initDemo(cli);
    fillDemo(dirs);
    const [a, b] = await Promise.all([cli('compile', 'demo'), cli('compile', 'demo')]);
    expect(a.exitCode).toBe(0);
    expect(b.exitCode).toBe(0);
    const doc = MapDocument.load(workDir(dirs));
    expect(doc.externalEdit).toBe(false);
    expect(sha256Hex(fs.readFileSync(path.join(workDir(dirs), 'map.json')))).toBe(doc.hash);
    expect(fs.existsSync(path.join(workDir(dirs), '.lock'))).toBe(false);
  });
});

describe('seeded ids keep fixtures stable', () => {
  it('fillDemo produces the same map text for the same input', async () => {
    const one = await setup();
    const two = await setup();
    await initDemo(one.cli);
    await initDemo(two.cli);
    expect(fillDemo(one.dirs).text).toBe(fillDemo(two.dirs).text);
  });
});
