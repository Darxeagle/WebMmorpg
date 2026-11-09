class_name WorldModel
extends RefCounted
## Everything in view of the local player: other players, NPCs, loot, resource nodes, in-flight shots, the
## per-actor buff rows and the active map. The world view (src/world) listens to the signals below and
## spawns/frees one node per entity, so nothing here knows about rendering.

const KIND_PLAYER := &"player"
const KIND_NPC := &"npc"
const KIND_ITEM := &"item"
const KIND_NODE := &"node"
const KIND_PROJECTILE := &"projectile"
const KIND_SKILLSHOT := &"skillshot"

signal entity_added(kind: StringName, model: Object)
signal entity_removed(kind: StringName, id: int)
signal entities_cleared
signal map_changed(map: MapModel)
## Server-confirmed ground AoE decal: { x, y, radius, expiresAt }.
signal ground_indicator_added(data: Dictionary)
## Skill impact flash: { x, y, radius, color: Color, expiresAt, durationMs }.
signal effect_burst_added(data: Dictionary)

var other_players: Dictionary = {}   # id -> PlayerModel
var npcs: Dictionary = {}            # id -> NpcModel
var ground_items: Dictionary = {}    # id -> GroundItemModel
var resource_nodes: Dictionary = {}  # id -> ResourceNodeModel
var projectiles: Dictionary = {}     # id -> ProjectileModel
var skillshots: Dictionary = {}      # id -> SkillshotModel
## actorId -> BuffModel. Separate from GameState.buffs (the local player's own bar); feeds the target panel.
var actor_buffs: Dictionary = {}
var map: MapModel = null


# --- spawn / despawn --------------------------------------------------------------------------------------

func add_npc(npc: NpcModel) -> void:
	npcs[npc.id] = npc
	entity_added.emit(KIND_NPC, npc)


func remove_npc(id: int) -> void:
	if npcs.erase(id):
		entity_removed.emit(KIND_NPC, id)
	actor_buffs.erase(id)


func get_or_create_player(id: int, name: String = "") -> PlayerModel:
	var pm: PlayerModel = other_players.get(id)
	if pm == null:
		pm = PlayerModel.new(id, name)
		other_players[id] = pm
		entity_added.emit(KIND_PLAYER, pm)
	if name != "":
		pm.name = name
	return pm


func remove_player(id: int) -> void:
	if other_players.erase(id):
		entity_removed.emit(KIND_PLAYER, id)
	actor_buffs.erase(id)


func add_ground_item(item: GroundItemModel) -> void:
	ground_items[item.id] = item
	entity_added.emit(KIND_ITEM, item)


func remove_ground_item(id: int) -> void:
	if ground_items.erase(id):
		entity_removed.emit(KIND_ITEM, id)


func add_resource_node(node: ResourceNodeModel) -> void:
	resource_nodes[node.id] = node
	entity_added.emit(KIND_NODE, node)


func remove_resource_node(id: int) -> void:
	if resource_nodes.erase(id):
		entity_removed.emit(KIND_NODE, id)


func add_projectile(p: ProjectileModel) -> void:
	projectiles[p.id] = p
	entity_added.emit(KIND_PROJECTILE, p)


func remove_projectile(id: int) -> void:
	if projectiles.erase(id):
		entity_removed.emit(KIND_PROJECTILE, id)


func add_skillshot(s: SkillshotModel) -> void:
	skillshots[s.id] = s
	entity_added.emit(KIND_SKILLSHOT, s)


func remove_skillshot(id: int) -> void:
	if skillshots.erase(id):
		entity_removed.emit(KIND_SKILLSHOT, id)


## Projectiles have no despawn packet of their own, so a map change drops any in-flight shot from the old map.
func clear_projectiles() -> void:
	for id in projectiles.keys():
		remove_projectile(id)


## Fresh start (entering the world): everything goes, including buffs.
func clear() -> void:
	other_players.clear()
	npcs.clear()
	ground_items.clear()
	resource_nodes.clear()
	projectiles.clear()
	skillshots.clear()
	actor_buffs.clear()
	entities_cleared.emit()


func set_map(new_map: MapModel) -> void:
	map = new_map
	map_changed.emit(new_map)


func add_ground_indicator(x: float, y: float, radius: float, expires_at: float) -> void:
	ground_indicator_added.emit({"x": x, "y": y, "radius": radius, "expiresAt": expires_at})


func add_effect_burst(x: float, y: float, radius: float, color: Color, expires_at: float, duration_ms: float) -> void:
	effect_burst_added.emit({"x": x, "y": y, "radius": radius, "color": color, "expiresAt": expires_at, "durationMs": duration_ms})


# --- buffs ------------------------------------------------------------------------------------------------

## Get-or-create so a view can subscribe to an actor's buff row before its first BuffApplied arrives.
func buffs_for(actor_id: int) -> BuffModel:
	var b: BuffModel = actor_buffs.get(actor_id)
	if b == null:
		b = BuffModel.new()
		actor_buffs[actor_id] = b
	return b
