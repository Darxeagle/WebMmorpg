class_name TargetingState
extends RefCounted
## What the local player has selected / is interacting with. Pure state + change signals; the actions that
## also talk to the server (stop attacking, start gathering...) live in TargetingController.

const INTERACT_NONE := &""
const INTERACT_NPC := &"npc"
const INTERACT_ITEM := &"item"
const INTERACT_RESOURCE := &"resource"

## The highlighted selection (gold ring + target panel + the target hotbar skills read). Distinct from
## `attack_target_id`: selecting by left-click never starts an auto-attack.
signal target_changed
## Non-combat counterpart (talk / shop / loot / gather ring), mutually exclusive with the target.
signal interact_changed

const NO_ID := Wire.NO_ID

var target_id: int = NO_ID
## The target we have actually sent AttackStart for; the re-click dedup keys off this, not target_id.
var attack_target_id: int = NO_ID
## Whether the current selection was force-selected (Ctrl/Shift + right-click); remembered so a hotbar skill
## cast against it honors the same force decision without a second modifier gesture.
var target_force := false

var interact_kind: StringName = INTERACT_NONE
var interact_id: int = NO_ID


func has_target() -> bool:
	return target_id != NO_ID


func is_attacking(id: int) -> bool:
	return attack_target_id == id


func set_target(id: int, attacking: bool, force: bool) -> void:
	target_id = id
	attack_target_id = id if attacking else NO_ID
	target_force = force
	target_changed.emit()


## Our own cast stopped (CastInterrupted): the selection survives, but a re-click on the same target must
## be allowed to restart the attack, so the dedup anchor is dropped.
func clear_attack_target() -> void:
	attack_target_id = NO_ID


func clear_target() -> void:
	target_id = NO_ID
	attack_target_id = NO_ID
	target_force = false
	target_changed.emit()


func has_interact() -> bool:
	return interact_kind != INTERACT_NONE


func set_interact(kind: StringName, id: int) -> void:
	interact_kind = kind
	interact_id = id
	interact_changed.emit()


## The interact ring a thing of world kind `kind` (WorldModel.KIND_*) wears while it is acted on rather than selected: an
## NPC, loot or a resource node. INTERACT_NONE for anything else (a player is selected, never ringed).
static func ring_for_kind(kind: StringName) -> StringName:
	match kind:
		WorldModel.KIND_NPC:
			return INTERACT_NPC
		WorldModel.KIND_ITEM:
			return INTERACT_ITEM
		WorldModel.KIND_NODE:
			return INTERACT_RESOURCE
	return INTERACT_NONE


## Whether the interact ring is on this very thing (world kind `kind`, id `id`).
func is_ringed(kind: StringName, id: int) -> bool:
	var ring := ring_for_kind(kind)
	return ring != INTERACT_NONE and interact_kind == ring and interact_id == id


func clear_interact() -> void:
	if interact_kind == INTERACT_NONE and interact_id == NO_ID:
		return
	interact_kind = INTERACT_NONE
	interact_id = NO_ID
	interact_changed.emit()
