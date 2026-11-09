class_name ItemUseController
extends RefCounted
## Using a bag item: the quick-use key and (through the same method) anything else that wants "use whatever is usable". The Use
## button and a double-click send a known stack with GameCommands.use_item directly; this adds the choice of WHICH stack. The
## server decides every use (cooldown, full HP, dead): what comes back is ItemUsed / ItemUseRejected (PlayerHandlers).

var _state: GameState
var _commands: GameCommands


func _init(state: GameState, commands: GameCommands) -> void:
	_state = state
	_commands = commands


## Q: the first usable stack (InventoryModel.quick_use_item), or a flash line when the bag holds none. Returns whether a request went out.
func use_first_usable() -> bool:
	var item := _state.inventory.quick_use_item(Clock.server_now_ms())
	if item.is_empty():
		_state.hotbar.flash(ItemUseText.NOTHING_TO_USE)
		return false
	return _commands.use_item(Wire.id(item.get("objectId", 0)))
