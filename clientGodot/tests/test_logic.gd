extends TestCase
## Pure logic helpers in src/logic. Port of SwingMath/SkillUiMath/tokenSizing/statsFormat/buffTooltipText tests.


func _actor_with_cast(start: float, end: float) -> ActorModel:
	var a := ActorModel.new()
	a.set_cast(start, end)
	return a


func test_cast_arc_progress() -> void:
	var e := _actor_with_cast(1000.0, 1800.0)
	assert_almost(SwingMath.compute_cast_arc(e, 1000.0), 0.0)
	assert_almost(SwingMath.compute_cast_arc(e, 1400.0), 0.5)
	var near_end := SwingMath.compute_cast_arc(e, 1799.0)
	assert_true(near_end > 0.99 and near_end < 1.0)


func test_cast_arc_clamps_before_start() -> void:
	assert_almost(SwingMath.compute_cast_arc(_actor_with_cast(1000.0, 1800.0), 999.0), 0.0, 0.1)


func test_cast_arc_is_none_when_idle_ended_or_degenerate() -> void:
	assert_eq(SwingMath.compute_cast_arc(ActorModel.new(), 1000.0), -1.0)
	var e := _actor_with_cast(1000.0, 1800.0)
	assert_eq(SwingMath.compute_cast_arc(e, 1800.0), -1.0)
	assert_eq(SwingMath.compute_cast_arc(e, 2000.0), -1.0)
	assert_eq(SwingMath.compute_cast_arc(_actor_with_cast(1000.0, 1000.0), 1000.0), -1.0)
	assert_eq(SwingMath.compute_cast_arc(_actor_with_cast(1000.0, 900.0), 950.0), -1.0)


func test_channel_arc_is_independent_of_the_cast_arc() -> void:
	var a := ActorModel.new()
	a.set_channel(1000.0, 1800.0)
	assert_almost(SwingMath.compute_channel_arc(a, 1400.0), 0.5)
	assert_eq(SwingMath.compute_cast_arc(a, 1400.0), -1.0, "a channel must not look like a cast")
	assert_eq(SwingMath.compute_channel_arc(a, 1800.0), -1.0)
	assert_eq(SwingMath.compute_channel_arc(ActorModel.new(), 1000.0), -1.0)


func test_cooldown_remaining() -> void:
	var cd := SkillUiMath.compute_cooldown_remaining(1000.0, 4000.0, 2000.0)
	assert_eq(cd["remaining_ms"], 3000.0)
	assert_almost(cd["ratio"], 0.75)
	assert_true(SkillUiMath.compute_cooldown_remaining(1000.0, 4000.0, 5000.0).is_empty(), "ready exactly at readyAt")
	assert_true(SkillUiMath.compute_cooldown_remaining(-1.0, 4000.0, 2000.0).is_empty(), "never cast")
	assert_true(SkillUiMath.compute_cooldown_remaining(1000.0, 0.0, 1500.0).is_empty(), "no cooldown")


func test_buff_remaining() -> void:
	var r := SkillUiMath.compute_buff_remaining(0.0, 10000.0, 2500.0)
	assert_eq(r["remaining_ms"], 7500.0)
	assert_almost(r["ratio"], 0.75)
	assert_true(SkillUiMath.compute_buff_remaining(0.0, 10000.0, 10000.0).is_empty())
	assert_true(SkillUiMath.compute_buff_remaining(5.0, 5.0, 0.0).is_empty(), "zero-length buff")


func test_ground_target_preview() -> void:
	assert_true(SkillUiMath.compute_ground_target_preview({}, Vector2(1, 2)).is_empty())
	var p := SkillUiMath.compute_ground_target_preview({"radius": 80}, Vector2(1, 2))
	assert_eq(p, {"x": 1.0, "y": 2.0, "radius": 80.0})
	assert_eq(SkillUiMath.compute_ground_target_preview({}, Vector2.ZERO), {})
	assert_eq(SkillUiMath.compute_ground_target_preview({"name": "no radius"}, Vector2.ZERO)["radius"], 0.0)


