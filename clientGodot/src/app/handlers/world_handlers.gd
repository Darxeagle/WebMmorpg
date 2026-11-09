class_name WorldHandlers
extends RefCounted
## Packets that create, move and remove things in the world: players, NPCs, loot, resource nodes, map changes.

var _s: Session


func _init(session: Session) -> void:
	_s = session


func register(router: MessageRouter) -> void:
	router.on("PlayerSpawn", _on_player_spawn)
	router.on("PlayerDespawn", _on_player_despawn)
	router.on("MoveStart", _on_move_start)
	router.on("MoveStop", _on_move_stop)
	router.on("NpcSpawn", _on_npc_spawn)
	router.on("NpcDespawn", _on_npc_despawn)
	router.on("NpcQuestIndicator", _on_npc_quest_indicator)
	router.on("LootSpawn", _on_loot_spawn)
	router.on("LootDespawn", _on_loot_despawn)
	router.on("ResourceNodeSpawn", _on_resource_spawn)
	router.on("ResourceNodeDespawn", _on_resource_despawn)
	router.on("ResourceNodeUpdate", _on_resource_update)
	router.on("MapChanged", _on_map_changed)


func _on_player_spawn(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var id := Wire.id(p.get("objectId", 0))
	var state := _s.state
	var target: PlayerModel
	if id == state.self_player.id:
		target = state.self_player
	else:
		target = state.world.get_or_create_player(id, Wire.text(p, "name"))
	target.apply_spawn(p)


func _on_player_despawn(msg: Dictionary) -> void:
	var id := Wire.id(msg.get("payload", {}).get("objectId", 0))
	_s.state.world.remove_player(id)
	if _s.state.targeting.target_id == id:
		_s.targeting.clear_target()


func _on_move_start(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var mover := _s.state.resolve_mover(Wire.id(p.get("objectId", 0)))
	if mover != null:
		mover.set_move(Wire.vec(p.get("start")), Wire.vec(p.get("dest")), Wire.num(p, "startTime"),
				Wire.num(p, "arrivalTime"), Wire.opt_vec(p.get("finalDest")))


func _on_move_stop(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var mover := _s.state.resolve_mover(Wire.id(p.get("objectId", 0)))
	if mover != null:
		mover.stop_at(Wire.vec(p.get("pos")))


func _on_npc_spawn(msg: Dictionary) -> void:
	_s.state.world.add_npc(NpcModel.from_spawn(msg.get("payload", {})))


func _on_npc_despawn(msg: Dictionary) -> void:
	var id := Wire.id(msg.get("payload", {}).get("objectId", 0))
	_s.state.world.remove_npc(id)
	if _s.state.targeting.target_id == id:
		_s.targeting.clear_target()


## Reactive per-viewer quest icon (quest accepted/turned in/cancelled, or the viewer leveled up). payload.indicator is
## one of the server's QuestIndicator strings or explicit null (clearing a shown icon): assigned straight through.
func _on_npc_quest_indicator(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var npc: NpcModel = _s.state.world.npcs.get(Wire.id(p.get("npcId", 0)))
	if npc != null:
		npc.quest_indicator = Wire.text(p, "indicator")


func _on_loot_spawn(msg: Dictionary) -> void:
	_s.state.world.add_ground_item(GroundItemModel.from_spawn(msg.get("payload", {})))


func _on_loot_despawn(msg: Dictionary) -> void:
	_s.state.world.remove_ground_item(Wire.id(msg.get("payload", {}).get("objectId", 0)))


func _on_resource_spawn(msg: Dictionary) -> void:
	_s.state.world.add_resource_node(ResourceNodeModel.from_spawn(msg.get("payload", {})))


func _on_resource_despawn(msg: Dictionary) -> void:
	_s.state.world.remove_resource_node(Wire.id(msg.get("payload", {}).get("objectId", 0)))


func _on_resource_update(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var node: ResourceNodeModel = _s.state.world.resource_nodes.get(Wire.id(p.get("objectId", 0)))
	if node != null:
		node.set_available(Wire.flag(p, "available", true))


## Deliberately does NOT bulk-clear players/npcs/loot/nodes (unlike entering the world). The server despawns the old
## map's entities and spawns the new map's in whatever order the packets arrive relative to this one. Bulk-clearing
## here used to race those spawn packets and wipe a just-arrived one with nothing left to resend it. Only
## projectiles are cleared: they have no despawn packet, so a stale in-flight shot would keep flying.
func _on_map_changed(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var state := _s.state
	state.world.clear_projectiles()
	_s.targeting.clear_target()
	_s.on_map_changed()

	var map_id := Wire.text(p, "mapId")
	state.current_map_id = map_id
	state.self_player.stop_at(Wire.vec(p.get("pos")))
	_s.load_map(map_id)
