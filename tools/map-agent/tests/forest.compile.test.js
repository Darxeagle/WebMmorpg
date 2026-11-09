// Forest compile (piece P1): an obstacle polygon labelled kind "Forest" is not baked and not in the client `obstacles`, comes out as the client file's `forests`,
// and keeps blocking: the server file is the same as for any other obstacle. The editor core owns the rules (map-editor/tests/forest.test.js); this file pins that the
// toolkit's compile path (bakeByColor, buildOutputs, compileWorking, the stale check) follows them.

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
import { MapModel, FOREST_KIND, isForest } from '../lib/bridge/editorBridge.js';
import { tempDir } from './helpers/tmp.js';

const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const territory = Territory.fromSpec('rect:4000x4000');
const inside = (ex, x, y) => pointInEx(ex, { x, y }) >= 0;

/** A wall at (-1000,-1000) and a forest at (500..800, 500..800); `kind` is the label of the second polygon. */
function mapWith(kind, extra = {}) {
  const model = new MapModel();
  model.mapId = 'wood';
  model.name = 'Wood';
  withSeededIds(`forest-${kind}`, () => {
    model.addRect({ centerX: -1000, centerY: -1000, width: 200, height: 200, rotationDeg: 0, color: '#7b7468' });
    const p = model.addPolygon(sq(500, 500, 300));
    Object.assign(p, { kind, color: '#2b4725', ...extra });
    model.addPoint({ x: 0, y: 1500 }, 'Spawn', 'Spawn');
  });
  return model;
}

describe('bakeByColor leaves the forests out', () => {
  it('a Forest polygon is not baked, a Thicket one is', () => {
    expect(bakeByColor(mapWith('Thicket')).map((b) => b.color)).toEqual(['#2b4725', '#7b7468'].sort());
    const baked = bakeByColor(mapWith(FOREST_KIND));
    expect(baked).toHaveLength(1);
    expect(baked[0].color).toBe('#7b7468');
  });

  it('a forest does not merge with the wall it overlaps', () => {
    const model = new MapModel();
    model.addPolygon(sq(0, 0, 100));
    const f = model.addPolygon(sq(50, 0, 100));
    f.kind = FOREST_KIND;
    const baked = bakeByColor(model);
    expect(baked).toHaveLength(1);
    expect(Math.max(...baked[0].points.map((p) => p.x))).toBe(100);
  });

  it('the label is the editor core\'s: the bridge predicate agrees with it', () => {
    expect(FOREST_KIND).toBe('Forest');
    expect(isForest(mapWith(FOREST_KIND).obstaclePolygons[0])).toBe(true);
    expect(isForest(mapWith('forest').obstaclePolygons[0])).toBe(false);
  });
});

