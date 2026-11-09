extends Node
## Runtime loader for the art-token PNGs (/art-cache/...) and compiled map JSON (/maps/...).
## (Autoload: no class_name on purpose.)
##
## Replaces the web client's spriteCache.js + MapModel.load's fetch(). Server-side art links are
## root-relative paths ("/art-cache/<driveId>.png") that the static host serves, so a native client
## resolves them in this order: in-memory cache -> local repo shared/ dir (dev) -> user:// disk cache
## -> HTTP from Config.static_base. Absolute http(s) URLs (quest illustrations) skip the first two.
##
## Tinting needs no recoloring cache here: blob PNGs are white silhouettes, so the token billboard shader multiplies
## them by a colour uniform (BillboardBody's halo_color), which is what spriteCache.getTintedSprite's offscreen canvas did.
##
## Every decoded image gets fix_alpha_edges() + mipmaps: the art is straight alpha with near-black RGB under transparent
## texels, and minifying a 3D billboard would otherwise bleed that black into dark fringes.
##
## Animated sprite sets (SpriteSetDef) ride on the same machinery: /sprites/index.json maps an art url (the imageLink a token
## already has) to the set.json that replaces it, set.json is fetched and parsed once per session, and its sheets are ordinary
## textures (get_texture). sprite_set_for() is polled every frame like get_texture() and is null while loading, unknown or
## invalid: the token then keeps its static art. A monster's template can also name its set (NpcSpawn `sprite.set`, sprite_set_by_id): then
## /sprites/<id>/set.json is loaded directly and the index is not asked.

## Emitted after a texture finished loading asynchronously (never for synchronous local hits).
signal texture_loaded(url: String)

## A failed load retries after this delay instead of hammering the host every frame (same 3s the web client used).
const RETRY_DELAY_MS := 3000.0
const MAX_CONCURRENT_REQUESTS := 6
const CACHE_DIR := "user://asset_cache"
## The sprite set index is asked for once per session; a failed fetch (no index published = no sets) is retried after this long.
const INDEX_RETRY_MS := 60000.0
const SPRITE_INDEX_PATH := "/sprites/index.json"
## The one set every player wears, bundled with the client (set.json plus its hashed, imported atlas) under
## res://assets/player/<id>/: the id is Config.player_set (default "warlord"; `--player-set=<id>` picks another bundled one).
## Absent until the art exists: players then keep their static sprite. Used the moment the files are there.
const PLAYER_SET_DIR := "res://assets/player/"

signal _slot_freed

var _textures: Dictionary = {}      # url -> Texture2D
var _failed_at: Dictionary = {}     # url -> client ms of the last failure (art, and the sprite index / set.json paths)
var _loading: Dictionary = {}       # url -> true while a coroutine is working on it (same keys)
var _active_requests := 0
## The last failure of every URL that has failed and not succeeded since (url -> NetHttp.failure_text): the FPS overlay shows the map's, so a black world explains itself.
var failures := {}

var _sprite_index: Dictionary = {}  # art url -> set.json path; valid once _index_loaded
var _index_loaded := false
var _sets_by_art: Dictionary = {}   # art url -> SpriteSetDef, put there by put_sprite_set (tests, tools)
var _sets_by_path: Dictionary = {}  # set.json path -> SpriteSetDef: parsed from the host, and player_set_path() -> the bundled set (null when absent)
var _sets_rejected: Dictionary = {} # set.json path -> true: it broke a rule, not asked for again this session
var _bad_sheets: Dictionary = {}    # sheet url -> true: its size is not what set.json declares
var _json_fetcher := Callable()     # test seam: replaces the HTTP fetch of index.json / set.json


