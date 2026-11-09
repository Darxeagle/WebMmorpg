class_name WorldView
extends Node3D
## The game world as a 3D scene of camera-facing billboards. Listens to WorldModel's spawn/despawn signals and keeps
## exactly one view node per entity (retained-mode, unlike the web client's redraw-everything-every-frame canvas); every
## view then follows its own model each frame. Also owns the camera rig, which follows the local player.
##
## Drawing order is depth, not node order: the ground never writes depth and billboards sort back to front by their feet.
## Every world <-> screen conversion goes through WorldSpace / WorldPicker / world_to_screen;
## nothing outside them builds a Vector3 from a world point.
##
## The map LOOK (MapLook.PARCHMENT, the only one): on every map change it is handed to the camera rig and the ground, each BEFORE its set_map,
## so the first build already uses it (and the player's zoom restarts at its zoom). set_look swaps in a variant by hand (tools and tests) and rebuilds
## the ground of the current map.

const NPC_SCENE := preload("res://src/world/npc_actor_view.tscn")
const PLAYER_SCENE := preload("res://src/world/player_actor_view.tscn")
const RESOURCE_SCENE := preload("res://src/world/resource_node_view.tscn")
const ITEM_SCENE := preload("res://src/world/ground_item_view.tscn")
const SHOT_SCENE := preload("res://src/world/shot_view.tscn")

## Where the plate-occlusion test aims, px above a unit's feet: low on the body.
const OCCLUSION_PROBE_UP_PX := 16.0

var _session: Session = null
var _state: GameState = null
var _views: Dictionary = {}   # kind -> { id -> Node }
var _self_view: PlayerActorView = null
var _picker: WorldPicker = null
## The map the ground currently shows, and the look it draws it with.
var _map: MapModel = null
var _look: MapLook = MapLook.PARCHMENT
## A token style a tool or test forced (set_token_style) until the next map change; null = the look's own (and the --tokens override).
var _token_style_override: TokenStyle = null
## The world zoom the token style was last applied for, and how far the zoom may drift from it before the bodies are redone (relative).
var _token_zoom := 1.0
const TOKEN_ZOOM_TOLERANCE := 0.03

@onready var _rig: CameraRig = %CameraRig
@onready var _ground: GroundView = %Ground
@onready var _decals: DecalsLayer = %Decals
@onready var _effects: EffectsLayer = %Effects
@onready var _layers := {
	WorldModel.KIND_NODE: %ResourceNodes,
	WorldModel.KIND_ITEM: %GroundItems,
	WorldModel.KIND_NPC: %Npcs,
	WorldModel.KIND_PLAYER: %Players,
	WorldModel.KIND_PROJECTILE: %Shots,
	WorldModel.KIND_SKILLSHOT: %Shots,
}
@onready var _self_layer: Node3D = %SelfLayer
@onready var _input: WorldInput = %Input
@onready var _shadows: ShadowBatch = %Shadows
@onready var _overlay: WorldOverlay = %Overlay

## The camera rig (focus, zoom) and its camera; only valid after _ready.
var rig: CameraRig:
	get:
		return _rig
var camera: Camera3D:
	get:
		return _rig.camera


func _ready() -> void:
	_rig.zoom_changed.connect(_on_zoom_changed)
	set_active(false)


func bind(session: Session) -> void:
	_session = session
	_state = session.state
	var world := _state.world
	world.entity_added.connect(_on_entity_added)
	world.entity_removed.connect(_on_entity_removed)
	world.entities_cleared.connect(_clear_entities)
	world.map_changed.connect(_on_map_changed)
	_decals.bind(_state, session.hotbar_controller)
	_effects.bind(_state)
	_state.self_player_changed.connect(_on_self_player_changed)
	_picker = WorldPicker.new(_rig.camera, _views)
	_input.setup(_picker, _rig, session)
	if world.map != null:
		_on_map_changed(world.map)


## The world is only shown/ticked while a character is in play (lobby screens cover the same window).
func set_active(active: bool) -> void:
	visible = active
	process_mode = Node.PROCESS_MODE_INHERIT if active else Node.PROCESS_MODE_DISABLED
	_rig.set_current(active)
	if not active:
		_on_map_changed(null)


## A map arrives (null = none): the look goes to the camera and the ground first, then the map itself.
func _on_map_changed(map: MapModel) -> void:
	_map = map
	_token_style_override = null
	_look = MapLook.PARCHMENT
	_rig.set_look(_look)
	_apply_token_style()
	_ground.set_look(_look, false)   # stored only: set_map below builds once, with it
	_ground.set_map(map)


