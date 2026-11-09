// Reproducibility gate of the `circle` / `contour` shape types: every arc and chained-path item of the two visual layers of the (since deleted) Python stand-in
// (walled_town in picture px, lakeside_monastery in world units) is converted to world units, built with the new shape types, rounded the way the emit layer
// rounds, and must equal the polygon apply_visual_layer.py stores for the same item: the same vertex list up to the cyclic start, the same winding.
// The Python output is the fixture tests/fixtures/arc_shapes_python.json, generated once from the stand-in on 2026-10-23 (its generator was deleted with the stand-in: the fixture is frozen data).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { RECT, polygonOp, polys } from './shapeHelpers.js';
import { makeCtx, emptyModel, engine } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { roundAndRepair } from '../../../lib/geom/clip.js';
import { polygonProblems } from '../../../lib/geom/poly.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { signedArea } from '../../../lib/bridge/editorBridge.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'arc_shapes_python.json');
const items = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

/**
 * Items whose Python polygon is itself degenerate (the layer was authored with a 0.2 px slip: the straight edges of "magic shop west" are at y = 299.8 and
 * the arcs start at y = 300, so the outline has zero-width spikes that overlap themselves). The Python script stores them as they are; the emit layer of the
 * toolkit repairs every ring (one self-union), so for these the expected polygon is the Python one repaired the same way. Nothing else may be degenerate.
 */
const DEGENERATE_IN_PYTHON = new Set(['walled_town: magic shop west']);
const expectedRing = (entry) => {
  const python = entry.points.map(([x, y]) => ({ x, y }));
  const problems = polygonProblems(python);
  const key = `${entry.map}: ${entry.name}`;
  if (!DEGENERATE_IN_PYTHON.has(key)) {
    expect(problems, `${key}: the Python polygon is expected to be simple`).toEqual([]);
    return python;
  }
  expect(problems.length, `${key}: the Python polygon is expected to be degenerate`).toBeGreaterThan(0);
  const repaired = roundAndRepair(python);
  expect(repaired, `${key}: repairing the Python polygon`).toHaveLength(1);
  return repaired[0];
};

/** Picture px -> world: ((p - origin) * scale), the mapping of the Python layer. */
function toWorld(entry) {
  const [ox, oy] = entry.origin;
  const sc = entry.scale;
  const pt = ([x, y]) => [(x - ox) * sc, (y - oy) * sc];
  const arcFields = (a) => ({ r: a.r * sc, ...(a.r2 !== undefined ? { r2: a.r2 * sc } : {}), ...(a.rot !== undefined ? { rot: a.rot } : {}), from: a.from, to: a.to, ...(a.step !== undefined ? { step: a.step } : {}) });
  if (entry.item.arc) {
    const a = entry.item.arc;
    const [cx, cy] = pt(a.c);
    return { type: 'circle', cx, cy, ...arcFields(a), ...(a.mode ? { mode: a.mode } : {}), ...(a.inner !== undefined ? { inner: a.inner * sc } : {}) };
  }
  return { type: 'contour', path: entry.item.path.map((el) => (el.line ? { line: pt(el.line) } : { arc: { c: pt(el.arc.c), ...arcFields(el.arc) } })) };
}

/** True when `b` is `a` started at another vertex (same order, same winding). */
function sameCycle(a, b) {
  const n = a.length;
  if (n !== b.length) return false;
  for (let shift = 0; shift < n; shift++) {
    let same = true;
    for (let i = 0; i < n && same; i++) same = a[(i + shift) % n].x === b[i].x && a[(i + shift) % n].y === b[i].y;
    if (same) return true;
  }
  return false;
}

describe('circle / contour reproduce the Python layer', () => {
  it('the fixture holds the 25 items of both layers', () => {
    expect(items).toHaveLength(25);
    expect(items.filter((e) => e.map === 'walled_town')).toHaveLength(17);
    expect(items.filter((e) => e.map === 'lakeside_monastery')).toHaveLength(8);
    expect(items.filter((e) => e.item.arc)).toHaveLength(7);
    expect(items.filter((e) => e.item.path)).toHaveLength(18);
  });

  describe.each(items.map((e) => [`${e.map}: ${e.name} (${e.item.arc ? 'circle' : 'contour'})`, e]))('%s', (_title, entry) => {
    const spec = toWorld(entry);
    it('resolves and rounds to the polygon of the Python script', () => {
      const region = resolveShape(makeCtx(emptyModel(), { territory: RECT }), spec, 'shape');
      expect(region).toHaveLength(1);
      const rings = roundAndRepair(region[0].points);
      expect(rings).toHaveLength(1);
      expect(signedArea(rings[0]) > 0, 'clockwise on screen').toBe(true);
      const expected = expectedRing(entry);
      expect(signedArea(expected) > 0, 'the Python polygon is clockwise too').toBe(true);
      expect(sameCycle(rings[0], expected), `vertex lists differ (ours ${rings[0].length}, python ${expected.length})`).toBe(true);
    });
  });

  it('applied as a real polygon.add on a big territory every item is stored as the Python polygon', () => {
    const territory = Territory.fromSpec('rect:14000x14000');
    const ops = items.map((e, i) => polygonOp(toWorld(e), { as: `item${i}`, kind: 'Building' }));
    const out = engine(ops, { territory });
    expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    const stored = polys(out.model);
    expect(stored).toHaveLength(items.length);
    stored.forEach((p, i) => {
      const expected = expectedRing(items[i]);
      expect(sameCycle(p.points, expected), `${items[i].map}: ${items[i].name}: vertex lists differ (stored ${p.points.length}, python ${expected.length})`).toBe(true);
    });
  });
});
