import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Emitter } from '../../../src/core/emitter.js';
import { createBanner, bindReconnector } from '../../../src/gui/hud/banner.js';
import { createFps, UPDATE_MS } from '../../../src/gui/hud/fps.js';
import { createBinds } from '../../../src/gui/hud/binds.js';
import { formatCounter } from '../../../src/perf/fpsCounter.js';
import { makeHudEnv } from './hudEnv.js';

const ON = { counter: '1' };
let env;
beforeEach(() => { env = makeHudEnv({ tgSafe: { left: 0, top: 40, right: 0, bottom: 0 } }); });
afterEach(() => env.dispose());

describe('connection banner', () => {
    it('is hidden, shows the default or a given text, hides again', () => {
        const b = createBanner({ layer: env.gui.layers.overlay });
        expect(b.isShown()).toBe(false);
        b.show();
        expect(b.isShown()).toBe(true);
        expect(b.widget.label.text).toBe('Connection lost. Reconnecting...');
        b.show('Offline');
        expect(b.widget.label.text).toBe('Offline');
        b.hide();
        expect(b.isShown()).toBe(false);
    });

    it('spans the top of the screen and puts its text below the safe-area inset', () => {
        const b = createBanner({ layer: env.gui.layers.overlay });
        b.show();
        env.frame();
        const w = b.widget;
        expect(w.y).toBe(0);
        expect(w.w).toBe(800);
        expect(w.label.y).toBeGreaterThanOrEqual(40 + 6);
        expect(w.h).toBeGreaterThanOrEqual(w.label.y + w.label.h);
        expect(env.gui.root.pick(10, 10)).toBe(null); // it never takes a pointer
    });

    it('follows the Reconnector and the session events like the DOM banner in app.js', () => {
        const b = createBanner({ layer: env.gui.layers.overlay });
        const session = new Emitter();
        session.reconnector = new Emitter();
        const binds = createBinds();
        bindReconnector(b, session, binds);
        session.reconnector.emit('start');
        expect(b.isShown()).toBe(true);
        session.reconnector.emit('recovered', { reentered: true });
        expect(b.isShown()).toBe(false);
        for (const ev of ['cancelled', 'gaveUp']) {
            session.reconnector.emit('start');
            session.reconnector.emit(ev);
            expect(b.isShown()).toBe(false);
        }
        for (const ev of ['characterSelected', 'sessionRejected', 'sessionReplaced']) {
            session.reconnector.emit('start');
            session.emit(ev, {});
            expect(b.isShown()).toBe(false);
        }
        binds.dispose();
        session.reconnector.emit('start');
        expect(b.isShown()).toBe(false);
    });

    it('works without a reconnector (a session with reconnect: false)', () => {
        const b = createBanner({ layer: env.gui.layers.overlay });
        expect(() => bindReconnector(b, new Emitter(), createBinds())).not.toThrow();
        expect(() => bindReconnector(b, null, createBinds())).not.toThrow();
    });
});

describe('fps counter in the gui', () => {
    it('uses the text format of the DOM counter, updated twice a second', () => {
        const fps = createFps({ layer: env.gui.layers.overlay, renderer: env.renderer, extras: () => ({ entDrawn: 37, entTotal: 52 }), query: ON });
        fps.setVisible(true);
        const expected = formatCounter({ fps: 60, frameMs: 16.7, scale: 2, tiles: 12, entDrawn: 37, entTotal: 52, failed: 0 });
        expect(fps.label.text).toBe(expected);
        expect(expected).toBe('60 fps 16.7ms | x2 | tiles 12 | ent 37/52');
        env.renderer.statsData.fps = 30;
        env.frame(UPDATE_MS - 100);
        expect(fps.label.text).toBe(expected); // not yet
        env.frame(150);
        expect(fps.label.text).toContain('30 fps');
    });

    it('makes one text per update, not per frame', () => {
        const fps = createFps({ layer: env.gui.layers.overlay, renderer: env.renderer, query: ON });
        fps.setVisible(true);
        env.frame(10);
        const before = env.renderer.acquires;
        for (let i = 0; i < 20; i++) env.frame(16);
        expect(env.renderer.acquires).toBe(before); // 320 ms: nothing changed, nothing raster
    });

    it('shows failed render passes and turns the text orange', () => {
        const fps = createFps({ layer: env.gui.layers.overlay, renderer: env.renderer, query: ON });
        fps.setVisible(true);
        const normal = fps.label.style.color;
        env.renderer.framesFailed = 2;
        fps.update();
        expect(fps.label.text).toMatch(/\| F2$/);
        expect(fps.label.style.color).not.toBe(normal);
        env.renderer.framesFailed = 0;
        fps.update();
        expect(fps.label.style.color).toBe(normal);
    });

    it('stays hidden without ?counter=1 whatever the HUD says, and hiding stops its updates', () => {
        const off = createFps({ layer: env.gui.layers.overlay, renderer: env.renderer });
        off.setVisible(true);
        expect(off.isVisible()).toBe(false);
        const on = createFps({ layer: env.gui.layers.overlay, renderer: env.renderer, query: ON });
        on.setVisible(true);
        expect(on.isVisible()).toBe(true);
        on.setVisible(false);
        expect(on.isVisible()).toBe(false);
        env.frame(UPDATE_MS * 2);
        expect(on.widget._updating).toBe(false);
    });

    it('sits at the top centre inside the safe area and takes no pointer', () => {
        const fps = createFps({ layer: env.gui.layers.overlay, renderer: env.renderer, query: ON });
        fps.setVisible(true);
        env.frame();
        const w = fps.widget;
        expect(w.y).toBeCloseTo(40 + 2, 0);
        expect(w.x + w.w / 2).toBeCloseTo(400, 0);
        expect(env.gui.root.pick(w.x + 3, w.y + 3)).toBe(null);
    });
});
