// One FAILING fixture per check (a single mutation of the clean baseline) and ONE PASSING fixture for all of them: the
// clean baseline itself, which a full strict validation must report as completely silent. The catalogue and the
// implementation must also agree 1:1.

import { describe, it, expect } from 'vitest';
import { CHECKS, STRICT_PROMOTED } from '../../lib/validation/codes.js';
import { ALL_CHECKS } from '../../lib/validation/checks/index.js';
import { codeCatalogue } from '../../lib/kernel/diagnostics.js';
import { Territory } from '../../lib/territory/Territory.js';
import { measure } from '../../lib/query/measure.js';
import { cleanModel, validate, only, rect, square, territoryOf, ctxOf } from './helpers.js';
import { fixtureDecor, decorObject } from '../helpers/decorRegistry.js';

const decorOptions = { decorRegistry: fixtureDecor() }; // the registry is the fixture: never the real file

/** Four walls around a 280x280 interior centred on (cx, cy) with no door. */
function sealedRoom(m, cx, cy) {
  m.addRect(rect(cx, cy - 150, 320, 20));
  m.addRect(rect(cx, cy + 150, 320, 20));
  m.addRect(rect(cx - 150, cy, 20, 300));
  m.addRect(rect(cx + 150, cy, 20, 300));
}

/** A wall x 190..210 with a door whose authored gap is `g`, inside a 400x400 territory (rect:400x400@200,200). */
function doorWall(m, g) {
  const top = 200 - Math.ceil(g / 2);
  m.addPolygon([{ x: 190, y: 0 }, { x: 210, y: 0 }, { x: 210, y: top }, { x: 190, y: top }]);
  m.addPolygon([{ x: 190, y: top + g }, { x: 210, y: top + g }, { x: 210, y: 400 }, { x: 190, y: 400 }]);
}

/**
 * A cliff whose top edge runs from 200 units below the top territory edge (x = -1500) to the territory corner (2000, -2000): the
 * wedge between the cliff and the edge is a dead end that narrows to nothing (thinner than the 75 corridor from x ~ 690 on).
 */
function cliffWedge(m, { start = 200 } = {}) {
  m.addPolygon([{ x: -1500, y: -1500 }, { x: -1500, y: -2000 + start }, { x: 2000, y: -2000 }, { x: 2000, y: -1500 }]);
}

const noPoints = (m) => (m.points = []);

/**
 * id -> { mutate(model, helpers), options?, territory?, expect?(findings) }
 * `mutate` receives the clean baseline (with its Spawn at 0,0, "Elder Maren Home", zone "Camp A", one house).
 */
