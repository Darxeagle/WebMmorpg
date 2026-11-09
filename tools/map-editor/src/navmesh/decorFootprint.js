import { ensureClockwise } from './geometry.js';
import { DecorRegistryError, DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../model/decorRegistry.js';

// What a decor instance does to the ground: its FOOTPRINT polygon, and whether that polygon blocks movement and/or sight.
// The footprint belongs to the TYPE (shared/maps/decor_registry.json, see model/decorRegistry.js), the instance only scales it.
// obstacleUnion.js feeds these polygons to the movement and the sight collectors; they are never drawn as walls.

/** An ellipse whose longer half axis (after scaling) is below this becomes an 8-gon, a bigger one a 12-gon. */
export const SMALL_FOOTPRINT = 20;

/**
 * The registry type of a decor instance. A map with decor can only be compiled against a registry, and a type the registry lacks is an
 * error as well: a silent empty footprint would bake a wrong navmesh.
 * @param {{ id?: string, type?: string }} decor
 * @param {Map<string, import('../model/decorRegistry.js').DecorType>|undefined} decorTypes id -> type (DecorRegistry.decorTypes)
 * @returns {import('../model/decorRegistry.js').DecorType}
 * @throws {DecorRegistryError} reason 'missing' (no table given) or 'unknown_type'
 */
export function decorTypeOf(decor, decorTypes) {
  if (!decorTypes) {
    throw new DecorRegistryError('the map has decor, so compiling it needs the decor registry (shared/maps/decor_registry.json); none was given', { reason: 'missing' });
  }
  const type = decorTypes.get(decor.type);
  if (!type) {
    throw new DecorRegistryError(`decor ${decor.id ?? '?'} has the type ${JSON.stringify(decor.type)}, which is not in the decor registry`, { reason: 'unknown_type', type: decor.type });
  }
  return type;
}

/**
 * The flags that count for an instance: its own explicit boolean, else the default of its type.
 * @param {{ passable?: unknown, shootThrough?: unknown }} decor
 * @param {{ passable: boolean, shootThrough: boolean }} type
 * @returns {{ passable: boolean, shootThrough: boolean }}
 */
export function effectiveDecorFlags(decor, type) {
  return {
    passable: typeof decor.passable === 'boolean' ? decor.passable : type.passable,
    shootThrough: typeof decor.shootThrough === 'boolean' ? decor.shootThrough : type.shootThrough,
  };
}

/**
 * Refuses an instance the compile cannot bake correctly. A position that is not a finite number would make a polygon with NaN corners that the union drops without a word
 * (no hole, no error), a text or null position would land somewhere else, and a scale outside DECOR_SCALE_MIN..DECOR_SCALE_MAX multiplies the footprint with it (1000 walls off
 * the map). Only the compile path (decorFootprintsWhere) asks: drawing and picking (decorFootprintPolygon) stay tolerant, so a hand-edited file never blanks the editor.
 * @param {{ id?: string, type?: string, x?: unknown, y?: unknown, scale?: unknown }} decor
 * @throws {DecorRegistryError} reason 'bad_decor'
 */
export function assertDecorUsable(decor) {
  const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));
  const who = `decor ${decor.id ?? '?'} (type ${JSON.stringify(decor.type)})`;
  for (const axis of ['x', 'y']) {
    const v = decor[axis];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new DecorRegistryError(`${who} has ${axis} = ${show(v)}, which is not a finite number, so its footprint cannot be compiled; fix its position or delete it`, { reason: 'bad_decor', type: decor.type });
    }
  }
  if (decor.scale !== undefined && !(typeof decor.scale === 'number' && decor.scale >= DECOR_SCALE_MIN && decor.scale <= DECOR_SCALE_MAX)) {
    throw new DecorRegistryError(`${who} has scale ${show(decor.scale)}, outside ${DECOR_SCALE_MIN} to ${DECOR_SCALE_MAX}, so its footprint cannot be compiled; fix the scale or delete it`, { reason: 'bad_decor', type: decor.type });
  }
}

/** The `scale` of an instance as a positive number (1 when it has none). */
export const decorScale = (decor) => (typeof decor.scale === 'number' && Number.isFinite(decor.scale) && decor.scale > 0 ? decor.scale : 1);

/**
 * The footprint of an instance as a polygon around (x, y), the foot point, wound like every other obstacle (clockwise on screen):
 * an ellipse becomes the regular polygon circumscribed around it (8 sides while its longer half axis, scaled, is below SMALL_FOOTPRINT, else 12;
 * one edge touches each axis end, so the polygon is never smaller than the ellipse), a rect its four corners. The instance `scale` multiplies the type's size.
 * @param {{ x: number, y: number, scale?: number }} decor
 * @param {import('../model/decorRegistry.js').DecorFootprint} footprint
 * @returns {{ x: number, y: number }[]}
 */
export function decorFootprintPolygon(decor, footprint) {
  const k = decorScale(decor);
  if (footprint.shape === 'rect') {
    const hw = (footprint.w * k) / 2;
    const hh = (footprint.h * k) / 2;
    return ensureClockwise([
      { x: decor.x - hw, y: decor.y - hh },
      { x: decor.x + hw, y: decor.y - hh },
      { x: decor.x + hw, y: decor.y + hh },
      { x: decor.x - hw, y: decor.y + hh },
    ]);
  }
  const rx = footprint.rx * k;
  const ry = footprint.ry * k;
  const sides = Math.max(rx, ry) < SMALL_FOOTPRINT ? 8 : 12;
  // the edges are tangent to the ellipse at the angles 2*pi*i/sides, so the vertices sit at the half steps, pushed out by 1 / cos(pi / sides)
  const reach = 1 / Math.cos(Math.PI / sides);
  const points = [];
  for (let i = 0; i < sides; i++) {
    const angle = ((i + 0.5) * 2 * Math.PI) / sides;
    points.push({ x: decor.x + Math.cos(angle) * rx * reach, y: decor.y + Math.sin(angle) * ry * reach });
  }
  return ensureClockwise(points);
}

/**
 * The footprint polygons of the decor of a map whose effective flag `flag` ('passable' | 'shootThrough') is exactly `value`, in array order.
 * Resolves every instance against the registry first, so an unknown type or a missing registry throws even when nothing matches, and refuses an instance
 * with a position or scale that cannot be compiled (assertDecorUsable).
 * @param {{ decor?: object[] }} mapModel
 * @param {Map<string, import('../model/decorRegistry.js').DecorType>|undefined} decorTypes
 * @param {'passable'|'shootThrough'} flag
 * @param {boolean} value
 */
export function decorFootprintsWhere(mapModel, decorTypes, flag, value) {
  const out = [];
  for (const decor of mapModel.decor ?? []) {
    const type = decorTypeOf(decor, decorTypes);
    assertDecorUsable(decor);
    if (effectiveDecorFlags(decor, type)[flag] === value) out.push(decorFootprintPolygon(decor, type.footprint));
  }
  return out;
}
