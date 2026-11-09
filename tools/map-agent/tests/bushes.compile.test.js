// Bushes compile (piece P1c): an obstacle polygon labelled kind "Bushes" is not baked and not in the client `obstacles`, comes out as the client file's `bushes` (the second
// vegetation key, after `forests`), and because the op stores passable + shootThrough on it, the server file leaves it walkable and see-through. The editor core owns the rules
// (map-editor/tests/vegetation.test.js); this file pins that the toolkit's compile path (bakeByColor, buildOutputs, compileWorking, the stale check) follows them.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../lib/doc/MapDocument.js';
import { Territory } from '../lib/territory/Territory.js';
import { compileWorking, buildOutputs } from '../lib/compile/compileWorking.js';
import { bakeByColor } from '../lib/compile/bakeByColor.js';
import { checkBakedStale, modelBakeStale } from '../lib/compile/stale.js';
import { pointInEx } from '../lib/geom/region.js';
import { withSeededIds } from '../lib/doc/ids.js';
import { MapModel, BUSHES_KIND, FOREST_KIND, isBushes, isVegetation } from '../lib/bridge/editorBridge.js';
import { tempDir } from './helpers/tmp.js';

const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const territory = Territory.fromSpec('rect:4000x4000');
const inside = (ex, x, y) => pointInEx(ex, { x, y }) >= 0;
const FLAGS = { passable: true, shootThrough: true };

/** A wall at (-1000,-1000) and a polygon at (500..800, 500..800); `kind` is its label, `extra` its other fields (the flags a thicket op stores by default). */
function mapWith(kind, extra = FLAGS) {
  const model = new MapModel();
  model.mapId = 'meadow';
  model.name = 'Meadow';
  withSeededIds(`bushes-${kind}`, () => {
    model.addRect({ centerX: -1000, centerY: -1000, width: 200, height: 200, rotationDeg: 0, color: '#7b7468' });
    const p = model.addPolygon(sq(500, 500, 300));
    Object.assign(p, { kind, color: '#4b6b35', ...extra });
    model.addPoint({ x: 0, y: 1500 }, 'Spawn', 'Spawn');
  });
  return model;
}

describe('bakeByColor leaves the bushes out', () => {
  it('a Bushes polygon is not baked, a Thicket one is', () => {
    expect(bakeByColor(mapWith('Thicket')).map((b) => b.color)).toEqual(['#4b6b35', '#7b7468'].sort());
    const baked = bakeByColor(mapWith(BUSHES_KIND));
    expect(baked).toHaveLength(1);
    expect(baked[0].color).toBe('#7b7468');
  });

  it('a thicket does not merge with the wall it overlaps', () => {
    const model = new MapModel();
    model.addPolygon(sq(0, 0, 100));
    Object.assign(model.addPolygon(sq(50, 0, 100)), { kind: BUSHES_KIND, ...FLAGS });
    const baked = bakeByColor(model);
    expect(baked).toHaveLength(1);
    expect(Math.max(...baked[0].points.map((p) => p.x))).toBe(100);
  });

  it('the label is the editor core\'s: the bridge predicates agree with it', () => {
    expect(BUSHES_KIND).toBe('Bushes');
    expect(isBushes(mapWith(BUSHES_KIND).obstaclePolygons[0])).toBe(true);
    expect(isBushes(mapWith('bushes').obstaclePolygons[0])).toBe(false);
    expect(isVegetation(mapWith(BUSHES_KIND).obstaclePolygons[0])).toBe(true);
    expect(isVegetation(mapWith(FOREST_KIND).obstaclePolygons[0])).toBe(true);
  });
});

