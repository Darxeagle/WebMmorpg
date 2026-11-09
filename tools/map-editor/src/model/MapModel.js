import { roundPoints } from '../navmesh/geometry.js';
import { offsetOpenPath } from '../navmesh/offsetOpenPath.js';

// kindOf(id) -> the array that kind lives in — the single source of truth for "which array backs
// this kind," shared by generic layer-reordering below and by ToolController's delete-undo (which
// needs to know where to splice a deleted shape back in). 'road' rides in the same `colorZones` array
// as 'colorZone' (see addRoad below — a road IS a colorZone entry, distinguished only by its extra
// `road` field, see kindOf) — both map here.
export const KIND_TO_ARRAY = {
  rect: 'obstacleRects',
  polygon: 'obstaclePolygons',
  grid: 'grids',
  zone: 'zones',
  point: 'points',
  colorZone: 'colorZones',
  road: 'colorZones',
  bakedObstacle: 'bakedObstacles',
  decor: 'decor',
};

// Every hand-authored numeric field (position, size, rotation, polygon vertices) is kept as a whole
// number — see the add* methods below for new shapes, and these normalize* helpers for maps loaded
// from an older save that may still have float coordinates from before this was enforced.
// bakedObstacles are deliberately exempt: they're Clipper-generated output (see navmesh/bakeObstacles.js),
// not hand-positioned, and independently rounding each vertex of an already-computed merged hull risks
// introducing a tiny self-intersection Clipper had specifically avoided.
function normalizeRect(r) {
  return { ...r, centerX: Math.round(r.centerX), centerY: Math.round(r.centerY), width: Math.round(r.width), height: Math.round(r.height), rotationDeg: Math.round(r.rotationDeg) };
}
// Shared by obstaclePolygons/zones/colorZones — every kind whose only coordinate data is a `points`
// array, regardless of whatever other fields it carries (name/kind, or color).
function normalizePointsShape(p) {
  return { ...p, points: roundPoints(p.points) };
}
// A ground colour zone (and a road, which lives in the same array) is a polygon and a colour. Ground materials are gone: a stale `material` key of an old
// source is dropped here, so reading a source and writing it back migrates it.
// It may carry two OPTIONAL numbers that tune its watercolour edge (absent = the client picks defaults from the zone's colour): `feather` (px, GROUND_FEATHER_MIN..GROUND_FEATHER_MAX)
// and `edge` (GROUND_EDGE_MIN..GROUND_EDGE_MAX); each is kept only when it is a finite number in range, anything else is dropped (the same goes for `height` / `order` below).
export const GROUND_FEATHER_MIN = 0;
export const GROUND_FEATHER_MAX = 255;
export const GROUND_EDGE_MIN = 0;
export const GROUND_EDGE_MAX = 1.2;
export const isGroundFeather = (v) => typeof v === 'number' && Number.isFinite(v) && v >= GROUND_FEATHER_MIN && v <= GROUND_FEATHER_MAX;
export const isGroundEdge = (v) => typeof v === 'number' && Number.isFinite(v) && v >= GROUND_EDGE_MIN && v <= GROUND_EDGE_MAX;
// Two more OPTIONAL numbers give a colour zone relief: `height` (cm, GROUND_HEIGHT_MIN..GROUND_HEIGHT_MAX, default 0: > 0 raised above the ground, < 0 below it) and `order`
// (an integer GROUND_ORDER_MIN..GROUND_ORDER_MAX, default 0: the paint-order tie-breaker of zones of one height). Kept only when in range (order: an integer), anything else is dropped.
export const GROUND_HEIGHT_MIN = -2000;
export const GROUND_HEIGHT_MAX = 2000;
export const GROUND_ORDER_MIN = -1000;
export const GROUND_ORDER_MAX = 1000;
export const isGroundHeight = (v) => typeof v === 'number' && Number.isFinite(v) && v >= GROUND_HEIGHT_MIN && v <= GROUND_HEIGHT_MAX;
export const isGroundOrder = (v) => Number.isInteger(v) && v >= GROUND_ORDER_MIN && v <= GROUND_ORDER_MAX;
/**
 * The paint order of ground colour zones (and roads): a STABLE sort by `height` ascending, then `order` ascending, then the position in the list; a missing or invalid
 * value counts as 0. The one rule the map-agent preview and the editor canvas share with the client (`GroundZones.arrange`). Returns a new array, the items are not copied.
 * @template T
 * @param {T[]} items the zones, or anything that holds one
 * @param {(item: T) => { height?: number, order?: number }} [zoneOf] the zone (the object with the `height` / `order` fields) of an item; default: the item itself
 * @returns {T[]}
 */
