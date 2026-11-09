import { describe, it, expect } from 'vitest';
import { createBuffer, setPixel, blendPixel, fillPolygon, tintPolygon, fillCircle, downscale } from '../src/render/drawBuffer.js';

function px(buf, x, y) {
  const idx = (y * buf.width + x) * 3;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2]];
}

describe('drawBuffer', () => {
  it('createBuffer fills every pixel with the given color', () => {
    const buf = createBuffer(2, 2, [10, 20, 30]);
    expect(px(buf, 0, 0)).toEqual([10, 20, 30]);
    expect(px(buf, 1, 1)).toEqual([10, 20, 30]);
  });

  it('setPixel overwrites and silently no-ops out of bounds', () => {
    const buf = createBuffer(2, 2);
    setPixel(buf, 0, 0, [1, 2, 3]);
    expect(px(buf, 0, 0)).toEqual([1, 2, 3]);
    expect(() => setPixel(buf, -1, 0, [1, 2, 3])).not.toThrow();
    expect(() => setPixel(buf, 5, 0, [1, 2, 3])).not.toThrow();
  });

  it('blendPixel mixes toward the target color by alpha, not a hard overwrite', () => {
    const buf = createBuffer(1, 1, [0, 0, 0]);
    blendPixel(buf, 0, 0, [200, 200, 200], 0.5);
    expect(px(buf, 0, 0)).toEqual([100, 100, 100]);
  });

  it('fillPolygon fills a square exactly, leaving pixels outside it untouched', () => {
    const buf = createBuffer(10, 10, [0, 0, 0]);
    fillPolygon(buf, [{ x: 2, y: 2 }, { x: 6, y: 2 }, { x: 6, y: 6 }, { x: 2, y: 6 }], [255, 0, 0]);

    expect(px(buf, 3, 3)).toEqual([255, 0, 0]); // inside
    expect(px(buf, 0, 0)).toEqual([0, 0, 0]);   // outside
    expect(px(buf, 8, 8)).toEqual([0, 0, 0]);   // outside
  });

  it('tintPolygon blends rather than overwrites the filled region', () => {
    const buf = createBuffer(10, 10, [0, 0, 0]);
    tintPolygon(buf, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], [200, 200, 200], 0.5);
    expect(px(buf, 5, 5)).toEqual([100, 100, 100]);
  });

  it('fillCircle only touches pixels within the radius', () => {
    const buf = createBuffer(11, 11, [0, 0, 0]);
    fillCircle(buf, 5, 5, 3, [1, 2, 3]);
    expect(px(buf, 5, 5)).toEqual([1, 2, 3]);   // center
    expect(px(buf, 0, 0)).toEqual([0, 0, 0]);   // corner, well outside
  });

  it('downscale box-averages an NxN block into one pixel', () => {
    const buf = createBuffer(4, 2, [0, 0, 0]);
    // Left half black (already), right half white.
    for (let y = 0; y < 2; y++) for (let x = 2; x < 4; x++) setPixel(buf, x, y, [255, 255, 255]);

    const out = downscale(buf, 2);
    expect(out.width).toBe(2);
    expect(out.height).toBe(1);
    expect(px(out, 0, 0)).toEqual([0, 0, 0]);
    expect(px(out, 1, 0)).toEqual([255, 255, 255]);
  });

  it('downscale averages a mixed block to the mean, not nearest-neighbor', () => {
    const buf = createBuffer(2, 2, [0, 0, 0]);
    setPixel(buf, 1, 0, [255, 255, 255]);
    setPixel(buf, 0, 1, [255, 255, 255]);
    // (0,0)=black, (1,0)=white, (0,1)=white, (1,1)=black -> mean 127.5 -> rounds to 128 (or 127)
    const out = downscale(buf, 2);
    const [r] = px(out, 0, 0);
    expect(r).toBeGreaterThanOrEqual(127);
    expect(r).toBeLessThanOrEqual(128);
  });
});
