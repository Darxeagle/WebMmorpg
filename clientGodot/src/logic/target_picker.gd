class_name TargetPicker
extends RefCounted
## Which monster Auto-attack should fight next. Pure: it reads the world model and the options, nothing else.
##
## Only a Monster that is alive qualifies - never a player (flagged or PK included), never a Civilian / Merchant /
## Guard, never loot or a resource node. Distances use the INTERPOLATED position (ActorModel.position_at),
## not the last packet's, because a walking monster is not where its last packet said.
##
## Order: the current target while it stays valid (no flip-flopping between two monsters at the same distance), then
## the player's own selection, then whoever attacked recently (in the order given), then the nearest.


static func is_valid_hostile(npc: NpcModel) -> bool:
	return npc != null and npc.is_monster() and npc.hp > 0.0


## The id to attack, or Wire.NO_ID when nothing qualifies. `origin` is the player; `now_ms` is client time (it also dates
## the blacklist) and `offset_ms` the server clock offset, exactly what ActorModel.position_at takes. `opts`:
##   radius          float    how far from `origin` a NEW target may be (default: unlimited)
##   current         int      the target being fought now, or Wire.NO_ID
##   current_radius  float    how far from `origin` that one may stray before it stops counting (default: `radius`)
##   selected        int      the player's own selection
##   attackers       Array    ids that attacked us recently, most recent first
##   blacklist       Dictionary  id -> client ms until which it is off limits
static func pick(world: WorldModel, origin: Vector2, now_ms: float, offset_ms: float, opts: Dictionary = {}) -> int:
	var radius: float = opts.get("radius", INF)
	var current_radius: float = opts.get("current_radius", radius)
	var blacklist: Dictionary = opts.get("blacklist", {})

	var current: int = opts.get("current", Wire.NO_ID)
	if qualifies(world, current, origin, current_radius, now_ms, offset_ms, blacklist):
		return current

	var selected: int = opts.get("selected", Wire.NO_ID)
	if qualifies(world, selected, origin, radius, now_ms, offset_ms, blacklist):
		return selected

	for attacker in opts.get("attackers", []):
		if qualifies(world, int(attacker), origin, radius, now_ms, offset_ms, blacklist):
			return int(attacker)

	var best := Wire.NO_ID
	var best_d := INF
	for id in world.npcs:
		if not qualifies(world, id, origin, radius, now_ms, offset_ms, blacklist):
			continue
		var d := origin.distance_squared_to((world.npcs[id] as NpcModel).position_at(now_ms, offset_ms))
		if d < best_d:
			best_d = d
			best = id
	return best


## Whether `id` is a valid, unblocked monster within `radius` of `origin`.
static func qualifies(world: WorldModel, id: int, origin: Vector2, radius: float, now_ms: float, offset_ms: float,
		blacklist: Dictionary = {}) -> bool:
	if id == Wire.NO_ID:
		return false
	var npc: NpcModel = world.npcs.get(id)
	if not is_valid_hostile(npc):
		return false
	if float(blacklist.get(id, -INF)) > now_ms:
		return false
	return origin.distance_to(npc.position_at(now_ms, offset_ms)) <= radius