## Returns the texture for `url`, or null while it is still loading / recently failed / url is empty.
## Safe to call every frame: the first call kicks off the load, later calls are a dictionary lookup.
func get_texture(url: String) -> Texture2D:
	if url == "":
		return null
	var cached: Texture2D = _textures.get(url)
	if cached != null:
		return cached
	if not _can_fetch(url, RETRY_DELAY_MS):
		return null

	# Art bundled in the project (the player's sprite set) is a normal imported texture: mipmaps on, nothing to decode here.
	if url.begins_with("res://"):
		var bundled: Texture2D = load(url) as Texture2D if ResourceLoader.exists(url) else null
		if bundled != null:
			_textures[url] = bundled
		else:
			_failed_at[url] = Clock.now_ms()
		return bundled

	# Local files decode synchronously, so a dev run never shows a "loading" frame for them.
	var local := _read_local(url)
	if not local.is_empty():
		var tex := _texture_from_bytes(local)
		if tex != null:
			_textures[url] = tex
			return tex
		_failed_at[url] = Clock.now_ms()
		return null

	_loading[url] = true
	_load_texture_async(url)
	return null


## Fetches and parses a JSON document. Returns the parsed Variant, or null on any failure. `quiet` skips the warning for a
## failed request (for files that are expected to be absent, such as the sprite set index).
func fetch_json(path: String, quiet := false) -> Variant:
	var bytes := await fetch_bytes(path, quiet)
	if bytes.is_empty():
		return null
	return JSON.parse_string(bytes.get_string_from_utf8())


## Raw bytes for a server path or absolute URL; empty array on failure.
func fetch_bytes(path: String, quiet := false) -> PackedByteArray:
	var local := _read_local(path)
	if not local.is_empty():
		return local

	var cache_file := _cache_path(path)
	if FileAccess.file_exists(cache_file) and not _is_volatile(path):
		var cached := FileAccess.get_file_as_bytes(cache_file)
		if not cached.is_empty():
			return cached

	var url := path if path.begins_with("http") else Config.static_base + path
	var body := await _http_get(url, quiet, path.begins_with("/maps/"))
	if not body.is_empty() and not _is_volatile(path):
		_write_cache(cache_file, body)
	return body


func _load_texture_async(url: String) -> void:
	var bytes := await fetch_bytes(url)
	_loading.erase(url)
	var tex: Texture2D = _texture_from_bytes(bytes) if not bytes.is_empty() else null
	if tex == null:
		_failed_at[url] = Clock.now_ms()
		return
	_failed_at.erase(url)
	_textures[url] = tex
	texture_loaded.emit(url)


## `urgent` requests (the map's own files: client.json, its bake manifest and tiles, the registries) do not wait for a free slot: behind a queue of sprite downloads the map
## arrived many seconds late on a phone, and the world stayed black (ground only) until it did. The browser still limits the real connections.
func _http_get(url: String, quiet := false, urgent := false) -> PackedByteArray:
	while not urgent and _active_requests >= MAX_CONCURRENT_REQUESTS:
		await _slot_freed
	_active_requests += 1

	var req := NetHttp.new_request()   # a web build never decodes gzip itself (the browser has)
	add_child(req)
	var body := PackedByteArray()
	if req.request(url) == OK:
		var res: Array = await req.request_completed
		# res = [result, response_code, headers, body]
		if int(res[0]) == HTTPRequest.RESULT_SUCCESS and int(res[1]) >= 200 and int(res[1]) < 300:
			body = res[3]
			failures.erase(url)
		else:
			failures[url] = NetHttp.failure_text(url, int(res[0]), int(res[1]))
			if not quiet:
				push_warning("Assets: GET %s failed (result=%s, http=%s)" % [url, res[0], res[1]])
	elif not quiet:
		push_warning("Assets: could not start GET %s" % url)
	req.queue_free()

	_active_requests -= 1
	_slot_freed.emit()
	return body


