class_name WorldClickController
extends RefCounted
## What a mouse click on the world means. Pure decision logic over the game state + commands, so it is unit-testable
## without any scene: WorldInput feeds it what the picker found under the cursor (the entity and the ground point), it
## decides and acts.
##
## Right-click drives movement and select+attack/interact; left-click is select-only (it never starts an auto-attack),
## EXCEPT while a ground-targeted skill is armed, when left confirms the aim at that point and right cancels it.
## Ctrl or Shift on a right-click is a "force" gesture (Shift duplicates Ctrl because browsers/OSes can swallow
## Ctrl+click or start a text-selection drag before the game sees it).

# The per-kind click radii below are the legacy ground-plane hit tests behind resolve_at() / handle_click(), which tests and
# tools use to click "at a world position". In the game WorldPicker resolves the entity from the billboard under the cursor
# and calls handle_click_on directly, so these radii do not shape what a player can click.
const PLAYER_HIT_RADIUS := 20.0   # forgiving click radius, sized to the shared player token
const GROUND_ITEM_HIT_RADIUS := 12.0
const NODE_CANOPY_OFFSET := 10.0  # the legacy resource-node hit circle sits this far above the node's own y

var _state: GameState
var _commands: GameCommands
var _targeting: TargetingController
var _hotbar: HotbarController


func _init(state: GameState, commands: GameCommands, targeting: TargetingController, hotbar: HotbarController) -> void:
	_state = state
	_commands = commands
	_targeting = targeting
	_hotbar = hotbar


## `button` is MOUSE_BUTTON_LEFT / MOUSE_BUTTON_RIGHT; `force` = Ctrl or Shift held. For a click already expressed in
## ground coordinates (tests, tools): the entity under it is found by radius around each model's position.
func handle_click(button: int, world_pos: Vector2, force: bool) -> void:
	handle_click_on(button, resolve_at(world_pos), world_pos, force)


## The click with the thing under the cursor already decided. `hit` is {kind, id} (WorldPicker.Pick.hit(): the nearest
## billboard under the cursor) or {} for none; `ground` is the server position under the cursor, or null when the cursor
## is over the sky / off the map. Moving and aiming need the ground; selecting and interacting only need the hit.
func handle_click_on(button: int, hit: Dictionary, ground: Variant, force: bool) -> void:
	if _hotbar.is_aiming():
		if button == MOUSE_BUTTON_RIGHT:
			_hotbar.cancel_aim()
		elif button == MOUSE_BUTTON_LEFT and ground != null:
			_hotbar.confirm_aim(ground)
		return

	if button == MOUSE_BUTTON_LEFT:
		_left_click(hit)
	elif button == MOUSE_BUTTON_RIGHT:
		_right_click(hit, ground, force)


## A finger tap, the touch twin of a click, with the same inputs as handle_click_on: the first tap on a thing SELECTS it
## (left-click semantics: the selection ring for a monster / NPC / player, the interact ring for loot and resource nodes),
## a tap on what is already selected or ringed ACTS on it (right-click semantics: attack, talk, pick up, gather), and a
## tap on empty ground clears the selection like a left-click there. A tap never walks (so `ground` goes to a right-click
## as null), and while a ground skill is armed it confirms the aim there like a left-click does. The only thing decided
## here is select-or-act ("already selected / ringed?", asked of TargetingState); what a click then MEANS, and which ring
## a kind wears (TargetingState.ring_for_kind), are the click's own rules: every branch ends in handle_click_on.
func handle_tap_on(hit: Dictionary, ground: Variant, force: bool = false) -> void:
	if _hotbar.is_aiming() or hit.is_empty():
		handle_click_on(MOUSE_BUTTON_LEFT, hit, ground, force)
		return

	var kind: StringName = hit.get("kind", &"")
	var id := int(hit.get("id", Wire.NO_ID))
	var t := _state.targeting
	var selected := t.target_id == id and (kind == WorldModel.KIND_NPC or kind == WorldModel.KIND_PLAYER)
	if selected or t.is_ringed(kind, id):
		handle_click_on(MOUSE_BUTTON_RIGHT, hit, null, force)
		return

	handle_click_on(MOUSE_BUTTON_LEFT, hit, null, force)
	# Loot and resource nodes: a left click clears the selection (they are not selectable), the tap then marks the thing.
	if kind == WorldModel.KIND_ITEM or kind == WorldModel.KIND_NODE:
		_targeting.set_interact(TargetingState.ring_for_kind(kind), id)


## The entity under a ground position by the legacy per-kind click radii, in the legacy priority order
## (NPC, player, loot, resource node); {} for none.
func resolve_at(pos: Vector2) -> Dictionary:
	var id := hit_test_npc(pos)
	if id != Wire.NO_ID:
		return {"kind": WorldModel.KIND_NPC, "id": id}
	id = hit_test_player(pos)
	if id != Wire.NO_ID:
		return {"kind": WorldModel.KIND_PLAYER, "id": id}
	id = hit_test_ground_item(pos)
	if id != Wire.NO_ID:
		return {"kind": WorldModel.KIND_ITEM, "id": id}
	id = hit_test_resource_node(pos)
	if id != Wire.NO_ID:
		return {"kind": WorldModel.KIND_NODE, "id": id}
	return {}


