class_name ControlSettings
extends RefCounted
## How the player drives the character: the control scheme (mouse or on-screen joystick), the auto mode (off /
## Auto-attack / Auto-battle) and which hotbar skills Auto-battle may use. Plain data with change signals, no I/O: the
## Session persists it (Config `[controls]`) by listening to `changed`, and applies the stored values back through
## apply_dict before any view binds.
##
## Lives in GameState.controls and is NOT reset by begin_session / end_session (it is the player's, not the
## character's), except that Auto-battle never survives entering or leaving the world (drop_battle). Auto-battle is the
## one mode that does not run here: it is a driver on the server, and `auto_mode == BATTLE` is only this client's idea of
## whether it is on (AutoBattleLink keeps the two in step).

enum AutoMode { OFF, ATTACK, BATTLE }

## The one table that says what each auto mode IS (Auto-attack's POLICY - radii, debounce - is AutoAttackController's
## TUNING; Auto-battle's is the server's). Everything that names or stores a mode reads it: the HUD buttons and the badge
## (label), the cfg file (key), drop_battle (per_session), the effective mode and which buttons show (joystick_only).
##   label          what the player reads: the button, the badge ("" for OFF)
##   key            the value stored in the cfg file - only for a mode that is stored (not per_session)
##   per_session    dropped on entering or leaving the world (drop_battle); it is therefore never stored: it is written as
##                  OFF and never comes back switched on by itself (see _stored)
##   joystick_only  runs on this client, in the joystick scheme only (it needs the stick to be idle); a mode that is not
##                  runs wherever it is on, so its button must stay reachable in any scheme while it is
const MODES := {
	AutoMode.OFF: {"label": "", "key": "off", "per_session": false, "joystick_only": false},
	AutoMode.ATTACK: {"label": "Auto-attack", "key": "attack", "per_session": false, "joystick_only": true},
	AutoMode.BATTLE: {"label": "Auto-battle", "per_session": true, "joystick_only": false},
}

const SCHEME_MOUSE := &"mouse"
const SCHEME_JOYSTICK := &"joystick"

## Anything below changed. Emitted exactly once per mutation that actually changed something, after the specific signal.
signal changed
signal scheme_changed(scheme: StringName)
signal auto_mode_changed(mode: int)
## The marked skills changed (set_auto_skill / set_auto_skills / apply_dict).
signal auto_skills_changed
## drop_battle is about to switch a per-session mode off because the world is being entered or left, NOT because the
## player did. Emitted just before the change, so whoever owns the real thing behind that mode (the server-side
## Auto-battle driver) can forget it silently instead of reacting to the switch-off by telling the server to stop.
signal per_session_mode_dropping(mode: int)

var scheme: StringName = SCHEME_MOUSE
var auto_mode: int = AutoMode.OFF
## Template ids of the hotbar skills Auto-battle may cast, ascending.
var auto_skills: Array[int] = []


## The player-facing name of a mode ("Auto-attack", "Auto-battle"; "" for OFF and anything unknown).
static func label_of(mode: int) -> String:
	return String((MODES.get(mode, {}) as Dictionary).get("label", ""))


func is_joystick() -> bool:
	return scheme == SCHEME_JOYSTICK


## The mode that is actually running: the stored one, except that a joystick-only mode (Auto-attack) is dormant in the
## mouse scheme - a mouse player has no stick to idle, so an Auto-attack saved from an earlier joystick session stays
## quiet instead of surprising them. Auto-battle runs on the server and counts in any scheme.
func effective_auto_mode() -> int:
	return auto_mode if is_joystick() or not bool(MODES[auto_mode]["joystick_only"]) else AutoMode.OFF


## Whether a mode's button (and, for Auto-battle, the "auto" marks on the hotbar) is on screen: every mode in the
## joystick scheme, otherwise only a mode that runs there and is on right now (a mouse client that attaches to a running
## Auto-battle must see it, and be able to stop it, but cannot start it from that scheme).
func shows_mode(mode: int) -> bool:
	if not MODES.has(mode):
		return false
	return is_joystick() or (mode == auto_mode and not bool(MODES[mode]["joystick_only"]))


