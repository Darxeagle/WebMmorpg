// road.*: roads against the obstacles. A road is ground paint (it never blocks), so a road that runs through a wall, a cliff or a water barrier is drawn
// across something the player cannot cross: the picture promises a way that does not exist. road.crosses_obstacle finds those: a road centre line
// (road.path) that touches or enters the merged raw geometry that stops walking (obstacles that are not passable, decor that is not passable; a water
// barrier that lets shots through still counts, a passable one does not). A road that passes THROUGH a gap between obstacles (a gate, a ford, a bridge opening) does
// not touch them and is fine.

import { makeFinding, q } from '../report.js';
import { subjectOf } from './util.js';
import { densify } from '../../geom/path.js';
import { distToPath, distToPolygon } from '../../geom/nearest.js';
import { booleanRegions } from '../../geom/clip.js';
import { exPolygonArea } from '../../geom/poly.js';
import { DOOR_ROAD_REACH } from '../../kernel/limits.js';

/** A road segment is cut into pieces of this length for the test: a long segment may cross several obstacles and each crossing is counted. */
const PIECE = 40;

/** Roads (and road areas) within this distance of a doorstep count as "near": a door with none of them near needs no road (kernel/limits.js DOOR_ROAD_REACH). */
const NEAR_ROAD = DOOR_ROAD_REACH;
/** A road reaches a doorstep when its edge is within this distance of it (a porch is about 30 deep). */
const REACH_SLACK = 60;

/** An end of a road is joined to another road when that road's edge is within this distance of it, to a road area or a doorstep (DOOR_SLACK) likewise. */
const JOIN_SLACK = 40;
const DOOR_SLACK = 90;
/** A road end this close to the territory edge runs off the map (under the haze), not into nothing. */
const EDGE_SLACK = 700;

/** The roads of the map, one per stack: a road.add stack paints the same centre line 3 times (shoulder, body, core), the widest of identical lines stands for all. [{ name, path, width, key, index, zone }] */
function uniqueRoads(ctx) {
  const byKey = new Map();
  ctx.model.colorZones.forEach((z, index) => {
    if (!z.road || !Array.isArray(z.road.path) || z.road.path.length < 2) return;
    const key = z.road.path.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(';');
    const road = { name: z.name ?? `road #${index}`, path: z.road.path, width: Number(z.road.width) || 0, key, index, zone: z };
    const old = byKey.get(key);
    if (!old || road.width > old.width) byKey.set(key, road);
  });
  return [...byKey.values()];
}

/** A road whose body (its widest strip) overlaps what blocks walking by at least this many square units is reported (a few corners of a wall touching the shoulder are not). */
const EDGE_OVERLAP_MIN = 600;

