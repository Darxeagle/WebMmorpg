extends SceneTree
## Loads and instantiates every .tscn under res:// (adds it to the tree for a few frames so _ready runs) and fails
## on any load error. Engine errors (missing node paths, bad properties) show up in the output too; the shell
## wrapper tools/validate_scenes.sh turns those into a failing exit code.
##
##   godot --headless --path clientGodot --script res://tools/validate_scenes.gd

func _init() -> void:
	_run.call_deferred()


func _run() -> void:
	await process_frame
	var scenes: Array = []
	_collect("res://", scenes)
	scenes.sort()

	var failed := 0
	for path in scenes:
		var packed: PackedScene = load(path)
		if packed == null:
			print("FAIL  %s: could not load" % path)
			failed += 1
			continue
		var inst := packed.instantiate()
		if inst == null:
			print("FAIL  %s: could not instantiate" % path)
			failed += 1
			continue
		root.add_child(inst)
		await process_frame
		await process_frame
		inst.queue_free()
		await process_frame
		print("ok    %s" % path)

	print("%d scenes, %d failed" % [scenes.size(), failed])
	quit(1 if failed > 0 else 0)


func _collect(dir: String, out: Array) -> void:
	for f in DirAccess.get_files_at(dir):
		if f.ends_with(".tscn"):
			out.append(dir.path_join(f))
	for d in DirAccess.get_directories_at(dir):
		if d.begins_with(".") or d == "tools" or d == "tests":
			continue
		_collect(dir.path_join(d), out)
