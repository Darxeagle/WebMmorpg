class_name RenderBands
extends RefCounted
## render_priority of the world's blended (transparent) materials. Godot draws blended objects ascending by priority, then
## back to front by the distance of each node's origin, so these are the global tiers and the order WITHIN a tier is the
## depth sort. Never use a priority to layer parts of one entity (priority is global: every halo would draw under every
## body on screen); an entity is one quad precisely so it needs no intra-entity ordering.
##
## In the Compatibility renderer a material lands in the blended pass when it uses ALPHA without a scissor threshold, or has depth_draw_never
## (verified in the 4.7.2 source and on gallery shots); `render_priority` orders only WITHIN a pass. So the ground (depth_draw_never: its
## coplanar triangles overpaint each other in index order) is a blended-pass object with the lowest tier: sprites are drawn AFTER the ground,
## and sort among themselves by their feet. The ground can then never cover any part of a sprite, however far its art hangs below the feet point.

## The merged ground mesh: below everything else drawn on the ground.
const GROUND := -30
## Flat circles on the ground: AoE rings, aim reticle, move marker, selection rings.
const GROUND_MARKER := -20
## Blob shadows under entities.
const SHADOW := -10
## Billboards (bodies with their halo); sorted among themselves by the distance of their feet.
const BODY := 0
## Impact flashes: above the bodies.
const FLASH := 10


## A new ShaderMaterial running `shader`, drawn in tier `band`: for a material made in code (GroundView's painted ground tiers).
## A scene-authored material keeps its parameters and goes through own_material instead.
static func new_material(shader: Shader, band: int) -> ShaderMaterial:
	var material := ShaderMaterial.new()
	material.shader = shader
	material.render_priority = band
	return material


## Gives `instance` its own copy of the ShaderMaterial in its material_override, drawn in tier `band`, and returns it. Every
## world mesh shares a shader but carries its own numbers (no instance uniforms: they are broken on 4.7.2 web).
static func own_material(instance: GeometryInstance3D, band: int) -> ShaderMaterial:
	var material := (instance.material_override as ShaderMaterial).duplicate() as ShaderMaterial
	material.render_priority = band
	instance.material_override = material
	return material
