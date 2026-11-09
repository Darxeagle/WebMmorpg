import { describe, it, expect } from 'vitest';
import { Canvas, strokeQuads, scanRings, SUBSAMPLES } from '../../lib/render/raster.js';
import { pointInPolygon, signedArea, distancePointToSegment } from '../../lib/bridge/editorBridge.js';
import { mulberry32 } from '../../lib/kernel/rng.js';
import { ellipsePolygon } from '../../lib/geom/poly.js';

const RED = [200, 0, 0];
const px = (cv, x, y) => cv.getPixel(x, y);
const poly = (...xy) => xy.map(([x, y]) => ({ x, y }));
const countNot = (cv, bg) => {
  let n = 0;
  for (let i = 0; i < cv.data.length; i += 3) if (cv.data[i] !== bg[0] || cv.data[i + 1] !== bg[1] || cv.data[i + 2] !== bg[2]) n++;
  return n;
};
const sum = (mask) => mask.reduce((a, b) => a + b, 0) / 255;

function minEdgeDistance(p, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) best = Math.min(best, distancePointToSegment(p, ring[i], ring[(i + 1) % ring.length]));
  return best;
}

describe('Canvas basics', () => {
  it('creates a filled buffer and rejects silly sizes', () => {
    const cv = new Canvas(4, 3, [1, 2, 3]);
    expect(cv.data.length).toBe(36);
    expect(px(cv, 3, 2)).toEqual([1, 2, 3]);
    expect(Buffer.isBuffer(cv.data)).toBe(true);
    for (const [w, h] of [[0, 5], [5, 0], [-1, 5], [2.5, 3], [100000, 100000]]) expect(() => new Canvas(w, h), `${w}x${h}`).toThrow(RangeError);
  });

  it('getPixel is null outside; setPixel is clipped and blends', () => {
    const cv = new Canvas(5, 5, [0, 0, 0]);
    expect(cv.getPixel(-1, 0)).toBeNull();
    expect(cv.getPixel(5, 0)).toBeNull();
    cv.setPixel(2, 2, [200, 100, 50], 0.5);
    expect(px(cv, 2, 2)).toEqual([100, 50, 25]);
    cv.setPixel(-3, 2, RED);
    cv.setPixel(9, 9, RED);
    cv.setClip(0, 0, 2, 2);
    cv.setPixel(3, 3, RED);
    expect(px(cv, 3, 3)).toEqual([0, 0, 0]);
  });
});

describe('polygon fill: interior and exterior match the editor pointInPolygon', () => {
  const shapes = {
    triangle: poly([3.2, 2.1], [37.4, 8.6], [14.8, 27.3]),
    // concave "L"
    concave: poly([4, 4], [30, 4], [30, 12], [14, 12], [14, 26], [4, 26]),
    // concave arrow head
    arrow: poly([20, 3], [36, 27], [20, 19], [4, 27]),
    rotatedRect: poly([10, 5], [32, 12], [26, 27], [5, 20]),
  };
  for (const [name, ring] of Object.entries(shapes)) {
    it(`${name}: every pixel clearly inside is filled, every pixel clearly outside is not`, () => {
      const W = 40;
      const H = 32;
      const cv = new Canvas(W, H, [0, 0, 0]);
      cv.fillRings([ring], RED);
      let checked = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const c = { x: x + 0.5, y: y + 0.5 };
          if (minEdgeDistance(c, ring) < 1.0) continue; // edge pixels are anti-aliased: only the interior/exterior is compared
          const inside = pointInPolygon(c, ring);
          const ours = px(cv, x, y);
          expect(ours, `(${x},${y}) ours`).toEqual(inside ? RED : [0, 0, 0]);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(500);
    });
  }

  it('winding direction does not matter for a single ring', () => {
    const ring = shapes.concave;
    const a = new Canvas(40, 32, [0, 0, 0]);
    const b = new Canvas(40, 32, [0, 0, 0]);
    a.fillRings([ring], RED);
    b.fillRings([[...ring].reverse()], RED);
    expect(Buffer.compare(a.data, b.data)).toBe(0);
    expect(signedArea(ring) * signedArea([...ring].reverse())).toBeLessThan(0);
  });
});

