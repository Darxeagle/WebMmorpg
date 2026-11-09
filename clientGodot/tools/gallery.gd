extends Node
## Offline visual check of the whole client: boots the real main scene, skips the network by feeding hand-written server
## packets straight into the Session's router, and saves a PNG of the lobby screens, the world + HUD, and every window.
## Needs a real (non-headless) window and the repo's shared/ folder next to the project (for map + art):
##
##   godot --path clientGodot res://tools/gallery.tscn [-- out_dir]       (default out_dir: tools/out)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=ground   (just the ground_<tier>_<view> shots)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=look   (just the look_parchment_<view> shots: the parchment look on hearthfield)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=topdown   (just the topdown_<view> shots: the walled town in the strict top-down look)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=quest   (just the quest window's views: quest_in_progress / quest_completion / quest_completion_no_text / quest_log_turn_in)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=wolves   (just 04g_wolf_looks: the three shipped wolves, one set with three looks, next to the Warlord)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=discovery   (just the journal: both sections and the ceremony toasts)
##   godot --path clientGodot res://tools/gallery.tscn -- out_dir --only=tokens [--tokens-styles=default,p1,p2,p3] [--tokens-spots=square,apron,meadow]
##   (the token style experiments: the same crowd of tokens on the walled town square and the monastery's gravel apron / meadow in the parchment look, once per
##   TokenStyle: tokens_<spot>_<style>_full.png (the whole screen) and _crop.png (a 3x crop without plates); clientGodot/tools/token_sheet.py makes the sheets)

var app: App
var out_dir := "tools/out"
## --tokens-styles= / --tokens-spots=: which TokenStyle ids and which spots (TOKEN_SPOTS keys) the tokens shots cover.
var tokens_styles := PackedStringArray(["default", "tinted", "cast", "ink", "marker", "p1", "p2", "p3"])
var tokens_spots := PackedStringArray(["square", "apron", "meadow"])
## The NPC templates of server/src/Data/config/npcs.json by name (filled by _enter_world), for the shots that add their own NPCs.
var npc_templates := {}
const THROWAWAY_CFG := "gallery_client.cfg"
const CENTER := Vector2(1280, -3080)   # hearthfield's Spawn point
## Old template name -> the template of server/src/Data/config/npcs.json that stands in for it.
const NPC_NAME_ALIASES := {"Keltir": "Feral Cur", "Merchant": "Merchant Orla", "Guard": "Hearthfield Guard", "Pixie": "Meadow Pixie",
		"Woodcutter": "Woodcutter Garrick"}
## The middle of one of hearthfield's house blocks (a baked obstacle, 380x453 px), well away from CENTER.
const HOUSE := Vector2(-988, -3552)


func _ready() -> void:
	_run.call_deferred()


func _run() -> void:
	var only_ground := false
	var only_look := false
	var only_topdown := false
	var only_tokens := false
	var only_quest := false
	var only_wolves := false
	var only_hint := false
	var only_craft := false
	var only_discovery := false
	for arg in OS.get_cmdline_user_args():
		if arg == "--only=quest":
			only_quest = true
		elif arg == "--only=hint":
			only_hint = true
		elif arg == "--only=craft":
			only_craft = true
		elif arg == "--only=discovery":
			only_discovery = true
		elif arg == "--only=wolves":
			only_wolves = true
		elif arg == "--only=ground":
			only_ground = true
		elif arg == "--only=look":
			only_look = true
		elif arg == "--only=topdown":
			only_topdown = true
		elif arg == "--only=tokens":
			only_tokens = true
		elif arg.begins_with("--tokens-styles="):
			tokens_styles = arg.substr("--tokens-styles=".length()).split(",", false)
		elif arg.begins_with("--tokens-spots="):
			tokens_spots = arg.substr("--tokens-spots=".length()).split(",", false)
		elif not arg.begins_with("--"):
			out_dir = arg
	get_tree().root.size = Vector2i(1600, 900)
	# The Session loads and saves the player's control preferences: keep this run off the real settings file.
	Config.use_scratch_cfg(THROWAWAY_CFG)

	app = load("res://src/app/main.tscn").instantiate()
	get_tree().root.add_child(app)
	await _frames(4)   # App._start() has run and shown the login screen
	# With a stored login the App starts connecting on its own and gives up on an unreachable server after Session.CONNECT_TIMEOUT_SEC,
	# which would drop a long run (a long run is one) back to the login screen half way: end that attempt now.
	app.session.close_connection()
	await _frames(6)

	app.login_screen.set_error("Registration successful, please log in")
	await _shot("01_login")

	app.login_screen.hide()
	app.character_screen.set_characters([{"id": 1, "name": "Aldric", "level": 7}, {"id": 2, "name": "Brynn", "level": 12}])
	app.character_screen.open_screen()
	await _shot("02_characters")
	app.character_screen.open_create_modal()
	await _shot("03_character_create")
	app.character_screen.close_create_modal()
	app.character_screen.hide()

	await _enter_world()
	if only_ground or only_look or only_topdown or only_tokens or only_quest or only_hint or only_craft or only_discovery or only_wolves:
		if only_wolves:
			await _shot_wolf_looks()
		elif only_discovery:
			await _shots_discovery()
		elif only_craft:
			await _shots_craft()
		elif only_quest:
			await _shots_quest_dialogue()
		elif only_hint:
			await _shots_hint_line()
			await _shots_skill_book()
		elif only_tokens:
			await _shots_tokens()
		elif only_topdown:
			await _shots_topdown()
		elif only_ground:
			await _shots_ground()
		else:
			await _shots_look()
		print("gallery done -> ", ProjectSettings.globalize_path("res://").path_join(out_dir))
		get_tree().quit(0)
		return
	await _shot("04_world_hud")

	# The world. The close-up is the cluster around the player cropped out
	# of the window and doubled (nearest neighbour: the pixels stay the game's own).
	var focus: Vector2 = app.world.world_to_screen(CENTER, 36.0)
	await _shot("04a_tokens_closeup", Rect2i(Vector2i(focus) - Vector2i(320, 180), Vector2i(640, 360)), 2)

	await _shot_aim_near_house()
	await _shots_ground()
	await _shots_look()
	await _shots_topdown()

	await _shot_sprite_states()
	await _shot_warlord_directions()
	await _shot_wolf_looks()

	var hud := app.hud
	hud.inventory_modal.open_window()
	hud.inventory_modal._on_cell_pressed(2)
	await _frames(3)
	print("DEBUG inventory visible=", hud.inventory_modal.visible, " pos=", hud.inventory_modal.position, " size=", hud.inventory_modal.size, " min=", hud.inventory_modal.get_combined_minimum_size(), " cms=", hud.inventory_modal.custom_minimum_size)
	await _shot("05_inventory")
	hud.inventory_modal._on_cell_pressed(1)   # the potion: a usable item shows the Use button; after ItemUsed it counts the group's cooldown down
	await _frames(3)
	await _shot("05a_inventory_use")
	_feed("ItemUsed", {"objectId": 1, "templateId": 1, "name": "Health Potion", "cooldownMs": 15000, "cooldownGroup": "potion"})
	await _frames(3)
	await _shot("05b_inventory_use_cooldown")
	hud.modals.close_all()

	_feed("ShopOpen", {"merchantId": -2, "npcName": "Gus the Trader", "npcDescription": "A weathered trader with a fine selection of wares.",
			"gold": 120, "items": [{"templateId": 5, "name": "Iron Sword", "price": 40, "count": 1}, {"templateId": 1, "name": "Health Potion", "price": 25, "count": 10},
			{"templateId": 3, "name": "Leather Armor", "price": 300, "count": 1}]})
	await _shot("06_shop")
	hud.modals.close_all()

	await _shots_craft()
	await _shots_discovery()

	_feed("NpcGossip", {"npcId": -3, "npcName": "Elder Mara", "greetingText": "Well met, traveler. What brings you to the village?",
			"options": [{"kind": "Quest", "name": "The Keltir Problem", "questId": 1, "indicator": "GoldExclamation"},
			{"kind": "Quest", "name": "Wolf Pelts", "questId": 2, "indicator": "GrayQuestion"}, {"kind": "Merchant", "name": "Browse wares", "indicator": null}]})
	await _shot("07_gossip")
	hud.modals.close_all()

	_feed("NpcDialogue", {"npcId": -3, "npcName": "Elder Mara", "isMerchant": false, "active": [],
			"offerable": [{"questId": 1, "name": "The Keltir Problem", "description": "Thin out the keltir pack east of the village.",
			"text": "The keltir came down from the ridge at dusk, and they haven't stopped since. Our herds can't take much more.",
			"minLevel": 1, "meetsLevel": true, "objectiveKind": "Kill", "objectiveTargetName": "Keltir", "rewardGold": 20, "rewardExp": 50,
			"rewardItemName": "Wolf Pelt", "rewardItemCount": 3}]})
	await _shot("08_quest_offer")
	hud.modals.close_all()
	await _shots_quest_dialogue()

	_feed("QuestLog", {"quests": [
		{"questId": 1, "name": "The Keltir Problem", "description": "Thin out the keltir pack east of the village.", "state": "Active",
				"objectiveKind": "Kill", "objectiveTargetName": "Keltir", "progress": 1, "target": 3},
		{"questId": 2, "name": "Wolf Pelts", "description": "Bring the tanner eight pelts.", "state": "Active",
				"objectiveKind": "Collect", "objectiveTargetName": "Wolf Pelt", "progress": 5, "target": 8},
		{"questId": 3, "name": "Welcome", "description": "Talk to the elder.", "state": "Completed", "objectiveKind": "Talk", "progress": 1, "target": 1}]})
	hud.quest_log.open_window()
	await _shot("09_quest_log")
	hud.modals.close_all()

	await _shot_joystick_hud()
	await _shots_hint_line()
	await _shots_skill_book()

	DirAccess.remove_absolute(ProjectSettings.globalize_path(Config.cfg_path))
	print("gallery done -> ", ProjectSettings.globalize_path("res://").path_join(out_dir))
	get_tree().quit(0)


