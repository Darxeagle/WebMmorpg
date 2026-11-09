// The command registry. Every `lib/commands/<name>.js` (except files starting with `_`) is discovered with
// readdirSync and must `export default` a command object, so a track adds a command by adding ONE file and never
// edits a shared index.
//
// Command shape:
//
//   export default {
//     name: 'compile',                     // must equal the file name without .js
//     summary: 'one line for help',
//     params: { map: MAP_PARAM, ... },     // { name: Schema }, see cli/schema.js; positional hints for the CLI
//     mutates: true,                       // boolean, or (args) => boolean; true = runner holds the work-dir lock
//     createsMap: false,                   // true only for init (lock even though the work dir may not exist yet)
//     async run(ctx, args) { ... return { result, diagnostics, artifacts, ok? }; },
//   };
//
// `run` may throw AgentError (becomes an error Diagnostic + ok:false); any other exception is an internal error
// (CLI-006). Param names `root`, `shared` and `help` are reserved for global flags.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const COMMANDS_DIR = path.dirname(fileURLToPath(import.meta.url));
const RESERVED_PARAMS = new Set(['root', 'shared', 'help']);

/**
 * @typedef {object} Command
 * @property {string} name
 * @property {string} summary
 * @property {Record<string, import('../cli/schema.js').Schema>} params
 * @property {boolean | ((args: any) => boolean)} mutates
 * @property {boolean} [createsMap]
 * @property {(ctx: import('../cli/context.js').CommandContext, args: any) => Promise<CommandReturn>|CommandReturn} run
 *
 * @typedef {object} CommandReturn
 * @property {unknown} [result] command-specific JSON-serialisable payload
 * @property {object} [summary] a compact object (about 2 KB at most: counts, the first findings with coordinates) that the runner puts first in result.summary; it stays inline when the full result is spilled to out/last-result.json (cli/summary.js)
 * @property {import('../kernel/diagnostics.js').Diagnostic[]} [diagnostics]
 * @property {Artifact[]} [artifacts]
 * @property {boolean} [ok] default: true unless an error-level diagnostic is present
 *
 * @typedef {object} Artifact
 * @property {string} kind 'map' | 'territory' | 'server-geojson' | 'client-json' | 'png' | 'full-result' | ...
 * @property {string} path absolute path
 * @property {number} [bytes]
 * @property {string} [sha256]
 * @property {string} [description]
 */

/** Throws a descriptive Error when a loaded command module does not follow the contract. */
export function assertCommand(command, expectedName, source) {
  const where = `command module ${source}`;
  if (!command || typeof command !== 'object') throw new Error(`${where}: default export must be a command object`);
  if (command.name !== expectedName) throw new Error(`${where}: name ${JSON.stringify(command.name)} must equal the file name ${JSON.stringify(expectedName)}`);
  if (typeof command.summary !== 'string' || command.summary === '') throw new Error(`${where}: summary must be a non-empty string`);
  if (!command.params || typeof command.params !== 'object') throw new Error(`${where}: params must be an object ({} when there are none)`);
  if (typeof command.run !== 'function') throw new Error(`${where}: run must be a function`);
  if (typeof command.mutates !== 'boolean' && typeof command.mutates !== 'function') throw new Error(`${where}: mutates must be a boolean or a function of the args`);
  for (const key of Object.keys(command.params)) {
    if (RESERVED_PARAMS.has(key)) throw new Error(`${where}: param name "${key}" is reserved for a global flag`);
    if (!command.params[key] || typeof command.params[key].type !== 'string') throw new Error(`${where}: param "${key}" needs a schema with a type`);
  }
}

export class Registry {
  /** @param {Command[]} commands */
  constructor(commands) {
    /** @type {Map<string, Command>} */
    this.commands = new Map();
    for (const c of commands) this.commands.set(c.name, c);
  }
  has(name) {
    return this.commands.has(name);
  }
  /** @returns {Command|undefined} */
  get(name) {
    return this.commands.get(name);
  }
  /** Command names, sorted. */
  names() {
    return [...this.commands.keys()].sort();
  }
  /** @returns {Command[]} sorted by name */
  list() {
    return this.names().map((n) => this.commands.get(n));
  }
  /** Whether running `command` with `args` changes state (evaluates a function-valued `mutates`). */
  isMutating(command, args) {
    return typeof command.mutates === 'function' ? Boolean(command.mutates(args)) : command.mutates;
  }
}

/**
 * Discovers and loads the commands.
 * @param {{ commandsDir?: string, extra?: Command[], exclude?: string[] }} [opts]
 *   `extra`: commands added programmatically (tests register stub `validate`/`preview` this way; an extra with
 *   the same name replaces the discovered one). `exclude`: names to leave out.
 * @returns {Promise<Registry>}
 */
export async function loadRegistry({ commandsDir = COMMANDS_DIR, extra = [], exclude = [] } = {}) {
  const files = fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js') && !f.startsWith('_')).sort();
  const commands = new Map();
  for (const file of files) {
    const name = file.slice(0, -3);
    if (exclude.includes(name)) continue;
    const mod = await import(pathToFileURL(path.join(commandsDir, file)).href);
    assertCommand(mod.default, name, file);
    commands.set(name, mod.default);
  }
  for (const command of extra) {
    assertCommand(command, command.name, `extra:${command.name}`);
    commands.set(command.name, command);
  }
  return new Registry([...commands.values()]);
}

let defaultRegistry = null;
/** The registry of the real commands directory, loaded once per process. */
export async function getDefaultRegistry() {
  if (!defaultRegistry) defaultRegistry = await loadRegistry();
  return defaultRegistry;
}
