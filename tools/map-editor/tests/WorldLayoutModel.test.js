import { describe, it, expect } from 'vitest';
import { WorldLayoutModel } from '../src/locations/WorldLayoutModel.js';

describe('WorldLayoutModel', () => {
  it('starts empty with the default seed', () => {
    const m = new WorldLayoutModel();
    expect(m.seed).toBe(1);
    expect(m.locations).toEqual([]);
    expect(m.assignments).toEqual({});
    expect(m.zones).toEqual({});
  });

  it('addLocation appends a location with a generated id', () => {
    const m = new WorldLayoutModel();
    const loc = m.addLocation('Дион');
    expect(m.locations).toEqual([loc]);
    expect(loc.name).toBe('Дион');
    expect(loc.id).toBeTruthy();
  });

  it('renameLocation updates the name in place', () => {
    const m = new WorldLayoutModel();
    const loc = m.addLocation('Дион');
    m.renameLocation(loc.id, 'Новый Дион');
    expect(m.locationById(loc.id).name).toBe('Новый Дион');
  });

  it('assignCell/unassignCell/locationIdForCell round-trip', () => {
    const m = new WorldLayoutModel();
    const loc = m.addLocation('Дион');
    expect(m.locationIdForCell(5)).toBeNull();
    m.assignCell(5, loc.id);
    expect(m.locationIdForCell(5)).toBe(loc.id);
    m.unassignCell(5);
    expect(m.locationIdForCell(5)).toBeNull();
  });

  it('assignCells assigns every cell index in the given list to the same location', () => {
    const m = new WorldLayoutModel();
    const loc = m.addLocation('Дион');
    m.assignCells([1, 2, 3], loc.id);
    expect(m.locationIdForCell(1)).toBe(loc.id);
    expect(m.locationIdForCell(2)).toBe(loc.id);
    expect(m.locationIdForCell(3)).toBe(loc.id);
  });

  it('removeLocation clears every cell assigned to it, leaving unrelated assignments intact', () => {
    const m = new WorldLayoutModel();
    const a = m.addLocation('A');
    const b = m.addLocation('B');
    m.assignCell(1, a.id);
    m.assignCell(2, a.id);
    m.assignCell(3, b.id);

    m.removeLocation(a.id);

    expect(m.locations).toEqual([b]);
    expect(m.locationIdForCell(1)).toBeNull();
    expect(m.locationIdForCell(2)).toBeNull();
    expect(m.locationIdForCell(3)).toBe(b.id);
  });

  it('round-trips through toJSON/fromJSON', () => {
    const m = new WorldLayoutModel();
    m.seed = 7;
    const loc = m.addLocation('Дион');
    m.assignCell(3, loc.id);

    const restored = WorldLayoutModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
    expect(restored.seed).toBe(7);
    expect(restored.locations).toEqual([loc]);
    expect(restored.locationIdForCell(3)).toBe(loc.id);
  });

  it('fromJSON tolerates a missing/partial payload', () => {
    const restored = WorldLayoutModel.fromJSON({});
    expect(restored.seed).toBe(1);
    expect(restored.locations).toEqual([]);
    expect(restored.assignments).toEqual({});
    expect(restored.zones).toEqual({});
  });

  describe('zone type/biome', () => {
    it('zoneForCell is null for a cell with no zone record (the default "plain" state)', () => {
      const m = new WorldLayoutModel();
      expect(m.zoneForCell(4)).toBeNull();
    });

    it('setZoneType stores a city record with the given name/tier/population', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион', tier: 3, population: 5000 });
      expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', tier: 3, population: 5000 } });
    });

    it('setZoneType defaults missing city fields', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', {});
      expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'City', tier: 1, population: 0 } });
    });

    it('setZoneType stores a farmland/pasture record with its ownerCellIndex and an (empty by default) pois list', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(7, 'farmland', { ownerCellIndex: 4 });
      expect(m.zoneForCell(7)).toEqual({ type: 'farmland', ownerCellIndex: 4, pois: [] });

      m.setZoneType(9, 'pasture', {});
      expect(m.zoneForCell(9)).toEqual({ type: 'pasture', ownerCellIndex: null, pois: [] });
    });

    it('setZoneType stores a given pois list on a farmland/pasture record too, alongside ownerCellIndex', () => {
      const m = new WorldLayoutModel();
      const pois = [{ id: 'a', x: 1, y: 2, size: 0, poiType: 'Silo' }];
      m.setZoneType(7, 'farmland', { ownerCellIndex: 4, pois });
      expect(m.zoneForCell(7)).toEqual({ type: 'farmland', ownerCellIndex: 4, pois });
    });

    it('clearZone removes the record and nulls ownerCellIndex on every zone pointing at it', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(7, 'farmland', { ownerCellIndex: 4 });
      m.setZoneType(9, 'pasture', { ownerCellIndex: 4 });
      m.setZoneType(11, 'farmland', { ownerCellIndex: 2 }); // unrelated — owned by a different (nonexistent) city, must survive untouched

      m.clearZone(4);

      expect(m.zoneForCell(4)).toBeNull();
      expect(m.zoneForCell(7)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] });
      expect(m.zoneForCell(9)).toEqual({ type: 'pasture', ownerCellIndex: null, pois: [] });
      expect(m.zoneForCell(11)).toEqual({ type: 'farmland', ownerCellIndex: 2, pois: [] });
    });

    it('clearZone drops a biome-only record entirely too', () => {
      const m = new WorldLayoutModel();
      m.setZoneBiome(4, 'swamp');
      m.clearZone(4);
      expect(m.zoneForCell(4)).toBeNull();
    });

    it('re-typing a city cell (setZoneType again) cleans up ownership pointers exactly like an explicit clearZone', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(7, 'farmland', { ownerCellIndex: 4 });

      m.setZoneType(4, 'pasture', {}); // re-type cell 4 away from city

      expect(m.zoneForCell(4)).toEqual({ type: 'pasture', ownerCellIndex: null, pois: [] });
      expect(m.zoneForCell(7)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] }); // no longer ghosting a reference to a non-city cell
    });

    it('setZoneType with a truly unrecognized type (no ZONE_TYPE_FACTORIES entry) just clears the cell', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(4, 'nonsense');
      expect(m.zoneForCell(4)).toBeNull();
    });

    it('setZoneType with no type at all (undefined) also just clears the cell', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(4, undefined);
      expect(m.zoneForCell(4)).toBeNull();
    });

    it('setZoneType preserves an existing biome tag across a type change', () => {
      const m = new WorldLayoutModel();
      m.setZoneBiome(4, 'desert');
      m.setZoneType(4, 'city', { name: 'Дион' });
      expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', tier: 1, population: 0 }, biome: 'desert' });

      m.setZoneType(4, 'farmland', {});
      expect(m.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [], biome: 'desert' });
    });

    it('setZoneType back to a truly unrecognized type preserves biome as a biome-only record', () => {
      const m = new WorldLayoutModel();
      m.setZoneBiome(4, 'desert');
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(4, 'nonsense');
      expect(m.zoneForCell(4)).toEqual({ biome: 'desert' });
    });

    it('setZoneType to plain preserves biome ALONGSIDE the real plain record, not as a bare biome-only record — plain is a real type now', () => {
      const m = new WorldLayoutModel();
      m.setZoneBiome(4, 'desert');
      m.setZoneType(4, 'city', { name: 'Дион' });
      m.setZoneType(4, 'plain');
      expect(m.zoneForCell(4)).toEqual({ type: 'plain', pois: [], biome: 'desert' });
    });

    it('setZoneBiome sets a free-form tag independent of any type', () => {
      const m = new WorldLayoutModel();
      m.setZoneBiome(4, 'tundra');
      expect(m.zoneForCell(4)).toEqual({ biome: 'tundra' });
    });

    it('setZoneBiome does not disturb an existing type', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион', tier: 2, population: 10 });
      m.setZoneBiome(4, 'coastal');
      expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', tier: 2, population: 10 }, biome: 'coastal' });
    });

    it('setZoneBiome with a falsy value clears just the biome, preserving the type portion', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'farmland', {});
      m.setZoneBiome(4, 'coastal');
      m.setZoneBiome(4, '');
      expect(m.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] });
    });

    it('setZoneBiome with a falsy value on a biome-only record drops it entirely', () => {
      const m = new WorldLayoutModel();
      m.setZoneBiome(4, 'coastal');
      m.setZoneBiome(4, '   '); // blank after trim
      expect(m.zoneForCell(4)).toBeNull();
    });

    it('zones (type + biome) round-trip through toJSON/fromJSON', () => {
      const m = new WorldLayoutModel();
      m.setZoneType(4, 'city', { name: 'Дион', tier: 2, population: 100 });
      m.setZoneBiome(4, 'coastal');
      m.setZoneType(7, 'farmland', { ownerCellIndex: 4 });

      const restored = WorldLayoutModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
      expect(restored.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', tier: 2, population: 100 }, biome: 'coastal' });
      expect(restored.zoneForCell(7)).toEqual({ type: 'farmland', ownerCellIndex: 4, pois: [] });
    });

    describe('migration from a pre-type/biome-split save (old `kind`-shaped records)', () => {
      it('shims a legacy city record\'s `kind` to `type`, with no biome', () => {
        const restored = WorldLayoutModel.fromJSON({
          zones: { 4: { kind: 'city', city: { name: 'Дион', tier: 2, population: 100 } } },
        });
        expect(restored.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', tier: 2, population: 100 } });
      });

      it('shims a legacy farmland/pasture record too, preserving ownerCellIndex', () => {
        const restored = WorldLayoutModel.fromJSON({
          zones: { 7: { kind: 'farmland', ownerCellIndex: 4 } },
        });
        expect(restored.zoneForCell(7)).toEqual({ type: 'farmland', ownerCellIndex: 4 });
      });

      it('leaves an already-migrated (type-shaped) record untouched', () => {
        const restored = WorldLayoutModel.fromJSON({
          zones: { 4: { type: 'pasture', ownerCellIndex: null, biome: 'plains' } },
        });
        expect(restored.zoneForCell(4)).toEqual({ type: 'pasture', ownerCellIndex: null, biome: 'plains' });
      });

      it('a migrated layout is usable immediately — setZoneType/clearZone work on it exactly as on a fresh record', () => {
        const restored = WorldLayoutModel.fromJSON({
          zones: { 4: { kind: 'city', city: { name: 'Дион', tier: 1, population: 0 } } },
        });
        restored.setZoneType(4, 'nonsense'); // a truly unrecognized type just clears the cell
        expect(restored.zoneForCell(4)).toBeNull();
      });
    });

    // Round 3: a 4th real zone type ('glade'). This pass generalizes glade's own "options -> generator
    // -> baked POI-list output" pattern onto farmland/pasture/plain too — see WorldLayoutModel's header
    // comment / ZONE_TYPE_FACTORIES / POIS_ZONE_TYPES.
    describe('glade (Round 3\'s POI-bearing type)', () => {
      it('setZoneType defaults to an empty POI list', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'glade', {});
        expect(m.zoneForCell(4)).toEqual({ type: 'glade', pois: [] });
      });

      it('setZoneType stores a given POI list verbatim', () => {
        const m = new WorldLayoutModel();
        const pois = [{ id: 'a', x: 10, y: 20, size: 0, poiType: 'Shrine' }];
        m.setZoneType(4, 'glade', { pois });
        expect(m.zoneForCell(4)).toEqual({ type: 'glade', pois });
      });

      it('setZoneType preserves an existing biome tag across a change to glade, same as every other type', () => {
        const m = new WorldLayoutModel();
        m.setZoneBiome(4, 'misty');
        m.setZoneType(4, 'glade', {});
        expect(m.zoneForCell(4)).toEqual({ type: 'glade', pois: [], biome: 'misty' });
      });

      it('setZonePois updates just the POI list on an already-glade-typed cell', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'glade', { pois: [] });
        const pois = [{ id: 'a', x: 1, y: 2, size: 30, poiType: 'PointOfInterest', template: 'bandit_camp' }];
        m.setZonePois(4, pois);
        expect(m.zoneForCell(4)).toEqual({ type: 'glade', pois });
      });

      it('setZonePois does not disturb an existing biome tag', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'glade', {});
        m.setZoneBiome(4, 'misty');
        m.setZonePois(4, [{ id: 'a', x: 0, y: 0, size: 0, poiType: 'Home' }]);
        expect(m.zoneForCell(4).biome).toBe('misty');
      });

      it('setZonePois no-ops on a cell whose type has no pois list at all (e.g. city)', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'city', { name: 'Дион' });
        m.setZonePois(4, [{ id: 'a', x: 0, y: 0, size: 0, poiType: 'Home' }]);
        expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', tier: 1, population: 0 } });
      });

      it('setZonePois no-ops on an untyped cell', () => {
        const m = new WorldLayoutModel();
        m.setZonePois(4, [{ id: 'a', x: 0, y: 0, size: 0, poiType: 'Home' }]);
        expect(m.zoneForCell(4)).toBeNull();
      });

      it('glade zones round-trip through toJSON/fromJSON', () => {
        const m = new WorldLayoutModel();
        const pois = [{ id: 'a', x: 10, y: 20, size: 40, poiType: 'PointOfInterest', template: 'wolf_den' }];
        m.setZoneType(4, 'glade', { pois });

        const restored = WorldLayoutModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
        expect(restored.zoneForCell(4)).toEqual({ type: 'glade', pois });
      });
    });

    // This pass: farmland/pasture/plain all become POIS_ZONE_TYPES too, sharing setZonePois with glade
    // (see the describe block above for setZonePois' own generic-guard coverage) — these only need to
    // check each type's OWN factory defaults/round-trip, not re-derive setZonePois' behavior a 3rd time.
    describe('farmland/pasture (POI list alongside ownerCellIndex, this pass)', () => {
      it('setZonePois updates the POI list on an already-farmland-typed cell, alongside its ownerCellIndex', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'farmland', { ownerCellIndex: 2 });
        const pois = [{ id: 'a', x: 1, y: 2, size: 0, poiType: 'Silo' }];
        m.setZonePois(4, pois);
        expect(m.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: 2, pois });
      });

      it('setZonePois updates the POI list on an already-pasture-typed cell, alongside its ownerCellIndex', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'pasture', { ownerCellIndex: 2 });
        const pois = [{ id: 'a', x: 1, y: 2, size: 0, poiType: 'Trough' }];
        m.setZonePois(4, pois);
        expect(m.zoneForCell(4)).toEqual({ type: 'pasture', ownerCellIndex: 2, pois });
      });

      it('farmland/pasture zones (ownerCellIndex + pois) round-trip through toJSON/fromJSON', () => {
        const m = new WorldLayoutModel();
        const pois = [{ id: 'a', x: 10, y: 20, size: 0, poiType: 'Silo' }];
        m.setZoneType(4, 'farmland', { ownerCellIndex: 2, pois });

        const restored = WorldLayoutModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
        expect(restored.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: 2, pois });
      });
    });

    describe('plain (POI-bearing type with no ownership concept at all, this pass)', () => {
      it('setZoneType defaults to an empty POI list, and carries no ownerCellIndex field', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'plain', {});
        expect(m.zoneForCell(4)).toEqual({ type: 'plain', pois: [] });
        expect(m.zoneForCell(4)).not.toHaveProperty('ownerCellIndex');
      });

      it('setZoneType stores a given POI list verbatim', () => {
        const m = new WorldLayoutModel();
        const pois = [{ id: 'a', x: 10, y: 20, size: 0, poiType: 'Boulder' }];
        m.setZoneType(4, 'plain', { pois });
        expect(m.zoneForCell(4)).toEqual({ type: 'plain', pois });
      });

      it('setZonePois updates just the POI list on an already-plain-typed cell', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'plain', {});
        const pois = [{ id: 'a', x: 1, y: 2, size: 0, poiType: 'Wildflowers' }];
        m.setZonePois(4, pois);
        expect(m.zoneForCell(4)).toEqual({ type: 'plain', pois });
      });

      it('plain zones round-trip through toJSON/fromJSON', () => {
        const m = new WorldLayoutModel();
        const pois = [{ id: 'a', x: 10, y: 20, size: 0, poiType: 'Boulder' }];
        m.setZoneType(4, 'plain', { pois });

        const restored = WorldLayoutModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
        expect(restored.zoneForCell(4)).toEqual({ type: 'plain', pois });
      });
    });

    // City (this pass — see the map-editor world-layout-options brief): the factory now carries every
    // field cityGenerator.generateCity's own params accepts, not just the old cosmetic name/tier/
    // population, and a new setCityParams sibling to setZonePois lets regenerateCity keep the sidecar in
    // sync with whatever an author commits through the city form.
    describe('city (expanded options + setCityParams, this pass)', () => {
      it('setZoneType stores extra city-generator options verbatim, alongside name/tier/population', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'city', {
          name: 'Дион',
          wallThickness: 40,
          gateEdges: [1],
          houseCount: 3,
          buildings: { builder_house: 2 },
        });
        expect(m.zoneForCell(4)).toEqual({
          type: 'city',
          city: { name: 'Дион', tier: 1, population: 0, wallThickness: 40, gateEdges: [1], houseCount: 3, buildings: { builder_house: 2 } },
        });
      });

      it('omits every extra option field entirely when not given — no second copy of cityGenerator.js\'s own defaults lives here', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'city', { name: 'Дион' });
        const city = m.zoneForCell(4).city;
        expect(city).toEqual({ name: 'Дион', tier: 1, population: 0 });
        expect(city).not.toHaveProperty('wallThickness');
        expect(city).not.toHaveProperty('houseCount');
        expect(city).not.toHaveProperty('buildings');
      });

      it('city zones (expanded shape) round-trip through toJSON/fromJSON', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'city', { name: 'Дион', houseDistance: 500, buildings: { hunter_house: 1 } });

        const restored = WorldLayoutModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
        expect(restored.zoneForCell(4)).toEqual(m.zoneForCell(4));
      });

      describe('setCityParams', () => {
        it('wholesale-replaces the city sub-object on an already-city-typed cell, same "simple replace" contract as setZonePois', () => {
          const m = new WorldLayoutModel();
          m.setZoneType(4, 'city', { name: 'Дион', wallThickness: 20 });

          m.setCityParams(4, { name: 'Дион', houseCount: 8 });

          expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион', houseCount: 8 } });
        });

        it('no-ops on a cell that is not city-typed (e.g. glade)', () => {
          const m = new WorldLayoutModel();
          m.setZoneType(4, 'glade', {});

          m.setCityParams(4, { name: 'Дион' });

          expect(m.zoneForCell(4)).toEqual({ type: 'glade', pois: [] });
        });

        it('no-ops on an untyped cell', () => {
          const m = new WorldLayoutModel();
          m.setCityParams(4, { name: 'Дион' });
          expect(m.zoneForCell(4)).toBeNull();
        });

        it('does not disturb an existing biome tag', () => {
          const m = new WorldLayoutModel();
          m.setZoneBiome(4, 'coastal');
          m.setZoneType(4, 'city', { name: 'Дион' });

          m.setCityParams(4, { name: 'Дион 2' });

          expect(m.zoneForCell(4)).toEqual({ type: 'city', city: { name: 'Дион 2' }, biome: 'coastal' });
        });
      });
    });

    // setOwnerCellIndex (this pass) — the manual farmland/pasture owner-city picker's own setter, wholly
    // separate from setZonePois above (see WorldLayoutModel's own header on why ownerCellIndex is not a
    // generation option).
    describe('setOwnerCellIndex (farmland/pasture manual owner picker, this pass)', () => {
      it('sets ownerCellIndex on a farmland-typed cell', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'farmland', {});
        m.setOwnerCellIndex(4, 2);
        expect(m.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: 2, pois: [] });
      });

      it('sets ownerCellIndex on a pasture-typed cell', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'pasture', { ownerCellIndex: 2 });
        m.setOwnerCellIndex(4, 5);
        expect(m.zoneForCell(4).ownerCellIndex).toBe(5);
      });

      it('a nullish value clears ownerCellIndex back to null, not deletes the field', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'farmland', { ownerCellIndex: 2 });
        m.setOwnerCellIndex(4, null);
        expect(m.zoneForCell(4)).toEqual({ type: 'farmland', ownerCellIndex: null, pois: [] });
      });

      it('no-ops on a cell that is not farmland/pasture-typed (e.g. glade or plain)', () => {
        const m = new WorldLayoutModel();
        m.setZoneType(4, 'glade', {});
        m.setOwnerCellIndex(4, 2);
        expect(m.zoneForCell(4)).toEqual({ type: 'glade', pois: [] });
      });

      it('no-ops on an untyped cell', () => {
        const m = new WorldLayoutModel();
        m.setOwnerCellIndex(4, 2);
        expect(m.zoneForCell(4)).toBeNull();
      });
    });
  });
});
