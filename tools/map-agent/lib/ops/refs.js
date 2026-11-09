// Alias table and reference syntax.
//
//   "@name"             all shapes `name` stands for
//   "@name.centroid"    a point: the mean of the shapes' reference points (their centre / centroid / position)
//   "@name.bounds"      { minX, minY, maxX, maxY } of all the shapes
//   "@name.outline"     the outline(s) of the shapes as a ShapeSpec region
//   "@name.<role>"      only the shapes whose inert `role` field is that role ("@ashen.entrance", "@ashen.gates"): roles.js
//                       (the property of a role is its word, or the word plus "s"); as a point / bounds / shape like the others
//
// Resolution order of `name` (the first that matches wins; lib/ops/context.js does the lookup against the CURRENT model):
//   1. an alias defined by an earlier op of THIS batch (`as`)
//   2. the persisted feature tag of an earlier apply (the group's genTag)
//   3. the exact name of a zone or a point of the map: "@Spawn", "@Elder Maren Home", "@Camp A.centroid"
//      (several matches, e.g. a zone and a point with the same name, are ambiguous: OPS-021)
// else OPS-002. This module is pure data + parsing.
//
// The property is split off only when the reference ENDS with ".centroid", ".bounds", ".outline" or a role word (roles.js); a
// name may contain spaces and dots otherwise ("@St. Mary's Gate" is a name). A name that really ends in a role word ("@Old.gate")
// still resolves: the context retries the whole text as a name when the shorter name is unknown.

import { roleOfWord, ROLE_WORDS } from './roles.js';

export const REF_PROPS = Object.freeze(['centroid', 'bounds', 'outline']);

/** Valid `as` names: letters/digits/_/- (no dot: the dot separates the property in a reference). */
export const AS_PATTERN = '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$';

/**
 * Parses "@name" / "@name.prop" / "@name.<role>".
 * @param {unknown} value
 * @returns {{ name: string, prop: string|null, role?: string }|null} null when `value` is not a reference string; `role` (the singular role word) only for a role property
 */
export function parseRef(value) {
  if (typeof value !== 'string' || !value.startsWith('@')) return null;
  const body = value.slice(1);
  for (const prop of REF_PROPS) {
    if (body.length > prop.length + 1 && body.endsWith(`.${prop}`)) return { name: body.slice(0, -(prop.length + 1)), prop };
  }
  const dot = body.lastIndexOf('.');
  if (dot > 0 && dot < body.length - 1) {
    const role = roleOfWord(body.slice(dot + 1));
    if (role) return { name: body.slice(0, dot), prop: body.slice(dot + 1), role };
  }
  return { name: body, prop: null };
}

/** `@alias.word` where alias is a plain alias and word is no known property: almost certainly a typo of a property. */
const PROP_TYPO = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.([A-Za-z]+)$/;

/** Why a reference string is malformed, or null when it is fine. Whether the name exists is decided when the op runs. @param {string} value */
export function refProblem(value) {
  const ref = parseRef(value);
  if (!ref) return 'a reference starts with @';
  if (ref.name.trim() === '') return 'a reference needs a name after @ (an alias, a feature tag, or the exact name of a zone or point)';
  if (ref.name !== ref.name.trim()) return `the name in "${value}" has leading or trailing spaces (names are matched exactly)`;
  const typo = ref.prop === null ? PROP_TYPO.exec(ref.name) : null;
  if (typo && !REF_PROPS.includes(typo[2])) {
    return `unknown property "${typo[2]}" (use ${REF_PROPS.join(', ')}, or a role word such as ${ROLE_WORDS.slice(0, 6).join(', ')}); a zone or point whose name really contains ".${typo[2]}" is reached with a selector such as {"kind":"zone","name":"..."}`;
  }
  return null;
}

/** In-batch aliases: name -> ids of the shapes (resolved lazily against the live model). */
export class AliasTable {
  constructor() {
    /** @type {Map<string, string[]>} */
    this.map = new Map();
    /** @type {Set<string>} aliases that are the tag of a feature a creating op made: they stand for the feature's whole subtree */
    this.features = new Set();
  }
  /** @param {string} name @param {string[]} ids @param {{ feature?: boolean }} [opts] feature: the alias is the tag of a feature (its subtree follows the ids) */
  define(name, ids, { feature = false } = {}) {
    this.map.set(name, [...ids]);
    if (feature) this.features.add(name);
    else this.features.delete(name);
  }
  has(name) {
    return this.map.has(name);
  }
  /** True when the alias is the tag of a feature made by a creating op of this batch. */
  isFeature(name) {
    return this.features.has(name);
  }
  /** @returns {string[]|undefined} */
  ids(name) {
    return this.map.get(name);
  }
  names() {
    return [...this.map.keys()];
  }
}
