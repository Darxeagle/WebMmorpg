// Decor in the compile: the registry is part of the bake (CMP-003 when it is missing or lacks a type, the bake key follows its footprints), the movement and the
// sight set are built from the effective flags, the client file gets the decor array, and a map without decor is untouched.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { Territory } from '../../lib/territory/Territory.js';
import { compileWorking, buildOutputs, buildOutputsCached, buildStats, clearBuildCache, peekBuilt } from '../../lib/compile/compileWorking.js';
import { MapModel } from '../../lib/bridge/editorBridge.js';
import { AgentError } from '../../lib/kernel/errors.js';
import { clearDecorCache, registryKey } from '../../lib/decor/registry.js';
import { pointInEx } from '../../lib/geom/region.js';
import { tempDir } from '../helpers/tmp.js';
import { demoModel } from '../helpers/models.js';
import { decorJson, fixtureDecor, writeDecorRegistry, decorObject } from '../helpers/decorRegistry.js';
import { makeCli } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';

const territory = Territory.fromSpec('rect:4000x4000');
const reg = fixtureDecor();

function withDecor(...objects) {
  const model = demoModel();
  model.decor.push(...objects);
  return model;
}
const layer = (built, name) => built.server.features.find((f) => f.properties.layer === name);
const inLayer = (built, name, p) => layer(built, name).geometry.coordinates.some((poly) => pointInEx([{ points: poly[0].map(([x, y]) => ({ x, y })), holes: poly.slice(1).map((r) => r.map(([x, y]) => ({ x, y }))) }], p) >= 0);

beforeEach(() => {
  clearBuildCache();
  clearDecorCache();
});

describe('what a decor object does to the compiled map', () => {
  it('a solid prop is a hole in the navmesh AND in the sight layer; a signpost only in the navmesh; a bush in neither', () => {
    const model = withDecor(decorObject('haystack', 1000, 1000), decorObject('signpost', -1000, 1000), decorObject('bush', 1000, -1000));
    const built = buildOutputs(model, territory.polygons, reg);
    // the demo map's own obstacles are elsewhere: probe the three spots
    for (const [p, nav, sight] of [[{ x: 1000, y: 1000 }, false, true], [{ x: -1000, y: 1000 }, false, false], [{ x: 1000, y: -1000 }, true, false]]) {
      expect(pointInEx(built.walkableEx, p) >= 0, `walkable at ${p.x},${p.y}`).toBe(nav);
      expect(pointInEx(built.obstacleEx, p) >= 0, `sight at ${p.x},${p.y}`).toBe(sight);
    }
    expect(inLayer(built, 'obstacles', { x: 1000, y: 1000 })).toBe(true);
    expect(built.stats.decor).toBe(3);
  });

  it('the instance flags override the type, scale grows the footprint', () => {
    const model = withDecor(
      decorObject('haystack', 1000, 1000, { passable: true }), // walk-through: no navmesh hole, still blocks shots
      decorObject('bush', -1000, -1000, { passable: false, shootThrough: false }), // made solid
      decorObject('hay_bales', 0, 1500, { scale: 1.6 }), // 58 x 42 becomes 92.8 x 67.2
    );
    const built = buildOutputs(model, territory.polygons, reg);
    expect(pointInEx(built.walkableEx, { x: 1000, y: 1000 }) >= 0).toBe(true);
    expect(pointInEx(built.obstacleEx, { x: 1000, y: 1000 }) >= 0).toBe(true);
    expect(pointInEx(built.walkableEx, { x: -1000, y: -1000 }) >= 0).toBe(false);
    // half width 58 * 1.6 / 2 = 46.4, and the navmesh keeps the padding (10) clear of it: blocked up to 56.4 from the foot point, free beyond
    expect(pointInEx(built.walkableEx, { x: 50, y: 1500 }) >= 0).toBe(false);
    expect(pointInEx(built.walkableEx, { x: 62, y: 1500 }) >= 0).toBe(true);
  });

  it('a map without decor compiles exactly as before, with or without a registry', () => {
    const a = buildOutputs(demoModel(), territory.polygons);
    const b = buildOutputs(demoModel(), territory.polygons, reg);
    const c = buildOutputs(demoModel(), territory.polygons, path.join(tempDir(), 'no-such-registry.json')); // never read
    expect(b.serverText).toBe(a.serverText);
    expect(b.clientText).toBe(a.clientText);
    expect(c.serverText).toBe(a.serverText);
    expect('decor' in a.client).toBe(false);
    expect(a.stats.decor).toBe(0);
  });
});

