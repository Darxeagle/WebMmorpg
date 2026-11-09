class_name SwingMath
extends RefCounted
## Pure timing math behind the two over-head arc timers (channel + cast). Kept free of any drawing code so it
## is plain-data testable. All timestamps are server-clock ms.
##
## Both return the progress 0..1, or -1.0 when there is nothing to draw (the web client returned null).


## A channeled interaction (gather...): single phase, no hit-frame split. `entity` is anything carrying
## channel_start/channel_end (an ActorModel).
static func compute_channel_arc(entity: ActorModel, server_now: float) -> float:
	return _progress(entity.channel_start, entity.channel_end, server_now)


## A skill cast (auto-attack included). Driven by its own pair of fields so a stale, interrupted gather can never
## collide with a fresh cast on the same actor: the two timers expire independently.
static func compute_cast_arc(entity: ActorModel, server_now: float) -> float:
	return _progress(entity.cast_start, entity.cast_end, server_now)


static func _progress(start: float, end: float, server_now: float) -> float:
	if start < 0.0 or end < 0.0 or server_now >= end:
		return -1.0
	var total := end - start
	if total <= 0.0:
		return -1.0
	return clampf((server_now - start) / total, 0.0, 1.0)