## Draws the current map with `look` instead of MapLook.PARCHMENT (tools, tests), until the next map change. The ground
## rebuilds once, the camera takes the zoom and the background.
func set_look(look: MapLook) -> void:
	_look = look if look != null else MapLook.PARCHMENT
	_rig.set_look(_look)
	_apply_token_style()
	_ground.set_look(_look)   # rebuilds the map it already holds


## The look the world is drawn with now.
func current_look() -> MapLook:
	return _look


## The token style a look is drawn with: the `--tokens=` override (Config.token_style, a TokenStyle id) when it names a known style, else the look's own
## (TokenStyle.DEFAULT in the shipped look).
static func token_style_for(look: MapLook) -> TokenStyle:
	if Config.token_style != "auto" and TokenStyle.is_known(Config.token_style):
		return TokenStyle.for_id(Config.token_style)
	return look.tokens if look != null else TokenStyle.DEFAULT


## Draws the tokens (and their ground shadows) in `style` on the current map and look, until the next map change; null = back to the look's own.
## For tools and tests: the ground is not rebuilt.
func set_token_style(style: TokenStyle) -> void:
	_token_style_override = style
	_apply_token_style()


# Hands the look's token style to every body (sprite shader uniforms) and to the shadow batch; the world zoom it is drawn at (the look's, times the
# player's wheel zoom) pads the ink's quad and sets the width of a player's ring.
func _apply_token_style() -> void:
	var style := _token_style_override if _token_style_override != null else token_style_for(_look)
	_token_zoom = _rig.effective_zoom()
	BillboardBody.set_style(style, _token_zoom, get_tree() if is_inside_tree() else null)
	_shadows.set_style(style)


# The wheel zoom glides over a few frames: the bodies are re-padded (each one shows its picture again) only when the zoom moved more than
# TOKEN_ZOOM_TOLERANCE since the last time, and once it settles. The ink's quad has a texel of slack for the difference.
func _on_zoom_changed(zoom: float) -> void:
	if _rig.is_zoom_settled() or absf(zoom / maxf(_token_zoom, 1e-3) - 1.0) > TOKEN_ZOOM_TOLERANCE:
		_apply_token_style()


func _process(_delta: float) -> void:
	if _state == null or _state.self_player == null:
		return
	# The camera follows the player's interpolated position.
	_rig.follow(_state.self_player.position_at(Clock.now_ms(), Clock.offset_ms))
	_update_occlusion()


# --- camera, picking, projection ----------------------------------------------------------------------------------

## Server position the camera is looking at.
func camera_focus() -> Vector2:
	return _rig.focus


## What is under a screen point (viewport coordinates): the entity and the ground point. Needs bind() first.
func pick_at(screen: Vector2) -> WorldPicker.Pick:
	return _picker.pick(screen)


## Screen point (viewport coordinates, the space of event.position and Control rects) of the pixel `up_px` above the feet
## of a billboard standing on `world_pos`; null when it is behind the camera.
func world_to_screen(world_pos: Vector2, up_px: float = 0.0) -> Variant:
	return WorldSpace.to_screen(_rig.camera, world_pos, up_px)


# --- plate occlusion ---------------------------------------------------------------------------------------------

# A unit hidden behind a resource node (a tree) should not keep its name and bars floating in the open: tell every token
# whether a tree is drawn over it, and its plate fades. Pure CPU geometry (no depth readback). The look draws no walls and
# there is no line of sight: a tree only fades the plate of a unit it is drawn over (_is_covered_flat).
func _update_occlusion() -> void:
	var frame := WorldSpace.billboard_frame(_rig.camera.global_basis)
	var scenery: Array = []
	for node_view in (_views.get(WorldModel.KIND_NODE, {}) as Dictionary).values():
		if is_instance_valid(node_view) and not node_view.is_queued_for_deletion():
			scenery.append(node_view)
	for kind in [WorldModel.KIND_NPC, WorldModel.KIND_PLAYER, WorldModel.KIND_ITEM]:
		for view in (_views.get(kind, {}) as Dictionary).values():
			_occlude(view as TokenView, frame, scenery)
	if _self_view != null:
		_occlude(_self_view, frame, scenery)


