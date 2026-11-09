extends TestCase
## WebTextFields: the pure half of the web soft-keyboard bridge (which fields are served, how one is described to the page, how typed text lands in it).

var _nodes: Array[Node] = []


func _field(kind: Control, size := Vector2(200, 40)) -> Control:
	root.add_child(kind)
	kind.size = size
	_nodes.append(kind)
	return kind


func after_each() -> void:
	for node in _nodes:
		if is_instance_valid(node):
			node.queue_free()
	_nodes.clear()


func test_a_canvas_rect_is_the_local_box_moved_and_scaled() -> void:
	# 2x scale (a 2x phone) and a 10,20 offset.
	var xform := Transform2D(0.0, Vector2(2, 2), 0.0, Vector2(10, 20))
	var box := WebTextFields.to_canvas_rect(Rect2(Vector2.ZERO, Vector2(100, 30)), xform)
	assert_eq(box.position, Vector2(10, 20))
	assert_eq(box.size, Vector2(200, 60))
	var flipped := WebTextFields.to_canvas_rect(Rect2(Vector2.ZERO, Vector2(100, 30)), Transform2D(0.0, Vector2(-1, 1), 0.0, Vector2(500, 0)))
	assert_true(flipped.size.x > 0.0, "a mirrored transform still gives a positive size")


func test_only_visible_editable_roomy_fields_are_served() -> void:
	var edit := _field(LineEdit.new()) as LineEdit
	assert_true(WebTextFields.is_eligible(edit))
	edit.editable = false
	assert_false(WebTextFields.is_eligible(edit), "read-only")
	edit.editable = true
	edit.visible = false
	assert_false(WebTextFields.is_eligible(edit), "hidden")
	edit.visible = true
	assert_false(WebTextFields.is_eligible(LineEdit.new()), "not in the tree")
	assert_true(WebTextFields.is_text_field(TextEdit.new()))
	assert_false(WebTextFields.is_text_field(Label.new()))
	edit.visible = false


func test_a_line_edit_is_described_for_the_page() -> void:
	var edit := _field(LineEdit.new()) as LineEdit
	edit.secret = true
	edit.max_length = 12   # (setting it resets the caret, so it comes before the text and the caret)
	edit.text = "hunter"
	edit.caret_column = 3
	edit.position = Vector2(50, 60)
	var d: Dictionary = WebTextFields.describe(edit, Transform2D(0.0, Vector2(1.5, 1.5), 0.0, Vector2(5, 5)))
	assert_eq(d["id"], str(edit.get_instance_id()))
	assert_almost(d["x"], 5.0 + 1.5 * 0.0, 0.2, "the box is the control's own rectangle (the transform passed in is already to canvas)")
	assert_almost(d["w"], 300.0, 0.2)
	assert_almost(d["h"], 60.0, 0.2)
	assert_eq(d["text"], "hunter")
	assert_eq(d["caret"], 3)
	assert_true(d["secret"])
	assert_false(d["multiline"])
	assert_eq(d["max"], 12)
	assert_eq(WebTextFields.describe(LineEdit.new(), Transform2D.IDENTITY), null, "a control outside the tree is not described")


func test_typed_text_lands_in_the_line_edit_like_typing() -> void:
	var edit := _field(LineEdit.new()) as LineEdit
	var seen := []
	edit.text_changed.connect(func(t: String): seen.append("changed:" + t))
	edit.text_submitted.connect(func(t: String): seen.append("submitted:" + t))
	WebTextFields.apply_text(edit, "bob", 3, false)
	assert_eq(edit.text, "bob")
	assert_eq(edit.caret_column, 3)
	WebTextFields.apply_text(edit, "bob", 1, false)
	assert_eq(edit.caret_column, 1, "a caret move alone")
	WebTextFields.apply_text(edit, "bobby", 5, true)
	assert_eq(seen, ["changed:bob", "changed:bobby", "submitted:bobby"], "text_changed only when the text changed; Enter submits")


func test_typed_text_is_cut_to_max_length() -> void:
	var edit := _field(LineEdit.new()) as LineEdit
	edit.max_length = 4
	WebTextFields.apply_text(edit, "abcdefgh", 8, false)
	assert_eq(edit.text, "abcd")
	assert_eq(edit.caret_column, 4)


func test_a_text_edit_gets_the_text_too() -> void:
	var area := _field(TextEdit.new()) as TextEdit
	var changes := [0]
	area.text_changed.connect(func(): changes[0] += 1)
	WebTextFields.apply_text(area, "hello", 5, false)
	assert_eq(area.text, "hello")
	assert_eq(changes[0], 1)
	assert_true(WebTextFields.describe(area, Transform2D.IDENTITY)["multiline"])


func test_the_bar_label_is_the_placeholder_or_the_caption_next_to_the_field() -> void:
	var box := VBoxContainer.new()
	root.add_child(box)
	_nodes.append(box)
	var caption := Label.new()
	caption.text = "Character Name"
	box.add_child(caption)
	var edit := LineEdit.new()
	box.add_child(edit)
	assert_eq(WebTextFields.label_for(edit), "Character Name", "a Label sibling names it")
	edit.placeholder_text = "Your name"
	assert_eq(WebTextFields.label_for(edit), "Your name", "the placeholder wins")
	assert_eq(WebTextFields.label_for(LineEdit.new()), "", "nothing to go by")


func test_the_topmost_control_follows_draw_order_and_mouse_filters() -> void:
	var holder := Control.new()
	root.add_child(holder)
	_nodes.append(holder)
	var back := Panel.new()
	back.position = Vector2.ZERO
	back.size = Vector2(300, 300)
	holder.add_child(back)
	var field := LineEdit.new()
	field.position = Vector2(20, 20)
	field.size = Vector2(200, 40)
	holder.add_child(field)
	assert_true(WebTextFields.topmost_control(holder, Vector2(50, 40)) == field, "the field is drawn after its backdrop")
	assert_true(WebTextFields.topmost_control(holder, Vector2(250, 250)) == back)
	assert_true(WebTextFields.topmost_control(holder, Vector2(900, 900)) == null, "nothing there")
	var cover := Panel.new()
	cover.position = Vector2.ZERO
	cover.size = Vector2(300, 300)
	holder.add_child(cover)
	assert_true(WebTextFields.topmost_control(holder, Vector2(50, 40)) == cover, "a later opaque panel covers the field")
	cover.mouse_filter = Control.MOUSE_FILTER_IGNORE
	assert_true(WebTextFields.topmost_control(holder, Vector2(50, 40)) == field, "a click-through overlay does not")
	cover.mouse_filter = Control.MOUSE_FILTER_STOP
	cover.visible = false
	assert_true(WebTextFields.topmost_control(holder, Vector2(50, 40)) == field, "a hidden one neither")
