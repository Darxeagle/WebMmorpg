import { describe, it, expect } from 'vitest';
import { computeUiScale, computeViewport, createViewport } from '../../src/ui/viewport.js';
import { FakeNode, makeFakeDocument } from './fakeDom.js';

describe('computeUiScale (D12: clamp(min(W/560, H/420), 0.4, 1.3))', () => {
    it('is the smaller ratio, clamped', () => {
        expect(computeUiScale(560, 420)).toBe(1);
        expect(computeUiScale(1600, 900)).toBe(1.3);
        expect(computeUiScale(100, 100)).toBe(0.4);
        expect(computeUiScale(375, 812)).toBeCloseTo(375 / 560, 5);
        expect(computeUiScale(812, 375)).toBeCloseTo(375 / 420, 5);
    });

    it('falls back to 1 for an unusable size', () => {
        expect(computeUiScale(0, 100)).toBe(1);
        expect(computeUiScale(NaN, 100)).toBe(1);
    });
});

describe('computeViewport', () => {
    it('derives the virtual UI size and the short / tight flags', () => {
        const vp = computeViewport(812, 375);
        expect(vp.uiH).toBeCloseTo(420, 0);
        expect(vp.short).toBe(true);
        expect(vp.tight).toBe(true);
        const big = computeViewport(1600, 900);
        expect(big.short).toBe(false);
        expect(big.uiW).toBeCloseTo(1600 / 1.3, 1);
    });
});

function fakeWin(w, h) {
    const win = new FakeNode('window');
    win.innerWidth = w;
    win.innerHeight = h;
    win.__tgSafeArea = { top: 10, right: 0, bottom: 20, left: 0 };
    return win;
}

describe('createViewport', () => {
    it('writes the CSS variables and the Telegram safe area, and reports changes only', () => {
        const doc = makeFakeDocument();
        const win = fakeWin(560, 420);
        const seen = [];
        const vp = createViewport({ win, doc, root: doc.documentElement, onChange: (v) => seen.push(v.scale) });
        expect(doc.documentElement.style['--ui-scale']).toBe('1');
        expect(doc.documentElement.style['--tg-safe-top']).toBe('10px');
        expect(doc.documentElement.style['--tg-safe-bottom']).toBe('20px');
        expect(vp.update()).toBe(false);
        win.innerWidth = 1120;
        win.innerHeight = 840;
        win.dispatch('resize');
        expect(seen).toEqual([1, 1.3]);
    });

    it('freezes the height while a text field has the focus (soft keyboard)', () => {
        const doc = makeFakeDocument();
        const win = fakeWin(375, 800);
        const vp = createViewport({ win, doc, root: doc.documentElement });
        const before = vp.current().uiH;
        doc.activeElement = new FakeNode('input');
        win.innerHeight = 400; // the keyboard shrinks the viewport
        vp.update();
        expect(vp.current().uiH).toBe(before);
        doc.activeElement = doc.body;
        vp.update();
        expect(vp.current().uiH).toBeLessThan(before);
    });
});

describe('one uiScale for the HUD and the world', () => {
    it('computeUiScale is the world rule (core/uiScale.js), not a second copy', async () => {
        const { uiScaleFor } = await import('../../src/core/uiScale.js');
        const world = await import('../../src/world/worldSpace.js');
        expect(computeUiScale).toBe(uiScaleFor);
        expect(world.uiScaleFor).toBe(uiScaleFor);
    });

    it('subscribers get the frozen-height scale, and a WorldView pinned to it ignores the shrunken canvas height', async () => {
        const { WorldView } = await import('../../src/world/worldSpace.js');
        const doc = makeFakeDocument();
        const win = fakeWin(375, 800);
        const vp = createViewport({ win, doc, root: doc.documentElement });
        const view = new WorldView();
        view.resize(375, 800);
        const off = vp.subscribe((v) => view.setUiScale(v.scale));
        view.setUiScale(vp.current().scale);
        const before = view.uiScale;
        expect(before).toBeCloseTo(375 / 560, 3);
        doc.activeElement = new FakeNode('input');
        win.innerHeight = 200; // the keyboard shrinks the viewport ...
        vp.update();
        view.resize(375, 200); // ... and with it the canvas
        expect(view.uiScale).toBe(before);
        doc.activeElement = doc.body;
        vp.update(); // keyboard gone: HUD and world move together
        expect(view.uiScale).toBe(vp.current().scale);
        expect(view.uiScale).toBeLessThan(before);
        off();
        win.innerHeight = 800;
        vp.update();
        expect(view.uiScale).toBeLessThan(before); // unsubscribed: no longer follows
    });
});
