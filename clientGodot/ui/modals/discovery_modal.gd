class_name DiscoveryModal
extends ModalWindow
## The journal (☰ menu -> Журнал): the discovery log and the achievements, two sections switched by a toggle strip. Each shows
## its "N/total" bar on top and one LogCard per entry in the server's order; an entry not earned yet is dimmed but keeps its name
## (the list tells the player what is left to find). Read-only: the server pushes both logs (DiscoveryModel), nothing is requested.

enum Section { DISCOVERIES, ACHIEVEMENTS }

const CARD_SCENE := preload("res://ui/components/log_card.tscn")

var _model: DiscoveryModel = null
var _section := Section.DISCOVERIES

@onready var _tabs: ToggleStrip = %Tabs
@onready var _progress: StatRow = %Progress
@onready var _list: VBoxContainer = %List


func _ready() -> void:
	super._ready()
	for child in _list.get_children():   # editor placeholders
		child.queue_free()
	_tabs.chosen.connect(func(index: int): show_section(index as Section))


func bind(state: GameState) -> void:
	_model = state.discovery
	_model.changed.connect(_render)
	_render()


func section() -> Section:
	return _section


func show_section(section_id: Section) -> void:
	_section = section_id
	_tabs.select(section_id)
	_render()


func _render() -> void:
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	if _model == null:
		return
	var discoveries := _section == Section.DISCOVERIES
	var entries: Array = _model.discoveries if discoveries else _model.achievements
	_progress.visible = not entries.is_empty()
	if entries.is_empty():
		_list.add_child(NoteLabel.make(DiscoveryText.EMPTY_DISCOVERIES if discoveries else DiscoveryText.EMPTY_ACHIEVEMENTS))
		return
	if discoveries:
		_progress.show_values(_model.discovered, _model.total)
	else:
		_progress.show_values(_model.unlocked_achievements(), entries.size())
	for entry: Dictionary in entries:
		var card: LogCard = CARD_SCENE.instantiate()
		_list.add_child(card)
		if discoveries:
			card.setup(Wire.text(entry, "name"), DiscoveryText.discovery_state(entry), "", "", not Wire.flag(entry, "discovered"))
		else:
			card.setup(Wire.text(entry, "name"), DiscoveryText.achievement_state(entry), Wire.text(entry, "description"),
					DiscoveryText.title_line(entry), not Wire.flag(entry, "unlocked"))
