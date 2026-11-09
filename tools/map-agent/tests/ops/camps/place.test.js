// camp.place: the rules (recomputed independently), the variety rule, failing fixtures with their hints, determinism, seeds, validation, budgets.

import { describe, it, expect, vi } from 'vitest';
import { Territory } from '../../../lib/territory/Territory.js';
import { listOps } from '../../../lib/ops/library.js';
import { engine, failure, text, staticCheck, richModel } from '../helpers.js';
import { memberIds, findingsOf, BAD_FINDINGS } from '../paint/helpers.js';
import { WORLD, CAMPS, NAMES, AVOID, PAINT } from './world.js';
import { auditCamps, silhouetteDistanceOf } from './verify.js';

// generator tests build whole maps: they are not slow on a quiet machine, but the suite runs next to other work (default timeout 5 s)
vi.setConfig({ testTimeout: 90000 });

const TERR = Territory.fromSpec('blob:4000x4000:seed=7');
const codes = (out) => out.diagnostics.map((d) => d.code);
const ringsOf = (out) => out.ops.at(-1).details.camps;
const zone = (model, name) => model.zones.find((z) => z.name === name);

function audit(out, names = NAMES, over = {}) {
  const hamlet = memberIds(out.model, 'hamlet-walls');
  const river = memberIds(out.model, 'river');
  return auditCamps(out.model, names, {
    territory: TERR,
    edgeMargin: 200,
    avoid: [
      { name: 'the hamlet walls', pick: (o) => hamlet.has(o.id), margin: 400 },
      { name: 'the river', pick: (o) => river.has(o.id), margin: 150 },
    ],
    ...over,
  });
}

