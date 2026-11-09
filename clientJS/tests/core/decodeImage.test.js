import { describe, it, expect, beforeEach } from 'vitest';
import { decodeBlob, decodeViaImage, decodeStats } from '../../src/core/decodeImage.js';

/** A fake environment: images "decode" when the blob says so, canvases remember their drawn image. */
function makeEnv({ bitmap, imageOk = true, size = [512, 512], ctx = true } = {}) {
    const revoked = [];
    const env = {
        revoked,
        createImageBitmap: bitmap,
        createObjectURL: () => 'blob:fake',
        revokeObjectURL: (u) => revoked.push(u),
        newImage: () => {
            const img = { naturalWidth: size[0], naturalHeight: size[1] };
            Object.defineProperty(img, 'src', {
                set() { setTimeout(() => (imageOk ? img.onload() : img.onerror()), 0); },
            });
            return img;
        },
        newCanvas: (w, h) => ({ width: w, height: h, drawn: null, getContext: () => (ctx ? { drawImage(i) { this.drawn = i; } } : null) }),
    };
    return env;
}

beforeEach(() => {
    Object.assign(decodeStats, { bitmap: 0, fallback: 0, failed: 0, lastError: '' });
});

describe('decodeBlob', () => {
    it('uses createImageBitmap when it works', async () => {
        const bmp = { close() {} };
        const out = await decodeBlob({}, makeEnv({ bitmap: async () => bmp }));
        expect(out).toBe(bmp);
        expect(decodeStats.bitmap).toBe(1);
        expect(decodeStats.fallback).toBe(0);
    });

    it('falls back to <img> + canvas when createImageBitmap throws', async () => {
        const env = makeEnv({ bitmap: () => Promise.reject(new Error('WebP not supported')) });
        const out = await decodeBlob({}, env);
        expect(out.width).toBe(512);
        expect(out.height).toBe(512);
        expect(out.getContext('2d')).toBeTruthy();
        expect(decodeStats.fallback).toBe(1);
        expect(decodeStats.lastError).toMatch(/WebP not supported/);
        expect(env.revoked).toEqual(['blob:fake']);
    });

    it('falls back when createImageBitmap does not exist at all', async () => {
        const out = await decodeBlob({}, makeEnv({ bitmap: null, size: [64, 32] }));
        expect([out.width, out.height]).toEqual([64, 32]);
        expect(decodeStats.fallback).toBe(1);
    });

    it('rejects with both reasons when the <img> path fails too', async () => {
        const env = makeEnv({ bitmap: () => Promise.reject(new Error('no bitmap')), imageOk: false });
        await expect(decodeBlob({}, env)).rejects.toThrow(/createImageBitmap: Error: no bitmap; <img>: Error: <img> could not decode/);
        expect(decodeStats.failed).toBe(1);
        expect(env.revoked).toEqual(['blob:fake']);
    });

    it('rejects when the canvas has no 2d context or the image has no size', async () => {
        await expect(decodeViaImage({}, makeEnv({ ctx: false }))).rejects.toThrow(/no 2d context/);
        await expect(decodeViaImage({}, makeEnv({ size: [0, 0] }))).rejects.toThrow(/no size/);
    });

    it('rejects (never hangs) when creating the object URL throws', async () => {
        const env = makeEnv({ bitmap: null });
        env.createObjectURL = () => { throw new Error('URL blocked'); };
        await expect(decodeBlob({}, env)).rejects.toThrow(/URL blocked/);
    });
});
