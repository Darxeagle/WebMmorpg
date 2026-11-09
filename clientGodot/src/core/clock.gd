extends Node
## Client wall clock plus the server-clock offset learned from AuthResult/Pong.
##
## Every timestamp the server sends (MoveStart.startTime, CastStarted.castEnd, BuffApplied.expiresAt...)
## is epoch milliseconds on the SERVER clock; all the timer math in src/logic compares against
## server_now_ms(), exactly like the web client's `Date.now() + net.serverOffset`.
## (Autoload: no class_name on purpose, the autoload name is the global identifier.)

var offset_ms: float = 0.0


func now_ms() -> float:
	return Time.get_unix_time_from_system() * 1000.0


func server_now_ms() -> float:
	return now_ms() + offset_ms


## server_time_ms - client now = how far the server clock runs ahead of ours.
func sync_to_server(server_time_ms: float) -> void:
	offset_ms = server_time_ms - now_ms()
