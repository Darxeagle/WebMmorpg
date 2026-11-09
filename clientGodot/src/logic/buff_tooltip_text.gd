class_name BuffTooltipText
extends RefCounted
## Pure content for a buff hover tooltip (name + meta + depth-tagged effect lines), kept free of UI so it is
## unit-testable.

## A zone-managed buff (today: hazard_slow, applied while standing in a swamp-like slow zone) is given a
## many-hours "duration" server-side purely so the engine's own countdown outlasts any session; it is removed
## the instant the zone is left, not on a timer. Any remaining time above this threshold reads as "not a real
## countdown" and is hidden. Comfortably above any real skill buff (seconds to a couple of minutes) and below
## the server's own 24h sentinel.
const NO_REAL_EXPIRY_THRESHOLD_MS := 60.0 * 60.0 * 1000.0


## buff_id/stacks/applied_at/expires_at/power: this buff INSTANCE's live state (a BuffModel.list() entry).
## catalog_entry: the static per-buffId BuffCatalog entry ({name, tooltipLines}) or {} when unknown: falls back
## to the raw buffId as the name with no effect lines. status_label: SkillUiMath.status_effect_label, preferred
## over the catalog name because it says something about the actual mechanic.
## Returns { name, meta, lines: Array of { depth, text } }.
static func build(buff_id: String, stacks: int, applied_at: float, expires_at: float, server_now: float,
		catalog_entry: Dictionary, status_label: String, power: float = 1.0) -> Dictionary:
	var display_name := status_label
	if display_name == "":
		display_name = String(catalog_entry.get("name", ""))
	if display_name == "":
		display_name = buff_id

	var remaining := SkillUiMath.compute_buff_remaining(applied_at, expires_at, server_now)
	var show_remaining := not remaining.is_empty() and float(remaining["remaining_ms"]) < NO_REAL_EXPIRY_THRESHOLD_MS

	var meta_parts: Array = []
	if show_remaining:
		meta_parts.append("%ss" % Fmt.seconds(float(remaining["remaining_ms"])))
	if stacks > 1:
		meta_parts.append("%d stacks" % stacks)

	var lines: Array = []
	var catalog_lines: Variant = catalog_entry.get("tooltipLines")
	if catalog_lines is Array:
		lines.append_array(catalog_lines)
	# Slow's magnitude is resolved per application (it depends on which zones overlap), so it can't live in the
	# static catalog: synthesized from the live instance instead.
	if status_label == "Slowed" and power != 1.0:
		lines.append({"depth": 0, "text": "Movement speed: %s%d%%" % ["+" if power > 0.0 else "", int(roundf(power))]})

	return {"name": display_name, "meta": " · ".join(meta_parts), "lines": lines}