## Dev shortcut: /art-cache/x.png, /maps/... and /sprites/... straight from <repo>/shared.
func _read_local(path: String) -> PackedByteArray:
	if Config.shared_dir == "" or not path.begins_with("/"):
		return PackedByteArray()
	if not (path.begins_with("/art-cache/") or path.begins_with("/maps/") or path.begins_with("/sprites/")):
		return PackedByteArray()
	var file := Config.shared_dir.path_join(path.substr(1)).simplify_path()
	# Stay inside shared/ even if the server ever hands us a path with "..".
	if not file.begins_with(Config.shared_dir):
		return PackedByteArray()
	if not FileAccess.file_exists(file):
		return PackedByteArray()
	return FileAccess.get_file_as_bytes(file)


## Map JSON is edited live in the map editor, and a sprite set's index.json / set.json are re-fetched every session (they are
## the small pointers; the atlas PNGs they name are content-hashed and immutable, so those stay cached). Never serve a stale
## disk-cache copy of either.
func _is_volatile(path: String) -> bool:
	return path.begins_with("/maps/") or (path.begins_with("/sprites/") and path.ends_with(".json"))


func _cache_path(path: String) -> String:
	return CACHE_DIR.path_join(path.md5_text())


func _write_cache(file_path: String, bytes: PackedByteArray) -> void:
	DirAccess.make_dir_recursive_absolute(CACHE_DIR)
	var f := FileAccess.open(file_path, FileAccess.WRITE)
	if f != null:
		f.store_buffer(bytes)
		f.close()


func _texture_from_bytes(bytes: PackedByteArray) -> Texture2D:
	if bytes.size() < 12:
		return null
	var img := Image.new()
	var err := ERR_FILE_UNRECOGNIZED
	if bytes[0] == 0x89 and bytes[1] == 0x50:                       # PNG
		err = img.load_png_from_buffer(bytes)
	elif bytes[0] == 0xFF and bytes[1] == 0xD8:                     # JPEG
		err = img.load_jpg_from_buffer(bytes)
	elif bytes[0] == 0x52 and bytes[1] == 0x49 and bytes[8] == 0x57:  # RIFF....WEBP
		err = img.load_webp_from_buffer(bytes)
	if err != OK:
		return null
	return texture_from_image(img)


## The one way world art becomes a texture: straight-alpha art has near-black colour under its transparent edge, so blend
## that edge's colour outward (otherwise filtering and mipmaps fringe it dark) and build the mipmaps the billboards sample.
func texture_from_image(img: Image) -> Texture2D:
	if img.get_format() == Image.FORMAT_RGBA8:
		img.fix_alpha_edges()
	img.generate_mipmaps()
	return ImageTexture.create_from_image(img)


# --- animated sprite sets ---------------------------------------------------------------------------------------------

## The set that replaces the static art at `art_url` (the imageLink a token carries), or null: no art url, the index is not
## here yet (it is fetched on the first call, once per session), no set is published for that art, or its set.json is still
## downloading / broke a rule (one warning, static art is used). Safe to call every frame: after the first call it is a few
## dictionary lookups. The set's sheets are NOT loaded by this; ask sprite_sheet() for them.
func sprite_set_for(art_url: String) -> SpriteSetDef:
	if art_url == "":
		return null
	var put: SpriteSetDef = _sets_by_art.get(art_url)
	if put != null:
		return put
	if not _index_loaded:
		_request_sprite_index()
		return null
	var set_path: String = _sprite_index.get(art_url, "")
	if set_path == "":
		return null
	var def: SpriteSetDef = _sets_by_path.get(set_path)
	if def == null:
		_request_sprite_set(set_path)
	return def


## The set with id `set_id` (NpcSpawn `sprite.set`: /sprites/<id>/set.json), or null while it is downloading, unknown or invalid (the token then keeps its
## static art). Not through the index: the server named the set. Safe to call every frame, like sprite_set_for().
func sprite_set_by_id(set_id: String) -> SpriteSetDef:
	if not SpriteSetDef.is_valid_id(set_id):
		return null
	var set_path := "/sprites/%s/set.json" % set_id
	var def: SpriteSetDef = _sets_by_path.get(set_path)
	if def == null:
		_request_sprite_set(set_path)
	return def


