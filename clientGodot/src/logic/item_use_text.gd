class_name ItemUseText
extends RefCounted
## Every player-visible line of using an item, in one place (Russian: the owner's choice for the first hour, DECISIONS.md Q1).
## Pure: the flash line of the hotbar and the Use button read these.

## ItemUseRejected.reason -> the line. An unknown reason reads as "not usable".
const REJECTION_TEXTS := {
	"cooldown": "Рано: зелье ещё не готово",
	"dead": "Нельзя: вы мертвы",
	"notUsable": "Это нельзя использовать",
	"fullHp": "Здоровье уже полное",
}
## The quick-use key with nothing usable in the bag.
const NOTHING_TO_USE := "Нечего использовать"
## The Use button.
const BUTTON_LABEL := "Использовать"


static func rejection_text(reason: String) -> String:
	return REJECTION_TEXTS.get(reason, REJECTION_TEXTS["notUsable"])


## "Health Potion: +50 HP", the report of a use (the amount is the ActorHealed that followed it).
static func used_text(item_name: String, amount: int) -> String:
	return "%s: +%d HP" % [item_name, amount]


## The Use button's text: the plain label, or the label with the seconds left while the item's group is cooling down.
static func button_text(remaining_ms: float) -> String:
	if remaining_ms <= 0.0:
		return BUTTON_LABEL
	return "%s (%d с)" % [BUTTON_LABEL, ceili(remaining_ms / 1000.0)]
