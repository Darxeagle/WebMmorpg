// The camp search behind `camp.place`: where do N named camps go, with what outline, so that every rule holds. No emitting here (the op does that);
// this module reads the world through the context (ctx.visibleModel(), ctx.shape, buildAvoidSet) and returns the decided camps.
//
// A camp is accepted only when ALL of these hold (each rejection is counted by name, so a failure says which rule is the bottleneck):
//   outside     the centre lies in `within` (and the sector of its `dir`) and inside the territory
//   <avoid>     the outline keeps every avoid item's margin (the label of the item: "@hamlet-walls", "roads", "edge" ...)
//   spacing     centre to centre distance to every other camp (placed here, kept from before, or an existing zone of the same kind)
//   gap         optional extra edge to edge distance to the other camps
//   shape       the outline resolved to one clean simple ring
//   area        at least 40,000 square units (the validator's zone.min_area)
//   variety     silhouette distance >= variety.minDistance to every other camp
//   centroid    the centroid lies inside the outline on free walkable ground (the boss stands there)
//   cover       the share of the outline covered by obstacles is at most maxCover
//   unreachable the centroid is in the component of the walkable area Spawn can reach (when a Spawn exists)
//   room        enough free fighting room inside (query/free.js, the validator's own definition)
//
// Camps NEVER MOVE after creation: a camp whose name matches a zone of the previous incarnation of the feature (ctx.previous) is kept exactly
// (only checked, never searched), unless it is rerolled or its `at` pin changed. Deterministic: attempt a of camp "x" draws from the stream
// `camp:x:a` of the op, so adding a camp or an avoid item never changes the other camps' attempts.

import { buildAvoidSet } from './avoid.js';
import { ringGap } from '../../geom/segment.js';
import { FAMILIES, familySpec, fitRing } from './campFamilies.js';
import { metrics, radialSignature, silhouetteDistance } from '../../geom/silhouette.js';
import { centroid, polygonProblems, exPolygonArea, boundsOfAll, toRegion, roundRing, COMPASS, DEG } from '../../geom/poly.js';
import { booleanRegions } from '../../geom/clip.js';
import { localEx, pointInEx } from '../../geom/region.js';
import { contextFor } from '../../validation/context.js';
import { findFreePositions, isFree } from '../../query/free.js';
import { pointInPolygon, signedArea } from '../../bridge/editorBridge.js';
import { MIN_ZONE_AREA } from '../../kernel/limits.js';
import { partLabel } from '../feature.js';
import { registerFormat } from '../formats.js';
import { checkPoint } from '../points.js';
import { checkShapeSpec } from '../shapeSpec.js';
import { childPath } from '../params.js';
import { AgentError } from '../../kernel/errors.js';
import { OPS_CODES } from '../codes.js';
import { CAMP_CODES as C } from '../codes.camps.js';
import { SHAPE_CODES } from '../codes.shapes.js';

/** The camps of an op at most. */
export const MAX_CAMPS = 12;

const ENTRY_KEYS = ['name', 'dir', 'around', 'spread', 'minRadius', 'maxRadius', 'within', 'at', 'size', 'family'];

// ---- static check of one entry of `camps` ---------------------------------------------------------------------------------

