// The Gameplay tab's tree adapter (see GameplayTreeAdapter.js) is the part of Round 2 most likely to
// have edge-case bugs, per the round's own brief — cell-nesting, the Unassigned bucket, and City-node
// presence all interact. Uses the REAL MapModel (plain data, no DOM) rather than a hand-rolled fake, so
// kindOf/findById/groups/moveToIndex behave exactly as production code sees them; only
// LocationsController and ToolController are faked (same "inject the collaborator, keep the class under
// test real" convention LocationsController.test.js/ToolController.test.js already use).
import { describe, it, expect, vi } from 'vitest';
import { MapModel } from '../src/model/MapModel.js';
import { GameplayTreeAdapter } from '../src/view/GameplayTreeAdapter.js';
import { cityPendingId } from '../src/view/cityPendingId.js';
import { gladePendingId } from '../src/view/gladePendingId.js';
import { farmlandPendingId } from '../src/view/farmlandPendingId.js';

function fakeLocationsController({ assigned = [], zones = {} } = {}) {
  return {
    assignedCellIndexes: () => assigned,
    worldLayout: { zoneForCell: (i) => zones[i] ?? null },
  };
}

function fakeTools() {
  return {
    selectedId: null,
    selectShape(id) {
      this.selectedId = id;
    },
    deleteGroup: vi.fn(),
  };
}

describe('GameplayTreeAdapter — cell nesting + Unassigned bucket', () => {
  it('with no active location (nothing assigned) and nothing placed, the tree is empty — Unassigned is hidden when it has no members', () => {
    const map = new MapModel();
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [] }));
    const nodes = adapter.buildNodes();
    expect(nodes).toEqual([]);
  });

  it('every assigned cell gets its own root node, even with nothing in it — the empty Unassigned bucket stays hidden', () => {
    const map = new MapModel();
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [3, 7] }));
    const nodes = adapter.buildNodes();
    expect(nodes.map((n) => n.id)).toEqual(['cell:3', 'cell:7']);
    expect(nodes[0].children).toEqual([]);
  });

  it('a shape with no cellIndex lands in Unassigned — this is where a map\'s pre-existing content lives', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    map.addPoint({ x: 5, y: 5 }, 'Home', 'Home');
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [] }));
    const [unassigned] = adapter.buildNodes();
    expect(unassigned.label).toBe('Unassigned (2)');
    expect(unassigned.children.map((c) => c.id)).toContain(rect.id);
  });

  it('a shape whose cellIndex matches an assigned cell nests under that cell, not Unassigned', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    rect.cellIndex = 3;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [3] }));
    const nodes = adapter.buildNodes();
    expect(nodes[0].children.map((c) => c.id)).toEqual([rect.id]);
    // Unassigned has nothing in it, so it's hidden entirely — not a second node with 0 children.
    expect(nodes.map((n) => n.id)).toEqual(['cell:3']);
  });

  // Edge case #1 explicitly called out by the round's brief: a shape's cellIndex points at a cell no
  // longer assigned to the active location. Must fall into Unassigned, not vanish from the tree.
  it('a shape whose cellIndex points at a cell no longer assigned to the active location falls into Unassigned', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    rect.cellIndex = 99; // not among the currently-assigned cells below
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [3] }));
    const nodes = adapter.buildNodes();
    const unassigned = nodes.find((n) => n.id === 'unassigned');
    expect(unassigned.children.map((c) => c.id)).toEqual([rect.id]);
    const cellNode = nodes.find((n) => n.id === 'cell:3');
    expect(cellNode.children).toHaveLength(0);
  });

  it('cell label includes the zone type when the cell has one', () => {
    const map = new MapModel();
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [4], zones: { 4: { type: 'farmland' } } }));
    const [cellNode] = adapter.buildNodes();
    expect(cellNode.label).toBe('Ячейка #4 (farmland)');
  });
});