func _enter_world() -> void:
	var session := app.session
	session.state.begin_session(1)
	session.state.is_guest = true
	session.state.current_map_id = "hearthfield"
	app.login_screen.hide()
	app.character_screen.hide()
	app.world.set_active(true)
	app.hud.set_active(true)
	app.hud.guest_nag.render(true)

	var map := await MapModel.load_map("hearthfield")
	session.state.world.set_map(map)

	_feed("PlayerSpawn", {"objectId": 1, "name": "Aldric", "hp": 85, "maxHp": 120, "level": 7, "isMoving": false, "pos": _p(CENTER)})
	_feed("ManaUpdate", {"mp": 30, "maxMp": 60})
	_feed("ExpUpdate", {"level": 7, "exp": 140, "expToNext": 400})
	_feed("GoldUpdate", {"gold": 245})

	var npcs: Array = JSON.parse_string(FileAccess.get_file_as_string(ProjectSettings.globalize_path("res://").path_join("../server/src/Data/config/npcs.json")))
	var by_name := {}
	for n in npcs:
		if not by_name.has(n["Name"]):
			by_name[n["Name"]] = n
	# The shots below were written against the old starter-village names: map them onto the Hearthfield templates that exist now.
	for old_name in NPC_NAME_ALIASES:
		if not by_name.has(old_name) and by_name.has(NPC_NAME_ALIASES[old_name]):
			by_name[old_name] = by_name[NPC_NAME_ALIASES[old_name]]
	npc_templates = by_name
	_spawn_npc(-1, by_name["Keltir"], "Monster", CENTER + Vector2(160, -40), true, 25, 40)
	_spawn_npc(-2, by_name["Merchant"], "Merchant", CENTER + Vector2(-140, -60), false, 100, 100, "GrayQuestion")
	_spawn_npc(-3, by_name["Guard"], "Guard", CENTER + Vector2(-60, 120), false, 200, 200, "GoldExclamation")
	_spawn_npc(-4, by_name["Pixie"], "Monster", CENTER + Vector2(120, 110), false, 18, 30)
	_spawn_npc(-5, by_name["Woodcutter"], "Civilian", CENTER + Vector2(-220, 80), false, 90, 90)
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "hp": 100, "maxHp": 100, "level": 4, "isFlagged": true, "isMoving": false, "pos": _p(CENTER + Vector2(60, 90))})
	_feed("PlayerSpawn", {"objectId": 77, "name": "Eve", "hp": 40, "maxHp": 100, "level": 9, "isPk": true, "isMoving": false, "pos": _p(CENTER + Vector2(-40, -110))})

	var tree := {}
	for r in JSON.parse_string(FileAccess.get_file_as_string(ProjectSettings.globalize_path("res://").path_join("../server/src/Data/config/resourcenodes.json"))):
		tree = r
		break
	_feed("ResourceNodeSpawn", {"objectId": 5, "templateId": 1, "name": "Tree", "available": true, "pos": _p(CENTER + Vector2(240, 60)),
			"imageLink": tree["ImageLink"], "blobLink": tree["BlobLink"], "ringLink": tree["RingLink"], "size": 120})
	_feed("ResourceNodeSpawn", {"objectId": 6, "templateId": 1, "name": "Tree", "available": false, "pos": _p(CENTER + Vector2(300, 10)), "size": 120})
	_feed("LootSpawn", {"objectId": 9, "templateId": 14, "name": "Wood Log", "stackable": true, "count": 3, "pos": _p(CENTER + Vector2(40, 40))})

	var skills: Array = []
	var names := ["Auto Attack", "Fireball", "Frost Nova", "Blink", "Heal", "Arcane Missiles", "Venom Sting", "Shield", "Charge", "Rest"]
	for i in names.size():
		skills.append({"templateId": i + 1, "name": names[i], "manaCost": 10 + i * 5 if i > 0 else 0, "cooldownMs": 3000 + i * 1000, "range": 300,
				"requiresTarget": i in [0, 1, 5, 6], "isGroundTargeted": i in [2, 3], "radius": 80, "class": "Combat" if i == 0 else "Magic",
				"tooltipLines": [{"depth": 0, "text": "Does something impressive"}, {"depth": 1, "text": "Even more impressive"}]})
	_feed("SkillCatalog", skills)
	_feed("BuffCatalog", [{"buffId": "arcane_mark", "name": "Arcane Mark", "tooltipLines": [{"depth": 0, "text": "Takes 10% more magic damage"}]}])
	var now := Clock.server_now_ms()
	_feed("CastStarted", {"casterId": 1, "skillId": 2, "castStart": now - 1500, "castEnd": now + 60000})
	_feed("BuffApplied", {"actorId": 1, "buffId": "arcane_mark", "stacks": 2, "appliedAt": now - 3000, "expiresAt": now + 600000})
	_feed("BuffApplied", {"actorId": 1, "buffId": "frost_nova", "stacks": 1, "appliedAt": now - 1000, "expiresAt": now + 600000, "statusEffect": "Root", "power": 1})
	_feed("BuffApplied", {"actorId": -1, "buffId": "frost_nova", "stacks": 1, "appliedAt": now - 1000, "expiresAt": now + 600000, "statusEffect": "Root", "power": 1})
	_feed("CastStarted", {"casterId": -4, "skillId": 2, "castStart": now - 500, "castEnd": now + 600000})
	_feed("GroundTargetIndicator", {"pos": _p(CENTER + Vector2(-100, 0)), "radius": 70, "expiresAt": now + 600000})
	_feed("SkillEffectShown", {"pos": _p(CENTER + Vector2(100, 0)), "radius": 50, "color": "#ffa040", "expiresAt": now + 600000, "durationMs": 1200000})
	_feed("SkillshotLaunch", {"skillshotId": 1, "casterId": 1, "origin": _p(CENTER), "aimPoint": _p(CENTER + Vector2(300, 0)), "launchTime": now - 300, "speed": 200, "radius": 6, "color": "#ff7a00", "outlineColor": "#ffe0a0"})
	_feed("GatherStart", {"actorId": -5, "objectId": 6, "durationMs": 600000})

	_feed("Inventory", {"items": [
		{"objectId": 1, "templateId": 1, "name": "Health Potion", "description": "Restores 50 health.", "stackable": true, "count": 5, "price": 25,
			"use": {"healHp": 50, "healPct": 0.0, "cooldownMs": 15000, "cooldownGroup": "potion"}},
		{"objectId": 2, "templateId": 5, "name": "Iron Sword", "description": "Sturdy and reliable.", "equipSlot": "Weapon", "stackable": false, "count": 1, "price": 40, "itemStats": {"attackDamage": 5, "attackSpeed": -0.1}},
		{"objectId": 3, "templateId": 14, "name": "Wood Log", "stackable": true, "count": 12, "price": 2},
		{"objectId": 4, "templateId": 9, "name": "Cloth Robe", "equipSlot": "Armor", "stackable": false, "count": 1, "price": 60, "itemStats": {"armor": 2, "abilityPower": 4}, "slot": "Armor"},
		{"objectId": 6, "templateId": 7, "name": "Wooden Bow", "equipSlot": "Weapon", "slot": "Weapon", "stackable": false, "count": 1, "price": 80, "itemStats": {"attackDamage": 8}},
		{"objectId": 7, "templateId": 15, "name": "Iron Ore", "stackable": true, "count": 3, "price": 6}],
		"stats": {"attackDamage": 8, "armor": 2, "abilityPower": 4}})
	_feed("QuestLog", {"quests": [{"questId": 1, "name": "The Keltir Problem", "description": "x", "state": "Active", "objectiveKind": "Kill", "objectiveTargetName": "Keltir", "progress": 1, "target": 3},
			{"questId": 2, "name": "Wolf Pelts", "description": "x", "state": "Active", "objectiveKind": "Collect", "objectiveTargetName": "Wolf Pelt", "progress": 5, "target": 8}]})
	_feed("ChatReceived", {"senderId": 42, "senderName": "Bob", "text": "Anyone up for the keltir quest?"})
	_feed("ChatReceived", {"senderId": 1, "senderName": "Aldric", "text": "Sure, [b]meet[/b] at the gate"})

	session.state.targeting.set_target(-1, false, false)
	await _frames(12)


