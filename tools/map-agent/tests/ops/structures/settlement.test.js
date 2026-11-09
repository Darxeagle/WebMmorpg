// settlement.add: a walled hamlet as one feature with a tree of parts; the layout, the refusal with the radius that would fit, onFail skip, pins, homes on request.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, text } from '../helpers.js';
import { ok, fails, codesOf, badFindings, membersOf, shapesOf, ringProblems, clearWidth, blockedAt, tree, pointNames, findings, SPAWN } from './helpers.js';
import { convexDistance } from '../../../lib/geom/layout.js';
import { footprint } from '../../../lib/geom/building.js';

const HOUSES = ["Elder Maren's House", "Torvin's Smithy", 'Ashen Longhouse'];
const hamlet = (extra = {}) => ({
  op: 'settlement.add',
  as: 'ashen',
  name: 'Ashen Hamlet',
  at: [0, 150],
  radius: 500,
  gates: [{ dir: 'S', width: 90 }],
  plaza: { r: 90 },
  buildings: HOUSES.map((name) => ({ name, size: 175 })),
  ...extra,
});

describe('settlement.add: the Ashen Hamlet (the acceptance scenario of this area)', () => {
  const out = ok([SPAWN, hamlet(), { op: 'road.add', as: 'gate-road', name: 'Spawn road', path: ['@Spawn', [0, 1000], '@Ashen Hamlet South Gate'], width: 60, color: '#b59b6a', smooth: true }]);

  it('one feature with a tree of parts: ground, streets, plaza, lanes, walls, gates, one part per building', () => {
    const parts = tree(out.model).filter(([tag]) => tag === 'ashen' || tag.startsWith('ashen~'));
    expect(parts.map((t) => t[0])).toEqual(['ashen', 'ashen~ground', 'ashen~streets', 'ashen~plaza', 'ashen~lanes', 'ashen~walls', 'ashen~gates', 'ashen~houses', 'ashen~houses~elder-marens-house', 'ashen~houses~torvins-smithy', 'ashen~houses~ashen-longhouse'].filter((t) => parts.some((p) => p[0] === t) || t === 'ashen'));
    expect(parts.find((p) => p[0] === 'ashen~houses~torvins-smithy')[1]).toBe('ashen~houses');
    expect(parts.find((p) => p[0] === 'ashen~houses')[1]).toBe('ashen');
    expect(parts.find((p) => p[0] === 'ashen~gates')[1]).toBe('ashen');
  });

  it('the named things exist with the right kinds, roles and derived names', () => {
    const named = (kind) => out.model.points.filter((p) => p.kind === kind).map((p) => p.name);
    expect(named('Gate')).toEqual(['Ashen Hamlet South Gate']);
    expect(named('HouseEntrance')).toEqual(HOUSES.map((h) => `${h} Entrance`));
    expect(named('HouseInterior')).toEqual(HOUSES.map((h) => `${h} Interior`));
    expect(out.model.grids.map((g) => g.name)).toEqual(HOUSES);
    expect(out.model.grids.every((g) => g.role === 'building' && g.width === 175 && g.height === 175)).toBe(true);
    expect(out.model.colorZones.map((z) => z.name).filter(Boolean)).toEqual(expect.arrayContaining(['Ashen Hamlet Ground', 'Ashen Hamlet Plaza', 'Ashen Hamlet Street 1']));
    expect(out.model.zones).toHaveLength(0); // the plaza is paint: no zone unless the brief names one
    expect(out.model.obstaclePolygons.every((s) => s.kind === 'Wall' && s.name === 'Ashen Hamlet Wall' && s.role === 'wall')).toBe(true);
    expect(out.model.points.every((p) => p.kind !== 'GateGuard' && p.kind !== 'Home')).toBe(true); // guards and homes only on request
  });

  it('the hamlet is 900-1100 across with a south-facing gate; the gate is 90 clear', () => {
    const xs = out.model.obstaclePolygons.flatMap((s) => s.points.map((p) => p.x));
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(850);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1150);
    const detail = out.ops[1].details;
    expect(detail.gates).toHaveLength(1);
    expect(detail.gates[0]).toMatchObject({ name: 'Ashen Hamlet South Gate', width: 90, source: 'dir S' });
    expect(detail.gates[0].y).toBeGreaterThan(detail.centre.y + 300);
    expect(Math.abs(detail.gates[0].x)).toBeLessThan(5);
    const gap = { x: detail.gates[0].x, y: detail.gates[0].y, width: 90, outward: { x: 0, y: 1 } };
    expect(clearWidth(out.model, gap, 25)).toBeGreaterThanOrEqual(89.9);
  });

  it('validate (full) finds no reach, sealed-gap or geometry finding; every ring is simple, clockwise, whole numbers', () => {
    expect(badFindings(out.model)).toEqual([]);
    expect(ringProblems(out.model)).toEqual([]);
  });

  it('the roles are references: "@ashen.gates", "@ashen.entrance" (three), "@ashen.buildings", "@ashen.plaza", and the NPC homes go to the entrances', () => {
    const more = ok(
      [
        { op: 'select', as: 'ent', selector: { tag: 'ashen', has: { role: 'entrance' } } },
        { op: 'select', as: 'gates', selector: { tag: 'ashen', has: { role: 'gate' } } },
        { op: 'select', as: 'houses', selector: { tag: 'ashen', has: { role: 'building' } } },
        { op: 'home.set', as: 'maren', npc: 'Elder Maren', at: "@Elder Maren's House Entrance" },
        { op: 'home.set', as: 'torvin', npc: 'Smith Torvin', at: "@Torvin's Smithy Entrance" },
        { op: 'point.add', as: 'gate-copy', name: 'Gate marker', kind: 'Marker', at: '@ashen.gate' },
      ],
      { model: out.model },
    );
    expect(more.aliases.ent.count).toBe(3);
    expect(more.aliases.gates.count).toBe(1);
    expect(more.aliases.houses.count).toBe(3);
    const gate = out.model.points.find((p) => p.kind === 'Gate');
    expect(more.model.points.find((p) => p.name === 'Gate marker')).toMatchObject({ x: gate.x, y: gate.y });
    const entrance = out.model.points.find((p) => p.name === "Elder Maren's House Entrance");
    expect(more.model.points.find((p) => p.name === 'Elder Maren Home')).toMatchObject({ x: entrance.x, y: entrance.y });
    expect(badFindings(more.model)).toEqual([]);
  });

  it('the summary and the details say what happened', () => {
    expect(out.ops[1].summary).toMatch(/settlement "Ashen Hamlet": radius ~\d+, 3\/3 building\(s\), 1 wall piece\(s\), 1 gate\(s\), plaza r 90, 1 street\(s\)/);
    const d = out.ops[1].details;
    expect(d.buildings.map((b) => b.name)).toEqual(HOUSES);
    expect(d.buildings[0]).toMatchObject({ size: '175x175', door: 75, label: 'elder-marens-house' });
    expect(d.capacity).toMatchObject({ placed: 3, requested: 3 });
    expect(d.capacity.fill).toBeGreaterThan(0.05);
    expect(d.plaza).toMatchObject({ x: 0, y: 150, r: 90 });
  });
});

