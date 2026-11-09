// building.add: a grid house with a doorway of whole cells, facing, floor, Interior / Entrance points, huts, ruins, solid blocks, NPC homes on request.

import { describe, it, expect } from 'vitest';
import { failure, staticCheck, text } from '../helpers.js';
import { ok, fails, codesOf, badFindings, membersOf, shapesOf, ringProblems, blockedAt, tree, findings, SPAWN } from './helpers.js';

const house = (extra = {}) => ({ op: 'building.add', as: 'maren', name: "Elder Maren's House", at: [-138, 333], ...extra });

describe('building.add: a house', () => {
  it('175 x 175 with a 75 door: the grid has the perimeter minus the door (21 walls), floor and points carry roles, nothing is snapped or warned', () => {
    const out = ok([house()]);
    const grid = out.model.grids[0];
    expect(grid).toMatchObject({ name: "Elder Maren's House", width: 175, height: 175, cellSize: 25, rotationDeg: 180, centerX: -138, centerY: 333, color: '#8b7d6b', role: 'building' });
    expect(grid.walls.filter(Boolean)).toHaveLength(21);
    expect(out.model.colorZones.map((z) => [z.name, z.color, z.role])).toEqual([["Elder Maren's House Floor", '#7a5230', 'floor']]);
    expect(out.model.points.map((p) => [p.name, p.kind, p.role, p.x, p.y])).toEqual([
      ["Elder Maren's House Interior", 'HouseInterior', 'interior', -138, 333],
      ["Elder Maren's House Entrance", 'HouseEntrance', 'entrance', -138, 451], // facing south: 30 outside the south wall (87.5 + 30)
    ]);
    expect(out.diagnostics.filter((d) => d.level !== 'info' || d.code !== 'OPS-112')).toEqual([]);
    expect(out.ops[0].summary).toBe("created 1 colorZone, 1 grid, 2 point; building \"Elder Maren's House\": 175 x 175, door 75, rotation 180, 2 point(s)");
    expect(out.ops[0].details).toMatchObject({ name: "Elder Maren's House", size: '175x175', rotation: 180, entrance: { x: -138, y: 451 }, interior: { x: -138, y: 333 } });
  });

  it('a house validates clean next to a Spawn: the interior and the entrance are reachable through the door, whichever way it faces', () => {
    for (const face of [0, 30, 90, 137, 180, 225, 271, 315]) {
      const out = ok([SPAWN, house({ at: [0, 0], face })]);
      expect(badFindings(out.model), `face ${face}`).toEqual([]);
    }
  });

  it('the straight way from the entrance to the interior is open: the doorway really is in the front', () => {
    for (const face of ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 17, 203]) {
      const out = ok([house({ at: [300, -200], face })]);
      const [interior, entrance] = out.model.points;
      for (let k = 0; k <= 24; k++) {
        const t = k / 24;
        expect(blockedAt(out.model, entrance.x + (interior.x - entrance.x) * t, entrance.y + (interior.y - entrance.y) * t), `face ${face} t ${t}`).toBe(false);
      }
    }
  });

  it('face: a compass word, degrees, a point, an @ref; rot is the raw rotation and wins nothing (it excludes face)', () => {
    const rot = (extra) => ok([SPAWN, house({ at: [0, 0], ...extra })]).model.grids[0].rotationDeg;
    expect(rot({})).toBe(180); // default S
    expect(rot({ face: 'N' })).toBe(0);
    expect(rot({ face: 'E' })).toBe(90);
    expect(rot({ face: 'W' })).toBe(270);
    expect(rot({ face: 20 })).toBe(110);
    expect(rot({ face: [1000, 0] })).toBe(90); // a point to the east
    expect(rot({ face: '@Spawn' })).toBe(180); // the Spawn is south of the building
    expect(rot({ rot: 33 })).toBe(33);
    expect(staticCheck([house({ face: 'N', rot: 10 })]).errors[0].message).toMatch(/either "face" or "rot"/);
    expect(staticCheck([house({ face: 'north' })]).errors[0].message).toMatch(/compass word/);
    expect(staticCheck([house({ face: '@Spawn' })]).errors).toEqual([]);
  });

  it('the Interior and Entrance can be switched off and the entrance moved out; the roles resolve as references', () => {
    const out = ok([house({ points: { interior: false, margin: 60 } })]);
    expect(out.model.points.map((p) => p.name)).toEqual(["Elder Maren's House Entrance"]);
    expect(out.model.points[0].y).toBe(481); // 333 + 87.5 + 60 = 480.5 rounds to 481
    const refs = ok([house(), { op: 'spawn.set', at: '@maren.entrance' }, { op: 'point.add', as: 'inside', name: 'Marker', kind: 'Marker', at: '@maren.interior' }]);
    expect(refs.model.points.find((p) => p.name === 'Spawn')).toMatchObject({ x: -138, y: 451 });
    expect(refs.model.points.find((p) => p.name === 'Marker')).toMatchObject({ x: -138, y: 333 });
  });

  it('wallColor, floor colour and floor: false', () => {
    const out = ok([house({ wallColor: '#334455', floor: { color: '#665544' } })]);
    expect(out.model.grids[0].color).toBe('#334455');
    expect(out.model.colorZones[0].color).toBe('#665544');
    expect(ok([house({ floor: false })]).model.colorZones).toHaveLength(0);
    expect(staticCheck([house({ floor: { color: 'red' } })]).errors[0].message).toMatch(/hex colour/);
    // the one colour grammar of the toolkit (kernel/color.js): #rgb and #rrggbbaa are colours here exactly as in rect.add
    expect(staticCheck([house({ floor: { color: '#abc' } })]).errors).toEqual([]);
    expect(staticCheck([house({ floor: { color: '#665544cc' } })]).errors).toEqual([]);
    expect(staticCheck([house({ floor: { color: '#66554' } })]).errors[0].message).toMatch(/hex colour/);
    expect(staticCheck([house({ floor: true })]).errors[0].message).toMatch(/expected false or/);
  });
});

