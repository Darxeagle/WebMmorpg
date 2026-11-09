// The parchment look's screen frame (the vignette): a fixed burnt-paper darkening of the window's corners, computed from SCREEN_UV. Its own include so the
// BAKED map picture (BakedMapView: the whole static map rendered offline into a tile pyramid) can apply the very same frame as ONE live multiply, while the
// offline bake itself renders with `frame_gain` 0 (a frame is a property of the window, not of the world, and would not stitch across tiles).
// Included by parchment_grade.gdshaderinc (the ground and paper shaders) and baked_map.gdshader.

// Vignette: distance from the screen centre (x scaled by the aspect-ish factor below) where it starts and where it is full, its
// strength, and the multiplier the corners reach.
const vec2 PG_VIGNETTE_SCALE = vec2(1.0, 0.8);
const float PG_VIGNETTE_START = 0.18;
const float PG_VIGNETTE_END = 0.72;
const float PG_VIGNETTE_STRENGTH = 0.65;
const vec3 PG_VIGNETTE_TINT = vec3(0.70, 0.60, 0.45);
// 1 = the frame as authored (every live shader), 0 = none (the offline bake).
uniform float frame_gain = 1.0;

// The screen frame: 0 in the middle, up to 1 at the corners, smoothed.
float parchment_frame(vec2 screen_uv) {
	float edge = length((screen_uv - vec2(0.5)) * PG_VIGNETTE_SCALE);
	return smoothstep(PG_VIGNETTE_START, PG_VIGNETTE_END, edge) * PG_VIGNETTE_STRENGTH * frame_gain;
}
