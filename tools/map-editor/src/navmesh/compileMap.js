import { bakeNavMesh } from './bakeNavMesh.js';
import { collectSightPolygons, unionPolygons } from './obstacleUnion.js';

// GeoJSON (RFC 7946) requires each ring's first and last position to match; our internal Clipper-derived
// rings are implicitly closed (no repeated point), so this appends it and flips [x,y] -> [x,y] pairs.
function ringToGeoJson(points) {
  const coords = points.map((p) => [p.x, p.y]);
  coords.push(coords[0]);
  return coords;
}

function exPolygonsToMultiPolygonCoords(exPolygons) {
  return exPolygons.map((ex) => [ringToGeoJson(ex.points), ...ex.holes.map(ringToGeoJson)]);
}

/** Unions everything that blocks sight in the map (see collectSightPolygons) into a minimal set of merged polygons (with holes for any enclosed courtyard), via Clipper — no offsetting, just boolean union. */
function unionObstacles(mapModel, options) {
  return unionPolygons(collectSightPolygons(mapModel, options));
}

/**
 * Compiles a MapModel into the runtime-ready GeoJSON FeatureCollection the server loads (see
 * server/src/Data/MapData.cs) — distinct from the editor's own save format (MapIO.save), which keeps
 * raw, individually-editable obstacles/zones. Here everything is pre-merged/pre-baked so the server
 * only ever deserializes finished NetTopologySuite geometries, no per-load geometry work:
 *   - "walkable": the baked navmesh (the union of `cellPolygons` inset by padding, minus
 *     obstacles+padding), as a MultiPolygon with holes — see bakeNavMesh.js's own header for why this
 *     is no longer a map-wide rectangle.
 *   - "obstacles": everything that blocks sight (every obstacle that is not `shootThrough`, plus the footprints
 *     of the decor that is not `shootThrough`) unioned into a minimal merged MultiPolygon, used for line-of-sight
 *     (which — unlike movement — must NOT be padded; seeing just past a corner is expected). The "walkable" layer
 *     above is built from the other set: everything that is not `passable`.
 *   - one "zone" Feature per authored zone.
 *   - one "point" Feature per authored point (e.g. an NPC home marker).
 *   - one "meta" Feature (a Point, arbitrarily) carrying mapId/name as properties.
 *
 * `cellPolygons`: the active location's own assigned Voronoi cell polygons (see
 * LocationsController.assignedCellPolygons) — threaded in by the caller (EditorController) since this
 * module itself only ever sees a plain MapModel, never LocationsController.
 *
 * `options.decorTypes` (DecorRegistry.decorTypes: id -> { passable, shootThrough, footprint }) is required when the map has decor — the
 * footprints are what the navmesh and the sight layer see of it. A missing table or an unknown decor type throws (see decorFootprint.js).
 */
export function compileMap(mapModel, cellPolygons = [], options = {}) {
  const navMesh = bakeNavMesh(mapModel, mapModel.navMeshPadding, cellPolygons, options);
  const obstacleMesh = unionObstacles(mapModel, options);

  const features = [
    {
      type: 'Feature',
      properties: { layer: 'walkable' },
      geometry: { type: 'MultiPolygon', coordinates: exPolygonsToMultiPolygonCoords(navMesh.polygons) },
    },
    {
      type: 'Feature',
      properties: { layer: 'obstacles' },
      geometry: { type: 'MultiPolygon', coordinates: exPolygonsToMultiPolygonCoords(obstacleMesh) },
    },
    ...mapModel.zones.map((zone) => ({
      type: 'Feature',
      properties: { layer: 'zone', name: zone.name, kind: zone.kind },
      geometry: { type: 'Polygon', coordinates: [ringToGeoJson(zone.points)] },
    })),
    ...mapModel.points.map((point) => ({
      type: 'Feature',
      properties: { layer: 'point', name: point.name, kind: point.kind },
      geometry: { type: 'Point', coordinates: [point.x, point.y] },
    })),
    {
      type: 'Feature',
      properties: { layer: 'meta', mapId: mapModel.mapId, name: mapModel.name },
      geometry: { type: 'Point', coordinates: [0, 0] },
    },
  ];

  return { type: 'FeatureCollection', features };
}
