class_name GameHud
extends Control
## The whole in-game HUD as one scene (player status, buffs, target, tracker, chat, hotbar, top bar, windows, and the
## joystick scheme's stick / Auto-attack and Auto-battle buttons / status badge) and the
## only place that connects those views to the outside world: it binds every view to the shared GameState and turns
## each view's intent signal into a GameCommands call. (The old AppController's _wireInventory/_wireShop/_wireQuest/...
## section, minus the 1,400 lines around it.)

signal change_character_requested
signal logout_requested
signal link_account_requested
signal account_link_login_requested(email: String, password: String)
signal account_link_register_requested(email: String, password: String)

## Gossip option kind -> the GameCommands method that opens that NPC's window (the NPC id is its argument).
const STATION_COMMANDS := {"Merchant": "open_shop", "Craft": "open_craft"}

var _session: Session = null
var _phone_layout_queued := false
var _insets := Vector4.ZERO   # the Telegram safe-area insets (logical px) the HUD was last laid out for
var _inset_timer: Timer = null

@onready var stick: OnScreenStick = %Stick
@onready var controls_panel: ControlsPanelView = %ControlsPanel
@onready var autopilot_badge: AutopilotBadgeView = %AutopilotBadge
@onready var player_status: PlayerStatusView = %PlayerStatus
@onready var buff_bar: BuffChipRow = %BuffBar
@onready var target_panel: TargetPanelView = %TargetPanel
@onready var quest_tracker: QuestTrackerView = %QuestTracker
@onready var chat_panel: ChatPanelView = %ChatPanel
@onready var hotbar: HotbarView = %Hotbar
@onready var guest_nag: GuestNagView = %GuestNag
@onready var top_bar: TopBarView = %TopBar
@onready var modals: ModalManager = %Modals
@onready var inventory_modal: InventoryModal = %InventoryModal
@onready var shop_modal: ShopModal = %ShopModal
@onready var craft_modal: CraftModal = %CraftModal
@onready var gossip_modal: GossipModal = %GossipModal
@onready var quest_dialogue: QuestDialogueModal = %QuestDialogueModal
@onready var quest_log: QuestLogModal = %QuestLogModal
@onready var settings_modal: SettingsModal = %SettingsModal
@onready var discovery_modal: DiscoveryModal = %DiscoveryModal
@onready var confirm: ConfirmDialog = %ConfirmDialog
@onready var account_link: AccountLinkDialog = %AccountLinkDialog


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	hide()


