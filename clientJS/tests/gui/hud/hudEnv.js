// Test environment for the gui HUD: a REAL Gui (createGui) over a fake renderer with fake text / panel services, plus a real GameState.
import { Container, Texture } from '../../../src/render/pixiDeps.js';
import { createGui } from '../../../src/gui/core/gui.js';
import { GameState } from '../../../src/model/gameState.js';
import { makeHost } from '../helpers.js';

export function fakeRenderer(host, { w = 800, h = 600, safe = { l: 0, t: 0, r: 0, b: 0 } } = {}) {
    const listeners = { resize: [], predraw: [] };
    const size = { uiW: w, uiH: h, scale: 1, safe: { ...safe } };
    const cache = new Map();
    const r = {
        parent: host,
        gui: new Container(),
        resolution: 1,
        framesFailed: 0,
        acquires: 0,
        statsData: { fps: 60, frameAvg: 16.7, scale: 2, tilesDrawn: 12 },
        stats: () => r.statsData,
        registry: {
            textEpoch: 0,
            frame: () => ({ texture: Texture.EMPTY, w: 4, h: 4 }),
            // 6 UI px per character, 14 high; a max width clamps the width (one line).
            acquireText(text, style, scale, res, maxW = 0) {
                r.acquires++;
                const key = `${style.size}|${maxW}|${text}`;
                if (!cache.has(key)) {
                    const tw = maxW > 0 ? Math.min(text.length * 6, maxW) : text.length * 6;
                    cache.set(key, { text, texture: Texture.EMPTY, tw, th: 14, padX: 1, padY: 1, refs: 0 });
                }
                const rec = cache.get(key);
                rec.refs++;
                return rec;
            },
            releaseText() {},
        },
        guiSize: () => size,
        setGuiMetrics(scale, s) {
            const k = scale > 0 ? scale : 1;
            size.scale = k;
            size.uiW = w / k;
            size.uiH = h / k;
            size.safe.l = s.l / k; size.safe.t = s.t / k; size.safe.r = s.r / k; size.safe.b = s.b / k;
        },
        markGuiDirty() {},
        on(ev, fn) { listeners[ev].push(fn); return () => { listeners[ev].splice(listeners[ev].indexOf(fn), 1); }; },
        emit(ev) { for (const fn of [...listeners[ev]]) fn(); },
    };
    return r;
}

const fakePanels = () => ({ get: () => ({ texture: Texture.EMPTY, cap: 6, pad: 0 }), setScale: () => false, destroy() {} });

/** { gui, renderer, host, state, clock, frame(dt), dispose() }; `scale` is the viewport uiScale (CSS px per UI px). */
export function makeHudEnv({ w = 800, h = 600, scale = 1, tgSafe = null, tgHeader = null } = {}) {
    const host = makeHost({ left: 0, top: 0, width: w, height: h });
    const renderer = fakeRenderer(host, { w, h });
    const viewport = { current: () => ({ scale }), subscribe: () => () => {} };
    const gui = createGui({ renderer, viewport, panels: fakePanels(), win: tgSafe || tgHeader ? { __tgSafeArea: tgSafe, __tgHeader: tgHeader } : {}, doc: null });
    const state = new GameState();
    const clock = { t: 1_000_000, now() { return this.t; } };
    return {
        gui, renderer, host, state, clock,
        /** One frame: the gui's update (layout flush + active widgets). */
        frame(dtMs = 16) { clock.t += dtMs; gui.update(dtMs); },
        dispose() { gui.dispose(); },
    };
}

/** All visible descendants of `w` that are instances of `Cls`. */
export function findAll(w, Cls, out = []) {
    for (const c of w.children) {
        if (!c.visible) continue;
        if (c instanceof Cls) out.push(c);
        findAll(c, Cls, out);
    }
    return out;
}
