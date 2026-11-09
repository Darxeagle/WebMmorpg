// The gui theme: the palette of ui/theme.css as 0xRRGGBB numbers (same token names, camelCase), alpha values of the translucent tokens,
// metrics (tap target, hotbar slot) and the panel / text style tables. Pure data + tiny helpers, no Pixi.
//
//   palette.gold, palette.panelHud ...   0xRRGGBB;  alpha.panelHud ...  the token's alpha (1 when absent: use `alphaOf(name)`)
//   metrics                              sizes in UI px (tap / slot are the touch target and the hotbar slot)
//   panelStyles[name]                    { fill, fillAlpha, border, borderWidth, radius, shadow: {blur, dy, alpha} | null }
//   textStyle({ size, color, bold, stroke, align })   an INTERNED style object (same fields -> same object), the key of the text cache

import { CATEGORY_COLOR, PLACEHOLDER_TILE } from '../../logic/itemIcons.js';
import { ctx } from './context.js';

export const palette = Object.freeze({
    paper: 0xd9b774,
    panelHud: 0x14120e,
    panelHudDim: 0x14120e,
    panelLog: 0x14120e,
    panelWindow: 0x161411,
    border: 0x6b5a34,
    borderDim: 0x4a3f2a,
    borderFaint: 0x3a3222,
    borderHover: 0x8a7541,
    gold: 0xd4b96a,
    goldHot: 0xffe066,
    text: 0xe8e2d0,
    textStrong: 0xf0e9d5,
    textHud: 0xe8d9a8,
    textHover: 0xfff2c8,
    textDim: 0xb7ac8f,
    textMuted: 0x8f8567,
    textFaint: 0x6b6250,
    tipLine: 0xcfc7ab,
    tipMeta: 0xa89a6f,
    tipBullet: 0x6b5a34,
    btn: 0x2b2618,
    btnHover: 0x3a3320,
    btnPressed: 0x1d1911,
    dangerBorder: 0x7a3535,
    dangerText: 0xe8a8a8,
    dangerHoverText: 0xffd0d0,
    dangerHoverBg: 0x3a2c20,
    dangerHoverBorder: 0xa04545,
    error: 0xe07070,
    banner: 0x7a1f1f,
    toastBg: 0x7a1f1f,
    toastBorder: 0xa84a4a,
    toastText: 0xffdada,
    inputBg: 0x17140f,
    inputPlaceholder: 0x7a6f56,
    hp: 0x5ec95e,
    hpMid: 0xe0c040,
    hpLow: 0xd24f4f,
    mp: 0x4d94ff,
    exp: 0xb98cff,
    questFill: 0xaf9553,
    cooldown: 0x000000,
    controlFxText: 0xbfe0ff,
    cell: 0xffffff,
    cellSel: 0xd4ba6b,
    autoOn: 0x604e1c,
    scrim: 0x000000,
    black: 0x000000,
    white: 0xffffff,
});

/** Alpha of the translucent tokens (theme.css rgba values). */
export const alpha = Object.freeze({
    panelHud: 0.85,
    panelHudDim: 0.55,
    panelLog: 0.65,
    toastBg: 0.9,
    cooldown: 0.65,
    cell: 0.03,
    cellSel: 0.1,
    autoOn: 0.96,
    scrim: 0.65,
});

export function alphaOf(name) {
    return alpha[name] === undefined ? 1 : alpha[name];
}

export const metrics = Object.freeze({
    /** Touch target (a button, a field, a key) and hotbar slot side, UI px. */
    tap: 40,
    slot: 48,
    /** Font sizes in UI px (theme.css: 13 body, 12 small, 10 extra small). */
    fs: 13,
    fsSm: 12,
    fsXs: 10,
    fsLg: 14,
    fsTitle: 18,
    /** Tap-vs-drag slop in CSS px. */
    tapSlopCss: 10,
    /** The gap between HUD blocks (theme.css .hud padding / gap). */
    pad: 12,
    gap: 8,
    gapSm: 4,
});

/** The touch-target side in UI px (a constant: the gui is only ever scaled as a whole). */
export function tapSize() {
    return metrics.tap;
}

/** The hotbar slot side in UI px (a constant). */
export function slotSize() {
    return metrics.slot;
}

/** The panel style name of a category's placeholder tile ('weapon' -> 'iconWeapon'). */
export function placeholderStyleName(category) {
    return `icon${category.charAt(0).toUpperCase()}${category.slice(1)}`;
}

