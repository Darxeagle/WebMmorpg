// The building builder shared by building.add and settlement.add: a grid house (perimeter walls, a doorway of whole cells in the front row), its floor
// paint, the Interior / Entrance points, an optional NPC home, and the ruin variant.
//
// planBuilding() decides the size (cells, parity, door) once and says what it changed (info OPS-125, hut warning OPS-127); the settlement layout needs
// the footprint BEFORE it knows where the house goes. buildBuilding() creates the shapes at a position with a rotation.
//
// Shapes (all stamped with an inert role): the grid (role building, or ruin), the floor colour zone "<name> Floor" (floor), the points
// "<name> Interior" (HouseInterior, interior) and "<name> Entrance" (HouseEntrance, entrance), and with `home` the "<Npc> Home" point (kind Home).
// Every piece draws its ids from its own stream (ctx.part with group: false), so switching the floor or the entrance off never re-labels the others.

import { homeName, HOME_KIND } from '../../kernel/contract.js';
import { toRegion } from '../../geom/poly.js';
import { CELL, FULL_HOUSE_CELLS, doorCells, minColumns, snapCells, buildingWalls, buildingPoints, footprint, rotationFacing } from '../../geom/building.js';
import { COMPASS, DEG, norm360 } from '../../geom/poly.js';
import { STRUCTURE_CODES as C } from '../codes.structures.js';
import { checkOptional } from '../params.js';

export const DEFAULT_WALL_COLOR_BUILDING = '#8b7d6b';
export const DEFAULT_FLOOR_COLOR = '#7a5230';
export const DEFAULT_DOOR = 75;
export const DEFAULT_SIZE = FULL_HOUSE_CELLS * CELL;
const MIN_ROWS = 3;

/** `floor`: { color } paints it, false leaves it bare. Free-form (false or an object), so it is checked by checkFloor. */
export const floorParam = (what, defaultColor) => ({
  type: 'any',
  description: `${what}: { "color": "#7a5230" } paints it${defaultColor ? ` (default colour ${defaultColor})` : ''}, false ${defaultColor ? 'leaves it unpainted' : '(the default) paints nothing'}.`,
});

/** Static check of a floor value (undefined | false | { color }). */
export const checkFloor = (floor, path, errors) => checkOptional(floor, path, errors, { color: { color: true } }, { trueOk: false });

/** The floor to paint: { color } or null. `dflt`: the colour when the param is absent (null: no floor unless asked). */
export function readFloor(floor, dflt) {
  if (floor === false) return null;
  if (floor === undefined) return dflt ? { color: dflt } : null;
  return { color: floor.color ?? dflt ?? DEFAULT_FLOOR_COLOR };
}

/**
 * Sizes a building: columns and rows (snapped so the door sits in the middle), the door in cells. Throws through ctx.fail when the size cannot hold the door.
 * @param {import('../context.js').OpContext} ctx
 * @param {{ name: string, size?: number, w?: number, h?: number, cellSize?: number, door?: number }} spec
 * @param {string} rel param path for messages
 * @returns {{ name: string, cell: number, door: number, cols: number, rows: number, w: number, h: number, doorWidth: number, hut: boolean }}
 */
