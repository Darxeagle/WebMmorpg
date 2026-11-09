// Obstacle flags: invisible (never drawn, still in the server file), passable (left out of the navmesh: you walk through it) and shootThrough (left out of the sight layer:
// shots and sight pass). All three are EFFECTIVE. Ops, compile, validation, preview, query, publish.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { engine, setup, emptyModel, failure, staticCheck, text } from './ops/helpers.js';
import { buildOutputs, buildOutputsCached } from '../lib/compile/compileWorking.js';
import { modelBakeStale } from '../lib/compile/stale.js';
import { bakeByColor } from '../lib/compile/bakeByColor.js';
import { OBSTACLE_FLAGS, obstacleFlagsOf, isInvisible, isVisualCut, iterBlockers } from '../lib/doc/shapes.js';
import { validateMap } from '../lib/validation/index.js';
import { contextFor } from '../lib/validation/context.js';
import { renderMapView } from '../lib/preview/renderMapView.js';
import { resolveLayers, LAYER_NAMES, PRESETS } from '../lib/preview/presets.js';
import { Territory } from '../lib/territory/Territory.js';
import { pointInEx } from '../lib/geom/region.js';
import { listOps } from '../lib/ops/library.js';
import { MapModel } from '../lib/bridge/editorBridge.js';

const territory = Territory.fromSpec('rect:4000x4000');
const VISIBLE = { op: 'rect.add', as: 'wall', name: 'Wall', cx: -1000, cy: -1000, w: 200, h: 40, color: '#7b7468' };
const BARRIER = { op: 'rect.add', as: 'barrier', name: 'Barrier', cx: 1000, cy: 1000, w: 200, h: 40, color: '#336699', invisible: true };
const SPAWN = { op: 'spawn.set', as: 'spawn', at: [0, 1500] };

/** A map with a visible wall and an invisible barrier, as a canonical model. */
function mapWith(ops = [VISIBLE, BARRIER, SPAWN]) {
  const out = engine(ops);
  expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
  return out.model;
}

const clientNumbers = (client) => JSON.stringify(client);

