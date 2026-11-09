// Every OPS- diagnostic code: registered, reachable, and carrying an agent-readable hint and a where.

import { describe, it, expect } from 'vitest';
import { codeCatalogue } from '../../lib/kernel/diagnostics.js';
import { OPS_CODES, CODE_HINTS } from '../../lib/ops/codes.js';
import { evalTarget } from '../../lib/ops/selectors.js';
import { Territory } from '../../lib/territory/Territory.js';
import { engine, failure, staticCheck, richModel, emptyModel, makeCtx, thrown } from './helpers.js';

const ZONE = (name, extra = {}) => ({ op: 'zone.add', as: 'z', name, shape: { type: 'regular', cx: 0, cy: 0, r: 80, sides: 5 }, ...extra });
const RING = { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 400, h: 400 }], b: [{ type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }] };

describe('OPS- codes: catalogue', () => {
  // The core keeps its 40 codes (001-021 errors, 101-119 warnings/info). Every later area (structures, water, shapes, scatter ...) registers its own
  // codes from its own file, so this test no longer pins the TOTAL or the contiguity of the numbers: it pins the core, and the rule every code obeys.
  it('registers the core codes: errors 001-021 and warnings/info 101-119, all with a summary', () => {
    const ops = codeCatalogue().filter((c) => c.code.startsWith('OPS-'));
    const core = ops.filter((c) => /^OPS-(0[0-2]\d|1[01]\d)$/.test(c.code) && c.code !== 'OPS-022');
    expect(core.filter((c) => c.level === 'error').map((c) => c.code)).toEqual(Array.from({ length: 21 }, (_, i) => `OPS-${String(i + 1).padStart(3, '0')}`));
    expect(core.filter((c) => c.level !== 'error').map((c) => c.code)).toEqual(Array.from({ length: 19 }, (_, i) => `OPS-${101 + i}`));
  });

  it('every OPS code of every area has a summary and a default hint, and every code of OPS_CODES is in the catalogue', () => {
    const ops = codeCatalogue().filter((c) => c.code.startsWith('OPS-'));
    expect(ops.length).toBeGreaterThanOrEqual(40);
    for (const c of ops) {
      expect(c.summary.length, c.code).toBeGreaterThan(10);
      if (c.level !== 'info') expect(CODE_HINTS[c.code], c.code).toMatch(/\w/); // errors and warnings tell the agent what to do next (info rows may stand alone)
    }
    const known = new Set(ops.map((c) => c.code));
    for (const code of Object.values(OPS_CODES)) expect(known.has(code), code).toBe(true);
  });

  it('every error code has a default hint', () => {
    for (const c of codeCatalogue().filter((x) => x.code.startsWith('OPS-') && x.level === 'error')) expect(CODE_HINTS[c.code], c.code).toMatch(/\w/);
  });
});

