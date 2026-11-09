import { Emitter } from '../core/emitter.js';
import { KIND_NPC, KIND_ITEM, KIND_NODE } from './worldModel.js';

export const INTERACT_NONE = '';
export const INTERACT_NPC = 'npc';
export const INTERACT_ITEM = 'item';
export const INTERACT_RESOURCE = 'resource';

// What the local player has selected / is interacting with. Pure state + change events; the actions that also talk to
// the server (stop attacking, start gathering...) belong to the targeting controller. Port of targeting_state.gd.
//
// Events:
//   'target_changed'    the highlighted selection (ring + target panel + what target skills read). Distinct from
//                       `attackTargetId`: selecting by left-click never starts an auto-attack.
//   'interact_changed'  non-combat counterpart (talk / shop / loot / gather ring), mutually exclusive with
//                       the target.
// Ids are numbers; "none" is `null` (-1 is a real NPC id).
export class TargetingState extends Emitter {
    constructor() {
        super();
        this.targetId = null;
        /** The target we have actually sent AttackStart for; the re-click dedup keys off this, not targetId. */
        this.attackTargetId = null;
        /** Whether the current selection was force-selected; remembered so a hotbar skill honors the same decision. */
        this.targetForce = false;
        this.interactKind = INTERACT_NONE;
        this.interactId = null;
    }

    hasTarget() {
        return this.targetId != null;
    }

    isAttacking(id) {
        return this.attackTargetId != null && this.attackTargetId === id;
    }

    setTarget(id, attacking, force) {
        this.targetId = id;
        this.attackTargetId = attacking ? id : null;
        this.targetForce = force;
        this.emit('target_changed');
    }

    /**
     * Our own cast stopped (CastInterrupted): the selection survives, but a re-click on the same target must be
     * allowed to restart the attack, so the dedup anchor is dropped.
     */
    clearAttackTarget() {
        this.attackTargetId = null;
    }

    clearTarget() {
        this.targetId = null;
        this.attackTargetId = null;
        this.targetForce = false;
        this.emit('target_changed');
    }

    hasInteract() {
        return this.interactKind !== INTERACT_NONE;
    }

    setInteract(kind, id) {
        this.interactKind = kind;
        this.interactId = id;
        this.emit('interact_changed');
    }

    /**
     * The interact ring a thing of world kind `kind` (WorldModel KIND_*) wears while it is acted on rather than
     * selected: an NPC, loot or a resource node. INTERACT_NONE for anything else (a player is selected, never ringed).
     */
    static ringForKind(kind) {
        switch (kind) {
            case KIND_NPC: return INTERACT_NPC;
            case KIND_ITEM: return INTERACT_ITEM;
            case KIND_NODE: return INTERACT_RESOURCE;
            default: return INTERACT_NONE;
        }
    }

    /** Whether the interact ring is on this very thing (world kind `kind`, id `id`). */
    isRinged(kind, id) {
        const ring = TargetingState.ringForKind(kind);
        return ring !== INTERACT_NONE && this.interactKind === ring && this.interactId != null && this.interactId === id;
    }

    clearInteract() {
        if (this.interactKind === INTERACT_NONE && this.interactId == null) return;
        this.interactKind = INTERACT_NONE;
        this.interactId = null;
        this.emit('interact_changed');
    }
}

TargetingState.INTERACT_NONE = INTERACT_NONE;
TargetingState.INTERACT_NPC = INTERACT_NPC;
TargetingState.INTERACT_ITEM = INTERACT_ITEM;
TargetingState.INTERACT_RESOURCE = INTERACT_RESOURCE;
