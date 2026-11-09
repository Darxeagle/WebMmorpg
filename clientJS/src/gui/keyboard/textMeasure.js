// Text width in UI px for the keyboard / text field (caret placement, scrolling a long line). It measures with the SAME font the text cache
// rasterises with (render/textures.js _rasterise: size x quantised uiScale x resolution, GUI_FONT), so a caret lands where the glyphs end.
// Needs a 2D canvas; node tests call setMeasureOverride((text, style) => width) instead.

import { GUI_FONT } from '../../render/textures.js';
import { makeCanvas } from '../../core/canvas.js';
import { ctx } from '../core/context.js';

let override = null;
let mctx = null;
let lastFont = '';

/** Tests / hosts without a canvas: replace the measurer. Pass null to restore. */
export function setMeasureOverride(fn) {
    override = fn || null;
}

/** Width of `text` in UI px when drawn with the interned text `style` (theme.js textStyle) at the current gui scale. */
export function measureTextUi(text, style) {
    if (text === '') return 0;
    if (override) return override(text, style);
    if (!mctx) mctx = makeCanvas(1, 1).getContext('2d');
    const q = Math.max(0.05, Math.round(ctx.uiScale * 20) / 20);
    const res = ctx.resolution || 1;
    const sizeUi = style.size ?? 12;
    const px = Math.max(6, Math.round(sizeUi * q * res));
    const font = `${style.bold ? 'bold ' : ''}${px}px ${style.font || GUI_FONT}`;
    if (font !== lastFont) { mctx.font = font; lastFont = font; }
    return mctx.measureText(text).width / (q * res);
}

/** A `measure(str)` function bound to a style, for textView.js. */
export function measurer(style) {
    return (s) => measureTextUi(s, style);
}
