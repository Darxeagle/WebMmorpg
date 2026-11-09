class_name OverviewRender
extends RefCounted
## The offscreen top-down render of a map the tools share: a SubViewport with an ORTHOGRAPHIC camera straight above the world and the REAL GroundView drawn with a map look (ground tier
## shaders, the parchment grade, roofs, marks), no entities, no decor, no HUD. tools/map_overview.tscn takes one picture of it (a whole map or a region); tools/bake_map.tscn takes one per
## tile of the baked pyramid (MapBake). Screen right is server +x, screen down is server +y (the 2D layout, unmirrored).

const GROUND_SCENE := "res://src/world/ground_view.tscn"
## The camera hangs this high over the ground (px; an orthographic view has no perspective, so only near / far matter).
const CAMERA_HEIGHT_PX := 8000.0


## Builds the render inside `parent`: {viewport, camera, ground}. `baked` lets the GroundView show a baked pyramid when one is fresh (the
## tools render LIVE by default: the bake tool must, and the overview is the picture to compare against). `frame_gain` is the screen vignette's strength (1 = as live, 0 = none: the bake).
static func make(parent: Node, map: MapModel, look: MapLook, image_size: Vector2i, tier: int, baked: bool = false, frame_gain: float = 1.0) -> Dictionary:
	var viewport := SubViewport.new()
	viewport.size = image_size
	viewport.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	parent.add_child(viewport)
	var camera := Camera3D.new()
	camera.environment = look.make_environment(RenderingServer.get_default_clear_color())
	camera.projection = Camera3D.PROJECTION_ORTHOGONAL
	camera.keep_aspect = Camera3D.KEEP_HEIGHT
	camera.near = 0.1
	camera.far = WorldSpace.units(CAMERA_HEIGHT_PX * 2.0)
	viewport.add_child(camera)
	var ground: GroundView = load(GROUND_SCENE).instantiate()
	ground.allow_bake = baked
	viewport.add_child(ground)
	ground.set_frame_gain(frame_gain)
	ground.set_quality(tier)
	ground.set_look(look, false)
	ground.set_map(map)
	return {"viewport": viewport, "camera": camera, "ground": ground}


## Points `camera` straight down at the world rectangle `frame` (server px): its height is the rectangle's.
static func frame_camera(camera: Camera3D, frame: Rect2) -> void:
	camera.size = WorldSpace.units(frame.size.y)
	camera.global_transform = WorldSpace.top_down_pose(frame.get_center(), CAMERA_HEIGHT_PX)
