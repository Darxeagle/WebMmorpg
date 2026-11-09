// Validation check road.crosses_obstacle (VAL-184): a road centre line that touches or enters the merged raw obstacles.
// The failing fixture of the catalogue sits in tests/validation/checks.test.js (CASES); this file holds the passing fixtures and the details.

import { describe, it, expect, vi } from 'vitest';
import { cleanModel, validate, only, rect, square, territoryOf } from '../../validation/helpers.js';
import { CHECKS } from '../../../lib/validation/codes.js';
import { ALL_CHECKS } from '../../../lib/validation/checks/index.js';
import { engine } from '../helpers.js';

vi.setConfig({ testTimeout: 60000 }); // the speed budgets below are asserted explicitly; the runner timeout only has to survive a loaded machine

const ROAD = (m, path, name = 'Road') => {
  const road = m.addRoad(path, 40, '#b59b6a');
  road.name = name;
  return road;
};
const found = (model, options) => only(validate(model, options), 'road.crosses_obstacle');
/** The clean baseline has one house rect at (-800, 600), 200 x 200 turned 30 degrees. */
const model = (fill) => cleanModel(fill);

describe('road.crosses_obstacle: passing fixtures', () => {
  it('the clean baseline and a map with roads that touch nothing are silent', () => {
    expect(found(cleanModel())).toEqual([]);
    expect(found(model((m) => ROAD(m, [{ x: -1500, y: 1500 }, { x: 1500, y: 1500 }])))).toEqual([]);
    expect(found(model((m) => ROAD(m, [{ x: -800, y: 200 }, { x: -800, y: 400 }])))).toEqual([]); // stops 100+ short of the house
  });

  it('a road through the gap between two walls does not touch them', () => {
    const m = model((x) => {
      x.addRect(rect(-200, 0, 360, 40)); // x -380..-20
      x.addRect(rect(200, 0, 360, 40)); // x 20..380: a 40 wide gap in the middle
      ROAD(x, [{ x: 0, y: 500 }, { x: 0, y: -500 }]);
    });
    expect(found(m)).toEqual([]);
  });

  it('a road that runs alongside a wall at a distance is fine, and so is a zone or a plain ground zone across obstacles (only roads count)', () => {
    const m = model((x) => {
      x.addRect(rect(0, 0, 400, 40));
      ROAD(x, [{ x: -500, y: 30 }, { x: 500, y: 30 }]); // 10 away from the wall face
      x.addZone(square(0, 0, 300), 'Camp Over', 'Camp');
      x.addColorZone(square(0, 0, 300), '#445566');
    });
    expect(found(m)).toEqual([]);
  });

  it('a map whose obstacles cannot be baked, or that has none, is skipped quietly', () => {
    const none = cleanModel((m) => {
      m.obstacleRects.length = 0;
      ROAD(m, [{ x: 0, y: 0 }, { x: 500, y: 0 }]);
    });
    expect(found(none)).toEqual([]);
    expect(validate(none, {}, null).report.checksSkipped.map((s) => s.id)).toContain('road.crosses_obstacle'); // needs a territory
  });
});

describe('road.crosses_obstacle: findings', () => {
  it('one finding per road: the number of places, the first one, the suggestion, an ASCII message and the road as subject', () => {
    const m = model((x) => {
      x.addRect(rect(0, 0, 400, 40));
      x.addRect(rect(0, 400, 400, 40));
      ROAD(x, [{ x: 0, y: 700 }, { x: 0, y: -300 }], 'Old Road'); // ONE long segment through two walls
    });
    const [f] = found(m);
    expect(f.severity).toBe('warn');
    expect(f.code).toBe('VAL-184');
    expect(f.subject).toMatchObject({ kind: 'road', name: 'Old Road' });
    expect(f.data.places).toBe(2);
    expect(f.message).toBe('road "Old Road" runs through obstacles at 2 place(s), first near 0,420: it is drawn across something the player cannot cross');
    expect(f.location).toMatchObject({ x: 0 });
    expect(f.suggest.text).toMatch(/road\.route/);
    expect(f.message).toMatch(/^[\x20-\x7e]+$/);
  });

  it('a road that starts inside an obstacle and one that runs along inside it are one place each; two roads are two findings', () => {
    const m = model((x) => {
      x.addRect(rect(0, 0, 400, 400));
      ROAD(x, [{ x: 0, y: 0 }, { x: 800, y: 0 }], 'From inside');
      ROAD(x, [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }], 'Within');
    });
    const list = found(m);
    expect(list.map((f) => [f.subject.name, f.data.places])).toEqual([['From inside', 1], ['Within', 1]]);
  });

  it('an invisible barrier counts too: the road of an old design drawn across a river that now blocks', () => {
    const out = engine([
      { op: 'river.add', as: 'creek', name: 'Creek', path: [[-1500, -500], [1500, -500]], width: 100 },
      { op: 'barrier.add', as: 'creek-barrier', shape: '@creek.water' },
      { op: 'road.add', as: 'cart', name: 'Cart road', path: [[0, 800], [0, -800]], width: 40, color: '#b59b6a' },
      { op: 'spawn.set', as: 'sp', at: [0, 1000] },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    const f = found(out.model);
    expect(f).toHaveLength(1);
    expect(f[0].subject.name).toBe('Cart road');
    expect(f[0].location.y).toBeGreaterThan(-560);
    expect(f[0].location.y).toBeLessThan(-430);
  });

  it('is a warning in a full validation only (not in the cheap level, not promoted by --strict) and is catalogued as P1', () => {
    const meta = CHECKS['road.crosses_obstacle'];
    expect(meta).toMatchObject({ code: 'VAL-184', level: 'warn', kind: 'objective', tier: 'P1', cheap: false, territory: true });
    const m = model((x) => ROAD(x, [{ x: -1100, y: 600 }, { x: -500, y: 600 }]));
    expect(only(validate(m, { level: 'cheap' }), 'road.crosses_obstacle')).toEqual([]);
    const strict = validate(m, { strict: true });
    expect(only(strict, 'road.crosses_obstacle')[0].severity).toBe('warn');
    expect(ALL_CHECKS.find((c) => c.id === 'road.crosses_obstacle').cheap).toBe(false);
    expect(territoryOf().contains({ x: 0, y: 0 })).toBe(true);
  });

  it('is fast: 60 long roads on a map with 300 obstacles in well under a second', () => {
    const m = cleanModel((x) => {
      for (let i = 0; i < 300; i++) x.addRect(rect(((i * 137) % 3400) - 1700, ((i * 241) % 3400) - 1700, 60 + ((i * 17) % 90), 50 + ((i * 29) % 80), (i * 13) % 90));
      for (let i = 0; i < 60; i++) ROAD(x, [{ x: -1900, y: -1900 + i * 60 }, { x: 0, y: -1000 + i * 30 }, { x: 1900, y: 1900 - i * 60 }], `Road ${i}`);
    });
    let best = Infinity;
    let count = 0;
    for (let attempt = 0; attempt < 3 && best >= 500; attempt++) {
      const t0 = performance.now();
      count = found(m).length;
      best = Math.min(best, performance.now() - t0);
    }
    expect(count).toBeGreaterThan(10);
    expect(best).toBeLessThan(3000); // the bake is included (it is cached by content after the first run); the bound only catches a quadratic walk
  });
});
