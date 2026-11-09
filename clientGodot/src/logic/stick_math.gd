class_name StickMath
extends RefCounted
## Pure math behind the joystick's MoveDir stream: server compass degrees and when to (re)send one.

## A new direction is sent at once when it differs from the last one sent by at least this much.
const TURN_DEG := 6.0
## Hard cap on the send rate (10 Hz): nothing, not even a turn, goes out sooner than this after the last send.
const MIN_GAP_MS := 100.0
## While held, the direction is re-sent at least this often so the server's ~1 s walking leg never runs dry (2.5 Hz).
const KEEPALIVE_MS := 400.0


## The server's compass bearing of a ground direction (server px space, +y down): 0 = +x (east), 90 = +y (south),
## clockwise on screen, exactly what MovementController.Displace takes. Float in [0, 360).
static func compass_degrees(dir: Vector2) -> float:
	return fposmod(rad_to_deg(atan2(dir.y, dir.x)), 360.0)


## The wire value of MoveDir: compass_degrees rounded to a whole degree, 0..359.
static func server_degrees(dir: Vector2) -> int:
	return posmod(int(roundf(compass_degrees(dir))), 360)


## Smallest angle between two bearings, degrees in [0, 180].
static func angle_between_deg(a: float, b: float) -> float:
	var d := fposmod(a - b, 360.0)
	return minf(d, 360.0 - d)


## Whether a held stick should send its direction now. `sent_deg` / `sent_ms` describe the last MoveDir that went out
## (pass -INF for `sent_ms` when none did); `deg` is the direction the thumb points at this moment.
static func should_send(sent_deg: float, deg: float, sent_ms: float, now_ms: float) -> bool:
	var gap := now_ms - sent_ms
	if gap < MIN_GAP_MS:
		return false
	if gap >= KEEPALIVE_MS:
		return true
	return angle_between_deg(sent_deg, deg) >= TURN_DEG
