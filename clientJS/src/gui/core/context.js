// The gui's shared services, set by createGui() (core/gui.js) and read by the widgets: one canvas = one gui, so a module singleton keeps widget
// constructors small (`new Label({ text })` needs no gui argument). Tests fill it with fakes.
//
//   ctx.gui        the Gui (null before createGui)
//   ctx.renderer   the world renderer (renderer.gui is the Pixi root, renderer.registry the texture registry)
//   ctx.registry   the TextureRegistry: acquireText / releaseText for Label, frame() for Icon, '$white' for Rect
//   ctx.panels     the panel texture cache (render/panelTextures.js)
//   ctx.icons      the IconStore (render/iconStore.js) that loads item icon images, null in tests that draw no items
//   ctx.uiScale    CSS px per UI px right now; ctx.resolution the render resolution (device px per CSS px)

export const ctx = {
    gui: null,
    renderer: null,
    registry: null,
    panels: null,
    icons: null,
    uiScale: 1,
    /** The window is held upright (gui.resize sets it from core/uiScale.js isPortrait): tapSize() and the portrait layouts read it. */
    portrait: false,
    resolution: 1,
    /** Bumped each time the gui scale / resolution / text cache changed and the tree was rescaled; a widget out of the tree misses it and catches up on attach. */
    rescaleEpoch: 0,
    /** Milliseconds clock for widgets that need "now" (taps, toasts); createGui keeps the default. */
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
};

/** Resets the singleton (tests, Gui.dispose). */
export function resetContext() {
    ctx.gui = null;
    ctx.renderer = null;
    ctx.registry = null;
    ctx.panels = null;
    ctx.icons = null;
    ctx.uiScale = 1;
    ctx.portrait = false;
    ctx.resolution = 1;
    ctx.rescaleEpoch = 0;
}
