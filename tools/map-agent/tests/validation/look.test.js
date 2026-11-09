// look.* (VAL-230 .. 242, VAL-241 retired): each check fires on its mistake and stays quiet on what is fine, the namespace runs on a map
// without a `look` too (the client has one look: that map is parchment), --strict promotes exactly what the README says, and a Hole or a drawn-only mass changes none of the
// blocker-based findings.

import { describe, it, expect } from 'vitest';
import { cleanModel, validate, only, rect, square, ctxOf } from './helpers.js';
import { CHECKS, STRICT_PROMOTED } from '../../lib/validation/codes.js';
import { fixtureDecor, decorObject } from '../helpers/decorRegistry.js';
import { totalArea } from '../../lib/geom/poly.js';

const LOOK_IDS = Object.keys(CHECKS).filter((id) => id.startsWith('look.'));
const FLAGS = { passable: true, shootThrough: true };
const decorOptions = { decorRegistry: fixtureDecor() };
const box = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** A model with the look set and whatever `fill` adds. */
const looked = (fill) => cleanModel((m) => { m.look = 'parchment'; fill?.(m); });
const hole = (m, points, fields = {}) => Object.assign(m.addPolygon(points), { kind: 'Hole', name: 'Hole', ...FLAGS, depthCm: 0, ...fields });
const mass = (m, points, fields = {}) => Object.assign(m.addPolygon(points), { kind: 'Building', name: 'Mass', ...fields });
const found = (model, id, options = {}) => only(validate(model, options), id);

describe('the look.* checks are catalogued', () => {
  it('twelve look checks VAL-230 .. 242 without the retired VAL-241, strict-promoted: hole_flags and mass_mismatch', () => {
    expect(LOOK_IDS.map((id) => CHECKS[id].code).sort()).toEqual(Array.from({ length: 13 }, (_, i) => `VAL-${230 + i}`).filter((c) => c !== 'VAL-241'));
    expect(Object.values(CHECKS).some((c) => c.code === 'VAL-241' || c.code === 'look.missing_look')).toBe(false);
    expect('cz.materials_limit' in CHECKS).toBe(false); // the material budget went with the materials
    expect(STRICT_PROMOTED).toEqual(expect.arrayContaining(['look.hole_flags', 'look.mass_mismatch']));
  });
});

describe('a map without a look is parchment', () => {
  it('runs the look.* checks like a map that states the look: the same findings', () => {
    const fill = (m) => {
      hole(m, square(1400, 1400, 50), { depthCm: 9999, heightCm: 0, kind: 'Holes' });
      mass(m, square(1000, 1000, 100), { heightCm: 99999, color: 'red', ...FLAGS });
    };
    const ids = (res) => res.findings.filter((f) => f.id.startsWith('look.')).map((f) => f.id).sort();
    const bare = ids(validate(cleanModel(fill)));
    expect(bare.length).toBeGreaterThan(0);
    expect(bare).toEqual(ids(validate(looked(fill))));
  });

  it('look.missing_look does not exist any more: height, depth and Holes without a `look` are fine', () => {
    const res = validate(cleanModel((m) => { hole(m, square(1400, 1400, 50)); mass(m, square(1000, 1000, 100), { heightCm: 600 }); }));
    expect(res.findings.filter((f) => f.id === 'look.missing_look' || f.code === 'VAL-241')).toEqual([]);
  });
});

