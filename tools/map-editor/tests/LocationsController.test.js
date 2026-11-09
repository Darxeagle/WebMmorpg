import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LocationsController } from '../src/locations/LocationsController.js';
import { pointInPolygon } from '../src/navmesh/geometry.js';

// Round 3: setCellType/setCellBiome now take a `map` (for the auto territory-colorZone regen — see
// LocationsController.regenerateCellColorZone) — MAP needs colorZones + addColorZone/removeById for
// that regen to run, and is reset fresh before every test (via beforeEach below) since it's now a
// stateful thing (colorZones accumulate on it) rather than the plain read-only {width,height} literal
// every existing call site here already assumes.
let MAP;
beforeEach(() => {
  MAP = {
    width: 6000,
    height: 6000,
    colorZones: [],
    // reroll() now looks up an existing city/glade group per zoned cell (see LocationsController.reroll)
    // — needs to exist as an array even on this lightweight fixture so that lookup doesn't throw for
    // tests that set a zone type without ever actually generating it into real shapes.
    groups: [],
    addColorZone(points, color) {
      const shape = { id: `colorzone-${this.colorZones.length}-${Math.random()}`, name: '', color, points };
      this.colorZones.push(shape);
      return shape;
    },
    removeById(id) {
      this.colorZones = this.colorZones.filter((z) => z.id !== id);
    },
  };
});

// Fake persistence — records calls instead of touching the network, and lets tests seed a "previously
// saved" layout for `start()` to load.
function fakeIo(loaded = null) {
  return {
    saved: [],
    async save(worldLayout) {
      this.saved.push(worldLayout.toJSON());
    },
    async loadDefault() {
      return loaded;
    },
  };
}

function makeController({ confirmFn = () => true, promptFn = () => 'name', io = fakeIo() } = {}) {
  const onChange = vi.fn();
  const controller = new LocationsController(onChange, { confirmFn, promptFn, io });
  return { controller, onChange, io };
}

// A minimal fake MapModel exposing only what regenerateCity/undo touch — kindOf/findById/removeById
// plus the arrays cityGenerator.js's generated pieces land in, matching real MapModel's own shape
// closely enough for KIND_TO_ARRAY lookups to work.
function fakeMap() {
  return {
    width: MAP.width,
    height: MAP.height,
    obstacleRects: [],
    obstaclePolygons: [],
    grids: [],
    zones: [],
    points: [],
    colorZones: [],
    bakedObstacles: [],
    groups: [],
    kindOf(id) {
      if (this.obstacleRects.some((r) => r.id === id)) return 'rect';
      if (this.grids.some((g) => g.id === id)) return 'grid';
      if (this.zones.some((z) => z.id === id)) return 'zone';
      if (this.points.some((p) => p.id === id)) return 'point';
      if (this.colorZones.some((c) => c.id === id)) return 'colorZone';
      return null;
    },
    findById(id) {
      return (
        this.obstacleRects.find((r) => r.id === id) ??
        this.grids.find((g) => g.id === id) ??
        this.zones.find((z) => z.id === id) ??
        this.points.find((p) => p.id === id) ??
        this.colorZones.find((c) => c.id === id) ??
        null
      );
    },
    removeById(id) {
      this.obstacleRects = this.obstacleRects.filter((r) => r.id !== id);
      this.grids = this.grids.filter((g) => g.id !== id);
      this.zones = this.zones.filter((z) => z.id !== id);
      this.points = this.points.filter((p) => p.id !== id);
      this.colorZones = this.colorZones.filter((c) => c.id !== id);
    },
    addRect(rect) {
      const shape = { id: `rect-${this.obstacleRects.length}-${Math.random()}`, ...rect };
      this.obstacleRects.push(shape);
      return shape;
    },
    addGrid(rect, cellSize) {
      const shape = { id: `grid-${this.grids.length}-${Math.random()}`, ...rect, cellSize, walls: [] };
      this.grids.push(shape);
      return shape;
    },
    addZone(points, name, kind, color) {
      const shape = { id: `zone-${this.zones.length}-${Math.random()}`, points, name, kind, ...(color ? { color } : {}) };
      this.zones.push(shape);
      return shape;
    },
    addColorZone(points, color) {
      const shape = { id: `colorzone-${this.colorZones.length}-${Math.random()}`, name: '', color, points };
      this.colorZones.push(shape);
      return shape;
    },
    addPoint(pt, name, kind) {
      const shape = { id: `point-${this.points.length}-${Math.random()}`, name, kind, x: pt.x, y: pt.y };
      this.points.push(shape);
      return shape;
    },
    addGroup(name, memberIds = []) {
      const group = { id: `group-${this.groups.length}-${Math.random()}`, name, memberIds: [] };
      this.groups.push(group);
      this.setGroupMembers(group.id, memberIds);
      return group;
    },
    setGroupMembers(id, memberIds) {
      const group = this.groups.find((g) => g.id === id);
      if (!group) return;
      group.memberIds = [...memberIds];
      for (const memberId of memberIds) {
        const shape = this.findById(memberId);
        if (shape) shape.groupId = group.id;
      }
    },
  };
}

