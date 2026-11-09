// Before/after: which shapes were added, removed or changed between two states of a map, and loading the older
// state of a working copy (a revision number, a history hash prefix, "previous", or "published").
//
// The structural comparison itself is the ops track's `diffSnapshots` (lib/doc/diff.js: by shape id, changed =
// the JSON differs or the shape moved inside its array = paint order, "fields" lists what differs). This module
// only adds what a PICTURE needs on top: the world bounds of every entry (so it can be marked and framed), the
// top-level map fields, and the exclusion of the baked obstacles (derived data that every compile rewrites).

import { iterShapes, shapesById } from '../doc/shapes.js';
import { stableStringify } from '../kernel/hash.js';
import { parseMapText } from '../doc/serialize.js';
import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import { readSnapshot } from '../doc/snapshots.js';
import * as fsx from '../kernel/fsStore.js';
import { snapshotModel, diffSnapshots } from '../doc/diff.js';
import { safeShapeBounds, unionBox } from './window.js';
import { KIND_ALIASES } from '../query/lookup.js';
import './codes.js';

/** @typedef {import('./window.js').BBox} BBox */

/**
 * @typedef {object} DiffEntry
 * @property {string} kind shape kind
 * @property {string} id
 * @property {string} name
 * @property {BBox|null} bbox where it is (added: new place; removed: old place; changed: both together)
 * @property {BBox|null} [before] changed only: the old bounds
 * @property {BBox|null} [after] changed only: the new bounds
 * @property {string[]} [fields] changed only: the top-level fields that differ ('order' = moved in the paint order)
 *
 * @typedef {object} ModelDiff
 * @property {DiffEntry[]} added in the order of the newer model
 * @property {DiffEntry[]} removed in the order of the older model
 * @property {DiffEntry[]} changed in the order of the newer model
 * @property {{ field: string, before: unknown, after: unknown }[]} mapFields changed top-level scalars (name, navMeshPadding, mapId)
 * @property {{ added: number, removed: number, changed: number }} counts
 * @property {boolean} identical nothing differs
 */

const shapeTable = (model) => shapesById(iterShapes(model));

/**
 * Entity-level difference between an older and a newer model (baked obstacles are not compared).
 * @param {import('../bridge/editorBridge.js').MapModel} before
 * @param {import('../bridge/editorBridge.js').MapModel} after
 * @returns {ModelDiff}
 */
export function diffModels(before, after) {
  const a = shapeTable(before);
  const b = shapeTable(after);
  const raw = diffSnapshots(snapshotModel(before), snapshotModel(after));
  const keep = (e) => e.kind !== 'bakedObstacle';
  const boundsIn = (table, id) => (table.has(id) ? safeShapeBounds(table.get(id)) : null);
  const added = raw.created.filter(keep).map((e) => ({ kind: e.kind, id: e.id, name: e.name, bbox: boundsIn(b, e.id) }));
  const removed = raw.deleted.filter(keep).map((e) => ({ kind: e.kind, id: e.id, name: e.name, bbox: boundsIn(a, e.id) }));
  const changed = raw.changed.filter(keep).map((e) => {
    const bb = boundsIn(a, e.id);
    const ab = boundsIn(b, e.id);
    return { kind: e.kind, id: e.id, name: e.name, bbox: unionBox(bb, ab), before: bb, after: ab, fields: e.fields ?? [] };
  });
  const mapFields = [];
  for (const field of ['name', 'navMeshPadding', 'mapId']) {
    if (stableStringify(before[field]) !== stableStringify(after[field])) mapFields.push({ field, before: before[field], after: after[field] });
  }
  const counts = { added: added.length, removed: removed.length, changed: changed.length };
  return { added, removed, changed, mapFields, counts, identical: added.length + removed.length + changed.length + mapFields.length === 0 };
}

