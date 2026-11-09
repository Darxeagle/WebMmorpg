// Decoding an image Blob with a fallback. `createImageBitmap(blob)` is the fast path (off the main thread), but some Android WebViews lack it,
// reject WebP blobs, or throw for reasons nobody can see on a phone. The fallback draws the blob through an <img> element onto a canvas, which
// every WebView can do; the canvas is a valid texture source for the renderer (the tile uploader and the texture registry accept canvases).
//
//   decodeBlob(blob)                     -> ImageBitmap | HTMLCanvasElement   (the global environment)
//   decodeBlob(blob, env)                env = { createImageBitmap, createObjectURL, revokeObjectURL, newImage, newCanvas } (all injectable)
//   decodeStats                          { bitmap, fallback, failed, lastError } for the debug panel

export const decodeStats = { bitmap: 0, fallback: 0, failed: 0, lastError: '' };

function errText(e) {
    return e && e.message ? `${e.name || 'Error'}: ${e.message}` : String(e);
}

/** The browser environment (resolved lazily, so a test without a DOM can still import this module). */
export function defaultEnv() {
    const g = globalThis;
    return {
        createImageBitmap: typeof g.createImageBitmap === 'function' ? (b) => g.createImageBitmap(b) : null,
        createObjectURL: (b) => g.URL.createObjectURL(b),
        revokeObjectURL: (u) => g.URL.revokeObjectURL(u),
        newImage: () => new g.Image(),
        newCanvas: (w, h) => {
            const c = g.document.createElement('canvas');
            c.width = w;
            c.height = h;
            return c;
        },
    };
}

/** Loads `blob` into an <img> and paints it on a canvas of its natural size. */
export function decodeViaImage(blob, env) {
    return new Promise((resolve, reject) => {
        let url = '';
        try {
            url = env.createObjectURL(blob);
            const img = env.newImage();
            const done = () => { try { env.revokeObjectURL(url); } catch { /* ignore */ } };
            img.onload = () => {
                done();
                try {
                    const w = img.naturalWidth || img.width;
                    const h = img.naturalHeight || img.height;
                    if (!(w > 0) || !(h > 0)) throw new Error('decoded image has no size');
                    const canvas = env.newCanvas(w, h);
                    const ctx = canvas.getContext('2d');
                    if (!ctx) throw new Error('no 2d context for the fallback decode');
                    ctx.drawImage(img, 0, 0);
                    resolve(canvas);
                } catch (e) {
                    reject(e);
                }
            };
            img.onerror = () => { done(); reject(new Error('<img> could not decode the image')); };
            img.src = url;
        } catch (e) {
            try { if (url) env.revokeObjectURL(url); } catch { /* ignore */ }
            reject(e);
        }
    });
}

/**
 * Decodes an image Blob. Tries createImageBitmap first; when it is missing or throws, decodes through <img> + canvas. A failure of both
 * rejects with the ORIGINAL error text plus the fallback's.
 */
export async function decodeBlob(blob, env = defaultEnv()) {
    let first = null;
    if (env.createImageBitmap) {
        try {
            const bmp = await env.createImageBitmap(blob);
            decodeStats.bitmap++;
            return bmp;
        } catch (e) {
            first = e;
        }
    }
    try {
        const canvas = await decodeViaImage(blob, env);
        decodeStats.fallback++;
        if (first) decodeStats.lastError = `createImageBitmap failed (${errText(first)}); used <img>`;
        return canvas;
    } catch (e) {
        decodeStats.failed++;
        const msg = first ? `createImageBitmap: ${errText(first)}; <img>: ${errText(e)}` : `no createImageBitmap; <img>: ${errText(e)}`;
        decodeStats.lastError = msg;
        throw new Error(msg);
    }
}
