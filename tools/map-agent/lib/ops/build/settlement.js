// The settlement builder: a walled hamlet as ONE feature made of parts (ground, streets, plaza, lanes, walls, towers, gates, one part per house).
//
//   1. the outline (a seeded blob around `at`, or any ShapeSpec) is the centre line of the wall; gates are resolved on it
//   2. the layout (geom/layout.js) places the named buildings on the ground inside the wall, every door facing a clear lane to the plaza or a street
//   3. when they do NOT all fit the op refuses (OPS-126) and says which radius would: a search over the size of the outline with the same layout
//   4. the pieces are created in painter order, each in a part of its own so ids stay stable when gates, buildings or options change:
//        ground, streets, plaza (+ zone only when named), lanes, walls (+ towers), gates, houses~<slug>
//
// Everything reuses the builders of wall.add and building.add (build/wall.js, build/building.js): nothing is re-invoked as an op.

import { blobPolygon, smoothPath, centroid, toRegion, regularPolygon, dedupeRing, area } from '../../geom/poly.js';
import { offsetRegions } from '../../geom/clip.js';
import { cumulative } from '../../geom/path.js';
import { layoutBuildings, estimateRadius } from '../../geom/layout.js';
import { readSmooth } from '../points.js';
import { partLabel } from '../feature.js';
import * as P from '../params.js';
import { STRUCTURE_CODES as C } from '../codes.structures.js';
import { resolveGaps } from './gaps.js';
import { buildWall, emitGateMarkers, emitTowerMarkers, DEFAULT_WALL_COLOR } from './wall.js';
import { planBuilding, buildBuilding, describeBuilding, facingRotation, readFloor, DEFAULT_FLOOR_COLOR } from './building.js';

export const DEFAULTS = Object.freeze({
  thickness: 25,
  wallClearance: 78,
  buildingGap: 78,
  plazaMargin: 10,
  laneWidth: 80,
  streetClear: 90,
  plazaR: 90,
  streetWidth: 70,
  laneWidthPaint: 36,
  groundColor: '#9c8a5e',
  plazaColor: '#d8c398',
  streetColor: '#b59b6a',
  roughness: 0.12,
  vertices: 28,
  gateWidth: 90,
  maxRadius: 2400,
  searchBudget: 600000,
});

const DIR_WORD = { N: 'North', NE: 'Northeast', E: 'East', SE: 'Southeast', S: 'South', SW: 'Southwest', W: 'West', NW: 'Northwest' };

/** The default name of a gate: "<name> South Gate" for a compass gap, "<name> Gate 2" for any other. */
function gateName(settlement, gap, index) {
  if (gap.name !== undefined) return gap.name;
  if (gap.dir !== undefined) return `${settlement} ${DIR_WORD[gap.dir]} Gate`;
  return `${settlement} Gate ${index + 1}`;
}

/** Scales a ring about a centre. */
const scaleRing = (ring, c, f) => ring.map((p) => ({ x: c.x + (p.x - c.x) * f, y: c.y + (p.y - c.y) * f }));

/**
 * The outline of the settlement at a size factor `f` (1 = as asked): the blob (same seed, so the same shape, scaled), or the given outline scaled about the centre.
 * @returns {{ ring: {x:number,y:number}[], centre: {x:number,y:number} }}
 */
function outlineAt(ctx, p, base, f) {
  if (base.kind === 'blob') {
    const rng = ctx.pinnedRng('settlement-outline', p.outlineSeed, 'outline');
    return { ring: dedupeRing(blobPolygon({ cx: base.centre.x, cy: base.centre.y, rx: base.rx * f, ry: base.ry * f, n: DEFAULTS.vertices, roughness: p.roughness ?? DEFAULTS.roughness, octaves: 2, rng })), centre: base.centre };
  }
  return { ring: f === 1 ? base.ring : scaleRing(base.ring, base.centre, f), centre: base.centre };
}

/**
 * Everything the layout needs at size factor `f`: wall centre line, resolved gates, plaza, streets, inner ground. `ctx` may be a quiet clone (no warnings) for the search.
 */
