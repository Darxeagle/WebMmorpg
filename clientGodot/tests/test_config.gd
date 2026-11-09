extends TestCase
## Where the client points: URL derivation and the IPv4-loopback rewrite (Godot, unlike a browser, doesn't fall back
## from ::1 to 127.0.0.1, and the dev servers listen on IPv4 only).

const TEST_CFG := "user://test_config_prefs.cfg"

var _saved_api := ""
var _saved_static := ""
var _saved_path := ""


func before_each() -> void:
	_saved_api = Config.api_base
	_saved_static = Config.static_base
	# The preference tests write a file: never the player's own.
	_saved_path = Config.cfg_path
	Config.cfg_path = TEST_CFG
	_remove_cfg()


func after_each() -> void:
	Config.set_endpoints(_saved_api, _saved_static)
	_remove_cfg()
	Config.cfg_path = _saved_path


func _remove_cfg() -> void:
	DirAccess.remove_absolute(ProjectSettings.globalize_path(TEST_CFG))


func test_localhost_becomes_ipv4_loopback() -> void:
	Config.set_endpoints("http://localhost:5000", "http://localhost:8080/")
	assert_eq(Config.api_base, "http://127.0.0.1:5000")
	assert_eq(Config.static_base, "http://127.0.0.1:8080")
	assert_eq(Config.ws_url, "ws://127.0.0.1:5000/ws")


func test_only_a_bare_localhost_host_is_rewritten() -> void:
	Config.set_endpoints("http://localhost.example.com:5000", "http://mylocalhost:8080")
	assert_eq(Config.api_base, "http://localhost.example.com:5000")
	assert_eq(Config.static_base, "http://mylocalhost:8080")


func test_other_hosts_and_https_are_untouched() -> void:
	Config.set_endpoints("https://webrpg-server.darxeagle.com", "http://192.168.1.5:8080")
	assert_eq(Config.api_base, "https://webrpg-server.darxeagle.com")
	assert_eq(Config.ws_url, "wss://webrpg-server.darxeagle.com/ws")
	assert_eq(Config.static_base, "http://192.168.1.5:8080")


func test_https_localhost_keeps_its_scheme() -> void:
	Config.set_endpoints("https://localhost:5001", "https://localhost")
	assert_eq(Config.api_base, "https://127.0.0.1:5001")
	assert_eq(Config.static_base, "https://127.0.0.1")
	assert_eq(Config.ws_url, "wss://127.0.0.1:5001/ws")


func test_the_ground_quality_names_and_numbers_parse_and_clamp() -> void:
	assert_eq(Config.GROUND_TIER_NAMES, ["flat", "lite", "paint"])
	for tier in Config.GROUND_TIER_NAMES.size():
		assert_eq(Config.parse_ground_quality(Config.GROUND_TIER_NAMES[tier]), tier, "the name of tier %d parses back to it" % tier)
	assert_eq(Config.parse_ground_quality("flat"), Config.GROUND_FLAT)
	assert_eq(Config.parse_ground_quality("lite"), Config.GROUND_LITE)
	assert_eq(Config.parse_ground_quality("paint"), Config.GROUND_PAINT)
	assert_eq(Config.parse_ground_quality(" PAINT "), Config.GROUND_PAINT, "any case, trimmed")
	assert_eq(Config.parse_ground_quality("0"), Config.GROUND_FLAT)
	assert_eq(Config.parse_ground_quality("1"), Config.GROUND_LITE)
	assert_eq(Config.parse_ground_quality("2"), Config.GROUND_PAINT)
	assert_eq(Config.parse_ground_quality("9"), Config.GROUND_PAINT, "clamped")
	assert_eq(Config.parse_ground_quality("-4"), Config.GROUND_FLAT, "clamped")
	var default := Config.WEB_GROUND_QUALITY if OS.has_feature("web") else Config.DESKTOP_GROUND_QUALITY
	assert_eq(Config.parse_ground_quality(""), default, "nothing set: the platform default")
	assert_eq(Config.parse_ground_quality("ultra"), default, "garbage: the platform default")
	assert_eq(Config.DESKTOP_GROUND_QUALITY, Config.GROUND_PAINT)


