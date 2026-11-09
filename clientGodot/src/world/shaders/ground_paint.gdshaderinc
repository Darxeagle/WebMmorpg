// What the painted-ground shaders share (ground_parchment.gdshader = tier PAINT, ground_parchment_lite.gdshader = tier LITE): the world-position varying
// and the vertex stage. Each shader adds only its render_mode and a fragment().
//
// The mesh (GroundMeshBuilder.build_ground, painted) is ONE QUAD per piece of a zone (its box grown by half the feather: no polygon is triangulated, offset or skirted) and carries per
// vertex COLOR = (the zone's colour, ink), UV = (style code, 1) and UV2 = (first edge, edge count): the span of the zone's piece in the EDGE LIST (`edge_tex`, below). The wash is cut from a
// signed distance field computed here: the signed distance from the fragment to the outline of its piece (ground_depth: + inside, - outside), as t = (depth + feather / 2) / feather:
// the feather straddles the outline, half of it outside (t = 0 half a feather out, 0.5 on the outline, 1 half a feather in). COLOR.rgb is the zone's own colour, as authored: a ground zone is a colour and nothing else (the paint comes from the
// client's procedural noise, procedural_noise.gdshaderinc); COLOR.a is the zone's ink factor (GroundMeshBuilder.ink_of_zones: how much its edge pools); UV.x is the zone's
// STYLE CODE (GroundStyle.code: its feather and its edge strength, decoded below). Everything is sampled in WORLD
// space, so a pattern is fixed to the ground and stays put instead of swimming.
//
// Helpers read the uniforms directly and never take a sampler as an argument (a sampler passed to a function trips the headless shader compile,
// godot issue 124400, and validate_scenes.sh would turn red).

#include "res://src/world/shaders/procedural_noise.gdshaderinc"

// Scene units per server px, inverted: 1 / WorldSpace.SCALE. Always set from there by GroundView, before the ground is shown with these
// shaders, so it has no default of its own.
uniform float px_per_unit;

// Server-px position of the fragment; the mesh carries no transform, so VERTEX is already world space.
varying vec2 wpos;
// The span (first edge, edge count) of the zone's piece in the edge list: constant over a triangle (flat).
varying flat vec2 edge_span;

// The edge list: one texel (RGBA32F) per ring edge, (a.x, a.y, b.x, b.y) in server px, EDGE_TEX_WIDTH texels a row (GroundView builds it from build_ground's `edges`).
uniform sampler2D edge_tex : filter_nearest, repeat_disable;
const int EDGE_TEX_WIDTH = 2048;

// The SIGNED distance (server px) from `p` to the outline of the piece whose edges are `span` = (first, count): positive inside the piece (the depth under its outline), negative
// outside. The nearest edge gives the size, the number of edges a ray to +x crosses (odd = inside; a hole's ring counts too) the sign.
float ground_depth(vec2 p, vec2 span) {
	if (span.y < 0.0) {
		// CIRCLE PRIMITIVES (a negative count): texels (x, y, r, 0); the union of discs has the signed distance max(r - distance to the centre) over its circles (+ inside, - outside)
		int cfirst = int(span.x + 0.5);
		int ccount = int(-span.y + 0.5);
		float deepest = -1.0e6;
		for (int i = 0; i < ccount; i++) {
			int ce = cfirst + i;
			vec4 c = texelFetch(edge_tex, ivec2(ce % EDGE_TEX_WIDTH, ce / EDGE_TEX_WIDTH), 0);
			deepest = max(deepest, c.z - distance(p, c.xy));
		}
		return deepest;
	}
	int first = int(span.x + 0.5);
	int count = int(span.y + 0.5);
	float best = 1.0e12;
	bool inside = false;
	for (int i = 0; i < count; i++) {
		int e = first + i;
		vec4 s = texelFetch(edge_tex, ivec2(e % EDGE_TEX_WIDTH, e / EDGE_TEX_WIDTH), 0);
		vec2 a = s.xy;
		vec2 ab = s.zw - s.xy;
		vec2 pa = p - a;
		float h = clamp(dot(pa, ab) / max(dot(ab, ab), 1.0e-6), 0.0, 1.0);
		vec2 d = pa - ab * h;
		if (dot(d, d) < best) {
			best = dot(d, d);
		}
		vec2 b = s.zw;
		if ((a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x)) {
			inside = !inside;
		}
	}
	return inside ? sqrt(best) : -sqrt(best);
}

// The zone's feather (px) and edge strength of a vertex UV.x (rounded: the interpolated value of three equal floats may be a hair off). GroundStyle mirrors these.
float gs_feather(float uv_x) {
	float c = mod(floor(uv_x + 0.5), 65536.0);
	return floor(c / 256.0);
}

float gs_edge(float uv_x) {
	float c = mod(floor(uv_x + 0.5), 65536.0);
	return (c - floor(c / 256.0) * 256.0) / 100.0;
}

