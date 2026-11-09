extends TestCase
## Server packet -> model changes, driven straight through the Session's router (no socket involved).
## Port of the behavior AppController._onMessage implemented.

var session: Session
var state: GameState


func before_each() -> void:
	session = Session.new()
	root.add_child(session)   # runs _ready: creates net/auth, registers every handler module
	state = session.state
	state.begin_session(1)


func after_each() -> void:
	session.queue_free()


func _send(type: String, payload: Variant = null, extra: Dictionary = {}) -> void:
	var msg := {"type": type}
	if payload != null:
		msg["payload"] = payload
	msg.merge(extra)
	# Round-trip through JSON so numbers arrive as floats, exactly as they do off the wire.
	session.router.dispatch(JSON.parse_string(JSON.stringify(msg)))


func _spawn_npc(id: int, kind: String = "Monster") -> void:
	_send("NpcSpawn", {"objectId": id, "name": "Mob%d" % id, "hp": 50, "maxHp": 50, "kind": kind, "level": 2,
			"pos": {"x": 100, "y": 100, "z": 0}})


func test_player_spawn_updates_self() -> void:
	_send("PlayerSpawn", {"objectId": 1, "name": "Me", "hp": 90, "maxHp": 100, "level": 5, "isMoving": false,
			"pos": {"x": 10, "y": 20, "z": 0}})
	assert_eq(state.self_player.name, "Me")
	assert_eq(state.self_player.level, 5)
	assert_eq(state.self_player.pos, Vector2(10, 20))
	assert_true(state.world.other_players.is_empty())


func test_player_spawn_creates_other_players_by_int_id() -> void:
	_send("PlayerSpawn", {"objectId": 42, "name": "Bob", "hp": 10, "maxHp": 10, "level": 1, "isMoving": false,
			"pos": {"x": 1, "y": 2, "z": 0}})
	assert_true(state.world.other_players.has(42), "keyed by int, not float")
	assert_eq(state.world.other_players[42].name, "Bob")
	_send("PlayerDespawn", {"objectId": 42})
	assert_false(state.world.other_players.has(42))


func test_move_start_and_stop_for_an_unseen_player_creates_it() -> void:
	_send("MoveStart", {"objectId": 77, "start": {"x": 0, "y": 0, "z": 0}, "dest": {"x": 100, "y": 0, "z": 0},
			"startTime": 1000, "arrivalTime": 2000})
	var p: PlayerModel = state.world.other_players.get(77)
	assert_not_null(p)
	assert_true(p.is_moving)
	_send("MoveStop", {"objectId": 77, "pos": {"x": 100, "y": 0, "z": 0}})
	assert_false(p.is_moving)
	assert_eq(p.pos, Vector2(100, 0))


func test_move_events_for_an_unknown_npc_are_ignored() -> void:
	_send("MoveStart", {"objectId": -99, "start": {"x": 0, "y": 0}, "dest": {"x": 1, "y": 1}, "startTime": 0, "arrivalTime": 1})
	assert_true(state.world.npcs.is_empty(), "NPCs only ever come from NpcSpawn")


func test_self_move_uses_final_dest() -> void:
	_send("MoveStart", {"objectId": 1, "start": {"x": 0, "y": 0}, "dest": {"x": 10, "y": 0}, "finalDest": {"x": 99, "y": 5},
			"startTime": 0, "arrivalTime": 100})
	assert_eq(state.self_player.move_final_dest, Vector2(99, 5))


func test_npc_spawn_and_despawn_clears_its_target() -> void:
	_spawn_npc(-3)
	assert_true(state.world.npcs.has(-3))
	state.targeting.set_target(-3, false, false)
	_send("NpcDespawn", {"objectId": -3})
	assert_false(state.world.npcs.has(-3))
	assert_false(state.targeting.has_target(), "despawning the selected NPC drops the selection")


func test_npc_quest_indicator_set_and_cleared() -> void:
	_spawn_npc(-3, "Civilian")
	_send("NpcQuestIndicator", {"npcId": -3, "indicator": "GoldQuestion"})
	assert_eq(state.world.npcs[-3].quest_indicator, "GoldQuestion")
	_send("NpcQuestIndicator", {"npcId": -3, "indicator": null})
	assert_eq(state.world.npcs[-3].quest_indicator, "")


func test_loot_and_resource_nodes() -> void:
	_send("LootSpawn", {"objectId": 8, "templateId": 14, "name": "Log", "stackable": true, "count": 2, "pos": {"x": 5, "y": 5}})
	assert_true(state.world.ground_items.has(8))
	_send("LootDespawn", {"objectId": 8})
	assert_false(state.world.ground_items.has(8))

	_send("ResourceNodeSpawn", {"objectId": 6, "templateId": 1, "name": "Oak", "available": true, "pos": {"x": 1, "y": 1}})
	_send("ResourceNodeUpdate", {"objectId": 6, "available": false})
	assert_false(state.world.resource_nodes[6].available)
	_send("ResourceNodeDespawn", {"objectId": 6})
	assert_true(state.world.resource_nodes.is_empty())