describe('look.height_range and look.depth_range', () => {
  it('height: fires on 0, 5001, 1.5, "tall" and on a Hole with a height; quiet on 1, 5000 and no height', () => {
    for (const bad of [0, 5001, 1.5, 'tall', -5]) expect(found(looked((m) => mass(m, square(1400, 1400, 50), { heightCm: bad })), 'look.height_range'), String(bad)).toHaveLength(1);
    expect(found(looked((m) => hole(m, square(1400, 1400, 50), { heightCm: 300 })), 'look.height_range')[0].message).toContain('Hole');
    for (const good of [1, 5000, 450]) expect(found(looked((m) => mass(m, square(1400, 1400, 50), { heightCm: good })), 'look.height_range'), String(good)).toEqual([]);
    expect(found(looked((m) => mass(m, square(1400, 1400, 50))), 'look.height_range')).toEqual([]);
  });

  it('depth: fires on a depth out of range or fractional and on a depth on a non-Hole; quiet on -2000, 2000, 0', () => {
    for (const bad of [2001, -2001, 0.5, 'deep']) expect(found(looked((m) => hole(m, square(1400, 1400, 50), { depthCm: bad })), 'look.depth_range'), String(bad)).toHaveLength(1);
    const onMass = found(looked((m) => mass(m, square(1400, 1400, 50), { depthCm: 10 })), 'look.depth_range');
    expect(onMass).toHaveLength(1);
    expect(onMass[0].message).toContain('not a Hole');
    for (const good of [-2000, 2000, 0, -100]) expect(found(looked((m) => hole(m, square(1400, 1400, 50), { depthCm: good })), 'look.depth_range'), String(good)).toEqual([]);
  });
});

describe('look.hole_flags', () => {
  it('a Hole that is not passable is an error, one that only lacks shootThrough a warning that --strict turns into an error', () => {
    const noWalk = found(looked((m) => hole(m, square(1400, 1400, 50), { passable: undefined })), 'look.hole_flags');
    expect(noWalk).toHaveLength(1);
    expect(noWalk[0].severity).toBe('error');
    const model = looked((m) => hole(m, square(1400, 1400, 50), { shootThrough: undefined }));
    const soft = found(model, 'look.hole_flags');
    expect(soft[0].severity).toBe('warn');
    const strict = found(model, 'look.hole_flags', { strict: true });
    expect(strict[0]).toMatchObject({ severity: 'error', strict: true });
    expect(validate(model).report.ok).toBe(true);
    expect(validate(model, { strict: true }).report.ok).toBe(false);
  });

  it('is quiet on a proper Hole (both flags), also spelled "hole" in lower case', () => {
    expect(found(looked((m) => { hole(m, square(1400, 1400, 50)); hole(m, square(1000, 1000, 50), { kind: 'hole' }); }), 'look.hole_flags')).toEqual([]);
  });
});

describe('look.kind_near', () => {
  it('fires on hole, Holes, "Building ", walls, rocks and CLIFF; names the right kind', () => {
    for (const [label, near] of [['hole', 'Hole'], ['Holes', 'Hole'], ['Building ', 'Building'], ['walls', 'Wall'], ['Rocks', 'Rock'], ['CLIFF', 'Cliff'], [' fence', 'Fence']]) {
      const f = found(looked((m) => mass(m, square(1400, 1400, 50), { kind: label })), 'look.kind_near');
      expect(f, label).toHaveLength(1);
      expect(f[0].data.near).toBe(near);
    }
  });

  it('is quiet on the exact kinds, on other words (Cabin, Forest, House, Dark Wall) and on no kind', () => {
    const model = looked((m) => {
      for (const [i, kind] of ['Building', 'Wall', 'Fence', 'Rock', 'Cliff', 'Hole', 'Cabin', 'Forest', 'House', 'Dark Wall', undefined].entries()) mass(m, square(-1500 + i * 100, -1500, 20), { kind });
    });
    expect(found(model, 'look.kind_near')).toEqual([]);
  });
});

