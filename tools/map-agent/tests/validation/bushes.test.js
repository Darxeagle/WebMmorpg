// bushes.kind / bushes.flags (VAL-219 / VAL-220), the second row of the vegetation table: each fires on its mistake and stays quiet on what is fine (a proper thicket, a Forest,
// a zone of kind Bushes). There is no bushes.thin. A proper thicket is invisible to the rest of the validation, because it carries passable and shootThrough: it is no obstacle
// for the reach, road and decor checks, and the general flags note leaves it out. The forest checks do not fire on a Bushes and the bushes checks not on a Forest.

import { describe, it, expect } from 'vitest';
import { CHECKS } from '../../lib/validation/codes.js';
import { cleanModel, validate, only, rect, square } from './helpers.js';

const found = (model, id) => only(validate(model), id);
/** A Bushes polygon (kind exactly "Bushes") with the flags the op stores, plus extra fields. */
const bushes = (m, points, fields = {}) => Object.assign(m.addPolygon(points), { kind: 'Bushes', name: 'Thicket', passable: true, shootThrough: true, ...fields });
const forest = (m, points, fields = {}) => Object.assign(m.addPolygon(points), { kind: 'Forest', name: 'Wood', ...fields });

describe('bushes.* stay quiet on a proper thicket', () => {
  it('no bushes finding of any check, and no check "bushes.thin" exists (the client draws at least one bush in any area)', () => {
    const model = cleanModel((m) => bushes(m, square(1400, 1400, 150)));
    expect(validate(model).findings.filter((f) => f.id.startsWith('bushes.'))).toEqual([]);
    expect(Object.keys(CHECKS).filter((id) => id.startsWith('bushes.')).sort()).toEqual(['bushes.flags', 'bushes.kind']);
  });

  it('a tiny or a very thin thicket is fine', () => {
    const model = cleanModel((m) => {
      bushes(m, square(1400, 1400, 3), { name: 'Tiny' });
      bushes(m, [{ x: -1500, y: -1500 }, { x: -900, y: -1500 }, { x: -900, y: -1494 }, { x: -1500, y: -1494 }], { name: 'Strip' });
    });
    expect(validate(model).findings.filter((f) => f.id.startsWith('bushes.') || f.id.startsWith('forest.'))).toEqual([]);
  });

  it('does not make the validation noisy at all: not even the general flags note (the flags are by design)', () => {
    const model = cleanModel((m) => bushes(m, square(1400, 1400, 150)));
    const res = validate(model);
    expect(only(res, 'obst.flags_effective')).toEqual([]);
    expect(res.findings.filter((f) => f.severity !== 'info' && !/^obst\.baked_stale$/.test(f.id)).map((f) => f.id)).toEqual([]);
  });
});

describe('bushes.kind', () => {
  it('fires on a near-miss label of a polygon: bushes, Bush, "Bushes ", BUSH, " bushes"', () => {
    for (const label of ['bushes', 'Bush', 'Bushes ', 'BUSH', ' bushes', 'BUSHES']) {
      const model = cleanModel((m) => Object.assign(m.addPolygon(square(1400, 1400, 150)), { kind: label, name: 'Almost' }));
      const f = found(model, 'bushes.kind');
      expect(f, JSON.stringify(label)).toHaveLength(1);
      expect(f[0].severity).toBe('warn');
      expect(f[0].code).toBe('VAL-219');
      expect(f[0].subject).toMatchObject({ kind: 'polygon', name: 'Almost' });
      expect(f[0].message).toContain('ordinary wall');
      expect(f[0].message).toContain('"Bushes"');
      expect(f[0].location).toMatchObject({ x: 1400, y: 1400 });
      expect(f[0].suggest.text).toContain('bushes.add');
    }
  });

  it('fires on a rect or a grid labelled Bushes: only a polygon can be a thicket', () => {
    const model = cleanModel((m) => {
      Object.assign(m.addRect(rect(1400, 1400, 300, 200)), { kind: 'Bushes', name: 'Rect Hedge' });
      Object.assign(m.addGrid(rect(-1400, 1400, 200, 200), 50), { kind: 'Bushes', name: 'Grid Hedge' });
    });
    const f = found(model, 'bushes.kind');
    expect(f.map((x) => x.subject.kind).sort()).toEqual(['grid', 'rect']);
    expect(f.every((x) => x.message.includes('only an obstacle POLYGON can be bushes'))).toBe(true);
    expect(f.every((x) => x.suggest.text.includes('bushes.add'))).toBe(true);
  });

  it('stays quiet on a proper thicket, on other labels (Thicket, Bushwood, Forest), on no label, and on zones and points called Bushes', () => {
    const model = cleanModel((m) => {
      bushes(m, square(1400, 1400, 150));
      Object.assign(m.addPolygon(square(-1400, 1400, 100)), { kind: 'Thicket' });
      Object.assign(m.addPolygon(square(-1400, -1400, 100)), { kind: 'Bushwood' });
      Object.assign(m.addPolygon(square(1400, -1400, 100)), { kind: 'Forest' });
      m.addPolygon(square(0, 1400, 100));
      Object.assign(m.addRect(rect(0, -1400, 200, 100)), { kind: 'Wall' });
      m.addZone(square(0, 1000, 100), 'Bushes Camp', 'Bushes');
      m.addPoint({ x: 100, y: 100 }, 'Bush Gate', 'bushes');
    });
    expect(found(model, 'bushes.kind')).toEqual([]);
  });

  it('the forest and bushes labels do not trigger each other\'s check', () => {
    const model = cleanModel((m) => {
      Object.assign(m.addPolygon(square(1400, 1400, 150)), { kind: 'bushes' });
      Object.assign(m.addPolygon(square(-1400, -1400, 150)), { kind: 'forest' });
    });
    expect(found(model, 'bushes.kind')).toHaveLength(1);
    expect(found(model, 'forest.kind')).toHaveLength(1);
  });
});