## The quest window's other two views (08_quest_offer is the offer): in progress with a "Report to" line, and the completion view.
## `--only=quest` runs just these (quest_*.png).
func _shots_quest_dialogue() -> void:
	var hud := app.hud
	var quest := {"questId": 3, "name": "Blighted roots", "description": "Bring the blighted roots to Weaver Edda.", "objectiveKind": "Collect",
			"objectiveTargetName": "Blighted Root", "progress": 3, "target": 5, "readyToTurnIn": false, "rewardGold": 20, "rewardExp": 150,
			"rewardItemName": "Linen Cloth", "rewardItemCount": 2, "completionText": null, "turnInNpcName": "Weaver Edda"}
	_feed("NpcDialogue", {"npcId": -3, "npcName": "Farmer Aldric", "isMerchant": false, "offerable": [], "active": [quest]})
	await _shot("quest_in_progress")
	hud.modals.close_all()
	quest["progress"] = 5
	quest["readyToTurnIn"] = true
	quest["completionText"] = "Thank you, friend. These roots will save what is left of my garden - the weavers owe you."
	_feed("NpcDialogue", {"npcId": -3, "npcName": "Weaver Edda", "isMerchant": false, "offerable": [], "active": [quest]})
	await _shot("quest_completion")
	hud.modals.close_all()
	quest["completionText"] = null
	_feed("NpcDialogue", {"npcId": -3, "npcName": "Weaver Edda", "isMerchant": false, "offerable": [], "active": [quest]})
	await _shot("quest_completion_no_text")
	hud.modals.close_all()
	quest["state"] = "Active"
	_feed("QuestLog", {"quests": [quest, {"questId": 4, "name": "King of the granary", "description": "Clear the granary.", "state": "Active",
			"objectiveKind": "Kill", "objectiveTargetName": "Rat", "progress": 2, "target": 6, "turnInNpcName": "Farmer Aldric", "readyToTurnIn": false}]})
	hud.quest_log.open_window()
	await _shot("quest_log_turn_in")
	hud.modals.close_all()
	# A quest with no objective: the offer names its finisher, the log shows only "Turn in to", no objective line and no bar.
	var parcel := {"questId": 9, "name": "A parcel for Edda", "description": "Carry this parcel to Weaver Edda.", "state": "Active", "minLevel": 1,
			"meetsLevel": true, "objectiveKind": "None", "objectiveTargetName": null, "progress": 0, "target": 0, "readyToTurnIn": true,
			"rewardGold": 10, "rewardExp": 40, "turnInNpcName": "Weaver Edda"}
	_feed("NpcDialogue", {"npcId": -3, "npcName": "Farmer Aldric", "isMerchant": false, "offerable": [parcel], "active": []})
	await _shot("quest_no_objective_offer")
	hud.modals.close_all()
	_feed("QuestLog", {"quests": [parcel]})
	hud.quest_log.open_window()
	await _shot("quest_no_objective_log")
	hud.modals.close_all()


