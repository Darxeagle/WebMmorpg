// Headless "Save All": the equivalent of EditorController._onSaveAll for a working copy with an explicit
// territory. It never reads world-layout.json and never refuses because of validation findings.
//
//   buildOutputs(model, polygons, decorRegistry?)   PURE: bake obstacles per colour (forests and bushes excluded: they are drawn by the client file's `forests` / `bushes`), compileMap + compileClientMap, stats.
//                                   No commit, no file writes: validation/preview/query use this when they need
//                                   the navmesh or the baked obstacles without touching the working copy.
//                                   A map with decor is compiled against the decor registry (a registry, a file or
//                                   nothing = the default place, lib/decor/registry.js); the registry is not read
//                                   for a map without decor. A missing registry or an unknown decor type is CMP-003.
//   compileWorking({doc, territory}) the "Save All" step:
//     1. guard: an empty territory is a HARD ERROR (compile-map.mjs silently bakes an empty navmesh in that case)
//     2. buildOutputs; guard: an empty walkable area is a hard error too
//     3. store the baked obstacles in map.json as a journaled step (so map.json is what Save All would have
//        written; navMesh polygons are NOT stored: compileMap recomputes them and the real map keeps it empty)
//     4. write out/<id>.server.geojson and out/<id>.client.json (JSON.stringify, no indentation, like MapIO)
//
// Deterministic: compiling twice on the same input yields byte-identical files (the second compile finds
// map.json already up to date and commits nothing).

import { compileMap, compileClientMap, polygonBounds, VEGETATION_KINDS } from '../bridge/editorBridge.js';
import { AgentError } from '../kernel/errors.js';
import { diag, asciiSafe } from '../kernel/diagnostics.js';
import { sha256Hex } from '../kernel/hash.js';
import * as fsx from '../kernel/fsStore.js';
import { exFromMultiPolygon } from '../geom/region.js';
import { isInvisible, isVisualCut } from '../doc/shapes.js';
import { DecorRegistryError, registryForModel, registryKey } from '../decor/registry.js';
import { bakeByColor } from './bakeByColor.js';

/**
 * @typedef {object} CompileStats
 * @property {number} navMeshPadding
 * @property {{ polygons: number, holes: number, bounds: import('../geom/poly.js').Bounds|null }} walkable bounds = outer rings of the navmesh
 * @property {{ polygons: number }} obstacleUnion
 * @property {number} bakedObstacles
 * @property {string[]} bakedColors
 * @property {number} obstacles raw obstacle outlines in the client file (the vegetation is not among them)
 * @property {number} ground colorZones in the client file
 * @property {number} decor decor objects in the client file
 * @property {string} look the map's look as the client file states it ('' = none)
 * @property {number} holes drawn-only Hole cut-outs among the client file's obstacles (kind Hole, isVisualCut)
 * @property {number} withHeight obstacles in the client file that carry a height
 * @property {number} forests merged forest pieces in the client file (`forests`)
 * @property {number} bushes merged bushes pieces in the client file (`bushes`)
 * @property {number} zones
 * @property {number} points
 * @property {{ x: number, y: number }} center client `center` (bounding-box centre of the territory)
 *
 * @typedef {object} BuiltOutputs
 * @property {import('./bakeByColor.js').BakedObstacle[]} baked
 * @property {object} server the server GeoJSON FeatureCollection
 * @property {object} client the client map object
 * @property {import('../geom/poly.js').ExPolygon[]} walkableEx the navmesh walkable area (server feature 0) as regions
 * @property {import('../geom/poly.js').ExPolygon[]} obstacleEx the merged raw obstacles (server feature 1) as regions
 * @property {string} serverText JSON.stringify(server)
 * @property {string} clientText JSON.stringify(client)
 * @property {CompileStats} stats
 *
 * @typedef {object} CompileResult
 * @property {string} serverText contents of out/<id>.server.geojson
 * @property {string} clientText contents of out/<id>.client.json
 * @property {string} serverPath
 * @property {string} clientPath
 * @property {boolean} mapUpdated true when map.json changed (baked obstacles refreshed)
 * @property {number} rev map revision after compile
 * @property {string} hash map hash after compile
 * @property {CompileStats} stats
 * @property {import('../kernel/diagnostics.js').Diagnostic[]} diagnostics
 */