/** One panel style per item category: a faint tint and a border in the category colour (logic/itemIcons.js PLACEHOLDER_TILE). */
function placeholderPanelStyles() {
    const styles = {};
    for (const [cat, color] of Object.entries(CATEGORY_COLOR)) {
        styles[placeholderStyleName(cat)] = { fill: color, fillAlpha: PLACEHOLDER_TILE.fillAlpha, border: color, borderWidth: PLACEHOLDER_TILE.borderWidth, radius: 5, shadow: null };
    }
    return styles;
}

/**
 * Panel looks (theme.css .panel / .panel.translucent / .btn / .tooltip / .slot / .toast). `fill` and `border` are 0xRRGGBB.
 * `shadow` is a drop shadow {blur, dy, alpha} drawn into the 9-slice texture's margin.
 */
/** The border of a cell that holds an item picture (UI px); the picture is inset by it (windows/inventory.js). */
export const ITEM_CELL_BORDER = 3;

export const panelStyles = Object.freeze({
    window: { fill: palette.panelWindow, fillAlpha: 1, border: palette.border, borderWidth: 1, radius: 6, shadow: { blur: 18, dy: 6, alpha: 0.5 } },
    hud: { fill: palette.panelHud, fillAlpha: alpha.panelHud, border: palette.borderDim, borderWidth: 1, radius: 4, shadow: null },
    hudDim: { fill: palette.panelHud, fillAlpha: alpha.panelHudDim, border: 0, borderWidth: 0, radius: 4, shadow: null },
    hudGlass: { fill: palette.panelHud, fillAlpha: 0.22, border: 0, borderWidth: 0, radius: 8, shadow: null },
    // The tracker row of a new auto quest (hud/autoQuestRows.js): hudDim / hudGlass with a bright gold edge (a halo breathes around it).
    hudNew: { fill: palette.panelHud, fillAlpha: alpha.panelHud, border: palette.goldHot, borderWidth: 2, radius: 4, shadow: null },
    hudNewGlass: { fill: palette.panelHud, fillAlpha: 0.4, border: palette.goldHot, borderWidth: 1, radius: 8, shadow: null },
    log: { fill: palette.panelHud, fillAlpha: alpha.panelLog, border: 0, borderWidth: 0, radius: 4, shadow: null },
    btn: { fill: palette.btn, fillAlpha: 1, border: palette.border, borderWidth: 1, radius: 3, shadow: null },
    btnHover: { fill: palette.btnHover, fillAlpha: 1, border: palette.border, borderWidth: 1, radius: 3, shadow: null },
    btnPressed: { fill: palette.btnPressed, fillAlpha: 1, border: palette.gold, borderWidth: 1, radius: 3, shadow: null },
    btnLit: { fill: palette.autoOn, fillAlpha: alpha.autoOn, border: palette.gold, borderWidth: 2, radius: 3, shadow: null },
    btnPrimary: { fill: palette.btn, fillAlpha: 1, border: palette.gold, borderWidth: 1, radius: 3, shadow: null },
    btnDanger: { fill: palette.btn, fillAlpha: 1, border: palette.dangerBorder, borderWidth: 1, radius: 3, shadow: null },
    slot: { fill: palette.panelHud, fillAlpha: alpha.panelHud, border: palette.borderDim, borderWidth: 1, radius: 4, shadow: null },
    slotArmed: { fill: palette.panelHud, fillAlpha: alpha.panelHud, border: palette.goldHot, borderWidth: 2, radius: 4, shadow: { blur: 6, dy: 0, alpha: 0.7, color: palette.goldHot } },
    tooltip: { fill: palette.panelWindow, fillAlpha: 1, border: palette.border, borderWidth: 1, radius: 4, shadow: null },
    toast: { fill: palette.toastBg, fillAlpha: alpha.toastBg, border: palette.toastBorder, borderWidth: 1, radius: 4, shadow: null },
    cell: { fill: palette.cell, fillAlpha: alpha.cell, border: palette.borderFaint, borderWidth: 1, radius: 6, shadow: null },
    cellSel: { fill: palette.cellSel, fillAlpha: alpha.cellSel, border: palette.gold, borderWidth: 2, radius: 6, shadow: null },
    // A cell that holds an item picture: a thick border (ITEM_CELL_BORDER px) the picture sits inside of; the selected one is gold.
    itemCell: { fill: palette.cell, fillAlpha: alpha.cell, border: palette.borderDim, borderWidth: ITEM_CELL_BORDER, radius: 6, shadow: null },
    itemCellSel: { fill: palette.cellSel, fillAlpha: alpha.cellSel, border: palette.gold, borderWidth: ITEM_CELL_BORDER, radius: 6, shadow: null },
    field: { fill: palette.inputBg, fillAlpha: 1, border: palette.borderDim, borderWidth: 1, radius: 3, shadow: null },
    coin: { fill: palette.gold, fillAlpha: 1, border: 0x8a6d20, borderWidth: 2, radius: 8, shadow: null },
    // The tile an item icon sits on while its picture is missing or loading (render/itemIcon.js): iconWeapon / iconArmor / ... one per category.
    ...placeholderPanelStyles(),
    // The portrait HUD's rounded strips (the look of Telegram's own header buttons): the status strip, the round icon buttons, the chat bar.
    pillSm: { fill: palette.panelHud, fillAlpha: 0.78, border: palette.borderDim, borderWidth: 1, radius: 12, shadow: null },
    pill: { fill: palette.panelHud, fillAlpha: 0.78, border: palette.borderDim, borderWidth: 1, radius: 16, shadow: null },
    pillHover: { fill: palette.btnHover, fillAlpha: 0.9, border: palette.border, borderWidth: 1, radius: 16, shadow: null },
    pillPressed: { fill: palette.btnPressed, fillAlpha: 0.95, border: palette.gold, borderWidth: 1, radius: 16, shadow: null },
    pillSend: { fill: palette.gold, fillAlpha: 1, border: 0, borderWidth: 0, radius: 18, shadow: null },
    pillSendPressed: { fill: palette.goldHot, fillAlpha: 1, border: 0, borderWidth: 0, radius: 18, shadow: null },
    pillLit: { fill: palette.autoOn, fillAlpha: alpha.autoOn, border: palette.gold, borderWidth: 2, radius: 16, shadow: null },
    pillField: { fill: palette.panelHud, fillAlpha: 0.82, border: palette.borderDim, borderWidth: 1, radius: 18, shadow: null },
    pillFieldFocus: { fill: palette.panelHud, fillAlpha: 0.92, border: palette.gold, borderWidth: 1, radius: 18, shadow: null },
    // One floating chat message (the feed above the stick) and the history sheet shown while typing.
    chatBubble: { fill: palette.panelHud, fillAlpha: 0.6, border: 0, borderWidth: 0, radius: 9, shadow: null },
    fieldFocus: { fill: palette.inputBg, fillAlpha: 1, border: palette.gold, borderWidth: 1, radius: 3, shadow: null },
});

