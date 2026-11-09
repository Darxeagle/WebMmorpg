import { describe, it, expect } from 'vitest';
import { ToolController } from '../src/controller/ToolController.js';
import { MapModel } from '../src/model/MapModel.js';

// Minimal square shape helper — id + a 4-point axis-aligned polygon, matching the {id, points}
// shape both bakedObstacles and colorZones use.
function square(id, x0, y0, x1, y1) {
  return { id, points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] };
}

// A stand-in MapModel exposing only what ToolController's colorZone/bakedObstacle + undo paths touch:
// the two hit-testable arrays plus kindOf/findById/removeById (needed by _selectPointerDown's already-
// selected vertex-handle check and by keyDown's Delete handling). removeById reassigns `this.X`
// rather than mutating in place, matching the real MapModel.removeById — undo's delete-splice relies
// on that same array-reassignment behavior.
function fakeMap({ bakedObstacles = [], colorZones = [], points = [], zones = [], obstacleRects = [] } = {}) {
  return {
    bakedObstacles,
    colorZones,
    points,
    zones,
    obstacleRects,
    obstaclePolygons: [],
    grids: [],
    kindOf(id) {
      if (this.bakedObstacles.some((b) => b.id === id)) return 'bakedObstacle';
      if (this.colorZones.some((c) => c.id === id)) return 'colorZone';
      if (this.points.some((p) => p.id === id)) return 'point';
      if (this.zones.some((z) => z.id === id)) return 'zone';
      if (this.obstacleRects.some((r) => r.id === id)) return 'rect';
      return null;
    },
    findById(id) {
      return (
        this.bakedObstacles.find((b) => b.id === id) ??
        this.colorZones.find((c) => c.id === id) ??
        this.points.find((p) => p.id === id) ??
        this.zones.find((z) => z.id === id) ??
        this.obstacleRects.find((r) => r.id === id) ??
        null
      );
    },
    removeById(id) {
      this.bakedObstacles = this.bakedObstacles.filter((b) => b.id !== id);
      this.colorZones = this.colorZones.filter((c) => c.id !== id);
      this.points = this.points.filter((p) => p.id !== id);
      this.zones = this.zones.filter((z) => z.id !== id);
      this.obstacleRects = this.obstacleRects.filter((r) => r.id !== id);
    },
  };
}

// A full click gesture (down+up), returning whatever ended up selected — the click points used
// throughout are always far from every test square's vertices, so none of these clicks land on
// InspectorView's per-vertex drag handles.
function clickAt(tc, pt) {
  tc.pointerDown(pt);
  tc.pointerUp();
  return tc.selectedId;
}

// Round 3 retired the old separate Visual view entirely — colorZones/bakedObstacles are now hit-tested
// as part of the single merged (Gameplay/Location-tab) hit stack, alongside obstacles/grids/zones/points
// (see ToolController._hitStack) — this block exercises that section of the stack in isolation (a map
// with only colorZones/bakedObstacles content), same as before, just no longer behind a `setView`.
describe('ToolController click-cycling over colorZones/bakedObstacles (part of the merged hit stack)', () => {
  it('selects the topmost (last-drawn) shape on the first click into an overlapping stack', () => {
    const bottom = square('bottom', 0, 0, 100, 100);
    const top = square('top', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ colorZones: [bottom, top] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
  });

  it('repeated clicks on the same spot cycle down through the stack, then wrap back to the top', () => {
    const bottom = square('bottom', 0, 0, 100, 100);
    const top = square('top', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ colorZones: [bottom, top] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('bottom');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('bottom');
  });

  it('bakedObstacles are always ordered above colorZones in the cycle, matching their draw order', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const baked = square('baked', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ bakedObstacles: [baked], colorZones: [zone] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('baked');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('zone');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('baked');
  });

  it('clicking a different stack resets the cycle back to that stack\'s top shape', () => {
    const bottom = square('bottom', 0, 0, 100, 100);
    const top = square('top', 20, 20, 80, 80);
    const solo = square('solo', 200, 200, 240, 240);
    const tc = new ToolController(fakeMap({ colorZones: [bottom, top, solo] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
    expect(clickAt(tc, { x: 220, y: 220 })).toBe('solo');
    // Back on the original stack: this must reselect "top", not continue the old cycle to "bottom".
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
  });

  it('clicking empty space resets the cycle', () => {
    const bottom = square('bottom', 0, 0, 100, 100);
    const top = square('top', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ colorZones: [bottom, top] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
    expect(clickAt(tc, { x: 999, y: 999 })).toBe(null);
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
  });

  it('switching tool or view resets the cycle', () => {
    const bottom = square('bottom', 0, 0, 100, 100);
    const top = square('top', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ colorZones: [bottom, top] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
    tc.setTool('rect');
    tc.setTool('select');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('top');
  });

  it('a lone shape stays selected across repeated clicks (cycling through a stack of one is a no-op)', () => {
    const only = square('only', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ colorZones: [only] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('only');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('only');
  });

  // A bakedObstacle with a courtyard hole (see bakeObstacles.js/obstacleUnion.js) must not swallow
  // clicks inside that hole — that was the actual bug behind "a road running through a building's
  // courtyard becomes unselectable, and clicking clearly-open ground selects the building instead".
  it('a click inside a bakedObstacle\'s hole falls through to whatever is underneath it', () => {
    const ring = { id: 'ring', points: square('_', 0, 0, 100, 100).points, holes: [square('_', 30, 30, 70, 70).points] };
    const roadUnderneath = square('road', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ bakedObstacles: [ring], colorZones: [roadUnderneath] }), () => {});

    // Deep in the courtyard: the ring's hole excludes it, so the road underneath wins.
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('road');
    // On the ring's own wall (outside the hole, inside the outer boundary): the obstacle wins as usual.
    expect(clickAt(tc, { x: 10, y: 50 })).toBe('ring');
  });
});

describe('ToolController select-tool click-vs-drag threshold', () => {
  // ToolController itself no longer decides whether a gesture counts as a drag — it just trusts
  // whatever `dragConfirmed` its caller passes into pointerMove. The real caller (InputController)
  // computes that in screen-pixel space against a fixed pixel count (see its CLICK_DRAG_THRESHOLD_PX),
  // deliberately NOT a world-space radius derived from camera zoom (there used to be one here). These
  // tests simulate InputController's two outcomes directly: `dragConfirmed: false` for a click whose
  // incidental pointer jitter stayed under that pixel threshold, `true` for a real drag past it.
  it('pointerMove with dragConfirmed:false (a plain click\'s incidental jitter) does not move the shape', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 51, y: 50 }, false);
    tc.pointerUp();

    expect(tc.selectedId).toBe('zone');
    expect(zone.points).toEqual(before);
  });

  it('pointerMove with dragConfirmed:true (a real drag) moves the shape by the full traveled delta', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 70, y: 50 }, true);
    tc.pointerUp();

    expect(zone.points[0]).toEqual({ x: 20, y: 0 });
  });

  it('once dragConfirmed flips true mid-gesture, movement resumes from the original mousedown point (no jump)', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 52, y: 50 }, false); // still within InputController's pixel threshold
    tc.pointerMove({ x: 65, y: 50 }, true); // now confirmed — should apply the full (65-50)=15 delta
    tc.pointerUp();

    expect(zone.points[0]).toEqual({ x: 15, y: 0 });
  });

  it('omitting dragConfirmed defaults to true, matching a caller with no click/drag distinction', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 70, y: 50 });
    tc.pointerUp();

    expect(zone.points[0]).toEqual({ x: 20, y: 0 });
  });

  it('several dragConfirmed:false moves in a row still never move the shape', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 51, y: 50 }, false);
    tc.pointerMove({ x: 49, y: 51 }, false);
    tc.pointerMove({ x: 50, y: 49 }, false);
    tc.pointerUp();

    expect(zone.points).toEqual(before);
  });
});