describe('the flags are documented params of the obstacle ops and shape.set', () => {
  it('rect.add, polygon.add and grid.add declare invisible, passable and shootThrough (apply --describe / the catalogue)', () => {
    for (const name of ['rect.add', 'polygon.add', 'grid.add']) {
      const params = listOps({ name })[0].params;
      for (const flag of OBSTACLE_FLAGS) expect(params.find((p) => p.name === flag), `${name}.${flag}`).toMatchObject({ type: 'boolean', required: false });
      expect(params.find((p) => p.name === 'invisible').description).toMatch(/never drawn/);
      expect(params.find((p) => p.name === 'passable').description).toMatch(/walk through/);
      expect(params.find((p) => p.name === 'shootThrough').description).toMatch(/shots and sight pass/);
      for (const p of params.filter((x) => OBSTACLE_FLAGS.includes(x.name))) expect(p.description, `${name}.${p.name}`).not.toMatch(/DATA ONLY|future server|until the server learns/i);
    }
    for (const name of ['zone.add', 'point.add', 'colorZone.add', 'road.add']) expect(listOps({ name })[0].params.some((p) => p.name === 'invisible')).toBe(false);
    expect(listOps({ name: 'shape.set' })[0].description).toMatch(/invisible, passable and shootThrough/);
  });

  it('only true is stored: an absent or false flag leaves no field in the map', () => {
    const model = mapWith([
      { op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 40, h: 40, invisible: true, passable: true, shootThrough: true },
      { op: 'rect.add', as: 'b', cx: 100, cy: 0, w: 40, h: 40, invisible: false },
      { op: 'polygon.add', as: 'c', shape: { type: 'rect', cx: 200, cy: 0, w: 40, h: 40 }, shootThrough: true },
      { op: 'grid.add', as: 'd', cx: 300, cy: 0, w: 50, h: 50, cellSize: 25, walls: [[0, 0]], passable: true },
    ]);
    const [a, b] = model.obstacleRects;
    expect(obstacleFlagsOf(a)).toEqual({ invisible: true, passable: true, shootThrough: true });
    expect('invisible' in b).toBe(false);
    expect(model.obstaclePolygons[0].shootThrough).toBe(true);
    expect('invisible' in model.obstaclePolygons[0]).toBe(false);
    expect(model.grids[0].passable).toBe(true);
    expect(OBSTACLE_FLAGS).toEqual(['invisible', 'passable', 'shootThrough']);
    expect(isInvisible({ invisible: true })).toBe(true);
    expect(isInvisible({ invisible: 'true' })).toBe(false);
  });

  it('a flag must be a boolean in the batch (schema error naming the field)', () => {
    const r = staticCheck([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 40, h: 40, invisible: 'yes' }]);
    expect(r.errors[0]).toMatchObject({ path: 'ops[0].invisible' });
  });

  it('flags survive a replay, duplicate and move (unknown-field preservation)', () => {
    const first = engine([BARRIER]);
    const again = engine([BARRIER], { model: first.model });
    expect(text(again.model)).toBe(text(first.model));
    const moved = engine([{ op: 'shape.move', target: '@barrier', dx: 10, dy: 0 }, { op: 'shape.duplicate', as: 'copy', target: { name: 'Barrier' }, count: 1, offset: { dx: 300, dy: 0 } }], { model: first.model });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(moved.model.obstacleRects.every((r) => r.invisible === true)).toBe(true);
  });

  it('shape.set sets, clears and removes the flags; a non-boolean value and a non-obstacle target are refused', () => {
    const base = mapWith([VISIBLE, { op: 'zone.add', as: 'z', name: 'Z', shape: { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 } }]);
    const set = engine([{ op: 'shape.set', target: '@wall', fields: { invisible: true, shootThrough: true } }], { model: base });
    expect(obstacleFlagsOf(set.model.obstacleRects[0])).toEqual({ invisible: true, shootThrough: true });
    const cleared = engine([{ op: 'shape.set', target: '@wall', fields: { invisible: null, shootThrough: false } }], { model: set.model });
    expect('invisible' in cleared.model.obstacleRects[0]).toBe(false);
    expect(cleared.model.obstacleRects[0].shootThrough).toBe(false);
    expect(staticCheck([{ op: 'shape.set', target: '@wall', fields: { invisible: 'yes' } }]).errors[0]).toMatchObject({ path: 'ops[0].fields.invisible' });
    const f = failure([{ op: 'shape.set', target: { kind: 'zone' }, fields: { invisible: true } }], { model: base });
    expect(f.code).toBe('OPS-001');
    expect(f.message).toMatch(/belong to rects, polygons and grids, not to a zone/);
  });
});