## An armed ground skill (Frost Nova, template 3, radius 80) next to a house: the camera follows the player, who is moved
## to the south side of the village's house block for the shot and back afterwards. The dashed reticle lands on the wall.
func _shot_aim_near_house() -> void:
	var player := app.session.state.self_player
	var hotbar := app.session.hotbar_controller
	player.stop_at(HOUSE + Vector2(0, 230))
	hotbar.activate_slot(3)
	hotbar.update_aim(HOUSE + Vector2(0, 160))
	await _shot("04c_aim_near_house")
	hotbar.cancel_aim()
	player.stop_at(CENTER)
	await _frames(3)


## The painted ground (docs/ground.md): the real map seen from the places of the ground design review, once per
## quality tier (Config.GROUND_TIER_NAMES), as ground_<tier>_<view>.png, plus a 2x crop of the nearest ground. The HUD is hidden so only
## the world shows; the cast of 04_world_hud stands around the village centre. The player is moved for the views and back.
func _shots_ground() -> void:
	var views := {
		"centre": CENTER, "houses": HOUSE + Vector2(0, 200),
		"junction": CENTER + Vector2(-170, -170), "edge": Vector2(-3560, -850), "field": Vector2(-2149, -69),
	}
	var ground := app.world.get_node("%Ground") as GroundView
	var tier_before := ground.quality()
	var player := app.session.state.self_player
	app.hud.visible = false
	for tier in Config.GROUND_TIER_NAMES.size():
		var tier_name: String = Config.GROUND_TIER_NAMES[tier]
		ground.set_quality(tier)
		for view in views:
			player.stop_at(views[view])
			await _shot("ground_%s_%s" % [tier_name, view])
		player.stop_at(CENTER)
		await _shot("ground_%s_crop2x" % tier_name, Rect2i(560, 630, 480, 270), 2)
	ground.set_quality(tier_before)
	player.stop_at(CENTER)
	app.hud.visible = true
	await _frames(3)


## The parchment look (MapLook.PARCHMENT, docs/ground.md "The parchment look"): the real hearthfield drawn with it (WorldView.set_look), as
## look_<id>_<view>.png with the HUD hidden: the Spawn area, a house block and a spot beside it, plus the lite tier ("lite" suffix).
func _shots_look() -> void:
	var views := {
		"centre": CENTER, "houses": HOUSE + Vector2(0, 200), "junction": CENTER + Vector2(-170, -170),
	}
	var world := app.world
	var ground := world.get_node("%Ground") as GroundView
	var tier_before := ground.quality()
	var player := app.session.state.self_player
	app.hud.visible = false
	world.set_look(MapLook.PARCHMENT)
	for view in views:
		player.stop_at(views[view])
		await _shot("look_%s_%s" % [MapLook.PARCHMENT.id, view])
	ground.set_quality(Config.GROUND_LITE)
	player.stop_at(CENTER)
	await _shot("look_parchment_lite_centre")
	ground.set_quality(tier_before)
	player.stop_at(CENTER)
	app.hud.visible = true
	await _frames(3)


## The strict top-down camera (docs/ground.md "Top-down"): the real walled_town in PARCHMENT (orthographic, zoom 0.4, no rotation) with
## sample actors, as topdown_<view>.png with the HUD hidden. Actors (NPCs of the village's templates, the local player is the camera focus):
## three stacked 12 px apart and created south-first (draw order is the feet, not the creation order), one standing on the middle of a roof, one with
## its feet on a roof edge, a selected one (ring and plate), a skillshot in flight and an armed AoE. Views: town (the real look: whole town), close
## (the same look at zoom 1, the sprites at their own pixel size) and its 2x crop. The village map and the player are put back afterwards.
func _shots_topdown() -> void:
	var map := await MapModel.load_map("walled_town")
	if map == null:
		print("topdown shots skipped: no walled_town map")
		return
	var world := app.session.state.world
	var view := app.world
	var player := app.session.state.self_player
	var hotbar := app.session.hotbar_controller
	var previous: MapModel = world.map
	var roof := Vector2(-84, 240)   # building 16: the roof rect (-304..136, 120..360)
	var spot := Vector2(-84, 470)   # open ground south of it, the camera focus
	world.set_map(map)
	app.hud.visible = false
	var ids := [-201, -202, -203, -204, -205, -206]
	_spawn_npc(-201, npc_templates["Woodcutter"], "Civilian", spot + Vector2(150, 54), false, 90, 90)   # south of the stack
	_spawn_npc(-202, npc_templates["Pixie"], "Monster", spot + Vector2(150, 42), false, 18, 30)
	_spawn_npc(-203, npc_templates["Keltir"], "Monster", spot + Vector2(150, 30), true, 25, 40)         # north of it
	_spawn_npc(-204, npc_templates["Guard"], "Guard", roof, false, 200, 200, "GoldExclamation")
	_spawn_npc(-205, npc_templates["Merchant"], "Merchant", Vector2(roof.x - 120, 360), false, 100, 100)   # feet on the roof's south edge
	_spawn_npc(-206, npc_templates["Guard"], "Guard", spot + Vector2(-130, 20), false, 200, 200)
	player.stop_at(spot)
	session_target(-206)
	var now := Clock.server_now_ms()
	_feed("SkillshotLaunch", {"skillshotId": 9, "casterId": 1, "origin": _p(spot), "aimPoint": _p(spot + Vector2(900, -300)), "launchTime": now - 1500, "speed": 40, "radius": 8, "color": "#ff7a00", "outlineColor": "#ffe0a0"})
	_feed("SkillEffectShown", {"pos": _p(spot + Vector2(260, -90)), "radius": 90, "color": "#ffa040", "expiresAt": now + 600000, "durationMs": 1200000})
	hotbar.activate_slot(3)
	hotbar.update_aim(spot + Vector2(-260, -60))

	view.set_look(MapLook.PARCHMENT)
	await _shot("topdown_town")
	var close := MapLook.make(&"parchment_close", MapLook.PAPER, 1.0)
	view.set_look(close)
	await _shot("topdown_close")
	var middle: Vector2 = view.world_to_screen(spot + Vector2(150, 0), 40.0)
	await _shot("topdown_close_stack2x", Rect2i(Vector2i(middle) - Vector2i(200, 150), Vector2i(400, 300)), 2)
	var roof_screen: Vector2 = view.world_to_screen(roof, 30.0)
	await _shot("topdown_close_roof2x", Rect2i(Vector2i(roof_screen) - Vector2i(300, 150), Vector2i(600, 300)), 2)
	view.set_look(MapLook.PARCHMENT)

	hotbar.cancel_aim()
	for id in ids:
		_feed("NpcDespawn", {"objectId": id})
	_feed("SkillshotEnd", {"skillshotId": 9})
	world.set_map(previous)
	player.stop_at(CENTER)
	app.hud.visible = true
	await _frames(3)