describe('ToolController undo (Ctrl+Z) for move and delete', () => {
  it('undoes a completed drag, restoring the shape to its pre-drag position', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 70, y: 50 }, true);
    tc.pointerUp();
    expect(zone.points[0]).toEqual({ x: 20, y: 0 });

    tc.undo();
    expect(zone.points).toEqual(before);
    expect(tc.selectedId).toBe('zone');
  });

  it('undoes a multi-step drag (several move ticks) as one step, using the net displacement', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 60, y: 50 }, true);
    tc.pointerMove({ x: 60, y: 65 }, true);
    tc.pointerMove({ x: 75, y: 65 }, true);
    tc.pointerUp();
    expect(zone.points[0]).toEqual({ x: 25, y: 15 });

    tc.undo();
    expect(zone.points).toEqual(before);
  });

  it('undoes a delete, restoring the shape at its original id and position in the array', () => {
    const a = square('a', 0, 0, 10, 10);
    const b = square('b', 20, 20, 30, 30);
    const c = square('c', 40, 40, 50, 50);
    const tc = new ToolController(fakeMap({ colorZones: [a, b, c] }), () => {});
    tc.selectedId = 'b';

    tc.keyDown('Delete');
    expect(tc.map.colorZones.map((z) => z.id)).toEqual(['a', 'c']);

    tc.undo();
    expect(tc.map.colorZones.map((z) => z.id)).toEqual(['a', 'b', 'c']);
    expect(tc.selectedId).toBe('b');
  });

  it('undoes several operations in LIFO order — most recent action first', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const baked = square('baked', 200, 200, 300, 300);
    const tc = new ToolController(fakeMap({ colorZones: [zone], bakedObstacles: [baked] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 60, y: 50 }, true);
    tc.pointerUp();

    tc.selectedId = 'baked';
    tc.keyDown('Delete');
    expect(tc.map.bakedObstacles).toHaveLength(0);

    tc.undo(); // most recent action was the delete
    expect(tc.map.bakedObstacles.map((b) => b.id)).toEqual(['baked']);
    tc.undo(); // next most recent was the move
    expect(zone.points[0]).toEqual({ x: 0, y: 0 });
  });

  it('a plain click (gated, never actually moved) pushes nothing onto the undo stack', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 51, y: 50 }, false);
    tc.pointerUp();

    tc.undo();
    expect(zone.points).toEqual(before);
  });

  it('undo on an empty stack is a no-op, not a throw', () => {
    const tc = new ToolController(fakeMap(), () => {});
    expect(() => tc.undo()).not.toThrow();
    expect(tc.selectedId).toBeNull();
  });

  it('clearUndo discards pending history so undo can no longer reach it', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 70, y: 50 }, true);
    tc.pointerUp();
    const afterMove = zone.points.map((p) => ({ ...p }));

    tc.clearUndo();
    tc.undo();
    expect(zone.points).toEqual(afterMove);
  });
});

