class_name GuestNagView
extends PanelContainer
## Bottom-right, always-on reminder for an unlinked guest: no dismiss, no persisted "dismissed" state, it simply
## reflects whether the current session is a guest's.

signal link_requested


func _ready() -> void:
	%LinkButton.pressed.connect(func(): link_requested.emit())


func render(is_guest: bool) -> void:
	visible = is_guest
