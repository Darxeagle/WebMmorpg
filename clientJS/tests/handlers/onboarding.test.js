// The packets of the onboarding round: learned skills (LearnedSkills, SkillLearned) and using items (ItemUsed, ItemUseRejected, ActorHealed).
import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

const CATALOG = [
    { templateId: 2, name: 'Heroic Strike', class: 'Warlord', unlockLevel: 2 },
    { templateId: 3, name: 'Charge', class: 'Warlord', unlockLevel: 3 },
    { templateId: 6, name: 'Fireball', class: 'Mage', unlockLevel: -1 },
];

function flashes(h) {
    const out = [];
    h.state.hotbar.on('flash_requested', (t) => out.push(t));
    return out;
}

describe('learned skills packets', () => {
    it('LearnedSkills replaces the learned set; the hotbar then shows locked / learned / hidden', () => {
        const h = makeHarness();
        h.send('SkillCatalog', CATALOG);
        expect(h.state.hotbar.hasLearnedList()).toBe(false); // an older server never sends it
        h.send('LearnedSkills', { skills: [2] });
        expect(h.state.hotbar.hasLearnedList()).toBe(true);
        expect(h.state.hotbar.displayedSkills().map((s) => s.templateId)).toEqual([2, 3]);
        expect(h.state.hotbar.lockedLevel(3)).toBe(3);
        h.send('LearnedSkills', { skills: [2, 3] });
        expect(h.state.hotbar.lockedLevel(3)).toBe(0);
        h.send('LearnedSkills'); // no payload: an empty list
        expect(h.state.hotbar.learned).toEqual([]);
    });

    it('SkillLearned updates the set at once and announces the skill', () => {
        const h = makeHarness();
        h.send('SkillCatalog', CATALOG);
        h.send('LearnedSkills', { skills: [] });
        const seen = [];
        h.state.hotbar.on('skill_learned', (s) => seen.push(s));
        h.send('SkillLearned', { skillId: 3, name: 'Charge', source: 'level', level: 3 });
        expect(h.state.hotbar.isLearned(3)).toBe(true);
        expect(seen).toEqual([{ templateId: 3, name: 'Charge', source: 'level', level: 3 }]);
        h.send('LearnedSkills', { skills: [3] }); // the full list that follows changes nothing
        expect(h.state.hotbar.learned).toEqual([3]);
    });

    it('SkillLearned before any LearnedSkills only announces (the fallback already treats every skill as learned)', () => {
        const h = makeHarness();
        h.send('SkillCatalog', CATALOG);
        const seen = [];
        h.state.hotbar.on('skill_learned', (s) => seen.push(s.templateId));
        h.send('SkillLearned', { skillId: 2, name: 'Heroic Strike', source: 'quest', level: 0 });
        expect(h.state.hotbar.hasLearnedList()).toBe(false);
        expect(seen).toEqual([2]);
    });

    it('a new session starts without a learned list', () => {
        const h = makeHarness();
        h.send('SkillCatalog', CATALOG);
        h.send('LearnedSkills', { skills: [2] });
        h.state.beginSession(2);
        expect(h.state.hotbar.hasLearnedList()).toBe(false);
    });
});

describe('use item packets', () => {
    it('ItemUseRejected flashes the Russian line of its reason; an unknown reason reads as not usable', () => {
        const h = makeHarness();
        const f = flashes(h);
        for (const reason of ['cooldown', 'dead', 'notUsable', 'fullHp', 'weird']) h.send('ItemUseRejected', { objectId: 11, reason });
        h.send('ItemUseRejected');
        expect(f).toEqual([
            'Рано: зелье ещё не готово', 'Нельзя: вы мертвы', 'Это нельзя использовать', 'Здоровье уже полное',
            'Это нельзя использовать', 'Это нельзя использовать',
        ]);
    });

    it('ItemUsed flashes the item and the HP actually gained; the ActorHealed after it only moves the HP bar', () => {
        const h = makeHarness();
        const f = flashes(h);
        h.state.selfPlayer.setHp(40);
        h.send('ItemUsed', { objectId: 11, templateId: 5, name: 'Health Potion', cooldownMs: 15000, cooldownGroup: 'potion', healed: 50 });
        expect(f).toEqual(['Health Potion: +50 HP']);
        h.send('ActorHealed', { objectId: 1, amount: 50, hp: 90, maxHp: 100 });
        expect([h.state.selfPlayer.hp, h.state.selfPlayer.maxHp]).toEqual([90, 100]);
        expect(f).toHaveLength(1);
        // a regeneration tick later: the bar moves, nothing is flashed
        h.send('ActorHealed', { objectId: 1, amount: 2, hp: 92, maxHp: 100 });
        expect(h.state.selfPlayer.hp).toBe(92);
        expect(f).toHaveLength(1);
    });

    it('an ItemUsed with no healed amount (absent or 0) flashes nothing', () => {
        const h = makeHarness();
        const f = flashes(h);
        h.send('ItemUsed', { objectId: 11, name: 'Apple', cooldownMs: 5000, cooldownGroup: 'food' });
        h.send('ItemUsed', { objectId: 11, name: 'Apple', cooldownMs: 5000, cooldownGroup: 'food', healed: 0 });
        expect(f).toEqual([]);
    });

    it('ActorHealed with no ItemUsed (regeneration, a level-up heal) updates the HP and also the maximum, silently', () => {
        const h = makeHarness();
        const f = flashes(h);
        h.send('ActorHealed', { objectId: 1, amount: 30, hp: 130, maxHp: 130 });
        expect([h.state.selfPlayer.hp, h.state.selfPlayer.maxHp]).toEqual([130, 130]);
        expect(f).toEqual([]);
    });

    it('ActorHealed on another actor updates that actor and never flashes', () => {
        const h = makeHarness();
        const f = flashes(h);
        h.spawnNpc(-3);
        h.send('ItemUsed', { objectId: 11, name: 'Health Potion' });
        h.send('ActorHealed', { objectId: -3, amount: 10, hp: 45, maxHp: 50 });
        expect(h.state.world.npcs.get(-3).hp).toBe(45);
        expect(f).toEqual([]);
        h.send('ActorHealed', { objectId: -99, amount: 10, hp: 1, maxHp: 5 }); // unknown actor: ignored
    });

    it('Inventory entries keep their use parameters and the bag reports which are usable', () => {
        const h = makeHarness();
        h.send('Inventory', { items: [
            { objectId: 11, name: 'Health Potion', count: 3, stackable: true, use: { healHp: 50, healPct: 0, cooldownMs: 15000, cooldownGroup: 'potion' } },
            { objectId: 12, name: 'Log', use: null },
        ], stats: {} });
        expect(h.state.inventory.bagItems().filter((i) => h.state.inventory.isUsable(i)).map((i) => i.objectId)).toEqual([11]);
    });
});
