// OWNER: S (structures + buildings + settlement). The ops wall.add, fence.add, room.add, corridor.add, building.add go into this list;
// defs/index.js already includes it, library.js is never edited. See tools/map-agent/R2_PLUMBING.md ("How to add an op").
//
// Everything geometric lives in lib/geom/{path,building,layout}.js and lib/ops/build/*.js; the defs here only declare the parameters,
// translate them into builder options and say what the op created (summary + details).

import { obstacleFlagsOf } from '../../doc/shapes.js';
import { toRegion } from '../../geom/poly.js';
import { MAX_HEIGHT_CM } from '../../kernel/look.js';
import { STRUCTURE_CODES as C } from '../codes.structures.js';
import { checkPoint } from '../points.js';
import * as P from '../params.js';
import { lookFlagsOf } from '../lookFlags.js';
import { gapsParam, checkGaps, DEFAULT_GAP_WIDTH, WIDEN } from '../build/gaps.js';
import { buildWall, readCentreLine, emitGateMarkers, emitTowerMarkers, outwardOf, roomCentreLine, corridorRegions, emitPieces, DEFAULT_WALL_COLOR, TOWERS } from '../build/wall.js';
import { planBuilding, facingRotation, buildBuilding, describeBuilding, floorParam, checkFloor, readFloor, DEFAULT_WALL_COLOR_BUILDING, DEFAULT_FLOOR_COLOR, DEFAULT_DOOR } from '../build/building.js';
import { smoothPath, dedupePath, COMPASS } from '../../geom/poly.js';
import { readSmooth } from '../points.js';
import { strokePath } from '../../geom/clip.js';
import '../build/gapGuard.js';

const round = Math.round;

// ---- shared parameter helpers (also used by defs/settlement.js) -----------------------------------------------------------------

/** What the agent reads about the gaps of a wall: position, clear width, where the opening faces. */
export function describeGaps(gaps, clockwise) {
  return gaps.map((g) => {
    const out = outwardOf(g, clockwise);
    return {
      index: g.index,
      ...(g.name !== undefined ? { name: g.name, kind: g.kind } : {}),
      x: round(g.x),
      y: round(g.y),
      width: g.width,
      clear: g.face,
      outward: { x: Math.round(out.x * 1000) / 1000, y: Math.round(out.y * 1000) / 1000 },
      source: g.source,
      ...(g.guards > 0 ? { guards: g.guards } : {}),
    };
  });
}

/** `face`: a compass word, degrees, or a point ("@ref", [x, y]): where the front (the door side) of a building looks. */
export const FACE_PARAM = {
  type: 'any',
  description: 'Where the door side looks: a compass word (N NE E SE S SW W NW), degrees (clockwise on screen, 0 = east, 90 = south) or a point / "@ref" (the building turns to face it). Default S. Whole-degree rotation: the door direction is off by at most 0.5 degrees.',
};

export function checkFace(face, path, errors) {
  if (face === undefined || typeof face === 'number') return;
  if (typeof face === 'string' && !face.startsWith('@')) {
    if (!(face in COMPASS)) errors.push({ path, message: `expected a compass word (${Object.keys(COMPASS).join(' ')}), degrees, a point or an "@ref", got ${JSON.stringify(face)}` });
    return;
  }
  checkPoint(face, path, errors);
}

