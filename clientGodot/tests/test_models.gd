extends TestCase
## Data models: movement interpolation, projectile/skillshot flight, collections. Port of client/tests/*Model.test.js.


func test_actor_stands_still_without_a_move() -> void:
	var p := PlayerModel.new(7, "Ann")
	p.stop_at(Vector2(10, 20))
	assert_eq(p.position_at(5000.0, 0.0), Vector2(10, 20))


func test_actor_interpolates_between_move_endpoints() -> void:
	var p := PlayerModel.new(7)
	p.set_move(Vector2(0, 0), Vector2(100, 0), 1000.0, 2000.0)
	assert_eq(p.position_at(1000.0, 0.0), Vector2(0, 0))
	assert_eq(p.position_at(1500.0, 0.0), Vector2(50, 0))
	assert_eq(p.position_at(2000.0, 0.0), Vector2(100, 0))


func test_actor_position_clamps_outside_the_move_window() -> void:
	var p := PlayerModel.new(7)
	p.set_move(Vector2(0, 0), Vector2(100, 0), 1000.0, 2000.0)
	assert_eq(p.position_at(0.0, 0.0), Vector2(0, 0), "before start")
	assert_eq(p.position_at(9999.0, 0.0), Vector2(100, 0), "after arrival")


func test_actor_uses_the_server_clock_offset() -> void:
	var p := PlayerModel.new(7)
	p.set_move(Vector2(0, 0), Vector2(100, 0), 1000.0, 2000.0)
	# client clock 500 + offset 1000 = server time 1500 -> halfway
	assert_eq(p.position_at(500.0, 1000.0), Vector2(50, 0))


func test_zero_duration_move_does_not_divide_by_zero() -> void:
	var p := PlayerModel.new(7)
	p.set_move(Vector2(0, 0), Vector2(100, 0), 1000.0, 1000.0)
	assert_eq(p.position_at(1000.0, 0.0), Vector2(100, 0))


func test_facing_dir_is_the_last_real_heading() -> void:
	var p := PlayerModel.new(7)
	assert_eq(p.facing_dir, Vector2.ZERO, "no heading before the first move")
	p.set_move(Vector2(10, 10), Vector2(10, 60), 0.0, 1.0)
	assert_eq(p.facing_dir, Vector2(0, 50), "a purely vertical walk is a heading too (the camera may be rotated)")
	p.set_move(Vector2(10, 60), Vector2(10, 60), 0.0, 1.0)
	assert_eq(p.facing_dir, Vector2(0, 50), "a zero-length move keeps the last heading")
	p.stop_at(Vector2(10, 60))
	assert_eq(p.facing_dir, Vector2(0, 50), "stopping keeps it")
	p.set_move(Vector2(10, 60), Vector2(-20, 40), 0.0, 1.0)
	assert_eq(p.facing_dir, Vector2(-30, -20))


func test_an_actor_keeps_what_its_animation_needs_from_the_combat_packets() -> void:
	var p := PlayerModel.new(7)
	assert_eq(p.cast_skill_id, "")
	assert_eq(p.cast_class, "")
	assert_eq(p.last_hit_ms, -1.0, "never hit")
	p.set_cast(1000.0, 1400.0)
	p.set_cast_info("auto_attack_melee", "Combat")
	assert_eq([p.cast_skill_id, p.cast_class], ["auto_attack_melee", "Combat"])
	p.clear_cast()
	assert_eq([p.cast_start, p.cast_skill_id, p.cast_class], [-1.0, "", ""], "an interrupted cast leaves nothing behind")
	p.note_hit(123456.0)
	assert_eq(p.last_hit_ms, 123456.0)


func test_face_toward_turns_to_look_at_a_point() -> void:
	var p := PlayerModel.new(7)
	p.face_toward(Vector2(100, 100), Vector2(100, 300))
	assert_eq(p.facing_dir, Vector2(0, 200), "the heading is from the actor toward the point")
	p.face_toward(Vector2(100, 100), Vector2(100.5, 100.5))
	assert_eq(p.facing_dir, Vector2(0, 200), "standing on the point changes nothing")
	p.face_toward(Vector2(100, 100), Vector2(40, 100))
	assert_eq(p.facing_dir, Vector2(-60, 0))


func test_leg_speed_is_the_leg_length_over_its_duration() -> void:
	var p := PlayerModel.new(7)
	assert_eq(p.leg_speed_px_s(), 0.0, "no leg yet")
	p.set_move(Vector2(0, 0), Vector2(300, 400), 1000.0, 6000.0)
	assert_almost(p.leg_speed_px_s(), 100.0, 1e-4, "500 px in 5 s")
	p.set_move(Vector2(0, 0), Vector2(300, 400), 1000.0, 1000.0)
	assert_eq(p.leg_speed_px_s(), 0.0, "no duration: no speed, no division by zero")


func test_final_dest_falls_back_to_dest() -> void:
	var p := PlayerModel.new(7)
	p.set_move(Vector2(0, 0), Vector2(10, 0), 0.0, 1.0)
	assert_eq(p.move_final_dest, Vector2(10, 0))
	p.set_move(Vector2(0, 0), Vector2(10, 0), 0.0, 1.0, Vector2(99, 99))
	assert_eq(p.move_final_dest, Vector2(99, 99))


