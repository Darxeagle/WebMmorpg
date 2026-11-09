// Measurement is part of the product (D19). `?perf=1` switches the overlay on; until `initPerf()` finds the flag `perf.mark` only keeps the first
// time stamp of a moment (errorLog.js `stamp`, shown by the debug panel), so `perf.mark('x')` stays cheap anywhere, hot paths included.
//
//   perf.mark(name)         ms since timeOrigin, first and last occurrence kept (+ a User Timing mark) when the overlay is on
//   perf.attach(fn)         fn() -> stats object; shown in the overlay (the renderer attaches its `stats()`)
//   perf.lines()            the overlay text lines now (the in-canvas gui draws them: src/gui/hud/perfOverlay.js)
//   perf.setOverlay(bool)   shows / hides the DOM overlay <pre>; the world hides it while it runs (a DOM element above the animated canvas
//                           makes the canvas vanish in Telegram's Android WebView, D21) and shows it again when it stops
//   window.__perf           {marks, bundles, stats} for scripts / remote collection
//   perfLines(stats, marks) the overlay text; the debug panel (perf/debugPanel.js) shows the same lines
//
// Standard marks: shell, bundle-parsed, map-manifest, first-tile-decoded, first-tile-uploaded, first-draw, first-frame.

import { stamp } from './errorLog.js';

const noop = () => {};

export const perf = {
    enabled: false,
    mark: stamp,
    attach: noop,
    lines: () => [],
    setOverlay: noop,
    /** ms since timeOrigin of a mark, or undefined. */
    get(name) { return undefined; },
};

function fmt(n, d = 1) {
    return typeof n === 'number' && isFinite(n) ? n.toFixed(d) : '-';
}

/** The text lines of the measurement overlay for a renderer stats object `s` (or null) and a { mark: ms } map. */
export function perfLines(s, marks) {
    const lines = [];
    if (s) {
        lines.push(`fps ${fmt(s.fps, 0)}  frame ${fmt(s.frameAvg)} / p95 ${fmt(s.frameP95)} ms  cpu ${fmt(s.cpuAvg, 2)} ms  scale ${fmt(s.scale, 2)} (dpr ${fmt(s.dpr, 2)})`);
        lines.push(`tex ${fmt(s.textureMiB)} MiB (tiles ${fmt(s.tileMiB)})  tiles ${s.tilesResident}/${s.tilesDrawn} lod ${s.lod}  draws ${s.drawCalls}  heap ${s.heapMiB === undefined ? '-' : fmt(s.heapMiB) + ' MiB'}  map ${s.mapKind}  loss ${s.contextLosses}`);
    }
    lines.push(Object.keys(marks).map((k) => `${k} ${fmt(marks[k], 0)}`).join('  '));
    return lines;
}

function collectBundles() {
    const out = [];
    for (const e of performance.getEntriesByType('resource')) {
        if (e.initiatorType === 'script' || /\.js(\?|$)/.test(e.name)) {
            out.push({ name: e.name.split('/').pop(), transfer: e.transferSize, decoded: e.decodedBodySize, ms: Math.round(e.duration) });
        }
    }
    return out;
}

/**
 * Turns the overlay on when the page URL has `perf=1`. Safe to call more than once. Returns `perf`.
 * @param {{search?: string, doc?: Document}} [opts]
 */
export function initPerf(opts = {}) {
    const search = opts.search ?? (typeof location !== 'undefined' ? location.search : '');
    if (perf.enabled || !/(^|[?&])perf=1(&|$)/.test(search)) return perf;
    const doc = opts.doc ?? document;
    const marks = {};
    const last = {};
    let statsFn = null;
    perf.enabled = true;
    perf.mark = (name) => {
        stamp(name);
        const t = performance.now();
        if (!(name in marks)) marks[name] = t;
        last[name] = t;
        try { performance.mark(name); } catch { /* ignore */ }
    };
    perf.get = (name) => marks[name];
    perf.attach = (fn) => { statsFn = fn; };
    perf.lines = () => perfLines(statsFn ? statsFn() : null, marks);
    window.__perf = { marks, last, bundles: [], stats: null };

    const pre = doc.createElement('pre');
    pre.style.cssText = 'position:fixed;left:0;top:0;margin:0;padding:3px 5px;font:11px/1.35 monospace;color:#0f0;background:rgba(0,0,0,.65);z-index:99999;pointer-events:none;white-space:pre';
    doc.body.appendChild(pre);
    perf.setOverlay = (visible) => { pre.style.display = visible ? '' : 'none'; };
    let printed = false;
    const tick = () => {
        const s = statsFn ? statsFn() : null;
        window.__perf.stats = s;
        window.__perf.bundles = collectBundles();
        pre.textContent = perfLines(s, marks).join('\n');
        if (!printed && 'first-frame' in marks) {
            printed = true;
            console.table(marks);
        }
    };
    tick();
    setInterval(tick, 500);
    perf.mark('perf-init');
    return perf;
}
