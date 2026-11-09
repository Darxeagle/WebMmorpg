// @vitest-environment happy-dom
//
// Decor in the editor UI (decision D8): data is never dropped, a decor object is drawn as a marker + footprint ring, can be picked, moved, deleted and undone, has a
// read-only inspector form and a row in the tree. No placement tool and no palette.
import { describe, it, expect, vi } from 'vitest';
import { ToolController } from '../src/controller/ToolController.js';
import { MapModel } from '../src/model/MapModel.js';
import { CanvasView } from '../src/view/CanvasView.js';
import { InspectorView } from '../src/view/InspectorView.js';
import { GameplayTreeAdapter } from '../src/view/GameplayTreeAdapter.js';
import { labelForShape } from '../src/view/shapeLabel.js';
import { decorFootprintPolygon } from '../src/navmesh/decorFootprint.js';
import { testRegistry } from './decorFixtures.js';

const types = testRegistry().decorTypes;
const registryTypes = () => types;

function mapWithDecor() {
  const map = new MapModel();
  const haystack = map.addDecor('haystack', { x: 100, y: 100 });
  const bush = map.addDecor('bush', { x: 300, y: 100 }, { color: '#4a7a3a' });
  return { map, haystack, bush };
}

function toolsFor(map, { withTypes = true } = {}) {
  const tc = new ToolController(map, () => {});
  if (withTypes) tc.decorTypes = registryTypes;
  return tc;
}

const click = (tc, pt) => {
  tc.pointerDown(pt);
  tc.pointerUp();
  return tc.selectedId;
};

describe('ToolController: decor is picked, moved, deleted and undone like a point', () => {
  it('a click on the foot marker selects it', () => {
    const { map, haystack } = mapWithDecor();
    const tc = toolsFor(map, { withTypes: false });
    expect(click(tc, { x: 101, y: 100 })).toBe(haystack.id);
    expect(click(tc, { x: 500, y: 500 })).toBe(null);
  });

  it('with the registry a click anywhere inside the footprint selects it, outside it does not', () => {
    const { map, haystack } = mapWithDecor();
    const tc = toolsFor(map);
    expect(click(tc, { x: 100 + 25, y: 100 + 5 })).toBe(haystack.id); // inside the 32 x 16 ellipse, far from the marker
    expect(click(tc, { x: 100 + 40, y: 100 })).toBe(null);
    // the same click without the registry misses
    expect(click(toolsFor(map, { withTypes: false }), { x: 125, y: 105 })).toBe(null);
  });

  it('is picked ahead of the areas it stands on, and a click on the same spot cycles down the stack', () => {
    const { map, haystack } = mapWithDecor();
    const rect = map.addRect({ centerX: 100, centerY: 100, width: 400, height: 400, rotationDeg: 0 });
    const tc = toolsFor(map);
    expect(click(tc, { x: 100, y: 100 })).toBe(haystack.id);
    expect(click(tc, { x: 100, y: 100 })).toBe(rect.id);
  });

  it('dragging moves it by whole numbers and one undo puts it back', () => {
    const { map, haystack } = mapWithDecor();
    const tc = toolsFor(map);
    tc.pointerDown({ x: 100, y: 100 });
    tc.pointerMove({ x: 140, y: 120 });
    tc.pointerUp();
    expect(haystack).toMatchObject({ x: 140, y: 120 });
    tc.undo();
    expect(haystack).toMatchObject({ x: 100, y: 100 });
  });

  it('does not stamp a cellIndex on a moved decor object (its map entry has no such field)', () => {
    const { map, haystack } = mapWithDecor();
    const tc = toolsFor(map);
    tc.cellIndexAtLocation = () => 3;
    tc.pointerDown({ x: 100, y: 100 });
    tc.pointerMove({ x: 150, y: 100 });
    tc.pointerUp();
    expect(haystack.x).toBe(150);
    expect('cellIndex' in haystack).toBe(false);
  });

  it('a group of decor moves together', () => {
    const { map, haystack, bush } = mapWithDecor();
    map.addGroup('hay', [haystack.id, bush.id]);
    const tc = toolsFor(map);
    tc.pointerDown({ x: 100, y: 100 });
    tc.pointerMove({ x: 110, y: 100 });
    tc.pointerUp();
    expect([haystack.x, bush.x]).toEqual([110, 310]);
    tc.undo();
    expect([haystack.x, bush.x]).toEqual([100, 300]);
  });

  it('Delete removes it and undo splices it back at the same index', () => {
    const { map, haystack, bush } = mapWithDecor();
    const tc = toolsFor(map);
    tc.selectShape(haystack.id);
    tc.keyDown('Delete');
    expect(map.decor.map((d) => d.id)).toEqual([bush.id]);
    expect(tc.selectedId).toBe(null);
    tc.undo();
    expect(map.decor.map((d) => d.id)).toEqual([haystack.id, bush.id]);
    expect(tc.selectedId).toBe(haystack.id);
  });
});

