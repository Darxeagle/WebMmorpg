class_name SkillUiMath
extends RefCounted
## Pure timing/placement math behind the skill hotbar's cooldown overlay, the buff rows, the ground-target
## aiming reticle and the impact flashes. All timestamps are server-clock milliseconds.

## Friendly labels for a buff carrying a server-tagged StatusEffectKind (see BuffApplied): frost_nova's landed
## "root" buff reads as "Rooted" instead of the bare internal buffId. Keyed off the wire name so ANY current or
## future skill-authored buff wearing one of these tags is labeled consistently, with no per-buffId allowlist.
const STATUS_EFFECT_LABELS := {
	"Root": "Rooted",
	"Fear": "Feared",
	"Charging": "Charging",
	"Slow": "Slowed",
}


## Cooldown remaining for one hotbar slot, anchored on CastStarted's castStart (a skill's cooldown is reserved
## the instant the cast begins). Returns { remaining_ms, ratio } or an empty Dictionary once the slot is ready.
static func compute_cooldown_remaining(cast_start_ms: float, cooldown_ms: float, server_now: float) -> Dictionary:
	if cast_start_ms < 0.0 or cooldown_ms <= 0.0:
		return {}
	var ready_at := cast_start_ms + cooldown_ms
	if server_now >= ready_at:
		return {}
	var remaining := ready_at - server_now
	return {"remaining_ms": remaining, "ratio": clampf(remaining / cooldown_ms, 0.0, 1.0)}


## Same contract for one buff row, anchored on BuffApplied's own appliedAt/expiresAt pair.
static func compute_buff_remaining(applied_at_ms: float, expires_at_ms: float, server_now: float) -> Dictionary:
	var total := expires_at_ms - applied_at_ms
	if total <= 0.0 or server_now >= expires_at_ms:
		return {}
	var remaining := expires_at_ms - server_now
	return {"remaining_ms": remaining, "ratio": clampf(remaining / total, 0.0, 1.0)}


## A ground-targeted skill's aiming preview: the skill's catalog radius at wherever the cursor is in world space.
## Returns {} when no skill is armed.
static func compute_ground_target_preview(skill: Dictionary, world_pos: Vector2) -> Dictionary:
	if skill.is_empty():
		return {}
	return {"x": world_pos.x, "y": world_pos.y, "radius": float(skill.get("radius", 0.0))}


## Dash count of the aiming reticle's ring: one dash per ~9 px of circumference, at least 8 (the ground marker shader
## draws the first 5/9 of each period, its dash_fill default).
static func aim_dash_count(radius: float) -> int:
	return maxi(8, int(TAU * radius / 9.0))


## A skill impact flash (SkillEffectShown: { radius, expiresAt, durationMs } in px / server ms) at `now_ms`: it grows from
## 40% to 100% of its radius while its alpha falls from 0.8 to 0. Returns { radius, alpha }, or {} once expired.
static func compute_burst(burst: Dictionary, now_ms: float) -> Dictionary:
	var expires := float(burst.get("expiresAt", 0.0))
	if now_ms >= expires:
		return {}
	var total := maxf(1.0, float(burst.get("durationMs", 0.0)))
	var progress := clampf(1.0 - (expires - now_ms) / total, 0.0, 1.0)
	return {"radius": float(burst.get("radius", 0.0)) * (0.4 + 0.6 * progress), "alpha": 0.8 * (1.0 - progress)}


## "Rooted" for a tagged status effect, or "" for a plain buff (callers then fall back to the raw buffId).
static func status_effect_label(status_effect: String) -> String:
	return STATUS_EFFECT_LABELS.get(status_effect, "")


## Level label's x just left of the HP bar's own left edge (the bar is `bar_width` wide, centered on `bar_center_x`).
static func level_label_x(bar_center_x: float, bar_width: float = 28.0, gap: float = 6.0) -> float:
	return bar_center_x - bar_width / 2.0 - gap
