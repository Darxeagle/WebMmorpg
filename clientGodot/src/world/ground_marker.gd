class_name GroundMarker
extends MeshInstance3D
## A flat circle on the ground (a filled disc, a ring, optional dashes): the AoE indicators, the aim reticle, the move
## marker, the impact flashes and the selection rings under tokens are all this one prefab with different numbers. Godot's
## Decal node does not exist in the Compatibility renderer, so a procedural quad lying on y = 0 stands in for it.
##
## The marker sits at `position`, which is `WorldSpace.to_3d(center_px)` in its parent's space: parented under the world
## (or a layer at the origin) that is the server position; parented under a token it is relative to the token's feet.

## The quad extends this far past the ring so the antialiased edge and the minimum-width stroke never clip.
const PAD_PX := 6.0
## Stroke width every ground circle of the game uses (selection rings, AoE, reticle, move marker, flashes).
const STROKE_PX := 2.0

## Draw tier (RenderBands.*): ground markers under shadows under bodies; flashes above bodies.
@export var render_band: int = RenderBands.GROUND_MARKER

var _material: ShaderMaterial


func _ready() -> void:
	# Own material per marker, so every marker carries its own numbers (no instance uniforms) while sharing the shader.
	_material = RenderBands.own_material(self, render_band)
	hide_marker()


## Shows a circle of `radius_px` around `center_px`. `fill` / `stroke` are Colors (alpha 0 = absent); `dashes` > 0 draws
## that many dashes around the ring instead of a solid line.
func show_circle(center_px: Vector2, radius_px: float, fill: Color, stroke: Color, stroke_px: float = STROKE_PX, dashes: int = 0) -> void:
	var half := radius_px + stroke_px + PAD_PX
	transform = WorldSpace.flat_disc_transform(center_px, 2.0 * half)
	_material.set_shader_parameter("radius_px", radius_px)
	_material.set_shader_parameter("half_size_px", half)
	_material.set_shader_parameter("stroke_px", stroke_px)
	_material.set_shader_parameter("fill_color", fill)
	_material.set_shader_parameter("stroke_color", stroke)
	_material.set_shader_parameter("dash_count", float(dashes))
	visible = true


func hide_marker() -> void:
	visible = false


## The circle currently shown, or an empty Dictionary when hidden; for tests and tools.
func shown() -> Dictionary:
	if not visible:
		return {}
	return {
		"center": WorldSpace.to_world(position),
		"radius": _material.get_shader_parameter("radius_px"),
		"dashes": int(_material.get_shader_parameter("dash_count")),
	}
