class_name RingRelax
extends RefCounted
## The look's smoothing of long jagged outlines (the territory rim bands of the shipped maps: 160+ points a ring), a pure function of a ring.


## `ring` smoothed by `passes` relaxation passes (every point moves halfway to the middle of its neighbours): the zigzag teeth of a long, jagged outline melt into a soft wave.
## A ring that would cross itself afterwards (or has fewer than 4 points) comes back as it was.
static func relaxed(ring: PackedVector2Array, passes: int) -> PackedVector2Array:
	if ring.size() < 4 or passes <= 0:
		return ring
	var current := ring
	for pass_index in passes:
		var next := PackedVector2Array()
		var n := current.size()
		for i in n:
			next.append(current[i].lerp((current[(i - 1 + n) % n] + current[(i + 1) % n]) * 0.5, 0.5))
		current = next
	return current if is_simple(current) else ring


## True when no two non-adjacent edges of the closed `ring` cross or touch.
static func is_simple(ring: PackedVector2Array) -> bool:
	var n := ring.size()
	var lo := PackedFloat32Array()
	var hi := PackedFloat32Array()
	for i in n:
		var a := ring[i]
		var b := ring[(i + 1) % n]
		lo.append(minf(a.x, b.x))
		hi.append(maxf(a.x, b.x))
	for i in n:
		for j in range(i + 2, n):
			if i == 0 and j == n - 1:
				continue                                         # adjacent through the closing edge
			if hi[i] < lo[j] or hi[j] < lo[i]:
				continue
			if Geometry2D.segment_intersects_segment(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]) != null:
				return false
	return true