describe('LocationsController', () => {
  it('start() loads a previously-saved layout, if any', async () => {
    const savedLayout = { seed: 3, locations: [{ id: 'a', name: 'Дион' }], assignments: { 2: 'a' } };
    const { controller, onChange } = makeController({ io: fakeIo(savedLayout) });
    await controller.start();
    expect(controller.worldLayout.seed).toBe(3);
    expect(controller.worldLayout.locations).toEqual([{ id: 'a', name: 'Дион' }]);
    expect(onChange).toHaveBeenCalled();
  });

  it('addLocation adds it and makes it the active location, then persists', () => {
    const { controller, io } = makeController();
    controller.addLocation('  Дион  ');
    expect(controller.worldLayout.locations.map((l) => l.name)).toEqual(['Дион']);
    expect(controller.activeLocationId).toBe(controller.worldLayout.locations[0].id);
    expect(io.saved.length).toBe(1);
  });

  it('addLocation ignores blank names', () => {
    const { controller } = makeController();
    controller.addLocation('   ');
    expect(controller.worldLayout.locations).toEqual([]);
  });

  it('setActiveLocation toggles: clicking the active one again deactivates it', () => {
    const { controller } = makeController();
    controller.addLocation('Дион');
    const id = controller.worldLayout.locations[0].id;
    expect(controller.activeLocationId).toBe(id); // addLocation already activated it
    controller.setActiveLocation(id);
    expect(controller.activeLocationId).toBeNull();
    controller.setActiveLocation(id);
    expect(controller.activeLocationId).toBe(id);
  });

  it('renameLocation uses the injected prompt and cancels on null', () => {
    const { controller } = makeController({ promptFn: () => null });
    controller.addLocation('Дион');
    const id = controller.worldLayout.locations[0].id;
    controller.renameLocation(id);
    expect(controller.worldLayout.locationById(id).name).toBe('Дион'); // unchanged — prompt cancelled
  });

  it('renameLocation applies a non-empty prompt result', () => {
    const { controller } = makeController({ promptFn: () => 'Новый Дион' });
    controller.addLocation('Дион');
    const id = controller.worldLayout.locations[0].id;
    controller.renameLocation(id);
    expect(controller.worldLayout.locationById(id).name).toBe('Новый Дион');
  });

  it('removeLocation asks for confirmation and no-ops if declined', () => {
    const { controller } = makeController({ confirmFn: () => false });
    controller.addLocation('Дион');
    const id = controller.worldLayout.locations[0].id;
    controller.removeLocation(id);
    expect(controller.worldLayout.locations.length).toBe(1);
  });

  it('removeLocation clears activeLocationId if the removed one was active', () => {
    const { controller } = makeController({ confirmFn: () => true });
    controller.addLocation('Дион');
    const id = controller.worldLayout.locations[0].id;
    controller.removeLocation(id);
    expect(controller.worldLayout.locations).toEqual([]);
    expect(controller.activeLocationId).toBeNull();
  });

  it('getField caches per (map size, seed) — same inputs return the identical object', () => {
    const { controller } = makeController();
    const a = controller.getField(MAP);
    const b = controller.getField(MAP);
    expect(a).toBe(b);
  });

  it('colorForLocation gives distinct colors to different locations, and a fallback for an unknown id', () => {
    const { controller } = makeController();
    controller.addLocation('A');
    controller.addLocation('B');
    const [a, b] = controller.worldLayout.locations;
    expect(controller.colorForLocation(a.id)).not.toBe(controller.colorForLocation(b.id));
    expect(controller.colorForLocation('missing')).toBe('#888');
  });

  it('colorForZoneType gives a color per type and a fallback for an unknown type', () => {
    const { controller } = makeController();
    expect(controller.colorForZoneType('city')).toBeTruthy();
    expect(controller.colorForZoneType('farmland')).toBeTruthy();
    expect(controller.colorForZoneType('pasture')).toBeTruthy();
    expect(controller.colorForZoneType('city')).not.toBe(controller.colorForZoneType('farmland'));
    expect(controller.colorForZoneType('nonsense')).toBe('#888');
  });

  describe('reroll', () => {
    it('bumps the seed and rebuilds the field, without asking when nothing is assigned', () => {
      const { controller, io } = makeController({ confirmFn: () => { throw new Error('should not be asked'); } });
      const before = controller.getField(MAP);
      controller.reroll(MAP);
      expect(controller.worldLayout.seed).toBe(2);
      const after = controller.getField(MAP);
      expect(after).not.toBe(before);
      expect(io.saved.length).toBe(1);
    });

    it('asks for confirmation once a cell is assigned, and no-ops if declined', () => {
      const { controller } = makeController({ confirmFn: () => false });
      controller.addLocation('Дион');
      controller.worldLayout.assignCell(0, controller.activeLocationId);

      controller.reroll(MAP);
      expect(controller.worldLayout.seed).toBe(1); // unchanged — declined
    });

    it('preserves assignments once confirmed — cell index is a stable identity across reroll (see voronoi.js\'s hex-ring ordering)', () => {
      const { controller } = makeController({ confirmFn: () => true });
      controller.addLocation('Дион');
      controller.worldLayout.assignCell(0, controller.activeLocationId);
      expect(Object.keys(controller.worldLayout.assignments).length).toBe(1);

      controller.reroll(MAP);
      expect(controller.worldLayout.seed).toBe(2); // still bumps — only the field's own jitter reshuffles
      expect(controller.worldLayout.assignments).toEqual({ 0: controller.activeLocationId });
    });

    it('clears the current cell selection and this controller\'s own undo history', () => {
      const { controller } = makeController({ confirmFn: () => true });
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);
      controller.setCellType(MAP, 1, 'farmland', {});
      expect(controller.selectedCellIndexes.size).toBe(1);
      expect(controller._undoStack.length).toBe(1);

      controller.reroll(MAP);
      expect(controller.selectedCellIndexes.size).toBe(0);
      expect(controller._undoStack.length).toBe(0);
    });

    describe('zones survive too, and regenerate their own content', () => {
      it('asks for confirmation when a zone exists even with no location assignments', () => {
        const { controller } = makeController({ confirmFn: () => true });
        controller.setCellType(MAP, 0, 'city', { name: 'Дион' });
        expect(Object.keys(controller.worldLayout.assignments).length).toBe(0); // no location assignments...
        expect(Object.keys(controller.worldLayout.zones).length).toBe(1); // ...but a zone IS present

        let asked = false;
        controller._confirm = () => {
          asked = true;
          return true;
        };
        controller.reroll(MAP);
        expect(asked).toBe(true);
      });

      it('preserves zones once confirmed, and the confirm message explains what actually happens now', () => {
        const { controller } = makeController({ confirmFn: () => true });
        controller.setCellType(MAP, 0, 'city', { name: 'Дион' });
        expect(Object.keys(controller.worldLayout.zones).length).toBe(1);

        let confirmMessage = null;
        controller._confirm = (msg) => {
          confirmMessage = msg;
          return true;
        };
        controller.reroll(MAP);

        expect(controller.worldLayout.zones[0]).toEqual({ type: 'city', city: { name: 'Дион', tier: 1, population: 0 } });
        expect(confirmMessage).toMatch(/перегенерир/i);
      });

      it('no-ops on decline, leaving zones and seed untouched', () => {
        const { controller } = makeController({ confirmFn: () => false });
        controller.setCellType(MAP, 0, 'city', { name: 'Дион' });

        controller.reroll(MAP);
        expect(controller.worldLayout.seed).toBe(1);
        expect(Object.keys(controller.worldLayout.zones).length).toBe(1);
      });
    });

    describe('regenerating generated content against the new field', () => {
      it('a city zone with no group generated yet is left alone (nothing to regenerate)', () => {
        const { controller } = makeController({ confirmFn: () => true });
        const map = fakeMap();
        controller.setCellType(map, 0, 'city', { name: 'Дион' });

        controller.reroll(map);

        expect(map.groups).toHaveLength(0); // still nothing — setCellType alone never generates shapes
      });

      it('an already-generated city keeps its group id and cityParams, but its shapes are fresh (regenerated against the new cell polygon)', () => {
        const { controller } = makeController({ confirmFn: () => true });
        const map = fakeMap();
        controller.setCellType(map, 0, 'city', { name: 'Дион' });
        const params = { name: 'Dion', t: 0.5, gateEdges: [] };
        const before = controller.regenerateCity(map, 0, params);
        const beforeWallIds = map.obstacleRects.map((r) => r.id).sort();

        controller.reroll(map);

        const group = map.groups.find((g) => g.cityCellIndex === 0);
        expect(group.id).toBe(before.id); // same group, not a new one
        expect(group.cityParams).toEqual(params); // params untouched
        const afterWallIds = map.obstacleRects.map((r) => r.id).sort();
        expect(afterWallIds.length).toBeGreaterThan(0);
        expect(afterWallIds).not.toEqual(beforeWallIds); // shapes replaced, per generateCity's own regeneration contract
      });

      it('an already-generated glade keeps its group id and POI list, but its shapes are fresh', () => {
        const { controller } = makeController({ confirmFn: () => true });
        const map = fakeMap();
        controller.setCellType(map, 0, 'glade', {});
        const pois = [{ id: 'p1', x: 10, y: 20, size: 0, poiType: 'Shrine' }];
        const before = controller.regenerateGlade(map, 0, pois);
        const beforePointId = map.points[0].id;

        controller.reroll(map);

        const group = map.groups.find((g) => g.gladeCellIndex === 0);
        expect(group.id).toBe(before.id);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual(pois); // POI list untouched
        expect(map.points).toHaveLength(1);
        expect(map.points[0].id).not.toBe(beforePointId); // shape replaced
      });

      it('an already-generated farmland keeps its group id and POI list, but its shapes are fresh (this pass generalizes the glade case above)', () => {
        const { controller } = makeController({ confirmFn: () => true });
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'farmland', {});
        const pois = [{ id: 'p1', x: 10, y: 20, size: 0, poiType: 'Silo' }];
        const before = controller.regenerateFarmland(map, 0, pois);
        const beforePointId = map.points[0].id;

        controller.reroll(map);

        const group = map.groups.find((g) => g.farmlandCellIndex === 0);
        expect(group.id).toBe(before.id);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual(pois); // POI list untouched
        expect(map.points).toHaveLength(1);
        expect(map.points[0].id).not.toBe(beforePointId); // shape replaced
      });

      it('regenerates the territory colorZone for every zoned cell, keeping it tagged to the same cell', () => {
        const { controller } = makeController({ confirmFn: () => true });
        const map = fakeMap();
        controller.setCellType(map, 0, 'farmland', {}); // territory tint doesn't need a generator group
        const beforeId = map.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0).id;

        controller.reroll(map);

        const after = map.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);
        expect(after).toBeTruthy();
        expect(after.id).not.toBe(beforeId);
      });

      it('also regenerates the territory colorZone for an ASSIGNED cell that was never explicitly typed (still implicit \'plain\') — not just zoned cells', () => {
        const { controller } = makeController({ confirmFn: () => true });
        const map = fakeMap();
        controller.selectCell(0);
        controller.createLocationFromSelection(map, 'Дион'); // assigns cell 0, no zone type set — see createLocationFromSelection's own fix
        expect(controller.worldLayout.zoneForCell(0)).toBeNull(); // confirms it's still implicit 'plain', no zones record
        const beforeId = map.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0).id;

        controller.reroll(map);

        const after = map.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);
        expect(after).toBeTruthy();
        expect(after.id).not.toBe(beforeId);
      });
    });
  });

  describe('click-to-select (replaces the old click-to-paint brush)', () => {
    it('handleCanvasClick is a no-op when the click misses every cell', () => {
      const { controller, io } = makeController();
      // A point far outside the field's own bounds never lands in any cell.
      controller.handleCanvasClick({ x: -1e9, y: -1e9 }, MAP);
      expect(controller.selectedCellIndexes.size).toBe(0);
      expect(io.saved.length).toBe(0);
    });

    it('a plain click selects the clicked cell, replacing whatever was selected before', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      const cellIndex = field.cells.findIndex((c) => c.site === field.sites[0]);
      const otherIndex = field.cells.findIndex((c) => c.site === field.sites[1]);

      controller.handleCanvasClick(field.sites[0], MAP);
      expect([...controller.selectedCellIndexes]).toEqual([cellIndex]);

      controller.handleCanvasClick(field.sites[1], MAP);
      expect([...controller.selectedCellIndexes]).toEqual([otherIndex]); // replaced, not added
    });

    it('shift-click and ctrl-click both add to the selection instead of replacing it', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      const iA = field.cells.findIndex((c) => c.site === field.sites[0]);
      const iB = field.cells.findIndex((c) => c.site === field.sites[1]);
      const iC = field.cells.findIndex((c) => c.site === field.sites[2]);

      controller.handleCanvasClick(field.sites[0], MAP);
      controller.handleCanvasClick(field.sites[1], MAP, { shiftKey: true });
      controller.handleCanvasClick(field.sites[2], MAP, { ctrlKey: true });

      expect(new Set(controller.selectedCellIndexes)).toEqual(new Set([iA, iB, iC]));
    });

    it('shift/ctrl-clicking an already-selected cell removes it from the selection (toggle)', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      const iA = field.cells.findIndex((c) => c.site === field.sites[0]);
      const iB = field.cells.findIndex((c) => c.site === field.sites[1]);

      controller.handleCanvasClick(field.sites[0], MAP);
      controller.handleCanvasClick(field.sites[1], MAP, { shiftKey: true });
      expect(new Set(controller.selectedCellIndexes)).toEqual(new Set([iA, iB]));

      controller.handleCanvasClick(field.sites[1], MAP, { shiftKey: true }); // toggle it back off
      expect([...controller.selectedCellIndexes]).toEqual([iA]);
    });

    it('clearCellSelection empties the selection and notifies', () => {
      const { controller, onChange } = makeController();
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);
      onChange.mockClear();

      controller.clearCellSelection();
      expect(controller.selectedCellIndexes.size).toBe(0);
      expect(onChange).toHaveBeenCalled();
    });

    it('selecting a cell never touches location assignment or zone type/biome', () => {
      const { controller, io } = makeController();
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);
      expect(io.saved.length).toBe(0); // pure UI-selection state, nothing persisted
      const cellIndex = field.cells.findIndex((c) => c.site === field.sites[0]);
      expect(controller.worldLayout.locationIdForCell(cellIndex)).toBeNull();
      expect(controller.worldLayout.zoneForCell(cellIndex)).toBeNull();
    });
  });

  describe('createLocationFromSelection', () => {
    it('creates a new location, assigns every selected cell to it, and activates it', () => {
      const { controller, io } = makeController();
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);
      controller.handleCanvasClick(field.sites[1], MAP, { shiftKey: true });
      const i0 = field.cells.findIndex((c) => c.site === field.sites[0]);
      const i1 = field.cells.findIndex((c) => c.site === field.sites[1]);

      const location = controller.createLocationFromSelection(MAP, 'Дион');

      expect(location.name).toBe('Дион');
      expect(controller.worldLayout.locationIdForCell(i0)).toBe(location.id);
      expect(controller.worldLayout.locationIdForCell(i1)).toBe(location.id);
      expect(controller.activeLocationId).toBe(location.id);
      expect(io.saved.length).toBe(1);
    });

    it('clears the selection once the location is created', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);

      controller.createLocationFromSelection(MAP, 'Дион');
      expect(controller.selectedCellIndexes.size).toBe(0);
    });

    it('no-ops (returns null) with an empty selection', () => {
      const { controller, io } = makeController();
      expect(controller.createLocationFromSelection(MAP, 'Дион')).toBeNull();
      expect(controller.worldLayout.locations).toEqual([]);
      expect(io.saved.length).toBe(0);
    });

    it('no-ops (returns null) with a blank name, even with cells selected', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);
      expect(controller.createLocationFromSelection(MAP, '   ')).toBeNull();
      expect(controller.worldLayout.locations).toEqual([]);
    });

    it("generates every newly-assigned cell's territory tint immediately — an author shouldn't have to touch the type field once just to see the default 'plain' ground", () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      controller.handleCanvasClick(field.sites[0], MAP);
      controller.handleCanvasClick(field.sites[1], MAP, { shiftKey: true });
      const i0 = field.cells.findIndex((c) => c.site === field.sites[0]);
      const i1 = field.cells.findIndex((c) => c.site === field.sites[1]);

      controller.createLocationFromSelection(MAP, 'Дион');

      const territories = MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory');
      expect(territories.map((z) => z.cellIndex).sort()).toEqual([i0, i1].sort());
      // No zone record was ever set (cells stay implicit 'plain'), so the tint uses the 'plain' color.
      for (const t of territories) expect(t.color).toBe(controller.colorForZoneType(undefined));
    });
  });

  describe('cellIndexAt (object cell-membership)', () => {
    it('returns null with no active location', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      expect(controller.cellIndexAt(MAP, field.sites[0])).toBeNull();
    });

    it('returns the cell index for a point inside a cell assigned to the active location', () => {
      const { controller } = makeController();
      controller.addLocation('Дион');
      const field = controller.getField(MAP);
      const site = field.sites[0];
      const cellIndex = field.cells.findIndex((c) => c.site === site);
      controller.worldLayout.assignCell(cellIndex, controller.activeLocationId);

      expect(controller.cellIndexAt(MAP, site)).toBe(cellIndex);
    });

    it('returns null for a point inside a cell NOT assigned to the active location', () => {
      const { controller } = makeController();
      controller.addLocation('Дион');
      const field = controller.getField(MAP);
      expect(controller.cellIndexAt(MAP, field.sites[0])).toBeNull(); // nothing assigned yet
    });
  });

  describe('setCellType / setCellBiome (Round 2\'s bulk-edit mutation API)', () => {
    it('setCellType stores a city record with the given name/tier/population, and persists', () => {
      const { controller, io } = makeController();
      const field = controller.getField(MAP);
      const cellIndex = field.cells.findIndex((c) => c.site === field.sites[0]);

      controller.setCellType(MAP, cellIndex, 'city', { name: 'Дион', tier: 2, population: 500 });

      expect(controller.worldLayout.zoneForCell(cellIndex)).toEqual({ type: 'city', city: { name: 'Дион', tier: 2, population: 500 } });
      expect(io.saved.length).toBe(1);
    });

    it('setCellType to farmland/pasture stores ownerCellIndex when given', () => {
      const { controller } = makeController();
      controller.setCellType(MAP, 4, 'farmland', { ownerCellIndex: 2 });
      expect(controller.worldLayout.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: 2, pois: [] });
    });

    it('setCellType bumps the roads cache revision so getRoads recomputes', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      const [edge] = controller.getAdjacency(MAP);
      expect(controller.getRoads(MAP)).toEqual([]);

      const iA = field.cells.findIndex((c) => c.site === field.sites[edge.cellA]);
      const iB = field.cells.findIndex((c) => c.site === field.sites[edge.cellB]);
      controller.setCellType(MAP, edge.cellA, 'city', { name: 'A' });
      controller.setCellType(MAP, edge.cellB, 'city', { name: 'B' });

      const roads = controller.getRoads(MAP);
      expect(roads.length).toBe(1);
      expect([roads[0].cityA, roads[0].cityB].sort((a, b) => a - b)).toEqual([iA, iB].sort((a, b) => a - b));
    });

    it('setCellBiome sets a free-form tag independent of type, and persists', () => {
      const { controller, io } = makeController();
      controller.setCellBiome(MAP, 4, 'swamp');
      expect(controller.worldLayout.zoneForCell(4)).toEqual({ biome: 'swamp' });
      expect(io.saved.length).toBe(1);
    });

    describe('Round 3: auto "territory" colorZone regen (regenerateCellColorZone)', () => {
      it('setCellType regenerates a colorZone covering the cell\'s FULL polygon, tagged for later find-and-replace', () => {
        const { controller } = makeController();
        const field = controller.getField(MAP);
        const cellIndex = field.cells.findIndex((c) => c.site === field.sites[0]);

        controller.setCellType(MAP, cellIndex, 'city', { name: 'Дион' });

        const territory = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === cellIndex);
        expect(territory).toBeTruthy();
        expect(territory.points).toEqual(field.cells[cellIndex].points);
        expect(territory.color).toBe(controller.colorForZoneType('city'));
      });

      it('re-running setCellType on the same cell replaces the old territory colorZone, not duplicates it', () => {
        const { controller } = makeController();
        controller.setCellType(MAP, 0, 'city', { name: 'A' });
        const firstId = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0).id;

        controller.setCellType(MAP, 0, 'farmland', {});
        const territories = MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);
        expect(territories).toHaveLength(1);
        expect(territories[0].id).not.toBe(firstId);
        expect(territories[0].color).toBe(controller.colorForZoneType('farmland'));
      });

      it('setCellBiome also regenerates the territory colorZone (same color, since biome never affects it)', () => {
        const { controller } = makeController();
        controller.setCellType(MAP, 0, 'pasture', {});
        const firstId = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0).id;

        controller.setCellBiome(MAP, 0, 'coastal');
        const territories = MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);
        expect(territories).toHaveLength(1);
        expect(territories[0].id).not.toBe(firstId); // regenerated, not the same shape
        expect(territories[0].color).toBe(controller.colorForZoneType('pasture'));
      });

      it('regenerateCellColorZone called directly is a no-op (clears any stale one, creates nothing) for a cellIndex with no real polygon', () => {
        const { controller } = makeController();
        controller.getField(MAP); // populate the field first
        expect(controller.regenerateCellColorZone(MAP, 999999)).toBeNull();
        expect(MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory')).toHaveLength(0);
      });
    });
  });

  describe('this controller\'s own undo stack (decoupled from ToolController\'s)', () => {
    it('undoing a setCellType restores the cell\'s previous type/biome snapshot', () => {
      const { controller } = makeController();
      controller.setCellType(MAP, 4, 'farmland', { ownerCellIndex: null });

      controller.undo();
      expect(controller.worldLayout.zoneForCell(4)).toBeNull();
    });

    it('undoing a setCellBiome restores the prior biome, leaving type intact', () => {
      const { controller } = makeController();
      controller.setCellType(MAP, 4, 'pasture', {});
      controller.setCellBiome(MAP, 4, 'coastal');

      controller.undo();
      expect(controller.worldLayout.zoneForCell(4)).toEqual({ type: 'pasture', ownerCellIndex: null, pois: [] });
    });

    // Round 3: a single Ctrl+Z reverts BOTH the type/biome change AND the auto territory-colorZone
    // regen it triggered (see setCellType/regenerateCellColorZone) — one undo entry, not two.
    describe('combined cellProperty + territory-colorZone undo (Round 3)', () => {
      it('undoing a setCellType on a previously-untyped cell removes the territory colorZone it created', () => {
        const { controller } = makeController();
        controller.setCellType(MAP, 0, 'city', { name: 'Дион' });
        expect(MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0)).toHaveLength(1);

        controller.undo();

        expect(controller.worldLayout.zoneForCell(0)).toBeNull();
        expect(MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0)).toHaveLength(0);
      });

      it('undoing a setCellType on an already-typed cell restores the PREVIOUS territory colorZone (same id, same color), not just clears it', () => {
        const { controller } = makeController();
        controller.setCellType(MAP, 0, 'city', { name: 'Дион' });
        const firstTerritory = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);

        controller.setCellType(MAP, 0, 'farmland', {});
        expect(MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0).id).not.toBe(firstTerritory.id);

        controller.undo(); // reverts the farmland edit — back to 'city' + its original territory tint

        expect(controller.worldLayout.zoneForCell(0).type).toBe('city');
        const restored = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);
        expect(restored.id).toBe(firstTerritory.id);
        expect(restored.color).toBe(controller.colorForZoneType('city'));
        expect(MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0)).toHaveLength(1);
      });

      it('undoing a setCellBiome likewise restores the pre-edit territory colorZone', () => {
        const { controller } = makeController();
        controller.setCellType(MAP, 0, 'pasture', {});
        const beforeBiome = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);

        controller.setCellBiome(MAP, 0, 'coastal');
        controller.undo();

        const restored = MAP.colorZones.find((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0);
        expect(restored.id).toBe(beforeBiome.id);
        expect(MAP.colorZones.filter((z) => z.zoneKind === 'CellTerritory' && z.cellIndex === 0)).toHaveLength(1);
      });
    });

    it('undo is LIFO across several cellProperty edits', () => {
      const { controller } = makeController();
      controller.setCellType(MAP, 4, 'farmland', {});
      controller.setCellType(MAP, 7, 'pasture', {});

      controller.undo(); // undoes cell 7's edit first (most recent)
      expect(controller.worldLayout.zoneForCell(7)).toBeNull();
      expect(controller.worldLayout.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] });

      controller.undo();
      expect(controller.worldLayout.zoneForCell(4)).toBeNull();
    });

    it('undo on an empty stack is a no-op, not a throw', () => {
      const { controller } = makeController();
      expect(() => controller.undo()).not.toThrow();
    });

    it('clearUndo discards pending history so undo can no longer reach it', () => {
      const { controller } = makeController();
      controller.setCellType(MAP, 4, 'farmland', {});
      controller.clearUndo();
      controller.undo();
      expect(controller.worldLayout.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] }); // unchanged — nothing left to undo
    });

    it('is a separate stack from ToolController\'s own — this class never touches any other undo stack', () => {
      const { controller } = makeController();
      expect(controller._undoStack).toEqual([]);
    });

    describe('city regeneration (regenerateCity)', () => {
      it('a cellIndex with no real polygon is a no-op (mirrors generateCity\'s own defensive contract) — nothing pushed, nothing to undo', () => {
        const { controller } = makeController();
        const map = fakeMap();

        const result = controller.regenerateCity(map, 999, { name: 'Nowhere' }); // way past the field's real cell count

        expect(result).toBeNull();
        expect(map.groups).toHaveLength(0);
        expect(controller._undoStack).toHaveLength(0);
      });

      it('generates a city group on the target cell and stamps cityParams onto it', () => {
        const { controller } = makeController();
        const map = fakeMap();

        const group = controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5 });

        expect(group).not.toBeNull();
        expect(group.cityCellIndex).toBe(0);
        expect(group.cityParams).toEqual({ name: 'Dion', t: 0.5 });
        expect(map.groups).toContain(group);
        expect(map.obstacleRects.length).toBeGreaterThan(0); // wall segments got generated
      });

      it('first-time generation: undo deletes the freshly generated group and every member it created', () => {
        const { controller } = makeController();
        const map = fakeMap();

        controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5 });
        expect(map.groups).toHaveLength(1);
        expect(map.obstacleRects.length).toBeGreaterThan(0);

        controller.undo();

        expect(map.groups).toHaveLength(0);
        expect(map.obstacleRects).toHaveLength(0);
        expect(map.zones).toHaveLength(0); // the plaza too
      });

      it('regeneration: undo restores the OLD members (from the run before) and drops the new ones, keeping the same group id', () => {
        const { controller } = makeController();
        const map = fakeMap();

        const first = controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5, gateEdges: [] });
        const firstWallIds = map.obstacleRects.map((r) => r.id).sort();
        expect(firstWallIds.length).toBeGreaterThan(0);

        const second = controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5, gateEdges: [0] }); // one more gate — fewer wall segments
        expect(second.id).toBe(first.id); // same group, reused (see cityGenerator.generateCity)
        const secondWallIds = map.obstacleRects.map((r) => r.id).sort();
        expect(secondWallIds).not.toEqual(firstWallIds);

        controller.undo(); // undoes the SECOND run, restoring what the first run left behind

        expect(map.groups).toHaveLength(1);
        expect(map.groups[0].id).toBe(first.id);
        expect(map.obstacleRects.map((r) => r.id).sort()).toEqual(firstWallIds);
      });

      it('undoing a regeneration and then undoing again (past it) removes the first-run city entirely', () => {
        const { controller } = makeController();
        const map = fakeMap();

        controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5, gateEdges: [] });
        controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5, gateEdges: [0] });

        controller.undo(); // back to the first run's state
        controller.undo(); // undoes the first run itself — nothing left

        expect(map.groups).toHaveLength(0);
        expect(map.obstacleRects).toHaveLength(0);
      });

      // This pass — see the map-editor world-layout-options brief: city options now live in the
      // WorldLayoutModel sidecar too (via WorldLayoutModel.setCityParams), same role _regenerateZoneList
      // already plays for the 4 zone-list types' `pois` (see its own coverage below).
      describe('writes city options onto the WorldLayoutModel sidecar (this pass)', () => {
        it('regenerateCity writes params onto the cell\'s own zone record via setCityParams', () => {
          const { controller } = makeController();
          const map = fakeMap();
          controller.setCellType(map, 0, 'city', { name: 'Дион' });

          controller.regenerateCity(map, 0, { name: 'Dion', houseCount: 4 });

          expect(controller.worldLayout.zoneForCell(0).city).toEqual({ name: 'Dion', houseCount: 4 });
        });

        it('a pending (not-yet-generated) city cell can be regenerated straight into an untyped cell — setCityParams itself no-ops since the sidecar has no city zone yet', () => {
          const { controller } = makeController();
          const map = fakeMap();

          const group = controller.regenerateCity(map, 0, { name: 'Dion' });

          expect(group).not.toBeNull();
          expect(controller.worldLayout.zoneForCell(0)).toBeNull(); // never typed 'city' in the sidecar — setCityParams no-ops
        });

        it('undoing a regeneration restores the PREVIOUS sidecar options, not just the shapes', () => {
          const { controller } = makeController();
          const map = fakeMap();
          controller.setCellType(map, 0, 'city', { name: 'Дион' });

          const firstParams = { name: 'Dion', houseCount: 3 };
          controller.regenerateCity(map, 0, firstParams);
          expect(controller.worldLayout.zoneForCell(0).city).toEqual(firstParams);

          controller.regenerateCity(map, 0, { name: 'Dion', houseCount: 9 });
          expect(controller.worldLayout.zoneForCell(0).city).toEqual({ name: 'Dion', houseCount: 9 });

          controller.undo(); // undoes the SECOND run

          expect(controller.worldLayout.zoneForCell(0).city).toEqual(firstParams);
        });

        it('undoing the first-ever generation restores the pre-generation (bare cosmetic) sidecar record', () => {
          const { controller } = makeController();
          const map = fakeMap();
          controller.setCellType(map, 0, 'city', { name: 'Дион' }); // bare cosmetic record, no wall/house fields

          controller.regenerateCity(map, 0, { name: 'Dion', houseCount: 5 });
          expect(controller.worldLayout.zoneForCell(0).city).toEqual({ name: 'Dion', houseCount: 5 });

          controller.undo();

          expect(controller.worldLayout.zoneForCell(0).city).toEqual({ name: 'Дион', tier: 1, population: 0 });
        });
      });

      it('undo is LIFO across mixed cellProperty and cityRegenerate entries', () => {
        const { controller } = makeController();
        const map = fakeMap();

        controller.setCellType(MAP, 4, 'farmland', {});
        controller.regenerateCity(map, 0, { name: 'Dion', t: 0.5 });

        controller.undo(); // undoes the city generation (most recent)
        expect(map.groups).toHaveLength(0);
        expect(controller.worldLayout.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] }); // untouched

        controller.undo(); // undoes the cell-type edit
        expect(controller.worldLayout.zoneForCell(4)).toBeNull();
      });
    });

    describe('glade regeneration (regenerateGlade, Round 3)', () => {
      it('generates POI shapes on the target cell and writes the POI list onto the WorldLayoutModel zone record', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'glade', {});
        const pois = [{ id: 'p1', x: 10, y: 20, size: 0, poiType: 'Shrine' }];

        const group = controller.regenerateGlade(map, 0, pois);

        expect(group).not.toBeNull();
        expect(group.gladeCellIndex).toBe(0);
        expect(map.groups).toContain(group);
        expect(map.points.filter((p) => p.kind === 'Shrine')).toHaveLength(1);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual(pois);
      });

      it('regeneration reuses the same group id and fully replaces the previous run\'s shapes', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'glade', {});

        const first = controller.regenerateGlade(map, 0, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);
        const firstPointId = map.points[0].id;

        const second = controller.regenerateGlade(map, 0, [{ id: 'p2', x: 50, y: 50, poiType: 'B' }]);

        expect(second.id).toBe(first.id);
        expect(map.groups).toHaveLength(1);
        expect(map.points).toHaveLength(1);
        expect(map.points[0].id).not.toBe(firstPointId);
      });

      it('first-time generation: undo deletes the freshly generated group/shapes AND clears the POI list back to what it was before', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'glade', {});

        controller.regenerateGlade(map, 0, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);
        expect(map.groups).toHaveLength(1);

        controller.undo();

        expect(map.groups).toHaveLength(0);
        expect(map.points).toHaveLength(0);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual([]);
      });

      it('regeneration: undo restores the OLD POI list and shapes, keeping the same group id', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'glade', {});

        const firstPois = [{ id: 'p1', x: 0, y: 0, poiType: 'A' }];
        const first = controller.regenerateGlade(map, 0, firstPois);
        const firstPointId = map.points[0].id;

        const second = controller.regenerateGlade(map, 0, [{ id: 'p2', x: 50, y: 50, poiType: 'B' }]);
        expect(second.id).toBe(first.id);

        controller.undo(); // undoes the SECOND run, restoring what the first run left behind

        expect(map.groups).toHaveLength(1);
        expect(map.groups[0].id).toBe(first.id);
        expect(map.points).toHaveLength(1);
        expect(map.points[0].id).toBe(firstPointId);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual(firstPois);
      });

      it('undo is LIFO across mixed cellProperty and zoneListRegenerate entries', () => {
        const { controller } = makeController();
        const map = fakeMap();

        controller.setCellType(MAP, 0, 'glade', {});
        controller.regenerateGlade(map, 0, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);

        controller.undo(); // undoes the glade generation (most recent)
        expect(map.groups).toHaveLength(0);
        expect(controller.worldLayout.zoneForCell(0).type).toBe('glade'); // the type edit is untouched

        controller.undo(); // undoes the cell-type edit
        expect(controller.worldLayout.zoneForCell(0)).toBeNull();
      });
    });

    // This pass generalizes regenerateGlade into _regenerateZoneList, with regenerateFarmland/
    // regeneratePasture/regeneratePlain as its other thin wrappers (see LocationsController.js) — only
    // farmland gets its own full regenerate+undo coverage here (mirroring the glade block above
    // exactly), since regeneratePasture/regeneratePlain share the identical private implementation and
    // the generator test suite (zoneListGenerator.test.js) already covers each type's own generator
    // function directly.
    describe('farmland regeneration (regenerateFarmland, this pass)', () => {
      it('generates POI shapes on the target cell and writes the POI list onto the WorldLayoutModel zone record', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'farmland', {});
        const pois = [{ id: 'p1', x: 10, y: 20, size: 0, poiType: 'Silo' }];

        const group = controller.regenerateFarmland(map, 0, pois);

        expect(group).not.toBeNull();
        expect(group.farmlandCellIndex).toBe(0);
        expect(map.groups).toContain(group);
        expect(map.points.filter((p) => p.kind === 'Silo')).toHaveLength(1);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual(pois);
      });

      it('regeneration reuses the same group id and fully replaces the previous run\'s shapes', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'farmland', {});

        const first = controller.regenerateFarmland(map, 0, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);
        const firstPointId = map.points[0].id;

        const second = controller.regenerateFarmland(map, 0, [{ id: 'p2', x: 50, y: 50, poiType: 'B' }]);

        expect(second.id).toBe(first.id);
        expect(map.groups).toHaveLength(1);
        expect(map.points).toHaveLength(1);
        expect(map.points[0].id).not.toBe(firstPointId);
      });

      it('first-time generation: undo deletes the freshly generated group/shapes AND clears the POI list back to what it was before', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'farmland', {});

        controller.regenerateFarmland(map, 0, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);
        expect(map.groups).toHaveLength(1);

        controller.undo();

        expect(map.groups).toHaveLength(0);
        expect(map.points).toHaveLength(0);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual([]);
      });

      it('regeneration: undo restores the OLD POI list and shapes, keeping the same group id', () => {
        const { controller } = makeController();
        const map = fakeMap();
        controller.setCellType(MAP, 0, 'farmland', {});

        const firstPois = [{ id: 'p1', x: 0, y: 0, poiType: 'A' }];
        const first = controller.regenerateFarmland(map, 0, firstPois);
        const firstPointId = map.points[0].id;

        const second = controller.regenerateFarmland(map, 0, [{ id: 'p2', x: 50, y: 50, poiType: 'B' }]);
        expect(second.id).toBe(first.id);

        controller.undo(); // undoes the SECOND run, restoring what the first run left behind

        expect(map.groups).toHaveLength(1);
        expect(map.groups[0].id).toBe(first.id);
        expect(map.points).toHaveLength(1);
        expect(map.points[0].id).toBe(firstPointId);
        expect(controller.worldLayout.zoneForCell(0).pois).toEqual(firstPois);
      });

      it('undo is LIFO across mixed cellProperty and zoneListRegenerate entries, same as the glade case', () => {
        const { controller } = makeController();
        const map = fakeMap();

        controller.setCellType(MAP, 0, 'farmland', {});
        controller.regenerateFarmland(map, 0, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);

        controller.undo(); // undoes the farmland generation (most recent)
        expect(map.groups).toHaveLength(0);
        expect(controller.worldLayout.zoneForCell(0).type).toBe('farmland'); // the type edit is untouched

        controller.undo(); // undoes the cell-type edit
        expect(controller.worldLayout.zoneForCell(0)).toBeNull();
      });
    });
  });

  describe('setZoneOwner (farmland/pasture manual owner picker, this pass)', () => {
    it('sets ownerCellIndex on the WorldLayoutModel zone record and persists, with no undo entry pushed', () => {
      const { controller, io } = makeController();
      controller.setCellType(MAP, 4, 'farmland', {});
      io.saved = []; // reset — only interested in setZoneOwner's own persist call below
      controller.clearUndo(); // discard setCellType's own undo entry — only interested in setZoneOwner's below

      controller.setZoneOwner(MAP, 4, 2);

      expect(controller.worldLayout.zoneForCell(4).ownerCellIndex).toBe(2);
      expect(io.saved.length).toBe(1);
      expect(controller._undoStack).toHaveLength(0); // deliberately no undo support for this field
    });

    it('a null value clears ownerCellIndex', () => {
      const { controller } = makeController();
      controller.setCellType(MAP, 4, 'pasture', { ownerCellIndex: 2 });

      controller.setZoneOwner(MAP, 4, null);

      expect(controller.worldLayout.zoneForCell(4).ownerCellIndex).toBeNull();
    });

    it('notifies onChange', () => {
      const { controller, onChange } = makeController();
      controller.setCellType(MAP, 4, 'farmland', {});
      onChange.mockClear();

      controller.setZoneOwner(MAP, 4, 2);

      expect(onChange).toHaveBeenCalled();
    });
  });

  it('getAdjacency caches per field identity — same field returns the identical array', () => {
    const { controller } = makeController();
    const a = controller.getAdjacency(MAP);
    const b = controller.getAdjacency(MAP);
    expect(a).toBe(b);
  });

  describe('Location tab gating + bounds clip (Part 4) — untouched machinery, only its test fixtures changed (assignCell directly, since click-to-paint is gone)', () => {
    it('canEdit is false with no active location, true once one is active', () => {
      const { controller } = makeController();
      expect(controller.canEdit()).toBe(false);
      controller.addLocation('Дион');
      expect(controller.canEdit()).toBe(true);
    });

    it('canEditAt with no point argument mirrors canEdit exactly', () => {
      const { controller } = makeController();
      expect(controller.canEditAt(MAP)).toBe(false);
      controller.addLocation('Дион');
      expect(controller.canEditAt(MAP)).toBe(true);
    });

    it('canEditAt(map, pt) is false for every point when there is no active location at all', () => {
      const { controller } = makeController();
      const field = controller.getField(MAP);
      expect(controller.canEditAt(MAP, field.sites[0])).toBe(false);
    });

    it('canEditAt(map, pt) is true only for a point inside a cell assigned to the active location', () => {
      const { controller } = makeController();
      controller.addLocation('Дион');
      const field = controller.getField(MAP);
      const site = field.sites[0];
      const cellIndex = field.cells.findIndex((c) => c.site === site);
      controller.worldLayout.assignCell(cellIndex, controller.activeLocationId);

      expect(controller.canEditAt(MAP, site)).toBe(true);

      const otherSite = field.sites.find((s) => s !== site); // any other site sits in a DIFFERENT, unassigned cell
      expect(controller.canEditAt(MAP, otherSite)).toBe(false);
    });

  });
});
