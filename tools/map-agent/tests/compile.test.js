import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../lib/doc/MapDocument.js';
import { Territory } from '../lib/territory/Territory.js';
import { compileWorking, buildOutputs, territoryUsable } from '../lib/compile/compileWorking.js';
import { bakeByColor } from '../lib/compile/bakeByColor.js';
import { collectObstaclePolygons, unionPolygons, DEFAULT_BAKED_OBSTACLE_COLOR, MapModel } from '../lib/bridge/editorBridge.js';
import { withSeededIds } from '../lib/doc/ids.js';
import { AgentError } from '../lib/kernel/errors.js';
import { tempDir } from './helpers/tmp.js';
import { demoModel } from './helpers/models.js';
import path from 'node:path';

function setup(model = demoModel(), spec = 'rect:4000x4000') {
  const dir = path.join(tempDir(), 'demo');
  const doc = MapDocument.create(dir, { model });
  const territory = Territory.fromSpec(spec);
  territory.save(doc.paths.territory);
  return { doc, territory, dir };
}

describe('compileWorking (headless Save All)', () => {
  it('rect 4000x4000 + 2 obstacles: walkable outer bounds are exactly +-1990 and there are 2 holes', () => {
    const { doc, territory } = setup();
    const res = compileWorking({ doc, territory });
    const server = JSON.parse(res.serverText);
    expect(res.stats.walkable.polygons).toBe(1);
    expect(res.stats.walkable.holes).toBe(2);
    expect(res.stats.walkable.bounds).toEqual({ minX: -1990, minY: -1990, maxX: 1990, maxY: 1990 });
    const layers = server.features.map((f) => f.properties.layer);
    expect(layers.slice(0, 2)).toEqual(['walkable', 'obstacles']);
    expect(layers).toContain('zone');
    expect(layers).toContain('point');
    expect(layers.at(-1)).toBe('meta');
    expect(server.features.at(-1).properties).toMatchObject({ mapId: 'demo', name: 'Demo' });
  });

  it('writes both outputs, which parse; the client center is (0,0)', () => {
    const { doc, territory } = setup();
    const res = compileWorking({ doc, territory });
    expect(path.basename(res.serverPath)).toBe('demo.server.geojson');
    expect(path.basename(res.clientPath)).toBe('demo.client.json');
    const server = JSON.parse(fs.readFileSync(res.serverPath, 'utf8'));
    const client = JSON.parse(fs.readFileSync(res.clientPath, 'utf8'));
    expect(server.type).toBe('FeatureCollection');
    expect(client).toMatchObject({ mapId: 'demo', name: 'Demo', center: { x: 0, y: 0 } });
    expect(client.obstacles).toHaveLength(2);
    expect(client.bakedObstacles).toHaveLength(2);
    expect(client.ground).toHaveLength(0);
  });

  it('the client center follows an off-centre territory', () => {
    const { doc, territory } = setup(demoModel(), 'rect:4000x2000@500,-250');
    const res = compileWorking({ doc, territory });
    expect(JSON.parse(res.clientText).center).toEqual({ x: 500, y: -250 });
  });

  it('compiling twice yields byte-identical files and the second compile commits nothing', () => {
    const { doc, territory } = setup();
    const a = compileWorking({ doc, territory });
    const aServer = fs.readFileSync(a.serverPath);
    const aClient = fs.readFileSync(a.clientPath);
    const aMap = fs.readFileSync(doc.paths.map);
    const rev = doc.rev;
    expect(a.mapUpdated).toBe(true);
    const b = compileWorking({ doc, territory });
    expect(b.mapUpdated).toBe(false);
    expect(doc.rev).toBe(rev);
    expect(Buffer.compare(fs.readFileSync(b.serverPath), aServer)).toBe(0);
    expect(Buffer.compare(fs.readFileSync(b.clientPath), aClient)).toBe(0);
    expect(Buffer.compare(fs.readFileSync(doc.paths.map), aMap)).toBe(0);
  });

  it('two independent working copies of the same input compile to identical bytes', () => {
    const one = setup();
    const two = setup();
    const a = compileWorking({ doc: one.doc, territory: one.territory });
    const b = compileWorking({ doc: two.doc, territory: two.territory });
    expect(a.serverText).toBe(b.serverText);
    expect(a.clientText).toBe(b.clientText);
    expect(one.doc.text).toBe(two.doc.text);
  });

  it('stores the baked obstacles in map.json as a journaled step but leaves navMesh alone', () => {
    const { doc, territory } = setup();
    const before = doc.rev;
    compileWorking({ doc, territory });
    expect(doc.rev).toBe(before + 1);
    expect(doc.model.bakedObstacles).toHaveLength(2);
    expect(doc.model.navMesh).toEqual({ polygons: [] });
    expect(JSON.parse(fs.readFileSync(doc.paths.map, 'utf8')).bakedObstacles).toHaveLength(2);
    expect(doc.history().entries.some((e) => e.kind === 'commit' && e.label.startsWith('compile'))).toBe(true);
  });

  it('records the compile in meta.json (hash, fingerprint)', () => {
    const { doc, territory } = setup();
    compileWorking({ doc, territory, now: () => new Date('2026-02-03T04:05:06Z') });
    expect(doc.meta.compiled).toMatchObject({ rev: doc.rev, hash: doc.hash, fingerprint: territory.fingerprint, at: '2026-02-03T04:05:06.000Z' });
  });

  it('an empty territory is a hard error and writes nothing', () => {
    const { doc } = setup();
    const rev = doc.rev;
    for (const empty of [{ polygons: [] }, { polygons: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] }, undefined]) {
      let err;
      try {
        compileWorking({ doc, territory: empty });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(AgentError);
      expect(err.code).toBe('CMP-001');
    }
    expect(doc.rev).toBe(rev);
    expect(fs.existsSync(doc.paths.server)).toBe(false);
  });

  it('a walkable area that comes out empty (territory smaller than the padding) is a hard error', () => {
    const { doc, territory } = setup(demoModel({ padding: 10 }), 'rect:15x15');
    let err;
    try {
      compileWorking({ doc, territory });
    } catch (e) {
      err = e;
    }
    expect(err?.code).toBe('CMP-002');
    expect(fs.existsSync(doc.paths.server)).toBe(false);
  });

  it('compile never refuses because of content problems (shapes outside the territory, an obstacle on the spawn)', () => {
    const model = demoModel();
    withSeededIds('extra', () => {
      model.addRect({ centerX: 9000, centerY: 9000, width: 100, height: 100, rotationDeg: 0 });
      model.addRect({ centerX: 0, centerY: 1500, width: 100, height: 100, rotationDeg: 0 });
    });
    const { doc, territory } = setup(model);
    expect(() => compileWorking({ doc, territory })).not.toThrow();
  });

  it('write:false computes without writing out files', () => {
    const { doc, territory } = setup();
    const res = compileWorking({ doc, territory, write: false });
    expect(res.serverText.length).toBeGreaterThan(10);
    expect(fs.existsSync(res.serverPath)).toBe(false);
  });
});

