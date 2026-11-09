shader_type spatial;
// One token = one quad (BillboardBody): the tinted halo blob UNDER the sprite, composited here in one blended draw, or a
// procedural fallback disc. The quad is parallel to the view plane with its origin at the entity's feet (the node
// origin), sized in server px so one texel is one screen px at the camera's follow depth; the camera is orthographic and straight down, so the
// quad stays the horizontal picture-plane through the feet and its draw order is the body's sorting_offset (billboard_body.gd). Uniforms are per view (one ShaderMaterial each: no instance uniforms, they
// are broken on 4.7.2 web). What each uniform means is listed in billboard_body.gd.
render_mode unshaded, blend_mix, depth_draw_never, cull_disabled, fog_disabled;

#include "res://src/world/shaders/circle.gdshaderinc"

// Picture mode.
uniform sampler2D body_tex : source_color, filter_linear_mipmap, repeat_disable;
uniform sampler2D halo_tex : source_color, filter_linear_mipmap, repeat_disable;
uniform vec4 halo_color : source_color = vec4(1.0);
uniform float halo_on = 0.0;
uniform float flip_h = 0.0;
uniform vec4 body_uv_rect = vec4(0.0, 0.0, 1.0, 1.0);
// Atlas cell of body_tex to draw, (u0, v0, du, dv): an animated sprite set. The identity is the whole texture (a plain sprite).
uniform vec4 body_cell = vec4(0.0, 0.0, 1.0, 1.0);
// Quad geometry, in server px.
uniform vec2 quad_px = vec2(1.0, 1.0);
uniform float below_px = 0.0;
uniform float lift_px = 0.0;
// Rocking: the picture tilts about the feet in the view plane by this angle (radians, positive leans toward screen right).
uniform float sway_rad = 0.0;
uniform float px_to_unit = 0.01;
// The NPC's own look (SpriteLook): (brightness, contrast, cos hue, sin hue) and 1 when any of it is not neutral (the grade is skipped otherwise).
uniform vec4 look_grade = vec4(1.0, 1.0, 1.0, 0.0);
uniform float look_on = 0.0;
// Disc mode.
uniform float disc_mode = 0.0;
uniform float disc_radius_px = 10.0;
uniform vec4 disc_fill : source_color = vec4(1.0);
uniform vec4 disc_stroke : source_color = vec4(0.0, 0.0, 0.0, 1.0);
uniform float disc_stroke_px = 1.5;

// --- Token style (TokenStyle, billboard_body.gd). Every default below is "today's token": the extra work is skipped (uniform branches) and the
// output is bit-identical. One ShaderMaterial per body carries the same numbers in all bodies: no instance uniforms, no second shader variant.
// Where the halo sits inside the quad, (u0, v0, du, dv) in quad UV: the identity = the halo fills the quad (the quad is then padded for the ink).
uniform vec4 halo_uv_rect = vec4(0.0, 0.0, 1.0, 1.0);
// (sprite desaturation, fade toward the paper + sepia, halo mute (same grade, hue kept), paper grain depth).
uniform vec4 tok_grade = vec4(0.0);
// Ink outline: colour (a = strength), width in SCREEN px (0 = off), 1 = round sprite + halo together, 0 = round the sprite only.
uniform vec4 tok_ink : source_color = vec4(0.165, 0.102, 0.039, 1.0);
uniform float tok_ink_px = 0.0;
uniform float tok_ink_halo = 1.0;
// Texture LOD bias of the sprite fetch (negative = sharper) and the sprite's scale around the feet.
uniform float tok_lod_bias = 0.0;
uniform float tok_scale = 1.0;
// The sprite's own ground shadow: (ground x, ground y per px of height, strength (0 = off), spacing of the alpha taps in sprite px) and its colour.
uniform vec4 tok_shadow = vec4(0.0);
uniform vec4 tok_shadow_color : source_color = vec4(0.18, 0.11, 0.04, 1.0);
// A player's halo ring on a sprite that has no halo texture: (colour rgb, width in SCREEN px; 0 = off). The ring is the sprite's alpha dilated by that
// width and then goes through the very same halo / ink path as a baked halo. tok_halo_keep = 1 leaves the halo colour ungraded (a light grey stays light).
uniform vec4 tok_vhalo = vec4(0.933, 0.933, 0.933, 0.0);
uniform float tok_halo_keep = 0.0;

