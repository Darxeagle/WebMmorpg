// @vitest-environment happy-dom
// The optional relief of a ground colour zone / road: `height` (cm, -2000..2000, default 0) and `order` (integer -1000..1000, default 0). The loader keeps them in range,
// the compile writes them only when non-zero (key order points, color, feather, edge, height, order) and never reorders, and the editor canvas and its hit stack use the
// paint order: height ascending, then order ascending, then the list position (MapModel.groundPaintOrder).

import { describe, it, expect, vi } from 'vitest';
import { MapModel, groundPaintOrder, isGroundHeight, isGroundOrder, GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, GROUND_ORDER_MIN, GROUND_ORDER_MAX } from '../src/model/MapModel.js';
import { compileClientMap } from '../src/navmesh/compileClientMap.js';
import { CanvasView } from '../src/view/CanvasView.js';
import { ToolController } from '../src/controller/ToolController.js';
import { InspectorView } from '../src/view/InspectorView.js';

const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
const sq = (id, x0, y0, x1, y1, extra = {}) => ({ id, color: '#112233', points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], ...extra });

describe('the limits and the validators', () => {
  it('height is a finite number -2000..2000, order an integer -1000..1000', () => {
    expect([GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, GROUND_ORDER_MIN, GROUND_ORDER_MAX]).toEqual([-2000, 2000, -1000, 1000]);
    expect([-2000, -0.5, 0, 450.5, 2000].every(isGroundHeight)).toBe(true);
    expect([-2001, 2001, '5', NaN, Infinity, null, undefined].some(isGroundHeight)).toBe(false);
    expect([-1000, 0, 3, 1000].every(isGroundOrder)).toBe(true);
    expect([-1001, 1001, 1.5, '1', NaN, null, undefined].some(isGroundOrder)).toBe(false);
  });
});

describe('MapModel loader: height / order', () => {
  it('keeps them when in range (0 and the limits included, key order of the source kept) and they survive a JSON round trip and clone', () => {
    const m = MapModel.fromJSON({
      mapId: 'a',
      colorZones: [{ id: 'z', color: '#112233', points: square, height: 600, order: 2 }, { id: 'y', color: '#112233', points: square, order: -1000, height: -2000 }, { id: 'x', color: '#112233', points: square, height: 0, order: 0 }, { id: 'w', color: '#112233', points: square, height: 2000, order: 1000 }],
    });
    expect(m.colorZones.map((z) => [z.height, z.order])).toEqual([[600, 2], [-2000, -1000], [0, 0], [2000, 1000]]);
    expect(Object.keys(m.colorZones[1])).toEqual(['id', 'color', 'points', 'order', 'height']);
    expect(MapModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON()))).colorZones).toEqual(m.colorZones);
    expect(m.clone().colorZones).toEqual(m.colorZones);
  });

  it('drops them when out of range, a fraction (order), not a number or not finite; the rest of the zone is untouched', () => {
    const m = MapModel.fromJSON({
      mapId: 'a',
      colorZones: [
        { id: 'z', name: 'n', color: '#112233', points: square, height: 2001, order: 1001 },
        { id: 'y', color: '#112233', points: square, height: '5', order: null },
        { id: 'x', color: '#112233', points: square, height: -2001, order: 1.5 },
        { id: 'w', color: '#112233', points: square, height: NaN, order: -1001 },
      ],
    });
    expect(m.colorZones.map((z) => 'height' in z || 'order' in z)).toEqual([false, false, false, false]);
    expect(m.colorZones[0]).toMatchObject({ id: 'z', name: 'n', color: '#112233' });
  });

  it('a decimal height is a real height (centimetres need not be whole)', () => {
    expect(MapModel.fromJSON({ mapId: 'a', colorZones: [{ id: 'z', color: '#112233', points: square, height: 250.5 }] }).colorZones[0].height).toBe(250.5);
  });
});

