// Validation of decor: the data shape (schema.decor), the registry type (decor.type_unknown), where a prop stands (decor.in_obstacle, decor.on_water,
// decor.near_contract, decor.tint_extreme, terr.decor_outside), the limits, and the checks that read the compiled geometry and so see the footprints
// (reach.*, obst.sealed_gap). The registry is the fixture of helpers/decorRegistry.js.

import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { cleanModel, validate, only, territoryOf, square, rect } from './helpers.js';
import { fixtureDecor, decorObject, decorJson } from '../helpers/decorRegistry.js';
import { tempDir } from '../helpers/tmp.js';
import { DecorRegistryError } from '../../lib/decor/registry.js';

const options = { decorRegistry: fixtureDecor() };
const withDecor = (...objects) => cleanModel((m) => m.decor.push(...objects));
const run = (model, extra = {}) => validate(model, { ...options, ...extra });
const fired = (res, id) => only(res, id);

describe('a map with sensible decor is silent', () => {
  it('walk-through bushes, a signpost on open ground and a haystack well away from everything produce no decor finding, strict or not', () => {
    const model = withDecor(decorObject('bush', 300, 300), decorObject('bush', 340, 300, { color: '#5f6e45', scale: 1.3, flip: true }), decorObject('signpost', -300, -600), decorObject('haystack', 1200, 1200));
    const res = run(model, { strict: true });
    expect(res.findings.filter((f) => /^(decor|schema\.decor|terr\.decor)/.test(f.id))).toEqual([]);
    expect(res.report.ok).toBe(true);
    expect(res.report.checksRun).toEqual(expect.arrayContaining(['schema.decor', 'decor.type_unknown', 'decor.in_obstacle', 'decor.on_water', 'decor.near_contract', 'decor.tint_extreme', 'terr.decor_outside']));
  });
});