func test_aim_dash_count() -> void:
	assert_eq(SkillUiMath.aim_dash_count(80.0), 55, "one dash per ~9 px of circumference")
	assert_eq(SkillUiMath.aim_dash_count(1.0), 8, "never fewer than 8")
	assert_eq(SkillUiMath.aim_dash_count(0.0), 8)


func test_compute_burst_grows_and_fades_until_it_expires() -> void:
	var burst := {"radius": 50.0, "expiresAt": 2000.0, "durationMs": 1000.0}
	var start := SkillUiMath.compute_burst(burst, 1000.0)
	assert_almost(start["radius"], 20.0, 1e-4, "starts at 40% of the radius")
	assert_almost(start["alpha"], 0.8, 1e-4)
	var mid := SkillUiMath.compute_burst(burst, 1500.0)
	assert_almost(mid["radius"], 35.0, 1e-4)
	assert_almost(mid["alpha"], 0.4, 1e-4)
	assert_eq(SkillUiMath.compute_burst(burst, 2000.0), {}, "expired exactly at expiresAt")
	assert_eq(SkillUiMath.compute_burst(burst, 9999.0), {})
	var early := SkillUiMath.compute_burst(burst, 0.0)
	assert_almost(early["radius"], 20.0, 1e-4, "before its start (clock skew) it is held at the start")
	assert_almost(early["alpha"], 0.8, 1e-4)
	var instant := SkillUiMath.compute_burst({"radius": 10.0, "expiresAt": 100.0, "durationMs": 0.0}, 99.5)
	assert_almost(instant["radius"], 7.0, 1e-4, "a zero duration counts as 1 ms, no division by zero")


func test_status_effect_labels() -> void:
	assert_eq(SkillUiMath.status_effect_label("Root"), "Rooted")
	assert_eq(SkillUiMath.status_effect_label("Slow"), "Slowed")
	assert_eq(SkillUiMath.status_effect_label(""), "")
	assert_eq(SkillUiMath.status_effect_label("Unknown"), "")


func test_level_label_x() -> void:
	assert_eq(SkillUiMath.level_label_x(100.0), 80.0)
	assert_eq(SkillUiMath.level_label_x(100.0, 40.0, 10.0), 70.0)


func test_halo_grows_up_to_sprite_plus_padding() -> void:
	# Whispering Moth style: blob natively smaller than the sprite.
	assert_eq(TokenSizing.compute_halo_draw_size(Vector2(62, 52), Vector2(72, 57), 4.0), Vector2(80, 65))


func test_halo_never_shrinks_below_its_own_art() -> void:
	# Wounded Scout style: halo already bigger than sprite+padding stays at native size.
	assert_eq(TokenSizing.compute_halo_draw_size(Vector2(48, 86), Vector2(35, 72), 4.0), Vector2(48, 86))


func test_halo_axes_are_independent() -> void:
	assert_eq(TokenSizing.compute_halo_draw_size(Vector2(70, 48), Vector2(72, 44), 4.0), Vector2(80, 52))


func test_halo_falls_back_to_native_when_unloaded() -> void:
	assert_eq(TokenSizing.compute_halo_draw_size(Vector2.ZERO, Vector2(72, 57)), Vector2.ZERO)
	assert_eq(TokenSizing.compute_halo_draw_size(Vector2(48, 86), Vector2.ZERO), Vector2(48, 86))


