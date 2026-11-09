class_name PhoneHud
extends RefCounted
## The HUD's arrangement for the phone layout (Config.phone_layout, ViewScale): a viewport of about 560 x 1200 logical px (portrait) or 780 x 360
## (landscape) instead of the desktop's 1600 x 900. The desktop HUD hangs every widget on a screen corner with fixed offsets, which at 560 px wide would
## pile them on top of each other (and a 17-slot hotbar is 1050 px wide), so here:
##   - the hotbar WRAPS into rows of 48 px slots across the width and sits at the very bottom (HotbarView, `wrap_width`);
##   - the stick, the Auto buttons, the guest nag, the chat and the autopilot badge stack up from the top of the hotbar, the stick and chat in the left
##     column, the buttons and the nag in the right one;
##   - the target panel moves under the player status so it cannot reach the top bar's buttons.
## `layout` is pure (testable); `apply` writes it into a GameHud's nodes. Called again whenever the viewport or the hotbar changes.

const SLOT_PX := 48.0
const SLOT_GAP := 6.0
const MARGIN := 12.0
const GAP := 8.0
## Designed heights of the stacked widgets (their scenes' own).
const STICK_PX := 200.0
const CHAT_H := 160.0
const CONTROLS_H := 56.0
const NAG_H := 48.0
const BADGE_H := 28.0
## The chat is dropped when less than this much of the screen's height is left above the stack that has to stay (the top bar and status need ~130).
const TOP_RESERVE := 140.0


## Slots that fit in one row of a viewport `width` wide.
static func slots_per_row(width: float) -> int:
	return maxi(1, floori((width - 2.0 * MARGIN + SLOT_GAP) / (SLOT_PX + SLOT_GAP)))


static func hotbar_rows(width: float, slot_count: int) -> int:
	return maxi(1, ceili(float(maxi(slot_count, 1)) / float(slots_per_row(width))))


## Height of the wrapped slot rows.
static func hotbar_height(width: float, slot_count: int) -> float:
	var rows := hotbar_rows(width, slot_count)
	return rows * SLOT_PX + (rows - 1) * SLOT_GAP


## Where everything goes for a viewport of `size` logical px and `slot_count` hotbar slots. Distances are from the BOTTOM edge (the bottom of the
## widget), so each entry is a `bottom` value except the ones named otherwise.
static func layout(size: Vector2, slot_count: int) -> Dictionary:
	var hotbar_h := hotbar_height(size.x, slot_count)
	var stack := MARGIN + hotbar_h + GAP   # the first free line above the hotbar
	var chat_bottom := stack + STICK_PX + GAP
	var badge_bottom := chat_bottom + CHAT_H + GAP
	var chat_fits := size.y - (chat_bottom + CHAT_H) >= TOP_RESERVE
	return {
		"hotbar_width": size.x - 2.0 * MARGIN,
		"hotbar_bottom": MARGIN,
		"stick_bottom": stack,
		"chat_bottom": chat_bottom,
		"chat_visible": chat_fits,
		"nag_bottom": stack,
		"controls_bottom": stack + NAG_H + GAP,
		"badge_bottom": badge_bottom if chat_fits else chat_bottom,
	}


## Writes `layout` into the HUD's nodes. Anchors stay the desktop ones (bottom-left / bottom-right / top-left), only the offsets change.
static func apply(hud: GameHud, size: Vector2) -> void:
	var l := layout(size, hud.hotbar.slot_count())
	hud.hotbar.set_wrap_width(l["hotbar_width"])
	hud.hotbar.offset_bottom = -float(l["hotbar_bottom"])
	_bottom_left(hud.stick, l["stick_bottom"], STICK_PX, STICK_PX)
	_bottom_left(hud.chat_panel, l["chat_bottom"], CHAT_H + 28.0, hud.chat_panel.custom_minimum_size.x)
	hud.chat_panel.visible = l["chat_visible"]
	_bottom_left(hud.autopilot_badge, l["badge_bottom"], BADGE_H, 200.0)
	_bottom_right(hud.guest_nag, l["nag_bottom"], NAG_H, 288.0)
	_bottom_right(hud.controls_panel, l["controls_bottom"], CONTROLS_H, 288.0)
	var target := hud.target_panel
	target.anchor_left = 0.0
	target.anchor_right = 0.0
	target.offset_left = MARGIN
	target.offset_right = MARGIN + 220.0
	target.offset_top = 84.0
	target.offset_bottom = 132.0
	hud.buff_bar.offset_top = 140.0


static func _bottom_left(control: Control, bottom: float, height: float, width: float) -> void:
	control.offset_left = MARGIN
	control.offset_right = MARGIN + width
	control.offset_bottom = -bottom
	control.offset_top = -bottom - height


static func _bottom_right(control: Control, bottom: float, height: float, width: float) -> void:
	control.offset_right = -MARGIN
	control.offset_left = -MARGIN - width
	control.offset_bottom = -bottom
	control.offset_top = -bottom - height
