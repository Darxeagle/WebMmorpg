// The compile bake is computed ONCE per content: validate, query, the heat field, the preview and publish all share it
// (compile/compileWorking.js buildOutputsCached); the default preview does not bake the whole navmesh to read the baked set.

import { describe, it, expect, beforeEach } from 'vitest';
import { buildOutputs, buildOutputsCached, peekBuilt, clearBuildCache, buildStats } from '../lib/compile/compileWorking.js';
import { clearContextCache } from '../lib/validation/context.js';
import { renderMapView } from '../lib/preview/renderMapView.js';
import { MapModel } from '../lib/bridge/editorBridge.js';
import { withSeededIds } from '../lib/doc/ids.js';
import { Territory } from '../lib/territory/Territory.js';
import { makeCli } from './helpers/cli.js';
import { tempRoots } from './helpers/tmp.js';
import { fillDemo } from './helpers/fixtures.js';

const square = (cx, cy, h) => [{ x: cx - h, y: cy - h }, { x: cx + h, y: cy - h }, { x: cx + h, y: cy + h }, { x: cx - h, y: cy + h }];

function model() {
  const m = new MapModel();
  m.mapId = 'shared';
  m.navMeshPadding = 10;
  withSeededIds('shared-bake', () => {
    m.addRect({ centerX: 300, centerY: 0, width: 200, height: 200, rotationDeg: 0, color: '#112233' });
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
  });
  return m;
}

beforeEach(() => {
  clearBuildCache();
  buildStats.runs = 0;
  clearContextCache();
});

describe('buildOutputsCached', () => {
  const polygons = [square(0, 0, 1000)];

  it('returns the SAME bake for the same content, a new one when anything the bake reads changes', () => {
    const m = model();
    const first = buildOutputsCached(m, polygons);
    expect(buildOutputsCached(m, polygons)).toBe(first);
    expect(buildStats.runs).toBe(1);
    const moved = model();
    moved.obstacleRects[0].centerX = 400;
    expect(buildOutputsCached(moved, polygons)).not.toBe(first);
    expect(buildOutputsCached(m, [square(0, 0, 900)])).not.toBe(first); // another territory
    expect(buildStats.runs).toBe(3);
  });

  it('the saved baked obstacles and the stored navMesh are not read by the bake: committing a compile does not invalidate it', () => {
    const m = model();
    const first = buildOutputsCached(m, polygons);
    m.bakedObstacles = first.baked;
    expect(buildOutputsCached(m, polygons)).toBe(first);
    expect(buildStats.runs).toBe(1);
  });

  it('peekBuilt never bakes, and agrees with buildOutputs on the content', () => {
    const m = model();
    expect(peekBuilt(m, polygons)).toBeNull();
    expect(buildStats.runs).toBe(0);
    const built = buildOutputsCached(m, polygons);
    expect(peekBuilt(m, polygons)).toBe(built);
    expect(built.serverText).toBe(buildOutputs(m, polygons).serverText);
  });

  it('keeps only a few bakes (the oldest goes first)', () => {
    const polys = [1, 2, 3, 4].map((i) => [square(0, 0, 1000 + i)]);
    const first = buildOutputsCached(model(), polys[0]);
    for (const p of polys.slice(1)) buildOutputsCached(model(), p);
    expect(peekBuilt(model(), polys[0])).toBeNull();
    expect(peekBuilt(model(), polys[3])).not.toBeNull();
    expect(first).toBeTruthy();
  });
});

describe('who shares the bake', () => {
  it('the default preview does not bake the navmesh (it only unions the obstacles per colour); the navmesh layer bakes once and reuses it', () => {
    const m = model();
    const t = Territory.fromSpec('rect:2000x2000');
    renderMapView(m, t, { size: 500 });
    expect(buildStats.runs).toBe(0);
    renderMapView(m, t, { size: 500, layers: 'navmesh' });
    expect(buildStats.runs).toBe(1);
    renderMapView(m, t, { size: 500, layers: 'navmesh' });
    renderMapView(m, t, { size: 500 }); // the obstacle layer now reads the known bake
    expect(buildStats.runs).toBe(1);
  });

  it('a whole publish (compile -> validate -> preview) bakes the map ONCE, and so does a preview with heat and issues next to validate', async () => {
    const dirs = tempRoots();
    const cli = await makeCli(dirs);
    await cli('init', 'demo', '--territory', 'rect:4000x4000');
    fillDemo(dirs, 'demo');
    buildStats.runs = 0;
    const published = await cli('publish', 'demo', '--force');
    expect(published.exitCode, JSON.stringify(published.envelope.diagnostics)).toBe(0);
    expect(buildStats.runs).toBe(1);
    const before = buildStats.runs;
    await cli('validate', 'demo');
    await cli('query', 'demo', 'summary');
    await cli('preview', 'demo', '--layers', 'navmesh,heat,issues');
    expect(buildStats.runs).toBe(before); // everything above reads the bake publish made
  });
});