describe('OPS- errors: each is reachable and says what to do', () => {
  const scenarios = {
    'OPS-001': () => failure([{ op: 'road.add', as: 'r', path: [[0.2, 0.3], [0.4, 0.1]], width: 10, color: '#111111' }]),
    'OPS-002': () => failure([{ op: 'polygon.add', as: 'p', shape: '@nope' }]),
    'OPS-005': () => failure([{ op: 'shape.move', target: { name: 'Nobody' }, dx: 1, dy: 1 }]),
    'OPS-006': () => failure([{ op: 'select', as: 'p', selector: { kind: 'point' } }, { op: 'polygon.add', as: 'q', shape: '@p' }], { model: richModel() }),
    'OPS-007': () => failure([{ op: 'polygon.add', as: 'p', shape: RING, holes: 'error' }]),
    'OPS-008': () => failure([{ op: 'polygon.add', as: 'p', shape: { type: 'offset', of: { type: 'rect', cx: 0, cy: 0, w: 20, h: 20 }, delta: -50 } }]),
    'OPS-009': () => failure([{ op: 'polygon.add', as: 'p', shape: [[0, 0], [10, 10], [10, 0], [0, 10]] }]),
    'OPS-010': () => failure([ZONE('Twin'), { ...ZONE('Twin'), as: 'z2' }]),
    'OPS-011': () => failure([{ op: 'point.add', as: 'p', name: 'Spawn', kind: 'Spawn', at: [0, 0] }]),
    'OPS-012': () => failure([{ op: 'home.set', npc: ' Bob', at: [0, 0] }]),
    'OPS-013': () => failure([{ op: 'shape.delete', target: { name: 'Camp A' } }], { model: richModel() }),
    'OPS-014': () => {
      const m = emptyModel();
      m.bakedObstacles.push({ id: 'b', name: '', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], holes: [], color: '#5a463a' });
      return failure([{ op: 'shape.delete', target: { kind: 'bakedObstacle' } }], { model: m });
    },
    'OPS-015': () => failure([{ op: 'shape.set', target: { kind: 'rect', limit: 1 }, fields: { centerX: 5 } }], { model: richModel() }),
    'OPS-016': () => failure([{ op: 'spawn.set', at: [9000, 0] }]),
    'OPS-017': () => failure([{ op: 'colorZone.add', as: 'w', shape: { type: 'territory' }, color: '#111111' }], { territory: null }),
    'OPS-018': () => failure([ZONE('Two', { shape: { type: 'boolean', op: 'union', a: [{ type: 'rect', cx: 0, cy: 0, w: 50, h: 50 }, { type: 'rect', cx: 500, cy: 0, w: 50, h: 50 }] } })]),
  };
  for (const [code, run] of Object.entries(scenarios)) {
    it(`${code} carries a hint, an op-level where and a message that names ops[i] and the op`, () => {
      const d = run();
      expect(d.code).toBe(code);
      expect(d.level).toBe('error');
      expect(d.hint, 'hint').toMatch(/\w{4}/);
      expect(d.where, 'where').toBeDefined();
      expect(d.where.kind).toBeTruthy();
      expect(d.message).toMatch(/^ops\[\d+\] [a-zA-Z.]+: /);
      expect(d.message).toMatch(/^[\x20-\x7e]*$/); // ASCII only
    });
  }

  it('OPS-003 (duplicate "as") and OPS-019 (too many ops) are reported before anything runs, with a hint and where.index', () => {
    const dup = staticCheck([{ op: 'note', as: 'a', text: 'x' }, { op: 'note', as: 'a', text: 'y' }]);
    expect(dup.diagnostics[0]).toMatchObject({ code: 'OPS-003', level: 'error', where: { kind: 'op', index: 1, name: 'note' } });
    expect(dup.diagnostics[0].hint).toMatch(/unique/);
    const big = staticCheck(Array.from({ length: 501 }, () => ({ op: 'note', text: 'x' })));
    expect(big.diagnostics[0]).toMatchObject({ code: 'OPS-019', where: { kind: 'batch' } });
    expect(big.diagnostics[0].hint).toMatch(/split/);
  });

  it('OPS-004 (selector) is raised by the evaluator for a selector that slipped past the static check', () => {
    const err = thrown(() => evalTarget(makeCtx(richModel()), { bogus: 1 }, 'target'));
    expect(err.code).toBe('OPS-004');
    expect(err.hint).toMatch(/selector keys/);
    expect(err.where).toMatchObject({ kind: 'op', index: 0, name: 'test.op' });
  });

  it('OPS-019 also guards the number of created shapes (5000 per batch), failing early instead of building them', () => {
    const ops = [{ op: 'rect.add', as: 'base', cx: 0, cy: 0, w: 5, h: 5 }, { op: 'shape.duplicate', as: 'a', target: '@base', count: 200 }];
    for (let i = 0; i < 25; i++) ops.push({ op: 'shape.duplicate', as: `b${i}`, target: { kind: 'rect', limit: 1 }, count: 200 });
    const err = failure(ops);
    expect(err.code).toBe('OPS-019');
    expect(err.hint).toMatch(/smaller batches|fewer shapes/);
    const wide = failure([{ op: 'rect.add', as: 'base', cx: 0, cy: 0, w: 5, h: 5 }, { op: 'shape.duplicate', as: 'a', target: '@base', count: 200 }, { op: 'shape.duplicate', as: 'b', target: '@a', count: 200 }]);
    expect(wide.code).toBe('OPS-019');
    expect(wide.message).toContain('200 target(s) x 200 copies');
  });
});

