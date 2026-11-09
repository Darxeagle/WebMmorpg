class_name ItemIcons
extends RefCounted
## One emoji per item TemplateId (server/src/Data/config/items.json is the authoritative list). Purely a client
## presentation detail, so a new item just needs a line here. Falls back to a generic icon by EquipSlot, then a
## plain box, so a new item template never renders blank while waiting for its own entry.
##
## Note: emoji rely on the OS font fallback (works on Windows/macOS/Linux desktop; a web export has no system
## fonts, so swap these for real icon textures there).

const ICONS := {
	1: "🧪",   # Health Potion
	2: "🗡️",  # Short Sword
	3: "🧥",   # Leather Armor
	4: "🔪",   # Rusty Dagger
	5: "⚔️",  # Iron Sword
	6: "🪓",   # Battle Axe
	7: "🏹",   # Wooden Bow
	8: "🔱",   # Steel Spear
	9: "👘",   # Cloth Robe
	10: "🔗",  # Chainmail
	11: "🛡️", # Plate Armor
	12: "🛡️", # Wooden Shield
	13: "⛑️", # Iron Helmet
	14: "🪵",  # Wood Log
	15: "🪨",  # Iron Ore
	16: "⚫",  # Coal
	17: "📖",  # Moldy Recipe Book
	18: "🔪",  # Charred Cleaver
	19: "🧥",  # Scorched Apron
	20: "🥚",  # Cracked Dragon Egg Shard
	21: "🧤",  # Cinderscale Bracer
	22: "🦷",  # Emberrot Fang
	23: "🍴",  # Rusted Pitchfork
	24: "🎃",  # Scarecrow-Stitched Jerkin
	25: "🏮",  # Blessed Lantern Oil
	26: "📜",  # Torn Ledger Page
	27: "🌾",  # Harvest Reaper's Sickle
}

const EQUIP_SLOT_FALLBACK := {"Weapon": "⚔️", "Armor": "🛡️"}


static func icon(item: Dictionary) -> String:
	var template_id := int(item.get("templateId", -1))
	if ICONS.has(template_id):
		return ICONS[template_id]
	return EQUIP_SLOT_FALLBACK.get(String(item.get("equipSlot", "")), "📦")
