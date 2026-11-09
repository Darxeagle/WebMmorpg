// MapSource: opens a map's ground for the renderer. Tries the bake (manifest, then lazily its tiles); a missing, unsupported or dead bake
// (no tile ever arrived within `giveUpMs`) is replaced by the flat fallback drawn from client.json. The renderer only calls `update()`.
import { loadManifest, tileUrl } from './manifest.js';
import { BakedMap } from './bakedMap.js';
import { TileLoader, httpTileLoad } from './tileLoader.js';
import { loadFlatMap } from './flatMap.js';

export const GIVE_UP_MS = 10000;

export class MapSource {
    /**
     * @param {object} opts
     * @param {string} opts.origin static origin, '' for same host
     * @param {string} opts.mapId
     * @param {{upload: Function, release: Function}} opts.uploader
     * @param {boolean} [opts.forceFlat] skip the bake (tests, ?flat=1)
     * @param {Function} [opts.fetchFn]
     * @param {(name: string) => void} [opts.onEvent] perf marks: 'map-manifest', 'first-tile-decoded', 'first-tile-uploaded'
     * @param {() => number} [opts.now]
     */
    constructor(opts) {
        this.opts = opts;
        this.now = opts.now || (() => performance.now());
        /** 'none' until opened, then 'bake' or 'flat'. */
        this.kind = 'none';
        this.manifest = null;
        this.map = null;
        this.outerColor = 0xa9925e;
        this.drawn = [];
        this.drawnCount = 0;
        this._openedAt = 0;
        this._opening = null;
    }

    /** Resolves to the kind once the manifest (or the fallback) is in. Safe to call twice. */
    open() {
        if (!this._opening) this._opening = this._open();
        return this._opening;
    }

    async _open() {
        const { origin, mapId, fetchFn = globalThis.fetch, forceFlat } = this.opts;
        const manifest = forceFlat ? null : await loadManifest(origin, mapId, fetchFn);
        if (manifest) {
            if (this.opts.onEvent) this.opts.onEvent('map-manifest');
            const hash = manifest.inputHash;
            const loader = new TileLoader({
                load: httpTileLoad((t) => tileUrl(origin, mapId, t.lod, t.col, t.row, hash), fetchFn),
            });
            this._install('bake', manifest, loader);
            return 'bake';
        }
        const flat = await loadFlatMap(origin, mapId, fetchFn);
        if (!flat) { this.kind = 'none'; return 'none'; }
        if (this.opts.onEvent) this.opts.onEvent('map-manifest');
        this._install('flat', flat.manifest, new TileLoader({ load: flat.load, maxInFlight: 2 }));
        return 'flat';
    }

    _install(kind, manifest, loader) {
        if (this.map) this.map.reset();
        this.kind = kind;
        this.manifest = manifest;
        this.outerColor = manifest.outerColor;
        this.map = new BakedMap({ manifest, loader, uploader: this.opts.uploader, onEvent: this.opts.onEvent });
        this._openedAt = this.now();
    }

    /** One frame; returns the tiles to draw (coarse first) in `this.drawn[0 .. this.drawnCount)`. */
    update(view, need) {
        if (!this.map) { this.drawnCount = 0; return this.drawn; }
        this.drawn = this.map.update(view, need);
        this.drawnCount = this.map.drawnCount;
        if (this.kind === 'bake' && this.map.stats.uploads === 0 && this.now() - this._openedAt > GIVE_UP_MS && this.map.loader.stats.failures > 0) {
            this._giveUp();
        }
        return this.drawn;
    }

    _giveUp() {
        const why = this.map.loader.stats.lastError || 'no answer';
        console.error(`[map] no tile of ${this.opts.mapId} arrived (${why}): falling back to the flat map`);
        this.map.reset();
        this.map = null;
        this.kind = 'none';
        this._opening = loadFlatMap(this.opts.origin, this.opts.mapId, this.opts.fetchFn).then((flat) => {
            if (!flat) return 'none';
            this._install('flat', flat.manifest, new TileLoader({ load: flat.load, maxInFlight: 2 }));
            return 'flat';
        });
    }

    /** Drops every tile (context loss): they are requested again by the next `update`. */
    reset() {
        if (this.map) this.map.reset();
    }

    get stats() { return this.map ? this.map.stats : null; }
}
