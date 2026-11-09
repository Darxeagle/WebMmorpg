// The Pixi side of the map: a TileUploader (decoded image -> Pixi texture, uploaded to the GPU NOW so the bitmap can be closed at once) and
// a pool of sprites that shows `MapSource.drawn`.
import { Container, Sprite, Texture, ImageSource, CanvasSource } from './pixiDeps.js';
import { TILE_PX } from '../bake/manifest.js';
import { UploadPolicy } from './uploadPolicy.js';

/** A canvas holding a copy of a bitmap (the fallback when a WebView cannot upload an ImageBitmap itself). */
function bitmapToCanvas(bitmap) {
    const c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no 2d context to copy a tile bitmap');
    ctx.drawImage(bitmap, 0, 0);
    return c;
}

export class TileUploader {
    /** @param {{texture: {initSource: (s: any) => void}, gl?: any}} glRenderer the Pixi WebGLRenderer (`gl` is the raw context) */
    constructor(glRenderer) {
        this.renderer = glRenderer;
        this.tileBytes = 0;
        this.policy = new UploadPolicy();
    }

    /** The first pending GL error code (0 = none); drains the queue. Never throws. */
    _glError() {
        try {
            const g = this.renderer.gl;
            if (!g || typeof g.getError !== 'function') return 0;
            let first = 0;
            for (let i = 0; i < 8; i++) {
                const e = g.getError();
                if (!e) break;
                if (!first) first = e;
            }
            return first;
        } catch {
            return 0;
        }
    }

    _makeSource(image, asBitmap) {
        const opts = { resource: image, scaleMode: 'linear', addressMode: 'clamp-to-edge', autoGenerateMipmaps: false, autoGarbageCollect: false };
        return asBitmap ? new ImageSource(opts) : new CanvasSource(opts);
    }

    upload(image, info) {
        const isBitmap = typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap;
        const policy = this.policy;
        const check = policy.shouldCheck();
        let kind = isBitmap && !policy.wantsCanvas(true) ? 'bitmap' : 'canvas';
        let resource = kind === 'canvas' && isBitmap ? bitmapToCanvas(image) : image;
        if (check) this._glError(); // drop stale errors so what follows belongs to this upload
        let source = this._makeSource(resource, kind === 'bitmap');
        // One explicit GL upload per tile, here (the caller allows one per frame); afterwards the CPU copy is not needed.
        this.renderer.texture.initSource(source);
        if (check) {
            const verdict = policy.result(kind, this._glError());
            if (verdict === 'retry-canvas') {
                try { source.destroy(); } catch { /* the failed source is dropped anyway */ }
                kind = 'canvas';
                resource = bitmapToCanvas(image);
                source = this._makeSource(resource, false);
                this.renderer.texture.initSource(source);
                policy.result('canvas', this._glError());
            }
        }
        if (isBitmap) image.close();
        const bytes = source.pixelWidth * source.pixelHeight * 4;
        this.tileBytes += bytes;
        return { handle: new Texture({ source }), bytes };
    }

    release(handle) {
        this.tileBytes -= handle.source.pixelWidth * handle.source.pixelHeight * 4;
        handle.destroy(true);
    }
}

export class TileLayer {
    constructor() {
        this.container = new Container();
        this._pool = [];
        this._shown = 0;
    }

    /** Positions one sprite per drawn tile (world coordinates; the container carries the camera transform). */
    sync(drawn, count) {
        const pool = this._pool;
        for (let i = 0; i < count; i++) {
            let sp = pool[i];
            if (!sp) {
                sp = pool[i] = new Sprite();
                this.container.addChild(sp);
            }
            const t = drawn[i];
            sp.texture = t.handle;
            sp.position.set(t.x, t.y);
            const k = t.size / TILE_PX;
            sp.scale.set(k, k);
            sp.visible = true;
        }
        for (let i = count; i < this._shown; i++) pool[i].visible = false;
        this._shown = count;
    }
}