func bind(session: Session) -> void:
	_session = session
	var state := session.state
	var commands := session.commands

	# Views follow the models...
	player_status.bind(state)
	buff_bar.set_source(state.buffs, state.buff_catalog)
	target_panel.bind(state)
	quest_tracker.bind(state)
	chat_panel.bind(state)
	hotbar.bind(state)
	top_bar.bind(state)
	inventory_modal.bind(state)
	shop_modal.bind(state)
	craft_modal.bind(state)
	gossip_modal.bind(state)
	quest_dialogue.bind(state)
	quest_log.bind(state)
	settings_modal.bind(state)
	discovery_modal.bind(state)
	controls_panel.bind(state.controls)
	autopilot_badge.bind(state)
	stick.bind(state.controls)
	state.self_player_changed.connect(func(_p: PlayerModel): _refresh_guest_mode(state))

	# ...and every intent becomes a command.
	state.windows_close_requested.connect(modals.close_all)
	stick.vector_changed.connect(session.move_input.set_pad)
	# A window takes the screen (and dims it): a thumb still on the stick must not keep walking behind it, and the tap that
	# dismisses a window by its backdrop must not go on to steer with the stick that is under it.
	modals.open_changed.connect(func(any_open: bool):
		if any_open:
			stick.cancel()
		else:
			stick.ignore_presses_this_frame())
	hotbar.cast_requested.connect(session.hotbar_controller.activate_slot)
	chat_panel.message_submitted.connect(commands.send_chat_message)

	top_bar.inventory_toggled.connect(inventory_modal.toggle)
	top_bar.quest_log_toggled.connect(quest_log.toggle)
	top_bar.journal_requested.connect(discovery_modal.toggle)
	top_bar.settings_requested.connect(settings_modal.toggle)
	top_bar.change_character_requested.connect(func(): change_character_requested.emit())
	top_bar.logout_requested.connect(func(): logout_requested.emit())

	inventory_modal.equip_requested.connect(commands.equip_item)
	inventory_modal.unequip_requested.connect(commands.unequip_item)
	inventory_modal.use_requested.connect(commands.use_item)

	shop_modal.buy_requested.connect(func(template_id: int):
		if state.shop.has_npc():
			commands.buy_item(state.shop.npc_id, template_id, 1))
	shop_modal.sell_requested.connect(func(object_id: int):
		if state.shop.has_npc():
			commands.sell_item(state.shop.npc_id, object_id, 1))

	craft_modal.craft_requested.connect(func(recipe_id: int):
		if state.craft.has_npc():
			commands.craft_item(state.craft.npc_id, recipe_id))

	# No "back to the gossip list" affordance by design: picking a row just opens the matching window.
	gossip_modal.quest_selected.connect(func(quest_id: int):
		if state.gossip.npc_id != Wire.NO_ID:
			commands.talk_to_npc(state.gossip.npc_id, quest_id))
	gossip_modal.option_selected.connect(func(kind: String):
		var open_station: String = STATION_COMMANDS.get(kind, "")
		if open_station != "" and state.gossip.npc_id != Wire.NO_ID:
			commands.call(open_station, state.gossip.npc_id))

	quest_dialogue.accept_requested.connect(func(quest_id: int):
		if state.quest.has_dialogue():
			commands.accept_quest(state.quest.npc_id, quest_id))
	quest_dialogue.turn_in_requested.connect(func(quest_id: int):
		if state.quest.has_dialogue():
			commands.turn_in_quest(state.quest.npc_id, quest_id))
	quest_dialogue.abandon_requested.connect(_confirm_abandon)
	quest_log.abandon_requested.connect(_confirm_abandon)

	guest_nag.link_requested.connect(func(): link_account_requested.emit())
	account_link.login_requested.connect(func(e: String, p: String): account_link_login_requested.emit(e, p))
	account_link.register_requested.connect(func(e: String, p: String): account_link_register_requested.emit(e, p))

	_refresh_guest_mode(state)
	if Config.phone_layout:
		get_viewport().size_changed.connect(_apply_phone_layout)
		hotbar.slots_changed.connect(_apply_phone_layout)
		_apply_phone_layout()
		if TelegramEnv.in_telegram() and _inset_timer == null:
			# Telegram reports its safe-area change after the viewport change that caused it: look again twice a second, relayout when it moved.
			_inset_timer = Timer.new()
			_inset_timer.wait_time = 0.5
			_inset_timer.timeout.connect(func():
				if not TelegramEnv.safe_insets_logical(get_window()).is_equal_approx(_insets):
					_apply_phone_layout())
			add_child(_inset_timer)
			_inset_timer.start()


# The phone layout (PhoneHud): re-stack the corner widgets for the viewport's logical size and the hotbar's wrapped rows. Deferred, so a burst of changes
# (a resize, then the slots rebuilding) lays out once.
func _apply_phone_layout() -> void:
	if _phone_layout_queued:
		return
	_phone_layout_queued = true
	(func():
		_phone_layout_queued = false
		# A Telegram Mini App keeps the HUD out of Telegram's own buttons and the device cut-outs (TelegramEnv.safe_insets_logical, zero elsewhere): this
		# Control is anchored full-rect, so its offsets shrink the whole HUD, windows included, and the layout runs on what is left.
		var insets := TelegramEnv.safe_insets_logical(get_window())
		_insets = insets
		offset_left = insets.x
		offset_top = insets.y
		offset_right = -insets.z
		offset_bottom = -insets.w
		PhoneHud.apply(self, get_viewport().get_visible_rect().size - Vector2(insets.x + insets.z, insets.y + insets.w))).call_deferred()


## Shows or hides the whole HUD (the lobby screens use the same canvas layer). Hiding it also lets go of a held stick: the
## stick watches its own visibility in the tree (OnScreenStick._notification), nothing to do here.
func set_active(active: bool) -> void:
	visible = active
	if not active:
		modals.close_all()
		confirm.hide()
		account_link.close_dialog()


func _refresh_guest_mode(state: GameState) -> void:
	guest_nag.render(state.is_guest)
	top_bar.set_guest_mode(state.is_guest or state.is_telegram)   # both have no Logout button


# Abandoning discards all progress on that quest with no way to undo it, so it always confirms first.
func _confirm_abandon(quest_id: int, quest_name: String) -> void:
	if await confirm.ask("Abandon quest \"%s\"? Progress will be lost." % quest_name, "Abandon"):
		_session.commands.cancel_quest(quest_id)
