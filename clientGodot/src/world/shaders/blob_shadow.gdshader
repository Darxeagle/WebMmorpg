shader_type spatial;
// The ground shadows of every token, drawn by ONE MultiMeshInstance3D (ShadowBatch): each instance is a flat unit quad on the ground (y = 0)
// scaled to the shadow's size. The per-instance colour carries its numbers; the SAME material draws all three token styles (TokenStyle.Shadow),
// switched by `shadow_mode` (a uniform: no second shader, no extra draw):
//   0 BLOB (today)  a round blob, darkest in the middle and fading out to its rim, black; COLOR.a = strength (0 = no shadow).
//   1 CAST          the same soft ellipse stretched along the light (the instance transform does the stretch and the turn), tinted by `tint`;
//                   COLOR.r = where the feet stand along the long axis (UV.x, 0..1), COLOR.a = strength. The darkest part is at the feet and
//                   it thins toward the tip.
//   2 BASE          a flat ring under the feet: a thin ink line outside, a band in COLOR.rgb (the token's own colour) inside it, and a faint ink wash
//                   in the middle (`tint` is the ink); COLOR.a = overall strength.
render_mode unshaded, blend_mix, depth_draw_never, cull_disabled, fog_disabled;

// Fraction of the radius, from the rim inward, over which the shadow fades out.
uniform float softness = 0.65;
uniform float shadow_mode = 0.0;
uniform vec3 tint : source_color = vec3(0.0);
// CAST: how much of its strength the shadow loses from the feet to the tip. BASE: the rim's width as a fraction of the radius.
uniform float tip_fade = 0.6;
uniform float rim_width = 0.16;

void fragment() {
	float d = length(UV - 0.5) * 2.0;   // 0 at the centre, 1 at the rim
	if (shadow_mode < 0.5) {
		ALBEDO = vec3(0.0);
		ALPHA = COLOR.a * (1.0 - smoothstep(1.0 - softness, 1.0, d));
	} else if (shadow_mode < 1.5) {
		float along = clamp((UV.x - COLOR.r) / max(1.0 - COLOR.r, 0.001), 0.0, 1.0);
		ALBEDO = tint;
		ALPHA = COLOR.a * (1.0 - smoothstep(1.0 - softness, 1.0, d)) * (1.0 - tip_fade * along);
	} else {
		float aa = max(fwidth(d), 0.0001);
		float edge = 1.0 - smoothstep(1.0 - aa, 1.0, d);
		float line_in = 1.0 - 0.09;                                  // the ink line is the outer 9 % of the radius
		float band_in = line_in - rim_width;                         // the coloured band lies just inside it
		float line = smoothstep(line_in - aa, line_in, d);
		float band = smoothstep(band_in - aa, band_in, d) * (1.0 - line);
		float wash = 0.22;
		ALBEDO = mix(mix(tint, COLOR.rgb, band), tint, line);
		ALPHA = edge * COLOR.a * mix(mix(wash, 0.88, band), 0.95, line);
	}
}
