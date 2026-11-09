// The op rocks.mass: a rock mass from a rocks zone and a zone of passages, as a drawn obstacle mass like a wall (see build/rocks.js). defs/index.js includes rockOps.

import * as P from '../params.js';
import { obstacleFlagsOf } from '../../doc/shapes.js';
import { offsetRegions, booleanRegions, chunkByVertices } from '../../geom/clip.js';
import { roughenRegions } from '../../geom/finish.js';
import { lookFlagsOf, checkDrawnVertices } from '../lookFlags.js';
import { cleanRegion } from '../build/trees.js';
import { rockCells, rockBridges, floorOf, smoothRegion, pushInside, pullToDistance } from '../build/rocks.js';
import { toRegion } from '../../geom/poly.js';
import { roadHoles } from '../build/roadCuts.js';
import { tone } from '../build/house.js';
import { MAX_HEIGHT_CM } from '../../kernel/look.js';

const ROCK_COLOR = '#7d7b78';       // the base colour of a layered rock (a single layer takes the look's own colour of its kind)
const FLOOR_HEIGHT = 80;       // the height of one floor when the author gives none (several floors)
/** Every floor up is this much lighter (a share of the base tone) and this much less saturated than the one below, whatever the number of floors. */
const LIGHTEN_PER_FLOOR = 0.23;
const FADE_PER_FLOOR = 0.14;