func test_token_quad_is_the_halo_rect_or_the_padded_sprite() -> void:
	# With a halo: the halo's draw size (the padding rule above), per axis.
	assert_eq(TokenSizing.quad_size(Vector2(72, 57), Vector2(62, 52)), Vector2(80, 65), "halo smaller than sprite+pad")
	assert_eq(TokenSizing.quad_size(Vector2(35, 72), Vector2(48, 86)), Vector2(48, 86), "halo bigger: native")
	# Without a halo (not downloaded yet, or the stump): the sprite plus the padding on every side.
	assert_eq(TokenSizing.quad_size(Vector2(29, 72), Vector2.ZERO), Vector2(37, 80))
	assert_eq(TokenSizing.quad_size(Vector2(6, 10), Vector2.ZERO, 2.0), Vector2(10, 14), "custom padding")
	assert_eq(TokenSizing.quad_size(Vector2.ZERO, Vector2(48, 86)), Vector2.ZERO, "no sprite, no quad")


func test_token_quad_is_centred_on_the_sprite_whose_bottom_is_the_feet() -> void:
	var sprite := Vector2(64, 72)
	var quad := Vector2(77, 85)
	assert_eq(TokenSizing.sprite_rect(sprite), Rect2(-32, 0, 64, 72), "bottom-centre on the feet, y up")
	assert_almost(TokenSizing.below_feet(sprite, quad), 6.5, 1e-6, "half the extra height hangs below the feet")
	var r := TokenSizing.quad_rect(sprite, quad)
	assert_eq(r, Rect2(-38.5, -6.5, 77, 85))
	assert_almost(r.get_center().x, 0.0, 1e-6)
	assert_almost(r.get_center().y, 36.0, 1e-6, "same centre as the sprite")
	assert_eq(TokenSizing.quad_rect(Vector2(29, 72), Vector2(37, 80)), Rect2(-18.5, -4, 37, 80), "padded sprite")


func test_sprite_uv_rect_places_the_sprite_in_the_middle_of_the_quad() -> void:
	var uv := TokenSizing.sprite_uv_rect(Vector2(64, 72), Vector2(80, 80))
	assert_vec_almost(uv.position, Vector2(0.1, 0.05), 1e-6)
	assert_vec_almost(uv.size, Vector2(0.8, 0.9), 1e-6)
	# The same rect expressed as quad UVs of the sprite's corners, via the quad rect (UV y runs down from the top).
	var quad := Vector2(80, 80)
	var qr := TokenSizing.quad_rect(Vector2(64, 72), quad)
	var top_left_uv := Vector2((-32.0 - qr.position.x) / quad.x, (qr.end.y - 72.0) / quad.y)
	assert_vec_almost(uv.position, top_left_uv, 1e-6, "consistent with quad_rect")
	assert_eq(TokenSizing.sprite_uv_rect(Vector2(10, 10), Vector2.ZERO), Rect2(0, 0, 1, 1), "unknown sizes: the whole quad")


func test_fallback_disc_is_a_sprite_of_its_diameter_standing_on_the_feet() -> void:
	var diameter := Vector2(26, 26)
	assert_eq(TokenSizing.sprite_rect(diameter), Rect2(-13, 0, 26, 26))
	var quad := TokenSizing.quad_size(diameter, Vector2.ZERO, TokenSizing.DISC_PAD_PX)
	assert_eq(TokenSizing.quad_rect(diameter, quad), Rect2(-15, -2, 30, 30), "the disc plus its pad on every side")


func test_ring_and_shadow_radii_follow_the_body_width() -> void:
	assert_almost(TokenSizing.ring_radius(40.0), 18.0, 1e-6, "0.45 of the width")
	assert_almost(TokenSizing.ring_radius(6.0), 12.0, 1e-6, "never smaller than 12")
	assert_almost(TokenSizing.ring_radius(200.0), 44.0, 1e-6, "never bigger than 44")
	assert_almost(TokenSizing.disc_ring_radius(13.0), 16.0, 1e-6, "3 px outside a disc")
	assert_almost(TokenSizing.shadow_radius(40.0), 16.0, 1e-6, "0.4 of the width")
	assert_almost(TokenSizing.shadow_radius(5.0), 8.0, 1e-6)
	assert_almost(TokenSizing.shadow_radius(200.0), 36.0, 1e-6)
	for w in [12.0, 29.0, 64.0, 72.0, 98.0]:
		assert_true(TokenSizing.shadow_radius(w) < TokenSizing.ring_radius(w), "the ring stays outside the shadow (w=%s)" % w)