func test_combat_hit_updates_hp_and_clears_a_dead_target() -> void:
	_spawn_npc(-3)
	state.targeting.set_target(-3, true, false)
	_send("CombatHit", {"attackerId": 1, "targetId": -3, "targetHp": 20, "isDead": false})
	assert_eq(state.world.npcs[-3].hp, 20.0)
	assert_true(state.targeting.has_target())
	_send("CombatHit", {"attackerId": 1, "targetId": -3, "targetHp": 0, "isDead": true})
	assert_false(state.targeting.has_target())


func test_combat_hit_on_self_updates_the_player() -> void:
	_send("CombatHit", {"attackerId": -3, "targetId": 1, "targetHp": 55, "isDead": false})
	assert_eq(state.self_player.hp, 55.0)


func test_cast_started_sets_the_bar_and_our_own_cooldown() -> void:
	state.hotbar.set_catalog([{"templateId": 2, "name": "Bolt", "cooldownMs": 5000}])
	_spawn_npc(-3)
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 1000, "castEnd": 1800})
	assert_eq(state.world.npcs[-3].cast_start, 1000.0)
	assert_false(state.hotbar.cooldown_start.has(2), "someone else's cast must not start OUR cooldown")
	_send("CastStarted", {"casterId": 1, "skillId": 2, "castStart": 2000, "castEnd": 2600})
	assert_eq(state.hotbar.cooldown_start[2]["castStart"], 2000.0)
	assert_eq(state.hotbar.cooldown_start[2]["cooldownMs"], 5000.0)


func _skills() -> Array:
	return [{"templateId": 2, "skillId": "fireball", "name": "Fireball", "class": "Magic", "cooldownMs": 5000},
			{"templateId": 20, "skillId": "auto_attack_melee", "name": "Attack", "class": "Combat", "cooldownMs": 400}]


func test_cast_started_keeps_the_skill_and_its_class() -> void:
	state.hotbar.set_catalog(_skills())
	_spawn_npc(-3)
	_spawn_npc(-4)
	_send("CastStarted", {"casterId": -3, "skillId": 20, "castStart": 1000, "castEnd": 1400, "targetId": -4})
	var caster: NpcModel = state.world.npcs[-3]
	assert_eq(caster.cast_skill_id, "auto_attack_melee", "the catalog's string id, resolved once here")
	assert_eq(caster.cast_class, "Combat")
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 2000, "castEnd": 3000})
	assert_eq([caster.cast_skill_id, caster.cast_class], ["fireball", "Magic"], "the next cast replaces them")
	_send("CastStarted", {"casterId": -3, "skillId": 99, "castStart": 4000, "castEnd": 4400, "targetId": null})
	assert_eq([caster.cast_skill_id, caster.cast_class], ["", ""], "a skill the catalog does not have: unknown, not a crash")


func test_cast_started_turns_the_caster_toward_its_target_static_art_too() -> void:
	_spawn_npc(-3)        # at (100, 100)
	_send("NpcSpawn", {"objectId": -4, "name": "Far", "hp": 5, "maxHp": 5, "kind": "Monster", "pos": {"x": 100, "y": 400}})
	var caster: NpcModel = state.world.npcs[-3]
	assert_eq(caster.facing_dir, Vector2.ZERO)
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 1000, "castEnd": 1400, "targetId": -4})
	assert_eq(caster.facing_dir, Vector2(0, 300), "toward the victim, from where the caster stands")
	# At the player: the local one stands at the default spawn spot until a PlayerSpawn says otherwise.
	state.self_player.stop_at(Vector2(-200, 100))
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 2000, "castEnd": 2400, "targetId": 1})
	assert_eq(caster.facing_dir, Vector2(-300, 0), "the local player is a target too")


func test_cast_started_turns_toward_the_ground_point_of_a_ground_skill() -> void:
	_spawn_npc(-3)
	var caster: NpcModel = state.world.npcs[-3]
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 1000, "castEnd": 2000, "pos": {"x": 400, "y": 100, "z": 0}})
	assert_eq(caster.facing_dir, Vector2(300, 0))
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 3000, "castEnd": 4000})
	assert_eq(caster.facing_dir, Vector2(300, 0), "a self cast (no target, no point) keeps the heading")
	# A target that is not in view cannot be looked at, the ground point still can.
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 5000, "castEnd": 6000, "targetId": -77, "pos": {"x": 100, "y": -200}})
	assert_eq(caster.facing_dir, Vector2(0, -300))


func test_cast_interrupted_forgets_the_cast() -> void:
	state.hotbar.set_catalog(_skills())
	_spawn_npc(-3)
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 1000, "castEnd": 2000, "targetId": 1})
	_send("CastInterrupted", {"casterId": -3, "skillId": 2, "reason": "interrupted"})
	var caster: NpcModel = state.world.npcs[-3]
	assert_eq([caster.cast_start, caster.cast_skill_id, caster.cast_class], [-1.0, "", ""])


