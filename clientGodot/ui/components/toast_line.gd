class_name ToastLine
extends PanelContainer
## One line of fading feedback over the HUD: a ToastPanel with a ToastLabel. The hotbar's "No target" / "Not enough mana"
## line is one (show_text: visible for a while, then fades out), and so is the hint line (HintLineView, an inherited scene:
## show_sticky stays until clear()). It never takes the mouse; what it says and when is the owner's business.

## The last stretch of show_text's time is the fade-out.
const FADE_SECONDS := 0.3

## A text wider than this (px of the text itself) wraps instead of widening the line, so a narrow HUD (the phone layout) can
## keep it inside its own width. 0 = never wrap.
@export var max_width := 0.0

var _tween: Tween = null

@onready var _label: Label = %ToastLabel


## Shows `text` for `seconds`, the last FADE_SECONDS of them fading out; a new call replaces the one running.
func show_text(text: String, seconds: float) -> void:
	_present(text)
	_tween = create_tween()
	_tween.tween_interval(maxf(seconds - FADE_SECONDS, 0.0))
	_tween.tween_property(self, "modulate:a", 0.0, FADE_SECONDS)
	_tween.tween_callback(hide)


## Shows `text` until clear() or the next show_*.
func show_sticky(text: String) -> void:
	_present(text)


## Hides the line at once (and stops a fade that is running).
func clear() -> void:
	_stop_tween()
	hide()


## What the line says now (what it said last, once hidden).
func text() -> String:
	return _label.text


func _present(text: String) -> void:
	_stop_tween()
	_label.text = text
	_label.autowrap_mode = TextServer.AUTOWRAP_OFF
	_label.custom_minimum_size.x = 0.0
	if max_width > 0.0 and _label.get_minimum_size().x > max_width:
		_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		_label.custom_minimum_size.x = max_width
	modulate.a = 1.0
	show()


func _stop_tween() -> void:
	if _tween != null:
		_tween.kill()
		_tween = null
