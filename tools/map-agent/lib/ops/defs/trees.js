// The ops tree.add, trees.mass and forest.grow: trees as LAYERS of ground colour zones (see build/trees.js). defs/index.js includes treeOps.

import * as P from '../params.js';
import {
  BUBBLE, paintLayers, crownLayers, massLayers, forestCells, checkLayers, TREE_COLOR, TREE_HEIGHT, TREE_OUTLINE, TREE_FEATHER,
} from '../build/trees.js';
import { booleanRegions } from '../../geom/clip.js';
import { roadHoles } from '../build/roadCuts.js';
import { toRegion, exPolygonArea } from '../../geom/poly.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const layersParam = { type: 'integer', min: 2, max: 4, default: 3, description: 'How many crown layers, 2 to 4: the bottom one is the widest, darkest and carries the ink outline, every layer above is smaller, lighter and higher (its height casts the shadow).' };
const bubbleParam = { type: 'number', min: 6, max: 100, default: BUBBLE, description: 'Radius of a bubble, the circle a crown is made of: the same size in a single tree, along the edge of a mass and in a forest (a bigger crown has MORE bubbles, not bigger ones).' };
const primitivesParam = { type: 'boolean', default: false, description: 'true: the bubbles are also written as circle PRIMITIVES (the zone field "circles", x y r ...) for a client that draws circles itself; the polygons stay as the fallback outline. Client file only: the server file knows nothing of it.' };
const lookParams = {
  color: P.color(`Base colour of the foliage (default ${TREE_COLOR}); the layers are tones of it, the bottom one the darkest.`),
  heightCm: { type: 'integer', min: 20, max: 2000, default: TREE_HEIGHT, description: 'Height of the TOP layer in cm; the layers below have an equal share of it (3 layers: 80 / 160 / 240), so each step casts its own shadow.' },
  ...P.groundEdge,
  outline: { type: 'number', min: 0, max: 16, default: TREE_OUTLINE, description: `Width in px of the ink line round the bottom layer (default ${TREE_OUTLINE}, 0 = none). The other layers have none.` },
};

