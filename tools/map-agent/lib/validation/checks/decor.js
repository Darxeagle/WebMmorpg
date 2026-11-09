// decor.*: billboard props (bushes, haystacks, signs ...). Their type is checked against the public decor registry (lib/decor/registry.js; MapContext.decorRegistry),
// and their footprints are part of the compiled map: what stops walking is in the navmesh, what stops shots is in the sight layer, so the reachability, gap and
// corridor checks already see them (ctx.blockers / ctx.movementUnion). The checks here are the ones only a prop can need: where it stands.
//
// The data shape of a decor object (type, scale, flip) is schema.decor (checks/schema.js); outside the territory is terr.decor_outside (checks/terr.js).

import { pointInPolygon, unionPolygons, groundPaintOrder } from '../../bridge/editorBridge.js';
import { makeFinding, q } from '../report.js';
import { subjectOf } from './util.js';
import { parseColor } from '../../kernel/color.js';
import { pointInEx, indexEx } from '../../geom/region.js';
import { suggestDecorTypes, listTypeIds } from '../../decor/registry.js';
import { SPAWN_NAME } from '../../kernel/contract.js';
import { distanceToBoundary } from '../../geom/poly.js';

/** The tint the client can reach is the colour divided by the base colour per channel, clamped to this range (10_contract.md section 5). */
const TINT_MIN = 0.5;
const TINT_MAX = 1.99;
/** A prop that stops walking closer than this to a point (edge of the footprint to the point) is on top of it. */
const POINT_CLEARANCE = 30;
/** The obstacle kinds that are water (barrier.add and the lake / river ops lay them). */
const WATER_KIND = /^(water|deep)$/i;
/** The `role` of the colour zones that water ops (lake.add, river.add) paint as water. */
const WATER_ROLES = ['water', 'deep'];

const decorLabel = (d, index) => `decor ${d.name ? q(d.name) : `#${index}`} (${d.type})`;
const at = (d) => ({ x: d.x, y: d.y });
const usable = (d) => d && Number.isFinite(d.x) && Number.isFinite(d.y);

/** [{ d, index, type, view }] of the decor of the context whose type the registry knows (the registry may be missing: then none); `view` is its shape view (with the footprint). */
function typed(ctx) {
  const registry = ctx.decorRegistry;
  if (!registry) return [];
  const views = new Map(ctx.shapes.filter((s) => s.kind === 'decor').map((s) => [s.id, s]));
  return ctx.model.decor.flatMap((d, index) => (usable(d) && registry.has(d.type) ? [{ d, index, type: registry.get(d.type), view: views.get(d.id) }] : []));
}

