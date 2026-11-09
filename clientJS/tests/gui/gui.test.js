import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Container, Texture } from '../../src/render/pixiDeps.js';
import { createGui } from '../../src/gui/core/gui.js';
import { ctx } from '../../src/gui/core/context.js';
import { Widget } from '../../src/gui/core/widget.js';
import { Panel } from '../../src/gui/render/panel.js';
import { Label } from '../../src/gui/render/label.js';
import { panelGeometry, PanelTextures } from '../../src/gui/render/panelTextures.js';
import { panelStyles, tapSize, slotSize, textStyle } from '../../src/gui/core/theme.js';
import { makeHost } from './helpers.js';

function fakeRenderer(host, { w = 800, h = 600 } = {}) {
    const listeners = { resize: [], predraw: [] };
    const size = { uiW: w, uiH: h, scale: 1, safe: { l: 0, t: 0, r: 0, b: 0 } };
    const cache = new Map();
    const r = {
        parent: host,
        gui: new Container(),
        resolution: 1,
        dirty: 0,
        metrics: [],
        registry: {
            textEpoch: 0,
            frame: () => ({ texture: Texture.EMPTY, w: 4, h: 4 }),
            acquireText(text) {
                if (!cache.has(text)) cache.set(text, { text, texture: Texture.EMPTY, tw: text.length * 6, th: 14, padX: 1, padY: 1, refs: 0 });
                const rec = cache.get(text);
                rec.refs++;
                return rec;
            },
            releaseText() {},
        },
        guiSize: () => size,
        setGuiMetrics(scale, safe) {
            r.metrics.push([scale, safe]);
            const s = scale > 0 ? scale : 1;
            size.scale = s;
            size.uiW = w / s;
            size.uiH = h / s;
            size.safe.l = safe.l / s; size.safe.t = safe.t / s; size.safe.r = safe.r / s; size.safe.b = safe.b / s;
        },
        markGuiDirty() { r.dirty++; },
        on(ev, fn) { listeners[ev].push(fn); return () => { listeners[ev].splice(listeners[ev].indexOf(fn), 1); }; },
        emit(ev) { for (const fn of [...listeners[ev]]) fn(); },
        listeners,
    };
    return r;
}

const fakePanels = () => ({ get: () => ({ texture: Texture.EMPTY, cap: 6, pad: 0 }), setScale: () => false, destroy() {} });

let host;
let renderer;
let gui;
let viewport;
let vpScale;
const vpSubs = [];
beforeEach(() => {
    host = makeHost();
    renderer = fakeRenderer(host);
    vpScale = 1;
    vpSubs.length = 0;
    viewport = { current: () => ({ scale: vpScale }), subscribe: (fn) => { vpSubs.push(fn); return () => {}; } };
    gui = createGui({ renderer, viewport, panels: fakePanels(), win: { __tgSafeArea: { left: 0, top: 24, right: 0, bottom: 10 } }, doc: null });
});
afterEach(() => gui.dispose());

