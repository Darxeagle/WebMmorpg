// Territory policy: what apply does with a shape that lies (partly) outside the territory, PER SHAPE KIND.
//
// The batch header `territory` is one of
//   (omitted)   the defaults: ground paint (colorZone, road) may overhang the edge ("ignore": a rim of shade that runs
//               over the border is normal), every other kind warns
//   "warn" | "error" | "clip" | "ignore"    that policy for EVERY kind (explicit, so "warn" also warns about ground paint)
//   { "colorZone": "ignore", "polygon": "warn", "zone": "warn", "point": "error", ..., "default": "warn" }
//               the listed kinds as given, every other kind: "default" when given, else the defaults above
//
// Policies: ignore  a partial overhang is not reported (a shape completely outside still is: nothing of it is usable)
//           warn    partly outside = OPS-101, completely outside = OPS-102
//           error   any shape outside = OPS-016 (the batch is rolled back)
//           clip    polygons, zones and colour zones are intersected with the territory before they are created;
//                   roads, rects and grids cannot be cut and are reported as partly outside (warn); a point or a decor object is either in or out (warn)
// A contract-named zone, Spawn or Home completely outside the territory is an error whatever the policy says.

export const POLICY_VALUES = Object.freeze(['ignore', 'warn', 'error', 'clip']);
export const POLICY_KINDS = Object.freeze(['rect', 'polygon', 'grid', 'zone', 'point', 'decor', 'colorZone', 'road']);
const DEFAULTS = Object.freeze({ colorZone: 'ignore', road: 'ignore' });
const FALLBACK = 'warn';

/** Static check of the header value; returns problems as { path, message } (path relative to the batch). */
export function checkPolicyHeader(value) {
  const errors = [];
  if (value === undefined) return errors;
  if (typeof value === 'string') {
    if (!POLICY_VALUES.includes(value)) errors.push({ path: 'territory', message: `expected one of ${POLICY_VALUES.map((v) => JSON.stringify(v)).join(', ')} or an object per shape kind, got ${JSON.stringify(value)}` });
    return errors;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push({ path: 'territory', message: 'expected a policy string (warn, error, clip, ignore) or an object { "<kind>": "<policy>" }' });
    return errors;
  }
  for (const [key, policy] of Object.entries(value)) {
    if (key !== 'default' && !POLICY_KINDS.includes(key)) errors.push({ path: `territory.${key}`, message: `unknown shape kind (use ${POLICY_KINDS.join(', ')} or "default")` });
    else if (!POLICY_VALUES.includes(policy)) errors.push({ path: `territory.${key}`, message: `expected one of ${POLICY_VALUES.map((v) => JSON.stringify(v)).join(', ')}, got ${JSON.stringify(policy)}` });
  }
  return errors;
}

/**
 * The resolved per-kind policy of a batch.
 * @typedef {object} TerritoryPolicy
 * @property {(kind: string) => 'ignore'|'warn'|'error'|'clip'} for the policy of a shape kind (baked obstacles: never checked)
 * @property {(policy: string) => boolean} uses true when any kind has this policy
 * @property {string|Record<string, string>} text what the result reports (stats.territoryPolicy): the header string, "default", or the per-kind map
 */

/**
 * @param {unknown} header the batch header value (undefined / 'default' = the defaults)
 * @returns {TerritoryPolicy}
 */
export function resolvePolicy(header) {
  if (header && typeof header === 'object' && typeof header.for === 'function') return header; // already resolved
  const per = {};
  let text;
  if (typeof header === 'string' && header !== 'default') {
    for (const kind of POLICY_KINDS) per[kind] = header;
    text = header;
  } else if (header && typeof header === 'object') {
    const fallback = header.default;
    for (const kind of POLICY_KINDS) per[kind] = header[kind] ?? fallback ?? DEFAULTS[kind] ?? FALLBACK;
    text = { ...header };
  } else {
    for (const kind of POLICY_KINDS) per[kind] = DEFAULTS[kind] ?? FALLBACK;
    text = 'default';
  }
  return {
    for: (kind) => per[kind] ?? FALLBACK,
    uses: (policy) => POLICY_KINDS.some((k) => per[k] === policy),
    text,
  };
}
