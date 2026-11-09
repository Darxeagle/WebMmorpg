// The WorldRenderer interface (documentation + a base class). Game code talks to THIS, never to Pixi; the implementation lives in
// pixiRenderer.js and is created by `createWorldRenderer` (index.js). A different backend only has to honour the same methods.
//
// Lifecycle:   const r = await createWorldRenderer({ parent });  await r.setMap('hearthfield', { origin: '' });
//              r.registerTexture(...);  every frame:  r.render(drawList);  finally r.dispose();
//
// Coordinates: draw lists use WORLD px (+y down); the camera inside the list maps them to CSS px (see world/worldSpace.js). `r.width` /
// `r.height` are the CSS size of the viewport: feed them to Camera.resize().

export class WorldRenderer {
    /** CSS px size of the viewport (updates with the parent element). */
    get width() { throw new Error('not implemented'); }
    get height() { throw new Error('not implemented'); }
    /** The canvas element (owned by the renderer; put input listeners on the parent, not on it). */
    get canvas() { throw new Error('not implemented'); }

    /**
     * Opens a map's ground: the bake when it exists and works, else the flat fallback drawn from client.json.
     * @param {string} mapId
     * @param {{origin?: string, forceFlat?: boolean}} [opts] origin = static host ('' = same host)
     * @returns {Promise<'bake'|'flat'|'none'>}
     */
    setMap(mapId, opts) { throw new Error('not implemented'); }

    /** Registers one image as sprite frame `id` (see TextureRegistry.registerTexture). */
    registerTexture(id, source, opts) { throw new Error('not implemented'); }
    /** Registers a sheet and its frames [{id, x, y, w, h, pivotX?, pivotY?}]. */
    registerSheet(sheetId, source, frames) { throw new Error('not implemented'); }
    unregister(id) { throw new Error('not implemented'); }
    has(id) { throw new Error('not implemented'); }
    /** The id of `baseId` flattened to colour `rgb` (cached): a halo / silhouette. */
    tinted(baseId, rgb) { throw new Error('not implemented'); }
    /** Composites frames (pivots aligned) into a new frame `id`: [{id, tint?, alpha?}]. */
    compose(id, layers) { throw new Error('not implemented'); }

    /** Draws one frame from a DrawList (drawlist.js). Cheap to call every rAF; returns false while the GL context is lost. */
    render(drawList) { throw new Error('not implemented'); }

    /** Counters: see PixiWorldRenderer.stats(). */
    stats() { throw new Error('not implemented'); }

    /** The in-canvas gui root (a Pixi Container drawn after everything else, in UI px; see the "gui seam" comment in pixiRenderer.js). */
    get gui() { throw new Error('not implemented'); }
    /** { uiW, uiH, scale, safe: {l, t, r, b} in UI px }, one shared object updated in place. */
    guiSize() { throw new Error('not implemented'); }
    /** Pins the gui scale (0 = uiScaleFor(w, h)) and the safe-area insets {l, t, r, b} in CSS px. */
    setGuiMetrics(uiScale, safe) { throw new Error('not implemented'); }
    /** The gui changed: draw it even when the world does not render (renderGui()). */
    markGuiDirty() { throw new Error('not implemented'); }
    renderGui() { throw new Error('not implemented'); }
    /** true = stop submitting frames (render() returns false, the canvas stays as it is); false = resume. */
    setPaused(on) { throw new Error('not implemented'); }
    get paused() { throw new Error('not implemented'); }

    /** Subscribe: 'resize' (w, h; also fired when the render resolution changes), 'predraw' (just before each draw, after the frame's passes), 'contextlost', 'contextrestored'. Returns an unsubscribe function. */
    on(event, fn) { throw new Error('not implemented'); }

    dispose() { throw new Error('not implemented'); }
}