describe('compile: invisible is effective in the CLIENT outputs only', () => {
  it('the client file has no trace of an invisible obstacle, the server file keeps it (it blocks), the bake leaves it out', () => {
    const model = mapWith();
    const built = buildOutputs(model, territory.polygons);
    // client: one raw obstacle (the wall), one baked polygon, nothing near the barrier
    expect(built.client.obstacles).toHaveLength(1);
    expect(built.client.bakedObstacles).toHaveLength(1);
    const clientText = clientNumbers(built.client);
    for (const needle of ['"x":1100', '"x":900,"y":980', '"y":1020']) expect(clientText, needle).not.toContain(needle);
    expect(built.client.bakedObstacles[0].color).toBe('#7b7468');
    expect(built.baked.map((b) => b.color)).toEqual(['#7b7468']);
    expect(bakeByColor(model)).toHaveLength(1);
    // server: the barrier is part of the merged obstacles and carves the navmesh
    expect(pointInEx(built.obstacleEx, { x: 1000, y: 1000 }) >= 0).toBe(true);
    expect(pointInEx(built.walkableEx, { x: 1000, y: 1000 }) >= 0).toBe(false);
    expect(pointInEx(built.walkableEx, { x: 1000, y: 1025 }) >= 0).toBe(false); // inside the padding too (the bar ends at 1020, the padding is 10)
    expect(pointInEx(built.walkableEx, { x: 1000, y: 1200 }) >= 0).toBe(true);
    expect(JSON.stringify(built.server)).toContain('1100');
    expect(built.stats.obstacles).toBe(1);
  });

  it('the same map without the flag draws both (so the difference is exactly the flag)', () => {
    const plain = mapWith([VISIBLE, { ...BARRIER, invisible: undefined }, SPAWN]);
    const built = buildOutputs(plain, territory.polygons);
    expect(built.client.obstacles).toHaveLength(2);
    expect(built.client.bakedObstacles).toHaveLength(2);
    expect(JSON.stringify(built.server.features[1])).toBe(JSON.stringify(buildOutputs(mapWith(), territory.polygons).server.features[1])); // the server obstacles are identical
  });

  it('invisible grids and polygons are left out as well, per obstacle (a visible neighbour stays)', () => {
    const model = mapWith([
      VISIBLE,
      { op: 'polygon.add', as: 'p', shape: { type: 'rect', cx: 600, cy: -600, w: 200, h: 60 }, invisible: true },
      { op: 'grid.add', as: 'g', cx: -600, cy: 600, w: 100, h: 100, cellSize: 25, walls: [[0, 0], [0, 1]], invisible: true },
      SPAWN,
    ]);
    const built = buildOutputs(model, territory.polygons);
    expect(built.client.obstacles).toHaveLength(1);
    expect(built.client.bakedObstacles).toHaveLength(1);
    expect(built.obstacleEx.length).toBeGreaterThanOrEqual(3); // all three block
  });

  it('passable leaves the navmesh and shootThrough leaves the sight layer; the CLIENT file is byte for byte the same (everything stays drawn)', () => {
    const fence = (flags) => mapWith([VISIBLE, { op: 'rect.add', as: 'fence', cx: 500, cy: 500, w: 200, h: 20, color: '#8a6d3b', ...flags }, SPAWN]);
    const plain = buildOutputs(fence({}), territory.polygons);
    const walk = buildOutputs(fence({ passable: true }), territory.polygons);
    const shoot = buildOutputs(fence({ shootThrough: true }), territory.polygons);
    const both = buildOutputs(fence({ passable: true, shootThrough: true }), territory.polygons);
    const at = { x: 500, y: 500 };
    const blocks = (built) => ({ walking: pointInEx(built.walkableEx, at) < 0, sight: pointInEx(built.obstacleEx, at) >= 0 });
    expect(blocks(plain)).toEqual({ walking: true, sight: true });
    expect(blocks(walk)).toEqual({ walking: false, sight: true });
    expect(blocks(shoot)).toEqual({ walking: true, sight: false });
    expect(blocks(both)).toEqual({ walking: false, sight: false });
    for (const built of [walk, shoot, both]) {
      expect(built.clientText).toBe(plain.clientText);
      expect(built.baked.map((b) => b.points)).toEqual(plain.baked.map((b) => b.points));
    }
    expect(walk.serverText).not.toBe(plain.serverText);
    // the barrier padding: a passable fence leaves exactly the navmesh of the map without it
    expect(buildOutputs(mapWith([VISIBLE, SPAWN]), territory.polygons).walkableEx).toEqual(walk.walkableEx);
  });

  it('a grid applies its flags to every wall cell', () => {
    const grid = (flags) => mapWith([{ op: 'grid.add', as: 'g', cx: 0, cy: 0, w: 100, h: 50, cellSize: 25, walls: [[0, 0], [0, 3]], ...flags }, SPAWN]);
    const built = buildOutputs(grid({ passable: true }), territory.polygons);
    expect(pointInEx(built.walkableEx, { x: -37, y: -12 }) >= 0).toBe(true);
    expect(pointInEx(built.walkableEx, { x: 37, y: -12 }) >= 0).toBe(true);
    expect(pointInEx(built.obstacleEx, { x: 37, y: -12 }) >= 0).toBe(true); // still stops shots
    expect(built.client.obstacles).toHaveLength(2);
  });

  it('the stale-bake check compares like with like: fresh after compile, stale when a baked obstacle turns invisible', () => {
    const model = mapWith([VISIBLE, { ...BARRIER, invisible: undefined }, SPAWN]);
    model.bakedObstacles = buildOutputs(model, territory.polygons).baked; // "compiled"
    expect(modelBakeStale(model, territory.polygons)).toBe(false);
    const turned = engine([{ op: 'shape.set', target: '@barrier', fields: { invisible: true } }], { model }).model;
    expect(turned.bakedObstacles).toHaveLength(2); // the saved bake still draws it
    expect(modelBakeStale(turned, territory.polygons)).toBe(true);
    turned.bakedObstacles = buildOutputs(turned, territory.polygons).baked;
    expect(modelBakeStale(turned, territory.polygons)).toBe(false);
    // and a map that was compiled with the barrier already invisible is not stale
    const born = mapWith();
    born.bakedObstacles = buildOutputs(born, territory.polygons).baked;
    expect(modelBakeStale(born, territory.polygons)).toBe(false);
  });
});

