// The one Diagnostic type shared by every command (ops errors, validation findings, compile and publish
// guards, CLI input errors), so a preview can later draw `where.x/y` as markers.
//
// Codes are stable ids of the form AREA-NNN. AREA is a short upper-case prefix owned by one area
// (TERR/CMP/PUB/DOC/CLI belong to R0; later tracks register their own, e.g. VAL/OPS/QRY/PRV). NNN: 001-099
// are errors, 101-199 are warnings/info (a convention, the real level lives in the catalogue below).
// Every code that is ever emitted must be registered, `diag()` throws on an unknown code so typos cannot
// ship. A track adds its codes from ITS OWN file via registerCodes(); nobody edits this table.

/**
 * @typedef {'error'|'warn'|'info'} Level
 *
 * @typedef {object} Where
 * @property {string} kind what the finding is about: 'map' | 'territory' | 'file' | 'param' | 'op' | 'batch'
 *   | 'internal' | a shape kind ('rect','polygon','grid','zone','point','colorZone','road','bakedObstacle')
 * @property {string} [id] shape id
 * @property {string} [name] shape/file/param name
 * @property {number} [index] array index (op index in a batch, vertex index, ...)
 * @property {string} [feature] the tag path of the feature (the ops `as`, `camp-n~ashen-camp-north~halo`) the shape belongs to: which `as` to edit (validation findings)
 * @property {number} [x] world x (for drawing a marker)
 * @property {number} [y] world y
 *
 * @typedef {object} Diagnostic
 * @property {Level} level
 * @property {string} code e.g. 'PUB-004'
 * @property {string} message ASCII-only, one line
 * @property {Where} where
 * @property {string} [hint] what to do about it
 * @property {number} [count] how many findings of this code this ONE diagnostic stands for (aggregated findings; `where` is the worst one)
 * @property {Where[]} [examples] up to a few more places of the same finding (aggregated findings)
 *
 * @typedef {object} CodeInfo
 * @property {Level} level default level
 * @property {string} summary what the code means (for CONTRACTS.md and --help)
 */

const CODE_PATTERN = /^[A-Z]{2,5}-\d{3}$/;

/** @type {Map<string, CodeInfo>} */
const catalogue = new Map();

/**
 * Registers diagnostic codes. Idempotent for an identical re-registration (module reloaded by a test
 * runner); throws for a malformed code or a conflicting redefinition.
 * @param {Record<string, CodeInfo>} table
 */
export function registerCodes(table) {
  for (const [code, info] of Object.entries(table)) {
    if (!CODE_PATTERN.test(code)) throw new Error(`invalid diagnostic code "${code}" (expected AREA-NNN)`);
    if (!['error', 'warn', 'info'].includes(info.level)) throw new Error(`code ${code}: invalid level "${info.level}"`);
    const existing = catalogue.get(code);
    if (existing && (existing.level !== info.level || existing.summary !== info.summary)) {
      throw new Error(`diagnostic code ${code} is already registered with a different definition`);
    }
    catalogue.set(code, { level: info.level, summary: info.summary });
  }
}

/**
 * Builds a Diagnostic. `level` defaults to the catalogue level of the code.
 * @param {string} code a registered code
 * @param {string} message
 * @param {{ level?: Level, where?: Where, hint?: string, count?: number, examples?: Where[] }} [extra]
 *   `count` / `examples`: set when ONE diagnostic aggregates many findings of the same check (see Diagnostic).
 * @returns {Diagnostic}
 */
export function diag(code, message, extra = {}) {
  const info = catalogue.get(code);
  if (!info) throw new Error(`unregistered diagnostic code "${code}"`);
  /** @type {Diagnostic} */
  const out = { level: extra.level ?? info.level, code, message, where: extra.where ?? { kind: 'map' } };
  if (extra.hint) out.hint = extra.hint;
  if (extra.count !== undefined) out.count = extra.count;
  if (extra.examples && extra.examples.length > 0) out.examples = extra.examples;
  return out;
}

/** Converts a thrown AgentError (or any error carrying `code`) into a Diagnostic. */
export function errorToDiagnostic(err) {
  return diag(err.code, err.message, { level: 'error', where: err.where, hint: err.hint });
}

