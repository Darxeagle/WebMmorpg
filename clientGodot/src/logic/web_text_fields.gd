class_name WebTextFields
extends RefCounted
## The pure half of the web soft-keyboard bridge (the node is the WebTextInput autoload, the page half is web/telegram_shell.html): which text controls
## are worth a keyboard, how one is described to the page, and how text typed in the page lands in the Godot control.

## A control the keyboard bridge serves: a visible, editable LineEdit or TextEdit that is not a tiny / empty rectangle.
static func is_text_field(node: Node) -> bool:
	return node is LineEdit or node is TextEdit


## `rect` (local to a control) moved by `to_canvas` (Viewport.get_screen_transform() * control.get_global_transform_with_canvas()): the control's box in
## canvas pixels (what the browser draws, before the page's CSS scale), normalised so a flipped transform still gives a positive size.
static func to_canvas_rect(rect: Rect2, to_canvas: Transform2D) -> Rect2:
	return (to_canvas * rect).abs()


## Whether the control should get a keyboard now: in the tree and visible, editable, and with room for a finger.
static func is_eligible(control: Control) -> bool:
	if not is_instance_valid(control) or not control.is_inside_tree() or not control.is_visible_in_tree():
		return false
	if control is LineEdit and not (control as LineEdit).editable:
		return false
	if control is TextEdit and not (control as TextEdit).editable:
		return false
	return control.size.x >= 4.0 and control.size.y >= 4.0


## The description the page gets for `control` (null when it is not eligible): `id` (the instance id as text), the box in canvas pixels, the current
## text, caret column, `secret` (a password field), `multiline`, `max` (max length, 0 = none), `focused`, `label`.
static func describe(control: Control, to_canvas: Transform2D) -> Variant:
	if not is_eligible(control):
		return null
	var box := to_canvas_rect(Rect2(Vector2.ZERO, control.size), to_canvas)
	var out := {
		"id": str(control.get_instance_id()),
		"x": snappedf(box.position.x, 0.1), "y": snappedf(box.position.y, 0.1),
		"w": snappedf(box.size.x, 0.1), "h": snappedf(box.size.y, 0.1),
		"focused": control.has_focus(),
		"label": label_for(control),
	}
	if control is LineEdit:
		var edit := control as LineEdit
		out["text"] = edit.text
		out["caret"] = edit.caret_column
		out["secret"] = edit.secret
		out["multiline"] = false
		out["max"] = edit.max_length
	else:
		var area := control as TextEdit
		out["text"] = area.text
		out["caret"] = area.get_caret_column()
		out["secret"] = false
		out["multiline"] = true
		out["max"] = 0
	return out


## What to call the field in the page's text bar: its placeholder, else the text of a Label next to it in the same container (a LabeledField's caption), else "".
static func label_for(control: Control) -> String:
	var placeholder := ""
	if control is LineEdit:
		placeholder = (control as LineEdit).placeholder_text
	elif control is TextEdit:
		placeholder = (control as TextEdit).placeholder_text
	if placeholder != "":
		return placeholder
	var parent := control.get_parent()
	if parent != null:
		for sibling in parent.get_children():
			if sibling is Label and (sibling as Label).text != "":
				return (sibling as Label).text
	return ""


## Text typed in the page's overlay field into the Godot control: the text (cut to max_length), the caret, then the control's own signal
## (`text_changed` for both kinds, `text_submitted` for a LineEdit when `submit`), as if the player had typed it.
static func apply_text(control: Control, text: String, caret: int, submit: bool) -> void:
	if control is LineEdit:
		var edit := control as LineEdit
		if edit.max_length > 0 and text.length() > edit.max_length:
			text = text.substr(0, edit.max_length)
		var changed := edit.text != text
		edit.text = text
		edit.caret_column = clampi(caret, 0, text.length())
		if changed:
			edit.text_changed.emit(text)
		if submit:
			edit.text_submitted.emit(text)
	elif control is TextEdit:
		var area := control as TextEdit
		if area.text != text:
			area.text = text
			area.set_caret_column(clampi(caret, 0, area.get_line(area.get_caret_line()).length()))
			area.text_changed.emit()

## The Control that a press at `point` (viewport coordinates, the logical canvas) would reach under Godot's own GUI rules, or null: the visible Control with a
## mouse filter other than IGNORE that contains the point and is drawn last (the highest CanvasLayer, then the latest in tree order). Only the UI part of the tree
## is walked (Controls, CanvasLayers, plain Nodes; no Node3D / Window subtrees; a hidden Control or CanvasLayer prunes its subtree). Used to publish only text
## fields that are really on top, so a keyboard input is never laid over a field that a modal or another window covers.
static func topmost_control(root: Node, point: Vector2) -> Control:
	var best := {"control": null, "layer": -2147483648, "order": -1}
	var counter := [0]
	_visit_for_topmost(root, point, best, counter, 0)
	return best["control"]


static func _visit_for_topmost(node: Node, point: Vector2, best: Dictionary, counter: Array, layer: int) -> void:
	for child in node.get_children():
		if child is Window or child is Node3D or child is Node2D:
			continue
		var child_layer := layer
		if child is CanvasLayer:
			if not (child as CanvasLayer).visible:
				continue
			child_layer = (child as CanvasLayer).layer
		if child is Control:
			var control := child as Control
			if not control.visible:
				continue
			counter[0] += 1
			if control.mouse_filter != Control.MOUSE_FILTER_IGNORE and (control.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, control.size)).has_point(point):
				if child_layer > best["layer"] or (child_layer == best["layer"] and counter[0] > best["order"]):
					best["control"] = control
					best["layer"] = child_layer
					best["order"] = counter[0]
		_visit_for_topmost(child, point, best, counter, child_layer)
