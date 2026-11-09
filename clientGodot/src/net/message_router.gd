class_name MessageRouter
extends RefCounted
## type string -> handler(s). Replaces the web client's 400-line if-chain in AppController._onMessage: each feature
## module (src/app/handlers) registers the packet types it owns and the router just dispatches.

var _routes: Dictionary = {}   # type -> Array[Callable]


## Register `handler(msg: Dictionary)` for a packet type. Several handlers per type are allowed and run in order.
func on(type: String, handler: Callable) -> void:
	if not _routes.has(type):
		_routes[type] = []
	(_routes[type] as Array).append(handler)


## Returns true if at least one handler ran. Unknown types are ignored (forward compatibility with new packets).
func dispatch(msg: Dictionary) -> bool:
	Wire.strip_nulls(msg)   # see Wire.strip_nulls: explicit JSON nulls would crash int()/String() downstream
	var handlers: Array = _routes.get(String(msg.get("type", "")), [])
	for h in handlers:
		(h as Callable).call(msg)
	return not handlers.is_empty()


func has_route(type: String) -> bool:
	return _routes.has(type)
