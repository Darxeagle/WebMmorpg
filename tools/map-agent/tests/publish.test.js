import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../lib/doc/MapDocument.js';
import { sha256Hex } from '../lib/kernel/hash.js';
import { Territory } from '../lib/territory/Territory.js';
import { MAP_PARAM } from '../lib/cli/params.js';
import { diag } from '../lib/kernel/diagnostics.js';
import { LOCATION_TESTS_COMMAND } from '../lib/compile/publish.js';
import { makeCli, LATER_TRACK_COMMANDS } from './helpers/cli.js';
import { tempRoots } from './helpers/tmp.js';
import { fillDemo, workDir } from './helpers/fixtures.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** A stub `validate` command; `behaviour(args)` returns { ok?, diagnostics? } and calls are recorded. */
function validateStub(behaviour, calls = []) {
  return {
    name: 'validate',
    summary: 'stub',
    params: { map: MAP_PARAM },
    mutates: false,
    run: (ctx, args) => {
      calls.push(args);
      return behaviour(ctx, args);
    },
  };
}

/** A stub `preview` command that writes `bytes` to the requested `out` path. */
function previewStub(behaviour, calls = []) {
  return {
    name: 'preview',
    summary: 'stub',
    params: { map: MAP_PARAM, out: { type: 'string', required: true } },
    mutates: false,
    run: (ctx, args) => {
      calls.push(args);
      return behaviour(ctx, args);
    },
  };
}

async function setup({ id = 'demo', extra, spec = 'rect:4000x4000', content = true } = {}) {
  const dirs = tempRoots();
  // The foundation is tested in isolation: the real validate/preview/query/apply are excluded and only the stubs in `extra`
  // stand in (the real ones are covered by tests/integration/publish.real.test.js).
  const cli = await makeCli(dirs, { extra, exclude: LATER_TRACK_COMMANDS });
  const init = await cli('init', id, '--territory', spec);
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  if (content) fillDemo(dirs, id);
  const shared = path.join(dirs.shared, id);
  const read = (name) => fs.readFileSync(path.join(shared, name));
  return { dirs, cli, shared, read, work: workDir(dirs, id), id };
}

const codes = (envelope) => envelope.diagnostics.map((d) => d.code);
const level = (envelope, code) => envelope.diagnostics.find((d) => d.code === code)?.level;

