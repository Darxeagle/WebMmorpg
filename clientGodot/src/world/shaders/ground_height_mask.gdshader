shader_type spatial;
// The HEIGHT of one raised or sunk piece of ground (zone `height`) as a mask: the zone's own wash alpha after the noise-warped watercolour edge, exactly as the ground shader paints it
// (same edge functions, same world-space noise), carrying the zone's height as its colour (`enc`, 0 .. 1 over the map's height range, GroundShading). GroundView draws the pieces in
// painter's order (low to high) into a world-anchored texture from straight above, so what is left is the HEIGHT FIELD of the relief: the height of the topmost zone at every pixel, with the
// soft edge of the wash (mode 0: the field the shadows are cast from), with the edge cut at the half-alpha contour, the VISIBLE edge (mode 1: the haze's reference for the lower surface), or with
// a smooth RAMP of RAMP_PX px outside the visible edge (mode 2: what the haze's taps read: a binary field would make the sum of taps jump, and the haze band in steps).
// ground_relief_shade.gdshader reads all three. `edge_lite` picks the LITE tier's cheaper edge.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled, blend_mix;

#include "res://src/world/shaders/ground_paint.gdshaderinc"
#include "res://src/world/shaders/parchment_ground.gdshaderinc"

uniform bool edge_lite = false;
uniform int mode = 0;
// The ramp's width (px) outside a crisp zone's polygon (GroundMeshBuilder.RAMP_PX mirrors it: the quads reach this far).
const float RAMP_PX = 3.0;
uniform float enc = 0.0;

void fragment() {
	float depth = ground_depth(wpos, edge_span) + ground_wobble(UV.x);
	float depth_aa = fwidth(depth);
	vec4 wash = edge_lite ? parchment_edge_lite(UV, COLOR, depth, depth_aa) : parchment_edge_paint(UV, COLOR, depth, depth_aa);
	// the SOFT field covers the ink outline too (it lies half outside the polygon: the shadow starts at the line); the HARD one is the wash alone, so the haze starts at the polygon edge, under the line
	float line = ground_line(UV, wash.x, depth);
	float body = max(wash.x, line);
	ALBEDO = vec3(enc);
	float hard = smoothstep(0.42, 0.58, wash.x);
	// a crisp zone (no feather) ramps down over RAMP_PX outside its polygon; a feathered one by its own wash alpha, widened
	float ramp = gs_feather(UV.x) <= 0.5 ? clamp(1.0 + min(depth, 0.0) / RAMP_PX, 0.0, 1.0) : smoothstep(0.3, 0.7, wash.x);
	ALPHA = mode == 0 ? body : (mode == 1 ? hard : ramp);
}
