extends SceneTree
## One-shot generator for res://ui/theme/game_theme.tres (the palette of client/src/style.css as a Godot Theme).
##
##   godot --headless --path clientGodot --script res://tools/build_theme.gd
##
## The generated .tres is the source of truth afterwards: tweak it in the editor (Theme editor / the UI sheet
## scene) rather than re-running this, which would overwrite hand edits.

const OUT := "res://ui/theme/game_theme.tres"

# --- palette (client/src/style.css) ---
const C_TEXT := Color("#e8e2d0")
const C_TEXT_BRIGHT := Color("#f0e9d5")
const C_TEXT_GOLDISH := Color("#e8d9a8")
const C_TEXT_MUTED := Color("#b7ac8f")
const C_TEXT_DIM := Color("#8f8567")
const C_TEXT_SOFT := Color("#cfc7ab")
const C_GOLD := Color("#d4b96a")
const C_GOLD_BRIGHT := Color("#ffe066")
const C_BORDER := Color("#6b5a34")
const C_BORDER_DIM := Color("#4a3f2a")
const C_BORDER_FAINT := Color("#3a3222")
const C_BORDER_HOVER := Color("#8a7541")
const C_PANEL := Color("#161411")
const C_HUD := Color(20 / 255.0, 18 / 255.0, 14 / 255.0, 0.85)
const C_ERROR := Color("#e07070")
const C_BLUE := Color("#4d94ff")

var theme := Theme.new()
var font_regular: SystemFont
var font_bold: FontVariation
var font_italic: FontVariation


func _init() -> void:
	font_regular = SystemFont.new()
	font_regular.font_names = PackedStringArray(["Trebuchet MS", "Segoe UI", "sans-serif"])
	font_regular.antialiasing = TextServer.FONT_ANTIALIASING_GRAY

	font_bold = FontVariation.new()
	font_bold.base_font = font_regular
	font_bold.variation_embolden = 0.55

	font_italic = FontVariation.new()
	font_italic.base_font = font_regular
	font_italic.variation_transform = Transform2D(Vector2(1, 0), Vector2(0.2, 1), Vector2.ZERO)

	theme.default_font = font_regular
	theme.default_font_size = 13

	_labels()
	_buttons()
	_inputs()
	_panels()
	_bars()
	_misc()

	var err := ResourceSaver.save(theme, OUT)
	if err != OK:
		push_error("build_theme: could not save %s (%s)" % [OUT, error_string(err)])
		quit(1)
		return
	print("build_theme: wrote %s" % OUT)
	quit(0)


# --- helpers ---------------------------------------------------------------------------------------------------

func _box(bg: Color, border: Color = Color(0, 0, 0, 0), border_w: int = 0, radius: int = 0, margin_h: float = 0.0,
		margin_v: float = 0.0) -> StyleBoxFlat:
	var sb := StyleBoxFlat.new()
	sb.bg_color = bg
	sb.border_color = border
	sb.set_border_width_all(border_w)
	sb.set_corner_radius_all(radius)
	sb.content_margin_left = margin_h
	sb.content_margin_right = margin_h
	sb.content_margin_top = margin_v
	sb.content_margin_bottom = margin_v
	sb.anti_aliasing = true
	return sb


func _shadow(sb: StyleBoxFlat, color: Color, size: int, offset: Vector2 = Vector2.ZERO) -> StyleBoxFlat:
	sb.shadow_color = color
	sb.shadow_size = size
	sb.shadow_offset = offset
	return sb


func _variation(variation: String, base: String) -> void:
	theme.set_type_variation(variation, base)


func _label_variation(name: String, color: Color, size: int = 0, font: Font = null) -> void:
	_variation(name, "Label")
	theme.set_color("font_color", name, color)
	if size > 0:
		theme.set_font_size("font_size", name, size)
	if font != null:
		theme.set_font("font", name, font)