describe('publish: the happy path', () => {
  it('compiles again and writes <id>.json, .server.geojson, .client.json and .territory.json atomically', async () => {
    const { cli, shared, read, work, dirs } = await setup();
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope.result.published).toBe(true);
    expect(fs.readdirSync(shared).sort()).toEqual(['demo.client.json', 'demo.json', 'demo.server.geojson', 'demo.territory.json']);
    expect(fs.readdirSync(shared).filter((n) => n.endsWith('.tmp'))).toEqual([]);

    // byte-for-byte what the working copy compiled
    expect(Buffer.compare(read('demo.json'), fs.readFileSync(path.join(work, 'map.json')))).toBe(0);
    expect(Buffer.compare(read('demo.server.geojson'), fs.readFileSync(path.join(work, 'out', 'demo.server.geojson')))).toBe(0);
    expect(Buffer.compare(read('demo.client.json'), fs.readFileSync(path.join(work, 'out', 'demo.client.json')))).toBe(0);
    expect(read('demo.territory.json').toString()).toBe(Territory.fromSpec('rect:4000x4000').serialize());
    expect(JSON.parse(read('demo.server.geojson')).features[0].properties.layer).toBe('walkable');
    expect(JSON.parse(read('demo.json')).bakedObstacles).toHaveLength(2);

    // artifacts and the recorded base sha
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['territory', 'map', 'client-json', 'server-geojson']);
    const doc = MapDocument.load(work);
    expect(doc.meta.published).toMatchObject({ sha256: sha256Hex(read('demo.json')), rev: doc.rev, dir: shared });
    expect(doc.meta.published.at).toMatch(/^2026-/);
    expect(doc.readJournal().at(-1)).toMatchObject({ kind: 'publish' });
    expect(fs.existsSync(path.join(dirs.root, 'demo', '.lock'))).toBe(false);
  });

  it('with no validate/preview command yet it says so with info diagnostics and writes no render', async () => {
    const { cli, shared } = await setup();
    const res = await cli('publish', 'demo');
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['PUB-101', 'PUB-102']));
    expect(level(res.envelope, 'PUB-101')).toBe('info');
    expect(level(res.envelope, 'PUB-102')).toBe('info');
    expect(fs.existsSync(path.join(shared, 'demo.render.png'))).toBe(false);
    expect(res.envelope.result.validation).toEqual({ ran: false, ok: null, errors: 0, warnings: 0 });
  });

  it('re-runs compile itself: a stale or tampered out/ file is never copied', async () => {
    const { cli, read, work } = await setup();
    await cli('compile', 'demo');
    fs.writeFileSync(path.join(work, 'out', 'demo.server.geojson'), 'GARBAGE');
    fs.writeFileSync(path.join(work, 'out', 'demo.client.json'), 'GARBAGE');
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(read('demo.server.geojson').toString()).not.toBe('GARBAGE');
    expect(JSON.parse(read('demo.client.json')).mapId).toBe('demo');
  });

  it('publishing even works without a prior compile and refreshes the baked obstacles', async () => {
    const { cli, read } = await setup();
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(read('demo.json')).bakedObstacles).toHaveLength(2);
  });

  it('is a no-op when nothing changed: identical files are not rewritten, no backup directory is made, PUB-111 says so', async () => {
    const { cli, shared, read, work } = await setup();
    const firstRun = await cli('publish', 'demo');
    expect(firstRun.envelope.result.unchanged).toBe(false);
    const first = fs.readdirSync(shared).map((n) => [n, read(n), fs.statSync(path.join(shared, n)).mtimeMs]);
    const recordBefore = JSON.stringify(MapDocument.load(work).meta.published);
    const again = await cli('publish', 'demo'); // no --allow-existing needed: the sha matches the recorded one
    expect(again.exitCode, JSON.stringify(again.envelope.diagnostics)).toBe(0);
    for (const [name, bytes, mtime] of first) {
      expect(Buffer.compare(read(name), bytes), name).toBe(0);
      expect(fs.statSync(path.join(shared, name)).mtimeMs, `${name} was rewritten`).toBe(mtime);
    }
    expect(codes(again.envelope)).toContain('PUB-111');
    expect(codes(again.envelope)).not.toContain('PUB-104');
    expect(again.envelope.diagnostics.find((d) => d.code === 'PUB-111').level).toBe('info');
    expect(again.envelope.result).toMatchObject({ published: true, unchanged: true, backupDir: null });
    expect(again.envelope.result.files.every((f) => f.written === false)).toBe(true);
    expect(fs.readdirSync(path.join(work, 'backups'))).toEqual([]);
    expect(JSON.stringify(MapDocument.load(work).meta.published)).toBe(recordBefore); // not even the publish record moved
    expect(again.envelope.result.summary).toMatchObject({ published: true, unchanged: true, filesWritten: 0, backedUp: false });
  });

  it('only the files that differ are backed up and rewritten', async () => {
    const { cli, shared, read, work } = await setup();
    await cli('publish', 'demo');
    const territoryBefore = read('demo.territory.json');
    const doc = MapDocument.load(work);
    doc.model.addRect({ centerX: 10, centerY: 10, width: 60, height: 60, rotationDeg: 0 });
    doc.commit('one more rect');
    const again = await cli('publish', 'demo');
    expect(again.exitCode, JSON.stringify(again.envelope.diagnostics)).toBe(0);
    expect(codes(again.envelope)).not.toContain('PUB-111');
    expect(codes(again.envelope)).toContain('PUB-104');
    const backupDir = again.envelope.result.backupDir;
    expect(fs.readdirSync(backupDir).sort()).toEqual(['demo.client.json', 'demo.json', 'demo.server.geojson']); // the territory did not change
    expect(Buffer.compare(read('demo.territory.json'), territoryBefore)).toBe(0);
    const byName = Object.fromEntries(again.envelope.result.files.map((f) => [f.name, f.written]));
    expect(byName).toEqual({ 'demo.territory.json': false, 'demo.json': true, 'demo.client.json': true, 'demo.server.geojson': true });
    expect(path.dirname(backupDir)).toBe(path.join(work, 'backups'));
    expect(fs.readdirSync(shared).length).toBe(4);
  });

  it('two independent working copies with the same content publish byte-identical files', async () => {
    const a = await setup();
    const b = await setup();
    await a.cli('publish', 'demo');
    await b.cli('publish', 'demo');
    for (const name of fs.readdirSync(a.shared)) expect(Buffer.compare(a.read(name), b.read(name)), name).toBe(0);
  });

  it('a first publish makes no backup', async () => {
    const { cli, work } = await setup();
    const res = await cli('publish', 'demo');
    expect(res.envelope.result.backupDir).toBeNull();
    expect(codes(res.envelope)).not.toContain('PUB-104');
    expect(fs.readdirSync(path.join(work, 'backups'))).toEqual([]);
  });

  it('fails cleanly for a map with no working copy', async () => {
    const { cli } = await setup();
    const res = await cli('publish', 'ghost');
    expect(codes(res.envelope)).toEqual(['DOC-001']);
  });
});