func test_stop_at_ends_the_move_and_snaps_position() -> void:
	var p := PlayerModel.new(7)
	p.set_move(Vector2(0, 0), Vector2(10, 0), 0.0, 1.0)
	p.stop_at(Vector2(3, 4))
	assert_false(p.is_moving)
	assert_eq(p.position_at(123456.0, 0.0), Vector2(3, 4))


func test_player_mana_is_unknown_until_first_update() -> void:
	var p := PlayerModel.new(7)
	assert_false(p.has_mana)
	p.set_mana(30.0, 50.0)
	assert_true(p.has_mana)
	assert_eq(p.mp, 30.0)
	assert_eq(p.max_mp, 50.0)


func test_player_apply_spawn_reads_public_fields() -> void:
	var p := PlayerModel.new(7)
	p.apply_spawn({"name": "Bob", "hp": 80, "maxHp": 120, "level": 4, "isFlagged": true, "isPk": false,
			"isMoving": false, "pos": {"x": 5, "y": 6, "z": 0}})
	assert_eq(p.name, "Bob")
	assert_eq(p.hp, 80.0)
	assert_eq(p.max_hp, 120.0)
	assert_eq(p.level, 4)
	assert_true(p.is_flagged)
	assert_eq(p.pos, Vector2(5, 6))


func test_player_apply_spawn_with_a_move_in_progress() -> void:
	var p := PlayerModel.new(7)
	p.apply_spawn({"isMoving": true, "start": {"x": 0, "y": 0}, "dest": {"x": 100, "y": 0},
			"startTime": 0, "arrivalTime": 1000})
	assert_true(p.is_moving)
	assert_eq(p.position_at(500.0, 0.0), Vector2(50, 0))


func test_player_changed_signal_fires_for_hud_fields() -> void:
	var p := PlayerModel.new(7)
	var counter := [0]
	p.changed.connect(func(): counter[0] += 1)
	p.set_gold(5)
	p.set_hp(10.0)
	p.set_experience(2, 10.0, 200.0)
	assert_eq(counter[0], 3)


func test_craft_model_maps_the_packet_and_clears() -> void:
	var m := CraftModel.new()
	assert_false(m.has_npc())
	var fired := [0, 0]
	m.opened.connect(func(): fired[0] += 1)
	m.closed.connect(func(): fired[1] += 1)
	m.set_data({"npcId": -3.0, "npcName": "Smith", "recipes": [{"recipeId": 1}]})
	assert_eq(m.npc_id, -3)
	assert_eq(typeof(m.npc_id), TYPE_INT)
	assert_true(m.has_npc())
	m.set_data({"npcId": -3, "recipes": null})
	assert_eq(m.recipes, [], "a missing or null list is empty")
	assert_eq(m.npc_name, "")
	m.clear()
	assert_false(m.has_npc())
	assert_eq(fired, [2, 1])


func test_player_level_cap_is_unknown_until_the_server_says() -> void:
	var p := PlayerModel.new(1)
	p.set_experience(20, 0.0, 100.0)
	assert_false(p.is_max_level(), "no maxLevel: no cap assumed")
	p.set_experience(14, 0.0, 100.0, 15)
	assert_false(p.is_max_level())
	p.set_experience(15, 0.0, 100.0, 15)
	assert_true(p.is_max_level())


func test_npc_from_spawn_maps_every_field() -> void:
	var npc := NpcModel.from_spawn({
		"objectId": -4.0, "name": "Keltir", "hp": 30, "maxHp": 60, "level": 3, "kind": "Monster", "canAggro": true,
		"description": "Mangy.", "imageLink": "/art-cache/a.png", "blobLink": "/art-cache/b.png",
		"ringLink": "/art-cache/c.png", "size": 90, "questIndicator": "GoldExclamation",
		"pos": {"x": 10, "y": 20, "z": 0}})
	assert_eq(npc.id, -4)
	assert_eq(typeof(npc.id), TYPE_INT, "ids must be real ints, never JSON floats")
	assert_eq(npc.kind, "Monster")
	assert_true(npc.can_aggro)
	assert_eq(npc.size, 90.0)
	assert_eq(npc.quest_indicator, "GoldExclamation")
	assert_eq(npc.pos, Vector2(10, 20))


func test_npc_defaults_for_missing_optional_fields() -> void:
	var npc := NpcModel.from_spawn({"objectId": -1, "name": "X", "hp": 1, "maxHp": 1, "pos": {"x": 0, "y": 0}})
	assert_eq(npc.size, 72.0)
	assert_eq(npc.quest_indicator, "")
	assert_eq(npc.image_link, "")
	assert_eq(npc.description, "")


func test_npc_spawn_in_motion_starts_at_the_move_start() -> void:
	var npc := NpcModel.from_spawn({"objectId": -1, "name": "X", "hp": 1, "maxHp": 1, "isMoving": true,
			"start": {"x": 0, "y": 0}, "dest": {"x": 10, "y": 0}, "startTime": 0, "arrivalTime": 100})
	assert_true(npc.is_moving)
	assert_eq(npc.pos, Vector2(0, 0))


func test_resource_node_defaults_and_toggle() -> void:
	var n := ResourceNodeModel.from_spawn({"objectId": 5, "templateId": 2, "name": "Oak", "available": true,
			"pos": {"x": 1, "y": 2}})
	assert_true(n.available)
	assert_eq(n.size, 72.0)
	n.set_available(false)
	assert_false(n.available)


