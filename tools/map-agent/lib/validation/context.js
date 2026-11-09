// MapContext: ONE cached, immutable snapshot of a map + its territory that validation checks, queries and the travel
// field all hang off. The expensive parts (the compile bake, the walkable/obstacle regions, the eroded reachability
// components, the edge grids) are computed lazily, once, and shared.
//
// contextFor(model, territory) caches by CONTENT: sha256 of the serialised map + the territory fingerprint (a doc's
// own `hash` is not trusted because the live model may have uncommitted changes). The context works on a private
// deep copy of the model's data, so later changes to the caller's model can never leak into a cached context.
//
// Everything the context exposes is read-only data in world units (Y down).

import { AgentError } from '../kernel/errors.js';
import { sha256Hex } from '../kernel/hash.js';
import { serializeMap } from '../doc/serialize.js';
import { MapModel, unionPolygons } from '../bridge/editorBridge.js';
import { iterShapes, iterObstacles, iterBlockers } from '../doc/shapes.js';
import { buildOutputsCached, decorCompileError } from '../compile/compileWorking.js';
import { registryForModel, registryKey } from '../decor/registry.js';
import { findSpawn } from '../kernel/contract.js';
import { coverageOf } from '../territory/coverage.js';
import { Domain } from '../geom/visibility.js';
import { analyzeReach } from './reach.js';
import { boundsOfRegions } from '../geom/poly.js';
import { indexEx, pointInEx } from '../geom/region.js';

/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

/**
 * @typedef {object} BuildResult
 * @property {boolean} ok
 * @property {import('../compile/compileWorking.js').BuiltOutputs} [value]
 * @property {Error} [error] what buildOutputs threw (CMP-001 AgentError for an empty territory, anything else is a bug/bad data)
 */

/** Why a map was not compiled: some shape has a non-finite coordinate (the checks report it as schema.number_invalid). */
export class NonFiniteGeometryError extends Error {
  constructor() {
    super('a shape has a non-finite coordinate, so the map was not compiled (see schema.number_invalid)');
    this.name = 'NonFiniteGeometryError';
  }
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const finitePoints = (points) => !Array.isArray(points) || points.every((p) => p && finite(p.x) && finite(p.y));

/** True when any obstacle / zone / point / decor / colour zone / baked obstacle / navMeshPadding has a non-finite number. */
export function hasNonFiniteGeometry(model) {
  if (!finite(model.navMeshPadding)) return true;
  for (const r of [...model.obstacleRects, ...model.grids]) {
    if (!finite(r.centerX) || !finite(r.centerY) || !finite(r.width) || !finite(r.height) || !finite(r.rotationDeg)) return true;
    if (r.cellSize !== undefined && !finite(r.cellSize)) return true;
  }
  for (const p of [...model.points, ...model.decor]) if (!finite(p.x) || !finite(p.y)) return true;
  for (const d of model.decor) if (d.scale !== undefined && !finite(d.scale)) return true;
  for (const s of [...model.obstaclePolygons, ...model.zones, ...model.colorZones, ...model.bakedObstacles]) {
    if (!finitePoints(s.points)) return true;
    for (const h of s.holes ?? []) if (!finitePoints(h)) return true;
  }
  return false;
}

export class MapContext {
  /**
   * Prefer contextFor(). `model`/`extras` are used as given (contextFor hands over a private copy).
   * @param {{ model: import('../bridge/editorBridge.js').MapModel, extras?: Record<string, unknown>, territory: import('../territory/Territory.js').Territory|null, mapId?: string|null, key?: string, decorRegistry?: import('../decor/registry.js').DecorRegistry|null, decorError?: Error|null }} init
   *   `decorRegistry`: the decor registry of a map that has decor (null for a map without decor, or when it could not be read: then `decorError` says why)
   */
  constructor({ model, extras = {}, territory, mapId = null, key = '', decorRegistry = null, decorError = null }) {
    this.model = model;
    this.extras = extras;
    /** @type {import('../decor/registry.js').DecorRegistry|null} */
    this.decorRegistry = decorRegistry;
    /** @type {Error|null} a DecorRegistryError: the registry a map with decor needs is missing or invalid */
    this.decorError = decorError;
    /** @type {import('../territory/Territory.js').Territory|null} */
    this.territory = territory;
    /** The folder id of the map (what the file name must match) or null when unknown. */
    this.mapId = mapId;
    this.key = key;
    this._memo = new Map();
  }

  /** Computes `fn()` once per key and keeps the result. @template T @param {string} key @param {() => T} fn @returns {T} */
  memo(key, fn) {
    if (!this._memo.has(key)) this._memo.set(key, fn());
    return this._memo.get(key);
  }

