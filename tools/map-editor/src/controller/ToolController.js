import { pointInPolygon, pointInPolygonWithHoles, distancePointToSegment, rectToPolygon, gridDimensions, worldToGridCell, roundPoint } from '../navmesh/geometry.js';
import { KIND_TO_ARRAY, groundPaintOrder } from '../model/MapModel.js';
import { decorFootprintPolygon } from '../navmesh/decorFootprint.js';
import { snapshotGroupMembers, restoreGroupSnapshot } from '../model/groupSnapshot.js';

const DEFAULT_GRID_CELL_SIZE = 50;

const ROTATE_HANDLE_DIST = 30; // world units above rect center

// A point marker/rotate/vertex handle has no area of its own, so hitting one needs some tolerance —
// unlike the area-based shapes below (rects, polygons, colorZones, bakedObstacles), which are always
// hit-tested with plain exact-point-in-polygon math, zero tolerance. This is the tolerance AT ZOOM 1;
// every call site below divides it by the current zoom before using it. That's still needed here
// (unlike the click-vs-drag gate, which is correctly zoom-independent in InputController) because the
// markers/handles this guards are themselves drawn at a constant SCREEN-pixel size regardless of zoom
// (see CanvasView's `5 / camera.zoom` marker radius) — the click tolerance has to scale the same way
// to keep matching what's actually drawn, or it silently drifts out of sync with it at any zoom other
// than 1.0 (barely clickable zoomed out, trivially oversized zoomed in).
const HANDLE_HIT_TOLERANCE = 6;

const UNDO_STACK_LIMIT = 50;

const DEFAULT_ROAD_WIDTH = 40;
const DEFAULT_ROAD_COLOR = '#8a8a8a';

/**
 * Active-tool state machine: select/rect/polygon/zone/color-zone. Mutates MapModel directly;
 * exposes `draft` (in-progress shape) and `selectedId` for the view to render. Coordinates are
 * always world-space — InputController is responsible for screen->world conversion via CameraModel.
 * `view` ('gameplay'|'locations') scopes what `select` can hit-test — kept as these two raw string
 * values (not renamed to match the current "World"/"Location" tab labels — see index.html/
 * EditorController) since they're pattern-matched as raw strings all over this codebase and every
 * test file; only the DISPLAY labels/tab order changed, not these values (Round 3's tab-consolidation
 * — the old third 'visual' view has been retired entirely, its content folded into 'gameplay', see
 * _hitStack/_isGameplayCellKind below). Locations has nothing of MapModel's to select at all — a click
 * there is instead routed straight to `onLocationsClick` (see LocationsController's click-to-paint).
 */
export class ToolController {
  constructor(mapModel, onChange) {
    this.map = mapModel;
    this.onChange = onChange ?? (() => {});
    this.tool = 'select';
    this.view = 'gameplay';
    this.selectedId = null;
    this.draft = null; // { type: 'rect'|'polygon'|'zone'|'color-zone'|'grid', ... } while drawing
    this._drag = null; // internal drag state for select tool
    this._paintingWall = false; // true while a grid-wall drag-paint is in progress
    this._pendingGridCellSize = DEFAULT_GRID_CELL_SIZE;
    this._clickCycle = null; // { ids, index } — see _commitClick, shared by both views now
    this._pendingClick = null; // { hits } captured at pointerDown, resolved at pointerUp — see _commitClick
    this._undoStack = []; // { type: 'move'|'delete', ... } — see undo(), most-recent last
    this._pendingRoadWidth = DEFAULT_ROAD_WIDTH;
    // Locations tab has nothing of MapModel's to select/drag at all — a plain click there is instead
    // routed straight to LocationsController's own click-to-paint handling (see pointerDown, and see
    // EditorController, which wires this). Kept as an optional hook rather than a hard dependency so
    // ToolController stays usable/testable without a LocationsController at all (e.g. every existing
    // Gameplay/Visual test in tests/ToolController.test.js never touches this).
    this.onLocationsClick = null;
    // Gameplay/Visual tabs are gated + clipped by the active Locations-tab location (see Part 4 of the
    // map-editor city-generation brief) — an optional hook, same idiom as onLocationsClick above, wired
    // by EditorController to LocationsController.canEditAt. `canEditLocation()` (no args) answers "is
    // editing possible at all right now" (used by setView's tab-switch guard below);
    // `canEditLocation(pt)` answers "is this specific point inside the active location's bounds" (used
    // by every placement/commit path's _canEditAt call below). Left null by every test/caller that
    // never sets it up — see _canEditAt, which treats a missing predicate as "no restriction", so every
    // pre-existing test (and the Locations view itself, which never reaches these gated paths at all)
    // is completely unaffected.
    this.canEditLocation = null;
    // Optional hook (same idiom as canEditLocation/onLocationsClick above), wired by EditorController
    // to LocationsController.cellIndexAt — reports which of the active location's own assigned Voronoi
    // cells (if any) contains a given point, for stamping onto a newly created/moved Gameplay shape as
    // `cellIndex` (see MapModel's rect/polygon/grid/zone/point kinds, and _stampCellIndex below). Left
    // null by every test/caller that never sets it up, same "no restriction/no info available" default
    // canEditLocation already follows — see _cellIndexAt.
    this.cellIndexAtLocation = null;
    // Optional hook, wired by EditorController: the decor registry's id -> type table (DecorRegistry.decorTypes), or null when it is not loaded. A decor object is hit
    // on its foot marker and, when the table is there, anywhere inside its footprint (see _hitStack); without it only the marker counts. Decor is point-like: it
    // moves, deletes and undoes like a point, but is not stamped with a cellIndex (its map entry has no such field).
    this.decorTypes = null;
  }

