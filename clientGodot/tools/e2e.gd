extends Node
## End-to-end run of the REAL client scene against a live game server: drives the actual
## screens and controllers through their public signals, asserts on game state, screenshots the key moments.
##
##   docker compose up -d postgres  &&  dotnet run --project server/src
##   godot --path clientGodot res://tools/e2e.tscn [-- out_dir]          (needs a real window for the screenshots)
## It creates guest accounts + characters named E2E<digits> in that server's database.
##
## Exit code is the number of failed checks. Only relies on NPC kinds / quest indicators, not on names, and skips the
## steps the server's data can't exercise (nothing affordable, nothing equippable).

const THROWAWAY_CFG := "e2e_client.cfg"

var app: App
var state: GameState
var session: Session
var clicks: WorldClickController
var out_dir := "tools/out"
var failures := 0
var checks := 0
var _inventory_seen := false


func _ready() -> void:
	_run.call_deferred()


func _run() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() > 0:
		out_dir = args[0]
	get_tree().root.size = Vector2i(1600, 900)
	# A clean slate: no remembered login from a previous run.
	DirAccess.remove_absolute(ProjectSettings.globalize_path("user://auth.cfg"))
	# The Session loads and saves the player's control preferences (a stored joystick scheme or Auto-battle would drive this
	# run by itself): keep it off the real settings file.
	Config.use_scratch_cfg(THROWAWAY_CFG)

	app = load("res://src/app/main.tscn").instantiate()
	get_tree().root.add_child(app)
	session = app.session
	state = session.state

	# `-- --steps=move,quest,shop,inventory,combat,hotbar,chat,auto_battle,reconnect` runs a subset (login + enter
	# always run).
	var only: Array = []
	for a in args:
		if a.begins_with("--steps="):
			only = a.substr("--steps=".length()).split(",")
	await _step_login()
	await _step_enter_world()
	for step in ["move", "quest", "shop", "inventory", "combat", "hotbar", "chat", "auto_battle", "reconnect"]:
		if only.is_empty() or only.has(step):
			await call("_step_" + ("gossip_and_quest" if step == "quest" else step))

	DirAccess.remove_absolute(ProjectSettings.globalize_path(Config.cfg_path))
	print("")
	print("E2E: %d checks, %d failed" % [checks, failures])
	get_tree().quit(failures)


# --- steps ---------------------------------------------------------------------------------------------------------

func _step_login() -> void:
	print("== login as a new guest")
	_check(await _until(func(): return app.login_screen.visible, 10.0), "login screen shows at startup")
	await _shot("e2e_01_login")
	app.login_screen.guest_requested.emit()
	_check(await _until(func(): return app.character_screen.visible, 15.0), "guest login reaches character select")
	_check(await _until(func(): return app.character_screen._create_overlay.visible, 5.0), "a fresh guest is offered character creation straight away")
	await _shot("e2e_02_create_character")

	app.character_screen.create_requested.emit("E2E%d" % (Time.get_ticks_msec() % 100000))
	_check(await _until(func(): return app.character_screen._characters.size() == 1, 10.0), "the created character appears in the list")
	_check(not app.character_screen._create_overlay.visible, "the create dialog closes")


func _step_enter_world() -> void:
	print("== enter the world")
	var id: int = app.character_screen._characters[0]["id"]
	state.inventory.changed.connect(func(): _inventory_seen = true)
	app.character_screen.enter_world_requested.emit(int(id))
	_check(await _until(func(): return state.is_in_game() and app.hud.visible and app.world.visible, 10.0), "entering the world shows world + HUD")
	_check(await _until(func(): return state.world.map != null, 10.0), "the map loads")
	_check(await _until(func(): return state.world.npcs.size() >= 3, 10.0), "NPCs spawn around the player (%d)" % state.world.npcs.size())
	_check(await _until(func(): return state.hotbar.skills.size() >= 10, 10.0), "the skill catalog fills the hotbar (%d skills)" % state.hotbar.skills.size())
	# A new character's bag may be empty: only the packet itself is expected.
	_check(await _until(func(): return _inventory_seen, 10.0), "the Inventory packet arrives (%d items)" % state.inventory.items.size())
	_check(state.self_player.max_hp > 0.0 and state.self_player.name != "", "own PlayerSpawn applied (name=%s hp=%s)" % [state.self_player.name, state.self_player.hp])
	clicks = WorldClickController.new(state, session.commands, session.targeting, session.hotbar_controller)
	await _frames(30)
	await _shot("e2e_03_world")