describe('camp.place: the Ashen brief', () => {
  it('three named camps, 300-450 across, 600 apart centre to centre, 400 from the walls: every rule holds when recomputed (three seeds)', () => {
    for (const seed of [1, 2, 3]) {
      const out = engine([...WORLD, CAMPS], { territory: TERR, seed });
      expect(out.ok, `seed ${seed}: ${JSON.stringify(out.diagnostics)}`).toBe(true);
      const { camps } = audit(out);
      expect(camps).toHaveLength(3);
      // the zones are the contract names, verbatim, of kind MobSpawn, stamped with the role and the family
      for (const c of camps) {
        expect(c.zone.kind).toBe('MobSpawn');
        expect(c.zone.role).toBe('camp');
        expect(c.zone.family).toMatch(/^(oval|square|peanut|bean|long|jagged)$/);
      }
      // the report is the truth: what it says is what the independent audit measured
      const rows = ringsOf(out);
      rows.forEach((r, i) => {
        expect(r.name).toBe(NAMES[i]);
        expect(r.across).toBe(Math.round(camps[i].across));
        expect(r.at).toEqual([Math.round(camps[i].c.x), Math.round(camps[i].c.y)]);
        expect(r.area).toBe(Math.round(camps[i].area));
        expect(r.free).toBeGreaterThanOrEqual(8);
        expect(r.cover).toBeLessThanOrEqual(0.15);
        expect(r.zone).toBe(camps[i].zone.id);
        expect(r.kept).toBe(false);
      });
      out.ops.at(-1).details.pairs.forEach((p) => {
        const a = camps.find((c) => c.name === p.a);
        const b = camps.find((c) => c.name === p.b);
        expect(p.silhouette).toBeCloseTo(silhouetteDistanceOf(a.ring, b.ring), 2);
        expect(p.centres).toBeGreaterThanOrEqual(600);
      });
    }
  });

  it('the outlines differ: three different families when the search can (the user\'s decision), never near-identical ovals', () => {
    const out = engine([...WORLD, CAMPS], { territory: TERR });
    const families = ringsOf(out).map((r) => r.family);
    expect(new Set(families).size).toBe(3);
    const rings = NAMES.map((n) => zone(out.model, n).points);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(silhouetteDistanceOf(rings[i], rings[j])).toBeGreaterThanOrEqual(0.12);
  });

  it('the pilot\'s problem as a fixture: three ovals with the rule off ARE look-alikes (below 0.12), and with the rule on the placer refuses them', () => {
    const ovals = { ...CAMPS, families: ['oval'] };
    const off = engine([...WORLD, { ...ovals, variety: { minDistance: 0 } }], { territory: TERR });
    expect(off.ok, JSON.stringify(off.diagnostics)).toBe(true);
    const rings = NAMES.map((n) => zone(off.model, n).points);
    const d = [silhouetteDistanceOf(rings[0], rings[1]), silhouetteDistanceOf(rings[0], rings[2]), silhouetteDistanceOf(rings[1], rings[2])];
    expect(Math.min(...d)).toBeLessThan(0.12); // look-alikes: what the pilot's batch made
    const on = failure([...WORLD, ovals], { territory: TERR });
    expect(on.code).toBe('OPS-022');
    expect(on.message).toMatch(/^ops\[6\] camp\.place: no position found for camp "[A-Za-z ]+" in 800 attempts \(rejections: .*variety:\d+/);
    expect(on.hint).toMatch(/variety\.minDistance/);
  });

  it('camps contain NO obstacles: the obstacle count is the world\'s, nothing was added inside or around', () => {
    const world = engine(WORLD, { territory: TERR });
    const out = engine([...WORLD, { ...CAMPS, paint: PAINT }], { territory: TERR });
    expect(out.model.obstaclePolygons.length + out.model.obstacleRects.length + out.model.grids.length).toBe(world.model.obstaclePolygons.length + world.model.obstacleRects.length + world.model.grids.length);
  });

  it('result: summary, details per camp and per pair, rules, avoid items, role and kind of the zones', () => {
    const out = engine([...WORLD, CAMPS], { territory: TERR });
    const op = out.ops.at(-1);
    expect(op.summary).toMatch(/^created 3 zone; 3 camp\(s\): 0 kept, 3 placed: Ashen Camp North \[\w+ \d+ across at -?\d+,-?\d+\]; /);
    const d = op.details;
    // no wall-clock figure anywhere in what the apply returns or journals: the same input gives the same bytes
    expect(d).not.toHaveProperty('ms');
    const again = engine([...WORLD, CAMPS], { territory: TERR }).ops.at(-1);
    expect(again.summary).toBe(op.summary);
    expect(JSON.stringify(again.details)).toBe(JSON.stringify(d));
    expect(d.kept).toBe(0);
    expect(d.placed).toBe(3);
    expect(d.pairs).toHaveLength(3);
    expect(d.rules).toMatchObject({ size: [300, 450], spacing: 600, gap: 0, maxCover: 0.15, minArea: 40000, variety: 0.12, room: { radius: 40, count: 8, spacing: 90 } });
    expect(d.avoid.map((a) => a.label)).toEqual(expect.arrayContaining(['@hamlet-walls', '@river', 'edge']));
    expect(d.avoid.find((a) => a.label === '@hamlet-walls').margin).toBe(400);
    expect(d.camps[0]).toMatchObject({ slug: 'ashen-camp-north', kept: false, pinned: false });
    expect(Object.keys(d.camps[0].rejected).length).toBeGreaterThanOrEqual(0);
    expect(d.camps[0].attempts).toBeGreaterThan(0);
    expect(JSON.stringify(d).length).toBeLessThan(16000);
    expect(op.created).toEqual({ zone: 3 });
  });

  it('a single camp is the single-camp form: it respects existing zones of the same kind (spacing and variety) without knowing about them', () => {
    const first = engine([...WORLD, { ...CAMPS, camps: ['Ashen Camp North'], as: 'camp-n' }], { territory: TERR });
    const second = engine([...WORLD, { ...CAMPS, camps: ['Ashen Camp North'], as: 'camp-n' }, { ...CAMPS, camps: ['Ashen Camp East'], as: 'camp-e' }], { territory: TERR });
    expect(second.ok, JSON.stringify(second.diagnostics)).toBe(true);
    expect(text(first.model)).not.toBe(text(second.model));
    audit(second, ['Ashen Camp North', 'Ashen Camp East']);
    expect(second.ops.at(-1).details.pairs).toEqual([]); // only one camp in the op; the audit measured the pair across the two ops
  });

  it('per-camp overrides: size, family, within; kind and colour of the zones', () => {
    const out = engine([...WORLD, { ...CAMPS, kind: 'CampZone', color: '#aa5533', camps: [{ name: 'Big Camp', size: [420, 450], family: 'jagged' }, { name: 'Tiny Camp', size: [300, 320], family: 'oval' }] }], { territory: TERR });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const [big, tiny] = ringsOf(out);
    expect(big.family).toBe('jagged');
    expect(big.across).toBeGreaterThanOrEqual(420);
    expect(tiny.family).toBe('oval');
    expect(tiny.across).toBeLessThanOrEqual(320);
    expect(zone(out.model, 'Big Camp')).toMatchObject({ kind: 'CampZone', color: '#aa5533' });
  });

  it('the directions: a camp "dir" W lies west of the centre, "dir" E east of it, and a pinned camp is exactly where it is told', () => {
    const out = engine([...WORLD, { ...CAMPS, camps: [{ name: 'West One', dir: 'W', spread: 30 }, { name: 'East One', dir: 'E', spread: 30 }, { name: 'Pinned One', at: [-200, -1300] }] }], { territory: TERR });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const [w, e, p] = ringsOf(out);
    expect(w.at[0]).toBeLessThan(0);
    expect(e.at[0]).toBeGreaterThan(0);
    expect(Math.abs(p.at[0] + 200)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.at[1] + 1300)).toBeLessThanOrEqual(1);
    expect(p.pinned).toBe(true);
  });
});

