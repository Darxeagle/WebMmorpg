// Command line -> { command name, params object }. Uses Node's built-in util.parseArgs; the accepted flags of a
// command are generated from its `params` declaration:
//
//   map-agent [--root <dir>] [--shared <dir>] <command> [positional args] [--flags]
//
// - the command name must be the first argument after the optional leading --root/--shared
// - a param is a --kebab-case flag (allowExisting -> --allow-existing); params with `positional: n` can also be
//   given as the n-th bare argument; array params repeat the flag
// - a value that starts with "-" must use the --flag=value form (parseArgs rule), e.g. --padding=-5
// - --root / --shared are global and may appear before or after the command

import { parseArgs } from 'node:util';
import { coerceCliValue } from './schema.js';

export const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * @typedef {object} ParsedCommandLine
 * @property {string} [name] command name
 * @property {Record<string, unknown>} [args] raw (coerced, not yet validated) params
 * @property {{ root?: string, shared?: string }} global
 * @property {boolean} [help] help was requested
 * @property {string|null} [helpTopic] command name or 'codes' after `help`
 * @property {string[]} errors problems with the command line itself (reported as CLI-002)
 * @property {string} [unknownCommand] set when the first argument is not a registered command
 */

/**
 * @param {string[]} argv arguments after `node bin/map-agent.mjs`
 * @param {import('../commands/_registry.js').Registry} registry
 * @returns {ParsedCommandLine}
 */
export function parseCommandLine(argv, registry) {
  /** @type {ParsedCommandLine} */
  const out = { global: {}, errors: [] };
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { ...out, help: true, helpTopic: null };
    const m = /^--(root|shared)(?:=(.*))?$/.exec(a);
    if (!m) break;
    if (m[2] !== undefined) {
      out.global[m[1]] = m[2];
      i += 1;
    } else if (i + 1 < argv.length) {
      out.global[m[1]] = argv[i + 1];
      i += 2;
    } else {
      out.errors.push(`--${m[1]} needs a value`);
      return out;
    }
  }
  const name = argv[i];
  if (name === undefined) return { ...out, help: true, helpTopic: null };
  if (name === 'help') {
    // topic = the first bare argument after "help"; global flags may appear anywhere
    let topic = null;
    for (let j = i + 1; j < argv.length; j++) {
      const token = argv[j];
      const g = /^--(root|shared)(?:=(.*))?$/.exec(token);
      if (g) {
        out.global[g[1]] = g[2] !== undefined ? g[2] : argv[++j];
      } else if (!token.startsWith('-') && topic === null) {
        topic = token;
      }
    }
    return { ...out, help: true, helpTopic: topic };
  }
  const command = registry.get(name);
  if (!command) return { ...out, name, unknownCommand: name };
  out.name = name;

  const rest = argv.slice(i + 1);
  if (rest.includes('--help') || rest.includes('-h')) return { ...out, help: true, helpTopic: name };

  const options = { root: { type: 'string' }, shared: { type: 'string' } };
  const flagToParam = {};
  for (const [param, schema] of Object.entries(command.params)) {
    const flag = kebab(param);
    flagToParam[flag] = param;
    options[flag] = schema.type === 'boolean' ? { type: 'boolean' } : { type: 'string', multiple: schema.type === 'array' };
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options, allowPositionals: true, strict: true });
  } catch (err) {
    out.errors.push(String(err.message).split('\n')[0]);
    return out;
  }
  if (parsed.values.root !== undefined) out.global.root = parsed.values.root;
  if (parsed.values.shared !== undefined) out.global.shared = parsed.values.shared;

  const args = {};
  for (const [flag, value] of Object.entries(parsed.values)) {
    if (flag === 'root' || flag === 'shared') continue;
    const param = flagToParam[flag];
    args[param] = coerceCliValue(command.params[param], value);
  }
  const positionalParams = Object.entries(command.params)
    .filter(([, s]) => s.positional !== undefined)
    .sort((a, b) => a[1].positional - b[1].positional)
    .map(([param]) => param);
  parsed.positionals.forEach((value, index) => {
    const param = positionalParams[index];
    if (!param) {
      out.errors.push(`unexpected argument ${JSON.stringify(value)}`);
    } else if (args[param] !== undefined) {
      out.errors.push(`${param}: given both as an argument and as --${kebab(param)}`);
    } else {
      args[param] = coerceCliValue(command.params[param], value);
    }
  });
  out.args = args;
  return out;
}
