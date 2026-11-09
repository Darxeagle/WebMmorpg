import { describe, it, expect } from 'vitest';
import { WorldView, uiScaleFor, zoomAfterSteps, smoothZoom, clampZoom, ZOOM_MIN, ZOOM_MAX, ZOOM_MAX_PHONE, ZOOM_STEP } from '../../src/world/worldSpace.js';
import { Camera } from '../../src/world/camera.js';

describe('uiScaleFor', () => {
    it('is min(W/560, H/420) clamped to 0.4..1.3', () => {
        expect(uiScaleFor(560, 420)).toBe(1);
        expect(uiScaleFor(844, 390)).toBeCloseTo(390 / 420, 6);
        expect(uiScaleFor(100, 100)).toBe(0.4);
        expect(uiScaleFor(1600, 900)).toBe(1.3);
        expect(uiScaleFor(390, 844)).toBeCloseTo(390 / 560, 6);
    });
});

describe('zoom', () => {
    it('clamps to 0.18..2.0 and 3.0 on a phone', () => {
        expect(clampZoom(0.01, false)).toBe(ZOOM_MIN);
        expect(clampZoom(9, false)).toBe(ZOOM_MAX);
        expect(clampZoom(9, true)).toBe(ZOOM_MAX_PHONE);
    });
    it('steps by 1.12 per notch', () => {
        expect(zoomAfterSteps(1, 1, false)).toBeCloseTo(ZOOM_STEP, 9);
        expect(zoomAfterSteps(1, -2, false)).toBeCloseTo(1 / ZOOM_STEP ** 2, 9);
        expect(zoomAfterSteps(1.9, 3, false)).toBe(ZOOM_MAX);
    });
    it('smooths in log space, frame-rate independent, and snaps', () => {
        let z = 1;
        for (let i = 0; i < 12; i++) z = smoothZoom(z, 2, 1 / 60);
        let y = 1;
        for (let i = 0; i < 6; i++) y = smoothZoom(y, 2, 1 / 30);
        expect(z).toBeCloseTo(y, 9);
        expect(z).toBeGreaterThan(1.5);
        expect(smoothZoom(1.9995, 2, 0.01)).toBe(2);
        // symmetric in and out
        const a = smoothZoom(1, 2, 0.05);
        const b = smoothZoom(2, 1, 0.05);
        expect(a * b).toBeCloseTo(2, 9);
    });
});

describe('WorldView', () => {
    it('maps world to screen with the focus at the centre and round-trips', () => {
        const v = new WorldView();
        v.resize(800, 600);
        v.set(100, 200, 2);
        const s = v.uiScale * 2;
        const o = { x: 0, y: 0 };
        v.toScreen(100, 200, o);
        expect(o).toEqual({ x: 400, y: 300 });
        v.toScreen(110, 190, o);
        expect(o.x).toBeCloseTo(400 + 10 * s, 9);
        expect(o.y).toBeCloseTo(300 - 10 * s, 9);
        const w = { x: 0, y: 0 };
        v.toWorld(o.x, o.y, w);
        expect(w.x).toBeCloseTo(110, 9);
        expect(w.y).toBeCloseTo(190, 9);
    });
    it('reports the visible world rect', () => {
        const v = new WorldView();
        v.resize(560, 420);
        v.set(0, 0, 0.5);
        const r = v.visibleRect({});
        expect(r).toEqual({ x: -560, y: -420, w: 1120, h: 840 });
        expect(v.needFor(2)).toBeCloseTo(1, 9);
    });
});

describe('Camera', () => {
    it('follows without smoothing and glides the zoom', () => {
        const c = new Camera({ phone: true, width: 844, height: 390 });
        expect(c.zoom).toBe(0.7);
        c.follow(5, 6);
        expect(c.x).toBe(5);
        c.zoomBySteps(3);
        expect(c.zoom).toBe(0.7);
        c.update(1 / 60);
        expect(c.zoom).toBeGreaterThan(0.7);
        for (let i = 0; i < 120; i++) c.update(1 / 60);
        expect(c.zoom).toBeCloseTo(0.7 * ZOOM_STEP ** 3, 6);
    });
    it('pinch sets the zoom instantly and respects the phone limit', () => {
        const c = new Camera({ phone: true, width: 800, height: 600 });
        c.setUserZoom(10);
        expect(c.zoom).toBe(3);
        expect(c.targetZoom).toBe(3);
        const d = new Camera({ phone: false, width: 800, height: 600 });
        d.setUserZoom(10);
        expect(d.zoom).toBe(2);
    });
    it('fills a draw-list camera', () => {
        const c = new Camera({ width: 560, height: 420 });
        c.follow(1, 2);
        expect(c.writeTo({})).toEqual({ x: 1, y: 2, zoom: 1, uiScale: 1 });
    });
});