describe('guard (b): the existing target map', () => {
  it('refuses to overwrite a map file this working copy did not write, and writes nothing', async () => {
    const { cli, shared, work } = await setup();
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'demo.json'), '{"hand":"made"}');
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.ok).toBe(false);
    expect(codes(res.envelope)).toContain('PUB-003');
    expect(res.envelope.diagnostics.find((d) => d.code === 'PUB-003').hint).toContain('--allow-existing');
    expect(res.envelope.result).toMatchObject({ published: false, refused: ['PUB-003'] });
    expect(fs.readdirSync(shared)).toEqual(['demo.json']);
    expect(fs.readFileSync(path.join(shared, 'demo.json'), 'utf8')).toBe('{"hand":"made"}');
    expect(fs.readdirSync(path.join(work, 'backups'))).toEqual([]);
  });

  it('--allow-existing adopts it: backup first, PUB-106 warning, then overwrite', async () => {
    const { cli, shared, work } = await setup();
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'demo.json'), '{"hand":"made"}');
    const res = await cli('publish', 'demo', '--allow-existing');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(level(res.envelope, 'PUB-106')).toBe('warn');
    expect(JSON.parse(fs.readFileSync(path.join(shared, 'demo.json'), 'utf8')).mapId).toBe('demo');
    const [stamp] = fs.readdirSync(path.join(work, 'backups'));
    expect(fs.readFileSync(path.join(work, 'backups', stamp, 'demo.json'), 'utf8')).toBe('{"hand":"made"}');
  });

  it('a file changed after our previous publish (e.g. saved by the editor) is refused again', async () => {
    const { cli, shared } = await setup();
    await cli('publish', 'demo');
    const text = fs.readFileSync(path.join(shared, 'demo.json'), 'utf8');
    fs.writeFileSync(path.join(shared, 'demo.json'), text.replace('"Demo"', '"Edited In Editor"'));
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics.find((d) => d.code === 'PUB-003').message).toContain('changed');
    expect(fs.readFileSync(path.join(shared, 'demo.json'), 'utf8')).toContain('Edited In Editor');
  });

  it('other files in the target folder do not trigger the guard (only <id>.json does)', async () => {
    const { cli, shared } = await setup();
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'notes.md'), 'hello');
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(shared, 'notes.md'), 'utf8')).toBe('hello');
  });
});

describe('guard (c): live map', () => {
  it('hearthfield needs --allow-live, and the refusal prints the C# location test reminder', async () => {
    const { cli, shared } = await setup({ id: 'hearthfield' });
    const res = await cli('publish', 'hearthfield');
    expect(res.exitCode).toBe(1);
    const d = res.envelope.diagnostics.find((x) => x.code === 'PUB-004');
    expect(d.level).toBe('error');
    expect(d.hint).toContain(LOCATION_TESTS_COMMAND);
    expect(LOCATION_TESTS_COMMAND).toBe('dotnet test tests/WebRpg.Tests.csproj --filter "Category=Location"');
    expect(fs.existsSync(shared)).toBe(false);
  });

  it('--allow-live publishes and prints the reminder as an info diagnostic', async () => {
    const { cli, shared } = await setup({ id: 'hearthfield' });
    const res = await cli('publish', 'hearthfield', '--allow-live');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const d = res.envelope.diagnostics.find((x) => x.code === 'PUB-107');
    expect(d.level).toBe('info');
    expect(d.message).toContain('dotnet test tests/WebRpg.Tests.csproj --filter "Category=Location"');
    expect(fs.existsSync(path.join(shared, 'hearthfield.json'))).toBe(true);
  });

  it('other ids are not live', async () => {
    const { cli } = await setup({ id: 'hearthfield_2' });
    expect(codes((await cli('publish', 'hearthfield_2')).envelope)).not.toContain('PUB-004');
  });
});