  setTool(tool) {
    this.tool = tool;
    this.draft = null;
    this._drag = null;
    this._paintingWall = false;
    this._clickCycle = null;
    this._pendingClick = null;
    if (tool !== 'select') this.selectedId = null;
  }

  setPendingGridCellSize(cellSize) {
    this._pendingGridCellSize = cellSize > 0 ? cellSize : DEFAULT_GRID_CELL_SIZE;
  }

  setPendingRoadWidth(width) {
    this._pendingRoadWidth = width > 0 ? width : DEFAULT_ROAD_WIDTH;
  }

  // Defense in depth alongside ToolbarView disabling the #tab-gameplay button (see Part 4 of the
  // map-editor city-generation brief): refuses to switch into Gameplay at all when `canEditLocation`
  // is injected and reports no active location, so even a caller that bypasses the (disabled) toolbar
  // button can't land ToolController in a view it has no business editing.
  setView(view) {
    if (view === 'gameplay' && this.canEditLocation && !this.canEditLocation()) return;
    this.view = view;
    this.setTool('select'); // also clears _clickCycle/_pendingClick
  }

  setPendingZoneInfo(name, kind) {
    this._pendingZone = { name, kind };
  }

  setPendingPointInfo(name, kind) {
    this._pendingPoint = { name, kind };
  }

  setPendingColor(color) {
    this._pendingColor = color;
  }

  // zoom: the camera's current zoom (see CameraModel) — only used to scale HANDLE_HIT_TOLERANCE for
  // point-marker/vertex/rotate-handle hit-testing (see _selectPointerDown/_hitStack); every other tool
  // ignores it. modifiers: `{shiftKey, ctrlKey}` off the originating DOM event (see InputController) —
  // forwarded verbatim to onLocationsClick for LocationsController's click-to-select (see
  // LocationsController.selectCell); every other tool ignores it too.
  pointerDown(pt, zoom = 1, modifiers = {}) {
    if (this.view === 'locations') {
      this.onLocationsClick?.(pt, modifiers);
      return;
    }
    if (this.tool === 'select') this._selectPointerDown(pt, zoom);
    else if (this.tool === 'rect') this.draft = { type: 'rect', start: roundPoint(pt), end: roundPoint(pt) };
    else if (this.tool === 'grid') this.draft = { type: 'grid', start: roundPoint(pt), end: roundPoint(pt) };
    else if (this.tool === 'polygon' || this.tool === 'zone' || this.tool === 'color-zone' || this.tool === 'road') this._polyPointerDown(pt);
    else if (this.tool === 'point') this._placePoint(pt);
    else if (this.tool === 'grid-wall') {
      this._paintingWall = true;
      this._paintGridWall(pt, true);
    }
  }

  // dragConfirmed: whether the pointer has traveled past InputController's screen-pixel click/drag
  // threshold since mousedown — see InputController's CLICK_DRAG_THRESHOLD_PX. Only _selectPointerMove's
  // 'move' mode cares; every other tool ignores it and behaves exactly as before.
  pointerMove(pt, dragConfirmed = true) {
    if (this.tool === 'select' && this._drag) this._selectPointerMove(pt, dragConfirmed);
    else if ((this.tool === 'rect' || this.tool === 'grid') && this.draft) this.draft.end = roundPoint(pt);
    else if ((this.tool === 'polygon' || this.tool === 'zone' || this.tool === 'color-zone' || this.tool === 'road') && this.draft) this.draft.cursor = roundPoint(pt);
    else if (this.tool === 'grid-wall' && this._paintingWall) this._paintGridWall(pt, false);
  }

  pointerUp() {
    if (this.tool === 'rect' && this.draft) {
      const { start, end } = this.draft;
      const width = Math.abs(end.x - start.x);
      const height = Math.abs(end.y - start.y);
      const centerX = (start.x + end.x) / 2;
      const centerY = (start.y + end.y) / 2;
      if (width > 2 && height > 2 && this._canEditAt({ x: centerX, y: centerY })) {
        const shape = this.map.addRect({ centerX, centerY, width, height });
        this._stampCellIndex(shape, { x: centerX, y: centerY });
        this.onChange();
      }
      this.draft = null;
    }
    if (this.tool === 'grid' && this.draft) {
      const { start, end } = this.draft;
      const width = Math.abs(end.x - start.x);
      const height = Math.abs(end.y - start.y);
      const centerX = (start.x + end.x) / 2;
      const centerY = (start.y + end.y) / 2;
      if (width > this._pendingGridCellSize / 2 && height > this._pendingGridCellSize / 2 && this._canEditAt({ x: centerX, y: centerY })) {
        const shape = this.map.addGrid({ centerX, centerY, width, height }, this._pendingGridCellSize);
        this._stampCellIndex(shape, { x: centerX, y: centerY });
        this.onChange();
      }
      this.draft = null;
    }
    if (this.tool === 'select') {
      const drag = this._drag;
      // _pushDragUndo returns true only if the drag actually mutated something (and pushed an undo
      // entry for it) — a plain click that got gated out (or grabbed a rotate/vertex handle but never
      // actually moved it) never touched the map, so it falls through to the click/cycle commit below
      // exactly like a gesture that never armed a drag at all.
      const wasRealDrag = drag && this._pushDragUndo(drag);
      if (!wasRealDrag && this._pendingClick) {
        // The selection/cycle decision itself is made HERE, not at pointerDown — see _selectPointerDown's
        // comment. A gesture that turned into a real drag must not touch it at all: dragging the
        // currently-selected shape (even one reached by cycling to a non-topmost item) must just move
        // it, never advance the cycle to something else out from under the drag.
        this._commitClick(this._pendingClick);
      }
      this._pendingClick = null;
      this._drag = null;
    }
    if (this.tool === 'grid-wall') this._paintingWall = false;
  }