/** Static check of one entry of the `camps` list (registered as the format 'campEntry'). */
export function checkCampEntry(value, path, errors) {
  const name = typeof value === 'string' ? value : value?.name;
  if (typeof value !== 'string' && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    errors.push({ path, message: 'expected a camp name or an object { name, dir, around, spread, minRadius, within, at, size, family }' });
    return;
  }
  if (typeof name !== 'string' || name === '') errors.push({ path: typeof value === 'string' ? path : childPath(path, 'name'), message: 'a camp needs a name (zone names are contract names)' });
  else if (name !== name.trim()) errors.push({ path: typeof value === 'string' ? path : childPath(path, 'name'), message: `the name ${JSON.stringify(name)} has leading or trailing spaces (zone names are matched exactly)` });
  else if (name.length > 120) errors.push({ path: typeof value === 'string' ? path : childPath(path, 'name'), message: 'a name is at most 120 characters' });
  if (typeof value === 'string') return;
  for (const key of Object.keys(value)) if (!ENTRY_KEYS.includes(key)) errors.push({ path: childPath(path, key), message: `unknown property (use ${ENTRY_KEYS.join(', ')})` });
  if (value.dir !== undefined && !(Number.isFinite(value.dir) || Object.hasOwn(COMPASS, value.dir))) errors.push({ path: childPath(path, 'dir'), message: `expected a compass word (${Object.keys(COMPASS).join(', ')}) or an angle in degrees (clockwise on screen, 0 = east)` });
  for (const key of ['spread', 'minRadius', 'maxRadius']) {
    if (value[key] !== undefined && !(Number.isFinite(value[key]) && value[key] >= (key === 'spread' ? 1 : 0))) errors.push({ path: childPath(path, key), message: key === 'spread' ? 'expected a half-width in degrees, at least 1' : 'expected a distance >= 0' });
  }
  if (value.spread !== undefined && value.spread > 180) errors.push({ path: childPath(path, 'spread'), message: 'at most 180 degrees (half of the circle on each side)' });
  if (value.minRadius !== undefined && value.maxRadius !== undefined && value.minRadius >= value.maxRadius) errors.push({ path: path, message: 'minRadius must be smaller than maxRadius' });
  if ((value.spread !== undefined || value.minRadius !== undefined || value.maxRadius !== undefined || value.around !== undefined) && value.dir === undefined) errors.push({ path, message: '"around", "spread", "minRadius" and "maxRadius" describe a direction: add "dir" (a compass word or an angle)' });
  if (value.at !== undefined && (value.dir !== undefined || value.within !== undefined)) errors.push({ path, message: '"at" pins the centre: it cannot be combined with "dir" or "within"' });
  if (value.around !== undefined) checkPoint(value.around, childPath(path, 'around'), errors);
  if (value.at !== undefined) checkPoint(value.at, childPath(path, 'at'), errors);
  if (value.within !== undefined) checkShapeSpec(value.within, childPath(path, 'within'), errors);
  if (value.size !== undefined && !(Array.isArray(value.size) && value.size.length === 2 && value.size.every((n) => Number.isFinite(n) && n >= 120 && n <= 2000) && value.size[0] <= value.size[1])) errors.push({ path: childPath(path, 'size'), message: 'expected [min, max] across in world units, 120 to 2000, min <= max' });
  if (value.family !== undefined && !FAMILIES.includes(value.family)) errors.push({ path: childPath(path, 'family'), message: `expected one of ${FAMILIES.join(', ')}` });
}

registerFormat('campEntry', (value, path, errors) => checkCampEntry(value, path, errors));

// ---- helpers ----------------------------------------------------------------------------------------------------------------

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const bump = (map, key) => {
  map[key] = (map[key] ?? 0) + 1;
};

/** The facts of a finished ring (rounded, simple): what the rules and the report need. */
function describeRing(ring) {
  const m = metrics(ring);
  return { centroid: centroid(ring), area: m.area, across: m.across, breadth: m.feret * m.aspect, compactness: m.compactness, aspect: m.aspect, fill: m.fill, sig: radialSignature(ring) };
}

/**
 * Normalises the entries of `camps` into { name, slug, index, ... } with unique slugs, and fails (OPS-176) on a repeated name.
 * @param {import('../context.js').OpContext} ctx
 * @param {(string|object)[]} camps
 */
export function readEntries(ctx, camps) {
  const seen = new Set();
  const slugs = new Set();
  return camps.map((raw, index) => {
    const entry = typeof raw === 'string' ? { name: raw } : { ...raw };
    if (seen.has(entry.name)) ctx.fail(C.E_CAMP_REQUEST, `camps[${index}]: the name "${entry.name}" is used twice (zone names are unique)`, { where: { kind: 'op', index: ctx.index, name: ctx.opName } });
    seen.add(entry.name);
    return { ...entry, slug: partLabel(entry.name, { fallback: 'camp', used: slugs }), index };
  });
}

// ---- the world the search reads ---------------------------------------------------------------------------------------------

/**
 * Everything the search reads once: the avoid set, the compiled walkable world, the other camps. Built from ctx.visibleModel() (an op sees only what is
 * above it in the batch), so the first apply and every re-apply see the same world.
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated op params
 */
