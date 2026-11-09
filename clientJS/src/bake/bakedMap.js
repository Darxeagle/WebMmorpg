// BakedMap: the renderer-agnostic half of the map view (port of clientGodot/src/world/baked_map_view.gd). Each frame `update(view, need)`
// picks the LOD, asks the loader for the tiles the padded view touches (nearest first, the coarsest-LOD tiles under the view first of
// all), moves AT MOST ONE finished tile into the cache through the `uploader`, and returns the tiles to draw, coarse first: a loaded
// coarser tile stands in for a missing fine one, so there is never a hole. Evicts LRU beyond the byte cap, never what is in view.
import { chooseLod, tilesInView, countTilesInView, tileAt, tilesThatFit, VIEW_MARGIN_UNITS, LOD_SLACK } from './lod.js';
import { TileCache, MEMORY_BUDGET_BYTES } from './tileCache.js';
import { TileLoader } from './tileLoader.js';

const KEY_STRIDE = 1 << 20; // key = lod * KEY_STRIDE + tileIndex (numbers: no string garbage per frame)
const MAX_WANTED = 256;
/** Tiles kept out of the memory budget for stand-ins and the next row/column. */
const FIT_RESERVE = 4;

export function tileKey(lod, index) { return lod * KEY_STRIDE + index; }

export class BakedMap {
    /**
     * @param {object} opts
     * @param {object} opts.manifest parsed manifest (bake/manifest.js)
     * @param {TileLoader} opts.loader
     * @param {{upload: (image: any, info: object) => {handle: any, bytes: number}, release: (handle: any) => void}} opts.uploader
     *   `upload` turns a decoded image into a drawable handle (a GPU texture) and takes ownership of the image (closes it).
     * @param {number} [opts.cacheBytes]
     * @param {number} [opts.slack]
     * @param {(name: string) => void} [opts.onEvent] 'first-tile-decoded' / 'first-tile-uploaded', for the perf marks
     */
    constructor(opts) {
        this.manifest = opts.manifest;
        this.loader = opts.loader;
        this.uploader = opts.uploader;
        this.slack = opts.slack ?? LOD_SLACK;
        this.cache = new TileCache(opts.cacheBytes ?? MEMORY_BUDGET_BYTES);
        this.onEvent = opts.onEvent || null;
        this.lod = -1;
        /** Tiles to draw this frame, coarse LOD first: {lod, col, row, x, y, size, handle}. Valid up to `drawnCount`. */
        this.drawn = [];
        this.drawnCount = 0;
        this._pool = [];
        this._wanted = [];
        this._order = new Float64Array(MAX_WANTED);
        this._keep = new Set();
        this._seen = new Set();
        this._center = { x: 0, y: 0 };
        this._firstDecoded = false;
        this._firstUploaded = false;
        this._release = (key, handle) => this.uploader.release(handle);
        this.stats = { lod: -1, wanted: 0, drawn: 0, resident: 0, residentBytes: 0, uploads: 0, evicted: 0, need: 0, uploadFailures: 0, lastError: '' };
    }

    _entry(i) {
        let e = this._pool[i];
        if (!e) e = this._pool[i] = { lod: 0, col: 0, row: 0, x: 0, y: 0, size: 0, handle: null };
        return e;
    }

    _push(lodIdx, index, handle) {
        const lod = this.manifest.lods[lodIdx];
        const col = index % lod.cols;
        const row = (index - col) / lod.cols;
        const e = this._entry(this.drawnCount);
        e.lod = lodIdx; e.col = col; e.row = row;
        e.x = lod.x + col * lod.tileWorld;
        e.y = lod.y + row * lod.tileWorld;
        e.size = lod.tileWorld;
        e.handle = handle;
        this.drawn[this.drawnCount++] = e;
    }