func test_a_hit_is_stamped_on_the_target() -> void:
	_spawn_npc(-3)
	var before := Clock.server_now_ms()
	_send("CombatHit", {"attackerId": 1, "targetId": -3, "damage": 5, "targetHp": 20, "isDead": false})
	var npc: NpcModel = state.world.npcs[-3]
	assert_true(npc.last_hit_ms >= before and npc.last_hit_ms <= Clock.server_now_ms(), "stamped with the server clock now")
	assert_eq(state.self_player.last_hit_ms, -1.0, "the attacker is not the one flinching")
	_send("CombatHit", {"attackerId": -3, "targetId": 1, "targetHp": 55, "isDead": false})
	assert_true(state.self_player.last_hit_ms >= before)


func test_cast_interrupted_clears_the_bar_and_flashes_for_self() -> void:
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	state.hotbar.set_catalog([{"templateId": 2, "name": "Bolt", "class": "Magic"},
			{"templateId": 1, "name": "Attack", "class": "Combat"}])
	state.targeting.set_target(-3, true, false)
	state.self_player.set_cast(1.0, 2.0)

	_send("CastInterrupted", {"casterId": 1, "skillId": 2, "reason": "cooldown"})
	assert_eq(state.self_player.cast_start, -1.0)
	assert_eq(flashes, ["Skill on cooldown"])
	assert_true(state.targeting.has_target(), "the selection survives an interrupted cast")
	assert_false(state.targeting.is_attacking(-3), "but the attack dedup anchor is dropped")

	_send("CastInterrupted", {"casterId": 1, "skillId": 1, "reason": "cooldown"})
	assert_eq(flashes.size(), 1, "auto-attack 'cooldown' interrupts are re-queued, never flashed")

	_send("CastInterrupted", {"casterId": 1, "skillId": 2, "reason": "no_mana"})
	assert_eq(flashes[1], "Not enough mana")


func test_cast_interrupted_for_someone_else_leaves_our_state_alone() -> void:
	_spawn_npc(-3)
	state.world.npcs[-3].set_cast(1.0, 2.0)
	state.targeting.set_target(-3, true, false)
	_send("CastInterrupted", {"casterId": -3, "skillId": 2, "reason": "cooldown"})
	assert_eq(state.world.npcs[-3].cast_start, -1.0)
	assert_true(state.targeting.is_attacking(-3))


func test_gather_start_sets_the_channel_on_the_actor() -> void:
	_send("GatherStart", {"actorId": 1, "objectId": 6, "durationMs": 3000})
	assert_true(state.self_player.channel_end - state.self_player.channel_start == 3000.0)


func test_gather_start_turns_toward_the_node() -> void:
	_send("ResourceNodeSpawn", {"objectId": 6, "templateId": 1, "name": "Oak", "available": true, "pos": {"x": 500, "y": 300}})
	state.self_player.stop_at(Vector2(200, 300))
	_send("GatherStart", {"actorId": 1, "objectId": 6, "durationMs": 3000})
	assert_eq(state.self_player.facing_dir, Vector2(300, 0), "toward the tree, static art too")
	_send("GatherStart", {"actorId": 1, "objectId": 77, "durationMs": 3000})
	assert_eq(state.self_player.facing_dir, Vector2(300, 0), "a node out of view: nothing to look at, the heading stays")


func test_buffs_for_self_and_for_others() -> void:
	_spawn_npc(-3)
	_send("BuffApplied", {"actorId": 1, "buffId": "rage", "stacks": 2, "appliedAt": 0, "expiresAt": 5000, "statusEffect": null, "power": null})
	assert_eq(state.buffs.list().size(), 1)
	assert_eq(state.buffs.list()[0]["power"], 1.0, "null power defaults to 1")
	assert_eq(state.buffs.list()[0]["status_effect"], "")

	_send("BuffApplied", {"actorId": -3, "buffId": "frost", "stacks": 1, "appliedAt": 0, "expiresAt": 5000, "statusEffect": "Root", "power": 1})
	assert_eq(state.buffs.list().size(), 1, "an NPC's buff must not land on our own bar")
	assert_eq(state.world.actor_buffs[-3].list()[0]["status_effect"], "Root")

	_send("BuffExpired", {"actorId": -3, "buffId": "frost"})
	assert_true(state.world.actor_buffs[-3].is_empty())
	_send("BuffExpired", {"actorId": 1, "buffId": "rage"})
	assert_true(state.buffs.is_empty())


