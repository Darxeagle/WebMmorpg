// The procedural noise of the parchment look (it replaced a shipped 256x256 noise tile): value-noise octaves from an integer hash, computed per fragment,
// so nothing the look draws depends on an imported texture (the offline bake needs no Godot import of the project) and nothing repeats.
// ProceduralNoise (procedural_noise.gd) is the CPU twin, and a test pins the two together: same hash, same octave table, same remap.
//
//   pnoise_g(uv, foot)  LOW-frequency noise, 0..1 (about 5 .. 13 cells per unit of `uv`): macro tone, tone drift, stains, edge undulation.
//   pnoise_r(uv, foot)  RAGGED noise, 0..1 (about 14 .. 106 cells per unit): fine grain, granulation, the ragged octave of an edge.
// `uv` is a world position divided by the period the caller wants (world px per unit of uv, plus any offset); `foot` is the size of one screen pixel in
// the same unit of uv (fwidth of uv, taken by the caller in uniform control flow, or 0): an octave whose cell is about a pixel is faded to its mean, so
// far-out views show the smoothed noise instead of shimmering sparkles (what mip levels did for the old tile). Both results are rank-uniform in 0..1
// (the shaders threshold them with fixed smoothstep edges): a logistic remap of the octave sum, scaled by its measured standard deviation.
// Everything is a plain function of its arguments: no sampler, no uniform.

// World server px per screen px (one pixel's footprint), constant over a top-down orthographic frame: every shader that uses the helpers below sets it in vertex():
//   pn_foot = px_per_unit / (0.5 * VIEWPORT_SIZE.y * abs(PROJECTION_MATRIX[1][1]));
varying float pn_foot;

const float PN_G_STD = 0.2905;
const float PN_R_STD = 0.388;
const float PN_REMAP_SCALE = 1.6;
// Octave k is rotated by angle 0.5 k + 0.3 (cos, sin below) and offset by (17.3 k, 41.7 k), so the lattice is never aligned with the screen.
const vec2 PN_ROT0 = vec2(0.955336, 0.295520);
const vec2 PN_ROT1 = vec2(0.696707, 0.717356);
const vec2 PN_ROT2 = vec2(0.267499, 0.963558);
const vec2 PN_ROT3 = vec2(-0.227202, 0.973848);

float pn_hash(ivec2 i, uint seed) {
	uint h = uint(i.x) * 374761393u + uint(i.y) * 668265263u + seed * 2246822519u;
	h = (h ^ (h >> 13u)) * 1274126177u;
	h ^= h >> 16u;
	return float(h & 16777215u) / 16777215.0;
}

// One octave: value noise with a quintic fade at `freq` cells per unit, rotated by `rot`, offset by `off`, as value - 0.5 (-0.5 .. 0.5), faded to 0 when a cell is about a pixel.
float pn_octave(vec2 uv, float freq, vec2 rot, float off_k, uint seed, float foot) {
	vec2 p = vec2(uv.x * rot.x - uv.y * rot.y, uv.x * rot.y + uv.y * rot.x) * freq + vec2(17.3, 41.7) * off_k;
	vec2 fl = floor(p);
	vec2 f = p - fl;
	ivec2 i = ivec2(fl);
	vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
	float a = pn_hash(i, seed);
	float b = pn_hash(i + ivec2(1, 0), seed);
	float c = pn_hash(i + ivec2(0, 1), seed);
	float d = pn_hash(i + ivec2(1, 1), seed);
	float v = mix(mix(a, b, u.x), mix(c, d, u.x), u.y) - 0.5;
	return v * (1.0 - smoothstep(0.35, 0.9, foot * freq));
}

float pn_remap(float v, float std_dev) {
	return 1.0 / (1.0 + exp(-PN_REMAP_SCALE * v / std_dev));
}

float pnoise_g(vec2 uv, float foot) {
	float v = pn_octave(uv, 5.25, PN_ROT0, 0.0, 11u, foot)
			+ 0.7 * pn_octave(uv, 7.9, PN_ROT1, 1.0, 12u, foot)
			+ 0.4 * pn_octave(uv, 13.1, PN_ROT2, 2.0, 13u, foot);
	return pn_remap(v, PN_G_STD);
}

float pnoise_r(vec2 uv, float foot) {
	float v = pn_octave(uv, 14.4, PN_ROT0, 0.0, 29u, foot)
			+ 0.9 * pn_octave(uv, 26.4, PN_ROT1, 1.0, 30u, foot)
			+ 0.8 * pn_octave(uv, 52.8, PN_ROT2, 2.0, 31u, foot)
			+ 0.7 * pn_octave(uv, 105.6, PN_ROT3, 3.0, 32u, foot);
	return pn_remap(v, PN_R_STD);
}

// The helpers the shaders call: the noise at world position `world_px` with `period_px` world px per unit of uv, plus the uv offset `off`; pn_foot says how
// coarse a screen pixel is. The `_sharp` ones ignore the pixel (full detail at every zoom): the watercolour edge, which geometry follows on the CPU
// (ParchmentEdgeModel), must be the same picture at every zoom and in the bake.
float pn_g(vec2 world_px, float period_px, vec2 off) {
	return pnoise_g(world_px / period_px + off, pn_foot / period_px);
}

float pn_r(vec2 world_px, float period_px, vec2 off) {
	return pnoise_r(world_px / period_px + off, pn_foot / period_px);
}

// An anisotropic period (paper fibres: a streak).
float pn_r_aniso(vec2 world_px, vec2 period_px, vec2 off) {
	return pnoise_r(world_px / period_px + off, pn_foot / min(period_px.x, period_px.y));
}

float pn_g_sharp(vec2 world_px, float period_px, vec2 off) {
	return pnoise_g(world_px / period_px + off, 0.0);
}

float pn_r_sharp(vec2 world_px, float period_px, vec2 off) {
	return pnoise_r(world_px / period_px + off, 0.0);
}