describe('schema.decor and the generic schema checks on decor', () => {
  it('a missing type, a scale out of range, a flip that is not a boolean and a colour that is not #rrggbb are errors that say how to fix them', () => {
    const model = withDecor({ id: 'd1', x: 0, y: 0 }, decorObject('bush', 10, 10, { scale: 0.2 }), decorObject('bush', 20, 20, { flip: 'yes' }), decorObject('bush', 30, 30, { color: '#abc' }));
    const found = fired(run(model), 'schema.decor');
    expect(found.map((f) => f.data.field).sort()).toEqual(['color', 'flip', 'scale', 'type']);
    expect(found.every((f) => f.severity === 'error' && f.code === 'VAL-008')).toBe(true);
    const scale = found.find((f) => f.data.field === 'scale');
    expect(scale.message).toMatch(/scale must be a number from 0\.6 to 1\.6 \(got 0\.2\)/);
    expect(scale.suggest.text).toMatch(/shape\.set/);
    expect(found[0].subject).toMatchObject({ kind: 'decor' });
  });

  it('is part of the cheap subset (apply reports it at once)', () => {
    const res = validate(withDecor({ id: 'd1', type: '', x: 0, y: 0 }), { ...options, level: 'cheap' });
    expect(only(res, 'schema.decor')).toHaveLength(1);
  });

  it('coordinates: a non-finite x is schema.number_invalid and the map is not compiled; a fractional one is schema.coord_not_integer; a duplicate id is schema.id_duplicate', () => {
    const bad = run(withDecor(decorObject('bush', Number.NaN, 0)));
    expect(only(bad, 'schema.number_invalid')[0].message).toMatch(/decor #0: x is not a finite number/);
    expect(only(bad, 'compile.throws')).toEqual([]);
    expect(only(run(withDecor(decorObject('bush', 10.5, 0))), 'schema.coord_not_integer')).toHaveLength(1);
    const dup = run(withDecor(decorObject('bush', 1, 1, { id: 'same' }), decorObject('bush', 2, 2, { id: 'same' })));
    expect(only(dup, 'schema.id_duplicate')).toHaveLength(1);
  });

  it('the flags of a decor object: passable / shootThrough take true and false, a non-boolean is an error, invisible has no effect', () => {
    const model = withDecor(decorObject('bush', 1, 1, { passable: false, shootThrough: false }), decorObject('bush', 2, 2, { passable: 'no' }), decorObject('bush', 3, 3, { invisible: true }));
    const found = fired(run(model), 'schema.obstacle_flag');
    expect(found).toHaveLength(2);
    expect(found[0].severity).toBe('error');
    expect(found[0].message).toMatch(/"passable" must be true or false/);
    expect(found[1].severity).toBe('warn');
    expect(found[1].message).toMatch(/"invisible" has no effect on a decor/);
  });

  it('a decor colour of the wrong format is also a schema.color_format warning, like any shape', () => {
    expect(only(run(withDecor(decorObject('bush', 1, 1, { color: 'green' }))), 'schema.color_format')).toHaveLength(1);
  });
});

describe('decor.type_unknown', () => {
  it('names the object, the close ids and how to list them; the compile cannot run, so the report is not ok', () => {
    const res = run(withDecor(decorObject('hay_bale', 300, 300), decorObject('bush', 400, 400)));
    const [f] = fired(res, 'decor.type_unknown');
    expect(f).toMatchObject({ code: 'VAL-210', severity: 'error', location: { x: 300, y: 300 } });
    expect(f.message).toMatch(/\(hay_bale\) has a type that is not in the decor registry.*did you mean "hay_bales"/);
    expect(f.suggest.text).toMatch(/query <map> decor/);
    expect(only(res, 'compile.throws')).toHaveLength(1);
    expect(only(res, 'compile.throws')[0].message).toMatch(/not in the decor registry/);
    expect(res.report.ok).toBe(false);
  });

  it('a registry that cannot be read is ONE info (the objects were not checked) next to the compile error', () => {
    const missing = path.join(tempDir(), 'none.json');
    const res = validate(withDecor(decorObject('bush', 1, 1), decorObject('bush', 2, 2)), { decorRegistry: missing });
    const found = fired(res, 'decor.type_unknown');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('info');
    expect(found[0].message).toMatch(/2 decor object\(s\) name a type, but the decor registry cannot be read/);
    expect(only(res, 'compile.throws')).toHaveLength(1);
    expect(res.report.ok).toBe(false);
    expect(DecorRegistryError).toBeDefined();
  });

  it('a type with no text is left to schema.decor', () => {
    expect(fired(run(withDecor({ id: 'd1', type: '', x: 0, y: 0 })), 'decor.type_unknown')).toEqual([]);
  });
});

describe('where a prop stands', () => {
  it('decor.in_obstacle: the foot point or a corner of the footprint in a drawn obstacle; an invisible barrier or a passable obstacle does not count', () => {
    const model = cleanModel((m) => {
      m.decor.push(decorObject('bush', -800, 600)); // in the house
      m.decor.push(decorObject('hay_bales', -800 + 130, 600)); // its footprint reaches into the house (the house is 200 wide, rotated 30 degrees)
      m.addRect(rect(1000, 1000, 200, 200, 0, { invisible: true }));
      m.decor.push(decorObject('bush', 1000, 1000)); // on an invisible barrier
      m.addRect(rect(-1000, -1000, 200, 200, 0, { passable: true }));
      m.decor.push(decorObject('bush', -1000, -1000)); // on a passable obstacle
      m.decor.push(decorObject('bush', 500, 500)); // free ground
    });
    const found = fired(run(model), 'decor.in_obstacle');
    expect(found.map((f) => [f.location.x, f.location.y])).toEqual([[-800, 600], [-670, 600]]);
    expect(found[1].message).toMatch(/footprint overlaps one/);
  });

  it('decor.on_water: the top ground paint is a water zone (role water / deep), or the prop is inside a Water obstacle', () => {
    const model = cleanModel((m) => {
      m.colorZones.push({ id: 'cz-w', name: '', color: '#2a5a8a', role: 'water', points: square(1200, 1200, 150) });
      m.colorZones.push({ id: 'cz-bank', name: '', color: '#a89a70', role: 'bank', points: square(1200, 1200, 40) }); // painted over it
      m.decor.push(decorObject('bush', 1100, 1100)); // on the water
      m.decor.push(decorObject('bush', 1200, 1200)); // on the bank painted over it
      const lake = m.addPolygon(square(-1200, -1200, 150));
      lake.kind = 'Water';
      m.decor.push(decorObject('bush', -1200, -1200)); // inside a Water obstacle
    });
    const found = fired(run(model), 'decor.on_water');
    expect(found.map((f) => [f.location.x, f.location.y, f.data.via]).sort((a, b) => a[0] - b[0])).toEqual([[-1200, -1200, 'obstacle'], [1100, 1100, 'paint']]);
  });

  it('decor.near_contract: only a prop that stops walking, on a point or inside a zone; walk-through props may stand anywhere', () => {
    const model = cleanModel((m) => {
      m.decor.push(decorObject('haystack', 215, 0)); // a haystack beside the Elder Maren Home point at (200, 0): its footprint (rx 32) covers it
      m.decor.push(decorObject('bush', 20, 0)); // a bush on Spawn: fine
      m.decor.push(decorObject('haystack', 700, -700)); // a haystack inside the camp zone (800, -800) +-300
      m.decor.push(decorObject('haystack', 1500, 1500, { passable: true })); // walk-through by instance
      m.decor.push(decorObject('haystack', -1500, 1500)); // clear
    });
    const found = fired(run(model), 'decor.near_contract');
    expect(found.map((f) => f.data)).toEqual([{ type: 'haystack', point: 'Elder Maren Home' }, { type: 'haystack', zone: 'Camp A' }]);
    expect(found[0].message).toMatch(/stops walking and stands on the point "Elder Maren Home"/);
    expect(found[1].message).toMatch(/stands on the zone "Camp A" \(monsters, resource nodes and NPCs are placed in zones without a walkable test\)/);
  });

  it('decor.tint_extreme: info when a channel is more than a factor of 2 away from the base colour; a colour close to it, or none, is silent', () => {
    const model = cleanModel((m) => {
      m.decor.push(decorObject('bush', 300, 300, { color: '#ffffff' }));
      m.decor.push(decorObject('bush', 340, 300, { color: '#6a7751' })); // close to #5a6741
      m.decor.push(decorObject('bush', 380, 300));
    });
    const found = fired(run(model), 'decor.tint_extreme');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'info', data: { color: '#ffffff', base: '#5a6741', tintRange: [0.5, 1.99] } });
  });

  it('terr.decor_outside: a prop outside the territory is a warning with its distance', () => {
    const found = fired(run(withDecor(decorObject('bush', 2300, 0), decorObject('bush', 100, 100))), 'terr.decor_outside');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warn', code: 'VAL-124', data: { distanceToTerritory: 300 } });
    expect(only(validate(withDecor(decorObject('bush', 2300, 0)), { ...options, level: 'cheap' }), 'terr.decor_outside')).toHaveLength(1);
  });
});