describe('OPS- warnings and info are reachable', () => {
  const codesOf = (out) => out.diagnostics.map((d) => d.code);
  const has = (out, code) => {
    const d = out.diagnostics.find((x) => x.code === code);
    expect(d, code).toBeDefined();
    expect(d.where, `${code} where`).toBeDefined();
    return d;
  };

  it('101 / 102 territory, 103 rotation, 104 no as, 105 holes, 106 vertices, 107 selection, 108 nothing, 109 repaired', () => {
    expect(has(engine([{ op: 'rect.add', as: 'a', cx: 2000, cy: 0, w: 100, h: 100 }]), 'OPS-101').level).toBe('warn');
    expect(has(engine([{ op: 'rect.add', as: 'a', cx: 9000, cy: 0, w: 100, h: 100 }]), 'OPS-102').level).toBe('warn');
    expect(has(engine([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 100, h: 100, rot: 1.5 }]), 'OPS-103').level).toBe('warn');
    expect(has(engine([{ op: 'rect.add', cx: 0, cy: 0, w: 100, h: 100 }]), 'OPS-104').hint).toMatch(/as/);
    expect(has(engine([{ op: 'polygon.add', as: 'a', shape: RING }]), 'OPS-105').level).toBe('info');
    expect(has(engine([{ op: 'polygon.add', as: 'a', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 300, n: 256 } }]), 'OPS-106').level).toBe('warn');
    expect(has(engine([{ op: 'select', as: 's', selector: { kind: 'zone' } }]), 'OPS-107').level).toBe('warn');
    // a sliver thinner than one unit disappears when rounded to whole numbers: reported, never silent
    const nothing = engine([{ op: 'polygon.add', as: 'a', shape: { type: 'offset', of: { type: 'ellipse', cx: 0.3, cy: 0.3, rx: 300, ry: 1.2, n: 96 }, delta: -0.4, join: 'miter' } }]);
    expect(has(nothing, 'OPS-108').level).toBe('warn');
    expect(has(nothing, 'OPS-109').level).toBe('info');
  });

  it('110 map budget, 111 shared name, 112 no change, 113 grid snapped, 114 clipped, 115 no territory', () => {
    const many = engine([
      { op: 'rect.add', as: 'seed', cx: 0, cy: 0, w: 10, h: 10 },
      { op: 'shape.duplicate', as: 'a', target: '@seed', count: 200, offset: { dx: 20, dy: 0 } },
      { op: 'shape.duplicate', as: 'b', target: { kind: 'rect' }, count: 7, offset: { dx: 0, dy: 20 } },
    ]);
    expect(has(many, 'OPS-110').message).toMatch(/obstacles/);
    expect(has(engine([{ op: 'point.add', as: 'p', name: 'Mill', kind: 'Landmark', at: [0, 0] }, ZONE('Mill')]), 'OPS-111').level).toBe('warn');
    const first = engine([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 10, h: 10 }]);
    expect(has(engine([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 10, h: 10 }], { model: first.model }), 'OPS-112').level).toBe('info');
    expect(has(engine([{ op: 'grid.add', as: 'g', cx: 0, cy: 0, w: 110, h: 110, cellSize: 25 }]), 'OPS-113').level).toBe('info');
    expect(has(engine([{ op: 'polygon.add', as: 'a', shape: { type: 'rect', cx: 9000, cy: 0, w: 10, h: 10 } }], { policy: 'clip' }), 'OPS-114').level).toBe('info');
    expect(has(engine([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 10, h: 10 }], { territory: null }), 'OPS-115').level).toBe('info');
    expect(codesOf(many)).not.toContain('OPS-112');
    expect(Territory.fromSpec('rect:1000x1000').area).toBe(1000000);
  });
});
