import { describe, it, expect } from 'vitest';
import { MapModel } from '../src/model/MapModel.js';
import { poiFootprint, generateZoneList, generateGlade, generateFarmland, generatePasture, generatePlain, DEFAULT_POI_TYPE } from '../src/locations/zoneListGenerator.js';

describe('poiFootprint', () => {
  it('builds a square centered on (x,y) with the given side length', () => {
    const points = poiFootprint(100, 100, 40);
    expect(points).toEqual([
      { x: 80, y: 80 },
      { x: 120, y: 80 },
      { x: 120, y: 120 },
      { x: 80, y: 120 },
    ]);
  });

  it('clamps a non-positive size to a 1-unit minimum footprint rather than collapsing to nothing', () => {
    const points = poiFootprint(0, 0, 0);
    expect(points).toEqual([
      { x: -1, y: -1 },
      { x: 1, y: -1 },
      { x: 1, y: 1 },
      { x: -1, y: 1 },
    ]);
  });
});

// generateZoneList is the shared body behind generateGlade/generateFarmland/generatePasture/
// generatePlain below (see zoneListGenerator.js's own header) — this block exercises it directly with
// an arbitrary cellField/defaultName pair, proving it's genuinely type-agnostic and not secretly still
// glade-shaped; every per-type describe block below then only needs to check its OWN backref field and
// default name, trusting this block for the shared stamping-loop behavior.
describe('generateZoneList (shared body behind every zone-list type)', () => {
  it('tags the group with the given cellField and default name on first creation', () => {
    const map = new MapModel();
    const group = generateZoneList(map, 3, [], 'customCellIndex', 'Custom');
    expect(group.customCellIndex).toBe(3);
    expect(group.name).toBe('Custom');
    expect(group.memberIds).toEqual([]);
  });

  it('stamps every POI the same way regardless of which type is driving it', () => {
    const map = new MapModel();
    const pois = [
      { id: 'p1', x: 0, y: 0, size: 20, poiType: 'A' },
      { id: 'p2', x: 100, y: 100, poiType: 'B' }, // point
    ];
    const group = generateZoneList(map, 7, pois, 'customCellIndex', 'Custom');
    expect(group.memberIds).toHaveLength(2);
    expect(map.zones).toHaveLength(1);
    expect(map.points).toHaveLength(1);
  });
});

