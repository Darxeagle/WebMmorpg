// road.area: an area of road material from any polygon. The body and the core of the 3-tone road stack are the outline shrunk by a part of the width of the road the
// area should join; with the stack's own colour / feather / edge the client merges the area and such roads into one watercolour region (identical colour, feather, edge,
// height and order merge, see ground_zones.gd), so a plaza and the roads that run into it read as one mass.

import { offsetRegions, simplifyRegions, booleanRegions, strokePath } from '../../geom/clip.js';
import { densify } from '../../geom/path.js';
import { nearestOnPath, distToPolygon } from '../../geom/nearest.js';
import { totalArea } from '../../geom/poly.js';
import { subtractExcluded } from '../placement/exclude.js';
import { OPS_CODES } from '../codes.js';
import { LOOK_CODES } from '../codes.look.js';
import { ROAD_ZONE_ORDER } from '../../kernel/limits.js';

/** The road width the default stack is for. */
export const ROAD_AREA_WIDTH = 190;
/**
 * The stack of road.add / road.route as the level designer paints it: widest first; `share` = how far the layer lies inside the outline, as a part of the road width.
 * The ink rim (`edge`) is strong on the OUTER edge only: the body and the core have none, so no ink lines run inside the road (owner 2026-10-27).
 */
export const ROAD_STACK = [
  { color: '#848a5a', feather: 56, edge: 1.0, share: 0, suffix: '', part: null },
  { color: '#9a976c', feather: 48, edge: 0, share: 0.12, suffix: ' body', part: 'body' },
  { color: '#b9a880', feather: 40, edge: 0, share: 0.24, suffix: ' core', part: 'core' },
];
const MIN_AREA = 50;
/** An area magnets to the roads that pass within this distance of its outline (road.area `snap`, 0 = off). */
export const ROAD_AREA_SNAP = 240;
/** A road whose centre line is closer to the area than this share of its half width already overlaps it: no connector. */
const OVERLAP_SHARE = 0.8;
const LAYER_KEYS = ['color', 'inset', 'feather', 'edge', 'height', 'zoneOrder'];

/** Static check of "layers": 1 to 6 objects with a hex colour; unknown keys are refused so a typo is not silently dropped. */
export function checkRoadArea(p, path, errors) {
  if (p.layers === undefined) return;
  if (p.layers.length === 0 || p.layers.length > 6) errors.push({ path: `${path}.layers`, message: 'expected 1 to 6 layers' });
  p.layers.forEach((l, i) => {
    if (typeof l?.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(l.color)) errors.push({ path: `${path}.layers[${i}].color`, message: 'expected a hex colour like "#9a976c"' });
    if (l.inset !== undefined && !(typeof l.inset === 'number' && l.inset >= 0 && l.inset <= 2000)) errors.push({ path: `${path}.layers[${i}].inset`, message: 'expected a number from 0 to 2000' });
    for (const k of Object.keys(l ?? {})) if (!LAYER_KEYS.includes(k)) errors.push({ path: `${path}.layers[${i}].${k}`, message: `unknown key (allowed: ${LAYER_KEYS.join(', ')})` });
  });
}

/**
 * The magnet: for every road that passes near the outline of the area but does not overlap it, a connector (a road-wide stroke from the nearest point of the road centre line to just
 * inside the outline) so that the area and the road meet and merge. The three layers of a road stack (same centre line) count as one road, the widest.
 * @returns {{ regions: object[], roads: { road: string, gap: number }[] }}
 */