/** The parameters a single building takes (building.add) and a settlement slot takes (without the position and the name rules). */
export const BUILDING_SHAPE_PARAMS = {
  size: { type: 'number', min: 50, max: 2000, description: 'Outer size of a square building in world units (default 175 = 7 x 7 cells, the smallest full house). Snapped to whole cells; the column count gets the parity that centres the door.' },
  w: { type: 'number', min: 50, max: 2000, description: 'Outer width (the side with the door) instead of size.' },
  h: { type: 'number', min: 50, max: 2000, description: 'Outer depth instead of size.' },
  cellSize: { type: 'integer', min: 20, max: 50, default: 25, description: 'Cell edge in world units (default 25, the editor standard).' },
  door: { type: 'object', properties: { width: { type: 'number', min: 25, max: 400, default: DEFAULT_DOOR, description: 'Doorway width, rounded UP to whole cells (default 75 = 3 cells). Under 75 is built as asked and warned.' } }, description: 'The doorway in the middle of the front side.' },
  wallColor: P.color(`Colour of the walls (default ${DEFAULT_WALL_COLOR_BUILDING}).`),
  floor: floorParam('The floor paint inside the footprint ("<name> Floor", a colour zone)', DEFAULT_FLOOR_COLOR),
  points: {
    type: 'object',
    properties: {
      interior: { type: 'boolean', default: true, description: 'Create "<name> Interior" (kind HouseInterior) at the centre.' },
      entrance: { type: 'boolean', default: true, description: 'Create "<name> Entrance" (kind HouseEntrance) just outside the door.' },
      margin: { type: 'number', min: 0, max: 200, default: 30, description: 'How far outside the footprint the entrance point stands.' },
    },
    description: 'Which marker points to create.',
  },
  ruin: {
    type: 'object',
    properties: {
      breaches: { type: 'integer', min: 1, max: 3, default: 2, description: 'How many openings to break into the three sides without the door.' },
      runCells: { type: 'integer', min: 3, max: 12, default: 3, description: 'Cells per breach (at least 3 = 75 units, so every breach is passable).' },
    },
    description: 'A ruin: the walls have breaches (role ruin instead of building; no floor unless asked).',
  },
  enterable: { type: 'boolean', default: true, description: 'false: a solid block (one rotated rect), no door, no points.' },
  home: {
    type: 'object',
    properties: {
      npc: { type: 'string', required: true, minLength: 1, maxLength: 100, description: 'NPC name exactly as in the NPC data: the point is "<npc> Home".' },
      at: { type: 'string', required: true, enum: ['entrance', 'interior'], description: 'Where the NPC stands: just outside the door or at the centre.' },
    },
    description: 'Also create the "<npc> Home" point (kind Home) at the entrance or the interior: there is no default, the brief says where.',
  },
};

/** Static check of the building parameters of an op or a settlement slot. */
export function checkBuildingParams(p, path, errors) {
  if (p.size !== undefined && (p.w !== undefined || p.h !== undefined)) errors.push({ path, message: 'give either "size" (square) or "w" and "h", not both' });
  if ((p.w === undefined) !== (p.h === undefined)) errors.push({ path, message: '"w" and "h" go together (or use "size")' });
  checkFace(p.face, `${path}.face`, errors);
  checkFloor(p.floor, `${path}.floor`, errors);
  if (p.rot !== undefined && p.face !== undefined) errors.push({ path, message: 'give either "face" or "rot", not both' });
  if (p.home && p.enterable === false) errors.push({ path: `${path}.home`, message: 'a solid block (enterable: false) has no entrance or interior for an NPC' });
  if (p.home && typeof p.home.npc === 'string' && p.home.npc !== p.home.npc.trim()) errors.push({ path: `${path}.home.npc`, message: 'the NPC name is used verbatim: remove the leading / trailing whitespace' });
  if (p.ruin && p.enterable === false) errors.push({ path: `${path}.ruin`, message: 'a ruin needs walls with a door: it cannot be a solid block' });
}

// ---- wall.add / fence.add -------------------------------------------------------------------------------------------------

const LINE_PARAMS = {
  smooth: P.smooth('true or { tension 0..1, step 4..1000 }: the wall follows a smooth curve through the control points instead of straight segments.'),
  origin: P.point('Centre of the rays of "dir" / "angle" gaps (outline only; default: the centre of the outline).'),
  kind: P.kindLabel(),
  color: P.color('Obstacle colour (merged per colour at compile).'),
  name: P.name('Name of the pieces.'),
  confirmRename: P.confirmRename('a named gate or tower marker'),
};

function checkLine(p, path, errors) {
  P.exactlyOne(p, ['path', 'outline'], path, errors, { explain: '"path" is an open line, "outline" a closed ring around an area' });
  if (p.origin !== undefined && p.outline === undefined) errors.push({ path: `${path}.origin`, message: '"origin" is the centre of the rays of an outline; a path has none' });
  checkGaps(p.gaps, `${path}.gaps`, errors, { closedOnly: p.path !== undefined });
}