func test_flag_state_changed() -> void:
	_send("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 0, "y": 0}})
	_send("FlagStateChanged", {"actorId": 42, "isFlagged": true, "isPk": false})
	assert_true(state.world.other_players[42].is_flagged)
	_send("FlagStateChanged", {"actorId": 1, "isFlagged": false, "isPk": true})
	assert_true(state.self_player.is_pk)
	_send("FlagStateChanged", {"actorId": 999, "isFlagged": true, "isPk": true})   # stale: no crash


func test_projectiles_skillshots_and_effects() -> void:
	_send("ProjectileLaunch", {"projectileId": 3, "attackerId": 1, "targetId": -3, "origin": {"x": 0, "y": 0}, "launchTime": 0, "speed": 100})
	assert_true(state.world.projectiles.has(3))
	_send("ProjectileEnd", {"projectileId": 3})
	assert_true(state.world.projectiles.is_empty())

	_send("SkillshotLaunch", {"skillshotId": 4, "casterId": 1, "origin": {"x": 0, "y": 0}, "aimPoint": {"x": 5, "y": 0}, "launchTime": 0, "speed": 100})
	assert_true(state.world.skillshots.has(4))
	_send("SkillshotEnd", {"skillshotId": 4})
	assert_true(state.world.skillshots.is_empty())

	var seen: Array = []
	state.world.ground_indicator_added.connect(func(d): seen.append(d))
	state.world.effect_burst_added.connect(func(d): seen.append(d))
	_send("GroundTargetIndicator", {"pos": {"x": 7, "y": 8}, "radius": 60, "expiresAt": 9999})
	_send("SkillEffectShown", {"pos": {"x": 1, "y": 2}, "radius": 30, "color": "#ff0000", "expiresAt": 5, "durationMs": 400})
	assert_eq(seen.size(), 2)
	assert_eq(seen[0]["radius"], 60.0)
	assert_eq(seen[1]["color"], Color("#ff0000"))


func test_player_account_packets() -> void:
	_send("Inventory", {"items": [{"objectId": 1, "name": "Log"}], "stats": {"armor": 3}})
	assert_eq(state.inventory.items.size(), 1)
	assert_eq(state.inventory.stats["armor"], 3.0)

	_send("GoldUpdate", {"gold": 250})
	assert_eq(state.self_player.gold, 250)
	_send("ManaUpdate", {"mp": 20, "maxMp": 60})
	assert_true(state.self_player.has_mana)
	_send("ExpUpdate", {"level": 3, "exp": 40, "expToNext": 300})
	assert_eq(state.self_player.level, 3)
	assert_eq(state.self_player.exp_to_next, 300.0)

	var leveled := [false]
	state.self_player.level_up.connect(func(): leveled[0] = true)
	_send("LevelUp", {})
	assert_true(leveled[0])


func test_catalogs() -> void:
	# SkillCatalog's payload is the raw array itself, not an object.
	_send("SkillCatalog", [{"templateId": 2, "name": "B"}, {"templateId": 1, "name": "A"}])
	assert_eq(state.hotbar.skills[0]["name"], "A")
	_send("BuffCatalog", [{"buffId": "x", "name": "X", "tooltipLines": []}])
	assert_eq(state.buff_catalog.get_entry("x")["name"], "X")


func test_learned_skills_replace_the_learned_set_and_arrive_after_the_catalog() -> void:
	_send("SkillCatalog", [{"templateId": 1, "name": "Strike", "class": "Warrior", "unlockLevel": 2},
			{"templateId": 2, "name": "Rush", "class": "Warrior", "unlockLevel": 0},
			{"templateId": 6, "name": "Fireball", "class": "Mage", "unlockLevel": -1}])
	assert_false(state.hotbar.has_learned_list(), "an older server sends no list: the fallback")
	_send("LearnedSkills", {"skills": [2]})
	assert_true(state.hotbar.has_learned_list())
	assert_eq(state.hotbar.learned, [2])
	assert_eq(state.hotbar.displayed_skills().map(func(s): return int(s["templateId"])), [1, 2], "Strike locked, Rush learned, Fireball hidden")
	assert_eq(state.hotbar.locked_level(1), 2)
	_send("LearnedSkills", {"skills": [1, 2]})
	assert_eq(state.hotbar.learned, [1, 2], "the whole list replaces ours")
	assert_eq(state.hotbar.locked_level(1), 0)
	_send("LearnedSkills", {"skills": []})
	assert_true(state.hotbar.learned.is_empty())
	_send("LearnedSkills", {"skills": null})   # strip_nulls drops it: no crash, an empty list
	assert_true(state.hotbar.has_learned_list() and state.hotbar.learned.is_empty())


func test_skill_learned_updates_the_set_and_raises_the_ceremony_signal() -> void:
	_send("SkillCatalog", [{"templateId": 1, "name": "Strike", "class": "Warrior", "unlockLevel": 2}])
	_send("LearnedSkills", {"skills": []})
	var heard: Array = []
	state.hotbar.skill_learned.connect(func(skill): heard.append(skill))
	_send("SkillLearned", {"skillId": 1, "name": "Strike", "source": "level", "level": 2})
	assert_eq(heard, [{"templateId": 1, "name": "Strike", "source": "level", "level": 2}])
	assert_true(state.hotbar.is_learned(1), "up to date even before the LearnedSkills that follows")
	var bar_rebuilds := [0]
	state.hotbar.changed.connect(func(): bar_rebuilds[0] += 1)
	_send("LearnedSkills", {"skills": [1]})
	assert_eq(bar_rebuilds[0], 0, "the list that follows is the set the notice already made: no second rebuild")


func test_a_quest_offer_keeps_the_reward_skill_name() -> void:
	_send("NpcDialogue", {"npcId": -2, "npcName": "Gus", "isMerchant": false, "active": [],
			"offerable": [{"questId": 1, "rewardExp": 10, "rewardSkillName": "Charge"}, {"questId": 2, "rewardSkillName": null}]})
	assert_eq(QuestObjectiveText.reward_line(state.quest.offerable[0]), "Reward: 10 exp, Навык: Charge")
	assert_eq(QuestObjectiveText.reward_line(state.quest.offerable[1]), "", "null: the packet's explicit null is stripped")


func test_the_repeatable_fields_survive_the_router_and_null_reads_false() -> void:
	_send("NpcDialogue", {"npcId": -2, "npcName": "Board", "isMerchant": false, "active": [{"questId": 2, "repeatable": null}],
			"offerable": [{"questId": 1, "repeatable": true}]})
	assert_true(QuestObjectiveText.is_repeatable(state.quest.offerable[0]))
	assert_false(QuestObjectiveText.is_repeatable(state.quest.active[0]), "an explicit null is stripped: not repeatable")
	_send("QuestLog", {"quests": [{"questId": 1, "state": "Completed", "repeatable": true, "timesCompleted": 2},
			{"questId": 2, "state": "Active", "repeatable": true, "timesCompleted": null}]})
	assert_true(QuestObjectiveText.is_repeatable(state.quest.log[0]))
	assert_eq(QuestObjectiveText.times_completed_line(state.quest.log[0]), "Выполнено 2 раза")
	assert_eq(QuestObjectiveText.times_completed_line(state.quest.log[1]), "", "null count reads 0")


func test_craft_open_fills_the_craft_model_each_time() -> void:
	var opened := [0]
	state.craft.opened.connect(func(): opened[0] += 1)
	_send("CraftOpen", {"npcId": -5, "npcName": "Smith", "recipes": [{"recipeId": 3, "name": "Iron Sword", "canCraft": false}]})
	assert_eq(state.craft.npc_id, -5)
	assert_true(state.craft.has_npc())
	assert_eq(state.craft.npc_name, "Smith")
	assert_eq(state.craft.recipes.size(), 1)
	_send("CraftOpen", {"npcId": -5, "npcName": "Smith", "recipes": [{"recipeId": 3, "name": "Iron Sword", "canCraft": true}, {"recipeId": 4, "name": "Belt"}]})
	assert_eq(opened[0], 2, "the re-send after a craft re-renders")
	assert_eq(state.craft.recipes.size(), 2)
	state.close_windows()
	assert_false(state.craft.has_npc(), "closing the windows clears it")


func test_exp_update_carries_the_level_cap_and_keeps_it_when_absent() -> void:
	_send("ExpUpdate", {"level": 14, "exp": 40, "expToNext": 300, "maxLevel": 15})
	assert_eq(state.self_player.max_level, 15)
	assert_false(state.self_player.is_max_level())
	_send("ExpUpdate", {"level": 15, "exp": 0, "expToNext": 300})
	assert_eq(state.self_player.max_level, 15, "a packet without the field keeps the known cap")
	assert_true(state.self_player.is_max_level())


func test_dialog_packets_open_their_models() -> void:
	var opened: Array = []
	state.shop.opened.connect(func(): opened.append("shop"))
	state.gossip.opened.connect(func(): opened.append("gossip"))
	state.quest.dialogue_changed.connect(func(): opened.append("dialogue"))

	_send("ShopOpen", {"merchantId": -2, "npcName": "Gus", "gold": 10, "items": []})
	_send("NpcGossip", {"npcId": -2, "npcName": "Gus", "greetingText": "Hi", "options": []})
	_send("NpcDialogue", {"npcId": -2, "npcName": "Gus", "isMerchant": false, "offerable": [{"questId": 1}], "active": []})
	assert_eq(opened, ["shop", "gossip", "dialogue"])
	assert_eq(state.shop.npc_id, -2)
	assert_eq(state.quest.npc_id, -2)

	_send("QuestLog", {"quests": [{"questId": 1, "state": "Active"}]})
	assert_eq(state.quest.log.size(), 1)


func test_npc_dialogue_close_clears_the_open_dialogue_of_that_npc_only() -> void:
	_send("NpcDialogue", {"npcId": -2, "npcName": "Gus", "isMerchant": false, "offerable": [{"questId": 1}], "active": []})
	_send("NpcDialogueClose", {"npcId": -9})
	assert_eq(state.quest.npc_id, -2, "another NPC's close does not touch this window")
	_send("NpcDialogueClose", {"npcId": -2})
	assert_false(state.quest.has_dialogue())
	assert_true(state.quest.offerable.is_empty())
	_send("NpcDialogueClose", {"npcId": -2})   # a second one is harmless


func test_chat_received_is_stored() -> void:
	var got := []
	state.chat.message_added.connect(func(m): got.append(m))
	_send("ChatReceived", {"senderId": 42, "senderName": "Bob", "text": "hi [b]there[/b]"})
	assert_eq(state.chat.messages.size(), 1)
	assert_eq(got[0]["text"], "hi [b]there[/b]")


func test_map_changed_keeps_entities_but_drops_projectiles_and_target() -> void:
	_spawn_npc(-3)
	state.targeting.set_target(-3, false, false)
	_send("ProjectileLaunch", {"projectileId": 3, "attackerId": 1, "targetId": -3, "origin": {"x": 0, "y": 0}, "launchTime": 0, "speed": 100})
	_send("MapChanged", {"mapId": "other_map", "pos": {"x": 50, "y": 60}})
	assert_true(state.world.npcs.has(-3), "entities are diffed by the server's own spawn/despawn packets, not wiped here")
	assert_true(state.world.projectiles.is_empty())
	assert_false(state.targeting.has_target())
	assert_eq(state.current_map_id, "other_map")
	assert_eq(state.self_player.pos, Vector2(50, 60))


## Auto-attack, recording only what the handlers tell it.
class SpyAutoAttack:
	extends AutoAttackController

	var calls: Array = []

	func on_own_cast_started(skill_id: int, server_cast_start: float, server_cast_end: float, _now_ms: float = -1.0) -> void:
		calls.append(["cast_started", skill_id, server_cast_start, server_cast_end])

	func on_own_cast_interrupted(skill_id: int, _now_ms: float = -1.0) -> void:
		calls.append(["cast_interrupted", skill_id])

	func on_hit(attacker_id: int, target_id_: int, _now_ms: float = -1.0) -> void:
		calls.append(["hit", attacker_id, target_id_])


func _spy() -> SpyAutoAttack:
	var spy := SpyAutoAttack.new(state, session.commands, session.targeting)
	session.auto_attack = spy
	return spy


func test_combat_hits_are_forwarded_to_auto_attack() -> void:
	var spy := _spy()
	_spawn_npc(-3)
	_send("CombatHit", {"attackerId": -3, "targetId": 1, "targetHp": 55, "isDead": false})
	_send("CombatHit", {"attackerId": 1, "targetId": -3, "targetHp": 0, "isDead": true})
	assert_eq(spy.calls, [["hit", -3, 1], ["hit", 1, -3]], "every hit, with ints for ids")


func test_own_casts_are_forwarded_to_auto_attack_and_the_stick() -> void:
	var spy := _spy()
	state.hotbar.set_catalog([{"templateId": 2, "name": "Bolt", "class": "Magic", "cooldownMs": 5000}])
	_spawn_npc(-3)
	_send("CastStarted", {"casterId": -3, "skillId": 2, "castStart": 1000, "castEnd": 1800})
	assert_eq(spy.calls, [], "someone else's cast is none of Auto-attack's business")
	_send("CastStarted", {"casterId": 1, "skillId": 2, "castStart": 2000, "castEnd": 2600})
	assert_eq(spy.calls, [["cast_started", 2, 2000.0, 2600.0]])

	# The stick sees it too: a skill cast by hand while it is held makes it yield.
	session.move_input.set_pad(Vector2(1, 0))
	session.stick.tick(Clock.now_ms(), Basis.IDENTITY)
	assert_true(session.stick.is_held())
	_send("CastStarted", {"casterId": 1, "skillId": 2, "castStart": 3000, "castEnd": 3600})
	session.stick.tick(Clock.now_ms() + 10.0, Basis.IDENTITY)
	assert_true(session.stick.has_yielded())


func test_own_cast_interrupts_are_forwarded_to_auto_attack() -> void:
	var spy := _spy()
	_spawn_npc(-3)
	_send("CastInterrupted", {"casterId": -3, "skillId": 2, "reason": "cooldown"})
	assert_eq(spy.calls, [])
	_send("CastInterrupted", {"casterId": 1, "skillId": 2, "reason": "no_mana"})
	_send("CastInterrupted", {"casterId": 1, "skillId": 1, "reason": "cancelled"})
	assert_eq(spy.calls, [["cast_interrupted", 2], ["cast_interrupted", 1]])


func test_map_changed_resets_the_stick() -> void:
	session.move_input.set_pad(Vector2(1, 0))
	session.stick.tick(Clock.now_ms(), Basis.IDENTITY)
	assert_true(session.stick.is_held())
	_send("MapChanged", {"mapId": "other_map", "pos": {"x": 50, "y": 60}})
	assert_false(session.stick.is_held())
	assert_eq(session.move_input.vector(), Vector2.ZERO, "the finger on the glass is forgotten with the old map")


func test_a_closed_socket_resets_the_stick() -> void:
	session.move_input.set_keys(1, 0)
	session.stick.tick(Clock.now_ms(), Basis.IDENTITY)
	session._on_net_closed(false)
	assert_false(session.stick.is_held())
	assert_eq(session.move_input.vector(), Vector2.ZERO)


## The Auto-battle link, recording the statuses the handler hands it.
class SpyAutoBattle:
	extends AutoBattleLink

	var statuses: Array = []

	func on_status(p: Dictionary) -> void:
		statuses.append(p)


func test_auto_battle_status_goes_to_the_link() -> void:
	var spy := SpyAutoBattle.new(state, session.commands)
	session.auto_battle = spy
	_send("AutoBattleStatus", {"enabled": true, "status": "fighting", "reason": "", "targetId": -3, "skills": [2, 3], "ack": 7})
	assert_eq(spy.statuses.size(), 1)
	assert_eq(spy.statuses[0]["status"], "fighting")
	assert_eq(int(spy.statuses[0]["ack"]), 7)
	_send("AutoBattleStatus")
	assert_eq(spy.statuses[1], {}, "a packet with no payload reads as an empty one, it does not raise")


func test_an_auto_battle_status_runs_the_whole_chain_through_the_real_link() -> void:
	# A character that was left fighting: the first status after the login turns the mode on, nothing goes back.
	_send("SkillCatalog", [{"templateId": 1, "name": "Attack", "class": "Combat"}, {"templateId": 2, "name": "Bolt", "class": "Magic"}])
	_send("AutoBattleStatus", {"enabled": true, "status": "fighting", "reason": "", "skills": [2]})
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.BATTLE)
	assert_eq(state.controls.auto_skills, [2])
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")
	# ...and the server stops it by itself.
	_send("AutoBattleStatus", {"enabled": false, "status": "stopped", "reason": "died"})
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: died")


