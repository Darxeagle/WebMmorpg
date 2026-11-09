// lint.*: heuristic composition metrics, OFF by default (--lint), info level only. One failing and one passing fixture each.

import { describe, it, expect, beforeEach } from 'vitest';
import { clearContextCache } from '../../lib/validation/context.js';
import { mulberry32 } from '../../lib/kernel/rng.js';
import { cleanModel, validate, only, rect, square } from './helpers.js';

beforeEach(() => clearContextCache());

const lint = (model, options = {}) => validate(model, { lint: true, only: ['lint.*'], ...options });
const ids = (res) => res.findings.map((f) => f.id);

describe('lint is opt-in and informational', () => {
  it('without lint the metrics are skipped and listed as such; with it they only ever produce info', () => {
    const off = validate(cleanModel());
    expect(off.report.checksRun.some((id) => id.startsWith('lint.'))).toBe(false);
    expect(off.report.checksSkipped.filter((s) => s.id.startsWith('lint.')).every((s) => s.reason.includes('lint off'))).toBe(true);
    expect(off.report.lint).toBe(false);
    const on = lint(cleanModel((m) => { for (let i = 0; i < 12; i++) m.addRect(rect(-1500 + i * 100, -1500, 100, 100)); }));
    expect(on.report.lint).toBe(true);
    expect(on.report.checksRun.filter((id) => id.startsWith('lint.')).length).toBe(8);
    for (const f of on.findings) expect(f.severity).toBe('info');
    expect(on.report.ok).toBe(true);
  });
});

describe('lint.cover_ratio', () => {
  it('fires on a very empty map, quiet at a healthy cover', () => {
    expect(ids(lint(cleanModel()))).toContain('lint.cover_ratio');
    const covered = cleanModel((m) => m.addRect(rect(1000, 1000, 1200, 1200))); // ~9% of 16M
    expect(ids(lint(covered))).not.toContain('lint.cover_ratio');
  });
});

describe('lint.empty_blob', () => {
  it('fires on a huge empty circle, quiet when the threshold is above it', () => {
    const f = only(lint(cleanModel()), 'lint.empty_blob');
    expect(f).toHaveLength(1);
    expect(f[0].data.radius).toBeGreaterThan(1500);
    expect(only(lint(cleanModel(), { lintEmptyBlobRadius: 5000 }), 'lint.empty_blob')).toHaveLength(0);
  });
});

describe('lint.size_variety', () => {
  it('fires on 12 same-size obstacles, quiet with several size classes', () => {
    const same = cleanModel((m) => { for (let i = 0; i < 12; i++) m.addRect(rect(-1500 + i * 150, -1500, 100, 100)); });
    expect(ids(lint(same))).toContain('lint.size_variety');
    const varied = cleanModel((m) => {
      [30, 60, 120, 250].forEach((s, k) => { for (let i = 0; i < 3; i++) m.addRect(rect(-1500 + (k * 3 + i) * 150, -1500, s, s)); });
    });
    expect(ids(lint(varied))).not.toContain('lint.size_variety');
  });
});

describe('lint.rotation_variety', () => {
  it('fires when every rectangle is axis-aligned, quiet when one is rotated', () => {
    const grid = cleanModel((m) => { m.obstacleRects.length = 0; for (let i = 0; i < 8; i++) m.addRect(rect(-1500 + i * 150, -1500, 100, 80, i % 2 === 0 ? 0 : 90)); });
    expect(ids(lint(grid))).toContain('lint.rotation_variety');
    const turned = cleanModel((m) => { m.obstacleRects.length = 0; for (let i = 0; i < 8; i++) m.addRect(rect(-1500 + i * 150, -1500, 100, 80, i === 3 ? 33 : 0)); });
    expect(ids(lint(turned))).not.toContain('lint.rotation_variety');
  });
});

describe('lint.regularity', () => {
  it('fires on an evenly spaced lattice, quiet on clustered obstacles', () => {
    const lattice = cleanModel((m) => { m.obstacleRects.length = 0; for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) m.addRect(rect(-1200 + c * 800, -1200 + r * 800, 100, 100, 17)); });
    const f = only(lint(lattice), 'lint.regularity');
    expect(f).toHaveLength(1);
    expect(f[0].data.clarkEvans).toBeGreaterThan(1.3);
    const rnd = mulberry32(5);
    const clustered = cleanModel((m) => {
      m.obstacleRects.length = 0;
      for (let k = 0; k < 2; k++) for (let i = 0; i < 8; i++) m.addRect(rect(-1200 + k * 2000 + rnd() * 300, -1200 + rnd() * 300, 60 + rnd() * 40, 60 + rnd() * 40, 20));
    });
    expect(ids(lint(clustered))).not.toContain('lint.regularity');
  });
});

describe('lint.symmetry', () => {
  it('fires on a left-right mirrored layout, quiet on an asymmetric one', () => {
    const mirrored = cleanModel((m) => {
      m.obstacleRects.length = 0;
      for (let i = 0; i < 6; i++) { m.addRect(rect(300 + i * 250, -1000 + i * 90, 100, 100)); m.addRect(rect(-300 - i * 250, -1000 + i * 90, 100, 100)); }
    });
    const f = only(lint(mirrored), 'lint.symmetry');
    expect(f).toHaveLength(1);
    expect(f[0].data.symmetry).toBe('mirror left-right');
    const rnd = mulberry32(11);
    const asym = cleanModel((m) => { m.obstacleRects.length = 0; for (let i = 0; i < 12; i++) m.addRect(rect(-1500 + rnd() * 3000, -1500 + rnd() * 3000, 100, 100)); });
    expect(ids(lint(asym))).not.toContain('lint.symmetry');
  });
});

describe('lint.zone_shape_variety', () => {
  it('fires when all zones are the same shape family, quiet when compactness differs', () => {
    const squares = cleanModel((m) => { for (let i = 0; i < 4; i++) m.addZone(square(-1500 + i * 400, 1000, 100), `Square ${i}`, 'Camp'); });
    expect(ids(lint(squares))).toContain('lint.zone_shape_variety');
    const mixed = cleanModel((m) => {
      m.addZone(square(-1500, 1000, 100), 'Square', 'Camp');
      m.addZone([{ x: -1000, y: 1000 }, { x: -600, y: 1000 }, { x: -600, y: 1030 }, { x: -1000, y: 1030 }], 'Strip', 'Camp');
      m.addZone([{ x: 0, y: 1000 }, { x: 200, y: 1000 }, { x: 100, y: 1170 }], 'Triangle', 'Camp');
    });
    expect(ids(lint(mixed))).not.toContain('lint.zone_shape_variety');
  });
});

describe('lint.palette', () => {
  it('fires on a flat single-colour ground, quiet with a handful of colours', () => {
    expect(ids(lint(cleanModel()))).toContain('lint.palette');
    const coloured = cleanModel((m) => { ['#445566', '#667744', '#774466'].forEach((c, i) => m.addColorZone(square(-1000 + i * 600, -1000, 100), c)); });
    expect(ids(lint(coloured))).not.toContain('lint.palette');
  });
});
