import { describe, it, expect } from 'vitest';
import { makeHarness } from './harness.js';

describe('dialog handlers', () => {
    it('dialog packets open their models', () => {
        const h = makeHarness();
        const opened = [];
        h.state.shop.on('opened', () => opened.push('shop'));
        h.state.gossip.on('opened', () => opened.push('gossip'));
        h.state.quest.on('dialogue_changed', () => opened.push('dialogue'));

        h.send('ShopOpen', { merchantId: -2, npcName: 'Gus', gold: 10, items: [{ templateId: 1, name: 'Bread', price: 3 }] });
        h.send('NpcGossip', { npcId: -2, npcName: 'Gus', greetingText: 'Hi', options: [{ kind: 'Quest', questId: null, name: 'Q', indicator: null }] });
        h.send('NpcDialogue', { npcId: -2, npcName: 'Gus', isMerchant: false, offerable: [{ questId: 1 }], active: [] });
        expect(opened).toEqual(['shop', 'gossip', 'dialogue']);
        expect(h.state.shop.merchantId).toBe(-2);
        expect(h.state.shop.items[0].name).toBe('Bread');
        expect(h.state.quest.npcId).toBe(-2);
        expect(h.state.gossip.options.length).toBe(1);

        h.send('QuestLog', { quests: [{ questId: 1, state: 'Active' }] });
        expect(h.state.quest.log.length).toBe(1);
    });

    it('NpcDialogueClose closes the quest window of the NPC it names, and only that one', () => {
        const h = makeHarness();
        h.send('NpcDialogue', { npcId: -2, npcName: 'Gus', isMerchant: false, offerable: [{ questId: 1 }], active: [] });
        h.send('NpcDialogueClose', { npcId: -3 });
        expect(h.state.quest.hasDialogue()).toBe(true);
        h.send('NpcDialogueClose', { npcId: -2 });
        expect(h.state.quest.hasDialogue()).toBe(false);
    });

    describe('AutoQuestOffers', () => {
        const OFFER = { questId: 90, name: 'Tired, going to report', description: 'Report to Hale.', text: 'My hands hurt.', imageLink: '/art/q90.png', minLevel: 2, meetsLevel: true,
            objectiveKind: 'None', turnInNpcName: 'Constable Hale', rewardGold: 5, rewardExp: 20, repeatable: false };

        it('stores the offered quests and tells the quest model', () => {
            const h = makeHarness();
            const changes = [];
            h.state.quest.on('auto_offers_changed', () => changes.push(h.state.quest.autoOffers.length));
            h.send('AutoQuestOffers', { quests: [OFFER] });
            expect(changes).toEqual([1]);
            expect(h.state.quest.autoOffers).toEqual([OFFER]);
            expect(h.state.quest.autoOffer(90).turnInNpcName).toBe('Constable Hale');
            expect(h.state.quest.autoOffer(91)).toBe(null);
        });

        it('replaces the list every time, never merges, and an empty list clears it', () => {
            const h = makeHarness();
            h.send('AutoQuestOffers', { quests: [OFFER, { ...OFFER, questId: 91, name: 'Second' }] });
            expect(h.state.quest.autoOffers.map((q) => q.questId)).toEqual([90, 91]);
            h.send('AutoQuestOffers', { quests: [{ ...OFFER, questId: 91, name: 'Second' }] });
            expect(h.state.quest.autoOffers.map((q) => q.questId)).toEqual([91]);
            h.send('AutoQuestOffers', { quests: [] });
            expect(h.state.quest.autoOffers).toEqual([]);
        });

        it('survives a payload with no list, a null entry or an entry with no id', () => {
            const h = makeHarness();
            h.send('AutoQuestOffers', { quests: [OFFER] });
            h.send('AutoQuestOffers', {});
            expect(h.state.quest.autoOffers).toEqual([]);
            h.send('AutoQuestOffers', { quests: [null, { name: 'no id' }, OFFER] });
            expect(h.state.quest.autoOffers.map((q) => q.questId)).toEqual([90]);
        });

        it('is separate from the NPC dialogue and the quest log', () => {
            const h = makeHarness();
            h.send('AutoQuestOffers', { quests: [OFFER] });
            h.send('NpcDialogue', { npcId: -2, npcName: 'Gus', isMerchant: false, offerable: [{ questId: 1 }], active: [] });
            h.send('NpcDialogueClose', { npcId: -2 });
            h.send('QuestLog', { quests: [{ questId: 90, state: 'Active', name: OFFER.name }] });
            expect(h.state.quest.autoOffers).toHaveLength(1); // only a fresh AutoQuestOffers changes it
            expect(h.state.quest.hasDialogue()).toBe(false);
        });

        it('a new session starts with no offers; a packet before the session is ignored', () => {
            const h = makeHarness();
            h.send('AutoQuestOffers', { quests: [OFFER] });
            h.state.beginSession(2);
            expect(h.state.quest.autoOffers).toEqual([]);
            const lobby = makeHarness({ begin: false });
            lobby.send('AutoQuestOffers', { quests: [OFFER] });
            expect(lobby.state.quest.autoOffers).toEqual([]);
        });
    });

    it('a ShopOpen resent after a buy refreshes in place', () => {
        const h = makeHarness();
        h.send('ShopOpen', { merchantId: -2, npcName: 'Gus', gold: 10, items: [] });
        h.send('ShopOpen', { merchantId: -2, npcName: 'Gus', gold: 7, items: [] });
        expect(h.state.shop.gold).toBe(7);
    });

    it('ChatReceived is stored', () => {
        const h = makeHarness();
        const got = [];
        h.state.chat.on('message_added', (m) => got.push(m.text));
        h.send('ChatReceived', { senderId: 42, senderName: 'Bob', text: 'hi <b>there</b>' });
        expect(h.state.chat.messages.length).toBe(1);
        expect(got).toEqual(['hi <b>there</b>']);
    });
});
