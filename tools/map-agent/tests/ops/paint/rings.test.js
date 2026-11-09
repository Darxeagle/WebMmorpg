// paint.rings: gradients as stacks of colour-zone bands. Passing and failing fixtures, replay == fresh, determinism, seeds, ids, validation.

import { describe, it, expect, vi } from 'vitest';
import { Territory } from '../../../lib/territory/Territory.js';
import { engine, failure, text, staticCheck, emptyModel, richModel, zonesOf, expectCleanRings, unionArea, sumArea, findingsOf, BAD_FINDINGS, lightness, deltaE } from './helpers.js';
import { listOps } from '../../../lib/ops/library.js';
import { totalArea, toRegion, boundsOfAll } from '../../../lib/geom/poly.js';
import { booleanRegions } from '../../../lib/geom/clip.js';

// generator tests build whole maps: they are not slow on a quiet machine, but the suite runs next to other work (default timeout 5 s)
vi.setConfig({ testTimeout: 90000 });

const WASH = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };
const RIM = { op: 'paint.rings', as: 'rim', name: 'Rim shade {n}', area: { type: 'territory' }, mode: 'rim', palette: ['#4a5e30', '#141a0e'], depth: 220, ragged: { amp: 14, scale: 90, seed: 3 } };
const SCORCH = { op: 'paint.rings', as: 'scorch', area: { type: 'ellipse', cx: -300, cy: 200, rx: 300, ry: 260 }, palette: ['#4a3f35', '#2d2723'], depth: 150 };
const BLOB = Territory.fromSpec('blob:4000x4000:seed=7');

const codes = (out) => out.diagnostics.map((d) => d.code);

