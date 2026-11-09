import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { diag, countByLevel } from '../kernel/diagnostics.js';
import { MAP_PARAM } from '../cli/params.js';
import { firstFindings, findingCounts, SUMMARY_MAX_CHARS } from '../cli/summary.js';
import { BATCH_VERSION, batchDiagnostics } from '../cli/batch.js';
import { modelBakeStale } from '../compile/stale.js';
import { readBatchFile, prepareBatch, prepareSingleOp, HEADER } from '../ops/batch.js';
import { applyBatch } from '../ops/applyBatch.js';
import { listOps, opSchemas } from '../ops/library.js';
import { OPS_CODES } from '../ops/codes.js';
import { decorFileForContext } from '../decor/registry.js';
import { shapeTypeNames } from '../ops/shapeSpec.js';
import { ROLE_WORDS } from '../ops/roles.js';
import { CHECKS } from '../validation/codes.js';

/**
 * Validation findings the ops guards already report for the shapes the batch touched (OPS-101 / OPS-102 / OPS-016 carry
 * the same coverage facts, with x/y): the tail drops them so one stray shape is reported once. Shapes the batch did not
 * touch stay visible through `validate`.
 */
const REPORTED_BY_GUARDS = new Set(['terr.point_outside', 'terr.obstacle_outside', 'terr.zone_outside'].map((id) => CHECKS[id].code));

/** What the agent should do when the obstacles changed since the last compile. */
const COMPILE_HINT = 'run compile before validate --strict / publish';

/**
 * The automatic validation after a successful apply (feature-detected: skipped silently when there is no `validate`
 * command). Read-only and never blocks: its findings are appended to the envelope with a "validate <level>:" prefix
 * and error findings are downgraded to warnings, because the apply itself succeeded.
 */
async function runValidationHook(ctx) {
  if (!ctx.has('validate')) return { validation: null, diagnostics: [] };
  const envelope = await ctx.invoke('validate', { map: ctx.map, level: 'cheap' });
  const found = (envelope.diagnostics ?? []).filter((d) => !REPORTED_BY_GUARDS.has(d.code));
  const counts = countByLevel(found);
  const diagnostics = found.map((d) => ({ ...d, level: d.level === 'error' ? 'warn' : d.level, message: `validate ${d.level}: ${d.message}` }));
  if (counts.error + counts.warn > 0) {
    diagnostics.unshift(diag(OPS_CODES.W_VALIDATION, `the automatic validation after apply found ${counts.error} error(s) and ${counts.warn} warning(s); apply itself succeeded (see the "validate" lines)`, { where: { kind: 'map' }, hint: 'fix them with further ops, or run: validate <map> for the full report' }));
  }
  return { validation: { ran: true, ok: envelope.ok, level: 'cheap', counts }, diagnostics };
}

/** At most this many op lines in the summary (the rest are counted in `opsMore`; the full records are `result.ops`). */
const OP_LINES_MAX = 60;
const OP_LINE_CHARS = 72;
/** Room left in the summary for other things than the op lines. */
const SUMMARY_SLACK = 80;

/**
 * One compact line per op: "<index> <op> <as> +created ~changed -deleted <first warning code>" (zero counts left out, "=" when nothing changed; counts are over all shape kinds).
 * @param {import('../ops/engine.js').OpRecord} r
 */
export function opLine(r) {
  const sum = (o) => Object.values(o ?? {}).reduce((n, v) => n + v, 0);
  const c = sum(r.created);
  const m = sum(r.changed);
  const d = sum(r.deleted);
  const counts = [c > 0 ? `+${c}` : '', m > 0 ? `~${m}` : '', d > 0 ? `-${d}` : ''].filter(Boolean).join(' ') || '=';
  const line = `${r.index} ${r.op}${r.as ? ` ${r.as}` : ''} ${counts}${r.warning ? ` ${r.warning}` : ''}`;
  return line.length > OP_LINE_CHARS ? `${line.slice(0, OP_LINE_CHARS - 3)}...` : line;
}

