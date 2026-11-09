extends TestCase
## The shared UI prefabs: button variants + their hover/press motion, the dialog card base, the label/bar prefabs, and the
## UI sheet's world stage. These are the pieces every screen is assembled from, so a regression here shows up everywhere.

const BUTTONS := {
	"primary_button": &"PrimaryButton",
	"secondary_button": &"",
	"danger_button": &"DangerButton",
	"small_button": &"SmallButton",
	"small_danger_button": &"SmallDangerButton",
	"menu_toggle_button": &"MenuToggle",
	"auto_mode_button": &"AutoModeToggle",
	"secondary_toggle_button": &"",
	"menu_row_button": &"MenuRowButton",
	"close_button": &"CloseButton",
}

var _nodes: Array = []


func after_each() -> void:
	for n in _nodes:
		n.queue_free()
	_nodes.clear()
	await root.get_tree().process_frame


func _spawn(path: String) -> Node:
	var node: Node = (load(path) as PackedScene).instantiate()
	root.add_child(node)
	_nodes.append(node)
	return node


# --- buttons -------------------------------------------------------------------------------------

func test_every_button_prefab_carries_its_theme_variation_and_the_motion_component() -> void:
	for file in BUTTONS:
		var button: Button = _spawn("res://ui/components/buttons/%s.tscn" % file)
		assert_eq(button.theme_type_variation, BUTTONS[file], "%s variation" % file)
		var fx := button.get_node_or_null("Fx")
		assert_true(fx is ButtonFx, "%s has a ButtonFx child" % file)


func test_button_grows_on_hover_squeezes_on_press_and_returns_to_rest() -> void:
	var button: Button = _spawn("res://ui/components/buttons/primary_button.tscn")
	var fx: ButtonFx = button.get_node("Fx")
	fx.duration = 0.0   # jump instead of tweening, so the state is readable synchronously
	button.mouse_entered.emit()
	assert_almost(button.scale.x, fx.hover_scale)
	button.button_down.emit()
	assert_almost(button.scale.x, fx.press_scale)
	button.button_up.emit()
	assert_almost(button.scale.x, fx.hover_scale, 0.001, "released while still hovering")
	button.mouse_exited.emit()
	assert_almost(button.scale.x, 1.0)


func test_a_disabled_button_does_not_move() -> void:
	var button: Button = _spawn("res://ui/components/buttons/danger_button.tscn")
	var fx: ButtonFx = button.get_node("Fx")
	fx.duration = 0.0
	button.disabled = true
	button.mouse_entered.emit()
	assert_almost(button.scale.x, 1.0)
	assert_almost(fx.target_scale(), 1.0)


func test_leaving_while_held_resets_so_a_later_release_does_not_pop() -> void:
	var button: Button = _spawn("res://ui/components/buttons/small_button.tscn")
	var fx: ButtonFx = button.get_node("Fx")
	fx.duration = 0.0
	button.mouse_entered.emit()
	button.button_down.emit()
	button.mouse_exited.emit()
	assert_almost(button.scale.x, 1.0)
	button.button_up.emit()
	assert_almost(button.scale.x, 1.0, 0.001, "release outside the button stays at rest")


func test_slot_buttons_move_too() -> void:
	for path in ["res://ui/components/item_cell.tscn", "res://ui/components/hotbar_slot.tscn", "res://ui/components/character_slot.tscn"]:
		var slot := _spawn(path)
		assert_true(slot.get_node_or_null("Fx") is ButtonFx, "%s has a ButtonFx child" % path)


# --- dialog card ---------------------------------------------------------------------------------

func test_dialog_card_shows_its_title_and_hides_the_label_when_empty() -> void:
	var card: DialogCard = _spawn("res://ui/components/dialogs/dialog_card.tscn")
	card.title = "Hello"
	assert_eq((card.get_node("%Title") as Label).text, "Hello")
	assert_true((card.get_node("%Title") as Label).visible)
	card.title = ""
	assert_false((card.get_node("%Title") as Label).visible)