export function buildWorld(ctx, p, entries = []) {
  const territory = ctx.requireTerritory('camp.place');
  const [sMin, sMax] = p.size;
  const widest = Math.max(sMax, ...entries.map((e) => e.size?.[1] ?? 0));
  const avoid = buildAvoidSet(ctx, { avoid: p.avoid, edgeMargin: Math.max(1, p.edgeMargin), reach: widest / 2 + 40, defaultMargin: 150, cell: 10, rel: 'avoid' });
  const visible = ctx.visibleModel();
  const mctx = contextFor(visible, territory, { decorRegistry: ctx.decorSource });
  const compiled = mctx.built.ok;
  const spawnComp = compiled ? mctx.reach.spawnComp : -1;
  const others = visible.zones.filter((z) => z.kind === p.kind && z.points.length >= 3).map((z) => {
    const ring = z.points.map((q) => ({ x: q.x, y: q.y }));
    return { name: z.name, ring, existing: true, ...describeRing(ring) };
  });
  return { ctx, p, territory, avoid, mctx, compiled, spawnComp, others, sMin, sMax, minDistance: p.variety.minDistance, region: territory.region };
}

/** Obstacle cover of a ring: the share of its area that the merged obstacles take. */
function coverOf(world, ring) {
  if (!world.compiled) return 0;
  const b = boundsOfAll([ring]);
  const local = localEx(world.mctx.movementIndex, b);
  if (local.length === 0) return 0;
  const a = exPolygonArea(toRegion(ring));
  return a > 0 ? booleanRegions('intersect', [toRegion(ring)], local).reduce((n, ex) => n + exPolygonArea(ex), 0) / a : 0;
}

/** The free-room query of the validator (query/free.js): how many `room.count` positions of radius `room.radius` fit inside the ring. */
function roomOf(world, ring) {
  if (!world.compiled) return world.p.room.count;
  const r = world.p.room;
  try {
    return findFreePositions(world.mctx, { within: { polygon: ring }, radius: r.radius, count: r.count, spacing: r.spacing, mustBeReachable: true, cell: 10 }).found;
  } catch (err) {
    if (err instanceof AgentError) return 0; // no walkable ground to search
    throw err;
  }
}

/** The rules that need no compiled world and no raster, in order of cost: area, avoid, spacing, gap, variety. @returns {string|null} the name of the first broken rule */
function cheapBroken(world, camp, others) {
  const { p, avoid } = world;
  if (camp.area < MIN_ZONE_AREA) return 'area';
  const hit = avoid.exact(camp.ring, { slack: 0 });
  if (hit) return hit.item.label;
  for (const o of others) {
    if (dist(camp.centroid, o.centroid) < p.spacing) return 'spacing';
    if (p.gap > 0 && ringGap(camp.ring, o.ring, p.gap) < p.gap) return 'gap';
  }
  for (const o of others) if (silhouetteDistance(camp.sig, o.sig) < world.minDistance) return 'variety';
  return null;
}

/** The rules that need the compiled world (centroid, cover, reachability, room); the facts are measured by withExpensive first. */
function expensiveBroken(world, camp) {
  const { p, mctx } = world;
  if (!world.compiled) return camp.cover > p.maxCover ? 'cover' : null;
  const c = { x: Math.round(camp.centroid.x), y: Math.round(camp.centroid.y) };
  if (!pointInPolygon(camp.centroid, camp.ring) || !isFree(mctx, c, 30).free) return 'centroid';
  if (camp.cover > p.maxCover) return 'cover';
  if (world.spawnComp >= 0 && mctx.reach.compOf(c) !== world.spawnComp) return 'unreachable';
  if (camp.free < p.room.count) return 'room';
  return null;
}

/** Lazily measured expensive facts of a camp (cover, room): only computed for a candidate that passed the cheap rules. */
function withExpensive(world, camp) {
  camp.cover = coverOf(world, camp.ring);
  camp.free = camp.cover > world.p.maxCover ? 0 : roomOf(world, camp.ring);
  return camp;
}

// ---- the search of one camp -------------------------------------------------------------------------------------------------

function sampleCentre(world, entry, rng, within, withinBounds) {
  if (entry.dir !== undefined) {
    const deg = typeof entry.dir === 'number' ? entry.dir : COMPASS[entry.dir];
    const around = entry.aroundPoint;
    const half = entry.spread ?? 40;
    const b = world.territory.bounds;
    const maxR = entry.maxRadius ?? Math.max(...[b.minX, b.maxX].flatMap((x) => [b.minY, b.maxY].map((y) => Math.hypot(x - around.x, y - around.y))));
    const ang = (deg + rng.range(-half, half)) * DEG;
    const r = rng.range(entry.minRadius ?? 0, maxR);
    return { x: Math.round(around.x + Math.cos(ang) * r), y: Math.round(around.y + Math.sin(ang) * r) };
  }
  return { x: Math.round(rng.range(withinBounds.minX, withinBounds.maxX)), y: Math.round(rng.range(withinBounds.minY, withinBounds.maxY)) };
}

