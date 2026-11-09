class_name InfoIcon
extends PanelContainer
## The little circled "i" next to a target's name: hovering it shows the NPC's flavor text (InspectText) in a tooltip.

var _content: Dictionary = {}


## Hidden when there is nothing to show (players carry no description).
func set_info(title: String, description: String) -> void:
	visible = description != ""
	if description == "":
		_content = {}
		tooltip_text = ""
		return
	_content = {"name": title, "meta": "", "lines": [{"depth": 0, "text": description}], "bullets": false}
	tooltip_text = title


func _make_custom_tooltip(_for_text: String) -> Object:
	return TooltipBox.make(_content) if not _content.is_empty() else null
