// Pure timing / placement math behind the skill hotbar's cooldown overlay, the buff rows, the ground-target aiming
// reticle and the impact flashes. All timestamps are server-clock milliseconds. Port of skill_ui_math.gd (the old
// client's SkillUiMath.js plus the helpers Godot added). "Nothing to show" is null.

import { num, seconds } from './fmt.js';

function clamp01(t) {
    return Math.max(0, Math.min(1, t));
}

/**
 * Friendly labels for a buff carrying a server-tagged StatusEffectKind (see BuffApplied): frost_nova's landed "root"
 * buff reads as "Rooted" instead of the bare internal buffId. Keyed off the wire name so ANY skill-authored buff
 * wearing one of these tags is labeled consistently, with no per-buffId allowlist.
 */
export const STATUS_EFFECT_LABELS = Object.freeze({
    Root: 'Rooted',
    Fear: 'Feared',
    Charging: 'Charging',
    Slow: 'Slowed',
    Stun: 'Stunned',
});

/**
 * Cooldown remaining for one hotbar slot, anchored on CastStarted's castStart (a skill's cooldown is reserved the
 * instant the cast begins). Returns `{ remainingMs, ratio }`, or null once the slot is ready.
 */
export function computeCooldownRemaining(castStartMs, cooldownMs, serverNow) {
    if (castStartMs == null || cooldownMs == null || castStartMs < 0 || cooldownMs <= 0) return null;
    const readyAt = castStartMs + cooldownMs;
    if (serverNow >= readyAt) return null;
    const remainingMs = readyAt - serverNow;
    return { remainingMs, ratio: clamp01(remainingMs / cooldownMs) };
}

/** Same contract for one buff row, anchored on BuffApplied's own appliedAt / expiresAt pair. */
export function computeBuffRemaining(appliedAtMs, expiresAtMs, serverNow) {
    if (appliedAtMs == null || expiresAtMs == null) return null;
    const total = expiresAtMs - appliedAtMs;
    if (total <= 0 || serverNow >= expiresAtMs) return null;
    const remainingMs = expiresAtMs - serverNow;
    return { remainingMs, ratio: clamp01(remainingMs / total) };
}

/**
 * A ground-targeted skill's aiming preview: the skill's catalog radius at wherever the cursor is in world space.
 * Returns null when no skill is armed (null or an empty object, as in Godot).
 */
export function computeGroundTargetPreview(skill, worldX, worldY) {
    if (!skill || Object.keys(skill).length === 0) return null;
    return { x: worldX, y: worldY, radius: Number(skill.radius) || 0 };
}

/**
 * Dash count of the aiming reticle's ring: one dash per ~9 px of circumference, at least 8 (the ground marker draws the
 * first 5/9 of each period).
 */
export function aimDashCount(radius) {
    return Math.max(8, Math.trunc((2 * Math.PI * radius) / 9));
}

/**
 * A skill impact flash (SkillEffectShown: { radius, expiresAt, durationMs } in px / server ms) at `nowMs`: it grows from
 * 40% to 100% of its radius while its alpha falls from 0.8 to 0. Returns `{ radius, alpha }`, or null once expired.
 */
export function computeBurst(burst, nowMs) {
    const expires = Number(burst.expiresAt ?? 0);
    if (nowMs >= expires) return null;
    const total = Math.max(1, Number(burst.durationMs ?? 0));
    const progress = clamp01(1 - (expires - nowMs) / total);
    return { radius: Number(burst.radius ?? 0) * (0.4 + 0.6 * progress), alpha: 0.8 * (1 - progress) };
}

/** "Rooted" for a tagged status effect, or null for a plain buff (callers then fall back to the raw buffId). */
export function statusEffectLabel(statusEffect) {
    return Object.hasOwn(STATUS_EFFECT_LABELS, statusEffect) ? STATUS_EFFECT_LABELS[statusEffect] : null;
}

/** Level label's x just left of the HP bar's own left edge (the bar is `barWidth` wide, centered on `barCenterX`). */
export function levelLabelX(barCenterX, barWidth = 28, gap = 6) {
    return barCenterX - barWidth / 2 - gap;
}

/**
 * The one-line description of a skill: "20 mana . cooldown 3.0s" (+ " . range 150" with `withRange`; the separator is a middle dot).
 * Shared by the hotbar tooltip and the Settings skill list, so a skill reads the same everywhere. Empty when there is nothing to show.
 */
export function skillMetaText(skill, { withRange = false } = {}) {
    const parts = [];
    const mana = Number(skill.manaCost ?? 0);
    if (mana > 0) parts.push(`${num(mana)} mana`);
    if (Number(skill.cooldownMs ?? 0) > 0) parts.push(`cooldown ${seconds(Number(skill.cooldownMs))}s`);
    if (withRange && Number(skill.range ?? 0) > 0) parts.push(`range ${num(skill.range)}`);
    return parts.join(' · ');
}
