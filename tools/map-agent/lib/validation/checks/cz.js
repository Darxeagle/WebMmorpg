// cz.*: ground colour zones (and roads). Paint order is height, then order, then array order (groundPaintOrder; later draws over earlier). Purely visual, so
// everything here is advice (warn/info); the one thing that matters for the game client is self-intersection, which
// geom.self_intersection reports ("will not appear in game").

import { makeFinding, q, round } from '../report.js';
import { groundPaintOrder } from '../../bridge/editorBridge.js';
import { colorZoneInfo } from '../stats.js';
import { subjectOf, featureTags } from './util.js';
import { totalArea } from '../../geom/poly.js';
import { isSliver, booleanRegions } from '../../geom/clip.js';
import { SLIVER_WIDTH } from '../../kernel/limits.js';
import { GROUND_FEATHER_MIN, GROUND_FEATHER_MAX, GROUND_EDGE_MIN, GROUND_EDGE_MAX, GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, GROUND_ORDER_MIN, GROUND_ORDER_MAX, isGroundFeather, isGroundEdge, isGroundHeight, isGroundOrder } from '../../bridge/editorBridge.js';

// the optional numbers of a ground zone: the watercolour-edge tuning (feather, edge) and the relief (height in cm, order = the integer paint-order tie-breaker)
const EDGE_FIELDS = [
  { key: 'feather', ok: isGroundFeather, range: `a number from ${GROUND_FEATHER_MIN} to ${GROUND_FEATHER_MAX} px` },
  { key: 'edge', ok: isGroundEdge, range: `a number from ${GROUND_EDGE_MIN} to ${GROUND_EDGE_MAX}` },
  { key: 'height', ok: isGroundHeight, range: `a number from ${GROUND_HEIGHT_MIN} to ${GROUND_HEIGHT_MAX} cm` },
  { key: 'order', ok: isGroundOrder, range: `an integer from ${GROUND_ORDER_MIN} to ${GROUND_ORDER_MAX}` },
];

const FULLY_SHADOWED = 0.05;
const PARTLY_SHADOWED = 0.3;
const UNPAINTED_INFO = 0.01;
const UNPAINTED_WARN = 0.1;

const label = (z, index) => `${z.road ? 'road' : 'colour zone'}${z.name ? ` ${q(z.name)}` : ` #${index}`}`;
const kindOf = (z) => (z.road ? 'road' : 'colorZone');

/**
 * GENERATED PAINT STACKS ITS OWN PIECES ON PURPOSE. A fill gradient is a stack of NESTED discs painted largest first (a rim is a stack of annuli); a lake is a
 * shore disc under a water disc under depth rings; a camp has a halo and a clearing; a biome has accents blobs on top of its cells. Each piece is overdrawn by the
 * pieces after it: that is the generator's output, not a mistake the agent can fix, so it is not reported:
 *   - a BAND of a gradient (the roles the generators stamp: halo, rim, deep, and the `patch` zones of the part `<camp>~clearing`) is never judged at all;
 *   - a zone is not shadowed by a later zone of the SAME generated feature (same root tag, both with a role).
 * Hand-made paint (no role) and the cells of one `paint.patches` under ANOTHER feature are judged exactly as before, and a band still covers whatever lies under it.
 */
const GRADIENT_ROLES = new Set(['halo', 'rim', 'deep']);
const CLEARING_SUFFIX = '~clearing';
const rootOf = (tag) => (tag === undefined ? undefined : tag.split('~')[0]);

/** @returns {Set<number>} the indices into model.colorZones of the gradient bands (memoized) */
function gradientBands(ctx) {
  return ctx.memo('cz:gradientBands', () => {
    const tags = featureTags(ctx);
    const out = new Set();
    ctx.model.colorZones.forEach((z, i) => {
      if (GRADIENT_ROLES.has(z.role) || (z.role === 'patch' && (tags.get(z.id) ?? '').endsWith(CLEARING_SUFFIX))) out.add(i);
    });
    return out;
  });
}

