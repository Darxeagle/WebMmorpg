import { num, roundAway } from './fmt.js';
import { t, tid } from '../i18n/index.js';

// Renders a wire-protocol `stats` object (every BattleSystem Stats field, camelCased) as human-readable lines, e.g.
// ["Attack Damage: +20", "Attack Speed: -15%"]. Zero / missing fields are skipped so an item with one authored stat
// does not show a wall of "+0" lines. AttackSpeed is the one percentage-style field (an additive attacks/sec bonus,
// e.g. +0.3 shown as "+30%"). Port of stats_format.gd.
export const STAT_FIELDS = Object.freeze([
    { key: 'attackDamage', id: tid('stat.attack_damage') },
    { key: 'abilityPower', id: tid('stat.ability_power') },
    { key: 'armor', id: tid('stat.armor') },
    { key: 'magicResist', id: tid('stat.magic_resist') },
    { key: 'attackSpeed', id: tid('stat.attack_speed'), percent: true },
    { key: 'health', id: tid('stat.health') },
    { key: 'moveSpeedBonus', id: tid('stat.move_speed') },
    { key: 'attackRating', id: tid('stat.attack_rating') },
    { key: 'defenceRating', id: tid('stat.defence_rating') },
    { key: 'dodgeRating', id: tid('stat.dodge') },
    { key: 'accuracyRating', id: tid('stat.accuracy') },
    { key: 'blockingRating', id: tid('stat.block') },
    { key: 'penetrationRating', id: tid('stat.penetration') },
]);

export function formatStats(stats) {
    const lines = [];
    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return lines;
    for (const { key, id, percent } of STAT_FIELDS) {
        const value = Number(stats[key] ?? 0);
        if (!value) continue; // 0, NaN
        const sign = value > 0 ? '+' : '';
        const shown = percent ? String(roundAway(value * 100)) : num(roundClean(value));
        lines.push(t(id, { value: `${sign}${shown}${percent ? '%' : ''}` }));
    }
    return lines;
}

// Stats arrive as floats summed server-side; round away binary-float noise (4.999999 -> 5) while still allowing
// genuine fractions (2.5) to show as-is.
function roundClean(n) {
    return roundAway(n * 100) / 100;
}
