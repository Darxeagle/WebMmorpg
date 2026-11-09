class_name AutoAttackController
extends RefCounted
## Auto-attack: with the on-screen stick idle, the character attacks a nearby monster by itself. It runs HERE, on the
## client, because it is "stand-to-fight": walk by hand, let go, and a moment later the character fights what is around it.
## (Auto-battle is not here: it is a driver on the server, switched by AutoBattleLink. What a mode is CALLED and how it is
## stored is ControlSettings.MODES.)
##
## What it does, and does not do:
##   - It fights through the server's own pursue-and-swing: engaging is ONE AttackStart (via TargetingController.set_target,
##     so there is no second selection state). It never sends MoveRequest / MoveDir - the walking is the server's.
##   - While the stick is held it sends nothing; 250 ms after the release it fights again.
##   - It owns an attack only when IT sent the AttackStart. Switching the mode off / leaving the joystick scheme sends
##     AttackStop for an owned attack and leaves a fight the player started (a right-click) alone; such a fight is
##     ADOPTED (tracked, never stopped by us). A manual attack on something that is not a monster (a player, a forced
##     civilian) is respected too: it pauses for it.
##   - Casts by hand are respected: a hotbar skill pauses it until the cast ends (and re-sends the attack after it, the
##     server drops the attack when ANY skill is pressed - BUGS.md:2396), a gather channel pauses it, a walk by hand (a
##     ground right-click, an interaction approach) pauses it. Open windows do NOT pause it. It never casts a skill itself.
##   - It is dormant unless the effective mode is ATTACK (ControlSettings.effective_auto_mode): Auto-battle, which can be
##     on in any scheme, is none of its business, and switching to it from an owned Auto-attack fight ends that fight with
##     an AttackStop (before the server hears of Auto-battle: see Session._setup_controls).
##
## Why it never re-sends AttackStart "because the attack seems to have stopped": the client clears its attack anchor on
## EVERY own CastInterrupted - including the "cancelled" the server publishes when our own AttackStart replaces the
## previous swing and the "cooldown" an auto-attack publishes while its repeat is queued - so "not attacking" is true all
## the time, and re-sending on it would be a self-sustaining loop of ghost AttackStarts. It re-sends only on an explicit
## transition: the stick released, a skill cast by hand finished, the target changed, or the watchdog fired.
##
## Server rejections are silent (dead / unknown / unattackable target: no packet at all), hence the watchdog: no own
## CastStarted within a couple of seconds of engaging (the clock is held while the character is walking, the server's
## pursuit) -> one retry, then the target is blacklisted for a few seconds (NPC ids are reused on respawn, so entries
## expire).
##
## Death, a map change and a lost connection need no hook of their own: a map change clears the selection (so _reconcile
## drops the fight), a respawn far away is the range cancel, a closed socket stops tick() and the new world entry resets
## everything (_on_session_reset).

## Every tunable of Auto-attack, in one place. Times in ms, distances in server px.
const TUNING := {
	# NEW targets come from this far around the player; one being fought is cancelled beyond cancel_radius.
	"engage_radius": 200.0,
	"cancel_radius": 350.0,
	# Fights this long after the stick is released.
	"resume_ms": 250.0,
	# Between any two commands it sends.
	"min_command_gap_ms": 250.0,
	# Between two AttackStarts for the same target.
	"attack_resend_gap_ms": 1000.0,
	# Engaged, no own CastStarted yet (the character standing still): one retry, then blacklist.
	"ack_timeout_ms": 2500.0,
	# An acknowledged fight in which no swing started for this long while the character stands: treated like a dead attack.
	"liveness_ms": 6000.0,
	"blacklist_ms": 5000.0,
	# How long a monster that hit us stays a retaliation candidate.
	"attacker_memory_ms": 8000.0,
	# After a skill cast by hand ends the attack is re-sent this much later.
	"cast_resume_margin_ms": 150.0,
	# A walk by hand (begin_manual_move) is assumed to be under way this long before the MoveStart arrives.
	"walk_hold_ms": 600.0,
	# So is the approach to something the player just tapped to interact with (loot, a node, an NPC).
	"interact_hold_ms": 1500.0,
}

## Where "now" (client ms) comes from for events that carry no time of their own (the packet hooks, the targeting
## signals). The real clock; a test that drives tick() with made-up times swaps in a matching fake.
var clock: Callable = Clock.now_ms

var _state: GameState
var _commands: GameCommands
var _targeting: TargetingController

## The effective mode last synced from ControlSettings: ATTACK, or OFF for everything else.
var _mode: int = ControlSettings.AutoMode.OFF