func test_set_ground_quality_clamps() -> void:
	var saved := Config.ground_quality
	Config.set_ground_quality(1)
	assert_eq(Config.ground_quality, Config.GROUND_LITE)
	Config.set_ground_quality(99)
	assert_eq(Config.ground_quality, Config.GROUND_PAINT)
	Config.set_ground_quality(-1)
	assert_eq(Config.ground_quality, Config.GROUND_FLAT)
	Config.ground_quality = saved
	assert_eq(Config.clamp_ground_quality(7), Config.GROUND_PAINT, "the one clamp GroundView.set_quality shares")
	assert_eq(Config.clamp_ground_quality(-7), Config.GROUND_FLAT)
	assert_eq(Config.clamp_ground_quality(Config.GROUND_LITE), Config.GROUND_LITE)


func test_a_setting_comes_from_the_flag_then_the_environment_then_the_cfg_file() -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("ground", "quality", "lite")
	var none := PackedStringArray()
	var env := "WEBRPG_TEST_GROUND_SETTING"
	assert_eq(Config._setting(cfg, none, "ground", env, "ground", "quality"), "lite", "the cfg file")
	OS.set_environment(env, "flat")
	assert_eq(Config._setting(cfg, none, "ground", env, "ground", "quality"), "flat", "the environment beats the file")
	var args := PackedStringArray(["--server=x", "--ground=paint"])
	assert_eq(Config._setting(cfg, args, "ground", env, "ground", "quality"), "paint", "the flag beats both")
	assert_eq(Config._setting(cfg, PackedStringArray(["--ground=lite", "--ground=paint"]), "ground", env, "ground", "quality"), "paint", "the last flag wins")
	assert_eq(Config._setting(cfg, PackedStringArray(["--ground="]), "ground", env, "ground", "quality"), "flat", "an empty flag falls through")
	OS.unset_environment(env)
	assert_eq(Config._setting(ConfigFile.new(), none, "ground", env, "ground", "quality"), "", "nothing set")


func test_the_player_set_is_a_valid_set_id_or_the_default() -> void:
	var saved := Config.player_set
	assert_eq(Config.DEFAULT_PLAYER_SET, "warlord")
	assert_true(Config.set_player_set("sentinel"))
	assert_eq(Config.player_set, "sentinel")
	assert_true(Config.set_player_set(""), "empty = the default")
	assert_eq(Config.player_set, Config.DEFAULT_PLAYER_SET)
	for bad in ["../x", "x/y", "A_b", "ab", "9lives", "name\n", "has space", "a".repeat(42)]:
		assert_false(Config.set_player_set(bad), "%s is refused" % var_to_str(bad))
		assert_eq(Config.player_set, Config.DEFAULT_PLAYER_SET, "and the default stays")
	assert_true(Config.set_player_set("a".repeat(41)), "41 characters is the longest id")
	Config.set_player_set(saved)
func test_a_missing_file_reads_as_an_empty_section() -> void:
	assert_eq(Config.read_prefs("controls"), {})


func test_a_pref_round_trips_through_the_file() -> void:
	assert_true(Config.write_prefs("controls", {"scheme": "joystick"}))
	assert_eq(Config.read_prefs("controls"), {"scheme": "joystick"})
	assert_false(Config.read_prefs("controls").has("other"), "a key nobody wrote is simply absent")
	assert_true(Config.write_prefs("controls", {"auto_skills": [2, 5]}))
	assert_eq(Config.read_prefs("controls"), {"scheme": "joystick", "auto_skills": [2, 5]})


func test_write_prefs_sets_several_keys_in_one_save() -> void:
	assert_true(Config.write_prefs("controls", {"scheme": "joystick", "auto_mode": "attack", "auto_skills": [1]}))
	var cfg := ConfigFile.new()
	assert_eq(cfg.load(TEST_CFG), OK)
	assert_eq(cfg.get_section_keys("controls").size(), 3)


