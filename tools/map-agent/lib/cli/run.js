// The command runner: argv -> registry -> validated args -> ctx -> command.run -> envelope -> exit code.
// Everything here is in-process and side-effect free apart from what commands do: it never touches
// process.exit / process.stdout, so tests (and a later MCP wrapper) call runCli()/executeCommand() directly.
//
// Pipeline for one command:
//   1. look it up (CLI-001), validate args against `params` (CLI-002, path-qualified messages)
//   2. resolve + validate the map id (DOC-002) -> ctx.map / ctx.paths
//   3. mutating commands run inside the work-dir lock (only when the work dir exists, or for createsMap)
//   4. AgentError -> error Diagnostic; any other exception -> CLI-006 (stack goes to stderr, not stdout)
//   5. envelope { ok, command, map, rev, result, diagnostics, artifacts }; ok defaults to "no error diagnostic"

import fs from 'node:fs';
import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { diag, errorToDiagnostic, hasErrors, asciiSafe } from '../kernel/diagnostics.js';
import { withLock } from '../kernel/fsStore.js';
import { assertMapId, resolveRoots, workPaths } from '../doc/paths.js';
import { getDefaultRegistry } from '../commands/_registry.js';
import { CommandContext } from './context.js';
import { makeEnvelope, limitEnvelope, toAsciiJson, MAX_INLINE_CHARS } from './envelope.js';
import { formatError, validateParams } from './schema.js';
import { parseCommandLine } from './args.js';
import { buildHelp } from './help.js';
import { withSummary } from './summary.js';

function failure(command, map, diagnostics) {
  return makeEnvelope({ ok: false, command, map, diagnostics });
}

function safeDiagnostic(err) {
  try {
    return errorToDiagnostic(err);
  } catch {
    return diag('CLI-006', `internal error: ${asciiSafe(err.message)} (code ${asciiSafe(err.code)} is not registered)`, { where: { kind: 'internal' } });
  }
}

/**
 * @typedef {object} Runtime
 * @property {import('../commands/_registry.js').Registry} registry
 * @property {string} root
 * @property {string} shared
 * @property {string} cwd
 * @property {Record<string, string|undefined>} env
 * @property {() => Date} now
 * @property {(msg: string) => void} log
 */

/** The CLI-001 failure envelope for a command (or help topic) the registry does not know; `as` names the envelope's command. */
function unknownCommand(registry, name, as = name) {
  return failure(as, null, [diag('CLI-001', `unknown command ${JSON.stringify(name)}`, { where: { kind: 'param', name: 'command' }, hint: `commands: ${registry.names().join(', ')}` })]);
}

/**
 * Runs one command by name with an already-built params object (CLI flags are converted before this; nested
 * ctx.invoke() calls and the later MCP wrapper call it directly). Never throws.
 * @param {Runtime} runtime
 * @param {string} name
 * @param {Record<string, unknown>} rawArgs
 * @param {{ doc: any, territory: any }|null} [state] shared loaded doc/territory for nested invocations
 * @returns {Promise<import('./envelope.js').Envelope>}
 */