describe('the client file', () => {
  it('gets decor: type, x, y, then color, scale, flip when set; no ids, no flags, no names', () => {
    const model = withDecor(decorObject('haystack', 10, 20, { color: '#b78c52', scale: 1.2, flip: true, name: 'Big', passable: true }), decorObject('bush', 30, 40));
    const built = buildOutputs(model, territory.polygons, reg);
    expect(built.client.decor).toEqual([{ type: 'haystack', x: 10, y: 20, color: '#b78c52', scale: 1.2, flip: true }, { type: 'bush', x: 30, y: 40 }]);
    expect(Object.keys(built.client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'decor']);
    // footprints are not drawn as walls
    expect(built.client.obstacles).toHaveLength(demoModel().obstacleRects.length + demoModel().obstaclePolygons.length);
    expect(built.baked.length).toBe(buildOutputs(demoModel(), territory.polygons).baked.length);
  });
});

describe('the registry is required, and loud when it is not there', () => {
  it('no registry for a map with decor: CMP-003 naming the registry and how to give one', () => {
    const model = withDecor(decorObject('bush', 0, 0));
    let err;
    try {
      buildOutputs(model, territory.polygons, path.join(tempDir(), 'none.json'));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AgentError);
    expect(err.code).toBe('CMP-003');
    expect(err.message).toMatch(/decor registry .* does not exist/);
    expect(err.hint).toContain('MAP_AGENT_DECOR');
  });

  it('an unknown type: CMP-003 naming the object and the type', () => {
    const model = withDecor(decorObject('oak', 0, 0));
    expect(() => buildOutputs(model, territory.polygons, reg)).toThrow(/"oak".*not in the decor registry/);
    try {
      buildOutputs(model, territory.polygons, reg);
    } catch (e) {
      expect(e.code).toBe('CMP-003');
      expect(e.hint).toContain('query <map> decor');
    }
  });

  it('a registry that is not valid is CMP-003 too, never a silent empty navmesh', () => {
    const file = path.join(tempDir(), 'decor_registry.json');
    fs.writeFileSync(file, JSON.stringify({ version: 7, groups: [] }));
    expect(() => buildOutputs(withDecor(decorObject('bush', 0, 0)), territory.polygons, file)).toThrow(/version 7 is not supported/);
  });
});

describe('the bake key follows the registry', () => {
  it('the same map and registry bake once; a retuned footprint bakes again; a new description does not', () => {
    const model = withDecor(decorObject('haystack', 1000, 1000));
    const before = buildStats.runs;
    const a = buildOutputsCached(model, territory.polygons, reg);
    expect(buildOutputsCached(model, territory.polygons, fixtureDecor())).toBe(a);
    expect(buildStats.runs).toBe(before + 1);

    const describe2 = decorJson();
    describe2.groups[1].types[0].description = 'A different sentence about a haystack, as long as it fits.';
    expect(buildOutputsCached(model, territory.polygons, fixtureDecor(describe2))).toBe(a);

    const bigger = decorJson();
    bigger.groups[1].types[0].footprint = { shape: 'ellipse', rx: 64, ry: 32 };
    const b = buildOutputsCached(model, territory.polygons, fixtureDecor(bigger));
    expect(b).not.toBe(a);
    expect(b.serverText).not.toBe(a.serverText);
    expect(buildStats.runs).toBe(before + 2);
    expect(peekBuilt(model, territory.polygons, reg)).toBe(a);
    expect(peekBuilt(model, territory.polygons, fixtureDecor(bigger))).toBe(b);
  });

  it('peekBuilt never throws for a registry that is missing', () => {
    expect(peekBuilt(withDecor(decorObject('bush', 0, 0)), territory.polygons, path.join(tempDir(), 'none.json'))).toBeNull();
  });
});

describe('compileWorking (Save All) and the compile command', () => {
  it('writes the server and client files of a map with decor, and a second compile is a no-op', () => {
    const dir = path.join(tempDir(), 'demo');
    const doc = MapDocument.create(dir, { model: withDecor(decorObject('haystack', 1000, 1000), decorObject('bush', 0, 1000)) });
    territory.save(doc.paths.territory);
    const a = compileWorking({ doc, territory, decorRegistry: reg });
    const b = compileWorking({ doc, territory, decorRegistry: reg });
    expect(b.serverText).toBe(a.serverText);
    expect(b.mapUpdated).toBe(false);
    expect(JSON.parse(fs.readFileSync(a.clientPath, 'utf8')).decor).toHaveLength(2);
    expect(a.stats.decor).toBe(2);
    // the decor array survives the commit of the baked obstacles (canonical form)
    expect(JSON.parse(fs.readFileSync(doc.paths.map, 'utf8')).decor).toHaveLength(2);
  });

  it('through the CLI: compile reads <shared>/decor_registry.json, fails with CMP-003 without it, and reports the decor count', async () => {
    const dirs = tempRoots();
    const cli = await makeCli(dirs);
    expect((await cli('init', 'demo', '--territory', 'rect:4000x4000')).exitCode).toBe(0);
    const mapFile = path.join(dirs.root, 'demo', 'map.json');
    const raw = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    raw.decor = [decorObject('haystack', 500, 500)];
    fs.writeFileSync(mapFile, JSON.stringify(raw, null, 2));
    // The repo ships a real shared/maps/decor_registry.json that the documented fallback finds, so the "no registry" case points the env at a file that is not there.
    const noRegistry = await makeCli(dirs, { env: { MAP_AGENT_DECOR: path.join(dirs.shared, 'no-such-registry.json') } });
    const refused = await noRegistry('compile', 'demo');
    expect(refused.exitCode).not.toBe(0);
    expect(refused.envelope.diagnostics.find((d) => d.level === 'error').code).toBe('CMP-003');
    writeDecorRegistry(dirs.shared);
    const done = await cli('compile', 'demo');
    expect(done.exitCode, JSON.stringify(done.envelope.diagnostics)).toBe(0);
    expect(done.envelope.result.stats.decor).toBe(1);
    const client = JSON.parse(fs.readFileSync(path.join(dirs.root, 'demo', 'out', 'demo.client.json'), 'utf8'));
    expect(client.decor).toEqual([{ type: 'haystack', x: 500, y: 500 }]);
  });
});