/** The op lines that fit the summary budget next to `rest` (the summary without them): { opLines, opsMore }. */
function fitOpLines(ops, rest) {
  let room = SUMMARY_MAX_CHARS - JSON.stringify(rest).length - SUMMARY_SLACK - 40;
  const lines = [];
  for (const r of ops.slice(0, OP_LINES_MAX)) {
    const line = opLine(r);
    room -= line.length + 3; // quotes and comma
    if (room < 0) break;
    lines.push(line);
  }
  return { opLines: lines, ...(lines.length < ops.length ? { opsMore: ops.length - lines.length } : {}) };
}

/** The compact inline summary of an apply: verdict, counts, whether compile is stale, one line per op, the first findings with coordinates. */
function summaryOf(result, diagnostics) {
  const counts = result.diff.counts;
  const rest = {
    ok: true,
    applied: result.applied,
    dryRun: result.dryRun,
    changed: result.changed,
    rev: result.rev,
    label: result.label,
    ops: result.stats.ops,
    counts: { created: counts.created, changed: counts.changed, deleted: counts.deleted },
    ...(result.orphans.length > 0 ? { orphans: result.orphans.length, pruned: result.pruned } : {}),
    compileStale: result.compileStale,
    findings: findingCounts(diagnostics),
    first: firstFindings(diagnostics, 5),
  };
  return { ...rest, ...fitOpLines(result.ops, rest) };
}

/**
 * The batch given inline as an object (`batchJson`, the MCP front end: the command line cannot carry an object): the same
 * validator and the same CLI-005 diagnostics as a batch file, so an error names `ops[i].field` either way. Only the two
 * header fields that the call already knows may be left out: `version` (1) and `map` (the map the command targets).
 * @param {Record<string, unknown>} json
 * @param {string} map
 */
function prepareInlineBatch(json, map) {
  const given = { version: BATCH_VERSION, map, ...json };
  const prepared = prepareBatch(given, { expectedMap: map });
  const hints = { ops: Array.isArray(given.ops) ? given.ops : [], opSchemas: opSchemas() };
  return { ok: prepared.ok, batch: prepared.batch, diagnostics: [...batchDiagnostics(prepared.errors, hints), ...prepared.diagnostics] };
}