describe('compile and publish through the commands write both files consistently', () => {
  it('compile: client.json has no trace of the barrier, server.geojson has it; publish copies exactly those files', async () => {
    const t = await setup();
    const applied = await t.applyOps([{ op: 'colorZone.add', as: 'ground', shape: { type: 'territory' }, color: '#6f8a45' }, VISIBLE, BARRIER, SPAWN]);
    expect(applied.exitCode, JSON.stringify(applied.envelope.diagnostics)).toBe(0);
    const compiled = await t.cli('compile', 'demo');
    expect(compiled.exitCode, JSON.stringify(compiled.envelope.diagnostics)).toBe(0);
    const client = JSON.parse(fs.readFileSync(path.join(t.work, 'out', 'demo.client.json'), 'utf8'));
    const server = JSON.parse(fs.readFileSync(path.join(t.work, 'out', 'demo.server.geojson'), 'utf8'));
    expect(client.obstacles).toHaveLength(1);
    expect(client.bakedObstacles).toHaveLength(1);
    expect(JSON.stringify(client)).not.toContain('"x":1100');
    expect(JSON.stringify(server.features[1])).toContain('1100'); // the "obstacles" layer
    // map.json (the working copy) keeps the barrier as an authored obstacle with its flag, and only the visible bake
    const map = t.readMap();
    expect(map.obstacleRects.find((r) => r.name === 'Barrier').invisible).toBe(true);
    expect(map.bakedObstacles).toHaveLength(1);

    const pub = await t.cli('publish', 'demo');
    expect(pub.exitCode, JSON.stringify(pub.envelope.diagnostics)).toBe(0);
    const shared = path.join(t.dirs.shared, 'demo');
    expect(fs.readFileSync(path.join(shared, 'demo.client.json'), 'utf8')).toBe(fs.readFileSync(path.join(t.work, 'out', 'demo.client.json'), 'utf8'));
    expect(fs.readFileSync(path.join(shared, 'demo.server.geojson'), 'utf8')).toBe(fs.readFileSync(path.join(t.work, 'out', 'demo.server.geojson'), 'utf8'));
    expect(fs.readFileSync(path.join(shared, 'demo.client.json'), 'utf8')).not.toContain('"x":1100');
    // the published map.json keeps the flag (the editor core ignores unknown fields; the server reads only the geojson)
    expect(JSON.parse(fs.readFileSync(path.join(shared, 'demo.json'), 'utf8')).obstacleRects.find((r) => r.name === 'Barrier').invisible).toBe(true);
  });

  it('a second compile is a no-op (same bytes, nothing committed)', async () => {
    const t = await setup();
    await t.applyOps([VISIBLE, BARRIER, SPAWN]);
    await t.cli('compile', 'demo');
    const first = fs.readFileSync(path.join(t.work, 'out', 'demo.client.json'), 'utf8');
    const again = await t.cli('compile', 'demo');
    expect(again.envelope.result.mapUpdated).toBe(false);
    expect(fs.readFileSync(path.join(t.work, 'out', 'demo.client.json'), 'utf8')).toBe(first);
  });
});

