// house.road: a road from the door of a building (made by house.add) to the nearest road or road area. The road is routed like road.route (around the obstacles above it in the
// batch), painted as the 3-tone road stack (shoulder with the ink rim, body and core without), and it is a CHILD feature of the building: the engine hangs it under the building
// the `from` names (OpDef.autoParent), so moving or removing the building's feature tree takes the road along.
//
// The doorstep is read from the walls of the building: house.add stores `entranceX` / `entranceY` (the middle of the outer end of the entrance) and `entranceNX` / `entranceNY` (the
// unit vector the entrance looks along) on them.

import { buildRoute, DEFAULT_MARGIN } from './route.js';
import { ROAD_STACK } from './roadArea.js';
import { nearestOnPath, distToPolygon } from '../../geom/nearest.js';
import { OPS_CODES } from '../codes.js';
import { DOOR_ROAD_REACH } from '../../kernel/limits.js';

export const HOUSE_ROAD_WIDTH = 60;
/** How far in front of the doorstep the road starts (it begins on the porch). */
const START_OFFSET = 14;

/** The building named by `from` (a string: a house.add feature or name): { x, y, nx, ny, name } of its doorstep; `from` a point: that point itself (no building, no parent). */
function doorstepOf(ctx, from) {
  if (typeof from !== 'string') {
    const pt = ctx.point(from, 'from');
    return { x: pt.x, y: pt.y, nx: 0, ny: 0, name: 'Door', building: false };
  }
  const shapes = ctx.select(from, 'from', { allowEmpty: false });
  const body = shapes.find((s) => s.raw && s.raw.role === 'house' && Number.isFinite(s.raw.entranceX) && Number.isFinite(s.raw.entranceY));
  if (!body) {
    ctx.fail(OPS_CODES.E_PARAM, `from: ${JSON.stringify(from)} names no building made by house.add (a polygon with role "house" and a doorstep)`, {
      hint: 'give the "as" of a house.add op ("@house-1") or its name; a building made by an older version of house.add has no doorstep: re-run its op',
    });
  }
  const nx = Number.isFinite(body.raw.entranceNX) ? body.raw.entranceNX : 0;
  const ny = Number.isFinite(body.raw.entranceNY) ? body.raw.entranceNY : 1;
  return { x: body.raw.entranceX, y: body.raw.entranceY, nx, ny, name: body.raw.name ?? 'Building', building: true };
}

/** The nearest road centre line or road area to `start`: { x, y, name, gap } (the point to run the new road into), or null. */
function nearestRoad(ctx, start) {
  let best = null;
  const offer = (cand) => {
    if (best === null || cand.gap < best.gap) best = cand;
  };
  ctx.model.colorZones.forEach((z, i) => {
    if (z.road && Array.isArray(z.road.path) && z.road.path.length >= 2) {
      const hit = nearestOnPath(start, z.road.path);
      offer({ x: hit.x, y: hit.y, name: z.name ?? `road #${i}`, gap: Math.max(0, hit.d - (Number(z.road.width) || 0) / 2) });
    } else if (z.role === 'road-area' && Array.isArray(z.points) && z.points.length >= 3) {
      const gap = distToPolygon(start, z.points);
      const hit = nearestOnPath(start, z.points, true);
      const cx = z.points.reduce((n, q) => n + q.x, 0) / z.points.length;
      const cy = z.points.reduce((n, q) => n + q.y, 0) / z.points.length;
      const len = Math.hypot(cx - hit.x, cy - hit.y) || 1;
      offer({ x: hit.x + ((cx - hit.x) / len) * 24, y: hit.y + ((cy - hit.y) / len) * 24, name: z.name ?? `road area #${i}`, gap });      // a little inside the area, where it is paved
    }
  });
  return best;
}

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of house.road
 * @returns {{ summary: string, details: object }}
 */
export function buildHouseRoad(ctx, p) {
  const door = doorstepOf(ctx, p.from);
  const start = { x: Math.round(door.x + door.nx * START_OFFSET), y: Math.round(door.y + door.ny * START_OFFSET) };
  let target;
  let toName = null;
  if (p.to !== undefined) {
    target = ctx.point(p.to, 'to');
  } else {
    const found = nearestRoad(ctx, start);
    if (found === null) ctx.fail(OPS_CODES.E_PARAM, 'there is no road or road area on the map to lead to', { hint: 'make the roads above this op in the batch, or give "to" (a point)' });
    const reach = p.reach ?? DOOR_ROAD_REACH;
    if (found.gap > reach) {
      ctx.fail(OPS_CODES.E_PARAM, `the nearest road (${JSON.stringify(found.name)}) is ${Math.round(found.gap)} units from the doorstep, over the reach of ${reach}: a road that long is out of proportion, the door needs none`, {
        hint: 'leave the building without a road (road.entrance_unreached does not ask for one that far), raise "reach", or give "to"',
      });
    }
    if (found.gap <= 20) ctx.fail(OPS_CODES.E_PARAM, `the doorstep already touches ${JSON.stringify(found.name)} (${Math.round(found.gap)} units): no road is needed`);
    target = { x: Math.round(found.x), y: Math.round(found.y) };
    toName = found.name;
  }
  const width = p.width ?? HOUSE_ROAD_WIDTH;
  const name = p.name ?? `${door.name} Road`;
  const route = (layer, part) => {
    const w = Math.max(10, Math.round(width * (1 - 2 * layer.share)));
    const run = () => buildRoute(ctx, {
      from: [start.x, start.y], to: [Math.round(target.x), Math.round(target.y)], via: p.via, width: w, color: layer.color, feather: layer.feather, edge: layer.edge,
      name: name + layer.suffix, margin: p.margin ?? 20, smooth: true, thin: p.thin ?? 1.5, extra: { ...p.extra, role: 'house-road' },
    });
    return part ? ctx.part(part, run) : run();
  };
  const first = route(ROAD_STACK[0], null);
  for (const layer of ROAD_STACK.slice(1)) route(layer, layer.part);
  return {
    summary: `road from "${door.name}" doorstep (${Math.round(door.x)},${Math.round(door.y)}) to ${toName ? `${JSON.stringify(toName)} ` : ''}(${Math.round(target.x)},${Math.round(target.y)}): ${first.summary}`,
    details: { from: { x: Math.round(door.x), y: Math.round(door.y) }, to: { x: Math.round(target.x), y: Math.round(target.y) }, ...(toName ? { road: toName } : {}), width, route: first.details },
  };
}

export { DEFAULT_MARGIN };