/** @type {import('./_registry.js').Command} */
export default {
  name: 'apply',
  summary: 'Apply a batch of placement ops (rect.add, zone.add, road.add, shape.array, shape.move ...) to a map: all ops or none, one undo step.',
  params: {
    map: MAP_PARAM,
    batch: { type: 'string', positional: 1, description: 'Path to a batch file: {"version":1,"map":"<id>","label":"...","seed":1,"territory":"warn","prune":false,"ops":[{"op":"zone.add","as":"camp","name":"Camp A",...}]}. Re-applying a batch replaces what its "as" names tagged; with "prune": true it also deletes features of earlier applies of the same label that it no longer produces.' },
    op: { type: 'string', description: 'One op as a JSON string instead of a batch file, e.g. --op \'{"op":"spawn.set","at":[0,0]}\'.' },
    batchJson: { type: 'object', description: 'The whole batch inline, as an object, instead of a batch file: {"version":1,"map":"<id>","label":"...","seed":1,"territory":"warn","prune":false,"ops":[{"op":"zone.add","as":"camp","name":"Camp A",...}]}. "version" and "map" may be left out (1 and this map). Validated exactly like a file, errors name ops[i].field. MCP only: the command line cannot carry an object, use a batch file there.' },
    dryRun: { type: 'boolean', description: 'Compute everything and report the diff, but write nothing.' },
    label: { type: 'string', maxLength: 200, description: 'History / undo label (default: the batch label).' },
    catalog: { type: 'boolean', description: 'List every op with its summary, required params and roles instead of applying anything (use --describe <op> for params and a full example).' },
    describe: { type: 'string', description: 'Show one op in full (description, params, example) instead of applying anything, e.g. --describe zone.add. The JSON schema (the same information in machine form, about as big again) only comes with --schema.' },
    schema: { type: 'boolean', description: 'With --describe: also include the op\'s JSON schema (big ops such as settlement.add would not fit one result with it).' },
  },
  mutates: (args) => !args.catalog && args.describe === undefined,
  async run(ctx, args) {
    if (args.catalog) {
      return {
        result: {
          note: 'apply --describe <op> shows one op in full, with its params and a complete example (the catalogue stays compact: with ~60 ops an example each would not fit one result). Every op accepts "as" (alias + persistent tag) and "seed"; every creating op also "order" (painter order at creation) and "parent" (hang the feature under an existing one).',
          header: Object.entries(HEADER).map(([name, s]) => ({ name, type: s.type === 'any' ? 'string | object' : s.type, description: s.description })),
          shapeTypes: shapeTypeNames(),
          roleWords: [...ROLE_WORDS],
          ops: listOps().map((o) => ({ name: o.name, kind: o.kind, summary: o.summary, required: o.params.filter((p) => p.required).map((p) => p.name), ...(o.roles ? { roles: o.roles } : {}) })),
        },
      };
    }
    if (args.describe !== undefined) {
      const [found] = listOps({ name: args.describe });
      if (!found) throw new AgentError('CLI-002', `unknown op ${JSON.stringify(args.describe)}`, { where: { kind: 'param', name: 'describe' }, hint: `ops: ${listOps().map((o) => o.name).join(', ')}` });
      const { jsonSchema, ...readable } = found;
      return { result: args.schema ? found : { ...readable, jsonSchemaNote: 'add --schema to include the JSON schema' } };
    }
    if ([args.batch, args.op, args.batchJson].filter((v) => v !== undefined).length !== 1) {
      throw new AgentError('CLI-002', 'give exactly one of a batch file (apply <map> <file>), --op \'<json>\' and batchJson (the batch inline, MCP only)', { where: { kind: 'param', name: 'batch' }, hint: 'apply <map> work/batch.json   or   apply <map> --op \'{"op":"spawn.set","at":[0,0]}\'   or, over MCP, batchJson: { "ops": [...] }' });
    }

    const doc = ctx.doc; // DOC-001 for an unknown map, before anything else
    let loaded;
    if (args.batch !== undefined) loaded = readBatchFile(path.resolve(ctx.cwd, args.batch), { expectedMap: ctx.map });
    else if (args.op !== undefined) loaded = prepareSingleOp(args.op, ctx.map);
    else loaded = prepareInlineBatch(args.batchJson, ctx.map);
    if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics };

    const { territory, error: territoryError } = ctx.tryTerritory();
    const applied = applyBatch({ doc, batch: loaded.batch, territory, territoryError, dryRun: args.dryRun === true, label: args.label, log: ctx.log, decorRegistry: decorFileForContext(ctx) });
    if (!applied.ok) return { ok: false, diagnostics: applied.diagnostics };

    const { outcome } = applied;
    const compileStale = modelBakeStale(applied.dryRun ? outcome.model : doc.model, territory ? territory.polygons : null, decorFileForContext(ctx));
    const common = {
      label: applied.label,
      baseHash: applied.baseHash,
      diff: outcome.diff,
      ops: outcome.ops,
      aliases: outcome.aliases,
      notes: outcome.notes,
      stats: outcome.stats,
      orphans: outcome.orphans,
      pruned: outcome.pruned,
      compileStale,
      ...(compileStale ? { compileHint: COMPILE_HINT } : {}),
    };

    if (applied.dryRun) {
      const result = { applied: false, dryRun: true, changed: applied.changed, rev: applied.rev, hash: applied.hash, ...common };
      const diagnostics = [...applied.diagnostics, diag(OPS_CODES.I_DRY_RUN, 'dry run: nothing was written', { where: { kind: 'map' } })];
      return { result, summary: summaryOf(result, diagnostics), diagnostics };
    }

    const hook = await runValidationHook(ctx);
    const result = { applied: true, dryRun: false, changed: applied.changed, rev: applied.rev, hash: applied.hash, ...common, validation: hook.validation };
    const diagnostics = [...applied.diagnostics, ...hook.diagnostics];
    return { ok: true, result, summary: summaryOf(result, diagnostics), diagnostics };
  },
};
