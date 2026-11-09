// Labels: where the text goes. Greedy placement with collision avoidance over the 5x7 bitmap font.
//
// Modes: 'names' (the full name), 'numbers' (the stable marker number), 'auto' (names where they fit, else the
// number; on a crowded view numbers only), 'none'. Every entity gets exactly one outcome ('name', 'number',
// 'none' or 'dropped'); dropped labels are counted and listed so the agent knows what the picture leaves out.
// Entities are placed in priority order (highlighted, Spawn, NPC homes, other points, zones), so the important
// ones win the free space.

import { textWidth, textHeight, clipText } from '../render/font5x7.js';
import { LABEL_TEXT, LOOK_LABEL_TEXT } from './palette.js';
import { mixColors } from '../kernel/color.js';

/** Above this many entities in view, 'auto' labels with numbers only. */
export const AUTO_NUMBERS_ABOVE = 30;
/** Names longer than this are cut with ".." on the image (the sidecar keeps them whole). */
export const MAX_LABEL_CHARS = 36;

/** @typedef {{ x: number, y: number, w: number, h: number }} Rect */

export function rectsOverlap(a, b, pad = 0) {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

/** Keeps track of occupied rectangles inside a bounding rectangle. */
export class Placer {
  /** @param {Rect} bounds labels must lie fully inside @param {Rect[]} [reserved] */
  constructor(bounds, reserved = []) {
    this.bounds = bounds;
    /** @type {Rect[]} */
    this.rects = [...reserved];
  }

  reserve(rect) {
    this.rects.push(rect);
  }

  /** True when `rect` is inside the bounds and overlaps nothing (3 px of air). */
  fits(rect) {
    const b = this.bounds;
    if (rect.x < b.x || rect.y < b.y || rect.x + rect.w > b.x + b.w || rect.y + rect.h > b.y + b.h) return false;
    for (const r of this.rects) if (rectsOverlap(rect, r, 3)) return false;
    return true;
  }

  /** Reserves `rect` and returns true when it fits; false (and nothing reserved) otherwise. */
  place(rect) {
    if (!this.fits(rect)) return false;
    this.rects.push(rect);
    return true;
  }
}

/**
 * Candidate label rectangles around a dot (right, left, above, below, then the four diagonals).
 * @returns {Rect[]}
 */
export function dotCandidates(px, py, r, w, h) {
  const g = 3;
  const x = Math.round(px);
  const y = Math.round(py);
  return [
    { x: x + r + g, y: Math.round(y - h / 2), w, h },
    { x: x - r - g - w, y: Math.round(y - h / 2), w, h },
    { x: Math.round(x - w / 2), y: y - r - g - h, w, h },
    { x: Math.round(x - w / 2), y: y + r + g, w, h },
    { x: x + r, y: y - r - h, w, h },
    { x: x + r, y: y + r, w, h },
    { x: x - r - w, y: y - r - h, w, h },
    { x: x - r - w, y: y + r, w, h },
  ];
}

/** Candidate rectangles for text centred on an anchor (the anchor itself, then above and below it). @returns {Rect[]} */
export function centreCandidates(px, py, w, h) {
  const x = Math.round(px - w / 2);
  const y = Math.round(py - h / 2);
  return [{ x, y, w, h }, { x, y: y - h - 2, w, h }, { x, y: y + h + 2, w, h }, { x: x - Math.round(w / 2), y, w, h }, { x: x + Math.round(w / 2), y, w, h }];
}

/**
 * A point inside the polygon AND inside the window where a label can sit: the middle of the widest horizontal
 * run of the polygon (even-odd) across a handful of scan rows, clipped to the window. Null when the polygon does
 * not show in the window at all. `centred`: among the rows whose run is within 3% of the widest, take the one nearest the middle of the polygon (a rectangle gets its centre,
 * not its top edge).
 * @param {{x:number,y:number}[]} polygon
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }} win
 * @param {{ centred?: boolean, holes?: {x:number,y:number}[][] }} [opts] `holes`: rings cut out of the polygon (their edges count as run boundaries)
 * @returns {{ x: number, y: number } | null}
 */
export function polygonLabelAnchor(polygon, win, { centred = false, holes = [] } = {}) {
  if (!Array.isArray(polygon) || polygon.length < 3) return null;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const lo = Math.max(minY, win.minY);
  const hi = Math.min(maxY, win.maxY);
  if (!(hi >= lo)) return null;
  const rows = [];
  const N = 9;
  for (let i = 0; i < N; i++) rows.push(lo + ((hi - lo) * (i + 0.5)) / N);
  let best = null;
  const runs = [];
  for (const y of rows) {
    const xs = [];
    for (const ring of [polygon, ...holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const x0 = Math.max(xs[i], win.minX);
      const x1 = Math.min(xs[i + 1], win.maxX);
      if (x1 > x0) runs.push({ x: (x0 + x1) / 2, y, w: x1 - x0 });
      if (x1 > x0 && (!best || x1 - x0 > best.w + 1e-9)) best = { x: (x0 + x1) / 2, y, w: x1 - x0 };
    }
  }
  if (best && centred) {
    const mid = (lo + hi) / 2;
    best = runs.filter((r) => r.w >= best.w * 0.97).reduce((a, b) => (Math.abs(b.y - mid) < Math.abs(a.y - mid) ? b : a));
  }
  return best ? { x: best.x, y: best.y } : null;
}

/**
 * The mode that is actually used: 'auto' becomes 'numbers' on a crowded view and 'names+numbers' otherwise.
 * @param {'auto'|'names'|'numbers'|'none'} mode
 * @param {number} entityCount
 * @returns {'names'|'numbers'|'none'|'names+numbers'}
 */
export function effectiveLabelMode(mode, entityCount) {
  if (mode === 'auto') return entityCount > AUTO_NUMBERS_ABOVE ? 'numbers' : 'names+numbers';
  return mode;
}

/**
 * @typedef {object} LabelEntity
 * @property {number} n marker number (stable per map)
 * @property {string} type 'point' | 'zone' | 'highlight' | ...
 * @property {string} id
 * @property {string} name
 * @property {string} kind
 * @property {{x:number,y:number}} px anchor in image pixels
 * @property {number} radius dot radius in pixels (0 for a centred zone label)
 * @property {[number,number,number]} [color] text colour
 * @property {number} priority smaller = placed earlier
 * @property {'dot'|'centre'} anchorType
 */

/**
 * Places and draws the labels. Mutates the placer (reserves rectangles) and draws onto `cv`.
 * @param {import('../render/raster.js').Canvas} cv
 * @param {LabelEntity[]} entities
 * @param {'names'|'numbers'|'none'|'names+numbers'} mode
 * @param {Placer} placer
 * @returns {Map<LabelEntity, { outcome: 'name'|'number'|'none'|'dropped', rect?: Rect }>}
 */
export function placeLabels(cv, entities, mode, placer) {
  const result = new Map();
  const ordered = [...entities].sort((a, b) => a.priority - b.priority || a.n - b.n);
  for (const e of ordered) {
    if (mode === 'none') {
      result.set(e, { outcome: 'none' });
      continue;
    }
    const tries = mode === 'names' ? ['name'] : mode === 'numbers' ? ['number'] : ['name', 'number'];
    let done = null;
    for (const what of tries) {
      const text = what === 'name' ? clipText(e.name !== '' ? e.name : e.kind !== '' ? e.kind : `#${e.n}`, MAX_LABEL_CHARS) : String(e.n);
      const w = textWidth(text);
      const h = textHeight();
      const cands = e.anchorType === 'centre' ? centreCandidates(e.px.x, e.px.y, w, h) : dotCandidates(e.px.x, e.px.y, e.radius, w, h);
      const rect = cands.find((c) => placer.fits(c));
      if (!rect) continue;
      placer.place(rect);
      const colour = e.color ?? LABEL_TEXT;
      cv.drawText(text, rect.x, rect.y, what === 'name' && e.type === 'zone' ? mixColors(colour, [255, 255, 255], 0.35) : colour, { scale: 1 });
      done = { outcome: what, rect };
      break;
    }
    result.set(e, done ?? { outcome: 'dropped' });
  }
  return result;
}

/** At most this many drawn objects (masses + holes) in view for `--labels auto` to write their heights and depths (`names` always writes them, `numbers` and `none` never). */
export const LOOK_LABELS_AUTO_MAX = 16;

/** Whether the look layer writes `h450` / `d-100` labels for `inView` objects under label mode `mode`. */
export function wantsLookLabels(mode, inView) {
  return mode === 'names' || (mode === 'auto' && inView <= LOOK_LABELS_AUTO_MAX);
}

/**
 * Places and draws the height / depth labels of the look layer AFTER the point and zone labels (they get what is left). Each label is centred on a point inside its
 * object and is dropped when the object is smaller than the text or the spot is taken.
 * @param {import('../render/raster.js').Canvas} cv
 * @param {{ text: string, px: {x:number,y:number}, w: number, h: number }[]} labels px: anchor in image pixels; w, h: size of the object on the image, in pixels
 * @param {Placer} placer
 * @returns {{ drawn: number, dropped: number }}
 */
export function placeLookLabels(cv, labels, placer) {
  let drawn = 0;
  let dropped = 0;
  for (const l of labels) {
    const tw = textWidth(l.text);
    const th = textHeight();
    if (l.w < tw + 4 || l.h < th + 2) {
      dropped++;
      continue;
    }
    const rect = centreCandidates(l.px.x, l.px.y, tw, th).find((c) => placer.fits(c));
    if (!rect) {
      dropped++;
      continue;
    }
    placer.place(rect);
    cv.drawText(l.text, rect.x, rect.y, LOOK_LABEL_TEXT, { scale: 1 });
    drawn++;
  }
  return { drawn, dropped };
}