  // ---- undo ----

  _pushUndo(entry) {
    this._undoStack.push(entry);
    if (this._undoStack.length > UNDO_STACK_LIMIT) this._undoStack.shift();
  }

  // Discards all undo history — call when the map itself is swapped out (loading a different file),
  // since an undo entry from before that point refers to shapes/ids that no longer make sense to
  // restore into the newly-loaded map.
  clearUndo() {
    this._undoStack = [];
  }

  // Every select-tool drag mode (move/rotate/vertex) is undoable, for every kind — moving/deleting a
  // rect is no more or less undoable than reshaping a colorZone's vertex or a zone's. Returns true iff
  // `drag` actually changed something and got an undo entry pushed for it, so pointerUp knows whether
  // to skip the click/cycle commit (see there).
  _pushDragUndo(drag) {
    if (drag.mode === 'move') {
      if (!drag.dxTotal && !drag.dyTotal) return false;
      // `memberIds` (only present when the dragged shape belonged to a group — see
      // _selectPointerDown/_selectPointerMove) makes this ONE undo entry cover every member's move,
      // not one entry per member — see undo()'s 'move' branch, which iterates it.
      const entry = { type: 'move', id: drag.id, dx: drag.dxTotal, dy: drag.dyTotal };
      if (drag.memberIds) entry.memberIds = drag.memberIds;
      this._pushUndo(entry);
      this._recomputeCellIndexForMove(drag);
      return true;
    }
    if (drag.mode === 'rotate') {
      const shape = this.map.findById(drag.id);
      if (!shape || shape.rotationDeg === drag.before) return false;
      this._pushUndo({ type: 'rotate', id: drag.id, before: drag.before });
      return true;
    }
    if (drag.mode === 'vertex') {
      const shape = this.map.findById(drag.id);
      const current = shape?.points[drag.vertexIndex];
      if (!current || (current.x === drag.before.x && current.y === drag.before.y)) return false;
      this._pushUndo({ type: 'vertex', id: drag.id, vertexIndex: drag.vertexIndex, before: drag.before });
      return true;
    }
    return false;
  }

  // Covers every select-tool mutation — move, rotate, vertex-edit, and delete — for every kind in
  // both views. Draft shapes still being drawn aren't undoable; Escape already cancels an in-progress
  // draft, which covers the equivalent "undo this" moment for those.
  undo() {
    const entry = this._undoStack.pop();
    if (!entry) return;
    if (entry.type === 'move') {
      // `memberIds` (a group move — see _pushDragUndo) undoes every member in one call; a plain
      // single-shape move just has `[entry.id]` as its one-element equivalent. Kind is looked up fresh
      // per id rather than stored on the entry, since a group's members can be a mix of kinds.
      const ids = entry.memberIds ?? [entry.id];
      for (const id of ids) {
        const shape = this.map.findById(id);
        if (shape) this._translateShape(shape, this.map.kindOf(id), -entry.dx, -entry.dy);
      }
      this.selectedId = entry.id;
    } else if (entry.type === 'rotate') {
      const shape = this.map.findById(entry.id);
      if (shape) shape.rotationDeg = entry.before;
      this.selectedId = entry.id;
    } else if (entry.type === 'vertex') {
      const shape = this.map.findById(entry.id);
      if (shape) shape.points[entry.vertexIndex] = entry.before;
      this.selectedId = entry.id;
    } else if (entry.type === 'delete') {
      this.map[entry.arrayName].splice(entry.index, 0, entry.shape);
      this.selectedId = entry.shape.id;
    } else if (entry.type === 'deleteGroup') {
      // See groupSnapshot.js's restoreGroupSnapshot — shared with LocationsController.regenerateCity's
      // own undo, which needs the identical restore operation.
      const memberIds = restoreGroupSnapshot(this.map, entry);
      this.selectedId = memberIds[0] ?? null;
    }
    this._drag = null;
    this._pendingClick = null;
    this._clickCycle = null;
    this.onChange();
  }

  // ---- grid wall painting ----

