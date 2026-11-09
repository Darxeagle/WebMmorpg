// Post-op guards: rules that hold for EVERY op, checked on the structural diff of the op just run, so they cover
// creating ops, shape.set, shape.duplicate, replace-by-tag and future ops alike without each repeating them.
//
//   naming contract  unique zone names, unique point names (decorative kinds exempt), exactly one Spawn
//                    (kind and name), Home points named "<Npc> Home" with the NPC name verbatim
//   name lock        a zone/point name that existed when the batch started must not disappear without
//                    confirmRename / force on the op (the published map is looked up by these names)
//   territory        per shape kind (territoryPolicy.js): ignore / warn / error / clip; contract-named zones/points
//                    fully outside are always errors
//   budgets          > VERTEX_LIMIT vertices per shape warns
//
// (the id invariant, integrity.js, is checked by the engine next to these guards)
//
// A guard failure is an AgentError naming ops[i]: the whole batch is rolled back.

import { iterShapes } from '../doc/shapes.js';
import { coverageOf, classifyCoverage } from '../territory/coverage.js';
import { SPAWN_NAME, SPAWN_KIND, HOME_KIND, DEFAULT_DECORATIVE_POINT_KINDS, isHomeName, isSpawnish, contractNames, namingProblems } from '../kernel/contract.js';
import { referencePoint } from './transform.js';
import { OPS_CODES } from './codes.js';
import { VERTEX_LIMIT } from '../kernel/limits.js';
import { touchedEntries, insidePercent } from './util.js';

/** @param {import('../bridge/editorBridge.js').MapModel} model */
export function nameSets(model) {
  const names = contractNames(model);
  return { zones: new Set(names.zones), points: new Set(names.points) };
}

const decorative = (p) => DEFAULT_DECORATIVE_POINT_KINDS.includes(p.kind);

/** Number of Spawn-like points (name or kind Spawn). @param {import('../bridge/editorBridge.js').MapModel} model */
export function countSpawn(model) {
  return model.points.filter(isSpawnish).length;
}

/**
 * Naming contract + name lock.
 * @param {import('./context.js').OpContext} ctx
 * @param {import('../doc/diff.js').ModelDiff} diff diff of the op just run
 * @param {{ names: { zones: Set<string>, points: Set<string> }, spawn: number }} before state before the op
 */
export function checkContract(ctx, diff, before) {
  const { model } = ctx;
  // the contract is about names and kinds: only shapes created, or whose name/kind changed, are judged (a recolour
  // of a pre-existing twin must not trip over a duplicate the user made by hand)
  const touched = new Set([...diff.created, ...diff.changed.filter((e) => e.fields.some((f) => f === 'name' || f === 'kind'))].map((e) => e.id));
  const zones = model.zones.filter((z) => touched.has(z.id));
  const points = model.points.filter((p) => touched.has(p.id));
  const where = (kind, s) => ({ kind, id: s.id, name: s.name, ...(kind === 'point' ? { x: s.x, y: s.y } : {}) });

  // WHAT breaks the contract is decided once, by kernel/contract.js namingProblems (the validation checks read the
  // same facts); this guard only picks the facts about the shapes the op touched and says how the op fails
  const problems = zones.length + points.length > 0 ? namingProblems(model) : []; // nothing named was touched: nothing to judge
  const byShape = new Map();
  for (const f of problems) {
    const key = `${f.kind}:${f.index}`;
    if (!byShape.has(key)) byShape.set(key, []);
    byShape.get(key).push(f);
  }
  const factsOf = (kind, shape) => byShape.get(`${kind}:${(kind === 'zone' ? model.zones : model.points).indexOf(shape)}`) ?? [];

  for (const z of zones) {
    const f = factsOf('zone', z);
    if (f.some((x) => x.rule === 'empty')) ctx.fail(OPS_CODES.E_PARAM, 'a zone needs a non-empty name (zones are looked up by name)', { where: where('zone', z) });
    if (f.some((x) => x.rule === 'duplicate')) {
      ctx.fail(OPS_CODES.E_NAME_TAKEN, `a zone named "${z.name}" already exists`, { hint: 'zone names are contract names (the server finds zones by exact name) and must be unique; pick another name or edit the existing zone', where: where('zone', z) });
    }
  }
  for (const p of points) {
    const f = factsOf('point', p);
    if (f.some((x) => x.rule === 'empty')) ctx.fail(OPS_CODES.E_PARAM, 'a point needs a non-empty name', { where: where('point', p) });
    if (f.some((x) => x.rule === 'duplicate')) {
      ctx.fail(OPS_CODES.E_NAME_TAKEN, `a point named "${p.name}" already exists`, { hint: 'point names are contract names and must be unique (only decorative kinds such as Tower may repeat)', where: where('point', p) });
    }
    if (f.some((x) => x.rule === 'home_pattern' && x.reason !== 'bad-kind')) {
      ctx.fail(OPS_CODES.E_HOME, `a ${HOME_KIND} point must be named "<Npc> Home" with the NPC name verbatim, got "${p.name}"`, { hint: 'use home.set { npc, at }: it builds the name for you', where: where('point', p) });
    }
    if (f.some((x) => x.rule === 'spawn_variant' && (x.kindMismatch || x.nameMismatch))) {
      ctx.fail(OPS_CODES.E_SPAWN, `the spawn point must be named "${SPAWN_NAME}" with kind "${SPAWN_KIND}" (got name "${p.name}", kind "${p.kind}")`, { hint: 'use spawn.set { at }', where: where('point', p) });
    }
  }
  const spawns = model.points.filter(isSpawnish);
  if (spawns.length > 1 && points.some(isSpawnish)) {
    ctx.fail(OPS_CODES.E_SPAWN, `the map would have ${spawns.length} Spawn points; exactly one is allowed`, { hint: 'use spawn.set { at } to move the existing one', where: where('point', spawns[1]) });
  }
  if (before.spawn >= 1 && spawns.length === 0) {
    ctx.fail(OPS_CODES.E_SPAWN, `the ${SPAWN_NAME} point would be deleted or renamed`, { hint: 'the map must keep exactly one Spawn; use spawn.set { at } to move it' });
  }
  for (const z of zones) {
    if (problems.some((x) => x.rule === 'zone_point_clash' && x.name === z.name && !decorative(model.points[x.index]))) ctx.warn(OPS_CODES.W_NAME_SHARED, `zone "${z.name}" and a point share the name`, { where: where('zone', z), hint: 'zones and points are looked up in separate lists, but equal names are confusing' });
  }

  if (!ctx.confirm) {
    const after = nameSets(model);
    const lostZones = [...ctx.baseNames.zones].filter((n) => before.names.zones.has(n) && !after.zones.has(n));
    const lostPoints = [...ctx.baseNames.points].filter((n) => before.names.points.has(n) && !after.points.has(n));
    if (lostZones.length + lostPoints.length > 0) {
      const list = [...lostZones.map((n) => `zone "${n}"`), ...lostPoints.map((n) => `point "${n}"`)];
      ctx.fail(OPS_CODES.E_NAME_LOCKED, `would remove or rename ${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`, {
        hint: 'these names existed before this batch; if the change is intended pass confirmRename:true (shape.set / creating ops) or force:true (shape.delete), then update the Google Sheet rows and tests that reference the name',
      });
    }
  }
}

