shader_type spatial;
// The merged ground (GroundView %GroundMesh): every colour zone of the map in ONE vertex-coloured surface. It writes no
// depth, so coplanar zones overpaint each other in index order (the painter's order the editor authored), and the ground
// markers, shadows and bodies at y = 0 never z-fight with it; the walls (opaque, depth-writing) still clip it. In the
// Compatibility renderer a depth_draw_never material is drawn in the blended pass, so GroundView gives this material the
// lowest tier (RenderBands.GROUND): it draws before everything else there. Colours are written as authored (the
// Compatibility renderer is sRGB end to end); the vertex alpha is always 1.
render_mode unshaded, depth_draw_never, cull_disabled, fog_disabled;

void fragment() {
	ALBEDO = COLOR.rgb;
}