export const checks = [
  {
    // every type must be an id of the registry; the compile fails for an unknown one (compile.throws says so too), this names the objects and the close ids
    id: 'decor.type_unknown',
    run(ctx) {
      const decor = ctx.model.decor;
      if (decor.length === 0) return [];
      if (ctx.decorError) {
        return [
          makeFinding('decor.type_unknown', `${decor.length} decor object(s) name a type, but the decor registry cannot be read, so they were not checked: ${ctx.decorError.message}`, {
            severity: 'info',
            subject: { kind: 'map' },
            data: { decor: decor.length, reason: ctx.decorError.reason },
            suggest: { text: 'fix the registry file (shared/maps/decor_registry.json, version 1), or point env MAP_AGENT_DECOR at one' },
          }),
        ];
      }
      const registry = ctx.decorRegistry;
      const out = [];
      decor.forEach((d, index) => {
        if (typeof d.type !== 'string' || d.type === '' || registry.has(d.type)) return; // a missing type is schema.decor
        const near = suggestDecorTypes(registry, d.type);
        out.push(
          makeFinding('decor.type_unknown', `${decorLabel(d, index)} has a type that is not in the decor registry: the map cannot be compiled${near.length > 0 ? ` (did you mean ${near.map((n) => `"${n}"`).join(' or ')}?)` : ''}`, {
            subject: subjectOf('decor', d, index),
            location: usable(d) ? at(d) : null,
            data: { type: d.type },
            suggest: { text: `use one of: ${listTypeIds(registry.ids())} (query <map> decor lists them), or delete it` },
          }),
        );
      });
      return out;
    },
  },
  {
    // a prop inside a wall, a house or a cliff is hidden or floats on it: the foot point (or a corner of the footprint) lies in a raw obstacle that is drawn
    id: 'decor.in_obstacle',
    run(ctx) {
      const items = typed(ctx);
      if (items.length === 0 || !ctx.built.ok) return [];
      const walls = ctx.blockers.filter((b) => b.kind !== 'decor' && b.raw.invisible !== true).map((b) => b.polygon);
      if (walls.length === 0) return [];
      const region = unionPolygons(walls);
      const index = indexEx(region);
      const boxes = index.map((e) => e.bounds);
      const out = [];
      for (const { d, index: i, type, view } of items) {
        const footprint = view?.footprint ?? [];
        const probe = [at(d), ...footprint];
        const hit = probe.find((p) => pointInEx(region, p, 0, boxes) >= 0);
        if (!hit) continue;
        out.push(
          makeFinding('decor.in_obstacle', `${decorLabel(d, i)} at ${d.x},${d.y} stands inside an obstacle${hit === probe[0] ? '' : ' (its footprint overlaps one)'}`, {
            subject: subjectOf('decor', d, i),
            location: at(d),
            data: { type: d.type, label: type.label },
            suggest: { text: 'move it clear of the wall, or delete it (shape.move / shape.delete)' },
          }),
        );
      }
      return out;
    },
  },
  {
    // a prop on water: the top ground paint under it is a water zone (role water / deep, as lake.add and river.add make them), or it stands in an obstacle of kind Water
    id: 'decor.on_water',
    run(ctx) {
      const items = typed(ctx);
      if (items.length === 0) return [];
      const colorZones = groundPaintOrder(ctx.model.colorZones.map((z, k) => ({ z, k })), (e) => e.z).filter(({ z }) => Array.isArray(z.points) && z.points.length >= 3);
      const waters = ctx.model.obstaclePolygons.filter((p) => WATER_KIND.test(p.kind ?? '') && Array.isArray(p.points) && p.points.length >= 3);
      const out = [];
      for (const { d, index: i } of items) {
        const p = at(d);
        let top = null;
        for (const { z } of colorZones) if (pointInPolygon(p, z.points)) top = z; // paint order (height, order, list): the last one that contains the point is on top
        const onWaterPaint = top !== null && WATER_ROLES.includes(top.role);
        const inWaterObstacle = waters.some((w) => pointInPolygon(p, w.points));
        if (!onWaterPaint && !inWaterObstacle) continue;
        out.push(
          makeFinding('decor.on_water', `${decorLabel(d, i)} at ${d.x},${d.y} stands on water (${onWaterPaint ? 'the ground paint under it is water' : 'it is inside a Water obstacle'})`, {
            subject: subjectOf('decor', d, i),
            location: p,
            data: { type: d.type, via: onWaterPaint ? 'paint' : 'obstacle' },
            suggest: { text: 'move it onto the bank, or delete it' },
          }),
        );
      }
      return out;
    },
  },
  {
    // a prop that stops walking on Spawn / a Home / a named point, or inside a zone: the server places spawns, resource nodes and NPCs from zones and points without a walkable test
    id: 'decor.near_contract',
    run(ctx) {
      const items = typed(ctx).filter(({ d, type }) => !(typeof d.passable === 'boolean' ? d.passable : type.passable));
      if (items.length === 0) return [];
      const zones = ctx.model.zones.filter((z) => Array.isArray(z.points) && z.points.length >= 3);
      const points = ctx.model.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      const out = [];
      for (const { d, index: i, view } of items) {
        const ring = view?.footprint ?? [];
        const dist = (pt) => (ring.length >= 3 ? (pointInPolygon(pt, ring) ? 0 : distanceToBoundary(pt, ring)) : Math.hypot(pt.x - d.x, pt.y - d.y));
        const pointHit = points.find((pt) => dist(pt) < POINT_CLEARANCE);
        const zoneHit = pointHit ? undefined : zones.find((z) => pointInPolygon(at(d), z.points));
        if (!pointHit && !zoneHit) continue;
        const what = pointHit
          ? `${pointHit.name === SPAWN_NAME ? 'the Spawn point' : `the point ${q(pointHit.name)}`} (${Math.round(dist(pointHit))} units from its footprint)`
          : `the zone ${q(zoneHit.name)} (monsters, resource nodes and NPCs are placed in zones without a walkable test)`;
        out.push(
          makeFinding('decor.near_contract', `${decorLabel(d, i)} at ${d.x},${d.y} stops walking and stands on ${what}`, {
            subject: subjectOf('decor', d, i),
            location: at(d),
            data: { type: d.type, ...(pointHit ? { point: pointHit.name } : { zone: zoneHit.name }) },
            suggest: { text: 'move it out, or make it walk-through (shape.set { passable: true }); a passable prop is fine anywhere' },
          }),
        );
      }
      return out;
    },
  },
  {
    // the game tints a picture by colour / base colour per channel, clamped: a colour farther than that is shown clamped, not as written
    id: 'decor.tint_extreme',
    run(ctx) {
      const out = [];
      for (const { d, index: i, type } of typed(ctx)) {
        if (typeof d.color !== 'string') continue;
        const want = parseColor(d.color);
        const base = parseColor(type.color);
        if (!want || !base) continue;
        const ratios = want.map((c, k) => (base[k] > 0 ? c / base[k] : c > 0 ? Infinity : 1));
        if (ratios.every((r) => r >= TINT_MIN && r <= TINT_MAX)) continue;
        out.push(
          makeFinding('decor.tint_extreme', `${decorLabel(d, i)} wants the colour ${d.color}, which is too far from the base colour ${type.color} of its type: the game clamps the tint, so it will look different`, {
            subject: subjectOf('decor', d, i),
            location: at(d),
            data: { type: d.type, color: d.color, base: type.color, tintRange: [TINT_MIN, TINT_MAX] },
            suggest: { text: `stay within a factor of 2 of ${type.color} per channel, or pick another type with a closer base colour (query <map> decor lists them)` },
          }),
        );
      }
      return out;
    },
  },
];