describe('anti-aliasing and alpha', () => {
  it('a vertical edge half way through a pixel covers exactly 0.5', () => {
    const cv = new Canvas(30, 10, [0, 0, 0]);
    cv.fillRings([poly([10.5, 0], [20.5, 0], [20.5, 10], [10.5, 10])], [200, 200, 200]);
    expect(px(cv, 9, 5)).toEqual([0, 0, 0]);
    expect(px(cv, 10, 5)).toEqual([100, 100, 100]);
    expect(px(cv, 11, 5)).toEqual([200, 200, 200]);
    expect(px(cv, 19, 5)).toEqual([200, 200, 200]);
    expect(px(cv, 20, 5)).toEqual([100, 100, 100]);
    expect(px(cv, 21, 5)).toEqual([0, 0, 0]);
  });

  it('a horizontal edge half way through a pixel row covers about half (4 sub-scanlines)', () => {
    const cv = new Canvas(10, 20, [0, 0, 0]);
    cv.fillRings([poly([0, 5.5], [10, 5.5], [10, 15.5], [0, 15.5])], [200, 200, 200]);
    expect(px(cv, 3, 4)).toEqual([0, 0, 0]);
    expect(px(cv, 3, 5)).toEqual([100, 100, 100]);
    expect(px(cv, 3, 6)).toEqual([200, 200, 200]);
    expect(px(cv, 3, 15)).toEqual([100, 100, 100]);
    expect(px(cv, 3, 16)).toEqual([0, 0, 0]);
  });

  it('coverage steps are 1/SUBSAMPLES vertically', () => {
    expect(SUBSAMPLES).toBe(4);
    const cv = new Canvas(4, 4, [0, 0, 0]);
    cv.fillRings([poly([0, 1.25], [4, 1.25], [4, 3], [0, 3])], [255, 255, 255]);
    // rows 1: covers y in [1.25,2): sub-samples at 1.125 (no) 1.375 1.625 1.875 (yes) -> 3/4
    expect(px(cv, 1, 1)[0]).toBe(Math.round(255 * 0.75));
  });

  it('alpha scales the coverage and blends over the existing colour', () => {
    const cv = new Canvas(8, 8, [100, 100, 100]);
    cv.fillRings([poly([0, 0], [8, 0], [8, 8], [0, 8])], [200, 0, 0], { alpha: 0.5 });
    expect(px(cv, 4, 4)).toEqual([150, 50, 50]);
    cv.fillRings([poly([0, 0], [8, 0], [8, 8], [0, 8])], [0, 0, 0], { alpha: 0 });
    expect(px(cv, 4, 4)).toEqual([150, 50, 50]);
  });

  it('the covered area of random simple polygons matches the shoelace area', () => {
    const rnd = mulberry32(11);
    for (let k = 0; k < 40; k++) {
      const n = 5 + Math.floor(rnd() * 12);
      const cx = 100 + rnd() * 20;
      const cy = 100 + rnd() * 20;
      const ring = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const r = 20 + rnd() * 60;
        ring.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
      }
      const cv = new Canvas(220, 220, [0, 0, 0]);
      const mask = cv.coverage([ring]);
      const truth = Math.abs(signedArea(ring));
      expect(Math.abs(sum(mask) - truth) / truth, `polygon ${k}`).toBeLessThan(0.015);
    }
  });
});

describe('holes and fill rules', () => {
  const outer = poly([2, 2], [28, 2], [28, 28], [2, 28]);
  const inner = poly([10, 10], [20, 10], [20, 20], [10, 20]);

  it('evenodd: a ring inside a ring is a hole, whatever its winding', () => {
    for (const hole of [inner, [...inner].reverse()]) {
      const cv = new Canvas(30, 30, [0, 0, 0]);
      cv.fillRings([outer, hole], RED, { rule: 'evenodd' });
      expect(px(cv, 5, 5)).toEqual(RED);
      expect(px(cv, 15, 15)).toEqual([0, 0, 0]);
      expect(px(cv, 24, 15)).toEqual(RED);
    }
  });

  it('nonzero: an opposite-wound inner ring is a hole, a same-wound one is filled', () => {
    const a = new Canvas(30, 30, [0, 0, 0]);
    a.fillRings([outer, [...inner].reverse()], RED, { rule: 'nonzero' });
    expect(px(a, 15, 15)).toEqual([0, 0, 0]);
    const b = new Canvas(30, 30, [0, 0, 0]);
    b.fillRings([outer, inner], RED, { rule: 'nonzero' });
    expect(px(b, 15, 15)).toEqual(RED);
  });

  it('overlapping rings of one shape are not double blended (translucent fill stays uniform)', () => {
    const cv = new Canvas(30, 30, [0, 0, 0]);
    cv.fillRings([poly([0, 0], [20, 0], [20, 20], [0, 20]), poly([10, 10], [30, 10], [30, 30], [10, 30])], [200, 200, 200], { alpha: 0.5 });
    expect(px(cv, 15, 15)).toEqual([100, 100, 100]); // the overlap
    expect(px(cv, 5, 5)).toEqual([100, 100, 100]);
  });

  it('a self-overlapping bow tie fills both lobes with nonzero', () => {
    const cv = new Canvas(30, 30, [0, 0, 0]);
    cv.fillRings([poly([2, 2], [28, 28], [28, 2], [2, 28])], RED, { rule: 'nonzero' });
    expect(px(cv, 5, 15)).toEqual(RED); // left lobe
    expect(px(cv, 24, 15)).toEqual(RED); // right lobe
    expect(px(cv, 15, 5)).toEqual([0, 0, 0]); // above and below the crossing is outside
    expect(px(cv, 15, 25)).toEqual([0, 0, 0]);
  });
});

