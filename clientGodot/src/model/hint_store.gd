class_name HintStore
extends RefCounted
## The onboarding hints of ONE character: which of them were already shown ("never twice"), whether the player wants them at all,
## and the one that is on screen right now. Plain data with change signals, no I/O: the Session persists it (Config section
## `hints_<characterId>`) by listening to `changed`, HintDirector decides what to show, HintLineView draws `hint_shown`.
##
## Lives in GameState.hints; begin_session / end_session wipe it (clear), the Session loads the character's stored record right
## after begin_session (apply_dict) without that load counting as a change to save.

## What is persisted changed (a hint became seen, hints were switched on or off, reset): save it.
signal changed
signal enabled_changed(enabled: bool)
signal hint_shown(id: StringName, text: String)
signal hint_ended

## Whether the player wants hints (Settings -> "Show hints").
var enabled := true
## Whether a stored record for this character exists. A character without one has never been seen by the hint system; the
## director then decides whether it is a veteran (see HintDirector.settle).
var has_record := false

var _seen: Dictionary = {}   # id -> true
var _showing: StringName = &""
var _showing_text := ""


func is_seen(id: StringName) -> bool:
	return _seen.has(id)


## The seen ids, sorted.
func seen_ids() -> Array:
	var ids: Array = []
	for id in _seen:
		ids.append(String(id))
	ids.sort()
	return ids


func mark_seen(id: StringName) -> void:
	if _seen.has(id):
		return
	_seen[id] = true
	has_record = true
	changed.emit()


## Marks every id seen with a single change (the veteran rule).
func mark_all_seen(ids: Array) -> void:
	var added := false
	for id in ids:
		if not _seen.has(StringName(id)):
			_seen[StringName(id)] = true
			added = true
	if added or not has_record:
		has_record = true
		changed.emit()


## "Reset hints": every hint may show again. A hint that is on screen goes away.
func reset_seen() -> void:
	end_hint()
	_seen.clear()
	has_record = true
	changed.emit()


func set_enabled(on: bool) -> void:
	if on == enabled:
		return
	enabled = on
	if not on:
		end_hint()
	has_record = true
	enabled_changed.emit(enabled)
	changed.emit()


## The character has been looked at and is not a veteran: from now on it has a record (so the check is not repeated).
func settle() -> void:
	if not has_record:
		has_record = true
		changed.emit()


# --- the hint on screen ---------------------------------------------------------------------------------------------

func showing() -> StringName:
	return _showing


func showing_text() -> String:
	return _showing_text


## `id` goes on screen with `text`, and counts as seen from this moment on.
func show_hint(id: StringName, text: String) -> void:
	_showing = id
	_showing_text = text
	mark_seen(id)
	hint_shown.emit(id, text)


func end_hint() -> void:
	if _showing == &"":
		return
	_showing = &""
	_showing_text = ""
	hint_ended.emit()


# --- persistence --------------------------------------------------------------------------------------------------------

func to_dict() -> Dictionary:
	return {"seen": seen_ids(), "off": not enabled}


## Loads a stored record (anything else is "no record"). Fires enabled_changed when the switch moved, never `changed`.
func apply_dict(d: Variant) -> void:
	clear()
	var data: Dictionary = d if d is Dictionary else {}
	has_record = not data.is_empty()
	if data.get("seen") is Array:
		for id in data["seen"]:
			if id is String and id != "":
				_seen[StringName(id)] = true
	_set_enabled_silently(not bool(data.get("off", false)))


## Back to a fresh character: nothing seen, hints on, nothing on screen, no record.
func clear() -> void:
	end_hint()
	_seen.clear()
	has_record = false
	_set_enabled_silently(true)


func _set_enabled_silently(on: bool) -> void:
	if on != enabled:
		enabled = on
		enabled_changed.emit(on)
