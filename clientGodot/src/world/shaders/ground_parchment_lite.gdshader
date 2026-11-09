shader_type spatial;
// Ground tier LITE of the PARCHMENT map look: the zone's colour as it is, then the parchment grade with the zone's watercolour wash (parchment_edge_lite(),
// parchment_grade_wash(); the cheap edge: two noise reads, no warp). The vertex alpha is the zone's ink factor as in ground_parchment.gdshader.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled, blend_mix;

#include "res://src/world/shaders/ground_paint.gdshaderinc"

#include "res://src/world/shaders/parchment_grade.gdshaderinc"
#include "res://src/world/shaders/parchment_ground.gdshaderinc"

void fragment() {
	float depth = ground_depth(wpos, edge_span) + ground_wobble(UV.x);
	vec4 wash = parchment_edge_lite(UV, COLOR, depth, fwidth(depth));
	ALBEDO = parchment_grade_wash(COLOR.rgb, wpos, SCREEN_UV, wash.yzwx);
	float line = ground_line(UV, wash.x, depth);
	ALBEDO = mix(ALBEDO, OUTLINE_COLOR, line);
	float body = max(wash.x, line);
	ALPHA = body * parchment_territory(wpos);
}