func test_dialog_card_scrim_and_width_follow_the_exports() -> void:
	var card: DialogCard = _spawn("res://ui/components/dialogs/dialog_card.tscn")
	card.show_scrim = false
	card.card_width = 500.0
	assert_false((card.get_node("%Scrim") as ColorRect).visible)
	assert_almost((card.get_node("%Panel") as PanelContainer).custom_minimum_size.x, 500.0)


func test_every_dialog_is_a_dialog_card_with_its_widgets_inside_the_content_column() -> void:
	var cases := {
		"res://ui/screens/login_screen.tscn": "BtnLogin",
		"res://ui/hud/account_link_dialog.tscn": "BtnLogin",
		"res://ui/components/confirm_dialog.tscn": "Ok",
		"res://ui/screens/new_character_dialog.tscn": "BtnCreate",
	}
	for path in cases:
		var dialog := _spawn(path)
		assert_true(dialog is DialogCard, "%s extends DialogCard" % path)
		var content: Node = dialog.get_node("%Content")
		var widget: Node = dialog.get_node("%" + String(cases[path]))
		assert_true(content.is_ancestor_of(widget), "%s: %s sits in the content column" % [path, cases[path]])


func test_confirm_dialog_has_no_title_and_the_modal_frame() -> void:
	var dialog: ConfirmDialog = _spawn("res://ui/components/confirm_dialog.tscn")
	assert_false((dialog.get_node("%Title") as Label).visible)
	assert_eq((dialog.get_node("%Panel") as PanelContainer).theme_type_variation, &"ModalPanel")


func test_login_screen_title_and_no_scrim() -> void:
	var screen: LoginScreen = _spawn("res://ui/screens/login_screen.tscn")
	assert_eq((screen.get_node("%Title") as Label).text, "MMORPG IO")
	assert_false((screen.get_node("%Scrim") as ColorRect).visible)


func test_login_screen_emits_credentials_and_reflects_busy_and_error() -> void:
	var screen: LoginScreen = _spawn("res://ui/screens/login_screen.tscn")
	var got: Array = []
	screen.login_requested.connect(func(email: String, password: String): got.append([email, password]))
	screen.open_screen()
	assert_true(screen.visible)
	(screen.get_node("%Email") as LabeledField).text = " a@b.c "
	(screen.get_node("%Password") as LabeledField).text = "pw"
	(screen.get_node("%BtnLogin") as Button).pressed.emit()
	assert_eq(got, [["a@b.c", "pw"]])
	screen.set_busy(true)
	assert_true((screen.get_node("%BtnGuest") as Button).disabled)
	screen.set_error("nope")
	assert_eq((screen.get_node("%Error") as Label).text, "nope")


func test_confirm_dialog_resolves_true_on_the_confirm_button_and_false_on_cancel() -> void:
	var dialog: ConfirmDialog = _spawn("res://ui/components/confirm_dialog.tscn")
	var answers: Array = []
	var ask := func(): answers.append(await dialog.ask("Sure?", "Do it"))
	ask.call()
	assert_true(dialog.visible)
	assert_eq((dialog.get_node("%Ok") as Button).text, "Do it")
	assert_eq((dialog.get_node("%Message") as Label).text, "Sure?")
	(dialog.get_node("%Ok") as Button).pressed.emit()
	ask.call()
	(dialog.get_node("%Cancel") as Button).pressed.emit()
	assert_eq(answers, [true, false])
	assert_false(dialog.visible)


