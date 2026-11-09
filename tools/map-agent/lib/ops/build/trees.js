// Trees, tree masses and woods, painted as LAYERS of ground colour zones. A crown layer is a union of small circles; the layers of one tree (2-4, widest first) have growing heights, so the
// client's height shadows decorate the tree by themselves, the bottom layer carries the ink outline (zone field `outline`), the feather is small. Zones of one tuple (colour, feather, edge,
// height, order, outline) merge at render, so the circles of a layer and the layers of neighbouring trees read as one watercolour mass.
//
//   tree.add     one tree: a few circles per layer
//   trees.mass   a mass of trees from a polygon: the outline gets large-scale noise, then every layer is the polygon shrunk a little per layer, flat inside, with random circles along its edge
//   forest.grow  a forest from a big free-form zone and a set of clearings: a Voronoi of Poisson points decides where the mass is, where trees stand apart and where the holes are

import { union, offsetRegions, simplifyRegions, chunkByVertices, booleanRegions } from '../../geom/clip.js';
import { ellipsePolygon, toRegion, exPolygonArea } from '../../geom/poly.js';
import { roughenRegions } from '../../geom/finish.js';
import { voronoiCells } from '../../geom/halfplane.js';
import { nearestOnPath, pointInRing } from '../../geom/nearest.js';
import { smoothstep } from '../../geom/noise.js';
import { tone } from './house.js';
import { OPS_CODES } from '../codes.js';

export const TREE_COLOR = '#4d6a3f';
export const TREE_HEIGHT = 240;
export const TREE_OUTLINE = 2.5;
export const TREE_FEATHER = 18;
/** The pooled-pigment edge of the tree layers: none (the ink line of the bottom layer is the outline, and a pooled edge would ring every bubble of the nested layers). */
export const TREE_EDGE = 0;
export const TREE_LAYERS = [2, 3, 4];
/** The radius of a bubble (one circle of a crown), the same for a single tree, the edge of a mass and a forest. */
export const BUBBLE = 20;
/** The tolerance in px (on top of the outside half of the feather) by which a circle of a layer is grown when it is copied into the layer below. */
const HOLD = 4;

const P = (x, y) => ({ x, y });
/** A bubble as a polygon of 14 points; with a `sink` (a flat array) the circle is also recorded as x, y, r: the primitive the client can draw as a circle (zone field `circles`). */
const circle = (x, y, r, sink = null) => {
  if (sink) sink.push(Math.round(x), Math.round(y), Math.max(1, Math.round(r)));
  return ellipsePolygon({ cx: x, cy: y, rx: r, ry: r, n: 14 });
};

/** The colour factor of layer k of L: the bottom layer is the darkest, the top one the lightest. */
const layerTone = (k, L) => 0.78 + (0.42 * k) / Math.max(1, L - 1);
/** The height of layer k of L: the top layer has `height`, the others a share of it, so that every step is a shadow. */
export const layerHeight = (height, k, L) => Math.max(10, Math.round((height * (k + 1)) / L / 10) * 10);

/**
 * Paints layer regions (bottom layer first) as colour zones: the bottom layer is the feature itself and carries the outline, the others are the child features `<as>~l2`, `<as>~l3` ...
 * With `blocks` the zones of the bottom layer carry `blocks: true`: the compile makes the LOGICAL obstacle of them (an octagon per bubble, or the polygon of a flat core / polygon layer: map-editor navmesh/treeBlocks.js),
 * so it is exactly as wide as the crowns the client draws and nothing about it is stored in the source map.
 * @param {import('../context.js').OpContext} ctx
 * @param {{ layers: object[][], name: string, color: string, height: number, feather: number, edge?: number, outline: number, extra?: object, zoneOrder?: number, role?: string }} o
 * @returns {{ zones: number }}
 */