  // First cell touched by a drag decides the stroke's value (paint if it was floor, erase if it was
  // already wall) — every other cell the drag passes over this same gesture gets set to that same
  // value, so dragging across a mix of floor/wall cells doesn't just toggle each one individually
  // (which would leave a streaky, hard-to-predict result). Only the topmost grid under the cursor is
  // affected, same "topmost wins" z-order rule _hitStack uses elsewhere.
  _paintGridWall(pt, isStart) {
    if (!this._canEditAt(pt)) return;
    for (let i = this.map.grids.length - 1; i >= 0; i--) {
      const grid = this.map.grids[i];
      const cell = worldToGridCell(grid, pt);
      if (!cell) continue;
      const { cols } = gridDimensions(grid);
      const idx = cell.row * cols + cell.col;
      if (isStart) this._paintValue = !grid.walls[idx];
      if (grid.walls[idx] !== this._paintValue) {
        grid.walls[idx] = this._paintValue;
        this.onChange();
      }
      return;
    }
  }

  doubleClick() {
    this._closePolygon();
  }

  keyDown(key) {
    if (key === 'Enter') this._closePolygon();
    if (key === 'Escape') this.draft = null;
    if (key === 'Delete' || key === 'Backspace') {
      if (this.selectedId) {
        // selectedId can now address a whole group (e.g. a City tree node — see deleteGroup's own
        // comment), not just an ordinary shape — route there instead of the plain single-shape path,
        // same "delete what's actually selected" behavior a user would expect from the Delete key
        // regardless of which tree row put them here.
        if (this.map.groups?.some((g) => g.id === this.selectedId)) this.deleteGroup(this.selectedId);
        else {
          this._pushDeleteUndo(this.selectedId);
          this.map.removeById(this.selectedId);
          this.selectedId = null;
          this.onChange();
        }
      }
    }
  }

  // Captures enough to splice the shape straight back into its original array at its original
  // index (so undoing a delete doesn't reorder anything, e.g. a colorZone's front/back stacking) —
  // see undo()'s 'delete' branch. Deep-cloned the same way MapModel.clone() clones the whole map, so
  // later edits to the live shape (if it's re-added and then moved again) can't retroactively corrupt
  // this undo entry.
  _pushDeleteUndo(id) {
    const kind = this.map.kindOf(id);
    const arrayName = KIND_TO_ARRAY[kind];
    if (!arrayName) return;
    const array = this.map[arrayName];
    const index = array.findIndex((s) => s.id === id);
    if (index < 0) return;
    this._pushUndo({ type: 'delete', kind, arrayName, index, shape: JSON.parse(JSON.stringify(array[index])) });
  }

  // Deletes an entire group's member shapes, not just the grouping (see MapModel.removeGroup for the
  // "dissolve only" version) — the Gameplay tree's per-City-node delete action and InspectorView's own
  // city-form "Удалить город" button both call this (see GameplayTreeAdapter/InspectorView), distinct
  // from the ordinary Delete key on one shape (which only drops that shape out of its group,
  // see MapModel.removeById — never blocked, per Part 2 of the map-editor city-generation brief).
  // Undoable as a single LIFO step covering every member, same discipline as every other mutation here.
  deleteGroup(groupId) {
    const group = this.map.groups.find((g) => g.id === groupId);
    if (!group) return;
    const memberIds = [...group.memberIds]; // snapshot — removeById below mutates group.memberIds as it goes
    // See groupSnapshot.js's snapshotGroupMembers — shared with LocationsController.regenerateCity's own
    // undo, which needs the identical snapshot operation.
    this._pushUndo({ type: 'deleteGroup', ...snapshotGroupMembers(this.map, group) });
    for (const id of memberIds) this.map.removeById(id);
    this.map.groups = this.map.groups.filter((g) => g.id !== groupId);
    // A group itself (e.g. a City tree node, see GameplayTreeAdapter/InspectorView) is a valid
    // `selectedId` value in its own right now, not just something reached by selecting one of its
    // members (see MapModel.groupForShape vs a plain `selectedId === groupId` equality) — clear both.
    if (memberIds.includes(this.selectedId) || this.selectedId === groupId) this.selectedId = null;
    this.onChange();
  }

  // ---- point placement ----

  // Unlike polygon/zone tools, a point commits on the very first click — no multi-vertex draft.
  _placePoint(pt) {
    if (!this._canEditAt(pt)) return;
    const info = this._pendingPoint ?? { name: 'Point', kind: 'Generic' };
    const shape = this.map.addPoint(pt, info.name, info.kind);
    this._stampCellIndex(shape, pt);
    this.onChange();
  }

  // ---- polygon/zone drawing ----

  _polyPointerDown(pt) {
    // Rounded immediately, same as every other coordinate (see geometry.js's roundPoint) — the
    // committed shape would end up rounded anyway (see MapModel.addPolygon/addZone/addColorZone), but
    // rounding at placement time means the in-progress draft preview already shows exactly what the
    // finished shape will look like, not a fractional preview that "snaps" once closed.
    const rounded = roundPoint(pt);
    if (!this.draft) this.draft = { type: this.tool, points: [rounded] };
    else this.draft.points.push(rounded);
  }