describe('guard (d): the name lock', () => {
  function rename(dirs, change) {
    const doc = MapDocument.load(workDir(dirs));
    change(doc.model);
    doc.commit('rename');
  }

  it('refuses a publish that removes or renames a published zone/point name, listing the names and the Sheet hint', async () => {
    const { cli, dirs, shared } = await setup();
    await cli('publish', 'demo');
    const before = fs.readFileSync(path.join(shared, 'demo.json'));
    rename(dirs, (m) => {
      m.zones[0].name = 'Camp Alpha';
      m.points[0].name = 'Start';
    });
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    const d = res.envelope.diagnostics.find((x) => x.code === 'PUB-005');
    expect(d.level).toBe('error');
    expect(d.message).toContain('zone "Camp A"');
    expect(d.message).toContain('point "Spawn"');
    expect(d.hint).toContain('Google Sheet');
    expect(d.hint).toContain('--allow-rename');
    expect(res.envelope.result.removedNames).toEqual(['point "Spawn"', 'zone "Camp A"']);
    expect(Buffer.compare(fs.readFileSync(path.join(shared, 'demo.json')), before)).toBe(0);
  });

  it('--allow-rename publishes with a PUB-108 warning, and the NEW names become the lock', async () => {
    const { cli, dirs } = await setup();
    await cli('publish', 'demo');
    rename(dirs, (m) => { m.zones[0].name = 'Camp Alpha'; });
    const ok = await cli('publish', 'demo', '--allow-rename');
    expect(ok.exitCode, JSON.stringify(ok.envelope.diagnostics)).toBe(0);
    expect(level(ok.envelope, 'PUB-108')).toBe('warn');
    // renaming back is now ANOTHER removal
    rename(dirs, (m) => { m.zones[0].name = 'Camp A'; });
    const back = await cli('publish', 'demo');
    expect(codes(back.envelope)).toContain('PUB-005');
    expect(back.envelope.diagnostics.find((x) => x.code === 'PUB-005').message).toContain('zone "Camp Alpha"');
  });

  it('adding names or editing geometry is fine; a name moving from zone to point counts as removed', async () => {
    const { cli, dirs } = await setup();
    await cli('publish', 'demo');
    rename(dirs, (m) => {
      m.addZone([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], 'New Zone', 'Camp');
      m.zones[0].points[0].x -= 5;
    });
    expect((await cli('publish', 'demo')).exitCode).toBe(0);
    rename(dirs, (m) => {
      const zone = m.zones.find((z) => z.name === 'Camp A');
      m.zones = m.zones.filter((z) => z !== zone);
      m.addPoint({ x: 1, y: 1 }, 'Camp A', 'Camp');
    });
    const res = await cli('publish', 'demo');
    expect(res.envelope.diagnostics.find((x) => x.code === 'PUB-005').message).toContain('zone "Camp A"');
  });

  it('reads the lock from the published file itself: an adopted file with other names is enforced too', async () => {
    const { cli, shared } = await setup();
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'demo.json'), JSON.stringify({ zones: [{ name: 'Legacy Zone' }], points: [{ name: 'Legacy Home' }] }));
    const res = await cli('publish', 'demo', '--allow-existing');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['PUB-005', 'PUB-106']));
    const ok = await cli('publish', 'demo', '--allow-existing', '--allow-rename');
    expect(ok.exitCode).toBe(0);
  });

  it('an unreadable published file cannot be locked: PUB-110 warning instead of a crash', async () => {
    const { cli, shared } = await setup();
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'demo.json'), 'not json');
    const res = await cli('publish', 'demo', '--allow-existing');
    expect(res.exitCode).toBe(0);
    expect(level(res.envelope, 'PUB-110')).toBe('warn');
  });

  it('a first publish has no lock', async () => {
    const { cli } = await setup();
    const res = await cli('publish', 'demo');
    expect(res.envelope.result.removedNames).toEqual([]);
  });
});

