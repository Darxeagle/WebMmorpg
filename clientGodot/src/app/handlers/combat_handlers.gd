class_name CombatHandlers
extends RefCounted
## Combat/skill packets: hits, cast bars, channels, projectiles, skillshots, impact flashes, buffs, PvP flags.

var _s: Session


func _init(session: Session) -> void:
	_s = session


func register(router: MessageRouter) -> void:
	router.on("CombatHit", _on_combat_hit)
	router.on("ActorHealed", _on_actor_healed)
	router.on("CastStarted", _on_cast_started)
	router.on("CastInterrupted", _on_cast_interrupted)
	router.on("GatherStart", _on_gather_start)
	router.on("GroundTargetIndicator", _on_ground_target_indicator)
	router.on("SkillEffectShown", _on_skill_effect_shown)
	router.on("ProjectileLaunch", _on_projectile_launch)
	router.on("ProjectileEnd", _on_projectile_end)
	router.on("SkillshotLaunch", _on_skillshot_launch)
	router.on("SkillshotEnd", _on_skillshot_end)
	router.on("BuffApplied", _on_buff_applied)
	router.on("BuffExpired", _on_buff_expired)
	router.on("FlagStateChanged", _on_flag_state_changed)


func _on_combat_hit(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var target_id := Wire.id(p.get("targetId", 0))
	# Deliberately doesn't touch the attacker's cast-bar fields: auto-attack (like every skill) clears/restarts its
	# own bar via CastStarted/CastInterrupted, independent of when the hit itself lands.
	var target := _s.state.resolve_mover(target_id)
	if target != null:
		target.set_hp(Wire.num(p, "targetHp", target.hp))
		target.note_hit(Clock.server_now_ms())
	if Wire.flag(p, "isDead") and _s.state.targeting.target_id == target_id:
		_s.targeting.clear_target()
	_s.auto_attack.on_hit(Wire.id(p.get("attackerId", 0)), target_id)


## Sent to the healed player and the players near them: an item use, a level-up's full heal and passive regeneration (at most one a
## second). hp / maxHp are authoritative and go where CombatHit's targetHp goes (the HP bar follows). An actor that is not in view is
## ignored (its spawn carries its health). It flashes nothing: an item's "<item>: +N HP" line comes from ItemUsed (PlayerHandlers).
func _on_actor_healed(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var actor_id := Wire.id(p.get("objectId", 0))
	var actor := _s.state.resolve_entity(actor_id)
	if actor == null:
		return
	actor.set_health(Wire.num(p, "hp", actor.hp), Wire.num(p, "maxHp", actor.max_hp))


## Set on the CASTER, not the target: the cast bar always renders around whoever is casting (self included). Also keeps what
## the cast is (skill id / class from the catalog, resolved once here) and turns the caster toward its target (or the ground
## point of a ground skill), for static art as well as animated sets.
func _on_cast_started(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var caster_id := Wire.id(p.get("casterId", 0))
	# payload.skillId is really the catalog TemplateId.
	var skill_id := int(Wire.num(p, "skillId"))
	var skill := _s.state.hotbar.get_skill(skill_id)
	var caster := _s.state.resolve_mover(caster_id)
	if caster != null:
		var target_id := Wire.id(p.get("targetId", Wire.NO_ID))
		caster.set_cast(Wire.num(p, "castStart"), Wire.num(p, "castEnd"))
		caster.set_cast_info(Wire.text(skill, "skillId"), Wire.text(skill, "class"))
		_turn_toward(caster, target_id, p.get("pos"))
	if caster_id == _s.state.self_player.id:
		# Local cooldown-countdown anchor for our own hotbar slot.
		if not skill.is_empty():
			_s.state.hotbar.start_cooldown(skill_id, Wire.num(p, "castStart"), Wire.num(skill, "cooldownMs"))
		_s.on_own_cast_started(skill_id, Wire.num(p, "castStart"), Wire.num(p, "castEnd"))


func _on_cast_interrupted(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var caster_id := Wire.id(p.get("casterId", 0))
	# Cleared immediately, so a cancelled timer doesn't silently count down toward a castEnd that never resolves.
	var caster := _s.state.resolve_mover(caster_id)
	if caster != null:
		caster.clear_cast()
	if caster_id != _s.state.self_player.id:
		return

	# Our own cast stopped (auto-attack included, it is a real cast now): the attack dedup anchor must go, or a
	# re-click on the same still-selected target would never resend AttackStart. Harmless even when the interrupt
	# was a different skill: re-sending AttackStart for a target we're already fighting is an idempotent no-op.
	_s.targeting.on_own_cast_stopped()

	var reason := Wire.text(p, "reason")
	_s.auto_attack.on_own_cast_interrupted(int(Wire.num(p, "skillId")))
	if reason == "cooldown":
		var skill := _s.state.hotbar.get_skill(int(Wire.num(p, "skillId")))
		# Auto-attacks (Class "Combat") publish this same "cooldown" interrupt purely so a stationary re-engage isn't
		# swallowed; they are re-queued and fire on their own, so flashing "on cooldown" would misread as a failure.
		if skill.is_empty() or _s.state.hotbar.is_manual_skill(int(skill.get("templateId", 0))):
			_s.state.hotbar.flash("Skill on cooldown")
	elif reason == "no_mana":
		_s.state.hotbar.flash("Not enough mana")


## Despite the name this fires for any IGatherable channel, not only resource nodes. Set on the ACTOR so the
## channel arc renders around whoever is channeling; there is no "cancelled" packet, the arc clears once it ends. The actor
## also turns toward the node it works on.
func _on_gather_start(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var actor := _s.state.resolve_mover(Wire.id(p.get("actorId", 0)))
	if actor != null:
		var now := Clock.server_now_ms()
		actor.set_channel(now, now + Wire.num(p, "durationMs"))
		var node: ResourceNodeModel = _s.state.world.resource_nodes.get(Wire.id(p.get("objectId", Wire.NO_ID)))
		if node != null:
			_face_point(actor, node.pos)


# Turns `actor` toward the entity `target_id` (where it is now), or, when that is not in view, toward the ground point
# `ground` ({x, y} of a ground-targeted cast; null for a self cast, which changes nothing).
func _turn_toward(actor: ActorModel, target_id: int, ground: Variant) -> void:
	var at: Variant = null
	var target := _s.state.resolve_entity(target_id) if target_id != Wire.NO_ID else null
	if target != null:
		at = target.position_at(Clock.now_ms(), Clock.offset_ms)
	elif ground is Dictionary:
		at = Wire.vec(ground)
	if at is Vector2:
		_face_point(actor, at)


# Turns `actor` to look at the world point `at` from where it stands now: the tail the cast start and the gather start share
# (each resolves its own point: an entity or a ground point, a resource node).
func _face_point(actor: ActorModel, at: Vector2) -> void:
	actor.face_toward(actor.position_at(Clock.now_ms(), Clock.offset_ms), at)


func _on_ground_target_indicator(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var pos := Wire.vec(p.get("pos"))
	_s.state.world.add_ground_indicator(pos.x, pos.y, Wire.num(p, "radius"), Wire.num(p, "expiresAt"))


func _on_skill_effect_shown(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var pos := Wire.vec(p.get("pos"))
	_s.state.world.add_effect_burst(pos.x, pos.y, Wire.num(p, "radius"), Wire.color(p.get("color"), Color.WHITE),
			Wire.num(p, "expiresAt"), Wire.num(p, "durationMs"))


func _on_projectile_launch(msg: Dictionary) -> void:
	_s.state.world.add_projectile(ProjectileModel.from_launch(msg.get("payload", {})))


func _on_projectile_end(msg: Dictionary) -> void:
	_s.state.world.remove_projectile(Wire.id(msg.get("payload", {}).get("projectileId", 0)))


func _on_skillshot_launch(msg: Dictionary) -> void:
	_s.state.world.add_skillshot(SkillshotModel.from_launch(msg.get("payload", {})))


func _on_skillshot_end(msg: Dictionary) -> void:
	_s.state.world.remove_skillshot(Wire.id(msg.get("payload", {}).get("skillshotId", 0)))


## Broadcast nearby (everyone watching sees status effects land on anyone). The local player's own bar tracks only
## self; world.actor_buffs additionally keeps one per actor for the selected-target panel.
func _on_buff_applied(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var actor_id := Wire.id(p.get("actorId", 0))
	var buff_id := Wire.text(p, "buffId")
	var stacks := int(Wire.num(p, "stacks", 1.0))
	var applied_at := Wire.num(p, "appliedAt")
	var expires_at := Wire.num(p, "expiresAt")
	var status := Wire.text(p, "statusEffect")
	var power := Wire.num(p, "power", 1.0)
	if actor_id == _s.state.self_player.id:
		_s.state.buffs.apply(buff_id, stacks, applied_at, expires_at, status, power)
	_s.state.world.buffs_for(actor_id).apply(buff_id, stacks, applied_at, expires_at, status, power)


func _on_buff_expired(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var actor_id := Wire.id(p.get("actorId", 0))
	var buff_id := Wire.text(p, "buffId")
	if actor_id == _s.state.self_player.id:
		_s.state.buffs.expire(buff_id)
	var buffs: BuffModel = _s.state.world.actor_buffs.get(actor_id)
	if buffs != null:
		buffs.expire(buff_id)


## PvP flag/PK status, broadcast nearby: can arrive for any player in view. Nothing to do for an unknown actor
## (a stale packet for someone who just left view).
func _on_flag_state_changed(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var actor_id := Wire.id(p.get("actorId", 0))
	var target: PlayerModel = null
	if actor_id == _s.state.self_player.id:
		target = _s.state.self_player
	else:
		target = _s.state.world.other_players.get(actor_id)
	if target != null:
		target.set_flags(Wire.flag(p, "isFlagged"), Wire.flag(p, "isPk"))