func test_session_replaced_is_announced_and_the_state_is_left_to_the_app() -> void:
	var seen := [0]
	session.session_replaced.connect(func(): seen[0] += 1)
	_send("SessionReplaced", {"reason": "another login"})
	assert_eq(seen[0], 1)
	_send("SessionReplaced")   # the payload is optional
	assert_eq(seen[0], 2)
	assert_true(state.is_in_game(), "the session only says it; going back to the login screen is the app's call")


func test_session_replaced_gets_through_even_without_a_character_in_play() -> void:
	state.end_session()
	var seen := [0]
	session.session_replaced.connect(func(): seen[0] += 1)
	session._on_message({"type": "SessionReplaced"})
	assert_eq(seen[0], 1)


func test_lobby_replies_resolve_the_pending_slots() -> void:
	# AuthResult with nothing pending and success=false means the session died mid-game.
	var rejected := []
	session.session_rejected.connect(func(m): rejected.append(m))
	_send("AuthResult", null, {"success": false, "message": "invalid session", "serverTime": 1})
	assert_eq(rejected, ["invalid session"])
	# A successful AuthResult with nothing pending is just ignored.
	_send("AuthResult", null, {"success": true, "serverTime": 1})
	assert_eq(rejected.size(), 1)


func test_begin_session_resets_everything() -> void:
	_spawn_npc(-3)
	state.inventory.set_all([{"objectId": 1}], {"armor": 1})
	state.buffs.apply("x", 1, 0.0, 1.0)
	state.chat.add_message({"text": "x"})
	state.begin_session(9)
	assert_eq(state.self_player.id, 9)
	assert_true(state.world.npcs.is_empty())
	assert_true(state.inventory.items.is_empty())
	assert_true(state.buffs.is_empty())
	assert_true(state.chat.messages.is_empty())