describe('every violation is reported at once', () => {
  it('live map + foreign target file + removed names', async () => {
    const { cli, shared } = await setup({ id: 'hearthfield' });
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'hearthfield.json'), JSON.stringify({ zones: [{ name: 'Old Zone' }], points: [] }));
    const res = await cli('publish', 'hearthfield');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.result.refused.sort()).toEqual(['PUB-003', 'PUB-004', 'PUB-005']);
    expect(res.envelope.diagnostics.filter((d) => d.level === 'error').map((d) => d.code).sort()).toEqual(['PUB-003', 'PUB-004', 'PUB-005']);
  });
});

describe('validation gate (feature detection)', () => {
  it('a validate command that is present is run with { map } and its warnings are passed through', async () => {
    const calls = [];
    const { cli, shared } = await setup({ extra: [validateStub(() => ({ diagnostics: [diag('TERR-101', 'heads up')] }), calls)] });
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toEqual([{ map: 'demo' }]);
    expect(codes(res.envelope)).toContain('TERR-101');
    expect(codes(res.envelope)).not.toContain('PUB-101');
    expect(res.envelope.result.validation).toEqual({ ran: true, ok: true, errors: 0, warnings: 1 });
    expect(fs.existsSync(path.join(shared, 'demo.json'))).toBe(true);
  });

  it('error-level diagnostics refuse the publish (PUB-002) and show the validator findings', async () => {
    const { cli, shared } = await setup({ extra: [validateStub(() => ({ diagnostics: [diag('TERR-003', 'spawn is blocked', { where: { kind: 'point', name: 'Spawn' } })] }))] });
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['PUB-002', 'TERR-003']));
    expect(res.envelope.diagnostics.find((d) => d.code === 'PUB-002').message).toContain('1 error');
    expect(fs.existsSync(shared)).toBe(false);
  });

  it('--force publishes anyway with a PUB-105 warning', async () => {
    const { cli, shared } = await setup({ extra: [validateStub(() => ({ diagnostics: [diag('TERR-003', 'bad'), diag('TERR-003', 'worse')] }))] });
    const res = await cli('publish', 'demo', '--force');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(level(res.envelope, 'PUB-105')).toBe('warn');
    expect(res.envelope.diagnostics.find((d) => d.code === 'PUB-105').message).toContain('2 validation error');
    // the overridden validator errors are passed on as warnings, so the publish itself is not reported as failed
    expect(res.envelope.diagnostics.filter((d) => d.code === 'TERR-003').map((d) => d.level)).toEqual(['warn', 'warn']);
    expect(res.envelope.diagnostics.find((d) => d.code === 'TERR-003').hint).toContain('--force');
    expect(res.envelope.ok).toBe(true);
    expect(fs.existsSync(path.join(shared, 'demo.json'))).toBe(true);
  });

  it('--force does not override the other guards', async () => {
    const { cli, shared } = await setup({ id: 'hearthfield', extra: [validateStub(() => ({ diagnostics: [diag('TERR-003', 'bad')] }))] });
    const res = await cli('publish', 'hearthfield', '--force');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['PUB-004', 'PUB-105']));
    expect(fs.existsSync(shared)).toBe(false);
  });

  it('a validate that reports ok:false without diagnostics, or that crashes, also blocks', async () => {
    const soft = await setup({ extra: [validateStub(() => ({ ok: false }))] });
    expect(codes((await soft.cli('publish', 'demo')).envelope)).toContain('PUB-002');
    const crash = await setup({ extra: [validateStub(() => { throw new Error('boom'); })] });
    const res = await crash.cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(expect.arrayContaining(['CLI-006', 'PUB-002']));
  });

  it('validate runs after the compile (it sees the freshly baked map)', async () => {
    let bakedSeen;
    const { cli } = await setup({ extra: [validateStub((ctx) => { bakedSeen = ctx.doc.model.bakedObstacles.length; return {}; })] });
    await cli('publish', 'demo');
    expect(bakedSeen).toBe(2);
  });
});