function checkWall(p, path, errors) {
  checkLine(p, path, errors);
  if (p.emit === 'rects') {
    if (p.smooth) errors.push({ path: `${path}.emit`, message: '"rects" builds straight segments: use it without "smooth" (curves are polygon strokes)' });
    if (p.towers) errors.push({ path: `${path}.towers`, message: 'towers are part of the polygon strokes: use emit "polygons" with towers' });
    if (p.order !== undefined) errors.push({ path: `${path}.order`, message: 'with emit "rects" the wall is rects and "order" (a painter order) has nothing to order: leave it out' });
  }
}

/** Common tail of wall.add / fence.add: gate points, tower points, the guard note, the summary. */
function finishWall(ctx, p, built, line, { what, thickness, posts = 0 }) {
  const named = built.gaps.filter((g) => g.name !== undefined);
  let markers = { gates: 0, guards: 0 };
  if (named.length > 0) ctx.part('gates', () => (markers = emitGateMarkers(ctx, built.gaps, { clockwise: built.clockwise, thickness, towerSize: p.towers ? built.size : 0 })));
  let towerPoints = 0;
  if (p.towers?.marker && built.towers.length > 0) ctx.part('towers', () => (towerPoints = emitTowerMarkers(ctx, built.towers, { name: p.name ?? what })));
  if (markers.guards > 0) ctx.warn(C.I_GUARDS, `${markers.guards} GateGuard post(s) created: each Guard NPC template of this map spawns once per GateGuard point`, { level: 'info' });
  const widths = [...new Set(built.gaps.map((g) => g.width))].join('/');
  const bits = [`${what.toLowerCase()}: ${built.shapes.length} piece(s)`, `${built.gaps.length} gap(s)${built.gaps.length > 0 ? ` (${widths} wide)` : ''}`];
  if (posts > 0) bits.push(`${posts} post(s)`);
  if (markers.gates > 0) bits.push(`${markers.gates} gate point(s)`);
  if (markers.guards > 0) bits.push(`${markers.guards} guard post(s)`);
  if (built.towers.length > 0) bits.push(`${built.towers.length} tower(s)${towerPoints > 0 ? ' with markers' : ''}`);
  if (built.worstOffset > 0.5) bits.push(`rect rotations rounded: up to ${Math.round(built.worstOffset * 10) / 10} units off at the far ends`);
  return {
    summary: bits.join(', '),
    details: { closed: line.closed, length: round(built.info.total), pieces: built.shapes.length, gaps: describeGaps(built.gaps, built.clockwise), towers: built.towers.length, defaultGapWidth: DEFAULT_GAP_WIDTH },
  };
}

const FENCE_POSTS = { size: 14, spacing: 60 };