describe('limits', () => {
  const many = (n, type = 'bush') => Array.from({ length: n }, (_, i) => decorObject(type, (i % 60) * 60 - 1770, Math.floor(i / 60) * 60 - 1500, { id: `m${i}` }));

  it('more than 1200 decor objects warns, more than 1500 is an error', () => {
    const warn = fired(run(withDecor(...many(1210))), 'schema.limits');
    expect(warn).toHaveLength(1);
    expect(warn[0].severity).toBe('warn');
    expect(warn[0].message).toMatch(/1210 decor objects \(the limit is 1500, this is more than 1200\)/);
    const error = fired(run(withDecor(...many(1510))), 'schema.limits');
    expect(error).toHaveLength(1);
    expect(error[0].severity).toBe('error');
    expect(error[0].message).toMatch(/1510 decor objects \(more than 1500\)/);
  });

  it('more than 300 props that stop walking warns (each is a hole in the navmesh); walk-through ones do not count', () => {
    const solid = fired(run(withDecor(...many(310, 'signpost'))), 'schema.limits');
    expect(solid).toHaveLength(1);
    expect(solid[0].message).toMatch(/310 decor objects stop walking \(more than 300\)/);
    expect(fired(run(withDecor(...many(310, 'bush'))), 'schema.limits')).toEqual([]);
  });
});

