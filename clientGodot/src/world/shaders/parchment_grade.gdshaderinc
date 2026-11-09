// The parchment colour grade: what makes the ground read as a faded painted paper map. Included by the two parchment ground shaders
// (ground_parchment.gdshader = PAINT tier, ground_parchment_lite.gdshader = LITE) and by the paper underlay (paper_parchment.gdshader),
// AFTER they have declared
// and the includer's vertex() has set `pn_foot` (procedural_noise.gdshaderinc, the procedural noise this grade reads). All the knobs are constants for now.
//
//   * fade: the colour is pulled toward its luminance (a faded, desaturated palette), then given a warm sepia / olive bias, and its
//     range is compressed toward paper (darks lift, brights soften): greens turn olive-sage, dirt tan, stone grey-brown;
//   * paper mottling and haze: the procedural noise at several scales (a coarse blotchy stain, a finer grain, broad brown stains and a
//     haze that lifts the darks toward the paper) modulates the colour;
//   * vignette: SCREEN_UV, so it is a fixed frame round the window and the corners darken to a burnt-paper brown;
//   * paper: the same colours, mottling and vignette with no ground at all (parchment_paper), for the underlay quad.

// --- the ground's grade ---------------------------------------------------------------------------------------------------------
// How much of the original chroma survives (0 = grey, 1 = untouched).
const float PG_KEEP_CHROMA = 0.36;
// The sepia / olive multiplier on the faded colour, and the paper colour the darks are lifted toward.
const vec3 PG_SEPIA = vec3(1.02, 1.01, 0.80);
const vec3 PG_PAPER = vec3(0.86, 0.70, 0.43);
// How far the faded colour is pulled toward the paper colour (0 = not at all).
const float PG_FADE = 0.22;
// Bright colours are pulled down (the faded map has no light tones): above PG_KNEE_START luminance the colour is scaled toward
// PG_TOP_GAIN, fully at PG_KNEE_END.
const float PG_KNEE_START = 0.52;
const float PG_KNEE_END = 0.80;
const float PG_TOP_GAIN = 1.0;
// A gamma on the faded colour: above 1 darkens the mid tones more than the bright ones (the faded map is darker than its raw palette, but its roads stay light).
const float PG_GAMMA = 1.24;
// Paper mottling: world px per tile of the two noise scales, and their +- brightness depth.
const float PG_COARSE_PX = 1500.0;
const float PG_FINE_PX = 330.0;
const float PG_COARSE_DEPTH = 0.08;
const float PG_FINE_DEPTH = 0.035;
// A fine grain (paper fibres and speckle): world px per tile and +- depth.
const float PG_GRAIN_PX = 64.0;
const float PG_GRAIN_DEPTH = 0.05;
// Broad stains: world px per tile, the share of the noise they cover (the noise is uniform in 0..1: from PG_STAIN_LO up), their strength
// and the colour a full stain multiplies.
const float PG_STAIN_PX = 4200.0;
const float PG_STAIN_LO = 0.55;
const float PG_STAIN_HI = 0.95;
const float PG_STAIN_STRENGTH = 0.30;
const vec3 PG_STAIN_TINT = vec3(0.84, 0.81, 0.74);
// Haze: how much the colour is pulled toward the haze colour, modulated by a very broad noise (world px per tile).
const float PG_HAZE_PX = 2900.0;
const float PG_HAZE_AMOUNT = 0.10;
const vec3 PG_HAZE = vec3(0.60, 0.48, 0.28);
// Vignette constants, `frame_gain` and parchment_frame(): parchment_frame.gdshaderinc (shared with the baked map's shader).
#include "res://src/world/shaders/parchment_frame.gdshaderinc"

// --- the paper (the underlay quad, and where the ground has faded out) ----------------------------------------------------------
// The paper's base colour before mottling, the +- depth of its blotches (px per tile / depth for each scale), its fibres (a streak: the
// noise stretched along y) and its grain.
const vec3 PP_BASE = vec3(0.69, 0.61, 0.41);
const float PP_BLOTCH_PX = 3300.0;
const float PP_BLOTCH_DEPTH = 0.08;
const float PP_MOTTLE_PX = 950.0;
const float PP_MOTTLE_DEPTH = 0.03;
const float PP_GRAIN_PX = 140.0;
const float PP_GRAIN_DEPTH = 0.04;
const vec2 PP_FIBRE_PX = vec2(36.0, 520.0);
const float PP_FIBRE_DEPTH = 0.03;

// The tail the graded ground and the bare paper share, so they always read as one sheet: the broad stains, the haze toward the haze colour
// and the vignette frame. `col`: the colour after its own mottling; `world_px` / `screen_uv` as in parchment_grade().
vec3 parchment_finish(vec3 col, vec2 world_px, vec2 screen_uv) {
	float stain = smoothstep(PG_STAIN_LO, PG_STAIN_HI, pn_g(world_px, PG_STAIN_PX, vec2(0.71, 0.09)));
	col = mix(col, col * PG_STAIN_TINT, stain * PG_STAIN_STRENGTH);
	float haze = PG_HAZE_AMOUNT * pn_g(world_px, PG_HAZE_PX, vec2(0.37, 0.88)) * 2.0;
	col = mix(col, PG_HAZE, clamp(haze, 0.0, 0.5));

	col = mix(col, col * PG_VIGNETTE_TINT, parchment_frame(screen_uv));
	return clamp(col, 0.0, 1.0);
}

