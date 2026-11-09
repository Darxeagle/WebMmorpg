// Shared setup for the gui window tests: a real Gui over a fake renderer (real layout, real modal stack, real pointer router), a real GameState,
// recorded commands and a fake document. Taps go through the pointer router at the widget's real position, so a test also proves the widget can be
// reached (not covered by a scrim, not clipped away by a ScrollView).
import { Container, Texture } from '../../../src/render/pixiDeps.js';
import { createGui } from '../../../src/gui/core/gui.js';
import { Emitter } from '../../../src/core/emitter.js';
import { GameState } from '../../../src/model/gameState.js';
import { Label } from '../../../src/gui/render/label.js';
import { Button } from '../../../src/gui/render/button.js';
import { mountWindowsGui } from '../../../src/gui/windows/index.js';
import { makeHost } from '../helpers.js';

export { makeHost };

/** Records every call as { name, args }; `commands.of('buyItem')` filters the argument lists. */
export function recordingCommands() {
    const calls = [];
    return new Proxy({}, {
        get(_t, name) {
            if (name === 'calls') return calls;
            if (name === 'of') return (n) => calls.filter((c) => c.name === n).map((c) => c.args);
            return (...args) => { calls.push({ name: String(name), args }); return true; };
        },
    });
}

/** Wraps at 6 UI px per character and 14 px per line, like the other gui test renderers, but honours maxW / maxLines. */
function fakeAcquireText(text, style, scale, res, maxW = 0, maxLines = 0) {
    const cap = maxW > 0 ? Math.max(1, Math.floor(maxW / 6)) : Infinity;
    let lines = 0;
    let widest = 0;
    for (const part of String(text).split('\n')) {
        lines += Math.max(1, Math.ceil(part.length / cap));
        widest = Math.max(widest, Math.min(part.length, cap));
    }
    if (maxLines > 0) lines = Math.min(lines, maxLines);
    const tw = widest * 6;
    return { text, texture: Texture.EMPTY, tw, th: 14 * lines, padX: 1, padY: 1, refs: 1 };
}

export function fakeDocument() {
    const listeners = {};
    return {
        hidden: false,
        listeners,
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
        /** Fires `type`; stops at a listener that calls stopImmediatePropagation. */
        dispatch(type, props = {}) {
            const e = { type, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; }, ...props };
            for (const fn of [...(listeners[type] || [])]) { if (e.stopped) break; fn(e); }
            return e;
        },
    };
}

export function makeHarness({ w = 800, h = 600, scale = 1, safe = { l: 0, t: 0, r: 0, b: 0 }, loadImage = null, staticBase = '', clock = null } = {}) {
    const host = makeHost({ left: 0, top: 0, width: w, height: h });
    const frames = new Map();
    const unregistered = [];
    const size = { uiW: w / scale, uiH: h / scale, scale, safe: { ...safe } };
    const resizeListeners = [];
    const renderer = {
        parent: host,
        gui: new Container(),
        resolution: 1,
        registry: {
            textEpoch: 0,
            frame: (id) => frames.get(id) || { texture: Texture.EMPTY, w: 4, h: 4 },
            acquireText: fakeAcquireText,
            releaseText() {},
            unregister(id) { unregistered.push(id); frames.delete(id); },
        },
        registerTexture(id, src) { frames.set(id, { texture: Texture.EMPTY, w: src.width, h: src.height }); },
        guiSize: () => size,
        setGuiMetrics(sc) { size.scale = sc > 0 ? sc : 1; size.uiW = w / size.scale; size.uiH = h / size.scale; },
        markGuiDirty() {},
        on(ev, fn) { if (ev === 'resize') resizeListeners.push(fn); return () => {}; },
    };
    const vp = { scale };
    const viewport = { current: () => vp, subscribe: () => () => {} };
    const doc = fakeDocument();
    const gui = createGui({
        renderer,
        viewport,
        pointerHost: host,
        panels: { get: () => ({ texture: Texture.EMPTY, cap: 6, pad: 0 }), setScale: () => false, destroy() {} },
        win: {},
        doc,
    });
    const state = new GameState();
    state.beginSession(1);
    const commands = recordingCommands();
    const hudEvents = new Emitter();
    const windows = mountWindowsGui({
        gui, state, commands, hudEvents, clock,
        session: { config: { staticBase } },
        loadImage: loadImage || (() => new Promise(() => {})),
    });
    gui.flush();

    const t = {
        host, gui, state, commands, hudEvents, windows, doc, frames, unregistered,
        /** Changes the window size and the gui scale, the way a rotation does. */
        resize(nw, nh, nscale = 1) {
            host.getBoundingClientRect = () => ({ left: 0, top: 0, width: nw, height: nh, right: nw, bottom: nh });
            vp.scale = nscale;
            w = nw;
            h = nh;
            gui.resize();
            gui.flush();
        },
        dispose() {
            windows.dispose();
            gui.dispose();
        },
    };
    return t;
}

/** Waits for the windows' deferred destroys (a microtask after the close). */
export const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

/** Depth-first search through the widget tree, visible subtrees only. */
export function findAll(root, pred, out = []) {
    if (!root || !root.visible) return out;
    if (pred(root)) out.push(root);
    for (const c of root.children) findAll(c, pred, out);
    return out;
}

export const find = (root, pred) => findAll(root, pred)[0] || null;
export const labels = (root) => findAll(root, (w) => w instanceof Label).map((l) => l.text);
export const buttons = (root) => findAll(root, (w) => w instanceof Button);
export const buttonWith = (root, label) => buttons(root).find((b) => b.label.text === label) || null;
export const labelWith = (root, str) => find(root, (w) => w instanceof Label && w.text === str);
/** Every visible text of the subtree joined, for "contains" checks. */
export const allText = (root) => labels(root).join('\n');

/** A tap (press + release) at the middle of `widget`, through the pointer router. */
export function tap(t, widget, dx = 0, dy = 0) {
    t.gui.flush();
    const p = { x: 0, y: 0 };
    widget.globalPos(p);
    const x = p.x + widget.w / 2 + dx;
    const y = p.y + widget.h / 2 + dy;
    t.host.fire('pointerdown', { pointerId: 7, clientX: x, clientY: y });
    t.host.fire('pointerup', { pointerId: 7, clientX: x, clientY: y, buttons: 0 });
    t.gui.flush();
}

/** A tap at a window position (UI px at scale 1). */
export function tapAt(t, x, y) {
    t.gui.flush();
    t.host.fire('pointerdown', { pointerId: 7, clientX: x, clientY: y });
    t.host.fire('pointerup', { pointerId: 7, clientX: x, clientY: y, buttons: 0 });
    t.gui.flush();
}

export function item(over = {}) {
    return { objectId: 1, templateId: 1, name: 'Health Potion', description: '', stackable: true, equipSlot: '', count: 1, slot: '', price: 0, itemStats: {}, ...over };
}
