shader_type spatial;
// Ground tier PAINT of the PARCHMENT map look: the zone's colour with the macro tone and mottle (ground_paint_surface(), ground_paint_body.gdshaderinc), then the
// parchment grade with the watercolour wash of the zone's edge (parchment_edge_paint(), parchment_grade_wash()); its alpha is that edge's, faded out toward the edge
// of the territory (parchment_ground.gdshaderinc). Unshaded, no depth writes, lowest blended tier; the vertex alpha is the zone's ink factor.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled, blend_mix;

#include "res://src/world/shaders/ground_paint_body.gdshaderinc"
#include "res://src/world/shaders/parchment_grade.gdshaderinc"
#include "res://src/world/shaders/parchment_ground.gdshaderinc"

void fragment() {
	float depth = ground_depth(wpos, edge_span) + ground_wobble(UV.x);     // how far under the zone's outline (px); the derivative is taken in uniform control flow, whatever the branches below do
	float depth_aa = fwidth(depth);
	vec3 col = ground_paint_surface(COLOR.rgb);
	vec4 wash = parchment_edge_paint(UV, COLOR, depth, depth_aa);
	ALBEDO = parchment_grade_wash(col, wpos, SCREEN_UV, wash.yzwx);
	float line = ground_line(UV, wash.x, depth);
	ALBEDO = mix(ALBEDO, OUTLINE_COLOR, line);
	float body = max(wash.x, line);
	ALPHA = body * parchment_territory(wpos);
}
