class_name QuestIndicatorGlyphs
extends RefCounted
## Shared glyph+tier lookup for the server's QuestIndicator enum: the WoW-style "!"/"?" a quest-giving NPC shows in
## its "available to you right now" (gold) or "not yet" (gray) tier. Two renderers consume it: the NPC actor
## draws it above the nameplate, the gossip menu shows it beside a row. Both adapt `tier` to their own target.

const SELECTION_COLOR := Color("#ffe066")
const GRAY_COLOR := Color("#999999")

const GLYPHS := {
	"GoldExclamation": {"glyph": "!", "tier": "gold"},
	"GrayExclamation": {"glyph": "!", "tier": "gray"},
	"GoldQuestion": {"glyph": "?", "tier": "gold"},
	"GrayQuestion": {"glyph": "?", "tier": "gray"},
}


## { glyph, tier } for an indicator string, or {} for none/unknown.
static func lookup(indicator: Variant) -> Dictionary:
	if indicator == null:
		return {}
	return GLYPHS.get(String(indicator), {})


static func tier_color(tier: String) -> Color:
	return SELECTION_COLOR if tier == "gold" else GRAY_COLOR
