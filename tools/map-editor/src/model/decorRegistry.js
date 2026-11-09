// The PUBLIC decor registry: what a map's `decor[].type` may be, and what each type does to movement and sight.
//
//   shared/maps/decor_registry.json
//   { "version": 1, "groups": [ { "id", "label", "types": [
//       { "id", "label", "description", "color", "passable", "shootThrough", "footprint": { "shape": "ellipse", "rx", "ry" } | { "shape": "rect", "w", "h" } } ] } ] }
//
// ONE pure reader, shared by the editor (it fetches the file) and tools/map-agent (it reads the file from disk and adds the lookup rules,
// the cache and the diagnostics on top, see lib/decor/registry.js). No I/O and no Node API here: this file also runs in the browser.
//
// It copies exactly the public fields above and nothing else a file might carry (a type's art, sizes, anything unknown), so no private
// detail can reach the tools' output or their docs. `description` is written for a map-designing agent (English, at most 120 characters).
// `color` is the base colour: the mean colour of the type's picture.
//
// What the compile reads is a small part of it: id, passable, shootThrough, footprint (navmesh/decorFootprint.js, obstacleUnion.js). Those are
// printed by `collisionText`, which is what a bake cache has to key on (a changed description must not invalidate a bake).

import { isPlain, parseGroupedRegistry, RegistryFileError } from './registryParse.js';

export const DECOR_REGISTRY_VERSION = 1;
export const DECOR_REGISTRY_FILE = 'decor_registry.json';
/** Longest `description` of a type, in characters. */
export const DECOR_DESCRIPTION_MAX = 120;
/** The range of the `scale` of a decor object (10_contract.md section 1): it scales the picture AND the footprint. The compile refuses a scale outside it. */
export const DECOR_SCALE_MIN = 0.6;
export const DECOR_SCALE_MAX = 1.6;
/** Smallest/largest footprint dimension a registry may declare (world units): a typo guard, not a design limit. */
export const FOOTPRINT_MIN = 1;
export const FOOTPRINT_MAX = 1000;

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * A registry that is missing or invalid, or a map whose decor cannot be resolved against it.
 * `reason`: 'missing' (no registry at all) | 'unreadable' | 'invalid' (not a version 1 registry) | 'unknown_type' (a decor instance names a type the registry lacks)
 * | 'bad_decor' (a decor instance has a position or scale that cannot be compiled, see navmesh/decorFootprint.js assertDecorUsable).
 */
export class DecorRegistryError extends RegistryFileError {
  /** @param {string} message @param {{ reason: 'missing'|'unreadable'|'invalid'|'unknown_type'|'bad_decor', file?: string, type?: string }} info */
  constructor(message, { reason, file, type }) {
    super(message, { reason, file });
    this.name = 'DecorRegistryError';
    this.type = type;
  }
}

/**
 * @typedef {{ shape: 'ellipse', rx: number, ry: number } | { shape: 'rect', w: number, h: number }} DecorFootprint
 *   half axes (ellipse) or full size (rect), world units, centred on the instance, axis aligned, before the instance `scale`
 *
 * @typedef {object} DecorType
 * @property {string} id
 * @property {string} label
 * @property {string} description
 * @property {string} color base colour "#rrggbb", lower case
 * @property {boolean} passable default: you can walk through it
 * @property {boolean} shootThrough default: shots and sight pass
 * @property {DecorFootprint} footprint
 * @property {string} group id of its group
 * @property {string} groupLabel
 */

export class DecorRegistry {
  /**
   * Use parseDecorRegistry; the constructor trusts its (already validated) input.
   * @param {{ id: string, label: string, types: Omit<DecorType, 'group'|'groupLabel'>[] }[]} groups
   * @param {string} [source] file the registry was read from (messages only)
   */
  constructor(groups, source = '') {
    this.version = DECOR_REGISTRY_VERSION;
    this.source = source;
    this.groups = groups.map((g) => ({ id: g.id, label: g.label, types: g.types.map(copyType) }));
    /** @type {DecorType[]} every type, in file order */
    this.types = this.groups.flatMap((g) => g.types.map((t) => ({ ...t, group: g.id, groupLabel: g.label })));
    this._byId = new Map(this.types.map((t) => [t.id, t]));
  }

  /** id -> type, the table the compile functions take ({ decorTypes }). */
  get decorTypes() {
    return this._byId;
  }

  has(id) {
    return this._byId.has(id);
  }