func test_real_server_inventory_with_explicit_nulls_does_not_break_anything() -> void:
	# Shape taken from the real server: unequipped items carry "slot": null.
	_send("Inventory", {"items": [
			{"objectId": 1, "templateId": 5, "name": "Iron Sword", "equipSlot": "Weapon", "slot": null, "itemStats": {"attackDamage": 5}, "description": null, "price": 40},
			{"objectId": 2, "templateId": 14, "name": "Log", "equipSlot": null, "slot": null, "itemStats": null, "stackable": true, "count": 3, "price": 2},
			{"objectId": 3, "templateId": 9, "name": "Robe", "equipSlot": "Armor", "slot": "Armor", "itemStats": {"armor": 2}, "price": 9}],
			"stats": {"armor": 2}})
	assert_eq(state.inventory.bag_items().size(), 2)
	assert_eq(state.inventory.equipped_in_slot("Armor").get("name"), "Robe")
	assert_true(state.inventory.equipped_in_slot("Weapon").is_empty())


func test_game_packets_are_dropped_while_no_character_is_in_play() -> void:
	state.end_session()
	assert_false(state.is_in_game())
	# Must not raise: handlers dereference state.self_player.
	session._on_message({"type": "PlayerSpawn", "payload": {"objectId": 1, "name": "X", "pos": {"x": 1, "y": 1}}})
	session._on_message({"type": "NpcSpawn", "payload": {"objectId": -1, "name": "N", "hp": 1, "maxHp": 1, "pos": {"x": 1, "y": 1}}})
	session._on_message({"type": "Inventory", "payload": {"items": [], "stats": {}}})
	assert_true(state.world.npcs.is_empty(), "nothing was applied")


