// obst.*: obstacles. The server collides with the RAW merged obstacles (padded by the navmesh); the client draws the
// BAKED obstacles when there are any (compileClientMap passes them through). A stale bake therefore shows one set of
// walls to the player while the server enforces another.

import { makeFinding, q, num, round } from '../report.js';
import { findSealedGaps } from '../passages.js';
import { subjectOf, centreOfPoints } from './util.js';
import { isDrawnOnly, isVisualCut } from '../../doc/shapes.js';
import { checkBakedStale } from '../../compile/stale.js';
import { interiorPoint } from '../../geom/region.js';
import { carriesKindFlags } from '../../bridge/editorBridge.js';

export const checks = [
  {
    id: 'obst.flags_effective',
    run(ctx) {
      // passable / shootThrough are EFFECTIVE: a passable obstacle is left out of the navmesh (and so of every reachability check), a shoot-through one out of the
      // sight layer. One aggregated note, not one per obstacle: an agent that flagged a wall by mistake sees the consequence here.
      // A vegetation polygon that carries exactly the flags its kind is meant to carry (a Bushes: passable and shootThrough, stored by bushes.add) is by design: no note for it.
      // A drawn-only obstacle (passable + shootThrough: a roof, a hill) and every Hole are by design (look.hole_flags judges a Hole's flags): no note for them either.
      const flagged = ctx.shapes.filter((s) => (s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'grid') && (s.raw.passable === true || s.raw.shootThrough === true) && !carriesKindFlags(s.raw) && !(isDrawnOnly(s.raw) || isVisualCut(s.raw)));
      if (flagged.length === 0) return [];
      const passable = flagged.filter((s) => s.raw.passable === true).length;
      const shoot = flagged.filter((s) => s.raw.shootThrough === true).length;
      const first = flagged[0];
      const where = first.polygon ? centreOfPoints(first.polygon) : null;
      return [
        makeFinding('obst.flags_effective', `${flagged.length} obstacle(s) carry passable (${passable}) or shootThrough (${shoot}): a passable one is no wall for walking, a shoot-through one stops no shots and no sight`, {
          subject: { kind: first.kind, id: first.raw.id, ...(first.name ? { name: first.name } : {}) },
          location: where,
          data: { obstacles: flagged.length, passable, shootThrough: shoot },
          suggest: { text: 'check they are meant: fences and water barriers are shoot-through on purpose; a passable wall can be walked through' },
        }),
      ];
    },
  },
  {
    id: 'obst.baked_stale',
    run(ctx, opts) {
      if (!ctx.built.ok) return [];
      // the one stale-bake predicate (compile/stale.js, also PRV-101); nothing saved at all is not a finding here: the clients
      // fall back to the raw obstacles (the preview still says "not compiled yet")
      const res = checkBakedStale(ctx.model, ctx.built.value.baked);
      if (!res.stale || res.reason === 'none-saved') return [];
      const rawArea = res.fresh.area;
      const base = Math.max(rawArea, res.saved.area, 1);
      const what = res.reason === 'obstacles-removed'
        ? `the baked obstacles (what the client draws) still hold ${res.saved.polygons} polygon(s) but the raw obstacles (what the server uses) are gone`
        : res.differingArea > 1
          ? `the baked obstacles (what the client draws) differ from the raw obstacles (what the server uses) by ${num(res.differingArea)} u^2 (${round((res.differingArea / base) * 100, 1)}%)`
          : 'the baked obstacles (what the client draws) have other colours than the raw obstacles (what the server uses)';
      // under --strict this warning is an error: say that it is the normal state after an obstacle edit and what clears it
      const strictNote = opts.strict ? ' (--strict makes this an error; it is the expected state right after obstacle edits until compile runs, and publish compiles first)' : '';
      return [
        makeFinding('obst.baked_stale', `${what}: the player would see walls that are not there or miss ones that are. Run "compile <map>" to refresh the baked obstacles${strictNote}`, {
          subject: { kind: 'bakedObstacle' },
          location: interiorPoint(res.diff),
          data: { differingArea: Math.round(res.differingArea), rawArea: Math.round(rawArea), bakedPolygons: ctx.model.bakedObstacles.length },
          suggest: { text: 'run: compile <map>  (it re-bakes the obstacles by colour)' },
        }),
      ];
    },
  },
  {
    id: 'obst.sealed_gap',
    run(ctx, opts) {
      if (!ctx.built.ok) return [];
      return findSealedGaps(ctx).map((g) =>
        makeFinding('obst.sealed_gap', `a gap of about ${g.gap} units near ${g.x},${g.y} between ${g.obstacles.length > 0 ? g.obstacles.join(' and ') : 'two obstacles'} looks open but is sealed in the navmesh (each obstacle keeps ${ctx.padding} units clear, so a gap under ${2 * ctx.padding} is a wall)`, {
          location: { x: g.x, y: g.y, bbox: g.bbox },
          weight: 2 * ctx.padding - g.gap, // the narrower, the worse
          data: { gap: g.gap, area: g.area, sealedBelow: 2 * ctx.padding, obstacles: g.obstacles },
          suggest: { text: `widen the gap to at least ${opts.minCorridor} units or close it completely` },
        }),
      );
    },
  },
  {
    id: 'obst.grid_noop',
    run(ctx) {
      const out = [];
      ctx.model.grids.forEach((g, index) => {
        if (!Array.isArray(g.walls) || g.walls.length === 0) return;
        const wallCells = g.walls.filter(Boolean).length;
        if (wallCells !== 0 && wallCells !== g.walls.length) return;
        out.push(
          makeFinding('obst.grid_noop', `grid ${g.name ? q(g.name) : `#${index}`} has ${wallCells === 0 ? 'no wall cells (it blocks nothing)' : 'only wall cells (it is a solid block: use a rect)'}`, {
            subject: subjectOf('grid', g, index),
            location: { x: g.centerX, y: g.centerY },
            data: { wallCells, cells: g.walls.length },
          }),
        );
      });
      return out;
    },
  },
];
