class_name StatsFormat
extends RefCounted
## Renders a wire-protocol `stats` object (every BattleSystem Stats field, camelCased) as human-readable lines,
## e.g. ["Attack Damage: +20", "Attack Speed: -15%"]. Zero/missing fields are skipped so an item with one
## authored stat doesn't show a wall of "+0" lines. AttackSpeed is the one percentage-style field (an additive
## attacks/sec bonus, e.g. +0.3 shown as "+30%").

const STAT_FIELDS := [
	{"key": "attackDamage", "label": "Attack Damage"},
	{"key": "abilityPower", "label": "Ability Power"},
	{"key": "armor", "label": "Armor"},
	{"key": "magicResist", "label": "Magic Resist"},
	{"key": "attackSpeed", "label": "Attack Speed", "percent": true},
	{"key": "health", "label": "Health"},
	{"key": "moveSpeedBonus", "label": "Movement Speed"},
	{"key": "attackRating", "label": "Attack Rating"},
	{"key": "defenceRating", "label": "Defence Rating"},
	{"key": "dodgeRating", "label": "Dodge"},
	{"key": "accuracyRating", "label": "Accuracy"},
	{"key": "blockingRating", "label": "Block"},
	{"key": "penetrationRating", "label": "Penetration"},
]


static func format_stats(stats: Variant) -> Array:
	var lines: Array = []
	if not stats is Dictionary:
		return lines
	for field in STAT_FIELDS:
		var value: float = float(stats.get(field["key"], 0.0))
		if value == 0.0:
			continue
		var sign_str := "+" if value > 0.0 else ""
		var percent: bool = field.get("percent", false)
		var shown: String = str(int(roundf(value * 100.0))) if percent else Fmt.num(_round_clean(value))
		lines.append("%s: %s%s%s" % [field["label"], sign_str, shown, "%" if percent else ""])
	return lines


## Stats arrive as floats summed server-side; round away binary-float noise (4.999999 -> 5) while still allowing
## genuine fractions (2.5) to show as-is.
static func _round_clean(n: float) -> float:
	return roundf(n * 100.0) / 100.0