func test_character_screen_create_flow_goes_through_its_new_character_dialog() -> void:
	var screen: CharacterSelectScreen = _spawn("res://ui/screens/character_select_screen.tscn")
	var names: Array = []
	screen.create_requested.connect(func(n: String): names.append(n))
	screen.set_characters([{"id": 1, "name": "Aldric", "level": 7}])
	screen.open_screen()
	screen.open_create_modal()
	var dialog := screen.get_node("%NewCharacterDialog") as NewCharacterDialog
	assert_true(dialog.visible)
	(dialog.get_node("%NewName") as LabeledField).text = "Zed"
	(dialog.get_node("%BtnCreate") as Button).pressed.emit()
	assert_eq(names, ["Zed"])
	screen.set_create_error("taken")
	assert_eq((dialog.get_node("%CreateError") as Label).text, "taken")
	screen.set_create_busy(true)
	assert_true((dialog.get_node("%BtnCreate") as Button).disabled)
	screen.close_create_modal()
	assert_false(dialog.visible)


func test_new_character_dialog_emits_the_trimmed_name_on_create_and_on_enter() -> void:
	var dialog: NewCharacterDialog = _spawn("res://ui/screens/new_character_dialog.tscn")
	var names: Array = []
	dialog.create_requested.connect(func(n: String): names.append(n))
	dialog.open_dialog()
	assert_true(dialog.visible)
	(dialog.get_node("%NewName") as LabeledField).text = "  Aldric "
	(dialog.get_node("%BtnCreate") as Button).pressed.emit()
	assert_eq(names, ["Aldric"])
	dialog.set_busy(true)
	assert_true((dialog.get_node("%BtnCreate") as Button).disabled)
	dialog.close_dialog()
	assert_false(dialog.visible)


# --- labels and bars -----------------------------------------------------------------------------

func test_note_label_and_stat_line_factories_set_text_and_style() -> void:
	var note := NoteLabel.make("No quests")
	var line := StatLine.make("Attack Damage: +5")
	_nodes.append(note)
	_nodes.append(line)
	assert_eq(note.text, "No quests")
	assert_eq(note.theme_type_variation, &"DimLabel")
	assert_eq(line.text, "Attack Damage: +5")
	assert_eq(line.theme_type_variation, &"MutedLabel")


func test_stat_row_formats_current_over_max_and_shows_a_dash_when_unknown() -> void:
	var row: StatRow = _spawn("res://ui/components/bars/mp_row.tscn")
	row.bar.smooth_seconds = 0.0
	row.show_values(30, 120)
	assert_eq(row.value_label.text, "30/120")
	assert_almost(row.bar.value, 0.25)
	row.show_unknown()
	assert_eq(row.value_label.text, "-")
	assert_almost(row.bar.value, 0.0)


func test_hp_mp_exp_rows_differ_only_in_the_bar_look() -> void:
	var looks: Array = []
	for file in ["hp_row", "mp_row", "exp_row"]:
		var row: StatRow = _spawn("res://ui/components/bars/%s.tscn" % file)
		looks.append(row.bar.theme_type_variation)
	assert_eq(looks, [&"HpBar", &"MpBar", &"ExpBar"])


# --- the joystick scheme's prefabs -----------------------------------------------------------------

func test_the_on_screen_stick_prefab_is_a_focusless_pointer_catcher_at_the_bottom_left() -> void:
	var stick := _spawn("res://ui/components/joystick/on_screen_stick.tscn") as OnScreenStick
	assert_not_null(stick, "its script compiles and the class is the root")
	assert_eq(stick.mouse_filter, Control.MOUSE_FILTER_STOP)
	assert_eq(stick.focus_mode, Control.FOCUS_NONE)
	assert_eq(stick.anchor_left, 0.0)
	assert_eq(stick.anchor_top, 1.0, "anchored to the bottom-left corner")
	assert_eq(stick.offset_right - stick.offset_left, 200.0, "a 200 px hit area...")
	assert_eq(stick.offset_bottom - stick.offset_top, 200.0)
	assert_true(stick.base_radius * 2.0 <= 200.0, "...that holds the drawn base")
	assert_true(stick.idle_alpha < stick.active_alpha)