  get padding() {
    return this.model.navMeshPadding;
  }

  /** Every shape in painter order (shapes.js). @returns {import('../doc/shapes.js').Shape[]} */
  get shapes() {
    return this.memo('shapes', () => [...iterShapes(this.model, this.decorTypes)]); // decor shapes carry their footprint when the registry is known
  }

  /** Raw obstacle polygons with their source shapes. */
  get obstaclePolygons() {
    return this.memo('obstaclePolygons', () => [...iterObstacles(this.model)]);
  }

  /** Territory as ExPolygons (union of its polygons); [] without a territory. @returns {ExPolygon[]} */
  get territoryEx() {
    return this.memo('territoryEx', () => (this.territory ? this.territory.unionRegion : []));
  }

  /** The pure compile of this map inside its territory (cached, never throws). @returns {BuildResult} */
  get built() {
    return this.memo('built', () => {
      if (!this.territory) return { ok: false, error: new AgentError('TERR-005', 'the map has no territory', { where: { kind: 'territory' } }) };
      // Clipper must never see NaN / Infinity (it can loop forever): such a map is not compiled at all, and
      // schema.number_invalid reports the shapes at fault
      if (hasNonFiniteGeometry(this.model)) return { ok: false, error: new NonFiniteGeometryError() };
      if (this.decorError) return { ok: false, error: decorCompileError(this.decorError) };
      try {
        return { ok: true, value: buildOutputsCached(this.model, this.territory.polygons, this.decorRegistry) };
      } catch (err) {
        return { ok: false, error: err };
      }
    });
  }

  /** Navmesh walkable area (territory inset by padding minus padded obstacles) as ExPolygons; [] when compile failed. @returns {ExPolygon[]} */
  get walkable() {
    return this.memo('walkable', () => (this.built.ok ? this.built.value.walkableEx : []));
  }

  /**
   * The SIGHT geometry as ExPolygons: the merged obstacles that are not `shootThrough` plus the footprints of the decor that is not shoot-through
   * (the "obstacles" layer of the server file, what line of sight tests). NOT "everything that blocks walking": that is movementUnion.
   * @returns {ExPolygon[]}
   */
  get obstacleUnion() {
    return this.memo('obstacleUnion', () => (this.built.ok ? this.built.value.obstacleEx : []));
  }

  /** The registry types of the decor of this map (DecorRegistry.decorTypes), undefined without a registry. */
  get decorTypes() {
    return this.decorRegistry?.decorTypes;
  }

  /**
   * Everything that stops WALKING, with its source shape (shapes.js iterBlockers): the obstacles that are not `passable` and the footprints of the decor that is
   * not passable. The raw shapes that name a blocked gap or a blocked road.
   */
  get blockers() {
    return this.memo('blockers', () => [...iterBlockers(this.model, this.decorTypes)]);
  }

  /**
   * The MOVEMENT geometry as ExPolygons: the merged blockers before the navmesh padding, i.e. what a "sealed gap", a road through a wall or a point inside a wall
   * is judged against. Equal to obstacleUnion (and not computed again) on a map where nothing is passable or shoot-through and there is no decor.
   * @returns {ExPolygon[]}
   */
  get movementUnion() {
    return this.memo('movementUnion', () => {
      if (!this.built.ok) return [];
      const m = this.model;
      const plain = m.decor.length === 0 && ![...m.obstacleRects, ...m.obstaclePolygons, ...m.grids].some((s) => s.passable === true || s.shootThrough === true);
      return plain ? this.obstacleUnion : unionPolygons(this.blockers.map((b) => b.polygon));
    });
  }

  /**
   * Every non-derived shape measured against the territory, ONCE (territory/coverage.js coverageOf: the same numbers the
   * territory command, the ops territory policy and the preview use); [] without a territory. The terr.* checks and
   * `query measure` only apply their own thresholds to these entries.
   * @returns {import('../territory/coverage.js').CoverageEntry[]}
   */
  get coverage() {
    return this.memo('coverage', () => (this.territory ? coverageOf(this.territory, this.shapes) : []));
  }

  /** The coverage entry of a shape view of `ctx.shapes` (undefined without a territory). @returns {Map<object, import('../territory/coverage.js').CoverageEntry>} */
  get coverageByShape() {
    return this.memo('coverageByShape', () => new Map(this.coverage.map((e) => [e.shape, e])));
  }

  /** indexEx() of the walkable area (see region.localEx). */
  get walkableIndex() {
    return this.memo('walkableIndex', () => indexEx(this.walkable));
  }

