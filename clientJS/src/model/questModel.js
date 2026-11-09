import { Emitter } from '../core/emitter.js';
import * as read from './read.js';

// Quest state: the NPC dialogue currently open (NpcDialogue), the player's whole quest log (QuestLog) and the auto quests the game offers by itself
// (AutoQuestOffers). Events: 'dialogue_changed', 'log_changed', 'auto_offers_changed'. Port of quest_model.gd.
export class QuestModel extends Emitter {
    constructor() {
        super();
        // --- Dialogue: whichever NPC's quest window is open (npcId === null when none). ---
        this.npcId = null;
        this.npcName = '';
        this.isMerchant = false;
        /**
         * Offer-only entries: { questId, name, description, minLevel, meetsLevel, text, imageLink, objectiveKind,
         * objectiveTargetName, rewardGold, rewardExp, rewardItemName, rewardItemCount, rewardSkillName, repeatable }. text / imageLink are the
         * spoken offer + scene art and are usually absent; `repeatable` (a bounty) is additive: absent reads false
         * (questObjectiveText.isRepeatable).
         */
        this.offerable = [];
        /**
         * Accepted quests THIS NPC finishes (it can differ from the giver): { questId, name, description, objectiveKind,
         * objectiveTargetName, progress, target, readyToTurnIn, rewardGold, rewardExp, rewardItemName, rewardItemCount, rewardSkillName,
         * completionText (prose, only when ready, may be absent), turnInNpcName }. A quest may have no objective (objectiveKind
         * 'None'): views ask questObjectiveText.hasObjective instead of reading progress / target.
         */
        this.active = [];

        // --- Quest log: the player's whole list; also the tracker's data source (active filter). ---
        /**
         * Each: { questId, name, description, state: 'Active' | 'Completed', objectiveKind, objectiveTargetName, progress, target,
         * turnInNpcName, readyToTurnIn, repeatable, timesCompleted } (the last four are absent on an older server: false / 0). A handed-in
         * repeatable quest stays here as 'Completed' until it is accepted again; the tracker (activeQuests) never lists it.
         */
        this.log = [];

        // --- Auto quests: the quests the game itself offers the hero (no giver NPC), the WHOLE list the server last said. ---
        /**
         * Entries in the shape of `offerable` above plus `turnInNpcName` (the NPC to hand it in to): { questId, name, description, minLevel,
         * meetsLevel, text, imageLink, objectiveKind, objectiveTargetName, turnInNpcName, rewardGold, rewardExp, rewardItemName, rewardItemIcon,
         * rewardItemCount, rewardSkillName, repeatable }. The HUD pins a glowing tracker row for each; a tap opens the quest window with no NPC.
         */
        this.autoOffers = [];
    }

    hasDialogue() {
        return this.npcId != null;
    }

    setDialogue(p) {
        this.npcId = p.npcId == null ? null : read.intId(p.npcId);
        this.npcName = read.text(p, 'npcName');
        this.isMerchant = read.flag(p, 'isMerchant');
        this.offerable = read.list(p, 'offerable');
        this.active = read.list(p, 'active');
        this.emit('dialogue_changed');
    }

    clearDialogue() {
        this.npcId = null;
        this.npcName = '';
        this.isMerchant = false;
        this.offerable = [];
        this.active = [];
        this.emit('dialogue_changed');
    }

    /**
     * NpcDialogueClose: the server accepted / completed a quest through this NPC's window. Closes the dialogue only when it is the one
     * open for `id` (a window already opened for another NPC stays). Returns whether it closed.
     */
    closeDialogueOf(id) {
        if (!this.hasDialogue() || this.npcId !== id) return false;
        this.clearDialogue();
        return true;
    }

    setLog(p) {
        this.log = read.list(p, 'quests').filter((q) => q != null);
        this.emit('log_changed');
    }

    clearLog() {
        this.log = [];
        this.emit('log_changed');
    }

    /** AutoQuestOffers: the whole list replaces the old one (never merged); an empty list drops every row. */
    setAutoOffers(p) {
        this.autoOffers = read.list(p, 'quests').filter((q) => q != null && typeof q === 'object' && q.questId != null);
        this.emit('auto_offers_changed');
    }

    clearAutoOffers() {
        if (this.autoOffers.length === 0) return;
        this.autoOffers = [];
        this.emit('auto_offers_changed');
    }

    /** The offered auto quest with this id, or null (accepted since, or never offered). */
    autoOffer(questId) {
        return this.autoOffers.find((q) => read.intId(q.questId) === questId) ?? null;
    }

    activeQuests() {
        return this.log.filter((q) => String(q.state ?? '') === 'Active');
    }
}
