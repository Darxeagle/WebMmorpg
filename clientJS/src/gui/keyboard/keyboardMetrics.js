// Pure sizing of the on-screen keyboard (UI px). The keyboard docks at the bottom of the safe rect; its keys are >= 40 UI px tall when the
// screen allows it and shrink (down to a floor) on short screens so that the game stays visible above it.
//
//   keyboardMetrics({ safeW, safeH, preview })  ->  { width, height, headerH, keysH, gap, padding, keyH, shrunk }
//     width     min(safe width, MAX_WIDTH) - a desktop window does not get a 1900 px wide keyboard
//     headerH   the thin preview row on top (text of the edited field with its caret)
//     keysH     the key area under it; keyH the resulting height of one key row of the 5-row letter pages
//     height    headerH + keysH; the symbol pages (4 rows) use the same box, their keys are just taller

import { LAYOUTS, preferredHeight } from './layouts.js';
import { metrics } from '../core/theme.js';

/** The keyboard is at most this wide (UI px): a desktop window does not get a 1900 px wide keyboard. */
export const MAX_WIDTH = 590;
/** Wanted key height (UI px): the gui's touch target. */
export const KEY_H = metrics.tap;
/** Keys never get smaller than this (a short landscape window), even if the keyboard then covers more of the screen. */
export const KEY_FLOOR = 28;
/** The preview row on top and the gap / padding of the key grid (UI px). */
export const HEADER_H = 32;
export const KEY_GAP = 3;
/** The keyboard may take this share of the safe height before the keys start to shrink. */
export const MAX_HEIGHT_SHARE = 0.62;

export function keyboardMetrics({ safeW, safeH, preview = true }) {
    const width = Math.max(0, Math.min(safeW, MAX_WIDTH));
    const gap = KEY_GAP;
    const padding = gap;
    const headerH = preview ? HEADER_H : 0; // preview false: the field shows its own text, no echo row
    const rows = LAYOUTS.en.rows.length;
    const wanted = preferredHeight(LAYOUTS.en, { gap, padding, minKeyHeight: KEY_H });
    const floor = preferredHeight(LAYOUTS.en, { gap, padding, minKeyHeight: KEY_FLOOR });
    const room = safeH * MAX_HEIGHT_SHARE - headerH;
    const keysH = Math.round(Math.max(floor, Math.min(wanted, room)));
    const keyH = (keysH - 2 * padding - gap * (rows - 1)) / rows;
    return { width: Math.round(width), height: headerH + keysH, headerH, keysH, gap, padding, keyH, shrunk: keysH < Math.round(wanted) };
}