describe('ToolController Gameplay-mode point-marker tolerance scales with zoom', () => {
  // Gameplay is the default (and, since Round 3, only editable-content) view, and point markers only
  // exist there.
  // CanvasView draws each marker at a constant 5 SCREEN pixels regardless of zoom (`5 / camera.zoom`
  // world-space radius under the zoom-scaled canvas transform) — the click tolerance has to divide by
  // the same zoom to keep matching that drawn size, or it silently stops lining up with what's on
  // screen the moment zoom isn't exactly 1.

  it('at zoom 1, a click within the base tolerance (6 world units) hits; just past it misses', () => {
    const home = { id: 'home', x: 100, y: 100 };
    const tc = new ToolController(fakeMap({ points: [home] }), () => {});

    expect(clickAt(tc, { x: 105, y: 100 })).toBe('home'); // 5 units away
    tc.selectedId = null;
    expect(clickAt(tc, { x: 108, y: 100 })).toBe(null); // 8 units away
  });

  it('zoomed out (zoom < 1), the effective tolerance grows — a click far in world units still hits', () => {
    const home = { id: 'home', x: 100, y: 100 };
    const tc = new ToolController(fakeMap({ points: [home] }), () => {});

    // 20 world units away — would miss at zoom 1's 6-unit tolerance, but at zoom 0.2 the effective
    // tolerance is 6/0.2 = 30, matching the marker's own on-screen size at that zoom.
    tc.pointerDown({ x: 120, y: 100 }, 0.2);
    tc.pointerUp();
    expect(tc.selectedId).toBe('home');
  });

  it('zoomed in (zoom > 1), the effective tolerance shrinks — a click that hit at zoom 1 now misses', () => {
    const home = { id: 'home', x: 100, y: 100 };
    const tc = new ToolController(fakeMap({ points: [home] }), () => {});

    // 5 world units away — well within zoom 1's 6-unit tolerance, but at zoom 5 the effective
    // tolerance is only 6/5 = 1.2, so this now misses.
    tc.pointerDown({ x: 105, y: 100 }, 5);
    tc.pointerUp();
    expect(tc.selectedId).toBeNull();
  });
});

describe('ToolController Gameplay-mode click-cycling (same merged hit stack as colorZones/bakedObstacles)', () => {
  // Gameplay is the only editable-content view now (Round 3 retired the old separate Visual view) —
  // the same cycling _hitStack/_commitClick machinery the colorZones/bakedObstacles block above
  // exercises applies to these shape kinds (zones, points, obstacles) too, since they all now live in
  // one merged stack (see ToolController._hitStack).

  // Last array index is drawn/hit-tested on top (see MapModel.moveToIndex) — "second" is added
  // after "first", so it's the topmost of the two and wins the first click.
  it('cycles through overlapping Gameplay zones, then wraps back to the top', () => {
    const first = square('first', 0, 0, 100, 100);
    const second = square('second', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ zones: [first, second] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('first');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
  });

  it('cycles through overlapping Gameplay point markers', () => {
    const a = { id: 'a', x: 100, y: 100 };
    const b = { id: 'b', x: 100, y: 100 };
    const tc = new ToolController(fakeMap({ points: [a, b] }), () => {});

    expect(clickAt(tc, { x: 100, y: 100 })).toBe('b');
    expect(clickAt(tc, { x: 100, y: 100 })).toBe('a');
    expect(clickAt(tc, { x: 100, y: 100 })).toBe('b');
  });

  it('cycles from a point marker down to the zone underneath it, preserving the existing priority order', () => {
    const home = { id: 'home', x: 50, y: 50 };
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ points: [home], zones: [zone] }), () => {});

    // Points are still checked ahead of area shapes (see _hitStack) — first click always reaches the
    // point, never the zone underneath it, exactly like before cycling existed.
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('home');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('zone');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('home');
  });

  it('clicking a different stack resets the cycle, same as the colorZone/bakedObstacle stack above', () => {
    const first = square('first', 0, 0, 100, 100);
    const second = square('second', 20, 20, 80, 80);
    const solo = square('solo', 200, 200, 240, 240);
    const tc = new ToolController(fakeMap({ zones: [first, second, solo] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
    expect(clickAt(tc, { x: 220, y: 220 })).toBe('solo');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
  });
});

describe('ToolController: a drag does not disturb the click-cycle', () => {
  it('dragging the current selection moves it without cycling to the next item in the stack', () => {
    const first = square('first', 0, 0, 100, 100);
    const second = square('second', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ zones: [first, second] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('first'); // cycled to "first"

    // Dragging now must move "first" (the current selection), not silently re-grab "second" (the
    // topmost-by-priority shape) nor advance the cycle to it.
    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 65, y: 50 }, true);
    tc.pointerUp();

    expect(tc.selectedId).toBe('first');
    expect(first.points[0]).toEqual({ x: 15, y: 0 });
    expect(second.points[0]).toEqual({ x: 20, y: 20 }); // untouched
  });

  it('a plain click after an interleaved drag still evaluates the (now-changed) stack fresh, not a stale continuation', () => {
    const first = square('first', 0, 0, 100, 100);
    const second = square('second', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ zones: [first, second] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('first');

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 500, y: 500 }, true); // drag "first" far away
    tc.pointerUp();

    // Only "second" is left at (50,50) now — a fresh plain click there must land on it directly, not
    // pretend the interleaved drag never happened and continue cycling from "first".
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
  });

  it('a click that never crosses the drag threshold still commits the cycle normally', () => {
    const first = square('first', 0, 0, 100, 100);
    const second = square('second', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ zones: [first, second] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');

    tc.pointerDown({ x: 50, y: 50 });
    tc.pointerMove({ x: 51, y: 50 }, false); // gated jitter — never a real drag
    tc.pointerUp();

    expect(tc.selectedId).toBe('first'); // cycle still advanced, since this resolved as a plain click
  });
});