## Where the token shots stand: spot id -> {map, anchor (the camera focus and the crowd's middle, server px)}. The square is open paving south of a
## building of the walled town, the apron the monastery's gravel south of its gate, the meadow its grass west of the apron.
const TOKEN_SPOTS := {
	"square": {"map": "walled_town", "anchor": Vector2(-84, 470)},
	"apron": {"map": "lakeside_monastery", "anchor": Vector2(60, 1180)},
	"meadow": {"map": "lakeside_monastery", "anchor": Vector2(-640, 1180)},
}
## The crowd: [id, template, kind, offset from the anchor, aggro, hp, quest indicator]. Monsters of three hostilities (passive, aggressive, the selected one).
const TOKEN_NPCS := [
	[-301, "Guard", "Guard", Vector2(-110, -52), false, 200, "GoldExclamation"],
	[-302, "Merchant", "Merchant", Vector2(-70, -52), false, 100, "GrayQuestion"],
	[-303, "Woodcutter", "Civilian", Vector2(-30, -52), false, 90, null],
	[-304, "Blacksmith", "Civilian", Vector2(10, -52), false, 90, null],
	[-305, "Keltir", "Monster", Vector2(110, -52), true, 25, null],           # the selected target
	[-306, "Pixie", "Monster", Vector2(150, -52), false, 18, null],           # passive monster
	[-307, "Hill Bandit", "Monster", Vector2(110, 8), true, 40, null],
	[-308, "Frost Wolf", "Monster", Vector2(150, 8), true, 40, null],
	[-309, "Bandit Chief", "Monster", Vector2(195, -22), true, 80, null],
]
## Players besides the local one (the camera focus): id, name, offset, flagged, pk.
const TOKEN_PLAYERS := [[342, "Bob", Vector2(-45, 34), true, false], [377, "Eve", Vector2(48, 34), false, true]]
## The whole-screen views stand the crowd this much further apart (the crops keep it tight).
const TOKEN_FULL_SPREAD := 3.4
## The row of the outline comparison (offset from the anchor): townsfolk, two other players, the local player in the middle, monsters. The size of its crop.
const TOKEN_PAIR_NPCS := [[-311, "Guard", "Guard", Vector2(-110, 0), false, 200], [-312, "Hill Bandit", "Monster", Vector2(110, 0), true, 40], [-313, "Frost Wolf", "Monster", Vector2(160, 0), true, 40]]
const TOKEN_PAIR_PLAYERS := [[343, "Bob", Vector2(-55, 0)], [378, "Eve", Vector2(55, 0)]]
const TOKEN_PAIR_CROP := Vector2i(150, 70)
## The size (screen px) of a tokens crop; it is shown 3x.
const TOKEN_CROP := Vector2i(184, 116)


## The token style experiments (clientGodot/tools/token_sheet.py): the same crowd (the local player, two other players, townsfolk, guards, monsters of three
## hostilities with one selected, a tree, a vein, a stump, loot, a skillshot and an AoE) stands on each spot of TOKEN_SPOTS in the parchment look, drawn in each
## TokenStyle of `tokens_styles`. Per spot and style: tokens_<spot>_<style>_full.png (the whole screen, plates on) and _crop.png (3x nearest, plates off, the
## crowd only). The world's own map and player are put back afterwards.
func _shots_tokens() -> void:
	var world := app.session.state.world
	var view := app.world
	var player := app.session.state.self_player
	var previous: MapModel = world.map
	app.hud.visible = false
	var overlay: Node = view.get_node("%Overlay")
	var tree_template: Dictionary = {}
	var vein_template: Dictionary = {}
	for r in JSON.parse_string(FileAccess.get_file_as_string(ProjectSettings.globalize_path("res://").path_join("../server/src/Data/config/resourcenodes.json"))):
		if tree_template.is_empty() and r["Name"] == "Tree":
			tree_template = r
		elif vein_template.is_empty() and r["Name"] == "Iron Vein":
			vein_template = r
	for spot_id in tokens_spots:
		var spot: Dictionary = TOKEN_SPOTS.get(spot_id, {})
		if spot.is_empty():
			continue
		var map := await MapModel.load_map(spot["map"])
		if map == null:
			print("tokens shots skipped: no map ", spot["map"])
			continue
		var anchor: Vector2 = spot["anchor"]
		world.set_map(map)
		player.stop_at(anchor)
		# The dense crowd, plates off, for the 3x crops; then the same crowd spread out over the screen, plates on, for the whole-screen views.
		for pass_id in ["crop", "pair", "full"]:
			var made := _spawn_token_pair(anchor) if pass_id == "pair" else _spawn_token_crowd(anchor, tree_template, vein_template, 1.0 if pass_id == "crop" else TOKEN_FULL_SPREAD)
			await _frames(8)
			for style_id in tokens_styles:
				var tag := style_id.replace(":", "_").replace(";", "_").replace("=", "")   # a spec (TokenStyle.for_id) as a file name
				view.set_token_style(TokenStyle.for_id(style_id))
				if pass_id == "pair":
					overlay.visible = false
					var middle := Vector2i(view.world_to_screen(anchor + Vector2(0, -12), 0.0))
					await _shot("tokens_%s_%s_pair" % [spot_id, tag], Rect2i(middle - Vector2i(TOKEN_PAIR_CROP.x / 2, TOKEN_PAIR_CROP.y * 2 / 3), TOKEN_PAIR_CROP), 3)
				elif pass_id == "full":
					overlay.visible = true
					await _shot("tokens_%s_%s_full" % [spot_id, tag])
					# What the renderer drew for this frame: a style must not add a draw call (the ink and the grade are in the sprite shader, the cast shadow and the
					# base ring are the one shadow MultiMesh).
					print("tokens_stats spot=%s style=%s draw_calls=%d objects=%d primitives=%d" % [spot_id, tag,
							RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME),
							RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_OBJECTS_IN_FRAME),
							RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME)])
				else:
					overlay.visible = false
					var centre := Vector2i(view.world_to_screen(anchor + Vector2(0, 8), 0.0))
					await _shot("tokens_%s_%s_crop" % [spot_id, tag], Rect2i(centre - Vector2i(TOKEN_CROP.x / 2, TOKEN_CROP.y * 2 / 3), TOKEN_CROP), 3)
			overlay.visible = true
			view.set_token_style(null)
			_despawn_token_crowd(made)
			await _frames(2)
	world.set_map(previous)
	player.stop_at(CENTER)
	app.hud.visible = true
	await _frames(3)