// The server-px position of the fragment (screen-up = -y, the strict top-down view), for the paper grain.
#include "res://src/world/shaders/procedural_noise.gdshaderinc"

varying vec2 wpos;

void vertex() {
	// This corner in px from the feet, x right, y UP (UV (0,0) is the picture's top-left corner), tilted about the feet by
	// sway_rad; a lifted picture (a shot in flight, a walking hop) rises by lift_px while the origin stays on the ground.
	vec2 local_px = vec2((UV.x - 0.5) * quad_px.x, (1.0 - UV.y) * quad_px.y - below_px) * (disc_mode > 0.5 ? 1.0 : tok_scale);
	wpos = MODEL_MATRIX[3].xz / px_to_unit + vec2(local_px.x, -local_px.y);
	pn_foot = 1.0 / (px_to_unit * 0.5 * VIEWPORT_SIZE.y * abs(PROJECTION_MATRIX[1][1]));
	float sway_c = cos(sway_rad);
	float sway_s = sin(sway_rad);
	local_px = vec2(local_px.x * sway_c + local_px.y * sway_s, -local_px.x * sway_s + local_px.y * sway_c);
	local_px.y += lift_px;
	// View-parallel: offset the feet's view-space position along the view's own right/up axes.
	vec3 feet = (VIEW_MATRIX * vec4(MODEL_MATRIX[3].xyz, 1.0)).xyz;
	vec3 p = feet + vec3(local_px * px_to_unit, 0.0);
	POSITION = PROJECTION_MATRIX * vec4(p, 1.0);
}

// The sprite's own alpha at quad UV `uv` (0 outside the sprite's rect inside the quad).
float body_alpha_at(vec2 uv) {
	vec2 body_uv = (uv - body_uv_rect.xy) / max(body_uv_rect.zw, vec2(0.0001));
	vec2 inside = step(vec2(0.0), body_uv) * step(body_uv, vec2(1.0));
	return texture(body_tex, body_cell.xy + body_uv * body_cell.zw, tok_lod_bias).a * inside.x * inside.y;
}

// The halo blob's alpha at quad UV `uv` (0 outside its rect).
float halo_alpha_at(vec2 uv) {
	vec2 halo_uv = (uv - halo_uv_rect.xy) / max(halo_uv_rect.zw, vec2(0.0001));
	vec2 inside = step(vec2(0.0), halo_uv) * step(halo_uv, vec2(1.0));
	return texture(halo_tex, halo_uv).a * inside.x * inside.y;
}

// The silhouette the ink follows: sprite + halo (the halo covers the sprite), or the sprite alone.
float ink_silhouette(vec2 uv) {
	if (tok_ink_halo > 0.5 && halo_on > 0.5) {
		return halo_alpha_at(uv) * halo_color.a;
	}
	return body_alpha_at(uv);
}

// An NPC's own look on a colour: hue rotated about the grey axis, brightness as a multiplier, contrast around a mid grey (0.21 linear = 0.5 as drawn).
const vec3 LOOK_AXIS = vec3(0.57735027);
const float LOOK_MID = 0.21;
vec3 look_rgb(vec3 c) {
	vec3 rot = c * look_grade.z + cross(LOOK_AXIS, c) * look_grade.w + LOOK_AXIS * dot(LOOK_AXIS, c) * (1.0 - look_grade.z);
	rot *= look_grade.x;
	return clamp((rot - LOOK_MID) * look_grade.y + LOOK_MID, 0.0, 1.0);
}

// The parchment grade of the ground, lighter: pull toward luminance, a warm sepia multiply, a fade toward the paper colour.
const vec3 TOK_PAPER = vec3(0.86, 0.70, 0.43);
const vec3 TOK_SEPIA = vec3(1.02, 1.01, 0.80);
const float TOK_GRAIN_PX = 14.0;
vec3 tok_grade_rgb(vec3 c, float desat, float fade, float grain) {
	float lum = dot(c, vec3(0.299, 0.587, 0.114));
	c = mix(c, vec3(lum), desat);
	c = mix(c, c * TOK_SEPIA, min(fade * 4.0, 1.0));
	c = mix(c, TOK_PAPER * (0.55 + 0.6 * lum), fade);
	if (grain > 0.0) {
		c *= 1.0 + grain * (2.0 * pn_r(wpos, TOK_GRAIN_PX, vec2(0.0)) - 1.0);
	}
	return c;
}

