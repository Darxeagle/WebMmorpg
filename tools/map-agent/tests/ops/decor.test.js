// Decor in the ops: decor.add (one, a list, along a path), the decor template of scatter, shape.set on decor, the generic edit ops on decor, the errors, and
// the replay / determinism rules. The registry is always the fixture of helpers/decorRegistry.js (bush walk-through, haystack and hay_bales solid, signpost and
// signboard block walking only, woodpile and log_pile solid), never the real shared/maps/decor_registry.json.

import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, setup, emptyModel, codes } from './helpers.js';
import { fixtureDecor, decorJson, writeDecorRegistry } from '../helpers/decorRegistry.js';
import { tempDir } from '../helpers/tmp.js';
import { Territory } from '../../lib/territory/Territory.js';
import { decorFootprintPolygon } from '../../lib/bridge/editorBridge.js';
import { DECOR_LIMIT } from '../../lib/kernel/limits.js';

const ok = (out) => {
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const decorOf = (out) => out.model.decor;
const types = fixtureDecor().decorTypes;

describe('decor.add: one, a list, along a path', () => {
  it('at: one prop at a point, the foot point, whole numbers, no optional key that is not set', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'sign', type: 'signpost', at: [100.4, -20.6] }]));
    expect(decorOf(out)).toHaveLength(1);
    const [d] = decorOf(out);
    expect(d).toMatchObject({ type: 'signpost', x: 100, y: -21 });
    expect(Object.keys(d).sort()).toEqual(['groupId', 'id', 'type', 'x', 'y']);
    expect(out.ops[0].summary).toMatch(/placed 1 signpost/);
  });

  it('points: one prop per point, in order; "@name" and selectors work as points', () => {
    const base = ok(engine([{ op: 'spawn.set', at: [300, 200] }]));
    const out = ok(engine([{ op: 'decor.add', as: 'p', type: 'bush', points: [[0, 0], '@Spawn', { x: 5, y: 6 }] }], { model: base.model }));
    expect(decorOf(out).map((d) => [d.x, d.y])).toEqual([[0, 0], [300, 200], [5, 6]]);
  });

  it('along: one prop every `spacing` along the path, from `start`, keeping `end` free; jitter moves them a little, seeded', () => {
    const plain = ok(engine([{ op: 'decor.add', as: 'row', type: 'haystack', along: { path: [[-300, 0], [300, 0]], spacing: 200 } }]));
    expect(decorOf(plain).map((d) => [d.x, d.y])).toEqual([[-300, 0], [-100, 0], [100, 0], [300, 0]]);
    const trimmed = ok(engine([{ op: 'decor.add', as: 'row', type: 'haystack', along: { path: [[-300, 0], [300, 0]], spacing: 200, start: 100, end: 150 } }]));
    expect(decorOf(trimmed).map((d) => d.x)).toEqual([-200, 0]);
    const loose = ok(engine([{ op: 'decor.add', as: 'row', type: 'haystack', along: { path: [[-300, 0], [300, 0]], spacing: 200, jitter: 12 } }]));
    expect(decorOf(loose).every((d, i) => Math.abs(d.x - plain.model.decor[i].x) <= 12 && Math.abs(d.y) <= 12)).toBe(true);
    expect(decorOf(loose).some((d) => d.y !== 0)).toBe(true);
    const again = ok(engine([{ op: 'decor.add', as: 'row', type: 'haystack', along: { path: [[-300, 0], [300, 0]], spacing: 200, jitter: 12 } }]));
    expect(decorOf(again)).toEqual(decorOf(loose));
  });

  it('along a closed ring wraps around without repeating the first prop', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'ring', type: 'bush', along: { path: [[0, 0], [400, 0], [400, 400], [0, 400]], spacing: 400, closed: true } }]));
    expect(decorOf(out)).toHaveLength(4);
  });

  it('exactly one of at / points / along', () => {
    expect(staticCheck([{ op: 'decor.add', type: 'bush' }]).errors[0].message).toMatch(/give exactly one of "at", "points", "along" \(got none\)/);
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0], points: [[1, 1]] }]).errors[0].message).toMatch(/got at \+ points/);
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0] }]).errors).toEqual([]);
  });

  it('scale (a number or a range), flip (true / "random"), colour (a hex, a palette): stored only when they say something', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'mix', type: 'bush', points: [[0, 0], [100, 0], [200, 0], [300, 0], [400, 0], [500, 0]], scale: [0.8, 1.4], flip: 'random', color: ['#5a6741', '#6a7751'], colorBy: 'cycle' }]));
    const list = decorOf(out);
    expect(list.every((d) => d.scale >= 0.8 && d.scale <= 1.4 && Number.isInteger(Math.round(d.scale * 100)))).toBe(true);
    expect(list.some((d) => d.flip === true)).toBe(true);
    expect(list.every((d) => d.flip === undefined || d.flip === true)).toBe(true); // only true is stored
    expect(list.map((d) => d.color)).toEqual(['#5a6741', '#6a7751', '#5a6741', '#6a7751', '#5a6741', '#6a7751']);
    const plain = ok(engine([{ op: 'decor.add', as: 'one', type: 'bush', at: [0, 0], scale: 1, flip: false }]));
    expect(Object.keys(decorOf(plain)[0]).sort()).toEqual(['groupId', 'id', 'type', 'x', 'y']);
  });

  it('a decor colour is written #rrggbb (short forms expand, alpha is dropped, upper case goes lower)', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'c', type: 'bush', points: [[0, 0], [10, 0], [20, 0]], color: ['#ABC', '#112233cc', '#C8A24A'], colorBy: 'cycle' }]));
    expect(decorOf(out).map((d) => d.color)).toEqual(['#aabbcc', '#112233', '#c8a24a']);
  });

  it('name: a pattern with {n} numbers the props from 1', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'n', type: 'bush', points: [[0, 0], [10, 0]], name: 'Hedge {n}' }]));
    expect(decorOf(out).map((d) => d.name)).toEqual(['Hedge 1', 'Hedge 2']);
  });

  it('the flags override the type and are stored only when they differ from its default', () => {
    const out = ok(engine([
      { op: 'decor.add', as: 'a', type: 'haystack', at: [0, 0], passable: true, shootThrough: false }, // passable differs, shootThrough equals the default
      { op: 'decor.add', as: 'b', type: 'bush', at: [100, 0], passable: false, shootThrough: true }, // passable differs
      { op: 'decor.add', as: 'c', type: 'signpost', at: [200, 0], passable: false, shootThrough: true }, // both equal the defaults
    ]));
    const [a, b, c] = decorOf(out);
    expect(a).toMatchObject({ passable: true });
    expect('shootThrough' in a).toBe(false);
    expect(b).toMatchObject({ passable: false });
    expect('shootThrough' in b).toBe(false);
    expect('passable' in c || 'shootThrough' in c).toBe(false);
  });

  it('edgeMargin drops positions outside or too near the territory edge and says so', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'edge', type: 'bush', points: [[0, 0], [1950, 0], [3000, 0]], edgeMargin: 100 }]));
    expect(decorOf(out).map((d) => d.x)).toEqual([0]);
    expect(out.ops[0].summary).toMatch(/dropped 2/);
    const none = ok(engine([{ op: 'decor.add', as: 'edge', type: 'bush', points: [[3000, 0]], edgeMargin: 10 }]));
    expect(decorOf(none)).toHaveLength(0);
    expect(codes(none)).toContain('OPS-108');
  });

  it('a position outside the territory is reported by the territory policy (a point is either in or out), a blocking prop included', () => {
    const out = ok(engine([{ op: 'decor.add', as: 'out', type: 'haystack', at: [3500, 0] }]));
    expect(codes(out)).toContain('OPS-102');
    const refused = engine([{ op: 'decor.add', as: 'out', type: 'haystack', at: [3500, 0] }], { policy: { decor: 'error' } });
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-016');
  });
});