describe('GameplayTreeAdapter — City node presence', () => {
  it('a city-typed assigned cell with no group yet shows a "Generate City" row selecting a synthetic pending id', () => {
    const map = new MapModel();
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }));
    const [cellNode] = adapter.buildNodes();
    const cityChild = cellNode.children.find((c) => c.id === cityPendingId(2));
    expect(cityChild).toBeTruthy();
    expect(cityChild.selected).toBe(false);

    cityChild.onClick();
    expect(tools.selectedId).toBe(cityPendingId(2));
  });

  it('a non-city-typed assigned cell gets no City child — it gets its OWN type\'s generator child instead (this pass: farmland is a generator type too)', () => {
    const map = new MapModel();
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'farmland' } } }));
    const [cellNode] = adapter.buildNodes();
    expect(cellNode.children).toHaveLength(1);
    expect(cellNode.children[0].id).toBe(farmlandPendingId(2)); // farmland's own pending row, never routed through _cityChildren
  });

  it('a city-typed cell with an existing group shows it expandable with its own member rows, and excludes those members from the cell\'s generic children', () => {
    const map = new MapModel();
    const wall = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, name: 'Wall' });
    const group = map.addGroup('Дион', [wall.id]);
    group.cityCellIndex = 2;
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }));
    const [cellNode] = adapter.buildNodes();

    expect(cellNode.children.map((c) => c.id)).toEqual([group.id]);
    const cityNode = cellNode.children[0];
    expect(cityNode.label).toBe('Дион (1)');
    expect(cityNode.children.map((c) => c.id)).toEqual([wall.id]);

    cityNode.onClick();
    expect(tools.selectedId).toBe(group.id);
  });

  it('the City node\'s delete action confirms, then calls tools.deleteGroup', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = 2;
    const tools = fakeTools();
    let confirmed = false;
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }), {
      confirmFn: () => {
        confirmed = true;
        return true;
      },
    });
    const [cellNode] = adapter.buildNodes();
    cellNode.children[0].actions[0].onClick();
    expect(confirmed).toBe(true);
    expect(tools.deleteGroup).toHaveBeenCalledWith(group.id);
  });

  it('declining the City delete confirmation never calls tools.deleteGroup', () => {
    const map = new MapModel();
    const group = map.addGroup('Дион', []);
    group.cityCellIndex = 2;
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }), {
      confirmFn: () => false,
    });
    const [cellNode] = adapter.buildNodes();
    cellNode.children[0].actions[0].onClick();
    expect(tools.deleteGroup).not.toHaveBeenCalled();
  });

  // Edge case #2 explicitly called out by the round's brief: a group whose cityCellIndex doesn't
  // resolve to a currently-eligible city cell (reassigned/re-typed/stale). Its members must not vanish
  // — they fall back into ordinary bucketing (here, Unassigned, since they carry no cellIndex).
  it('an orphaned group (cityCellIndex no longer eligible) never hides its members — they fall back to Unassigned', () => {
    const map = new MapModel();
    const wall = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const group = map.addGroup('Заброшенный', [wall.id]);
    group.cityCellIndex = 5; // cell 5 is not among the assigned cells below

    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2], zones: { 2: { type: 'plain' } } }));
    const nodes = adapter.buildNodes();
    const unassigned = nodes.find((n) => n.id === 'unassigned');
    expect(unassigned.children.map((c) => c.id)).toEqual([wall.id]);
  });

  it('a group whose cell IS assigned but is no longer zoned \'city\' is also orphaned — same fallback', () => {
    const map = new MapModel();
    const wall = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const group = map.addGroup('Бывший город', [wall.id]);
    group.cityCellIndex = 2;

    // cell 2 is assigned, but re-typed away from 'city' since the group was generated
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2], zones: { 2: { type: 'farmland' } } }));
    const nodes = adapter.buildNodes();
    const cellNode = nodes.find((n) => n.id === 'cell:2');
    // No City child (not city-typed) and no generic child either — but cell 2 IS farmland-typed (this
    // pass: farmland is a generator type too), so it gets its OWN pending row instead of an empty node.
    expect(cellNode.children).toHaveLength(1);
    expect(cellNode.children[0].id).toBe(farmlandPendingId(2));
    const unassigned = nodes.find((n) => n.id === 'unassigned');
    expect(unassigned.children.map((c) => c.id)).toEqual([wall.id]);
  });
});

