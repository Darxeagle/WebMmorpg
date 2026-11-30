import { describe, it, expect } from 'vitest';
import {
    emptyDiscoveriesText, emptyAchievementsText, discoveryState, achievementState, titleLine, discoveryToast, achievementToast,
} from '../../src/logic/discoveryText.js';
import { useLanguage } from '../helpers/locale.js';

describe('discoveryText', () => {
    it('a discovery card says its state and always its reward', () => {
        expect(discoveryState({ xp: 25, discovered: true })).toBe('Discovered · +25 XP');
        expect(discoveryState({ xp: 25, discovered: false })).toBe('Not discovered · +25 XP');
        expect(discoveryState({})).toBe('Not discovered · +0 XP');
    });

    it('an achievement card says its state and its title, if any', () => {
        expect(achievementState({ unlocked: true })).toBe('Unlocked');
        expect(achievementState({})).toBe('Locked');
        expect(titleLine({ title: 'Pathfinder' })).toBe('Title: Pathfinder');
        expect(titleLine({ title: null })).toBe('');
        expect(titleLine({})).toBe('');
    });

    it('the discovery toast shows the XP only when the server paid some (0 at the level cap)', () => {
        expect(discoveryToast({ name: 'Old Well', xp: 25 })).toBe('Discovered: Old Well (+25 XP)');
        expect(discoveryToast({ name: 'Old Well', xp: 0 })).toBe('Discovered: Old Well');
        expect(discoveryToast({ name: 'Old Well' })).toBe('Discovered: Old Well');
    });

    it('the achievement toast names the title it grants', () => {
        expect(achievementToast({ name: 'First Steps', title: 'Pathfinder' })).toBe('Achievement: First Steps (title: Pathfinder)');
        expect(achievementToast({ name: 'First Steps', title: null })).toBe('Achievement: First Steps');
        expect(achievementToast({ name: 'First Steps' })).toBe('Achievement: First Steps');
    });

    it('the empty-list lines', () => {
        expect(emptyDiscoveriesText()).toBe('No discoveries yet');
        expect(emptyAchievementsText()).toBe('No achievements yet');
    });

    it('in Russian, the lines the onboarding shipped with', () => {
        useLanguage('ru');
        expect(discoveryState({ xp: 25, discovered: true })).toBe('Открыто · +25 XP');
        expect(discoveryState({})).toBe('Не открыто · +0 XP');
        expect(achievementState({ unlocked: true })).toBe('Получено');
        expect(achievementState({})).toBe('Не получено');
        expect(titleLine({ title: 'Следопыт' })).toBe('Титул: Следопыт');
        expect(discoveryToast({ name: 'Старый колодец', xp: 25 })).toBe('Открыто: Старый колодец (+25 XP)');
        expect(discoveryToast({ name: 'Старый колодец' })).toBe('Открыто: Старый колодец');
        expect(achievementToast({ name: 'Первые шаги', title: 'Следопыт' })).toBe('Достижение: Первые шаги (титул: Следопыт)');
        expect(achievementToast({ name: 'Первые шаги' })).toBe('Достижение: Первые шаги');
        expect(emptyDiscoveriesText()).toBe('Пока нет записей об открытиях');
        expect(emptyAchievementsText()).toBe('Пока нет достижений');
    });
});
