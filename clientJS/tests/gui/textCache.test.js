import { describe, it, expect, vi, beforeEach } from 'vitest';

// A canvas that measures 6 px per character and draws nothing: enough to exercise the cache, pinning and layout of acquireText.
vi.mock('../../src/core/canvas.js', () => {
    const ctx = () => new Proxy({ measureText: (s) => ({ width: String(s).length * 6 }), createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }, {
        get: (t, k) => (k in t ? t[k] : () => {}),
        set: (t, k, v) => { t[k] = v; return true; },
    });
    return { makeCanvas: (w, h) => ({ width: w, height: h, getContext: () => ctx() }) };
});

import { TextureRegistry } from '../../src/render/textures.js';
import { textStyle } from '../../src/gui/core/theme.js';

let reg;
const style = textStyle({ size: 13, color: 0xffffff });
beforeEach(() => { reg = new TextureRegistry(); });

describe('TextureRegistry.acquireText', () => {
    it('returns a cached record for the same text / style / scale and counts hits', () => {
        const a = reg.acquireText('Hello', style, 1, 1);
        const misses = reg.stats.textMisses;
        const b = reg.acquireText('Hello', style, 1, 1);
        expect(b).toBe(a);
        expect(reg.stats.textMisses).toBe(misses);
        expect(a.refs).toBe(2);
        expect(reg.acquireText('Hello!', style, 1, 1)).not.toBe(a);
    });

    it('sizes the record in UI px (text box and padding), applying the 11 CSS px floor', () => {
        const r = reg.acquireText('abcd', style, 1, 2);
        expect(r.tw).toBeCloseTo(4 * 6 / 2, 5); // measured at 2x resolution, reported in UI px
        expect(r.w).toBeCloseTo(r.tw + 2 * r.padX, 5);
        expect(r.lines).toBe(1);
        const small = reg.acquireText('x', textStyle({ size: 10, color: 1 }), 0.4, 1);
        expect(small.texture.source.resolution).toBeCloseTo(0.4, 5);
    });

    it('wraps to maxWidth / maxLines and keeps them in the cache key', () => {
        const wide = reg.acquireText('aaaa bbbb cccc', style, 1, 1, 0, 0);
        const wrapped = reg.acquireText('aaaa bbbb cccc', style, 1, 1, 30, 0);
        const capped = reg.acquireText('aaaa bbbb cccc', style, 1, 1, 30, 1);
        expect(wide.lines).toBe(1);
        expect(wrapped.lines).toBeGreaterThan(1);
        expect(capped.lines).toBe(1);
        expect(new Set([wide, wrapped, capped]).size).toBe(3);
    });

    it('pinned records survive trimming; released ones can be evicted', () => {
        reg._text.capacity = 1; // everything is over the cap
        const pinned = reg.acquireText('keep', style, 1, 1);
        const loose = reg.acquireText('drop', style, 1, 1);
        reg.releaseText(loose);
        reg.trimText();
        expect(pinned.dead).toBe(false);
        expect(loose.dead).toBe(true);
        expect(reg.acquireText('keep', style, 1, 1)).toBe(pinned);
        reg.releaseText(pinned);
        reg.releaseText(pinned);
        reg.trimText();
        expect(pinned.dead).toBe(true);
    });

    it('clearText kills every record and bumps the epoch; releasing a dead record is harmless', () => {
        const a = reg.acquireText('a', style, 1, 1);
        const e = reg.textEpoch;
        reg.clearText();
        expect(a.dead).toBe(true);
        expect(reg.textEpoch).toBe(e + 1);
        reg.releaseText(a);
        const b = reg.acquireText('a', style, 1, 1);
        expect(b).not.toBe(a);
        expect(b.dead).toBe(false);
    });

    it('the plate text path still works next to it', () => {
        const p = reg.plateText('Wolf', null, 1, 1);
        expect(p.w).toBeGreaterThan(0);
        reg.trimText();
        expect(reg.stats.textCount).toBeGreaterThan(0);
    });
});
