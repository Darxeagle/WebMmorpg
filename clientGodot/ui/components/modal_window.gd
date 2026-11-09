class_name ModalWindow
extends PanelContainer
## A large centered game window (inventory / shop / quest dialogue / quest log / gossip): gold title, close
## button, scrolling body. Concrete windows are scenes that INHERIT modal_window.tscn and add their content under
## the inherited `Body` node (VBox/Scroll/Body), so the frame is styled in exactly one place.
##
## Exclusivity and the dimming backdrop belong to ModalManager; a window only knows how to open, close and fit.

signal opened
signal closed

@export var title: String = "Window":
	set(value):
		title = value
		if is_node_ready():
			%Title.text = value
## Width of the frame in canvas px (the web .game-modal was 640, the quest window 800).
@export var window_width: float = 640.0:
	set(value):
		window_width = value
		custom_minimum_size.x = value
## Tallest the window may grow, as a share of the screen height; the body scrolls beyond that.
@export_range(0.3, 1.0) var max_height_ratio: float = 0.82
## false = the body never scrolls the whole window (a child manages its own scrolling, like the inventory grid).
@export var scrolling: bool = true

@onready var _vbox: VBoxContainer = %VBox
@onready var _scroll: ScrollContainer = %Scroll
@onready var _body: VBoxContainer = %Body


func _ready() -> void:
	%Title.text = title
	custom_minimum_size.x = window_width
	_scroll.vertical_scroll_mode = ScrollContainer.SCROLL_MODE_AUTO if scrolling else ScrollContainer.SCROLL_MODE_DISABLED
	%CloseButton.pressed.connect(close_window)
	_body.minimum_size_changed.connect(_refit)
	get_viewport().size_changed.connect(_refit)
	hide()


func body() -> VBoxContainer:
	return _body


func is_open() -> bool:
	return visible


func open_window() -> void:
	if visible:
		return
	show()
	_refit()
	opened.emit()


func close_window() -> void:
	if not visible:
		return
	hide()
	closed.emit()


## Open <-> closed, for the top bar's window buttons.
func toggle() -> void:
	if is_open():
		close_window()
	else:
		open_window()


## Auto height: the body's natural height plus the frame, capped at max_height_ratio of the screen (scrolls beyond),
## then centered on the screen. Centered by hand: an anchored "grow both ways" control drifts when it is resized
## explicitly (reset_size) and also grows from its own minimum size, which compounds.
func _refit() -> void:
	if not visible or not is_node_ready():
		return
	# A phone's logical viewport (about 560 px wide, ViewScale) is narrower than the 640-800 px frame: the width yields so the window stays on screen.
	custom_minimum_size.x = minf(window_width, get_viewport_rect().size.x - 24.0)
	var cap := get_viewport_rect().size.y * max_height_ratio
	var panel_style := get_theme_stylebox("panel")
	var margins := panel_style.get_margin(SIDE_TOP) + panel_style.get_margin(SIDE_BOTTOM)
	var chrome := _vbox.get_combined_minimum_size().y if scrolling else 0.0
	if scrolling:
		custom_minimum_size.y = minf(chrome + _body.get_combined_minimum_size().y + margins, cap)
	else:
		custom_minimum_size.y = 0.0
	reset_size()
	position = ((get_viewport_rect().size - size) / 2.0).round()