func test_the_stick_styles_live_in_the_theme_as_circles() -> void:
	var theme := load("res://ui/theme/game_theme.tres") as Theme
	for style_name in [&"base", &"knob"]:
		assert_true(theme.has_stylebox(style_name, OnScreenStick.THEME_TYPE), "%s is in the theme" % style_name)
		var style := theme.get_stylebox(style_name, OnScreenStick.THEME_TYPE) as StyleBoxFlat
		assert_not_null(style)
		assert_true(style.corner_radius_top_left >= 100, "%s is rounded far enough to be a disc at any size" % style_name)
		assert_true(style.anti_aliasing)


func test_the_toggle_button_prefabs_define_their_size_and_flags_once() -> void:
	var auto_mode := _spawn("res://ui/components/buttons/auto_mode_button.tscn") as Button
	assert_true(auto_mode.toggle_mode)
	assert_eq(auto_mode.focus_mode, Control.FOCUS_NONE, "arrow keys steer: a focused button would eat them")
	assert_eq(auto_mode.custom_minimum_size, Vector2(140, 56), "thumb sized")
	var choice := _spawn("res://ui/components/buttons/secondary_toggle_button.tscn") as Button
	assert_true(choice.toggle_mode)
	assert_eq(choice.custom_minimum_size, Vector2(130, 40))


func test_the_controls_panel_prefab_holds_two_auto_mode_buttons() -> void:
	var panel := _spawn("res://ui/hud/controls_panel.tscn") as ControlsPanelView
	assert_not_null(panel)
	assert_eq(panel.mouse_filter, Control.MOUSE_FILTER_IGNORE)
	assert_eq(panel.anchor_left, 1.0, "bottom-right")
	assert_eq(panel.anchor_top, 1.0)
	assert_eq(panel.offset_bottom, -72.0, "just above the guest nag (-64)")
	for button_name in ["AttackButton", "BattleButton"]:
		var button := panel.get_node("%" + button_name) as Button
		assert_true(button.theme_type_variation == &"AutoModeToggle", "%s: a menu toggle with the lit look" % button_name)
		assert_eq(button.scene_file_path, "res://ui/components/buttons/auto_mode_button.tscn", "%s is the shared prefab" % button_name)
		assert_true(button.get_node("Fx") is ButtonFx, "%s: with its hover/press motion" % button_name)


func test_the_lit_auto_mode_look_is_distinct_from_the_resting_one() -> void:
	var theme := load("res://ui/theme/game_theme.tres") as Theme
	var lit := theme.get_stylebox(&"pressed", &"AutoModeToggle") as StyleBoxFlat
	var resting := theme.get_stylebox(&"normal", &"MenuToggle") as StyleBoxFlat
	assert_eq(theme.get_type_variation_base(&"AutoModeToggle"), &"MenuToggle")
	assert_ne(lit.bg_color, resting.bg_color)
	assert_true(lit.bg_color.get_luminance() > resting.bg_color.get_luminance(), "readable as 'on' even over a bright world")
	assert_true(lit.border_width_left >= 2)


func test_the_autopilot_badge_prefab_ignores_the_pointer() -> void:
	var badge := _spawn("res://ui/hud/autopilot_badge.tscn") as AutopilotBadgeView
	assert_not_null(badge)
	assert_eq(badge.mouse_filter, Control.MOUSE_FILTER_IGNORE)
	assert_eq((badge.get_node("%Text") as Label).mouse_filter, Control.MOUSE_FILTER_IGNORE)
	assert_eq(badge.theme_type_variation, &"HudPanel")


