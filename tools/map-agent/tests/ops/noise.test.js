// H4 (F14): expected outcomes are not warnings and are not repeated on every apply. A density-limited scatter (OPS-160) is info when at least half of "count" was
// placed; the INFO notices of an op that replaced its feature with an identical one (OPS-141 the barrier blocks sight, OPS-172 a gradient is shorter, OPS-160 as info ...)
// are said once, when the feature was made. Warnings and errors are always said.

import { describe, it, expect, vi } from 'vitest';
import { engine } from './helpers.js';
import { rock } from './scatter/scatterHelpers.js';
import { RIVER, RIVER_BARRIER, BLOB_TERRITORY } from './water/fixtures.js';

vi.setConfig({ testTimeout: 60000 });

const AREA = { type: 'ellipse', cx: 0, cy: 0, rx: 1500, ry: 1200 };
const scatter = (extra) => ({ op: 'scatter', as: 'rocks', template: rock(), area: AREA, ...extra });
const diag = (out, code) => out.diagnostics.find((d) => d.code === code);
const levels = (out, code) => out.diagnostics.filter((d) => d.code === code).map((d) => d.level);

describe('OPS-160: density-limited results are expected, real shortfalls stay warnings', () => {
  it('51 of 60 with the density field as the main reason: info', () => {
    const out = engine([scatter({ count: 60, maxAttempts: 1500, density: { noise: { scale: 500, min: 0.1, seed: 3 } } })]);
    expect(out.ops[0].summary).toMatch(/placed 51 of 60/);
    expect(levels(out, 'OPS-160')).toEqual(['info']);
    expect(out.ops[0].warning).toBeUndefined(); // an info is no "first warning code" of the op
  });

  it('fewer than half placed even though the density is the main reason: a warning (the count is well below what was asked)', () => {
    const out = engine([scatter({ count: 60, maxAttempts: 1000, density: { noise: { scale: 500, min: 0.2, seed: 3 } } })]);
    expect(out.ops[0].summary).toMatch(/placed 29 of 60/);
    expect(levels(out, 'OPS-160')).toEqual(['warn']);
    expect(out.ops[0].warning).toBe('OPS-160');
  });

  it('a shortfall that is not the density field (the instances fill the area: spacing) stays a warning', () => {
    const out = engine([scatter({ count: 60, area: { type: 'ellipse', cx: 0, cy: 0, rx: 250, ry: 200 }, spacing: 200 })]);
    expect(out.ops[0].details.placed).toBeLessThan(60);
    expect(levels(out, 'OPS-160')).toEqual(['warn']);
    expect(diag(out, 'OPS-160').message).toMatch(/rejected most: spacing/);
  });
});

describe('info notices are said once per feature, not on every apply', () => {
  const opts = { territory: BLOB_TERRITORY() };
  const ops = [RIVER, RIVER_BARRIER, scatter({ count: 60, maxAttempts: 1500, density: { noise: { scale: 500, min: 0.1, seed: 3 } } })];

  it('the first apply says OPS-141 (the barrier blocks sight) and OPS-160 (info); an identical re-apply says neither', () => {
    const first = engine(ops, opts);
    expect(first.ok, JSON.stringify(first.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    expect(levels(first, 'OPS-141')).toEqual(['info']);
    expect(levels(first, 'OPS-160')).toEqual(['info']);
    const again = engine(ops, { ...opts, model: first.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(levels(again, 'OPS-141')).toEqual([]);
    expect(levels(again, 'OPS-160')).toEqual([]);
    expect(again.diagnostics.some((d) => d.code === 'OPS-112')).toBe(true); // the batch-level "nothing changed" is still said
  });

  it('a feature that really changed says its notices again', () => {
    const first = engine(ops, opts);
    const wider = engine([{ ...RIVER, width: 150 }, RIVER_BARRIER, ops[2]], { ...opts, model: first.model });
    expect(levels(wider, 'OPS-141')).toEqual(['info']); // the barrier was re-laid: it changed
    expect(levels(wider, 'OPS-160')).toEqual([]); // the scatter did not change
  });

  it('a WARNING is repeated on every apply (a real shortfall stays visible)', () => {
    const warn = [scatter({ count: 60, area: { type: 'ellipse', cx: 0, cy: 0, rx: 250, ry: 200 }, spacing: 200 })];
    const first = engine(warn);
    const again = engine(warn, { model: first.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(levels(again, 'OPS-160')).toEqual(['warn']);
  });
});
