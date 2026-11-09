// `init <map> --from-published`: the work copy of a map whose published files are tracked but whose work dir is gone.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { tempRoots } from './helpers/tmp.js';
import { makeCli } from './helpers/cli.js';
import { fillDemo, workDir } from './helpers/fixtures.js';
import { loadRegistry } from '../lib/commands/_registry.js';
import { buildToolbox, runTool } from '../mcp/tools.js';

const codes = (envelope) => envelope.diagnostics.map((d) => d.code);

/** A published demo map: made like a real one (init + content), its map.json and territory.json copied to <shared>/demo/ as publish does, then the work dir deleted. */
async function published({ id = 'demo' } = {}) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs);
  const init = await cli('init', id, '--territory', 'rect:4000x4000');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  fillDemo(dirs, id);
  const work = workDir(dirs, id);
  const shared = path.join(dirs.shared, id);
  fs.mkdirSync(shared, { recursive: true });
  fs.copyFileSync(path.join(work, 'map.json'), path.join(shared, `${id}.json`));
  fs.copyFileSync(path.join(work, 'territory.json'), path.join(shared, `${id}.territory.json`));
  const files = { map: fs.readFileSync(path.join(shared, `${id}.json`)), territory: fs.readFileSync(path.join(shared, `${id}.territory.json`)) };
  fs.rmSync(work, { recursive: true, force: true });
  return { dirs, cli, work, shared, files, id };
}

// every test builds a work copy and runs several CLI calls: give them room on a loaded machine
describe('init --from-published', { timeout: 60_000 }, () => {
  it('recreates the work copy from the published files, byte for byte, as revision 1 with a snapshot to undo to', async () => {
    const { cli, work, files } = await published();
    const res = await cli('init', 'demo', '--from-published');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope).toMatchObject({ ok: true, command: 'init', map: 'demo', rev: 1 });
    expect(res.envelope.result.fromPublished.identical).toBe(true);
    expect(res.envelope.result.name).toBe('Demo');
    expect(codes(res.envelope)).toEqual(['DOC-102']); // publish from it needs --allow-existing
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['map', 'territory']);
    expect(fs.readFileSync(path.join(work, 'map.json')).equals(files.map)).toBe(true);
    expect(fs.readFileSync(path.join(work, 'territory.json')).equals(files.territory)).toBe(true);
    const meta = JSON.parse(fs.readFileSync(path.join(work, 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ version: 1, mapId: 'demo', rev: 1, cursor: 0 });
    expect(meta.timeline.map((t) => t.label)).toEqual(['init from published']);
    expect(fs.existsSync(path.join(work, 'history'))).toBe(true);

    // it is a normal work copy: info and compile work, a batch applies and undoes back to the published state, then it compiles
    const info = await cli('info', 'demo');
    expect(info.exitCode, JSON.stringify(info.envelope.diagnostics)).toBe(0);
    expect(info.envelope.result.territory).toMatchObject({ kind: 'rect', width: 4000 });
    const applied = await cli('apply', 'demo', '--op', '{"op":"look.set","look":"parchment"}');
    expect(applied.exitCode, JSON.stringify(applied.envelope.diagnostics)).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(work, 'map.json'), 'utf8')).look).toBe('parchment');
    const undone = await cli('undo', 'demo');
    expect(undone.exitCode, JSON.stringify(undone.envelope.diagnostics)).toBe(0);
    expect(fs.readFileSync(path.join(work, 'map.json')).equals(files.map)).toBe(true);
    const compile = await cli('compile', 'demo');
    expect(compile.exitCode, JSON.stringify(compile.envelope.diagnostics)).toBe(0);
  });

  it('refuses when the work copy exists (DOC-003) and leaves it alone', async () => {
    const { cli, work, files } = await published();
    expect((await cli('init', 'demo', '--from-published')).exitCode).toBe(0);
    fs.writeFileSync(path.join(work, 'marker.txt'), 'x');
    const again = await cli('init', 'demo', '--from-published');
    expect(again.exitCode).toBe(1);
    expect(codes(again.envelope)).toEqual(['DOC-003']);
    expect(fs.existsSync(path.join(work, 'marker.txt'))).toBe(true);
    expect(fs.readFileSync(path.join(work, 'map.json')).equals(files.map)).toBe(true);
  });

  it('a map that is not published is CLI-002 and creates nothing', async () => {
    const dirs = tempRoots();
    const cli = await makeCli(dirs);
    const res = await cli('init', 'ghost', '--from-published');
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(['CLI-002']);
    expect(res.envelope.diagnostics[0].message).toContain('is not published');
    expect(fs.existsSync(path.join(dirs.root, 'ghost', 'map.json'))).toBe(false);
  });

  it('--territory and --name contradict it (CLI-002); without either flag a territory is required', async () => {
    const { dirs, cli } = await published();
    for (const extra of [['--territory', 'rect:100x100'], ['--name', 'Other']]) {
      const res = await cli('init', 'demo', '--from-published', ...extra);
      expect(res.exitCode, extra.join(' ')).toBe(1);
      expect(codes(res.envelope)).toEqual(['CLI-002']);
    }
    const plain = await cli('init', 'demo');
    expect(plain.exitCode).toBe(1);
    expect(plain.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002', where: { kind: 'param', name: 'territory' } });
    expect(plain.envelope.diagnostics[0].message).toContain('--from-published');
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'map.json'))).toBe(false);
  });

  it('a broken, foreign or territory-less published map is refused before anything is written', async () => {
    const { dirs, cli, shared } = await published();
    const mapFile = path.join(shared, 'demo.json');
    const good = fs.readFileSync(mapFile);

    fs.writeFileSync(mapFile, '{ not json');
    let res = await cli('init', 'demo', '--from-published');
    expect(codes(res.envelope)).toEqual(['DOC-004']);

    fs.writeFileSync(mapFile, JSON.stringify({ ...JSON.parse(good.toString('utf8')), mapId: 'other' }));
    res = await cli('init', 'demo', '--from-published');
    expect(codes(res.envelope)).toEqual(['DOC-004']);
    expect(res.envelope.diagnostics[0].message).toContain('"other"');

    fs.writeFileSync(mapFile, good);
    fs.rmSync(path.join(shared, 'demo.territory.json'));
    res = await cli('init', 'demo', '--from-published');
    expect(codes(res.envelope)).toEqual(['TERR-005']);
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'map.json'))).toBe(false);
  });

  it('is a tool parameter over MCP (fromPublished) and a flag on the command line', async () => {
    const registry = await loadRegistry();
    expect(registry.get('init').params.fromPublished.type).toBe('boolean');
    expect(registry.get('init').params.territory.required).toBeUndefined();
    const box = buildToolbox(registry);
    const tool = box.find('map_init');
    expect(Object.keys(tool.inputSchema.properties)).toEqual(['map', 'territory', 'fromPublished', 'name', 'padding']);
    expect(tool.inputSchema.required).toEqual(['map']);

    const { dirs, work } = await published();
    const env = { MAP_AGENT_ROOT: dirs.root, MAP_AGENT_SHARED: dirs.shared };
    const res = await runTool(box, tool, { map: 'demo', fromPublished: true }, { env, cwd: dirs.base, log: () => {} });
    expect(res.isError, JSON.stringify(res.envelope.diagnostics)).toBe(false);
    expect(res.envelope).toMatchObject({ ok: true, command: 'init', map: 'demo', rev: 1 });
    expect(fs.existsSync(path.join(work, 'map.json'))).toBe(true);
  });
});
