// An anti-aliased scanline rasteriser over a flat RGB byte buffer (3 bytes per pixel, row-major, no padding).
// It draws straight at the TARGET pixel scale (the legacy editor renderer needs a 1 px/unit buffer of hundreds of
// megabytes), so cost scales with the output size, not with the world size.
//
// Model
//   - Coordinates are in pixels; integer values are pixel EDGES (pixel (px,py) covers [px,px+1) x [py,py+1)),
//     so a pixel whose centre lies inside a polygon is fully covered, like the editor's drawBuffer.fillPolygon.
//   - Polygons are filled with exact horizontal coverage over 4 sub-scanlines per pixel row (coverage steps of
//     1/4 vertically, exact horizontally): a vertical edge half way through a pixel covers exactly 0.5.
//   - Several rings are one shape: fill rule 'nonzero' (overlap fills) or 'evenodd' (a ring inside a ring is a hole).
//   - Colours are [r, g, b] (0..255). `alpha` multiplies the coverage; blending is src-over on the buffer.
//   - Everything is clipped to `canvas.clipRect` (default: the whole canvas; see setClip).
//   - Degenerate input is a no-op: rings with < 3 points or any non-finite coordinate, zero-area rings, fully
//     outside shapes. Huge/outside coordinates are safe (crossings are clamped, segments are clipped first).
//   - Deterministic: no randomness, no time; the same calls give the same bytes.
//   - This replaces the editor's drawBuffer (render/drawBuffer.js), which has no anti-aliasing, holes, alpha, dashes or text and
//     costs O(bbox x vertices) per polygon; drawBuffer is deliberately not bridged any more.

import { forEachTextPixel, textWidth, textHeight } from './font5x7.js';
import { clamp255 } from '../kernel/color.js';
import { ellipsePolygon } from '../geom/poly.js';

/** Sub-scanlines per pixel row. */
export const SUBSAMPLES = 4;
/** Largest canvas we allocate (pixels), a guard against a typo asking for gigabytes. */
export const MAX_PIXELS = 48_000_000;

/** A circle as a polygon (filled/stroked through the polygon fill): ellipsePolygon with a vertex count that grows with the radius. */
const circle = (cx, cy, r) => ellipsePolygon({ cx, cy, rx: r, ry: r, n: Math.max(12, Math.min(64, Math.round(r * 3) + 8)) });

// ---- scan conversion -------------------------------------------------------------------------------

function insertionSortPairs(list) {
  const m = list.length >> 1;
  for (let i = 1; i < m; i++) {
    const x = list[2 * i];
    const d = list[2 * i + 1];
    let j = i - 1;
    while (j >= 0 && list[2 * j] > x) {
      list[2 * j + 2] = list[2 * j];
      list[2 * j + 3] = list[2 * j + 1];
      j--;
    }
    list[2 * j + 2] = x;
    list[2 * j + 3] = d;
  }
  return list;
}

function sortPairs(list) {
  const m = list.length >> 1;
  if (m <= 40) return insertionSortPairs(list);
  const idx = new Array(m);
  for (let i = 0; i < m; i++) idx[i] = i;
  idx.sort((p, q) => list[2 * p] - list[2 * q] || p - q);
  const out = new Array(list.length);
  for (let i = 0; i < m; i++) {
    out[2 * i] = list[2 * idx[i]];
    out[2 * i + 1] = list[2 * idx[i] + 1];
  }
  return out;
}

function addSpan(cov, xa, xb, w, x0, x1) {
  if (xa < x0) xa = x0;
  if (xb > x1) xb = x1;
  if (xb <= xa) return false;
  const ia = Math.floor(xa);
  const ib = Math.floor(xb);
  if (ia === ib) {
    cov[ia] += (xb - xa) * w;
    return true;
  }
  cov[ia] += (ia + 1 - xa) * w;
  for (let i = ia + 1; i < ib; i++) cov[i] += w;
  if (ib < x1) cov[ib] += (xb - ib) * w;
  return true;
}

