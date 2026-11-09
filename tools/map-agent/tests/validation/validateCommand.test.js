import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { Territory } from '../../lib/territory/Territory.js';
import { makeCli } from '../helpers/cli.js';
import { tempRoots, tempDir } from '../helpers/tmp.js';
import { fillDemo, workDir } from '../helpers/fixtures.js';
import { rect } from './helpers.js';

async function setup({ id = 'demo', content = true, extra, cwd } = {}) {
  const dirs = tempRoots();
  const cli = await makeCli(dirs, { extra, cwd });
  const init = await cli('init', id, '--territory', 'rect:4000x4000');
  expect(init.exitCode, JSON.stringify(init.envelope.diagnostics)).toBe(0);
  if (content) fillDemo(dirs, id);
  return { dirs, cli, work: workDir(dirs, id) };
}
const codes = (env) => env.diagnostics.map((d) => d.code);
const snapshot = (work) => Object.fromEntries(['map.json', 'meta.json', 'journal.jsonl', 'territory.json'].map((f) => [f, fs.readFileSync(path.join(work, f), 'utf8')]));

describe('the validate command', () => {
  it('runs with ONLY a map (what publish relies on): the full set, a result with summary/level/checksRun/checksSkipped, diagnostics for the findings', async () => {
    const { cli } = await setup();
    const res = await cli('validate', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const env = res.envelope;
    expect(env).toMatchObject({ ok: true, command: 'validate', map: 'demo' });
    expect(env.result).toMatchObject({ schema: 'map-validation-report/1', mapId: 'demo', ok: true, level: 'full', strict: false, lint: false });
    expect(env.result.summary).toMatchObject({ errors: 0 });
    expect(Array.isArray(env.result.checksRun)).toBe(true);
    expect(env.result.checksRun.length).toBeGreaterThan(55);
    expect(env.result.checksSkipped.map((s) => s.id)).toContain('contract.zone_ref_missing');
    expect(typeof env.result.text).toBe('string');
    expect(env.result.text).toContain('RESULT: PASSED');
    expect(env.diagnostics).toHaveLength(env.result.findings.length);
    expect(env.diagnostics.every((d) => /^VAL-\d{3}$/.test(d.code))).toBe(true);
  });

  it('is read-only: the working copy is byte-identical afterwards, no outputs are written, no lock is left', async () => {
    const { cli, work } = await setup();
    const before = snapshot(work);
    const rev = (await cli('info', 'demo')).envelope.rev;
    for (const argv of [['validate', 'demo'], ['validate', 'demo', '--level', 'cheap'], ['validate', 'demo', '--strict', '--lint']]) {
      const res = await cli(...argv);
      expect(res.envelope.rev).toBe(rev);
    }
    expect(snapshot(work)).toEqual(before);
    expect(fs.readdirSync(path.join(work, 'out'))).toEqual([]); // init creates the folder; validate writes nothing into it
    expect(fs.existsSync(path.join(work, '.lock'))).toBe(false);
  });

  it('reports a failing map: ok false, exit code 1, the errors first, with positions', async () => {
    const { cli, dirs } = await setup();
    const doc = MapDocument.load(workDir(dirs));
    doc.model.points = doc.model.points.filter((p) => p.name !== 'Spawn');
    doc.model.addPoint({ x: 99999, y: 0 }, 'Lost Home', 'Home');
    doc.commit('break it');
    const res = await cli('validate', 'demo');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.ok).toBe(false);
    expect(res.envelope.result.ok).toBe(false);
    expect(codes(res.envelope).slice(0, 2).sort()).toEqual(['VAL-022', 'VAL-030']);
    const lost = res.envelope.diagnostics.find((d) => d.code === 'VAL-022');
    expect(lost.where).toMatchObject({ kind: 'point', name: 'Lost Home', x: 99999, y: 0 });
    expect(res.envelope.result.text).toContain('RESULT: FAILED');
  });

  it("level 'cheap' runs fewer checks; an unknown level is rejected by the parameter schema", async () => {
    const { cli } = await setup();
    const full = (await cli('validate', 'demo')).envelope.result.checksRun.length;
    const cheap = await cli('validate', 'demo', '--level', 'cheap');
    expect(cheap.envelope.result.level).toBe('cheap');
    expect(cheap.envelope.result.checksRun.length).toBeLessThan(full);
    const bad = await cli('validate', 'demo', '--level', 'turbo');
    expect(bad.exitCode).toBe(1);
    expect(codes(bad.envelope)).toEqual(['CLI-002']);
    expect(bad.envelope.diagnostics[0].message).toContain('level');
  });

  it('--strict promotes the chosen warnings to errors; without it the same map passes', async () => {
    const { cli, dirs } = await setup();
    await cli('compile', 'demo'); // the baked obstacles now match the raw ones
    const doc = MapDocument.load(workDir(dirs));
    doc.model.addRect(rect(1400, 1400, 100, 100)); // ... and do not know this new one
    doc.commit('stale bake');
    const plain = await cli('validate', 'demo');
    expect(plain.exitCode).toBe(0);
    expect(plain.envelope.diagnostics.find((d) => d.code === 'VAL-180')).toMatchObject({ level: 'warn' });
    const strict = await cli('validate', 'demo', '--strict');
    expect(strict.exitCode).toBe(1);
    expect(strict.envelope.diagnostics.find((d) => d.code === 'VAL-180')).toMatchObject({ level: 'error' });
    expect(strict.envelope.result.strict).toBe(true);
    // compile re-bakes: the finding goes away
    await cli('compile', 'demo');
    expect((await cli('validate', 'demo', '--strict')).exitCode).toBe(0);
  });

  it('--lint adds the composition metrics (info only)', async () => {
    const { cli } = await setup();
    const res = await cli('validate', 'demo', '--lint');
    expect(res.envelope.result.lint).toBe(true);
    expect(res.envelope.result.checksRun).toContain('lint.cover_ratio');
    expect(res.envelope.diagnostics.filter((d) => d.code.startsWith('VAL-19')).every((d) => d.level === 'info')).toBe(true);
  });

  it('--minCorridor is passed on and echoed (CLI flag --min-corridor)', async () => {
    const { cli } = await setup();
    const res = await cli('validate', 'demo', '--min-corridor', '120');
    expect(res.envelope.result.inputs.minCorridor).toBe(120);
    const bad = await cli('validate', 'demo', '--min-corridor', '0');
    expect(codes(bad.envelope)).toEqual(['CLI-002']);
  });

  it('--config is resolved against the working directory and enables the contract checks', async () => {
    const cfg = tempDir('map-agent-cfg-');
    fs.writeFileSync(path.join(cfg, 'poispawners.json'), JSON.stringify([{ Id: 1, LocationMapId: 'demo', ZoneName: 'No Such Zone', Kind: 0, Params: { Population: 2 } }]));
    const { cli } = await setup({ cwd: path.dirname(cfg) });
    const rel = await cli('validate', 'demo', '--config', path.basename(cfg));
    expect(rel.exitCode).toBe(1);
    expect(rel.envelope.diagnostics.find((d) => d.code === 'VAL-060')).toMatchObject({ level: 'error', where: { kind: 'zone', name: 'No Such Zone' } });
    expect(rel.envelope.result.checksRun).toContain('contract.zone_ref_missing');
    expect(rel.envelope.result.inputs.config).toBe(cfg);
    const abs = await cli('validate', 'demo', '--config', cfg);
    expect(abs.exitCode).toBe(1);
  });

  it('a map without territory.json still validates what it can and reports terr.no_territory (not a crash)', async () => {
    const { cli, work } = await setup();
    fs.rmSync(path.join(work, 'territory.json'));
    const res = await cli('validate', 'demo');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics.find((d) => d.code === 'VAL-020')).toMatchObject({ level: 'error', where: { kind: 'territory' } });
    expect(res.envelope.result.inputs.territory).toBeNull();
    expect(res.envelope.result.checksRun).toContain('name.spawn_missing');
  });

  it('a corrupt territory.json is reported with the reason', async () => {
    const { cli, work } = await setup();
    const file = path.join(work, 'territory.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    json.polygons[0][0].x += 5; // fingerprint no longer matches
    fs.writeFileSync(file, JSON.stringify(json));
    const res = await cli('validate', 'demo');
    expect(res.envelope.diagnostics.find((d) => d.code === 'VAL-020').message).toContain('fingerprint mismatch');
  });

  it('a map without a working copy is DOC-001, an invalid id DOC-002', async () => {
    const { cli } = await setup();
    expect(codes((await cli('validate', 'nothere')).envelope)).toEqual(['DOC-001']);
    expect(codes((await cli('validate', 'Bad Id')).envelope)).toEqual(['DOC-002']);
  });

  it('is deterministic: two runs print identical results', async () => {
    const { cli } = await setup();
    const a = (await cli('validate', 'demo', '--lint')).text;
    const b = (await cli('validate', 'demo', '--lint')).text;
    expect(a).toBe(b);
  });

  it('is fast on a small map: cheap and full each well under a second', async () => {
    const { cli } = await setup();
    for (const level of ['cheap', 'full']) {
      const t = performance.now();
      await cli('validate', 'demo', '--level', level);
      expect(performance.now() - t).toBeLessThan(1000);
    }
  });

  it('is listed by help with its parameters, and its codes by help codes', async () => {
    const { cli } = await setup();
    const help = await cli('help', 'validate');
    expect(help.text).toContain('minCorridor');
    expect(help.text).toContain('strict');
    const valCodes = (await cli('help', 'codes:VAL')).envelope.result.codes.map((c) => c.code);
    const qryCodes = (await cli('help', 'codes:QRY')).envelope.result.codes.map((c) => c.code);
    expect(valCodes).toEqual(expect.arrayContaining(['VAL-001', 'VAL-181', 'VAL-099']));
    expect(qryCodes).toContain('QRY-004');
  });
});

