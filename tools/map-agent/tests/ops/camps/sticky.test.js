// camp.place: camps NEVER MOVE after creation (replay, a wall above, seeds, a new camp, a removed one, pins, reroll, hand edits), the feature tree, ids,
// references, the dressing paint, and the visibility rule (an op sees only what is above it).

import { describe, it, expect, vi } from 'vitest';
import { Territory } from '../../../lib/territory/Territory.js';
import { subtreeGroups } from '../../../lib/ops/feature.js';
import { engine, failure, text } from '../helpers.js';
import { memberIds, zonesOf } from '../paint/helpers.js';
import { WORLD, WASH, CAMPS, NAMES, PAINT } from './world.js';
import { auditCamps } from './verify.js';

// generator tests build whole maps: they are not slow on a quiet machine, but the suite runs next to other work (default timeout 5 s)
vi.setConfig({ testTimeout: 90000 });

const TERR = Territory.fromSpec('blob:4000x4000:seed=7');
const codes = (out) => out.diagnostics.map((d) => d.code);
const rows = (out) => out.ops.find((o) => o.op === 'camp.place').details.camps;
const zone = (model, name) => model.zones.find((z) => z.name === name);
const shapeOf = (model, name) => JSON.stringify(zone(model, name).points);
const placed = (out) => Object.fromEntries(rows(out).map((r) => [r.name, r.at]));

const first = engine([...WORLD, CAMPS], { territory: TERR });