/**
 * Scan-converts `rings` (arrays of {x,y} in pixel coordinates) inside `clip` and reports every touched row to
 * sink(y, lo, hi, cov): `cov[x]` (x in lo..hi, Float32, may slightly exceed 1) is the covered fraction of pixel
 * (x, y). The `cov` array is reused between rows and calls: read it inside the sink only.
 * @param {{ x0: number, y0: number, x1: number, y1: number }} clip pixel rect, x1/y1 exclusive
 * @param {Float32Array} covScratch at least clip.x1 entries, all zero (it is left zeroed)
 */
export function scanRings(rings, rule, clip, covScratch, sink) {
  const { x0, y0, x1, y1 } = clip;
  if (x1 <= x0 || y1 <= y0) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const usable = [];
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    let ok = true;
    let rminX = Infinity;
    let rmaxX = -Infinity;
    let rminY = Infinity;
    let rmaxY = -Infinity;
    for (const p of ring) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        ok = false;
        break;
      }
      if (p.x < rminX) rminX = p.x;
      if (p.x > rmaxX) rmaxX = p.x;
      if (p.y < rminY) rminY = p.y;
      if (p.y > rmaxY) rmaxY = p.y;
    }
    if (!ok) continue;
    usable.push(ring);
    if (rminX < minX) minX = rminX;
    if (rmaxX > maxX) maxX = rmaxX;
    if (rminY < minY) minY = rminY;
    if (rmaxY > maxY) maxY = rmaxY;
  }
  if (usable.length === 0) return;
  if (maxX <= x0 || minX >= x1 || maxY <= y0 || minY >= y1) return;
  const ya = Math.max(y0, Math.floor(minY));
  const yb = Math.min(y1 - 1, Math.ceil(maxY) - 1);
  if (yb < ya) return;
  const nSub = (yb - ya + 1) * SUBSAMPLES;
  const buckets = new Array(nSub);
  const xlo = x0 - 1;
  const xhi = x1 + 1;
  for (const ring of usable) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      let a = ring[i];
      let b = ring[i + 1 === n ? 0 : i + 1];
      if (a.y === b.y) continue;
      let dir = 1;
      if (b.y < a.y) {
        const t = a;
        a = b;
        b = t;
        dir = -1;
      }
      let k0 = Math.ceil((a.y - ya) * SUBSAMPLES - 0.5);
      let k1 = Math.ceil((b.y - ya) * SUBSAMPLES - 0.5) - 1;
      if (k0 < 0) k0 = 0;
      if (k1 > nSub - 1) k1 = nSub - 1;
      if (k1 < k0) continue;
      const slope = (b.x - a.x) / (b.y - a.y);
      for (let k = k0; k <= k1; k++) {
        const yc = ya + (k + 0.5) / SUBSAMPLES;
        let x = a.x + (yc - a.y) * slope;
        if (!(x > xlo)) x = xlo; // also catches NaN
        else if (x > xhi) x = xhi;
        const list = buckets[k] ?? (buckets[k] = []);
        list.push(x, dir);
      }
    }
  }
  const evenOdd = rule === 'evenodd';
  for (let row = ya; row <= yb; row++) {
    let lo = x1;
    let hi = -1;
    for (let s = 0; s < SUBSAMPLES; s++) {
      let list = buckets[(row - ya) * SUBSAMPLES + s];
      if (!list) continue;
      list = sortPairs(list);
      const m = list.length >> 1;
      let wn = 0;
      let startX = 0;
      let inside = false;
      for (let i = 0; i < m; i++) {
        const x = list[2 * i];
        const was = inside;
        if (evenOdd) wn ^= 1;
        else wn += list[2 * i + 1];
        inside = wn !== 0;
        if (!was && inside) startX = x;
        else if (was && !inside && addSpan(covScratch, startX, x, 1 / SUBSAMPLES, x0, x1)) {
          const a = Math.max(x0, Math.floor(startX));
          const b = Math.min(x1 - 1, Math.ceil(x) - 1);
          if (a < lo) lo = a;
          if (b > hi) hi = b;
        }
      }
    }
    if (hi >= lo) {
      sink(row, lo, hi, covScratch);
      covScratch.fill(0, lo, hi + 1);
    }
  }
}