func test_lobby_packets_still_get_through_without_a_character() -> void:
	state.end_session()
	var rejected := []
	session.session_rejected.connect(func(m): rejected.append(m))
	session._on_message({"type": "AuthResult", "success": false, "message": "invalid session", "serverTime": 1})
	assert_eq(rejected, ["invalid session"])


# --- using an item: ItemUsed / ItemUseRejected / ActorHealed -----------------------------------------------------------------

func _potion_inventory() -> void:
	_send("Inventory", {"items": [
			{"objectId": 7, "templateId": 1, "name": "Health Potion", "stackable": true, "count": 3, "price": 25,
				"use": {"healHp": 50, "healPct": 0.0, "cooldownMs": 15000, "cooldownGroup": "potion"}},
			{"objectId": 8, "templateId": 14, "name": "Log", "stackable": true, "count": 2, "use": null}], "stats": {}})


func test_inventory_keeps_the_use_dict_and_treats_null_as_not_usable() -> void:
	_potion_inventory()
	assert_eq(state.inventory.usable_items().size(), 1)
	assert_eq(state.inventory.use_of(state.inventory.items[0])["cooldownGroup"], "potion")
	assert_eq(int(state.inventory.use_of(state.inventory.items[0])["healHp"]), 50)
	assert_true(state.inventory.use_of(state.inventory.items[1]).is_empty(), "the explicit null was stripped: absent")
	assert_false(state.inventory.is_usable(state.inventory.items[1]))