describe('clipping', () => {
  it('a polygon partly outside the canvas draws its visible part; fully outside draws nothing', () => {
    const cv = new Canvas(20, 20, [0, 0, 0]);
    cv.fillRings([poly([-10, -10], [10, -10], [10, 10], [-10, 10])], RED);
    expect(px(cv, 0, 0)).toEqual(RED);
    expect(px(cv, 9, 9)).toEqual(RED);
    expect(px(cv, 10, 10)).toEqual([0, 0, 0]);
    const other = new Canvas(20, 20, [0, 0, 0]);
    for (const p of [poly([-50, -50], [-30, -50], [-30, -30]), poly([30, 30], [50, 30], [50, 50]), poly([25, 0], [40, 0], [40, 10]), poly([0, 25], [10, 25], [10, 40])]) other.fillRings([p], RED);
    expect(countNot(other, [0, 0, 0])).toBe(0);
  });

  it('setClip restricts every primitive; withClip restores the previous clip', () => {
    const cv = new Canvas(30, 30, [0, 0, 0]);
    cv.withClip(10, 10, 10, 10, () => {
      cv.fillRings([poly([0, 0], [30, 0], [30, 30], [0, 30])], RED);
      cv.strokePath([{ x: 0, y: 5 }, { x: 30, y: 5 }], { width: 3, color: [0, 255, 0] });
      cv.drawText('XX', 0, 0, [0, 0, 255]);
      cv.fillRect(0, 0, 30, 3, [9, 9, 9]);
      cv.fillCircle(5, 5, 4, [9, 9, 9]);
    });
    expect(px(cv, 9, 12)).toEqual([0, 0, 0]);
    expect(px(cv, 10, 12)).toEqual(RED);
    expect(px(cv, 19, 19)).toEqual(RED);
    expect(px(cv, 20, 20)).toEqual([0, 0, 0]);
    expect(px(cv, 15, 5)).toEqual([0, 0, 0]);
    expect(cv.clipRect).toEqual({ x0: 0, y0: 0, x1: 30, y1: 30 });
    cv.setClip(-5, -5, 100, 100);
    expect(cv.clipRect).toEqual({ x0: 0, y0: 0, x1: 30, y1: 30 });
  });
});