// A canvas 2d context that records what is drawn.
function recorder() {
  const calls = [];
  const ctx = new Proxy(
    { calls },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (...args) => calls.push([prop, ...args]);
      },
      set(target, prop, value) {
        calls.push(['set', prop, value]);
        return true;
      },
    },
  );
  return { ctx, calls };
}

function canvasViewFor(map, { withTypes = true } = {}) {
  const { ctx, calls } = recorder();
  const canvas = { getContext: () => ctx, width: 800, height: 600 };
  const tools = { view: 'gameplay', selectedId: null, draft: null };
  const view = new CanvasView(canvas, { zoom: 1, applyTransform() {} }, map, tools, {});
  if (withTypes) view.decorTypes = registryTypes;
  return { view, calls, tools };
}

describe('CanvasView: a marker and a footprint ring, never a filled wall', () => {
  it('draws the footprint polygon of each decor object (same polygon the compile uses) and a diamond marker in its colour', () => {
    const { map, haystack } = mapWithDecor();
    const { view, calls } = canvasViewFor(map);
    view._drawDecor();
    const moves = calls.filter((c) => c[0] === 'moveTo');
    const footprint = decorFootprintPolygon(haystack, types.get('haystack').footprint);
    expect(moves.some((c) => Math.abs(c[1] - footprint[0].x) < 1e-9 && Math.abs(c[2] - footprint[0].y) < 1e-9)).toBe(true);
    const fills = calls.filter((c) => c[0] === 'set' && c[1] === 'fillStyle').map((c) => c[2]);
    expect(fills).toContain('#4a7a3a'); // the bush: its own colour
    expect(fills).toContain('#c8a24a'); // the haystack: the base colour of its type
    expect(calls.filter((c) => c[0] === 'fill')).toHaveLength(2); // the two markers only: footprints are outlines
  });

  it('outlines blocking, shoot-through and walk-through footprints differently', () => {
    const map = new MapModel();
    map.addDecor('haystack', { x: 0, y: 0 }); // solid
    map.addDecor('signpost', { x: 200, y: 0 }); // blocks walking, shots pass
    map.addDecor('bush', { x: 400, y: 0 }); // walk through
    map.addDecor('bush', { x: 600, y: 0 }, { passable: false, shootThrough: false }); // made solid by the instance
    const { view, calls } = canvasViewFor(map);
    view._drawDecor();
    const strokes = calls.filter((c) => c[0] === 'set' && c[1] === 'strokeStyle' && c[2] !== 'rgba(0,0,0,0.7)').map((c) => c[2]);
    expect(strokes).toEqual(['rgba(255,107,107,0.95)', 'rgba(255,170,90,0.95)', 'rgba(90,200,190,0.9)', 'rgba(255,107,107,0.95)']);
  });

  it('without the registry a decor object is a bare grey marker with its type as a label, and nothing throws', () => {
    const { map } = mapWithDecor();
    const { view, calls } = canvasViewFor(map, { withTypes: false });
    expect(() => view._drawDecor()).not.toThrow();
    expect(calls.filter((c) => c[0] === 'fillText').some((c) => String(c[1]).includes('? haystack'))).toBe(true);
  });

  it('the selection outline of a decor object is a ring at the foot plus its footprint (no shape.points branch)', () => {
    const { map, haystack } = mapWithDecor();
    const { view, calls, tools } = canvasViewFor(map);
    tools.selectedId = haystack.id;
    expect(() => view._drawSelection()).not.toThrow();
    expect(calls.filter((c) => c[0] === 'arc')).toHaveLength(1);
    expect(calls.filter((c) => c[0] === 'stroke')).toHaveLength(2);
  });

  it('render() draws decor only on the gameplay tab', () => {
    const { map } = mapWithDecor();
    const { view, calls, tools } = canvasViewFor(map);
    const spy = vi.spyOn(view, '_drawDecor');
    vi.spyOn(view, '_drawVoronoi').mockImplementation(() => {}); // the World tab's own overlay needs a whole LocationsController
    view._activeBounds = () => null;
    view.render();
    expect(spy).toHaveBeenCalledTimes(1);
    tools.view = 'locations';
    view.render();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe('InspectorView: the read-only decor form', () => {
  function inspectorFor(map, tools, { withTypes = true } = {}) {
    const el = document.createElement('div');
    const view = new InspectorView(el, map, tools, {}, () => {});
    if (withTypes) view.decorTypes = registryTypes;
    return { view, el };
  }

  it('shows the type, colour, scale, flip, position and the flags that count, and has no inputs to edit', () => {
    const map = new MapModel();
    const d = map.addDecor('signpost', { x: 12, y: -30 }, { color: '#8a6a45', scale: 1.3, flip: true, shootThrough: false });
    const { view, el } = inspectorFor(map, { view: 'gameplay', selectedId: d.id });
    view.render();
    const text = el.textContent;
    expect(text).toContain('Signpost (signpost)');
    expect(text).toContain('#8a6a45');
    expect(text).toContain('1.3');
    expect(text).toContain('yes'); // flip
    expect(text).toContain('Walk through');
    expect(text).toMatch(/Walk through\s*no \(the type's default\)/);
    expect(text).toMatch(/Shots pass\s*no \(set on this object\)/); // the signpost lets shots through by default; this object does not
    expect(el.querySelectorAll('input')).toHaveLength(0);
    expect(el.querySelector('h3').textContent).toBe('decor');
  });

  it('says so when the type is not in the registry, or the registry is not loaded', () => {
    const map = new MapModel();
    const d = map.addDecor('oak', { x: 0, y: 0 });
    const { view, el } = inspectorFor(map, { view: 'gameplay', selectedId: d.id });
    view.render();
    expect(el.textContent).toContain('oak (not in the decor registry)');
    const loading = inspectorFor(map, { view: 'gameplay', selectedId: d.id }, { withTypes: false });
    expect(() => loading.view.render()).not.toThrow();
    expect(loading.el.textContent).not.toContain('Walk through');
  });
});

describe('the tree and the labels', () => {
  it('a decor object is a row of the tree (Unassigned: it has no cellIndex), labelled by its type', () => {
    const { map, haystack } = mapWithDecor();
    const adapter = new GameplayTreeAdapter(map, { selectedId: null, selectShape() {} }, { assignedCellIndexes: () => [], worldLayout: { zoneForCell: () => null } });
    const nodes = adapter.buildNodes();
    expect(nodes).toHaveLength(1);
    const labels = nodes[0].children.map((c) => c.label);
    expect(labels).toContain(`haystack ${haystack.id.slice(0, 4)}`);
  });

  it('labelForShape: a name wins, shown with the type; other shapes are unchanged', () => {
    expect(labelForShape({ id: 'abcdef12', type: 'haystack', x: 1, y: 2, name: 'Big stack' }, 'decor')).toBe('Big stack [haystack]');
    expect(labelForShape({ id: 'abcdef12', type: 'haystack', x: 1, y: 2 }, 'decor')).toBe('haystack abcd');
    expect(labelForShape({ id: 'abcdef12', name: 'Gate', kind: 'Gate', x: 1, y: 2 }, 'point')).toBe('Gate [Gate]');
    expect(labelForShape({ id: 'abcdef12', x: 1, y: 2 }, 'point')).toBe('abcdef12');
    // the kind comes from the caller, not from the shape's fields: a point that happens to carry a `type` field is still a point
    expect(labelForShape({ id: 'abcdef12', type: 'odd', x: 1, y: 2 }, 'point')).toBe('abcdef12');
  });
});
