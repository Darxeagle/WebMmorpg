// Registry-wide property test: every registered op (and every edit op on every shape kind) must keep the fields it
// does not own. A map is built, then EVERY shape gets probe fields (shade, weird), polygon vertices and road
// paths get extras, and the file gets a top-level extras key. After each op, run through the real CLI (apply ->
// commit -> map.json), all probes must still be there. New ops are covered automatically through listOps().

import { describe, it, expect } from 'vitest';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { listOps } from '../../lib/ops/library.js';
import { setup, richOps, batchOf } from './helpers.js';

const SHAPE_ARRAYS = ['obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'colorZones', 'bakedObstacles'];
const EXTRAS = { tiles: [1, 2, 3], nested: { keep: 'me' } };

/** Builds the base map through the CLI and injects the probes (through the document, like a hand edit would). */
async function probedMap() {
  const t = await setup();
  const base = await t.apply(batchOf(richOps('base-', ' Base')));
  expect(base.exitCode, JSON.stringify(base.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
  const doc = MapDocument.load(t.work);
  doc.model.bakedObstacles.push({ id: 'baked-probe', name: '', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }], holes: [], color: '#5a463a' });
  for (const name of SHAPE_ARRAYS) {
    for (const shape of doc.model[name]) {
      shape.shade = `probe-${shape.id.slice(0, 4)}`;
      shape.weird = { n: [1, 2], deep: { a: 'b' } };
      if (Array.isArray(shape.points) && shape.points.length > 0) shape.points[0].z = 7;
      if (shape.road) {
        shape.road.extra = { k: 1 };
        shape.road.path[0].z = 5;
      }
    }
  }
  doc.extras.futureLayer = EXTRAS;
  doc.commit('probes');
  return { t, before: t.readMap() };
}

/** Asserts that every probe of every surviving `before` shape is intact in `after` (except `allowed` field names). */
function expectProbes(before, after, { allowed = new Set(), mayVanish = false } = {}) {
  expect(after.futureLayer).toEqual(EXTRAS);
  for (const name of SHAPE_ARRAYS) {
    for (const b of before[name]) {
      const a = after[name].find((s) => s.id === b.id);
      if (!a) {
        expect(mayVanish, `${name} ${b.id} vanished`).toBe(true);
        continue;
      }
      if (!allowed.has('shade')) expect(a.shade, `${name} shade`).toBe(b.shade);
      expect(a.weird, `${name} weird`).toEqual(b.weird);
      const rewritten = allowed.has('geometry') && b.road;       // road.repel / road.trim make the strip and the path again: only what they were given survives vertex by vertex
      if (Array.isArray(b.points) && b.points.length > 0 && !rewritten) expect(a.points[0].z, `${name} vertex extra`).toBe(7);
      if (b.road) {
        expect(a.road.extra, 'road.extra').toEqual({ k: 1 });
        if (!rewritten) expect(a.road.path[0].z, 'road.path extra').toBe(5);
        expect(a.road.width).toBe(b.road.width);
      }
    }
  }
}

describe('unknown fields survive every registered op (examples from the catalogue)', () => {
  for (const entry of listOps()) {
    it(`${entry.name}`, async () => {
      const { t, before } = await probedMap();
      const op = entry.example;
      const res = await t.applyOps(op);
      expect(res.exitCode, JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      const after = t.readMap();
      const allowed = new Set(op.op === 'shape.set' ? Object.keys(op.fields) : []);
      if (op.op === 'road.repel' || op.op === 'road.trim') allowed.add('geometry');
      expectProbes(before, after, { allowed, mayVanish: op.op === 'shape.delete' });
      if (['create', 'select', 'meta'].includes(entry.kind) && op.op !== 'shape.duplicate') {
        // ops that only ADD must leave every existing shape exactly as it was
        for (const name of SHAPE_ARRAYS) for (const b of before[name]) expect(after[name].find((s) => s.id === b.id), `${name} ${b.id}`).toEqual(b);
      }
      if (op.op === 'shape.duplicate') {
        const copies = after.obstacleRects.filter((r) => !before.obstacleRects.some((b) => b.id === r.id));
        expect(copies.length).toBeGreaterThan(0);
        for (const c of copies) {
          expect(c.weird).toEqual({ n: [1, 2], deep: { a: 'b' } });
          expect(c.shade).toMatch(/^probe-/);
        }
      }
    });
  }
});

describe('every edit op on every shape kind keeps the fields it does not own', () => {
  const TARGETS = {
    rect: { kind: 'rect', limit: 1 },
    polygon: { kind: 'polygon', limit: 1 },
    grid: { kind: 'grid', limit: 1 },
    zone: { kind: 'zone', name: 'Camp A Base' },
    point: { kind: 'point', name: 'North Gate Base' },
    colorZone: { kind: 'colorZone', limit: 1 },
    road: { kind: 'road', limit: 1 },
  };
  const EDITS = {
    'shape.move': (target) => ({ op: 'shape.move', as: 'edited', target, dx: 17, dy: -9 }),
    'shape.rotate': (target) => ({ op: 'shape.rotate', as: 'edited', target, deg: 45 }),
    'shape.set': (target) => ({ op: 'shape.set', as: 'edited', target, fields: { tint: 'probe-tint' } }),
    'shape.reorder': (target) => ({ op: 'shape.reorder', target, to: 'back' }),
    'shape.duplicate': (target) => ({ op: 'shape.duplicate', as: 'edited', target, count: 1, offset: { dx: 300, dy: 300 } }),
  };
  for (const [opName, build] of Object.entries(EDITS)) {
    for (const [kind, target] of Object.entries(TARGETS)) {
      it(`${opName} on a ${kind}`, async () => {
        const { t, before } = await probedMap();
        const res = await t.applyOps(build(target));
        expect(res.exitCode, JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
        const after = t.readMap();
        expectProbes(before, after);
        if (opName === 'shape.duplicate') {
          // the copy of a road is still a road with its path; copies carry the probes of their source
          const arrayName = { rect: 'obstacleRects', polygon: 'obstaclePolygons', grid: 'grids', zone: 'zones', point: 'points', colorZone: 'colorZones', road: 'colorZones' }[kind];
          const added = after[arrayName].filter((s) => !before[arrayName].some((b) => b.id === s.id));
          expect(added).toHaveLength(1);
          expect(added[0].weird).toEqual({ n: [1, 2], deep: { a: 'b' } });
          if (kind === 'road') expect(added[0].road.path[0].z).toBe(5);
          if (kind !== 'point') {
            const src = before[arrayName].find((s) => s.id !== added[0].id && s.name === added[0].name.replace(/ \d+$/, ''));
            if (src && src.points) expect(added[0].points[0].z).toBe(7);
          }
        }
        if (opName === 'shape.set') {
          const kinds = { rect: 'obstacleRects', polygon: 'obstaclePolygons', grid: 'grids', zone: 'zones', point: 'points', colorZone: 'colorZones', road: 'colorZones' };
          expect(after[kinds[kind]].some((s) => s.tint === 'probe-tint')).toBe(true);
        }
      });
    }
  }
});

describe('a whole real-world style round trip keeps everything', () => {
  it('apply the same creating batch again over a probed map: replaced features are replaced, everything else is intact', async () => {
    const { t, before } = await probedMap();
    // a batch that re-creates only the tagged features "base-hut" and "base-wall-a"
    const ops = richOps('base-', ' Base').filter((o) => ['base-hut', 'base-wall-a'].includes(o.as));
    const res = await t.apply(batchOf(ops));
    expect(res.exitCode).toBe(0);
    const after = t.readMap();
    expect(after.futureLayer).toEqual(EXTRAS);
    // every shape that is not part of a replaced feature is byte-identical
    const replaced = new Set([...before.grids, ...before.obstacleRects.filter((r) => r.name === 'Wall A')].map((s) => s.id));
    for (const name of SHAPE_ARRAYS) {
      for (const b of before[name]) {
        if (replaced.has(b.id)) continue;
        expect(after[name].find((s) => s.id === b.id), `${name} ${b.id}`).toEqual(b);
      }
    }
  });
});
