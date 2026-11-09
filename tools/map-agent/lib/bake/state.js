// Is a bake fresh against a client file? Pure file reads, no Godot: used by `bake`, `bake --check` and `info`.
//
//   fresh        the manifest parses, its input_hash and look_bake_version are those of this client text, and every tile it names exists
//   stale        a valid manifest baked from other inputs (another client file or another look version)
//   missing      no manifest file
//   unreadable   a manifest that is not JSON / not a manifest, or whose tile files are not all there (a damaged or half-copied bake)

import fs from 'node:fs';
import path from 'node:path';
import { parseJsonText } from '../kernel/fsStore.js';
import { bakeInputHash, lookBakeVersion } from './hash.js';

const MANIFEST_VERSION = 1;

/**
 * @typedef {object} BakeState
 * @property {'fresh'|'stale'|'missing'|'unreadable'} state
 * @property {string} expectedHash hash of the client text now
 * @property {number} expectedVersion LOOK_BAKE_VERSION now
 * @property {string|null} manifestHash the manifest's input_hash (null when there is no usable manifest)
 * @property {number|null} version the manifest's look_bake_version
 * @property {string|null} bakedAt the manifest's baked_at
 * @property {number} tiles tile files the manifest lists (0 without a manifest)
 * @property {number} bytes the manifest's own byte total
 * @property {string} [reason] why `unreadable`
 */

/**
 * @param {string|Uint8Array} clientText the client JSON text the bake must match
 * @param {string} manifestPath `<bake dir>/<id>.bake.json`
 * @param {{ version?: number }} [opts] `version`: LOOK_BAKE_VERSION (default: read from map_bake.gd)
 * @returns {BakeState}
 */
export function bakeState(clientText, manifestPath, { version = lookBakeVersion() } = {}) {
  const base = { expectedHash: bakeInputHash(clientText, version), expectedVersion: version, manifestHash: null, version: null, bakedAt: null, tiles: 0, bytes: 0 };
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { ...base, state: 'missing' };
    return { ...base, state: 'unreadable', reason: `cannot read the manifest: ${err.code ?? err.message}` };
  }
  let data;
  try {
    data = parseJsonText(raw);
  } catch {
    return { ...base, state: 'unreadable', reason: 'the manifest is not valid JSON' };
  }
  const lods = data?.lods;
  const hash = data?.input_hash;
  if (!data || typeof data !== 'object' || data.version !== MANIFEST_VERSION || typeof hash !== 'string' || hash === '' || !Array.isArray(lods) || lods.length === 0
    || !lods.every((l) => l && Array.isArray(l.tiles))) {
    return { ...base, state: 'unreadable', reason: 'the file is not a bake manifest (version, input_hash or lods missing)' };
  }
  const tileNames = lods.flatMap((l) => l.tiles.map(String));
  const filled = {
    ...base,
    manifestHash: hash,
    version: Number.isInteger(data.look_bake_version) ? data.look_bake_version : null,
    bakedAt: typeof data.baked_at === 'string' ? data.baked_at : null,
    tiles: tileNames.length,
    bytes: Number.isFinite(data.bytes) ? data.bytes : 0,
  };
  if (filled.manifestHash !== base.expectedHash || filled.version !== version) return { ...filled, state: 'stale' };
  const dir = path.dirname(manifestPath);
  const absent = tileNames.filter((name) => !fs.existsSync(path.join(dir, name)));
  if (absent.length > 0) return { ...filled, state: 'unreadable', reason: `${absent.length} of ${tileNames.length} tile file(s) are missing (first: ${absent[0]})` };
  return { ...filled, state: 'fresh' };
}
