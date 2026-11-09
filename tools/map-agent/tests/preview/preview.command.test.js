import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { runCli } from '../../lib/cli/run.js';
import { loadRegistry } from '../../lib/commands/_registry.js';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { MAP_PARAM } from '../../lib/cli/params.js';
import { sha256Hex } from '../../lib/kernel/hash.js';
import { makeCli, fixedClock } from '../helpers/cli.js';
import { tempRoots, tempDir } from '../helpers/tmp.js';
import { fillDemo, workDir } from '../helpers/fixtures.js';
import { decodePng } from './helpers.js';

async function setup({ extra, spec = 'rect:4000x4000', content = true } = {}) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs, { extra });
  const init = await cli('init', 'demo', '--territory', spec);
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  if (content) fillDemo(dirs, 'demo');
  return { dirs, cli, work: workDir(dirs, 'demo') };
}
const codes = (envelope) => envelope.diagnostics.map((d) => d.code);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('preview: the basics', () => {
  it('is discovered, read-only, and documented in help with every flag', async () => {
    const { cli } = await setup({ content: false });
    const help = await cli('help', 'preview');
    expect(help.exitCode).toBe(0);
    const names = JSON.stringify(help.envelope.result);
    for (const flag of ['out', 'name', 'view', 'crop', 'center', 'zoom', 'around', 'size', 'layers', 'labels', 'grid', 'obstacles', 'heat', 'heatFrom', 'highlight', 'diff', 'diffStyle']) expect(names, flag).toContain(`"${flag}"`);
    const info = await cli('info', 'demo');
    expect(info.envelope.result.commands.optional.preview).toBe(true);
  });

  it('renders the whole territory by default into work/<map>/preview/overview.png with a sidecar next to it', async () => {
    const { cli, work } = await setup();
    const res = await cli('preview', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const r = res.envelope.result;
    expect(r.png).toBe(path.join(work, 'preview', 'overview.png'));
    expect(r.sidecar).toBe(path.join(work, 'preview', 'overview.json'));
    const bytes = fs.readFileSync(r.png);
    expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(r.bytes).toBe(bytes.length);
    const png = decodePng(bytes);
    expect(png.width).toBe(r.width);
    expect(png.height).toBe(r.height);
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(1400);
    expect(sha256Hex(png.rgb)).toBe(r.rgbSha256);
    // the sidecar file has everything, and the printed result stays small
    const sidecar = readJson(r.sidecar);
    expect(sidecar.image.rgbSha256).toBe(r.rgbSha256);
    expect(sidecar.files).toEqual({ png: r.png, json: r.sidecar });
    expect(sidecar.markers.length).toBeGreaterThan(0);
    expect(sidecar.text).toEqual(expect.arrayContaining([expect.stringContaining('View: demo')]));
    expect(res.text.length).toBeLessThan(20000);
    expect(res.envelope.result.text[0]).toContain('View: demo "Demo"');
    expect(res.envelope.artifacts.map((a) => a.kind)).toEqual(['png', 'preview-json']);
    expect(res.envelope.artifacts[0]).toMatchObject({ path: r.png, bytes: bytes.length, sha256: sha256Hex(bytes) });
    expect(res.text).toMatch(/^[\x00-\x7f]*$/);
    expect(r.pixelToWorld).toContain('originWorld');
  });

  it('does not change the map: no commit, no journal line, no compile, no out/ files', async () => {
    const { cli, work } = await setup();
    const doc = MapDocument.load(work);
    const before = { rev: doc.rev, hash: doc.hash, journal: doc.readJournal().length, meta: fs.readFileSync(path.join(work, 'meta.json'), 'utf8'), map: fs.readFileSync(path.join(work, 'map.json'), 'utf8') };
    for (const argv of [[], ['--view', 'sheet'], ['--view', 'detail'], ['--obstacles', 'both', '--layers', 'all'], ['--diff', 'previous']]) {
      const res = await cli('preview', 'demo', ...argv);
      expect(res.exitCode, argv.join(' ')).toBe(0);
      expect(res.envelope.rev).toBe(before.rev);
    }
    const after = MapDocument.load(work);
    expect(after.rev).toBe(before.rev);
    expect(after.hash).toBe(before.hash);
    expect(after.readJournal()).toHaveLength(before.journal);
    expect(fs.readFileSync(path.join(work, 'meta.json'), 'utf8')).toBe(before.meta);
    expect(fs.readFileSync(path.join(work, 'map.json'), 'utf8')).toBe(before.map);
    expect(fs.readdirSync(path.join(work, 'out'))).toEqual([]);
    expect(fs.existsSync(path.join(work, '.lock'))).toBe(false);
  });

  it('is deterministic: two runs give the same rgbSha256 and the same sidecar', async () => {
    const { cli } = await setup();
    const a = await cli('preview', 'demo', '--name', 'a');
    const b = await cli('preview', 'demo', '--name', 'b');
    expect(a.envelope.result.rgbSha256).toBe(b.envelope.result.rgbSha256);
    const sa = readJson(a.envelope.result.sidecar);
    const sb = readJson(b.envelope.result.sidecar);
    delete sa.files;
    delete sb.files;
    expect(sa).toEqual(sb);
  });

  it('fails cleanly without a working copy or without a territory', async () => {
    const dirs = tempRoots();
    const cli = await makeCli(dirs);
    const none = await cli('preview', 'ghost');
    expect(none.exitCode).toBe(1);
    expect(codes(none.envelope)).toEqual(['DOC-001']);
    const { cli: cli2, work } = await setup();
    fs.rmSync(path.join(work, 'territory.json'));
    const noTerr = await cli2('preview', 'demo');
    expect(noTerr.exitCode).toBe(1);
    expect(codes(noTerr.envelope)).toContain('TERR-005');
    const bad = await cli2('preview', 'Not A Map');
    expect(codes(bad.envelope)).toEqual(['DOC-002']);
  });
});

describe('preview: the publish contract (--out)', () => {
  it('with only map and out: writes the PNG exactly there (creating directories), succeeds, and the file exists', async () => {
    const { cli } = await setup();
    const out = path.join(tempDir(), 'deep', 'er', 'x.render.png');
    const res = await cli('preview', 'demo', '--out', out);
    expect(res.envelope.ok).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(fs.existsSync(out)).toBe(true);
    expect([...fs.readFileSync(out).subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(res.envelope.result.png).toBe(out);
    expect(res.envelope.result.sidecar).toBe(path.join(path.dirname(out), 'x.render.json'));
    expect(fs.existsSync(res.envelope.result.sidecar)).toBe(true);
  });

  it('an out path without .png is written as given, its sidecar is <out>.json; a relative out is resolved against the cwd', async () => {
    const cwd = tempDir();
    const dirs = tempRoots();
    const cli = await makeCli(dirs, { cwd });
    await cli('init', 'demo', '--territory', 'rect:1000x1000');
    const res = await cli('preview', 'demo', '--out', 'sub/render.dat');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.png).toBe(path.join(cwd, 'sub', 'render.dat'));
    expect(fs.existsSync(path.join(cwd, 'sub', 'render.dat.json'))).toBe(true);
  });

  it('works through the in-process invoke exactly like publish calls it ({ map, out } only)', async () => {
    const dirs = tempRoots();
    const registry = await loadRegistry();
    const cli = (...argv) => runCli([...argv, '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, now: fixedClock(), log: () => {} });
    await cli('init', 'demo', '--territory', 'rect:4000x4000');
    fillDemo(dirs, 'demo');
    const { executeCommand } = await import('../../lib/cli/run.js');
    const out = path.join(tempDir(), 'publish.render.png');
    const env = await executeCommand({ registry, root: dirs.root, shared: dirs.shared, cwd: process.cwd(), env: {}, now: fixedClock(), log: () => {} }, 'preview', { map: 'demo', out });
    expect(env.ok).toBe(true);
    expect(fs.existsSync(out)).toBe(true);
  });

  it('publish uses it: <id>.render.png appears next to the published map', async () => {
    const { cli, dirs, work } = await setup();
    const res = await cli('publish', 'demo', '--force');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(codes(res.envelope)).not.toContain('PUB-102');
    expect(codes(res.envelope)).not.toContain('PUB-103');
    const rendered = path.join(dirs.shared, 'demo', 'demo.render.png');
    expect(fs.existsSync(rendered)).toBe(true);
    expect(Buffer.compare(fs.readFileSync(rendered), fs.readFileSync(path.join(work, 'preview', 'publish.render.png')))).toBe(0);
    const png = decodePng(fs.readFileSync(rendered));
    expect(png.width).toBeGreaterThan(300);
    // the published render shows the freshly compiled obstacles: no stale-baked warning in its sidecar
    const sidecar = readJson(path.join(work, 'preview', 'publish.render.json'));
    expect(sidecar.warnings.map((w) => w.code)).not.toContain('PRV-101');
  });

  it('an unwritable target is PRV-005 (exit 1), not an internal error', async () => {
    const { cli } = await setup();
    const blocker = path.join(tempDir(), 'file');
    fs.writeFileSync(blocker, 'x');
    const res = await cli('preview', 'demo', '--out', path.join(blocker, 'inside.png'));
    expect(res.exitCode).toBe(1);
    expect(codes(res.envelope)).toEqual(['PRV-005']);
  });
});

describe('preview: windows', () => {
  it('--view detail without a window is centred on Spawn at 1 px per unit and says so (PRV-108)', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo', '--view', 'detail');
    expect(res.exitCode).toBe(0);
    expect(codes(res.envelope)).toContain('PRV-108');
    const w = res.envelope.result.window;
    expect((w.minX + w.maxX) / 2).toBeCloseTo(0, 0);
    expect((w.minY + w.maxY) / 2).toBeCloseTo(1500, 0);
    expect(res.envelope.result.unitsPerPx).toBeCloseTo(1, 3);
    expect(Math.max(res.envelope.result.width, res.envelope.result.height)).toBeLessThanOrEqual(1100);
    expect(res.envelope.result.png.endsWith('detail.png')).toBe(true);
  });

  it('--crop, --center/--zoom and --around', async () => {
    const { cli } = await setup();
    const crop = await cli('preview', 'demo', '--crop=-500,-300,1000,600');
    expect(crop.exitCode, JSON.stringify(crop.envelope.diagnostics)).toBe(0);
    const cw = crop.envelope.result.window; // the window is the request, adjusted to whole pixels
    expect(cw.minX).toBe(-500);
    expect(cw.minY).toBe(-300);
    expect(cw.maxX).toBeCloseTo(500, 0);
    expect(cw.maxY).toBeCloseTo(300, 0);
    const zoom = await cli('preview', 'demo', '--center', '100,200', '--zoom', '2');
    expect(zoom.exitCode).toBe(0);
    expect(zoom.envelope.result.unitsPerPx).toBe(0.5);
    const mid = zoom.envelope.result.window;
    expect((mid.minX + mid.maxX) / 2).toBeCloseTo(100, 3);
    const around = await cli('preview', 'demo', '--around', 'Camp A');
    expect(around.exitCode).toBe(0);
    const aw = around.envelope.result.window;
    expect(aw.maxX - aw.minX).toBeGreaterThanOrEqual(600);
    expect((aw.minX + aw.maxX) / 2).toBeCloseTo(0, 0);
    const defaultCenter = await cli('preview', 'demo', '--center', '0,0');
    expect(defaultCenter.envelope.result.unitsPerPx).toBe(1);
  });

  it('bad window options are PRV-001 / PRV-003 with exit code 1', async () => {
    const { cli } = await setup();
    for (const argv of [['--crop', '1,2,3'], ['--crop', 'a,b,c,d'], ['--crop', '0,0,0,10'], ['--center', '1'], ['--zoom', '2'], ['--crop', '0,0,10,10', '--center', '0,0'], ['--grid', 'fine'], ['--grid=-5']]) {
      const res = await cli('preview', 'demo', ...argv);
      expect(res.exitCode, argv.join(' ')).toBe(1);
      expect(codes(res.envelope).some((c) => c === 'PRV-001' || c === 'CLI-002'), argv.join(' ')).toBe(true);
    }
    const nothing = await cli('preview', 'demo', '--around', 'Nobody Here');
    expect(codes(nothing.envelope)).toEqual(['PRV-003']);
    expect(nothing.exitCode).toBe(1);
  });

  it('--size is honoured; above 2000 is a parameter error', async () => {
    const { cli } = await setup();
    const small = await cli('preview', 'demo', '--size', '800');
    expect(Math.max(small.envelope.result.width, small.envelope.result.height)).toBeLessThanOrEqual(800);
    const big = await cli('preview', 'demo', '--size', '3000');
    expect(big.exitCode).toBe(1);
    expect(codes(big.envelope)).toEqual(['CLI-002']);
    const tiny = await cli('preview', 'demo', '--size', '50');
    expect(codes(tiny.envelope)).toEqual(['CLI-002']);
  });

  it('--name sets the file stem of the default output (and is validated)', async () => {
    const { cli, work } = await setup();
    const res = await cli('preview', 'demo', '--name', 'my-view_2');
    expect(res.envelope.result.png).toBe(path.join(work, 'preview', 'my-view_2.png'));
    const bad = await cli('preview', 'demo', '--name', '../evil');
    expect(codes(bad.envelope)).toEqual(['CLI-002']);
  });
});

describe('preview: layers, labels and looks', () => {
  it('--layers edits the default set; unknown layers are PRV-002', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo', '--layers', 'navmesh,no-grid,outlines');
    expect(res.exitCode).toBe(0);
    const sidecar = readJson(res.envelope.result.sidecar);
    const drawn = Object.fromEntries(sidecar.layers.map((l) => [l.name, l.drawn]));
    expect(drawn).toMatchObject({ navmesh: true, grid: false, outlines: true, ground: true });
    expect(sidecar.grid).toBeNull();
    const repeated = await cli('preview', 'demo', '--layers', 'navmesh', '--layers', 'heat');
    expect(readJson(repeated.envelope.result.sidecar).layers.find((l) => l.name === 'heat').drawn).toBe(true);
    const bad = await cli('preview', 'demo', '--layers', 'bogus');
    expect(bad.exitCode).toBe(1);
    expect(codes(bad.envelope)).toEqual(['PRV-002']);
    const none = await cli('preview', 'demo', '--layers', 'none,ground');
    expect(readJson(none.envelope.result.sidecar).layers.filter((l) => l.drawn).map((l) => l.name)).toEqual(['ground']);
  });

  it('--labels, --grid, --obstacles and --highlight reach the renderer', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo', '--labels', 'numbers', '--grid', '500', '--obstacles', 'client', '--highlight', 'Spawn', '--highlight', 'Camp A');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const s = readJson(res.envelope.result.sidecar);
    expect(s.labels.used).toBe('numbers');
    expect(s.grid.stepUnits).toBe(500);
    expect(s.obstacles.mode).toBe('client');
    expect(s.highlight.map((h) => h.name).sort()).toEqual(['Camp A', 'Spawn']);
    const off = await cli('preview', 'demo', '--grid', 'off', '--labels', 'none');
    const so = readJson(off.envelope.result.sidecar);
    expect(so.grid).toBeNull();
    expect(so.markers.every((m) => m.label === 'none')).toBe(true);
    const bad = await cli('preview', 'demo', '--labels', 'loud');
    expect(codes(bad.envelope)).toEqual(['CLI-002']);
  });

  it('warns about stale baked obstacles only when the picture draws them (the client look), and not after compile', async () => {
    const { cli } = await setup();
    const raw = await cli('preview', 'demo', '--layers', 'obstacles,no-look');
    expect(codes(raw.envelope)).not.toContain('PRV-101'); // the raw picture does not draw the saved bake
    expect(readJson(raw.envelope.result.sidecar).obstacles.stale).toBe(true); // ... but the fact is there
    const before = await cli('preview', 'demo', '--obstacles', 'client');
    expect(codes(before.envelope)).toContain('PRV-101');
    await cli('compile', 'demo');
    const after = await cli('preview', 'demo', '--obstacles', 'client');
    expect(codes(after.envelope)).not.toContain('PRV-101');
  });

  it('--heat adds the travel-distance layer (the real field of the validation track)', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo', '--heat');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const s = readJson(res.envelope.result.sidecar);
    expect(s.layers.find((l) => l.name === 'heat').drawn).toBe(true);
    expect(codes(res.envelope)).not.toContain('PRV-103');
    expect(s.heat.maxDistUnits).toBeGreaterThan(0);
    expect(s.heat.speedUnitsPerSec).toBe(100);
    expect(s.legend.some((l) => l.kind === 'ramp')).toBe(true);
    const from = await cli('preview', 'demo', '--heat', '--heat-from', 'x,y');
    expect(from.exitCode).toBe(1);
    expect(codes(from.envelope)).toEqual(['PRV-001']);
  });

  it('--layers issues draws the findings of validate; without a validate command it says so (PRV-114)', async () => {
    const stub = {
      name: 'validate',
      summary: 'stub',
      params: { map: MAP_PARAM },
      mutates: false,
      run: () => ({ result: {}, diagnostics: [{ level: 'warn', code: 'PRV-109', message: 'stub finding', where: { kind: 'point', x: 0, y: 1500, name: 'Spawn' } }] }),
    };
    const { cli } = await setup({ extra: [stub] });
    const res = await cli('preview', 'demo', '--layers', 'issues');
    expect(res.exitCode).toBe(0);
    const s = readJson(res.envelope.result.sidecar);
    expect(s.issues).toHaveLength(1);
    expect(s.issues[0]).toMatchObject({ n: 1, level: 'warn', drawn: true, world: { x: 0, y: 1500 } });

    const dirs = tempRoots();
    const registry = await loadRegistry({ exclude: ['validate'] });
    const bare = (...argv) => runCli([...argv, '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, now: fixedClock(), log: () => {} });
    await bare('init', 'demo', '--territory', 'rect:2000x2000');
    const without = await bare('preview', 'demo', '--layers', 'issues');
    expect(without.exitCode).toBe(0);
    expect(codes(without.envelope)).toContain('PRV-114');
    expect(readJson(without.envelope.result.sidecar).layers.find((l) => l.name === 'issues').drawn).toBe(false);
  });
});

describe('preview: sheets and diffs', () => {
  it('--view sheet is one image of at most 2000 px with an overview and detail panels', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo', '--view', 'sheet');
    expect(res.exitCode).toBe(0);
    const r = res.envelope.result;
    expect(r.width).toBeLessThanOrEqual(2000);
    expect(r.height).toBeLessThanOrEqual(2000);
    expect(r.view).toBe('sheet');
    expect(r.png.endsWith('sheet.png')).toBe(true);
    expect(Array.isArray(r.window)).toBe(true);
    expect(r.window[0]).toMatchObject({ panel: 1, caption: 'OVERVIEW' });
    const s = readJson(r.sidecar);
    expect(s.kind).toBe('sheet');
    expect(s.panels.length).toBeGreaterThanOrEqual(2);
    expect(r.text[0]).toContain('Contact sheet: demo');
    const smaller = await cli('preview', 'demo', '--view', 'sheet', '--size', '1200');
    expect(smaller.envelope.result.width).toBeLessThanOrEqual(1200);
  });

  it('--diff previous marks what changed; the default file is diff.png; --diff-style side makes before | after', async () => {
    const { cli, work } = await setup();
    const res = await cli('preview', 'demo', '--diff', 'previous');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope.result.png).toBe(path.join(work, 'preview', 'diff.png'));
    const s = readJson(res.envelope.result.sidecar);
    expect(s.diff.counts.added).toBeGreaterThan(0);
    expect(s.diff.counts.removed).toBe(0);
    expect(res.envelope.result.text.join('\n')).toContain('Diff vs previous state');

    const side = await cli('preview', 'demo', '--diff', 'previous', '--diff-style', 'side', '--name', 'side');
    expect(side.exitCode).toBe(0);
    const ss = readJson(side.envelope.result.sidecar);
    expect(ss.kind).toBe('sheet');
    expect(ss.panels.map((p) => p.caption.split(':')[0])).toEqual(['BEFORE', 'AFTER']);
    expect(ss.panels[1].sidecar.diff.counts.added).toBeGreaterThan(0);
  });

  it('--diff <rev> and a hash prefix compare with that state; unresolvable references are PRV-004', async () => {
    const { cli, work } = await setup();
    const rev1 = await cli('preview', 'demo', '--diff', '1');
    expect(rev1.exitCode).toBe(0);
    expect(readJson(rev1.envelope.result.sidecar).diff.description).toContain('rev 1');
    const hash = MapDocument.load(work).meta.timeline[0].hash;
    const byHash = await cli('preview', 'demo', '--diff', hash.slice(0, 10));
    expect(byHash.exitCode).toBe(0);
    expect(readJson(byHash.envelope.result.sidecar).diff.counts).toEqual(readJson(rev1.envelope.result.sidecar).diff.counts);
    for (const ref of ['99', 'published', 'nonsense']) {
      const bad = await cli('preview', 'demo', '--diff', ref);
      expect(bad.exitCode, ref).toBe(1);
      expect(codes(bad.envelope), ref).toEqual(['PRV-004']);
    }
  });

  it('a diff against the current state has no differences (PRV-113) but still renders', async () => {
    const { cli, work } = await setup();
    const rev = MapDocument.load(work).rev;
    const res = await cli('preview', 'demo', '--diff', String(rev));
    expect(res.exitCode).toBe(0);
    expect(codes(res.envelope)).toContain('PRV-113');
  });

  it('a detail view of a diff without a window frames the changes', async () => {
    const { cli } = await setup();
    const res = await cli('preview', 'demo', '--view', 'detail', '--diff', '1');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.diagnostics.find((d) => d.code === 'PRV-108').message).toContain('changes of the diff');
  });
});