describe('decor.add: errors', () => {
  it('an unknown type is OPS-187 with the close ids and the list', () => {
    const d = failure([{ op: 'decor.add', as: 'x', type: 'haystak', at: [0, 0] }]);
    expect(d).toMatchObject({ code: 'OPS-187', level: 'error', where: { kind: 'op', index: 0, name: 'decor.add' } });
    expect(d.message).toMatch(/^ops\[0\] decor\.add: type: "haystak" is not a decor type \(did you mean "haystack"\?\)$/);
    expect(d.hint).toContain('bush, haystack, hay_bales, signpost, signboard, woodpile, log_pile');
    expect(d.hint).toContain('query <map> decor');
  });

  it('a group word suggests its members; a missing registry is OPS-188 and nothing is written', () => {
    expect(failure([{ op: 'decor.add', as: 'x', type: 'firewood', at: [0, 0] }]).message).toMatch(/did you mean "woodpile" or "log_pile"/);
    const d = failure([{ op: 'decor.add', as: 'x', type: 'bush', at: [0, 0] }], { decorRegistry: path.join(tempDir(), 'no-such-registry.json') });
    expect(d.code).toBe('OPS-188');
    expect(d.message).toMatch(/does not exist/);
    expect(d.hint).toContain('MAP_AGENT_DECOR');
  });

  it('bad scale / flip / colour are static errors naming the field', () => {
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0], scale: 2 }]).errors[0]).toMatchObject({ path: 'ops[0].scale' });
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0], scale: [1.4, 0.8] }]).errors[0]).toMatchObject({ path: 'ops[0].scale' });
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0], flip: 'yes' }]).errors[0]).toMatchObject({ path: 'ops[0].flip' });
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0], color: 'green' }]).errors[0]).toMatchObject({ path: 'ops[0].color' });
    expect(staticCheck([{ op: 'decor.add', type: 'bush', at: [0, 0], colorBy: 'noise' }]).errors[0]).toMatchObject({ path: 'ops[0].colorBy' });
    expect(staticCheck([{ op: 'decor.add', type: 'bush', along: { path: [[0, 0], [10, 0]], spacing: 1 } }]).errors[0].path).toMatch(/along\.spacing/);
  });

  it('the registry is not read for a batch that does not use decor', () => {
    const out = ok(engine([{ op: 'spawn.set', at: [0, 0] }], { decorRegistry: path.join(tempDir(), 'no-such-registry.json') }));
    expect(out.model.decor).toEqual([]);
  });
});

