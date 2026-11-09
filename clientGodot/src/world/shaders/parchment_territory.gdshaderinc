// The territory fade of the PARCHMENT look: the ground's alpha (and the footprints' of rocks and cliffs) falls to 0 toward the edge of the
// territory, so the ground melts into the paper underlay (paper_parchment.gdshader) instead of ending in a line. Included by
// parchment_ground.gdshaderinc (the two ground shaders) and footprint_parchment.gdshader; needs nothing else.

// The blurred coverage of the ground (ParchmentPaper.territory_mask, R8) over the world rectangle territory_rect = (x, y, w, h) px:
// 1 deep inside the territory, 0.5 at its edge, 0 far outside. The default (white, a huge rectangle) is "no fade".
uniform sampler2D territory_tex : filter_linear, repeat_disable, hint_default_white;
uniform vec4 territory_rect = vec4(-1000000.0, -1000000.0, 2000000.0, 2000000.0);
// The mask values where the ground's alpha is 0 and 1.
const float PG_FADE_LO = 0.38;
const float PG_FADE_HI = 0.97;


// The ground's alpha factor at server-px position `world_px`: 1 inside, falling to 0 over a few hundred px at the territory's edge.
float parchment_territory(vec2 world_px) {
	float m = texture(territory_tex, (world_px - territory_rect.xy) / territory_rect.zw).r;
	return smoothstep(PG_FADE_LO, PG_FADE_HI, m);
}
