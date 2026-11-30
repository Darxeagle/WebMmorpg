// "Brackets must appear everywhere in the pseudo-language": every window is built once in English and once in `xx` (every English string in brackets).
// A label that reads the same in both is either data (a name the server sent, a number) or a word left hard-coded in the code: the data of each scenario is
// listed, and any other identical label with letters fails the test with its text.
import { describe, it, expect, afterEach } from 'vitest';
import { makeHarness, labels, tap, findAll, item } from '../gui/windows/harness.js';
import { useLanguage } from '../helpers/locale.js';

const OWN_LANGUAGE_NAMES = ['English', 'Русский']; // the language control writes each language in its own name

/** Builds `scenario` in a language and returns the labels it shows. */
function shown(lang, scenario) {
    useLanguage(lang);
    const t = makeHarness();
    try {
        return scenario(t);
    } finally {
        t.dispose();
    }
}

/** The labels with letters that are the same in English and in the pseudo-language, minus the data of the scenario. */
function leftHardCoded(scenario, data = []) {
    const en = shown('en', scenario);
    const xx = shown('xx', scenario);
    expect(xx.length).toBe(en.length);
    const identical = [...new Set(en.filter((text, i) => text === xx[i]))];
    return identical.filter((text) => /\p{L}{2}/u.test(text) && !data.includes(text) && !OWN_LANGUAGE_NAMES.includes(text.replace(/^✓ /, '')));
}

const open = (t, name) => t.hudEvents.emit('openWindow', name);
const panel = (t, name) => t.windows.windows[name].win.panel;

