extends SceneTree
## Renders a scene in a real (non-headless) window and saves a PNG, then quits. For eyeballing UI without opening the editor.
##   godot --path clientGodot --script res://tools/screenshot.gd -- res://ui/ui_sheet.tscn tools/out/sheet.png [width height] [wait_frames]
func _init() -> void:
	_run.call_deferred()


func _run() -> void:
	var args := OS.get_cmdline_user_args()
	var scene_path: String = args[0] if args.size() > 0 else "res://ui/ui_sheet.tscn"
	var out: String = args[1] if args.size() > 1 else "tools/out/screenshot.png"
	var size := Vector2i(int(args[2]) if args.size() > 3 else 1600, int(args[3]) if args.size() > 3 else 900)
	var wait_frames: int = int(args[4]) if args.size() > 4 else 8
	root.size = size
	var inst: Node = load(scene_path).instantiate()
	root.add_child(inst)
	current_scene = inst
	for i in wait_frames:
		await process_frame
	var img := root.get_texture().get_image()
	var abs_path := ProjectSettings.globalize_path("res://").path_join(out)
	DirAccess.make_dir_recursive_absolute(abs_path.get_base_dir())
	img.save_png(abs_path)
	print("screenshot saved: ", abs_path, " (", img.get_width(), "x", img.get_height(), ")")
	quit(0)
