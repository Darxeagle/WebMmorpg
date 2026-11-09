// World <-> pixel transform of one preview image, with the gutters that carry the coordinate numbers.
//
//   pixel.x = (world.x - originWorld.x) * scale + innerRect.x          (y likewise; +x right, +y DOWN like the game)
//
// The image is `gutter.l + innerW` wide and `gutter.t + innerH` high; the map window fills the inner rectangle.
// The image never exceeds `maxEdge` (2000, the size above which image viewers downscale and the 7 px text dies).
// A viewport is a plain description + two pure functions: it never touches a canvas.

import { textWidth, GLYPH_H } from '../render/font5x7.js';

/** Longest image edge we ever produce. */
export const MAX_EDGE = 2000;
/** Smallest inner (map) edge in pixels, so absurd aspect ratios still give a visible picture. */
export const MIN_INNER = 8;
/** Target spacing of grid lines in pixels. */
export const GRID_TARGET_PX = 110;
/** Pixels of space around/below the tick labels. */
const GUTTER_PAD = 8;

/**
 * A "nice" step >= `target` from 1, 2, (2.5), 5 x 10^k (never below 1: world coordinates are whole numbers).
 * @param {number} target
 * @returns {number}
 */
export function niceStep(target) {
  if (!Number.isFinite(target) || target <= 1) return 1;
  const pow = 10 ** Math.floor(Math.log10(target));
  const mults = pow >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10];
  for (const m of mults) if (m * pow >= target - 1e-9) return m * pow;
  return 10 * pow;
}

/**
 * @typedef {{ minX: number, minY: number, maxX: number, maxY: number }} BBox
 *
 * @typedef {object} Viewport
 * @property {number} width image width in pixels (gutter + inner)
 * @property {number} height
 * @property {number} scale pixels per world unit
 * @property {number} unitsPerPx
 * @property {{ x: number, y: number, w: number, h: number }} innerRect the map window inside the image
 * @property {{ l: number, t: number, r: number, b: number }} gutter
 * @property {BBox} worldBBox the world window actually shown (a slightly adjusted copy of the request)
 * @property {number|null} gridStep world units between grid lines, null when there is no grid
 * @property {(p: {x:number,y:number}) => {x:number,y:number}} toPx
 * @property {(p: {x:number,y:number}) => {x:number,y:number}} toWorld
 * @property {(points: {x:number,y:number}[]) => {x:number,y:number}[]} px
 * @property {(p: {x:number,y:number}, marginPx?: number) => boolean} contains world point inside the inner rect
 * @property {(b: BBox) => boolean} intersects world bbox touches the window
 */

function normalizeBox(b, name = 'bbox') {
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) throw new RangeError(`${name} must have finite minX/minY/maxX/maxY`);
  let { minX, minY, maxX, maxY } = b;
  if (maxX < minX) [minX, maxX] = [maxX, minX];
  if (maxY < minY) [minY, maxY] = [maxY, minY];
  if (maxX - minX < 1) {
    const c = (minX + maxX) / 2;
    minX = c - 0.5;
    maxX = c + 0.5;
  }
  if (maxY - minY < 1) {
    const c = (minY + maxY) / 2;
    minY = c - 0.5;
    maxY = c + 0.5;
  }
  return { minX, minY, maxX, maxY };
}

function tickText(v) {
  return String(Math.round(v));
}

/** Gutter that fits the tick labels of the given window and grid step ({0,0,0,0} without a grid/gutter). */
function gutterFor(box, step, withGutter) {
  if (!withGutter || step === null) return { l: 0, t: 0, r: 0, b: 0 };
  const longest = Math.max(textWidth(tickText(box.minY)), textWidth(tickText(box.maxY)), textWidth(tickText(Math.floor(box.minY / step) * step)));
  return { l: Math.ceil(longest) + GUTTER_PAD, t: GLYPH_H + GUTTER_PAD, r: 0, b: 0 };
}

function chooseStep(grid, scale) {
  if (grid === 'off' || grid === null || grid === false) return null;
  if (typeof grid === 'number') return grid > 0 ? grid : null;
  return niceStep(GRID_TARGET_PX / scale);
}

function finish(box, scale, gutter, innerW, innerH, step) {
  const worldBBox = { minX: box.minX, minY: box.minY, maxX: box.minX + innerW / scale, maxY: box.minY + innerH / scale };
  const ox = gutter.l;
  const oy = gutter.t;
  const toPx = (p) => ({ x: (p.x - box.minX) * scale + ox, y: (p.y - box.minY) * scale + oy });
  const toWorld = (p) => ({ x: (p.x - ox) / scale + box.minX, y: (p.y - oy) / scale + box.minY });
  const innerRect = { x: ox, y: oy, w: innerW, h: innerH };
  return {
    width: gutter.l + innerW + gutter.r,
    height: gutter.t + innerH + gutter.b,
    scale,
    unitsPerPx: 1 / scale,
    innerRect,
    gutter,
    worldBBox,
    gridStep: step,
    toPx,
    toWorld,
    px: (points) => points.map(toPx),
    contains: (p, margin = 0) => {
      const q = toPx(p);
      return q.x >= ox - margin && q.y >= oy - margin && q.x <= ox + innerW + margin && q.y <= oy + innerH + margin;
    },
    intersects: (b) => b.maxX >= worldBBox.minX && b.minX <= worldBBox.maxX && b.maxY >= worldBBox.minY && b.minY <= worldBBox.maxY,
  };
}