describe('buildOutputs with a forest', () => {
  it('client file: not in obstacles, not baked, present in forests with its colour; stats count it', () => {
    const built = buildOutputs(mapWith(FOREST_KIND), territory.polygons);
    const { client } = built;
    expect(client.obstacles).toHaveLength(1); // the wall
    expect(client.bakedObstacles).toHaveLength(1);
    expect(client.bakedObstacles[0].color).toBe('#7b7468');
    expect(client.forests).toEqual([{ points: expect.any(Array), color: '#2b4725' }]);
    expect(Object.keys(client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'forests']);
    expect(built.stats.forests).toBe(1);
    expect(built.stats.obstacles).toBe(1);
  });

  it('the forest still blocks: it is in the sight union and carves the navmesh (movement), like a Thicket', () => {
    const built = buildOutputs(mapWith(FOREST_KIND), territory.polygons);
    expect(inside(built.obstacleEx, 650, 650)).toBe(true);
    expect(inside(built.walkableEx, 650, 650)).toBe(false);
    expect(inside(built.walkableEx, 650, 820)).toBe(false); // the padding around it
    expect(inside(built.walkableEx, 650, 1000)).toBe(true);
  });

  it('relabelling Thicket to Forest leaves the server file byte-identical and changes the client file only in obstacles, bakedObstacles and forests', () => {
    const before = buildOutputs(mapWith('Thicket'), territory.polygons);
    const after = buildOutputs(mapWith(FOREST_KIND), territory.polygons);
    expect(after.serverText).toBe(before.serverText);
    const { obstacles, bakedObstacles, forests, ...rest } = after.client;
    const { obstacles: o0, bakedObstacles: b0, ...rest0 } = before.client;
    expect(rest).toEqual(rest0);
    expect(forests).toHaveLength(1);
    expect(obstacles).toHaveLength(o0.length - 1);
    expect(bakedObstacles).toHaveLength(b0.length - 1);
  });

  it('flags on a forest follow the one rule, no special case (D7): a passable forest leaves the navmesh set only', () => {
    const built = buildOutputs(mapWith(FOREST_KIND, { passable: true }), territory.polygons);
    expect(inside(built.walkableEx, 650, 650)).toBe(true); // walkable now
    expect(inside(built.obstacleEx, 650, 650)).toBe(true); // still blocks sight
    expect(built.client.forests).toHaveLength(1); // still drawn
    const through = buildOutputs(mapWith(FOREST_KIND, { shootThrough: true }), territory.polygons);
    expect(inside(through.walkableEx, 650, 650)).toBe(false);
    expect(inside(through.obstacleEx, 650, 650)).toBe(false);
  });

  it('an invisible forest is not in forests (nor in obstacles or the baked set) but still blocks in the server file', () => {
    const built = buildOutputs(mapWith(FOREST_KIND, { invisible: true }), territory.polygons);
    expect('forests' in built.client).toBe(false);
    expect(built.client.obstacles).toHaveLength(1);
    expect(built.client.bakedObstacles).toHaveLength(1);
    expect(inside(built.obstacleEx, 650, 650)).toBe(true);
    expect(inside(built.walkableEx, 650, 650)).toBe(false);
    expect(built.serverText).toBe(buildOutputs(mapWith('Thicket', { invisible: true }), territory.polygons).serverText);
  });

  it('a map without a forest compiles with no `forests` key and a zero count', () => {
    const built = buildOutputs(mapWith('Thicket'), territory.polygons);
    expect('forests' in built.client).toBe(false);
    expect(built.clientText).not.toContain('"forests"');
    expect(built.stats.forests).toBe(0);
  });

  it('a rect labelled Forest is an ordinary wall', () => {
    const model = new MapModel();
    const r = model.addRect({ centerX: 0, centerY: 0, width: 200, height: 200, rotationDeg: 0 });
    r.kind = FOREST_KIND;
    const built = buildOutputs(model, territory.polygons);
    expect('forests' in built.client).toBe(false);
    expect(built.client.obstacles).toHaveLength(1);
    expect(built.client.bakedObstacles).toHaveLength(1);
  });

  it('overlapping forests merge into one piece that takes the colour of the larger one', () => {
    const model = new MapModel();
    withSeededIds('merge', () => {
      Object.assign(model.addPolygon(sq(0, 0, 100)), { kind: FOREST_KIND, color: '#111111' });
      Object.assign(model.addPolygon(sq(60, 0, 200)), { kind: FOREST_KIND, color: '#222222' });
    });
    const { forests } = buildOutputs(model, territory.polygons).client;
    expect(forests).toHaveLength(1);
    expect(forests[0].color).toBe('#222222');
  });
});

describe('saved bake and compile', () => {
  it('a bake saved before the relabel is stale (it still holds the forest); a compile refreshes it', () => {
    const model = mapWith('Thicket');
    model.bakedObstacles = bakeByColor(model);
    expect(checkBakedStale(model, bakeByColor(model)).stale).toBe(false);
    model.obstaclePolygons[0].kind = FOREST_KIND;
    const res = checkBakedStale(model, bakeByColor(model));
    expect(res.stale).toBe(true);
    expect(res.reason).toBe('differs');
    expect(modelBakeStale(model, null)).toBe(true);
    model.bakedObstacles = bakeByColor(model);
    expect(modelBakeStale(model, null)).toBe(false);
  });

  it('compileWorking writes `forests` into the client file, stores a bake without the forest, and compiling twice gives the same bytes', () => {
    const dir = path.join(tempDir(), 'wood');
    const doc = MapDocument.create(dir, { model: mapWith(FOREST_KIND) });
    territory.save(doc.paths.territory);
    const a = compileWorking({ doc, territory });
    const client = JSON.parse(fs.readFileSync(a.clientPath, 'utf8'));
    expect(client.forests).toHaveLength(1);
    expect(doc.model.bakedObstacles).toHaveLength(1);
    expect(a.stats.forests).toBe(1);
    const serverBytes = fs.readFileSync(a.serverPath);
    const clientBytes = fs.readFileSync(a.clientPath);
    const b = compileWorking({ doc, territory });
    expect(b.mapUpdated).toBe(false);
    expect(Buffer.compare(fs.readFileSync(b.serverPath), serverBytes)).toBe(0);
    expect(Buffer.compare(fs.readFileSync(b.clientPath), clientBytes)).toBe(0);
  });
});
