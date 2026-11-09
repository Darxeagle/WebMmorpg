// Headless equivalent of the map editor's "Compile" + "Compile Client" buttons (see MapIO.js), for
// authoring/regenerating a map's runtime artifacts without opening a browser — e.g. from a script or
// agent that just wrote/edited shared/maps/<mapId>/<mapId>.json by hand. Both compile functions only
// read plain data off the model (no MapModel methods needed), so the raw parsed JSON is enough input,
// compileClientMap relies on.
//
// `cellPolygons` (bakeNavMesh.js's walkable-base shape, and compileClientMap's `center`) is NOT optional
// — since the Voronoi world-layer refactor, a map's own bounds are no longer a width/height rectangle at
// all, just "whatever Voronoi cells the World tab assigned it" (see bakeNavMesh.js's own header), so
// compileMap/compileClientMap's `cellPolygons = []` default silently bakes a completely EMPTY walkable
// navmesh — not a smaller-than-expected one, an empty MultiPolygon with zero sub-geometries. This script
// used to call both compile functions with that default every time, meaning every map ever compiled
// through this CLI got a broken, un-walkable server geojson — the editor's
// own EditorController._onSaveAll (see there) never hits this because it always threads real
// `locationsController.assignedCellPolygons(map)` through. This headlessly reproduces that: load the
// same dev-only `world-layout.json` sidecar WorldLayoutIO reads (see LocationsController.getField /
// assignedCellPolygons), rebuild the field via the identical pure buildVoronoiField(cellSize, seed), and
// union every cell currently assigned to ANY location — the map-editor is hardcoded single-map today
// (see EditorController's own DEFAULT_MAP_ID = 'hearthfield'), so "every assigned cell" and "this
// mapId's own active-location cells" are the same set for as long as that stays true. If world-layout.json
// is missing (e.g. a fresh checkout, or a legacy non-city map with no Locations-tab content), this falls
// back to `cellPolygons = []` exactly like before — same (still-broken-if-actually-cell-based) behavior
// as prior to this fix, not a regression for that case.
//
// A map with `decor` (billboard decoration objects) is compiled against the public decor registry, <shared dir>/decor_registry.json: the footprint of
// every decor type is what the navmesh and the sight layer see of it (see navmesh/decorFootprint.js). A missing or invalid registry, or a decor
// type the registry lacks, stops the script before anything is written — a silent empty footprint would bake a wrong navmesh.
//
// Usage: node tools/map-editor/scripts/compile-map.mjs <mapId> [--shared <dir>]
//   --shared <dir>   the maps directory to read <mapId>/<mapId>.json and decor_registry.json from and to write the two outputs into
//                    (default shared/maps of this repo; env MAP_AGENT_SHARED is read as well) — point it at a scratch copy to try a compile
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { compileMap } from '../src/navmesh/compileMap.js';
import { compileClientMap } from '../src/navmesh/compileClientMap.js';
import { buildVoronoiField } from '../src/locations/voronoi.js';
import { DECOR_REGISTRY_FILE, DecorRegistryError, parseDecorRegistry } from '../src/model/decorRegistry.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const sharedFlag = args.indexOf('--shared');
const sharedArg = sharedFlag >= 0 ? args.splice(sharedFlag, 2)[1] : undefined;
const mapId = args[0];

if (!mapId || mapId.startsWith('--')) {
  console.error('Usage: node tools/map-editor/scripts/compile-map.mjs <mapId> [--shared <dir>]');
  process.exit(1);
}

const sharedDir = resolve(sharedArg || process.env.MAP_AGENT_SHARED || join(__dirname, '../../../shared/maps'));
const mapDir = join(sharedDir, mapId);
const jsonPath = join(mapDir, `${mapId}.json`);

if (!existsSync(jsonPath)) {
  console.error(`Not found: ${jsonPath} — author it first (map editor's Save, or by hand).`);
  process.exit(1);
}

const mapModel = JSON.parse(readFileSync(jsonPath, 'utf8'));

// See this file's own header — same world-layout.json WorldLayoutIO/LocationsController.getField read,
// same pure buildVoronoiField(cellSize, seed) the editor itself uses, read directly off disk here since
// there's no browser `fetch`/dev server in this headless context.
function loadCellPolygons() {
  const worldLayoutPath = join(__dirname, '../world-layout.json');
  if (!existsSync(worldLayoutPath)) return [];
  const worldLayout = JSON.parse(readFileSync(worldLayoutPath, 'utf8'));
  const cellSize = worldLayout.cellSize ?? 4000;
  const seed = worldLayout.seed ?? 1;
  const assignments = worldLayout.assignments ?? {};
  const field = buildVoronoiField(cellSize, seed);
  return Object.keys(assignments)
    .map((cellIndex) => field.cells[Number(cellIndex)])
    .filter((cell) => cell && cell.points.length >= 3)
    .map((cell) => cell.points);
}

// The decor registry is read only for a map that has decor; compileMap/bakeNavMesh then throw on a decor type it lacks.
function loadCompileOptions() {
  if (!Array.isArray(mapModel.decor) || mapModel.decor.length === 0) return {};
  const registryPath = join(sharedDir, DECOR_REGISTRY_FILE);
  if (!existsSync(registryPath)) throw new DecorRegistryError(`the map has decor, but the decor registry ${registryPath} does not exist`, { reason: 'missing', file: registryPath });
  return { decorTypes: parseDecorRegistry(JSON.parse(readFileSync(registryPath, 'utf8')), { source: registryPath }).decorTypes };
}

const cellPolygons = loadCellPolygons();

// Both outputs are compiled before either is written: a decor problem must not leave one fresh file next to one stale one.
let geoJson;
let clientMap;
try {
  geoJson = compileMap(mapModel, cellPolygons, loadCompileOptions());
  clientMap = compileClientMap(mapModel, cellPolygons);
} catch (err) {
  if (!(err instanceof DecorRegistryError)) throw err;
  console.error(`Not compiled: ${err.message}`);
  process.exit(1);
}

const serverPath = join(mapDir, `${mapId}.server.geojson`);
writeFileSync(serverPath, JSON.stringify(geoJson));
console.log('Wrote', serverPath);

const clientPath = join(mapDir, `${mapId}.client.json`);
writeFileSync(clientPath, JSON.stringify(clientMap));
console.log('Wrote', clientPath);
