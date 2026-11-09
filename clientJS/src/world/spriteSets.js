// Loads animated sprite sets (set.json + atlas PNGs) from the static host and registers their cells with the renderer. The player set
// (`/sprites/warlord/`) loads once, after the first frame; NPC sets are attached by art link through `/sprites/index.json`
// ({"format":1,"sets":{"<imageLink>":"/sprites/<id>/set.json"}}, currently empty). Port of the set half of clientGodot/src/core/assets.gd.
import { parseSpriteSet } from './spriteSetDef.js';
import { assetUrl, fetchBitmap, fetchJson } from '../net/assets.js';
import { gradeBitmap, gradeKey, hasNeutralGrade, isValidSetId } from './spriteLook.js';

export const PLAYER_SET_ID = 'warlord';
export const INDEX_PATH = '/sprites/index.json';

/** A parsed set whose sheets are registered: `frameId(sheet, col, row)` is the id of one cell. */
export class SetRuntime {
    constructor(def) {
        this.def = def;
        /** per sheet: ids indexed by row * columns + col */
        this.ids = def.sheets.map((s, i) => new Array(def.columns(i) * def.rows()).fill(''));
        this.ready = false;
    }

    frameId(sheet, col, row) {
        return this.ids[sheet][row * this.def.columns(sheet) + col];
    }
}

/** Registers every cell of `def` as its own frame (pivot = the set's pivot) from the decoded sheet bitmaps. `variant` (a graded copy, SpriteLook gradeKey) keeps its frame ids apart from the plain set's. */
export function registerSet(renderer, def, bitmaps, variant = '') {
    const rt = new SetRuntime(def);
    def.sheets.forEach((sheet, si) => {
        const cols = def.columns(si);
        const frames = [];
        for (let row = 0; row < def.rows(); row++) {
            for (let col = 0; col < cols; col++) {
                const id = `set:${def.id}${variant}:${si}:${col}:${row}`;
                rt.ids[si][row * cols + col] = id;
                frames.push({ id, x: col * def.cellW, y: row * def.cellH, w: def.cellW, h: def.cellH, pivotX: def.pivotX, pivotY: def.pivotY });
            }
        }
        renderer.registerSheet(`set:${def.id}${variant}:${si}`, bitmaps[si], frames);
    });
    rt.ready = true;
    return rt;
}

export class SpriteSets {
    /**
     * @param {{registerSheet: Function}} renderer
     * @param {string} origin static origin
     * @param {{fetchFn?: Function, loadImage?: Function, log?: Console, makeCanvas?: Function}} [o] makeCanvas(w, h): where a graded copy of a sheet is drawn (tests)
     */
    constructor(renderer, origin, { fetchFn = (...a) => globalThis.fetch(...a), loadImage, log = console, makeCanvas } = {}) {
        this.renderer = renderer;
        this.origin = origin;
        this.fetchFn = fetchFn;
        this.loadImage = loadImage || ((url) => fetchBitmap(url, fetchFn));
        this.log = log;
        this.makeCanvas = makeCanvas;
        /** The set every player wears, or null while it loads / failed / is invalid (players then keep the fallback disc). */
        this.player = null;
        this._playerStarted = false;
        this._index = null; // null = not asked, 'loading', or {link: path}
        this._byPath = new Map(); // set.json path -> SetRuntime | 'loading' | null (rejected)
        this._byLink = new Map(); // art link -> SetRuntime | null
        this._byId = new Map(); // set id + gradeKey -> SetRuntime | 'loading' | null (rejected)
    }

    /** `look` (SpriteLook) grades the sheets once, as a copy, when its colours are not neutral. */
    async _loadSet(path, look = null) {
        const url = assetUrl(this.origin, path);
        const json = await fetchJson(url, this.fetchFn);
        const base = url.slice(0, url.lastIndexOf('/') + 1);
        const { def, errors } = parseSpriteSet(json, base);
        if (!def) {
            this.log.warn(`[sprites] ${path} ignored: ${errors.join('; ')}`);
            return null;
        }
        const bitmaps = await Promise.all(def.sheets.map((s) => this.loadImage(s.url)));
        for (let i = 0; i < bitmaps.length; i++) {
            if (bitmaps[i].width !== def.sheets[i].w || bitmaps[i].height !== def.sheets[i].h) {
                this.log.warn(`[sprites] ${path}: sheet ${i} is ${bitmaps[i].width}x${bitmaps[i].height}, set.json says ${def.sheets[i].w}x${def.sheets[i].h}`);
                return null;
            }
        }
        if (!hasNeutralGrade(look)) return registerSet(this.renderer, def, bitmaps.map((b) => gradeBitmap(b, look, this.makeCanvas)), gradeKey(look));
        return registerSet(this.renderer, def, bitmaps);
    }

    /** Starts the player set once (call it after the first frame). Resolves when it is in or has failed. */
    async loadPlayerSet(id = PLAYER_SET_ID) {
        if (this._playerStarted) return this.player;
        this._playerStarted = true;
        try {
            this.player = await this._loadSet(`/sprites/${id}/set.json`);
        } catch (e) {
            this.log.warn(`[sprites] player set ${id} not available: ${e && e.message ? e.message : e}`);
            this.player = null;
        }
        return this.player;
    }

    /** The set replacing the art at `link`, or null (none, loading or invalid). Polled every frame by NPC views: cheap after the first call. */
    forLink(link) {
        if (this._byLink.has(link)) return this._byLink.get(link);
        if (this._index === null) {
            this._index = 'loading';
            this._loadIndex();
            return null;
        }
        if (this._index === 'loading') return null;
        const path = this._index[link];
        if (!path) {
            this._byLink.set(link, null);
            return null;
        }
        const known = this._byPath.get(path);
        if (known === undefined) {
            this._byPath.set(path, 'loading');
            this._loadSet(path).then((rt) => { this._byPath.set(path, rt); }, (e) => {
                this.log.warn(`[sprites] ${path} failed: ${e && e.message ? e.message : e}`);
                this._byPath.set(path, null);
            });
            return null;
        }
        if (known === 'loading') return null;
        this._byLink.set(link, known);
        return known;
    }

    /**
     * The set `id` (NpcSpawn `sprite.set`: /sprites/<id>/set.json, no index) as an NPC with `look` draws it, or null (loading, unknown, invalid). One runtime per set and colour
     * grade: two wolves with the same colours share it, the scale needs none. Polled every frame by NPC views: a Map lookup after the first call.
     */
    forId(id, look = null) {
        const key = id + gradeKey(look);
        const known = this._byId.get(key);
        if (known !== undefined) return known === 'loading' ? null : known;
        if (!isValidSetId(id)) {
            this._byId.set(key, null);
            return null;
        }
        this._byId.set(key, 'loading');
        const path = `/sprites/${id}/set.json`;
        this._loadSet(path, look).then((rt) => { this._byId.set(key, rt); }, (e) => {
            this.log.warn(`[sprites] ${path} failed: ${e && e.message ? e.message : e}`);
            this._byId.set(key, null);
        });
        return null;
    }

    async _loadIndex() {
        try {
            const json = await fetchJson(assetUrl(this.origin, INDEX_PATH), this.fetchFn);
            this._index = json && json.sets && typeof json.sets === 'object' ? json.sets : {};
        } catch {
            this._index = {};
        }
    }
}
