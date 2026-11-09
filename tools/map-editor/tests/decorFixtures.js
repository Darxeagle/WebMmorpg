// Shared test fixtures for decor (not a test file): a small registry in the PUBLIC file format (shared/maps/decor_registry.json, version 1) that
// covers every flag combination and both footprint shapes, and a few helpers to build maps around it. tools/map-agent/tests/helpers/decorRegistry.js
// re-exports it, so the editor and the toolkit are tested against the very same data. The real registry belongs to the art track and is not used here.

import { parseDecorRegistry } from '../src/model/decorRegistry.js';

/** The registry file as JSON: group -> types, in the order of 10_contract.md section 2. */
export function registryJson() {
  return {
    version: 1,
    groups: [
      {
        id: 'bush',
        label: 'Bushes',
        types: [
          { id: 'bush', label: 'Bush', description: 'Round leafy bush, knee high. A walk-through accent for meadows and edges.', color: '#5a6741', passable: true, shootThrough: true, footprint: { shape: 'ellipse', rx: 16, ry: 8 } },
        ],
      },
      {
        id: 'farm',
        label: 'Farm',
        types: [
          { id: 'haystack', label: 'Haystack', description: 'Tall stack of hay with a defined base. Solid; blocks walking and shots. Field edges and farm yards.', color: '#c8a24a', passable: false, shootThrough: false, footprint: { shape: 'ellipse', rx: 32, ry: 16 } },
          { id: 'hay_bales', label: 'Hay bales', description: 'A pile of rectangular hay bales, waist high. Solid; blocks walking and shots.', color: '#d1ad55', passable: false, shootThrough: false, footprint: { shape: 'rect', w: 58, h: 42 } },
        ],
      },
      {
        id: 'sign',
        label: 'Signs',
        types: [
          { id: 'signpost', label: 'Signpost', description: 'Thin wooden post with an arrow board. Blocks walking, not shots. Crossroads and path forks.', color: '#8a6a45', passable: false, shootThrough: true, footprint: { shape: 'ellipse', rx: 6, ry: 5 } },
          { id: 'signboard', label: 'Signboard', description: 'Wide painted board on two posts. Blocks walking, not shots. Village entrances.', color: '#9b7b52', passable: false, shootThrough: true, footprint: { shape: 'rect', w: 36, h: 12 } },
        ],
      },
      {
        id: 'firewood',
        label: 'Firewood',
        types: [
          { id: 'woodpile', label: 'Woodpile', description: 'Neat stacked firewood, chest high. Solid; blocks walking and shots. Beside houses and sheds.', color: '#7a5a3a', passable: false, shootThrough: false, footprint: { shape: 'rect', w: 90, h: 60 } },
          { id: 'log_pile', label: 'Log pile', description: 'Long heap of felled logs. Solid; blocks walking and shots. Woodcutter camps.', color: '#6e5236', passable: false, shootThrough: false, footprint: { shape: 'rect', w: 120, h: 40 } },
        ],
      },
    ],
  };
}

/** The registry above, parsed. */
export function testRegistry(source = 'decor_registry.json') {
  return parseDecorRegistry(registryJson(), { source });
}

/** A square territory polygon, side `size`, centred on (0, 0). */
export const territorySquare = (size = 1000) => [
  { x: -size / 2, y: -size / 2 },
  { x: size / 2, y: -size / 2 },
  { x: size / 2, y: size / 2 },
  { x: -size / 2, y: size / 2 },
];

/** A plain map model (the shape compileMap reads) with the given arrays. */
export function plainMap(overrides = {}) {
  return { mapId: 'test_map', name: 'Test Map', navMeshPadding: 0, obstacleRects: [], obstaclePolygons: [], grids: [], zones: [], points: [], decor: [], colorZones: [], bakedObstacles: [], ...overrides };
}

/** An axis-aligned obstacle rect. */
export const rectAt = (centerX, centerY, width, height, extra = {}) => ({ id: `r${centerX}_${centerY}`, name: '', centerX, centerY, width, height, rotationDeg: 0, ...extra });

/** A decor instance. */
export const decorAt = (type, x, y, extra = {}) => ({ id: `d${type}${x}_${y}`, type, x, y, ...extra });