func test_stats_format_empty_and_zero() -> void:
	assert_eq(StatsFormat.format_stats(null), [])
	assert_eq(StatsFormat.format_stats({}), [])
	assert_eq(StatsFormat.format_stats({"attackDamage": 0, "armor": 0}), [])


func test_stats_format_signs_and_percent() -> void:
	assert_eq(StatsFormat.format_stats({"attackDamage": 20}), ["Attack Damage: +20"])
	assert_eq(StatsFormat.format_stats({"armor": -3}), ["Armor: -3"])
	assert_eq(StatsFormat.format_stats({"attackSpeed": -0.15}), ["Attack Speed: -15%"])
	assert_eq(StatsFormat.format_stats({"attackSpeed": 0.3}), ["Attack Speed: +30%"])


func test_stats_format_rounds_float_noise_but_keeps_fractions() -> void:
	assert_eq(StatsFormat.format_stats({"attackDamage": 4.999999999}), ["Attack Damage: +5"])
	assert_eq(StatsFormat.format_stats({"attackDamage": 2.5}), ["Attack Damage: +2.5"])


func test_stats_format_order_and_coverage() -> void:
	assert_eq(StatsFormat.format_stats({"attackSpeed": -0.15, "attackDamage": 20}),
			["Attack Damage: +20", "Attack Speed: -15%"])
	var all := {"health": 10, "attackDamage": 1, "abilityPower": 2, "armor": 3, "magicResist": 4, "attackSpeed": 0.05,
			"moveSpeedBonus": 6, "attackRating": 7, "defenceRating": 8, "dodgeRating": 9, "accuracyRating": 10,
			"blockingRating": 11, "penetrationRating": 12}
	var lines := StatsFormat.format_stats(all)
	assert_eq(lines.size(), 13)
	assert_true(lines.has("Health: +10"))
	assert_true(lines.has("Penetration: +12"))


func test_item_tooltip_content() -> void:
	var c := ItemTooltipText.build({"name": "Iron Sword", "price": 40, "description": "Sturdy.", "itemStats": {"attackDamage": 5}})
	assert_eq(c["name"], "Iron Sword")
	assert_eq(c["meta"], "40 gold")
	assert_eq(c["lines"], [{"depth": 0, "text": "Attack Damage: +5"}, {"depth": 0, "text": "Sturdy."}])
	var free := ItemTooltipText.build({"name": "Junk", "price": 0})
	assert_eq(free["meta"], "")
	assert_eq(free["lines"], [])
	assert_eq(ItemTooltipText.build({})["name"], "")


func test_buff_tooltip_uses_status_label_then_catalog_then_id() -> void:
	var cat := {"name": "Frost Nova", "tooltipLines": [{"depth": 0, "text": "Roots nearby enemies"}]}
	assert_eq(BuffTooltipText.build("frost", 1, 0.0, 5000.0, 0.0, cat, "Rooted")["name"], "Rooted")
	assert_eq(BuffTooltipText.build("frost", 1, 0.0, 5000.0, 0.0, cat, "")["name"], "Frost Nova")
	assert_eq(BuffTooltipText.build("frost", 1, 0.0, 5000.0, 0.0, {}, "")["name"], "frost")


func test_buff_tooltip_meta_remaining_and_stacks() -> void:
	var c := BuffTooltipText.build("b", 3, 0.0, 10000.0, 2500.0, {}, "")
	assert_eq(c["meta"], "7.5s · 3 stacks")
	assert_eq(BuffTooltipText.build("b", 1, 0.0, 10000.0, 2500.0, {}, "")["meta"], "7.5s")
	assert_eq(BuffTooltipText.build("b", 1, 0.0, 10000.0, 10000.0, {}, "")["meta"], "", "expired -> no timer")