// A house spot (a grid stamped with `houseIndex`, see cityGenerator.js's own header) gets a THIRD tree
// nesting level inside City, on top of the existing Plaza one: its own expandable node, nesting its 2
// POI points (HouseInterior/HouseEntrance, matched by the SAME houseIndex, not name-string matching).
describe('GameplayTreeAdapter — City house-spot 3-level nesting', () => {
  function addHouseSpot(map, cellIndex, houseIndex) {
    const grid = map.addGrid({ centerX: houseIndex * 100, centerY: 0, width: 50, height: 50 }, 25);
    grid.name = `House ${cellIndex}-${houseIndex}`;
    grid.houseIndex = houseIndex;
    const interior = map.addPoint({ x: houseIndex * 100, y: 0 }, `House ${cellIndex}-${houseIndex} Interior`, 'HouseInterior');
    interior.houseIndex = houseIndex;
    const entrance = map.addPoint({ x: houseIndex * 100 + 10, y: 0 }, `House ${cellIndex}-${houseIndex} Entrance`, 'HouseEntrance');
    entrance.houseIndex = houseIndex;
    return { grid, interior, entrance };
  }

  it('a house spot with houseIndex 1 gets its own expandable node nesting its 2 POI points', () => {
    const map = new MapModel();
    const spot = addHouseSpot(map, 2, 1);
    const group = map.addGroup('Дион', [spot.grid.id, spot.interior.id, spot.entrance.id]);
    group.cityCellIndex = 2;
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }));
    const [cellNode] = adapter.buildNodes();
    const cityNode = cellNode.children[0];

    const spotNode = cityNode.children.find((c) => c.id === spot.grid.id);
    expect(spotNode).toBeTruthy();
    expect(spotNode.expandable).toBe(true);
    expect(spotNode.children.map((c) => c.id).sort()).toEqual([spot.entrance.id, spot.interior.id].sort());

    // The 2 POI points must NOT also appear as flat siblings alongside the spot.
    expect(cityNode.children.map((c) => c.id)).not.toContain(spot.interior.id);
    expect(cityNode.children.map((c) => c.id)).not.toContain(spot.entrance.id);

    spotNode.onClick();
    expect(tools.selectedId).toBe(spot.grid.id);
  });

  // Regression test explicitly called out by the brief: houseIndex 0 is falsy — a `shape.houseIndex`
  // truthy-check (instead of `!== undefined`) would wrongly treat it as "no houseIndex" and let it fall
  // through as a flat sibling instead of nesting into its own 3rd-level node.
  it('a house spot with houseIndex 0 still nests as its own 3-level node, not a flat sibling (falsy-vs-undefined regression)', () => {
    const map = new MapModel();
    const spot = addHouseSpot(map, 2, 0);
    const group = map.addGroup('Дион', [spot.grid.id, spot.interior.id, spot.entrance.id]);
    group.cityCellIndex = 2;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }));
    const [cellNode] = adapter.buildNodes();
    const cityNode = cellNode.children[0];

    const spotNode = cityNode.children.find((c) => c.id === spot.grid.id);
    expect(spotNode).toBeTruthy();
    expect(spotNode.expandable).toBe(true);
    expect(spotNode.children.map((c) => c.id).sort()).toEqual([spot.entrance.id, spot.interior.id].sort());
  });

  it('multiple house spots in the same city each get their own node, nesting only THEIR OWN 2 POI points (matched by houseIndex, not just any point in the group)', () => {
    const map = new MapModel();
    const spot0 = addHouseSpot(map, 2, 0);
    const spot1 = addHouseSpot(map, 2, 1);
    const group = map.addGroup('Дион', [spot0.grid.id, spot0.interior.id, spot0.entrance.id, spot1.grid.id, spot1.interior.id, spot1.entrance.id]);
    group.cityCellIndex = 2;

    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }));
    const [cellNode] = adapter.buildNodes();
    const cityNode = cellNode.children[0];

    const spot0Node = cityNode.children.find((c) => c.id === spot0.grid.id);
    const spot1Node = cityNode.children.find((c) => c.id === spot1.grid.id);
    expect(spot0Node.children.map((c) => c.id).sort()).toEqual([spot0.entrance.id, spot0.interior.id].sort());
    expect(spot1Node.children.map((c) => c.id).sort()).toEqual([spot1.entrance.id, spot1.interior.id].sort());
  });

  // Backward compatibility (see cityGenerator.js's own header): content generated BEFORE this feature
  // shipped has no houseIndex at all on its house grid — it must fall through to the ordinary flat
  // _groupMemberRow exactly as today, not crash or get miscategorized.
  it('a grid with no houseIndex (legacy, pre-feature content) stays a flat sibling row, not a 3-level node', () => {
    const map = new MapModel();
    const legacyHouse = map.addGrid({ centerX: 0, centerY: 0, width: 50, height: 50 }, 25);
    legacyHouse.name = 'House';
    const group = map.addGroup('Дион', [legacyHouse.id]);
    group.cityCellIndex = 2;

    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2], zones: { 2: { type: 'city' } } }));
    const [cellNode] = adapter.buildNodes();
    const cityNode = cellNode.children[0];

    const row = cityNode.children.find((c) => c.id === legacyHouse.id);
    expect(row).toBeTruthy();
    expect(row.expandable).toBeFalsy(); // flat _groupMemberRow, not an expandable house-spot node
  });
});

