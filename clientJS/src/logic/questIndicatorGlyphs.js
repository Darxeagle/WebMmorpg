// Shared glyph + tier lookup for the server's QuestIndicator enum: the WoW-style "!" / "?" a quest-giving NPC shows in
// its "available to you right now" (gold) or "not yet" (gray) tier. Two renderers consume it: the NPC actor draws it
// above the nameplate, the gossip menu shows it beside a row. Port of quest_indicator_glyphs.gd.

export const SELECTION_COLOR = '#ffe066';
export const GRAY_COLOR = '#999999';

export const QUEST_INDICATOR_GLYPHS = Object.freeze({
    GoldExclamation: Object.freeze({ glyph: '!', tier: 'gold' }),
    GrayExclamation: Object.freeze({ glyph: '!', tier: 'gray' }),
    GoldQuestion: Object.freeze({ glyph: '?', tier: 'gold' }),
    GrayQuestion: Object.freeze({ glyph: '?', tier: 'gray' }),
});

/** `{ glyph, tier }` for an indicator string, or null for none / unknown. */
export function lookupGlyph(indicator) {
    if (indicator == null) return null;
    return Object.hasOwn(QUEST_INDICATOR_GLYPHS, indicator) ? QUEST_INDICATOR_GLYPHS[indicator] : null;
}

/** CSS colour of a tier. */
export function tierColor(tier) {
    return tier === 'gold' ? SELECTION_COLOR : GRAY_COLOR;
}
