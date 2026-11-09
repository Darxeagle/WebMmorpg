import { Emitter } from '../core/emitter.js';

// Active buffs / status effects of ONE actor, populated from BuffApplied / BuffExpired. Those packets are broadcast to
// everyone nearby, so the game state keeps one BuffModel for the local player's own bar and one per other actor for
// the selected-target panel. Port of buff_model.gd.
//
// Keyed by buffId; a fresh BuffApplied for an already-active buff just overwrites the entry in place (refresh /
// re-stack, the server already resolved stacking into a single `stacks` number) and keeps its position in the list.
// Event: 'changed'.
export class BuffModel extends Emitter {
    constructor() {
        super();
        /** buffId -> { stacks, appliedAt, expiresAt, statusEffect, power } */
        this._buffs = new Map();
    }

    /**
     * statusEffect: the buff definition's StatusEffectKind wire name ('Root' | 'Fear' | 'Charging' | 'Slow') or ''
     * for a plain stat / DoT buff. power: this instance's own resolved magnitude, 1 except for a zone-based Slow.
     * Times are server-clock ms.
     */
    apply(buffId, stacks, appliedAt, expiresAt, statusEffect = '', power = 1) {
        this._buffs.set(buffId, { stacks, appliedAt, expiresAt, statusEffect, power });
        this.emit('changed');
    }

    expire(buffId) {
        if (this._buffs.delete(buffId)) this.emit('changed');
    }

    clear() {
        this._buffs.clear();
        this.emit('changed');
    }

    isEmpty() {
        return this._buffs.size === 0;
    }

    /** Whether any active buff carries this StatusEffectKind wire name ('Root' | 'Fear' | 'Charging' | 'Slow'). */
    hasStatus(statusEffect) {
        if (!statusEffect) return false; // a plain stat buff has no status
        for (const entry of this._buffs.values()) {
            if (entry.statusEffect === statusEffect) return true;
        }
        return false;
    }

    /** Snapshot as an array of { buffId, stacks, appliedAt, expiresAt, statusEffect, power }. */
    list() {
        const out = [];
        for (const [buffId, entry] of this._buffs) out.push({ buffId, ...entry });
        return out;
    }
}
