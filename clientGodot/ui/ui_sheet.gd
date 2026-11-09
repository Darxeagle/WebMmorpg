extends Control
## The UI sheet: every UI prefab of the game on one page (each once), for tuning the look in the editor.
##
##   Open ui/ui_sheet.tscn in the editor: each element shows the placeholder content authored in its own scene.
##   Press F6 (Run Current Scene): this script fills the data-driven ones with sample values so states that need
##   code to show up (cooldown shade, selected cell, control-effect chip, tooltip on hover) are visible too, and shows
##   the windows / dialogs / screens that hide themselves when they load.
##
## Plain texts are styled by the theme alone (colors, fonts, margins, borders and per-state looks live in
## ui/theme/game_theme.tres); everything else here is a scene instance - open it with the clapperboard icon in the
## Scene dock. Change a prefab and every screen that uses it follows.
##
## Windows, dialogs, screens and HUD pieces that are positioned by anchors live inside StageFrame (ui/sheet/), a fixed
## size "screen" that only exists for this page. The world's prefabs (tokens, ground, markers) live in WorldStage
## (ui/sheet/world_stage.tscn): a SubViewport running the real world scene on a throwaway session.

const PREVIEW_GROUP := &"sheet_preview"

const SAMPLE_SKILL := {
	"templateId": 2, "name": "Fireball", "manaCost": 20, "cooldownMs": 6000, "range": 300,
	"tooltipLines": [
		{"depth": 0, "text": "Hurls a bolt of fire at the target"},
		{"depth": 1, "text": "Deals 120 fire damage"},
		{"depth": 2, "text": "Burns for 5 damage per second"},
	],
}
const SAMPLE_ITEMS := [
	{"objectId": 1, "templateId": 1, "name": "Health Potion", "stackable": true, "count": 5, "price": 25},
	{"objectId": 2, "templateId": 5, "name": "Iron Sword", "equipSlot": "Weapon", "price": 40,
		"description": "Sturdy and reliable.", "itemStats": {"attackDamage": 5, "attackSpeed": -0.1}},
]


func _ready() -> void:
	if not get_parent() is Viewport:
		return   # instanced inside another scene: leave the authored placeholders alone

	%HotbarSlot.setup(SAMPLE_SKILL, "2")
	%HotbarSlot.set_cooldown({"ratio": 0.45, "remaining_ms": 2700.0})
	%HotbarSlot.set_auto_marked(true)
	%SkillCheckRow.setup(SAMPLE_SKILL, true)

	%ItemCell.setup(SAMPLE_ITEMS[0])
	%ItemCell.set_pressed_no_signal(true)

	%EquipSlot.setup("Weapon", SAMPLE_ITEMS[1])

	%CharacterSlot.setup_character({"id": 1, "name": "Aldric", "level": 7})
	%CharacterSlot.set_pressed_no_signal(true)

	var now := Clock.server_now_ms()
	var rooted := {"buff_id": "frost_nova", "stacks": 2, "applied_at": now - 1000.0, "expires_at": now + 4000.0, "status_effect": "Root", "power": 1.0}
	%BuffChip.setup(rooted, {"name": "Frost Nova", "tooltipLines": [{"depth": 0, "text": "Cannot move"}]}, false)

	%ListRow.setup("Collect 8 Wolf Pelts", "Select", false, QuestIndicatorGlyphs.lookup("GoldQuestion"))

	%QuestCard.setup({"questId": 1, "name": "Keltir Hunt", "description": "Thin out the pack east of the village.",
			"state": "Active", "objectiveKind": "Kill", "objectiveTargetName": "Keltir", "progress": 1, "target": 3})
	%LogCard.setup("Quiet Pond", "Open · +25 XP", "A sample journal card.", "Title: Pathfinder")
	%TrackerEntry.setup({"name": "Keltir Hunt", "objectiveKind": "Kill", "objectiveTargetName": "Keltir", "progress": 1, "target": 3})

	%TooltipSample.set_content({"name": "Fireball", "meta": "20 mana · cooldown 6.0s · range 300", "lines": SAMPLE_SKILL["tooltipLines"]})

	# The HUD pieces that clear their editor placeholders on load and refill from the game state: give them one.
	var state := GameState.new()
	# The joystick scheme: Auto-battle on, Blink marked for it (its slot wears the "auto" mark).
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	state.controls.set_auto_skill(3, true)
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.FIGHTING)
	state.hotbar.set_catalog([SAMPLE_SKILL,
		{"templateId": 3, "name": "Blink", "manaCost": 0, "cooldownMs": 0, "range": 0},
		{"templateId": 4, "name": "Frost Nova", "manaCost": 35, "cooldownMs": 9000, "range": 0, "unlockLevel": 5}])
	state.hotbar.set_learned([2, 3])   # Frost Nova is shown locked, "Ур. 5"
	%Hotbar.bind(state)
	%Stick.bind(state.controls)
	%Stick.preview(Vector2(0.6, -0.45))   # nobody is touching the sheet: show the knob pushed up and to the right
	%ControlsPanel.bind(state.controls)
	%AutopilotBadge.bind(state)
	%SettingsModal.bind(state)
	state.discovery.set_discovery_log({"total": 3, "discovered": 1, "entries": [
			{"id": 1, "name": "Quiet Pond", "xp": 25, "discovered": true},
			{"id": 2, "name": "Old Mill", "xp": 40, "discovered": false}, {"id": 3, "name": "Wolf Den", "xp": 60, "discovered": false}]})
	%DiscoveryModal.bind(state)
	state.quest.set_log({"quests": [
		{"questId": 1, "name": "Keltir Hunt", "state": "Active", "objectiveKind": "Kill", "objectiveTargetName": "Keltir", "progress": 1, "target": 3},
		{"questId": 2, "name": "Wolf Pelts", "state": "Active", "objectiveKind": "Collect", "objectiveTargetName": "Wolf Pelt", "progress": 2, "target": 8}]})
	%QuestTracker.bind(state)
	%CharacterSelectScreen.set_characters([
		{"id": 1, "name": "Aldric", "level": 7}, {"id": 2, "name": "Brynn", "level": 12}])

	# The world tokens: the stage plays an offline session of its own (the real WorldView behind a SubViewport); it only
	# needs its sample world.
	%WorldStage.populate()

	for node in get_tree().get_nodes_in_group(PREVIEW_GROUP):
		if node is ModalWindow:
			node.open_window()
		else:
			node.show()