/** The paint rank of every colour zone (index into model.colorZones): 0 is painted first. Height, then order, then array order. */
function paintRank(ctx) {
  return ctx.memo('cz:paintRank', () => {
    const rank = [];
    groundPaintOrder(ctx.model.colorZones.map((z, i) => ({ z, i })), (e) => e.z).forEach((e, r) => { rank[e.i] = r; });
    return rank;
  });
}

/** Visible fraction of every colour zone after the zones painted later cover it; null for a zone that is not judged (invalid, empty, or a band of a generated gradient). */
function visibility(ctx) {
  return ctx.memo('cz:visibility', () => {
    const infos = ctx.model.colorZones.map((z, i) => colorZoneInfo(ctx, i));
    const bands = gradientBands(ctx);
    const tags = featureTags(ctx);
    // the generated feature a role-carrying zone belongs to (undefined: hand-made, or no role)
    const generated = ctx.model.colorZones.map((z) => (typeof z.role === 'string' ? rootOf(tags.get(z.id)) : undefined));
    const rank = paintRank(ctx);
    return infos.map((info, i) => {
      if (!info.valid || info.area <= 0 || bands.has(i)) return null;
      const covering = [];
      for (let j = 0; j < infos.length; j++) {
        if (rank[j] <= rank[i]) continue; // painted before (or is) this zone
        const o = infos[j];
        if (!o.valid || o.area <= 0) continue;
        if (o.bbox.maxX < info.bbox.minX || info.bbox.maxX < o.bbox.minX || o.bbox.maxY < info.bbox.minY || info.bbox.maxY < o.bbox.minY) continue;
        if (generated[i] !== undefined && generated[i] === generated[j]) continue; // the generator's own stacking
        covering.push(...o.fill);
      }
      if (covering.length === 0) return 1;
      return totalArea(booleanRegions('difference', info.fill, covering)) / info.area;
    });
  });
}

/** A base wash covers at least this share of the territory. */
const WASH_COVER = 0.5;

/**
 * The base ground wash: the FIRST ground colour zone (not a road) that covers at least half of the territory and has no such blanket
 * painted under it. Its job is to be painted over (the pilot's `#454a2c` territory wash was "only 5.9% visible"), so being mostly
 * hidden is the point of it, not a finding. Empty without a territory.
 * @returns {Set<number>} indices into model.colorZones
 */
function baseWashes(ctx) {
  return ctx.memo('cz:baseWash', () => {
    const wash = new Set();
    const total = ctx.territory ? totalArea(ctx.territoryEx) : 0;
    if (total <= 0) return wash;
    const cover = new Map(ctx.coverage.filter((e) => e.kind === 'colorZone').map((e) => [e.shape.orderIndex, e.insideArea / total]));
    let blanketSeen = false;
    const rank = paintRank(ctx);
    ctx.model.colorZones.map((z, index) => index).sort((a, b) => rank[a] - rank[b]).forEach((index) => {
      if (ctx.model.colorZones[index].road || (cover.get(index) ?? 0) < WASH_COVER) return;
      if (!blanketSeen) wash.add(index);
      blanketSeen = true;
    });
    return wash;
  });
}