describe('replay, ids and features', () => {
  const batch = [
    { op: 'decor.add', as: 'stacks', type: 'haystack', along: { path: [[-600, 400], [600, 400]], spacing: 150, jitter: 6 }, scale: [0.9, 1.2], flip: 'random', color: { base: '#c8a24a', variants: 3 }, colorBy: 'random' },
    { op: 'decor.add', as: 'sign', type: 'signpost', at: [0, 100] },
  ];

  it('applying the batch again changes nothing (byte-identical, OPS-112)', () => {
    const first = ok(engine(batch));
    const second = ok(engine(batch, { model: first.model }));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codes(second)).toContain('OPS-112');
    expect(JSON.stringify(second.model.toJSON())).toBe(JSON.stringify(first.model.toJSON()));
  });

  it('all props of one op are one feature (`as`), replaced as a whole; fewer props at the end leave the earlier ones where they were', () => {
    const first = ok(engine([{ op: 'decor.add', as: 'row', type: 'bush', along: { path: [[0, 0], [900, 0]], spacing: 100, jitter: 5 } }]));
    expect(first.model.groups.filter((g) => g.genTag === 'row')[0].memberIds).toHaveLength(10);
    const shorter = ok(engine([{ op: 'decor.add', as: 'row', type: 'bush', along: { path: [[0, 0], [500, 0]], spacing: 100, jitter: 5 } }], { model: first.model }));
    expect(decorOf(shorter)).toHaveLength(6);
    for (const d of decorOf(shorter)) expect(decorOf(first).find((o) => o.id === d.id)).toEqual(d); // same ids, same positions
  });

  it('a seed moves jitter and random colours, never ids', () => {
    const a = ok(engine(batch, { seed: 1 }));
    const b = ok(engine(batch, { seed: 2 }));
    expect(decorOf(a).map((d) => d.id)).toEqual(decorOf(b).map((d) => d.id));
    expect(JSON.stringify(decorOf(a))).not.toBe(JSON.stringify(decorOf(b)));
  });

  it('props are never given a role (the map entry keeps the contract shape)', () => {
    const out = ok(engine(batch));
    expect(decorOf(out).every((d) => !('role' in d))).toBe(true);
  });
});