export function paintLayers(ctx, { layers, circles = null, cores = null, name, color, height, feather, edge, outline, extra, zoneOrder, role = 'tree', blocks = false }) {
  const L = layers.length;
  let zones = 0;
  layers.forEach((region, k) => {
    if (region.length === 0) return;
    // (no cutting into pieces of 250 vertices: a layer is a few big regions that merge anyway; hundreds of small pieces make the client's merge crawl)
    const zone = (rings, more = {}, label = '') => ctx.emit.polygons(rings, {
      as: 'colorZone', name: (k === 0 ? name : `${name} layer ${k + 1}`) + label, color: tone(color, layerTone(k, L)), feather, edge: edge ?? TREE_EDGE, height: layerHeight(height, k, L), zoneOrder,
      extra: { ...extra, role, ...(k === 0 && outline > 0 ? { outline } : {}), ...(k === 0 && blocks ? { blocks: true } : {}), ...more }, holes: 'split', rel: 'tree',
    });
    const flat = circles?.[k];
    const emit = () => {
      // primitive mode with no circle in this layer (no tree fitted: a sliver between clearings): only the flat core is painted, never the outline of the whole region as a flat polygon
      if (circles && (!flat || flat.length === 0)) return cores?.[k]?.length ? zone(cores[k], { outline: 0 }) : [];
      if (!flat || flat.length === 0) return zone(region);
      // primitive mode: the flat core (if any) is an ordinary polygon zone; the bubbles are ONE zone whose `circles` the client draws (x, y, r, ...), its polygon (the biggest piece of the layer) is the fallback outline for a client that does not know circles
      const made = cores?.[k]?.length ? zone(cores[k], { outline: 0 }) : [];       // (no ink line round the core: it lies inside the bubbles, the line is on their outer edge)
      const biggest = [...region].sort((a, b) => exPolygonArea(b) - exPolygonArea(a))[0];
      let bubbles = zone([{ points: biggest.points, holes: [] }], { circles: flat }, ' bubbles');
      if (bubbles.length === 0) {
        // the fallback outline did not survive the rounding: the circles must not be lost with it, so they ride on the box of the layer
        const xs = region.flatMap((ex) => ex.points.map((q) => q.x));
        const ys = region.flatMap((ex) => ex.points.map((q) => q.y));
        const box = [P(Math.min(...xs), Math.min(...ys)), P(Math.max(...xs), Math.min(...ys)), P(Math.max(...xs), Math.max(...ys)), P(Math.min(...xs), Math.max(...ys))];
        bubbles = zone([{ points: box, holes: [] }], { circles: flat }, ' bubbles');
      }
      return [...made, ...bubbles];
    };
    const made = k === 0 ? emit() : ctx.part(`l${k + 1}`, emit);
    zones += made.length;
  });
  return { zones };
}

/**
 * The layers of one crown at `c` made of BUBBLES: circles of about one size `b` (the same size in a single tree, along the edge of a mass and in a forest), a central one and rings of them;
 * a bigger crown has more bubbles, not bigger ones. Upper layers are smaller and lean to the light (north-west). @returns {object[][]}
 */
