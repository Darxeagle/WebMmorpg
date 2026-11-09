// A filled disc with a stroked edge, antialiased, for the procedural circles of the world (the ground markers and the
// fallback disc of a token). `d` is the distance from the centre and `aa` the width of one screen pixel in the same
// units (fwidth(d)); `r` the radius, `w` the stroke width centred on the edge; `stroke_mask` (0..1) scales the stroke's
// coverage (1.0 = solid, a dash pattern for dashed rings). Returns straight (not premultiplied) colour, the stroke
// drawn over the fill.
vec4 stroked_disc(float d, float aa, float r, float w, vec4 fill, vec4 stroke, float stroke_mask) {
	float ring = (1.0 - smoothstep(w * 0.5 - aa * 0.5, w * 0.5 + aa * 0.5, abs(d - r))) * stroke_mask;
	float disc = 1.0 - smoothstep(r - aa * 0.5, r + aa * 0.5, d);
	float stroke_a = stroke.a * ring;
	float fill_a = fill.a * disc * (1.0 - stroke_a);
	float a = stroke_a + fill_a;
	return vec4((stroke.rgb * stroke_a + fill.rgb * fill_a) / max(a, 0.0001), a);
}
