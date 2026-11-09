// Reading and preparing batches for `apply`.
//
//   { "version": 1, "map": "<id>", "label": "...", "seed"?: n, "territory"?: "warn|error|clip|ignore" | { "<kind>": "<policy>" },
//     "prune"?: true, "ops": [ { "op": "...", "as"?: "...", "seed"?: n, ...flat params } ] }
//
// The skeleton loader (cli/batch.js) reads the file (readBatchJson) and validates the envelope and every op against
// `opSchemas` with path-qualified messages (`ops[3].points[2].x: expected integer, got "abc"`); the header fields of
// this track (`seed`, `territory`) are declared to it through its `extraHeader` option. On top of the schema this
// module adds the static checks of the op library (points, paths, ShapeSpecs, selectors, cross-field rules, duplicate
// `as`) so a malformed batch is rejected BEFORE any op runs, naming the exact field.

import { validateValue } from '../cli/schema.js';
import { validateBatch, batchDiagnostics, readBatchJson } from '../cli/batch.js';
import { diag, asciiSafe } from '../kernel/diagnostics.js';
import { opSchemas, opObjectSchema, getOp, checkOpParams } from './library.js';
import { OPS_CODES } from './codes.js';
import { MAX_BATCH_OPS } from './util.js';
import { POLICY_VALUES, POLICY_KINDS, checkPolicyHeader } from './territoryPolicy.js';

export const TERRITORY_POLICIES = POLICY_VALUES;

/** What cli/batchHints.js needs to make a CLI-005 hint specific to the op and field: the raw ops and the op declarations. */
const opHintContext = (json) => ({ ops: json && typeof json === 'object' && Array.isArray(json.ops) ? json.ops : [], opSchemas: opSchemas() });

/** The batch header fields of this track (declared to cli/batch.js validateBatch as `extraHeader`; the `apply --catalog` result lists them). */
export const HEADER = {
  seed: { type: 'integer', description: 'Master seed of the batch (default 1): ids and random shapes derive from it.' },
  territory: {
    type: 'any',
    description: `What to do with shapes outside the territory, per shape kind. Omitted: ground paint (colorZone, road) may overhang the edge silently, everything else warns. A string (${POLICY_VALUES.join(' | ')}) sets one policy for every kind; an object { "<kind>": "<policy>", "default": "<policy>" } sets it per kind (kinds: ${POLICY_KINDS.join(', ')}).`,
  },
  prune: { type: 'boolean', description: 'true: delete the features that an earlier apply of a batch with this same label made and this batch no longer produces (needs a non-empty label). The prune runs BEFORE the ops, so no op sees them and re-applying the batch changes nothing. Default: only warn (OPS-118).' },
};

/**
 * @typedef {object} PreparedOp
 * @property {number} index position in the batch
 * @property {string} op op name
 * @property {string} [as] alias / feature tag
 * @property {number} [seed] per-op seed
 * @property {Record<string, any>} params the op's params with schema defaults applied (no op/as/seed)
 *
 * @typedef {object} PreparedBatch
 * @property {1} version
 * @property {string} map
 * @property {string} label
 * @property {number} seed
 * @property {string|Record<string, string>} territory the header value as given, or 'default' (the per-kind defaults of territoryPolicy.js)
 * @property {boolean} prune
 * @property {boolean} explicitLabel the label is the batch file's own (not made up): only then are orphaned features judged (prune.js)
 * @property {PreparedOp[]} ops
 */

/**
 * Validates and normalises a parsed batch.
 * @param {unknown} json
 * @param {{ expectedMap?: string }} [opts]
 * @returns {{ ok: boolean, batch: PreparedBatch|null, errors: { path: string, message: string }[], diagnostics: import('../kernel/diagnostics.js').Diagnostic[] }}
 *   `errors` are schema-level (report them as CLI-005 via batchDiagnostics); `diagnostics` are OPS- findings
 */