export function crownLayers(rng, c, R, L, b = BUBBLE, sink = null, feather = TREE_FEATHER) {
  const specs = [];       // per layer the circles [x, y, r]
  for (let k = 0; k < L; k++) {
    const rk = R * (1 - 0.26 * k);
    const bk = Math.min(b * (1 - 0.08 * k), rk * 0.6);       // the bubbles of a small upper layer shrink to fit it
    const sx = c.x - 0.06 * R * k;
    const sy = c.y - 0.06 * R * k;
    const list = [[sx, sy, bk * rng.range(0.9, 1.15)]];
    // rings from the centre out to rk - bk: the OUTER ring lies exactly on the layer's radius, so every layer has the size it was given (a whole number of fixed steps made two layers end alike)
    const reach = rk - bk;
    const rings = reach > bk * 0.25 ? Math.max(1, Math.round(reach / (bk * 1.25))) : 0;
    for (let j = 1; j <= rings; j++) {
      const rj = (reach * j) / rings;
      const n = Math.max(3, Math.round((2 * Math.PI * rj) / (bk * 1.35)));
      const a0 = rng.range(0, 2 * Math.PI);
      for (let i = 0; i < n; i++) {
        const ang = a0 + ((i + rng.range(-0.25, 0.25)) / n) * 2 * Math.PI;
        const dist = j === rings ? rj : rj * rng.range(0.9, 1.08);
        list.push([sx + Math.cos(ang) * dist, sy + Math.sin(ang) * dist, bk * rng.range(0.85, 1.2)]);
      }
    }
    specs.push(list);
  }
  // A lower layer HOLDS the one above it: every circle of layer k+1 is added to layer k as the SAME circle with `HOLD` px more of radius PLUS the half of the feather that lies outside the edge of the upper layer
  // (the feather straddles the edge, so the wash of the upper layer reaches that far out), so the upper layer never covers the ink outline of the one below. Top down, so the bottom layer holds them all.
  const hold = HOLD + feather * 0.5;
  for (let k = L - 2; k >= 0; k--) for (const [x, y, r] of specs[k + 1]) specs[k].push([x, y, r + hold]);
  return specs.map((list, k) => union(list.map(([x, y, r]) => circle(x, y, r, sink?.[k]))));
}

/**
 * The layers of a tree mass from a base region. The outline is moved by large-scale noise; then TREES are scattered in it first (Poisson points, the chance of a tree falling hard towards the
 * edge, at random, with a slow noise on top) and every tree is drawn as a whole, exactly like tree.add (layers of bubbles); the trees merge into the mass layer by layer. Inside, the
 * layer is a flat core (the rough region shrunk by `ring` and by a step per layer), so trees are only needed in the band along the edge. @returns {{ layers, circles?, cores?, rough, trees: number }}
 */