// The zone's WOBBLE (px) rides in UV.x above the style code: floor(code / 65536) quarter pixels.
float gs_wobble(float uv_x) {
	return floor(floor(uv_x + 0.5) / 65536.0) * 0.25;
}

// The zone's WOBBLE as a distance offset (add it to ground_depth): world-space low-frequency noise (waves of about 80 to 380 px) of +-`wobble` px added to the distance, so the outline (the wash edge, the line, the
// haze, the shadow's mask) wanders by hand while the polygon itself is never touched. 0 = no wobble, no noise reads.
float ground_wobble(float uv_x) {
	float amp = gs_wobble(uv_x);
	if (amp <= 0.0) {
		return 0.0;
	}
	float n = 0.7 * pn_g_sharp(wpos, 1000.0, vec2(0.21, 0.67)) + 0.3 * pn_g_sharp(wpos, 520.0, vec2(0.63, 0.19));      // cells of 40 .. 190 px: a smooth waver, no dashes
	return amp * (2.0 * n - 1.0);
}

// UV.y packs two numbers: the INK OUTLINE width (px x 16) and its width variation (eighths, x 257): whole = outline x 16 + 257 x variation x 8.
float uv_outline_px(float uv_y) {
	return mod(floor(uv_y + 0.5), 257.0) / 16.0;
}

float uv_outline_vary(float uv_y) {
	return floor(floor(uv_y + 0.5) / 257.0) / 8.0;
}

// The zone's INK OUTLINE (UV.y: its width in px, 0 = none): a wall's line (FootprintMeshBuilder.STYLES wall `line`: colour, 3 px, alpha 0.92, soft at both edges, its width wandering by about
// +-25 % along its length) but exact to the pixel, and it runs along the zone's VISIBLE edge: the contour where the wash alpha is one half (the edge of the feather, noise-warped like the wash,
// crisp when the feather is 0), its width measured on the screen from the alpha's gradient so it is the same at every zoom, anti-aliased. Returns (the line's alpha); its colour is OUTLINE_COLOR.
const vec3 OUTLINE_COLOR = vec3(0.165, 0.102, 0.039);
const float OUTLINE_ALPHA = 0.92;
const float OUTLINE_VARY_PX = 130.0;
// `alpha` = the wash alpha of the fragment, `alpha_grad` = length(vec2(dFdx(alpha), dFdy(alpha))), taken by the caller in uniform control flow.
float ground_outline(float uv_y, float alpha, float alpha_grad) {
	float width_px = uv_outline_px(uv_y);
	if (width_px <= 0.0) {
		return 0.0;
	}
	float w = width_px * (1.0 + uv_outline_vary(uv_y) * (2.0 * pn_g_sharp(wpos, OUTLINE_VARY_PX, vec2(0.37, 0.71)) - 1.0));
	float half_screen_px = 0.5 * w / max(pn_foot, 0.0001);                    // half the line's width in screen px
	float distance_screen_px = abs(alpha - 0.5) / max(alpha_grad, 0.0001);   // how far (screen px) from the alpha-one-half contour
	return OUTLINE_ALPHA * (1.0 - smoothstep(half_screen_px - 0.5, half_screen_px + 0.5, distance_screen_px));
}

// The same line of a CRISP zone (no feather) from the SIGNED DISTANCE to its outline (`depth`, + inside, the wobble included), which is smooth: the alpha's own contour of a crisp edge is a one pixel
// step, and a line measured on it came out as squares and dashes. Anti-aliased over one screen pixel.
float ground_outline_sdf(float uv_y, float depth) {
	float width_px = uv_outline_px(uv_y);
	if (width_px <= 0.0) {
		return 0.0;
	}
	float w = width_px * (1.0 + uv_outline_vary(uv_y) * (2.0 * pn_g_sharp(wpos, OUTLINE_VARY_PX, vec2(0.37, 0.71)) - 1.0));
	return OUTLINE_ALPHA * clamp((0.5 * w - abs(depth)) / max(pn_foot, 0.0001) + 0.5, 0.0, 1.0);
}

// The outline of a fragment of the zone with vertex UV `uv`: from the distance for a crisp zone, from the wash alpha's contour for a feathered one. Call it in uniform control flow (it takes derivatives).
float ground_line(vec2 uv, float alpha, float depth) {
	float from_alpha = ground_outline(uv.y, alpha, length(vec2(dFdx(alpha), dFdy(alpha))));
	float from_distance = ground_outline_sdf(uv.y, depth);
	return gs_feather(uv.x) <= 0.5 ? from_distance : from_alpha;
}

void vertex() {
	wpos = VERTEX.xz * px_per_unit;
	edge_span = UV2;
	pn_foot = px_per_unit / (0.5 * VIEWPORT_SIZE.y * abs(PROJECTION_MATRIX[1][1]));
}