## Sheet `index` of `def` as a texture, or null while it is still loading, failed, or is not the size set.json declares
## (then it is never used: the cells would be misaddressed; one warning). Polled like get_texture().
func sprite_sheet(def: SpriteSetDef, index: int) -> Texture2D:
	var url := def.sheet_url(index)
	if _bad_sheets.has(url):
		return null
	var tex := get_texture(url)
	if tex != null and Vector2i(tex.get_size()) != def.sheet_size(index):
		_bad_sheets[url] = true
		push_warning("Assets: sprite sheet %s is %s but set.json declares %s: the set is not used" % [url, tex.get_size(), def.sheet_size(index)])
		return null
	return tex


## The set.json of a bundled player set: res://assets/player/<id>/set.json for `id` (default: Config.player_set). The id is checked
## against the contract's id pattern before it becomes part of a path; an invalid one falls back to the default set with a warning.
func player_set_path(id: String = "") -> String:
	var sid := id if id != "" else Config.player_set
	if not SpriteSetDef.is_valid_id(sid):
		push_warning("Assets: %s is not a valid set id: using the %s player set" % [var_to_str(sid), Config.DEFAULT_PLAYER_SET])
		sid = Config.DEFAULT_PLAYER_SET
	return "%s%s/set.json" % [PLAYER_SET_DIR, sid]


## The set every player wears (player_set_path()), or null while the bundled files are absent or invalid (players then keep the
## static sprite). Looked up once per session (per set id).
func player_sprite_set() -> SpriteSetDef:
	var path := player_set_path()
	if not _sets_by_path.has(path):
		_sets_by_path[path] = _load_bundled_set(path)
	return _sets_by_path[path]


## Registers a set for `art_url` without any network (tests, the UI sheet, the gallery): `sheets` are its textures in sheet
## order, already finished (texture_from_image).
func put_sprite_set(art_url: String, def: SpriteSetDef, sheets: Array[Texture2D]) -> void:
	_register_set(_sets_by_art, art_url, def, sheets)


## Registers a set under its id without any network (what sprite_set_by_id(id) returns): tests, the UI sheet, the gallery.
func put_sprite_set_by_id(set_id: String, def: SpriteSetDef, sheets: Array[Texture2D]) -> void:
	_register_set(_sets_by_path, "/sprites/%s/set.json" % set_id, def, sheets)


## Same for the player set (what player_sprite_set() returns from then on).
func put_player_sprite_set(def: SpriteSetDef, sheets: Array[Texture2D]) -> void:
	_register_set(_sets_by_path, player_set_path(), def, sheets)


## Test seam: the player has NO set from now on (it wears the static fallback sprite) although the real one is bundled, so the
## world tests that assert the static player path do not depend on the shipped art. clear_sprite_sets() undoes it.
func put_no_player_sprite_set() -> void:
	_sets_by_path[player_set_path()] = null


## Forgets every set, the index and what was learned about them (tests; the textures stay cached like all art).
func clear_sprite_sets() -> void:
	_sprite_index.clear()
	_index_loaded = false
	_sets_by_art.clear()
	_sets_by_path.clear()
	_sets_rejected.clear()
	_bad_sheets.clear()
	_json_fetcher = Callable()
	for table in [_failed_at, _loading]:
		for url in table.keys():
			if String(url).begins_with("/sprites/"):
				table.erase(url)


## Replaces the HTTP fetch of index.json / set.json with `fetcher(path) -> Variant` (parsed JSON or null); tests count calls
## through it. An invalid Callable restores the real fetch.
func set_sprite_json_fetcher(fetcher: Callable) -> void:
	_json_fetcher = fetcher


