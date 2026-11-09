class_name MapFixtures
extends RefCounted
## Shared builders of the map / ground tests (like FakeNet for the net tests): polygons, ground-only MapModels, the real
## hearthfield map, and a GroundView in the tree. Not a test file itself (the runner only loads test_*.gd).

## A few plain ground colours for the tests, {name: hex}: a meadow green, a dry yellow, a road amber, earth, cobble and planks brown.
const COLOURS := {
	"meadow": "#29a337",
	"dry_grass": "#ffb347",
	"dirt_road": "#e5a824",
	"packed_earth": "#9c8a5e",
	"cobble": "#c9b380",
	"wood_planks": "#7a5230",
}


## The 12 "Rim shade" ring colours of Hearthfield (colorZones "Rim shade 1" .. "Rim shade 12" in shared/maps/hearthfield/hearthfield.json), lightest first:
## (D21 in .claude/design/forest/DECISIONS.md).
const RIM_SHADE := ["#3e6231", "#3a5c2e", "#36552a", "#324f27", "#2e4924", "#2a4320", "#263d1d", "#23371a", "#1f3117", "#1b2b14", "#182511", "#14200e"]


## The axis-aligned square with corner (x, y) and side `size`, in server px.
static func square(x: float, y: float, size: float) -> PackedVector2Array:
	return PackedVector2Array([Vector2(x, y), Vector2(x + size, y), Vector2(x + size, y + size), Vector2(x, y + size)])


## `points` walked the other way round.
static func reversed(points: PackedVector2Array) -> PackedVector2Array:
	var out := points.duplicate()
	out.reverse()
	return out


## Puts the rig of the (top-down) look at 1 world px = 1 screen px, so a billboard texel is a screen px at the focus again.
static func unit_zoom(rig: CameraRig) -> void:
	rig.set_user_zoom(1.0 / rig.look.zoom, true)


## A map with only ground zones: `zones` is a list of [points, color] or [points, color, extra], `extra` a Dictionary of optional zone fields (`feather`, `edge`).
static func ground_map(zones: Array) -> MapModel:
	var map := MapModel.new()
	for zone in zones:
		var entry := {"points": zone[0], "color": zone[1]}
		if zone.size() > 2:
			entry.merge(zone[2])
		map.ground.append(entry)
	return map


## The real client map `map_id` (default hearthfield) from the repo's shared/ folder (Config.shared_dir, the folder the game itself reads
## /maps/ from in dev), or null when the tests run outside the repo.
static func real_map(map_id: String = "hearthfield") -> MapModel:
	if Config.shared_dir == "":
		return null
	var path := Config.shared_dir.path_join("maps/%s/%s.client.json" % [map_id, map_id])
	if not FileAccess.file_exists(path):
		return null
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	return MapModel.from_dict(data) if data is Dictionary else null


## The plain test colour `name` (COLOURS).
static func colour(name: String) -> Color:
	return Color(COLOURS[name])


## Total area of the triangles of a feather skirt (GroundMeshBuilder.skirt_triangles), in server px squared.
static func skirt_area(skirt: Dictionary) -> float:
	var p: PackedVector2Array = skirt["points"]
	var i: PackedInt32Array = skirt["indices"]
	var total := 0.0
	for t in range(0, i.size(), 3):
		total += absf((p[i[t + 1]] - p[i[t]]).cross(p[i[t + 2]] - p[i[t]])) / 2.0
	return total


## A test that cannot run here because the repo's `what` ("shared data" / "map data") is not there: it passes with a note (the runner reads a test without
## assertions as aborted).
static func skip_note(test: TestCase, what: String) -> void:
	test.assert_true(true, "%s not present (running outside the repo), skipped" % what)


## A GroundView child of `parent`; also remembered in `keep`, which the test hands to free_nodes() in its after_each().
static func ground_view(parent: Node, keep: Array[Node]) -> GroundView:
	var view: GroundView = load("res://src/world/ground_view.tscn").instantiate()
	parent.add_child(view)
	keep.append(view)
	return view


## Frees every node of `keep` (and empties it); the frame lets the queued frees happen.
static func free_nodes(keep: Array[Node], tree: SceneTree) -> void:
	for node in keep:
		node.queue_free()
	keep.clear()
	await tree.process_frame