describe('the compile records which decor registry it was made with', () => {
  async function compiledWorld(withDecor = true) {
    const dirs = tempRoots();
    writeDecorRegistry(dirs.shared);
    const cli = await makeCli(dirs);
    expect((await cli('init', 'demo', '--territory', 'rect:4000x4000')).exitCode).toBe(0);
    const mapFile = path.join(dirs.root, 'demo', 'map.json');
    const raw = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    if (withDecor) raw.decor = [decorObject('haystack', 500, 500)];
    fs.writeFileSync(mapFile, JSON.stringify(raw, null, 2));
    expect((await cli('compile', 'demo')).exitCode).toBe(0);
    const meta = () => JSON.parse(fs.readFileSync(path.join(dirs.root, 'demo', 'meta.json'), 'utf8')).compiled;
    return { dirs, cli, meta };
  }

  it('meta.compiled carries the key of the registry, `info` calls the compile fresh until a type is retuned, and a new compile is fresh again', async () => {
    const { dirs, cli, meta } = await compiledWorld();
    expect(meta().decorRegistryKey).toBe(registryKey(reg));
    expect((await cli('info', 'demo')).envelope.result.compiled.fresh).toBe(true);
    const json = decorJson();
    json.groups.find((g) => g.id === 'farm').types.find((t) => t.id === 'haystack').footprint = { shape: 'ellipse', rx: 80, ry: 40 };
    writeDecorRegistry(dirs.shared, json);
    const stale = await cli('info', 'demo');
    expect(stale.envelope.result.compiled.fresh).toBe(false);
    expect(stale.envelope.result.compiled.decorRegistryKey).toBe(registryKey(reg)); // (what the compile on disk was made with)
    expect((await cli('compile', 'demo')).exitCode).toBe(0);
    expect(meta().decorRegistryKey).toBe(registryKey(fixtureDecor(json)));
    expect(meta().decorRegistryKey).not.toBe(registryKey(reg));
    expect((await cli('info', 'demo')).envelope.result.compiled.fresh).toBe(true);
  });

  it('a change that the bake does not read (a description) leaves the compile fresh', async () => {
    const { dirs, cli } = await compiledWorld();
    const json = decorJson();
    json.groups[0].types[0].description = 'Another sentence about the very same bush.';
    writeDecorRegistry(dirs.shared, json);
    expect((await cli('info', 'demo')).envelope.result.compiled.fresh).toBe(true);
  });

  it('a map without decor records no key and does not depend on the registry', async () => {
    const { dirs, cli, meta } = await compiledWorld(false);
    expect('decorRegistryKey' in meta()).toBe(false);
    fs.rmSync(path.join(dirs.shared, 'decor_registry.json'));
    expect((await cli('info', 'demo')).envelope.result.compiled.fresh).toBe(true);
  });
});

describe('MapModel keeps decor through the map file (serialise / parse)', () => {
  it('a decor array that was written by hand is loaded, kept and written back in the same place', async () => {
    const { parseMapText, serializeMap, MODEL_KEYS } = await import('../../lib/doc/serialize.js');
    const model = withDecor(decorObject('bush', 1, 2, { scale: 1.1 }));
    const text = serializeMap(model);
    const back = parseMapText(text);
    expect(back.model.decor).toEqual(model.decor);
    expect(back.extras).toEqual({});
    expect(serializeMap(back.model, back.extras)).toBe(text);
    expect(MODEL_KEYS).toContain('decor');
    const keys = Object.keys(JSON.parse(text));
    expect(keys.indexOf('decor')).toBe(keys.indexOf('points') + 1);
    // a map without decor writes no decor key at all
    expect(Object.keys(JSON.parse(serializeMap(demoModel())))).not.toContain('decor');
    expect(new MapModel().toJSON()).not.toHaveProperty('decor');
  });
});
