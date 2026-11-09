// The MCP tools, generated from the command registry so a tool can never drift from its command.
//
//   one tool per registry command, named map_<command> (map_init, map_apply, map_query ...):
//     description = the command summary (+ a short MCP usage hint), inputSchema = toJsonSchema(command.params)
//   plus two read-only views of the op library that only exist over MCP (the CLI has them as flags of apply):
//     map_catalog   = apply --catalog        map_describe {op, schema?} = apply --describe <op> [--schema]
//
// A call runs through the SAME pipeline the CLI uses: executeCommand (argument validation with path-qualified errors,
// the work-dir lock for mutating commands, AgentError -> diagnostics, CLI-006 for a crash) and limitEnvelope (an envelope
// over 20000 characters is spilled to out/last-result.json and the compact `summary` stays inline, ASCII-only JSON).
// The only differences from a CLI call: the arguments are an object (so object params such as apply's `batchJson` work)
// and the roots come from the environment only (MAP_AGENT_ROOT / MAP_AGENT_SHARED, default like the CLI): a tool
// argument `root` / `shared` does not exist.

import path from 'node:path';
import { diag, asciiSafe } from '../lib/kernel/diagnostics.js';
import { resolveRoots, workPaths } from '../lib/doc/paths.js';
import { Registry, assertCommand } from '../lib/commands/_registry.js';
import { executeCommand } from '../lib/cli/run.js';
import { makeEnvelope, limitEnvelope, MAX_INLINE_CHARS } from '../lib/cli/envelope.js';
import { toJsonSchema } from '../lib/cli/schema.js';

export const TOOL_PREFIX = 'map_';

/**
 * A short usage hint appended to the summary of a few commands (a tool description is paid for in every context: keep them
 * short). A command without an entry just has its summary; an entry for a command that no longer exists is harmless.
 */
const HINTS = {
  init: 'Start here, then call map_apply.',
  apply: 'Give the batch inline as batchJson: { "label": "...", "ops": [ { "op": "zone.add", ... } ] } ("version" and "map" may be left out). map_catalog lists the ops, map_describe shows one in full.',
  preview: 'The PNG is written to disk and its path is in the result (summary.png, artifacts): open it with your image reader; no image is returned inline.',
  publish: 'Writes into the shared maps dir: use dryRun first. A parchment-look map is baked with Godot first (skipBake: publish without).',
  bake: 'Runs Godot (real window, 15-60 s per map).',
};

/** The op library views (they call `apply --catalog` / `apply --describe` through ctx.invoke, so they cannot drift from apply). */
const CATALOG_MAP = 'catalog'; // any valid map id: apply's catalog / describe modes never read a working copy

/** Turns the envelope of a nested `apply` call into the return value of a virtual command (the runner builds the real envelope). */
function passThrough(inner) {
  return { ok: inner.ok, result: inner.result, diagnostics: inner.diagnostics, artifacts: inner.artifacts };
}

/** @type {import('../lib/commands/_registry.js').Command[]} */
const VIRTUAL_COMMANDS = [
  {
    name: 'catalog',
    summary: 'List every placement op that map_apply accepts (name, kind, one-line summary, required params, roles) and the batch header fields. Read-only, needs no map.',
    params: {},
    mutates: false,
    async run(ctx) {
      return passThrough(await ctx.invoke('apply', { map: CATALOG_MAP, catalog: true }));
    },
  },
  {
    name: 'describe',
    summary: 'Show one placement op in full (description, params, a complete example); schema: true adds its JSON schema (big for composite ops such as settlement.add). Read-only, needs no map.',
    params: {
      op: { type: 'string', required: true, minLength: 1, description: 'Op name, e.g. zone.add (map_catalog lists them).' },
      schema: { type: 'boolean', description: 'Also include the op JSON schema.' },
    },
    mutates: false,
    async run(ctx, args) {
      return passThrough(await ctx.invoke('apply', { map: CATALOG_MAP, describe: args.op, ...(args.schema ? { schema: true } : {}) }));
    },
  },
];

/**
 * @typedef {object} Tool
 * @property {string} name map_<command>
 * @property {string} description
 * @property {object} inputSchema JSON Schema, type object
 * @property {string} command the registry command name
 *
 * @typedef {object} Toolbox
 * @property {Registry} registry the commands plus the two virtual ones (what executeCommand runs against)
 * @property {Tool[]} tools sorted by name
 * @property {(name: string) => Tool|undefined} find
 */

/**
 * Builds the tools of a command registry.
 * @param {Registry} base
 * @returns {Toolbox}
 */
export function buildToolbox(base) {
  const commands = new Map(base.list().map((c) => [c.name, c]));
  if (commands.has('apply')) {
    for (const virtual of VIRTUAL_COMMANDS) {
      if (commands.has(virtual.name)) throw new Error(`the registry already has a command "${virtual.name}": it would shadow the MCP tool ${TOOL_PREFIX}${virtual.name}`);
      assertCommand(virtual, virtual.name, `mcp:${virtual.name}`);
      commands.set(virtual.name, virtual);
    }
  }
  const registry = new Registry([...commands.values()]);
  const tools = registry.list().map((command) => ({
    name: `${TOOL_PREFIX}${command.name}`,
    description: HINTS[command.name] ? `${command.summary} ${HINTS[command.name]}` : command.summary,
    inputSchema: toJsonSchema(command.params),
    command: command.name,
  }));
  const byName = new Map(tools.map((t) => [t.name, t]));
  if (byName.size !== tools.length) throw new Error('two commands map to the same MCP tool name');
  return { registry, tools, find: (name) => byName.get(name) };
}

/** The wire form of a tool for tools/list. */
export const toListEntry = ({ name, description, inputSchema }) => ({ name, description, inputSchema });

/**
 * Runs one tool call.
 * @param {Toolbox} toolbox
 * @param {Tool} tool
 * @param {unknown} args the `arguments` of the tools/call request
 * @param {{ env?: Record<string, string|undefined>, cwd?: string, now?: () => Date, log?: (msg: string) => void, maxInline?: number }} [options]
 * @returns {Promise<{ envelope: import('../lib/cli/envelope.js').Envelope, text: string, isError: boolean }>} `text` is the ASCII-only JSON to return
 */
export async function runTool(toolbox, tool, args, { env = process.env, cwd = process.cwd(), now = () => new Date(), log = (msg) => process.stderr.write(`${msg}\n`), maxInline = MAX_INLINE_CHARS } = {}) {
  const { root, shared } = resolveRoots({ env, cwd }); // the CLI's defaults and precedence, minus the flags
  let envelope;
  try {
    envelope = await executeCommand({ registry: toolbox.registry, root, shared, cwd, env, now, log }, tool.command, args ?? {});
  } catch (err) {
    // executeCommand never throws; this keeps the server alive if that ever stops being true
    log(`internal error in tool "${tool.name}": ${err && err.stack ? err.stack : err}`);
    envelope = makeEnvelope({ ok: false, command: tool.command, diagnostics: [diag('CLI-006', `internal error in "${tool.command}": ${asciiSafe(err && err.message ? err.message : err)}`, { where: { kind: 'internal', name: tool.command } })] });
  }
  const lastResultPath = envelope.map ? workPaths(root, envelope.map).lastResult : path.join(root, 'last-result.json');
  const limited = limitEnvelope(envelope, { maxInline, lastResultPath });
  return { envelope: limited.envelope, text: limited.text, isError: !limited.envelope.ok };
}
