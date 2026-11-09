// The decision half of the tile uploader (render/tileLayer.js), kept free of Pixi and GL so it is unit-tested.
//
// A texImage2D() of an ImageBitmap that a WebView cannot handle does not throw: it raises a GL error and leaves a black / empty texture. So the
// uploader asks gl.getError() after an upload (a GPU round trip, hence only for the first `checks` uploads and again whenever errors were
// seen) and, when an ImageBitmap upload failed, repeats it through a 2D canvas and keeps using canvases from then on.

export const GL_ERRORS = Object.freeze({
    0x0500: 'INVALID_ENUM', 0x0501: 'INVALID_VALUE', 0x0502: 'INVALID_OPERATION', 0x0505: 'OUT_OF_MEMORY', 0x0506: 'INVALID_FRAMEBUFFER_OPERATION', 0x9242: 'CONTEXT_LOST_WEBGL',
});

export function glErrorName(code) {
    return GL_ERRORS[code] || `0x${Number(code).toString(16)}`;
}

export class UploadPolicy {
    /** @param {{checks?: number}} [opts] checks: how many uploads are verified with getError() while all of them succeed */
    constructor(opts = {}) {
        this.checks = opts.checks ?? 16;
        this.seen = 0;
        /** true after an ImageBitmap upload failed: every later tile goes through a canvas. */
        this.canvasOnly = false;
        this.stats = { bitmap: 0, canvas: 0, glErrors: 0, lastGlError: '', retriedViaCanvas: 0 };
    }

    /** Whether the next upload should be followed by a getError() check. */
    shouldCheck() {
        return this.canvasOnly || this.stats.glErrors > 0 || this.seen < this.checks;
    }

    /** Whether an incoming ImageBitmap should be turned into a canvas before the upload. */
    wantsCanvas(isBitmap) {
        return isBitmap && this.canvasOnly;
    }

    /**
     * Feeds the result of one upload. `kind` 'bitmap' | 'canvas', `err` the first GL error code (0 = none). Returns 'ok', or 'retry-canvas'
     * when the same image should be uploaded again through a canvas (only after a bitmap failed).
     */
    result(kind, err) {
        this.seen++;
        if (!err) {
            this.stats[kind]++;
            return 'ok';
        }
        this.stats.glErrors++;
        this.stats.lastGlError = `${glErrorName(err)} on ${kind} upload`;
        if (kind === 'bitmap') {
            this.stats.retriedViaCanvas++;
            this.canvasOnly = true;
            return 'retry-canvas';
        }
        return 'ok';
    }
}
