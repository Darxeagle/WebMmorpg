class_name HintLineView
extends ToastLine
## The onboarding hint line, sitting in the Hotbar's VBox above the "No target" flash (so the phone layout, which moves the
## hotbar, moves it too). It shows whatever HintDirector put into HintStore and hides when that ends: the timing (ttl, the
## player doing the thing) is the director's, this only draws.


func _ready() -> void:
	hide()


func bind(hints: HintStore) -> void:
	hints.hint_shown.connect(func(_id: StringName, text: String): show_sticky(text))
	hints.hint_ended.connect(clear)
	if hints.showing() != &"":
		show_sticky(hints.showing_text())