# --- the player's hands
## The stick is held (set_manual_input).
var _manual := false
var _resume_at := -INF
var _walk_hold_until := -INF
## The gather channel that a hand-driven walk cancelled (its end time lingers on the model).
var _dead_channel_end := -1.0
## A manual attack on something Auto-attack does not fight (a player, a forced civilian): since when, and which.
var _foreign_id: int = Wire.NO_ID
var _foreign_since := 0.0
var _last_cast_ms := -INF

# --- the fight
var _target: int = Wire.NO_ID
## We sent the AttackStart that is running (as opposed to a fight the player started and we adopted).
var _owns := false
## An attack on _target is believed to be running on the server.
var _live := false
## An own CastStarted was seen since the last engage.
var _acked := false
var _retries := 0
var _deadline := INF
var _last_cmd := -INF
var _attack_sent: Dictionary = {}   # id -> client ms of our last AttackStart for it
var _blacklist: Dictionary = {}     # id -> client ms until which it is off limits
var _attackers: Dictionary = {}     # id -> client ms of its last hit on us

## A cast by hand is being waited out until then.
var _busy_until := -INF


func _init(state: GameState, commands: GameCommands, targeting: TargetingController) -> void:
	_state = state
	_commands = commands
	_targeting = targeting
	state.controls.changed.connect(_sync_mode)
	state.reset_done.connect(_on_session_reset)
	targeting.manual_move_started.connect(_on_manual_move_started)
	state.targeting.interact_changed.connect(_on_interact_changed)


# --- queries (tests) ------------------------------------------------------------------------------------------------

## ATTACK while Auto-attack is running, OFF otherwise (ControlSettings.AutoMode).
func mode() -> int:
	return _mode


## The monster being fought (or about to be), or Wire.NO_ID.
func target_id() -> int:
	return _target


## Whether the running attack is one this controller started.
func owns_attack() -> bool:
	return _owns and _live


# --- ticking --------------------------------------------------------------------------------------------------------

## Called ~5 times a second (Session's Timer) with client time in ms.
func tick(now_ms: float) -> void:
	_sync_mode()
	if _mode == ControlSettings.AutoMode.OFF:
		return
	var me := _state.self_player
	if me == null or not _commands.is_open():
		return
	_prune(now_ms)
	var pos := me.position_at(now_ms, Clock.offset_ms)
	_reconcile(now_ms)

	if _manual or now_ms < _resume_at:
		_status(AutopilotState.Status.PAUSED, "moving")
		return
	var why := _busy_reason(now_ms, me)
	if why != "":
		_status(AutopilotState.Status.PAUSED, why)
		return

	if _target != Wire.NO_ID and _live:
		if _keep_fighting(now_ms, me, pos):
			return
	_find_and_engage(now_ms, pos)


# --- what the rest of the client tells us ---------------------------------------------------------------------------

## The stick went down / up (StickMoveController.engaged / released). While it is down nothing is sent: its move cancels
## the server-side attack, and a debounce after the release lets the character settle before the next fight.
func set_manual_input(active: bool, now_ms: float = -1.0) -> void:
	if active == _manual:
		return
	_manual = active
	if active:
		_lose_attack()
		return
	_resume_at = _now(now_ms) + float(TUNING["resume_ms"])


## CastStarted of the local player. `server_cast_end` is the packet's server-clock time.
func on_own_cast_started(skill_id: int, _server_cast_start: float, server_cast_end: float, now_ms: float = -1.0) -> void:
	if _mode == ControlSettings.AutoMode.OFF:
		return
	var now := _now(now_ms)
	_last_cast_ms = now
	if not _state.hotbar.is_manual_skill(skill_id):
		# A swing began: the server is attacking.
		_acked = true
		_retries = 0
		if _live:
			_deadline = now + float(TUNING["liveness_ms"])
		return
	# A skill the player cast. The server dropped the attack when it was pressed: wait out the cast, then re-send.
	_lose_attack()
	_busy_until = maxf(now, server_cast_end - Clock.offset_ms) + float(TUNING["cast_resume_margin_ms"])


## CastInterrupted of the local player. Only a SKILL's interrupt means anything: an auto-attack's (the "cooldown" while
## its repeat is queued, the "cancelled" of a swing being replaced) is churn and never a reason to send anything.
func on_own_cast_interrupted(skill_id: int, now_ms: float = -1.0) -> void:
	if _mode == ControlSettings.AutoMode.OFF or not _state.hotbar.is_manual_skill(skill_id):
		return
	# Refused or cut short: either way it is over, and the attack is gone with it (CastSkillStart cancelled it first).
	_lose_attack()
	_busy_until = _now(now_ms) + float(TUNING["cast_resume_margin_ms"])


