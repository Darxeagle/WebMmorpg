// The one place that creates a scratch canvas (OffscreenCanvas where it exists, else a detached <canvas>), so a future context option
// or fallback fix applies to the atlas, the procedural textures, the art compositing and the flat map alike.

export function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
}