## Spawns the crowd around `anchor`; returns what to despawn afterwards as [packet type, id] pairs.
func _spawn_token_crowd(anchor: Vector2, tree: Dictionary, vein: Dictionary, spread: float = 1.0) -> Array:
	var made: Array = []
	for row in TOKEN_NPCS:
		_spawn_npc(row[0], npc_templates[row[1]], row[2], anchor + row[3] * spread, row[4], row[5], row[5], row[6])
		made.append(["NpcDespawn", row[0]])
	for row in TOKEN_PLAYERS:
		_feed("PlayerSpawn", {"objectId": row[0], "name": row[1], "hp": 100, "maxHp": 100, "level": 5, "isFlagged": row[3], "isPk": row[4], "isMoving": false, "pos": _p(anchor + row[2] * spread)})
		made.append(["PlayerDespawn", row[0]])
	_feed("ResourceNodeSpawn", {"objectId": 401, "templateId": 1, "name": "Tree", "available": true, "pos": _p(anchor + Vector2(-200, 6) * spread),
			"imageLink": tree["ImageLink"], "blobLink": tree["BlobLink"], "ringLink": tree["RingLink"], "size": 120})
	_feed("ResourceNodeSpawn", {"objectId": 402, "templateId": 2, "name": "Iron Vein", "available": true, "pos": _p(anchor + Vector2(-150, 80) * spread),
			"imageLink": vein["ImageLink"], "blobLink": vein["BlobLink"], "ringLink": vein["RingLink"], "size": 70})
	_feed("ResourceNodeSpawn", {"objectId": 403, "templateId": 1, "name": "Tree", "available": false, "pos": _p(anchor + Vector2(-100, 84) * spread), "size": 120})
	_feed("LootSpawn", {"objectId": 411, "templateId": 14, "name": "Wood Log", "stackable": true, "count": 3, "pos": _p(anchor + Vector2(100, 78) * spread)})
	_feed("LootSpawn", {"objectId": 412, "templateId": 15, "name": "Iron Ore", "stackable": true, "count": 2, "pos": _p(anchor + Vector2(135, 86) * spread)})
	for pair in [["ResourceNodeDespawn", 401], ["ResourceNodeDespawn", 402], ["ResourceNodeDespawn", 403], ["LootDespawn", 411], ["LootDespawn", 412]]:
		made.append(pair)
	var now := Clock.server_now_ms()
	_feed("SkillshotLaunch", {"skillshotId": 31, "casterId": 1, "origin": _p(anchor + Vector2(70, 6) * spread), "aimPoint": _p(anchor + Vector2(400, -40) * spread), "launchTime": now - 1000, "speed": 0.0001, "radius": 7, "color": "#ff7a00", "outlineColor": "#ffe0a0"})
	made.append(["SkillshotEnd", 31])
	_feed("SkillEffectShown", {"pos": _p(anchor + Vector2(172, 62) * spread), "radius": 34, "color": "#ffa040", "expiresAt": now + 600000, "durationMs": 1200000})
	session_target(-305)
	return made


## The comparison row: players (Bob, Eve, and the local one at the anchor) standing between an NPC and monsters.
func _spawn_token_pair(anchor: Vector2) -> Array:
	var made: Array = []
	for row in TOKEN_PAIR_NPCS:
		_spawn_npc(row[0], npc_templates[row[1]], row[2], anchor + row[3], row[4], row[5], row[5], null)
		made.append(["NpcDespawn", row[0]])
	for row in TOKEN_PAIR_PLAYERS:
		_feed("PlayerSpawn", {"objectId": row[0], "name": row[1], "hp": 100, "maxHp": 100, "level": 5, "isMoving": false, "pos": _p(anchor + row[2])})
		made.append(["PlayerDespawn", row[0]])
	return made


func _despawn_token_crowd(made: Array) -> void:
	for pair in made:
		if pair[0] == "SkillshotEnd":
			_feed("SkillshotEnd", {"skillshotId": pair[1]})
		else:
			_feed(pair[0], {"objectId": pair[1]})


## Selects NPC `id` as the target (the ring and plate of a selected unit).
func session_target(id: int) -> void:
	app.session.state.targeting.set_target(id, false, false)


## 04e: the states of an animated set side by side, all facing the viewer: idle, walk, wind-up, strike, gather, hit (the
## synthetic set draws a pose's number as pips and throws the wedge out on the strike, pulls it back on the wind-up, washes the
## figure out on the hit). The one-shots are re-armed right before the grab: a strike and a flinch each last a quarter second.
func _shot_sprite_states() -> void:
	var art := "/sprites/gallery/states.png"
	ProcSpriteSet.register(art, {"id": "states", "cell": Vector2i(96, 96), "gather": true})
	var base := CENTER + Vector2(-150, 140)
	var world := app.session.state.world
	var npcs: Array[NpcModel] = []
	for i in 6:
		_feed("NpcSpawn", {"objectId": -30 - i, "name": ["Idle", "Walk", "Windup", "Strike", "Gather", "Hit"][i], "hp": 50, "maxHp": 50,
				"kind": "Civilian", "level": 1, "imageLink": art, "isMoving": false, "pos": _p(base + Vector2(i * 60, 0))})
		var npc: NpcModel = world.npcs[-30 - i]
		npc.facing_dir = Vector2(0, 1)
		npcs.append(npc)
	WorldStage.freeze_in_state(npcs[1], "walk")
	WorldStage.freeze_in_state(npcs[2], "windup")
	WorldStage.freeze_in_state(npcs[4], "gather")
	await _frames(4)
	WorldStage.freeze_in_state(npcs[3], "strike")
	WorldStage.freeze_in_state(npcs[5], "hit")
	var focus: Vector2 = app.world.world_to_screen(base + Vector2(150, 0), 40.0)
	await _shot("04e_sprite_states", Rect2i(Vector2i(focus) - Vector2i(220, 80), Vector2i(440, 160)), 2, 2)
	for i in 6:
		_feed("NpcDespawn", {"objectId": -30 - i})
## 04f: the shipped one-row Warlord (frames + mirror) walking down, left, up and right, winding up to the left, striking to the right, and
## standing "up after left" (the 1-degree rule: a straight vertical heading keeps the last left / right facing).
func _shot_warlord_directions() -> void:
	var def := Assets.player_sprite_set()
	if def == null:
		return
	var art := "/sprites/gallery/warlord.png"
	var sheets: Array[Texture2D] = []
	for i in def.sheet_count():
		sheets.append(Assets.sprite_sheet(def, i))
	Assets.put_sprite_set(art, def, sheets)
	var base := CENTER + Vector2(-210, 140)
	var world := app.session.state.world
	var names := ["Down", "Left", "Up", "Right", "Windup L", "Strike R", "L then up"]
	var npcs: Array[NpcModel] = []
	for i in names.size():
		_feed("NpcSpawn", {"objectId": -40 - i, "name": names[i], "hp": 50, "maxHp": 50,
				"kind": "Civilian", "level": 1, "imageLink": art, "isMoving": false, "pos": _p(base + Vector2(i * 90, 0))})
		npcs.append(world.npcs[-40 - i])
	var headings := [Vector2(0, 1), Vector2(-1, 0), Vector2(0, -1), Vector2(1, 0), Vector2(-1, 0), Vector2(1, 0), Vector2(-1, 0)]
	for i in npcs.size():
		npcs[i].facing_dir = headings[i]
	for i in 4:
		WorldStage.freeze_in_state(npcs[i], "walk")
	WorldStage.freeze_in_state(npcs[4], "windup")
	await _frames(4)
	npcs[6].facing_dir = Vector2(0, -1)   # straight up after a left: keeps facing left
	WorldStage.freeze_in_state(npcs[6], "walk")
	WorldStage.freeze_in_state(npcs[5], "strike")
	await _frames(2)
	var focus: Vector2 = app.world.world_to_screen(base + Vector2(270, 0), 40.0)
	await _shot("04f_warlord_directions", Rect2i(Vector2i(focus) - Vector2i(340, 90), Vector2i(680, 180)), 3, 2)
	for i in names.size():
		_feed("NpcDespawn", {"objectId": -40 - i})