## CombatHit. Only remembers who hit us: a kill is handled by the NEXT tick, because the hit handler's clear_target() has
## just sent AttackStop and the NpcDespawn is still on its way.
func on_hit(attacker_id: int, target_id_: int, now_ms: float = -1.0) -> void:
	var me := _state.self_player
	if _mode == ControlSettings.AutoMode.OFF or me == null or target_id_ != me.id or attacker_id >= 0:
		return
	_attackers[attacker_id] = _now(now_ms)


# --- mode ---------------------------------------------------------------------------------------------------------

## Follows ControlSettings (also on its `changed`, so switching off stops an owned attack at once, not on the next tick).
## Anything but ATTACK is inactive here: Auto-battle is the server's.
func _sync_mode() -> void:
	var new_mode := ControlSettings.AutoMode.ATTACK \
			if _state.controls.effective_auto_mode() == ControlSettings.AutoMode.ATTACK else ControlSettings.AutoMode.OFF
	if new_mode == _mode:
		return
	if owns_attack():
		_targeting.stop_attack()
	_forget()
	_clear_memory()
	_mode = new_mode
	if new_mode == ControlSettings.AutoMode.OFF:
		_state.autopilot.clear_if(ControlSettings.AutoMode.ATTACK)
		return
	_resume_at = -INF
	_status(AutopilotState.Status.IDLE)


func _on_session_reset() -> void:
	_forget()
	_clear_memory()
	_manual = false
	_walk_hold_until = -INF


## The player walked by hand (a ground right-click, the stick, ...): the server cancelled the attack and the gather.
func _on_manual_move_started() -> void:
	if _mode == ControlSettings.AutoMode.OFF:
		return
	_lose_attack()
	_walk_hold_until = _now(-1.0) + float(TUNING["walk_hold_ms"])
	if _state.self_player != null:
		_dead_channel_end = _state.self_player.channel_end


## The player tapped loot, a node or an NPC to interact with: the server is about to walk the character there, and the
## MoveStart takes a round trip to arrive. Leave the character alone meanwhile, or the next AttackStart would cancel it.
func _on_interact_changed() -> void:
	if _mode != ControlSettings.AutoMode.OFF and _state.targeting.has_interact():
		_lose_attack()
		_walk_hold_until = maxf(_walk_hold_until, _now(-1.0) + float(TUNING["interact_hold_ms"]))


# --- gating -------------------------------------------------------------------------------------------------------

## Why the player's hands are on the character right now ("" when they are not).
func _busy_reason(now: float, me: PlayerModel) -> String:
	if me.channel_end > now + Clock.offset_ms and me.channel_end != _dead_channel_end:
		return "gathering"
	if now < _busy_until:
		return "casting"
	if now < _walk_hold_until:
		return "moving"
	# Walking while no attack of ours is running: a click-walk, an interaction approach, a stick stop on its way.
	if me.is_moving and not _live:
		return "moving"
	if _foreign_id != Wire.NO_ID and now - maxf(_foreign_since, _last_cast_ms) < float(TUNING["liveness_ms"]):
		return "manual attack"
	return ""


## Brings our idea of the fight in line with what the player did to the shared selection: a selection that moved away
## from our target (a kill's clear_target, a click, a tap on the ground) ends it with no packets - whoever changed it
## already sent what was needed - and a manual attack on a monster is adopted.
func _reconcile(now: float) -> void:
	var t := _state.targeting
	if _target != Wire.NO_ID and t.target_id != _target:
		_forget()

	var anchor_id := t.attack_target_id
	if anchor_id == Wire.NO_ID or anchor_id == _target:
		_foreign_id = Wire.NO_ID
		return
	if _target == Wire.NO_ID and anchor_id == t.target_id and TargetPicker.is_valid_hostile(_state.world.npcs.get(anchor_id)):
		_target = anchor_id
		_owns = false
		_live = true
		_acked = false
		_retries = 0
		_deadline = now + float(TUNING["ack_timeout_ms"])
		_foreign_id = Wire.NO_ID
	elif anchor_id != _foreign_id:
		_foreign_id = anchor_id
		_foreign_since = now


# --- the fight ------------------------------------------------------------------------------------------------------

## Upkeep of a running attack. Returns true when it was handled (still fighting); false to look for a new target.
func _keep_fighting(now: float, me: PlayerModel, pos: Vector2) -> bool:
	var npc: NpcModel = _state.world.npcs.get(_target)
	if not TargetPicker.is_valid_hostile(npc) or _blacklisted(_target, now):
		_forget()
		return false

	# The range rule applies to fights WE started; one the player started is theirs to walk away from. Past the cancel
	# radius it is let go (the selection stays), and it does not chase.
	if _owns and npc.position_at(now, Clock.offset_ms).distance_to(pos) > float(TUNING["cancel_radius"]):
		if _live:
			_targeting.stop_attack()
			_last_cmd = now
		_forget()
		return false

	if not _watchdog(now, me):
		return false
	_status(AutopilotState.Status.FIGHTING)
	return true


