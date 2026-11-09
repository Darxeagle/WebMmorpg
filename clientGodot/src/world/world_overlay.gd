class_name WorldOverlay
extends CanvasLayer
## The ONE 2D layer every over-head piece of world furniture is drawn on (names, HP / mana bars, level, cast arcs, quest
## glyphs, loot labels): one plate (a TokenDraw, token_draw.tscn) per token, positioned in screen px at the projection of
## the token's body centre, so text stays crisp and unscaled whatever the depth, and the 3D scene pays no draw call for it.
## It sits on canvas layer 0, under the HUD (main.tscn's `UI` is layer 1), and is world.tscn's %Overlay.
##
## Lifecycle: WorldView hands every token this overlay (TokenView.overlay) before adding it to the tree; the token asks
## for its plate on entering the tree (add_plate) and frees it on leaving. Each frame, after every view moved and the
## camera turned (process_priority 100), the overlay has each plate's token re-project it (TokenView.update_plate) with
## the viewport's current camera; no camera (a bare scene, validate_scenes) hides them.
##
## The overlay mirrors the visibility of the 3D node it is parented to (the world), since a CanvasLayer does not inherit
## visibility from a Node3D: the lobby hides the world, and the plates go with it.

const PLATE_SCENE := preload("res://src/world/token_draw.tscn")


func _ready() -> void:
	# Run after the views moved and after WorldInput turned the camera this frame (they process in tree order at the
	# default priority).
	process_priority = 100
	var host := get_parent() as Node3D
	if host != null:
		host.visibility_changed.connect(_sync_visibility.bind(host))
		_sync_visibility(host)


## A new plate drawing `view`'s over-head furniture; hidden until the view first projects it. The view owns it (frees
## it when it leaves the tree).
func add_plate(view: TokenView) -> TokenDraw:
	var plate: TokenDraw = PLATE_SCENE.instantiate()
	plate.view = view
	plate.visible = false
	add_child(plate)
	return plate


## Live plates (not queued for deletion), for tests and tools.
func plates() -> Array[TokenDraw]:
	var out: Array[TokenDraw] = []
	for child in get_children():
		if child is TokenDraw and not child.is_queued_for_deletion():
			out.append(child)
	return out


func _process(delta: float) -> void:
	var camera := get_viewport().get_camera_3d()
	for child in get_children():
		var plate := child as TokenDraw
		if plate == null or plate.is_queued_for_deletion():
			continue
		if is_instance_valid(plate.view):
			plate.view.update_plate(camera, delta)
		else:
			plate.visible = false


func _sync_visibility(host: Node3D) -> void:
	visible = host.is_visible_in_tree()
