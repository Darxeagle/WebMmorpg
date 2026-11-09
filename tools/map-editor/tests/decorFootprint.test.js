import { describe, it, expect } from 'vitest';
import { decorFootprintPolygon, effectiveDecorFlags, decorTypeOf, decorScale, assertDecorUsable, decorFootprintsWhere, SMALL_FOOTPRINT } from '../src/navmesh/decorFootprint.js';
import { DecorRegistryError, DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../src/model/decorRegistry.js';
import { collectMovementPolygons, collectSightPolygons } from '../src/navmesh/obstacleUnion.js';
import { compileMap } from '../src/navmesh/compileMap.js';
import { bakeNavMesh } from '../src/navmesh/bakeNavMesh.js';
import { polygonBounds, signedArea } from '../src/navmesh/geometry.js';
import { testRegistry, decorAt, plainMap, territorySquare } from './decorFixtures.js';

const types = testRegistry().decorTypes;
const ellipse = (rx, ry) => ({ shape: 'ellipse', rx, ry });

describe('decorFootprintPolygon', () => {
  it('turns an ellipse into the regular polygon circumscribed around it: 8 sides when small, 12 when big', () => {
    expect(decorFootprintPolygon({ x: 0, y: 0 }, ellipse(10, 5))).toHaveLength(8);
    expect(decorFootprintPolygon({ x: 0, y: 0 }, ellipse(19, 3))).toHaveLength(8);
    expect(decorFootprintPolygon({ x: 0, y: 0 }, ellipse(SMALL_FOOTPRINT, 3))).toHaveLength(12);
    expect(decorFootprintPolygon({ x: 0, y: 0 }, ellipse(30, 15))).toHaveLength(12);
  });

  it('touches the ellipse axes exactly (the polygon is never smaller than the ellipse) and is centred on the foot point', () => {
    for (const [rx, ry] of [[10, 5], [32, 16], [16, 8]]) {
      const b = polygonBounds(decorFootprintPolygon({ x: 100, y: -40 }, ellipse(rx, ry)));
      expect(b.minX).toBeCloseTo(100 - rx, 9);
      expect(b.maxX).toBeCloseTo(100 + rx, 9);
      expect(b.minY).toBeCloseTo(-40 - ry, 9);
      expect(b.maxY).toBeCloseTo(-40 + ry, 9);
    }
  });

  it('every vertex lies outside or on the ellipse, and every edge midpoint on it (a circumscribed polygon)', () => {
    const poly = decorFootprintPolygon({ x: 0, y: 0 }, ellipse(40, 10));
    const norm = (p) => (p.x / 40) ** 2 + (p.y / 10) ** 2;
    for (const p of poly) expect(norm(p)).toBeGreaterThan(1);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      expect(norm({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).toBeCloseTo(1, 9);
    }
  });

  it('multiplies by the instance scale, and the 8/12 choice follows the scaled size', () => {
    const big = decorFootprintPolygon({ x: 0, y: 0, scale: 2 }, ellipse(16, 8));
    expect(big).toHaveLength(12); // 16 * 2 = 32 >= 20
    expect(polygonBounds(big).maxX).toBeCloseTo(32, 9);
    const small = decorFootprintPolygon({ x: 0, y: 0, scale: 0.6 }, ellipse(16, 8));
    expect(small).toHaveLength(8); // 16 * 0.6 = 9.6 < 20
    expect(polygonBounds(small).maxY).toBeCloseTo(4.8, 9);
  });

  it('turns a rect into its four corners (w x h centred on the foot point, scaled)', () => {
    const poly = decorFootprintPolygon({ x: 10, y: 20, scale: 1.5 }, { shape: 'rect', w: 58, h: 42 });
    expect(poly).toHaveLength(4);
    expect(polygonBounds(poly)).toEqual({ minX: 10 - 43.5, maxX: 10 + 43.5, minY: 20 - 31.5, maxY: 20 + 31.5 });
  });

  it('is wound like every other obstacle (clockwise on screen: positive signed area)', () => {
    expect(signedArea(decorFootprintPolygon({ x: 0, y: 0 }, ellipse(30, 15)))).toBeGreaterThan(0);
    expect(signedArea(decorFootprintPolygon({ x: 0, y: 0 }, { shape: 'rect', w: 10, h: 10 }))).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    expect(decorFootprintPolygon({ x: 5, y: 5, scale: 1.2 }, ellipse(16, 8))).toEqual(decorFootprintPolygon({ x: 5, y: 5, scale: 1.2 }, ellipse(16, 8)));
  });
});

describe('decorScale', () => {
  it('is the number given, or 1 for anything that is not a positive finite number', () => {
    expect(decorScale({ scale: 1.2 })).toBe(1.2);
    for (const bad of [undefined, 0, -1, Number.NaN, Infinity, '2', null]) expect(decorScale({ scale: bad })).toBe(1);
  });
});

describe('the compile refuses a decor object it cannot bake correctly (assertDecorUsable)', () => {
  const reasonOf = (fn) => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(DecorRegistryError);
      return err;
    }
    throw new Error('expected a DecorRegistryError');
  };
  const haystack = (extra) => ({ id: 'd1', type: 'haystack', x: 100, y: 100, ...extra });

  it('the scale range is the one the contract and the toolkit use', () => {
    expect([DECOR_SCALE_MIN, DECOR_SCALE_MAX]).toEqual([0.6, 1.6]);
  });

  it('a usable object passes: whole or fractional position, no scale, a scale at either end of the range', () => {
    for (const d of [haystack(), haystack({ x: -3.5, y: 0.25 }), haystack({ scale: 0.6 }), haystack({ scale: 1.6 }), haystack({ scale: 1 })]) expect(() => assertDecorUsable(d)).not.toThrow();
  });

  it('a position that is not a finite number is refused, naming the object, the axis and the value', () => {
    for (const [axis, value, shown] of [['x', Number.NaN, 'NaN'], ['x', undefined, 'undefined'], ['y', null, 'null'], ['x', '500', '"500"'], ['y', Infinity, 'Infinity'], ['y', -Infinity, '-Infinity']]) {
      const err = reasonOf(() => assertDecorUsable(haystack({ [axis]: value })));
      expect(err.reason).toBe('bad_decor');
      expect(err.message).toContain('d1');
      expect(err.message).toContain(`${axis} = ${shown}`);
    }
  });

  it('a scale outside 0.6 .. 1.6 (or not a number) is refused; no scale at all is fine', () => {
    for (const scale of [0, 0.59, 1.61, 1000, -1, Number.NaN, Infinity, '1.2', null]) {
      const err = reasonOf(() => assertDecorUsable(haystack({ scale })));
      expect(err.reason).toBe('bad_decor');
      expect(err.message).toContain('scale');
    }
    expect(() => assertDecorUsable(haystack({ scale: undefined }))).not.toThrow();
  });

  it('every compile entry point refuses it before anything is made: the movement and sight sets, compileMap and bakeNavMesh', () => {
    const cells = [territorySquare(1000)];
    for (const bad of [haystack({ x: Number.NaN }), haystack({ scale: 1000 }), haystack({ y: '7' })]) {
      const map = plainMap({ decor: [decorAt('bush', 0, 0), bad] });
      expect(() => collectMovementPolygons(map, { decorTypes: types })).toThrow(DecorRegistryError);
      expect(() => collectSightPolygons(map, { decorTypes: types })).toThrow(DecorRegistryError);
      expect(() => decorFootprintsWhere(map, types, 'passable', false)).toThrow(DecorRegistryError);
      expect(() => compileMap(map, cells, { decorTypes: types })).toThrow(DecorRegistryError);
      expect(() => bakeNavMesh(map, 10, cells, { decorTypes: types })).toThrow(DecorRegistryError);
    }
  });

  it('drawing stays tolerant: a footprint of a bad object is still computed (the canvas and picking never throw), only its numbers are bad', () => {
    expect(() => decorFootprintPolygon(haystack({ scale: 1000 }), ellipse(16, 8))).not.toThrow();
    expect(decorFootprintPolygon(haystack({ scale: 1000 }), ellipse(16, 8))).toHaveLength(12);
    expect(() => decorFootprintPolygon(haystack({ x: Number.NaN }), ellipse(16, 8))).not.toThrow();
  });
});

