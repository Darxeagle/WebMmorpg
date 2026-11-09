// Test environment for the gui: real Pixi display objects (they run in node without GL), fake text / panel services and a fake gui in ctx.
import { Container, Texture } from '../../src/render/pixiDeps.js';
import { ctx, resetContext } from '../../src/gui/core/context.js';
import { setNodeFactory } from '../../src/gui/core/widget.js';

export function makeEnv({ uiScale = 1, resolution = 1, w = 800, h = 600 } = {}) {
    const calls = { acquire: 0, release: 0, raster: 0 };
    const cache = new Map();
    const registry = {
        textEpoch: 0,
        frame: () => ({ texture: Texture.EMPTY, w: 4, h: 4 }),
        acquireText(text, style, scale, res, maxW = 0, maxLines = 0) {
            calls.acquire++;
            const key = `${style.size}|${style.color}|${maxW}|${maxLines}|${text}`;
            let rec = cache.get(key);
            if (!rec) {
                calls.raster++;
                // 6 UI px per character, 14 high: enough to test sizes and wrapping limits.
                let tw = text.length * 6;
                if (maxW > 0) tw = Math.min(tw, maxW);
                rec = { text, texture: Texture.EMPTY, tw, th: 14, w: tw + 2, h: 16, padX: 1, padY: 1, refs: 0, dead: false };
                cache.set(key, rec);
            }
            rec.refs++;
            return rec;
        },
        releaseText(rec) { calls.release++; if (rec && rec.refs > 0) rec.refs--; },
    };
    const gui = {
        layoutRequests: 0,
        dirty: 0,
        active: [],
        size: { uiW: w, uiH: h, scale: uiScale, safe: { l: 0, t: 0, r: 0, b: 0 } },
        requestLayout() { this.layoutRequests++; },
        markDirty() { this.dirty++; },
        activate(wd) { this.active.push(wd); },
        /** Runs the active list like Gui.update. */
        tick(dt) {
            for (let i = this.active.length - 1; i >= 0; i--) {
                const wd = this.active[i];
                if (wd.onUpdate(dt) !== true) { wd._updating = false; this.active.splice(i, 1); }
            }
        },
    };
    const panelCalls = [];
    ctx.gui = gui;
    ctx.registry = registry;
    ctx.panels = { get: (style) => { panelCalls.push(style); return { texture: Texture.EMPTY, cap: 6, pad: 0 }; } };
    ctx.uiScale = uiScale;
    ctx.resolution = resolution;
    const prev = setNodeFactory(() => new Container());
    return { gui, registry, calls, panelCalls, cache, dispose() { setNodeFactory(prev); resetContext(); } };
}

/** A fake DOM event target with capture/bubble ordering good enough for the router: listeners run in registration order, stopImmediatePropagation stops. */
export function makeHost(rect = { left: 0, top: 0, width: 800, height: 600 }) {
    const listeners = {};
    return {
        listeners,
        captured: [],
        addEventListener(type, fn, opts) { (listeners[type] = listeners[type] || []).push({ fn, capture: Boolean(opts && (opts === true || opts.capture)) }); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((l) => l.fn !== fn); },
        setPointerCapture(id) { this.captured.push(id); },
        releasePointerCapture(id) { const i = this.captured.indexOf(id); if (i >= 0) this.captured.splice(i, 1); },
        getBoundingClientRect() { return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }; },
        /** Fires an event: capture listeners first (the gui), then bubble listeners (the "world") unless the gui stopped it. */
        fire(type, props = {}) {
            const e = { type, pointerType: 'touch', pointerId: 1, button: 0, buttons: 1, clientX: 0, clientY: 0, stopped: false, prevented: false, ...props,
                stopImmediatePropagation() { this.stopped = true; }, stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
            const list = listeners[type] || [];
            for (const l of list.filter((x) => x.capture)) { if (e.stopped) break; l.fn(e); }
            if (!e.stopped) for (const l of list.filter((x) => !x.capture)) l.fn(e);
            return e;
        },
    };
}
