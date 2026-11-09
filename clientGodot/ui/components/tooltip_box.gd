class_name TooltipBox
extends VBoxContainer
## Body of every hover tooltip in the game: a gold name, a dim meta line, a separator and depth-bulleted lines.
## One component for skills, buffs, equipped items and NPC info (the web client had four hand-copied DOM versions).
##
## It is shown by Godot's own tooltip system, which positions it next to the cursor, flips it at screen edges
## and frees it on mouse-leave (replacing tooltipPosition.js): a control sets `tooltip_text` and returns
## TooltipBox.make(content) from `_make_custom_tooltip`.
##
## content = { name: String, meta: String, lines: Array of { depth: int, text: String }, bullets?: bool }
## Scene placeholders stay visible until content is supplied, so the component looks right in the editor / UI sheet.

const SCENE := preload("res://ui/components/tooltip_box.tscn")
const MAX_WIDTH := 280.0
const MIN_WIDTH := 120.0
const BULLETS := ["•", "◦", "▸"]
const INDENT_PX := 12.0
const BULLET_COLUMN_PX := 13.0

var _content: Dictionary = {}

@onready var _name: Label = %Name
@onready var _meta: Label = %Meta
@onready var _sep: HSeparator = %Sep
@onready var _lines: VBoxContainer = %Lines


static func make(content: Dictionary) -> TooltipBox:
	var box: TooltipBox = SCENE.instantiate()
	box.set_content(content)
	return box


func set_content(content: Dictionary) -> void:
	_content = content
	if is_node_ready():
		_apply()


func _ready() -> void:
	if not _content.is_empty():
		_apply()


func _apply() -> void:
	_name.text = String(_content.get("name", ""))
	var meta := String(_content.get("meta", ""))
	_meta.text = meta
	_meta.visible = meta != ""
	var lines: Array = _content.get("lines", [])
	_sep.visible = not lines.is_empty()

	for child in _lines.get_children():
		_lines.remove_child(child)
		child.queue_free()

	var bullets: bool = _content.get("bullets", true)
	var widest := _text_width(_name, _name.text)
	if meta != "":
		widest = maxf(widest, _text_width(_meta, meta))

	for line in lines:
		var depth: int = clampi(int(line.get("depth", 0)), 0, BULLETS.size() - 1)
		var text := String(line.get("text", ""))
		var indent := depth * INDENT_PX if bullets else 0.0
		var row := HBoxContainer.new()
		row.mouse_filter = Control.MOUSE_FILTER_IGNORE
		row.add_theme_constant_override("separation", 0)

		var spacer := Control.new()
		spacer.custom_minimum_size = Vector2(indent, 0)
		spacer.mouse_filter = Control.MOUSE_FILTER_IGNORE
		row.add_child(spacer)

		if bullets:
			var bullet := Label.new()
			bullet.theme_type_variation = &"TooltipBullet"
			bullet.text = BULLETS[depth]
			bullet.custom_minimum_size = Vector2(BULLET_COLUMN_PX, 0)
			bullet.mouse_filter = Control.MOUSE_FILTER_IGNORE
			row.add_child(bullet)

		var label := Label.new()
		label.theme_type_variation = &"TooltipLine"
		label.text = text
		label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		label.mouse_filter = Control.MOUSE_FILTER_IGNORE
		row.add_child(label)
		_lines.add_child(row)

		widest = maxf(widest, indent + (BULLET_COLUMN_PX if bullets else 0.0) + _text_width(label, text))

	# Wrapping labels need a definite width: measure the content, clamp to the same 120..280 band the web tooltip used.
	custom_minimum_size.x = clampf(widest + 2.0, MIN_WIDTH, MAX_WIDTH)
	reset_size()


func _text_width(label: Label, text: String) -> float:
	var font := label.get_theme_font("font")
	var size := label.get_theme_font_size("font_size")
	return font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x
