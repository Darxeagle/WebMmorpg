import { describe, it, expect } from 'vitest';
import { autoQuestRows, AUTO_QUEST_KICKER } from '../../src/logic/autoQuest.js';

describe('autoQuestRows', () => {
    it('is one row per offered quest, in the server order, with the quest name', () => {
        const rows = autoQuestRows([{ questId: 90, name: 'Устал, пойду доложусь' }, { questId: 91, name: 'Second' }]);
        expect(rows).toEqual([{ questId: 90, name: 'Устал, пойду доложусь' }, { questId: 91, name: 'Second' }]);
    });

    it('no offers, no rows', () => {
        expect(autoQuestRows([])).toEqual([]);
    });

    it('reads a missing name as empty, an id as a whole number, and keeps the first of a repeated id', () => {
        expect(autoQuestRows([{ questId: 7 }])).toEqual([{ questId: 7, name: '' }]);
        expect(autoQuestRows([{ questId: '12' }])).toEqual([{ questId: 12, name: '' }]);
        expect(autoQuestRows([{ questId: 5, name: 'A' }, { questId: 5, name: 'B' }])).toEqual([{ questId: 5, name: 'A' }]);
        expect(autoQuestRows([{ questId: 0, name: 'Zero' }])).toEqual([{ questId: 0, name: 'Zero' }]); // 0 is a real quest id
    });

    it('the kicker over the name is the designed line', () => {
        expect(AUTO_QUEST_KICKER).toBe('Новое задание');
    });
});