describe('look.color_format and look.color_missing', () => {
  it('colour format: fires on a mass with a height or a drawn-only mass or a Hole whose colour is not #rrggbb; quiet on #rrggbb and on a plain obstacle (schema.color_format judges that one)', () => {
    for (const bad of ['red', '#abc', '#aabbccdd', 'rgb(1,2,3)']) {
      expect(found(looked((m) => mass(m, square(1400, 1400, 50), { heightCm: 500, color: bad })), 'look.color_format'), bad).toHaveLength(1);
    }
    expect(found(looked((m) => mass(m, square(1400, 1400, 50), { ...FLAGS, color: 'red' })), 'look.color_format')).toHaveLength(1);
    expect(found(looked((m) => hole(m, square(1400, 1400, 50), { color: 'red' })), 'look.color_format')[0].severity).toBe('error');
    expect(found(looked((m) => { mass(m, square(1400, 1400, 50), { heightCm: 500, color: '#b4846a' }); hole(m, square(1000, 1000, 50), { color: '#C9B98F' }); }), 'look.color_format')).toEqual([]);
    expect(found(looked((m) => mass(m, square(1400, 1400, 50), { color: 'red' })), 'look.color_format')).toEqual([]);
  });

  it('colour missing: a ground-level room/yard/recess Hole without a colour is an info; quiet with a colour, with a depth, and for a door', () => {
    for (const role of ['room', 'yard', 'recess']) {
      const f = found(looked((m) => hole(m, square(1400, 1400, 50), { role })), 'look.color_missing');
      expect(f, role).toHaveLength(1);
      expect(f[0].severity).toBe('info');
    }
    expect(found(looked((m) => hole(m, square(1400, 1400, 50), { role: 'yard', color: '#c9b98f' })), 'look.color_missing')).toEqual([]);
    expect(found(looked((m) => hole(m, square(1400, 1400, 50), { role: 'yard', depthCm: -100 })), 'look.color_missing')).toEqual([]);
    expect(found(looked((m) => hole(m, square(1400, 1400, 50), { role: 'door' })), 'look.color_missing')).toEqual([]);
  });
});

describe('look.hole_over_blocker', () => {
  const houseRect = (m) => m.addRect(rect(1400, 1400, 200, 200)); // a plain blocking rect

  it('fires on a colourless depth-0 Hole with more than 20 % of its area over a blocker, with the share in the data', () => {
    const f = found(looked((m) => { houseRect(m); hole(m, box(1300, 1300, 1450, 1450)); }), 'look.hole_over_blocker');
    expect(f).toHaveLength(1);
    expect(f[0].data.overBlockerPercent).toBeGreaterThan(80);
  });

  it('is quiet on a Hole over open ground, over a gap of the collision, with a colour, with a depth, and when only 15 % lies over the blocker', () => {
    // two collision wings with a 100-unit gap; the door sits in the gap (a little over the wings' padding is not blocker)
    const gap = (m) => { m.addRect(rect(1300, 1400, 200, 200)); m.addRect(rect(1600, 1400, 200, 200)); };
    expect(found(looked((m) => { gap(m); hole(m, box(1410, 1300, 1490, 1500)); }), 'look.hole_over_blocker')).toEqual([]);
    expect(found(looked((m) => hole(m, box(-1500, 1300, -1400, 1400))), 'look.hole_over_blocker')).toEqual([]);
    expect(found(looked((m) => { houseRect(m); hole(m, box(1300, 1300, 1450, 1450), { color: '#c9b98f' }); }), 'look.hole_over_blocker')).toEqual([]);
    expect(found(looked((m) => { houseRect(m); hole(m, box(1300, 1300, 1450, 1450), { depthCm: -100 }); }), 'look.hole_over_blocker')).toEqual([]);
    // the blocker is x 1300..1500; a hole x 1470..1570 (100 wide) has 30 of 100 over it: 30 %... 15 % is x 1485..1585
    expect(found(looked((m) => { houseRect(m); hole(m, box(1485, 1300, 1585, 1500)); }), 'look.hole_over_blocker')).toEqual([]);
    expect(found(looked((m) => { houseRect(m); hole(m, box(1470, 1300, 1570, 1500)); }), 'look.hole_over_blocker')).toHaveLength(1);
  });

  it('does not count a drawn-only mass or another Hole as a blocker', () => {
    expect(found(looked((m) => { mass(m, box(1300, 1300, 1500, 1500), FLAGS); hole(m, box(1350, 1350, 1450, 1450)); }), 'look.hole_over_blocker')).toEqual([]);
  });
});

