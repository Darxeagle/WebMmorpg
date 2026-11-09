// The uiScale rules (D12): CSS px per UI px. TWO scales exist since the portrait layout mode:
//
//   uiScaleFor(w, h)    = clamp(min(w / 560, h / 420), 0.4, 1.3)    the LANDSCAPE rule and the WORLD's scale (world/worldSpace.js, the DOM lobby): unchanged
//   guiScaleFor(w, h)   the scale the in-canvas gui is laid out at. UPRIGHT: the gui has a native 1080 x 1920 frame (= 360 x 640 UI px, 3 native px
//                       per UI px) scaled to FIT the window, min(w / 360, h / 640); the UI space grows beyond the frame along the other axis (a
//                       390 x 844 phone: 360 x 779 UI px). LANDSCAPE (owner 2026-11-08): a native 1920 x 1080 frame
//                       fitted into the window and shown at x1.5 (1.5 native px per UI px): 1.5 x min(w / 1920, h / 1080) (a 1920 x 1080 window: 1.5,
//                       a UI space of 1280 x 720; a phone held sideways, 844 x 390: 0.54). No size depends on the window but this one scale: everything is a fixed number of UI px.
//   isPortrait(w, h)    height >= 1.15 x width: the window is held upright. A pure function of the size, so a rotation or a resized window
//                       flips the layout live; near-square windows stay in the landscape layout.
//
// The world keeps the landscape scale (its zoom and the plates around the units do not change with the gui's layout mode).

export const UI_REF_W = 560;
export const UI_REF_H = 420;
export const UI_SCALE_MIN = 0.4;
export const UI_SCALE_MAX = 1.3;

/** The gui's native frame in native px (portrait 1080 x 1920) and how many native px one UI px is; the frame in UI px is 360 x 640. */
export const NATIVE_W = 1080;
export const NATIVE_H = 1920;
export const NATIVE_PER_UI = 3;
export const GUI_FRAME_W = NATIVE_W / NATIVE_PER_UI;
export const GUI_FRAME_H = NATIVE_H / NATIVE_PER_UI;
/** Height / width at and above which the layout is portrait. */
export const PORTRAIT_RATIO = 1.15;
/** The landscape frame in native px, and the zoom it is shown at (1.5 native px per UI px). */
export const LANDSCAPE_NATIVE_W = 1920;
export const LANDSCAPE_NATIVE_H = 1080;
export const LANDSCAPE_ZOOM = 1.5;

/** CSS px per UI px for a window of `cssW` x `cssH` CSS px; 1 for a size that is not a positive number. */
export function uiScaleFor(cssW, cssH) {
    const w = Number(cssW);
    const h = Number(cssH);
    if (!(w > 0) || !(h > 0)) return 1;
    return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.min(w / UI_REF_W, h / UI_REF_H)));
}

/** True when a window of `cssW` x `cssH` (or UI px: the ratio is the same) is held upright. */
export function isPortrait(cssW, cssH) {
    const w = Number(cssW);
    const h = Number(cssH);
    return w > 0 && h > 0 && h >= w * PORTRAIT_RATIO;
}

/** The in-canvas gui's scale for the window (see the header); 1 for a size that is not a positive number. */
export function guiScaleFor(cssW, cssH) {
    const w = Number(cssW);
    const h = Number(cssH);
    if (!(w > 0) || !(h > 0)) return 1;
    if (!isPortrait(w, h)) return LANDSCAPE_ZOOM * Math.min(w / LANDSCAPE_NATIVE_W, h / LANDSCAPE_NATIVE_H);
    return Math.min(w / GUI_FRAME_W, h / GUI_FRAME_H);
}