describe('the edit ops on decor', () => {
  const placed = () => ok(engine([
    { op: 'decor.add', as: 'a', type: 'haystack', at: [100, 100] },
    { op: 'decor.add', as: 'b', type: 'bush', points: [[300, 100], [400, 100]] },
    { op: 'decor.add', as: 'c', type: 'signpost', at: [500, 100], color: '#8a6a45' },
  ]));

  it('shape.move moves by dx/dy or to a point; several targets move rigidly', () => {
    const out = ok(engine([{ op: 'shape.move', target: '@b', dx: 10, dy: -5 }], { model: placed().model }));
    expect(decorOf(out).filter((d) => d.type === 'bush').map((d) => [d.x, d.y])).toEqual([[310, 95], [410, 95]]);
    const to = ok(engine([{ op: 'shape.move', target: '@a', to: [0, 0] }], { model: placed().model }));
    expect(decorOf(to)[0]).toMatchObject({ x: 0, y: 0 });
  });

  it('shape.rotate turns the position around the pivot but never the prop (no rotation field appears)', () => {
    const out = ok(engine([{ op: 'shape.rotate', target: '@a', deg: 90, pivot: [0, 0] }], { model: placed().model }));
    expect(decorOf(out)[0]).toMatchObject({ x: -100, y: 100 });
    expect('rotationDeg' in decorOf(out)[0]).toBe(false);
  });

  it('shape.delete removes them and shape.duplicate copies them with fresh ids', () => {
    const base = placed().model;
    const del = ok(engine([{ op: 'shape.delete', target: { kind: 'decor', has: { type: 'bush' } } }], { model: base }));
    expect(decorOf(del).map((d) => d.type)).toEqual(['haystack', 'signpost']);
    const dup = ok(engine([{ op: 'shape.duplicate', as: 'copies', target: '@c', count: 2, offset: { dx: 40, dy: 0 } }], { model: base }));
    expect(decorOf(dup)).toHaveLength(6);
    expect(new Set(decorOf(dup).map((d) => d.id)).size).toBe(6);
    expect(decorOf(dup).filter((d) => d.type === 'signpost').map((d) => d.x)).toEqual([500, 540, 580]);
    expect(decorOf(dup).filter((d) => d.type === 'signpost').every((d) => d.color === '#8a6a45')).toBe(true);
  });

  it('selectors reach decor by kind, by type (has), by tag and by position', () => {
    const base = placed().model;
    const pick = (target) => ok(engine([{ op: 'select', as: 's', selector: target }], { model: base })).aliases;
    expect(pick({ kind: 'decor' }).s.count).toBe(4);
    const moved = ok(engine([{ op: 'shape.move', target: { kind: 'decor', has: { type: 'signpost' } }, dx: 1, dy: 0 }], { model: base }));
    expect(decorOf(moved).find((d) => d.type === 'signpost').x).toBe(501);
    const byTag = ok(engine([{ op: 'shape.move', target: { tag: 'b' }, dx: 1, dy: 0 }], { model: base }));
    expect(decorOf(byTag).filter((d) => d.type === 'bush').map((d) => d.x)).toEqual([301, 401]);
    const near = ok(engine([{ op: 'shape.move', target: { kind: 'decor', near: { x: 100, y: 100, r: 20 } }, dx: 7, dy: 0 }], { model: base }));
    expect(decorOf(near).find((d) => d.type === 'haystack').x).toBe(107);
  });
});