func _button_style_set(type: String, normal: StyleBoxFlat, hover: StyleBoxFlat, pressed: StyleBoxFlat,
		disabled: StyleBoxFlat, font_color: Color, hover_color: Color, size: int) -> void:
	theme.set_stylebox("normal", type, normal)
	theme.set_stylebox("hover", type, hover)
	theme.set_stylebox("pressed", type, pressed)
	theme.set_stylebox("hover_pressed", type, pressed)
	theme.set_stylebox("disabled", type, disabled)
	theme.set_stylebox("focus", type, StyleBoxEmpty.new())
	theme.set_color("font_color", type, font_color)
	theme.set_color("font_hover_color", type, hover_color)
	theme.set_color("font_pressed_color", type, hover_color)
	theme.set_color("font_hover_pressed_color", type, hover_color)
	theme.set_color("font_focus_color", type, font_color)
	theme.set_color("font_disabled_color", type, Color(font_color, 0.4))
	theme.set_font_size("font_size", type, size)


# --- labels ----------------------------------------------------------------------------------------------------

func _labels() -> void:
	theme.set_color("font_color", "Label", C_TEXT)
	_label_variation("TitleLabel", C_GOLD, 24, font_bold)
	_label_variation("ModalTitle", C_GOLD, 19, font_bold)
	_label_variation("SubHeader", Color("#a89a6f"), 12)
	_label_variation("ErrorLabel", C_ERROR, 12)
	_label_variation("HintLabel", C_TEXT_DIM, 12)
	_label_variation("MutedLabel", C_TEXT_MUTED, 12)
	_label_variation("DimLabel", C_TEXT_DIM, 12)
	_label_variation("GoldLabel", C_GOLD, 12)
	_label_variation("GoldBoldLabel", C_GOLD, 13, font_bold)
	_label_variation("FieldLabel", C_TEXT_MUTED, 12)
	_label_variation("HudText", C_TEXT_GOLDISH, 10)
	_label_variation("HudName", C_TEXT_GOLDISH, 13)
	_label_variation("LevelLabel", C_GOLD_BRIGHT, 13, font_bold)
	_label_variation("ItalicNote", C_TEXT_MUTED, 12, font_italic)
	_label_variation("QuestFlavor", C_TEXT_SOFT, 14, font_italic)
	_label_variation("ItemName", C_TEXT_BRIGHT, 14)
	_label_variation("ItemDetailName", C_TEXT_BRIGHT, 14)
	_label_variation("CardName", C_TEXT_BRIGHT, 14, font_bold)
	_label_variation("CardObjective", C_GOLD, 12, font_bold)
	_label_variation("CardDesc", C_TEXT_MUTED, 12)
	_label_variation("QuestOfferName", C_TEXT_BRIGHT, 20, font_bold)
	_label_variation("QuestOfferObjective", C_GOLD, 13, font_bold)
	_label_variation("QuestOfferDesc", C_TEXT_MUTED, 13)
	_label_variation("QuestOfferReward", C_GOLD, 13, font_bold)
	_label_variation("TooltipName", C_GOLD, 13, font_bold)
	_label_variation("TooltipMeta", Color("#a89a6f"), 11)
	_label_variation("TooltipLine", C_TEXT_SOFT, 12)
	_label_variation("TooltipBullet", C_BORDER, 12)
	_label_variation("HotbarKey", Color("#a89a6f"), 10)
	_label_variation("HotbarName", C_TEXT_BRIGHT, 9)
	_label_variation("HotbarMana", Color("#7fb8ff"), 8)
	_label_variation("HotbarCooldown", Color.WHITE, 13)
	_label_variation("BuffName", C_TEXT_GOLDISH, 10)
	_label_variation("BuffNameCompact", C_TEXT_GOLDISH, 9)
	_label_variation("BuffNameControl", Color("#bfe0ff"), 10)
	_label_variation("BuffNameCompactControl", Color("#bfe0ff"), 9)
	_label_variation("CountBadge", C_TEXT_BRIGHT, 10)
	_label_variation("CellName", C_TEXT_SOFT, 9)
	_label_variation("TrackerName", C_TEXT_BRIGHT, 12, font_bold)
	_label_variation("TrackerObjective", C_GOLD, 11)
	_label_variation("ToastLabel", Color("#ffdada"), 12)
	_label_variation("BannerLabel", Color.WHITE, 14)
	_label_variation("GlyphGold", C_GOLD_BRIGHT, 14, font_bold)
	_label_variation("GlyphGray", Color("#999999"), 14, font_bold)
	_label_variation("CharName", C_TEXT_BRIGHT, 14)
	_label_variation("CharLevel", C_TEXT_DIM, 11)
	_label_variation("CharPlus", C_BORDER, 30)
	theme.set_color("default_color", "RichTextLabel", C_TEXT)
	theme.set_font_size("normal_font_size", "RichTextLabel", 12)
	theme.set_font("bold_font", "RichTextLabel", font_bold)
	theme.set_font("italics_font", "RichTextLabel", font_italic)
	theme.set_stylebox("normal", "RichTextLabel", StyleBoxEmpty.new())
	theme.set_stylebox("focus", "RichTextLabel", StyleBoxEmpty.new())


