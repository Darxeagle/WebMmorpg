import { num, roundAway } from './fmt.js';

// Renders a wire-protocol `stats` object (every BattleSystem Stats field, camelCased) as human-readable lines, e.g.
// ["Attack Damage: +20", "Attack Speed: -15%"]. Zero / missing fields are skipped so an item with one authored stat
// does not show a wall of "+0" lines. AttackSpeed is the one percentage-style field (an additive attacks/sec bonus,
// e.g. +0.3 shown as "+30%"). Port of stats_format.gd.
export const STAT_FIELDS = Object.freeze([
    { key: 'attackDamage', label: 'Attack Damage' },
    { key: 'abilityPower', label: 'Ability Power' },
    { key: 'armor', label: 'Armor' },
    { key: 'magicResist', label: 'Magic Resist' },
    { key: 'attackSpeed', label: 'Attack Speed', percent: true },
    { key: 'health', label: 'Health' },
    { key: 'moveSpeedBonus', label: 'Movement Speed' },
    { key: 'attackRating', label: 'Attack Rating' },
    { key: 'defenceRating', label: 'Defence Rating' },
    { key: 'dodgeRating', label: 'Dodge' },
    { key: 'accuracyRating', label: 'Accuracy' },
    { key: 'blockingRating', label: 'Block' },
    { key: 'penetrationRating', label: 'Penetration' },
]);

export function formatStats(stats) {
    const lines = [];
    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return lines;
    for (const { key, label, percent } of STAT_FIELDS) {
        const value = Number(stats[key] ?? 0);
        if (!value) continue; // 0, NaN
        const sign = value > 0 ? '+' : '';
        const shown = percent ? String(roundAway(value * 100)) : num(roundClean(value));
        lines.push(`${label}: ${sign}${shown}${percent ? '%' : ''}`);
    }
    return lines;
}

// Stats arrive as floats summed server-side; round away binary-float noise (4.999999 -> 5) while still allowing
// genuine fractions (2.5) to show as-is.
function roundClean(n) {
    return roundAway(n * 100) / 100;
}