const CASES = {
  'schema.shape': { mutate: (m) => (m.name = '') },
  'schema.mapid': { mutate: (m) => (m.mapId = 'Bad Id!') },
  'schema.id_missing': { mutate: (m) => (m.obstacleRects[0].id = '') },
  'schema.id_duplicate': { mutate: (m) => (m.zones[0].id = m.obstacleRects[0].id) },
  'schema.number_invalid': { mutate: (m) => (m.obstacleRects[0].width = NaN), expect: (f) => expect(f[0].severity).toBe('error') },
  'schema.grid_walls': { mutate: (m) => { const g = m.addGrid(rect(-1000, -1000, 200, 200), 50); g.walls.pop(); } },
  'schema.color_format': { mutate: (m) => (m.colorZones[0].color = 'green') },
  'schema.coord_not_integer': { mutate: (m) => (m.points[1].x = 200.5) },
  'schema.padding': { mutate: (m) => (m.navMeshPadding = 24) },
  'schema.kind_empty': { mutate: (m) => (m.zones[0].kind = '') },
  'schema.unknown_field': { mutate: () => {}, options: { extras: { futureKey: 1 } } },
  'schema.group_dangling': { mutate: (m) => m.groups.push({ id: 'g-1', name: 'Group', memberIds: ['nope'] }) },
  'schema.limits': { mutate: () => {}, options: { limits: { colorZones: 0, obstacles: 0 } } },
  'schema.decor': { mutate: (m) => m.decor.push({ id: 'd-bad', type: '', x: 100, y: 100, scale: 3 }), options: decorOptions, expect: (f) => expect(f.map((x) => x.data.field).sort()).toEqual(['scale', 'type']) },

  'geom.too_few_points': { mutate: (m) => m.obstaclePolygons.push({ id: 'p-2', name: '', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }) },
  'geom.duplicate_point': { mutate: (m) => m.zones[0].points.splice(1, 0, { ...m.zones[0].points[0] }) },
  'geom.self_intersection': { mutate: (m) => (m.zones[0].points = [{ x: 500, y: -1100 }, { x: 1100, y: -500 }, { x: 1100, y: -1100 }, { x: 500, y: -500 }]), expect: (f) => expect(f[0].severity).toBe('error') },
  'geom.zero_area': { mutate: (m) => m.addZone([{ x: -1500, y: 1500 }, { x: -1400, y: 1500 }, { x: -1300, y: 1500 }], 'Line', 'Camp') },
  'geom.rect_degenerate': { mutate: (m) => m.addRect(rect(100, 100, 0, 50)) },
  'geom.vertex_count': { mutate: () => {}, options: { vertexLimit: 3 } },

  'terr.no_territory': { mutate: () => {}, territory: null },
  'terr.point_outside': { mutate: (m) => m.addPoint({ x: 9000, y: 0 }, 'Lost Home', 'Home'), expect: (f) => expect(f[0].severity).toBe('error') },
  'terr.obstacle_outside': { mutate: (m) => m.addRect(rect(5000, 0, 100, 100)) },
  'terr.zone_outside': { mutate: (m) => m.addZone(square(3000, 0, 100), 'Far Camp', 'Camp'), expect: (f) => expect(f[0].severity).toBe('error') },
  'terr.sanity': { mutate: () => {}, territory: territoryOf('rect:250x250') },
  'terr.decor_outside': { mutate: (m) => m.decor.push(decorObject('bush', 9000, 0)), options: decorOptions },
  'terr.colorzone_outside': { mutate: (m) => m.addColorZone(square(3500, 3500, 100), '#ff0000') },

  'name.spawn_missing': { mutate: (m) => (m.points = m.points.filter((p) => p.name !== 'Spawn')) },
  'name.spawn_multiple': { mutate: (m) => m.addPoint({ x: 300, y: 300 }, 'Spawn', 'Spawn') },
  'name.spawn_variant': { mutate: (m) => (m.points[0].name = 'spawn') },
  'name.empty': { mutate: (m) => m.addPoint({ x: 300, y: 300 }, '', 'Marker') },
  'name.whitespace': { mutate: (m) => m.addZone(square(-1200, -1200, 100), 'Camp B ', 'Camp') },
  'name.duplicate_zone': { mutate: (m) => m.addZone(square(-1200, -1200, 100), 'Camp A', 'Camp') },
  'name.duplicate_point': { mutate: (m) => m.addPoint({ x: 300, y: 300 }, 'Elder Maren Home', 'Home') },
  'name.home_pattern': { mutate: (m) => m.addPoint({ x: 300, y: 300 }, 'Hut', 'Home') },
  'name.zone_point_clash': { mutate: (m) => m.addPoint({ x: 300, y: 300 }, 'Camp A', 'Marker') },

  'compile.throws': { mutate: (m) => m.addRect(rect(1e17, 0, 100, 100)) },
  'compile.empty_walkable': { mutate: noPoints, territory: territoryOf('rect:15x15') },
  'compile.walkable_pinch': {
    mutate: (m) => {
      m.obstacleRects.length = 0;
      m.addRect(rect(50, 75, 100, 150));
      m.addRect(rect(210, 285, 180, 230));
      m.points[0].x = 60;
      m.points[0].y = 300;
    },
    territory: territoryOf('rect:400x400@200,200'),
  },
  'compile.walkable_fraction': { mutate: (m) => m.addRect(rect(0, 0, 3900, 3900)) },

  'reach.spawn_unwalkable': { mutate: (m) => { m.points[0].x = -800; m.points[0].y = 600; }, expect: (f) => expect(f[0].data.cause).toBe('in_obstacle') },
  'reach.spawn_isolated': { mutate: (m) => sealedRoom(m, 0, 0), expect: (f) => expect(f[0].severity).toBe('error') },
  'reach.point_unwalkable': { mutate: (m) => m.addPoint({ x: -800, y: 600 }, 'Smith Home', 'Home') },
  'reach.point_unreachable': { mutate: (m) => { sealedRoom(m, 1200, 1200); m.addPoint({ x: 1200, y: 1200 }, 'Hermit Home', 'Home'); } },
  'reach.zone_no_walkable': { mutate: (m) => m.addZone(square(-800, 600, 40), 'Hole Camp', 'Camp') },
  'reach.zone_unreachable': { mutate: (m) => { sealedRoom(m, 1200, 1200); m.addZone(square(1200, 1200, 80), 'Sealed Camp', 'Camp'); } },
  'reach.narrow_passage': {
    mutate: (m) => { m.obstacleRects.length = 0; doorWall(m, 40); m.points[0].x = 100; m.points[0].y = 200; m.points[1].x = 300; m.points[1].y = 150; m.zones.length = 0; },
    territory: territoryOf('rect:400x400@200,200'),
  },
  'reach.zone_partly_sealed': { mutate: (m) => { sealedRoom(m, 0, 1200); m.addZone(square(0, 1200, 300), 'Straddle Camp', 'Camp'); } },
  'reach.island': { mutate: (m) => sealedRoom(m, -1200, -1200) },
  'reach.thin_pocket': { mutate: (m) => cliffWedge(m), expect: (f) => expect(f[0].data.length).toBeGreaterThan(500) },

  'zone.sample_efficiency': { mutate: (m) => m.addZone([{ x: -1000, y: -1000 }, { x: 1000, y: 1000 }, { x: 985, y: 1015 }, { x: -1015, y: -985 }], 'Diagonal Camp', 'Camp') },
  'zone.centroid': { mutate: (m) => m.addZone([{ x: -1700, y: -1700 }, { x: -1400, y: -1700 }, { x: -1400, y: -1650 }, { x: -1650, y: -1650 }, { x: -1650, y: -1450 }, { x: -1400, y: -1450 }, { x: -1400, y: -1400 }, { x: -1700, y: -1400 }], 'C Camp', 'Camp') },
  'zone.walkable_fraction': { mutate: (m) => m.addZone(square(-800, 600, 190), 'Overlap Camp', 'Camp') },
  'zone.min_area': { mutate: (m) => m.addZone(square(-1200, -1200, 50), 'Small Camp', 'Camp') },
  'zone.thin': { mutate: (m) => m.addZone([{ x: -1500, y: 1000 }, { x: -500, y: 1000 }, { x: -500, y: 1020 }, { x: -1500, y: 1020 }], 'Strip Camp', 'Camp') },
  'zone.overlap': { mutate: (m) => m.addZone(square(900, -800, 300), 'Camp B', 'Camp') },
  'zone.free_room': { mutate: (m) => m.addZone(square(-1200, -1200, 30), 'Tiny Camp', 'Camp') },

  'cz.fully_shadowed': { mutate: (m) => m.colorZones.unshift({ id: 'cz-under', name: '', color: '#ff0000', points: square(0, 0, 100) }) },
  'cz.partly_shadowed': {
    mutate: (m) => {
      m.colorZones.push({ id: 'cz-a', name: '', color: '#aa0000', points: square(1000, 1000, 100) });
      m.colorZones.push({ id: 'cz-b', name: '', color: '#00aa00', points: square(960, 1000, 100) }); // covers 80% of cz-a
    },
  },
  'cz.unpainted_territory': { mutate: (m) => (m.colorZones.length = 0) },
  'cz.sliver': { mutate: (m) => m.addColorZone([{ x: -1500, y: -1000 }, { x: -500, y: -1000 }, { x: -500, y: -996 }, { x: -1500, y: -996 }], '#123456') },
  'cz.edge_range': {
    mutate: (m) => {
      Object.assign(m.addColorZone(square(1200, 1200, 100), '#123456'), { name: 'Tuned', feather: 300, edge: 'strong' }); // both wrong
      Object.assign(m.addRoad([{ x: -1500, y: 1500 }, { x: -900, y: 1500 }], 20, '#c19667'), { edge: -1 }); // a road too
      Object.assign(m.addColorZone(square(-1200, -1200, 100), '#123456'), { feather: 255, edge: 1.2, height: -2000, order: 1000 }); // in range: silent
      Object.assign(m.addColorZone(square(-1200, 1200, 100), '#123456'), { name: 'Relief', height: 2500, order: 1.5 }); // the relief: both wrong
    },
    expect: (f) => {
      expect(f).toHaveLength(3);
      expect(f.every((x) => x.severity === 'warn')).toBe(true);
      expect(f.map((x) => x.subject.kind).sort()).toEqual(['colorZone', 'colorZone', 'road']);
      const relief = f.find((x) => x.message.includes('Relief'));
      expect(relief.message).toContain('height 2500 (expected a number from -2000 to 2000 cm)');
      expect(relief.message).toContain('order 1.5 (expected an integer from -1000 to 1000)');
      const zone = f.find((x) => x.subject.kind === 'colorZone' && x.message.includes('Tuned'));
      expect(zone.message).toContain('feather 300 (expected a number from 0 to 255 px)');
      expect(zone.message).toContain('edge "strong" (expected a number from 0 to 1.2)');
      expect(f.find((x) => x.subject.kind === 'road').message).toContain('edge -1');
    },
  },

  'decor.type_unknown': { mutate: (m) => m.decor.push(decorObject('haystak', 100, 100)), options: decorOptions, expect: (f) => expect(f[0].message).toMatch(/did you mean "haystack"/) },
  'decor.in_obstacle': { mutate: (m) => m.decor.push(decorObject('bush', -800, 600)), options: decorOptions }, // the house rect at (-800, 600)
  'decor.on_water': {
    mutate: (m) => {
      m.colorZones.push({ id: 'cz-water', name: '', color: '#2a5a8a', role: 'water', points: square(1200, 1200, 150) });
      m.decor.push(decorObject('bush', 1200, 1200));
    },
    options: decorOptions,
  },
  'decor.near_contract': { mutate: (m) => m.decor.push(decorObject('haystack', 20, 0)), options: decorOptions, expect: (f) => expect(f[0].data.point).toBe('Spawn') }, // a solid prop on Spawn
  'decor.tint_extreme': { mutate: (m) => m.decor.push(decorObject('bush', 300, 300, { color: '#ffffff' })), options: decorOptions }, // the base colour of the bush is #5a6741: 255 / 90 is far above 2
  'obst.baked_stale': { mutate: (m) => m.addRect(rect(1400, 1400, 100, 100)) },
  'obst.sealed_gap': { mutate: (m) => { m.addRect(rect(-1400, 1000, 400, 100)); m.addRect(rect(-1400, 1115, 400, 100)); } }, // 15 apart
  'obst.grid_noop': { mutate: (m) => m.addGrid(rect(-1000, -1000, 200, 200), 50) },
  'schema.obstacle_flag': { mutate: (m) => (m.addRect(rect(1400, -1400, 100, 100)).invisible = 'yes') },
  'obst.flags_effective': { mutate: (m) => (m.addRect(rect(1400, -1400, 100, 100)).shootThrough = true) },
  'forest.kind': { mutate: (m) => (m.addPolygon(square(1400, 1400, 100)).kind = 'forest') },
  'forest.flags': { mutate: (m) => Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Forest', passable: true }) },
  'forest.thin': { mutate: (m) => Object.assign(m.addPolygon([{ x: 1000, y: 1400 }, { x: 1400, y: 1400 }, { x: 1400, y: 1420 }, { x: 1000, y: 1420 }]), { kind: 'Forest' }) },
  'bushes.kind': { mutate: (m) => (m.addPolygon(square(1400, 1400, 100)).kind = 'bushes') },
  'bushes.flags': { mutate: (m) => Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Bushes' }) },

  // the parchment look: each fixture states the look and makes one mistake (details and the quiet cases: look.test.js)
  'look.height_range': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Building', heightCm: 0 }); } },
  'look.depth_range': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Hole', passable: true, shootThrough: true, depthCm: 5000 }); } },
  'look.hole_flags': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Hole', depthCm: 0 }); }, expect: (f) => expect(f[0].severity).toBe('error') },
  'look.kind_near': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Holes', passable: true, shootThrough: true }); } },
  'look.color_format': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Building', heightCm: 500, color: 'red' }); } },
  'look.color_missing': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Hole', passable: true, shootThrough: true, depthCm: 0, role: 'yard' }); } },
  'look.hole_over_blocker': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(-800, 600, 60)), { kind: 'Hole', passable: true, shootThrough: true, depthCm: 0, role: 'door' }); } }, // over the house rect at (-800, 600)
  'look.door_no_mass': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 50)), { kind: 'Hole', passable: true, shootThrough: true, depthCm: 0, role: 'door', color: '#c9b98f' }); } },
  'look.door_wall': {
    mutate: (m) => {
      m.look = 'parchment';
      Object.assign(m.addPolygon([{ x: 1000, y: 1380 }, { x: 1400, y: 1380 }, { x: 1400, y: 1420 }, { x: 1000, y: 1420 }]), { kind: 'Wall', heightCm: 350 });
      Object.assign(m.addPolygon([{ x: 1190, y: 1390 }, { x: 1230, y: 1390 }, { x: 1230, y: 1410 }, { x: 1190, y: 1410 }]), { kind: 'Hole', passable: true, shootThrough: true, depthCm: 0, role: 'door', color: '#c9b98f' }); // 20 across a 40 thick wall
    },
  },
  'look.mass_mismatch': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Building', passable: true, shootThrough: true }); } }, // a roof nothing blocks
  'look.vertex_budget': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(Array.from({ length: 260 }, (_, i) => ({ x: 1400 + Math.round(200 * Math.cos((i / 260) * 2 * Math.PI)), y: 1400 + Math.round(200 * Math.sin((i / 260) * 2 * Math.PI)) }))), { kind: 'Building', heightCm: 500 }); } },
  'look.decor_on_mass': { mutate: (m) => { m.look = 'parchment'; Object.assign(m.addPolygon(square(1400, 1400, 200)), { kind: 'Building', passable: true, shootThrough: true }); m.decor.push(decorObject('bush', 1400, 1400)); }, options: decorOptions },

  'road.crosses_obstacle': { mutate: (m) => m.addRoad([{ x: -1100, y: 600 }, { x: -500, y: 600 }], 40, '#b59b6a'), expect: (f) => expect(f[0].data.places).toBe(1) }, // runs straight through the house rect at (-800, 600)
  // a 200 wide road along the house rect at (-800, 600): its body lies over the house although the centre line stays beside it
  'road.edge_in_obstacle': { mutate: (m) => m.addRoad([{ x: -1100, y: 560 }, { x: -500, y: 560 }], 200, '#b59b6a'), expect: (f) => expect(f[0].data.area).toBeGreaterThan(600) },
  // a lone road in the open, 1000 units from the territory edge: both its ends lead nowhere
  'road.dead_end': { mutate: (m) => m.addRoad([{ x: -1000, y: -1000 }, { x: -600, y: -1000 }], 40, '#b59b6a'), expect: (f) => expect(f[0].data.ends).toHaveLength(2) },
  // a house.add building whose doorstep (1400, 1470) is about 230 units from the end of a road: near enough to expect a road to the door, too far to reach it
  'road.entrance_unreached': { mutate: (m) => { Object.assign(m.addPolygon(square(1400, 1400, 100)), { kind: 'Building', role: 'house', entranceX: 1400, entranceY: 1470 }); m.addRoad([{ x: 900, y: 1700 }, { x: 1300, y: 1700 }], 40, '#b59b6a'); }, expect: (f) => expect(f[0].data.distance).toBeGreaterThan(200) },
};

