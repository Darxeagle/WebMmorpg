// The ground-only part of the parchment look, included by ground_parchment.gdshader and ground_parchment_lite.gdshader after the painted
// ground's include (it reads `wpos` of ground_paint.gdshaderinc) and after parchment_grade.gdshaderinc:
//   * territory fade (parchment_territory.gdshaderinc, included here): the ground's alpha falls to 0 toward the edge of the territory;
//   * the watercolour edge of every zone (below).

#include "res://src/world/shaders/parchment_territory.gdshaderinc"


// --- Watercolour edges ---------------------------------------------------------------------------------------------------------------
// The border of every painted zone is cut like a wet wash on paper instead of a generic soft ramp. What the mesh gives: the
// zone's feather skirt, t = 1 on the zone falling to 0 at the skirt's far side (GroundMeshBuilder), always OUTSIDE the authored polygon. So the
// whole edge is built inside the skirt, from t and world-space noise only (no new geometry, no per-instance data):
//   * the visible boundary sits at t = `cut`, which wanders with a warped noise (a slow undulation, a mid and a fine octave, a different
//     shape for every zone: its seed is a hash of the zone's colour), always inside [bleed, 1 - band] so that the whole edge fits in the skirt;
//   * outside it the colour bleeds into the ground below over `bleed` (alpha 0 .. 1), a soft wet fringe;
//   * just inside it the pigment POOLS: a band `band` wide, darkest at the boundary and fading inward (parchment_wash() of
//     parchment_grade.gdshaderinc: darker, more saturated, granulated and uneven along the line), the classic edge darkening of a watercolour.
// Every zone has its own feather and edge strength (UV.x, see GroundStyle: set on the zone or derived from its colour); the rest of the edge's shape follows from
// the feather: a wide feather bleeds wider and pools in a wider band, a feather under about 8 px is a crisp one-pixel edge with no pooling. The scale formulas are
// mirrored by GroundStyle / ParchmentEdgeModel (a test compares them). Noise is read in world space with the `_sharp` helpers (full detail at every zoom), so nothing moves with the
// camera.

// The granulation of the wash inside (stronger again in the pool), and a gain on every zone's edge strength (tuned against the look of the old per-material
// edges: the noise that shapes the pooled line changed with the procedural noise).
const float PW_GRAIN = 0.9;
const float PW_POOL_GAIN = 1.4;
// The share of the feather that lies OUTSIDE the zone outline (0 = all of it inside, 1 = all outside): the feather straddles the outline, half and half (GroundMeshBuilder.PW_OUT_SHARE mirrors it).
const float PW_OUT_SHARE = 0.5;

// Bleed (outward ramp) and inner ramp in t, the pooled band's width in t, the two smooth swings of the boundary and the domain warp (world px per
// unit of the noise; its low-frequency channel has about 2 .. 5 swings per unit, so these swing over 50 .. 350 px: slower than the skirt is wide, or the
// boundary frays into hairs), the fine octave's period (GroundStyle.fine_period: from the feather), and how far the boundary may wander (the contrast of the noise mix).
const float PW_BLEED = 0.20;
const float PW_INNER = 0.05;
const float PW_BAND = 0.27;
const float PW_UNDULATE_PX = 700.0;
const float PW_SWAY_PX = 260.0;
const float PW_WARP_PX = 40.0;
const float PW_WANDER = 1.5;

// The feather's consequences (mirrored by GroundStyle): how ragged the border is, the fine octave's period, the bleed and band scales.
float pw_ragged(float feather) {
	return clamp((feather - 8.0) / 40.0, 0.0, 1.0);
}

float pw_fine_px(float feather) {
	return clamp(feather * 4.4, 64.0, 420.0) * 1.6;
}

// A hash of the zone's colour (the same for every fragment of the zone: rounded to bytes first, so interpolation noise cannot reach it): the per-zone
// seed in 0..1 that makes no two zones alike. Integer arithmetic only.
float parchment_zone_seed(vec3 vcolor) {
	vec3 b = floor(vcolor * 255.0 + 0.5);
	uint h = uint(b.r) | (uint(b.g) << 8u) | (uint(b.b) << 16u);
	h ^= h >> 16u;
	h *= 2146121005u;
	h ^= h >> 15u;
	h *= 2221713035u;
	h ^= h >> 16u;
	return float(h & 65535u) / 65535.0;
}

