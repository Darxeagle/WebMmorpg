// forest.kind / forest.flags / forest.thin: each fires on its mistake and stays quiet on what is fine (a proper forest, a zone of kind Forest, a thin wall that
// is not a forest, a thin piece that is part of a wider massif). The clean baseline stays silent with a proper forest in it.

import { describe, it, expect } from 'vitest';
import { cleanModel, validate, only, rect, square } from './helpers.js';

const FOREST_IDS = ['forest.kind', 'forest.flags', 'forest.thin'];
const found = (model, id) => only(validate(model), id);
const strip = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
/** A forest polygon (kind exactly "Forest") with extra fields. */
const forest = (m, points, fields = {}) => Object.assign(m.addPolygon(points), { kind: 'Forest', name: 'Wood', ...fields });

describe('forest.* stay quiet on a proper forest', () => {
  it('a wide forest with the exact label: no forest finding of any check', () => {
    const model = cleanModel((m) => forest(m, square(1400, 1400, 300)));
    const res = validate(model);
    expect(res.findings.filter((f) => f.id.startsWith('forest.'))).toEqual([]);
  });

  it('a proper forest does not make the validation noisy at all (it is only an obstacle to the other checks)', () => {
    const model = cleanModel((m) => forest(m, square(1400, 1400, 300)));
    const res = validate(model);
    expect(res.findings.filter((f) => f.severity !== 'info' && !/^obst\.baked_stale$/.test(f.id)).map((f) => f.id)).toEqual([]);
  });
});

describe('forest.kind', () => {
  it('fires on a near-miss label of a polygon: forest, "Forest ", Forests, FOREST', () => {
    for (const label of ['forest', 'Forest ', 'Forests', 'FOREST', ' forests']) {
      const model = cleanModel((m) => Object.assign(m.addPolygon(square(1400, 1400, 300)), { kind: label, name: 'Almost' }));
      const f = found(model, 'forest.kind');
      expect(f, JSON.stringify(label)).toHaveLength(1);
      expect(f[0].severity).toBe('warn');
      expect(f[0].code).toBe('VAL-216');
      expect(f[0].subject).toMatchObject({ kind: 'polygon', name: 'Almost' });
      expect(f[0].message).toContain('ordinary wall');
      expect(f[0].location).toMatchObject({ x: 1400, y: 1400 });
      expect(f[0].suggest.text).toContain('forest.add');
    }
  });

  it('fires on a rect or a grid labelled Forest: only a polygon can be a forest', () => {
    const model = cleanModel((m) => {
      Object.assign(m.addRect(rect(1400, 1400, 300, 200)), { kind: 'Forest', name: 'Rect Wood' });
      Object.assign(m.addGrid(rect(-1400, 1400, 200, 200), 50), { kind: 'Forest', name: 'Grid Wood' });
    });
    const f = found(model, 'forest.kind');
    expect(f.map((x) => x.subject.kind).sort()).toEqual(['grid', 'rect']);
    expect(f.every((x) => x.message.includes('only an obstacle POLYGON can be a forest'))).toBe(true);
  });

  it('stays quiet on a proper forest, on other labels (Thicket, Dark Forest), on no label, and on zones and points called Forest', () => {
    const model = cleanModel((m) => {
      forest(m, square(1400, 1400, 300));
      Object.assign(m.addPolygon(square(-1400, 1400, 100)), { kind: 'Thicket' });
      Object.assign(m.addPolygon(square(-1400, -1400, 100)), { kind: 'Dark Forest' });
      m.addPolygon(square(1400, -1400, 100));
      Object.assign(m.addRect(rect(0, 1400, 200, 100)), { kind: 'Wall' });
      m.addZone(square(0, -1400, 200), 'Forest Camp', 'Forest');
      m.addPoint({ x: 100, y: 100 }, 'Forest Gate', 'forest');
    });
    expect(found(model, 'forest.kind')).toEqual([]);
  });
});

