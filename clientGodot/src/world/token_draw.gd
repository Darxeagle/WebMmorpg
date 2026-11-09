class_name TokenDraw
extends Node2D
## A token's plate: its over-head furniture (names, bars, cast arcs, glyphs, loot labels) in screen px. Godot only lets a
## node draw itself, so the drawing is delegated back to the owning view via its draw_over hook, which keeps each view's
## drawing code in one class. The token is a 3D billboard; its plate lives on the 2D WorldOverlay (token_draw.tscn,
## instanced by WorldOverlay.add_plate), and the view moves it each frame to the projected point of its body centre
## (TokenView.update_plate), so draw_over's px offsets are around that centre, +y down.

var view: TokenView = null


func _draw() -> void:
	if not is_instance_valid(view) or not view.is_bound():
		return
	view.draw_over(self)
