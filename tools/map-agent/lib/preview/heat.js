// The travel-distance "heat" layer. The preview only PAINTS the field; the field itself is computed by
// lib/validation/field.js (travelFieldOfContext, on the MapContext the other commands share) with this interface:
//
//   travelField(model, territory, from /* {x,y} | undefined = the Spawn point */, { cell = 25 }) -> TravelField
//   TravelField = { originX, originY, cell, cols, rows,
//                   dist: Float32Array(cols*rows),   // row-major; cell centre = (originX + (col+0.5)*cell, originY + (row+0.5)*cell)
//                                                    //   -1 = not walkable, Infinity = walkable but NOT reachable from `from`,
//                                                    //   otherwise the path distance in world units
//                   from: {x,y}, speedUnitsPerSec: 100 }
//
// A field handed in by a library caller is checked by assertTravelField (a malformed one gives PRV-103 and skips the layer).

import { heatColor, UNREACHABLE, ALPHA } from './palette.js';
import { fieldCounts, SPEED_UNITS_PER_SEC } from '../validation/field.js';

/**
 * Checks the shape of a TravelField and returns it, or throws a TypeError naming what is wrong.
 * @param {any} field
 */
export function assertTravelField(field) {
  if (!field || typeof field !== 'object') throw new TypeError('the travel field is not an object');
  for (const key of ['originX', 'originY', 'cell', 'cols', 'rows']) {
    if (!Number.isFinite(field[key])) throw new TypeError(`travel field: ${key} must be a finite number`);
  }
  if (!(field.cell > 0) || !Number.isInteger(field.cols) || !Number.isInteger(field.rows) || field.cols < 1 || field.rows < 1) throw new TypeError('travel field: cell, cols and rows must be positive (cols/rows integers)');
  if (!field.dist || typeof field.dist.length !== 'number' || field.dist.length !== field.cols * field.rows) throw new TypeError('travel field: dist must have cols*rows entries');
  return field;
}

/**
 * Numbers about a field (over the whole field, not just the visible window).
 * @param {any} field
 */
export function heatStats(field) {
  const { cell } = field;
  const counts = fieldCounts(field);
  const speed = Number.isFinite(field.speedUnitsPerSec) && field.speedUnitsPerSec > 0 ? field.speedUnitsPerSec : SPEED_UNITS_PER_SEC;
  return {
    cell,
    cells: field.dist.length,
    walkableCells: counts.walkable,
    reachableCells: counts.reachable,
    unreachableCells: counts.unreachable,
    unreachableAreaUnits2: counts.unreachable * cell * cell,
    maxDistUnits: Math.round(counts.maxDist),
    maxSeconds: Math.round((counts.maxDist / speed) * 10) / 10,
    speedUnitsPerSec: speed,
    from: field.from ? { x: field.from.x, y: field.from.y } : null,
  };
}

/**
 * Paints the field over the picture: walkable reachable cells in the heat ramp (0 .. farthest reachable), walkable
 * unreachable cells as a magenta checker. Cells that are not walkable are left alone.
 * @param {import('../render/raster.js').Canvas} cv
 * @param {import('./viewport.js').Viewport} vp
 * @param {any} field
 * @returns {ReturnType<typeof heatStats>}
 */
export function paintHeat(cv, vp, field) {
  const stats = heatStats(field);
  const { innerRect: r } = vp;
  const { x0, y0, x1, y1 } = cv.clipRect;
  const xa = Math.max(r.x, x0);
  const xb = Math.min(r.x + r.w, x1);
  const ya = Math.max(r.y, y0);
  const yb = Math.min(r.y + r.h, y1);
  if (xb <= xa || yb <= ya) return stats;
  const cols = new Int32Array(xb - xa);
  const rows = new Int32Array(yb - ya);
  for (let x = xa; x < xb; x++) {
    const wx = vp.worldBBox.minX + (x + 0.5 - r.x) / vp.scale;
    const c = Math.floor((wx - field.originX) / field.cell);
    cols[x - xa] = c >= 0 && c < field.cols ? c : -1;
  }
  for (let y = ya; y < yb; y++) {
    const wy = vp.worldBBox.minY + (y + 0.5 - r.y) / vp.scale;
    const rr = Math.floor((wy - field.originY) / field.cell);
    rows[y - ya] = rr >= 0 && rr < field.rows ? rr : -1;
  }
  const maxD = Math.max(1, stats.maxDistUnits);
  const lut = new Array(256);
  for (let i = 0; i < 256; i++) lut[i] = heatColor(i / 255);
  for (let y = ya; y < yb; y++) {
    const row = rows[y - ya];
    if (row < 0) continue;
    for (let x = xa; x < xb; x++) {
      const col = cols[x - xa];
      if (col < 0) continue;
      const v = field.dist[row * field.cols + col];
      if (v < 0 || Number.isNaN(v)) continue;
      if (!Number.isFinite(v)) {
        if (((x >> 2) + (y >> 2)) % 2 === 0) cv.setPixel(x, y, UNREACHABLE, 0.75);
        else cv.setPixel(x, y, UNREACHABLE, 0.3);
        continue;
      }
      cv.setPixel(x, y, lut[Math.min(255, Math.round((v / maxD) * 255))], ALPHA.heat);
    }
  }
  return stats;
}
