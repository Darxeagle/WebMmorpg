class_name DiscoveryModel
extends RefCounted
## The journal's data: the discovery log (DiscoveryLog) and the achievements (AchievementLog), both owner-only pushes the server
## sends in the spawn burst and again after every change; there is no request packet. A log packet replaces its list as a whole
## (the server is the only truth), the one-shot DiscoveryUnlocked / AchievementUnlocked only announce (the toast) and change nothing
## here: the fresh log that follows does.

## A log packet landed (or the model was cleared): the window re-renders.
signal changed
## DiscoveryUnlocked: { id, name, xp }.
signal discovery_unlocked(entry: Dictionary)
## AchievementUnlocked: { id, name, title } (title absent when the achievement grants none).
signal achievement_unlocked(entry: Dictionary)

## Each: { id, name, xp, discovered }, in the server's order.
var discoveries: Array = []
## The server's own counts ("N/total"); they fall back to what the entries say when the packet has no count.
var total := 0
var discovered := 0
## Each: { id, name, description, unlocked, title } (title absent = none), in the server's order.
var achievements: Array = []


## `p` = { total, discovered, entries }.
func set_discovery_log(p: Dictionary) -> void:
	discoveries = _entries(p)
	total = int(Wire.num(p, "total", discoveries.size()))
	discovered = int(Wire.num(p, "discovered", discoveries.filter(func(e: Dictionary): return Wire.flag(e, "discovered")).size()))
	changed.emit()


## `p` = { entries }.
func set_achievement_log(p: Dictionary) -> void:
	achievements = _entries(p)
	changed.emit()


func unlocked_achievements() -> int:
	return achievements.filter(func(e: Dictionary): return Wire.flag(e, "unlocked")).size()


func note_discovery(p: Dictionary) -> void:
	discovery_unlocked.emit(p)


func note_achievement(p: Dictionary) -> void:
	achievement_unlocked.emit(p)


func clear() -> void:
	discoveries = []
	total = 0
	discovered = 0
	achievements = []
	changed.emit()


## Only the dictionaries of `entries` (a malformed one is skipped, not a script error).
func _entries(p: Dictionary) -> Array:
	var list: Array = []
	var raw: Variant = p.get("entries")
	if raw is Array:
		for e in raw:
			if e is Dictionary:
				list.append(e)
	return list