const isContractNamed = (entry) => entry.kind === 'zone' || (entry.kind === 'point' && (entry.name === SPAWN_NAME || isHomeName(entry.name)));

/**
 * Territory policy for the shapes the op created or moved, PER SHAPE KIND (territoryPolicy.js): a contract-named zone,
 * Spawn or Home completely outside is always an error; otherwise the kind's policy decides: ignore (a partial overhang is
 * not reported), warn (OPS-101 partly / OPS-102 completely outside), error (OPS-016), clip (polygons are cut when they are
 * created; whatever still sticks out is reported like warn). Findings are not capped here: the engine aggregates the repeated
 * ones of the whole apply into one diagnostic per code (kernel/aggregate.js).
 * @param {import('./context.js').OpContext} ctx
 * @param {import('../doc/diff.js').ModelDiff} diff
 */
export function checkTerritory(ctx, diff) {
  const territory = ctx.territory;
  if (!territory) return;
  const touched = touchedEntries(diff).filter((e) => e.kind !== 'bakedObstacle');
  if (touched.length === 0) return;
  const ids = new Set(touched.map((e) => e.id));
  const shapes = [...iterShapes(ctx.model)].filter((s) => ids.has(s.id));
  const coverage = classifyCoverage(coverageOf(territory, shapes));
  const views = new Map(shapes.map((s) => [s.id, s]));
  for (const entry of [...coverage.outside.map((e) => ({ ...e, full: true })), ...coverage.partial]) {
    const view = views.get(entry.id);
    const at = view ? referencePoint(view) : { x: 0, y: 0 };
    const where = { kind: entry.kind, id: entry.id, name: entry.name, x: Math.round(at.x), y: Math.round(at.y) };
    const label = `${entry.kind}${entry.name ? ` "${entry.name}"` : ''}`;
    const policy = ctx.policyFor(entry.kind);
    if (entry.full && isContractNamed(entry)) {
      ctx.fail(OPS_CODES.E_OUTSIDE, `${label} lies completely outside the territory`, { hint: 'a contract-named zone/point must be reachable: move it inside the territory (or enlarge the territory)', where });
    }
    if (policy === 'error') {
      ctx.fail(OPS_CODES.E_OUTSIDE, `${label} lies ${entry.full ? 'completely' : 'partly'} outside the territory (territory policy "error")`, { hint: 'move or shrink it, or set the batch "territory" policy of this kind to "warn", "clip" or "ignore"', where });
    }
    if (policy === 'ignore' && !entry.full) continue;
    if (entry.full) ctx.warn(OPS_CODES.W_TERRITORY_OUTSIDE, `${label} lies completely outside the territory (unreachable)`, { where, hint: 'move it inside or delete it', rank: 1 });
    else ctx.warn(OPS_CODES.W_TERRITORY_PARTIAL, `${label} lies partly outside the territory (${insidePercent(entry.inside)} inside)`, { where, rank: 1 - entry.inside });
  }
}

/** Vertex budget warning from the emitter's tally. @param {import('./context.js').OpContext} ctx */
export function checkBudgets(ctx) {
  const e = ctx.emit;
  if (e.overLimit > 0) {
    ctx.warn(OPS_CODES.W_TOO_MANY_VERTICES, `${e.overLimit} shape(s) have more than ${VERTEX_LIMIT} vertices (most: ${e.maxVertices})`, { hint: 'use fewer points, a smaller "n" or a larger arcTolerance; heavy outlines slow the client and the server navmesh' });
  }
}