/**
 * Searches one camp: up to p.maxAttempts attempts, collecting up to p.candidates feasible ones and keeping the one that lies farthest from the others.
 * @returns {{ camp: object|null, stats: { attempts: number, feasible: number, rejected: Record<string, number> } }}
 */
function searchOne(world, entry, others, usedFamilies) {
  const { ctx, p } = world;
  const rel = `camps[${entry.index}]`;
  const stats = { attempts: 0, feasible: 0, rejected: {} };
  const reject = (key) => bump(stats.rejected, key);
  const [sMin, sMax] = entry.size ?? p.size;
  const pool = entry.family ? [entry.family] : p.families ?? FAMILIES;
  let within = world.region;
  if (p.within !== undefined) within = booleanRegions('intersect', within, ctx.shape(p.within, 'within'));
  if (entry.within !== undefined) within = booleanRegions('intersect', within, ctx.shape(entry.within, `${rel}.within`));
  if (within.length === 0) ctx.fail(C.E_CAMP_REQUEST, `${rel}: "${entry.name}" has no room: its "within" does not overlap the territory`, { where: { kind: 'op', index: ctx.index, name: ctx.opName } });
  const withinBounds = boundsOfAll(within.map((ex) => ex.points));
  const maxAttempts = entry.at !== undefined ? Math.min(p.maxAttempts, 300) : p.maxAttempts;
  const feasible = [];

  for (let a = 0; a < maxAttempts && feasible.length < p.candidates; a++) {
    stats.attempts += 1;
    const rng = ctx.rngFor(`camp:${entry.slug}:${a}`);
    const centre = entry.at !== undefined ? entry.atPoint : sampleCentre(world, entry, rng, within, withinBounds);
    if (pointInEx(within, centre) < 0) {
      reject('outside');
      continue;
    }
    // cheap rejects at the centre: a disc of 10% of the smallest camp around the centroid must already keep the margins, and the centres must be far enough apart
    const near = world.avoid.test(centre.x, centre.y, Math.round(sMin * 0.1));
    if (near) {
      reject(near.label);
      continue;
    }
    if (others.some((o) => dist(centre, o.centroid) < p.spacing - 60)) {
      reject('spacing');
      continue;
    }
    // the outline: an unused family first, a size from the range; built through the shape grammar so zone.add can use the same recipe by hand
    const open = pool.filter((f) => !usedFamilies.has(f));
    const family = (open.length > 0 ? open : pool)[rng.int(0, (open.length > 0 ? open : pool).length - 1)];
    const A = rng.range(sMin + 1, sMax - 1);
    let region;
    try {
      region = ctx.shape(familySpec(family, A, rng), `${rel}.family`);
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      reject('shape');
      continue;
    }
    if (region.length !== 1 || region[0].holes.length > 0) {
      reject('shape');
      continue;
    }
    const ring = roundRing(fitRing(region[0].points, A, centre));
    if (ring.length < 8 || polygonProblems(ring).length > 0 || signedArea(ring) <= 0) {
      reject('shape');
      continue;
    }
    const camp = { entry, name: entry.name, slug: entry.slug, ring, family, ...describeRing(ring), cover: 0, free: 0, attempt: a };
    // the cheap rules first, then the expensive measurements
    const cheap = cheapBroken(world, camp, others);
    if (cheap) {
      reject(cheap);
      continue;
    }
    withExpensive(world, camp);
    const broken = expensiveBroken(world, camp);
    if (broken) {
      reject(broken);
      continue;
    }
    camp.nearest = others.length === 0 ? Infinity : Math.min(...others.map((o) => dist(camp.centroid, o.centroid)));
    feasible.push(camp);
  }
  stats.feasible = feasible.length;
  if (feasible.length === 0) return { camp: null, stats };
  // the best: farthest from the others (spread), then the least cover, then the earliest attempt (deterministic)
  feasible.sort((u, v) => v.nearest - u.nearest || u.cover - v.cover || u.attempt - v.attempt);
  return { camp: feasible[0], stats };
}

