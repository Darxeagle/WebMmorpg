// OWNER: S. The op settlement.add goes into this list; defs/index.js already includes it, library.js is never edited.
// See tools/map-agent/R2_PLUMBING.md ("How to add an op").
//
// settlement.add: a walled hamlet as ONE feature with a tree of parts (ground, streets, plaza, lanes, walls, gates, one part per house).
// The geometry is in build/settlement.js (+ geom/layout.js); this file declares the parameters and checks them statically.

import * as P from '../params.js';
import { gapsParam, checkGaps, DEFAULT_GAP_WIDTH } from '../build/gaps.js';
import { DEFAULTS, buildSettlement } from '../build/settlement.js';
import { TOWERS } from '../build/wall.js';
import { BUILDING_SHAPE_PARAMS, FACE_PARAM, checkBuildingParams } from './structures.js';
import '../build/gapGuard.js';


const SLOT = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120, description: 'Name of the building (default "<settlement> House N"); derives "<name> Interior", "<name> Entrance", "<name> Floor". Point names are contract names.' },
    at: P.point('Pin the building: its centre. Without "at" the layout chooses the spot.'),
    face: FACE_PARAM,
    rot: { type: 'number', description: 'Raw grid rotation (whole degrees) of a pinned building, instead of face.' },
    ...BUILDING_SHAPE_PARAMS,
    ruinSeed: { type: 'integer', description: 'Pins the ruin pattern of this building.' },
  },
};