describe('render (preview feature detection)', () => {
  it('a present preview command is asked for the PNG at an absolute path inside work/<id>/preview and the file is published as <id>.render.png', async () => {
    const calls = [];
    const { cli, read, work } = await setup({ extra: [previewStub((ctx, args) => { fs.writeFileSync(args.out, PNG); return { result: { written: args.out } }; }, calls)] });
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]).sort()).toEqual(['map', 'out']);
    expect(calls[0].map).toBe('demo');
    expect(path.isAbsolute(calls[0].out)).toBe(true);
    expect(path.dirname(calls[0].out)).toBe(path.join(work, 'preview'));
    expect(Buffer.compare(read('demo.render.png'), PNG)).toBe(0);
    expect(codes(res.envelope)).not.toContain('PUB-102');
    expect(res.envelope.artifacts.map((a) => a.kind)).toContain('png');
  });

  it('a failing preview is a PUB-103 warning: the map is still published, without a render', async () => {
    const { cli, shared } = await setup({ extra: [previewStub(() => ({ ok: false, diagnostics: [diag('TERR-003', 'cannot draw')] }))] });
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    expect(level(res.envelope, 'PUB-103')).toBe('warn');
    expect(res.envelope.diagnostics.find((d) => d.code === 'PUB-103').message).toContain('cannot draw');
    expect(fs.existsSync(path.join(shared, 'demo.json'))).toBe(true);
    expect(fs.existsSync(path.join(shared, 'demo.render.png'))).toBe(false);
  });

  it('a preview that claims success but writes nothing is also PUB-103', async () => {
    const { cli, shared } = await setup({ extra: [previewStub(() => ({ result: 'done' }))] });
    const res = await cli('publish', 'demo');
    expect(codes(res.envelope)).toContain('PUB-103');
    expect(fs.existsSync(path.join(shared, 'demo.render.png'))).toBe(false);
  });

  it('an existing render is backed up before being overwritten', async () => {
    const { cli, shared, work } = await setup({ extra: [previewStub((ctx, args) => { fs.writeFileSync(args.out, PNG); return {}; })] });
    await cli('publish', 'demo');
    fs.writeFileSync(path.join(shared, 'demo.render.png'), Buffer.from('old render'));
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(0);
    const [stamp] = fs.readdirSync(path.join(work, 'backups'));
    expect(fs.readFileSync(path.join(work, 'backups', stamp, 'demo.render.png'), 'utf8')).toBe('old render');
  });

  it('preview is not invoked when a guard refused the publish', async () => {
    const calls = [];
    const { cli, shared } = await setup({ id: 'hearthfield', extra: [previewStub((ctx, args) => { fs.writeFileSync(args.out, PNG); return {}; }, calls)] });
    await cli('publish', 'hearthfield');
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(shared)).toBe(false);
  });
});

describe('dry run and compile failures', () => {
  it('--dry-run evaluates the guards and writes nothing to the shared directory', async () => {
    const { cli, shared, work } = await setup();
    const res = await cli('publish', 'demo', '--dry-run');
    expect(res.exitCode).toBe(0);
    expect(level(res.envelope, 'PUB-109')).toBe('info');
    expect(res.envelope.result).toMatchObject({ published: false, dryRun: true });
    expect(res.envelope.result.wouldWrite).toContain('demo.json');
    expect(fs.existsSync(shared)).toBe(false);
    expect(MapDocument.load(work).meta.published).toBeUndefined();
    expect(fs.existsSync(path.join(work, 'out', 'demo.server.geojson'))).toBe(true); // the work dir is fair game
  });

  it('--dry-run still reports refusals', async () => {
    const { cli } = await setup({ id: 'hearthfield' });
    const res = await cli('publish', 'hearthfield', '--dry-run');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toContain('PUB-004');
  });

  it('a compile failure is PUB-001 (with the CMP code) and publishes nothing', async () => {
    const { cli, shared } = await setup();
    await cli('territory', 'demo', 'set', 'rect:15x15'); // smaller than 2 * padding: empty walkable area
    const res = await cli('publish', 'demo');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(['PUB-001', 'CMP-002']);
    expect(fs.existsSync(shared)).toBe(false);
  });

  it('never writes anywhere but the explicit shared dir and the work dir', async () => {
    const { cli, dirs } = await setup();
    await cli('publish', 'demo');
    expect(fs.readdirSync(dirs.base).sort()).toEqual(['shared', 'work']);
    expect(fs.readdirSync(dirs.shared)).toEqual(['demo']);
    expect(fs.readdirSync(dirs.root)).toEqual(['demo']);
  });
});