describe('ToolController undo covers rotate and vertex edits too, for every kind', () => {
  it('undoes a rotate-handle drag, restoring the rect\'s original rotation', () => {
    const rect = { id: 'rect1', centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg: 0 };
    const tc = new ToolController(fakeMap({ obstacleRects: [rect] }), () => {});
    tc.selectShape('rect1');

    // Handle sits 30 world units above center at rotationDeg 0 (see ROTATE_HANDLE_DIST).
    tc.pointerDown({ x: 100, y: 70 });
    tc.pointerMove({ x: 130, y: 100 }, true);
    tc.pointerUp();
    expect(rect.rotationDeg).not.toBe(0);

    tc.undo();
    expect(rect.rotationDeg).toBe(0);
    expect(tc.selectedId).toBe('rect1');
  });

  // The handle's position must rotate in the SAME direction as the rect itself (both driven by the
  // same rotationDeg, so they should visually track together) — independently computed here via the
  // exact rotation matrix rectToPolygon uses (x' = x·cos - y·sin, y' = x·sin + y·cos) applied to the
  // handle's local point (0, -30), rather than copy-pasting ToolController's own formula, so this
  // actually catches a mismatch instead of just re-asserting the implementation.
  it('the rotate handle position matches rectToPolygon\'s own rotation direction at rotationDeg 90 and 270', () => {
    const rectAt = (rotationDeg) => ({ id: 'r', centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg });
    const expectedHandle = (rotationDeg) => {
      const rad = (rotationDeg * Math.PI) / 180;
      return { x: 100 + (0 * Math.cos(rad) - -30 * Math.sin(rad)), y: 100 + (0 * Math.sin(rad) + -30 * Math.cos(rad)) };
    };

    for (const rotationDeg of [90, 270]) {
      const rect = rectAt(rotationDeg);
      const tc = new ToolController(fakeMap({ obstacleRects: [rect] }), () => {});
      tc.selectShape('r');

      const handle = expectedHandle(rotationDeg);
      tc.pointerDown(handle);
      tc.pointerMove({ x: handle.x, y: handle.y + 10 }, true);
      tc.pointerUp();

      expect(rect.rotationDeg).not.toBe(rotationDeg); // grabbed and rotated — the handle was exactly there
    }
  });

  it('undoes a vertex drag, restoring the polygon\'s original vertex position', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ zones: [zone] }), () => {});
    tc.selectShape('zone');

    tc.pointerDown({ x: 0, y: 0 }); // lands on the first vertex
    tc.pointerMove({ x: -20, y: -20 }, true);
    tc.pointerUp();
    expect(zone.points[0]).toEqual({ x: -20, y: -20 });

    tc.undo();
    expect(zone.points).toEqual(before);
  });

  it('a rotate-handle grab that never actually rotates anything pushes no undo entry', () => {
    const rect = { id: 'rect1', centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg: 0 };
    const tc = new ToolController(fakeMap({ obstacleRects: [rect] }), () => {});
    tc.selectShape('rect1');

    tc.pointerDown({ x: 100, y: 70 });
    tc.pointerUp(); // no pointerMove at all — grabbed the handle but never dragged it

    tc.undo(); // nothing pushed for this gesture — must not touch the rect, must not throw
    expect(rect.rotationDeg).toBe(0);
  });

  it('a vertex grab that never actually moves the vertex pushes no undo entry', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const before = zone.points.map((p) => ({ ...p }));
    const tc = new ToolController(fakeMap({ zones: [zone] }), () => {});
    tc.selectShape('zone');

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerUp();

    tc.undo();
    expect(zone.points).toEqual(before);
  });

  it('mixes rotate and vertex undo in LIFO order (move+delete LIFO ordering already covered above)', () => {
    const rect = { id: 'rect1', centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg: 0 };
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ obstacleRects: [rect], zones: [zone] }), () => {});

    // 1) Rotate the rect.
    tc.selectShape('rect1');
    tc.pointerDown({ x: 100, y: 70 });
    tc.pointerMove({ x: 130, y: 100 }, true);
    tc.pointerUp();

    // 2) Drag a vertex on the zone.
    tc.selectShape('zone');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: -20, y: -20 }, true);
    tc.pointerUp();

    tc.undo(); // reverts the vertex drag
    expect(zone.points[0]).toEqual({ x: 0, y: 0 });
    expect(rect.rotationDeg).not.toBe(0); // rotate not yet undone

    tc.undo(); // reverts the rotate
    expect(rect.rotationDeg).toBe(0);
  });
});

describe('ToolController.selectShape (layers-list selection)', () => {
  it('selects a shape directly, bypassing hit-testing entirely', () => {
    const zone = square('zone', 500, 500, 600, 600); // nowhere near any click below
    const tc = new ToolController(fakeMap({ zones: [zone] }), () => {});

    tc.selectShape('zone');
    expect(tc.selectedId).toBe('zone');
  });

  it('resets any in-progress cycle/drag/pending-click state', () => {
    const first = square('first', 0, 0, 100, 100);
    const second = square('second', 20, 20, 80, 80);
    const tc = new ToolController(fakeMap({ zones: [first, second] }), () => {});

    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second'); // establishes a cycle at (50,50)
    tc.selectShape('first');

    // A fresh click at the same spot must start the cycle over (topmost again), not continue as if
    // the external selection never happened.
    expect(clickAt(tc, { x: 50, y: 50 })).toBe('second');
  });
});