  /**
   * Is `p` on walkable ground? ONE implementation, two named semantics:
   *   isWalkable(p)                    EXACT closed region (the server's Contains: the boundary counts) - where a player can stand
   *   isWalkable(p, { tolerance: t })  also within `t` units of the navmesh edge - the validator's slack (reach.POINT_TOLERANCE, 1
   *                                    unit) for integer coordinates against a 0.01-resolution bake; `reach.walkableAt` is this
   * @param {Point} p
   * @param {{ tolerance?: number }} [opts]
   */
  isWalkable(p, { tolerance = 0 } = {}) {
    if (this.walkable.length === 0) return false;
    if (tolerance > 0) return pointInEx(this.walkable, p, tolerance, this.memo('walkableExBounds', () => this.walkableIndex.map((e) => e.bounds))) >= 0;
    return this.walkableDomain.contains(p);
  }

  /** indexEx() of the part of the walkable area Spawn can reach. */
  get spawnRegionIndex() {
    return this.memo('spawnRegionIndex', () => indexEx(this.reach.spawnRegion));
  }

  /** indexEx() of the movement geometry (see movementUnion). */
  get movementIndex() {
    return this.memo('movementIndex', () => indexEx(this.movementUnion));
  }

  get walkableBounds() {
    return this.memo('walkableBounds', () => boundsOfRegions(this.walkable));
  }

  /** Edge-gridded walkable area for exact segment tests / paths. @returns {Domain} */
  get walkableDomain() {
    return this.memo('walkableDomain', () => new Domain(this.walkable));
  }

  /** Edge-gridded merged obstacles for line of sight. @returns {Domain} */
  get obstacleDomain() {
    return this.memo('obstacleDomain', () => new Domain(this.obstacleUnion));
  }

  /** Edge-gridded movement geometry (distance to the nearest wall, where a road crosses one). @returns {Domain} */
  get movementDomain() {
    return this.memo('movementDomain', () => new Domain(this.movementUnion));
  }

  /** The first point named exactly "Spawn" (what the server finds), or null. @returns {{ id: string, name: string, kind: string, x: number, y: number }|null} */
  get spawn() {
    return this.memo('spawn', () => findSpawn(this.model));
  }

  /** Reachability analysis from Spawn (components of the walkable area eroded by 0.5 unit). */
  get reach() {
    return this.memo('reach', () => analyzeReach(this));
  }

  /** The walkable area eroded by `r` (round joins), cached per radius. @param {number} r @returns {ExPolygon[]} */
  eroded(r) {
    return this.memo(`eroded:${r}`, () => this.reach.erode(r));
  }
}

const CACHE_LIMIT = 6;
/** @type {Map<string, MapContext>} */
const cache = new Map();

/** Content key of a map + territory: the same content always yields the same key. */
export function contentKey(text, territory) {
  return `${sha256Hex(text)}|${territory ? territory.fingerprint : 'no-territory'}`;
}

/**
 * The cached MapContext of a map's CURRENT content. The model is serialised, hashed and (on a cache miss) re-parsed
 * into a private copy, so the result never aliases the caller's model.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../territory/Territory.js').Territory|null} territory
 * @param {{ extras?: Record<string, unknown>, mapId?: string|null, decorRegistry?: import('../decor/registry.js').DecorRegistry|string|null }} [opts]
 *   `decorRegistry`: the decor registry (or its file) a map with decor is compiled and checked against; nothing = the default place. Read only for a map that has decor.
 * @returns {MapContext}
 */
export function contextFor(model, territory, { extras = {}, mapId = null, decorRegistry: decorSource = null } = {}) {
  const text = serializeMap(model, extras);
  const { registry, error } = registryForModel(model, decorSource);
  // the registry is part of the content: another footprint or flag changes the bake, a registry that cannot be read changes the findings
  const key = contentKey(text, territory) + `|${mapId ?? ''}` + (registry || error ? `|decor:${registryKey(registry) || error.reason}` : '');
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  // a deep copy of the data fields: neither a JSON round trip (NaN -> null -> 0) nor MapModel.fromJSON (rounds every
  // coordinate) is used, because schema.number_invalid / schema.coord_not_integer must see the values as they are
  const snapshot = Object.assign(new MapModel(), structuredClone(model.toJSON()));
  // a grid without a walls array would make the shape view throw; the missing cells count as floor (schema.grid_walls reports it)
  for (const g of snapshot.grids) if (!Array.isArray(g.walls)) g.walls = [];
  const ctx = new MapContext({ model: snapshot, extras: structuredClone(extras), territory, mapId, key, decorRegistry: registry, decorError: error });
  cache.set(key, ctx);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return ctx;
}

/** Drops every cached context (tests; memory). */
export function clearContextCache() {
  cache.clear();
}

/** Number of cached contexts (tests). */
export function contextCacheSize() {
  return cache.size;
}