describe('look.door_no_mass', () => {
  it('fires on a door/room/recess Hole over no drawn mass; quiet over a mass (also a drawn-only one), and for a yard or window', () => {
    for (const role of ['door', 'room', 'recess']) expect(found(looked((m) => hole(m, square(1400, 1400, 50), { role })), 'look.door_no_mass'), role).toHaveLength(1);
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200), FLAGS); hole(m, square(1400, 1400, 50), { role: 'door' }); }), 'look.door_no_mass')).toEqual([]);
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200)); hole(m, square(1400, 1400, 50), { role: 'room' }); }), 'look.door_no_mass')).toEqual([]);
    for (const role of ['yard', 'window']) expect(found(looked((m) => hole(m, square(1400, 1400, 50), { role })), 'look.door_no_mass'), role).toEqual([]);
  });

  it('does not count an invisible obstacle or a plant as a drawn mass', () => {
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200), { invisible: true }); hole(m, square(1400, 1400, 50), { role: 'door' }); }), 'look.door_no_mass')).toHaveLength(1);
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200), { kind: 'Forest' }); hole(m, square(1400, 1400, 50), { role: 'door' }); }), 'look.door_no_mass')).toHaveLength(1);
  });
});

describe('look.door_wall', () => {
  const wall = (m, fields = {}) => mass(m, box(1000, 1380, 1400, 1420), { kind: 'Wall', ...fields }); // 400 long, 40 thick, along x
  const door = (m, x0, x1, y0 = 1370, y1 = 1430) => hole(m, box(x0, y0, x1, y1), { role: 'door', color: '#c9b98f' });

  it('is quiet on a door that cuts the whole thickness and keeps 100 units of wall on both sides', () => {
    expect(found(looked((m) => { wall(m); door(m, 1170, 1230); }), 'look.door_wall')).toEqual([]);
  });

  it('fires on a door narrower across than the wall is thick (a notch)', () => {
    const f = found(looked((m) => { wall(m); door(m, 1170, 1230, 1390, 1410); }), 'look.door_wall');
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain('across');
    expect(f[0].data).toMatchObject({ wallThickness: 40, doorAcross: 20 });
  });

  it('fires on a door that leaves under 40 units of wall on a side, and says which side', () => {
    const nearEnd = found(looked((m) => { wall(m); door(m, 1340, 1390); }), 'look.door_wall');
    expect(nearEnd).toHaveLength(1);
    expect(nearEnd[0].data.sideLessThanMin).toEqual(['end']);
    const nearStart = found(looked((m) => { wall(m); door(m, 1010, 1060); }), 'look.door_wall');
    expect(nearStart[0].data.sideLessThanMin).toEqual(['start']);
    expect(found(looked((m) => { wall(m); door(m, 1180, 1360); }), 'look.door_wall')).toEqual([]); // 40 left at the end is the last good place
    expect(found(looked((m) => { wall(m); door(m, 1180, 1375); }), 'look.door_wall')[0].data.sideLessThanMin).toEqual(['end']);
  });

  it('a door at the joint of two wall pieces sees the neighbouring piece as wall, a door in a roof or off every wall is not judged', () => {
    expect(found(looked((m) => { mass(m, box(1000, 1380, 1200, 1420), { kind: 'Wall' }); mass(m, box(1200, 1380, 1400, 1420), { kind: 'Wall' }); door(m, 1170, 1230); }), 'look.door_wall')).toEqual([]);
    expect(found(looked((m) => { mass(m, box(1000, 1000, 1400, 1400)); door(m, 1190, 1210, 1390, 1410); }), 'look.door_wall')).toEqual([]);
    expect(found(looked((m) => { wall(m); door(m, -1500, -1450, -1500, -1450); }), 'look.door_wall')).toEqual([]);
  });

  it('a wall that is not a Wall/Fence kind and a Hole that is not a door are not judged', () => {
    expect(found(looked((m) => { wall(m); hole(m, box(1340, 1370, 1390, 1430), { role: 'recess' }); }), 'look.door_wall')).toEqual([]);
  });
});

