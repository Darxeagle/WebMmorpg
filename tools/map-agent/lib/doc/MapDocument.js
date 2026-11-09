// MapDocument: the working copy of one map (`work/<id>/`), with atomic saves, a journal, content-addressed
// history and linear undo/redo. This is the ONLY module that serialises map.json / meta.json / journal.jsonl /
// history snapshots; everything goes through kernel/fsStore.js (atomic writes + lock).
//
// Typical use by a command (the runner already holds the work-dir lock for mutating commands):
//
//   const doc = ctx.doc;                       // lazily loaded MapDocument
//   doc.model.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');   // mutate the live MapModel
//   const res = doc.commit('add spawn');       // canonicalise, write map.json + snapshot + journal + meta
//
// Library users outside the runner must wrap read-modify-commit in `doc.locked(() => ...)` to be safe against
// another process; commit()/undo()/redo() lock by themselves for their own writes.
//
// Revisions: `rev` is a monotonically increasing integer bumped by every write of map.json (commit that changed
// something, undo, redo). `hash` is the sha256 of the serialised map text, i.e. content identity: undoing back to an
// old state gives a NEW rev but the OLD hash. Journal lines carry both.

import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { sha256Hex } from '../kernel/hash.js';
import * as fsx from '../kernel/fsStore.js';
import { workPathsFromDir } from './paths.js';
import { writeSnapshot, readSnapshot, removeSnapshotsExcept, upgradeLegacySnapshots } from './snapshots.js';
import { parseMapText, canonicalize, serializeMap } from './serialize.js';

/** Maximum number of DISTINCT map states kept for undo (older snapshots are deleted). */
export const HISTORY_LIMIT = 200;
export const META_VERSION = 1;

const RESERVED_META_KEYS = new Set(['version', 'mapId', 'createdAt', 'rev', 'seq', 'timeline', 'cursor']);

/**
 * @typedef {object} TimelineEntry
 * @property {string} hash sha256 of the map text (also the snapshot file name in history/)
 * @property {string} label what produced this state
 * @property {number} rev revision at which this state was written
 *
 * @typedef {object} Meta
 * @property {number} version
 * @property {string} mapId
 * @property {string} createdAt ISO timestamp
 * @property {number} rev current revision
 * @property {number} seq number of journal lines written so far
 * @property {TimelineEntry[]} timeline linear undo timeline, oldest first
 * @property {number} cursor index of the current state in `timeline`
 * @property {{ sha256: string, rev: number, at: string, [k: string]: unknown }} [published] set by publish
 * @property {{ hash: string, fingerprint: string, rev: number, at: string, [k: string]: unknown }} [compiled] set by compile
 *
 * @typedef {object} JournalEntry
 * @property {number} seq
 * @property {number} rev
 * @property {string} ts
 * @property {string} kind 'init' | 'commit' | 'undo' | 'redo' | 'territory' | 'compile' | 'publish' | (other event kinds)
 * @property {string} label
 * @property {string} hash map hash after the event
 * @property {string} [parent] map hash before the event (state-changing kinds)
 *
 * @typedef {object} CommitResult
 * @property {boolean} changed false when the canonical text equals the current state (nothing was written)
 * @property {number} rev
 * @property {string} hash
 * @property {boolean} canonicalized true when normalisation altered the in-memory model (floats rounded ...)
 */

export class MapDocument {
  /**
   * Use MapDocument.create() / MapDocument.load().
   * @param {import('./paths.js').WorkPaths} paths
   * @param {import('../bridge/editorBridge.js').MapModel} model
   * @param {Record<string, unknown>} extras
   * @param {Meta} meta
   * @param {string} text
   * @param {{ now: () => Date, historyLimit: number }} opts
   */
  constructor(paths, model, extras, meta, text, opts) {
    this.paths = paths;
    this.dir = paths.dir;
    /** The live model. Mutate it, then commit(). commit()/undo()/redo() may rewrite its fields in place. */
    this.model = model;
    /** Top-level keys MapModel cannot carry (see serialize.js); preserved verbatim. */
    this.extras = extras;
    /** @type {Meta} */
    this.meta = meta;
    /** Serialised text of the last loaded/committed state. */
    this.text = text;
    /** True when map.json on disk did not match the last journaled state when it was loaded. */
    this.externalEdit = false;
    this._now = opts.now;
    this._historyLimit = opts.historyLimit;
  }

