import { describe, it, expect } from 'vitest';
import { formatStats } from '../../src/logic/statsFormat.js';

describe('formatStats', () => {
    it('returns an empty list for null / undefined / non-object stats', () => {
        expect(formatStats(null)).toEqual([]);
        expect(formatStats(undefined)).toEqual([]);
        expect(formatStats('x')).toEqual([]);
        expect(formatStats([1, 2])).toEqual([]);
    });

    it('skips zero / missing fields entirely', () => {
        expect(formatStats({ attackDamage: 0, armor: 0 })).toEqual([]);
        expect(formatStats({})).toEqual([]);
        expect(formatStats({ armor: null })).toEqual([]);
    });

    it('formats a flat positive stat with a leading plus and a negative one without a double sign', () => {
        expect(formatStats({ attackDamage: 20 })).toEqual(['Attack Damage: +20']);
        expect(formatStats({ armor: -3 })).toEqual(['Armor: -3']);
    });

    it('formats AttackSpeed as a rounded percentage', () => {
        expect(formatStats({ attackSpeed: -0.15 })).toEqual(['Attack Speed: -15%']);
        expect(formatStats({ attackSpeed: 0.3 })).toEqual(['Attack Speed: +30%']);
    });

    it('rounds away binary-float noise without truncating real fractions', () => {
        expect(formatStats({ attackDamage: 4.999999999 })).toEqual(['Attack Damage: +5']);
        expect(formatStats({ attackDamage: 2.5 })).toEqual(['Attack Damage: +2.5']);
        expect(formatStats({ attackDamage: 1.236 })).toEqual(['Attack Damage: +1.24']);
    });

    it('lists every non-zero field in a fixed order', () => {
        expect(formatStats({ attackSpeed: -0.15, attackDamage: 20 })).toEqual(['Attack Damage: +20', 'Attack Speed: -15%']);
    });

    it('renders every known Stats field', () => {
        const stats = {
            health: 10, attackDamage: 1, abilityPower: 2, armor: 3, magicResist: 4, attackSpeed: 0.05, moveSpeedBonus: 6,
            attackRating: 7, defenceRating: 8, dodgeRating: 9, accuracyRating: 10, blockingRating: 11, penetrationRating: 12,
        };
        const lines = formatStats(stats);
        expect(lines).toHaveLength(13);
        expect(lines).toContain('Health: +10');
        expect(lines).toContain('Attack Speed: +5%');
        expect(lines).toContain('Penetration: +12');
    });
});