# --- buttons ---------------------------------------------------------------------------------------------------

func _buttons() -> void:
	var normal := _box(Color("#2b2618"), C_BORDER, 1, 3, 16, 9)
	var hover := _box(Color("#3a3320"), C_BORDER, 1, 3, 16, 9)
	var pressed := _box(Color("#1d1911"), C_GOLD, 1, 3, 16, 9)
	var disabled := _box(Color("#2b2618", 0.6), Color(C_BORDER, 0.5), 1, 3, 16, 9)
	_button_style_set("Button", normal, hover, pressed, disabled, C_TEXT_GOLDISH, Color("#fff2c8"), 12)

	# Primary: gold border + brighter text.
	_variation("PrimaryButton", "Button")
	_button_style_set("PrimaryButton", _box(Color("#2b2618"), C_GOLD, 1, 3, 16, 9), _box(Color("#3a3320"), C_GOLD, 1, 3, 16, 9),
			_box(Color("#1d1911"), C_GOLD, 1, 3, 16, 9), _box(Color("#2b2618", 0.6), Color(C_GOLD, 0.5), 1, 3, 16, 9),
			Color("#ffe9a8"), Color("#fff2c8"), 12)

	# Danger: muted red border.
	_variation("DangerButton", "Button")
	_button_style_set("DangerButton", _box(Color("#2b2418"), Color("#7a3535"), 1, 3, 16, 9), _box(Color("#3a2c20"), Color("#a04545"), 1, 3, 16, 9),
			_box(Color("#1d1511"), Color("#a04545"), 1, 3, 16, 9), _box(Color("#2b2418", 0.6), Color("#7a3535", 0.5), 1, 3, 16, 9),
			Color("#e8a8a8"), Color("#ffd0d0"), 12)

	# Small in-row action buttons (Buy / Sell / Equip / Select ...).
	_variation("SmallButton", "Button")
	_button_style_set("SmallButton", _box(Color("#2b2618"), C_BORDER, 1, 3, 8, 4), _box(Color("#3a3320"), C_BORDER, 1, 3, 8, 4),
			_box(Color("#1d1911"), C_GOLD, 1, 3, 8, 4), _box(Color("#2b2618", 0.6), Color(C_BORDER, 0.5), 1, 3, 8, 4),
			C_TEXT_GOLDISH, Color("#fff2c8"), 11)

	_variation("SmallDangerButton", "Button")
	_button_style_set("SmallDangerButton", _box(Color("#2b2418"), Color("#7a3535"), 1, 3, 8, 4), _box(Color("#3a2c20"), Color("#a04545"), 1, 3, 8, 4),
			_box(Color("#1d1511"), Color("#a04545"), 1, 3, 8, 4), _box(Color("#2b2418", 0.6), Color("#7a3535", 0.5), 1, 3, 8, 4),
			Color("#e8a8a8"), Color("#ffd0d0"), 11)

	# Square HUD toggles (inventory / quests / menu).
	_variation("MenuToggle", "Button")
	_button_style_set("MenuToggle", _box(C_HUD, C_BORDER, 1, 4, 6, 6), _box(Color(40 / 255.0, 35 / 255.0, 22 / 255.0, 0.9), C_BORDER, 1, 4, 6, 6),
			_box(Color(30 / 255.0, 26 / 255.0, 16 / 255.0, 0.95), C_GOLD, 1, 4, 6, 6), _box(C_HUD, C_BORDER, 1, 4, 6, 6),
			C_TEXT_GOLDISH, Color("#fff2c8"), 18)

	# Modal close "x".
	_variation("CloseButton", "Button")
	_button_style_set("CloseButton", _box(Color(1, 1, 1, 0.04), C_BORDER_DIM, 1, 4, 4, 2), _box(Color(1, 1, 1, 0.1), C_BORDER_HOVER, 1, 4, 4, 2),
			_box(Color(1, 1, 1, 0.14), C_BORDER_HOVER, 1, 4, 4, 2), _box(Color(1, 1, 1, 0.04), C_BORDER_DIM, 1, 4, 4, 2),
			C_TEXT_SOFT, Color.WHITE, 15)

	# Dropdown rows (menu).
	_variation("MenuRowButton", "Button")
	_button_style_set("MenuRowButton", _box(Color("#2b2618"), C_BORDER, 1, 3, 12, 8), _box(Color("#3a3320"), C_BORDER, 1, 3, 12, 8),
			_box(Color("#1d1911"), C_GOLD, 1, 3, 12, 8), _box(Color("#2b2618", 0.6), Color(C_BORDER, 0.5), 1, 3, 12, 8),
			C_TEXT_GOLDISH, Color("#fff2c8"), 12)
	theme.set_stylebox("normal", "MenuRowButton", theme.get_stylebox("normal", "MenuRowButton"))

	# Hotbar slot (clickable square).
	_variation("HotbarSlotButton", "Button")
	_button_style_set("HotbarSlotButton", _box(C_HUD, C_BORDER, 1, 4), _box(C_HUD, C_GOLD, 1, 4), _box(Color(0.1, 0.09, 0.06, 0.95), C_GOLD, 1, 4),
			_box(C_HUD, C_BORDER, 1, 4), C_TEXT, C_TEXT, 10)

	# Bag cell (toggle: pressed == selected).
	_variation("ItemCellButton", "Button")
	_button_style_set("ItemCellButton", _box(Color(1, 1, 1, 0.03), C_BORDER_FAINT, 1, 6), _box(Color(0.83, 0.73, 0.42, 0.08), C_BORDER_HOVER, 1, 6),
			_box(Color(0.83, 0.73, 0.42, 0.10), C_GOLD, 2, 6), _box(Color(1, 1, 1, 0.03), C_BORDER_FAINT, 1, 6), C_TEXT, C_TEXT, 22)

	# Character slot card (toggle: pressed == selected).
	_variation("CharSlotButton", "Button")
	_button_style_set("CharSlotButton", _box(C_PANEL, C_BORDER_DIM, 1, 4), _box(C_PANEL, C_BORDER_HOVER, 1, 4),
			_shadow(_box(C_PANEL, C_GOLD, 1, 4), Color(C_GOLD, 0.4), 12), _box(C_PANEL, C_BORDER_DIM, 1, 4), C_TEXT, C_TEXT, 14)
	_variation("CharSlotEmptyButton", "CharSlotButton")
	_button_style_set("CharSlotEmptyButton", _box(C_PANEL, Color("#4a4030"), 1, 4), _box(C_PANEL, C_BORDER_HOVER, 1, 4),
			_box(C_PANEL, C_GOLD, 1, 4), _box(C_PANEL, Color("#4a4030"), 1, 4), Color("#6b6250"), Color("#6b6250"), 14)

	# Invisible click catcher laid over composite widgets (equip slot, buff chip...).
	_variation("GhostButton", "Button")
	var clear := StyleBoxEmpty.new()
	for state in ["normal", "hover", "pressed", "hover_pressed", "disabled", "focus"]:
		theme.set_stylebox(state, "GhostButton", clear)


