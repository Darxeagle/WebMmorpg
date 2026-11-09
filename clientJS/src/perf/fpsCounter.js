// The developer counter (`?counter=1`): one line of text, top centre, e.g. `59 fps 16.7ms | x2.6 | tiles 14 | ent 37/52 | F2`.
//   fps / ms   the renderer's frame rate and mean frame interval over its last frames
//   xN         the render scale (canvas pixels per CSS pixel)
//   tiles      map tiles drawn this frame
//   ent a/b    entities built into the draw list / entities in the model
//   F<n>       frames in which a render pass failed (shown only when > 0)
// It exists so a screenshot from a phone says at once whether the game is running and drawing. Cheap: a 2 Hz timer, one text write
// when the text changed, no layout reads, no per-frame work. `?fps=0` hides it. Part of the lazy game chunk.

const Z = 99990;
const UPDATE_MS = 500;

/** The counter text for `d` = { fps, frameMs, scale, tiles, entDrawn, entTotal, failed }. Pure. */
export function formatCounter(d) {
    const n = (v, digits) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '-');
    const scale = typeof d.scale === 'number' && Number.isFinite(d.scale) ? String(Math.round(d.scale * 100) / 100) : '-';
    let text = `${n(d.fps, 0)} fps ${n(d.frameMs, 1)}ms | x${scale} | tiles ${d.tiles ?? '-'} | ent ${d.entDrawn ?? '-'}/${d.entTotal ?? '-'}`;
    if (d.failed > 0) text += ` | F${d.failed}`;
    return text;
}

/** Whether the counter is wanted: only with `?counter=1` (`?fps=N` is the frame cap, not this). Players never see it. */
export function counterWanted(query) {
    return Boolean(query && query.counter === '1');
}

/**
 * Creates the counter on `doc.body` and starts its timer. `read()` returns the data object of formatCounter. Returns { el, update, dispose }.
 * `win` / `doc` are injectable for tests.
 */
export function createFpsCounter({ read, win = globalThis.window, doc = globalThis.document, intervalMs = UPDATE_MS }) {
    const el = doc.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = `position:fixed;left:50%;transform:translateX(-50%);top:calc(var(--safe-top,0px) + 2px);z-index:${Z};pointer-events:none;`
        + 'padding:1px 6px;border-radius:3px;font:11px/1.35 ui-monospace,Menlo,Consolas,monospace;white-space:nowrap;color:#e8e2d0;background:rgba(0,0,0,.55)';
    let text = '';
    let failing = false;
    const update = () => {
        if (doc.hidden) return;
        let d;
        try { d = read(); } catch { return; }
        const next = formatCounter(d);
        if (next !== text) {
            text = next;
            el.textContent = next;
        }
        const f = d.failed > 0;
        if (f !== failing) {
            failing = f;
            el.style.color = f ? '#ff9e80' : '#e8e2d0';
        }
    };
    doc.body.appendChild(el);
    update();
    const timer = win.setInterval(update, intervalMs);
    return {
        el,
        update,
        dispose() {
            win.clearInterval(timer);
            el.remove();
        },
    };
}