/** The colour with `share` (0..1) of its saturation taken away: mixed towards the grey of the same brightness. */
function desaturate(hex, share) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const grey = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const out = c.map((v) => Math.max(0, Math.min(255, Math.round(v + (grey - v) * share))));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export const rockOps = [
  {
    name: 'rocks.mass',
    kind: 'create',
    summary: 'A rock mass from a rocks zone and a zone of passages: the Voronoi cells that lie in the rocks and miss the passages, as an obstacle mass drawn like a wall. Impassable by default.',
    description:
      'Takes the ROCKS zone ("shape") and the zone of PASSAGES ("passages": ShapeSpecs, polygons or rotated rects) and builds the rock from Voronoi cells: a Voronoi field (Poisson sites, "cell" units apart, over a territory ' +
      'bigger than the rocks zone) is judged cell by cell by the share of its area: more than "passageShare" (default 10 %) in the passages: rejected; less than "insideShare" (default 25 %) inside the rocks zone: not ' +
      'used; otherwise taken. The rock is the union of the taken cells, cut off the passages exactly (a passage is never narrower than given), and it is made as an obstacle mass of the kind "Rock", drawn by the ' +
      'parchment look exactly like a wall (colour, "heightCm", the ink outline and the shadows are the look\'s own), so it stops walking and shots like a wall. "drawnOnly": true makes it a picture only. ' +
      '"marks": true also writes the rocks zone, the passages and every cell as named zones (kinds Rocks, Passage, Voronoi taken / rejected / unused) so the schematic view shows what decided where the rock is. Deterministic per seed.',
    params: {
      shape: P.shapeSpec('The ROCKS zone (ShapeSpec: points, blob, boolean ...); required. The rock is made of the Voronoi cells that have at least insideShare of their area in it.', { required: true }),
      passages: { type: 'array', items: P.shapeSpec('A passage (ShapeSpec: a polygon, a rotated rect ...).'), description: 'The zone of passages in the rock: a cell with more than "passageShare" of its area in them is rejected, and the rock is cut off them exactly, so a passage is never narrower than given.' },
      roads: { type: 'array', items: P.target('A road feature ("@track-mine") or selector.'), description: 'Roads that run through the rock: their strips (and "roadMargin" each side) are added to the passages, so the Voronoi cells are built AROUND the road and the rock gets a way through exactly where the road goes. The roads must be above this op in the batch.' },
      roadMargin: { type: 'number', min: 0, max: 400, default: 40, description: 'How much wider than the road the passage along it is, on each side.' },
      cell: { type: 'number', min: 20, max: 1000, default: 120, description: 'Size in world units of a Voronoi cell (half the size of a forest cell): the edge of the rock is made of cell sides.' },
      bridge: { type: 'number', min: 0, max: 1, default: 0.4, description: 'Bridges for parts of the rock that came apart: a path of SMALLER Voronoi cells (this share of "cell") is laid between them through cells that are allowed (enough inside the rocks zone, hardly any in a passage), at most 14 cells long. 0 = no bridges.' },
      passageShare: { type: 'number', min: 0, max: 1, default: 0.1, description: 'How much of a cell (by area) may lie in the passages: a cell with more is rejected.' },
      insideShare: { type: 'number', min: 0, max: 1, default: 0.25, description: 'How much of a cell (by area) must lie INSIDE the rocks zone for the cell to be taken: a cell with that much or more inside is taken (so the rock may reach out of the zone by part of a cell), a cell with less is not.' },
      layers: { type: 'integer', min: 1, max: 12, default: 8, description: 'The MOST floors to make, 1 to 12: floors are made one after another for as long as one fits (a new Voronoi field of its own inside the floor below, only the cells entirely inside it), so a small rock has fewer. The bottom floor is the whole rock (darkest, impassable, with the ink outline); every floor above is a smoothed union of such cells, lighter and higher, with no outline, so the look casts a shadow for every step (a terraced cliff). The heights are equal shares of heightCm over the floors made (the top one has heightCm). The upper floors are only pictures. 1 = the plain mass.' },
      rough: { type: 'number', min: 0, max: 200, default: 0, description: 'Amplitude in world units of large-scale noise on the outline (default 0: the straight sides of the cells stay as they are).' },
      roughScale: { type: 'number', min: 20, max: 1000, default: 140, description: 'Size in world units of the blobs of that noise.' },
      marks: { type: 'boolean', default: false, description: 'true: also write the rocks zone, the passages and every Voronoi cell (kinds Rocks, Passage, Voronoi taken / rejected / unused; no game effect, but validate reports them as unreachable: a tool for LOOKING, delete them when done) as named zones.' },
      smooth: { type: 'integer', min: 0, max: 40, default: 2, description: 'Smoothing passes on the outline of every layer: the vertices stay (the same count) but the sharp teeth of the cell sides are blunted, without shrinking the rock. 0 = off. The sides cut off a passage stay straight.' },
      floorDistance: { type: 'number', min: 0, max: 400, default: 50, description: 'The width of the strip between a floor and the floor below it that the vertices are pulled towards (0 = off): a vertex of the upper floor that is 50 from the lower edge stays, one further away comes closer by "floorPull" of the difference, one closer goes out by the same share. BOTH floors are moved towards each other: the vertices of the floor below too (inward when far, outward when close; the passages are cut out of it again afterwards).' },
      floorReach: { type: 'number', min: 0, max: 2000, default: 300, description: 'Vertices further than this from the other floor are left alone by the pulling (they have no partner).' },
      floorPull: { type: 'number', min: 0, max: 1, default: 0.2, description: 'The share of the difference to floorDistance that one pass closes (default 20 %).' },
      floorPasses: { type: 'integer', min: 1, max: 20, default: 3, description: 'How many such passes are made.' },
      floorFalloff: { type: 'number', min: 0, max: 1, default: 0.5, description: 'How much weaker the pulling gets with every floor up: floor 2 is pulled by floorPull, floor 3 by floorPull x floorFalloff, floor 4 by floorPull x floorFalloff squared ... (1 = no falloff).' },
      floorGap: { type: 'number', min: 0, max: 100, default: 14, description: 'The clear margin in world units between a floor and the edge of the floor below it: after the smoothing the vertices of a floor are pushed away from that edge until they are at least this far in, so a floor never reaches the edge below (the look\'s wobble moves both edges by the same noise, and the lower mass also jitters its corners by a few px).' },
      wobble: { type: 'number', min: 0, max: 15.75, default: 6, description: 'How far in px the outline of EVERY layer wanders by hand (noise added to the distance in the client shader: it moves the edge, the ink line and the shadows together, the polygon itself is not touched). 0 = ruler straight.' },
      feather: { type: 'number', min: 0, max: 255, default: 0, description: 'Softness in px of the watercolour edge of every layer (default 0 = crisp, like a wall). Note: with a feather the client draws the ink line along the soft edge, not along the polygon.' },
      color: P.color('Base colour of the rock: with several floors the floors are tones of it (default grey #7d7b78), with one floor it is the colour of the mass (default: the look\'s own colour of the kind).'),
      kind: { type: 'string', default: 'Rock', description: 'Free-text label of the mass (default "Rock"); the look gives it the default height of its kind (Rock 400, Cliff 600).' },
      ...P.obstacleFlags,
      heightCm: { type: 'integer', min: 1, max: MAX_HEIGHT_CM, description: `The height of ONE floor in whole centimetres: floor k stands (k + 1) x heightCm high, so every step is one heightCm and its shadow the same length (default ${FLOOR_HEIGHT} with several floors; a single floor without it gets the height of its kind, Rock 400).` },
      drawnOnly: P.massLook.drawnOnly,
      name: P.name('Name of the rock (default "Rocks").'),
      extra: P.extra,
      order: P.order,
    },
    check: () => {},
    example: { op: 'rocks.mass', as: 'cliffs-1', name: 'Grey Cliffs', shape: { type: 'points', points: [[-500, -300], [-100, -400], [400, -250], [450, 200], [0, 350], [-450, 150]] }, passages: [{ type: 'rect', cx: 0, cy: 0, w: 500, h: 90, rot: 10 }] },
    run(ctx, p) {
      const zone = ctx.shape(p.shape, 'shape');
      const passages = [...(p.passages ?? []).flatMap((spec, i) => ctx.shape(spec, `passages[${i}]`)), ...roadHoles(ctx, p.roads, p.roadMargin ?? 40)];
      const rng = ctx.pinnedRng('rocks', p.seed, 'mass');
      const cellSize = p.cell ?? 120;
      const coarse = cellSize > 0 ? rockCells(rng, zone, passages, { cell: cellSize, passageShare: p.passageShare ?? 0.1, insideShare: p.insideShare ?? 0.25 }) : { body: zone, cells: [] };
      const bridges = cellSize > 0 && (p.bridge ?? 0.4) > 0 ? rockBridges(rng, zone, passages, coarse.body, { fine: cellSize * (p.bridge ?? 0.4), passageShare: p.passageShare ?? 0.1, insideShare: p.insideShare ?? 0.25 }) : { body: coarse.body, cells: [] };
      const body = bridges.body;
      const cells = [...coarse.cells, ...bridges.cells];
      let rock = smoothRegion(body, p.smooth ?? 2);
      if ((p.rough ?? 0) > 0) rock = roughenRegions(rock, { amp: p.rough, scale: p.roughScale ?? 140, octaves: 2, noise: ctx.pinnedNoise('rocks', p.seed, 'rough') });
      if (passages.length > 0) rock = booleanRegions('difference', rock, passages);
      // an opening (in, then out): where the edge meets a passage it can leave a hair-thin horn or a hole that touches the outline at a point; the split into hole-free pieces would then
      // produce outlines that cross themselves and the whole body vanishes when rounded
      rock = cleanRegion(offsetRegions(offsetRegions(rock, -2.5, { join: 'round' }), 2.5, { join: 'round' }), { tolerance: 1.5, minArea: 300 });
      const name = p.name ?? 'Rocks';
      const kind = p.kind ?? 'Rock';
      const L = p.layers ?? 8;
      // heightCm is the height of ONE floor: floor k stands (k + 1) x heightCm high (one floor without heightCm gets the height of its kind, Rock 400)
      const heightOf = (k) => (floors.length === 1 ? p.heightCm : Math.min(MAX_HEIGHT_CM, (p.heightCm ?? FLOOR_HEIGHT) * (k + 1)));
      const colourOf = (k) => (floors.length === 1 ? p.color : desaturate(tone(p.color ?? ROCK_COLOR, 0.55 + LIGHTEN_PER_FLOOR * k), Math.min(0.9, FADE_PER_FLOOR * k)));
      let made = [];
      const gap = p.floorGap ?? 14;
      const evenOn = (p.floorDistance ?? 50) > 0;
      const pullOpts = { distance: p.floorDistance ?? 50, pull: p.floorPull ?? 0.2, passes: p.floorPasses ?? 3, reach: p.floorReach ?? 300 };
      const fit = (region, lower) => cleanRegion(booleanRegions('intersect', pushInside(region, lower, gap), offsetRegions(lower, -gap * 0.9, { join: 'round' })), { tolerance: 0.5, minArea: 300 });
      // 1. the floors, bottom first. Every new floor comes from its own Voronoi field, inside the floor below (smoothed like it). Then the pair is evened: the vertices of BOTH are moved to the
      //    distance floorDistance from the other floor's edge (floorPull of the difference per pass), the floor below is made right again (the passages cut out of the bottom, the floor under
      //    it kept clear of the edge), and the floor above is kept floorGap inside it.
      const floors = [rock];
      for (let k = 1; k < L; k++) {
        const lower = floors[k - 1];
        let upper = smoothRegion(floorOf(rng, lower, { cell: cellSize > 0 ? cellSize : 120 }), p.smooth ?? 2);
        if (upper.length === 0) break;
        if (evenOn) {
          const pull = pullOpts.pull * (p.floorFalloff ?? 0.5) ** (k - 1);       // the higher the floor, the weaker the pulling
          const lowerMoved = pullToDistance(lower, upper, { ...pullOpts, pull, side: 'outside' });
          const upperMoved = pullToDistance(upper, lower, { ...pullOpts, pull, side: 'inside' });
          floors[k - 1] = k === 1
            ? cleanRegion(offsetRegions(offsetRegions(passages.length > 0 ? booleanRegions('difference', lowerMoved, passages) : lowerMoved, -2.5, { join: 'round' }), 2.5, { join: 'round' }), { tolerance: 1.5, minArea: 300 })
            : fit(lowerMoved, floors[k - 2]);
          upper = upperMoved;
        }
        const fitted = fit(upper, floors[k - 1]);
        if (fitted.length === 0) break;
        floors.push(fitted);
      }
      // 2. the pictures
      for (let k = 0; k < floors.length; k++) {
        const region = floors[k];
        const lname = k === 0 ? name : `${name} layer ${k + 1}`;
        const emit = () => {
          if (k > 0) return ctx.emit.polygons(chunkByVertices(region).pieces, { as: 'colorZone', name: lname, color: colourOf(k), feather: p.feather ?? 0, edge: 0, height: heightOf(k), extra: { ...p.extra, role: 'rock', wobble: p.wobble ?? 6, relax: 0 }, holes: 'split', rel: 'rock' });
          const look = lookFlagsOf(ctx, { ...p, heightCm: heightOf(k) }, { kind });
          const bottom = ctx.emit.polygons(chunkByVertices(region).pieces, { as: 'polygon', name: lname, color: colourOf(k), kind, extra: { ...p.extra, feather: p.feather ?? 0, wobble: p.wobble ?? 6 }, flags: { ...obstacleFlagsOf(p), ...look }, holes: 'split', rel: 'rock' });
          if (Object.keys(look).length > 0) checkDrawnVertices(ctx, bottom, 'the rock');
          return bottom;
        };
        const layer = k === 0 ? emit() : ctx.part(`l${k + 1}`, emit);
        made = made.concat(layer);
      }

      if (p.marks === true) {
        ctx.part('marks', () => {
          const mark = (regions, label, markKind) => regions.forEach((ex, i) => ctx.emit.zone([{ points: ex.points, holes: [] }], { name: `${name} ${label}${regions.length > 1 ? ` ${i + 1}` : ''}`, kind: markKind, rel: 'shape' }));
          mark(zone, 'zone', 'Rocks');
          mark(passages, 'passage', 'Passage');
          cells.forEach((c, i) => {
            const clipped = ctx.territory ? ctx.territory.clipRegions([toRegion(c.ring)]) : [toRegion(c.ring)];
            for (const ex of clipped) ctx.emit.zone([{ points: ex.points, holes: [] }], { name: `${name} cell ${i + 1}`, kind: `Voronoi ${c.state}`, rel: 'shape' });
          });
        });
      }
      const count = (s) => cells.filter((c) => c.state === s).length;
      return { summary: `rocks: ${count('taken')} taken / ${count('rejected')} rejected cell(s), ${made.length} piece(s)`, details: { taken: count('taken'), rejected: count('rejected'), pieces: made.length } };
    },
  },
];
