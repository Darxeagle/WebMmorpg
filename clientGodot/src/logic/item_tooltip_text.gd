class_name ItemTooltipText
extends RefCounted
## Pure content for an equipped item's hover tooltip (name + price meta + stat/description lines), kept free of
## UI so it is unit-testable: a function builds the content, the TooltipBox component just renders it.
## An equipped Weapon/Armor slot has no other way to inspect its own stats/description: it isn't in the bag grid,
## so unlike an unequipped stack it can never be click-selected into the inventory's detail bar.


## Returns { name: String, meta: String, lines: Array of { depth: int, text: String } }.
static func build(item: Dictionary) -> Dictionary:
	if item.is_empty():
		return {"name": "", "meta": "", "lines": []}

	var lines: Array = []
	for text in StatsFormat.format_stats(item.get("itemStats")):
		lines.append({"depth": 0, "text": text})
	var description := String(item.get("description", "") if item.get("description") != null else "")
	if description != "":
		lines.append({"depth": 0, "text": description})

	var price := float(item.get("price", 0))
	return {
		"name": String(item.get("name", "")),
		"meta": "%s gold" % Fmt.num(price) if price > 0.0 else "",
		"lines": lines,
	}