describe('look.mass_mismatch', () => {
  it('a drawn-only roof that nothing blocks is a warn (an error under --strict) with the area; a blocker nothing draws is an info', () => {
    const model = looked((m) => { mass(m, box(1300, 1300, 1500, 1500), FLAGS); Object.assign(m.addPolygon(box(-1500, -1500, -1300, -1300)), { kind: 'Wall', name: 'Hidden Wall', invisible: true }); });
    const f = found(model, 'look.mass_mismatch');
    expect(f.map((x) => [x.severity, x.data.side]).sort()).toEqual([['info', 'collision'], ['warn', 'drawn']]);
    const strict = found(model, 'look.mass_mismatch', { strict: true });
    expect(strict.map((x) => [x.severity, x.data.side]).sort()).toEqual([['error', 'drawn'], ['info', 'collision']]);
    expect(strict.find((x) => x.severity === 'error').strict).toBe(true);
  });

  it('is quiet when both sides agree: a plain building (drawn and blocks), a solid roof over a thin invisible collision ring, and a small difference under the tolerance', () => {
    expect(found(looked((m) => mass(m, box(1300, 1300, 1500, 1500))), 'look.mass_mismatch')).toEqual([]);
    const ring = (m) => {
      Object.assign(m.addPolygon(box(1300, 1300, 1500, 1330)), { kind: 'Wall', invisible: true });
      Object.assign(m.addPolygon(box(1300, 1470, 1500, 1500)), { kind: 'Wall', invisible: true });
      Object.assign(m.addPolygon(box(1300, 1330, 1330, 1470)), { kind: 'Wall', invisible: true });
      Object.assign(m.addPolygon(box(1470, 1330, 1500, 1470)), { kind: 'Wall', invisible: true });
    };
    expect(found(looked((m) => { ring(m); mass(m, box(1300, 1300, 1500, 1500), FLAGS); }), 'look.mass_mismatch')).toEqual([]);
    // a roof 20 units wider than the collision on one side is under the 24-unit tolerance, 40 is not
    expect(found(looked((m) => { mass(m, box(1300, 1300, 1500, 1500)); mass(m, box(1300, 1500, 1500, 1520), FLAGS); }), 'look.mass_mismatch')).toEqual([]);
    expect(found(looked((m) => { mass(m, box(1300, 1300, 1500, 1500)); mass(m, box(1300, 1500, 1500, 1560), FLAGS); }), 'look.mass_mismatch').filter((x) => x.data.side === 'drawn')).toHaveLength(1);
  });

  it('leaves out invisible Water/Barrier blockers, plants, rocks and cliffs, and a passable Bushes is no blocker', () => {
    const model = looked((m) => {
      Object.assign(m.addPolygon(box(-1500, -1500, -1300, -1300)), { kind: 'Water', invisible: true });
      Object.assign(m.addPolygon(box(-1500, 1300, -1300, 1500)), { kind: 'Barrier', invisible: true });
      Object.assign(m.addPolygon(box(1300, -1500, 1500, -1300)), { kind: 'Forest' });
      Object.assign(m.addPolygon(box(1300, 1300, 1500, 1500)), { kind: 'Rock' });
      Object.assign(m.addPolygon(box(-1500, -200, -1300, 0)), { kind: 'Cliff' });
      Object.assign(m.addPolygon(box(1300, 600, 1500, 800)), { kind: 'Bushes', ...FLAGS });
    });
    expect(found(model, 'look.mass_mismatch')).toEqual([]);
  });

  it('a Hole is no mass and is not subtracted: the footprint of a keep with a yard Hole is still the keep', () => {
    expect(found(looked((m) => { mass(m, box(1300, 1300, 1500, 1500)); hole(m, box(1350, 1350, 1450, 1450), { role: 'yard', color: '#c9b98f' }); }), 'look.mass_mismatch')).toEqual([]);
  });
});