func test_the_settings_window_inherits_the_modal_window_frame() -> void:
	var modal := _spawn("res://ui/modals/settings_modal.tscn") as SettingsModal
	assert_not_null(modal)
	assert_true(modal is ModalWindow)
	assert_eq(modal.theme_type_variation, &"ModalPanel")
	assert_true(modal.body().is_ancestor_of(modal.get_node("%SkillList")), "its sections sit in the shared body")
	for button_name in ["BtnMouse", "BtnJoystick"]:
		var button := modal.get_node("%" + button_name) as Button
		assert_eq(button.theme_type_variation, &"", "the scheme choice reuses the secondary button")
		assert_eq(button.scene_file_path, "res://ui/components/buttons/secondary_toggle_button.tscn")
		assert_true(button.get_node_or_null("Fx") is ButtonFx)


func test_the_settings_hint_tells_that_auto_battle_runs_on_the_server() -> void:
	var modal := _spawn("res://ui/modals/settings_modal.tscn") as SettingsModal
	var hint := modal.find_child("SkillsHint", true, false) as Label
	assert_not_null(hint)
	assert_eq(hint.text, "Tick the skills Auto-battle may cast, in slot order, whenever they are ready. With none ticked it only attacks. Runs on the server and keeps going while you are offline.")


func test_the_skill_check_row_prefab_is_a_thumb_sized_check_box() -> void:
	var row := _spawn("res://ui/components/skill_check_row.tscn") as SkillCheckRow
	assert_not_null(row)
	assert_true(row is CheckBox)
	assert_true(row.custom_minimum_size.y >= 32.0)
	var seen: Array = []
	row.marked_changed.connect(func(id: int, on: bool): seen.append([id, on]))
	row.setup({"templateId": 5, "name": "Heal"}, true)
	assert_eq(row.text, "Heal")
	assert_true(row.button_pressed)
	assert_eq(seen, [], "mirroring the model emits nothing")
	row.button_pressed = false
	assert_eq(seen, [[5, false]])


func test_the_toast_line_prefab_shows_fades_and_clears() -> void:
	var toast := _spawn("res://ui/components/toast_line.tscn") as ToastLine
	assert_not_null(toast)
	assert_eq(toast.theme_type_variation, &"ToastPanel")
	assert_eq(toast.mouse_filter, Control.MOUSE_FILTER_IGNORE, "a toast never takes the mouse")
	assert_eq((toast.get_node("%ToastLabel") as Label).theme_type_variation, &"ToastLabel")

	toast.show_text("No target", 0.4)
	assert_true(toast.visible)
	assert_eq(toast.text(), "No target")
	await root.get_tree().create_timer(0.7).timeout
	assert_false(toast.visible, "gone after its seconds")

	toast.show_text("Not enough mana", 0.4)
	await root.get_tree().create_timer(0.3).timeout
	assert_true(toast.modulate.a < 1.0, "fading by now")
	toast.show_sticky("Stays")
	assert_eq(toast.modulate.a, 1.0, "a new line replaces the fade")
	await root.get_tree().create_timer(0.6).timeout
	assert_true(toast.visible, "a sticky line outlives the replaced timer")
	assert_eq(toast.text(), "Stays")
	toast.clear()
	assert_false(toast.visible)


func test_the_toast_line_wraps_a_text_wider_than_its_max_width_only() -> void:
	var toast := _spawn("res://ui/components/toast_line.tscn") as ToastLine
	var label := toast.get_node("%ToastLabel") as Label
	toast.max_width = 120.0
	toast.show_sticky("A text that is much too long for a hundred and twenty pixels of width")
	assert_ne(label.autowrap_mode, TextServer.AUTOWRAP_OFF)
	assert_eq(label.custom_minimum_size.x, 120.0)
	toast.show_sticky("Short")
	assert_eq(label.autowrap_mode, TextServer.AUTOWRAP_OFF, "a short line goes back to one line")
	assert_eq(label.custom_minimum_size.x, 0.0)
	toast.max_width = 0.0
	toast.show_sticky("A text that is much too long for a hundred and twenty pixels of width")
	assert_eq(label.autowrap_mode, TextServer.AUTOWRAP_OFF, "0 = never wrap")