describe('GameplayTreeAdapter — drag-reorder scoping', () => {
  it('dropping a same-kind, same-cell shape onto another calls map.moveToIndex at the target\'s real array index', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 100, centerY: 100, width: 10, height: 10 });
    a.cellIndex = 1;
    b.cellIndex = 1;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [1] }));
    const [cellNode] = adapter.buildNodes();
    const bNode = cellNode.children.find((c) => c.id === b.id);

    bNode.onDrop(a.id);
    expect(map.obstacleRects.map((r) => r.id)).toEqual([b.id, a.id]);
  });

  it('shapes of the same kind in different cells get different dragGroups, so TreeView refuses to reorder across cells', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 100, centerY: 100, width: 10, height: 10 });
    a.cellIndex = 1;
    b.cellIndex = 2;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [1, 2] }));
    const [cellA, cellB] = adapter.buildNodes();

    expect(cellA.children[0].dragGroup).not.toBe(cellB.children[0].dragGroup);
  });

  it('shapes of different kinds in the same cell get different dragGroups too', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const point = map.addPoint({ x: 5, y: 5 }, 'Home', 'Home');
    rect.cellIndex = 1;
    point.cellIndex = 1;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [1] }));
    const [cellNode] = adapter.buildNodes();
    const [rectNode, pointNode] = cellNode.children;
    expect(rectNode.dragGroup).not.toBe(pointNode.dragGroup);
  });
});

describe('GameplayTreeAdapter — selection reflected on shape rows', () => {
  it('a shape row is marked selected when it matches tools.selectedId', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    rect.cellIndex = 1;
    const tools = fakeTools();
    tools.selectedId = rect.id;
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [1] }));
    const [cellNode] = adapter.buildNodes();
    expect(cellNode.children[0].selected).toBe(true);
  });

  it('clicking a shape row selects it via tools.selectShape', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    rect.cellIndex = 1;
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [1] }));
    const [cellNode] = adapter.buildNodes();
    cellNode.children[0].onClick();
    expect(tools.selectedId).toBe(rect.id);
  });
});

// Round 3 tab-consolidation: colorZones/bakedObstacles (formerly Visual-tab-only, flat) are now bucketed
// by cellIndex exactly like every other Gameplay kind — see GAMEPLAY_KIND_ARRAYS.
describe('GameplayTreeAdapter — colorZones/bakedObstacles bucketed by cellIndex (Round 3)', () => {
  it('a colorZone with a matching cellIndex nests under its cell, not Unassigned', () => {
    const map = new MapModel();
    const zone = map.addColorZone([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], '#7ec850');
    zone.cellIndex = 3;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [3] }));
    const nodes = adapter.buildNodes();
    expect(nodes[0].children.map((c) => c.id)).toEqual([zone.id]);
    // Unassigned has nothing in it, so it's hidden entirely — not a second node with 0 children.
    expect(nodes.map((n) => n.id)).toEqual(['cell:3']);
  });

  it('a bakedObstacle never gets a tree row at all, cellIndex or not — it\'s derived "Save & Bake" output, not authored content (see GAMEPLAY_KIND_ARRAYS\'s own header)', () => {
    const map = new MapModel();
    map.bakedObstacles.push({ id: 'baked-1', name: '', points: [{ x: 0, y: 0 }], color: '#5a463a', cellIndex: 2 });
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2] }));
    const nodes = adapter.buildNodes();
    // Cell 2 is assigned but has nothing IN it (the bakedObstacle doesn't count), so it's hidden too —
    // same as any other empty cell node (see TreeView/_cellNode — an empty cell still renders, only
    // Unassigned hides when empty... but this cell has a bakedObstacle "in" it that never becomes a
    // child row, so it renders as a real, empty cell node).
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe('cell:2');
    expect(nodes[0].children).toEqual([]);
  });

  it('a colorZone with no cellIndex still lands in Unassigned, same as any other kind', () => {
    const map = new MapModel();
    const zone = map.addColorZone([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], '#7ec850');
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [] }));
    const [unassigned] = adapter.buildNodes();
    expect(unassigned.children.map((c) => c.id)).toEqual([zone.id]);
  });

  it('a colorZone and a road in the same cell get different dragGroups (still distinguished by kindOf, sharing one backing array)', () => {
    const map = new MapModel();
    const zone = map.addColorZone([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], '#111111');
    const road = map.addRoad([{ x: 0, y: 0 }, { x: 10, y: 0 }], 40, '#8a8a8a');
    zone.cellIndex = 1;
    road.cellIndex = 1;
    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [1] }));
    const [cellNode] = adapter.buildNodes();
    const [zoneNode, roadNode] = cellNode.children;
    expect(zoneNode.dragGroup).not.toBe(roadNode.dragGroup);
  });
});

