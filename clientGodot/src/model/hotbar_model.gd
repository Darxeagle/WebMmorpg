class_name HotbarModel
extends RefCounted
## Skill hotbar state: the SkillCatalog (server-sourced, static per session), which of its skills the character has
## learned (LearnedSkills, replaced as a whole whenever it changes) plus each slot's local cooldown-countdown anchor.
##
## What the bar shows (displayed_skills): a learned skill (usable); a skill with `unlockLevel` > 0 that is not learned yet
## (a locked slot, "Ур. N"); nothing else - a grant-only skill (`unlockLevel` -1) stays hidden until it is learned, and the
## auto-attack swings and monster skills are not the player's to cast. A server that sends no LearnedSkills at all (an older
## one) leaves the fallback: every catalog entry is shown and usable, none locked - the behaviour from before skills unlocked.
##
## A cooldown anchor is set the moment CastStarted arrives for a skill *we* cast: the slot is "on cooldown"
## until castStart + that skill's own cooldownMs elapses, which the hotbar view recomputes every frame with
## SkillUiMath.compute_cooldown_remaining (timestamp-driven, no countdown timer).

signal changed
## Brief ephemeral feedback ("No target", "Not enough mana"...), shown as a fading line above the hotbar.
signal flash_requested(text: String)
## The server announced a newly learned skill (SkillLearned): { templateId, name, source: "level"|"quest", level }. The
## ceremony (toast, slot pulse, hint) listens; the state itself arrives through learn / set_learned.
signal skill_learned(skill: Dictionary)

## SkillCatalog `class` values that are not a hotbar skill of the player's (see is_manual_skill).
const CLASS_COMBAT := "Combat"
const CLASS_MONSTER := "Monster"

## SkillCatalog entries sorted by templateId: the hotbar slot order (displayed_skills is the part of it the bar shows).
var skills: Array = []
## templateId -> { castStart: float, cooldownMs: float }
var cooldown_start: Dictionary = {}
## The templateIds the character has learned, ascending. Meaningful only once has_learned_list() is true.
var learned: Array[int] = []
var _has_learned_list := false


func set_catalog(entries: Variant) -> void:
	var list: Array = (entries as Array).duplicate() if entries is Array else []
	list.sort_custom(func(a, b): return int(a.get("templateId", 0)) < int(b.get("templateId", 0)))
	skills = list
	changed.emit()


## Replaces the learned set with the server's whole list (ids may arrive as floats). Announces a change only when the set
## really differs, so the LearnedSkills that follows a SkillLearned does not rebuild the bar a second time.
func set_learned(ids: Variant) -> void:
	var list: Array[int] = []
	if ids is Array:
		for entry in ids:
			var id := Wire.id(entry)
			if id > 0 and not list.has(id):
				list.append(id)
	list.sort()
	if _has_learned_list and list == learned:
		return
	_has_learned_list = true
	learned = list
	changed.emit()


## Adds one skill to the learned set (a SkillLearned; the full list follows). No-op before any LearnedSkills arrived: the
## fallback already treats every skill as learned, and one id must not turn it into a one-skill list.
func learn(template_id: int) -> void:
	if not _has_learned_list or learned.has(template_id):
		return
	learned.append(template_id)
	learned.sort()
	changed.emit()


## SkillLearned: the set is brought up to date, then the ceremony may run. `payload` is { skillId, name, source, level }.
func note_learned(payload: Dictionary) -> void:
	var id := Wire.id(payload.get("skillId", 0))
	if id <= 0:
		return
	learn(id)
	var skill_name := String(payload.get("name", ""))
	if skill_name == "":
		skill_name = String(get_skill(id).get("name", ""))
	skill_learned.emit({
		"templateId": id, "name": skill_name,
		"source": String(payload.get("source", "")), "level": int(Wire.num(payload, "level")),
	})


## Whether a LearnedSkills packet has arrived since the last clear(); without one every catalog skill counts as learned.
func has_learned_list() -> bool:
	return _has_learned_list


func is_learned(template_id: int) -> bool:
	if not _has_learned_list:
		return not get_skill(template_id).is_empty()
	return learned.has(template_id)


## The level a not yet learned skill opens at (the slot is shown locked with it); 0 when it is learned, grant-only or unknown.
func locked_level(template_id: int) -> int:
	if is_learned(template_id):
		return 0
	return maxi(int(get_skill(template_id).get("unlockLevel", 0)), 0)


## "Откроется на уровне N": what a locked slot says when pressed (the flash) and in its tooltip.
static func unlock_text(level: int) -> String:
	return "Откроется на уровне %d" % level


## "Ур. N": the short form on a locked slot.
static func unlock_label(level: int) -> String:
	return "Ур. %d" % level


## The catalog entries the bar draws, in slot order (the number keys count these): see the header. With a learned list a skill is
## shown when learned or when it opens at a level; only player skills are ever learned or carry an unlockLevel (the auto-attack
## swings and monster skills have 0), so no is_manual_skill check is needed here.
func displayed_skills() -> Array:
	if not _has_learned_list:
		return skills
	return skills.filter(func(skill: Dictionary):
		return learned.has(int(skill.get("templateId", 0))) or int(skill.get("unlockLevel", 0)) > 0)


## The slot (0-based, among displayed_skills) a skill sits in, -1 when it has none.
func slot_index(template_id: int) -> int:
	var shown := displayed_skills()
	for i in shown.size():
		if int(shown[i].get("templateId", -1)) == template_id:
			return i
	return -1


## The skills the player may use now: the learned manual skills (every manual catalog skill in the fallback). Auto-battle's
## skill list and the Settings checkboxes show these.
func usable_skills() -> Array:
	return skills.filter(func(skill: Dictionary):
		var id := int(skill.get("templateId", 0))
		return is_manual_skill(id) and is_learned(id))


func get_skill(template_id: int) -> Dictionary:
	for s in skills:
		if int(s.get("templateId", -1)) == template_id:
			return s
	return {}


## Whether a skill is one the player casts from the hotbar. The catalog also carries the auto-attack swings (Class
## "Combat": real casts too, but not the player's choice) and the skills monsters use (Class "Monster": never the
## player's). An id the catalog does not know counts as not manual.
func is_manual_skill(template_id: int) -> bool:
	var skill := get_skill(template_id)
	if skill.is_empty():
		return false
	var skill_class := String(skill.get("class", ""))
	return skill_class != CLASS_COMBAT and skill_class != CLASS_MONSTER


func start_cooldown(template_id: int, cast_start: float, cooldown_ms: float) -> void:
	cooldown_start[template_id] = {"castStart": cast_start, "cooldownMs": cooldown_ms}


func flash(text: String) -> void:
	flash_requested.emit(text)


func clear() -> void:
	skills = []
	learned = []
	_has_learned_list = false
	cooldown_start.clear()
	changed.emit()