describe('compileClientMap: height / order', () => {
  const baseMap = (colorZones) => MapModel.fromJSON({ mapId: 'm', name: 'M', colorZones });

  it('writes them after feather / edge, each only when present AND non-zero; a zone without relief stays as it was', () => {
    const { ground } = compileClientMap(
      baseMap([
        sq('a', 0, 0, 10, 10, { feather: 24, edge: 0.7, height: 600, order: 2 }),
        sq('b', 0, 0, 10, 10, { height: -200 }),
        sq('c', 0, 0, 10, 10, { order: -3 }),
        sq('d', 0, 0, 10, 10, { height: 0, order: 0 }),
        sq('e', 0, 0, 10, 10),
        { ...sq('r', 0, 0, 10, 10, { height: 100 }), road: { path: [{ x: 0, y: 0 }, { x: 10, y: 0 }], width: 4 } },
      ]),
    );
    expect(ground.map((g) => Object.keys(g).join())).toEqual([
      'points,color,feather,edge,height,order',
      'points,color,height',
      'points,color,order',
      'points,color',
      'points,color',
      'points,color,height',
    ]);
    expect(ground.map((g) => [g.height, g.order])).toEqual([[600, 2], [-200, undefined], [undefined, -3], [undefined, undefined], [undefined, undefined], [100, undefined]]);
  });

  it('never emits a value that is out of range (a hand-set one in memory): the loader would have dropped it', () => {
    const map = new MapModel();
    for (const bad of [{ height: 2001 }, { height: '9' }, { height: NaN }, { order: 1001 }, { order: 0.5 }, { order: '1' }]) Object.assign(map.addColorZone(square, '#6f8a51'), bad);
    expect(compileClientMap(map).ground.every((g) => Object.keys(g).join() === 'points,color')).toBe(true);
  });

  it('does not reorder ground[]: the list keeps the order it was authored in', () => {
    const { ground } = compileClientMap(baseMap([sq('hi', 0, 0, 10, 10, { height: 500, color: '#aaaaaa' }), sq('lo', 0, 0, 10, 10, { color: '#bbbbbb' }), sq('sea', 0, 0, 10, 10, { height: -200, color: '#cccccc' })]));
    expect(ground.map((g) => g.color)).toEqual(['#aaaaaa', '#bbbbbb', '#cccccc']);
  });

  it('a map without relief and the same map with explicit zeros compile to the same bytes', () => {
    const plain = baseMap([sq('a', 0, 0, 10, 10, { feather: 96 }), sq('b', 0, 0, 10, 10)]);
    const zeroed = baseMap([sq('a', 0, 0, 10, 10, { feather: 96, height: 0, order: 0 }), sq('b', 0, 0, 10, 10, { height: 0 })]);
    expect(JSON.stringify(compileClientMap(zeroed))).toBe(JSON.stringify(compileClientMap(plain)));
  });
});

describe('groundPaintOrder', () => {
  const z = (n, extra) => ({ n, ...extra });

  it('sorts by height, then order, then the list position (stable); a missing or invalid value counts as 0', () => {
    const zones = [z('a'), z('b', { height: 100 }), z('c', { order: -1 }), z('d', { height: -50, order: 9 }), z('e', { height: 9999 }), z('f', { height: 100, order: -1 }), z('g')];
    expect(groundPaintOrder(zones).map((x) => x.n)).toEqual(['d', 'c', 'a', 'e', 'g', 'f', 'b']);
  });

  it('returns a new array and leaves the input and the zones alone; a map without relief keeps the list order', () => {
    const zones = [z('a'), z('b'), z('c')];
    const sorted = groundPaintOrder(zones);
    expect(sorted).not.toBe(zones);
    expect(sorted.every((x, i) => x === zones[i])).toBe(true);
    expect(groundPaintOrder([])).toEqual([]);
  });

  it('an accessor sorts wrappers of zones', () => {
    const items = [{ zone: z('hi', { height: 5 }) }, { zone: z('lo') }];
    expect(groundPaintOrder(items, (i) => i.zone).map((i) => i.zone.n)).toEqual(['lo', 'hi']);
  });
});