func test_writing_a_pref_preserves_the_network_and_world_sections() -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("network", "server", "http://192.168.1.5:5000")
	cfg.set_value("network", "static", "http://192.168.1.5:8080")
	cfg.set_value("world", "tokens", "ink")
	assert_eq(cfg.save(TEST_CFG), OK)

	assert_true(Config.write_prefs("controls", {"scheme": "joystick", "auto_mode": "attack", "auto_skills": [3]}))
	assert_true(Config.write_prefs("controls", {"scheme": "mouse"}))

	var after := ConfigFile.new()
	assert_eq(after.load(TEST_CFG), OK)
	assert_eq(after.get_value("network", "server"), "http://192.168.1.5:5000")
	assert_eq(after.get_value("network", "static"), "http://192.168.1.5:8080")
	assert_eq(after.get_value("world", "tokens"), "ink")
	assert_eq(after.get_value("controls", "scheme"), "mouse")
	assert_eq(after.get_value("controls", "auto_mode"), "attack", "and the control keys it did not name are untouched")


func test_a_file_that_cannot_be_parsed_is_left_alone() -> void:
	var file := FileAccess.open(TEST_CFG, FileAccess.WRITE)
	file.store_string("[network\nserver = \"http://keep.me\"\n  this is = = not a cfg [[[\n")
	file.close()
	var before := FileAccess.get_file_as_string(TEST_CFG)
	assert_false(Config.write_prefs("controls", {"scheme": "joystick"}), "refuses rather than clobbering [network]")
	assert_eq(FileAccess.get_file_as_string(TEST_CFG), before)


func test_a_scratch_cfg_is_a_fresh_throwaway_under_user() -> void:
	assert_true(Config.write_prefs("controls", {"scheme": "joystick"}))
	var scratch_name := "test_config_scratch.cfg"
	Config.use_scratch_cfg(scratch_name)
	assert_eq(Config.cfg_path, "user://" + scratch_name)
	assert_eq(Config.read_prefs("controls"), {}, "nothing of the earlier file is read")
	assert_true(Config.write_prefs("controls", {"scheme": "mouse"}))
	Config.use_scratch_cfg(scratch_name)
	assert_eq(Config.read_prefs("controls"), {}, "an old scratch file is removed on the way in")
	assert_eq(ConfigFile.new().load(TEST_CFG), OK, "the file it left is untouched")
	DirAccess.remove_absolute(ProjectSettings.globalize_path("user://" + scratch_name))


func test_the_default_scheme_is_the_stick_only_on_phones() -> void:
	var none := func(_tag): return false
	assert_eq(Config.scheme_for_features(none), &"mouse")
	for tag in ["mobile", "web_android", "web_ios"]:
		assert_eq(Config.scheme_for_features(func(t): return t == tag), &"joystick", tag)
	# A touchscreen on its own (a touch laptop) is NOT a phone.
	assert_eq(Config.scheme_for_features(func(t): return t == "touchscreen" or t == "web" or t == "windows"), &"mouse")
	assert_true(Config.default_control_scheme() == &"mouse" or Config.default_control_scheme() == &"joystick")


func test_web_query_becomes_command_line_style_args() -> void:
	var args := Config.query_to_args("?server=http://192.168.1.2:5000&static=http%3A%2F%2F192.168.1.2%3A8082&ground=paint&trace-net")
	assert_eq(Array(args), ["--server=http://192.168.1.2:5000", "--static=http://192.168.1.2:8082", "--ground=paint", "--trace-net"])


func test_web_query_edge_cases() -> void:
	assert_eq(Array(Config.query_to_args("")), [])
	assert_eq(Array(Config.query_to_args("?")), [])
	assert_eq(Array(Config.query_to_args("server=http://h:5000#frag=1")), ["--server=http://h:5000"])
	# No key, a key that is not a flag name, and an empty value are handled; a value may hold '=' and an encoded space.
	assert_eq(Array(Config.query_to_args("?=x&&Bad%20Key=1&a/b=2&bake=&token=a=b%20c")), ["--bake=", "--token=a=b c"])


func test_desktop_reads_no_page_query() -> void:
	# Not a web build here: the query path must stay empty so the desktop client is unchanged.
	assert_eq(Config._page_query(), "")
	assert_eq(Array(Config.user_args()), Array(OS.get_cmdline_user_args()))


func test_trailing_slashes_are_trimmed() -> void:
	Config.set_endpoints("http://10.0.0.2:5000/", "http://10.0.0.2:8080/")
	assert_eq(Config.api_base, "http://10.0.0.2:5000")
	assert_eq(Config.static_base, "http://10.0.0.2:8080")
