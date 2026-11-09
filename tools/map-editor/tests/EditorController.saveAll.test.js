// @vitest-environment happy-dom
//
// Save & Bake (EditorController._onSaveAll): the compiled files are written from the model AFTER it has been re-baked. client.json copies
// map.bakedObstacles (compileClientMap), so baking after compiling would publish the previous save's bake (an empty list on the first save).
// The controller's constructor needs the whole editor DOM, so the method runs on a bare object that has only the fields it reads.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/io/MapIO.js', () => ({
  MapIO: { save: vi.fn(), saveCompiled: vi.fn(), saveClientCompiled: vi.fn() },
}));

import { EditorController } from '../src/controller/EditorController.js';
import { MapIO } from '../src/io/MapIO.js';
import { MapModel } from '../src/model/MapModel.js';
import { testRegistry, territorySquare } from './decorFixtures.js';

function controllerFor(map, { decorRegistry = null } = {}) {
  return Object.assign(Object.create(EditorController.prototype), {
    map,
    decorRegistry,
    decorRegistryError: null,
    locationsController: { assignedCellPolygons: () => [territorySquare(1000)] },
    render: vi.fn(),
  });
}

// What compileClientMap makes of a baked polygon: the editor-only id/name are dropped.
const clientShape = (baked) => baked.map((b) => ({ points: b.points, holes: b.holes ?? [], color: b.color }));

function mapWithOneRect() {
  const map = new MapModel();
  map.mapId = 'save_all_map';
  map.addRect({ centerX: 0, centerY: 0, width: 100, height: 60, rotationDeg: 0 });
  return map;
}

describe('EditorController._onSaveAll', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.alert = vi.fn();
  });
  afterEach(() => {
    delete globalThis.alert;
  });

  it('writes a client.json whose bakedObstacles are the FRESH bake, not the previous save', () => {
    const map = mapWithOneRect();
    expect(map.bakedObstacles).toEqual([]); // nothing baked yet: the first save is the dangerous one
    controllerFor(map)._onSaveAll(10);

    expect(map.bakedObstacles.length).toBe(1);
    const client = MapIO.saveClientCompiled.mock.calls[0][1];
    expect(client.bakedObstacles).toEqual(clientShape(map.bakedObstacles));
    // the raw editor file, written by MapIO.save from the same model, carries the same bake
    expect(MapIO.save).toHaveBeenCalledWith(map);
    expect(MapIO.save.mock.calls[0][0].bakedObstacles).toBe(map.bakedObstacles);
  });

  it('a second save after an edit again publishes the bake of the edited map', () => {
    const map = mapWithOneRect();
    const ctl = controllerFor(map);
    ctl._onSaveAll(10);
    map.addRect({ centerX: 400, centerY: 0, width: 100, height: 60, rotationDeg: 0 });
    ctl._onSaveAll(10);

    const second = MapIO.saveClientCompiled.mock.calls[1][1];
    expect(second.bakedObstacles.length).toBe(2);
    expect(second.bakedObstacles).toEqual(clientShape(map.bakedObstacles));
  });

  it('with decor and its registry the server and client files are written too', () => {
    const map = mapWithOneRect();
    map.addDecor('haystack', { x: 300, y: 300 });
    const registry = testRegistry();
    controllerFor(map, { decorRegistry: registry })._onSaveAll(10);

    expect(MapIO.saveCompiled).toHaveBeenCalledTimes(1);
    const client = MapIO.saveClientCompiled.mock.calls[0][1];
    expect(client.decor).toEqual([{ type: 'haystack', x: 300, y: 300 }]);
    expect(client.bakedObstacles).toEqual(clientShape(map.bakedObstacles));
  });

  it('a map with decor but no registry writes nothing and says why', () => {
    const map = mapWithOneRect();
    map.addDecor('haystack', { x: 300, y: 300 });
    controllerFor(map, { decorRegistry: null })._onSaveAll(10);

    expect(globalThis.alert).toHaveBeenCalledTimes(1);
    expect(MapIO.save).not.toHaveBeenCalled();
    expect(MapIO.saveCompiled).not.toHaveBeenCalled();
    expect(MapIO.saveClientCompiled).not.toHaveBeenCalled();
  });
});