export const treeOps = [
  {
    name: 'tree.add',
    kind: 'create',
    summary: 'One tree: 2-4 layers of merged circles, each layer higher than the one below (the shadows follow), the bottom one with an ink outline.',
    description:
      'A single tree seen from above, painted as ground colour zones: every layer is a union of a central circle and a ring of smaller ones, the layers (2 to 4, the bottom one widest) are tones of one colour from dark to light and have growing heights, so the ' +
      'client casts a shadow for every step and the crown reads as a cloud of lobes. The bottom layer is the feature itself and carries the ink outline (zone field "outline"), the others are the child features "<as>~l2", "<as>~l3" ... ' +
      'A tree stops nothing (it is paint); make impassable woods with trees.mass. Zones of one tuple (colour, feather, edge, height, outline) merge at render, so trees of one kind in a row read as one mass. Deterministic per seed.',
    params: {
      ...P.centre,
      r: { type: 'number', min: 8, max: 400, default: 40, description: 'Radius of the bottom layer (the crown) in world units.' },
      layers: layersParam,
      bubble: bubbleParam,
      block: { type: 'boolean', default: true, description: 'true (default): the crown stops walking and shots: the bottom layer carries the logical obstacle, made at compile from its bubbles (an octagon each); false: only a picture.' },
      primitives: primitivesParam,
      ...lookParams,
      name: P.name('Name of the bottom layer (default "Tree"); the layers above add " layer 2" ...'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      P.checkCentre(p, path, errors);
      checkLayers(p, path, errors);
    },
    example: { op: 'tree.add', as: 'oak-1', name: 'Old Oak', at: [-300, 200], r: 46, layers: 3 },
    run(ctx, p) {
      const c = P.readCentre(ctx, p);
      const rng = ctx.pinnedRng('tree', p.seed, 'crown');
      const L = p.layers ?? 3;
      const sink = p.primitives ? Array.from({ length: L }, () => []) : null;
      const layers = crownLayers(rng, c, p.r ?? 40, L, p.bubble ?? BUBBLE, sink, p.feather ?? TREE_FEATHER);
      const out = paintLayers(ctx, { layers, circles: sink, name: p.name ?? 'Tree', color: p.color ?? TREE_COLOR, height: p.heightCm ?? TREE_HEIGHT, feather: p.feather ?? TREE_FEATHER, edge: p.edge, outline: p.outline ?? TREE_OUTLINE, extra: p.extra, blocks: p.block !== false });
      return { summary: `tree: ${L} layer(s), ${out.zones} zone(s), radius ${p.r ?? 40}`, details: { layers: L, zones: out.zones } };
    },
  },
  {
    name: 'trees.mass',
    kind: 'create',
    summary: 'A mass of trees from a polygon: the outline gets large-scale noise, every layer is the polygon shrunk a little, flat inside, with random circles along its edge. Impassable by default.',
    description:
      'Takes a polygon (any ShapeSpec) and paints it as a mass of trees: the outline is first moved by large-scale noise ("rough" px, blobs of "roughScale" px) so it is never a plain polygon; then every layer (2 to 4) is the rough polygon shrunk by a step, filled flat ' +
      'inside, with circles of random size placed at random along its edge (the crowns at the edge). The layers are tones of one colour with growing heights (the shadows), the bottom layer has the ink outline. ' +
      'It is the WALL of woods: it makes an invisible obstacle under the paint ("block": true, the default; false = a grove you walk through), the child feature "<as>~block"; the layers above the first are "<as>~l2" ... Deterministic per seed.',
    params: {
      shape: P.shapeSpec('The polygon of the mass (ShapeSpec: points for a free-form polygon, blob, ref ...); required.', { required: true }),
      rough: { type: 'number', min: 0, max: 500, description: 'Amplitude in world units of the large-scale noise on the outline (default 10 % of the square root of the area, 12 to 120).' },
      roughScale: { type: 'number', min: 40, max: 2000, default: 300, description: 'Size in world units of the blobs of that noise.' },
      treeRadius: { type: 'number', min: 10, max: 400, description: 'Radius of one tree of the mass (default 2.6 x bubble): the mass is made of single trees scattered along its edge, each drawn like tree.add and merged into the mass.' },
      ring: { type: 'number', min: 10, max: 800, description: 'The width of the density ramp (default 2.4 x treeRadius): the chance of a tree rises from 0 to 100 % over the first ring from the edge and stays full over a second ring, so the band of real trees is two rings wide (0 to 200 %); only inside it the layer is a solid fill (a mass narrower than four rings has none). The layers above the first are shrunk by about half of it each.' },
      bubble: bubbleParam,
      layers: layersParam,
      block: { type: 'boolean', default: true, description: 'true (default): the bottom layer stops walking and shots: the obstacle is made at compile from the same bubbles the client draws (an octagon each); false: the mass is only a picture.' },
      primitives: primitivesParam,
      ...lookParams,
      name: P.name('Name of the bottom layer (default "Trees"); the layers above add " layer 2" ...'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => checkLayers(p, path, errors),
    example: { op: 'trees.mass', as: 'grove-1', name: 'Old Grove', shape: { type: 'points', points: [[-600, -500], [-100, -600], [300, -300], [250, 150], [-250, 300], [-650, 0]] }, layers: 3 },
    run(ctx, p) {
      const base = ctx.shape(p.shape, 'shape');
      const area = base.reduce((n, ex) => n + exPolygonArea(ex), 0);
      const rng = ctx.pinnedRng('trees', p.seed, 'mass');
      const noise = ctx.pinnedNoise('trees', p.seed, 'rough');
      const L = p.layers ?? 3;
      const { layers, circles, cores } = massLayers(rng, noise, base, { primitives: p.primitives === true, L, rough: p.rough ?? clamp(0.1 * Math.sqrt(area), 12, 120), roughScale: p.roughScale ?? 300, ring: p.ring ?? 2.4 * (p.treeRadius ?? 2.6 * (p.bubble ?? BUBBLE)), circleR: p.bubble ?? BUBBLE, treeR: p.treeRadius ?? 2.6 * (p.bubble ?? BUBBLE), feather: p.feather ?? TREE_FEATHER });
      const name = p.name ?? 'Trees';
      const out = paintLayers(ctx, { layers, circles, cores, name, color: p.color ?? TREE_COLOR, height: p.heightCm ?? TREE_HEIGHT, feather: p.feather ?? TREE_FEATHER, edge: p.edge, outline: p.outline ?? TREE_OUTLINE, extra: p.extra, blocks: p.block !== false });
      const blocks = p.block !== false && layers.length > 0;
      return { summary: `trees mass: ${layers.length} layer(s), ${out.zones} zone(s)${blocks ? ', impassable' : ''}`, details: { layers: layers.length, zones: out.zones, blocks } };
    },
  },
  {
    name: 'forest.grow',
    kind: 'create',
    summary: 'A forest from a big free-form zone and a set of clearings: single trees thicken into a dense mass of merged trees, the clearings and paths left open.',
    description:
      'Takes a big zone (a ShapeSpec, few points are enough) and optional "clearings" (ShapeSpecs: polygons or rotated rects: a camp, a cave mouth, a road verge). The zone is first turned into a set of VORONOI CELLS (Poisson sites of size "cell" over a territory much bigger than the zone; the cells whose site lies inside the zone are the forest), so its edge is made of cell sides and not of your polygon; the clearings are cut out of it exactly as given and the rest is grown like trees.mass: WHOLE trees (each drawn like tree.add, bubbles of one size) ' +
      'stand along every edge, the chance of a tree rising from 0 to 100 % over the first ring ("ring") and staying full over the second, with a noise on the width so the band is not even; deeper in the ' +
      'forest is one flat mass whose top layer is what you see. The layers are tones of one colour with growing heights (the shadows), the bottom layer has the ink outline. The whole forest is impassable ' +
      '("block": true, the default; the clearings are open), the child feature "<as>~block"; the layers above the first are "<as>~l2" ... It does NOT replace forest.add (an obstacle polygon ' +
      'drawn as a flat wash). Deterministic per seed.',
    params: {
      shape: P.shapeSpec('The zone of the forest (ShapeSpec: points for a free-form polygon, blob, ref ...); required.', { required: true }),
      clearings: { type: 'array', items: P.shapeSpec('A clearing (ShapeSpec: a polygon or a rotated rect).'), description: 'Holes of the forest: nothing grows in them and the trees thin out towards them.' },
      cell: { type: 'number', min: 60, max: 2000, default: 260, description: 'Size in world units of a Voronoi cell: the zone becomes the cells whose site lies inside it, so the edge is made of cell sides (a smaller cell = a finer edge).' },
      roads: { type: 'array', items: P.target('A road feature ("@track-lake") or selector.'), description: 'Roads that run through the forest: their strips (and "roadMargin" each side) are added to the clearings, so no tree stands on the road and the forest edge follows it. The roads must be above this op in the batch.' },
      roadMargin: { type: 'number', min: 0, max: 400, default: 40, description: 'How much wider than the road the clearing along it is, on each side.' },
      treeRadius: { type: 'number', min: 10, max: 400, description: 'Radius of one tree (default 2.6 x bubble).' },
      ring: { type: 'number', min: 10, max: 800, description: 'The width of the density ramp (default 2.4 x treeRadius): 0 to 100 % of trees over the first ring from an edge, full density over the second.' },
      rough: { type: 'number', min: 0, max: 300, description: 'Amplitude of the large-scale noise on the outline (default 25).' },
      bubble: bubbleParam,
      block: { type: 'boolean', default: true, description: 'true (default): the forest stops walking and shots, as wide as its crowns (the obstacle is made at compile from the bubbles, an octagon each; clearings stay open); false: only a picture.' },
      marks: { type: 'boolean', default: false, description: 'true: also write the forest zone, the clearings and every Voronoi cell (kind "Forest", "Clearing", "Voronoi used" / "Voronoi unused"; no game effect, but validate reports them as unreachable because the forest is impassable: a tool for LOOKING, delete them when done): they show in the schematic view (layer zones) so you can see what decided where the forest is and is not.' },
      primitives: primitivesParam,
      layers: layersParam,
      ...lookParams,
      name: P.name('Name of the forest (default "Forest"); the layers above add " layer 2" ...'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => checkLayers(p, path, errors),
    example: { op: 'forest.grow', as: 'north-wood', name: 'North Wood', shape: { type: 'points', points: [[-500, -450], [450, -500], [550, 300], [-100, 450], [-550, 200]] }, clearings: [{ type: 'rect', cx: 50, cy: -50, w: 220, h: 140, rot: 15 }], primitives: true },
    run(ctx, p) {
      const zone = ctx.shape(p.shape, 'shape');
      const clearings = [...(p.clearings ?? []).flatMap((spec, i) => ctx.shape(spec, `clearings[${i}]`)), ...roadHoles(ctx, p.roads, p.roadMargin ?? 40)];
      const bubble = p.bubble ?? BUBBLE;
      const treeR = p.treeRadius ?? 2.6 * bubble;
      const ring = p.ring ?? 2.4 * treeR;
      const rng = ctx.pinnedRng('forest', p.seed, 'sites');
      const noise = ctx.pinnedNoise('forest', p.seed, 'noise');
      const L = p.layers ?? 3;
      const name = p.name ?? 'Forest';
      const { base, cells } = forestCells(rng, zone, { cell: p.cell ?? 260 });
      const { layers, circles, cores, trees } = massLayers(rng, noise, base, { primitives: p.primitives === true, L, rough: p.rough ?? 25, roughScale: 300, ring, circleR: bubble, treeR, band: 2.7, core: 2.5, wobble: 0.8, feather: p.feather ?? TREE_FEATHER, keepOut: clearings });
      const out = paintLayers(ctx, { layers, circles, cores, name, color: p.color ?? TREE_COLOR, height: p.heightCm ?? TREE_HEIGHT, feather: p.feather ?? TREE_FEATHER, edge: p.edge, outline: p.outline ?? TREE_OUTLINE, extra: p.extra, blocks: p.block !== false });
      const blocks = p.block !== false && layers.length > 0;
      if (p.marks === true) {
        ctx.part('marks', () => {
          const mark = (regions, label, kind) => regions.forEach((ex, i) => ctx.emit.zone([{ points: ex.points, holes: [] }], { name: `${name} ${label}${regions.length > 1 ? ` ${i + 1}` : ''}`, kind, rel: 'shape' }));
          mark(zone, 'area', 'Forest');
          mark(clearings, 'clearing', 'Clearing');
          // every Voronoi cell, used by the forest (its site lies in the zone) or not
          cells.forEach((c, i) => {
            const pieces = ctx.territory ? ctx.territory.clipRegions([toRegion(c.ring)]) : [toRegion(c.ring)];       // (a cell beyond the territory edge is cut to it, or skipped)
            for (const ex of pieces) ctx.emit.zone([{ points: ex.points, holes: [] }], { name: `${name} cell ${i + 1}: ${c.used ? 'used' : 'unused'}`, kind: c.used ? 'Voronoi used' : 'Voronoi unused', rel: 'shape' });
          });
        });
      }
      return { summary: `forest: ${trees} tree(s) on ${cells.filter((c) => c.used).length} cell(s), ${out.zones} zone(s)${blocks ? ', impassable' : ''}`, details: { trees, cells: cells.filter((c) => c.used).length, zones: out.zones, blocks } };
    },
  },
];
