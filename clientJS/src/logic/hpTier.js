// The HP bar colour rule, in ONE place: the target frame's bar (DOM, ui/components/statBar.js) and the plate bar over the same
// monster in the world (world/drawListBuilder.js) change colour at the same HP. The DOM side paints the tier with the CSS variables
// --hp / --hp-mid / --hp-low (ui/theme.css), which hold the same three colours as the HP_COLOR_* integers below.

/** At or below this share of max HP the bar is "mid" (yellow); strictly above it, "full" (green). */
export const HP_MID_RATIO = 0.5;
/** At or below this share of max HP the bar is "low" (red). */
export const HP_LOW_RATIO = 0.2;

export const HP_COLOR_FULL = 0x5ec95e;
export const HP_COLOR_MID = 0xe0c040;
export const HP_COLOR_LOW = 0xd24f4f;

/** 'full' | 'mid' | 'low' for an HP ratio in 0..1. */
export function hpTier(ratio) {
    return ratio > HP_MID_RATIO ? 'full' : ratio > HP_LOW_RATIO ? 'mid' : 'low';
}

/** The 0xRRGGBB colour of an HP ratio's tier. */
export function hpColor(ratio) {
    return ratio > HP_MID_RATIO ? HP_COLOR_FULL : ratio > HP_LOW_RATIO ? HP_COLOR_MID : HP_COLOR_LOW;
}