// The sprite's alpha at quad UV `uv` from mip level `lod` (a fixed, blurrier level: the shadow is soft).
float body_alpha_lod(vec2 uv, float lod) {
	vec2 body_uv = (uv - body_uv_rect.xy) / max(body_uv_rect.zw, vec2(0.0001));
	vec2 inside = step(vec2(0.0), body_uv) * step(body_uv, vec2(1.0));
	return textureLod(body_tex, body_cell.xy + body_uv * body_cell.zw, lod).a * inside.x * inside.y;
}

// The sprite's alpha seen as a shadow at ground point `g` (px from the feet: x right, y DOWN): the sprite row `h` px above the feet lands
// tok_shadow.xy * h px from the feet, so the ground point inverts that: h = g.y / tok_shadow.y, and x is sheared back by tok_shadow.x * h.
// Read from mip level 2 (a soft silhouette: the figure is minified 4x before it is squashed 5x).
float sprite_shadow_tap(vec2 g) {
	float h = g.y / max(tok_shadow.y, 0.001);
	float uq = (g.x - tok_shadow.x * h) / quad_px.x + 0.5;
	float vq = 1.0 - (h + below_px) / quad_px.y;
	return h > 0.0 ? body_alpha_lod(vec2(mix(uq, 1.0 - uq, flip_h), vq), 2.0) : 0.0;
}

// How much shadow the fragment at foot-relative px `qp` (x right, y UP) holds. Five taps (a plus of arm tok_shadow.w ground px) make the edges soft; the strength is
// densest at the feet and thins to a quarter at the tip, and it fades to nothing over the last SHADOW_EDGE_PX before the quad's border (no hard edge).
const float SHADOW_EDGE_PX = 6.0;
float sprite_shadow_at(vec2 qp) {
	float fig_h = max(body_uv_rect.w * quad_px.y, 1.0);
	float h = -qp.y / max(tok_shadow.y, 0.001);
	if (qp.y >= 0.0 || h > fig_h + 2.0 * tok_shadow.w / max(tok_shadow.y, 0.001)) {
		return 0.0;
	}
	vec2 g = vec2(qp.x, -qp.y);
	float a = 0.36 * sprite_shadow_tap(g);
	a += 0.16 * (sprite_shadow_tap(g + vec2(tok_shadow.w, 0.0)) + sprite_shadow_tap(g - vec2(tok_shadow.w, 0.0))
			+ sprite_shadow_tap(g + vec2(0.0, tok_shadow.w)) + sprite_shadow_tap(g - vec2(0.0, tok_shadow.w)));
	float edge = min(0.5 * quad_px.x - abs(qp.x), qp.y + below_px);
	float along = clamp(h / fig_h, 0.0, 1.0);
	return a * tok_shadow.z * (1.0 - 0.75 * along) * smoothstep(0.0, SHADOW_EDGE_PX, edge);
}

// Eight directions of the ink's taps.
const vec2 INK_DIRS[8] = vec2[8](vec2(1.0, 0.0), vec2(0.7071, 0.7071), vec2(0.0, 1.0), vec2(-0.7071, 0.7071),
		vec2(-1.0, 0.0), vec2(-0.7071, -0.7071), vec2(0.0, -1.0), vec2(0.7071, -0.7071));