describe('buildOutputs with bushes', () => {
  it('client file: not in obstacles, not baked, present in bushes with its colour; stats count it', () => {
    const built = buildOutputs(mapWith(BUSHES_KIND), territory.polygons);
    const { client } = built;
    expect(client.obstacles).toHaveLength(1); // the wall
    expect(client.bakedObstacles).toHaveLength(1);
    expect(client.bakedObstacles[0].color).toBe('#7b7468');
    expect(client.bushes).toEqual([{ points: expect.any(Array), color: '#4b6b35' }]);
    expect(Object.keys(client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'bushes']);
    expect(built.stats.bushes).toBe(1);
    expect(built.stats.forests).toBe(0);
    expect(built.stats.obstacles).toBe(1);
  });

  it('the thicket blocks nothing: it is not in the sight union and does not carve the navmesh', () => {
    const built = buildOutputs(mapWith(BUSHES_KIND), territory.polygons);
    expect(inside(built.obstacleEx, 650, 650)).toBe(false); // see-through
    expect(inside(built.walkableEx, 650, 650)).toBe(true); // walkable, right in the middle
    expect(inside(built.walkableEx, 510, 510)).toBe(true); // and up to its edge
    expect(inside(built.obstacleEx, -1000, -1000)).toBe(true); // the wall is still there
  });

  it('the server file leaves the bushes out: it is byte-identical to the one of a map without the thicket', () => {
    const withBushes = buildOutputs(mapWith(BUSHES_KIND), territory.polygons);
    const without = buildOutputs((() => {
      const m = mapWith(BUSHES_KIND);
      m.obstaclePolygons.length = 0;
      return m;
    })(), territory.polygons);
    expect(withBushes.serverText).toBe(without.serverText);
  });

  it('without the flags the same polygon blocks like any obstacle (the label alone changes nothing on the server)', () => {
    const built = buildOutputs(mapWith(BUSHES_KIND, {}), territory.polygons);
    expect(inside(built.obstacleEx, 650, 650)).toBe(true);
    expect(inside(built.walkableEx, 650, 650)).toBe(false);
    expect(built.client.bushes).toHaveLength(1); // still drawn as bushes
    expect(built.serverText).toBe(buildOutputs(mapWith('Thicket', {}), territory.polygons).serverText);
  });

  it('relabelling a flagged Thicket to Bushes leaves the server file byte-identical and changes the client file only in obstacles, bakedObstacles and bushes', () => {
    const before = buildOutputs(mapWith('Thicket'), territory.polygons);
    const after = buildOutputs(mapWith(BUSHES_KIND), territory.polygons);
    expect(after.serverText).toBe(before.serverText);
    const { obstacles, bakedObstacles, bushes, ...rest } = after.client;
    const { obstacles: o0, bakedObstacles: b0, ...rest0 } = before.client;
    expect(rest).toEqual(rest0);
    expect(bushes).toHaveLength(1);
    expect(obstacles).toHaveLength(o0.length - 1);
    expect(bakedObstacles).toHaveLength(b0.length - 1);
  });

  it('an invisible Bushes is not in bushes (nor in obstacles or the baked set)', () => {
    const built = buildOutputs(mapWith(BUSHES_KIND, { ...FLAGS, invisible: true }), territory.polygons);
    expect('bushes' in built.client).toBe(false);
    expect(built.client.obstacles).toHaveLength(1);
    expect(built.client.bakedObstacles).toHaveLength(1);
  });

  it('a map without bushes compiles with no `bushes` key and a zero count (a forest map gains nothing)', () => {
    const built = buildOutputs(mapWith('Thicket'), territory.polygons);
    expect('bushes' in built.client).toBe(false);
    expect(built.clientText).not.toContain('"bushes"');
    expect(built.stats.bushes).toBe(0);
    const wood = buildOutputs(mapWith(FOREST_KIND, {}), territory.polygons);
    expect(Object.keys(wood.client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'forests']);
  });

  it('a rect labelled Bushes is an ordinary wall', () => {
    const model = new MapModel();
    const r = model.addRect({ centerX: 0, centerY: 0, width: 200, height: 200, rotationDeg: 0 });
    r.kind = BUSHES_KIND;
    const built = buildOutputs(model, territory.polygons);
    expect('bushes' in built.client).toBe(false);
    expect(built.client.obstacles).toHaveLength(1);
    expect(built.client.bakedObstacles).toHaveLength(1);
  });

  it('a forest and a thicket that overlap stay in their own keys, in the order forests, bushes', () => {
    const model = new MapModel();
    withSeededIds('both', () => {
      Object.assign(model.addPolygon(sq(0, 0, 300)), { kind: FOREST_KIND, color: '#111111' });
      Object.assign(model.addPolygon(sq(200, 200, 300)), { kind: BUSHES_KIND, color: '#222222', ...FLAGS });
    });
    const built = buildOutputs(model, territory.polygons);
    expect(Object.keys(built.client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'forests', 'bushes']);
    expect(built.client.forests.map((f) => f.color)).toEqual(['#111111']);
    expect(built.client.bushes.map((f) => f.color)).toEqual(['#222222']);
    expect([built.stats.forests, built.stats.bushes]).toEqual([1, 1]);
    expect(inside(built.obstacleEx, 100, 100)).toBe(true); // the forest blocks
    expect(inside(built.obstacleEx, 400, 400)).toBe(false); // the thicket beyond it does not
  });

  it('overlapping thickets merge into one piece that takes the colour of the larger one', () => {
    const model = new MapModel();
    withSeededIds('merge', () => {
      Object.assign(model.addPolygon(sq(0, 0, 100)), { kind: BUSHES_KIND, color: '#111111', ...FLAGS });
      Object.assign(model.addPolygon(sq(60, 0, 200)), { kind: BUSHES_KIND, color: '#222222', ...FLAGS });
    });
    const { bushes } = buildOutputs(model, territory.polygons).client;
    expect(bushes).toHaveLength(1);
    expect(bushes[0].color).toBe('#222222');
  });
});

describe('saved bake and compile', () => {
  it('a bake saved before the relabel is stale (it still holds the thicket); a compile refreshes it', () => {
    const model = mapWith('Thicket');
    model.bakedObstacles = bakeByColor(model);
    expect(checkBakedStale(model, bakeByColor(model)).stale).toBe(false);
    model.obstaclePolygons[0].kind = BUSHES_KIND;
    const res = checkBakedStale(model, bakeByColor(model));
    expect(res.stale).toBe(true);
    expect(res.reason).toBe('differs');
    expect(modelBakeStale(model, null)).toBe(true);
    model.bakedObstacles = bakeByColor(model);
    expect(modelBakeStale(model, null)).toBe(false);
  });

  it('compileWorking writes `bushes` into the client file, stores a bake without the thicket, and compiling twice gives the same bytes', () => {
    const dir = path.join(tempDir(), 'meadow');
    const doc = MapDocument.create(dir, { model: mapWith(BUSHES_KIND) });
    territory.save(doc.paths.territory);
    const a = compileWorking({ doc, territory });
    const client = JSON.parse(fs.readFileSync(a.clientPath, 'utf8'));
    expect(client.bushes).toHaveLength(1);
    expect(doc.model.bakedObstacles).toHaveLength(1);
    expect(a.stats.bushes).toBe(1);
    const serverBytes = fs.readFileSync(a.serverPath);
    const clientBytes = fs.readFileSync(a.clientPath);
    const b = compileWorking({ doc, territory });
    expect(b.mapUpdated).toBe(false);
    expect(Buffer.compare(fs.readFileSync(b.serverPath), serverBytes)).toBe(0);
    expect(Buffer.compare(fs.readFileSync(b.clientPath), clientBytes)).toBe(0);
  });
});
