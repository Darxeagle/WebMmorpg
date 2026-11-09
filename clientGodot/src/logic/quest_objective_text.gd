class_name QuestObjectiveText
extends RefCounted
## Objective kind -> {verb, any} map for stating a quest's concrete objective target. Track has no entry: its
## objective is a signpost group, not one named NPC/item/resource-node. Shared by the quest window, the quest log
## and the HUD tracker so "Kill: Keltir" reads identically everywhere. The table is English like the rest of the window texts.
## `any` is what the objective reads when the server names no target ("Sell: any item"); "" means the kind always names its
## target (no "any" text, the label stays ""). Equip / UseSkill / Sell / Buy / Craft are the newer kinds with an `any` text - and
## such a quest still HAS an objective (a counter and a progress bar). EnterZone always names its zone.
## A quest may have NO objective (objectiveKind "None": "go and hand this to X"; progress/target are 0/0 and unreliable,
## readyToTurnIn is true from the accept): `has_objective` is the one test, and every view hides its objective line, progress
## bar and "0/0" for such a quest.

## A repeatable quest (a bounty from a board NPC, `repeatable` on the QuestLog / NpcDialogue entries) wears this tag in the log, the
## dialogue window and the tracker; once handed in it reads REPEATABLE_DONE_TODAY in the log (and is not in the tracker).
const REPEATABLE_TAG := "Повторяемое"
const REPEATABLE_DONE_TODAY := "Выполнено сегодня"

const OBJECTIVE_KINDS := {
	"Kill": {"verb": "Kill", "any": ""},
	"Gather": {"verb": "Gather", "any": ""},
	"Collect": {"verb": "Collect", "any": ""},
	"Talk": {"verb": "Talk to", "any": ""},
	"Equip": {"verb": "Equip", "any": "any item"},
	"UseSkill": {"verb": "Use", "any": "any skill"},
	"Sell": {"verb": "Sell", "any": "any item"},
	"Buy": {"verb": "Buy", "any": "any item"},
	"Craft": {"verb": "Craft", "any": "any item"},
	"EnterZone": {"verb": "Reach", "any": ""},
}


## False for a quest with no objective: kind "None", or a kind this client does not know that names no target. An absent
## kind (older server), Track (a signpost group, no name) and every kind in OBJECTIVE_KINDS still count as an objective: they
## carry progress/target (a null target name on a newer kind means "any").
static func has_objective(q: Dictionary) -> bool:
	var kind := Wire.text(q, "objectiveKind")
	if kind == "None":
		return false
	if kind == "" or kind == "Track" or OBJECTIVE_KINDS.has(kind):
		return true
	return Wire.text(q, "objectiveTargetName") != ""


## "Kill: Keltir" for a quest carrying a resolved objectiveTargetName, else "" (Track, or the server couldn't
## resolve a name); a newer kind with no name reads "Sell: any item". Callers decide what to do with ""; this never invents
## a placeholder.
static func objective_target_label(q: Dictionary) -> String:
	if not has_objective(q):
		return ""
	var kind := String(q.get("objectiveKind", ""))
	var target_name: Variant = q.get("objectiveTargetName")
	if target_name == null or String(target_name) == "":
		var entry: Dictionary = OBJECTIVE_KINDS.get(kind, {})
		var any_text: String = entry.get("any", "")
		return "%s: %s" % [entry["verb"], any_text] if any_text != "" else ""
	var verb: String = OBJECTIVE_KINDS.get(kind, {}).get("verb", "Target")
	return "%s: %s" % [verb, target_name]


## "Kill: Keltir (0/3)", or a bare "(0/3)" when there's no resolved target. HUD tracker line. A quest with no objective reads
## "Turn in to Weaver Edda" (never "(0/0)"), or "" when even the finisher is unknown.
static func tracker_text(q: Dictionary) -> String:
	if not has_objective(q):
		return log_turn_in_hint(q)
	var label := objective_target_label(q)
	var prefix := label + " " if label != "" else ""
	return "%s(%s/%s)" % [prefix, Fmt.num(q.get("progress", 0)), Fmt.num(q.get("target", 0))]