# --- text inputs -----------------------------------------------------------------------------------------------

func _inputs() -> void:
	var normal := _box(Color("#17140f"), C_BORDER_DIM, 1, 3, 10, 8)
	var focus := _box(Color("#17140f"), C_GOLD, 1, 3, 10, 8)
	theme.set_stylebox("normal", "LineEdit", normal)
	theme.set_stylebox("focus", "LineEdit", focus)
	theme.set_stylebox("read_only", "LineEdit", normal)
	theme.set_color("font_color", "LineEdit", C_TEXT_BRIGHT)
	theme.set_color("font_placeholder_color", "LineEdit", Color("#7a6f56"))
	theme.set_color("caret_color", "LineEdit", C_GOLD)
	theme.set_color("selection_color", "LineEdit", Color(C_GOLD, 0.35))
	theme.set_font_size("font_size", "LineEdit", 14)

	_variation("ChatInput", "LineEdit")
	theme.set_stylebox("normal", "ChatInput", _box(C_HUD, C_BORDER, 1, 4, 8, 5))
	theme.set_stylebox("focus", "ChatInput", _box(C_HUD, C_GOLD, 1, 4, 8, 5))
	theme.set_font_size("font_size", "ChatInput", 12)


# --- panels ----------------------------------------------------------------------------------------------------