  // ---- construction ---------------------------------------------------------------------------------

  /** @param {string} dir work dir (`<root>/<id>`) */
  static exists(dir) {
    return fsx.fileExists(workPathsFromDir(dir).map);
  }

  /**
   * Creates a new working copy: directories, map.json, first history snapshot, journal line, meta.json.
   * @param {string} dir work dir; its last segment is the map id
   * @param {{ model: import('../bridge/editorBridge.js').MapModel, extras?: Record<string, unknown>, label?: string, now?: () => Date, historyLimit?: number }} init
   * @returns {MapDocument}
   * @throws {AgentError} DOC-003 when a working copy already exists there
   */
  static create(dir, { model, extras = {}, label = 'init', now = () => new Date(), historyLimit = HISTORY_LIMIT }) {
    const paths = workPathsFromDir(dir);
    return fsx.withLockSync(paths.lock, () => {
      if (fsx.fileExists(paths.map)) {
        throw new AgentError('DOC-003', `a working copy for "${path.basename(paths.dir)}" already exists`, { where: { kind: 'map', name: path.basename(paths.dir) }, hint: 'pick another map id, or delete the work directory if it is disposable' });
      }
      for (const d of [paths.history, paths.out, paths.preview, paths.backups]) fsx.ensureDir(d);
      /** @type {Meta} */
      const meta = { version: META_VERSION, mapId: path.basename(paths.dir), createdAt: now().toISOString(), rev: 0, seq: 0, timeline: [], cursor: -1 };
      const doc = new MapDocument(paths, model, extras, meta, '', { now, historyLimit });
      doc.commit(label, { kind: 'init', force: true });
      return doc;
    });
  }

  /**
   * Loads an existing working copy.
   * @param {string} dir
   * @param {{ now?: () => Date, historyLimit?: number }} [opts]
   * @returns {MapDocument}
   * @throws {AgentError} DOC-001 when there is no working copy, DOC-004 when map.json/meta.json are unreadable
   */
  static load(dir, { now = () => new Date(), historyLimit = HISTORY_LIMIT } = {}) {
    const paths = workPathsFromDir(dir);
    const id = path.basename(paths.dir);
    const text = fsx.readTextIfExists(paths.map);
    if (text === null) {
      throw new AgentError('DOC-001', `map "${id}" has no working copy (${path.join(id, 'map.json')} not found)`, { where: { kind: 'map', name: id }, hint: `run: init ${id} --territory <spec>` });
    }
    const metaText = fsx.readTextIfExists(paths.meta);
    if (metaText === null) {
      throw new AgentError('DOC-004', `meta.json is missing in the working copy of "${id}"`, { where: { kind: 'file', name: 'meta.json' }, hint: 'the working copy is damaged; restore meta.json or re-create the map' });
    }
    let meta;
    try {
      meta = JSON.parse(metaText);
    } catch (err) {
      throw new AgentError('DOC-004', `meta.json is not valid JSON: ${err.message}`, { where: { kind: 'file', name: 'meta.json' } });
    }
    if (!meta || meta.version !== META_VERSION || !Array.isArray(meta.timeline) || !Number.isInteger(meta.cursor)) {
      throw new AgentError('DOC-004', 'meta.json has an unexpected structure or version', { where: { kind: 'file', name: 'meta.json' } });
    }
    const { model, extras } = parseMapText(text, { source: 'map.json' });
    const doc = new MapDocument(paths, model, extras, meta, text, { now, historyLimit });
    const head = meta.timeline[meta.cursor];
    doc.externalEdit = !head || head.hash !== sha256Hex(text);
    return doc;
  }

  // ---- accessors ------------------------------------------------------------------------------------

  get id() {
    return this.meta.mapId;
  }
  get rev() {
    return this.meta.rev;
  }
  /** sha256 of the serialised map text of the last loaded/committed state. */
  get hash() {
    return sha256Hex(this.text);
  }
  get canUndo() {
    return this.externalEdit ? this.meta.cursor >= 0 : this.meta.cursor > 0;
  }
  get canRedo() {
    return this.meta.cursor < this.meta.timeline.length - 1;
  }