## "Reward: 50 exp, 20 gold, Wolf Pelt x3, Навык: Heroic Strike", or "" when the quest has no reward set (0 = unused). The
## skill part reads `rewardSkillName` (the name of the skill the turn-in teaches; absent or null on a quest that teaches none).
static func reward_line(q: Dictionary) -> String:
	var parts: Array = []
	if float(q.get("rewardExp", 0)) > 0.0:
		parts.append("%s exp" % Fmt.num(q["rewardExp"]))
	if float(q.get("rewardGold", 0)) > 0.0:
		parts.append("%s gold" % Fmt.num(q["rewardGold"]))
	var item_name: Variant = q.get("rewardItemName")
	if item_name != null and String(item_name) != "":
		parts.append("%s x%s" % [item_name, Fmt.num(q.get("rewardItemCount", 1))])
	var skill_name := Wire.text(q, "rewardSkillName")
	if skill_name != "":
		parts.append("Навык: %s" % skill_name)
	return "Reward: %s" % ", ".join(parts) if not parts.is_empty() else ""


## "Report to Weaver Edda" for an accepted quest in the NPC dialogue whose finisher (`turnInNpcName`) is somebody other than
## the NPC whose window is open; "" when the field is absent, empty or names this very NPC.
static func report_hint(q: Dictionary, here_npc_name: String) -> String:
	var turn_in := Wire.text(q, "turnInNpcName")
	if turn_in == "" or turn_in == here_npc_name:
		return ""
	return "Report to %s" % turn_in


## "Hand in to Weaver Edda" for an OFFERED quest whose finisher (`turnInNpcName`) is somebody other than the NPC whose window is
## open; "" when the field is absent, empty or names this very NPC.
static func hand_in_hint(q: Dictionary, here_npc_name: String) -> String:
	var turn_in := Wire.text(q, "turnInNpcName")
	if turn_in == "" or turn_in == here_npc_name:
		return ""
	return "Hand in to %s" % turn_in


## True for a repeatable quest (a bounty): `repeatable` is additive, so an absent or null flag reads false.
static func is_repeatable(q: Dictionary) -> bool:
	return Wire.flag(q, "repeatable")


## The small tag every quest view shows on a repeatable quest, "" otherwise.
static func repeatable_tag(q: Dictionary) -> String:
	return REPEATABLE_TAG if is_repeatable(q) else ""


## The state word of a Completed quest in the log: a handed-in repeatable stays in the log as Completed until the board offers it
## again on a later UTC day, so it reads "Выполнено сегодня"; any other completed quest keeps the generic "completed".
static func completed_status(q: Dictionary) -> String:
	return REPEATABLE_DONE_TODAY if is_repeatable(q) else "completed"


## "Выполнено 3 раза" for a completed repeatable quest handed in more than once (`timesCompleted` is additive: absent reads 0), else "".
static func times_completed_line(q: Dictionary) -> String:
	if not is_repeatable(q) or String(q.get("state", "")) != "Completed":
		return ""
	var n := int(Wire.num(q, "timesCompleted"))
	if n <= 1:
		return ""
	var mod100 := n % 100
	var mod10 := n % 10
	var word := "раза" if mod10 >= 2 and mod10 <= 4 and (mod100 < 12 or mod100 > 14) else "раз"
	return "Выполнено %d %s" % [n, word]


## The quest log's hand-in line: "Turn in to Weaver Edda" once the quest is ready, "Report to Weaver Edda" while it is not,
## "Ready to turn in" for a ready quest whose finisher is unknown (older server), "" otherwise. A completed repeatable quest
## carries its times-completed line here instead (the one spot a Completed card has for a muted line).
static func log_turn_in_hint(q: Dictionary) -> String:
	if String(q.get("state", "")) == "Completed":
		return times_completed_line(q)
	var turn_in := Wire.text(q, "turnInNpcName")
	if Wire.flag(q, "readyToTurnIn"):
		return "Turn in to %s" % turn_in if turn_in != "" else "Ready to turn in"
	return "Report to %s" % turn_in if turn_in != "" else ""


## Progress ratio 0..1 for a quest object, or -1 when it has no `target` (a not-yet-accepted offer) or no objective at all.
static func progress_ratio(q: Dictionary) -> float:
	if q.get("target") == null or not has_objective(q):
		return -1.0
	var target := float(q["target"])
	if target <= 0.0:
		return 0.0
	return clampf(float(q.get("progress", 0)) / target, 0.0, 1.0)