/** @param {Diagnostic[]} diagnostics */
export function hasErrors(diagnostics) {
  return diagnostics.some((d) => d.level === 'error');
}

/**
 * @param {Diagnostic[]} diagnostics
 * @returns {{ error: number, warn: number, info: number }}
 */
export function countByLevel(diagnostics) {
  const counts = { error: 0, warn: 0, info: 0 };
  for (const d of diagnostics) counts[d.level] += 1;
  return counts;
}

/** The full catalogue, sorted by code: [{ code, level, summary }]. */
export function codeCatalogue() {
  return [...catalogue.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([code, info]) => ({ code, ...info }));
}

/** A character as the text \\uXXXX (what every ASCII-only output of the toolkit writes for a non-ASCII character). */
export const unicodeEscape = (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;

/** Makes an arbitrary string safe for a one-line ASCII diagnostic message (non-ASCII -> \\uXXXX). */
export function asciiSafe(text) {
  return String(text).replace(/[^\x20-\x7e]/g, (ch) => (ch === '\n' || ch === '\r' || ch === '\t' ? ' ' : unicodeEscape(ch)));
}

// ---- R0 catalogue --------------------------------------------------------------------------------
registerCodes({
  // DOC: the working copy (map document, history, locks)
  'DOC-001': { level: 'error', summary: 'The map has no working copy yet (run init first).' },
  'DOC-002': { level: 'error', summary: 'Invalid map id (use a-z, 0-9, _ and -, at most 64 characters, not a reserved device name).' },
  'DOC-003': { level: 'error', summary: 'A working copy with this map id already exists.' },
  'DOC-004': { level: 'error', summary: 'A working-copy file is unreadable or corrupt (map.json, meta.json).' },
  'DOC-005': { level: 'error', summary: 'Could not acquire the work-directory lock (another command is running).' },
  'DOC-006': { level: 'error', summary: 'Nothing to undo.' },
  'DOC-007': { level: 'error', summary: 'Nothing to redo.' },
  'DOC-008': { level: 'error', summary: 'A history snapshot needed for undo/redo is missing on disk.' },
  'DOC-101': { level: 'warn', summary: 'map.json differs from the last journaled state (edited outside the tool, or an interrupted write).' },
  'DOC-102': { level: 'warn', summary: 'A published map with this id already exists in the shared maps directory.' },

  // TERR: the territory (explicit playable shape of a map)
  'TERR-001': { level: 'error', summary: 'Invalid territory spec (expected rect:WxH[@cx,cy], blob:WxH:seed=N[@cx,cy] or polygon:<file>).' },
  'TERR-002': { level: 'error', summary: 'The polygon file is unreadable or not a list of points.' },
  'TERR-003': { level: 'error', summary: 'Invalid territory polygon (too few vertices, non-finite, zero area or self-intersecting).' },
  'TERR-004': { level: 'error', summary: 'territory.json is corrupt (bad version, bad polygons or fingerprint mismatch).' },
  'TERR-005': { level: 'error', summary: 'The map has no territory.json.' },
  'TERR-006': { level: 'error', summary: 'Territory size out of range.' },
  'TERR-101': { level: 'warn', summary: 'Shapes lie (partly) outside the territory.' },

  // CMP: compile (headless Save All)
  'CMP-001': { level: 'error', summary: 'The territory is empty; compiling would silently bake an empty navmesh.' },
  'CMP-002': { level: 'error', summary: 'The walkable area is empty after baking (territory inset by padding minus obstacles).' },
  'CMP-003': { level: 'error', summary: 'A map with decor cannot be compiled: the decor registry (shared/maps/decor_registry.json) is missing or invalid, or a decor object has a type that is not in it.' },
  'CMP-101': { level: 'info', summary: 'map.json was updated by compile (baked obstacles refreshed).' },

  // PUB: publish into shared/maps
  'PUB-001': { level: 'error', summary: 'Compile failed during publish; nothing was published.' },
  'PUB-002': { level: 'error', summary: 'Validation reported errors; publish refused (use --force to override).' },
  'PUB-003': { level: 'error', summary: 'The target map file exists and was not written by the previous publish of this working copy.' },
  'PUB-004': { level: 'error', summary: 'Publishing the live map requires --allow-live.' },
  'PUB-005': { level: 'error', summary: 'Name lock: published zone/point names would disappear or be renamed (use --allow-rename).' },
  'PUB-006': { level: 'error', summary: 'Baking the parchment look failed (Godot missing, crashed or timed out; the BAK code is in the message); nothing was published (--skip-bake skips the bake).' },
  'PUB-007': { level: 'error', summary: 'After the write the shared bake is not fresh against the shared client file (a defect of publish, not of the map).' },
  'PUB-101': { level: 'info', summary: 'No validate command is available yet; the validation gate was skipped.' },
  'PUB-102': { level: 'info', summary: 'No preview command is available yet; no render was written.' },
  'PUB-103': { level: 'warn', summary: 'The preview command failed; no render was written.' },
  'PUB-104': { level: 'info', summary: 'Existing files were backed up before being overwritten.' },
  'PUB-105': { level: 'warn', summary: 'Publishing despite validation errors (--force).' },
  'PUB-106': { level: 'warn', summary: 'Overwriting an existing published map (--allow-existing).' },
  'PUB-107': { level: 'info', summary: 'Reminder: run the C# location tests after publishing the live map.' },
  'PUB-108': { level: 'warn', summary: 'Publishing although published names were removed or renamed (--allow-rename).' },
  'PUB-109': { level: 'info', summary: 'Dry run: guards were evaluated, nothing was written to the shared directory.' },
  'PUB-110': { level: 'warn', summary: 'The currently published map file is unreadable; the name lock was skipped.' },
  'PUB-111': { level: 'info', summary: 'Nothing changed: every file is byte-identical to what is already published; nothing was rewritten and no backup was made.' },
  'PUB-112': { level: 'warn', summary: 'Published without a fresh bake (--skip-bake): the client falls back to the live look until bake + publish; test_map_bake fails until the committed bake is fresh.' },
  'PUB-113': { level: 'warn', summary: 'The map is no longer a baked look, but an old bake is still in the shared directory; it was left alone (delete it by hand).' },
  'PUB-114': { level: 'info', summary: 'The bake was copied to the shared directory (tiles first, manifest last, orphan files removed).' },

  // BAK: baking the parchment look's tile pyramid with Godot (the `bake` command)
  'BAK-001': { level: 'error', summary: 'Godot was not found (the baker runs in Godot; the hint lists the places searched).' },
  'BAK-002': { level: 'error', summary: 'The Godot baker failed or timed out (the log tail is in the message and in result.log).' },
  'BAK-003': { level: 'error', summary: 'The baker exited 0 but its manifest does not match the client file (stale or missing manifest, or other tiles).' },
  'BAK-004': { level: 'error', summary: 'The compiled look is not a baked look (only the parchment look exists and has a bake; a map without a look is parchment).' },
  'BAK-005': { level: 'error', summary: 'LOOK_BAKE_VERSION cannot be read from clientGodot/src/world/map_bake.gd.' },
  'BAK-101': { level: 'info', summary: 'The bake was written.' },
  'BAK-102': { level: 'info', summary: 'The bake is already fresh against the compiled client file; Godot was not run (--force bakes again).' },
  'BAK-103': { level: 'warn', summary: 'The bake is made from the compiled work copy, not from the published file; publish the same compile (or bake after it) to ship them together.' },

  'BAK-104': { level: 'warn', summary: 'bake --check: the bake is not fresh (stale, missing or unreadable), or was compared with an old compile.' },

  // CLI: argument handling, batch files, runner
  'CLI-001': { level: 'error', summary: 'Unknown command.' },
  'CLI-002': { level: 'error', summary: 'Invalid arguments or parameters.' },
  'CLI-003': { level: 'error', summary: 'The batch file cannot be read.' },
  'CLI-004': { level: 'error', summary: 'The batch file is not valid JSON.' },
  'CLI-005': { level: 'error', summary: 'The batch file does not match the batch schema.' },
  'CLI-006': { level: 'error', summary: 'Internal error (a bug in the toolkit, not in the input).' },
  'CLI-101': { level: 'info', summary: 'The result was too large to print; the full result was written to a file.' },
});
