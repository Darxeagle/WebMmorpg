extends TestCase
## ProceduralNoise: the CPU twin of shaders/procedural_noise.gdshaderinc. The values below come from an independent numpy implementation of the same recipe
## (value-noise octaves from the integer hash, logistic remap); the baked maps and the wash-following forest marks depend on them.

const POINTS := [Vector2(0.0, 0.0), Vector2(0.37, 0.81), Vector2(-1.25, 2.5), Vector2(10.1, -7.7), Vector2(123.456, -98.765), Vector2(-0.5, -0.5)]
const PINNED_G := [0.68089, 0.54417, 0.05893, 0.30135, 0.71259, 0.96048]
const PINNED_R := [0.59476, 0.4881, 0.84357, 0.4341, 0.20006, 0.55465]
const INCLUDE := "res://src/world/shaders/procedural_noise.gdshaderinc"


func test_matches_the_pinned_reference_values() -> void:
	for i in POINTS.size():
		assert_almost(ProceduralNoise.g(POINTS[i]), PINNED_G[i], 0.0005, "g at %s" % POINTS[i])
		assert_almost(ProceduralNoise.r(POINTS[i]), PINNED_R[i], 0.0005, "r at %s" % POINTS[i])


func test_both_channels_are_roughly_uniform_in_0_to_1() -> void:
	for channel in 2:
		var bins := PackedInt32Array([0, 0, 0, 0, 0])
		var n := 4000
		for i in n:
			var uv := Vector2(float(i % 63) * 1.37 - 40.0, float(i / 63) * 1.91 - 60.0)
			var v := ProceduralNoise.g(uv) if channel == 0 else ProceduralNoise.r(uv)
			assert_true(v >= 0.0 and v <= 1.0)
			bins[mini(int(v * 5.0), 4)] += 1
		for b in 5:
			assert_true(bins[b] > n / 5 * 0.7 and bins[b] < n / 5 * 1.3, "channel %d bin %d holds %d of %d" % [channel, b, bins[b], n])


func test_a_coarse_pixel_footprint_smooths_the_noise() -> void:
	# An octave about a pixel across is faded to its mean: the finest ragged octaves drop out and the values pull toward 0.5.
	var spread_sharp := 0.0
	var spread_far := 0.0
	for i in 400:
		var uv := Vector2(float(i) * 0.173, float(i) * 0.311)
		spread_sharp += absf(ProceduralNoise.r(uv) - 0.5)
		spread_far += absf(ProceduralNoise.r(uv, 0.5) - 0.5)
	assert_true(spread_far < spread_sharp * 0.6, "far %.3f vs sharp %.3f" % [spread_far, spread_sharp])


func test_the_constants_match_the_shader_include() -> void:
	var text := FileAccess.get_file_as_string(INCLUDE)
	assert_true(text != "", "include readable")
	assert_true(text.contains("const float PN_G_STD = %s;" % _num(ProceduralNoise.G_STD)))
	assert_true(text.contains("const float PN_R_STD = %s;" % _num(ProceduralNoise.R_STD)))
	assert_true(text.contains("const float PN_REMAP_SCALE = %s;" % _num(ProceduralNoise.REMAP_SCALE)))
	for k in 4:
		var rot: Vector2 = ProceduralNoise.ROT[k]
		assert_true(text.contains("const vec2 PN_ROT%d = vec2(%.6f, %.6f);" % [k, rot.x, rot.y]), "rotation %d" % k)
	for octave: Array in ProceduralNoise.G_OCTAVES:
		assert_true(text.contains("pn_octave(uv, %s," % _num(octave[0])) and text.contains("%du, foot)" % octave[2]), "g octave %s" % [octave])
	for octave: Array in ProceduralNoise.R_OCTAVES:
		assert_true(text.contains("pn_octave(uv, %s," % _num(octave[0])) and text.contains("%du, foot)" % octave[2]), "r octave %s" % [octave])


## A float as the include writes it (`3.0`, `0.2905`, `-0.227202`).
func _num(v: float) -> String:
	var s := str(snappedf(v, 0.0000001))
	return s if s.contains(".") else s + ".0"