export function prepareBatch(json, { expectedMap } = {}) {
  const checked = validateBatch(json, { opSchemas: opSchemas(), expectedMap, extraHeader: HEADER });
  // schema-level errors first; then the static checks of every op whose schema is fine, so one pass reports as
  // many problems as possible (an op with a schema error is skipped here: validateBatch already reported it)
  const errors = [...checked.errors];
  const diagnostics = [];
  const seen = new Map();
  /** @type {PreparedOp[]} */
  const ops = [];
  const rawOps = json && typeof json === 'object' && Array.isArray(json.ops) ? json.ops : [];
  rawOps.forEach((raw, index) => {
    const def = raw && typeof raw === 'object' && typeof raw.op === 'string' ? getOp(raw.op) : undefined;
    if (!def) return;
    const path = `ops[${index}]`;
    const res = validateValue(opObjectSchema(raw.op), raw, path);
    if (!res.ok) return;
    const { op, as, seed, ...params } = res.value;
    errors.push(...checkOpParams(def, params, path));
    if (def.kind === 'select' && as === undefined) errors.push({ path: `${path}.as`, message: 'required: select only names a set of shapes, so it needs "as"' });
    if (def.kind === 'create' && params.parent !== undefined && as === undefined) errors.push({ path: `${path}.parent`, message: 'needs an "as": the feature this op makes is hung under its parent by its tag' });
    if (as !== undefined) {
      if (seen.has(as)) {
        diagnostics.push(diag(OPS_CODES.E_DUP_ALIAS, `ops[${index}] ${op}: "as": "${asciiSafe(as)}" is already used by ops[${seen.get(as)}]`, { where: { kind: 'op', index, name: op }, hint: 'every "as" must be unique within a batch (it is the alias AND the persistent tag of the objects)' }));
      } else seen.set(as, index);
    }
    ops.push({ index, op, as, seed, params });
  });
  if (rawOps.length > MAX_BATCH_OPS) diagnostics.push(diag(OPS_CODES.E_BATCH_TOO_BIG, `the batch has ${rawOps.length} ops (limit ${MAX_BATCH_OPS})`, { where: { kind: 'batch' }, hint: 'split it into several batches' }));
  if (json && typeof json === 'object' && !Array.isArray(json)) errors.push(...checkPolicyHeader(json.territory));
  if (json && typeof json === 'object' && json.prune === true && !(typeof json.label === 'string' && json.label.trim() !== '')) {
    errors.push({ path: 'prune', message: '"prune" needs a non-empty "label": it prunes the features of the earlier applies of the batch with that label' });
  }
  if (errors.length > 0 || !checked.ok || diagnostics.some((d) => d.level === 'error')) return { ok: false, batch: null, errors, diagnostics };
  const { version, map, label, seed, territory, prune } = checked.batch;
  return { ok: true, batch: { version, map, label: label ?? '', seed: seed ?? 1, territory: territory ?? 'default', prune: prune === true, explicitLabel: typeof label === 'string' && label.trim() !== '', ops }, errors: [], diagnostics };
}

/**
 * Reads, parses and prepares a batch file.
 * @param {string} file
 * @param {{ expectedMap?: string }} [opts]
 * @returns {{ ok: boolean, batch: PreparedBatch|null, diagnostics: import('../kernel/diagnostics.js').Diagnostic[] }}
 *   diagnostics: CLI-003 (unreadable), CLI-004 (invalid JSON), CLI-005 (schema errors, one each) or OPS- findings
 */
export function readBatchFile(file, opts = {}) {
  const read = readBatchJson(file);
  if (!read.ok) return { ok: false, batch: null, diagnostics: read.diagnostics };
  const prepared = prepareBatch(read.json, opts);
  return { ok: prepared.ok, batch: prepared.batch, diagnostics: [...batchDiagnostics(prepared.errors, opHintContext(read.json)), ...prepared.diagnostics] };
}

/**
 * Builds a one-op batch from the `--op '<json>'` argument.
 * @param {string} text the op as JSON
 * @param {string} map target map id
 * @returns {{ ok: boolean, batch: PreparedBatch|null, diagnostics: import('../kernel/diagnostics.js').Diagnostic[] }}
 */
export function prepareSingleOp(text, map) {
  let op;
  try {
    op = JSON.parse(text);
  } catch (err) {
    return { ok: false, batch: null, diagnostics: [diag('CLI-002', `--op is not valid JSON: ${asciiSafe(err.message)}`, { where: { kind: 'param', name: 'op' }, hint: 'example: --op \'{"op":"spawn.set","at":[0,0]}\' (quote it for your shell, or use a batch file)' })] };
  }
  const label = op && typeof op === 'object' && typeof op.op === 'string' ? `apply ${op.op}` : 'apply op';
  const json = { version: 1, map, label, ops: [op] };
  const prepared = prepareBatch(json, { expectedMap: map });
  if (prepared.batch) prepared.batch.explicitLabel = false; // the label of a single op is made up ("apply rect.add")
  return { ok: prepared.ok, batch: prepared.batch, diagnostics: [...batchDiagnostics(prepared.errors, opHintContext(json)), ...prepared.diagnostics] };
}