export function massLayers(rng, noise, base, { L, rough, roughScale, ring, circleR, treeR = circleR * 2.6, primitives = false, band = 2.1, core: coreAt = 1.9, wobble = 0.4, feather = TREE_FEATHER, keepOut = [] }) {
  let roughed = roughenRegions(base, { amp: rough, scale: roughScale, octaves: 2, noise });
  // `keepOut` (the clearings of a forest): they stay exactly as given, never roughened or narrowed (the walkable width of a path is its rect), and no crown reaches into them
  const outerRough = roughed;
  if (keepOut.length > 0) roughed = booleanRegions('difference', roughed, keepOut);
  const trees = [];
  // (trees are scattered only in the BAND along the edges, not over the whole area: the interior is the flat core)
  const outer = offsetRegions(roughed, treeR * 0.6, { join: 'round' });
  const inner = offsetRegions(roughed, -ring * band, { join: 'round' });
  const bandRegion = inner.length > 0 ? booleanRegions('difference', outer, inner) : outer;
  // (every separate piece of the band gets its own run: one Poisson run grows from ONE seed point and only fills the piece that seed lies in; clearings cut a forest into several)
  for (const pt of bandRegion.flatMap((ex) => poissonPoints(rng, [ex], treeR * 0.45))) {
    // depth under the OUTER edge; towards a keep-out area it counts from where a crown can first stand (a tree length from the edge), so the wall of a path thickens like a forest edge
    if (keepOut.length > 0 && insideRegion(pt, keepOut)) continue;
    const depth = Math.min(distToEdge(pt, outerRough) * (insideRegion(pt, outerRough) ? 1 : -1), keepOut.length > 0 ? distToEdge(pt, keepOut) - treeR * 0.9 : Infinity);
    if (depth > ring * band) continue;       // the band of trees is TWO rings wide: 0 .. 100 % of the chance over the first ring, then full density over the second; deeper the flat core covers it
    const t = depth / ring + wobble * noise.fbm2(2, pt.x / (3 * treeR), pt.y / (3 * treeR)) + rng.range(-0.3, 0.3);
    // the sites are close together (0.45 x the tree radius): over the FIRST ring the chance rises from 0 to 35 % (single trees, then loose groups), over the SECOND from 35 % to 100 %, where the crowns
    // overlap so much that even the top layers run together into one mass
    if (rng.next() >= 0.35 * smoothstep(-0.4, 1.0, t) + 0.65 * smoothstep(1.0, 2.0, t)) continue;
    const grown = smoothstep(0, 2, depth / ring);       // trees are bigger further in
    const tree = { x: pt.x + rng.range(-0.15, 0.15) * treeR, y: pt.y + rng.range(-0.15, 0.15) * treeR, r: treeR * rng.range(0.75, 1.2) * (0.8 + 0.4 * grown) };
    // the whole crown (its outer bubbles, the outside half of the feather, the ink line) must stay out of the keep-out areas: a path through the forest is as wide as its rect
    if (keepOut.length > 0 && (insideRegion(tree, keepOut) || distToEdge(tree, keepOut) < tree.r + 0.2 * circleR + feather * 0.5 + 3)) continue;
    trees.push(tree);
  }
  const sink = primitives ? Array.from({ length: L }, () => []) : null;
  const perLayer = Array.from({ length: L }, () => []);
  for (const t of trees) crownLayers(rng, { x: t.x, y: t.y }, t.r, L, circleR, sink, feather).forEach((region, k) => perLayer[k].push(...region.map((ex) => toRegion(ex.points))));
  // EVERY layer has the same flat core inside (the rough region shrunk by 1.9 x ring: the trees of the band overlap its edge), so inside the mass the topmost layer is what you see (the lightest and highest);
  // outwards of the core the layers are the trees' own
  const core = offsetRegions(roughed, -ring * coreAt, { join: 'round' });
  // (with primitives the polygon of a layer is only the fallback outline: it is NOT simplified, a simplified ring of touching bubbles can cross itself and vanish when rounded)
  // (primitives: the layer polygon is only the fallback outline and the collision, so it is the rough region itself: no union of thousands of circles)
  const layers = perLayer.map((trees_k) => (primitives ? roughed : cleanRegion(booleanRegions('union', core, trees_k))));
  const cores = perLayer.map(() => core);
  const used = layers.map((_, k) => k);
  const out = { layers, rough: roughed, trees: trees.length };
  if (primitives) {
    out.circles = used.map((k) => sink[k]);
    out.cores = cores;
  }
  return out;
}

// ---- forest.grow --------------------------------------------------------------------------------------------------------------------------------------------