/** The names `--diff-kinds` accepts (the same kind words as `query list --kind`, without "baked": a diff ignores the derived bake). */
export const DIFF_KIND_NAMES = Object.freeze(Object.keys(KIND_ALIASES).filter((k) => k !== 'baked'));

/**
 * `--diff-kinds polygon,zone`: a comma list of kind words (rect polygon grid obstacle zone point colorzone road all) -> the set of shape kinds.
 * @param {string|string[]} text
 * @returns {Set<string>}
 * @throws {AgentError} PRV-001 for an unknown word
 */
export function parseDiffKinds(text) {
  const words = (Array.isArray(text) ? text : [text]).flatMap((t) => String(t).split(',')).map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (words.length === 0) throw new AgentError('PRV-001', '--diff-kinds needs at least one kind', { where: { kind: 'param', name: 'diffKinds' }, hint: `kinds: ${DIFF_KIND_NAMES.join(', ')}` });
  const kinds = new Set();
  for (const w of words) {
    const list = DIFF_KIND_NAMES.includes(w) ? KIND_ALIASES[w] : null;
    if (!list) throw new AgentError('PRV-001', `unknown diff kind ${asciiSafe(JSON.stringify(w))}`, { where: { kind: 'param', name: 'diffKinds' }, hint: `kinds: ${DIFF_KIND_NAMES.join(', ')} (comma separated)` });
    for (const k of list) kinds.add(k);
  }
  return kinds;
}

/**
 * The diff restricted to some shape kinds (`--diff-kinds`): entries of the other kinds and the map-level fields are left out; the counts
 * are those of what is left, `filteredKinds` says which kinds were asked for.
 * @param {ModelDiff} diff
 * @param {Set<string>} kinds
 * @returns {ModelDiff & { filteredKinds: string[] }}
 */
export function filterDiff(diff, kinds) {
  const keep = (e) => kinds.has(e.kind);
  const added = diff.added.filter(keep), removed = diff.removed.filter(keep), changed = diff.changed.filter(keep);
  return {
    ...diff,
    added,
    removed,
    changed,
    mapFields: [],
    counts: { added: added.length, removed: removed.length, changed: changed.length },
    identical: added.length + removed.length + changed.length === 0,
    filteredKinds: [...kinds].sort(),
  };
}

/** The diff entries in the order they are numbered on the image: added, removed, changed. */
export function diffEntries(diff) {
  return [
    ...diff.added.map((e) => ({ ...e, change: 'added' })),
    ...diff.removed.map((e) => ({ ...e, change: 'removed' })),
    ...diff.changed.map((e) => ({ ...e, change: 'changed' })),
  ];
}

const STATE_KINDS = new Set(['init', 'commit', 'undo', 'redo']);

/**
 * @typedef {object} OlderState
 * @property {import('../bridge/editorBridge.js').MapModel} model
 * @property {string} ref what was asked for
 * @property {string} hash content hash of the state
 * @property {string} description human text ("rev 7: add camp", "history 3fa9c1...", ...)
 */

function failRef(ref, why, hint) {
  return new AgentError('PRV-004', `cannot resolve --diff ${asciiSafe(JSON.stringify(ref))}: ${why}`, { where: { kind: 'param', name: 'diff' }, hint });
}

function readSnapshotText(doc, hash) {
  return readSnapshot(doc.paths, hash);
}

/**
 * Loads an older state of a working copy.
 *   "<n>"          the state written at revision n (journal lookup, so undo/redo revisions work too)
 *   "previous"     the state before the current one on the undo timeline
 *   "current"      the working copy as it is now (useful with `preview --with <batch>`: what the dry run would change)
 *   "published"    the state that was last published (history snapshot, else the published file when it still matches)
 *   "<hex>"        a history snapshot by hash prefix (6+ hex characters, unique)
 * @param {import('../doc/MapDocument.js').MapDocument} doc
 * @param {string} ref
 * @param {{ sharedMapFile?: string }} [opts] the published `<id>.json`, used by "published" when its snapshot was trimmed
 * @returns {OlderState}
 * @throws {AgentError} PRV-004
 */