describe('generateGlade', () => {
  it('with an empty POI list, still creates (or reuses) the glade group with zero members', () => {
    const map = new MapModel();
    const group = generateGlade(map, 3, []);
    expect(group).not.toBeNull();
    expect(group.gladeCellIndex).toBe(3);
    expect(group.memberIds).toEqual([]);
    expect(map.groups).toContain(group);
  });

  it('a size > 0 POI becomes a zone footprint, tagged with cellIndex and the poiType as kind', () => {
    const map = new MapModel();
    const pois = [{ id: 'p1', x: 100, y: 100, size: 40, poiType: 'BanditCamp' }];
    const group = generateGlade(map, 5, pois);

    expect(map.zones).toHaveLength(1);
    const zone = map.zones[0];
    expect(zone.kind).toBe('BanditCamp');
    expect(zone.cellIndex).toBe(5);
    expect(group.memberIds).toEqual([zone.id]);
    expect(map.points).toHaveLength(0);
  });

  it('a size 0 (or absent) POI becomes a plain point instead, still tagged and grouped', () => {
    const map = new MapModel();
    const pois = [{ id: 'p1', x: 10, y: 20, poiType: 'Shrine' }];
    const group = generateGlade(map, 2, pois);

    expect(map.points).toHaveLength(1);
    const point = map.points[0];
    expect(point.kind).toBe('Shrine');
    expect(point.x).toBe(10);
    expect(point.y).toBe(20);
    expect(point.cellIndex).toBe(2);
    expect(group.memberIds).toEqual([point.id]);
    expect(map.zones).toHaveLength(0);
  });

  it('template rides onto the generated shape\'s own name when given, for identifiability in the tree', () => {
    const map = new MapModel();
    generateGlade(map, 1, [{ id: 'p1', x: 0, y: 0, size: 30, poiType: 'BanditCamp', template: 'forest_bandit_camp_v2' }]);
    expect(map.zones[0].name).toBe('forest_bandit_camp_v2');
  });

  it('falls back to the poiType itself as the name when no template is given', () => {
    const map = new MapModel();
    generateGlade(map, 1, [{ id: 'p1', x: 0, y: 0, size: 30, poiType: 'BanditCamp' }]);
    expect(map.zones[0].name).toBe('BanditCamp');
  });

  it('defaults poiType to PointOfInterest when omitted', () => {
    const map = new MapModel();
    generateGlade(map, 1, [{ id: 'p1', x: 0, y: 0, size: 30 }]);
    expect(map.zones[0].kind).toBe(DEFAULT_POI_TYPE);
  });

  it('multiple POIs generate multiple shapes, all in the same group', () => {
    const map = new MapModel();
    const pois = [
      { id: 'p1', x: 0, y: 0, size: 20, poiType: 'A' },
      { id: 'p2', x: 100, y: 100, poiType: 'B' }, // point
      { id: 'p3', x: 200, y: 200, size: 50, poiType: 'C' },
    ];
    const group = generateGlade(map, 7, pois);
    expect(group.memberIds).toHaveLength(3);
    expect(map.zones).toHaveLength(2);
    expect(map.points).toHaveLength(1);
  });

  it('regeneration on the same cell reuses the same group id and fully replaces every generated shape', () => {
    const map = new MapModel();
    const first = generateGlade(map, 4, [{ id: 'p1', x: 0, y: 0, size: 20, poiType: 'A' }]);
    const firstZoneId = map.zones[0].id;

    const second = generateGlade(map, 4, [{ id: 'p2', x: 50, y: 50, poiType: 'B' }]);

    expect(second.id).toBe(first.id);
    expect(map.groups).toHaveLength(1);
    expect(map.zones).toHaveLength(0); // the old zone is gone
    expect(map.points).toHaveLength(1); // replaced by a fresh point
    expect(map.points[0].id).not.toBe(firstZoneId);
    expect(second.memberIds).toEqual([map.points[0].id]);
  });

  it('regenerating with an empty list clears every previously-generated member, leaving the (now-empty) group', () => {
    const map = new MapModel();
    const group = generateGlade(map, 4, [{ id: 'p1', x: 0, y: 0, size: 20, poiType: 'A' }]);
    expect(map.zones).toHaveLength(1);

    generateGlade(map, 4, []);
    expect(map.zones).toHaveLength(0);
    expect(map.groups).toHaveLength(1);
    expect(map.groups[0].id).toBe(group.id);
    expect(map.groups[0].memberIds).toEqual([]);
  });

  it('two different glade cells get two independent groups', () => {
    const map = new MapModel();
    const a = generateGlade(map, 1, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);
    const b = generateGlade(map, 2, [{ id: 'p2', x: 0, y: 0, poiType: 'B' }]);
    expect(a.id).not.toBe(b.id);
    expect(map.groups).toHaveLength(2);
  });
});

// Farmland/pasture/plain (this pass — see the map-editor world-layout-options brief) share generateGlade's
// exact behavior via the same generateZoneList body (see the shared-body describe block above), so these
// only need to check each type's OWN backref field/default name, plus one representative regeneration
// case each — not a full copy of every glade case above.
describe('generateFarmland', () => {
  it('tags the group with farmlandCellIndex and defaults its name to Farmland', () => {
    const map = new MapModel();
    const group = generateFarmland(map, 3, []);
    expect(group.farmlandCellIndex).toBe(3);
    expect(group.name).toBe('Farmland');
    expect(group.memberIds).toEqual([]);
  });

  it('stamps size>0/size-0 POIs into zones/points exactly like generateGlade', () => {
    const map = new MapModel();
    const pois = [
      { id: 'p1', x: 0, y: 0, size: 20, poiType: 'Silo' },
      { id: 'p2', x: 50, y: 50, poiType: 'Well' },
    ];
    const group = generateFarmland(map, 4, pois);
    expect(map.zones).toHaveLength(1);
    expect(map.points).toHaveLength(1);
    expect(group.memberIds).toHaveLength(2);
  });

  it('regeneration on the same cell reuses the group id and replaces every member', () => {
    const map = new MapModel();
    const first = generateFarmland(map, 4, [{ id: 'p1', x: 0, y: 0, size: 20, poiType: 'Silo' }]);
    const second = generateFarmland(map, 4, [{ id: 'p2', x: 50, y: 50, poiType: 'Well' }]);
    expect(second.id).toBe(first.id);
    expect(map.groups).toHaveLength(1);
    expect(map.zones).toHaveLength(0);
    expect(map.points).toHaveLength(1);
  });
});