describe('createGui', () => {
    it('mounts the root on renderer.gui with four full-size layers in draw order', () => {
        expect(renderer.gui.children).toHaveLength(1);
        const names = gui.root.children.map((c) => c.name);
        expect(names).toEqual(['hud', 'windows', 'modal', 'overlay']);
        expect(gui.root).toMatchObject({ w: 800, h: 600 });
        for (const l of Object.values(gui.layers)) expect(l).toMatchObject({ x: 0, y: 0, w: 800, h: 600 });
    });

    it('reads the Telegram safe area into the safe rect (UI px) and tells the renderer', () => {
        expect(gui.safeRect).toMatchObject({ x: 0, y: 24, w: 800, h: 566 });
        vpScale = 2;
        vpSubs[0]();
        expect(gui.uiScale).toBe(2);
        expect(gui.safeRect).toMatchObject({ y: 12, h: 283 });
        expect(gui.root.w).toBe(400);
        gui.flush();
        expect(gui.layers.hud.w).toBe(400);
    });

    it('renderer resize and predraw events drive resize and layout', () => {
        const n = renderer.metrics.length;
        renderer.emit('resize');
        expect(renderer.metrics.length).toBe(n + 1);
        const w = new Widget({ w: 10, h: 10, anchor: 'bottom-right', to: 'safe', dx: 5, dy: 5 });
        gui.layers.hud.add(w);
        renderer.emit('predraw');
        expect(w).toMatchObject({ x: 785, y: 575 });
    });

    it('update runs the active widgets and drops the ones that are done', () => {
        let n = 0;
        class T extends Widget { onUpdate() { return ++n < 2; } }
        const t = new T();
        gui.layers.hud.add(t);
        t.requestUpdate();
        gui.update(16);
        gui.update(16);
        gui.update(16);
        expect(n).toBe(2);
    });

    it('rescales textures only when the scale, resolution or text epoch changed', () => {
        const l = new Label({ text: 'abc' });
        gui.layers.hud.add(l);
        const calls = [];
        const orig = l.onRescale.bind(l);
        l.onRescale = () => { calls.push(1); orig(); };
        gui.resize();
        expect(calls).toHaveLength(0);
        renderer.registry.textEpoch++;
        gui.resize();
        expect(calls).toHaveLength(1);
        vpScale = 1.5;
        gui.resize();
        expect(calls).toHaveLength(2);
    });

    it('a panel parked out of the tree comes back with textures made for the new scale (not destroyed ones)', () => {
        // The default fake panel cache never destroys anything: use a real cache whose textures are real (empty) Pixi textures.
        gui.dispose();
        const panels = new PanelTextures({
            makeCanvas: (w, h) => ({ width: w, height: h, getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }) }),
            makeTexture: () => new Texture(),
        });
        renderer = fakeRenderer(host);
        gui = createGui({ renderer, viewport, panels, win: {}, doc: null });
        const p = new Panel({ style: 'hud', w: 40, h: 20 });
        gui.layers.hud.add(p);
        gui.layers.hud.remove(p); // the HUD parks the other orientation's pieces like this
        const old = p.slice.texture;
        vpScale = 1.75;
        gui.resize(); // the panel texture cache drops (and destroys) every texture made for the old scale
        expect(old.destroyed).toBe(true);
        gui.layers.hud.add(p);
        expect(p.slice.texture).not.toBe(old);
        expect(p.slice.texture.destroyed).toBe(false);
        // a widget that is up to date is not rescaled again when it is moved around
        const calls = [];
        const q = new Label({ text: 'abc' });
        gui.layers.hud.add(q);
        const orig = q.onRescale.bind(q);
        q.onRescale = () => { calls.push(1); orig(); };
        gui.layers.hud.remove(q);
        gui.layers.hud.add(q);
        expect(calls).toHaveLength(0);
    });

    it('refreshTextures (the renderer calls it before it shows a gui that failed to draw again) replaces destroyed panel textures', () => {
        gui.dispose();
        const panels = new PanelTextures({
            makeCanvas: (w, h) => ({ width: w, height: h, getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }) }),
            makeTexture: () => new Texture(),
        });
        renderer = fakeRenderer(host);
        gui = createGui({ renderer, viewport, panels, win: {}, doc: null });
        expect(typeof renderer.onGuiRetry).toBe('function');
        const p = new Panel({ style: 'hud', w: 40, h: 20 });
        gui.layers.hud.add(p);
        const broken = p.slice.texture;
        broken.destroy(true); // what a failed frame leaves behind
        renderer.onGuiRetry();
        expect(p.slice.texture).not.toBe(broken);
        expect(p.slice.texture.destroyed).toBe(false);
        gui.dispose();
        expect(renderer.onGuiRetry).toBeNull();
    });

    it('requestLayout / markDirty reach the renderer', () => {
        const n = renderer.dirty;
        gui.requestLayout();
        gui.markDirty();
        expect(renderer.dirty).toBe(n + 2);
    });
});

