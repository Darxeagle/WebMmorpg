// Viewport bookkeeping (D1/D12): the UI scale, the HUD's virtual size and the safe-area variables. Pure math is
// exported separately from the DOM glue so it is unit-tested.
//
//   uiScale = clamp(min(W / 560, H / 420), 0.4, 1.3)   the landscape rule: the world's scale and the DOM variables below
//   guiScale / portrait   the in-canvas gui's scale: the native 1080 x 1920 frame fitted into the window (core/uiScale.js guiScaleFor); portrait = held upright
//   --ui-scale, --ui-w, --ui-h   on :root: the HUD is laid out in (W / uiScale) x (H / uiScale) UI px and scaled back
//   --tg-safe-top/right/bottom/left   on :root, from window.__tgSafeArea (CSS px); theme.css merges them with env()
//
// While a text field has the keyboard the layout height is frozen (the Godot shell did the same: a soft keyboard that
// shrinks the viewport must not re-layout the game).

import { safeInsets, headerBand } from '../net/telegramEnv.js';
import { uiScaleFor, guiScaleFor, isPortrait } from '../core/uiScale.js';

/** Below this many UI px of height the chat is dropped from the HUD (Godot: chat dropped when little height remains). */
export const SHORT_UI_HEIGHT = 520;
/** Below this many UI px the chat does not fit next to the on-screen stick (stick 200 + chat 150 + hotbar rows + top block). */
export const TIGHT_UI_HEIGHT = 660;

/** uiScale for a window of `width` x `height` CSS px: the one rule in core/uiScale.js (the world view uses it too). */
export const computeUiScale = uiScaleFor;

/**
 * The viewport numbers for a window size: { scale, uiW, uiH, short, tight, portrait, guiScale }. `scale` / `uiW` / `uiH` are the landscape rule (the
 * world's scale and the DOM variables); `guiScale` is what the in-canvas gui is laid out at (core/uiScale.js: the native 1080 x 1920 frame
 * fitted into the window; `portrait` = the window is held upright).
 */
export function computeViewport(width, height) {
    const scale = computeUiScale(width, height);
    const uiW = Math.round((width / scale) * 100) / 100;
    const uiH = Math.round((height / scale) * 100) / 100;
    return {
        scale: Math.round(scale * 10000) / 10000, uiW, uiH, short: uiH < SHORT_UI_HEIGHT, tight: uiH < TIGHT_UI_HEIGHT,
        portrait: isPortrait(width, height), guiScale: Math.round(guiScaleFor(width, height) * 10000) / 10000,
    };
}

function isTextField(el) {
    const tag = el && el.tagName ? String(el.tagName).toUpperCase() : '';
    return tag === 'INPUT' || tag === 'TEXTAREA';
}

/**
 * Keeps the CSS variables on `root` (document.documentElement) in step with the window and Telegram's safe area.
 * Returns { update, dispose, current(), subscribe(fn) -> off }. `onChange(viewport)` and the subscribers fire after every recompute
 * that changed something. The world view subscribes and pins its uiScale to `current().scale`, so a frozen height (soft keyboard)
 * freezes the HUD and the world alike.
 */
export function createViewport({ win = globalThis.window, doc = globalThis.document, root = doc && doc.documentElement, onChange } = {}) {
    let frozenHeight = null; // last height seen outside a text field
    let last = '';
    let current = computeViewport(1, 1);
    const offs = [];
    const subscribers = new Set();

    // The last height seen while no text field had the focus: while one has it, that is the height the layout keeps (a soft
    // keyboard may already have shrunk innerHeight by the time the focus event is handled).
    function measuredHeight() {
        const real = Number(win.innerHeight) || 0;
        if (isTextField(doc.activeElement) && frozenHeight !== null) return frozenHeight;
        if (!isTextField(doc.activeElement)) frozenHeight = real;
        return real;
    }

    function update() {
        const width = Number(win.innerWidth) || 0;
        const height = measuredHeight();
        const insets = safeInsets(win.__tgSafeArea);
        const vp = computeViewport(width, height);
        const band = headerBand(win);
        const key = [vp.scale, vp.guiScale, vp.portrait, vp.uiW, vp.uiH, insets.top, insets.right, insets.bottom, insets.left, band.top, band.height, band.left, band.right].join('|');
        if (key === last) return false;
        last = key;
        current = vp;
        const style = root.style;
        style.setProperty('--ui-scale', String(vp.scale));
        style.setProperty('--ui-w', `${vp.uiW}px`);
        style.setProperty('--ui-h', `${vp.uiH}px`);
        for (const side of ['top', 'right', 'bottom', 'left']) style.setProperty(`--tg-safe-${side}`, `${insets[side]}px`);
        if (onChange) onChange(vp);
        for (const fn of [...subscribers]) fn(vp);
        return true;
    }

    const listen = (target, name) => {
        if (!target || !target.addEventListener) return;
        // focusout fires before the next field takes the focus: look again a moment later so a field-to-field hop keeps the freeze.
        const fn = name === 'focusout' ? () => setTimeout(update, 60) : () => update();
        target.addEventListener(name, fn);
        offs.push(() => target.removeEventListener(name, fn));
    };
    listen(win, 'resize');
    listen(win, 'orientationchange');
    // Focus changes decide whether the height is frozen.
    listen(doc, 'focusin');
    listen(doc, 'focusout');
    // Telegram reports safe-area changes after the resize that caused them (the shell re-dispatches 'resize').
    update();

    return {
        update,
        current: () => current,
        subscribe(fn) {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
        },
        dispose() {
            for (const off of offs.splice(0)) off();
        },
    };
}
