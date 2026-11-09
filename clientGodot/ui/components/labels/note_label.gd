class_name NoteLabel
extends Label
## The dim one-liner a list shows instead of rows ("No quests", "Empty", "No items for sale"...). Built in code by
## every list-rendering window, so it is one prefab with a factory instead of five copies of `Label.new()` + variation.

const SCENE_PATH := "res://ui/components/labels/note_label.tscn"


static func make(note: String) -> NoteLabel:
	var label: NoteLabel = (load(SCENE_PATH) as PackedScene).instantiate()
	label.text = note
	return label
