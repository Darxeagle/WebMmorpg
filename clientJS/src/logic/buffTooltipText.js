import { computeBuffRemaining, statusEffectLabel } from './skillUiMath.js';
import { seconds, roundAway } from './fmt.js';
import { t, tn } from '../i18n/index.js';

/**
 * A zone-managed buff (today: hazard_slow, applied while standing in a swamp-like slow zone) is given a many-hours
 * "duration" server-side purely so the engine's own countdown outlasts any session; it is removed the instant the zone
 * is left, not on a timer. Any remaining time above this threshold reads as "not a real countdown" and is hidden.
 */
export const NO_REAL_EXPIRY_THRESHOLD_MS = 60 * 60 * 1000;

/**
 * Pure content for a buff hover tooltip (name + meta + depth-tagged effect lines), free of UI. Port of
 * buff_tooltip_text.gd.
 *
 * buffId / stacks / appliedAtMs / expiresAtMs / power: this buff INSTANCE's live state (a BuffModel.list() entry).
 * catalogEntry: the static per-buffId BuffCatalog entry ({ name, tooltipLines }) or null when unknown: falls back to the
 * raw buffId as the name with no effect lines. statusLabel: skillUiMath.statusEffectLabel (or null), preferred over the
 * catalog name because it says something about the actual mechanic.
 * Returns `{ name, meta, lines: [{ depth, text }] }`.
 */
export function buildBuffTooltipContent(buffId, stacks, appliedAtMs, expiresAtMs, serverNow, catalogEntry, statusLabel, power = 1) {
    const name = statusLabel || catalogEntry?.name || buffId;
    const remaining = computeBuffRemaining(appliedAtMs, expiresAtMs, serverNow);
    const showRemaining = remaining !== null && remaining.remainingMs < NO_REAL_EXPIRY_THRESHOLD_MS;

    const metaParts = [];
    if (showRemaining) metaParts.push(`${seconds(remaining.remainingMs)}s`);
    if (stacks > 1) metaParts.push(tn('buff.stacks', stacks));

    const lines = Array.isArray(catalogEntry?.tooltipLines) ? [...catalogEntry.tooltipLines] : [];
    // Slow's magnitude is resolved per application (it depends on which zones overlap), so it can't live in the static
    // catalog: synthesized from the live instance instead.
    if (statusLabel !== null && statusLabel === statusEffectLabel('Slow') && power !== 1) {
        lines.push({ depth: 0, text: t('buff.slow_effect', { value: `${power > 0 ? '+' : ''}${roundAway(power)}` }) });
    }

    return { name, meta: metaParts.join(' · '), lines };
}
