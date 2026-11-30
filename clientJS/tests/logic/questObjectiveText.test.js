import { describe, it, expect } from 'vitest';
import { useLanguage } from '../helpers/locale.js';
import {
    hasObjective, objectiveTargetLabel, trackerText, progressRatio, reportHint, handInHint, logTurnInHint, rewardLine,
    isRepeatable, repeatableTag, completedStatus, timesCompletedLine,
} from '../../src/logic/questObjectiveText.js';

describe('questObjectiveText', () => {
    const KILL = { objectiveKind: 'Kill', objectiveTargetName: 'Keltir', progress: 1, target: 3 };
    const NONE = { objectiveKind: 'None', objectiveTargetName: '', progress: 0, target: 0, readyToTurnIn: true, turnInNpcName: 'Weaver Edda' };

    it('hasObjective: only kind None (or an unknown kind naming no target) has none', () => {
        expect(hasObjective(KILL)).toBe(true);
        expect(hasObjective({ objectiveKind: 'Track' })).toBe(true);
        expect(hasObjective({})).toBe(true); // an older server sends no kind
        expect(hasObjective(NONE)).toBe(false);
        expect(hasObjective({ objectiveKind: 'Mystery' })).toBe(false);
        expect(hasObjective({ objectiveKind: 'Mystery', objectiveTargetName: 'Thing' })).toBe(true);
    });

    it('a quest with no objective has no label, no ratio and a turn-in tracker line, never (0/0)', () => {
        expect(objectiveTargetLabel(NONE)).toBe(null);
        expect(progressRatio(NONE)).toBe(-1);
        expect(trackerText(NONE)).toBe('Turn in to Weaver Edda');
        expect(trackerText({ ...NONE, turnInNpcName: undefined })).toBe('Ready to turn in');
        expect(trackerText({ ...NONE, readyToTurnIn: false, turnInNpcName: undefined })).toBe('');
        expect(trackerText(KILL)).toBe('Kill: Keltir (1/3)');
    });

    it('the newer kinds have a verb; a null target name reads "any" and the quest still HAS an objective', () => {
        const cases = [
            ['Equip', 'Short Sword', 'Equip: Short Sword', 'Equip: any item'],
            ['UseSkill', 'Charge', 'Use: Charge', 'Use: any skill'],
            ['Sell', 'Wolf Pelt', 'Sell: Wolf Pelt', 'Sell: any item'],
            ['Buy', 'Bread', 'Buy: Bread', 'Buy: any item'],
            ['Craft', 'Bandage', 'Craft: Bandage', 'Craft: any item'],
        ];
        for (const [kind, name, named, any] of cases) {
            const q = { objectiveKind: kind, objectiveTargetName: name, progress: 1, target: 2 };
            expect(hasObjective(q)).toBe(true);
            expect(objectiveTargetLabel(q)).toBe(named);
            expect(trackerText(q)).toBe(`${named} (1/2)`);
            for (const noName of [null, undefined, '']) {
                const anyQ = { ...q, objectiveTargetName: noName };
                expect(hasObjective(anyQ)).toBe(true);
                expect(objectiveTargetLabel(anyQ)).toBe(any);
                expect(trackerText(anyQ)).toBe(`${any} (1/2)`);
            }
            expect(progressRatio(q)).toBe(0.5);
        }
    });

    it('EnterZone always names its zone: "Reach: X"; a nameless one is safe (no "any zone" text) and still has an objective', () => {
        expect(objectiveTargetLabel({ objectiveKind: 'EnterZone', objectiveTargetName: 'Old Mill' })).toBe('Reach: Old Mill');
        const q = { objectiveKind: 'EnterZone', objectiveTargetName: null, progress: 0, target: 1 };
        expect(hasObjective(q)).toBe(true);
        expect(objectiveTargetLabel(q)).toBe(null);
        expect(trackerText(q)).toBe('(0/1)');
    });

    it('the old kinds without a name still have no label (Track), and None still has no objective', () => {
        expect(objectiveTargetLabel({ objectiveKind: 'Kill', objectiveTargetName: null })).toBe(null);
        expect(objectiveTargetLabel({ objectiveKind: 'Track' })).toBe(null);
        expect(trackerText({ objectiveKind: 'Track', progress: 0, target: 2 })).toBe('(0/2)');
        expect(hasObjective({ objectiveKind: 'None', objectiveTargetName: 'x' })).toBe(false);
    });

    it('the reward line adds "Skill: <name>" for a quest that teaches a skill', () => {
        expect(rewardLine({ rewardExp: 50, rewardGold: 20, rewardItemName: 'Wolf Pelt', rewardItemCount: 3, rewardSkillName: 'Heroic Strike' }))
            .toBe('Reward: 50 XP, 20 gold, Wolf Pelt x3, Skill: Heroic Strike');
        expect(rewardLine({ rewardSkillName: 'Charge' })).toBe('Reward: Skill: Charge');
        expect(rewardLine({ rewardExp: 10, rewardSkillName: null })).toBe('Reward: 10 XP');
        expect(rewardLine({ rewardExp: 10, rewardSkillName: '' })).toBe('Reward: 10 XP');
        expect(rewardLine({})).toBe('');
    });

    it('report / hand-in hints name a finisher other than the open NPC', () => {
        expect(reportHint({ turnInNpcName: 'Edda' }, 'Hunter')).toBe('Report to Edda');
        expect(reportHint({ turnInNpcName: 'Edda' }, 'Edda')).toBe('');
        expect(reportHint({}, 'Hunter')).toBe('');
        expect(handInHint({ turnInNpcName: 'Edda' }, 'Hunter')).toBe('Hand in to Edda');
        expect(handInHint({ turnInNpcName: '' }, 'Hunter')).toBe('');
    });

    it('the log hint: turn in once ready, report while not, nothing once completed', () => {
        expect(logTurnInHint({ turnInNpcName: 'Edda', readyToTurnIn: true })).toBe('Turn in to Edda');
        expect(logTurnInHint({ turnInNpcName: 'Edda', readyToTurnIn: false })).toBe('Report to Edda');
        expect(logTurnInHint({ readyToTurnIn: true })).toBe('Ready to turn in');
        expect(logTurnInHint({ state: 'Completed', turnInNpcName: 'Edda', readyToTurnIn: true })).toBe('');
    });

    describe('repeatable quests (bounties)', () => {
        const BOUNTY = { repeatable: true, state: 'Completed', timesCompleted: 3 };

        it('repeatable is additive: absent or null reads false; the tag and the state word follow it', () => {
            expect(isRepeatable({})).toBe(false);
            expect(isRepeatable({ repeatable: null })).toBe(false);
            expect(isRepeatable({ repeatable: true })).toBe(true);
            expect(repeatableTag({ repeatable: true })).toBe('Repeatable');
            expect(repeatableTag({})).toBe('');
            expect(completedStatus(BOUNTY)).toBe('Done today');
            expect(completedStatus({ state: 'Completed' })).toBe('completed');
            useLanguage('ru');
            expect(repeatableTag({ repeatable: true })).toBe('Повторяемое');
            expect(completedStatus(BOUNTY)).toBe('Выполнено сегодня');
        });

        it('a completed repeatable handed in more than once carries a count line, with the right plural', () => {
            const line = (n) => timesCompletedLine({ ...BOUNTY, timesCompleted: n });
            expect([line(0), line(1)]).toEqual(['', '']);
            expect(line(2)).toBe('Completed 2 times');
            expect(line(21)).toBe('Completed 21 times');
            expect(timesCompletedLine({ ...BOUNTY, repeatable: false })).toBe(''); // an ordinary quest never shows it
            expect(timesCompletedLine({ ...BOUNTY, state: 'Active' })).toBe('');
            expect(timesCompletedLine({ repeatable: true, state: 'Completed' })).toBe('');
        });

        it('in Russian the count line takes the right plural form (раз / раза)', () => {
            useLanguage('ru');
            const line = (n) => timesCompletedLine({ ...BOUNTY, timesCompleted: n });
            expect([line(0), line(1)]).toEqual(['', '']);
            expect(line(2)).toBe('Выполнено 2 раза');
            expect(line(4)).toBe('Выполнено 4 раза');
            expect(line(5)).toBe('Выполнено 5 раз');
            expect(line(11)).toBe('Выполнено 11 раз');
            expect(line(12)).toBe('Выполнено 12 раз');
            expect(line(21)).toBe('Выполнено 21 раз');
            expect(line(22)).toBe('Выполнено 22 раза');
            expect(line(112)).toBe('Выполнено 112 раз');
        });

        it('the log hint of a completed repeatable is its count line', () => {
            expect(logTurnInHint(BOUNTY)).toBe('Completed 3 times');
            expect(logTurnInHint({ ...BOUNTY, timesCompleted: 1 })).toBe('');
            useLanguage('ru');
            expect(logTurnInHint(BOUNTY)).toBe('Выполнено 3 раза');
        });
    });
});