describe('degenerate and hostile input is a no-op, never an exception or a hang', () => {
  const blank = () => new Canvas(20, 20, [0, 0, 0]);
  it('fewer than 3 points, collinear, duplicate and zero-area rings draw nothing', () => {
    const cases = {
      none: [],
      oneRing2pts: [poly([1, 1], [9, 9])],
      collinear: [poly([1, 1], [5, 5], [9, 9], [12, 12])],
      allSame: [poly([5, 5], [5, 5], [5, 5], [5, 5])],
      zeroHeight: [poly([1, 7], [9, 7], [15, 7])],
      nonArray: [null, undefined, 7, 'x'],
      emptyRing: [[]],
    };
    for (const [name, rings] of Object.entries(cases)) {
      const cv = blank();
      expect(() => cv.fillRings(rings, RED), name).not.toThrow();
      expect(countNot(cv, [0, 0, 0]), name).toBe(0);
    }
  });

  it('non-finite coordinates skip the ring (and only that ring)', () => {
    const cv = blank();
    cv.fillRings([poly([0, 0], [NaN, 5], [10, 10]), poly([0, 0], [Infinity, 5], [10, 10]), poly([2, 2], [8, 2], [8, 8], [2, 8])], RED);
    expect(px(cv, 5, 5)).toEqual(RED);
    expect(px(cv, 15, 15)).toEqual([0, 0, 0]);
    expect(() => cv.strokePath(poly([0, 0], [NaN, 5], [Infinity, Infinity]), { width: 2, color: RED })).not.toThrow();
    expect(() => cv.fillCircle(NaN, 3, 4, RED)).not.toThrow();
  });

  it('huge coordinates are clamped and clipped: a giant polygon fills the canvas, a far away one draws nothing', () => {
    const cv = blank();
    cv.fillRings([poly([-1e15, -1e15], [1e15, -1e15], [1e15, 1e15], [-1e15, 1e15])], RED);
    expect(countNot(cv, [0, 0, 0])).toBe(400);
    const far = blank();
    far.fillRings([poly([1e12, 1e12], [1e12 + 5, 1e12], [1e12, 1e12 + 5])], RED);
    expect(countNot(far, [0, 0, 0])).toBe(0);
    const mixed = blank();
    mixed.fillRings([poly([5, 5], [1e9, 5], [1e9, 15], [5, 15])], RED);
    expect(px(mixed, 10, 10)).toEqual(RED);
    expect(px(mixed, 19, 14)).toEqual(RED);
    expect(px(mixed, 4, 10)).toEqual([0, 0, 0]);
    const long = blank();
    const t0 = performance.now();
    long.strokePath(poly([-1e9, 10], [1e9, 10]), { width: 3, color: RED, dash: [4, 3] });
    long.strokePath(poly([-1e9, 5], [1e9, 6]), { width: 1, color: RED });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(countNot(long, [0, 0, 0])).toBeGreaterThan(30);
  });

  it('duplicate consecutive vertices do not change the result', () => {
    const base = poly([3, 3], [17, 3], [17, 12], [10, 17], [3, 12]);
    const dup = [];
    for (const p of base) dup.push(p, { ...p }, { ...p });
    const a = blank();
    const b = blank();
    a.fillRings([base], RED);
    b.fillRings([dup], RED);
    expect(Buffer.compare(a.data, b.data)).toBe(0);
  });

  it('fuzz: random polygons (inside, outside, spiky, self-intersecting) never throw and stay inside the buffer', () => {
    const rnd = mulberry32(2024);
    for (let k = 0; k < 300; k++) {
      const n = 3 + Math.floor(rnd() * 9);
      const scale = [5, 50, 5000, 1e7][Math.floor(rnd() * 4)];
      const ring = [];
      for (let i = 0; i < n; i++) ring.push({ x: (rnd() - 0.5) * scale * 2 + 10, y: (rnd() - 0.5) * scale * 2 + 10 });
      const cv = new Canvas(24, 24, [7, 7, 7]);
      expect(() => {
        cv.fillRings([ring], RED, { alpha: rnd(), rule: rnd() < 0.5 ? 'evenodd' : 'nonzero' });
        cv.strokePath(ring, { closed: rnd() < 0.5, width: rnd() * 6, color: RED, dash: rnd() < 0.3 ? [3, 2] : null });
        cv.hatchRings([ring], RED, { spacing: 2 + Math.floor(rnd() * 9), thickness: 1 + Math.floor(rnd() * 4) });
        cv.coverage([ring]);
      }, `fuzz ${k}`).not.toThrow();
      expect(cv.data.length).toBe(24 * 24 * 3);
    }
  });
});

