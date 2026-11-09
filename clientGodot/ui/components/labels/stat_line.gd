class_name StatLine
extends Label
## One line of a stat or requirement list ("Attack Damage: +5", a recipe's "Iron Ore 1/3") in the inventory's character info
## and the crafting window.

const SCENE_PATH := "res://ui/components/labels/stat_line.tscn"


## `lacking` paints the line in the theme's error colour (a requirement that is not met).
static func make(line: String, lacking: bool = false) -> StatLine:
	var label: StatLine = (load(SCENE_PATH) as PackedScene).instantiate()
	label.text = line
	if lacking:
		label.theme_type_variation = &"ErrorLabel"
	return label