  /** Runs `fn` holding this working copy's lock (re-entrant in the same async call chain). */
  locked(fn) {
    return fsx.withLockSync(this.paths.lock, fn);
  }

  /** The serialised text the current in-memory model would have (without writing anything). */
  serialize() {
    return serializeMap(this.model, this.extras);
  }

  // ---- writing --------------------------------------------------------------------------------------

  _persistMeta() {
    fsx.writeFileAtomic(this.paths.meta, JSON.stringify(this.meta, null, 2));
  }

  _journal(kind, label, hash, extra = {}) {
    this.meta.seq += 1;
    /** @type {JournalEntry} */
    const entry = { seq: this.meta.seq, rev: this.meta.rev, ts: this._now().toISOString(), kind, label, hash, ...extra };
    fsx.appendLine(this.paths.journal, JSON.stringify(entry));
  }

  _trimAndCollect() {
    const meta = this.meta;
    const distinct = () => new Set(meta.timeline.map((e) => e.hash)).size;
    while (distinct() > this._historyLimit && meta.cursor > 0) {
      meta.timeline.shift();
      meta.cursor -= 1;
    }
    removeSnapshotsExcept(this.paths, new Set(meta.timeline.map((e) => e.hash)));
    upgradeLegacySnapshots(this.paths); // an old work dir's plain snapshots are compressed the first time it commits
  }

  /**
   * Writes the current in-memory model as a new journaled state. The text is canonicalised first (see
   * serialize.js), so the model may be normalised in place. Nothing is written when the canonical text equals
   * the current state, so repeated idempotent operations do not grow history.
   * @param {string} label short description of the step (journal + undo messages)
   * @param {{ kind?: string, force?: boolean }} [opts] `force` records a state even when unchanged (init)
   * @returns {CommitResult}
   */
  commit(label, { kind = 'commit', force = false } = {}) {
    return this.locked(() => {
      const canon = canonicalize(this.model, this.extras);
      if (canon.changed) {
        Object.assign(this.model, canon.model);
        this.extras = canon.extras;
      }
      const text = canon.text;
      const hash = sha256Hex(text);
      const meta = this.meta;
      const head = meta.timeline[meta.cursor];
      if (!force && head && head.hash === hash) {
        if (this.externalEdit) {
          // memory was brought back to the journaled state: make the disk agree again
          fsx.writeFileAtomic(this.paths.map, text);
          this.externalEdit = false;
        }
        this.text = text;
        return { changed: false, rev: meta.rev, hash, canonicalized: canon.changed };
      }
      writeSnapshot(this.paths, hash, text);
      fsx.writeFileAtomic(this.paths.map, text);
      meta.rev += 1;
      meta.timeline.length = meta.cursor + 1; // a new commit discards the redo branch
      meta.timeline.push({ hash, label, rev: meta.rev });
      meta.cursor = meta.timeline.length - 1;
      this._trimAndCollect();
      this._journal(kind, label, hash, { parent: head ? head.hash : null });
      this._persistMeta();
      this.text = text;
      this.externalEdit = false;
      return { changed: true, rev: meta.rev, hash, canonicalized: canon.changed };
    });
  }

  _moveTo(target, kind, leftLabel) {
    const meta = this.meta;
    const entry = meta.timeline[target];
    let snapshotText = null;
    let damaged = '';
    try {
      snapshotText = readSnapshot(this.paths, entry.hash);
    } catch (err) {
      damaged = `: ${err.message}`;
    }
    if (snapshotText === null) {
      throw new AgentError('DOC-008', `history snapshot ${entry.hash.slice(0, 12)} is ${damaged ? 'unreadable' : 'missing'} (${entry.label})${damaged}`, { where: { kind: 'file', name: `${entry.hash}.json.gz` }, hint: 'the history directory was modified; earlier states cannot be restored' });
    }
    const parent = this.hash;
    const parsed = parseMapText(snapshotText, { source: `history/${entry.hash.slice(0, 12)}.json` });
    Object.assign(this.model, parsed.model);
    this.extras = parsed.extras;
    fsx.writeFileAtomic(this.paths.map, snapshotText);
    meta.rev += 1;
    meta.cursor = target;
    this._journal(kind, `${kind}: ${leftLabel}`, entry.hash, { parent });
    this._persistMeta();
    this.text = snapshotText;
    this.externalEdit = false;
    return { rev: meta.rev, hash: entry.hash, label: entry.label, left: leftLabel };
  }