function planAt(ctx, p, cfg, base, f) {
  const { ring, centre } = outlineAt(ctx, p, base, f);
  const smooth = readSmooth(p.smooth);
  const path = smooth ? smoothPath(ring, { ...smooth, closed: true }) : ring;
  const info = cumulative(path, true);
  const plazaAt = cfg.plaza ? cfg.plaza.at ?? centre : centre;
  const plaza = cfg.plaza ? { x: plazaAt.x, y: plazaAt.y, r: cfg.plaza.r, margin: cfg.layout.plazaMargin } : null;
  let resolved = { placed: [], merged: [] };
  if (cfg.wall) resolved = resolveGaps(ctx, cfg.gates, { path, closed: true, info, origin: centre, control: ring, thickness: cfg.wall.thickness, rel: 'gates' });
  const hub = plaza ?? { x: centre.x, y: centre.y };
  const streets = resolved.placed.map((g) => ({ a: { x: g.x, y: g.y }, b: { x: hub.x, y: hub.y }, w: cfg.layout.streetClear }));
  const inset = (cfg.wall ? cfg.wall.thickness / 2 : 0) + cfg.layout.wallClearance;
  const inner = offsetRegions([toRegion(path)], -inset, { join: 'round', arcTolerance: 1.5 });
  return { ring, path, info, centre, plaza, resolved, streets, inner };
}

/** The mean radius of a ring (the radius of the circle with the same area). */
const meanRadius = (ring) => Math.sqrt(area(ring) / Math.PI);

/**
 * The smallest wall size (as a factor of the one asked for) at which every slot fits: a scan upwards in steps of 25 units (4 percent for a big wall) with the greedy
 * layout, which is not strictly monotone in the size, so the FIRST size that works is reported, not a bisected one. The scan starts near the area estimate (no wall
 * much smaller than that can hold the footprints) and stops at a fixed work budget (candidate positions x slots), so a hopeless request is refused fast and the
 * answer never depends on the clock. Uses a coarser candidate grid than the real layout (a fit found here is a fit for the real one, which has more candidates).
 * @returns {{ fit: number|null, rough: number, scannedTo: number }} fit: the factor, or null when none was found within the limits; rough: the area estimate of the radius
 */
function searchFit(ctx, p, cfg, base, layoutFor, radiusNow, slots) {
  const quiet = Object.create(ctx);
  quiet.warn = () => {};
  const STEP = 45;
  const fits = (f) => {
    const plan = planAt(quiet, p, cfg, base, f);
    if (plan.inner.length === 0) return false;
    return layoutFor(plan, STEP).failed.length === 0;
  };
  const size0 = base.kind === 'blob' ? Math.max(base.rx, base.ry) : radiusNow;
  const k = size0 / Math.max(1, radiusNow); // the size parameter per unit of mean radius
  const unit = Math.max(25, Math.round((size0 * 0.04) / 25) * 25);
  const rough = estimateRadius({ slots, plazaR: cfg.plaza ? cfg.plaza.r : 0, buildingGap: cfg.layout.buildingGap, wallClearance: cfg.layout.wallClearance, thickness: cfg.wall ? cfg.wall.thickness : 0, gates: cfg.gates.length });
  const limit = DEFAULTS.maxRadius * k;
  let size = Math.max(size0 + unit, Math.floor((rough * 0.8 * k) / unit) * unit);
  let spent = 0;
  for (; size <= limit + unit; size += unit) {
    const cost = ((2 * (size / k)) / STEP) ** 2 * Math.max(1, slots.length);
    if (spent > 0 && spent + cost > DEFAULTS.searchBudget) break;
    spent += cost;
    if (fits(size / size0)) return { fit: size / size0, rough, scannedTo: size / k };
  }
  return { fit: null, rough, scannedTo: Math.min(size, limit) / k };
}

/**
 * Builds the settlement.
 * @param {import('../context.js').OpContext} ctx
 * @param {any} p the op params (schema defaults applied)
 * @returns {{ summary: string, details: object }}
 */
