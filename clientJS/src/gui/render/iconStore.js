// IconStore: the lazy loader of item icon images. An icon id (logic/itemIcons.js iconKey) is fetched from `/icons/items/<id>.png` the first time something asks for
// it, decoded, and registered with the renderer as frame `icon:<id>`; until then (and for good when the file is missing) the callers draw their own
// placeholder. One store per canvas, shared by the gui (ItemIcon widgets) and the world (loot tokens).
//
//   const icons = new IconStore({ renderer, origin, loadImage });     origin = config.staticBase ('' = same host)
//   icons.frameFor(key)      the registered frame id when the picture is ready, else null (and the load starts); '' key -> null
//   icons.bitmap(key)        the decoded image (ImageBitmap | canvas) of a ready icon, else null (the world composes its loot tokens from it)
//   icons.status(key)        'none' | 'loading' | 'ready' | 'missing'
//   icons.onLoaded(key, fn)  fn() once when `key` becomes ready; returns the unsubscribe function
//   icons.on('loaded', fn)   every icon that becomes ready: fn(key)
// At most `maxInFlight` fetches run at a time. A missing file (HTTP 404, a bad image) is remembered for the session; an icon dropped into shared/icons shows up
// after a reload. Nothing here draws.

import { Emitter } from '../../core/emitter.js';
import { assetUrl, fetchBitmap } from '../../net/assets.js';
import { iconPath } from '../../logic/itemIcons.js';
import { JobQueue } from '../../net/jobQueue.js';

export const ICON_MAX_IN_FLIGHT = 4;
export const iconFrameId = (key) => `icon:${key}`;

const NONE = 'none';
const LOADING = 'loading';
const READY = 'ready';
const MISSING = 'missing';

export class IconStore extends Emitter {
    /**
     * @param {object} o
     * @param {{registerTexture: Function}} o.renderer
     * @param {string} [o.origin]
     * @param {(url: string) => Promise<any>} [o.loadImage]
     */
    constructor({ renderer, origin = '', loadImage = fetchBitmap, maxInFlight = ICON_MAX_IN_FLIGHT }) {
        super();
        this.renderer = renderer;
        this.origin = origin;
        this._load = loadImage;
        this._jobs = new JobQueue({ maxInFlight });
        /** key -> { status, bitmap } */
        this._slots = new Map();
        this._waiters = new Map();
        this._disposed = false;
    }

    status(key) {
        const s = key ? this._slots.get(key) : null;
        return s ? s.status : NONE;
    }

    frameFor(key) {
        if (!key) return null;
        const s = this._slots.get(key);
        if (!s) {
            this._enqueue(key);
            return null;
        }
        return s.status === READY ? iconFrameId(key) : null;
    }

    bitmap(key) {
        const s = key ? this._slots.get(key) : null;
        return s && s.status === READY ? s.bitmap : null;
    }

    onLoaded(key, fn) {
        let list = this._waiters.get(key);
        if (!list) this._waiters.set(key, (list = []));
        list.push(fn);
        return () => {
            const l = this._waiters.get(key);
            if (!l) return;
            const i = l.indexOf(fn);
            if (i >= 0) l.splice(i, 1);
        };
    }

    _enqueue(key) {
        this._slots.set(key, { status: LOADING, bitmap: null });
        this._jobs.add(() => this._fetch(key));
    }

    async _fetch(key) {
        const slot = this._slots.get(key);
        try {
            const bitmap = await this._load(assetUrl(this.origin, iconPath(key)));
            if (this._disposed) return;
            this.renderer.registerTexture(iconFrameId(key), bitmap, { pivotX: 0, pivotY: 0, keepSource: true });
            slot.bitmap = bitmap;
            slot.status = READY;
        } catch {
            slot.status = MISSING;
            return;
        }
        this.emit('loaded', key);
        const waiting = this._waiters.get(key);
        if (waiting) {
            this._waiters.delete(key);
            for (const fn of waiting.slice()) fn();
        }
    }

    dispose() {
        this._disposed = true;
        this._jobs.dispose();
        this._waiters.clear();
    }
}
