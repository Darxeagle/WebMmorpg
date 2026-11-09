// Tile request queue: the caller declares every frame which tiles it wants (with a priority, lower first); the loader keeps at most
// `maxInFlight` loads running, cancels the ones no longer wanted, and hands finished (decoded) tiles out one at a time so the caller
// can upload at most one per frame. Knows nothing of HTTP or the GPU: `load(task, signal)` returns a Promise of a decoded image.
import { fetchBitmap } from '../net/assets.js';
import { decodeBlob } from '../core/decodeImage.js';

export const MAX_IN_FLIGHT = 6;
export const RETRY_MS = 3000;
/** A tile load (fetch + decode) still running after this long is aborted and counted as a failure (a stalled mobile connection must not pin all slots). */
export const LOAD_TIMEOUT_MS = 20000;

function closeBitmap(b) {
    if (b && typeof b.close === 'function') b.close();
}

/**
 * The default tile source: `fetch` the URL, decode with `createImageBitmap` (off the main thread in the browser) and, where that is missing
 * or throws, through <img> + canvas (core/decodeImage.js).
 * @param {(task: {lod: number, col: number, row: number}) => string} urlOf
 */
export function httpTileLoad(urlOf, fetchFn = globalThis.fetch, decode = decodeBlob) {
    return (task, signal) => fetchBitmap(urlOf(task), fetchFn, { signal }, decode);
}

export class TileLoader {
    /**
     * @param {{load: (task: object, signal: AbortSignal|null) => Promise<any>, maxInFlight?: number, retryMs?: number,
     *   timeoutMs?: number (0 = none), now?: () => number, close?: (img: any) => void}} opts
     */
    constructor(opts) {
        this.load = opts.load;
        this.maxInFlight = opts.maxInFlight ?? MAX_IN_FLIGHT;
        this.retryMs = opts.retryMs ?? RETRY_MS;
        this.timeoutMs = opts.timeoutMs ?? LOAD_TIMEOUT_MS;
        this.now = opts.now || (() => performance.now());
        this.close = opts.close || closeBitmap;
        /** @type {Map<string, any>} */
        this._tasks = new Map();
        this._failed = new Map(); // key -> time of failure
        this._inFlight = 0;
        /** lastError: the text of the most recent failure (fetch, decode, upload or timeout), for the debug panel. */
        this.stats = { requests: 0, failures: 0, cancelled: 0, completed: 0, timeouts: 0, lastError: '' };
        this._epoch = 0;
    }

    get inFlight() { return this._inFlight; }
    get queued() {
        let n = 0;
        for (const t of this._tasks.values()) if (t.state === 'queued') n++;
        return n;
    }
    get readyCount() {
        let n = 0;
        for (const t of this._tasks.values()) if (t.state === 'ready') n++;
        return n;
    }
    isPending(key) { return this._tasks.has(key); }

    /** Starts a frame: every task is unwanted until `want` says otherwise. */
    beginFrame() {
        this._epoch++;
    }

    /** Declares that tile `key` is wanted with `priority` (lower = sooner). Keys that failed recently are ignored until the retry delay. */
    want(key, priority, lod, col, row) {
        const t = this._tasks.get(key);
        if (t) {
            t.priority = priority;
            t.seen = this._epoch;
            return;
        }
        const failedAt = this._failed.get(key);
        if (failedAt !== undefined) {
            if (this.now() - failedAt < this.retryMs) return;
            this._failed.delete(key);
        }
        this._tasks.set(key, { key, lod, col, row, priority, state: 'queued', seen: this._epoch, controller: null, image: null });
    }

    /** Ends a frame: drops what was not wanted (aborting loads), then starts queued loads by priority up to the in-flight cap. */
    endFrame() {
        for (const [key, t] of this._tasks) {
            if (t.seen === this._epoch) continue;
            if (t.state === 'loading') {
                if (t.controller) t.controller.abort();
                this.stats.cancelled++;
            } else if (t.state === 'ready') {
                this.close(t.image);
                t.image = null;
            }
            t.state = 'dropped';
            this._tasks.delete(key);
        }
        this._pump();
    }

    _pump() {
        if (this._inFlight >= this.maxInFlight) return;
        let queued = null;
        for (const t of this._tasks.values()) if (t.state === 'queued') (queued || (queued = [])).push(t);
        if (!queued) return;
        queued.sort((a, b) => a.priority - b.priority);
        for (let i = 0; i < queued.length && this._inFlight < this.maxInFlight; i++) this._start(queued[i]);
    }

    _start(t) {
        t.state = 'loading';
        t.controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        this._inFlight++;
        this.stats.requests++;
        let timer = null;
        if (this.timeoutMs > 0 && t.controller) {
            timer = setTimeout(() => {
                if (t.state !== 'loading') return;
                t.timedOut = true;
                this.stats.timeouts++;
                t.controller.abort();
            }, this.timeoutMs);
        }
        const stop = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
        let p;
        try {
            p = Promise.resolve(this.load(t, t.controller ? t.controller.signal : null));
        } catch (e) {
            p = Promise.reject(e);
        }
        p.then(
            (img) => {
                stop();
                this._inFlight--;
                if (t.state !== 'loading') { this.close(img); this._pump(); return; } // dropped while in flight
                t.state = 'ready';
                t.image = img;
                this.stats.completed++;
                this._pump();
            },
            (err) => {
                stop();
                this._inFlight--;
                if (t.state === 'loading') {
                    this._tasks.delete(t.key);
                    this._failed.set(t.key, this.now());
                    this.stats.failures++;
                    t.state = 'failed';
                    t.error = err;
                    this.stats.lastError = this._describe(t, err);
                }
                this._pump();
            },
        );
    }

    _describe(t, err) {
        const what = t.timedOut ? `timed out after ${this.timeoutMs} ms` : (err && err.message ? `${err.name || 'Error'}: ${err.message}` : String(err));
        return `lod${t.lod} t_${t.col}_${t.row}: ${what}`;
    }

    /**
     * Records a failure the loader could not see (the caller's upload of a decoded tile threw): the key is ignored until the retry delay,
     * like a failed load. The image was already taken out with takeReady().
     */
    markFailed(key, text) {
        this._failed.set(key, this.now());
        this.stats.failures++;
        this.stats.lastError = text;
    }

    /** Removes and returns the finished tile of the lowest priority ({key, lod, col, row, image}), or null. The caller owns the image. */
    takeReady() {
        let best = null;
        for (const t of this._tasks.values()) {
            if (t.state === 'ready' && (!best || t.priority < best.priority)) best = t;
        }
        if (!best) return null;
        this._tasks.delete(best.key);
        const image = best.image;
        best.image = null;
        best.state = 'taken';
        return { key: best.key, lod: best.lod, col: best.col, row: best.row, image };
    }

    /** Drops everything (a map change or context loss): aborts loads, closes finished images, forgets failures. */
    reset() {
        for (const t of this._tasks.values()) {
            if (t.state === 'loading' && t.controller) t.controller.abort();
            else if (t.state === 'ready') this.close(t.image);
            t.state = 'dropped';
        }
        this._tasks.clear();
        this._failed.clear();
    }
}