  _closePolygon() {
    if (!this.draft) return;
    // A road is an open path, not a closed shape — 2 points (a single segment) is already a valid
    // road; every other multi-vertex tool still needs 3 to enclose any area at all.
    const minPoints = this.draft.type === 'road' ? 2 : 3;
    if (this.draft.points.length < minPoints) {
      this.draft = null;
      return;
    }
    // Point-containment gate (see this class's header / Part 4): tested against the draft's own
    // centroid — one representative point for the whole shape, not full-shape containment (an author
    // straddling the boundary just has the shape either land or silently not, same as any other
    // gated placement here).
    const centroid = this._centroid(this.draft.points);
    if (!this._canEditAt(centroid)) {
      this.draft = null;
      return;
    }
    if (this.draft.type === 'polygon') {
      const shape = this.map.addPolygon(this.draft.points);
      this._stampCellIndex(shape, centroid);
    } else if (this.draft.type === 'zone') {
      const info = this._pendingZone ?? { name: 'Zone', kind: 'Generic' };
      const shape = this.map.addZone(this.draft.points, info.name, info.kind);
      this._stampCellIndex(shape, centroid);
    } else if (this.draft.type === 'color-zone') {
      // Now a Gameplay-tab kind too (Round 3 folded the old Visual tab's content into Gameplay — see
      // this class's header / _isGameplayCellKind below) — gets the same cell-membership tagging every
      // other Gameplay kind already gets.
      const shape = this.map.addColorZone(this.draft.points, this._pendingColor ?? '#7ec850');
      this._stampCellIndex(shape, centroid);
    } else if (this.draft.type === 'road') {
      const shape = this.map.addRoad(this.draft.points, this._pendingRoadWidth ?? DEFAULT_ROAD_WIDTH, this._pendingColor ?? DEFAULT_ROAD_COLOR);
      this._stampCellIndex(shape, centroid);
    }
    this.draft = null;
    this.onChange();
  }

  _centroid(points) {
    const n = points.length;
    const x = points.reduce((s, p) => s + p.x, 0) / n;
    const y = points.reduce((s, p) => s + p.y, 0) / n;
    return { x, y };
  }

  // Point-containment gate shared by every placement/commit path below (pointerUp's rect/grid branch,
  // _closePolygon, _placePoint, _paintGridWall, _selectPointerMove's move/vertex-drag target check) —
  // see this class's header comment / Part 4 of the map-editor city-generation brief. `canEditLocation`
  // is an optional hook (same idiom as onLocationsClick): a ToolController with none injected (every
  // pre-existing test, and the Locations view itself, which never reaches these paths) is unrestricted.
  _canEditAt(pt) {
    return !this.canEditLocation || this.canEditLocation(pt);
  }

  // ---- Locations-tab cell membership (Round 1 of the map-editor city-generation brief's follow-up:
  // "object cell-membership") — every Gameplay-tab shape kind (rect/polygon/grid/zone/point, and, since
  // Round 3 folded the old Visual tab into Gameplay, colorZone/road/bakedObstacle too) gets an optional
  // `cellIndex` field, computed via the injected cellIndexAtLocation hook (see the constructor). ----

  _cellIndexAt(pt) {
    return this.cellIndexAtLocation ? this.cellIndexAtLocation(pt) : null;
  }

  // Stamps (or, on a recompute that no longer matches any cell, clears) `cellIndex` on `shape` from its
  // current reference point. Safe to call unconditionally at creation time (delete on a property that
  // was never set is a harmless no-op) and at move-recompute time (see _recomputeCellIndexForMove,
  // where clearing stale membership is exactly the point) — omits the field entirely rather than
  // writing null, matching this repo's "no default/zero values in persisted JSON" convention (see e.g.
  // grid.color/zone.color).
  _stampCellIndex(shape, pt) {
    const cellIndex = this._cellIndexAt(pt);
    if (cellIndex !== null && cellIndex !== undefined) shape.cellIndex = cellIndex;
    else delete shape.cellIndex;
  }

  // Kinds this round's cell-membership tagging applies to — see this section's header comment. Grew to
  // include colorZone/road/bakedObstacle in Round 3, once the old Visual tab folded into Gameplay —
  // "cells/objects are simultaneously gameplay and visual elements" is exactly this list growing to
  // cover every kind now editable from the single remaining tab.
  _isGameplayCellKind(kind) {
    return (
      kind === 'rect' ||
      kind === 'polygon' ||
      kind === 'grid' ||
      kind === 'zone' ||
      kind === 'point' ||
      kind === 'colorZone' ||
      kind === 'road' ||
      kind === 'bakedObstacle'
    );
  }

  // A shape (or every member of its group, for a group move) dragged across a Voronoi cell boundary
  // must not keep stale membership — recomputed fresh from each shape's own final post-move reference
  // point (see _referencePoint), same point _stampCellIndex would test at creation time. Move-only:
  // rotate/vertex-edit never change a shape's own reference point, so neither needs this. Known scope
  // cut: undo()'s 'move' branch reverts position but does not revert `cellIndex` back — see this
  // method's caller (_pushDragUndo) — so an undone move can leave a briefly stale cellIndex until the
  // shape's next edit recomputes it; narrow enough (and cosmetic enough, nothing reads cellIndex yet —
  // see this repo's map-editor city-generation brief) not to warrant undo-entry bookkeeping this round.
  _recomputeCellIndexForMove(drag) {
    const ids = drag.memberIds ?? [drag.id];
    for (const id of ids) {
      const kind = this.map.kindOf(id);
      if (!this._isGameplayCellKind(kind)) continue;
      const shape = this.map.findById(id);
      if (!shape) continue;
      this._stampCellIndex(shape, this._referencePoint(shape, kind));
    }
  }

