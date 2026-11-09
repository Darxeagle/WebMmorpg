class_name WorldStage
extends SubViewportContainer
## The UI sheet's "WORLD TOKENS" stage: the real world scene (world.tscn, a WorldView) playing a tiny offline session in a
## SubViewport of its own (own_world_3d, a fixed 960x540), so the sheet can show the 3D world's prefabs together:
## a ground with a wall, NPCs of every hostility colour (one of them selected), the local player and another player, an
## available and a depleted resource node, loot, a shot, a server AoE ring and the armed aim reticle.
##
## Four of the NPCs are animated: their art url has a synthetic sprite set behind it (ProcSpriteSet, built in code, no art),
## so they draw cells of an atlas whose hue and wedge say where each faces: a walker, one winding up an attack at the other
## player, one gathering from a tree, and one standing and looking at screen-left (the east row flipped). The leg of the
## walker is so slow it hardly leaves its spot (the stage never ends; the cycle plays at half rate).
##
## Nothing here builds a view. The stage binds the WorldView to a throwaway Session and feeds that session's models
## (WorldModel.add_npc & co, what the packet handlers do), so every token, plate, shadow and marker is created and wired
## by the code the game runs: WorldView._add_view hands out the overlay and tracks the shadow batch, DecalsLayer draws the
## AoE ring and the reticle, GroundView builds the map. No network, no server; without the static art the NPCs and nodes
## show their fallback discs, which is a valid sample.
##
## Like the rest of the sheet it is only filled when asked: populate() (ui_sheet.gd calls it from its F6 pass). Until then
## the stage is an empty world.

## Server position the camera looks at (the local player stands there); every sample sits around it.
const FOCUS := Vector2(1000.0, 1000.0)
const SELF_ID := 1
const OTHER_PLAYER_ID := 42
## NPC ids are negative. The aggressive Keltir is the selected target.
const SELECTED_NPC_ID := -4
## The sample ground-targeted skill whose reticle is armed.
const AIM_SKILL_ID := 3
## How long the sample AoE ring lives (server ms): long enough that a sheet left open does not lose it.
const INDICATOR_LIFETIME_MS := 30.0 * 86400.0 * 1000.0

## The art url the animated samples share; ProcSpriteSet registers their synthetic set under it.
const ANIMATED_ART := "/sheet/animated_sample.png"
const ANIMATED_CELL := Vector2i(64, 64)
## How long the walking sample's leg is (px): so long, and lasting so many days, that it hardly leaves its spot.
const WALK_LEG_PX := 100000.0
## The sample tree the gatherer works on.
const GATHERED_NODE_ID := 5

## NpcSpawn fields of the sample NPCs, "at" being the offset from FOCUS: a friendly one with a quest glyph (any non-Monster
## is green), a neutral monster (yellow) and two aggressive ones (red), then the animated ones ("anim" is what they are caught
## doing, see _animate; the spawn packet ignores it).
const NPCS := [
	{"objectId": -1, "name": "Elder Mara", "kind": "Civilian", "level": 10, "hp": 90, "maxHp": 90,
			"questIndicator": "GoldExclamation", "at": Vector2(-380, -125)},
	{"objectId": -2, "name": "Boar", "kind": "Monster", "canAggro": false, "level": 3, "hp": 60, "maxHp": 60,
			"at": Vector2(-210, -125)},
	{"objectId": -3, "name": "Wolf", "kind": "Monster", "canAggro": true, "level": 5, "hp": 45, "maxHp": 60,
			"at": Vector2(-40, -125)},
	{"objectId": SELECTED_NPC_ID, "name": "Keltir", "kind": "Monster", "canAggro": true, "level": 5, "hp": 25, "maxHp": 40,
			"at": Vector2(130, -125)},
	{"objectId": -5, "name": "Walker", "kind": "Monster", "canAggro": true, "level": 4, "hp": 40, "maxHp": 40,
			"imageLink": ANIMATED_ART, "at": Vector2(-440, -60), "anim": "walk"},
	{"objectId": -6, "name": "Striker", "kind": "Monster", "canAggro": true, "level": 6, "hp": 70, "maxHp": 70,
			"imageLink": ANIMATED_ART, "at": Vector2(-440, 90), "anim": "attack"},
	{"objectId": -7, "name": "Gatherer", "kind": "Civilian", "level": 2, "hp": 30, "maxHp": 30,
			"imageLink": ANIMATED_ART, "at": Vector2(420, 90), "anim": "gather"},
	{"objectId": -8, "name": "Lookout", "kind": "Monster", "canAggro": false, "level": 3, "hp": 50, "maxHp": 50,
			"imageLink": ANIMATED_ART, "at": Vector2(200, 80), "anim": "face_west"},
]