func test_buff_tooltip_hides_zone_managed_effectively_infinite_timers() -> void:
	var day_ms := 24.0 * 3600.0 * 1000.0
	assert_eq(BuffTooltipText.build("hazard_slow", 1, 0.0, day_ms, 0.0, {}, "Slowed", -30.0)["meta"], "")


func test_buff_tooltip_slow_power_line() -> void:
	var c := BuffTooltipText.build("hazard_slow", 1, 0.0, 5000.0, 0.0, {"tooltipLines": [{"depth": 0, "text": "Swamp"}]}, "Slowed", -30.0)
	assert_eq(c["lines"].size(), 2)
	assert_eq(c["lines"][1]["text"], "Movement speed: -30%")
	var neutral := BuffTooltipText.build("hazard_slow", 1, 0.0, 5000.0, 0.0, {}, "Slowed", 1.0)
	assert_eq(neutral["lines"].size(), 0, "power == 1 is a no-op, no line")


func test_quest_objective_label() -> void:
	assert_eq(QuestObjectiveText.objective_target_label({"objectiveKind": "Kill", "objectiveTargetName": "Keltir"}), "Kill: Keltir")
	assert_eq(QuestObjectiveText.objective_target_label({"objectiveKind": "Talk", "objectiveTargetName": "Mara"}), "Talk to: Mara")
	assert_eq(QuestObjectiveText.objective_target_label({"objectiveKind": "Track", "objectiveTargetName": null}), "")
	assert_eq(QuestObjectiveText.objective_target_label({"objectiveKind": "Weird", "objectiveTargetName": "X"}), "Target: X")


func test_quest_tracker_text() -> void:
	assert_eq(QuestObjectiveText.tracker_text({"objectiveKind": "Kill", "objectiveTargetName": "Keltir", "progress": 0, "target": 3}), "Kill: Keltir (0/3)")
	assert_eq(QuestObjectiveText.tracker_text({"progress": 1, "target": 2}), "(1/2)")


func test_quest_reward_line() -> void:
	assert_eq(QuestObjectiveText.reward_line({"rewardExp": 50, "rewardGold": 20, "rewardItemName": "Wolf Pelt", "rewardItemCount": 3}),
			"Reward: 50 exp, 20 gold, Wolf Pelt x3")
	assert_eq(QuestObjectiveText.reward_line({"rewardGold": 5}), "Reward: 5 gold")
	assert_eq(QuestObjectiveText.reward_line({}), "")
	assert_eq(QuestObjectiveText.reward_line({"rewardExp": 50, "rewardSkillName": "Heroic Strike"}), "Reward: 50 exp, Навык: Heroic Strike")
	assert_eq(QuestObjectiveText.reward_line({"rewardSkillName": "Charge"}), "Reward: Навык: Charge", "a skill alone is a reward")
	assert_eq(QuestObjectiveText.reward_line({"rewardGold": 5, "rewardSkillName": ""}), "Reward: 5 gold", "empty: none")
	assert_eq(QuestObjectiveText.reward_line(Wire.strip_nulls({"rewardGold": 5, "rewardSkillName": null})), "Reward: 5 gold", "null: none")


func test_quest_report_hint() -> void:
	assert_eq(QuestObjectiveText.report_hint({"turnInNpcName": "Weaver Edda"}, "Farmer Aldric"), "Report to Weaver Edda")
	assert_eq(QuestObjectiveText.report_hint({"turnInNpcName": "Weaver Edda"}, "Weaver Edda"), "", "the open NPC is the finisher")
	assert_eq(QuestObjectiveText.report_hint({"turnInNpcName": ""}, "Farmer Aldric"), "")
	assert_eq(QuestObjectiveText.report_hint({}, "Farmer Aldric"), "", "an older server sends no name")