export function groundPaintOrder(items, zoneOf = (item) => item) {
  const h = (item) => { const z = zoneOf(item); return isGroundHeight(z?.height) ? z.height : 0; };
  const o = (item) => { const z = zoneOf(item); return isGroundOrder(z?.order) ? z.order : 0; };
  return items.map((item, i) => ({ item, i })).sort((a, b) => h(a.item) - h(b.item) || o(a.item) - o(b.item) || a.i - b.i).map((e) => e.item);
}
function normalizeColorZone(z) {
  const out = {};
  for (const [key, value] of Object.entries(normalizePointsShape(z))) { // the key order of the source is kept
    if (key === 'material' || (key === 'feather' && !isGroundFeather(value)) || (key === 'edge' && !isGroundEdge(value))
      || (key === 'height' && !isGroundHeight(value)) || (key === 'order' && !isGroundOrder(value))) continue;
    out[key] = value;
  }
  return out;
}
function normalizeGrid(g) {
  return { ...g, centerX: Math.round(g.centerX), centerY: Math.round(g.centerY), width: Math.round(g.width), height: Math.round(g.height), rotationDeg: Math.round(g.rotationDeg), cellSize: Math.round(g.cellSize) };
}
function normalizePoint(p) {
  return { ...p, x: Math.round(p.x), y: Math.round(p.y) };
}
// A decor instance is point-like too (its x/y is the foot of the sprite), so it rounds like a point.
const normalizeDecor = normalizePoint;

// In-memory mirror of the WorldMap JSON schema (see shared/GameData.Contracts/WorldMap.cs).
// Pure data + mutation helpers; no rendering or tool-state knowledge.
export class MapModel {
  constructor() {
    this.mapId = 'new_map';
    this.name = 'New Map';
    this.look = ''; // the map's drawing look for the client (e.g. 'parchment'); '' = none stated (the client default applies); toJSON writes it only when non-empty, so a map without a look is byte-identical to before
    // No more width/height — a map has no fixed rectangular bounds of its own; its playable area is
    // just wherever its assigned Voronoi cells are (see LocationsController.assignedCellPolygons),
    // which is also what the navmesh bakes from now (see navmesh/bakeNavMesh.js).
    this.navMeshPadding = 24;
    this.obstacleRects = [];
    this.obstaclePolygons = [];
    this.grids = []; // { id, centerX, centerY, width, height, rotationDeg, cellSize, walls: bool[] } — walls is row-major, length cols*rows; a wall cell becomes an obstacle (see navmesh/geometry.js's gridWallPolygons), for building tile-grid interiors/structures whose walls stay grid-aligned however many cells are marked
    this.zones = [];
    this.points = []; // { id, name, kind, x, y } — single-location markers (e.g. kind "Home" for an NPC's house), unlike zones' polygons
    this.decor = []; // { id, type, x, y, color?, scale?, flip?, name?, groupId?, passable?, shootThrough? } — billboard decoration objects (bushes, haystacks, signs...): `type` is an id of shared/maps/decor_registry.json, x/y the foot of the sprite; toJSON writes this array only when it is non-empty, so a map without decor is byte-identical to before (see addDecor and navmesh/decorFootprint.js)
    this.colorZones = []; // Visual-tab data: { id, name, color, points } — ground color regions, not gameplay-relevant; a colorZone with a truthy `road` field ({ path, width }) is a hand-drawn road (see addRoad) — same storage/draw/hit-test/rasterize path, distinguished only by kindOf()
    this.navMesh = { polygons: [] };
    this.bakedObstacles = []; // { id, name, points, color } — merged/colored obstacle polygons from "Bake Obstacles" (see navmesh/bakeObstacles.js); Visual-tab-editable like colorZones, empty until baked
    this.groups = []; // { id, name, memberIds: [shapeId, ...] } — generic "select several shapes, treat them as one unit" primitive (see addGroup); member shapes carry a matching `groupId` field, a plain inert extra field like rect.kind/rect.npc
  }