describe('buildOutputs (pure compile for validation/preview)', () => {
  it('touches nothing: the model, the working copy and the disk stay as they were', () => {
    const { doc, territory } = setup();
    const before = doc.serialize();
    const rev = doc.rev;
    const built = buildOutputs(doc.model, territory.polygons);
    expect(doc.serialize()).toBe(before);
    expect(doc.model.bakedObstacles).toEqual([]);
    expect(doc.rev).toBe(rev);
    expect(fs.existsSync(doc.paths.server)).toBe(false);
    expect(built.baked).toHaveLength(2);
    expect(built.stats.walkable.bounds).toEqual({ minX: -1990, minY: -1990, maxX: 1990, maxY: 1990 });
  });

  it('produces exactly what compileWorking writes', () => {
    const { doc, territory } = setup();
    const built = buildOutputs(doc.model, territory.polygons);
    const res = compileWorking({ doc, territory });
    expect(res.serverText).toBe(built.serverText);
    expect(res.clientText).toBe(built.clientText);
    expect(res.stats).toEqual(built.stats);
  });

  it('refuses an empty territory (CMP-001) but reports an empty walkable area instead of throwing', () => {
    const { doc } = setup();
    expect(() => buildOutputs(doc.model, [])).toThrow(AgentError);
    const tiny = buildOutputs(doc.model, [[{ x: 0, y: 0 }, { x: 15, y: 0 }, { x: 15, y: 15 }, { x: 0, y: 15 }]]);
    expect(tiny.stats.walkable).toEqual({ polygons: 0, holes: 0, bounds: null });
  });

  it('territoryUsable accepts anything with a 3+ vertex polygon', () => {
    expect(territoryUsable({ polygons: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]] })).toBe(true);
    expect(territoryUsable({ polygons: [] })).toBe(false);
    expect(territoryUsable(null)).toBe(false);
  });

  it('a failed compile (CMP-002) leaves the in-memory model untouched', () => {
    const { doc, territory } = setup(demoModel(), 'rect:15x15');
    expect(() => compileWorking({ doc, territory })).toThrow(AgentError);
    expect(doc.model.bakedObstacles).toEqual([]);
  });
});