export function buildSettlement(ctx, p) {
  const name = p.name;
  // ---- configuration (every default in one place) -----------------------------------------------------------------
  const wallOn = p.wall !== false;
  const wallCfg = wallOn ? { thickness: p.wall?.thickness ?? DEFAULTS.thickness, color: p.wall?.color ?? DEFAULT_WALL_COLOR, towers: p.wall?.towers ?? null } : null;
  const layout = {
    wallClearance: p.layout?.wallClearance ?? DEFAULTS.wallClearance,
    buildingGap: p.layout?.buildingGap ?? DEFAULTS.buildingGap,
    plazaMargin: p.layout?.plazaMargin ?? DEFAULTS.plazaMargin,
    laneWidth: p.layout?.laneWidth ?? DEFAULTS.laneWidth,
    streetClear: p.layout?.streetClear ?? DEFAULTS.streetClear,
  };
  const plazaCfg = p.plaza === false ? null : { r: p.plaza?.r ?? DEFAULTS.plazaR, color: p.plaza?.color ?? DEFAULTS.plazaColor, zone: p.plaza?.zone, at: p.plaza?.at !== undefined ? ctx.point(p.plaza.at, 'plaza.at') : null };
  const gatesIn = !wallOn ? [] : p.gates ?? [{ dir: 'S', width: DEFAULTS.gateWidth }];
  const gates = gatesIn.map((g, i) => ({ ...g, width: g.width ?? DEFAULTS.gateWidth, kind: g.kind ?? 'Gate', guards: g.guards ?? 0, name: gateName(name, g, i) }));
  const cfg = { wall: wallCfg, layout, plaza: plazaCfg, gates };
  if (!wallOn && !plazaCfg) ctx.fail(C.E_PATH, 'wall: false and plaza: false leave nothing to arrange the buildings around', { hint: 'keep the plaza (the buildings face it) or the wall (its gates and streets)' });

  // ---- the outline ------------------------------------------------------------------------------------------------
  let base;
  if (p.outline !== undefined) {
    const region = ctx.shape(p.outline, 'outline');
    if (region.length !== 1 || region[0].holes.length > 0) ctx.fail(C.E_PATH, `outline: the shape must be ONE area without holes (it resolves to ${region.length} area(s))`, { hint: 'use one connected shape, or leave outline out and give radius' });
    const ring = dedupeRing(region[0].points);
    base = { kind: 'ring', ring, centre: p.at !== undefined || p.cx !== undefined ? P.readCentre(ctx, p) : centroid(ring) };
  } else {
    const c = P.readCentre(ctx, p);
    base = { kind: 'blob', centre: c, rx: p.rx ?? p.radius, ry: p.ry ?? p.radius };
  }
  const first = planAt(ctx, p, cfg, base, 1);
  const radiusNow = meanRadius(first.ring);

  // ---- the buildings ------------------------------------------------------------------------------------------------
  const plans = (p.buildings ?? []).map((b, i) => {
    const bn = b.name ?? `${name} House ${i + 1}`;
    return { spec: b, name: bn, plan: planBuilding(ctx, { name: bn, size: b.size, w: b.w, h: b.h, cellSize: b.cellSize, door: b.door?.width, enterable: b.enterable }, `buildings[${i}].size`) };
  });
  const slotsOf = (plan) =>
    plans.map((b, i) => {
      const pin = b.spec.at !== undefined ? { ...ctx.point(b.spec.at, `buildings[${i}].at`), rot: b.spec.face !== undefined || b.spec.rot !== undefined ? facingRotation(ctx, b.spec, ctx.point(b.spec.at, `buildings[${i}].at`), `buildings[${i}].face`) : undefined } : undefined;
      return { index: i, name: b.name, w: b.plan.w, h: b.plan.h, ...(pin ? { pin: { x: Math.round(pin.x), y: Math.round(pin.y), rot: pin.rot } } : {}) };
    });
  const layoutFor = (plan, step) => {
    const slots = slotsOf(plan);
    return layoutBuildings({
      inner: plan.inner,
      plaza: plan.plaza,
      streets: plan.streets,
      slots,
      buildingGap: layout.buildingGap,
      laneWidth: layout.laneWidth,
      rng: ctx.pinnedRng('settlement-layout', p.layoutSeed, 'layout'),
      step,
    });
  };
  const run = plans.length > 0 && first.inner.length > 0 ? layoutFor(first, 30) : { placed: [], failed: plans.length > 0 ? plans.map((b, i) => ({ slot: { index: i, name: b.name, w: b.plan.w, h: b.plan.h }, reason: 'the wall leaves no free ground inside', tally: {} })) : [], lanes: [] };
  let skipped = [];
  if (run.failed.length > 0) {
    const pinned = run.failed.filter((f) => f.pinned);
    if (p.onFail === 'skip') {
      skipped = run.failed;
      for (const f of skipped) ctx.warn(C.W_SLOT_SKIPPED, `"${f.slot.name}" (${f.slot.w} x ${f.slot.h}) was skipped: ${f.reason}`, { rank: f.slot.w });
    } else {
      const f = run.failed[0];
      const names = run.failed.map((x) => `"${x.slot.name}"`).join(', ');
      if (pinned.length > 0) {
        ctx.fail(C.E_NO_FIT, `buildings[${pinned[0].slot.index}] "${pinned[0].slot.name}": ${pinned[0].reason}`, { hint: 'move the building (at), drop the pin so the layout can choose a spot, or enlarge the settlement' });
      }
      const { fit, rough, scannedTo } = searchFit(ctx, p, cfg, base, layoutFor, radiusNow, plans.map((b) => ({ w: b.plan.w, h: b.plan.h })));
      let how;
      if (fit === null) how = `No radius up to about ${Math.round(scannedTo / 25) * 25} was found that holds them all (the area alone asks for about ${Math.round(rough / 25) * 25}): drop buildings, make them smaller, or give a bigger outline`;
      else {
        const ceil25 = (v) => Math.ceil(v / 25) * 25;
        const base0 = base.kind === 'blob' ? Math.max(base.rx, base.ry) : radiusNow;
        // verify the figure with the real layout (the search used a coarser grid), growing it by 25 until it holds
        let g = Math.max(fit, ceil25(base0 * fit) / base0);
        const quiet = Object.create(ctx);
        quiet.warn = () => {};
        for (let i = 0; i < 10; i++) {
          const plan = planAt(quiet, p, cfg, base, g);
          if (plan.inner.length > 0 && layoutFor(plan, 30).failed.length === 0) break;
          g += 25 / base0;
        }
        if (base.kind === 'blob') how = p.radius !== undefined ? `A radius of about ${ceil25(p.radius * g)} would fit all ${plans.length} buildings (now ${p.radius})` : `rx ${ceil25(p.rx * g)} and ry ${ceil25(p.ry * g)} would fit all ${plans.length} buildings (now ${p.rx} and ${p.ry})`;
        else how = `Scale the outline by about ${Math.round(g * 100) / 100} (a mean radius of about ${ceil25(radiusNow * g)} instead of ${Math.round(radiusNow)}) to fit all ${plans.length} buildings`;
      }
      ctx.fail(
        C.E_NO_FIT,
        `${run.failed.length} of ${plans.length} building(s) do not fit inside the wall with ${layout.buildingGap} units of clear street between them and ${layout.wallClearance} to the wall: ${names}; the first one, ${f.slot.w} x ${f.slot.h}: ${f.reason}. ${how}.`,
        { hint: fit === null ? 'drop buildings, shrink them (size 175 is the smallest full house) or pass onFail: "skip"' : `raise the radius as stated, make the buildings smaller, or pass onFail: "skip" to build the ones that fit` },
      );
    }
  }

  // ---- emission, in painter order -------------------------------------------------------------------------------------
  const { path, info, centre, plaza, resolved, streets } = first;
  const ground = p.ground === false ? null : { color: p.ground?.color ?? DEFAULTS.groundColor };
  const streetsCfg = p.streets === false || streets.length === 0 ? null : { width: p.streets?.width ?? DEFAULTS.streetWidth, color: p.streets?.color ?? DEFAULTS.streetColor };
  const lanesCfg = p.lanes === false ? null : { width: p.lanes?.width ?? DEFAULTS.laneWidthPaint, color: p.lanes?.color ?? streetsCfg?.color ?? DEFAULTS.streetColor };
  const counts = { streets: 0, lanes: 0 };
  if (ground) ctx.part('ground', () => ctx.emit.polygons([toRegion(path)], { as: 'colorZone', name: `${name} Ground`, color: ground.color, extra: { role: 'ground' }, rel: 'ground' }));
  if (streetsCfg) {
    ctx.part('streets', () => {
      resolved.placed.forEach((g, i) => {
        ctx.emit.road({ path: [{ x: g.x, y: g.y }, { x: (plaza ?? centre).x, y: (plaza ?? centre).y }], width: streetsCfg.width, color: streetsCfg.color, name: `${name} Street ${i + 1}`, extra: { role: 'street' } });
        counts.streets += 1;
      });
    });
  }
  if (plaza) {
    ctx.part('plaza', () => {
      const disc = [toRegion(regularPolygon({ cx: plaza.x, cy: plaza.y, r: plazaCfg.r, sides: 32, rotDeg: 0 }))];
      ctx.emit.polygons(disc, { as: 'colorZone', name: `${name} Plaza`, color: plazaCfg.color, extra: { role: 'plaza' }, rel: 'plaza' });
      if (plazaCfg.zone) ctx.emit.zone(disc, { name: plazaCfg.zone, kind: 'Plaza', extra: { role: 'plaza' }, rel: 'plaza.zone' });
    });
  }
  if (lanesCfg && run.lanes.length > 0) {
    ctx.part('lanes', () => {
      run.lanes.forEach((l, i) => {
        ctx.emit.road({ path: [l.a, l.b], width: lanesCfg.width, color: lanesCfg.color, name: `${name} Lane ${i + 1}`, extra: { role: 'street' } });
        counts.lanes += 1;
      });
    });
  }
  let wall = null;
  let gateMarkers = { gates: 0, guards: 0 };
  if (wallCfg) {
    ctx.part('walls', () => {
      wall = buildWall(ctx, { path, closed: true, thickness: wallCfg.thickness, join: p.smooth ? 'round' : 'miter', gaps: cfg.gates, resolved, towers: wallCfg.towers, role: 'wall', name: `${name} Wall`, color: wallCfg.color, kind: 'Wall', rel: 'outline' });
    });
    if (resolved.placed.length > 0) ctx.part('gates', () => (gateMarkers = emitGateMarkers(ctx, wall.gaps, { clockwise: wall.clockwise, thickness: wallCfg.thickness, towerSize: wallCfg.towers ? wall.size : 0 })));
    if (wallCfg.towers?.marker && wall.towers.length > 0) ctx.part('towers', () => emitTowerMarkers(ctx, wall.towers, { name: `${name} Wall` }));
  }
  const built = [];
  if (run.placed.length > 0) {
    const used = new Set();
    ctx.part('houses', () => {
      for (const entry of run.placed) {
        const b = plans[entry.slot.index];
        const label = partLabel(b.name, { max: 24, fallback: `b${entry.slot.index + 1}`, used });
        ctx.part(label, () => {
          const house = buildBuilding(ctx, {
            plan: b.plan,
            at: { x: entry.x, y: entry.y },
            rot: entry.rot,
            wallColor: b.spec.wallColor,
            floor: b.spec.ruin ? (b.spec.floor === undefined ? null : readFloor(b.spec.floor, DEFAULT_FLOOR_COLOR)) : readFloor(b.spec.floor, DEFAULT_FLOOR_COLOR),
            points: b.spec.points,
            ruin: b.spec.ruin ?? null,
            ruinSeed: b.spec.ruinSeed,
            enterable: b.spec.enterable,
            home: b.spec.home ?? null,
          });
          house.plan = b.plan;
          house.label = label;
          built.push(house);
        });
      }
    });
  }
  if (gateMarkers.guards > 0) ctx.warn(C.I_GUARDS, `${gateMarkers.guards} GateGuard post(s) created: each Guard NPC template of this map spawns once per GateGuard point`, { level: 'info' });

  const footprintArea = built.reduce((n, b) => n + b.w * b.h, 0);
  const innerArea = first.inner.reduce((n, e) => n + area(e.points), 0);
  const bits = [`settlement "${name}": radius ~${Math.round(radiusNow)}`, `${built.length}/${plans.length} building(s)`];
  if (wall) bits.push(`${wall.shapes.length} wall piece(s), ${resolved.placed.length} gate(s)`);
  if (gateMarkers.guards > 0) bits.push(`${gateMarkers.guards} guard post(s)`);
  if (plaza) bits.push(`plaza r ${plazaCfg.r}${plazaCfg.zone ? ` (zone "${plazaCfg.zone}")` : ''}`);
  if (counts.streets + counts.lanes > 0) bits.push(`${counts.streets} street(s), ${counts.lanes} lane(s)`);
  if (skipped.length > 0) bits.push(`${skipped.length} skipped`);
  return {
    summary: bits.join(', '),
    details: {
      centre: { x: Math.round(centre.x), y: Math.round(centre.y) },
      radius: Math.round(radiusNow),
      outline: { kind: base.kind, vertices: first.ring.length },
      wall: wall ? { pieces: wall.shapes.length, length: Math.round(info.total) } : null,
      gates: wall ? wall.gaps.map((g) => ({ name: g.name, x: Math.round(g.x), y: Math.round(g.y), width: g.width, clear: g.face, source: g.source, ...(g.guards > 0 ? { guards: g.guards } : {}) })) : [],
      plaza: plaza ? { x: Math.round(plaza.x), y: Math.round(plaza.y), r: plazaCfg.r, ...(plazaCfg.zone ? { zone: plazaCfg.zone } : {}) } : null,
      buildings: built.map((b) => ({ ...describeBuilding(b), label: b.label })),
      skipped: skipped.map((f) => ({ name: f.slot.name, reason: f.reason })),
      capacity: { placed: built.length, requested: plans.length, freeGroundArea: Math.round(innerArea), footprintArea: Math.round(footprintArea), fill: innerArea > 0 ? Math.round((footprintArea / innerArea) * 100) / 100 : 0 },
      lanes: run.lanes.length,
    },
  };
}

