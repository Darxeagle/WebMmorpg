// The PAINT tier's fragment colour as a function, used by ground_parchment.gdshader (the painted ground, then the parchment colour grade). The uniforms
// are read directly (no sampler arguments, godot issue 124400). Call it from fragment() in uniform control flow, once.
//
// This file pulls in ground_paint.gdshaderinc (the mesh payload helpers) itself, so a shader includes just this one.

#include "res://src/world/shaders/ground_paint.gdshaderinc"

// Tuning knobs of the look. Nothing sets them at run time (the defaults ARE the values); they stay uniforms because turning them
// into `const` was tried and moves a few pixels by one level (the compiler folds the divisions), which is not worth a refactor.
// World px per unit of the low-frequency noise of the macro tone, and its +- brightness (0.12 = from 0.88x to 1.12x, mean 1).
uniform float tone_noise_px = 5200.0;
uniform float macro_depth = 0.12;
// The ground's own unevenness: a mid-scale mottle (world px per unit of the noise, +- brightness) that stands in for a texture's blotches.
uniform float mottle_noise_px = 800.0;
uniform float mottle_depth = 0.06;


// The colour of a painted fragment of a zone painted `vcolor`, no border: the zone's colour times the macro tone and the mottle. The parchment shaders
// (which cut their own border) use it.
vec3 ground_paint_surface(vec3 vcolor) {
	vec3 col = vcolor;
	col *= 1.0 + macro_depth * (2.0 * pn_g(wpos, tone_noise_px, vec2(0.31, 0.57)) - 1.0);
	col *= 1.0 + mottle_depth * (2.0 * pn_g(wpos, mottle_noise_px, vec2(0.83, 0.16)) - 1.0);
	return col;
}
