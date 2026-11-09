// Lazy art for NPCs and resource nodes: `/art-cache/<file>.png` links (root-relative, resolved against the static origin) fetched with a small
// budget, decoded, put into the renderer's runtime atlas, and combined with the baked halo blob into one composite per (art, colour).
// Port of the loading half of clientGodot/src/core/assets.gd and the halo rule of token_sizing.gd / billboard_body.gd:
//   - at most `maxInFlight` (3) fetches at a time; a failed fetch retries after 3 s, three times, then the token stays a disc;
//   - the sprite is drawn at its native size facing right; the halo is the blob stretched to max(blob, sprite + 2 * 4) per axis, centred on
//     the sprite, flattened to the hostility colour and drawn UNDER the sprite (renderer.compose); no blob = no halo.
import { computeHaloDrawSize } from '../logic/tokenSizing.js';
import { makeCanvas } from '../core/canvas.js';
import { assetUrl, fetchBitmap } from '../net/assets.js';
import { JobQueue } from '../net/jobQueue.js';

export const MAX_IN_FLIGHT = 3;
export const RETRY_MS = 3000;
export const MAX_TRIES = 3;
/** Composites (canvas work) made per frame; the rest wait a frame and show the bare sprite meanwhile. */
export const COMPOSE_PER_FRAME = 2;

const NONE = 0;
const LOADING = 1;
const READY = 2;
const RETRY = 3;
const FAILED = 4;

/** Slot status values (exported for tests). */
export const Status = Object.freeze({ NONE, LOADING, READY, RETRY, FAILED });

class Slot {
    constructor(url) {
        this.url = url;
        this.status = NONE;
        this.tries = 0;
        this.retryAt = 0;
        this.id = '';
        this.w = 0;
        this.h = 0;
        /** Raw bitmap kept until it is used (blobs wait for the sprite's size). */
        this.bitmap = null;
        this.isSprite = false;
    }
}

/** One piece of art: a sprite and an optional halo blob. */
export class ArtRec {
    constructor(link, blobLink) {
        this.link = link;
        this.blobLink = blobLink;
        this.sprite = null;
        this.blob = null;
        /** The blob stretched to its draw size, registered as a frame: id or ''. */
        this.blobFrame = '';
        /** colour -> composite frame id */
        this.halos = new Map();
    }

    get ready() { return this.sprite.status === READY; }
    get failed() { return this.sprite.status === FAILED; }
    get id() { return this.sprite.id; }
    get w() { return this.sprite.w; }
    get h() { return this.sprite.h; }
}

export class ArtStore {
    /**
     * @param {object} o
     * @param {{registerTexture: Function, compose: Function, unregister?: Function}} o.renderer
     * @param {string} o.origin static origin ('' = same host); a link that is already absolute is used as it is
     * @param {(url: string) => Promise<any>} [o.loadImage]
     * @param {() => number} [o.now]
     */
    constructor({ renderer, origin = '', loadImage = fetchBitmap, now = () => performance.now(), maxInFlight = MAX_IN_FLIGHT }) {
        this.renderer = renderer;
        this.origin = origin;
        this.loadImage = loadImage;
        this.now = now;
        this.jobs = new JobQueue({ maxInFlight });
        this.recs = new Map();
        this.slots = new Map();
        this.composed = 0;
        this.stats = { requests: 0, failures: 0, loaded: 0, maxInFlight: 0 };
    }

    _url(link) {
        return assetUrl(this.origin, link);
    }

    // A sprite and a blob are different roles even for the same URL (a sprite is packed into the atlas and its bitmap closed; a blob's bitmap is kept).
    _slot(link, isSprite) {
        const key = (isSprite ? 's|' : 'b|') + link;
        let s = this.slots.get(key);
        if (!s) {
            s = new Slot(this._url(link));
            s.isSprite = isSprite;
            this.slots.set(key, s);
        }
        return s;
    }

