// look.*: the parchment look (heights, holes, drawn masses against collision). Docs: lib/validation/README.md "look.*", the vocabulary lib/ops/README.look.md, the limits kernel/look.js.
//
// The picture and the collision are two things in this look (DECISIONS D4): an obstacle is drawn AND blocks (no flag), only blocks (`invisible`), or is only drawn
// (`passable` + `shootThrough`: a "drawn-only" mass; a `Hole` kind is always one). So the checks here read the obstacle shapes twice: as a PICTURE (what the client draws:
// every visible obstacle that is not a Hole, a plant or a floor) and as COLLISION (ctx.blockers / ctx.movementUnion, which never see a drawn-only shape).
//
// Every check runs on every map: the client has one look, so a map without a `look` is parchment too (kernel/look.js effectiveLook). The former VAL-241
// `look.missing_look` ("fields but no look") is retired: its number is not reused. The checks that read collision geometry (hole_over_blocker, mass_mismatch)
// need a compiled map (`ctx.built.ok`), like the reach checks.
//
// Reading the fields: `heightCm` / `depthCm` as stored (doc/shapes.js), the kind words and ranges of kernel/look.js, tolerances of kernel/limits.js.

import { isVegetation, polygonBounds } from '../../bridge/editorBridge.js';
import { isVisualCut, isDrawnOnly, isInvisible, isDrawnMass, isOpeningHole } from '../../doc/shapes.js';
import { buildLookModel } from '../../doc/lookModel.js';
import { LOOK_KINDS, HOLE_KIND, MAX_HEIGHT_CM, DEPTH_RANGE, LOOK_VERTEX_LIMIT, isHeightCm, isDepthCm, kindClass } from '../../kernel/look.js';
import { LOOK_MASS_TOLERANCE, LOOK_DOOR_SIDE_WALL, LOOK_HOLE_BLOCKER_FRACTION } from '../../kernel/limits.js';
import { booleanRegions } from '../../geom/clip.js';
import { exPolygonArea, totalArea, toRegion, ringsOf, boundsOfRegions, isFiniteRing } from '../../geom/poly.js';
import { interiorPoint, indexEx, localEx } from '../../geom/region.js';
import { makeFinding, q, round } from '../report.js';
import { subjectOf, centreOfPoints } from './util.js';
import { COORD_LIMIT } from './schema.js';

/** @typedef {import('../../geom/poly.js').ExPolygon} ExPolygon */

const HEX6 = /^#[0-9a-fA-F]{6}$/;
/** The roles of a Hole that must cut something (a floor-like or door-like opening). */
const CUT_ROLES = new Set(['door', 'room', 'recess']);
/** Roles of a Hole whose floor is expected to be coloured when it lies at ground level (the client fills nothing without a colour at depth 0). */
const FLOOR_ROLES = new Set(['room', 'yard', 'recess']);

const word = (kind) => (typeof kind === 'string' ? kind.trim().toLowerCase() : '');
const present = (v) => v !== undefined && v !== null;
const label = (s) => `${s.kind}${s.name ? ` ${q(s.name)}` : ` #${s.orderIndex}`}`;
const subj = (s) => subjectOf(s.kind, s.raw, s.orderIndex);
const where = (s) => centreOfPoints(s.polygon);

/** Every obstacle shape (rect, polygon, grid) of the map. */
const obstacles = (ctx) => ctx.memo('look:obstacles', () => ctx.shapes.filter((s) => s.layer === 'obstacle' && s.raw));
/** Beyond COORD_LIMIT the polygon clipper cannot work (schema.number_invalid reports such a coordinate as an error): a ring that reaches it is left out of the unions. */
const clippable = (ring) => isFiniteRing(ring) && ring.every((p) => Math.abs(p.x) <= COORD_LIMIT && Math.abs(p.y) <= COORD_LIMIT);
/** The usable outline rings of an obstacle shape (a grid: one per wall cell). */
const ringsOfShape = (s) => (s.kind === 'grid' ? s.wallPolygons ?? [] : [s.polygon]).filter(clippable);
const holesOf = (ctx) => ctx.memo('look:holes', () => obstacles(ctx).filter((s) => isVisualCut(s.raw)));

const massRegions = (ctx) =>
  ctx.memo('look:massRegions', () => obstacles(ctx).filter((s) => isDrawnMass(s.raw)).flatMap((s) => ringsOfShape(s).map((ring) => ({ shape: s, ring, region: toRegion(ring) }))));