describe('validation', () => {
  const issues = (model, opts = {}) => validateMap(model, territory, { level: 'full', ...opts }).findings;
  const byId = (findings, id) => findings.filter((f) => f.id === id);

  it('schema.obstacle_flag: a non-boolean flag is an error (it would be ignored, the obstacle would not be hidden)', () => {
    const model = mapWith();
    model.obstacleRects.find((r) => r.name === 'Barrier').invisible = 'true';
    const f = byId(issues(model), 'schema.obstacle_flag');
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('error');
    expect(f[0].message).toMatch(/"invisible" must be true or false/);
    expect(f[0].code).toBe('VAL-007');
    expect(byId(issues(model, { level: 'cheap' }), 'schema.obstacle_flag')).toHaveLength(1); // part of the cheap subset: apply reports it at once
  });

  it('schema.obstacle_flag: a true flag on a shape that is no obstacle only warns', () => {
    const model = mapWith([SPAWN, { op: 'zone.add', as: 'z', name: 'Z', shape: { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }, extra: { invisible: true } }]);
    const f = byId(issues(model), 'schema.obstacle_flag');
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('warn');
    expect(f[0].message).toMatch(/no effect on a zone/);
  });

  it('obst.flags_effective: ONE aggregated info when obstacles carry passable / shootThrough, silent otherwise', () => {
    const quiet = issues(mapWith());
    expect(byId(quiet, 'obst.flags_effective')).toEqual([]);
    expect(byId(quiet, 'obst.flags_stored')).toEqual([]); // the check of the data-only era is gone
    const model = mapWith([
      VISIBLE,
      { op: 'rect.add', as: 'f1', cx: 500, cy: 500, w: 200, h: 20, shootThrough: true },
      { op: 'rect.add', as: 'f2', cx: 500, cy: 700, w: 200, h: 20, passable: true }, // (passable + shootThrough together is a drawn-only mass: by design, never noted)
      { op: 'polygon.add', as: 'p', shape: { type: 'rect', cx: 800, cy: 800, w: 100, h: 100 }, passable: true },
      SPAWN,
    ]);
    const f = byId(issues(model), 'obst.flags_effective');
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('info');
    expect(f[0].code).toBe('VAL-215');
    expect(f[0].message).toBe('3 obstacle(s) carry passable (2) or shootThrough (1): a passable one is no wall for walking, a shoot-through one stops no shots and no sight');
    expect(f[0].data).toEqual({ obstacles: 3, passable: 2, shootThrough: 1 });
  });

  it('reachability follows the compiled geometry: a passable wall does not split the map, a shoot-through one still does', () => {
    // a wall across the whole territory, Spawn south of it and a marker north of it
    const wall = (flags) => mapWith([
      { op: 'rect.add', as: 'wall-n', cx: 0, cy: 0, w: 4000, h: 40, ...flags },
      SPAWN,
      { op: 'point.add', as: 'far', name: 'Far Marker', kind: 'Landmark', at: [0, -1500] },
    ]);
    const unreachable = (model) => issues(model).filter((f) => f.id === 'reach.point_unreachable').map((f) => f.subject.name);
    expect(unreachable(wall({}))).toContain('Far Marker');
    expect(unreachable(wall({ shootThrough: true }))).toContain('Far Marker'); // shots pass, you still cannot walk through it
    expect(unreachable(wall({ passable: true }))).not.toContain('Far Marker'); // you can walk through it
    expect(unreachable(wall({ passable: true, shootThrough: true }))).not.toContain('Far Marker');
    const walkableAt = buildOutputs(wall({ passable: true }), territory.polygons).walkableEx;
    expect(pointInEx(walkableAt, { x: 0, y: 0 }) >= 0).toBe(true);
    expect(pointInEx(buildOutputs(wall({}), territory.polygons).walkableEx, { x: 0, y: 0 }) >= 0).toBe(false);
  });

  it('a road across a shoot-through wall still crosses an obstacle; across a passable one it does not', () => {
    const road = [{ op: 'road.add', as: 'r', path: [[-300, 300], [300, -300]], width: 20, color: '#b59b6a' }];
    const model = (flags) => mapWith([{ op: 'rect.add', as: 'wall', cx: 0, cy: 0, w: 600, h: 40, ...flags }, SPAWN, ...road]);
    const crossings = (m) => issues(m).filter((f) => f.id === 'road.crosses_obstacle').length;
    expect(crossings(model({}))).toBe(1);
    expect(crossings(model({ shootThrough: true }))).toBe(1);
    expect(crossings(model({ passable: true }))).toBe(0);
  });

  it('obst.sealed_gap is judged on what stops walking: a gap between a wall and a shoot-through fence is sealed, one next to a passable obstacle is not', () => {
    const gapMap = (flags) => mapWith([
      { op: 'rect.add', as: 'a', cx: -1400, cy: 1000, w: 400, h: 100 },
      { op: 'rect.add', as: 'b', cx: -1400, cy: 1115, w: 400, h: 100, ...flags }, // 15 apart
      SPAWN,
    ]);
    const sealed = (m) => issues(m).filter((f) => f.id === 'obst.sealed_gap').length;
    expect(sealed(gapMap({}))).toBe(1);
    expect(sealed(gapMap({ shootThrough: true }))).toBe(1);
    expect(sealed(gapMap({ passable: true }))).toBe(0);
  });

  it('an invisible barrier over the only gap is a real obstacle for the validator too (it blocks)', () => {
    const model = mapWith([{ op: 'rect.add', as: 'wall-n', cx: 0, cy: 0, w: 4000, h: 40, invisible: true }, SPAWN, { op: 'point.add', as: 'far', name: 'Far Marker', kind: 'Landmark', at: [0, -1500] }]);
    expect(issues(model).filter((f) => f.id === 'reach.point_unreachable').map((f) => f.subject.name)).toContain('Far Marker');
  });
});