export const settlementOps = [
  {
    name: 'settlement.add',
    kind: 'create',
    summary: 'Add a walled hamlet in one go: outline wall with gates, ground, plaza, streets and named buildings placed so every door opens onto a clear lane.',
    description:
      'ONE feature (replaced in place on a re-run) made of parts: ground, streets, plaza, lanes, walls, gates, houses~<building> (each building its own part with its floor, grid and Interior / Entrance points). ' +
      'Give the SIZE: radius (a seeded blob outline around "at", about 2 x radius across; roughness and outlineSeed shape it), or rx + ry, or any outline (ShapeSpec). ' +
      'The buildings (3 or more, 175 x 175 houses by default with a 75 door) are placed by a first-fit search: every footprint inside the wall with 78 units of clear ground to it, to the plaza, to the streets (strips from every gate to the plaza) and to each other, every door facing a clear lane to the plaza or a street. ' +
      'If they do not all fit the op REFUSES (OPS-126) and says which radius would; onFail: "skip" builds the ones that fit and warns for the others. Rule of thumb for 175 houses with a plaza of 90 and one gate: 3 houses need radius ~450-500, 4 about 550-600, 6 about 700-750. ' +
      'gates default to one south gate "<name> South Gate" (width 90); gates without a name get "<name> <Direction> Gate". Guards only with guards: 1 or 2. The plaza is ground paint; a plaza ZONE exists only when plaza.zone names it. ' +
      'It does not place NPC homes: give a building home: { npc, at: "entrance" | "interior" }. Roads are not part of it: start a road at "@<name> South Gate". ' +
      'wall: false builds an open village (no gates, no streets).',
    roles: ['wall', 'gate', 'tower', 'ground', 'plaza', 'street', 'building', 'ruin', 'floor', 'interior', 'entrance'],
    orderKinds: ['colorZone'],
    params: {
      name: P.name('Name of the settlement (required): prefix of every derived name ("<name> Wall", "<name> South Gate", "<name> Plaza"). Gate and building point names are contract names.', { required: true, minLength: 1 }),
      ...P.centre,
      radius: { type: 'number', min: 100, max: 6000, description: 'Size: radius of the wall (a seeded blob around "at"; about 2 x radius across).' },
      rx: { type: 'number', min: 100, max: 6000, description: 'With ry: an elliptical blob instead of radius.' },
      ry: { type: 'number', min: 100, max: 6000, description: 'With rx.' },
      outline: P.shapeSpec('Instead of radius: any closed shape (ShapeSpec) for the wall centre line; "at" is then optional (the centre of the plaza and the rays of dir gates; default the centroid).'),
      roughness: { type: 'number', min: 0, max: 0.3, description: `How irregular the blob outline is (default ${DEFAULTS.roughness}).` },
      outlineSeed: { type: 'integer', description: 'Pins the blob outline independently of the op and batch seeds.' },
      smooth: P.smooth('true or { tension, step }: the wall follows a smooth curve through the outline vertices.'),
      wall: { type: 'any', description: `false (an open village) or { "thickness": 4..200 (default ${DEFAULTS.thickness}), "color": "#rrggbb", "towers": { corners, gates, every, size, shape, marker, minTurn } } (see wall.add).` },
      gates: gapsParam(`The gates of the wall, placed like the gaps of wall.add (dir / angle / near / dist / t / edge, width default ${DEFAULT_GAP_WIDTH}, name, guards). Default: one south gate. Gates without a name get "<name> <Direction> Gate" / "<name> Gate N".`),
      plaza: { type: 'any', description: `false or { "r": 30..600 (default ${DEFAULTS.plazaR}), "color", "at": point (default the centre), "zone": "Name" }. The plaza is ground paint; "zone" ALSO makes a zone of kind Plaza with exactly this name (a contract name).` },
      ground: { type: 'any', description: `false or { "color" } (default ${DEFAULTS.groundColor}): ground paint inside the wall.` },
      streets: { type: 'any', description: `false or { "width": 20..300 (default ${DEFAULTS.streetWidth}), "color" }: paint strips from every gate to the plaza.` },
      lanes: { type: 'any', description: `false or { "width": 10..200 (default ${DEFAULTS.laneWidthPaint}), "color" }: paint strips from a door to the street or plaza it faces.` },
      buildings: { type: 'array', maxItems: 40, items: SLOT, description: 'The buildings: { name?, size | w + h, door, floor, ruin, home, at? (pin) ... } as building.add. Placed in this order; the default size is 175 x 175.' },
      layout: {
        type: 'object',
        properties: {
          wallClearance: { type: 'number', min: 76, max: 400, description: `Clear ground between the wall and a building (default ${DEFAULTS.wallClearance}; at least 76 so the navmesh keeps a corridor).` },
          buildingGap: { type: 'number', min: 76, max: 400, description: `Clear ground between two buildings (default ${DEFAULTS.buildingGap}).` },
          plazaMargin: { type: 'number', min: 0, max: 200, description: `Distance between the plaza and the nearest wall of a building (default ${DEFAULTS.plazaMargin}).` },
          laneWidth: { type: 'number', min: 76, max: 300, description: `Clear width of the lane from a door to the street (default ${DEFAULTS.laneWidth}).` },
          streetClear: { type: 'number', min: 76, max: 300, description: `Clear width kept free along every gate street (default ${DEFAULTS.streetClear}).` },
        },
        description: 'Clearances of the layout; none may go under 76 (the minimum corridor 75 with 1 unit of slack).',
      },
      layoutSeed: { type: 'integer', description: 'Pins the layout (which spot each building takes) independently of the op and batch seeds.' },
      onFail: { type: 'string', enum: ['error', 'skip'], default: 'error', description: '"error" (default): refuse when a building does not fit and say which radius would. "skip": build the ones that fit and warn (OPS-134).' },
      confirmRename: P.confirmRename('a gate, building or home point name'),
      order: P.order,
    },
    check: (p, path, errors) => {
      const sizes = [p.radius !== undefined, p.rx !== undefined || p.ry !== undefined, p.outline !== undefined].filter(Boolean).length;
      if (sizes !== 1) errors.push({ path, message: 'give the size exactly one way: "radius", or "rx" + "ry", or "outline" (the designer chooses the size; the op never picks it)' });
      if ((p.rx === undefined) !== (p.ry === undefined)) errors.push({ path, message: '"rx" and "ry" go together' });
      P.checkCentre(p, path, errors, { optional: p.outline !== undefined });
      if (p.outline !== undefined && (p.roughness !== undefined || p.outlineSeed !== undefined)) errors.push({ path, message: '"roughness" and "outlineSeed" shape the blob outline of "radius" / "rx" + "ry", not a given outline' });
      const opt = (value, name, fields) => P.checkOptional(value, `${path}.${name}`, errors, fields, { trueOk: false });
      opt(p.wall, 'wall', { thickness: { min: 4, max: 200 }, color: { color: true }, towers: { schema: TOWERS } });
      opt(p.plaza, 'plaza', { r: { min: 30, max: 600 }, color: { color: true }, at: { point: true }, zone: { string: true } });
      opt(p.ground, 'ground', { color: { color: true } });
      opt(p.streets, 'streets', { width: { min: 20, max: 300 }, color: { color: true } });
      opt(p.lanes, 'lanes', { width: { min: 10, max: 200 }, color: { color: true } });
      if (p.wall === false && p.gates !== undefined) errors.push({ path: `${path}.gates`, message: 'an open village (wall: false) has no gates' });
      if (p.wall === false && p.plaza === false) errors.push({ path, message: 'wall: false and plaza: false leave nothing to arrange the buildings around' });
      checkGaps(p.gates, `${path}.gates`, errors, { namesOptional: true });
      const names = new Set();
      (p.buildings ?? []).forEach((b, i) => {
        const here = `${path}.buildings[${i}]`;
        checkBuildingParams(b, here, errors);
        if ((b.face !== undefined || b.rot !== undefined) && b.at === undefined) errors.push({ path: here, message: '"face" / "rot" only go with "at": the layout turns an unpinned building to its street itself' });
        if (b.name !== undefined) {
          if (names.has(b.name)) errors.push({ path: `${here}.name`, message: `"${b.name}" is used twice: building names are unique` });
          names.add(b.name);
        }
      });
    },
    example: {
      op: 'settlement.add',
      as: 'ashen',
      name: 'Ashen Hamlet',
      at: [-1200, -1200],
      radius: 500,
      gates: [{ dir: 'S', width: 90 }],
      plaza: { r: 90 },
      buildings: [{ name: "Elder Maren's House", size: 175 }, { name: "Torvin's Smithy", size: 175 }, { name: 'Ashen Longhouse', size: 175 }],
    },
    run: buildSettlement,
  },
];