describe('ToolController keeps every dragged coordinate a whole number', () => {
  // World coordinates come from screenToWorld (screen pixels divided by zoom — see CameraModel), so a
  // drag's mouse positions are routinely fractional. Move-dragging recomputes its target position fresh
  // from the absolute cursor each tick (see _selectPointerMove's own comment) specifically so that
  // rounding it doesn't get stuck: a naive `shape.x = Math.round(shape.x + rawDelta)` applied every
  // tick would re-round away the accumulated fractional part each time, so a drag whose per-tick
  // movement is consistently under half a unit would never move the shape at all. Ten ticks of +0.4
  // each (cumulative +4.0) is exactly that scenario — under the old bug this stays at 0 forever.
  it('many small sub-integer drag ticks still accumulate correctly (no "stuck at zero" rounding bug)', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ colorZones: [zone] }), () => {});

    tc.pointerDown({ x: 50, y: 50 });
    for (let i = 1; i <= 10; i++) {
      tc.pointerMove({ x: 50 + i * 0.4, y: 50 }, true); // cumulative: 0.4, 0.8, ..., 4.0
    }
    tc.pointerUp();

    expect(zone.points[0]).toEqual({ x: 4, y: 0 });
  });

  it('vertex drag rounds a fractional cursor position to the nearest integer', () => {
    const zone = square('zone', 0, 0, 100, 100);
    const tc = new ToolController(fakeMap({ zones: [zone] }), () => {});
    tc.selectShape('zone');

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 10.6, y: 10.4 }, true);
    tc.pointerUp();

    expect(zone.points[0]).toEqual({ x: 11, y: 10 });
  });

  it('rotate drag rounds a fractional angle to the nearest whole degree', () => {
    const rect = { id: 'r', centerX: 100, centerY: 100, width: 40, height: 40, rotationDeg: 0 };
    const tc = new ToolController(fakeMap({ obstacleRects: [rect] }), () => {});
    tc.selectShape('r');

    tc.pointerDown({ x: 100, y: 70 }); // the handle's position at rotationDeg 0
    tc.pointerMove({ x: 110, y: 105 }, true); // atan2(5,10)+90 ≈ 116.565°
    tc.pointerUp();

    expect(Number.isInteger(rect.rotationDeg)).toBe(true);
    expect(rect.rotationDeg).toBe(117);
  });

  it('freeform polygon/zone drafting rounds each clicked vertex immediately', () => {
    // Real MapModel here (not the fakeMap stand-in) — this exercises the polygon/rect tools' own
    // map.addPolygon/addRect calls, which fakeMap doesn't implement.
    const tc = new ToolController(new MapModel(), () => {});
    tc.setTool('polygon');

    tc.pointerDown({ x: 0.3, y: 0.7 });
    tc.pointerDown({ x: 10.6, y: 0.4 });
    tc.pointerDown({ x: 5.5, y: 10.5 });
    tc.doubleClick();

    expect(tc.map.obstaclePolygons[0].points).toEqual([{ x: 0, y: 1 }, { x: 11, y: 0 }, { x: 6, y: 11 }]);
  });

  it('the rect tool rounds a fractional drag-out into an integer-positioned rect', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.setTool('rect');

    tc.pointerDown({ x: 0.4, y: 0.4 });
    tc.pointerMove({ x: 20.6, y: 10.6 });
    tc.pointerUp();

    const rect = tc.map.obstacleRects[0];
    expect(Number.isInteger(rect.centerX)).toBe(true);
    expect(Number.isInteger(rect.centerY)).toBe(true);
    expect(Number.isInteger(rect.width)).toBe(true);
    expect(Number.isInteger(rect.height)).toBe(true);
  });
});

describe('ToolController road tool (Part 1: hand-drawn decorative road)', () => {
  it('requires at least 2 points to close, unlike polygon/zone which need 3', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.setTool('road');
    tc.pointerDown({ x: 0, y: 0 });
    tc.doubleClick(); // only 1 point — must not commit
    expect(tc.map.colorZones).toHaveLength(0);

    tc.setTool('road');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 100, y: 0 });
    tc.doubleClick(); // 2 points — a valid open path, commits
    expect(tc.map.colorZones).toHaveLength(1);
  });

  it('Enter (keyDown) closes a road the same way doubleClick does', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.setTool('road');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 100, y: 0 });
    tc.keyDown('Enter');
    expect(tc.map.colorZones).toHaveLength(1);
  });

  it('generates a strip polygon from the drafted path at the pending width/color, distinguishable from a colorZone via kindOf', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.setPendingRoadWidth(30);
    tc.setPendingColor('#123456');
    tc.setTool('road');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 100, y: 0 });
    tc.doubleClick();

    const road = tc.map.colorZones[0];
    expect(road.road.width).toBe(30);
    expect(road.road.path).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
    expect(road.color).toBe('#123456');
    expect(road.points.length).toBeGreaterThan(0);
    expect(tc.map.kindOf(road.id)).toBe('road');
  });

  it('a road vertex is draggable and undoable, like any other multi-point shape', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.setTool('road');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 100, y: 0 });
    tc.doubleClick();
    const road = tc.map.colorZones[0];
    tc.setTool('select');
    tc.selectShape(road.id);

    const vertex = { ...road.points[0] };
    tc.pointerDown(vertex);
    tc.pointerMove({ x: vertex.x + 10, y: vertex.y + 10 }, true);
    tc.pointerUp();
    expect(road.points[0]).not.toEqual(vertex);

    tc.undo();
    expect(road.points[0]).toEqual(vertex);
  });

  it('moving a road translates both the drawn strip AND its stored centerline path together', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.setTool('road');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 100, y: 0 });
    tc.doubleClick();
    const road = map.colorZones[0];
    tc.setTool('select');
    tc.selectShape(road.id);

    // (50,0) is on the strip's own centerline, far from every generated vertex (which cluster near
    // the two ends/caps) — a move-drag, not a vertex-drag.
    tc.pointerDown({ x: 50, y: 0 });
    tc.pointerMove({ x: 60, y: 10 }, true);
    tc.pointerUp();

    expect(road.road.path).toEqual([{ x: 10, y: 10 }, { x: 110, y: 10 }]);
  });
});

