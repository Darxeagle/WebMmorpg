import { rectToPolygon, gridWallPolygons } from './geometry.js';
import { isVegetation } from '../model/vegetation.js';
import { compileVegetation } from './compileVegetation.js';
import { isGroundFeather, isGroundEdge, isGroundHeight, isGroundOrder } from '../model/MapModel.js';

/**
 * The drawn-look keys of one source obstacle (rect, polygon, grid) in the client file's fixed order `color`, `height`, `depth`; {} for an obstacle without them.
 * THE one place that maps the source field names to the client keys: the source holds `heightCm` / `depthCm` (a rect's own `height` is geometry), the
 * client file holds `height` / `depth`. Obstacles compiled without a drawn look stay exactly as before: `color` (the authored string, as is) is emitted only for a
 * drawn-look object, i.e. one that also has a height or a depth, or kind "Hole" (case-insensitive) - the stray colour of an ordinary kept obstacle never reaches the file.
 * `height`: finite, rounded to an integer, only when above 0. `depth`: finite, rounded to an integer, 0 kept (a Hole at ground level), only meaningful when present.
 * @param {{ kind?: unknown, color?: unknown, heightCm?: unknown, depthCm?: unknown }} s
 * @returns {{ color?: string, height?: number, depth?: number }}
 */