export const regionBounds = (region) => {
  const pts = region.flatMap((ex) => ex.points);
  return { minX: Math.min(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxX: Math.max(...pts.map((q) => q.x)), maxY: Math.max(...pts.map((q) => q.y)) };
};
export const insideRegion = (p, region) => region.some((ex) => pointInRing(p, ex.points) && !(ex.holes ?? []).some((h) => pointInRing(p, h)));
export const distToEdge = (p, region) => Math.min(...region.flatMap((ex) => [ex.points, ...(ex.holes ?? [])]).map((r) => nearestOnPath(p, r, true)?.d ?? Infinity));

/** Poisson-disc points (Bridson) with spacing `s` inside `region` (the points of the outer box rejected when outside). */
export function poissonPoints(rng, region, s) {
  const box = regionBounds(region);
  const cell = s / Math.SQRT2;
  const cols = Math.ceil((box.maxX - box.minX) / cell) + 1;
  const rows = Math.ceil((box.maxY - box.minY) / cell) + 1;
  const grid = new Map();
  const key = (x, y) => Math.floor((x - box.minX) / cell) + Math.floor((y - box.minY) / cell) * cols;
  const points = [];
  const active = [];
  const fits = (q) => {
    const gx = Math.floor((q.x - box.minX) / cell);
    const gy = Math.floor((q.y - box.minY) / cell);
    for (let y = Math.max(0, gy - 2); y <= Math.min(rows - 1, gy + 2); y++) {
      for (let x = Math.max(0, gx - 2); x <= Math.min(cols - 1, gx + 2); x++) {
        const o = grid.get(x + y * cols);
        if (o && Math.hypot(o.x - q.x, o.y - q.y) < s) return false;
      }
    }
    return true;
  };
  const add = (q) => {
    points.push(q);
    active.push(q);
    grid.set(key(q.x, q.y), q);
  };
  for (let tries = 0; tries < 400 && points.length === 0; tries++) {
    const q = P(rng.range(box.minX, box.maxX), rng.range(box.minY, box.maxY));
    if (insideRegion(q, region)) add(q);
  }
  while (active.length > 0 && points.length < 60000) {
    const i = rng.int(0, active.length - 1);
    const a = active[i];
    let placed = false;
    for (let t = 0; t < 24; t++) {
      const ang = rng.range(0, 2 * Math.PI);
      const d = rng.range(s, 2 * s);
      const q = P(a.x + Math.cos(ang) * d, a.y + Math.sin(ang) * d);
      if (q.x < box.minX || q.x > box.maxX || q.y < box.minY || q.y > box.maxY || !fits(q) || !insideRegion(q, region)) continue;
      add(q);
      placed = true;
      break;
    }
    if (!placed) active.splice(i, 1);
  }
  return points;
}

/** A region without the specks: simplified, the pieces smaller than `minArea` dropped (thin slivers do not survive the rounding to whole numbers anyway). */
export function cleanRegion(region, { tolerance = 1.2, minArea = 80 } = {}) {
  return (tolerance > 0 ? simplifyRegions(region, tolerance) : region).filter((ex) => exPolygonArea(ex) >= minArea);
}

/**
 * A Voronoi field over a territory two cells bigger than `zone`: Poisson sites (spacing `cell`) and the cell of each, as { site, ring }. Shared by forests and rock masses.
 */
export function voronoiField(rng, zone, cell) {
  const wide = offsetRegions(zone, cell * 2, { join: 'round' });
  const box = regionBounds(wide);
  const sites = poissonPoints(rng, wide, cell);
  const rings = voronoiCells(sites, { minX: box.minX - cell, minY: box.minY - cell, maxX: box.maxX + cell, maxY: box.maxY + cell });
  const out = [];
  sites.forEach((site, i) => {
    if (rings[i].length >= 3) out.push({ site, ring: rings[i] });
  });
  return out;
}

/**
 * The outline of a forest as a set of VORONOI CELLS: Poisson sites (spacing `cell`) are laid over a territory much BIGGER than the zone (the zone grown by two cells), the Voronoi of them is cut
 * out, and the forest is the union of the cells whose site lies inside the zone, so the zone polygon is only a rough guide and the real edge is made of cell sides (angular, uneven, never a
 * hand-drawn polygon). The cells reach outside the polygon by up to about half a cell.
 * @returns {{ base: ExPolygon[], cells: { ring: Point[], used: boolean }[] }} `base`: the union of the used cells; `cells`: every cell with whether the forest uses it.
 */
export function forestCells(rng, zone, { cell }) {
  const cells = voronoiField(rng, zone, cell).map((c) => ({ ring: c.ring, used: insideRegion(c.site, zone) }));
  const used = cells.filter((c) => c.used).map((c) => toRegion(c.ring));
  return { base: used.length > 0 ? booleanRegions('union', used) : [], cells };
}

/** Checks of the shared params: the number of layers. */
export function checkLayers(p, path, errors) {
  if (p.layers !== undefined && !TREE_LAYERS.includes(p.layers)) errors.push({ path: `${path}.layers`, message: 'expected 2, 3 or 4 layers' });
}

export { OPS_CODES };
