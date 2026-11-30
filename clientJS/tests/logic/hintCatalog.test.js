import { describe, it, expect } from 'vitest';
import { HINT_ROWS, hintIds, textFor, ttlOf, priorityOf, DEFAULT_TTL } from '../../src/logic/hintCatalog.js';
import { HintDirector, EVENTS, CONDITIONS } from '../../src/app/hintDirector.js';
import { GameState } from '../../src/model/gameState.js';
import { SCHEME_MOUSE, SCHEME_JOYSTICK } from '../../src/model/controlSettings.js';
import { useLanguage } from '../helpers/locale.js';

const row = (id) => HINT_ROWS.find((r) => r.id === id);
const hasCyrillic = (text) => /[А-Яа-я]/.test(text);

describe('hint catalog', () => {
    it('has well-formed rows: unique ids, known conditions and events, a positive ttl, existing `after` ids', () => {
        const state = new GameState();
        const director = new HintDirector({ state, clock: { now: () => 0 } });
        const ids = hintIds();
        expect(new Set(ids).size).toBe(ids.length);
        for (const r of HINT_ROWS) {
            expect(director.knowsCondition(r.when), `${r.id}: when ${r.when}`).toBe(true);
            for (const event of r.dismiss ?? []) expect(EVENTS, `${r.id}: dismiss ${event}`).toContain(event);
            for (const after of r.after ?? []) expect(ids, `${r.id}: after ${after}`).toContain(after);
            expect(ttlOf(r)).toBeGreaterThan(0);
        }
        // Every polled condition has its method; a station window's `<kind>_open` is known without an entry.
        for (const method of Object.values(CONDITIONS)) expect(typeof director[method]).toBe('function');
        expect(director.knowsCondition('shop_open')).toBe(true);
        expect(director.knowsCondition('nonsense')).toBe(false);
        director.dispose();
    });

    it('keeps the ids the owner saw in Godot (a renamed hint would show again)', () => {
        expect(hintIds()).toEqual([
            'hp_low', 'first_move', 'skill_learned', 'level_up', 'quest_ready', 'quest_giver_near', 'quest_accepted', 'shop_opened',
            'craft_opened', 'equipable_in_bag', 'usable_in_bag', 'monster_near', 'hostile_selected', 'loot_near',
        ]);
    });

    it.each([['en', false], ['ru', true]])('every text is one short line in %s, in both control schemes', (lang, cyrillic) => {
        useLanguage(lang);
        for (const r of HINT_ROWS) {
            for (const scheme of [SCHEME_MOUSE, SCHEME_JOYSTICK]) {
                const text = textFor(r, scheme);
                expect(text.length, `${r.id}/${scheme}`).toBeGreaterThan(10);
                expect(text.length, `${r.id}/${scheme}`).toBeLessThanOrEqual(90);
                expect(text.includes('\n')).toBe(false);
                expect(text.includes('{'), `${r.id}/${scheme}: a placeholder left unfilled`).toBe(false);
                expect(hasCyrillic(text)).toBe(cyrillic);
            }
        }
    });

    it('the movement hint names only the controls the client has', () => {
        const move = row('first_move');
        expect(textFor(move, SCHEME_MOUSE)).toContain('Right-click');
        const stick = textFor(move, SCHEME_JOYSTICK);
        expect(stick).toContain('stick');
        expect(stick).toContain('WASD');
        expect(textFor(move, SCHEME_MOUSE)).not.toBe(stick);
        useLanguage('ru');
        expect(textFor(move, SCHEME_MOUSE)).toContain('правой кнопкой');
        expect(textFor(move, SCHEME_JOYSTICK)).toContain('джойстик');
    });

    it('the skill hint names the number key on the mouse scheme only, the use hint names Q on the mouse scheme only', () => {
        expect(textFor(row('skill_learned'), SCHEME_MOUSE)).toContain('number key');
        expect(textFor(row('skill_learned'), SCHEME_JOYSTICK)).not.toContain('key');
        const use = row('usable_in_bag');
        expect(textFor(use, SCHEME_MOUSE)).toContain('Q');
        expect(textFor(use, SCHEME_MOUSE)).toContain('"Use"');
        expect(textFor(use, SCHEME_JOYSTICK)).not.toContain('Q');
        expect(textFor(use, SCHEME_JOYSTICK)).toContain('"Use"');
        useLanguage('ru');
        expect(textFor(row('skill_learned'), SCHEME_MOUSE)).toContain('клавишу');
        expect(textFor(row('skill_learned'), SCHEME_JOYSTICK)).not.toContain('клавиш');
        expect(textFor(use, SCHEME_MOUSE)).toContain('«Использовать»');
        expect(textFor(use, SCHEME_JOYSTICK)).toContain('«Использовать»');
    });

    it('a hint that names a button fills in the button\'s own label, in every language', () => {
        expect(textFor(row('shop_opened'), SCHEME_MOUSE)).toBe('In the shop press Buy to buy and Sell to sell.');
        expect(textFor(row('craft_opened'), SCHEME_MOUSE)).toContain('press Craft on');
        expect(textFor(row('equipable_in_bag'), SCHEME_MOUSE)).toContain('press Equip.');
        useLanguage('xx'); // the pseudo-language shows the labels as well: the hint and the button cannot drift apart
        expect(textFor(row('shop_opened'), SCHEME_MOUSE)).toContain('[');
        expect(textFor(row('shop_opened'), SCHEME_MOUSE)).not.toContain('{');
    });

    it('textFor reads a plain id and an unknown scheme as mouse; ttl and priority have defaults', () => {
        expect(textFor({ text: 'hud.guest_nag' }, SCHEME_JOYSTICK)).toBe('Log in to save your progress');
        expect(textFor(row('first_move'), 'gamepad')).toBe(textFor(row('first_move'), SCHEME_MOUSE));
        expect(textFor({}, SCHEME_MOUSE)).toBe('');
        expect(ttlOf({})).toBe(DEFAULT_TTL);
        expect(priorityOf({})).toBe(0);
        expect(priorityOf(row('hp_low'))).toBeGreaterThan(priorityOf(row('first_move')));
    });
});