## 04g: the three shipped wolves (Wolf Cub, Greywood Wolf, Blighted Wolf: ONE sprite set `wolf`, each with its own scale / brightness / contrast / hue from npcs.json
## NpcParams.Sprite) idling and then striking in a row next to the Warlord for scale, on hearthfield's real ground. The spawn packets carry the template's `sprite`
## exactly as PacketFactory.BuildSpawnPacket sends it, and the set comes through Assets.sprite_set_by_id from the repo's shared/sprites.
func _shot_wolf_looks() -> void:
	var base := CENTER + Vector2(-330, 150)
	var world := app.session.state.world
	var names := ["Wolf Cub", "Greywood Wolf", "Blighted Wolf"]
	var ids: Array[int] = []
	var npcs: Array[NpcModel] = []
	var col := 0
	for pass_i in 2:
		for n in names:
			var template: Dictionary = npc_templates.get(n, {})
			var sprite: Dictionary = template.get("Params", {}).get("Sprite", {})
			if sprite.is_empty():
				push_warning("gallery: %s has no Params.Sprite in npcs.json" % n)
				continue
			var id := -60 - ids.size()
			_feed("NpcSpawn", {"objectId": id, "name": n, "hp": 80, "maxHp": 80, "kind": "Monster", "canAggro": true, "level": int(template.get("Level", 1)),
					"sprite": {"set": sprite.get("Set", ""), "scale": sprite.get("Scale", 1.0), "brightness": sprite.get("Brightness", 1.0),
					"contrast": sprite.get("Contrast", 1.0), "hue": sprite.get("Hue", 0.0)},
					"isMoving": false, "pos": _p(base + Vector2(col * 150, 0))})
			col += 1
			var npc: NpcModel = world.npcs[id]
			npc.facing_dir = Vector2(1, 0)
			ids.append(id)
			npcs.append(npc)
	# The Warlord beside them, for scale.
	var def := Assets.player_sprite_set()
	if def != null:
		var art := "/sprites/gallery/warlord_scale.png"
		var sheets: Array[Texture2D] = []
		for i in def.sheet_count():
			sheets.append(Assets.sprite_sheet(def, i))
		Assets.put_sprite_set(art, def, sheets)
		_feed("NpcSpawn", {"objectId": -80, "name": "Warlord", "hp": 50, "maxHp": 50, "kind": "Civilian", "level": 1, "imageLink": art, "isMoving": false, "pos": _p(base + Vector2(-130, 0))})
		ids.append(-80)
	await _frames(40)   # set.json and its atlas come from the repo: a few frames
	for i in 3:
		WorldStage.freeze_in_state(npcs[3 + i], "windup")
	await _frames(4)
	for i in 3:
		WorldStage.freeze_in_state(npcs[3 + i], "strike")
	var focus: Vector2 = app.world.world_to_screen(base + Vector2(380, 0), 30.0)
	await _shot("04g_wolf_looks", Rect2i(Vector2i(focus) - Vector2i(520, 100), Vector2i(1040, 200)), 2, 2)
	for part in [["idle", 150.0], ["strike", 600.0]]:
		var at: Vector2 = app.world.world_to_screen(base + Vector2(float(part[1]), 0), 22.0)
		await _shot("04g_wolf_looks_%s" % part[0], Rect2i(Vector2i(at) - Vector2i(300, 60), Vector2i(600, 110)), 3, 1)
	for id in ids:
		_feed("NpcDespawn", {"objectId": id})


## The joystick scheme's HUD: the stick deflected by a real press on the widget, Auto-battle lit with its badge (a status
## fed by hand, as the server would answer), two skills
## marked for it (their slots wear the "auto" mark), cropped close-ups of the two corners, the Settings window on top, and
## the same HUD in a 4:3 window (the viewport grows taller, bottom-anchored pieces must stay put and keep apart).
func _shot_joystick_hud() -> void:
	var state := app.session.state
	var hud := app.hud
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_skill(3, true)
	state.controls.set_auto_skill(5, true)
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	# Auto-battle runs on the server: the toggle just went into the closed socket, so answer it the way the server would
	# (otherwise the link gives up after 3 s and switches it off again).
	_feed("AutoBattleStatus", {"enabled": true, "status": "fighting", "reason": "", "skills": [3, 5], "ack": 1})
	await _frames(3)
	_press_stick(hud.stick, Vector2(46, -34))
	await _shot("11_joystick_hud")
	await _shot("11a_joystick_left_corner", Rect2i(0, 440, 640, 460), 2)
	await _shot("11b_joystick_right_corner", Rect2i(1000, 640, 600, 260), 2)
	hud.stick.cancel()
	await _shot("11a2_joystick_idle", Rect2i(0, 440, 640, 460), 2)

	hud.settings_modal.open_window()   # opening a window lets go of the stick, as a real one would
	await _shot("11c_joystick_settings")
	await _shot("11c2_joystick_settings_skills", Rect2i(540, 360, 520, 400), 2)
	hud.settings_modal.close_window()

	get_tree().root.size = Vector2i(1200, 900)   # 4:3: the 1600x900 base grows to 1600x1200
	await _frames(4)
	_press_stick(hud.stick, Vector2(-40, 30))
	await _shot("11d_joystick_hud_4x3")
	hud.stick.cancel()
	get_tree().root.size = Vector2i(1600, 900)
	await _frames(4)


## The onboarding hint line above the hotbar (12_*): one hint alone, the same with the "No target" flash under it, a long one
## (wrapping at the hotbar's width), the joystick wording, and the Settings window's Hints section. Fed straight into
## state.hints, the way HintDirector does.
func _shots_hint_line() -> void:
	var state := app.session.state
	var hud := app.hud
	var bottom := Rect2i(300, 640, 1000, 260)
	state.hints.show_hint(&"monster_near", HintCatalog.text_for(_hint_row(&"monster_near"), ControlSettings.SCHEME_MOUSE))
	await _shot("12_hint_line", bottom, 2)
	hud.hotbar.flash("No target")
	await _shot("12a_hint_and_flash", bottom, 2, 2)
	state.hints.end_hint()
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.hints.show_hint(&"quest_giver_near", HintCatalog.text_for(_hint_row(&"quest_giver_near"), ControlSettings.SCHEME_JOYSTICK))
	await _shot("12b_hint_line_joystick")
	state.hints.end_hint()
	hud.hotbar.get_node("%HintLine").max_width = 320.0   # what the phone layout does (HotbarView.set_wrap_width): the line wraps inside the narrow bar
	state.hints.show_hint(&"equipable_in_bag", HintCatalog.text_for(_hint_row(&"equipable_in_bag"), ControlSettings.SCHEME_MOUSE))
	await _shot("12c_hint_line_narrow", bottom, 2)
	state.hints.end_hint()
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	hud.settings_modal.open_window()
	await _shot("12d_settings_hints")
	hud.settings_modal.close_window()


