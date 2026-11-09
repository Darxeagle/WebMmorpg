extends SceneTree
## Headless unit-test runner (no addons needed):
##
##   godot --headless --path clientGodot --script res://tests/run_tests.gd
##   godot --headless --path clientGodot --script res://tests/run_tests.gd -- test_models test_logic   # subset
##
## Discovers res://tests/test_*.gd (each `extends TestCase`), runs every test_* method (coroutines are awaited) and
## exits non-zero if anything failed.

func _init() -> void:
	_run.call_deferred()


func _run() -> void:
	await process_frame   # let the autoloads (Clock/Config/Assets) finish entering the tree

	# Nothing in the suite may touch the player's real settings file: a Session loads and saves its control preferences
	# there. Every test runs against a throwaway one instead (tests that care point Config.cfg_path elsewhere themselves).
	# (Looked up by node name: this script is compiled before the autoloads exist, so the identifier is not known here.)
	var config: Node = root.get_node("Config")
	var real_cfg_path: String = config.cfg_path
	config.use_scratch_cfg("test_run_client.cfg")

	var only: Array = OS.get_cmdline_user_args()
	var files: Array = []
	for f in DirAccess.get_files_at("res://tests"):
		if f.begins_with("test_") and f.ends_with(".gd") and f != "test_case.gd":
			if only.is_empty() or only.has(f.get_basename()):
				files.append(f)
	files.sort()

	var total_tests := 0
	var total_asserts := 0
	var failed_tests := 0

	for f in files:
		# Each file starts with no stored preferences: a Session saves every control change, so one file's joystick scheme
		# would otherwise be what the next file's Sessions start in.
		DirAccess.remove_absolute(ProjectSettings.globalize_path(config.cfg_path))
		var script: GDScript = load("res://tests/" + f)
		if script == null:
			print("FAIL  %s: script did not compile" % f)
			failed_tests += 1
			continue
		var methods: Array = []
		for m in script.get_script_method_list():
			if String(m["name"]).begins_with("test_"):
				methods.append(String(m["name"]))
		methods.sort()
		print("== %s (%d tests)" % [f, methods.size()])

		for method_name in methods:
			var inst: TestCase = script.new()
			inst.root = root
			if inst.has_method("before_each"):
				await inst.call("before_each")
			await inst.call(method_name)
			if inst.has_method("after_each"):
				await inst.call("after_each")

			total_tests += 1
			total_asserts += inst.assertions
			# A test that made no assertions was almost certainly cut short by a script error.
			if inst.assertions == 0:
				inst.failures.append("made no assertions (aborted by a script error?)")
			if inst.failures.is_empty():
				print("  ok    %s" % method_name)
			else:
				failed_tests += 1
				print("  FAIL  %s" % method_name)
				for msg in inst.failures:
					print("        - %s" % msg)

	DirAccess.remove_absolute(ProjectSettings.globalize_path(config.cfg_path))
	config.cfg_path = real_cfg_path

	print("")
	print("%d tests, %d assertions, %d failed" % [total_tests, total_asserts, failed_tests])
	quit(1 if failed_tests > 0 else 0)
