import { describe, it, expect } from 'vitest';
import { LANDSCAPE_ZOOM, guiScaleFor, isPortrait, PORTRAIT_RATIO, GUI_FRAME_W, GUI_FRAME_H } from '../../src/core/uiScale.js';
import { computeViewport } from '../../src/ui/viewport.js';

describe('isPortrait', () => {
    it('is true when the window is held upright (height >= 1.15 x width)', () => {
        expect(isPortrait(390, 844)).toBe(true);
        expect(isPortrait(844, 390)).toBe(false);
        expect(isPortrait(1920, 1080)).toBe(false);
        expect(isPortrait(768, 1024)).toBe(true); // a tablet held upright
        expect(isPortrait(800, 800)).toBe(false); // near-square windows keep the landscape layout
        expect(isPortrait(1000, 1000 * PORTRAIT_RATIO)).toBe(true);
        expect(isPortrait(0, 100)).toBe(false);
        expect(isPortrait(NaN, 100)).toBe(false);
    });
});

describe('guiScaleFor', () => {
    it('upright: fits the native 1080 x 1920 frame (360 x 640 UI px) into the window', () => {
        expect(guiScaleFor(1080, 1920)).toBe(3); // the native size itself: 3 native px per UI px
        expect(guiScaleFor(540, 960)).toBeCloseTo(1.5, 5);
        expect(guiScaleFor(360, 640)).toBe(1);
        // the frame always fits: the window in UI px is at least the frame, in both directions
        for (const [w, h] of [[390, 844], [412, 915], [768, 1024], [1080, 1920]]) {
            const s = guiScaleFor(w, h);
            expect(w / s).toBeGreaterThanOrEqual(GUI_FRAME_W - 1e-9);
            expect(h / s).toBeGreaterThanOrEqual(GUI_FRAME_H - 1e-9);
        }
    });

    it('upright: grows the UI space along the other axis, taller phones get more height, and has no upper clamp', () => {
        expect(guiScaleFor(390, 844)).toBeCloseTo(390 / 360, 5); // 360 x 779 UI px
        expect(844 / guiScaleFor(390, 844)).toBeCloseTo(779, 0);
        expect(guiScaleFor(1000, 2400)).toBeCloseTo(1000 / 360, 5);
    });

    it('landscape: a 1920 x 1080 frame fitted into the window and shown at x1.5', () => {
        expect(guiScaleFor(1920, 1080)).toBe(LANDSCAPE_ZOOM);
        expect(1920 / guiScaleFor(1920, 1080)).toBeCloseTo(1280, 0); // a 1280 x 720 UI space
        expect(guiScaleFor(844, 390)).toBeCloseTo(1.5 * 390 / 1080, 5);
        expect(guiScaleFor(3840, 2160)).toBeCloseTo(3, 5);
        expect(guiScaleFor(900, 900)).toBeCloseTo(1.5 * 900 / 1920, 5); // near-square windows are landscape too
    });

    it('is 1 for a size that is not a positive number', () => {
        expect(guiScaleFor(0, 100)).toBe(1);
        expect(guiScaleFor(NaN, 100)).toBe(1);
    });
});

describe('computeViewport portrait numbers', () => {
    it('keeps the world scale on the landscape rule and adds the gui scale and the flag', () => {
        const vp = computeViewport(390, 844);
        expect(vp.portrait).toBe(true);
        expect(vp.scale).toBeCloseTo(390 / 560, 3); // what the world and the DOM use (the landscape rule, unchanged)
        expect(vp.guiScale).toBeCloseTo(390 / 360, 3);
        const land = computeViewport(844, 390);
        expect(land.portrait).toBe(false);
        expect(land.guiScale).toBeCloseTo(1.5 * 390 / 1080, 3); // 844 x 390: the 1920 x 1080 frame fitted by height, x1.5
    });
});