## The skill book (13_*): one learned skill, two locked ones ("Ur. N", dimmed, lock), the grant-only and the auto-attack ones off the
## bar; then the ceremony of learning the first locked one (toast + pulse of its slot). Run last: it replaces the catalog.
func _shots_skill_book() -> void:
	var bottom := Rect2i(300, 640, 1000, 260)
	var catalog: Array = []
	var names := ["Auto Attack", "Heroic Strike", "Charge", "Whirlwind Slash", "Fireball", "Frost Nova"]
	for i in names.size():
		# unlockLevel: Heroic Strike from the start, Charge at 2, Whirlwind at 3, the Mage skills never by level
		catalog.append({"templateId": i + 1, "name": names[i], "manaCost": 10 * i, "cooldownMs": 3000, "range": 300, "radius": 80,
				"class": "Combat" if i == 0 else ("Warrior" if i < 4 else "Mage"), "unlockLevel": [0, 0, 2, 3, -1, -1][i], "tooltipLines": []})
	_feed("SkillCatalog", catalog)
	_feed("LearnedSkills", {"skills": [2]})
	await _shot("13_skill_book", bottom, 2)
	_feed("SkillLearned", {"skillId": 3, "name": "Charge", "source": "level", "level": 2})
	_feed("LearnedSkills", {"skills": [2, 3]})
	await _shot("13a_skill_learned", bottom, 2, 3)


## The crafting window (06a_craft): two recipes, one makeable and one short of an ingredient and of level; then the gossip menu with its Craft row.
func _shots_craft() -> void:
	_feed("CraftOpen", {"npcId": -2, "npcName": "Smith Borin", "recipes": [
			{"recipeId": 1, "name": "Iron Sword", "resultTemplateId": 5, "resultItemName": "Iron Sword", "minLevel": 2, "meetsLevel": true, "canCraft": true,
					"ingredients": [{"templateId": 20, "name": "Iron Ore", "need": 3, "have": 4}, {"templateId": 21, "name": "Wood", "need": 1, "have": 1}]},
			{"recipeId": 2, "name": "Sturdy Belt", "resultTemplateId": 6, "resultItemName": "Leather Belt", "minLevel": 6, "meetsLevel": false, "canCraft": false,
					"ingredients": [{"templateId": 22, "name": "Leather", "need": 4, "have": 1}]}]})
	await _shot("06a_craft")
	app.hud.modals.close_all()
	_feed("NpcGossip", {"npcId": -2, "npcName": "Smith Borin", "greetingText": "Bring me ore and I will make you something fine.",
			"options": [{"kind": "Craft", "name": "Forge something", "indicator": null}]})
	await _shot("06b_craft_gossip")
	app.hud.modals.close_all()


## The journal (14_*): the discovery log (two found, two not, the undiscovered ones dimmed) and the achievements, then the ceremony toasts
## of a discovery and of an achievement landing together (cropped like the skill ceremony).
func _shots_discovery() -> void:
	var hud := app.hud
	_feed("DiscoveryLog", {"total": 30, "discovered": 12, "entries": [
			{"id": 1, "name": "Village well", "xp": 20, "discovered": true},
			{"id": 2, "name": "Old mill", "xp": 30, "discovered": true},
			{"id": 3, "name": "Wolf den", "xp": 60, "discovered": false},
			{"id": 4, "name": "Hermit's hut", "xp": 80, "discovered": false}]})
	_feed("AchievementLog", {"entries": [
			{"id": 1, "name": "First steps", "description": "Walk through the village gate.", "unlocked": true, "title": "Wanderer"},
			{"id": 2, "name": "Hunter", "description": "Defeat ten monsters.", "unlocked": false, "title": "Hunter"},
			{"id": 3, "name": "Explorer", "description": "Discover everything the valley hides.", "unlocked": false, "title": null}]})
	hud.discovery_modal.show_section(DiscoveryModal.Section.DISCOVERIES)
	hud.discovery_modal.open_window()
	await _shot("14_journal_discoveries")
	hud.discovery_modal.show_section(DiscoveryModal.Section.ACHIEVEMENTS)
	await _shot("14a_journal_achievements")
	hud.modals.close_all()
	_feed("DiscoveryUnlocked", {"id": 3, "name": "Wolf den", "xp": 60})
	_feed("AchievementUnlocked", {"id": 1, "name": "First steps", "title": "Wanderer"})
	await _shot("14b_journal_toasts", Rect2i(300, 600, 1000, 300), 2, 3)
	hud.hotbar.get_node("%SkillToast").clear()   # the next shots must not carry it


func _hint_row(id: StringName) -> Dictionary:
	for row: Dictionary in HintCatalog.ROWS:
		if row["id"] == id:
			return row
	return {}


## A left-button press on the stick widget at `offset` from its centre, through the widget's own input handler.
func _press_stick(stick: OnScreenStick, offset: Vector2) -> void:
	var press := InputEventMouseButton.new()
	press.button_index = MOUSE_BUTTON_LEFT
	press.pressed = true
	press.position = stick.size / 2.0 + offset
	stick._gui_input(press)


func _spawn_npc(id: int, tpl: Dictionary, kind: String, pos: Vector2, aggro: bool, hp: float, max_hp: float, indicator: Variant = null) -> void:
	var payload := {"objectId": id, "name": tpl["Name"], "hp": hp, "maxHp": max_hp, "kind": kind, "canAggro": aggro, "level": int(tpl.get("Level", 1)),
			"description": str(tpl.get("InspectText", "") if tpl.get("InspectText") != null else ""), "imageLink": tpl["ImageLink"], "blobLink": tpl["BlobLink"], "ringLink": tpl["RingLink"],
			"size": 72, "isMoving": false, "pos": _p(pos)}
	if indicator != null:
		payload["questIndicator"] = indicator
	_feed("NpcSpawn", payload)


func _p(v: Vector2) -> Dictionary:
	return Wire.point(v)


func _feed(type: String, payload: Variant) -> void:
	var msg := {"type": type, "payload": payload}
	app.session.router.dispatch(JSON.parse_string(JSON.stringify(msg)))


func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame


## Saves the window as a PNG after `settle` frames; with a `region` only that part, scaled up `zoom` times.
func _shot(name: String, region: Rect2i = Rect2i(), zoom: int = 1, settle: int = 6) -> void:
	var img := await _grab(region, settle)
	if zoom > 1:
		img.resize(img.get_width() * zoom, img.get_height() * zoom, Image.INTERPOLATE_NEAREST)
	_save(img, name)


## The window (or `region` of it) as an Image after `settle` frames.
func _grab(region: Rect2i = Rect2i(), settle: int = 6) -> Image:
	await _frames(settle)
	var img := get_tree().root.get_texture().get_image()
	if region.has_area():
		img = img.get_region(region.intersection(Rect2i(Vector2i.ZERO, img.get_size())))
	return img


func _save(img: Image, name: String) -> void:
	var path := ProjectSettings.globalize_path("res://").path_join(out_dir).path_join(name + ".png")
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	img.save_png(path)
	print("saved ", name)
