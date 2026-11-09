import { describe, it, expect } from 'vitest';
import { groundProblem, analyzeGround } from '../../lib/preview/fidelity.js';
import { emptyModel, seeded, sq } from './helpers.js';

describe('groundProblem (what the Godot client cannot triangulate)', () => {
  it('accepts simple polygons, convex or concave, with or without a duplicate vertex', () => {
    expect(groundProblem(sq(0, 0, 10, 10))).toBeNull();
    expect(groundProblem([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 3 }, { x: 0, y: 10 }])).toBeNull();
    expect(groundProblem([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBeNull();
    expect(groundProblem([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 0 }])).toBeNull(); // repeated closing vertex
  });

  it('flags crossing edges, too few vertices, zero area, non-finite coordinates and non-arrays', () => {
    expect(groundProblem([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe('self-intersection');
    expect(groundProblem([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toBe('too-few-vertices');
    expect(groundProblem([])).toBe('too-few-vertices');
    expect(groundProblem([{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 10 }])).toBe('zero-area');
    expect(groundProblem([{ x: 0, y: 0 }, { x: 0.05, y: 0 }, { x: 0, y: 0.05 }])).toBe('zero-area'); // under 0.01 u2
    expect(groundProblem([{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 4, y: 4 }])).toBe('non-finite');
    expect(groundProblem(null)).toBe('too-few-vertices');
  });

  it('a duplicate vertex does not hide a real crossing', () => {
    expect(groundProblem([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe('self-intersection');
  });

  it('an outline that merely touches itself is not fillable (the shared predicate with touching: true)', () => {
    expect(groundProblem([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 0 }, { x: 0, y: 10 }])).toBe('self-intersection');
  });
});

describe('analyzeGround', () => {
  it('lists colorZones and roads in painter order with bounds and problems', () => {
    const model = seeded(emptyModel(), (m) => {
      m.addColorZone(sq(0, 0, 10, 10), '#111111');
      m.addColorZone([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }], '#222222');
      m.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], 10, '#333333');
    });
    const entries = analyzeGround(model);
    expect(entries.map((e) => e.shape.kind)).toEqual(['colorZone', 'colorZone', 'road']);
    expect(entries.map((e) => e.problem)).toEqual([null, 'self-intersection', null]);
    expect(entries[0].bounds).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
  });

  it('lists them in PAINT order: height ascending, then order ascending, then the array position', () => {
    const model = seeded(emptyModel(), (m) => {
      const name = (z, n) => Object.assign(z, { name: n });
      name(Object.assign(m.addColorZone(sq(0, 0, 10, 10), '#111111'), { height: 400 }), 'cliff');
      name(m.addColorZone(sq(0, 0, 10, 10), '#222222'), 'ground');
      name(Object.assign(m.addColorZone(sq(0, 0, 10, 10), '#333333'), { height: -200 }), 'sea');
      name(Object.assign(m.addColorZone(sq(0, 0, 10, 10), '#444444'), { order: -1 }), 'under');
      name(Object.assign(m.addColorZone(sq(0, 0, 10, 10), '#555555'), { height: 400, order: 1 }), 'cliff top');
      name(m.addColorZone(sq(0, 0, 10, 10), '#666666'), 'ground 2');
    });
    expect(analyzeGround(model).map((e) => e.shape.name)).toEqual(['sea', 'under', 'ground', 'ground 2', 'cliff', 'cliff top']);
  });
});