describe('ToolController group move/undo (Part 2: generic shape-grouping primitive)', () => {
  it('dragging one member of a group moves every member by the same delta', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 100, centerY: 100, width: 10, height: 10 });
    map.addGroup('G', [a.id, b.id]);
    const tc = new ToolController(map, () => {});

    tc.pointerDown({ x: 0, y: 0 }); // lands inside rect a
    tc.pointerMove({ x: 20, y: 15 }, true);
    tc.pointerUp();

    expect(a).toMatchObject({ centerX: 20, centerY: 15 });
    expect(b).toMatchObject({ centerX: 120, centerY: 115 }); // moved by the same (20,15) delta
  });

  it('undo() undoes the WHOLE group move in one call, not just the dragged member', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 100, centerY: 100, width: 10, height: 10 });
    map.addGroup('G', [a.id, b.id]);
    const tc = new ToolController(map, () => {});

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 15 }, true);
    tc.pointerUp();

    tc.undo();
    expect(a).toMatchObject({ centerX: 0, centerY: 0 });
    expect(b).toMatchObject({ centerX: 100, centerY: 100 });
  });

  it('a group move works across mixed kinds (rect + grid), each translated its own way', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const grid = map.addGrid({ centerX: 200, centerY: 200, width: 50, height: 50 }, 50);
    map.addGroup('G', [rect.id, grid.id]);
    const tc = new ToolController(map, () => {});

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 5, y: 5 }, true);
    tc.pointerUp();

    expect(rect).toMatchObject({ centerX: 5, centerY: 5 });
    expect(grid).toMatchObject({ centerX: 205, centerY: 205 });
  });

  it('a shape with no group only ever moves itself', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const tc = new ToolController(map, () => {});

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 15 }, true);
    tc.pointerUp();
    expect(a).toMatchObject({ centerX: 20, centerY: 15 });
  });

  it('deleteGroup removes every member shape as one undoable step', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addGrid({ centerX: 100, centerY: 100, width: 50, height: 50 }, 50);
    const group = map.addGroup('City', [a.id, b.id]);
    const tc = new ToolController(map, () => {});

    tc.deleteGroup(group.id);
    expect(map.obstacleRects).toHaveLength(0);
    expect(map.grids).toHaveLength(0);
    expect(map.groups).toHaveLength(0);

    tc.undo();
    expect(map.obstacleRects.map((r) => r.id)).toEqual([a.id]);
    expect(map.grids.map((g) => g.id)).toEqual([b.id]);
    expect(map.groups).toHaveLength(1);
    expect([...map.groups[0].memberIds].sort()).toEqual([a.id, b.id].sort());
  });

  it('deleteGroup on an unknown id is a no-op, not a throw', () => {
    const tc = new ToolController(new MapModel(), () => {});
    expect(() => tc.deleteGroup('missing')).not.toThrow();
  });

  it('Delete key on a selected group (not just a selected member) deletes the whole group, undoably', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addGrid({ centerX: 100, centerY: 100, width: 50, height: 50 }, 50);
    const group = map.addGroup('City', [a.id, b.id]);
    const tc = new ToolController(map, () => {});
    tc.selectShape(group.id); // e.g. a City tree node selected, not one of its member shapes

    tc.keyDown('Delete');
    expect(map.obstacleRects).toHaveLength(0);
    expect(map.grids).toHaveLength(0);
    expect(map.groups).toHaveLength(0);
    expect(tc.selectedId).toBeNull();

    tc.undo();
    expect(map.groups).toHaveLength(1);
    expect([...map.groups[0].memberIds].sort()).toEqual([a.id, b.id].sort());
  });
});