// ---- a kept camp ------------------------------------------------------------------------------------------------------------

/** The rules a kept camp breaks now (it is never moved: the op only says so). */
function checkKept(world, camp, others) {
  withExpensive(world, camp);
  const broken = [];
  const { p, avoid } = world;
  if (camp.area < MIN_ZONE_AREA) broken.push(`area ${Math.round(camp.area)} < ${MIN_ZONE_AREA}`);
  const hit = avoid.exact(camp.ring, { slack: 0 });
  if (hit) broken.push(`${hit.item.label} (gap ${Math.round(hit.gap)} < ${hit.item.margin})`);
  for (const o of others) {
    const d = dist(camp.centroid, o.centroid);
    if (d < p.spacing) broken.push(`spacing ${Math.round(d)} < ${p.spacing} to "${o.name}"`);
    if (p.gap > 0 && ringGap(camp.ring, o.ring, p.gap) < p.gap) broken.push(`gap < ${p.gap} to "${o.name}"`);
    const s = silhouetteDistance(camp.sig, o.sig);
    if (s < world.minDistance) broken.push(`looks like "${o.name}" (${s.toFixed(2)} < ${world.minDistance})`);
  }
  if (world.compiled) {
    const c = { x: Math.round(camp.centroid.x), y: Math.round(camp.centroid.y) };
    if (!pointInPolygon(camp.centroid, camp.ring) || !isFree(world.mctx, c, 30).free) broken.push('centroid not on free ground');
    else if (world.spawnComp >= 0 && world.mctx.reach.compOf(c) !== world.spawnComp) broken.push('not reachable from Spawn');
    if (camp.free < p.room.count) broken.push(`free room ${camp.free} < ${p.room.count}`);
  }
  if (camp.cover > p.maxCover) broken.push(`cover ${(camp.cover * 100).toFixed(1)}% > ${(p.maxCover * 100).toFixed(1)}%`);
  return broken;
}

// ---- the whole request ------------------------------------------------------------------------------------------------------

/**
 * Decides every camp of the request.
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p validated params (defaults applied)
 * @returns {{ camps: object[], pairs: object[], world: object }} camps in the order of the `camps` list
 */
