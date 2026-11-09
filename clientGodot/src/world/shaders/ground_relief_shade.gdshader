shader_type spatial;
// The SHADOWS and the HAZE of the zone relief, ONE pass per chunk of the map, read from the height field (ground_height_mask.gdshader, drawn by GroundShading): the height of the topmost zone
// at every pixel, in two textures, `soft_tex` (the wash's soft edge) and `hard_tex` (cut at the visible edge). The quad is drawn after every body of the relief, so it darkens what is already
// painted, and nothing stacks: a pixel gets ONE shadow value (the strongest of its rays) and ONE haze value, and the two are joined by max.
//   SHADOW: a ray from the pixel UP THE LIGHT (SHADOW_DIR mirrored as LIGHT_TO_SHADOW) over `reach_max` px; a point q at distance t that stands `dh` cm higher than the pixel shades it when
//   t < dh x `px_per_cm` (the shadow is as long as the height DIFFERENCE: shorter on a roof than on the ground, and it climbs onto what it falls on), tapering over the last 40 % of that
//   reach; its strength grows with dh (`shadow_full_cm`, `shadow_power`): a low step casts a lighter shadow. Never on the pixel of a higher thing: no self shadow.
//   HAZE: the dark watercolour bleed on the LOWER side of a step, on the visible edge: a disc of taps round the pixel, each higher tap counts with the darkness of its step (step_darkness: the very curve of the shadow) and
//   the size of the bleed shrinks with the step as well (a low step: lighter AND narrower). Haze and shadow of one step are the same darkness.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled, blend_mix;

#include "res://src/world/shaders/parchment_territory.gdshaderinc"
#include "res://src/world/shaders/procedural_noise.gdshaderinc"

uniform float px_per_unit;
uniform sampler2D soft_tex : filter_linear, repeat_disable, hint_default_black;
uniform sampler2D hard_tex : filter_linear, repeat_disable, hint_default_black;
uniform sampler2D ramp_tex : filter_linear, repeat_disable, hint_default_black;
// The world rectangle (x, y, w, h) px the two textures cover (the chunk grown by the margin) and the heights they encode: (the height of value 0 in cm, the range to value 1 in cm).
uniform vec4 height_rect = vec4(0.0, 0.0, 1.0, 1.0);
uniform vec2 height_range = vec2(0.0, 1.0);
// How far (px) a ray looks: the tallest height of the map x px_per_cm.
uniform float reach_max = 30.0;
uniform float px_per_cm = 0.2;
uniform float shadow_full_cm = 400.0;
uniform float shadow_power = 0.6;
// The shadow's colour and darkness: the wall's, mirrored from ObjectZones.SHADOW_COLOR (a test pins them).
uniform vec4 shadow = vec4(0.18, 0.11, 0.04, 0.5);
// Steps smaller than this (cm) are the 8-bit rounding of the height texture, not relief.
const float DEAD_CM = 5.0;
const float TAPER_FROM = 0.6;
const int MAX_TAPS = 256;
const vec2 LIGHT_TO_SHADOW = vec2(0.70710678, 0.70710678);
// The full width of the bleed (px, varied by noise along the edge) and the radius of the disc of taps (HAZE_MAX_PX of GroundShading mirrors it).
const float HAZE_PX = 8.0;
const float HAZE_TAP_PX = 11.0;
const int HAZE_TAPS = 48;

varying vec2 wpos;

void vertex() {
	wpos = VERTEX.xz * px_per_unit;
	pn_foot = px_per_unit / (0.5 * VIEWPORT_SIZE.y * abs(PROJECTION_MATRIX[1][1]));
}

vec2 height_uv(vec2 world_px) {
	return (world_px - height_rect.xy) / height_rect.zw;
}

float soft_height(vec2 world_px) {
	return height_range.x + textureLod(soft_tex, height_uv(world_px), 0.0).r * height_range.y;
}

float ramp_height(vec2 world_px) {
	return height_range.x + textureLod(ramp_tex, height_uv(world_px), 0.0).r * height_range.y;
}

float hard_height(vec2 world_px) {
	return height_range.x + textureLod(hard_tex, height_uv(world_px), 0.0).r * height_range.y;
}

// How dark a step of `dh` cm is (0 .. 1): ONE curve for the shadow and the haze, so the same step is the same darkness in both.
float step_darkness(float dh) {
	return pow(clamp(dh / shadow_full_cm, 0.0, 1.0), shadow_power);
}

void fragment() {
	// the surface the pixel lies on: the HARD field (the visible edge, one pixel a texel), so a pixel just outside a feathered zone is on the ground, not on the foot of its soft ramp (its shadow falls
	// from the whole height)
	float low = hard_height(wpos);
	// the shadow
	float here = low;
	int taps = int(clamp(ceil(reach_max), 4.0, float(MAX_TAPS)));      // a tap a pixel where the longest shadow allows it: a coarser ray shows as steps along the far edge of a long shadow
	float cast = 0.0;
	for (int i = 1; i <= MAX_TAPS; i++) {
		if (i > taps) {
			break;
		}
		float t = reach_max * float(i) / float(taps);
		vec2 up = wpos - LIGHT_TO_SHADOW * t;
		// the height of the thing is its FULL height from the visible edge on (hard field); how much of it the wash covers there (soft field) only softens the shadow
		float top = hard_height(up);
		float dh = top - here - DEAD_CM;
		if (dh > 0.0) {
			float covered = clamp((soft_height(up) - here) / max(top - here, 1.0), 0.0, 1.0);
			float taper = 1.0 - smoothstep(TAPER_FROM, 1.0, t / (dh * px_per_cm));
			cast = max(cast, taper * covered * step_darkness(dh));
		}
	}
	// the haze
	float width = HAZE_PX;
	float got = 0.0;
	float all = 0.0;
	for (int i = 0; i < HAZE_TAPS; i++) {
		float k = float(i) + 0.5;
		float r = HAZE_TAP_PX * sqrt(k / float(HAZE_TAPS));
		float a = k * 2.39996323;
		float step_strength = step_darkness(ramp_height(wpos + vec2(cos(a), sin(a)) * r) - low - DEAD_CM);
		float full = 1.0 - smoothstep(0.7, 1.0, r / width);
		float shrunk = step_strength > 0.0 ? 1.0 - smoothstep(0.7, 1.0, r / (width * step_strength)) : 0.0;
		got += step_strength * shrunk;
		all += full;
	}
	// the high share of the disc is 0.5 on a straight edge at the pixel (0.3 three px off it, 0.13 six px off), so the haze at the edge is the darkness of the step, like the shadow of the same step
	float bleed = clamp(got / max(all, 0.0001) / 0.5, 0.0, 1.0);
	// the shadow and the haze are the SAME stuff (one colour, one darkness): the strength of whichever is stronger, so where one runs into the other there is no step; one grain over both
	float grain = 1.0 - 0.14 * pn_r_sharp(wpos, 28.0, vec2(0.29, 0.83));
	float total = shadow.a * max(cast, bleed) * grain;
	ALBEDO = shadow.rgb;
	ALPHA = total * parchment_territory(wpos);
}