// The grade up to (and including) the paper mottling, before the shared tail: `col` the painted colour, `world_px` as in parchment_grade().
vec3 parchment_grade_base(vec3 col, vec2 world_px) {
	float lum = dot(col, vec3(0.299, 0.587, 0.114));
	vec3 faded = mix(vec3(lum), col, PG_KEEP_CHROMA) * PG_SEPIA;
	faded = mix(faded, PG_PAPER * (0.55 + 0.6 * lum), PG_FADE);

	faded *= mix(1.0, PG_TOP_GAIN, smoothstep(PG_KNEE_START, PG_KNEE_END, dot(faded, vec3(0.299, 0.587, 0.114))));

	faded = pow(max(faded, vec3(0.0)), vec3(PG_GAMMA));

	float coarse = pn_g(world_px, PG_COARSE_PX, vec2(0.13, 0.41));
	float fine = pn_r(world_px, PG_FINE_PX, vec2(0.62, 0.27));
	float grain = pn_r(world_px, PG_GRAIN_PX, vec2(0.18, 0.53));
	faded *= 1.0 + PG_COARSE_DEPTH * (2.0 * coarse - 1.0) + PG_FINE_DEPTH * (2.0 * fine - 1.0) + PG_GRAIN_DEPTH * (2.0 * grain - 1.0);
	return faded;
}

// `col`: the painted ground colour (sRGB, as the Compatibility renderer shows it); `world_px`: the fragment's server-px position (the `wpos` varying);
// `screen_uv`: SCREEN_UV. Returns the graded colour.
vec3 parchment_grade(vec3 col, vec2 world_px, vec2 screen_uv) {
	return parchment_finish(parchment_grade_base(col, world_px), world_px, screen_uv);
}

// --- watercolour pigment (the ground shaders only; the edge's geometry is in parchment_ground.gdshaderinc) -------------------------------------
// Uneven pigment: a mid-scale mottle (world px per unit of noise, +- depth, the noise's low-frequency channel) and a granulation (the noise's
// ragged channel at a fine scale: pigment settling into the paper's tooth), which gets stronger where the pigment pools.
const float PW_PIGMENT_PX = 560.0;
const float PW_PIGMENT_DEPTH = 0.05;
const float PW_GRANULE_PX = 150.0;
const float PW_GRANULE_DEPTH = 0.05;
// An edge pool: the colour is multiplied toward PW_POOL_MUL (darker, warmer) and its chroma raised by PW_POOL_SAT (more saturated) at pool = 1.
const vec3 PW_POOL_MUL = vec3(0.68, 0.58, 0.45);
const float PW_POOL_SAT = 0.45;

// The wash's own look on the (graded, mottled) colour: `wash` = (pool 0..1, the zone's seed 0..1, granulation strength, unused).
vec3 parchment_wash(vec3 col, vec2 world_px, vec4 wash) {
	vec2 off = vec2(wash.y, fract(wash.y * 5.17)) * 2.9;
	float pigment = pn_g(world_px, PW_PIGMENT_PX, off);
	float granule = pn_r(world_px, PW_GRANULE_PX, off.yx);
	col *= 1.0 + PW_PIGMENT_DEPTH * (0.6 + 0.8 * wash.y) * (2.0 * pigment - 1.0)
			+ wash.z * PW_GRANULE_DEPTH * (1.0 + 2.5 * wash.x) * (2.0 * granule - 1.0);
	float lum = dot(col, vec3(0.299, 0.587, 0.114));
	col = mix(vec3(lum), col, 1.0 + PW_POOL_SAT * wash.x);
	return col * mix(vec3(1.0), PW_POOL_MUL, wash.x);
}

// parchment_grade() for a painted ground fragment: the pigment of its wash (parchment_wash) goes in before the shared tail.
vec3 parchment_grade_wash(vec3 col, vec2 world_px, vec2 screen_uv, vec4 wash) {
	return parchment_finish(parchment_wash(parchment_grade_base(col, world_px), world_px, wash), world_px, screen_uv);
}

// The bare paper at `world_px`: PP_BASE with blotches at two scales, grain, fibres and the grade's stains, haze and vignette.
vec3 parchment_paper(vec2 world_px, vec2 screen_uv) {
	float blotch = pn_g(world_px, PP_BLOTCH_PX, vec2(0.07, 0.73));
	float mottle = pn_g(world_px, PP_MOTTLE_PX, vec2(0.52, 0.19));
	float grain = pn_r(world_px, PP_GRAIN_PX, vec2(0.29, 0.44));
	float fibre = pn_r_aniso(world_px, PP_FIBRE_PX, vec2(0.81, 0.35));
	vec3 col = PP_BASE * (1.0 + PP_BLOTCH_DEPTH * (2.0 * blotch - 1.0) + PP_MOTTLE_DEPTH * (2.0 * mottle - 1.0)
			+ PP_GRAIN_DEPTH * (2.0 * grain - 1.0) + PP_FIBRE_DEPTH * (2.0 * fibre - 1.0));

	return parchment_finish(col, world_px, screen_uv);
}