  /** @returns {DecorType|undefined} */
  get(id) {
    return this._byId.get(id);
  }

  /** Every type id, in file order. */
  ids() {
    return this.types.map((t) => t.id);
  }

  /**
   * Everything the compile reads, as one string: [id, passable, shootThrough, footprint] per type, sorted by id. Two registries with the same
   * text bake every map the same way, so this (hashed) is what a bake cache keys on.
   */
  get collisionText() {
    if (this._collisionText === undefined) {
      const rows = [...this.types].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((t) => [t.id, t.passable, t.shootThrough, footprintRow(t.footprint)]);
      this._collisionText = JSON.stringify(rows);
    }
    return this._collisionText;
  }
}

const footprintRow = (f) => (f.shape === 'ellipse' ? ['ellipse', f.rx, f.ry] : ['rect', f.w, f.h]);

function copyType(t) {
  return {
    id: t.id,
    label: t.label,
    description: t.description,
    color: t.color,
    passable: t.passable,
    shootThrough: t.shootThrough,
    footprint: t.footprint.shape === 'ellipse' ? { shape: 'ellipse', rx: t.footprint.rx, ry: t.footprint.ry } : { shape: 'rect', w: t.footprint.w, h: t.footprint.h },
  };
}

const isSize = (v) => typeof v === 'number' && Number.isFinite(v) && v >= FOOTPRINT_MIN && v <= FOOTPRINT_MAX;

/** The problem with a footprint object, or '' when it is valid. */
function footprintProblem(f) {
  if (!isPlain(f)) return 'expected an object { "shape": "ellipse", "rx", "ry" } or { "shape": "rect", "w", "h" }';
  const range = `a number from ${FOOTPRINT_MIN} to ${FOOTPRINT_MAX}`;
  if (f.shape === 'ellipse') return isSize(f.rx) && isSize(f.ry) ? '' : `an ellipse needs rx and ry (half axes), each ${range}`;
  if (f.shape === 'rect') return isSize(f.w) && isSize(f.h) ? '' : `a rect needs w and h (full size), each ${range}`;
  return `"shape" must be "ellipse" or "rect", got ${JSON.stringify(f.shape)}`;
}

/**
 * Validates a parsed registry file and returns it as a DecorRegistry. Every problem found (up to 8) is listed in the error.
 * Unknown keys anywhere are ignored and never copied. The groups -> types walk is registryParse.js.
 * @param {unknown} json
 * @param {{ source?: string }} [opts] file name for messages
 * @returns {DecorRegistry}
 * @throws {DecorRegistryError} reason 'invalid'
 */
export function parseDecorRegistry(json, { source = DECOR_REGISTRY_FILE } = {}) {
  const groups = parseGroupedRegistry(json, {
    version: DECOR_REGISTRY_VERSION,
    layout: `{ "version": ${DECOR_REGISTRY_VERSION}, "groups": [ { "id", "label", "types": [ { "id", "label", "description", "color", "passable", "shootThrough", "footprint" } ] } ] }`,
    itemsKey: 'types',
    itemShape: '{ id, label, description, color, passable, shootThrough, footprint }',
    examples: { group: 'bush', item: 'hay_bales' },
    fail: (message) => {
      throw new DecorRegistryError(`${source}: ${message}`, { reason: 'invalid', file: source });
    },
    parseItem(t, bad) {
      if (typeof t.description !== 'string' || t.description.trim() === '' || t.description.length > DECOR_DESCRIPTION_MAX) bad(`description: expected one sentence of 1 to ${DECOR_DESCRIPTION_MAX} characters`);
      if (typeof t.color !== 'string' || !COLOR_PATTERN.test(t.color)) bad(`color: expected a base colour like "#5a6741", got ${JSON.stringify(t.color)}`);
      if (typeof t.passable !== 'boolean') bad(`passable: expected true or false, got ${JSON.stringify(t.passable)}`);
      if (typeof t.shootThrough !== 'boolean') bad(`shootThrough: expected true or false, got ${JSON.stringify(t.shootThrough)}`);
      const problem = footprintProblem(t.footprint);
      if (problem) bad(`footprint: ${problem}`);
      // (when a check above failed this value is thrown away, so String() only has to be safe)
      return { description: String(t.description).trim(), color: String(t.color).toLowerCase(), passable: t.passable, shootThrough: t.shootThrough, footprint: t.footprint };
    },
  });
  return new DecorRegistry(groups, source);
}