describe('preview: the barriers layer', () => {
  it('is a layer of the design look, off in the player look (--obstacles client), and can be asked for explicitly', () => {
    expect(LAYER_NAMES).toContain('barriers');
    expect(PRESETS.overview).toContain('barriers');
    expect(PRESETS.detail).toContain('barriers');
    expect(resolveLayers('overview').has('barriers')).toBe(true);
    expect(resolveLayers('overview', undefined, { obstacles: 'raw' }).has('barriers')).toBe(true);
    expect(resolveLayers('overview', undefined, { obstacles: 'both' }).has('barriers')).toBe(true);
    expect(resolveLayers('overview', undefined, { obstacles: 'client' }).has('barriers')).toBe(false);
    expect(resolveLayers('overview', 'barriers', { obstacles: 'client' }).has('barriers')).toBe(true);
    expect(resolveLayers('overview', 'no-barriers').has('barriers')).toBe(false);
  });

  const render = (model, opts = {}) => renderMapView(model, territory, { size: 700, window: { kind: 'territory' }, ...opts });
  const pixel = (view, world) => {
    const p = view.viewport.toPx(world);
    const i = (Math.round(p.y) * view.width + Math.round(p.x)) * 3;
    return [view.rgb[i], view.rgb[i + 1], view.rgb[i + 2]];
  };

  it('design look: the barrier is outlined in cyan and the obstacle layer does not paint it; player look: nothing of it', () => {
    const model = mapWith([{ op: 'colorZone.add', as: 'ground', shape: { type: 'territory' }, color: '#6f8a45' }, VISIBLE, BARRIER, SPAWN]);
    const rawLayers = { layers: 'obstacles,no-look' }; // the raw obstacles layer (a map without a `look` is parchment: the default sets show the look layer instead)
    const design = render(model, rawLayers);
    expect(design.sidecar.barriers).toEqual({ invisible: 1, shootThrough: 0 });
    expect(design.sidecar.layers.find((l) => l.name === 'barriers').drawn).toBe(true);
    expect(design.sidecar.obstacles.rawUnion.polygons).toBe(1); // the raw union is what is DRAWN: the wall only
    expect(design.text.join('\n')).toMatch(/Barriers: 1 invisible obstacle/);
    expect(design.sidecar.legend.some((r) => /invisible barrier/.test(r.label))).toBe(true);
    // the outline along the barrier's top edge is cyan-ish (dashed: look along it, a single pixel may fall in a gap), the wall's body is the obstacle colour
    const cyanish = (rgb) => rgb[2] > rgb[0] + 40 && rgb[1] > rgb[0] + 20;
    let cyan = 0;
    for (let dx = -80; dx <= 80; dx += 2) for (const dy of [-1, 0, 1]) if (cyanish(pixel(design, { x: 1000 + dx * 2, y: 980 + dy * 2 }))) cyan++;
    expect(cyan).toBeGreaterThan(8);
    // H4 F12: no fill and no hatch inside: the ground under the barrier shows exactly as it does without it
    const bare = render(mapWith([{ op: 'colorZone.add', as: 'ground', shape: { type: 'territory' }, color: '#6f8a45' }, VISIBLE, SPAWN]), rawLayers);
    for (const at of [{ x: 1000, y: 1000 }, { x: 960, y: 1000 }, { x: 1040, y: 1005 }, { x: 1000, y: 995 }]) expect(pixel(design, at), JSON.stringify(at)).toEqual(pixel(bare, at));
    expect(design.sidecar.legend.some((r) => /thin dashes/.test(r.label))).toBe(true);
    expect(design.sidecar.legend.every((r) => r.kind !== 'hatch' || !/barrier/.test(r.label))).toBe(true);
    const wall = pixel(design, { x: -1000, y: -1000 });
    expect(wall[0]).toBeGreaterThan(wall[2]); // the wall is #7b7468, brownish grey
    // player look
    const player = render(model, { obstacles: 'client' });
    expect(player.sidecar.layers.find((l) => l.name === 'barriers').drawn).toBe(false);
    expect(player.sidecar.barriers).toBeNull();
    const playerEdge = pixel(player, { x: 1000, y: 980 });
    expect(playerEdge).toEqual(pixel(render(mapWith([{ op: 'colorZone.add', as: 'ground', shape: { type: 'territory' }, color: '#6f8a45' }, VISIBLE, SPAWN]), { obstacles: 'client' }), { x: 1000, y: 980 })); // as if the barrier did not exist
  });

  it('shoot-through obstacles are dashed in the same layer, visible or not', () => {
    const model = mapWith([{ op: 'rect.add', as: 'fence', name: 'Fence', cx: 500, cy: 500, w: 400, h: 20, shootThrough: true }, SPAWN]);
    const v = render(model);
    expect(v.sidecar.barriers).toEqual({ invisible: 0, shootThrough: 1 });
    expect(v.sidecar.legend.some((r) => /shoot-through/.test(r.label))).toBe(true);
  });

  it('a map without flagged obstacles has an empty barriers layer: no legend row, no text line', () => {
    const v = render(mapWith([VISIBLE, SPAWN]));
    expect(v.sidecar.barriers).toEqual({ invisible: 0, shootThrough: 0 });
    expect(v.sidecar.legend.some((r) => /barrier|shoot-through/.test(r.label))).toBe(false);
    expect(v.text.join('\n')).not.toMatch(/Barriers:/);
  });

  it('the preview command honours --obstacles client for the default layers', async () => {
    const t = await setup();
    await t.applyOps([VISIBLE, BARRIER, SPAWN]);
    const barriersDrawn = (res) => JSON.parse(fs.readFileSync(res.envelope.artifacts.find((a) => a.kind === 'preview-json').path, 'utf8')).layers.find((l) => l.name === 'barriers').drawn;
    const design = await t.cli('preview', 'demo');
    expect(design.exitCode, JSON.stringify(design.envelope.diagnostics)).toBe(0);
    expect(barriersDrawn(design)).toBe(true); // read before the next render: both write the same files
    const player = await t.cli('preview', 'demo', '--obstacles', 'client');
    expect(player.exitCode).toBe(0);
    expect(barriersDrawn(player)).toBe(false);
    const explicit = await t.cli('preview', 'demo', '--obstacles', 'client', '--layers', 'barriers');
    expect(barriersDrawn(explicit)).toBe(true);
  });
});

