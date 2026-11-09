// Entry of the render chunk (Pixi lives behind this module): import it lazily, `const { createWorldRenderer } = await import('./render/index.js')`.
import { createPixiRenderer } from './pixiRenderer.js';

export { createDrawList, resetDrawList, Marker } from './drawlist.js';
export { WorldRenderer } from './worldRenderer.js';

/**
 * Creates the world renderer inside `opts.parent` (see WorldRenderer for the methods). Throws Error('WEBGL_UNAVAILABLE') without WebGL.
 * @param {{parent: HTMLElement, maxDpr?: number, countDraws?: boolean, fixedScale?: number}} opts
 * @returns {Promise<import('./pixiRenderer.js').PixiWorldRenderer>}
 */
export function createWorldRenderer(opts) {
    return createPixiRenderer(opts);
}