describe('shape.set on decor', () => {
  const placed = () => ok(engine([
    { op: 'decor.add', as: 'a', type: 'bush', points: [[0, 0], [100, 0]] },
    { op: 'decor.add', as: 'h', type: 'haystack', at: [300, 0], passable: true },
  ])).model;
  const set = (fields, target = '@a') => engine([{ op: 'shape.set', target, fields }], { model: placed() });

  it('type is checked against the registry (OPS-187) and changes the look and the defaults', () => {
    const out = ok(set({ type: 'hay_bales' }));
    expect(decorOf(out).filter((d) => d.type === 'hay_bales')).toHaveLength(2);
    const d = set({ type: 'haystak' });
    expect(d.ok).toBe(false);
    expect(d.diagnostics.find((x) => x.level === 'error')).toMatchObject({ code: 'OPS-187' });
    expect(set({ type: null }).diagnostics.find((x) => x.level === 'error').message).toMatch(/must keep its type/);
  });

  it('scale is a number within 0.6 .. 1.6 rounded to 2 decimals; 1 and null remove it', () => {
    expect(decorOf(ok(set({ scale: 1.234 })))[0].scale).toBe(1.23);
    const withScale = ok(set({ scale: 1.3 }));
    expect(decorOf(ok(engine([{ op: 'shape.set', target: '@a', fields: { scale: 1 } }], { model: withScale.model })))[0]).not.toHaveProperty('scale');
    expect(decorOf(ok(engine([{ op: 'shape.set', target: '@a', fields: { scale: null } }], { model: withScale.model })))[0]).not.toHaveProperty('scale');
    expect(set({ scale: 3 }).diagnostics.find((x) => x.level === 'error')).toMatchObject({ code: 'OPS-001' });
    expect(set({ scale: 3 }).diagnostics.find((x) => x.level === 'error').message).toMatch(/0\.6 to 1\.6/);
  });

  it('flip stores true only; colour is a hex stored as #rrggbb', () => {
    expect(decorOf(ok(set({ flip: true })))[0].flip).toBe(true);
    const flipped = ok(set({ flip: true }));
    expect(decorOf(ok(engine([{ op: 'shape.set', target: '@a', fields: { flip: false } }], { model: flipped.model })))[0]).not.toHaveProperty('flip');
    expect(decorOf(ok(set({ color: '#ABC' })))[0].color).toBe('#aabbcc');
    expect(set({ color: 'green' }).ok).toBe(false);
  });

  it('passable / shootThrough: an explicit boolean is stored when it differs from the type, removed when it equals it or is null', () => {
    const solid = ok(set({ passable: false, shootThrough: false })); // the bush is walk-through and shoot-through by default
    expect(decorOf(solid)[0]).toMatchObject({ passable: false, shootThrough: false });
    const same = ok(engine([{ op: 'shape.set', target: '@a', fields: { passable: true } }], { model: solid.model })); // equals the default again
    expect(decorOf(same)[0]).not.toHaveProperty('passable');
    expect(decorOf(same)[0]).toHaveProperty('shootThrough', false);
    const cleared = ok(engine([{ op: 'shape.set', target: '@a', fields: { shootThrough: null } }], { model: same.model }));
    expect(decorOf(cleared)[0]).not.toHaveProperty('shootThrough');
    // the haystack carries passable: true (differs from its solid default); making it solid again removes the override
    expect(decorOf(ok(set({ passable: false }, '@h')))[2]).not.toHaveProperty('passable');
  });

  it('the flags compare with the type the object has AFTER the same op sets its type', () => {
    const out = ok(set({ type: 'haystack', passable: false })); // a haystack is solid by default: passable false equals it
    expect(decorOf(out)[0]).toMatchObject({ type: 'haystack' });
    expect(decorOf(out)[0]).not.toHaveProperty('passable');
  });

  it('invisible does not belong to a decor object; the flags need booleans; the geometry stays protected', () => {
    const f = set({ invisible: true });
    expect(f.diagnostics.find((x) => x.level === 'error').message).toMatch(/takes passable and shootThrough only/);
    expect(staticCheck([{ op: 'shape.set', target: '@a', fields: { passable: 'yes' } }]).errors[0]).toMatchObject({ path: 'ops[0].fields.passable' });
    expect(set({ x: 5 }).diagnostics.find((x) => x.level === 'error')).toMatchObject({ code: 'OPS-015' });
  });

  it('a family at once: {"kind":"decor","has":{"type":"bush"}} with a colour', () => {
    const out = ok(set({ color: '#4a7a3a' }, { kind: 'decor', has: { type: 'bush' } }));
    expect(decorOf(out).filter((d) => d.color === '#4a7a3a')).toHaveLength(2);
  });
});

