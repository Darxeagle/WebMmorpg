// Renders a map's authored layout — ground colors, obstacles, zone outlines, spawn/home points — to a
// PNG, so an agent (or a human) can actually SEE what it just wrote in shared/maps/<mapId>/<mapId>.json
// instead of reasoning about raw polygon coordinates blind. Ground colors are the map's own colorZones
// filled directly (same pass-through the compiled client map now uses — see compileClientMap.js; there
// is no more separate rasterization step).
//
// A map file no longer carries its own width/height (see MapModel's own header — a map's bounds are now
// whatever Voronoi cells the World tab has assigned it, which this headless script has no access to), so
// the canvas is instead sized to the bounding box of the map's own authored content (obstacles/zones/
// colorZones/points/grids), padded by CONTENT_PADDING world units on every side.
//
// Renders at 1 pixel per world unit, then box-averages DOWNSCALE:1 down to the final PNG — full detail
// in, a compact "thumbnail at a glance" out. Zone/point names aren't baked into the pixels (no font
// rasterizer here); they're printed to stdout instead, color-keyed to what's in the image.
//
// Usage: node tools/map-editor/scripts/render-map.mjs <mapId> [outPath]
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { rectToPolygon, gridWallPolygons } from '../src/navmesh/geometry.js';
import { createBuffer, setPixel, fillPolygon, tintPolygon, strokePolygon, fillCircle, downscale } from '../src/render/drawBuffer.js';
import { encodePng } from '../src/render/pngEncoder.js';

const DOWNSCALE = 8;
const CONTENT_PADDING = 100;
const DEFAULT_GROUND_COLOR = hexToRgb('#3a4a30'); // unpainted ground — same default the old rasterizeGround() used
const OBSTACLE_COLOR = [26, 22, 18];
const ZONE_PALETTE = [
  [255, 99, 71], [72, 209, 204], [186, 85, 211], [255, 215, 0],
  [50, 205, 50], [30, 144, 255], [255, 140, 0], [199, 21, 133],
];
const SPAWN_COLOR = [255, 255, 255];
const HOME_COLOR = [0, 255, 255];
const OTHER_POINT_COLOR = [255, 0, 255];

main();

function main() {
  const mapId = process.argv[2];
  if (!mapId) {
    console.error('Usage: node tools/map-editor/scripts/render-map.mjs <mapId> [outPath]');
    process.exit(1);
  }

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const mapDir = join(__dirname, '../../../shared/maps', mapId);
  const jsonPath = join(mapDir, `${mapId}.json`);
  if (!existsSync(jsonPath)) {
    console.error(`Not found: ${jsonPath} — author it first (map editor's Save, or by hand).`);
    process.exit(1);
  }
  const outPath = process.argv[3] || join(mapDir, `${mapId}.render.png`);
  const mapModel = JSON.parse(readFileSync(jsonPath, 'utf8'));

  const native = renderNative(mapModel);
  const thumb = downscale(native, DOWNSCALE);
  writeFileSync(outPath, encodePng(thumb.width, thumb.height, Buffer.from(thumb.data)));
  console.log(`Wrote ${outPath} (${thumb.width}x${thumb.height}, downscaled ${DOWNSCALE}x from ${native.width}x${native.height})`);

  printLegend(mapModel);
}

// Bounding box of everything the map actually authors — obstacles/zones/colorZones/points/grid walls —
// since there's no more map-level width/height to size the canvas from (see this file's own header).
function computeContentBounds(mapModel) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const consider = (points) => {
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  };
  for (const r of mapModel.obstacleRects) consider(rectToPolygon(r));
  for (const p of mapModel.obstaclePolygons) consider(p.points);
  for (const z of mapModel.colorZones) consider(z.points);
  for (const z of mapModel.zones) consider(z.points);
  for (const pt of mapModel.points) consider([pt]);
  for (const g of mapModel.grids ?? []) consider(gridWallPolygons(g).flat());
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX, minY, maxX, maxY };
}

/** Ground colors + obstacles + zone tints/outlines + point markers, at 1 pixel per world unit. */
function renderNative(mapModel) {
  const bounds = computeContentBounds(mapModel);
  const ox = -bounds.minX + CONTENT_PADDING;
  const oy = -bounds.minY + CONTENT_PADDING;
  const width = Math.ceil(bounds.maxX - bounds.minX) + CONTENT_PADDING * 2;
  const height = Math.ceil(bounds.maxY - bounds.minY) + CONTENT_PADDING * 2;
  const buf = createBuffer(width, height, DEFAULT_GROUND_COLOR);
  const shift = (points) => points.map((p) => ({ x: p.x + ox, y: p.y + oy }));

  // Painter's algorithm, same as the client's own ground fill: later colorZones paint over earlier ones.
  for (const zone of mapModel.colorZones) fillPolygon(buf, shift(zone.points), hexToRgb(zone.color));

  for (const rect of mapModel.obstacleRects) fillPolygon(buf, shift(rectToPolygon(rect)), OBSTACLE_COLOR);
  for (const poly of mapModel.obstaclePolygons) fillPolygon(buf, shift(poly.points), OBSTACLE_COLOR);

  mapModel.zones.forEach((zone, i) => {
    const color = ZONE_PALETTE[i % ZONE_PALETTE.length];
    const shifted = shift(zone.points);
    tintPolygon(buf, shifted, color, 0.3);
    strokePolygon(buf, shifted, color, 3);
  });

  for (const point of mapModel.points) {
    const color = point.name === 'Spawn' ? SPAWN_COLOR : point.name.endsWith(' Home') ? HOME_COLOR : OTHER_POINT_COLOR;
    fillCircle(buf, point.x + ox, point.y + oy, 10, color);
  }

  return buf;
}

function printLegend(mapModel) {
  console.log('\nZones (fill/outline color -> name):');
  mapModel.zones.forEach((zone, i) => {
    const [r, g, b] = ZONE_PALETTE[i % ZONE_PALETTE.length];
    console.log(`  rgb(${r},${g},${b})  "${zone.name}"`);
  });
  console.log('\nPoints (white=Spawn, cyan=Home, magenta=other):');
  for (const point of mapModel.points) {
    console.log(`  (${Math.round(point.x)}, ${Math.round(point.y)})  "${point.name}"`);
  }
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
