class_name GameState
extends RefCounted
## The single object every view and handler shares: all client-side models for the current character.
## Views subscribe to the models' signals (render-on-change); message handlers write into them. Nothing here
## draws anything or talks to the network.

## The local player's model was replaced (entering the world / switching character): views re-bind to it.
signal self_player_changed(player: PlayerModel)
## Everything was wiped for a fresh session: panels close, lists empty.
signal reset_done
## Close every open game window (inventory, shop, quest dialogue/log, gossip): connection closed.
signal windows_close_requested

## null until a character has been selected (the lobby has no PlayerModel).
var self_player: PlayerModel = null
var current_map_id: String = ""
## Auth state mirrored from AuthClient so views can hide Logout / show the guest nag without reaching into auth.
var is_guest := false
## The session came from a Telegram Mini App login: Telegram is the identity, so there is no Logout.
var is_telegram := false

var world := WorldModel.new()
var targeting := TargetingState.new()
var inventory := InventoryModel.new()
var shop := ShopModel.new()
## The crafting window (CraftOpen); like the shop it is wiped with the session. A new NPC window is one more StationModel here
## and in stations().
var craft := CraftModel.new()
## The journal: the discovery log and the achievements (owner-only pushes, no window state); wiped with the session.
var discovery := DiscoveryModel.new()
var quest := QuestModel.new()
var gossip := GossipModel.new()
var hotbar := HotbarModel.new()
## The LOCAL player's own buffs (the left-hand bar). Other actors' buffs live in world.actor_buffs.
var buffs := BuffModel.new()
## Static per-connection tooltip content, so (like the skill catalog) it is not reset between characters.
var buff_catalog := BuffCatalogModel.new()
var chat := ChatModel.new()
## How the player drives the character (control scheme, auto mode, Auto-battle skills). The player's own preference, so
## it survives begin_session / end_session; only Auto-battle is dropped there (ControlSettings.drop_battle).
var controls := ControlSettings.new()
## What the auto mode is doing (Auto-attack's own, or Auto-battle's as the server reports it), for the HUD badge. Runtime only.
var autopilot := AutopilotState.new()
## The onboarding hints of the character in play (what was shown, whether they are wanted, the one on screen). Wiped with the
## session; the Session loads the character's stored record after begin_session.
var hints := HintStore.new()
## True while the joystick (on-screen stick or WASD) is steering the character: set by StickMoveController. A ground
## right-click does not walk then, and the cyan move marker stays hidden.
var stick_driving := false


func is_in_game() -> bool:
	return self_player != null


## Every NPC station window's model (merchant, crafting): wiped by begin_session and close_windows, watched by the HintDirector.
func stations() -> Array:
	return [shop, craft]


## Fresh start for entering the world with `character_id`: the equivalent of the web client's _enterGame reset.
func begin_session(character_id: int) -> void:
	world.clear()
	targeting.clear_interact()
	targeting.clear_target()
	hotbar.clear()
	buffs.clear()
	inventory.clear()
	for station in stations():
		station.clear()
	discovery.clear()
	quest.clear_dialogue()
	quest.clear_log()
	gossip.clear()
	chat.clear()
	_reset_driving()
	current_map_id = ""
	self_player = PlayerModel.new(character_id)
	self_player_changed.emit(self_player)
	hints.clear()   # after the wipes above (whose signals the HintDirector turns into events), before it resets on reset_done
	reset_done.emit()


## Closes every game window. The ones with server-fed models close through their model's `closed` signal;
## the rest (inventory, quest log, settings) have no model-side open state, so GameHud closes every window on
## windows_close_requested.
func close_windows() -> void:
	for station in stations():
		station.clear()
	quest.clear_dialogue()
	gossip.clear()
	windows_close_requested.emit()


## Leaving the world (logout / back to the lobby).
func end_session() -> void:
	self_player = null
	world.clear()
	targeting.clear_interact()
	targeting.clear_target()
	_reset_driving()
	hints.clear()
	reset_done.emit()


# Auto-battle never carries over a world entry/exit; the stick and the badge start clean.
func _reset_driving() -> void:
	controls.drop_battle()
	stick_driving = false
	autopilot.reset()


## Resolves a moving/combat actor by the server's id-sign convention (negative = NPC). Players other than self
## are created on demand (their first packet may be a move/combat event rather than a PlayerSpawn); NPCs only
## ever come from NpcSpawn so an unknown NPC id returns null.
func resolve_mover(id: int) -> ActorModel:
	if self_player != null and id == self_player.id:
		return self_player
	if id < 0:
		return world.npcs.get(id)
	return world.get_or_create_player(id)


## Lookup without resolve_mover's create-on-demand side effect (a selected id always already exists).
func resolve_entity(id: int) -> ActorModel:
	if self_player != null and id == self_player.id:
		return self_player
	if id < 0:
		return world.npcs.get(id)
	return world.other_players.get(id)