describe('camps never move: re-applying the batch', () => {
  it('replay: every camp is kept exactly (byte-identical map, nothing created, changed or deleted, OPS-112), and the report says kept', () => {
    const again = engine([...WORLD, CAMPS], { territory: TERR, model: first.model });
    expect(again.ok, JSON.stringify(again.diagnostics)).toBe(true);
    expect(text(again.model)).toBe(text(first.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codes(again)).toContain('OPS-112');
    expect(rows(again).every((r) => r.kept && r.attempts === 0)).toBe(true);
    expect(again.ops.find((o) => o.op === 'camp.place').summary).toMatch(/3 kept, 0 placed/);
    expect(placed(again)).toEqual(placed(first));
  });

  it('whatever the batch seed or the op seed says: the camps stay (a seed only matters while nothing exists yet)', () => {
    for (const [seed, opSeed] of [[99, undefined], [1, 5], [42, 7]]) {
      const again = engine([...WORLD, { ...CAMPS, seed: opSeed }], { territory: TERR, model: first.model, seed });
      expect(again.ok, JSON.stringify(again.diagnostics)).toBe(true);
      expect(placed(again)).toEqual(placed(first));
      for (const n of NAMES) expect(shapeOf(again.model, n)).toBe(shapeOf(first.model, n));
    }
  });

  it('a wall added ABOVE the camps later does not move them; the apply warns (OPS-175) when the wall now breaks a rule, and stays silent when it does not', () => {
    const [north] = rows(first);
    const onNorth = { op: 'rect.add', as: 'late-wall', cx: north.at[0], cy: north.at[1], w: 420, h: 60, color: '#777777', kind: 'Wall' };
    const hit = engine([...WORLD, onNorth, CAMPS], { territory: TERR, model: first.model });
    expect(hit.ok, JSON.stringify(hit.diagnostics)).toBe(true);
    for (const n of NAMES) expect(shapeOf(hit.model, n)).toBe(shapeOf(first.model, n));
    const warn = hit.diagnostics.find((d) => d.code === 'OPS-175');
    expect(warn?.level).toBe('warn');
    expect(warn.message).toMatch(/camp "Ashen Camp North" was kept where it is but now breaks: /);
    expect(warn.message).toMatch(/cover \d+\.\d% > 15\.0%/);
    expect(warn.hint).toMatch(/reroll/);
    expect(hit.ops.find((o) => o.op === 'camp.place').details.camps[0].broken.length).toBeGreaterThan(0);
    const far = engine([...WORLD, { op: 'rect.add', as: 'far-wall', cx: -1700, cy: 1700, w: 100, h: 40, color: '#777777' }, CAMPS], { territory: TERR, model: first.model });
    expect(codes(far)).not.toContain('OPS-175');
    for (const n of NAMES) expect(shapeOf(far.model, n)).toBe(shapeOf(first.model, n));
  });

  it('a camp moved by hand stays where it was put on the next apply', () => {
    const moved = engine([{ op: 'shape.move', as: 'by-hand', target: { kind: 'zone', name: 'Ashen Camp East' }, dx: 40, dy: -25 }], { territory: TERR, model: first.model });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const again = engine([...WORLD, CAMPS], { territory: TERR, model: moved.model });
    expect(shapeOf(again.model, 'Ashen Camp East')).toBe(shapeOf(moved.model, 'Ashen Camp East'));
    expect(shapeOf(again.model, 'Ashen Camp East')).not.toBe(shapeOf(first.model, 'Ashen Camp East'));
    expect(shapeOf(again.model, 'Ashen Camp North')).toBe(shapeOf(first.model, 'Ashen Camp North'));
  });
});

describe('camps never move: changing the list', () => {
  it('a new camp is placed around the kept ones (spacing and variety against them); the others keep their zones, ids and paint (no change, no delete)', () => {
    const withPaint = { ...CAMPS, paint: PAINT };
    const base = engine([...WORLD, withPaint], { territory: TERR });
    const four = engine([...WORLD, { ...withPaint, camps: [...withPaint.camps, { name: 'Ashen Camp South', dir: 'S', spread: 60 }] }], { territory: TERR, model: base.model });
    expect(four.ok, JSON.stringify(four.diagnostics)).toBe(true);
    for (const n of NAMES) {
      expect(shapeOf(four.model, n)).toBe(shapeOf(base.model, n));
      expect(zone(four.model, n).id).toBe(zone(base.model, n).id);
    }
    expect(four.diff.counts).toMatchObject({ changed: 0, deleted: 0 });
    expect(four.diff.counts.created).toBeGreaterThanOrEqual(1);
    const r = rows(four);
    expect(r.map((x) => x.kept)).toEqual([true, true, true, false]);
    auditCamps(four.model, [...NAMES, 'Ashen Camp South'], {
      territory: TERR,
      edgeMargin: 200,
      avoid: [{ name: 'the hamlet', pick: (o) => memberIds(four.model, 'hamlet-walls').has(o.id), margin: 400 }],
    });
    // the paint of the first three camps is untouched: same zone ids
    for (const slug of ['ashen-camp-north', 'ashen-camp-east', 'ashen-camp-west']) {
      for (const part of ['halo', 'clearing']) expect(zonesOf(four.model, `camps~${slug}~${part}`).map((z) => z.id)).toEqual(zonesOf(base.model, `camps~${slug}~${part}`).map((z) => z.id));
    }
  });

  it('a camp removed from the list needs confirmRename (its name is a contract name); with it the others stay exactly where they are', () => {
    const fewer = { ...CAMPS, camps: ['Ashen Camp North', { name: 'Ashen Camp East', dir: 'E' }] };
    const f = failure([...WORLD, fewer], { territory: TERR, model: first.model });
    expect(f.code).toBe('OPS-013');
    expect(f.message).toMatch(/zone "Ashen Camp West"/);
    const ok = engine([...WORLD, { ...fewer, confirmRename: true }], { territory: TERR, model: first.model });
    expect(ok.ok, JSON.stringify(ok.diagnostics)).toBe(true);
    expect(zone(ok.model, 'Ashen Camp West')).toBeUndefined();
    expect(shapeOf(ok.model, 'Ashen Camp North')).toBe(shapeOf(first.model, 'Ashen Camp North'));
    expect(shapeOf(ok.model, 'Ashen Camp East')).toBe(shapeOf(first.model, 'Ashen Camp East'));
  });

  it('a renamed camp is a new camp (placed again) and the old name is locked until confirmRename', () => {
    const renamed = { ...CAMPS, camps: ['Ashen Camp North', { name: 'Ashen Camp East', dir: 'E' }, { name: 'Ashen Camp Westwood', dir: 'W' }] };
    expect(failure([...WORLD, renamed], { territory: TERR, model: first.model }).code).toBe('OPS-013');
    const ok = engine([...WORLD, { ...renamed, confirmRename: true }], { territory: TERR, model: first.model });
    expect(ok.ok, JSON.stringify(ok.diagnostics)).toBe(true);
    expect(rows(ok).map((r) => r.kept)).toEqual([true, true, false]);
    expect(zone(ok.model, 'Ashen Camp Westwood')).toBeDefined();
  });
});

describe('camps never move: pins and reroll', () => {
  it('an unchanged pin keeps the camp; a changed pin places THAT camp again at the new point; the others stay', () => {
    const [north] = rows(first);
    const pinSame = { ...CAMPS, camps: [{ name: 'Ashen Camp North', at: north.at }, CAMPS.camps[1], CAMPS.camps[2]] };
    const same = engine([...WORLD, pinSame], { territory: TERR, model: first.model });
    expect(rows(same)[0]).toMatchObject({ kept: true, pinned: true });
    expect(shapeOf(same.model, 'Ashen Camp North')).toBe(shapeOf(first.model, 'Ashen Camp North'));
    const pinNew = { ...CAMPS, camps: [{ name: 'Ashen Camp North', at: [-300, -1300] }, CAMPS.camps[1], CAMPS.camps[2]] };
    const moved = engine([...WORLD, pinNew], { territory: TERR, model: first.model });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(rows(moved)[0]).toMatchObject({ kept: false, pinned: true });
    expect(Math.abs(rows(moved)[0].at[0] + 300)).toBeLessThanOrEqual(1);
    expect(Math.abs(rows(moved)[0].at[1] + 1300)).toBeLessThanOrEqual(1);
    expect(shapeOf(moved.model, 'Ashen Camp East')).toBe(shapeOf(first.model, 'Ashen Camp East'));
    expect(shapeOf(moved.model, 'Ashen Camp West')).toBe(shapeOf(first.model, 'Ashen Camp West'));
  });

  it('reroll with a list places only those camps again (the op seed gives another result), the others stay', () => {
    const re = engine([...WORLD, { ...CAMPS, reroll: ['Ashen Camp East'], seed: 9 }], { territory: TERR, model: first.model });
    expect(re.ok, JSON.stringify(re.diagnostics)).toBe(true);
    expect(rows(re).map((r) => r.kept)).toEqual([true, false, true]);
    expect(shapeOf(re.model, 'Ashen Camp East')).not.toBe(shapeOf(first.model, 'Ashen Camp East'));
    expect(shapeOf(re.model, 'Ashen Camp North')).toBe(shapeOf(first.model, 'Ashen Camp North'));
    expect(zone(re.model, 'Ashen Camp East').id).toBe(zone(first.model, 'Ashen Camp East').id); // re-rolled in place: the id stays
    auditCamps(re.model, NAMES, { territory: TERR, edgeMargin: 200, avoid: [{ name: 'the hamlet', pick: (o) => memberIds(re.model, 'hamlet-walls').has(o.id), margin: 400 }] });
  });

  it('reroll: true is a fresh placement: the same seed and world give exactly the first result again', () => {
    const re = engine([...WORLD, { ...CAMPS, reroll: true }], { territory: TERR, model: first.model });
    expect(rows(re).every((r) => !r.kept)).toBe(true);
    expect(text(re.model)).toBe(text(first.model));
    const other = engine([...WORLD, { ...CAMPS, reroll: true }], { territory: TERR, model: first.model, seed: 77 });
    expect(placed(other)).not.toEqual(placed(first));
  });
});

describe('the feature tree, ids and references', () => {
  const withPaint = engine([...WORLD, { ...CAMPS, paint: PAINT }], { territory: TERR });
  const tags = withPaint.model.groups.map((g) => g.genTag);

  it('one feature, a part per camp, the paint as children of the camp', () => {
    expect(tags).toEqual(expect.arrayContaining(['camps', 'camps~ashen-camp-north', 'camps~ashen-camp-north~halo', 'camps~ashen-camp-north~clearing', 'camps~ashen-camp-east', 'camps~ashen-camp-west~halo']));
    const parent = (tag) => withPaint.model.groups.find((g) => g.genTag === tag).genParent;
    expect(parent('camps~ashen-camp-north')).toBe('camps');
    expect(parent('camps~ashen-camp-north~halo')).toBe('camps~ashen-camp-north');
    // the zone belongs to its camp part, the container has no shape of its own
    expect(memberIds(withPaint.model, 'camps~ashen-camp-north')).toContain(zone(withPaint.model, 'Ashen Camp North').id);
    expect(withPaint.model.groups.find((g) => g.genTag === 'camps').memberIds).toEqual([]);
    expect(subtreeGroups(withPaint.model, 'camps~ashen-camp-north').map((g) => g.genTag)).toEqual(['camps~ashen-camp-north', 'camps~ashen-camp-north~halo', 'camps~ashen-camp-north~clearing']);
  });

  it('moving the parent moves every camp with its paint rigidly; moving one camp part moves only that camp', () => {
    const before = withPaint.model;
    const all = engine([{ op: 'shape.move', as: 'moved', target: '@camps', dx: 25, dy: -10 }], { territory: TERR, model: before });
    expect(all.ok, JSON.stringify(all.diagnostics)).toBe(true);
    const z0 = zone(before, 'Ashen Camp East').points;
    const z1 = zone(all.model, 'Ashen Camp East').points;
    expect(z1.map((p) => [p.x - 25, p.y + 10])).toEqual(z0.map((p) => [p.x, p.y]));
    const halo0 = zonesOf(before, 'camps~ashen-camp-east~halo')[0].points;
    const halo1 = zonesOf(all.model, 'camps~ashen-camp-east~halo')[0].points;
    expect(halo1.map((p) => [p.x - 25, p.y + 10])).toEqual(halo0.map((p) => [p.x, p.y]));
    const one = engine([{ op: 'shape.move', as: 'moved', target: { tag: 'camps~ashen-camp-east' }, dx: 25, dy: 0 }], { territory: TERR, model: before });
    expect(shapeOf(one.model, 'Ashen Camp North')).toBe(shapeOf(before, 'Ashen Camp North'));
    expect(shapeOf(one.model, 'Ashen Camp East')).not.toBe(shapeOf(before, 'Ashen Camp East'));
  });

  it('"@<zone name>.centroid" is the exact centre of the camp as reported; "@camps.camp" is the role reference of the zones', () => {
    const out = engine([{ op: 'point.add', as: 'marker', name: 'North Marker', kind: 'Landmark', at: '@Ashen Camp North.centroid' }, { op: 'point.add', as: 'mid', name: 'Camps Mid', kind: 'Landmark', at: '@camps.camp' }], { territory: TERR, model: withPaint.model });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const [north, east, west] = rows(withPaint);
    const marker = out.model.points.find((p) => p.name === 'North Marker');
    expect([marker.x, marker.y]).toEqual(north.at);
    const mid = out.model.points.find((p) => p.name === 'Camps Mid');
    expect(mid.x).toBeCloseTo((north.at[0] + east.at[0] + west.at[0]) / 3, 0);
    expect(mid.y).toBeCloseTo((north.at[1] + east.at[1] + west.at[1]) / 3, 0);
  });

  it('adding a camp never relabels the ids of the others (zones and paint)', () => {
    const four = engine([...WORLD, { ...CAMPS, paint: PAINT, camps: [...CAMPS.camps, { name: 'Ashen Camp South', dir: 'S', spread: 60 }] }], { territory: TERR, model: withPaint.model });
    expect(four.ok, JSON.stringify(four.diagnostics)).toBe(true);
    for (const n of NAMES) expect(zone(four.model, n).id).toBe(zone(withPaint.model, n).id);
    const ids = (m) => [...m.zones, ...m.colorZones].map((s) => s.id);
    for (const id of ids(withPaint.model)) expect(ids(four.model)).toContain(id);
  });

  it('a camp feature can hang under a parent feature (the parent param of every creating op)', () => {
    const out = engine([...WORLD, { op: 'note', as: 'n1', text: 'x' }, { op: 'rect.add', as: 'region', cx: 0, cy: 0, w: 10, h: 10, color: '#111111' }, { ...CAMPS, parent: '@region' }], { territory: TERR });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.groups.find((g) => g.genTag === 'camps').genParent).toBe('region');
  });
});