  // ---- selection / move / rotate / vertex-edit ----

  _selectPointerDown(pt, zoom = 1) {
    const tolerance = HANDLE_HIT_TOLERANCE / zoom;
    // If something is already selected, check for rotate handle / vertex handles first.
    if (this.selectedId) {
      const kind = this.map.kindOf(this.selectedId);
      if (kind === 'rect' || kind === 'grid') {
        const rect = this.map.findById(this.selectedId);
        const rad = (rect.rotationDeg * Math.PI) / 180;
        // Local point (0, -ROTATE_HANDLE_DIST) rotated by the exact same matrix rectToPolygon uses
        // (x' = x·cos - y·sin, y' = x·sin + y·cos) — must match it exactly, or the handle visibly
        // spins the opposite way from the shape itself as rotationDeg changes (this used to have the
        // x term's sign flipped, which is exactly that bug: mirrored instead of matching rotation).
        const handle = {
          x: rect.centerX + Math.sin(rad) * ROTATE_HANDLE_DIST,
          y: rect.centerY - Math.cos(rad) * ROTATE_HANDLE_DIST,
        };
        if (Math.hypot(pt.x - handle.x, pt.y - handle.y) < tolerance * 1.5) {
          this._drag = { mode: 'rotate', id: rect.id, before: rect.rotationDeg };
          return;
        }
      } else if (kind === 'polygon' || kind === 'zone' || kind === 'colorZone' || kind === 'road') {
        const shape = this.map.findById(this.selectedId);
        const vi = shape.points.findIndex((v) => Math.hypot(v.x - pt.x, v.y - pt.y) < tolerance);
        if (vi >= 0) {
          // startedInBounds: see _selectPointerMove's 'vertex' branch — a vertex already outside the
          // active location's bounds (grandfathered content) must stay freely draggable, never frozen;
          // only a vertex that started inside is prevented from being dragged OUT.
          this._drag = { mode: 'vertex', id: shape.id, vertexIndex: vi, before: { ...shape.points[vi] }, startedInBounds: this._canEditAt(shape.points[vi]) };
          return;
        }
      }
    }

    // The actual selection/cycling decision is deferred to pointerUp (see _commitClick) — this only
    // decides what a "move" drag would grab if this gesture turns into one. Dragging must target
    // whatever's ALREADY selected when the click is still on it (even a non-topmost item reached by a
    // previous cycle), not silently re-grab the topmost shape out from under an in-progress drag; only
    // when the click doesn't touch the current selection at all does it fall back to the topmost hit,
    // same as a fresh click into a stack nothing was selected in yet.
    const hits = this._hitStack(pt, zoom);
    const current = this.selectedId ? hits.find((h) => h.id === this.selectedId) : undefined;
    const dragTarget = current ?? hits[0] ?? null;

    this.selectedId = dragTarget ? dragTarget.id : null;
    this._pendingClick = { hits };
    if (dragTarget) {
      // grabOffset: where inside the shape the click landed, relative to its own reference point
      // (see _referencePoint) — kept fixed for the whole gesture so the shape doesn't jump to be
      // centered under the cursor. ref starts at the shape's current (already-integer) position;
      // _selectPointerMove recomputes it fresh from the absolute cursor position every tick rather
      // than accumulating relative deltas — see that method's own comment for why.
      const kind = this.map.kindOf(dragTarget.id);
      const ref = this._referencePoint(dragTarget, kind);
      // A shape belonging to a group (see MapModel.groupForShape) drags every member together — see
      // _selectPointerMove's move branch, which loops `memberIds` instead of just `drag.id` whenever
      // it's present (optional-chained: fakeMap-based tests / a MapModel without grouping support
      // simply never sees a memberIds list, so nothing here changes for them).
      const group = this.map.groupForShape?.(dragTarget.id);
      this._drag = {
        mode: 'move',
        id: dragTarget.id,
        grabOffsetX: pt.x - ref.x,
        grabOffsetY: pt.y - ref.y,
        refX: ref.x,
        refY: ref.y,
        memberIds: group ? [...group.memberIds] : null,
        // startedInBounds: see _selectPointerMove's move branch — a shape already outside the active
        // location's bounds (grandfathered content) must stay freely movable, never frozen; only a
        // shape that started inside is prevented from being dragged OUT.
        startedInBounds: this._canEditAt(ref),
      };
    } else {
      this._drag = null;
    }
  }

  // The single coordinate every "move" drag tracks to decide how far a shape has traveled — a rect/
  // grid's center, a point's own x/y, or (since every point in a multi-point shape shifts by the same
  // amount during a move) just the first vertex of a polygon/zone/colorZone/bakedObstacle. A road is
  // special-cased to its stored centerline path's first point (always a whole number, see
  // MapModel.addRoad's roundPoints) rather than `points[0]` (the Clipper-generated strip — fractional,
  // exempt from rounding same as bakedObstacles) — using a fractional reference point would break this
  // whole drag system's "every per-tick delta is a whole number" invariant (see _selectPointerMove's
  // own comment), producing a road that visibly drifts by a fraction of a unit on every move.
  _referencePoint(shape, kind) {
    if (kind === 'rect' || kind === 'grid') return { x: shape.centerX, y: shape.centerY };
    if (kind === 'point' || kind === 'decor') return { x: shape.x, y: shape.y };
    if (kind === 'road') return { x: shape.road.path[0].x, y: shape.road.path[0].y };
    return { x: shape.points[0].x, y: shape.points[0].y };
  }

