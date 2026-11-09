class_name TargetPanelView
extends PanelContainer
## Top-center panel for whatever is selected (player or NPC alike): name, (i) flavor icon, HP bar, MP bar (self only,
## it's an owner-only stat), and that actor's buffs. Re-renders on a selection change and whenever the selected
## entity's own stats or buffs change, instead of being poked from half a dozen packet handlers.

var _state: GameState = null
var _entity: ActorModel = null
var _buffs: BuffModel = null

@onready var _name: Label = %Name
@onready var _info: InfoIcon = %InfoIcon
@onready var _hp: StatBar = %HpBar
@onready var _mp: StatBar = %MpBar
@onready var _buff_row: BuffChipRow = %Buffs


func bind(state: GameState) -> void:
	_state = state
	state.targeting.target_changed.connect(_on_target_changed)
	state.reset_done.connect(_on_target_changed)
	_on_target_changed()


func _on_target_changed() -> void:
	_unbind_entity()
	var id := _state.targeting.target_id
	_entity = _state.resolve_entity(id) if _state.targeting.has_target() and _state.self_player != null else null
	if _entity != null:
		_entity.changed.connect(_render)
		_buffs = _state.world.buffs_for(id)
	_buff_row.set_source(_buffs, _state.buff_catalog)
	_render()


func _unbind_entity() -> void:
	if _entity != null and _entity.changed.is_connected(_render):
		_entity.changed.disconnect(_render)
	_entity = null
	_buffs = null


func _render() -> void:
	if _entity == null:
		hide()
		return
	show()
	_name.text = _entity.name
	var npc := _entity as NpcModel
	_info.set_info(_entity.name, npc.description if npc != null else "")
	_hp.set_values(_entity.hp, _entity.max_hp)
	# MP is only ever known for the LOCAL player (ManaUpdate is owner-only over the wire) and never for NPCs, so
	# this row is hidden for almost every selectable target: a wire-protocol limit, not a bug here.
	var player := _entity as PlayerModel
	var has_mp := player != null and player.has_mana and player.max_mp > 0.0
	_mp.visible = has_mp
	if has_mp:
		_mp.set_values(player.mp, player.max_mp)
