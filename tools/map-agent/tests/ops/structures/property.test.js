// Property tests: random (but seeded, so repeatable) walls, fences, rooms, buildings and corridors. Whatever the parameters, an op either builds clean geometry or
// refuses with a coded error; it never crashes, never emits a bad ring, never makes an opening narrower than asked, and validation finds nothing wrong.

import { describe, it, expect } from 'vitest';
import { engine } from '../helpers.js';
import { mulberry32 } from '../../../lib/kernel/rng.js';
import { badFindings, ringProblems, clearWidth, SPAWN } from './helpers.js';

const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
const between = (rnd, a, b) => a + rnd() * (b - a);
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function randomOutline(rnd, at) {
  const kind = pick(rnd, ['regular', 'ellipse', 'blob', 'rect']);
  if (kind === 'regular') return { type: 'regular', at, r: Math.round(between(rnd, 260, 600)), sides: pick(rnd, [5, 6, 8, 10, 12]), rot: Math.round(between(rnd, 0, 90)) };
  if (kind === 'ellipse') return { type: 'ellipse', at, rx: Math.round(between(rnd, 280, 650)), ry: Math.round(between(rnd, 260, 500)), rot: Math.round(between(rnd, 0, 180)) };
  if (kind === 'rect') return { type: 'rect', at, w: Math.round(between(rnd, 500, 1000)), h: Math.round(between(rnd, 450, 800)), rot: Math.round(between(rnd, 0, 90)) };
  return { type: 'blob', at, rx: Math.round(between(rnd, 320, 600)), ry: Math.round(between(rnd, 300, 500)), roughness: between(rnd, 0.05, 0.3), seed: Math.round(between(rnd, 1, 999)) };
}

function randomGap(rnd, closed, width) {
  const keys = closed ? ['dir', 'angle', 't', 'dist', 'near'] : ['t', 'dist', 'near'];
  const key = pick(rnd, keys);
  if (key === 'dir') return { dir: pick(rnd, DIRS), width };
  if (key === 'angle') return { angle: Math.round(between(rnd, 0, 359)), width };
  if (key === 't') return { t: Math.round(between(rnd, 0.03, 0.97) * 100) / 100, width };
  if (key === 'dist') return { dist: Math.round(between(rnd, 40, 900)), width };
  return { near: [Math.round(between(rnd, -500, 500)), Math.round(between(rnd, -500, 500))], width };
}

/** Non-overlapping gaps are not guaranteed: overlapping ones merge (a warning), and the merged opening is wider, never narrower. */
describe('wall.add and fence.add: random closed and open walls', () => {
  for (let seed = 1; seed <= Number(process.env.FUZZ ?? 40); seed++) {
    it(`case ${seed}`, () => {
      const rnd = mulberry32(seed * 7919);
      const closed = rnd() < 0.7;
      const fence = rnd() < 0.3;
      const thickness = fence ? Math.round(between(rnd, 4, 14)) : Math.round(between(rnd, 12, 60));
      const at = [Math.round(between(rnd, -800, 800)), Math.round(between(rnd, -800, 800))];
      const nGaps = Math.floor(rnd() * 4);
      const gaps = Array.from({ length: nGaps }, () => randomGap(rnd, closed, pick(rnd, [75, 90, 100, 120, 150])));
      const line = closed ? { outline: randomOutline(rnd, at) } : { path: [[at[0] - 500, at[1]], [at[0] - 150, at[1] + 200], [at[0] + 200, at[1] - 150], [at[0] + 550, at[1] + 50]] };
      const base = { as: 'w', ...line, gaps, ...(rnd() < 0.4 ? { smooth: true } : {}) };
      const op = fence ? { op: 'fence.add', ...base, rail: thickness } : { op: 'wall.add', ...base, thickness, ...(rnd() < 0.3 ? { towers: { corners: rnd() < 0.5, gates: true, size: Math.max(thickness * 2, 40) } } : {}) };
      const out = engine([SPAWN, op]);
      if (!out.ok) {
        const err = out.diagnostics.find((d) => d.level === 'error');
        expect(err.code, JSON.stringify(err)).toMatch(/^OPS-(120|121|009|008|018)$/); // a coded refusal, never an internal error
        return;
      }
      expect(ringProblems(out.model), JSON.stringify(op)).toEqual([]);
      const merged = out.diagnostics.some((d) => d.code === 'OPS-123');
      if (!merged) {
        for (const g of out.ops[1].details.gaps) {
          // a gap at an END of an open wall just shortens it: there is no second face to measure against
          const atEnd = !closed && [line.path[0], line.path.at(-1)].some(([x, y]) => Math.hypot(g.x - x, g.y - y) < g.width);
          if (atEnd) continue;
          const clear = clearWidth(out.model, g, thickness, fence ? 20 : 0);
          expect(clear, `${JSON.stringify(g)} in ${JSON.stringify(op)}`).toBeGreaterThanOrEqual(g.width - 0.05);
        }
      }
      expect(badFindings(out.model).filter((f) => !/^reach\.(island|point_unreachable|zone_)/.test(f)), JSON.stringify(op)).toEqual([]);
    });
  }
});