describe('effectiveDecorFlags', () => {
  const type = { passable: true, shootThrough: false };
  it('uses the default of the type when the instance has no key', () => {
    expect(effectiveDecorFlags({}, type)).toEqual({ passable: true, shootThrough: false });
  });
  it('an explicit instance boolean overrides the type, true or false', () => {
    expect(effectiveDecorFlags({ passable: false }, type)).toEqual({ passable: false, shootThrough: false });
    expect(effectiveDecorFlags({ shootThrough: true }, type)).toEqual({ passable: true, shootThrough: true });
    expect(effectiveDecorFlags({ passable: false, shootThrough: true }, type)).toEqual({ passable: false, shootThrough: true });
  });
  it('ignores a value that is not a boolean', () => {
    expect(effectiveDecorFlags({ passable: 'no', shootThrough: 0 }, type)).toEqual({ passable: true, shootThrough: false });
  });
});

describe('decorTypeOf', () => {
  it('finds the type of an instance', () => {
    expect(decorTypeOf(decorAt('bush', 0, 0), types).id).toBe('bush');
  });
  it('throws a DecorRegistryError when there is no registry table at all', () => {
    expect(() => decorTypeOf(decorAt('bush', 0, 0), undefined)).toThrow(DecorRegistryError);
    try {
      decorTypeOf(decorAt('bush', 0, 0), undefined);
    } catch (err) {
      expect(err.reason).toBe('missing');
    }
  });
  it('throws a DecorRegistryError naming the instance and the type when the registry lacks the type', () => {
    try {
      decorTypeOf(decorAt('oak', 0, 0), types);
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(DecorRegistryError);
      expect(err.reason).toBe('unknown_type');
      expect(err.type).toBe('oak');
      expect(err.message).toMatch(/"oak"/);
    }
  });
});
