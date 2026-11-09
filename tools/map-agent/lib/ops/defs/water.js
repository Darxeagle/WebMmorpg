// OWNER: W (water + barrier + road.route). The ops lake.add, river.add and barrier.add. Water is GROUND PAINT only (colour zones: shore, water, depth rings,
// banks, islands, fords, bridge decks); nothing here blocks except barrier.add, the separate INVISIBLE barrier the agent lays over the water. See
// lib/ops/README.water.md and tools/map-agent/R2_PLUMBING.md ("How to add an op").

import * as P from '../params.js';
import { buildLake, checkLake } from '../build/lake.js';
import { buildRiver, checkRiver } from '../build/river.js';
import { buildBarrier } from '../build/barrier.js';

const KIND_DOC = 'ford (a shallow crossing: lighter paint, walkable) or bridge (plank deck paint, walkable). Both mark an opening a barrier keeps open.';

/** The crossing items of lake.add (a straight strip between two points). */
const LAKE_CROSSING = {
  type: 'object',
  properties: {
    kind: { type: 'string', required: true, enum: ['ford', 'bridge'], description: `The kind: ${KIND_DOC}` },
    from: P.point('Where the strip starts: [x, y], {x, y} or "@name" (put it a little onto the shore).', { required: true }),
    to: P.point('Where the strip ends (on the other shore or on an island).', { required: true }),
    width: { type: 'number', min: 20, max: 400, default: 90, description: 'Width of the opening in world units (at least 75 keeps validation quiet; the strip is made 1 wider so rounding never leaves it under the request).' },
    name: P.name('Name of the marker point. Default: "<lake> Ford" / "<lake> Bridge" (numbered when there are several). Names are locked after the first apply.'),
    marker: { type: 'boolean', default: true, description: 'false: no marker point for this crossing.' },
    color: P.color('Paint colour of the strip (default: lighter water for a ford, brown planks for a bridge).'),
  },
};

/** The crossing items of river.add (a rectangle across the river at a position on its centre line). */
const RIVER_CROSSING = {
  type: 'object',
  properties: {
    kind: { type: 'string', required: true, enum: ['ford', 'bridge'], description: `The kind: ${KIND_DOC}` },
    t: { type: 'number', min: 0, max: 1, description: 'Position: fraction (0..1) of the length of the river INSIDE the territory, from where it enters it.' },
    dist: { type: 'number', min: 0, description: 'Position: arc length in world units along the river inside the territory, from where it enters it.' },
    near: P.point('Position: the point of the river nearest to this point ([x, y], {x, y} or "@name").'),
    road: P.target('Position: where this road crosses the river (an "@road" or selector of road shapes; the first crossing along the river unless nth is given).'),
    nth: { type: 'integer', min: 1, description: 'With road: which crossing along the river (1 = the first).' },
    width: { type: 'number', min: 20, max: 400, default: 90, description: 'Length of the opening ALONG the river in world units (at least 75 keeps validation quiet; made 1 longer so rounding never leaves it under the request).' },
    name: P.name('Name of the marker point. Default: "<river> Ford" / "<river> Bridge" (numbered when there are several). Names are locked after the first apply; naming a crossing also keeps its ids stable when crossings are inserted before it.'),
    marker: { type: 'boolean', default: true, description: 'false: no marker point for this crossing.' },
    color: P.color('Paint colour of the strip (default: lighter water for a ford, brown planks for a bridge).'),
  },
};

const ISLAND = {
  type: 'object',
  properties: {
    shape: P.shapeSpec('The island outline (ShapeSpec).', { required: true }),
    color: P.color('Island colour (default a grass green).'),
    name: P.name('Name of the paint zone (default "<lake> Island").'),
  },
};

