// paint.patches: patchwork biomes. Passing and failing fixtures, replay == fresh, determinism, seeds, ids, accents, validation, budgets.

import { describe, it, expect, vi } from 'vitest';
import { Territory } from '../../../lib/territory/Territory.js';
import { engine, failure, text, staticCheck, zonesOf, memberIds, expectCleanRings, unionArea, sumArea, findingsOf, BAD_FINDINGS, deltaE } from './helpers.js';
import { listOps } from '../../../lib/ops/library.js';
import { totalArea, toRegion, ellipsePolygon, boundsOfAll } from '../../../lib/geom/poly.js';
import { booleanRegions } from '../../../lib/geom/clip.js';
import { ringGap } from '../../../lib/geom/segment.js';

// generator tests build whole maps: they are not slow on a quiet machine, but the suite runs next to other work (default timeout 5 s)
vi.setConfig({ testTimeout: 90000 });

const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };
const AREA = { type: 'ellipse', cx: 500, cy: -400, rx: 900, ry: 600, n: 96 };
const AREA_REGION = [toRegion(ellipsePolygon({ cx: 500, cy: -400, rx: 900, ry: 600, n: 96 }))];
const FOREST = { op: 'paint.patches', as: 'forest', name: 'Forest floor {n}', area: AREA, palette: ['#2f3a22', '#364529', '#2a361e'] };
const BLOB = Territory.fromSpec('blob:4000x4000:seed=7');

const codes = (out) => out.diagnostics.map((d) => d.code);
const patchesOf = (model, tag) => zonesOf(model, tag).filter((z) => memberIds(model, tag).has(z.id) && !(z.name ?? '').includes('accent'));