describe('ToolController canEditLocation gating (Part 4: Location tab gated + clipped by active location)', () => {
  it('with no canEditLocation injected, every gated path is unrestricted (every pre-existing test\'s assumption)', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.setTool('rect');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 20 });
    tc.pointerUp();
    expect(map.obstacleRects).toHaveLength(1);
  });

  it('setView refuses to switch into gameplay when canEditLocation() reports no active location', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.setView('locations'); // starts allowed (no predicate gates this view at all)
    expect(tc.view).toBe('locations');

    tc.canEditLocation = () => false; // simulates LocationsController.canEdit() with no active location
    tc.setView('gameplay');
    expect(tc.view).toBe('locations'); // unchanged — blocked

    tc.canEditLocation = () => true;
    tc.setView('gameplay');
    expect(tc.view).toBe('gameplay'); // now allowed
  });

  it('setView never gates switching into "locations" itself — the escape hatch to go fix the assignment', () => {
    const tc = new ToolController(new MapModel(), () => {});
    tc.canEditLocation = () => false;
    tc.setView('locations');
    expect(tc.view).toBe('locations');
  });

  it('a rect/grid placement is gated by point-containment on its CENTER, not full-shape containment', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.canEditLocation = (pt) => pt === undefined || pt.x < 50; // "allowed" region is x < 50

    tc.setTool('rect');
    tc.pointerDown({ x: 100, y: 100 });
    tc.pointerMove({ x: 120, y: 120 }); // center (110,110) — outside
    tc.pointerUp();
    expect(map.obstacleRects).toHaveLength(0);

    tc.setTool('rect');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 20 }); // center (10,10) — inside
    tc.pointerUp();
    expect(map.obstacleRects).toHaveLength(1);

    tc.setTool('grid');
    tc.pointerDown({ x: 100, y: 100 });
    tc.pointerMove({ x: 200, y: 200 }); // center (150,150) — outside
    tc.pointerUp();
    expect(map.grids).toHaveLength(0);
  });

  it('_placePoint no-ops outside the allowed region', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.canEditLocation = (pt) => pt === undefined || pt.x < 50;

    tc.setTool('point');
    tc.pointerDown({ x: 100, y: 100 });
    expect(map.points).toHaveLength(0);
    tc.pointerDown({ x: 0, y: 0 });
    expect(map.points).toHaveLength(1);
  });

  it('_closePolygon (zone/polygon/color-zone/road) is gated by the draft\'s own centroid', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.canEditLocation = (pt) => pt === undefined || pt.x < 50;

    tc.setTool('zone');
    tc.pointerDown({ x: 100, y: 100 });
    tc.pointerDown({ x: 110, y: 100 });
    tc.pointerDown({ x: 110, y: 110 });
    tc.doubleClick();
    expect(map.zones).toHaveLength(0); // centroid ~(106,103) — outside

    tc.setTool('zone');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 10, y: 0 });
    tc.pointerDown({ x: 10, y: 10 });
    tc.doubleClick();
    expect(map.zones).toHaveLength(1); // centroid ~(6.7,3.3) — inside
  });

  it('_paintGridWall no-ops outside the allowed region', () => {
    const map = new MapModel();
    map.addGrid({ centerX: 100, centerY: 100, width: 100, height: 100 }, 50); // spans x:[50,150] — partly outside
    const tc = new ToolController(map, () => {});
    tc.canEditLocation = (pt) => pt === undefined || pt.x < 100;

    tc.setTool('grid-wall');
    tc.pointerDown({ x: 140, y: 100 }); // outside the allowed region
    expect(map.grids[0].walls.some(Boolean)).toBe(false);

    tc.pointerDown({ x: 60, y: 100 }); // inside
    expect(map.grids[0].walls.some(Boolean)).toBe(true);
  });

  it('the empty-overlap case (an active location exists, but no point is ever inside its bounds) leaves tabs switchable while every placement still silently no-ops', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    // Simulates LocationsController.canEditAt when the active location has cells assigned but a given
    // point never falls inside any of them: an active location DOES exist (no-arg call succeeds), but
    // no point ever passes the per-point check.
    tc.canEditLocation = (pt) => pt === undefined;

    tc.setView('gameplay');
    expect(tc.view).toBe('gameplay'); // not hard-locked

    tc.setTool('rect');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 20 });
    tc.pointerUp();
    expect(map.obstacleRects).toHaveLength(0); // every placement still no-ops
  });

  it('grandfathers pre-existing out-of-bounds shapes: select/move/vertex-drag/delete all still work, never frozen', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 1000, centerY: 1000, width: 10, height: 10 }); // already outside
    const zone = map.addZone([{ x: 900, y: 900 }, { x: 910, y: 900 }, { x: 910, y: 910 }], 'Z', 'Generic');
    const tc = new ToolController(map, () => {});
    tc.canEditLocation = (pt) => pt === undefined || pt.x < 50; // allowed region excludes both shapes

    // Selecting is never gated.
    tc.pointerDown({ x: 1000, y: 1000 });
    expect(tc.selectedId).toBe(rect.id);
    tc.pointerUp();

    // Moving it — even to another point still outside — must not be frozen.
    tc.pointerDown({ x: 1000, y: 1000 });
    tc.pointerMove({ x: 1020, y: 1010 }, true);
    tc.pointerUp();
    expect(rect).toMatchObject({ centerX: 1020, centerY: 1010 });

    // Vertex-dragging an out-of-bounds zone likewise stays free.
    tc.selectShape(zone.id);
    tc.pointerDown({ x: 900, y: 900 }); // zone's first vertex
    tc.pointerMove({ x: 950, y: 950 }, true);
    tc.pointerUp();
    expect(zone.points[0]).toEqual({ x: 950, y: 950 });

    // Deleting a grandfathered shape is never blocked either.
    tc.keyDown('Delete');
    expect(map.zones).toHaveLength(0);
  });

  it('an in-bounds shape cannot be dragged out of bounds — only the destination is gated, never the starting shape', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 }); // starts inside
    const tc = new ToolController(map, () => {});
    tc.canEditLocation = (pt) => pt === undefined || pt.x < 50;

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 200, y: 0 }, true); // would take it to x=200 — outside
    tc.pointerUp();
    expect(rect).toMatchObject({ centerX: 0, centerY: 0 }); // refused, stayed put
  });
});

describe('ToolController.canEditLocation reused for city-generation-target gating', () => {
  // Every placement/commit path in this class (and, historically, the now-retired city-generation modal
  // — see InspectorView._renderCityForm for its Round 2 replacement) reuses this SAME injected predicate
  // (via `tools.canEditLocation`) to check "is this point inside the active location's bounds", rather
  // than maintaining a second copy of that check — this exercises the hook's own contract directly,
  // independent of any specific tool/draft state.
  it('answers the injected predicate for an arbitrary query point', () => {
    const tc = new ToolController(new MapModel(), () => {});
    let queried = null;
    tc.canEditLocation = (pt) => {
      queried = pt;
      return pt.x === 42;
    };

    expect(tc.canEditLocation({ x: 42, y: 7 })).toBe(true);
    expect(queried).toEqual({ x: 42, y: 7 });
    expect(tc.canEditLocation({ x: 0, y: 0 })).toBe(false);
  });
});

