// One REAL subprocess smoke test: the actual executable, real argv, real stdout/stderr/exit code.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { tempRoots } from './helpers/tmp.js';
import { fillDemo } from './helpers/fixtures.js';

const BIN = fileURLToPath(new URL('../bin/map-agent.mjs', import.meta.url));

function run(args, dirs, { withRoots = true } = {}) {
  const argv = withRoots ? [BIN, ...args, '--root', dirs.root, '--shared', dirs.shared] : [BIN, ...args];
  const res = spawnSync(process.execPath, argv, { encoding: 'utf8', env: { ...process.env, MAP_AGENT_ROOT: '', MAP_AGENT_SHARED: '' }, timeout: 60_000 });
  let envelope = null;
  try {
    envelope = JSON.parse(res.stdout);
  } catch {
    /* asserted below */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, envelope };
}

// each test starts several node processes one after another: under a loaded machine (the whole suite in parallel) that
// takes far longer than the default 5 s test timeout, so the limit is generous (the spawns have their own 60 s cap)
describe('bin/map-agent.mjs (real subprocess)', { timeout: 40_000 }, () => {
  it('init -> compile -> info -> undo -> history, with envelopes on stdout and exit codes 0/1', () => {
    const dirs = tempRoots();
    const init = run(['init', 'demo', '--territory', 'rect:4000x4000'], dirs);
    expect(init.status, init.stdout + init.stderr).toBe(0);
    expect(init.envelope).toMatchObject({ ok: true, command: 'init', map: 'demo', rev: 1 });
    expect(init.stderr).toBe('');
    expect(init.stdout).toMatch(/^[\x00-\x7f]*$/);
    expect(init.stdout.endsWith('}\n')).toBe(true);

    fillDemo(dirs); // content through the library, as the later ops track will do

    const compile = run(['compile', 'demo'], dirs);
    expect(compile.status, compile.stdout + compile.stderr).toBe(0);
    expect(compile.envelope.result.stats.walkable.bounds).toEqual({ minX: -1990, minY: -1990, maxX: 1990, maxY: 1990 });
    expect(compile.envelope.result.stats.walkable.holes).toBe(2);
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'out', 'demo.server.geojson'))).toBe(true);
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'out', 'demo.client.json'))).toBe(true);

    const info = run(['info', 'demo'], dirs);
    expect(info.status).toBe(0);
    expect(info.envelope.result.compiled.fresh).toBe(true);
    expect(info.envelope.result.counts.bakedObstacles).toBe(2);

    const undo = run(['undo', 'demo'], dirs);
    expect(undo.status, undo.stdout).toBe(0);
    expect(undo.envelope.result.restored).toBe('fill demo content');

    const history = run(['history', 'demo'], dirs);
    expect(history.status).toBe(0);
    expect(history.envelope.result.entries.map((e) => e.kind)).toContain('undo');

    const tooFar = run(['undo', 'demo', '--steps', '50'], dirs);
    expect(tooFar.status).toBe(1);
    expect(tooFar.envelope).toMatchObject({ ok: false, result: null });
    expect(tooFar.envelope.diagnostics[0].code).toBe('DOC-006');
  });

  it('failures exit 1 with a parseable envelope; unknown commands and bad parameters too', () => {
    const dirs = tempRoots();
    const unknown = run(['frobnicate'], dirs);
    expect(unknown.status).toBe(1);
    expect(unknown.envelope.diagnostics[0].code).toBe('CLI-001');
    const missing = run(['init', 'demo'], dirs);
    expect(missing.status).toBe(1);
    expect(missing.envelope.diagnostics[0].message).toMatch(/^territory: required/);
    const ghost = run(['compile', 'ghost'], dirs);
    expect(ghost.status).toBe(1);
    expect(ghost.envelope.diagnostics[0].code).toBe('DOC-001');
  });

  it('help works with no arguments and without roots', () => {
    const dirs = tempRoots();
    const help = run([], dirs, { withRoots: false });
    expect(help.status).toBe(0);
    expect(help.envelope.result.commands.map((c) => c.name)).toContain('publish');
    expect(run(['help', 'compile'], dirs, { withRoots: false }).envelope.result.name).toBe('compile');
  });

  it('honours MAP_AGENT_ROOT / MAP_AGENT_SHARED from the environment', () => {
    const dirs = tempRoots();
    const res = spawnSync(process.execPath, [BIN, 'init', 'envmap', '--territory', 'rect:300x300'], { encoding: 'utf8', env: { ...process.env, MAP_AGENT_ROOT: dirs.root, MAP_AGENT_SHARED: dirs.shared } });
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(fs.existsSync(path.join(dirs.root, 'envmap', 'map.json'))).toBe(true);
  });
});
