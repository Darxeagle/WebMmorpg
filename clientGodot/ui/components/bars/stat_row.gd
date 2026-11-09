class_name StatRow
extends HBoxContainer
## A HUD stat line: a thin bar with its "current/max" number on the right (HP / MP / EXP in the player panel). Which
## stat it is comes from the inherited scene (hp_row / mp_row / exp_row only restyle the bar), so the row itself
## is laid out in exactly one place.

@onready var bar: StatBar = %Bar
@onready var value_label: Label = %Value


func show_values(current: float, maximum: float) -> void:
	bar.set_values(current, maximum)
	value_label.text = "%s/%s" % [Fmt.num(current), Fmt.num(maximum)]


## At the level cap there is no next level: a full bar and "MAX".
func show_max() -> void:
	bar.set_ratio(1.0)
	value_label.text = "MAX"


## No reading yet (mana before the first ManaUpdate): an empty bar and "-" rather than a guessed value.
func show_unknown() -> void:
	bar.set_ratio(0.0)
	value_label.text = "-"
