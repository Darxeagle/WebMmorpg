import { describe, it, expect } from 'vitest';
import { InventoryModel } from '../../src/model/inventoryModel.js';
import { ChatModel } from '../../src/model/chatModel.js';
import { HotbarModel } from '../../src/model/hotbarModel.js';
import { BuffCatalogModel } from '../../src/model/buffCatalogModel.js';
import { QuestModel } from '../../src/model/questModel.js';
import { ShopModel } from '../../src/model/shopModel.js';
import { GossipModel } from '../../src/model/gossipModel.js';
import { TargetingState } from '../../src/model/targetingState.js';
import { KIND_NPC, KIND_ITEM, KIND_NODE, KIND_PLAYER } from '../../src/model/worldModel.js';

describe('InventoryModel', () => {
    it('bag vs equipped', () => {
        const inv = new InventoryModel();
        inv.setAll([
            { objectId: 1, name: 'Sword', slot: 'Weapon' },
            { objectId: 2, name: 'Log', slot: '' },
            { objectId: 3, name: 'Potion' },
            { objectId: 4, name: 'Log2', slot: null },
        ], { armor: 2 });
        expect(inv.bagItems().length).toBe(3);
        expect(inv.equippedInSlot('Weapon').name).toBe('Sword');
        expect(inv.equippedInSlot('Armor')).toBeNull();
        expect(inv.stats.armor).toBe(2);
    });

    it('setAll emits once and tolerates garbage', () => {
        const inv = new InventoryModel();
        let n = 0;
        inv.on('changed', () => n++);
        inv.setAll([], {});
        expect(n).toBe(1);
        inv.setAll(null, 'x');
        expect([inv.items, inv.stats]).toEqual([[], {}]);
    });
});

describe('ChatModel', () => {
    it('is capped, dropping the oldest first', () => {
        const chat = new ChatModel();
        for (let i = 0; i < ChatModel.MAX_MESSAGES + 25; i++) chat.addMessage({ senderName: 'a', text: String(i) });
        expect(chat.messages.length).toBe(ChatModel.MAX_MESSAGES);
        expect(chat.messages[0].text).toBe('25');
    });

    it('emits message_added and cleared', () => {
        const chat = new ChatModel();
        const seen = [];
        chat.on('message_added', (m) => seen.push(m.text));
        chat.on('cleared', () => seen.push('cleared'));
        chat.addMessage({ text: 'hi' });
        chat.clear();
        expect(seen).toEqual(['hi', 'cleared']);
    });
});

describe('HotbarModel', () => {
    it('tells hand-cast skills from auto-attack swings', () => {
        const h = new HotbarModel();
        h.setCatalog([{ templateId: 1, name: 'Attack', class: 'Combat' }, { templateId: 2, name: 'Bolt', class: 'Magic' },
            { templateId: 3, name: 'Plain' }]);
        expect(h.isManualSkill(1)).toBe(false);
        expect(h.isManualSkill(2)).toBe(true);
        expect(h.isManualSkill(3)).toBe(true);
        expect(h.isManualSkill(99)).toBe(false);
    });

    it('monster skills are never the players to cast', () => {
        const h = new HotbarModel();
        h.setCatalog([{ templateId: 1, class: HotbarModel.CLASS_MONSTER }, { templateId: 2, class: HotbarModel.CLASS_COMBAT },
            { templateId: 3, class: 'Magic' }]);
        expect([1, 2, 3].map((i) => h.isManualSkill(i))).toEqual([false, false, true]);
    });

    it('sorts the catalog by template id and finds skills', () => {
        const h = new HotbarModel();
        h.setCatalog([{ templateId: 3, name: 'C' }, { templateId: 1, name: 'A' }, { templateId: 2, name: 'B' }]);
        expect(h.skills.map((s) => s.name)).toEqual(['A', 'B', 'C']);
        expect(h.getSkill(2).name).toBe('B');
        expect(h.getSkill(99)).toBeNull();
        h.startCooldown(2, 1000, 5000);
        expect(h.cooldownStart.get(2).cooldownMs).toBe(5000);
        h.clear();
        expect(h.skills).toEqual([]);
        expect(h.cooldownStart.size).toBe(0);
    });

    it('does not mutate the array it was given and tolerates garbage', () => {
        const h = new HotbarModel();
        const src = [{ templateId: 2 }, { templateId: 1 }];
        h.setCatalog(src);
        expect(src[0].templateId).toBe(2);
        h.setCatalog(null);
        expect(h.skills).toEqual([]);
    });

    it('flash emits flash_requested', () => {
        const h = new HotbarModel();
        const t = [];
        h.on('flash_requested', (x) => t.push(x));
        h.flash('No target');
        expect(t).toEqual(['No target']);
    });
});

describe('BuffCatalogModel', () => {
    it('lookup', () => {
        const c = new BuffCatalogModel();
        expect(c.getEntry('x')).toBeNull();
        c.setCatalog([{ buffId: 'x', name: 'Xbuff', tooltipLines: [{ depth: 0, text: 'does a thing' }] }, { buffId: 'y', name: 'Y' }]);
        expect(c.getEntry('x').name).toBe('Xbuff');
        expect(c.getEntry('y').tooltipLines).toEqual([]);
        c.setCatalog(null);
        expect(c.getEntry('x')).toBeNull();
    });
});