## The silent-rejection watchdog. True while the attack is believed alive; false when it was abandoned.
func _watchdog(now: float, me: PlayerModel) -> bool:
	if me.is_moving:
		_deadline = maxf(_deadline, now + float(TUNING["ack_timeout_ms"]))   # the server's pursuit is walking us
	if now < _deadline:
		return true
	if _retries == 0:
		if _send_attack(_target, now):
			_retries = 1
			_owns = true   # the running attack is the one we just sent, whoever started the fight
		return true
	# Retried and still nothing: the server is ignoring this target.
	_blacklist[_target] = now + float(TUNING["blacklist_ms"])
	if _state.targeting.target_id == _target:
		_targeting.clear_target()
		_last_cmd = now
	elif _owns:
		_targeting.stop_attack()
		_last_cmd = now
	_forget()
	return false


## The next fight: the sticky target if it still qualifies, else the best new one.
func _find_and_engage(now: float, pos: Vector2) -> void:
	var id := _pick(now, pos)
	if id == Wire.NO_ID:
		_forget()
		_status(AutopilotState.Status.IDLE, "no target")
		return
	if id != _target:
		_forget()
	_status(AutopilotState.Status.FIGHTING)
	if _send_attack(id, now):
		_target = id
		_owns = true
		_live = true
		_acked = false
		_retries = 0
		_deadline = now + float(TUNING["ack_timeout_ms"])


func _pick(now: float, pos: Vector2) -> int:
	var attackers := _attackers.keys()
	attackers.sort_custom(func(a, b): return float(_attackers[a]) > float(_attackers[b]))
	return TargetPicker.pick(_state.world, pos, now, Clock.offset_ms, {
		"radius": float(TUNING["engage_radius"]),
		"current": _target,
		"current_radius": float(TUNING["cancel_radius"]),
		"selected": _state.targeting.target_id,
		"attackers": attackers,
		"blacklist": _blacklist,
	})


## AttackStart for `id`, subject to the throttles. True when it went out.
func _send_attack(id: int, now: float) -> bool:
	if now - _last_cmd < float(TUNING["min_command_gap_ms"]) \
			or now - float(_attack_sent.get(id, -INF)) < float(TUNING["attack_resend_gap_ms"]):
		return false
	if not _targeting.set_target(id, false, true):
		return false   # the socket is down: nothing was sent, so nothing is engaged
	_attack_sent[id] = now
	_last_cmd = now
	_acked = false
	_deadline = now + float(TUNING["ack_timeout_ms"])
	return true


# --- bookkeeping ----------------------------------------------------------------------------------------------------

## The server-side attack is gone (a move, a skill) but the target stays our sticky choice: it is re-sent when the hands
## are free again.
func _lose_attack() -> void:
	_live = false
	_acked = false


## Ends the fight in our books. No packet: callers that need AttackStop send it themselves. The attack anchor of a
## fight we started goes with it, so a stale one is never mistaken for a fight the player started (see _reconcile).
func _forget() -> void:
	if _owns and _state.targeting.attack_target_id == _target:
		_state.targeting.clear_attack_target()
	_target = Wire.NO_ID
	_owns = false
	_live = false
	_acked = false
	_retries = 0
	_deadline = INF


func _clear_memory() -> void:
	_blacklist.clear()
	_attackers.clear()
	_attack_sent.clear()
	_foreign_id = Wire.NO_ID
	_busy_until = -INF


func _prune(now: float) -> void:
	for id in _blacklist.keys():
		if float(_blacklist[id]) <= now:
			_blacklist.erase(id)
	var memory := float(TUNING["attacker_memory_ms"])
	for id in _attackers.keys():
		if now - float(_attackers[id]) > memory:
			_attackers.erase(id)
	# The resend throttle only needs the last second or so; the rest is a leak that grows with every monster ever fought.
	for id in _attack_sent.keys():
		if now - float(_attack_sent[id]) > 10.0 * float(TUNING["attack_resend_gap_ms"]):
			_attack_sent.erase(id)


func _blacklisted(id: int, now: float) -> bool:
	return float(_blacklist.get(id, -INF)) > now


func _status(status: int, reason: String = "") -> void:
	_state.autopilot.set_status(ControlSettings.AutoMode.ATTACK, status, reason)


## `explicit` client time in ms, or the real clock when the caller has none (negative).
func _now(explicit: float) -> float:
	return explicit if explicit >= 0.0 else float(clock.call())
