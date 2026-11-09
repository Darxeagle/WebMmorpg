import { describe, it, expect } from 'vitest';
import { UploadPolicy, glErrorName } from '../../src/render/uploadPolicy.js';

describe('UploadPolicy', () => {
    it('verifies the first uploads only, while everything succeeds', () => {
        const p = new UploadPolicy({ checks: 3 });
        const verdicts = [];
        for (let i = 0; i < 5; i++) {
            const check = p.shouldCheck();
            verdicts.push(check);
            if (check) p.result('bitmap', 0);
        }
        expect(verdicts).toEqual([true, true, true, false, false]);
        expect(p.stats.bitmap).toBe(3);
        expect(p.canvasOnly).toBe(false);
    });

    it('a GL error on a bitmap upload asks for a canvas retry and switches to canvases for good', () => {
        const p = new UploadPolicy({ checks: 1 });
        expect(p.wantsCanvas(true)).toBe(false);
        expect(p.result('bitmap', 0x0502)).toBe('retry-canvas');
        expect(p.stats.glErrors).toBe(1);
        expect(p.stats.lastGlError).toBe('INVALID_OPERATION on bitmap upload');
        expect(p.canvasOnly).toBe(true);
        expect(p.wantsCanvas(true)).toBe(true);
        expect(p.wantsCanvas(false)).toBe(false);
        expect(p.shouldCheck()).toBe(true); // keeps verifying once errors were seen
        expect(p.result('canvas', 0)).toBe('ok');
        expect(p.stats.canvas).toBe(1);
        expect(p.stats.retriedViaCanvas).toBe(1);
    });

    it('a GL error on a canvas upload is only recorded (there is nothing left to try)', () => {
        const p = new UploadPolicy();
        expect(p.result('canvas', 0x0505)).toBe('ok');
        expect(p.stats.lastGlError).toBe('OUT_OF_MEMORY on canvas upload');
        expect(p.canvasOnly).toBe(false);
    });

    it('names unknown GL errors by their code', () => {
        expect(glErrorName(0x1234)).toBe('0x1234');
    });
});
