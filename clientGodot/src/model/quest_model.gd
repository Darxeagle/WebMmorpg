class_name QuestModel
extends RefCounted
## Quest state: the NPC dialogue currently open (NpcDialogue) and the player's whole quest log (QuestLog).

signal dialogue_changed
signal log_changed

# --- Dialogue: whichever NPC's quest window is open (npc_id == Wire.NO_ID when none). ---
var npc_id: int = Wire.NO_ID
var npc_name: String = ""
var is_merchant := false
## A quest may have no objective (objectiveKind "None", objectiveTargetName empty, progress/target 0/0, readyToTurnIn true from the
## accept): views ask QuestObjectiveText.has_objective instead of reading these fields.
## Offer-only entries: { questId, name, description, minLevel, meetsLevel, text, imageLink, objectiveKind,
## objectiveTargetName, rewardGold, rewardExp, rewardItemName, rewardItemCount, rewardSkillName, repeatable }. `text`/`imageLink` are
## the WoW-style spoken offer + scene art and are usually absent; `repeatable` (a bounty) is additive: absent reads false
## (QuestObjectiveText.is_repeatable).
var offerable: Array = []
## Accepted quests THIS NPC finishes (it can differ from the giver): { questId, name, description, objectiveKind,
## objectiveTargetName, progress, target, readyToTurnIn, rewardGold, rewardExp, rewardItemName, rewardItemCount, rewardSkillName,
## completionText (prose, only when ready, may be absent), turnInNpcName }. The last three are absent on an older server.
var active: Array = []

# --- Quest log: the player's whole list; also the right-hand HUD tracker's data source (Active filter). ---
## Each: { questId, name, description, state: 'Active'|'Completed', objectiveKind, objectiveTargetName, progress, target,
## turnInNpcName, readyToTurnIn, repeatable, timesCompleted } (the last four are absent on an older server: false / 0). A
## handed-in repeatable quest stays here as 'Completed' until it is accepted again; the tracker (Active only) never lists it.
var log: Array = []


func has_dialogue() -> bool:
	return npc_id != Wire.NO_ID


func set_dialogue(p: Dictionary) -> void:
	npc_id = Wire.id(p.get("npcId", Wire.NO_ID))
	npc_name = String(p.get("npcName", "") if p.get("npcName") != null else "")
	is_merchant = bool(p.get("isMerchant", false))
	offerable = p.get("offerable", []) if p.get("offerable") is Array else []
	active = p.get("active", []) if p.get("active") is Array else []
	dialogue_changed.emit()


func clear_dialogue() -> void:
	npc_id = Wire.NO_ID
	npc_name = ""
	is_merchant = false
	offerable = []
	active = []
	dialogue_changed.emit()


## NpcDialogueClose: the server accepted/completed a quest through this NPC's window. Closes the dialogue only when it is
## the one open for `id` (a window already opened for another NPC stays). Returns whether it closed.
func close_dialogue_of(id: int) -> bool:
	if not has_dialogue() or npc_id != id:
		return false
	clear_dialogue()
	return true


func set_log(p: Dictionary) -> void:
	log = p.get("quests", []) if p.get("quests") is Array else []
	log_changed.emit()


func clear_log() -> void:
	log = []
	log_changed.emit()


func active_quests() -> Array:
	return log.filter(func(q): return String(q.get("state", "")) == "Active")