describe('query reports the flags', () => {
  it('query at lists the obstacle under a point with its flags; query list shows them on the items', async () => {
    const t = await setup();
    await t.applyOps([VISIBLE, BARRIER, { op: 'rect.add', as: 'fence', name: 'Fence', cx: 500, cy: 500, w: 200, h: 20, shootThrough: true, passable: true }, SPAWN]);
    await t.cli('compile', 'demo');
    const at = await t.cli('query', 'demo', 'at', '--x', '1000', '--y', '1000');
    expect(at.exitCode, JSON.stringify(at.envelope.diagnostics)).toBe(0);
    expect(at.envelope.result.obstacles).toEqual([expect.objectContaining({ kind: 'rect', name: 'Barrier', invisible: true })]);
    expect(at.envelope.result.obstacles[0]).not.toHaveProperty('passable');
    const atFence = await t.cli('query', 'demo', 'at', '--x', '500', '--y', '500');
    expect(atFence.envelope.result.obstacles[0]).toMatchObject({ name: 'Fence', passable: true, shootThrough: true });
    const list = await t.cli('query', 'demo', 'list', '--kind', 'rect');
    const items = list.envelope.result.items;
    expect(items.find((i) => i.name === 'Barrier')).toMatchObject({ invisible: true });
    expect(items.find((i) => i.name === 'Fence')).toMatchObject({ passable: true, shootThrough: true });
    expect(items.find((i) => i.name === 'Wall')).not.toHaveProperty('invisible');
  });
});

describe('the editor model is untouched by the flags', () => {
  it('MapModel keeps the fields on load and save (they are plain extra fields)', () => {
    const m = new MapModel();
    const r = m.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0, invisible: true, shootThrough: true });
    const back = MapModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
    expect(back.obstacleRects[0]).toMatchObject({ id: r.id, invisible: true, shootThrough: true });
    expect(emptyModel().obstacleRects).toEqual([]);
  });
});

