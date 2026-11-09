// A tiny LRU of canvas-drawn textures for gui pieces that paint themselves in one go (the keyboard's key pages, the stick's base and knob).
// The caller names a texture by a string key that includes everything that changes its pixels (page, size, scale), supplies the canvas size in UI px
// and a draw function; a hit costs nothing, a miss paints once. Textures carry source.resolution = canvas px per UI px so a sprite is sized in UI px.

import { makeCanvas } from '../../core/canvas.js';
import { Texture, CanvasSource } from '../../render/pixiDeps.js';

const MAX_TEXTURES = 4;

const defaultTexture = (canvas, resolution) => new Texture({ source: new CanvasSource({ resource: canvas, resolution, autoGarbageCollect: false }) });

/** Options for tests: canvasFn(w, h) and textureFn(canvas, resolution) can be replaced; `max` is the number of textures kept. */
export function createCanvasPainter({ canvasFn = makeCanvas, textureFn = defaultTexture, max = MAX_TEXTURES } = {}) {
    const cache = new Map();
    return {
        /** The texture for `key`, painted by draw(ctx2d) on a canvas of w x h UI px at `resolution` canvas px per UI px. */
        get(key, w, h, resolution, draw) {
            let tex = cache.get(key);
            if (tex) {
                cache.delete(key);
                cache.set(key, tex);
                return tex;
            }
            const canvas = canvasFn(Math.max(1, Math.round(w * resolution)), Math.max(1, Math.round(h * resolution)));
            // Texture first, drawing second (see TextureRegistry._rasterise: a fractional resolution makes Pixi re-assign canvas.width).
            tex = textureFn(canvas, resolution);
            draw(canvas.getContext('2d'));
            cache.set(key, tex);
            while (cache.size > max) {
                const oldest = cache.keys().next().value;
                cache.get(oldest).destroy(true);
                cache.delete(oldest);
            }
            return tex;
        },
        clear() {
            for (const t of cache.values()) t.destroy(true);
            cache.clear();
        },
        get size() { return cache.size; },
    };
}

