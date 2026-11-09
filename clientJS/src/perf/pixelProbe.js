// The pixel probe: "is anything actually on the canvas?". A phone once showed the HUD over a flat parchment page while every
// counter said frames were drawn, so after the world's first seconds we read 9 pixels back from the WebGL drawing buffer right after
// a rendered frame (in the same task, before the browser presents and clears the buffer) and judge them.
//
//   gridPoints(w, h)            the 3x3 sample positions (drawing-buffer pixels, origin top left)
//   readPixelProbe(gl)          { w, h, samples: [{x, y, r, g, b, a}], error?, glError? } straight from the context
//   classifySamples(samples, o) { verdict: 'ok' | 'empty' | 'no-entities' | 'unreadable', transparent, paper }
//   formatSamples(samples)      the text for the report / the error message
//   addProbe / getPixelState / setSafeInfo / setRetry   the record the debug panel prints (survives a world restart)
//   autoOpen(key)               asks the debug panel to open itself, once per reason (the user may close it for good)
//
// Part of the lazy game chunk (imported by world/gameWorld.js and perf/debugPanel.js), never of the first chunk.
import { requestOpen } from './errorLog.js';

/** The page's paper colour: what shows through a transparent canvas. */
export const PAPER = [217, 183, 116];
const FRACTIONS = [1 / 6, 1 / 2, 5 / 6];
const KEEP_PROBES = 4;

/** Nine points on a 3x3 grid of a w x h canvas (row by row, top to bottom), inside the canvas. */
export function gridPoints(w, h) {
    const pts = [];
    for (const fy of FRACTIONS) {
        for (const fx of FRACTIONS) {
            pts.push({ x: Math.min(w - 1, Math.max(0, Math.floor(w * fx))), y: Math.min(h - 1, Math.max(0, Math.floor(h * fy))) });
        }
    }
    return pts;
}

/**
 * Reads the nine pixels from the default framebuffer of `gl`. Must run right after the frame was drawn. Never throws; a context
 * that cannot be read yields an empty `samples` and an `error`. Does not touch any GL state Pixi caches (it only reads).
 */
export function readPixelProbe(gl) {
    const out = { w: 0, h: 0, samples: [] };
    try {
        out.w = gl.drawingBufferWidth;
        out.h = gl.drawingBufferHeight;
        if (gl.isContextLost()) { out.error = 'context lost'; return out; }
        if (gl.getParameter(gl.FRAMEBUFFER_BINDING) !== null) { out.error = 'another framebuffer is bound, not the canvas'; return out; }
        const px = new Uint8Array(4);
        for (const p of gridPoints(out.w, out.h)) {
            gl.readPixels(p.x, out.h - 1 - p.y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // GL rows count from the bottom
            out.samples.push({ x: p.x, y: p.y, r: px[0], g: px[1], b: px[2], a: px[3] });
        }
        const err = gl.getError();
        if (err) out.glError = `0x${err.toString(16)}`;
    } catch (e) {
        out.error = e && e.message ? e.message : String(e);
        out.samples = [];
    }
    return out;
}

const isPaper = (s, paper, tol) => Math.abs(s.r - paper[0]) <= tol && Math.abs(s.g - paper[1]) <= tol && Math.abs(s.b - paper[2]) <= tol;

/** All samples within `tol` of each other on every channel (a single flat colour, e.g. a bare clear colour). */
function isFlat(samples, tol) {
    const lo = [255, 255, 255, 255];
    const hi = [0, 0, 0, 0];
    for (const s of samples) {
        const v = [s.r, s.g, s.b, s.a];
        for (let k = 0; k < 4; k++) { if (v[k] < lo[k]) lo[k] = v[k]; if (v[k] > hi[k]) hi[k] = v[k]; }
    }
    return [0, 1, 2, 3].every((k) => hi[k] - lo[k] <= tol);
}

/**
 * 'empty' when the canvas shows nothing WHILE entities are in view (`entities` > 0): the world is then being "drawn" but nothing reaches the
 * screen. That is: every sample fully transparent or the page paper colour (`reason` 'blank'), or all nine samples one flat colour
 * (`reason` 'flat': a bare clear colour; a real picture always varies: map texture, the vignette, the player). Without entities an
 * empty-looking canvas proves nothing ('no-entities').
 */
export function classifySamples(samples, { entities = 0, paper = PAPER, tol = 3, flatTol = 4 } = {}) {
    if (!Array.isArray(samples) || samples.length === 0) return { verdict: 'unreadable', transparent: 0, paper: 0, reason: '' };
    let transparent = 0;
    let paperCount = 0;
    let blank = 0;
    for (const s of samples) {
        if (s.a === 0) { transparent++; blank++; } else if (isPaper(s, paper, tol)) { paperCount++; blank++; }
    }
    const reason = blank === samples.length ? 'blank' : isFlat(samples, flatTol) ? 'flat' : '';
    if (!reason) return { verdict: 'ok', transparent, paper: paperCount, reason };
    return { verdict: entities > 0 ? 'empty' : 'no-entities', transparent, paper: paperCount, reason };
}

/** `x,y=r,g,b,a` per sample, space separated. */
export function formatSamples(samples) {
    return samples.map((s) => `${s.x},${s.y}=${s.r},${s.g},${s.b},${s.a}`).join(' ');
}

// ---- the record the panel prints -------------------------------------------------------------------------------------------------------

const state = { probes: [], retry: null, safe: { active: false, stored: false, source: 'none' } };

export function addProbe(entry) {
    state.probes.push(entry);
    if (state.probes.length > KEEP_PROBES) state.probes.splice(1, 1); // keep the very first and the newest ones
    return entry;
}

export function setSafeInfo(info) {
    state.safe = { ...state.safe, ...info };
}

/** Records the automatic safe-renderer retry: { at, reason, before, after, persisted }. */
export function setRetry(retry) {
    state.retry = retry;
}

export function getPixelState() {
    return { probes: state.probes.slice(), retry: state.retry ? { ...state.retry } : null, safe: { ...state.safe } };
}

export function resetPixelState() {
    state.probes.length = 0;
    state.retry = null;
    state.safe = { active: false, stored: false, source: 'none' };
    opened.clear();
}

// ---- opening the panel by itself ------------------------------------------------------------------------------------------------------

const opened = new Set();

/** Asks for the debug panel (errorLog.requestOpen -> boot.js loads and opens it), once per `key`. Returns whether it asked. */
export function autoOpen(key) {
    if (opened.has(key)) return false;
    opened.add(key);
    try { requestOpen(); } catch { /* the panel is optional */ }
    return true;
}
