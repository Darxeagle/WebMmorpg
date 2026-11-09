// Draws all keys of one keyboard page into a 2D context in ONE go (the keyboard is a single sprite: ~40 keys cost one draw call, and the
// texture is re-drawn only when the page or the shift / caps state changes). Pure drawing code: it takes any CanvasRenderingContext2D-like
// object, so tests can record its calls. Icons (shift, backspace, enter, close) are vector paths: system fonts do not all have those glyphs.

import { palette } from '../core/theme.js';
import { GUI_FONT } from '../../render/textures.js';
import { rgbToCss } from '../../core/color.js';
import { keyLabel, isLetterLayout } from './layouts.js';

/** The look of a key: 'char' (letters, digits), 'special' (shift, backspace, lang, sym, close), 'lit' (shift / caps active), 'primary' (enter), 'space'. */
export function keyRole(key, state) {
    switch (key.type) {
        case 'char': return 'char';
        case 'space': return 'space';
        case 'enter': return 'primary';
        case 'shift': return isLetterLayout(state.layout) && (state.shift || state.caps) ? 'lit' : 'special';
        default: return 'special';
    }
}

const FILL = { char: 0x2b2618, space: 0x2b2618, special: 0x1b1811, lit: 0x604e1c, primary: 0x2b2618 };
const BORDER = { char: 0x5a4b2c, space: 0x5a4b2c, special: 0x4a3f2a, lit: palette.gold, primary: palette.gold };

function roundRect(g, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    g.beginPath();
    g.moveTo(x + rr, y);
    g.lineTo(x + w - rr, y);
    g.arcTo(x + w, y, x + w, y + rr, rr);
    g.lineTo(x + w, y + h - rr);
    g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    g.lineTo(x + rr, y + h);
    g.arcTo(x, y + h, x, y + h - rr, rr);
    g.lineTo(x, y + rr);
    g.arcTo(x, y, x + rr, y, rr);
    g.closePath();
}

function strokeIcon(g, type, cx, cy, s, state, color) {
    g.strokeStyle = rgbToCss(color);
    g.fillStyle = rgbToCss(color);
    g.lineWidth = Math.max(1.5, s * 0.16);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.beginPath();
    if (type === 'shift') {
        g.moveTo(cx, cy - s);
        g.lineTo(cx + s * 0.95, cy);
        g.lineTo(cx + s * 0.4, cy);
        g.lineTo(cx + s * 0.4, cy + s * 0.8);
        g.lineTo(cx - s * 0.4, cy + s * 0.8);
        g.lineTo(cx - s * 0.4, cy);
        g.lineTo(cx - s * 0.95, cy);
        g.closePath();
        if (state.shift || state.caps) g.fill(); else g.stroke();
        if (state.caps) {
            g.beginPath();
            g.moveTo(cx - s * 0.4, cy + s * 1.15);
            g.lineTo(cx + s * 0.4, cy + s * 1.15);
            g.stroke();
        }
    } else if (type === 'backspace') {
        g.moveTo(cx - s * 1.05, cy);
        g.lineTo(cx - s * 0.45, cy - s * 0.72);
        g.lineTo(cx + s * 1.0, cy - s * 0.72);
        g.lineTo(cx + s * 1.0, cy + s * 0.72);
        g.lineTo(cx - s * 0.45, cy + s * 0.72);
        g.closePath();
        g.stroke();
        g.beginPath();
        g.moveTo(cx - s * 0.05, cy - s * 0.3);
        g.lineTo(cx + s * 0.6, cy + s * 0.3);
        g.moveTo(cx + s * 0.6, cy - s * 0.3);
        g.lineTo(cx - s * 0.05, cy + s * 0.3);
        g.stroke();
    } else if (type === 'enter') {
        g.moveTo(cx + s * 0.9, cy - s * 0.7);
        g.lineTo(cx + s * 0.9, cy + s * 0.1);
        g.lineTo(cx - s * 0.8, cy + s * 0.1);
        g.stroke();
        g.beginPath();
        g.moveTo(cx - s * 0.2, cy - s * 0.5);
        g.lineTo(cx - s * 0.85, cy + s * 0.1);
        g.lineTo(cx - s * 0.2, cy + s * 0.7);
        g.stroke();
    } else if (type === 'close') {
        g.moveTo(cx - s * 0.9, cy - s * 0.35);
        g.lineTo(cx, cy + s * 0.45);
        g.lineTo(cx + s * 0.9, cy - s * 0.35);
        g.stroke();
    }
}

const ICON_TYPES = new Set(['shift', 'backspace', 'enter', 'close']);

/** Label font size in UI px for a key of height `h`: single glyphs are big, words ('space', '?123') smaller. */
export function labelSize(label, h) {
    const base = Math.min(h * 0.46, 26);
    return Array.from(label).length > 1 ? Math.max(11, base * 0.72) : base;
}

/**
 * @param {CanvasRenderingContext2D} g
 * @param {{key: object, x: number, y: number, w: number, h: number}[]} rects  layoutRects() of the page, in UI px
 * @param {{layout: string, shift: boolean, caps: boolean}} state
 * @param {{width: number, height: number, scale: number}} o   scale = canvas px per UI px
 */
export function paintKeys(g, rects, state, o) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, Math.ceil(o.width * o.scale), Math.ceil(o.height * o.scale));
    g.setTransform(o.scale, 0, 0, o.scale, 0, 0);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const r of rects) {
        const role = keyRole(r.key, state);
        const radius = Math.min(6, r.h * 0.18);
        roundRect(g, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, radius);
        g.fillStyle = rgbToCss(FILL[role]);
        g.fill();
        g.lineWidth = role === 'lit' || role === 'primary' ? 1.5 : 1;
        g.strokeStyle = rgbToCss(BORDER[role]);
        g.stroke();
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        // On the symbol pages the shift slot is a page toggle with a text label ('=\<' / '?123'), not the arrow.
        const toggle = r.key.type === 'shift' && !isLetterLayout(state.layout);
        if (ICON_TYPES.has(r.key.type) && !toggle) {
            const s = Math.min(r.h * 0.26, r.w * 0.3, 14);
            strokeIcon(g, r.key.type, cx, cy, s, state, role === 'lit' ? palette.goldHot : palette.textHud);
            continue;
        }
        const label = keyLabel(r.key, state);
        const size = labelSize(label, r.h);
        g.font = `${Math.round(size)}px ${GUI_FONT}`;
        g.fillStyle = rgbToCss(role === 'special' ? palette.textDim : palette.textHud);
        g.fillText(label, cx, cy + size * 0.04);
        if (r.key.alt) {
            // The long-press alternate as a small hint in the top-right corner.
            const hint = labelSize(label, r.h) * 0.5;
            g.font = `${Math.round(hint)}px ${GUI_FONT}`;
            g.fillStyle = rgbToCss(palette.textDim);
            g.fillText(keyLabel(r.key.alt, state), r.x + r.w - hint * 0.65, r.y + hint * 0.75);
        }
    }
}