/**
 * Builds a viewport.
 *
 * Window forms (exactly one):
 *   { bbox }                       fit this world window into `size` pixels (aspect ratio kept)
 *   { center, unitsPerPx }         a square image of `size` pixels centred on a world point at an exact scale
 *
 * @param {object} spec
 * @param {BBox} [spec.bbox]
 * @param {{x:number,y:number}} [spec.center]
 * @param {number} [spec.unitsPerPx] exact world units per pixel (with `center`); the image is capped at maxEdge
 * @param {number} [spec.size] long edge of the whole image in pixels (default 1400)
 * @param {boolean} [spec.gutter] reserve gutters for the coordinate numbers (default true; ignored without a grid)
 * @param {'auto'|'off'|number} [spec.grid] grid line spacing in world units, 'auto' = about 110 px apart
 * @param {number} [spec.maxEdge]
 * @returns {Viewport & { sizeCapped: boolean }}
 */
export function makeViewport({ bbox, center, unitsPerPx, size = 1400, gutter: withGutter = true, grid = 'auto', maxEdge = MAX_EDGE } = {}) {
  if (!Number.isFinite(size) || size < 16) throw new RangeError(`size must be a number >= 16, got ${size}`);
  const total = Math.min(Math.floor(size), maxEdge);
  const sizeCapped = Math.floor(size) > maxEdge;

  if (center !== undefined) {
    if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) throw new RangeError('center must have finite x and y');
    if (!(unitsPerPx > 0) || !Number.isFinite(unitsPerPx)) throw new RangeError(`unitsPerPx must be a positive number, got ${unitsPerPx}`);
    const scale = 1 / unitsPerPx;
    const step = chooseStep(grid, scale);
    // the gutter depends on the label widths, which depend on the window, which depends on the gutter: iterate twice
    let g = { l: 0, t: 0, r: 0, b: 0 };
    let box = null;
    for (let pass = 0; pass < 3; pass++) {
      const innerW = Math.max(MIN_INNER, total - g.l);
      const innerH = Math.max(MIN_INNER, total - g.t);
      box = { minX: center.x - innerW / (2 * scale), minY: center.y - innerH / (2 * scale), maxX: center.x + innerW / (2 * scale), maxY: center.y + innerH / (2 * scale) };
      const next = gutterFor(box, step, withGutter);
      if (next.l === g.l && next.t === g.t) break;
      g = next;
    }
    const innerW = Math.max(MIN_INNER, total - g.l);
    const innerH = Math.max(MIN_INNER, total - g.t);
    return { ...finish({ minX: box.minX, minY: box.minY }, scale, g, innerW, innerH, step), sizeCapped };
  }

  const box = normalizeBox(bbox, 'bbox');
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  let g = { l: 0, t: 0, r: 0, b: 0 };
  const fitScale = () => Math.min(Math.max(MIN_INNER, total - g.l) / w, Math.max(MIN_INNER, total - g.t) / h);
  for (let pass = 0; pass < 3; pass++) {
    const next = gutterFor(box, chooseStep(grid, fitScale()), withGutter);
    if (next.l === g.l && next.t === g.t) break;
    g = next;
  }
  const scale = fitScale();
  const step = chooseStep(grid, scale);
  const innerW = Math.max(1, Math.round(w * scale));
  const innerH = Math.max(1, Math.round(h * scale));
  return { ...finish(box, scale, g, innerW, innerH, step), sizeCapped };
}

/**
 * The transform block that goes into the sidecar (everything needed to convert a pixel read off the image
 * back to world coordinates).
 * @param {Viewport} vp
 */
export function transformBlock(vp) {
  return {
    scale: round6(vp.scale),
    unitsPerPx: round6(vp.unitsPerPx),
    originWorld: { x: round3(vp.worldBBox.minX), y: round3(vp.worldBBox.minY) },
    innerRect: { ...vp.innerRect },
    gutter: { ...vp.gutter },
    worldBBox: { minX: round3(vp.worldBBox.minX), minY: round3(vp.worldBBox.minY), maxX: round3(vp.worldBBox.maxX), maxY: round3(vp.worldBBox.maxY) },
    yAxis: 'down',
  };
}

export const round3 = (v) => Math.round(v * 1000) / 1000;
export const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** Grid line positions (world coordinates) inside [lo, hi] at multiples of `step`. */
export function gridLines(lo, hi, step) {
  const out = [];
  if (!(step > 0) || !Number.isFinite(lo) || !Number.isFinite(hi)) return out;
  const first = Math.ceil(lo / step - 1e-9);
  const last = Math.floor(hi / step + 1e-9);
  if (last - first > 5000) return out; // a silly step: refuse instead of drawing thousands of lines
  for (let k = first; k <= last; k++) out.push(k * step);
  return out;
}