func _step_move() -> void:
	print("== movement")
	var me := state.self_player
	var start := me.position_at(Clock.now_ms(), Clock.offset_ms)
	clicks.handle_click(MOUSE_BUTTON_RIGHT, start + Vector2(150, 40), false)
	_check(await _until(func(): return me.is_moving, 5.0), "a ground right-click starts a server-driven move")
	# The server may route around obstacles or nudge the target to walkable ground, so compare with ITS final destination.
	var dest := me.move_final_dest
	_check(await _until(func(): return not me.is_moving, 20.0), "the move ends (MoveStop)")
	_check(me.pos.distance_to(dest) < 20.0, "arrived where the server said (%.0f px from its final destination)" % me.pos.distance_to(dest))
	_check(me.pos.distance_to(start) > 50.0, "and actually moved (%.0f px)" % me.pos.distance_to(start))
	_check(app.world.camera_focus().distance_to(me.pos) < 2.0, "the camera follows the player")
	# A click on the screen point over the ground under the player's feet comes back as that ground point.
	var feet: Variant = app.world.world_to_screen(me.pos)
	var ground: Variant = app.world.pick_at(feet).ground if feet != null else null
	_check(ground != null and (ground as Vector2).distance_to(me.pos) < 2.0, "picking the screen point over the player's feet gives the ground there")
	# ...and the screen point over the middle of the nearest NPC's body (36 px up its 72 px figure) picks that NPC.
	var npc := _find_nearest_npc(func(_n: NpcModel): return true)
	if npc == null:
		print("   (no NPC in view, NPC picking skipped)")
	else:
		var body: Variant = app.world.world_to_screen(npc.position_at(Clock.now_ms(), Clock.offset_ms), 36.0)
		var hit: Dictionary = app.world.pick_at(body).hit() if body != null else {}
		_check(hit == {"kind": WorldModel.KIND_NPC, "id": npc.id}, "picking the screen point over %s's body gives that NPC (got %s)" % [npc.name, hit])


func _step_gossip_and_quest() -> void:
	print("== quest giver")
	var giver := _find_npc(func(n: NpcModel): return n.kind == "Civilian" and n.quest_indicator != "")
	if giver == null:
		_check(false, "found a quest giver (Civilian with a quest indicator)")
		return
	clicks.handle_click(MOUSE_BUTTON_RIGHT, giver.position_at(Clock.now_ms(), Clock.offset_ms), false)
	var opened := await _until(func(): return app.hud.gossip_modal.is_open() or app.hud.quest_dialogue.is_open(), 20.0)
	_check(opened, "right-clicking %s opens its gossip menu / quest window" % giver.name)
	if not opened:
		return
	await _frames(10)
	await _shot("e2e_04_quest_window")
	if app.hud.gossip_modal.is_open():
		var quest_opt: Dictionary = {}
		for opt in state.gossip.options:
			if opt.get("kind") == "Quest":
				quest_opt = opt
				break
		_check(not quest_opt.is_empty(), "the gossip menu lists a quest")
		app.hud.gossip_modal.quest_selected.emit(int(quest_opt.get("questId", 0)))
		_check(await _until(func(): return app.hud.quest_dialogue.is_open(), 5.0), "picking a quest opens the quest dialogue")
		await _frames(10)
		await _shot("e2e_05_quest_dialogue")
	var quest_before := state.quest.active_quests().size()
	var offer: Array = state.quest.offerable
	if offer.is_empty():
		_check(false, "the dialogue offers a quest")
		return
	app.hud.quest_dialogue.accept_requested.emit(int(offer[0]["questId"]))
	_check(await _until(func(): return state.quest.active_quests().size() == quest_before + 1, 5.0), "accepting adds an Active quest to the log")
	await _frames(10)
	var tracker_entries := app.hud.quest_tracker.get_child_count()
	_check(tracker_entries >= 1, "the HUD quest tracker lists it (%d)" % tracker_entries)
	await _shot("e2e_06_quest_accepted")
	app.hud.modals.close_all()


func _step_shop() -> void:
	print("== merchant")
	var merchant := _find_npc(func(n: NpcModel): return n.kind == "Merchant" and n.name == "Merchant")
	if merchant == null:
		merchant = _find_npc(func(n: NpcModel): return n.kind == "Merchant")
	if merchant == null:
		_check(false, "found a Merchant")
		return
	clicks.handle_click(MOUSE_BUTTON_RIGHT, merchant.position_at(Clock.now_ms(), Clock.offset_ms), false)
	var opened := await _until(func(): return app.hud.shop_modal.is_open(), 25.0)
	_check(opened, "right-clicking the merchant opens the shop (the server walked us over)")
	if not opened:
		return
	await _frames(10)
	await _shot("e2e_07_shop")
	var gold_before := state.self_player.gold
	var items_before := state.inventory.items.size()
	var pick: Dictionary = {}
	for it in state.shop.items:
		if float(it.get("price", 0)) <= float(state.self_player.gold) and float(it.get("price", 0)) > 0.0:
			pick = it
			break
	if pick.is_empty():
		# The server starts a character with 0 gold: nothing to buy is a fact, not a failure.
		print("   (nothing affordable with %d gold, purchase skipped)" % gold_before)
		app.hud.modals.close_all()
		return
	app.hud.shop_modal.buy_requested.emit(int(pick["templateId"]))
	_check(await _until(func(): return state.self_player.gold < gold_before, 5.0), "buying lowers gold (%d -> %d)" % [gold_before, state.self_player.gold])
	_check(await _until(func(): return state.inventory.items.size() >= items_before, 5.0), "the bought item lands in the bag")
	await _frames(10)
	await _shot("e2e_08_shop_after_buy")
	app.hud.modals.close_all()