export function loadSnapshot(doc, ref, { sharedMapFile } = {}) {
  const text = String(ref ?? '').trim();
  const hint = 'use a revision number (see: history <map>), a hash prefix of 6+ hex characters, "previous", "current" or "published"';
  let hash = null;
  let description = '';
  let literal = null;
  if (text === '') throw failRef(ref, 'empty reference', hint);
  if (/^\d{1,5}$/.test(text)) {
    const rev = Number(text);
    const lines = doc.readJournal().filter((e) => e.rev === rev && STATE_KINDS.has(e.kind) && typeof e.hash === 'string' && e.hash !== '');
    const entry = lines[lines.length - 1];
    if (!entry) {
      const revs = [...new Set(doc.readJournal().filter((e) => STATE_KINDS.has(e.kind)).map((e) => e.rev))];
      throw failRef(ref, `no state was written at revision ${rev}`, `revisions in the journal: ${revs.slice(-12).join(', ') || 'none'}`);
    }
    hash = entry.hash;
    description = `rev ${rev}: ${entry.label}`;
  } else if (text === 'current') {
    // the live working copy (not a history file): what a dry run is compared with
    return { model: parseMapText(doc.serialize(), { source: 'working copy' }).model, ref: text, hash: doc.hash, description: `current working copy (rev ${doc.rev})` };
  } else if (text === 'previous') {
    const { cursor, timeline } = doc.meta;
    if (!(cursor > 0)) throw failRef(ref, 'there is no earlier state on the undo timeline', hint);
    hash = timeline[cursor - 1].hash;
    description = `previous state (rev ${timeline[cursor - 1].rev}: ${timeline[cursor - 1].label})`;
  } else if (text === 'published') {
    const sha = doc.meta.published?.sha256;
    if (!sha) throw failRef(ref, 'this working copy has not been published yet', hint);
    hash = sha;
    description = `last published state (rev ${doc.meta.published.rev ?? '?'})`;
    if (readSnapshotText(doc, hash) === null && sharedMapFile) {
      const shared = fsx.readTextIfExists(sharedMapFile);
      if (shared !== null) literal = shared;
    }
  } else if (/^[0-9a-f]{6,64}$/i.test(text)) {
    const prefix = text.toLowerCase();
    // a snapshot is `<hash>.json.gz` (or a plain `<hash>.json` of an older work dir): one state is one hash whatever the form
    const hashes = [...new Set(fsx.listDir(doc.paths.history).filter((n) => n.startsWith(prefix) && (n.endsWith('.json.gz') || n.endsWith('.json'))).map((n) => n.replace(/\.json(\.gz)?$/, '')))];
    if (hashes.length === 0) throw failRef(ref, 'no history snapshot starts with that hash', hint);
    if (hashes.length > 1) throw failRef(ref, `${hashes.length} snapshots start with that hash`, 'give more hex characters');
    hash = hashes[0];
    description = `history ${hash.slice(0, 12)}`;
  } else {
    throw failRef(ref, 'not a revision, a hash prefix, "previous" or "published"', hint);
  }
  let source;
  try {
    source = literal ?? readSnapshotText(doc, hash);
  } catch (err) {
    throw failRef(ref, `the snapshot is unreadable: ${err.message}`, hint);
  }
  if (source === null) {
    throw failRef(ref, `the snapshot ${hash.slice(0, 12)} is no longer in history/ (only the last 200 distinct states are kept)`, 'pick a more recent revision');
  }
  let parsed;
  try {
    parsed = parseMapText(source, { source: `history/${hash.slice(0, 12)}.json` });
  } catch (err) {
    throw failRef(ref, `the snapshot is unreadable: ${err.message}`, hint);
  }
  return { model: parsed.model, ref: text, hash, description };
}
