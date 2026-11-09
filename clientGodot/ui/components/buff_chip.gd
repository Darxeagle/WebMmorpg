class_name BuffChip
extends PanelContainer
## One active buff: its name (or the friendly status label, "Rooted") over a depleting duration bar, with a hover
## tooltip. Status-tagged control effects (Root/Fear/Charging/Slow) get an icy-blue highlight instead of the gold chip.
## BuffChipRow builds these for both the player's own bar and the selected target's row, so the two look and behave
## identically by construction.

const COMPACT_WIDTH := 72.0
const NORMAL_WIDTH := 120.0

var buff_id: String = ""

var _entry: Dictionary = {}
var _catalog_entry: Dictionary = {}
var _status_label: String = ""
var _server_now: float = 0.0

@onready var _name: Label = %Name
@onready var _bar: ProgressBar = %Bar


## entry = a BuffModel.list() entry; catalog_entry = BuffCatalogModel.get_entry() ({} if unknown).
## `compact` is the small chip of the target panel; the player's own bar uses the roomier one.
func setup(entry: Dictionary, catalog_entry: Dictionary, compact: bool) -> void:
	if not is_node_ready():
		await ready
	_entry = entry
	_catalog_entry = catalog_entry
	buff_id = String(entry["buff_id"])
	_status_label = SkillUiMath.status_effect_label(String(entry.get("status_effect", "")))
	var is_control := _status_label != ""

	theme_type_variation = StringName(("BuffChipCompact" if compact else "BuffChip") + ("Control" if is_control else ""))
	_name.theme_type_variation = StringName(("BuffNameCompact" if compact else "BuffName") + ("Control" if is_control else ""))
	_bar.theme_type_variation = &"BuffBarControl" if is_control else &"BuffBar"
	_bar.custom_minimum_size.y = 3.0 if compact else 4.0
	custom_minimum_size.x = COMPACT_WIDTH if compact else NORMAL_WIDTH

	var display_name := _status_label if is_control else buff_id
	var stacks := int(entry.get("stacks", 1))
	_name.text = "%s x%d" % [display_name, stacks] if stacks > 1 else display_name
	tooltip_text = display_name
	tick(Clock.server_now_ms())


## Per-frame depletion of the duration bar (purely timestamp-driven, like every other timer in the client).
func tick(server_now: float) -> void:
	if _entry.is_empty():
		return
	_server_now = server_now
	var remaining := SkillUiMath.compute_buff_remaining(float(_entry["applied_at"]), float(_entry["expires_at"]), server_now)
	_bar.value = float(remaining["ratio"]) if not remaining.is_empty() else 0.0


# The content is a snapshot at hover time (only the tooltip's position follows the cursor), built from the live
# instance for remaining time/stacks and from the static catalog for the effect description.
func _make_custom_tooltip(_for_text: String) -> Object:
	var content := BuffTooltipText.build(buff_id, int(_entry.get("stacks", 1)), float(_entry.get("applied_at", 0)),
			float(_entry.get("expires_at", 0)), _server_now, _catalog_entry, _status_label, float(_entry.get("power", 1.0)))
	return TooltipBox.make(content)
