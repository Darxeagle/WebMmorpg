extends TestCase
## ViewScale (the phone layout's UI scale maths), ViewScaler.apply_to, Config's phone-layout switch and PhoneHud's layout.


func test_a_portrait_phone_shrinks_the_scale_until_560_logical_px_fit() -> void:
	var css := Vector2(390, 844)
	assert_almost(ViewScale.css_scale(css), 390.0 / ViewScale.UI_MIN_LOGICAL_W, 1e-6)
	var factor := ViewScale.content_scale_factor(css, 3.0)
	assert_almost(factor, 390.0 / 560.0 * 3.0, 1e-6, "times the device pixel ratio, so a 3x screen stays sharp")
	var logical := ViewScale.logical_size(css * 3.0, factor)
	assert_almost(logical.x, 560.0, 1e-3, "the logical viewport is 560 wide")
	assert_true(logical.y > 1000.0, "and tall")


func test_a_landscape_phone_is_limited_by_the_height() -> void:
	var css := Vector2(844, 390)
	assert_almost(ViewScale.css_scale(css), 390.0 / ViewScale.UI_MIN_LOGICAL_H, 1e-6)
	assert_true(ViewScale.logical_size(css, ViewScale.css_scale(css)).x > 770.0)


func test_the_scale_is_clamped_and_the_override_replaces_the_fit() -> void:
	assert_almost(ViewScale.css_scale(Vector2(100, 100)), ViewScale.UI_SCALE_MIN, 1e-9, "a tiny window does not shrink the UI to nothing")
	assert_almost(ViewScale.css_scale(Vector2(3000, 3000)), ViewScale.UI_SCALE_MAX, 1e-9, "a big one does not blow it up")
	assert_almost(ViewScale.css_scale(Vector2(390, 844), 1.25), 1.25, 1e-9, "?uiscale=1.25")
	assert_almost(ViewScale.css_scale(Vector2(390, 844), 99.0), 4.0, 1e-9, "the override is bounded too")
	assert_almost(ViewScale.content_scale_factor(Vector2(390, 844), 2.0, 1.0), 2.0, 1e-9)
	assert_almost(ViewScale.content_scale_factor(Vector2(390, 844), 0.0, 1.0), 0.5, 1e-9, "a nonsense pixel ratio is floored")


func test_the_phone_layout_is_for_the_web_on_phones_and_small_touch_screens_only() -> void:
	var phone := func(tag: String) -> bool: return tag == "web_android"
	var none := func(_tag: String) -> bool: return false
	assert_true(ViewScale.is_phone_layout(true, phone, false, Vector2(1000, 800)), "an Android browser")
	assert_true(ViewScale.is_phone_layout(true, none, true, Vector2(390, 844)), "a small touch screen")
	assert_false(ViewScale.is_phone_layout(true, none, true, Vector2(1920, 1080)), "a touch laptop is not a phone")
	assert_false(ViewScale.is_phone_layout(true, none, false, Vector2(390, 844)), "a narrow desktop window is not either")
	assert_false(ViewScale.is_phone_layout(false, phone, true, Vector2(390, 844)), "never outside the web export")


func test_the_zoom_range_and_start_depend_on_the_layout() -> void:
	assert_almost(ViewScale.max_zoom(false), WorldSpace.ZOOM_MAX)
	assert_almost(ViewScale.max_zoom(true), WorldSpace.ZOOM_MAX_PHONE)
	assert_true(WorldSpace.ZOOM_MAX_PHONE > WorldSpace.ZOOM_MAX)
	assert_almost(ViewScale.start_zoom(false), 0.0, 0.0, "0 = the look's own zoom")
	assert_almost(ViewScale.start_zoom(true), WorldSpace.PHONE_START_ZOOM)


func test_apply_to_sets_a_zero_reference_size_and_the_factor() -> void:
	var window := Window.new()
	window.content_scale_size = Vector2i(1600, 900)
	ViewScaler.apply_to(window, Vector2(390, 844), 2.0)
	assert_eq(window.content_scale_size, Vector2i.ZERO, "no reference size: the viewport is window / factor")
	assert_eq(window.content_scale_mode, Window.CONTENT_SCALE_MODE_CANVAS_ITEMS)
	assert_almost(window.content_scale_factor, 390.0 / 560.0 * 2.0, 1e-5)
	window.free()


func test_config_decides_the_phone_layout() -> void:
	var config: Node = load("res://src/core/config.gd").new()
	assert_true(config.parse_phone_layout("1", Vector2.ZERO), "?phone=1")
	assert_true(config.parse_phone_layout("on", Vector2.ZERO))
	assert_false(config.parse_phone_layout("0", Vector2(390, 844)), "?phone=0 beats everything")
	assert_false(config.parse_phone_layout("", Vector2(390, 844)), "a desktop build never guesses a phone (no web feature)")
	config.ui_scale_override = 1.2
	assert_true(config.parse_phone_layout("", Vector2.ZERO), "?uiscale= turns the layout on by itself")
	config.free()


# --- PhoneHud ---------------------------------------------------------------------------------------------------------

func test_the_hotbar_wraps_into_rows_of_the_width() -> void:
	assert_eq(PhoneHud.slots_per_row(560.0), 10, "(560 - 24 + 6) / 54")
	assert_eq(PhoneHud.hotbar_rows(560.0, 17), 2)
	assert_eq(PhoneHud.hotbar_rows(560.0, 10), 1)
	assert_eq(PhoneHud.hotbar_rows(200.0, 17), 6, "a very narrow screen: three slots per row")
	assert_almost(PhoneHud.hotbar_height(560.0, 17), 2.0 * 48.0 + 6.0, 1e-9)
	assert_eq(PhoneHud.slots_per_row(10.0), 1, "never less than one")


func test_the_phone_hud_stacks_from_the_bottom_without_overlaps() -> void:
	var l := PhoneHud.layout(Vector2(560, 1200), 17)
	assert_almost(l["hotbar_width"], 536.0)
	var hotbar_top: float = PhoneHud.MARGIN + PhoneHud.hotbar_height(560.0, 17)
	assert_true(l["stick_bottom"] > hotbar_top, "the stick starts above the hotbar")
	assert_true(l["chat_bottom"] >= l["stick_bottom"] + PhoneHud.STICK_PX, "the chat above the stick")
	assert_true(l["controls_bottom"] >= l["nag_bottom"] + PhoneHud.NAG_H, "the Auto buttons above the guest nag")
	assert_true(l["badge_bottom"] >= l["chat_bottom"] + PhoneHud.CHAT_H, "the autopilot badge above the chat")
	assert_true(l["chat_visible"], "a portrait phone has the room")


func test_a_short_landscape_screen_drops_the_chat() -> void:
	var l := PhoneHud.layout(Vector2(900, 420), 17)
	assert_false(l["chat_visible"], "no room above the stick")
	assert_true(l["badge_bottom"] <= l["chat_bottom"], "and the badge does not float above a chat that is not there")
