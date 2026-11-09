class_name DiscoveryText
extends RefCounted
## The player-visible lines of the journal (the discovery log and the achievements) that code builds, in one place (the window's fixed
## labels are authored in discovery_modal.tscn and top_bar.tscn). Russian: the owner's choice for
## the onboarding windows (DECISIONS.md Q1). Pure: the window, its cards and the toasts all read these.

const EMPTY_DISCOVERIES := "Пока нет записей об открытиях"
const EMPTY_ACHIEVEMENTS := "Пока нет достижений"


## The state line of a discovery card: "Открыто · +25 XP" / "Не открыто · +25 XP" (the reward is shown either way: it says what the
## undiscovered one is worth).
static func discovery_state(entry: Dictionary) -> String:
	var reward := "+%d XP" % int(Wire.num(entry, "xp"))
	return ("Открыто · %s" if Wire.flag(entry, "discovered") else "Не открыто · %s") % reward


static func achievement_state(entry: Dictionary) -> String:
	return "Получено" if Wire.flag(entry, "unlocked") else "Не получено"


## "Титул: Следопыт", or "" when the achievement grants none.
static func title_line(entry: Dictionary) -> String:
	var title := Wire.text(entry, "title")
	return "" if title == "" else "Титул: %s" % title


## DiscoveryUnlocked -> the ceremony line. The packet's xp is what the server ACTUALLY paid (0 at the level cap): the XP part shows only
## when it is positive, so the line then names the place only. (A log card's xp is the nominal value, see discovery_state.)
static func discovery_toast(entry: Dictionary) -> String:
	var text := "Открыто: %s" % Wire.text(entry, "name")
	var xp := int(Wire.num(entry, "xp"))
	return "%s (+%d XP)" % [text, xp] if xp > 0 else text


## AchievementUnlocked -> the ceremony line; the title it grants, if any, follows in brackets.
static func achievement_toast(entry: Dictionary) -> String:
	var text := "Достижение: %s" % Wire.text(entry, "name")
	var title := Wire.text(entry, "title")
	return text if title == "" else "%s (титул: %s)" % [text, title]
