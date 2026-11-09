extends TestCase
## TelegramEnv: the pure parts (the safe-area string from the page shell, CSS px -> logical px). The page reads need a browser.


func test_the_shells_inset_string_is_left_top_right_bottom() -> void:
	assert_eq(TelegramEnv.parse_insets("1,2,3,4"), Vector4(1, 2, 3, 4))
	assert_eq(TelegramEnv.parse_insets(" 0, 56 ,0,34.5"), Vector4(0, 56, 0, 34.5), "spaces and fractions are fine")


func test_bad_insets_are_zero_or_limited() -> void:
	assert_eq(TelegramEnv.parse_insets(""), Vector4.ZERO)
	assert_eq(TelegramEnv.parse_insets("1,2,3"), Vector4.ZERO, "three numbers are not four")
	assert_eq(TelegramEnv.parse_insets("a,2,b,4"), Vector4(0, 2, 0, 4), "a number that is not one counts as 0")
	assert_eq(TelegramEnv.parse_insets("-5,9999,0,0"), Vector4(0, TelegramEnv.MAX_INSET_CSS, 0, 0), "negative -> 0, huge -> the cap")


func test_css_px_become_logical_px_through_the_pixel_ratio_and_the_scale_factor() -> void:
	# A 390 px wide phone at 3x with the phone layout's scale 0.7 (factor = 0.7 * 3): a CSS px is 1 / 0.7 logical px.
	var logical := TelegramEnv.to_logical(Vector4(0, 56, 0, 34), 3.0, 0.7 * 3.0)
	assert_almost(logical.y, 56.0 / 0.7, 1e-4)
	assert_almost(logical.w, 34.0 / 0.7, 1e-4)
	assert_almost(logical.x, 0.0, 1e-9)
	assert_eq(TelegramEnv.to_logical(Vector4.ZERO, 2.0, 1.0), Vector4.ZERO)


func test_no_launch_data_or_user_outside_a_web_export() -> void:
	assert_eq(TelegramEnv.init_data(), "")
	assert_eq(TelegramEnv.user(), {})


func test_a_user_object_is_parsed_and_junk_is_empty() -> void:
	var user := TelegramEnv.parse_user('{"id":999000111,"first_name":"Tester","username":"tester_x"}')
	assert_eq(TelegramEnv.user_id(user), "999000111", "a JSON number (a float after parsing) prints without a decimal point")
	assert_eq(user["first_name"], "Tester")
	assert_eq(TelegramEnv.parse_user(""), {})
	assert_eq(TelegramEnv.parse_user("not json"), {})
	assert_eq(TelegramEnv.parse_user("[1,2]"), {}, "an array is not a user")
	assert_eq(TelegramEnv.user_id({}), "")
	assert_eq(TelegramEnv.user_id({"id": "abc"}), "", "a text id is not an id")
	assert_eq(TelegramEnv.user_id({"id": 4503599627370496.0}), "4503599627370496", "a 52-bit id survives")


func test_the_suggested_character_name_follows_the_servers_rule() -> void:
	assert_eq(TelegramEnv.suggested_character_name({"first_name": "Tester"}), "Tester")
	assert_eq(TelegramEnv.suggested_character_name({"first_name": "Mary Ann"}), "Mary_Ann", "a space becomes an underscore")
	assert_eq(TelegramEnv.suggested_character_name({"first_name": "Maximilian-Alexander Longname"}), "MaximilianAlexan", "bad characters dropped, cut to 16")
	assert_eq(TelegramEnv.suggested_character_name({"first_name": "Максим", "username": "maks_99"}), "maks_99", "a non-latin first name falls back to the username")
	assert_eq(TelegramEnv.suggested_character_name({"first_name": "Al", "username": "ab"}), "", "too short everywhere: no suggestion")
	assert_eq(TelegramEnv.suggested_character_name({}), "")


func test_the_login_failure_text_depends_on_the_status() -> void:
	assert_true(App.telegram_failure_text(0, "").contains("Cannot reach"))
	assert_true(App.telegram_failure_text(503, "x").contains("not set up"))
	assert_true(App.telegram_failure_text(401, "x").contains("refused"))
	assert_true(App.telegram_failure_text(500, "boom").contains("boom"))
	assert_true(App.telegram_failure_text(500, "").contains("error 500"))


func test_auto_login_is_on_unless_switched_off() -> void:
	assert_true(Config.parse_telegram_autologin(""))
	assert_true(Config.parse_telegram_autologin("1"))
	assert_false(Config.parse_telegram_autologin("0"))
	assert_false(Config.parse_telegram_autologin(" Off "))
	assert_false(Config.parse_telegram_autologin("false"))


func test_nothing_is_telegram_outside_a_web_export() -> void:
	assert_false(TelegramEnv.in_telegram())
	assert_eq(TelegramEnv.platform(), "")
	assert_eq(TelegramEnv.safe_insets_css(), Vector4.ZERO)
