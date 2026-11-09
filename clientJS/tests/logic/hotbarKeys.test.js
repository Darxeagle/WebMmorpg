import { describe, it, expect } from 'vitest';
import { HOTBAR_KEYS, slotForKey, keyLabelAt } from '../../src/logic/hotbarKeys.js';
import { skillMetaText } from '../../src/logic/skillUiMath.js';

describe('hotbar keys', () => {
    it('the label of a slot is the key that presses it, for every key', () => {
        for (const key of HOTBAR_KEYS) expect(keyLabelAt(slotForKey(key))).toBe(key);
        expect(HOTBAR_KEYS).toHaveLength(10);
    });

    it('slots past the tenth have no label, and non-keys press nothing', () => {
        expect(keyLabelAt(-1)).toBe('');
        expect(keyLabelAt(10)).toBe('');
        expect(keyLabelAt(9)).toBe('0');
        expect(keyLabelAt('x')).toBe('');
        expect(slotForKey('1')).toBe(0);
        expect(slotForKey('9')).toBe(8);
        expect(slotForKey('0')).toBe(9);
        expect(slotForKey('Digit5')).toBe(4);
        expect(slotForKey('Numpad0')).toBe(9);
        expect(slotForKey('KeyA')).toBe(-1);
        expect(slotForKey('12')).toBe(-1);
        expect(slotForKey(undefined)).toBe(-1);
    });
});

describe('skillMetaText', () => {
    const skill = { manaCost: 20, cooldownMs: 3000, range: 150 };
    it('one wording for the tooltip and the Settings list; range only on request', () => {
        expect(skillMetaText(skill)).toBe('20 mana · cooldown 3.0s');
        expect(skillMetaText(skill, { withRange: true })).toBe('20 mana · cooldown 3.0s · range 150');
        expect(skillMetaText({ name: 'Free' })).toBe('');
    });
});
