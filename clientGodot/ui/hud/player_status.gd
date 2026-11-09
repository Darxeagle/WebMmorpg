class_name PlayerStatusView
extends PanelContainer
## Top-left HUD: the local player's Level / HP / MP / EXP. Shows what the per-actor bar over a head can't: mana and
## exp are owner-only on the wire, and this stays on screen while nothing is selected.

var _player: PlayerModel = null

@onready var _level: Label = %Level
@onready var _hp: StatRow = %HpRow
@onready var _mp: StatRow = %MpRow
@onready var _exp: StatRow = %ExpRow


func bind(state: GameState) -> void:
	state.self_player_changed.connect(_on_self_player_changed)
	if state.self_player != null:
		_on_self_player_changed(state.self_player)


func _on_self_player_changed(player: PlayerModel) -> void:
	if _player != null:
		_player.changed.disconnect(_render)
		_player.level_up.disconnect(flash_level_up)
	_player = player
	_player.changed.connect(_render)
	_player.level_up.connect(flash_level_up)
	_render()


func _render() -> void:
	if _player == null:
		return
	_level.text = "Lvl %d" % _player.level
	_hp.show_values(_player.hp, _player.max_hp)
	# Mana is unknown until the first ManaUpdate: show an empty bar and "-" rather than a guessed value.
	if _player.has_mana and _player.max_mp > 0.0:
		_mp.show_values(_player.mp, _player.max_mp)
	else:
		_mp.show_unknown()
	if _player.is_max_level():
		_exp.show_max()
	else:
		_exp.show_values(_player.exp, _player.exp_to_next)


## Brief gold glow around the panel for a level-up (purely cosmetic, self-clearing; a rapid second level restarts it).
func flash_level_up() -> void:
	GlowPulse.play(self, ["panel"])