func _occlude(view: TokenView, frame: Basis, scenery: Array) -> void:
	if not is_instance_valid(view) or view.is_queued_for_deletion() or not view.is_bound():
		return
	var probe := WorldSpace.billboard_point(view.ground_position(), frame, OCCLUSION_PROBE_UP_PX)
	view.set_occluded(_is_covered_flat(view.ground_position(), WorldSpace.to_world(probe), scenery))


## Straight down nothing is between the camera and a unit, and the look draws no walls or forest solids, so
## the only thing that covers a unit is a tree (resource node) sprite DRAWN OVER it: the 2D order, a larger feet y is on top. Covered = the unit's probe
## (`probe`, server px, OCCLUSION_PROBE_UP_PX up its sprite) lies inside a node's pick rect and that node's feet are further down than the unit's.
func _is_covered_flat(feet: Vector2, probe: Vector2, scenery: Array) -> bool:
	for node_view in scenery:
		var node_feet: Vector2 = (node_view as TokenView).ground_position()
		if node_feet.y <= feet.y:
			continue
		var rect: Rect2 = (node_view as TokenView).pick_rect_px()
		if rect.size == Vector2.ZERO:
			continue
		var rel := probe - node_feet
		if rect.has_point(Vector2(rel.x, -rel.y)):   # the rect is foot-relative with y UP, server y points down
			return true
	return false


# --- entity views -----------------------------------------------------------------------------------------------

func _on_entity_added(kind: StringName, model: Object) -> void:
	var view: Node = null
	match kind:
		WorldModel.KIND_NPC:
			var npc_view: NpcActorView = NPC_SCENE.instantiate()
			_add_view(kind, (model as NpcModel).id, npc_view)
			npc_view.bind(model as NpcModel, _state)
			view = npc_view
		WorldModel.KIND_PLAYER:
			var player_view: PlayerActorView = PLAYER_SCENE.instantiate()
			_add_view(kind, (model as PlayerModel).id, player_view)
			player_view.bind_player(model as PlayerModel, _state, false)
			view = player_view
		WorldModel.KIND_NODE:
			var node_view: ResourceNodeView = RESOURCE_SCENE.instantiate()
			_add_view(kind, (model as ResourceNodeModel).id, node_view)
			node_view.bind(model as ResourceNodeModel, _state)
			view = node_view
		WorldModel.KIND_ITEM:
			var item_view: GroundItemView = ITEM_SCENE.instantiate()
			_add_view(kind, (model as GroundItemModel).id, item_view)
			item_view.bind(model as GroundItemModel, _state)
			view = item_view
		WorldModel.KIND_PROJECTILE:
			var shot: ShotView = SHOT_SCENE.instantiate()
			_add_view(kind, (model as ProjectileModel).id, shot)
			shot.bind_projectile(model as ProjectileModel, _state)
			view = shot
		WorldModel.KIND_SKILLSHOT:
			var skillshot: ShotView = SHOT_SCENE.instantiate()
			_add_view(kind, (model as SkillshotModel).id, skillshot)
			skillshot.bind_skillshot(model as SkillshotModel, _state)
			view = skillshot
	if view == null:
		push_warning("WorldView: no view for entity kind %s" % kind)


func _add_view(kind: StringName, id: int, view: Node) -> void:
	var by_id: Dictionary = _views.get_or_add(kind, {})
	# A respawn of the same id replaces the old view instead of stacking a duplicate.
	var old: Node = by_id.get(id)
	if old != null:
		old.queue_free()
	by_id[id] = view
	# A token takes its plate from the overlay on entering the tree; every view (tokens and shots) casts a blob shadow.
	if view is TokenView:
		(view as TokenView).overlay = _overlay
	(_layers[kind] as Node).add_child(view)
	_shadows.track(view as Node3D)


func _on_entity_removed(kind: StringName, id: int) -> void:
	var by_id: Dictionary = _views.get(kind, {})
	var view: Node = by_id.get(id)
	if view != null:
		view.queue_free()
		by_id.erase(id)


func _clear_entities() -> void:
	for kind in _views:
		for view in (_views[kind] as Dictionary).values():
			(view as Node).queue_free()
	_views.clear()


func _on_self_player_changed(player: PlayerModel) -> void:
	if _self_view != null:
		_self_view.queue_free()
	_self_view = PLAYER_SCENE.instantiate()
	_self_view.overlay = _overlay
	_self_layer.add_child(_self_view)
	_shadows.track(_self_view)
	_self_view.bind_player(player, _state, true)
