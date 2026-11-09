import { describe, it, expect } from 'vitest';
import {
    EMPTY_DISCOVERIES, EMPTY_ACHIEVEMENTS, discoveryState, achievementState, titleLine, discoveryToast, achievementToast,
} from '../../src/logic/discoveryText.js';

describe('discoveryText', () => {
    it('a discovery card says its state and always its reward', () => {
        expect(discoveryState({ xp: 25, discovered: true })).toBe('Открыто · +25 XP');
        expect(discoveryState({ xp: 25, discovered: false })).toBe('Не открыто · +25 XP');
        expect(discoveryState({})).toBe('Не открыто · +0 XP');
    });

    it('an achievement card says its state and its title, if any', () => {
        expect(achievementState({ unlocked: true })).toBe('Получено');
        expect(achievementState({})).toBe('Не получено');
        expect(titleLine({ title: 'Следопыт' })).toBe('Титул: Следопыт');
        expect(titleLine({ title: null })).toBe('');
        expect(titleLine({})).toBe('');
    });

    it('the discovery toast shows the XP only when the server paid some (0 at the level cap)', () => {
        expect(discoveryToast({ name: 'Старый колодец', xp: 25 })).toBe('Открыто: Старый колодец (+25 XP)');
        expect(discoveryToast({ name: 'Старый колодец', xp: 0 })).toBe('Открыто: Старый колодец');
        expect(discoveryToast({ name: 'Старый колодец' })).toBe('Открыто: Старый колодец');
    });

    it('the achievement toast names the title it grants', () => {
        expect(achievementToast({ name: 'Первые шаги', title: 'Следопыт' })).toBe('Достижение: Первые шаги (титул: Следопыт)');
        expect(achievementToast({ name: 'Первые шаги', title: null })).toBe('Достижение: Первые шаги');
        expect(achievementToast({ name: 'Первые шаги' })).toBe('Достижение: Первые шаги');
    });

    it('the empty-list lines', () => {
        expect(EMPTY_DISCOVERIES).toBe('Пока нет записей об открытиях');
        expect(EMPTY_ACHIEVEMENTS).toBe('Пока нет достижений');
    });
});