export function planCamps(ctx, p) {
  const entries = readEntries(ctx, p.camps);
  const world = buildWorld(ctx, p, entries);
  const visible = ctx.visibleModel();
  for (const e of entries) {
    if (e.around !== undefined || e.dir !== undefined) e.aroundPoint = e.around !== undefined ? ctx.point(e.around, `camps[${e.index}].around`) : world.territory.center;
    if (e.at !== undefined) e.atPoint = ctx.point(e.at, `camps[${e.index}].at`);
    if (e.atPoint && pointInEx(world.region, e.atPoint) < 0) ctx.fail(C.E_CAMP_REQUEST, `camps[${e.index}].at: [${Math.round(e.atPoint.x)}, ${Math.round(e.atPoint.y)}] lies outside the territory`, { where: { kind: 'op', index: ctx.index, name: ctx.opName } });
    // a zone or point of another feature that already has this name: the naming contract would refuse it at the end; say it before the search
    const clash = visible.zones.find((z) => z.name === e.name) ?? visible.points.find((pt) => pt.name === e.name);
    if (clash) ctx.fail(OPS_CODES.E_NAME_TAKEN, `camps[${e.index}]: a zone or point named "${e.name}" already exists on the map (not made by this op)`, { hint: 'names are contract names and must be unique: pick another name, or delete / rename the existing one' });
  }

  // previous camps of this feature: kept where they are unless rerolled (or pinned elsewhere now)
  const reroll = p.reroll === true ? new Set(entries.map((e) => e.name)) : new Set(Array.isArray(p.reroll) ? p.reroll : []);
  for (const name of reroll) if (!entries.some((e) => e.name === name)) ctx.fail(C.E_CAMP_REQUEST, `reroll: "${name}" is not one of the camps of this op`, { hint: `the camps are: ${entries.map((e) => `"${e.name}"`).join(', ')}` });
  const before = new Map(ctx.previous.shapes.filter((s) => s.kind === 'zone').map((s) => [s.raw.name, s.raw]));
  const decided = new Map();
  const others = [...world.others];
  const stable = [];
  for (const e of entries) {
    const raw = before.get(e.name);
    if (!raw || reroll.has(e.name) || !Array.isArray(raw.points) || raw.points.length < 3) continue;
    const ring = raw.points.map((q) => ({ x: q.x, y: q.y }));
    const facts = describeRing(ring);
    if (e.atPoint && dist(facts.centroid, e.atPoint) > 2.5) continue; // the pin changed: this camp is placed again
    const camp = { entry: e, name: e.name, slug: e.slug, ring, family: raw.family ?? 'kept', ...facts, cover: 0, free: 0, kept: true, pinned: e.at !== undefined, stats: { attempts: 0, feasible: 0, rejected: {} } };
    decided.set(e.name, camp);
    stable.push(camp);
  }
  // kept camps are judged against everything else (only a warning: they never move)
  const warnings = [];
  for (const camp of stable) {
    const against = [...others, ...stable.filter((s) => s !== camp)];
    camp.broken = checkKept(world, camp, against);
    if (camp.broken.length > 0) warnings.push(camp);
  }
  others.push(...stable.map((c) => ({ ...c, existing: false })));

  const used = new Set(stable.map((c) => c.family));
  for (const e of entries) {
    if (decided.has(e.name)) continue;
    const { camp, stats } = searchOne(world, e, others, used);
    if (!camp) {
      const top = Object.entries(stats.rejected).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}:${v}`).join(' ');
      ctx.fail(SHAPE_CODES.E_NO_CAMP_POSITION, `no position found for camp "${e.name}" in ${stats.attempts} attempts (rejections: ${top || 'none'})`, {
        where: { kind: 'op', index: ctx.index, name: ctx.opName },
        hint: (e.at !== undefined ? '"at" pins the position but the rules still apply there, the territory edge included ("edgeMargin" is the parameter to lower). ' : '') + advice(stats.rejected, world),
      });
    }
    camp.stats = stats;
    camp.pinned = e.at !== undefined;
    camp.kept = false;
    decided.set(e.name, camp);
    used.add(camp.family);
    others.push({ ...camp, existing: false });
  }

  const camps = entries.map((e) => decided.get(e.name));
  const pairs = [];
  for (let i = 0; i < camps.length; i++) {
    for (let j = i + 1; j < camps.length; j++) {
      pairs.push({ a: camps[i].name, b: camps[j].name, centres: Math.round(dist(camps[i].centroid, camps[j].centroid)), silhouette: Math.round(silhouetteDistance(camps[i].sig, camps[j].sig) * 1000) / 1000 });
    }
  }
  return { camps, pairs, world, warnings };
}

/** What to try next: the advice for the rules that rejected the most candidates (the first of them is the bottleneck, but an early cheap rule can hide a later one). */
function advice(rejected, world) {
  const { p } = world;
  const by = {
    outside: 'enlarge "within" / the direction sector (spread, minRadius), or move "around"',
    spacing: `lower "spacing" (${p.spacing}), place fewer camps, or enlarge the area`,
    gap: `lower "gap" (${p.gap})`,
    variety: `lower "variety.minDistance" (${p.variety.minDistance}), allow more "families", or place fewer camps`,
    cover: `raise "maxCover" (${p.maxCover}) or choose ground with fewer obstacles`,
    room: `lower "room.count" (${p.room.count}) / "room.radius" (${p.room.radius}), or choose open ground`,
    centroid: 'the camp centre fell on obstacles: choose open ground or use fewer obstacles there',
    unreachable: 'the camp lies in a pocket Spawn cannot reach: open a passage or choose other ground',
    area: 'the outline came out below 40,000 square units: raise "size"',
    shape: 'the outline recipe failed repeatedly: restrict "families"',
    edge: `lower "edgeMargin" (${p.edgeMargin})`,
  };
  // 'outside' is only the sampler missing the allowed area: name the RULES that rejected the most, unless nothing but sampling did
  const ranked = Object.entries(rejected).sort((x, y) => y[1] - x[1]);
  const rules = ranked.filter(([k]) => k !== 'outside').slice(0, 3);
  const picked = rules.length > 0 ? rules : ranked.slice(0, 1);
  if (picked.length === 0) return 'enlarge the area or lower the rules';
  return picked.map(([k]) => by[k] ?? `lower the margin of "${k}" in "avoid", or enlarge the area`).join('; or ');
}