describe('scatter with a decor template', () => {
  const tpl = (extra = {}) => ({ kind: 'decor', type: 'bush', ...extra });
  const scatter = (template, extra = {}) => ({ op: 'scatter', as: 'sc', count: 10, template, ...extra });

  it('places decor objects (type, scale, flip, colour), counted against the decor budget, with no role', () => {
    const out = ok(engine([scatter(tpl({ scale: [0.8, 1.3], flip: 'random', color: ['#5a6741', '#6a7751'] }))]));
    const list = decorOf(out);
    expect(list).toHaveLength(10);
    expect(list.every((d) => d.type === 'bush' && d.scale >= 0.8 && d.scale <= 1.3 && !('role' in d))).toBe(true);
    expect(list.some((d) => d.flip === true)).toBe(true);
    expect(out.ops[0].details.placed).toBe(10);
  });

  it('count N+1 extends count N (the first N instances are the same), replay changes nothing', () => {
    const a = ok(engine([scatter(tpl(), { count: 8 })]));
    const b = ok(engine([scatter(tpl(), { count: 9 })]));
    expect(decorOf(b).slice(0, 8)).toEqual(decorOf(a));
    const again = ok(engine([scatter(tpl(), { count: 8 })], { model: a.model }));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });

  it('a solid type keeps the minimum corridor (gap 75) from the other instances and from obstacles; a walk-through one may stand close', () => {
    const solid = ok(engine([{ op: 'rect.add', as: 'wall', cx: 0, cy: 0, w: 400, h: 40 }, scatter({ kind: 'decor', type: 'hay_bales' }, { count: 25, area: { type: 'rect', cx: 0, cy: 0, w: 1200, h: 800 } })]));
    const feet = decorOf(solid).map((d) => ({ d, poly: decorFootprintPolygon(d, types.get(d.type).footprint) }));
    for (let i = 0; i < feet.length; i++) {
      for (let j = i + 1; j < feet.length; j++) {
        const gap = ringGap(feet[i].poly, feet[j].poly);
        expect(gap, `${i}/${j}`).toBeGreaterThanOrEqual(74);
      }
      expect(Math.abs(feet[i].d.y) > 20 + 74 - 1 || Math.abs(feet[i].d.x) > 200 + 74 - 1).toBe(true);
    }
    const soft = ok(engine([scatter({ kind: 'decor', type: 'bush' }, { count: 40, area: { type: 'rect', cx: 0, cy: 0, w: 300, h: 300 } })]));
    expect(decorOf(soft)).toHaveLength(40); // bushes overlap each other freely
  });

  it('an unknown type fails before the search; decor templates cannot mix with other classes', () => {
    const d = failure([scatter(tpl({ type: 'oakk' }))]);
    expect(d.code).toBe('OPS-187');
    expect(d.message).toMatch(/template\.type/);
    expect(staticCheck([scatter({ kind: 'decor' })]).errors[0].message).toMatch(/needs a "type"/);
    expect(staticCheck([{ op: 'scatter', as: 's', count: 3, templates: [tpl(), { kind: 'point', pointKind: 'Marker' }], name: 'M {n}' }]).errors.map((e) => e.message).join('|')).toMatch(/one class/);
    expect(staticCheck([scatter(tpl({ shape: { type: 'rect', w: 1, h: 1 } }))]).errors[0].message).toMatch(/no geometry/);
    expect(staticCheck([scatter(tpl({ scale: 5 }))]).errors[0].path).toMatch(/scale/);
    expect(staticCheck([scatter(tpl({ invisible: true }))]).errors[0].message).toMatch(/obstacle flag/);
    expect(staticCheck([scatter({ kind: 'polygon', shape: { type: 'rect', w: 10, h: 10 }, type: 'bush' })]).errors[0].message).toMatch(/belongs to a decor template/);
  });

  it('later obstacle scatters keep their distance from solid decor (it is an obstacle for what is placed after it)', () => {
    const out = ok(engine([
      { op: 'decor.add', as: 'stack', type: 'haystack', at: [0, 0] },
      { op: 'scatter', as: 'rocks', count: 30, area: { type: 'rect', cx: 0, cy: 0, w: 600, h: 600 }, template: { kind: 'rect', w: 30, h: 30 } },
    ]));
    const stack = decorFootprintPolygon(decorOf(out)[0], types.get('haystack').footprint);
    for (const r of out.model.obstacleRects) {
      const ring = [{ x: r.centerX - 15, y: r.centerY - 15 }, { x: r.centerX + 15, y: r.centerY - 15 }, { x: r.centerX + 15, y: r.centerY + 15 }, { x: r.centerX - 15, y: r.centerY + 15 }];
      expect(ringGap(stack, ring)).toBeGreaterThanOrEqual(73);
    }
  });
});

