// Help output, generated from the registry (so it can never go stale) and returned as an ordinary envelope result.

import { codeCatalogue } from '../kernel/diagnostics.js';
import { describeParams } from './schema.js';
import { kebab } from './args.js';

/** One-line usage string of a command, e.g. `init <map> --territory <spec> [--name <string>]`. */
export function usageOf(command) {
  const parts = [command.name];
  const entries = Object.entries(command.params);
  for (const [name, s] of entries.filter(([, p]) => p.positional !== undefined).sort((a, b) => a[1].positional - b[1].positional)) {
    parts.push(s.required ? `<${name}>` : `[${name}]`);
  }
  for (const [name, s] of entries.filter(([, p]) => p.positional === undefined)) {
    const flag = s.type === 'boolean' ? `--${kebab(name)}` : `--${kebab(name)} <${s.type}>`;
    parts.push(s.required ? flag : `[${flag}]`);
  }
  return parts.join(' ');
}

const GLOBAL_FLAGS = [
  { flag: '--root <dir>', description: 'Work root holding work/<map>/ (env MAP_AGENT_ROOT, default tools/map-agent/work).' },
  { flag: '--shared <dir>', description: 'Shared maps directory publish writes to (env MAP_AGENT_SHARED, default <repo>/shared/maps).' },
];

/** The characters an area listing of `help codes:<AREA>` may take (the envelope holds 20000 in all, the rest is the area counts and the wrapper). */
const CODES_AREA_BUDGET = 16500;

/**
 * `help codes` summarises the diagnostic-code areas (the whole catalogue is ~200 entries and would not fit in one
 * envelope); `help codes:VAL` lists one area in full (area = the code prefix: DOC TERR CMP PUB BAK CLI VAL QRY PRV OPS).
 * @param {string} [area]
 */
function codesHelp(area) {
  const all = codeCatalogue();
  const counts = {};
  for (const c of all) counts[c.code.split('-')[0]] = (counts[c.code.split('-')[0]] ?? 0) + 1;
  if (!area) return { total: all.length, areas: counts, note: 'help codes:<AREA> lists one area in full, e.g. help codes:VAL' };
  const prefix = area.toUpperCase();
  const inArea = all.filter((c) => c.code.startsWith(`${prefix}-`));
  // a big area (VAL) must still fit in one envelope (MAX_INLINE_CHARS): cut the summaries, longest cut last, until it does; the full text of a check is in its README
  for (const cut of [Infinity, 160, 120, 90, 60]) {
    const codes = cut === Infinity ? inArea : inArea.map((c) => (c.summary.length > cut ? { ...c, summary: `${c.summary.slice(0, cut - 3)}...` } : c));
    if (JSON.stringify(codes, null, 2).length <= CODES_AREA_BUDGET || cut === 60) return { area: prefix, areas: counts, ...(cut === Infinity ? {} : { note: `summaries cut to ${cut} characters to fit one envelope; the validation README (lib/validation/README.md) has the full text` }), codes };
  }
  return { area: prefix, areas: counts, codes: inArea };
}

/**
 * @param {import('../commands/_registry.js').Registry} registry
 * @param {string|null} topic a command name, 'codes' / 'codes:<AREA>', or null for the overview
 * @returns {{ result: unknown, found: boolean }}
 */
export function buildHelp(registry, topic) {
  const codesTopic = /^codes(?::([A-Za-z]+))?$/.exec(topic ?? '');
  if (codesTopic) return { found: true, result: codesHelp(codesTopic[1]) };
  if (topic) {
    const command = registry.get(topic);
    if (!command) return { found: false, result: null };
    return {
      found: true,
      result: {
        name: command.name,
        summary: command.summary,
        usage: `map-agent ${usageOf(command)}`,
        mutates: typeof command.mutates === 'function' ? 'depends on the arguments' : command.mutates,
        params: describeParams(command.params),
        globalFlags: GLOBAL_FLAGS,
      },
    };
  }
  return {
    found: true,
    result: {
      usage: 'map-agent [--root <dir>] [--shared <dir>] <command> [arguments] [--flags]',
      note: 'Every command prints one JSON envelope { ok, command, map, rev, result, diagnostics, artifacts } on stdout. Exit code 0 = ok, 1 = failed. "help <command>" shows a command; "help codes" lists diagnostic codes.',
      globalFlags: GLOBAL_FLAGS,
      commands: registry.list().map((c) => ({ name: c.name, summary: c.summary, usage: usageOf(c) })),
    },
  };
}