describe('every window of the gui is in brackets in the pseudo-language', () => {
    afterEach(() => useLanguage('en'));

    it('the bag, with a usable stack selected', () => {
        const BAG = [
            item({ objectId: 11, templateId: 1, name: 'Health Potion', stackable: true, count: 3, price: 20, description: 'Restores 50 health.', use: { healHp: 50, cooldownMs: 15000, cooldownGroup: 'potion' } }),
            item({ objectId: 12, templateId: 2, name: 'Short Sword', stackable: false, count: 1, equipSlot: 'Weapon', price: 10, itemStats: { attackDamage: 5, attackSpeed: 10 } }),
            item({ objectId: 13, templateId: 3, name: 'Leather Armor', stackable: false, equipSlot: 'Armor', slot: 'Armor', itemStats: { armor: 4 } }),
        ];
        const scenario = (t) => {
            t.state.selfPlayer.level = 7;
            t.state.inventory.setAll(BAG, { armor: 4 });
            open(t, 'inventory');
            const cell = findAll(panel(t, 'inventory'), (w) => w.item && w.tooltip && !w.item.slot)[0];
            tap(t, cell);
            return labels(panel(t, 'inventory'));
        };
        expect(leftHardCoded(scenario, ['Health Potion', 'Short Sword', 'Leather Armor', 'Restores 50 health.'])).toEqual([]);
    });

    it('the settings, with the language control', () => {
        expect(leftHardCoded((t) => { open(t, 'settings'); return labels(panel(t, 'settings')); })).toEqual([]);
    });

    it('the journal, both tabs', () => {
        const scenario = (t) => {
            t.state.discovery.setDiscoveryLog({ total: 2, discovered: 1, entries: [{ id: 1, name: 'Wolf Den', xp: 60, discovered: true }, { id: 2, name: 'Old Well', xp: 25, discovered: false }] });
            t.state.discovery.setAchievementLog({ entries: [{ id: 1, name: 'First Blood', description: 'Win a fight.', unlocked: true, title: 'Hunter' }, { id: 2, name: 'Explorer', description: 'See places.', unlocked: false }] });
            open(t, 'journal');
            const first = labels(panel(t, 'journal'));
            const strip = findAll(panel(t, 'journal'), (w) => w.buttons && w.selected !== undefined)[0];
            tap(t, strip.buttons[1]);
            return [...first, ...labels(panel(t, 'journal'))];
        };
        expect(leftHardCoded(scenario, ['Wolf Den', 'Old Well', 'First Blood', 'Explorer', 'Win a fight.', 'See places.', 'Hunter'])).toEqual([]);
    });

    it('the shop, with stock, and the crafting window', () => {
        const scenario = (t) => {
            t.state.shop.setData({ merchantId: -7, npcName: 'Brom the Smith', gold: 60, items: [{ templateId: 1, name: 'Health Potion', price: 25 }] });
            const shop = labels(panel(t, 'shop'));
            t.state.shop.clear();
            t.state.craft.setData({ npcId: -9, npcName: 'Smith Brom', recipes: [{ recipeId: 3, name: 'Iron Sword', resultTemplateId: 20, resultItemName: 'Iron Sword', minLevel: 8, meetsLevel: false, canCraft: false, ingredients: [{ templateId: 5, name: 'Iron Ore', need: 3, have: 1 }] }] });
            return [...shop, ...labels(panel(t, 'craft'))];
        };
        expect(leftHardCoded(scenario, ['Brom the Smith', 'Health Potion', 'Smith Brom', 'Iron Sword', 'Iron Ore'])).toEqual([]);
    });

    it('an empty shop, an empty craft window and a talkative NPC', () => {
        const scenario = (t) => {
            t.state.shop.setData({ merchantId: -7, npcName: 'Brom', gold: 5, items: [] });
            const shop = labels(panel(t, 'shop'));
            t.state.shop.clear();
            t.state.craft.setData({ npcId: -9, npcName: 'Smith', recipes: [] });
            const craft = labels(panel(t, 'craft'));
            t.state.craft.clear();
            t.state.gossip.setData({ npcId: -5, npcName: 'Elder', greetingText: 'Well met.', options: [{ kind: 'Quest', name: 'Keltir Hunt', questId: 4, indicator: 'GoldExclamation' }, { kind: 'Merchant', name: 'Browse wares', indicator: null }] });
            return [...shop, ...craft, ...labels(panel(t, 'gossip'))];
        };
        expect(leftHardCoded(scenario, ['Brom', 'Smith', 'Elder', 'Well met.', 'Keltir Hunt', 'Browse wares'])).toEqual([]);
    });

    it('the quest dialogue (offer, in progress, ready) and the quest log', () => {
        const OFFER = { questId: 9, name: 'Keltir Hunt', description: 'Thin the pack.', text: 'They came at dusk.', minLevel: 3, meetsLevel: true, objectiveKind: 'Kill', objectiveTargetName: 'Keltir', rewardGold: 20, rewardExp: 50, rewardItemName: 'Pelt', rewardItemCount: 2, turnInNpcName: 'Edda', repeatable: true };
        const scenario = (t) => {
            const out = [];
            t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [{ ...OFFER, meetsLevel: false }], active: [] });
            out.push(...labels(panel(t, 'questDialogue')));
            t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [OFFER], active: [] });
            out.push(...labels(panel(t, 'questDialogue')));
            t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [{ ...OFFER, progress: 1, target: 3, readyToTurnIn: false }] });
            out.push(...labels(panel(t, 'questDialogue')));
            t.state.quest.setDialogue({ npcId: -6, npcName: 'Hunter', offerable: [], active: [{ ...OFFER, progress: 3, target: 3, readyToTurnIn: true, completionText: 'Well done.' }] });
            out.push(...labels(panel(t, 'questDialogue')));
            t.state.quest.setLog({ quests: [
                { ...OFFER, state: 'Active', progress: 1, target: 3 },
                { ...OFFER, questId: 10, name: 'Done Often', state: 'Completed', timesCompleted: 3 },
                { questId: 11, name: 'Errand', state: 'Active', objectiveKind: 'None', readyToTurnIn: true, turnInNpcName: 'Edda' },
            ] });
            open(t, 'quests');
            out.push(...labels(panel(t, 'questLog')));
            return out;
        };
        const data = ['Keltir Hunt', 'Thin the pack.', 'They came at dusk.', 'Well done.', 'Hunter', 'Done Often', 'Errand'];
        expect(leftHardCoded(scenario, data)).toEqual([]);
    });
});
