shader_type spatial;
// One tile of a BAKED parchment map (BakedMapView, MapBake): the whole static top-down picture of the map rendered offline, so the live cost of the ground, the paper under it, the roofs, the
// marks and the shadows is ONE texture read per pixel and one multiply. The only thing the bake leaves out is the screen frame (the vignette), which belongs to the window, not to the world:
// it is applied here, with the very constants of the live shaders (parchment_frame.gdshaderinc). Unshaded, opaque, no depth, no lights.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled, blend_mix;

uniform sampler2D tile : filter_linear, repeat_disable;

#include "res://src/world/shaders/parchment_frame.gdshaderinc"

void fragment() {
	vec3 col = texture(tile, UV).rgb;
	col = mix(col, col * PG_VIGNETTE_TINT, parchment_frame(SCREEN_UV));
	ALBEDO = clamp(col, 0.0, 1.0);
	ALPHA = 1.0;
}
