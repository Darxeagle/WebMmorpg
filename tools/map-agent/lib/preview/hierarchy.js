// The `hierarchy` layer of a preview (off by default; `--layers hierarchy`): the feature tree drawn on the map. Every feature (an op's `as`, and its owned parts) is outlined with a
// DASHED line round the union of its shapes and of its descendants' shapes; the deeper the feature lies in the tree the DENSER the dashes (long dashes for a place, short dots for
// an element), and a deeper outline is drawn closer to its shapes, so nested groups read as nested lines. One colour per top-level feature; its name is written at the outline of the
// first levels. Needs no navmesh and no compile.

import { union, offsetRegions, simplifyRegions } from '../geom/clip.js';
import { ringsOf } from '../geom/poly.js';

/** One colour per top-level feature (cycled); none of them is a ground colour. */
const COLOURS = [[255, 64, 160], [255, 150, 30], [40, 200, 230], [140, 230, 60], [190, 110, 255], [255, 220, 40], [60, 150, 255], [255, 90, 90]];
/** [dash, gap] in pixels per depth: the denser (shorter) the deeper. */
const DASHES = [[22, 12], [14, 8], [9, 6], [6, 4.5], [3.5, 3.5]];
/** Names are written for the features up to this depth (deeper ones only when the picture is zoomed in). */
const LABEL_DEPTH = 1;
const LABEL_DEPTH_ZOOMED = 99;
const ZOOMED_SCALE = 0.3;
/** Pixels the outline of a feature lies outside the one of its deepest child, per level. */
const STEP_PX = 4;
const BASE_PX = 2;

/**
 * @param {import('./layers.js').RenderContext} rc
 * @returns {string} a note for the sidecar
 */
export function drawHierarchy(rc) {
  const groups = (rc.model.groups ?? []).filter((g) => typeof g.genTag === 'string');
  if (groups.length === 0) return 'no features';
  const byTag = new Map(groups.map((g) => [g.genTag, g]));
  const kids = new Map();
  const roots = [];
  for (const g of groups) {
    const parent = typeof g.genParent === 'string' && byTag.has(g.genParent) ? g.genParent : null;
    if (parent === null) roots.push(g);
    else kids.set(parent, [...(kids.get(parent) ?? []), g]);
  }

  // depth, root index and the polygons of the subtree of every feature
  const nodes = [];
  const polygonsOf = (g) => (g.memberIds ?? []).map((id) => rc.shapeById.get(id)).filter((s) => s && Array.isArray(s.polygon) && s.polygon.length >= 3).map((s) => s.polygon);
  const visit = (g, depth, root, seen) => {
    if (seen.has(g.genTag)) return [];
    seen.add(g.genTag);
    const own = polygonsOf(g);
    const sub = [...own];
    const node = { tag: g.genTag, depth, root, own: own.length, polygons: sub, height: 0 };
    nodes.push(node);
    for (const child of kids.get(g.genTag) ?? []) {
      const childPolygons = visit(child, depth + 1, root, seen);
      sub.push(...childPolygons);
    }
    return sub;
  };
  roots.forEach((g, i) => visit(g, 0, i, new Set()));
  const maxDepth = Math.max(...nodes.map((n) => n.depth));
  const labelDepth = rc.vp.scale > ZOOMED_SCALE ? LABEL_DEPTH_ZOOMED : LABEL_DEPTH;

  let drawn = 0;
  const rows = new Map();
  for (const node of nodes) {
    if (node.polygons.length === 0) continue;
    let region;
    try {
      region = union(node.polygons);
      region = offsetRegions(region, (BASE_PX + (maxDepth - node.depth) * STEP_PX) * rc.vp.unitsPerPx, { join: 'round' });
      region = simplifyRegions(region, rc.vp.unitsPerPx * 0.6);
    } catch {
      continue;      // a self-intersecting zone the clipper cannot take: that feature gets no outline
    }
    const rings = ringsOf(region).filter((r) => r.length >= 3);
    if (rings.length === 0) continue;
    const xs = rings.flat().map((p) => p.x);
    const ys = rings.flat().map((p) => p.y);
    const bounds = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    if (!rc.inView(bounds)) continue;
    const colour = COLOURS[node.root % COLOURS.length];
    const dash = DASHES[Math.min(node.depth, DASHES.length - 1)];
    rc.cv.strokeRings(rings.map((r) => rc.px(r)), { width: node.depth === 0 ? 2 : 1.5, color: colour, alpha: 0.95, dash });
    drawn++;
    if (node.depth <= labelDepth) {
      const p = rc.px([{ x: bounds.minX, y: bounds.minY }])[0];
      rc.cv.drawText(node.tag, Math.round(p.x + 3), Math.round(p.y + 2 + node.depth * 9), colour, { scale: 1 });
    }
    if (node.depth === 0) rows.set(node.root, { tag: node.tag, colour, count: node.polygons.length });
  }
  for (const row of rows.values()) rc.addLegend({ kind: 'line', swatch: [...row.colour], label: `dashed ${row.tag}: ${row.count} shape(s); denser dashes = a deeper subgroup` });
  rc.facts.hierarchy = { features: nodes.length, roots: roots.length, maxDepth, outlined: drawn };
  return `${drawn} outline(s) of ${nodes.length} feature(s), depth ${maxDepth}`;
}
