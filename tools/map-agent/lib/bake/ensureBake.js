// THE bake implementation, shared by the `bake` command (lib/commands/bake.js) and `publish` (lib/compile/publish.js): makes sure out/<map>.bake/ is fresh against the
// compiled client file. The Godot sequence itself (import when needed, run, one failure text) is runGodotProject of godot.js.

import { AgentError } from '../kernel/errors.js';
import { diag } from '../kernel/diagnostics.js';
import { bakeState } from './state.js';
import { bakeDeps, runGodotProject, godotNotFoundMessage, CLIENT_GODOT_DIR, GODOT_PLACES_HINT } from './godot.js';

export const DEFAULT_TIMEOUT_SEC = 600;

/**
 * Makes sure out/<map>.bake/ is fresh against `clientText` (the compiled client file, which compile has already written to the work copy). A fresh bake needs no Godot
 * (BAK-102). Otherwise Godot runs (the one-time project import first when needed) and the manifest it writes must match the client file (BAK-003). On success the bake
 * is noted in `meta.baked` (BAK-101).
 *
 * Pushes its diagnostics into `diagnostics`. Godot not found throws AgentError BAK-001; a failed run does not throw: `ok` is false with BAK-002 / BAK-003 pushed.
 * @param {import('../cli/context.js').CommandContext} ctx
 * @param {{ clientText: string, force?: boolean, godot?: string, timeoutSec?: number }} opts
 * @param {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics
 * @returns {Promise<{ ok: boolean, baked: boolean, before: object, after: object, seconds: number, found?: { exe: string, source: string }, run?: { code: number|null, timedOut: boolean }, logs: string[] }>}
 */
export async function ensureBake(ctx, { clientText, force = false, godot, timeoutSec = DEFAULT_TIMEOUT_SEC }, diagnostics) {
  const paths = ctx.paths;
  // already fresh: nothing to do
  const before = bakeState(clientText, paths.bakeManifest);
  if (before.state === 'fresh' && !force) {
    diagnostics.push(diag('BAK-102', `the bake is already fresh (${before.tiles} tiles); Godot was not run`, { where: { kind: 'file', name: `${ctx.map}.bake.json` } }));
    return { ok: true, baked: false, before, after: before, seconds: 0, logs: [] };
  }

  // Godot
  const found = bakeDeps.findGodot({ param: godot, env: ctx.env });
  if (!found.exe) throw new AgentError('BAK-001', godotNotFoundMessage(found), { where: { kind: 'param', name: 'godot' }, hint: GODOT_PLACES_HINT });
  const used = { exe: found.exe, source: found.source };

  // the baker (after the one-time project import, when the project was never opened by Godot). Exit code AND the manifest are the truth.
  const bakerArgs = ['--path', CLIENT_GODOT_DIR, 'res://tools/bake_map.tscn', '--', `--map=${ctx.map}`, `--client=${paths.client}`, `--out=${paths.bake}`];
  const res = await runGodotProject(found.exe, bakerArgs, { timeoutMs: timeoutSec * 1000, onLine: (line) => ctx.log(`godot: ${line}`), what: 'the baker' });
  const logs = res.tail;
  if (!res.ok && res.step === 'import') {
    diagnostics.push(diag('BAK-002', res.message, { where: { kind: 'file', name: 'clientGodot' } }));
    return { ok: false, baked: false, before, after: before, seconds: res.seconds, found: used, run: res.run, logs };
  }
  const after = bakeState(clientText, paths.bakeManifest);
  if (!res.ok) {
    diagnostics.push(diag('BAK-002', res.message, { where: { kind: 'file', name: `${ctx.map}.bake` }, hint: 'result.log has the last 60 output lines; the old bake is gone (the baker deletes it first), run bake again after fixing the cause' }));
    return { ok: false, baked: false, before, after, seconds: res.seconds, found: used, run: res.run, logs };
  }
  const seconds = res.seconds;
  if (after.state !== 'fresh') {
    const detail = after.manifestHash ? `manifest input_hash ${after.manifestHash.slice(0, 12)} / look version ${after.version}, expected ${after.expectedHash.slice(0, 12)} / ${after.expectedVersion}` : `manifest ${after.state}${after.reason ? ` (${after.reason})` : ''}`;
    diagnostics.push(diag('BAK-003', `the baker exited 0 but the bake does not match the compiled client file: ${detail}`, {
      where: { kind: 'file', name: `${ctx.map}.bake.json` },
      hint: 'the Godot side hashes the file differently than lib/bake/hash.js (LOOK_BAKE_VERSION or the CR rule moved?) or the baker wrote elsewhere; clientGodot/tests/test_map_bake.gd and tests/bake.test.js pin the same vector',
    }));
    return { ok: false, baked: false, before, after, seconds, found: used, run: res.run, logs };
  }

  // record (the bake is not a map revision: only a meta note)
  ctx.doc.setMeta({ baked: { inputHash: after.manifestHash, lookBakeVersion: after.version, tiles: after.tiles, bytes: after.bytes, rev: ctx.doc.rev, at: ctx.now().toISOString() } });
  diagnostics.push(diag('BAK-101', `baked ${after.tiles} tiles, ${(after.bytes / 1048576).toFixed(2)} MB in ${seconds} s`, { where: { kind: 'file', name: `${ctx.map}.bake.json` } }));
  return { ok: true, baked: true, before, after, seconds, found: used, run: res.run, logs };
}