describe('the geometry checks see the footprints', () => {
  it('a row of solid props across the territory splits it: reach.point_unreachable for what is behind it; walk-through props do not', () => {
    const row = (type, extra = {}, step = 60) => Array.from({ length: Math.ceil(4100 / step) + 1 }, (_, i) => decorObject(type, -2020 + i * step, 300, { id: `w${i}`, ...extra })); // haystacks are 64 wide: 60 apart is a wall; a bush is 32 wide
    const model = (type, extra, step) => cleanModel((m) => {
      m.points = m.points.filter((p) => p.name !== 'Elder Maren Home');
      m.obstacleRects.length = 0;
      m.decor.push(...row(type, extra, step));
      m.addPoint({ x: 0, y: 1500 }, 'Far Home', 'Home');
    });
    const unreachable = (res) => only(res, 'reach.point_unreachable').map((f) => f.subject.name);
    expect(unreachable(run(model('haystack')))).toContain('Far Home');
    expect(unreachable(run(model('haystack', { passable: true })))).not.toContain('Far Home');
    expect(unreachable(run(model('bush')))).not.toContain('Far Home');
    expect(unreachable(run(model('bush', {}, 25)))).not.toContain('Far Home'); // walk-through whatever the spacing
    expect(unreachable(run(model('bush', { passable: false }, 25)))).toContain('Far Home'); // made solid by the instance
  });

  it('two solid props close together make a sealed gap (obst.sealed_gap), spaced apart they do not', () => {
    const model = (gap) => cleanModel((m) => {
      m.decor.push(decorObject('hay_bales', 1000, 1000, { id: 'a' }), decorObject('hay_bales', 1000 + 58 + gap, 1000, { id: 'b' }));
    });
    expect(only(run(model(12)), 'obst.sealed_gap')).toHaveLength(1);
    expect(only(run(model(60)), 'obst.sealed_gap')).toEqual([]);
    expect(only(run(model(12)), 'obst.sealed_gap')[0].message).toMatch(/between decor "hay_bales".* and decor "hay_bales"/);
  });

  it('a solid prop on a road centre line is road.crosses_obstacle', () => {
    const model = cleanModel((m) => {
      m.addRoad([{ x: 600, y: 1200 }, { x: 1500, y: 1200 }], 40, '#b59b6a');
      m.decor.push(decorObject('haystack', 1000, 1200));
    });
    expect(only(run(model), 'road.crosses_obstacle')).toHaveLength(1);
  });

  it('the statistics and the report count the decor; the model is not changed by validating it', () => {
    const model = withDecor(decorObject('haystack', 1000, 1000), decorObject('bush', 500, 500));
    const before = JSON.stringify(model.toJSON());
    const res = run(model);
    expect(res.report.stats.counts).toMatchObject({ decor: 2 });
    expect(JSON.stringify(model.toJSON())).toBe(before);
  });
});

describe('a registry that changes the answer', () => {
  it('the same map validates against the registry it is given: a haystack made walk-through in the registry stops being a wall', () => {
    const walkThrough = decorJson();
    walkThrough.groups[1].types[0].passable = true;
    const model = (type) => cleanModel((m) => {
      m.points = m.points.filter((p) => p.name !== 'Elder Maren Home');
      m.obstacleRects.length = 0;
      m.decor.push(...Array.from({ length: 66 }, (_, i) => decorObject(type, -1950 + i * 60, 300, { id: `w${i}` })));
      m.addPoint({ x: 0, y: 1500 }, 'Far Home', 'Home');
    });
    const unreachable = (reg) => only(validate(model('haystack'), { decorRegistry: reg }), 'reach.point_unreachable').length;
    expect(unreachable(fixtureDecor())).toBe(1);
    expect(unreachable(fixtureDecor(walkThrough))).toBe(0);
    expect(territoryOf()).toBeDefined();
  });
});