describe('bakeByColor', () => {
  function modelWithColors() {
    const model = new MapModel();
    withSeededIds('colors', () => {
      model.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#8A8A8A' });
      model.addRect({ centerX: 60, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#8a8a8a' }); // overlaps, same colour (case-insensitive)
      model.addRect({ centerX: 30, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // overlaps both, default colour
      model.addRect({ centerX: 500, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#112233' });
      model.addPolygon([{ x: 900, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 100 }, { x: 900, y: 100 }]); // default colour, separate
    });
    return model;
  }

  it('unions once per colour group: default colour first, then the other colours sorted', () => {
    const baked = bakeByColor(modelWithColors());
    expect(baked.map((b) => b.color)).toEqual(['#5a463a', '#5a463a', '#112233', '#8a8a8a']);
    for (const b of baked) {
      expect(Object.keys(b)).toEqual(['id', 'name', 'points', 'holes', 'color']);
      expect(b.name).toBe('');
      expect(b.points.length).toBeGreaterThanOrEqual(3);
    }
    // the two overlapping grey rects merge into one polygon
    expect(baked.filter((b) => b.color === '#8a8a8a')).toHaveLength(1);
  });

  it('colours that only differ in spelling (#fff / #FFFFFF / " #ffffff ") are ONE group, emitted in the canonical spelling', () => {
    const model = new MapModel();
    withSeededIds('spelling', () => {
      model.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#fff' });
      model.addRect({ centerX: 60, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#FFFFFF' });
      model.addRect({ centerX: 120, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: ' #ffffff ' });
    });
    const baked = bakeByColor(model);
    expect(baked).toHaveLength(1);
    expect(baked[0].color).toBe('#ffffff');
  });

  it('is deterministic, and the colour-group order does not depend on the order of the source arrays', () => {
    const a = modelWithColors();
    const b = modelWithColors();
    b.obstacleRects.reverse();
    expect(bakeByColor(a)).toEqual(bakeByColor(modelWithColors()));
    expect(bakeByColor(b).map((x) => x.color)).toEqual(bakeByColor(a).map((x) => x.color));
  });

  it('ids are content-addressed UUID-shaped strings, unique per polygon', () => {
    const baked = bakeByColor(modelWithColors());
    const ids = baked.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('for a single-colour map equals what the core bakeObstacles builds (union of the collected obstacle polygons) apart from ids', () => {
    const model = demoModel();
    const ours = bakeByColor(model).map(({ id, ...rest }) => rest);
    const core = unionPolygons(collectObstaclePolygons(model)).map((ex) => ({ name: '', points: ex.points, holes: ex.holes, color: DEFAULT_BAKED_OBSTACLE_COLOR }));
    expect(ours).toEqual(core);
  });

  it('a ring of walls bakes into one polygon with a hole', () => {
    const model = new MapModel();
    withSeededIds('ring', () => {
      model.addRect({ centerX: 0, centerY: -100, width: 300, height: 20, rotationDeg: 0, color: '#555560' });
      model.addRect({ centerX: 0, centerY: 100, width: 300, height: 20, rotationDeg: 0, color: '#555560' });
      model.addRect({ centerX: -150, centerY: 0, width: 20, height: 220, rotationDeg: 0, color: '#555560' });
      model.addRect({ centerX: 150, centerY: 0, width: 20, height: 220, rotationDeg: 0, color: '#555560' });
    });
    const baked = bakeByColor(model);
    expect(baked).toHaveLength(1);
    expect(baked[0].holes).toHaveLength(1);
    expect(baked[0].color).toBe('#555560');
  });

  it('grid walls take the grid colour', () => {
    const model = new MapModel();
    withSeededIds('grid', () => {
      const g = model.addGrid({ centerX: 0, centerY: 0, width: 100, height: 100, color: '#774433' }, 50);
      g.walls = [true, false, false, false];
    });
    const baked = bakeByColor(model);
    expect(baked.map((b) => b.color)).toEqual(['#774433']);
  });
});
