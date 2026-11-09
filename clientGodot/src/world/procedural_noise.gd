class_name ProceduralNoise
extends RefCounted
## The CPU twin of shaders/procedural_noise.gdshaderinc (read its header): value-noise octaves from an integer hash, remapped to a uniform 0..1. The parchment
## look draws its noise per fragment with the shader's functions; geometry that has to follow the drawn wash (ParchmentEdgeModel) calls these. The two must stay
## the same function: tests/test_procedural_noise.gd pins this file against fixed reference values and against the constants of the include.

const G_STD := 0.2905
const R_STD := 0.388
const REMAP_SCALE := 1.6
## Octave k: rotation angle 0.5 k + 0.3 (cos, sin) and offset (17.3 k, 41.7 k).
const ROT := [Vector2(0.955336, 0.295520), Vector2(0.696707, 0.717356), Vector2(0.267499, 0.963558), Vector2(-0.227202, 0.973848)]
## (cells per unit, weight, seed) of the octaves of each channel.
const G_OCTAVES := [[5.25, 1.0, 11], [7.9, 0.7, 12], [13.1, 0.4, 13]]
const R_OCTAVES := [[14.4, 1.0, 29], [26.4, 0.9, 30], [52.8, 0.8, 31], [105.6, 0.7, 32]]


## The low-frequency noise at `uv` (0..1, rank-uniform); `foot` = the size of a screen pixel in uv units (0 = full detail).
static func g(uv: Vector2, foot: float = 0.0) -> float:
	return _channel(uv, foot, G_OCTAVES, G_STD)


## The ragged noise at `uv` (0..1, rank-uniform).
static func r(uv: Vector2, foot: float = 0.0) -> float:
	return _channel(uv, foot, R_OCTAVES, R_STD)


static func _channel(uv: Vector2, foot: float, octaves: Array, std_dev: float) -> float:
	var v := 0.0
	for k in octaves.size():
		var o: Array = octaves[k]
		v += float(o[1]) * _octave(uv, float(o[0]), ROT[k], float(k), int(o[2]), foot)
	return 1.0 / (1.0 + exp(-REMAP_SCALE * v / std_dev))


static func _hash(ix: int, iy: int, seed: int) -> float:
	var h := (ix * 374761393 + iy * 668265263 + seed * 2246822519) & 0xFFFFFFFF
	h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
	h ^= h >> 16
	return float(h & 0xFFFFFF) / 16777215.0


static func _octave(uv: Vector2, freq: float, rot: Vector2, off_k: float, seed: int, foot: float) -> float:
	var p := Vector2(uv.x * rot.x - uv.y * rot.y, uv.x * rot.y + uv.y * rot.x) * freq + Vector2(17.3, 41.7) * off_k
	var fl := p.floor()
	var f := p - fl
	var ix := int(fl.x)
	var iy := int(fl.y)
	var u := Vector2(_fade(f.x), _fade(f.y))
	var a := _hash(ix, iy, seed)
	var b := _hash(ix + 1, iy, seed)
	var c := _hash(ix, iy + 1, seed)
	var d := _hash(ix + 1, iy + 1, seed)
	var v := lerpf(lerpf(a, b, u.x), lerpf(c, d, u.x), u.y) - 0.5
	return v * (1.0 - smoothstep(0.35, 0.9, foot * freq))


static func _fade(t: float) -> float:
	return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
