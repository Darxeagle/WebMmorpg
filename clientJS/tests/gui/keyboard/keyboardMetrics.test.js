import { describe, it, expect } from 'vitest';
import { keyboardMetrics, MAX_WIDTH, KEY_H, KEY_FLOOR, MAX_HEIGHT_SHARE } from '../../../src/gui/keyboard/keyboardMetrics.js';

describe('keyboardMetrics', () => {
    it('has no echo row when the field shows its own text (preview: false)', () => {
        const a = keyboardMetrics({ safeW: 360, safeH: 779 });
        const b = keyboardMetrics({ safeW: 360, safeH: 779, preview: false });
        expect(a.headerH).toBeGreaterThan(0);
        expect(b.headerH).toBe(0);
        expect(b.height).toBe(b.keysH);
    });

    it('a portrait phone: the keys are the full touch target and the keyboard fits', () => {
        const m = keyboardMetrics({ safeW: 360, safeH: 779 });
        expect(m.keyH).toBeGreaterThanOrEqual(KEY_H - 0.5);
        expect(m.shrunk).toBe(false);
        expect(m.height).toBeLessThan(779 * MAX_HEIGHT_SHARE);
        expect(m.width).toBe(360);
    });

    it('a wide window: the keyboard is not stretched across the whole screen', () => {
        const m = keyboardMetrics({ safeW: 1280, safeH: 720 });
        expect(m.width).toBe(MAX_WIDTH);
        expect(m.keyH).toBeGreaterThanOrEqual(KEY_H - 0.5);
    });

    it('a short landscape window: the keys shrink so the game stays visible, but never below the floor', () => {
        const m = keyboardMetrics({ safeW: 779, safeH: 360 });
        expect(m.shrunk).toBe(true);
        expect(m.keyH).toBeGreaterThanOrEqual(KEY_FLOOR - 0.5);
        expect(m.keyH).toBeLessThan(KEY_H);
        expect(m.height).toBeLessThan(360 * 0.75);
    });

    it('a tiny window still gets the floor key height (the keyboard may then cover more)', () => {
        const m = keyboardMetrics({ safeW: 500, safeH: 200 });
        expect(m.keyH).toBeGreaterThanOrEqual(KEY_FLOOR - 0.5);
    });

    it('is bounded by the safe width', () => {
        const m = keyboardMetrics({ safeW: 200, safeH: 800 });
        expect(m.width).toBe(200);
    });

    it('height = header + key area', () => {
        const m = keyboardMetrics({ safeW: 500, safeH: 600 });
        expect(m.height).toBe(m.headerH + m.keysH);
    });
});