const interned = new Map();

/**
 * An interned text style: the same fields always give the SAME frozen object, which is what the text cache keys on.
 * Fields: size (UI px, default 13), color (0xRRGGBB, default palette.textHud), bold, stroke (0xRRGGBB | undefined), align, lineHeight, font.
 */
export function textStyle(o = {}) {
    const st = {
        size: o.size ?? metrics.fs,
        color: o.color ?? palette.textHud,
        bold: Boolean(o.bold),
        stroke: o.stroke,
        align: o.align || 'left',
        lineHeight: o.lineHeight ?? 1.2,
        font: o.font,
    };
    const key = [st.size, st.color, st.bold ? 1 : 0, st.stroke === undefined ? '-' : st.stroke, st.align, st.lineHeight, st.font || ''].join('|');
    let hit = interned.get(key);
    if (!hit) {
        hit = Object.freeze(st);
        interned.set(key, hit);
    }
    return hit;
}

/** Ready-made text styles for the common roles (theme.css: body 13, small 12, extra small 10). */
export const texts = Object.freeze({
    body: textStyle({ size: metrics.fs, color: palette.textHud }),
    bodyStrong: textStyle({ size: metrics.fs, color: palette.textStrong, bold: true }),
    small: textStyle({ size: metrics.fsSm, color: palette.textDim }),
    xs: textStyle({ size: metrics.fsXs, color: palette.textDim }),
    gold: textStyle({ size: metrics.fs, color: palette.gold, bold: true }),
    goldHot: textStyle({ size: metrics.fs, color: palette.goldHot, bold: true }),
    title: textStyle({ size: metrics.fsTitle, color: palette.gold, bold: true }),
    button: textStyle({ size: metrics.fsLg, color: palette.textHud, align: 'center' }),
    bar: textStyle({ size: metrics.fsXs + 1, color: palette.white, bold: false, stroke: palette.black }),
    plate: textStyle({ size: metrics.fsSm, color: palette.white, bold: true, stroke: palette.black }),
});
