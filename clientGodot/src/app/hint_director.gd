class_name HintDirector
extends RefCounted
## Decides which onboarding hint (HintCatalog) is on screen. It runs on the client alone: Session ticks it 5 times a second
## with the other autopilot pieces, it reads the GameState, and it writes only into state.hints (HintStore), which
## HintLineView draws and the Session saves.
##
## The rules:
##   - one hint at a time, and at least TUNING.gap_ms of quiet after one ended (by its ttl, or by the player doing the thing);
##   - never twice: a hint counts as seen the moment it goes on screen (HintStore), and as learned (seen without showing) when
##     the player did what it teaches before it came up (a row's `dismiss` events);
##   - what waits is not a stored queue but the table itself: on every free tick the best row that is not seen, whose `after`
##     are seen and whose `when` holds NOW is shown, so a hint whose moment passed is simply never picked ("dropped");
##   - a hint on screen stays until its ttl or until one of its `dismiss` events, whatever its condition does meanwhile;
##   - a character the hint system has never seen (no stored record) that is already level >= 3 or has a completed quest is a
##     veteran: everything is marked seen silently. Judged once, TUNING.settle_ms after entering the world, when the spawn
##     burst (level, quest log) has surely arrived; nothing shows or is learned before that.
##
## `when` names are the keys of CONDITIONS (a polled question about the GameState: the quest marker of an NPC is a plain field
## with no signal, so polling beats listening), `dismiss` names are EVENTS (things that happened: signals of the models, or
## `moved` found by tick). A new hint is one catalog row, and a new `when` one line in CONDITIONS plus its method. The NPC
## windows (GameState.stations()) need no CONDITIONS line: each one's `<kind>_open` is a condition, and its `<kind>_closed` is
## noted as an event (list it in EVENTS for a `dismiss`).

## Every condition a row may name: `when` -> the method that answers it, called as method(now_ms, player_pos) -> bool.
const CONDITIONS := {
	&"not_moved_yet": "_not_moved_yet",
	&"quest_giver_near": "_quest_giver_near",
	&"monster_near": "_monster_near",
	&"hostile_selected": "_hostile_selected",
	&"loot_near": "_loot_near",
	&"level_up": "_level_up_recent",
	&"skill_learned": "_skill_learned_recent",
	&"quest_accepted": "_quest_accepted_recent",
	&"quest_ready": "_quest_ready",
	&"equipable_in_bag": "_equipable_in_bag",
	&"usable_in_bag": "_usable_in_bag",
	&"hp_low": "_hp_low",
}

## Every event a row may name in `dismiss` (see note_event). `level_up`, `skill_learned` and `quest_accepted` also serve as
## conditions: they are "recent" for TUNING.event_window_ms.
const EVENTS := [&"moved", &"target_selected", &"attack_started", &"quest_dialogue_opened", &"shop_closed", &"craft_closed", &"item_gained",
		&"item_equipped", &"item_used", &"level_up", &"skill_learned", &"quest_accepted"]

## Times in ms, distances in server px.
const TUNING := {
	# Quiet between two hints (from the end of the one before).
	"gap_ms": 20000.0,
	# After entering the world nothing shows (and nothing is learned) until the spawn burst has landed; the veteran rule is judged then.
	"settle_ms": 3000.0,
	# How long a one-off happening (a level-up, an accepted quest) keeps its hint worth showing.
	"event_window_ms": 30000.0,
	# The player counts as having moved after this far from where the world was entered.
	"moved_px": 40.0,
	"quest_marker_radius": 500.0,
	"monster_radius": 350.0,
	"loot_radius": 300.0,
	"hp_low_ratio": 0.3,
	# A level that is already past the tutorial: the veteran rule.
	"veteran_level": 3,
}

## Where "now" (client ms) comes from for events that carry no time of their own (the model signals). The real clock; a test
## that drives tick() with made-up times swaps in a matching fake.
var clock: Callable = Clock.now_ms

var _state: GameState
var _rows: Array

# --- this visit to the world (reset on every world entry)
var _started_ms := -1.0
var _settled := false
var _check_veteran := false
var _origin := Vector2.ZERO
var _events: Dictionary = {}   # event name -> client ms of its last occurrence
var _gap_until := -INF
var _until := INF              # the showing hint's ttl runs out at this client time
## Baselines of what existed before the spawn burst settled: what is NEW afterwards is an event.
var _known_quests: Dictionary = {}
var _bag_total := 0
var _equipped_total := 0
## Station windows (GameState.stations()) that were open, by kind: a clear() of one that never was teaches nothing.
var _stations_open: Dictionary = {}


func _init(state: GameState, rows: Array = HintCatalog.ROWS) -> void:
	_state = state
	_rows = rows
	state.reset_done.connect(_on_session_reset)
	state.self_player_changed.connect(_watch_player)
	if state.self_player != null:
		_watch_player(state.self_player)
	state.hotbar.skill_learned.connect(_on_skill_learned)
	state.targeting.target_changed.connect(_on_target_changed)
	state.quest.log_changed.connect(_on_quest_log)
	state.quest.dialogue_changed.connect(_on_dialogue)
	for station: StationModel in state.stations():
		station.opened.connect(_on_station_opened.bind(station))
		station.closed.connect(_on_station_closed.bind(station))
	state.inventory.changed.connect(_on_inventory)
	state.inventory.item_used.connect(_on_item_used)