  /**
   * Restores the state `steps` steps back on the timeline (an unsaved external edit of map.json counts as one
   * step on top of the journaled head).
   * @param {number} [steps]
   * @returns {{ rev: number, hash: string, label: string, left: string }} `label` = state now current, `left` = state undone
   * @throws {AgentError} DOC-006 when there are not that many steps
   */
  undo(steps = 1) {
    return this.locked(() => {
      const { cursor, timeline } = this.meta;
      const from = this.externalEdit ? cursor + 1 : cursor;
      const target = from - steps;
      if (!Number.isInteger(steps) || steps < 1 || target < 0) {
        throw new AgentError('DOC-006', steps > 1 && from > 0 ? `cannot undo ${steps} steps, only ${from} available` : 'nothing to undo', { where: { kind: 'map', name: this.id } });
      }
      const left = this.externalEdit && from === cursor + 1 ? '(unsaved external edit)' : timeline[from].label;
      return this._moveTo(target, 'undo', left);
    });
  }

  /**
   * Re-applies `steps` undone states.
   * @param {number} [steps]
   * @returns {{ rev: number, hash: string, label: string, left: string }}
   * @throws {AgentError} DOC-007 when there is nothing (enough) to redo
   */
  redo(steps = 1) {
    return this.locked(() => {
      const { cursor, timeline } = this.meta;
      const target = cursor + steps;
      if (!Number.isInteger(steps) || steps < 1 || target > timeline.length - 1) {
        throw new AgentError('DOC-007', steps > 1 && cursor < timeline.length - 1 ? `cannot redo ${steps} steps, only ${timeline.length - 1 - cursor} available` : 'nothing to redo', { where: { kind: 'map', name: this.id } });
      }
      return this._moveTo(target, 'redo', timeline[target].label);
    });
  }

  /**
   * Appends a journal line for something that is not a map state change (territory re-pin, compile, publish).
   * Does not bump `rev`.
   * @param {string} kind
   * @param {string} label
   * @param {Record<string, unknown>} [data] extra fields stored on the line
   */
  journalEvent(kind, label, data = {}) {
    this.locked(() => {
      const head = this.meta.timeline[this.meta.cursor];
      this._journal(kind, label, head ? head.hash : '', data);
      this._persistMeta();
    });
  }

  /**
   * Shallow-merges non-reserved fields into meta.json (`null`/`undefined` deletes a key) and saves it atomically.
   * Used for records such as `published` and `compiled`.
   * @param {Record<string, unknown>} patch
   */
  setMeta(patch) {
    for (const key of Object.keys(patch)) {
      if (RESERVED_META_KEYS.has(key)) throw new Error(`MapDocument.setMeta: "${key}" is reserved`);
    }
    this.locked(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined) delete this.meta[key];
        else this.meta[key] = value;
      }
      this._persistMeta();
    });
  }

  // ---- reading history ------------------------------------------------------------------------------

  /** All parseable journal lines, oldest first (malformed lines are skipped). @returns {JournalEntry[]} */
  readJournal() {
    const text = fsx.readTextIfExists(this.paths.journal);
    if (!text) return [];
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* a torn last line from a crash: ignore */
      }
    }
    return out;
  }

  /**
   * The last `limit` journal entries (oldest first) with a `current` flag on the state-changing entry that
   * produced the current revision, plus the undo timeline position.
   * @param {{ limit?: number }} [opts]
   */
  history({ limit = 50 } = {}) {
    const entries = this.readJournal();
    const shown = entries.slice(Math.max(0, entries.length - limit)).map((e) => ({ ...e, current: e.rev === this.meta.rev && ['init', 'commit', 'undo', 'redo'].includes(e.kind) }));
    return {
      total: entries.length,
      entries: shown,
      rev: this.meta.rev,
      cursor: this.meta.cursor,
      timeline: this.meta.timeline.map((e, i) => ({ ...e, current: i === this.meta.cursor })),
      canUndo: this.canUndo,
      canRedo: this.canRedo,
    };
  }
}