export const checks = [
  {
    // The WIDTH of a road against what blocks walking: its body (the strip, not only its centre line) must not lie over a wall, a rock, a forest or a lake barrier.
    id: 'road.edge_in_obstacle',
    run(ctx) {
      if (!ctx.built.ok || ctx.movementUnion.length === 0) return [];
      const out = [];
      for (const r of uniqueRoads(ctx)) {
        if (r.zone.role === 'house-road') continue;       // a road to a door ends at its own building: it touches it on purpose
        const strip = [{ points: r.zone.points, holes: [] }];
        const overlap = booleanRegions('intersect', strip, ctx.movementUnion);
        const total = overlap.reduce((n, ex) => n + exPolygonArea(ex), 0);
        if (total < EDGE_OVERLAP_MIN) continue;
        const worst = overlap.reduce((a, b) => (exPolygonArea(b) > exPolygonArea(a) ? b : a));
        const c = worst.points.reduce((acc, q) => ({ x: acc.x + q.x / worst.points.length, y: acc.y + q.y / worst.points.length }), { x: 0, y: 0 });
        out.push(
          makeFinding('road.edge_in_obstacle', `road ${q(r.name)} (${r.width} wide) lies over what blocks walking on ${Math.round(total)} square units, the largest near ${Math.round(c.x)},${Math.round(c.y)}: the picture promises a way there that does not exist`, {
            subject: subjectOf('road', r.zone, r.index),
            location: { x: Math.round(c.x), y: Math.round(c.y) },
            weight: Math.round(total / 1000),
            data: { area: Math.round(total), width: r.width },
            suggest: { text: 'move the road off with the op road.repel (it keeps a clearance from walls, rocks, forests and water, and centres itself in a gate), or redraw it with road.route' },
          }),
        );
      }
      return out;
    },
  },
  {
    // A road end that joins no other road, no road area, no doorstep and no map edge leads nowhere.
    id: 'road.dead_end',
    run(ctx) {
      const roads = uniqueRoads(ctx);
      if (roads.length === 0) return [];
      const areas = ctx.model.colorZones.filter((z) => z.role === 'road-area' && Array.isArray(z.points) && z.points.length >= 3);
      const doors = ctx.shapes
        .filter((s) => s.layer === 'obstacle' && s.raw && s.raw.role === 'house' && Number.isFinite(s.raw.entranceX) && Number.isFinite(s.raw.entranceY))
        .map((s) => ({ x: s.raw.entranceX, y: s.raw.entranceY }));
      const edges = ctx.territoryEx.flatMap((ex) => [ex.points, ...(ex.holes ?? [])]).filter((ring) => ring.length >= 3);
      const out = [];
      for (const r of roads) {
        const free = [];
        for (const [which, end] of [['start', r.path[0]], ['end', r.path[r.path.length - 1]]]) {
          const joined =
            roads.some((o) => o.key !== r.key && distToPath(end, o.path) - o.width / 2 <= JOIN_SLACK) ||
            areas.some((a) => distToPolygon(end, a.points) <= JOIN_SLACK) ||
            doors.some((d) => Math.hypot(end.x - d.x, end.y - d.y) <= DOOR_SLACK) ||
            edges.some((ring) => distToPath(end, [...ring, ring[0]]) <= EDGE_SLACK);
          if (!joined) free.push({ which, x: Math.round(end.x), y: Math.round(end.y) });
        }
        if (free.length === 0) continue;
        out.push(
          makeFinding('road.dead_end', `road ${q(r.name)} leads nowhere at its ${free.map((f) => `${f.which} (${f.x},${f.y})`).join(' and ')}: it meets no other road, no road area, no doorstep and not the map edge`, {
            subject: subjectOf('road', r.zone, r.index),
            location: { x: free[0].x, y: free[0].y },
            weight: free.length,
            data: { ends: free, width: r.width },
            suggest: { text: 'run it into another road or a road area (road.area snaps to roads near it), take it to a doorstep (house.road), or remove it' },
          }),
        );
      }
      return out;
    },
  },
  {
    // The roads of the map as { name, edgeDistance(p) }: a road is its centre line minus half its width, a road area (road.area) is its outline.
    id: 'road.entrance_unreached',
    run(ctx) {
      const roads = [];
      ctx.model.colorZones.forEach((z, index) => {
        if (z.road && Array.isArray(z.road.path) && z.road.path.length >= 2) {
          const half = (Number(z.road.width) || 0) / 2;
          roads.push({ name: z.name ?? `road #${index}`, dist: (p) => Math.max(0, distToPath(p, z.road.path) - half) });
        } else if (z.role === 'road-area' && Array.isArray(z.points) && z.points.length >= 3) {
          roads.push({ name: z.name ?? `road area #${index}`, dist: (p) => distToPolygon(p, z.points) });
        }
      });
      if (roads.length === 0) return [];
      const out = [];
      for (const s of ctx.shapes) {
        if (s.layer !== 'obstacle' || !s.raw || s.raw.role !== 'house' || !Number.isFinite(s.raw.entranceX) || !Number.isFinite(s.raw.entranceY)) continue;
        const door = { x: s.raw.entranceX, y: s.raw.entranceY };
        let best = { dist: Infinity, name: '' };
        for (const r of roads) {
          const d = r.dist(door);
          if (d < best.dist) best = { dist: d, name: r.name };
        }
        if (best.dist <= REACH_SLACK || best.dist > NEAR_ROAD) continue;
        out.push(
          makeFinding('road.entrance_unreached', `building ${s.name ? q(s.name) : `#${s.orderIndex}`}: the nearest road (${q(best.name)}) is ${Math.round(best.dist)} units from its doorstep at ${door.x},${door.y}, so no road leads to the door`, {
            subject: subjectOf(s.kind, s.raw, s.orderIndex),
            location: door,
            weight: Math.round(best.dist),
            data: { distance: Math.round(best.dist), road: best.name, x: door.x, y: door.y },
            suggest: { text: 'draw a short road (road.add / road.route) or a road.area from the road to the doorstep, or turn the building (face / rot) so that the entrance looks at the road' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'road.crosses_obstacle',
    run(ctx) {
      if (!ctx.built.ok || ctx.movementUnion.length === 0) return [];
      const domain = ctx.movementDomain;
      const out = [];
      ctx.model.colorZones.forEach((z, index) => {
        const path = z.road && Array.isArray(z.road.path) ? z.road.path : null;
        if (!path || path.length < 2) return;
        let places = 0;
        let first = null;
        let inside = false; // the previous piece touched an obstacle: the same crossing continues
        const pieces = densify(path, false, PIECE);
        for (let i = 0; i + 1 < pieces.length; i++) {
          const p0 = pieces[i];
          const p1 = pieces[i + 1];
          const t = domain.firstTouch(p0, p1);
          if (t === null) {
            inside = false;
            continue;
          }
          if (!inside) {
            places += 1;
            if (first === null) first = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
          }
          inside = true;
        }
        if (places === 0) return;
        out.push(
          makeFinding('road.crosses_obstacle', `road ${z.name ? q(z.name) : `#${index}`} runs through obstacles at ${places} place(s), first near ${Math.round(first.x)},${Math.round(first.y)}: it is drawn across something the player cannot cross`, {
            subject: subjectOf('road', z, index),
            location: first,
            weight: places,
            data: { places, width: z.road.width },
            suggest: { text: 'redraw it with road.route (it goes around obstacles and through gates, fords and bridges), or open a gate / ford / bridge where it crosses' },
          }),
        );
      });
      return out;
    },
  },
];