  static fromJSON(json) {
    const m = new MapModel();
    Object.assign(m, {
      mapId: json.mapId ?? m.mapId,
      name: json.name ?? m.name,
      look: typeof json.look === 'string' ? json.look : m.look,
      navMeshPadding: json.navMeshPadding ?? m.navMeshPadding,
      obstacleRects: (json.obstacleRects ?? []).map(normalizeRect),
      obstaclePolygons: (json.obstaclePolygons ?? []).map(normalizePointsShape),
      grids: (json.grids ?? []).map(normalizeGrid),
      zones: (json.zones ?? []).map(normalizePointsShape),
      points: (json.points ?? []).map(normalizePoint),
      decor: (json.decor ?? []).map(normalizeDecor),
      colorZones: (json.colorZones ?? []).map(normalizeColorZone),
      navMesh: json.navMesh ?? { polygons: [] },
      bakedObstacles: json.bakedObstacles ?? [],
      groups: json.groups ?? [],
    });
    return m;
  }

  toJSON() {
    return {
      mapId: this.mapId,
      name: this.name,
      ...(this.look !== '' ? { look: this.look } : {}),
      navMeshPadding: this.navMeshPadding,
      obstacleRects: this.obstacleRects,
      obstaclePolygons: this.obstaclePolygons,
      grids: this.grids,
      zones: this.zones,
      points: this.points,
      ...(this.decor.length > 0 ? { decor: this.decor } : {}),
      colorZones: this.colorZones,
      navMesh: this.navMesh,
      bakedObstacles: this.bakedObstacles,
      groups: this.groups,
    };
  }

  clone() {
    return MapModel.fromJSON(JSON.parse(JSON.stringify(this.toJSON())));
  }

  addRect(rect) {
    const shape = {
      id: crypto.randomUUID(),
      name: '',
      ...rect,
      centerX: Math.round(rect.centerX),
      centerY: Math.round(rect.centerY),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      rotationDeg: Math.round(rect.rotationDeg ?? 0),
    };
    this.obstacleRects.push(shape);
    return shape;
  }

  addPolygon(points) {
    const shape = { id: crypto.randomUUID(), name: '', points: roundPoints(points) };
    this.obstaclePolygons.push(shape);
    return shape;
  }

  // width/height are snapped up to the nearest whole multiple of cellSize (min. 1 cell each way) so
  // every cell in `walls` is a full square — no partial edge cells to special-case at compile time.
  // `rect.color` (optional — a house/building template's color, see cityGenerator.js) rides along like
  // rect.kind/rect.npc do for obstacleRects: an inert extra field, omitted entirely when unset rather
  // than writing a default (see this repo's "no zero values in JSON tables" convention).
  addGrid(rect, cellSize) {
    const roundedCellSize = Math.max(1, Math.round(cellSize));
    const cols = Math.max(1, Math.round(rect.width / roundedCellSize));
    const rows = Math.max(1, Math.round(rect.height / roundedCellSize));
    const shape = {
      id: crypto.randomUUID(),
      name: '',
      centerX: Math.round(rect.centerX),
      centerY: Math.round(rect.centerY),
      width: cols * roundedCellSize,
      height: rows * roundedCellSize,
      rotationDeg: 0,
      cellSize: roundedCellSize,
      walls: new Array(cols * rows).fill(false),
      ...(rect.color ? { color: rect.color } : {}),
    };
    this.grids.push(shape);
    return shape;
  }

