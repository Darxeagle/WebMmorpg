shader_type spatial;
// A circle lying on the ground: optional fill disc, a ring stroke, optional dashes. Drawn procedurally so it is exact at
// any radius, crisp at any camera angle, and needs no texture. One material per marker (no instance uniforms: they are
// broken on 4.7.2 web).
render_mode unshaded, blend_mix, depth_draw_never, cull_disabled, fog_disabled;

#include "res://src/world/shaders/circle.gdshaderinc"

uniform vec4 fill_color : source_color = vec4(0.0);
uniform vec4 stroke_color : source_color = vec4(1.0);
// All in server px, measured from the circle's centre.
uniform float radius_px = 20.0;
uniform float half_size_px = 30.0;
uniform float stroke_px = 2.0;
// Number of dashes around the ring (0 = a solid ring) and the fraction of each dash period that is drawn.
uniform float dash_count = 0.0;
uniform float dash_fill = 0.5556;
// The stroke never gets thinner than this on SCREEN, however foreshortened or far the ring is.
uniform float min_screen_px = 2.0;

void fragment() {
	vec2 p = (UV - 0.5) * 2.0 * half_size_px;
	float d = length(p);
	// World px per screen px at this fragment: the antialiasing width, and the floor for the stroke width.
	float aa = max(fwidth(d), 0.0001);
	float w = max(stroke_px, min_screen_px * aa);
	float dashes = 1.0;
	if (dash_count > 0.5) {
		float turn = atan(p.y, p.x) / 6.2831853 + 0.5;
		dashes = step(fract(turn * dash_count), dash_fill);
	}
	vec4 c = stroked_disc(d, aa, radius_px, w, fill_color, stroke_color, dashes);
	ALBEDO = c.rgb;
	ALPHA = c.a;
}