func test_ground_item_from_spawn() -> void:
	var item := GroundItemModel.from_spawn({"objectId": 9, "templateId": 14, "name": "Wood Log", "stackable": true,
			"count": 3, "pos": {"x": 4, "y": 5}})
	assert_eq(item.id, 9)
	assert_eq(item.count, 3)
	assert_true(item.stackable)
	assert_eq(item.pos, Vector2(4, 5))


func test_projectile_flies_toward_the_target_and_never_overshoots() -> void:
	var pr := ProjectileModel.from_launch({"projectileId": 1, "attackerId": 2, "targetId": 3,
			"origin": {"x": 0, "y": 0}, "launchTime": 1000, "speed": 100})
	assert_eq(pr.position_at(Vector2(100, 0), 1000.0), Vector2(0, 0))
	assert_eq(pr.position_at(Vector2(100, 0), 1500.0), Vector2(50, 0))
	assert_eq(pr.position_at(Vector2(100, 0), 99999.0), Vector2(100, 0))
	assert_almost(pr.angle_to(Vector2(0, 100)), PI / 2.0)


func test_projectile_with_zero_distance_sits_on_the_target() -> void:
	var pr := ProjectileModel.from_launch({"origin": {"x": 5, "y": 5}, "launchTime": 0, "speed": 100})
	assert_eq(pr.position_at(Vector2(5, 5), 500.0), Vector2(5, 5))


func test_projectile_style_defaults_and_overrides() -> void:
	var plain := ProjectileModel.from_launch({"origin": {"x": 0, "y": 0}})
	assert_eq(plain.radius, 4.0)
	assert_eq(plain.color, Color("#ffe066"))
	assert_false(plain.has_outline)
	var styled := ProjectileModel.from_launch({"origin": {"x": 0, "y": 0}, "radius": 9, "color": "#ff0000",
			"outlineColor": "#00ff00"})
	assert_eq(styled.radius, 9.0)
	assert_eq(styled.color, Color("#ff0000"))
	assert_true(styled.has_outline)
	assert_eq(styled.outline_color, Color("#00ff00"))


func test_skillshot_flies_in_a_fixed_direction() -> void:
	var s := SkillshotModel.from_launch({"skillshotId": 1, "casterId": 2, "origin": {"x": 0, "y": 0},
			"aimPoint": {"x": 10, "y": 0}, "launchTime": 0, "speed": 100})
	assert_eq(s.position_at(0.0), Vector2(0, 0))
	assert_eq(s.position_at(1000.0), Vector2(100, 0))
	assert_eq(s.position_at(2000.0), Vector2(200, 0), "no max-distance clamp: the server's SkillshotEnd removes it")


func test_skillshot_degenerate_aim_never_travels() -> void:
	var s := SkillshotModel.from_launch({"origin": {"x": 3, "y": 3}, "aimPoint": {"x": 3, "y": 3},
			"launchTime": 0, "speed": 100})
	assert_eq(s.position_at(5000.0), Vector2(3, 3))


func test_inventory_bag_vs_equipped() -> void:
	var inv := InventoryModel.new()
	inv.set_all([
		{"objectId": 1, "name": "Sword", "slot": "Weapon"},
		{"objectId": 2, "name": "Log", "slot": ""},
		{"objectId": 3, "name": "Potion"},
	], {"armor": 2})
	assert_eq(inv.bag_items().size(), 2)
	assert_eq(inv.equipped_in_slot("Weapon").get("name"), "Sword")
	assert_true(inv.equipped_in_slot("Armor").is_empty())
	assert_eq(inv.stats.get("armor"), 2)


func test_inventory_set_all_emits_once() -> void:
	var inv := InventoryModel.new()
	var counter := [0]
	inv.changed.connect(func(): counter[0] += 1)
	inv.set_all([], {})
	assert_eq(counter[0], 1)


func _usable_bag() -> InventoryModel:
	var inv := InventoryModel.new()
	inv.set_all([
		{"objectId": 1, "name": "Sword", "equipSlot": "Weapon", "slot": ""},
		{"objectId": 2, "name": "Apple", "use": {"healHp": 15, "healPct": 0.0, "cooldownMs": 5000, "cooldownGroup": "food"}},
		{"objectId": 3, "name": "Health Potion", "use": {"healHp": 50, "healPct": 0.0, "cooldownMs": 15000, "cooldownGroup": "potion"}},
		{"objectId": 4, "name": "Worn potion?", "slot": "Weapon", "use": {"healHp": 1, "cooldownMs": 0}},
	], {})
	return inv


func test_inventory_usable_items_are_the_bag_stacks_with_a_use_dict() -> void:
	var inv := _usable_bag()
	assert_eq(inv.usable_items().map(func(i): return int(i["objectId"])), [2, 3], "an equipped item is not usable, a missing use is not usable")
	assert_false(inv.is_usable(inv.items[0]))
	assert_true(inv.use_of(inv.items[0]).is_empty())
	assert_true(InventoryModel.use_of({"use": null}).is_empty(), "an explicit null (not stripped) too")