describe('modal stack', () => {
    it('opens a dialog over a scrim that swallows pointers, tap on the scrim dismisses', () => {
        const hud = new Widget({ w: 50, h: 50, interactive: true });
        gui.layers.hud.add(hud);
        const dlg = new Panel({ style: 'window', w: 200, h: 100, blocks: true });
        const closed = [];
        gui.modal.open(dlg, { onClose: (w) => closed.push(w) });
        gui.flush();
        expect(gui.modal.isOpen).toBe(true);
        expect(dlg).toMatchObject({ x: 300, y: 250 });
        // A press over the HUD button now lands on the scrim, a press on the dialog on the dialog.
        expect(gui.root.pick(10, 10)).not.toBe(hud);
        expect(gui.root.pick(10, 10).name).toBe('Scrim');
        expect(gui.root.pick(400, 300)).toBe(dlg);
        const tapEv = (x, y) => {
            host.fire('pointerdown', { pointerId: 1, clientX: x, clientY: y });
            host.fire('pointerup', { pointerId: 1, clientX: x, clientY: y, buttons: 0 });
        };
        tapEv(400, 300);
        expect(gui.modal.isOpen).toBe(true);
        tapEv(10, 10);
        expect(gui.modal.isOpen).toBe(false);
        expect(closed).toEqual([dlg]);
        expect(gui.root.pick(10, 10)).toBe(hud);
    });

    it('stacks dialogs: the top is closed first, closeAll empties', () => {
        const a = new Panel({ style: 'window', w: 10, h: 10 });
        const b = new Panel({ style: 'window', w: 10, h: 10 });
        const events = [];
        gui.events.on('modal', (open, count) => events.push([open, count]));
        gui.modal.open(a, { dismissOnScrim: false });
        gui.modal.open(b);
        expect(gui.modal.top).toBe(b);
        gui.modal.closeTop();
        expect(gui.modal.top).toBe(a);
        gui.modal.closeAll();
        expect(gui.modal.count).toBe(0);
        expect(events.at(-1)).toEqual([false, 0]);
        expect(a.parent).toBe(null);
    });

    it('opening a modal cancels the pointers held at that moment', () => {
        const log = [];
        class Hold extends Widget { onPointerCancel() { log.push('cancel'); } }
        const h = new Hold({ w: 100, h: 100, interactive: true });
        gui.layers.hud.add(h);
        host.fire('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
        gui.modal.open(new Panel({ style: 'window', w: 10, h: 10 }));
        expect(log).toEqual(['cancel']);
    });

    it('destroyOnClose destroys the dialog', () => {
        const a = new Panel({ style: 'window', w: 10, h: 10 });
        gui.modal.open(a, { destroyOnClose: true });
        gui.modal.close(a);
        expect(a.destroyed).toBe(true);
    });
});

describe('toast / notice / active', () => {
    it('toast shows through the overlay layer and emits an event', () => {
        const seen = [];
        gui.events.on('toast', (t) => seen.push(t));
        gui.toast('No target', { ms: 100 });
        gui.flush();
        expect(seen).toEqual(['No target']);
        expect(gui.toasts.toasts.some((t) => t.visible && t.text === 'No target')).toBe(true);
        gui.update(150);
        expect(gui.toasts.toasts.some((t) => t.visible)).toBe(false);
    });

    it('setActive(false) hides the gui and stops taking pointers', () => {
        const hud = new Widget({ w: 100, h: 100, interactive: true });
        gui.layers.hud.add(hud);
        gui.setActive(false);
        const e = host.fire('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
        expect(e.stopped).toBe(false);
        gui.setActive(true);
        expect(host.fire('pointerdown', { pointerId: 2, clientX: 10, clientY: 10 }).stopped).toBe(true);
    });

    it('dispose removes the listeners and the root', () => {
        const count = Object.values(host.listeners).reduce((n, l) => n + l.length, 0);
        expect(count).toBeGreaterThan(0);
        gui.dispose();
        expect(Object.values(host.listeners).reduce((n, l) => n + l.length, 0)).toBe(0);
        expect(renderer.gui.children).toHaveLength(0);
        expect(renderer.listeners.resize).toHaveLength(0);
        gui = createGui({ renderer, viewport, panels: fakePanels(), doc: null }); // so afterEach can dispose
    });
});

describe('theme and panel textures', () => {
    it('the touch target and the hotbar slot are fixed UI px: the gui is only ever scaled as a whole', () => {
        expect(tapSize()).toBe(40);
        expect(slotSize()).toBe(48);
        ctx.portrait = true;
        expect(tapSize()).toBe(40);
        expect(slotSize()).toBe(48);
        ctx.portrait = false;
    });

    it('interns text styles', () => {
        expect(textStyle({ size: 13, color: 1 })).toBe(textStyle({ color: 1, size: 13 }));
        expect(textStyle({ size: 13, color: 1 })).not.toBe(textStyle({ size: 13, color: 2 }));
        expect(Object.isFrozen(textStyle({ size: 9 }))).toBe(true);
    });

    it('panel geometry leaves room for the shadow and the corners', () => {
        const win = panelGeometry(panelStyles.window);
        expect(win.pad).toBe(24); // blur 18 + dy 6
        expect(win.cap).toBeGreaterThan(win.pad + panelStyles.window.radius);
        expect(panelGeometry(panelStyles.hud).pad).toBe(0);
    });

    it('PanelTextures caches per style and rebuilds only when the scale changes', () => {
        const made = [];
        const pt = new PanelTextures({
            makeCanvas: (w, h) => ({ width: w, height: h, getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }) }),
            makeTexture: (canvas, res) => { const t = { canvas, res, destroy() { this.dead = true; } }; made.push(t); return t; },
        });
        pt.setScale(1, 1);
        const a = pt.get(panelStyles.window);
        expect(pt.get(panelStyles.window)).toBe(a);
        expect(made).toHaveLength(1);
        expect(pt.setScale(1.01, 1)).toBe(false); // same 0.05 step
        expect(pt.setScale(1.5, 2)).toBe(true);
        expect(made[0].dead).toBe(true);
        const b = pt.get(panelStyles.window);
        expect(b).not.toBe(a);
        expect(made[1].res).toBe(3);
        const px = Math.round(panelGeometry(panelStyles.window).size * 3);
        expect(made[1].canvas.width).toBe(px);
    });
});