void fragment() {
	// Picture: the sprite over its halo. The quad is bigger than the sprite, so outside the sprite's rect the sprite is
	// transparent (the texture edge would otherwise be clamped outward). Flipping mirrors both around the quad's centre.
	vec2 uv = vec2(mix(UV.x, 1.0 - UV.x, flip_h), UV.y);
	vec2 body_uv = (uv - body_uv_rect.xy) / max(body_uv_rect.zw, vec2(0.0001));
	vec4 body = texture(body_tex, body_cell.xy + body_uv * body_cell.zw, tok_lod_bias);
	vec2 inside = step(vec2(0.0), body_uv) * step(body_uv, vec2(1.0));
	float body_a = body.a * inside.x * inside.y;
	vec2 halo_uv = (uv - halo_uv_rect.xy) / max(halo_uv_rect.zw, vec2(0.0001));
	vec2 halo_inside = step(vec2(0.0), halo_uv) * step(halo_uv, vec2(1.0));
	vec4 halo = texture(halo_tex, halo_uv);
	halo.a *= halo_inside.x * halo_inside.y;
	float halo_cov = halo.a * halo_color.a * halo_on;
	vec3 halo_rgb = halo.rgb * halo_color.rgb;
	bool virtual_halo = tok_vhalo.a > 0.0 && halo_on < 0.5 && disc_mode < 0.5;
	if (virtual_halo) {
		// A halo-less sprite (a cell): the ring is its alpha dilated by tok_vhalo.a screen px, 16 taps (two rings), in the style's ring colour.
		vec2 ring_reach = vec2(fwidth(UV.x), fwidth(UV.y)) * tok_vhalo.a;
		float near_ring = 0.0;
		float far_ring = 0.0;
		for (int i = 0; i < 8; i++) {
			near_ring = max(near_ring, body_alpha_at(uv + INK_DIRS[i] * ring_reach * 0.5));
			far_ring = max(far_ring, body_alpha_at(uv + INK_DIRS[i] * ring_reach));
		}
		halo_cov = max(near_ring, far_ring * 0.85);
		halo_rgb = tok_vhalo.rgb;
	}
	float halo_a = halo_cov * (1.0 - body_a);
	float pic_a = body_a + halo_a;
	vec3 body_rgb = look_on > 0.5 ? look_rgb(body.rgb) : body.rgb;
	if (tok_grade.x + tok_grade.y + tok_grade.z + tok_grade.w > 0.0) {
		body_rgb = tok_grade_rgb(body_rgb, tok_grade.x, tok_grade.y, tok_grade.w);
		if (tok_halo_keep < 0.5) {
			halo_rgb = tok_grade_rgb(halo_rgb, tok_grade.z, tok_grade.y * 0.5, 0.0);
		}
	}
	vec3 pic_rgb = (body_rgb * body_a + halo_rgb * halo_a) / max(pic_a, 0.0001);
	if (tok_ink_px > 0.0) {
		// Ink: the largest silhouette alpha among eight taps `tok_ink_px` screen px away, where the centre is empty. Composited UNDER the
		// sprite and OVER the halo (so a sprite-only line sits between them); a line round sprite + halo falls outside the halo anyway.
		// A virtual halo's line sits outside that ring: the taps reach the ring's width plus the line's, and "inside" is the ring's own coverage.
		vec2 reach = vec2(fwidth(UV.x), fwidth(UV.y)) * (tok_ink_px + (virtual_halo ? tok_vhalo.a : 0.0));
		float ring = 0.0;
		for (int i = 0; i < 8; i++) {
			ring = max(ring, ink_silhouette(uv + INK_DIRS[i] * reach));
		}
		float ink_a = tok_ink.a * clamp(ring - (virtual_halo ? halo_cov : ink_silhouette(uv)), 0.0, 1.0);
		float halo_raw = halo_cov;
		float under_a = ink_a + halo_raw * (1.0 - ink_a);
		vec3 under_rgb = (tok_ink.rgb * ink_a + halo_rgb * halo_raw * (1.0 - ink_a)) / max(under_a, 0.0001);
		pic_a = body_a + under_a * (1.0 - body_a);
		pic_rgb = (body_rgb * body_a + under_rgb * under_a * (1.0 - body_a)) / max(pic_a, 0.0001);
	}
	if (tok_shadow.z > 0.0 && disc_mode < 0.5) {
		// The token's own shadow, UNDER everything else of the token (sprite, ink, halo): drawn where nothing is.
		vec2 qp = vec2((UV.x - 0.5) * quad_px.x, (1.0 - UV.y) * quad_px.y - below_px);
		float shadow_a = sprite_shadow_at(qp) * (1.0 - pic_a);
		float out_a = pic_a + shadow_a;
		pic_rgb = (pic_rgb * pic_a + tok_shadow_color.rgb * shadow_a) / max(out_a, 0.0001);
		pic_a = out_a;
	}

	// Disc: centred in its quad (disc_radius_px above the feet), filled, with an antialiased stroke on its edge.
	float d = length((UV - 0.5) * quad_px);
	float aa = max(fwidth(d), 0.0001);
	vec4 disc = stroked_disc(d, aa, disc_radius_px, max(disc_stroke_px, aa), disc_fill, disc_stroke, 1.0);

	if (disc_mode > 0.5) {
		ALBEDO = disc.rgb;
		ALPHA = disc.a;
	} else {
		ALBEDO = pic_rgb;
		ALPHA = pic_a;
	}
}