describe('the editor canvas and its hit stack use the paint order', () => {
  it('CanvasView draws colour zones lowest first', () => {
    const fills = [];
    const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
    ctx.fill = () => fills.push(ctx.fillStyle);
    const map = { colorZones: [sq('cliff', 0, 0, 10, 10, { color: '#111111', height: 400 }), sq('ground', 0, 0, 10, 10, { color: '#222222' }), sq('sea', 0, 0, 10, 10, { color: '#333333', height: -200 }), sq('under', 0, 0, 10, 10, { color: '#444444', order: -1 })] };
    const view = new CanvasView({ getContext: () => ctx }, { zoom: 1 }, map, {}, {});
    view._drawColorZones(1);
    expect(fills).toEqual(['#333333', '#444444', '#222222', '#111111']);
    expect(map.colorZones.map((c) => c.id)).toEqual(['cliff', 'ground', 'sea', 'under']); // the model list is not reordered
  });

  it('a click picks the topmost zone by paint order (a raised zone listed first still lies over a later flat one)', () => {
    const cliff = sq('cliff', 0, 0, 100, 100, { height: 400 });
    const flat = sq('flat', 20, 20, 80, 80);
    const map = { bakedObstacles: [], colorZones: [cliff, flat], points: [], zones: [], obstacleRects: [], obstaclePolygons: [], grids: [], kindOf: (id) => (['cliff', 'flat'].includes(id) ? 'colorZone' : null), findById: (id) => [cliff, flat].find((s) => s.id === id) ?? null };
    const tc = new ToolController(map, () => {});
    const click = () => {
      tc.pointerDown({ x: 50, y: 50 });
      tc.pointerUp();
      return tc.selectedId;
    };
    expect(click()).toBe('cliff');
    expect(click()).toBe('flat');
  });
});

describe('InspectorView height / order rows', () => {
  const lc = { worldLayout: { zoneForCell: () => null }, selectedCellIndexes: new Set() };
  function open(map, shape) {
    const el = document.createElement('div');
    const onChange = vi.fn();
    new InspectorView(el, map, { view: 'gameplay', selectedId: shape.id }, lc, onChange).render();
    const inputOf = (label) => [...el.querySelectorAll('.row')].find((r) => r.querySelector('label')?.textContent === label)?.querySelector('input');
    return { onChange, height: inputOf('Height (cm)'), order: inputOf('Order') };
  }
  const type = (input, text) => {
    input.value = text;
    input.dispatchEvent(new Event('change'));
  };

  it('typing sets the key, clearing removes it, an out-of-range height and a fractional or out-of-range order are ignored', () => {
    const map = new MapModel();
    const zone = map.addColorZone(square, '#6f8a51');
    const { height, order, onChange } = open(map, zone);
    expect([height.value, order.value]).toEqual(['', '']);
    type(height, '600');
    type(order, '3');
    expect([zone.height, zone.order]).toEqual([600, 3]);
    type(height, '2500');
    type(order, '1.5');
    type(order, '2000');
    expect([zone.height, zone.order]).toEqual([600, 3]);
    type(height, '-200');
    expect(zone.height).toBe(-200);
    type(height, '0');
    expect(zone.height).toBe(0);
    type(height, '');
    type(order, '');
    expect('height' in zone || 'order' in zone).toBe(false);
    expect(onChange).toHaveBeenCalled();
  });

  it('a road shows the rows pre-filled from its fields', () => {
    const map = new MapModel();
    const road = map.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20, '#c19667');
    road.height = -150;
    road.order = 4;
    const { height, order } = open(map, road);
    expect([height.value, order.value]).toEqual(['-150', '4']);
  });
});