export const checks = [
  {
    id: 'cz.fully_shadowed',
    run(ctx) {
      const out = [];
      const vis = visibility(ctx);
      ctx.model.colorZones.forEach((z, index) => {
        const v = vis[index];
        if (v === null || v >= FULLY_SHADOWED) return;
        out.push(
          makeFinding('cz.fully_shadowed', `${label(z, index)} is ${v === 0 ? 'completely' : `${round((1 - v) * 100, 1)}%`} hidden under zones painted after it`, {
            subject: subjectOf(kindOf(z), z, index),
            location: colorZoneInfo(ctx, index).centroid,
            weight: 1 - v,
            data: { visibleFraction: round(v, 4) },
            suggest: { text: 'delete it, or move it later in the paint order (higher in the stack)' },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'cz.partly_shadowed',
    run(ctx) {
      const out = [];
      const vis = visibility(ctx);
      const washes = baseWashes(ctx);
      ctx.model.colorZones.forEach((z, index) => {
        const v = vis[index];
        if (v === null || v < FULLY_SHADOWED || v >= PARTLY_SHADOWED) return;
        if (washes.has(index)) return; // the base wash is meant to be painted over
        out.push(makeFinding('cz.partly_shadowed', `${label(z, index)}: only ${round(v * 100, 1)}% of it stays visible under later zones`, { subject: subjectOf(kindOf(z), z, index), location: colorZoneInfo(ctx, index).centroid, weight: 1 - v, data: { visibleFraction: round(v, 4) } }));
      });
      return out;
    },
  },
  {
    id: 'cz.unpainted_territory',
    run(ctx) {
      if (!ctx.territory) return [];
      const fills = ctx.model.colorZones.flatMap((z, i) => colorZoneInfo(ctx, i).fill);
      const painted = fills.length > 0 ? booleanRegions('union', fills) : [];
      const unpainted = totalArea(painted.length > 0 ? booleanRegions('difference', ctx.territoryEx, painted) : ctx.territoryEx);
      const total = totalArea(ctx.territoryEx);
      if (total <= 0) return [];
      const fraction = unpainted / total;
      if (fraction <= UNPAINTED_INFO) return [];
      return [
        makeFinding('cz.unpainted_territory', `${round(fraction * 100, 1)}% of the territory has no ground colour (the client shows its default colour there)`, {
          severity: fraction > UNPAINTED_WARN ? 'warn' : 'info',
          subject: { kind: 'territory' },
          data: { unpaintedFraction: round(fraction, 4), unpaintedArea: Math.round(unpainted) },
          suggest: { text: 'paint a base ground zone over the whole territory first, then detail on top' },
        }),
      ];
    },
  },
  {
    // the optional watercolour-edge tuning: feather (px) and edge (strength). The editor's loader drops a value that is not in range, so this sees what was put there in memory
    // (a hand edit that bypassed the ops, a script); the ops refuse such values themselves.
    id: 'cz.edge_range',
    run(ctx) {
      const out = [];
      ctx.model.colorZones.forEach((z, index) => {
        const bad = EDGE_FIELDS.filter(({ key, ok }) => z[key] !== undefined && !ok(z[key]));
        if (bad.length === 0) return;
        const info = colorZoneInfo(ctx, index);
        const what = bad.map(({ key, range }) => `${key} ${JSON.stringify(z[key])} (expected ${range})`).join(', ');
        out.push(
          makeFinding('cz.edge_range', `${label(z, index)} has ${what}: the client ignores it and uses the default (the colour's edge, height 0, order 0)`, {
            subject: subjectOf(kindOf(z), z, index),
            location: info.valid ? info.centroid : null,
            data: Object.fromEntries(bad.map(({ key }) => [key, z[key] === undefined || Number.isFinite(z[key]) ? z[key] : String(z[key])])),
            suggest: { text: 'set feather to a number 0..255, edge to a number 0..1.2, height to a number -2000..2000 (cm) and order to an integer -1000..1000, or remove the field (shape.set with null)' },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'cz.sliver',
    run(ctx) {
      const out = [];
      ctx.model.colorZones.forEach((z, index) => {
        if (z.road) return; // a road's width is road.width, it is meant to be a strip
        const info = colorZoneInfo(ctx, index);
        if (!info.valid || info.area <= 0) return;
        if (!isSliver(info.fill, SLIVER_WIDTH)) return;
        out.push(makeFinding('cz.sliver', `${label(z, index)} is thinner than ${SLIVER_WIDTH} units everywhere (a sliver)`, { subject: subjectOf('colorZone', z, index), location: info.centroid, weight: -info.area, data: { area: Math.round(info.area) } }));
      });
      return out;
    },
  },
];