describe('strokes', () => {
  it('a horizontal line of width 2 centred on a pixel boundary covers exactly two rows', () => {
    const cv = new Canvas(20, 10, [0, 0, 0]);
    cv.strokePath(poly([2, 5], [18, 5]), { width: 2, color: [255, 255, 255] });
    expect(px(cv, 10, 3)).toEqual([0, 0, 0]);
    expect(px(cv, 10, 4)).toEqual([255, 255, 255]);
    expect(px(cv, 10, 5)).toEqual([255, 255, 255]);
    expect(px(cv, 10, 6)).toEqual([0, 0, 0]);
  });

  it('a 1 px line off the pixel grid spreads over two rows with the right coverage', () => {
    const cv = new Canvas(20, 10, [0, 0, 0]);
    cv.strokePath(poly([2, 4.5], [18, 4.5]), { width: 1, color: [200, 200, 200] });
    expect(px(cv, 10, 4)).toEqual([200, 200, 200]);
    const cv2 = new Canvas(20, 10, [0, 0, 0]);
    cv2.strokePath(poly([2, 5], [18, 5]), { width: 1, color: [200, 200, 200] });
    expect(px(cv2, 10, 4)[0]).toBe(100);
    expect(px(cv2, 10, 5)[0]).toBe(100);
  });

  it('a closed stroke outlines a polygon and leaves the inside alone', () => {
    const cv = new Canvas(30, 30, [0, 0, 0]);
    cv.strokeRings([poly([5, 5], [25, 5], [25, 25], [5, 25])], { width: 2, color: RED });
    expect(px(cv, 15, 5)).toEqual(RED);
    expect(px(cv, 5, 15)).toEqual(RED);
    expect(px(cv, 15, 15)).toEqual([0, 0, 0]);
    expect(px(cv, 2, 15)).toEqual([0, 0, 0]);
  });

  it('a dash pattern keeps its phase across segments and leaves gaps', () => {
    const cv = new Canvas(60, 8, [0, 0, 0]);
    cv.strokePath(poly([0, 4], [60, 4]), { width: 2, color: RED, dash: [6, 4] });
    const row = [...Array(60).keys()].map((x) => px(cv, x, 3)[0] === 200);
    // period 10: on for 6, off for 4
    for (let x = 0; x < 60; x++) expect(row[x], `x=${x}`).toBe(x % 10 < 6);
    const quads = strokeQuads(poly([0, 0], [10, 0], [10, 10]), false, 2, [4, 4], { x0: -5, y0: -5, x1: 50, y1: 50 });
    expect(quads.length).toBeGreaterThanOrEqual(4);
  });

  it('width <= 0, fewer than 2 points: nothing', () => {
    const cv = new Canvas(10, 10, [0, 0, 0]);
    cv.strokePath(poly([0, 5], [10, 5]), { width: 0, color: RED });
    cv.strokePath(poly([4, 4]), { width: 3, color: RED });
    expect(countNot(cv, [0, 0, 0])).toBe(0);
  });
});

describe('circles, rects, hatch, masks', () => {
  it('fillCircle covers the centre and not the corners (the circle is geom ellipsePolygon: a ring around the centre)', () => {
    const cv = new Canvas(21, 21, [0, 0, 0]);
    cv.fillCircle(10.5, 10.5, 6, RED);
    expect(px(cv, 10, 10)).toEqual(RED);
    expect(px(cv, 10, 5)).toEqual(RED);
    expect(px(cv, 0, 0)).toEqual([0, 0, 0]);
    expect(px(cv, 10, 3)).toEqual([0, 0, 0]);
    const ring = ellipsePolygon({ cx: 0, cy: 0, rx: 10, ry: 10, n: 16 });
    expect(ring).toHaveLength(16);
    for (const p of ring) expect(Math.hypot(p.x, p.y)).toBeCloseTo(10, 6);
  });

  it('fillRect / strokeRect work on whole pixels and clip', () => {
    const cv = new Canvas(10, 10, [0, 0, 0]);
    cv.fillRect(2, 2, 3, 2, RED);
    expect(countNot(cv, [0, 0, 0])).toBe(6);
    cv.fillRect(-5, -5, 100, 100, [1, 1, 1]);
    expect(countNot(cv, [1, 1, 1])).toBe(0);
    const out = new Canvas(10, 10, [0, 0, 0]);
    out.strokeRect(1, 1, 8, 8, RED);
    expect(px(out, 1, 1)).toEqual(RED);
    expect(px(out, 4, 4)).toEqual([0, 0, 0]);
    expect(px(out, 8, 8)).toEqual(RED);
  });

  it('hatch paints a diagonal pattern only inside the ring', () => {
    const cv = new Canvas(40, 40, [0, 0, 0]);
    cv.hatchRings([poly([5, 5], [35, 5], [35, 35], [5, 35])], RED, { spacing: 6, thickness: 2 });
    let lit = 0;
    let dark = 0;
    for (let y = 6; y < 34; y++) for (let x = 6; x < 34; x++) (px(cv, x, y)[0] === 200 ? lit++ : dark++);
    expect(lit).toBeGreaterThan(150);
    expect(dark).toBeGreaterThan(lit);
    expect(px(cv, 2, 2)).toEqual([0, 0, 0]);
    // a pixel pattern with period 6 along x+y
    expect(px(cv, 10, 10)[0] === 200).toBe(px(cv, 16, 10)[0] === 200);
  });

  it('coverage masks: max vs add, and union of edge-sharing rects reaches full coverage (no seam)', () => {
    const cv = new Canvas(20, 10, [0, 0, 0]);
    const left = poly([0, 0], [10.4, 0], [10.4, 10], [0, 10]);
    const right = poly([10.4, 0], [20, 0], [20, 10], [10.4, 10]);
    const addMask = cv.coverage([left], 'nonzero', undefined, 'add');
    cv.coverage([right], 'nonzero', addMask, 'add');
    expect(addMask[5 * 20 + 10]).toBeGreaterThanOrEqual(253);
    const maxMask = cv.coverage([left]);
    cv.coverage([right], 'nonzero', maxMask, 'max');
    expect(maxMask[5 * 20 + 10]).toBeLessThan(200);
  });

  it('dimOutsideMask multiplies by the factor where the mask is 0 and leaves 255 alone', () => {
    const cv = new Canvas(10, 10, [200, 100, 50]);
    const mask = cv.coverage([poly([0, 0], [5, 0], [5, 10], [0, 10])]);
    cv.dimOutsideMask(mask, 0.5);
    expect(px(cv, 2, 5)).toEqual([200, 100, 50]);
    expect(px(cv, 8, 5)).toEqual([100, 50, 25]);
  });

  it('blit copies, clipped', () => {
    const src = new Canvas(4, 4, [9, 9, 9]);
    const dst = new Canvas(6, 6, [0, 0, 0]);
    dst.blit(src, 4, 4);
    expect(px(dst, 5, 5)).toEqual([9, 9, 9]);
    expect(px(dst, 3, 3)).toEqual([0, 0, 0]);
    dst.blit(src, -2, -2);
    expect(px(dst, 1, 1)).toEqual([9, 9, 9]);
    expect(px(dst, 2, 2)).toEqual([0, 0, 0]);
  });
});