/** The smallest distance between two rings (convex footprints here): vertex-to-edge both ways. */
function ringGap(a, b) {
  let best = Infinity;
  const seg = (p, s, t) => {
    const dx = t.x - s.x, dy = t.y - s.y;
    const len2 = dx * dx + dy * dy;
    const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.x) * dx + (p.y - s.y) * dy) / len2));
    return Math.hypot(p.x - (s.x + u * dx), p.y - (s.y + u * dy));
  };
  for (const [r1, r2] of [[a, b], [b, a]]) for (const p of r1) for (let i = 0; i < r2.length; i++) best = Math.min(best, seg(p, r2[i], r2[(i + 1) % r2.length]));
  return best;
}

describe('through the CLI', () => {
  it('apply reads the registry from the shared dir of the command and the map keeps the decor array', async () => {
    const t = await setup();
    const res = await t.applyOps([{ op: 'decor.add', as: 'sign', type: 'signpost', at: [0, -320] }]);
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(t.readMap().decor).toHaveLength(1);
    const json = decorJson();
    json.groups = json.groups.filter((g) => g.id !== 'sign'); // the registry loses the type
    writeDecorRegistry(t.dirs.shared, json);
    const gone = await t.applyOps([{ op: 'decor.add', as: 'sign2', type: 'signpost', at: [0, 0] }]);
    expect(gone.exitCode).not.toBe(0);
    expect(gone.envelope.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-187');
  });

  it('--describe documents the op and the decor template of scatter', async () => {
    const t = await setup();
    const res = await t.cli('apply', 'demo', '--describe', 'decor.add');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.params.map((p) => p.name)).toEqual(expect.arrayContaining(['type', 'at', 'points', 'along', 'color', 'scale', 'flip', 'passable', 'shootThrough', 'edgeMargin']));
    const sc = await t.cli('apply', 'demo', '--describe', 'scatter');
    expect(JSON.stringify(sc.envelope.result)).toContain('decor');
  });
});

describe('limits', () => {
  it('more decor than the warning budget is OPS-110, the hard limit is validation', () => {
    const many = Array.from({ length: 1210 }, (_, i) => [(i % 40) * 90 - 1750, Math.floor(i / 40) * 90 - 1350]);
    const out = ok(engine([{ op: 'decor.add', as: 'many', type: 'bush', points: many }]));
    expect(decorOf(out)).toHaveLength(1210);
    expect(out.diagnostics.map((d) => d.code)).toContain('OPS-110');
    expect(DECOR_LIMIT).toBe(1500);
  });
});

describe('maps and territories', () => {
  it('an empty map has no decor array in its JSON', () => {
    expect(emptyModel().toJSON()).not.toHaveProperty('decor');
    expect(Territory.fromSpec('rect:100x100')).toBeDefined();
  });
});
