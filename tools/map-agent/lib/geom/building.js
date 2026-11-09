// Pure geometry of a grid building: the wall pattern of a house (perimeter ring with a front door, optionally a ruin with breaches), how many cells a size
// snaps to, where the grid must be turned so its front faces a direction, and where the entrance and interior points stand.
//
// A building is a MapModel grid: a rectangle of cells (default 25 units) of which some are walls. Cell (row, col) is numbered from the LOCAL top-left
// corner before the rotation, row-major. The FRONT of a grid is its row 0 (local -y): at rotationDeg r it points to the world direction r - 90 degrees
// (clockwise on screen, 0 = east), so a building that must face direction d has rotationDeg d + 90 (whole degrees: the door direction is off by at most 0.5).
//
// The doorway is `door` cells of the front row, centred: the columns minus the door cells must be even, so the column count has the parity of the door
// (3 cells -> odd counts 5, 7, 9 ...). A door of 3 cells x 25 = 75 is the minimum corridor; a house needs 2 wall cells beside it at least.

import { cosSin, norm360 } from './poly.js';
import { rectToPolygon } from '../bridge/editorBridge.js';

export const CELL = 25;
/** A full house is 7 x 7 cells (175): below that the 75 door leaves only corner stubs and the building is an open hut. */
export const FULL_HOUSE_CELLS = 7;

/** World direction in degrees (clockwise on screen, 0 = east) the front of a grid points to at `rotationDeg`. */
export const frontDir = (rotationDeg) => rotationDeg - 90;

/** The whole-degree rotation that makes the front face world direction `dirDeg`, in [0, 360). */
export function rotationFacing(dirDeg) {
  const r = Math.round(dirDeg + 90);
  return norm360(r);
}

/** Cells a doorway of `width` units needs (rounded up, at least 1). */
export const doorCells = (width, cell = CELL) => Math.max(1, Math.ceil(width / cell - 1e-9));

/** Fewest columns that hold a door of `door` cells: one wall cell on each side of it, and never fewer than 3. */
export const minColumns = (door) => Math.max(3, door + 2);

/**
 * Snaps a size to a whole number of cells whose parity centres the door (cols - door even). Picks the nearest valid count (the larger on a tie).
 * @param {number} size outer size in world units
 * @param {number} cell
 * @param {number} door door cells
 * @returns {{ n: number, requested: number, min: number }} n: the snapped count; requested: round(size / cell); min: fewest columns that hold the door
 */
export function snapCells(size, cell, door) {
  const requested = Math.max(1, Math.round(size / cell));
  const min = minColumns(door);
  let n = Math.max(requested, min);
  if ((n - door) % 2 !== 0) {
    const up = n + 1;
    const down = n - 1;
    n = down >= min && Math.abs(size / cell - down) < Math.abs(size / cell - up) ? down : up;
  }
  return { n, requested, min };
}

/**
 * The wall cells of a house: the perimeter ring, the doorway in row 0 (centred), and for a ruin `breaches` more openings of `runCells` cells on the
 * other three sides (never touching a corner cell, never on the door side). Pure and deterministic for a given rng stream.
 * @param {object} o
 * @param {number} o.cols
 * @param {number} o.rows
 * @param {number} o.door doorway width in cells
 * @param {{ breaches?: number, runCells?: number }|null} [o.ruin]
 * @param {{ shuffle: (a: any[]) => any[], int: (a: number, b: number) => number }} [o.rng] needed for a ruin
 * @returns {{ walls: number[][], doorCols: [number, number], breaches: { side: string, from: number, run: number }[], asked: number }} walls as [row, col]; `asked`: breaches requested
 */
export function buildingWalls({ cols, rows, door, ruin = null, rng = null }) {
  const cells = new Set();
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (r === 0 || r === rows - 1 || c === 0 || c === cols - 1) cells.add(r * cols + c);
  const door0 = Math.floor((cols - door) / 2);
  for (let c = door0; c < door0 + door; c++) cells.delete(c); // the front is row 0
  const breaches = [];
  const asked = ruin ? ruin.breaches ?? 2 : 0;
  if (ruin) {
    const run = Math.max(3, ruin.runCells ?? 3);
    const sides = [
      { name: 'back', cells: Array.from({ length: cols - 2 }, (_, i) => (rows - 1) * cols + 1 + i) },
      { name: 'left', cells: Array.from({ length: rows - 2 }, (_, i) => (1 + i) * cols) },
      { name: 'right', cells: Array.from({ length: rows - 2 }, (_, i) => (1 + i) * cols + cols - 1) },
    ];
    let todo = asked;
    for (const si of rng.shuffle([0, 1, 2])) {
      if (todo <= 0) break;
      const side = sides[si];
      if (side.cells.length < run) continue;
      const start = rng.int(0, side.cells.length - run);
      for (let k = 0; k < run; k++) cells.delete(side.cells[start + k]);
      breaches.push({ side: side.name, from: start, run });
      todo -= 1;
    }
  }
  const walls = [...cells].sort((a, b) => a - b).map((i) => [Math.floor(i / cols), i % cols]);
  return { walls, doorCols: [door0, door0 + door - 1], breaches, asked };
}

/**
 * Where the entrance (centre of the doorway, `margin` outside the footprint) and the interior (the centre) of a grid building are, and the world
 * direction its front faces. The grid centre is the (already rounded) centre stored in the model.
 * @returns {{ entrance: { x: number, y: number }, interior: { x: number, y: number }, front: { x: number, y: number } }} entrance/interior as whole numbers
 */
export function buildingPoints({ cx, cy, cols, rows, cell = CELL, rot, doorCols, margin = 30 }) {
  const { cos, sin } = cosSin(rot);
  const doorCentre = ((doorCols[0] + doorCols[1] + 1) / 2 - cols / 2) * cell; // along local x
  const ly = -(rows * cell) / 2 - margin; // out of the front side
  return {
    entrance: { x: Math.round(cx + doorCentre * cos - ly * sin), y: Math.round(cy + doorCentre * sin + ly * cos) },
    interior: { x: Math.round(cx), y: Math.round(cy) },
    front: { x: sin, y: -cos },
  };
}

/** The outer rectangle of a grid building (4 points, clockwise on screen): exactly the outline the editor gives the grid itself (rectToPolygon). */
export function footprint({ cx, cy, w, h, rot }) {
  return rectToPolygon({ centerX: cx, centerY: cy, width: w, height: h, rotationDeg: rot });
}