describe('camp.place: rules that refuse (failing fixtures, OPS-022 with the counts and the rule to relax)', () => {
  it('spacing larger than the map: the rejection counts name spacing and the hint says to lower it', () => {
    const f = failure([...WORLD, { ...CAMPS, spacing: 5000 }], { territory: TERR });
    expect(f.code).toBe('OPS-022');
    expect(f.message).toMatch(/rejections: .*spacing:\d+/);
    expect(f.hint).toMatch(/lower "spacing"/);
    expect(f.where).toMatchObject({ kind: 'op', name: 'camp.place' });
    expect(f.message).toMatch(/^[\x20-\x7e]*$/);
  });

  it('obstacle cover: a camp must not sit in a rock field (cover > maxCover and no room are rejected)', () => {
    // a territory whose every open spot is covered: one huge rock with a tiny gap
    const rock = { op: 'polygon.add', as: 'rock-field', kind: 'Cliff', color: '#5b5750', shape: { type: 'rect', cx: 0, cy: 0, w: 2200, h: 2200 } };
    const f = failure([rock, { op: 'camp.place', as: 'camps', camps: ['Boxed Camp'], within: { type: 'rect', cx: 0, cy: 0, w: 1800, h: 1800 }, maxAttempts: 120 }], { territory: Territory.fromSpec('rect:2400x2400') });
    expect(f.code).toBe('OPS-022');
    expect(f.message).toMatch(/(centroid|cover|room|edge):\d+/);
  });

  it('unreachable from Spawn: a camp sealed inside a wall ring is rejected', () => {
    const sealed = { op: 'polygon.add', as: 'ring', kind: 'Wall', color: '#7b7468', shape: { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 1300, h: 1300 }], b: [{ type: 'rect', cx: 0, cy: 0, w: 1200, h: 1200 }] } };
    const f = failure([sealed, { op: 'spawn.set', at: [1800, 1800] }, { op: 'camp.place', as: 'camps', camps: ['Sealed Camp'], size: [300, 400], within: { type: 'rect', cx: 0, cy: 0, w: 1000, h: 1000 }, edgeMargin: 100, maxAttempts: 200 }], { territory: Territory.fromSpec('rect:4000x4000') });
    expect(f.code).toBe('OPS-022');
    expect(f.message).toMatch(/unreachable:\d+/);
    expect(f.hint).toMatch(/pocket Spawn cannot reach/);
  });

  it('a sector that points out of the territory leaves no centre: OPS-022 says "outside" and the hint names the sector', () => {
    const f = failure([...WORLD, { op: 'camp.place', as: 'camps', camps: [{ name: 'Nowhere Camp', dir: 'E', around: [3500, 0], minRadius: 3000, spread: 10 }] }], { territory: TERR });
    expect(f.code).toBe('OPS-022');
    expect(f.message).toMatch(/outside:\d+/);
    expect(f.hint).toMatch(/within|sector/);
  });

  it('an avoid margin that leaves nothing names the item that rejected the most', () => {
    const f = failure([...WORLD, { ...CAMPS, avoid: [{ ref: '@hamlet-walls', margin: 2900 }] }], { territory: TERR });
    expect(f.code).toBe('OPS-022');
    expect(f.message).toMatch(/@hamlet-walls:\d+/);
    expect(f.hint).toMatch(/hamlet-walls/);
  });

  it('a pinned camp that cannot stand there fails the same way (it is checked, not trusted)', () => {
    const f = failure([...WORLD, { ...CAMPS, camps: [{ name: 'Pinned Bad', at: [0, 900] }] }], { territory: TERR });
    expect(f.code).toBe('OPS-022');
    expect(f.message).toMatch(/in \d+ attempts/);
    expect(f.hint).toMatch(/"at" pins the position but the rules still apply there, the territory edge included \("edgeMargin" is the parameter to lower\)/);
  });

  it('request errors (OPS-176): a pin outside the territory, a reroll of a camp that is not in the list', () => {
    const outside = failure([...WORLD, { ...CAMPS, camps: [{ name: 'Far Camp', at: [9000, 0] }] }], { territory: TERR });
    expect(outside.code).toBe('OPS-176');
    expect(outside.message).toMatch(/lies outside the territory/);
    expect(outside.hint).toMatch(/inside it/);
    const reroll = failure([...WORLD, { ...CAMPS, reroll: ['Nobody'] }], { territory: TERR });
    expect(reroll.code).toBe('OPS-176');
    expect(reroll.hint).toMatch(/Ashen Camp North/);
  });

  it('without an "as" the camps could not stay put: refused with the fix in the hint', () => {
    const { as, ...noAs } = CAMPS;
    void as;
    const f = failure([...WORLD, noAs], { territory: TERR });
    expect(f.code).toBe('OPS-001');
    expect(f.message).toMatch(/camp.place needs an "as"/);
    expect(f.hint).toMatch(/"as": "camps"/);
  });

  it('a name that another feature already holds is OPS-010 before any search; without a territory it is OPS-017', () => {
    const f = failure([{ op: 'zone.add', as: 'taken', name: 'Ashen Camp North', shape: { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 } }, { ...CAMPS, avoid: [] }], { territory: TERR });
    expect(f.code).toBe('OPS-010');
    expect(f.message).toMatch(/camps\[0\]/);
    expect(failure([{ ...CAMPS, avoid: [] }], { territory: null }).code).toBe('OPS-017');
  });
});