  // Reflows `walls` onto the new dimensions, preserving overlapping cells' wall state when cellSize
  // is unchanged (a pure width/height resize) — changing cellSize itself remaps every cell's meaning,
  // so there's no sensible overlap to preserve and this just clears to all-floor instead.
  resizeGrid(id, { width, height, cellSize } = {}) {
    const grid = this.grids.find((g) => g.id === id);
    if (!grid) return;
    const oldCols = Math.max(1, Math.round(grid.width / grid.cellSize));
    const oldRows = Math.max(1, Math.round(grid.height / grid.cellSize));
    const newCellSize = Math.max(1, Math.round(cellSize ?? grid.cellSize));
    const newCols = Math.max(1, Math.round((width ?? grid.width) / newCellSize));
    const newRows = Math.max(1, Math.round((height ?? grid.height) / newCellSize));

    const newWalls = new Array(newCols * newRows).fill(false);
    if (newCellSize === grid.cellSize) {
      for (let row = 0; row < Math.min(oldRows, newRows); row++) {
        for (let col = 0; col < Math.min(oldCols, newCols); col++) {
          newWalls[row * newCols + col] = grid.walls[row * oldCols + col];
        }
      }
    }

    grid.width = newCols * newCellSize;
    grid.height = newRows * newCellSize;
    grid.cellSize = newCellSize;
    grid.walls = newWalls;
  }

  // `color` (optional — used by e.g. cityGenerator.js's Plaza zone) is a plain inert extra field, same
  // pattern as rect.kind/rect.npc — omitted entirely when unset rather than writing a default.
  addZone(points, name, kind, color) {
    const shape = { id: crypto.randomUUID(), name, kind, points: roundPoints(points), ...(color ? { color } : {}) };
    this.zones.push(shape);
    return shape;
  }

  addPoint(pt, name, kind) {
    const shape = { id: crypto.randomUUID(), name, kind, x: Math.round(pt.x), y: Math.round(pt.y) };
    this.points.push(shape);
    return shape;
  }

  // `type` is a decor registry id (the model does not check it — the registry is not loaded here; compile and the map-agent do). Optional
  // fields follow the "no zero values in JSON tables" rule: `color` only when given, `scale` (rounded to 2 decimals) only when it is not 1,
  // `flip` only when true, `name` only when non-empty. `passable` / `shootThrough` override the type's default and are stored as given (an
  // explicit false is meaningful here, unlike on obstacles) — callers pass them only when they differ from the default.
  addDecor(type, pt, { color, scale, flip, name, passable, shootThrough } = {}) {
    const rounded = scale === undefined ? 1 : Math.round(scale * 100) / 100;
    const shape = {
      id: crypto.randomUUID(),
      type,
      x: Math.round(pt.x),
      y: Math.round(pt.y),
      ...(color ? { color } : {}),
      ...(rounded !== 1 ? { scale: rounded } : {}),
      ...(flip === true ? { flip: true } : {}),
      ...(name ? { name } : {}),
      ...(typeof passable === 'boolean' ? { passable } : {}),
      ...(typeof shootThrough === 'boolean' ? { shootThrough } : {}),
    };
    this.decor.push(shape);
    return shape;
  }

  addColorZone(points, color) {
    const shape = { id: crypto.randomUUID(), name: '', color, points: roundPoints(points) };
    this.colorZones.push(shape);
    return shape;
  }