func test_inventory_quick_use_skips_a_cooling_group_but_falls_back_to_the_first() -> void:
	var inv := _usable_bag()
	assert_eq(int(inv.quick_use_item(1000.0)["objectId"]), 2, "the first usable stack")
	inv.note_used("Apple", "food", 5000.0, 1000.0)
	assert_eq(int(inv.quick_use_item(2000.0)["objectId"]), 3, "the apple's group cools down: the potion is next")
	assert_eq(int(inv.quick_use_item(7000.0)["objectId"]), 2, "ready again")
	inv.note_used("Health Potion", "potion", 15000.0, 2000.0)
	assert_eq(int(inv.quick_use_item(3000.0)["objectId"]), 2, "everything cooling down: the first one, the server answers 'cooldown'")
	assert_true(InventoryModel.new().quick_use_item(0.0).is_empty(), "an empty bag")


func test_inventory_cooldown_remaining_counts_down_per_group() -> void:
	var inv := _usable_bag()
	inv.note_used("Health Potion", "potion", 15000.0, 1000.0)
	assert_eq(inv.cooldown_remaining_ms(inv.items[2], 1000.0), 15000.0)
	assert_eq(inv.cooldown_remaining_ms(inv.items[2], 10000.0), 6000.0)
	assert_eq(inv.cooldown_remaining_ms(inv.items[2], 16000.0), 0.0)
	assert_eq(inv.cooldown_remaining_ms(inv.items[1], 1000.0), 0.0, "another group")
	assert_eq(inv.cooldown_remaining_ms(inv.items[0], 1000.0), 0.0, "an item with no use")
	inv.clear()
	assert_true(inv.item_cooldowns.is_empty())


func test_inventory_note_used_announces_the_item() -> void:
	var inv := InventoryModel.new()
	var used: Array = []
	inv.item_used.connect(func(n): used.append(n))
	inv.note_used("Apple", "food", 5000.0, 0.0)
	assert_eq(used, ["Apple"])


func test_actor_set_health_sets_both_fields_in_one_change() -> void:
	var p := PlayerModel.new(7)
	var counter := [0]
	p.changed.connect(func(): counter[0] += 1)
	p.set_health(30.0, 140.0)
	assert_eq([p.hp, p.max_hp, counter[0]], [30.0, 140.0, 1])
	p.set_health(35.0, 0.0)
	assert_eq([p.hp, p.max_hp], [35.0, 140.0], "a max of 0 is not a reading")


func test_chat_model_is_capped() -> void:
	var chat := ChatModel.new()
	for i in ChatModel.MAX_MESSAGES + 25:
		chat.add_message({"senderName": "a", "text": str(i)})
	assert_eq(chat.messages.size(), ChatModel.MAX_MESSAGES)
	assert_eq(chat.messages[0]["text"], "25", "oldest messages are dropped first")


func test_buff_model_apply_refresh_expire() -> void:
	var b := BuffModel.new()
	b.apply("frost", 1, 0.0, 1000.0, "Root")
	b.apply("rage", 2, 0.0, 5000.0)
	b.apply("frost", 3, 100.0, 2000.0, "Root")   # refresh overwrites in place
	var list := b.list()
	assert_eq(list.size(), 2)
	assert_eq(list[0]["buff_id"], "frost", "re-applying keeps the original position")
	assert_eq(list[0]["stacks"], 3)
	assert_eq(list[1]["status_effect"], "")
	assert_eq(list[1]["power"], 1.0)
	b.expire("frost")
	assert_eq(b.list().size(), 1)
	b.expire("does_not_exist")   # harmless
	b.clear()
	assert_true(b.is_empty())


func test_buff_model_reports_active_status_effects() -> void:
	var b := BuffModel.new()
	assert_false(b.has_status("Root"))
	b.apply("frost", 1, 0.0, 5000.0, "Root")
	b.apply("rage", 1, 0.0, 5000.0)   # a plain stat buff: no status
	assert_true(b.has_status("Root"))
	assert_false(b.has_status("Fear"))
	assert_false(b.has_status(""), "a plain buff is not a status of the empty kind")
	b.expire("frost")
	assert_false(b.has_status("Root"))


func test_hotbar_tells_hand_cast_skills_from_auto_attack_swings() -> void:
	var h := HotbarModel.new()
	h.set_catalog([{"templateId": 1, "name": "Attack", "class": "Combat"}, {"templateId": 2, "name": "Bolt", "class": "Magic"},
			{"templateId": 3, "name": "Plain"}])
	assert_false(h.is_manual_skill(1), "Class Combat is an auto-attack")
	assert_true(h.is_manual_skill(2))
	assert_true(h.is_manual_skill(3), "no class at all is still a skill the player chose")
	assert_false(h.is_manual_skill(99), "unknown to the catalog: not ours to judge")


func test_monster_skills_are_never_the_players_to_cast() -> void:
	var h := HotbarModel.new()
	h.set_catalog([{"templateId": 1, "name": "Bite", "class": HotbarModel.CLASS_MONSTER},
			{"templateId": 2, "name": "Swing", "class": HotbarModel.CLASS_COMBAT}, {"templateId": 3, "name": "Bolt", "class": "Magic"}])
	assert_false(h.is_manual_skill(1), "Class Monster is a monster's skill")
	assert_false(h.is_manual_skill(2))
	assert_true(h.is_manual_skill(3))


func test_only_a_monster_npc_is_a_monster() -> void:
	for kind in ["Civilian", "Merchant", "Guard", ""]:
		assert_false(NpcModel.from_spawn({"objectId": -1, "kind": kind}).is_monster(), "kind '%s'" % kind)
	assert_true(NpcModel.from_spawn({"objectId": -1, "kind": NpcModel.KIND_MONSTER}).is_monster())
	assert_eq(NpcModel.KIND_MONSTER, "Monster", "the wire's own word")