describe('camp.place: static checks', () => {
  const bad = (patch) => staticCheck([{ ...CAMPS, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('names: duplicate, empty, padded, too long; entries: unknown key, bad dir, at with dir, a direction detail without dir, bad size / family / spread', () => {
    expect(bad({ camps: ['A', 'A'] })[0]).toMatch(/used twice/);
    expect(bad({ camps: [''] })[0]).toMatch(/needs a name/);
    expect(bad({ camps: [' Padded'] })[0]).toMatch(/leading or trailing spaces/);
    expect(bad({ camps: ['x'.repeat(121)] })[0]).toMatch(/at most 120/);
    expect(bad({ camps: [{ name: 'A', wibble: 1 }] })[0]).toMatch(/wibble: unknown property/);
    expect(bad({ camps: [{ name: 'A', dir: 'UP' }] })[0]).toMatch(/dir: expected a compass word/);
    expect(bad({ camps: [{ name: 'A', dir: 'N', at: [0, 0] }] })[0]).toMatch(/"at" pins the centre/);
    expect(bad({ camps: [{ name: 'A', spread: 20 }] })[0]).toMatch(/describe a direction: add "dir"/);
    expect(bad({ camps: [{ name: 'A', dir: 'N', spread: 300 }] })[0]).toMatch(/spread: at most 180/);
    expect(bad({ camps: [{ name: 'A', dir: 'N', minRadius: 900, maxRadius: 100 }] })[0]).toMatch(/minRadius must be smaller/);
    expect(bad({ camps: [{ name: 'A', size: [500, 300] }] })[0]).toMatch(/size: expected \[min, max\]/);
    expect(bad({ camps: [{ name: 'A', family: 'triangle' }] })[0]).toMatch(/family: expected one of oval, square, peanut, bean, long, jagged/);
    expect(bad({ camps: [{ name: 'A', within: { type: 'nope' } }] })[0]).toMatch(/within/);
    expect(bad({ camps: [] })[0]).toMatch(/camps: expected at least 1 item/);
    expect(bad({ camps: Array.from({ length: 13 }, (_, i) => `Camp ${i}`) })[0]).toMatch(/camps: expected at most 12 item/);
  });

  it('op parameters: size, families, reroll, avoid grammar, paint specs, unknown fields', () => {
    expect(bad({ size: [450, 300] })[0]).toMatch(/size: expected \[min, max\]/);
    expect(bad({ families: ['oval', 'oval'] })[0]).toMatch(/listed twice/);
    expect(bad({ families: ['blob'] })[0]).toMatch(/families\[0\]: expected one of/);
    expect(bad({ reroll: 7 })[0]).toMatch(/reroll: expected true or a list of camp names/);
    expect(bad({ avoid: ['elephants'] })[0]).toMatch(/avoid\[0\]/);
    expect(bad({ maxCover: 2 })[0]).toMatch(/maxCover: expected <= 1/);
    expect(bad({ paint: { halo: { width: 90 } } })[0]).toMatch(/paint\.halo\.palette: required/);
    expect(bad({ paint: { clearing: { palette: ['#444444', '#555555'], steps: 1 } } })[0]).toMatch(/paint\.clearing\.steps/);
    expect(bad({ paint: { halo: { palette: ['#444444', '#555555'], width: 10 } } })[0]).toMatch(/paint\.halo\.width: expected >= 24/);
    expect(bad({ wibble: 1 })[0]).toMatch(/wibble: unknown property/);
  });

  it('is in the catalogue with its roles, orderKinds and a description for every parameter', () => {
    const entry = listOps({ name: 'camp.place' })[0];
    expect(entry.roles).toEqual(['camp', 'halo', 'patch']);
    expect(entry.orderKinds).toEqual(['colorZone']);
    for (const p of entry.params) expect(p.description, p.name).toMatch(/\w{4}/);
    expect(entry.params.find((p) => p.name === 'confirmRename')).toBeDefined();
    expect(entry.params.find((p) => p.name === 'spacing').default).toBe(600);
    expect(entry.params.find((p) => p.name === 'maxCover').default).toBe(0.15);
  });
});

describe('camp.place: determinism and validation', () => {
  it('the same batch gives the same bytes; a batch seed moves camps that do not exist yet; ids never depend on the seed', () => {
    const a = engine([...WORLD, CAMPS], { territory: TERR, seed: 1 });
    expect(text(engine([...WORLD, CAMPS], { territory: TERR, seed: 1 }).model)).toBe(text(a.model));
    const b = engine([...WORLD, CAMPS], { territory: TERR, seed: 2 });
    expect(ringsOf(b).map((r) => r.at)).not.toEqual(ringsOf(a).map((r) => r.at));
    expect(NAMES.map((n) => zone(b.model, n).id)).toEqual(NAMES.map((n) => zone(a.model, n).id));
    const c = engine([...WORLD, { ...CAMPS, seed: 5 }], { territory: TERR, seed: 1 });
    expect(ringsOf(c).map((r) => r.at)).not.toEqual(ringsOf(a).map((r) => r.at));
    expect(NAMES.map((n) => zone(c.model, n).id)).toEqual(NAMES.map((n) => zone(a.model, n).id));
  });

  it('validate (full) finds no reach, zone, geometry or schema problem on the result; the camps are clean zones', () => {
    const out = engine([...WORLD, { ...CAMPS, paint: PAINT }], { territory: TERR });
    const bad = findingsOf(out.model, { territory: TERR }).filter((f) => BAD_FINDINGS(f.id));
    expect(bad.map((f) => `${f.id}: ${f.message}`)).toEqual([]);
    const strict = findingsOf(out.model, { territory: TERR, strict: true }).filter((f) => f.severity === 'error');
    expect(strict.map((f) => f.id)).toEqual([]);
  });

  it('applies on the varied base map of the catalogue test (existing zones of the same kind count as camps)', () => {
    const base = richModel('base-', ' Base');
    const out = engine([{ op: 'camp.place', as: 'camps', camps: ['Camp A', 'Camp B'] }], { model: base });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const [a, b] = ringsOf(out);
    for (const r of [a, b]) {
      for (const other of [[-900, 500], [900, 500]]) expect(Math.hypot(r.at[0] - other[0], r.at[1] - other[1])).toBeGreaterThanOrEqual(600);
    }
  });
});

describe('camp.place: budgets', () => {
  it('three camps among 300 obstacles on a 4000 x 4000 world: found, and every rule still holds (best of three runs under a loose bound)', () => {
    const rocks = [];
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 300; i++) rocks.push({ op: 'rect.add', as: `rock-${i}`, cx: Math.round(rnd() * 3400 - 1700), cy: Math.round(rnd() * 3400 - 1700), w: 40 + Math.round(rnd() * 60), h: 30 + Math.round(rnd() * 50), rot: Math.round(rnd() * 90), color: '#5b5750', kind: 'Rock' });
    let out;
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      out = engine([...WORLD.slice(0, 1), ...rocks, { op: 'spawn.set', at: [0, 1500] }, { op: 'camp.place', as: 'camps', camps: NAMES, edgeMargin: 200, maxAttempts: 1500 }], { territory: TERR });
      best = Math.min(best, performance.now() - t0);
    }
    expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    auditCamps(out.model, NAMES, { territory: TERR, edgeMargin: 200 });
    // measured: the camp op itself takes about 0.5 s on a quiet machine; the bounds only catch a blow-up (the suite runs in parallel with other work)
    expect(best).toBeLessThan(15000);
  });
});

void AVOID;
