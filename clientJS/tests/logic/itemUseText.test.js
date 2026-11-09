import { describe, it, expect } from 'vitest';
import { rejectionText, usedText, buttonText, BUTTON_LABEL, NOTHING_TO_USE } from '../../src/logic/itemUseText.js';

describe('itemUseText', () => {
    it('one Russian line per refusal reason; an unknown reason reads as not usable', () => {
        expect(rejectionText('cooldown')).toBe('Рано: зелье ещё не готово');
        expect(rejectionText('dead')).toBe('Нельзя: вы мертвы');
        expect(rejectionText('notUsable')).toBe('Это нельзя использовать');
        expect(rejectionText('fullHp')).toBe('Здоровье уже полное');
        expect(rejectionText('toString')).toBe('Это нельзя использовать'); // not an inherited property
        expect(rejectionText('')).toBe('Это нельзя использовать');
    });

    it('the report of a use and the button label', () => {
        expect(usedText('Health Potion', 50)).toBe('Health Potion: +50 HP');
        expect(BUTTON_LABEL).toBe('Использовать');
        expect(NOTHING_TO_USE).toBe('Нечего использовать');
    });

    it('the button shows the whole seconds left (rounded up) while the group cools down', () => {
        expect(buttonText(0)).toBe('Использовать');
        expect(buttonText(-5)).toBe('Использовать');
        expect(buttonText(NaN)).toBe('Использовать');
        expect(buttonText(14100)).toBe('Использовать (15 с)');
        expect(buttonText(1000)).toBe('Использовать (1 с)');
        expect(buttonText(1)).toBe('Использовать (1 с)');
    });
});
