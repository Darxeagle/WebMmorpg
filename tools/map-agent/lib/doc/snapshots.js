// The history snapshots of a working copy: the map text of a state, content-addressed by the sha256 of that text, stored GZIP-COMPRESSED as
// `history/<sha256>.json.gz` (a map is megabytes of numbers: 27 MB of snapshots of the Ashen pilot are 2.8 MB gzipped, and one compression is about 10 ms).
//
//   - The NAME is the hash of the UNCOMPRESSED text, so a state has one file whatever the compression, and the same text always gives the same file and the same bytes
//     (Node's gzip writes no timestamp; level 6 is pinned).
//   - Snapshots written before compression (`<sha256>.json`) are still READ; the next commit upgrades them in place (`upgradeLegacySnapshots`).
//   - Everything goes through kernel/fsStore.js, like every other file of the working copy.

import zlib from 'node:zlib';
import path from 'node:path';
import * as fsx from '../kernel/fsStore.js';
import { snapshotPath, legacySnapshotPath } from './paths.js';

/** A snapshot file name: `<64 hex>.json.gz` (current) or `<64 hex>.json` (before compression). */
export const SNAPSHOT_NAME = /^([0-9a-f]{64})\.json(\.gz)?$/;
const GZIP = Object.freeze({ level: 6 });

/** The compressed bytes of a map text (deterministic: the same text always gives the same bytes). */
export const packSnapshot = (text) => zlib.gzipSync(Buffer.from(text, 'utf8'), GZIP);

/** True when a snapshot of `hash` exists, compressed or not. */
export function hasSnapshot(paths, hash) {
  return fsx.fileExists(snapshotPath(paths, hash)) || fsx.fileExists(legacySnapshotPath(paths, hash));
}

/** Stores the text of the state `hash` (nothing is written when a snapshot of it exists already). */
export function writeSnapshot(paths, hash, text) {
  if (hasSnapshot(paths, hash)) return;
  fsx.writeFileAtomic(snapshotPath(paths, hash), packSnapshot(text));
}

/**
 * The map text of the state `hash`, or null when there is no snapshot of it. A snapshot that exists but cannot be decompressed throws (the history directory was damaged).
 * @returns {string|null}
 */
export function readSnapshot(paths, hash) {
  const packed = fsx.readBytesIfExists(snapshotPath(paths, hash));
  if (packed !== null) return zlib.gunzipSync(packed).toString('utf8');
  return fsx.readTextIfExists(legacySnapshotPath(paths, hash));
}

/** The distinct hashes that have a snapshot file (64 hex characters), whatever the form. @returns {string[]} */
export function snapshotHashes(paths) {
  const hashes = new Set();
  for (const name of fsx.listDir(paths.history)) {
    const m = SNAPSHOT_NAME.exec(name);
    if (m) hashes.add(m[1]);
  }
  return [...hashes];
}

/**
 * Removes every snapshot file (both forms) whose hash is not in `keep`.
 * @param {Set<string>} keep
 */
export function removeSnapshotsExcept(paths, keep) {
  for (const name of fsx.listDir(paths.history)) {
    const m = SNAPSHOT_NAME.exec(name);
    if (m && !keep.has(m[1])) fsx.removeFile(path.join(paths.history, name));
  }
}

/**
 * Compresses the snapshots that were written before compression (`<sha256>.json`) and removes the plain files, so an old working copy shrinks the next time it commits.
 * A crash in between leaves both files, which readers handle (the compressed one wins) and the next commit cleans up.
 * @returns {number} how many were upgraded
 */
export function upgradeLegacySnapshots(paths) {
  let n = 0;
  for (const name of fsx.listDir(paths.history)) {
    const m = SNAPSHOT_NAME.exec(name);
    if (!m || m[2] !== undefined) continue;
    const plain = path.join(paths.history, name);
    const text = fsx.readTextIfExists(plain);
    if (text === null) continue;
    if (!fsx.fileExists(snapshotPath(paths, m[1]))) fsx.writeFileAtomic(snapshotPath(paths, m[1]), packSnapshot(text));
    fsx.removeFile(plain);
    n++;
  }
  return n;
}