describe('QuestModel', () => {
    it('active filter and log', () => {
        const q = new QuestModel();
        q.setLog({ quests: [{ questId: 1, state: 'Active' }, { questId: 2, state: 'Completed' }] });
        expect(q.activeQuests().map((x) => x.questId)).toEqual([1]);
        q.clearLog();
        expect(q.log).toEqual([]);
    });

    it('dialogue open / clear', () => {
        const q = new QuestModel();
        let n = 0;
        q.on('dialogue_changed', () => n++);
        expect(q.hasDialogue()).toBe(false);
        q.setDialogue({ npcId: -1, npcName: 'Mara', isMerchant: true, offerable: [{ questId: 1 }], active: null });
        expect(q.hasDialogue()).toBe(true);
        expect([q.npcId, q.isMerchant, q.offerable.length, q.active]).toEqual([-1, true, 1, []]);
        q.clearDialogue();
        expect([q.hasDialogue(), n]).toEqual([false, 2]);
    });
});

describe('window models', () => {
    it('shop reports opened and closed', () => {
        const shop = new ShopModel();
        const events = [];
        shop.on('opened', () => events.push('opened'));
        shop.on('closed', () => events.push('closed'));
        expect(shop.hasMerchant()).toBe(false);
        shop.setData({ merchantId: -3, npcName: 'Gus', gold: 12, items: [{ templateId: 1 }] });
        expect(shop.hasMerchant()).toBe(true);
        expect(shop.merchantId).toBe(-3); // -1 and below are real NPC ids, none is null
        shop.clear();
        expect(events).toEqual(['opened', 'closed']);
        expect(shop.hasMerchant()).toBe(false);
    });

    it('a merchant with id -1 is still a merchant', () => {
        const shop = new ShopModel();
        shop.setData({ merchantId: -1 });
        expect(shop.hasMerchant()).toBe(true);
    });

    it('gossip', () => {
        const gossip = new GossipModel();
        gossip.setData({ npcId: -1, npcName: 'Mara', greetingText: null, options: [{ kind: 'Quest' }] });
        expect([gossip.npcId, gossip.greetingText, gossip.options.length]).toEqual([-1, '', 1]);
        gossip.clear();
        expect(gossip.npcId).toBeNull();
    });
});

describe('TargetingState', () => {
    it('target and attack anchor', () => {
        const t = new TargetingState();
        expect(t.hasTarget()).toBe(false);
        t.setTarget(-3, true, true);
        expect([t.hasTarget(), t.isAttacking(-3), t.targetForce]).toEqual([true, true, true]);
        t.clearAttackTarget();
        expect([t.hasTarget(), t.isAttacking(-3)]).toEqual([true, false]);
        t.setTarget(-3, false, false);
        expect(t.isAttacking(-3)).toBe(false);
        t.clearTarget();
        expect([t.hasTarget(), t.targetId]).toEqual([false, null]);
    });

    it('the interact ring a kind wears and whether it is on a thing', () => {
        expect(TargetingState.ringForKind(KIND_NPC)).toBe(TargetingState.INTERACT_NPC);
        expect(TargetingState.ringForKind(KIND_ITEM)).toBe(TargetingState.INTERACT_ITEM);
        expect(TargetingState.ringForKind(KIND_NODE)).toBe(TargetingState.INTERACT_RESOURCE);
        expect(TargetingState.ringForKind(KIND_PLAYER)).toBe(TargetingState.INTERACT_NONE);
        expect(TargetingState.ringForKind('nonsense')).toBe(TargetingState.INTERACT_NONE);
        const t = new TargetingState();
        expect(t.isRinged(KIND_NODE, null)).toBe(false);
        t.setInteract(TargetingState.INTERACT_RESOURCE, 7);
        expect(t.isRinged(KIND_NODE, 7)).toBe(true);
        expect(t.isRinged(KIND_NODE, 8)).toBe(false);
        expect(t.isRinged(KIND_ITEM, 7)).toBe(false);
        expect(t.isRinged(KIND_PLAYER, 7)).toBe(false);
    });

    it('clearInteract is silent when nothing is ringed', () => {
        const t = new TargetingState();
        let n = 0;
        t.on('interact_changed', () => n++);
        t.clearInteract();
        t.setInteract(TargetingState.INTERACT_NPC, -1);
        t.clearInteract();
        expect(n).toBe(2);
        expect(t.hasInteract()).toBe(false);
    });

    it('an NPC id of -1 can be targeted and ringed', () => {
        const t = new TargetingState();
        t.setTarget(-1, false, false);
        expect(t.hasTarget()).toBe(true);
        t.setInteract(TargetingState.INTERACT_NPC, -1);
        expect(t.isRinged(KIND_NPC, -1)).toBe(true);
    });
});