  // A hand-drawn decorative road (Visual tab, purely cosmetic — see ToolController's 'road' tool):
  // stored as an ordinary colorZones entry (reuses the same ground-color rendering every other
  // colorZone gets, both in this editor and on the client) with an extra `road: {path, width}` field
  // carrying the centerline + width that generated
  // `points` (the closed strip polygon, via offsetOpenPath) — kindOf() checks this field to label it
  // 'road' rather than 'colorZone' for the editor UI only; every consumer that doesn't care (draw,
  // hit-test, rasterize, compile) just sees another colorZone. `path` is rounded and kept verbatim (not
  // re-derived from `points`) so updateRoadWidth below can always regenerate the strip from the
  // original centerline, even after `points` itself has been hand-edited (see there).
  addRoad(path, width, color) {
    const roundedPath = roundPoints(path);
    const shape = {
      id: crypto.randomUUID(),
      name: 'Road',
      color,
      points: offsetOpenPath(roundedPath, width),
      road: { path: roundedPath, width: Math.max(1, Math.round(width)) },
    };
    this.colorZones.push(shape);
    return shape;
  }

  // Re-runs offsetOpenPath from the road's STORED centerline path (never from whatever `points`
  // currently looks like) at a new width — so a manual vertex-drag on the strip's own polygon gets
  // silently discarded the next time width changes. Deliberate: the centerline is the one durable
  // source of truth this regenerates from, same "generator over ordinary primitives, re-runnable"
  // precedent the city generator (cityGenerator.js) also follows for its own generated pieces.
  updateRoadWidth(id, width) {
    const shape = this.colorZones.find((z) => z.id === id && z.road);
    if (!shape) return;
    const w = Math.max(1, Math.round(width));
    shape.road.width = w;
    shape.points = offsetOpenPath(shape.road.path, w);
  }

  // ---- groups: generic "select several shapes, treat them as one unit" primitive (NOT city-specific
  // — see this class's header comment / Part 2 of the map-editor city-generation brief). Every member
  // shape gets a matching `groupId` field stamped on it (see setGroupMembers) — a plain inert extra
  // field, same lightweight pattern rect.kind/rect.npc already use; a consumer that doesn't care about
  // grouping just ignores it. ----

  addGroup(name, memberIds = []) {
    const group = { id: crypto.randomUUID(), name, memberIds: [] };
    this.groups.push(group);
    this.setGroupMembers(group.id, memberIds);
    return group;
  }

  // Replaces a group's membership wholesale and (re)stamps `groupId` on every new member — the one
  // place both addGroup (initial membership) and regeneration flows (e.g. cityGenerator.js, which
  // deletes and rebuilds a city's wall/building/plaza shapes on every run) go through, so there's a
  // single source of truth for "how membership gets stamped" rather than two copies that could drift.
  // Does NOT clear groupId off shapes that were members before this call and aren't anymore — callers
  // that delete the old members first (as regeneration does) never need to, since a deleted shape has
  // nothing left to carry a stale groupId on.
  setGroupMembers(id, memberIds) {
    const group = this.groups.find((g) => g.id === id);
    if (!group) return;
    group.memberIds = [...memberIds];
    for (const memberId of memberIds) {
      const shape = this.findById(memberId);
      if (shape) shape.groupId = group.id;
    }
  }

  // Dissolves the grouping only — clears every surviving member's `groupId` and drops the group entry
  // itself, but never deletes the member shapes (see ToolController.deleteGroup for the separate
  // "delete the group AND its members" flow, e.g. the layers panel's dedicated group-row delete button).
  removeGroup(id) {
    const group = this.groups.find((g) => g.id === id);
    if (!group) return;
    for (const memberId of group.memberIds) {
      const shape = this.findById(memberId);
      if (shape) delete shape.groupId;
    }
    this.groups = this.groups.filter((g) => g.id !== id);
  }

