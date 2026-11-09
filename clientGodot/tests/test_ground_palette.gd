extends TestCase
## The ground colour palette (shared/maps/ground_palette.json, documentation for designers and tools: the client never reads it) and the guard that the
## removed ground material system stays removed from the client's sources.

const PALETTE_PATH := "maps/ground_palette.json"
## The classes that went with the materials (a ground zone is a polygon and a colour). No file of src/ or tests/ may name them again.
const DELETED_NAMES := ["GroundMaterials", "GroundLayers", "GroundTileDefs", "ParchmentEdges"]
const SOURCE_EXTENSIONS := ["gd", "gdshader", "gdshaderinc", "tscn", "tres"]
const SELF := "test_ground_palette.gd"


func _palette() -> Variant:
	if Config.shared_dir == "":
		return null
	var path := Config.shared_dir.path_join(PALETTE_PATH)
	if not FileAccess.file_exists(path):
		return null
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func test_the_palette_file_is_version_1_with_a_list_of_colours() -> void:
	if Config.shared_dir == "" or not FileAccess.file_exists(Config.shared_dir.path_join(PALETTE_PATH)):
		MapFixtures.skip_note(self, "shared data (ground_palette.json)")
		return
	var palette: Variant = _palette()
	assert_true(palette is Dictionary, "the palette is a JSON object")
	if not palette is Dictionary:
		return
	assert_eq(palette.get("version"), 1)
	assert_true(palette.get("colors") is Array, "`colors` is a list")
	assert_true((palette.get("colors", []) as Array).size() > 0, "and not empty")


func test_every_palette_colour_has_a_unique_id_a_label_and_a_hex_colour() -> void:
	var palette: Variant = _palette()
	if not palette is Dictionary:
		MapFixtures.skip_note(self, "shared data (ground_palette.json)")
		return
	var hex := RegEx.create_from_string("^#[0-9a-fA-F]{6}$")
	var ids := {}
	for i in (palette.get("colors", []) as Array).size():
		var entry: Variant = palette["colors"][i]
		assert_true(entry is Dictionary, "entry %d is an object" % i)
		if not entry is Dictionary:
			continue
		var id := String(entry.get("id", ""))
		assert_ne(id, "", "entry %d has an id" % i)
		assert_false(ids.has(id), "id `%s` is unique" % id)
		ids[id] = true
		assert_true(entry.get("label") is String and String(entry["label"]).strip_edges() != "", "`%s` has a label" % id)
		assert_true(entry.get("color") is String and hex.search(String(entry["color"])) != null, "`%s` has a #rrggbb colour (%s)" % [id, str(entry.get("color"))])
		assert_true(entry.get("note") is String, "`%s` has a note (a string, possibly short)" % id)


func test_the_client_never_loads_the_palette() -> void:
	# The palette is documentation: no CODE of the client names the file (a comment may point to it), so a map loads without fetching it.
	var offenders: Array[String] = []
	for path in _source_files("res://src"):
		for line in FileAccess.get_file_as_string(path).split("\n"):
			var code := line.strip_edges()
			if code.contains("ground_palette") and not code.begins_with("#") and not code.begins_with("//"):
				offenders.append(path)
				break
	assert_eq(offenders, [], "no code of src/ reads ground_palette.json")


func test_the_deleted_material_classes_are_gone_from_src_and_tests() -> void:
	var files: Array[String] = []
	files.append_array(_source_files("res://src"))
	files.append_array(_source_files("res://tests"))
	assert_true(files.size() > 100, "the guard really scans the sources (%d files)" % files.size())
	var offenders: Array[String] = []
	for path in files:
		if path.get_file() == SELF:
			continue
		var text := FileAccess.get_file_as_string(path)
		for name in DELETED_NAMES:
			if text.contains(name):
				offenders.append("%s mentions %s" % [path, name])
	assert_eq(offenders, [], "the material system stays removed")
	for name in ["ground_materials", "ground_layers", "ground_tile_defs", "parchment_edges"]:
		assert_false(FileAccess.file_exists("res://src/world/%s.gd" % name), "%s.gd is deleted" % name)


## Every source file under `dir` (res:// path), recursively.
func _source_files(dir: String) -> Array[String]:
	var out: Array[String] = []
	for file in DirAccess.get_files_at(dir):
		if file.get_extension() in SOURCE_EXTENSIONS:
			out.append(dir.path_join(file))
	for sub in DirAccess.get_directories_at(dir):
		out.append_array(_source_files(dir.path_join(sub)))
	return out