func _panel_variation(name: String, sb: StyleBox) -> void:
	_variation(name, "PanelContainer")
	theme.set_stylebox("panel", name, sb)


func _panels() -> void:
	theme.set_stylebox("panel", "PanelContainer", _box(C_PANEL, C_BORDER_DIM, 1, 4))
	theme.set_stylebox("panel", "Panel", _box(C_PANEL, C_BORDER_DIM, 1, 4))

	_panel_variation("GamePanel", _shadow(_box(C_PANEL, C_BORDER_DIM, 1, 4, 32, 28), Color(0, 0, 0, 0.6), 24, Vector2(0, 10)))
	_panel_variation("ModalPanel", _shadow(_box(C_PANEL, C_BORDER, 1, 6, 22, 18), Color(0, 0, 0, 0.7), 32, Vector2(0, 16)))
	_panel_variation("HudPanel", _box(C_HUD, C_BORDER, 1, 4, 10, 7))
	_panel_variation("HudPanelDim", _box(Color(20 / 255.0, 18 / 255.0, 14 / 255.0, 0.55), Color(107 / 255.0, 90 / 255.0, 52 / 255.0, 0.6), 1, 4, 8, 6))
	_panel_variation("LogPanel", _box(Color(20 / 255.0, 18 / 255.0, 14 / 255.0, 0.65), C_BORDER, 1, 4, 8, 6))
	_panel_variation("SubPanel", _box(Color(1, 1, 1, 0.03), C_BORDER_FAINT, 1, 3, 8, 6))
	_panel_variation("CardPanel", _box(Color(1, 1, 1, 0.03), C_BORDER_FAINT, 1, 6, 16, 14))
	_panel_variation("DetailBar", _box(Color(1, 1, 1, 0.04), C_BORDER_DIM, 1, 4, 12, 10))
	_panel_variation("EquipSlotIcon", _box(Color(0.83, 0.73, 0.42, 0.10), C_BORDER, 1, 6))
	_panel_variation("EquipSlotIconEmpty", _box(Color(0.83, 0.73, 0.42, 0.04), Color(C_BORDER, 0.4), 1, 6))
	# The engine's tooltip popup (class TooltipPanel) reads this exact type name, so it is NOT a PanelContainer variation.
	var tooltip_style := _shadow(_box(Color(15 / 255.0, 13 / 255.0, 10 / 255.0, 0.95), C_BORDER, 1, 4, 10, 8), Color(0, 0, 0, 0.5), 8, Vector2(0, 4))
	theme.set_stylebox("panel", "TooltipPanel", tooltip_style)
	# Same look for tooltip samples shown inline (UI sheet).
	_panel_variation("TooltipSamplePanel", tooltip_style.duplicate())
	_panel_variation("ToastPanel", _box(Color(122 / 255.0, 31 / 255.0, 31 / 255.0, 0.9), Color("#a84a4a"), 1, 4, 10, 4))
	_panel_variation("BannerPanel", _box(Color("#7a1f1f"), Color("#7a1f1f"), 0, 0, 8, 8))
	_panel_variation("BuffChip", _box(C_HUD, C_BORDER, 1, 3, 6, 3))
	_panel_variation("BuffChipCompact", _box(C_HUD, C_BORDER, 1, 3, 4, 2))
	_panel_variation("BuffChipControl", _shadow(_box(C_HUD, C_BLUE, 1, 3, 6, 3), Color(C_BLUE, 0.6), 4))
	_panel_variation("BuffChipCompactControl", _shadow(_box(C_HUD, C_BLUE, 1, 3, 4, 2), Color(C_BLUE, 0.6), 4))
	_panel_variation("CellOverlay", StyleBoxEmpty.new())
	_panel_variation("Scrim", _box(Color(0, 0, 0, 0.65)))
	_panel_variation("InfoIcon", _box(Color(0, 0, 0, 0), Color("#a89a6f"), 1, 7, 0, 0))


