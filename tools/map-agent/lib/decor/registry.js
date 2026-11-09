// The PUBLIC decor registry on the toolkit's side: what an agent may put in a decor's `type`.
//
//   shared/maps/decor_registry.json   { "version": 1, "groups": [ { "id", "label", "types": [ { "id", "label", "description", "color", "passable", "shootThrough", "footprint" } ] } ] }
//
// The pure reader (parse + validate, copying the public fields only) lives in the map editor, tools/map-editor/src/model/decorRegistry.js, because the
// editor needs the very same data (it draws the footprints and compiles the map); it reaches this toolkit through lib/bridge/editorBridge.js. This module
// adds what only the toolkit needs: the registry key a bake cache uses and the wiring of the file reader. Where the file is looked for, the disk read with its
// cache and the "did you mean" suggestions are lib/kernel/registryFile.js, the same plumbing the ground palette (lib/ground/palette.js) uses. Like that one
// it is the only reader of the file in the toolkit, so nothing a file might carry beyond its public fields can reach tool output or docs.
//
// Where the file is looked for, first hit wins:
//   1. env MAP_AGENT_DECOR                       an explicit file (tests, a scratch registry)
//   2. <shared dir>/decor_registry.json          the --shared / MAP_AGENT_SHARED dir of the command, when the file is there
//   3. <repo>/shared/maps/decor_registry.json    the default
//
// A problem with the file is a DecorRegistryError; every caller turns it into the diagnostic of its own area (CMP-003 compile, OPS-188, QRY-006, a validation finding).
// Only a map that HAS decor needs the registry: for a map without decor nothing here touches the disk (see registryForModel).

import { DEFAULT_SHARED_DIR } from '../doc/paths.js';
import { sha256Hex } from '../kernel/hash.js';
import { makeRegistryFile, suggestIds, listIds } from '../kernel/registryFile.js';
import { hex6 } from '../kernel/color.js';
import { DecorRegistry, DecorRegistryError, parseDecorRegistry, DECOR_REGISTRY_FILE, DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../bridge/editorBridge.js';

/** (DECOR_SCALE_MIN / DECOR_SCALE_MAX, the range of the `scale` of a decor object, are defined once, in the editor's model/decorRegistry.js: its compile enforces them.) */
export { DecorRegistry, DecorRegistryError, parseDecorRegistry, DECOR_REGISTRY_FILE, DECOR_SCALE_MIN, DECOR_SCALE_MAX };
export const ENV_DECOR = 'MAP_AGENT_DECOR';
/** True for a `scale` a decor object may carry: a finite number from DECOR_SCALE_MIN to DECOR_SCALE_MAX (the one test every writer and checker uses). @param {unknown} n */
export const isDecorScale = (n) => typeof n === 'number' && Number.isFinite(n) && n >= DECOR_SCALE_MIN && n <= DECOR_SCALE_MAX;

/**
 * A decor colour as the map file holds it: "#rrggbb", lower case (a short "#abc" is expanded, an alpha part is dropped: a tint has none).
 * @param {unknown} raw
 * @returns {string|undefined} undefined for a value that is not text
 */
export const decorColor = hex6;

const registryFile = makeRegistryFile({
  fileName: DECOR_REGISTRY_FILE,
  envName: ENV_DECOR,
  defaultDir: DEFAULT_SHARED_DIR,
  label: 'decor registry',
  parse: parseDecorRegistry,
  ErrorClass: DecorRegistryError,
  RegistryClass: DecorRegistry,
});

/**
 * Where the registry is read from: env, then the shared dir of the command, then the repo.
 * @param {{ shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [opts] `shared`: the shared maps dir of the command (--shared)
 * @returns {{ file: string, via: 'env'|'shared'|'repo' }}
 */
export const decorFilePath = registryFile.pathFor;

/** The registry file of a command context (CommandContext: shared, env, cwd). */
export const decorFileForContext = registryFile.forContext;

/**
 * Reads and validates the registry file; the same unchanged file is parsed once.
 * @param {string} file absolute path
 * @returns {DecorRegistry}
 * @throws {DecorRegistryError} reason 'missing' | 'unreadable' | 'invalid'
 */
export const loadDecorRegistry = registryFile.load;

/** Drops every cached registry (tests). */
export const clearDecorCache = registryFile.clearCache;

/**
 * What a caller may hand over as "the registry": a DecorRegistry, a file path, or nothing (the default location).
 * @param {DecorRegistry|string|undefined|null} source
 * @param {{ shared?: string, env?: Record<string, string|undefined>, cwd?: string }} [where] used for the default location
 * @returns {DecorRegistry}
 * @throws {DecorRegistryError}
 */
export const resolveDecorRegistry = registryFile.resolve;

/** True when a model has decor, i.e. when compiling, validating and previewing it need the registry. @param {{ decor?: unknown[] }} model */
export const hasDecor = (model) => (model?.decor?.length ?? 0) > 0;

/**
 * The registry a MODEL needs, without throwing: `{ registry: null, error: null }` for a model without decor (the disk is not touched), otherwise the
 * resolved registry or the error that says why there is none.
 * @param {{ decor?: unknown[] }} model
 * @param {DecorRegistry|string|undefined|null} source
 * @returns {{ registry: DecorRegistry|null, error: DecorRegistryError|null }}
 */
export function registryForModel(model, source) {
  if (!hasDecor(model)) return { registry: null, error: null };
  try {
    return { registry: resolveDecorRegistry(source), error: null };
  } catch (err) {
    if (!(err instanceof DecorRegistryError)) throw err;
    return { registry: null, error: err };
  }
}

/**
 * Hash of everything the compile reads from a registry (ids, flags, footprints): part of the key of a bake and of a validation context, so a
 * registry that changes a footprint never serves a stale bake. A changed description or colour does not change it.
 * @param {DecorRegistry|null} registry
 * @returns {string} '' without a registry
 */
export function registryKey(registry) {
  return registry ? sha256Hex(registry.collisionText).slice(0, 16) : '';
}

/**
 * Type ids close to a mistyped one, best first: the members of a group the text names ("farm" -> the farm types), ids at a small edit distance (also
 * ignoring case and `-` vs `_`), ids that contain it or are contained in it, and types whose label mentions it ("bale" -> hay_bales).
 * @param {DecorRegistry} registry
 * @param {unknown} typed
 * @param {{ limit?: number }} [opts]
 * @returns {string[]}
 */
export function suggestDecorTypes(registry, typed, { limit = 4 } = {}) {
  return suggestIds(typed, registry.groups.map((g) => ({ id: g.id, items: g.types })), { limit });
}

/** Lists ids for a message: "bush, haystack, ... (7 in all)". */
export const listTypeIds = listIds;