describe('drawn-only obstacles and the drawn look (Hole, heightCm / depthCm, look)', () => {
  const HOLE_POLY = { op: 'polygon.add', as: 'hole', kind: 'Hole', shape: { type: 'rect', cx: -1000, cy: -1000, w: 80, h: 20 }, color: '#968663', passable: true, shootThrough: true };
  /** VISIBLE gets a height, the Hole a depth: the source field names are heightCm / depthCm. */
  const withLook = (model) => {
    model.obstacleRects[0].heightCm = 300;
    model.obstaclePolygons[0].depthCm = 0;
    return model;
  };
  const mapWithHole = () => withLook(mapWith([VISIBLE, HOLE_POLY, SPAWN]));
  const plainMap = () => mapWith([VISIBLE, SPAWN]);

  it('a passable + shootThrough Hole polygon leaves server.geojson byte-identical to the same map without it', () => {
    const holed = buildOutputs(mapWithHole(), territory.polygons);
    const plain = buildOutputs(plainMap(), territory.polygons);
    expect(holed.serverText).toBe(plain.serverText);
    expect(holed.walkableEx).toEqual(plain.walkableEx);
    expect(holed.obstacleEx).toEqual(plain.obstacleEx);
  });

  it('nothing regards a Hole as a blocker: not in the blocker walk, not in the validation context blockers', () => {
    const model = mapWithHole();
    expect([...iterBlockers(model)].map((b) => b.raw.kind ?? b.kind)).toEqual(['rect']);
    const ctx = contextFor(model, territory);
    expect(ctx.blockers.every((b) => b.raw.kind !== 'Hole')).toBe(true);
  });

  it('the client file carries the Hole (colour + depth, key order) and the height; it is not baked', () => {
    const built = buildOutputs(mapWithHole(), territory.polygons);
    expect(built.client.obstacles.map((o) => Object.keys(o))).toEqual([['points', 'color', 'height', 'group'], ['points', 'kind', 'color', 'depth', 'group']]); // (the ops give every shape a group)
    expect(built.client.obstacles[0]).toMatchObject({ color: '#7b7468', height: 300 });
    expect(built.client.obstacles[1]).toMatchObject({ kind: 'Hole', color: '#968663', depth: 0 });
    expect(built.client.bakedObstacles).toHaveLength(1); // only the wall
    expect(built.baked.map((b) => b.color)).toEqual(['#7b7468']);
    expect(built.stats).toMatchObject({ obstacles: 2, holes: 1, withHeight: 1, look: '' });
  });

  it('a Hole is skipped by bakeByColor in any spelling and the stale check follows', () => {
    const model = mapWithHole();
    model.obstaclePolygons[0].kind = 'hole';
    expect(bakeByColor(model)).toHaveLength(1);
    expect(isVisualCut({ kind: 'HOLE' })).toBe(true);
    expect(isVisualCut({ kind: 'Hollow' })).toBe(false);
    expect(isVisualCut({})).toBe(false);
    model.bakedObstacles = bakeByColor(model);
    expect(modelBakeStale(model, territory.polygons)).toBe(false);
  });

  it('the invisible one stays out of the client file even with a height (collision only)', () => {
    const model = mapWith([VISIBLE, BARRIER, SPAWN]);
    model.obstacleRects[1].heightCm = 500;
    const built = buildOutputs(model, territory.polygons);
    expect(built.client.obstacles).toHaveLength(1);
    expect(JSON.stringify(built.client)).not.toContain('"height":500');
  });

  it('a map without heightCm / depthCm / Hole compiles its obstacles exactly as before (no colour key appears)', () => {
    const built = buildOutputs(plainMap(), territory.polygons);
    expect(built.client.obstacles.map((o) => Object.keys(o))).toEqual([['points', 'group']]);
    expect('look' in built.client).toBe(false);
  });

  it('look rides into the client file after center and into the stats; the cached bake does not serve the old look', () => {
    const model = plainMap();
    const before = buildOutputsCached(model, territory.polygons);
    model.look = 'parchment';
    const after = buildOutputsCached(model, territory.polygons);
    expect(after).not.toBe(before);
    expect(Object.keys(after.client).slice(0, 4)).toEqual(['mapId', 'name', 'center', 'look']);
    expect(after.stats.look).toBe('parchment');
    expect(after.serverText).toBe(before.serverText); // the look is a client thing
    expect(after.clientText).not.toBe(before.clientText);
  });
});