describe('look.mass_mismatch: openings and floors of the picture', () => {
  const walls = [box(1300, 1300, 1500, 1330), box(1300, 1330, 1330, 1500), box(1470, 1330, 1500, 1500), box(1300, 1470, 1380, 1500), box(1420, 1470, 1500, 1500)]; // an invisible ring, a 40 wide gap in the south wall
  const ring = (m) => { for (const p of walls) Object.assign(m.addPolygon(p), { kind: 'Wall', invisible: true }); };

  it('a solid roof over a ring with a gap warns; the door opening cut over the gap makes it the same house (the opening plugs the ring)', () => {
    const roof = (m) => mass(m, box(1300, 1300, 1500, 1500), FLAGS);
    expect(found(looked((m) => { ring(m); roof(m); }), 'look.mass_mismatch').filter((x) => x.data.side === 'drawn')).toHaveLength(1);
    const door = (m) => hole(m, box(1380, 1460, 1420, 1520), { role: 'door' });
    expect(found(looked((m) => { ring(m); roof(m); door(m); }), 'look.mass_mismatch')).toEqual([]);
  });

  it('an opening cut over solid collision leaves a blocker nothing draws (info); a floor Hole (colour or level) is drawn ground and leaves none', () => {
    const base = (m) => { mass(m, box(1300, 1300, 1500, 1500)); };
    const opening = found(looked((m) => { base(m); hole(m, box(1350, 1350, 1450, 1450), { role: 'door' }); }), 'look.mass_mismatch');
    expect(opening.map((x) => [x.severity, x.data.side])).toEqual([['info', 'collision']]);
    expect(found(looked((m) => { base(m); hole(m, box(1350, 1350, 1450, 1450), { role: 'yard', depthCm: -40 }); }), 'look.mass_mismatch')).toEqual([]);
  });
});

describe('look.vertex_budget', () => {
  const ring = (n) => Array.from({ length: n }, (_, i) => ({ x: Math.round(1400 + 200 * Math.cos((i / n) * 2 * Math.PI)), y: Math.round(1400 + 200 * Math.sin((i / n) * 2 * Math.PI)) }));
  it('fires from 251 vertices on a mass or a Hole; quiet at 250 and on an invisible one', () => {
    expect(found(looked((m) => mass(m, ring(251), { heightCm: 500 })), 'look.vertex_budget')).toHaveLength(1);
    expect(found(looked((m) => hole(m, ring(300))), 'look.vertex_budget')[0].data).toMatchObject({ vertices: 300, limit: 250 });
    expect(found(looked((m) => mass(m, ring(250))), 'look.vertex_budget')).toEqual([]);
    expect(found(looked((m) => mass(m, ring(300), { invisible: true })), 'look.vertex_budget')).toEqual([]);
  });
});

describe('look.decor_on_mass', () => {
  it('fires on a prop under a drawn mass; quiet on open ground, beside the mass, and in a Hole cut', () => {
    const on = looked((m) => { mass(m, square(1400, 1400, 200), FLAGS); m.decor.push(decorObject('bush', 1400, 1400)); });
    const f = found(on, 'look.decor_on_mass', decorOptions);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('info');
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200), FLAGS); m.decor.push(decorObject('bush', -1000, -1000)); }), 'look.decor_on_mass', decorOptions)).toEqual([]);
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200), FLAGS); m.decor.push(decorObject('bush', 1400, 1600)); }), 'look.decor_on_mass', decorOptions)).toEqual([]);
    expect(found(looked((m) => { mass(m, square(1400, 1400, 200), FLAGS); hole(m, square(1400, 1400, 80), { role: 'yard', color: '#c9b98f' }); m.decor.push(decorObject('bush', 1400, 1400)); }), 'look.decor_on_mass', decorOptions)).toEqual([]);
  });
});

