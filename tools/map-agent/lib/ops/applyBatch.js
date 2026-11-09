// applyBatch: the library entry point behind the `apply` command (and behind `preview --with <batch>`).
//
// It takes a document, a PREPARED batch (prepareBatch / readBatchFile / prepareSingleOp), runs the batch on a COPY of the
// document's model and either commits the result as ONE undo step or, with `dryRun`, writes nothing. The document is never
// touched by a batch that fails (all ops or none, byte-identical doc).
//
// `doc` is a MapDocument, or anything shaped like one for a dry run on a clone: `serialize()`, `rev`, `hash` (a real commit
// also needs `model`, `extras`, `commit(label)`, `text` and `journalEvent`).

import { parseMapText } from '../doc/serialize.js';
import { runBatch } from './engine.js';

/**
 * @typedef {object} ApplyResult
 * @property {boolean} ok false when the batch failed: `diagnostics` holds the error (and what was found before it)
 * @property {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics warnings / info of the ops, or the failure
 * @property {boolean} [dryRun]
 * @property {import('./engine.js').BatchOutcome} [outcome] the engine outcome: `outcome.model` is the canonical resulting model
 * @property {string} [label] history label used
 * @property {string} [baseHash] hash of the document before
 * @property {boolean} [changed] the document changed (dry run: it would)
 * @property {number} [rev] revision after (dry run: the current one)
 * @property {string} [hash] hash after (dry run: the current one)
 */

/**
 * @param {object} args
 * @param {Pick<import('../doc/MapDocument.js').MapDocument, 'serialize' | 'rev' | 'hash'> & Partial<import('../doc/MapDocument.js').MapDocument>} args.doc
 * @param {import('./batch.js').PreparedBatch} args.batch
 * @param {import('../territory/Territory.js').Territory|null} [args.territory]
 * @param {Error|null} [args.territoryError]
 * @param {boolean} [args.dryRun] compute everything, write nothing
 * @param {string} [args.label] history label (default: the batch label, else "apply N ops")
 * @param {(msg: string) => void} [args.log] stderr logger for internal errors
 * @param {import('../decor/registry.js').DecorRegistry|string|null} [args.decorRegistry] the decor registry, or the file to read it from (see runBatch)
 * @returns {ApplyResult}
 */
export function applyBatch({ doc, batch, territory = null, territoryError = null, dryRun = false, label, log, decorRegistry = null }) {
  const work = parseMapText(doc.serialize(), { source: 'working copy' });
  const historyLabel = label ?? (batch.label !== '' ? batch.label : `apply ${batch.ops.length} op${batch.ops.length === 1 ? '' : 's'}`);
  const outcome = runBatch({ model: work.model, extras: work.extras, territory, territoryError, batch, rev: doc.rev + 1, fallbackLabel: historyLabel, log, decorRegistry });
  if (!outcome.ok) return { ok: false, diagnostics: outcome.diagnostics };
  const baseHash = doc.hash;
  const counts = outcome.diff.counts;
  if (dryRun) {
    return { ok: true, dryRun: true, outcome, diagnostics: outcome.diagnostics, label: historyLabel, baseHash, changed: counts.created + counts.changed + counts.deleted + (counts.map ?? 0) > 0, rev: doc.rev, hash: baseHash };
  }

  // The ONE commit of this apply (one undo step). If it fails, put the in-memory model back.
  Object.assign(doc.model, outcome.model);
  doc.extras = outcome.extras;
  let commit;
  try {
    commit = doc.commit(historyLabel);
  } catch (err) {
    const prior = parseMapText(doc.text, { source: 'working copy' });
    Object.assign(doc.model, prior.model);
    doc.extras = prior.extras;
    throw err;
  }
  if (commit.changed) for (const note of outcome.notes) doc.journalEvent('note', note.text, { op: note.index, batch: historyLabel });
  return { ok: true, dryRun: false, outcome, diagnostics: outcome.diagnostics, label: historyLabel, baseHash, changed: commit.changed, rev: commit.rev, hash: commit.hash };
}