  _selectPointerMove(pt, dragConfirmed = true) {
    const drag = this._drag;
    if (!drag) return;
    const kind = this.map.kindOf(drag.id);
    const shape = this.map.findById(drag.id);
    if (!shape) return;

    if (drag.mode === 'move') {
      // A plain click must not nudge the shape it just selected — InputController only reports
      // dragConfirmed once the pointer has traveled past its fixed screen-pixel click/drag threshold,
      // so anything short of a deliberate drag is a no-op here.
      if (!dragConfirmed) return;
      // Recomputed fresh from the ABSOLUTE cursor position every tick (cursor minus the fixed grab
      // offset from drag start), not accumulated as a running sum of small relative deltas — every
      // coordinate in this editor is kept a whole number (see geometry.js's roundPoint), and repeatedly
      // rounding a small incremental delta can get permanently stuck at zero (e.g. a slow drag whose
      // per-tick movement is consistently under half a unit would round to 0 forever with a naive
      // `shape.x += Math.round(dx)` approach). Snapping the absolute target position each tick instead
      // has no such stickiness: once the true cursor position has moved far enough to cross the next
      // whole number, the shape jumps there immediately, exactly like an ordinary (non-rounded) drag.
      const targetX = Math.round(pt.x - drag.grabOffsetX);
      const targetY = Math.round(pt.y - drag.grabOffsetY);
      // See _selectPointerDown's comment on startedInBounds: only gate a shape that started inside the
      // active location's bounds — a grandfathered shape that started outside stays freely movable.
      if (drag.startedInBounds && !this._canEditAt({ x: targetX, y: targetY })) return;
      const dx = targetX - drag.refX;
      const dy = targetY - drag.refY;
      if (!dx && !dy) return; // sub-integer movement this tick — nothing to actually apply yet
      drag.refX = targetX;
      drag.refY = targetY;
      // Accumulated over the whole gesture (not just this one tick) so pointerUp can push a single
      // undo entry for the net displacement — see undo()'s 'move' branch. Always a whole number too,
      // being a sum of whole-number per-tick deltas.
      drag.dxTotal = (drag.dxTotal ?? 0) + dx;
      drag.dyTotal = (drag.dyTotal ?? 0) + dy;
      // A group move (see _selectPointerDown) applies the SAME delta to every member, not just the
      // shape actually grabbed — same discipline undo()'s 'move' branch mirrors in reverse.
      if (drag.memberIds) {
        for (const memberId of drag.memberIds) {
          const memberShape = this.map.findById(memberId);
          if (memberShape) this._translateShape(memberShape, this.map.kindOf(memberId), dx, dy);
        }
      } else {
        this._translateShape(shape, kind, dx, dy);
      }
      this.onChange();
    } else if (drag.mode === 'rotate' && (kind === 'rect' || kind === 'grid')) {
      // Also absolute (the angle from the shape's own center to the current cursor position), not
      // accumulated — so rounding to whole degrees here has no stickiness risk either, same reasoning
      // as the move branch above.
      const angle = Math.atan2(pt.y - shape.centerY, pt.x - shape.centerX);
      shape.rotationDeg = Math.round((angle * 180) / Math.PI + 90);
      this.onChange();
    } else if (drag.mode === 'vertex') {
      const target = roundPoint(pt);
      if (drag.startedInBounds && !this._canEditAt(target)) return; // see startedInBounds' comment above
      shape.points[drag.vertexIndex] = target;
      this.onChange();
    }
  }

  // Shared by the live drag above and undo()'s 'move' branch (which replays the same translation
  // with the delta negated) — one place owning "how each shape kind stores its position" instead of
  // two copies that could drift apart.
  _translateShape(shape, kind, dx, dy) {
    if (kind === 'rect' || kind === 'grid') {
      shape.centerX += dx;
      shape.centerY += dy;
    } else if (kind === 'point' || kind === 'decor') {
      shape.x += dx;
      shape.y += dy;
    } else if (kind === 'road') {
      // A road's `points` (the drawn strip) AND its stored `road.path` (the centerline, see
      // MapModel.addRoad/updateRoadWidth) must move together — leaving `path` behind would make a
      // later width change silently snap the strip back to the road's pre-move position.
      for (const v of shape.points) {
        v.x += dx;
        v.y += dy;
      }
      for (const v of shape.road.path) {
        v.x += dx;
        v.y += dy;
      }
    } else {
      for (const v of shape.points) {
        v.x += dx;
        v.y += dy;
      }
    }
  }