func test_repeatable_tag_and_completed_text() -> void:
	assert_false(QuestObjectiveText.is_repeatable({}), "absent: a plain quest")
	assert_false(QuestObjectiveText.is_repeatable({"repeatable": null}))
	assert_true(QuestObjectiveText.is_repeatable({"repeatable": true}))
	assert_eq(QuestObjectiveText.repeatable_tag({"repeatable": true}), "Повторяемое")
	assert_eq(QuestObjectiveText.repeatable_tag({"repeatable": false}), "")
	assert_eq(QuestObjectiveText.repeatable_tag({}), "")
	assert_eq(QuestObjectiveText.completed_status({"repeatable": true}), "Выполнено сегодня")
	assert_eq(QuestObjectiveText.completed_status({}), "completed", "a one-off quest keeps the generic word")
	assert_eq(QuestObjectiveText.completed_status({"repeatable": false}), "completed")


func test_times_completed_line_counts_with_the_russian_plural() -> void:
	var done := {"state": "Completed", "repeatable": true}
	assert_eq(QuestObjectiveText.times_completed_line(done), "", "absent timesCompleted reads 0")
	assert_eq(QuestObjectiveText.times_completed_line(done.merged({"timesCompleted": 1})), "", "once is just 'today'")
	assert_eq(QuestObjectiveText.times_completed_line(done.merged({"timesCompleted": 2})), "Выполнено 2 раза")
	assert_eq(QuestObjectiveText.times_completed_line(done.merged({"timesCompleted": 5})), "Выполнено 5 раз")
	assert_eq(QuestObjectiveText.times_completed_line(done.merged({"timesCompleted": 12})), "Выполнено 12 раз")
	assert_eq(QuestObjectiveText.times_completed_line(done.merged({"timesCompleted": 22})), "Выполнено 22 раза")
	assert_eq(QuestObjectiveText.times_completed_line(done.merged({"timesCompleted": 21})), "Выполнено 21 раз")
	assert_eq(QuestObjectiveText.times_completed_line({"state": "Completed", "timesCompleted": 4}), "", "not repeatable: no line")
	assert_eq(QuestObjectiveText.times_completed_line({"state": "Active", "repeatable": true, "timesCompleted": 4}), "", "only a completed one")
	assert_eq(QuestObjectiveText.log_turn_in_hint(done.merged({"timesCompleted": 3})), "Выполнено 3 раза", "the card's muted line")


func test_quest_log_turn_in_hint() -> void:
	assert_eq(QuestObjectiveText.log_turn_in_hint({"state": "Active", "readyToTurnIn": true, "turnInNpcName": "Edda"}), "Turn in to Edda")
	assert_eq(QuestObjectiveText.log_turn_in_hint({"state": "Active", "readyToTurnIn": false, "turnInNpcName": "Edda"}), "Report to Edda")
	assert_eq(QuestObjectiveText.log_turn_in_hint({"state": "Active", "readyToTurnIn": true}), "Ready to turn in")
	assert_eq(QuestObjectiveText.log_turn_in_hint({"state": "Active"}), "")
	assert_eq(QuestObjectiveText.log_turn_in_hint({"state": "Completed", "turnInNpcName": "Edda"}), "")