func test_item_used_starts_the_group_cooldown_and_survives_the_inventory_resend() -> void:
	_potion_inventory()
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Health Potion", "cooldownMs": 15000, "cooldownGroup": "potion"})
	var item: Dictionary = state.inventory.items[0]
	var left := state.inventory.cooldown_remaining_ms(item, Clock.server_now_ms())
	assert_true(left > 14000.0 and left <= 15000.0, "about 15 s left, got %s" % left)
	_potion_inventory()   # the resend that follows ItemUsed
	assert_true(state.inventory.cooldown_remaining_ms(state.inventory.items[0], Clock.server_now_ms()) > 14000.0)
	assert_eq(state.inventory.cooldown_remaining_ms(state.inventory.items[1], Clock.server_now_ms()), 0.0, "other items are not in the group")
	assert_eq(state.inventory.cooldown_remaining_ms(item, Clock.server_now_ms() + 16000.0), 0.0, "ready again after the cooldown")


func test_item_used_without_a_cooldown_group_starts_nothing() -> void:
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Apple", "cooldownMs": 0, "cooldownGroup": null})
	assert_true(state.inventory.item_cooldowns.is_empty())


func test_item_used_flashes_the_healed_amount_and_actor_healed_only_moves_the_hp() -> void:
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	state.self_player.set_health(40.0, 100.0)
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Health Potion", "cooldownMs": 15000, "cooldownGroup": "potion", "healed": 50})
	assert_eq(flashes, ["Health Potion: +50 HP"], "the line comes with the ItemUsed itself")
	_send("ActorHealed", {"objectId": 1, "amount": 50, "hp": 90, "maxHp": 100})
	assert_eq(flashes.size(), 1, "ActorHealed flashes nothing")
	assert_eq(state.self_player.hp, 90.0)
	_send("ActorHealed", {"objectId": 1, "amount": 2, "hp": 92, "maxHp": 100})   # regeneration: no report
	assert_eq(flashes.size(), 1)
	assert_eq(state.self_player.hp, 92.0)


func test_item_used_without_a_healed_amount_flashes_nothing() -> void:
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Apple", "cooldownMs": 5000, "cooldownGroup": "food"})   # absent = 0
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Apple", "cooldownMs": 5000, "cooldownGroup": "food", "healed": 0})
	assert_true(flashes.is_empty())


func test_actor_healed_moves_hp_and_max_hp_of_the_self_player_and_others_without_a_flash() -> void:
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	var changes := [0]
	state.self_player.changed.connect(func(): changes[0] += 1)
	_send("ActorHealed", {"objectId": 1, "amount": 140, "hp": 140, "maxHp": 140})   # a level-up's full heal
	assert_eq(state.self_player.max_hp, 140.0)
	assert_eq(state.self_player.hp, 140.0)
	assert_eq(changes[0], 1, "one change for both fields")
	_send("PlayerSpawn", {"objectId": 42, "name": "Bob", "hp": 10, "maxHp": 100, "level": 1, "isMoving": false, "pos": {"x": 1, "y": 2, "z": 0}})
	_send("ActorHealed", {"objectId": 42, "amount": 6, "hp": 16, "maxHp": 100})
	assert_eq(state.world.other_players[42].hp, 16.0)
	assert_true(flashes.is_empty(), "no use was waiting")


func test_actor_healed_for_an_unseen_actor_is_ignored() -> void:
	_send("ActorHealed", {"objectId": 99, "amount": 6, "hp": 16, "maxHp": 100})
	assert_false(state.world.other_players.has(99), "a heal does not conjure a player")
	_send("ActorHealed", {"objectId": -99, "amount": 6, "hp": 16, "maxHp": 100})
	assert_true(state.world.npcs.is_empty())


func test_item_use_rejected_flashes_the_reason() -> void:
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	for reason in ["cooldown", "dead", "notUsable", "fullHp", "something new"]:
		_send("ItemUseRejected", {"objectId": 7, "reason": reason})
	assert_eq(flashes, ["Рано: зелье ещё не готово", "Нельзя: вы мертвы", "Это нельзя использовать", "Здоровье уже полное",
			"Это нельзя использовать"])


func test_a_new_session_forgets_item_cooldowns() -> void:
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Health Potion", "cooldownMs": 15000, "cooldownGroup": "potion"})
	state.begin_session(2)
	assert_true(state.inventory.item_cooldowns.is_empty())
