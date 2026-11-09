// The freshness hash of a bake, the Node twin of clientGodot/src/world/map_bake.gd `MapBake.hash_bytes`.
//
//   hash = sha256( utf8(client text with EVERY CR removed) + utf8("|look" + LOOK_BAKE_VERSION) ), lowercase hex
//
// The baker (Godot) stores that hash as `input_hash` in <id>.bake.json; a bake is fresh when it equals the hash of the client file
// it was baked from. LOOK_BAKE_VERSION is read from the GDScript source so the two sides can never disagree about it; the cross-language
// vector is pinned by tests/bake.test.js and clientGodot/tests/test_map_bake.gd (the same text and hex on both sides).

import fs from 'node:fs';
import path from 'node:path';
import { AgentError } from '../kernel/errors.js';
import { sha256Hex } from '../kernel/hash.js';
import { BAKED_LOOKS, effectiveLook } from '../kernel/look.js';
import { REPO_ROOT } from '../doc/paths.js';

// The looks the client bakes: the `baked` flag of the look table in kernel/look.js (tests/bake.test.js pins it to the client). Re-exported for the bake callers.
export { BAKED_LOOKS };

/** The GDScript file that owns LOOK_BAKE_VERSION. */
export const MAP_BAKE_GD = path.join(REPO_ROOT, 'clientGodot', 'src', 'world', 'map_bake.gd');

/**
 * Reads `const LOOK_BAKE_VERSION := N` from map_bake.gd.
 * @param {string} [gdFile] override (tests)
 * @returns {number}
 * @throws {AgentError} BAK-005 when the file or the constant cannot be found
 */
export function lookBakeVersion(gdFile = MAP_BAKE_GD) {
  let text;
  try {
    text = fs.readFileSync(gdFile, 'utf8');
  } catch (err) {
    throw new AgentError('BAK-005', `cannot read ${gdFile} to find LOOK_BAKE_VERSION: ${err.code ?? err.message}`, { where: { kind: 'file', name: path.basename(gdFile) } });
  }
  const match = /^[ \t]*const[ \t]+LOOK_BAKE_VERSION[ \t]*(?::[ \t]*int[ \t]*)?:?=[ \t]*(\d+)\b/m.exec(text);
  if (!match) {
    throw new AgentError('BAK-005', `${gdFile} has no line "const LOOK_BAKE_VERSION := <number>"`, {
      where: { kind: 'file', name: path.basename(gdFile) },
      hint: 'the Node side reads the look version from that constant by regex; keep the declaration on one line in that form',
    });
  }
  return Number(match[1]);
}

/**
 * The hash the baker writes as `input_hash` for this client file text.
 * @param {string|Uint8Array} clientText the client JSON (a Buffer is decoded as UTF-8)
 * @param {number} [version] LOOK_BAKE_VERSION (default: read from map_bake.gd)
 * @returns {string} 64 lowercase hex digits
 */
export function bakeInputHash(clientText, version = lookBakeVersion()) {
  const text = typeof clientText === 'string' ? clientText : Buffer.from(clientText).toString('utf8');
  return sha256Hex(text.replaceAll('\r', '') + `|look${version}`);
}

/**
 * The look of a compiled client file text: effectiveLook of its `look` key (a file with no look, or the stale `default`, is `parchment`). A text that is not a JSON object
 * has none: `''`, so it is never baked.
 * @param {string} clientText
 * @returns {string}
 */
export function clientLook(clientText) {
  try {
    const data = JSON.parse(clientText);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return '';
    return effectiveLook(data.look);
  } catch {
    return '';
  }
}