func test_quest_without_an_objective() -> void:
	var none := {"objectiveKind": "None", "objectiveTargetName": null, "progress": 0, "target": 0, "readyToTurnIn": true, "turnInNpcName": "Edda", "state": "Active"}
	assert_false(QuestObjectiveText.has_objective(none))
	assert_false(QuestObjectiveText.has_objective({"objectiveKind": "None", "objectiveTargetName": "Stray"}), "None wins over a stray name")
	assert_false(QuestObjectiveText.has_objective({"objectiveKind": "Weird", "objectiveTargetName": ""}), "unknown kind, no target")
	assert_true(QuestObjectiveText.has_objective({"objectiveKind": "Weird", "objectiveTargetName": "X"}))
	assert_true(QuestObjectiveText.has_objective({"objectiveKind": "Track", "objectiveTargetName": null}), "Track has progress")
	assert_true(QuestObjectiveText.has_objective({"progress": 1, "target": 2}), "an older server sends no kind")
	assert_eq(QuestObjectiveText.objective_target_label(none), "")
	assert_eq(QuestObjectiveText.tracker_text(none), "Turn in to Edda", "never (0/0)")
	assert_eq(QuestObjectiveText.tracker_text({"objectiveKind": "None", "readyToTurnIn": true, "state": "Active"}), "Ready to turn in")
	assert_eq(QuestObjectiveText.tracker_text({"objectiveKind": "None", "state": "Active"}), "")
	assert_eq(QuestObjectiveText.progress_ratio(none), -1.0, "no bar for a quest without an objective")
	assert_eq(QuestObjectiveText.log_turn_in_hint(none), "Turn in to Edda")
	assert_eq(QuestObjectiveText.hand_in_hint({"turnInNpcName": "Edda"}, "Aldric"), "Hand in to Edda")
	assert_eq(QuestObjectiveText.hand_in_hint({"turnInNpcName": "Edda"}, "Edda"), "")
	assert_eq(QuestObjectiveText.hand_in_hint({}, "Aldric"), "")


func test_the_newer_objective_kinds_read_a_verb_and_any_without_a_target_name() -> void:
	var expected := {"Equip": "Equip: any item", "UseSkill": "Use: any skill", "Sell": "Sell: any item", "Buy": "Buy: any item",
			"Craft": "Craft: any item"}
	for kind in expected:
		var bare := {"objectiveKind": kind, "objectiveTargetName": null, "progress": 0, "target": 2}
		assert_true(QuestObjectiveText.has_objective(bare), "%s has an objective even with no target name" % kind)
		assert_eq(QuestObjectiveText.objective_target_label(bare), expected[kind], kind)
		assert_eq(QuestObjectiveText.tracker_text(bare), expected[kind] + " (0/2)", kind)
		assert_eq(QuestObjectiveText.progress_ratio(bare), 0.0, kind)
		var named := {"objectiveKind": kind, "objectiveTargetName": "Wolf Pelt", "progress": 1, "target": 2}
		assert_eq(QuestObjectiveText.objective_target_label(named), "%s: Wolf Pelt" % QuestObjectiveText.OBJECTIVE_KINDS[kind]["verb"], kind)
		assert_eq(QuestObjectiveText.progress_ratio(named), 0.5, kind)
	# EnterZone always names its zone (the server never sends a null name): a named one reads "Reach: X", a nameless one is safe.
	assert_eq(QuestObjectiveText.objective_target_label({"objectiveKind": "EnterZone", "objectiveTargetName": "Old Mill"}), "Reach: Old Mill")
	var no_zone := {"objectiveKind": "EnterZone", "objectiveTargetName": null, "progress": 0, "target": 1}
	assert_true(QuestObjectiveText.has_objective(no_zone))
	assert_eq(QuestObjectiveText.objective_target_label(no_zone), "", "no 'any zone' text")
	assert_eq(QuestObjectiveText.tracker_text(no_zone), "(0/1)")
	assert_false(QuestObjectiveText.has_objective({"objectiveKind": "None"}), "None still has none")
	assert_eq(QuestObjectiveText.objective_target_label({"objectiveKind": "Kill", "objectiveTargetName": null}), "", "an old kind never invents 'any'")