function snapConnectors(ctx, outline, snap) {
  const regions = [];
  const roads = [];
  if (!(snap > 0)) return { regions, roads };
  const rings = outline.map((ex) => ex.points);
  const byKey = new Map();
  ctx.model.colorZones.forEach((z, i) => {
    if (!z.road || !Array.isArray(z.road.path) || z.road.path.length < 2) return;
    const key = z.road.path.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(';');
    const road = { name: z.name ?? `road #${i}`, path: z.road.path, width: Number(z.road.width) || 0 };
    if (!byKey.has(key) || road.width > byKey.get(key).width) byKey.set(key, road);
  });
  for (const road of byKey.values()) {
    const half = road.width / 2;
    let best = null;
    let touches = false;
    for (const s of densify(road.path, false, 20)) {
      for (const ring of rings) {
        const d = distToPolygon(s, ring);
        if (d <= half * OVERLAP_SHARE) touches = true;
        else if (best === null || d < best.d) best = { d, from: s, to: nearestOnPath(s, ring, true) };
      }
    }
    if (touches || best === null || best.d - half > snap) continue;
    const { from, to } = best;
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    if (len < 1) continue;
    const end = { x: to.x + ((to.x - from.x) / len) * 15, y: to.y + ((to.y - from.y) / len) * 15 };     // a little inside the outline, so the two overlap
    regions.push(...strokePath([from, end], Math.max(road.width, 20), { cap: 'round' }));
    roads.push({ road: road.name, gap: Math.round(best.d - half) });
  }
  return { regions, roads };
}

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of road.area
 * @returns {{ summary: string, details: object }}
 */
export function buildRoadArea(ctx, p) {
  const width = p.width ?? ROAD_AREA_WIDTH;
  const baseName = p.name ?? 'Road area';
  const thin = p.thin ?? 1.5;
  const outline = ctx.shape(p.shape, 'shape');
  const snapped = snapConnectors(ctx, outline, p.snap ?? ROAD_AREA_SNAP);
  const joined = snapped.regions.length > 0 ? booleanRegions('union', [...outline, ...snapped.regions]) : outline;
  const { region, cut } = subtractExcluded(ctx, joined, p.exclude, 'exclude');
  const layers = p.layers
    ? p.layers.map((l, i) => ({ ...l, inset: l.inset ?? (i === 0 ? 0 : width * (i === 1 ? 0.12 : 0.24)), suffix: i === 0 ? '' : ` ${i + 1}`, part: i === 0 ? null : `layer-${i + 1}` }))
    : ROAD_STACK.map((l) => ({ ...l, inset: width * l.share }));
  const made = [];
  const skipped = [];
  layers.forEach((layer, i) => {
    let area = layer.inset > 0 ? offsetRegions(region, -layer.inset, { join: 'round' }) : region;
    if (thin > 0 && layer.inset > 0) area = simplifyRegions(area, thin);
    if (area.length === 0 || totalArea(area) < MIN_AREA) {
      skipped.push(i);
      return;
    }
    const emit = () => ctx.emit.polygons(area, {
      as: 'colorZone', name: baseName + layer.suffix, color: layer.color, feather: layer.feather, edge: layer.edge, height: layer.height, zoneOrder: layer.zoneOrder ?? ROAD_ZONE_ORDER,
      extra: { ...p.extra, role: 'road-area' }, holes: 'split', rel: 'shape',
    });
    const zones = layer.part ? ctx.part(layer.part, emit) : emit();
    made.push({ layer: i, zones: zones.length });
  });
  if (made.length === 0) ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, 'shape: the area is empty or thinner than the layer insets, nothing was painted', { hint: 'use a bigger polygon, or a smaller "width" / "layers[].inset"' });
  if (skipped.length > 0) {
    ctx.warn(LOOK_CODES.I_ROAD_AREA_THIN, `layer(s) ${skipped.map((i) => i + 1).join(', ')} of ${layers.length} vanish inside the outline (the area is thinner than ${Math.round(Math.max(...skipped.map((i) => layers[i].inset)) * 2)} units): skipped`, { level: 'info' });
  }
  return {
    summary: `road area: ${made.reduce((n, m) => n + m.zones, 0)} zone(s) in ${made.length} layer(s), outline ${Math.round(totalArea(region))} square units${snapped.roads.length > 0 ? `, snapped to ${snapped.roads.length} road(s)` : ''}${cut ? `, exclude cut ${cut.removed}` : ''}`,
    details: { width, layers: made, skipped, ...(snapped.roads.length > 0 ? { snapped: snapped.roads } : {}), ...(cut ? { exclude: cut } : {}) },
  };
}
