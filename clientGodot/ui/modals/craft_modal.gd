class_name CraftModal
extends ModalWindow
## Crafting window (CraftOpen): one row per recipe the NPC teaches, each with what it makes, its ingredients as "name have/need"
## (red while short) and a Craft button that is off until the server says the recipe can be made. The server re-sends CraftOpen
## after every craft, so the rows (and the have counts) simply re-render; the window never guesses a result itself.

signal craft_requested(recipe_id: int)

const ROW_SCENE := preload("res://ui/components/list_row.tscn")

var _craft: CraftModel = null

@onready var _list: VBoxContainer = %RecipeList


func _ready() -> void:
	super._ready()
	for child in _list.get_children():   # editor placeholders
		child.queue_free()


func bind(state: GameState) -> void:
	_craft = state.craft
	_craft.opened.connect(_on_opened)
	_craft.closed.connect(close_window)


func _on_opened() -> void:
	title = _craft.npc_name if _craft.npc_name != "" else "Crafting"
	_render()
	open_window()


func _render() -> void:
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	if _craft.recipes.is_empty():
		_list.add_child(NoteLabel.make("Nothing to craft here"))
		return
	for recipe in _craft.recipes:
		_list.add_child(_make_row(recipe))


func _make_row(recipe: Dictionary) -> ListRow:
	var row: ListRow = ROW_SCENE.instantiate()
	row.setup(Wire.text(recipe, "name"), "Craft", not Wire.flag(recipe, "canCraft"))
	var result := Wire.text(recipe, "resultItemName")
	if result != "":
		row.add_detail(StatLine.make("Makes: %s" % result))
	for ing in recipe.get("ingredients", []) if recipe.get("ingredients") is Array else []:
		if not ing is Dictionary:
			continue
		var need := int(ing.get("need", 0))
		var have := int(ing.get("have", 0))
		row.add_detail(StatLine.make("%s %d/%d" % [Wire.text(ing, "name"), have, need], have < need))
	if not Wire.flag(recipe, "meetsLevel", true):
		row.add_detail(StatLine.make("Requires level %d" % int(recipe.get("minLevel", 1)), true))
	var recipe_id := int(recipe.get("recipeId", 0))
	row.action_pressed.connect(func(): craft_requested.emit(recipe_id))
	return row