export function planBuilding(ctx, spec, rel = 'size') {
  const cell = spec.cellSize ?? CELL;
  if (spec.enterable === false) {
    // a solid block is one rect: any size, no door, no cells
    const w = Math.round(spec.w ?? spec.size ?? DEFAULT_SIZE);
    const h = Math.round(spec.h ?? spec.size ?? DEFAULT_SIZE);
    return { name: spec.name, cell, door: 0, cols: 0, rows: 0, w, h, doorWidth: 0, hut: false };
  }
  const doorWidth = spec.door ?? DEFAULT_DOOR;
  const door = doorCells(doorWidth, cell);
  const askedW = spec.w ?? spec.size ?? DEFAULT_SIZE;
  const askedH = spec.h ?? spec.size ?? DEFAULT_SIZE;
  const minCols = minColumns(door);
  const minRows = MIN_ROWS;
  const reqCols = Math.max(1, Math.round(askedW / cell));
  const reqRows = Math.max(1, Math.round(askedH / cell));
  if (reqCols < minCols || reqRows < minRows) {
    ctx.fail(C.E_BUILDING_FIT, `${rel}: "${spec.name}" is ${askedW} x ${askedH}, too small for a ${doorWidth} door (${door} cells of ${cell}): it needs at least ${minCols} columns (${minCols * cell} units) wide and ${minRows} rows (${minRows * cell}) deep`, {
      hint: `make it at least ${minCols * cell} x ${minRows * cell} (a house of ${DEFAULT_SIZE} x ${DEFAULT_SIZE} always fits), or use a narrower door`,
    });
  }
  const cols = snapCells(askedW, cell, door).n; // the door must sit in the middle: cols - door is even
  const rows = reqRows;
  const w = cols * cell;
  const h = rows * cell;
  const notes = [];
  if (cols !== reqCols) notes.push(`width ${askedW} -> ${w} (${cols} cells, so the door sits in the middle)`);
  else if (Math.abs(w - askedW) > 0.5) notes.push(`width ${askedW} -> ${w} (${cols} cells of ${cell})`);
  if (Math.abs(h - askedH) > 0.5) notes.push(`depth ${askedH} -> ${h} (${rows} cells of ${cell})`);
  if (door * cell !== doorWidth) notes.push(`door ${doorWidth} -> ${door * cell} (${door} cells of ${cell})`);
  if (notes.length > 0) ctx.warn(C.I_BUILDING_SNAPPED, `"${spec.name}": ${notes.join('; ')}`, { level: 'info' });
  if (door * cell < ctx.minCorridor) {
    ctx.warn(C.W_GAP_NARROW, `the door of "${spec.name}" is ${door * cell} wide, narrower than the minimum corridor ${ctx.minCorridor}: built as asked`, { hint: 'use a door of 75 (3 cells of 25) or more' });
  }
  const hut = w < DEFAULT_SIZE || h < DEFAULT_SIZE;
  if (hut) {
    ctx.warn(C.W_HUT, `"${spec.name}" is ${w} x ${h}, smaller than a full house (${DEFAULT_SIZE} x ${DEFAULT_SIZE}): with a ${door * cell} door it is an open hut`, { rank: DEFAULT_SIZE - Math.min(w, h) });
  }
  return { name: spec.name, cell, door, cols, rows, w, h, doorWidth: door * cell, hut };
}

/** Rotation that makes the front of a building at `centre` face `face` (compass word, degrees or a point), or `rot` as it is. Whole degrees in [0, 360). */
export function facingRotation(ctx, { face, rot }, centre, rel = 'face') {
  if (rot !== undefined) return norm360(Math.round(rot));
  if (face === undefined) return rotationFacing(COMPASS.S);
  if (typeof face === 'number') return rotationFacing(face);
  if (typeof face === 'string' && face in COMPASS) return rotationFacing(COMPASS[face]);
  const target = ctx.point(face, rel);
  const dx = target.x - centre.x;
  const dy = target.y - centre.y;
  if (Math.hypot(dx, dy) < 1) return rotationFacing(COMPASS.S);
  return rotationFacing(Math.atan2(dy, dx) / DEG);
}

/**
 * Creates a building: floor, grid (or a solid block), points, home. Call it inside the part that should own the shapes.
 * @param {import('../context.js').OpContext} ctx
 * @param {object} o
 * @param {ReturnType<typeof planBuilding>} o.plan
 * @param {{ x: number, y: number }} o.at centre
 * @param {number} o.rot whole-degree rotation (facingRotation)
 * @param {string} [o.wallColor]
 * @param {{ color: string }|null} o.floor
 * @param {{ interior?: boolean, entrance?: boolean, margin?: number }} [o.points]
 * @param {{ breaches?: number, runCells?: number }|null} [o.ruin]
 * @param {number} [o.ruinSeed]
 * @param {boolean} [o.enterable]
 * @param {{ npc: string, at: 'entrance'|'interior' }|null} [o.home]
 * @param {object} [o.extra]
 */
