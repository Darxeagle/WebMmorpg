// Small shared helpers of the ops track (no map knowledge).

/** Largest absolute coordinate an op accepts (Clipper works at scale 100: 200000 * 100 stays far inside its range). */
export const COORD_LIMIT = 200000;
/** Safety limits of one batch (a batch beyond these is almost certainly a mistake). */
export const MAX_BATCH_OPS = 500;
export const MAX_BATCH_CREATED = 5000;

/**
 * Fields `shape.set` / `extra` must never write: identity, group membership and every geometry field (they have
 * their own ops, and writing them blindly would corrupt the shape).
 */
export const PROTECTED_FIELDS = Object.freeze(['id', 'groupId', 'points', 'holes', 'x', 'y', 'centerX', 'centerY', 'width', 'height', 'rotationDeg', 'cellSize', 'walls', 'road']);
const PROTECTED_SET = new Set(PROTECTED_FIELDS);
/** A ground colour zone or road: the one place `height` is NOT geometry but the zone's relief in cm (a rect's / grid's `height` is its size). */
const isGroundKind = (kind) => kind === 'colorZone' || kind === 'road';
/** @param {string} key @param {string} [kind] the shape kind the field is written on (when known): `height` is free on ground colour zones and roads */
export const isProtectedField = (key, kind) => PROTECTED_SET.has(key) && !(key === 'height' && isGroundKind(kind));

/** The protected fields minus identity: a change of any of them moves or reshapes the shape. */
const GEOMETRY_FIELDS = new Set(PROTECTED_FIELDS.filter((f) => f !== 'id' && f !== 'groupId'));

/**
 * The entries of an op's ModelDiff that are new or whose geometry changed (the shapes a post-op guard has to look at).
 * @param {import('../doc/diff.js').ModelDiff} diff
 * @returns {import('../doc/diff.js').DiffEntry[]}
 */
export const touchedEntries = (diff) => [...diff.created, ...diff.changed.filter((e) => e.fields.some((f) => GEOMETRY_FIELDS.has(f) && !(f === 'height' && isGroundKind(e.kind))))];

/** @param {unknown} v */
export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Structural equality of JSON values (key order independent). */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

/** Deep copy of a JSON value (never alias caller data into the model). */
export function jsonClone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

/** { rect: 2, zone: 1 } -> "2 rect, 1 zone" (sorted by kind, stable). */
export function describeCounts(counts) {
  return Object.keys(counts)
    .sort()
    .map((k) => `${counts[k]} ${k}`)
    .join(', ');
}

/** Counts of a list of { kind } entries: { kind: n }. */
export function countKinds(list) {
  const out = {};
  for (const e of list) out[e.kind] = (out[e.kind] ?? 0) + 1;
  return out;
}

/** Round to 2 decimals for reporting (never for geometry). */
export const round2 = (n) => Math.round(n * 100) / 100;

/**
 * "99.6%" for a shape that is `inside` (0..1) inside the territory. Rounds DOWN and never prints a figure that
 * contradicts "partly outside": 99.97 percent is ">99.9%", never "100%"; a sliver inside is "<0.1%", never "0%".
 */
export function insidePercent(inside) {
  const p = inside * 100;
  if (p >= 100) return '100%';
  if (p > 99.9) return '>99.9%';
  if (p < 0.1) return '<0.1%';
  const v = Math.floor(p * 10 + 1e-9) / 10;
  return Number.isInteger(v) ? `${v}%` : `${v.toFixed(1)}%`;
}
