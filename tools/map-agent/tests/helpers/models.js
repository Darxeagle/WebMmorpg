// Builders for small deterministic maps used across tests.

import { MapModel } from '../../lib/bridge/editorBridge.js';
import { withSeededIds } from '../../lib/doc/ids.js';

/**
 * A MapModel with two well separated obstacles inside a 4000x4000 rect territory centred on 0,0 (so that
 * the walkable area has exactly 2 holes), a spawn point and a zone. Ids are seeded, so it is byte-stable.
 */
export function demoModel({ mapId = 'demo', padding = 10 } = {}) {
  const model = new MapModel();
  model.mapId = mapId;
  model.name = 'Demo';
  model.navMeshPadding = padding;
  withSeededIds('demo-model', () => {
    model.addRect({ centerX: -500, centerY: 0, width: 200, height: 200, rotationDeg: 0 });
    model.addRect({ centerX: 800, centerY: 600, width: 300, height: 100, rotationDeg: 15 });
    model.addPoint({ x: 0, y: 1500 }, 'Spawn', 'Spawn');
    model.addZone([{ x: -300, y: -300 }, { x: 300, y: -300 }, { x: 300, y: -100 }, { x: -300, y: -100 }], 'Camp A', 'Camp');
  });
  return model;
}