describe('ToolController object cell-membership (cellIndexAtLocation -> cellIndex, follow-up round to Part 4)', () => {
  it('with no cellIndexAtLocation injected, nothing ever gets a cellIndex field (every pre-existing test\'s assumption)', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});

    tc.setTool('rect');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 20 });
    tc.pointerUp();

    expect(map.obstacleRects[0]).not.toHaveProperty('cellIndex');
  });

  it('stamps cellIndex on a placed rect from the injected hook, keyed off the rect\'s own center', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    let queried = null;
    tc.cellIndexAtLocation = (pt) => {
      queried = pt;
      return 3;
    };

    tc.setTool('rect');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 20, y: 20 });
    tc.pointerUp();

    expect(map.obstacleRects[0].cellIndex).toBe(3);
    expect(queried).toEqual({ x: 10, y: 10 }); // the rect's own center
  });

  it('stamps cellIndex on a placed grid from the injected hook', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = () => 5;

    tc.setTool('grid');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 100, y: 100 });
    tc.pointerUp();

    expect(map.grids[0].cellIndex).toBe(5);
  });

  it('stamps cellIndex on a placed point from the injected hook', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = () => 8;

    tc.setTool('point');
    tc.pointerDown({ x: 5, y: 5 });

    expect(map.points[0].cellIndex).toBe(8);
  });

  it('stamps cellIndex on a placed polygon and zone (via _closePolygon), keyed off the draft\'s centroid', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = () => 2;

    tc.setTool('polygon');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 10, y: 0 });
    tc.pointerDown({ x: 10, y: 10 });
    tc.doubleClick();
    expect(map.obstaclePolygons[0].cellIndex).toBe(2);

    tc.setTool('zone');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 10, y: 0 });
    tc.pointerDown({ x: 10, y: 10 });
    tc.doubleClick();
    expect(map.zones[0].cellIndex).toBe(2);
  });

  // Round 3: colorZone/road (and bakedObstacle, tested separately below) are now Gameplay-tab kinds
  // too, since the old separate Visual tab folded into Gameplay — they get the exact same cellIndex
  // stamping every other Gameplay kind above does, keyed off the draft's centroid same as polygon/zone.
  it('stamps cellIndex on a color-zone or road placement, same as every other Gameplay kind', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = () => 2;

    tc.setTool('color-zone');
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 10, y: 0 });
    tc.pointerDown({ x: 10, y: 10 });
    tc.doubleClick();
    expect(map.colorZones[0].cellIndex).toBe(2);

    tc.setTool('road');
    tc.pointerDown({ x: 20, y: 20 });
    tc.pointerDown({ x: 30, y: 20 });
    tc.doubleClick();
    expect(map.colorZones[1].cellIndex).toBe(2);
  });

  it('recomputes cellIndex when a completed move drags a colorZone across a cell boundary, same as any other kind', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.setTool('color-zone');
    // A large triangle — big enough that an interior point can sit well clear of every vertex's own
    // HANDLE_HIT_TOLERANCE, so the drag below lands as a plain "move", not a vertex-drag.
    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerDown({ x: 200, y: 0 });
    tc.pointerDown({ x: 200, y: 200 });
    tc.doubleClick();
    const zone = map.colorZones[0];

    tc.cellIndexAtLocation = (pt) => (pt.x < 250 ? 1 : 2);
    tc.setTool('select');
    tc.selectShape(zone.id);
    tc.pointerDown({ x: 100, y: 20 }); // well inside the triangle, far from every vertex
    // The recompute keys off the shape's own reference point (its first vertex, at (0,0) — see
    // _referencePoint) translated by the SAME net delta the cursor traveled, not off the cursor's own
    // final position — this net delta (+300 in x) carries (0,0) past the x=250 boundary.
    tc.pointerMove({ x: 400, y: 20 }, true);
    tc.pointerUp();

    expect(zone.cellIndex).toBe(2);
  });

  it('omits cellIndex entirely (never writes null) when the hook reports no containing cell', () => {
    const map = new MapModel();
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = () => null;

    tc.setTool('point');
    tc.pointerDown({ x: 5, y: 5 });

    expect(map.points[0]).not.toHaveProperty('cellIndex');
  });

  it('recomputes cellIndex when a completed move drags the shape across a cell boundary', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = (pt) => (pt.x < 50 ? 1 : 2); // two "cells" split at x=50

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 5, y: 0 }, true); // still x<50 — stays cell 1
    tc.pointerUp();
    expect(rect.cellIndex).toBe(1);

    tc.pointerDown({ x: 5, y: 0 });
    tc.pointerMove({ x: 100, y: 0 }, true); // crosses into x>=50 — now cell 2
    tc.pointerUp();
    expect(rect.cellIndex).toBe(2);
  });

  it('clears a stale cellIndex when a move drags the shape out of every assigned cell', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = (pt) => (pt.x < 50 ? 1 : null);

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 5, y: 0 }, true);
    tc.pointerUp();
    expect(rect.cellIndex).toBe(1);

    tc.pointerDown({ x: 5, y: 0 });
    tc.pointerMove({ x: 100, y: 0 }, true); // out of the only "cell" entirely
    tc.pointerUp();
    expect(rect).not.toHaveProperty('cellIndex');
  });

  it('a plain click that never becomes a real drag does not touch cellIndex', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    rect.cellIndex = 1;
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = () => 99; // would be a very obviously wrong recompute if this ran

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 1, y: 0 }, false); // dragConfirmed=false — a click, not a drag
    tc.pointerUp();

    expect(rect.cellIndex).toBe(1);
  });

  it('recomputes cellIndex per-member (not just copying the dragged shape\'s result) for a group move', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 45, centerY: 0, width: 10, height: 10 });
    map.addGroup('G', [a.id, b.id]);
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = (pt) => (pt.x < 50 ? 1 : 2);

    // Drag a (grabbed at its own center) by +10: a ends at x=10 — still cell 1; b, dragged along by the
    // SAME delta, ends at x=55 — cell 2. A buggy "just copy the dragged shape's own cellIndex onto every
    // member" implementation would wrongly leave b at cell 1 too; a correct per-member recompute must not.
    tc.pointerDown({ x: 0, y: 0 }); // lands inside a
    tc.pointerMove({ x: 10, y: 0 }, true);
    tc.pointerUp();

    expect(a.cellIndex).toBe(1);
    expect(b.cellIndex).toBe(2);
  });

  it('undo of a move does not itself recompute cellIndex — a known, accepted Round 1 scope cut', () => {
    const map = new MapModel();
    const rect = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const tc = new ToolController(map, () => {});
    tc.cellIndexAtLocation = (pt) => (pt.x < 50 ? 1 : 2);

    tc.pointerDown({ x: 0, y: 0 });
    tc.pointerMove({ x: 100, y: 0 }, true); // -> cell 2
    tc.pointerUp();
    expect(rect.cellIndex).toBe(2);

    tc.undo(); // position reverts to centerX 0...
    expect(rect.centerX).toBe(0);
    expect(rect.cellIndex).toBe(2); // ...but cellIndex is left as whatever the last recompute set it to
  });
});