/** Catalogued checks that need an input the table cannot give (tested in their own files). */
const OWN_TESTS = new Set(['compile.geojson_shape', ...Object.keys(CHECKS).filter((id) => id.startsWith('lint.') || id.startsWith('contract.'))]);

describe('catalogue and implementation agree', () => {
  it('every check has a code row and every code row an implementation, with unique codes', () => {
    expect(ALL_CHECKS.map((c) => c.id).sort()).toEqual(Object.keys(CHECKS).sort());
    const codes = Object.values(CHECKS).map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of ALL_CHECKS) {
      expect(c.code).toMatch(/^VAL-\d{3}$/);
      expect(['objective', 'heuristic']).toContain(c.kind);
      expect(['P0', 'P1', 'P2']).toContain(c.tier);
      expect(['error', 'warn', 'info']).toContain(c.level);
      expect(c.id).toMatch(/^[a-z]+\.[a-z_]+$/);
    }
  });

  it('every code is registered in the shared diagnostics catalogue with its default level', () => {
    const cat = new Map(codeCatalogue().map((c) => [c.code, c]));
    for (const [id, meta] of Object.entries(CHECKS)) {
      expect(cat.get(meta.code), id).toBeDefined();
      expect(cat.get(meta.code).level, id).toBe(meta.level);
    }
    expect(cat.get('VAL-099').level).toBe('error');
  });

  it('the P0 set has the 35 recommended checks and the strict-promoted ones are real checks', () => {
    expect(Object.values(CHECKS).filter((c) => c.tier === 'P0')).toHaveLength(35);
    for (const id of STRICT_PROMOTED) expect(CHECKS[id], id).toBeDefined();
  });

  it('the table below covers every check that does not need special inputs', () => {
    const covered = new Set(Object.keys(CASES));
    for (const id of Object.keys(CHECKS)) expect(covered.has(id) || OWN_TESTS.has(id), id).toBe(true);
  });
});