export function visualKeys(s) {
  const height = typeof s.heightCm === 'number' && Number.isFinite(s.heightCm) && Math.round(s.heightCm) > 0 ? Math.round(s.heightCm) : null;
  const depth = typeof s.depthCm === 'number' && Number.isFinite(s.depthCm) ? Math.round(s.depthCm) : null;
  const drawn = height !== null || depth !== null || (typeof s.kind === 'string' && s.kind.toLowerCase() === 'hole');
  // the optional look overrides of a drawn object, read by the client's ObjectZones (OVERRIDE_KEYS): the watercolour feather (px), the pooled edge and the ink line (px); absent = the kind's own
  const inRange = (v, lo, hi) => (drawn && typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  const feather = inRange(s.feather, 0, 255);
  const edge = inRange(s.edge, 0, 1.2);
  const outline = inRange(s.outline, 0, 16);
  const wobble = inRange(s.wobble, 0, 15.75);       // how far the outline wanders by hand (px, noise added to the distance in the shader: the polygon is untouched)
  const outlineVary = inRange(s.outlineVary, 0, 1);
  const vertexWobble = inRange(s.vertexWobble, 0, 30);       // how far the corners are nudged (px)       // how much the width of the ink line varies along it
  return {
    ...(drawn && typeof s.color === 'string' && s.color !== '' ? { color: s.color } : {}),
    ...(height !== null ? { height } : {}),
    ...(depth !== null ? { depth } : {}),
    ...(feather !== null ? { feather } : {}),
    ...(edge !== null ? { edge } : {}),
    ...(outline !== null ? { outline } : {}),
    ...(wobble !== null ? { wobble } : {}),
    ...(outlineVary !== null ? { outlineVary } : {}),
    ...(vertexWobble !== null ? { vertexWobble } : {}),
  };
}

/**
 * Compiles a MapModel into the client-facing map artifact: obstacle outlines as plain point lists
 * (for drawing over the terrain — no navmesh, no merged mesh, no NTS/Clipper, collision stays
 * server-authoritative, see compileMap.js) plus the map's colorZones passed straight through as
 * colored ground polygons the client fills directly (no rasterization — see this file's own history
 * for the earlier low-res raster approach this replaced).
 *
 * Vegetation (obstacle polygons with kind "Forest" or "Bushes", model/vegetation.js) is not drawn walls: it leaves `obstacles` here (and the bake that feeds
 * `bakedObstacles`, see bakeObstacles.js) and comes out as the optional keys `forests` and `bushes` instead (compileVegetation.js), after `decor`. It still
 * blocks, in the server file (compileMap.js), exactly like any other obstacle: a Forest does, a Bushes polygon that carries `passable` and `shootThrough` (as
 * its op stores them) blocks nothing.
 *
 * `cellPolygons`: the active location's own assigned Voronoi cell polygons (see
 * LocationsController.assignedCellPolygons) — threaded in by the caller (EditorController), same as
 * compileMap.js's own `cellPolygons` parameter. Used only to compute `center`, since there is no more
 * map-wide width/height for the client's house-facing heuristic to derive one from (see MapModel's own
 * header) — the bounding-box center of the assigned cells stands in for it instead.
 */
export function compileClientMap(mapModel, cellPolygons = []) {
  // kind/npc ride along for obstacles authored as houses (see CanvasView._drawHouse on the client) —
  // everything else about compilation (geometry, ground) is unchanged.
  // `group`: a small integer key (1..n, numbered in order of first appearance among the emitted obstacles) standing for the obstacle's map group
  // (`groupId`, a UUID of the editor / map-agent): obstacles with the same key belong together (the client merges the parts of one group into one
  // silhouette and never merges different groups). Omitted for an obstacle without a group; key order is points, kind, npc, color, height, depth, group (color / height / depth: see visualKeys).
  const groupKeys = new Map();
  const groupKey = (s) => {
    if (typeof s.groupId !== 'string' || s.groupId === '') return {};
    if (!groupKeys.has(s.groupId)) groupKeys.set(s.groupId, groupKeys.size + 1);
    return { group: groupKeys.get(s.groupId) };
  };
  const obstacles = [
    ...mapModel.obstacleRects.map((r) => ({ points: rectToPolygon(r), ...(r.kind ? { kind: r.kind } : {}), ...(r.npc ? { npc: r.npc } : {}), ...visualKeys(r), ...groupKey(r) })),
    ...mapModel.obstaclePolygons.filter((p) => !isVegetation(p)).map((p) => ({ points: p.points, ...(p.kind ? { kind: p.kind } : {}), ...(p.npc ? { npc: p.npc } : {}), ...visualKeys(p), ...groupKey(p) })),
    // Grid wall cells ride along as plain (kind/npc-less) obstacle outlines, one per cell — same
    // per-cell shape the server-side union sees (see compileMap.js), just not itself merged here
    // (this file never merges anything; collision/line-of-sight geometry stays server-authoritative).
    ...(mapModel.grids ?? []).flatMap((g) => gridWallPolygons(g).map((points) => ({ points, ...visualKeys(g) }))),
  ];

  // Pre-merged, colored obstacle polygons from the editor's "Bake Obstacles" action (see
  // navmesh/bakeObstacles.js) — plain pass-through, dropping the editor-only `id` (only needed there
  // for selection in the editor, see MapModel.findById/kindOf). Empty for a map that's never been baked,
  // in which case the client falls back to drawing `obstacles` above individually (see
  // client/src/view/CanvasView.js's _drawObstacles).
  const bakedObstacles = (mapModel.bakedObstacles ?? []).map((b) => ({ points: b.points, holes: b.holes ?? [], color: b.color }));

  // Plain pass-through, same idiom as bakedObstacles above — colorZones are always simple single-ring
  // polygons (see MapModel.addColorZone/addRoad), so there's no holes field to carry.
  // A ground zone is a polygon and a colour, nothing else: a stale `material` key on the input (an old source) is never emitted.
  // Key order is fixed (points, color, feather, edge, height, order) so the compiled file stays diff-friendly. `feather` (px) and `edge` (strength) are the zone's optional watercolour-edge
  // tuning, written only when the zone has them as numbers in range (absent = the client picks defaults from the colour). A road is one colorZones entry, so it carries its own.
  // `height` (cm) and `order` (integer) are the zone's relief and paint-order tie-breaker, written only when NON-ZERO and in range (so a map without relief compiles byte-identically).
  // The list is NOT reordered here: the client sorts by height, order, list position (see MapModel.groundPaintOrder).
  const ground = mapModel.colorZones.map((z) => ({
    points: z.points,
    color: z.color,
    ...(isGroundFeather(z.feather) ? { feather: z.feather } : {}),
    ...(isGroundEdge(z.edge) ? { edge: z.edge } : {}),
    ...(isGroundHeight(z.height) && z.height !== 0 ? { height: z.height } : {}),
    ...(isGroundOrder(z.order) && z.order !== 0 ? { order: z.order } : {}),
    ...(typeof z.outline === 'number' && Number.isFinite(z.outline) && z.outline > 0 && z.outline <= 16 ? { outline: z.outline } : {}),
    ...(z.relax === 0 ? { relax: 0 } : {}),       // 0 = the client's outline relaxation leaves this zone alone (drawn exactly as authored)
    ...(typeof z.vertexWobble === 'number' && Number.isFinite(z.vertexWobble) && z.vertexWobble > 0 && z.vertexWobble <= 30 ? { vertexWobble: z.vertexWobble } : {}),
    ...(typeof z.wobble === 'number' && Number.isFinite(z.wobble) && z.wobble > 0 && z.wobble <= 15.75 ? { wobble: z.wobble } : {}),
    ...(typeof z.outlineVary === 'number' && Number.isFinite(z.outlineVary) && z.outlineVary >= 0 && z.outlineVary <= 1 ? { outlineVary: z.outlineVary } : {}),   // the ink line round the zone in px (trees: the bottom layer)
    // `circles`: a flat list x, y, r, x, y, r ... of circle PRIMITIVES (whole numbers) that a client with a circle renderer draws instead of the polygon (which stays as the fallback outline). Client file
    // only: ground colour zones are never part of the server file, so the server does not know of it.
    ...(Array.isArray(z.circles) && z.circles.length >= 3 && z.circles.length % 3 === 0 && z.circles.every((v) => typeof v === 'number' && Number.isFinite(v)) ? { circles: z.circles.map((v) => Math.round(v)) } : {}),
  }));

  // Decor (billboard decoration objects, see model/decorRegistry.js): what the client needs to draw them and nothing else — no id, no name/group, and
  // none of the passable/shootThrough flags (collision is the server's business and is baked into server.geojson, see compileMap.js). `color` is the
  // intended colour (absent = the type's base colour), `scale` is written only when it is not 1 and `flip` only when true. Fixed key order
  // (type, x, y, color, scale, flip); the key `decor` is omitted when the map has none, so maps without decor compile exactly as before.
  const decor = (mapModel.decor ?? []).map((d) => ({
    type: d.type,
    x: d.x,
    y: d.y,
    ...(typeof d.color === 'string' && d.color !== '' ? { color: d.color } : {}),
    ...(typeof d.scale === 'number' && d.scale !== 1 ? { scale: d.scale } : {}),
    ...(d.flip === true ? { flip: true } : {}),
  }));

  // Vegetation: per kind (model/vegetation.js VEGETATION_KINDS) the merged, hole-filled pieces of the visible polygons, `{ points, color }` each, in the order
  // compileVegetation fixes: `forests`, then `bushes`. No plant positions (the client lays them out). A key is omitted when the map has no visible polygon of
  // its kind, so maps without one compile exactly as before.
  const vegetation = compileVegetation(mapModel);

  return {
    mapId: mapModel.mapId,
    name: mapModel.name,
    center: boundsCenter(cellPolygons),
    ...(typeof mapModel.look === 'string' && mapModel.look !== '' ? { look: mapModel.look } : {}),
    obstacles,
    bakedObstacles,
    ground,
    ...(decor.length > 0 ? { decor } : {}),
    ...vegetation,
  };
}

function boundsCenter(cellPolygons) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const points of cellPolygons) {
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0 };
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}