describe('preview: a big map keeps the printed result small', () => {
  it('80 points and many warnings: the envelope is not truncated and the full text is in the sidecar', async () => {
    const { cli, work } = await setup();
    const doc = MapDocument.load(work);
    for (let i = 0; i < 80; i++) doc.model.addPoint({ x: -1900 + (i % 10) * 380, y: -1900 + Math.floor(i / 10) * 40 }, `Point number ${i} with a longish name`, 'Camp');
    doc.commit('many points');
    const res = await cli('preview', 'demo', '--labels', 'numbers');
    expect(res.exitCode).toBe(0);
    expect(res.text.length).toBeLessThan(20000);
    expect(res.envelope.result.truncated).toBeUndefined();
    const sidecar = readJson(res.envelope.result.sidecar);
    expect(sidecar.markers.length).toBeGreaterThanOrEqual(80);
    expect(sidecar.text.join('\n').length).toBeGreaterThan(res.envelope.result.text.join('\n').length - 200);
    expect(res.envelope.result.text.join('\n')).toContain('more markers');
  });
});

// (three real node processes, init + preview + a failing preview: far above the default 5 s test timeout when the whole suite runs in parallel)
describe('preview: the real executable', { timeout: 30_000 }, () => {
  it('prints one ASCII JSON envelope on stdout, nothing on stderr, exit 0, and writes the files', async () => {
    const { spawnSync } = await import('node:child_process');
    const bin = path.resolve(import.meta.dirname, '..', '..', 'bin', 'map-agent.mjs');
    const dirs = tempRoots();
    const run = (args) => spawnSync(process.execPath, [bin, ...args, '--root', dirs.root, '--shared', dirs.shared], { encoding: 'utf8', env: { ...process.env, MAP_AGENT_ROOT: '', MAP_AGENT_SHARED: '' }, timeout: 60_000 });
    const init = run(['init', 'demo', '--territory', 'rect:3000x3000']);
    expect(init.status, init.stdout + init.stderr).toBe(0);
    fillDemo(dirs, 'demo');
    const out = path.join(tempDir(), 'cli.png');
    const res = run(['preview', 'demo', '--out', out, '--view', 'detail', '--center=0,0', '--zoom', '0.5', '--layers', 'navmesh']);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toMatch(/^[\x00-\x7f]*$/);
    const envelope = JSON.parse(res.stdout);
    expect(envelope).toMatchObject({ ok: true, command: 'preview', map: 'demo' });
    expect(envelope.result.png).toBe(out);
    expect([...fs.readFileSync(out).subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(envelope.result.unitsPerPx).toBe(2);
    const bad = run(['preview', 'demo', '--layers', 'bogus']);
    expect(bad.status).toBe(1);
    expect(JSON.parse(bad.stdout).diagnostics[0].code).toBe('PRV-002');
  });
});
