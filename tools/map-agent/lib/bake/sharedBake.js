// The bake as `publish` ships it: the tile folder out/<id>.bake/ of the work copy -> shared/maps/<id>/<id>.bake/.
//
//   bakeNeeded(clientText)                 true when the compiled client file has a baked look (BAKED_LOOKS; a file with no `look` is parchment, so every map is baked)
//   sharedBakeUnchanged(work, shared, ...) the shared bake is already this work bake (manifest bytes equal, fresh against the client file)
//   copyBake(work, shared)                 tiles first, the MANIFEST LAST, then the orphan files of the old bake are removed
//
// No backup of the bake is made: it is regenerable (bake) and megabytes.

import fs from 'node:fs';
import path from 'node:path';
import * as fsx from '../kernel/fsStore.js';
import { BAKED_LOOKS, clientLook } from './hash.js';
import { bakeState } from './state.js';

/** @param {string} clientText the compiled client JSON */
export function bakeNeeded(clientText) {
  return BAKED_LOOKS.includes(clientLook(clientText));
}

/** Tile files (relative, forward slashes) a manifest names. */
function manifestTiles(manifestPath) {
  const data = fsx.parseJsonText(fs.readFileSync(manifestPath, 'utf8'));
  return data.lods.flatMap((l) => l.tiles.map(String));
}

/** Every file below `dir` as relative forward-slash paths ([] when there is no dir). */
function listFiles(dir, prefix = '') {
  const out = [];
  for (const name of fsx.listDir(dir)) {
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    if (fs.statSync(path.join(dir, name)).isDirectory()) out.push(...listFiles(path.join(dir, name), rel));
    else out.push(rel);
  }
  return out;
}

/**
 * Whether the shared bake already is this work bake: the manifest bytes are equal (the manifest carries the bake time, so equal bytes = the same bake run)
 * and the shared folder is complete and fresh against `clientText` (every tile the manifest names exists).
 * @param {{ bakeManifest: string }} work WorkPaths
 * @param {{ bakeManifest: string }} shared SharedPaths
 * @param {string} clientText the client file text that will be published
 */
export function sharedBakeUnchanged(work, shared, clientText) {
  const a = fsx.readBytesIfExists(work.bakeManifest);
  const b = fsx.readBytesIfExists(shared.bakeManifest);
  if (a === null || b === null || Buffer.compare(a, b) !== 0) return false;
  return bakeState(clientText, shared.bakeManifest).state === 'fresh';
}

/**
 * Copies the work bake into the shared folder. Order: every tile (a byte-identical tile is not rewritten), then the manifest, then the files of the old bake
 * that the new manifest no longer names are removed (so a reader never sees a manifest that names a missing tile). Only the `<id>.bake` folder is touched.
 * @param {{ bake: string, bakeManifest: string }} work WorkPaths
 * @param {{ bake: string, bakeManifest: string }} shared SharedPaths
 * @returns {{ written: string[], unchanged: number, removed: string[] }} `written`: relative names in the order they were written (the manifest is last)
 */
export function copyBake(work, shared) {
  if (!path.basename(shared.bake).endsWith('.bake')) throw new Error(`refusing to touch ${shared.bake}: not a .bake folder`);
  const tiles = manifestTiles(work.bakeManifest);
  const manifestName = path.basename(work.bakeManifest);
  const written = [];
  let unchanged = 0;
  for (const name of [...tiles, manifestName]) {
    const src = path.join(work.bake, name);
    const dest = path.join(shared.bake, name);
    const bytes = fs.readFileSync(src);
    const current = fsx.readBytesIfExists(dest);
    if (current !== null && Buffer.compare(current, bytes) === 0) {
      unchanged += 1;
      continue;
    }
    fsx.writeFileAtomic(dest, bytes);
    written.push(name);
  }
  // orphans of the old bake (and the folders they leave empty)
  const keep = new Set([...tiles, manifestName]);
  const removed = listFiles(shared.bake).filter((rel) => !keep.has(rel));
  for (const rel of removed) fsx.removeFile(path.join(shared.bake, rel));
  const dirs = new Set(removed.map((rel) => path.dirname(rel)).filter((d) => d !== '.'));
  for (const rel of [...dirs].sort((x, y) => y.length - x.length)) {
    const dir = path.join(shared.bake, rel);
    if (fsx.listDir(dir).length === 0) fs.rmdirSync(dir);
  }
  return { written, unchanged, removed };
}