const union = (regions) => (regions.length > 0 ? booleanRegions('union', regions) : []);
/** The union of the drawn masses. */
const massUnion = (ctx) => ctx.memo('look:massUnion', () => union(massRegions(ctx).map((m) => m.region)));
/** The union of the drawn WALL masses (kind class wall: Wall, Fence). */
const wallUnion = (ctx) => ctx.memo('look:wallUnion', () => union(massRegions(ctx).filter((m) => kindClass(m.shape.raw.kind) === 'wall').map((m) => m.region)));
const holeUnion = (ctx) => ctx.memo('look:holeUnion', () => union(holesOf(ctx).flatMap((s) => ringsOfShape(s).map(toRegion))));

/** A Hole is a "look-bearing" obstacle for the colour checks: a Hole, one with a height, or a drawn-only picture. */
const carriesLook = (s) => isVisualCut(s.raw) || present(s.raw.heightCm) || isDrawnOnly(s.raw);

const roleOf = (s) => (typeof s.raw.role === 'string' ? s.raw.role : '');

export const checks = [
  {
    id: 'look.height_range',
    run(ctx) {
      const out = [];
      for (const s of obstacles(ctx)) {
        const h = s.raw.heightCm;
        if (!present(h)) continue;
        const hole = isVisualCut(s.raw);
        if (!hole && isHeightCm(h)) continue;
        out.push(
          makeFinding('look.height_range', hole ? `${label(s)} is a Hole but carries heightCm ${JSON.stringify(h)}: a Hole is a cut-out and has no height` : `${label(s)} has heightCm ${JSON.stringify(h)}, which is not a whole number of centimetres from 1 to ${MAX_HEIGHT_CM}`, {
            subject: subj(s),
            location: where(s),
            data: { heightCm: h, hole },
            suggest: { text: hole ? 'remove it (shape.set fields.heightCm = null); a Hole has depthCm instead' : `write a whole number from 1 to ${MAX_HEIGHT_CM} (a 6 m house is 600), or remove it to get the default height of the kind` },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'look.depth_range',
    run(ctx) {
      const out = [];
      for (const s of obstacles(ctx)) {
        const d = s.raw.depthCm;
        if (!present(d)) continue;
        const hole = isVisualCut(s.raw);
        if (hole && isDepthCm(d)) continue;
        out.push(
          makeFinding('look.depth_range', hole ? `${label(s)} has depthCm ${JSON.stringify(d)}, which is not a whole number of centimetres from ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max}` : `${label(s)} carries depthCm ${JSON.stringify(d)} but is not a Hole: only a Hole (kind "${HOLE_KIND}") has a depth`, {
            subject: subj(s),
            location: where(s),
            data: { depthCm: d, hole },
            suggest: { text: hole ? `write a whole number from ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max} (0 = ground level, negative = a pit)` : 'remove it (shape.set fields.depthCm = null), or make the shape a Hole with hole.add' },
          }),
        );
      }
      return out;
    },
  },
  {
    // a Hole is a drawn-only cut-out: without passable it blocks walking (an error: the collision grows an invisible wall in the doorway), without shootThrough it blocks shots and sight (a warning, an error under --strict)
    id: 'look.hole_flags',
    run(ctx) {
      const out = [];
      for (const s of holesOf(ctx)) {
        const raw = s.raw;
        const noWalk = raw.passable !== true;
        const noSight = raw.shootThrough !== true;
        if (!noWalk && !noSight) continue;
        const missing = [...(noWalk ? ['passable'] : []), ...(noSight ? ['shootThrough'] : [])];
        out.push(
          makeFinding('look.hole_flags', `Hole ${s.name ? q(s.name) : `#${s.orderIndex}`} is not ${missing.join(' and ')}: it ${noWalk ? 'blocks walking' : 'blocks shots and sight'} like a wall although it is only a cut-out of the picture`, {
            severity: noWalk ? 'error' : 'warn',
            subject: subj(s),
            location: where(s),
            data: { missing },
            suggest: { text: 're-make it with hole.add, or set the flags (shape.set fields.drawnOnly = true stores both)' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'look.kind_near',
    run(ctx) {
      const out = [];
      for (const s of obstacles(ctx)) {
        const kind = s.raw.kind;
        if (typeof kind !== 'string' || LOOK_KINDS.includes(kind)) continue;
        const w = word(kind);
        const near = LOOK_KINDS.find((k) => w === k.toLowerCase() || w === `${k.toLowerCase()}s`);
        if (near === undefined) continue;
        const exactWord = kind === kind.trim() && w === near.toLowerCase();
        out.push(
          makeFinding('look.kind_near', `${label(s)} has the kind ${JSON.stringify(kind)}, which is almost "${near}"${exactWord ? ' (only the case differs: the client reads it, but the toolkit and the docs spell it exactly)' : ': the client does not know that word and draws it as a building'}`, {
            subject: subj(s),
            location: where(s),
            data: { kind, near },
            suggest: { text: `set the kind to exactly "${near}" (shape.set fields.kind)${near === HOLE_KIND ? ', or make it with hole.add' : ''}` },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'look.color_format',
    run(ctx) {
      const out = [];
      for (const s of obstacles(ctx)) {
        const c = s.raw.color;
        if (!present(c) || c === '' || !carriesLook(s) || (typeof c === 'string' && HEX6.test(c))) continue;
        out.push(
          makeFinding('look.color_format', `${label(s)}: colour ${q(String(c))} is not written #rrggbb (the client draws a mass or a hole in the colour it can read, else in the default of the kind)`, {
            subject: subj(s),
            location: where(s),
            data: { color: typeof c === 'string' ? c : String(c) },
            suggest: { text: 'write a six-digit hex colour such as "#b4846a"' },
          }),
        );
      }
      return out;
    },
  },
  {
    // the client fills a Hole floor only with a colour or at a depth other than 0; a room / yard / recess at ground level without a colour is therefore not a floor but an opening
    id: 'look.color_missing',
    run(ctx) {
      const out = [];
      for (const s of holesOf(ctx)) {
        const c = s.raw.color;
        if ((present(c) && c !== '') || !FLOOR_ROLES.has(roleOf(s)) || (s.raw.depthCm ?? 0) !== 0) continue;
        out.push(
          makeFinding('look.color_missing', `Hole ${s.name ? q(s.name) : `#${s.orderIndex}`} (role ${roleOf(s)}) is at ground level and has no colour: the client fills nothing, so the ground shows through instead of a floor`, {
            subject: subj(s),
            location: where(s),
            data: { role: roleOf(s) },
            suggest: { text: 'give it a floor colour (shape.set fields.color) or a depthCm other than 0 (the client then uses its own floor tone)' },
          }),
        );
      }
      return out;
    },
  },
  {
    // an OPENING (depth 0, no colour: the ground shows through) cut over a collision wall: the player sees a way in that the collision keeps closed
    id: 'look.hole_over_blocker',
    run(ctx) {
      if (!ctx.built.ok) return [];
      const out = [];
      const blockers = ctx.movementIndex;
      for (const s of holesOf(ctx)) {
        if (!isOpeningHole(s.raw)) continue;
        const rings = ringsOfShape(s);
        if (rings.length === 0) continue;
        const region = union(rings.map(toRegion));
        const area = totalArea(region);
        if (area <= 0) continue;
        const inside = booleanRegions('intersect', region, localEx(blockers, boundsOfRegions(region)));
        const share = totalArea(inside) / area;
        if (share <= LOOK_HOLE_BLOCKER_FRACTION) continue;
        out.push(
          makeFinding('look.hole_over_blocker', `Hole ${s.name ? q(s.name) : `#${s.orderIndex}`} opens the picture but ${round(share * 100)}% of it lies over things that block walking: the drawing shows a way through, the collision keeps it closed`, {
            subject: subj(s),
            location: interiorPoint(inside) ?? where(s),
            weight: share,
            data: { overBlockerPercent: round(share * 100), area: Math.round(area) },
            suggest: { text: 'open the collision too (a gap in the wall.add ring), move the hole over the existing gap, or colour/deepen the hole if it is meant as a floor' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'look.door_no_mass',
    run(ctx) {
      const out = [];
      const masses = massUnion(ctx);
      const index = indexEx(masses);
      for (const s of holesOf(ctx)) {
        if (!CUT_ROLES.has(roleOf(s))) continue;
        const rings = ringsOfShape(s);
        if (rings.length === 0) continue;
        const region = union(rings.map(toRegion));
        const over = totalArea(booleanRegions('intersect', region, localEx(index, boundsOfRegions(region))));
        if (over > 1) continue;
        out.push(
          makeFinding('look.door_no_mass', `Hole ${s.name ? q(s.name) : `#${s.orderIndex}`} (role ${roleOf(s)}) overlaps no drawn mass: it cuts nothing`, {
            subject: subj(s),
            location: where(s),
            data: { role: roleOf(s) },
            suggest: { text: 'move it onto the building or wall it is meant to open, or delete it; a hole must come AFTER the masses it cuts in the painter order' },
          }),
        );
      }
      return out;
    },
  },
  {
    // a door must go through the wall: its extent across the wall at least the wall's thickness, and at least LOOK_DOOR_SIDE_WALL of wall left along it on each side
    id: 'look.door_wall',
    run(ctx) {
      const out = [];
      const walls = massRegions(ctx).filter((m) => kindClass(m.shape.raw.kind) === 'wall');
      if (walls.length === 0) return [];
      const allWalls = wallUnion(ctx);
      const wallIndex = indexEx(allWalls);
      for (const s of holesOf(ctx)) {
        if (roleOf(s) !== 'door') continue;
        const rings = ringsOfShape(s);
        if (rings.length === 0) continue;
        const door = union(rings.map(toRegion));
        const box = boundsOfRegions(door);
        const cut = booleanRegions('intersect', door, localEx(wallIndex, box));
        if (totalArea(cut) <= 1) continue; // not in a wall (look.door_no_mass is about masses in general)
        // the wall piece that the door overlaps most gives the direction along the wall (its longest edge) and the thickness (its extent across)
        let main = null;
        let mainArea = 0;
        for (const m of walls) {
          const b = polygonBounds(m.ring);
          if (b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY) continue;
          const a = totalArea(booleanRegions('intersect', door, [m.region]));
          if (a > mainArea) {
            mainArea = a;
            main = m;
          }
        }
        if (main === null) continue;
        const u = longestEdgeDirection(main.ring);
        const n = { x: -u.y, y: u.x };
        const alongOf = (p) => p.x * u.x + p.y * u.y;
        const acrossOf = (p) => p.x * n.x + p.y * n.y;
        const wallAcross = rangeOf(main.ring, acrossOf);
        const thickness = wallAcross.max - wallAcross.min;
        const cutPoints = ringsOf(cut).flat();
        const cutAlong = rangeOf(cutPoints, alongOf);
        const cutAcross = rangeOf(cutPoints, acrossOf);
        const problems = [];
        const doorAcross = cutAcross.max - cutAcross.min;
        if (doorAcross < thickness - 1.5) problems.push(`it is only ${Math.round(doorAcross)} units across a wall ${Math.round(thickness)} units thick (a notch, not a way through)`);
        // wall left beside the door: a probe strip LOOK_DOOR_SIDE_WALL long, as thick as the wall, on each side, against the wall minus the door
        const remaining = booleanRegions('difference', allWalls, door);
        const sides = [];
        for (const [name, from, to] of [['start', cutAlong.min - LOOK_DOOR_SIDE_WALL, cutAlong.min - 1], ['end', cutAlong.max + 1, cutAlong.max + LOOK_DOOR_SIDE_WALL]]) {
          const strip = [[from, wallAcross.min], [to, wallAcross.min], [to, wallAcross.max], [from, wallAcross.max]].map(([a, c]) => ({ x: a * u.x + c * n.x, y: a * u.y + c * n.y }));
          const stripArea = Math.abs(exPolygonArea({ points: strip, holes: [] }));
          const covered = totalArea(booleanRegions('intersect', [toRegion(strip)], remaining)) / Math.max(stripArea, 1e-9);
          if (covered < 0.95) sides.push(name); // (a wall that turns a corner covers only its own thickness of the strip: a door within 40 units of a corner is reported too)
        }
        if (sides.length > 0) problems.push(`it leaves less than ${LOOK_DOOR_SIDE_WALL} units of wall on its ${sides.join(' and ')} side`);
        if (problems.length === 0) continue;
        out.push(
          makeFinding('look.door_wall', `door Hole ${s.name ? q(s.name) : `#${s.orderIndex}`}: ${problems.join('; and ')}`, {
            subject: subj(s),
            location: interiorPoint(cut) ?? where(s),
            data: { wallThickness: Math.round(thickness), doorAcross: Math.round(doorAcross), sideLessThanMin: sides, minSideWall: LOOK_DOOR_SIDE_WALL },
            suggest: { text: `make the door cover the whole thickness of the wall (at least ${Math.ceil(thickness)} units across) and keep at least ${LOOK_DOOR_SIDE_WALL} units of wall on each side of it` },
          }),
        );
      }
      return out;
    },
  },
  {
    // the picture of the buildings and walls (the openings of the picture cut out) against the collision of the same kinds: the SAME comparison the lookdiff layer draws (doc/lookModel.js,
    // geom/mismatch.js). A thin invisible ring under a solid roof is the same house; a drawn side is a warning (the player walks through a wall), a collision side an info
    id: 'look.mass_mismatch',
    run(ctx) {
      if (!ctx.built.ok) return [];
      const model = ctx.memo('look:model', () => buildLookModel(ctx.shapes));
      const out = [];
      for (const piece of model.mismatchDrawn) {
        const a = Math.round(exPolygonArea(piece));
        const at = interiorPoint([piece]);
        out.push(
          makeFinding('look.mass_mismatch', `a drawn building or wall of about ${a} u^2 near ${Math.round(at.x)},${Math.round(at.y)} is at least ${LOOK_MASS_TOLERANCE} units wide with nothing blocking under it: the player sees a wall and walks through it`, {
            severity: 'warn',
            location: { ...at, bbox: boundsOfRegions([piece]) },
            weight: a,
            data: { side: 'drawn', area: a, tolerance: LOOK_MASS_TOLERANCE },
            suggest: { text: 'add the collision under it (an invisible wall.add or polygon.add of the same outline), or mark the picture as scenery on purpose (a roof over a collision ring is fine: the ring and the roof then share a footprint)' },
          }),
        );
      }
      for (const piece of model.mismatchCollision) {
        const a = Math.round(exPolygonArea(piece));
        const at = interiorPoint([piece]);
        out.push(
          makeFinding('look.mass_mismatch', `a blocker of about ${a} u^2 near ${Math.round(at.x)},${Math.round(at.y)} is at least ${LOOK_MASS_TOLERANCE} units wide with nothing drawn over it: the player is stopped by nothing visible`, {
            severity: 'info',
            location: { ...at, bbox: boundsOfRegions([piece]) },
            weight: a,
            data: { side: 'collision', area: a, tolerance: LOOK_MASS_TOLERANCE },
            suggest: { text: 'draw it (a drawnOnly polygon of the same kind over it), or leave it as an invisible barrier on purpose' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'look.vertex_budget',
    run(ctx) {
      const out = [];
      for (const s of obstacles(ctx)) {
        if (s.kind !== 'polygon' || isInvisible(s.raw) || isVegetation(s.raw)) continue;
        const n = Array.isArray(s.raw.points) ? s.raw.points.length : 0;
        if (n <= LOOK_VERTEX_LIMIT) continue;
        out.push(
          makeFinding('look.vertex_budget', `${label(s)} has ${n} vertices, more than the ${LOOK_VERTEX_LIMIT} a drawn mass or hole may have: the client unions and cuts every one of them`, {
            subject: subj(s),
            location: where(s),
            data: { vertices: n, limit: LOOK_VERTEX_LIMIT },
            suggest: { text: 'use a larger step on a circle or contour, a smaller n on a blob, or split the shape into several' },
          }),
        );
      }
      return out;
    },
  },
  {
    // a decor object whose whole footprint is under a drawn mass (a roof is drawn over it) and not in a Hole cut
    id: 'look.decor_on_mass',
    run(ctx) {
      if (ctx.decorTypes === undefined) return [];
      const decor = ctx.shapes.filter((s) => s.layer === 'decor' && isFiniteRing(s.footprint));
      if (decor.length === 0) return [];
      const cutMasses = ctx.memo('look:cutMasses', () => {
        const masses = massUnion(ctx);
        const holes = holeUnion(ctx);
        return indexEx(holes.length > 0 && masses.length > 0 ? booleanRegions('difference', masses, holes) : masses);
      });
      const out = [];
      for (const s of decor) {
        const foot = toRegion(s.footprint);
        const footArea = Math.abs(exPolygonArea(foot));
        if (footArea <= 0) continue;
        const covered = totalArea(booleanRegions('intersect', [foot], localEx(cutMasses, boundsOfRegions([foot]))));
        if (covered < 0.95 * footArea) continue;
        out.push(
          makeFinding('look.decor_on_mass', `decor ${s.name ? q(s.name) : `${q(String(s.raw.type))} #${s.orderIndex}`} stands inside a drawn building or wall: the roof is drawn over it`, {
            subject: { kind: 'decor', id: s.raw.id, ...(s.name ? { name: s.name } : {}), index: s.orderIndex },
            location: s.point,
            data: { type: s.raw.type },
            suggest: { text: 'move it off the mass, or cut a Hole over it (hole.add) if it is meant to stand in a courtyard or a room' },
          }),
        );
      }
      return out;
    },
  },
];

/** The unit direction of the longest edge of a ring. @param {{x:number,y:number}[]} ring */
function longestEdgeDirection(ring) {
  let best = { len: -1, x: 1, y: 0 };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > best.len && len > 0) best = { len, x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  }
  return { x: best.x, y: best.y };
}

/** Min and max of `f(p)` over points. */
function rangeOf(points, f) {
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    const v = f(p);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}