/** True when `territory.polygons` has at least one polygon with 3+ vertices. Works on plain objects too. */
export function territoryUsable(territory) {
  const polys = territory?.polygons;
  return Array.isArray(polys) && polys.length > 0 && polys.some((p) => Array.isArray(p) && p.length >= 3);
}

function assertTerritoryUsable(territory) {
  if (!territoryUsable(territory)) {
    throw new AgentError('CMP-001', 'the territory is empty: compiling would bake an empty walkable navmesh', {
      where: { kind: 'territory' },
      hint: 'give the map a territory first: territory <map> set <spec>',
    });
  }
}

function collectStats(model, client, walkableEx, obstacleEx) {
  const outer = walkableEx.flatMap((ex) => ex.points);
  return {
    navMeshPadding: model.navMeshPadding,
    walkable: {
      polygons: walkableEx.length,
      holes: walkableEx.reduce((n, ex) => n + ex.holes.length, 0),
      bounds: outer.length > 0 ? polygonBounds(outer) : null,
    },
    obstacleUnion: { polygons: obstacleEx.length },
    bakedObstacles: client.bakedObstacles.length,
    bakedColors: [...new Set(client.bakedObstacles.map((b) => b.color))],
    obstacles: client.obstacles.length,
    ground: client.ground.length,
    decor: (client.decor ?? []).length,
    look: client.look ?? '',
    holes: client.obstacles.filter(isVisualCut).length,
    withHeight: client.obstacles.filter((o) => typeof o.height === 'number').length,
    ...Object.fromEntries(Object.values(VEGETATION_KINDS).map(({ key }) => [key, (client[key] ?? []).length])), // forests, bushes: merged pieces per vegetation key
    zones: model.zones.length,
    points: model.points.length,
    center: client.center,
  };
}

/**
 * The map as a CLIENT sees it: a plain view whose raw obstacles (rects, polygons, grids) leave out the invisible ones. compileClientMap prints
 * `obstacles` from these arrays, so an invisible barrier leaves no trace in the client file; the editor core is not touched. The SERVER outputs are
 * built from the full view (they must block).
 * @param {object} view plain model data (model.toJSON() plus the baked obstacles)
 */
function clientView(view) {
  const visible = (list) => (list ?? []).filter((s) => !isInvisible(s));
  return { ...view, obstacleRects: visible(view.obstacleRects), obstaclePolygons: visible(view.obstaclePolygons), grids: visible(view.grids) };
}

/** The CMP-003 error of a decor registry problem (missing, unreadable, invalid), of a decor type the registry lacks or of a decor object with a position or scale that cannot be compiled. @param {DecorRegistryError} err */
export function decorCompileError(err) {
  const ofTheMap = err.reason === 'unknown_type' || err.reason === 'bad_decor';
  return new AgentError('CMP-003', asciiSafe(err.message), {
    where: ofTheMap ? { kind: 'map' } : { kind: 'file', name: 'decor_registry.json' },
    hint: err.reason === 'unknown_type'
      ? 'query <map> decor lists the types; give the decor a listed type with shape.set { fields: { type } } or delete it'
      : err.reason === 'bad_decor'
        ? 'validate names the object (schema.number_invalid, schema.decor); fix its x / y / scale with shape.set or delete it'
        : 'the toolkit reads <shared dir>/decor_registry.json (version 1: groups -> types) or the file in env MAP_AGENT_DECOR; a map with decor cannot be compiled without it',
  });
}

/**
 * The registry a compile of `model` reads: null for a map without decor (nothing is read), else the resolved registry.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../decor/registry.js').DecorRegistry|string|null|undefined} source a registry, its file, or nothing for the default place
 * @throws {AgentError} CMP-003
 */