func _step_inventory() -> void:
	print("== inventory + equipment")
	app.hud.top_bar.inventory_toggled.emit()
	_check(await _until(func(): return app.hud.inventory_modal.is_open(), 3.0), "the bag button opens the inventory")
	var bag := state.inventory.bag_items()
	var equippable := bag.filter(func(i): return String(i.get("equipSlot", "") if i.get("equipSlot") != null else "") != "")
	if not equippable.is_empty():
		var item: Dictionary = equippable[0]
		var slot := String(item["equipSlot"])
		app.hud.inventory_modal._on_cell_pressed(int(item["objectId"]))
		await _frames(5)
		await _shot("e2e_09_inventory")
		app.hud.inventory_modal.equip_requested.emit(int(item["objectId"]))
		var item_id := int(item["objectId"])
		var is_equipped := func() -> bool: return int(state.inventory.equipped_in_slot(slot).get("objectId", -1)) == item_id
		_check(await _until(is_equipped, 5.0), "equipping puts the item in the %s slot" % slot)
		await _frames(10)
		app.hud.inventory_modal.unequip_requested.emit(slot)
		_check(await _until(func(): return not is_equipped.call(), 5.0), "unequipping returns it to the bag")
	else:
		print("   (nothing equippable in the bag, skipped)")
	app.hud.top_bar.inventory_toggled.emit()
	_check(await _until(func(): return not app.hud.inventory_modal.is_open(), 3.0), "the bag button closes it again")


func _step_combat() -> void:
	print("== combat")
	var rat := _find_nearest_npc(func(n: NpcModel): return n.kind == "Monster" and n.max_hp <= 60.0)
	if rat == null:
		rat = _find_nearest_npc(func(n: NpcModel): return n.kind == "Monster")
	if rat == null:
		_check(false, "found a monster")
		return
	var rat_id := rat.id
	var start_hp := rat.hp
	# Who landed the killing blow? On the real server a Guard (or another player) can steal it, and only the killer gets XP.
	var killer := [Wire.NO_ID]
	session.router.on("CombatHit", func(m: Dictionary):
		var p: Dictionary = m.get("payload", {})
		if bool(p.get("isDead", false)) and Wire.id(p.get("targetId", 0)) == rat_id:
			killer[0] = Wire.id(p.get("attackerId", 0)))
	var exp_before := state.self_player.exp + state.self_player.level * 100000.0
	clicks.handle_click(MOUSE_BUTTON_RIGHT, rat.position_at(Clock.now_ms(), Clock.offset_ms), false)
	_check(state.targeting.target_id == rat_id, "right-click selects the monster (%s)" % rat.name)
	_check(await _until(func(): return app.hud.target_panel.visible, 3.0), "the target panel appears")
	var engaged := await _until(func(): return rat.hp < start_hp or not state.world.npcs.has(rat_id), 40.0)
	_check(engaged, "the server walks us up and the fight starts (hp %s -> %s)" % [start_hp, rat.hp])
	await _frames(10)
	await _shot("e2e_10_combat")
	var killed := await _until(func(): return not state.world.npcs.has(rat_id), 90.0)
	_check(killed, "the monster dies")
	if killed:
		_check(not state.targeting.has_target(), "the dead target is deselected")
		if killer[0] == state.self_player.id:
			_check(await _until(func(): return state.self_player.exp + state.self_player.level * 100000.0 > exp_before, 8.0), "killing it grants experience")
		else:
			print("   (we did not land the killing blow (killer id %s: a guard/another player, or it left our view), so no XP is expected)" % ("unseen" if killer[0] == Wire.NO_ID else str(killer[0])))
	await _frames(10)
	await _shot("e2e_11_after_combat")