// ---- strokes ---------------------------------------------------------------------------------------

/** Liang-Barsky: the [t0, t1] part of segment a->b inside the rect {x0,y0,x1,y1}, or null. */
export function clipSegment(ax, ay, bx, by, rect) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const test = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (test(-dx, ax - rect.x0) && test(dx, rect.x1 - ax) && test(-dy, ay - rect.y0) && test(dy, rect.y1 - ay)) return [t0, t1];
  return null;
}

/**
 * The quads of a thick polyline (closed or open). Solid lines get square caps (closing the gaps at corners);
 * a dash pattern [on, off] (pixels) keeps its phase across segments and has no caps. Segments are clipped to
 * `rect` (plus the stroke width) first, so absurd coordinates cost nothing.
 * @returns {{x:number,y:number}[][]}
 */
export function strokeQuads(points, closed, width, dash, rect) {
  const quads = [];
  const n = points.length;
  if (n < 2 || !(width > 0)) return quads;
  const half = width / 2;
  const margin = { x0: rect.x0 - width - 2, y0: rect.y0 - width - 2, x1: rect.x1 + width + 2, y1: rect.y1 + width + 2 };
  const useDash = Array.isArray(dash) && dash[0] > 0 && dash[1] > 0;
  const period = useDash ? dash[0] + dash[1] : 0;
  let phase = 0;
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-9) || !Number.isFinite(len)) continue;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy * half;
    const ny = ux * half;
    const visible = clipSegment(a.x, a.y, b.x, b.y, margin);
    if (!visible) {
      if (useDash) phase = (phase + len) % period;
      continue;
    }
    const tA = visible[0] * len;
    const tB = visible[1] * len;
    if (!useDash) {
      const s = tA - (tA === 0 ? half : 0);
      const e = tB + (tB === len ? half : 0);
      const sx = a.x + ux * s;
      const sy = a.y + uy * s;
      const ex = a.x + ux * e;
      const ey = a.y + uy * e;
      quads.push([{ x: sx + nx, y: sy + ny }, { x: ex + nx, y: ey + ny }, { x: ex - nx, y: ey - ny }, { x: sx - nx, y: sy - ny }]);
      continue;
    }
    let t = tA;
    let ph = (phase + tA) % period;
    while (t < tB) {
      let step;
      if (ph < dash[0]) {
        step = Math.min(tB - t, dash[0] - ph);
        const sx = a.x + ux * t;
        const sy = a.y + uy * t;
        const ex = a.x + ux * (t + step);
        const ey = a.y + uy * (t + step);
        quads.push([{ x: sx + nx, y: sy + ny }, { x: ex + nx, y: ey + ny }, { x: ex - nx, y: ey - ny }, { x: sx - nx, y: sy - ny }]);
      } else {
        step = Math.min(tB - t, period - ph);
      }
      if (!(step > 0)) break;
      t += step;
      ph = (ph + step) % period;
    }
    phase = (phase + len) % period;
  }
  return quads;
}

// ---- the canvas -------------------------------------------------------------------------------------

/**
 * @typedef {object} ClipRect
 * @property {number} x0
 * @property {number} y0
 * @property {number} x1 exclusive
 * @property {number} y1 exclusive
 *
 * @typedef {[number, number, number]} Rgb
 */