describe('the dressing paint', () => {
  const out = engine([WASH, ...WORLD.slice(1), { ...CAMPS, paint: PAINT, order: { above: '@wash' } }], { territory: TERR });
  const d = out.ops.at(-1).details;

  it('a halo around and a clearing inside every camp: bands of ground colour, roles, counts, the colour-zone budget reported', () => {
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    for (const slug of ['ashen-camp-north', 'ashen-camp-east', 'ashen-camp-west']) {
      const halo = zonesOf(out.model, `camps~${slug}~halo`);
      const clearing = zonesOf(out.model, `camps~${slug}~clearing`);
      expect(halo.length).toBeGreaterThanOrEqual(3);
      expect(clearing.length).toBeGreaterThanOrEqual(2);
      expect(halo.every((z) => z.role === 'halo')).toBe(true);
      expect(clearing.every((z) => z.role === 'patch')).toBe(true);
      expect(halo[0].color).toBe('#6f8a45');
      expect(clearing.at(-1).color).toBe('#7a5b36');
    }
    const zonesMade = ['ashen-camp-north', 'ashen-camp-east', 'ashen-camp-west'].reduce((n, s) => n + zonesOf(out.model, `camps~${s}~halo`).length + zonesOf(out.model, `camps~${s}~clearing`).length, 0);
    expect(d.paint.colorZonesCreated).toBe(zonesMade);
    expect(d.paint.colorZonesOnMap).toBe(out.model.colorZones.length);
    expect(d.camps[0].halo.bands).toBeGreaterThanOrEqual(3);
    expect(d.camps[0].clearing.bands).toBeGreaterThanOrEqual(2);
  });

  it('order puts the paint right above the wash; the camps (zones) are in their own array', () => {
    expect(out.model.colorZones[0].color).toBe('#6f8a45');
    expect(out.model.colorZones[1].role).toBe('halo');
    expect(out.model.zones).toHaveLength(3);
  });

  it('applying again changes nothing; changing the paint changes only the paint (the camp zones are untouched)', () => {
    const again = engine([WASH, ...WORLD.slice(1), { ...CAMPS, paint: PAINT, order: { above: '@wash' } }], { territory: TERR, model: out.model });
    expect(text(again.model)).toBe(text(out.model));
    const recoloured = engine([WASH, ...WORLD.slice(1), { ...CAMPS, paint: { ...PAINT, halo: { ...PAINT.halo, palette: ['#6f8a45', '#3d3322'] } }, order: { above: '@wash' } }], { territory: TERR, model: out.model });
    expect(recoloured.ok, JSON.stringify(recoloured.diagnostics)).toBe(true);
    for (const n of NAMES) expect(shapeOf(recoloured.model, n)).toBe(shapeOf(out.model, n));
    expect(recoloured.diff.counts.deleted).toBe(0);
    expect(recoloured.diff.counts.changed).toBeGreaterThan(0);
  });

  it('a halo that cannot be a smooth gradient says so (OPS-170) like any gradient; contours bigger than a band warn (OPS-173)', () => {
    const harsh = engine([...WORLD, { ...CAMPS, camps: ['Ashen Camp North'], paint: { halo: { palette: ['#000000', '#ffffff'], width: 60, steps: 3 } } }], { territory: TERR });
    expect(codes(harsh)).toContain('OPS-170');
    const rough = engine([...WORLD, { ...CAMPS, camps: ['Ashen Camp North'], paint: { halo: { palette: ['#6f8a45', '#5a4d33'], width: 60, ragged: { amp: 30, scale: 60 } } } }], { territory: TERR });
    expect(codes(rough)).toContain('OPS-173');
  });
});