func _step_hotbar() -> void:
	print("== hotbar")
	var skill: Dictionary = {}
	for s in state.hotbar.skills:
		if not bool(s.get("requiresTarget", false)) and not bool(s.get("isGroundTargeted", false)) and float(s.get("manaCost", 0)) <= state.self_player.mp:
			skill = s
			break
	if skill.is_empty():
		print("   (no self-cast skill affordable, skipped)")
		return
	var template_id := int(skill["templateId"])
	session.hotbar_controller.activate_slot(template_id)
	_check(await _until(func(): return state.hotbar.cooldown_start.has(template_id), 5.0), "casting %s starts its cooldown" % skill.get("name"))
	await _frames(15)
	await _shot("e2e_12_hotbar_cooldown")


func _step_chat() -> void:
	print("== chat")
	var text := "hello from godot %d" % (Time.get_ticks_msec() % 1000)
	app.hud.chat_panel.message_submitted.emit(text)
	_check(await _until(func(): return state.chat.messages.any(func(m): return String(m.get("text", "")) == text), 5.0), "our own chat message comes back (ChatReceived)")


## Auto-battle runs on the SERVER: switching it on is answered with an AutoBattleStatus (the badge leaves "starting"),
## switching it off is answered too. Done through the model, like the HUD button does.
func _step_auto_battle() -> void:
	print("== auto-battle")
	var controls := state.controls
	controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	_check(await _until(func(): return not session.auto_battle.is_waiting(), 5.0), "SetAutoBattle(on) is answered with an AutoBattleStatus")
	_check(controls.auto_mode == ControlSettings.AutoMode.BATTLE and session.auto_battle.is_on(),
			"the server runs it (the badge says: %s)" % state.autopilot.text())
	await _frames(20)
	await _shot("e2e_14b_auto_battle")
	controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	_check(await _until(func(): return not session.auto_battle.is_waiting(), 5.0), "SetAutoBattle(off) is answered too")
	_check(not session.auto_battle.is_on() and controls.auto_mode == ControlSettings.AutoMode.OFF, "and it is off again")


func _step_reconnect() -> void:
	print("== dropped connection")
	var me_id := state.self_player.id
	# Auto-battle belongs to the character on the server, not to the connection: the character keeps fighting after the drop
	# and the first status after the re-login says so (the client forgets its own idea of it at the boundary and adopts that).
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	var was_running := await _until(func(): return session.auto_battle.is_on() and not session.auto_battle.is_waiting(), 5.0)
	_check(was_running, "Auto-battle is running before the drop")
	# Drop the socket from our side: to the client it is an unintentional close, exactly like a network blip.
	session.net.simulate_drop()
	_check(await _until(func(): return app.conn_banner.visible, 5.0), "an abnormal close shows the 'Connection lost' banner")
	await _shot("e2e_15_connection_lost")
	_check(await _until(func(): return not app.conn_banner.visible and app._in_game and app.hud.visible, 40.0), "the client reconnects and re-enters the same character on its own")
	_check(state.self_player != null and state.self_player.id == me_id, "same character id after reconnecting")
	_check(await _until(func(): return state.world.npcs.size() > 0, 10.0), "the world repopulates")
	if was_running:
		_check(await _until(func(): return state.controls.auto_mode == ControlSettings.AutoMode.BATTLE and session.auto_battle.is_on(), 10.0),
				"Auto-battle is still on after the reconnect (the first status adopted it; nothing switched it off)")
		state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)   # leave the character quiet
		await _until(func(): return not session.auto_battle.is_waiting(), 5.0)
	await _frames(20)
	await _shot("e2e_16_reconnected")


# --- helpers -------------------------------------------------------------------------------------------------------

func _find_npc(pred: Callable) -> NpcModel:
	for id in state.world.npcs:
		if pred.call(state.world.npcs[id]):
			return state.world.npcs[id]
	return null


func _find_nearest_npc(pred: Callable) -> NpcModel:
	var me := state.self_player.position_at(Clock.now_ms(), Clock.offset_ms)
	var best: NpcModel = null
	var best_d := INF
	for id in state.world.npcs:
		var n: NpcModel = state.world.npcs[id]
		if not pred.call(n):
			continue
		var d := me.distance_to(n.position_at(Clock.now_ms(), Clock.offset_ms))
		if d < best_d:
			best_d = d
			best = n
	return best


func _check(ok: bool, what: String) -> void:
	checks += 1
	if not ok:
		failures += 1
	print("  %s  %s" % ["ok  " if ok else "FAIL", what])


func _until(cond: Callable, timeout_sec: float) -> bool:
	var deadline := Time.get_ticks_msec() + int(timeout_sec * 1000.0)
	while Time.get_ticks_msec() < deadline:
		if cond.call():
			return true
		await get_tree().process_frame
	return cond.call()


func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame


func _shot(name: String) -> void:
	await _frames(4)
	var img := get_tree().root.get_texture().get_image()
	var path := ProjectSettings.globalize_path("res://").path_join(out_dir).path_join(name + ".png")
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	img.save_png(path)
