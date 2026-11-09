// The "safe GL" switch: a persisted flag that makes the renderer start with a more conservative WebGL configuration
// (preserveDrawingBuffer on, antialias off, render-scale ladder starting at rung 1). It is set by the automatic retry of the empty-canvas
// defence (world/gameWorld.js) once the safe configuration drew a visible world, and can be forced from the URL:
//   ?safegl=1   use the safe configuration now (and remember it)      ?safegl=0   forget the flag and use the normal configuration
// Storage key: localStorage `webrpg.safeGl` = '1'. Pure functions over an injectable storage so they are testable.

export const SAFE_GL_KEY = 'webrpg.safeGl';

/** The storage of a window, or null when it is blocked (private mode, a strict WebView). */
export function storageOf(win) {
    try { return win.localStorage || null; } catch { return null; }
}

export function readSafeGlFlag(storage) {
    try { return Boolean(storage) && storage.getItem(SAFE_GL_KEY) === '1'; } catch { return false; }
}

export function writeSafeGlFlag(storage, on) {
    try {
        if (!storage) return false;
        if (on) storage.setItem(SAFE_GL_KEY, '1'); else storage.removeItem(SAFE_GL_KEY);
        return true;
    } catch {
        return false;
    }
}

/**
 * Decides whether this start uses the safe configuration. `query` is the parsed URL query ({ safegl: '1' | '0' }).
 * Returns { safe, stored, source } where source is 'url' | 'flag' | 'none'; the URL value is written to the storage.
 */
export function resolveSafeGl(query, storage) {
    const q = query && query.safegl;
    if (q === '1') { writeSafeGlFlag(storage, true); return { safe: true, stored: readSafeGlFlag(storage), source: 'url' }; }
    if (q === '0') { writeSafeGlFlag(storage, false); return { safe: false, stored: false, source: 'url' }; }
    const stored = readSafeGlFlag(storage);
    return { safe: stored, stored, source: stored ? 'flag' : 'none' };
}