func test_the_interact_ring_a_kind_wears_and_whether_it_is_on_a_thing() -> void:
	assert_eq(TargetingState.ring_for_kind(WorldModel.KIND_NPC), TargetingState.INTERACT_NPC)
	assert_eq(TargetingState.ring_for_kind(WorldModel.KIND_ITEM), TargetingState.INTERACT_ITEM)
	assert_eq(TargetingState.ring_for_kind(WorldModel.KIND_NODE), TargetingState.INTERACT_RESOURCE)
	assert_eq(TargetingState.ring_for_kind(WorldModel.KIND_PLAYER), TargetingState.INTERACT_NONE, "a player is selected, never ringed")
	assert_eq(TargetingState.ring_for_kind(&"nonsense"), TargetingState.INTERACT_NONE)
	var t := TargetingState.new()
	assert_false(t.is_ringed(WorldModel.KIND_NODE, Wire.NO_ID), "nothing is ringed, not even 'no id'")
	t.set_interact(TargetingState.INTERACT_RESOURCE, 7)
	assert_true(t.is_ringed(WorldModel.KIND_NODE, 7))
	assert_false(t.is_ringed(WorldModel.KIND_NODE, 8), "another node")
	assert_false(t.is_ringed(WorldModel.KIND_ITEM, 7), "another kind with the same id")
	assert_false(t.is_ringed(WorldModel.KIND_PLAYER, 7))


func test_buff_catalog_lookup() -> void:
	var c := BuffCatalogModel.new()
	assert_true(c.get_entry("x").is_empty())
	c.set_catalog([{"buffId": "x", "name": "Xbuff", "tooltipLines": [{"depth": 0, "text": "does a thing"}]}])
	assert_eq(c.get_entry("x")["name"], "Xbuff")
	c.set_catalog(null)
	assert_true(c.get_entry("x").is_empty())


func test_hotbar_sorts_catalog_by_template_id_and_finds_skills() -> void:
	var h := HotbarModel.new()
	h.set_catalog([{"templateId": 3, "name": "C"}, {"templateId": 1, "name": "A"}, {"templateId": 2, "name": "B"}])
	assert_eq(h.skills.map(func(s): return s["name"]), ["A", "B", "C"])
	assert_eq(h.get_skill(2)["name"], "B")
	assert_true(h.get_skill(99).is_empty())
	h.start_cooldown(2, 1000.0, 5000.0)
	assert_eq(h.cooldown_start[2]["cooldownMs"], 5000.0)
	h.clear()
	assert_true(h.skills.is_empty())
	assert_true(h.cooldown_start.is_empty())


## The real catalog's shape: two player skills with an unlock level, a grant-only one, an unlocked-from-start one, and the
## auto-attack swing and a monster skill, which are not the player's.
func _skill_book() -> HotbarModel:
	var h := HotbarModel.new()
	h.set_catalog([
		{"templateId": 1, "name": "Heroic Strike", "class": "Warrior", "unlockLevel": 2},
		{"templateId": 2, "name": "Whirlwind", "class": "Warrior", "unlockLevel": 4},
		{"templateId": 3, "name": "Rush", "class": "Warrior", "unlockLevel": 0},
		{"templateId": 6, "name": "Fireball", "class": "Mage", "unlockLevel": -1},
		{"templateId": 20, "name": "Auto Attack", "class": "Combat", "unlockLevel": 0},
		{"templateId": 101, "name": "Gore", "class": "Monster", "unlockLevel": 0},
	])
	return h


func _ids(skills: Array) -> Array:
	return skills.map(func(s): return int(s["templateId"]))


func test_without_a_learned_list_every_catalog_skill_is_shown_and_usable() -> void:
	var h := _skill_book()
	assert_false(h.has_learned_list())
	assert_eq(_ids(h.displayed_skills()), [1, 2, 3, 6, 20, 101], "the older-server fallback: today's bar, nothing hidden")
	for id in [1, 2, 3, 6, 20, 101]:
		assert_true(h.is_learned(id), "skill %d" % id)
		assert_eq(h.locked_level(id), 0, "none locked")
	assert_false(h.is_learned(99), "an id the catalog does not know is not a skill")
	assert_eq(_ids(h.usable_skills()), [1, 2, 3, 6], "the manual ones: what Settings lists")
	h.learn(1)
	assert_false(h.has_learned_list(), "one id must not turn the fallback into a one-skill list")


func test_a_learned_list_shows_learned_and_locked_slots_and_hides_the_rest() -> void:
	var h := _skill_book()
	h.set_learned([3.0])   # floats, as JSON delivers them
	assert_true(h.has_learned_list())
	assert_eq(_ids(h.displayed_skills()), [1, 2, 3], "locked 1 and 2, learned 3; Fireball (grant only), the swing and Gore are hidden")
	assert_eq(h.locked_level(1), 2)
	assert_eq(h.locked_level(2), 4)
	assert_eq(h.locked_level(3), 0, "learned")
	assert_eq(h.locked_level(6), 0, "hidden, not locked")
	assert_true(h.is_learned(3))
	assert_false(h.is_learned(1))
	assert_false(h.is_learned(6))
	assert_eq(_ids(h.usable_skills()), [3])
	assert_eq([h.slot_index(1), h.slot_index(3), h.slot_index(6)], [0, 2, -1])


