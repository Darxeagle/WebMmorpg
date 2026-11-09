// In-process CLI driver for tests: always passes explicit --root/--shared (so nothing can fall back to the real
// work root or shared/maps), an empty environment (unless a test hands one in) and a silent logger.

import { runCli } from '../../lib/cli/run.js';
import { loadRegistry } from '../../lib/commands/_registry.js';

/** A fixed clock: each call advances one second from 2026-01-01T00:00:00Z. */
export function fixedClock(startMs = Date.UTC(2026, 0, 1)) {
  let t = startMs;
  return () => new Date((t += 1000));
}

/** Commands added by the R1 tracks; R0 tests that pin the bare foundation exclude them (see `exclude` below). */
export const LATER_TRACK_COMMANDS = Object.freeze(['apply', 'preview', 'query', 'validate', 'bake']);

/**
 * @param {{ root: string, shared: string }} dirs
 * @param {{ extra?: object[], exclude?: string[], clock?: () => Date, cwd?: string, maxInline?: number, env?: Record<string, string> }} [opts]
 *   `extra`: stub commands (e.g. validate, preview); `exclude`: discovered command names to leave out
 *   (R0 tests pass LATER_TRACK_COMMANDS so they keep testing the foundation in isolation); `env`: the environment the CLI sees
 *   (e.g. MAP_AGENT_DECOR pointing at a file that is not there, to prove the missing-registry paths even though the repo now ships a real one);
 *   `skipBake` (default true): every `publish` gets `--skip-bake`. Every map is parchment (a map without a `look` too), so a publish bakes with the real Godot unless it is told not
 *   to: a test that is not about the bake never starts Godot. A test about the bake passes `skipBake: false` and installs the fake Godot of helpers/fakeGodot.js.
 * @returns {Promise<(...argv: string[]) => Promise<{ exitCode: number, envelope: any, text: string }>>}
 */
export async function makeCli({ root, shared }, { extra = [], exclude = [], clock = fixedClock(), cwd, maxInline, env = {}, skipBake = true } = {}) {
  const registry = await loadRegistry({ extra, exclude });
  const withBakeFlag = (argv) => (skipBake && argv[0] === 'publish' && !argv.includes('--skip-bake') ? [...argv, '--skip-bake'] : argv);
  return (...argv) => runCli([...withBakeFlag(argv), '--root', root, '--shared', shared], { env, registry, now: clock, log: () => {}, cwd, maxInline });
}