func test_item_use_texts() -> void:
	assert_eq(ItemUseText.rejection_text("cooldown"), "Рано: зелье ещё не готово")
	assert_eq(ItemUseText.rejection_text("dead"), "Нельзя: вы мертвы")
	assert_eq(ItemUseText.rejection_text("fullHp"), "Здоровье уже полное")
	assert_eq(ItemUseText.rejection_text("notUsable"), "Это нельзя использовать")
	assert_eq(ItemUseText.rejection_text("nonsense"), "Это нельзя использовать", "unknown reasons read as not usable")
	assert_eq(ItemUseText.used_text("Health Potion", 50), "Health Potion: +50 HP")
	assert_eq(ItemUseText.button_text(0.0), "Использовать")
	assert_eq(ItemUseText.button_text(2300.0), "Использовать (3 с)", "seconds round up")
	assert_eq(ItemUseText.button_text(15000.0), "Использовать (15 с)")


func test_quest_progress_ratio() -> void:
	assert_eq(QuestObjectiveText.progress_ratio({}), -1.0, "an unaccepted offer has no progress")
	assert_eq(QuestObjectiveText.progress_ratio({"progress": 1, "target": 4}), 0.25)
	assert_eq(QuestObjectiveText.progress_ratio({"progress": 9, "target": 4}), 1.0)
	assert_eq(QuestObjectiveText.progress_ratio({"progress": 1, "target": 0}), 0.0)


func test_quest_indicator_glyphs() -> void:
	assert_eq(QuestIndicatorGlyphs.lookup("GoldExclamation"), {"glyph": "!", "tier": "gold"})
	assert_eq(QuestIndicatorGlyphs.lookup("GrayQuestion"), {"glyph": "?", "tier": "gray"})
	assert_true(QuestIndicatorGlyphs.lookup(null).is_empty())
	assert_true(QuestIndicatorGlyphs.lookup("Nonsense").is_empty())
	assert_eq(QuestIndicatorGlyphs.tier_color("gold"), Color("#ffe066"))


func test_item_icons_fall_back() -> void:
	assert_eq(ItemIcons.icon({"templateId": 1}), "🧪")
	assert_eq(ItemIcons.icon({"templateId": 9999, "equipSlot": "Weapon"}), "⚔️")
	assert_eq(ItemIcons.icon({"templateId": 9999}), "📦")


func test_fmt_helpers() -> void:
	assert_eq(Fmt.num(33.0), "33")
	assert_eq(Fmt.num(33.5), "33.5")
	assert_eq(Fmt.num(null), "-")
	assert_eq(Fmt.seconds(1500.0), "1.5")
	assert_eq(Fmt.ratio(5.0, 10.0), 0.5)
	assert_eq(Fmt.ratio(5.0, 0.0), 0.0)
	assert_eq(Fmt.ratio(50.0, 10.0), 1.0)


func test_oklab_of_the_reference_colours() -> void:
	var white := OkLab.of(Color.WHITE)
	assert_almost(white.x, 1.0, 1e-3, "white is L 1")
	assert_almost(white.y, 0.0, 1e-3)
	assert_almost(white.z, 0.0, 1e-3)
	assert_vec_almost(OkLab.of(Color.BLACK), Vector3.ZERO, 1e-4)
	var red := OkLab.of(Color(1, 0, 0))
	assert_vec_almost(red, Vector3(0.6280, 0.2249, 0.1258), 2e-3)
	assert_vec_almost(OkLab.of(Color(0, 1, 0)), Vector3(0.8664, -0.2339, 0.1795), 2e-3)


func test_oklab_difference_is_zero_for_equal_colours_ignores_alpha_and_is_perceptual() -> void:
	var a := Color("#4f8f3c")
	var b := Color("#8a6a3e")
	assert_almost(OkLab.of(a).distance_to(OkLab.of(a)), 0.0, 1e-6)
	assert_true(OkLab.of(a).distance_to(OkLab.of(b)) > 0.1, "a green and a brown are far apart")
	assert_almost(OkLab.of(a).distance_to(OkLab.of(Color(a.r, a.g, a.b, 0.2))), 0.0, 1e-6, "alpha is not colour")
	assert_true(OkLab.of(Color("#808080")).distance_to(OkLab.of(Color("#818181"))) < 0.01, "one hex step is below a just-noticeable difference")