describe('text', () => {
  it('drawText returns the covered rect, lights pixels, haloes them and is clipped', () => {
    const cv = new Canvas(40, 12, [0, 0, 0]);
    const rect = cv.drawText('Hi', 3, 2, [255, 255, 255]);
    expect(rect).toEqual({ x: 3, y: 2, w: 11, h: 7 });
    let lit = 0;
    for (let y = 0; y < 12; y++) for (let x = 0; x < 40; x++) if (px(cv, x, y)[0] === 255) lit++;
    expect(lit).toBeGreaterThan(10);
    const white = new Canvas(40, 12, [200, 200, 200]);
    white.drawText('Hi', 3, 2, [255, 255, 255]);
    expect(px(white, 2, 5)[0]).toBeLessThan(200); // dark halo next to the glyph
    const noHalo = new Canvas(40, 12, [200, 200, 200]);
    noHalo.drawText('Hi', 3, 2, [255, 255, 255], { halo: null });
    expect(px(noHalo, 2, 5)[0]).toBe(200);
  });

  it('scale 2 doubles the glyph size; empty text draws nothing', () => {
    const cv = new Canvas(40, 20, [0, 0, 0]);
    expect(cv.drawText('A', 0, 0, [255, 255, 255], { scale: 2, halo: null })).toEqual({ x: 0, y: 0, w: 10, h: 14 });
    expect(cv.drawText('', 0, 0, [255, 255, 255]).w).toBe(0);
  });
});

describe('scanRings contract', () => {
  it('reports each touched row once, in order, with coverage <= ~1', () => {
    const rows = [];
    const cov = new Float32Array(20);
    scanRings([poly([2, 2], [10, 2], [10, 6], [2, 6])], 'nonzero', { x0: 0, y0: 0, x1: 18, y1: 18 }, cov, (y, lo, hi, c) => {
      rows.push([y, lo, hi]);
      for (let x = lo; x <= hi; x++) expect(c[x]).toBeLessThanOrEqual(1.0001);
    });
    expect(rows.map((r) => r[0])).toEqual([2, 3, 4, 5]);
    expect(rows.every((r) => r[1] === 2 && r[2] === 9)).toBe(true);
    expect(cov.every((v) => v === 0)).toBe(true); // the scratch is left zeroed
  });
});
