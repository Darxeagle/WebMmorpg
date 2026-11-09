class_name DialogCard
extends Control
## A small centered card (title + a column of widgets) over an optional dimming scrim: log in, save-your-progress,
## new character, yes/no prompts. Concrete dialogs are scenes that INHERIT dialog_card.tscn and add their widgets under
## the inherited `Content` node (Center/Panel/Content) - the same pattern as ModalWindow's Body - so the frame is styled
## and laid out in exactly one place. (Windows with a close button and scrolling body are ModalWindow, not this.)
##
## A script that extends this and defines its own _ready() must call super._ready() first.

@export var title: String = "Dialog":
	set(value):
		title = value
		if is_node_ready():
			_apply()
## false when something else already dims the background (the login screen has its own backdrop scene).
@export var show_scrim: bool = true:
	set(value):
		show_scrim = value
		if is_node_ready():
			_apply()
## Width of the card in canvas px.
@export var card_width: float = 340.0:
	set(value):
		card_width = value
		if is_node_ready():
			_apply()

@onready var _scrim: ColorRect = %Scrim
@onready var _panel: PanelContainer = %Panel
@onready var _title: Label = %Title


func _ready() -> void:
	_apply()
	hide()


func _apply() -> void:
	_title.text = title
	_title.visible = title != ""
	_scrim.visible = show_scrim
	_panel.custom_minimum_size.x = card_width
