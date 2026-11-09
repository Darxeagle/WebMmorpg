// Parameter declarations shared by several ops (schema language of cli/schema.js + `format` markers that the
// static checkers in formats.js / points.js / shapeSpec.js / selectors.js understand).

import { childPath, validateValue } from '../cli/schema.js';
import { COORD_LIMIT } from './util.js';
import { HEX_COLOR, isHexColor } from '../kernel/color.js';
import { checkPoint } from './points.js';
import { MAX_HEIGHT_CM, DEPTH_RANGE, DEFAULT_HEIGHTS_TEXT } from '../kernel/look.js';
import { GROUND_FEATHER_MIN, GROUND_FEATHER_MAX, GROUND_EDGE_MIN, GROUND_EDGE_MAX, GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, GROUND_ORDER_MIN, GROUND_ORDER_MAX } from '../bridge/editorBridge.js';

export const point = (description, extra = {}) => ({ type: 'any', format: 'point', description, ...extra });
export const pathOf = (description, minPoints = 2, extra = {}) => ({ type: 'any', format: 'path', minPoints, description, ...extra });
export const shapeSpec = (description, extra = {}) => ({ type: 'any', format: 'shape', description, ...extra });
export const target = (description, extra = {}) => ({ type: 'any', format: 'target', description, ...extra });
export const smooth = (description = 'true or { tension 0..1 (default 0.5), step 4..1000 (default 30) }: smooth curve through the control points.') => ({ type: 'any', format: 'smooth', description });

/** The painter-order param every creating op takes (checked by the 'order' format, order.js). */
export const order = { type: 'any', format: 'order', description: 'Painter order of the new shapes at creation: "front" (drawn last = on top), "back", an integer index, {"above": <target>} or {"below": <target>} (same array only). It is applied on every re-run; leave it out to keep the feature slot.' };

export const color = (description = 'Hex colour, e.g. "#6f8a45".', extra = {}) => ({ type: 'string', pattern: HEX_COLOR.source, description, ...extra });
export const name = (description = 'Display name.', extra = {}) => ({ type: 'string', maxLength: 120, description, ...extra });

/** A name pattern with {n} filled in (every {n}): "Outcrop {n}" with n = 7 -> "Outcrop 7". */
export const applyName = (pattern, n) => pattern.replaceAll('{n}', String(n));

/** The free-text kind label of an obstacle or a point (no server behaviour for obstacles; the labels with a meaning are "Forest" and "Bushes" on an obstacle polygon, see forest.add and bushes.add). */
export const kindLabel = (description = 'Obstacle kind label.') => ({ type: 'string', minLength: 1, maxLength: 60, description });

/**
 * The `confirmRename` flag of every op that can drop or rename a contract-named zone or point (OPS-013 reads it from the params). `what` completes the sentence:
 * "Allow a re-run to drop or rename <what> that existed before this batch (contract names are locked)."
 */
export const confirmRename = (what = 'a zone/point name') => ({
  type: 'boolean',
  default: false,
  description: `Allow a re-run to drop or rename ${what} that existed before this batch (contract names are locked).`,
});
/**
 * The two OPTIONAL numbers that tune the watercolour edge of a ground colour zone or road (colorZone.add, road.add, road.route, paint.patches / paint.rings, the colorZone
 * template of scatter, shape.set). Left out, the client picks defaults from the zone's colour (the nearest palette colour: query <map> palette lists feather / edge / shade per colour).
 * A range error is the ordinary schema error ("expected number >= 0 and <= 255").
 */
export const groundEdge = {
  feather: { type: 'number', min: GROUND_FEATHER_MIN, max: GROUND_FEATHER_MAX, description: `Optional: how wide the zone's watercolour edge fade is, in px, centred on its outline (half of it outside the polygon, half inside), ${GROUND_FEATHER_MIN} to ${GROUND_FEATHER_MAX} (0 = a crisp edge). Leave it out and the client picks it from the zone's colour (query <map> palette lists the recommended feather per colour).` },
  edge: { type: 'number', min: GROUND_EDGE_MIN, max: GROUND_EDGE_MAX, description: `Optional: strength of the dark pigment pooled along the zone's edge, ${GROUND_EDGE_MIN} to ${GROUND_EDGE_MAX} (about 1 is the strong dark edge of a road, 0.3 a pale one). Leave it out and the client picks it from the zone's colour.` },
};

/**
 * The two OPTIONAL numbers that give a ground colour zone or road relief (the same ops as `groundEdge`). The stored fields are `height` and `order`; because every op already has
 * an `order` PARAMETER (the painter-list slot of the new feature), the op parameter of the zone's paint-order tie-breaker is `zoneOrder`. `shape.set` fields and `extra` use the data names.
 * Paint order of the client / preview / editor: height ascending, then order ascending, then the list position.
 */