export const structureOps = [
  {
    name: 'wall.add',
    kind: 'create',
    summary: 'Add a wall along a path or around an outline, with gaps (gates) at chosen places, optional towers and named gate points.',
    description:
      'The wall is the stroke of a centre line: a path (open) or the outer ring of an outline (closed: regular, ellipse, blob, points, ref ... any ShapeSpec; ring walls and circles of stones are walls with a regular or ellipse outline). ' +
      'It becomes hole-free obstacle polygons (kind Wall, role wall) with exactly perpendicular cut faces at every gap, so a gap of width 90 is a clean 90-wide opening. ' +
      'Gaps are placed by dist / t / near / dir / angle / edge and are measured between the wall faces; a gap under 75 is built as asked and warned (OPS-122). A named gap also makes a point (kind Gate, role gate) at the centre of the opening; ' +
      '"guards": 1 or 2 adds GateGuard posts outside it (the server spawns a guard NPC per GateGuard point for every Guard NPC template of the map; default none). ' +
      'Without smooth the wall is straight polygon pieces; emit "rects" builds one rotated rect per straight stretch instead (whole-degree rotation). ' +
      'Re-running replaces the wall in place; the number of gaps may change freely (dropping a named gate needs confirmRename). A wall blocks movement and sight like any obstacle; no flags are set by default.',
    roles: ['wall', 'gate', 'tower'],
    orderKinds: ['polygon'],
    params: {
      path: P.pathOf('The centre line of an OPEN wall: at least 2 points ([x, y], {x, y}, "@name").', 2),
      outline: P.shapeSpec('A CLOSED wall around this area (ShapeSpec): its outer ring is the centre line of the wall.'),
      ...LINE_PARAMS,
      thickness: { type: 'number', min: 4, max: 200, default: 25, description: 'Wall thickness in world units (walls are 20-35).' },
      join: { type: 'string', enum: ['miter', 'round', 'square'], description: 'How bends are joined (default miter; round when smooth).' },
      gaps: gapsParam('Openings of the wall: each has exactly ONE position key (dist, t, near, dir, angle, edge) and a width (default 90); a name makes a Gate point.'),
      towers: TOWERS,
      emit: { type: 'string', enum: ['polygons', 'rects'], default: 'polygons', description: '"polygons" (default): strokes with exact gaps. "rects": one rotated rect per straight stretch (straight walls only).' },
      ...P.obstacleFlags,
      ...P.massLook,
      extra: P.extra,
      order: P.order,
    },
    check: checkWall,
    example: {
      op: 'wall.add',
      as: 'keep-wall',
      outline: { type: 'regular', at: [1400, -700], r: 250, sides: 8, rot: 22.5 },
      thickness: 25,
      gaps: [{ dir: 'S', width: 90, name: 'Keep South Gate' }, { dir: 'N', width: 90 }],
      towers: { corners: true, gates: true },
    },
    run(ctx, p) {
      const line = readCentreLine(ctx, p);
      const smooth = p.smooth !== undefined && p.smooth !== false;
      const built = buildWall(ctx, {
        path: line.path,
        closed: line.closed,
        control: line.control,
        origin: line.origin,
        thickness: p.thickness,
        join: p.join ?? (smooth ? 'round' : 'miter'),
        gaps: p.gaps ?? [],
        towers: p.towers ?? null,
        role: 'wall',
        name: p.name ?? 'Wall',
        color: p.color ?? DEFAULT_WALL_COLOR,
        kind: p.kind ?? 'Wall',
        extra: p.extra,
        flags: { ...obstacleFlagsOf(p), ...lookFlagsOf(ctx, p, { kind: p.kind ?? 'Wall' }) },
        emit: p.emit,
        rel: line.closed ? 'outline' : 'path',
      });
      return finishWall(ctx, p, built, line, { what: 'Wall', thickness: p.thickness });
    },
  },

  {
    name: 'fence.add',
    kind: 'create',
    summary: 'Add a fence: a thin wall with posts along a path or around an outline, with gates; shoot-through by default (shots and sight pass, it still stops walking).',
    description:
      'A fence is the same builder as a wall with a thin rail (default 6) and post bumps (default 14 wide every 60), unioned into a few polygons (kind Fence, role fence); the posts sit flush on both sides of every gap, so gates are clean. ' +
      'Gaps work exactly like wall gaps (dist / t / near / dir / angle / edge, name makes a Gate point, guards optional). ' +
      'The fence stops walking like a wall; it is marked shootThrough: true, so shots and sight pass it (it is left out of the line-of-sight layer of the server file); shootThrough: false makes it as opaque as a wall. ' +
      'posts: false leaves the bare rail; posts: { size, spacing } changes them.',
    roles: ['fence', 'gate'],
    orderKinds: ['polygon'],
    params: {
      path: P.pathOf('The line of an OPEN fence: at least 2 points.', 2),
      outline: P.shapeSpec('A CLOSED fence around this area (ShapeSpec): its outer ring is the fence line.'),
      ...LINE_PARAMS,
      rail: { type: 'number', min: 2, max: 40, default: 6, description: 'Rail thickness in world units.' },
      posts: { type: 'any', description: `false (no posts) or { "size": 6..60 (default ${FENCE_POSTS.size}), "spacing": 30..400 (default ${FENCE_POSTS.spacing}), "heightCm": 1..${MAX_HEIGHT_CM} (parchment look: the posts become separate masses of this height; default: part of the fence) }: square post bumps along the rail.` },
      gaps: gapsParam('Gates of the fence: each has exactly ONE position key (dist, t, near, dir, angle, edge) and a width (default 90); a name makes a Gate point.'),
      shootThrough: { type: 'boolean', default: true, description: 'true (default): shots and sight pass the fence (it still stops walking). false: it stops them like a wall.' },
      invisible: P.obstacleFlags.invisible,
      passable: P.obstacleFlags.passable,
      ...P.massLook,
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      checkLine(p, path, errors);
      P.checkOptional(p.posts, `${path}.posts`, errors, { size: { min: 6, max: 60 }, spacing: { min: 30, max: 400 }, heightCm: { min: 1, max: MAX_HEIGHT_CM, integer: true } }, { trueOk: false });
      if (p.posts && Number.isFinite(p.posts.size) && Number.isFinite(p.posts.spacing) && p.posts.size >= p.posts.spacing) errors.push({ path: `${path}.posts`, message: 'the posts must be smaller than their spacing' });
    },
    example: { op: 'fence.add', as: 'paddock', path: [[-1500, 900], [-1100, 960], [-700, 940], [-500, 820]], smooth: true, gaps: [{ t: 0.5, width: 100, name: 'Paddock Gate' }] },
    run(ctx, p) {
      const line = readCentreLine(ctx, p);
      const posts = P.optional(p.posts, FENCE_POSTS);
      const flags = { ...obstacleFlagsOf(p), ...lookFlagsOf(ctx, p, { kind: p.kind ?? 'Fence' }) };
      if (p.shootThrough !== false) flags.shootThrough = true;
      const built = buildWall(ctx, {
        path: line.path,
        closed: line.closed,
        control: line.control,
        origin: line.origin,
        thickness: p.rail,
        join: 'miter',
        gaps: p.gaps ?? [],
        posts,
        role: 'fence',
        name: p.name ?? 'Fence',
        color: p.color ?? '#7a5a38',
        kind: p.kind ?? 'Fence',
        extra: p.extra,
        flags,
        rel: line.closed ? 'outline' : 'path',
      });
      return finishWall(ctx, p, built, line, { what: 'Fence', thickness: p.rail });
    },
  },

  {
    name: 'room.add',
    kind: 'create',
    summary: 'Add a walled rectangular room (any rotation) with doors on chosen sides and an optional floor.',
    description:
      'A closed rectangular wall: w x h is the OUTER size, rot any angle in degrees (polygon walls, no whole-degree limit). doors lists openings by side (N E S W of the room BEFORE the rotation, N = the local top) and an offset ' +
      'along the side from its middle (positive = clockwise); a named door makes a point (kind Door, role door). A door narrower than 75 is built as asked and warned (OPS-122); a door that does not fit its side is OPS-128. ' +
      'floor paints the inside ("<name> Floor", role floor, default colour); the wall pieces are role room. For houses with an entrance and an interior point use building.add; a room has no game points.',
    roles: ['room', 'door', 'floor'],
    orderKinds: ['colorZone'],
    params: {
      ...P.centre,
      w: { type: 'number', required: true, min: 80, max: 20000, description: 'Outer width in world units (along the local x axis).' },
      h: { type: 'number', required: true, min: 80, max: 20000, description: 'Outer height (along the local y axis).' },
      rot: { type: 'number', default: 0, description: 'Rotation in degrees, clockwise on screen (any value, not only whole degrees).' },
      thickness: { type: 'number', min: 4, max: 200, default: 25, description: 'Wall thickness.' },
      doors: {
        type: 'array',
        maxItems: 16,
        items: {
          type: 'object',
          properties: {
            side: { type: 'string', required: true, enum: ['N', 'E', 'S', 'W'], description: 'Side of the room before the rotation (N = local top).' },
            offset: { type: 'number', default: 0, description: 'Distance of the door centre from the middle of the side; positive = clockwise.' },
            width: { type: 'number', min: 1, max: 2000, default: DEFAULT_GAP_WIDTH, description: 'Clear width of the door (default 90).' },
            name: { type: 'string', minLength: 1, maxLength: 120, description: 'Names the door: a point "Door" with this exact name is made at the centre of the opening.' },
          },
        },
        description: 'Doors: { side, offset, width, name? }.',
      },
      floor: floorParam('The floor paint inside the room ("<name> Floor")', '#6b5a45'),
      kind: P.kindLabel(),
      color: P.color('Wall colour.'),
      ...P.massLook,
      name: P.name('Name of the walls (default "Room"); the floor is "<name> Floor".'),
      confirmRename: P.confirmRename('a named door'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      P.checkCentre(p, path, errors);
      checkFloor(p.floor, `${path}.floor`, errors);
      if (p.w <= 2 * p.thickness + 20 || p.h <= 2 * p.thickness + 20) errors.push({ path, message: `the room is smaller than its walls: w and h must exceed ${2 * p.thickness + 20} (twice the thickness plus 20)` });
    },
    example: { op: 'room.add', as: 'ruined-hall', at: [600, -300], w: 420, h: 300, rot: 12, doors: [{ side: 'S', width: 90 }, { side: 'E', offset: -40, width: 90, name: 'Hall East Door' }], floor: { color: '#6b5a45' } },
    run(ctx, p) {
      const c = P.readCentre(ctx, p);
      const geo = roomCentreLine({ cx: c.x, cy: c.y, w: p.w, h: p.h, rot: p.rot, thickness: p.thickness });
      const name = p.name ?? 'Room';
      const gaps = (p.doors ?? []).map((d, i) => {
        const side = geo.sides[d.side];
        const room = side.len / 2 - p.thickness / 2;
        if (Math.abs(d.offset ?? 0) + (d.width + WIDEN) / 2 > room) {
          ctx.fail(C.E_SIDE, `doors[${i}]: a ${d.width} wide door at offset ${d.offset ?? 0} does not fit the ${d.side} side (the wall of that side has ${Math.round(room * 2)} units between its corners)`, {
            hint: `use a width of at most ${Math.floor(room * 2 - 2 * Math.abs(d.offset ?? 0) - WIDEN)} at that offset, or another side`,
          });
        }
        return { dist: side.start + side.len / 2 + (d.offset ?? 0), width: d.width, name: d.name, kind: 'Door', guards: 0 };
      });
      const floor = readFloor(p.floor, '#6b5a45');
      if (floor) ctx.part('floor', () => ctx.emit.polygons([toRegion(geo.path)], { as: 'colorZone', name: `${name} Floor`, color: floor.color, extra: { role: 'floor' }, rel: 'floor' }), { group: false });
      const built = buildWall(ctx, { path: geo.path, closed: true, thickness: p.thickness, join: 'miter', gaps, role: 'room', name, color: p.color ?? DEFAULT_WALL_COLOR, kind: p.kind ?? 'Wall', extra: p.extra, flags: lookFlagsOf(ctx, p, { kind: p.kind ?? 'Wall' }), rel: 'room' });
      let doors = 0;
      if (built.gaps.some((g) => g.name !== undefined)) ctx.part('doors', () => (doors = emitGateMarkers(ctx, built.gaps, { clockwise: true, thickness: p.thickness, role: 'door' }).gates));
      return {
        summary: `room: ${p.w} x ${p.h} at ${round(c.x)},${round(c.y)}, ${built.shapes.length} wall piece(s), ${built.gaps.length} door(s)${doors > 0 ? ` (${doors} named)` : ''}${floor ? ', floor' : ''}`,
        details: { at: { x: round(c.x), y: round(c.y) }, size: `${p.w}x${p.h}`, rotation: p.rot, doors: describeGaps(built.gaps, true) },
      };
    },
  },

  {
    name: 'corridor.add',
    kind: 'create',
    summary: 'Add a corridor: two walls along a path around a clear lane of a given width, with open or closed ends and an optional floor.',
    description:
      'The lane is `width` clear (default 110: comfortably above the 75 minimum; narrower is warned, OPS-122), the walls are `wall` thick on each side (default 25). ends: "open" (default), "closed" (an end wall closes the lane) or { start, end }. ' +
      'Without smooth the lane bends with miter joins; with smooth it follows a curve through the points. The wall pieces are role corridor (kind Wall), floor (optional, a colour zone of the lane) role floor.',
    roles: ['corridor', 'floor'],
    orderKinds: ['colorZone'],
    params: {
      path: P.pathOf('The centre line of the lane: at least 2 points.', 2, { required: true }),
      smooth: P.smooth(),
      width: { type: 'number', min: 20, max: 2000, default: 110, description: 'CLEAR width of the lane between the walls (default 110).' },
      wall: { type: 'number', min: 4, max: 200, default: 25, description: 'Thickness of each wall.' },
      ends: { type: 'any', description: '"open" (default), "closed", or { "start": "open"|"closed", "end": "open"|"closed" }.' },
      floor: floorParam('The floor paint of the lane ("<name> Floor")', null),
      kind: P.kindLabel(),
      color: P.color('Wall colour.'),
      ...P.massLook,
      name: P.name('Name of the walls (default "Corridor"); the floor is "<name> Floor".'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      checkFloor(p.floor, `${path}.floor`, errors);
      const ok = (v) => v === 'open' || v === 'closed';
      if (p.ends !== undefined && !ok(p.ends)) {
        if (!p.ends || typeof p.ends !== 'object' || Array.isArray(p.ends) || Object.keys(p.ends).some((k) => k !== 'start' && k !== 'end') || [p.ends?.start, p.ends?.end].some((v) => v !== undefined && !ok(v))) {
          errors.push({ path: `${path}.ends`, message: 'expected "open", "closed" or { "start": "open"|"closed", "end": "open"|"closed" }' });
        }
      }
    },
    example: { op: 'corridor.add', as: 'dry-gully', path: [[-1500, 1300], [-1100, 1250], [-800, 1400]], width: 110, wall: 25, ends: { start: 'open', end: 'closed' } },
    run(ctx, p) {
      const smooth = readSmooth(p.smooth);
      const control = dedupePath(ctx.path(p.path, 'path'));
      if (control.length < 2) ctx.fail(C.E_PATH, 'path: needs at least 2 distinct points', { hint: 'give 2 or more points that differ' });
      const path = smooth ? smoothPath(control, { ...smooth, closed: false }) : control;
      const ends = typeof p.ends === 'string' ? { start: p.ends, end: p.ends } : { start: 'open', end: 'open', ...(p.ends ?? {}) };
      const name = p.name ?? 'Corridor';
      let length = 0;
      for (let i = 0; i + 1 < path.length; i++) length += Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
      if (length < p.wall) ctx.fail(C.E_PATH, `path: the lane is ${Math.round(length)} long, shorter than the wall thickness ${p.wall}`, { hint: 'give a longer path' });
      if (p.width < ctx.minCorridor) {
        ctx.warn(C.W_GAP_NARROW, `the lane of corridor "${name}" is ${p.width} wide, narrower than the minimum corridor ${ctx.minCorridor}: built as asked`, { hint: `use a width of ${ctx.minCorridor} or more (default 110)` });
      }
      const floor = readFloor(p.floor, null);
      if (floor) {
        const lane = strokePath(path, p.width, { cap: 'butt', join: smooth ? 'round' : 'miter' });
        ctx.part('floor', () => ctx.emit.polygons(lane, { as: 'colorZone', name: `${name} Floor`, color: floor.color, extra: { role: 'floor' }, rel: 'floor' }), { group: false });
      }
      const regions = corridorRegions({ path, width: p.width, wall: p.wall, startClosed: ends.start === 'closed', endClosed: ends.end === 'closed', join: smooth ? 'round' : 'miter' });
      if (regions.length === 0) ctx.fail(C.E_PATH, 'the corridor walls came out empty', { hint: 'check the path and the width' });
      const made = emitPieces(ctx, regions, { name, color: p.color ?? DEFAULT_WALL_COLOR, kind: p.kind ?? 'Wall', role: 'corridor', extra: p.extra, flags: lookFlagsOf(ctx, p, { kind: p.kind ?? 'Wall' }), rel: 'path' });
      return {
        summary: `corridor: ${made.length} wall piece(s), lane ${p.width} clear, ${Math.round(length)} long, ends ${ends.start}/${ends.end}${floor ? ', floor' : ''}`,
        details: { length: Math.round(length), lane: p.width, wall: p.wall, pieces: made.length, ends },
      };
    },
  },

  {
    name: 'building.add',
    kind: 'create',
    summary: 'Add a grid house: perimeter walls, a doorway of whole cells facing a direction, floor paint, Interior and Entrance points; also huts, ruins and solid blocks.',
    description:
      'A house is a MapModel grid (cells of 25): the perimeter is wall, the doorway is `door.width` (default 75 = 3 cells) in the middle of the FRONT, `face` turns the front towards a compass word, an angle or a point / "@ref". ' +
      'A full house is 175 x 175 (7 x 7 cells): smaller sizes are open huts (the 75 door leaves only corner stubs) and are warned (OPS-127); a size too small for the door is OPS-124. Sizes are snapped to whole cells with the parity that centres the door (info OPS-125). ' +
      'It makes the grid (role building), the floor colour zone "<name> Floor" (floor), the points "<name> Interior" (HouseInterior, interior) and "<name> Entrance" (HouseEntrance, entrance: the centre of the doorway, 30 outside). ' +
      'Refer to them as "@<as>.entrance" / "@<as>.interior" or by name ("@Elder Maren\'s House Entrance"). It does NOT place an NPC home unless you pass `home: { npc, at: "entrance" | "interior" }`. ' +
      '`ruin` breaks openings into the walls (role ruin, no floor unless asked); `enterable: false` is a solid block. Houses carry no obstacle flags.',
    roles: ['building', 'ruin', 'floor', 'interior', 'entrance'],
    orderKinds: ['colorZone'],
    params: {
      name: P.name('The name of the building (required): it derives "<name> Interior", "<name> Entrance", "<name> Floor". Point names are contract names.', { required: true, minLength: 1 }),
      ...P.centre,
      ...BUILDING_SHAPE_PARAMS,
      face: FACE_PARAM,
      rot: { type: 'number', description: 'Raw grid rotation in whole degrees (0 = the door faces north): instead of face.' },
      ruinSeed: { type: 'integer', description: 'Pins the ruin pattern (which sides break where) independently of the op and batch seeds.' },
      confirmRename: P.confirmRename('a point name (Interior, Entrance, Home)'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      P.checkCentre(p, path, errors);
      checkBuildingParams(p, path, errors);
    },
    example: { op: 'building.add', as: 'maren-house', name: "Elder Maren's House", at: [-138, 333], size: 175, face: 'S', floor: { color: '#7a5230' } },
    run(ctx, p) {
      const c = P.readCentre(ctx, p);
      const plan = planBuilding(ctx, { name: p.name, size: p.size, w: p.w, h: p.h, cellSize: p.cellSize, door: p.door?.width, enterable: p.enterable }, 'size');
      const rot = facingRotation(ctx, p, c);
      const b = buildBuilding(ctx, {
        plan,
        at: c,
        rot,
        wallColor: p.wallColor,
        floor: p.ruin ? (p.floor === undefined ? null : readFloor(p.floor, DEFAULT_FLOOR_COLOR)) : readFloor(p.floor, DEFAULT_FLOOR_COLOR),
        points: p.points,
        ruin: p.ruin ?? null,
        ruinSeed: p.ruinSeed,
        enterable: p.enterable,
        home: p.home ?? null,
        extra: p.extra,
      });
      b.plan = plan;
      const named = Object.values(b.points).length;
      return {
        summary: `building "${p.name}": ${plan.w} x ${plan.h}, ${b.enterable ? `door ${plan.doorWidth}, rotation ${rot}${b.breaches.length > 0 ? `, ${b.breaches.length} breach(es)` : ''}, ${named} point(s)` : 'solid block'}${plan.hut ? ' (hut)' : ''}`,
        details: describeBuilding(b),
      };
    },
  },
];