func set_scheme(new_scheme: StringName) -> void:
	if new_scheme != SCHEME_MOUSE and new_scheme != SCHEME_JOYSTICK:
		return
	if new_scheme == scheme:
		return
	scheme = new_scheme
	scheme_changed.emit(scheme)
	changed.emit()


func set_auto_mode(mode: int) -> void:
	if not MODES.has(mode) or mode == auto_mode:
		return
	auto_mode = mode
	auto_mode_changed.emit(auto_mode)
	changed.emit()


## The HUD buttons are a radio group: pressing the active mode turns it off, pressing the other one switches to it.
func toggle_auto_mode(mode: int) -> void:
	set_auto_mode(AutoMode.OFF if auto_mode == mode else mode)


func set_auto_skill(template_id: int, on: bool) -> void:
	var at := auto_skills.find(template_id)
	if on == (at != -1):
		return
	if on:
		auto_skills.append(template_id)
		auto_skills.sort()
	else:
		auto_skills.remove_at(at)
	auto_skills_changed.emit()
	changed.emit()


func is_auto_skill(template_id: int) -> bool:
	return auto_skills.has(template_id)


## Replaces the whole marked list (what the server says it is casting, a stored preference): anything that is not a
## positive number is dropped, duplicates collapse, the result is ascending - the same cleaning for every source.
func set_auto_skills(ids: Variant) -> void:
	var skills: Array[int] = []
	if ids is Array:
		for entry in ids:
			if (entry is int or entry is float) and int(entry) > 0 and not skills.has(int(entry)):
				skills.append(int(entry))
	skills.sort()
	if skills != auto_skills:
		auto_skills = skills
		auto_skills_changed.emit()
		changed.emit()


## A per-visit mode (Auto-battle) is dropped by entering or leaving the world; the others (Auto-attack) stay.
func drop_battle() -> void:
	if bool(MODES[auto_mode]["per_session"]):
		per_session_mode_dropping.emit(auto_mode)
		set_auto_mode(AutoMode.OFF)


## What is persisted. A per-session mode (Auto-battle) is written as OFF: it must never come back switched on by itself.
func to_dict() -> Dictionary:
	var skills: Array = []
	skills.append_array(auto_skills)
	return {
		"scheme": String(scheme),
		"auto_mode": MODES[_stored(auto_mode)]["key"],
		"auto_skills": skills,
	}


## Loads stored values (anything not a valid value falls back to the default: `default_scheme`, OFF, no skills) and
## fires the usual signals for whatever differs from what was set before, so a view that is already bound follows.
func apply_dict(d: Variant, default_scheme: StringName = SCHEME_MOUSE) -> void:
	var data: Dictionary = d if d is Dictionary else {}

	var stored_scheme: StringName = StringName(data["scheme"]) if data.get("scheme") is String else &""
	set_scheme(stored_scheme if stored_scheme == SCHEME_MOUSE or stored_scheme == SCHEME_JOYSTICK else default_scheme)

	set_auto_mode(_stored_mode(data.get("auto_mode")))
	set_auto_skills(data.get("auto_skills"))


## The mode that is written to the cfg file for `mode`: itself, unless it is per-session (then OFF).
static func _stored(mode: int) -> int:
	return AutoMode.OFF if bool(MODES[mode]["per_session"]) else mode


## The mode a stored `auto_mode` value names: only a stored mode comes back (anything else - an unknown string, a
## per-session mode's old key, garbage - is OFF).
static func _stored_mode(stored: Variant) -> int:
	if stored is String:
		for mode in MODES:
			if not bool(MODES[mode]["per_session"]) and String(MODES[mode]["key"]) == String(stored):
				return mode
	return AutoMode.OFF