describe('a Hole or a drawn-only mass changes none of the blocker-based findings', () => {
  const sealed = (m) => { // a sealed room (reach.island), a narrow wall gap (obst.sealed_gap) and a road through a wall (road.crosses_obstacle)
    for (const [cx, cy, w, h] of [[1200, 1050, 320, 20], [1200, 1350, 320, 20], [1050, 1200, 20, 300], [1350, 1200, 20, 300]]) m.addRect(rect(cx, cy, w, h));
    m.addRect(rect(-1400, 1000, 400, 100));
    m.addRect(rect(-1400, 1115, 400, 100));
    m.addRoad([{ x: -1100, y: 600 }, { x: -500, y: 600 }], 40, '#b59b6a');
  };
  const blockerFindings = (res) => res.findings.filter((f) => /^(reach\.|obst\.sealed_gap|road\.|zone\.walkable|compile\.walkable)/.test(f.id)).map((f) => [f.id, f.severity, f.message, f.location?.x, f.location?.y]);

  it('reach.*, obst.sealed_gap, road.crosses_obstacle and the walkable and blocker areas are byte-equal with and without the drawing', () => {
    const base = looked(sealed);
    const drawn = looked((m) => {
      sealed(m);
      mass(m, box(1000, 1000, 1400, 1400), FLAGS); // a roof over the sealed room
      mass(m, box(-1600, 900, -1200, 1215), FLAGS); // a roof over the narrow gap
      hole(m, box(1150, 1030, 1250, 1070), { role: 'door' }); // a door cut into the collision wall of the room
      hole(m, box(-1300, 1100, -1250, 1130), { role: 'door', color: '#c9b98f' }); // a hole in the gap
      mass(m, box(-1100, 580, -500, 620), FLAGS); // a drawn-only strip over the road
    });
    const a = validate(base);
    const b = validate(drawn);
    expect(blockerFindings(a).length).toBeGreaterThan(2); // the fixture really has findings of those kinds
    expect(blockerFindings(b)).toEqual(blockerFindings(a));
    const ca = ctxOf(base);
    const cb = ctxOf(drawn);
    expect(totalArea(cb.walkable)).toBe(totalArea(ca.walkable));
    expect(totalArea(cb.movementUnion)).toBe(totalArea(ca.movementUnion));
    expect(cb.blockers.length).toBe(ca.blockers.length);
  });

  it('obst.flags_effective leaves a drawn-only mass and a Hole out, with a `look` and without one (every map is parchment)', () => {
    const fill = (m) => { mass(m, box(1300, 1300, 1500, 1500), FLAGS); hole(m, box(1350, 1350, 1450, 1450)); };
    expect(only(validate(cleanModel(fill)), 'obst.flags_effective')).toEqual([]);
    expect(only(validate(looked(fill)), 'obst.flags_effective')).toEqual([]);
    // a plain shoot-through fence is still noted under a look
    expect(only(validate(looked((m) => { fill(m); Object.assign(m.addPolygon(box(1000, 1000, 1100, 1040)), { kind: 'Fence', shootThrough: true }); })), 'obst.flags_effective')[0].data.obstacles).toBe(1);
  });

  it('lint.cover_ratio reads the movement union, so a drawn-only mass over the whole map does not make a cramped map', () => {
    const covered = looked((m) => mass(m, box(-1900, -1900, 1900, 1900), FLAGS));
    expect(only(validate(covered, { lint: true }), 'lint.cover_ratio')).toEqual(only(validate(looked(), { lint: true }), 'lint.cover_ratio'));
  });
});

describe('every look.* check runs in a full validation of a clean map', () => {
  it('and reports nothing on the clean baseline with a look set', () => {
    const res = validate(looked(), { strict: true });
    expect(res.findings).toEqual([]);
    for (const id of LOOK_IDS) expect(res.report.checksRun, id).toContain(id);
  });
});