export function buildBuilding(ctx, o) {
  const { plan } = o;
  const name = plan.name;
  const cx = Math.round(o.at.x);
  const cy = Math.round(o.at.y);
  const rot = o.rot;
  const enterable = o.enterable !== false;
  const wallColor = o.wallColor ?? DEFAULT_WALL_COLOR_BUILDING;
  const role = o.ruin ? 'ruin' : 'building';
  const pts = { interior: true, entrance: true, margin: 30, ...(o.points ?? {}) };
  const out = { name, cx, cy, rot, cols: plan.cols, rows: plan.rows, w: plan.w, h: plan.h, enterable, role, breaches: [], points: {} };
  out.footprint = footprint({ cx, cy, w: plan.w, h: plan.h, rot });

  if (o.floor && enterable) {
    ctx.part('floor', () => ctx.emit.polygons([toRegion(out.footprint)], { as: 'colorZone', name: `${name} Floor`, color: o.floor.color, extra: { role: 'floor' }, rel: 'floor' }), { group: false });
  }
  if (!enterable) {
    ctx.part('body', () => ctx.emit.rect({ cx, cy, w: plan.w, h: plan.h, rot, name, color: wallColor, extra: { ...(o.extra ?? {}), role } }), { group: false });
    return out;
  }
  const rng = o.ruin ? ctx.pinnedRng('ruin', o.ruinSeed, `ruin:${name}`) : null;
  const pattern = buildingWalls({ cols: plan.cols, rows: plan.rows, door: plan.door, ruin: o.ruin ?? null, rng });
  out.breaches = pattern.breaches;
  if (o.ruin && pattern.breaches.length < pattern.asked) {
    ctx.warn(C.I_RUIN, `"${name}": only ${pattern.breaches.length} of ${pattern.asked} ruin breach(es) fit on its three other sides (each breach is at least 3 cells = 75 units)`, { level: 'info' });
  }
  if (o.ruin && (o.ruin.runCells ?? 3) < 3) ctx.warn(C.I_RUIN, `"${name}": ruin breaches are at least 3 cells (75 units) wide: raised from ${o.ruin.runCells}`, { level: 'info' });
  ctx.part('body', () => ctx.emit.grid({ cx, cy, w: plan.w, h: plan.h, cellSize: plan.cell, rot, color: wallColor, name, walls: pattern.walls, extra: { ...(o.extra ?? {}), role } }), { group: false });
  const pos = buildingPoints({ cx, cy, cols: plan.cols, rows: plan.rows, cell: plan.cell, rot, doorCols: pattern.doorCols, margin: pts.margin });
  out.entrance = pos.entrance;
  out.interior = pos.interior;
  out.front = pos.front;
  if (pts.interior) {
    ctx.part('interior', () => ctx.emit.point({ x: pos.interior.x, y: pos.interior.y, name: `${name} Interior`, kind: 'HouseInterior', extra: { role: 'interior' } }), { group: false });
    out.points.interior = `${name} Interior`;
  }
  if (pts.entrance) {
    ctx.part('entrance', () => ctx.emit.point({ x: pos.entrance.x, y: pos.entrance.y, name: `${name} Entrance`, kind: 'HouseEntrance', extra: { role: 'entrance' } }), { group: false });
    out.points.entrance = `${name} Entrance`;
  }
  if (o.home) {
    const spot = o.home.at === 'interior' ? pos.interior : pos.entrance;
    ctx.part('home', () => ctx.emit.point({ x: spot.x, y: spot.y, name: homeName(o.home.npc), kind: HOME_KIND }), { group: false });
    out.points.home = homeName(o.home.npc);
  }
  return out;
}

/** What the agent reads about a placed building. */
export function describeBuilding(b) {
  return {
    name: b.name,
    at: { x: b.cx, y: b.cy },
    size: `${b.w}x${b.h}`,
    rotation: b.rot,
    ...(b.enterable ? { entrance: b.entrance, interior: b.interior, door: b.plan?.doorWidth } : { enterable: false }),
    ...(b.breaches.length > 0 ? { breaches: b.breaches.length } : {}),
    ...(Object.keys(b.points).length > 0 ? { points: b.points } : {}),
  };
}