var session: Session = null

@onready var world: WorldView = %World
@onready var _viewport: SubViewport = %SubViewport


func _ready() -> void:
	session = Session.new()
	add_child(session)
	world.bind(session)
	# A catalog, not a game: no click, key or camera turn reaches the stage (WorldInput is the only listener).
	world.get_node("%Input").process_mode = Node.PROCESS_MODE_DISABLED
	# One texel of art = one screen px at the player, like the game at its reference height: the camera frames this
	# viewport's own height instead of the game's 900 px.
	var rig := world.rig
	rig.view_height_px = float(_viewport.size.y)
	rig.start_zoom = 1.0   # the look is top-down at its own zoom (0.4): the stage keeps 1 world px = 1 screen px, whatever the map's look says
	rig.set_user_zoom(rig.home_user_zoom(), true)
	rig.apply_viewport_size()
	rig.follow(FOCUS)
	world.set_active(true)


## Fills the stage with the sample world; calling it again starts the session over. The stage must be in the tree.
func populate() -> void:
	var state := session.state
	state.begin_session(SELF_ID)
	state.world.set_map(sample_map())

	# People: the local player (white ring, mana bar) and another one, flagged (purple name).
	state.self_player.apply_spawn({"name": "Aldric", "hp": 85, "maxHp": 120, "level": 7, "pos": _pos(Vector2.ZERO)})
	state.self_player.set_mana(30.0, 60.0)
	state.world.get_or_create_player(OTHER_PLAYER_ID, "Bob").apply_spawn(
			{"hp": 100, "maxHp": 100, "level": 4, "isFlagged": true, "pos": _pos(Vector2(-260, 10))})

	ProcSpriteSet.register(ANIMATED_ART, _animated_set_options())
	for sample in NPCS:
		var npc := NpcModel.from_spawn(_spawn(sample))
		state.world.add_npc(npc)
		_animate(npc, String(sample.get("anim", "")))
	state.targeting.set_target(SELECTED_NPC_ID, false, false)

	# Scenery and loot: an available and a depleted node, a crate with a stack label.
	state.world.add_resource_node(ResourceNodeModel.from_spawn({"objectId": GATHERED_NODE_ID, "templateId": 1, "name": "Oak", "available": true,
			"size": 120, "pos": _pos(Vector2(300, -125))}))
	state.world.add_resource_node(ResourceNodeModel.from_spawn({"objectId": 6, "templateId": 1, "name": "Oak", "available": false,
			"size": 120, "pos": _pos(Vector2(330, 20))}))
	state.world.add_ground_item(GroundItemModel.from_spawn({"objectId": 9, "templateId": 14, "name": "Wood Log", "stackable": true,
			"count": 3, "pos": _pos(Vector2(-120, 70))}))

	# A shot hanging in the air (speed 0: it stays at its origin), and the ground marks: a server AoE ring and the dashed
	# reticle of a ground skill that is armed but not cast (the real hotbar flow: activate, then follow the cursor).
	state.world.add_skillshot(SkillshotModel.from_launch({"skillshotId": 1, "casterId": SELF_ID, "origin": _pos(Vector2(170, -30)),
			"aimPoint": _pos(Vector2(300, -30)), "launchTime": Clock.server_now_ms(), "speed": 0, "radius": 6,
			"color": "#ff7a00", "outlineColor": "#ffe0a0"}))
	var ring := FOCUS + Vector2(-260, 150)
	state.world.add_ground_indicator(ring.x, ring.y, 60.0, Clock.server_now_ms() + INDICATOR_LIFETIME_MS)
	state.hotbar.set_catalog([{"templateId": AIM_SKILL_ID, "name": "Frost Nova", "manaCost": 35, "cooldownMs": 9000, "range": 300,
			"isGroundTargeted": true, "radius": 55}])
	session.hotbar_controller.cancel_aim()   # (in the joystick scheme pressing an armed slot again would cancel instead)
	session.hotbar_controller.activate_slot(AIM_SKILL_ID)
	session.hotbar_controller.update_aim(FOCUS + Vector2(60, 170))


