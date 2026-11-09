import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { minZoomFor, clampZoom, SERVER_VIEW_RADIUS, VIEW_MARGIN, ZOOM_MIN } from '../../src/world/worldSpace.js';
import { Camera } from '../../src/world/camera.js';

const cfg = JSON.parse(readFileSync(new URL('../../../server/src/appsettings.json', import.meta.url), 'utf8')).SpatialGrid;

describe('server view radius', () => {
    it('matches the server grid: CellSize x ViewRadiusCells', () => {
        expect(SERVER_VIEW_RADIUS).toBe(cfg.CellSize * cfg.ViewRadiusCells);
    });
});

/** The longest world distance from the focus to a screen edge, per axis. */
function halfExtent(view) {
    return Math.max(view.width, view.height) / 2 / view.s;
}

describe('min zoom from the server view radius', () => {
    const sizes = [[1920, 1080], [2560, 1440], [3440, 1440], [1366, 768], [844, 390], [390, 844], [1024, 1366], [7680, 4320], [300, 200]];
    for (const [w, h] of sizes) {
        it(`${w}x${h}: the screen never shows beyond the spawn radius, at the farthest-out zoom`, () => {
            const cam = new Camera({ width: w, height: h });
            cam.setUserZoom(0.0001);
            expect(halfExtent(cam.view)).toBeLessThanOrEqual(SERVER_VIEW_RADIUS - VIEW_MARGIN + 1e-6);
        });
        it(`${w}x${h}: wheel zoom-out stops at the same limit`, () => {
            const cam = new Camera({ width: w, height: h });
            cam.zoomBySteps(-200);
            for (let i = 0; i < 200; i++) cam.update(0.1);
            expect(halfExtent(cam.view)).toBeLessThanOrEqual(SERVER_VIEW_RADIUS - VIEW_MARGIN + 1e-6);
        });
    }
    it('a wider screen has a higher minimum than a narrower one', () => {
        expect(minZoomFor(2560, 1440, 1.3)).toBeGreaterThan(minZoomFor(1280, 720, 1));
    });
    it('never goes below the general minimum', () => {
        expect(minZoomFor(100, 100, 1.3)).toBe(ZOOM_MIN);
    });
    it('growing the window pulls an already zoomed-out camera back in', () => {
        const cam = new Camera({ width: 800, height: 600 });
        cam.setUserZoom(0.0001);
        const small = cam.zoom;
        cam.resize(2560, 1440);
        expect(cam.zoom).toBeGreaterThan(small);
        expect(halfExtent(cam.view)).toBeLessThanOrEqual(SERVER_VIEW_RADIUS - VIEW_MARGIN + 1e-6);
    });
    it('Home goes back to the home zoom, but never below the limit', () => {
        const cam = new Camera({ width: 2560, height: 1440, phone: true });
        cam.resetZoom();
        expect(cam.targetZoom).toBeGreaterThanOrEqual(cam.view.minZoom());
    });
    it('clampZoom lets the minimum win over the maximum on a huge screen', () => {
        expect(clampZoom(1, false, 5)).toBe(5);
    });
});
