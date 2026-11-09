shader_type spatial;
// The PARCHMENT look's paper (ParchmentPaper.quad_rect): ONE big quad under the whole ground (RenderBands.GROUND - 1), so no pixel of the view
// is ever a flat colour. The ground fades into it at the edge of the territory (the ground shaders multiply their alpha by the blurred
// territory mask), and it carries the same grade as the ground (parchment_grade.gdshaderinc): world-space blotches at two scales, fibres,
// broad stains, and the screen vignette, so the two read as one sheet of aged paper.
// Unshaded, opaque, no depth writes, no lights, no texture (procedural noise): nothing a weak GPU or the web would mind.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled, blend_mix;

// Scene units -> server px, 1 / WorldSpace.SCALE (the same default as the footprint shader; a test pins it).
uniform float px_per_unit = 100.0;

#include "res://src/world/shaders/procedural_noise.gdshaderinc"
#include "res://src/world/shaders/parchment_grade.gdshaderinc"

varying vec2 wpos;

void vertex() {
	wpos = VERTEX.xz * px_per_unit;
	pn_foot = px_per_unit / (0.5 * VIEWPORT_SIZE.y * abs(PROJECTION_MATRIX[1][1]));
}

void fragment() {
	ALBEDO = parchment_paper(wpos, SCREEN_UV);
	ALPHA = 1.0;
}