describe('building.add: sizes, doors, huts', () => {
  it('sizes snap to whole cells with the parity that centres the door, and say so (OPS-125, info)', () => {
    const out = ok([house({ size: 200 })]);
    expect(out.model.grids[0]).toMatchObject({ width: 225, height: 200 });
    expect(out.diagnostics.find((d) => d.code === 'OPS-125')).toMatchObject({ level: 'info' });
    expect(out.diagnostics.find((d) => d.code === 'OPS-125').message).toMatch(/width 200 -> 225 \(9 cells/);
    const rect = ok([house({ w: 250, h: 175 })]);
    expect(rect.model.grids[0]).toMatchObject({ width: 275, height: 175 });
    expect(codesOf(ok([house({ size: 175 })]))).not.toContain('OPS-125');
  });

  it('anything under 175 is an open hut and is warned (OPS-127); it still validates', () => {
    const out = ok([SPAWN, house({ at: [0, 0], size: 125 })]);
    expect(codesOf(out)).toContain('OPS-127');
    expect(out.diagnostics.find((d) => d.code === 'OPS-127').message).toMatch(/open hut/);
    expect(badFindings(out.model)).toEqual([]);
  });

  it('OPS-124: a size that cannot hold the door says the smallest that does', () => {
    const f = fails([house({ size: 100 })]);
    expect(f.code).toBe('OPS-124');
    expect(f.message).toMatch(/at least 5 columns \(125 units\)/);
    expect(f.hint).toMatch(/125 x 75/);
    expect(fails([house({ w: 175, h: 50 })]).code).toBe('OPS-124');
    expect(fails([house({ door: { width: 150 }, size: 125 })]).code).toBe('OPS-124');
  });

  it('a door is whole cells, rounded up; under 75 is built as asked and warned (OPS-122); 60 becomes 75 and is quiet', () => {
    const wide = ok([house({ door: { width: 100 }, size: 200 })]);
    expect(wide.model.grids[0].walls.filter(Boolean)).toHaveLength(4 * 8 - 4 /* ring of 8 x 8 */ - 4 + (0)); // 8 cols, 8 rows: ring 28, minus a 4-cell door
    const narrow = ok([house({ door: { width: 50 }, size: 150 })]);
    expect(codesOf(narrow)).toContain('OPS-122');
    expect(narrow.model.grids[0]).toMatchObject({ width: 150, height: 150 });
    const rounded = ok([house({ door: { width: 60 } })]);
    expect(codesOf(rounded)).not.toContain('OPS-122');
    expect(rounded.diagnostics.find((d) => d.code === 'OPS-125').message).toMatch(/door 60 -> 75/);
  });

  it('a different cell size keeps the 75 door by using more cells', () => {
    const out = ok([house({ cellSize: 20, size: 180 })]);
    expect(out.model.grids[0]).toMatchObject({ cellSize: 20 });
    expect(out.diagnostics.find((d) => d.code === 'OPS-125').message).toMatch(/door 75 -> 80/);
  });
});

describe('building.add: ruins and blocks', () => {
  const RUIN = { name: "Burners' Hut Ruin", at: [190, -215], w: 250, h: 175, face: 20, ruin: { breaches: 2 }, floor: false };

  it('the pilot ruin in one op: role ruin, no floor, two breaches of 75, door still there, validates clean', () => {
    const out = ok([SPAWN, house(RUIN)]);
    const grid = out.model.grids[0];
    expect(grid.role).toBe('ruin');
    expect(out.model.colorZones).toHaveLength(0);
    const full = ok([house({ ...RUIN, ruin: undefined })]).model.grids[0].walls.filter(Boolean).length;
    expect(full - grid.walls.filter(Boolean).length).toBe(6);
    expect(out.ops[1].details.breaches).toBe(2);
    expect(badFindings(out.model)).toEqual([]);
    expect(out.model.points.map((p) => p.name).filter((n) => n !== 'Spawn')).toEqual(["Burners' Hut Ruin Interior", "Burners' Hut Ruin Entrance"]);
  });

  it('a ruin gets a floor only when asked; ruinSeed pins the pattern, the batch seed re-rolls it, the ids never change', () => {
    expect(ok([house({ ...RUIN, floor: { color: '#556677' } })]).model.colorZones).toHaveLength(1);
    const pinned = (seed, ruinSeed) => ok([house({ ...RUIN, ruinSeed })], { seed });
    expect(pinned(1, 5).model.grids[0].walls).toEqual(pinned(77, 5).model.grids[0].walls);
    const walls = new Set([1, 2, 3, 4, 5, 6].map((seed) => JSON.stringify(ok([house(RUIN)], { seed }).model.grids[0].walls)));
    expect(walls.size).toBeGreaterThan(1);
    const a = ok([house(RUIN)], { seed: 1 });
    const b = ok([house(RUIN)], { seed: 2, model: a.model });
    expect(b.model.grids[0].id).toBe(a.model.grids[0].id);
  });

  it('breaches that do not fit the sides: as many as fit, said in an info (OPS-129)', () => {
    const out = ok([house({ ...RUIN, w: 125, h: 125, ruin: { breaches: 2, runCells: 4 } })]);
    expect(codesOf(out)).toContain('OPS-129');
  });

  it('enterable: false is one rotated rect, no door, no points, no floor; ruin and home need a door', () => {
    const out = ok([house({ enterable: false, size: 150, rot: 30 })]);
    expect(out.model.grids).toHaveLength(0);
    expect(out.model.obstacleRects[0]).toMatchObject({ width: 150, height: 150, rotationDeg: 30, name: "Elder Maren's House", role: 'building' });
    expect(out.model.points).toHaveLength(0);
    expect(staticCheck([house({ enterable: false, ruin: {} })]).errors[0].message).toMatch(/needs walls with a door/);
    expect(staticCheck([house({ enterable: false, home: { npc: 'X', at: 'entrance' } })]).errors[0].message).toMatch(/no entrance or interior/);
  });
});

describe('building.add: NPC homes are asked for, never a default', () => {
  it('without home there is no Home point; home { npc, at } makes "<npc> Home" at the entrance or the interior', () => {
    expect(ok([house()]).model.points.some((p) => p.kind === 'Home')).toBe(false);
    const entrance = ok([house({ home: { npc: 'Elder Maren', at: 'entrance' } })]);
    expect(entrance.model.points.find((p) => p.kind === 'Home')).toMatchObject({ name: 'Elder Maren Home', x: -138, y: 451 });
    const interior = ok([house({ home: { npc: 'Elder Maren', at: 'interior' } })]);
    expect(interior.model.points.find((p) => p.kind === 'Home')).toMatchObject({ name: 'Elder Maren Home', x: -138, y: 333 });
    expect(staticCheck([house({ home: { npc: 'Elder Maren' } })]).errors[0]).toMatchObject({ message: 'required' });
    expect(staticCheck([house({ home: { at: 'entrance' } })]).errors[0]).toMatchObject({ message: 'required' });
    expect(staticCheck([house({ home: { npc: ' Elder Maren', at: 'entrance' } })]).errors[0].message).toMatch(/used verbatim/);
  });

  it('the home point passes the naming contract (no OPS-012) and a validated map reaches it', () => {
    const out = ok([SPAWN, house({ at: [0, 0], home: { npc: 'Elder Maren', at: 'interior' } })]);
    expect(codesOf(out)).not.toContain('OPS-012');
    expect(badFindings(out.model)).toEqual([]);
  });
});

describe('building.add: replace, names, ids', () => {
  it('re-running replaces in place; toggling the floor or a point never re-labels the other ids; applying twice is a byte-identical no-op', () => {
    const a = ok([house()]);
    const again = ok([house()], { model: a.model });
    expect(text(again.model)).toBe(text(a.model));
    expect(codesOf(again)).toContain('OPS-112');
    const noFloor = ok([house({ floor: false })], { model: a.model });
    expect(noFloor.model.grids[0].id).toBe(a.model.grids[0].id);
    expect(noFloor.model.points.map((p) => p.id)).toEqual(a.model.points.map((p) => p.id));
    expect(noFloor.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 1 });
    const noEntrance = ok([{ ...house({ points: { entrance: false } }), confirmRename: true }], { model: a.model });
    expect(noEntrance.model.points.map((p) => p.id)).toEqual([a.model.points[0].id]);
    expect(codesOf(noEntrance)).not.toContain('OPS-020');
  });

  it('dropping a named point without confirmRename is OPS-013; two buildings with one name are OPS-010', () => {
    const a = ok([house()]);
    expect(failure([house({ points: { entrance: false } })], { model: a.model }).code).toBe('OPS-013');
    expect(failure([house(), house({ as: 'other', at: [600, 600] })]).code).toBe('OPS-010');
  });

  it('every ring the building paints is simple, clockwise, whole numbers (the floor of a rotated house too)', () => {
    for (const face of [0, 33, 90, 215]) expect(ringProblems(ok([house({ face })]).model)).toEqual([]);
  });

  it('shape.move acts on the whole house: grid, floor and points move together; the roles survive', () => {
    const a = ok([house()]);
    const moved = ok([{ op: 'shape.move', as: 'm', target: '@maren', dx: 200, dy: 0 }], { model: a.model });
    expect(moved.model.grids[0].centerX).toBe(62);
    expect(moved.model.points.map((p) => p.x)).toEqual([62, 62]);
    expect(moved.model.grids[0].role).toBe('building');
    expect(membersOf(moved.model, 'maren')).toHaveLength(4);
    expect(tree(moved.model)).toEqual([['maren', null]]);
    expect(shapesOf(moved.model, 'maren').map((s) => s.kind).sort()).toEqual(['colorZone', 'grid', 'point', 'point']);
  });

  it('validation of a 10-house street finds nothing wrong', () => {
    const ops = [SPAWN];
    for (let i = 0; i < 10; i++) ops.push(house({ as: `h${i}`, name: `House ${i + 1}`, at: [-1350 + i * 300, 0], face: i % 2 === 0 ? 'S' : 'N' }));
    const out = ok(ops);
    expect(badFindings(out.model)).toEqual([]);
    expect(findings(out.model).filter((f) => /^obst\./.test(f.id))).toEqual([]);
  });
});