describe('generatePasture', () => {
  it('tags the group with pastureCellIndex and defaults its name to Pasture', () => {
    const map = new MapModel();
    const group = generatePasture(map, 3, []);
    expect(group.pastureCellIndex).toBe(3);
    expect(group.name).toBe('Pasture');
    expect(group.memberIds).toEqual([]);
  });

  it('stamps size>0/size-0 POIs into zones/points exactly like generateGlade', () => {
    const map = new MapModel();
    const pois = [
      { id: 'p1', x: 0, y: 0, size: 20, poiType: 'Trough' },
      { id: 'p2', x: 50, y: 50, poiType: 'Gate' },
    ];
    const group = generatePasture(map, 4, pois);
    expect(map.zones).toHaveLength(1);
    expect(map.points).toHaveLength(1);
    expect(group.memberIds).toHaveLength(2);
  });

  it('regeneration on the same cell reuses the group id and replaces every member', () => {
    const map = new MapModel();
    const first = generatePasture(map, 4, [{ id: 'p1', x: 0, y: 0, size: 20, poiType: 'Trough' }]);
    const second = generatePasture(map, 4, [{ id: 'p2', x: 50, y: 50, poiType: 'Gate' }]);
    expect(second.id).toBe(first.id);
    expect(map.groups).toHaveLength(1);
    expect(map.zones).toHaveLength(0);
    expect(map.points).toHaveLength(1);
  });
});

describe('generatePlain', () => {
  it('tags the group with plainCellIndex and defaults its name to Plain', () => {
    const map = new MapModel();
    const group = generatePlain(map, 3, []);
    expect(group.plainCellIndex).toBe(3);
    expect(group.name).toBe('Plain');
    expect(group.memberIds).toEqual([]);
  });

  it('stamps size>0/size-0 POIs into zones/points exactly like generateGlade', () => {
    const map = new MapModel();
    const pois = [
      { id: 'p1', x: 0, y: 0, size: 20, poiType: 'Boulder' },
      { id: 'p2', x: 50, y: 50, poiType: 'Wildflowers' },
    ];
    const group = generatePlain(map, 4, pois);
    expect(map.zones).toHaveLength(1);
    expect(map.points).toHaveLength(1);
    expect(group.memberIds).toHaveLength(2);
  });

  it('regeneration on the same cell reuses the group id and replaces every member', () => {
    const map = new MapModel();
    const first = generatePlain(map, 4, [{ id: 'p1', x: 0, y: 0, size: 20, poiType: 'Boulder' }]);
    const second = generatePlain(map, 4, [{ id: 'p2', x: 50, y: 50, poiType: 'Wildflowers' }]);
    expect(second.id).toBe(first.id);
    expect(map.groups).toHaveLength(1);
    expect(map.zones).toHaveLength(0);
    expect(map.points).toHaveLength(1);
  });
});

describe('two different zone-list groups (any mix of types) never collide', () => {
  it('a glade cell and a farmland cell at different indexes get two independent groups', () => {
    const map = new MapModel();
    const a = generateGlade(map, 1, [{ id: 'p1', x: 0, y: 0, poiType: 'A' }]);
    const b = generateFarmland(map, 2, [{ id: 'p2', x: 0, y: 0, poiType: 'B' }]);
    expect(a.id).not.toBe(b.id);
    expect(map.groups).toHaveLength(2);
    expect(a.gladeCellIndex).toBe(1);
    expect(b.farmlandCellIndex).toBe(2);
  });
});
