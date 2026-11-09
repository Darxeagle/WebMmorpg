import { gameRoutes } from './shared.js';
import { intId } from '../../model/read.js';

/**
 * Packets that open or refresh a window: shop, crafting, NPC quest dialogue, gossip menu, quest log, plus chat.
 * Port of clientGodot/src/app/handlers/dialog_handlers.gd.
 */
export function registerDialogHandlers(router, state, ctx) {
    const on = gameRoutes(router, state);

    on('ShopOpen', (p) => state.shop.setData(p));
    // Owner-only; sent on open and again after every craft (the stock and the have counts changed), like ShopOpen after a purchase.
    on('CraftOpen', (p) => state.craft.setData(p));
    on('NpcDialogue', (p) => state.quest.setDialogue(p));
    // Sent only after a SUCCESSFUL AcceptQuest / TurnInQuest: the window closes on this packet alone (a failed accept keeps it up).
    on('NpcDialogueClose', (p) => { if (p && p.npcId != null) state.quest.closeDialogueOf(intId(p.npcId)); });
    on('NpcGossip', (p) => state.gossip.setData(p));
    on('QuestLog', (p) => state.quest.setLog(p));
    // Owner-only: { quests: [offerable-shaped entry + turnInNpcName] }, the WHOLE list of auto quests the game offers now (empty = none), sent in the spawn burst right
    // after the first QuestLog and again whenever the set changes. Replaces the model's copy; the HUD's glowing tracker rows follow it.
    on('AutoQuestOffers', (p) => state.quest.setAutoOffers(p));
    on('ChatReceived', (p) => state.chat.addMessage(p));
}