describe('forest.flags', () => {
  it('fires once per flagged forest and names every flag it carries', () => {
    const model = cleanModel((m) => {
      forest(m, square(1400, 1400, 300), { name: 'Walk-through', passable: true });
      forest(m, square(-1400, 1400, 300), { name: 'See-through', shootThrough: true, passable: true });
      forest(m, square(-1400, -1400, 300), { name: 'Hidden', invisible: true });
    });
    const f = found(model, 'forest.flags');
    expect(f).toHaveLength(3);
    const by = Object.fromEntries(f.map((x) => [x.subject.name, x]));
    expect(by['Walk-through'].data.flags).toEqual(['passable']);
    expect(by['See-through'].data.flags).toEqual(['passable', 'shootThrough']);
    expect(by.Hidden.data.flags).toEqual(['invisible']);
    expect(by['Walk-through'].message).toContain('you can walk through it');
    expect(by['See-through'].message).toContain('shots and sight pass');
    expect(by.Hidden.message).toContain('not drawn');
    expect(f.every((x) => x.severity === 'warn' && x.code === 'VAL-217')).toBe(true);
  });

  it('stays quiet on a forest without flags, on a false flag, and on a flagged obstacle that is no forest (obst.flags_effective covers those)', () => {
    const model = cleanModel((m) => {
      forest(m, square(1400, 1400, 300), { passable: false, shootThrough: false });
      Object.assign(m.addPolygon(square(-1400, 1400, 100)), { kind: 'Fence', shootThrough: true });
      Object.assign(m.addPolygon(square(-1400, -1400, 100)), { kind: 'forest', passable: true }); // a near-miss is forest.kind's business
    });
    expect(found(model, 'forest.flags')).toEqual([]);
  });

  it('a flagged forest also gets the general obst.flags_effective note (nothing is duplicated, both say their own thing)', () => {
    const model = cleanModel((m) => forest(m, square(1400, 1400, 300), { passable: true }));
    const res = validate(model);
    expect(only(res, 'forest.flags')).toHaveLength(1);
    expect(only(res, 'obst.flags_effective')).toHaveLength(1);
  });
});

describe('forest.thin', () => {
  it('fires on a forest thinner than 36 units (an offset of 18 inward is empty: the client first tree row sits 18 inside), and not on one just wide enough', () => {
    expect(found(cleanModel((m) => forest(m, strip(1000, 1400, 600, 34))), 'forest.thin')).toHaveLength(1); // 30..36 wide used to pass the old radius of 15 and shows no trees
    expect(found(cleanModel((m) => forest(m, strip(1000, 1400, 600, 38))), 'forest.thin')).toEqual([]);
    const thin = cleanModel((m) => forest(m, strip(1000, 1400, 600, 28), { name: 'Hedge' }));
    const f = found(thin, 'forest.thin');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warn', code: 'VAL-218', subject: { kind: 'polygon', name: 'Hedge' } });
    expect(f[0].message).toContain('no trees');
    expect(f[0].location).toMatchObject({ x: 1300, y: 1414 });
    const fine = cleanModel((m) => forest(m, strip(1000, 1400, 600, 40)));
    expect(found(fine, 'forest.thin')).toEqual([]);
  });

  it('a thin piece that overlaps or touches another visible forest is part of a wider massif: quiet; an isolated one next to it is not', () => {
    const model = cleanModel((m) => {
      forest(m, square(1400, 1400, 300), { name: 'Big' });
      forest(m, strip(1700, 1300, 80, 20), { name: 'Tongue' }); // overlaps Big by 0 .. its left edge 1700 is the right edge of Big: touches
      forest(m, strip(-1500, -1500, 600, 20), { name: 'Lone' });
    });
    const f = found(model, 'forest.thin');
    expect(f.map((x) => x.subject.name)).toEqual(['Lone']);
  });

  it('an invisible forest draws no trees at all, so it is not reported as thin (forest.flags reports it); a thin wall that is no forest is not looked at', () => {
    const model = cleanModel((m) => {
      forest(m, strip(1000, 1400, 600, 20), { invisible: true });
      Object.assign(m.addPolygon(strip(-1600, 1400, 600, 20)), { kind: 'Wall' });
    });
    expect(found(model, 'forest.thin')).toEqual([]);
  });

  it('does not crash on a forest with fewer than 3 points (geom.too_few_points reports it)', () => {
    const model = cleanModel((m) => forest(m, [{ x: 0, y: 1000 }, { x: 100, y: 1000 }]));
    const res = validate(model);
    expect(res.findings.some((f) => f.id === 'validation.check_crashed')).toBe(false);
    expect(found(model, 'forest.thin')).toEqual([]);
  });
});

describe('the checks are catalogued', () => {
  it('forest.kind, forest.flags and forest.thin are warnings from VAL-216 and run in a full validation', () => {
    const res = validate(cleanModel((m) => forest(m, square(1400, 1400, 300))));
    for (const id of FOREST_IDS) expect(res.report.checksRun).toContain(id);
  });
});