# --- bars ------------------------------------------------------------------------------------------------------

func _bar_variation(name: String, bg: Color, fill: Color, radius: int = 2) -> void:
	_variation(name, "ProgressBar")
	theme.set_stylebox("background", name, _box(bg, Color(0, 0, 0, 0), 0, radius))
	theme.set_stylebox("fill", name, _box(fill, Color(0, 0, 0, 0), 0, radius))
	theme.set_font_size("font_size", name, 10)


func _bars() -> void:
	theme.set_stylebox("background", "ProgressBar", _box(Color(0, 0, 0, 0.5), Color(0, 0, 0, 0), 0, 2))
	theme.set_stylebox("fill", "ProgressBar", _box(Color("#5ec95e"), Color(0, 0, 0, 0), 0, 2))
	theme.set_color("font_color", "ProgressBar", Color.WHITE)

	_bar_variation("HpBar", Color(0, 0, 0, 0.5), Color("#5ec95e"))
	_bar_variation("MpBar", Color(0, 0, 0, 0.5), Color("#4d94ff"))
	_bar_variation("ExpBar", Color(0, 0, 0, 0.5), Color("#b98cff"))
	_bar_variation("TargetBar", Color("#3a3a3a"), Color("#5ec95e"))
	_bar_variation("TargetMpBar", Color("#3a3a3a"), Color("#4d94ff"))
	_bar_variation("QuestProgressBar", Color(1, 1, 1, 0.08), Color("#af9553"), 3)
	_bar_variation("BuffBar", Color(1, 1, 1, 0.1), Color("#af9553"))
	_bar_variation("BuffBarControl", Color(1, 1, 1, 0.1), Color("#4f9de8"))
	_bar_variation("CooldownBar", Color(0, 0, 0, 0), Color(0, 0, 0, 0.65), 0)


# --- everything else -------------------------------------------------------------------------------------------

func _misc() -> void:
	var line := StyleBoxLine.new()
	line.color = C_BORDER_DIM
	line.thickness = 1
	theme.set_stylebox("separator", "HSeparator", line)
	theme.set_constant("separation", "HSeparator", 10)

	var dim_line := StyleBoxLine.new()
	dim_line.color = C_BORDER_FAINT
	dim_line.thickness = 1
	_variation("DimSeparator", "HSeparator")
	theme.set_stylebox("separator", "DimSeparator", dim_line)
	theme.set_constant("separation", "DimSeparator", 8)

	for bar in ["VScrollBar", "HScrollBar"]:
		var track := _box(Color(0, 0, 0, 0.25), Color(0, 0, 0, 0), 0, 3, 3, 3)
		theme.set_stylebox("scroll", bar, track)
		theme.set_stylebox("scroll_focus", bar, track)
		theme.set_stylebox("grabber", bar, _box(C_BORDER_DIM, Color(0, 0, 0, 0), 0, 3, 3, 3))
		theme.set_stylebox("grabber_highlight", bar, _box(C_BORDER_HOVER, Color(0, 0, 0, 0), 0, 3, 3, 3))
		theme.set_stylebox("grabber_pressed", bar, _box(C_GOLD, Color(0, 0, 0, 0), 0, 3, 3, 3))

	theme.set_constant("separation", "VBoxContainer", 8)
	theme.set_constant("separation", "HBoxContainer", 8)
	theme.set_constant("h_separation", "GridContainer", 8)
	theme.set_constant("v_separation", "GridContainer", 8)
	theme.set_constant("margin_left", "MarginContainer", 0)
