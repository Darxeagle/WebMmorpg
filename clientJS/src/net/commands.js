// Everything the player can ask the server to do: one method per outgoing packet
// (port of clientGodot/src/net/game_commands.gd, the source of truth; shapes cross-checked with WebSocketHandler.cs).
// Nothing here decides anything, it only shapes the JSON.
//
// Integer fields (ids, coordinates, counts) are sent as real integers: the server reads them with GetInt32(), which
// rejects 5.0, fractions and NaN (the packet would be dropped silently). Every method returns false when the socket is
// not open (a no-op, never an error). Every game command carries clientTime = the SERVER clock in epoch ms (the server
// uses it only as the `ack` of SetAutoBattle); Spawned carries none, like Godot.
//
// `net` is a NetworkClient (anything with send(obj) -> bool and isOpen()); `clock` supplies clientTime.

import { id, int, point } from './wire.js';

/** The server cuts chat text at 200 characters (ChatController.MaxMessageLength); sending more only wastes frame bytes. */
export const MAX_CHAT_LENGTH = 200;

export class GameCommands {
    constructor(net, clock) {
        this._net = net;
        this._clock = clock;
    }

    /** Whether the socket is open right now (every command is a silent no-op returning false otherwise). */
    isOpen() {
        return this._net.isOpen();
    }

    _send(type, payload) {
        const packet = { type, clientTime: this._clock.now() };
        if (payload !== undefined) packet.payload = payload;
        return this._net.send(packet);
    }

    // --- movement ------------------------------------------------------------------------------------------------

    /** Click-to-move (pathfound); cancels attack/gather/cast. */
    moveTo(x, y) {
        return this._send('MoveRequest', { dest: point(x, y), targetId: null });
    }

    /**
     * Walk in a compass direction (0 = +x, 90 = +y, clockwise on screen) for about a second, no pathfinding; the
     * joystick keeps re-sending it while held. Sent as a whole number 0..359.
     */
    moveDir(deg) {
        const d = int(deg);
        return this._send('MoveDir', { dir: ((d % 360) + 360) % 360 });
    }

    /** The joystick was released: stop exactly where the character is. No payload; cancels nothing. */
    stopMove() {
        return this._send('StopMove');
    }

    // --- combat / skills --------------------------------------------------------------------------------------------

    /** `force` = allow attacking unflagged players. */
    attackStart(targetId, force = false) {
        return this._send('AttackStart', { targetId: id(targetId), force: Boolean(force) });
    }

    attackStop() {
        return this._send('AttackStop');
    }

    /** `targetId` null = no target; `pos` an {x, y} for ground-targeted skills, else null. `skillId` is the catalog templateId. */
    castSkillStart(skillId, targetId = null, pos = null, force = false) {
        return this._send('CastSkillStart', {
            skillId: id(skillId),
            targetId: targetId !== null && targetId !== undefined ? id(targetId) : null,
            pos: pos !== null && pos !== undefined ? point(pos) : null,
            force: Boolean(force),
        });
    }

    castSkillStop() {
        return this._send('CastSkillStop');
    }

    /**
     * Switches the SERVER-side Auto-battle driver on or off (idempotent). `skills` = the ordered rotation priority (hotbar
     * skill template ids), re-sent with `enabled` true to change it while the driver runs; empty = the basic attack only.
     * The answer is an AutoBattleStatus whose `ack` echoes this packet's clientTime.
     */
    setAutoBattle(enabled, skills = []) {
        return this._send('SetAutoBattle', { enabled: Boolean(enabled), skills: (skills || []).map(id) });
    }

    // --- gathering / items ---------------------------------------------------------------------------------------------

    gatherStart(objectId) {
        return this._send('GatherStart', { objectId: id(objectId) });
    }

    gatherStop() {
        return this._send('GatherStop');
    }

    equipItem(itemInstanceId) {
        return this._send('EquipItem', { objectId: id(itemInstanceId) });
    }

    /** `slot` is the equipment slot's enum name (e.g. "Weapon"). */
    unequipItem(slot) {
        return this._send('UnequipItem', { slot: String(slot) });
    }