describe('the clean baseline is silent', () => {
  it('a full strict validation reports nothing, and every non-opt-in check ran', () => {
    const res = validate(cleanModel(), { strict: true });
    expect(res.findings).toEqual([]);
    expect(res.report.ok).toBe(true);
    for (const [id, meta] of Object.entries(CHECKS)) {
      if (meta.lint || meta.config) continue;
      expect(res.report.checksRun, id).toContain(id);
    }
  });
});

describe('one failing fixture per check', () => {
  for (const [id, c] of Object.entries(CASES)) {
    it(`${id} fires on its failing fixture`, () => {
      const model = cleanModel((m) => c.mutate(m));
      const territory = c.territory === undefined ? territoryOf() : c.territory;
      const options = { strict: false, ...(c.options ?? {}) };
      let res;
      if (territory === null) {
        res = validate(model, { ...options, territoryError: 'territory.json is missing' }, null);
      } else res = validate(model, options, territory);
      const found = only(res, id);
      expect(found.length, `${id}: ${res.report.findings.map((f) => f.id).join(', ')}`).toBeGreaterThan(0);
      for (const f of found) {
        expect(f.code).toBe(CHECKS[id].code);
        expect(f.message).toMatch(/^[\x20-\x7e]+$/);
        expect(f.fingerprint.startsWith(`${id}|`)).toBe(true);
      }
      c.expect?.(found);
      expect(res.findings.some((f) => f.id === 'validation.check_crashed')).toBe(false);
    });
  }
});