function registryOf(model, source) {
  const { registry, error } = registryForModel(model, source);
  if (error) throw decorCompileError(error);
  return registry;
}

/**
 * Pure compile: obstacles baked per colour, server geojson, client json and stats for `model` inside
 * `polygons` (a territory's polygons). Does not touch the model, the working copy or the disk. Throws
 * CMP-001 for an empty territory but does NOT treat an empty walkable area as an error (compileWorking does).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../geom/poly.js').Point[][]} polygons
 * @param {import('../decor/registry.js').DecorRegistry|string|null} [decorRegistry] only read when the map has decor
 * @returns {BuiltOutputs}
 * @throws {AgentError} CMP-001 empty territory, CMP-003 decor registry problem
 */
export function buildOutputs(model, polygons, decorRegistry = null) {
  assertTerritoryUsable({ polygons });
  const registry = registryOf(model, decorRegistry);
  buildStats.runs += 1;
  const baked = bakeByColor(model);
  // compileMap/compileClientMap only read plain data off the model, so a plain view with the fresh baked
  // obstacles is enough and the live model stays untouched
  const view = { ...model.toJSON(), bakedObstacles: baked };
  // every obstacle that is not `passable` stops walking and every one that is not `shootThrough` stops shots (invisible ones included), and so do the footprints of the decor
  let server;
  try {
    server = compileMap(view, polygons, { decorTypes: registry?.decorTypes });
  } catch (err) {
    if (err instanceof DecorRegistryError) throw decorCompileError(err);
    throw err;
  }
  const client = compileClientMap(clientView(view), polygons); // what is drawn: invisible obstacles are left out
  // the server GeoJSON is a FeatureCollection whose first two features are the walkable area and the merged obstacles: read
  // them into regions here, once, instead of every consumer indexing features[0] / features[1] and re-parsing rings
  const walkableEx = exFromMultiPolygon(server.features[0].geometry.coordinates);
  const obstacleEx = exFromMultiPolygon(server.features[1].geometry.coordinates);
  return { baked, server, client, serverText: JSON.stringify(server), clientText: JSON.stringify(client), walkableEx, obstacleEx, stats: collectStats(model, client, walkableEx, obstacleEx) };
}

/** How many bakes are kept (a bake holds both GeoJSON texts: megabytes on a big map). */
const BUILD_CACHE_LIMIT = 3;
/** @type {Map<string, BuiltOutputs>} */
const buildCache = new Map();

/** Counts the real bakes of this process (a test hook: "validate + preview + publish bake once" is asserted through it). */
export const buildStats = { runs: 0 };

/**
 * Key of a bake: everything the bake reads. The saved baked obstacles and the stored navMesh are NOT read (buildOutputs
 * replaces them), so committing a compile's baked obstacles does not invalidate the bake it came from. A map with decor also
 * reads the decor registry (footprints and flags of its types): the registry's key is part of the key, so a retuned type never serves a stale bake.
 */
function bakeKey(model, polygons, registry) {
  const { bakedObstacles, navMesh, ...read } = model.toJSON();
  return sha256Hex(JSON.stringify([read, polygons, registryKey(registry)]));
}

/**
 * buildOutputs, but the same input is baked ONCE: validation, query, the heat field, the preview and publish all go
 * through here, so a publish (compile -> validate -> preview) and a preview with heat + issues bake the map a single time.
 * The returned object is shared and read-only. Failures are not cached.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../geom/poly.js').Point[][]} polygons
 * @param {import('../decor/registry.js').DecorRegistry|string|null} [decorRegistry] only read when the map has decor
 * @returns {BuiltOutputs}
 */
