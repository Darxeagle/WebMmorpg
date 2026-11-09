class_name StationModel
extends RefCounted
## The base of every NPC "station" window (merchant, crafting; a stable or a bank would be the next): the NPC it is open with and the
## opened / closed pair. `opened` fires on every server push (the view (re)renders and shows itself); `closed` is fired by clear():
## the window must close. A subclass adds its own payload by overriding _read_payload / _clear_payload and passes its `kind` and
## the wire key of the NPC id to super._init. GameState.stations() lists them, so close_windows, begin_session and the HintDirector
## walk the list instead of naming each window.

signal opened
## Fired by clear(): the window must close.
signal closed

## Names the station: `<kind>_open` is its hint condition, `<kind>_closed` its hint event.
var kind: StringName = &""
var npc_id: int = Wire.NO_ID
var npc_name: String = ""

var _id_key := "npcId"


func _init(station_kind: StringName = &"", id_key: String = "npcId") -> void:
	kind = station_kind
	_id_key = id_key


func has_npc() -> bool:
	return npc_id != Wire.NO_ID


## The hint condition that holds while this window is open.
func open_condition() -> StringName:
	return StringName("%s_open" % kind)


## The hint event for this window closing.
func closed_event() -> StringName:
	return StringName("%s_closed" % kind)


func set_data(p: Dictionary) -> void:
	npc_id = Wire.id(p.get(_id_key, Wire.NO_ID))
	npc_name = String(p.get("npcName", "") if p.get("npcName") != null else "")
	_read_payload(p)
	opened.emit()


func clear() -> void:
	npc_id = Wire.NO_ID
	npc_name = ""
	_clear_payload()
	closed.emit()


## The subclass's own fields from the server push (the NPC id and name are already read).
func _read_payload(_p: Dictionary) -> void:
	pass


func _clear_payload() -> void:
	pass