export const waterOps = [
  {
    name: 'lake.add',
    kind: 'create',
    summary: 'Paint a lake: shore, water, depth rings, islands and fords/bridges. Ground paint only: lay a barrier over it with barrier.add to make it block.',
    description:
      'The lake is a ShapeSpec outline (blob, ellipse, points, ...). It paints, bottom to top: the shore (the outline grown by shore.width), the water, depth rings (the outline shrunk by k x step, each darker), islands, then the crossings. ' +
      'It creates NO obstacle: add "barrier.add" with shape "@<as>.water" and crossings "@<as>" afterwards if the lake must block. ' +
      'A crossing is a straight strip from "from" to "to": ford = lighter paint, bridge = deck paint; each makes a marker point (kind Ford / Bridge, role crossing) unless marker is false. ' +
      'The strip is also the opening a barrier keeps free (barrier.add { crossings: "@<as>" }). The feature is a tree: <as>~shore, <as>~water, <as>~islands, <as>~crossings~<label>. ' +
      'Roles: shore water deep island ford bridge (paint) and crossing (marker points): "@<as>.water" is the water outline, "@<as>.crossings" the markers.',
    params: {
      shape: P.shapeSpec('The lake outline (ShapeSpec): blob, ellipse, ragged, points, ref ...', { required: true }),
      name: P.name('Base name of the paint zones and of the crossing markers (default "Lake").'),
      water: {
        type: 'object',
        description: 'The water: { color ("#3f7fb0"), deep: the depth rings }.',
        properties: {
          color: P.color('Water colour (default "#3f7fb0").'),
          deep: { type: 'any', description: 'Depth rings: false for flat water, or { steps 1..8 (3), step 8..400 (55: ring k is the outline shrunk by k x step), darken 0..0.6 (0.14: each ring is this much darker per k) }. Default: 3 rings.' },
        },
      },
      shore: { type: 'any', description: 'The sand/mud band around the water: false for none, or { width 5..400 (60), color ("#cdbb8a") }.' },
      islands: { type: 'array', items: ISLAND, description: 'Islands painted above the water: [{ shape, color?, name? }]. They are paint only (a barrier over the lake blocks them too unless you cut them out with barrier.add cut).' },
      crossings: { type: 'array', items: LAKE_CROSSING, description: 'Fords and bridges: [{ kind, from, to, width: 90, name?, marker: true, color? }].' },
      confirmRename: P.confirmRename('a crossing marker (point name)'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => checkLake(p, path, errors),
    roles: ['shore', 'water', 'deep', 'island', 'crossing', 'ford', 'bridge'],
    orderKinds: ['colorZone'],
    example: {
      op: 'lake.add',
      as: 'mirror-lake',
      name: 'Mirror Lake',
      shape: { type: 'blob', at: [1000, -1200], rx: 420, ry: 300, rot: 18, roughness: 0.22, seed: 3 },
      islands: [{ shape: { type: 'blob', at: [1040, -1180], rx: 70, ry: 50, seed: 9 } }],
      crossings: [{ kind: 'bridge', from: [560, -1200], to: [1040, -1180], width: 90 }],
    },
    run(ctx, p) {
      return buildLake(ctx, p);
    },
  },

  {
    name: 'river.add',
    kind: 'create',
    summary: 'Paint a river along a smooth, optionally meandering centre line: banks, water, a darker core, fords and bridges. Ground paint only: lay a barrier over it with barrier.add to make it block.',
    description:
      'The centre line goes through your control points (a smooth curve; smooth false keeps straight segments), an optional meander bends it like a river, and with edge "run-off" (default) an end within 400 units of the territory edge is extended past it so no rounded end shows inside the map. ' +
      'It paints, bottom to top: the bank strip (width + 2 x bank.width), the water strip, a darker core (water.deep.share of the width), then the crossings. All of it is clipped to the territory. ' +
      'It creates NO obstacle: add "barrier.add" with shape "@<as>.water" and crossings "@<as>" afterwards if the river must block (a narrow stream can stay walkable paint). ' +
      'A crossing is a rectangle across the river at a position on the centre line (t, dist, near or road): ford = lighter paint, bridge = deck paint; length (width) is measured along the river. Each makes a marker point (kind Ford / Bridge, role crossing) unless marker is false. ' +
      'The feature is a tree: <as>~banks, <as>~water, <as>~crossings~<label>. Roles: bank water deep ford bridge (paint) and crossing (marker points): "@<as>.water" is the water outline, "@<as>.bridges" the decks.',
    params: {
      path: P.pathOf('Control points of the centre line, at least 2 ([x, y], {x, y} or "@alias").', 2, { required: true }),
      smooth: { type: 'any', format: 'smooth', default: true, description: 'true (default) or { tension 0..1, step 4..1000 }: a smooth curve through the control points. false: straight segments.' },
      meander: {
        type: 'object',
        properties: {
          amplitude: { type: 'number', min: 1, max: 2000, default: 40, description: 'Largest sideways shift of a bend in world units.' },
          wavelength: { type: 'number', min: 50, max: 20000, default: 600, description: 'Length of one bend in world units.' },
        },
        description: 'Bends the centre line like a river: { amplitude 40, wavelength 600 }. Off by default. A bend tighter than half the width warns.',
      },
      meanderSeed: { type: 'integer', description: 'Pins the meander of THIS river absolutely (otherwise the op seed / batch seed re-roll it).' },
      width: { type: 'number', required: true, min: 4, max: 4000, description: 'Clear water width in world units.' },
      name: P.name('Base name of the paint zones and of the crossing markers (default "River").'),
      bank: { type: 'any', description: 'The bank band on both sides: false for none, or { width 4..400 (45), color ("#b9a878") }.' },
      water: {
        type: 'object',
        description: 'The water: { color ("#3f6f9a"), deep: the darker core }.',
        properties: {
          color: P.color('Water colour (default "#3f6f9a").'),
          deep: { type: 'any', description: 'The darker core: false for none, or { share 0.15..0.9 (0.5: core width = share x river width), darken 0..0.6 (0.2), color? }. Default: a core.' },
        },
      },
      crossings: { type: 'array', items: RIVER_CROSSING, description: 'Fords and bridges: [{ kind, <t | dist | near | road>, width: 90, name?, marker: true, color? }].' },
      edge: { type: 'string', enum: ['run-off', 'none'], default: 'run-off', description: 'run-off (default): an end near the territory edge is extended past it. none: the ends stay as given (rounded).' },
      confirmRename: P.confirmRename('a crossing marker (point name)'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => checkRiver(p, path, errors),
    roles: ['bank', 'water', 'deep', 'crossing', 'ford', 'bridge'],
    orderKinds: ['colorZone'],
    example: {
      op: 'river.add',
      as: 'ashen-river',
      name: 'Ashen River',
      path: [[-1900, -900], [-1000, -1100], [0, -950], [1000, -1150], [1900, -950]],
      width: 130,
      meander: { amplitude: 60, wavelength: 800 },
      crossings: [{ kind: 'ford', near: [-600, -1000], width: 110 }, { kind: 'bridge', near: [700, -1000], width: 90, name: 'Ashen Bridge' }],
    },
    run(ctx, p) {
      return buildRiver(ctx, p);
    },
  },

  {
    name: 'barrier.add',
    kind: 'create',
    summary: 'Lay an invisible barrier over an area (water): obstacle polygons that stop walking (and, unless shootThrough, shots) but are not drawn, with openings for fords and bridges.',
    description:
      'The area is any ShapeSpec, usually the water paint of a lake or river: "@mirror-lake.water" / "@ashen-river.water" (the outline of the shapes with role water). It is pulled in by inset (the barrier edge sits just inside the painted edge), ' +
      'the openings are subtracted and the rest is clipped to the territory and cut into hole-free pieces of at most 240 vertices. ' +
      'crossings names one or more features (a lake or river): the paint strips of their fords and bridges are the openings, each a straight corridor so the walkable gap equals the crossing width. cut adds hand-drawn openings (ShapeSpecs). ' +
      'Defaults: invisible true (left out of client.json, kept in the server file), shootThrough true (shots and aimed skills pass over the water; the barrier stops walking only) and passable false, kind "Barrier". ' +
      'Order: put barrier.add AFTER the lake/river (it reads their paint) and BEFORE the roads that must route around it (road.route sees only what is above it).',
    params: {
      shape: P.shapeSpec('The area to block (ShapeSpec), e.g. "@ashen-river.water", a blob, a ref ...', { required: true }),
      inset: { type: 'number', min: 0, max: 200, default: 4, description: 'The area is shrunk by this much before it becomes the barrier (the barrier edge sits this far inside the painted edge).' },
      crossings: P.target('Feature(s) whose ford/bridge shapes are the openings: "@ashen-river", ["@ashen-river", "@mirror-lake"] or a selector.'),
      cut: { type: 'array', items: P.shapeSpec('A shape subtracted from the barrier (an extra opening).'), description: 'Extra openings: ShapeSpecs subtracted from the barrier.' },
      name: P.name('Name of the barrier pieces (default "Barrier").', { default: 'Barrier' }),
      kind: { type: 'string', default: 'Barrier', description: 'Free-text kind label of the obstacle (default "Barrier").' },
      color: P.color('Obstacle colour (preview only while the barrier is invisible; default "#3b5f86").', { default: '#3b5f86' }),
      invisible: { type: 'boolean', default: true, description: 'true (default): not drawn by any client (left out of client.json), kept in the server file. false: drawn like a wall.' },
      passable: { type: 'boolean', default: false, description: 'true: you can walk through the barrier (it is left out of the navmesh); rarely what water wants. Only true is stored.' },
      shootThrough: { type: 'boolean', default: true, description: 'true (default): shots and sight pass over the water, the barrier stops walking only. false: it also stops line of sight (skills with an aim point cannot be cast across it).' },
      clip: { type: 'boolean', default: true, description: 'Clip the barrier to the territory (shrunk by 2): a river that runs off the map gives no outside obstacle. false keeps the parts outside.' },
      sealEdge: { type: 'boolean', default: true, description: 'With clip: fill the wedges the barrier leaves against the territory edge where it meets it at a sharp angle (dead-end slivers of walkable ground thinner than the minimum corridor 75 that validation would report). Gaps between barrier pieces and the openings are never filled.' },
      extra: P.extra,
      order: P.order,
    },
    roles: ['obstacle'],
    example: { op: 'barrier.add', as: 'pond-barrier', name: 'Pond Barrier', shape: { type: 'blob', at: [-1100, -1100], rx: 300, ry: 220, seed: 5 }, inset: 4 },
    run(ctx, p) {
      return buildBarrier(ctx, p);
    },
  },
];
