class_name BuffChipRow
extends FlowContainer
## A list of BuffChips driven by one BuffModel: the player's own buff bar (a vertical stack) and the selected
## target's row (a wrapping row of compact chips) are both just this, pointed at different models.

const CHIP_SCENE := preload("res://ui/components/buff_chip.tscn")

## The smaller chip used under the target panel.
@export var compact: bool = false

var _buffs: BuffModel = null
var _catalog: BuffCatalogModel = null
var _chips: Array[BuffChip] = []


func _ready() -> void:
	# Samples authored in the scene are for the editor / UI sheet only.
	for child in get_children():
		child.queue_free()


## Follow `buffs` (null = nothing). Re-renders now and on every change.
func set_source(buffs: BuffModel, catalog: BuffCatalogModel) -> void:
	if _buffs != null and _buffs.changed.is_connected(_rebuild):
		_buffs.changed.disconnect(_rebuild)
	_buffs = buffs
	_catalog = catalog
	if _buffs != null:
		_buffs.changed.connect(_rebuild)
	_rebuild()


func _rebuild() -> void:
	for chip in _chips:
		remove_child(chip)
		chip.queue_free()
	_chips.clear()
	if _buffs == null:
		return
	for entry in _buffs.list():
		var chip: BuffChip = CHIP_SCENE.instantiate()
		add_child(chip)
		var catalog_entry: Dictionary = _catalog.get_entry(String(entry["buff_id"])) if _catalog != null else {}
		chip.setup(entry, catalog_entry, compact)
		_chips.append(chip)


func _process(_delta: float) -> void:
	if _chips.is_empty():
		return
	var now := Clock.server_now_ms()
	for chip in _chips:
		chip.tick(now)