func test_the_locked_slot_texts_come_from_the_model() -> void:
	assert_eq(HotbarModel.unlock_text(3), "Откроется на уровне 3")
	assert_eq(HotbarModel.unlock_label(3), "Ур. 3")


func test_a_grant_only_skill_appears_once_it_is_learned() -> void:
	var h := _skill_book()
	h.set_learned([3, 6])
	assert_eq(_ids(h.displayed_skills()), [1, 2, 3, 6])
	assert_eq(h.slot_index(6), 3)
	assert_true(h.is_learned(6))


func test_learning_a_skill_unlocks_its_slot_and_a_repeat_changes_nothing() -> void:
	var h := _skill_book()
	h.set_learned([3])
	var changes := [0]
	h.changed.connect(func(): changes[0] += 1)
	h.learn(1)
	assert_true(h.is_learned(1))
	assert_eq(h.locked_level(1), 0)
	assert_eq(h.learned, [1, 3], "ascending")
	assert_eq(changes[0], 1)
	h.learn(1)
	h.set_learned([1, 3])   # the LearnedSkills that follows a SkillLearned: the same set
	assert_eq(changes[0], 1, "no second rebuild of the bar")
	h.set_learned([3])      # the server's list replaces ours, it is never merged
	assert_false(h.is_learned(1))
	assert_eq(changes[0], 2)


func test_an_empty_learned_list_is_a_list_and_a_clear_goes_back_to_the_fallback() -> void:
	var h := _skill_book()
	h.set_learned([])
	assert_true(h.has_learned_list())
	assert_eq(_ids(h.displayed_skills()), [1, 2], "everything is locked or hidden")
	assert_true(h.usable_skills().is_empty())
	h.clear()
	assert_false(h.has_learned_list())
	assert_true(h.learned.is_empty())
	h.set_learned(null)   # a malformed payload is an empty list, not a crash
	assert_true(h.has_learned_list() and h.learned.is_empty())


func test_note_learned_updates_the_set_then_announces_it() -> void:
	var h := _skill_book()
	h.set_learned([3])
	var heard: Array = []
	h.skill_learned.connect(func(skill): heard.append(skill))
	h.note_learned({"skillId": 1.0, "name": "Heroic Strike", "source": "level", "level": 2.0})
	assert_true(h.is_learned(1), "the set is up to date before anybody reacts")
	assert_eq(heard, [{"templateId": 1, "name": "Heroic Strike", "source": "level", "level": 2}])
	h.note_learned({"skillId": 1, "source": "quest", "level": 1})
	assert_eq(heard.size(), 2, "announced as often as the server says it, even when the set already had it")
	assert_eq(heard[1]["name"], "Heroic Strike", "no name in the packet: the catalog's")
	h.note_learned({"skillId": 0})
	assert_eq(heard.size(), 2, "no skill, no ceremony")


func test_quest_model_active_filter() -> void:
	var q := QuestModel.new()
	q.set_log({"quests": [{"questId": 1, "state": "Active"}, {"questId": 2, "state": "Completed"}]})
	assert_eq(q.active_quests().size(), 1)
	assert_eq(q.active_quests()[0]["questId"], 1)


func test_quest_model_keeps_the_hand_in_fields_and_defaults_without_them() -> void:
	var q := QuestModel.new()
	q.set_dialogue({"npcId": -7, "npcName": "Weaver Edda", "active": [{"questId": 3, "readyToTurnIn": true, "completionText": "Thanks.",
			"rewardExp": 150, "turnInNpcName": "Weaver Edda"}]})
	assert_eq(q.active[0]["completionText"], "Thanks.")
	assert_eq(q.active[0]["rewardExp"], 150)
	q.set_log({"quests": [{"questId": 3, "state": "Active", "turnInNpcName": "Weaver Edda", "readyToTurnIn": true}, {"questId": 4, "state": "Active"}]})
	assert_true(q.log[0]["readyToTurnIn"])
	assert_eq(q.log[0]["turnInNpcName"], "Weaver Edda")
	assert_false(q.log[1].has("turnInNpcName"), "absent stays absent: readers default")


func test_quest_model_keeps_the_repeatable_fields_and_tolerates_their_absence() -> void:
	var q := QuestModel.new()
	q.set_log({"quests": [
			{"questId": 1, "state": "Completed", "repeatable": true, "timesCompleted": 3},
			{"questId": 2, "state": "Active", "repeatable": true, "timesCompleted": 0},
			{"questId": 3, "state": "Active"}]})
	assert_true(q.log[0]["repeatable"])
	assert_eq(q.log[0]["timesCompleted"], 3)
	assert_false(q.log[2].has("repeatable"), "absent stays absent: readers default")
	assert_false(QuestObjectiveText.is_repeatable(q.log[2]))
	assert_eq(int(Wire.num(q.log[2], "timesCompleted")), 0)
	assert_eq(q.active_quests().size(), 2, "a handed-in repeatable (Completed) is not in the tracker's list")
	assert_eq(q.active_quests()[0]["questId"], 2)
	q.set_dialogue({"npcId": -7, "npcName": "Board", "offerable": [{"questId": 1, "repeatable": true}, {"questId": 2}], "active": []})
	assert_true(QuestObjectiveText.is_repeatable(q.offerable[0]))
	assert_false(QuestObjectiveText.is_repeatable(q.offerable[1]))