export async function executeCommand(runtime, name, rawArgs, state = null) {
  const command = runtime.registry.get(name);
  if (!command) {
    return unknownCommand(runtime.registry, name);
  }
  const checked = validateParams(command.params, rawArgs ?? {});
  if (!checked.ok) {
    return failure(
      name,
      null,
      checked.errors.map((e) => diag('CLI-002', formatError(e), { where: { kind: 'param', name: e.path.split(/[.[]/)[0] || undefined }, hint: `see: help ${name}` })),
    );
  }
  const args = checked.value;

  let mapId = null;
  if ('map' in command.params) {
    try {
      mapId = assertMapId(args.map);
    } catch (err) {
      return failure(name, null, [safeDiagnostic(err)]);
    }
  }

  const ctx = new CommandContext({
    registry: runtime.registry,
    root: runtime.root,
    shared: runtime.shared,
    map: mapId,
    cwd: runtime.cwd,
    env: runtime.env,
    now: runtime.now,
    log: runtime.log,
    state: state ?? undefined,
    execute: (n, a, st) => executeCommand(runtime, n, a, st),
  });

  let returned;
  try {
    const lock = runtime.registry.isMutating(command, args) && ctx.paths && (command.createsMap || fs.existsSync(ctx.paths.dir));
    returned = lock ? await withLock(ctx.paths.lock, () => command.run(ctx, args)) : await command.run(ctx, args);
  } catch (err) {
    if (err instanceof AgentError) {
      return makeEnvelope({ ok: false, command: name, map: mapId, rev: ctx.currentRev(), diagnostics: [safeDiagnostic(err), ...(err.diagnostics ?? [])] });
    }
    runtime.log(`internal error in "${name}": ${err && err.stack ? err.stack : err}`);
    return makeEnvelope({
      ok: false,
      command: name,
      map: mapId,
      rev: ctx.currentRev(),
      diagnostics: [diag('CLI-006', `internal error in "${name}": ${asciiSafe(err && err.message ? err.message : err)}`, { where: { kind: 'internal', name }, hint: 'this is a bug in map-agent, not in the input; report it with the command line' })],
    });
  }

  const r = returned ?? {};
  const diagnostics = r.diagnostics ?? [];
  return makeEnvelope({
    ok: r.ok ?? !hasErrors(diagnostics),
    command: name,
    map: mapId,
    rev: ctx.currentRev(),
    result: withSummary(r.result ?? null, r.summary),
    diagnostics,
    artifacts: r.artifacts ?? [],
  });
}

/**
 * Runs a command line in-process.
 * @param {string[]} argv arguments after the executable (e.g. ['init', 'demo', '--territory', 'rect:4000x4000'])
 * @param {{ env?: Record<string, string|undefined>, cwd?: string, now?: () => Date, registry?: import('../commands/_registry.js').Registry, log?: (msg: string) => void, maxInline?: number }} [options]
 *   `registry`: a custom registry (tests add stub commands via loadRegistry({ extra })).
 *   `maxInline`: characters after which the result goes to out/last-result.json (default 20000).
 * @returns {Promise<{ exitCode: 0|1, envelope: import('./envelope.js').Envelope, text: string }>}
 *   `text` is the ASCII-only JSON to print on stdout.
 */
export async function runCli(argv, options = {}) {
  const { env = process.env, cwd = process.cwd(), now = () => new Date(), log = (msg) => process.stderr.write(`${msg}\n`), maxInline = MAX_INLINE_CHARS } = options;
  let registry;
  try {
    registry = await (options.registry ?? getDefaultRegistry()); // a registry or a promise of one
  } catch (err) {
    // e.g. a command file of some track has a syntax error: still answer with a proper envelope
    log(`cannot load the commands: ${err && err.stack ? err.stack : err}`);
    const broken = failure('cli', null, [diag('CLI-006', `cannot load the command modules: ${asciiSafe(err && err.message ? err.message : err)}`, { where: { kind: 'internal' }, hint: 'a file in lib/commands/ is broken; run the tests to find it' })]);
    return { exitCode: 1, envelope: broken, text: toAsciiJson(broken) };
  }
  const parsed = parseCommandLine(argv, registry);

  let envelope;
  const { root, shared } = resolveRoots({ root: parsed.global.root, shared: parsed.global.shared, env, cwd });
  if (parsed.errors.length > 0) {
    envelope = failure(parsed.name ?? 'cli', null, parsed.errors.map((message) => diag('CLI-002', asciiSafe(message), { where: { kind: 'param' }, hint: parsed.name ? `see: help ${parsed.name}` : 'see: help' })));
  } else if (parsed.help) {
    const help = buildHelp(registry, parsed.helpTopic ?? null);
    envelope = help.found
      ? makeEnvelope({ ok: true, command: 'help', result: help.result })
      : unknownCommand(registry, parsed.helpTopic, 'help');
  } else if (parsed.unknownCommand) {
    envelope = unknownCommand(registry, parsed.unknownCommand);
  } else {
    envelope = await executeCommand({ registry, root, shared, cwd, env, now, log }, parsed.name, parsed.args);
  }

  const lastResultPath = envelope.map ? workPaths(root, envelope.map).lastResult : path.join(root, 'last-result.json');
  const limited = limitEnvelope(envelope, { maxInline, lastResultPath });
  return { exitCode: limited.envelope.ok ? 0 : 1, envelope: limited.envelope, text: limited.text };
}
