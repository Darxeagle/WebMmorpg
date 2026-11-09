// Deterministic ids. The editor's MapModel.add* (and core bakeObstacles) call `crypto.randomUUID()` directly,
// so ids of new shapes are random by default. To make an operation replayable (same input => same bytes) the
// ops track runs each operation inside withSeededIds(), which temporarily shadows crypto.randomUUID with a
// seeded factory for the duration of ONE synchronous call.

import { mulberry32, seedFromString } from '../kernel/rng.js';
import { sha256Hex } from '../kernel/hash.js';

function formatUuid(hex32) {
  // RFC 4122 v4 layout: version nibble 4, variant nibble 8..b
  const variant = ((parseInt(hex32[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-4${hex32.slice(13, 16)}-${variant}${hex32.slice(17, 20)}-${hex32.slice(20, 32)}`;
}

/**
 * UUID-shaped id derived from a string (sha256), for derived data that must be content-addressed
 * (baked obstacles). Same string => same id.
 * @param {string} str
 * @returns {string}
 */
export function uuidFromString(str) {
  return formatUuid(sha256Hex(str).slice(0, 32));
}

/**
 * A seeded UUID-v4-shaped id factory. Never returns an id that is in `taken` or that it produced before
 * (it adds every id it produces to `taken`).
 * @param {number|string} seed
 * @param {Set<string>} taken
 * @returns {() => string}
 */
export function makeIdFactory(seed, taken) {
  const rng = mulberry32(typeof seed === 'string' ? seedFromString(seed) : seed);
  const word = () => Math.floor(rng() * 4294967296).toString(16).padStart(8, '0');
  return () => {
    for (;;) {
      const id = formatUuid(word() + word() + word() + word());
      if (!taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
  };
}

/** Every shape/group id present in a MapModel (all arrays + groups), for the collision guard. @returns {Set<string>} */
export function collectIds(model) {
  const ids = new Set();
  for (const key of ['obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'decor', 'colorZones', 'bakedObstacles', 'groups']) {
    for (const item of model[key] ?? []) if (item && typeof item.id === 'string') ids.add(item.id);
  }
  return ids;
}

/**
 * The id of the group of feature `tag`: content-addressed from the tag in its OWN namespace ("feature-group:"), so it can
 * never be the id a seeded shape draws from the `ids:<scope>` stream (that stream used to hand out the group id as one
 * more draw, which collided with a shape id when a feature went from n to n+1 pieces). Never returns an id in `taken`.
 * @param {string} tag the feature tag (the op's `as`)
 * @param {Set<string>} taken ids that exist (or are reserved) already
 * @returns {string}
 */
export function featureGroupId(tag, taken) {
  for (let n = 0; ; n++) {
    const id = uuidFromString(n === 0 ? `feature-group:${tag}` : `feature-group:${tag}:${n}`);
    if (!taken.has(id)) return id;
  }
}

/**
 * Ids that more than one object of the map carries (shapes of every array and groups), with who holds them.
 * An empty map means the id invariant holds.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {Map<string, { kind: string, name: string }[]>} only ids with 2+ owners
 */
export function duplicateIds(model) {
  const owners = new Map();
  const add = (id, kind, name) => {
    if (typeof id !== 'string') return;
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push({ kind, name: typeof name === 'string' ? name : '' });
  };
  const arrays = [['obstacleRects', 'rect'], ['obstaclePolygons', 'polygon'], ['grids', 'grid'], ['zones', 'zone'], ['points', 'point'], ['decor', 'decor'], ['bakedObstacles', 'bakedObstacle']];
  for (const [key, kind] of arrays) for (const s of model[key] ?? []) add(s?.id, kind, s?.name);
  for (const s of model.colorZones ?? []) add(s?.id, s?.road ? 'road' : 'colorZone', s?.name);
  for (const g of model.groups ?? []) add(g?.id, 'group', g?.name);
  for (const [id, list] of [...owners]) if (list.length < 2) owners.delete(id);
  return owners;
}

/**
 * Runs the SYNCHRONOUS callback with `crypto.randomUUID` replaced by a seeded factory; restores the original
 * (also when `fn` throws, also if it was already shadowed by an outer withSeededIds). Ids already in `taken`
 * (pass collectIds(model)) are never produced, so a seeded id can never collide with an existing shape.
 *
 * The shadow is process-global while `fn` runs; that is safe because `fn` is synchronous and Node is
 * single-threaded. A callback that returns a Promise is a bug and throws (the shadow would otherwise leak
 * into unrelated async work).
 * @template T
 * @param {number|string} seed same seed + same sequence of calls => same ids
 * @param {() => T} fn
 * @param {{ taken?: Iterable<string>, live?: Set<string> }} [opts]
 *   taken: ids to avoid (copied). live: a Set used AS IT IS (not copied) and appended to with every id produced; nested
 *   scopes of one op share it (OpContext.part), so an id made inside a part can never be made again by the op's own stream.
 * @returns {T}
 */
export function withSeededIds(seed, fn, { taken, live } = {}) {
  const crypto = globalThis.crypto;
  if (!crypto || typeof crypto.randomUUID !== 'function') throw new Error('crypto.randomUUID is not available in this runtime');
  const factory = makeIdFactory(seed, live ?? new Set(taken ?? []));
  const previous = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', { value: factory, configurable: true, writable: true, enumerable: false });
  try {
    const result = fn();
    if (result && typeof result.then === 'function') throw new TypeError('withSeededIds: the callback must be synchronous');
    return result;
  } finally {
    if (previous) Object.defineProperty(crypto, 'randomUUID', previous);
    else delete crypto.randomUUID;
  }
}