export function buildOutputsCached(model, polygons, decorRegistry = null) {
  const registry = registryOf(model, decorRegistry);
  const key = bakeKey(model, polygons, registry);
  const hit = buildCache.get(key);
  if (hit) {
    buildCache.delete(key);
    buildCache.set(key, hit);
    return hit;
  }
  const built = buildOutputs(model, polygons, registry);
  buildCache.set(key, built);
  while (buildCache.size > BUILD_CACHE_LIMIT) buildCache.delete(buildCache.keys().next().value);
  return built;
}

/** The cached bake of this input, or null when there is none (never bakes). @returns {BuiltOutputs|null} */
export function peekBuilt(model, polygons, decorRegistry = null) {
  const { registry, error } = registryForModel(model, decorRegistry);
  return error ? null : (buildCache.get(bakeKey(model, polygons, registry)) ?? null);
}

/** Drops every cached bake (tests; memory). */
export function clearBuildCache() {
  buildCache.clear();
}

/**
 * Compiles a working copy ("Save All"). Commits the refreshed baked obstacles (journaled) when they changed.
 * Call it inside the work-dir lock (the command runner does).
 * @param {{ doc: import('../doc/MapDocument.js').MapDocument, territory: { polygons: import('../geom/poly.js').Point[][], fingerprint?: string }, now?: () => Date, write?: boolean, decorRegistry?: import('../decor/registry.js').DecorRegistry|string|null }} args
 *   `write: false` skips the out/ files and the meta record but still commits the baked obstacles. `decorRegistry`: the decor registry (or its file) a map with decor is compiled against.
 * @returns {CompileResult}
 * @throws {AgentError} CMP-001 empty territory, CMP-002 empty walkable area, CMP-003 decor registry problem
 */
export function compileWorking({ doc, territory, now = () => new Date(), write = true, decorRegistry = null }) {
  assertTerritoryUsable(territory);
  const model = doc.model;
  let built = buildOutputsCached(model, territory.polygons, decorRegistry);
  if (built.walkableEx.length === 0) {
    throw new AgentError('CMP-002', `the walkable area is empty: the territory inset by navMeshPadding ${model.navMeshPadding} minus all obstacles leaves nothing`, {
      where: { kind: 'territory' },
      hint: 'check the territory size against navMeshPadding and look for obstacles that cover it',
    });
  }

  model.bakedObstacles = built.baked;
  const commit = doc.commit('compile: bake obstacles by colour');
  if (commit.canonicalized) built = buildOutputsCached(model, territory.polygons, decorRegistry);

  const diagnostics = [];
  if (commit.changed) diagnostics.push(diag('CMP-101', `map.json updated: ${built.baked.length} baked obstacle polygon(s) (rev ${commit.rev})`, { where: { kind: 'file', name: 'map.json' } }));

  const { server: serverPath, client: clientPath } = doc.paths;
  if (write) {
    fsx.writeFileAtomic(serverPath, built.serverText);
    fsx.writeFileAtomic(clientPath, built.clientText);
    // a map with decor was baked against a registry: its key says which one, so a retuned type shows up as a stale compile (`info`); no key for a map without decor
    const decorRegistryKey = registryKey(registryForModel(model, decorRegistry).registry);
    doc.setMeta({
      compiled: {
        rev: doc.rev,
        hash: doc.hash,
        fingerprint: territory.fingerprint ?? null,
        ...(decorRegistryKey !== '' ? { decorRegistryKey } : {}),
        at: now().toISOString(),
        serverSha256: sha256Hex(built.serverText),
        clientSha256: sha256Hex(built.clientText),
        serverBytes: Buffer.byteLength(built.serverText),
        clientBytes: Buffer.byteLength(built.clientText),
      },
    });
    doc.journalEvent('compile', commit.changed ? 'compile (map.json updated)' : 'compile (unchanged)', { mapUpdated: commit.changed });
  }

  return {
    serverText: built.serverText,
    clientText: built.clientText,
    serverPath,
    clientPath,
    mapUpdated: commit.changed,
    rev: doc.rev,
    hash: doc.hash,
    stats: built.stats,
    diagnostics,
  };
}
