// barrier.add: the INVISIBLE BARRIER that makes water block. Water itself (lake.add / river.add) is ground paint only; the agent lays a barrier over
// it with this op: an obstacle polygon (hole-free pieces, at most PIECE_VERTICES vertices each) that is `invisible` by default (left out of the client
// file, kept in the server file), so it stops walking; by default (`shootThrough: true`) shots and sight pass over it, with `shootThrough: false` it also stops line of sight.
//
// The area is any ShapeSpec (usually "@lake.water" / "@river.water": the outline of the water paint), pulled in by `inset` (like the bank inset: the
// barrier edge sits just inside the painted edge). The openings are subtracted from it:
//   - `crossings`: a feature (or several) whose shapes with the role ford / bridge are the openings (the paint strip of a crossing IS its opening);
//   - `cut`: further shapes to subtract (a hand-drawn gap).
// Every opening is a straight corridor of constant width, so the walkable gap between the two barrier pieces is exactly the crossing width.
// Then the barrier is clipped to the territory (shrunk by 2) and, with `sealEdge`, the wedges that its end leaves against the territory edge (a river
// that meets the edge at a sharp angle leaves a dead-end sliver of walkable ground thinner than the minimum corridor) are filled with barrier.

import { booleanRegions, offsetRegions, simplifyRegions, chunkByVertices, closeRegions, openRegions } from '../../geom/clip.js';
import { boundsOfRegions, totalArea, toRegion, boxRing } from '../../geom/poly.js';
import { obstacleFlagsOf } from '../../doc/shapes.js';
import { outlineRegions } from '../shapeSpec.js';
import { OPS_CODES } from '../codes.js';
import { WATER_CODES } from '../codes.water.js';

/** The territory is inset by this much before the barrier is clipped to it: the walkable area is already inset by the padding, so nothing is lost. */
const TERRITORY_INSET = 2;
const OPENING_ROLES = new Set(['ford', 'bridge']);
/** Filled wedges smaller than this (square units) are rounding noise of the closing, not wedges. */
const MIN_WEDGE_AREA = 20;

/**
 * The wedges between the barrier and the territory edge that are narrower than the minimum corridor: closing(barrier + outside) minus the outside minus the
 * closing of the barrier alone (so a gap BETWEEN barrier pieces, a deliberate narrow ford, is never closed), minus the openings.
 * @returns {import('../../geom/poly.js').ExPolygon[]} what to add to the barrier
 */
function edgeWedges(ctx, region, openings) {
  const radius = ctx.minCorridor / 2 - 1; // a gap of 75 or more is left alone
  const b = boundsOfRegions(region);
  if (!b) return [];
  const pad = radius * 4;
  const box = boxRing({ minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad });
  const outside = booleanRegions('difference', [toRegion(box)], ctx.territory.insetRegion(TERRITORY_INSET));
  if (outside.length === 0) return [];
  const close = (regions) => closeRegions(regions, radius, { join: 'round' });
  // what the closing of barrier + outside fills, except what the closing of either alone fills (the outside has hairline notches of its own, and a gap
  // between barrier pieces is no wedge)
  const together = close(booleanRegions('union', [...region, ...outside]));
  let fill = booleanRegions('difference', together, [...close(outside), ...close(region)]);
  if (openings.length > 0) fill = booleanRegions('difference', fill, openings);
  // opening by 1.5 removes the hairlines the arcs of the closing leave along the edges
  fill = openRegions(fill, 1.5, { join: 'round' });
  return fill.filter((ex) => totalArea([ex]) >= MIN_WEDGE_AREA);
}

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of barrier.add
 * @returns {{ summary: string, details: object }}
 */
export function buildBarrier(ctx, p) {
  let region = booleanRegions('union', ctx.shape(p.shape, 'shape')); // overlapping chunks of a river merge before they are shrunk
  if (region.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, 'shape: the shape is empty');
  if (p.inset > 0) {
    region = simplifyRegions(offsetRegions(region, -p.inset, { join: 'round' }), 0.8);
    if (region.length === 0) {
      ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `shape: the water is narrower than twice the inset (${p.inset}): nothing is left to block`, { hint: 'use a smaller inset, or a wider water' });
    }
  }

  // ---- openings ---------------------------------------------------------------------------------------------------
  const openings = [];
  let fromCrossings = 0;
  if (p.crossings !== undefined) {
    const found = ctx.select(p.crossings, 'crossings', { allowEmpty: true }).filter((s) => OPENING_ROLES.has(s.raw.role) && s.kind !== 'point');
    if (found.length === 0) {
      ctx.warn(WATER_CODES.W_BARRIER_CLOSED, 'crossings: the reference matches no ford or bridge shape, so this barrier has no opening from it', { rank: 1 });
    }
    for (const s of found) openings.push(...outlineRegions(ctx, [s], 'crossings'));
    fromCrossings = found.length;
  }
  (p.cut ?? []).forEach((spec, i) => openings.push(...ctx.shape(spec, `cut[${i}]`)));
  if (openings.length > 0) region = booleanRegions('difference', region, openings);

  // ---- territory, wedges, pieces ----------------------------------------------------------------------------------------
  let wedges = 0;
  if (p.clip !== false && ctx.territory) {
    region = ctx.territory.clipRegions(region, { inset: TERRITORY_INSET });
    if (p.sealEdge !== false && region.length > 0) {
      const fill = edgeWedges(ctx, region, openings);
      wedges = fill.length;
      if (fill.length > 0) {
        // grown by 2 so it overlaps the barrier (no hairline seam, no enclosed hole), then trimmed to the territory again
        region = ctx.territory.clipRegions(booleanRegions('union', [...region, ...offsetRegions(fill, 2, { join: 'round' })]), { inset: TERRITORY_INSET });
      }
    }
  }
  region = simplifyRegions(region, 0.8);
  const made = ctx.emit.polygons(chunkByVertices(region).pieces, {
    as: 'polygon',
    name: p.name,
    color: p.color,
    kind: p.kind,
    flags: obstacleFlagsOf(p),
    extra: { ...(p.extra ?? {}), role: 'obstacle' },
    rel: 'shape',
  });

  // the one advisory: what the barrier does to walking and to shots (it must not disappear after the apply that made it)
  if (made.length > 0) {
    const sight = p.shootThrough === false ? 'it also stops line of sight (skills with an aim point cannot be cast across it)' : 'shots and aimed skills pass over it (shootThrough)';
    const walk = p.passable === true ? 'you can walk through it (passable), ' : 'it stops walking, ';
    ctx.warn(WATER_CODES.I_BARRIER_SIGHT, `barrier of ${made.length} piece(s): ${walk}${sight}`, { level: 'info' });
  }
  const cuts = (p.cut ?? []).length;
  const openingNote = fromCrossings > 0 || cuts > 0 ? `, ${fromCrossings} crossing opening(s)${cuts > 0 ? ` + ${cuts} cut(s)` : ''}` : ', no openings';
  return {
    summary: `barrier: ${made.length} piece(s)${openingNote}${wedges > 0 ? `, ${wedges} edge wedge(s) sealed` : ''}; ${p.passable === true ? 'walk-through' : 'stops walking'}${p.shootThrough === false ? ' and sight' : ', shots pass'}${p.invisible === false ? '' : ' (invisible: not drawn by the clients)'}`,
    details: { pieces: made.length, vertices: made.reduce((n, s) => n + s.points.length, 0), openings: fromCrossings, cuts, inset: p.inset, wedgesSealed: wedges },
  };
}