func test_the_hint_line_is_a_toast_line_that_follows_the_hint_store() -> void:
	var line := _spawn("res://ui/hud/hint_line.tscn") as HintLineView
	assert_not_null(line)
	assert_true(line is ToastLine)
	assert_eq(line.theme_type_variation, &"HintPanel")
	assert_eq((line.get_node("%ToastLabel") as Label).theme_type_variation, &"HintLabel")
	assert_false(line.visible, "hidden until a hint comes")
	var hints := HintStore.new()
	line.bind(hints)
	hints.show_hint(&"x", "Кликните по монстру.")
	assert_true(line.visible)
	assert_eq(line.text(), "Кликните по монстру.")
	await root.get_tree().create_timer(0.5).timeout
	assert_true(line.visible, "sticky: only the store ends it")
	hints.end_hint()
	assert_false(line.visible)


func test_the_hotbar_holds_the_hint_line_above_the_flash_above_the_slots() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var hint := hotbar.get_node("%HintLine")
	var flash := hotbar.get_node("%Flash")
	assert_true(hint is HintLineView)
	assert_true(flash is ToastLine and not flash is HintLineView)
	assert_eq(flash.scene_file_path, "res://ui/components/toast_line.tscn", "the flash is the shared prefab")
	assert_true(hint.get_index() < flash.get_index() and flash.get_index() < hotbar.get_node("%Slots").get_index())
	var state := GameState.new()
	hotbar.bind(state)
	hotbar.flash("No target")
	assert_true(flash.visible)
	assert_eq(flash.text(), "No target")
	state.hints.show_hint(&"x", "Подсказка.")
	assert_true(hint.visible)
	assert_true(flash.visible and hint.visible, "both lines can be up at once")


func test_every_joystick_prefab_is_on_the_ui_sheet_exactly_once() -> void:
	var sheet := (load("res://ui/ui_sheet.tscn") as PackedScene).instantiate()
	_nodes.append(sheet)
	var expected := {
		"res://ui/components/joystick/on_screen_stick.tscn": "OnScreenStick",
		"res://ui/hud/controls_panel.tscn": "ControlsPanel",
		"res://ui/hud/autopilot_badge.tscn": "AutopilotBadge",
		"res://ui/modals/settings_modal.tscn": "SettingsModal",
		"res://ui/components/skill_check_row.tscn": "SkillCheckRow",
		"res://ui/components/toast_line.tscn": "ToastLine",
		"res://ui/hud/hint_line.tscn": "HintLine",
		"res://ui/hud/skill_toast.tscn": "SkillToast",
		"res://ui/modals/craft_modal.tscn": "CraftModal",
		"res://ui/components/toggle_strip.tscn": "ToggleStrip",
		"res://ui/components/log_card.tscn": "LogCard",
		"res://ui/modals/discovery_modal.tscn": "DiscoveryModal",
	}
	for path in expected:
		var count := 0
		for node in sheet.find_children("*", "", true, false):
			if node.scene_file_path == path and node.owner == sheet:
				count += 1
		assert_eq(count, 1, "%s once on the sheet" % path)


# --- the UI sheet's world stage ------------------------------------------------------------------

## What WorldStage.populate() puts in each of the stage world's layers (one view per sample).
const STAGE_VIEWS := {"Npcs": 8, "Players": 1, "SelfLayer": 1, "ResourceNodes": 2, "GroundItems": 1, "Shots": 1}


func _stage(populate: bool = true) -> WorldStage:
	var stage := _spawn("res://ui/sheet/world_stage.tscn") as WorldStage
	if populate:
		stage.populate()
	return stage


func _frames(n: int = 2) -> void:
	for i in n:
		await root.get_tree().process_frame


## The live (not dying) views in one layer of the stage's world.
func _stage_views(stage: WorldStage, layer: String) -> Array:
	return stage.world.get_node("%" + layer).get_children().filter(func(v: Node): return not v.is_queued_for_deletion())