export class Canvas {
  /**
   * @param {number} width integer >= 1
   * @param {number} height integer >= 1
   * @param {Rgb} [bg]
   * @throws {RangeError} for a non-integer / non-positive size or more than MAX_PIXELS pixels
   */
  constructor(width, height, bg = [0, 0, 0]) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new RangeError(`canvas size must be positive integers, got ${width}x${height}`);
    if (width * height > MAX_PIXELS) throw new RangeError(`canvas ${width}x${height} exceeds ${MAX_PIXELS} pixels`);
    this.width = width;
    this.height = height;
    /** @type {Buffer} RGB bytes, row-major */
    this.data = Buffer.allocUnsafe(width * height * 3);
    const [r, g, b] = bg.map(clamp255);
    for (let i = 0; i < this.data.length; i += 3) {
      this.data[i] = r;
      this.data[i + 1] = g;
      this.data[i + 2] = b;
    }
    /** @type {ClipRect} */
    this.clipRect = { x0: 0, y0: 0, x1: width, y1: height };
    this._cov = new Float32Array(width + 2);
  }

  /** Restricts all drawing to the pixel rect (clamped to the canvas). */
  setClip(x, y, w, h) {
    this.clipRect = {
      x0: Math.max(0, Math.floor(x)),
      y0: Math.max(0, Math.floor(y)),
      x1: Math.min(this.width, Math.ceil(x + w)),
      y1: Math.min(this.height, Math.ceil(y + h)),
    };
  }

  clearClip() {
    this.clipRect = { x0: 0, y0: 0, x1: this.width, y1: this.height };
  }

  /** Runs `fn` with the clip temporarily set to the rect, restoring the previous clip afterwards. */
  withClip(x, y, w, h, fn) {
    const saved = this.clipRect;
    this.setClip(x, y, w, h);
    try {
      return fn();
    } finally {
      this.clipRect = saved;
    }
  }

  _scan(rings, rule, sink) {
    scanRings(rings, rule, this.clipRect, this._cov, sink);
  }

  /** The pixel as [r,g,b], or null outside the canvas. */
  getPixel(x, y) {
    x = Math.floor(x);
    y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return null;
    const i = (y * this.width + x) * 3;
    return [this.data[i], this.data[i + 1], this.data[i + 2]];
  }

  /** Blends one pixel (integer position, clipped). */
  setPixel(x, y, color, alpha = 1) {
    const { x0, y0, x1, y1 } = this.clipRect;
    if (x < x0 || y < y0 || x >= x1 || y >= y1) return;
    const i = (y * this.width + x) * 3;
    const d = this.data;
    if (alpha >= 0.999) {
      d[i] = color[0];
      d[i + 1] = color[1];
      d[i + 2] = color[2];
    } else if (alpha > 0) {
      d[i] = Math.round(d[i] + (color[0] - d[i]) * alpha);
      d[i + 1] = Math.round(d[i + 1] + (color[1] - d[i + 1]) * alpha);
      d[i + 2] = Math.round(d[i + 2] + (color[2] - d[i + 2]) * alpha);
    }
  }

  /**
   * Fills the rings (pixel coordinates) with a solid colour.
   * @param {{x:number,y:number}[][]} rings
   * @param {Rgb} color
   * @param {{ alpha?: number, rule?: 'nonzero'|'evenodd' }} [opts]
   */
  fillRings(rings, color, { alpha = 1, rule = 'nonzero' } = {}) {
    if (!(alpha > 0)) return;
    const [r, g, b] = color;
    const d = this.data;
    const w = this.width;
    this._scan(rings, rule, (y, lo, hi, cov) => {
      let idx = (y * w + lo) * 3;
      for (let x = lo; x <= hi; x++, idx += 3) {
        let c = cov[x];
        if (c <= 0.002) continue;
        if (c > 1) c = 1;
        const a = c * alpha;
        if (a >= 0.999) {
          d[idx] = r;
          d[idx + 1] = g;
          d[idx + 2] = b;
        } else {
          d[idx] = Math.round(d[idx] + (r - d[idx]) * a);
          d[idx + 1] = Math.round(d[idx + 1] + (g - d[idx + 1]) * a);
          d[idx + 2] = Math.round(d[idx + 2] + (b - d[idx + 2]) * a);
        }
      }
    });
  }

  /** Fills one polygon. */
  fillPolygon(points, color, opts) {
    this.fillRings([points], color, opts);
  }

  /**
   * Coverage mask (0..255 per pixel, canvas-sized) of the rings. mode 'max' keeps the larger value where masks
   * overlap, 'add' saturates the sum (the right choice for a union of polygons that share edges).
   * @returns {Uint8Array}
   */
  coverage(rings, rule = 'nonzero', mask = new Uint8Array(this.width * this.height), mode = 'max') {
    const w = this.width;
    this._scan(rings, rule, (y, lo, hi, cov) => {
      let i = y * w + lo;
      for (let x = lo; x <= hi; x++, i++) {
        const c = Math.min(1, cov[x]) * 255;
        if (c <= 0.5) continue;
        if (mode === 'add') mask[i] = Math.min(255, mask[i] + Math.round(c));
        else if (c > mask[i]) mask[i] = Math.round(c);
      }
    });
    return mask;
  }

  /**
   * Fills the rings with diagonal hatch lines (thickness/spacing in pixels).
   * @param {{ x: number, y: number }[][]} rings
   * @param {Rgb} color
   * @param {{ alpha?: number, rule?: 'nonzero'|'evenodd', spacing?: number, thickness?: number, direction?: 'down'|'up' }} [opts]
   */
  hatchRings(rings, color, { alpha = 1, rule = 'nonzero', spacing = 6, thickness = 2, direction = 'down' } = {}) {
    if (!(alpha > 0)) return;
    const sp = Math.max(2, Math.round(spacing));
    const th = Math.max(1, Math.min(sp - 1, Math.round(thickness)));
    const w = this.width;
    const d = this.data;
    const [r, g, b] = color;
    this._scan(rings, rule, (y, lo, hi, cov) => {
      let idx = (y * w + lo) * 3;
      for (let x = lo; x <= hi; x++, idx += 3) {
        let c = cov[x];
        if (c <= 0.002) continue;
        const phase = (((direction === 'up' ? x - y : x + y) % sp) + sp) % sp;
        if (phase >= th) continue;
        if (c > 1) c = 1;
        const a = c * alpha;
        d[idx] = Math.round(d[idx] + (r - d[idx]) * a);
        d[idx + 1] = Math.round(d[idx + 1] + (g - d[idx + 1]) * a);
        d[idx + 2] = Math.round(d[idx + 2] + (b - d[idx + 2]) * a);
      }
    });
  }

  /**
   * Strokes a polyline / closed polygon with a true thickness (anti-aliased; width < 1 gives a fainter line).
   * @param {{ x: number, y: number }[]} points
   * @param {{ closed?: boolean, width?: number, color: Rgb, alpha?: number, dash?: [number, number] | null }} opts
   */
  strokePath(points, { closed = false, width = 1, color, alpha = 1, dash = null }) {
    const quads = strokeQuads(points, closed, width, dash, this.clipRect);
    if (quads.length > 0) this.fillRings(quads, color, { alpha, rule: 'nonzero' });
  }

  /** Strokes every ring as a closed outline in ONE pass (overlaps are not double-blended within a ring set). */
  strokeRings(rings, { width = 1, color, alpha = 1, dash = null }) {
    const quads = [];
    for (const ring of rings) quads.push(...strokeQuads(ring, true, width, dash, this.clipRect));
    if (quads.length > 0) this.fillRings(quads, color, { alpha, rule: 'nonzero' });
  }

  fillCircle(cx, cy, r, color, alpha = 1) {
    if (!(r > 0)) return;
    this.fillRings([circle(cx, cy, r)], color, { alpha });
  }

  strokeCircle(cx, cy, r, { width = 1, color, alpha = 1 }) {
    if (!(r > 0)) return;
    this.strokePath(circle(cx, cy, r), { closed: true, width, color, alpha });
  }

  /** Axis-aligned rectangle on whole pixels (plates, bars). */
  fillRect(x, y, w, h, color, alpha = 1) {
    const { x0, y0, x1, y1 } = this.clipRect;
    const xa = Math.max(x0, Math.round(x));
    const ya = Math.max(y0, Math.round(y));
    const xb = Math.min(x1, Math.round(x + w));
    const yb = Math.min(y1, Math.round(y + h));
    for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) this.setPixel(xx, yy, color, alpha);
  }

  strokeRect(x, y, w, h, color, alpha = 1, thickness = 1) {
    this.fillRect(x, y, w, thickness, color, alpha);
    this.fillRect(x, y + h - thickness, w, thickness, color, alpha);
    this.fillRect(x, y + thickness, thickness, h - 2 * thickness, color, alpha);
    this.fillRect(x + w - thickness, y + thickness, thickness, h - 2 * thickness, color, alpha);
  }

  /**
   * Darkens (or tints toward black) the pixels of the clip rect by `1 - (1 - factor) * (1 - mask/255)`: where the
   * mask is 255 nothing changes, where it is 0 colours are multiplied by `factor`.
   * @param {Uint8Array} mask canvas-sized coverage of the area that stays bright
   * @param {number} factor 0..1
   */
  dimOutsideMask(mask, factor) {
    const { x0, y0, x1, y1 } = this.clipRect;
    const d = this.data;
    for (let y = y0; y < y1; y++) {
      let i = y * this.width + x0;
      let idx = i * 3;
      for (let x = x0; x < x1; x++, i++, idx += 3) {
        const m = mask[i];
        if (m >= 255) continue;
        const k = 1 - (1 - factor) * (1 - m / 255);
        d[idx] = Math.round(d[idx] * k);
        d[idx + 1] = Math.round(d[idx + 1] * k);
        d[idx + 2] = Math.round(d[idx + 2] * k);
      }
    }
  }

  /**
   * Draws text with the 5x7 font; (x, y) is the top-left of the first glyph. A halo (dark by default) keeps it
   * readable on any ground colour. Returns the rect covered by the glyphs (without the halo).
   * @param {string} str
   * @param {number} x
   * @param {number} y
   * @param {Rgb} color
   * @param {{ scale?: number, halo?: Rgb | null, haloAlpha?: number }} [opts]
   * @returns {{ x: number, y: number, w: number, h: number }}
   */
  drawText(str, x, y, color, { scale = 1, halo = [0, 0, 0], haloAlpha = 0.85 } = {}) {
    const s = Math.max(1, Math.floor(scale));
    x = Math.round(x);
    y = Math.round(y);
    const tw = textWidth(str, s);
    const th = textHeight(s);
    const rect = { x, y, w: tw, h: th };
    if (tw === 0) return rect;
    const pad = halo ? s : 0;
    const bw = tw + 2 * pad;
    const bh = th + 2 * pad;
    const lit = new Uint8Array(bw * bh);
    forEachTextPixel(str, pad, pad, s, (px, py) => {
      lit[py * bw + px] = 1;
    });
    if (halo) {
      for (let py = 0; py < bh; py++) {
        for (let px = 0; px < bw; px++) {
          if (lit[py * bw + px] === 1) continue;
          let near = false;
          for (let dy = -pad; dy <= pad && !near; dy++) {
            const qy = py + dy;
            if (qy < 0 || qy >= bh) continue;
            for (let dx = -pad; dx <= pad; dx++) {
              const qx = px + dx;
              if (qx >= 0 && qx < bw && lit[qy * bw + qx] === 1) {
                near = true;
                break;
              }
            }
          }
          if (near) this.setPixel(x - pad + px, y - pad + py, halo, haloAlpha);
        }
      }
    }
    for (let py = 0; py < bh; py++) for (let px = 0; px < bw; px++) if (lit[py * bw + px] === 1) this.setPixel(x - pad + px, y - pad + py, color, 1);
    return rect;
  }

  /** Copies another canvas (or any {width,height,data} RGB buffer) onto this one at (ox, oy), clipped. */
  blit(src, ox, oy) {
    const { x0, y0, x1, y1 } = this.clipRect;
    for (let sy = 0; sy < src.height; sy++) {
      const dy = oy + sy;
      if (dy < y0 || dy >= y1) continue;
      const sxa = Math.max(0, x0 - ox);
      const sxb = Math.min(src.width, x1 - ox);
      if (sxb <= sxa) continue;
      const from = (sy * src.width + sxa) * 3;
      const to = (dy * this.width + ox + sxa) * 3;
      src.data.copy ? src.data.copy(this.data, to, from, from + (sxb - sxa) * 3) : this.data.set(src.data.subarray(from, from + (sxb - sxa) * 3), to);
    }
  }
}