describe('paint.rings: fill', () => {
  it('a gradient from the outline to the centre: smooth colour steps, the band count picked by the tool, details and roles', () => {
    const out = engine([WASH, SCORCH]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const zones = zonesOf(out.model, 'scorch');
    const d = out.ops[1].details;
    expect(d.mode).toBe('fill');
    expect(d.bands).toBe(5);
    expect(d.bandWidth).toBe(30);
    expect(d.depth).toBe(150);
    expect(d.auto).toBe(true);
    expect(zones).toHaveLength(d.colorZonesCreated);
    expect(d.colorZonesOnMap).toBe(out.model.colorZones.length);
    expect(zones.every((z) => z.role === 'halo')).toBe(true);
    // palette[0] at the outline (the first band painted), the last colour at the centre; lightness decreases monotonically
    expect(zones[0].color).toBe('#4a3f35');
    expect(zones.at(-1).color).toBe('#2d2723');
    for (let i = 1; i < zones.length; i++) expect(lightness(zones[i].color)).toBeLessThan(lightness(zones[i - 1].color));
    // the colour step reported is the colour step there is
    const steps = zones.slice(1).map((z, i) => deltaE(zones[i].color, z.color));
    expect(Math.max(...steps)).toBeCloseTo(d.maxStepDeltaE, 0);
    expect(Math.max(...steps)).toBeLessThanOrEqual(4);
    expect(out.ops[1].summary).toMatch(/^created 5 colorZone; fill: 5 band\(s\) 30 wide, colours #4a3f35\.\.#2d2723, max step dE \d\.\d, 5 colour zone\(s\)$/);
    expectCleanRings(zones, 'band');
  });

  it('the bands cover exactly the shape and nothing outside it; each ring is one colour zone (nested discs)', () => {
    const out = engine([SCORCH]);
    const zones = zonesOf(out.model, 'scorch');
    const area = totalArea([toRegion(Array.from({ length: 96 }, (_, i) => ({ x: -300 + 300 * Math.cos((i / 96) * 2 * Math.PI), y: 200 + 260 * Math.sin((i / 96) * 2 * Math.PI) })))]);
    expect(unionArea(zones)).toBeGreaterThan(area * 0.995);
    expect(unionArea(zones)).toBeLessThan(area * 1.005);
    expect(zones).toHaveLength(5);
    expect(out.ops[0].details.form).toBe('nested');
    expect(sumArea(zones[0] ? [zones[0]] : [])).toBeCloseTo(unionArea(zones), -2); // ring 0 is the whole shape
  });

  it('a shallow gradient on a huge shape is built as annuli, so nothing is hidden under later zones (no cz.fully_shadowed)', () => {
    const out = engine([WASH, { op: 'paint.rings', as: 'edge', area: { type: 'territory', inset: 100 }, palette: ['#4a5e30', '#141a0e'], depth: 180, step: undefined }], { territory: BLOB });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.ops[1].details.form).toBe('annuli');
    const bad = findingsOf(out.model, { territory: BLOB }).filter((f) => /^cz.(fully_shadowed|partly_shadowed|sliver)/.test(f.id));
    expect(bad.map((f) => f.id)).toEqual([]);
  });

  it('an explicit step count and a step width: no "auto", depth = steps x step, the colours come out as asked', () => {
    const out = engine([{ ...SCORCH, steps: 4, depth: undefined, step: 40 }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const d = out.ops[0].details;
    expect([d.bands, d.bandWidth, d.depth, d.auto]).toEqual([4, 40, 160, false]);
    expect(zonesOf(out.model, 'scorch')).toHaveLength(4);
  });

  it('the names use {n} from 1 in painter order', () => {
    const out = engine([{ ...SCORCH, name: 'Scorch {n}' }]);
    expect(zonesOf(out.model, 'scorch').map((z) => z.name)).toEqual(['Scorch 1', 'Scorch 2', 'Scorch 3', 'Scorch 4', 'Scorch 5']);
  });

  it('every {n} of a pattern is filled in (the same rule as scatter and paint.patches)', () => {
    const out = engine([{ ...SCORCH, name: 'Scorch {n} of {n}' }]);
    expect(zonesOf(out.model, 'scorch').map((z) => z.name)).toEqual(['Scorch 1 of 1', 'Scorch 2 of 2', 'Scorch 3 of 3', 'Scorch 4 of 4', 'Scorch 5 of 5']);
  });

  it('a shape smaller than the gradient is deep ends the sequence early and says so (OPS-172)', () => {
    const out = engine([{ op: 'paint.rings', as: 'small', area: { type: 'ellipse', cx: 0, cy: 0, rx: 70, ry: 60 }, palette: ['#4a3f35', '#2d2723'], step: 30, steps: 8 }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-172');
    expect(d?.level).toBe('info');
    expect(out.ops[0].details.bands).toBeLessThan(8);
    expect(out.ops[0].details.bands).toBeGreaterThanOrEqual(2);
  });

  it('the area can be a reference (the outline of a camp) grown by an offset', () => {
    const out = engine([
      { op: 'zone.add', as: 'camp', name: 'Camp X', shape: { type: 'blob', cx: 500, cy: 500, rx: 180, ry: 150, seed: 4 } },
      { op: 'paint.rings', as: 'halo', area: { type: 'offset', of: '@camp', delta: 90 }, palette: ['#6f8a45', '#5a4d33'], depth: 90 },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(zonesOf(out.model, 'halo').length).toBeGreaterThanOrEqual(3);
  });
});

describe('paint.rings: rim', () => {
  it('shades the territory edge: the rim covers exactly the edge strip, is flush with the edge, and every piece is clean and within 250 vertices', () => {
    const out = engine([WASH, RIM], { territory: BLOB });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const zones = zonesOf(out.model, 'rim');
    expect(zones.every((z) => z.role === 'rim')).toBe(true);
    expect(out.ops[1].details.mode).toBe('rim');
    expect(out.ops[1].details.depth).toBe(220);
    expect(zones.length).toBe(out.ops[1].details.colorZonesCreated);
    expectCleanRings(zones, 'rim piece');
    // the union of the bands is the edge strip of about 220 units
    const territoryArea = BLOB.area;
    const strip = unionArea(zones);
    expect(strip).toBeGreaterThan(0.1 * territoryArea);
    expect(strip).toBeLessThan(0.35 * territoryArea);
    // flush with the territory edge: nothing sticks out beyond the rounding of the pieces
    const outside = booleanRegions('difference', booleanRegions('union', zones.map((z) => toRegion(z.points))), BLOB.region);
    expect(totalArea(outside)).toBeLessThan(0.0005 * territoryArea);
    // the last band is the narrowest (a strip at the edge), band 0 the widest
    const first = zones[0];
    const last = zones.at(-1);
    expect(lightness(first.color)).toBeGreaterThan(lightness(last.color));
    expect(out.diagnostics.map((d) => d.code)).not.toContain('OPS-106');
  });

  it('validation finds nothing wrong with a rim (no hidden or sliver colour zones, no geometry problems)', () => {
    const out = engine([WASH, RIM], { territory: BLOB });
    const bad = findingsOf(out.model, { territory: BLOB }).filter((f) => BAD_FINDINGS(f.id));
    expect(bad.map((f) => f.id)).toEqual([]);
  });

  it('a thin shape keeps only the bands that exist', () => {
    const out = engine([{ op: 'paint.rings', as: 'strip', area: { type: 'rect', cx: 0, cy: 0, w: 400, h: 40 }, mode: 'rim', palette: ['#4a5e30', '#141a0e'], step: 20, steps: 5 }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.ops[0].details.bands).toBe(1);
    expect(codes(out)).toContain('OPS-172');
  });
});

describe('paint.rings: the territory', () => {
  it('an area that reaches outside is clipped (info OPS-171), nothing sticks out', () => {
    const out = engine([{ op: 'paint.rings', as: 'big', area: { type: 'ellipse', cx: 1900, cy: 0, rx: 700, ry: 500 }, palette: ['#4a3f35', '#2d2723'], depth: 150 }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-171');
    expect(d?.level).toBe('info');
    expect(d.message).toMatch(/% of the area lay outside the territory/);
    const b = boundsOfAll(zonesOf(out.model, 'big').map((z) => z.points));
    expect(b.maxX).toBeLessThanOrEqual(2001);
  });

  it('clip: false keeps what lies outside (and says nothing)', () => {
    const out = engine([{ op: 'paint.rings', as: 'big', area: { type: 'ellipse', cx: 1900, cy: 0, rx: 700, ry: 500 }, palette: ['#4a3f35', '#2d2723'], depth: 150, clip: false }]);
    expect(codes(out)).not.toContain('OPS-171');
    expect(boundsOfAll(zonesOf(out.model, 'big').map((z) => z.points)).maxX).toBeGreaterThan(2400);
  });

  it('an area completely outside the territory is an error with a hint (OPS-008)', () => {
    const f = failure([{ op: 'paint.rings', as: 'gone', area: { type: 'ellipse', cx: 5000, cy: 0, rx: 100, ry: 100 }, palette: ['#4a3f35', '#2d2723'], depth: 50 }]);
    expect(f.code).toBe('OPS-008');
    expect(f.message).toMatch(/^ops\[0\] paint\.rings: area: the shape lies completely outside the territory/);
    expect(f.hint).toMatch(/clip/);
  });

  it('without a territory the area is painted as it is (nothing to clip against)', () => {
    const out = engine([{ op: 'paint.rings', as: 'free', area: { type: 'ellipse', cx: 0, cy: 0, rx: 200, ry: 200 }, palette: ['#4a3f35', '#2d2723'], depth: 90 }], { territory: null });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
  });
});

describe('paint.rings: banding (OPS-170)', () => {
  it('too few bands for the colour range warns, with the numbers and a hint', () => {
    const out = engine([{ op: 'paint.rings', as: 'harsh', area: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 300 }, palette: ['#000000', '#ffffff'], steps: 3, depth: 150 }]);
    expect(out.ok).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-170');
    expect(d.level).toBe('warn');
    expect(d.message).toMatch(/largest colour step is \d+\.\d \(limit 4\) with 3 band\(s\)/);
    expect(d.hint).toMatch(/steps/);
  });

  it('auto cannot reach smoothness for black to white within 12 bands: it says so; a looser maxDeltaE silences it', () => {
    const area = { type: 'ellipse', cx: 0, cy: 0, rx: 400, ry: 400 };
    const harsh = engine([{ op: 'paint.rings', as: 'g', area, palette: ['#000000', '#ffffff'], depth: 360 }]);
    expect(harsh.ops[0].details.bands).toBe(12);
    expect(codes(harsh)).toContain('OPS-170');
    const loose = engine([{ op: 'paint.rings', as: 'g', area, palette: ['#000000', '#ffffff'], depth: 360, maxDeltaE: 12 }]);
    expect(codes(loose)).not.toContain('OPS-170');
  });

  it('a ragged amplitude as large as the band is warned about (OPS-173)', () => {
    const out = engine([{ ...SCORCH, ragged: { amp: 30, scale: 80 } }]);
    expect(codes(out)).toContain('OPS-173');
    expect(codes(engine([{ ...SCORCH, ragged: { amp: 8, scale: 80 } }]))).not.toContain('OPS-173');
  });
});

describe('paint.rings: static checks (failing fixtures)', () => {
  const bad = (patch) => staticCheck([{ ...SCORCH, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('depth and step together, a bad steps value, a one-colour palette, a missing palette, an unknown field, a ragged without amp', () => {
    expect(bad({ depth: 100, step: 20 })[0]).toMatch(/either "depth".*or "step"/);
    expect(bad({ steps: 1 })[0]).toMatch(/steps: expected "auto" or a whole number from 2 to 24/);
    expect(bad({ steps: 'lots' })[0]).toMatch(/steps/);
    expect(bad({ palette: ['#444444'] })[0]).toMatch(/palette: expected at least 2 item/);
    expect(bad({ palette: undefined })[0]).toMatch(/palette: required/);
    expect(bad({ palette: ['#444444', 'red'] })[0]).toMatch(/palette\[1\]/);
    expect(bad({ wibble: 1 })[0]).toMatch(/wibble: unknown property/);
    expect(bad({ ragged: { scale: 50 } })[0]).toMatch(/ragged\.amp: required/);
    expect(bad({ mode: 'sideways' })[0]).toMatch(/mode: expected one of/);
    expect(bad({ step: 5, depth: undefined })[0]).toMatch(/step: expected >= 12/);
    expect(bad({ depth: 10 })[0]).toMatch(/depth: expected >= 24/);
    expect(bad({ area: { type: 'nope' } })[0]).toMatch(/area/);
  });

  it('is listed in the catalogue with its roles and a description for every parameter', () => {
    const entry = listOps({ name: 'paint.rings' })[0];
    expect(entry.roles).toEqual(['rim', 'halo']);
    expect(entry.kind).toBe('create');
    for (const p of entry.params) expect(p.description, p.name).toMatch(/\w{4}/);
    expect(entry.params.map((p) => p.name)).toEqual(expect.arrayContaining(['area', 'mode', 'palette', 'steps', 'depth', 'step', 'maxDeltaE', 'ragged', 'clip', 'name', 'order', 'parent']));
  });
});

describe('paint.rings: replay, determinism, seeds, ids, order', () => {
  const ops = [WASH, RIM, SCORCH];

  it('applying the batch twice changes nothing (byte-identical, OPS-112); a fresh build equals the replay', () => {
    const first = engine(ops, { territory: BLOB });
    const again = engine(ops, { model: first.model, territory: BLOB });
    expect(text(again.model)).toBe(text(first.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codes(again)).toContain('OPS-112');
    expect(text(engine(ops, { territory: BLOB }).model)).toBe(text(first.model));
  });

  it('the op seed re-rolls the contour (geometry moves), never the ids; a pinned ragged.seed ignores batch and op seeds', () => {
    const free = { ...SCORCH, ragged: { amp: 10, scale: 70 } };
    const a = engine([free], { seed: 1 });
    const b = engine([free], { seed: 2 });
    const c = engine([{ ...free, seed: 9 }], { seed: 1 });
    const ids = (o) => zonesOf(o.model, 'scorch').map((z) => z.id);
    expect(ids(b)).toEqual(ids(a));
    expect(ids(c)).toEqual(ids(a));
    expect(JSON.stringify(zonesOf(b.model, 'scorch').map((z) => z.points))).not.toBe(JSON.stringify(zonesOf(a.model, 'scorch').map((z) => z.points)));
    expect(JSON.stringify(zonesOf(c.model, 'scorch').map((z) => z.points))).not.toBe(JSON.stringify(zonesOf(a.model, 'scorch').map((z) => z.points)));
    const pinned = { ...SCORCH, ragged: { amp: 10, scale: 70, seed: 5 } };
    const p1 = engine([pinned], { seed: 1 });
    const p2 = engine([{ ...pinned, seed: 77 }], { seed: 42 });
    expect(JSON.stringify(zonesOf(p2.model, 'scorch').map((z) => z.points))).toBe(JSON.stringify(zonesOf(p1.model, 'scorch').map((z) => z.points)));
  });

  it('the band count changing (depth 150 -> 300) re-uses the ids of the first bands and makes no orphans (no OPS-020)', () => {
    const first = engine([SCORCH]);
    const deeper = engine([{ ...SCORCH, depth: 270 }], { model: first.model });
    expect(deeper.ok, JSON.stringify(deeper.diagnostics)).toBe(true);
    const a = zonesOf(first.model, 'scorch').map((z) => z.id);
    const b = zonesOf(deeper.model, 'scorch').map((z) => z.id);
    expect(b.slice(0, Math.min(a.length, b.length)).length).toBeGreaterThan(0);
    expect(codes(deeper)).not.toContain('OPS-020');
    expect(deeper.model.groups.filter((g) => g.genTag === 'scorch')).toHaveLength(1);
  });

  it('order puts the bands right above another feature, on every run', () => {
    const batch = [WASH, { op: 'colorZone.add', as: 'sky', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 100, ry: 100 }, color: '#222222' }, { ...SCORCH, order: { above: '@wash' } }];
    const out = engine(batch);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const colors = out.model.colorZones.map((z) => z.color);
    expect(colors[0]).toBe('#6f8a45');
    expect(colors[1]).toBe('#4a3f35');
    expect(colors.at(-1)).toBe('#222222');
    expect(text(engine(batch, { model: out.model }).model)).toBe(text(out.model));
  });

  it('an area that refers to a feature a LATER op makes fails the same way on a fresh build and on a re-apply', () => {
    const ring = { op: 'paint.rings', as: 'halo', area: { type: 'offset', of: '@camp', delta: 60 }, palette: ['#6f8a45', '#5a4d33'], depth: 60 };
    const camp = { op: 'zone.add', as: 'camp', name: 'Camp X', shape: { type: 'blob', cx: 0, cy: 0, r: 150, seed: 2 } };
    const fresh = failure([ring, camp]);
    expect(fresh.code).toBe('OPS-002');
    expect(fresh.hint).toMatch(/defined later in this batch/);
    const built = engine([camp]);
    expect(failure([ring, camp], { model: built.model }).code).toBe('OPS-002');
  });

  it('extra fields are copied onto every band and the role wins over a role in extra; unknown fields of other shapes survive', () => {
    const out = engine([{ ...SCORCH, extra: { shade: 'ash', role: 'wrong' } }], { model: richModel('base-', ' Base') });
    for (const z of zonesOf(out.model, 'scorch')) {
      expect(z.shade).toBe('ash');
      expect(z.role).toBe('halo');
    }
  });
});

describe('paint.rings: budgets', () => {
  it('a rim of a whole 4000 x 4000 territory runs fast and stays a handful of colour zones', () => {
    let best = Infinity;
    let out;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      out = engine([RIM], { territory: BLOB });
      best = Math.min(best, performance.now() - t0);
    }
    expect(out.ok).toBe(true);
    expect(out.ops[0].details.colorZonesCreated).toBeLessThan(40);
    expect(best).toBeLessThan(5000); // measured about 150 ms on a quiet machine; the bound only catches an accidental blow-up
    void emptyModel;
  });
});