export const groundRelief = {
  height: { type: 'number', min: GROUND_HEIGHT_MIN, max: GROUND_HEIGHT_MAX, description: `Optional: relief of the zone in cm, ${GROUND_HEIGHT_MIN} to ${GROUND_HEIGHT_MAX} (default 0). > 0 raises the zone above the ground (a rock field 200-400, a cliff 600-1000: it casts a shadow on the lower ground towards the south-east), < 0 sinks it (a descent, a pit, the sea -150 to -300: shaded inside on the side towards the light). Zones are painted lowest first. Zones with the same colour, feather, edge, height and zoneOrder merge into one watercolour region. Stored as the zone field "height", written to the client file only when non-zero.` },
  zoneOrder: { type: 'integer', min: GROUND_ORDER_MIN, max: GROUND_ORDER_MAX, description: `Optional: paint-order tie-breaker of zones of the SAME height, ${GROUND_ORDER_MIN} to ${GROUND_ORDER_MAX} (default 0; a higher value lies on top). Zones are painted by height, then zoneOrder, then the order they were added. Stored as the zone field "order" (not to be confused with the painter-slot param "order"), written to the client file only when non-zero.` },
};

/** The data field a ground-zone op parameter is stored as (`zoneOrder` -> `order`; the others keep their name). */
export const groundFieldOf = (param) => (param === 'zoneOrder' ? 'order' : param);

const GROUND_FIELD_SPECS = { feather: groundEdge.feather, edge: groundEdge.edge, height: groundRelief.height, order: groundRelief.zoneOrder };

/** What is wrong with a `feather` / `edge` / `height` / `order` value (a number in range; `order` an integer), or null when it is fine: the one message every runtime path uses (emit, shape.set, extra). */
export function groundEdgeProblem(key, value) {
  const spec = GROUND_FIELD_SPECS[key];
  const kind = spec.type === 'integer' ? 'an integer' : 'a number';
  if (typeof value === 'number' && Number.isFinite(value) && (spec.type !== 'integer' || Number.isInteger(value)) && value >= spec.min && value <= spec.max) return null;
  return `expected ${kind} from ${spec.min} to ${spec.max}${key === 'feather' ? ' (px)' : key === 'height' ? ' (cm)' : ''}, got ${JSON.stringify(value)}`;
}

export const extra = {
  type: 'object',
  description: 'Extra inert fields copied onto every created shape (e.g. { "tags": ["camp"] }). id, groupId and geometry fields are not allowed.',
};

/** The three obstacle flags of rect.add, polygon.add and grid.add (doc/shapes.js OBSTACLE_FLAGS): only true is stored. */
export const obstacleFlags = {
  invisible: { type: 'boolean', description: 'true: the obstacle is never drawn: it is left out of the client file, kept in the server file, where it stops walking and shots as any obstacle does (unless it is also passable / shootThrough). Use it for a barrier over water or an invisible edge.' },
  passable: { type: 'boolean', description: 'true: you can walk through the obstacle. It is left out of the navmesh (the walkable area), so movement and every reachability check ignore it; it is still drawn and still stops shots and sight unless it is also shootThrough.' },
  shootThrough: { type: 'boolean', description: 'true: shots and sight pass the obstacle (a fence, a water barrier). It is left out of the line-of-sight layer of the server file; it is still drawn and still stops walking unless it is also passable.' },
};

/**
 * The drawn-look fields of an obstacle in the parchment look (kernel/look.js): `heightCm` (the height of the mass in centimetres; leave it out and the client gives the
 * kind its own default height: Building 500, Wall 350, Fence 120, Rock 400, Cliff 600), `depthCm` (a Hole only: the level of its floor measured up from the ground, 0 = ground, negative = a pit) and `drawnOnly`
 * (a picture that blocks nothing: stores passable + shootThrough). The ops write a field ONLY when the author gives it. The runtime check is lookFlagsOf (lookFlags.js, OPS-190 / OPS-191).
 */
export const obstacleLook = {
  heightCm: { type: 'integer', min: 1, max: MAX_HEIGHT_CM, description: `Height of the drawn mass in whole centimetres, 1 to ${MAX_HEIGHT_CM} (a 6 m house is 600). Leave it out to get the default height of the kind (${DEFAULT_HEIGHTS_TEXT}). Not for a Hole.` },
  depthCm: { type: 'integer', min: DEPTH_RANGE.min, max: DEPTH_RANGE.max, description: `Hole only (kind "Hole"): the level of the floor of the cut-out above the ground in whole centimetres, ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max} (0 = at ground level, +200 = a floor 2 m above it, negative = a pit). Use hole.add.` },
  drawnOnly: { type: 'boolean', description: 'true: a picture that blocks nothing: stores passable: true AND shootThrough: true, so nobody walks into it and shots pass, but the client draws it (a roof over a collision grid, a hill). Cannot be combined with passable: false, shootThrough: false or invisible: true (OPS-191).' },
};

/** obstacleLook without the Hole-only depth: for the ops that make masses (walls, fences, rooms, corridors, grids). */
export const massLook = { heightCm: obstacleLook.heightCm, drawnOnly: obstacleLook.drawnOnly };

/** The two ways to give a centre: "at" (point or @alias) or both "cx" and "cy". */
export const centre = {
  at: point('Centre as a point: [x, y], {x, y}, "@name" (e.g. "@Spawn", "@Camp A.centroid") or a selector object (instead of cx, cy).'),
  cx: { type: 'number', min: -COORD_LIMIT, max: COORD_LIMIT, description: 'Centre x in world units.' },
  cy: { type: 'number', min: -COORD_LIMIT, max: COORD_LIMIT, description: 'Centre y in world units.' },
};

