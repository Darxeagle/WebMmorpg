// The op house.add: one building from above (a house, a barn, a church ...), made in seven steps from a seed. defs/index.js includes houseOps.

import * as P from '../params.js';
import {
  buildHouse, checkHouse, HOUSE_TYPE_NAMES, HOUSE_ORIENTATIONS, HOUSE_WINGS, HOUSE_ENTRANCES, HOUSE_TEXTURES, HOUSE_BUMP_SHAPES, HOUSE_ROOM_SHAPES, HOUSE_SIZES, MAX_RATIO,
} from '../build/house.js';
import { buildHouseRoad, HOUSE_ROAD_WIDTH } from '../build/houseRoad.js';
import { DOOR_ROAD_REACH } from '../../kernel/limits.js';
import { FACE_PARAM, checkFace } from './structures.js';

export const houseOps = [
  {
    name: 'house.add',
    kind: 'create',
    summary: 'One building from above, made in seven steps from a seed: a start rectangle (lying, standing or nearly square, at most 2:1, by the type), a T or L wing, an entrance, bumps on the sides, a texture on the corners or walls, steps or an apron.',
    description:
      'A generator for the buildings of a town: say where, the type and a seed, and pin whatever you want. The steps, in order: ' +
      '(1) the START RECTANGLE: lying (horizontal), standing (vertical) or nearly square, never stretched more than 2:1; the "type" decides (a house or tavern lies or is squarish, a barn, stable, church, temple and cathedral stand, a longhouse is long and low, a tower is square). ' +
      '(2) a WING, T (in the middle of a long side) or L (at its end), perhaps none; where the wing crosses the body is the CENTRE of the building, and "at" is that centre. ' +
      '(3) an ENTRANCE on the perimeter: looking from the centre towards the front (the "face" side) the first wall carries a rect, a round bump, an arch, a stepped portal or a tower, or nothing. ' +
      '(4) BUMPS on the walls, away from the entrance and from each other: a rect, an arch (a half ellipse) or a triangle, over a PART of a wall or over the WHOLE wall (chance 0.25, or pin "bumpFull"); or an extra ROOM, a square or a circle whose centre is on the perimeter (on a wall or on a corner). ' +
      '(5) a TEXTURE: log ends sticking out of the corners and posts on the corners (the MAIN corners of the body and wing only, never on bumps or rooms), a row of columns on the front, or buttresses along the long walls. ' +
      '(6) Everything above is the WALLS: ONE polygon of one colour and height (kind Building, it blocks walking and sight, no door, floor or points: use building.add for an enterable house); the texture pieces are part of that polygon, not separate masses (a texture that would give the polygon over 230 vertices is thinned out). ' +
      '(7) a PORCH: one low rect in front of the entrance, not long (it is not a square), starting under the building; height 6-20 cm with the usual outline, drawn only (you walk over it). ' +
      'The walls are the feature itself, the porch the child feature "<as>~porch". Deterministic: the same seed gives the same building; every "auto" is the seed\'s choice and can be pinned.',
    params: {
      ...P.centre,
      type: { type: 'string', enum: HOUSE_TYPE_NAMES, default: 'house', description: 'What is being built: it decides the proportions, the height, the colour, and how likely a wing, bumps, texture, steps are. house, longhouse (long and low), tavern, workshop, warehouse, barn and stable (stand), church, temple, cathedral (stand, tall, with buttresses or columns), tower (square).' },
      orientation: { type: 'string', enum: HOUSE_ORIENTATIONS, default: 'auto', description: 'The start rectangle: horizontal (wider than deep), vertical (deeper than wide) or square (nearly); auto = the type and the seed choose. Ignored when both w and h are given.' },
      size: { type: 'string', enum: Object.keys(HOUSE_SIZES), default: 'medium', description: 'Scale of the type\'s long side: small 0.75, medium 1, large 1.4.' },
      w: { type: 'number', min: 60, max: 2000, description: `Width of the start rectangle (instead of size). With h too the ratio must be at most ${MAX_RATIO}:1.` },
      h: { type: 'number', min: 60, max: 2000, description: 'Depth of the start rectangle, back to front.' },
      wing: { type: 'string', enum: HOUSE_WINGS, default: 'auto', description: 'none, T (a wing from the middle of a long side), L (a wing at the end of it) or auto.' },
      entrance: { type: 'string', enum: HOUSE_ENTRANCES, default: 'auto', description: 'none, rect (a vestibule), round (a half round bump), arch (a rounded portal), stepped (a two-tier portal), tower (a square tower in front) or auto.' },
      bumps: { type: 'integer', min: 0, max: 12, description: 'How many bumps on the walls (rects, arches, triangles, extra rooms); left out the type and the seed decide.' },
      bumpShape: { type: 'string', enum: HOUSE_BUMP_SHAPES, default: 'auto', description: 'The shape of every bump: rect, arch (a half ellipse), triangle, room (a square or circle centred on the perimeter) or auto (a mix by the type).' },
      bumpFull: { type: 'boolean', description: 'true: every rect / arch / triangle bump covers a WHOLE wall from corner to corner, false: only a part of it; left out the seed decides for each bump (one in four is full). Not for rooms.' },
      roomShape: { type: 'string', enum: HOUSE_ROOM_SHAPES, default: 'auto', description: 'The shape of an extra room: square, circle or auto.' },
      texture: { type: 'string', enum: HOUSE_TEXTURES, default: 'auto', description: 'none, logs (log ends at the main corners), posts (a post on every main corner), columns (a row on the front; a temple has them all round), buttresses (along the long walls) or auto. All of the colour and height of the walls.' },
      porch: { type: 'boolean', description: 'true: a porch (one low rect in front of the entrance, starting under the building); false: none; left out the type and the seed decide.' },
      face: FACE_PARAM,
      rot: { type: 'number', description: 'Raw rotation in whole degrees, clockwise on screen (0 = the front, with the entrance, looks south): instead of face.' },
      heightCm: { type: 'integer', min: 100, max: 2000, description: 'Height of the walls in cm; left out the type and the seed decide (a house 400-550, a cathedral 1200-1600).' },
      color: P.color('Colour of the walls; left out the type decides (wood brown for a house, grey stone for a church). The porch is a darker tone of it.'),
      name: P.name('Name of the walls (default "House"); the porch adds " Porch".'),
      extra: P.extra,
      order: P.order,
    },
    check: (p, path, errors) => {
      P.checkCentre(p, path, errors);
      checkFace(p.face, `${path}.face`, errors);
      checkHouse(p, path, errors);
    },
    example: { op: 'house.add', as: 'church-1', name: 'Old Church', type: 'church', at: [-240, 120], face: 'S', wing: 'T', entrance: 'tower', texture: 'buttresses', porch: true, bumpShape: 'arch' },
    run(ctx, p) {
      return buildHouse(ctx, p, P.readCentre(ctx, p));
    },
  },
  {
    name: 'house.road',
    kind: 'create',
    summary: 'A road from the door of a house.add building to the nearest road or road area, routed around obstacles; it is a CHILD feature of the building.',
    description:
      'Reads the doorstep of the building "from" names (the "as" of a house.add op, "@house-1", or its name: house.add stores the point in front of the entrance on its walls) and lays a road from there to the nearest road centre line or road area above it in the batch ' +
      '(or to "to", a point), routed like road.route (around the obstacles above it, through gates, "margin" clearance, smoothed). It is painted as the 3-tone road stack: the shoulder with the ink rim, the body and the core without (child features "<as>~body", "<as>~core"). ' +
      'The feature this op makes is hung under the building\'s feature automatically (no "parent" needed; a "parent" you give wins), so the road belongs to the building. Put it after the roads and road areas it should join and after the buildings. ' +
      'Fails when there is no road to lead to (and no "to"), when the nearest one is farther than "reach" (300: such a door needs no road), or when the doorstep already touches one. Pair it with the validation check road.entrance_unreached, which lists the doors no road reaches.',
    params: {
      from: { type: 'any', required: true, description: 'The building: the "as" of a house.add op ("@house-1") or its name (a string): the road starts at its doorstep and hangs under it. Or a point ([x, y]): the road starts there and hangs under nothing.' },
      to: P.point('Where to run the road to: [x, y], {x, y} or "@name". Left out: the nearest road centre line or road area (a road area is entered a little).'),
      via: { type: 'array', items: P.point('A stop the road must pass.'), description: 'Stops between the door and the end, in order.' },
      reach: { type: 'number', min: 0, max: 5000, default: DOOR_ROAD_REACH, description: 'How far the nearest road may be (its edge to the doorstep) for the op to lead to it; farther and the op fails: such a door needs no road (road.entrance_unreached agrees). Ignored with "to".' },
      width: { type: 'number', min: 10, max: 400, default: HOUSE_ROAD_WIDTH, description: 'Width of the outer shoulder of the road; the body is 76 % of it, the core 52 %.' },
      margin: { type: 'number', min: 0, max: 400, default: 20, description: 'Clearance between the road centre line and every obstacle edge (road.route).' },
      thin: { type: 'number', min: 0, max: 20, default: 1.5, description: 'Outline simplification tolerance in world units (0 = off), like road.add.' },
      name: P.name('Name of the shoulder (default "<building name> Road"); the parts add " body" / " core".'),
      extra: P.extra,
      order: P.order,
    },
    autoParent: (ctx, p) => (typeof p.from === 'string' ? p.from : undefined),
    example: { op: 'house.road', as: 'mill-road', from: [-1500, 1300], to: [-1100, 1300], width: 56 },       // from "@house-1" instead of a point: the road of that building
    run(ctx, p) {
      return buildHouseRoad(ctx, p);
    },
  },
];
