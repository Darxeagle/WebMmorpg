import { describe, it, expect } from 'vitest';
import { rejectionText, usedText, buttonText, useButtonLabel, nothingToUseText } from '../../src/logic/itemUseText.js';
import { useLanguage, LOCALE_TABLES } from '../helpers/locale.js';

describe('itemUseText', () => {
    it('one line per refusal reason; an unknown reason reads as not usable', () => {
        expect(rejectionText('cooldown')).toBe('Too early: the potion is not ready yet');
        expect(rejectionText('dead')).toBe('Cannot: you are dead');
        expect(rejectionText('notUsable')).toBe('This cannot be used');
        expect(rejectionText('fullHp')).toBe('Health is already full');
        expect(rejectionText('toString')).toBe('This cannot be used'); // not an inherited property
        expect(rejectionText('')).toBe('This cannot be used');
    });

    it('the Russian lines are the designer\'s lines of the table', () => {
        useLanguage('ru');
        const ru = LOCALE_TABLES.ru; // read from the table: a wording change of the designer must not break the test
        expect(rejectionText('cooldown')).toBe(ru['item.use.rejected.cooldown']);
        expect(rejectionText('dead')).toBe(ru['item.use.rejected.dead']);
        expect(rejectionText('notUsable')).toBe(ru['item.use.rejected.not_usable']);
        expect(rejectionText('fullHp')).toBe(ru['item.use.rejected.full_hp']);
        expect(rejectionText('toString')).toBe(ru['item.use.rejected.not_usable']); // not an inherited property
        expect(useButtonLabel()).toBe(ru['item.use.button']);
        expect(nothingToUseText()).toBe(ru['item.use.nothing']);
        expect(buttonText(14100)).toBe(ru['item.use.button_cooldown'].replace('{seconds}', '15'));
    });

    it('the report of a use and the button label', () => {
        expect(usedText('Health Potion', 50)).toBe('Health Potion: +50 HP');
        expect(useButtonLabel()).toBe('Use');
        expect(nothingToUseText()).toBe('Nothing to use');
    });

    it('the button shows the whole seconds left (rounded up) while the group cools down', () => {
        expect(buttonText(0)).toBe('Use');
        expect(buttonText(-5)).toBe('Use');
        expect(buttonText(NaN)).toBe('Use');
        expect(buttonText(14100)).toBe('Use (15 s)');
        expect(buttonText(1000)).toBe('Use (1 s)');
        expect(buttonText(1)).toBe('Use (1 s)');
    });
});
