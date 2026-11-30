// Port of the learned / locked / hidden part of clientGodot/tests/test_models.gd: what the hotbar shows and which skills are usable.
import { describe, it, expect } from 'vitest';
import { HotbarModel } from '../../src/model/hotbarModel.js';
import { useLanguage } from '../helpers/locale.js';

const CATALOG = [
    { templateId: 20, name: 'Whirl', class: 'Warlord', unlockLevel: 4 },
    { templateId: 1, name: 'Swing', class: 'Combat', unlockLevel: 0 },
    { templateId: 2, name: 'Strike', class: 'Warlord', unlockLevel: 2 },
    { templateId: 3, name: 'Rush', class: 'Warlord', unlockLevel: 0 },
    { templateId: 6, name: 'Fireball', class: 'Mage', unlockLevel: -1 },
    { templateId: 101, name: 'Gore', class: 'Monster', unlockLevel: 0 },
];

const ids = (list) => list.map((s) => s.templateId);

function make() {
    const h = new HotbarModel();
    h.setCatalog(CATALOG);
    return h;
}

describe('hotbar model: learned skills', () => {
    it('older server (no LearnedSkills): every catalog skill is shown and usable, none locked', () => {
        const h = make();
        expect(h.hasLearnedList()).toBe(false);
        expect(ids(h.displayedSkills())).toEqual([1, 2, 3, 6, 20, 101]);
        for (const id of [1, 2, 3, 6, 20, 101]) {
            expect(h.isLearned(id)).toBe(true);
            expect(h.lockedLevel(id)).toBe(0);
        }
        expect(h.isLearned(99)).toBe(false); // an id the catalog does not know
        expect(ids(h.usableSkills())).toEqual([2, 3, 6, 20]); // the manual ones
    });

    it('the locked slot texts come from the model', () => {
        expect(HotbarModel.unlockText(3)).toBe('Unlocks at level 3');
        expect(HotbarModel.unlockLabel(3)).toBe('Lv. 3');
        useLanguage('ru');
        expect(HotbarModel.unlockText(3)).toBe('Откроется на уровне 3');
        expect(HotbarModel.unlockLabel(3)).toBe('Ур. 3');
    });

    it('with a learned list: learned + locked are shown, grant-only / swings / monster skills are hidden', () => {
        const h = make();
        h.setLearned([3]);
        expect(ids(h.displayedSkills())).toEqual([3, 2, 20]); // 3 known from the start comes first, then 2 and 20 locked, 6 grant-only hidden
        expect(h.lockedLevel(2)).toBe(2);
        expect(h.lockedLevel(20)).toBe(4);
        expect(h.lockedLevel(3)).toBe(0);
        expect(h.lockedLevel(6)).toBe(0); // hidden, not locked
        expect(h.isLearned(3)).toBe(true);
        expect(h.isLearned(2)).toBe(false);
        expect(h.isLearned(6)).toBe(false);
        expect(ids(h.usableSkills())).toEqual([3]);
        expect(h.slotIndex(3)).toBe(0);
        expect(h.slotIndex(2)).toBe(1);
        expect(h.slotIndex(6)).toBe(-1);
    });

    it('a grant-only skill appears once it is learned', () => {
        const h = make();
        h.setLearned([3, 6]);
        expect(ids(h.displayedSkills())).toEqual([3, 2, 6, 20]);
        expect(h.slotIndex(6)).toBe(2);
        expect(h.isLearned(6)).toBe(true);
    });

    it('an empty list is a list: everything is locked or hidden', () => {
        const h = make();
        h.setLearned([]);
        expect(h.hasLearnedList()).toBe(true);
        expect(ids(h.displayedSkills())).toEqual([2, 20]);
        expect(h.usableSkills()).toEqual([]);
    });

    it('setLearned takes float ids, drops junk and duplicates, and announces only a real change', () => {
        const h = make();
        let changes = 0;
        h.on('changed', () => changes++);
        h.setLearned([3.0, 2, 2, 0, -1, 'x']);
        expect(h.learned).toEqual([2, 3]);
        expect(changes).toBe(1);
        h.setLearned([2, 3]);
        expect(changes).toBe(1);
        h.setLearned([3]);
        expect(changes).toBe(2);
        h.setLearned(null); // junk reads as an empty list
        expect(h.learned).toEqual([]);
        expect(changes).toBe(3);
    });

    it('learn() adds one skill but does nothing before any LearnedSkills arrived', () => {
        const h = make();
        let changes = 0;
        h.on('changed', () => changes++);
        h.learn(2);
        expect(h.hasLearnedList()).toBe(false);
        expect(h.learned).toEqual([]);
        expect(changes).toBe(0);
        h.setLearned([3]);
        changes = 0;
        h.learn(2);
        expect(h.learned).toEqual([2, 3]);
        expect(h.isLearned(2)).toBe(true);
        expect(h.lockedLevel(2)).toBe(0);
        expect(changes).toBe(1);
        h.learn(2);
        expect(changes).toBe(1);
    });

    it('noteLearned brings the set up to date first, then announces the skill (name from the catalog when the packet has none)', () => {
        const h = make();
        h.setLearned([3]);
        const seen = [];
        h.on('skill_learned', (s) => seen.push({ ...s, learnedAtAnnounce: h.isLearned(s.templateId) }));
        h.noteLearned({ skillId: 2, name: 'Heroic Strike', source: 'level', level: 2 });
        h.noteLearned({ skillId: 20, source: 'quest', level: 0 });
        h.noteLearned({ skillId: 0, name: 'junk' });
        h.noteLearned(null);
        expect(seen).toEqual([
            { templateId: 2, name: 'Heroic Strike', source: 'level', level: 2, learnedAtAnnounce: true },
            { templateId: 20, name: 'Whirl', source: 'quest', level: 0, learnedAtAnnounce: true },
        ]);
    });

    it('clear() forgets the learned list (back to the older-server fallback)', () => {
        const h = make();
        h.setLearned([3]);
        h.clear();
        expect(h.hasLearnedList()).toBe(false);
        expect(h.learned).toEqual([]);
        h.setCatalog(CATALOG);
        expect(ids(h.displayedSkills())).toEqual([1, 2, 3, 6, 20, 101]);
    });
});
