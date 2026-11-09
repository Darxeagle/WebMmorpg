class_name InventoryModel
extends RefCounted
## Display cache of the server's `Inventory` packet. The server is authoritative; nothing is edited locally.

signal changed
## ItemUsed arrived (the use went through): the name of the item.
signal item_used(item_name: String)

## Each item: { objectId, templateId, name, description, stackable, equipSlot, count, slot, price, itemStats, use }
## `slot` is the EquipSlot name while equipped (such items are not in the bag), "" / absent otherwise.
## `use` is { healHp, healPct, cooldownMs, cooldownGroup } when the item can be used, ABSENT when it cannot (the server's null is
## stripped at the boundary): see use_of / is_usable.
var items: Array = []
## Every equipped item's Stats summed (see StatsFormat).
var stats: Dictionary = {}

## cooldownGroup -> { start: server ms, ms: float }: DISPLAY ONLY (the Use button's countdown); the server decides every use. Started
## by ItemUsed, survives the Inventory resend that follows it, wiped with the session.
var item_cooldowns: Dictionary = {}


## Both halves of an `Inventory` packet in one change notification.
func set_all(new_items: Variant, new_stats: Variant) -> void:
	items = new_items if new_items is Array else []
	stats = new_stats if new_stats is Dictionary else {}
	changed.emit()


func set_items(new_items: Variant) -> void:
	items = new_items if new_items is Array else []
	changed.emit()


func set_stats(new_stats: Variant) -> void:
	stats = new_stats if new_stats is Dictionary else {}
	changed.emit()


func clear() -> void:
	items = []
	stats = {}
	item_cooldowns.clear()
	changed.emit()


func equipped_in_slot(slot: String) -> Dictionary:
	for item in items:
		if String(item.get("slot", "")) == slot:
			return item
	return {}


func is_equipped(item: Dictionary) -> bool:
	return String(item.get("slot", "")) != ""


## Items that sit in the bag (not equipped).
func bag_items() -> Array:
	return items.filter(func(i): return not is_equipped(i))


## The item's use parameters, or {} when it cannot be used (an absent or null `use`).
static func use_of(item: Dictionary) -> Dictionary:
	var use: Variant = item.get("use")
	return use if use is Dictionary else {}


## An item in the bag the player may try to use: it carries use parameters and is not worn.
func is_usable(item: Dictionary) -> bool:
	return not use_of(item).is_empty() and not is_equipped(item)


## The bag stacks that can be used, in bag order.
func usable_items() -> Array:
	return items.filter(func(i): return is_usable(i))


## The stack the quick-use key presses: the first usable one that is not cooling down, else the first usable one (the server then
## answers "cooldown"). {} when the bag holds nothing usable.
func quick_use_item(server_now_ms: float) -> Dictionary:
	var usable := usable_items()
	for item in usable:
		if cooldown_remaining_ms(item, server_now_ms) <= 0.0:
			return item
	return usable[0] if not usable.is_empty() else {}


## ItemUsed: starts the cooldown of the item's group (display only) at `server_start_ms` and announces the use. `changed` stays
## quiet: the Use button reads the countdown every frame, and the Inventory resend follows.
func note_used(item_name: String, group: String, cooldown_ms: float, server_start_ms: float) -> void:
	if group != "" and cooldown_ms > 0.0:
		item_cooldowns[group] = {"start": server_start_ms, "ms": cooldown_ms}
	item_used.emit(item_name)


## Milliseconds left of the cooldown the item's group is under (0 = ready, or the item has no group).
func cooldown_remaining_ms(item: Dictionary, server_now_ms: float) -> float:
	var group := Wire.text(use_of(item), "cooldownGroup")
	if group == "" or not item_cooldowns.has(group):
		return 0.0
	var cd: Dictionary = item_cooldowns[group]
	var left := SkillUiMath.compute_cooldown_remaining(float(cd["start"]), float(cd["ms"]), server_now_ms)
	return float(left.get("remaining_ms", 0.0))