    /**
     * One frame. `view` is the visible world rect {x, y, w, h}; `need` the physical px per world unit. Returns `this.drawn` (length
     * `this.drawnCount`).
     */
    update(view, need) {
        const m = this.manifest;
        const lods = m.lods;
        const last = lods.length - 1;

        this._uploadOne();

        // LOD, coarsened while its tiles would not fit the memory budget.
        const fit = tilesThatFit(this.cache.capacity, m.tile) - FIT_RESERVE;
        let li = chooseLod(lods, need, this.lod, this.slack);
        while (li < last && countTilesInView(lods[li], view) > fit) li++;
        this.lod = li;
        const lod = lods[li];

        // Wanted tiles of the chosen LOD, nearest the view centre first.
        const wanted = tilesInView(lod, view, VIEW_MARGIN_UNITS, this._wanted);
        const n = Math.min(wanted.length, MAX_WANTED);
        const cx = view.x + view.w * 0.5;
        const cy = view.y + view.h * 0.5;
        const order = this._order;
        for (let i = 0; i < n; i++) {
            const idx = wanted[i];
            const col = idx % lod.cols;
            const row = (idx - col) / lod.cols;
            const dx = lod.x + (col + 0.5) * lod.tileWorld - cx;
            const dy = lod.y + (row + 0.5) * lod.tileWorld - cy;
            order[i] = Math.round(Math.sqrt(dx * dx + dy * dy)) * 256 + i;
        }
        const sorted = order.subarray(0, n).sort();

        const keep = this._keep;
        const seen = this._seen;
        keep.clear();
        seen.clear();
        this.drawnCount = 0;
        this.loader.beginFrame();

        // The coarsest LOD under the view: requested FIRST and kept resident (the stand-in of last resort).
        if (li !== last) {
            const under = tilesInView(lods[last], view, 0, this._underlay || (this._underlay = []));
            for (let i = 0; i < under.length; i++) {
                const key = tileKey(last, under[i]);
                keep.add(key);
                if (!this.cache.has(key)) {
                    const c = under[i] % lods[last].cols;
                    this.loader.want(key, 0, last, c, (under[i] - c) / lods[last].cols);
                }
            }
        }

        // Stand-ins and fine tiles are collected per LOD, then emitted coarse first.
        let missing = 0;
        for (let r = 0; r < n; r++) {
            const idx = wanted[sorted[r] % 256];
            const key = tileKey(li, idx);
            keep.add(key);
            if (this.cache.has(key)) continue;
            const col = idx % lod.cols;
            const row = (idx - col) / lod.cols;
            this.loader.want(key, 1 + r, li, col, row);
            missing++;
        }
        // Emit: coarser stand-ins first (only for missing fine tiles), then the fine tiles.
        if (missing > 0 && li < last) {
            for (let k = last; k > li; k--) {
                const cl = lods[k];
                for (let r = 0; r < n; r++) {
                    const idx = wanted[sorted[r] % 256];
                    if (this.cache.has(tileKey(li, idx))) continue;
                    const col = idx % lod.cols;
                    const row = (idx - col) / lod.cols;
                    const ti = tileAt(cl, lod.x + (col + 0.5) * lod.tileWorld, lod.y + (row + 0.5) * lod.tileWorld);
                    if (ti < 0) continue;
                    const ckey = tileKey(k, ti);
                    if (seen.has(ckey) || !this.cache.has(ckey)) continue;
                    // Only use this level when no finer one (between li and k) is resident for the same spot.
                    if (this._finerResident(li, k, lod, col, row, lods)) continue;
                    seen.add(ckey);
                    keep.add(ckey);
                    this._push(k, ti, this.cache.get(ckey));
                }
            }
        }
        for (let r = 0; r < n; r++) {
            const idx = wanted[sorted[r] % 256];
            const key = tileKey(li, idx);
            if (this.cache.has(key)) this._push(li, idx, this.cache.get(key));
        }
        this.loader.endFrame();

        this.stats.evicted += this.cache.trim(keep, this._release);
        const s = this.stats;
        s.lod = li; s.wanted = n; s.drawn = this.drawnCount; s.need = need;
        s.resident = this.cache.size; s.residentBytes = this.cache.totalBytes;
        return this.drawn;
    }

    // True when a resident tile of a LOD strictly between `from` and `to` (finer than `to`) covers fine tile (col,row) of lod `from`.
    _finerResident(from, to, lod, col, row, lods) {
        for (let k = from + 1; k < to; k++) {
            const ti = tileAt(lods[k], lod.x + (col + 0.5) * lod.tileWorld, lod.y + (row + 0.5) * lod.tileWorld);
            if (ti >= 0 && this.cache.has(tileKey(k, ti))) return true;
        }
        return false;
    }

    _uploadOne() {
        const t = this.loader.takeReady();
        if (!t) return;
        if (!this._firstDecoded) { this._firstDecoded = true; if (this.onEvent) this.onEvent('first-tile-decoded'); }
        let up;
        try {
            up = this.uploader.upload(t.image, t);
        } catch (e) {
            // A tile that cannot be uploaded must not break the frame (and must not be fetched again at once, forever): count it,
            // free its image, and let the loader hold it back for its retry delay.
            if (t.image && typeof t.image.close === 'function') { try { t.image.close(); } catch { /* already closed */ } }
            const text = `lod${t.lod} t_${t.col}_${t.row}: upload: ${e && e.message ? e.message : e}`;
            this.stats.uploadFailures++;
            this.stats.lastError = text;
            this.loader.markFailed(t.key, text);
            if (this.onEvent) this.onEvent('tile-upload-failed');
            return;
        }
        this.cache.put(tileKey(t.lod, t.row * this.manifest.lods[t.lod].cols + t.col), up.handle, up.bytes);
        this.stats.uploads++;
        if (!this._firstUploaded) { this._firstUploaded = true; if (this.onEvent) this.onEvent('first-tile-uploaded'); }
    }

    /** True when nothing is queued, loading or waiting for upload. */
    get idle() {
        return this.loader.inFlight === 0 && this.loader.queued === 0 && this.loader.readyCount === 0;
    }

    /** Drops every tile and request (map change, context loss). The uploader releases each handle. */
    reset() {
        this.loader.reset();
        this.cache.clear(this._release);
        this.drawnCount = 0;
        this.lod = -1;
    }
}
