import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { makeCli } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { fillDemo, workDir } from '../helpers/fixtures.js';
import { writeFixturePalette } from '../helpers/groundPalette.js';
import { writeDecorRegistry } from '../helpers/decorRegistry.js';
import { QUERY_WHATS } from '../../lib/query/run.js';

// fillDemo content: rect (-500,0) 200x200, rect (800,600) 300x100 rot 15, Spawn (0,1500), zone "Camp A" (-300..300, -300..-100)
async function setup() {
  const dirs = tempRoots();
  writeFixturePalette(dirs.shared); // `query palette` reads the palette of the shared dir: the fixture, never the real file
  writeDecorRegistry(dirs.shared); // and `query decor` the decor registry
  const cli = await makeCli(dirs);
  expect((await cli('init', 'demo', '--territory', 'rect:4000x4000')).exitCode).toBe(0);
  fillDemo(dirs, 'demo');
  return { dirs, cli, work: workDir(dirs) };
}
const codes = (env) => env.diagnostics.map((d) => d.code);
const ok = (res) => {
  expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
  return res.envelope.result;
};

describe('the query command', () => {
  it('summary / names / list answer without any other flag', async () => {
    const { cli } = await setup();
    const s = ok(await cli('query', 'demo', 'summary'));
    expect(s).toMatchObject({ what: 'summary', mapId: 'demo', spawn: { x: 0, y: 1500, walkable: true } });
    expect(s.counts).toMatchObject({ rects: 2, zones: 1, points: 1 });
    const n = ok(await cli('query', 'demo', 'names'));
    expect(n.zones.map((z) => z.name)).toEqual(['Camp A']);
    expect(n.points.map((p) => [p.name, p.kind])).toEqual([['Spawn', 'Spawn']]);
    const l = ok(await cli('query', 'demo', 'list', '--kind', 'obstacle'));
    expect(l.total).toBe(2);
  });

  it('at: positions with a negative coordinate need the = form, the error says how', async () => {
    const { cli } = await setup();
    const r = ok(await cli('query', 'demo', 'at', '--x=-500', '--y=0'));
    expect(r).toMatchObject({ what: 'at', inObstacle: true, walkable: false });
    const bad = await cli('query', 'demo', 'at', '--x', '-500', '--y', '0');
    expect(bad.exitCode).toBe(1);
    expect(codes(bad.envelope)).toEqual(['CLI-002']);
    const missing = await cli('query', 'demo', 'at', '--x', '1');
    expect(codes(missing.envelope)).toEqual(['QRY-001']);
    expect(missing.envelope.diagnostics[0].message).toContain('--y');
    expect(missing.envelope.diagnostics[0].hint).toContain('=');
  });

  it('nearest, measure (with duplicate-name warning), free, empty, los, path, field', async () => {
    const { cli, dirs } = await setup();
    const doc = MapDocument.load(workDir(dirs));
    doc.model.addPoint({ x: 5, y: 5 }, 'Dup', 'Marker');
    doc.model.addPoint({ x: 6, y: 6 }, 'Dup', 'Marker');
    doc.commit('dups');

    const near = ok(await cli('query', 'demo', 'nearest', '--x', '0', '--y', '0', '--kind', 'obstacle', '--limit', '1'));
    expect(near.results).toHaveLength(1);
    expect(near.results[0].kind).toBe('rect');

    const m = await cli('query', 'demo', 'measure', '--name', 'Camp A');
    expect(ok(m).objects[0]).toMatchObject({ kind: 'zone', area: 120000 });
    const dup = await cli('query', 'demo', 'measure', '--name', 'Dup');
    expect(ok(dup).matches).toBe(2);
    expect(codes(dup.envelope)).toEqual(['QRY-104']);
    expect((await cli('query', 'demo', 'measure', '--name', 'Nope')).envelope.diagnostics[0].code).toBe('QRY-002');

    const free = ok(await cli('query', 'demo', 'free', '--name', 'Camp A', '--r', '30', '--count', '4'));
    expect(free).toMatchObject({ what: 'free', found: 4, exhausted: false });
    const freeBox = ok(await cli('query', 'demo', 'free', '--bbox=-200,-1500,200,-1100', '--count', '2'));
    expect(freeBox.found).toBe(2);
    const empty = ok(await cli('query', 'demo', 'empty'));
    expect(empty).toMatchObject({ found: true });
    expect(empty.radius).toBeGreaterThan(500);

    const los = ok(await cli('query', 'demo', 'los', '--x=-1000', '--y=0', '--x2=0', '--y2=0'));
    expect(los).toMatchObject({ movementClear: false, sightClear: false });
    const route = await cli('query', 'demo', 'path', '--x=-1000', '--y=0', '--x2=0', '--y2=0');
    expect(ok(route)).toMatchObject({ reachable: true, exact: true });
    const moved = await cli('query', 'demo', 'path', '--x=-500', '--y=0', '--x2=0', '--y2=0');
    expect(codes(moved.envelope)).toEqual(['QRY-101']);
    expect(moved.envelope.diagnostics[0].level).toBe('warn');
    expect(ok(await cli('query', 'demo', 'path', '--x=-500', '--y=0', '--x2=0', '--y2=0', '--no-clamp'))).toMatchObject({ reachable: false });

    const field = ok(await cli('query', 'demo', 'field'));
    expect(field).toMatchObject({ what: 'field', from: { x: 0, y: 1500 }, speedUnitsPerSec: 100 });
    expect(field.maxSeconds).toBeGreaterThan(10);
  });

  it('list paging reports that there is more (QRY-103, info)', async () => {
    const { cli } = await setup();
    const res = await cli('query', 'demo', 'list', '--limit', '2');
    expect(ok(res).items).toHaveLength(2);
    expect(res.envelope.diagnostics.find((d) => d.code === 'QRY-103')).toMatchObject({ level: 'info' });
    expect(ok(await cli('query', 'demo', 'list', '--limit', '2', '--offset', '2')).offset).toBe(2);
  });

  it('is read-only: map.json, meta.json and the journal are untouched, nothing is written next to them', async () => {
    const { cli, work } = await setup();
    const files = ['map.json', 'meta.json', 'journal.jsonl'];
    const read = () => files.map((f) => fs.readFileSync(path.join(work, f), 'utf8'));
    const before = read();
    for (const what of QUERY_WHATS) {
      const argv = ['query', 'demo', what];
      if (['at', 'nearest'].includes(what)) argv.push('--x=0', '--y=0');
      if (['los', 'path'].includes(what)) argv.push('--x=0', '--y=0', '--x2=100', '--y2=100');
      if (what === 'measure') argv.push('--name', 'Spawn');
      const res = await cli(...argv);
      expect(res.exitCode, `${what}: ${JSON.stringify(res.envelope.diagnostics)}`).toBe(0);
    }
    expect(read()).toEqual(before);
    expect(fs.readdirSync(path.join(work, 'out'))).toEqual([]);
    expect(fs.existsSync(path.join(work, '.lock'))).toBe(false);
  });

  it('rejects an unknown subcommand and a missing one through the parameter schema', async () => {
    const { cli } = await setup();
    const unknown = await cli('query', 'demo', 'teleport');
    expect(codes(unknown.envelope)).toEqual(['CLI-002']);
    expect(unknown.envelope.diagnostics[0].message).toContain('what');
    const missing = await cli('query', 'demo');
    expect(codes(missing.envelope)).toEqual(['CLI-002']);
  });

  it('without a territory the shape queries work and the walkable ones explain why they cannot', async () => {
    const { cli, work } = await setup();
    fs.rmSync(path.join(work, 'territory.json'));
    expect(ok(await cli('query', 'demo', 'names')).zones).toHaveLength(1);
    const path2 = await cli('query', 'demo', 'path', '--x=0', '--y=0', '--x2=100', '--y2=100');
    expect(codes(path2.envelope)).toEqual(['QRY-003']);
    const field = await cli('query', 'demo', 'field');
    expect(field.exitCode).toBe(1);
    expect(['TERR-005', 'QRY-004', 'QRY-003']).toContain(codes(field.envelope)[0]);
  });

  it('is deterministic and advertised by help (flags documented, subcommands enumerated)', async () => {
    const { cli } = await setup();
    const a = (await cli('query', 'demo', 'free', '--name', 'Camp A', '--count', '3')).text;
    const b = (await cli('query', 'demo', 'free', '--name', 'Camp A', '--count', '3')).text;
    expect(a).toBe(b);
    const help = await cli('help', 'query');
    for (const what of QUERY_WHATS) expect(help.text).toContain(what);
    for (const flag of ['x2', 'bbox', 'anywhere', 'noClamp', 'spacing']) expect(help.text).toContain(flag);
  });

  it('a missing map is DOC-001', async () => {
    const { cli } = await setup();
    expect(codes((await cli('query', 'ghost', 'summary')).envelope)).toEqual(['DOC-001']);
  });
});