describe('specific severities', () => {
  it('geom.self_intersection: a zone is an error, a ground colour zone / road only warns that it is not drawn, an obstacle polygon warns', () => {
    const bow = (cx, cy) => [{ x: cx - 100, y: cy - 100 }, { x: cx + 100, y: cy + 100 }, { x: cx + 100, y: cy - 100 }, { x: cx - 100, y: cy + 100 }];
    const model = cleanModel((m) => {
      m.addColorZone(bow(-1500, 1500), '#445566');
      m.addPolygon(bow(1500, 1500));
    });
    const res = validate(model);
    const f = only(res, 'geom.self_intersection');
    expect(f.map((x) => [x.subject.kind, x.severity])).toEqual(expect.arrayContaining([['colorZone', 'warn'], ['polygon', 'warn']]));
    const colour = f.find((x) => x.subject.kind === 'colorZone');
    expect(colour.message).toContain('will not appear in game');
    expect(colour.data.notDrawn).toBe(true);
    expect(colour.location.x).toBeCloseTo(-1500, 0);
  });

  it('geom.self_intersection ignores a duplicated vertex and a vertex that merely touches another edge', () => {
    const model = cleanModel((m) => {
      m.zones[0].points.splice(1, 0, { ...m.zones[0].points[0] }); // duplicate, not a crossing
      m.addZone([{ x: -1500, y: 1000 }, { x: -1000, y: 1000 }, { x: -1000, y: 1400 }, { x: -1250, y: 1000 }, { x: -1500, y: 1400 }], 'Notch', 'Camp'); // touches its own edge at (-1250,1000)
    });
    expect(only(validate(model), 'geom.self_intersection')).toEqual([]);
  });

  it('a ground polygon that merely touches itself is not drawn (like PRV-102) and not simple in `query measure`; a zone or obstacle polygon that does is fine', () => {
    const pinched = [{ x: -1500, y: 1000 }, { x: -1000, y: 1000 }, { x: -1000, y: 1400 }, { x: -1250, y: 1000 }, { x: -1500, y: 1400 }]; // touches its own edge at (-1250,1000)
    const model = cleanModel((m) => {
      m.addColorZone(pinched, '#445566');
      m.addZone(pinched, 'Notch', 'Camp');
      m.addPolygon(pinched);
    });
    const found = only(validate(model), 'geom.self_intersection');
    expect(found.map((f) => f.subject.kind)).toEqual(['colorZone']);
    expect(found[0].location).toMatchObject({ x: -1250, y: 1000 });
    expect(found[0].data.notDrawn).toBe(true);
    const ctx = ctxOf(model, territoryOf());
    const simple = (shape) => measure(ctx, { id: shape.id }).objects[0].simple;
    expect(simple(ctx.model.colorZones.at(-1))).toBe(false);
    expect(simple(ctx.model.zones.at(-1))).toBe(true);
    expect(simple(ctx.model.obstaclePolygons.at(-1))).toBe(true);
  });

  it('terr.zone_outside: 10% outside is a warning, 100% outside an error; terr.point_outside info for a decorative kind', () => {
    const model = cleanModel((m) => {
      m.addZone([{ x: 1800, y: 0 }, { x: 2200, y: 0 }, { x: 2200, y: 400 }, { x: 1800, y: 400 }], 'Edge Camp', 'Camp'); // half outside
      m.addZone(square(3000, 0, 100), 'Gone Camp', 'Camp');
      m.addPoint({ x: 9000, y: 0 }, 'Tower', 'Tower');
    });
    const res = validate(model);
    const sev = Object.fromEntries(only(res, 'terr.zone_outside').map((f) => [f.subject.name, f.severity]));
    expect(sev).toEqual({ 'Edge Camp': 'warn', 'Gone Camp': 'error' });
    expect(only(res, 'terr.point_outside')[0].severity).toBe('info');
  });

  it('terr.obstacle_outside: mostly outside is a warning, edge dressing that only straddles the border is info', () => {
    const model = cleanModel((m) => {
      m.addRect(rect(1900, 0, 400, 400)).name = 'Straddler'; // x 1700..2100: 25% outside the +-2000 territory
      m.addRect(rect(5000, 0, 100, 100)).name = 'Gone';
    });
    const sev = Object.fromEntries(only(validate(model), 'terr.obstacle_outside').map((f) => [f.subject.name, f.severity]));
    expect(sev).toEqual({ Straddler: 'info', Gone: 'warn' });
  });

  it('non-ASCII names are kept in the data but every message and diagnostic stays ASCII', () => {
    const name = 'Camp \u0416\u0443\u043a'; // Cyrillic, written as escapes so this file stays ASCII
    const model = cleanModel((m) => {
      m.addZone(square(-1200, -1200, 100), name, 'Camp');
      m.addZone(square(-1200, -1200, 100), name, 'Camp'); // duplicate
    });
    const res = validate(model);
    const f = only(res, 'name.duplicate_zone')[0];
    expect(f.subject.name).toBe(name);
    expect(f.message).toMatch(/^[ -~]+$/);
    expect(f.message).toContain('\\u0416'); // escaped as text: backslash, u, 0416
    for (const d of res.diagnostics) expect(d.message).toMatch(/^[ -~]+$/);
  });

  it('zone.walkable_fraction is an error below 5% walkable ground and the hard floor belongs to reach.zone_no_walkable', () => {
    const model = cleanModel((m) => {
      m.addRect(rect(-30, 0, 1000, 1000)); // x -530..470 (+10 padding), leaves a 20 wide strip of the zone walkable
      m.addZone(square(0, 0, 500), 'Strip Camp', 'Camp');
    });
    const res = validate(model);
    const f = only(res, 'zone.walkable_fraction').find((x) => x.subject.name === 'Strip Camp');
    expect(f.severity).toBe('error');
    expect(f.data.walkableFraction).toBeLessThan(0.05);
    const covered = cleanModel((m) => m.addZone(square(-800, 600, 40), 'Hole Camp', 'Camp'));
    const r2 = validate(covered);
    expect(only(r2, 'reach.zone_no_walkable')).toHaveLength(1);
    expect(only(r2, 'zone.walkable_fraction', 'zone.min_area')).toHaveLength(0);
  });

  it('terr.zone_outside / reach zone checks are skipped, not wrong, without a territory', () => {
    const res = validate(cleanModel(), {}, null);
    expect(res.report.checksSkipped.filter((s) => s.reason === 'no territory').map((s) => s.id)).toEqual(expect.arrayContaining(['terr.zone_outside', 'reach.spawn_isolated', 'compile.throws']));
    expect(only(res, 'terr.no_territory')).toHaveLength(1);
    expect(res.report.ok).toBe(false);
  });

  it('cz.unpainted_territory is info up to 10% and a warning above', () => {
    const half = cleanModel((m) => {
      m.colorZones.length = 0;
      m.addColorZone([{ x: -2000, y: -2000 }, { x: 2000, y: -2000 }, { x: 2000, y: 1900 }, { x: -2000, y: 1900 }], '#3a4a30'); // 2.5% unpainted
    });
    expect(only(validate(half), 'cz.unpainted_territory')[0].severity).toBe('info');
    const none = cleanModel((m) => (m.colorZones.length = 0));
    expect(only(validate(none), 'cz.unpainted_territory')[0].severity).toBe('warn');
  });

  it('schema.color_format accepts every spelling the ops accept (#rgb, #rrggbb, #rrggbbaa) and flags the rest', () => {
    for (const ok of ['#abc', '#A1B2C3', '#a1b2c380']) expect(only(validate(cleanModel((m) => (m.colorZones[0].color = ok))), 'schema.color_format'), ok).toEqual([]);
    for (const bad of ['green', '#12345', 'rgb(1,2,3)']) expect(only(validate(cleanModel((m) => (m.colorZones[0].color = bad))), 'schema.color_format'), bad).toHaveLength(1);
  });

  it('obst.baked_stale stays quiet while the baked obstacles match and when there are none', () => {
    expect(only(validate(cleanModel()), 'obst.baked_stale')).toEqual([]);
    expect(only(validate(cleanModel((m) => (m.bakedObstacles = []))), 'obst.baked_stale')).toEqual([]);
    const stale = only(validate(cleanModel((m) => m.addRect(rect(1400, 1400, 100, 100)))), 'obst.baked_stale')[0];
    expect(stale.suggest.text).toContain('compile');
    expect(stale.data.differingArea).toBeGreaterThan(9000);
  });

  it('obst.baked_stale shares the preview predicate: a recolour that was not baked, or obstacles removed after the bake, count too', () => {
    const recoloured = only(validate(cleanModel((m) => (m.obstacleRects[0].color = '#2060ff'))), 'obst.baked_stale')[0];
    expect(recoloured.message).toContain('other colours');
    expect(recoloured.data.differingArea).toBe(0);
    const removed = only(validate(cleanModel((m) => (m.obstacleRects.length = 0))), 'obst.baked_stale')[0];
    expect(removed.message).toContain('are gone');
    expect(removed.location).not.toBeNull();
  });

  it('compile.geojson_shape validates the compiled server file (fake context with a malformed bake)', () => {
    const check = ALL_CHECKS.find((c) => c.id === 'compile.geojson_shape');
    const good = ctxOf(cleanModel(), territoryOf());
    expect(check.run(good, {})).toEqual([]);
    const bad = Object.create(good);
    const server = JSON.parse(JSON.stringify(good.built.value.server));
    server.features = server.features.filter((f) => f.properties.layer !== 'meta');
    server.features[0].geometry.coordinates[0][0][0] = [NaN, 1];
    server.features.pop(); // one point feature short
    Object.defineProperty(bad, 'built', { value: { ok: true, value: { server } } });
    const found = check.run(bad, {});
    expect(found.length).toBeGreaterThanOrEqual(3);
    expect(found.every((f) => f.id === 'compile.geojson_shape' && f.severity === 'error')).toBe(true);
  });
});

describe('terr.sanity', () => {
  it('flags a territory made of separate pieces and a heavy outline, not a healthy one', () => {
    const two = Territory.fromPolygons([square(-1000, 0, 400), square(1000, 0, 400)]);
    const f = only(validate(cleanModel((m) => (m.points[1].x = 200)), {}, two), 'terr.sanity');
    expect(f.some((x) => x.data.pieces === 2)).toBe(true);
    const blob = Territory.fromSpec('blob:4000x4000:seed=7');
    expect(only(validate(cleanModel(), {}, blob), 'terr.sanity')).toEqual([]);
  });
});