## The synthetic set of the animated samples: 64 px cells, the default clips plus a gather clip.
static func _animated_set_options() -> Dictionary:
	return {"id": "sheet_sample", "cell": ANIMATED_CELL, "gather": true}


# Catches `npc` doing `what` for as long as the sheet is open (see freeze_in_state).
func _animate(npc: NpcModel, what: String) -> void:
	match what:
		"walk":
			# East.
			freeze_in_state(npc, "walk", npc.pos + Vector2.RIGHT)
		"attack":
			# Winding up an attack on the other player.
			freeze_in_state(npc, "windup", FOCUS + Vector2(-260, 10))
		"gather":
			# Working on the tree.
			freeze_in_state(npc, "gather", FOCUS + Vector2(300, -125))
		"face_west":
			freeze_in_state(npc, "idle", npc.pos + Vector2.LEFT * 100.0)


## Catches `npc` in the state `what` by writing the same model fields the combat packets write, so the animator shows it for
## as long as the world stays open (the UI sheet's stage and the gallery's state strip share this):
##   "idle"    nothing but the turn toward `toward`
##   "walk"    on a leg toward `toward` (null: along its heading) so long and slow (WALK_LEG_PX over INDICATOR_LIFETIME_MS,
##             well under 1 px/s) that it stays in view: the walk cycle at half rate
##   "windup"  a cast that never ends: the wind-up pose is held
##   "strike"  a cast that ended 20 ms ago: the strike pose, which is shown for a quarter second only (re-arm before a look)
##   "gather"  a channel that never ends
##   "hit"     a hit that just landed: the flinch, a quarter second
## `toward` is a world point the NPC turns to look at (null keeps its heading).
static func freeze_in_state(npc: NpcModel, what: String, toward: Variant = null) -> void:
	var now := Clock.server_now_ms()
	var forever := now + INDICATOR_LIFETIME_MS
	if toward is Vector2:
		npc.face_toward(npc.pos, toward)
	match what:
		"walk":
			var heading: Vector2 = (toward - npc.pos).normalized() if toward is Vector2 else npc.facing_dir.normalized()
			npc.set_move(npc.pos, npc.pos + heading * WALK_LEG_PX, now, forever)
		"windup":
			npc.set_cast(now - 200.0, forever)
			npc.set_cast_info("auto_attack_melee", "Combat")
		"strike":
			npc.set_cast(now - 300.0, now - 20.0)
			npc.set_cast_info("auto_attack_melee", "Combat")
		"gather":
			npc.set_channel(now, forever)
		"hit":
			npc.note_hit(now)


## A tiny synthetic map around FOCUS: one grass ground zone and one low wall block.
static func sample_map() -> MapModel:
	return MapModel.from_dict({
		"mapId": "world_stage",
		"ground": [{"color": "#29a337", "points": _rect(Vector2(-800, -600), Vector2(1600, 1200))}],
		"obstacles": [{"kind": "Wall", "points": _rect(Vector2(170, 160), Vector2(220, 30))}],
	})


## A map/spawn point `offset` px from FOCUS.
static func _pos(offset: Vector2) -> Dictionary:
	return Wire.point(FOCUS + offset)


## The corners of a rectangle (top-left an offset from FOCUS) as map points.
static func _rect(top_left: Vector2, size: Vector2) -> Array:
	return [_pos(top_left), _pos(top_left + Vector2(size.x, 0.0)), _pos(top_left + size), _pos(top_left + Vector2(0.0, size.y))]


## A sample as a spawn payload: its "at" offset becomes the "pos" the models read.
static func _spawn(sample: Dictionary) -> Dictionary:
	var payload := sample.duplicate()
	payload["pos"] = _pos(payload["at"])
	payload.erase("at")
	return payload