func test_quest_model_keeps_a_quest_without_an_objective_as_sent() -> void:
	var none := {"questId": 9, "state": "Active", "objectiveKind": "None", "objectiveTargetName": null, "progress": 0, "target": 0,
			"readyToTurnIn": true, "turnInNpcName": "Weaver Edda"}
	var q := QuestModel.new()
	q.set_log({"quests": [none]})
	assert_eq(q.active_quests().size(), 1, "it is Active like any other, the tracker lists it")
	assert_eq(q.log[0]["objectiveKind"], "None")
	assert_false(QuestObjectiveText.has_objective(q.log[0]))
	q.set_dialogue({"npcId": -7, "npcName": "Weaver Edda", "active": [none]})
	assert_true(q.active[0]["readyToTurnIn"])


func test_quest_model_closes_only_the_dialogue_of_the_named_npc() -> void:
	var q := QuestModel.new()
	var changes := [0]
	q.dialogue_changed.connect(func(): changes[0] += 1)
	assert_false(q.close_dialogue_of(-7), "nothing open")
	q.set_dialogue({"npcId": -7, "npcName": "Edda", "offerable": [{"questId": 1}]})
	assert_false(q.close_dialogue_of(-2), "another NPC's close is ignored")
	assert_true(q.has_dialogue())
	assert_true(q.close_dialogue_of(-7))
	assert_false(q.has_dialogue())
	assert_eq(changes[0], 2, "one change for opening, one for closing")


func test_window_models_report_open_and_closed() -> void:
	var shop := ShopModel.new()
	var events: Array = []
	shop.opened.connect(func(): events.append("opened"))
	shop.closed.connect(func(): events.append("closed"))
	assert_false(shop.has_npc())
	shop.set_data({"merchantId": -3, "npcName": "Gus", "gold": 12, "items": [{"templateId": 1}]})
	assert_true(shop.has_npc())
	assert_eq(shop.npc_id, -3, "negative NPC ids are real ids, -1 must not be a 'none' sentinel")
	shop.clear()
	assert_eq(events, ["opened", "closed"])

	var gossip := GossipModel.new()
	gossip.set_data({"npcId": -1, "npcName": "Mara", "greetingText": "Hi", "options": [{"kind": "Quest"}]})
	assert_eq(gossip.npc_id, -1)
	assert_eq(gossip.options.size(), 1)


func test_station_models_share_the_npc_fields_and_keep_their_own_payload() -> void:
	var shop := ShopModel.new()
	shop.set_data({"merchantId": -3, "npcName": "Gus", "npcDescription": "Fat", "gold": 12, "items": [{"templateId": 1}]})
	assert_eq([shop.kind, shop.npc_id, shop.npc_name], [&"shop", -3, "Gus"])
	assert_eq([shop.npc_description, shop.gold, shop.items.size()], ["Fat", 12, 1])
	shop.clear()
	assert_eq([shop.has_npc(), shop.npc_name, shop.npc_description, shop.gold, shop.items.size()], [false, "", "", 0, 0])

	var craft := CraftModel.new()
	assert_false(craft.has_npc())
	craft.set_data({"npcId": -5, "npcName": "Smith", "recipes": [{"recipeId": 1}]})
	assert_eq([craft.kind, craft.npc_id, craft.npc_name, craft.recipes.size()], [&"craft", -5, "Smith", 1])
	craft.clear()
	assert_eq([craft.has_npc(), craft.npc_name, craft.recipes.size()], [false, "", 0])

	assert_eq(shop.open_condition(), &"shop_open")
	assert_eq(craft.closed_event(), &"craft_closed")
	assert_true(shop is StationModel and craft is StationModel)


func test_map_model_parses_polygons_and_colors() -> void:
	var map := MapModel.from_dict({
		"mapId": "m", "center": {"x": 1, "y": 2},
		"obstacles": [{"points": [{"x": 0, "y": 0}, {"x": 10, "y": 0}, {"x": 10, "y": 10}], "kind": "House", "npc": "gus"}],
		"ground": [{"points": [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 1, "y": 1}], "color": "#29a337"}],
	})
	assert_eq(map.map_id, "m")
	assert_eq(map.center, Vector2(1, 2))
	assert_eq(map.obstacles[0]["points"].size(), 3)
	assert_eq(map.obstacles[0]["kind"], "House")
	assert_true(map.obstacles[0]["npc"])
	assert_eq(map.ground[0]["color"], Color("#29a337"))


func test_map_model_keeps_the_obstacle_group_key_as_an_int_and_leaves_it_out_when_absent() -> void:
	var tri := [{"x": 0, "y": 0}, {"x": 10, "y": 0}, {"x": 10, "y": 10}]
	var map := MapModel.from_dict({"mapId": "g", "obstacles": [
		{"points": tri, "kind": "Building", "group": 3.0},
		{"points": tri, "kind": "Wall", "group": null},
		{"points": tri, "kind": "Wall"},
	]})
	assert_true(map.obstacles[0]["group"] is int, "a JSON number is stored as an int")
	assert_eq(map.obstacles[0]["group"], 3)
	assert_false(map.obstacles[1].has("group"), "a JSON null is no group")
	assert_false(map.obstacles[2].has("group"), "absent stays absent")


