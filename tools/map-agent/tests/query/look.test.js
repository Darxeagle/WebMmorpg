// query and the parchment look: `list` (inventory), `at` and `measure` show heightCm, depthCm and drawnOnly where an obstacle has them, and nothing new where it has none.

import { describe, it, expect, beforeEach } from 'vitest';
import { list, at, measure } from '../../lib/query/index.js';
import { clearContextCache } from '../../lib/validation/context.js';
import { buildModel, square, rect, ctxOf } from '../validation/helpers.js';

beforeEach(() => clearContextCache());

const strip = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const FLAGS = { passable: true, shootThrough: true };

function ctx() {
  return ctxOf(buildModel((m) => {
    m.addColorZone(square(0, 0, 2000), '#3a4a30');
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    Object.assign(m.addPolygon(strip(-900, -900, 400, 300)), { name: 'Keep', kind: 'Building', color: '#b4846a', heightCm: 700, ...FLAGS });
    Object.assign(m.addPolygon(strip(-800, -800, 100, 100)), { name: 'Keep Yard', kind: 'Hole', depthCm: -40, color: '#c9b98f', ...FLAGS });
    Object.assign(m.addRect(rect(800, 600, 200, 200)), { name: 'Barn', kind: 'Wall' });
    Object.assign(m.addPolygon(strip(900, -900, 300, 200)), { name: 'Hedge', kind: 'Bushes', color: '#4b6b35', ...FLAGS });
  }));
}

describe('query shows the look fields', () => {
  it('list: heightCm, depthCm and drawnOnly next to the flags; nothing for an obstacle without them (a thicket is not drawn-only)', () => {
    const by = Object.fromEntries(list(ctx(), { kind: 'obstacle' }).items.map((i) => [i.name, i]));
    expect(by.Keep).toMatchObject({ subkind: 'Building', heightCm: 700, drawnOnly: true, passable: true, shootThrough: true });
    expect(by['Keep Yard']).toMatchObject({ subkind: 'Hole', depthCm: -40, drawnOnly: true });
    expect(by['Keep Yard'].heightCm).toBeUndefined();
    expect(by.Barn.heightCm).toBeUndefined();
    expect(by.Barn.depthCm).toBeUndefined();
    expect(by.Barn.drawnOnly).toBeUndefined();
    expect(by.Hedge.drawnOnly).toBeUndefined();
  });

  it('at: the obstacles under a point carry the same fields', () => {
    const r = at(ctx(), { x: -850, y: -650 });
    const keep = r.obstacles.find((o) => o.name === 'Keep');
    expect(keep).toMatchObject({ heightCm: 700, drawnOnly: true });
    const yard = at(ctx(), { x: -750, y: -750 }).obstacles.find((o) => o.name === 'Keep Yard');
    expect(yard).toMatchObject({ depthCm: -40, drawnOnly: true });
    expect(at(ctx(), { x: 800, y: 600 }).obstacles.find((o) => o.name === 'Barn').heightCm).toBeUndefined();
  });

  it('measure: heightCm, depthCm and drawnOnly of the object', () => {
    const keep = measure(ctx(), { name: 'Keep' }).objects[0];
    expect(keep).toMatchObject({ obstacleKind: 'Building', heightCm: 700, drawnOnly: true });
    const yard = measure(ctx(), { name: 'Keep Yard' }).objects[0];
    expect(yard).toMatchObject({ obstacleKind: 'Hole', depthCm: -40, drawnOnly: true });
    const barn = measure(ctx(), { name: 'Barn' }).objects[0];
    expect(barn.heightCm).toBeUndefined();
    expect(barn.drawnOnly).toBeUndefined();
  });
});