func _stage_counts(stage: WorldStage) -> Dictionary:
	var counts := {}
	for layer in STAGE_VIEWS:
		counts[layer] = _stage_views(stage, layer).size()
	return counts


## The ground markers of the stage's decal layer that are showing a circle right now.
func _stage_markers(stage: WorldStage) -> Array:
	var shown: Array = []
	for child in stage.world.get_node("%Decals").get_children():
		if child is GroundMarker and not (child as GroundMarker).shown().is_empty():
			shown.append((child as GroundMarker).shown())
	return shown


func test_world_stage_is_an_empty_world_until_populated() -> void:
	var stage := _stage(false)
	await _frames()
	assert_eq(_stage_counts(stage), {"Npcs": 0, "Players": 0, "SelfLayer": 0, "ResourceNodes": 0, "GroundItems": 0, "Shots": 0})
	assert_eq((stage.world.get_node("%Ground") as GroundView).stats()["ground_triangles"], 0, "no map yet")
	assert_true(stage.world.visible, "but the world is shown")
	assert_true(stage.world.camera.current)


func test_world_stage_builds_one_view_per_sample_with_the_real_world_view() -> void:
	var stage := _stage()
	await _frames()
	assert_eq(_stage_counts(stage), STAGE_VIEWS)
	# Wired by WorldView itself: a plate on the overlay for every token (8 NPCs, 2 players, 2 nodes, 1 crate) and a blob
	# shadow for those and the shot.
	assert_eq((stage.world.get_node("%Overlay") as WorldOverlay).plates().size(), 13)
	assert_eq((stage.world.get_node("%Shadows") as ShadowBatch).registered_count(), 14)
	# Exactly the selected NPC wears a selection ring.
	var ringed: Array = _stage_views(stage, "Npcs").filter(func(v: Node): return not (v.get_node("%Ring") as GroundMarker).shown().is_empty())
	assert_eq(ringed.size(), 1)
	assert_eq((ringed[0] as NpcActorView).npc.id, WorldStage.SELECTED_NPC_ID)
	assert_eq(_stage_views(stage, "Players")[0].player.id, WorldStage.OTHER_PLAYER_ID)


func test_world_stage_draws_its_ground_wall_aoe_ring_and_aim_reticle() -> void:
	var stage := _stage()
	await _frames()
	var stats := (stage.world.get_node("%Ground") as GroundView).stats()
	assert_true(stats["ground_triangles"] > 0, "the grass")
	assert_true(stats.get("relief", 0) > 0, "the wall block: a raised zone with a shadow of its own")
	assert_eq(stats["skipped"], 0)
	var markers := _stage_markers(stage)
	assert_eq(markers.size(), 2, "the AoE ring and the reticle")
	markers.sort_custom(func(a: Dictionary, b: Dictionary): return float(a["radius"]) > float(b["radius"]))
	assert_almost(float(markers[0]["radius"]), 60.0, 1e-3, "the server AoE ring")
	assert_eq(markers[0]["dashes"], 0, "solid")
	assert_almost(float(markers[1]["radius"]), 55.0, 1e-3, "the armed skill's reticle")
	assert_true(int(markers[1]["dashes"]) > 0, "dashed")


func test_world_stage_renders_into_a_viewport_of_its_own_looking_at_its_player() -> void:
	var stage := _stage()
	await _frames()
	var sub := stage.get_node("%SubViewport") as SubViewport
	assert_true(sub.own_world_3d, "its 3D world is not the game's")
	assert_eq(sub.render_target_update_mode, SubViewport.UPDATE_ALWAYS)
	assert_eq(sub.size, Vector2i(960, 540))
	assert_eq(stage.world.camera.get_viewport(), sub)
	assert_vec_almost(stage.world.camera_focus(), WorldStage.FOCUS, 0.01)
	assert_vec_almost(stage.world.world_to_screen(WorldStage.FOCUS), Vector2(sub.size) / 2.0, 1.0, "the player is in the middle")
	# One texel = one screen px at the player: a 72 px figure standing there is 72 px tall on screen.
	var feet: Vector2 = stage.world.world_to_screen(WorldStage.FOCUS)
	var head: Vector2 = stage.world.world_to_screen(WorldStage.FOCUS, 72.0)
	assert_almost(feet.y - head.y, 72.0, 2.0)