describe('publish uses the real validate command as its gate', () => {
  it('a valid map publishes and the result records the validation', async () => {
    const { cli, dirs } = await setup();
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(res.envelope.result.validation).toMatchObject({ ran: true, ok: true, errors: 0 });
    expect(fs.existsSync(path.join(dirs.shared, 'demo', 'demo.json'))).toBe(true);
  });

  it('a map with a validation error is refused (PUB-002) and nothing is written; --force publishes it with the errors as warnings', async () => {
    const { cli, dirs } = await setup();
    const doc = MapDocument.load(workDir(dirs));
    doc.model.points = doc.model.points.filter((p) => p.name !== 'Spawn');
    doc.commit('no spawn');
    const refused = await cli('publish', 'demo');
    expect(refused.exitCode).toBe(1);
    expect(codes(refused.envelope)).toContain('PUB-002');
    expect(fs.existsSync(path.join(dirs.shared, 'demo'))).toBe(false);
    const forced = await cli('publish', 'demo', '--force');
    expect(forced.exitCode, JSON.stringify(forced.envelope.diagnostics)).toBe(0);
    expect(codes(forced.envelope)).toEqual(expect.arrayContaining(['PUB-105', 'VAL-030']));
    expect(forced.envelope.diagnostics.find((d) => d.code === 'VAL-030').level).toBe('warn');
  });

  it('the validate gate sees fresh baked obstacles (publish compiles first), so a stale bake never blocks it', async () => {
    const { cli, dirs } = await setup();
    const doc = MapDocument.load(workDir(dirs));
    doc.model.addRect(rect(1400, 1400, 100, 100));
    doc.commit('rect after the last compile');
    const res = await cli('publish', 'demo');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(codes(res.envelope)).not.toContain('VAL-180');
  });

  it('the territory used is the working copy territory: a polygon territory validates too', async () => {
    const { cli, dirs, work } = await setup();
    Territory.fromSpec('blob:4000x4000:seed=3').save(path.join(work, 'territory.json'));
    const res = await cli('validate', 'demo');
    expect(res.envelope.result.inputs.territory.kind).toBe('blob');
    expect(dirs).toBeDefined();
  });
});