## The index document -> {art url: set.json path}, or null when it is not a format-1 index. An empty "sets" is a valid index.
func parse_sprite_index(data: Variant) -> Variant:
	if not data is Dictionary:
		return null
	var format: Variant = data.get("format")
	if not ((format is int or format is float) and int(format) == SpriteSetDef.FORMAT) or not data.get("sets") is Dictionary:
		return null
	var index := {}
	for art in data["sets"]:
		var set_path: Variant = data["sets"][art]
		if art is String and art != "" and set_path is String and set_path != "":
			index[art] = set_path
	return index


# Remembers `def` under `key` in `table` and the textures of its sheets (in sheet order) under the sheets' urls.
func _register_set(table: Dictionary, key: String, def: SpriteSetDef, sheets: Array[Texture2D]) -> void:
	table[key] = def
	for i in mini(sheets.size(), def.sheet_count()):
		_textures[def.sheet_url(i)] = sheets[i]


# Whether `path` may be asked for now: nothing is downloading it, and its last failure (if any) is older than `retry_ms`.
func _can_fetch(path: String, retry_ms: float) -> bool:
	if _loading.has(path):
		return false
	return not _failed_at.has(path) or Clock.now_ms() - float(_failed_at[path]) >= retry_ms


func _request_sprite_index() -> void:
	if _can_fetch(SPRITE_INDEX_PATH, INDEX_RETRY_MS):
		_loading[SPRITE_INDEX_PATH] = true
		_load_sprite_index()


func _load_sprite_index() -> void:
	var data: Variant = await _fetch_sprite_json(SPRITE_INDEX_PATH)
	_loading.erase(SPRITE_INDEX_PATH)
	var index: Variant = parse_sprite_index(data)
	if index == null:
		_failed_at[SPRITE_INDEX_PATH] = Clock.now_ms()
		return
	_failed_at.erase(SPRITE_INDEX_PATH)
	_sprite_index = index
	_index_loaded = true


func _request_sprite_set(set_path: String) -> void:
	if not _sets_rejected.has(set_path) and _can_fetch(set_path, RETRY_DELAY_MS):
		_loading[set_path] = true
		_load_sprite_set(set_path)


func _load_sprite_set(set_path: String) -> void:
	var data: Variant = await _fetch_sprite_json(set_path)
	_loading.erase(set_path)
	if not data is Dictionary:
		_failed_at[set_path] = Clock.now_ms()
		return
	var def := _parse_set(data, set_path)
	if def == null:
		_sets_rejected[set_path] = true
		return
	_failed_at.erase(set_path)
	_sets_by_path[set_path] = def


func _fetch_sprite_json(path: String) -> Variant:
	if _json_fetcher.is_valid():
		return await _json_fetcher.call(path)
	# A missing index is the normal state until the first set is published: no warning for it, only for a missing set.json.
	return await fetch_json(path, path == SPRITE_INDEX_PATH)


# A parsed set.json -> its SpriteSetDef (sheets resolve next to `set_path`), or null with one warning naming every broken rule.
# Nulls are stripped first, like every document that crosses the network boundary.
func _parse_set(data: Dictionary, set_path: String) -> SpriteSetDef:
	var errors: Array[String] = []
	var def := SpriteSetDef.parse(Wire.strip_nulls(data), set_path.get_base_dir(), errors)
	if def == null:
		push_warning("Assets: sprite set %s is invalid and ignored (its static art is used): %s" % [set_path, "; ".join(errors)])
	return def


# A set shipped inside the project: set.json read from res:// and its sheets must be imported textures. Null (one warning
# when something is there but wrong) unless everything is usable.
func _load_bundled_set(set_path: String) -> SpriteSetDef:
	if not FileAccess.file_exists(set_path):
		return null
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(set_path))
	if not data is Dictionary:
		push_warning("Assets: %s is not a JSON object: the bundled sprite set is not used" % set_path)
		return null
	var def := _parse_set(data, set_path)
	if def == null:
		return null
	for i in def.sheet_count():
		if not ResourceLoader.exists(def.sheet_url(i)):
			push_warning("Assets: bundled sprite sheet %s is missing or not imported: the set is not used" % def.sheet_url(i))
			return null
	return def
