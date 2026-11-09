class_name PlayerHandlers
extends RefCounted
## Packets about the local player's own account of things: inventory, gold, mana, experience, the skill/buff catalogs, the
## learned skills, the journal (discovery log, achievements), the server-side Auto-battle's status, and the loss of the connection's claim
## on the character (SessionReplaced).

var _s: Session


func _init(session: Session) -> void:
	_s = session


func register(router: MessageRouter) -> void:
	router.on("Inventory", _on_inventory)
	router.on("ItemUsed", _on_item_used)
	router.on("ItemUseRejected", _on_item_use_rejected)
	router.on("GoldUpdate", _on_gold_update)
	router.on("SkillCatalog", _on_skill_catalog)
	router.on("LearnedSkills", _on_learned_skills)
	router.on("SkillLearned", _on_skill_learned)
	router.on("BuffCatalog", _on_buff_catalog)
	router.on("DiscoveryLog", _on_discovery_log)
	router.on("DiscoveryUnlocked", _on_discovery_unlocked)
	router.on("AchievementLog", _on_achievement_log)
	router.on("AchievementUnlocked", _on_achievement_unlocked)
	router.on("ManaUpdate", _on_mana_update)
	router.on("ExpUpdate", _on_exp_update)
	router.on("LevelUp", _on_level_up)
	router.on("AutoBattleStatus", _on_auto_battle_status)
	router.on("SessionReplaced", _on_session_replaced)


func _on_inventory(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	_s.state.inventory.set_all(p.get("items"), p.get("stats"))


## Owner-only: { objectId, templateId, name, cooldownMs, cooldownGroup, healed }, a use went through. Starts the group's cooldown
## overlay (display only) and flashes "<name>: +<healed> HP" when the item healed (`healed` is the HP actually gained; absent = 0);
## the refreshed Inventory follows. The ActorHealed that comes with it only moves the HP bar.
func _on_item_used(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	var item_name := Wire.text(p, "name")
	_s.state.inventory.note_used(item_name, Wire.text(p, "cooldownGroup"), Wire.num(p, "cooldownMs"), Clock.server_now_ms())
	var healed := int(Wire.num(p, "healed"))
	if healed > 0:
		_s.state.hotbar.flash(ItemUseText.used_text(item_name, healed))


## Owner-only: { objectId, reason: "cooldown"|"dead"|"notUsable"|"fullHp" }, nothing was consumed. The flash line says why.
func _on_item_use_rejected(msg: Dictionary) -> void:
	_s.state.hotbar.flash(ItemUseText.rejection_text(Wire.text(msg.get("payload", {}), "reason")))


func _on_gold_update(msg: Dictionary) -> void:
	_s.state.self_player.set_gold(int(Wire.num(msg.get("payload", {}), "gold")))


## Sent once per connection right after the rest of the post-Spawned initial burst; payload is the raw array of
## every SkillCastTemplate.
func _on_skill_catalog(msg: Dictionary) -> void:
	_s.state.hotbar.set_catalog(msg.get("payload"))


## Owner-only: { skills: [templateId] }, the whole list of player skills the character knows, right after SkillCatalog in the
## spawn burst and again after every change (a level-up unlock, a quest grant). Replaces the model's copy.
func _on_learned_skills(msg: Dictionary) -> void:
	_s.state.hotbar.set_learned(msg.get("payload", {}).get("skills"))


## Owner-only: { skillId, name, source: "level"|"quest", level }, a one-shot notice for the ceremony (a fresh LearnedSkills follows).
func _on_skill_learned(msg: Dictionary) -> void:
	_s.state.hotbar.note_learned(msg.get("payload", {}))


## Owner-only: { total, discovered, entries: [{ id, name, xp, discovered }] }, in the spawn burst and after every change. Replaces the list.
func _on_discovery_log(msg: Dictionary) -> void:
	_s.state.discovery.set_discovery_log(msg.get("payload", {}))


## Owner-only one-shot: { id, name, xp }, a discovery was just made (a fresh DiscoveryLog follows). The ceremony line says it.
func _on_discovery_unlocked(msg: Dictionary) -> void:
	_s.state.discovery.note_discovery(msg.get("payload", {}))


## Owner-only: { entries: [{ id, name, description, unlocked, title }] }, in the spawn burst and after every change. Replaces the list.
func _on_achievement_log(msg: Dictionary) -> void:
	_s.state.discovery.set_achievement_log(msg.get("payload", {}))


## Owner-only one-shot: { id, name, title }, an achievement was just earned (a fresh AchievementLog follows).
func _on_achievement_unlocked(msg: Dictionary) -> void:
	_s.state.discovery.note_achievement(msg.get("payload", {}))


## Sent once per connection alongside SkillCatalog: every known buff's { buffId, name, tooltipLines }. Just a lookup
## table update, no re-render needed (it arrives before any buff could realistically be on screen).
func _on_buff_catalog(msg: Dictionary) -> void:
	_s.state.buff_catalog.set_catalog(msg.get("payload"))


## Owner-only: only ever arrives for the local player's own mana.
func _on_mana_update(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	_s.state.self_player.set_mana(Wire.num(p, "mp"), Wire.num(p, "maxMp"))


## Owner-only: the private exp/expToNext half (level also rides along on every PlayerSpawn as public info).
func _on_exp_update(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	_s.state.self_player.set_experience(int(Wire.num(p, "level", 1.0)), Wire.num(p, "exp"), Wire.num(p, "expToNext", 100.0), int(Wire.num(p, "maxLevel", -1.0)))


## Owner-only flourish trigger: the actual level/exp values already arrived via ExpUpdate.
func _on_level_up(_msg: Dictionary) -> void:
	_s.state.self_player.level_up.emit()


## Owner-only: what the server-side Auto-battle is doing, sent on every toggle, on every change and once after Spawned.
## AutoBattleLink decides what it means (an answer, a stop, a character that was left fighting).
func _on_auto_battle_status(msg: Dictionary) -> void:
	_s.auto_battle.on_status(msg.get("payload", {}))


## Sent to the connection that lost the character to a newer login, right before the server closes it.
func _on_session_replaced(_msg: Dictionary) -> void:
	_s.session_replaced.emit()