    /** Call once per frame before the views ask: resets the per-frame compose budget and re-queues due retries. */
    beginFrame() {
        this.composed = 0;
    }

    _ensure(slot) {
        if (slot.status === NONE || (slot.status === RETRY && this.now() >= slot.retryAt)) {
            slot.status = LOADING;
            this.jobs.add(() => {
                this.stats.requests++;
                if (this.jobs.inFlight > this.stats.maxInFlight) this.stats.maxInFlight = this.jobs.inFlight;
                return Promise.resolve().then(() => this.loadImage(slot.url)).then((bitmap) => this._loaded(slot, bitmap), (err) => this._failed(slot, err));
            });
        }
    }

    _loaded(slot, bitmap) {
        slot.w = bitmap.width;
        slot.h = bitmap.height;
        slot.status = READY;
        this.stats.loaded++;
        if (slot.isSprite) {
            slot.id = `art:${slot.url}`;
            this.renderer.registerTexture(slot.id, bitmap, { pivotX: slot.w / 2, pivotY: slot.h });
        } else {
            slot.bitmap = bitmap;
        }
    }

    _failed(slot, err) {
        slot.tries++;
        this.stats.failures++;
        if (slot.tries >= MAX_TRIES) {
            slot.status = FAILED;
            console.warn(`[art] giving up on ${slot.url}: ${err && err.message ? err.message : err}`);
        } else {
            slot.status = RETRY;
            slot.retryAt = this.now() + RETRY_MS;
        }
    }

    /**
     * The art for a sprite link (and its halo blob link). Safe to call every frame: the first call queues the downloads, later calls are a
     * lookup (a failed one is retried when due). Check `rec.ready` / `rec.failed`.
     */
    get(link, blobLink = '') {
        let rec = this.recs.get(link);
        if (!rec) {
            rec = new ArtRec(link, blobLink);
            rec.sprite = this._slot(link, true);
            if (blobLink) rec.blob = this._slot(blobLink, false);
            this.recs.set(link, rec);
        }
        this._ensure(rec.sprite);
        if (rec.blob) this._ensure(rec.blob);
        return rec;
    }

    /**
     * The id of the frame to draw for `rec` with a halo of colour `rgb`: the composite (halo under the sprite) when the blob is in and the
     * per-frame compose budget allows, else the bare sprite. Compose is the only canvas work done after loading.
     */
    haloFrame(rec, rgb) {
        const known = rec.halos.get(rgb);
        if (known) return known;
        if (!rec.blob || rec.blob.status !== READY || !rec.ready) return rec.sprite.id;
        if (this.composed >= COMPOSE_PER_FRAME) return rec.sprite.id;
        this.composed++;
        if (!rec.blobFrame) rec.blobFrame = this._registerBlob(rec);
        const id = `${rec.sprite.id}|${rgb.toString(16)}`;
        const made = this.renderer.compose(id, [{ id: rec.blobFrame, tint: rgb }, { id: rec.sprite.id }]);
        const result = made ? id : rec.sprite.id;
        rec.halos.set(rgb, result);
        return result;
    }

    // The blob stretched to its draw size (computeHaloDrawSize), its pivot placed so the blob's centre sits on the sprite's centre.
    _registerBlob(rec) {
        const blob = rec.blob;
        const draw = computeHaloDrawSize({ x: blob.w, y: blob.h }, { x: rec.w, y: rec.h });
        const dw = Math.max(1, Math.round(draw.x));
        const dh = Math.max(1, Math.round(draw.y));
        const c = makeCanvas(dw, dh);
        c.getContext('2d').drawImage(blob.bitmap, 0, 0, dw, dh);
        const id = `blob:${blob.url}@${dw}x${dh}`;
        // The sprite's centre is rec.h / 2 above the feet; the blob's centre must be there too.
        this.renderer.registerTexture(id, c, { pivotX: dw / 2, pivotY: dh / 2 + rec.h / 2, atlas: dw <= 400 && dh <= 400 });
        return id;
    }
}