describe('visibility: an op sees only what is above it', () => {
  it('a feature the batch makes LATER cannot be avoided: the reference fails the same way on a fresh build and on a re-apply', () => {
    const later = { op: 'polygon.add', as: 'later-rock', kind: 'Cliff', color: '#5b5750', shape: { type: 'blob', cx: 0, cy: 0, r: 200, seed: 2 } };
    const ops = [...WORLD, { ...CAMPS, avoid: [{ ref: '@later-rock', margin: 100 }] }, later];
    const fresh = failure(ops, { territory: TERR });
    expect(fresh.code).toBe('OPS-002');
    expect(fresh.hint).toMatch(/defined later in this batch/);
    const built = engine([...WORLD, later], { territory: TERR });
    expect(failure(ops, { territory: TERR, model: built.model }).code).toBe('OPS-002');
  });

  it('the search reads the world as a fresh build would see it: a rock made AFTER the camps (and present on the map from an earlier apply) is invisible to a reroll', () => {
    const [north] = rows(first);
    const rock = { op: 'polygon.add', as: 'late-rock', kind: 'Cliff', color: '#5b5750', shape: { type: 'blob', cx: north.at[0], cy: north.at[1], r: 330, roughness: 0.1, seed: 2 } };
    const a = engine([...WORLD, CAMPS, rock], { territory: TERR });
    expect(a.ok, JSON.stringify(a.diagnostics)).toBe(true);
    const b = engine([...WORLD, { ...CAMPS, reroll: true }, rock], { territory: TERR, model: a.model });
    expect(b.ok, JSON.stringify(b.diagnostics)).toBe(true);
    expect(text(b.model)).toBe(text(a.model)); // reroll under the same rock = the same camps: the rock does not exist yet at the op
    // ABOVE the camps the same rock IS seen: the camp avoids it (cover and room) and lands elsewhere
    const c = engine([...WORLD, rock, CAMPS], { territory: TERR });
    expect(c.ok, JSON.stringify(c.diagnostics)).toBe(true);
    expect(rows(c)[0].at).not.toEqual(north.at);
  });

  it('a camp placed above another camp op counts as an existing zone of the same kind for the later one', () => {
    const one = { ...CAMPS, camps: ['Ashen Camp North'], as: 'camp-1' };
    const two = { ...CAMPS, camps: ['Ashen Camp East'], as: 'camp-2' };
    const out = engine([...WORLD, one, two], { territory: TERR });
    const at = (as) => out.ops.find((o) => o.as === as).details.camps[0].at;
    expect(Math.hypot(at('camp-1')[0] - at('camp-2')[0], at('camp-1')[1] - at('camp-2')[1])).toBeGreaterThanOrEqual(600);
    expect(failure([...WORLD, one, { ...two, spacing: 5000 }], { territory: TERR }).code).toBe('OPS-022');
  });
});