describe('room.add: random rooms', () => {
  for (let seed = 1; seed <= Number(process.env.FUZZ ?? 20); seed++) {
    it(`case ${seed}`, () => {
      const rnd = mulberry32(seed * 104729);
      const thickness = Math.round(between(rnd, 12, 40));
      const w = Math.round(between(rnd, 260, 900));
      const h = Math.round(between(rnd, 220, 700));
      const sides = ['N', 'E', 'S', 'W'].filter(() => rnd() < 0.6);
      const doors = sides.map((side) => ({ side, width: pick(rnd, [75, 90, 120]), offset: Math.round(between(rnd, -40, 40)) }));
      const op = { op: 'room.add', as: 'r', at: [Math.round(between(rnd, -600, 600)), Math.round(between(rnd, -600, 600))], w, h, rot: Math.round(between(rnd, 0, 359) * 10) / 10, thickness, doors };
      const out = engine([SPAWN, op]);
      if (!out.ok) {
        expect(out.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-128');
        return;
      }
      expect(ringProblems(out.model), JSON.stringify(op)).toEqual([]);
      for (const g of out.ops[1].details.doors) expect(clearWidth(out.model, g, thickness), JSON.stringify(g)).toBeGreaterThanOrEqual(g.width - 0.05);
      expect(badFindings(out.model).filter((f) => !f.startsWith('reach.island')), JSON.stringify(op)).toEqual([]);
    });
  }
});

describe('building.add: random houses', () => {
  for (let seed = 1; seed <= Number(process.env.FUZZ ?? 25); seed++) {
    it(`case ${seed}`, () => {
      const rnd = mulberry32(seed * 15485863);
      const op = {
        op: 'building.add',
        as: 'b',
        name: 'Random House',
        at: [Math.round(between(rnd, -800, 800)), Math.round(between(rnd, -800, 800))],
        ...(rnd() < 0.5 ? { size: pick(rnd, [125, 150, 175, 200, 225, 250, 300]) } : { w: pick(rnd, [175, 225, 275]), h: pick(rnd, [150, 175, 225]) }),
        face: rnd() < 0.5 ? pick(rnd, DIRS) : Math.round(between(rnd, 0, 359)),
        ...(rnd() < 0.3 ? { ruin: { breaches: pick(rnd, [1, 2, 3]), runCells: pick(rnd, [3, 4]) }, floor: false } : {}),
        ...(rnd() < 0.2 ? { door: { width: pick(rnd, [75, 100, 125]) } } : {}),
      };
      const out = engine([SPAWN, op]);
      if (!out.ok) {
        expect(out.diagnostics.find((d) => d.level === 'error').code, JSON.stringify(op)).toBe('OPS-124');
        return;
      }
      expect(ringProblems(out.model), JSON.stringify(op)).toEqual([]);
      expect(badFindings(out.model), JSON.stringify(op)).toEqual([]);
    });
  }
});

describe('corridor.add: random lanes', () => {
  for (let seed = 1; seed <= Number(process.env.FUZZ ?? 15); seed++) {
    it(`case ${seed}`, () => {
      const rnd = mulberry32(seed * 86028121);
      const x = Math.round(between(rnd, -900, 300));
      const y = Math.round(between(rnd, -600, 600));
      const path = [[x, y], [x + Math.round(between(rnd, 200, 500)), y + Math.round(between(rnd, -200, 200))], [x + Math.round(between(rnd, 600, 900)), y + Math.round(between(rnd, -300, 300))]];
      const op = { op: 'corridor.add', as: 'c', path, width: pick(rnd, [90, 110, 140]), wall: Math.round(between(rnd, 15, 40)), ends: pick(rnd, ['open', 'closed', { start: 'closed', end: 'open' }]), ...(rnd() < 0.4 ? { smooth: true } : {}) };
      const out = engine([SPAWN, op]);
      expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
      expect(ringProblems(out.model), JSON.stringify(op)).toEqual([]);
      expect(badFindings(out.model).filter((f) => !f.startsWith('reach.island')), JSON.stringify(op)).toEqual([]);
    });
  }
});

describe('settlement.add: random hamlets', () => {
  const NAMES = ["Elder Maren's House", "Torvin's Smithy", 'Ashen Longhouse', 'Brewer House', 'Granary Keeper', 'Old Mill', 'Chapel', 'Tannery'];
  for (let seed = 1; seed <= Number(process.env.FUZZ ?? 25) / 2; seed++) {
    it(`case ${seed}`, () => {
      const rnd = mulberry32(seed * 49979687);
      const count = 2 + Math.floor(rnd() * 4);
      const gates = Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, i) => ({ dir: DIRS[(Math.floor(rnd() * 8) + i * 3) % 8], width: pick(rnd, [75, 90, 110]), ...(rnd() < 0.3 ? { guards: pick(rnd, [1, 2]) } : {}) }));
      // gates on the same side are merged by the engine: keep the directions apart
      const seen = new Set();
      const apart = gates.filter((g) => !seen.has(g.dir) && seen.add(g.dir));
      const op = {
        op: 'settlement.add',
        as: 'h',
        name: 'Random Hamlet',
        at: [Math.round(between(rnd, -300, 300)), Math.round(between(rnd, -300, 300))],
        radius: Math.round(between(rnd, 600, 800) / 25) * 25,
        gates: apart,
        plaza: { r: Math.round(between(rnd, 60, 140)), ...(rnd() < 0.3 ? { zone: 'Random Market' } : {}) },
        buildings: NAMES.slice(0, count).map((name) => ({ name, size: pick(rnd, [175, 175, 225]), ...(rnd() < 0.2 ? { ruin: { breaches: 2 }, floor: false } : {}) })),
        ...(rnd() < 0.3 ? { smooth: true } : {}),
        ...(rnd() < 0.3 ? { wall: { thickness: pick(rnd, [20, 25, 35]), towers: { gates: true, corners: rnd() < 0.5 } } } : {}),
        onFail: 'skip',
      };
      const out = engine([SPAWN, op], { seed });
      expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
      expect(ringProblems(out.model), JSON.stringify(op)).toEqual([]);
      expect(badFindings(out.model), JSON.stringify(op)).toEqual([]);
    });
  }
});