    /** Uses one unit of a bag item (a potion). The answer is ItemUsed (+ ActorHealed + Inventory) or ItemUseRejected; an unknown id gets none. */
    useItem(objectId) {
        return this._send('UseItem', { objectId: id(objectId) });
    }

    pickupItem(objectId) {
        return this._send('PickupItem', { objectId: id(objectId) });
    }

    // --- shop ------------------------------------------------------------------------------------------------------

    openShop(merchantId) {
        return this._send('OpenShop', { merchantId: id(merchantId) });
    }

    /** Asks a crafting NPC for its recipe list (the gossip menu's Craft row). The answer is CraftOpen (silently none for an NPC that is no station). */
    openCraft(npcId) {
        return this._send('OpenCraft', { npcId: id(npcId) });
    }

    /** Makes one unit of `recipeId` at `npcId`. The answer is a fresh CraftOpen (and the usual Inventory); an invalid craft gets no reply. */
    craftItem(npcId, recipeId) {
        return this._send('CraftItem', { npcId: id(npcId), recipeId: id(recipeId) });
    }

    buyItem(merchantId, templateId, count) {
        return this._send('BuyItem', { merchantId: id(merchantId), templateId: id(templateId), count: id(count) });
    }

    sellItem(merchantId, objectId, count) {
        return this._send('SellItem', { merchantId: id(merchantId), objectId: id(objectId), count: id(count) });
    }

    // --- NPCs / quests ---------------------------------------------------------------------------------------

    /** `questId` null/undefined = the plain talk packet (no specific quest); 0 is a valid quest id. */
    talkToNpc(npcId, questId = null) {
        const payload = { npcId: id(npcId) };
        if (questId !== null && questId !== undefined) payload.questId = id(questId);
        return this._send('TalkToNpc', payload);
    }

    interactNpc(npcId) {
        return this._send('InteractNpc', { npcId: id(npcId) });
    }

    acceptQuest(npcId, questId) {
        return this._send('AcceptQuest', { npcId: id(npcId), questId: id(questId) });
    }

    /** Accepts an auto quest (one the game offers by itself, `AutoQuestOffers`): no NPC. The answer is the usual QuestLog; the offer list follows without the quest. */
    acceptAutoQuest(questId) {
        return this._send('AcceptAutoQuest', { questId: id(questId) });
    }

    turnInQuest(npcId, questId) {
        return this._send('TurnInQuest', { npcId: id(npcId), questId: id(questId) });
    }

    cancelQuest(questId) {
        return this._send('CancelQuest', { questId: id(questId) });
    }

    // --- chat / lifecycle --------------------------------------------------------------------------------------------

    /** Nearby chat. Text is cut to the server's 200 characters. */
    sendChatMessage(text) {
        return this._send('ChatMessage', { text: String(text ?? '').slice(0, MAX_CHAT_LENGTH) });
    }

    /** "The client has loaded the map": the server answers with the nearby-entity + inventory/quests/skills burst. No clientTime, no payload. */
    spawned() {
        return this._net.send({ type: 'Spawned' });
    }

    // --- account level: the Telegram bot (usable before a character is selected; both are answered by BotReachability) -------------------

    /** The player answered Telegram's "allow the bot to write to you" popup (`allowed` false = declined). Idempotent on the server. */
    reportWriteAccess(allowed) {
        return this._send('ReportWriteAccess', { allowed: Boolean(allowed) });
    }

    /** Asks whether the bot can write to this account now (the in-canvas bot banner polls it). No payload. */
    requestBotReachability() {
        return this._send('RequestBotReachability');
    }

    // --- accepted by the server but unused by the Godot client (kept for completeness) -----------------------------------

    inspectItem(objectId) {
        return this._send('InspectItem', { objectId: id(objectId) });
    }

    /** InteractFixture and InteractMachinery take the same payload and take the same server path. */
    interactFixture(objectId) {
        return this._send('InteractFixture', { objectId: id(objectId) });
    }

    interactMachinery(objectId) {
        return this._send('InteractMachinery', { objectId: id(objectId) });
    }
}