# --- queries (tests) ------------------------------------------------------------------------------------------------

## The id on screen, or &"".
func showing() -> StringName:
	return _state.hints.showing()


func is_settled() -> bool:
	return _settled


# --- ticking --------------------------------------------------------------------------------------------------------

## Called ~5 times a second (Session's Timer) with client time in ms.
func tick(now_ms: float) -> void:
	var me := _state.self_player
	if me == null:
		return
	var pos := me.position_at(now_ms, Clock.offset_ms)
	if _started_ms < 0.0:
		_started_ms = now_ms
		_origin = pos
		_check_veteran = not _state.hints.has_record
	# Before the spawn burst settles the position may still jump from the placeholder to the real one: the origin follows it
	# until then (only a walk counts as moving).
	if not _settled and not me.is_moving:
		_origin = pos
	elif not _events.has(&"moved") and (me.is_moving or pos.distance_to(_origin) >= float(TUNING["moved_px"])):
		note_event(&"moved", now_ms)
	if not _settled:
		if now_ms - _started_ms < float(TUNING["settle_ms"]):
			return
		_settle()

	var hints := _state.hints
	if hints.showing() != &"":
		if now_ms >= _until:
			_end(now_ms)
		return
	if not hints.enabled or now_ms < _gap_until:
		return
	var row := _next(now_ms, pos)
	if not row.is_empty():
		_until = now_ms + HintCatalog.ttl_of(row) * 1000.0
		hints.show_hint(row["id"], HintCatalog.text_for(row, _state.controls.scheme))


## Something the player did or that happened to them (EVENTS). A hint on screen that names it in `dismiss` ends; a hint not yet
## shown that names it counts as learned. `now_ms` < 0 reads the clock.
func note_event(event: StringName, now_ms: float = -1.0) -> void:
	var now := now_ms if now_ms >= 0.0 else _now()
	_events[event] = now
	if not _settled:
		return   # replayed by _learn_all when the burst has settled
	var showing_id := _state.hints.showing()
	for row in _rows:
		if not (row.get("dismiss", []) as Array).has(event):
			continue
		if row["id"] == showing_id:
			_end(now)
		_state.hints.mark_seen(row["id"])


## The first free tick after the burst: the veteran rule, then everything the player already did counts as learned.
func _settle() -> void:
	_settled = true
	var me := _state.self_player
	if _check_veteran:
		if _is_veteran(me):
			_state.hints.mark_all_seen(HintCatalog.ids(_rows))
		else:
			_state.hints.settle()
	_learn_all()


func _is_veteran(me: PlayerModel) -> bool:
	if me.level >= int(TUNING["veteran_level"]):
		return true
	return _state.quest.log.any(func(q): return String(q.get("state", "")) == "Completed")


func _learn_all() -> void:
	for row in _rows:
		for event in row.get("dismiss", []):
			if _events.has(event):
				_state.hints.mark_seen(row["id"])


## The row to show now: the highest priority among those not seen, whose `after` are seen and whose `when` holds.
func _next(now_ms: float, pos: Vector2) -> Dictionary:
	var best := {}
	for row in _rows:
		if _state.hints.is_seen(row["id"]):
			continue
		if not (row.get("after", []) as Array).all(func(id): return _state.hints.is_seen(id)):
			continue
		if not best.is_empty() and HintCatalog.priority_of(row) <= HintCatalog.priority_of(best):
			continue
		if _holds(row["when"], now_ms, pos):
			best = row
	return best


## Whether a row may name `condition` in `when`: a key of CONDITIONS or a station window's `<kind>_open`.
func knows_condition(condition: StringName) -> bool:
	return CONDITIONS.has(condition) or _station_of(condition) != null


## The station whose `<kind>_open` is `condition`, or null.
func _station_of(condition: StringName) -> StationModel:
	for station: StationModel in _state.stations():
		if condition == station.open_condition():
			return station
	return null


func _holds(condition: StringName, now_ms: float, pos: Vector2) -> bool:
	var station := _station_of(condition)
	if station != null:   # an NPC window is open
		return station.has_npc()
	if not CONDITIONS.has(condition):
		push_warning("HintDirector: unknown condition %s" % condition)
		return false
	return bool(call(CONDITIONS[condition], now_ms, pos))


func _end(now_ms: float) -> void:
	if _state.hints.showing() == &"":
		return
	_state.hints.end_hint()
	_gap_until = now_ms + float(TUNING["gap_ms"])
	_until = INF


func _now() -> float:
	return float(clock.call())


# --- conditions: method(now_ms, pos) -> bool ----------------------------------------------------------------------------

func _not_moved_yet(_now_ms: float, _pos: Vector2) -> bool:
	return not _events.has(&"moved")