  // Every shape under the cursor, topmost-drawn first — the raw "what's here" query for the single
  // remaining editable-content tab (Locations never reaches here at all — see pointerDown's
  // onLocationsClick routing). No cycling state touched here at all; that only happens in
  // _commitClick, once a gesture resolves as a plain click rather than a drag (see
  // pointerUp/_selectPointerDown).
  //
  // A point marker has no area of its own, so it'd never win a pointInPolygon test — checked first
  // (ahead of true z-order) so a point sitting inside a zone can still be picked out individually
  // rather than the zone always winning underneath it. Every array below is walked back-to-front (last
  // index = drawn/hit-tested on top — see MapModel.moveToIndex), matching both actual render order and
  // the layers list's drag-and-drop reordering: dragging something to the top of its list now actually
  // makes it win ties for both drawing AND clicking, not just the former.
  //
  // colorZones/bakedObstacles (Round 3: folded in from the old Visual-only hit stack, once that tab's
  // content moved into this one — see this class's header) render UNDER obstacles (see
  // CanvasView.render's draw order: colorZones draw before obstacles/grids), so they're collected AFTER
  // the obstacle arrays below, same "topmost-drawn wins" convention every other kind here already
  // follows — this only shifts grids/zones one position further down the stack, it doesn't reorder
  // anything relative to each other. bakedObstacles is ordered ahead of colorZones within this new
  // section, preserving the exact relative precedent the old Visual-only hit stack gave them
  // (bakedObstacles draw on top of colorZones there too).
  _hitStack(pt, zoom = 1) {
    const hits = [];
    const tolerance = HANDLE_HIT_TOLERANCE / zoom;
    for (let i = this.map.points.length - 1; i >= 0; i--) {
      const point = this.map.points[i];
      if (Math.hypot(pt.x - point.x, pt.y - point.y) < tolerance) hits.push(point);
    }
    // decor objects are point-like too (a foot marker with a footprint ring around it), so they are picked out ahead of the areas they stand on
    const decorTypes = this.decorTypes?.();
    const decorList = this.map.decor ?? []; // (a stand-in map in a test may have none)
    for (let i = decorList.length - 1; i >= 0; i--) {
      const decor = decorList[i];
      const type = decorTypes?.get(decor.type);
      const onMarker = Math.hypot(pt.x - decor.x, pt.y - decor.y) < tolerance;
      if (onMarker || (type && pointInPolygon(pt, decorFootprintPolygon(decor, type.footprint)))) hits.push(decor);
    }
    for (let i = this.map.obstacleRects.length - 1; i >= 0; i--) {
      const rect = this.map.obstacleRects[i];
      if (pointInPolygonWithHoles(pt, rectToPolygon(rect))) hits.push(rect);
    }
    for (let i = this.map.obstaclePolygons.length - 1; i >= 0; i--) {
      const poly = this.map.obstaclePolygons[i];
      if (pointInPolygonWithHoles(pt, poly.points, poly.holes)) hits.push(poly);
    }
    const baked = this.map.bakedObstacles ?? [];
    for (let i = baked.length - 1; i >= 0; i--) {
      if (pointInPolygonWithHoles(pt, baked[i].points, baked[i].holes)) hits.push(baked[i]);
    }
    const paintedZones = groundPaintOrder(this.map.colorZones); // topmost first: the canvas paints by height, then order, then list position
    for (let i = paintedZones.length - 1; i >= 0; i--) {
      const zone = paintedZones[i];
      if (pointInPolygonWithHoles(pt, zone.points, zone.holes)) hits.push(zone);
    }
    for (let i = this.map.grids.length - 1; i >= 0; i--) {
      const grid = this.map.grids[i];
      if (pointInPolygon(pt, rectToPolygon(grid))) hits.push(grid);
    }
    for (let i = this.map.zones.length - 1; i >= 0; i--) {
      const zone = this.map.zones[i];
      if (pointInPolygonWithHoles(pt, zone.points, zone.holes)) hits.push(zone);
    }
    return hits;
  }

  // Selects a shape directly (e.g. a click in the layers list) — bypasses hit-testing/cycling
  // entirely, but still resets that state so the next canvas click starts a fresh comparison rather
  // than being silently compared against whatever stack was cycling before this out-of-band selection.
  selectShape(id) {
    this.selectedId = id;
    this._clickCycle = null;
    this._pendingClick = null;
    this._drag = null;
  }

  // Resolves a completed plain click (see pointerUp — never called for a gesture that turned into a
  // real drag) against the hit stack captured back at pointerDown. Normally selects the topmost hit,
  // same "last drawn wins" default _hitStack's ordering implies — but if the exact same stack (same
  // shapes, same order) was hit on the immediately preceding committed click, this instead advances to
  // the next shape down in that stack, so repeatedly clicking the same spot walks down through
  // whatever's layered there instead of always reselecting the top one. `_clickCycle` remembers the
  // last committed click's stack + how far into it we've cycled; it resets (next click starts back at
  // the top) the moment a click hits a different stack, including hitting nothing at all. Works the
  // same for both views now — Gameplay's obstacles/zones/points stack cycles exactly like Visual's
  // bakedObstacles/colorZones stack did before this.
  _commitClick({ hits }) {
    if (hits.length === 0) {
      this.selectedId = null;
      this._clickCycle = null;
      return;
    }

    const hitIds = hits.map((h) => h.id);
    const prev = this._clickCycle;
    const sameStack = !!prev && prev.ids.length === hitIds.length && prev.ids.every((id, i) => id === hitIds[i]);
    const index = sameStack ? (prev.index + 1) % hits.length : 0;
    this._clickCycle = { ids: hitIds, index };
    this.selectedId = hits[index].id;
  }
}