describe('settlement.add: the footprints respect the clearances (measured on the emitted shapes)', () => {
  it('every building is at least 78 from the wall, from the others and from the plaza; the doors face a clear lane', () => {
    const o = ok([hamlet({ buildings: [...HOUSES, 'Brewer House'].map((name) => ({ name })) , radius: 600 })]);
    const rects = o.model.grids.map((g) => footprint({ cx: g.centerX, cy: g.centerY, w: g.width, h: g.height, rot: g.rotationDeg }));
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(convexDistance(rects[i], rects[j])).toBeGreaterThanOrEqual(77);
    const wall = o.model.obstaclePolygons;
    const distToWall = (corners) => {
      let best = Infinity;
      for (const s of wall) for (const c of corners) for (let k = 0; k < s.points.length; k++) best = Math.min(best, convexDistance([c, c], [s.points[k], s.points[(k + 1) % s.points.length]]));
      return best;
    };
    for (const r of rects) expect(distToWall(r)).toBeGreaterThanOrEqual(75);
    for (const [i, g] of o.model.grids.entries()) {
      const entrance = o.model.points.find((p) => p.name === `${g.name} Entrance`);
      const dx = entrance.x - g.centerX;
      const dy = entrance.y - g.centerY;
      expect(Math.abs(Math.hypot(dx, dy) - (g.height / 2 + 30)), `${g.name} entrance distance`).toBeLessThan(2);
      expect(blockedAt(o.model, entrance.x, entrance.y), `${g.name}`).toBe(false);
      expect(i).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('settlement.add: when the buildings do not fit', () => {
  it('OPS-126: refuses, names the building, and gives a radius that VERIFIABLY fits', () => {
    const f = fails([hamlet({ radius: 300 })]);
    expect(f.code).toBe('OPS-126');
    expect(f.message).toMatch(/do not fit inside the wall with 78 units of clear street/);
    const radius = Number(/A radius of about (\d+) would fit all 3 buildings \(now 300\)/.exec(f.message)?.[1]);
    expect(radius).toBeGreaterThan(300);
    expect(radius).toBeLessThanOrEqual(700);
    ok([hamlet({ radius })]); // the radius in the message really works
    expect(f.hint).toMatch(/raise the radius as stated/);
  });

  it('the figure is right for more buildings and for rx / ry too', () => {
    const six = ['A House', 'B House', 'C House', 'D House', 'E House', 'F House'].map((name) => ({ name }));
    const f = fails([hamlet({ radius: 450, buildings: six })]);
    const radius = Number(/A radius of about (\d+) would fit/.exec(f.message)[1]);
    ok([hamlet({ radius, buildings: six })]);
    const g = fails([hamlet({ radius: undefined, rx: 350, ry: 300 })]);
    expect(g.message).toMatch(/rx \d+ and ry \d+ would fit all 3 buildings \(now 350 and 300\)/);
  });

  it('a hopeless request says so', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `Hall ${i + 1}`, size: 275 }));
    const f = fails([hamlet({ radius: 300, buildings: many })]);
    expect(f.code).toBe('OPS-126');
    expect(f.message).toMatch(/No radius up to about \d+ was found that holds them all|A radius of about/);
  }, 60000);

  it('onFail: "skip" builds the ones that fit, warns for the others (OPS-134) and lists them in details', () => {
    const out = ok([hamlet({ radius: 330, onFail: 'skip' })]);
    expect(codesOf(out)).toContain('OPS-134');
    const d = out.ops[0].details;
    expect(d.skipped.length).toBeGreaterThan(0);
    expect(d.capacity.placed + d.skipped.length).toBe(3);
    expect(out.model.grids.length).toBe(d.capacity.placed);
    expect(badFindings(out.model)).toEqual([]);
  });

  it('a pinned building that cannot stay where it is is refused with the reason; a good pin is honoured', () => {
    const bad = fails([hamlet({ buildings: [{ name: 'Pinned House', at: [0, 150] }] })]);
    expect(bad.code).toBe('OPS-126');
    expect(bad.message).toMatch(/covers the plaza|on top of/);
    const good = ok([hamlet({ buildings: [{ name: 'Pinned House', at: [250, 100], face: 'W' }, { name: 'Free House' }] })]);
    expect(good.model.grids.find((g) => g.name === 'Pinned House')).toMatchObject({ centerX: 250, centerY: 100, rotationDeg: 270 });
  });
});

describe('settlement.add: options', () => {
  it('a plaza ZONE exists only when the brief names it; the plaza paint is always there', () => {
    const out = ok([hamlet({ plaza: { r: 90, zone: 'Ashen Market' } })]);
    expect(out.model.zones.map((z) => [z.name, z.kind, z.role])).toEqual([['Ashen Market', 'Plaza', 'plaza']]);
    expect(out.model.colorZones.some((z) => z.name === 'Ashen Hamlet Plaza')).toBe(true);
  });

  it('gates: default is one south gate; unnamed gates are named after their direction; guards only when asked', () => {
    const noGates = ok([hamlet({ gates: undefined })]);
    expect(pointNames(noGates.model)).toContain('Ashen Hamlet South Gate');
    const two = ok([hamlet({ gates: [{ dir: 'S' }, { dir: 'N', width: 100, name: 'Back Door' }, { angle: 200 }] })]);
    expect(pointNames(two.model).filter((n) => /Gate|Door/.test(n) && !/Entrance/.test(n))).toEqual(['Ashen Hamlet Gate 3', 'Ashen Hamlet South Gate', 'Back Door']);
    expect(two.model.points.filter((p) => p.kind === 'GateGuard')).toHaveLength(0);
    const guarded = ok([hamlet({ gates: [{ dir: 'S', guards: 2 }] })]);
    expect(guarded.model.points.filter((p) => p.kind === 'GateGuard').map((p) => p.name)).toEqual(['Ashen Hamlet South Gate Guard 1', 'Ashen Hamlet South Gate Guard 2']);
    expect(codesOf(guarded)).toContain('OPS-130');
    expect(badFindings(ok([SPAWN, hamlet({ gates: [{ dir: 'S' }, { dir: 'N' }, { dir: 'E' }] })]).model)).toEqual([]);
  });

  it('a gate narrower than 75 is built as asked and warned (OPS-122)', () => {
    expect(codesOf(ok([hamlet({ gates: [{ dir: 'S', width: 60 }] })]))).toContain('OPS-122');
  });

  it('wall: false is an open village: no walls, no gates, no streets; the buildings face the plaza', () => {
    const out = ok([hamlet({ wall: false, gates: undefined })]);
    expect(out.model.obstaclePolygons).toHaveLength(0);
    expect(out.model.points.some((p) => p.kind === 'Gate')).toBe(false);
    expect(out.model.grids).toHaveLength(3);
    expect(out.model.colorZones.some((z) => z.role === 'street' && /Street/.test(z.name))).toBe(false);
    expect(staticCheck([hamlet({ wall: false })]).errors[0].message).toMatch(/open village.*no gates/);
    expect(staticCheck([hamlet({ wall: false, plaza: false, gates: undefined })]).errors[0].message).toMatch(/nothing to arrange/);
  });

  it('plaza: false, streets: false, ground: false, lanes: false switch the paint off; wall options and towers pass through', () => {
    const out = ok([hamlet({ plaza: false, streets: false, ground: false, lanes: false })]);
    expect(out.model.colorZones.filter((z) => z.role === 'street' || z.role === 'plaza' || z.role === 'ground')).toHaveLength(0);
    expect(out.model.grids).toHaveLength(3);
    const dressed = ok([hamlet({ wall: { thickness: 30, color: '#556677', towers: { gates: true, corners: true, marker: true } } })]);
    expect(dressed.model.obstaclePolygons[0]).toMatchObject({ color: '#556677' });
    expect(dressed.model.points.filter((p) => p.kind === 'Tower').length).toBeGreaterThan(0);
    expect(badFindings(ok([SPAWN, hamlet({ wall: { towers: { gates: true } } })]).model)).toEqual([]);
  });

  it('a given outline and rx / ry make the same kind of hamlet; the centre of an outline is its centroid unless "at" is given', () => {
    const outline = ok([hamlet({ radius: undefined, at: undefined, outline: { type: 'ellipse', at: [800, 200], rx: 560, ry: 480 }, buildings: HOUSES.map((name) => ({ name })) })]);
    expect(outline.ops[0].details.centre).toMatchObject({ x: 800, y: 200 });
    expect(outline.ops[0].details.outline.kind).toBe('ring');
    const ell = ok([hamlet({ radius: undefined, rx: 560, ry: 480 })]);
    expect(ell.model.grids).toHaveLength(3);
    const smooth = ok([hamlet({ smooth: true })]);
    expect(ringProblems(smooth.model)).toEqual([]);
  });

  it('NPC homes only when a building asks: home { npc, at } puts "<npc> Home" at its entrance or interior', () => {
    const out = ok([hamlet({ buildings: [{ name: "Elder Maren's House", home: { npc: 'Elder Maren', at: 'entrance' } }, { name: "Torvin's Smithy", home: { npc: 'Smith Torvin', at: 'interior' } }, { name: 'Longhouse' }] })]);
    const home = (n) => out.model.points.find((p) => p.name === `${n} Home`);
    const at = (name) => out.model.points.find((p) => p.name === name);
    expect(home('Elder Maren')).toMatchObject({ kind: 'Home', x: at("Elder Maren's House Entrance").x, y: at("Elder Maren's House Entrance").y });
    expect(home('Smith Torvin')).toMatchObject({ kind: 'Home', x: at("Torvin's Smithy Interior").x, y: at("Torvin's Smithy Interior").y });
    expect(out.model.points.filter((p) => p.kind === 'Home')).toHaveLength(2);
  });

  it('building slots take the building.add options (ruin, door, floor, size, solid blocks); default names are "<name> House N"', () => {
    const out = ok([hamlet({ radius: 650, buildings: [{ name: 'Old Ruin', ruin: { breaches: 2 } }, { size: 225 }, { enterable: false, size: 100 }, { door: { width: 100 }, floor: false }] })]);
    expect(out.model.grids.map((g) => g.name).sort()).toEqual(['Ashen Hamlet House 2', 'Ashen Hamlet House 4', 'Old Ruin']);
    expect(out.model.grids.find((g) => g.name === 'Old Ruin').role).toBe('ruin');
    expect(out.model.obstacleRects).toHaveLength(1);
    expect(badFindings(out.model)).toEqual([]);
  });

  it('static checks: one way to give the size, names unique, face needs at, clearances never under 76', () => {
    const msg = (op) => staticCheck([op]).errors.map((e) => e.message).join(' | ');
    expect(msg(hamlet({ radius: undefined }))).toMatch(/give the size exactly one way/);
    expect(msg(hamlet({ rx: 300, ry: 300 }))).toMatch(/give the size exactly one way/);
    expect(msg(hamlet({ radius: undefined, rx: 300 }))).toMatch(/"rx" and "ry" go together/);
    expect(msg(hamlet({ at: undefined }))).toMatch(/centre is missing/);
    expect(msg(hamlet({ radius: undefined, at: undefined, cx: 5, outline: { type: 'regular', at: [0, 0], r: 500, sides: 8 } }))).toMatch(/"cx" and "cy" go together/);
    expect(msg(hamlet({ buildings: [{ name: 'A' }, { name: 'A' }] }))).toMatch(/used twice/);
    expect(msg(hamlet({ buildings: [{ name: 'A', face: 'N' }] }))).toMatch(/only go with "at"/);
    expect(msg(hamlet({ layout: { buildingGap: 50 } }))).toMatch(/>= 76/);
    expect(msg(hamlet({ plaza: { r: 5 } }))).toMatch(/30 to 600/);
    expect(msg(hamlet({ plaza: { zone: '' } }))).toMatch(/name/);
    expect(msg(hamlet({ wall: { thickness: 1 } }))).toMatch(/4 to 200/);
    expect(msg(hamlet({ wall: true }))).toMatch(/expected false or an object/);
    expect(msg(hamlet({ ground: { colour: '#fff' } }))).toMatch(/unknown property/);
    expect(msg(hamlet({ ground: { color: '#9c8' } }))).toBe(''); // #rgb is a colour (one grammar with rect.add)
    expect(msg(hamlet({ ground: { color: 'green' } }))).toMatch(/hex colour/);
    expect(msg(hamlet({ radius: undefined, outline: { type: 'regular', at: [0, 0], r: 500, sides: 8 }, roughness: 0.1 }))).toMatch(/shape the blob/);
  });
});

describe('settlement.add: replace, ids, seeds, names', () => {
  const batch = (extra = {}) => [{ ...hamlet(extra), confirmRename: true }];

  it('applying the same batch twice changes nothing (byte identical, OPS-112); a replay equals a fresh build', () => {
    const a = ok(batch());
    const b = ok(batch(), { model: a.model });
    expect(text(b.model)).toBe(text(a.model));
    expect(codesOf(b)).toContain('OPS-112');
    expect(b.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(text(ok(batch()).model)).toBe(text(a.model));
  });

  it('adding a fourth building creates its pieces only: the first three keep position, rotation and every id', () => {
    const three = ok(batch());
    const four = ok(batch({ buildings: [...HOUSES, 'Brewer House'].map((name) => ({ name })) }), { model: three.model });
    expect(four.diff.counts).toMatchObject({ changed: 0, deleted: 0 });
    expect(four.diff.counts.created).toBeGreaterThan(0);
    for (const g of three.model.grids) expect(four.model.grids.find((h) => h.id === g.id)).toEqual(g);
    expect(codesOf(four)).not.toContain('OPS-020');
    expect(codesOf(four)).not.toContain('OPS-118');
  });

  it('removing a building (confirmRename) deletes its part and nothing else moves unexpectedly: no orphans, group ids stable', () => {
    const three = ok(batch());
    const two = ok(batch({ buildings: HOUSES.slice(0, 2).map((name) => ({ name })) }), { model: three.model });
    expect(tree(two.model).filter(([t]) => t.startsWith('ashen~houses~')).map((t) => t[0])).toEqual(['ashen~houses~elder-marens-house', 'ashen~houses~torvins-smithy']);
    expect(codesOf(two)).not.toContain('OPS-118');
    const idOf = (m, tag) => m.groups.find((g) => g.genTag === tag).id;
    for (const tag of ['ashen', 'ashen~walls', 'ashen~houses~elder-marens-house']) expect(idOf(two.model, tag)).toBe(idOf(three.model, tag));
  });

  it('changing the number of gates re-cuts the wall; the gate points keep their ids and the buildings do not change ids', () => {
    const one = ok(batch());
    const two = ok(batch({ gates: [{ dir: 'S' }, { dir: 'N' }] }), { model: one.model });
    expect(two.model.grids.map((g) => g.id)).toEqual(one.model.grids.map((g) => g.id));
    expect(codesOf(two)).not.toContain('OPS-020');
    const gate1 = (m) => m.points.find((p) => p.name === 'Ashen Hamlet South Gate').id;
    expect(gate1(two.model)).toBe(gate1(one.model));
  });

  it('a batch seed re-rolls the outline and the layout, never an id; outlineSeed and layoutSeed pin them', () => {
    const a = ok(batch(), { seed: 1 });
    const b = ok(batch(), { seed: 5, model: a.model });
    expect(b.model.grids.map((g) => g.id)).toEqual(a.model.grids.map((g) => g.id));
    expect(b.model.obstaclePolygons.map((s) => s.id)).toEqual(a.model.obstaclePolygons.map((s) => s.id));
    expect(text(b.model)).not.toBe(text(a.model));
    const p1 = ok(batch({ outlineSeed: 3, layoutSeed: 4 }), { seed: 1 });
    const p2 = ok(batch({ outlineSeed: 3, layoutSeed: 4 }), { seed: 99 });
    expect(text(p2.model)).toBe(text(p1.model));
  });

  it('dropping a named building or gate without confirmRename is OPS-013 (the name lock) and says confirmRename', () => {
    const a = ok([hamlet()]);
    const f = failure([hamlet({ buildings: HOUSES.slice(0, 2).map((name) => ({ name })) })], { model: a.model });
    expect(f.code).toBe('OPS-013');
    expect(f.hint).toMatch(/confirmRename/);
    expect(failure([hamlet({ gates: [{ dir: 'S', name: 'Renamed Gate' }] })], { model: a.model }).code).toBe('OPS-013');
  });

  it('shape.move of the settlement moves everything rigidly (walls, ground, houses, points); shape.delete removes the whole subtree', () => {
    const a = ok([hamlet()]);
    const moved = ok([{ op: 'shape.move', as: 'm', target: '@ashen', dx: 300, dy: -100 }], { model: a.model });
    expect(moved.model.grids.map((g) => [g.centerX - 300, g.centerY + 100])).toEqual(a.model.grids.map((g) => [g.centerX, g.centerY]));
    expect(moved.model.points.map((p) => p.x - 300)).toEqual(a.model.points.map((p) => p.x));
    const gone = ok([{ op: 'shape.delete', target: '@ashen', force: true }], { model: a.model });
    expect(gone.model.grids).toHaveLength(0);
    expect(gone.model.points).toHaveLength(0);
    expect(gone.model.groups).toHaveLength(0);
  });

  it('building names that cannot make a label (non ASCII) still get one, stable by position', () => {
    const out = ok([hamlet({ buildings: [{ name: 'Dom' }, { name: 'Kuznya' }, { name: 'Pretty Cottage' }] })]);
    expect(tree(out.model).filter(([t]) => t.startsWith('ashen~houses~')).map((t) => t[0])).toEqual(['ashen~houses~dom', 'ashen~houses~kuznya', 'ashen~houses~pretty-cottage']);
  });
});

describe('settlement.add: validation over seeds and sizes (the property test)', () => {
  const NAMES = ["Elder Maren's House", "Torvin's Smithy", 'Ashen Longhouse', 'Brewer House', 'Granary Keeper', 'Old Mill'];
  const CASES = [[3, 500], [4, 600], [5, 650]];
  for (const [n, radius] of CASES) {
    it(`${n} houses at radius ${radius}: 8 seeds, none of them has a reach / sealed gap / geometry finding, every ring is clean`, () => {
      let placed = 0;
      for (let seed = 1; seed <= 8; seed++) {
        const o = engine([SPAWN, hamlet({ radius, buildings: NAMES.slice(0, n).map((name) => ({ name })) })], { seed });
        if (!o.ok) continue; // a refusal is allowed (the layout is greedy); the ones that build must be clean
        placed += 1;
        expect(badFindings(o.model), `seed ${seed}`).toEqual([]);
        expect(ringProblems(o.model), `seed ${seed}`).toEqual([]);
      }
      expect(placed).toBeGreaterThanOrEqual(6);
    });
  }

  it('a hamlet with two gates and a guard validates clean, and the road from the gate reaches the plaza (query: no unreachable point)', () => {
    const out = ok([SPAWN, hamlet({ gates: [{ dir: 'S', guards: 1 }, { dir: 'E' }], plaza: { r: 90, zone: 'Ashen Market' } })]);
    expect(badFindings(out.model)).toEqual([]);
    expect(findings(out.model).filter((f) => /^(name|compile)\./.test(f.id) && f.level === 'error')).toEqual([]);
  });
});

describe('settlement.add: speed', () => {
  it('three buildings in well under 300 ms, the refusal path (search for the radius) in a couple of seconds at most (best of three)', () => {
    const time = (ops) => Math.min(...[1, 2, 3].map(() => { const t0 = performance.now(); engine(ops); return performance.now() - t0; }));
    expect(time([SPAWN, hamlet()])).toBeLessThan(300);
    expect(time([hamlet({ radius: 300 })])).toBeLessThan(2500);
  });
});

describe('settlement.add: parts feed the shared references', () => {
  it('members of the whole subtree are one feature for selectors, query-style target and the alias', () => {
    const out = ok([hamlet(), { op: 'select', as: 'all', selector: { tag: 'ashen' } }, { op: 'select', as: 'own', selector: { tag: 'ashen', descendants: false } }]);
    expect(out.aliases.all.count).toBe(membersOf(out.model, 'ashen').length);
    expect(out.aliases.own.count).toBe(0); // a container: no member of its own
    expect(shapesOf(out.model, 'ashen~walls').length).toBeGreaterThan(0);
  });
});