  // The group a shape belongs to, or null — checks the shape's own `groupId` first (the fast, normal
  // path) and falls back to scanning `memberIds` in case a shape's `groupId` was ever set without going
  // through setGroupMembers (defensive; every in-repo caller goes through setGroupMembers/addGroup).
  groupForShape(id) {
    const shape = this.findById(id);
    if (shape?.groupId) {
      const byField = this.groups.find((g) => g.id === shape.groupId);
      if (byField) return byField;
    }
    return this.groups.find((g) => g.memberIds.includes(id)) ?? null;
  }

  // Draw/hit-test order for every kind is just its own array's order (see CanvasView's per-kind draw
  // loops and ToolController._hitStack) — last index is drawn/hit-tested on top, so "layer" reordering
  // is a plain array move within whichever array backs this shape's kind. Used by the Location tab's tree
  // adapter (GameplayTreeAdapter) drag-and-drop row reordering, via TreeView: removes the shape, then
  // reinserts it at `newIndex` in the
  // resulting (one-shorter) array — the standard splice-based "move to position" — clamped to the
  // array's own bounds so an out-of-range index is never a hard error.
  moveToIndex(id, newIndex) {
    const arr = this._arrayFor(id);
    if (!arr) return;
    const idx = arr.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const [shape] = arr.splice(idx, 1);
    arr.splice(Math.max(0, Math.min(arr.length, newIndex)), 0, shape);
  }

  _arrayFor(id) {
    const arrayName = KIND_TO_ARRAY[this.kindOf(id)];
    return arrayName ? this[arrayName] : null;
  }

  findById(id) {
    return (
      this.obstacleRects.find((r) => r.id === id) ??
      this.obstaclePolygons.find((p) => p.id === id) ??
      this.grids.find((g) => g.id === id) ??
      this.zones.find((z) => z.id === id) ??
      this.points.find((p) => p.id === id) ??
      this.decor.find((d) => d.id === id) ??
      this.colorZones.find((c) => c.id === id) ??
      this.bakedObstacles.find((b) => b.id === id) ??
      null
    );
  }

  kindOf(id) {
    if (this.obstacleRects.some((r) => r.id === id)) return 'rect';
    if (this.obstaclePolygons.some((p) => p.id === id)) return 'polygon';
    if (this.grids.some((g) => g.id === id)) return 'grid';
    if (this.zones.some((z) => z.id === id)) return 'zone';
    if (this.points.some((p) => p.id === id)) return 'point';
    if (this.decor.some((d) => d.id === id)) return 'decor';
    const colorZone = this.colorZones.find((c) => c.id === id);
    if (colorZone) return colorZone.road ? 'road' : 'colorZone';
    if (this.bakedObstacles.some((b) => b.id === id)) return 'bakedObstacle';
    return null;
  }

  // Also drops `id` out of whatever group (if any) it belonged to — same "clean up dangling
  // references" discipline WorldLayoutModel.removeLocation already applies elsewhere in this codebase.
  // Deliberately does NOT clear the group entirely just because it now has fewer members (or even
  // zero) — a group with 0 members is inert but harmless, and a caller that wants "delete the whole
  // group" should call ToolController.deleteGroup instead of relying on this side effect.
  removeById(id) {
    const group = this.groups.find((g) => g.memberIds.includes(id));
    if (group) group.memberIds = group.memberIds.filter((m) => m !== id);
    this.obstacleRects = this.obstacleRects.filter((r) => r.id !== id);
    this.obstaclePolygons = this.obstaclePolygons.filter((p) => p.id !== id);
    this.grids = this.grids.filter((g) => g.id !== id);
    this.zones = this.zones.filter((z) => z.id !== id);
    this.points = this.points.filter((p) => p.id !== id);
    this.decor = this.decor.filter((d) => d.id !== id);
    this.colorZones = this.colorZones.filter((c) => c.id !== id);
    this.bakedObstacles = this.bakedObstacles.filter((b) => b.id !== id);
  }
}