// Round 3: Glade mirrors City's own "pending row before generation, expandable real-group row after"
// tree shape — see GameplayTreeAdapter's GENERATOR_TYPES table.
describe('GameplayTreeAdapter — Glade generator node presence (Round 3, mirrors City)', () => {
  it('a glade-typed assigned cell with no group yet shows a "Generate" row selecting a synthetic pending id', () => {
    const map = new MapModel();
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'glade', pois: [] } } }));
    const [cellNode] = adapter.buildNodes();
    const gladeChild = cellNode.children.find((c) => c.id === gladePendingId(2));
    expect(gladeChild).toBeTruthy();

    gladeChild.onClick();
    expect(tools.selectedId).toBe(gladePendingId(2));
  });

  it('a glade-typed cell with an existing group shows it expandable with its own member rows', () => {
    const map = new MapModel();
    const point = map.addPoint({ x: 5, y: 5 }, 'Shrine', 'Shrine');
    const group = map.addGroup('Glade', [point.id]);
    group.gladeCellIndex = 2;
    const tools = fakeTools();
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'glade', pois: [] } } }));
    const [cellNode] = adapter.buildNodes();

    expect(cellNode.children.map((c) => c.id)).toEqual([group.id]);
    const gladeNode = cellNode.children[0];
    expect(gladeNode.label).toBe('Glade (1)');
    expect(gladeNode.children.map((c) => c.id)).toEqual([point.id]);

    gladeNode.onClick();
    expect(tools.selectedId).toBe(group.id);
  });

  it('the Glade node\'s delete action confirms with a glade-specific message, then calls tools.deleteGroup', () => {
    const map = new MapModel();
    const group = map.addGroup('Glade', []);
    group.gladeCellIndex = 2;
    const tools = fakeTools();
    let confirmedMessage = null;
    const adapter = new GameplayTreeAdapter(map, tools, fakeLocationsController({ assigned: [2], zones: { 2: { type: 'glade', pois: [] } } }), {
      confirmFn: (msg) => {
        confirmedMessage = msg;
        return true;
      },
    });
    const [cellNode] = adapter.buildNodes();
    cellNode.children[0].actions[0].onClick();
    expect(confirmedMessage).toMatch(/поляну/i);
    expect(tools.deleteGroup).toHaveBeenCalledWith(group.id);
  });

  it('city and glade generator nodes never collide — a cell can only ever be one type at a time, but each type\'s own node shape is independent', () => {
    const map = new MapModel();
    const cityWall = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, name: 'Wall' });
    const cityGroup = map.addGroup('Дион', [cityWall.id]);
    cityGroup.cityCellIndex = 2;
    const gladePoint = map.addPoint({ x: 5, y: 5 }, 'Shrine', 'Shrine');
    const gladeGroup = map.addGroup('Glade', [gladePoint.id]);
    gladeGroup.gladeCellIndex = 5;

    const adapter = new GameplayTreeAdapter(
      map,
      fakeTools(),
      fakeLocationsController({ assigned: [2, 5], zones: { 2: { type: 'city' }, 5: { type: 'glade', pois: [] } } })
    );
    const [cellA, cellB] = adapter.buildNodes();
    expect(cellA.children.map((c) => c.id)).toEqual([cityGroup.id]);
    expect(cellB.children.map((c) => c.id)).toEqual([gladeGroup.id]);
  });

  // Same orphan-fallback discipline City already has (see the earlier describe block) — a glade group
  // whose cell is no longer glade-typed gives its members back to ordinary bucketing.
  it('a glade group whose cell is no longer glade-typed is orphaned — its members fall back to Unassigned', () => {
    const map = new MapModel();
    const point = map.addPoint({ x: 5, y: 5 }, 'Shrine', 'Shrine');
    const group = map.addGroup('Glade', [point.id]);
    group.gladeCellIndex = 2;

    const adapter = new GameplayTreeAdapter(map, fakeTools(), fakeLocationsController({ assigned: [2], zones: { 2: { type: 'farmland' } } }));
    const nodes = adapter.buildNodes();
    const cellNode = nodes.find((n) => n.id === 'cell:2');
    // No glade child (not glade-typed anymore) — but cell 2 IS farmland-typed (this pass: farmland is a
    // generator type too), so it gets its OWN pending row instead of an empty node.
    expect(cellNode.children).toHaveLength(1);
    expect(cellNode.children[0].id).toBe(farmlandPendingId(2));
    const unassigned = nodes.find((n) => n.id === 'unassigned');
    expect(unassigned.children.map((c) => c.id)).toEqual([point.id]);
  });
});
