// Batch files: the way an agent hands the toolkit many operations at once.
//
//   { "version": 1, "map": "<id>", "label": "what this batch does", "ops": [ { "op": "...", ... }, ... ] }
//
// This module owns only the SKELETON: reading (readBatchJson, the one batch-file reader), BOM/JSON handling and
// validation of the envelope fields and of every op against the op's own param schema (same schema language as
// command params, errors path-qualified as `ops[3].points[2].x: expected integer, got "abc"`). The op vocabulary,
// the extra header fields (seed, territory) and the `apply` command belong to the ops track, which passes its op
// declarations as `opSchemas` and its header fields as `extraHeader`.

import { diag, asciiSafe } from '../kernel/diagnostics.js';
import { readTextIfExists, parseJsonText } from '../kernel/fsStore.js';
import { checkMapId } from '../doc/paths.js';
import { validateValue, formatError, childPath } from './schema.js';
import { batchHint } from './batchHints.js';

export const BATCH_VERSION = 1;

/**
 * @typedef {object} Batch
 * @property {1} version
 * @property {string} map target map id
 * @property {string} label
 * @property {Array<{ op: string, [k: string]: unknown }>} ops
 */

const SKELETON = {
  type: 'object',
  properties: {
    version: { type: 'integer', required: true, enum: [BATCH_VERSION], description: 'Batch format version, currently 1.' },
    map: { type: 'string', required: true, description: 'Target map id.' },
    label: { type: 'string', maxLength: 200, default: '', description: 'Short description (journal / undo message).' },
    comment: { type: 'string', description: 'Free text, ignored.' },
    ops: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: { op: { type: 'string', required: true, minLength: 1 } } }, description: 'Operations, applied in order.' },
  },
};

/**
 * Validates a parsed batch document.
 * @param {unknown} batch
 * @param {{ opSchemas?: Record<string, Record<string, import('./schema.js').Schema>>, expectedMap?: string, extraHeader?: Record<string, import('./schema.js').Schema> }} [opts]
 *   `opSchemas`: op name -> param declaration (without the `op` field). When given, an unknown op name is an error
 *   and every op is validated against its declaration.
 *   `expectedMap`: the map id the command targets; a different `map` in the file is an error.
 *   `extraHeader`: more optional top-level fields (name -> schema, e.g. the ops track's `seed` / `territory`);
 *   they are validated like the skeleton's own and come back on `batch`.
 * @returns {{ ok: boolean, batch: Batch|null, errors: import('./schema.js').SchemaError[] }}
 */
export function validateBatch(batch, { opSchemas, expectedMap, extraHeader } = {}) {
  const checked = validateValue(extraHeader ? { ...SKELETON, properties: { ...SKELETON.properties, ...extraHeader } } : SKELETON, batch);
  const errors = [...checked.errors];
  if (checked.ok) {
    const id = checkMapId(checked.value.map);
    if (!id.ok) errors.push({ path: 'map', message: `invalid map id ${JSON.stringify(checked.value.map)}: ${id.reason}` });
    else if (expectedMap !== undefined && checked.value.map !== expectedMap) {
      errors.push({ path: 'map', message: `the file is for map ${JSON.stringify(checked.value.map)} but the command targets ${JSON.stringify(expectedMap)}` });
    }
    if (opSchemas) {
      checked.value.ops.forEach((op, i) => {
        const at = childPath('ops', i);
        const declared = opSchemas[op.op];
        if (!declared) {
          const known = Object.keys(opSchemas);
          errors.push({ path: childPath(at, 'op'), message: `unknown op ${JSON.stringify(op.op)} (known: ${known.slice(0, 20).join(', ')}${known.length > 20 ? ', ...' : ''})` });
          return;
        }
        const res = validateValue({ type: 'object', properties: { op: { type: 'string', required: true }, ...declared } }, op, at);
        errors.push(...res.errors);
      });
    }
  }
  return { ok: errors.length === 0, batch: errors.length === 0 ? checked.value : null, errors };
}

/**
 * SchemaError[] -> CLI-005 Diagnostics (where: batch + the op index when the error is inside ops[i]).
 * @param {import('./schema.js').SchemaError[]} errors
 * @param {{ ops?: any[], opSchemas?: Record<string, Record<string, import('./schema.js').Schema>> }} [hints] the raw `ops` array and the op
 *   declarations: with them the hint of an error inside ops[i] is specific to that op and field (batchHints.js)
 */
export function batchDiagnostics(errors, hints = {}) {
  return errors.map((e) => {
    const m = /^ops\[(\d+)\]/.exec(e.path);
    return diag('CLI-005', formatError(e), { where: m ? { kind: 'batch', index: Number(m[1]) } : { kind: 'batch' }, hint: batchHint(e, hints) });
  });
}

/**
 * Reads and parses a batch file (BOM tolerant). The one batch-file reader: the `apply` command validates the result
 * with its own op vocabulary (lib/ops/batch.js readBatchFile).
 * @param {string} file path
 * @returns {{ ok: true, json: any, diagnostics: [] } | { ok: false, json: null, diagnostics: import('../kernel/diagnostics.js').Diagnostic[] }}
 *   diagnostics: CLI-003 (unreadable) or CLI-004 (invalid JSON)
 */
export function readBatchJson(file) {
  const fail = (code, message) => ({ ok: false, json: null, diagnostics: [diag(code, message, { where: { kind: 'file', name: file } })] });
  let text;
  try {
    text = readTextIfExists(file);
  } catch (err) {
    return fail('CLI-003', `cannot read batch file ${asciiSafe(file)}: ${asciiSafe(err.message)}`);
  }
  if (text === null) return fail('CLI-003', `cannot read batch file ${asciiSafe(file)}: file not found`);
  try {
    return { ok: true, json: parseJsonText(text), diagnostics: [] };
  } catch (err) {
    return fail('CLI-004', `batch file ${asciiSafe(file)} is not valid JSON: ${asciiSafe(err.message)}`);
  }
}