func test_world_stage_keeps_every_sample_and_its_plate_inside_the_frame() -> void:
	var stage := _stage()
	await _frames()
	var frame := Rect2(Vector2(8, 8), Vector2(960, 540) - Vector2(16, 16))
	for layer in ["Npcs", "Players", "SelfLayer", "ResourceNodes", "GroundItems"]:
		for view in _stage_views(stage, layer):
			var at: Vector2 = (view as TokenView).ground_position()
			# From just under the feet (loot and node labels) to above the name and quest glyph of a 72 px figure.
			for up in [-24.0, 125.0]:
				var screen: Variant = stage.world.world_to_screen(at, up)
				assert_true(screen != null and frame.has_point(screen), "%s at %s, %s px up: %s" % [layer, at - WorldStage.FOCUS, up, screen])


func test_world_stage_populate_twice_starts_the_session_over() -> void:
	var stage := _stage()
	await _frames()
	stage.populate()
	await _frames()
	assert_eq(_stage_counts(stage), STAGE_VIEWS, "no duplicates")
	assert_eq((stage.world.get_node("%Overlay") as WorldOverlay).plates().size(), 13)
	assert_eq((stage.world.get_node("%Shadows") as ShadowBatch).registered_count(), 14)
	assert_eq(_stage_markers(stage).size(), 2)


func test_world_stage_animated_samples_draw_cells_of_a_synthetic_set() -> void:
	var stage := _stage()
	await _frames(3)
	var by_name := {}
	for v in _stage_views(stage, "Npcs"):
		by_name[(v as NpcActorView).npc.name] = v
	var def: SpriteSetDef = Assets.sprite_set_for(WorldStage.ANIMATED_ART)
	assert_not_null(def, "the stage registered the synthetic set under its art url")
	for name in ["Walker", "Striker", "Gatherer", "Lookout"]:
		var shown: Dictionary = ((by_name[name] as TokenView).get_node("%Body") as BillboardBody).shown()
		assert_eq(shown.get("mode"), &"cell", "%s draws a cell of the set" % name)
	for name in ["Elder Mara", "Boar", "Wolf", "Keltir"]:
		assert_eq(((by_name[name] as TokenView).get_node("%Body") as BillboardBody).shown().get("mode"), &"disc", "%s keeps its fallback disc" % name)
	# What each is caught doing: its clip is chosen by the same state machine the game runs.
	var clips := {}
	for name in ["Walker", "Striker", "Gatherer", "Lookout"]:
		clips[name] = ((by_name[name] as NpcActorView)._animator as ActorAnimator).clip
	assert_eq(clips, {"Walker": &"walk", "Striker": &"attack", "Gatherer": &"gather", "Lookout": &"idle"})
	var lookout := by_name["Lookout"] as TokenView
	assert_true((lookout.get_node("%Body") as BillboardBody).shown()["flip"], "looking at screen-left: the east row flipped")


func test_world_stage_animated_samples_are_inside_the_frame_with_their_plates() -> void:
	var stage := _stage()
	await _frames(2)
	var frame := Rect2(Vector2(8, 8), Vector2(960, 540) - Vector2(16, 16))
	for v in _stage_views(stage, "Npcs"):
		var at: Vector2 = (v as TokenView).ground_position()
		var head: float = (v as TokenView)._plate_height_px() + 60.0
		for up in [-24.0, head]:
			var screen: Variant = stage.world.world_to_screen(at, up)
			assert_true(screen != null and frame.has_point(screen), "%s, %s px up: %s" % [(v as NpcActorView).npc.name, up, screen])