describe('paint.patches: the mosaic', () => {
  it('a biome of close tones: patches inside the area, every tone of the palette used, few colour zones, clean rings', () => {
    const out = engine([WASH, { ...FOREST, order: { above: '@wash' } }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const zones = zonesOf(out.model, 'forest');
    const d = out.ops[1].details;
    expect(d.tonesUsed).toBe(3);
    expect(d.cells).toBeGreaterThanOrEqual(15);
    expect(d.patches).toBe(zones.length);
    expect(d.colorZonesCreated).toBe(zones.length);
    expect(d.colorZonesOnMap).toBe(out.model.colorZones.length);
    expect(zones.length).toBeLessThan(d.cells); // merging united the cells of one tone
    expect(new Set(zones.map((z) => z.color))).toEqual(new Set(['#2f3a22', '#364529', '#2a361e']));
    expect(zones.every((z) => z.role === 'patch')).toBe(true);
    expect(zones.map((z) => z.name)).toEqual(zones.map((_, i) => `Forest floor ${i + 1}`));
    expectCleanRings(zones, 'patch');
    expect(out.ops[1].summary).toMatch(/^created \d+ colorZone; \d+ cells -> \d+ colour zone\(s\) in 3 tone\(s\)$/);
    // above the wash: the colour zone right after the wash is a patch
    expect(out.model.colorZones[0].color).toBe('#6f8a45');
    expect(out.model.colorZones[1].role).toBe('patch');
  });

  it('the patches fill the area without gaps and never overlap each other (shared borders stay shared)', () => {
    const out = engine([FOREST]);
    const zones = zonesOf(out.model, 'forest');
    const area = totalArea(AREA_REGION);
    const union = unionArea(zones);
    expect(union).toBeGreaterThan(area * 0.998);
    expect(union).toBeLessThan(area * 1.002);
    expect(sumArea(zones) - union).toBeLessThan(0.003 * area); // overlap only at the 1 unit cuts of a big piece
    expect(totalArea(booleanRegions('difference', booleanRegions('union', zones.map((z) => toRegion(z.points))), AREA_REGION))).toBeLessThan(0.002 * area);
  });

  it('merge: false keeps one colour zone per cell', () => {
    const merged = engine([FOREST]);
    const cells = engine([{ ...FOREST, merge: false }]);
    expect(zonesOf(cells.model, 'forest').length).toBeGreaterThan(zonesOf(merged.model, 'forest').length);
    expect(zonesOf(cells.model, 'forest').length).toBeGreaterThanOrEqual(cells.ops[0].details.cells - 3);
  });

  it('a smaller cell makes more patches; a huge biome is limited to 400 cells and says so (OPS-174)', () => {
    const small = engine([{ ...FOREST, cell: [120, 160] }]);
    const normal = engine([FOREST]);
    expect(small.ops[0].details.cells).toBeGreaterThan(normal.ops[0].details.cells);
    const huge = engine([{ ...FOREST, area: { type: 'territory' }, cell: [60, 80] }]);
    expect(huge.ok, JSON.stringify(huge.diagnostics)).toBe(true);
    expect(huge.ops[0].details.cells).toBeLessThanOrEqual(400);
    expect(huge.ops[0].details.enlarged).toBe(true);
    expect(huge.diagnostics.find((d) => d.code === 'OPS-174')?.level).toBe('info');
  });

  it('is clean for the validator: no hidden or sliver colour zones, nothing wrong with the geometry', () => {
    const out = engine([WASH, FOREST, { ...FOREST, as: 'meadow', area: { type: 'ellipse', cx: -800, cy: 900, rx: 800, ry: 500 }, palette: ['#7d9a4d', '#759448', '#6c8a44'], accents: { count: 15 } }]);
    const bad = findingsOf(out.model).filter((f) => BAD_FINDINGS(f.id));
    expect(bad.map((f) => f.id)).toEqual([]);
  });
});

describe('paint.patches: accents', () => {
  const WITH = { ...FOREST, accents: { count: 25, shift: 0.05, tone: 'both' } };

  it('lighter and darker blobs on top, in the child feature <as>~accents, each a shifted copy of the tone under it', () => {
    const out = engine([WASH, WITH]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const tags = out.model.groups.map((g) => g.genTag);
    expect(tags).toContain('forest~accents');
    const accentIds = memberIds(out.model, 'forest~accents');
    const accents = out.model.colorZones.filter((z) => accentIds.has(z.id));
    expect(accents.length).toBeGreaterThan(10);
    expect(accents.length).toBeLessThanOrEqual(25);
    expect(out.ops[1].details.accents).toBe(accents.length);
    expect(out.ops[1].details.colorZonesCreated).toBe(out.ops[1].details.patches + accents.length);
    const palette = ['#2f3a22', '#364529', '#2a361e'];
    for (const z of accents) {
      expect(z.role).toBe('patch');
      expect(palette).not.toContain(z.color); // an accent is a shifted tone, never a palette tone itself
      const nearest = Math.min(...palette.map((c) => deltaE(c, z.color)));
      expect(nearest).toBeLessThan(9); // a close tone
    }
    // darker AND lighter blobs both occur with tone "both"
    const l = (hex) => deltaE(hex, '#000000');
    const base = palette.map(l);
    expect(accents.some((z) => l(z.color) < Math.min(...base))).toBe(true);
    expect(accents.some((z) => l(z.color) > Math.max(...base))).toBe(true);
    // the accents are painted after the patches of the same op
    const zones = zonesOf(out.model, 'forest');
    expect(zones.slice(-accents.length).every((z) => accentIds.has(z.id))).toBe(true);
    expectCleanRings(accents, 'accent');
  });

  it('tone darker / lighter and an accent name; inset keeps the whole biome (patches and accents) away from the territory edge', () => {
    const dark = engine([{ ...WITH, accents: { count: 20, tone: 'darker', name: 'Shade {n}' } }]);
    const accents = zonesOf(dark.model, 'forest~accents');
    expect(accents.map((z) => z.name)).toEqual(accents.map((_, i) => `Shade ${i + 1}`));
    const palette = ['#2f3a22', '#364529', '#2a361e'];
    const lum = (hex) => deltaE(hex, '#000000');
    expect(accents.every((z) => lum(z.color) < Math.max(...palette.map(lum)))).toBe(true);
    // a biome that hugs the right edge: with inset 400 nothing of it comes closer than that
    const edgy = engine([{ ...FOREST, area: { type: 'ellipse', cx: 1500, cy: 0, rx: 700, ry: 700 }, inset: 400, accents: { count: 40 } }]);
    expect(edgy.ok, JSON.stringify(edgy.diagnostics)).toBe(true);
    expect(boundsOfAll(zonesOf(edgy.model, 'forest').map((z) => z.points)).maxX).toBeLessThanOrEqual(2000 - 399);
    expect(codes(edgy)).not.toContain('OPS-171'); // an explicit inset clips on purpose: no notice
    expect(zonesOf(edgy.model, 'forest~accents').length).toBeGreaterThan(5);
    const nothing = failure([{ ...FOREST, area: { type: 'ellipse', cx: 1950, cy: 0, rx: 80, ry: 80 }, inset: 400 }]);
    expect(nothing.code).toBe('OPS-008');
    expect(nothing.message).toMatch(/inside 400 of its edge/);
  });

  it('accents.avoid keeps the blobs clear of what exists ABOVE the op (a camp zone), by the margin; fewer fit, none ever overlap it', () => {
    const camp = { op: 'zone.add', as: 'camp', name: 'Camp Y', shape: { type: 'blob', cx: 500, cy: -400, rx: 220, ry: 180, seed: 4 } };
    const plain = engine([camp, { ...FOREST, accents: { count: 40 } }]);
    const clear = engine([camp, { ...FOREST, accents: { count: 40, avoid: [{ class: 'zones', margin: 100 }] } }]);
    expect(clear.ok, JSON.stringify(clear.diagnostics)).toBe(true);
    const zoneRing = clear.model.zones[0].points;
    const gap = (m) => Math.min(...zonesOf(m, 'forest~accents').map((z) => ringGap(z.points, zoneRing)));
    expect(gap(clear.model)).toBeGreaterThanOrEqual(99);
    expect(gap(plain.model)).toBeLessThan(99); // without avoid some blobs do sit on the camp
    expect(zonesOf(clear.model, 'forest~accents').length).toBeGreaterThan(10);
    // an avoid ref to a feature a LATER op makes is refused like everywhere else
    const f = failure([{ ...FOREST, accents: { count: 5, avoid: ['@later'] } }, camp.op === 'zone.add' ? { ...camp, as: 'later' } : camp]);
    expect(f.code).toBe('OPS-002');
  });

  it('adding accents or raising the count never moves the patches or the first accents (own streams)', () => {
    const a = engine([{ ...WITH, accents: { count: 10 } }]);
    const b = engine([{ ...WITH, accents: { count: 20 } }]);
    const patches = (o) => JSON.stringify(zonesOf(o.model, 'forest').filter((z) => !memberIds(o.model, 'forest~accents').has(z.id)).map((z) => z.points));
    expect(patches(b)).toBe(patches(a));
    const first = (o) => zonesOf(o.model, 'forest~accents').slice(0, 5).map((z) => z.id);
    expect(first(b)).toEqual(first(a));
  });

  it('the accents ride along when the parent feature moves', () => {
    const made = engine([WITH]);
    const moved = engine([{ op: 'shape.move', as: 'moved', target: '@forest', dx: 100, dy: 0 }], { model: made.model });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(moved.diff.counts.changed).toBe(zonesOf(made.model, 'forest').length);
  });
});

describe('paint.patches: territory, static checks', () => {
  it('a biome that reaches outside is clipped (OPS-171) and nothing sticks out; completely outside is OPS-008', () => {
    const out = engine([{ ...FOREST, area: { type: 'ellipse', cx: 1800, cy: 0, rx: 700, ry: 500 } }]);
    expect(codes(out)).toContain('OPS-171');
    expect(boundsOfAll(zonesOf(out.model, 'forest').map((z) => z.points)).maxX).toBeLessThanOrEqual(2001);
    const f = failure([{ ...FOREST, area: { type: 'ellipse', cx: 6000, cy: 0, rx: 100, ry: 100 } }]);
    expect(f.code).toBe('OPS-008');
    expect(f.message).toMatch(/^ops\[0\] paint\.patches: area: the shape lies completely outside the territory/);
  });

  const bad = (patch) => staticCheck([{ ...FOREST, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('a reversed cell range, a one-tone palette, a missing palette, accents without count, bad numbers, unknown fields', () => {
    expect(bad({ cell: [400, 300] })[0]).toMatch(/cell: expected \[min, max\] with min <= max/);
    expect(bad({ cell: [20, 300] })[0]).toMatch(/cell\[0\]: expected >= 60/);
    expect(bad({ palette: ['#444444'] })[0]).toMatch(/palette: expected at least 2 item/);
    expect(bad({ palette: undefined })[0]).toMatch(/palette: required/);
    expect(bad({ accents: { size: [10, 20] } })[0]).toMatch(/accents\.count: required/);
    expect(bad({ accents: { count: 5, size: [90, 40] } })[0]).toMatch(/accents\.size: expected \[min, max\]/);
    expect(bad({ accents: { count: 5, tone: 'purple' } })[0]).toMatch(/accents\.tone: expected one of/);
    expect(bad({ mix: { jitter: 3 } })[0]).toMatch(/mix\.jitter: expected <= 1/);
    expect(bad({ warp: { wobble: 1 } })[0]).toMatch(/warp\.wobble: unknown property/);
    expect(bad({ wibble: 1 })[0]).toMatch(/wibble: unknown property/);
  });

  it('is in the catalogue with its role and documented parameters', () => {
    const entry = listOps({ name: 'paint.patches' })[0];
    expect(entry.roles).toEqual(['patch']);
    for (const p of entry.params) expect(p.description, p.name).toMatch(/\w{4}/);
  });
});

describe('paint.patches: replay, determinism, seeds, ids', () => {
  const ops = [WASH, { ...FOREST, accents: { count: 15 } }];

  it('applying the batch twice changes nothing (byte-identical); a fresh build equals the replay; the same batch gives the same bytes', () => {
    const first = engine(ops);
    const again = engine(ops, { model: first.model });
    expect(text(again.model)).toBe(text(first.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codes(again)).toContain('OPS-112');
    expect(text(engine(ops).model)).toBe(text(first.model));
  });

  it('the batch seed and the op seed move the geometry, never the ids; pinned warp / mix seeds do not move at all', () => {
    const ids = (o) => zonesOf(o.model, 'forest').map((z) => z.id);
    const geom = (o) => JSON.stringify(zonesOf(o.model, 'forest').map((z) => z.points));
    const a = engine([FOREST], { seed: 1 });
    const b = engine([FOREST], { seed: 2 });
    const c = engine([{ ...FOREST, seed: 5 }], { seed: 1 });
    expect(geom(b)).not.toBe(geom(a));
    expect(geom(c)).not.toBe(geom(a));
    // the number of zones may differ between seeds, but the ids that exist on both sides are the same prefix
    const n = Math.min(ids(a).length, ids(b).length, ids(c).length);
    expect(ids(b).slice(0, n)).toEqual(ids(a).slice(0, n));
    expect(ids(c).slice(0, n)).toEqual(ids(a).slice(0, n));
    // sites still follow the op seed, but with both noise seeds pinned the borders and tones follow the pins only: same pins, same sites => same bytes
    const pinned = { ...FOREST, warp: { seed: 11 }, mix: { seed: 12 } };
    expect(geom(engine([pinned], { seed: 1 }))).toBe(geom(engine([pinned], { seed: 1 })));
  });

  it('re-applying with fewer cells (a different zone count) leaves no orphans and no OPS-020', () => {
    const first = engine([WASH, FOREST]);
    const next = engine([WASH, { ...FOREST, cell: [450, 600] }], { model: first.model });
    expect(next.ok, JSON.stringify(next.diagnostics)).toBe(true);
    expect(codes(next)).not.toContain('OPS-020');
    expect(next.model.groups.filter((g) => g.genTag === 'forest')).toHaveLength(1);
  });
});

describe('paint.patches: budgets', () => {
  it('a biome of a whole territory (up to 400 cells) runs in about a second and stays within the zone budget', () => {
    let best = Infinity;
    let out;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      out = engine([{ ...FOREST, area: { type: 'territory' }, cell: [200, 260], accents: { count: 40 } }], { territory: BLOB });
      best = Math.min(best, performance.now() - t0);
    }
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.ops[0].details.colorZonesOnMap).toBeLessThan(400);
    expect(best).toBeLessThan(8000); // measured about 400 ms on a quiet machine
  });
});