## A quest giver with the gold "!" in reach.
func _quest_giver_near(now_ms: float, pos: Vector2) -> bool:
	var radius := float(TUNING["quest_marker_radius"])
	for npc: NpcModel in _state.world.npcs.values():
		if npc.quest_indicator == "GoldExclamation" and npc.position_at(now_ms, Clock.offset_ms).distance_to(pos) <= radius:
			return true
	return false


func _monster_near(now_ms: float, pos: Vector2) -> bool:
	return TargetPicker.pick(_state.world, pos, now_ms, Clock.offset_ms, {"radius": float(TUNING["monster_radius"])}) != Wire.NO_ID


## A monster is selected and not being attacked yet.
func _hostile_selected(_now_ms: float, _pos: Vector2) -> bool:
	var t := _state.targeting
	return t.has_target() and t.attack_target_id == Wire.NO_ID and TargetPicker.is_valid_hostile(_state.world.npcs.get(t.target_id))


func _loot_near(_now_ms: float, pos: Vector2) -> bool:
	var radius := float(TUNING["loot_radius"])
	for item: GroundItemModel in _state.world.ground_items.values():
		if item.pos.distance_to(pos) <= radius:
			return true
	return false


func _level_up_recent(now_ms: float, _pos: Vector2) -> bool:
	return _recent(&"level_up", now_ms)


## A skill was learned (SkillLearned) lately.
func _skill_learned_recent(now_ms: float, _pos: Vector2) -> bool:
	return _recent(&"skill_learned", now_ms)


func _quest_accepted_recent(now_ms: float, _pos: Vector2) -> bool:
	return _recent(&"quest_accepted", now_ms)


## Some accepted quest is done and waits for its turn-in.
func _quest_ready(_now_ms: float, _pos: Vector2) -> bool:
	return _state.quest.log.any(func(q): return String(q.get("state", "")) == "Active" and bool(q.get("readyToTurnIn", false)))


## The bag holds something that can be worn.
func _equipable_in_bag(_now_ms: float, _pos: Vector2) -> bool:
	return _state.inventory.bag_items().any(func(item): return String(item.get("equipSlot", "")) != "")


## The bag holds something that can be used (a potion).
func _usable_in_bag(_now_ms: float, _pos: Vector2) -> bool:
	return not _state.inventory.usable_items().is_empty()


func _hp_low(_now_ms: float, _pos: Vector2) -> bool:
	var me := _state.self_player
	return me.hp > 0.0 and me.max_hp > 0.0 and me.hp <= me.max_hp * float(TUNING["hp_low_ratio"])


func _recent(event: StringName, now_ms: float) -> bool:
	return _events.has(event) and now_ms - float(_events[event]) <= float(TUNING["event_window_ms"])


# --- the model signals, turned into events --------------------------------------------------------------------------------

func _on_session_reset() -> void:
	_started_ms = -1.0
	_settled = false
	_check_veteran = false
	_events.clear()
	_gap_until = -INF
	_until = INF
	_known_quests.clear()
	_bag_total = 0
	_equipped_total = 0
	_stations_open.clear()


func _watch_player(player: PlayerModel) -> void:
	player.level_up.connect(_on_level_up)


func _on_level_up() -> void:
	note_event(&"level_up")


func _on_skill_learned(_skill: Dictionary) -> void:
	note_event(&"skill_learned")


## ItemUsed went through.
func _on_item_used(_item_name: String) -> void:
	note_event(&"item_used")


func _on_station_opened(station: StationModel) -> void:
	_stations_open[station.kind] = true


func _on_target_changed() -> void:
	var t := _state.targeting
	if t.has_target():
		note_event(&"target_selected")
	if t.attack_target_id != Wire.NO_ID:
		note_event(&"attack_started")


## StationModel.clear also runs for a window that was never open (entering the world, closing everything): only a real close counts.
func _on_station_closed(station: StationModel) -> void:
	if _stations_open.has(station.kind):
		_stations_open.erase(station.kind)
		note_event(station.closed_event())


func _on_dialogue() -> void:
	if _state.quest.has_dialogue():
		note_event(&"quest_dialogue_opened")


## A quest that was not in the log before is a new one. Until the burst has settled the log only builds the baseline.
func _on_quest_log() -> void:
	var fresh := false
	for q in _state.quest.log:
		var id := int(q.get("questId", 0))
		if not _known_quests.has(id):
			_known_quests[id] = true
			fresh = true
	if fresh and _settled:
		note_event(&"quest_accepted")


## What the bag gained, and what got worn, since the last look.
func _on_inventory() -> void:
	var total := 0
	var equipped := 0
	for item in _state.inventory.items:
		total += int(item.get("count", 1))
		if _state.inventory.is_equipped(item):
			equipped += 1
	var gained := total > _bag_total
	var worn := equipped > _equipped_total
	_bag_total = total
	_equipped_total = equipped
	if not _settled:
		return
	if gained:
		note_event(&"item_gained")
	if worn:
		note_event(&"item_equipped")