// The edge from its noise values: `lo` (slow undulation), `md` (a faster sway) and `hi` (a ragged octave), all 0..1; `t` how deep the fragment is under the zone's outline as a
// share of the feather (0 on the outline, 1 a feather in; ground_depth / feather), `crisp` the one-pixel anti-aliased alpha of the outline itself,
// `feather` / `edge` the zone's style, `seed` the zone's. Returns (alpha, pool, seed, granulation).
// (t = (signed depth + PW_OUT_SHARE x feather) / feather: the feather straddles the outline, see ground_paint.gdshaderinc.)
vec4 parchment_edge_shape(float lo, float md, float hi, float t, float crisp, float feather, float edge, float seed) {
	float n = clamp(0.5 + (0.54 * lo + 0.42 * md + 0.04 * hi - 0.5) * PW_WANDER, 0.0, 1.0);
	float bleed = PW_BLEED * (0.75 + 0.0068 * feather) * (0.8 + 0.4 * seed);
	float band = PW_BAND * (0.9 + 0.003 * feather);
	float cut = mix(bleed + 0.02, 0.99 - band, n);
	float ragged = smoothstep(cut - bleed, cut + PW_INNER, t);
	float u = t - cut;
	// A thin dark line right at the boundary on top of a wide soft inner glow, both fading inward; nothing outside the boundary's fringe.
	float pool = (0.55 * (1.0 - smoothstep(0.0, 0.55 * band, u)) + 0.55 * (1.0 - smoothstep(0.0, band, u))) * smoothstep(-0.06, 0.03, u);
	pool = clamp(pool * edge * PW_POOL_GAIN * (0.7 + 0.6 * seed) * (0.6 + 0.8 * md), 0.0, 1.0);   // uneven along the line, a different strength per zone
	float wash = smoothstep(0.02, 0.3, pw_ragged(feather));          // how much of a watercolour edge the feather earns (28 px: all of it)
	return vec4(mix(crisp, ragged, wash), pool * wash, seed, PW_GRAIN);
}

// PAINT tier: the edge of the fragment with vertex UV `uv` (the style code in x) and vertex colour `color` (rgb the zone's colour, a the zone's ink factor: how much it pools,
// GroundMeshBuilder.ink_of_zones) as (alpha, pool, seed, granulation). `depth` = ground_depth(wpos, edge_span): the SIGNED distance (px) of the fragment to the zone's outline (+ inside),
// `depth_aa` = fwidth(depth), both taken by the caller in uniform control flow. The feather straddles the outline: PW_OUT_SHARE of it out, the rest in; fragments farther out than
// that are transparent, deeper in cost nothing.
vec4 parchment_edge_paint(vec2 uv, vec4 color, float depth, float depth_aa) {
	float seed = parchment_zone_seed(color.rgb);
	float feather = gs_feather(uv.x);
	float crisp = smoothstep(-0.5 * max(depth_aa, 0.05), 0.5 * max(depth_aa, 0.05), depth);
	if (feather <= 0.5) {
		return vec4(crisp, 0.0, seed, PW_GRAIN);
	}
	if (depth >= max((1.0 - PW_OUT_SHARE) * feather, 2.0 * depth_aa)) {
		return vec4(1.0, 0.0, seed, PW_GRAIN);
	}
	if (depth <= -PW_OUT_SHARE * feather) {
		return vec4(0.0, 0.0, seed, PW_GRAIN);
	}
	float t = clamp((depth + PW_OUT_SHARE * feather) / feather, 0.0, 1.0);
	vec2 off = vec2(seed, fract(seed * 7.31)) * 3.7;
	float lo = pn_g_sharp(wpos, PW_UNDULATE_PX, off);
	vec2 wp = wpos + (lo - 0.5) * PW_WARP_PX * vec2(1.0, -0.8);      // domain warp: the faster octaves wander along the slow one
	float md = pn_g_sharp(wp, PW_SWAY_PX, off.yx);
	float hi = pn_r_sharp(wp, pw_fine_px(feather), off);
	vec4 edge = parchment_edge_shape(lo, md, hi, t, crisp, feather, gs_edge(uv.x), seed);
	edge.y *= color.a;
	return edge;
}

// LITE tier: the same edge from two noise reads (no ragged octave, no warp), the ragged octave's role taken by the sway.
vec4 parchment_edge_lite(vec2 uv, vec4 color, float depth, float depth_aa) {
	float seed = parchment_zone_seed(color.rgb);
	float feather = gs_feather(uv.x);
	float crisp = smoothstep(-0.5 * max(depth_aa, 0.05), 0.5 * max(depth_aa, 0.05), depth);
	if (feather <= 0.5) {
		return vec4(crisp, 0.0, seed, PW_GRAIN);
	}
	if (depth >= max((1.0 - PW_OUT_SHARE) * feather, 2.0 * depth_aa)) {
		return vec4(1.0, 0.0, seed, PW_GRAIN);
	}
	if (depth <= -PW_OUT_SHARE * feather) {
		return vec4(0.0, 0.0, seed, PW_GRAIN);
	}
	float t = clamp((depth + PW_OUT_SHARE * feather) / feather, 0.0, 1.0);
	vec2 off = vec2(seed, fract(seed * 7.31)) * 3.7;
	float lo = pn_g_sharp(wpos, PW_UNDULATE_PX, off);
	float md = pn_g_sharp(wpos, PW_SWAY_PX, off.yx);
	vec4 edge = parchment_edge_shape(lo, md, md, t, crisp, feather, gs_edge(uv.x), seed);
	edge.y *= color.a;
	return edge;
}