describe('bushes.flags', () => {
  it('fires on a Bushes without the flags: nothing, one of them, and invisible', () => {
    const model = cleanModel((m) => {
      bushes(m, square(1400, 1400, 150), { name: 'Bare', passable: undefined, shootThrough: undefined });
      bushes(m, square(-1400, 1400, 150), { name: 'Walk only', shootThrough: undefined });
      bushes(m, square(-1400, -1400, 150), { name: 'See only', passable: undefined });
      bushes(m, square(1400, -1400, 150), { name: 'Hidden', invisible: true });
    });
    const f = found(model, 'bushes.flags');
    expect(f).toHaveLength(4);
    expect(f.every((x) => x.severity === 'warn' && x.code === 'VAL-220' && x.subject.kind === 'polygon')).toBe(true);
    const by = Object.fromEntries(f.map((x) => [x.subject.name, x]));
    expect(by.Bare.data).toEqual({ flags: [], missing: ['passable', 'shootThrough'] });
    expect(by.Bare.message).toContain('not passable (it blocks walking)');
    expect(by.Bare.message).toContain('not shootThrough (it blocks shots and sight)');
    expect(by['Walk only'].data).toEqual({ flags: [], missing: ['shootThrough'] });
    expect(by['See only'].data).toEqual({ flags: [], missing: ['passable'] });
    expect(by['Walk only'].message).not.toContain('not passable');
    expect(by.Hidden.data).toEqual({ flags: ['invisible'] });
    expect(by.Hidden.message).toContain('not drawn');
    expect(by.Bare.suggest.text).toContain('bushes.add');
    expect(by.Bare.location).toMatchObject({ x: 1400, y: 1400 });
  });

  it('a Bushes that lacks the flags also gets the general note when it carries one of them (nothing is duplicated)', () => {
    const model = cleanModel((m) => bushes(m, square(1400, 1400, 150), { shootThrough: undefined }));
    expect(found(model, 'bushes.flags')).toHaveLength(1);
    expect(only(validate(model), 'obst.flags_effective')).toHaveLength(1);
  });

  it('stays quiet on a Forest (forest.flags says its own thing), on a flagged obstacle that is no thicket, and on a near-miss label', () => {
    const model = cleanModel((m) => {
      forest(m, square(1400, 1400, 150), { passable: true });
      Object.assign(m.addPolygon(square(-1400, 1400, 100)), { kind: 'Fence', shootThrough: true });
      Object.assign(m.addPolygon(square(-1400, -1400, 100)), { kind: 'bushes' }); // bushes.kind's business
    });
    expect(found(model, 'bushes.flags')).toEqual([]);
    expect(found(model, 'forest.flags')).toHaveLength(1);
  });

  it('forest.flags does not fire on a proper Bushes, and says a Forest with bushes-like flags is wrong (it points at bushes.add)', () => {
    const model = cleanModel((m) => {
      bushes(m, square(1400, 1400, 150));
      forest(m, square(-1400, -1400, 150), { passable: true, shootThrough: true });
    });
    const f = found(model, 'forest.flags');
    expect(f).toHaveLength(1);
    expect(f[0].subject.name).toBe('Wood');
    expect(f[0].suggest.text).toContain('bushes.add');
  });
});

describe('a proper thicket is no obstacle for the other checks', () => {
  it('over the Spawn it hides nothing (the same polygon without the flags makes the Spawn unwalkable)', () => {
    const proper = cleanModel((m) => bushes(m, square(0, 0, 150)));
    expect(validate(proper).findings.filter((f) => f.severity !== 'info' && !/^obst\.baked_stale$/.test(f.id)).map((f) => f.id)).toEqual([]);
    const walled = cleanModel((m) => bushes(m, square(0, 0, 150), { passable: undefined, shootThrough: undefined }));
    const ids = validate(walled).findings.map((f) => f.id);
    expect(ids).toContain('bushes.flags');
    expect(ids.some((id) => id.startsWith('reach.'))).toBe(true);
  });

  it('a road across a thicket raises nothing (across the same polygon without the flags it crosses a wall)', () => {
    const build = (fields) => cleanModel((m) => {
      bushes(m, square(1000, 600, 200), fields);
      m.addRoad([{ x: 700, y: 600 }, { x: 1300, y: 600 }], 40, '#b59b6a');
    });
    const res = validate(build({}));
    expect(only(res, 'road.crosses_obstacle')).toEqual([]);
    // (a road made by the bare model helper has fractional coordinates: schema.coord_not_integer is about the road, not the thicket)
    expect(res.findings.filter((f) => f.severity !== 'info' && !/^(obst\.baked_stale|schema\.coord_not_integer|road\.dead_end)$/.test(f.id)).map((f) => f.id)).toEqual([]);
    expect(only(validate(build({ passable: undefined, shootThrough: undefined })), 'road.crosses_obstacle')).toHaveLength(1);
  });
});