/**
 * Static check: exactly one of `at` / (`cx` + `cy`); with `optional` the centre may be absent altogether (an op that takes it from a given outline), but never half-given
 * or given twice.
 */
export function checkCentre(p, path, errors, { optional = false } = {}) {
  const hasAt = p.at !== undefined;
  const hasXY = p.cx !== undefined || p.cy !== undefined;
  if (hasAt && hasXY) errors.push({ path, message: 'give either "at" or "cx"+"cy", not both' });
  else if (optional) {
    if (!hasAt && (p.cx === undefined) !== (p.cy === undefined)) errors.push({ path, message: '"cx" and "cy" go together (or use "at")' });
  } else if (!hasAt && (p.cx === undefined || p.cy === undefined)) errors.push({ path, message: 'the centre is missing: give "at" or both "cx" and "cy"' });
}

/**
 * Static check: exactly one of `keys` is given in `obj` (not undefined). Pushes "give exactly one of \"a\", \"b\" (got none | got a + b)" -- or, with `what`, "give exactly one <what> (a, b), got ..." --
 * and returns the keys that were given, so the caller can go on with the single one.
 * @param {Record<string, unknown>} obj
 * @param {string[]} keys
 * @param {string} path
 * @param {{ path: string, message: string }[]} errors
 * @param {{ what?: string, explain?: string }} [opts] `what`: names the thing chosen ("position key"); `explain`: appended after a colon
 * @returns {string[]}
 */
export function exactlyOne(obj, keys, path, errors, { what, explain } = {}) {
  const given = keys.filter((k) => obj[k] !== undefined);
  if (given.length !== 1) {
    const got = given.length === 0 ? 'none' : given.join(' + ');
    const head = what ? `give exactly one ${what} (${keys.join(', ')}), got ${got}` : `give exactly one of ${keys.map((k) => `"${k}"`).join(', ')} (got ${got})`;
    errors.push({ path, message: explain ? `${head}: ${explain}` : head });
  }
  return given;
}

// ---- options that are `false` or an object -----------------------------------------------------------------------------------------

/**
 * Resolves an option that is `false` (off), `true` / absent (the defaults) or an object (the defaults overlaid).
 * @param {unknown} value
 * @param {object} defaults
 * @returns {object|null} null = off
 */
export function optional(value, defaults) {
  if (value === false || value === null) return null;
  if (value === undefined || value === true) return { ...defaults };
  return { ...defaults, ...value };
}

/**
 * Static check of an option that is `false`, absent, `true` (only with `trueOk`) or an object with known fields.
 * `fields`: name -> { min, max, integer } a number | { color: true } | { string: true } a name of 1 to 120 characters | { point: true } | { schema } validated with the schema language.
 * @param {unknown} value
 * @param {string} path
 * @param {{ path: string, message: string }[]} errors
 * @param {Record<string, { min?: number, max?: number, integer?: boolean, color?: boolean, string?: boolean, point?: boolean, schema?: object }>} fields
 * @param {{ trueOk?: boolean }} [opts]
 */
export function checkOptional(value, path, errors, fields, { trueOk = true } = {}) {
  if (value === undefined || value === false || (trueOk && value === true)) return;
  const names = Object.keys(fields);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push({ path, message: `expected false${trueOk ? ', true' : ''} or an object { ${names.join(', ')} }` });
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    const spec = fields[key];
    const here = childPath(path, key);
    if (!spec) {
      errors.push({ path: here, message: `unknown property (use ${names.join(', ')})` });
    } else if (spec.color) {
      if (!isHexColor(v)) errors.push({ path: here, message: 'expected a hex colour such as "#3f7fb0"' });
    } else if (spec.string) {
      if (!(typeof v === 'string' && v.length >= 1 && v.length <= 120)) errors.push({ path: here, message: 'expected a name (1 to 120 characters)' });
    } else if (spec.point) checkPoint(v, here, errors);
    else if (spec.schema) errors.push(...validateValue(spec.schema, v, here).errors);
    else if (!Number.isFinite(v) || (spec.integer && !Number.isInteger(v)) || (spec.min !== undefined && v < spec.min) || (spec.max !== undefined && v > spec.max)) {
      errors.push({ path: here, message: `expected a ${spec.integer ? 'whole ' : ''}number from ${spec.min ?? '-inf'} to ${spec.max ?? 'inf'}, got ${JSON.stringify(v)}` });
    }
  }
}

/**
 * Runtime: the centre of an op / shape spec that took `centre` params.
 * @param {import('./context.js').OpContext} ctx
 * @param {{ at?: unknown, cx?: number, cy?: number }} p
 * @param {string} [rel] path used in errors about `at` (default 'at')
 */
export function readCentre(ctx, p, rel = 'at') {
  return p.at !== undefined ? ctx.point(p.at, rel) : { x: p.cx, y: p.cy };
}

export { childPath };