func test_map_model_keeps_the_obstacle_height_as_int_centimetres_and_the_colour_as_a_hex_string() -> void:
	var tri := [{"x": 0, "y": 0}, {"x": 10, "y": 0}, {"x": 10, "y": 10}]
	var map := MapModel.from_dict({"mapId": "h", "obstacles": [
		{"points": tri, "kind": "Building", "height": 900.0, "color": "#8a7350"},
		{"points": tri, "kind": "Wall", "height": null, "color": null},
		{"points": tri, "kind": "Wall"},
		{"points": tri, "kind": "Fence", "height": 120, "color": ""},
		{"points": tri, "kind": "Rock", "height": "tall", "color": 5},
	]})
	assert_true(map.obstacles[0]["height"] is int, "a JSON number is stored as an int")
	assert_eq(map.obstacles[0]["height"], 900)
	assert_true(map.obstacles[0]["color"] is String)
	assert_eq(map.obstacles[0]["color"], "#8a7350")
	for i in [1, 2]:
		assert_false(map.obstacles[i].has("height"), "a JSON null or an absent key is no height (%d)" % i)
		assert_false(map.obstacles[i].has("color"), "... and no colour (%d)" % i)
	assert_eq(map.obstacles[3]["height"], 120)
	assert_false(map.obstacles[3].has("color"), "an empty string is no colour")
	assert_false(map.obstacles[4].has("height"), "a string is no height")
	assert_false(map.obstacles[4].has("color"), "a number is no colour")


func test_map_model_keeps_a_hole_s_signed_depth_as_int_centimetres_and_leaves_it_out_when_absent() -> void:
	var tri := [{"x": 0, "y": 0}, {"x": 10, "y": 0}, {"x": 10, "y": 10}]
	var map := MapModel.from_dict({"mapId": "d", "obstacles": [
		{"points": tri, "kind": "Hole", "depth": 200.0},
		{"points": tri, "kind": "hole", "depth": -150},
		{"points": tri, "kind": "Hole", "depth": 0},
		{"points": tri, "kind": "Hole", "depth": null},
		{"points": tri, "kind": "Hole"},
		{"points": tri, "kind": "Hole", "depth": "deep"},
	]})
	assert_true(map.obstacles[0]["depth"] is int, "a JSON number is stored as an int")
	assert_eq(map.obstacles[0]["depth"], 200)
	assert_eq(map.obstacles[0]["kind"], "Hole")
	assert_eq(map.obstacles[1]["depth"], -150, "the depth is signed")
	assert_eq(map.obstacles[1]["kind"], "hole", "the kind word is kept as written (matching ignores case in the builder)")
	assert_true(map.obstacles[2].has("depth") and map.obstacles[2]["depth"] == 0, "0 is a depth (ground level)")
	for i in [3, 4, 5]:
		assert_false(map.obstacles[i].has("depth"), "a JSON null, an absent key or a string is no depth (%d)" % i)


func test_map_model_tolerates_a_map_without_optional_sections() -> void:
	var map := MapModel.from_dict({"mapId": "bare", "obstacles": []})
	assert_true(map.ground.is_empty())
	assert_eq(map.center, Vector2.ZERO)
	assert_eq(map.look, "", "no look key: empty")


func test_map_model_reads_the_look_key_as_a_trimmed_lower_case_string_and_nothing_uses_it() -> void:
	assert_eq(MapModel.from_dict({"mapId": "m", "look": "parchment"}).look, "parchment")
	assert_eq(MapModel.from_dict({"mapId": "m", "look": "  Parchment \t"}).look, "parchment", "trimmed and lower-cased")
	assert_eq(MapModel.from_dict({"mapId": "m", "look": "default"}).look, "default")
	assert_eq(MapModel.from_dict({"mapId": "m", "look": "sepia"}).look, "sepia", "an unknown id is kept as it is: the string is ignored by the client")
	for garbage in [null, 5, 1.5, true, ["parchment"], {"id": "parchment"}]:
		assert_eq(MapModel.from_dict({"mapId": "m", "look": garbage}).look, "", "a non-string look is no look: %s" % str(garbage))


func test_wire_helpers() -> void:
	assert_eq(Wire.vec({"x": 3.0, "y": 4.0, "z": 0.0}), Vector2(3, 4))
	assert_eq(Wire.vec(null), Vector2.ZERO)
	assert_null(Wire.opt_vec(null))
	assert_eq(Wire.point(Vector2(3.6, 4.4)), {"x": 4, "y": 4, "z": 0})
	assert_eq(typeof(Wire.point(Vector2(1, 1))["x"]), TYPE_INT, "coordinates must go out as ints, not 5.0")
	assert_eq(Wire.num({"a": null}, "a", 7.0), 7.0)
	assert_eq(Wire.num({}, "a", 7.0), 7.0)
	assert_eq(Wire.text({"a": null}, "a", "dflt"), "dflt")
	assert_true(Wire.flag({"a": true}, "a"))
	assert_eq(Wire.color("#ff0000"), Color("#ff0000"))
	assert_eq(Wire.color(null, Color.BLUE), Color.BLUE)
	assert_eq(Wire.color("not a color", Color.BLUE), Color.BLUE)
	assert_eq(Wire.either({"AccessToken": "t"}, "accessToken", "AccessToken"), "t")