# Any NPC (any kind: the target panel is just informational for a Civilian/Merchant) or another player
# becomes the current target; anything else (loot, a resource node, empty ground, the sky) clears it.
func _left_click(hit: Dictionary) -> void:
	var kind: StringName = hit.get("kind", &"")
	if kind == WorldModel.KIND_NPC or kind == WorldModel.KIND_PLAYER:
		_targeting.select_target(int(hit["id"]))
		return
	_targeting.clear_target()


func _right_click(hit: Dictionary, ground: Variant, force: bool) -> void:
	var kind: StringName = hit.get("kind", &"")
	var id := int(hit.get("id", Wire.NO_ID))
	match kind:
		WorldModel.KIND_NPC:
			_right_click_npc(id, force)
		WorldModel.KIND_PLAYER:
			# PvP: Ctrl/Shift+right-click force-attacks another player. A plain right-click still selects and sends
			# AttackStart with force=false; the server silently no-ops it unless that player is already Flagged/PK.
			_targeting.set_target(id, force)
		WorldModel.KIND_ITEM:
			_targeting.clear_target()
			_targeting.set_interact(TargetingState.ring_for_kind(kind), id)
			_commands.pickup_item(id)
		WorldModel.KIND_NODE:
			# Approach-then-channel is entirely server-driven (the walk-up falls out of the ordinary MoveStart/MoveStop
			# packets), so no client-side pathing here.
			_targeting.clear_target()
			_targeting.set_interact(TargetingState.ring_for_kind(kind), id)
			_commands.gather_start(id)
		_:
			# While the joystick steers, a click on bare ground is not a second steering wheel.
			if ground != null and not _state.stick_driving:
				_move_to_ground(ground)


# Plain move: deliberately does NOT clear the combat target/selection (moving away no longer drops whatever is
# selected for skill-casting; only an explicit left-click elsewhere does). It stops any gather channel and clears
# the (unrelated) interact ring (TargetingController.begin_manual_move).
func _move_to_ground(pos: Vector2) -> void:
	_targeting.begin_manual_move()
	_commands.move_to(pos)


func _right_click_npc(npc_id: int, force: bool) -> void:
	var npc: NpcModel = _state.world.npcs.get(npc_id)
	match npc.kind if npc != null else "":
		"Monster":
			_targeting.set_target(npc_id)
		"Merchant", "Civilian", "Guard":
			# Ctrl/Shift overrides the default "talk to it" into a forced attack: it only actually starts a swing
			# server-side for a working NPC or a Guard (a jobless quest-giver ignores it either way). Merchant is
			# folded in because it has no combat AI but isn't quest-load-bearing like a jobless Civilian. The peaceful
			# branch defers to the server's single InteractNpc decision (it also fixes a Merchant that ALSO offers a
			# quest, whose quest used to be unreachable).
			if force:
				_targeting.set_target(npc_id, true)
			else:
				_interact_with_npc(npc_id)
		_:
			pass   # unknown kind: friendly by default, never attackable


func _interact_with_npc(npc_id: int) -> void:
	_targeting.clear_target()
	_targeting.set_interact(TargetingState.ring_for_kind(WorldModel.KIND_NPC), npc_id)
	_commands.interact_npc(npc_id)


# --- hit tests (first match in spawn order wins) ------------------------------------------------------------------

func hit_test_npc(pos: Vector2) -> int:
	var now := Clock.now_ms()
	for id in _state.world.npcs:
		var npc: NpcModel = _state.world.npcs[id]
		# The click area follows this NPC's own EffectiveSize, so a custom-sized sprite gets a matching radius.
		if pos.distance_squared_to(npc.position_at(now, Clock.offset_ms)) <= npc.size * npc.size:
			return id
	return Wire.NO_ID


func hit_test_player(pos: Vector2) -> int:
	var now := Clock.now_ms()
	for id in _state.world.other_players:
		var pm: PlayerModel = _state.world.other_players[id]
		if pos.distance_squared_to(pm.position_at(now, Clock.offset_ms)) <= PLAYER_HIT_RADIUS * PLAYER_HIT_RADIUS:
			return id
	return Wire.NO_ID


func hit_test_ground_item(pos: Vector2) -> int:
	for id in _state.world.ground_items:
		var item: GroundItemModel = _state.world.ground_items[id]
		if pos.distance_squared_to(item.pos) <= GROUND_ITEM_HIT_RADIUS * GROUND_ITEM_HIT_RADIUS:
			return id
	return Wire.NO_ID


func hit_test_resource_node(pos: Vector2) -> int:
	for id in _state.world.resource_nodes:
		var node: ResourceNodeModel = _state.world.resource_nodes[id]
		if pos.distance_squared_to(node.pos - Vector2(0, NODE_CANOPY_OFFSET)) <= node.size * node.size:
			return id
	return Wire.NO_ID
